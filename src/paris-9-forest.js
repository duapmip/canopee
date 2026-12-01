import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import basisWrapper from "three/addons/libs/basis/basis_transcoder.js?raw";
import basisBinary from "three/addons/libs/basis/basis_transcoder.wasm?url";
import { leafKinds } from "./paris-9-botany.js";

const tau = 2 * Math.PI;
function randomFor(seed) {
  let n = Number(seed) >>> 0;
  return () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function profileRadius(m, z, angle) {
  const shape = m.shape.toLowerCase(),
    low = Math.max(0.15, 1 - (2 * m.rz) / m.h);
  if (!m.profile || z < 0.42) {
    const t = T.MathUtils.clamp((z - low) / (1 - low), 0.015, 0.995);
    const r =
      shape.includes("conique") || m.kind === "needle"
        ? (1 - t) ** 0.7
        : Math.sin(Math.PI * t) ** (shape.includes("étal") ? 0.32 : 0.56);
    return Math.max(0.12, r);
  }
  const i = Math.round((angle / tau) * 12 + 12) % 12;
  const levels = [0.42, 0.64, 0.82, 1],
    rs = [m.profile[i], m.profile[12 + i], m.profile[24 + i], 5];
  const k = z < 0.64 ? 0 : z < 0.82 ? 1 : 2;
  return (
    T.MathUtils.lerp(
      rs[k],
      rs[k + 1],
      (z - levels[k]) / (levels[k + 1] - levels[k]),
    ) / 100
  );
}

function buffers() {
  return { p: [], uv: [], color: [], index: [], trees: [] };
}
function vertex(out, p, color, u = 0, v = 0) {
  out.p.push(...p);
  out.color.push(color.r, color.g, color.b);
  out.uv.push(u, v);
  return out.p.length / 3 - 1;
}
function limb(out, a, b, r1, r2, color) {
  const end = new T.Vector3(...b),
    dir = end.sub(new T.Vector3(...a)).normalize();
  const x = new T.Vector3(1, 0, 0);
  if (Math.abs(dir.x) > 0.85) x.set(0, 1, 0);
  x.cross(dir).normalize();
  const y = dir.clone().cross(x),
    start = out.p.length / 3;
  for (let i = 0; i < 6; i++) {
    const circ = x
      .clone()
      .multiplyScalar(Math.cos((i * tau) / 6))
      .addScaledVector(y, Math.sin((i * tau) / 6));
    for (const [pos, r] of [
      [a, r1],
      [b, r2],
    ])
      vertex(
        out,
        pos.map((v, k) => v + r * circ.getComponent(k)),
        color,
      );
  }
  for (let i = 0; i < 6; i++) {
    const j = start + 2 * i,
      k = start + 2 * ((i + 1) % 6);
    out.index.push(j, k, k + 1, j, k + 1, j + 1);
  }
}

function addTree(m, xy, wood, leaf) {
  const [cx, cy] = xy([m.lon, m.lat]),
    rng = randomFor(m.id),
    h = m.h;
  const ang = m.angle,
    ca = Math.cos(ang),
    sa = Math.sin(ang);
  function point(a, rad, z) {
    const x = m.rx * Math.cos(a) * rad,
      y = m.ry * Math.sin(a) * rad;
    return [cx + ca * x - sa * y, cy + sa * x + ca * y, z * h];
  }
  const bark = new T.Color(
    m.genus === "Platanus"
      ? 0xa89e7b
      : m.genus === "Betula"
        ? 0xc4c3b9
        : m.genus === "Celtis"
          ? 0x8e8879
          : 0x736658,
  );
  const base = Math.max(0.22, 1 - (2 * m.rz) / h),
    stem = m.trunkRadius || Math.max(0.025, h * 0.009);
  limb(wood, [cx, cy, 0], [cx, cy, h * (base + 0.19)], stem, stem * 0.49, bark);
  const idx = leafKinds.indexOf(m.kind),
    u = (idx % 4) / 4,
    v = (1 - Math.floor(idx / 4)) / 2;
  const pigment = new T.Color(m.color),
    size = Math.min(m.rx, m.ry, m.rz);
  const shoots = m.kind === "compound" ? 18 : 15;
  for (let b = 0; b < shoots; b++) {
    const a = b * 2.39996 + rng() * 0.49,
      z = base + (0.15 + 0.65 * ((b + 0.5) / shoots)) * (1 - base);
    const reach = profileRadius(m, z, a);
    const start = point(a, 0.035, base * (0.79 + 0.2 * rng())),
      fork = point(a, reach * 0.45, z - 0.09),
      tip = point(a, reach * 0.9, z);
    limb(wood, start, fork, stem * 0.39, stem * 0.15, bark);
    limb(wood, fork, tip, stem * 0.15, 0.024, bark);
    for (let j = 0; j < 12; j++) {
      const t = T.MathUtils.clamp(
        z + (rng() - 0.42) * 0.32 * (1 - base),
        base + 0.04,
        0.97,
      );
      const az = a + (rng() - 0.5) * 0.98,
        rad = profileRadius(m, t, az) * (0.54 + 0.45 * rng());
      const center = point(az, rad, t),
        spin = az + ang + (rng() - 0.5) * 1.8;
      const half = size * (0.22 + 0.14 * rng()),
        drop = m.rz * (0.23 + 0.14 * rng());
      const tone = pigment
        .clone()
        .multiplyScalar(0.67 + 0.48 * rng() + 0.11 * t);
      const cx = Math.cos(spin) * half,
        cy = Math.sin(spin) * half;
      const bendX = -Math.sin(spin) * half * 0.56,
        bendY = Math.cos(spin) * half * 0.56;
      const bottom = Math.max(h * base, center[2] - drop),
        top = Math.min(h, center[2] + drop);
      const first = leaf.p.length / 3;
      vertex(
        leaf,
        [center[0] - cx - bendX, center[1] - cy - bendY, bottom],
        tone,
        u + 0.002,
        v + 0.002,
      );
      vertex(
        leaf,
        [center[0] + cx - bendX, center[1] + cy - bendY, bottom],
        tone,
        u + 0.248,
        v + 0.002,
      );
      vertex(
        leaf,
        [center[0] + cx + bendX, center[1] + cy + bendY, top],
        tone,
        u + 0.248,
        v + 0.498,
      );
      vertex(
        leaf,
        [center[0] - cx + bendX, center[1] - cy + bendY, top],
        tone,
        u + 0.002,
        v + 0.498,
      );
      leaf.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
  }
  for (const out of [wood, leaf])
    out.trees.push({ id: m.id, end: out.index.length });
}

function batch(out, material) {
  const geo = new T.BufferGeometry();
  for (const [name, values, n] of [
    ["position", out.p, 3],
    ["color", out.color, 3],
    ["uv", out.uv, 2],
  ])
    geo.setAttribute(name, new T.Float32BufferAttribute(values, n));
  geo.setIndex(out.index);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new T.Mesh(geo, material),
    source = geo.index.array.slice();
  mesh.castShadow = mesh.receiveShadow = true;
  const trees = out.trees;
  let previous = "",
    visible = trees;
  mesh.userData.select = (hidden) => {
    const stamp = trees
      .filter((r) => hidden.has(r.id))
      .map((r) => r.id)
      .join(",");
    if (previous === stamp) return;
    previous = stamp;
    let start = 0,
      next = 0;
    visible = [];
    for (const { id, end } of trees) {
      if (!hidden.has(id)) {
        geo.index.array.set(source.subarray(start, end), next);
        next += end - start;
        visible.push({ id, end: next });
      }
      start = end;
    }
    geo.index.needsUpdate = true;
    geo.setDrawRange(0, next);
  };
  mesh.userData.pickTree = (i) => visible.find((r) => 3 * i < r.end)?.id;
  return mesh;
}

function prepareAsset(scene) {
  scene.rotation.x = Math.PI / 2;
  scene.updateMatrixWorld(true);
  const parts = [],
    bounds = new T.Box3();
  scene.traverse((node) => {
    if (!node.isMesh) return;
    const g = node.geometry.clone();
    // The source GLBs store normalized integers and put their metre scale on the node.
    // Convert to floats before baking the node transform, otherwise positions overflow.
    for (const name of ["position", "normal"]) {
      const a = g.getAttribute(name);
      if (!a) continue;
      const coords = new Float32Array(3 * a.count);
      for (let i = 0; i < a.count; i++) {
        coords[3 * i] = a.getX(i);
        coords[3 * i + 1] = a.getY(i);
        coords[3 * i + 2] = a.getZ(i);
      }
      g.setAttribute(name, new T.BufferAttribute(coords, 3));
    }
    g.applyMatrix4(node.matrixWorld);
    g.computeBoundingBox();
    bounds.union(g.boundingBox);
    if (/lea(f|ves)|foliage/i.test(node.name) && node.material.emissive) {
      node.material.emissive.set(0x263e19);
      node.material.emissiveIntensity = 0.56;
    }
    parts.push({
      geometry: g,
      material: node.material,
      trunk: /trunk/i.test(node.name),
    });
    node.geometry.dispose();
  });
  const size = bounds.getSize(new T.Vector3()),
    center = bounds.getCenter(new T.Vector3());
  const stem = parts.find((p) => p.trunk),
    foot = [];
  if (stem) {
    const p = stem.geometry.attributes.position;
    for (let i = 0; i < p.count; i++)
      if (p.getZ(i) < bounds.min.z + 0.04 * size.z)
        foot.push([p.getX(i), p.getY(i)]);
  }
  if (foot.length) {
    center.x = foot.reduce((s, p) => s + p[0], 0) / foot.length;
    center.y = foot.reduce((s, p) => s + p[1], 0) / foot.length;
  }
  for (const { geometry } of parts)
    geometry
      .translate(-center.x, -center.y, -bounds.min.z)
      .scale(2 / size.x, 2 / size.y, 1 / size.z);
  const girth = foot
    .map(([x, y]) =>
      Math.hypot(((x - center.x) * 2) / size.x, ((y - center.y) * 2) / size.y),
    )
    .sort((a, b) => a - b);
  return { parts, baseRadius: girth[Math.floor(girth.length * 0.67)] || 0.045 };
}

function specimen(template, m, xy) {
  const group = new T.Group(),
    [x, y] = xy([m.lon, m.lat]);
  group.position.set(x, y, 0);
  group.scale.set(m.rx, m.ry, m.h);
  group.rotation.z = m.aerial ? m.angle : randomFor(m.id)() * tau;
  for (const part of template.parts) {
    const g = part.trunk ? part.geometry.clone() : part.geometry;
    if (part.trunk && m.trunkRadius > 0) {
      const p = g.attributes.position,
        ratio = T.MathUtils.clamp(
          m.trunkRadius / (template.baseRadius * Math.sqrt(m.rx * m.ry)),
          0.3,
          2.4,
        );
      for (let i = 0; i < p.count; i++) {
        const s =
          1 + (ratio - 1) * (1 - T.MathUtils.smoothstep(p.getZ(i), 0.05, 0.32));
        p.setXY(i, p.getX(i) * s, p.getY(i) * s);
      }
      g.computeVertexNormals();
      g.computeBoundingSphere();
    }
    const mesh = new T.Mesh(g, part.material);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.treeId = m.id;
    mesh.userData.ownGeometry = part.trunk;
    group.add(mesh);
  }
  return group;
}

export function districtForest(models, xy, map, repaint) {
  const group = new T.Group(),
    directory = "./data/paris-9/arbres/";
  const texture = new T.TextureLoader().load(
    directory + "feuillages.webp",
    repaint,
  );
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const foliage = new T.MeshLambertMaterial({
    map: texture,
    alphaTest: 0.42,
    vertexColors: true,
    side: T.DoubleSide,
  });
  const bark = new T.MeshLambertMaterial({
    vertexColors: true,
    side: T.DoubleSide,
  });
  const tiles = new Map(),
    batches = [];
  for (const tree of models) {
    const [x, y] = xy([tree.lon, tree.lat]),
      key = Math.floor(x / 160) + "," + Math.floor(y / 160);
    if (!tiles.has(key)) tiles.set(key, [buffers(), buffers()]);
    addTree(tree, xy, ...tiles.get(key));
  }
  for (const [wood, leaf] of tiles.values())
    for (const [data, material] of [
      [wood, bark],
      [leaf, foliage],
    ]) {
      const mesh = batch(data, material);
      group.add(mesh);
      batches.push(mesh);
    }
  tiles.clear();
  const assets = new Map(),
    requests = new Map(),
    active = new Map();
  let loader,
    transcoder,
    wrapperURL,
    closed = false;
  function releaseTemplate(template) {
    const materials = new Set();
    for (const p of template.parts) {
      p.geometry.dispose();
      materials.add(p.material);
    }
    for (const material of materials) {
      for (const v of Object.values(material)) if (v?.isTexture) v.dispose();
      material.dispose();
    }
  }
  function update() {
    if (closed || !loader) return;
    const center = map.getCenter(),
      [cx, cy] = xy(center),
      bounds = map.getBounds();
    for (const m of active.values()) m.used = false;
    const candidates =
      map.getPitch() > 2 && map.getZoom() >= 17.25
        ? models
            .filter((m) => m.asset && bounds.contains([m.lon, m.lat]))
            .map((m) => {
              const [x, y] = xy([m.lon, m.lat]);
              return { m, d: Math.hypot(x - cx, y - cy) };
            })
            .filter((e) => e.d < 150)
            .sort((a, b) => a.d - b.d)
            .slice(0, 32)
        : [];
    for (const { m } of candidates) {
      const old = active.get(m.id);
      if (old) {
        old.used = true;
        continue;
      }
      const asset = assets.get(m.asset);
      if (asset) {
        const node = specimen(asset, m, xy);
        group.add(node);
        active.set(m.id, { node, used: true });
        continue;
      }
      if (requests.has(m.asset)) continue;
      requests.set(
        m.asset,
        loader
          .loadAsync(directory + m.asset + ".glb")
          .then((gltf) => {
            const template = prepareAsset(gltf.scene);
            if (closed) {
              releaseTemplate(template);
              return;
            }
            assets.set(m.asset, template);
            update();
          })
          .catch((e) => {
            requests.delete(m.asset);
            console.warn("Modèle botanique", m.asset, e);
          }),
      );
    }
    for (const [id, entry] of active)
      if (!entry.used) {
        group.remove(entry.node);
        for (const n of entry.node.children)
          if (n.userData.ownGeometry) n.geometry.dispose();
        active.delete(id);
      }
    for (const mesh of batches) mesh.userData.select(active);
    repaint();
  }
  group.userData.start = (renderer) => {
    wrapperURL = URL.createObjectURL(
      new Blob([basisWrapper], { type: "text/javascript" }),
    );
    const manager = new T.LoadingManager().setURLModifier((url) =>
      url.endsWith("basis_transcoder.js")
        ? wrapperURL
        : url.endsWith("basis_transcoder.wasm")
          ? basisBinary
          : url,
    );
    transcoder = new KTX2Loader(manager)
      .setTranscoderPath("./")
      .setWorkerLimit(2)
      .detectSupport(renderer);
    loader = new GLTFLoader()
      .setMeshoptDecoder(MeshoptDecoder)
      .setKTX2Loader(transcoder);
    map.on("moveend", update);
    update();
  };
  group.userData.release = () => {
    closed = true;
    map.off("moveend", update);
    transcoder?.dispose();
    if (wrapperURL) URL.revokeObjectURL(wrapperURL);
    for (const mesh of batches) mesh.geometry.dispose();
    texture.dispose();
    foliage.dispose();
    bark.dispose();
    for (const { node } of active.values())
      for (const m of node.children)
        if (m.userData.ownGeometry) m.geometry.dispose();
    for (const asset of assets.values()) releaseTemplate(asset);
  };
  return group;
}
