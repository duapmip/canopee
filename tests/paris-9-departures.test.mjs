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

test("Each line keeps its own departures when another has a fresh prediction", async () => {
  const { nextByLine } = await import("../src/paris-9-board.js");
  const now = Date.parse("2026-12-01T10:00:00+01:00");
  const groups = [
    ["A", "26", "Nation", "s", [36015, 36500]],
    ["B", "43", "Nord", "s", [36080]],
    ["C", "45", "Asie", "s", [36060]],
  ];
  const reports = new Map([
    [
      "A",
      {
        at: now,
        visits: [
          {
            when: now + 120000,
            route: "26",
            live: true,
            destination: "Nation",
          },
        ],
      },
    ],
    [
      "C",
      {
        at: now - 110000,
        visits: [{ when: now + 1200, route: "45", live: true }],
      },
    ],
  ]);
  const lines = nextByLine(groups, { "2026-12-01": ["s"] }, reports, now);
  const visits = (id, destination) =>
    lines
      .get(id)
      .get(destination)
      .visits.map((v) => [v.when, v.live]);
  assert.deepEqual(visits("26", "nation"), [
    [now + 120000, true],
    [now + 500000, false],
  ]);
  assert.deepEqual(visits("43", "nord"), [[now + 80000, false]]);
  assert.deepEqual(visits("45", "asie"), [[now + 60000, false]]);
});
test("Estimated vehicles follow their segment, bus and metro filters and the operating day across midnight", async () => {
  const { prepareTraffic } = await import("../src/paris-9-traffic.js");
  const p = prepareTraffic({
    segments: [
      [
        [2, 48],
        [2.001, 48],
        [2.001, 48.001],
      ],
    ],
    segmentStops: [["origin", "next"]],
    stopNames: { origin: "Cadet", next: "Le Peletier" },
    routes: {
      A: { mode: "bus", label: "45" },
      B: { mode: "metro", label: "7" },
    },
    dates: { "2026-12-01": ["s"] },
    events: [
      ["A", "s", 0, "Nord", 100, [86400]],
      ["B", "s", 0, "Sud", 100, [86400]],
    ],
  });
  const now = Date.parse("2026-12-02T00:00:50+01:00");
  const found = p(now, "tous", true).features;
  assert.equal(found.length, 2);
  assert.deepEqual(
    [
      found[0].properties.from,
      found[0].properties.to,
      found[0].properties.platform,
      found[0].properties.atStop,
    ],
    ["Cadet", "Le Peletier", "next", false],
  );
  assert.equal(found[0].properties.scheduledArrival, now + 50000);
  assert.equal(found[0].geometry.coordinates[0], 2.001);
  assert.ok(found[0].geometry.coordinates[1] > 48);
  assert.equal(p(now, "", true).features[0].properties.mode, "metro");
  assert.equal(p(now, "A", false).features.length, 1);
  assert.equal(p(now + 50000, "tous", true).features.length, 0);
});

test("An estimated train stays on the platform throughout its GTFS dwell", async () => {
  const { prepareTraffic } = await import("../src/paris-9-traffic.js");
  const point = [2.343, 48.876];
  const vehicles = prepareTraffic({
    segments: [[point, point]],
    segmentStops: [["cadet", "cadet"]],
    stopNames: { cadet: "Cadet" },
    routes: { R: { mode: "metro", label: "7" } },
    dates: { "2026-12-01": ["s"] },
    events: [["R", "s", 0, "Villejuif", 25, [36000]]],
  });
  const now = Date.parse("2026-12-01T10:00:15+01:00");
  assert.deepEqual(
    vehicles(now, "", true).features[0].geometry.coordinates,
    point,
  );
  assert.equal(vehicles(now, "", true).features[0].properties.atStop, true);
  assert.equal(vehicles(now + 10000, "", true).features.length, 0);
});

test("Cadet boards use the clicked pole or station entrance, including every served métro platform", async () => {
  const { departuresForStop } = await import("../src/paris-9-board.js");
  const table = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL("../public/data/paris-9/horaires.json.gz", import.meta.url),
      ),
    ),
  );
  const routes = (kind, id) =>
    [
      ...new Set(
        departuresForStop(table, { kind, id }).map(
          (g) => table.routes[g[1]].label,
        ),
      ),
    ].sort();
  assert.deepEqual(routes("bus", "IDFM:8421"), ["45"]);
  assert.deepEqual(routes("bus", "IDFM:26762"), ["26", "43"]);
  assert.deepEqual(routes("metro", "50148093"), ["7"]);
  assert.ok(
    new Set(
      departuresForStop(table, { kind: "metro", id: "50148093" }).map(
        (g) => g[0],
      ),
    ).size >= 2,
  );
});

test("Chaussée d’Antin uses one station and both metro lines across its eight physical access points", async () => {
  const { groupMetroEntrances } = await import(
    "../src/paris-9-station-symbols.js"
  );
  const { departuresForStop } = await import("../src/paris-9-board.js");
  const read = (name) =>
    JSON.parse(
      gunzipSync(
        readFileSync(
          new URL(
            "../public/data/paris-9/" + name + ".json.gz",
            import.meta.url,
          ),
        ),
      ),
    );
  const { facilities } = read("mobilites"),
    table = read("horaires");
  const locations = JSON.parse(
    readFileSync(new URL("../public/data/stations.json", import.meta.url)),
  ).features;
  const entrances = facilities.features.filter(
    (f) => f.properties.kind === "metro",
  );
  const groups = groupMetroEntrances(entrances, locations);
  const station = groups.find((f) => f.properties.id === "metro-73689");
  assert.equal(station.properties.accessIds.length, 8);
  assert.deepEqual(
    station.geometry,
    locations.find((f) => f.properties.id === "73689").geometry,
  );
  const rows = departuresForStop(table, station.properties);
  assert.deepEqual(
    [...new Set(rows.map((r) => table.routes[r[1]].label))].sort(),
    ["7", "9"],
  );
  assert.equal(
    rows.length,
    departuresForStop(
      table,
      entrances.find((f) => f.properties.id === "50148095").properties,
    ).length,
  );
  assert.deepEqual(
    new Set(groups.flatMap((g) => g.properties.accessIds)),
    new Set(entrances.map((f) => f.properties.id)),
  );
});

test("A busy métro branch cannot crowd out a second branch or a less frequent line", async () => {
  const { nextByLine } = await import("../src/paris-9-board.js");
  const now = Date.parse("2026-12-01T10:00:00+01:00");
  const groups = [
    ["P", "7", "Villejuif - Louis Aragon", "s", [36060, 36180, 36300, 36540]],
    ["P", "7", "Mairie d’Ivry", "s", [36120, 36420]],
    ["Q", "9", "Pont de Sèvres", "s", [36840]],
  ];
  const reports = new Map([
    [
      "P",
      {
        at: now,
        visits: [
          {
            route: "7",
            destination: "Villejuif-Louis Aragon",
            when: now + 90000,
            live: true,
          },
          {
            route: "7",
            destination: "Villejuif-Louis Aragon",
            when: now + 200000,
            live: true,
          },
        ],
      },
    ],
  ]);
  const lines = nextByLine(groups, { "2026-12-01": ["s"] }, reports, now);
  assert.deepEqual([...lines.get("7").keys()].sort(), [
    "mairiedivry",
    "villejuiflouisaragon",
  ]);
  assert.deepEqual(
    lines
      .get("7")
      .get("mairiedivry")
      .visits.map((v) => v.when),
    [now + 120000, now + 420000],
  );
  assert.ok(
    lines
      .get("7")
      .get("villejuiflouisaragon")
      .visits.every((v) => v.live),
  );
  assert.equal(lines.get("9").get("pontdesevres").visits.length, 1);
});

test("A temporary terminus at a bus pole supersedes its incompatible static direction while the prediction is fresh", async () => {
  const { nextByLine } = await import("../src/paris-9-board.js");
  const now = Date.parse("2026-12-01T10:00:00+01:00");
  const groups = [["P", "26", "Gare Saint-Lazare", "s", [36060, 36700]]];
  const reports = new Map([
    [
      "P",
      {
        at: now,
        visits: [
          {
            route: "26",
            destination: "Nation - Trône",
            when: now + 120000,
            live: true,
          },
        ],
      },
    ],
  ]);
  const dates = { "2026-12-01": ["s"] };
  assert.deepEqual(
    [...nextByLine(groups, dates, reports, now).get("26").keys()],
    ["nationtrone"],
  );
  assert.deepEqual(
    [
      ...nextByLine(groups, dates, reports, now + 106000)
        .get("26")
        .keys(),
    ],
    ["garesaintlazare"],
  );
});
