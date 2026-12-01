import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";


export function parseVisits(payload, line, now = Date.now()) {
  const block = payload?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0];
  if (!block || block.Status === false) return [];
  return (block.MonitoredStopVisit ?? [])
    .flatMap((visit) => {
      const journey = visit.MonitoredVehicleJourney;
      const call = journey?.MonitoredCall;
      if (
        !call ||
        journey.LineRef?.value !== line ||
        journey.Monitored === false
      )
        return [];
      if ([call.DepartureStatus, call.ArrivalStatus].includes("cancelled"))
        return [];
      const stamp = Date.parse(visit.RecordedAtTime || block.ResponseTimestamp);
      const when = Date.parse(
        call.ExpectedDepartureTime || call.ExpectedArrivalTime,
      );
      if (
        !Number.isFinite(stamp) ||
        stamp < now - 5 * 60000 ||
        !Number.isFinite(when) ||
        when < now - 20000
      )
        return [];
      return [
        {
          when,
          destination:
            journey.DestinationName?.[0]?.value ||
            journey.DirectionName?.[0]?.value ||
            "",
        },
      ];
    })
    .sort((a, b) => a.when - b.when);
}

export function createDeparturesHandler(key) {
  const data = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL("../public/data/paris-9/horaires.json.gz", import.meta.url),
      ),
    ),
  );
  const allowed = new Set(
    data.departures.map(([stop, route]) => stop + "/" + route),
  );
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
    if (!allowed.has(stop + "/" + route)) {
      res.statusCode = 400;
      return res.end("{}");
    }
    if (!key)
      return res.end(JSON.stringify({ status: "unconfigured", visits: [] }));
    const id = stop + "/" + route,
      last = cache.get(id);
    if (last && last.until > Date.now())
      return res.end(JSON.stringify(await last.value));
    const line = "STIF:Line::" + route.slice(5) + ":";
    const params = new URLSearchParams({
      MonitoringRef: "STIF:StopPoint:Q:" + stop.slice(5) + ":",
      LineRef: line,
    });
    const result = (async () => {
      try {
        const r = await fetch(
          "https://prim.iledefrance-mobilites.fr/marketplace/stop-monitoring?" +
            params,
          {
            headers: { apiKey: key, Accept: "application/json" },
            signal: AbortSignal.timeout(6000),
          },
        );
        if (!r.ok) return { status: "unavailable", visits: [] };
        const visits = parseVisits(await r.json(), line);
        return { status: visits.length ? "live" : "unavailable", visits };
      } catch {
        return { status: "unavailable", visits: [] };
      }
    })();
    cache.set(id, { value: result, until: Date.now() + 60000 });
    res.end(JSON.stringify(await result));
  };
}
