import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { parseVisits } from "../scripts/cadet-departures.mjs";
import { scheduled } from "../src/cadet-transit.js";

test("A service running after midnight retains its original operating day", () => {
  const data = {
    dates: { "2026-12-01": ["weekday"] },
    departures: [["S", "R", "terminus", "weekday", [25 * 3600 + 5 * 60]]],
  };
  const now = Date.parse("2026-12-02T01:00:00+01:00");
  assert.deepEqual(scheduled(data, "R", "S", now), [
    { when: now + 5 * 60000, destination: "terminus" },
  ]);
  assert.deepEqual(scheduled(data, "R", "S", now + 86400000), []);
});

test("Only recent, monitored, uncancelled visits for the selected line are live", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  const visit = (line, mins, stamp, status) => ({
    RecordedAtTime: new Date(now - stamp * 60000).toISOString(),
    MonitoredVehicleJourney: {
      LineRef: { value: line },
      DestinationName: [{ value: "Cadet" }],
      MonitoredCall: {
        DepartureStatus: status,
        ExpectedDepartureTime: new Date(now + mins * 60000).toISOString(),
      },
    },
  });
  const payload = {
    Siri: {
      ServiceDelivery: {
        StopMonitoringDelivery: [
          {
            MonitoredStopVisit: [
              visit("45", 4, 1),
              visit("43", 1, 1),
              visit("45", 3, 6),
              visit("45", 5, 0, "cancelled"),
            ],
          },
        ],
      },
    },
  };
  assert.deepEqual(parseVisits(payload, "45", now), [
    { when: now + 240000, destination: "Cadet" },
  ]);
});

test("Every displayed Cadet platform has an operating calendar and exists in the district timetable", () => {
  const read = (name) =>
    JSON.parse(
      gunzipSync(
        readFileSync(new URL("../public/data/" + name, import.meta.url)),
      ),
    );
  const cadet = read("cadet/transports.json.gz"),
    district = read("paris-9/horaires.json.gz");
  const dates = new Set(Object.values(cadet.dates).flat());
  const platforms = new Set(
    district.departures.map((row) => row[0] + "/" + row[1]),
  );
  for (const [stop, line, , service] of cadet.departures) {
    assert.ok(platforms.has(stop + "/" + line));
    assert.ok(dates.has(service));
  }
  assert.equal(Object.keys(cadet.routes).length, 6);
});
