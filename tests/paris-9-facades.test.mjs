import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

for (const sector of ["cadet", "paris-9"]) {
  test(
    "Photographs align with building heights and link to their panoramas in " +
      sector,
    () => {
      const directory = new URL(
        "../public/data/" + sector + "/",
        import.meta.url,
      );
      const read = (file) =>
        JSON.parse(gunzipSync(readFileSync(new URL(file, directory))));
      const survey = read("facades.json.gz");
      const buildings =
        sector === "cadet"
          ? read("site.json.gz").fine
          : read("buildings.json.gz");
      for (const path of survey.textures) {
        for (const file of [path, path.replace(".webp", "-preview.webp")]) {
          assert.equal(
            readFileSync(new URL(file, directory)).toString("ascii", 8, 12),
            "WEBP",
          );
        }
      }
      for (const f of survey.faces) {
        assert.ok(survey.textures[f.page]);
        const [l, b, r, t] = f.uv;
        assert.ok(0 <= l && l < r && r <= 1 && 0 <= b && b < t && t <= 1);
        const volume = buildings.features[f.building];
        assert.deepEqual(f.z, [
          volume.properties.base ?? 0,
          volume.properties.h,
        ]);
        const polygons =
          volume.geometry.type === "Polygon"
            ? [volume.geometry.coordinates]
            : volume.geometry.coordinates;
        for (const ll of [f.a, f.b])
          assert.ok(
            polygons.some((poly) =>
              poly[0].some(
                ([x, y]) =>
                  Math.hypot((ll[0] - x) * 73000, (ll[1] - y) * 111000) < 0.3,
              ),
            ),
          );
        assert.ok(
          f.photos.length >= 1 &&
            f.photos.every(
              (id) => survey.sources[id]?.author && survey.sources[id]?.seq,
            ),
        );
        for (const [x, y, x2, y2] of f.openings)
          assert.ok(0 < x && x < x2 && x2 < 1 && 0 < y && y < y2 && y2 < 1);
      }
      if (sector === "paris-9") {
        assert.equal(new Set(survey.examples.map((v) => v.name)).size, 4);
        const corner = survey.faces.filter((f) => f.kind === "reconstruction");
        assert.equal(corner.length, 3);
        assert.deepEqual(corner[0].b, corner[1].a);
        assert.deepEqual(corner[1].b, corner[2].a);
        assert.ok(corner.every((f) => f.building === survey.roof.building));
        assert.equal(
          readFileSync(new URL(survey.roof.file, directory)).readUInt16BE(),
          0xffd8,
        );
        assert.equal(new Set(corner[2].photos).size, 3);
        for (const f of corner) {
          assert.ok(
            f.projections.every(
              ([l, d, r, u, depth]) =>
                l >= 0 &&
                l < r &&
                r <= 1 &&
                d >= 0 &&
                d < u &&
                u <= 1 &&
                depth > 0,
            ),
          );
          assert.ok(f.photos.every((id) => survey.sources[id].license));
        }
      }
    },
  );
}

test("district wall textures retain matching sources and evidence at every level of detail", () => {
  const directory = new URL(
    "../public/data/paris-9/maquette/",
    import.meta.url,
  );
  const read = (path) =>
    JSON.parse(gunzipSync(readFileSync(new URL(path, directory))));
  const { walls, shots, sources, periods, authored, counts } =
    read("walls.json.gz");
  const { faces, textures, sources: panelSources } = read("panels.json.gz");
  assert.ok(walls.length >= counts.walls && counts.modelled > 3500);
  assert.ok(counts.restored > 150 && counts.multiview >= counts.restored);
  assert.equal(new Set(authored).size, 6);
  assert.equal(faces.filter((f) => f.kind === "reconstruction").length, 6);
  assert.ok(
    walls.every(
      (w) =>
        w[6] > w[5] &&
        Boolean(periods[w[0]]) &&
        w[10].every((i) => sources[shots[i]]),
    ),
  );
  for (const f of faces) {
    assert.ok(textures[f.page] && f.z[1] > f.z[0]);
    assert.ok(
      f.photos.length >= (f.kind === "photo-band" ? 2 : 1) &&
        f.photos.every(
          (id) => panelSources[id]?.seq && panelSources[id]?.license,
        ),
    );
    const [l, b, r, t] = f.uv;
    assert.ok(0 <= l && l < r && r <= 1 && 0 <= b && b < t && t <= 1);
  }
  for (const file of textures) {
    for (const name of [file, file.replace(".webp", "-preview.webp")])
      assert.equal(
        readFileSync(new URL(name, directory)).toString("ascii", 8, 12),
        "WEBP",
      );
  }
});

test("roof tiles contain indexed relief in metres and the Faubourg roof rises above the cornice", () => {
  const directory = new URL(
    "../public/data/paris-9/maquette/",
    import.meta.url,
  );
  const manifest = JSON.parse(readFileSync(new URL("roofs.json", directory)));
  const scale = 6371008.8 * Math.cos((48.877 * Math.PI) / 180);
  function xy([lng, lat]) {
    const merc = (lat) => Math.asinh(Math.tan((lat * Math.PI) / 180));
    return [
      (scale * (lng - 2.338) * Math.PI) / 180,
      scale * (merc(lat) - merc(48.877)),
    ];
  }
  const [pilotX, pilotY] = xy([2.341985, 48.87416]);
  let triangles = 0,
    highest = 0;
  for (const group of manifest.groups) {
    const buffer = gunzipSync(
      readFileSync(new URL(group.name + ".bin.gz", directory)),
    );
    const n = buffer.readUInt32LE(0),
      m = buffer.readUInt32LE(4);
    assert.equal(buffer.length, 8 + n * 6 + m * 4);
    assert.equal(m % 3, 0);
    for (let i = 8 + 6 * n; i < buffer.length; i += 4)
      if (buffer.readUInt32LE(i) >= n) assert.fail("Roof index out of bounds");
    for (let i = 8; i < 8 + 6 * n; i += 6) {
      const x = buffer.readInt16LE(i) / 10,
        y = buffer.readInt16LE(i + 2) / 10,
        z = buffer.readInt16LE(i + 4) / 10;
      if (Math.hypot(x - pilotX, y - pilotY) < 3.8)
        highest = Math.max(highest, z);
    }
    triangles += m / 3;
    for (const suffix of [".webp", "-preview.webp"])
      assert.equal(
        readFileSync(new URL(group.name + suffix, directory)).toString(
          "ascii",
          8,
          12,
        ),
        "WEBP",
      );
  }
  assert.ok(manifest.measured.includes(2389));
  assert.ok(manifest.planar.includes(2389));
  const pilot = manifest.groups.find((g) =>
    g.triangleEnds.some(([, owner]) => owner === 2389),
  );
  const k = pilot.triangleEnds.findIndex(([, owner]) => owner === 2389);
  const start = pilot.triangleEnds[k - 1]?.[0] ?? 0;
  const end = pilot.triangleEnds[k][0];
  const finishes = new Set(
    pilot.finishes.map(([a, b, material]) => {
      assert.ok(a >= start && b > a && b <= end);
      return material;
    }),
  );
  for (const material of [4, 5, 6, 7, 8, 10, 11])
    assert.ok(finishes.has(material));
  assert.equal(manifest.triangles, triangles);
  assert.ok(
    highest > 23 && highest < 32,
    "Measured roof height in metres: " + highest,
  );
});

test("Rectified street and landmark photos retain wall coordinates, usable textures and source attribution", () => {
  const directory = new URL(
    "../public/data/paris-9/maquette/",
    import.meta.url,
  );
  const read = (name) =>
    JSON.parse(gunzipSync(readFileSync(new URL(name, directory))));
  const walls = read("walls.json.gz").walls;
  for (const name of [
    "streetviews.json.gz",
    "fronts.json.gz",
    "monuments.json.gz",
  ]) {
    const data = read(name);
    assert.ok(data.examples?.length);
    for (const f of data.faces) {
      assert.equal(walls[f.wall][0], f.building);
      assert.ok(
        f.z[1] > f.z[0] &&
          f.uv.every((v) => Number.isFinite(v) && v >= 0 && v <= 1.000001),
      );
      for (const id of f.photos)
        assert.ok(data.sources[id]?.author && data.sources[id]?.license);
      assert.ok(data.textures[f.page]);
    }
    for (const file of data.textures)
      for (const asset of [file, file.replace(".webp", "-preview.webp")])
        assert.equal(
          readFileSync(new URL(asset, directory)).toString("ascii", 8, 12),
          "WEBP",
        );
  }
  for (const name of [
    "roof-colors.webp",
    "roof-normals.webp",
    "monument-sol-cour.webp",
  ])
    assert.equal(
      readFileSync(new URL(name, directory)).toString("ascii", 8, 12),
      "WEBP",
    );
});

test("a roof ridge keeps its two normals and each triangle keeps its own covering", async () => {
  const { roofGeometryWithCreases } = await import(
    "../src/paris-9-roof-topology.js"
  );
  const vertices = [0, 0, 1, 0, 1, 1, -1, 0, 0, 1, 0, 0];
  const indices = [0, 1, 2, 1, 0, 3];
  for (const style of [
    [10, 10],
    [10, 11],
  ]) {
    const mesh = roofGeometryWithCreases(
      vertices,
      new Float32Array(8),
      indices,
      new Float32Array(16),
      style,
    );
    const id = mesh.index.array,
      normal = mesh.attributes.normal,
      finish = mesh.attributes.roofSurface;
    assert.notEqual(id[0], id[4]);
    assert.ok(normal.getX(id[0]) * normal.getX(id[4]) < 0);
    for (let i = 0; i < 6; i++)
      assert.equal(finish.getX(id[i]), style[Math.floor(i / 3)]);
    mesh.dispose();
  }
});

test("Measured pitch runs remain in their mesh tile and keep the original triangle numbering", () => {
  const dir = new URL("../public/data/paris-9/maquette/", import.meta.url);
  const survey = JSON.parse(
    gunzipSync(readFileSync(new URL("roof-courses.json.gz", dir))),
  );
  const roofs = JSON.parse(readFileSync(new URL("roofs.json", dir)));
  for (const { name, triangleEnds } of roofs.groups) {
    const stream = survey.groups[name];
    assert.equal(stream.length % 3, 0);
    let cursor = 0;
    for (let i = 0; i < stream.length; i += 3) {
      const [skip, length, angle] = [stream[i], stream[i + 1], stream[i + 2]];
      assert.ok(skip >= 0 && length > 0 && angle % 90 > 0 && angle < 360 * 90);
      cursor += skip + length;
    }
    assert.ok(cursor <= triangleEnds.at(-1)[0]);
  }
});

test("Cadastral sections cover each wall exactly once and unknown courtyard material stays identified", () => {
  const dir = new URL("../public/data/paris-9/maquette/", import.meta.url);
  const load = (file) =>
    JSON.parse(gunzipSync(readFileSync(new URL(file, dir))));
  const { sections } = load("frontages.json.gz");
  assert.ok(Object.values(sections).some((cuts) => cuts.length >= 3));
  for (const cuts of Object.values(sections)) {
    let previous = 0;
    for (const [end, parcel] of cuts) {
      assert.ok(end > previous && parcel > 0);
      previous = end;
    }
    assert.equal(previous, 1000);
  }
  const { features } = load("courtyards.json.gz");
  assert.deepEqual(
    new Set(features.map((f) => f.properties.source)),
    new Set(["osm", "ign", "apur"]),
  );
  for (const { properties: p } of features) {
    if (p.source === "ign") {
      assert.equal(p.surface, "indetermine");
      assert.match(p.tone, /^#[a-f0-9]{6}$/);
    }
    if (p.source === "apur") assert.equal(p.surface, "vegetation");
  }
});

test("The street photograph obstructed by a signal is excluded from wall 55357", () => {
  const d = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL(
          "../public/data/paris-9/maquette/streetviews.json.gz",
          import.meta.url,
        ),
      ),
    ),
  );
  const corrected = d.faces.filter((f) => f.wall === 55357);
  assert.equal(corrected.length, 1);
  assert.equal(corrected[0].photos.length, 5);
  assert.ok(d.examples.some((v) => v.name === "Rue Saint-Lazare"));
  assert.ok(
    !d.faces.some(
      (f) =>
        f.wall === 55357 &&
        f.photos.includes("1de401d0-686b-4ae0-9643-42042a833089"),
    ),
  );
});
