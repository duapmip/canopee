import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { treeModel, summerSun } from "../../src/paris-9-trees.js";
const read = (file) =>
  JSON.parse(
    gunzipSync(
      readFileSync(
        new URL("../../public/data/paris-9/" + file, import.meta.url),
      ),
    ),
  );
const { crowns } = read("canopy-2021.json.gz");
const trees = read("atlas.json.gz")
  .trees.map((f) => treeModel(f, crowns))
  .filter(Boolean);
const hours = [
  ...Array.from({ length: 15 }, (_, i) => 7 + i),
  ...Array.from({ length: 12 }, (_, i) => 12.25 + i / 2),
];
process.stdout.write(
  JSON.stringify({
    trees,
    samples: hours.map((hour) => ({ hour, ...summerSun(hour) })),
  }),
);
