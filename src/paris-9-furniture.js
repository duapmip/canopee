import * as T from "three";

// Point inventories provide positions. The small physical symbols show equipment type,
// without implying a measured footprint, bearing or number of docks.
export function streetFurniture(features, xy) {
  const kinds = { velib: [], fontaine: [], wallace: [], corbeille: [] };
  for (const f of features) {
    let kind = f.properties.kind;
    if (kind === "fontaine" && /Wallace/i.test(f.properties.name))
      kind = "wallace";
    kinds[kind]?.push(xy(f.geometry.coordinates));
  }
  const meshes = [];
  const cylinder = (top, bottom, h, segments = 12) =>
    new T.CylinderGeometry(top, bottom, h, segments).rotateX(Math.PI / 2);
  function part(kind, geometry, color, x, y, z) {
    const material = new T.MeshLambertMaterial({ color });
    const mesh = new T.InstancedMesh(geometry, material, kinds[kind].length);
    kinds[kind].forEach(([east, north], i) =>
      mesh.setMatrixAt(
        i,
        new T.Matrix4().makeTranslation(east + x, north + y, z),
      ),
    );
    mesh.userData.equipment = kind === "wallace" ? "fontaine" : kind;
    mesh.visible = false;
    meshes.push(mesh);
  }
  part("velib", new T.BoxGeometry(0.37, 0.23, 1.52), 0x637469, 0, 0, 0.76);
  part("velib", new T.BoxGeometry(0.34, 0.25, 0.36), 0x94b95a, 0, 0, 1.46);
  part("fontaine", cylinder(0.13, 0.21, 0.9), 0x45736a, 0, 0, 0.45);
  part("fontaine", cylinder(0.26, 0.17, 0.12), 0x75918b, 0, 0, 0.94);
  part("wallace", cylinder(0.29, 0.48, 0.75), 0x244d40, 0, 0, 0.375);
  part("wallace", cylinder(0.46, 0.35, 0.15), 0x396451, 0, 0, 0.81);
  for (const [x, y] of [
    [-0.25, -0.25],
    [-0.25, 0.25],
    [0.25, 0.25],
    [0.25, -0.25],
  ])
    part("wallace", cylinder(0.055, 0.078, 0.92), 0x285443, x, y, 1.34);
  part("wallace", cylinder(0.09, 0.55, 0.31, 20), 0x396451, 0, 0, 1.93);
  part("wallace", cylinder(0.03, 0.07, 0.14), 0x305a48, 0, 0, 2.14);
  part("corbeille", cylinder(0.235, 0.185, 0.64), 0x4c5753, 0, 0, 0.39);
  part(
    "corbeille",
    new T.TorusGeometry(0.23, 0.026, 6, 16),
    0x848f86,
    0,
    0,
    0.723,
  );
  return meshes;
}

export function trialModel({ point, kind }, xy) {
  const group = new T.Group();
  group.position.set(...xy(point), 0);
  function add(geometry, color, x, y, z) {
    const material = new T.MeshLambertMaterial({ color, side: T.DoubleSide });
    const mesh = new T.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  }
  const pole = (radius, height) =>
    new T.CylinderGeometry(radius, radius * 1.12, height, 12).rotateX(
      Math.PI / 2,
    );
  if (kind === "arbre") {
    add(pole(0.15, 5.5), 0x6a5947, 0, 0, 2.75);
    add(new T.SphereGeometry(1, 32, 20), 0x609557, 0, 0, 5.5).scale.set(
      3,
      3,
      2.5,
    );
  } else {
    add(new T.PlaneGeometry(6, 4), 0xf0cd91, 0, 0, 3.5);
    for (const x of [-3, 3])
      for (const y of [-2, 2]) add(pole(0.045, 3.5), 0x566258, x, y, 1.75);
  }
  return group;
}
