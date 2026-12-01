/** Fiches municipales dont le nom latin correspond au nom d’inventaire, cultivar compris. */
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";

const dir = new URL("../public/data/paris-9/", import.meta.url);
const atlas = JSON.parse(
  gunzipSync(await readFile(new URL("atlas.json.gz", dir))),
);
const dataset = "fiches-essences-du-guide-des-essences-de-paris";
const api = new URL(
  `https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/${dataset}/exports/json`,
);
api.searchParams.set(
  "select",
  "nom_latin,type_de_port,type_de_feuillage,nom_fichier_pdf_associe",
);
const res = await fetch(api);
if (!res.ok) throw new Error("Guide des essences indisponible : " + res.status);
const rows = await res.json();
const key = (s) =>
  s
    .trim()
    .toLowerCase()
    .replaceAll("×", "x")
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ");
const guide = new Map();
for (const row of rows) {
  const latin = key(row.nom_latin);
  // A homonym in the guide would need manual disambiguation.
  guide.set(latin, guide.has(latin) ? null : row);
}
const profiles = {};
for (const { properties: p } of atlas.trees) {
  if (!p.species || p.species === "sp.") continue;
  const latin = [p.genus, p.species, p.cultivar].filter(Boolean).join(" ");
  const row = guide.get(key(latin));
  if (!row) continue;
  profiles[latin] = {
    shape: row.type_de_port
      ?.replace("Ovoide", "Ovoïde")
      .replace("Etalé", "Étalé"),
    foliage: row.type_de_feuillage,
    pdf: row.nom_fichier_pdf_associe?.url,
  };
}
if (!Object.keys(profiles).length)
  throw new Error("Aucun taxon rapproché du guide.");
await writeFile(
  new URL("essences.json.gz", dir),
  gzipSync(JSON.stringify(profiles)),
);
console.log(
  Object.keys(profiles).length + " noms botaniques rapprochés du guide.",
);
