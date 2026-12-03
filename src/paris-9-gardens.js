import * as T from "three";

// Coordinates are decimetres in the same east/north frame as the roof survey.
const surfaces = {
  lawn: ["park-lawn.webp", 1.4, 0xffffff],
  low: ["park-lawn.webp", 1.4, 0xe6e5cb],
  bed: ["park-bed.webp", 2.5, 0xf3ffef],
  gravel: ["park-gravel.webp", 2.7, 0xffffff],
  base: ["park-gravel.webp", 2.7, 0xfff8e9],
  paving: ["walk.webp", 3, 0xddd8cf],
  court: ["walk.webp", 3, 0xe2dfd7],
  pitch: ["road.webp", 4, 0xb9c4c0],
  play: ["park-gravel.webp", 2.7, 0xd5b996],
  water: [null, 1, 0x668d8c],
};

export function gardenMeshes(parks, directory, repaint) {
  const batches = new Map(),
    textures = new Map(),
    loader = new T.TextureLoader();
  for (const park of parks) {
    for (const [kind, rings] of park.surfaces) {
      if (!batches.has(kind))
        batches.set(kind, { position: [], uv: [], index: [] });
      const { position, uv, index } = batches.get(kind);
      const points = rings.map((r) =>
        r.map(([x, y]) => new T.Vector2(x / 10, y / 10)),
      );
      const triangles = T.ShapeUtils.triangulateShape(
        points[0],
        points.slice(1),
      );
      const offset = position.length / 3,
        scale = surfaces[kind][1];
      for (const { x, y } of points.flat()) {
        position.push(x, y, 0.045);
        uv.push(x / scale, y / scale);
      }
      for (const tri of triangles) index.push(...tri.map((i) => offset + i));
    }
  }
  return [...batches].map(([kind, { position, uv, index }]) => {
    const [file, , color] = surfaces[kind];
    if (file && !textures.has(file)) {
      const tex = loader.load(directory + file, repaint);
      tex.colorSpace = T.SRGBColorSpace;
      tex.wrapS = tex.wrapT = T.RepeatWrapping;
      tex.anisotropy = 8;
      textures.set(file, tex);
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute(
      "position",
      new T.Float32BufferAttribute(position, 3),
    );
    geometry.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const mesh = new T.Mesh(
      geometry,
      new T.MeshLambertMaterial({
        color,
        map: textures.get(file) ?? null,
        side: T.DoubleSide,
      }),
    );
    // A material can share its scan with another surface. Dispose it once.
    mesh.userData.releaseTextures = () => {
      textures.get(file)?.dispose();
      textures.delete(file);
    };
    return mesh;
  });
}
