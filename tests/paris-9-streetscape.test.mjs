import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { leafKinds, treeAppearance } from "../src/paris-9-botany.js";

const directory = new URL("../public/data/paris-9/", import.meta.url);
const bytes = (file) => readFileSync(new URL(file, directory));
const read = (file) => JSON.parse(gunzipSync(bytes(file)));
test("each mapped tree receives a summer foliage model and published high detail models are self-contained", () => {
  const trees = read("atlas.json.gz").trees,
    guide = read("essences.json.gz"),
    survey = read("arbres/silhouettes.json.gz"),
    assets = new Set();
  for (const f of trees) {
    const m = treeAppearance(f, guide, survey);
    assert.ok(leafKinds.includes(m.kind));
    if (m.surveyed) assert.equal(m.profile.length, 36);
    if (m.asset) assets.add(m.asset);
  }
  for (const asset of assets) {
    const glb = bytes("arbres/" + asset + ".glb");
    assert.equal(glb.toString("ascii", 0, 4), "glTF");
    const doc = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    assert.ok(
      doc.meshes.length > 0 &&
        doc.images.every((i) => i.bufferView !== undefined),
    );
  }
  assert.ok(assets.size >= 10);
  const celtis = trees.find(
    (f) => f.properties.genus === "Celtis" && survey.trees[f.properties.id],
  );
  assert.ok(treeAppearance(celtis, guide, survey).surveyed);
  assert.equal(
    treeAppearance(
      { ...celtis, geometry: { coordinates: [2.1, 48.9] } },
      guide,
      survey,
    ).surveyed,
    false,
  );
});
test("surveyed crossings contain individual stripes and the road materials are packaged", () => {
  const layer = read("maquette/streetscape.json.gz");
  assert.ok(layer.counts.road > 600 && layer.counts.crossing > 700);
  const crossings = layer.features.filter(
    (f) => f.properties.surface === "crossing",
  );
  assert.ok(crossings.some((f) => f.geometry.coordinates.length > 6));
  for (const texture of ["road", "paving", "walk", "roof-grain"])
    assert.equal(
      bytes("maquette/" + texture + ".webp").toString("ascii", 8, 12),
      "WEBP",
    );
});
