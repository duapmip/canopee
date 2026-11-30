# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3", "rasterio>=1.4,<2", "pyproj>=3.6,<4"]
# ///
"""Extract historical vegetation cover and estimate widths for isolated inventory trees."""

import gzip
import itertools
import json
import math
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import numpy as np
from pyproj import Transformer
from rasterio.features import geometry_mask, geometry_window, shapes
from rasterio.io import MemoryFile
from shapely import STRtree, make_valid, set_precision, transform
from shapely.geometry import Point, mapping, shape

DIR = Path(__file__).resolve().parents[1] / "public/data/paris-9"
SERVICE = "https://carto2.apur.org/apur/rest/services/OPENDATA/HAUTEUR_VEGETATION_2021/ImageServer"
atlas = json.loads(gzip.decompress((DIR / "atlas.json.gz").read_bytes()))
project = Transformer.from_crs(4326, 2154, always_xy=True).transform
unproject = Transformer.from_crs(2154, 4326, always_xy=True).transform
boundary = transform(shape(atlas["boundary"]["geometry"]), project, interleaved=False)
trees = atlas["trees"]
points = [Point(project(*f["geometry"]["coordinates"])) for f in trees]
index = STRtree(points)

with urlopen(SERVICE + "?f=json", timeout=30) as response:
    meta = json.load(response)
ox, oy = meta["extent"]["xmin"], meta["extent"]["ymax"]
assert meta["pixelSizeX"] == meta["pixelSizeY"] == 1
w, s, e, n = boundary.bounds
w, s = ox + math.floor(w - ox) - 25, oy + math.floor(s - oy) - 25
e, n = ox + math.ceil(e - ox) + 25, oy + math.ceil(n - oy) + 25
query = {
    "bbox": f"{w},{s},{e},{n}",
    "bboxSR": 2154,
    "imageSR": 2154,
    "size": f"{round(e - w)},{round(n - s)}",
    "format": "tiff",
    "pixelType": "F32",
    "renderingRule": json.dumps({"rasterFunction": "None"}),
    "interpolation": "RSP_NearestNeighbor",
    "f": "image",
    "noDataInterpretation": "esriNoDataMatchAny",
}
with urlopen(SERVICE + "/exportImage?" + urlencode(query), timeout=90) as response:
    raster = response.read()


def parts(g):
    if g.geom_type == "Polygon" and not g.is_empty:
        yield g
    else:
        for part in getattr(g, "geoms", []):
            yield from parts(part)


cover, crowns = [], {}
with MemoryFile(raster) as memory, memory.open() as ds:
    assert ds.crs.to_epsg() == 2154 and ds.count == 1 and ds.res == (1, 1)
    raw = ds.read(1)
    # Within Paris, public pixels encode height + 100 and private pixels height alone.
    height = np.where(raw >= 100, raw - 100, raw)
    mask = (height >= 3) & (height < 100) & (ds.read_masks(1) != 0)
    for outline, _ in shapes(
        mask.astype("uint8"), mask=mask, transform=ds.transform, connectivity=4
    ):
        for g in parts(make_valid(shape(outline))):
            for patch in parts(g.intersection(boundary)):
                simplified = patch.simplify(0.55, preserve_topology=True)
                coords = set_precision(
                    transform(simplified, unproject, interleaved=False), 0.0000001
                )
                cover.append(
                    {"type": "Feature", "properties": {}, "geometry": mapping(coords)}
                )
            # No joins near the district edge (neighbouring inventory points were not loaded).
            if not (12 <= g.area <= 380 and boundary.contains(g.buffer(3))):
                continue
            neighbours = index.query(g.buffer(2), predicate="intersects")
            if len(neighbours) != 1:
                continue
            i = neighbours[0]
            p = trees[i]["properties"]
            if (
                not g.covers(points[i])
                or g.centroid.distance(points[i]) > 2
                or (p["h"] or 0) < 6
            ):
                continue
            # Keep compact, isolated patches consistent with the currently recorded height.
            if g.area / g.convex_hull.area < 0.78:
                continue
            window = geometry_window(ds, [mapping(g)])
            samples = height[window.toslices()][
                geometry_mask(
                    [mapping(g)],
                    out_shape=(int(window.height), int(window.width)),
                    transform=ds.window_transform(window),
                    invert=True,
                )
            ]
            top = float(np.percentile(samples, 90))
            if abs(top - p["h"]) > max(2, 0.30 * p["h"]):
                continue
            rectangle = list(g.minimum_rotated_rectangle.exterior.coords)
            a, b = max(itertools.pairwise(rectangle), key=lambda edge: math.dist(*edge))
            aspect = math.dist(a, b) ** 2 / g.minimum_rotated_rectangle.area
            if aspect > 2.5:
                continue
            # An equal-area ellipse oriented along the long axis, expressed in true east/north.
            lon1, lat1 = unproject(*a)
            lon2, lat2 = unproject(*b)
            angle = math.atan2(
                lat2 - lat1, (lon2 - lon1) * math.cos(math.radians(lat1))
            )
            major = math.sqrt(g.area * aspect / math.pi)
            crowns[p["id"]] = {
                "a": round(major, 2),
                "b": round(major / aspect, 2),
                "angle": round(angle % math.pi, 4),
                "h": p["h"],
                "xy": trees[i]["geometry"]["coordinates"],
            }
if not crowns or not cover:
    raise RuntimeError("Empty Apur extract")
result = {
    "year": 2021,
    "crowns": crowns,
    "cover": {"type": "FeatureCollection", "features": cover},
}
(DIR / "canopy-2021.json.gz").write_bytes(
    gzip.compress(json.dumps(result, separators=(",", ":")).encode(), mtime=0)
)
print(len(crowns), "isolated matches;", len(cover), "mapped patches")
