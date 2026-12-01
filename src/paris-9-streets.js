// PVP footprints and painted stripes are ground layers, below bus routes, shadows and labels.
export async function streetSurfaces(map, directory, readLayer, isPhoto) {
  const data = await readLayer("maquette/streetscape.json.gz");
  const surfaces = [
    ["carriageway", "road", "#565657", "road"],
    ["sharedSurface", "shared", "#a9a197", "paving"],
    ["crossingPaint", "crossing", "#eeeae0"],
  ];
  map.addSource("streetSurvey", {
    type: "geojson",
    data,
    tolerance: 0.12,
    maxzoom: 21,
  });
  const base = (id, source, color) => ({
    id,
    type: "fill",
    source,
    minzoom: 15.2,
    layout: { visibility: isPhoto() ? "none" : "visible" },
    paint: { "fill-color": color },
  });
  const textured = [];
  for (const [id, kind, color, texture] of surfaces) {
    const layer = base(id, "streetSurvey", color);
    layer.filter = ["==", ["get", "surface"], kind];
    map.addLayer(layer, "historicCover");
    if (texture) textured.push([id, texture]);
  }
  map.addLayer(base("pavementSurface", "sidewalk", "#938f89"), "carriageway");
  map.addLayer(base("medianSurface", "median", "#aaa397"), "parks");
  textured.push(["pavementSurface", "walk"], ["medianSurface", "paving"]);
  await Promise.all(
    textured.map(async ([id, file]) => {
      const texture = await map.loadImage(
        directory + "maquette/" + file + ".webp",
      );
      if (!map.hasImage("surface-" + file))
        map.addImage("surface-" + file, texture.data, { pixelRatio: 2 });
      map.setPaintProperty(id, "fill-pattern", "surface-" + file);
    }),
  );
}

export const roadLayers = [
  "carriageway",
  "pavementSurface",
  "sharedSurface",
  "crossingPaint",
  "medianSurface",
];
