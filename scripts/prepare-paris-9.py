# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3"]
# ///
"""Reconstruire l'atlas local avec uv run scripts/prepare-paris-9.py."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
import gzip
import json
import math
import subprocess

from paris9_paths import add_park_paths
from shapely import STRtree, make_valid, set_precision, union_all
from shapely.geometry import Point, mapping, shape
from shapely.geometry.polygon import orient

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public/data/paris-9"
OUT.mkdir(parents=True, exist_ok=True)
API = "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/"
sources = {}


def download(url):
    with urlopen(url, timeout=90) as response:
        raw = response.read()
    return gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw


def rows(dataset, where, columns):
    base = API + dataset
    meta = json.loads(download(base))["metas"]["default"]
    sources[dataset] = {"processed": meta["data_processed"], "license": meta["license"]}
    url = base + "/exports/json?" + urlencode({"where": where, "select": columns})
    return json.loads(download(url))


def polygon(geometry):
    """Keep polygon parts only, including holes, after boundary intersections."""
    if geometry.is_empty:
        return None
    if geometry.geom_type == "Polygon":
        return orient(geometry)
    parts = [polygon(part) for part in getattr(geometry, "geoms", [])]
    polygons = [part for part in parts if part is not None]
    return union_all(polygons) if polygons else None


def feature(geom, **props):
    return {"type": "Feature", "geometry": mapping(geom), "properties": props}


def original(row, field):
    geo = row[field]
    return make_valid(shape(geo.get("geometry", geo)))


def save(name, data):
    raw = json.dumps(
        data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode()
    (OUT / name).write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))


districts = rows("quartier_paris", "c_ar=9", "geom,l_qu,c_qu")
assert len(districts) == 4
quarters = [
    (original(r, "geom"), {"name": r["l_qu"], "id": str(r["c_qu"])}) for r in districts
]
boundary = union_all([g for g, _ in quarters])
w, s, e, n = boundary.bounds


# The API spatial filter is a first pass. Intersect exact geometry locally.
def box_filter(field):
    return f"in_bbox({field},{s - 0.001},{w - 0.001},{n + 0.001},{e + 0.001})"


jobs = {
    "trees": ("les-arbres", box_filter("geo_point_2d"), "*"),
    "streets": (
        "denominations-emprises-voies-actuelles",
        "arrdt='09e'",
        "geo_shape,id,typo_min,quartier,validite",
    ),
    "parks": (
        "espaces_verts",
        box_filter("geom"),
        "geom,nsq_espace_vert,nom_ev,type_ev,categorie,surface_totale_reelle,adresse_codepostal",
    ),
    "sidewalk": (
        "plan-de-voirie-trottoirs-emprises",
        box_filter("geo_shape"),
        "geo_shape",
    ),
    "median": ("plan-de-voirie-terre-pleins", box_filter("geo_shape"), "geo_shape"),
}
with ThreadPoolExecutor(max_workers=3) as pool:
    data = dict(zip(jobs, pool.map(lambda args: rows(*args), jobs.values())))


def clipped(row, field):
    if not row[field]:
        return None
    return polygon(original(row, field).intersection(boundary))


layers = {
    "quarters": quarters,
    "streets": [],
    "parks": [],
    "sidewalk": [],
    "median": [],
}
for r in data["streets"]:
    if r["validite"] != "Dénomination actuelle":
        continue
    geom = clipped(r, "geo_shape")
    if geom:
        name = r["typo_min"]
        layers["streets"].append(
            (geom, {"name": name[:1].upper() + name[1:], "id": str(r["id"])})
        )

for r in data["parks"]:
    if r["type_ev"] != "Promenades ouvertes" and r["categorie"] != "Jardin partage":
        continue
    geom = clipped(r, "geom")
    if geom and (
        r["adresse_codepostal"] == "75009"
        or geom.area / original(r, "geom").area > 0.01
    ):
        layers["parks"].append(
            (
                geom,
                {
                    "name": r["nom_ev"],
                    "id": str(r["nsq_espace_vert"]),
                    "category": r["categorie"],
                    "area": r["surface_totale_reelle"],
                },
            )
        )

for key in ("sidewalk", "median"):
    for r in data[key]:
        geom = clipped(r, "geo_shape")
        if geom:
            layers[key].append((geom, {}))

indices = {k: STRtree([g for g, _ in group]) for k, group in layers.items()}


def matches(k, point):
    return [layers[k][i][1] for i in indices[k].query(point, predicate="intersects")]


def positive(value):
    return value if value and value > 0 else None


trees = []
for r in data["trees"]:
    xy = r["geo_point_2d"]
    p = Point(xy["lon"], xy["lat"])
    if r["typeemplacement"] != "Arbre" or not boundary.covers(p):
        continue
    hits = {k: matches(k, p) for k in layers}
    surfaces = [k for k in ("parks", "median", "sidewalk") if hits[k]]
    trees.append(
        feature(
            Point(round(p.x, 7), round(p.y, 7)),
            id=str(r["idbase"]),
            name=r["libellefrancais"],
            genus=r["genre"],
            species=r["espece"],
            cultivar=r["varieteoucultivar"],
            h=positive(r["hauteurenm"]),
            trunk=positive(r["circonferenceencm"]),
            stage=r["stadedeveloppement"],
            domain=r["domanialite"],
            address=r["adresse"],
            extra=r["complementadresse"],
            surface=surfaces[0] if len(surfaces) == 1 else "unknown",
            **{k: [v["id"] for v in hits[k]] for k in ("streets", "parks", "quarters")},
        )
    )

assert len(trees) == len({f["properties"]["id"] for f in trees}) > 0
assert all(layers.values())


def serialize(group):
    result = []
    for geom, props in group:
        snapped = set_precision(geom, 0.0000001)
        if not snapped.is_empty:
            result.append(feature(snapped, **props))
    return result


atlas = {k: serialize(v) for k, v in layers.items()}
atlas["trees"] = sorted(trees, key=lambda t: t["properties"]["id"])
atlas["boundary"] = feature(set_precision(boundary, 0.0000001))
atlas["bounds"] = [w, s, e, n]
atlas["date"] = datetime.now(timezone.utc).date().isoformat()
atlas["sources"] = dict(sorted(sources.items()))


# Four local image quadrants in Web Mercator, the map's projection.
def mercator(lon, lat):
    return 6378137 * math.radians(lon), 6378137 * math.asinh(
        math.tan(math.radians(lat))
    )


def lonlat(x, y):
    return [math.degrees(x / 6378137), math.degrees(math.atan(math.sinh(y / 6378137)))]


x0, y0 = mercator(w - 0.0015, s - 0.0009)
x1, y1 = mercator(e + 0.0015, n + 0.0009)
xm, ym = (x0 + x1) / 2, (y0 + y1) / 2
atlas["photos"] = []
for i, (a, b, c, d) in enumerate(
    [(x0, ym, xm, y1), (xm, ym, x1, y1), (x0, y0, xm, ym), (xm, y0, x1, ym)]
):
    query = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS="ORTHOIMAGERY.ORTHOPHOTOS2024",
        STYLES="",
        CRS="EPSG:3857",
        BBOX=f"{a},{b},{c},{d}",
        WIDTH=2048,
        HEIGHT=round(2048 * (d - b) / (c - a)),
        FORMAT="image/jpeg",
    )
    image = download("https://data.geopf.fr/wms-r?" + urlencode(query))
    if not image.startswith(b"\xff\xd8") or len(image) < 50000:
        raise RuntimeError("Photographie IGN absente")
    name = f"ortho-2024-{i}.jpg"
    (OUT / name).write_bytes(image)
    atlas["photos"].append(
        {
            "file": name,
            "coordinates": [lonlat(a, d), lonlat(c, d), lonlat(c, b), lonlat(a, b)],
        }
    )

add_park_paths(atlas)
save("atlas.json.gz", atlas)
subprocess.run(["node", "scripts/extract-paris-9-buildings.mjs"], cwd=ROOT, check=True)
print(
    {k: len(v) for k, v in layers.items()},
    len(trees),
    Counter(t["properties"]["surface"] for t in trees),
)
