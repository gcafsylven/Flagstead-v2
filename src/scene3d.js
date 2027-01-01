// Flagstead 3D (v2) — Three.js Scene Orchestrator, Camera Controls & Interactive Raycasting.
import * as THREE from 'three';
import { BUILDING_DEFS, FACTION, OBJECT_TYPE, SITE_TYPE } from './constants.js';
import { hasMatchingMineSign } from './mapGen.js';
import { diagnoseRoadFailure, findRoadPath } from './pathfinding.js';
import { buildRoad, callGeologist, callScout, clearToolQueue, demolishBuilding, enqueueToolOrder, findHQ, launchAttack, placeBuilding, placeFlag, removeFlag, removeRoad, setBuildingTargetSoldiers, toggleBuildingGold, toggleBuildingPause } from './simulation.js';
import { createRendererAndLighting } from './lighting3d.js';
import { buildNatureInstanced, createAnimalMesh3D, createBuildingMesh3D, createConstructionPile3D, createFlagMesh3D, createGoodMesh3D, createSettlerMesh3D, getCargoColor, getLoadedTreeMask, hasLoadedAnimalGlb, hasLoadedBuildingSprite, hasLoadedGlb, hasLoadedShadowGlb, hasLoadedSkinnedGlb, populateNatureMeshes, preloadAnimalGlbs, preloadBuildingGlbs, preloadBuildingSprites, preloadTreeGlbs, tryLoadSkinnedGlb, updateFlagWindTime, updateTreeWindTime } from './models3d.js';
import { buildBuildingYardsMesh, buildRoadsMesh, buildTerrain3D, buildTerritoryBorderMesh } from './terrain3d.js';
import { WATER_LEVEL, gridTo3D, sampleHeight3D, worldToNearestGrid } from './worldMath.js';

export function createScene3D(container, initialState, callbacks = {}) {
  const scene = new THREE.Scene();
  const { renderer, updateShadowFocus } = createRendererAndLighting(container, scene);

  // Test mode for 2.5D PNG building sprites: locks orthographic pitch while preserving all zoom controls.
  const FIXED_SPRITE_CAMERA = true;
  const FIXED_SPRITE_PITCH = 0.61; // ~35° fixed orthographic elevation matching 2.5D PNG sprites
  const FIXED_SPRITE_ZOOM = 1.08;

  // Wider dynamic orthographic tilt: high top-down overview zoomed out (~54°), low forward 3D view zoomed in (~15°)!
  function getCameraPitch(zoom) {
    if (FIXED_SPRITE_CAMERA) return FIXED_SPRITE_PITCH;
    const t = Math.max(0, Math.min(1, (zoom - 0.45) / (2.6 - 0.45)));
    return 0.94 - Math.pow(t, 0.82) * 0.68;
  }
  const ISO_DIST = 90;
  const BASE_HALF_H = 13.2;
  const initAspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
  const camera = new THREE.OrthographicCamera(
    -BASE_HALF_H * initAspect,
    BASE_HALF_H * initAspect,
    BASE_HALF_H,
    -BASE_HALF_H,
    1,
    260
  );

  const camState = {
    target: new THREE.Vector3(0, 0.8, 0),
    zoom: 1.0,
    keys: new Set(),
  };

  function applyCamera() {
    const pitch = getCameraPitch(camState.zoom);
    const horiz = Math.cos(pitch) * ISO_DIST;
    const vert = Math.sin(pitch) * ISO_DIST;
    camera.position.set(
      camState.target.x,
      camState.target.y + vert,
      camState.target.z + horiz
    );
    camera.lookAt(camState.target);
    camera.zoom = camState.zoom;
    camera.updateProjectionMatrix();
    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    updateShadowFocus(camState.target, Math.max(24, (BASE_HALF_H / camState.zoom) * Math.max(1.25, aspect) * 1.25));
  }

  let state = initialState;
  let terrainPack = null;
  let natureGroup = null;
  let yardsGroup = null;
  let roadsGroup = null;
  let bordersGroup = null;
  let sitePadsMesh = null;
  let ghostGroup = null;
  let ghostType = null;
  let ghostOk = false;
  let roadPreviewLine = null;
  const roadSuggestGroup = new THREE.Group();
  roadSuggestGroup.name = 'roadSuggestions';
  scene.add(roadSuggestGroup);
  let roadSuggestions = [];
  let roadBeaconItems = [];

  const buildingMeshes = new Map(); // id -> { group, stateKey }
  const flagMeshes = new Map();     // id -> THREE.Group
  const settlerMeshes = new Map();  // id -> THREE.Group
  const animalMeshes = new Map();   // id (or negative farm-pig id) -> THREE.Group

  let lastRoadHash = -1;
  let lastBorderHash = -1;
  let lastNatureHash = -1;
  let lastGraniteHash = -1;
  let lastFogHash = -1;
  let fishTiles = [];

  function isFogActive() {
    return !state.testMode && !state.revealAllMap;
  }

  // Visually verified exact Blender chimney-opening coordinates (normalized post-scale/rot local coords!)
  const BUILDING_CHIMNEY_OFFSETS = {
    headquarters:   { x:  0.65, y: 5.05, z:  0.90, dark: false },
    woodcutter:     { x: -0.66, y: 4.37, z: 1.70, dark: false },
    forester:       { x: -0.63, y: 4.79, z: 1.80, dark: false },
    hunter:         { x: -0.68, y: 4.17, z: 1.46, dark: false },
    quarry:         { x:  0.14, y: 3.59, z: 1.74, dark: false },
    well:           { x: -0.77, y: 2.34, z: -1.02, dark: false },
    fishery:        { x:  0.90, y: 2.41, z: -0.49, dark: false },
    barbecue:       { x:  0.15, y: 3.04, z: -0.58, dark: false },
    house:          { x: -0.60, y: 2.43, z: -0.37, dark: false },
    sawmill:        { x: -0.75, y: 4.89, z: 2.04, dark: false },
    bakery:         { x:  1.06, y: 2.89, z: -0.54, dark: false },
    brewery:        { x:  1.09, y: 2.90, z: -0.47, dark: false },
    slaughterhouse: { x:  1.14, y: 2.94, z: -0.58, dark: false },
    smelter:        { x: -1.03, y: 3.07, z:  0.24, dark: true },
    armory:         { x:  0.92, y: 3.04, z: -1.03, dark: true },
    metalworks:     { x:  0.85, y: 2.86, z: -0.76, dark: true },
    mint:           { x: -1.25, y: 2.99, z: -0.51, dark: true },
    farm:           { x:  0.72, y: 3.87, z: -1.85, dark: false },
    donkeyfarm:     { x:  1.24, y: 3.43, z: -0.66, dark: false },
  };
  const demolishFireGroup = new THREE.Group();
  scene.add(demolishFireGroup);
  const activeFires = new Map(); // effectId -> { group, decal, debris, flames, spriteList, x, y, z, age, dur }
  let ashDecalMatCache = null;
  function getAshDecalMat() {
    if (ashDecalMatCache) return ashDecalMatCache;
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
    g.addColorStop(0.0, 'rgba(22, 16, 12, 0.94)');
    g.addColorStop(0.45, 'rgba(38, 26, 18, 0.78)');
    g.addColorStop(0.75, 'rgba(54, 38, 24, 0.34)');
    g.addColorStop(1.0, 'rgba(54, 38, 24, 0.00)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    let s = 419; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < 18; i++) {
      const a = rnd() * Math.PI * 2, d = rnd() * 28;
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(255, 110, 28, 0.72)' : 'rgba(255, 196, 68, 0.65)';
      ctx.beginPath(); ctx.ellipse(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 3 + rnd() * 5, 1.5 + rnd() * 2.5, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    ashDecalMatCache = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    return ashDecalMatCache;
  }
  let flameSpriteTexCache = null;
  function getFlameSpriteTex() {
    if (flameSpriteTexCache) return flameSpriteTexCache;
    const c = document.createElement('canvas'); c.width = 64; c.height = 96;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 68, 3, 32, 52, 34);
    g.addColorStop(0.0, 'rgba(255, 250, 190, 1.0)');
    g.addColorStop(0.28, 'rgba(255, 185, 52, 0.92)');
    g.addColorStop(0.62, 'rgba(235, 76, 18, 0.55)');
    g.addColorStop(1.0, 'rgba(180, 28, 6, 0.00)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(32, 56, 26, 40, 0, 0, Math.PI * 2); ctx.fill();
    flameSpriteTexCache = new THREE.CanvasTexture(c); flameSpriteTexCache.colorSpace = THREE.SRGBColorSpace;
    return flameSpriteTexCache;
  }
  const smokeGroup = new THREE.Group();
  scene.add(smokeGroup);
  const smokeGeo = new THREE.SphereGeometry(0.18, 7, 6);
  const smokeLightMat = new THREE.MeshBasicMaterial({ color: '#ece7dd', transparent: true, opacity: 0.52, depthWrite: false });
  const smokeDarkMat = new THREE.MeshBasicMaterial({ color: '#585652', transparent: true, opacity: 0.55, depthWrite: false });
  const smokePool = [];
  for (let i = 0; i < 84; i++) {
    const m = new THREE.Mesh(smokeGeo, smokeLightMat.clone());
    m.visible = false;
    smokeGroup.add(m);
    smokePool.push({ mesh: m, active: false, age: 0, life: 2.6, vx: 0, vy: 0, vz: 0, baseScale: 1, maxOpacity: 0.5 });
  }
  let smokeCursor = 0;
  let smokeSpawnAccum = 0;

  function spawnSmokePuff(x, y, z, dark = false) {
    const p = smokePool[smokeCursor];
    smokeCursor = (smokeCursor + 1) % smokePool.length;
    p.active = true;
    p.age = 0;
    p.life = 2.2 + Math.random() * 1.1;
    p.vx = 0.24 + Math.random() * 0.16;
    p.vy = 0.62 + Math.random() * 0.24;
    p.vz = -0.10 + (Math.random() - 0.5) * 0.14;
    p.baseScale = dark ? 1.12 : 0.85;
    p.maxOpacity = dark ? 0.52 : 0.44;
    p.mesh.material.color.set(dark ? '#5a5652' : '#f0ece4');
    p.mesh.material.opacity = p.maxOpacity;
    p.mesh.position.set(x + (Math.random() - 0.5) * 0.08, y, z + (Math.random() - 0.5) * 0.08);
    p.mesh.scale.setScalar(p.baseScale * 0.55);
    p.mesh.visible = true;
  }

  // Jumping miniature fish & water splash ripple pool in fish-rich waters!
  const fishFxGroup = new THREE.Group();
  scene.add(fishFxGroup);
  const jumpFishGeo = new THREE.SphereGeometry(0.11, 7, 5);
  jumpFishGeo.scale(1.65, 0.58, 0.44);
  const jumpFishMat = new THREE.MeshStandardMaterial({ color: '#90ccf0', emissive: '#1e4a6e', emissiveIntensity: 0.28, metalness: 0.48, roughness: 0.25 });
  const rippleGeo = new THREE.RingGeometry(0.08, 0.13, 14);
  rippleGeo.rotateX(-Math.PI / 2);
  const jumpFishPool = [];
  for (let i = 0; i < 16; i++) {
    const fg = new THREE.Group();
    const fBody = new THREE.Mesh(jumpFishGeo, jumpFishMat);
    const fTail = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.12, 4), jumpFishMat);
    fTail.rotation.z = -Math.PI / 2;
    fTail.position.x = -0.19;
    fg.add(fBody, fTail);
    fg.visible = false;
    const ripple = new THREE.Mesh(rippleGeo, new THREE.MeshBasicMaterial({ color: '#e8f7ff', transparent: true, opacity: 0.65, depthWrite: false }));
    ripple.visible = false;
    fishFxGroup.add(fg, ripple);
    jumpFishPool.push({ mesh: fg, ripple, active: false, age: 0, dur: 0.85, x: 0, z: 0, dx: 0.4, dz: 0, h: 0.52 });
  }
  let fishSpawnAccum = 0;

  // Floating construction badge sprite (mini plank & stone icons + delivered/needed numbers)
  const badgeTexCache = new Map();
  function createConstructionBadgeSprite(haveP, needP, haveS, needS) {
    const key = `${haveP}/${needP}:${haveS}/${needS}`;
    let mat = badgeTexCache.get(key);
    if (!mat) {
      const c = document.createElement('canvas');
      c.width = 192; c.height = 56;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'rgba(28, 22, 16, 0.86)';
      ctx.strokeStyle = '#c9a664';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(6, 6, 180, 44, 12);
      ctx.fill(); ctx.stroke();

      ctx.font = 'bold 21px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      let cx = 24;
      if (needP > 0) {
        // Tiny plank icon
        ctx.fillStyle = '#cf9654';
        ctx.fillRect(cx, 19, 22, 7);
        ctx.fillRect(cx + 2, 29, 22, 7);
        ctx.strokeStyle = '#5c3c1c'; ctx.lineWidth = 1.5;
        ctx.strokeRect(cx, 19, 22, 7); ctx.strokeRect(cx + 2, 29, 22, 7);
        ctx.fillStyle = haveP >= needP ? '#80f095' : '#fff0cf';
        ctx.fillText(`${haveP}/${needP}`, cx + 30, 29);
        cx += 84;
      }
      if (needS > 0) {
        // Tiny stone block icon
        ctx.fillStyle = '#9ca4ae';
        ctx.beginPath(); ctx.roundRect(cx, 18, 22, 20, 4); ctx.fill();
        ctx.strokeStyle = '#484e54'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = haveS >= needS ? '#80f095' : '#fff0cf';
        ctx.fillText(`${haveS}/${needS}`, cx + 28, 29);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      badgeTexCache.set(key, mat);
    }
    const sp = new THREE.Sprite(mat);
    sp.scale.set(1.75, 0.51, 1);
    sp.position.set(0, 2.35, 0);
    sp.renderOrder = 20;
    return sp;
  }

  // Hover vertex indicator ring
  const hoverRing = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.62, 24),
    new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
  );
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.visible = false;
  scene.add(hoverRing);

  // Golden selection ring highlighting the currently clicked building, flag, road, or ground tile
  const selectedRing = new THREE.Mesh(
    new THREE.RingGeometry(0.48, 0.68, 24),
    new THREE.MeshBasicMaterial({ color: '#ffd84d', side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
  );
  selectedRing.rotation.x = -Math.PI / 2;
  selectedRing.visible = false;
  scene.add(selectedRing);

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  const ui = {
    placeType: null,
    roadMode: false,
    roadStartFlagId: null,
    roadLockedAfterBuild: false,
    roadLockBuildingName: '',
    hoverVertex: null,
    selected: null,
  };

  // Preload only if caller launched scene3d standalone (normal startup uses welcome-screen preloadAllAssets3D!)
  if (!hasLoadedBuildingSprite('headquarters')) preloadBuildingSprites();
  if (!hasLoadedGlb('headquarters')) preloadBuildingGlbs();
  if (!getLoadedTreeMask()) preloadTreeGlbs();
  if (!hasLoadedAnimalGlb('deer')) preloadAnimalGlbs();
  if (!hasLoadedSkinnedGlb('villager')) tryLoadSkinnedGlb('villager', 0.82);
  if (!hasLoadedSkinnedGlb('villager_female')) tryLoadSkinnedGlb('villager_female', 0.82);

  function focusOnHQ() {
    const hq = findHQ(state, FACTION.PLAYER);
    if (hq) {
      const p = gridTo3D(state.map, hq.x, hq.y);
      camState.target.set(p.x, p.y * 0.5, p.z + 0.8);
      camState.zoom = FIXED_SPRITE_CAMERA ? FIXED_SPRITE_ZOOM : 1.05;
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
      scene.remove(terrainPack.terrainMesh, terrainPack.waterMesh, terrainPack.seaFloor, terrainPack.fogShroudMesh);
      terrainPack.dispose();
    }
    clearGroup(natureGroup);
    clearGroup(yardsGroup);
    clearGroup(roadsGroup);
    clearGroup(bordersGroup);
    clearGroup(sitePadsMesh); sitePadsMesh = null;
    clearRoadSuggestions();
    for (const b of buildingMeshes.values()) scene.remove(b.group);
    buildingMeshes.clear();
    for (const f of flagMeshes.values()) scene.remove(f);
    flagMeshes.clear();
    for (const s of settlerMeshes.values()) scene.remove(s);
    settlerMeshes.clear();
    for (const a of animalMeshes.values()) scene.remove(a);
    animalMeshes.clear();

    terrainPack = buildTerrain3D(state.map);
    scene.add(terrainPack.seaFloor, terrainPack.terrainMesh, terrainPack.waterMesh, terrainPack.fogShroudMesh);
    lastFogHash = -1;
    terrainPack.updateFogTexture(state.map, isFogActive());
    lastFogHash = (state.fogVersion || 0) * 4 + (isFogActive() ? 1 : 0);

    const { buckets } = buildNatureInstanced(state.map);
    natureGroup = populateNatureMeshes(state.map, buckets, gridTo3D);
    scene.add(natureGroup);

    if (terrainPack?.updateWearTexture) terrainPack.updateWearTexture(state);
    yardsGroup = buildBuildingYardsMesh(state);
    scene.add(yardsGroup);
    roadsGroup = buildRoadsMesh(state);
    scene.add(roadsGroup);
    bordersGroup = buildTerritoryBorderMesh(state);
    scene.add(bordersGroup);

    lastRoadHash = -1;
    lastBorderHash = -1;
    lastNatureHash = computeNatureHash();
    lastGraniteHash = computeGraniteHash();
    fishTiles = [];
    if (state.map.fishAmount) {
      for (let y = 0; y < state.map.height; y++) {
        for (let x = 0; x < state.map.width; x++) {
          const i = state.map.idx(x, y);
          if (state.map.fishAmount[i] > 0) {
            const p = gridTo3D(state.map, x, y);
            fishTiles.push({ x: p.x, z: p.z, amt: state.map.fishAmount[i] });
          }
        }
      }
    }
    for (const p of smokePool) { p.active = false; p.mesh.visible = false; }
    for (const f of jumpFishPool) { f.active = false; f.mesh.visible = false; f.ripple.visible = false; }
    syncEntities(0);
    focusOnHQ();
  }

  function computeNatureHash() {
    const ot = state.map.objectType;
    const os = state.map.objectStage;
    const sm = state.map.signMineral;
    const ss = state.map.signSize;
    let h = getLoadedTreeMask();
    for (let i = 0; i < ot.length; i++) {
      h = (Math.imul(h, 31) + ot[i] * 7 + os[i] * 3 + (sm ? sm[i] * 13 + ss[i] * 5 : 0)) | 0;
    }
    return h;
  }

  function computeGraniteHash() {
    const ot = state.map.objectType;
    const os = state.map.objectStage;
    let h = 0;
    for (let i = 0; i < ot.length; i++) {
      if (ot[i] === OBJECT_TYPE.GRANITE) {
        h = (Math.imul(h, 31) + i * 7 + (os[i] || 0) * 13) | 0;
      }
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
    sitePadsMesh.frustumCulled = false;
    const dummy = new THREE.Object3D();
    pts.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.updateMatrix();
      sitePadsMesh.setMatrixAt(idx, dummy.matrix);
    });
    scene.add(sitePadsMesh);
  }

  function clearRoadSuggestions() {
    while (roadSuggestGroup.children.length > 0) {
      const ch = roadSuggestGroup.children.pop();
      ch.traverse((c) => {
        if (c.geometry) c.geometry.dispose();
        if (c.material) c.material.dispose();
      });
    }
    roadSuggestions = [];
    roadBeaconItems = [];
  }

  function computeRoadSuggestions(startFlagId) {
    const sf = state.flags.get(startFlagId);
    if (!sf) return [];
    const { map } = state;
    const candidates = [];

    // 1. Existing friendly flags nearby (preferred direct road connections!)
    for (const fl of state.flags.values()) {
      if (fl.id === startFlagId || fl.faction !== FACTION.PLAYER) continue;
      const d = Math.hypot(fl.x - sf.x, fl.y - sf.y);
      if (d <= 14) candidates.push({ x: fl.x, y: fl.y, dist: d, isFlag: true });
    }

    // 2. Friendly road vertices (auto-split T-junctions!) at least 2 tiles from existing flags
    const seen = new Set();
    for (const r of state.roads.values()) {
      if (r.faction !== FACTION.PLAYER || !r.path) continue;
      for (let k = 1; k < r.path.length - 1; k++) {
        const pt = r.path[k];
        const key = `${pt.x},${pt.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const d = Math.hypot(pt.x - sf.x, pt.y - sf.y);
        if (d < 1.5 || d > 13) continue;
        const idx = map.idx(pt.x, pt.y);
        if (state.flagAt.has(idx)) continue;
        let nearFlag = false;
        for (const fl of state.flags.values()) {
          if (Math.hypot(fl.x - pt.x, fl.y - pt.y) < 1.8) { nearFlag = true; break; }
        }
        if (nearFlag) continue;
        candidates.push({ x: pt.x, y: pt.y, dist: d + 0.35, isFlag: false });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);
    const chosen = [];
    for (const cand of candidates) {
      if (chosen.length >= 5) break;
      if (chosen.some((c) => Math.hypot(c.x - cand.x, c.y - cand.y) < 2.2)) continue;
      const p = findRoadPath(state, sf.x, sf.y, cand.x, cand.y, FACTION.PLAYER, 28, true);
      if (p && p.length >= 2) {
        chosen.push({ x: cand.x, y: cand.y, pathLen: p.length, isFlag: cand.isFlag });
      }
    }
    return chosen;
  }

  function rebuildRoadSuggestions() {
    clearRoadSuggestions();
    if (!ui.roadMode || !ui.roadStartFlagId) return;
    const sf = state.flags.get(ui.roadStartFlagId);
    if (!sf) return;

    // Bright origin ring on the new building's entrance flag
    const sp = gridTo3D(state.map, sf.x, sf.y, 0.14);
    const originRing = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.64, 24),
      new THREE.MeshBasicMaterial({ color: '#78ffe8', side: THREE.DoubleSide, transparent: true, opacity: 0.90, depthWrite: false })
    );
    originRing.rotation.x = -Math.PI / 2;
    originRing.position.set(sp.x, sp.y, sp.z);
    originRing.renderOrder = 10;
    roadSuggestGroup.add(originRing);

    roadSuggestions = computeRoadSuggestions(ui.roadStartFlagId);
    for (let i = 0; i < roadSuggestions.length; i++) {
      const sug = roadSuggestions[i];
      const p = gridTo3D(state.map, sug.x, sug.y, 0.14);
      const wrap = new THREE.Group();
      wrap.position.set(p.x, p.y, p.z);

      const outerRing = new THREE.Mesh(
        new THREE.RingGeometry(0.46, 0.80, 24),
        new THREE.MeshBasicMaterial({ color: '#ffe45e', side: THREE.DoubleSide, transparent: true, opacity: 0.88, depthWrite: false })
      );
      outerRing.rotation.x = -Math.PI / 2;
      outerRing.renderOrder = 11;
      wrap.add(outerRing);

      const innerDisc = new THREE.Mesh(
        new THREE.CircleGeometry(0.38, 20),
        new THREE.MeshBasicMaterial({ color: '#6df7df', side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false })
      );
      innerDisc.rotation.x = -Math.PI / 2;
      innerDisc.position.y = 0.01;
      innerDisc.renderOrder = 10;
      wrap.add(innerDisc);

      const diamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        new THREE.MeshBasicMaterial({ color: '#fff07c', transparent: true, opacity: 0.95 })
      );
      diamond.position.y = 1.08;
      diamond.renderOrder = 12;
      wrap.add(diamond);

      roadSuggestGroup.add(wrap);
      roadBeaconItems.push({ wrap, outerRing, innerDisc, diamond, phase: i * 1.15 });
    }
  }

  function setPlaceType(type) {
    if (type && ui.roadLockedAfterBuild) {
      callbacks.onToast?.('Connect the road first, or click ✕ / press Esc to skip.', 'warning');
      return;
    }
    ui.placeType = type || null;
    if (type) {
      ui.roadMode = false;
      ui.roadStartFlagId = null;
      ui.roadLockedAfterBuild = false;
      ui.roadLockBuildingName = '';
      clearRoadPreview();
      clearRoadSuggestions();
      callbacks.onRoadLockChange?.(false, '');
    }
    if (ghostGroup) {
      scene.remove(ghostGroup);
      ghostGroup = null;
      ghostType = null;
    }
    refreshSitePads();
  }

  function setRoadMode(enabled, startFlagId = null, opts = {}) {
    ui.roadMode = !!enabled;
    ui.roadStartFlagId = startFlagId;
    if (ui.roadMode) {
      ui.roadLockedAfterBuild = !!opts.lockedForBuild;
      ui.roadLockBuildingName = opts.buildingName || '';
      ui.placeType = null;
      if (ghostGroup) { scene.remove(ghostGroup); ghostGroup = null; ghostType = null; }
      refreshSitePads();
      rebuildRoadSuggestions();
      callbacks.onRoadLockChange?.(ui.roadLockedAfterBuild, ui.roadLockBuildingName);
    } else {
      ui.roadLockedAfterBuild = false;
      ui.roadLockBuildingName = '';
      clearRoadPreview();
      clearRoadSuggestions();
      callbacks.onRoadLockChange?.(false, '');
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
      ghostGroup = createBuildingMesh3D(ui.placeType, 'active', 1, FACTION.PLAYER);
      ghostGroup.traverse((c) => {
        if (c.userData?.isShadowProxy || c.userData?.isContactShadow || c.userData?.isRooftopFlag) {
          c.visible = false;
          return;
        }
        if (c.isMesh) {
          c.castShadow = false;
          c.receiveShadow = false;
          if (c.userData?.isSpritePlane && c.material?.map) {
            c.material = new THREE.MeshBasicMaterial({
              map: c.material.map,
              color: ok ? '#62f285' : '#f2584c',
              transparent: true,
              alphaTest: 0.22,
              opacity: 0.58,
              depthWrite: false,
            });
          } else {
            c.material = new THREE.MeshStandardMaterial({
              color: ok ? '#62f285' : '#f2584c',
              transparent: true,
              opacity: 0.52,
              roughness: 0.7,
            });
          }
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
    const fogOn = isFogActive();

    // Animate glowing suggested road-attachment beacons
    if (roadBeaconItems.length > 0) {
      for (const b of roadBeaconItems) {
        const pulse = 1.0 + Math.sin(time * 4.5 + b.phase) * 0.16;
        b.outerRing.scale.setScalar(pulse);
        b.innerDisc.scale.setScalar(0.92 + Math.sin(time * 4.5 + b.phase) * 0.12);
        b.diamond.position.y = 1.06 + Math.sin(time * 3.8 + b.phase) * 0.18;
        b.diamond.rotation.y = time * 1.9 + b.phase;
      }
    }

    // Update smooth Fog-of-War texture whenever exploration or Test Mode toggles
    const fogHash = (state.fogVersion || 0) * 4 + (fogOn ? 1 : 0);
    if (terrainPack && fogHash !== lastFogHash) {
      terrainPack.updateFogTexture(map, fogOn);
      lastFogHash = fogHash;
    }
    if (terrainPack?.fogUniforms) {
      terrainPack.fogUniforms.uFogTime.value = time;
    }

    // 1. Buildings (hot-swaps seamlessly from placeholder to 2.5D PNG sprite or Blender GLB + live construction material piles!)
    for (const [id, bld] of state.buildings) {
      const stageBucket = bld.state === 'constructing' ? Math.floor((bld.buildProgress || 0) * 3) : 9;
      const assetMode = hasLoadedBuildingSprite(bld.type)
        ? (hasLoadedShadowGlb(`${bld.type}_shadow`) ? 'sprs' : 'spr')
        : (hasLoadedGlb(bld.type) ? 'glb' : 'proc');
      const key = `${bld.type}:${bld.state}:${stageBucket}:${assetMode}:${bld.faction}`;
      let rec = buildingMeshes.get(id);
      if (!rec || rec.stateKey !== key) {
        if (rec) scene.remove(rec.group);
        const grp = createBuildingMesh3D(bld.type, bld.state, bld.buildProgress || 0, bld.faction);
        const p = gridTo3D(map, bld.x, bld.y);
        grp.position.set(p.x, p.y - 0.04, p.z);
        scene.add(grp);
        rec = { group: grp, stateKey: key, pileGroup: null, pileSig: '' };
        buildingMeshes.set(id, rec);
      }
      const bldVisible = !fogOn || bld.faction === FACTION.PLAYER || map.explored[map.idx(bld.x, bld.y)] > 0;
      rec.group.visible = bldVisible;
      if (!bldVisible) continue;
      if (bld.state === 'constructing') {
        const def = BUILDING_DEFS[bld.type];
        const pHave = bld.buildCostDelivered?.plank || 0;
        const sHave = bld.buildCostDelivered?.stone || 0;
        const pNeed = def?.cost?.plank || 0;
        const sNeed = def?.cost?.stone || 0;
        const pileSig = `${pHave}/${pNeed}:${sHave}/${sNeed}:${Math.floor((bld.buildProgress || 0) * 5)}`;
        if (pileSig !== rec.pileSig) {
          if (rec.pileGroup) rec.group.remove(rec.pileGroup);
          rec.pileGroup = createConstructionPile3D(pHave, sHave, bld.buildProgress || 0);
          rec.pileGroup.add(createConstructionBadgeSprite(pHave, pNeed, sHave, sNeed));
          rec.group.add(rec.pileGroup);
          rec.pileSig = pileSig;
        }
      } else if (rec.pileGroup) {
        rec.group.remove(rec.pileGroup);
        rec.pileGroup = null;
        rec.pileSig = '';
      }
      if (rec.group.userData.sails && bld.state === 'active' && !bld.paused) {
        const spinRate = bld.workerPresent ? 2.45 : 1.15;
        const axis = rec.group.userData.sailsAxis || 'z';
        rec.group.userData.sails.rotation[axis] -= spinRate * dt;
      }
      if (rec.group.userData.wellCrank && bld.state === 'active') {
        const ww = bld.workerId ? state.settlers.get(bld.workerId) : null;
        const drawing = ww && ww.workSub === 'draw_water' && ww.state === 'outdoor_working';
        if (drawing) {
          rec.group.userData.wellCrank.rotation.y += dt * 5.2;
        }
        if (rec.group.userData.wellBucket) {
          const baseY = rec.group.userData.wellBucketBaseY ?? 0.25;
          const lift = drawing ? Math.sin(time * 2.4 + bld.id) * 0.16 + 0.08 : 0;
          rec.group.userData.wellBucket.position.y = baseY + lift;
        }
      }
      if (rec.group.userData.updateSawing) {
        const carp = bld.workerId ? state.settlers.get(bld.workerId) : null;
        const isSawingNow = !!(carp && carp.workSub === 'saw' && carp.state === 'outdoor_working' && bld.state === 'active' && !bld.paused);
        const sawProg = isSawingNow ? Math.max(0, Math.min(1, 1 - (carp.actionTimer || 0) / 3.8)) : 0;
        rec.group.userData.updateSawing(isSawingNow, sawProg, time);
      }
      if (rec.group.userData.sawhorseLog) {
        rec.group.userData.sawhorseLog.visible = bld.state === 'active' && !bld.paused && !!bld.isWorking;
      }
      if (rec.group.userData.mineFire) {
        const lit = bld.state === 'active' && !bld.paused && !bld.depleted && !!bld.isWorking;
        rec.group.userData.mineFire.visible = lit;
        if (lit && rec.group.userData.mineFlames) {
          const fl = rec.group.userData.mineFlames;
          const flick = 0.86 + Math.sin(time * 18 + bld.id * 3.1) * 0.14 + Math.sin(time * 31 + bld.id) * 0.08;
          fl.scale.set(0.92 + Math.sin(time * 14 + bld.id) * 0.08, flick, 0.92 + Math.cos(time * 16 + bld.id) * 0.08);
        }
      }
      if (rec.group.userData.mineCart) {
        const def = BUILDING_DEFS[bld.type];
        const cyc = Math.max(1, def?.cycleTime || 8.0);
        const prog = (bld.workTimer || 0) / cyc;
        const cart = rec.group.userData.mineCart;
        if (bld.state === 'active' && !bld.paused && !bld.depleted && bld.isWorking && prog > 0.68) {
          cart.visible = true;
          const u = (prog - 0.68) / 0.32;
          const outT = u < 0.55 ? u / 0.55 : Math.max(0, 1 - (u - 0.55) / 0.45);
          cart.position.z = 0.38 + outT * 1.38;
          if (rec.group.userData.mineCartOre) {
            rec.group.userData.mineCartOre.visible = u < 0.58;
          }
        } else {
          cart.visible = false;
        }
      }
    }

    // Active building chimney smoke emitter & updater
    smokeSpawnAccum += dt;
    if (smokeSpawnAccum >= 0.24) {
      smokeSpawnAccum = 0;
      for (const bld of state.buildings.values()) {
        if (bld.state !== 'active' || bld.paused || (!bld.isWorking && bld.type !== 'headquarters')) continue;
        if (fogOn && bld.faction !== FACTION.PLAYER && map.explored[map.idx(bld.x, bld.y)] === 0) continue;
        const off = BUILDING_CHIMNEY_OFFSETS[bld.type];
        if (!off) continue;
        if (Math.random() > (bld.type === 'barbecue' ? 0.78 : 0.42)) continue;
        const bp = gridTo3D(map, bld.x, bld.y);
        if (Math.hypot(bp.x - camState.target.x, bp.z - camState.target.z) > 44) continue;
        spawnSmokePuff(bp.x + off.x, bp.y + off.y, bp.z + off.z, off.dark);
      }
    }

    // Roaring 3D burning fire collapses when buildings are demolished!
    if (state.effects) {
      for (const fx of state.effects) {
        if (fx.type !== 'demolish_fire') continue;
        if (!fx.__spawned3d) {
          fx.__spawned3d = true;
          const bp = gridTo3D(map, fx.x, fx.y);
          const fg = new THREE.Group();
          fg.position.set(bp.x, bp.y, bp.z);

          // Feathered circular ash & glowing ember decal on ground (NO blocky black box!)
          const decal = new THREE.Mesh(new THREE.PlaneGeometry(2.75, 2.75), getAshDecalMat());
          decal.rotation.x = -Math.PI / 2;
          decal.position.y = 0.05;
          fg.add(decal);

          // Tumbled charred broken timber beams
          const debris = new THREE.Group();
          const beamMat = new THREE.MeshStandardMaterial({ color: '#2b2019', roughness: 0.96 });
          const beamSpecs = [
            [-0.42, 0.10, 0.18, 0.92, 0.12, 0.14, 0.25, 0.4, 0.18],
            [0.36, 0.12, -0.16, 0.86, 0.11, 0.13, -0.18, -0.6, -0.22],
            [0.05, 0.14, 0.28, 0.78, 0.10, 0.12, 0.32, 1.1, 0.10],
            [-0.18, 0.18, -0.24, 0.72, 0.10, 0.12, -0.28, 0.9, -0.35],
            [0.24, 0.08, 0.38, 0.56, 0.09, 0.10, 0.06, 0.2, 0.12],
          ];
          for (const [bx, by, bz, bw, bh, bd, rx, ry, rz] of beamSpecs) {
            const bm = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), beamMat);
            bm.position.set(bx, by, bz); bm.rotation.set(rx, ry, rz);
            bm.castShadow = true; debris.add(bm);
          }
          fg.add(debris);

          // Soft additive glowing flame sprites + rising ember sparks
          const flames = new THREE.Group();
          const flameTex = getFlameSpriteTex();
          const flameSpecs = [
            [0, 0.68, 0, 1.25, 1.75],
            [-0.38, 0.50, 0.20, 0.88, 1.28],
            [0.38, 0.54, -0.16, 0.95, 1.38],
            [0.14, 0.44, 0.34, 0.76, 1.10],
            [-0.18, 0.48, -0.30, 0.82, 1.20],
          ];
          const spriteList = [];
          for (const [sx, sy, sz, sw, sh] of flameSpecs) {
            const sp = new THREE.Sprite(new THREE.SpriteMaterial({
              map: flameTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.92,
            }));
            sp.position.set(sx, sy, sz);
            sp.scale.set(sw, sh, 1);
            flames.add(sp);
            spriteList.push({ sp, baseY: sy, sw, sh, phase: Math.random() * 6.28 });
          }
          fg.add(flames);
          demolishFireGroup.add(fg);
          activeFires.set(`${Math.random()}`, { group: fg, decal, debris, flames, spriteList, x: bp.x, y: bp.y, z: bp.z, age: 0, dur: fx.duration || 4.2, smokeT: 0 });
        }
      }
    }
    for (const [fk, fr] of activeFires) {
      fr.age += dt;
      if (fr.age >= fr.dur) {
        demolishFireGroup.remove(fr.group);
        activeFires.delete(fk);
        continue;
      }
      const u = fr.age / fr.dur;
      const env = u < 0.14 ? u / 0.14 : Math.max(0.0, 1 - (u - 0.14) / 0.86);
      const debrisEnv = Math.max(0.32, 1 - u * 0.62);
      fr.debris.scale.set(debrisEnv, debrisEnv, debrisEnv);
      fr.decal.material.opacity = Math.min(1, env * 1.4);
      for (const it of fr.spriteList) {
        const w = 0.86 + Math.sin(time * 16 + it.phase) * 0.16;
        const h = 0.82 + Math.sin(time * 21 + it.phase * 1.3) * 0.22;
        it.sp.scale.set(it.sw * w * env, it.sh * h * env, 1);
        it.sp.position.y = it.baseY * env + Math.sin(time * 12 + it.phase) * 0.06;
        it.sp.material.opacity = Math.max(0, env * 0.92);
      }
      fr.smokeT += dt;
      if (fr.smokeT >= 0.15) {
        fr.smokeT = 0;
        spawnSmokePuff(fr.x + (Math.random() - 0.5) * 0.55, fr.y + 0.95 * env + 0.28, fr.z + (Math.random() - 0.5) * 0.55, true);
      }
    }
    for (const p of smokePool) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const k = p.age / p.life;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.scale.setScalar(p.baseScale * (0.55 + k * 1.85));
      p.mesh.material.opacity = p.maxOpacity * (1 - k * k);
    }

    // Jumping miniature fish & water ripples inside fish-rich water zones near camera!
    fishSpawnAccum += dt;
    if (fishSpawnAccum >= 0.34 && fishTiles.length > 0) {
      fishSpawnAccum = 0;
      const slot = jumpFishPool.find((f) => !f.active);
      if (slot) {
        for (let tries = 0; tries < 6; tries++) {
          const ft = fishTiles[Math.floor(Math.random() * fishTiles.length)];
          if (Math.hypot(ft.x - camState.target.x, ft.z - camState.target.z) < 34) {
            const ang = Math.random() * Math.PI * 2;
            slot.active = true;
            slot.age = 0;
            slot.dur = 0.72 + Math.random() * 0.25;
            slot.x = ft.x + (Math.random() - 0.5) * 1.1;
            slot.z = ft.z + (Math.random() - 0.5) * 1.1;
            slot.dx = Math.cos(ang) * 0.58;
            slot.dz = Math.sin(ang) * 0.58;
            slot.h = 0.42 + Math.random() * 0.20;
            slot.mesh.rotation.y = Math.atan2(slot.dx, slot.dz) - Math.PI * 0.5;
            slot.mesh.visible = true;
            slot.ripple.visible = true;
            slot.ripple.position.set(slot.x, WATER_LEVEL + 0.03, slot.z);
            break;
          }
        }
      }
    }
    for (const f of jumpFishPool) {
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= f.dur) {
        f.active = false;
        f.mesh.visible = false;
        f.ripple.visible = false;
        continue;
      }
      const u = f.age / f.dur;
      const arcY = Math.sin(u * Math.PI) * f.h;
      f.mesh.position.set(f.x + (u - 0.5) * f.dx, WATER_LEVEL + arcY - 0.04, f.z + (u - 0.5) * f.dz);
      f.mesh.rotation.z = (0.5 - u) * 1.5;
      const ripScale = 0.65 + u * 2.25;
      f.ripple.scale.setScalar(ripScale);
      f.ripple.material.opacity = 0.62 * (1 - u);
    }
    for (const [id, rec] of buildingMeshes) {
      if (!state.buildings.has(id)) {
        scene.remove(rec.group);
        buildingMeshes.delete(id);
      }
    }

    // 2. Flags (shader-driven waving cloth + waiting 3D goods on flag pads!)
    updateFlagWindTime(time);
    updateTreeWindTime(time);
    for (const [id, flag] of state.flags) {
      let mesh = flagMeshes.get(id);
      if (!mesh) {
        mesh = createFlagMesh3D(flag.faction);
        const p = gridTo3D(map, flag.x, flag.y);
        mesh.position.set(p.x, p.y, p.z);
        mesh.userData.goodsGroup = new THREE.Group();
        mesh.userData.lastGoodsSig = '';
        mesh.add(mesh.userData.goodsGroup);
        scene.add(mesh);
        flagMeshes.set(id, mesh);
      }
      const flVis = !fogOn || flag.faction === FACTION.PLAYER || map.explored[map.idx(flag.x, flag.y)] > 0;
      mesh.visible = flVis;
      if (!flVis) continue;
      const goods = flag.goods || [];
      const sig = goods.slice(0, 8).map((g) => g.type).join(',');
      if (sig !== mesh.userData.lastGoodsSig) {
        mesh.userData.lastGoodsSig = sig;
        const gg = mesh.userData.goodsGroup;
        while (gg.children.length > 0) gg.remove(gg.children[0]);
        const count = Math.min(8, goods.length);
        for (let gi = 0; gi < count; gi++) {
          const gm = createGoodMesh3D(goods[gi].type);
          const ang = (gi / Math.max(1, count)) * Math.PI * 2 + 0.55;
          const r = gi < 5 ? 0.36 : 0.54;
          gm.position.set(Math.cos(ang) * r, 0.08, Math.sin(ang) * r * 0.88);
          gm.rotation.y = ang * 0.7;
          gg.add(gm);
        }
      }
    }
    for (const [id, mesh] of flagMeshes) {
      if (!state.flags.has(id)) {
        scene.remove(mesh);
        flagMeshes.delete(id);
      }
    }

    // 3. Articulated / Rigged Blender 3D Villagers, Peasant Women & Soldiers
    const villagerRigReady = hasLoadedSkinnedGlb('villager');
    const femaleRigReady = hasLoadedSkinnedGlb('villager_female');
    for (const [id, s] of state.settlers) {
      const sx = Math.max(0, Math.min(map.width - 1, Math.round(s.x)));
      const sy = Math.max(0, Math.min(map.height - 1, Math.round(s.y)));
      const fogHidden = fogOn && s.faction !== FACTION.PLAYER && map.explored[map.idx(sx, sy)] < 2;
      const hidden = s.state === 'inside_building' || s.state === 'child_studying' || s.exitDelay > 0 || fogHidden;
      let mesh = settlerMeshes.get(id);
      if (hidden) {
        if (mesh) mesh.visible = false;
        continue;
      }
      const wantFemale = s.role !== 'soldier' && s.role !== 'donkey' && s.gender === 'female' && femaleRigReady;
      if (
        !mesh ||
        (villagerRigReady && !mesh.userData.isRigged && s.role !== 'donkey') ||
        (wantFemale && !mesh.userData.isFemale) ||
        (s.role === 'donkey' && hasLoadedAnimalGlb('donkey') && !mesh.userData.isDonkey)
      ) {
        if (mesh) scene.remove(mesh);
        mesh = createSettlerMesh3D(s);
        mesh.userData.isFemale = wantFemale;
        mesh.traverse((c) => { if (c.isMesh) c.renderOrder = 2; });
        scene.add(mesh);
        settlerMeshes.set(id, mesh);
      }
      mesh.visible = true;
      const p = gridTo3D(map, s.x, s.y);
      let wx = p.x, wy = p.y, wz = p.z;
      let forcedYaw = null;

      // Natural woodcutter / quarrier standoff so they chop OUTSIDE tree trunks & granite rocks (facing the target!)
      if ((s.workSub === 'chop' || s.workSub === 'quarry') && s.targetX !== undefined && (s.state === 'outdoor_working' || s.state === 'outdoor_going')) {
        const tp = gridTo3D(map, s.targetX, s.targetY);
        const dToTgt = Math.hypot(wx - tp.x, wz - tp.z);
        const standoff = s.workSub === 'chop' ? 0.88 : 1.24;
        if (s.state === 'outdoor_working' || dToTgt < standoff) {
          const homeBld = s.homeBuildingId ? state.buildings.get(s.homeBuildingId) : null;
          let dirX = homeBld ? (gridTo3D(map, homeBld.x, homeBld.y).x - tp.x) : 0;
          let dirZ = homeBld ? (gridTo3D(map, homeBld.x, homeBld.y).z - tp.z) : 1;
          const dLen = Math.hypot(dirX, dirZ) || 1;
          dirX /= dLen; dirZ /= dLen;
          // Gently bias toward camera front (+Z) if dead behind the tree so worker stays visible!
          if (dirZ < -0.55) { dirZ = 0.25; const nl = Math.hypot(dirX, dirZ) || 1; dirX /= nl; dirZ /= nl; }
          wx = tp.x + dirX * standoff;
          wz = tp.z + dirZ * standoff;
          wy = sampleHeight3D(map, wx, wz);
          forcedYaw = Math.atan2(tp.x - wx, tp.z - wz);
        }
      }

      // Natural builder/carpenter facing inward toward construction site from any angle
      if (s.state === 'building' && s.targetBuildingId) {
        const tb = state.buildings.get(s.targetBuildingId);
        if (tb) {
          const bp = gridTo3D(map, tb.x, tb.y);
          forcedYaw = Math.atan2(bp.x - wx, bp.z - wz);
        }
      } else if (s.workSub === 'saw' && s.state === 'outdoor_working' && s.homeBuildingId) {
        const hb = state.buildings.get(s.homeBuildingId);
        if (hb) {
          const hp = gridTo3D(map, hb.x, hb.y);
          // Stand squarely on the open wooden terrace planks in front-right of the 3D sawbench facing the log!
          wx = hp.x - 1.32;
          wz = hp.z + 1.54;
          wy = sampleHeight3D(map, wx, wz) + 0.16;
          forcedYaw = Math.atan2((hp.x - 1.92) - wx, (hp.z + 1.08) - wz);
        }
      } else if (s.workSub === 'saw' && (s.state === 'outdoor_going' || s.state === 'outdoor_returning') && s.homeBuildingId) {
        const hb = state.buildings.get(s.homeBuildingId);
        if (hb) {
          const hp = gridTo3D(map, hb.x, hb.y);
          if (wx - hp.x < -0.55 && wz - hp.z > 0.50) {
            wy = sampleHeight3D(map, wx, wz) + 0.14;
          }
        }
      } else if (s.workSub === 'draw_water' && s.state === 'outdoor_working' && s.homeBuildingId) {
        const hb = state.buildings.get(s.homeBuildingId);
        if (hb) {
          const hp = gridTo3D(map, hb.x, hb.y);
          // Snap worker right beside WellCrank handle tip (+0.225, 0.941, +1.634) facing the well shaft!
          wx = hp.x + 0.32;
          wz = hp.z + 1.66;
          wy = sampleHeight3D(map, wx, wz);
          forcedYaw = Math.atan2((hp.x - 0.35) - wx, (hp.z + 1.72) - wz);
        }
      }

      mesh.position.set(wx, wy, wz);
      const isMoving = s.waypoints && s.waypointIdx < s.waypoints.length && !(s.state === 'outdoor_going' && forcedYaw !== null);

      if (mesh.userData.isRigged) {
        // Compute real-world 3D facing yaw & velocity-locked walk cycle speed (zero foot sliding!)
        let targetYaw = forcedYaw;
        let stepDist = 0;
        if (mesh.userData.prevX !== null && mesh.userData.prevZ !== null) {
          const dx = wx - mesh.userData.prevX;
          const dz = wz - mesh.userData.prevZ;
          stepDist = Math.hypot(dx, dz);
          if (targetYaw === null && stepDist > 0.003) {
            targetYaw = Math.atan2(dx, dz);
          }
        }
        mesh.userData.prevX = wx;
        mesh.userData.prevZ = wz;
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

        const instSpeed = dt > 1e-4 ? stepDist / dt : 0;
        if (isMoving && instSpeed > 0.05) {
          mesh.userData.smoothSpeed = mesh.userData.smoothSpeed
            ? mesh.userData.smoothSpeed * 0.72 + instSpeed * 0.28
            : instSpeed;
        } else if (!isMoving) {
          mesh.userData.smoothSpeed = 0;
        }

        const working = s.state === 'outdoor_working' || s.state === 'building';
        const animName = mesh.userData.isDonkey
          ? (isMoving ? 'Walk' : 'Idle')
          : working
            ? (s.workSub === 'saw' ? 'Saw' : s.workSub === 'fish' ? 'Fish' : s.workSub === 'plant' ? 'Dig' : 'Work')
            : isMoving ? (s.carrying ? 'Carry' : 'Walk') : 'Idle';
        // Match full 1-second gait stride (2 steps ≈ 0.88 world units at new smaller scale!) 1:1 with real ground speed!
        const walkRate = Math.max(0.85, Math.min(4.5, (mesh.userData.smoothSpeed || 3.4) / 0.88));
        const carryRate = Math.max(0.80, Math.min(4.5, (mesh.userData.smoothSpeed || 3.0) / 0.80));
        const rate = animName === 'Saw' ? 1.70 : animName === 'Fish' ? 0.90 : animName === 'Dig' ? 1.15 : animName === 'Work' ? 1.15 : animName === 'Carry' ? carryRate : animName === 'Walk' ? walkRate : 0.85;
        mesh.userData.setAnim(animName, rate);
        if (mesh.userData.setToolVisible) {
          mesh.userData.setToolVisible(!s.carrying);
        }
        if (mesh.userData.fishingLine) {
          const fishingNow = s.workSub === 'fish' && s.state === 'outdoor_working';
          mesh.userData.fishingLine.visible = fishingNow;
          if (fishingNow) {
            mesh.userData.fishingLine.position.y = 0.56 + Math.sin(time * 3.8 + id) * 0.035;
          }
        }
        if (mesh.userData.setCarriedGoods) {
          mesh.userData.setCarriedGoods(s.carrying ? s.carrying.type : null, s.carryingExtra ? s.carryingExtra.type : null);
        } else if (mesh.userData.setCarriedGood) {
          mesh.userData.setCarriedGood(s.carrying ? s.carrying.type : null);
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

    // 3b. Living 3D Wildlife & Pigfarm Livestock (culled around camera for locked 60 FPS!)
    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    const cullR = (BASE_HALF_H / camState.zoom) * Math.max(1.3, aspect) + 16;
    const cullR2 = cullR * cullR;
    const aliveAnimals = new Set();

    const syncOneAnimal = (key, a) => {
      if (fogOn) {
        const ax = Math.max(0, Math.min(map.width - 1, Math.round(a.x)));
        const ay = Math.max(0, Math.min(map.height - 1, Math.round(a.y)));
        if (map.explored[map.idx(ax, ay)] < 2) return;
      }
      const p = gridTo3D(map, a.x, a.y);
      const dxC = p.x - camState.target.x;
      const dzC = p.z - camState.target.z;
      if (dxC * dxC + dzC * dzC > cullR2) return;
      if (!hasLoadedAnimalGlb(a.kind)) return;
      aliveAnimals.add(key);

      let mesh = animalMeshes.get(key);
      if (!mesh) {
        mesh = createAnimalMesh3D(a);
        if (!mesh) return;
        scene.add(mesh);
        animalMeshes.set(key, mesh);
      }
      mesh.visible = true;

      const isWaterBird = a.kind === 'duck' || a.kind === 'swan';
      const isFlyer = a.kind === 'bird' || a.kind === 'seagull' || a.kind === 'eagle';
      let wy = p.y;
      if (isWaterBird) wy = WATER_LEVEL + 0.02 + Math.sin(time * 2.1 + a.id) * 0.02;
      else if (a.kind === 'butterfly') wy = Math.max(p.y, WATER_LEVEL) + 0.65 + Math.sin(time * 3.8 + a.id) * 0.22;
      else if (isFlyer) wy = Math.max(p.y, WATER_LEVEL) + (a.kind === 'eagle' ? 7.2 : a.kind === 'seagull' ? 5.6 : 4.8) + Math.sin(time * 1.4 + a.id) * 0.38;
      mesh.position.set(p.x, wy, p.z);

      let stepDist = 0;
      let targetYaw = null;
      if (isFlyer && (a.vx || a.vy)) {
        const vx = a.vx * 2.15;
        const vz = a.vy * 1.86;
        if (vx * vx + vz * vz > 0.001) targetYaw = Math.atan2(vx, vz);
      } else if (mesh.userData.prevX !== null && mesh.userData.prevZ !== null) {
        const dx = p.x - mesh.userData.prevX;
        const dz = p.z - mesh.userData.prevZ;
        stepDist = Math.hypot(dx, dz);
        if (stepDist > 0.002) targetYaw = Math.atan2(dx, dz);
      }
      mesh.userData.prevX = p.x;
      mesh.userData.prevZ = p.z;
      if (targetYaw !== null) {
        if (mesh.userData.smoothYaw === null) mesh.userData.smoothYaw = targetYaw;
        else {
          let diff = targetYaw - mesh.userData.smoothYaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          mesh.userData.smoothYaw += diff * Math.min(1, dt * 10);
        }
        mesh.rotation.y = mesh.userData.smoothYaw;
      }

      if (a.state === 'fallen') {
        mesh.rotation.z = Math.PI * 0.5;
        mesh.userData.setAnim('Idle', 0.01);
      } else {
        mesh.rotation.z = 0;
        const isMoving = a.state === 'moving' || stepDist > 0.002;
        if (isFlyer || a.kind === 'butterfly') {
          mesh.userData.setAnim('Fly', a.kind === 'eagle' ? 0.65 : a.kind === 'butterfly' ? 1.5 : 1.05);
        } else if (isWaterBird) {
          mesh.userData.setAnim(isMoving ? 'Swim' : 'Idle', 0.95);
        } else if ((a.kind === 'rabbit' || a.kind === 'frog') && a.state === 'moving') {
          mesh.userData.setClipPhase('Hop', a.hopPhase || 0);
        } else if (a.state === 'grazing' && mesh.userData.actions.Graze) {
          mesh.userData.setAnim('Graze', 0.90);
        } else if (isMoving && mesh.userData.actions.Walk) {
          const instSpd = dt > 1e-4 ? stepDist / dt : 0;
          mesh.userData.smoothSpeed = mesh.userData.smoothSpeed ? mesh.userData.smoothSpeed * 0.7 + instSpd * 0.3 : instSpd;
          mesh.userData.setAnim('Walk', Math.max(0.75, Math.min(3.5, (mesh.userData.smoothSpeed || 1.4) / mesh.userData.stride)));
        } else {
          mesh.userData.setAnim('Idle', 0.90);
        }
      }
      mesh.userData.mixer.update(dt);
    };

    if (state.wildlife) {
      for (const a of state.wildlife) syncOneAnimal(a.id, a);
    }
    // Cute farm pigs rooting in the dirt yard outside active pigfarms!
    for (const bld of state.buildings.values()) {
      if (bld.type !== 'pigfarm' || bld.state !== 'active') continue;
      for (let k = 0; k < 2; k++) {
        const ang = time * 0.45 + k * Math.PI + bld.id;
        syncOneAnimal(-bld.id * 10 - k, {
          id: -bld.id * 10 - k,
          kind: 'pig',
          x: bld.x + 0.55 + Math.cos(ang) * 0.42,
          y: bld.y + 0.35 + Math.sin(ang) * 0.34,
          state: Math.sin(time * 0.6 + k * 2) > 0.25 ? 'grazing' : 'moving',
        });
      }
    }
    for (const [key, mesh] of animalMeshes) {
      if (!aliveAnimals.has(key)) {
        scene.remove(mesh);
        animalMeshes.delete(key);
      }
    }

    // 4. Rebuild roads / doorway stubs / building dirt yards / borders / nature immediately when dirty
    let usageSum = 0;
    for (const r of state.roads.values()) usageSum += r.isUpgraded ? 1 : 0;
    const roadHash = state.roads.size * 100003 + usageSum * 1009 + state.buildings.size * 31 + state.flags.size;
    if (roadHash !== lastRoadHash) {
      clearGroup(yardsGroup);
      if (terrainPack?.updateWearTexture) terrainPack.updateWearTexture(state);
      yardsGroup = buildBuildingYardsMesh(state);
      scene.add(yardsGroup);
      clearGroup(roadsGroup);
      roadsGroup = buildRoadsMesh(state);
      scene.add(roadsGroup);
      lastRoadHash = roadHash;
    }

    const borderHash = state.buildings.size * 1009 + state.flags.size * 31;
    if (borderHash !== lastBorderHash) {
      clearGroup(bordersGroup);
      bordersGroup = buildTerritoryBorderMesh(state);
      scene.add(bordersGroup);
      lastBorderHash = borderHash;
    }

    const nh = computeNatureHash();
    if (nh !== lastNatureHash) {
      clearGroup(natureGroup);
      const { buckets } = buildNatureInstanced(state.map);
      natureGroup = populateNatureMeshes(state.map, buckets, gridTo3D);
      scene.add(natureGroup);
      lastNatureHash = nh;
      const gh = computeGraniteHash();
      if (gh !== lastGraniteHash) {
        if (terrainPack?.updateWearTexture) terrainPack.updateWearTexture(state);
        lastGraniteHash = gh;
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
          setRoadMode(true, res.building.flagId, { lockedForBuild: true, buildingName: bldName });
          callbacks.onToast?.(`Placed ${bldName}! Click a glowing point to connect road (✕ or Esc to skip).`, 'success');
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
          rebuildRoadSuggestions();
          callbacks.onToast?.('Select a glowing point or tile to connect road.', 'info');
        } else {
          const fl = placeFlag(state, v.x, v.y, FACTION.PLAYER, true);
          if (fl && fl.ok && fl.flag) {
            ui.roadStartFlagId = fl.flag.id;
            rebuildRoadSuggestions();
            callbacks.onToast?.('Flag placed! Click a glowing point to connect road.', 'info');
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
        // Forgiving snap onto nearby glowing suggestion beacon!
        let targetX = v.x;
        let targetY = v.y;
        let bestSnap = 1.25;
        for (const sug of roadSuggestions) {
          const d = Math.hypot(sug.x - v.x, sug.y - v.y);
          if (d <= bestSnap) {
            bestSnap = d;
            targetX = sug.x;
            targetY = sug.y;
          }
        }
        if (sf.x === targetX && sf.y === targetY) {
          callbacks.onToast?.('Select a different flag or glowing point to connect.', 'info');
          return;
        }
        const path = findRoadPath(state, sf.x, sf.y, targetX, targetY, FACTION.PLAYER, 40, true);
        if (!path) {
          callbacks.onToast?.(diagnoseRoadFailure(state, sf.x, sf.y, targetX, targetY, FACTION.PLAYER) || 'Could not route road there.', 'warning');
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

    if (isFogActive() && state.map.explored[v.idx] === 0) {
      callbacks.onToast?.('Unexplored territory — send a Scout or expand nearby.', 'info');
      return;
    }

    const bldId = state.buildingAt.get(v.idx);
    if (bldId) {
      const bld = state.buildings.get(bldId);
      if (bld) {
        ui.selected = { type: 'building', id: bldId };
        const p = gridTo3D(state.map, bld.x, bld.y, 0.09);
        selectedRing.position.set(p.x, p.y, p.z);
        selectedRing.visible = true;
        callbacks.onSelect?.(ui.selected);
        return;
      }
    }
    const flagId = state.flagAt.get(v.idx);
    if (flagId) {
      const fl = state.flags.get(flagId);
      ui.selected = { type: 'flag', id: flagId };
      if (fl) {
        const p = gridTo3D(state.map, fl.x, fl.y, 0.09);
        selectedRing.position.set(p.x, p.y, p.z);
        selectedRing.visible = true;
      }
      callbacks.onSelect?.(ui.selected);
      return;
    }
    // Clicking open ground or an existing road opens the Terrain/Road tile menu so players can place or split flags!
    ui.selected = { type: 'tile', x: v.x, y: v.y };
    const tp = gridTo3D(state.map, v.x, v.y, 0.09);
    selectedRing.position.set(tp.x, tp.y, tp.z);
    selectedRing.visible = true;
    callbacks.onSelect?.(ui.selected);
  }

  // Smooth locked-iso 1-finger/mouse pan & 2-finger pinch-to-zoom (full iPhone & desktop support!)
  const activePointers = new Map(); // pointerId -> { x, y, button }
  let movedDist = 0;
  let wasPinched = false;
  let primaryButton = 0;
  let prevPinchDist = 0;
  let prevPinchMidX = 0;
  let prevPinchMidY = 0;
  const dom = renderer.domElement;

  const panByPixels = (dx, dy) => {
    const rect = dom.getBoundingClientRect();
    const worldPerPx = (2 * BASE_HALF_H / camState.zoom) / Math.max(1, rect.height);
    const pitch = getCameraPitch(camState.zoom);
    camState.target.x -= dx * worldPerPx;
    camState.target.z -= (dy * worldPerPx) / Math.sin(pitch);
  };

  dom.addEventListener('contextmenu', (e) => e.preventDefault());
  dom.addEventListener('touchstart', (e) => { e.preventDefault(); }, { passive: false });
  dom.addEventListener('touchmove', (e) => { e.preventDefault(); }, { passive: false });

  dom.addEventListener('pointerdown', (e) => {
    dom.setPointerCapture?.(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
    if (activePointers.size === 1) {
      movedDist = 0;
      wasPinched = false;
      primaryButton = e.button;
    } else if (activePointers.size === 2) {
      wasPinched = true;
      const [p0, p1] = [...activePointers.values()];
      prevPinchDist = Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y));
      prevPinchMidX = (p0.x + p1.x) * 0.5;
      prevPinchMidY = (p0.y + p1.y) * 0.5;
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      const prev = activePointers.get(e.pointerId);
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (activePointers.size === 2) {
        const [p0, p1] = [...activePointers.values()];
        const dist = Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y));
        const midX = (p0.x + p1.x) * 0.5;
        const midY = (p0.y + p1.y) * 0.5;
        const scale = 1 + (dist / Math.max(10, prevPinchDist) - 1) * 0.72;
        camState.zoom = Math.max(0.45, Math.min(2.6, camState.zoom * scale));
        panByPixels(midX - prevPinchMidX, midY - prevPinchMidY);
        prevPinchDist = dist;
        prevPinchMidX = midX;
        prevPinchMidY = midY;
        applyCamera();
      } else if (activePointers.size === 1 && !wasPinched) {
        movedDist += Math.hypot(dx, dy);
        panByPixels(dx, dy);
        applyCamera();
      }
    } else if (e.pointerType !== 'touch') {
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

  const endPointer = (e) => {
    if (!activePointers.has(e.pointerId)) return;
    const wasLast = activePointers.size === 1;
    activePointers.delete(e.pointerId);
    if (wasLast) {
      if (!wasPinched && primaryButton === 0 && movedDist < 9 && e.target === dom) {
        handlePrimaryClick(e.clientX, e.clientY);
      }
      wasPinched = false;
      movedDist = 0;
    } else if (activePointers.size === 1) {
      // Prevent sudden jump when lifting one finger after a pinch
      prevPinchDist = 0;
    }
  };
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);

  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    const clampedDelta = Math.max(-55, Math.min(55, e.deltaY));
    camState.zoom = Math.max(0.45, Math.min(2.6, camState.zoom * Math.exp(-clampedDelta * 0.0018)));
    applyCamera();
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    camState.keys.add(e.key.toLowerCase());
    if (e.code === 'Digit1' || e.code === 'Numpad1') { callbacks.onSetSpeed?.(1); return; }
    if (e.code === 'Digit2' || e.code === 'Numpad2') { callbacks.onSetSpeed?.(2); return; }
    if (e.code === 'Digit3' || e.code === 'Numpad3') { callbacks.onSetSpeed?.(4); return; }
    if (e.code === 'Digit0' || e.code === 'Numpad0' || e.code === 'KeyP') { callbacks.onSetSpeed?.(0); return; }
    if (e.key === 'Escape') {
      setPlaceType(null);
      setRoadMode(false);
      ui.selected = null;
      selectedRing.visible = false;
      callbacks.onSelect?.(null);
      callbacks.onStateChange?.();
    } else if (e.key.toLowerCase() === 'r') {
      camState.zoom = 1.0;
      applyCamera();
    }
  });
  window.addEventListener('keyup', (e) => camState.keys.delete(e.key.toLowerCase()));

  window.addEventListener('resize', () => {
    const w = container.clientWidth || window.innerWidth;
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    const aspect = w / h;
    camera.left = -BASE_HALF_H * aspect;
    camera.right = BASE_HALF_H * aspect;
    camera.top = BASE_HALF_H;
    camera.bottom = -BASE_HALF_H;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    applyCamera();
  });

  function updateKeyboardPan(dt) {
    const speed = (16 / camState.zoom) * dt;
    let moved = false;
    if (camState.keys.has('w') || camState.keys.has('arrowup')) {
      camState.target.z -= speed; moved = true;
    }
    if (camState.keys.has('s') || camState.keys.has('arrowdown')) {
      camState.target.z += speed; moved = true;
    }
    if (camState.keys.has('a') || camState.keys.has('arrowleft')) {
      camState.target.x -= speed; moved = true;
    }
    if (camState.keys.has('d') || camState.keys.has('arrowright')) {
      camState.target.x += speed; moved = true;
    }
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
      cameraZoom: Number(camState.zoom.toFixed(3)),
      cameraPitchDeg: Number((getCameraPitch(camState.zoom) * 180 / Math.PI).toFixed(2)),
      buildings: state.buildings.size,
      playerBuildings: [...state.buildings.values()].filter((b) => b.faction === FACTION.PLAYER).length,
      aiBuildings: [...state.buildings.values()].filter((b) => b.faction === FACTION.AI).length,
      aiRoads: [...state.roads.values()].filter((r) => r.faction === FACTION.AI).length,
      flags: state.flags.size,
      settlers: state.settlers.size,
      roads: state.roads.size,
      fishTiles: fishTiles.length,
      smokeActive: smokePool.filter((p) => p.active).length,
      wildlifeVisible: animalMeshes.size,
      fogEnabled: isFogActive(),
      testMode: !!state.testMode,
      roadLocked: !!ui.roadLockedAfterBuild,
      roadSuggestionsCount: roadSuggestions.length,
      isTutorial: !!state.scenario?.isTutorial,
      tutorialStep: state.tutorial ? state.tutorial.stepIndex : -1,
      tutorialCompleted: !!state.tutorial?.completed,
      winner: state.winner,
    };
  }

  rebuildWorld(initialState);

  return {
    rebuildWorld,
    renderFrame,
    setPlaceType,
    setRoadMode,
    refreshFog: () => {
      if (terrainPack) {
        const fogOn = isFogActive();
        terrainPack.updateFogTexture(state.map, fogOn);
        lastFogHash = (state.fogVersion || 0) * 4 + (fogOn ? 1 : 0);
      }
    },
    focusOnHQ,
    focusOnTile: (gx, gy, zoom = 1.0) => {
      const p = gridTo3D(state.map, gx, gy);
      camState.target.set(p.x, p.y * 0.5, p.z + 0.8);
      if (typeof zoom === 'number' && !Number.isNaN(zoom)) {
        camState.zoom = Math.max(0.45, Math.min(2.6, zoom));
      }
      applyCamera();
    },
    focusOnAI: () => {
      const hq = findHQ(state, FACTION.AI);
      if (hq) {
        const p = gridTo3D(state.map, hq.x, hq.y);
        camState.target.set(p.x, p.y * 0.5, p.z + 0.8);
        camState.zoom = 1.0;
        applyCamera();
      }
    },
    resetCamera: () => { camState.zoom = 1.0; applyCamera(); },
    getUIState: () => ui,
    clearSelection: () => {
      ui.selected = null;
      selectedRing.visible = false;
      callbacks.onSelect?.(null);
    },
    placeFlagAt: (x, y, allowRoadJunction = true) => {
      const res = placeFlag(state, x, y, FACTION.PLAYER, allowRoadJunction);
      if (res && res.ok && res.flag) {
        ui.selected = { type: 'flag', id: res.flag.id };
        const fp = gridTo3D(state.map, res.flag.x, res.flag.y, 0.09);
        selectedRing.position.set(fp.x, fp.y, fp.z);
        selectedRing.visible = true;
        refreshSitePads();
        callbacks.onToast?.('Flag placed!', 'success');
        callbacks.onSelect?.(ui.selected);
        callbacks.onStateChange?.();
      } else {
        callbacks.onToast?.(res?.reason || 'Cannot place flag here.', 'warning');
      }
    },
    removeFlagSelected: () => {
      if (ui.selected?.type === 'flag') {
        const res = removeFlag(state, ui.selected.id, FACTION.PLAYER);
        if (res?.ok) {
          ui.selected = null;
          selectedRing.visible = false;
          callbacks.onSelect?.(null);
          callbacks.onToast?.('Flag removed.', 'info');
          refreshSitePads();
        } else {
          callbacks.onToast?.(res?.reason || 'Cannot remove flag.', 'warning');
        }
      }
    },
    removeRoadById: (roadId) => {
      removeRoad(state, roadId, FACTION.PLAYER);
      callbacks.onToast?.('Road removed.', 'info');
      callbacks.onSelect?.(ui.selected);
      refreshSitePads();
    },
    pauseSelected: () => {
      if (ui.selected?.type === 'building') {
        toggleBuildingPause(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onSelect?.(ui.selected);
      }
    },
    toggleGoldSelected: () => {
      if (ui.selected?.type === 'building') {
        toggleBuildingGold(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onSelect?.(ui.selected);
      }
    },
    setTargetSoldiersSelected: (n) => {
      if (ui.selected?.type === 'building') {
        setBuildingTargetSoldiers(state, ui.selected.id, FACTION.PLAYER, n);
        callbacks.onSelect?.(ui.selected);
      }
    },
    enqueueToolSelected: (tool) => {
      if (ui.selected?.type === 'building') {
        enqueueToolOrder(state, ui.selected.id, FACTION.PLAYER, tool);
        callbacks.onSelect?.(ui.selected);
      }
    },
    clearToolQueueSelected: () => {
      if (ui.selected?.type === 'building') {
        clearToolQueue(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onSelect?.(ui.selected);
      }
    },
    launchAttackSelected: (count) => {
      if (ui.selected?.type === 'building') {
        const res = launchAttack(state, ui.selected.id, FACTION.PLAYER, count);
        const sent = res?.sent || count;
        callbacks.onToast?.(res?.ok ? `Attack launched with ${sent} soldier${sent > 1 ? 's' : ''}!` : (res?.reason || 'Cannot attack.'), res?.ok ? 'success' : 'warning');
        callbacks.onSelect?.(ui.selected);
      }
    },
    demolishSelected: () => {
      if (ui.selected?.type === 'building') {
        demolishBuilding(state, ui.selected.id, FACTION.PLAYER);
        ui.selected = null;
        selectedRing.visible = false;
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
    callScoutAtSelected: () => {
      if (ui.selected?.type === 'flag') {
        callScout(state, ui.selected.id, FACTION.PLAYER);
        callbacks.onToast?.('Scout dispatched!', 'success');
      }
    },
  };
}
