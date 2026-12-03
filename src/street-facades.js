import * as T from "three";

export function reconstructedRoof(feature, xy, roof, directory, repaint) {
  const rings = feature.geometry.coordinates.map((ring) =>
    ring.slice(0, -1).map((ll) => new T.Vector2(...xy(ll))),
  );
  const indices = T.ShapeUtils.triangulateShape(
    rings[0],
    rings.slice(1),
  ).flat();
  const [west, south] = xy(roof.bounds.slice(0, 2));
  const [east, north] = xy(roof.bounds.slice(2));
  const points = rings.flat();
  const geometry = new T.BufferGeometry();
  geometry.setAttribute(
    "position",
    new T.Float32BufferAttribute(
      points.flatMap(({ x, y }) => [x, y, feature.properties.h + 0.02]),
      3,
    ),
  );
  geometry.setAttribute(
    "uv",
    new T.Float32BufferAttribute(
      points.flatMap(({ x, y }) => [
        (x - west) / (east - west),
        (y - south) / (north - south),
      ]),
      2,
    ),
  );
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const texture = new T.TextureLoader().load(directory + roof.file, repaint);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const mesh = new T.Mesh(
    geometry,
    new T.MeshLambertMaterial({ map: texture, side: T.DoubleSide }),
  );
  mesh.receiveShadow = true;
  return mesh;
}

function landmarkGround(xy, survey, directory, map) {
  const groups = new Map();
  for (const quad of survey.grounds || []) {
    if (!groups.has(quad.surface))
      groups.set(quad.surface, { pos: [], uv: [] });
    const group = groups.get(quad.surface);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [x, y, z] = quad.points[i];
      group.pos.push(...xy([x, y]), z);
      group.uv.push(...quad.uv[i]);
    }
  }
  return [...groups].map(([surface, { pos, uv }]) => {
    const ground = new T.BufferGeometry();
    ground.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    ground.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    ground.computeVertexNormals();
    const file = surface === "cour" ? "monument-sol-cour.webp" : "paving.webp";
    const tex = new T.TextureLoader().load(
      directory + (survey.assetRoot ? "" : "maquette/") + file,
      () => map.triggerRepaint(),
    );
    tex.colorSpace = T.SRGBColorSpace;
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.anisotropy = 8;
    const mesh = new T.Mesh(
      ground,
      new T.MeshLambertMaterial({
        map: tex,
        color: surface === "cour" ? 0xffffff : 0xe6e1d3,
        side: T.DoubleSide,
      }),
    );
    mesh.receiveShadow = true;
    mesh.userData.releaseTextures = () => tex.dispose();
    return mesh;
  });
}

export function facadeMeshes(xy, survey, directory, map) {
  const pages = new Map();
  for (const face of survey.faces) {
    const a = xy(face.a),
      b = xy(face.b),
      [base, top] = face.z,
      [left, bottom, right, upper] = face.uv;
    if (!pages.has(face.page))
      pages.set(face.page, {
        vertices: [],
        uv: [],
        faces: [],
        bounds: [Infinity, Infinity, -Infinity, -Infinity],
      });
    const p = pages.get(face.page);
    for (const [x, y] of [face.a, face.b]) {
      p.bounds[0] = Math.min(p.bounds[0], x);
      p.bounds[1] = Math.min(p.bounds[1], y);
      p.bounds[2] = Math.max(p.bounds[2], x);
      p.bounds[3] = Math.max(p.bounds[3], y);
    }
    function quad(corners) {
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const [u, v, extrusion] = corners[i];
        const depth = extrusion - v * (face.rake || 0);
        p.vertices.push(
          a[0] + u * (b[0] - a[0]) + depth * face.normal[0],
          a[1] + u * (b[1] - a[1]) + depth * face.normal[1],
          base + v * (top - base),
        );
        p.uv.push(left + u * (right - left), bottom + v * (upper - bottom));
      }
      p.faces.push(face);
    }
    const rect = (l, d, r, u, z) => [
      [l, d, z],
      [r, d, z],
      [r, u, z],
      [l, u, z],
    ];
    quad(rect(0, 0, 1, 1, 0));
    for (const [l, d, r, u, depth] of face.projections ?? []) {
      const base = rect(l, d, r, u, 0);
      const front = rect(l, d, r, u, depth);
      quad(front);
      for (let j = 0; j < 4; j++) {
        const next = (j + 1) % 4;
        quad([base[j], base[next], front[next], front[j]]);
      }
    }
    // A narrow bevel follows observed window edges. Its thickness is illustrative.
    const du = 0.09 / Math.hypot(b[0] - a[0], b[1] - a[1]),
      dv = 0.09 / (top - base);
    for (const [l, d, r, u] of face.openings) {
      const outer = rect(l - du, d - dv, r + du, u + dv, 0);
      const rim = rect(
        l - du * 0.5,
        d - dv * 0.5,
        r + du * 0.5,
        u + dv * 0.5,
        0.085,
      );
      const inner = rect(l, d, r, u, 0);
      for (let j = 0; j < 4; j++) {
        const next = (j + 1) % 4;
        quad([outer[j], outer[next], rim[next], rim[j]]);
        quad([rim[j], rim[next], inner[next], inner[j]]);
      }
    }
  }
  const meshes = [...pages.entries()].map(([page, p]) => {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute(
      "position",
      new T.Float32BufferAttribute(p.vertices, 3),
    );
    geometry.setAttribute("uv", new T.Float32BufferAttribute(p.uv, 2));
    geometry.computeVertexNormals();
    const loader = new T.TextureLoader(),
      base = directory + survey.textures[page];
    const preview = loader.load(base.replace(".webp", "-preview.webp"), () =>
      map.triggerRepaint(),
    );
    preview.colorSpace = T.SRGBColorSpace;
    const material = new T.MeshLambertMaterial({
      map: preview,
      emissiveMap: preview,
      emissive: 0xffffff,
      emissiveIntensity: 0.44,
      color: 0xcecece,
      side: T.DoubleSide,
      alphaTest: 0.5,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const panel = new T.Mesh(geometry, material);
    panel.receiveShadow = true;
    panel.userData.facades = p.faces;
    let full = null;
    function use(texture) {
      material.map = material.emissiveMap = texture;
      map.triggerRepaint();
    }
    function update() {
      const near =
        panel.visible &&
        map.getPitch() > 2 &&
        map.getZoom() >= 17.5 &&
        map.getBounds().intersects(p.bounds);
      if (near && !full) {
        const pending = loader.load(
          base,
          (texture) => {
            if (full === texture) use(texture);
          },
          undefined,
          () => {
            if (full === pending) {
              full.dispose();
              full = null;
            }
          },
        );
        full = pending;
        full.colorSpace = T.SRGBColorSpace;
        full.anisotropy = 8;
      } else if (!near && full) {
        use(preview);
        full.dispose();
        full = null;
      }
    }
    panel.userData.updateTexture = update;
    panel.userData.releaseTextures = () => {
      map.off("moveend", update);
      full?.dispose();
      full = null;
      preview.dispose();
    };
    map.on("moveend", update);
    update();
    return panel;
  });
  return [...meshes, ...landmarkGround(xy, survey, directory, map)];
}

export function facadeRecord(face, survey) {
  const box = document.createElement("div"),
    title = document.createElement("strong");
  const reconstructed = face.kind === "reconstruction";
  const descriptions = {
    "street-photo": [
      "Façade photographiée",
      "Vue de rue de ce bâtiment, redressée sur le pan visible. Le calage et les limites de visibilité sont approximatifs.",
    ],
    monument: [
      face.address,
      face.method ||
        "Photographie du monument redressée sur son volume. Les saillies sont reconstituées.",
    ],
    estimated: [
      "Façade estimée",
      "Composition illustrée selon la période du bâti et les limites de parcelle disponibles. Les ouvertures et les matériaux sont estimés.",
    ],
    conditioned: [
      "Façade estimée avec vues de rue",
      "La teinte de la maçonnerie et, quand il est lisible, l’espacement des fenêtres proviennent des vues ci-dessous.",
    ],
    "photo-band": [
      "Façade photographiée",
      "Cette partie de la façade reprend un cliché redressé et recoupé avec un autre angle.",
    ],
  };
  const entry = descriptions[face.kind];
  title.textContent = reconstructed
    ? face.address
    : (entry?.[0] ?? "Façade photographiée");
  const coverage = document.createElement("p");
  coverage.textContent = reconstructed
    ? "Façade reconstituée par IA à partir des vues de rue. Détails et relief estimés."
    : entry
      ? entry[1] +
        (face.era ? " Construction selon l’Apur · " + face.era + "." : "")
      : "Couverture photo d’environ " +
        Math.round(face.coverage * 100) +
        " % de ce pan.";
  box.append(title, coverage);
  if (face.openings?.length) {
    const detail = document.createElement("p");
    detail.textContent =
      face.openings.length +
      " encadrement" +
      (face.openings.length > 1 ? "s" : "") +
      " en relief estimé";
    box.append(detail);
  }
  for (const id of face.photos) {
    const src = survey.sources[id],
      row = document.createElement("p"),
      link = document.createElement("a");
    link.href =
      src.url ??
      (src.viewer ?? "https://panoramax.openstreetmap.fr") +
        "/#focus=pic&pic=" +
        encodeURIComponent(id) +
        "&seq=" +
        encodeURIComponent(src.seq);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = src.author + " · " + src.date + " ↗";
    if (src.license) link.title = src.license;
    row.append(link);
    const url =
      src.licenseUrl ||
      {
        "etalab-2.0":
          "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
        "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
        "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
      }[src.license];
    if (url) {
      const license = document.createElement("a");
      license.href = url;
      license.textContent = src.license;
      license.target = "_blank";
      license.rel = "noopener";
      row.append(" ", license);
    }
    box.append(row);
  }
  if (face.a && face.b) {
    const [lon, lat] = face.a.map((v, i) => (v + face.b[i]) / 2);
    const lonMetres = 111320 * Math.cos((lat * Math.PI) / 180);
    const dx = (face.b[0] - face.a[0]) * lonMetres,
      dy = (face.b[1] - face.a[1]) * 111320;
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      const [east, north] = face.normal ?? [dy / length, -dx / length];
      const params = new URLSearchParams({
        api: "1",
        map_action: "pano",
        viewpoint:
          (lat + (8 * north) / 111320).toFixed(7) +
          "," +
          (lon + (8 * east) / lonMetres).toFixed(7),
        heading: String(
          Math.round(((Math.atan2(-east, -north) * 180) / Math.PI + 360) % 360),
        ),
        pitch: "12",
      });
      const link = document.createElement("a");
      link.href = "https://www.google.com/maps/@?" + params;
      link.textContent = "Comparer dans Street View";
      link.target = "_blank";
      link.rel = "noopener";
      box.append(link);
    }
  }
  return box;
}

export function facadeCredit(survey) {
  const authors = [
    ...new Set(Object.values(survey.sources).map((s) => s.author)),
  ].sort();
  return (
    survey.faces.length +
    " pans photographiés sur " +
    new Set(survey.faces.map((f) => f.building)).size +
    " volumes. Panoramax © " +
    authors.join(", ") +
    "."
  );
}
