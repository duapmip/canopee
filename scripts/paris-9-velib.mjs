import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const base =
  "https://velib-metropole-opendata.smovengo.cloud/opendata/Velib_Metropole/";
const code = (station) =>
  String(station.stationCode ?? "").replace(/^0+(?=\d)/, "");
const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
const available = (flag) =>
  flag === undefined || flag === null ? null : flag === 1 || flag === true;

export function stationAvailability(rows, capacities, district) {
  const stations = {};
  for (const row of rows) {
    const id = code(row);
    if (!district.has(id)) continue;
    stations[id] = {
      bikes: count(row.num_bikes_available),
      docks: count(row.num_docks_available),
      capacity: capacities.get(id) ?? district.get(id),
      renting: available(row.is_renting),
      returning: available(row.is_returning),
      installed: available(row.is_installed),
      reported: count(row.last_reported),
    };
  }
  return stations;
}

async function feed(name) {
  const response = await fetch(base + name + ".json", {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Flux Vélib’ indisponible");
  const rows = (await response.json()).data?.stations;
  if (!Array.isArray(rows) || !rows.length) throw Error("Relevé Vélib’ vide");
  return rows;
}

let district,
  capacityUntil = 0,
  capacities = new Map(),
  cached,
  validUntil = 0,
  pending;
async function readAvailability() {
  if (!district) {
    const inventory = JSON.parse(
      gunzipSync(
        readFileSync(
          new URL("../public/data/paris-9/mobilites.json.gz", import.meta.url),
        ),
      ),
    );
    district = new Map(
      inventory.facilities.features
        .filter((f) => f.properties.kind === "velib")
        .map(({ properties: p }) => [p.id, p.capacity]),
    );
  }
  const [rows] = await Promise.all([
    feed("station_status"),
    Date.now() >= capacityUntil &&
      feed("station_information")
        .then((info) => {
          capacities = new Map(
            info
              .filter((s) => district.has(code(s)))
              .map((s) => [code(s), count(s.capacity)]),
          );
          capacityUntil = Date.now() + 3600000;
        })
        .catch(() => {
          capacityUntil = Date.now() + 60000;
        }),
  ]);
  const stations = stationAvailability(rows, capacities, district);
  if (!Object.keys(stations).length)
    throw Error("Stations du 9ᵉ indisponibles");
  cached = { stations };
  validUntil = Date.now() + 45000;
  return cached;
}

export default async function velib(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.statusCode = 405;
    return res.end("{}");
  }
  try {
    let report = cached;
    if (!report || Date.now() >= validUntil) {
      pending ??= readAvailability().finally(() => {
        pending = undefined;
      });
      report = await pending;
    }
    res.setHeader("Cache-Control", "public, max-age=15, s-maxage=45");
    res.end(JSON.stringify(report));
  } catch {
    res.statusCode = 503;
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({ error: "Disponibilités indisponibles" }));
  }
}
