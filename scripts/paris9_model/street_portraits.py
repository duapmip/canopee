"""Rectify the observable part of each street elevation from its own Panoramax camera."""

import concurrent.futures
import json
from collections import defaultdict
from pathlib import Path
from urllib.request import urlopen

import cv2
import numpy as np
from photo_review import OCCLUDED_VIEWS, REPLACED_WALLS, REPLACEMENTS
from common import OUTPUT, local_xy, metric, project, unpack, write_json
from elevations import rectify
from PIL import Image
from publish import as_lonlat, source
from scipy.spatial import cKDTree
from shapely import STRtree, make_valid
from shapely.geometry import LineString
from window_frames import build as add_frames


def prepare(cache, fill_gaps=False):
    cv2.setNumThreads(1)
    data = unpack("maquette/walls.json.gz")
    cams = json.loads((cache / "cameras.json").read_text())
    camera_xy = np.column_stack(project(*np.asarray([c[1:3] for c in cams]).T))
    tree = cKDTree(camera_xy)
    buildings = [make_valid(metric(f)) for f in unpack("buildings.json.gz")["features"]]
    footprints = STRtree(buildings)
    boundary = metric(unpack("atlas.json.gz")["boundary"])
    district = set(footprints.query(boundary, predicate="intersects"))
    own = set(data["authored"])
    if fill_gaps:
        own.update(
            int(p.stem.split("-")[0]) for p in (cache / "portraits").glob("*.json")
        )
    order = defaultdict(list)
    for i, wall in enumerate(data["walls"]):
        owner, x1, y1, x2, y2, lo, hi, court = wall[:8]
        if i in own or owner not in district or court or hi - lo < 55 or lo > 35:
            continue
        a, b = np.array([x1, y1]) / 10, np.array([x2, y2]) / 10
        length = np.linalg.norm(b - a)
        if length < 3.6:
            continue
        coords = np.array([project(*as_lonlat(p)) for p in (a, b)])
        mid = coords.mean(axis=0)
        delta = coords[1] - coords[0]
        normal = np.array([delta[1], -delta[0]]) / np.linalg.norm(delta)
        ks = tree.query_ball_point(mid, 62)
        if not ks:
            continue
        ks = np.array(ks)
        v = camera_xy[ks] - mid
        distance = np.maximum(0.1, np.linalg.norm(v, axis=1))
        incidence = v @ normal / distance
        heading = np.radians([cams[k][3] for k in ks])
        fov = np.array([cams[k][4] for k in ks])
        forwards = np.c_[np.sin(heading), np.cos(heading)]
        towards = (-v * forwards).sum(axis=1) / distance
        good = (
            (distance > 4)
            & (incidence > (0.31 if fill_gaps else 0.52))
            & (
                (fov > 300)
                | (towards > np.cos(np.radians(fov * (0.49 if fill_gaps else 0.37))))
            )
        )
        scores = (
            (distance + 6)
            / (incidence.clip(0.1, 1) ** 2)
            * np.where(fov > 300, 0.67, 1.0)
        )
        accepted = []
        for k in ks[good][np.argsort(scores[good])]:
            if any(
                np.linalg.norm(camera_xy[k] - camera_xy[last]) < 3 for last in accepted
            ):
                continue
            visible = True
            for u in (0.27, 0.50, 0.73) if fill_gaps else (0.12, 0.5, 0.88):
                pt = coords[0] + u * delta
                ray = LineString([pt + normal * 0.38, camera_xy[k]])
                if any(
                    j != owner for j in footprints.query(ray, predicate="intersects")
                ):
                    visible = False
                    break
            if not visible:
                continue
            order[int(k)].append((i, len(accepted), coords))
            accepted.append(k)
            if len(accepted) == (3 if fill_gaps else 2):
                break
    print(
        "Cameras",
        len(order),
        "candidate walls",
        len({f[0] for v in order.values() for f in v}),
        flush=True,
    )
    dest = cache / "portraits"
    dest.mkdir(exist_ok=True)

    def capture(item):
        k, targets = item
        c = cams[k]
        url = c[-1]
        if c[4] > 300:
            try:
                meta = json.load(
                    urlopen(
                        f"https://api.panoramax.xyz/api/collections/{c[9]}/items/{c[0]}",
                        timeout=10,
                    )
                )
                url = meta["assets"].get("hd", meta["assets"]["sd"])["href"]
            except (OSError, ValueError, KeyError):
                pass
        try:
            with urlopen(url, timeout=12) as res:
                photo = cv2.imdecode(
                    np.frombuffer(res.read(), "u1"),
                    cv2.IMREAD_REDUCED_COLOR_2 if c[4] > 300 else cv2.IMREAD_COLOR,
                )
            if photo is None:
                return
        except (OSError, ValueError):
            return
        for i, priority, (a, b) in targets:
            f = data["walls"][i]
            lo = max(3.0, f[5] / 10)
            hi = f[6] / 10
            if hi - lo < 3:
                continue
            im, valid = rectify(c, a, b, lo, hi, photo, 28)
            h, w = valid.shape
            # Keep full rectangular strips within the camera frustum. Trim the skyline,
            # foliage, washed-out frames and asphalt instead of stretching them onto a wall.
            blue, green, red = im.astype("float32").transpose(2, 0, 1)
            sky = (blue > red * 1.14) & (blue > green * 1.06) & (blue > 128)
            leaves = (green > red * 1.14) & (green > blue * 1.10)
            valid &= ~(sky | leaves | ((im.min(2) > 230) & (np.ptp(im, axis=2) < 14)))
            best = None
            for left, right in [
                (0.01, 0.99),
                (0.05, 0.95),
                (0.12, 0.88),
                (0.02, 0.69),
                (0.31, 0.98),
                (0.22, 0.78),
            ]:
                x0, x1 = round(w * left), round(w * right)
                row = valid[:, x0:x1].mean(axis=1)
                row = cv2.blur(row.reshape(-1, 1), (1, max(3, h // 24))).ravel() > 0.91
                for run in np.split(
                    np.flatnonzero(row),
                    np.flatnonzero(np.diff(np.flatnonzero(row)) > 1) + 1,
                ):
                    if len(run) < max(18, h * 0.19):
                        continue
                    y0, y1 = int(run[0]), int(run[-1] + 1)
                    patch = im[y0:y1, x0:x1]
                    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
                    if (
                        gray.std() < 20
                        or np.mean(abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0))) < 12
                    ):
                        continue
                    score = (x1 - x0) * (y1 - y0) / (h * w)
                    if score > 0.22 and (not best or score > best[0]):
                        best = (score, x0, y0, x1, y1)
            if not best:
                continue
            quality, x0, y0, x1, y1 = best
            p = dest / f"{i}-{priority}"
            cv2.imwrite(
                str(p) + ".webp", im[y0:y1, x0:x1], [cv2.IMWRITE_WEBP_QUALITY, 88]
            )
            p.with_suffix(".json").write_text(
                json.dumps(
                    [
                        k,
                        quality,
                        0.025 + 0.95 * x0 / (w - 1),
                        0.025 + 0.95 * (x1 - 1) / (w - 1),
                        hi - 0.2 - (hi - 0.2 - lo - 0.35) * (y1 - 1) / (h - 1),
                        hi - 0.2 - (hi - 0.2 - lo - 0.35) * y0 / (h - 1),
                    ]
                )
            )

    with concurrent.futures.ThreadPoolExecutor(12) as pool:
        for i, _ in enumerate(pool.map(capture, order.items())):
            if i % 150 == 0:
                print("camera", i, flush=True)
    pack(cache, data, cams)


def alignment(im):
    gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    if w < 86 or h < 73:
        return 0
    detector = cv2.createLineSegmentDetector(cv2.LSD_REFINE_NONE)
    lines = detector.detect(gray)[0]
    if lines is None:
        return 0
    a = lines.reshape(-1, 4)[:, 2:] - lines.reshape(-1, 4)[:, :2]
    length = np.linalg.norm(a, axis=1)
    angle = np.rad2deg(np.arctan2(np.abs(a[:, 1]), np.abs(a[:, 0])))
    # At least two distinct window jambs and two level mouldings or lintels.
    horizontal = (angle < 8) & (length > max(12, 0.075 * w))
    vertical = (angle > 82) & (length > max(12, 0.09 * h))
    if horizontal.sum() < 3 or vertical.sum() < 3:
        return 0
    keep = length > 12
    aligned = length[horizontal | vertical].sum() / max(1, length[keep].sum())
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    foliage = (hsv[:, :, 0] >= 24) & (hsv[:, :, 0] <= 82) & (hsv[:, :, 1] > 60)
    if foliage.mean() > 0.20 or aligned < 0.38:
        return 0
    return min(1, float(aligned))


def uncovered_bay(primary, alternate, wall_length):
    """Keep one unobserved, architecturally legible rectangle from a second camera."""
    _, path, sample = alternate
    k, score, l, r, lo, hi = sample
    _, _, left, right, bottom, top = primary[2]
    choices = [
        (l, min(r, left), lo, hi),
        (max(l, right), r, lo, hi),
        (l, r, lo, min(hi, bottom)),
        (l, r, max(lo, top), hi),
    ]
    choices = [
        c for c in choices if (c[1] - c[0]) * wall_length >= 2.8 and c[3] - c[2] >= 2.6
    ]
    for a, b, z0, z1 in sorted(
        choices, key=lambda c: (c[1] - c[0]) * (c[3] - c[2]), reverse=True
    ):
        if (b - a) * (z1 - z0) * wall_length < 12:
            continue
        image = cv2.imread(str(path.with_suffix(".webp")))
        h, w = image.shape[:2]
        x0, x1 = round(w * (a - l) / (r - l)), round(w * (b - l) / (r - l))
        y0, y1 = round(h * (hi - z1) / (hi - lo)), round(h * (hi - z0) / (hi - lo))
        if not alignment(image[y0:y1, x0:x1]):
            continue
        return (score, path, [k, score, a, b, z0, z1], (x0, y0, x1, y1))


def pack(cache, data, cams, supplement=False, excluded=(), high_resolution=None):
    excluded = OCCLUDED_VIEWS.union(excluded)
    samples = defaultdict(list)
    indices = {c[0]: k for k, c in enumerate(cams)}
    for path in sorted((cache / "portraits").glob("*.json")):
        i, rank = map(int, path.stem.split("-"))
        sample = json.loads(path.read_text())
        if isinstance(sample[0], str):
            sample[0] = indices[sample[0]]
        if i in REPLACED_WALLS or (i, cams[sample[0]][0]) in excluded:
            continue
        confidence = alignment(cv2.imread(str(path.with_suffix(".webp"))))
        if not confidence:
            continue
        score = sample[1] * (1 - 0.09 * rank) * confidence
        samples[i].append((score, path, sample))
    selected = []
    for i, options in samples.items():
        options.sort(key=lambda v: -v[0])
        primary = options[0]
        selected.append((i, (*primary, None)))
        if supplement:
            wall = data["walls"][i]
            length = np.linalg.norm(np.array(wall[3:5]) - wall[1:3]) / 10
            for other in options[1:]:
                if other[2][0] == primary[2][0]:
                    continue
                patch = uncovered_bay(primary, other, length)
                if patch:
                    selected.append((i, patch))
                    break
    faces = []
    textures = []
    sources = {}
    x = y = row = 0
    canvas = None
    size = 2048

    def save():
        if canvas is None:
            return
        out = OUTPUT / textures[-1]
        canvas.save(out, quality=87, method=4)
        canvas.resize((256, 256), Image.Resampling.LANCZOS).save(
            out.with_name(out.stem + "-preview.webp"), quality=78
        )

    walls = data["walls"]
    # Preserve sensor resolution for the largest observable surface in each 300 m cell.
    # This includes the two street-level examples without retaining full street panoramas.
    selected_walls = set()
    if high_resolution:
        cells = {}
        for i, (_, _, sample, _) in selected:
            f = walls[i]
            area = (
                np.hypot(f[3] - f[1], f[4] - f[2])
                / 10
                * (sample[3] - sample[2])
                * (sample[5] - sample[4])
            )
            cell = (f[1] // 3000, f[2] // 3000)
            if area > 40 and (cell not in cells or area > cells[cell][0]):
                cells[cell] = (area, i)
        selected_walls = {i for _, i in cells.values()} | {53901, 34512}
    # Pack nearby buildings together to bound HD texture downloads to the current view.
    for i, (_, path, (k, coverage, l, r, lo, hi), crop) in sorted(
        selected,
        key=lambda item: (
            walls[item[0]][1] // 1800,
            walls[item[0]][2] // 1800,
            item[0],
        ),
    ):
        im = Image.open(path.with_suffix(".webp")).convert("RGB")
        if crop:
            im = im.crop(crop)
        if high_resolution and i in selected_walls:
            detailed = high_resolution(cams[k], walls[i], l, r, lo, hi, im)
            if detailed is not None:
                im = detailed
        w, h = im.size
        if canvas is None or x + w + 4 > size:
            if canvas is not None:
                y += row
            row = x = 0
        if canvas is None or y + h + 4 > size:
            save()
            prefix = "front" if supplement else "streetview"
            textures.append(f"{prefix}-{len(textures):02}.webp")
            canvas = Image.new("RGB", (size, size))
            x = y = row = 0
        canvas.paste(
            Image.fromarray(
                np.pad(np.array(im), ((2, 2), (2, 2), (0, 0)), mode="edge")
            ),
            (x, y),
        )
        f = walls[i]
        a, b = np.array(f[1:3]) / 10, np.array(f[3:5]) / 10
        d = b - a
        n = np.array([d[1], -d[0]]) / np.linalg.norm(d)
        shot = cams[k][0]
        sources[shot] = source(cams[k])
        if supplement:
            sources[shot]["viewer"] = "https://panoramax.xyz"
        faces.append(
            {
                "kind": "street-photo",
                "building": f[0],
                "wall": i,
                "a": as_lonlat(a + l * d + n * 0.145),
                "b": as_lonlat(a + r * d + n * 0.145),
                "normal": n.round(5).tolist(),
                "z": [round(lo, 2), round(hi, 2)],
                "photos": [shot],
                "page": len(textures) - 1,
                "openings": [],
                "uv": [
                    (x + 2.5) / size,
                    1 - (y + h + 1.5) / size,
                    (x + w + 1.5) / size,
                    1 - (y + 2.5) / size,
                ],
            }
        )
        x += w + 4
        row = max(row, h + 4)
    save()
    examples = []
    views = (
        [(53901, "Rue des Mathurins", 8), (34512, "Rue Condorcet", 9)]
        if supplement
        else [(53682, "Rue Scribe", 18), (22241, "Rue Le Peletier", 18)]
    )
    for wall, label, distance in views:
        face = next((f for f in faces if f["wall"] == wall), None)
        if not face:
            continue
        row = walls[wall]
        mid = (np.array(row[1:3]) + np.array(row[3:5])) / 20
        if supplement:
            mid = local_xy(np.array([face["a"], face["b"]])).mean(axis=0)
        normal = np.array(face["normal"])
        target = sum(face["z"]) / 2
        lift = distance * 0.48 if supplement else 7
        examples.append(
            {
                "name": label,
                "center": as_lonlat(mid),
                "camera": as_lonlat(mid + normal * distance),
                "groundTarget": as_lonlat(mid - normal * distance * target / lift),
                "eyeHeight": target + lift,
                "setback": 0 if supplement else 0.25,
            }
        )
    if not supplement:
        # Keep manually registered photographs when rebuilding the automatic survey.
        for item in REPLACEMENTS:
            faces.append(dict(item["face"], page=len(textures)))
            textures.append(item["texture"])
            examples.append(item["example"])
            sources.update(item["sources"])
    write_json(
        OUTPUT / ("fronts.json.gz" if supplement else "streetviews.json.gz"),
        {
            "faces": faces,
            "textures": textures,
            "sources": sources,
            "examples": examples,
        },
    )
    if not supplement:
        add_frames()
    print(
        "Published",
        len(faces),
        "elevations on",
        len({f["building"] for f in faces}),
        "buildings",
        len(textures),
        "atlases",
        flush=True,
    )


if __name__ == "__main__":
    import sys

    prepare(Path(sys.argv[1]), "--fill-gaps" in sys.argv)
