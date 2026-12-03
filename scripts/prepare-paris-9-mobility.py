# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3"]
# ///
"""Prépare les lignes, arrêts et équipements visibles dans le contour du 9e."""

import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from shapely import STRtree, line_merge, set_precision, union_all
from shapely.geometry import LineString, Point, mapping, shape

out = Path(__file__).resolve().parents[1] / "public/data/paris-9"
atlas = json.loads(gzip.decompress((out / "atlas.json.gz").read_bytes()))
boundary = shape(atlas["boundary"]["geometry"])
west, south, east, north = boundary.bounds
IDFM = "data.iledefrance-mobilites.fr"
PARIS = "opendata.paris.fr"


def read(url):
    with urlopen(url, timeout=90) as response:
        raw = response.read()
    return json.loads(gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw)


def rows(host, dataset, columns, where):
    base = f"https://{host}/api/explore/v2.1/catalog/datasets/{dataset}"
    meta = read(base)["metas"]["default"]
    return read(
        base + "/exports/json?" + urlencode({"select": columns, "where": where})
    ), {
        "url": f"https://{host}/explore/dataset/{dataset}/",
        "date": meta["data_processed"][:10],
        "license": meta["license"],
        "title": meta["title"],
    }


def box(field):
    return f"in_bbox({field},{south},{west},{north},{east})"


def ids(field, values):
    return (
        field
        + " in ("
        + ",".join("'" + str(v) + "'" for v in sorted(set(values)))
        + ")"
    )


def feature(geom, **props):
    return {"type": "Feature", "geometry": mapping(geom), "properties": props}


def point(row, field):
    p = row[field]
    geom = Point(p["lon"], p["lat"])
    return geom if boundary.covers(geom) else None


jobs = {
    "routes": (
        IDFM,
        "traces-des-lignes-de-transport-en-commun-idfm",
        "route_id,route_short_name,route_long_name,route_color,shape",
        "route_type='Bus' and " + box("shape"),
    ),
    "stops": (
        IDFM,
        "arrets-lignes",
        "id,shortname,stop_id,stop_name,pointgeo",
        "mode='Bus' and " + box("pointgeo"),
    ),
    "access": (
        IDFM,
        "acces",
        "accid,accname,accshortname,accisentry,accisexit,accgeopoint",
        box("accgeopoint"),
    ),
    "water": (
        PARIS,
        "fontaines-a-boire",
        "gid,modele,type_objet,voie,geo_point_2d",
        box("geo_point_2d"),
    ),
    "bikes": (
        PARIS,
        "velib-emplacement-des-stations",
        "stationcode,name,capacity,coordonnees_geo",
        box("coordonnees_geo"),
    ),
}
with ThreadPoolExecutor(max_workers=4) as pool:
    downloaded = dict(zip(jobs, pool.map(lambda args: rows(*args), jobs.values())))
data = {k: v[0] for k, v in downloaded.items()}
sources = {k: v[1] for k, v in downloaded.items()}


def line_parts(geometry):
    if isinstance(geometry, LineString):
        if geometry.length:
            yield geometry
    else:
        for part in getattr(geometry, "geoms", ()):
            yield from line_parts(part)


routes = []
for r in data["routes"]:
    # A GTFS line can contain overlapping variants, both directions, and boundary touches.
    clipped = shape(r["shape"]["geometry"]).intersection(boundary)
    lines = list(line_parts(clipped))
    if not lines:
        continue
    geom = line_merge(set_precision(union_all(lines), 1e-7))
    if not geom.is_empty:
        routes.append(
            feature(
                geom,
                id=r["route_id"],
                name=r["route_short_name"],
                title=r["route_long_name"],
                color="#" + (r["route_color"] or "405F88").lstrip("#"),
            )
        )

stops = {}
for r in data["stops"]:
    geom = point(r, "pointgeo")
    if geom is None:
        continue
    record = stops.setdefault(
        r["stop_id"],
        feature(
            geom, kind="bus", id=r["stop_id"], name=r["stop_name"], lines=[], labels=[]
        ),
    )
    props = record["properties"]
    if r["id"] not in props["lines"]:
        props["lines"].append(r["id"])
        props["labels"].append(r["shortname"])


def label_streets(stops, streets):
    # The nearest named carriageway provides a street reference, not a postal address.
    from shapely.affinity import scale

    def metres(geom):
        return scale(geom, xfact=73100, yfact=111200, origin=(0, 0))

    roads = [metres(shape(f["geometry"])) for f in streets]
    index = STRtree(roads)
    for stop in stops:
        pos = metres(shape(stop["geometry"]))
        i = index.nearest(pos)
        if pos.distance(roads[i]) <= 24:
            stop["properties"]["street"] = streets[i]["properties"]["name"]


label_streets(stops.values(), atlas["streets"])

facilities = []
for r in data["water"]:
    geom = point(r, "geo_point_2d")
    if geom is not None:
        facilities.append(
            feature(
                geom,
                kind="fontaine",
                id=r["gid"],
                name=(
                    "Fontaine Wallace · " if r["type_objet"] == "FONTNE_WALLACE" else ""
                )
                + (r["modele"] or "Fontaine à boire"),
                detail=r["voie"],
            )
        )
for r in data["bikes"]:
    geom = point(r, "coordonnees_geo")
    if geom is not None:
        facilities.append(
            feature(
                geom,
                kind="velib",
                id=r["stationcode"],
                name=r["name"],
                capacity=r["capacity"],
            )
        )

access = {r["accid"]: r for r in data["access"] if point(r, "accgeopoint") is not None}
links, sources["links"] = rows(
    IDFM, "relations-acces", "accid,zdaid", ids("accid", access)
)
zones, sources["zones"] = rows(
    IDFM,
    "zones-d-arrets",
    "zdaid,zdcid,zdaname,zdatype",
    ids("zdaid", [link["zdaid"] for link in links]),
)
by_zone = {r["zdaid"]: r for r in zones}
names = {}
for link in links:
    zone = by_zone.get(link["zdaid"])
    if zone and zone["zdatype"] == "metroStation":
        names.setdefault(link["accid"], {})[zone["zdcid"]] = zone["zdaname"]
for key, stations in names.items():
    r = access[key]
    direction = (
        "Entrée et sortie"
        if r["accisentry"] == r["accisexit"] == "true"
        else "Sortie"
        if r["accisexit"] == "true"
        else "Entrée"
        if r["accisentry"] == "true"
        else "Accès"
    )
    number = " " + str(r["accshortname"]) if r["accshortname"] else ""
    desc = direction + number + (" · " + r["accname"] if r["accname"] else "")
    facilities.append(
        feature(
            point(r, "accgeopoint"),
            kind="metro",
            id=key,
            name=" / ".join(sorted(set(stations.values()))),
            stations=stations,
            number=str(r["accshortname"] or ""),
            detail=desc,
        )
    )

if not routes or not stops or not names:
    raise ValueError("Extraction incomplète des lignes, arrêts ou accès au métro.")


def collection(items):
    return {
        "type": "FeatureCollection",
        "features": sorted(
            items,
            key=lambda f: (f["properties"].get("kind", ""), f["properties"]["id"]),
        ),
    }


result = {
    "routes": collection(routes),
    "stops": collection(stops.values()),
    "facilities": collection(facilities),
    "sources": sources,
}
target = out / "mobilites.json.gz"
target.write_bytes(
    gzip.compress(
        json.dumps(
            result, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode(),
        mtime=0,
    )
)
print(
    len(routes),
    "lignes,",
    len(stops),
    "points d’arrêt,",
    len(names),
    "accès métro,",
    len(facilities),
    "équipements",
)
