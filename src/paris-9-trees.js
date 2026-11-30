const radiusOf = (h) => Math.min(h / 2, 6, Math.max(1.5, 0.3 * h));
export { radiusOf };

export function treeVolumes(trees) {
  const features = [];
  for (const tree of trees) {
    const { id, h, trunk } = tree.properties;
    if (!(h > 0)) continue;
    const [lon, lat] = tree.geometry.coordinates,
      metersLon = 111320 * Math.cos((lat * Math.PI) / 180);
    const r = radiusOf(h),
      bottom = h - 2 * r;
    function band(radius, base, top, part) {
      const coords = Array.from({ length: 14 }, (_, i) => {
        const angle = (i * Math.PI) / 7;
        return [
          lon + (radius * Math.cos(angle)) / metersLon,
          lat + (radius * Math.sin(angle)) / 110540,
        ];
      });
      coords.push(coords[0]);
      features.push({
        type: "Feature",
        properties: { id, base, top, part },
        geometry: { type: "Polygon", coordinates: [coords] },
      });
    }
    if (bottom > 0 && trunk > 0)
      band(trunk / (200 * Math.PI), 0, bottom, "tronc");
    const count = 7;
    for (let i = 0; i < count; i++) {
      const z = (2 * (i + 0.5)) / count - 1;
      band(
        r * Math.sqrt(1 - z * z),
        bottom + (2 * r * i) / count,
        bottom + (2 * r * (i + 1)) / count,
        "feuillage",
      );
    }
  }
  return { type: "FeatureCollection", features };
}
