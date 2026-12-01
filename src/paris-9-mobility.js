import { stopDepartures } from "./cadet-transit.js";
import { Popup } from "maplibre-gl";

const kinds = {
  metro: "Accès métro",
  fontaine: "Fontaine à boire",
  velib: "Station Vélib’",
};

export function addMobility(map, data, loadTimetable) {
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

  const routes = new Map(
    data.routes.features.map((f) => [f.properties.id, f.properties]),
  );
  const stops = new Map(
    data.stops.features.map((f) => [f.properties.id, f.properties]),
  );
  const popup = new Popup({ maxWidth: "260px", className: "mobility-popup" });
  let lastBus, lastEquipment, timetable, visitPanel;
  popup.on("close", () => visitPanel?.abort());
  function show(ids, value, filter) {
    for (const id of ids) {
      map.setFilter(id, filter);
      map.setLayoutProperty(id, "visibility", value ? "visible" : "none");
    }
  }
  function display(bus, equipment) {
    if (lastBus === bus && lastEquipment === equipment) return;
    if (lastBus !== bus) {
      const byRoute = bus && bus !== "tous";
      show(
        ["busCasing", "busLine"],
        bus,
        byRoute ? ["==", ["get", "id"], bus] : null,
      );
      show(["busStop"], bus, byRoute ? ["in", bus, ["get", "lines"]] : null);
    }
    if (lastEquipment !== equipment) {
      show(
        ["facilityDot", "facilityMark"],
        equipment,
        equipment && equipment !== "tous"
          ? ["==", ["get", "kind"], equipment]
          : null,
      );
    }
    lastBus = bus;
    lastEquipment = equipment;
    popup.remove();
  }
  function pick(point) {
    if (!lastBus && !lastEquipment) return false;
    const rect = [
      [point.x - 4, point.y - 4],
      [point.x + 4, point.y + 4],
    ];
    const [hit] = map.queryRenderedFeatures(rect, {
      layers: ["facilityDot", "busStop"],
    });
    let title, description, position, stop;
    if (hit) {
      const p = hit.properties;
      position = hit.geometry.coordinates;
      if (["bus", "metro"].includes(p.kind)) stop = p;
      if (p.kind === "bus") {
        const labels = stops.get(p.id).labels;
        title = p.name;
        description =
          (labels.length > 1 ? "Lignes de bus " : "Bus ") + labels.join(" · ");
      } else {
        title = p.name;
        description = [kinds[p.kind], p.detail].filter(Boolean).join(" · ");
      }
    } else {
      const hits = map.queryRenderedFeatures(point, { layers: ["busLine"] });
      if (!hits.length) return false;
      const lines = [...new Set(hits.map((f) => f.properties.id))].map(
        (id) => routes.get(id).title,
      );
      title = lines.length === 1 ? "Bus " + lines[0] : "Lignes de bus";
      description =
        lines.length === 1
          ? "Tracé publié par Île-de-France Mobilités"
          : lines.join(" · ");
      position = map.unproject(point);
    }
    const box = document.createElement("div"),
      heading = document.createElement("strong"),
      body = document.createElement("p");
    heading.textContent = title;
    body.textContent = description;
    box.append(heading, body);
    popup.remove();
    popup.setLngLat(position).setDOMContent(box).addTo(map);
    if (stop) {
      visitPanel = new AbortController();
      timetable ??= loadTimetable().catch((error) => {
        timetable = undefined;
        throw error;
      });
      stopDepartures(box, stop, lastBus, timetable, visitPanel.signal);
    }
    return true;
  }
  return { display, pick };
}
