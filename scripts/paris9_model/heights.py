"""Reconcile footprints without IGN wall heights against Apur and the LiDAR surface."""

import json
import numpy as np
from shapely import contains_xy, make_valid, STRtree
from shapely.geometry import shape, Point
from common import metric, local_xy, lonlat


def recover(cache, buildings, sample):
    footprints = [make_valid(metric(f)) for f in buildings]
    apur = json.loads((cache / "apur.json").read_text())
    apur_shapes = [make_valid(shape(f["geometry"])) for f in apur]
    hit = STRtree(apur_shapes)
    heights = np.array([f["properties"]["h"] for f in buildings], float)
    bases = [f["properties"].get("base", 0) for f in buildings]
    recovered = {}
    for owner in np.where(heights == 0)[0]:
        p = footprints[owner]
        if p.area < 2:
            continue
        matches = hit.query(p, predicate="intersects")
        if not len(matches):
            continue
        match = max(matches, key=lambda j: p.intersection(apur_shapes[j]).area)
        if p.intersection(apur_shapes[match]).area < 0.50 * p.area:
            continue
        reference = apur[match]["properties"].get("h_med") or 0
        if reference < 2:
            continue
        w, s, e, n = p.bounds
        x, y = np.meshgrid(np.arange(w + 0.25, e, 0.5), np.arange(s + 0.25, n, 0.5))
        inside = contains_xy(p.buffer(-0.3), x, y)
        raw = sample(np.column_stack([x[inside], y[inside]]))
        good = raw[np.isfinite(raw) & (raw > 2) & (raw < 100)]
        if len(good) < max(5, 0.65 * len(raw)) or abs(
            np.median(good) - reference
        ) > max(3.5, 0.20 * reference):
            continue
        h = round(float(np.percentile(good, 17)), 1)
        if h <= bases[owner] + 0.5:
            continue
        recovered[int(owner)] = h
        heights[owner] = h
    tree = STRtree(footprints)
    extra = []
    for owner, h in recovered.items():
        p = footprints[owner]
        for poly in p.geoms if p.geom_type == "MultiPolygon" else [p]:
            if poly.geom_type != "Polygon":
                continue
            for court, ring in enumerate([poly.exterior, *poly.interiors]):
                points = np.asarray(ring.coords)
                for a, b in zip(points[:-1], points[1:]):
                    if bool(ring.is_ccw) == bool(court):
                        a, b = b, a
                    dx, dy = b - a
                    length = np.hypot(dx, dy)
                    if length < 0.45:
                        continue
                    mid = (a + b) / 2 + np.array([dy, -dx]) / length * 0.38
                    near = tree.query(Point(mid), predicate="intersects")
                    low = max(
                        [
                            bases[owner],
                            *(
                                heights[j]
                                for j in near
                                if j != owner and bases[j] <= bases[owner] + 1
                            ),
                        ]
                    )
                    if h - low < 0.32:
                        continue
                    coords = local_xy(np.column_stack(lonlat(*np.array([a, b]).T)))
                    extra.append(
                        [
                            owner,
                            *np.rint(coords.ravel() * 10).astype(int).tolist(),
                            round(low * 10),
                            round(h * 10),
                            int(court > 0 or low > bases[owner] + 1),
                            0,
                            0,
                            [],
                        ]
                    )
    return recovered, extra
