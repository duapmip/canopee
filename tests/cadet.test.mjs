import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createRelief } from "../src/paris-9-relief.js";
import { treeModel } from "../src/paris-9-trees.js";
import { sunPosition } from "../src/sun.js";

const read = (file) =>
  readFileSync(new URL("../public/data/cadet/" + file, import.meta.url));
const site = JSON.parse(gunzipSync(read("site.json.gz")));

test("The pavement photo pair retains the capture time, position and local image", () => {
  const formatter = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  assert.deepEqual(
    site.observations.map((p) => formatter.format(new Date(p.utc))),
    ["14:16:22", "11:12:35"],
  );
  const [a, b] = site.observations.map((p) => p.xy);
  const distance = Math.hypot(
    (a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180),
    (a[1] - b[1]) * 111320,
  );
  assert.ok(distance < 2);
  for (const photo of site.observations) {
    assert.equal(read(photo.file).readUInt16BE(0), 0xffd8);
  }
});

test("The two July examples use the actual geometry and the Paris time offset", () => {
  const point = site.places.trottoir;
  const trees = site.trees
    .map((f) => treeModel(f, site.crowns))
    .filter(Boolean);
  const comparisons = [
    [new Date(site.observations[0].utc), ["soleil", "soleil"]],
    [new Date("2024-07-17T11:30:00+02:00"), ["soleil", "bâti"]],
  ];
  for (const [instant, expected] of comparisons) {
    const sun = sunPosition(instant, point[1], point[0]);
    const states = [site.base, site.fine].map((buildings) =>
      createRelief(null, buildings, trees, sun, true).sunlightAt(point),
    );
    assert.deepEqual(states, expected);
  }
});
