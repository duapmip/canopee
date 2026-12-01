import * as T from "three";

function mesh(positions, material, uv) {
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  if (uv) geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return new T.Mesh(geo, material);
}

export function roofPhoto(buildings, xy, bounds, repaint) {
  const textures = new T.TextureLoader();
  const result = [];
  function panel(path, positions, uvs) {
    const map = textures.load("./data/cadet/" + path, repaint);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    result.push(
      mesh(
        positions,
        new T.MeshBasicMaterial({
          map,
          alphaTest: 0.5,
          side: T.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
        uvs,
      ),
    );
  }
  const pos = buildings.geometry.getAttribute("position");
  const normal = buildings.geometry.getAttribute("normal");
  const [w, s, e, n] = bounds,
    [x0, y0] = xy([w, s]),
    [x1, y1] = xy([e, n]);
  const roof = [],
    roofUV = [];
  for (let i = 0; i < pos.count; i += 3) {
    if (normal.getZ(i) < 0.99) continue;
    for (let j = i; j < i + 3; j++) {
      const x = pos.getX(j),
        y = pos.getY(j);
      roof.push(x, y, pos.getZ(j) + 0.025);
      roofUV.push((x - x0) / (x1 - x0), (y - y0) / (y1 - y0));
    }
  }
  panel("toits.webp", roof, roofUV);
  return result;
}

export function kerbMesh(sidewalks, xy) {
  const vertices = [];
  for (const f of sidewalks.features) {
    const polygons =
      f.geometry.type === "Polygon"
        ? [f.geometry.coordinates]
        : f.geometry.coordinates;
    for (const rings of polygons)
      for (const ring of rings) {
        const pts = ring.map(xy);
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1],
            b = pts[i],
            dx = b[0] - a[0],
            dy = b[1] - a[1],
            len = Math.hypot(dx, dy);
          if (len < 0.02) continue;
          const nx = (-dy / len) * 0.075,
            ny = (dx / len) * 0.075;
          vertices.push(
            ...a,
            0,
            ...b,
            0,
            ...b,
            0.14,
            ...a,
            0,
            ...b,
            0.14,
            ...a,
            0.14,
          );
          const v = [a[0] + nx, a[1] + ny, 0.14],
            u = [b[0] + nx, b[1] + ny, 0.14];
          const p = [a[0] - nx, a[1] - ny, 0.14],
            q = [b[0] - nx, b[1] - ny, 0.14];
          vertices.push(...v, ...p, ...u, ...p, ...q, ...u);
        }
      }
  }
  return mesh(
    vertices,
    new T.MeshLambertMaterial({ color: 0xbdb9aa, side: T.DoubleSide }),
  );
}

// The scan gives a different radius in sixteen directions at six canopy heights.
export function detailedTrees(models, xy) {
  const meshes = [];
  for (const m of models.filter((m) => m.local)) {
    const [x, y] = xy([m.lon, m.lat]);
    const seed = Number(m.id) * 2.399963,
      ash = m.genus === "Fraxinus";
    const levels =
      m.survey?.rings ??
      (ash
        ? [
            [0.4, 0.15],
            [0.54, 0.66],
            [0.69, 1],
            [0.81, 0.87],
            [0.93, 0.44],
          ]
        : [
            [0.32, 0.19],
            [0.48, 0.9],
            [0.6, 1],
            [0.75, 0.77],
            [0.9, 0.45],
          ]
      ).map(([z, r]) => [
        z,
        Array.from(
          { length: 16 },
          (_, i) =>
            m.rx *
            r *
            (1 +
              0.18 * Math.cos((3 * i * Math.PI) / 8 + seed) +
              0.12 * Math.sin((i * Math.PI) / 4 + seed + z * 4)),
        ),
      ]);
    const branches = 5;
    const wood = new T.InstancedMesh(
      new T.CylinderGeometry(0.42, 1, 1, 6),
      new T.MeshLambertMaterial({ color: 0x715744 }),
      branches,
    );
    for (let j = 0; j < branches; j++) {
      const angle = seed + (j * 2 * Math.PI) / branches;
      const i = Math.round(((((angle / (Math.PI * 2)) % 1) + 1) % 1) * 16) % 16;
      const radius = levels[Math.floor(levels.length / 2)][1][i] * 0.76;
      const start = new T.Vector3(x, y, m.h * (0.3 + 0.045 * j));
      const end = new T.Vector3(
        x + radius * Math.cos(angle),
        y + radius * Math.sin(angle),
        m.h * (0.62 + 0.055 * j),
      );
      const dir = end.clone().sub(start),
        obj = new T.Object3D();
      obj.position.copy(start).lerp(end, 0.5);
      obj.quaternion.setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        dir.clone().normalize(),
      );
      obj.scale.set(m.trunkRadius * 0.5, dir.length(), m.trunkRadius * 0.5);
      obj.updateMatrix();
      wood.setMatrixAt(j, obj.matrix);
    }
    wood.userData.treeId = m.id;
    meshes.push(wood);
    if (m.bare) continue;
    const rings = [
      [Math.max(0.15, levels[0][0] - 0.06), Array(16).fill(0.04)],
      ...levels,
      [1, Array(16).fill(0.02)],
    ].map(([z, radii]) =>
      radii.map((r, j) => {
        const a = (j * Math.PI) / 8;
        return [x + r * Math.cos(a), y + r * Math.sin(a), z * m.h];
      }),
    );
    const positions = [],
      colors = [];
    for (let k = 1; k < rings.length; k++)
      for (let j = 0; j < 16; j++) {
        const l = (j + 1) % 16;
        positions.push(
          ...rings[k - 1][j],
          ...rings[k - 1][l],
          ...rings[k][j],
          ...rings[k - 1][l],
          ...rings[k][l],
          ...rings[k][j],
        );
        const color = new T.Color(ash ? 0x749d5e : 0x589057);
        color.multiplyScalar(
          0.84 +
            0.21 * (k / rings.length) +
            0.1 * Math.sin(seed + k * 3 + j * 5),
        );
        for (let v = 0; v < 6; v++) colors.push(color.r, color.g, color.b);
      }
    const crown = mesh(
      positions,
      new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }),
    );
    crown.geometry.setAttribute(
      "color",
      new T.Float32BufferAttribute(colors, 3),
    );
    crown.userData.treeId = m.id;
    meshes.push(crown);
  }
  return meshes;
}
