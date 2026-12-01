"""Coordinates and local data shared by the district mesh and street imagery importers."""

import gzip
import json
from pathlib import Path
import numpy as np
from pyproj import Transformer
from shapely import transform
from shapely.geometry import shape

DATA = Path(__file__).resolve().parents[2] / "public/data/paris-9"
OUTPUT = DATA / "maquette"
ORIGIN = (2.338, 48.877)
project = Transformer.from_crs(4326, 2154, always_xy=True).transform
lonlat = Transformer.from_crs(2154, 4326, always_xy=True).transform


def local_xy(points):
    lon, lat = np.radians(points).T
    x0, y0 = np.radians(ORIGIN)
    scale = 6371008.8 * np.cos(y0)
    return np.column_stack(
        ((lon - x0) * scale, (np.arcsinh(np.tan(lat)) - np.arcsinh(np.tan(y0))) * scale)
    )


def unpack(name):
    return json.loads(gzip.decompress((DATA / name).read_bytes()))


def write_json(path, data):
    blob = json.dumps(
        data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode()
    path.write_bytes(gzip.compress(blob, compresslevel=8, mtime=0))


def metric(feature):
    return transform(shape(feature["geometry"]), project, interleaved=False)
