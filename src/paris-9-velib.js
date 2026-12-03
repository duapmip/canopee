const minute = 60000;
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
const isCount = (n) => Number.isInteger(n) && n >= 0;
const time = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
});

export function bikeReading(station, now = Date.now()) {
  const age = now - (station?.reported || 0) * 1000;
  if (!station?.reported || age < -minute || age >= 60 * minute) return null;
  const bikes =
    station.installed === false || station.renting === false
      ? "Fermée"
      : station.renting === true && isCount(station.bikes)
        ? station.bikes
        : null;
  const docks =
    station.installed === false || station.returning === false
      ? "Fermé"
      : station.returning === true && isCount(station.docks)
        ? station.docks
        : null;
  const rent = isCount(bikes)
    ? plural(bikes, "vélo", "vélos")
    : bikes
      ? "Location fermée"
      : "";
  const park = isCount(docks)
    ? plural(docks, "place libre", "places libres") +
      (isCount(station.capacity) ? " sur " + station.capacity : "")
    : docks
      ? "Retour fermé"
      : "";
  const labels = [rent, park].filter(Boolean);
  if (labels.length && age >= 15 * minute)
    labels.push("à " + time.format(station.reported * 1000));
  return { bikes, docks, label: labels.join("\n") };
}

export function velibLayer(map, facilities, redraw) {
  const stations = facilities.features.filter(
    (f) => f.properties.kind === "velib",
  );
  let reports = {},
    request,
    timer,
    enabled = false,
    failed = false,
    selected;
  function paint() {
    const now = Date.now();
    for (const { properties: p } of stations)
      p.availability = bikeReading(reports[p.id], now)?.label || "";
    redraw();
    if (selected) render(selected);
  }
  async function refresh() {
    if (!enabled || document.hidden || request) return;
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch("/api/paris-9/velib", {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]),
      });
      if (!response.ok) throw Error();
      const { stations } = await response.json();
      if (!stations || typeof stations !== "object") throw Error();
      if (!controller.signal.aborted) {
        reports = stations;
        failed = false;
      }
    } catch {
      if (!controller.signal.aborted) failed = true;
    } finally {
      if (request === controller) {
        request = undefined;
        if (enabled && !controller.signal.aborted) paint();
      }
    }
  }
  function stop() {
    clearInterval(timer);
    request?.abort();
    request = undefined;
  }
  function sync() {
    stop();
    if (!enabled || document.hidden) return;
    paint();
    refresh();
    timer = setInterval(refresh, minute);
  }
  function render({ properties: p, box }) {
    const station = reports[p.id],
      reading = bikeReading(station),
      capacity = station?.capacity ?? p.capacity;
    const heading = document.createElement("strong"),
      kind = document.createElement("small");
    heading.className = "stop-name";
    heading.textContent = p.name;
    kind.textContent = "Station Vélib’";
    const metrics = document.createElement("dl");
    for (const [label, value] of [
      ["Vélos à louer", reading?.bikes],
      ["Places libres", reading?.docks],
    ]) {
      const column = document.createElement("div"),
        name = document.createElement("dt"),
        amount = document.createElement("dd");
      name.textContent =
        typeof value === "string"
          ? label === "Vélos à louer"
            ? "Location fermée"
            : "Retour fermé"
          : label;
      amount.textContent = isCount(value) ? String(value) : "—";
      column.append(name, amount);
      metrics.append(column);
    }
    const total = document.createElement("p"),
      stamp = document.createElement("small");
    total.textContent = isCount(capacity)
      ? "Capacité totale de " + plural(capacity, "place", "places")
      : "Capacité inconnue";
    if (station?.reported) {
      const date = new Date(station.reported * 1000);
      const old = !reading;
      const minutesAgo = Math.max(
        0,
        Math.floor((Date.now() - date.getTime()) / minute),
      );
      const day = old
        ? new Intl.DateTimeFormat("fr-FR", {
            timeZone: "Europe/Paris",
            day: "numeric",
            month: "short",
          }).format(date) + " à "
        : "";
      stamp.textContent =
        (old ? "Relevé ancien du " : "Relevé à ") +
        day +
        time.format(date) +
        (reading && minutesAgo >= 15
          ? " (il y a " + minutesAgo + " min)"
          : "") +
        (failed ? " (actualisation indisponible)" : "");
    } else
      stamp.textContent =
        request && !failed
          ? "Chargement des disponibilités…"
          : "Disponibilités indisponibles";
    box.className = "velib-card";
    box.replaceChildren(kind, heading, metrics, total, stamp);
  }
  document.addEventListener("visibilitychange", sync);
  map.once("remove", () => {
    enabled = false;
    stop();
    document.removeEventListener("visibilitychange", sync);
  });
  return {
    display(on) {
      if (on !== enabled) {
        enabled = on;
        sync();
      }
    },
    open(properties, box) {
      selected = { properties, box };
      render(selected);
    },
    close() {
      selected = undefined;
    },
  };
}
