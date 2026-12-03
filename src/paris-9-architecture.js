import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export async function loadGarnier(directory) {
  const response = await fetch(directory + "garnier.json");
  if (!response.ok) throw new Error("Index du Palais Garnier indisponible");
  const meta = await response.json();
  const { scene } = await new GLTFLoader().loadAsync(directory + meta.model);
  const parts = [];
  scene.traverse((item) => {
    if (item.isMesh) parts.push(item);
  });
  if (!parts.length) throw new Error("Modèle du Palais Garnier vide");
  return {
    meta,
    meshes(xy, repaint) {
      const anchor = xy(meta.anchor);
      const photo = new T.TextureLoader().load(
        directory + "monument-garnier.webp",
        repaint,
      );
      const roof = new T.TextureLoader().load(
        directory + "garnier-toiture.webp",
        repaint,
      );
      roof.colorSpace = T.SRGBColorSpace;
      roof.anisotropy = 8;
      photo.colorSpace = T.SRGBColorSpace;
      photo.anisotropy = 8;
      const visibility = { value: 1 };
      for (const mesh of parts) {
        mesh.removeFromParent();
        mesh.rotation.x = Math.PI / 2;
        mesh.position.set(...anchor, 0);
        mesh.userData.monument = meta;
        mesh.userData.setPhoto = (enabled) => {
          visibility.value = Number(enabled);
        };
        mesh.material.onBeforeCompile = (shader) => {
          shader.uniforms.palaceRoof = { value: roof };
          shader.uniforms.frontPhoto = { value: photo };
          shader.uniforms.frontStrength = visibility;
          shader.vertexShader =
            "varying vec3 palacePoint; varying vec3 palaceNormal;\n" +
            shader.vertexShader.replace(
              "#include <begin_vertex>",
              "#include <begin_vertex>\n palacePoint=position; palaceNormal=normal;",
            );
          shader.fragmentShader =
            "varying vec3 palacePoint; varying vec3 palaceNormal; uniform sampler2D palaceRoof; uniform sampler2D frontPhoto; uniform float frontStrength;\n" +
            shader.fragmentShader.replace(
              "#include <map_fragment>",
              `#include <map_fragment>
          vec2 roofUv=(vec2(palacePoint.x,-palacePoint.z)+vec2(54.,82.))/vec2(108.,164.);
          vec3 survey=texture2D(palaceRoof,roofUv).rgb;
          float slope=smoothstep(.15,.80,abs(palaceNormal.y));
          float cover=smoothstep(14.,21.,palacePoint.y)*slope;
          diffuseColor.rgb=mix(diffuseColor.rgb,survey*.95,cover*.88*frontStrength);
          vec2 offset=vec2(palacePoint.x,-palacePoint.z)-vec2(-8.440,-75.558);
          vec2 outwards=vec2(.2434,-.9699);
          vec2 uv=vec2(dot(offset,vec2(.9699,.2434))/55.9,palacePoint.y/30.6);
          float depth=dot(offset,outwards);
          float facing=dot(normalize(vec2(palaceNormal.x,-palaceNormal.z)+vec2(.00001)),outwards);
          float weight=smoothstep(-7.,-4.,depth)*(1.-smoothstep(2.,3.,depth))*smoothstep(.15,.83,facing)*(1.-smoothstep(.45,.82,abs(palaceNormal.y)));
          if(all(greaterThanEqual(uv,vec2(0.))) && all(lessThanEqual(uv,vec2(1.)))) diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(frontPhoto,uv).rgb,weight*.83*frontStrength);`,
            );
        };
      }
      parts[0].userData.releaseTextures = () => {
        photo.dispose();
        roof.dispose();
      };
      return parts;
    },
  };
}

// Folded caps sit on convex junctions of surveyed planes. Flat and uncertain roofs stay plain.
export function ridgeCaps(edges, eaves = []) {
  const positions = [],
    colors = [],
    indices = [];
  for (const [ax, ay, az, bx, by, bz, clay] of edges) {
    const angle = Math.atan2(by - ay, bx - ax),
      nx = -Math.sin(angle) * 0.14,
      ny = Math.cos(angle) * 0.14;
    const a = [ax / 10, ay / 10, az / 10 + 0.11],
      b = [bx / 10, by / 10, bz / 10 + 0.11];
    const col = new T.Color(clay ? 0x9f7158 : 0x889098);
    for (const side of [-1, 1]) {
      const flank = (p) => [p[0] + side * nx, p[1] + side * ny, p[2] - 0.16];
      const l = flank(a),
        r = flank(b);
      const k = positions.length / 3;
      indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
      for (const point of [a, l, b, r]) {
        positions.push(...point);
        colors.push(col.r, col.g, col.b);
      }
    }
  }
  // A folded zinc edge follows only measured, outward-draining eaves above an exposed wall.
  const metal = new T.Color(0x989d9e);
  for (const [ax, ay, az, bx, by, bz] of eaves) {
    const run = Math.hypot(bx - ax, by - ay),
      nx = (ay - by) / run,
      ny = (bx - ax) / run;
    const profile = (x, y, z) =>
      [
        [0, -0.015],
        [0.075, -0.075],
        [0.16, -0.062],
        [0.18, 0.012],
      ].map(([out, up]) => [x / 10 + nx * out, y / 10 + ny * out, z / 10 + up]);
    const a = profile(ax, ay, az),
      b = profile(bx, by, bz);
    const k = positions.length / 3;
    for (const point of [...a, ...b]) {
      positions.push(...point);
      colors.push(metal.r, metal.g, metal.b);
    }
    for (let i = 0; i < 3; i++) {
      const j = k + i;
      indices.push(j, j + 4, j + 1, j + 1, j + 4, j + 5);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new T.Mesh(
    geo,
    new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }),
  );
}
