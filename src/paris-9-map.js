import * as ml from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { radiusOf, treeVolumes } from "./paris-9-trees.js";
import { sunPosition } from "./sun.js";

ml.setWorkerUrl(worker);
const directory = "./data/paris-9/";
const collection = (features) => ({ type: "FeatureCollection", features });
const empty = () => collection([]);
const pointLayer = (id, source, paint) => ({
  id,
  source,
  type: "circle",
  paint,
});
const fill = (id, source, color, opacity = 1) => ({
  id,
  source,
  type: "fill",
  paint: { "fill-color": color, "fill-opacity": opacity },
});
const zoomValue = (...stops) => ["interpolate", ["linear"], ["zoom"], ...stops];
const line = (id, source, color, width, dash) => ({
  id,
  source,
  type: "line",
  paint: {
    "line-color": color,
    "line-width": width,
    ...(dash ? { "line-dasharray": dash } : {}),
  },
});
const labels = (id, source, minzoom, maxzoom, size, color) => ({
  id,
  source,
  type: "symbol",
  minzoom,
  maxzoom,
  layout: {
    "text-field": ["get", "name"],
    "text-size": size,
    "text-font": ["Arial"],
    "text-padding": 5,
    "text-max-width": 11,
    "text-letter-spacing": 0.02,
  },
  paint: {
    "text-color": color,
    "text-halo-color": "#fcfcf7",
    "text-halo-width": 1.8,
  },
});
export async function readLayer(file) {
  const response = await fetch(directory + file);
  if (!response.ok) throw new Error("Données locales indisponibles");
  if (response.headers.get("content-encoding")?.includes("gzip"))
    return response.json();
  return new Response(
    response.body.pipeThrough(new DecompressionStream("gzip")),
  ).json();
}

export function boundsOf(feature) {
  const coords = feature.geometry.coordinates;
  if (feature.geometry.type === "Point") return [...coords, ...coords];
  const points = coords.flat(feature.geometry.type === "Polygon" ? 1 : 2);
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }
  return bounds;
}

function treeShadows(trees, hour) {
  const { altitude, azimuth } = sunPosition(
    new Date(Date.UTC(2026, 5, 25, hour - 2)),
    48.877,
    2.338,
  );
  const sx = -Math.sin(azimuth),
    sy = -Math.cos(azimuth);
  return collection(
    trees
      .filter((f) => f.properties.h > 0)
      .map((f) => {
        const [lon, lat] = f.geometry.coordinates,
          h = f.properties.h;
        const r = radiusOf(h);
        const offset = (h - r) / Math.tan(altitude),
          major = r / Math.sin(altitude);
        const metersLon = 111320 * Math.cos((lat * Math.PI) / 180);
        const ring = Array.from({ length: 24 }, (_, i) => {
          const t = (i * Math.PI) / 12,
            along = offset + major * Math.cos(t),
            across = r * Math.sin(t);
          return [
            lon + (sx * along - sy * across) / metersLon,
            lat + (sy * along + sx * across) / 110540,
          ];
        });
        ring.push(ring[0]);
        return {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [ring] },
        };
      }),
  );
}

export async function startMap(atlas, buildings, onPick) {
  const [w, s, e, n] = atlas.bounds;
  const outer = [
    [w - 0.2, s - 0.2],
    [e + 0.2, s - 0.2],
    [e + 0.2, n + 0.2],
    [w - 0.2, n + 0.2],
    [w - 0.2, s - 0.2],
  ];
  const mask = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [outer, atlas.boundary.geometry.coordinates[0]],
    },
  };
  const sets = {
    ...Object.fromEntries(
      [
        "quarters",
        "streets",
        "parks",
        "median",
        "sidewalk",
        "trees",
        "paths",
      ].map((k) => [k, collection(atlas[k])]),
    ),
    boundary: atlas.boundary,
    mask,
    buildings,
    selected: empty(),
    selectedTree: empty(),
    buildingShade: empty(),
    treeShade: empty(),
  };
  const sources = Object.fromEntries(
    Object.entries(sets).map(([k, data]) => [
      k,
      {
        type: "geojson",
        data,
        tolerance: k === "trees" ? 0 : 0.2,
        maxzoom: 20,
      },
    ]),
  );
  const layers = [
    {
      id: "paper",
      type: "background",
      paint: { "background-color": "#f6f5ee" },
    },
    fill("streets", "streets", "#fffdf7"),
    fill("sidewalk", "sidewalk", "#d5e0e1"),
    fill("median", "median", "#edc284"),
    fill("parks", "parks", "#b5dcb6"),
    line(
      "paths",
      "paths",
      "#88785b",
      zoomValue(14, 0.8, 17, 1.8, 20, 3),
      [2, 1.7],
    ),
    fill("buildingShade", "buildingShade", "#8caccb"),
    fill("treeShade", "treeShade", "#3e9076", 0.65),
    fill("buildings", "buildings", "#deddd5"),
    line(
      "buildingEdges",
      "buildings",
      "#c9cbc5",
      zoomValue(13, 0.25, 17, 0.75, 20, 1),
    ),
    fill("mask", "mask", "#f5f5ee", 0.71),
    line("quarterEdges", "quarters", "#658696", 1, [3, 4]),
    line("outline", "boundary", "#476c7a", 1.7),
    fill("selectedArea", "selected", "#428dba", 0.13),
    line("selectedEdges", "selected", "#145f8d", 2.5),
    pointLayer("trees", "trees", {
      "circle-radius": zoomValue(12, 1.3, 15, 2.6, 17, 4.4, 20, 6),
      "circle-color": "#267b59",
      "circle-stroke-width": zoomValue(13, 0.15, 18, 1.2),
      "circle-stroke-color": "#e7f4df",
    }),
    labels("quarterNames", "quarters", 11, 16.3, 14, "#335765"),
    labels("streetNames", "streets", 16.3, 24, 12, "#4f5c64"),
    labels("parkNames", "parks", 15.6, 24, 12, "#21533b"),
    pointLayer("selectedTree", "selectedTree", {
      "circle-radius": 9,
      "circle-color": "#0774a0",
      "circle-opacity": 0.28,
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#064966",
    }),
  ];
  const map = new ml.Map({
    container: "map",
    style: { version: 8, sources, layers },
    attributionControl: false,
    center: [(w + e) / 2, (s + n) / 2],
    zoom: 14.5,
    minZoom: 13,
    maxZoom: 21,
    maxPitch: 65,
    maxBounds: [
      [w - 0.018, s - 0.012],
      [e + 0.018, n + 0.012],
    ],
    dragRotate: false,
    pitchWithRotate: true,
    canvasContextAttributes: { antialias: true },
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(
    new ml.ScaleControl({ maxWidth: 85, unit: "metric" }),
    "bottom-left",
  );
  let revision = 0,
    photosAdded = false,
    reliefAdded = false,
    reliefActive = false;
  const status = document.getElementById("map-status");
  await new Promise((resolve, reject) => {
    const fail = (event) =>
      reject(event.error ?? new Error("Ouverture de la carte impossible"));
    map.once("error", fail);
    map.once("load", () => {
      map.off("error", fail);
      resolve();
    });
  });
  const visibility = (id, show) =>
    map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
  const treeVisible = () =>
    visibility("trees", document.getElementById("show-trees").checked);
  document.getElementById("show-trees").addEventListener("change", treeVisible);
  const sourceData = (id, data) => map.getSource(id).setData(data);
  const fit = (bounds, maxZoom, duration = 350) => {
    const mobilePanel =
      matchMedia("(max-width:740px)").matches &&
      document.body.classList.contains("panel-open");
    const height = map.getContainer().clientHeight;
    const padding = {
      top: 65,
      right: 24,
      left: 24,
      bottom: mobilePanel
        ? Math.min(height * 0.52, height - 130)
        : Math.min(83, height * 0.2),
    };
    map.fitBounds(bounds, {
      padding,
      maxZoom,
      pitch: reliefActive ? 48 : 0,
      bearing: reliefActive ? -15 : 0,
      maxDuration: 400,
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : duration,
    });
  };
  function locate(feature, kind, duration) {
    map.stop();
    sourceData("selected", feature && kind !== "trees" ? feature : empty());
    sourceData("selectedTree", kind === "trees" ? feature : empty());
    fit(
      feature ? boundsOf(feature) : atlas.bounds,
      kind === "trees" ? 18.8 : kind === "quarters" ? 16 : 19,
      duration,
    );
  }
  async function setMode(mode, hour) {
    const version = ++revision;
    const photo = mode === "photo",
      shade = mode === "ombre",
      relief = mode === "relief";
    if (relief && !reliefAdded) {
      map.addSource("crowns", {
        type: "geojson",
        data: treeVolumes(atlas.trees),
        tolerance: 0,
        maxzoom: 20,
      });
      map.addLayer(
        {
          id: "volumes",
          type: "fill-extrusion",
          source: "buildings",
          filter: [">", ["get", "h"], 0],
          paint: {
            "fill-extrusion-color": "#dfdcd2",
            "fill-extrusion-height": ["get", "h"],
          },
        },
        "quarterNames",
      );
      map.addLayer(
        {
          id: "crowns",
          type: "fill-extrusion",
          source: "crowns",
          paint: {
            "fill-extrusion-color": [
              "match",
              ["get", "part"],
              "tronc",
              "#866a49",
              "#589771",
            ],
            "fill-extrusion-height": ["get", "top"],
            "fill-extrusion-base": ["get", "base"],
          },
        },
        "quarterNames",
      );
      reliefAdded = true;
    }
    if (reliefAdded) {
      visibility("volumes", relief);
      visibility("crowns", relief);
    }
    if (reliefActive !== relief) {
      reliefActive = relief;
      if (relief) {
        map.dragRotate.enable();
        map.touchZoomRotate.enableRotation();
      } else {
        map.dragRotate.disable();
        map.touchZoomRotate.disableRotation();
      }
      map.easeTo({
        pitch: relief ? 48 : 0,
        bearing: relief ? -15 : 0,
        duration: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? 0
          : 300,
      });
    }
    if (photo && !photosAdded) {
      for (const [i, img] of atlas.photos.entries()) {
        const id = "photo" + i;
        map.addSource(id, {
          type: "image",
          url: directory + img.file,
          coordinates: img.coordinates,
        });
        map.addLayer(
          {
            id,
            type: "raster",
            source: id,
            paint: { "raster-fade-duration": 0 },
          },
          "streets",
        );
      }
      photosAdded = true;
    }
    if (photosAdded)
      atlas.photos.forEach((_, i) => visibility("photo" + i, photo));
    for (const k of [
      "streets",
      "sidewalk",
      "median",
      "parks",
      "paths",
      "buildings",
      "buildingEdges",
    ])
      visibility(k, !photo);
    visibility("buildingShade", false);
    visibility("treeShade", false);
    map.setPaintProperty("mask", "fill-opacity", photo ? 0.34 : 0.71);
    map.setPaintProperty(
      "trees",
      "circle-color",
      photo ? "#faffed" : "#267b59",
    );
    map.setPaintProperty(
      "trees",
      "circle-stroke-color",
      photo ? "#135e43" : "#e7f4df",
    );
    treeVisible();
    status.textContent = "";
    if (!shade) return;
    status.textContent = "Calcul de la vue d’ombre…";
    try {
      const shadow = await readLayer("shadow-" + hour + ".json.gz");
      if (version !== revision) return;
      sourceData("buildingShade", shadow);
      sourceData("treeShade", treeShadows(atlas.trees, hour));
      visibility("buildingShade", true);
      visibility("treeShade", true);
      status.textContent = "";
    } catch {
      if (version === revision)
        status.textContent = "L’ombre de cette heure est indisponible.";
    }
  }
  function hitAt(point) {
    if (reliefActive) {
      const tree = map.queryRenderedFeatures(point, {
        layers: ["crowns", "volumes"],
      })[0];
      if (tree?.layer.id === "crowns") return ["trees", tree.properties.id];
    }
    const hit = map.queryRenderedFeatures(
      [
        [point.x - 4, point.y - 4],
        [point.x + 4, point.y + 4],
      ],
      { layers: ["trees"] },
    );
    if (hit.length) {
      hit.sort(
        (a, b) =>
          map.project(a.geometry.coordinates).dist(point) -
          map.project(b.geometry.coordinates).dist(point),
      );
      return ["trees", hit[0].properties.id];
    }
    const candidates = map.queryRenderedFeatures(point, {
      layers: ["parks-hit", "streets-hit", "quarters-hit"],
    });
    const place = candidates[0];
    return place && [place.source, place.properties.id];
  }
  // Transparent fills preserve geographic picking on the photograph as well as on the plan.
  for (const k of ["quarters", "streets", "parks"]) {
    const id = k + "-hit";
    map.addLayer(fill(id, k, "#ffffff", 0), "selectedArea");
  }
  map.on("click", (event) => {
    const pick = hitAt(event.point);
    if (pick) onPick(...pick);
  });
  new ResizeObserver(() => map.resize()).observe(map.getContainer());
  locate(null, null, 0);
  status.textContent = "";
  return { locate, setMode };
}
