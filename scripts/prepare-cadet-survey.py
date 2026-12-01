# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3", "pyproj>=3.6,<4","numpy","scipy","laspy[lazrs,requests]>=2.6,<3","pillow"]
# ///
"""Prepare street surfaces, tree crowns and the aerial roof texture for Cadet."""

import gzip
import io
import json
import math
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import laspy
import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely.geometry import LineString, mapping, shape
from shapely.ops import transform

out = Path(__file__).resolve().parents[1] / "public/data/cadet"
site = json.loads(gzip.decompress((out / "site.json.gz").read_bytes()))
proj = Transformer.from_crs(4326, 2154, always_xy=True).transform
ll = Transformer.from_crs(2154, 4326, always_xy=True).transform
web = Transformer.from_crs(4326, 3857, always_xy=True).transform
w, s, e, n = site["bounds"]


def read(url):
    with urlopen(url, timeout=60) as f:
        return f.read()


def js(url):
    return json.loads(read(url))


def get_wfs(layer):
    return js(
        "https://data.geopf.fr/wfs/ows?"
        + urlencode(
            {
                "service": "WFS",
                "version": "2.0.0",
                "request": "GetFeature",
                "typeNames": layer,
                "bbox": f"{w},{s},{e},{n},urn:ogc:def:crs:OGC:1.3:CRS84",
                "outputFormat": "application/json",
            }
        )
    )["features"]


def make_crowns():
    trees = [f for f in site["trees"] if f["properties"]["id"] in site["treeIds"]]
    coords = np.array([proj(*f["geometry"]["coordinates"]) for f in trees])
    lo = coords.min(0) - 15
    hi = coords.max(0) + 15
    meta = get_wfs("IGNF_LIDAR-HD_METADONNEE:metadata")
    clouds = []
    for tile in meta:
        source = tile["properties"]["url_npl"]
        with laspy.CopcReader.open(os.environ.get("CADET_LAZ") or source) as reader:
            pts = reader.query(
                laspy.copc.Bounds(np.array([*lo, 0]), np.array([*hi, 200]))
            )
            clouds.append(np.column_stack([pts.x, pts.y, pts.z, pts.classification]))
    points = np.concatenate(clouds)
    soil = points[points[:, 3] == 2]
    veg = points[(points[:, 3] >= 3) & (points[:, 3] <= 5)]
    _, idx = cKDTree(soil[:, :2]).query(coords, k=6)
    ground = np.median(soil[idx, 2], axis=1)
    dist, owner = cKDTree(coords).query(veg[:, :2])
    crowns = {}
    for i, f in enumerate(trees):
        t = f["properties"]
        subset = veg[(owner == i) & (dist < max(2, min(t["h"] * 0.55, 9)))].copy()
        if len(subset) < 40:
            continue
        # Ownership is a proximity match; retain only a coherent canopy near the recorded height.
        subset[:, :3] -= [*coords[i], ground[i]]
        subset = subset[subset[:, 2] > 1.5]
        if len(subset) < 40:
            continue
        top = np.percentile(subset[:, 2], 98)
        if not 0.6 * t["h"] < top < 1.6 * t["h"]:
            continue
        # Keep the inventory height but use the actual lateral returns and crown asymmetry.
        bottom = np.percentile(subset[:, 2], 4) / top
        levels = np.linspace(bottom, 0.96, 6)
        az = np.arctan2(subset[:, 1], subset[:, 0])
        rr = np.hypot(subset[:, 0], subset[:, 1])
        rings = []
        for level in levels:
            row = []
            for a in np.arange(16) * 2 * np.pi / 16:
                gap = np.abs(np.angle(np.exp(1j * (az - a))))
                score = (gap / 0.6) ** 2 + ((subset[:, 2] / top - level) / 0.18) ** 2
                nearest = np.argsort(score)[: max(5, min(14, len(subset) // 22))]
                row.append(round(float(np.percentile(rr[nearest], 72)), 2))
            rings.append([round(float(level), 3), row])
        crowns[t["id"]] = {
            "rings": rings,
            "samples": len(subset),
            "scanHeight": round(float(top), 1),
        }
    return crowns


def make_crossings():
    ds = "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/plan-de-voirie-passages-pietons/exports/json?"
    data = js(
        ds
        + urlencode(
            {
                "select": "geo_shape,objectid",
                "where": f"in_bbox(geo_shape,{s},{w},{n},{e})",
            }
        )
    )
    stripes = []
    for r in data:
        poly = transform(proj, shape(r["geo_shape"]["geometry"]))
        corners = np.asarray(poly.minimum_rotated_rectangle.exterior.coords[:4])
        axis = max(np.roll(corners, -1, axis=0) - corners, key=np.linalg.norm)
        axis = axis / np.linalg.norm(axis)
        cross = np.array([-axis[1], axis[0]])
        center = np.array(poly.centroid.coords[0])
        extent = np.max(np.abs((corners - center) @ axis))
        for t in np.arange(-math.floor(extent), extent, 1):
            segment = (
                LineString(
                    [center + t * axis - 25 * cross, center + t * axis + 25 * cross]
                )
                .buffer(0.25, cap_style="flat")
                .intersection(poly)
            )
            if segment.area > 0.25:
                stripes.append(
                    {
                        "type": "Feature",
                        "properties": {},
                        "geometry": mapping(transform(ll, segment)),
                    }
                )
    return {"type": "FeatureCollection", "features": stripes}


def make_roof():
    w, s, e, n = site["contextBounds"]
    x, y = web(w, s)
    xx, yy = web(e, n)
    raw = read(
        "https://data.geopf.fr/wms-r?"
        + urlencode(
            {
                "SERVICE": "WMS",
                "VERSION": "1.3.0",
                "REQUEST": "GetMap",
                "LAYERS": "ORTHOIMAGERY.ORTHOPHOTOS2024",
                "STYLES": "",
                "CRS": "EPSG:3857",
                "BBOX": f"{x},{y},{xx},{yy}",
                "WIDTH": 2400,
                "HEIGHT": int(2400 * (yy - y) / (xx - x)),
                "FORMAT": "image/jpeg",
            }
        )
    )
    Image.open(io.BytesIO(raw)).save(out / "toits.webp", quality=84)


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=3) as pool:
        crowns = pool.submit(make_crowns)
        cross = pool.submit(make_crossings)
        roof = pool.submit(make_roof)
        roof.result()
        data = {
            "crowns": crowns.result(),
            "crossings": cross.result(),
        }
    (out / "releves.json.gz").write_bytes(
        gzip.compress(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
            mtime=0,
        )
    )
    print(
        len(data["crowns"]),
        "couronnes",
        len(data["crossings"]["features"]),
        "bandes de passage piéton",
    )
