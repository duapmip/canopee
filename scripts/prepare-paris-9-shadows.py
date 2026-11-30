# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3"]
# ///
"""Ombres de volumes verticaux avec cours intérieures, pour une journée d'été."""

from concurrent.futures import ProcessPoolExecutor
import gzip
import json
import math
from pathlib import Path
import subprocess

from shapely import make_valid, set_precision, union_all
from shapely.affinity import translate
from shapely.geometry import MultiPoint, Polygon, mapping, shape
from shapely.geometry.polygon import orient

ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / "public/data/paris-9"


def polygons(g):
    if g.geom_type == "Polygon":
        yield orient(g)
    else:
        for part in getattr(g, "geoms", []):
            yield from polygons(part)


def init():
    global buildings, boundary, lat
    atlas = json.loads(gzip.decompress((DIR / "atlas.json.gz").read_bytes()))
    boundary = make_valid(shape(atlas["boundary"]["geometry"]))
    lat = boundary.centroid.y
    buildings = []
    for f in json.loads(gzip.decompress((DIR / "buildings.json.gz").read_bytes()))[
        "features"
    ]:
        h = f["properties"]["h"]
        if h > 0:
            for g in polygons(make_valid(shape(f["geometry"]))):
                if not g.is_empty and g.distance(boundary) < 0.00255:
                    buildings.append((g, h, g.equals(g.convex_hull)))


def prepare(sun):
    hour, alt, az = sun
    shadows = []
    for g, h, convex in buildings:
        length = min(180, h / math.tan(alt))
        dx = -math.sin(az) * length / (111320 * math.cos(math.radians(lat)))
        dy = -math.cos(az) * length / 110540
        if convex:
            coords = list(g.exterior.coords)[:-1]
            shadows.append(
                MultiPoint(coords + [(x + dx, y + dy) for x, y in coords]).convex_hull
            )
        else:
            # The roof projection and the swept outward-facing walls form the silhouette.
            # Rings are oriented so that the exterior is to the right, including in courtyards.
            parts = [g, translate(g, xoff=dx, yoff=dy)]
            for ring in (g.exterior, *g.interiors):
                coords = list(ring.coords)
                for (x, y), (u, v) in zip(coords, coords[1:]):
                    if (u - x) * dy - (v - y) * dx < 0:
                        parts.append(
                            Polygon(
                                [(x, y), (u, v), (u + dx, v + dy), (x + dx, y + dy)]
                            )
                        )
            shadows.append(union_all(parts))
    mask = union_all(shadows, grid_size=0.0000001).intersection(boundary)
    mask = set_precision(mask.simplify(0.0000015), 0.0000001)
    raw = json.dumps(
        {
            "type": "FeatureCollection",
            "features": [
                {"type": "Feature", "properties": {}, "geometry": mapping(g)}
                for g in polygons(mask)
            ],
        },
        separators=(",", ":"),
    ).encode()
    (DIR / f"shadow-{hour}.json.gz").write_bytes(
        gzip.compress(raw, compresslevel=6, mtime=0)
    )
    return hour


if __name__ == "__main__":
    positions = subprocess.check_output(
        [
            "node",
            "--input-type=module",
            "-e",
            """
        import {sunPosition} from './src/sun.js';
        const hours = Array.from({length:15}, (_,i) => 7+i);
        console.log(JSON.stringify(hours.map(h => {
          const sun = sunPosition(new Date(Date.UTC(2026,5,25,h-2)),48.877,2.338);
          return [h,sun.altitude,sun.azimuth];
        })));
    """,
        ],
        cwd=ROOT,
    )
    with ProcessPoolExecutor(max_workers=3, initializer=init) as pool:
        for hour in pool.map(prepare, json.loads(positions)):
            print(f"{hour} h", flush=True)
