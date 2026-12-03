"""Resolve additional individual bays on previously untextured street walls.

Run with a temporary working directory. Raw camera frames stay in memory.
"""

import json
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen

import cv2
import numpy as np
from common import metric, project, unpack
from elevations import rectify
from PIL import Image
from publish import as_lonlat
from scipy.spatial import cKDTree
from shapely import STRtree, make_valid, union_all
from shapely.geometry import LineString, Point, shape
from sources import get
from street_portraits import alignment, pack

# Visual review of specific wall/camera pairs: a bus, foliage or a scaffold wrap
# occupies the main candidate patch. Other views of the same wall stay eligible.
OCCLUDED = {
    (54229, "55e5b15c-639a-4bf2-b534-3c3948f1ba30"),
    (17759, "41a2957e-73fb-4ec1-8929-c6e71a58126d"),
    (34866, "d9a09dd2-416a-4645-b374-4aa7ee7f26a2"),
    (17170, "46237792-911d-4fda-9944-f6c8e98ee8aa"),
    (17317, "8cf0e1f5-d398-40fc-8c28-22f7e783dc97"),
}


def camera_rows(items):
    rows = []
    for f in items:
        p, assets = f["properties"], f["assets"]
        if (
            p.get("view:azimuth") is None
            or not p.get("pers:interior_orientation", {}).get("field_of_view")
            or "sd" not in assets
        ):
            continue
        rows.append(
            [
                f["id"],
                *f["geometry"]["coordinates"][:2],
                p["view:azimuth"],
                p["pers:interior_orientation"]["field_of_view"],
                p.get("pers:pitch") or 0,
                p.get("pers:roll") or 0,
                p.get("pers:yaw") or 0,
                p.get("geovisio:producer"),
                f["collection"],
                p["datetime"][:10],
                p.get("license"),
                assets.get("hd", assets["sd"])["href"],
                assets["sd"]["href"],
            ]
        )
    return rows


def cameras(ids, cache):
    def batch(group):
        path = cache / f"cams-{group[0]}.json"
        if path.exists():
            return json.loads(path.read_text())
        query = urlencode({"ids": ",".join(group), "limit": len(group)})
        with urlopen("https://api.panoramax.xyz/api/search?" + query, timeout=30) as f:
            items = json.load(f)["features"]
        rows = camera_rows(items)
        path.write_text(json.dumps(rows))
        return rows

    with ThreadPoolExecutor(5) as pool:
        return [
            c
            for rows in pool.map(
                batch, [ids[i : i + 44] for i in range(0, len(ids), 44)]
            )
            for c in rows
        ]


def best_bay(im, valid):
    h, w = valid.shape
    blue, green, red = im.astype("float32").transpose(2, 0, 1)
    sky = (blue > red * 1.13) & (blue > green * 1.05) & (blue > 121)
    foliage = (green > red * 1.12) & (green > blue * 1.10)
    valid &= ~(sky | foliage | ((im.min(2) > 225) & (np.ptp(im, axis=2) < 14)))
    candidates = []
    for span in (1.0, 0.72, 0.5, 0.34):
        for start in np.linspace(0, 1 - span, max(1, round((1 - span) * 9) + 1)):
            x0, x1 = round(w * start), round(w * (start + span))
            if x1 - x0 < 86:
                continue
            row = (
                cv2.blur(valid[:, x0:x1].mean(axis=1).reshape(-1, 1), (1, 9)).ravel()
                > 0.93
            )
            good = np.flatnonzero(row)
            for run in np.split(good, np.flatnonzero(np.diff(good) > 1) + 1):
                if len(run) < 73:
                    continue
                y0, y1 = int(run[0]), int(run[-1] + 1)
                candidates.append(((y1 - y0) * (x1 - x0), x0, y0, x1, y1))
    for area, x0, y0, x1, y1 in sorted(candidates, reverse=True)[:12]:
        crop = im[y0:y1, x0:x1]
        if crop.std() > 20 and alignment(crop) > 0.42:
            return area / (w * h), x0, y0, x1, y1


def street_cameras(cache, streets):
    path = cache / "street-and-garden-cameras.json"
    if path.exists():
        return json.loads(path.read_text())
    rows = {}
    for street in streets:
        w, s, e, n = shape(street["geometry"]).bounds
        url = "https://api.panoramax.xyz/api/search?" + urlencode(
            {
                "bbox": f"{w - 0.00018},{s - 0.00012},{e + 0.00018},{n + 0.00012}",
                "limit": 500,
            }
        )
        while url:
            data = get(url)
            for c in camera_rows(data["features"]):
                if c[11] in {"etalab-2.0", "CC-BY-SA-4.0", "CC-BY-4.0"} and c[4] > 300:
                    rows[c[0]] = c
            url = next((v["href"] for v in data["links"] if v["rel"] == "next"), None)
    result = sorted(rows.values(), key=lambda c: c[0])
    path.write_text(json.dumps(result))
    return result


def native_patch(c, wall, left, right, lo, hi, preview):
    # Reproject the *same* exposure and surface bounds from its full sensor frame.
    # Reject HD assets with a different orientation/crop than the published preview.
    try:
        with urlopen(c[-2], timeout=18) as response:
            raw = response.read(26_000_001)
        if len(raw) > 26_000_000:
            return None
        photo = cv2.imdecode(np.frombuffer(raw, "u1"), cv2.IMREAD_COLOR)
        if photo is None:
            return None
        a, b = np.array(
            [project(*as_lonlat(np.array(pt) / 10)) for pt in (wall[1:3], wall[3:5])]
        )
        delta = b - a
        patch, valid = rectify(
            c,
            a + delta * left,
            a + delta * right,
            lo,
            hi,
            photo,
            88,
            size=(1344, 1080),
            inset=False,
        )
        if valid.mean() < 0.985:
            return None
        reduced = cv2.resize(patch, preview.size, interpolation=cv2.INTER_AREA)
        score = cv2.matchTemplate(
            np.array(preview),
            cv2.cvtColor(reduced, cv2.COLOR_BGR2RGB),
            cv2.TM_CCOEFF_NORMED,
        )[0, 0]
        if score < 0.86:
            return None
        return Image.fromarray(cv2.cvtColor(patch, cv2.COLOR_BGR2RGB))
    except (OSError, ValueError, cv2.error):
        return None


def build(cache):
    cache.mkdir(parents=True, exist_ok=True)
    cv2.setNumThreads(1)
    walls = unpack("maquette/walls.json.gz")
    cams = cameras(walls["shots"], cache)
    lookup = {c[0]: k for k, c in enumerate(cams)}
    observed = set(walls["authored"])
    for filename in ["panels", "streetviews", "monuments"]:
        observed.update(
            f.get("wall") for f in unpack(f"maquette/{filename}.json.gz")["faces"]
        )
    footprints = STRtree(
        [make_valid(metric(f)) for f in unpack("buildings.json.gz")["features"]]
    )
    owners = set(
        footprints.query(
            metric(unpack("atlas.json.gz")["boundary"]), predicate="intersects"
        )
    )
    dest = cache / "portraits"
    dest.mkdir(exist_ok=True)
    shots = defaultdict(list)
    for i, f in enumerate(walls["walls"]):
        owner, x1, y1, x2, y2, lo, hi, court = f[:8]
        if i in observed or owner not in owners or not f[10] or court or hi < 65:
            continue
        a, b = np.array(
            [project(*as_lonlat(np.array(pt) / 10)) for pt in [(x1, y1), (x2, y2)]]
        )
        if np.linalg.norm(b - a) < 3.2:
            continue
        for rank, shot in enumerate(f[10][:2]):
            k = lookup.get(walls["shots"][shot])
            if k is None:
                continue
            c = cams[k]
            if c[11] not in {"etalab-2.0", "CC-BY-SA-4.0", "CC-BY-4.0"}:
                continue
            eye = np.array(project(*c[1:3]))
            # Check both ends, because the original match tested only the centre.
            if any(
                any(
                    j != owner
                    for j in footprints.query(
                        LineString([pt + 0.035 * (eye - pt), eye]),
                        predicate="intersects",
                    )
                )
                for pt in [a + 0.12 * (b - a), b - 0.12 * (b - a)]
            ):
                continue
            shots[k].append((i, rank, a, b, max(3.0, lo / 10), hi / 10))
    print(
        "Candidate cameras",
        len(shots),
        "walls",
        len({t[0] for ts in shots.values() for t in ts}),
        flush=True,
    )

    def capture(item, panorama=False):
        k, targets = item
        c = cams[k]
        url = c[-2] if panorama else c[-1]
        if urlsplit(url).scheme != "https":
            return 0
        try:
            with urlopen(url, timeout=10) as f:
                raw = f.read(22_000_001)
                if len(raw) > 22_000_000:
                    with urlopen(c[-1], timeout=10) as sd:
                        raw = sd.read(12_000_000)
                photo = cv2.imdecode(
                    np.frombuffer(raw, "u1"),
                    cv2.IMREAD_REDUCED_COLOR_2
                    if panorama and len(raw) > 1_500_000
                    else cv2.IMREAD_COLOR,
                )
            if photo is None:
                return 0
        except (OSError, ValueError):
            return 0
        saved = 0
        for i, rank, a, b, lo, hi in targets:
            im, valid = rectify(c, a, b, lo, hi, photo, 42 if panorama else 32)
            best = best_bay(im, valid)
            if not best:
                continue
            score, x0, y0, x1, y1 = best
            h, w = valid.shape
            z = hi - 0.2
            name = dest / f"{i}-{rank}"
            cv2.imwrite(
                str(name) + ".webp", im[y0:y1, x0:x1], [cv2.IMWRITE_WEBP_QUALITY, 87]
            )
            name.with_suffix(".json").write_text(
                json.dumps(
                    [
                        c[0],
                        score,
                        0.025 + 0.95 * x0 / (w - 1),
                        0.025 + 0.95 * (x1 - 1) / (w - 1),
                        z - (z - lo - 0.35) * (y1 - 1) / (h - 1),
                        z - (z - lo - 0.35) * y0 / (h - 1),
                    ]
                )
            )
            saved += 1
        return saved

    if "--resume-streets" in sys.argv:
        shots.clear()
    # Prefer the nearest valid view in each street before trying alternate angles.
    with ThreadPoolExecutor(12) as pool:
        for i, _ in enumerate(pool.map(capture, shots.items())):
            if i % 250 == 0:
                print("camera", i, flush=True)
    streets = [
        f
        for f in unpack("atlas.json.gz")["streets"]
        if f["properties"]["name"]
        in {"Rue Drouot", "Rue des Mathurins", "Rue de Montholon"}
    ]
    streets.extend(
        f
        for f in unpack("atlas.json.gz")["parks"]
        if f["properties"]["id"] in {"109", "111"}
    )
    street = union_all([metric(f) for f in streets]).buffer(27)
    panoramas = street_cameras(cache, streets)
    offset = len(cams)
    cams.extend(panoramas)
    extras = defaultdict(list)
    if panoramas:
        positions = np.array([project(*c[1:3]) for c in panoramas])
        tree = cKDTree(positions)
        for i, f in enumerate(walls["walls"]):
            if i in observed or f[0] not in owners or f[7] or f[5] > 35 or f[6] < 65:
                continue
            a, b = np.array(
                [project(*as_lonlat(np.array(pt) / 10)) for pt in (f[1:3], f[3:5])]
            )
            mid = (a + b) / 2
            seg = b - a
            length = np.linalg.norm(seg)
            if length < 3.5 or not street.contains(Point(mid)):
                continue
            normal = np.array([seg[1], -seg[0]]) / length
            candidates = []
            for k in tree.query_ball_point(mid, 38):
                v = positions[k] - mid
                distance = np.linalg.norm(v)
                incidence = v @ normal / max(0.1, distance)
                if distance < 4 or incidence < 0.66:
                    continue
                if any(
                    any(
                        j != f[0]
                        for j in footprints.query(
                            LineString([pt + normal * 0.4, positions[k]]),
                            predicate="intersects",
                        )
                    )
                    for pt in (a + 0.08 * seg, mid, b - 0.08 * seg)
                ):
                    continue
                candidates.append((distance / incidence**2, k))
            selected = []
            for _, k in sorted(candidates):
                if any(
                    np.linalg.norm(positions[k] - positions[j]) < 4 for j in selected
                ):
                    continue
                extras[offset + k].append(
                    (i, len(selected) + 2, a, b, max(0.55, f[5] / 10), f[6] / 10)
                )
                selected.append(k)
                if len(selected) == 3:
                    break
    print(
        "Spherical viewpoints",
        len(extras),
        "street walls",
        len({t[0] for ts in extras.values() for t in ts}),
        flush=True,
    )
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda item: capture(item, True), extras.items()))
    if not any(dest.glob("*.json")):
        raise RuntimeError("No usable photographs were recovered")
    pack(
        cache,
        walls,
        cams,
        supplement=True,
        excluded=OCCLUDED,
        high_resolution=native_patch,
    )


if __name__ == "__main__":
    build(Path(sys.argv[1]))
