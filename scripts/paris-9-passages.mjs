import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

function siriVisits(payload, now) {
  const block = payload?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0];
  if (!block || String(block.Status) === "false") return [];
  return (block.MonitoredStopVisit ?? [])
    .flatMap((visit) => {
      const journey = visit.MonitoredVehicleJourney;
      const call = journey?.MonitoredCall;
      const line = journey?.LineRef?.value?.match(/^STIF:Line::([^:]+):$/)?.[1];
      if (!call || String(journey.Monitored) === "false") return [];
      if ([call.DepartureStatus, call.ArrivalStatus].includes("cancelled"))
        return [];
      const stamp = Date.parse(visit.RecordedAtTime || block.ResponseTimestamp);
      const when = Date.parse(
        call.ExpectedDepartureTime || call.ExpectedArrivalTime,
      );
      if (
        !Number.isFinite(stamp) ||
        stamp < now - 300000 ||
        !Number.isFinite(when) ||
        when < now - 20000
      )
        return [];
      return [
        {
          when,
          route: line && "IDFM:" + line,
          line: journey.LineRef?.value,
          live: true,
          destination:
            journey.DestinationName?.[0]?.value ||
            journey.DirectionName?.[0]?.value ||
            "",
        },
      ];
    })
    .sort((a, b) => a.when - b.when);
}

export function parseVisits(payload, line, now = Date.now()) {
  return siriVisits(payload, now)
    .filter((v) => v.line === line)
    .map(({ when, destination }) => ({ when, destination }));
}

const parisHour = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  hourCycle: "h23",
});
// Navitia expresses departures in the region's civil time, including on DST changeovers.
function navitiaTime(value, now) {
  if (!/^\d{8}T\d{6}$/.test(value ?? "")) return NaN;
  const utc = Date.UTC(
    +value.slice(0, 4),
    +value.slice(4, 6) - 1,
    +value.slice(6, 8),
    +value.slice(9, 11),
    +value.slice(11, 13),
    +value.slice(13, 15),
  );
  return [utc - 7200000, utc - 3600000].find(
    (t) => t >= now - 20000 && parisHour.format(t) === value.slice(9, 11),
  );
}

async function fromPrim(path, key) {
  const response = await fetch(
    "https://prim.iledefrance-mobilites.fr/marketplace/" + path,
    {
      headers: { apiKey: key, Accept: "application/json" },
      signal: AbortSignal.timeout(3500),
    },
  );
  if (!response.ok) throw new Error("IDFM " + response.status);
  return response.json();
}

async function atPlatform(stop, allowed, key) {
  const ref = "STIF:StopPoint:Q:" + stop.slice(5) + ":";
  const siri = await fromPrim(
    "stop-monitoring?" + new URLSearchParams({ MonitoringRef: ref }),
    key,
  ).catch(() => null);
  const visits = siriVisits(siri, Date.now()).filter((v) =>
    allowed.has(v.route),
  );
  const liveLines = new Set(visits.map((v) => v.route));
  if (liveLines.size < allowed.size) {
    const path =
      "v2/navitia/stop_points/" +
      encodeURIComponent("stop_point:" + stop) +
      "/departures?count=40&duration=86400&data_freshness=realtime";
    const next = await fromPrim(path, key).catch(() => null);
    for (const d of next?.departures ?? []) {
      const route = d.route?.line?.id?.replace(/^line:/, "");
      if (!allowed.has(route) || liveLines.has(route)) continue;
      const when = navitiaTime(
        d.stop_date_time?.departure_date_time,
        Date.now(),
      );
      if (Number.isFinite(when))
        visits.push({
          when,
          route,
          live: d.stop_date_time.data_freshness === "realtime",
          destination: d.display_informations?.direction || "",
        });
    }
  }
  return visits.sort((a, b) => a.when - b.when);
}

export function createDeparturesHandler(key) {
  const data = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL("../public/data/paris-9/horaires.json.gz", import.meta.url),
      ),
    ),
  );
  const allowed = new Map();
  for (const [stop, route] of data.departures) {
    if (!allowed.has(stop)) allowed.set(stop, new Set());
    allowed.get(stop).add(route);
  }
  const cache = new Map();
  return async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") {
      res.statusCode = 405;
      return res.end("{}");
    }
    const query = new URL(req.url, "http://localhost").searchParams;
    const stop = query.get("stop"),
      route = query.get("ligne");
    if (!allowed.has(stop) || (route && !allowed.get(stop).has(route))) {
      res.statusCode = 400;
      return res.end("{}");
    }
    if (!key)
      return res.end(JSON.stringify({ status: "unconfigured", visits: [] }));
    let entry = cache.get(stop);
    if (!entry || entry.until <= Date.now()) {
      entry = {
        value: atPlatform(stop, allowed.get(stop), key),
        until: Date.now() + 60000,
      };
      cache.set(stop, entry);
    }
    let visits = await entry.value;
    if (route) visits = visits.filter((v) => v.route === route && v.live);
    const status = visits.some((v) => v.live)
      ? "live"
      : visits.length
        ? "scheduled"
        : "unavailable";
    res.end(JSON.stringify({ status, visits }));
  };
}
