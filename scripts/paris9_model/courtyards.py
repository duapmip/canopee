"""Build frontage divisions and courtyard surfaces. Keep source downloads in a scratch directory.

Usage: python courtyards.py CACHE APUR_2021_TIF
"""

import gzip
import json
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from common import DATA, OUTPUT, local_xy, lonlat, metric, project, unpack, write_json
from park_ground import low_plants, polygons
from PIL import Image, ImageDraw
from shapely import STRtree, get_parts, make_valid, transform, union_all
from shapely.geometry import LineString, Point, Polygon, mapping, shape

CADASTRE = "https://cadastre.data.gouv.fr/data/etalab-cadastre/latest/geojson/communes/75/75109/cadastre-75109-parcelles.json.gz"
SURFACES = {
    "paving_stones": "paves",
    "sett": "paves",
    "cobblestone": "paves",
    "concrete": "beton",
    "asphalt": "asphalte",
    "gravel": "gravier",
    "fine_gravel": "gravier",
    "grass": "pelouse",
    "paved": "mineral",
    "concrete:plates": "dalles",
    "compacted": "stabilise",
}


def cached(path, url):
    if not path.exists():
        request = Request(url, headers={"User-Agent": "CanopeeParis9/1.0"})
        with urlopen(request, timeout=60) as response:
            path.write_bytes(response.read())
    return path


def osm_areas(cache, bounds):
    ways, nodes, tagged = {}, {}, {}
    w, s, e, n = bounds
    for i, x in enumerate(np.linspace(w - 0.0003, e + 0.0003, 5)[:-1]):
        for j, y in enumerate(np.linspace(s - 0.0003, n + 0.0003, 4)[:-1]):
            bbox = f"{x},{y},{x + (e - w + 0.0006) / 4},{y + (n - s + 0.0006) / 3}"
            path = cached(
                cache / f"map-{i}-{j}.osm",
                "https://api.openstreetmap.org/api/0.6/map?bbox=" + bbox,
            )
            root = ET.parse(path).getroot()
            for node in root.iter("node"):
                nodes[node.get("id")] = (float(node.get("lon")), float(node.get("lat")))
            for way in root.iter("way"):
                tags = {t.get("k"): t.get("v") for t in way.iter("tag")}
                refs = [nd.get("ref") for nd in way.iter("nd")]
                if (
                    len(refs) < 4
                    or refs[0] != refs[-1]
                    or "building" in tags
                    or tags.get("indoor") == "yes"
                    or tags.get("layer", "0") != "0"
                ):
                    continue
                kind = SURFACES.get(tags.get("surface"))
                if not kind and tags.get("landuse") in ("grass", "meadow", "flowerbed"):
                    kind = "massif" if tags["landuse"] == "flowerbed" else "pelouse"
                if not kind and tags.get("landcover") == "grass":
                    kind = "pelouse"
                # A closed linear highway can encircle a block without paving its interior.
                if kind and ("highway" not in tags or tags.get("area") == "yes"):
                    ways[way.get("id")] = refs
                    tagged[way.get("id")] = kind
    areas = []
    for key, refs in ways.items():
        poly = make_valid(Polygon([project(*nodes[r]) for r in refs]))
        areas.extend((part, tagged[key]) for part in polygons(poly))
    return sorted(areas, key=lambda a: a[0].area)


def frontages(parcels, ids, courts):
    shapes = [transform(p, local_xy) for p in parcels]
    tree = STRtree(shapes)
    walls = unpack("maquette/walls.json.gz")["walls"]
    inside = STRtree([transform(shape(f["geometry"]), local_xy) for f in courts])
    courtyard_walls = []
    divisions = {}
    for idx, (owner, x1, y1, x2, y2, base, top, court, *_) in enumerate(walls):
        ax, ay, bx, by = np.array([x1, y1, x2, y2]) / 10
        dx, dy = bx - ax, by - ay
        length = np.hypot(dx, dy)
        if length >= 2.4 and top - base >= 23 and not court:
            probe = Point(
                (ax + bx) / 2 + dy * 0.9 / length, (ay + by) / 2 - dx * 0.9 / length
            )
            if inside.query(probe, predicate="intersects").size:
                courtyard_walls.append(idx)
        if length < 2.4 or top - base < 23 or court:
            continue
        # Probe just behind the frontage to avoid small road/parcel registration offsets.
        nx, ny = -dy * 0.65 / length, dx * 0.65 / length
        edge = LineString([(ax + nx, ay + ny), (bx + nx, by + ny)])
        runs = []
        for k in tree.query(edge, predicate="intersects"):
            for part in get_parts(edge.intersection(shapes[k])):
                if part.geom_type != "LineString" or part.length < 2.2:
                    continue
                ends = sorted(
                    edge.project(Point(p)) / length
                    for p in (part.coords[0], part.coords[-1])
                )
                runs.append((*ends, ids[k]))
        runs.sort()
        if not runs or sum(b - a for a, b, _ in runs) < 0.82:
            continue
        # A frontage can graze a parcel corner and re-enter the same parcel.
        sections = []
        for a, b, key in runs:
            if sections and key == sections[-1][2]:
                sections[-1][1] = max(b, sections[-1][1])
            else:
                sections.append([a, b, key])
        divisions[idx] = [
            [
                round(1000 * (b + sections[i + 1][0]) / 2)
                if i + 1 < len(sections)
                else 1000,
                key,
            ]
            for i, (a, b, key) in enumerate(sections)
        ]
    write_json(
        OUTPUT / "frontages.json.gz", {"sections": divisions, "courts": courtyard_walls}
    )
    print(
        "Cadastral frontages",
        len(divisions),
        "with divisions",
        sum(len(s) > 1 for s in divisions.values()),
        flush=True,
    )


def ortho_tiles(atlas):
    tiles = []
    for item in atlas["photos"]:
        # Small insets along the edges of the sampling mask exclude neighbouring walls.
        (w, n), (e, _), (_, s), _ = item["coordinates"]
        tiles.append(
            (np.asarray(Image.open(DATA / item["file"]).convert("RGB")), w, s, e, n)
        )
    return tiles


def observed_tone(geom, tiles):
    ll = transform(geom, lonlat, interleaved=False)
    west, south, east, north = ll.bounds
    samples = []
    for img, w, s, e, n in tiles:
        if east <= w or west >= e or north <= s or south >= n:
            continue
        h, width = img.shape[:2]

        left, top = (
            max(0, int((west - w) / (e - w) * width)),
            max(0, int((n - north) / (n - s) * h)),
        )
        right, bottom = (
            min(width, int((east - w) / (e - w) * width) + 1),
            min(h, int((n - south) / (n - s) * h) + 1),
        )
        if right <= left or bottom <= top:
            continue
        mask = Image.new("1", (right - left, bottom - top))
        draw = ImageDraw.Draw(mask)
        for ring, value in [(ll.exterior, 1), *((r, 0) for r in ll.interiors)]:
            draw.polygon(
                [
                    ((x - w) / (e - w) * width - left, (n - y) / (n - s) * h - top)
                    for x, y in ring.coords
                ],
                fill=value,
            )
        values = img[top:bottom, left:right][np.asarray(mask)]
        if len(values):
            samples.append(values)
    if not samples:
        return "#b3aaa0"
    rgb = np.percentile(np.concatenate(samples), 65, axis=0)
    # Retain the observed tint, suppress baked shadows and quantise for light vector tiles.
    rgb = np.clip(153 + 0.46 * (rgb - 110), 110, 209)
    return "#" + "".join(f"{int(round(v / 4) * 4):02x}" for v in rgb)


def courtyard_tiles(features, tiles):
    # Reuse the georeferencing of the existing IGN tiles. A sparse alpha mask keeps
    # street and roof imagery out of the model, including around courtyard islands.
    for index, (image, w, s, e, n) in enumerate(tiles):
        photo = Image.fromarray(image)
        photo.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        width, height = photo.size
        base = Image.new("RGBA", photo.size)
        draw = ImageDraw.Draw(base)
        for f in features:
            p = f["properties"]
            if p["source"] != "ign":
                continue
            geom = shape(f["geometry"])
            west, south, east, north = geom.bounds
            if east <= w or west >= e or north <= s or south >= n:
                continue
            for ring, color in [
                (geom.exterior, p["tone"]),
                *((r, (0, 0, 0, 0)) for r in geom.interiors),
            ]:
                draw.polygon(
                    [
                        ((x - w) / (e - w) * width, (n - y) / (n - s) * height)
                        for x, y in ring.coords
                    ],
                    fill=color,
                )
        observed = np.asarray(photo, dtype=float)
        pixels = np.array(base)
        # Keep visible surface detail while reducing the fixed shadows in the nadir image.
        weight = 0.48 * np.clip((observed.mean(axis=2) - 22) / 75, 0, 1)
        pixels[:, :, :3] = np.where(
            pixels[:, :, 3, None] > 0,
            pixels[:, :, :3] * (1 - weight[:, :, None])
            + (38 + 0.82 * observed) * weight[:, :, None],
            0,
        )
        Image.fromarray(pixels).save(
            OUTPUT / f"courtyard-{index}.webp", quality=81, method=6
        )


def build(cache, raster):
    cache.mkdir(parents=True, exist_ok=True)
    atlas = unpack("atlas.json.gz")
    with gzip.open(cached(cache / "parcelles.gz", CADASTRE)) as f:
        cad = sorted(json.load(f)["features"], key=lambda f: f["properties"]["id"])
    parcels = [make_valid(shape(f["geometry"])) for f in cad]
    osm = osm_areas(cache, atlas["bounds"])
    tree = STRtree([g for g, _ in osm])
    buildings = [make_valid(metric(f)) for f in unpack("buildings.json.gz")["features"]]
    reserved = buildings + [
        make_valid(metric(f))
        for k in ("parks", "streets", "sidewalk", "median")
        for f in atlas[k]
    ]
    occupied = STRtree(reserved)
    limit = make_valid(metric(atlas["boundary"]))
    image, tiles = Image.open(raster), ortho_tiles(atlas)
    features, count = [], 0

    def add(part, kind, source, court):
        ll = transform(
            part.simplify(0.15, preserve_topology=True), lonlat, interleaved=False
        )
        ll = transform(ll, lambda a: np.round(a, 7))
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "surface": kind,
                    "source": source,
                    "court": court,
                    **(
                        {"tone": observed_tone(part, tiles)}
                        if kind == "indetermine"
                        else {}
                    ),
                },
                "geometry": mapping(ll),
            }
        )

    for raw in parcels:
        parcel = transform(raw, project, interleaved=False).intersection(limit)
        hits = occupied.query(parcel, predicate="intersects")
        if not any(
            i < len(buildings) and buildings[i].intersection(parcel).area > 8
            for i in hits
        ):
            continue
        open_space = parcel.difference(union_all([reserved[i] for i in hits]))
        for floor in polygons(open_space):
            if floor.area < 6 or floor.buffer(-0.85).is_empty:
                continue
            count += 1
            rest = floor
            for i in sorted(tree.query(floor, predicate="intersects")):
                g, kind = osm[i]
                for part in polygons(rest.intersection(g)):
                    add(part, kind, "osm", count)
                rest = rest.difference(g)
            for part in list(polygons(rest)):
                vegetation = low_plants(image, part)
                for patch in polygons(vegetation):
                    add(patch, "vegetation", "apur", count)
                for other in polygons(part.difference(vegetation)):
                    add(other, "indetermine", "ign", count)
    frontages(parcels, list(range(1, len(cad) + 1)), features)
    courtyard_tiles(features, tiles)
    write_json(
        OUTPUT / "courtyards.json.gz",
        {"type": "FeatureCollection", "features": features},
    )
    print(
        "Courtyard spaces",
        count,
        "surfaces",
        Counter(f["properties"]["surface"] for f in features),
        flush=True,
    )


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2])
