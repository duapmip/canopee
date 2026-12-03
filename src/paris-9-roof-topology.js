import * as T from "three";

// Preserve triangle order for picking. A shared vertex can have several normals
// and several finishes, for example where a zinc roof meets a slate mansard.
export function roofGeometryWithCreases(
  vertices,
  uv,
  index,
  surfaces,
  faceFinish,
  facePitch,
) {
  const groups = new Array(vertices.length / 3);
  const position = [],
    mapped = [],
    finishes = [],
    pitches = [],
    remapped = new Uint32Array(index.length);
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3();
  const limit = Math.cos((38 * Math.PI) / 180);
  for (let t = 0; t < index.length; t += 3) {
    a.fromArray(vertices, 3 * index[t]);
    b.fromArray(vertices, 3 * index[t + 1]).sub(a);
    c.fromArray(vertices, 3 * index[t + 2]).sub(a);
    const normal = b.cross(c).normalize(),
      finish = faceFinish[t / 3],
      pitch = facePitch?.[t / 3] ?? 0;
    for (let j = t; j < t + 3; j++) {
      const k = index[j],
        groupsAtVertex = groups[k] ?? (groups[k] = []);
      let group = groupsAtVertex.find(
        (g) =>
          g.finish === finish &&
          g.pitch === pitch &&
          (g.normal.dot(normal) >= limit || !normal.lengthSq()),
      );
      if (!group) {
        group = {
          finish,
          pitch,
          normal: normal.clone(),
          id: position.length / 3,
        };
        groupsAtVertex.push(group);
        position.push(
          vertices[3 * k],
          vertices[3 * k + 1],
          vertices[3 * k + 2],
        );
        pitches.push(
          (Math.floor(pitch / 90) * Math.PI) / 180,
          ((pitch % 90) * Math.PI) / 180,
        );
        mapped.push(uv[2 * k], uv[2 * k + 1]);
        finishes.push(
          finish,
          surfaces[4 * k + 1],
          surfaces[4 * k + 2],
          surfaces[4 * k + 3],
        );
      }
      remapped[j] = group.id;
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(position, 3));
  geo.setAttribute("uv", new T.Float32BufferAttribute(mapped, 2));
  geo.setAttribute("roofPitch", new T.Float32BufferAttribute(pitches, 2));
  geo.setAttribute("roofSurface", new T.Float32BufferAttribute(finishes, 4));
  geo.setIndex(new T.BufferAttribute(remapped, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
