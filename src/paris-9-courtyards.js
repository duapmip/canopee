const finishes = {
  paves: ["Pavés", "#bdada0", "paving"],
  beton: ["Béton", "#bcbab2", "walk"],
  asphalte: ["Asphalte", "#716f6b", "road"],
  dalles: ["Dalles de béton", "#b3b0a7", "walk"],
  gravier: ["Gravier", "#bcad93", "park-gravel"],
  stabilise: ["Sol compacté", "#bba98e", "park-gravel"],
  mineral: ["Sol revêtu", "#aaa49d", "walk"],
  massif: ["Massif planté", "#749464", "park-bed"],
  vegetation: ["Végétation basse", "#89a47c", "park-lawn"],
  pelouse: ["Pelouse", "#85a473", "park-lawn"],
};

export async function courtyardSurfaces(map, directory, load, photos, state) {
  const data = await load("maquette/courtyards.json.gz");
  const source = "courtyardSurvey";
  const detail = [];
  map.addSource(source, {
    type: "geojson",
    data,
    maxzoom: 21,
    tolerance: 0.12,
  });
  map.addLayer(
    {
      id: "courtyardPlan",
      type: "fill",
      source,
      minzoom: 15,
      paint: {
        "fill-color": [
          "match",
          ["get", "surface"],
          ...Object.entries(finishes).flatMap(([k, v]) => [k, v[1]]),
          ["coalesce", ["get", "tone"], "#b3aaa0"],
        ],
      },
    },
    "streets",
  );
  const visible = (id, show) =>
    map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
  function addRelief() {
    photos.forEach((photo, i) => {
      const id = "courtyardPhoto" + i;
      map.addSource(id, {
        type: "image",
        url: directory + "maquette/courtyard-" + i + ".webp",
        coordinates: photo.coordinates,
      });
      map.addLayer(
        {
          id,
          type: "raster",
          source: id,
          minzoom: 16,
          paint: { "raster-fade-duration": 0 },
        },
        "streets",
      );
      detail.push(id);
    });
    const kinds = new Set(data.features.map((f) => f.properties.surface));
    const scans = new Set(
      [...kinds].filter((k) => finishes[k]).map((k) => finishes[k][2]),
    );
    for (const scan of scans) {
      const id = "courtyard-" + scan;
      map.addLayer(
        {
          id,
          type: "fill",
          source,
          minzoom: 16,
          filter: [
            "in",
            ["get", "surface"],
            [
              "literal",
              Object.keys(finishes).filter((k) => finishes[k][2] === scan),
            ],
          ],
          paint: { "fill-opacity": 0 },
        },
        "streets",
      );
      detail.push(id);
      map
        .loadImage(directory + "maquette/" + scan + ".webp")
        .then((image) => {
          if (!map.hasImage(id))
            map.addImage(id, image.data, { pixelRatio: 3 });
          map.setPaintProperty(id, "fill-pattern", id);
          map.setPaintProperty(id, "fill-opacity", 0.64);
        })
        .catch((error) => console.warn("Texture de cour", error));
    }
  }
  const update = () => {
    const { photo, relief } = state();
    visible("courtyardPlan", !photo);
    if (relief && !photo && !detail.length) addRelief();
    for (const id of detail) visible(id, relief && !photo);
  };
  update();
  return update;
}

export function courtyardRecord(properties) {
  const box = document.createElement("div"),
    title = document.createElement("strong"),
    body = document.createElement("p");
  title.textContent = "Sol de cour";
  body.textContent =
    properties.source === "osm"
      ? finishes[properties.surface][0] + " selon OpenStreetMap."
      : properties.source === "apur"
        ? "Végétation basse relevée par l’Apur en 2021."
        : "Revêtement indéterminé. La teinte provient de la photographie aérienne IGN 2024.";
  box.append(title, body);
  return box;
}
