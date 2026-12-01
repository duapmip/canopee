"""Public road footprints, inferred crossing stripes, and metric surface textures."""

import argparse
import concurrent.futures
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import numpy as np
from PIL import Image, ImageOps
from shapely import STRtree, make_valid
from shapely.affinity import affine_transform
from shapely.geometry import Point, box, shape, mapping
from shapely.ops import transform
from common import OUTPUT, unpack, project, lonlat, write_json


def request(url):
    with urlopen(
        Request(url, headers={"User-Agent": "Canopee-Paris-9-public-atlas/1.0"}),
        timeout=45,
    ) as r:
        return r.read()


def polygons(g):
    if g.geom_type == "Polygon" and g.area > 0.04:
        yield g
    elif hasattr(g, "geoms"):
        for p in g.geoms:
            yield from polygons(p)


def stripes(p, curbs):
    ring = np.asarray(p.minimum_rotated_rectangle.exterior.coords)
    candidates = []
    for i in [0, 1]:
        a = ring[i + 1] - ring[i]
        length = np.linalg.norm(a)
        a /= length
        center = np.array(p.centroid.coords[0])
        score = 0
        for sign in (-1, 1):
            for margin in (0.5, 1.3, 2.4):
                if len(
                    curbs.query(
                        Point(center + sign * a * (length / 2 + margin)),
                        predicate="intersects",
                    )
                ):
                    score += 1
                    break
        candidates.append((score, length, a))
    _, _, axis = max(candidates, key=lambda x: (x[0], x[1]))
    ux, uy = axis
    local = affine_transform(p, [ux, uy, -uy, ux, 0, 0])
    x, y, r, t = local.bounds
    # Short axis across the stripe, long axis across the roadway. Centre the painted bands.
    count = max(1, int((r - x + 0.45) / 1.07))
    start = (x + r - (count - 1) * 1.07 - 0.5) / 2
    for i in range(count):
        strip = local.intersection(
            box(start + i * 1.07, y - 0.1, start + i * 1.07 + 0.5, t + 0.1)
        )
        yield from polygons(affine_transform(strip, [ux, -uy, uy, ux, 0, 0]))


def streets(cache):
    atlas = unpack("atlas.json.gz")
    district = transform(project, shape(atlas["boundary"]["geometry"]))
    boundary = district.buffer(28)
    west, south, east, north = transform(lonlat, boundary).bounds
    walks = STRtree(
        [transform(project, shape(f["geometry"])) for f in atlas["sidewalk"]]
    )
    features = []
    counts = {}
    for role, slug in [
        ("road", "chaussees"),
        ("shared", "aires-mixtes-vehicules-et-pietons"),
        ("crossing", "passages-pietons"),
    ]:
        path = cache / (slug + ".geojson")
        if not path.exists():
            q = urlencode(
                {
                    "where": f"in_bbox(geo_shape,{south},{west},{north},{east})",
                    "select": "geo_shape,objectid",
                }
            )
            path.write_bytes(
                request(
                    "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/plan-de-voirie-"
                    + slug
                    + "/exports/geojson?"
                    + q
                )
            )
        count = 0
        for f in json.loads(path.read_text())["features"]:
            poly = make_valid(transform(project, shape(f["geometry"]))).intersection(
                boundary
            )
            if poly.is_empty or poly.area < 0.1:
                continue
            count += 1
            parts = [
                q
                for p in polygons(poly)
                for q in (
                    stripes(p, walks) if role == "crossing" else [p.simplify(0.075)]
                )
            ]
            if not parts:
                continue
            rings = [mapping(transform(lonlat, q))["coordinates"] for q in parts]
            features.append(
                {
                    "type": "Feature",
                    "properties": {"surface": role},
                    "geometry": {
                        "type": "MultiPolygon",
                        "coordinates": [
                            [
                                [[round(x, 7), round(y, 7)] for x, y in ring]
                                for ring in polygon
                            ]
                            for polygon in rings
                        ],
                    },
                }
            )
        counts[role] = count
    write_json(
        OUTPUT / "streetscape.json.gz",
        {"type": "FeatureCollection", "features": features, "counts": counts},
    )
    print("Voirie", counts, flush=True)


def materials(cache):
    textures = {
        "road": "asphalt_04",
        "walk": "clean_asphalt",
        "paving": "precast_stone_paving",
        "slate": "roof_slates_02",
        "clay": "clay_roof_tiles",
        "metal": "metal_plate",
    }

    def download(pair):
        name, slug = pair
        data = json.loads(request("https://api.polyhaven.com/files/" + slug))
        file = cache / (slug + ".jpg")
        if not file.exists():
            file.write_bytes(request(data["Diffuse"]["1k"]["jpg"]["url"]))
        im = Image.open(file).convert("RGB")
        if name in ("slate", "clay", "metal"):
            # Pack the metre-scale grain of each scan into one linear luminance channel.
            gray = np.asarray(ImageOps.grayscale(im), float)
            a, b = np.percentile(gray, [3, 97])
            return name, Image.fromarray(
                np.uint8(np.clip((gray - a) / max(1, b - a), 0, 1) * 190 + 30)
            )
        im = im.resize((256, 256), Image.Resampling.LANCZOS)
        val = np.asarray(im, float)
        lum = val.mean(axis=2)
        rgb = {
            "road": [83, 83, 84],
            "walk": [145, 141, 136],
            "paving": [163, 157, 148],
        }[name]
        surf = np.asarray(rgb)[None, None, :] + np.clip(lum - np.median(lum), -55, 55)[
            :, :, None
        ] * (0.78 if name == "paving" else 0.62)
        Image.fromarray(surf.clip(0, 255).astype("uint8")).save(
            OUTPUT / (name + ".webp"), quality=90
        )
        return name, None

    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        images = dict(pool.map(download, textures.items()))
    Image.merge(
        "RGB", [images[k].resize((1024, 1024)) for k in ("slate", "clay", "metal")]
    ).save(OUTPUT / "roof-grain.webp", quality=95, method=5)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cache", type=Path)
    path = p.parse_args().cache
    path.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        for f in [pool.submit(streets, path), pool.submit(materials, path)]:
            f.result()
