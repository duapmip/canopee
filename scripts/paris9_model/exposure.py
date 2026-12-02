"""Rebuild the quarter's pedestrian solar exposure from the published meshes."""

import ctypes
import gzip
import json
import struct
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np
from common import DATA, OUTPUT, local_xy, unpack, write_json
from publish import as_lonlat
from scipy.ndimage import distance_transform_edt
from shapely import contains_xy, transform
from shapely.geometry import shape

HERE = Path(__file__).parent.resolve()
STEP = 2


def glb_faces(meta):
    data = (OUTPUT / meta["model"]).read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + size])
    binary = data[28 + size :]

    def array(i):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        dtype = {5126: "<f4", 5125: "<u4", 5123: "<u2"}[a["componentType"]]
        channels = {"VEC3": 3, "SCALAR": 1}[a["type"]]
        return np.frombuffer(
            binary,
            dtype,
            a["count"] * channels,
            v.get("byteOffset", 0) + a.get("byteOffset", 0),
        ).reshape(-1, channels)

    chunks = []
    for mesh in doc["meshes"]:
        for part in mesh["primitives"]:
            p = array(part["attributes"]["POSITION"])
            v = p[:, [0, 2, 1]].copy()
            v[:, 1] *= -1
            v[:, :2] += local_xy([meta["anchor"]])[0]
            chunks.append(v[array(part["indices"]).reshape(-1, 3)])
    return chunks


def casters():
    meta = json.loads((OUTPUT / "garnier.json").read_text())
    skip = set(meta["owners"])
    chunks = glb_faces(meta)
    roofs = json.loads((OUTPUT / "roofs.json").read_text())
    for group in roofs["groups"]:
        blob = gzip.decompress((OUTPUT / (group["name"] + ".bin.gz")).read_bytes())
        n, k = struct.unpack_from("<II", blob)
        v = np.frombuffer(blob, "<i2", 3 * n, 8).reshape(-1, 3).astype("f4") / 10
        idx = np.frombuffer(blob, "<u4", k, 8 + 6 * n).reshape(-1, 3)
        keep = np.ones(len(idx), bool)
        start = 0
        for end, owner in group["triangleEnds"]:
            if owner in skip:
                keep[start:end] = False
            start = end
        chunks.append(v[idx[keep]])
    edges = []
    for owner, x1, y1, x2, y2, base, top, *rest in unpack("maquette/walls.json.gz")[
        "walls"
    ]:
        if owner in skip or top <= base:
            continue
        a, b, c, d = (x1, y1, base), (x2, y2, base), (x2, y2, top), (x1, y1, top)
        edges.extend([(a, b, c), (a, c, d)])
    chunks.append(np.array(edges, dtype="f4") / 10)
    return np.ascontiguousarray(np.concatenate(chunks), "f4")


def grid_cells(feature, x, y):
    geom = transform(shape(feature["geometry"]), local_xy)
    xmin, ymin, xmax, ymax = geom.bounds
    cols = np.flatnonzero((x >= xmin) & (x <= xmax))
    rows = np.flatnonzero((y >= ymin) & (y <= ymax))
    if not len(rows) or not len(cols):
        return (), ()
    rr, cc = np.where(contains_xy(geom, x[cols][None, :], y[rows][:, None]))
    return rows[rr], cols[cc]


def forest(trees, dx, dy):
    """Project ellipsoidal crowns and trunk capsules with the plan's shape matrix."""
    a = np.linspace(0, 2 * np.pi, 41)
    n = np.stack((np.cos(a), np.sin(a)))
    result = []

    def fan(points):
        vertices = np.column_stack((points, np.zeros(len(points))))
        result.append(
            np.stack(
                (
                    np.broadcast_to(vertices[0], vertices[1:-1].shape),
                    vertices[1:-1],
                    vertices[2:],
                ),
                axis=1,
            )
        )

    centres = local_xy([[t["lon"], t["lat"]] for t in trees])
    for t, centre in zip(trees, centres):
        c, s = np.cos(t["angle"]), np.sin(t["angle"])
        axes = np.array(
            [
                [t["rx"] * c, -t["ry"] * s, t["rz"] * dx],
                [t["rx"] * s, t["ry"] * c, t["rz"] * dy],
            ]
        )
        q = axes @ axes.T
        outline = q @ n / np.sqrt((n * (q @ n)).sum(axis=0))
        offset = t["z"] * np.array([dx, dy])
        fan(centre + offset + outline.T)
        if t["trunkRadius"] > 0:
            b = np.arctan2(dy, dx)
            angles = np.linspace(b - np.pi / 2, b + np.pi / 2, 13)
            arc = np.stack((np.cos(angles), np.sin(angles)), axis=1) * t["trunkRadius"]
            fan(
                np.concatenate(
                    (centre + offset + arc, centre - arc, centre + offset + arc[:1])
                )
            )
    return np.ascontiguousarray(np.concatenate(result), "f4")


def plan_shadows(hour, built, dx, dy, raster, extent, boundary):
    # Fine plan outlines and the sidewalk indicators use precisely the same casters.
    west, north, width, height = extent
    unit = 0.4
    mask = np.zeros((height, width), np.uint8)
    raster(
        built.ctypes.data,
        len(built),
        dx,
        dy,
        west,
        north,
        unit,
        width,
        height,
        mask.ctypes.data,
    )
    mask &= boundary
    contours, hierarchy = cv2.findContours(
        mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE
    )
    rings = {}
    for i, contour in enumerate(contours):
        if cv2.contourArea(contour) < 4:
            continue
        path = cv2.approxPolyDP(contour, 1.15, True).reshape(-1, 2)
        if len(path) < 3:
            continue
        points = [
            as_lonlat((west + (c + 0.5) * unit, north - (r + 0.5) * unit))
            for c, r in path
        ]
        rings[i] = [*points, points[0]]
    polygons = {i: [ring] for i, ring in rings.items() if hierarchy[0, i, 3] < 0}
    for i, ring in rings.items():
        parent = hierarchy[0, i, 3]
        if parent in polygons:
            polygons[parent].append(ring)
    features = [
        {
            "type": "Feature",
            "properties": {},
            "geometry": {"type": "Polygon", "coordinates": rings},
        }
        for rings in polygons.values()
    ]
    write_json(
        DATA / f"shadow-{int(hour)}.json.gz",
        {"type": "FeatureCollection", "features": features},
    )


def build():
    atlas = unpack("atlas.json.gz")
    w, s, e, n = atlas["bounds"]
    (west, south), (east, north) = local_xy([[w, s], [e, n]])
    west, north = np.floor(west / STEP) * STEP, np.ceil(north / STEP) * STEP
    width, height = (
        int(np.ceil((east - west) / STEP)),
        int(np.ceil((north - south) / STEP)),
    )
    x = west + (np.arange(width) + 0.5) * STEP
    y = north - (np.arange(height) + 0.5) * STEP
    valid = np.zeros((height, width), bool)
    for f in atlas["sidewalk"]:
        valid[grid_cells(f, x, y)] = True
    inside = np.zeros_like(valid)
    inside[grid_cells(atlas["boundary"], x, y)] = True
    valid &= inside
    for f in unpack("buildings.json.gz")["features"]:
        if not f["properties"].get("base"):
            valid[grid_cells(f, x, y)] = False
    bits = np.zeros((height, width, 2), dtype="<u2")
    counts = np.zeros_like(valid, dtype="u1")
    solar = json.loads(subprocess.check_output(["node", HERE / "solar-samples.mjs"]))
    built = casters()
    with tempfile.TemporaryDirectory() as tmp:
        lib = Path(tmp) / "shade.so"
        subprocess.run(
            ["cc", "-O3", "-shared", "-fPIC", HERE / "shadow_raster.c", "-o", lib],
            check=True,
        )
        raster = ctypes.CDLL(str(lib)).shade
        ptr = ctypes.c_void_p
        raster.argtypes = [
            ptr,
            ctypes.c_int,
            *([ctypes.c_double] * 5),
            ctypes.c_int,
            ctypes.c_int,
            ptr,
        ]
        raster.restype = None
        fine_width, fine_height = width * 5, height * 5
        fine_boundary = np.zeros((fine_height, fine_width), dtype=np.uint8)
        border = local_xy(atlas["boundary"]["geometry"]["coordinates"][0])
        border = np.column_stack(
            ((border[:, 0] - west) / 0.4 - 0.5, (north - border[:, 1]) / 0.4 - 0.5)
        )
        cv2.fillPoly(fine_boundary, [np.rint(border * 16).astype(np.int32)], 1, shift=4)
        for i, sample in enumerate(solar["samples"]):
            az, alt = sample["azimuth"], sample["altitude"]
            dx, dy = -np.sin(az) / np.tan(alt), -np.cos(az) / np.tan(alt)
            mask = np.zeros(valid.shape, dtype="u1")

            def draw(tris, sx, sy, target):
                raster(
                    tris.ctypes.data,
                    len(tris),
                    sx,
                    sy,
                    west,
                    north,
                    STEP,
                    width,
                    height,
                    target.ctypes.data,
                )

            if i < 15:
                plan_shadows(
                    sample["hour"],
                    built,
                    dx,
                    dy,
                    raster,
                    (west, north, fine_width, fine_height),
                    fine_boundary,
                )
            draw(built, dx, dy, mask)
            draw(forest(solar["trees"], dx, dy), 0.0, 0.0, mask)
            sunny = valid & (mask == 0) & (alt > 0)
            if i < 15:
                bits[:, :, 0] |= sunny.astype("<u2") << i
            else:
                bits[:, :, 1] |= sunny.astype("<u2") << (i - 15)
                counts += sunny
    bits[~valid, 0] = 65535
    (DATA / "exposure.bin.gz").write_bytes(gzip.compress(bits.tobytes(), mtime=0))
    ranked = []
    edge_distance = distance_transform_edt(inside)
    for f in atlas["streets"]:
        rows, cols = grid_cells(f, x, y)
        if not len(rows):
            continue
        good = valid[rows, cols] & (counts[rows, cols] >= 8)
        if not good.any():
            continue
        rr, cc = rows[good], cols[good]
        street = np.zeros_like(valid)
        street[rr, cc] = True
        # Land in the middle of a continuous sunny patch, away from clipped edges.
        score = (
            distance_transform_edt(street)[rr, cc]
            + 0.12 * counts[rr, cc]
            + np.minimum(edge_distance[rr, cc], 30) * 0.025
        )
        best = score.argmax()
        ranked.append(
            {
                "name": f["properties"]["name"],
                "area": int(good.sum() * STEP**2),
                "point": as_lonlat((x[cc[best]], y[rr[best]])),
            }
        )
    ranked.sort(key=lambda r: -r["area"])
    corners = [
        as_lonlat((xx, yy))
        for xx, yy in [
            (west, north),
            (west + width * STEP, north),
            (west + width * STEP, north - height * STEP),
            (west, north - height * STEP),
        ]
    ]
    meta = {
        "width": width,
        "height": height,
        "step": STEP,
        "west": west,
        "north": north,
        "corners": corners,
        "ranked": ranked[:10],
        "cells": int(valid.sum()),
        "sunnyArea": int(((counts >= 8) & valid).sum() * STEP**2),
    }
    (DATA / "exposure.json").write_text(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
    )
    print(meta)


if __name__ == "__main__":
    build()
