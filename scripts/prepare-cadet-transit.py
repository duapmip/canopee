# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3"]
# ///
"""Extract Cadet's platforms, dated timetables and local bus routes from IDFM."""

import csv
import gzip
import io
import json
import math
import re
import sys
import tempfile
import unicodedata
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from urllib.request import urlretrieve
from zipfile import ZipFile

from shapely.geometry import box, mapping, shape

out = Path(__file__).resolve().parents[1] / "public/data"
site = json.loads(gzip.decompress((out / "cadet/site.json.gz").read_bytes()))
mob = json.loads(gzip.decompress((out / "paris-9/mobilites.json.gz").read_bytes()))
region = box(*site["contextBounds"])
url = "https://eu.ftp.opendatasoft.com/stif/GTFS/IDFM-gtfs.zip"
days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def rows(z, table):
    with z.open(table + ".txt") as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig"))


def compact_date(d):
    return date(int(d[:4]), int(d[4:6]), int(d[6:]))


def normalized(name):
    return "".join(
        c
        for c in unicodedata.normalize("NFKD", name).lower()
        if c.isascii() and c.isalnum()
    )


bus_ids = {f["properties"]["id"] for f in mob["stops"]["features"]}
bus_lines = {f["properties"]["id"] for f in mob["routes"]["features"]}
access = [
    f for f in mob["facilities"]["features"] if f["properties"]["kind"] == "metro"
]
metro_names = {normalized(f["properties"]["name"]) for f in access}
station_platforms = defaultdict(list)
with tempfile.TemporaryDirectory() as tmp:
    path = (
        Path(sys.argv[1])
        if len(sys.argv) > 1
        else urlretrieve(url, Path(tmp) / "idfm.zip")[0]
    )
    with ZipFile(path) as z:
        stops = {}
        for r in rows(z, "stops"):
            if r["location_type"] not in ("", "0"):
                continue
            lon, lat = float(r["stop_lon"]), float(r["stop_lat"])
            if not (2.31 < lon < 2.37 and 48.86 < lat < 48.90):
                continue
            name = normalized(r["stop_name"])
            if r["stop_id"] not in bus_ids and name not in metro_names:
                continue
            stops[r["stop_id"]] = r
            if name in metro_names:
                for f in access:
                    x, y = f["geometry"]["coordinates"][:2]
                    if (
                        name == normalized(f["properties"]["name"])
                        and math.hypot((x - lon) * 73100, (y - lat) * 111000) < 550
                    ):
                        station_platforms[f["properties"]["id"]].append(r["stop_id"])
        lines = {
            r["route_id"]: r
            for r in rows(z, "routes")
            if r["route_type"] == "1" or r["route_id"] in bus_lines
        }
        trips = {r["trip_id"]: r for r in rows(z, "trips") if r["route_id"] in lines}
        groups = defaultdict(list)
        with z.open("stop_times.txt") as f:
            header = f.readline().decode().strip().split(",")
            match = re.compile(
                b",(?:" + b"|".join(re.escape(s.encode()) for s in stops) + b"),"
            )
            for line in f:
                if not match.search(line):
                    continue
                r = dict(zip(header, next(csv.reader([line.decode()]))))
                t = trips.get(r["trip_id"])
                if not t or r["stop_id"] not in stops or r["pickup_type"] == "1":
                    continue
                if (
                    lines[t["route_id"]]["route_type"] != "1"
                    and r["stop_id"] not in bus_ids
                ):
                    continue
                h, m, s = map(int, r["departure_time"].split(":"))
                groups[
                    (
                        r["stop_id"],
                        t["route_id"],
                        r["stop_headsign"] or t["trip_headsign"],
                        t["service_id"],
                    )
                ].append(h * 3600 + m * 60 + s)
        used = {k[3] for k in groups}
        dates = defaultdict(set)
        for r in rows(z, "calendar"):
            if r["service_id"] not in used:
                continue
            d = compact_date(r["start_date"])
            while d <= compact_date(r["end_date"]):
                if r[days[d.weekday()]] == "1":
                    dates[d.isoformat()].add(r["service_id"])
                d += timedelta(days=1)
        for r in rows(z, "calendar_dates"):
            if r["service_id"] in used:
                ids = dates[compact_date(r["date"]).isoformat()]
                if r["exception_type"] == "1":
                    ids.add(r["service_id"])
                else:
                    ids.discard(r["service_id"])

used_stops = {k[0] for k in groups}
platforms = {
    k: {
        "xy": [float(s["stop_lon"]), float(s["stop_lat"])],
        "station": s["parent_station"],
    }
    for k, s in stops.items()
    if k in used_stops
}
routes = {
    k: {
        "label": lines[k]["route_short_name"],
        "mode": "metro" if lines[k]["route_type"] == "1" else "bus",
        "color": "#" + (lines[k]["route_color"] or "326b86"),
    }
    for k in sorted({g[1] for g in groups})
}
result = {
    "source": url,
    "platforms": platforms,
    "routes": routes,
    "dates": {d: sorted(ids) for d, ids in dates.items()},
    "departures": [[*k, sorted(set(v))] for k, v in sorted(groups.items())],
}
metro_stops = {k[0] for k in groups if routes[k[1]]["mode"] == "metro"}


def write(path, data):
    path.write_bytes(
        gzip.compress(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
            mtime=0,
        )
    )


write(
    out / "paris-9/horaires.json.gz",
    {
        **result,
        "stationPlatforms": {
            k: sorted(set(v) & metro_stops)
            for k, v in station_platforms.items()
            if set(v) & metro_stops
        },
    },
)
cadet = {
    k
    for k in used_stops
    if stops[k]["stop_name"] == "Cadet" and abs(platforms[k]["xy"][0] - 2.343) < 0.003
}
departures = [
    g
    for g in result["departures"]
    if g[0] in cadet and routes[g[1]]["label"] in {"45", "26", "32", "43", "85", "7"}
]
local_lines = {g[1] for g in departures}
local_routes = {k: v.copy() for k, v in routes.items() if k in local_lines}
for k, r in local_routes.items():
    if r["mode"] == "bus":
        feature = next(
            f for f in mob["routes"]["features"] if f["properties"]["id"] == k
        )
        r["geometry"] = mapping(shape(feature["geometry"]).intersection(region))
if "IDFM:C02244" not in local_routes:
    raise ValueError("Missing bus 45 at Cadet")
services = {g[3] for g in departures}
write(
    out / "cadet/transports.json.gz",
    {
        "source": url,
        "platforms": {k: v for k, v in platforms.items() if k in cadet},
        "routes": local_routes,
        "dates": {
            d: sorted(ids & services) for d, ids in dates.items() if ids & services
        },
        "departures": departures,
    },
)
print(
    len(groups), "timetables", len(dates), "service dates", len(used_stops), "platforms"
)
