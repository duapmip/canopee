import { summerSun } from "./paris-9-trees.js";

const radians = Math.PI / 180;
const scale = 6371008.8 * Math.cos(48.877 * radians);
const originNorth = Math.asinh(Math.tan(48.877 * radians));
const xy = ([lon, lat]) => [
  (lon - 2.338) * radians * scale,
  (Math.asinh(Math.tan(lat * radians)) - originNorth) * scale,
];
const ll = ([x, y]) => [
  2.338 + x / scale / radians,
  Math.atan(Math.sinh(originNorth + y / scale)) / radians,
];
export const halfHours = (bits) => {
  let count = 0;
  while (bits) {
    bits &= bits - 1;
    count++;
  }
  return count;
};
const palette = [
  [69, 139, 145],
  [236, 200, 113],
  [199, 100, 35],
];
const hourlyColors = [palette[0], palette[1]];
const fmt = new Intl.NumberFormat("fr-FR");
const empty = () => ({ type: "FeatureCollection", features: [] });
function polygon(points) {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [[...points, points[0]].map(ll)],
    },
  };
}

export function sampleCell(meta, point) {
  const [x, y] = xy(point);
  const c = Math.floor((x - meta.west) / meta.step),
    r = Math.floor((meta.north - y) / meta.step);
  return c >= 0 && r >= 0 && c < meta.width && r < meta.height
    ? r * meta.width + c
    : -1;
}

export function simulate(meta, fields, point, hour, kind) {
  const [x, y] = xy(point),
    sun = summerSun(hour),
    dx = -Math.sin(sun.azimuth) / Math.tan(sun.altitude),
    dy = -Math.cos(sun.azimuth) / Math.tan(sun.altitude);
  let outline, includes;
  if (kind === "arbre") {
    // Projection of an 8 m mature tree, 6 m across, with a 5 m deep crown.
    const xx = 9 + 6.25 * dx * dx,
      yy = 9 + 6.25 * dy * dy,
      cross = 6.25 * dx * dy,
      det = xx * yy - cross * cross;
    const cx = x + 5.5 * dx,
      cy = y + 5.5 * dy;
    includes = (east, north) => {
      const a = east - cx,
        b = north - cy;
      return a * a * yy - 2 * a * b * cross + b * b * xx <= det;
    };
    outline = Array.from({ length: 48 }, (_, i) => {
      const a = (i * Math.PI) / 24,
        nx = Math.cos(a),
        ny = Math.sin(a);
      const tx = xx * nx + cross * ny,
        ty = cross * nx + yy * ny,
        d = Math.sqrt(nx * tx + ny * ty);
      return [cx + tx / d, cy + ty / d];
    });
  } else {
    const cx = x + 3.5 * dx,
      cy = y + 3.5 * dy;
    includes = (east, north) =>
      Math.abs(east - cx) <= 3 && Math.abs(north - cy) <= 2;
    outline = [
      [-3, -2],
      [3, -2],
      [3, 2],
      [-3, 2],
    ].map(([a, b]) => [cx + a, cy + b]);
  }
  const xs = outline.map((p) => p[0]),
    ys = outline.map((p) => p[1]),
    step = meta.step;
  const left = Math.max(0, Math.floor((Math.min(...xs) - meta.west) / step)),
    right = Math.min(
      meta.width - 1,
      Math.floor((Math.max(...xs) - meta.west) / step),
    );
  const top = Math.max(0, Math.floor((meta.north - Math.max(...ys)) / step)),
    bottom = Math.min(
      meta.height - 1,
      Math.floor((meta.north - Math.min(...ys)) / step),
    );
  const cells = [];
  for (let row = top; row <= bottom; row++)
    for (let col = left; col <= right; col++) {
      const i = 2 * (row * meta.width + col),
        east = meta.west + step * (col + 0.5),
        north = meta.north - step * (row + 0.5);
      if (
        fields[i] === 65535 ||
        !(fields[i] & (1 << (hour - 7))) ||
        !includes(east, north)
      )
        continue;
      const a = meta.west + step * col,
        b = meta.north - step * row;
      cells.push(
        polygon([
          [a, b],
          [a + step, b],
          [a + step, b - step],
          [a, b - step],
        ]),
      );
    }
  return { area: cells.length * step * step, cells, outline: polygon(outline) };
}

export function mountExposure(map, directory, onPlan, onTrial) {
  const get = (id) => document.getElementById(id);
  const button = get("test-shade"),
    card = get("sun-card"),
    tools = get("solar-tools"),
    close = get("end-scenario"),
    status = get("solar-result");
  let meta,
    fields,
    canvas,
    loading,
    mode = "",
    hour = 16,
    point,
    placing = false,
    kind = "arbre",
    painted = "",
    restoreVersion = 0;
  const layers = ["scenarioGain", "scenarioOutline", "scenarioPin"];
  function plotScenario(save = false) {
    const collection = empty();
    if (point) {
      const tree = simulate(meta, fields, point, hour, "arbre"),
        sail = simulate(meta, fields, point, hour, "voile");
      const active = kind === "arbre" ? tree : sail;
      for (const cell of active.cells) {
        cell.properties.part = "gain";
        collection.features.push(cell);
      }
      active.outline.properties.part = "outline";
      collection.features.push(active.outline, {
        type: "Feature",
        properties: { part: "pin" },
        geometry: { type: "Point", coordinates: point },
      });
      const index = sampleCell(meta, point);
      get("point-sun").textContent =
        fmt.format(halfHours(fields[2 * index + 1]) / 2) +
        " h de soleil entre 12 et 18 h";
      for (const [id, result] of [
        ["arbre", tree],
        ["voile", sail],
      ]) {
        const b = get("try-" + id);
        b.setAttribute("aria-pressed", String(kind === id));
        b.querySelector("strong").textContent =
          "≈ " + fmt.format(result.area) + " m²";
      }
      get("gain-time").textContent =
        "Ombre supplémentaire sur trottoir à " + hour + " h";
    }
    map.getSource("shadeTrial")?.setData(collection);
    onTrial(point ? { point, kind } : null, save);
    get("solar-comparison").hidden = !point;
    close.hidden = !point && !placing;
    button.textContent = point ? "Déplacer l’essai" : "Tester un emplacement";
  }
  function stop(save = false) {
    placing = false;
    point = null;
    status.textContent = "";
    map.getCanvas().style.cursor = "";
    plotScenario(save);
  }
  function dismissRail() {
    document.body.classList.remove("panel-open");
    get("show-panel").setAttribute("aria-expanded", "false");
  }
  function place(p, save = true) {
    const i = sampleCell(meta, p);
    if (i < 0 || fields[2 * i] === 65535) {
      status.textContent = "Choisissez un trottoir coloré.";
      return false;
    }
    point = p;
    placing = false;
    map.getCanvas().style.cursor = "";
    status.textContent = "";
    plotScenario(save);
    return true;
  }
  button.onclick = () => {
    if (!fields) return;
    onPlan();
    dismissRail();
    placing = true;
    map.getCanvas().style.cursor = "crosshair";
    close.hidden = false;
    status.textContent =
      "Touchez un trottoir coloré pour comparer les deux options.";
  };
  close.onclick = () => stop(true);
  for (const id of ["arbre", "voile"])
    get("try-" + id).onclick = () => {
      kind = id;
      plotScenario(true);
    };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && placing) stop(true);
  });
  function paint() {
    if (!fields || !mode) return;
    const token = mode + (mode === "heure" ? hour : "");
    if (token === painted) return;
    const ctx = canvas.getContext("2d"),
      image = ctx.createImageData(meta.width, meta.height);
    for (let i = 0; i < fields.length / 2; i++) {
      if (fields[2 * i] === 65535) continue;
      let rgb;
      if (mode === "heure")
        rgb = hourlyColors[Number(!!(fields[2 * i] & (1 << (hour - 7))))];
      else {
        const n = halfHours(fields[2 * i + 1]);
        rgb = palette[n < 4 ? 0 : n < 8 ? 1 : 2];
      }
      image.data.set(rgb, 4 * i);
      image.data[4 * i + 3] = 225;
    }
    ctx.putImageData(image, 0, 0);
    painted = token;
    const source = map.getSource("solarField");
    source.play();
    source.pause();
    map.triggerRepaint();
  }
  async function load() {
    const [json, response] = await Promise.all([
      fetch(directory + "exposure.json"),
      fetch(directory + "exposure.bin.gz"),
    ]);
    if (!json.ok || !response.ok)
      throw Error("Données d’exposition indisponibles");
    const geometry = await json.json(),
      bytes = response.headers.get("content-encoding")?.includes("gzip")
        ? await response.arrayBuffer()
        : await new Response(
            response.body.pipeThrough(new DecompressionStream("gzip")),
          ).arrayBuffer();
    if (bytes.byteLength !== 4 * geometry.width * geometry.height)
      throw Error("Grille d’exposition incomplète");
    meta = geometry;
    fields = new Uint16Array(bytes);
    canvas = document.createElement("canvas");
    canvas.width = meta.width;
    canvas.height = meta.height;
    map.addSource("solarField", {
      type: "canvas",
      canvas,
      coordinates: meta.corners,
      animate: false,
    });
    map.addLayer(
      {
        id: "solarField",
        source: "solarField",
        type: "raster",
        layout: { visibility: "none" },
        paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 },
      },
      "buildings",
    );
    map.addSource("shadeTrial", {
      type: "geojson",
      data: empty(),
      maxzoom: 22,
      tolerance: 0,
    });
    for (const [id, part, type, paint] of [
      [
        layers[0],
        "gain",
        "fill",
        { "fill-color": "#145342", "fill-opacity": 0.88 },
      ],
      [
        layers[1],
        "outline",
        "line",
        {
          "line-color": "#093f32",
          "line-width": 2,
          "line-dasharray": [2, 1.5],
        },
      ],
      [
        layers[2],
        "pin",
        "circle",
        {
          "circle-color": "#143c31",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
          "circle-radius": 5,
        },
      ],
    ])
      map.addLayer(
        {
          id,
          source: "shadeTrial",
          type,
          filter: ["==", ["get", "part"], part],
          paint,
        },
        "quarterNames",
      );
    for (const row of meta.ranked.slice(0, 4)) {
      const b = document.createElement("button"),
        label = document.createElement("span"),
        area = document.createElement("strong");
      label.textContent = row.name;
      area.textContent =
        "≈ " + fmt.format(Math.round(row.area / 10) * 10) + " m²";
      b.append(label, area);
      b.onclick = () => {
        onPlan();
        dismissRail();
        map.jumpTo({ center: row.point, zoom: 18.1, pitch: 0, bearing: 0 });
        place(row.point);
      };
      get("sun-streets").append(b);
    }
    button.disabled = false;
    set(mode, hour);
  }
  function set(next, time) {
    if (mode && !next) stop();
    mode = next;
    hour = time;
    card.hidden = tools.hidden = !mode;
    if (!mode) {
      if (fields) map.setLayoutProperty("solarField", "visibility", "none");
      return;
    }
    get("solar-key").textContent =
      mode === "heure"
        ? "Trottoirs à " + time + " h"
        : "Soleil sur les trottoirs de 12 à 18 h";
    const labels =
      mode === "heure"
        ? ["Ombre", "Soleil"]
        : ["Moins de 2 h", "2 à 4 h", "4 h et plus"];
    const legend = get("solar-colors");
    if (legend.dataset.mode !== mode) {
      legend.dataset.mode = mode;
      legend.replaceChildren(
        ...labels.map((label, i) => {
          const el = document.createElement("span"),
            dot = document.createElement("i");
          dot.style.backgroundColor = "rgb(" + palette[i].join(",") + ")";
          el.append(dot, label);
          return el;
        }),
      );
    }
    if (!fields) {
      if (!loading) {
        status.textContent = "Calculs en cours de chargement…";
        loading = load()
          .then(() => {
            if (!placing) status.textContent = "";
          })
          .catch(() => {
            loading = null;
            status.textContent = "L’exposition n’a pas pu être chargée.";
          });
      }
      return;
    }
    map.setLayoutProperty("solarField", "visibility", "visible");
    paint();
    if (point) plotScenario();
  }
  return {
    set,
    async restore(raw, option) {
      const version = ++restoreVersion;
      if (!raw || !mode) {
        if (point) stop();
        return;
      }
      if (!fields) await loading;
      if (!fields || !mode || version !== restoreVersion) return;
      const coords = raw.split(",").map(Number);
      if (
        coords.length !== 2 ||
        !coords.every(Number.isFinite) ||
        sampleCell(meta, coords) < 0
      )
        return;
      kind = option === "voile" ? "voile" : "arbre";
      if (place(coords, false)) map.jumpTo({ center: coords, zoom: 18.1 });
    },
    click(event) {
      if (!placing || !mode) return false;
      place(event.lngLat.toArray());
      return true;
    },
  };
}
