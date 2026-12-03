"""Find continuous measured roof pitches for metric surface mapping and exposed eaves."""

import gzip
import json
import struct
from collections import defaultdict

import numpy as np
from common import OUTPUT, local_xy, unpack, write_json
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from shapely import STRtree
from shapely.geometry import LineString, Point


def build():
    index = json.loads((OUTPUT / "roofs.json").read_text())
    measured = set(index["measured"]) - set(
        json.loads((OUTPUT / "garnier.json").read_text())["owners"]
    )
    walls = defaultdict(list)
    for owner, x, y, xx, yy, base, top, *_ in unpack("maquette/walls.json.gz")["walls"]:
        if base <= 35 and np.hypot(x - xx, y - yy) > 12:
            walls[owner].append(LineString([(x, y), (xx, yy)]))
    groups, gutters, coatings = {}, [], {}
    for group in index["groups"]:
        # Select a coherent illustrative covering from the footprint's aerial colours.
        # Only warm tile or neutral-metal palettes with a clear majority qualify.
        sw, ne = local_xy(np.array(group["bounds"]).reshape(2, 2))
        photo = np.asarray(
            Image.open(OUTPUT / (group["name"] + ".webp")).convert("RGB"), dtype=float
        )
        blob = gzip.decompress((OUTPUT / (group["name"] + ".bin.gz")).read_bytes())
        n, k = struct.unpack_from("<II", blob)
        vertices = np.frombuffer(blob, "<i2", 3 * n, 8).reshape(-1, 3)
        triangles = np.frombuffer(blob, "<u4", k, 8 + 6 * n).reshape(-1, 3)
        start = 0
        spans = []
        for end, owner in group["triangleEnds"]:
            first, start = start, end
            if owner not in measured:
                continue
            pts, face = np.unique(
                vertices[triangles[first:end]].reshape(-1, 3),
                axis=0,
                return_inverse=True,
            )
            face = face.reshape(-1, 3)
            xyz = pts[face].astype(float) / 10
            cross = np.cross(xyz[:, 1] - xyz[:, 0], xyz[:, 2] - xyz[:, 0])
            area = np.linalg.norm(cross, axis=1) * 0.5
            norms = cross / np.maximum(2 * area[:, None], 1e-8)
            norms *= np.where(norms[:, 2:3] < 0, -1.0, 1.0)
            valid = (area > 0.009) & (norms[:, 2] > 0.16) & (norms[:, 2] < 0.999)
            visible = (area > 0.15) & (norms[:, 2] > 0.45)
            if np.any(visible) and str(owner) not in index["materials"]:
                uv = (xyz[visible, :, :2].mean(axis=1) - sw) / (ne - sw)
                h, w = photo.shape[:2]
                colors = photo[
                    np.clip(((1 - uv[:, 1]) * h).astype(int), 0, h - 1),
                    np.clip((uv[:, 0] * w).astype(int), 0, w - 1),
                ]
                weights = (area * norms[:, 2])[visible]
                red, green, blue = colors.T
                neutral = (
                    (np.ptp(colors, axis=1) < 29)
                    & (colors.mean(axis=1) > 78)
                    & (colors.mean(axis=1) < 226)
                )
                clay = (red - blue > 32) & (red - green > 14) & (red > 82)
                if np.average(clay, weights=weights) > 0.77:
                    coatings[owner] = 15
                elif np.average(neutral, weights=weights) > 0.71:
                    coatings[owner] = 14
            edges = {}
            a, b = [], []
            for idx in np.flatnonzero(valid):
                r = face[idx]
                for i, j in [(r[0], r[1]), (r[1], r[2]), (r[2], r[0])]:
                    key = (min(i, j), max(i, j))
                    prev = edges.get(key)
                    if prev is None:
                        edges[key] = idx
                    elif prev >= 0:
                        if norms[prev] @ norms[idx] > 0.987:
                            a.append(idx)
                            b.append(prev)
                        edges[key] = -1
            if not np.any(valid):
                continue
            graph = coo_matrix((np.ones(len(a)), (a, b)), shape=(len(face), len(face)))
            _, labels = connected_components(graph, directed=False)
            weight = np.bincount(labels, weights=area)
            accumulated = np.array(
                [np.bincount(labels, weights=norms[:, j] * area) for j in range(3)]
            ).T
            length = np.linalg.norm(accumulated, axis=1)
            mean = accumulated / np.maximum(length[:, None], 1e-8)
            # Ignore a noisy or tiny surface and the near-horizontal skyline.
            reliable = (
                (weight >= 5)
                & (length > 0.992 * weight)
                & (mean[:, 2] > 0.19)
                & (mean[:, 2] < 0.995)
            )
            selected = valid & reliable[labels]
            directions = np.rint(np.degrees(np.arctan2(mean[:, 0], -mean[:, 1]))) % 360
            slopes = np.rint(np.degrees(np.arccos(np.clip(mean[:, 2], -1, 1))))
            last = None
            for i in np.flatnonzero(selected):
                pair = (int(directions[labels[i]]), int(slopes[labels[i]]))
                if last == pair and spans[-1][1] == first + i:
                    spans[-1][1] += 1
                else:
                    spans.append([int(first + i), int(first + i + 1), *pair])
                last = pair
            if owner not in walls:
                continue
            walltree = STRtree(walls[owner])
            for (i, j), idx in edges.items():
                if idx < 0 or not selected[idx]:
                    continue
                p, q = pts[i].astype(float), pts[j].astype(float)
                seg = q - p
                run = np.linalg.norm(seg[:2])
                if run < 17 or abs(seg[2]) / run > 0.095:
                    continue
                mid = (p + q) * 0.5
                if not walltree.query(
                    Point(*mid[:2]), predicate="dwithin", distance=2.7
                ).size:
                    continue
                # Water drains across this edge, away from the centroid of its triangle.
                direction = mid[:2] / 10 - xyz[idx, :, :2].mean(axis=0)
                perp = np.array([-seg[1], seg[0]]) / run
                if (norms[idx, :2] @ perp) * np.sign(direction @ perp) < 0.16:
                    continue
                if norms[idx, :2] @ perp < 0:
                    p, q = q, p
                gutters.append([*p.astype(int).tolist(), *q.astype(int).tolist()])
        # Delta and run lengths form a flat stream, with one direction/angle code per range.
        stream = []
        previous = 0
        for a, b, direction, slope in spans:
            stream.extend([a - previous, b - a, direction * 90 + slope])
            previous = b
        groups[group["name"]] = stream
    write_json(
        OUTPUT / "roof-courses.json.gz",
        {"groups": groups, "eaves": gutters, "coatings": coatings},
    )
    print(
        sum(len(v) // 3 for v in groups.values()),
        "pitch ranges;",
        len(gutters),
        "exposed eaves",
    )


if __name__ == "__main__":
    build()
