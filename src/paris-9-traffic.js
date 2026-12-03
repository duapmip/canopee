import { registerTransitIcon } from "./paris-9-transit-icons.js";
import { parisDay, serviceEpoch } from "./cadet-transit.js";

function firstAfter(times, second) {
  let lo = 0,
    hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= second) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function prepareTraffic(data) {
  const paths = data.segments.map((coords) => {
    const length = [0];
    for (let i = 1; i < coords.length; i++)
      length.push(
        length[i - 1] +
          Math.hypot(
            (coords[i][0] - coords[i - 1][0]) * 73100,
            (coords[i][1] - coords[i - 1][1]) * 111200,
          ),
      );
    return { coords, length };
  });
  const calendar = new Map(
    Object.entries(data.dates).map(([k, ids]) => [k, new Set(ids)]),
  );
  return (now, bus, metro) => {
    const features = [];
    for (const delta of [-1, 0]) {
      const date = parisDay.format(now + delta * 86400000);
      const active = calendar.get(date);
      if (!active?.size) continue;
      const seconds = (now - serviceEpoch(date)) / 1000;
      for (const [
        route,
        service,
        segment,
        direction,
        duration,
        starts,
      ] of data.events) {
        const { mode, label, color } = data.routes[route];
        if (
          !active.has(service) ||
          (mode === "metro" ? !metro : bus !== "tous" && bus !== route)
        )
          continue;
        const end = firstAfter(starts, seconds);
        for (let i = end - 1; i >= 0 && starts[i] + duration > seconds; i--) {
          const { coords, length } = paths[segment];
          const travelled = (length.at(-1) * (seconds - starts[i])) / duration;
          const j = Math.min(coords.length - 1, firstAfter(length, travelled));
          const t =
            (travelled - length[j - 1]) / (length[j] - length[j - 1] || 1);
          const xy = coords[j].map(
            (v, k) => coords[j - 1][k] + (v - coords[j - 1][k]) * t,
          );
          const [from, to] = data.segmentStops?.[segment] ?? [];
          features.push({
            type: "Feature",
            properties: {
              mode,
              label,
              color,
              route,
              direction,
              from: data.stopNames?.[from],
              to: data.stopNames?.[to],
              platform: to,
              scheduledArrival: now + (starts[i] + duration - seconds) * 1000,
              atStop: Boolean(from && from === to),
            },
            geometry: { type: "Point", coordinates: xy },
          });
        }
      }
    }
    return { type: "FeatureCollection", features };
  };
}

export function mountTraffic(map, load) {
  let project, data, bus, enabled, timer;
  const empty = { type: "FeatureCollection", features: [] };
  const source = "districtVehicles";
  map.addSource(source, { type: "geojson", data: empty });
  map.addLayer({
    id: "vehicleSymbols",
    type: "symbol",
    source,
    layout: {
      "icon-image": ["concat", "vehicle-", ["get", "route"]],
      "icon-anchor": "bottom",
      "icon-offset": [0, -4],
      "icon-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        13,
        0.55,
        16,
        0.72,
        19,
        0.92,
      ],
      "icon-padding": 0,
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
  function paint() {
    if (!document.hidden && project)
      map
        .getSource(source)
        ?.setData(enabled && bus ? project(Date.now(), bus, false) : empty);
  }
  function display(b, on) {
    if (bus === b && enabled === on) return;
    bus = b;
    enabled = on;
    clearInterval(timer);
    if (bus && enabled) {
      timer = setInterval(paint, 4000);
      data ??= load()
        .then((result) => {
          for (const [id, route] of Object.entries(result.routes))
            if (route.mode === "bus")
              registerTransitIcon(
                map,
                "vehicle-" + id,
                route.mode,
                route.label,
                route.color,
              );
          project = prepareTraffic(result);
          if (!Object.hasOwn(result.dates, parisDay.format(Date.now()))) {
            const label = document.getElementById("vehicle-filter");
            label.disabled = true;
            label.parentElement.firstChild.textContent =
              "Positions indisponibles";
            label.checked = false;
          }
          paint();
        })
        .catch(() => {
          data = undefined;
          const status = document.getElementById("map-status");
          if (status) status.textContent = "Circulation indisponible";
        });
    }
    paint();
  }
  document.addEventListener("visibilitychange", paint);
  map.once("remove", () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", paint);
  });
  return { display };
}
