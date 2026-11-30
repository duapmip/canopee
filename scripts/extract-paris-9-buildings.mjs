import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { indexBuildings } from "../src/router.js";

const dir = new URL("../public/data/", import.meta.url);
const read = (file) => readFileSync(new URL(file, dir));
const {
  bounds: [west, south, east, north],
} = JSON.parse(gunzipSync(read("paris-9/atlas.json.gz")));
const { parts } = JSON.parse(read("batis.bin.parts.json"));
const compressed = Array.from({ length: parts }, (_, i) =>
  read("batis.bin.part" + String(i).padStart(3, "0")),
);
const data = gunzipSync(Buffer.concat(compressed));
const buildings = indexBuildings(
  data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
);
// Include at least 180 m around the atlas so neighbours can cast a shadow into it.
const selected = buildings.featuresIn(
  west - 0.0026,
  south - 0.0017,
  east + 0.0026,
  north + 0.0017,
  100000,
);
writeFileSync(
  new URL("paris-9/buildings.json.gz", dir),
  gzipSync(JSON.stringify(selected), { level: 9 }),
);
