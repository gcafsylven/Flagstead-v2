// Instant In-Game 3D Look-Dev Preview — uses the exact live Flagstead Three.js pipeline
// (same lighting, shadows, aquarelle grass shader, wind sway, HQ PNG + waving flags + shadow proxy)
// with zero map-gen/AI/simulation wait and live dirt-yard sliders + hot-reload.
import * as THREE from 'three';
import { BUILDING_DEFS, OBJECT_TYPE, SITE_TYPE, TERRAIN } from './constants.js';
import { createRendererAndLighting } from './lighting3d.js';
import {
  BUILDING_MODEL_SPECS,
  BUILDING_SPRITE_SPECS,
  buildNatureInstanced,
  createBuildingMesh3D,
  createFlagMesh3D,
  createSettlerMesh3D,
  populateNatureMeshes,
  preloadBuildingSprites,
  preloadTreeGlbs,
  reloadBuildingSprite,
  tryLoadGlb,
  tryLoadSkinnedGlb,
  updateFlagWindTime,
  updateTreeWindTime,
} from './models3d.js';
import {
  YARD_OFFSETS,
  buildBuildingYardsMesh,
  buildRoadsMesh,
  buildTerrain3D,
  preloadTerrainTextures,
} from './terrain3d.js';
import { gridTo3D } from './worldMath.js';

const params = new URLSearchParams(window.location.search);
const initBuilding = params.get('building') || 'headquarters';
const initZoom = parseFloat(params.get('zoom') || '1.52');
const initPanel = params.get('panel') !== '0';

const t0 = performance.now();
const statusEl = document.getElementById('ld-status');
const viewport = document.getElementById('viewport');
const panel = document.getElementById('lookdev-panel');
if (!initPanel) panel.classList.add('hidden');

const scene = new THREE.Scene();
const { renderer, updateShadowFocus } = createRendererAndLighting(viewport, scene);

const FIXED_PITCH = 0.61;
const ISO_DIST = 90;
const BASE_HALF_H = 13.2;
const getAspect = () => (viewport.clientWidth || window.innerWidth) / Math.max(1, viewport.clientHeight || window.innerHeight);

const camera = new THREE.OrthographicCamera(
  -BASE_HALF_H * getAspect(),
  BASE_HALF_H * getAspect(),
  BASE_HALF_H,
  -BASE_HALF_H,
  1,
  260
);

function buildPreviewMap() {
  const width = 22;
  const height = 22;
  const size = width * height;
  const idx = (x, y) => y * width + x;
  const terrain = new Uint8Array(size).fill(TERRAIN.GRASS);
  const elevation = new Float32Array(size).fill(1.6);
  const objectType = new Uint8Array(size);
  const objectStage = new Uint8Array(size);
  const signMineral = new Uint8Array(size);

  // Natural multi-level hills & gentle valley dips framing HQ's flat center courtyard
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      if ((x + y * 3) % 5 === 0) terrain[i] = TERRAIN.MEADOW;
      const dist = Math.hypot(x - 10, y - 10);
      let e = 1.6;
      if (dist > 4.2) {
        const t = Math.min(1, (dist - 4.2) / 4.2);
        const s = t * t * (3 - 2 * t);
        // Raised breezy hill knoll rear-left & rear-right, gentle dip bottom-left
        const knollL = Math.max(0, 1 - Math.hypot(x - 4, y - 6) / 6.2);
        const knollR = Math.max(0, 1 - Math.hypot(x - 16, y - 7) / 6.5);
        const dipBL  = Math.max(0, 1 - Math.hypot(x - 5, y - 16) / 5.5);
        e += s * ((knollL * knollL) * 1.45 + (knollR * knollR) * 1.75 - (dipBL * dipBL) * 0.55);
      }
      elevation[i] = Math.max(1.1, e);
    }
  }

  // Framing pine, new scalloped oak, white-bark birch, vibrant autumn trees, varied bushes & rock outcrops
  const props = [
    [5, 7, OBJECT_TYPE.TREE_OAK, 3],
    [6, 6, OBJECT_TYPE.TREE_PINE, 3],
    [4, 8, OBJECT_TYPE.TREE_BIRCH, 3],
    [5, 9, OBJECT_TYPE.TREE_AUTUMN, 3],
    [15, 8, OBJECT_TYPE.TREE_OAK, 3],
    [15, 10, OBJECT_TYPE.TREE_BIRCH, 3],
    [14, 12, OBJECT_TYPE.TREE_PINE, 3],
    [13, 13, OBJECT_TYPE.TREE_OAK, 3],
    [7, 13, OBJECT_TYPE.TREE_BIRCH, 3],
    [6, 14, OBJECT_TYPE.TREE_PINE, 3],
    [8, 5, OBJECT_TYPE.BUSH, 2],
    [14, 6, OBJECT_TYPE.BUSH, 2],
    [7, 9, OBJECT_TYPE.BUSH, 2],
    [13, 9, OBJECT_TYPE.BUSH, 2],
    [8, 12, OBJECT_TYPE.FERNS, 1],
    [6, 11, OBJECT_TYPE.GRANITE, 4],
    [5, 11, OBJECT_TYPE.GRANITE, 3],
    [5, 12, OBJECT_TYPE.GRANITE, 2],
    [7, 11, OBJECT_TYPE.GRANITE, 1],
    [14, 7, OBJECT_TYPE.GRANITE, 3],
    [15, 7, OBJECT_TYPE.GRANITE, 2],
  ];
  for (const [x, y, t, st] of props) {
    const i = idx(x, y);
    objectType[i] = t;
    objectStage[i] = st;
  }

  return { width, height, idx, terrain, elevation, objectType, objectStage, signMineral };
}

const map = buildPreviewMap();
const BLD_X = 10;
const BLD_Y = 10;
// Exact in-game SE neighbor for even row y=10 (DIRECTIONS_EVEN[1] = { dx: 0, dy: 1 })
const FLAG_X = 10;
const FLAG_Y = 11;

const centerWorld = gridTo3D(map, BLD_X, BLD_Y);
const camState = {
  target: new THREE.Vector3(centerWorld.x - 0.15, centerWorld.y + 0.5, centerWorld.z + 0.55),
  zoom: Number.isFinite(initZoom) ? initZoom : 1.42,
};

function applyCamera() {
  const aspect = getAspect();
  camera.left = -BASE_HALF_H * aspect;
  camera.right = BASE_HALF_H * aspect;
  camera.top = BASE_HALF_H;
  camera.bottom = -BASE_HALF_H;
  const horiz = Math.cos(FIXED_PITCH) * ISO_DIST;
  const vert = Math.sin(FIXED_PITCH) * ISO_DIST;
  camera.position.set(camState.target.x, camState.target.y + vert, camState.target.z + horiz);
  camera.lookAt(camState.target);
  camera.zoom = camState.zoom;
  camera.updateProjectionMatrix();
  updateShadowFocus(camState.target, Math.max(22, (BASE_HALF_H / camState.zoom) * Math.max(1.25, aspect) * 1.25));
}

function defaultYardFor(type) {
  const p = YARD_OFFSETS[type];
  if (p) return { radius: p.radius, back: p.back, side: p.side, scaleX: p.scaleX || 1, scaleZ: p.scaleZ || 1, rot: p.rot || 0 };
  const def = BUILDING_DEFS[type];
  const radius = def?.size === SITE_TYPE.LARGE ? 2.75
    : def?.size === SITE_TYPE.MEDIUM ? 2.28
      : def?.size === SITE_TYPE.MINE ? 2.08
        : 1.92;
  return { radius, back: 0, side: 0, scaleX: 1, scaleZ: 1, rot: 0 };
}

let currentType = initBuilding;
const yardOverrides = {};
let terrainPack = null;
let natureGroup = null;
let buildingGroup = null;
let flagGroup = null;
let demoWorkerGroup = null;
let yardsGroup = null;
let roadsGroup = null;

const proxyWireMat = new THREE.MeshBasicMaterial({ color: '#00e5ff', wireframe: true, transparent: true, opacity: 0.45 });
const origProxyMats = new WeakMap();

const chkFlag = document.getElementById('chk-flag');
const chkRoad = document.getElementById('chk-road');
const chkStones = document.getElementById('chk-stones');
const chkNature = document.getElementById('chk-nature');
const chkProxy = document.getElementById('chk-proxy');
const chkYard = document.getElementById('chk-yard');
const selBuilding = document.getElementById('ld-building');
const snippetEl = document.getElementById('ld-snippet');

const sliders = {
  radius: [document.getElementById('sl-radius'), document.getElementById('val-radius')],
  back:   [document.getElementById('sl-back'),   document.getElementById('val-back')],
  side:   [document.getElementById('sl-side'),   document.getElementById('val-side')],
  scaleX: [document.getElementById('sl-scalex'), document.getElementById('val-scalex')],
  scaleZ: [document.getElementById('sl-scalez'), document.getElementById('val-scalez')],
  rot:    [document.getElementById('sl-rot'),    document.getElementById('val-rot')],
};

function makeState() {
  const buildings = new Map([[1, { id: 1, type: currentType, x: BLD_X, y: BLD_Y, flagId: 1, faction: 0, state: 'active', progress: 1 }]]);
  const flags = new Map([[1, { id: 1, x: FLAG_X, y: FLAG_Y, buildingId: 1, faction: 0, roads: new Set([1]) }]]);
  const roads = new Map([[1, {
    id: 1,
    flagA: 1,
    flagB: 2,
    isUpgraded: false,
    path: [
      { x: FLAG_X, y: FLAG_Y },
      { x: FLAG_X + 0.55, y: FLAG_Y + 0.85 },
      { x: FLAG_X + 1.15, y: FLAG_Y + 1.75 },
      { x: FLAG_X + 1.85, y: FLAG_Y + 2.85 },
      { x: FLAG_X + 2.85, y: FLAG_Y + 4.85 },
      { x: FLAG_X + 3.65, y: FLAG_Y + 6.85 },
    ],
  }]]);
  return { map, buildings, flags, roads };
}

function disposeGroup(g) {
  if (!g) return;
  scene.remove(g);
  g.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
  });
}

function syncSliders(vals) {
  for (const [k, [inp, lbl]] of Object.entries(sliders)) {
    inp.value = String(vals[k]);
    lbl.textContent = Number(vals[k]).toFixed(2);
  }
  snippetEl.textContent = `${currentType}: { radius: ${vals.radius.toFixed(2)}, back: ${vals.back.toFixed(2)}, side: ${vals.side.toFixed(2)}, scaleX: ${vals.scaleX.toFixed(2)}, scaleZ: ${vals.scaleZ.toFixed(2)}, rot: ${vals.rot.toFixed(2)} },`;
}

function rebuildYardsAndRoad() {
  disposeGroup(yardsGroup);
  disposeGroup(roadsGroup);
  const st = makeState();
  if (terrainPack?.wearUniforms) terrainPack.wearUniforms.uWearEnabled.value = chkYard.checked ? 1.0 : 0.0;
  if (terrainPack?.updateWearTexture) terrainPack.updateWearTexture(st, { yardOverrides });
  if (chkYard.checked) {
    yardsGroup = buildBuildingYardsMesh(st, {
      yardOverrides,
      showSteppingStones: chkStones.checked,
    });
    scene.add(yardsGroup);
  } else {
    yardsGroup = null;
  }
  if (chkRoad.checked) {
    roadsGroup = buildRoadsMesh(st);
    scene.add(roadsGroup);
  } else {
    roadsGroup = null;
  }
}

function applyShadowProxyWire() {
  if (!buildingGroup) return;
  buildingGroup.traverse((c) => {
    if (c.isMesh && c.userData?.isShadowProxy) {
      if (!origProxyMats.has(c)) origProxyMats.set(c, c.material);
      c.material = chkProxy.checked ? proxyWireMat : origProxyMats.get(c);
    }
  });
}

async function rebuildBuilding(type) {
  currentType = type;
  if (!yardOverrides[type]) yardOverrides[type] = defaultYardFor(type);
  syncSliders(yardOverrides[type]);

  if (!BUILDING_SPRITE_SPECS[type] && BUILDING_MODEL_SPECS[type]) {
    const spec = BUILDING_MODEL_SPECS[type];
    await tryLoadGlb(type, spec.height, spec);
  }

  if (buildingGroup) scene.remove(buildingGroup);
  buildingGroup = createBuildingMesh3D(type, 'active', 1, 0);
  const bp = gridTo3D(map, BLD_X, BLD_Y);
  buildingGroup.position.set(bp.x, bp.y, bp.z);
  scene.add(buildingGroup);
  applyShadowProxyWire();

  if (flagGroup) scene.remove(flagGroup);
  flagGroup = createFlagMesh3D(0);
  const fp = gridTo3D(map, FLAG_X, FLAG_Y);
  flagGroup.position.set(fp.x, fp.y, fp.z);
  flagGroup.visible = chkFlag.checked;
  scene.add(flagGroup);

  if (demoWorkerGroup) {
    scene.remove(demoWorkerGroup);
    demoWorkerGroup = null;
  }
  if (type === 'sawmill') {
    await tryLoadSkinnedGlb('villager', 0.82);
    demoWorkerGroup = createSettlerMesh3D({ id: 99, role: 'carpenter', faction: 0, gender: 'male' });
    demoWorkerGroup.traverse((c) => { if (c.isMesh) c.renderOrder = 2; });
    const wx = bp.x - 1.32;
    const wz = bp.z + 1.54;
    demoWorkerGroup.position.set(wx, bp.y + 0.16, wz);
    demoWorkerGroup.rotation.y = Math.atan2((bp.x - 1.92) - wx, (bp.z + 1.08) - wz);
    if (demoWorkerGroup.userData.setToolVisible) demoWorkerGroup.userData.setToolVisible(true);
    if (demoWorkerGroup.userData.setAnim) demoWorkerGroup.userData.setAnim('Saw', 1.70);
    scene.add(demoWorkerGroup);
  }

  rebuildYardsAndRoad();
}

// Wire controls
selBuilding.value = initBuilding;
selBuilding.addEventListener('change', () => rebuildBuilding(selBuilding.value));

for (const [k, [inp, lbl]] of Object.entries(sliders)) {
  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    lbl.textContent = v.toFixed(2);
    if (!yardOverrides[currentType]) yardOverrides[currentType] = defaultYardFor(currentType);
    yardOverrides[currentType][k] = v;
    syncSliders(yardOverrides[currentType]);
    rebuildYardsAndRoad();
  });
}

document.getElementById('btn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(snippetEl.textContent); } catch { /* ignore */ }
  const btn = document.getElementById('btn-copy');
  btn.textContent = 'Copied!';
  setTimeout(() => { btn.textContent = 'Copy Offset'; }, 1200);
});

document.getElementById('btn-reset-yard').addEventListener('click', () => {
  yardOverrides[currentType] = defaultYardFor(currentType);
  syncSliders(yardOverrides[currentType]);
  rebuildYardsAndRoad();
});

chkFlag.addEventListener('change', () => { if (flagGroup) flagGroup.visible = chkFlag.checked; });
chkRoad.addEventListener('change', rebuildYardsAndRoad);
chkStones.addEventListener('change', rebuildYardsAndRoad);
chkNature.addEventListener('change', () => { if (natureGroup) natureGroup.visible = chkNature.checked; });
chkProxy.addEventListener('change', applyShadowProxyWire);
chkYard.addEventListener('change', rebuildYardsAndRoad);

document.getElementById('btn-reload').addEventListener('click', async () => {
  statusEl.textContent = 'Reloading…';
  if (BUILDING_SPRITE_SPECS[currentType]) await reloadBuildingSprite(currentType);
  await rebuildBuilding(currentType);
  statusEl.textContent = 'Reloaded';
});

document.getElementById('btn-reset-cam').addEventListener('click', () => {
  camState.target.set(centerWorld.x - 0.15, centerWorld.y + 0.5, centerWorld.z + 0.55);
  camState.zoom = Number.isFinite(initZoom) ? initZoom : 1.42;
  applyCamera();
});

document.getElementById('ld-toggle-btn').addEventListener('click', () => {
  panel.classList.toggle('hidden');
});

// Pan / Zoom / Reset camera
let dragging = false;
let lastX = 0;
let lastY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
});
window.addEventListener('pointerup', () => { dragging = false; });
window.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  const scale = (BASE_HALF_H * 2) / Math.max(1, viewport.clientHeight) / camState.zoom;
  camState.target.x -= dx * scale;
  camState.target.z -= dy * (scale / Math.sin(FIXED_PITCH));
  applyCamera();
});
renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY > 0 ? 0.92 : 1.09;
  camState.zoom = Math.max(0.55, Math.min(3.6, camState.zoom * factor));
  applyCamera();
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') document.getElementById('btn-reset-cam').click();
});
window.addEventListener('resize', () => {
  renderer.setSize(viewport.clientWidth || window.innerWidth, viewport.clientHeight || window.innerHeight);
  applyCamera();
});

// Boot preview fast (only textures + sprites + tree GLBs!)
(async () => {
  applyCamera();
  await Promise.all([
    preloadTerrainTextures(),
    preloadBuildingSprites(),
    preloadTreeGlbs(),
  ]);
  if (BUILDING_SPRITE_SPECS[initBuilding]) {
    await reloadBuildingSprite(initBuilding);
  }

  terrainPack = buildTerrain3D(map);
  if (terrainPack.fogUniforms) terrainPack.fogUniforms.uFogEnabled.value = 0.0;
  if (terrainPack.fogShroudMesh) terrainPack.fogShroudMesh.visible = false;
  if (terrainPack.waterMesh) terrainPack.waterMesh.visible = false;
  scene.add(terrainPack.terrainMesh);

  const { buckets } = buildNatureInstanced(map);
  natureGroup = populateNatureMeshes(map, buckets, gridTo3D);
  scene.add(natureGroup);

  await rebuildBuilding(initBuilding);

  const ms = Math.round(performance.now() - t0);
  statusEl.textContent = `Ready in ${ms}ms`;

  const clock = new THREE.Clock();
  let t = 0;
  const loop = () => {
    const dt = Math.min(0.05, clock.getDelta());
    t += dt;
    updateFlagWindTime(t);
    updateTreeWindTime(t);
    if (buildingGroup?.userData?.sails) {
      const axis = buildingGroup.userData.sailsAxis || 'z';
      buildingGroup.userData.sails.rotation[axis] -= 1.25 * dt;
    }
    if (buildingGroup?.userData?.updateSawing) {
      const prog = (t % 3.8) / 3.8;
      buildingGroup.userData.updateSawing(true, prog, t);
    }
    if (demoWorkerGroup?.userData?.mixer) {
      demoWorkerGroup.userData.mixer.update(dt);
    }
    if (terrainPack?.terrainMesh?.material?.userData?.uWindTime) {
      terrainPack.terrainMesh.material.userData.uWindTime.value = t;
    }
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  };
  loop();
})();
