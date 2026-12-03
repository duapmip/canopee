import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import {
  treeModel,
  projectedTreeShadows,
  summerSun,
} from "../src/paris-9-trees.js";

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

test("The tree mesh dimensions preserve recorded height and trunk circumference", () => {
  for (const height of [0, null, 1, 5, 28]) {
    const tree = {
      properties: { id: "example", h: height, trunk: 80 },
      geometry: { coordinates: [2.34, 48.88] },
    };
    const m = treeModel(tree);
    if (!(height > 0)) {
      assert.equal(m, null);
      continue;
    }
    assert.equal(m.z + m.rz, height);
    assert.ok(m.z - m.rz >= 0);
    assert.equal(m.trunkRadius, 0.8 / (2 * Math.PI));
  }
});

test("An aerial match supplies oriented widths to the same crown used for its ground shadow", () => {
  const tree = {
    properties: { id: "example", h: 12, trunk: 70 },
    geometry: { coordinates: [2.34, 48.88] },
  };
  const match = { a: 5, b: 2, angle: Math.PI / 2, h: 12, xy: [2.34, 48.88] };
  const model = treeModel(tree, { example: match });
  assert.equal(model.aerial, true);
  const shadow = (sun) => projectedTreeShadows([model], sun).features;
  const noon = shadow({ altitude: Math.PI / 2, azimuth: 0 });
  assert.deepEqual(
    noon.map((f) => f.properties.part),
    ["tronc", "couronne"],
  );
  const ring = noon[1].geometry.coordinates[0];
  const east = ring.map(
    (p) => (p[0] - model.lon) * 111320 * Math.cos((model.lat * Math.PI) / 180),
  );
  const north = ring.map((p) => (p[1] - model.lat) * 110540);
  assert.ok(
    Math.abs(Math.max(...east) - 2) < 0.001 &&
      Math.abs(Math.max(...north) - 5) < 0.001,
  );
  for (const [hour, sign] of [
    [8, -1],
    [19, 1],
  ]) {
    const r = shadow(summerSun(hour))[1].geometry.coordinates[0].slice(0, -1);
    const centroid = r.reduce((x, p) => x + p[0], 0) / r.length;
    assert.equal(Math.sign(centroid - model.lon), sign);
  }
  assert.equal(shadow({ altitude: -0.1, azimuth: 0 }).length, 0);
  assert.equal(treeModel(tree, { example: { ...match, h: 11 } }).aerial, false);
  assert.equal(
    treeModel(tree, { example: { ...match, xy: [2.35, 48.88] } }).aerial,
    false,
  );
});

test("The historic vegetation cover and individual inventory remain distinct", () => {
  const atlas = local("atlas.json.gz"),
    canopy = local("canopy-2021.json.gz");
  assert.equal(canopy.year, 2021);
  assert.ok(canopy.cover.features.length > 0);
  const accepted = atlas.trees
    .map((f) => treeModel(f, canopy.crowns))
    .filter((m) => m?.aerial);
  assert.equal(accepted.length, Object.keys(canopy.crowns).length);
  assert.ok(accepted.length > 0 && accepted.length < atlas.trees.length);
  for (const m of accepted)
    assert.ok(m.rx >= m.ry && m.ry > 0 && Number.isFinite(m.angle));
});

test("3D garden surfaces stay inside each municipal garden extent in the district frame", () => {
  const atlas = local("atlas.json.gz"),
    ground = local("maquette/park-ground.json.gz");
  assert.deepEqual(
    new Set(ground.map((p) => p.park)),
    new Set(atlas.parks.map((f) => f.properties.id)),
  );
  const rad = Math.PI / 180,
    scale = 6371008.8 * Math.cos(48.877 * rad),
    merc = (deg) => Math.asinh(Math.tan(deg * rad));
  for (const park of ground) {
    const feature = atlas.parks.find((f) => f.properties.id === park.park);
    const pts = feature.geometry.coordinates.flat(
      feature.geometry.type === "Polygon" ? 1 : 2,
    );
    const xs = pts.map(([lon]) => (lon - 2.338) * rad * scale),
      ys = pts.map(([, lat]) => (merc(lat) - merc(48.877)) * scale);
    const w = Math.min(...xs) - 0.25,
      e = Math.max(...xs) + 0.25,
      s = Math.min(...ys) - 0.25,
      n = Math.max(...ys) + 0.25;
    assert.ok(park.surfaces.length);
    for (const [, rings] of park.surfaces)
      for (const ring of rings) {
        assert.ok(ring.length >= 3);
        for (const [x, y] of ring)
          assert.ok(x / 10 >= w && x / 10 <= e && y / 10 >= s && y / 10 <= n);
      }
  }
  assert.ok(ground.find((p) => p.park === "111").paths.length > 0);
  const montholon = new Set(
    ground.find((p) => p.park === "109").surfaces.map(([kind]) => kind),
  );
  for (const kind of ["bed", "play", "pitch", "base"])
    assert.ok(montholon.has(kind));
});
