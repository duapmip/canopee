import { parisDay, serviceEpoch } from "./cadet-transit.js";

const clock = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
});
const day = 86400000;
function node(tag, cls, value) {
  const el = document.createElement(tag);
  el.className = cls;
  if (value != null) el.textContent = value;
  return el;
}

export function nextAtStation(groups, dates, reports, now, limit = 6) {
  const rows = [],
    covered = new Set();
  for (const [platform, report] of reports) {
    if (now - report.at > 105000) continue;
    for (const visit of report.visits) {
      if (visit.when < now - 20000) continue;
      covered.add(platform + "/" + visit.route);
      rows.push(visit);
    }
  }
  for (const delta of [-1, 0, 1]) {
    const date = parisDay.format(now + delta * day);
    const services = new Set(dates[date]),
      epoch = serviceEpoch(date);
    for (const [platform, route, destination, service, times] of groups) {
      if (covered.has(platform + "/" + route) || !services.has(service))
        continue;
      let count = 0;
      for (const sec of times) {
        const when = epoch + sec * 1000;
        if (when < now || when >= now + day) continue;
        rows.push({ route, destination, when, live: false });
        if (++count === limit) break;
      }
    }
  }
  return rows
    .sort((a, b) => a.when - b.when || Number(b.live) - Number(a.live))
    .slice(0, limit);
}

function row(visit, route, now, first) {
  const li = node("li", first ? "next-visit" : "later-visit");
  const routeName = (route.mode === "metro" ? "M " : "") + route.label;
  const badge = node("b", "route-badge", routeName);
  badge.style.setProperty("--line", route.color);
  const dest = node(
    "span",
    "visit-destination",
    visit.destination || "Direction non renseignée",
  );
  const info = node("div", "visit-info");
  info.append(badge, dest);
  const mins = Math.max(0, Math.ceil((visit.when - now) / 60000));
  const wait = node(
    "time",
    "visit-wait",
    mins === 0 ? "Imminent" : String(mins),
  );
  wait.dateTime = new Date(visit.when).toISOString();
  if (mins) wait.append(node("small", "", " min"));
  const source = node(
    "span",
    "visit-source" + (visit.live ? " is-live" : ""),
    (visit.live ? "Direct" : "Prévu") + " à " + clock.format(visit.when),
  );
  if (first)
    li.append(
      node("span", "visit-kicker", "Prochain passage"),
      wait,
      info,
      source,
    );
  else li.append(info, wait, source);
  return li;
}

export async function stopDepartures(box, stop, pending, signal) {
  const board = node("section", "departure-board");
  const status = node("p", "board-status", "Chargement des passages…");
  const list = node("ol", "visit-list");
  list.setAttribute("aria-label", "Prochains passages");
  status.setAttribute("role", "status");
  board.append(status, list);
  box.append(board);
  let data;
  try {
    data = await pending;
  } catch {
    if (!signal.aborted) status.textContent = "Horaires indisponibles";
    return;
  }
  if (signal.aborted) return;
  const ids = new Set(
    stop.kind === "metro" ? data.stationPlatforms[stop.id] : [stop.id],
  );
  const stations = new Set(
    [...ids].map((id) => data.platforms[id]?.station).filter(Boolean),
  );
  const groups = data.departures.filter(
    ([id, route]) =>
      ids.has(id) ||
      (stations.has(data.platforms[id]?.station) &&
        (stop.kind !== "metro" || data.routes[route].mode === "bus")),
  );
  if (!groups.length) {
    status.textContent = "Horaires indisponibles à cet arrêt";
    return;
  }
  const routes = [...new Set(groups.map((g) => g[1]))].sort((a, b) =>
    data.routes[a].label.localeCompare(data.routes[b].label, "fr", {
      numeric: true,
    }),
  );
  const modes = new Set(routes.map((id) => data.routes[id].mode));
  let mode = modes.has(stop.kind) ? stop.kind : [...modes][0];
  const controls = node("div", "board-controls"),
    choices = node("div", "board-modes");
  const select = node("select", "board-filter");
  select.setAttribute("aria-label", "Filtrer les passages par ligne");
  function setMode(value) {
    mode = value;
    for (const button of choices.children)
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    const visible = routes.filter((id) => data.routes[id].mode === mode);
    select.replaceChildren(
      new Option("Toutes les lignes", ""),
      ...visible.map((id) => new Option("Ligne " + data.routes[id].label, id)),
    );
    select.hidden = visible.length < 2;
  }
  if (modes.size > 1)
    for (const key of ["bus", "metro"]) {
      const button = node("button", "", key === "bus" ? "Bus" : "Métro");
      button.dataset.mode = key;
      button.onclick = () => {
        setMode(key);
        paint();
        refresh();
      };
      choices.append(button);
    }
  setMode(mode);
  select.onchange = () => paint();
  controls.append(choices, select);
  board.prepend(controls);
  const reports = new Map();
  function paint() {
    if (signal.aborted) return;
    const now = Date.now();
    const matching = (route) =>
      data.routes[route]?.mode === mode &&
      (!select.value || select.value === route);
    const visibleReports = new Map(
      [...reports].map(([id, r]) => [
        id,
        { ...r, visits: r.visits.filter((v) => matching(v.route)) },
      ]),
    );
    const visits = nextAtStation(
      groups.filter((g) => matching(g[1])),
      data.dates,
      visibleReports,
      now,
    );
    list.replaceChildren(
      ...visits.map((v, i) => row(v, data.routes[v.route], now, !i)),
    );
    status.hidden = visits.length > 0;
    status.textContent = data.dates[parisDay.format(now)]
      ? "Aucun passage annoncé"
      : "Horaires indisponibles pour cette date";
  }
  const pendingPlatforms = new Set();
  async function refresh() {
    if (document.hidden || signal.aborted) return;
    const platforms = new Set(
      groups
        .filter(
          (g) =>
            data.routes[g[1]].mode === mode &&
            (!reports.has(g[0]) || Date.now() - reports.get(g[0]).at >= 55000),
        )
        .map((g) => g[0]),
    );
    await Promise.all(
      [...platforms].map(async (id) => {
        if (pendingPlatforms.has(id)) return;
        pendingPlatforms.add(id);
        try {
          const r = await fetch(
            "./api/cadet/passages?" + new URLSearchParams({ stop: id }),
            { signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]) },
          );
          if (r.ok) {
            const { visits } = await r.json();
            if (!signal.aborted && Array.isArray(visits))
              reports.set(id, {
                at: Date.now(),
                visits: visits.filter((v) => data.routes[v.route]),
              });
          }
        } catch {
          /* The dated local timetable remains available. */
        } finally {
          pendingPlatforms.delete(id);
        }
      }),
    );
    paint();
  }
  paint();
  refresh();
  const timer = setInterval(() => {
    if (!document.hidden) paint();
  }, 10000);
  const poll = setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh, { signal });
  signal.addEventListener(
    "abort",
    () => {
      clearInterval(timer);
      clearInterval(poll);
    },
    { once: true },
  );
}
