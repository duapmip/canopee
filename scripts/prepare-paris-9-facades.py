# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3", "pyproj>=3.6,<4", "numpy", "scipy", "pillow", "opencv-python-headless>=4.8,<6", "onnxruntime>=1.20,<2"]
# ///
"""Build attributed, rectified street-view textures for the Paris 9 atlas and Cadet."""

import argparse
import concurrent.futures
import gzip
import hashlib
import io
import itertools
import json
import math
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from faubourg_montmartre import add_corner

import cv2
import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import STRtree, transform
from shapely.geometry import LineString, Point, box, shape

root = Path(__file__).resolve().parents[1] / "public" / "data"
atlas_dir = root / "paris-9"
project = Transformer.from_crs(4326, 2154, always_xy=True).transform
to_lonlat = Transformer.from_crs(2154, 4326, always_xy=True).transform
endpoint = "https://panoramax.openstreetmap.fr/api/search"


def unpack(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def download(url):
    for attempt in range(3):
        try:
            request = Request(
                url,
                headers={"Accept-Encoding": "gzip", "User-Agent": "Canopee-local/1.0"},
            )
            with urlopen(request, timeout=35) as response:
                raw = response.read()
                return (
                    gzip.decompress(raw)
                    if response.headers.get("Content-Encoding") == "gzip"
                    else raw
                )
        except OSError:
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def search_cameras(params):
    features = json.loads(download(endpoint + "?" + urlencode(params)))["features"]
    cameras = []
    for f in features:
        p = f["properties"]
        if (
            p.get("license") != "CC-BY-SA-4.0"
            or p.get("pers:interior_orientation", {}).get("field_of_view") != 360
        ):
            continue
        if p.get("view:azimuth") is None or not p.get("geovisio:producer"):
            continue
        if params.get("collections") and params["collections"] != f["collection"]:
            continue
        tags = {
            a["key"]: a.get("value")
            for a in p.get("collection", {}).get("semantics", [])
        }
        height = float(tags.get("camera:height_agl") or 2)
        cameras.append(
            {
                "id": f["id"],
                "xy": project(*f["geometry"]["coordinates"][:2]),
                "heading": p["view:azimuth"],
                "pitch": p.get("pers:pitch") or 0,
                "roll": p.get("pers:roll") or 0,
                "yaw": p.get("pers:yaw") or 0,
                "height": height if 1 < height < 4 else 2,
                "author": p["geovisio:producer"],
                "seq": f["collection"],
                "date": p["datetime"][:10],
                "url": f["assets"]["hd"]["href"],
            }
        )
    return cameras


def catalogue(atlas, cache):
    target = cache / "cameras.json"
    if target.exists():
        return json.loads(target.read_text())
    w, s, e, n = atlas["bounds"]
    xs = np.linspace(w, e, 8)
    ys = np.linspace(s, n, 7)
    areas = [
        (x, y, x1, y1)
        for x, x1 in itertools.pairwise(xs)
        for y, y1 in itertools.pairwise(ys)
        if shape(atlas["boundary"]["geometry"]).intersects(box(x, y, x1, y1))
    ]

    def search(bounds):
        return search_cameras({"bbox": ",".join(map(str, bounds)), "limit": 600})

    cameras = {}
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for records in pool.map(search, areas):
            cameras.update((c["id"], c) for c in records)
    target.write_text(json.dumps(list(cameras.values())))
    return list(cameras.values())


MODEL_URL = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/ffnet_40s/releases/v0.67.0/ffnet_40s-onnx-float.zip"


def prepare_images(cameras, cache):
    from zipfile import ZipFile

    import onnxruntime as rt

    onnx = cache / "ffnet_40s-onnx-float" / "ffnet_40s_onnx" / "ffnet_40s.onnx"
    if not onnx.exists():
        archive = ZipFile(io.BytesIO(download(MODEL_URL)))
        for ext in ["onnx", "data"]:
            member = "ffnet_40s-onnx-float/ffnet_40s_onnx/ffnet_40s." + ext
            (cache / member).parent.mkdir(parents=True, exist_ok=True)
            (cache / member).write_bytes(archive.read(member))
    options = rt.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    sess = rt.InferenceSession(str(onnx), options, providers=["CPUExecutionProvider"])

    def fetch(c):
        path = cache / (c["id"] + ".jpg")
        if not path.with_suffix(".hd").exists():
            # Panoramax serves full equirectangular images via the hd asset.
            url = (
                c["url"].removesuffix("/sd.jpg") + "/hd.jpg"
                if c["url"].endswith("/sd.jpg")
                else c["url"]
            )
            photo = Image.open(io.BytesIO(download(url))).convert("RGB")
            photo.thumbnail((3584, 1792), Image.Resampling.LANCZOS)
            tmp = path.with_suffix(".tmp")
            photo.save(tmp, format="JPEG", quality=84)
            tmp.replace(path)
            path.with_suffix(".png").unlink(missing_ok=True)
            path.with_suffix(".hd").touch()
        return path

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for i, path in enumerate(pool.map(fetch, cameras)):
            maskfile = path.with_suffix(".png")
            if maskfile.exists():
                continue
            rgb = (
                Image.open(path)
                .convert("RGB")
                .resize((2048, 1024), Image.Resampling.BILINEAR)
            )
            batch = np.asarray(rgb, dtype=np.float32).transpose(2, 0, 1)[None] / 255
            scores = sess.run(["mask"], {"image": batch})[0][0]
            # Cityscapes train IDs 2 and 3 mean building and wall.
            wall = np.maximum(scores[2], scores[3])
            other = np.max(scores[[i for i in range(19) if i not in (2, 3)]], axis=0)
            Image.fromarray(np.uint8(np.clip((wall - other) * 36 + 128, 0, 255))).save(
                maskfile
            )
            if (i + 1) % 100 == 0:
                print("Segmentation", i + 1, "/", len(cameras), flush=True)


def choose_cameras(records, site):
    b = box(*site["bounds"]).buffer(0.00015)
    cells = {}
    for c in sorted(records, key=lambda c: (c["date"], c["id"]), reverse=True):
        x, y = c["xy"]
        step = 6 if b.contains(Point(*to_lonlat(x, y))) else 21
        cells.setdefault((step, int(x // step), int(y // step)), c)
    return list(cells.values())


def cadet_catalogue(site, cache):
    path = cache / "cadet-cameras.json"
    if path.exists():
        return json.loads(path.read_text())
    known = "6d01b0e4-86b4-4a48-adeb-45b19e670a09"
    w, s, e, n = site["bounds"]
    params = {
        "collections": known,
        "bbox": f"{w - 0.0003},{s - 0.0003},{e + 0.0003},{n + 0.0003}",
        "limit": 1000,
    }
    records = search_cameras(params)
    path.write_text(json.dumps(records))
    return records


def inputs(cache):
    atlas = unpack(atlas_dir / "atlas.json.gz")
    site = unpack(root / "cadet" / "site.json.gz")
    records = {
        c["id"]: c for c in catalogue(atlas, cache) + cadet_catalogue(site, cache)
    }
    return atlas, site, choose_cameras(records.values(), site)


def walls(buildings, boundary, cameras, local):
    polygons = []
    owners = []
    levels = []
    for owner, f in enumerate(buildings["features"]):
        height = f["properties"]["h"]
        base = f["properties"].get("base", 0)
        if height - base < 3:
            continue
        g = transform(shape(f["geometry"]), project, interleaved=False)
        for poly in g.geoms if g.geom_type == "MultiPolygon" else [g]:
            polygons.append(poly)
            owners.append(owner)
            levels.append((base, height))
    index = STRtree(polygons)
    positions = np.array([c["xy"] for c in cameras])
    camindex = cKDTree(positions)
    for i, poly in enumerate(polygons):
        if not boundary.intersects(poly):
            continue
        for a, b in itertools.pairwise(np.asarray(poly.exterior.coords)[:, :2]):
            length = np.linalg.norm(b - a)
            if not (1.6 if local else 2.5) < length < 120:
                continue
            mid = (a + b) / 2
            if not boundary.covers(Point(mid)):
                continue
            ids = camindex.query_ball_point(mid, 50 if local else 45)
            if not ids:
                continue
            seen = []
            normal = np.array([b[1] - a[1], a[0] - b[0]]) / length
            for k in ids:
                cam = positions[k]
                delta = cam - mid
                dist = np.linalg.norm(delta)
                if dist < 3:
                    continue
                frontal = abs(delta @ normal) / dist
                if frontal < (0.46 if local else 0.57) or poly.contains(
                    Point(mid + delta / dist * 0.25)
                ):
                    continue
                score = dist / (frontal**2) + max(0, length / dist - 2) * 5
                seen.append((score, k))
            candidates = []
            for score, k in sorted(seen):
                cam = positions[k]

                def visible(q, cam=cam, i=i):
                    v = cam - q
                    ray = LineString([q + v / max(0.01, np.linalg.norm(v)) * 0.25, cam])
                    return not any(
                        j != i and levels[j][0] < 3
                        for j in index.query(ray, predicate="intersects")
                    )

                if not all(
                    visible(q) for q in (mid, 0.9 * a + 0.1 * b, 0.1 * a + 0.9 * b)
                ):
                    continue
                candidates.append((score, k))
                if len(candidates) == (5 if local else 3):
                    break
            if candidates:
                outward = (
                    normal
                    if (positions[candidates[0][1]] - mid) @ normal > 0
                    else -normal
                )
                yield owners[i], a, b, outward, levels[i], candidates


def rectify(a, b, base, top, camera, rgb, mask, width, height):
    cam = np.array(camera["xy"])
    dest = a + (b - a) * np.linspace(0, 1, width)[:, None] - cam
    z = np.linspace(top, base, height)[:, None] - camera["height"]
    heading, pitch, roll = np.radians(
        [camera["heading"], camera["pitch"], camera["roll"]]
    )
    side = dest[:, 0] * np.cos(heading) - dest[:, 1] * np.sin(heading)
    ahead = dest[:, 0] * np.sin(heading) + dest[:, 1] * np.cos(heading)
    front = ahead * np.cos(pitch) + z * np.sin(pitch)
    up = z * np.cos(pitch) - ahead * np.sin(pitch)
    right = side * np.cos(roll) - up * np.sin(roll)
    vertical = up * np.cos(roll) + side * np.sin(roll)
    u = (0.5 + (np.arctan2(right, front) - np.radians(camera["yaw"])) / (2 * np.pi)) % 1
    v = np.clip(0.5 - np.arctan2(vertical, np.hypot(right, front)) / np.pi, 0, 0.99999)

    def sample(im):
        h, w = im.shape[:2]
        return im[
            np.minimum((v * h).astype(int), h - 1),
            np.minimum((u * w).astype(int), w - 1),
        ]

    return sample(rgb), sample(mask) > 145


def registered_fill(image, valid, alternate, other):
    # Fit a small translation using shared, photographed details. Reject mismatched views.
    from scipy.ndimage import sobel

    detector = cv2.SIFT_create(nfeatures=320)
    g1 = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    g2 = cv2.cvtColor(alternate, cv2.COLOR_RGB2GRAY)
    p1, d1 = detector.detectAndCompute(g1, valid.astype(np.uint8) * 255)
    p2, d2 = detector.detectAndCompute(g2, other.astype(np.uint8) * 255)
    if d1 is not None and d2 is not None and len(d1) >= 8 and len(d2) >= 8:
        pairs = cv2.BFMatcher().knnMatch(d2, d1, k=2)
        good = [a for a, b in pairs if a.distance < 0.73 * b.distance]
        if len(good) >= 8:
            src = np.float32([p2[m.queryIdx].pt for m in good])
            dst = np.float32([p1[m.trainIdx].pt for m in good])
            H, inliers = cv2.findHomography(src, dst, cv2.RANSAC, 2.6)
            if H is not None and inliers.sum() >= 7 and inliers.mean() > 0.64:
                h, w = valid.shape
                quad = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
                warped = cv2.perspectiveTransform(quad[None], H)[0]
                support = dst[inliers.ravel().astype(bool)]
                if (
                    cv2.isContourConvex(warped)
                    and max(np.linalg.norm(warped - quad, axis=1)) < 0.32 * max(w, h)
                    and cv2.contourArea(cv2.convexHull(support)) > 0.035 * w * h
                ):
                    fresh = (
                        cv2.warpPerspective(
                            other.astype(np.uint8), H, (w, h), flags=cv2.INTER_NEAREST
                        )
                        > 0
                    ) & ~valid
                    if fresh.mean() > 0.012:
                        projected = cv2.warpPerspective(alternate, H, (w, h))
                        image[fresh] = projected[fresh]
                        valid[fresh] = True
                        return True
    size = (64, 64)

    def edges(im):
        small = np.asarray(Image.fromarray(im).convert("L").resize(size), dtype=float)
        return np.hypot(sobel(small, axis=0), sobel(small, axis=1))

    def reduced(mask):
        return np.asarray(Image.fromarray(mask).resize(size, Image.Resampling.NEAREST))

    a, b = edges(image), edges(alternate)
    v, m = reduced(valid), reduced(other)
    best = (0.45, 0, 0)
    for y in range(-6, 7, 2):
        for x in range(-6, 7, 2):
            shifted = np.roll(b, (y, x), (0, 1))
            overlap = v & np.roll(m, (y, x), (0, 1))
            overlap[:7] = False
            overlap[-7:] = False
            overlap[:, :7] = False
            overlap[:, -7:] = False
            if overlap.sum() < 380:
                continue
            ax = a[overlap]
            bx = shifted[overlap]
            ax -= ax.mean()
            bx -= bx.mean()
            score = float(
                np.dot(ax, bx) / (np.linalg.norm(ax) * np.linalg.norm(bx) + 1)
            )
            if score > best[0]:
                best = (score, y, x)
    if best[0] == 0.45:
        return False
    h, w = valid.shape
    dy, dx = round(best[1] * h / 64), round(best[2] * w / 64)
    fresh = np.roll(other, (dy, dx), (0, 1)) & ~valid
    if dy > 0:
        fresh[:dy] = False
    if dy < 0:
        fresh[dy:] = False
    if dx > 0:
        fresh[:, :dx] = False
    if dx < 0:
        fresh[:, dx:] = False
    if fresh.mean() < 0.012:
        return False
    image[fresh] = np.roll(alternate, (dy, dx), (0, 1))[fresh]
    valid[fresh] = True
    return True


def align_architecture(rgb, mask):
    # Residual camera-pose errors tilt stone courses and window jambs. Estimate a
    # limited affine correction from long lines strictly inside the photographed wall.
    h, w = mask.shape
    lines = cv2.createLineSegmentDetector().detect(
        cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    )[0]
    if lines is None:
        return rgb, mask
    horizontal = []
    vertical = []
    for x1, y1, x2, y2 in lines.reshape(-1, 4):
        dx = x2 - x1
        dy = y2 - y1
        length = math.hypot(dx, dy)
        if length < max(10, 0.12 * min(h, w)):
            continue
        if not all(
            mask[int(y1 * (1 - t) + y2 * t), int(x1 * (1 - t) + x2 * t)]
            for t in (0.1, 0.5, 0.9)
        ):
            continue
        if abs(dy) < 0.28 * abs(dx):
            horizontal.append((dy / dx, length))
        elif abs(dx) < 0.18 * abs(dy):
            vertical.append((dx / dy, length))

    def slope(lines, span):
        if len(lines) < 4:
            return 0
        data = np.asarray(sorted(lines))
        slopes = data[:, 0]
        weights = data[:, 1]
        mid = slopes[np.searchsorted(np.cumsum(weights), weights.sum() / 2)]
        support = abs(slopes - mid) < 0.055
        if weights[support].sum() < max(span * 0.8, weights.sum() * 0.53):
            return 0
        return float(np.average(slopes[support], weights=weights[support]))

    a = slope(horizontal, w)
    b = slope(vertical, h)
    if abs(a) + abs(b) < 0.025:
        return rgb, mask
    inverse = np.array([[1, b, -b * h / 2], [a, 1, -a * w / 2]], dtype=np.float32)
    return (
        cv2.warpAffine(
            rgb, inverse, (w, h), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        ),
        cv2.warpAffine(
            mask.astype(np.uint8),
            inverse,
            (w, h),
            flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP,
        )
        > 0,
    )


def find_openings(rgb, mask, length, base, top):
    # Keep repeated dark rectangles with a brighter surround on the same storey.
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    h, w = gray.shape
    valid = gray[mask]
    if valid.size < 100:
        return []
    candidates = []
    for threshold in np.percentile(valid, [22, 35, 46]):
        binary = ((gray < threshold) & mask).astype(np.uint8)
        contours = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
        for contour in contours:
            x, y, ww, hh = cv2.boundingRect(contour)
            sw, sh = ww / w * length, hh / h * (top - base)
            if not (0.54 < sw < 2.1 and 0.85 < sh < 3.1 and 0.28 < sw / sh < 1.17):
                continue
            if (
                top - (y + hh) / h * (top - base) < 2.8
                or min(x, y, w - x - ww, h - y - hh) < 3
            ):
                continue
            if cv2.contourArea(contour) < ww * hh * 0.64:
                continue
            region = np.s_[y - 2 : y + hh + 2, x - 2 : x + ww + 2]
            if not mask[region].all():
                continue
            patch = gray[region]
            border = np.ones(patch.shape, bool)
            border[2:-2, 2:-2] = False
            contrast = float(
                np.median(patch[border]) - float(np.median(patch[2:-2, 2:-2]))
            )
            if contrast < 18:
                continue
            if any(
                abs(x + ww / 2 - u - uw / 2) < min(ww, uw) * 0.57
                and abs(y + hh / 2 - v - vh / 2) < min(hh, vh) * 0.59
                for u, v, uw, vh in candidates
            ):
                continue
            candidates.append((x, y, ww, hh))
    return [
        [
            round(x / w, 4),
            round(1 - (y + hh) / h, 4),
            round((x + ww) / w, 4),
            round(1 - y / h, 4),
        ]
        for x, y, ww, hh in candidates
        if any(
            0.8 < abs(x - u) / w * length < 8
            and abs(y - v) < hh * 0.24
            and 0.68 < uw / ww < 1.48
            and 0.72 < vh / hh < 1.4
            for u, v, uw, vh in candidates
        )
    ]


def pack(faces, destination, cameras, cache, ppm):
    from PIL import ImageFilter

    @lru_cache(maxsize=10)
    def photo(idx):
        key = cameras[idx]["id"]
        with Image.open(cache / (key + ".jpg")) as im:
            im.thumbnail((3584, 1792))
            rgb = np.array(im.convert("RGB"))
        with Image.open(cache / (key + ".png")) as mask:
            return rgb, np.array(mask.convert("L"))

    pages = []
    textures = []
    panels = []
    sources = {}
    size = 2048
    atlas = Image.new("RGBA", (size, size))
    x = 0
    y = 0
    shelf = 0

    def save_page():
        h = min(size, 2 ** math.ceil(math.log2(max(2, y + shelf + 3))))
        encoded = io.BytesIO()
        atlas.crop((0, 0, size, h)).save(encoded, format="WEBP", quality=85, method=4)
        blob = encoded.getvalue()
        name = "street-" + hashlib.sha256(blob).hexdigest()[:14] + ".webp"
        (destination / name).write_bytes(blob)
        atlas.crop((0, 0, size, h)).resize(
            (size // 4, h // 4), Image.Resampling.LANCZOS
        ).save(destination / name.replace(".webp", "-preview.webp"), quality=78)
        textures.append(name)
        pages.append(h)

    # Pack nearby blocks together so the browser can page in only local HD textures.
    def block(face):
        mid = (face[1] + face[2]) / 2
        return (int(mid[0] // 180), int(mid[1] // 180), face[0])

    for owner, a, b, n, (base, top), views in sorted(faces, key=block):
        width = int(np.clip(np.linalg.norm(b - a) * ppm, 24, 720))
        height = int(np.clip((top - base) * ppm, 36, 640))
        tiles = []
        for cost, k in views:
            rgb, mask = rectify(a, b, base, top, cameras[k], *photo(k), width, height)
            fraction = float(mask.mean())
            if fraction < 0.24:
                continue
            tiles.append((fraction - 0.003 * cost, k, rgb, mask))
        if not tiles:
            continue
        tiles.sort(key=lambda t: -t[0])
        _, idx, rgb, mask = tiles[0]
        used = [idx]
        for _, k, alt, amask in tiles[1:]:
            if (
                mask.mean() < 0.98
                and (amask & ~mask).mean() > 0.04
                and registered_fill(rgb, mask, alt, amask)
            ):
                used.append(k)
        if mask.mean() < 0.33:
            continue
        rgb, mask = align_architecture(rgb, mask)
        if x + width + 4 > size:
            x = 0
            y += shelf + 4
            shelf = 0
        if y + height + 4 > size:
            save_page()
            atlas = Image.new("RGBA", (size, size))
            x = y = shelf = 0
        tex = Image.fromarray(rgb)
        alpha = Image.fromarray(mask.astype(np.uint8) * 255)
        tex.putalpha(alpha.filter(ImageFilter.MinFilter(3)))
        atlas.paste(tex, (x + 1, y + 1))
        ids = [cameras[k]["id"] for k in used]
        for k in used:
            c = cameras[k]
            sources[c["id"]] = {key: c[key] for key in ["author", "seq", "date"]}
        ll = lambda point, n=n: [round(v, 8) for v in to_lonlat(*(point + n * 0.10))]
        panels.append(
            {
                "a": ll(a),
                "b": ll(b),
                "z": [base, top],
                "px": [x + 1.5, y + height + 0.5, x + width + 0.5, y + 1.5],
                "page": len(pages),
                "photos": ids,
                "building": owner,
                "normal": n.round(5).tolist(),
                "openings": find_openings(rgb, mask, np.linalg.norm(b - a), base, top),
                "coverage": round(float(mask.mean()), 2),
            }
        )
        x += width + 4
        shelf = max(shelf, height)
    if not panels:
        raise ValueError("No visible photographed walls")
    save_page()
    for f in panels:
        x1, y1, x2, y2 = f.pop("px")
        h = pages[f["page"]]
        f["uv"] = [x1 / size, 1 - y1 / h, x2 / size, 1 - y2 / h]
    return {
        "faces": panels,
        "sources": sources,
        "pages": len(pages),
        "textures": textures,
        "license": "CC BY-SA 4.0",
    }


def examples(data, atlas, cameras, buildings):
    footprints = STRtree(
        [
            transform(shape(f["geometry"]), project, interleaved=False)
            for f in buildings["features"]
        ]
    )
    examples = []
    for f in atlas["quarters"]:
        polygon = shape(f["geometry"])
        candidates = [p for p in data["faces"] if polygon.covers(Point(p["a"]))]
        if not candidates:
            continue
        pts = np.array([project(*p["a"]) for p in candidates])
        tree = cKDTree(pts)

        def score(item, pts=pts, tree=tree):
            i, p = item
            length = np.linalg.norm(pts[i] - project(*p["b"]))
            return (
                min(length, 23)
                * p["coverage"] ** 2
                * (1 + 0.16 * min(4, len(p["openings"])))
                * math.log(2 + len(tree.query_ball_point(pts[i], 45)))
            )

        best = max(enumerate(candidates), key=score)[1]
        a = np.array(project(*best["a"]))
        b = np.array(project(*best["b"]))
        mid = (a + b) / 2
        # The source camera is on the street side. Aim at the most legible row from that side.
        source = next(c for c in cameras if c["id"] == best["photos"][0])
        normal = np.array(best["normal"])
        options = []
        for c in cameras:
            eye = np.array(c["xy"])
            vector = eye - mid
            dist = np.linalg.norm(vector)
            if not 19 < dist < 54:
                continue
            frontal = vector @ normal / dist
            if frontal < 0.27:
                continue
            ray = LineString([mid + 0.4 * vector / dist, eye])
            if len(footprints.query(ray, predicate="intersects")):
                continue
            options.append((abs(dist - 34) + abs(frontal - 0.55) * 26, eye))
        eye = min(options, key=lambda o: o[0])[1] if options else np.array(source["xy"])
        dist = np.linalg.norm(mid - eye)
        target_z = min(12, max(4, best["z"][1] * 0.40))
        rise = dist * 0.48
        target = mid + (mid - eye) * target_z / rise
        # Leave space around the frontage only where the virtual camera remains in the street.
        setback = 0
        for distance in (0.40, 0.20):
            wide = target + (eye - target) * 2**distance
            ray = LineString([mid + 0.4 * (eye - mid) / dist, wide])
            if not len(footprints.query(ray, predicate="intersects")):
                setback = distance
                break
        examples.append(
            {
                "name": f["properties"]["name"],
                "center": to_lonlat(*mid),
                "camera": to_lonlat(*eye),
                "groundTarget": to_lonlat(*target),
                "eyeHeight": round(target_z + rise, 2),
                "setback": setback,
            }
        )
    return examples


def build(cache, atlas, site, cameras):
    for directory, buildings, boundary, ppm in [
        (root / "cadet", site["fine"], box(*site["bounds"]).buffer(0.00010), 20),
        (
            atlas_dir,
            unpack(atlas_dir / "buildings.json.gz"),
            shape(atlas["boundary"]["geometry"]),
            14,
        ),
    ]:
        region = transform(boundary, project, interleaved=False)
        data = pack(
            walls(buildings, region, cameras, directory != atlas_dir),
            directory,
            cameras,
            cache,
            ppm,
        )
        if directory == atlas_dir:
            data["examples"] = examples(data, atlas, cameras, buildings)
            add_corner(data, buildings, project, to_lonlat)
        temp = directory / "facades.json.gz.tmp"
        temp.write_bytes(
            gzip.compress(
                json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
                mtime=0,
            )
        )
        temp.replace(directory / "facades.json.gz")
        print(
            directory.name,
            len(data["faces"]),
            "pans",
            len({f["building"] for f in data["faces"]}),
            "volumes",
            len(data["sources"]),
            "photos",
            data["pages"],
            "textures",
            flush=True,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--images-only", action="store_true")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    atlas, site, cameras = inputs(args.cache)
    print("Panoramas sélectionnés", len(cameras), flush=True)
    prepare_images(cameras, args.cache)
    if not args.images_only:
        build(args.cache, atlas, site, cameras)
