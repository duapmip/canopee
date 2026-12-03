import test from "node:test";
import assert from "node:assert/strict";
import { stationAvailability } from "../scripts/paris-9-velib.mjs";
import { bikeReading } from "../src/paris-9-velib.js";

const time = Date.UTC(2026, 11, 3, 10, 0);
const sample = {
  stationCode: "09001",
  num_bikes_available: 0,
  num_docks_available: 13,
  is_installed: 1,
  is_renting: 1,
  is_returning: 1,
  last_reported: time / 1000,
};

test("Vélib’ matches station codes, prefers the current capacity and keeps disabled docks out of the free count", () => {
  const values = stationAvailability(
    [sample, { ...sample, stationCode: "15000" }],
    new Map([["9001", 17]]),
    new Map([["9001", 16]]),
  );
  assert.deepEqual(Object.keys(values), ["9001"]);
  assert.deepEqual(bikeReading(values["9001"], time), {
    bikes: 0,
    docks: 13,
    label: "0 vélos\n13 places libres sur 17",
  });
});

test("An unknown count, a service closure and an old report stay distinct from zero availability", () => {
  const data = stationAvailability(
    [{ ...sample, num_bikes_available: null, is_returning: 0 }],
    new Map(),
    new Map([["9001", 17]]),
  )["9001"];
  assert.equal(data.capacity, 17);
  assert.deepEqual(bikeReading(data, time), {
    bikes: null,
    docks: "Fermé",
    label: "Retour fermé",
  });
  assert.equal(bikeReading(data, time + 61 * 60000), null);
  assert.equal(bikeReading(null, time), null);
});

test("An intermediate reading carries its observation time under the bike symbol", () => {
  const values = stationAvailability(
    [sample],
    new Map(),
    new Map([["9001", 17]]),
  );
  assert.match(
    bikeReading(values["9001"], time + 25 * 60000).label,
    /à 11:00$/,
  );
});
