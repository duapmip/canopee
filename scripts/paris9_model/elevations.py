"""Reconstruct wall elevations from open street-camera observations and surveyed footprints."""

import argparse
import json
import math
import time
import concurrent.futures
from collections import defaultdict
from pathlib import Path
from urllib.request import urlopen, Request
import cv2
import numpy as np
from scipy.spatial import cKDTree
from shapely import STRtree, make_valid
from shapely.geometry import LineString, Point, shape
from common import unpack, metric, project, lonlat, local_xy


def setup(cache):
    buildings = unpack("buildings.json.gz")["features"]
    apur = json.loads((cache / "apur.json").read_text())
    ag = [make_valid(shape(f["geometry"])) for f in apur]
    at = STRtree(ag)
    geom = [make_valid(metric(f)) for f in buildings]
    tree = STRtree(geom)
    boundary = metric(unpack("atlas.json.gz")["boundary"])
    quarters = [metric(f) for f in unpack("atlas.json.gz")["quarters"]]
    src = json.loads((cache / "cameras.json").read_text())
    # Sampling one view per 9 m and direction keeps independent views and removes near duplicates.
    cells = {}
    for c in sorted(src, key=lambda v: v[10], reverse=True):
        x, y = project(*c[1:3])
        key = (int(x // 9), int(y // 9), int(c[3] // 50) if c[4] < 300 else -1)
        if key not in cells:
            cells[key] = (x, y, c)
    pts = np.array([v[:2] for v in cells.values()])
    cams = [v[2] for v in cells.values()]
    ci = cKDTree(pts)
    headings = np.radians([c[3] for c in cams])
    forward = np.column_stack([np.sin(headings), np.cos(headings)])
    fovs = np.array([c[4] for c in cams])
    heights = np.array([f["properties"]["h"] for f in buildings])
    bases = np.array([f["properties"].get("base", 0) for f in buildings])
    faces = []
    periods = []
    district = []
    ward_ids = []
    observed = defaultdict(list)
    for i, poly in enumerate(geom):
        intersect = at.query(poly, predicate="intersects")
        p = {}
        if len(intersect):
            j = max(intersect, key=lambda k: ag[k].intersection(poly).area)
            if ag[j].intersection(poly).area >= poly.area * 0.2:
                p = {k.lower(): v for k, v in apur[j]["properties"].items()}
        period = p.get("c_perconst") or 99
        if poly.intersects(boundary):
            district.append(i)
        ward_ids.append(
            next(
                (
                    k
                    for k, q in enumerate(quarters)
                    if q.covers(poly.representative_point())
                ),
                -1,
            )
        )
        periods.append([period, p.get("c_toiture_mat"), p.get("c_forme_toit")])
        if heights[i] <= bases[i]:
            continue
        for g in poly.geoms if poly.geom_type == "MultiPolygon" else [poly]:
            if g.geom_type != "Polygon":
                continue
            for ringno, ring in enumerate([g.exterior, *g.interiors]):
                points = np.asarray(ring.coords)
                for a, b in zip(points[:-1], points[1:]):
                    vec = b - a
                    length = np.linalg.norm(vec)
                    if length < 0.45:
                        continue
                    mid = (a + b) / 2
                    normal = np.array([vec[1], -vec[0]]) / length
                    if bool(ring.is_ccw) == bool(ringno):
                        normal = -normal
                    # Orient texture left-to-right as seen from outside.
                    if np.dot(normal, [vec[1], -vec[0]]) < 0:
                        a, b = b, a
                    neighbours = tree.query(
                        Point(mid + normal * 0.38), predicate="intersects"
                    )
                    blank_to = max(
                        (
                            heights[j]
                            for j in neighbours
                            if j != i and bases[j] <= bases[i] + 1
                        ),
                        default=bases[i],
                    )
                    base = max(bases[i], blank_to)
                    if heights[i] - base < 0.32:
                        continue
                    ids = []
                    if (
                        not ringno
                        and length >= 2.6
                        and heights[i] - base >= 3
                        and base < 4
                    ):
                        ks = np.array(ci.query_ball_point(mid, 41), dtype=int)
                        if len(ks):
                            delta = pts[ks] - mid
                            dd = np.maximum(0.01, np.linalg.norm(delta, axis=1))
                            incidence = delta @ normal / dd
                            look = (-delta * forward[ks]).sum(axis=1) / dd
                            valid = (
                                (dd >= 3.3)
                                & (incidence > 0.31)
                                & (
                                    (fovs[ks] > 300)
                                    | (look > np.cos(np.radians(fovs[ks] * 0.40)))
                                )
                            )
                            scores = (
                                dd
                                / (incidence.clip(0.25, 1) ** 1.4)
                                * np.where(fovs[ks] > 300, 0.67, 1.0)
                            )
                            for k in ks[valid][np.argsort(scores[valid])]:
                                v = pts[k] - mid
                                ray = LineString(
                                    [mid + 0.28 * v / np.linalg.norm(v), pts[k]]
                                )
                                hits = tree.query(ray, predicate="intersects")
                                if any(
                                    j != i and bases[j] < 3 and heights[j] > 3
                                    for j in hits
                                ):
                                    continue
                                if ids and np.linalg.norm(pts[k] - pts[ids[0]]) < 3.6:
                                    continue
                                ids.append(int(k))
                                if len(ids) == 3:
                                    break
                    loc = local_xy(np.column_stack(lonlat(*np.array([a, b]).T)))
                    fid = len(faces)
                    faces.append(
                        [
                            i,
                            *np.rint(loc.ravel() * 10).astype(int).tolist(),
                            round(base * 10),
                            round(heights[i] * 10),
                            int(ringno > 0 or blank_to > bases[i] + 1),
                            ids,
                        ]
                    )
                    for k in ids:
                        observed[k].append([fid, a.tolist(), b.tolist()])
    (cache / "walls.json").write_text(
        json.dumps(
            dict(
                faces=faces,
                periods=periods,
                district=district,
                wards=ward_ids,
                cams=cams,
                observed=observed,
            ),
            separators=(",", ":"),
        )
    )
    print(
        "walls",
        len(faces),
        "cameras to inspect",
        len(observed),
        "multiview",
        sum(len(f[-1]) >= 2 for f in faces),
        flush=True,
    )


def rectify(c, a, b, lo, hi, photo, ppm=7, *, size=(720, 640), inset=True):
    width = max(40, min(size[0], round(np.linalg.norm(b - a) * ppm)))
    height = max(45, min(size[1], round((hi - lo) * ppm)))
    cxy = np.array(project(*c[1:3]))
    margin = 0.025 if inset else 0
    dest = a + (b - a) * np.linspace(margin, 1 - margin, width)[:, None] - cxy
    top = hi - (0.2 if inset else 0)
    bottom = lo + (0.35 if inset else 0)
    z = np.linspace(top, bottom, height)[:, None] - 2
    hd, pitch, roll = np.radians([c[3], c[5], c[6]])
    side = dest[:, 0] * np.cos(hd) - dest[:, 1] * np.sin(hd)
    ahead = dest[:, 0] * np.sin(hd) + dest[:, 1] * np.cos(hd)
    front = ahead * np.cos(pitch) + z * np.sin(pitch)
    up = z * np.cos(pitch) - ahead * np.sin(pitch)
    right = side * np.cos(roll) - up * np.sin(roll)
    vertical = up * np.cos(roll) + side * np.sin(roll)
    ph, pw = photo.shape[:2]
    if c[4] > 300:
        u = (0.5 + (np.arctan2(right, front) - np.radians(c[7])) / (2 * np.pi)) % 1
        v = 0.5 - np.arctan2(vertical, np.hypot(right, front)) / np.pi
        valid = np.ones_like(u, dtype=bool)
    else:
        f = 0.5 * pw / np.tan(np.radians(c[4] / 2))
        den = np.maximum(0.2, front)
        u = 0.5 + right / den * f / pw
        v = 0.5 - vertical / den * f / ph
        valid = (front > 1) & (u > 0.025) & (u < 0.975) & (v > 0.025) & (v < 0.975)
    rgb = cv2.remap(
        photo,
        (u * (pw - 1)).astype("f"),
        (v * (ph - 1)).astype("f"),
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE,
    )
    return rgb, valid


def analyse(cache):
    db = json.loads((cache / "walls.json").read_text())
    cams = db["cams"]
    faces = db["faces"]
    sampled = cache / "observations"
    sampled.mkdir(exist_ok=True)

    def camera(item):
        k, targets = item
        k = int(k)
        c = cams[k]
        record = sampled / f"{k}.json"
        if record.exists():
            return
        for attempt in range(3):
            try:
                blob = urlopen(
                    Request(c[-1], headers={"User-Agent": "Canopee-local/1.0"}),
                    timeout=14,
                ).read()
                img = cv2.imdecode(
                    np.frombuffer(blob, "u1"), cv2.IMREAD_REDUCED_COLOR_2
                )
                if img is None:
                    raise ValueError("invalid photograph")
                break
            except (OSError, ValueError):
                if attempt == 2:
                    return
                time.sleep(0.25 * (attempt + 1))
        found = []
        for fid, aa, bb in targets:
            f = faces[fid]
            lo, hi = f[5] / 10, f[6] / 10
            a, b = np.array(aa), np.array(bb)
            im, valid = rectify(c, a, b, lo, hi, img)
            # Sample only upper masonry. Exclude blue sky, foliage, glass, asphalt and signage.
            rgb = im[:, :, ::-1].astype(float)
            r, g, blue = rgb.transpose(2, 0, 1)
            mask = (
                valid
                & (r > 75)
                & (r < 242)
                & (g > 65)
                & (blue > 45)
                & (g < r * 1.045)
                & (blue < g * 1.035)
                & (r < g * 1.43)
            )
            h, w = r.shape
            mask[: int(h * 0.10)] = False
            mask[int(h * 0.76) :] = False
            if mask.sum() < max(70, h * w * 0.052):
                continue
            colour = np.percentile(rgb[mask], 62, axis=0).round().astype(int).tolist()
            # Vertical window spacing from repeated edges in the visible upper floors.
            gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype("f")
            use = valid.copy()
            use[: int(h * 0.16)] = False
            use[int(h * 0.77) :] = False
            gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0))
            prof = (gx * use).sum(0) / np.maximum(1, use.sum(0))
            prof -= np.mean(prof)
            length = np.linalg.norm(b - a)
            best = 0
            score = 0.0
            for dx in range(
                max(4, math.ceil(w * 1.75 / length)),
                min(w // 2, math.floor(w * 4.8 / length)) + 1,
            ):
                u = prof[:-dx]
                v = prof[dx:]
                corr = float(
                    np.dot(u, v) / max(1, np.linalg.norm(u) * np.linalg.norm(v))
                )
                if corr > score:
                    best = dx
                    score = corr
            pitch = (
                round(length * best / w, 2) if score > 0.46 and w > best * 2.7 else 0
            )
            found.append([fid, colour, pitch, round(mask.mean(), 3), k])
        record.write_text(json.dumps(found, separators=(",", ":")))

    with concurrent.futures.ThreadPoolExecutor(12) as pool:
        for i, _ in enumerate(pool.map(camera, db["observed"].items())):
            if i % 500 == 0:
                print("images", i, flush=True)
    print("photographs inspected", len(list(sampled.glob("*.json"))), flush=True)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("stage", choices=["setup", "analyse"])
    args.add_argument("cache", type=Path)
    a = args.parse_args()
    {"setup": setup, "analyse": analyse}[a.stage](a.cache)
