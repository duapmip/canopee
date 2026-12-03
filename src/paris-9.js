import {
  groupMetroEntrances,
  paintStationSign,
} from "./paris-9-station-symbols.js";
import { transitIcon } from "./paris-9-transit-icons.js";
import "@fontsource/source-sans-3/latin-400.css";
import "@fontsource/source-sans-3/latin-600.css";
import "@fontsource/source-sans-3/latin-700.css";
import "./paris-9.css";
import { treeAppearance } from "./paris-9-botany.js";
import { treeModel } from "./paris-9-trees.js";
import { boundsOf, readLayer, startMap } from "./paris-9-map.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat("fr-FR").format(n);
const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const plural = (n, unit) => fmt(n) + " " + unit + (n > 1 ? "s" : "");
const dictionary = {
  quarters: "Quartier",
  streets: "Voie",
  parks: "Jardin ou square",
  trees: "Arbre",
};
const keys = {
  quarters: "quartier",
  streets: "voie",
  parks: "jardin",
  trees: "arbre",
};
const surfaces = {
  sidewalk: "Trottoir",
  median: "Terre-plein",
  parks: "Jardin ou square",
  unknown: "Indéterminé",
};
const parkNames = {
  108: "Square Hector Berlioz",
  109: "Square Montholon",
  110: "Square d’Estienne d’Orves",
  111: "Square d’Anvers – Jean-Claude Carrière",
  112: "Square Alex Biscarre",
  113: "Jardin de la mairie du 9ᵉ",
  10165: "Jardin de la bibliothèque Thiers (fondation Dosne)",
  10733: "Jardin Cromot du Bourg – Cour Cadet",
  11834: "Jardin partagé Valeyre",
  13434: "Jardin Pauline García Viardot",
};
const sourceLabels = {
  "les-arbres": "Inventaire des arbres",
  espaces_verts: "Espaces verts et assimilés",
  quartier_paris: "Quartiers administratifs",
  "denominations-emprises-voies-actuelles": "Nomenclature des voies",
  "plan-de-voirie-trottoirs-emprises": "Emprises des trottoirs",
  "plan-de-voirie-terre-pleins": "Terre-pleins",
};
const elem = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text, className, click) => {
  const b = elem("button", text, className);
  b.type = "button";
  b.onclick = click;
  return b;
};
const mobile = () => matchMedia("(max-width:740px)").matches;
function panel(open) {
  document.body.classList.toggle("panel-open", open);
  $("show-panel").setAttribute("aria-expanded", String(open));
}
$("sources").onclick = () => $("method").showModal();
$("method").onclick = (e) => {
  if (e.target !== $("method")) return;
  const r = e.target.getBoundingClientRect();
  if (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  )
    e.target.close();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("method").open && mobile()) panel(false);
});
$("legend").open = false;

const treeName = (p) =>
  (p.name === "Erable" ? "Érable" : p.name) ||
  p.genus ||
  "Essence non renseignée";
const nameOf = (k, f) =>
  k === "trees" ? treeName(f.properties) : f.properties.name;
const sortName = (a, b) => a.localeCompare(b, "fr", { sensitivity: "base" });
function factList(entries) {
  const dl = elem("dl", null, "facts");
  for (const [label, value] of entries) {
    const row = elem("div");
    row.append(elem("dt", label), elem("dd", value ?? "Non renseigné"));
    dl.append(row);
  }
  return dl;
}

async function init() {
  const [
    atlas,
    buildings,
    canopy,
    mobility,
    speciesGuide,
    silhouettes,
    bins,
    stations,
  ] = await Promise.all([
    readLayer("atlas.json.gz"),
    readLayer("buildings.json.gz"),
    readLayer("canopy-2021.json.gz"),
    readLayer("mobilites.json.gz").catch(() => null),
    readLayer("essences.json.gz").catch(() => ({})),
    readLayer("arbres/silhouettes.json.gz").catch(() => ({})),
    readLayer("corbeilles.json.gz").catch(() => null),
    fetch("./data/stations.json").then((response) => response.json()),
  ]);
  for (const f of atlas.parks)
    f.properties.name = parkNames[f.properties.id] ?? f.properties.name;
  const byId = {},
    members = {};
  for (const k of Object.keys(keys)) {
    byId[k] = new Map(atlas[k].map((f) => [f.properties.id, f]));
    if (k !== "trees")
      members[k] = new Map(atlas[k].map((f) => [f.properties.id, []]));
  }
  for (const f of atlas.trees)
    for (const k of Object.keys(members)) {
      for (const id of f.properties[k]) members[k].get(id)?.push(f);
    }
  const models = atlas.trees
    .map((f) => {
      const m = treeModel(f, canopy.crowns);
      return (
        m && Object.assign(m, treeAppearance(f, speciesGuide, silhouettes))
      );
    })
    .filter(Boolean);
  const modelById = new Map(models.map((m) => [m.id, m]));
  const aerialCount = models.filter((m) => m.aerial).length;
  $("coverage").textContent =
    fmt(atlas.trees.length) +
    " arbres recensés dans le contour du 9ᵉ. " +
    fmt(models.length) +
    " hauteurs renseignées. Pour " +
    fmt(aerialCount) +
    " arbres, la largeur de la couronne s’appuie aussi sur le couvert végétal détecté en 2021.";
  const busFilter = $("bus-filter"),
    equipmentFilter = $("equipment-filter");
  if (mobility) {
    const routes = mobility.routes.features
      .map((f) => f.properties)
      .sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }));
    for (const route of routes)
      busFilter.add(new Option(route.title, route.id));
    busFilter.disabled = false;
    equipmentFilter.disabled = false;
    $("metro-filter").disabled = $("vehicle-filter").disabled = false;
    const facilities = mobility.facilities.features;
    if (bins) {
      facilities.push(...bins.features);
      mobility.sources.corbeilles = {
        title: "Corbeilles cartographiées par les contributeurs OpenStreetMap",
        url: "https://www.openstreetmap.org/copyright",
        license: "ODbL 1.0",
        date: bins.date,
      };
    }
    const count = (k) =>
      facilities.filter((f) => f.properties.kind === k).length;
    $("mobility-method").textContent =
      routes.length +
      " tracés de bus coupent le contour du 9ᵉ. " +
      mobility.stops.features.length +
      " points d’arrêt s’y trouvent. Les tracés comprennent les variantes et les lignes de nuit. Les badges indiquent les lignes de chaque arrêt. Les silhouettes de bus portent le numéro de ligne. Les repères situent " +
      count("metro") +
      " accès de métro (M), " +
      count("fontaine") +
      " fontaines, " +
      count("velib") +
      " stations Vélib’ et " +
      count("corbeille") +
      " corbeilles répertoriées dans OpenStreetMap. L’inventaire des corbeilles est partiel. Les petits volumes 3D du mobilier sont indicatifs. Touchez un repère pour lire sa fiche. Ces couches décrivent les emplacements et la desserte publiés.";
    for (const source of Object.values(mobility.sources)) {
      const item = elem("li"),
        link = elem("a", source.title);
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noopener";
      item.append(link, ", " + source.license + ", " + source.date);
      $("source-links").append(item);
    }
  } else {
    $("mobility-method").textContent =
      "La couche locale des mobilités est indisponible.";
  }
  function stationLink(feature) {
    const [west, south, east, north] = boundsOf(feature),
      x = (west + east) / 2,
      y = (south + north) / 2;
    const distance = (f) =>
      Math.hypot(
        (f.geometry.coordinates[0] - x) * 73300,
        (f.geometry.coordinates[1] - y) * 111100,
      );
    const station = stations.features.reduce((a, b) =>
      distance(a) < distance(b) ? a : b,
    );
    const link = elem(
      "a",
      "Ombre autour de la station " + station.properties.name,
      "station-link",
    );
    link.href =
      "./?" + new URLSearchParams({ station: station.properties.id, h: hour });
    link.dataset.station = station.properties.id;
    return link;
  }
  let tab = "quarters",
    camera = "plan",
    photo = false,
    shadows = true,
    restoring = false,
    playTimer,
    hour = 16,
    selection = null,
    parent = null,
    placeLimit = 20,
    treeLimit = 12,
    map;
  const sourceDate = new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(atlas.date));
  $("source-date").textContent =
    "Extraction locale du " +
    sourceDate +
    ". Les dates de mise à jour varient selon les couches.";
  for (const [id, title] of Object.entries(sourceLabels)) {
    const item = elem("li"),
      link = elem("a", title);
    link.href = "https://opendata.paris.fr/explore/dataset/" + id + "/";
    link.target = "_blank";
    link.rel = "noopener";
    item.append(
      link,
      document.createTextNode(
        ", Ville de Paris, ODbL, " + atlas.sources[id].processed.slice(0, 10),
      ),
    );
    $("source-links").append(item);
  }
  for (const [title, url] of [
    ["Bâtiments et hauteurs, IGN BD TOPO", "https://geoservices.ign.fr/bdtopo"],
    ["Photographie 2024, IGN BD ORTHO", "https://geoservices.ign.fr/bdortho"],
  ]) {
    const item = elem("li"),
      link = elem("a", title);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    item.append(link, ", Licence Ouverte");
    $("source-links").append(item);
  }
  const osm = elem("li"),
    osmLink = elem("a", "Allées piétonnes, © OpenStreetMap");
  osmLink.href = "https://www.openstreetmap.org/copyright";
  osmLink.target = "_blank";
  osmLink.rel = "noopener";
  osm.append(osmLink, ", ODbL, " + atlas.osmDate.slice(0, 10));
  $("source-links").append(osm);
  $("numbers").replaceChildren(
    ...[
      [atlas.trees.length, "arbres municipaux"],
      [atlas.streets.length, "voies"],
      [atlas.parks.length, "jardins et squares"],
    ].map(([value, label]) => {
      const d = elem("div");
      d.append(elem("b", fmt(value)), elem("small", label));
      return d;
    }),
  );

  function storeURL(push = false) {
    const url = new URL(location.href);
    const trial = map?.getTrial();
    if (trial) {
      url.searchParams.set(
        "essai",
        trial.point.map((n) => n.toFixed(8)).join(","),
      );
      url.searchParams.set("option", trial.kind);
    } else {
      url.searchParams.delete("essai");
      url.searchParams.delete("option");
    }
    for (const key of Object.values(keys)) url.searchParams.delete(key);
    if (selection) url.searchParams.set(keys[selection.kind], selection.id);
    const facade = $("facade-example").value;
    if (facade && camera !== "plan") url.searchParams.set("facades", facade);
    else url.searchParams.delete("facades");
    if (camera === "plan") url.searchParams.delete("vue");
    else url.searchParams.set("vue", camera);
    if (photo) url.searchParams.set("fond", "photo");
    else url.searchParams.delete("fond");
    if (!shadows) url.searchParams.set("ombres", "0");
    else url.searchParams.delete("ombres");
    for (const [key, control] of [
      ["bus", busFilter],
      ["equipements", equipmentFilter],
      ["exposition", $("exposure-mode")],
    ]) {
      if (key === "bus" && !control.value) url.searchParams.set(key, "0");
      else if (control.value) url.searchParams.set(key, control.value);
      else url.searchParams.delete(key);
    }
    for (const [key, id] of [
      ["metro", "metro-filter"],
      ["vehicules", "vehicle-filter"],
    ]) {
      if ($(id).checked) url.searchParams.delete(key);
      else url.searchParams.set(key, "0");
    }
    if (hour !== 16) url.searchParams.set("heure", hour);
    else url.searchParams.delete("heure");
    if (url.href !== location.href)
      history[push ? "pushState" : "replaceState"]({}, "", url);
  }

  function placeRow(k, f, subtitle, end, action) {
    const b = button(null, "place-row", action),
      text = elem("span");
    text.append(elem("b", nameOf(k, f)));
    if (subtitle) text.append(elem("small", subtitle));
    b.append(
      elem("i", null, "place-symbol " + k),
      text,
      elem("span", end, "row-end"),
    );
    return b;
  }
  const metroStations = groupMetroEntrances(
    mobility?.facilities.features.filter(
      (f) => f.properties.kind === "metro",
    ) ?? [],
    stations.features,
  );
  const transitPlaces = new Map();
  if (mobility) {
    for (const f of [...mobility.stops.features, ...metroStations]) {
      const key =
        f.properties.kind === "metro"
          ? f.properties.id
          : "bus/" + f.properties.name;
      if (!transitPlaces.has(key)) transitPlaces.set(key, f);
    }
  }
  function findStop(feature) {
    if (feature.properties.kind === "metro") $("metro-filter").checked = true;
    else if (
      !busFilter.value ||
      !feature.properties.lines?.includes(busFilter.value)
    )
      busFilter.value = "tous";
    $("facade-example").value = "";
    display();
    map?.openStop?.(feature.properties.id, true);
  }
  function showPlaces() {
    const q = norm($("query").value);
    const kinds = q ? ["quarters", "streets", "parks"] : [tab];
    let entries = kinds.flatMap((k) => atlas[k].map((f) => ({ k, f })));
    if (q)
      entries = entries.filter(({ k, f }) => norm(nameOf(k, f)).includes(q));
    entries.sort((a, b) => sortName(nameOf(a.k, a.f), nameOf(b.k, b.f)));
    $("tabs").hidden = Boolean(q);
    const transit = q
      ? [...transitPlaces.values()]
          .filter((f) => norm(f.properties.name).includes(q))
          .sort((a, b) => sortName(a.properties.name, b.properties.name))
      : [];
    $("search-status").textContent = q
      ? plural(entries.length + transit.length, "résultat")
      : "";
    const list = $("places");
    list.replaceChildren();
    for (const f of transit.slice(0, placeLimit)) {
      list.append(
        placeRow(
          "stations",
          f,
          f.properties.kind === "metro" ? "Métro" : "Bus",
          "",
          () => findStop(f),
        ),
      );
    }
    for (const { k, f } of entries.slice(0, placeLimit)) {
      const n = members[k].get(f.properties.id).length;
      list.append(
        placeRow(
          k,
          f,
          q ? dictionary[k] : plural(n, "arbre"),
          q ? fmt(n) : "",
          () => select(k, f.properties.id),
        ),
      );
    }
    if (!entries.length && !transit.length)
      list.append(elem("p", "Aucun lieu trouvé dans le 9ᵉ.", "empty"));
    if (entries.length > placeLimit)
      list.append(
        button("Voir plus de lieux", "more", () => {
          placeLimit += 30;
          showPlaces();
        }),
      );
  }

  function showDetail() {
    const box = $("detail");
    const { kind, id } = selection,
      f = byId[kind].get(id),
      p = f.properties;
    box.replaceChildren(
      button(
        parent
          ? "Retour à " + nameOf(parent.kind, byId[parent.kind].get(parent.id))
          : "Tous les lieux",
        "back",
        () => {
          if (parent) {
            const back = parent;
            select(back.kind, back.id);
          } else select(null);
        },
      ),
      elem(
        "span",
        kind === "trees"
          ? "Inventaire municipal, arbre nº " + id
          : dictionary[kind],
        "group-type",
      ),
      elem("h2", nameOf(kind, f), "detail-title"),
    );
    if (kind === "trees") {
      const latin = [p.genus, p.species, p.cultivar].filter(Boolean).join(" ");
      if (latin) box.append(elem("p", latin, "summary-text"));
      box.append(
        factList([
          ["Hauteur déclarée", p.h ? fmt(p.h) + " m" : null],
          ["Circonférence du tronc", p.trunk ? fmt(p.trunk) + " cm" : null],
          [
            "Stade de développement",
            p.stage === "Jeune (arbre)Adulte" ? "Jeune adulte" : p.stage,
          ],
          ["Implantation déduite", surfaces[p.surface]],
          ["Domaine municipal", p.domain],
        ]),
      );
      const profile = speciesGuide[latin];
      if (profile) {
        box.append(
          elem("h3", "Port type de l’essence", "minor-title"),
          elem(
            "p",
            [
              profile.shape,
              profile.foliage && "feuillage " + profile.foliage.toLowerCase(),
            ]
              .filter(Boolean)
              .join(", "),
            "summary-text",
          ),
        );
        if (profile.pdf) {
          const link = elem("a", "Fiche botanique de la Ville", "station-link");
          link.href = profile.pdf;
          link.target = "_blank";
          link.rel = "noopener";
          box.append(link);
        }
      }
      const m = modelById.get(id);
      if (m) {
        box.append(
          elem("h3", "Modèle 3D", "minor-title"),
          elem(
            "p",
            [
              m.asset
                ? "À courte distance, modèle 3D du genre " + p.genus + "."
                : "Ramification et feuillage illustrés selon l’essence.",
              m.surveyed
                ? "Enveloppe de couronne repérée au LiDAR pour la représentation simplifiée."
                : m.profile
                  ? "Port rapproché de couronnes locales du même genre ou de la même espèce."
                  : "Port typique estimé.",
            ].join(" "),
            "source-note",
          ),
          elem("h3", "Dimensions de la couronne", "minor-title"),
          elem(
            "p",
            fmt(Math.round(2 * m.rx * 10) / 10) +
              " × " +
              fmt(Math.round(2 * m.ry * 10) / 10) +
              " m, " +
              (m.aerial
                ? "largeurs estimées sur une tache isolée du relevé aérien de 2021."
                : "largeurs estimées à partir de la hauteur déclarée."),
            "source-note",
          ),
        );
      }
      if (m?.asset) {
        const link = elem("a", "Voir le modèle de référence", "station-link");
        link.href = "https://tevy.dev/models/" + m.asset;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        box.append(link);
      }
      if (Number.isFinite(p.pathMeters))
        box.append(
          elem(
            "p",
            "Axe d’allée cartographié le plus proche dans ce jardin, " +
              (p.pathMeters === 0
                ? "moins de 1 m"
                : "environ " + p.pathMeters + " m") +
              ".",
            "source-note",
          ),
        );
      if (p.address)
        box.append(
          elem("h3", "Adresse de l’inventaire", "minor-title"),
          elem(
            "p",
            [p.address, p.extra].filter(Boolean).join(", "),
            "summary-text",
          ),
        );
      box.append(elem("h3", "Sur le plan", "minor-title"));
      for (const k of ["parks", "streets", "quarters"])
        for (const placeId of p[k]) {
          const place = byId[k].get(placeId);
          if (place)
            box.append(
              placeRow(k, place, dictionary[k], "", () => select(k, placeId)),
            );
        }
      return;
    }
    const trees = members[kind].get(id);
    const count = elem("div", null, "rail-tree");
    count.append(
      elem("strong", fmt(trees.length)),
      elem("span", trees.length > 1 ? "arbres recensés" : "arbre recensé"),
    );
    box.append(count);
    if (kind === "parks" && p.area)
      box.append(
        elem(
          "p",
          fmt(p.area) + " m², surface publiée par la Ville",
          "source-note",
        ),
      );
    if (kind === "parks") {
      const [west, south, east, north] = boundsOf(f);
      const link = elem("a", "Voir le jardin dans Google Maps", "station-link");
      const ll =
        ((south + north) / 2).toFixed(7) + "," + ((west + east) / 2).toFixed(7);
      link.href =
        "https://www.google.com/maps/@?" +
        new URLSearchParams({
          api: "1",
          map_action: "map",
          center: ll,
          zoom: "19",
          basemap: "satellite",
        });
      link.target = "_blank";
      link.rel = "noopener";
      box.append(link);
      if (id === "10733") {
        const note = elem(
          "p",
          "La Ville décrit des tilleuls de Mongolie, des magnolias et des cornouillers, plantés en façade et dans les jardinières de la cour. ",
          "source-note",
        );
        const link = elem("a", "Fiche de la Ville");
        link.href =
          "https://www.paris.fr/lieux/jardin-cromot-du-bourg-cour-cadet-19713";
        link.target = "_blank";
        link.rel = "noopener";
        note.append(link);
        box.append(note);
      }
      if (id === "108" || id === "111") {
        const note = elem(
          "p",
          "La mairie signale des travaux en 2026, après la prise de vue aérienne. ",
          "source-note",
        );
        const link = elem("a", "Travaux dans les squares");
        link.href =
          "https://mairie09.paris.fr/pages/point-d-etape-sur-les-travaux-dans-les-squares-de-l-arrondissement-33747";
        link.target = "_blank";
        link.rel = "noopener";
        note.append(link);
        box.append(note);
      }
      const hasPaths = atlas.paths.some((path) => path.properties.park === id);
      box.append(
        elem(
          "p",
          hasPaths
            ? "Les pointillés suivent les axes des allées cartographiées."
            : "Allées intérieures non renseignées dans le plan. La photo aérienne permet d’examiner le jardin.",
          "source-note",
        ),
      );
    }
    box.append(stationLink(f));
    if (!trees.length) {
      box.append(
        elem(
          "p",
          "Aucun point de l’inventaire municipal dans cette emprise.",
          "empty",
        ),
      );
      return;
    }
    const heights = trees.map((f) => f.properties.h).filter(Number.isFinite);
    const counts = new Map();
    for (const f of trees) {
      const name = treeName(f.properties);
      counts.set(name, 1 + (counts.get(name) ?? 0));
    }
    if (heights.length)
      box.append(
        elem(
          "p",
          "Hauteurs déclarées de " +
            Math.min(...heights) +
            " à " +
            Math.max(...heights) +
            " m.",
          "summary-text",
        ),
      );
    box.append(
      elem("h3", "Implantation des arbres", "minor-title"),
      factList(
        Object.entries(surfaces).map(([k, label]) => [
          label,
          fmt(trees.filter((f) => f.properties.surface === k).length),
        ]),
      ),
    );
    box.append(
      elem("h3", "Essences les plus recensées", "minor-title"),
      elem(
        "p",
        [...counts]
          .sort((a, b) => b[1] - a[1] || sortName(a[0], b[0]))
          .slice(0, 4)
          .map(([name, n]) => name + " (" + fmt(n) + ")")
          .join(", "),
        "essences",
      ),
    );
    box.append(elem("h3", "Arbres de la fiche", "minor-title"));
    const sorted = trees
      .slice()
      .sort(
        (a, b) =>
          sortName(treeName(a.properties), treeName(b.properties)) ||
          Number(a.properties.id) - Number(b.properties.id),
      );
    for (const tree of sorted.slice(0, treeLimit)) {
      const t = tree.properties;
      box.append(
        placeRow(
          "trees",
          tree,
          "Nº " + t.id + ", " + surfaces[t.surface],
          t.h ? fmt(t.h) + " m" : "",
          () => select("trees", t.id),
        ),
      );
    }
    if (trees.length > treeLimit)
      box.append(
        button("Voir plus d’arbres", "more", () => {
          treeLimit += 30;
          showDetail();
        }),
      );
  }
  function select(
    kind,
    id,
    { historyChange = true, open = true, duration } = {},
  ) {
    const f = kind && byId[kind]?.get(id);
    if (kind && !f) return;
    parent =
      kind === "trees" &&
      selection &&
      selection.kind !== "trees" &&
      f.properties[selection.kind].includes(selection.id)
        ? selection
        : null;
    selection = kind ? { kind, id } : null;
    treeLimit = 12;
    $("detail").hidden = !kind;
    $("overview").hidden = !!kind;
    if (kind) showDetail();
    else showPlaces();
    if (mobile() && open) panel(true);
    map?.locate(f, kind, duration);
    $("explorer").scrollTop = 0;
    $("show-panel").textContent = kind ? "Voir la fiche" : "Explorer le 9ᵉ";
    if (historyChange) storeURL(true);
  }

  function cameraButtons() {
    for (const b of document.querySelectorAll("[data-camera]"))
      b.setAttribute("aria-pressed", String(camera === b.dataset.camera));
  }
  function display(updateUrl = true) {
    cameraButtons();
    $("photo").setAttribute("aria-pressed", String(photo));
    $("show-shadows").checked = shadows;
    $("hour").value = hour;
    $("hour-output").textContent = hour + " h";
    $("hour").setAttribute("aria-valuetext", hour + " heures, heure de Paris");
    const keys = [];
    if (shadows)
      keys.push(["#819db8", "Ombre du bâti"], ["#548c85", "Ombre des arbres"]);
    if (!photo)
      keys.push(
        ["#d5e0e1", "Trottoir"],
        ["#edc284", "Terre-plein"],
        ["#b5dcb6", "Jardin ou square"],
      );
    if ($("show-cover").checked)
      keys.push(["#a164b5", "Végétation ≥ 3 m en 2021"]);
    $("legend-items").replaceChildren(
      ...keys.map(([c, label]) => {
        const key = elem("span", null, "key"),
          swatch = elem("i", null, "swatch");
        swatch.style.background = c;
        key.append(swatch, label);
        return key;
      }),
    );
    function legendIcon(icon, name) {
      const key = elem("span", null, "key");
      icon.style.height = "22px";
      key.append(icon, name);
      $("legend-items").append(key);
    }
    if (busFilter.value) {
      const list = mobility.routes.features;
      const line = (
        list.find((f) => f.properties.id === busFilter.value) ?? list[0]
      )?.properties;
      if (line) {
        legendIcon(
          paintStationSign("bus", [{ label: line.name, color: line.color }]),
          "Arrêt de bus",
        );
        if ($("vehicle-filter").checked)
          legendIcon(transitIcon("bus", line.name, line.color), "Bus estimé");
      }
    }
    if ($("metro-filter").checked)
      legendIcon(
        paintStationSign("metro", [{ label: "M" }]),
        "Station de métro",
      );
    if (photo)
      $("legend-items").append(
        elem(
          "span",
          "Photo IGN 2024, les ombres photographiées restent fixes.",
          "source-note",
        ),
      );
    for (const a of document.querySelectorAll("[data-station]"))
      a.href =
        "./?" + new URLSearchParams({ station: a.dataset.station, h: hour });
    $("transport-toggle").disabled = busFilter.disabled;
    $("transport-toggle").setAttribute(
      "aria-pressed",
      String(Boolean(busFilter.value || $("metro-filter").checked)),
    );
    map?.setMobility?.(
      busFilter.value,
      equipmentFilter.value,
      $("metro-filter").checked,
      $("vehicle-filter").checked,
    );
    map?.setExposure($("exposure-mode").value, hour);
    map?.setPhoto(photo);
    map?.setShadows(hour, shadows);
    if (updateUrl) storeURL();
  }
  function restore(initial = false) {
    restoring = true;
    try {
      const u = new URLSearchParams(location.search);
      if (!u.size) {
        u.set("equipements", "services");
      }
      stopPlay();
      camera = u.get("vue") === "relief" ? "relief" : "plan";
      photo = u.get("fond") === "photo" || u.get("vue") === "photo";
      shadows = u.has("ombres")
        ? u.get("ombres") !== "0"
        : u.get("vue") !== "photo";
      for (const [key, control] of [
        ["bus", busFilter],
        ["equipements", equipmentFilter],
        ["exposition", $("exposure-mode")],
      ]) {
        const value = u.get(key) ?? (key === "bus" ? "tous" : "");
        control.value =
          !control.disabled &&
          [...control.options].some((o) => o.value === value)
            ? value
            : "";
      }
      $("metro-filter").checked = u.get("metro") !== "0";
      $("vehicle-filter").checked = u.get("vehicules") !== "0";
      map?.aimCamera(camera === "relief", 0);
      const h = Number(u.get("heure"));
      hour = Number.isInteger(h) && h >= 7 && h <= 21 ? h : 16;
      const k = Object.keys(keys).find((k) => byId[k].has(u.get(keys[k])));
      select(k, k && u.get(keys[k]), {
        historyChange: false,
        open: !!k && !initial,
        duration: initial ? 0 : 250,
      });
      if (!k && !u.has("arret") && u.get("facades") && camera === "relief")
        map?.showFacade(u.get("facades"));
      display(false);
      map?.restoreTrial(u.get("essai"), u.get("option"));
      if (u.get("arret")) map?.openStop?.(u.get("arret"), true);
    } finally {
      restoring = false;
    }
  }

  $("tabs").onclick = (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    tab = b.dataset.tab;
    placeLimit = 20;
    for (const b of $("tabs").children)
      b.setAttribute("aria-pressed", String(tab === b.dataset.tab));
    showPlaces();
  };
  $("query").oninput = () => {
    placeLimit = 20;
    showPlaces();
  };
  function toggleExplorer(open) {
    panel(open);
    if (selection)
      map?.locate(byId[selection.kind].get(selection.id), selection.kind);
    $(open ? "hide-panel" : "show-panel").focus();
  }
  $("show-panel").onclick = () => toggleExplorer(true);
  $("hide-panel").onclick = () => toggleExplorer(false);
  $("recenter").onclick = () => {
    select(null, null, { open: false });
    panel(false);
    map?.locate(null, null);
  };
  function stopPlay() {
    clearInterval(playTimer);
    playTimer = undefined;
    $("play").textContent = "▶";
    $("play").setAttribute("aria-label", "Lire la journée");
    $("play").title = "Lire la journée";
  }
  $("play").onclick = () => {
    if (playTimer) {
      stopPlay();
      return;
    }
    shadows = true;
    display();
    $("play").textContent = "Ⅱ";
    $("play").setAttribute("aria-label", "Mettre en pause");
    $("play").title = "Mettre en pause";
    playTimer = setInterval(() => {
      hour = hour === 21 ? 7 : hour + 1;
      display();
    }, 1100);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPlay();
  });
  for (const b of document.querySelectorAll("[data-camera]"))
    b.onclick = () => {
      camera = b.dataset.camera;
      cameraButtons();
      storeURL();
      map?.aimCamera(camera === "relief");
    };
  $("photo").onclick = () => {
    photo = !photo;
    display();
  };
  $("show-shadows").onchange = (e) => {
    shadows = e.target.checked;
    if (!shadows) stopPlay();
    display();
  };
  $("show-cover").onchange = () => display();
  $("transport-toggle").onclick = () => {
    const enable = !busFilter.value && !$("metro-filter").checked;
    busFilter.value = enable ? "tous" : "";
    $("metro-filter").checked = enable;
    display();
  };
  busFilter.onchange =
    equipmentFilter.onchange =
    $("exposure-mode").onchange =
    $("metro-filter").onchange =
    $("vehicle-filter").onchange =
      () => display();
  $("hour").oninput = () => {
    stopPlay();
    hour = Number($("hour").value);
    shadows = true;
    display();
  };
  restore(true);
  $("hour").disabled = $("play").disabled = false;
  try {
    map = await startMap(
      atlas,
      buildings,
      canopy,
      models,
      mobility,
      metroStations,
      (k, id) => select(k, id),
      (raised, save) => {
        camera = raised ? "relief" : "plan";
        cameraButtons();
        if (save && !restoring) storeURL();
      },
    );
    restore(true);
  } catch (error) {
    console.error(error);
    $("map-status").textContent =
      "Le plan nécessite WebGL. Les fiches restent accessibles dans l’explorateur.";
  }
  window.addEventListener("popstate", () => restore());
}

init().catch((error) => {
  console.error(error);
  $("map-status").textContent = "L’inventaire local n’a pas pu être ouvert.";
  $("numbers").textContent = "Données indisponibles. Rechargez la page.";
});
