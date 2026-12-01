import * as T from "three";

const eras = {
  1: "avant 1800",
  2: "1801–1850",
  3: "1851–1914",
  5: "1915–1939",
  6: "1940–1967",
  7: "1968–1975",
  8: "1976–1981",
  9: "1982–1989",
  10: "1990–1999",
  11: "2000–2007",
  12: "depuis 2008",
};

function elevationMaterial(texture) {
  const material = new T.MeshLambertMaterial({
    map: texture,
    vertexColors: true,
    side: T.DoubleSide,
  });
  // Each rectangle in the atlas has four bays, three residential floors and a ground floor.
  // Repeat whole bays and floors in metres so narrow buildings keep full-size windows.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec4 elevation; varying vec4 vElevation;",
      )
      .replace(
        "#include <uv_vertex>",
        "#include <uv_vertex>\nvElevation = elevation;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec4 vElevation;",
      )
      .replace(
        "#include <map_fragment>",
        `
        vec2 repeatUV = vMapUv * vElevation.xy;
        float style = vElevation.z;
        if (style < 4.0) {
          float phase = floor(mod(vElevation.w, 4.0));
          float floorId = floor(repeatUV.y);
          bool shop = floorId < 1.0 && vElevation.w < 4.0;
          float unitH = shop ? .295 : .705 / 3.0;
          float band = shop ? 0.0 : .295 + mod(floorId + phase, 3.0) * unitH;
          vec2 uv = vec2(mod(repeatUV.x + phase, 4.0) / 4.0, band + fract(repeatUV.y) * unitH);
          uv = .5 * (clamp(uv, .002, .998) + vec2(mod(style,2.0), 1.0-floor(style/2.0)));
          vec2 deriv = vec2(.125, unitH*.5);
          diffuseColor *= textureGrad(map, uv, dFdx(repeatUV)*deriv, dFdy(repeatUV)*deriv);
        } else {
          diffuseColor.rgb *= mix(vec3(.78,.76,.72), vec3(.91,.89,.84), smoothstep(0.0, .8, vMapUv.y));
        }
      `,
      );
  };
  return material;
}

function typology(era, rgb) {
  if (era >= 6 && era !== 99) return 3;
  const r = rgb >> 16,
    g = (rgb >> 8) & 255,
    b = rgb & 255;
  if (rgb && r - g > 24 && g - b > 12 && (era === 5 || era === 99)) return 2;
  return era === 3 || era === 5 ? 0 : 1;
}

export function districtWalls(data, directory, map) {
  const atlas = new T.TextureLoader().load(directory + "elevations.webp", () =>
    map.triggerRepaint(),
  );
  atlas.colorSpace = T.SRGBColorSpace;
  atlas.anisotropy = 8;
  const material = elevationMaterial(atlas);
  const groups = new Map(),
    bespoke = new Set(data.authored);
  data.walls.forEach((face, id) => {
    if (bespoke.has(id)) return;
    const [owner, x1, y1, x2, y2, base, top, court, spacing, rgb, shots] = face;
    const dx = (x2 - x1) / 10,
      dy = (y2 - y1) / 10,
      length = Math.hypot(dx, dy);
    if (!length) return;
    const key = Math.floor(x1 / 2800) + "," + Math.floor(y1 / 2800);
    if (!groups.has(key))
      groups.set(key, {
        positions: [],
        uv: [],
        layout: [],
        colors: [],
        indices: [],
        ids: [],
      });
    const group = groups.get(key),
      era = data.periods[owner];
    const nx = (0.085 * dy) / length,
      ny = (-0.085 * dx) / length;
    const style =
      length < 1.85 || (court && base > 0) || top - base < 23
        ? 4
        : typology(era, rgb);
    const bays = Math.max(
      1,
      Math.round(
        length /
          (spacing / 10 || (style === 3 ? 2.45 : 2.8 + (owner % 9) * 0.075)),
      ),
    );
    const floors = Math.max(
      1,
      Math.round((top - base) / (style === 3 ? 31 : 33)),
    );
    const phase = (owner % 4) + (court || !shots.length || base > 10 ? 4 : 0);
    const tint = 0.91 + (owner % 7) * 0.014;
    const channels = rgb
      ? [rgb >> 16, (rgb >> 8) & 255, rgb & 255]
      : [188, 186, 181];
    const color = channels.map((v) =>
      Math.min(1.09, Math.max(0.69, tint + (v - 181) / 390)),
    );
    const start = group.ids.length * 4;
    group.ids.push(id);
    group.positions.push(
      x1 / 10 + nx,
      y1 / 10 + ny,
      base / 10,
      x2 / 10 + nx,
      y2 / 10 + ny,
      base / 10,
      x2 / 10 + nx,
      y2 / 10 + ny,
      top / 10,
      x1 / 10 + nx,
      y1 / 10 + ny,
      top / 10,
    );
    group.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    for (let i = 0; i < 4; i++) {
      group.layout.push(bays, floors, style, phase);
      group.colors.push(...color);
    }
    group.indices.push(
      start,
      start + 1,
      start + 2,
      start,
      start + 2,
      start + 3,
    );
  });
  return [...groups.values()].map(
    ({ positions, uv, layout, colors, indices, ids }) => {
      const geometry = new T.BufferGeometry();
      for (const [name, values, n] of [
        ["position", positions, 3],
        ["uv", uv, 2],
        ["color", colors, 3],
        ["elevation", layout, 4],
      ]) {
        geometry.setAttribute(name, new T.Float32BufferAttribute(values, n));
      }
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      const mesh = new T.Mesh(geometry, material);
      mesh.receiveShadow = true;
      mesh.userData.facadeAt = (triangle) => {
        const wall = data.walls[ids[Math.floor(triangle / 2)]],
          photos = wall[10].map((i) => data.shots[i]);
        return {
          kind: photos.length ? "conditioned" : "estimated",
          era: eras[data.periods[wall[0]]],
          photos,
        };
      };
      return mesh;
    },
  );
}

async function roofGeometry(url, bounds, xy, signal, ranges, materials) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Maillage de toiture indisponible");
  const content = response.headers.get("content-encoding")?.includes("gzip")
    ? response
    : new Response(response.body.pipeThrough(new DecompressionStream("gzip")));
  const buffer = await content.arrayBuffer(),
    header = new DataView(buffer);
  const n = header.getUint32(0, true),
    indices = header.getUint32(4, true);
  const coords = new Int16Array(buffer, 8, 3 * n);
  const vertices = Float32Array.from(coords, (v) => v / 10),
    uv = new Float32Array(2 * n);
  const [west, south] = xy(bounds.slice(0, 2)),
    [east, north] = xy(bounds.slice(2));
  for (let i = 0; i < n; i++) {
    uv[2 * i] = (vertices[3 * i] - west) / (east - west);
    uv[2 * i + 1] = (vertices[3 * i + 1] - south) / (north - south);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.BufferAttribute(vertices, 3));
  geometry.setAttribute("uv", new T.BufferAttribute(uv, 2));
  geometry.setIndex(
    new T.BufferAttribute(
      new Uint32Array(buffer.slice(8 + 6 * n), 0, indices),
      1,
    ),
  );
  const finish = new Uint8Array(n),
    index = geometry.index.array;
  let start = 0;
  for (const [end, owner] of ranges) {
    if (materials[owner])
      for (let i = 3 * start; i < 3 * end; i++) finish[index[i]] = 1;
    start = end;
  }
  geometry.setAttribute("surveyedFinish", new T.BufferAttribute(finish, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function roofMaterial() {
  const material = new T.MeshLambertMaterial({
    color: 0xbcbcc0,
    side: T.DoubleSide,
  });
  // On steep pitches the near-nadir photograph has little useful resolution.
  // Keep the aerial colour and supply a scale-correct sheet-metal finish there.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float surveyedFinish; varying float keepFinish; varying vec3 roofPoint;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nroofPoint = position; keepFinish = surveyedFinish;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying float keepFinish; varying vec3 roofPoint;",
      )
      .replace(
        "#include <map_fragment>",
        `
        #include <map_fragment>
        #ifdef USE_MAP
          vec3 n = normalize(cross(dFdx(roofPoint), dFdy(roofPoint)));
          if(n.z<0.) n=-n;
          float chroma=max(diffuseColor.r,max(diffuseColor.g,diffuseColor.b))-min(diffuseColor.r,min(diffuseColor.g,diffuseColor.b));
          float steep = (1.-smoothstep(.42,.8,n.z))*(1.-keepFinish)*(1.-smoothstep(.05,.16,chroma));
          float angle = floor(atan(n.y,n.x)*12./3.14159265+.5)*3.14159265/12.;
          float sheet = dot(roofPoint.xy,vec2(-sin(angle),cos(angle)))/.62;
          float edge = min(fract(sheet),1.-fract(sheet));
          float aa = max(.008,fwidth(sheet));
          float rib = (1.-smoothstep(.006,.019+aa,edge))*(1.-smoothstep(.18,.75,aa));
          vec3 metal = vec3(.32,.33,.34) * (.89+.11*clamp(dot(diffuseColor.rgb,vec3(.3,.59,.11))*3.,0.,1.));
          diffuseColor.rgb = mix(diffuseColor.rgb,mix(diffuseColor.rgb,metal,.72)*(1.-rib*.32),steep);
        #endif
      `,
      );
  };
  return material;
}

export function districtRoofs(xy, roofs, directory, map, repaint) {
  const measured = new Set(roofs.measured);
  const loader = new T.TextureLoader();
  return roofs.groups.map(({ name, bounds, triangleEnds }) => {
    const material = roofMaterial();
    const mesh = new T.Mesh(new T.BufferGeometry(), material);
    mesh.castShadow = mesh.receiveShadow = mesh.userData.isRoof = true;
    mesh.userData.roofAt = (triangle, height) => {
      const owner = triangleEnds.find(([end]) => triangle < end)?.[1];
      return {
        height,
        covering: { T: "tuile", M: "minéral", V: "végétal" }[
          roofs.materials[owner]
        ],
        measured: measured.has(owner),
        recovered: Object.hasOwn(roofs.recovered, owner),
      };
    };
    let pending,
      loaded = false,
      disposed = false,
      requested;
    function update() {
      const visible =
        mesh.visible &&
        map.getPitch() > 2 &&
        map.getBounds().intersects(bounds);
      if (!visible) {
        pending?.abort();
        pending = null;
        if (requested) {
          requested = null;
          material.map?.dispose();
          material.map = null;
          material.needsUpdate = true;
          material.color.set(0xbcbcc0);
        }
        return;
      }
      if (!loaded && !pending) {
        const request = new AbortController();
        pending = request;
        roofGeometry(
          directory + name + ".bin.gz",
          bounds,
          xy,
          request.signal,
          triangleEnds,
          roofs.materials,
        )
          .then((geometry) => {
            if (disposed || request.signal.aborted) {
              geometry.dispose();
              return;
            }
            mesh.geometry.dispose();
            mesh.geometry = geometry;
            loaded = true;
            repaint();
          })
          .catch((error) => {
            if (!request.signal.aborted) console.warn(name, error);
          })
          .finally(() => {
            if (pending === request) pending = null;
          });
      }
      const file = name + (map.getZoom() >= 17 ? ".webp" : "-preview.webp");
      if (requested === file) return;
      requested = file;
      loader.load(
        directory + file,
        (texture) => {
          if (disposed || requested !== file) {
            texture.dispose();
            return;
          }
          texture.colorSpace = T.SRGBColorSpace;
          texture.anisotropy = 4;
          material.map?.dispose();
          material.map = texture;
          material.color.set(0xffffff);
          material.needsUpdate = true;
          map.triggerRepaint();
        },
        undefined,
        () => {
          if (requested === file) requested = null;
        },
      );
    }
    mesh.userData.updateTexture = update;
    mesh.userData.releaseTextures = () => {
      disposed = true;
      pending?.abort();
      map.off("moveend", update);
      material.map?.dispose();
    };
    map.on("moveend", update);
    return mesh;
  });
}
