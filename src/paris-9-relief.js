import * as T from "three";
import { MercatorCoordinate } from "maplibre-gl";

// A small east/north/up metric frame avoids the precision loss of world-scale floats.
function neighbourhoodMesh(buildings, xy) {
  const positions = [];
  function triangle(a, b, c) {
    positions.push(...a, ...b, ...c);
  }
  for (const f of buildings.features) {
    const h = f.properties.h,
      bottom = f.properties.base ?? 0;
    if (!(h > 0)) continue;
    const polygons =
      f.geometry.type === "Polygon"
        ? [f.geometry.coordinates]
        : f.geometry.coordinates;
    for (const polygon of polygons) {
      const rings = polygon.map((coords, i) => {
        const ring = coords.slice(0, -1).map((ll) => new T.Vector2(...xy(ll)));
        if (T.ShapeUtils.isClockWise(ring) !== i > 0) ring.reverse();
        return ring;
      });
      const roof = T.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
      const vertices = rings.flat().map(({ x, y }) => [x, y, h]);
      for (const [a, b, c] of roof) {
        triangle(vertices[a], vertices[b], vertices[c]);
        if (bottom > 0)
          triangle(
            ...[c, b, a].map((i) => [vertices[i][0], vertices[i][1], bottom]),
          );
      }
      for (const ring of rings)
        for (const [i, a] of ring.entries()) {
          const b = ring[(i + 1) % ring.length];
          triangle([a.x, a.y, bottom], [b.x, b.y, bottom], [b.x, b.y, h]);
          triangle([a.x, a.y, bottom], [b.x, b.y, h], [a.x, a.y, h]);
        }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return new T.Mesh(
    geo,
    new T.MeshLambertMaterial({ color: 0xe8e5d9, side: T.DoubleSide }),
  );
}

function simpleTreeMeshes(models, xy, detail) {
  const leafy = models.filter((m) => !m.bare && !(detail && m.local));
  const crowns = new T.InstancedMesh(
    new T.SphereGeometry(1, 24, 16),
    new T.MeshLambertMaterial({ color: 0x58996c, side: T.DoubleSide }),
    leafy.length,
  );
  const stems = new T.InstancedMesh(
    new T.CylinderGeometry(1, 1, 1, 12).rotateX(Math.PI / 2),
    new T.MeshLambertMaterial({ color: 0x88694e, side: T.DoubleSide }),
    models.length,
  );
  const obj = new T.Object3D();
  for (const [i, m] of leafy.entries()) {
    const [x, y] = xy([m.lon, m.lat]);
    obj.position.set(x, y, m.z);
    obj.rotation.set(0, 0, m.angle);
    obj.scale.set(m.rx, m.ry, m.rz);
    obj.updateMatrix();
    crowns.setMatrixAt(i, obj.matrix);
  }
  for (const [i, m] of models.entries()) {
    const [x, y] = xy([m.lon, m.lat]);
    obj.rotation.set(0, 0, 0);
    obj.position.set(x, y, m.z / 2);
    obj.scale.set(m.trunkRadius, m.trunkRadius, m.z);
    obj.updateMatrix();
    stems.setMatrixAt(i, obj.matrix);
  }
  crowns.userData.instanceTree = (i) => leafy[i].id;
  stems.userData.instanceTree = (i) => models[i].id;
  return [crowns, stems, ...(detail?.trees?.(models, xy) ?? [])];
}

export function createRelief(
  map,
  buildings,
  models,
  sun,
  shadows,
  groundBounds,
  detail,
) {
  const frame = MercatorCoordinate.fromLngLat([2.338, 48.877]);
  const unit = frame.meterInMercatorCoordinateUnits();
  function xy(ll) {
    const p = MercatorCoordinate.fromLngLat(ll);
    return [(p.x - frame.x) / unit, (frame.y - p.y) / unit];
  }
  const modelMatrix = new T.Matrix4()
    .makeScale(unit, -unit, unit)
    .setPosition(frame.x, frame.y, 0);
  const camera = new T.Camera(),
    scene = new T.Scene();
  const buildingMesh = neighbourhoodMesh(buildings, xy);
  let renderer;
  const repaint = () => {
    if (renderer) renderer.shadowMap.needsUpdate = true;
    map.triggerRepaint();
  };
  const forest = detail?.forest?.(models, xy, repaint);
  const meshes = [
    buildingMesh,
    ...(detail?.monument?.(xy, repaint) ?? []),
    ...(forest ? [forest] : simpleTreeMeshes(models, xy, detail)),
  ];
  const decor = detail?.kerbs ? [detail.kerbs(xy)] : [];
  const gardens = detail?.gardens?.(repaint) ?? [];
  for (const surface of gardens) surface.visible = !detail.aerial;
  decor.push(...gardens);
  const furniture = detail?.furniture?.(xy) ?? [];
  decor.push(...furniture);
  let equipment = detail?.equipment;
  const ridge = detail?.ridges?.();
  if (ridge) decor.push(ridge);
  const photos = detail?.photos?.(buildingMesh, xy, repaint) ?? [];
  for (const item of [...decor, ...photos]) scene.add(item);
  for (const photo of photos) {
    photo.visible = photo.userData.isRoof || detail.showPhotos;
    photo.userData.showSurface = detail.showPhotos;
    photo.userData.updateTexture?.();
  }
  const visibleRoofs = () =>
    photos.filter((m) => m.visible && m.userData.isRoof && m.geometry.index);
  for (const item of decor) item.receiveShadow = true;
  for (const mesh of meshes) {
    mesh.userData.setPhoto?.(detail?.showPhotos);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  let ground;
  if (groundBounds) {
    const [w, s, e, n] = groundBounds;
    const [x1, y1] = xy([w, s]),
      [x2, y2] = xy([e, n]);
    ground = new T.Mesh(
      new T.PlaneGeometry(x2 - x1, y2 - y1),
      new T.ShadowMaterial({
        opacity: 0.48,
        color: 0x25445c,
        side: T.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    ground.position.set((x1 + x2) / 2, (y1 + y2) / 2, 0.025);
    ground.receiveShadow = true;
    scene.add(ground);
  }
  const light = new T.DirectionalLight(0xfff4db, 2.1);
  scene.add(new T.AmbientLight(0xd7e3ee, 1.15), light, light.target);
  light.castShadow = true;
  light.shadow.bias = -0.00015;
  light.shadow.normalBias = 0.12;
  light.shadow.camera.near = 1;
  light.shadow.camera.far = 7500;
  let ready = false,
    restoreMapDepth;
  // MapLibre reserves a slice of the depth buffer for its vector overlays. Its range
  // is correct for the colour pass, but would move every caster toward the sun in the shadow map.
  for (const mesh of [...meshes, ...photos, ...(ground ? [ground] : [])])
    mesh.onBeforeRender = () => restoreMapDepth?.();
  let trial, trialKey;
  function setTrial(value) {
    const key = value && value.kind + value.point.join(",");
    if (key === trialKey) return;
    trialKey = key;
    if (trial) {
      scene.remove(trial);
      trial.children.forEach((mesh) => {
        mesh.geometry.dispose();
        mesh.material.dispose();
      });
    }
    trial = value && detail.trialModel(value, xy);
    if (trial) {
      scene.add(trial);
      for (const mesh of trial.children)
        mesh.onBeforeRender = () => restoreMapDepth?.();
    }
    repaint();
  }
  setTrial(detail?.trial);
  const raycaster = new T.Raycaster();
  function updateLighting() {
    const { altitude, azimuth } = sun;
    const [x, y] = xy(map.getCenter());
    const camera = light.shadow.camera;
    const bounds = map.getBounds();
    const [west, south] = xy(bounds.getSouthWest()),
      [east, north] = xy(bounds.getNorthEast());
    const span = Math.min(
      3000,
      Math.max(220, Math.max(east - west, north - south) * 0.78 + 200),
    );
    camera.left = -span;
    camera.right = span;
    camera.bottom = -span;
    camera.top = span;
    camera.updateProjectionMatrix();
    camera.up.set(0, 0, 1);
    light.target.position.set(x, y, 0);
    light.position.set(
      x + 3500 * Math.cos(altitude) * Math.sin(azimuth),
      y + 3500 * Math.cos(altitude) * Math.cos(azimuth),
      3500 * Math.sin(altitude),
    );
    light.intensity = altitude > 0 ? 2.1 : 0;
    light.castShadow = shadows && altitude > 0;
    if (renderer) renderer.shadowMap.needsUpdate = true;
    map.triggerRepaint();
  }
  return {
    id: "relief-mesh",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, gl) {
      renderer = new T.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFShadowMap;
      renderer.shadowMap.autoUpdate = false;
      const resolution = Math.min(2048, renderer.capabilities.maxTextureSize);
      light.shadow.mapSize.set(resolution, resolution);
      forest?.userData.start(renderer);
      updateLighting();
      map.on("moveend", updateLighting);
    },
    render(gl, options) {
      if ((!ground || detail?.planIsFlat) && map.getPitch() <= 2) return;
      camera.projectionMatrix
        .fromArray(options.defaultProjectionData.mainMatrix)
        .multiply(modelMatrix);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      for (const item of furniture) {
        const kind = item.userData.equipment;
        item.visible =
          map.getZoom() >= 17.5 &&
          (equipment === kind ||
            equipment === "tous" ||
            (equipment === "services" && kind !== "corbeille"));
      }
      if (ridge) ridge.visible = map.getZoom() >= 17.1 && detail.showPhotos;
      renderer.resetState();
      // Share MapLibre's drawing buffer. In particular keep its actual high-DPI viewport.
      const canvas = map.getCanvas();
      renderer.setViewport(0, 0, canvas.width, canvas.height);
      if (renderer.shadowMap.needsUpdate && shadows) {
        const [near, far] = gl.getParameter(gl.DEPTH_RANGE);
        gl.depthRange(0, 1);
        restoreMapDepth = () => {
          gl.depthRange(near, far);
          restoreMapDepth = undefined;
        };
      }
      try {
        renderer.render(scene, camera);
      } finally {
        restoreMapDepth?.();
      }
      ready = true;
    },
    setTrial,
    setAerial(enabled) {
      for (const surface of gardens) surface.visible = !enabled;
      map.triggerRepaint();
    },
    setEquipment(kind) {
      if (kind !== equipment) {
        equipment = kind;
        map.triggerRepaint();
      }
    },
    setPhotos(enabled) {
      detail.showPhotos = enabled;
      for (const mesh of meshes) mesh.userData.setPhoto?.(enabled);
      for (const photo of photos) {
        photo.visible = photo.userData.isRoof || enabled;
        photo.userData.showSurface = enabled;
        photo.userData.updateTexture?.();
      }
      if (renderer) renderer.shadowMap.needsUpdate = true;
      map.triggerRepaint();
    },
    setSun(next, enabled) {
      sun = next;
      shadows = enabled;
      updateLighting();
    },
    sunlightAt(coords) {
      if (sun.altitude <= 0) return "nuit";
      const [x, y] = xy(coords);
      raycaster.set(
        new T.Vector3(x, y, 0.1),
        new T.Vector3(
          Math.cos(sun.altitude) * Math.sin(sun.azimuth),
          Math.cos(sun.altitude) * Math.cos(sun.azimuth),
          Math.sin(sun.altitude),
        ),
      );
      const hit = raycaster.intersectObjects(
        [...meshes, ...visibleRoofs()],
        true,
      )[0];
      return !hit
        ? "soleil"
        : hit.object === buildingMesh ||
            hit.object.userData.isRoof ||
            hit.object.userData.monument
          ? "bâti"
          : "arbre";
    },
    pick(point) {
      if (!ready) return null;
      const canvas = map.getCanvas(),
        x = (point.x / canvas.clientWidth) * 2 - 1,
        y = 1 - (point.y / canvas.clientHeight) * 2;
      const near = new T.Vector3(x, y, -1).applyMatrix4(
        camera.projectionMatrixInverse,
      );
      const far = new T.Vector3(x, y, 1).applyMatrix4(
        camera.projectionMatrixInverse,
      );
      raycaster.set(near, far.sub(near).normalize());
      const panels = photos.filter(
        (mesh) =>
          mesh.visible &&
          (mesh.userData.facades ||
            mesh.userData.facadeAt ||
            (mesh.userData.isRoof && mesh.geometry.index)),
      );
      const hit = raycaster.intersectObjects([...meshes, ...panels], true)[0];
      if (hit?.object.userData.monument)
        return { building: true, monument: hit.object.userData.monument };
      if (hit?.object.userData.roofAt)
        return {
          building: true,
          roof: hit.object.userData.roofAt(hit.faceIndex, hit.point.z),
        };
      if (hit?.object.userData.facadeAt)
        return {
          building: true,
          facade: hit.object.userData.facadeAt(hit.faceIndex),
        };
      if (hit?.object.userData.facades)
        return {
          building: true,
          facade: hit.object.userData.facades[Math.floor(hit.faceIndex / 2)],
        };
      if (!hit) return null;
      return hit.object === buildingMesh ||
        hit.object.userData.isRoof ||
        hit.object.userData.monument
        ? { building: true }
        : {
            id:
              hit.object.userData.treeId ??
              hit.object.userData.instanceTree?.(hit.instanceId) ??
              hit.object.userData.pickTree?.(hit.faceIndex),
          };
    },
    onRemove() {
      setTrial(null);
      map.off("moveend", updateLighting);
      const materials = new Set();
      for (const mesh of [...meshes, ...decor, ...photos]) {
        if (mesh.userData.release) {
          mesh.userData.release();
          continue;
        }
        mesh.userData.releaseTextures?.();
        if (!materials.has(mesh.material)) {
          if (!mesh.userData.releaseTextures) mesh.material.map?.dispose();
          mesh.material.dispose();
          materials.add(mesh.material);
        }
        mesh.geometry.dispose();
        mesh.dispose?.();
      }
      ground?.geometry.dispose();
      ground?.material.dispose();
      light.shadow.map?.dispose();
      renderer.dispose();
    },
  };
}
