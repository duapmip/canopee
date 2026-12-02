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
  let project, data, bus, metro, enabled, timer;
  const empty = { type: "FeatureCollection", features: [] };
  const source = "districtVehicles",
    rail = "metroRoutes";
  map.addSource(rail, { type: "geojson", data: empty });
  map.addSource(source, { type: "geojson", data: empty });
  map.addLayer(
    {
      id: "metroPaths",
      type: "line",
      source: rail,
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 2.4, 18, 4],
        "line-opacity": 0.83,
        "line-dasharray": [2.4, 1.35],
      },
    },
    "busCasing",
  );
  map.addLayer({
    id: "vehicleDots",
    type: "circle",
    source,
    paint: {
      "circle-radius": [
        "interpolate",
        ["linear"],
        ["zoom"],
        13,
        5,
        16,
        8,
        19,
        10,
      ],
      "circle-color": "#192f3e",
      "circle-stroke-width": 2,
      "circle-stroke-color": ["get", "color"],
    },
  });
  map.addLayer({
    id: "vehicleLabels",
    type: "symbol",
    source,
    layout: {
      "text-field": [
        "concat",
        ["case", ["==", ["get", "mode"], "metro"], "M", ""],
        ["get", "label"],
      ],
      "text-font": ["Arial"],
      "text-size": 10,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#ffffff" },
  });
  function paint() {
    if (!document.hidden && project)
      map
        .getSource(source)
        ?.setData(enabled ? project(Date.now(), bus, metro) : empty);
  }
  function display(b, m, on) {
    if (bus === b && metro === m && enabled === on) return;
    bus = b;
    metro = m;
    enabled = on;
    map.setLayoutProperty(
      "metroPaths",
      "visibility",
      metro ? "visible" : "none",
    );
    clearInterval(timer);
    if ((bus || metro) && enabled) timer = setInterval(paint, 4000);
    if (metro || ((bus || metro) && enabled)) {
      data ??= load()
        .then((result) => {
          project = prepareTraffic(result);
          if (!Object.hasOwn(result.dates, parisDay.format(Date.now()))) {
            const label = document.getElementById("vehicle-filter");
            label.disabled = true;
            label.parentElement.firstChild.textContent =
              "Positions indisponibles";
            label.checked = false;
          }
          map.getSource(rail)?.setData(result.metro);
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
