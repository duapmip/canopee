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

async function roofGeometry(
  url,
  bounds,
  xy,
  signal,
  ranges,
  materials,
  bearings,
  finishes,
) {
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
  const surface = new Float32Array(2 * n),
    index = geometry.index.array;
  let start = 0;
  for (const [end, owner] of ranges) {
    const finish = { T: 1, M: 2, V: 3 }[materials[owner]] ?? 0;
    for (let i = 3 * start; i < 3 * end; i++) {
      const k = 2 * index[i];
      surface[k] = finish;
      surface[k + 1] = bearings[owner];
    }
    start = end;
  }
  for (const [a, b, style] of finishes ?? []) {
    for (let i = 3 * a; i < 3 * b; i++) surface[2 * index[i]] = style;
  }
  geometry.setAttribute("roofSurface", new T.BufferAttribute(surface, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function roofMaterial(grain) {
  const material = new T.MeshPhongMaterial({
    color: 0xbcbcc0,
    side: T.DoubleSide,
    shininess: 14,
    specular: 0x292d30,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.roofGrain = { value: grain };
    const varyings = "varying vec3 roofPoint; varying vec2 vRoofSurface;";
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec2 roofSurface; " + varyings,
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nroofPoint=position;vRoofSurface=roofSurface;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform sampler2D roofGrain; " + varyings,
      )
      .replace(
        "#include <map_fragment>",
        `
        #include <map_fragment>
        float roofBump=0.;
        #ifdef USE_MAP
          vec3 n=normalize(cross(dFdx(roofPoint),dFdy(roofPoint)));
          if(n.z<0.) n=-n;
          vec2 eave=vec2(cos(vRoofSurface.y),sin(vRoofSurface.y));
          vec2 side=vec2(-eave.y,eave.x);
          if(abs(dot(n.xy,eave))>abs(dot(n.xy,side))) { vec2 old=eave; eave=side;side=-old; }
          vec2 metres=vec2(dot(roofPoint.xy,eave),dot(roofPoint.xy,side));
          vec3 grain=texture2D(roofGrain,metres/3.).rgb-.5;
          float y=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
          float chroma=max(diffuseColor.r,max(diffuseColor.g,diffuseColor.b))-min(diffuseColor.r,min(diffuseColor.g,diffuseColor.b));
          float clay=vRoofSurface.x==1. ? 1. : (vRoofSurface.x==0. ? smoothstep(.05,.17,diffuseColor.r-diffuseColor.b) : 0.);
          float steepFace=1.-smoothstep(.48,.91,n.z);
          float slate=(1.-clay)*steepFace*(1.-smoothstep(.40,.64,y));
          float metal=vRoofSurface.x==0. ? (1.-clay)*(1.-slate)*(1.-smoothstep(.085,.20,chroma)):0.;
          float pitch=smoothstep(.04,.28,n.z);
          float detail=pitch*(vRoofSurface.x==3. ? 0. : 1.);
          float sheet=metres.x/.57,aa=max(fwidth(sheet),.006),edge=abs(fract(sheet+.5)-.5);
          float raised=(1.-smoothstep(.012,.029+aa,edge))*(1.-smoothstep(.12,.75,aa));
          float closeUp=1.-smoothstep(.12,.52,max(length(dFdx(metres)),length(dFdy(metres))));
          float steep=1.-smoothstep(.40,.92,n.z);
          float detailWeight=closeUp*detail;
          // Keep the aerial footprint of skylights, vegetation and chimneys. On a
          // steep face a few orthophoto pixels can span a whole storey.
          float localMean=dot(textureLod(map,vMapUv,2.4).rgb,vec3(.2126,.7152,.0722));
          float edges=clamp(y-localMean,-.11,.16);
          vec3 slateColor=mix(vec3(.105,.128,.153),vec3(.19,.21,.23),smoothstep(.045,.28,localMean))+edges*.54;
          vec3 zincColor=mix(vec3(.255,.277,.294),vec3(.385,.402,.410),smoothstep(.075,.52,localMean))+edges*.71;
          diffuseColor.rgb=mix(diffuseColor.rgb,slateColor,detailWeight*slate*(.55+.33*steep));
          diffuseColor.rgb=mix(diffuseColor.rgb,zincColor,detailWeight*metal*(.60+.23*steep));
          float glint=1.-smoothstep(.012,.029+aa,abs(fract(sheet+.47)-.5));
          float course=metres.y/2.5+.5*mod(floor(sheet),2.);
          float lap=(1.-smoothstep(.002,.009+fwidth(course),abs(fract(course+.5)-.5)))*(1.-smoothstep(.03,.25,fwidth(course)));
          float grainValue=clay*grain.g*1.05+slate*grain.r*1.25+metal*grain.b*.56;
          diffuseColor.rgb*=1.+detailWeight*(grainValue+metal*(.22*glint-.46*raised-.16*lap));
          // On upright edges the orthophoto sees the cap. Give these sides a matte finish.
          float upright=1.-smoothstep(.06,.30,n.z);
          vec3 flashing=mix(vec3(.20,.22,.23),vec3(.39,.34,.29),clay);
          diffuseColor.rgb=mix(diffuseColor.rgb,flashing,upright*.80);
          if(vRoofSurface.x==10.) {
            // The inspected zinc roof has its own reconstructed dormers and chimney banks.
            // Suppress baked shadows beneath these fittings as the time slider relights them.
            float patina=clamp(localMean,.08,.54);
            float joint=clamp(.19*glint-.35*raised-.12*lap,-.4,.2);
            vec3 alloy=mix(vec3(.23,.265,.29),vec3(.39,.415,.43),patina);
            diffuseColor.rgb=mix(diffuseColor.rgb,alloy*(1.+closeUp*(joint+grain.b*.28)),.94);
          }
          if(vRoofSurface.x==11.) diffuseColor.rgb=vec3(.142,.163,.186)*(1.+grain.r*.47);
          if(vRoofSurface.x==4.) diffuseColor.rgb=mix(vec3(.067,.115,.15),vec3(.24,.34,.41),.5+.5*sin(roofPoint.z*3.));
          if(vRoofSurface.x==5.) diffuseColor.rgb=vec3(.115,.135,.15);
          if(vRoofSurface.x==6.) diffuseColor.rgb=vec3(.40,.42,.425);
          if(vRoofSurface.x==7.) diffuseColor.rgb=vec3(.55,.45,.355);
          if(vRoofSurface.x==8.) diffuseColor.rgb=vec3(.41,.19,.105);
          roofBump=detailWeight*(.055*slate*grain.r+.060*clay*grain.g+.026*metal*raised);
        #endif
      `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
        #include <normal_fragment_maps>
        vec3 sx=dFdx(-vViewPosition),sy=dFdy(-vViewPosition);
        vec3 faceNormal=normalize(cross(sx,sy));
        normal=normalize(mix(normal,faceNormal*sign(dot(faceNormal,normal)),.24));
        vec3 s=cross(sy,normal),t=cross(normal,sx);
        float det=dot(sx,s);
        if(abs(det)>1e-8) normal=normalize(abs(det)*normal-sign(det)*(dFdx(roofBump)*s+dFdy(roofBump)*t));
      `,
      );
  };
  return material;
}

function roofBearing(feature, xy) {
  const polygon =
    feature.geometry.type === "Polygon"
      ? feature.geometry.coordinates
      : feature.geometry.coordinates[0];
  const ring = polygon[0];
  let max = 0,
    angle = 0,
    previous = xy(ring[0]);
  for (const coord of ring.slice(1)) {
    const current = xy(coord),
      dx = current[0] - previous[0],
      dy = current[1] - previous[1],
      length = dx * dx + dy * dy;
    if (length > max) {
      max = length;
      angle = Math.atan2(dy, dx);
    }
    previous = current;
  }
  return angle;
}

export function districtRoofs(xy, roofs, directory, map, repaint, volumes) {
  const measured = new Set(roofs.measured),
    planar = new Set(roofs.planar);
  const loader = new T.TextureLoader();
  const grain = loader.load(directory + "roof-grain.webp", () =>
    map.triggerRepaint(),
  );
  grain.wrapS = grain.wrapT = T.RepeatWrapping;
  grain.anisotropy = 8;
  const bearings = volumes.features.map((f) => roofBearing(f, xy));
  let references = roofs.groups.length;
  return roofs.groups.map(({ name, bounds, triangleEnds, finishes }) => {
    const material = roofMaterial(grain);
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
        planar: planar.has(owner),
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
          bearings,
          finishes,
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
      if (--references === 0) grain.dispose();
      pending?.abort();
      map.off("moveend", update);
      material.map?.dispose();
    };
    map.on("moveend", update);
    return mesh;
  });
}
