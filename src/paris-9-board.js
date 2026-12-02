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
    covered = new Map();
  for (const [platform, report] of reports) {
    if (now - report.at > 105000) continue;
    for (const visit of report.visits) {
      if (visit.when < now - 20000) continue;
      const key = platform + "/" + visit.route;
      covered.set(key, Math.max(covered.get(key) || 0, visit.when));
      rows.push(visit);
    }
  }
  for (const delta of [-1, 0, 1]) {
    const date = parisDay.format(now + delta * day);
    const services = new Set(dates[date]),
      epoch = serviceEpoch(date);
    for (const [platform, route, destination, service, times] of groups) {
      if (!services.has(service)) continue;
      const predictedUntil = covered.get(platform + "/" + route);

      let count = 0;
      for (const sec of times) {
        const when = epoch + sec * 1000;
        if (
          when < now ||
          when >= now + day ||
          (predictedUntil && when <= predictedUntil + 90000)
        )
          continue;
        rows.push({ route, destination, when, live: false });
        if (++count === limit) break;
      }
    }
  }
  return rows
    .sort((a, b) => a.when - b.when || Number(b.live) - Number(a.live))
    .slice(0, limit);
}

export function departuresForStop(data, stop) {
  const ids = new Set(
    stop.kind === "metro" ? data.stationPlatforms[stop.id] : [stop.id],
  );
  return data.departures.filter(
    ([id, route]) => ids.has(id) && data.routes[route]?.mode === stop.kind,
  );
}

function lineBadge(route) {
  const el = node("b", "route-badge " + route.mode, route.label);
  const rgb = route.color
    .match(/[a-f0-9]{2}/gi)
    ?.map((x) => parseInt(x, 16) / 255);
  const linear = rgb?.map((x) =>
    x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4,
  );
  const light =
    linear &&
    0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] > 0.18;
  el.style.backgroundColor = route.color;
  el.style.color = light ? "#101923" : "#fff";
  el.setAttribute(
    "aria-label",
    (route.mode === "metro" ? "Métro " : "Bus ") + route.label,
  );
  return el;
}

function row(visit, route, now, first) {
  const li = node("li", first ? "next-visit" : "later-visit");
  const dest = node(
    "span",
    "visit-destination",
    visit.destination
      ? "Vers " + visit.destination
      : "Direction non renseignée",
  );
  const info = node("div", "visit-info");
  info.append(lineBadge(route), dest);
  const mins = Math.max(0, Math.ceil((visit.when - now) / 60000));
  const wait = node("time", "visit-wait", mins ? String(mins) : "Imminent");
  wait.dateTime = new Date(visit.when).toISOString();
  if (mins) wait.append(node("small", "", " min"));
  const source = node(
    "span",
    "visit-source" + (visit.live ? " is-live" : ""),
    (visit.live ? "Temps réel" : "Horaire prévu") +
      " à " +
      clock.format(visit.when),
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

export async function stopDepartures(
  box,
  stop,
  pending,
  signal,
  nearby = [],
  locate,
) {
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
  const groups = departuresForStop(data, stop);
  const routes = [...new Set(groups.map((g) => g[1]))].sort((a, b) =>
    data.routes[a].label.localeCompare(data.routes[b].label, "fr", {
      numeric: true,
    }),
  );
  // Adjacent bus poles and métro entrances can share a name while serving different lines.
  if (nearby.length) {
    const alternatives = node("details", "nearby-stops");
    alternatives.append(
      node("summary", "", "Autres points d’arrêt à proximité"),
    );
    const seen = new Set();
    for (const f of nearby) {
      const other = f.properties,
        rows = departuresForStop(data, other);
      const lines = [...new Set(rows.map((g) => g[1]))];
      if (!lines.length) continue;
      const signature = other.kind === "metro" ? other.name : other.id;
      if (seen.has(signature)) continue;
      seen.add(signature);
      const btn = node("button", "nearby-stop");
      const heading = node(
        "span",
        "nearby-heading",
        other.kind === "metro" ? "Métro " : "Bus ",
      );
      for (const id of lines) heading.append(lineBadge(data.routes[id]));
      const location =
        other.street || other.detail?.replace(" · ", ", ") || other.name;
      btn.append(heading, node("span", "nearby-location", location));
      if (other.kind === "bus")
        btn.append(
          node(
            "span",
            "nearby-direction",
            "Vers " +
              [...new Set(rows.map((g) => g[2]))].slice(0, 3).join(" / "),
          ),
        );
      btn.onclick = () => locate(other.id);
      alternatives.append(btn);
    }
    if (seen.size) board.after(alternatives);
  }
  if (!groups.length) {
    status.textContent = "Horaires indisponibles à cet arrêt";
    return;
  }
  const controls = node("div", "board-controls"),
    choices = node("div", "line-choices");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Lignes à cet arrêt");
  let selected = "";
  const direction = node("select", "board-filter");
  direction.setAttribute("aria-label", "Choisir un quai et sa direction");
  const reports = new Map();
  function setLine(id) {
    selected = id;
    for (const btn of choices.children)
      btn.setAttribute("aria-pressed", String(btn.dataset.line === id));
    const platforms = new Map();
    for (const [platform, route, dest] of groups) {
      if (selected && selected !== route) continue;
      if (!platforms.has(platform)) platforms.set(platform, new Set());
      platforms.get(platform).add(dest);
    }
    direction.replaceChildren(
      new Option("Toutes les directions", ""),
      ...[...platforms].map(
        ([key, dests]) => new Option("Vers " + [...dests].join(" / "), key),
      ),
    );
    direction.hidden = platforms.size < 2;
  }
  if (routes.length > 1) {
    const all = node("button", "line-choice", "Toutes");
    all.dataset.line = "";
    all.onclick = () => {
      setLine("");
      paint();
    };
    choices.append(all);
  }
  for (const id of routes) {
    const button = node(routes.length > 1 ? "button" : "span", "line-choice");
    button.dataset.line = id;
    button.append(lineBadge(data.routes[id]));
    if (routes.length > 1)
      button.onclick = () => {
        setLine(id);
        paint();
      };
    choices.append(button);
  }
  controls.append(choices, direction);
  board.prepend(controls);
  setLine("");
  direction.onchange = () => paint();
  function paint() {
    if (signal.aborted) return;
    const now = Date.now();
    const matching = (route) => !selected || selected === route;
    const visibleReports = new Map(
      [...reports]
        .filter(([id]) => !direction.value || direction.value === id)
        .map(([id, r]) => [
          id,
          { ...r, visits: r.visits.filter((v) => matching(v.route)) },
        ]),
    );
    const visits = nextAtStation(
      groups.filter(
        ([id, route]) =>
          matching(route) && (!direction.value || direction.value === id),
      ),
      data.dates,
      visibleReports,
      now,
    );
    list.replaceChildren(
      ...visits.map((v, i) => row(v, data.routes[v.route], now, !i)),
    );
    if (visits.length > 1)
      list.children[1].prepend(
        node("span", "later-heading", "Passages suivants"),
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
            !reports.has(g[0]) || Date.now() - reports.get(g[0]).at >= 55000,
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
