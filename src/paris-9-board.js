import { badgeTextColor } from "./paris-9-station-symbols.js";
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

const destinationKey = (name) =>
  (name || "")
    .toLocaleLowerCase("fr")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]/g, "");

export function nextByLine(groups, dates, reports, now) {
  const lines = new Map(),
    covered = new Map();
  const published = new Map(),
    changedTerminus = new Set();
  for (const [platform, route, destination] of groups) {
    const service = platform + "/" + route;
    if (!published.has(service)) published.set(service, new Map());
    published.get(service).set(destinationKey(destination), destination);
  }
  function add(platform, visit) {
    if (!lines.has(visit.route)) lines.set(visit.route, new Map());
    const directions = lines.get(visit.route),
      key = destinationKey(visit.destination);
    if (!directions.has(key))
      directions.set(key, { destination: visit.destination, visits: [] });
    const { visits } = directions.get(key);
    if (visits.some((v) => v.platform === platform && v.when === visit.when))
      return;
    visits.push({ ...visit, platform });
    visits.sort((a, b) => a.when - b.when || Number(b.live) - Number(a.live));
    if (visits.length > 2) visits.pop();
  }
  for (const [platform, report] of reports) {
    if (now - report.at > 105000) continue;
    for (const visit of report.visits) {
      if (
        !Number.isFinite(visit.when) ||
        visit.when < now - 20000 ||
        visit.when >= now + day
      )
        continue;
      const service = platform + "/" + visit.route;
      const name = destinationKey(visit.destination),
        known = published.get(service);
      if (!known) continue;
      const key = service + "/" + name;
      covered.set(key, Math.max(covered.get(key) || 0, visit.when));
      // A fresh prediction can announce a different terminus on a single-destination platform.
      if (visit.live && name && known.size === 1 && !known.has(name))
        changedTerminus.add(service);
      add(platform, {
        ...visit,
        destination: known.get(name) || visit.destination,
      });
    }
  }
  for (const delta of [-1, 0, 1]) {
    const date = parisDay.format(now + delta * day);
    const services = new Set(dates[date]),
      epoch = serviceEpoch(date);
    for (const [platform, route, destination, service, times] of groups) {
      if (!services.has(service)) continue;
      const predictedUntil = covered.get(
        platform + "/" + route + "/" + destinationKey(destination),
      );
      if (!predictedUntil && changedTerminus.has(platform + "/" + route))
        continue;
      let count = 0;
      for (const sec of times) {
        const when = epoch + sec * 1000;
        if (
          when < now ||
          when >= now + day ||
          (predictedUntil && when <= predictedUntil + 90000)
        )
          continue;
        add(platform, { route, destination, when, live: false });
        if (++count === 2) break;
      }
    }
  }
  return lines;
}

export function departuresForStop(data, stop) {
  const ids = new Set(
    stop.kind === "metro"
      ? (stop.accessIds ?? [stop.id]).flatMap(
          (id) => data.stationPlatforms[id] ?? [],
        )
      : [stop.id],
  );
  return data.departures.filter(
    ([id, route]) => ids.has(id) && data.routes[route]?.mode === stop.kind,
  );
}

function lineBadge(route) {
  const el = node("b", "route-badge " + route.mode, route.label);
  el.style.backgroundColor = route.color;
  el.style.color = badgeTextColor(route.color);
  el.setAttribute(
    "aria-label",
    (route.mode === "metro" ? "Métro " : "Bus ") + route.label,
  );
  return el;
}

function sourceLabel(visit) {
  return node(
    "small",
    visit.live ? "passage-source is-live" : "passage-source",
    visit.live ? "Temps réel" : "Prévu",
  );
}

function waitCell(visit, now, showSource) {
  const cell = document.createElement("td");
  if (!visit) {
    cell.textContent = "—";
    cell.setAttribute("aria-label", "Aucun autre passage annoncé");
    return cell;
  }
  const minutes = Math.max(0, Math.ceil((visit.when - now) / 60000));
  const duration =
    minutes >= 60
      ? Math.floor(minutes / 60) +
        " h" +
        (minutes % 60 ? " " + String(minutes % 60).padStart(2, "0") : "")
      : minutes
        ? minutes + " min"
        : "Imminent";
  const wait = node("time", "line-wait", duration);
  wait.dateTime = new Date(visit.when).toISOString();
  const source = visit.live ? "Temps réel" : "Prévu";
  wait.title = source + " à " + clock.format(visit.when);
  cell.append(wait);
  if (showSource) cell.append(sourceLabel(visit));
  return cell;
}

function lineSection(route, directions, now) {
  const body = document.createElement("tbody"),
    head = body.insertRow();
  const title = document.createElement("th");
  title.scope = "rowgroup";
  title.colSpan = 3;
  title.append(lineBadge(route));
  head.append(title);
  if (!directions?.size) {
    const message = body.insertRow().insertCell();
    message.className = "no-visits";
    message.colSpan = 3;
    message.textContent = "Aucun passage annoncé";
  } else {
    for (const { destination, visits } of [...directions.values()].sort(
      (a, b) => a.visits[0].when - b.visits[0].when,
    )) {
      const row = body.insertRow(),
        label = document.createElement("th");
      label.scope = "row";
      label.textContent = destination || "Direction non renseignée";
      const mixed = visits.length > 1 && visits[0].live !== visits[1].live;
      if (!mixed) label.append(sourceLabel(visits[0]));
      row.append(
        label,
        waitCell(visits[0], now, mixed),
        waitCell(visits[1], now, mixed),
      );
    }
  }
  return body;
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
  const table = node("table", "line-board");
  table.setAttribute("aria-label", "Prochains passages par ligne et direction");
  const header = table.createTHead();
  const headings = header.insertRow();
  for (const label of ["Direction", "Prochain", "Suivant"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    headings.append(th);
  }
  table.hidden = true;
  status.setAttribute("role", "status");
  board.append(status, table);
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
  if (routes.length > 1 || new Set(groups.map((g) => g[0])).size > 1) {
    const filters = node("details", "passage-filters");
    filters.append(node("summary", "", "Filtrer les passages"), controls);
    board.prepend(filters);
  }
  setLine("");
  direction.onchange = () => paint();
  function paint() {
    if (signal.aborted) return;
    const now = Date.now();
    const matching = (route) => !selected || selected === route;
    const filteredGroups = groups.filter(
      ([id, route]) =>
        matching(route) && (!direction.value || direction.value === id),
    );
    const lines = nextByLine(filteredGroups, data.dates, reports, now);
    const routesAtPlatform = new Set(filteredGroups.map((row) => row[1]));
    const visibleRoutes = routes.filter((id) => routesAtPlatform.has(id));
    // Keep the column headings and filter controls stable during countdown refreshes.
    table.replaceChildren(
      header,
      ...visibleRoutes.map((id) =>
        lineSection(data.routes[id], lines.get(id), now),
      ),
    );
    table.hidden = lines.size === 0;
    status.hidden = !table.hidden;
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
