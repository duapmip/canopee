import { badgeTextColor } from "./paris-9-station-symbols.js";
// Fixed stops use a pole. Vehicles have silhouettes and carry their route number.
export function transitIcon(mode, label = "", stripe = "#46b6ac") {
  const canvas = document.createElement("canvas");
  const width = mode === "stop" ? 16 : mode === "metro" ? 31 : 48;
  canvas.width = width * 2;
  canvas.height = 60;
  const g = canvas.getContext("2d");
  g.scale(2, 2);
  g.lineJoin = g.lineCap = "round";
  const ink = "#193345";
  function rounded(x, y, w, h, r, color, outline = false) {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    if (outline) {
      g.strokeStyle = "#fff";
      g.lineWidth = 3;
      g.stroke();
    }
    g.fillStyle = color;
    g.fill();
  }
  function line(a, b, c, d, color, size) {
    g.beginPath();
    g.moveTo(a, b);
    g.lineTo(c, d);
    g.strokeStyle = color;
    g.lineWidth = size;
    g.stroke();
  }
  if (mode === "stop") {
    line(7.5, 12, 7.5, 27, "#fff", 5);
    line(7.5, 12, 7.5, 27, ink, 2);
    rounded(1.7, 3, 12, 11, 2.4, ink, true);
    rounded(4, 6, 7.5, 3, 1, "#fff");
  } else if (mode === "metro") {
    for (const [a, b] of [
      [10, 6],
      [21, 25],
    ]) {
      line(a, 22, b, 28, "#fff", 5);
      line(a, 22, b, 28, ink, 2.4);
    }
    line(9, 26, 22, 26, ink, 1.4);
    rounded(3, 2, 25, 21, 6, ink, true);
    rounded(6, 5, 19, 12, 3, "#f5fbfb");
    rounded(7, 18, 17, 2.5, 1.2, stripe);
    g.fillStyle = ink;
    g.font = "bold 12px Arial";
    g.textAlign = "center";
    g.fillText(label, 15.5, 15, 17);
  } else {
    rounded(2, 4, 44, 18.5, [3, 6, 3, 3], ink, true);
    for (const x of [7, 33]) {
      rounded(x, 18.5, 8, 8, 4, ink, true);
      rounded(x + 2.6, 21.1, 2.8, 2.8, 1.4, "#dee8eb");
    }
    rounded(4, 6, 40, 13, [1.6, 4, 1.6, 1.6], ink);
    rounded(6, 8, 6.5, 7, 1, "#c7e4eb");
    rounded(14, 8, 6.5, 7, 1, "#c7e4eb");
    rounded(23, 6.3, 20.5, 11.7, [1.5, 3.8, 1.5, 1.5], stripe);
    rounded(4.5, 17.4, 17, 2.6, 1, stripe);
    g.fillStyle = badgeTextColor(stripe);
    g.font = "bold 11px Arial";
    g.textAlign = "center";
    g.fillText(label, 33.2, 15.9, 18);
  }
  return canvas;
}

export function registerTransitIcon(map, id, mode, label, color) {
  if (map.hasImage(id)) return;
  const c = transitIcon(mode, label, color);
  map.addImage(id, c.getContext("2d").getImageData(0, 0, c.width, c.height), {
    pixelRatio: 2,
  });
}
