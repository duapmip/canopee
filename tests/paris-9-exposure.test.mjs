import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { halfHours, sampleCell, simulate } from "../src/paris-9-exposure.js";
import { summerSun } from "../src/paris-9-trees.js";

const read = (file) =>
  readFileSync(new URL("../public/data/paris-9/" + file, import.meta.url));
const meta = JSON.parse(read("exposure.json"));
const buf = gunzipSync(read("exposure.bin.gz"));
const fields = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
test("The published pedestrian grid matches its footprint, cumulative areas and ranked sample points", () => {
  assert.equal(fields.length, 2 * meta.width * meta.height);
  let cells = 0,
    sunny = 0;
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === 65535) continue;
    assert.ok(fields[i] < 2 ** 15 && fields[i + 1] < 2 ** 12);
    cells++;
    if (halfHours(fields[i + 1]) >= 8) sunny++;
  }
  assert.equal(cells, meta.cells);
  assert.equal(sunny * meta.step ** 2, meta.sunnyArea);
  for (const entry of meta.ranked) {
    const i = sampleCell(meta, entry.point);
    assert.ok(
      i >= 0 && fields[2 * i] !== 65535 && halfHours(fields[2 * i + 1]) >= 8,
    );
  }
  assert.notEqual(summerSun(12.25).azimuth, summerSun(12.75).azimuth);
});

test("Shade trials count newly shaded sidewalk at the selected hour and exclude buildings and existing shade", () => {
  const point = meta.ranked[0].point;
  for (const kind of ["arbre", "voile"]) {
    const trial = simulate(meta, fields, point, 16, kind);
    assert.ok(trial.area > 0);
    assert.equal(trial.area, trial.cells.length * 4);
    for (const cell of trial.cells) {
      const [a, , b] = cell.geometry.coordinates[0];
      const i = sampleCell(meta, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      assert.ok(fields[2 * i] !== 65535 && fields[2 * i] & (1 << 9));
    }
    const blocked = new Uint16Array(fields.length);
    assert.equal(simulate(meta, blocked, point, 16, kind).area, 0);
    blocked.fill(65535);
    assert.equal(simulate(meta, blocked, point, 16, kind).area, 0);
    assert.notDeepEqual(
      simulate(meta, fields, point, 9, kind).outline,
      simulate(meta, fields, point, 19, kind).outline,
    );
  }
});
