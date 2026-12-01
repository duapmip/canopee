"""Estimate the directional canopy envelope from open IGN heights near municipal tree points."""

import argparse
from collections import defaultdict
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree
from shapely import STRtree, points
from common import unpack, metric, project, write_json, DATA
from terrain import read_tiles
from sources import lidar


def build(cache):
    cache.mkdir(parents=True, exist_ok=True)
    lidar(cache)
    sample = read_tiles(cache)
    atlas = unpack("atlas.json.gz")
    trees = [f for f in atlas["trees"] if f["properties"]["h"] > 0]
    crowns = unpack("canopy-2021.json.gz")["crowns"]
    buildings = STRtree([metric(f) for f in unpack("buildings.json.gz")["features"]])
    centres = np.array([project(*f["geometry"]["coordinates"]) for f in trees])
    neighbours = cKDTree(centres)
    measured = {}
    pooled = defaultdict(list)
    for i, f in enumerate(trees):
        p = f["properties"]
        h = p["h"]
        ll = f["geometry"]["coordinates"]
        c = crowns.get(p["id"], {})
        if c.get("h") != h or c.get("xy") != ll:
            c = {}
        r = min(h / 2, 6, max(1.5, 0.3 * h))
        rx, ry = c.get("a", r), c.get("b", r)
        limit = max(rx, ry) * 1.1
        x, y = np.meshgrid(
            np.arange(-limit, limit + 0.1, 0.5), np.arange(-limit, limit + 0.1, 0.5)
        )
        xy = np.column_stack([x.ravel(), y.ravel()])
        angle = c.get("angle", 0)
        nx = (xy[:, 0] * np.cos(angle) + xy[:, 1] * np.sin(angle)) / rx
        ny = (-xy[:, 0] * np.sin(angle) + xy[:, 1] * np.cos(angle)) / ry
        radius = np.hypot(nx, ny)
        coords = xy + centres[i]
        z = sample(coords) / h
        valid = (
            (radius <= 1.09)
            & (neighbours.query(coords)[1] == i)
            & (z > 0.40)
            & (z < 1.24)
        )
        hits = buildings.query(points(coords), predicate="intersects")
        valid[hits[0]] = False
        if valid.sum() < 36 or not 0.72 < np.percentile(z[valid], 93) < 1.17:
            continue
        angles = np.arctan2(ny, nx)
        ring = []
        for threshold in (0.42, 0.64, 0.82):
            row = []
            for a in np.arange(12) * np.pi / 6:
                good = valid & (z >= threshold) & (np.cos(angles - a) > 0.90)
                row.append(
                    np.percentile(radius[good], 87) if good.sum() >= 2 else np.nan
                )
            if np.isfinite(row).sum() < 9:
                break
            row = np.array(row)
            ix = np.flatnonzero(np.isfinite(row))
            vals = np.interp(np.arange(12), ix, row[ix], period=12)
            ring.extend(np.rint(np.clip(vals, 0.15, 1.08) * 100).astype(int).tolist())
        if len(ring) != 36:
            continue
        measured[p["id"]] = [h, ll, ring]
        pooled[" ".join(filter(None, [p["genus"], p["species"]]))].append(ring)
        pooled[p["genus"]].append(ring)
    profiles = {
        k: np.median(v, axis=0).round().astype(int).tolist()
        for k, v in pooled.items()
        if k and len(v) >= 2
    }
    write_json(
        DATA / "arbres" / "silhouettes.json.gz", dict(trees=measured, profiles=profiles)
    )
    print("Couronnes exploitables", len(measured), "profils", len(profiles))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cache", type=Path)
    build(p.parse_args().cache)
