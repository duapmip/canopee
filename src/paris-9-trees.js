import { sunPosition } from "./sun.js";

// Height and circumference come from the inventory. Crown depth is modelled.
export function treeModel(tree, matches = {}) {
  const { id, h, trunk } = tree.properties;
  if (!(h > 0)) return null;
  const [lon, lat] = tree.geometry.coordinates;
  const rz = Math.min(h / 2, 6, Math.max(1.5, 0.3 * h));
  const match = matches[id];
  // An old join cannot be applied to a moved or remeasured tree after an atlas refresh.
  const aerial = match?.h === h && match.xy[0] === lon && match.xy[1] === lat;
  return {
    id,
    lon,
    lat,
    h,
    rz,
    rx: aerial ? match.a : rz,
    ry: aerial ? match.b : rz,
    angle: aerial ? match.angle : 0,
    aerial,
    z: h - rz,
    trunkRadius: Math.max(trunk || 0, 0) / (200 * Math.PI),
  };
}

export function summerSun(hour) {
  return sunPosition(
    new Date(Date.UTC(2026, 5, 25) + (hour - 2) * 3600000),
    48.877,
    2.338,
  );
}

const directions = Array.from({ length: 40 }, (_, i) => {
  const a = (i * Math.PI) / 20;
  return [Math.cos(a), Math.sin(a)];
});

export function projectedTreeShadows(models, sun) {
  const features = [];
  if (sun.altitude <= 0) return { type: "FeatureCollection", features };
  const dx = -Math.sin(sun.azimuth) / Math.tan(sun.altitude);
  const dy = -Math.cos(sun.azimuth) / Math.tan(sun.altitude);
  for (const m of models) {
    const lonMeter = 1 / (111320 * Math.cos((m.lat * Math.PI) / 180)),
      latMeter = 1 / 110540;
    function addRing(points, part) {
      const ring = points.map(([x, y]) => [
        m.lon + x * lonMeter,
        m.lat + y * latMeter,
      ]);
      ring.push(ring[0]);
      features.push({
        type: "Feature",
        properties: { id: m.id, part },
        geometry: { type: "Polygon", coordinates: [ring] },
      });
    }
    // Project the same oriented ellipsoid as the 3D mesh along the sunlight vector.
    // If Q = A Aᵀ is its projected shape matrix, Qn / √(nᵀQn) traces the silhouette.
    const c = Math.cos(m.angle),
      s = Math.sin(m.angle);
    const xx = (m.rx * c) ** 2 + (m.ry * s) ** 2 + (m.rz * dx) ** 2;
    const yy = (m.rx * s) ** 2 + (m.ry * c) ** 2 + (m.rz * dy) ** 2;
    const xy = (m.rx ** 2 - m.ry ** 2) * c * s + m.rz ** 2 * dx * dy;
    const trunkHeight = m.z;
    if (m.trunkRadius > 0) {
      // The cylinder projects to the capsule between the base and the displaced top.
      const bearing = Math.atan2(dy, dx);
      const points = [];
      for (let end = 0; end < 2; end++) {
        const shift = end === 0 ? trunkHeight : 0;
        for (let i = 0; i <= 12; i++) {
          const a = bearing - Math.PI / 2 + end * Math.PI + (i * Math.PI) / 12;
          points.push([
            shift * dx + m.trunkRadius * Math.cos(a),
            shift * dy + m.trunkRadius * Math.sin(a),
          ]);
        }
      }
      addRing(points, "tronc");
    }
    addRing(
      directions.map(([x, y]) => {
        const tx = xx * x + xy * y,
          ty = xy * x + yy * y,
          d = Math.sqrt(x * tx + y * ty);
        return [m.z * dx + tx / d, m.z * dy + ty / d];
      }),
      "couronne",
    );
  }
  return { type: "FeatureCollection", features };
}
