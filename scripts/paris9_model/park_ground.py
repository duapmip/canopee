"""Build compact metric garden polygons from OSM and low vegetation in the Apur survey."""

import io
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from common import OUTPUT, local_xy, lonlat, metric, project, unpack, write_json
from PIL import Image, ImageOps
from shapely import make_valid, transform, union_all
from shapely.geometry import LineString, Polygon, box, shape
from shapely.ops import polygonize

SCANS = {"bed": "leafy_grass", "gravel": "gravel_floor"}


def fetch(url):
    request = Request(
        url, headers={"User-Agent": "CanopeeParis9/1.0 (github.com/duapmip/canopee)"}
    )
    with urlopen(request, timeout=40) as response:
        return response.read()


def prepare_scans(cache):
    archive = cache / "lawn.zip"
    if not archive.exists():
        archive.write_bytes(fetch("https://ambientcg.com/get?file=Grass004_1K-JPG.zip"))
    with (
        zipfile.ZipFile(archive) as z,
        Image.open(io.BytesIO(z.read("Grass004_1K-JPG_Color.jpg"))) as lawn,
    ):
        lawn.resize((512, 512), Image.Resampling.LANCZOS).save(
            OUTPUT / "park-lawn.webp", quality=84, method=6
        )
    for surface, name in SCANS.items():
        path = cache / (name + ".jpg")
        if not path.exists():
            meta = json.loads(fetch("https://api.polyhaven.com/files/" + name))
            key = next(k for k in meta if k.lower() in {"diffuse", "diff", "color"})
            path.write_bytes(fetch(meta[key]["1k"]["jpg"]["url"]))
        image = (
            Image.open(path).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
        )
        if surface == "bed":
            # Keep exposed soil and leaf detail, balancing dry stock foliage to summer greens.
            rgb = np.asarray(image, dtype=float)
            vegetation = np.clip((rgb[:, :, 1] - rgb[:, :, 2] - 8) / 38, 0, 1)
            rgb[:, :, 0] *= 1 - 0.29 * vegetation
            rgb[:, :, 1] *= 1 + 0.09 * vegetation
            image = Image.fromarray(np.uint8(np.clip(rgb, 0, 255)))
        if surface == "gravel":
            # Use the pebble relief with a pale aggregate representative of the square.
            image = ImageOps.colorize(ImageOps.grayscale(image), "#796e5b", "#efe4ca")
        image.save(OUTPUT / ("park-" + surface + ".webp"), quality=82, method=6)


def classify(t):
    if t.get("landuse") in {"grass", "meadow"} or t.get("landcover") == "grass":
        return "lawn"
    if t.get("natural") == "scrub" or t.get("landuse") == "flowerbed":
        return "bed"
    if t.get("leisure") == "pitch":
        return "pitch"
    if t.get("leisure") in {"playground", "sandpit"}:
        return "play"
    if t.get("natural") == "water" or t.get("amenity") == "fountain":
        return "water"


def osm_ground(root, park):
    nodes = {
        n.get("id"): project(float(n.get("lon")), float(n.get("lat")))
        for n in root.findall("node")
    }
    ways = {}
    surfaces = defaultdict(list)
    paths = set()

    def tags(element):
        return {t.get("k"): t.get("v") for t in element.findall("tag")}

    for way in root.findall("way"):
        pts = [nodes.get(nd.get("ref")) for nd in way.findall("nd")]
        if len(pts) < 2 or None in pts:
            continue
        ways[way.get("id")] = pts
        t = tags(way)
        kind = classify(t)
        if kind and len(pts) >= 4 and pts[0] == pts[-1]:
            surfaces[kind].append(make_valid(Polygon(pts)).intersection(park))
        if (
            t.get("highway") not in {"footway", "pedestrian", "steps", "path"}
            or t.get("footway") in {"sidewalk", "traffic_island", "crossing"}
            or t.get("layer", "0") != "0"
            or t.get("tunnel")
            or t.get("bridge")
            or t.get("indoor") == "yes"
            or t.get("access") in {"private", "no"}
        ):
            continue
        stone = (
            t.get("surface")
            in {"concrete", "paved", "asphalt", "paving_stones", "sett", "cobblestone"}
            or t.get("highway") == "steps"
        )
        if t.get("area") == "yes" and pts[0] == pts[-1]:
            g = make_valid(Polygon(pts))
        else:
            line = LineString(pts).intersection(park)
            if line.length < 1.6:
                continue
            val = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:m)?", t.get("width", ""))
            width = min(10, max(0.65, float(val[1]))) if val else 2.2
            g = line.buffer(width / 2, quad_segs=3)
        clip = g.intersection(park)
        if clip.area > 1:
            surfaces["paving" if stone else "gravel"].append(clip)
            paths.add(way.get("id"))
    for rel in root.findall("relation"):
        kind = classify(tags(rel))
        if not kind or tags(rel).get("type") != "multipolygon":
            continue
        polygons = {}
        for role in ["outer", "inner"]:
            lines = [
                LineString(ways[m.get("ref")])
                for m in rel.findall("member")
                if m.get("type") == "way"
                and m.get("role") == role
                and m.get("ref") in ways
            ]
            polygons[role] = union_all(list(polygonize(lines)))
        surfaces[kind].append(
            polygons["outer"].difference(polygons["inner"]).intersection(park)
        )
    return surfaces, paths


def low_plants(image, park):
    # Input is the north-up, one-metre Lambert-93 export used by prepare-paris-9-canopy.
    assert image.tag_v2[33550][:2] == (1.0, 1.0)
    _, _, _, ox, oy, _ = image.tag_v2[33922]
    w, s, e, n = park.bounds
    x0, y0 = int(np.floor(w - ox)), int(np.floor(oy - n))
    data = np.asarray(image.crop((x0, y0, int(np.ceil(e - ox)), int(np.ceil(oy - s)))))
    height = np.where(data >= 100, data - 100, data)
    cells = []
    for j, row in enumerate((height > 0.03) & (height <= 1.2)):
        edges = np.flatnonzero(np.diff(np.r_[False, row, False]))
        for a, b in edges.reshape(-1, 2):
            cells.append(box(ox + x0 + a, oy - y0 - j - 1, ox + x0 + b, oy - y0 - j))
    # Isolated metre pixels (often mixed canopy and pavement) are too
    # uncertain to draw as a square of turf. Keep continuous planted patches.
    patches = union_all(cells).buffer(-0.83).buffer(1.13).buffer(-0.30)
    return (
        union_all([g for g in polygons(patches) if g.area >= 5])
        .intersection(park)
        .simplify(0.24)
    )


def polygons(geom):
    if geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        if geom.area > 0.35:
            yield geom
    else:
        for part in getattr(geom, "geoms", []):
            yield from polygons(part)


def build(cache, raster):
    cache.mkdir(parents=True, exist_ok=True)
    prepare_scans(cache)
    result = []
    image = Image.open(raster)
    for f in unpack("atlas.json.gz")["parks"]:
        park = make_valid(metric(f))
        pid = f["properties"]["id"]
        path = cache / (pid + ".osm")
        if not path.exists():
            w, s, e, n = shape(f["geometry"]).bounds
            path.write_bytes(
                fetch(
                    f"https://api.openstreetmap.org/api/0.6/map?bbox={w - 0.00003},{s - 0.00003},{e + 0.00003},{n + 0.00003}"
                )
            )
        root = ET.parse(path)
        surfaces, paths = osm_ground(root, park)
        low = low_plants(image, park)
        # Within a surveyed garden layout, the more recent boundaries take priority.
        if surfaces["bed"] and pid == "109":
            low = low.intersection(union_all(surfaces["bed"]).buffer(0.45))
        surfaces["low"].append(low)
        # Unmapped surfaces in courtyards use a neutral mineral finish.
        surfaces["court" if pid in {"10733", "113", "11834"} else "base"].append(park)
        used = Polygon()
        features = []
        for kind in [
            "water",
            "paving",
            "gravel",
            "play",
            "pitch",
            "bed",
            "lawn",
            "low",
            "court",
            "base",
        ]:
            if not surfaces[kind]:
                continue
            whole = union_all(surfaces[kind])
            parts = list(polygons(whole.difference(used).simplify(0.14)))
            for poly in parts:
                rings = []
                for ring in [poly.exterior, *poly.interiors]:
                    ll = transform(LineString(ring.coords), lonlat, interleaved=False)
                    rings.append(
                        np.round(local_xy(np.asarray(ll.coords)[:-1]) * 10)
                        .astype(int)
                        .tolist()
                    )
                features.append([kind, rings])
            used = used.union(whole)
        result.append({"park": pid, "paths": sorted(paths), "surfaces": features})
    write_json(OUTPUT / "park-ground.json.gz", result)
    print(
        "Parks",
        len(result),
        "paths",
        sum(len(p["paths"]) for p in result),
        "surfaces",
        sum(len(p["surfaces"]) for p in result),
    )


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2])
