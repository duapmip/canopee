from urllib.request import urlopen, Request
from urllib.parse import urlencode
import concurrent.futures
import json
import gzip
import time

w, s, e, n = 2.3225, 48.8674, 2.353, 48.8868


def get(u):
    for attempt in range(3):
        try:
            with urlopen(
                Request(
                    u,
                    headers={
                        "Accept-Encoding": "gzip",
                        "User-Agent": "Canopee-local/1.0",
                    },
                ),
                timeout=30,
            ) as f:
                d = f.read()
                return json.loads(
                    gzip.decompress(d)
                    if f.headers.get("Content-Encoding") == "gzip"
                    else d
                )
        except OSError:
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def apur(out):
    base = "https://carto2.apur.org/apur/rest/services/OPENDATA/EMPRISE_BATIE_PARIS/MapServer/0/query?"
    query = dict(
        geometryType="esriGeometryEnvelope",
        geometry=f"{w},{s},{e},{n}",
        inSR=4326,
        spatialRel="esriSpatialRelIntersects",
        where="1=1",
    )
    ids = get(base + urlencode(dict(query, f="json", returnIdsOnly=True)))["objectIds"]
    print("Apur", len(ids), flush=True)

    def chunk(i):
        q = dict(
            objectIds=",".join(map(str, ids[i : i + 400])),
            outFields="objectid,c_perconst,c_toiture_mat,c_forme_toit,h_med,b_ee,b_er,b_dalle",
            outSR=2154,
            f="geojson",
            returnGeometry="true",
        )
        return get(base + urlencode(q))["features"]

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        records = [
            f for layer in pool.map(chunk, range(0, len(ids), 400)) for f in layer
        ]
    (out / "apur.json").write_text(json.dumps(records, separators=(",", ":")))
    print("apur done", len(records), flush=True)


def camera(out):
    def cell(i):
        x = i % 8
        y = i // 8
        b = [
            w + (e - w) * x / 8,
            s + (n - s) * y / 7,
            w + (e - w) * (x + 1) / 8,
            s + (n - s) * (y + 1) / 7,
        ]
        url = "https://api.panoramax.xyz/api/search?" + urlencode(
            {"bbox": ",".join(map(str, b)), "limit": 500}
        )
        found = []
        while url:
            r = get(url)
            for f in r["features"]:
                p = f["properties"]
                cam = p.get("pers:interior_orientation", {})
                fov = cam.get("field_of_view") or 0
                if (
                    p.get("license") not in ("CC-BY-SA-4.0", "etalab-2.0")
                    or fov < 60
                    or p.get("view:azimuth") is None
                    or "sd" not in f["assets"]
                ):
                    continue
                via = next((x["href"] for x in f["links"] if x["rel"] == "via"), "")
                found.append(
                    [
                        f["id"],
                        *f["geometry"]["coordinates"][:2],
                        p["view:azimuth"],
                        fov,
                        p.get("pers:pitch") or 0,
                        p.get("pers:roll") or 0,
                        p.get("pers:yaw") or 0,
                        p.get("geovisio:producer"),
                        f["collection"],
                        p["datetime"][:10],
                        p["license"],
                        via,
                        f["assets"]["sd"]["href"],
                    ]
                )
            url = next(
                (x["href"] for x in r.get("links", []) if x["rel"] == "next"), None
            )
        return found

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        records = {r[0]: r for layer in pool.map(cell, range(56)) for r in layer}
    (out / "cameras.json").write_text(json.dumps(list(records.values())))
    print("cameras", len(records), flush=True)


def lidar(out):
    query = dict(
        service="WFS",
        request="GetFeature",
        version="2.0.0",
        typeNames="IGNF_LIDAR-HD_METADONNEE:metadata",
        bbox=f"{w},{s},{e},{n},urn:ogc:def:crs:OGC:1.3:CRS84",
        outputFormat="application/json",
    )
    features = get("https://data.geopf.fr/wfs?" + urlencode(query))["features"]

    def tile(f):
        p = f["properties"]
        path = out / (p["coordonnees_nw"] + ".tif")
        if path.exists():
            return
        with urlopen(p["url_mnh"], timeout=90) as response:
            blob = response.read()
        if blob[:2] not in (b"II", b"MM"):
            raise ValueError("Invalid IGN altitude tile")
        path.write_bytes(blob)

    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        list(pool.map(tile, features))
    (out / "lidar.json").write_text(json.dumps(features))


def collect(out):
    out.mkdir(parents=True, exist_ok=True)
    for name, fn in [("apur", apur), ("cameras", camera), ("lidar", lidar)]:
        if not (out / (name + ".json")).exists():
            fn(out)
