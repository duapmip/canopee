import { registerTransitIcon } from "./paris-9-transit-icons.js";
import { stopDepartures } from "./paris-9-board.js";
import { mountTraffic } from "./paris-9-traffic.js";
import { Popup } from "maplibre-gl";

import { equipmentIcons } from "./paris-9-equipment-icons.js";

const kinds = {
  metro: "Accès métro",
  fontaine: "Fontaine à boire",
  velib: "Station Vélib’",
  corbeille: "Mobilier de propreté",
};

export function addMobility(map, data, loadTimetable, loadTraffic) {
  const byNumber = (a, b) => a.localeCompare(b, "fr", { numeric: true });
  for (const f of data.stops.features) {
    const p = f.properties;
    p.mapLabel = p.name + "\nBus " + [...p.labels].sort(byNumber).join("  ");
  }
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
  layer(
    "busRouteNumbers",
    "busRoutes",
    "symbol",
    {
      "text-color": "#294054",
      "text-halo-color": "#fff",
      "text-halo-width": 1.8,
    },
    {
      "symbol-placement": "line",
      "symbol-spacing": 480,
      "text-field": ["concat", "Bus ", ["get", "name"]],
      "text-font": ["Arial"],
      "text-size": 11,
      "text-max-angle": 28,
      "text-offset": [0, -0.8],
    },
  );
  map.setLayerZoomRange("busRouteNumbers", 15, 24);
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

  registerTransitIcon(map, "bus-pole", "stop");
  layer(
    "busPole",
    "busStops",
    "symbol",
    {},
    {
      "icon-image": "bus-pole",
      "icon-anchor": "bottom",
      "icon-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        14,
        0.55,
        17,
        0.75,
        20,
        0.96,
      ],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  );
  layer("facilityDot", "facilities", "circle", {
    "circle-color": [
      "match",
      ["get", "kind"],
      "metro",
      "#253956",
      "fontaine",
      "#006a98",
      "corbeille",
      "#53665e",
      "#426c21",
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
  equipmentIcons(map);
  layer(
    "facilityMark",
    "facilities",
    "symbol",
    {},
    {
      "icon-image": ["concat", "equip-", ["get", "kind"]],
      "icon-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        13,
        0.33,
        16,
        0.47,
        20,
        0.62,
      ],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  );

  for (const [id, source] of [
    ["busStopNames", "busStops"],
    ["metroStopNames", "facilities"],
  ]) {
    layer(
      id,
      source,
      "symbol",
      {
        "text-color": "#142b3e",
        "text-halo-color": "#fff",
        "text-halo-width": 2,
      },
      {
        "text-field": [
          "step",
          ["zoom"],
          ["get", "name"],
          16,
          ["coalesce", ["get", "mapLabel"], ["get", "name"]],
        ],
        "text-font": ["Arial"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10, 18, 13],
        "text-variable-anchor":
          id === "metroStopNames"
            ? ["top", "right", "left", "bottom"]
            : ["left", "bottom", "right", "top"],
        "text-radial-offset": 1,
        "text-justify": "auto",
        "text-line-height": 1.1,
        "text-padding": 5,
        "text-max-width": 13,
      },
    );
    map.setLayerZoomRange(id, id === "busStopNames" ? 15 : 13, 24);
  }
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
  let platformEntrances;
  function schedule() {
    timetable ??= loadTimetable()
      .then((table) => {
        platformEntrances = new Map();
        const labels = new Map();
        for (const [platform, route] of table.departures) {
          if (table.routes[route]?.mode !== "metro") continue;
          if (!labels.has(platform)) labels.set(platform, new Set());
          labels.get(platform).add(table.routes[route].label);
        }
        for (const f of data.facilities.features) {
          const p = f.properties;
          if (p.kind !== "metro") continue;
          const platforms = table.stationPlatforms[p.id] || [];
          p.labels = [
            ...new Set(platforms.flatMap((k) => [...(labels.get(k) || [])])),
          ].sort(byNumber);
          p.mapLabel =
            p.name + (p.labels.length ? "\nMétro " + p.labels.join("  ") : "");
          for (const k of platforms) {
            if (!platformEntrances.has(k)) platformEntrances.set(k, []);
            platformEntrances.get(k).push(f);
          }
        }
        map.getSource("facilities")?.setData(data.facilities);
        if (activeStop?.kind === "metro")
          map
            .getSource("selectedStop")
            ?.setData(stationMarker.get(String(activeStop.id)));
        return table;
      })
      .catch((error) => {
        timetable = undefined;
        throw error;
      });
    return timetable;
  }
  function distance(a, b) {
    return Math.hypot((a[0] - b[0]) * 73100, (a[1] - b[1]) * 111200);
  }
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
  map.addLayer({
    id: "selectedStopName",
    source: "selectedStop",
    type: "symbol",
    layout: {
      "text-field": ["coalesce", ["get", "mapLabel"], ["get", "name"]],
      "text-font": ["Arial"],
      "text-size": 14,
      "text-anchor": "bottom",
      "text-offset": [0, -1.2],
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": "#163f49",
      "text-halo-color": "white",
      "text-halo-width": 2.5,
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
    if (event.key === "Escape" && (activeStop || popup.isOpen())) close();
  });
  function centerPin(feature, zoom) {
    const mobile = matchMedia("(max-width:740px)").matches;
    const offset = mobile
      ? [0, -Math.min(map.getContainer().clientHeight * 0.21, 165)]
      : [0, 0];
    map.easeTo({
      center: feature.geometry.coordinates,
      zoom,
      offset,
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
      duration: 0,
    });
  }
  map.on("resize", () => {
    if (activeStop)
      centerPin(stationMarker.get(String(activeStop.id)), map.getZoom());
  });
  function openStop(id, locate = false) {
    const feature = stationMarker.get(String(id));
    if (!feature) return false;
    const stop = feature.properties;
    if (locate) {
      centerPin(feature, 17.1);
      document.body.classList.remove("panel-open");
      document
        .getElementById("show-panel")
        .setAttribute("aria-expanded", "false");
    }
    if (!locate && matchMedia("(max-width:740px)").matches)
      centerPin(feature, map.getZoom());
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
    const address = document.createElement("p");
    address.className = "stop-location";
    address.textContent =
      stop.street ||
      (stop.detail || "")
        .replace("Entrée et sortie", "Accès")
        .replace(" · ", ", ");
    content.replaceChildren(
      type,
      title,
      ...(address.textContent ? [address] : []),
    );
    card.scrollTop = 0;
    visitPanel = new AbortController();
    const nearby = [...stationMarker.values()]
      .filter(
        (f) =>
          f !== feature &&
          f.properties.name === stop.name &&
          !(stop.kind === "metro" && f.properties.kind === "metro") &&
          distance(f.geometry.coordinates, feature.geometry.coordinates) < 480,
      )
      .sort(
        (a, b) =>
          distance(a.geometry.coordinates, feature.geometry.coordinates) -
          distance(b.geometry.coordinates, feature.geometry.coordinates),
      );
    stopDepartures(content, stop, schedule(), visitPanel.signal, nearby, (id) =>
      openStop(id, true),
    );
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
        ["busCasing", "busLine", "busRouteNumbers"],
        bus,
        byRoute ? ["==", ["get", "id"], bus] : null,
      );
      show(
        ["busStop", "busPole", "busStopNames"],
        bus,
        byRoute ? ["in", bus, ["get", "lines"]] : null,
      );
    }
    if (lastEquipment !== equipment || lastMetro !== metro) {
      show(["metroStopNames"], metro, ["==", ["get", "kind"], "metro"]);
      if (metro) schedule().catch(() => {});
      const kinds = [
        ...(metro ? ["metro"] : []),
        ...(equipment === "tous"
          ? ["velib", "fontaine", "corbeille"]
          : equipment === "services"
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
    const [vehicle] = map.queryRenderedFeatures(point, {
      layers: ["vehicleSymbols"],
    });
    if (vehicle) {
      close();
      const v = vehicle.properties,
        box = document.createElement("div");
      box.className = "vehicle-card";
      const head = document.createElement("strong"),
        sub = document.createElement("p");
      head.textContent = (v.mode === "metro" ? "Métro " : "Bus ") + v.label;
      sub.textContent = "Vers " + v.direction;
      box.append(head, sub);
      const moment = (label, value) => {
        if (!value) return;
        const line = document.createElement("div"),
          name = document.createElement("small"),
          place = document.createElement("b");
        name.textContent = label;
        place.textContent = value;
        line.append(name, place);
        box.append(line);
        return place;
      };
      if (!v.atStop) moment("Dernier arrêt", v.from);
      moment(v.atStop ? "Arrêt actuel" : "Prochain arrêt", v.to);
      const time = new Intl.DateTimeFormat("fr-FR", {
        timeZone: "Europe/Paris",
        hour: "2-digit",
        minute: "2-digit",
      }).format(v.scheduledArrival);
      const arrival = moment(
        v.atStop ? "Départ prévu" : "Arrivée prévue",
        time,
      );
      const countdown = () => {
        const remaining = Math.ceil((v.scheduledArrival - Date.now()) / 60000);
        arrival.textContent =
          remaining > 0 ? time + " (dans " + remaining + " min)" : time;
      };
      countdown();
      const clock = setInterval(countdown, 5000);
      popup.once("close", () => clearInterval(clock));
      const options = platformEntrances?.get(v.platform);
      const target =
        stationMarker.get(v.platform) ||
        options?.toSorted(
          (a, b) =>
            distance(a.geometry.coordinates, vehicle.geometry.coordinates) -
            distance(b.geometry.coordinates, vehicle.geometry.coordinates),
        )[0];
      if (target) {
        const button = document.createElement("button");
        button.textContent = "Horaires à " + target.properties.name;
        button.onclick = () => openStop(target.properties.id, true);
        box.append(button);
      }
      const note = document.createElement("small");
      note.textContent = "Position estimée selon l’horaire";
      box.append(note);
      popup
        .setLngLat(vehicle.geometry.coordinates)
        .setDOMContent(box)
        .addTo(map);
      return true;
    }
    const nearby = map.queryRenderedFeatures(rect, {
      layers: ["facilityDot", "busStop", "busPole"],
    });
    nearby.sort(
      (a, b) =>
        map.project(a.geometry.coordinates).dist(point) -
        map.project(b.geometry.coordinates).dist(point),
    );
    const [label] = map.queryRenderedFeatures(point, {
      layers: ["busStopNames", "metroStopNames"],
    });
    let title, description, position, stop;
    const hit = nearby[0] || label;
    if (hit) {
      const p = hit.properties;
      position = hit.geometry.coordinates;
      title = p.name.replaceAll(" · ", ", ");
      if (p.kind === "metro" || p.kind === "bus") stop = p;
      else description = [kinds[p.kind], p.detail].filter(Boolean).join(", ");
    } else {
      if (markersOnly) return false;
      const hits = map.queryRenderedFeatures(point, {
        layers: ["busLine", "metroPaths"],
      });
      if (!hits.length) {
        popup.remove();
        return false;
      }
      title = [
        ...new Set(
          hits.map((f) =>
            f.layer.id === "metroPaths"
              ? "Métro " + f.properties.label
              : "Bus " + routes.get(f.properties.id).name,
          ),
        ),
      ].join(", ");
      description = "Tracé Île-de-France Mobilités";
      position = map.unproject(point);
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
    box.append(heading, body);
    if (hit?.properties.kind === "corbeille") {
      const a = document.createElement("a");
      a.href = hit.properties.url;
      a.textContent = "Fiche OpenStreetMap";
      a.rel = "noopener";
      a.target = "_blank";
      box.append(a);
    }
    popup.remove();
    popup.setLngLat(position).setDOMContent(box).addTo(map);
    return true;
  }
  return { display, pick, close, openStop };
}
