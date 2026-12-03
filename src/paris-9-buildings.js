import * as T from "three";
import { roofGeometryWithCreases } from "./paris-9-roof-topology.js";
import { MercatorCoordinate } from "maplibre-gl";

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

export function districtWalls(data, directory, map, omitted) {
  const atlas = new T.TextureLoader().load(directory + "elevations.webp", () =>
    map.triggerRepaint(),
  );
  atlas.colorSpace = T.SRGBColorSpace;
  atlas.anisotropy = 8;
  const material = elevationMaterial(atlas);
  const frame = MercatorCoordinate.fromLngLat([2.338, 48.877]);
  const unit = frame.meterInMercatorCoordinateUnits();
  const wallPoint = (x, y) =>
    new MercatorCoordinate(frame.x + (x * unit) / 10, frame.y - (y * unit) / 10)
      .toLngLat()
      .toArray();
  const groups = new Map(),
    bespoke = new Set(data.authored);
  data.walls.forEach((face, id) => {
    if (bespoke.has(id) || omitted?.has(face[0])) return;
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
      length < 1.85 ||
      (base > 35 && !shots.length) ||
      (court && base > 0) ||
      top - base < 23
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
          a: wallPoint(wall[1], wall[2]),
          b: wallPoint(wall[3], wall[4]),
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
  omitted,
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
  const index = new Uint32Array(buffer.slice(8 + 6 * n), 0, indices);
  const surface = new Float32Array(4 * n),
    faceFinish = new Uint8Array(indices / 3);
  const dome = xy([2.33173, 48.871978]);
  let start = 0;
  for (const [end, owner] of ranges) {
    if (omitted?.has(owner)) {
      index.fill(index[start * 3], start * 3, end * 3);
      start = end;
      continue;
    }
    const finish = { T: 1, M: 2, V: 3 }[materials[owner]] ?? 0;
    const [bearing, ox, oy] = bearings[owner];
    for (let i = 3 * start; i < 3 * end; i++) {
      const k = 4 * index[i];
      const v = 3 * index[i];
      if (i % 3 === 0) {
        faceFinish[i / 3] =
          owner === 8141 &&
          Math.hypot(vertices[v] - dome[0], vertices[v + 1] - dome[1]) < 17 &&
          vertices[v + 2] > 40
            ? 12
            : owner === 8145
              ? 13
              : finish;
      }
      surface[k + 1] = bearing;
      surface[k + 2] = ox;
      surface[k + 3] = oy;
    }
    start = end;
  }
  for (const [a, b, style] of finishes ?? []) faceFinish.fill(style, a, b);
  return roofGeometryWithCreases(vertices, uv, index, surface, faceFinish);
}

function roofMaterial(colors, normals, domeCenter) {
  const material = new T.MeshPhongMaterial({
    color: 0xbcbcc0,
    side: T.DoubleSide,
    shininess: 24,
    specular: 0x4c5359,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.roofColors = { value: colors };
    shader.uniforms.roofNormals = { value: normals };
    shader.uniforms.domeCenter = { value: domeCenter };
    const varyings =
      "varying vec3 roofPoint; varying vec4 vRoofSurface; varying vec3 roofNormal;";
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec4 roofSurface; " + varyings,
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nroofPoint=position;vRoofSurface=roofSurface;roofNormal=normal;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform sampler2D roofColors; uniform sampler2D roofNormals; uniform vec2 domeCenter; " +
          varyings +
          `
          vec3 materialSample(sampler2D source, vec2 tile, vec2 uv) {
            return textureGrad(source,.5*(tile+.002+fract(uv)*.996),.498*dFdx(uv),.498*dFdy(uv)).rgb;
          }`,
      )
      .replace(
        "#include <map_fragment>",
        `
        #include <map_fragment>
        vec2 surfaceUv=vec2(0.), reliefXY=vec2(0.);
        float reflectance=.32;
        #ifdef USE_MAP
          vec3 n=normalize(cross(dFdx(roofPoint),dFdy(roofPoint)));
          if(n.z<0.) n=-n;
          vec2 eave=vec2(cos(vRoofSurface.y),sin(vRoofSurface.y));
          vec2 slope=vec2(-eave.y,eave.x);
          // Three fixed metric projections share the same origin across a whole building.
          // Blend their samples at hips and dormers instead of rotating UVs per triangle.
          vec2 local=roofPoint.xy-vRoofSurface.zw;
          vec2 metres=vec2(dot(local,eave),dot(local,slope));
          vec2 front=vec2(metres.x,roofPoint.z), side=vec2(metres.y,roofPoint.z);
          vec3 smoothN=normalize(roofNormal);
          vec3 axes=abs(vec3(smoothN.z,dot(smoothN.xy,slope),dot(smoothN.xy,eave)));
          vec3 blend=pow(axes,vec3(4.));
          blend/=max(.0001,dot(blend,vec3(1.)));
          float pixel=max(length(dFdx(roofPoint)),length(dFdy(roofPoint)));
          float detail=1.-smoothstep(.085,.65,pixel);
          float finish=floor(vRoofSurface.x+.5);
          vec3 aerial=diffuseColor.rgb;
          vec3 base=textureLod(map,vMapUv,3.8).rgb;
          float y=dot(base,vec3(.2126,.7152,.0722));
          float clay=float(finish==1. || (finish==0. && base.r-base.b>.095));
          float slate=float(finish==11. || (finish==0. && n.z<.83 && y<.39 && clay<.5));
          float metal=float(finish==10. || finish==13. || (finish==0. && clay+slate<.5 && max(base.r,max(base.g,base.b))-min(base.r,min(base.g,base.b))<.15));
          vec2 tile=clay>.5 ? vec2(0,1) : vec2(slate,0);
          float metresPerTile=clay>.5 ? 2.45 : (slate>.5 ? 2.8 : 2.28);
          surfaceUv=metres/metresPerTile;
          vec3 swatch=blend.x*materialSample(roofColors,tile,surfaceUv)
            +blend.y*materialSample(roofColors,tile,front/metresPerTile)
            +blend.z*materialSample(roofColors,tile,side/metresPerTile);
          vec3 packedSurface=materialSample(roofNormals,tile,surfaceUv);
          float weight=detail*max(metal,max(slate,clay));
          float up=smoothstep(.15,.55,abs(smoothN.z));
          // Retain the actual skylights, chimneys and material changes seen by IGN.
          // A nadir photo has no information about a vertical dormer cheek.
          float grain=dot(swatch,vec3(.2126,.7152,.0722));
          float modulation=clamp(1.+(grain-.32)*.65,.84,1.22);
          vec3 coating=swatch*(.85+.48*y);
          diffuseColor.rgb=mix(mix(coating,base,.30),aerial*mix(1.,modulation,weight),up);
          // At street scale aerial pixels contain the shadows of dormers already
          // modelled in 3D. Separate their low-frequency tint from the surface grain.
          float closeUp=detail*smoothstep(.03,.24,up);
          float fitted=float(finish==10. || finish==11.);
          if(slate>.5) coating=mix(coating,vec3(.76,.85,1.)*dot(coating,vec3(.2126,.7152,.0722)),.65);
          vec3 castFree=coating*(.84+.16*clamp(y/.28,0.,1.5));
          float photometricWeight=mix(.47,.95,fitted)*max(metal,max(slate,clay));
          diffuseColor.rgb=mix(diffuseColor.rgb,castFree,photometricWeight*closeUp);
          if(metal>.5 && finish!=12.) {
            // Rolled zinc joints run up the slope, one every 57 cm. Fade the
            // profile before it becomes narrower than a screen pixel.
            vec2 sheet=metres/.57;
            vec2 fw=max(fwidth(sheet),vec2(.004));
            vec2 distanceToJoint=abs(fract(sheet+.5)-.5);
            vec2 seam=(1.-smoothstep(vec2(.012),vec2(.029)+fw,distanceToJoint))*(1.-smoothstep(vec2(.12),vec2(.46),fw));
            float joint=mix(seam.x,seam.y,blend.z);
            diffuseColor.rgb*=1.-joint*.32*closeUp;
          }
          if(finish==13.) diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.18,.31,.28),smoothstep(.005,.07,base.g-base.r)*.18*detail);
          reliefXY=(packedSurface.rg*2.-1.)*weight*blend.x*.36;
          reflectance=mix(.18,(1.-packedSurface.b)*(metal>.5 ? .80 : .40),weight);
          if(finish==12.) {
            vec2 radial=roofPoint.xy-domeCenter;
            float angle=atan(radial.y,radial.x)/6.2831853;
            float rib=abs(fract(angle*32.+.5)-.5);
            float aa=max(.009,fwidth(angle*32.));
            float joint=(1.-smoothstep(.015,.048+aa,rib))*(1.-smoothstep(.12,.48,aa));
            vec3 copper=mix(vec3(.095,.21,.205),vec3(.27,.40,.34),clamp(y*1.35,0.,1.));
            diffuseColor.rgb=mix(aerial,copper*(1.+.22*(swatch.g-.38)-.22*joint),detail*.78);
            reflectance=.34;
          }
          if(finish==4.) diffuseColor.rgb=mix(vec3(.067,.115,.15),vec3(.24,.34,.41),.5+.5*sin(roofPoint.z*3.));
          if(finish==5.) diffuseColor.rgb=vec3(.115,.135,.15);
          if(finish==6.) diffuseColor.rgb=vec3(.40,.42,.425);
          if(finish==7.) diffuseColor.rgb=vec3(.55,.45,.355);
          if(finish==8.) diffuseColor.rgb=vec3(.41,.19,.105);
        #endif
      `,
      )
      .replace(
        "#include <specularmap_fragment>",
        "#include <specularmap_fragment>\nspecularStrength*=reflectance;",
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
        #include <normal_fragment_maps>
        vec3 sx=dFdx(-vViewPosition),sy=dFdy(-vViewPosition);
        vec3 flatN=normalize(cross(sx,sy));
        normal=normalize(mix(normal,flatN*sign(dot(flatN,normal)),.46));
        vec3 t0=cross(sy,normal),t1=cross(normal,sx);
        vec2 ds=dFdx(surfaceUv),dt=dFdy(surfaceUv);
        vec3 tangent=t0*ds.x+t1*dt.x,bitangent=t0*ds.y+t1*dt.y;
        float len=max(dot(tangent,tangent),dot(bitangent,bitangent));
        if(len>1e-14) normal=normalize(normal*sqrt(max(.02,1.-dot(reliefXY,reliefXY)))+(tangent*reliefXY.x+bitangent*reliefXY.y)*inversesqrt(len));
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
  return [angle, ...xy(ring[0])];
}

export function districtRoofs(
  xy,
  roofs,
  directory,
  map,
  repaint,
  volumes,
  omitted,
) {
  const measured = new Set(roofs.measured),
    planar = new Set(roofs.planar);
  const loader = new T.TextureLoader();
  function texture(file) {
    const tex = loader.load(directory + file, () => map.triggerRepaint());
    tex.anisotropy = 8;
    return tex;
  }
  const colors = texture("roof-colors.webp"),
    normals = texture("roof-normals.webp");
  colors.colorSpace = T.SRGBColorSpace;
  const domeCenter = new T.Vector2(...xy([2.33173, 48.871978]));
  const bearings = volumes.features.map((f) => roofBearing(f, xy));
  let references = roofs.groups.length;
  return roofs.groups.map(({ name, bounds, triangleEnds, finishes }) => {
    const material = roofMaterial(colors, normals, domeCenter);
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
          omitted,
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
      if (mesh.userData.showSurface === false) {
        requested = null;
        if (material.map) {
          material.map.dispose();
          material.map = null;
          material.color.set(0xbcbcc0);
          material.needsUpdate = true;
        }
        return;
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
          texture.anisotropy = 8;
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
      if (--references === 0) {
        colors.dispose();
        normals.dispose();
      }
      pending?.abort();
      map.off("moveend", update);
      material.map?.dispose();
    };
    map.on("moveend", update);
    return mesh;
  });
}
