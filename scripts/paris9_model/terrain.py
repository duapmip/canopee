"""Prepare indexed roof meshes from 50 cm IGN surface heights over each building footprint."""

import argparse
import json
import math
import struct
import gzip
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree, Delaunay, QhullError
from shapely import (
    contains_xy,
    covers,
    constrained_delaunay_triangles,
    make_valid,
    polygons,
)
from roof_details import projections
from heights import recover
from common import OUTPUT, unpack, metric, lonlat, local_xy


def read_tiles(cache):
    tiles = {}
    for path in cache.glob("????-????.tif"):
        with Image.open(path) as im:
            ox, oy = im.tag_v2[33922][3:5]
            tiles[tuple(map(int, path.stem.split("-")))] = (ox, oy, np.array(im))
    if not tiles:
        raise ValueError("No IGN MNH tiles in cache")

    def sample(xy):
        out = np.full(len(xy), np.nan)
        for key, (ox, oy, im) in tiles.items():
            col = np.floor((xy[:, 0] - ox) * 2).astype(int)
            row = np.floor((oy - xy[:, 1]) * 2).astype(int)
            good = (col >= 0) & (col < im.shape[1]) & (row >= 0) & (row < im.shape[0])
            out[good] = im[row[good], col[good]]
        return out

    return sample


def parts(geom):
    if geom.geom_type == "Polygon":
        yield geom
    elif hasattr(geom, "geoms"):
        for item in geom.geoms:
            yield from parts(item)


def sampled_mesh(poly, h, sample):
    # Interior samples avoid mixed roof/pavement pixels along a cadastral edge.
    w, s, e, n = poly.bounds
    gx, gy = np.meshgrid(np.arange(w + 0.55, e, 0.95), np.arange(s + 0.55, n, 0.95))
    inside = contains_xy(poly.buffer(-0.55), gx, gy)
    xy = np.column_stack([gx[inside], gy[inside]])
    raw = sample(xy) if len(xy) else np.array([])
    valid = (
        np.isfinite(raw)
        & (raw > max(1.2, h - 8))
        & (raw < min(125, h + max(14, h * 0.65)))
    )
    observed = valid.sum() >= max(4, len(raw) * 0.40)
    rings = []
    edge_indices = []
    count = 0
    for ring in [poly.exterior, *poly.interiors]:
        edge = []
        for a, b in zip(np.array(ring.coords)[:-1], np.array(ring.coords)[1:]):
            div = max(1, math.ceil(np.linalg.norm(b - a) / 2.3))
            edge.extend(a + (b - a) * t / div for t in range(div))
        edge_indices.append(np.arange(count, count + len(edge)))
        count += len(edge)
        rings.extend(edge)
    inner = (
        xy[::1]
        if len(xy) < 30
        else np.column_stack([gx[::3, ::3].ravel(), gy[::3, ::3].ravel()])
    )
    inner = inner[contains_xy(poly.buffer(-0.85), inner[:, 0], inner[:, 1])]
    if observed:
        xy = xy[valid]
        raw = raw[valid]
        # Hold the eaves on the surveyed wall. An inset break line allows a steep
        # lower pitch without stretching a single aerial-photo texel up a vertical skirt.
        pitched = np.ptp(np.percentile(raw, [14, 87])) > 1.3
        breaks = []
        if pitched:
            for inset in parts(poly.buffer(-1.45, join_style="mitre")):
                for line in [inset.exterior, *inset.interiors]:
                    for a, b in zip(
                        np.array(line.coords)[:-1], np.array(line.coords)[1:]
                    ):
                        n = max(1, math.ceil(np.linalg.norm(b - a) / 2.7))
                        breaks.extend(a + (b - a) * t / n for t in range(n))
        coords = np.concatenate(
            [np.asarray(rings), inner, np.asarray(breaks).reshape(-1, 2)]
        )
        dist, idx = cKDTree(xy).query(coords, k=min(14, len(xy)))
        # A local least-squares plane suppresses isolated vegetation, exhausts and
        # pixel steps without rounding off a roof with a consistent measured pitch.
        values = raw[idx]
        center = np.median(values, axis=1)
        dev = np.abs(values - center[:, None])
        weights = (dev < np.maximum(1.05, 2.4 * np.median(dev, axis=1))[:, None]) / (
            0.8 + dist**2
        )
        offsets = xy[idx] - coords[:, None, :]
        matrix = np.concatenate([offsets, np.ones((*offsets.shape[:2], 1))], axis=2)
        trans = matrix.transpose(0, 2, 1) * weights[:, None, :]
        gram = trans @ matrix + np.diag([0.18, 0.18, 0.0001])
        plane = np.linalg.solve(gram, (trans @ values[:, :, None]))[:, 2, 0]
        z = np.clip(plane, center - 1.0, center + 1.0)
        z = np.maximum(h + 0.11, np.minimum(z, np.percentile(raw, 98.5)))
        z[np.min(dist, axis=1) > 4] = h + 0.11
        if pitched:
            z[:count] = h + 0.11
    else:
        coords = np.asarray(rings)
        z = np.full(len(coords), h + 0.11)
    # Constrain the outline including courts. Clip the few triangles which cross a concave edge.
    try:
        triangulation = Delaunay(coords)
        tri = triangulation.simplices
    except QhullError:
        return None
    faces = polygons(coords[tri])
    contained = covers(poly.buffer(0.012), faces)
    triangles = tri[contained].tolist()
    allpts = list(coords)
    heights = list(z)
    for k in np.flatnonzero(~contained):
        inter = faces[k].intersection(poly)
        for part in parts(inter):
            if part.area < 0.012:
                continue
            for piece in constrained_delaunay_triangles(part).geoms:
                arr = np.array(piece.exterior.coords)[:3]
                if piece.area < 0.004:
                    continue
                xyz = coords[tri[k]]
                basis = (xyz[:2] - xyz[2]).T
                try:
                    weight = np.linalg.solve(basis, (arr - xyz[2]).T).T
                except np.linalg.LinAlgError:
                    continue
                ht = z[tri[k][2]] + weight @ (z[tri[k][:2]] - z[tri[k][2]])
                start = len(allpts)
                allpts.extend(arr)
                heights.extend(ht)
                triangles.append([start, start + 1, start + 2])
    if not triangles:
        return None
    for ids in edge_indices:
        for i, j in zip(ids, np.roll(ids, -1)):
            if max(z[i], z[j]) < h + 0.14:
                continue
            idx = len(allpts)
            allpts.extend([coords[i], coords[j]])
            heights.extend([h, h])
            triangles.extend([[i, j, idx], [j, idx + 1, idx]])
    detail_count = 0
    if observed:
        for corners, bottom, cap in projections(poly, h, sample, triangulation, z):
            start = len(allpts)
            allpts.extend(corners)
            heights.extend([cap] * 4)
            # Duplicate each vertical face's vertices so its normals do not round the cap.
            ordered = list(range(start, start + 4))
            triangles.extend(
                [
                    [ordered[0], ordered[1], ordered[2]],
                    [ordered[0], ordered[2], ordered[3]],
                ]
            )
            for i, j in [(0, 1), (1, 2), (2, 3), (3, 0)]:
                q = len(allpts)
                allpts.extend([corners[i], corners[j], corners[j], corners[i]])
                heights.extend([bottom[i], bottom[j], cap, cap])
                triangles.extend([[q, q + 1, q + 2], [q, q + 2, q + 3]])
            detail_count += 1
    arr = np.array(allpts)
    ll = np.column_stack(lonlat(arr[:, 0], arr[:, 1]))
    local = local_xy(ll)
    verts = np.rint(np.column_stack([local, heights]) * 10).astype("<i2")
    return verts, np.asarray(triangles, dtype="<u4"), observed, detail_count


def tile_xy(lon, lat):
    return (
        np.array(
            [(lon + 180) / 360, (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2]
        )
        * 2**19
    )


def tile_ll(x, y):
    return [
        x / 2**19 * 360 - 180,
        float(np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * y / 2**19))))),
    ]


def ortho(group, cache):
    # Each batch has its own bounds so no roof crosses a texture seam.
    w, s, e, n = group
    a, b = np.floor(tile_xy(w, n)).astype(int)
    c, d = np.ceil(tile_xy(e, s)).astype(int)
    canvas = Image.new("RGB", ((c - a) * 256, (d - b) * 256))
    td = cache / "wmts"
    td.mkdir(exist_ok=True)

    def get(cell):
        x, y = cell
        path = td / f"{x}-{y}.jpg"
        if not path.exists():
            q = dict(
                SERVICE="WMTS",
                VERSION="1.0.0",
                REQUEST="GetTile",
                LAYER="ORTHOIMAGERY.ORTHOPHOTOS2024",
                STYLE="normal",
                FORMAT="image/jpeg",
                TILEMATRIXSET="PM",
                TILEMATRIX=19,
                TILECOL=x,
                TILEROW=y,
            )
            url = "https://data.geopf.fr/wmts?" + urlencode(q)
            for attempt in range(3):
                try:
                    blob = urlopen(url, timeout=18).read()
                    if not blob.startswith(b"\xff\xd8"):
                        raise ValueError("Absent orthophoto")
                    path.write_bytes(blob)
                    break
                except (OSError, ValueError):
                    if attempt == 2:
                        raise
        return x, y, Image.open(path).convert("RGB")

    with ThreadPoolExecutor(8) as pool:
        for x, y, im in pool.map(
            get, ((i, j) for i in range(a, c) for j in range(b, d))
        ):
            canvas.paste(im, ((x - a) * 256, (y - b) * 256))
    return canvas, [*tile_ll(a, d), *tile_ll(c, b)]


def build(cache):
    OUTPUT.mkdir(exist_ok=True)
    sample = read_tiles(cache)
    buildings = unpack("buildings.json.gz")["features"]
    recovered, extra_walls = recover(cache, buildings, sample)
    (cache / "additional-walls.json").write_text(json.dumps(extra_walls))
    groups = defaultdict(list)
    for i, f in enumerate(buildings):
        poly = metric(f)
        groups[
            tuple(np.floor(np.array(poly.centroid.coords[0]) / 345).astype(int))
        ].append((i, f))
    meta = []
    measured = []
    total = 0
    volume_count = 0
    details = {}
    for k, items in enumerate(groups.values()):
        vv = []
        ii = []
        offset = 0
        bbox = [180, 90, -180, -90]
        owners = []
        triangle_ends = []
        triangle_total = 0
        for owner, f in items:
            h = recovered.get(owner, f["properties"]["h"])
            results = []
            if h <= 0:
                continue
            for p in parts(make_valid(metric(f))):
                if p.area < 0.15:
                    continue
                item = sampled_mesh(p, h, sample)
                if item:
                    results.append(item)
            if not results:
                continue
            owners.append(owner)
            triangle_total += sum(len(result[1]) for result in results)
            triangle_ends.append([triangle_total, owner])
            if any(r[2] for r in results):
                measured.append(owner)
            n_details = sum(r[3] for r in results)
            if n_details:
                details[owner] = n_details
            for v, idx, obs, _ in results:
                vv.append(v)
                ii.append(idx + offset)
                offset += len(v)
            from shapely.geometry import shape

            w, s, e, n = shape(f["geometry"]).bounds
            bbox = [min(w, bbox[0]), min(s, bbox[1]), max(e, bbox[2]), max(n, bbox[3])]
        if not vv:
            continue
        volume_count += len(owners)
        name = f"roof-{k:02}"
        v = np.concatenate(vv)
        index = np.concatenate(ii).astype("<u4")
        blob = struct.pack("<II", len(v), index.size) + v.tobytes() + index.tobytes()
        (OUTPUT / (name + ".bin.gz")).write_bytes(
            gzip.compress(blob, compresslevel=5, mtime=0)
        )
        image, bounds = ortho(bbox, cache)
        image.thumbnail((2048, 2048))
        image.save(OUTPUT / (name + ".webp"), quality=83, method=3)
        image.thumbnail((256, 256))
        image.save(OUTPUT / (name + "-preview.webp"), quality=78)
        meta.append(dict(name=name, bounds=bounds, triangleEnds=triangle_ends))
        total += len(index)
        print(k + 1, len(groups), len(owners), "roofs", flush=True)
    info = dict(
        groups=meta,
        recovered=recovered,
        details=details,
        measured=sorted(set(measured)),
        count=volume_count,
        triangles=total,
    )
    (OUTPUT / "roofs.json").write_text(json.dumps(info, separators=(",", ":")))


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("cache", type=Path)
    build(a.parse_args().cache)
