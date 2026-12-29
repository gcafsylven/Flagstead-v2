// Flagstead 3D (v2) — Three.js Scene Orchestrator, Camera Controls & Interactive Raycasting.
import * as THREE from 'three';
import { BUILDING_DEFS, FACTION, SITE_TYPE } from './constants.js';
import { hasMatchingMineSign } from './mapGen.js';
import { diagnoseRoadFailure, findRoadPath } from './pathfinding.js';
import { buildRoad, callGeologist, demolishBuilding, findHQ, placeBuilding, placeFlag, toggleBuildingPause } from './simulation.js';
import { createRendererAndLighting } from './lighting3d.js';
import { buildNatureInstanced, createBuildingMesh3D, createFlagMesh3D, createSettlerMesh3D, getCargoColor, hasLoadedGlb, hasLoadedSkinnedGlb, populateNatureMeshes, tryLoadGlb, tryLoadSkinnedGlb } from './models3d.js';
import { buildRoadsMesh, buildTerrain3D, buildTerritoryBorderMesh } from './terrain3d.js';
import { gridTo3D, worldToNearestGrid } from './worldMath.js';

export function createScene3D(container, initialState, callbacks = {}) {
  const scene = new THREE.Scene();
  const { renderer, updateShadowFocus } = createRendererAndLighting(container, scene);

  // Miniature-diorama PerspectiveCamera (34° FOV, crisp ~44° pitch, orbitable)
  const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
  const camera = new THREE.PerspectiveCamera(34, aspect, 0.5, 280);

  const camState = {
    target: new THREE.Vector3(0, 0.8, 0),
    distance: 28,
    yaw: 0.42,
    pitch: 0.78, // ~45° isometric diorama angle
    keys: new Set(),
  };

  function applyCamera() {
    const horiz = Math.cos(camState.pitch) * camState.distance;
    const vert = Math.sin(camState.pitch) * camState.distance;
    camera.position.set(
      camState.target.x + Math.sin(camState.yaw) * horiz,
      camState.target.y + vert,
      camState.target.z + Math.cos(camState.yaw) * horiz
    );
    camera.lookAt(camState.target);
    updateShadowFocus(camState.target, Math.max(24, camState.distance * 1.15));
  }

  let state = initialState;
  let terrainPack = null;
  let natureGroup = null;
  let roadsGroup = null;
  let bordersGroup = null;
  let sitePadsMesh = null;
  let ghostGroup = null;
  let ghostType = null;
  let ghostOk = false;
  let roadPreviewLine = null;

  const buildingMeshes = new Map(); // id -> { group, stateKey }
  const flagMeshes = new Map();     // id -> THREE.Group
  const settlerMeshes = new Map();  // id -> THREE.Group

  let lastRoadCount = -1;
  let lastRoadUsageSum = -1;
  let lastBorderHash = -1;
  let lastNatureHash = -1;

  // Hover vertex indicator ring
  const hoverRing = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.62, 24),
    new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
  );
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.visible = false;
  scene.add(hoverRing);

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  const ui = {
    placeType: null,
    roadMode: false,
    roadStartFlagId: null,
    hoverVertex: null,
    selected: null,
  };

  // Preload optional Blender .glb overrides silently in background (if placed in v2/assets/models/)
  Promise.allSettled([
    tryLoadGlb('headquarters', 5.2),
    tryLoadSkinnedGlb('villager', 0.98),
    tryLoadGlb('woodcutter', 2.25),
    tryLoadGlb('sawmill', 2.2),
    tryLoadGlb('quarry', 2.0),
    tryLoadGlb('mill', 3.4),
    tryLoadGlb('house', 1.8),
  ]);

  function focusOnHQ() {
    const hq = findHQ(state, FACTION.PLAYER);
    if (hq) {
      const p = gridTo3D(state.map, hq.x, hq.y);
      camState.target.set(p.x, p.y * 0.65, p.z + 1.2);
      camState.distance = 26;
      camState.yaw = 0.42;
      camState.pitch = 0.78;
      applyCamera();
    }
  }

  function clearGroup(grp) {
    if (!grp) return;
    scene.remove(grp);
    grp.traverse((c) => {
      if (c.geometry) c.geometry.dispose();
    });
  }

  function rebuildWorld(newState) {
    state = newState;
    if (terrainPack) {
      scene.remove(terrainPack.terrainMesh, terrainPack.waterMesh, terrainPack.seaFloor);
      terrainPack.dispose();
    }
    clearGroup(natureGroup);
    clearGroup(roadsGroup);
    clearGroup(bordersGroup);
    clearGroup(sitePadsMesh); sitePadsMesh = null;
    for (const b of buildingMeshes.values()) scene.remove(b.group);
    buildingMeshes.clear();
    for (const f of flagMeshes.values()) scene.remove(f);
    flagMeshes.clear();
    for (const s of settlerMeshes.values()) scene.remove(s);
    settlerMeshes.clear();

    terrainPack = buildTerrain3D(state.map);
    scene.add(terrainPack.seaFloor, terrainPack.terrainMesh, terrainPack.waterMesh);

    const { buckets } = buildNatureInstanced(state.map);
    natureGroup = populateNatureMeshes(state.map, buckets, gridTo3D);
    scene.add(natureGroup);

    roadsGroup = buildRoadsMesh(state);
    scene.add(roadsGroup);
    bordersGroup = buildTerritoryBorderMesh(state);
    scene.add(bordersGroup);

    lastRoadCount = state.roads.size;
    lastRoadUsageSum = 0;
    lastBorderHash = -1;
    lastNatureHash = computeNatureHash();
    syncEntities(0);
    focusOnHQ();
  }

  function computeNatureHash() {
    const ot = state.map.objectType;
    const os = state.map.objectStage;
    let h = 0;
    for (let i = 0; i < ot.length; i += 3) {
      h = (h * 31 + ot[i] * 7 + os[i]) | 0;
    }
    return h;
  }

  function refreshSitePads() {
    if (sitePadsMesh) {
      scene.remove(sitePadsMesh);
      sitePadsMesh.geometry.dispose();
      sitePadsMesh.material.dispose();
      sitePadsMesh = null;
    }
    if (!ui.placeType) return;
    const pdef = BUILDING_DEFS[ui.placeType];
    if (!pdef) return;
    const { map } = state;
    const pts = [];
    for (let y = 1; y < map.height - 1; y++) {
      for (let x = 1; x < map.width - 1; x++) {
        const i = map.idx(x, y);
        if (map.owner[i] !== FACTION.PLAYER) continue;
        const s = map.siteCache[i];
        const ok = pdef.size === SITE_TYPE.MINE
          ? s === SITE_TYPE.MINE && hasMatchingMineSign(map, i, ui.placeType)
          : s >= pdef.size && s <= SITE_TYPE.LARGE;
        if (ok) pts.push(gridTo3D(map, x, y, 0.08));
      }
    }
    if (!pts.length) return;
    const geo = new THREE.CircleGeometry(pdef.size >= SITE_TYPE.LARGE ? 0.92 : pdef.size === SITE_TYPE.MEDIUM ? 0.72 : 0.56, 16);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: '#4cf074', transparent: true, opacity: 0.34, depthWrite: false });
    sitePadsMesh = new THREE.InstancedMesh(geo, mat, pts.length);
    const dummy = new THREE.Object3D();
    pts.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.updateMatrix();
      sitePadsMesh.setMatrixAt(idx, dummy.matrix);
    });
    scene.add(sitePadsMesh);
  }

  function setPlaceType(type) {
    ui.placeType = type || null;
    if (type) {
      ui.roadMode = false;
      ui.roadStartFlagId = null;
      clearRoadPreview();
    }
    if (ghostGroup) {
      scene.remove(ghostGroup);
      ghostGroup = null;
      ghostType = null;
    }
    refreshSitePads();
  }

  function setRoadMode(enabled, startFlagId = null) {
    ui.roadMode = !!enabled;
    ui.roadStartFlagId = startFlagId;
    if (ui.roadMode) {
      setPlaceType(null);
    } else {
      clearRoadPreview();
    }
  }

  function clearRoadPreview() {
    if (roadPreviewLine) {
      scene.remove(roadPreviewLine);
      roadPreviewLine.geometry.dispose();
      roadPreviewLine.material.dispose();
      roadPreviewLine = null;
    }
  }

  function updateRoadPreview() {
    clearRoadPreview();
    if (!ui.roadMode || !ui.roadStartFlagId || !ui.hoverVertex) return;
    const sf = state.flags.get(ui.roadStartFlagId);
    if (!sf) return;
    const hv = ui.hoverVertex;
    if (sf.x === hv.x && sf.y === hv.y) return;
    const path = findRoadPath(state, sf.x, sf.y, hv.x, hv.y, FACTION.PLAYER, 40, true);
    const pts = (path || [{ x: sf.x, y: sf.y }, { x: hv.x, y: hv.y }]).map((pt) => {
      const p = gridTo3D(state.map, pt.x, pt.y, 0.24);
      return new THREE.Vector3(p.x, p.y, p.z);
    });
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: path ? '#ffe066' : '#ff4d4d' });
    roadPreviewLine = new THREE.Line(geo, mat);
    scene.add(roadPreviewLine);
  }

  function updateGhost() {
    if (!ui.placeType || !ui.hoverVertex) {
      if (ghostGroup) ghostGroup.visible = false;
      return;
    }
    const hv = ui.hoverVertex;
    const pdef = BUILDING_DEFS[ui.placeType];
    if (!pdef) return;
    const s = state.map.siteCache[hv.idx];
    const ok = state.map.owner[hv.idx] === FACTION.PLAYER && (
      pdef.size === SITE_TYPE.MINE
        ? s === SITE_TYPE.MINE && hasMatchingMineSign(state.map, hv.idx, ui.placeType)
        : s >= pdef.size && s <= SITE_TYPE.LARGE
    );
    if (ghostType !== ui.placeType || ghostOk !== ok) {
      if (ghostGroup) scene.remove(ghostGroup);
      ghostGroup = createBuildingMesh3D(ui.placeType, 'active', 1);
      ghostGroup.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = false;
          c.receiveShadow = false;
          c.material = new THREE.MeshStandardMaterial({
            color: ok ? '#62f285' : '#f2584c',
            transparent: true,
            opacity: 0.52,
            roughness: 0.7,
          });
        }
      });
      scene.add(ghostGroup);
      ghostType = ui.placeType;
      ghostOk = ok;
    }
    const pos = gridTo3D(state.map, hv.x, hv.y);
    ghostGroup.position.set(pos.x, pos.y, pos.z);
    ghostGroup.visible = true;
  }

  function syncEntities(time, dt = 0.016) {
    const { map } = state;

    // 1. Buildings (hot-swaps seamlessly from placeholder to Blender GLB once loaded!)
    for (const [id, bld] of state.buildings) {
      const stageBucket = bld.state === 'constructing' ? Math.floor((bld.buildProgress || 0) * 3) : 9;
      const key = `${bld.type}:${bld.state}:${stageBucket}:${hasLoadedGlb(bld.type) ? 'glb' : 'proc'}`;
      let rec = buildingMeshes.get(id);
      if (!rec || rec.stateKey !== key) {
        if (rec) scene.remove(rec.group);
        const grp = createBuildingMesh3D(bld.type, bld.state, bld.buildProgress || 0);
        const p = gridTo3D(map, bld.x, bld.y);
        grp.position.set(p.x, p.y - 0.04, p.z);
        scene.add(grp);
        rec = { group: grp, stateKey: key };
        buildingMeshes.set(id, rec);
      }
      if (rec.group.userData.sails && bld.state === 'active' && !bld.paused && bld.workerPresent) {
        rec.group.userData.sails.rotation.z -= 0.025;
      }
    }
    for (const [id, rec] of buildingMeshes) {
      if (!state.buildings.has(id)) {
        scene.remove(rec.group);
        buildingMeshes.delete(id);
      }
    }

    // 2. Flags
    for (const [id, flag] of state.flags) {
      let mesh = flagMeshes.get(id);
      if (!mesh) {
        mesh = createFlagMesh3D(flag.faction);
        const p = gridTo3D(map, flag.x, flag.y);
        mesh.position.set(p.x, p.y, p.z);
        scene.add(mesh);
        flagMeshes.set(id, mesh);
      }
      if (mesh.userData.banner) {
        mesh.userData.banner.rotation.y = Math.sin(time * 4.2 + id * 1.1) * 0.24;
      }
    }
    for (const [id, mesh] of flagMeshes) {
      if (!state.flags.has(id)) {
        scene.remove(mesh);
        flagMeshes.delete(id);
      }
    }

    // 3. Articulated / Rigged Blender 3D Villagers & Soldiers (hot-swaps seamlessly once villager.glb loads!)
    const villagerRigReady = hasLoadedSkinnedGlb('villager');
    for (const [id, s] of state.settlers) {
      const hidden = s.state === 'inside_building' || s.state === 'child_studying' || s.exitDelay > 0;
      let mesh = settlerMeshes.get(id);
      if (hidden) {
        if (mesh) mesh.visible = false;
        continue;
      }
      if (!mesh || (villagerRigReady && !mesh.userData.isRigged)) {
        if (mesh) scene.remove(mesh);
        mesh = createSettlerMesh3D(s);
        scene.add(mesh);
        settlerMeshes.set(id, mesh);
      }
      mesh.visible = true;
      const p = gridTo3D(map, s.x, s.y);
      mesh.position.set(p.x, p.y, p.z);
      const isMoving = s.waypoints && s.waypointIdx < s.waypoints.length;

      if (mesh.userData.isRigged) {
        // Compute smooth real-world 3D facing yaw from movement delta (fallback to sim moveAngle)
        let targetYaw = null;
        if (mesh.userData.prevX !== null && mesh.userData.prevZ !== null) {
          const dx = p.x - mesh.userData.prevX;
          const dz = p.z - mesh.userData.prevZ;
          if (dx * dx + dz * dz > 0.00001) {
            targetYaw = Math.atan2(dx, dz);
          }
        }
        mesh.userData.prevX = p.x;
        mesh.userData.prevZ = p.z;
        if (targetYaw === null && typeof s.moveAngle === 'number') {
          targetYaw = Math.PI * 0.5 - s.moveAngle;
        }
        if (targetYaw !== null) {
          if (mesh.userData.smoothYaw === null) {
            mesh.userData.smoothYaw = targetYaw;
          } else {
            let diff = targetYaw - mesh.userData.smoothYaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            mesh.userData.smoothYaw += diff * Math.min(1, dt * 14);
          }
          mesh.rotation.y = mesh.userData.smoothYaw;
        }

        const working = s.state === 'outdoor_working' || s.state === 'building';
        const animName = working ? 'Work' : isMoving ? (s.carrying ? 'Carry' : 'Walk') : 'Idle';
        mesh.userData.setAnim(animName, animName === 'Work' ? 1.15 : isMoving ? 1.18 : 0.85);
        if (mesh.userData.cargoMesh) {
          mesh.userData.cargoMesh.visible = !!s.carrying;
        }
        mesh.userData.mixer.update(dt);
      } else {
        if (typeof s.moveAngle === 'number') {
          mesh.rotation.y = Math.PI * 0.5 - s.moveAngle;
        }
        const swing = isMoving ? Math.sin((s.walkDist || time * 4) * 0.45) * 0.55 : 0;
        mesh.userData.legL.rotation.x = swing;
        mesh.userData.legR.rotation.x = -swing;
        mesh.userData.armL.rotation.x = -swing * 0.7;
        mesh.userData.armR.rotation.x = s.state === 'outdoor_working' || s.state === 'building'
          ? Math.sin(time * 9.5 + id) * 0.85 - 0.55
          : swing * 0.7;
        if (mesh.userData.cargo) {
          mesh.userData.cargo.visible = !!s.carrying;
          if (s.carrying) {
            mesh.userData.cargo.material.color.set(getCargoColor(s.carrying.type));
          }
        }
      }
    }
    for (const [id, mesh] of settlerMeshes) {
      if (!state.settlers.has(id)) {
        scene.remove(mesh);
        settlerMeshes.delete(id);
      }
    }

    // 4. Rebuild roads / borders / nature only when dirty
    let usageSum = 0;
    for (const r of state.roads.values()) usageSum += r.isUpgraded ? 1 : 0;
    if (state.roads.size !== lastRoadCount || usageSum !== lastRoadUsageSum) {
      clearGroup(roadsGroup);
      roadsGroup = buildRoadsMesh(state);
      scene.add(roadsGroup);
      lastRoadCount = state.roads.size;
      lastRoadUsageSum = usageSum;
    }

    const borderHash = state.buildings.size * 1009 + state.flags.size * 31;
    if (borderHash !== lastBorderHash) {
      clearGroup(bordersGroup);
      bordersGroup = buildTerritoryBorderMesh(state);
      scene.add(bordersGroup);
      lastBorderHash = borderHash;
    }

    if (Math.floor(time * 2) !== Math.floor((time - 0.016) * 2)) {
      const nh = computeNatureHash();
      if (nh !== lastNatureHash) {
        clearGroup(natureGroup);
        const { buckets } = buildNatureInstanced(state.map);
        natureGroup = populateNatureMeshes(state.map, buckets, gridTo3D);
        scene.add(natureGroup);
        lastNatureHash = nh;
      }
    }
  }

  function pickVertex(clientX, clientY) {
    if (!terrainPack) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObject(terrainPack.terrainMesh, false);
    if (!hits.length) return null;
    return worldToNearestGrid(state.map, hits[0].point.x, hits[0].point.z);
  }

  function handlePrimaryClick(clientX, clientY) {
    const v = pickVertex(clientX, clientY);
    if (!v) return;
    ui.hoverVertex = v;

    if (ui.placeType) {
      const placedType = ui.placeType;
      const res = placeBuilding(state, placedType, v.x, v.y, FACTION.PLAYER);
      if (res && res.ok) {
        setPlaceType(null);
        refreshSitePads();
        const bldName = BUILDING_DEFS[placedType].name;
        if (!res.autoConnected && res.building?.flagId) {
          setRoadMode(true, res.building.flagId);
          callbacks.onToast?.(`Placed ${bldName}! Click a flag or road to connect (Esc to skip).`, 'success');
        } else {
          callbacks.onToast?.(`Placed ${bldName} and connected to road!`, 'success');
        }
        callbacks.onStateChange?.();
      } else {
        callbacks.onToast?.(res?.reason || 'Cannot build here.', 'warning');
      }
      return;
    }

    if (ui.roadMode) {
      const existingFlagId = state.flagAt.get(v.idx);
      if (!ui.roadStartFlagId) {
        if (existingFlagId) {
          ui.roadStartFlagId = existingFlagId;
          callbacks.onToast?.('Select a destination flag or open tile.', 'info');
        } else {
          const fl = placeFlag(state, v.x, v.y, FACTION.PLAYER, true);
          if (fl && fl.ok && fl.flag) {
            ui.roadStartFlagId = fl.flag.id;
            callbacks.onToast?.('Flag placed! Click where to connect road.', 'info');
          } else {
            callbacks.onToast?.(fl?.reason || 'Click a flag or valid land to start a road.', 'warning');
          }
        }
      } else {
        const sf = state.flags.get(ui.roadStartFlagId);
        if (!sf) {
          setRoadMode(false);
          return;
        }
        if (sf.x === v.x && sf.y === v.y) {
          callbacks.onToast?.('Select a different flag or tile to connect.', 'info');
          return;
        }
        const path = findRoadPath(state, sf.x, sf.y, v.x, v.y, FACTION.PLAYER, 40, true);
        if (!path) {
          callbacks.onToast?.(diagnoseRoadFailure(state, sf.x, sf.y, v.x, v.y, FACTION.PLAYER) || 'Could not route road there.', 'warning');
          return;
        }
        const res = buildRoad(state, ui.roadStartFlagId, path, FACTION.PLAYER);
        if (res && res.ok) {
          callbacks.onToast?.('Road constructed!', 'success');
          setRoadMode(false);
          callbacks.onStateChange?.();
        } else {
          callbacks.onToast?.(res?.reason || 'Could not route road there.', 'warning');
        }
      }
      return;
    }

    const bldId = state.buildingAt.get(v.idx);
    if (bldId) {
      const bld = state.buildings.get(bldId);
      if (bld) {
        ui.selected = { type: 'building', id: bldId };
        callbacks.onSelect?.(ui.selected);
        return;
      }
    }
    const flagId = state.flagAt.get(v.idx);
    if (flagId) {
      ui.selected = { type: 'flag', id: flagId };
      callbacks.onSelect?.(ui.selected);
      return;
    }
    ui.selected = null;
    callbacks.onSelect?.(null);
  }

  // Smooth pan (left-drag / touch), orbit (right-drag / Q-E), zoom (wheel)
  let dragMode = null;
  let lastX = 0, lastY = 0, movedDist = 0;
  const dom = renderer.domElement;

  dom.addEventListener('contextmenu', (e) => e.preventDefault());
  dom.addEventListener('pointerdown', (e) => {
    dragMode = e.button === 2 ? 'orbit' : 'pan';
    lastX = e.clientX; lastY = e.clientY; movedDist = 0;
  });
  window.addEventListener('pointermove', (e) => {
    if (dragMode) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      movedDist += Math.hypot(dx, dy);
      if (dragMode === 'orbit') {
        camState.yaw -= dx * 0.007;
        camState.pitch = Math.max(0.38, Math.min(1.25, camState.pitch + dy * 0.006));
      } else {
        const panScale = camState.distance * 0.0014;
        const cosY = Math.cos(camState.yaw), sinY = Math.sin(camState.yaw);
        camState.target.x += (-dx * cosY - dy * sinY) * panScale;
        camState.target.z += (dx * sinY - dy * cosY) * panScale;
      }
      applyCamera();
    } else {
      const v = pickVertex(e.clientX, e.clientY);
      ui.hoverVertex = v;
      if (v) {
        const p = gridTo3D(state.map, v.x, v.y, 0.09);
        hoverRing.position.set(p.x, p.y, p.z);
        hoverRing.visible = true;
      } else {
        hoverRing.visible = false;
      }
      updateGhost();
      updateRoadPreview();
    }
  });
  window.addEventListener('pointerup', (e) => {
    if (dragMode === 'pan' && movedDist < 7 && e.target === dom) {
      handlePrimaryClick(e.clientX, e.clientY);
    }
    dragMode = null;
  });
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    camState.distance = Math.max(10, Math.min(62, camState.distance * (1 + Math.sign(e.deltaY) * 0.1)));
    applyCamera();
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    camState.keys.add(e.key.toLowerCase());
    if (e.key === 'Escape') {
      setPlaceType(null);
      setRoadMode(false);
      ui.selected = null;
      callbacks.onSelect?.(null);
      callbacks.onStateChange?.();
    } else if (e.key.toLowerCase() === 'r') {
      camState.yaw = 0.42;
      camState.pitch = 0.78;
      applyCamera();
    }
  });
  window.addEventListener('keyup', (e) => camState.keys.delete(e.key.toLowerCase()));

  window.addEventListener('resize', () => {
    const w = container.clientWidth || window.innerWidth;
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });

  function updateKeyboardPan(dt) {
    const speed = camState.distance * 0.75 * dt;
    const cosY = Math.cos(camState.yaw), sinY = Math.sin(camState.yaw);
    let moved = false;
    if (camState.keys.has('w') || camState.keys.has('arrowup')) {
      camState.target.x -= sinY * speed; camState.target.z -= cosY * speed; moved = true;
    }
    if (camState.keys.has('s') || camState.keys.has('arrowdown')) {
      camState.target.x += sinY * speed; camState.target.z += cosY * speed; moved = true;
    }
    if (camState.keys.has('a') || camState.keys.has('arrowleft')) {
      camState.target.x -= cosY * speed; camState.target.z += sinY * speed; moved = true;
    }
    if (camState.keys.has('d') || camState.keys.has('arrowright')) {
      camState.target.x += cosY * speed; camState.target.z -= sinY * speed; moved = true;
    }
    if (camState.keys.has('q')) { camState.yaw += 1.4 * dt; moved = true; }
    if (camState.keys.has('e')) { camState.yaw -= 1.4 * dt; moved = true; }
    if (moved) applyCamera();
  }

  let frameCounter = 0;
  let fpsTimer = 0;
  let curFps = 60;

  function renderFrame(dt, elapsed) {
    updateKeyboardPan(dt);
    if (terrainPack) terrainPack.waterUniforms.uTime.value = elapsed;
    syncEntities(elapsed, dt);
    renderer.render(scene, camera);

    frameCounter++;
    fpsTimer += dt;
    if (fpsTimer >= 0.5) {
      curFps = Math.round(frameCounter / fpsTimer);
      frameCounter = 0;
      fpsTimer = 0;
    }
    window.__flagsteadV2 = {
      fps: curFps,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      buildings: state.buildings.size,
      flags: state.flags.size,
      settlers: state.settlers.size,
      roads: state.roads.size,
    };
  }

  rebuildWorld(initialState);

  return {
    rebuildWorld,
    renderFrame,
    setPlaceType,
    setRoadMode,
    focusOnHQ,
    resetCamera: () => { camState.yaw = 0.42; camState.pitch = 0.78; applyCamera(); },
    orbitStep: (dir = 1) => { camState.yaw += dir * 0.45; applyCamera(); },
    getUIState: () => ui,
    pauseSelected: () => {
      if (ui.selected?.type === 'building') {
        toggleBuildingPause(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onSelect?.(ui.selected);
      }
    },
    demolishSelected: () => {
      if (ui.selected?.type === 'building') {
        demolishBuilding(state, ui.selected.id, FACTION.PLAYER);
        ui.selected = null;
        callbacks.onSelect?.(null);
        refreshSitePads();
      }
    },
    callGeologistAtSelected: () => {
      if (ui.selected?.type === 'flag') {
        callGeologist(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onToast?.('Geologist dispatched!', 'success');
      }
    },
  };
}
