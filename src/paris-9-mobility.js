import { stopDepartures } from "./paris-9-board.js";
import { mountTraffic } from "./paris-9-traffic.js";
import { Popup } from "maplibre-gl";

const kinds = {
  metro: "Accès métro",
  fontaine: "Fontaine à boire",
  velib: "Station Vélib’",
};

export function addMobility(map, data, loadTimetable, loadTraffic) {
  for (const [source, collection] of Object.entries({
    busRoutes: data.routes,
    busStops: data.stops,
    facilities: data.facilities,
  }))
    map.addSource(source, {
      type: "geojson",
      data: collection,
      maxzoom: 20,
      tolerance: 0.1,
    });

  function layer(id, source, type, paint, layout = {}) {
    map.addLayer(
      { id, source, type, paint, layout: { ...layout, visibility: "none" } },
      "trees",
    );
  }
  layer(
    "busCasing",
    "busRoutes",
    "line",
    {
      "line-color": "#263b4d",
      "line-width": ["interpolate", ["linear"], ["zoom"], 13, 3.8, 18, 6.8],
    },
    { "line-cap": "round", "line-join": "round" },
  );
  layer(
    "busLine",
    "busRoutes",
    "line",
    {
      "line-color": ["get", "color"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 13, 2.1, 18, 4.7],
    },
    { "line-cap": "round", "line-join": "round" },
  );
  layer("busStop", "busStops", "circle", {
    "circle-color": "#ffffff",
    "circle-stroke-color": "#263b4d",
    "circle-stroke-width": 1.8,
    "circle-radius": [
      "interpolate",
      ["linear"],
      ["zoom"],
      13,
      2.3,
      17,
      4.7,
      20,
      6,
    ],
  });

  layer("facilityDot", "facilities", "circle", {
    "circle-color": [
      "match",
      ["get", "kind"],
      "metro",
      "#253956",
      "fontaine",
      "#006a98",
      "#6b3b76",
    ],
    "circle-radius": [
      "interpolate",
      ["linear"],
      ["zoom"],
      13,
      6,
      16,
      9,
      20,
      11,
    ],
    "circle-stroke-color": "#fff",
    "circle-stroke-width": 1.5,
  });
  layer(
    "facilityMark",
    "facilities",
    "symbol",
    { "text-color": "#fff" },
    {
      "text-field": [
        "match",
        ["get", "kind"],
        "metro",
        "M",
        "fontaine",
        "E",
        "V",
      ],
      "text-font": ["Arial"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 13, 8, 16, 11, 20, 13],
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
  );

  const traffic = mountTraffic(map, loadTraffic);
  const routes = new Map(
    data.routes.features.map((f) => [f.properties.id, f.properties]),
  );

  const popup = new Popup({
    className: "mobility-popup",
    closeOnClick: false,
    maxWidth: "310px",
  });
  let lastBus, lastEquipment, lastMetro, timetable, visitPanel;
  const card = document.getElementById("station-card"),
    content = document.getElementById("station-content");
  let activeStop;
  const stationMarker = new Map(
    [
      ...data.stops.features,
      ...data.facilities.features.filter((f) => f.properties.kind === "metro"),
    ].map((f) => [String(f.properties.id), f]),
  );
  const pin = { type: "FeatureCollection", features: [] };
  map.addSource("selectedStop", { type: "geojson", data: pin });
  map.addLayer({
    id: "stopRing",
    source: "selectedStop",
    type: "circle",
    paint: {
      "circle-radius": 12,
      "circle-color": "transparent",
      "circle-stroke-width": 3,
      "circle-stroke-color": "#125944",
    },
  });
  function close() {
    popup.remove();
    if (!activeStop) return;
    activeStop = undefined;
    visitPanel?.abort();
    card.hidden = true;
    content.replaceChildren();
    map.getSource("selectedStop")?.setData(pin);
    const url = new URL(location.href);
    url.searchParams.delete("arret");
    if (url.href !== location.href) history.replaceState({}, "", url);
  }
  card.querySelector("button").onclick = close;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && activeStop) close();
  });
  function openStop(id, locate = false) {
    const feature = stationMarker.get(String(id));
    if (!feature) return false;
    const stop = feature.properties;
    if (locate) {
      map.jumpTo({ center: feature.geometry.coordinates, zoom: 17.1 });
      document.body.classList.remove("panel-open");
      document
        .getElementById("show-panel")
        .setAttribute("aria-expanded", "false");
    }
    close();
    activeStop = stop;
    map.getSource("selectedStop").setData(feature);
    const type = document.createElement("p"),
      title = document.createElement("h2");
    type.className = "stop-kind";
    type.textContent =
      stop.kind === "metro" ? "Station de métro" : "Arrêt de bus";
    title.textContent = stop.name;
    card.hidden = false;
    content.replaceChildren(type, title);
    card.scrollTop = 0;
    visitPanel = new AbortController();
    timetable ??= loadTimetable().catch((error) => {
      timetable = undefined;
      throw error;
    });
    stopDepartures(content, stop, timetable, visitPanel.signal);
    const url = new URL(location.href);
    url.searchParams.set("arret", stop.id);
    url.searchParams.delete("facades");
    history.replaceState({}, "", url);
    return true;
  }
  function show(ids, value, filter) {
    for (const id of ids) {
      map.setFilter(id, filter);
      map.setLayoutProperty(id, "visibility", value ? "visible" : "none");
    }
  }
  function display(bus, equipment, metro, moving) {
    traffic.display(bus, metro, moving);
    if (lastBus === bus && lastEquipment === equipment && lastMetro === metro)
      return;
    if (lastBus !== bus) {
      const byRoute = bus && bus !== "tous";
      show(
        ["busCasing", "busLine"],
        bus,
        byRoute ? ["==", ["get", "id"], bus] : null,
      );
      show(["busStop"], bus, byRoute ? ["in", bus, ["get", "lines"]] : null);
    }
    if (lastEquipment !== equipment || lastMetro !== metro) {
      const kinds = [
        ...(metro ? ["metro"] : []),
        ...(equipment === "tous"
          ? ["velib", "fontaine"]
          : equipment
            ? [equipment]
            : []),
      ];
      show(["facilityDot", "facilityMark"], kinds.length, [
        "in",
        ["get", "kind"],
        ["literal", kinds],
      ]);
    }
    lastMetro = metro;
    lastBus = bus;
    lastEquipment = equipment;
    close();
  }
  function pick(point, markersOnly = false) {
    if (!lastBus && !lastEquipment && !lastMetro) return false;
    const rect = [
      [point.x - 7, point.y - 7],
      [point.x + 7, point.y + 7],
    ];
    const nearby = map.queryRenderedFeatures(rect, {
      layers: ["facilityDot", "busStop"],
    });
    nearby.sort(
      (a, b) =>
        map.project(a.geometry.coordinates).dist(point) -
        map.project(b.geometry.coordinates).dist(point),
    );
    let title, description, position, stop;
    const hit = nearby[0];
    if (hit) {
      const p = hit.properties;
      position = hit.geometry.coordinates;
      title = p.name.replaceAll(" · ", ", ");
      if (p.kind === "metro" || p.kind === "bus") {
        stop = p;
        description = p.kind === "metro" ? "Métro" : "Arrêt de bus";
      } else description = [kinds[p.kind], p.detail].filter(Boolean).join(", ");
    } else {
      const [vehicle] = map.queryRenderedFeatures(point, {
        layers: ["vehicleDots"],
      });
      if (vehicle) {
        const { mode, label, direction } = vehicle.properties;
        title = (mode === "metro" ? "Métro " : "Bus ") + label;
        description = "Vers " + direction + " (position estimée)";
        position = vehicle.geometry.coordinates;
      } else {
        if (markersOnly) return false;
        const hits = map.queryRenderedFeatures(point, {
          layers: ["busLine", "metroPaths"],
        });
        if (!hits.length) {
          popup.remove();
          return false;
        }
        const lines = [
          ...new Set(
            hits.map((f) =>
              f.layer.id === "metroPaths"
                ? "Métro " + f.properties.label
                : "Bus " + routes.get(f.properties.id).title,
            ),
          ),
        ];
        title = lines.join(", ");
        description = "Tracé Île-de-France Mobilités";
        position = map.unproject(point);
      }
    }
    if (stop) return openStop(stop.id);
    close();
    const box = document.createElement("div"),
      heading = document.createElement("strong"),
      body = document.createElement("p");
    heading.className = "stop-name";
    body.className = "stop-kind";
    heading.textContent = title;
    body.textContent = description;
    box.append(body, heading);
    popup.remove();
    popup.setLngLat(position).setDOMContent(box).addTo(map);
    return true;
  }
  return { display, pick, close, openStop };
}
