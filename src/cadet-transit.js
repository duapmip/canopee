export const parisDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const parisClock = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayMs = 86400000;

// GTFS defines day zero as local noon minus 12 hours, including on DST transitions.
export function serviceEpoch(day) {
  const utcNoon = Date.parse(day + "T12:00:00Z");
  const hour = Number(parisClock.format(utcNoon).slice(0, 2));
  return utcNoon - hour * 3600000;
}
export function scheduled(data, route, stop, now) {
  const visits = [];
  for (const delta of [-1, 0, 1]) {
    const day = parisDay.format(now + delta * dayMs);
    const services = new Set(data.dates[day]);
    const start = serviceEpoch(day);
    for (const [platform, id, destination, service, times] of data.departures) {
      if (platform !== stop || id !== route || !services.has(service)) continue;
      for (const seconds of times) {
        const when = start + seconds * 1000;
        if (when >= now && when < now + dayMs)
          visits.push({ when, destination });
      }
    }
  }
  return visits.sort((a, b) => a.when - b.when);
}
const sourceLabel = (live) =>
  live ? "Temps réel · IDFM" : "Horaires prévus · IDFM";

function watchPassages(data, selection, render, signal) {
  let visits = [],
    stamp = 0,
    revision = 0;
  function paint() {
    const { route, platform } = selection(),
      now = Date.now();
    const predictions =
      now - stamp < 105000 ? visits.filter((v) => v.when > now - 20000) : [];
    const live = predictions.length > 0;
    const rows = (
      live ? predictions : scheduled(data, route, platform, now)
    ).slice(0, 3);
    render(rows, live, now);
  }
  async function refresh(clear = false) {
    const n = ++revision,
      { route, platform } = selection();
    if (clear) {
      visits = [];
      paint();
    }
    try {
      const timeout = AbortSignal.timeout(8500);
      const response = await fetch(
        "./api/cadet/passages?" +
          new URLSearchParams({ stop: platform, ligne: route }),
        { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
      );
      const result = response.ok ? await response.json() : {};
      if (signal?.aborted || n !== revision) return;
      visits = result.status === "live" ? result.visits : [];
      stamp = Date.now();
    } catch {
      if (signal?.aborted || n !== revision) return;
      visits = [];
    }
    paint();
  }
  const timer = setInterval(() => {
    if (!document.hidden) paint();
  }, 10000);
  const poll = setInterval(() => {
    if (!document.hidden) refresh();
  }, 65000);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) refresh();
    },
    { signal },
  );
  signal?.addEventListener(
    "abort",
    () => {
      clearInterval(timer);
      clearInterval(poll);
    },
    { once: true },
  );
  return () => refresh(true);
}
export function mountDepartures(data, onLine) {
  const el = (id) => document.getElementById(id);
  const selector = el("line"),
    platform = el("platform"),
    mode = el("passage-mode"),
    list = el("arrivals");
  for (const [id, r] of Object.entries(data.routes).sort(
    (a, b) => a[1].mode.localeCompare(b[1].mode) || +a[1].label - +b[1].label,
  )) {
    selector.add(
      new Option((r.mode === "metro" ? "Métro " : "Bus ") + r.label, id),
    );
  }
  selector.value = "IDFM:C02244";
  const refresh = watchPassages(
    data,
    () => ({ route: selector.value, platform: platform.value }),
    (rows, direct, now) => {
      mode.textContent = sourceLabel(direct);
      list.replaceChildren(
        ...rows.map(({ when, destination }) => {
          const li = document.createElement("li"),
            wait = document.createElement("b"),
            time = document.createElement("time");
          const mins = Math.max(0, Math.ceil((when - now) / 60000));
          wait.textContent = mins === 0 ? "À l’arrêt" : mins + " min";
          time.textContent = parisClock.format(when);
          li.append(wait, time);
          li.title = destination;
          return li;
        }),
      );
      if (!rows.length)
        list.textContent = data.dates[parisDay.format(now)]
          ? "Aucun passage annoncé"
          : "Horaires à actualiser";
      el("destination").textContent = rows[0]?.destination
        ? "→ " + rows[0].destination
        : "";
      onLine(selector.value, platform.value, rows[0], direct);
    },
  );
  function changeLine() {
    const groups = data.departures.filter((g) => g[1] === selector.value);
    const ids = [...new Set(groups.map((g) => g[0]))];
    platform.replaceChildren();
    for (const id of ids) {
      const dir = [
        ...new Set(groups.filter((g) => g[0] === id).map((g) => g[2])),
      ];
      platform.add(new Option(dir.join(" / "), id));
    }
    el("direction-choice").hidden = ids.length <= 1;
    refresh();
  }
  selector.onchange = changeLine;
  platform.onchange = refresh;
  changeLine();
}
