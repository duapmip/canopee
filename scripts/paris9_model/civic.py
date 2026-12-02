"""Fetch the revision-pinned Garnier mesh and the district's mapped street bins."""

import json
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import numpy as np
from common import DATA, OUTPUT, local_xy, unpack, write_json
from PIL import Image
from shapely.geometry import Point, shape

HOST = "https://open-landmarks.benmaps.fr"
REVISION = "988f0d2a506a2fe7bef5ecc6090fca74805de649d9ba13ceeae5c0c9afacc50e"


def fetch(url):
    with urlopen(
        Request(
            url,
            headers={"User-Agent": "CanopeeParis9/1.0 (github.com/duapmip/canopee)"},
        ),
        timeout=80,
    ) as response:
        return response.read()


def roof_photo(meta):
    # This orthophoto tile covers the entire landmark and uses the district's metric frame.
    tile = next(
        g
        for g in json.loads((OUTPUT / "roofs.json").read_text())["groups"]
        if g["name"] == "roof-38"
    )
    low, high = (
        local_xy(np.array(tile["bounds"]).reshape(2, 2)) - local_xy([meta["anchor"]])[0]
    )
    with Image.open(OUTPUT / (tile["name"] + ".webp")) as image:
        sx, sy = image.width / (high[0] - low[0]), image.height / (high[1] - low[1])
        bbox = (
            (-54 - low[0]) * sx,
            (high[1] - 82) * sy,
            (54 - low[0]) * sx,
            (high[1] + 82) * sy,
        )
        if min(bbox) < 0 or bbox[2] > image.width or bbox[3] > image.height:
            raise ValueError("Garnier outside roof survey")
        img = image.transform(
            (540, 820), Image.Transform.EXTENT, bbox, Image.Resampling.BICUBIC
        )
        img.save(OUTPUT / "garnier-toiture.webp", quality=92, method=6)


def prepare(cache):
    cache.mkdir(parents=True, exist_ok=True)
    metadata = json.loads(fetch(f"{HOST}/assets/opera-garnier/{REVISION}/asset.json"))
    asset = metadata["lods"]["detail"]
    glb = fetch(HOST + asset["url"])
    if sha256(glb).hexdigest() != asset["sha256"]:
        raise ValueError("Unexpected Garnier model revision")
    (OUTPUT / "garnier.glb").write_bytes(glb)
    footprint = shape(metadata["replacementFootprint"])
    owners = []
    for i, f in enumerate(unpack("buildings.json.gz")["features"]):
        g = shape(f["geometry"])
        if g.intersects(footprint) and g.intersection(footprint).area > 0.60 * g.area:
            owners.append(i)
    info = {
        k: metadata[k]
        for k in [
            "anchor",
            "attribution",
            "artisticLicense",
            "spatialDataLicense",
            "triangles",
            "revision",
            "metadata",
        ]
    }
    info.update(
        owners=owners,
        model="garnier.glb",
        sha256=asset["sha256"],
        source=HOST + "/landmarks/opera-garnier/",
    )
    (OUTPUT / "garnier.json").write_text(
        json.dumps(info, ensure_ascii=False, separators=(",", ":"))
    )
    roof_photo(info)
    boundary = shape(unpack("atlas.json.gz")["boundary"]["geometry"])
    w, s, e, n = boundary.bounds
    path = cache / "bins.json"
    if not path.exists():
        query = f'[out:json][timeout:45];node["amenity"="waste_basket"]({s},{w},{n},{e});out body;'
        path.write_bytes(
            fetch(
                "https://overpass-api.de/api/interpreter?" + urlencode({"data": query})
            )
        )
    data = json.loads(path.read_bytes())
    if data.get("remark"):
        raise ValueError(data["remark"])
    features = []
    for row in data["elements"]:
        xy = [row["lon"], row["lat"]]
        if boundary.covers(Point(*xy)):
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": xy},
                    "properties": {
                        "kind": "corbeille",
                        "id": "osm:" + str(row["id"]),
                        "name": "Corbeille de rue",
                        "detail": "Emplacement cartographié dans OpenStreetMap",
                        "url": "https://www.openstreetmap.org/node/" + str(row["id"]),
                    },
                }
            )
    write_json(
        DATA / "corbeilles.json.gz",
        {
            "type": "FeatureCollection",
            "features": features,
            "date": data["osm3s"]["timestamp_osm_base"][:10],
        },
    )
    print("Garnier", owners, "corbeilles", len(features))


if __name__ == "__main__":
    import sys

    prepare(Path(sys.argv[1]))
