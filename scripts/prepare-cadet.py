# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3", "pyproj>=3.6,<4", "rasterio>=1.4,<2"]
# ///
"""Prépare le pilote Cadet à partir des sources publiées et de l’atlas local."""

import gzip
import json
import math
import re
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import numpy as np
from pyproj import Transformer
from rasterio.features import geometry_mask, geometry_window
from rasterio.io import MemoryFile
from shapely import make_valid, set_precision, transform, union_all
from shapely.geometry import Point, box, mapping, shape

root = Path(__file__).resolve().parents[1]
atlas_dir = root / "public/data/paris-9"
out = root / "public/data/cadet"
out.mkdir(exist_ok=True)
project = Transformer.from_crs(4326, 2154, always_xy=True).transform
unproject = Transformer.from_crs(2154, 4326, always_xy=True).transform


def projected(g):
    return transform(g, project, interleaved=False)


def feature(g, **p):
    geom = set_precision(transform(g, unproject, interleaved=False), 1e-7)
    return {"type": "Feature", "properties": p, "geometry": mapping(geom)}


def read(url):
    with urlopen(url, timeout=100) as response:
        raw = response.read()
    return gzip.decompress(raw) if raw[:2] == bytes([31, 139]) else raw


def local(name):
    return json.loads(gzip.decompress((atlas_dir / (name + ".json.gz")).read_bytes()))


def polygons(g):
    if g.geom_type == "Polygon" and not g.is_empty:
        yield g
    else:
        for part in getattr(g, "geoms", ()):
            yield from polygons(part)


def collection(features):
    return {"type": "FeatureCollection", "features": list(features)}


def save(name, data):
    (out / name).write_bytes(
        gzip.compress(
            json.dumps(
                data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            ).encode(),
            mtime=0,
        )
    )


cx, cy = project(2.34355, 48.87593)
site = box(cx - 110, cy - 80, cx + 110, cy + 80)
# An additional 300 m on all sides supplies casters outside the study window.
halo = site.buffer(300, join_style="mitre")
w, s, e, n = transform(halo, unproject, interleaved=False).bounds
dataset = (
    "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/volumesbatisparis"
)
params = {
    "where": f"in_bbox(geom,{s},{w},{n},{e})",
    "select": "geom,n_sq_vb,l_nat_b,l_plan_h,l_b_u,b_rdc,h_et_max",
}
rows = json.loads(read(dataset + "/exports/json?" + urlencode(params)))
xmin, ymin, xmax, ymax = halo.bounds
xmin, ymin = math.floor(xmin) - 1, math.floor(ymin) - 1
xmax, ymax = math.ceil(xmax) + 1, math.ceil(ymax) + 1
wms = "https://data.geopf.fr/wms-r?" + urlencode(
    {
        "service": "WMS",
        "version": "1.3.0",
        "request": "GetMap",
        "layers": "IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93",
        "format": "image/geotiff",
        "styles": "",
        "crs": "EPSG:2154",
        "bbox": f"{xmin},{ymin},{xmax},{ymax}",
        "width": 2 * (xmax - xmin),
        "height": 2 * (ymax - ymin),
    }
)
raster = read(wms)
base = []
for f in local("buildings")["features"]:
    if not f["properties"]["h"]:
        continue
    for g in polygons(projected(make_valid(shape(f["geometry"]))).intersection(halo)):
        base.append(feature(g, h=f["properties"]["h"]))

fine = []
footprints = []
site_count = 0
overhangs = 0
with MemoryFile(raster) as mem, mem.open() as ds:
    if (
        ds.res != (0.5, 0.5)
        or not np.allclose(ds.bounds, (xmin, ymin, xmax, ymax), atol=0.01, rtol=0)
        or ds.count != 1
        or ds.dtypes[0] != "float32"
    ):
        raise ValueError(
            f"Grille MNH inattendue {ds.crs} {ds.res} {ds.shape} {ds.bounds} {ds.dtypes}"
        )
    heights = ds.read(1, masked=True)
    for row in rows:
        native = projected(make_valid(shape(row["geom"]["geometry"]))).intersection(
            halo
        )
        for g in polygons(native):
            if g.area < 0.5:
                continue
            zone = g.buffer(-0.55) if g.area > 12 else g
            if zone.is_empty:
                zone = g
            window = geometry_window(ds, [mapping(zone)])
            pix = heights[window.toslices()]
            inside = geometry_mask(
                [mapping(zone)],
                out_shape=pix.shape,
                transform=ds.window_transform(window),
                invert=True,
                all_touched=zone.area < 2,
            )
            vals = np.ma.array(pix, mask=np.ma.getmaskarray(pix) | ~inside).compressed()
            valid = vals[np.isfinite(vals) & (vals >= 1.7) & (vals < 120)]
            if len(valid) < 2 or len(valid) < 0.50 * len(vals):
                continue
            h = round(float(np.median(valid)), 1)
            lower = 0
            if row["b_rdc"] == 0:
                first = re.search(r"\d+", row["l_b_u"] or "")
                level = row["h_et_max"]
                if not first or level is None or level < 1:
                    continue
                lower = round(h * int(first.group()) / (level + 1), 1)
                if lower <= 0 or lower >= h:
                    continue
            intersects = g.intersects(site)
            if intersects:
                site_count += 1
                overhangs += int(lower > 0)
            fine.append(
                feature(
                    g,
                    h=h,
                    base=lower,
                    id=row["n_sq_vb"],
                    levels=row["l_plan_h"] or row["l_b_u"],
                    inside=intersects,
                )
            )
            footprints.append(g)
if not (fine and site_count and np.max(heights) > 15):
    raise ValueError("Extraction des volumes ou du MNH incomplète")
# Retain the atlas only outside measured footprints, including the space below overhangs.
covered = union_all(footprints).buffer(0.5)
for f in base:
    g = projected(shape(f["geometry"]))
    for rem in polygons(g.difference(covered)):
        if rem.area >= 4:
            fine.append(feature(rem, h=f["properties"]["h"], fallback=True))
atlas = local("atlas")
layers = {}
for k in ["streets", "sidewalk", "median", "parks"]:
    fs = []
    for f in atlas[k]:
        g = projected(make_valid(shape(f["geometry"]))).intersection(halo)
        for part in polygons(g):
            fs.append(feature(part, name=f["properties"].get("name", "")))
    layers[k] = collection(fs)
trees = [f for f in atlas["trees"] if halo.covers(projected(shape(f["geometry"])))]
site_trees = [
    f["properties"]["id"] for f in trees if site.covers(projected(shape(f["geometry"])))
]
canopy = local("canopy-2021")["crowns"]
mob = local("mobilites")
route = next(f for f in mob["routes"]["features"] if f["properties"]["name"] == "45")
route = feature(projected(shape(route["geometry"])).intersection(site), name="45")


def point_by_id(features, id):
    return next(
        f["geometry"]["coordinates"] for f in features if f["properties"]["id"] == id
    )


places = {
    "metro": point_by_id(mob["facilities"]["features"], "50148093"),
    "bus": point_by_id(mob["stops"]["features"], "IDFM:8421"),
    "velib": point_by_id(mob["facilities"]["features"], "9101"),
}
# Approximate kerbside pavement point in front of the kiosk at 65 rue La Fayette.
places["trottoir"] = [2.343822, 48.875936]
if not any(
    shape(f["geometry"]).covers(Point(places["trottoir"]))
    for f in layers["sidewalk"]["features"]
):
    raise ValueError("Repère hors trottoir")
# The two city survey layers show the entrance footprint and the bus stop furniture in plan.
for name, ds, key in [
    ("entrance", "plan-de-voirie-acces-pietons-metro-et-parkings", "metro"),
    (
        "stopFurniture",
        "plan-de-voirie-mobiliers-urbains-abris-voyageurs-points-darrets-bus",
        "bus",
    ),
]:
    lon, lat = places[key]
    url = (
        "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/"
        + ds
        + "/exports/json?"
    )
    data = json.loads(
        read(
            url
            + urlencode(
                {
                    "where": f"in_bbox(geo_shape,{lat - 0.00025},{lon - 0.00035},{lat + 0.00025},{lon + 0.00035})",
                    "select": "geo_shape,objectid",
                }
            )
        )
    )
    anchor = projected(Point(lon, lat))
    outline = []
    for row in data:
        g = projected(shape(row["geo_shape"]["geometry"]))
        if g.distance(anchor) <= 8:
            outline.append(feature(g, id=row["objectid"]))
    if not outline:
        raise ValueError("Aucune géométrie de voirie pour " + key)
    layers[name] = collection(outline)
obs = []
for tag, seq, pic in [
    (
        "juillet",
        "424fba11-3e46-4da1-9e8c-e158e45cbccc",
        "fdb33990-04f1-4a6b-92a8-d1f06c1bade8",
    ),
    (
        "decembre",
        "6cc34a60-4282-44f4-9504-f8fd038fb8ca",
        "22806d27-db1e-4af3-896d-ca9ccb96eb11",
    ),
]:
    stac = json.loads(
        read(f"https://panoramax.ign.fr/api/collections/{seq}/items/{pic}")
    )
    p = stac["properties"]
    if p["license"] != "etalab-2.0":
        raise ValueError("Licence de la photo modifiée")
    file = tag + ".jpg"
    raw = read(stac["assets"]["sd"]["href"])
    if raw[:2] != bytes([255, 216]):
        raise ValueError("Photographie indisponible")
    (out / file).write_bytes(raw)
    obs.append(
        {
            "key": tag,
            "file": file,
            "utc": p["datetime"],
            "xy": stac["geometry"]["coordinates"],
            "bearing": p["view:azimuth"],
            "credit": "Immergis pour la Ville de Paris",
            "source": f"https://panoramax.ign.fr/#focus=pic&pic={pic}&seq={seq}",
        }
    )
save(
    "site.json.gz",
    {
        "bounds": transform(site, unproject, interleaved=False).bounds,
        "layers": layers,
        "contextBounds": [w, s, e, n],
        "base": collection(base),
        "fine": collection(fine),
        "trees": trees,
        "treeIds": site_trees,
        "crowns": {
            f["properties"]["id"]: canopy[f["properties"]["id"]]
            for f in trees
            if f["properties"]["id"] in canopy
        },
        "route": route,
        "places": places,
        "observations": obs,
        "volumeCount": site_count,
        "overhangs": overhangs,
    },
)
print(
    site_count,
    "volumes dans le pilote,",
    overhangs,
    "surplombs,",
    len(site_trees),
    "arbres,",
    len(base),
    len(fine),
    "volumes avec marge",
)
