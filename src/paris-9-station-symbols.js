const navy = "#173b70";
const font = "bold 12px Arial, sans-serif";

export function badgeTextColor(color) {
  const channels = color?.match(/[a-f0-9]{2}/gi);
  if (channels?.length !== 3) return "#fff";
  const [r, g, b] = channels.map((hex) => {
    const value = Number.parseInt(hex, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#101923" : "#fff";
}

export function paintStationSign(kind, cells) {
  const canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d");
  ctx.font = font;
  const rows = [];
  for (let i = 0; i < cells.length; i += 5) {
    const row = cells.slice(i, i + 5).map((cell) => {
      const width = Math.max(
        kind === "bus" ? 22 : 17,
        Math.ceil(ctx.measureText(cell.label).width) +
          (kind === "entrance" ? 24 : 9),
      );
      return { ...cell, width };
    });
    rows.push({
      cells: row,
      width: row.reduce((sum, c) => sum + c.width + 1, -1),
    });
  }
  const width = Math.max(...rows.map((row) => row.width)) + 4,
    height = rows.length * 18 + 3;
  canvas.width = width * 2;
  canvas.height = height * 2;
  ctx.scale(2, 2);
  function pill(x, y, w, h, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  const dark = kind !== "bus";
  if (dark) {
    pill(0, 0, width, height, 6, "white");
    pill(1, 1, width - 2, height - 2, 5, navy);
  }
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  rows.forEach((row, index) => {
    let x = (width - row.width) / 2;
    const y = 2 + index * 18;
    for (const { width: w, label, color } of row.cells) {
      if (!dark) pill(x - 1, y - 1, w + 2, 19, 4.5, "white");
      if (color) pill(x, y, w, 17, kind === "metro" ? 8.5 : 3.5, color);
      let center = x + w / 2;
      if (kind === "entrance") {
        // A stair identifies an access; the adjacent number is its official exit number.
        ctx.strokeStyle = "white";
        ctx.lineWidth = 1.5;
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(x + 2, y + 13);
        ctx.lineTo(x + 5, y + 13);
        ctx.lineTo(x + 5, y + 10);
        ctx.lineTo(x + 8, y + 10);
        ctx.lineTo(x + 8, y + 7);
        ctx.lineTo(x + 11, y + 7);
        ctx.lineTo(x + 11, y + 4);
        ctx.lineTo(x + 14, y + 4);
        ctx.stroke();
        center += 7;
      }
      ctx.fillStyle = color ? badgeTextColor(color) : "white";
      ctx.fillText(label, center, y + 9.1);
      x += w + 1;
    }
  });
  return canvas;
}

export function stationSign(map, kind, cells) {
  const id =
    "station-sign/" +
    kind +
    "/" +
    cells.map((c) => c.label + (c.color || "")).join("|");
  if (!map.hasImage(id)) {
    const c = paintStationSign(kind, cells);
    map.addImage(id, c.getContext("2d").getImageData(0, 0, c.width, c.height), {
      pixelRatio: 2,
    });
  }
  return id;
}

export function groupMetroEntrances(entrances, locations) {
  const centers = new Map(
    locations
      .filter((f) => f.properties.mode === "METRO")
      .map((f) => [String(f.properties.id), f]),
  );
  const groups = new Map();
  for (const f of entrances) {
    const p = f.properties;
    // Older inventories only carry the station name.
    const membership = p.stations ?? { [p.name]: p.name };
    for (const [id, name] of Object.entries(membership)) {
      if (!groups.has(id)) groups.set(id, { name, entrances: [] });
      groups.get(id).entrances.push(f);
    }
  }
  return [...groups].map(([id, { name, entrances }]) => {
    const center =
      centers.get(id)?.geometry.coordinates ??
      [0, 1].map(
        (axis) =>
          entrances.reduce((sum, f) => sum + f.geometry.coordinates[axis], 0) /
          entrances.length,
      );
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: center },
      properties: {
        id: "metro-" + id,
        kind: "metro",
        name,
        accessIds: entrances.map((f) => f.properties.id),
      },
    };
  });
}
