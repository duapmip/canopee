export function equipmentIcons(map) {
  for (const kind of ["metro", "fontaine", "velib", "corbeille"]) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.scale(2, 2);
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineWidth = 2;
    g.lineJoin = g.lineCap = "round";
    function path(points) {
      g.beginPath();
      points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
    }
    function wheel(x, y) {
      g.beginPath();
      g.arc(x, y, 4.2, 0, Math.PI * 2);
      g.stroke();
    }
    if (kind === "velib") {
      wheel(7.5, 20.5);
      wheel(24.5, 20.5);
      path([
        [7.5, 20.5],
        [12, 13],
        [17, 20.5],
        [7.5, 20.5],
      ]);
      path([
        [17, 20.5],
        [21, 12],
        [12, 13],
        [10.5, 10.5],
        [8.5, 10.5],
      ]);
      path([
        [24.5, 20.5],
        [20.5, 9],
        [23, 9],
      ]);
    } else if (kind === "fontaine") {
      g.beginPath();
      g.moveTo(16, 3);
      g.bezierCurveTo(13, 9, 7, 15, 7, 20);
      g.bezierCurveTo(7, 31, 25, 31, 25, 20);
      g.bezierCurveTo(25, 15, 19, 9, 16, 3);
      g.fill();
    } else if (kind === "corbeille") {
      path([
        [9, 11],
        [10.5, 25],
        [21.5, 25],
        [23, 11],
      ]);
      path([
        [7.5, 8],
        [24.5, 8],
      ]);
      path([
        [13, 7.5],
        [13.5, 5],
        [18.5, 5],
        [19, 7.5],
      ]);
      path([
        [14, 13],
        [14.5, 22],
      ]);
      path([
        [18, 13],
        [17.5, 22],
      ]);
    } else
      path([
        [7, 24],
        [7, 8],
        [16, 18],
        [25, 8],
        [25, 24],
      ]);
    map.addImage("equip-" + kind, g.getImageData(0, 0, 64, 64), {
      pixelRatio: 2,
    });
  }
}
