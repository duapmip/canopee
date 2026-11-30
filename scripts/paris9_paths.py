"""Chemins piétons OSM dans les emprises municipales des squares et jardins."""

import gzip
import json
import math
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from shapely import union_all
from shapely.affinity import scale
from shapely.geometry import LineString, shape, mapping


def lines(geom):
    if geom.is_empty:
        return
    if geom.geom_type == "LineString":
        yield geom
    else:
        for part in getattr(geom, "geoms", []):
            yield from lines(part)


def add_park_paths(atlas):
    parks = [(p["properties"]["id"], shape(p["geometry"])) for p in atlas["parks"]]
    queries = []
    for _, g in parks:
        w, s, e, n = g.bounds
        queries.append(
            f'way["highway"~"^(footway|pedestrian|path|steps)$"]({s - 0.0002},{w - 0.0003},{n + 0.0002},{e + 0.0003});'
        )
    query = "[out:json][timeout:35];(" + "".join(queries) + ");out tags geom;"
    request = Request(
        "https://overpass.openstreetmap.fr/api/interpreter?"
        + urlencode({"data": query}),
        headers={"User-Agent": "Canopee-local-atlas/1.0"},
    )
    with urlopen(request, timeout=70) as response:
        raw = response.read()
    osm = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
    if "remark" in osm:
        raise RuntimeError(osm["remark"])
    atlas["osmDate"] = osm["osm3s"]["timestamp_osm_base"]
    paths = {i: [] for i, _ in parks}
    features = []
    for way in osm["elements"]:
        tags = way.get("tags", {})
        if (
            tags.get("area") == "yes"
            or tags.get("indoor") == "yes"
            or tags.get("tunnel")
            or tags.get("footway") in {"sidewalk", "crossing"}
            or tags.get("layer", "0") != "0"
            or tags.get("access") in {"private", "no"}
        ):
            continue
        coords = [(p["lon"], p["lat"]) for p in way["geometry"]]
        for i, g in parks:
            for part in lines(LineString(coords).intersection(g)):
                if part.length < 0.000015:  # suppress mere boundary slivers
                    continue
                paths[i].append(part)
                features.append(
                    {
                        "type": "Feature",
                        "properties": {"park": i, "way": str(way["id"])},
                        "geometry": mapping(part),
                    }
                )
    atlas["paths"] = features
    lon_m = 111320 * math.cos(math.radians(48.877))

    def metric(g):
        return scale(g, xfact=lon_m, yfact=110540, origin=(2.338, 48.877))

    by_park = {i: metric(union_all(parts)) for i, parts in paths.items() if parts}
    for t in atlas["trees"]:
        candidates = [by_park[i] for i in t["properties"]["parks"] if i in by_park]
        if candidates:
            point = metric(shape(t["geometry"]))
            t["properties"]["pathMeters"] = round(
                min(point.distance(path) for path in candidates)
            )
