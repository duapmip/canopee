import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { treeVolumes } from "../src/paris-9-trees.js";

const local = (file) =>
  JSON.parse(
    gunzipSync(
      readFileSync(new URL("../public/data/paris-9/" + file, import.meta.url)),
    ),
  );

test("Each local tree links to the atlas geometry used for its place and path information", () => {
  const atlas = local("atlas.json.gz");
  const groups = ["parks", "streets", "quarters"];
  const ids = Object.fromEntries(
    groups.map((k) => [k, new Set(atlas[k].map((f) => f.properties.id))]),
  );
  const parksWithPaths = new Set(atlas.paths.map((f) => f.properties.park));
  assert.equal(ids.quarters.size, 4);
  assert.ok(
    ids.parks.has("11834"),
    "Valeyre is a shared garden in the mairie’s list",
  );
  assert.equal(
    new Set(atlas.trees.map((f) => f.properties.id)).size,
    atlas.trees.length,
  );
  for (const { properties: tree } of atlas.trees) {
    for (const k of groups) assert.ok(tree[k].every((id) => ids[k].has(id)));
    assert.ok(tree.quarters.length > 0);
    if (tree.surface === "parks") assert.ok(tree.parks.length > 0);
    if (tree.pathMeters != null) {
      assert.ok(tree.pathMeters >= 0);
      assert.ok(tree.parks.some((id) => parksWithPaths.has(id)));
    }
  }
});

test("The model preserves measured height, including short trees, and skips absent heights", () => {
  for (const height of [0, null, 1, 5, 28]) {
    const tree = {
      properties: { id: "example", h: height, trunk: 80 },
      geometry: { coordinates: [2.34, 48.88] },
    };
    const bands = treeVolumes([tree]).features;
    if (height == null || height === 0) {
      assert.equal(bands.length, 0);
    } else {
      assert.equal(Math.max(...bands.map((f) => f.properties.top)), height);
      assert.ok(
        bands.every(
          (f) => f.properties.base >= 0 && f.properties.base < f.properties.top,
        ),
      );
    }
  }
});
