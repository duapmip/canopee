import { courtyardSurfaces, courtyardRecord } from "./paris-9-courtyards.js";
import * as ml from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { mountExposure } from "./paris-9-exposure.js";
import { addMobility } from "./paris-9-mobility.js";
import { streetSurfaces, roadLayers } from "./paris-9-streets.js";
import { projectedTreeShadows, summerSun } from "./paris-9-trees.js";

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
export const readLayer = (file) => readGzipJson(directory + file);
export async function readGzipJson(url) {
  const response = await fetch(url);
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

export async function startMap(
  atlas,
  buildings,
  canopy,
  models,
  mobilityData,
  metroStations,
  onPick,
  onCamera,
) {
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
    historicCover: canopy.cover,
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
    {
      ...fill("historicCover", "historicCover", "#a164b5", 0.37),
      layout: { visibility: "none" },
    },
    fill("treeShade", "treeShade", "#548c85", 0.75),
    fill("buildingShade", "buildingShade", "#819db8", 0.83),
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
    maxPitch: 70,
    maxBounds: [
      [w - 0.018, s - 0.012],
      [e + 0.018, n + 0.012],
    ],
    dragRotate: true,
    touchPitch: true,
    locale: {
      "NavigationControl.ResetBearing":
        "Glisser pour tourner et incliner, cliquer pour le nord",
      "NavigationControl.ZoomIn": "Zoomer",
      "NavigationControl.ZoomOut": "Dézoomer",
    },
    pitchWithRotate: true,
    canvasContextAttributes: { antialias: true },
  });
  map.touchZoomRotate.enableRotation();
  map.addControl(
    new ml.NavigationControl({ showCompass: true, visualizePitch: true }),
    "top-right",
  );
  map.addControl(
    new ml.ScaleControl({ maxWidth: 85, unit: "metric" }),
    "bottom-left",
  );
  let revision = 0,
    photosAdded = false,
    photoActive = false,
    reliefActive = false;
  let relief,
    loadingRelief,
    wantedHour,
    activeSun = summerSun(16),
    shadowsEnabled = true;
  const hourlyBuildings = new Map();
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
  streetSurfaces(map, directory, readLayer, () => photoActive).catch((error) =>
    console.warn("Voirie", error),
  );
  let updateCourtyards;
  courtyardSurfaces(map, directory, readLayer, atlas.photos, () => ({
    photo: photoActive,
    relief: reliefActive,
  }))
    .then((update) => {
      updateCourtyards = update;
      update();
    })
    .catch((error) => console.warn("Sols des cours", error));
  let equipment = "",
    trial = null;
  const exposure = mountExposure(
    map,
    directory,
    () => {
      mobility?.close();
      facadePopup.remove();
      facadeMenu.value = "";
      aimCamera(false, 0);
    },
    (next, save) => {
      trial = next;
      relief?.setTrial(next);
      if (save) onCamera(map.getPitch() > 2, true);
    },
  );
  const mobility =
    mobilityData &&
    addMobility(
      map,
      mobilityData,
      metroStations,
      () => readLayer("horaires.json.gz"),
      () => readLayer("circulation.json.gz"),
    );
  const visibility = (id, show) =>
    map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
  const treeVisible = () =>
    visibility(
      "trees",
      !reliefActive && document.getElementById("show-trees").checked,
    );
  document.getElementById("show-trees").addEventListener("change", treeVisible);
  document
    .getElementById("show-cover")
    .addEventListener("change", (e) =>
      visibility("historicCover", e.target.checked),
    );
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
      pitch: map.getPitch(),
      bearing: map.getBearing(),
      maxDuration: 400,
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : duration,
    });
  };
  function locate(feature, kind, duration) {
    mobility?.close();
    if (facadeMenu.value) facadeMenu.value = "";
    map.stop();
    sourceData("selected", feature && kind !== "trees" ? feature : empty());
    sourceData("selectedTree", kind === "trees" ? feature : empty());
    fit(
      feature ? boundsOf(feature) : atlas.bounds,
      kind === "trees" ? 18.8 : kind === "quarters" ? 16 : 19,
      duration,
    );
  }
  const facadeMenu = document.getElementById("facade-example");
  const facadeToggle = document.getElementById("show-facades");
  facadeToggle.onchange = () => relief?.setPhotos(facadeToggle.checked);
  let survey, facadeRecord;
  const facadeSurvey = Promise.all([
    readLayer("maquette/panels.json.gz").catch(() =>
      readLayer("facades.json.gz"),
    ),
    readLayer("maquette/monuments.json.gz").catch(() => null),
    readLayer("maquette/streetviews.json.gz").catch(() => null),
    readLayer("maquette/fronts.json.gz").catch(() => null),
  ])
    .then(([data, ...surveys]) => {
      for (const extra of surveys.filter(Boolean)) {
        const offset = data.textures.length;
        data.faces.push(
          ...extra.faces.map((f) => ({ ...f, page: f.page + offset })),
        );
        data.textures.push(
          ...extra.textures.map((name) =>
            data.assetRoot ? name : "maquette/" + name,
          ),
        );
        Object.assign(data.sources, extra.sources);
        if (extra.grounds) data.grounds = extra.grounds;
        if (extra.examples) data.examples.unshift(...extra.examples);
      }
      for (const [id, name, east, north] of [
        ["223427", "Platanes · avenue Trudaine", 26.5, 11.8],
        ["212055", "Micocouliers · place Pigalle", 28.4, 6],
        ["206903", "Marronniers · place Gustave-Toudouze", 26.5, -11.8],
      ]) {
        const m = models.find((t) => t.id === id);
        if (!m) continue;
        const aimZ = m.h * 0.48,
          lift = 21;
        const offset = (f) => [
          m.lon + (east * f) / 73200,
          m.lat + (north * f) / 111200,
        ];
        data.examples.push({
          name,
          center: [m.lon, m.lat],
          camera: offset(1),
          eyeHeight: aimZ + lift,
          groundTarget: offset(-aimZ / lift),
          setback: 0,
        });
      }
      data.examples.push({
        name: "Façades, rue de Dunkerque",
        camera: [2.34846306, 48.88131883],
        eyeHeight: 34,
        groundTarget: [2.34882856, 48.88155786],
        setback: 0.12,
      });
      data.examples.push({
        name: "Toits · rue de Provence",
        camera: [2.34227, 48.87399],
        eyeHeight: 51,
        groundTarget: [2.34164, 48.87434],
        setback: 0.25,
      });
      for (const [id, name] of [
        ["109", "Square Montholon"],
        ["111", "Square d’Anvers"],
      ]) {
        const park = atlas.parks.find((f) => f.properties.id === id);
        if (!park) continue;
        const [w, s, e, n] = boundsOf(park);
        const center = [(w + e) / 2, (s + n) / 2];
        data.examples.push({
          name,
          center,
          camera: [center[0] + 0.00026, center[1] - 0.00071],
          eyeHeight: 88,
          groundTarget: center,
          setback: 0,
        });
      }
      for (const [name, center] of [
        [
          "Cour plantée, rue Catherine-de-La-Rochefoucauld",
          [2.3347068, 48.8774014],
        ],
        ["Cours pavées, square Édouard-VII", [2.3285544, 48.8704145]],
      ])
        data.examples.push({
          name,
          center,
          camera: [center[0] + 0.00018, center[1] - 0.00032],
          eyeHeight: 94,
          groundTarget: center,
          setback: 0.12,
        });
      const streetPhotos = data.faces.filter(
        (face) => face.kind === "street-photo",
      );
      if (streetPhotos.length)
        document.getElementById("street-coverage").textContent =
          new Intl.NumberFormat("fr-FR").format(
            new Set(streetPhotos.map((f) => f.wall)).size,
          ) +
          " pans de murs sur " +
          new Set(streetPhotos.map((f) => f.building)).size +
          " volumes bâtis";
      const framed = streetPhotos.filter((f) => f.openings?.length);
      document.getElementById("facade-openings").textContent =
        "Sur " +
        framed.length +
        " de ces pans, " +
        framed.reduce((total, f) => total + f.openings.length, 0) +
        " encadrements probables ont été repérés sur la photo et mis en relief.";
      survey = data;
      for (const view of data.examples)
        facadeMenu.add(new Option(view.name.replace(" · ", ", "), view.name));
      facadeMenu.disabled = false;
      document.getElementById("facade-credit").textContent =
        "Les vues de rue proviennent de Panoramax.";
      return data;
    })
    .catch(() => {
      document.getElementById("facade-credit").textContent =
        "Photos de façade indisponibles.";
      return null;
    });
  async function showFacade(name) {
    const data = await facadeSurvey;
    const v = data?.examples.find((v) => v.name === name);
    if (!v) return;
    mobility?.close();
    document.body.classList.remove("panel-open");
    document.getElementById("legend").open = false;
    facadeMenu.value = name;
    facadeToggle.checked = true;
    relief?.setPhotos(true);
    const frame = map.calculateCameraOptionsFromTo(
      v.camera,
      v.eyeHeight,
      v.groundTarget,
      0,
    );
    map.jumpTo({ ...frame, zoom: frame.zoom - v.setback });
    onCamera(true, true);
  }
  facadeMenu.onchange = () => {
    if (!facadeMenu.value) return;
    showFacade(facadeMenu.value);
  };
  const facadePopup = new ml.Popup({ maxWidth: "245px" });
  function syncCamera() {
    const raised = map.getPitch() > 2;
    facadeToggle.disabled = !raised || !survey;
    if (!raised) facadeMenu.value = "";
    if (raised === reliefActive) return;
    reliefActive = raised;
    updateCourtyards?.();
    treeVisible();
    syncShadowLayers();
    onCamera(raised, false);
    if (raised && !relief && !loadingRelief) {
      loadingRelief = Promise.all([
        import("./paris-9-relief.js"),
        import("./street-facades.js"),
        facadeSurvey,
        import("./paris-9-buildings.js"),
        import("./cadet-models.js"),
        import("./paris-9-furniture.js"),
        import("./paris-9-forest.js"),
        import("./paris-9-architecture.js").then(async (module) => ({
          garnier: await module
            .loadGarnier(directory + "maquette/")
            .catch((error) => {
              console.warn(error);
              return null;
            }),
          caps: module.ridgeCaps,
        })),
        Promise.all([
          readLayer("maquette/ridge-lines.json.gz").catch(() => []),
          readLayer("maquette/roof-courses.json.gz").catch(() => ({
            groups: {},
            eaves: [],
          })),
        ]),
        Promise.all([
          import("./paris-9-gardens.js"),
          readLayer("maquette/park-ground.json.gz"),
        ])
          .then(
            ([mod, parks]) =>
              (repaint) =>
                mod.gardenMeshes(parks, directory + "maquette/", repaint),
          )
          .catch((error) => {
            console.warn("Sols des jardins", error);
            return undefined;
          }),
        Promise.all([
          Promise.all([
            readLayer("maquette/walls.json.gz"),
            readLayer("maquette/frontages.json.gz").catch(() => ({})),
          ]).then(([walls, frontages]) => ({ ...walls, frontages })),
          fetch(directory + "maquette/roofs.json").then((response) => {
            if (!response.ok)
              throw new Error("Index des toitures indisponible");
            return response.json();
          }),
        ]).catch((error) => {
          console.warn(error);
          return null;
        }),
      ])
        .then(
          ([
            { createRelief },
            facade,
            pilot,
            architecture,
            streetModels,
            furniture,
            vegetation,
            monuments,
            [ridges, courses],
            gardens,
            district,
          ]) => {
            facadeRecord = facade.facadeRecord;
            facadeToggle.disabled = !(district || pilot) || !reliefActive;
            if (district) {
              const walls = district[0];
              survey = {
                ...pilot,
                sources: { ...pilot?.sources, ...walls.sources },
              };
              const authors = [
                ...new Set(Object.values(survey.sources).map((s) => s.author)),
              ].sort();
              document.getElementById("facade-credit").textContent =
                "Vues de rue et photographies des monuments © " +
                authors.join(", ") +
                ".";
            }
            const omitted = new Set(monuments.garnier?.meta.owners);
            const recovered = district?.[1].recovered ?? {};
            const volumes = {
              ...buildings,
              features: buildings.features.map((f, i) =>
                omitted.has(i)
                  ? { ...f, properties: { ...f.properties, h: 0 } }
                  : recovered[i]
                    ? { ...f, properties: { ...f.properties, h: recovered[i] } }
                    : f,
              ),
            };
            relief = createRelief(
              map,
              volumes,
              models,
              activeSun,
              shadowsEnabled,
              [w - 0.004, s - 0.003, e + 0.004, n + 0.003],
              {
                planIsFlat: true,
                gardens,
                aerial: photoActive,
                furniture: (xy) =>
                  furniture.streetFurniture(
                    mobilityData?.facilities.features ?? [],
                    xy,
                  ),
                equipment,
                trial,
                trialModel: furniture.trialModel,
                monument: monuments.garnier?.meshes,
                ridges:
                  ridges.length || courses.eaves.length
                    ? () => monuments.caps(ridges, courses.eaves)
                    : undefined,
                forest: (models, xy, repaint) =>
                  vegetation.districtForest(models, xy, map, repaint),
                kerbs: (xy) =>
                  streetModels.kerbMesh(
                    { features: [...atlas.sidewalk, ...atlas.median] },
                    xy,
                  ),
                photos: (_building, xy, repaint) => {
                  const panels = pilot
                    ? facade.facadeMeshes(
                        xy,
                        {
                          ...pilot,
                          faces: pilot.faces.filter(
                            (f) => !omitted.has(f.building),
                          ),
                          grounds: pilot.grounds?.filter(
                            (g) => !omitted.size || g.surface !== "marche",
                          ),
                        },
                        directory + (pilot.assetRoot ?? ""),
                        map,
                      )
                    : [];
                  if (!district) return panels;
                  const [walls, roofs] = district;
                  const path = directory + "maquette/";
                  return [
                    ...architecture.districtWalls(walls, path, map, omitted),
                    ...architecture.districtRoofs(
                      xy,
                      roofs,
                      path,
                      map,
                      repaint,
                      volumes,
                      omitted,
                      courses,
                    ),
                    ...panels,
                  ];
                },
                showPhotos: facadeToggle.checked,
              },
            );
            map.addLayer(relief, "quarterNames");
            syncShadowLayers();
            map.moveLayer("streetNames", relief.id);
            for (const id of [
              "busCasing",
              "busLine",
              "busStop",
              "facilityDot",
              "facilityMark",
              "busBadges",
              "velibAvailability",
              "metroStationName",
              "metroStationMark",
              "metroEntrance",
              "vehicleSymbols",
              "stopRing",
              "selectedStopName",
            ]) {
              if (map.getLayer(id)) map.moveLayer(id);
            }
          },
        )
        .catch((error) => {
          console.error(error);
          relief = undefined;
          aimCamera(false, 0);
          status.textContent = "Le rendu 3D est indisponible.";
        })
        .finally(() => {
          loadingRelief = undefined;
        });
    }
  }
  map.on("pitch", syncCamera);
  map.on("pitchend", () => onCamera(map.getPitch() > 2, true));
  let lastPitch = 55;
  function aimCamera(raised, duration = 420) {
    const pitch = map.getPitch();
    if (!raised && pitch > 2) lastPitch = pitch;
    map.easeTo({
      pitch: raised ? lastPitch : 0,
      bearing: map.getBearing(),
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : duration,
    });
  }
  function setPhoto(photo) {
    if (photo === photoActive) return;
    photoActive = photo;
    updateCourtyards?.();
    relief?.setAerial(photo);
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
      ...roadLayers.filter((id) => map.getLayer(id)),
    ])
      visibility(k, !photo);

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
  }
  function syncShadowLayers() {
    const plan = shadowsEnabled && !(reliefActive && relief);
    visibility("buildingShade", plan);
    visibility("treeShade", plan);
  }
  async function setShadows(hour, enabled) {
    if (wantedHour === hour && shadowsEnabled === enabled) return;
    const version = ++revision;
    wantedHour = hour;
    shadowsEnabled = enabled;
    const sun = summerSun(hour);
    if (!enabled) {
      visibility("buildingShade", false);
      visibility("treeShade", false);
      activeSun = sun;
      relief?.setSun(sun, false);
      status.textContent = "";
      return;
    }
    status.textContent = "Mise à jour des ombres…";
    try {
      if (!hourlyBuildings.has(hour)) {
        const loading = readLayer("shadow-" + hour + ".json.gz").catch(
          (error) => {
            hourlyBuildings.delete(hour);
            throw error;
          },
        );
        hourlyBuildings.set(hour, loading);
      }
      const shadow = await hourlyBuildings.get(hour);
      if (version !== revision) return;
      const surfaces = projectedTreeShadows(models, sun);
      await Promise.all([
        sourceData("buildingShade", shadow),
        sourceData("treeShade", surfaces),
      ]);
      if (version !== revision) return;
      activeSun = sun;
      relief?.setSun(sun, true);
      syncShadowLayers();
      status.textContent = "";
    } catch (error) {
      if (version !== revision) return;
      console.error(error);
      wantedHour = undefined;
      visibility("buildingShade", false);
      visibility("treeShade", false);
      activeSun = sun;
      relief?.setSun(sun, false);
      status.textContent = "L’ombre de cette heure est indisponible.";
    }
  }
  function hitAt(point) {
    if (mobility?.pick(point, true)) {
      facadePopup.remove();
      return null;
    }
    mobility?.close();
    if (reliefActive && relief) {
      const hit = relief.pick(point);
      if (hit?.monument) {
        const box = document.createElement("div"),
          title = document.createElement("strong"),
          link = document.createElement("a");
        title.textContent = "Palais Garnier";
        link.textContent = "Modèle 3D Open Landmarks";
        link.href = hit.monument.source;
        link.target = "_blank";
        link.rel = "noopener";
        box.append(title, document.createElement("br"), link);
        const photo = survey?.sources?.garnier;
        if (photo) {
          const a = document.createElement("a");
          a.href = photo.url;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent =
            "Photographie de " + photo.author + " (" + photo.license + ")";
          box.append(document.createElement("br"), a);
        }
        facadePopup
          .setLngLat(map.unproject(point))
          .setDOMContent(box)
          .addTo(map);
        return null;
      }
      if (hit?.roof) {
        const { height, measured, planar, recovered, covering } = hit.roof;
        const box = document.createElement("div"),
          title = document.createElement("strong"),
          text = document.createElement("p");
        title.textContent =
          "Toit · environ " + Math.round(height) + " m au-dessus du sol";
        text.textContent =
          (planar
            ? "Pans de toiture ajustés aux hauteurs LiDAR IGN de mars 2023."
            : measured
              ? "Relief issu du relevé LiDAR IGN de mars 2023."
              : "Toit plat estimé à partir de la hauteur du bâtiment.") +
          (recovered
            ? " Hauteur du mur estimée par croisement avec l’Apur."
            : "") +
          (covering ? " Revêtement selon l’Apur · " + covering + "." : "") +
          " Photo aérienne IGN 2024.";
        box.append(title, text);
        facadePopup
          .setLngLat(map.unproject(point))
          .setDOMContent(box)
          .addTo(map);
        return null;
      }
      if (hit?.facade) {
        facadePopup
          .setLngLat(map.unproject(point))
          .setDOMContent(facadeRecord(hit.facade, survey))
          .addTo(map);
        return null;
      }
      if (hit?.id) return ["trees", hit.id];
      if (hit?.building) return null;
    }
    if (mobility?.pick(point)) return null;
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
    const court =
      map.getLayer("courtyardPlan") &&
      map.queryRenderedFeatures(point, { layers: ["courtyardPlan"] })[0];
    if (court) {
      facadePopup
        .setLngLat(map.unproject(point))
        .setDOMContent(courtyardRecord(court.properties))
        .addTo(map);
      return null;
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
    if (exposure.click(event)) return;
    const pick = hitAt(event.point);
    if (pick) onPick(...pick);
  });
  new ResizeObserver(() => map.resize()).observe(map.getContainer());
  locate(null, null, 0);
  status.textContent = "";
  return {
    locate,
    showFacade,
    aimCamera,
    setShadows,
    setPhoto,
    setExposure: exposure.set,
    restoreTrial: exposure.restore,
    getTrial: () => trial,
    setMobility(bus, kind, metro, moving) {
      equipment = kind;
      relief?.setEquipment(kind);
      mobility?.display(bus, kind, metro, moving);
    },
    openStop: mobility?.openStop,
  };
}
