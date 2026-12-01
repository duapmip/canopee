import "@fontsource/source-sans-3/latin-400.css";
import "@fontsource/source-sans-3/latin-600.css";
import "@fontsource/source-sans-3/latin-700.css";
import * as ml from "maplibre-gl";
import { readGzipJson, readLayer } from "./paris-9-map.js";
import { detailedTrees, kerbMesh, roofPhoto } from "./cadet-models.js";
import { mountDepartures } from "./cadet-transit.js";
import { facadeMeshes, facadeRecord, facadeCredit } from "./street-facades.js";
import { treeModel } from "./paris-9-trees.js";
import { createRelief } from "./paris-9-relief.js";
import { sunPosition } from "./sun.js";
import "./cadet.css";

const $ = (id) => document.getElementById(id);
const labels = {
  trottoir: "Trottoir",
  metro: "M · Cadet",
  bus: "Bus 45",
  velib: "Vélib’",
};
const notes = {
  juillet: {
    caption:
      "Le bord du trottoir devant le kiosque est éclairé. Les poteaux projettent des ombres aux contours nets.",
    alt: "Le kiosque au soleil, des ombres nettes sur le trottoir et le carrefour Cadet.",
    mark: [0.375, 0.613],
  },
  decembre: {
    caption:
      "Le sol est humide et l’éclairage est diffus. La photo ne permet pas de trancher entre soleil direct et ombre portée à ce point.",
    alt: "Le même kiosque devant le passage piéton, par lumière diffuse sur une chaussée humide.",
    mark: [0.465, 0.573],
  },
};
const paris = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "numeric",
  month: "long",
  year: "numeric",
});
function localMinutes(time) {
  const values = paris.formatToParts(time);
  return (
    Number(values.find((p) => p.type === "hour").value) * 60 +
    Number(values.find((p) => p.type === "minute").value)
  );
}
const fmt = (m) => Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0");
const featureCollection = (features) => ({
  type: "FeatureCollection",
  features,
});

async function init() {
  const [site, guide, survey, transit, facades] = await Promise.all([
    readGzipJson("./data/cadet/site.json.gz"),
    readLayer("essences.json.gz"),
    readGzipJson("./data/cadet/releves.json.gz"),
    readGzipJson("./data/cadet/transports.json.gz"),
    readGzipJson("./data/cadet/facades.json.gz"),
  ]);
  $("facade-credit").textContent = facadeCredit(facades);
  const localIds = new Set(site.treeIds);
  const all = site.trees
    .map((f) => {
      const model = treeModel(f, site.crowns),
        p = f.properties;
      if (!model) return null;
      const latin = [p.genus, p.species, p.cultivar].filter(Boolean).join(" ");
      return {
        ...model,
        genus: p.genus,
        local: localIds.has(model.id),
        survey: survey.crowns[model.id],
        deciduous:
          guide[latin]?.foliage?.toLowerCase() === "caduc" ||
          ["Fraxinus", "Tilia"].includes(p.genus),
      };
    })
    .filter(Boolean);
  const treeById = new Map(
    site.trees.map((f) => [f.properties.id, f.properties]),
  );
  $("crown-coverage").textContent =
    Object.keys(survey.crowns).length +
    " des " +
    localIds.size +
    " arbres inventoriés dans le secteur ont une couronne reconstituée par LiDAR. Les autres utilisent un profil estimé par genre. Hauteur et circonférence viennent de l’inventaire municipal.";
  $("coverage").textContent =
    "Le secteur mesure 220 × 160 m. Il comprend " +
    site.volumeCount +
    " volumes municipaux avec une hauteur estimée par LiDAR, dont " +
    site.overhangs +
    " surplombs, et " +
    localIds.size +
    " arbres inventoriés. Une marge de 300 m permet aux bâtiments voisins de projeter leur ombre dans la vue.";
  let obs = site.observations[0],
    model = "fine",
    place = "trottoir",
    minute = localMinutes(new Date(obs.utc)),
    relief,
    map,
    loaded = false;
  const markers = new Map();
  function instant() {
    const t = new Date(obs.utc),
      d = minute - localMinutes(t);
    if (d === 0) return t;
    t.setUTCSeconds(0, 0);
    return new Date(t.getTime() + d * 60000);
  }
  function sun() {
    const [lon, lat] = site.places.trottoir;
    return sunPosition(instant(), lat, lon);
  }
  function modelAndLight() {
    if (!loaded) return;
    if (relief) map.removeLayer(relief.id);
    const trees =
      obs.key === "decembre"
        ? all.map((t) => ({ ...t, bare: t.deciduous }))
        : all;
    relief = createRelief(
      map,
      site[model],
      trees,
      sun(),
      true,
      site.contextBounds,
      {
        trees: detailedTrees,
        kerbs: (xy) => kerbMesh(site.layers.sidewalk, xy),
        photos:
          model === "fine"
            ? (mesh, xy, repaint) => [
                ...roofPhoto(mesh, xy, site.contextBounds, repaint),
                ...facadeMeshes(xy, facades, "./data/cadet/", map),
              ]
            : null,
        showPhotos: $("show-photos").checked,
      },
    );
    map.addLayer(relief, "tree-spots");
  }
  function annotate() {
    $("minute").value = minute;
    $("hour").value = fmt(minute);
    $("minute").setAttribute(
      "aria-valuetext",
      fmt(minute) + ", heure de Paris",
    );
    const reference = minute === localMinutes(new Date(obs.utc));
    $("sync").disabled = reference;
    if (!relief) return;
    const state = relief.sunlightAt(site.places[place]);
    const simulation = {
      nuit: "Soleil sous l’horizon",
      soleil: "Soleil direct",
      bâti: "Ombre du bâti",
      arbre: "Ombre d’un arbre",
    }[state];
    $("result").textContent = simulation + " · " + fmt(minute);
  }
  function setPhoto(key) {
    obs = site.observations.find((o) => o.key === key) ?? site.observations[0];
    minute = localMinutes(new Date(obs.utc));
    const note = notes[obs.key];
    $("scene-photo").src = $("open-image").href = "./data/cadet/" + obs.file;
    $("scene-photo").alt = note.alt;
    $("photo-source").href = obs.source;
    $("photo-pin").style.left = note.mark[0] * 100 + "%";
    $("photo-pin").style.top = note.mark[1] * 100 + "%";
    $("reading").textContent = note.caption;
    $("clock-date").textContent = day.format(new Date(obs.utc));
    $("minute").min = obs.key === "juillet" ? 420 : 540;
    $("minute").max = obs.key === "juillet" ? 1260 : 960;
    for (const b of document.querySelectorAll("[data-photo]"))
      b.setAttribute("aria-pressed", b.dataset.photo === obs.key);
    modelAndLight();
    annotate();
  }
  function selectPlace(key, move = true) {
    place = key;
    $("place").value = key;
    for (const [id, marker] of markers)
      marker.getElement().setAttribute("aria-pressed", id === place);
    if (move && map) map.easeTo({ center: site.places[place], duration: 250 });
    annotate();
  }
  setPhoto(obs.key);
  function showExample() {
    if (obs.key !== "juillet") setPhoto("juillet");
    minute = 11 * 60 + 30;
    relief?.setSun(sun(), true);
    selectPlace("trottoir");
  }
  if (new URLSearchParams(location.search).get("exemple") === "11h30")
    showExample();
  $("example").onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    showExample();
  };
  let frame;
  $("minute").oninput = () => {
    minute = Number($("minute").value);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      relief?.setSun(sun(), true);
      annotate();
    });
  };
  $("sync").onclick = () => {
    minute = localMinutes(new Date(obs.utc));
    relief?.setSun(sun(), true);
    annotate();
  };
  for (const b of document.querySelectorAll("[data-photo]"))
    b.onclick = () => setPhoto(b.dataset.photo);
  for (const b of document.querySelectorAll("[data-model]"))
    b.onclick = () => {
      if (b.dataset.model === model) return;
      model = b.dataset.model;
      $("show-photos").disabled = model !== "fine";
      for (const btn of document.querySelectorAll("[data-model]"))
        btn.setAttribute("aria-pressed", btn === b);
      modelAndLight();
      annotate();
    };
  $("place").onchange = () => selectPlace($("place").value);
  const bounds = site.bounds;
  const sources = Object.fromEntries(
    Object.entries({
      ...site.layers,
      crossings: survey.crossings,
      route: {
        type: "Feature",
        properties: {},
        geometry: transit.routes["IDFM:C02244"].geometry,
      },
      trees: featureCollection(
        site.trees.filter((f) => localIds.has(f.properties.id)),
      ),
    }).map(([id, data]) => [
      id,
      { type: "geojson", data, maxzoom: 21, tolerance: 0.12 },
    ]),
  );
  const fills = Object.entries({
    streets: "#858783",
    sidewalk: "#d4cfc1",
    median: "#c5bca7",
    parks: "#a7bd96",
    entrance: "#518996",
    crossings: "#f7f4df",
  }).map(([id, col]) => ({
    id,
    source: id,
    type: "fill",
    paint: { "fill-color": col },
  }));
  const style = {
    version: 8,
    sources,
    layers: [
      {
        id: "paper",
        type: "background",
        paint: { "background-color": "#ebece4" },
      },
      ...fills,
      {
        id: "access-edge",
        source: "entrance",
        type: "line",
        paint: { "line-color": "#244955", "line-width": 2 },
      },
      {
        id: "furniture",
        source: "stopFurniture",
        type: "line",
        paint: { "line-color": "#873643", "line-width": 2.2 },
      },
      ...[
        ["route-casing", "#fffaf0", 9],
        ["route", transit.routes["IDFM:C02244"].color, 5],
      ].map(([id, color, width]) => ({
        id,
        source: "route",
        type: "line",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color, "line-width": width },
      })),
      {
        id: "tree-spots",
        source: "trees",
        type: "circle",
        layout: { visibility: "none" },
        paint: {
          "circle-radius": 3,
          "circle-color": "#297354",
          "circle-stroke-width": 1,
          "circle-stroke-color": "#effbea",
        },
      },
    ],
  };
  map = new ml.Map({
    container: "map",
    style,
    center: [2.34355, 48.87593],
    zoom: 18.1,
    pitch: 64,
    bearing: 64,
    maxPitch: 70,
    minZoom: 16.5,
    maxZoom: 21,
    maxBounds: [
      [bounds[0] - 0.0013, bounds[1] - 0.0008],
      [bounds[2] + 0.0013, bounds[3] + 0.0008],
    ],
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
  });
  map.addControl(
    new ml.NavigationControl({ visualizePitch: true }),
    "top-right",
  );
  map.addControl(
    new ml.ScaleControl({ unit: "metric", maxWidth: 70 }),
    "bottom-left",
  );
  const originalBus = site.places.bus;
  const home = () =>
    map.fitBounds(
      [
        originalBus[0] - 0.00034,
        originalBus[1] - 0.00022,
        site.places.metro[0] + 0.00034,
        site.places.metro[1] + 0.00022,
      ],
      {
        maxZoom: 19.35,
        padding: { left: 22, right: 22, top: 45, bottom: 70 },
        bearing: 64,
        pitch: map.getPitch(),
        duration: 0,
      },
    );
  $("recenter").onclick = home;
  $("go-trees").onclick = () => {
    const tree = all.find((t) => t.local && t.survey);
    if (tree)
      map.easeTo({
        center: [tree.lon, tree.lat],
        pitch: 31,
        bearing: 12,
        zoom: 19.45,
        duration: 450,
      });
  };
  $("show-photos").onchange = () => relief?.setPhotos($("show-photos").checked);
  let selectedLine;
  function routeVisibility() {
    const visible =
      $("show-route").checked && transit.routes[selectedLine]?.geometry;
    for (const id of ["route", "route-casing"])
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }
  $("show-route").onchange = routeVisibility;
  for (const b of document.querySelectorAll("[data-pitch]"))
    b.onclick = () =>
      map.easeTo({ pitch: Number(b.dataset.pitch), duration: 250 });
  const perspectiveFov = map.getVerticalFieldOfView();
  map.on("pitchend", () => {
    const plan = map.getPitch() <= 2;
    map.setLayoutProperty(
      "tree-spots",
      "visibility",
      plan ? "visible" : "none",
    );
    map.setVerticalFieldOfView(plan ? 5 : perspectiveFov);
  });
  map.on("pitch", () => {
    for (const b of document.querySelectorAll("[data-pitch]"))
      b.setAttribute(
        "aria-pressed",
        map.getPitch() > 2 === Number(b.dataset.pitch) > 0,
      );
  });
  map.on("load", () => {
    loaded = true;
    home();
    modelAndLight();
    for (const [id, xy] of Object.entries(site.places)) {
      const b = document.createElement("button");
      b.className = "site-marker";
      b.textContent = labels[id];
      b.title = [...$("place").options].find((o) => o.value === id).text;
      b.setAttribute("aria-label", b.title);
      b.onclick = (e) => {
        e.stopPropagation();
        selectPlace(id, false);
      };
      const marker = new ml.Marker({
        element: b,
        anchor:
          id === "metro"
            ? "bottom-left"
            : id === "trottoir"
              ? "bottom-right"
              : "bottom",
        offset: [0, -4],
      })
        .setLngLat(xy)
        .addTo(map);
      markers.set(id, marker);
    }
    mountDepartures(transit, (line, platform, visit, live) => {
      const r = transit.routes[line],
        isMetro = r.mode === "metro";
      if (selectedLine !== line) {
        const prev = selectedLine;
        selectedLine = line;
        map
          .getSource("route")
          .setData(
            r.geometry
              ? { type: "Feature", properties: {}, geometry: r.geometry }
              : featureCollection([]),
          );
        map.setPaintProperty("route", "line-color", r.color);
        $("show-route").disabled = !r.geometry;
        routeVisibility();
        $("station-link").hidden = !isMetro;
        if (prev)
          map.easeTo({
            center: isMetro
              ? site.places.metro
              : transit.platforms[platform].xy,
            duration: 300,
          });
      }
      const bus = markers.get("bus"),
        metro = markers.get("metro");
      bus.getElement().hidden = isMetro;
      const active = isMetro ? metro : bus,
        other = isMetro ? bus : metro;
      other.getElement().classList.remove("route-stop");
      if (!isMetro) {
        site.places.bus = transit.platforms[platform].xy;
        bus.setLngLat(site.places.bus);
        metro.getElement().textContent = labels.metro;
      }
      const busChoice = $("place").querySelector('[value="bus"]');
      busChoice.disabled = isMetro;
      if (isMetro && place === "bus") selectPlace("metro", false);
      if (!isMetro) busChoice.textContent = "Arrêt Cadet · bus " + r.label;
      const mins = visit
        ? Math.max(0, Math.ceil((visit.when - Date.now()) / 60000))
        : null;
      const lbl =
        (isMetro ? "M" : "Bus ") +
        r.label +
        (mins === null ? "" : " · " + mins + " min" + (live ? "" : " prévu"));
      const node = active.getElement();
      node.classList.add("route-stop");
      node.textContent = lbl;
      node.title = node.ariaLabel = lbl;
      annotate();
    });
    selectPlace(place, false);
    $("status").textContent = "";
  });
  const popup = new ml.Popup({ maxWidth: "230px" });
  map.on("click", (event) => {
    if (!relief) return;
    const hit = relief.pick(event.point);
    if (hit?.facade) {
      popup
        .setLngLat(event.lngLat)
        .setDOMContent(facadeRecord(hit.facade, facades))
        .addTo(map);
      return;
    }
    const tree = hit?.id && treeById.get(hit.id);
    if (tree) {
      const box = document.createElement("div"),
        title = document.createElement("b"),
        d = document.createElement("p"),
        a = document.createElement("a");
      title.textContent = tree.name || tree.genus;
      d.textContent =
        [tree.genus, tree.species].filter(Boolean).join(" ") +
        " · " +
        tree.h +
        " m · tronc " +
        tree.trunk +
        " cm de circonférence · " +
        (survey.crowns[tree.id]
          ? "couronne relevée au LiDAR"
          : "couronne estimée");
      a.textContent = "Fiche de l’arbre ↗";
      a.href = "./paris-9?arbre=" + tree.id + "&vue=relief";
      box.append(title, d, a);
      popup.setLngLat(event.lngLat).setDOMContent(box).addTo(map);
    }
  });
}
init().catch((error) => {
  console.error(error);
  $("status").textContent =
    "Le secteur 3D n’a pas pu être ouvert. Les photos restent consultables.";
});
