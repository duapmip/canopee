# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2.1,<3"]
# ///
"""Extract dated bus and metro movements along actual GTFS paths inside Paris 9."""

import csv
import gzip
import io
import itertools
import json
import sys
from collections import defaultdict
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
from zipfile import ZipFile

from shapely import line_merge, union_all
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import substring, transform

out = Path(__file__).resolve().parents[1] / "public/data/paris-9"


def read(name):
    return json.loads(gzip.decompress((out / (name + ".json.gz")).read_bytes()))


def project(x, y):
    return ((x - 2.338) * 73100, (y - 48.877) * 111200)


def lonlat(x, y):
    return (round(2.338 + x / 73100, 6), round(48.877 + y / 111200, 6))


def seconds(value):
    h, m, s = map(int, value.split(":"))
    return h * 3600 + m * 60 + s


def lines(geom):
    if geom.geom_type == "LineString" and geom.length > 0.1:
        yield geom
    elif hasattr(geom, "geoms"):
        for member in geom.geoms:
            yield from lines(member)


with ZipFile(sys.argv[1]) as archive:

    def rows(name):
        with archive.open(name + ".txt") as raw:
            yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig"))

    district = transform(project, shape(read("atlas")["boundary"]["geometry"]))
    nearby = district.buffer(2300)
    bus = {f["properties"]["id"] for f in read("mobilites")["routes"]["features"]}
    routes = {
        r["route_id"]: {
            "label": r["route_short_name"],
            "mode": "metro" if r["route_type"] == "1" else "bus",
            "color": "#" + (r["route_color"] or "365368"),
        }
        for r in rows("routes")
        if r["route_id"] in bus or r["route_type"] == "1"
    }
    trips = {
        t["trip_id"]: (
            t["route_id"],
            t["shape_id"],
            t["service_id"],
            t["trip_headsign"],
        )
        for t in rows("trips")
        if t["route_id"] in routes and t["shape_id"]
    }
    wanted = {t[1] for t in trips.values()}
    coordinates = defaultdict(list)
    for r in rows("shapes"):
        if r["shape_id"] in wanted:
            coordinates[r["shape_id"]].append(
                (
                    int(r["shape_pt_sequence"]),
                    project(float(r["shape_pt_lon"]), float(r["shape_pt_lat"])),
                )
            )
    paths = {
        k: LineString([p for _, p in sorted(v)])
        for k, v in coordinates.items()
        if len(v) > 1
    }
    paths = {k: v for k, v in paths.items() if district.intersects(v)}
    trips = {k: t for k, t in trips.items() if t[1] in paths}
    stops = {}
    for r in rows("stops"):
        p = Point(project(float(r["stop_lon"]), float(r["stop_lat"])))
        if nearby.covers(p):
            stops[r["stop_id"]] = (p, r["stop_name"])

    # The rail infrastructure layer excludes straight jumps and depot paths in GTFS shapes.
    url = "https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/traces-du-reseau-ferre-idf/exports/json?"
    bounds = "in_bbox(geo_shape,48.84,2.29,48.91,2.39)"
    with urlopen(
        url
        + urlencode(
            {"select": "idrefligc,geo_shape", "where": "metro=1 and " + bounds}
        ),
        timeout=45,
    ) as response:
        rail = defaultdict(list)
        for record in json.load(response):
            rail["IDFM:" + record["idrefligc"]].append(
                transform(project, shape(record["geo_shape"]["geometry"]))
            )
    networks = {k: union_all(v) for k, v in rail.items()}
    service_corridors = {k: v.buffer(65) for k, v in networks.items()}
    for f in read("mobilites")["routes"]["features"]:
        service_corridors[f["properties"]["id"]] = transform(
            project, shape(f["geometry"])
        ).buffer(45)
    # Index the path once per pair of platforms. Only publish the portion inside the boundary.
    segments, segment_ids, segment_stops = [], {}, []

    corridors = {k: district.intersection(c) for k, c in service_corridors.items()}

    def segment_id(coords, first, last):
        key = (coords, first, last)
        if key not in segment_ids:
            segment_ids[key] = len(segments)
            segments.append(coords)
            segment_stops.append([first, last])
        return segment_ids[key]

    @lru_cache(None)
    def platform_segment(route, path_id, stop):
        if route not in corridors:
            return None
        path, point = paths[path_id], stops[stop][0]
        on_track = path.interpolate(path.project(point))
        if point.distance(on_track) > 110 or not corridors[route].covers(on_track):
            return None
        xy = lonlat(*on_track.coords[0])
        return segment_id((xy, xy), stop, stop)

    @lru_cache(None)
    def span(route, path_id, first, last):
        path = paths[path_id]
        a, b = stops[first][0], stops[last][0]
        if max(path.distance(a), path.distance(b)) > 110:
            return []
        start, end = path.project(a), path.project(b)
        if abs(end - start) < 4:
            return []
        link = substring(path, start, end)
        if link.length > max(160, a.distance(b) * 2.2):
            return []
        result = []
        if route not in corridors:
            return []
        for part in lines(link.intersection(corridors[route])):
            xy = list(part.simplify(0.65).coords)
            t0, t1 = [
                link.project(Point(pt), normalized=True) for pt in (xy[0], xy[-1])
            ]
            if t0 > t1:
                xy.reverse()
                t0, t1 = t1, t0
            coords = tuple(lonlat(*pt) for pt in xy)
            result.append((segment_id(coords, first, last), t0, t1))
        return result

    events = defaultdict(set)
    trip_stops = defaultdict(list)
    with archive.open("stop_times.txt") as raw:
        header = raw.readline().decode().strip().split(",")
        stop_col = header.index("stop_id")
        nearby_ids = {k.encode() for k in stops}
        for line in raw:
            fields = line.split(b",", stop_col + 1)
            if fields[stop_col] not in nearby_ids:
                continue
            r = dict(zip(header, next(csv.reader([line.decode()]))))
            if r["trip_id"] in trips and r["stop_id"] in stops:
                trip_stops[r["trip_id"]].append(
                    (
                        int(r["stop_sequence"]),
                        r["stop_id"],
                        seconds(r["arrival_time"]),
                        seconds(r["departure_time"]),
                    )
                )
    for tid, calls in trip_stops.items():
        route, path, service, direction = trips[tid]
        calls.sort()
        for _, stop, arrive, depart in calls:
            if 0 < depart - arrive <= 1800:
                segment = platform_segment(route, path, stop)
                if segment is not None:
                    events[route, service, segment, direction, depart - arrive].add(
                        arrive
                    )
        for (seq, stop, _, depart), (next_seq, dest, arrive, _) in itertools.pairwise(
            calls
        ):
            if next_seq != seq + 1 or arrive <= depart or arrive - depart > 1800:
                continue
            for segment, t0, t1 in span(route, path, stop, dest):
                begin = depart + round(t0 * (arrive - depart))
                end = depart + round(t1 * (arrive - depart))
                if end > begin:
                    events[route, service, segment, direction, end - begin].add(begin)

    used = {key[1] for key in events}
    dates = defaultdict(set)
    weekdays = [
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
    ]
    for r in rows("calendar"):
        if r["service_id"] not in used:
            continue
        d = date.fromisoformat(r["start_date"])
        while d <= date.fromisoformat(r["end_date"]):
            if r[weekdays[d.weekday()]] == "1":
                dates[d.isoformat()].add(r["service_id"])
            d += timedelta(days=1)
    for r in rows("calendar_dates"):
        if r["service_id"] in used:
            values = dates[date.fromisoformat(r["date"]).isoformat()]
            (values.add if r["exception_type"] == "1" else values.discard)(
                r["service_id"]
            )

    metro = []
    for rid, route in routes.items():
        if route["mode"] != "metro":
            continue
        parts = (
            list(lines(networks[rid].intersection(district))) if rid in networks else []
        )
        if parts:
            geom = line_merge(union_all(parts)).simplify(0.8)
            metro.append(
                {
                    "type": "Feature",
                    "properties": dict(id=rid, **route),
                    "geometry": mapping(transform(lonlat, geom)),
                }
            )

output = {
    "segments": segments,
    "segmentStops": segment_stops,
    "stopNames": {k: stops[k][1] for pair in segment_stops for k in pair},
    "routes": routes,
    "dates": {k: sorted(v) for k, v in dates.items()},
    "events": [[*key, sorted(times)] for key, times in sorted(events.items())],
    "metro": {"type": "FeatureCollection", "features": metro},
}
(out / "circulation.json.gz").write_bytes(
    gzip.compress(
        json.dumps(output, separators=(",", ":"), ensure_ascii=False).encode(), mtime=0
    )
)
print(len(segments), "segments", len(events), "groupes", len(metro), "lignes de métro")
