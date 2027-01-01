// GLB-first 3D asset loader + cohesive stylized miniature-diorama fallback meshes.
// Drop any exported Blender .glb into v2/assets/models/<key>.glb and it automatically replaces the fallback!
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { OBJECT_TYPE, GOODS, MINERAL, TERRAIN } from './constants.js';
import { ELEV_Y, WATER_LEVEL, hashInt, sampleHeight3D } from './worldMath.js';
import { ASSET_VERSION } from './version.js';

const glbCache = new Map(); // key -> THREE.Group | null
const shadowGlbCache = new Map(); // key -> THREE.Group | null
const buildingSpriteCache = new Map(); // key -> THREE.Texture | null
const spriteTexLoader = new THREE.TextureLoader();
const skinnedGlbCache = new Map(); // key -> { root, clips, scale, yOff } | null
const animalGlbCache = new Map(); // kind -> { root, clips, scale, yOff } | null
const tunicMatCache = new Map(); // hex -> cloned MAT_Tunic THREE.Material
const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

// Shared Flagstead PBR diorama material palette (vibrant HQ terracotta, teal timber, warm plaster, carved stone)
const MATS = {
  roof: new THREE.MeshStandardMaterial({ color: '#c85a38', roughness: 0.78, metalness: 0.04 }),
  roofDark: new THREE.MeshStandardMaterial({ color: '#a24328', roughness: 0.80, metalness: 0.04 }),
  roofSlate: new THREE.MeshStandardMaterial({ color: '#586778', roughness: 0.74, metalness: 0.08 }),
  tealWood: new THREE.MeshStandardMaterial({ color: '#2b7a78', roughness: 0.76, metalness: 0.04 }),
  timber: new THREE.MeshStandardMaterial({ color: '#6e4a2b', roughness: 0.86 }),
  timberLight: new THREE.MeshStandardMaterial({ color: '#9c6e41', roughness: 0.84 }),
  plaster: new THREE.MeshStandardMaterial({ color: '#ece0c4', roughness: 0.88 }),
  stone: new THREE.MeshStandardMaterial({ color: '#999288', roughness: 0.86 }),
  stoneDark: new THREE.MeshStandardMaterial({ color: '#6e6a64', roughness: 0.90 }),
  granite: new THREE.MeshStandardMaterial({ color: '#8f949a', roughness: 0.86, flatShading: true }),
  graniteDark: new THREE.MeshStandardMaterial({ color: '#696e75', roughness: 0.90, flatShading: true }),
  glowWin: new THREE.MeshStandardMaterial({ color: '#ffd87c', emissive: '#e08b20', emissiveIntensity: 0.65, roughness: 0.35 }),
  sail: new THREE.MeshStandardMaterial({ color: '#efe5cc', roughness: 0.90, side: THREE.DoubleSide }),
  trunk: new THREE.MeshStandardMaterial({ color: '#6a4629', roughness: 0.90 }),
  pineFoliage: new THREE.MeshStandardMaterial({ color: '#255c42', roughness: 0.82 }),
  pineTop: new THREE.MeshStandardMaterial({ color: '#39784e', roughness: 0.80 }),
  oakFoliage: new THREE.MeshStandardMaterial({ color: '#4c6d2c', roughness: 0.84 }),
  birchFoliage: new THREE.MeshStandardMaterial({ color: '#82aa3a', roughness: 0.82 }),
  autumnFoliage: new THREE.MeshStandardMaterial({ color: '#bc6424', roughness: 0.82 }),
  palmFoliage: new THREE.MeshStandardMaterial({ color: '#569438', roughness: 0.78 }),
  bushGreen: new THREE.MeshStandardMaterial({ color: '#527c2e', roughness: 0.86 }),
  bushAutumn: new THREE.MeshStandardMaterial({ color: '#b86224', roughness: 0.86 }),
  berryRed: new THREE.MeshStandardMaterial({ color: '#c82b2b', roughness: 0.35 }),
  iron: new THREE.MeshStandardMaterial({ color: '#4b5560', roughness: 0.45, metalness: 0.55 }),
  gold: new THREE.MeshStandardMaterial({ color: '#e6b83c', roughness: 0.32, metalness: 0.75 }),
  skin: new THREE.MeshStandardMaterial({ color: '#f0bfa0', roughness: 0.72 }),
  hair: new THREE.MeshStandardMaterial({ color: '#5c3b22', roughness: 0.85 }),
  boots: new THREE.MeshStandardMaterial({ color: '#4e331e', roughness: 0.88 }),
  water: new THREE.MeshStandardMaterial({ color: '#4ca6d8', roughness: 0.25, metalness: 0.12 }),
  yard: new THREE.MeshStandardMaterial({ color: '#8f724d', roughness: 0.96, polygonOffset: true, polygonOffsetFactor: -1 }),
};

const ROLE_COLORS = {
  builder: '#dfa428',
  carpenter: '#c27b2b',
  woodcutter: '#2d752a',
  forester: '#559e38',
  hunter: '#226e4e',
  scout: '#226e4e',
  stonemason: '#7a8899',
  miner: '#4c5561',
  farmer: '#c98c30',
  baker: '#dfd7c5',
  miller: '#dfd7c5',
  fisher: '#297ca3',
  wellworker: '#297ca3',
  smith: '#873528',
  smelter: '#873528',
  geologist: '#7a3fa8',
  teacher: '#355385',
};

function enableShadows(obj) {
  obj.traverse((c) => {
    if (c.isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return obj;
}

const MODELS_BASE_URL = new URL('../assets/models/', import.meta.url).href;
const SPRITES_BASE_URL = new URL('../assets/sprites/', import.meta.url).href;

// 2.5D upright PNG building sprite specs (paired with fixed-pitch orthographic camera!)
export const BUILDING_SPRITE_SPECS = {
  headquarters: {
    file: 'headquarters.png',
    shadowGlb: 'headquarters_shadow',
    screenWidth: 6.25,
    aspect: 953 / 1024,
    offsetX: -0.68,
    offsetZ: 0.85,
    pitch: 0.61, // ~35 deg fixed isometric pitch
    aoRadiusX: 3.35,
    aoRadiusZ: 2.55,
    aoOffsetX: -0.75,
    aoOffsetZ: -0.60,
    rooftopFlags: [
      { u: 541.5 / 953, v:  92 / 1024, scale: 1.06 }, // central clock tower
      { u:  89.2 / 953, v: 430 / 1024, scale: 0.92 }, // far-left corner tower
      { u: 854.5 / 953, v: 466 / 1024, scale: 0.92 }, // far-right corner tower
      { u: 331.0 / 953, v: 621 / 1024, scale: 0.90 }, // front-bottom corner tower
    ],
  },
  woodcutter: {
    file: 'woodcutter.png',
    screenWidth: 4.15,
    aspect: 1024 / 942,
    offsetX: -0.66,
    offsetZ: 1.62,
    pitch: 0.61,
    aoRadiusX: 2.25,
    aoRadiusZ: 1.65,
    aoOffsetX: -0.62,
    aoOffsetZ: -0.25,
    shadowShapes: [
      { kind: 'box', size: [2.55, 2.10, 1.95], pos: [0.18, 1.05, -0.10], rotY: 0.52 },  // main log cabin
      { kind: 'box', size: [1.05, 1.25, 1.10], pos: [-1.18, 0.62, 0.25], rotY: 0.52 }, // left woodshed
      { kind: 'box', size: [0.46, 0.72, 0.46], pos: [-0.08, 2.38, -0.45], rotY: 0.52 }, // stone chimney
    ],
  },
  forester: {
    file: 'forester.png',
    screenWidth: 4.30,
    aspect: 1024 / 990,
    offsetX: -0.74,
    offsetZ: 1.72,
    pitch: 0.61,
    aoRadiusX: 2.30,
    aoRadiusZ: 1.70,
    aoOffsetX: -0.68,
    aoOffsetZ: -0.28,
    shadowShapes: [
      { kind: 'box', size: [2.65, 2.45, 2.05], pos: [0.22, 1.22, -0.14], rotY: 0.52 }, // steep mossy cabin
      { kind: 'box', size: [0.92, 1.05, 0.85], pos: [-0.30, 1.85, 0.50], rotY: 0.52 }, // front dormer
      { kind: 'box', size: [0.46, 0.76, 0.46], pos: [0.02, 2.75, -0.52], rotY: 0.52 }, // stone chimney
    ],
  },
  hunter: {
    file: 'hunter.png',
    screenWidth: 4.25,
    aspect: 1024 / 877,
    offsetX: -0.68,
    offsetZ: 1.38,
    pitch: 0.61,
    aoRadiusX: 2.25,
    aoRadiusZ: 1.65,
    aoOffsetX: -0.66,
    aoOffsetZ: -0.26,
    shadowShapes: [
      { kind: 'box', size: [2.58, 2.20, 1.98], pos: [0.22, 1.10, -0.12], rotY: 0.52 },  // log cabin
      { kind: 'box', size: [0.95, 1.20, 0.90], pos: [-1.15, 0.60, 0.28], rotY: 0.52 }, // rear-left lean-to & smokehouse
      { kind: 'box', size: [0.46, 0.72, 0.46], pos: [-0.04, 2.48, -0.45], rotY: 0.52 }, // stone chimney
    ],
  },
  sawmill: {
    file: 'sawmill.png',
    screenWidth: 5.05,
    aspect: 1024 / 855,
    offsetX: -1.13,
    offsetZ: 1.96,
    pitch: 0.61,
    aoRadiusX: 2.65,
    aoRadiusZ: 1.92,
    aoOffsetX: -0.96,
    aoOffsetZ: -0.18,
    terraceDepthMode: true,
    terraceSawbench: true,
    shadowShapes: [
      { kind: 'box', size: [2.85, 2.45, 2.15], pos: [0.72, 1.22, -0.22], rotY: 0.52, occlude: false }, // main workshop hall
      { kind: 'box', size: [2.45, 1.40, 1.70], pos: [-0.52, 0.70, 0.34], rotY: 0.52, occlude: false }, // sawbench canopy lean-to
      { kind: 'box', size: [2.75, 0.26, 1.95], pos: [-0.72, 0.13, 0.62], rotY: 0.52, occlude: false }, // low timber deck
      { kind: 'box', size: [0.46, 0.74, 0.46], pos: [0.42, 2.75, -0.58], rotY: 0.52, occlude: false }, // stone chimney
      // Tight rear-only occluder strictly behind the back wall/roof ridge (never touches the open front terrace!)
      { kind: 'box', size: [2.40, 2.40, 0.40], pos: [0.85, 1.20, -1.35], rotY: 0.52, occlude: true, noShadow: true },
    ],
  },
  quarry: {
    file: 'quarry.png',
    screenWidth: 5.20,
    aspect: 1024 / 788,
    offsetX: -1.26,
    offsetZ: 1.66,
    pitch: 0.61,
    aoRadiusX: 2.75,
    aoRadiusZ: 1.92,
    aoOffsetX: -1.16,
    aoOffsetZ: -0.28,
    shadowShapes: [
      { kind: 'box', size: [2.65, 1.95, 1.95], pos: [-0.88, 0.98, -0.22], rotY: 0.52 }, // left stepped cliff rock
      { kind: 'box', size: [1.55, 2.60, 1.35], pos: [-0.62, 1.30, -0.58], rotY: 0.52 }, // upper cliff plateau
      { kind: 'box', size: [0.48, 3.85, 0.48], pos: [-0.20, 1.92, -0.45], rotY: 0.52 }, // crane mast
      { kind: 'box', size: [1.65, 0.34, 0.34], pos: [-0.62, 3.55, -0.32], rotZ: 0.28, rotY: 0.52 }, // crane jib
      { kind: 'box', size: [2.35, 2.10, 1.85], pos: [1.22, 1.05, 0.04], rotY: 0.52 },   // red-tile mason workshop
      { kind: 'box', size: [0.44, 0.74, 0.44], pos: [1.24, 2.40, -0.42], rotY: 0.52 },  // chimney
    ],
  },
  mill: {
    file: 'mill.png',
    screenWidth: 3.55,
    aspect: 715 / 1024,
    offsetX: -0.21,
    offsetZ: 1.17,
    pitch: 0.61,
    aoRadiusX: 1.88,
    aoRadiusZ: 1.48,
    aoOffsetX: -0.20,
    aoOffsetZ: -0.28,
    windmillHub: {
      u: 478 / 715,
      v: 403 / 1024,
      radius: 1.48,
      yaw: 0.36,
      pitchTilt: -0.05,
      dz: 0.72,
    },
    shadowShapes: [
      { kind: 'cyl', size: [0.92, 1.24, 2.65], seg: 12, pos: [-0.04, 1.32, -0.08] }, // tapered stone tower
      { kind: 'cone', size: [1.34, 2.05], seg: 12, pos: [-0.04, 3.52, -0.08] },      // conical teal roof
      { kind: 'box', size: [0.95, 1.18, 1.05], pos: [1.05, 0.59, -0.04], rotY: 0.48 }, // right timber lean-to
    ],
  },
};

const SHADOW_PROXY_MAT = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const DEPTH_OCCLUDER_MAT = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
let spriteContactAoMatCache = null;
let terraceContactMatCache = null;

function getTerraceContactMaterial() {
  if (terraceContactMatCache) return terraceContactMatCache;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 12, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(22, 10, 4, 0.42)');
  g.addColorStop(0.55, 'rgba(22, 10, 4, 0.24)');
  g.addColorStop(1.0, 'rgba(22, 10, 4, 0.00)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  terraceContactMatCache = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
  return terraceContactMatCache;
}

// Handcrafted 3D carpenter's sawbench + raw log/prepared-plank stack on the sawmill's open wooden terrace
function createSawmillTerrace3D() {
  const root = new THREE.Group();
  const cutEndMat = new THREE.MeshStandardMaterial({ color: '#e5c894', roughness: 0.84 });
  const freshPlankMat = new THREE.MeshStandardMaterial({ color: '#e2b672', roughness: 0.76, metalness: 0.0 });
  const plankEdgeMat = new THREE.MeshStandardMaterial({ color: '#b58446', roughness: 0.82 });
  const stackPlankMatA = new THREE.MeshStandardMaterial({ color: '#dfb06c', roughness: 0.78 });
  const stackPlankMatB = new THREE.MeshStandardMaterial({ color: '#cfa05c', roughness: 0.80 });
  const sawdustMat = new THREE.MeshStandardMaterial({ color: '#edd08c', roughness: 0.88 });

  const makeBarkLog = (radius, length) => {
    const lg = new THREE.Group();
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.04, length, 10), MATS.trunk);
    cyl.rotation.z = Math.PI / 2;
    cyl.castShadow = true;
    cyl.receiveShadow = true;
    lg.add(cyl);
    const endGeo = new THREE.CircleGeometry(radius * 0.96, 10);
    const endR = new THREE.Mesh(endGeo, cutEndMat);
    endR.rotation.y = Math.PI / 2;
    endR.position.x = length * 0.5 + 0.002;
    const endL = new THREE.Mesh(endGeo, cutEndMat);
    endL.rotation.y = -Math.PI / 2;
    endL.position.x = -length * 0.5 - 0.002;
    lg.add(endR, endL);
    return lg;
  };

  // --- A. 3D Carpenter's Sawbench ---
  const bench = new THREE.Group();
  bench.position.set(-1.92, 0.16, 1.08);
  bench.rotation.y = -0.58;
  bench.scale.setScalar(0.86);

  const benchAO = new THREE.Mesh(new THREE.PlaneGeometry(1.58, 0.88), getTerraceContactMaterial());
  benchAO.rotation.x = -Math.PI / 2;
  benchAO.position.set(0, 0.01, 0.02);
  bench.add(benchAO);

  const legGeo = new THREE.BoxGeometry(0.055, 0.52, 0.055);
  const beamGeo = new THREE.BoxGeometry(0.42, 0.07, 0.09);
  const braceGeo = new THREE.BoxGeometry(0.04, 0.045, 0.34);
  const bracketGeo = new THREE.BoxGeometry(0.065, 0.075, 0.098);
  for (const hx of [-0.39, 0.39]) {
    const horse = new THREE.Group();
    horse.position.x = hx;
    const beam = new THREE.Mesh(beamGeo, MATS.timber);
    beam.rotation.y = Math.PI / 2;
    beam.position.y = 0.46;
    beam.castShadow = true;
    beam.receiveShadow = true;
    horse.add(beam);

    for (const [lx, lz, rz, rx] of [
      [-0.08, -0.14,  0.14, -0.24],
      [-0.08,  0.14,  0.14,  0.24],
      [ 0.08, -0.14, -0.14, -0.24],
      [ 0.08,  0.14, -0.14,  0.24],
    ]) {
      const leg = new THREE.Mesh(legGeo, MATS.timber);
      leg.position.set(lx, 0.24, lz);
      leg.rotation.set(rx, 0, rz);
      leg.castShadow = true;
      leg.receiveShadow = true;
      horse.add(leg);
    }

    const brace = new THREE.Mesh(braceGeo, MATS.timberLight);
    brace.position.set(0, 0.19, 0);
    brace.castShadow = true;
    horse.add(brace);

    for (const bz of [-0.14, 0.14]) {
      const brk = new THREE.Mesh(bracketGeo, MATS.iron);
      brk.position.set(0, 0.455, bz);
      horse.add(brk);
    }
    bench.add(horse);
  }

  // Raw timber log staged across the twin sawhorses
  const workingLog = makeBarkLog(0.095, 1.24);
  workingLog.position.set(0, 0.56, -0.02);
  bench.add(workingLog);

  // Freshly sawn long golden plank emerging alongside the log toward the carpenter
  const sawnPlank = new THREE.Group();
  const plankBody = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.048, 0.19), freshPlankMat);
  plankBody.castShadow = true;
  plankBody.receiveShadow = true;
  sawnPlank.add(plankBody);
  const edgeStripGeo = new THREE.BoxGeometry(1.262, 0.016, 0.014);
  const edgeF = new THREE.Mesh(edgeStripGeo, plankEdgeMat);
  edgeF.position.set(0, 0.0, 0.094);
  const edgeB = new THREE.Mesh(edgeStripGeo, plankEdgeMat);
  edgeB.position.set(0, 0.0, -0.094);
  sawnPlank.add(edgeF, edgeB);
  sawnPlank.position.set(0, 0.55, 0.06);
  sawnPlank.visible = false;
  bench.add(sawnPlank);

  // 14 animated golden sawdust chips fluttering down from the active cut point
  const sawdustGroup = new THREE.Group();
  const chipGeo = new THREE.BoxGeometry(0.028, 0.014, 0.020);
  const chips = [];
  for (let i = 0; i < 14; i++) {
    const ch = new THREE.Mesh(chipGeo, sawdustMat);
    sawdustGroup.add(ch);
    chips.push({
      mesh: ch,
      idx: i,
      spreadX: ((i * 37) % 11 - 5) * 0.028,
      spreadZ: ((i * 53) % 11 - 5) * 0.032 + 0.07,
      spin: ((i * 19) % 7 + 2) * 1.4,
    });
  }
  sawdustGroup.visible = false;
  bench.add(sawdustGroup);
  root.add(bench);

  // --- B. 3D Lumber & Prepared-Planks Stack on left terrace corner ---
  const stack = new THREE.Group();
  stack.position.set(-2.58, 0.16, 0.82);
  stack.rotation.y = -0.58;
  stack.scale.setScalar(0.88);

  const stackAO = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 0.86), getTerraceContactMaterial());
  stackAO.rotation.x = -Math.PI / 2;
  stackAO.position.set(0, 0.01, 0);
  stack.add(stackAO);

  // 3 stacked raw dark-bark timber logs
  for (const [lx, ly, lz, len] of [
    [-0.04, 0.078, -0.17, 0.94],
    [ 0.00, 0.078, -0.02, 0.92],
    [-0.02, 0.195, -0.095, 0.88],
  ]) {
    const lg = makeBarkLog(0.075, len);
    lg.position.set(lx, ly, lz);
    stack.add(lg);
  }

  // Neat stack of 4 freshly sawn long golden planks beside the logs
  for (let k = 0; k < 4; k++) {
    const pm = new THREE.Mesh(
      new THREE.BoxGeometry(0.96, 0.042, 0.17),
      k % 2 === 0 ? stackPlankMatA : stackPlankMatB
    );
    pm.position.set(0.04 + (k % 2) * 0.02, 0.024 + k * 0.044, 0.21 + (k === 3 ? -0.01 : 0));
    pm.rotation.y = (k - 1.5) * 0.025;
    pm.castShadow = true;
    pm.receiveShadow = true;
    stack.add(pm);
  }
  root.add(stack);

  // Draw all terrace props cleanly after the depthWrite:false sawmill sprite (renderOrder = 2)
  root.traverse((c) => {
    if (c.isMesh) c.renderOrder = 2;
  });

  function updateSawing(isSawing, progress = 0, time = 0) {
    const p = Math.max(0, Math.min(1, progress));
    if (isSawing) {
      workingLog.position.y = 0.56 + Math.sin(time * 28) * 0.005;
      workingLog.scale.set(1, 1, 1.0 - p * 0.22);

      sawnPlank.visible = true;
      sawnPlank.scale.set(0.24 + p * 0.76, 1, 0.88);
      sawnPlank.position.set(0, 0.565, 0.08 + p * 0.10);
      sawnPlank.rotation.x = p * 0.08;

      sawdustGroup.visible = true;
      const cutX = -0.45 + p * 0.90;
      for (const c of chips) {
        const ph = (time * 2.4 + c.idx * 0.17) % 1;
        const arcY = 0.58 + Math.sin(ph * Math.PI) * 0.12 - ph * ph * 0.56;
        c.mesh.position.set(
          cutX + c.spreadX * (0.4 + ph * 1.4),
          Math.max(0.02, arcY),
          0.08 + c.spreadZ * (0.4 + ph * 1.3)
        );
        c.mesh.rotation.set(time * c.spin, time * c.spin * 0.7, ph * 3.1);
      }
    } else {
      workingLog.position.y = 0.56;
      workingLog.scale.set(1, 1, 1);
      sawnPlank.visible = false;
      sawdustGroup.visible = false;
    }
  }

  return { group: root, updateSawing };
}

function getSpriteContactAoMaterial() {
  if (spriteContactAoMatCache) return spriteContactAoMatCache;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 14, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(14, 28, 10, 0.48)');
  g.addColorStop(0.55, 'rgba(14, 28, 10, 0.28)');
  g.addColorStop(0.82, 'rgba(14, 28, 10, 0.10)');
  g.addColorStop(1.0, 'rgba(14, 28, 10, 0.00)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  spriteContactAoMatCache = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  return spriteContactAoMatCache;
}

export async function tryLoadBuildingSprite(key) {
  const spec = BUILDING_SPRITE_SPECS[key];
  if (!spec) return null;
  if (buildingSpriteCache.has(key)) return buildingSpriteCache.get(key);
  const url = `${SPRITES_BASE_URL}${spec.file}?v=${ASSET_VERSION}`;
  try {
    const tex = await spriteTexLoader.loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    buildingSpriteCache.set(key, tex);
    return tex;
  } catch {
    buildingSpriteCache.set(key, null);
    return null;
  }
}

export function hasLoadedBuildingSprite(key) {
  return !!buildingSpriteCache.get(key);
}

// Hot-reload a 2.5D building PNG sprite (and its shadow proxy GLB) for rapid look-dev iteration
export async function reloadBuildingSprite(key) {
  const spec = BUILDING_SPRITE_SPECS[key];
  if (!spec) return null;
  const oldTex = buildingSpriteCache.get(key);
  if (oldTex && oldTex.dispose) oldTex.dispose();
  buildingSpriteCache.delete(key);
  const ts = Date.now();
  try {
    const tex = await spriteTexLoader.loadAsync(`${SPRITES_BASE_URL}${spec.file}?t=${ts}`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    buildingSpriteCache.set(key, tex);
    if (spec.shadowGlb) {
      shadowGlbCache.delete(spec.shadowGlb);
      try {
        const gltf = await gltfLoader.loadAsync(`${MODELS_BASE_URL}${spec.shadowGlb}.glb?t=${ts}`);
        const root = gltf.scene;
        root.traverse((c) => {
          if (c.isMesh) {
            c.material = SHADOW_PROXY_MAT;
            c.castShadow = true;
            c.receiveShadow = false;
            c.userData.isShadowProxy = true;
          }
        });
        shadowGlbCache.set(spec.shadowGlb, root);
      } catch { /* ignore */ }
    }
    return tex;
  } catch {
    buildingSpriteCache.set(key, null);
    return null;
  }
}

export async function tryLoadShadowGlb(key) {
  if (!key) return null;
  if (shadowGlbCache.has(key)) return shadowGlbCache.get(key);
  const url = `${MODELS_BASE_URL}${key}.glb?v=${ASSET_VERSION}`;
  try {
    const res = await fetch(url, { method: 'HEAD' });
    if (!res.ok) {
      shadowGlbCache.set(key, null);
      return null;
    }
    const gltf = await gltfLoader.loadAsync(url);
    const root = gltf.scene;
    // Keep exact calibrated identity transform (pre-aligned to the 2.5D PNG sprite in Blender!)
    root.traverse((c) => {
      if (c.isMesh) {
        c.material = SHADOW_PROXY_MAT;
        c.castShadow = true;
        c.receiveShadow = false;
        c.userData.isShadowProxy = true;
      }
    });
    shadowGlbCache.set(key, root);
    return root;
  } catch {
    shadowGlbCache.set(key, null);
    return null;
  }
}

export function hasLoadedShadowGlb(key) {
  return !!shadowGlbCache.get(key);
}

export async function preloadBuildingSprites(keys = Object.keys(BUILDING_SPRITE_SPECS)) {
  await Promise.allSettled(keys.map(async (k) => {
    const spec = BUILDING_SPRITE_SPECS[k];
    await Promise.allSettled([
      tryLoadBuildingSprite(k),
      spec?.shadowGlb ? tryLoadShadowGlb(spec.shadowGlb) : Promise.resolve(),
    ]);
  }));
}

// Helper: rich stylized 4-blade animated windmill wheel matching the 2.5D PNG aesthetic
function createWindmillSails3D(radius = 1.62) {
  const pivot = new THREE.Group();
  const sailClothMat = new THREE.MeshStandardMaterial({
    color: '#f2e6cb',
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const ironBandMat = new THREE.MeshStandardMaterial({ color: '#4c4640', roughness: 0.55, metalness: 0.45 });

  // Carved warm wood axle boss cap projecting slightly forward
  const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.21, 0.24, 12), MATS.timber);
  boss.rotation.x = Math.PI / 2;
  boss.position.z = 0.06;
  boss.castShadow = true;
  boss.receiveShadow = true;
  pivot.add(boss);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.06, 12), ironBandMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.z = 0.03;
  collar.castShadow = true;
  pivot.add(collar);

  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 0.10, 10), MATS.timberLight);
  cap.rotation.x = Math.PI / 2;
  cap.position.z = 0.20;
  cap.castShadow = true;
  pivot.add(cap);

  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = (i * Math.PI) / 2 + 0.35;

    // Tapered timber main spar
    const spar = new THREE.Mesh(new THREE.BoxGeometry(0.085, radius, 0.075), MATS.timber);
    spar.position.set(0, radius * 0.5 + 0.08, 0.06);
    spar.castShadow = true;
    spar.receiveShadow = true;
    arm.add(spar);

    // Warm cream-linen sail panel mounted slightly behind-offset to the spar (classic angled sail look!)
    const sailW = radius * 0.24;
    const sailH = radius * 0.72;
    const sailY = radius * 0.58 + 0.08;
    const sail = new THREE.Mesh(new THREE.PlaneGeometry(sailW, sailH), sailClothMat);
    sail.position.set(sailW * 0.5 + 0.03, sailY, 0.05);
    sail.rotation.y = 0.18;
    sail.castShadow = true;
    sail.receiveShadow = true;
    arm.add(sail);

    // Wooden lattice frame outer rail + 5 cross-bars
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.032, sailH + 0.02, 0.032), MATS.timberLight);
    rail.position.set(sailW + 0.04, sailY, 0.06);
    rail.castShadow = true;
    arm.add(rail);

    for (let r = 0; r < 5; r++) {
      const ry = sailY - sailH * 0.48 + (r / 4) * sailH * 0.96;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(sailW + 0.04, 0.030, 0.036), MATS.timberLight);
      bar.position.set(sailW * 0.5 + 0.025, ry, 0.065);
      bar.castShadow = true;
      arm.add(bar);
    }

    pivot.add(arm);
  }
  return pivot;
}

function createBuildingSpriteMesh3D(type, faction = 0) {
  const spec = BUILDING_SPRITE_SPECS[type];
  const tex = buildingSpriteCache.get(type);
  const g = new THREE.Group();
  if (!spec || !tex) return g;

  const w = spec.screenWidth;
  const imgAspect = tex.image && tex.image.height ? tex.image.width / tex.image.height : spec.aspect;
  const screenH = w / imgAspect;
  // Compensate upright quad height for the fixed camera pitch so the PNG renders with zero foreshortening!
  const planeH = screenH / Math.cos(spec.pitch);

  const geo = new THREE.PlaneGeometry(w, planeH);
  geo.translate(0, planeH * 0.5, 0);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: !spec.terraceDepthMode,
    alphaTest: spec.terraceDepthMode ? 0.22 : 0.08,
    depthWrite: !spec.terraceDepthMode,
    depthTest: true,
    side: THREE.FrontSide,
    toneMapped: true,
  });
  const spriteMesh = new THREE.Mesh(geo, mat);
  spriteMesh.position.set(spec.offsetX, -0.02, spec.offsetZ);
  spriteMesh.castShadow = false;
  spriteMesh.receiveShadow = false;
  spriteMesh.renderOrder = spec.terraceDepthMode ? 1 : 0;
  spriteMesh.userData.isSpritePlane = true;
  g.add(spriteMesh);

  // Attach real-time shader-animated 3D waving rooftop pennants anchored to spire finials
  if (Array.isArray(spec.rooftopFlags)) {
    for (const rf of spec.rooftopFlags) {
      // Clear full shader wind trough amplitude (~0.115 in -Z) so flags never clip behind the sprite plane!
      const dz = 0.14;
      const fx = spec.offsetX + (rf.u - 0.5) * w;
      const fy = -0.02 + (1 - rf.v) * planeH - dz * Math.tan(spec.pitch);
      const fz = spec.offsetZ + dz;
      const fl = createRooftopFlag3D(faction, rf.scale ?? 1.0);
      fl.position.set(fx, fy, fz);
      g.add(fl);
    }
  }

  // Optional animated 3D windmill wheel anchored to the PNG sprite's wooden axle boss
  if (spec.windmillHub) {
    const hub = spec.windmillHub;
    const dz = hub.dz ?? 0.34;
    const hx = spec.offsetX + (hub.u - 0.5) * w;
    const hy = -0.02 + (1 - hub.v) * planeH + dz * Math.tan(spec.pitch);
    const hz = spec.offsetZ + dz;
    const hubMount = new THREE.Group();
    hubMount.position.set(hx, hy, hz);
    hubMount.rotation.set(hub.pitchTilt ?? -0.10, hub.yaw ?? 0.42, 0);
    const sailsPivot = createWindmillSails3D(hub.radius ?? 1.58);
    hubMount.add(sailsPivot);
    g.add(hubMount);
    g.userData.sails = sailsPivot;
    g.userData.sailsAxis = 'z';
  }

  // Soft elliptical contact shadow under building footprint (skip on terraceDepthMode so transparent AO
  // never draws over the opaque-queue depthWrite:false sprite — GLSL wearSample.g already grounds it!)
  if (!spec.terraceDepthMode) {
    const aoGeo = new THREE.PlaneGeometry(spec.aoRadiusX * 2, spec.aoRadiusZ * 2);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMesh = new THREE.Mesh(aoGeo, getSpriteContactAoMaterial());
    aoMesh.position.set(spec.aoOffsetX, 0.06, spec.aoOffsetZ);
    aoMesh.renderOrder = 0;
    aoMesh.userData.isContactShadow = true;
    g.add(aoMesh);
  }

  // Optional handcrafted 3D workshop props on the sawmill's open wooden terrace
  if (spec.terraceSawbench) {
    const terrace = createSawmillTerrace3D();
    g.add(terrace.group);
    g.userData.updateSawing = terrace.updateSawing;
  }

  // Invisible calibrated 3D shadow-caster proxy (exact Blender GLB if loaded, else per-building shadowShapes)
  const shadowRoot = spec.shadowGlb ? shadowGlbCache.get(spec.shadowGlb) : null;
  if (shadowRoot) {
    const proxyClone = shadowRoot.clone(true);
    proxyClone.userData.isShadowProxy = true;
    proxyClone.traverse((c) => {
      if (c.isMesh) {
        c.material = SHADOW_PROXY_MAT;
        c.castShadow = true;
        c.receiveShadow = false;
        c.userData.isShadowProxy = true;
      }
    });
    g.add(proxyClone);
  } else if (Array.isArray(spec.shadowShapes) && spec.shadowShapes.length > 0) {
    const proxyGrp = new THREE.Group();
    proxyGrp.position.set(spec.aoOffsetX, 0, spec.aoOffsetZ);
    proxyGrp.userData.isShadowProxy = true;
    for (const sh of spec.shadowShapes) {
      let pGeo;
      if (sh.kind === 'cyl') {
        pGeo = new THREE.CylinderGeometry(sh.size[0], sh.size[1], sh.size[2], sh.seg || 10);
      } else if (sh.kind === 'cone') {
        pGeo = new THREE.ConeGeometry(sh.size[0], sh.size[1], sh.seg || 10);
      } else {
        pGeo = new THREE.BoxGeometry(sh.size[0], sh.size[1], sh.size[2]);
      }
      const pm = new THREE.Mesh(pGeo, SHADOW_PROXY_MAT);
      pm.position.set(sh.pos[0], sh.pos[1], sh.pos[2]);
      if (sh.rotX) pm.rotation.x = sh.rotX;
      if (sh.rotY) pm.rotation.y = sh.rotY;
      if (sh.rotZ) pm.rotation.z = sh.rotZ;
      if (!sh.noShadow) {
        pm.castShadow = true;
        pm.receiveShadow = false;
        pm.userData.isShadowProxy = true;
        proxyGrp.add(pm);
      }
      // Invisible depth-only occluder so workers behind the cabin roof stay occluded while open terrace stays clear!
      if (spec.terraceDepthMode && sh.occlude) {
        const occ = new THREE.Mesh(pGeo, DEPTH_OCCLUDER_MAT);
        occ.position.copy(pm.position);
        occ.rotation.copy(pm.rotation);
        occ.renderOrder = 1;
        occ.castShadow = false;
        occ.receiveShadow = false;
        occ.userData.isDepthOccluder = true;
        proxyGrp.add(occ);
      }
    }
    g.add(proxyGrp);
  } else if (type === 'headquarters') {
    // Lightweight fallback primitive proxy for HQ before GLB finishes loading
    const proxyGrp = new THREE.Group();
    proxyGrp.position.set(spec.aoOffsetX, 0, spec.aoOffsetZ);
    proxyGrp.userData.isShadowProxy = true;
    const addShadowMesh = (pGeo, px, py, pz) => {
      const pm = new THREE.Mesh(pGeo, SHADOW_PROXY_MAT);
      pm.position.set(px, py, pz);
      pm.castShadow = true;
      pm.receiveShadow = false;
      pm.userData.isShadowProxy = true;
      proxyGrp.add(pm);
    };
    const turretPositions = [
      [-2.0, -1.35, 0.56, 2.55],
      [ 2.0, -1.35, 0.56, 2.55],
      [-1.95, 1.35, 0.58, 2.75],
      [ 1.95, 1.35, 0.58, 2.60],
    ];
    for (const [tx, tz, tr, th] of turretPositions) {
      addShadowMesh(new THREE.CylinderGeometry(tr * 0.85, tr, th, 8), tx, th * 0.5, tz);
    }
    addShadowMesh(new THREE.BoxGeometry(3.4, 2.6, 2.2), -0.1, 1.3, -0.15);
    addShadowMesh(new THREE.BoxGeometry(4.1, 1.35, 2.9), 0, 0.68, 0.05);
    addShadowMesh(new THREE.CylinderGeometry(0.62, 0.72, 4.9, 8), 0.35, 2.45, -0.55);
    g.add(proxyGrp);
  }

  return g;
}

// Attempt to load optional Tripo/Blender .glb (supports EXT_meshopt_compression natively!)
export async function tryLoadGlb(key, targetHeight = 2.4, opts = {}) {
  if (glbCache.has(key)) return glbCache.get(key);
  const url = `${MODELS_BASE_URL}${key}.glb?v=${ASSET_VERSION}`;
  try {
    const res = await fetch(url, { method: 'HEAD' });
    if (!res.ok) {
      glbCache.set(key, null);
      return null;
    }
    const gltf = await gltfLoader.loadAsync(url);
    const root = gltf.scene;
    const tiltGroup = new THREE.Group();
    if (opts.rotX || opts.rotZ) {
      tiltGroup.rotation.set(opts.rotX || 0, 0, opts.rotZ || 0);
    }
    tiltGroup.add(root);
    tiltGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(tiltGroup);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const scale = size.y > 0.001 ? targetHeight / size.y : 1;
    tiltGroup.scale.setScalar(scale);
    tiltGroup.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    const pivot = new THREE.Group();
    pivot.add(tiltGroup);
    if (opts.rotY) pivot.rotation.y = opts.rotY;
    if (opts.backOffset || opts.sideOffset) {
      const back = opts.backOffset || 0;
      const side = opts.sideOffset || 0;
      // SE unit vector is (+0.5, +0.866); right-of-SE unit vector is (+0.866, -0.5)
      pivot.position.x += -0.5 * back + 0.866 * side;
      pivot.position.z += -0.866 * back - 0.5 * side;
    }
    if (opts.yOffset) pivot.position.y = opts.yOffset;
    const wrap = new THREE.Group();
    wrap.add(pivot);
    enableShadows(wrap);
    glbCache.set(key, wrap);
    return wrap;
  } catch {
    glbCache.set(key, null);
    return null;
  }
}

export function hasLoadedGlb(key) {
  return !!glbCache.get(key);
}

export function getLoadedGlbClone(key) {
  const g = glbCache.get(key);
  return g ? g.clone(true) : null;
}

// Proportional heights & SE-flag facing overrides for all 31 Flagstead buildings.
// SE flag offset is (+1.075, +1.86) => ~0.54 rad (+31°) east of +Z.
// HQ's Blender-baked gate faces +Z; raw Tripo GLBs export canonical front face on +X.
const SE_FACING = 0.54;
const TRIPO_SE_ROT = -Math.PI / 2 + SE_FACING;

export const BUILDING_MODEL_SPECS = {
  headquarters:   { height: 5.15, rotY: SE_FACING, backOffset: 0.95, sideOffset: -0.35 },
  woodcutter:     { height: 2.75, rotY: TRIPO_SE_ROT },
  forester:       { height: 2.22, rotY: TRIPO_SE_ROT },
  quarry:         { height: 2.52, rotY: TRIPO_SE_ROT },
  well:           { height: 2.55, rotY: TRIPO_SE_ROT },
  fishery:        { height: 2.65, rotY: TRIPO_SE_ROT },
  hunter:         { height: 2.65, rotY: TRIPO_SE_ROT },
  barbecue:       { height: 3.05, rotY: TRIPO_SE_ROT },
  barracks:       { height: 3.10, rotY: TRIPO_SE_ROT },
  house:          { height: 2.65, rotY: TRIPO_SE_ROT },
  storehouse:     { height: 3.60, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  sawmill:        { height: 3.20, rotY: TRIPO_SE_ROT },
  mill:           { height: 4.30, rotY: TRIPO_SE_ROT },
  bakery:         { height: 3.15, rotY: TRIPO_SE_ROT },
  brewery:        { height: 3.20, rotY: TRIPO_SE_ROT },
  slaughterhouse: { height: 3.10, rotY: TRIPO_SE_ROT },
  smelter:        { height: 3.35, rotY: TRIPO_SE_ROT },
  armory:         { height: 3.20, rotY: TRIPO_SE_ROT },
  metalworks:     { height: 3.15, rotY: TRIPO_SE_ROT },
  mint:           { height: 3.35, rotY: TRIPO_SE_ROT },
  school:         { height: 3.45, rotY: TRIPO_SE_ROT },
  guardhouse:     { height: 3.45, rotY: TRIPO_SE_ROT },
  watchtower:     { height: 4.35, rotY: TRIPO_SE_ROT },
  farm:           { height: 3.95, rotY: TRIPO_SE_ROT, backOffset: 0.40 },
  pigfarm:        { height: 3.65, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  donkeyfarm:     { height: 3.65, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  fortress:       { height: 4.65, rotY: TRIPO_SE_ROT, backOffset: 0.45 },
  coal_mine:      { height: 2.65, rotY: TRIPO_SE_ROT },
  iron_mine:      { height: 2.65, rotY: TRIPO_SE_ROT },
  gold_mine:      { height: 2.65, rotY: TRIPO_SE_ROT },
  granite_mine:   { height: 2.65, rotY: TRIPO_SE_ROT },
};

// Pre-wired Tripo/Blender tree GLB specs — automatically replaces procedural trees once placed in assets/models/
export const TREE_MODEL_SPECS = {
  tree_pine:   { height: 3.15 },
  tree_oak:    { height: 2.95 },
  tree_birch:  { height: 3.05 },
  tree_autumn: { height: 2.90 },
  tree_palm:   { height: 2.95 },
};

const TREE_KEYS = Object.keys(TREE_MODEL_SPECS);

// 5 varied non-conical beveled cartoon 3D rock/mountain archetypes matching HQ & quarry stonework
export const GRANITE_MODEL_SPECS = {
  granite_1: { height: 1.75 },
  granite_2: { height: 2.02 },
  granite_3: { height: 1.62 },
  granite_4: { height: 1.86 },
  granite_5: { height: 1.38 },
};
const GRANITE_KEYS = Object.keys(GRANITE_MODEL_SPECS);

export function getLoadedTreeMask() {
  let mask = 0;
  for (let i = 0; i < TREE_KEYS.length; i++) {
    if (glbCache.get(TREE_KEYS[i])) mask |= (1 << i);
  }
  for (let i = 0; i < GRANITE_KEYS.length; i++) {
    if (glbCache.get(GRANITE_KEYS[i])) mask |= (1 << (TREE_KEYS.length + i));
  }
  return mask;
}

const treeWindUniform = { value: 0 };
export function updateTreeWindTime(time) {
  treeWindUniform.value = time;
}

const TREE_TYPE_IDS = { tree_oak: 0, tree_birch: 1, tree_pine: 2, tree_autumn: 3, tree_palm: 4 };
const windMatPatched = new WeakMap();
function patchTreeMaterialWind(mat, minY = 0, maxY = 1, treeKey = 'tree_oak') {
  if (!mat) return mat;
  const span = Math.max(0.1, maxY - minY);
  const typeId = TREE_TYPE_IDS[treeKey] ?? 0;
  const key = `${mat.uuid}:${typeId}:${Math.round(minY * 100)}:${Math.round(span * 100)}`;
  if (windMatPatched.has(mat)) {
    const cachedMap = windMatPatched.get(mat);
    if (cachedMap.has(key)) return cachedMap.get(key);
  }
  // Clone once per material+bounds+species so non-tree materials are never affected
  const wm = mat.clone();
  wm.roughness = Math.max(wm.roughness ?? 0.85, 0.78);
  wm.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeWindTime = treeWindUniform;
    shader.uniforms.uTreeMinY = { value: minY };
    shader.uniforms.uTreeSpan = { value: span };
    shader.uniforms.uTreeType = { value: typeId };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTreeWindTime;
        uniform float uTreeMinY;
        uniform float uTreeSpan;
        varying float vTreeH;
        varying float vTreeUp;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float tPhase = instanceMatrix[3].x * 0.73 + instanceMatrix[3].z * 0.57;
        #else
          float tPhase = modelMatrix[3].x * 0.73 + modelMatrix[3].z * 0.57;
        #endif
        float hNorm = clamp((position.y - uTreeMinY) / uTreeSpan, 0.0, 1.0);
        vTreeH = hNorm;
        vTreeUp = clamp(normal.y, -1.0, 1.0);
        // Ultra-subtle coherent canopy breeze anchored at trunk base (ZERO breathing/bloating blob!)
        float hMask = smoothstep(0.20, 1.0, hNorm);
        float sway = hMask * hMask;
        float bendX = (sin(uTreeWindTime * 0.92 + tPhase) * 0.011 + sin(uTreeWindTime * 1.65 + tPhase * 1.4) * 0.003) * uTreeSpan * sway;
        float bendZ = (sin(uTreeWindTime * 0.78 + tPhase * 1.2) * 0.007) * uTreeSpan * sway;
        float tipDist = smoothstep(0.16, 0.44, length(position.xz) / uTreeSpan);
        float flutter = sin(uTreeWindTime * 2.15 + tPhase * 1.9) * 0.0024 * uTreeSpan * hMask * tipDist;
        transformed.x += bendX + flutter;
        transformed.z += bendZ + flutter * 0.6;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTreeType;
        varying float vTreeH;
        varying float vTreeUp;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float _treeFoliageMask = 0.0;
        float _treeCrownSun = clamp(smoothstep(0.35, 0.95, vTreeH) * 0.65 + smoothstep(-0.20, 0.85, vTreeUp) * 0.35, 0.0, 1.0);
        {
          float greenDom = diffuseColor.g - max(diffuseColor.r, diffuseColor.b);
          float redOrangeDom = (abs(uTreeType - 3.0) < 0.25) ? (diffuseColor.r - diffuseColor.b) : 0.0;
          // Strictly protect white birch bark & warm brown trunks from green foliage tinting!
          float foliageMask = (abs(uTreeType - 3.0) < 0.25)
            ? clamp(smoothstep(0.18, 0.34, redOrangeDom) * smoothstep(0.24, 0.36, vTreeH), 0.0, 1.0)
            : clamp(smoothstep(0.04, 0.14, greenDom) * smoothstep(0.18, 0.30, vTreeH), 0.0, 1.0);
          _treeFoliageMask = foliageMask;

          // Harmonize all tree species to rich, darker, natural woodland colors matching HQ & meadow
          vec3 cLow = vec3(0.028, 0.105, 0.018);
          vec3 cTop = vec3(0.095, 0.215, 0.032);
          float blendW = 0.82;
          float lumScale = 1.35;
          float lumBias = 0.54;
          float lumMax = 1.16;
          if (abs(uTreeType - 1.0) < 0.25) {
            // White-bark birch: rich olive-forest leaves (prevent bright atlas from reading pastel)
            cLow = vec3(0.042, 0.128, 0.020);
            cTop = vec3(0.130, 0.238, 0.030);
            blendW = 0.88;
            lumScale = 0.90;
            lumBias = 0.62;
            lumMax = 1.04;
          } else if (abs(uTreeType - 2.0) < 0.25) {
            // Pine: deep blue-spruce woodland green
            cLow = vec3(0.026, 0.128, 0.062);
            cTop = vec3(0.092, 0.245, 0.110);
            blendW = 0.28;
          } else if (abs(uTreeType - 3.0) < 0.25) {
            // Autumn: rich burnished auburn to warm golden-amber matching HQ timber & terracotta
            cLow = vec3(0.185, 0.052, 0.014);
            cTop = vec3(0.435, 0.175, 0.028);
            blendW = 0.84;
          } else if (abs(uTreeType - 4.0) < 0.25) {
            // Palm: natural coastal olive-green
            cLow = vec3(0.058, 0.185, 0.034);
            cTop = vec3(0.175, 0.325, 0.054);
            blendW = 0.28;
          }

          vec3 baseRgb = diffuseColor.rgb;
          if (abs(uTreeType - 1.0) < 0.25) {
            // Gently tone birch trunk so white bark reads sunlit cream-grey instead of blown-out white
            baseRgb *= mix(0.78, 1.0, foliageMask);
          }
          vec3 targetCartoonGrad = mix(cLow, cTop, _treeCrownSun);
          float texLum = clamp(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)) * lumScale + lumBias, 0.62, lumMax);
          diffuseColor.rgb = mix(baseRgb, targetCartoonGrad * texLum, blendW * foliageMask);
        }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // Subtle natural sky-bounce fill keeping foliage rich and grounded
        totalEmissiveRadiance += diffuseColor.rgb * _treeFoliageMask * (0.024 + _treeCrownSun * 0.020);`
      );
  };
  wm.customProgramCacheKey = () => `flagstead-tree-cartoon-v7-${typeId}-${Math.round(minY * 10)}-${Math.round(span * 10)}`;
  let cmap = windMatPatched.get(mat);
  if (!cmap) { cmap = new Map(); windMatPatched.set(mat, cmap); }
  cmap.set(key, wm);
  return wm;
}

// GPU-instanced gentle wind sway for grass tufts & wildflowers (base pinned strictly to ground!)
function patchTuftMaterialWind(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeWindTime = treeWindUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTreeWindTime;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float gPhase = instanceMatrix[3].x * 0.87 + instanceMatrix[3].z * 0.63;
        #else
          float gPhase = modelMatrix[3].x * 0.87 + modelMatrix[3].z * 0.63;
        #endif
        float gMask = smoothstep(0.02, 0.28, position.y);
        float gSway = sin(uTreeWindTime * 2.15 + gPhase) * 0.055
                    + sin(uTreeWindTime * 3.40 + gPhase * 1.6) * 0.018;
        transformed.x += gSway * gMask;
        transformed.z += gSway * 0.45 * gMask;`
      );
  };
  mat.customProgramCacheKey = () => 'flagstead-tuft-wind-v1';
  return mat;
}

export async function preloadTreeGlbs() {
  await Promise.allSettled([
    ...Object.entries(TREE_MODEL_SPECS).map(([k, spec]) => tryLoadGlb(k, spec.height, spec)),
    ...Object.entries(GRANITE_MODEL_SPECS).map(([k, spec]) => tryLoadGlb(k, spec.height, spec)),
  ]);
}

export function hasAnyTreeGlb() {
  return Object.keys(TREE_MODEL_SPECS).some((k) => !!glbCache.get(k));
}

export async function preloadBuildingGlbs(keys = Object.keys(BUILDING_MODEL_SPECS)) {
  await preloadBuildingSprites();
  const chunkSize = 4;
  for (let i = 0; i < keys.length; i += chunkSize) {
    const chunk = keys.slice(i, i + chunkSize);
    await Promise.allSettled(chunk.map((k) => {
      const spec = BUILDING_MODEL_SPECS[k] || { height: 2.4 };
      return tryLoadGlb(k, spec.height, spec);
    }));
  }
}

// Unified full asset preloader for the welcome/loading screen (zero placeholder flash!)
export async function preloadAllAssets3D(onProgress = () => {}, preloadTerrainFn = null) {
  const buildingKeys = Object.keys(BUILDING_MODEL_SPECS);
  const spriteKeys = Object.keys(BUILDING_SPRITE_SPECS);
  const treeKeys = Object.keys(TREE_MODEL_SPECS);
  const graniteKeys = Object.keys(GRANITE_MODEL_SPECS);
  const animalKeys = Object.keys(ANIMAL_MODEL_SPECS);
  const total = (preloadTerrainFn ? 1 : 0) + spriteKeys.length + buildingKeys.length + treeKeys.length + graniteKeys.length + 2 + animalKeys.length;
  let done = 0;
  const tick = (label) => {
    done++;
    onProgress(done, total, label);
  };

  if (preloadTerrainFn) {
    onProgress(done, total, 'Loading terrain textures...');
    await preloadTerrainFn();
    tick('Terrain textures ready');
  }

  // 2.5D PNG building sprites + calibrated invisible 3D shadow-caster proxies
  await Promise.allSettled(spriteKeys.map(async (k) => {
    const spec = BUILDING_SPRITE_SPECS[k];
    await Promise.allSettled([
      tryLoadBuildingSprite(k),
      spec?.shadowGlb ? tryLoadShadowGlb(spec.shadowGlb) : Promise.resolve(),
    ]);
    tick('Loading building sprites...');
  }));

  // Buildings in small parallel batches
  for (let i = 0; i < buildingKeys.length; i += 5) {
    const chunk = buildingKeys.slice(i, i + 5);
    await Promise.allSettled(chunk.map(async (k) => {
      const spec = BUILDING_MODEL_SPECS[k] || { height: 2.4 };
      await tryLoadGlb(k, spec.height, spec);
      tick(`Loading buildings... (${Math.min(done, total)}/${total})`);
    }));
  }

  // Trees & cartoon 3D rock/mountain formations
  await Promise.allSettled(treeKeys.map(async (k) => {
    const spec = TREE_MODEL_SPECS[k];
    await tryLoadGlb(k, spec.height, spec);
    tick('Loading woodland trees...');
  }));
  await Promise.allSettled(graniteKeys.map(async (k) => {
    const spec = GRANITE_MODEL_SPECS[k];
    await tryLoadGlb(k, spec.height, spec);
    tick('Loading stone mountains...');
  }));

  // Rigged villagers (men & women!)
  await Promise.allSettled([
    tryLoadSkinnedGlb('villager', 0.82).then(() => tick('Loading villagers...')),
    tryLoadSkinnedGlb('villager_female', 0.82).then(() => tick('Loading villagers...')),
  ]);

  // Animated wildlife & livestock in parallel batches
  for (let i = 0; i < animalKeys.length; i += 5) {
    const chunk = animalKeys.slice(i, i + 5);
    await Promise.allSettled(chunk.map(async (kind) => {
      if (!animalGlbCache.has(kind)) {
        const spec = ANIMAL_MODEL_SPECS[kind];
        const url = `${MODELS_BASE_URL}animals/${kind}.glb?v=${ASSET_VERSION}`;
        try {
          const res = await fetch(url, { method: 'HEAD' });
          if (!res.ok) animalGlbCache.set(kind, null);
          else {
            const gltf = await gltfLoader.loadAsync(url);
            const root = gltf.scene;
            const box = new THREE.Box3().setFromObject(root);
            const size = new THREE.Vector3();
            box.getSize(size);
            const dim = spec.scaleByMax ? Math.max(size.x, size.y, size.z) : size.y;
            const scale = dim > 0.001 ? spec.height / dim : 1;
            const yOff = -box.min.y * scale;
            animalGlbCache.set(kind, { root, clips: gltf.animations || [], scale, yOff, stride: spec.stride });
          }
        } catch {
          animalGlbCache.set(kind, null);
        }
      }
      tick('Loading wildlife...');
    }));
  }
}

// Load a rigged/animated Blender .glb (with NLA animation clips) for SkeletonUtils instancing!
export async function tryLoadSkinnedGlb(key, targetHeight = 0.98) {
  if (skinnedGlbCache.has(key)) return skinnedGlbCache.get(key);
  const url = `${MODELS_BASE_URL}${key}.glb?v=${ASSET_VERSION}`;
  try {
    const res = await fetch(url, { method: 'HEAD' });
    if (!res.ok) {
      skinnedGlbCache.set(key, null);
      return null;
    }
    const gltf = await gltfLoader.loadAsync(url);
    const root = gltf.scene;
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    box.getSize(size);
    const scale = size.y > 0.001 ? targetHeight / size.y : 1;
    const yOff = -box.min.y * scale;
    const entry = { root, clips: gltf.animations || [], scale, yOff };
    skinnedGlbCache.set(key, entry);
    return entry;
  } catch {
    skinnedGlbCache.set(key, null);
    return null;
  }
}

export function hasLoadedSkinnedGlb(key) {
  return !!skinnedGlbCache.get(key);
}

// All 14 Blender-authored rigged & animated animals (proportioned slightly smaller to match villagers!)
export const ANIMAL_MODEL_SPECS = {
  deer:      { height: 0.98, stride: 0.90 },
  donkey:    { height: 0.80, stride: 0.88 },
  boar:      { height: 0.54, stride: 0.64 },
  sheep:     { height: 0.62, stride: 0.62 },
  fox:       { height: 0.45, stride: 0.65 },
  pig:       { height: 0.48, stride: 0.58 },
  swan:      { height: 0.60, stride: 0.72 },
  duck:      { height: 0.36, stride: 0.54 },
  rabbit:    { height: 0.32, stride: 0.58 },
  frog:      { height: 0.11, stride: 0.24, scaleByMax: true },
  eagle:     { height: 0.66, stride: 1.00, scaleByMax: true },
  seagull:   { height: 0.40, stride: 1.00, scaleByMax: true },
  bird:      { height: 0.25, stride: 1.00, scaleByMax: true },
  butterfly: { height: 0.14, stride: 1.00, scaleByMax: true },
};

export async function preloadAnimalGlbs() {
  const entries = Object.entries(ANIMAL_MODEL_SPECS);
  const chunkSize = 5;
  for (let i = 0; i < entries.length; i += chunkSize) {
    const chunk = entries.slice(i, i + chunkSize);
    await Promise.allSettled(chunk.map(async ([kind, spec]) => {
      if (animalGlbCache.has(kind)) return animalGlbCache.get(kind);
      const url = `${MODELS_BASE_URL}animals/${kind}.glb?v=${ASSET_VERSION}`;
      try {
        const res = await fetch(url, { method: 'HEAD' });
        if (!res.ok) {
          animalGlbCache.set(kind, null);
          return null;
        }
        const gltf = await gltfLoader.loadAsync(url);
        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        box.getSize(size);
        const dim = spec.scaleByMax ? Math.max(size.x, size.y, size.z) : size.y;
        const scale = dim > 0.001 ? spec.height / dim : 1;
        const yOff = -box.min.y * scale;
        const rec = { root, clips: gltf.animations || [], scale, yOff, stride: spec.stride };
        animalGlbCache.set(kind, rec);
        return rec;
      } catch {
        animalGlbCache.set(kind, null);
        return null;
      }
    }));
  }
}

export function hasLoadedAnimalGlb(kind) {
  return !!animalGlbCache.get(kind);
}

const BUTTERFLY_PALETTES = ['#f7ad28', '#52b8f5', '#f26a7a'];

// Cached procedural fur, curly wool & feather bump/detail textures so animals read rich up close!
const animalCoatCache = new Map();
function getAnimalCoatTexture(style) {
  if (animalCoatCache.has(style)) return animalCoatCache.get(style);
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = style === 'wool' ? '#e8e4dc' : '#dedbd5';
  ctx.fillRect(0, 0, s, s);
  let seed = style === 'wool' ? 401 : style === 'feather' ? 809 : 211;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  if (style === 'wool') {
    for (let i = 0; i < 260; i++) {
      const x = rnd() * s, y = rnd() * s, r = 3 + rnd() * 5;
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.45)' : 'rgba(175,168,155,0.35)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  } else if (style === 'feather') {
    for (let i = 0; i < 320; i++) {
      const x = rnd() * s, y = rnd() * s;
      ctx.strokeStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.35)' : 'rgba(140,138,132,0.30)';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 4, y + 6 + rnd() * 8); ctx.stroke();
    }
  } else {
    // Soft directional fur strokes
    for (let i = 0; i < 650; i++) {
      const x = rnd() * s, y = rnd() * s;
      ctx.strokeStyle = rnd() < 0.5 ? 'rgba(255,250,242,0.28)' : 'rgba(115,96,78,0.26)';
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 2.5, y + 4 + rnd() * 7); ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  animalCoatCache.set(style, tex);
  return tex;
}
const animalMatCache = new Map();
function getTexturedAnimalMaterial(baseMat, style) {
  const key = `${baseMat.uuid}:${style}`;
  if (animalMatCache.has(key)) return animalMatCache.get(key);
  const m = baseMat.clone();
  const tex = getAnimalCoatTexture(style);
  if (!m.map) m.map = tex;
  m.bumpMap = tex;
  m.bumpScale = style === 'wool' ? 0.045 : 0.025;
  m.roughness = Math.max(m.roughness ?? 0.82, style === 'wool' ? 0.94 : 0.86);
  animalMatCache.set(key, m);
  return m;
}

export function createAnimalMesh3D(animal) {
  const rec = animalGlbCache.get(animal.kind);
  if (!rec) return null;
  const wrap = new THREE.Group();
  const cloned = SkeletonUtils.clone(rec.root);
  cloned.scale.setScalar(rec.scale);
  cloned.position.y = rec.yOff;
  wrap.add(cloned);

  const coatStyle = animal.kind === 'sheep' ? 'wool'
    : (animal.kind === 'duck' || animal.kind === 'swan' || animal.kind === 'bird' || animal.kind === 'seagull' || animal.kind === 'eagle') ? 'feather'
      : (animal.kind === 'frog' || animal.kind === 'butterfly') ? null : 'fur';

  cloned.traverse((obj) => {
    if (obj.name === 'Acc_Antlers') {
      obj.visible = !!animal.isStag;
    }
    if (obj.isMesh) {
      obj.castShadow = animal.kind !== 'butterfly';
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      let changed = false;
      const next = mats.map((m) => {
        if (!m) return m;
        if (animal.kind === 'butterfly' && m.name === 'MAT_Wing') {
          changed = true;
          const col = BUTTERFLY_PALETTES[(animal.colorVariant || 0) % BUTTERFLY_PALETTES.length];
          return getTintedTunicMaterial(m, col);
        }
        if (coatStyle && !/Eye|Beak|Hoof|Horn|Antler/i.test(m.name || '')) {
          changed = true;
          return getTexturedAnimalMaterial(m, coatStyle);
        }
        return m;
      });
      if (changed) obj.material = Array.isArray(obj.material) ? next : next[0];
    }
  });

  const mixer = new THREE.AnimationMixer(cloned);
  const actions = {};
  for (const clip of rec.clips) actions[clip.name] = mixer.clipAction(clip);

  let currentAnim = null;
  function setAnim(name, timeScale = 1.0) {
    const next = actions[name] || actions.Idle || actions.Walk || actions.Swim || actions.Fly || actions.Hop;
    if (!next) return;
    next.paused = false;
    next.timeScale = timeScale;
    if (currentAnim === next) return;
    if (currentAnim) currentAnim.fadeOut(0.18);
    next.reset().fadeIn(0.18).play();
    currentAnim = next;
  }
  function setClipPhase(name, phase01) {
    const act = actions[name];
    if (!act) return;
    if (currentAnim !== act) {
      if (currentAnim) currentAnim.fadeOut(0.08);
      act.reset().play();
      currentAnim = act;
    }
    act.paused = true;
    const dur = act.getClip().duration || 1.0;
    act.time = ((phase01 % 1) + 1) % 1 * dur;
  }

  const defClip = (animal.kind === 'bird' || animal.kind === 'seagull' || animal.kind === 'eagle' || animal.kind === 'butterfly')
    ? 'Fly'
    : (animal.kind === 'duck' || animal.kind === 'swan') ? 'Swim' : 'Idle';
  setAnim(defClip, 1.0);
  if (currentAnim) currentAnim.time = ((animal.id || 1) * 0.37) % Math.max(0.2, currentAnim.getClip().duration);
  mixer.update(0.016);

  wrap.userData = {
    kind: animal.kind,
    mixer,
    actions,
    setAnim,
    setClipPhase,
    stride: rec.stride,
    prevX: null,
    prevZ: null,
    smoothYaw: null,
    smoothSpeed: 0,
  };
  return wrap;
}

function getTintedTunicMaterial(baseMat, hexColor) {
  const key = `${baseMat.uuid}:${hexColor}`;
  if (tunicMatCache.has(key)) return tunicMatCache.get(key);
  const m = baseMat.clone();
  m.color.set(hexColor);
  tunicMatCache.set(key, m);
  return m;
}

function addYardBase(group, rx = 1.55, rz = 1.35) {
  const geo = new THREE.CylinderGeometry(rx, rx * 1.12, 0.06, 12);
  geo.scale(1, 1, rz / rx);
  const m = new THREE.Mesh(geo, MATS.yard);
  m.position.y = 0.02;
  m.receiveShadow = true;
  group.add(m);
}

function addGableRoof(w, h, d, mat = MATS.roof) {
  const shape = new THREE.Shape();
  shape.moveTo(-w * 0.56, 0);
  shape.lineTo(w * 0.56, 0);
  shape.lineTo(0, h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: d * 1.08, bevelEnabled: false });
  geo.translate(0, 0, -d * 0.54);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function addTurret(radius = 0.42, height = 1.65, roofH = 0.85, roofMat = MATS.roof) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.08, height, 10), MATS.stone);
  body.position.y = height * 0.5;
  g.add(body);
  const trim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.1, radius * 1.1, 0.14, 10), MATS.tealWood);
  trim.position.y = height * 0.88;
  g.add(trim);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(radius * 1.24, roofH, 10), roofMat);
  cap.position.y = height + roofH * 0.5 - 0.04;
  g.add(cap);
  return g;
}

function createHeadquartersMesh() {
  const g = new THREE.Group();
  addYardBase(g, 2.35, 2.15);

  // Outer stone curtain wall ring
  const wallH = 0.95;
  const wallMat = MATS.stone;
  const walls = [
    [3.2, wallH, 0.32, 0, wallH * 0.5, -1.45],
    [3.2, wallH, 0.32, 0, wallH * 0.5, 1.45],
    [0.32, wallH, 3.0, -1.55, wallH * 0.5, 0],
    [0.32, wallH, 3.0, 1.55, wallH * 0.5, 0],
  ];
  for (const [w, h, d, x, y, z] of walls) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
    m.position.set(x, y, z);
    g.add(m);
  }
  // Crenellations along front/back walls
  for (let i = -3; i <= 3; i++) {
    const merlon = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.20, 0.34), MATS.plaster);
    merlon.position.set(i * 0.42, wallH + 0.10, 1.45);
    g.add(merlon);
  }

  // Front oak gate arch
  const gateBox = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.18, 0.52), MATS.stone);
  gateBox.position.set(0.35, 0.59, 1.55);
  g.add(gateBox);
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.10), MATS.timber);
  door.position.set(0.35, 0.36, 1.80);
  g.add(door);

  // 4 corner terracotta-roofed turrets
  const turretCorners = [
    [-1.55, -1.45, 0.40, 1.55, 0.78],
    [1.55, -1.45, 0.40, 1.55, 0.78],
    [-1.55, 1.45, 0.44, 1.65, 0.85],
    [1.55, 1.45, 0.40, 1.50, 0.78],
  ];
  for (const [x, z, r, h, rh] of turretCorners) {
    const t = addTurret(r, h, rh, MATS.roof);
    t.position.set(x, 0, z);
    g.add(t);
  }

  // Central half-timbered grand keep hall
  const hallBase = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.95, 1.55), MATS.stone);
  hallBase.position.set(0, 0.48, -0.05);
  g.add(hallBase);
  const hallUpper = new THREE.Mesh(new THREE.BoxGeometry(1.98, 1.15, 1.66), MATS.plaster);
  hallUpper.position.set(0, 1.50, -0.05);
  g.add(hallUpper);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.12, 1.72), MATS.tealWood);
  beam.position.set(0, 1.02, -0.05);
  g.add(beam);
  const beam2 = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.12, 1.72), MATS.tealWood);
  beam2.position.set(0, 2.02, -0.05);
  g.add(beam2);

  // Glowing golden keep windows
  for (const wx of [-0.52, 0.52]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.36, 0.08), MATS.glowWin);
    win.position.set(wx, 1.52, 0.78);
    g.add(win);
  }

  const hallRoof = addGableRoof(2.05, 1.05, 1.72, MATS.roof);
  hallRoof.position.set(0, 2.05, -0.05);
  g.add(hallRoof);

  // Tall central lookout spire + chimney
  const spire = addTurret(0.42, 3.15, 1.15, MATS.roofDark);
  spire.position.set(-0.22, 0, -0.52);
  g.add(spire);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.85, 6), MATS.timber);
  pole.position.set(-0.22, 4.60, -0.52);
  g.add(pole);

  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.95, 0.32), MATS.stone);
  chimney.position.set(0.68, 2.75, -0.35);
  g.add(chimney);

  return enableShadows(g);
}

function createHouseCottage(w = 1.28, h = 0.88, d = 1.15, wallMat = MATS.plaster, roofMat = MATS.roof, trimMat = MATS.tealWood) {
  const g = new THREE.Group();
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(w * 1.05, 0.34, d * 1.05), MATS.stone);
  plinth.position.y = 0.17;
  g.add(plinth);
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
  body.position.y = 0.34 + h * 0.5;
  g.add(body);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.09, d + 0.06), trimMat);
  trim.position.y = 0.34 + h;
  g.add(trim);
  const roof = addGableRoof(w, h * 0.82, d, roofMat);
  roof.position.y = 0.34 + h;
  g.add(roof);
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.46, 0.08), MATS.timber);
  door.position.set(0.18, 0.23, d * 0.5 + 0.02);
  g.add(door);
  const win = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.07), MATS.glowWin);
  win.position.set(-0.28, 0.66, d * 0.5 + 0.02);
  g.add(win);
  return g;
}

function attachBuildingProps(group, type) {
  if (type === 'sawmill') {
    if (hasLoadedGlb('sawmill')) {
      // Fresh log laid cleanly onto the real front-left sawbench (-0.78, 0.56, 1.72) while sawing!
      const sawLog = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.095, 0.86, 7), MATS.trunk);
      sawLog.rotation.set(0, 0.54, Math.PI / 2);
      sawLog.position.set(-0.78, 0.58, 1.72);
      sawLog.castShadow = true;
      group.add(sawLog);
      group.userData.sawhorseLog = sawLog;
      return;
    }
    // Fallback procedural sawhorse on left side
    const horse = new THREE.Group();
    horse.position.set(-0.78, 0.02, 1.72);
    horse.rotation.y = 0.54;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.07, 0.09), MATS.timber);
    beam.position.y = 0.44;
    horse.add(beam);
    const legGeo = new THREE.BoxGeometry(0.06, 0.52, 0.06);
    for (const lx of [-0.24, 0.24]) {
      for (const ang of [-0.36, 0.36]) {
        const leg = new THREE.Mesh(legGeo, MATS.timber);
        leg.position.set(lx, 0.24, ang * 0.22);
        leg.rotation.x = ang;
        horse.add(leg);
      }
    }
    const sawLog = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.095, 0.92, 7), MATS.trunk);
    sawLog.rotation.z = Math.PI / 2;
    sawLog.position.set(0, 0.54, 0);
    sawLog.castShadow = true;
    horse.add(sawLog);
    group.add(horse);
    group.userData.sawhorseLog = sawLog;
  } else if (type.endsWith('_mine')) {
    // Entrance fire brazier (flickers while operating!) + twin rails & rolling ore minecart toward SE flag
    const railDir = new THREE.Group();
    railDir.rotation.y = SE_FACING;
    group.add(railDir);

    // Wooden sleepers + twin iron rails
    const tieGeo = new THREE.BoxGeometry(0.56, 0.04, 0.07);
    for (let k = 0; k < 6; k++) {
      const tie = new THREE.Mesh(tieGeo, MATS.timber);
      tie.position.set(0, 0.04, 0.42 + k * 0.28);
      railDir.add(tie);
    }
    const railGeo = new THREE.BoxGeometry(0.045, 0.055, 1.72);
    for (const rx of [-0.18, 0.18]) {
      const rail = new THREE.Mesh(railGeo, MATS.iron);
      rail.position.set(rx, 0.075, 1.12);
      railDir.add(rail);
    }

    // Operating fire brazier beside mine portal
    const fireGrp = new THREE.Group();
    fireGrp.position.set(-0.56, 0.02, 0.86);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.11, 0.22, 8), MATS.iron);
    bowl.position.y = 0.20;
    const legB = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.10, 0.16, 6), MATS.iron);
    legB.position.y = 0.08;
    const ember = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.13, 0),
      new THREE.MeshStandardMaterial({ color: '#ff521a', emissive: '#ff4400', emissiveIntensity: 1.6, roughness: 0.4 })
    );
    ember.position.y = 0.30;
    ember.scale.set(1.0, 0.55, 1.0);
    const flameGroup = new THREE.Group();
    flameGroup.position.y = 0.34;
    const fOuter = new THREE.Mesh(
      new THREE.ConeGeometry(0.13, 0.34, 7),
      new THREE.MeshBasicMaterial({ color: '#ff7a18', transparent: true, opacity: 0.90 })
    );
    fOuter.position.y = 0.15;
    const fInner = new THREE.Mesh(
      new THREE.ConeGeometry(0.075, 0.22, 6),
      new THREE.MeshBasicMaterial({ color: '#ffe566', transparent: true, opacity: 0.95 })
    );
    fInner.position.y = 0.11;
    flameGroup.add(fOuter, fInner);
    fireGrp.add(bowl, legB, ember, flameGroup);
    fireGrp.visible = false;
    railDir.add(fireGrp);

    // Miniature wheeled ore minecart
    const cart = new THREE.Group();
    cart.position.set(0, 0.09, 0.42);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.52), MATS.iron);
    body.position.y = 0.20;
    body.castShadow = true;
    const wGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.045, 8);
    wGeo.rotateZ(Math.PI / 2);
    for (const [wx, wz] of [[-0.20, -0.15], [0.20, -0.15], [-0.20, 0.15], [0.20, 0.15]]) {
      const wh = new THREE.Mesh(wGeo, MATS.stoneDark);
      wh.position.set(wx, 0.075, wz);
      cart.add(wh);
    }
    const oreCol = type === 'gold_mine' ? '#f0be2e'
      : type === 'iron_mine' ? '#b8623e'
        : type === 'coal_mine' ? '#24282d'
          : '#9ca4ac';
    const oreHeap = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.19, 0),
      new THREE.MeshStandardMaterial({ color: oreCol, roughness: type === 'gold_mine' ? 0.35 : 0.80, metalness: type === 'gold_mine' ? 0.65 : 0.12 })
    );
    oreHeap.position.set(0, 0.33, 0);
    oreHeap.scale.set(0.95, 0.62, 1.15);
    cart.add(body, oreHeap);
    cart.visible = false;
    railDir.add(cart);

    group.userData.mineFire = fireGrp;
    group.userData.mineFlames = flameGroup;
    group.userData.mineCart = cart;
    group.userData.mineCartOre = oreHeap;
  }
}

export function createBuildingMesh3D(type, state = 'active', progress = 1, faction = 0) {
  if (state === 'active' && hasLoadedBuildingSprite(type)) {
    return createBuildingSpriteMesh3D(type, faction);
  }
  const glb = state === 'active' ? getLoadedGlbClone(type) : null;
  if (glb) {
    const sails = glb.getObjectByName('MillSails');
    if (sails) {
      glb.userData.sails = sails;
      glb.userData.sailsAxis = 'x';
    }
    const crank = glb.getObjectByName('WellCrank');
    const bucket = glb.getObjectByName('WellBucket');
    if (crank) glb.userData.wellCrank = crank;
    if (bucket) {
      glb.userData.wellBucket = bucket;
      glb.userData.wellBucketBaseY = bucket.position.y;
    }
    attachBuildingProps(glb, type);
    return glb;
  }

  // 3-stage 3D timber construction scaffolding
  if (state === 'constructing') {
    const g = new THREE.Group();
    addYardBase(g, 1.3, 1.15);
    const st = Math.max(0, Math.min(1, progress));
    // Foundation stone blocks
    const found = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.22 + st * 0.35, 1.4), MATS.stone);
    found.position.y = (0.22 + st * 0.35) * 0.5;
    g.add(found);
    if (st >= 0.22) {
      // Corner timber beams
      for (const [px, pz] of [[-0.72, -0.62], [0.72, -0.62], [-0.72, 0.62], [0.72, 0.62]]) {
        const postH = 0.65 + st * 0.9;
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, postH, 0.12), MATS.timberLight);
        post.position.set(px, 0.2 + postH * 0.5, pz);
        g.add(post);
      }
    }
    if (st >= 0.55) {
      const rafters = addGableRoof(1.6, 0.72, 1.35, MATS.timberLight);
      rafters.position.y = 1.15;
      g.add(rafters);
    }
    return enableShadows(g);
  }

  if (type === 'headquarters') return createHeadquartersMesh();

  const g = new THREE.Group();
  let sailsRef = null;

  if (type === 'mill') {
    addYardBase(g, 1.4, 1.3);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.86, 1.1, 8), MATS.stone);
    base.position.y = 0.55;
    g.add(base);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.68, 1.2, 8), MATS.plaster);
    body.position.y = 1.7;
    g.add(body);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.76, 0.95, 8), MATS.roof);
    cap.position.y = 2.75;
    g.add(cap);
    // Rotating 3D windmill sails!
    const sails = new THREE.Group();
    sails.position.set(0, 2.02, 0.74);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.26, 8), MATS.timber);
    hub.rotation.x = Math.PI / 2;
    sails.add(hub);
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Group();
      arm.rotation.z = (i * Math.PI) / 2;
      const spar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.45, 0.06), MATS.timber);
      spar.position.y = 0.72;
      arm.add(spar);
      const canvas = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.12, 0.03), MATS.sail);
      canvas.position.set(0.18, 0.84, 0.02);
      arm.add(canvas);
      sails.add(arm);
    }
    g.add(sails);
    sailsRef = sails;
  } else if (type === 'watchtower' || type === 'barracks' || type === 'fortress') {
    const isFort = type === 'fortress';
    const isTower = type === 'watchtower';
    addYardBase(g, isFort ? 1.85 : 1.25, isFort ? 1.65 : 1.15);
    const t = addTurret(isFort ? 0.56 : isTower ? 0.50 : 0.44, isFort ? 2.1 : isTower ? 2.2 : 1.35, 0.88, MATS.roofSlate);
    if (isFort) {
      const keep = createHouseCottage(1.65, 1.0, 1.4, MATS.stone, MATS.roof, MATS.tealWood);
      g.add(keep);
      for (const [cx, cz] of [[-0.95, -0.8], [0.95, -0.8], [-0.95, 0.8], [0.95, 0.8]]) {
        const ct = addTurret(0.32, 1.55, 0.65, MATS.roof);
        ct.position.set(cx, 0, cz);
        g.add(ct);
      }
    } else if (isTower) {
      g.add(t);
    } else {
      g.add(createHouseCottage(1.25, 0.85, 1.0, MATS.stone, MATS.roofSlate, MATS.tealWood));
      t.position.set(-0.62, 0, -0.25);
      g.add(t);
    }
  } else if (type === 'well') {
    addYardBase(g, 0.9, 0.85);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.52, 0.55, 10), MATS.stone);
    rim.position.y = 0.27;
    g.add(rim);
    const water = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.08, 10), MATS.water);
    water.position.y = 0.48;
    g.add(water);
    for (const px of [-0.42, 0.42]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.95, 0.09), MATS.timber);
      p.position.set(px, 0.88, 0);
      g.add(p);
    }
    const r = addGableRoof(1.05, 0.52, 0.92, MATS.roof);
    r.position.y = 1.28;
    g.add(r);
  } else if (type === 'woodcutter' || type === 'forester' || type === 'sawmill') {
    const isSaw = type === 'sawmill';
    addYardBase(g, isSaw ? 1.55 : 1.15, isSaw ? 1.3 : 1.05);
    g.add(createHouseCottage(isSaw ? 1.7 : 1.15, 0.82, isSaw ? 1.2 : 1.0, MATS.timberLight, MATS.roof, MATS.tealWood));
    // Stacked logs beside cottage!
    for (let k = 0; k < 3; k++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.72, 7), MATS.trunk);
      log.rotation.z = Math.PI / 2;
      log.position.set(isSaw ? 0.98 : 0.72, 0.11 + (k === 2 ? 0.17 : 0), k === 2 ? 0.12 : k * 0.22);
      g.add(log);
    }
  } else if (type === 'quarry') {
    addYardBase(g, 1.35, 1.15);
    g.add(createHouseCottage(1.22, 0.82, 1.05, MATS.stone, MATS.roofSlate, MATS.timber));
    const block = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32, 0), MATS.granite);
    block.position.set(0.84, 0.24, 0.2);
    g.add(block);
  } else if (type === 'fishery') {
    addYardBase(g, 1.15, 1.0);
    g.add(createHouseCottage(1.12, 0.78, 0.95, MATS.plaster, MATS.roof, MATS.tealWood));
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.14, 0.34, 8), MATS.timber);
    barrel.position.set(-0.72, 0.17, 0.35);
    g.add(barrel);
  } else if (type.endsWith('_mine')) {
    const oreCol = type === 'gold_mine' ? MATS.gold : type === 'iron_mine' ? MATS.roofDark : MATS.stoneDark;
    const arch = new THREE.Mesh(new THREE.DodecahedronGeometry(0.95, 0), MATS.graniteDark);
    arch.scale.set(1.25, 0.9, 1.0);
    arch.position.y = 0.45;
    g.add(arch);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.78, 0.35), MATS.timber);
    frame.position.set(0, 0.39, 0.65);
    g.add(frame);
    const hole = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.60, 0.22), new THREE.MeshBasicMaterial({ color: '#141210' }));
    hole.position.set(0, 0.30, 0.76);
    g.add(hole);
    const sign = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), oreCol);
    sign.position.set(0, 1.02, 0.68);
    g.add(sign);
  } else if (type === 'storehouse') {
    addYardBase(g, 1.6, 1.4);
    g.add(createHouseCottage(1.75, 1.15, 1.45, MATS.plaster, MATS.roof, MATS.tealWood));
  } else {
    // Default charming Flagstead half-timbered cottage (house, farm, bakery, smelter, armory, mint, school...)
    const isLarge = type === 'farm' || type === 'school' || type === 'smelter' || type === 'armory' || type === 'mint';
    addYardBase(g, isLarge ? 1.5 : 1.15, isLarge ? 1.3 : 1.05);
    g.add(createHouseCottage(isLarge ? 1.58 : 1.18, isLarge ? 1.02 : 0.84, isLarge ? 1.32 : 1.0, MATS.plaster, MATS.roof, MATS.tealWood));
  }

  enableShadows(g);
  if (sailsRef) g.userData.sails = sailsRef;
  if (state === 'active') attachBuildingProps(g, type);
  return g;
}

// Build GPU-instanced stylized 3D diorama forest, bushes, ground micro-details & granite quarry formations
export function buildNatureInstanced(map) {
  const group = new THREE.Group();
  const buckets = {
    pine: [],
    oak: [],
    birch: [],
    autumn: [],
    palm: [],
    bush: [],
    bushAut: [],
    bushFlower: [],
    bushHeather: [],
    berries: [],
    granite: [],
    stump: [],
    wheat: [],
    flowers: [],
    flowersBlue: [],
    flowersWarm: [],
    clover: [],
    tallGrass: [],
    ferns: [],
    mushrooms: [],
    pebbles: [],
    logs: [],
    reeds: [],
    tufts: [],
    signs: [],
  };

  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const i = map.idx(x, y);
      const obj = map.objectType[i];
      const terr = map.terrain[i];
      const signM = map.signMineral ? map.signMineral[i] : 0;
      const h = hashInt(i);

      // Living multi-height grass (clover -> tufts -> tall waving grass!), wildflower glades, pebbles, mushrooms & micro-shrubs!
      if (obj === OBJECT_TYPE.NONE && !signM && (terr === TERRAIN.GRASS || terr === TERRAIN.MEADOW || terr === TERRAIN.HIGHLAND)) {
        const roll = h % 100;
        const elevY = (map.elevation[i] || 0) * ELEV_Y;
        if (elevY > WATER_LEVEL + 0.14) {
          const patchA = Math.sin(x * 0.38 + y * 0.27);
          const patchB = Math.cos(x * 0.29 - y * 0.41);
          const jx = (((h & 255) / 255) * 2 - 1) * 0.72;
          const jz = ((((h >>> 16) & 255) / 255) * 2 - 1) * 0.62;
          const rot = ((h >>> 4) / 268435455) * Math.PI * 2;
          if (roll < 20) {
            buckets.tufts.push({ x, y, i, jx, jz, rot, scaleVar: 0.62 + ((h >>> 8) & 127) / 260, h });
            if ((h % 1000) < 350) {
              const h2 = hashInt(i + 7919);
              const ox = jx + (((h2 & 255) / 255) * 2 - 1) * 0.38;
              const oz = jz + ((((h2 >>> 8) & 255) / 255) * 2 - 1) * 0.34;
              buckets.tufts.push({ x, y, i, jx: ox, jz: oz, rot: rot + 1.1, scaleVar: 0.48 + ((h2 >>> 16) & 127) / 300, h: h2 });
            }
            continue;
          } else if (roll < 35 && (patchB < -0.08 || elevY > 2.3 || (h % 3 === 0))) {
            buckets.tallGrass.push({ x, y, i, jx, jz, rot, scaleVar: 0.76 + ((h >>> 8) & 127) / 250, h });
            if ((h % 1000) < 400) {
              const h2 = hashInt(i + 4447);
              buckets.tufts.push({ x, y, i, jx: jx + 0.24, jz: jz - 0.18, rot: rot + 0.7, scaleVar: 0.62, h: h2 });
            }
            continue;
          } else if (roll < 51) {
            buckets.clover.push({ x, y, i, jx, jz, rot, scaleVar: 0.68 + ((h >>> 8) & 127) / 280, h });
            continue;
          } else if (roll < 64 && (patchA > 0.10 || patchB > 0.15 || terr === TERRAIN.MEADOW)) {
            const fItem = { x, y, i, jx, jz, rot, scaleVar: 0.68 + ((h >>> 8) & 127) / 320, h };
            if (patchA > 0.35) buckets.flowersBlue.push(fItem);
            else if (patchB > 0.30) buckets.flowersWarm.push(fItem);
            else buckets.flowers.push(fItem);
            continue;
          } else if (roll < 68 && (h % 1000) < 880) {
            // Non-blocking decorative micro-shrubs scattered organically on open hills & meadows!
            const mbItem = { x, y, i, jx: jx * 0.65, jz: jz * 0.65, rot, scaleVar: 0.56 + ((h >>> 8) & 63) / 260, h };
            const kindR = (h >>> 12) % 4;
            if (elevY > 2.35 || kindR === 3) buckets.bushHeather.push(mbItem);
            else if (kindR === 1) buckets.bushFlower.push(mbItem);
            else if (kindR === 2) buckets.bushAut.push(mbItem);
            else buckets.bush.push(mbItem);
            continue;
          } else if (roll < 70) {
            buckets.pebbles.push({ x, y, i, jx, jz, rot, scaleVar: 0.46 + ((h >>> 8) & 63) / 140 });
            continue;
          } else if (roll < 72 && (terr === TERRAIN.MEADOW || terr === TERRAIN.GRASS)) {
            buckets.mushrooms.push({ x, y, i, jx, jz, rot, scaleVar: 0.56 + ((h >>> 8) & 63) / 180 });
            continue;
          }
        }
      }

      if (obj === OBJECT_TYPE.NONE && !signM) continue;
      const stage = map.objectStage[i] || 0;
      const scaleVar = 0.86 + (((h >>> 8) & 255) / 255) * 0.28;
      const jx = (((h & 255) / 255) * 2 - 1) * 0.24;
      const jz = ((((h >>> 16) & 255) / 255) * 2 - 1) * 0.20;
      const rot = ((h >>> 4) / 268435455) * Math.PI * 2;
      const item = { x, y, i, stage: stage || 3, rawStage: stage, scaleVar, jx, jz, rot, h };

      if (obj === OBJECT_TYPE.TREE_PINE || obj === OBJECT_TYPE.TREE_CYPRESS) buckets.pine.push(item);
      else if (obj === OBJECT_TYPE.TREE_OAK) buckets.oak.push(item);
      else if (obj === OBJECT_TYPE.TREE_BIRCH) buckets.birch.push(item);
      else if (obj === OBJECT_TYPE.TREE_AUTUMN) buckets.autumn.push(item);
      else if (obj === OBJECT_TYPE.TREE_PALM) buckets.palm.push(item);
      else if (obj === OBJECT_TYPE.BUSH) {
        const bm = h % 100;
        if (bm < 26) buckets.bushAut.push(item);
        else if (bm < 52) buckets.bushFlower.push(item);
        else if (bm < 72 || terr === TERRAIN.HIGHLAND) buckets.bushHeather.push(item);
        else buckets.bush.push(item);
      } else if (obj === OBJECT_TYPE.BERRIES) buckets.berries.push(item);
      else if (obj === OBJECT_TYPE.GRANITE) buckets.granite.push(item);
      else if (obj === OBJECT_TYPE.STUMP) buckets.stump.push(item);
      else if (obj === OBJECT_TYPE.WHEAT) buckets.wheat.push(item);
      else if (obj === OBJECT_TYPE.FLOWERS) buckets.flowers.push(item);
      else if (obj === OBJECT_TYPE.FERNS) buckets.ferns.push(item);
      else if (obj === OBJECT_TYPE.MUSHROOMS) buckets.mushrooms.push(item);
      else if (obj === OBJECT_TYPE.PEBBLES) buckets.pebbles.push(item);
      else if (obj === OBJECT_TYPE.FALLEN_LOG) buckets.logs.push(item);
      else if (obj === OBJECT_TYPE.REEDS) buckets.reeds.push(item);

      if (signM > 0) {
        buckets.signs.push({ x, y, i, mineral: signM, size: map.signSize?.[i] || 1 });
      }
    }
  }

  return { group, buckets };
}

// Organic woodland dirt/mulch + fallen leaves + soft contact shadow texture under every tree!
const treeMulchGeo = new THREE.PlaneGeometry(2.35, 2.15);
treeMulchGeo.rotateX(-Math.PI / 2);
let treeMulchMatCache = null;
function getTreeMulchMaterial() {
  if (treeMulchMatCache) return treeMulchMatCache;
  const s = 128;
  const canvas = document.createElement('canvas');
  canvas.width = s; canvas.height = s;
  const ctx = canvas.getContext('2d');
  const cx = s * 0.5, cy = s * 0.5;

  // Soft stylized olive-green contact shadow blending trees softly & cheerfully into the cartoon meadow
  const g1 = ctx.createRadialGradient(cx, cy, s * 0.06, cx, cy, s * 0.46);
  g1.addColorStop(0.0, 'rgba(42, 62, 22, 0.36)');
  g1.addColorStop(0.38, 'rgba(48, 70, 24, 0.22)');
  g1.addColorStop(0.70, 'rgba(56, 80, 28, 0.09)');
  g1.addColorStop(1.0, 'rgba(56, 80, 28, 0.00)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, s, s);

  // Offset soft ambient shadow to match sun direction
  const g2 = ctx.createRadialGradient(cx + 10, cy + 7, s * 0.04, cx + 10, cy + 7, s * 0.38);
  g2.addColorStop(0.0, 'rgba(18, 32, 10, 0.30)');
  g2.addColorStop(0.55, 'rgba(22, 38, 12, 0.14)');
  g2.addColorStop(1.0, 'rgba(22, 38, 12, 0.00)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, s, s);

  // Subtle soft mossy ground dapple (no harsh muddy soil specks)
  let seed = 7717;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 28; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.pow(rnd(), 0.72) * s * 0.34;
    const lx = cx + Math.cos(a) * d;
    const ly = cy + Math.sin(a) * d;
    ctx.fillStyle = rnd() < 0.55 ? 'rgba(64, 86, 30, 0.22)' : 'rgba(84, 74, 38, 0.16)';
    ctx.beginPath(); ctx.ellipse(lx, ly, 3 + rnd() * 4.5, 1.5 + rnd() * 2.2, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  treeMulchMatCache = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  return treeMulchMatCache;
}

let rockDirtMatCache = null;
function getRockDirtMaterial() {
  if (rockDirtMatCache) return rockDirtMatCache;
  const s = 128;
  const canvas = document.createElement('canvas');
  canvas.width = s; canvas.height = s;
  const ctx = canvas.getContext('2d');
  const cx = s * 0.5, cy = s * 0.5;

  // Warm sunlit sandy-loam skirt + subtle grounding shadow around rocks
  const g1 = ctx.createRadialGradient(cx, cy, s * 0.08, cx, cy, s * 0.47);
  g1.addColorStop(0.0, 'rgba(212, 178, 120, 0.58)');
  g1.addColorStop(0.45, 'rgba(184, 148, 92, 0.30)');
  g1.addColorStop(0.80, 'rgba(168, 134, 82, 0.12)');
  g1.addColorStop(1.0, 'rgba(168, 134, 82, 0.00)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, s, s);

  const g2 = ctx.createRadialGradient(cx + 8, cy + 6, s * 0.04, cx + 8, cy + 6, s * 0.34);
  g2.addColorStop(0.0, 'rgba(48, 42, 30, 0.28)');
  g2.addColorStop(0.60, 'rgba(58, 50, 34, 0.12)');
  g2.addColorStop(1.0, 'rgba(58, 50, 34, 0.00)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, s, s);

  let seed = 9421;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 36; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.pow(rnd(), 0.72) * s * 0.38;
    const px = cx + Math.cos(a) * d;
    const py = cy + Math.sin(a) * d;
    const v = 138 + Math.floor(rnd() * 60);
    ctx.fillStyle = `rgba(${v + 12}, ${v + 4}, ${v - 14}, ${0.34 + rnd() * 0.34})`;
    ctx.beginPath(); ctx.ellipse(px, py, 2 + rnd() * 3.8, 1.4 + rnd() * 2.4, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  rockDirtMatCache = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  return rockDirtMatCache;
}

// Terrain-conforming merged mulch/contact-shadow mesh (1 draw call, zero hillside cut-offs or floating!)
function buildConformingMulchMesh(map, items, gridTo3DFn, mat, scaleFn) {
  const seg = 3;
  const side = seg + 1;
  const vertsPerItem = side * side;
  const trisPerItem = seg * seg * 2;
  const positions = new Float32Array(items.length * vertsPerItem * 3);
  const uvs = new Float32Array(items.length * vertsPerItem * 2);
  const indices = new Uint32Array(items.length * trisPerItem * 3);

  const halfW = 1.18;
  const halfD = 1.08;
  let vi = 0;
  let uvi = 0;
  let ii = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const p = gridTo3DFn(map, it.x, it.y);
    const cx = p.x + (it.jx || 0);
    const cz = p.z + (it.jz || 0);
    const s = scaleFn(it);
    const cosR = Math.cos(it.rot || 0);
    const sinR = Math.sin(it.rot || 0);
    const vBase = idx * vertsPerItem;

    for (let rz = 0; rz < side; rz++) {
      const v = rz / seg;
      const lz = (v * 2 - 1) * halfD * s * 1.02;
      for (let rx = 0; rx < side; rx++) {
        const u = rx / seg;
        const lx = (u * 2 - 1) * halfW * s * 1.12;
        const vx = cx + lx * cosR - lz * sinR;
        const vz = cz + lx * sinR + lz * cosR;
        const vy = sampleHeight3D(map, vx, vz) + 0.044;
        positions[vi++] = vx;
        positions[vi++] = vy;
        positions[vi++] = vz;
        uvs[uvi++] = u;
        uvs[uvi++] = v;
      }
    }
    for (let rz = 0; rz < seg; rz++) {
      for (let rx = 0; rx < seg; rx++) {
        const a = vBase + rz * side + rx;
        const b = a + 1;
        const c = a + side;
        const d = c + 1;
        indices[ii++] = a; indices[ii++] = c; indices[ii++] = b;
        indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

// Module-cached granite rock textures & 3-shade materials (crisp Settlers 2 alpine granite!)
let cachedGraniteMats = null;
function getGraniteMaterials() {
  if (cachedGraniteMats) return cachedGraniteMats;
  const rockTex = new THREE.TextureLoader().load(new URL(`../assets/textures/terrain/rock_tex.png?v=${ASSET_VERSION}`, import.meta.url).href);
  rockTex.colorSpace = THREE.SRGBColorSpace;
  rockTex.wrapS = THREE.RepeatWrapping;
  rockTex.wrapT = THREE.RepeatWrapping;
  rockTex.repeat.set(2.4, 2.4);
  cachedGraniteMats = {
    light: new THREE.MeshStandardMaterial({ map: rockTex, bumpMap: rockTex, bumpScale: 0.11, color: '#dce0e6', roughness: 0.89, metalness: 0.04, flatShading: true }),
    mid:   new THREE.MeshStandardMaterial({ map: rockTex, bumpMap: rockTex, bumpScale: 0.11, color: '#aeb5be', roughness: 0.91, metalness: 0.04, flatShading: true }),
    dark:  new THREE.MeshStandardMaterial({ map: rockTex, bumpMap: rockTex, bumpScale: 0.11, color: '#7d858f', roughness: 0.93, metalness: 0.04, flatShading: true }),
  };
  return cachedGraniteMats;
}

function addGlbTreeInstances(group, key, items, map, gridTo3DFn, dummy) {
  const cached = glbCache.get(key);
  if (!cached || !items.length) return false;
  const meshes = [];
  cached.updateMatrixWorld(true);
  cached.traverse((c) => {
    if (c.isMesh && c.geometry) {
      if (!c.geometry.boundingBox) c.geometry.computeBoundingBox();
      const bb = c.geometry.boundingBox;
      const minY = bb ? bb.min.y : 0;
      const maxY = bb ? bb.max.y : 1;
      if (!c.userData.__windPatched) {
        c.material = Array.isArray(c.material)
          ? c.material.map((m) => patchTreeMaterialWind(m, minY, maxY, key))
          : patchTreeMaterialWind(c.material, minY, maxY, key);
        c.userData.__windPatched = true;
      }
      meshes.push({ geo: c.geometry, mat: c.material, localMat: c.matrixWorld.clone() });
    }
  });
  if (!meshes.length) return false;
  const n = items.length;
  const insts = meshes.map((m) => {
    const im = new THREE.InstancedMesh(m.geo, m.mat, n);
    im.castShadow = true;
    im.receiveShadow = true;
    im.frustumCulled = false;
    group.add(im);
    return im;
  });
  const tmpM = new THREE.Matrix4();
  const tmpCol = new THREE.Color();
  const isDeciduous = key === 'tree_oak' || key === 'tree_birch' || key === 'tree_autumn';
  const isPine = key === 'tree_pine';
  items.forEach((it, idx) => {
    const p = gridTo3DFn(map, it.x, it.y);
    const s = (it.stage === 1 ? 0.45 : it.stage === 2 ? 0.74 : 1.0) * it.scaleVar;
    dummy.position.set(p.x + it.jx, p.y - 0.04, p.z + it.jz);
    dummy.rotation.set(0, it.rot, 0);
    if (isDeciduous) dummy.scale.set(s * 1.10, s * 0.96, s * 1.10);
    else if (isPine) dummy.scale.set(s * 1.07, s * 0.98, s * 1.07);
    else dummy.scale.setScalar(s);
    dummy.updateMatrix();
    const tv = (((it.h >>> 10) & 63) / 63) * 2 - 1; // [-1, 1]
    // Subtle ±6% warm golden-lime vs fresh cool-emerald variation per tree
    tmpCol.setRGB(1.0 + tv * 0.055, 1.0 + tv * 0.025, 1.0 - tv * 0.055);
    for (let mi = 0; mi < meshes.length; mi++) {
      tmpM.multiplyMatrices(dummy.matrix, meshes[mi].localMat);
      insts[mi].setMatrixAt(idx, tmpM);
      insts[mi].setColorAt(idx, tmpCol);
    }
  });
  insts.forEach((im) => { if (im.instanceColor) im.instanceColor.needsUpdate = true; });
  return true;
}

export function populateNatureMeshes(map, buckets, gridTo3DFn) {
  const group = new THREE.Group();
  const dummy = new THREE.Object3D();

  // Safety filter: never place any tree instance whose jittered world point sits in water!
  const filterDry = (arr) => arr.filter((it) => {
    const p = gridTo3DFn(map, it.x, it.y);
    return sampleHeight3D(map, p.x + it.jx, p.z + it.jz) > WATER_LEVEL + 0.16;
  });
  const pineDry = filterDry(buckets.pine);
  const oakDry = filterDry(buckets.oak);
  const birchDry = filterDry(buckets.birch);
  const autumnDry = filterDry(buckets.autumn);
  const palmDry = filterDry(buckets.palm);

  // Terrain-conforming organic dirt mulch, fallen leaves & soft contact shadows under all trees
  const allTrees = [...pineDry, ...oakDry, ...birchDry, ...autumnDry, ...palmDry];
  if (allTrees.length > 0) {
    group.add(buildConformingMulchMesh(
      map,
      allTrees,
      gridTo3DFn,
      getTreeMulchMaterial(),
      (it) => (it.stage === 1 ? 0.48 : it.stage === 2 ? 0.78 : 1.04) * it.scaleVar
    ));
  }

  // Shared tree trunk & sculpted cone/sphere geometries (fallback until Tripo tree GLBs are added)
  const trunkGeo = new THREE.CylinderGeometry(0.11, 0.19, 0.85, 7);
  trunkGeo.translate(0, 0.42, 0);
  const pineC1 = new THREE.ConeGeometry(0.76, 1.15, 8); pineC1.translate(0, 1.05, 0);
  const pineC2 = new THREE.ConeGeometry(0.58, 1.05, 8); pineC2.translate(0, 1.72, 0);
  const pineC3 = new THREE.ConeGeometry(0.36, 0.85, 8); pineC3.translate(0, 2.32, 0);

  if (pineDry.length > 0 && !addGlbTreeInstances(group, 'tree_pine', pineDry, map, gridTo3DFn, dummy)) {
    const n = pineDry.length;
    const tInst = new THREE.InstancedMesh(trunkGeo, MATS.trunk, n);
    const c1 = new THREE.InstancedMesh(pineC1, MATS.pineFoliage, n);
    const c2 = new THREE.InstancedMesh(pineC2, MATS.pineFoliage, n);
    const c3 = new THREE.InstancedMesh(pineC3, MATS.pineTop, n);
    pineDry.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = (it.stage === 1 ? 0.45 : it.stage === 2 ? 0.74 : 1.0) * it.scaleVar;
      dummy.position.set(p.x + it.jx, p.y - 0.05, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(s, s * 1.08, s);
      dummy.updateMatrix();
      tInst.setMatrixAt(idx, dummy.matrix);
      c1.setMatrixAt(idx, dummy.matrix);
      c2.setMatrixAt(idx, dummy.matrix);
      c3.setMatrixAt(idx, dummy.matrix);
    });
    for (const m of [tInst, c1, c2, c3]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; group.add(m); }
  }

  const decCluster = (key, items, foliageMat, heightMul = 1.0, spread = 1.0) => {
    if (!items.length) return;
    if (addGlbTreeInstances(group, key, items, map, gridTo3DFn, dummy)) return;
    const n = items.length;
    const tInst = new THREE.InstancedMesh(trunkGeo, MATS.trunk, n);
    const pGeo = new THREE.DodecahedronGeometry(0.62, 1);
    const puffs = [
      { ox: 0, oy: 1.55, oz: 0, sx: 1.05, sy: 0.90, sz: 1.05 },
      { ox: -0.45, oy: 1.32, oz: 0.25, sx: 0.72, sy: 0.68, sz: 0.72 },
      { ox: 0.45, oy: 1.35, oz: -0.18, sx: 0.72, sy: 0.66, sz: 0.70 },
      { ox: 0.08, oy: 1.98, oz: -0.10, sx: 0.74, sy: 0.65, sz: 0.74 },
    ];
    const puffInsts = puffs.map(() => new THREE.InstancedMesh(pGeo, foliageMat, n));
    items.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = (it.stage === 1 ? 0.45 : it.stage === 2 ? 0.74 : 1.0) * it.scaleVar;
      dummy.position.set(p.x + it.jx, p.y - 0.05, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(s, s * heightMul, s);
      dummy.updateMatrix();
      tInst.setMatrixAt(idx, dummy.matrix);

      const cosR = Math.cos(it.rot), sinR = Math.sin(it.rot);
      puffs.forEach((pf, pi) => {
        const rx = (pf.ox * cosR - pf.oz * sinR) * s * spread;
        const rz = (pf.ox * sinR + pf.oz * cosR) * s * spread;
        dummy.position.set(p.x + it.jx + rx, p.y - 0.05 + pf.oy * s * heightMul, p.z + it.jz + rz);
        dummy.rotation.set(it.rot * 0.5, it.rot, 0);
        dummy.scale.set(pf.sx * s * spread, pf.sy * s, pf.sz * s * spread);
        dummy.updateMatrix();
        puffInsts[pi].setMatrixAt(idx, dummy.matrix);
      });
    });
    tInst.castShadow = true; tInst.receiveShadow = true; tInst.frustumCulled = false; group.add(tInst);
    puffInsts.forEach((m) => { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; group.add(m); });
  };

  decCluster('tree_oak', oakDry, MATS.oakFoliage, 0.96, 1.12);
  decCluster('tree_birch', birchDry, MATS.birchFoliage, 1.16, 0.94);
  decCluster('tree_autumn', autumnDry, MATS.autumnFoliage, 1.02, 1.06);

  if (palmDry.length > 0 && !addGlbTreeInstances(group, 'tree_palm', palmDry, map, gridTo3DFn, dummy)) {
    const n = palmDry.length;
    const pTrunk = new THREE.CylinderGeometry(0.08, 0.14, 1.9, 6);
    pTrunk.translate(0, 0.95, 0);
    const frond = new THREE.ConeGeometry(0.85, 0.35, 6);
    frond.translate(0, 1.95, 0);
    const tInst = new THREE.InstancedMesh(pTrunk, MATS.trunk, n);
    const fInst = new THREE.InstancedMesh(frond, MATS.palmFoliage, n);
    palmDry.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = it.scaleVar;
      dummy.position.set(p.x + it.jx, p.y - 0.04, p.z + it.jz);
      dummy.rotation.set(0.08, it.rot, 0.06);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      tInst.setMatrixAt(idx, dummy.matrix);
      fInst.setMatrixAt(idx, dummy.matrix);
    });
    tInst.castShadow = true; tInst.frustumCulled = false;
    fInst.castShadow = true; fInst.frustumCulled = false;
    group.add(tInst, fInst);
  }

  // 5 diverse plump volumetric 5-puff cartoon bushes (zero sharp dodecahedron edges!)
  const bushPuffGeo = new THREE.SphereGeometry(0.32, 10, 8);
  const foliageTexGreen = createFoliageTexture('#246824', '#48a636', '#84dc46');
  const foliageTexAut = createFoliageTexture('#a83814', '#e67218', '#ffc02a');
  const foliageTexBramble = createFoliageTexture('#1e4f20', '#387e2e', '#62b242');
  const foliageTexHeather = createFoliageTexture('#385c42', '#527e58', '#78a878');
  const bushMatGreen = new THREE.MeshStandardMaterial({ map: foliageTexGreen, bumpMap: foliageTexGreen, bumpScale: 0.035, roughness: 0.86 });
  const bushMatAut = new THREE.MeshStandardMaterial({ map: foliageTexAut, bumpMap: foliageTexAut, bumpScale: 0.035, roughness: 0.85 });
  const bushMatBramble = new THREE.MeshStandardMaterial({ map: foliageTexBramble, bumpMap: foliageTexBramble, bumpScale: 0.035, roughness: 0.87 });
  const bushMatHeather = new THREE.MeshStandardMaterial({ map: foliageTexHeather, bumpMap: foliageTexHeather, bumpScale: 0.035, roughness: 0.88 });
  const flowerPinkMat = new THREE.MeshStandardMaterial({ color: '#ff8fb8', roughness: 0.65 });
  const flowerWhiteMat = new THREE.MeshStandardMaterial({ color: '#fff8ea', roughness: 0.65 });
  const heatherBloomMat = new THREE.MeshStandardMaterial({ color: '#a87ce6', roughness: 0.72 });

  const PUFFS_STANDARD = [
    [ 0.00, 0.24,  0.00, 1.05, 0.86, 1.00],
    [-0.24, 0.17,  0.14, 0.78, 0.68, 0.76],
    [ 0.25, 0.18,  0.10, 0.80, 0.70, 0.76],
    [-0.12, 0.18, -0.22, 0.76, 0.66, 0.74],
    [ 0.16, 0.31, -0.06, 0.68, 0.62, 0.68],
  ];

  const addPlumpBushes = (items, mat, mode = 'plain') => {
    if (!items?.length) return;
    const n = items.length;
    const puffInsts = PUFFS_STANDARD.map(() => new THREE.InstancedMesh(bushPuffGeo, mat, n));
    const accentGeo = new THREE.SphereGeometry(mode === 'heather' ? 0.072 : 0.056, 7, 6);
    const accentCnt = mode === 'berries' ? 5 : mode === 'flower' ? 6 : mode === 'heather' ? 6 : 0;
    const accentInstA = accentCnt > 0 ? new THREE.InstancedMesh(
      accentGeo,
      mode === 'berries' ? MATS.berryRed : mode === 'heather' ? heatherBloomMat : flowerPinkMat,
      n * Math.ceil(accentCnt / (mode === 'flower' ? 2 : 1))
    ) : null;
    const accentInstB = mode === 'flower' ? new THREE.InstancedMesh(accentGeo, flowerWhiteMat, n * 3) : null;
    let ai = 0, bi = 0;

    items.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = it.scaleVar * 0.90;
      const xzMul = mode === 'heather' ? 1.22 : 1.0;
      const yMul = mode === 'heather' ? 0.62 : 1.0;
      const cosR = Math.cos(it.rot), sinR = Math.sin(it.rot);
      for (let k = 0; k < PUFFS_STANDARD.length; k++) {
        const [ox, oy, oz, sx, sy, sz] = PUFFS_STANDARD[k];
        const wx = p.x + it.jx + (ox * cosR - oz * sinR) * s * xzMul;
        const wz = p.z + it.jz + (ox * sinR + oz * cosR) * s * xzMul;
        dummy.position.set(wx, p.y + oy * s * yMul - 0.02, wz);
        dummy.rotation.set(0, it.rot + k * 0.8, 0);
        dummy.scale.set(sx * s * xzMul, sy * s * yMul, sz * s * xzMul);
        dummy.updateMatrix();
        puffInsts[k].setMatrixAt(idx, dummy.matrix);
      }
      if (accentCnt > 0) {
        const offs = [
          [-0.24, 0.36, 0.22], [0.10, 0.48, 0.16], [0.28, 0.33, 0.18],
          [-0.08, 0.34, -0.26], [0.22, 0.42, -0.14], [-0.30, 0.28, -0.06],
        ];
        for (let k = 0; k < accentCnt; k++) {
          const [ox, oy, oz] = offs[k];
          const wx = p.x + it.jx + (ox * cosR - oz * sinR) * s * xzMul;
          const wz = p.z + it.jz + (ox * sinR + oz * cosR) * s * xzMul;
          dummy.position.set(wx, p.y + oy * s * yMul, wz);
          dummy.scale.setScalar(mode === 'heather' ? s * 1.15 : s * 1.0);
          dummy.updateMatrix();
          if (mode === 'flower' && k % 2 === 1 && accentInstB) {
            accentInstB.setMatrixAt(bi++, dummy.matrix);
          } else if (accentInstA) {
            accentInstA.setMatrixAt(ai++, dummy.matrix);
          }
        }
      }
    });
    puffInsts.forEach((m) => { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; group.add(m); });
    if (accentInstA) { accentInstA.count = ai; accentInstA.frustumCulled = false; group.add(accentInstA); }
    if (accentInstB) { accentInstB.count = bi; accentInstB.frustumCulled = false; group.add(accentInstB); }
  };
  addPlumpBushes(buckets.bush, bushMatGreen, 'plain');
  addPlumpBushes(buckets.bushFlower, bushMatGreen, 'flower');
  addPlumpBushes(buckets.bushAut, bushMatAut, 'plain');
  addPlumpBushes(buckets.berries, bushMatBramble, 'berries');
  addPlumpBushes(buckets.bushHeather, bushMatHeather, 'heather');

  // Larger, flatter beveled cartoon 3D rock/mountain formations matching HQ's warm stonework!
  if (buckets.granite.length > 0) {
    const loadedGranites = GRANITE_KEYS.filter((k) => !!glbCache.get(k));
    group.add(buildConformingMulchMesh(
      map,
      buckets.granite,
      gridTo3DFn,
      getRockDirtMaterial(),
      (it) => 2.05 * (0.62 + (Math.max(1, it.stage) / 6) * 0.56) * it.scaleVar
    ));

    // Scattered rounded scree cobbles tucked around the base perimeter of each granite rock!
    const cobbleGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const cobbleMat = new THREE.MeshStandardMaterial({ color: '#b4a998', roughness: 0.90, flatShading: true });
    const cobbleInst = new THREE.InstancedMesh(cobbleGeo, cobbleMat, buckets.granite.length * 2);
    buckets.granite.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const stageNorm = Math.max(1, it.stage || 6) / 6;
      const baseR = (0.95 + stageNorm * 0.48) * it.scaleVar;
      for (let k = 0; k < 2; k++) {
        const sh = hashInt(it.i + 411 + k * 97);
        const ang = it.rot + (k === 0 ? 0.65 : 3.55) + (((sh & 63) / 63) - 0.5) * 0.9;
        const cx = p.x + it.jx + Math.cos(ang) * baseR;
        const cz = p.z + it.jz + Math.sin(ang) * baseR * 0.82;
        const sc = 0.72 + (((sh >>> 6) & 63) / 63) * 0.68;
        dummy.position.set(cx, sampleHeight3D(map, cx, cz) + 0.03, cz);
        dummy.rotation.set(0.1, ang, 0.08);
        dummy.scale.set(sc * 1.18, sc * 0.58, sc * 0.95);
        dummy.updateMatrix();
        cobbleInst.setMatrixAt(idx * 2 + k, dummy.matrix);
      }
    });
    cobbleInst.castShadow = true;
    cobbleInst.receiveShadow = true;
    cobbleInst.frustumCulled = false;
    group.add(cobbleInst);

    if (loadedGranites.length > 0) {
      const tmpM = new THREE.Matrix4();
      const bucketsByArch = new Map();
      loadedGranites.forEach((k) => bucketsByArch.set(k, []));
      buckets.granite.forEach((it) => {
        const k = loadedGranites[hashInt(it.i) % loadedGranites.length];
        bucketsByArch.get(k).push(it);
      });
      for (const [key, items] of bucketsByArch) {
        if (!items.length) continue;
        const cached = glbCache.get(key);
        const meshes = [];
        cached.updateMatrixWorld(true);
        cached.traverse((c) => {
          if (c.isMesh && c.geometry) {
            let mat = c.material;
            if (c.geometry.attributes?.color && mat && !mat.vertexColors) {
              mat = mat.clone();
              mat.vertexColors = true;
              mat.color = new THREE.Color('#ffffff');
              mat.roughness = 0.88;
              mat.metalness = 0.02;
              mat.needsUpdate = true;
            }
            meshes.push({ geo: c.geometry, mat, localMat: c.matrixWorld.clone() });
          }
        });
        if (!meshes.length) continue;
        const insts = meshes.map((m) => {
          const im = new THREE.InstancedMesh(m.geo, m.mat, items.length);
          im.castShadow = true;
          im.receiveShadow = true;
          im.frustumCulled = false;
          group.add(im);
          return im;
        });
        items.forEach((it, idx) => {
          const p = gridTo3DFn(map, it.x, it.y);
          const stageNorm = Math.max(1, it.stage || 6) / 6;
          const sxz = (0.72 + stageNorm * 0.56) * it.scaleVar;
          const sx = sxz * (0.86 + (((it.h >>> 12) & 63) / 63) * 0.30);
          const sz = sxz * (0.86 + (((it.h >>> 18) & 63) / 63) * 0.30);
          const sy = (0.42 + stageNorm * 0.72) * it.scaleVar;
          dummy.position.set(p.x + it.jx, p.y - 0.10, p.z + it.jz);
          dummy.rotation.set(0, it.rot, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          for (let mi = 0; mi < meshes.length; mi++) {
            tmpM.multiplyMatrices(dummy.matrix, meshes[mi].localMat);
            insts[mi].setMatrixAt(idx, tmpM);
          }
        });
      }
    } else {
      // Smooth non-spiky low-poly boulder fallback while GLBs finish loading
      const fbGeo = new THREE.CylinderGeometry(0.62, 1.08, 1.25, 7);
      fbGeo.translate(0, 0.55, 0);
      const fbMat = new THREE.MeshStandardMaterial({ color: '#aba599', roughness: 0.90, flatShading: true });
      const im = new THREE.InstancedMesh(fbGeo, fbMat, buckets.granite.length);
      buckets.granite.forEach((it, idx) => {
        const p = gridTo3DFn(map, it.x, it.y);
        const stageNorm = Math.max(1, it.stage || 6) / 6;
        const sxz = (0.72 + stageNorm * 0.56) * it.scaleVar;
        const sy = (0.42 + stageNorm * 0.72) * it.scaleVar;
        dummy.position.set(p.x + it.jx, p.y - 0.08, p.z + it.jz);
        dummy.rotation.set(0, it.rot, 0);
        dummy.scale.set(sxz, sy, sxz);
        dummy.updateMatrix();
        im.setMatrixAt(idx, dummy.matrix);
      });
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      group.add(im);
    }
  }

  // Richly textured multi-height grass (clover -> varied medium tufts -> tall wind-bending wild meadow plumes!)
  if (buckets.tufts?.length) {
    const tGeo = new THREE.PlaneGeometry(0.42, 0.36);
    tGeo.translate(0, 0.16, 0);
    const tTex = createGroundCardTexture('tuft');
    const tMat = patchTuftMaterialWind(new THREE.MeshStandardMaterial({ map: tTex, alphaTest: 0.26, side: THREE.DoubleSide, roughness: 0.88 }));
    const tInst1 = new THREE.InstancedMesh(tGeo, tMat, buckets.tufts.length);
    const tInst2 = new THREE.InstancedMesh(tGeo, tMat, buckets.tufts.length);
    buckets.tufts.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const hv = 0.65 + (((it.h || idx * 19) >>> 6) & 63) / 63 * 0.80; // visible height variation!
      dummy.position.set(p.x + it.jx, p.y - 0.01, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(it.scaleVar, it.scaleVar * hv, it.scaleVar);
      dummy.updateMatrix();
      tInst1.setMatrixAt(idx, dummy.matrix);
      dummy.rotation.set(0, it.rot + Math.PI * 0.5, 0);
      dummy.updateMatrix();
      tInst2.setMatrixAt(idx, dummy.matrix);
    });
    tInst1.frustumCulled = false; tInst2.frustumCulled = false;
    group.add(tInst1, tInst2);
  }
  if (buckets.tallGrass?.length) {
    const tgGeo = new THREE.PlaneGeometry(0.56, 0.72);
    tgGeo.translate(0, 0.34, 0);
    const tgTex = createGroundCardTexture('tall_grass');
    const tgMat = patchTuftMaterialWind(new THREE.MeshStandardMaterial({ map: tgTex, alphaTest: 0.24, side: THREE.DoubleSide, roughness: 0.86 }));
    const tg1 = new THREE.InstancedMesh(tgGeo, tgMat, buckets.tallGrass.length);
    const tg2 = new THREE.InstancedMesh(tgGeo, tgMat, buckets.tallGrass.length);
    buckets.tallGrass.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const hv = 0.78 + (((it.h || idx * 29) >>> 5) & 63) / 63 * 0.52;
      dummy.position.set(p.x + it.jx, p.y - 0.02, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(it.scaleVar, it.scaleVar * hv, it.scaleVar);
      dummy.updateMatrix();
      tg1.setMatrixAt(idx, dummy.matrix);
      dummy.rotation.set(0, it.rot + Math.PI * 0.52, 0);
      dummy.updateMatrix();
      tg2.setMatrixAt(idx, dummy.matrix);
    });
    tg1.frustumCulled = false; tg2.frustumCulled = false;
    group.add(tg1, tg2);
  }
  if (buckets.clover?.length) {
    const clGeo = new THREE.PlaneGeometry(0.46, 0.28);
    clGeo.translate(0, 0.12, 0);
    const clTex = createGroundCardTexture('clover');
    const clMat = patchTuftMaterialWind(new THREE.MeshStandardMaterial({ map: clTex, alphaTest: 0.28, side: THREE.DoubleSide, roughness: 0.86 }));
    const c1 = new THREE.InstancedMesh(clGeo, clMat, buckets.clover.length);
    const c2 = new THREE.InstancedMesh(clGeo, clMat, buckets.clover.length);
    buckets.clover.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y - 0.01, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.scaleVar);
      dummy.updateMatrix();
      c1.setMatrixAt(idx, dummy.matrix);
      dummy.rotation.set(0, it.rot + Math.PI * 0.5, 0);
      dummy.updateMatrix();
      c2.setMatrixAt(idx, dummy.matrix);
    });
    c1.frustumCulled = false; c2.frustumCulled = false;
    group.add(c1, c2);
  }
  const addFlowerCardBucket = (arr, kind) => {
    if (!arr?.length) return;
    const flGeo = new THREE.PlaneGeometry(0.44, 0.40);
    flGeo.translate(0, 0.18, 0);
    const flTex = createGroundCardTexture(kind);
    const flMat = patchTuftMaterialWind(new THREE.MeshStandardMaterial({ map: flTex, alphaTest: 0.32, side: THREE.DoubleSide, roughness: 0.84 }));
    const f1 = new THREE.InstancedMesh(flGeo, flMat, arr.length);
    const f2 = new THREE.InstancedMesh(flGeo, flMat, arr.length);
    arr.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y - 0.01, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(0.92 + ((it.h || 0) % 30) / 100);
      dummy.updateMatrix();
      f1.setMatrixAt(idx, dummy.matrix);
      dummy.rotation.set(0, it.rot + Math.PI * 0.48, 0);
      dummy.updateMatrix();
      f2.setMatrixAt(idx, dummy.matrix);
    });
    f1.frustumCulled = false; f2.frustumCulled = false;
    group.add(f1, f2);
  };
  addFlowerCardBucket(buckets.flowers, 'flowers');
  addFlowerCardBucket(buckets.flowersBlue, 'flowers_blue');
  addFlowerCardBucket(buckets.flowersWarm, 'flowers_warm');
  if (buckets.ferns?.length) {
    // Splayed 5-frond woodland fern rosette!
    const fnBladeGeo = new THREE.ConeGeometry(0.085, 0.50, 4);
    fnBladeGeo.scale(1.0, 1.0, 0.24);
    fnBladeGeo.translate(0, 0.24, 0);
    const fnMat = new THREE.MeshStandardMaterial({ map: foliageTexGreen, bumpMap: foliageTexGreen, bumpScale: 0.025, color: '#7cc44e', roughness: 0.84, side: THREE.DoubleSide });
    const fnInst = new THREE.InstancedMesh(fnBladeGeo, fnMat, buckets.ferns.length * 5);
    buckets.ferns.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      for (let f = 0; f < 5; f++) {
        const ang = it.rot + (f / 5) * Math.PI * 2;
        dummy.position.set(p.x + it.jx, p.y + 0.01, p.z + it.jz);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(0.95 + (f % 2) * 0.14, ang, 0);
        dummy.scale.setScalar(it.scaleVar * (0.90 + (f % 2) * 0.18));
        dummy.updateMatrix();
        fnInst.setMatrixAt(idx * 5 + f, dummy.matrix);
      }
    });
    dummy.rotation.order = 'XYZ';
    fnInst.castShadow = true;
    fnInst.frustumCulled = false;
    group.add(fnInst);
  }
  if (buckets.mushrooms?.length) {
    const stGeo = new THREE.CylinderGeometry(0.032, 0.042, 0.14, 6);
    stGeo.translate(0, 0.07, 0);
    const capGeo = new THREE.SphereGeometry(0.098, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
    capGeo.translate(0, 0.13, 0);
    const capMat = new THREE.MeshStandardMaterial({ map: createToadstoolTexture(), roughness: 0.72 });
    const stInst = new THREE.InstancedMesh(stGeo, MATS.plaster, buckets.mushrooms.length);
    const capInst = new THREE.InstancedMesh(capGeo, capMat, buckets.mushrooms.length);
    buckets.mushrooms.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.scaleVar * 0.95);
      dummy.updateMatrix();
      stInst.setMatrixAt(idx, dummy.matrix);
      capInst.setMatrixAt(idx, dummy.matrix);
    });
    stInst.frustumCulled = false; capInst.frustumCulled = false;
    group.add(stInst, capInst);
  }
  if (buckets.pebbles?.length) {
    const pbTex = createBarkOrRockTexture('pebble');
    const pbMat = new THREE.MeshStandardMaterial({ map: pbTex, bumpMap: pbTex, bumpScale: 0.04, roughness: 0.90 });
    const pbGeo = new THREE.DodecahedronGeometry(0.14, 1);
    const pbInst = new THREE.InstancedMesh(pbGeo, pbMat, buckets.pebbles.length);
    buckets.pebbles.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y + 0.04, p.z + it.jz);
      dummy.rotation.set(0.2, it.rot, 0.1);
      dummy.scale.set(1.25 * it.scaleVar, 0.52 * it.scaleVar, 0.95 * it.scaleVar);
      dummy.updateMatrix();
      pbInst.setMatrixAt(idx, dummy.matrix);
    });
    pbInst.receiveShadow = true; pbInst.frustumCulled = false;
    group.add(pbInst);
  }
  const barkMat = (() => {
    const bt = createBarkOrRockTexture('bark');
    return new THREE.MeshStandardMaterial({ map: bt, bumpMap: bt, bumpScale: 0.05, roughness: 0.92 });
  })();
  if (buckets.logs?.length) {
    const lgGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.95, 7);
    lgGeo.rotateZ(Math.PI / 2);
    const lgInst = new THREE.InstancedMesh(lgGeo, barkMat, buckets.logs.length);
    buckets.logs.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y + 0.08, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.scaleVar);
      dummy.updateMatrix();
      lgInst.setMatrixAt(idx, dummy.matrix);
    });
    lgInst.castShadow = true; lgInst.receiveShadow = true; lgInst.frustumCulled = false;
    group.add(lgInst);
  }
  if (buckets.reeds?.length) {
    const rdGeo = new THREE.CylinderGeometry(0.025, 0.035, 0.72, 5);
    rdGeo.translate(0, 0.36, 0);
    const rdInst = new THREE.InstancedMesh(rdGeo, bushMatGreen, buckets.reeds.length);
    buckets.reeds.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x + it.jx, p.y - 0.02, p.z + it.jz);
      dummy.rotation.set(0.08, it.rot, -0.05);
      dummy.scale.setScalar(it.scaleVar);
      dummy.updateMatrix();
      rdInst.setMatrixAt(idx, dummy.matrix);
    });
    rdInst.frustumCulled = false;
    group.add(rdInst);
  }

  // Chopped tree stumps (striated bark texture!)
  if (buckets.stump.length > 0) {
    const sGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.26, 8);
    sGeo.translate(0, 0.12, 0);
    const sInst = new THREE.InstancedMesh(sGeo, barkMat, buckets.stump.length);
    buckets.stump.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x, p.y - 0.02, p.z);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.scaleVar);
      dummy.updateMatrix();
      sInst.setMatrixAt(idx, dummy.matrix);
    });
    sInst.castShadow = true; sInst.receiveShadow = true; sInst.frustumCulled = false; group.add(sInst);
  }

  // Farm wheat fields (stage 0: plowed soil, 1: green sprouts, 2: growing green wheat, 3: golden ripe!)
  if (buckets.wheat.length > 0) {
    const furrowGeo = new THREE.BoxGeometry(1.5, 0.08, 1.25);
    const furrowMat = new THREE.MeshStandardMaterial({ color: '#6b4d32', roughness: 0.96 });
    const stalkGeo = new THREE.CylinderGeometry(0.035, 0.045, 0.48, 5);
    stalkGeo.translate(0, 0.24, 0);
    const greenMat = new THREE.MeshStandardMaterial({ color: '#6aa336', roughness: 0.86 });
    const goldMat = new THREE.MeshStandardMaterial({ color: '#dfb844', roughness: 0.84 });

    const fInst = new THREE.InstancedMesh(furrowGeo, furrowMat, buckets.wheat.length);
    const greenItems = buckets.wheat.filter((w) => w.rawStage === 1 || w.rawStage === 2);
    const goldItems = buckets.wheat.filter((w) => w.rawStage >= 3);

    buckets.wheat.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      dummy.position.set(p.x, p.y + 0.03, p.z);
      dummy.rotation.set(0, 0.52, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fInst.setMatrixAt(idx, dummy.matrix);
    });
    fInst.receiveShadow = true; fInst.frustumCulled = false; group.add(fInst);

    const addWheatStalks = (items, mat, hScale) => {
      if (!items.length) return;
      const perTile = 6;
      const im = new THREE.InstancedMesh(stalkGeo, mat, items.length * perTile);
      items.forEach((it, idx) => {
        const p = gridTo3DFn(map, it.x, it.y);
        const hs = it.rawStage === 1 ? 0.35 : hScale;
        for (let k = 0; k < perTile; k++) {
          const ox = ((k % 3) - 1) * 0.40;
          const oz = (Math.floor(k / 3) - 0.5) * 0.42;
          dummy.position.set(p.x + ox, p.y + 0.04, p.z + oz);
          dummy.rotation.set(0.05, k * 1.1, -0.05);
          dummy.scale.set(1, hs, 1);
          dummy.updateMatrix();
          im.setMatrixAt(idx * perTile + k, dummy.matrix);
        }
      });
      im.castShadow = true; im.frustumCulled = false; group.add(im);
    };
    addWheatStalks(greenItems, greenMat, 0.68);
    addWheatStalks(goldItems, goldMat, 1.05);
  }

  // Classic 2D-Settlers style standing wooden mining signposts with ore emblem & 1..3 richness dots!
  if (buckets.signs.length > 0) {
    const stakeGeo = new THREE.CylinderGeometry(0.030, 0.036, 0.72, 6);
    stakeGeo.translate(0, 0.36, 0);
    const smallStakeGeo = new THREE.CylinderGeometry(0.022, 0.026, 0.36, 5);
    smallStakeGeo.translate(0, 0.18, 0);
    const boardGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.042, 16);
    boardGeo.rotateX(Math.PI / 2);

    for (const sg of buckets.signs) {
      const p = gridTo3DFn(map, sg.x, sg.y);
      if (sg.mineral === 99) {
        // Prospected empty vein: small low crossed wooden stakes
        const st1 = new THREE.Mesh(smallStakeGeo, MATS.timber);
        st1.position.set(p.x, p.y, p.z);
        st1.rotation.z = 0.28;
        const st2 = new THREE.Mesh(smallStakeGeo, MATS.timber);
        st2.position.set(p.x, p.y, p.z);
        st2.rotation.z = -0.28;
        group.add(st1, st2);
        continue;
      }
      const lvl = Math.max(1, Math.min(3, sg.size || 1));
      const sc = 0.90 + (lvl - 1) * 0.12;
      const post = new THREE.Mesh(stakeGeo, MATS.timber);
      post.position.set(p.x, p.y, p.z);
      post.scale.setScalar(sc);
      post.castShadow = true;
      group.add(post);

      const faceMat = getMiningSignFaceMaterial(sg.mineral, lvl);
      const board = new THREE.Mesh(boardGeo, [MATS.timber, faceMat, faceMat]);
      board.position.set(p.x, p.y + 0.72 * sc, p.z + 0.02);
      board.scale.setScalar(sc);
      board.castShadow = true;
      group.add(board);
    }
  }

  return group;
}

const signFaceMatCache = new Map();
function getMiningSignFaceMaterial(mineral, level) {
  const key = `${mineral}:${level}`;
  if (signFaceMatCache.has(key)) return signFaceMatCache.get(key);

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  // Cream signboard face with warm brown wooden border ring
  ctx.fillStyle = '#5c3a1e';
  ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#f6eed7';
  ctx.beginPath(); ctx.arc(64, 64, 52, 0, Math.PI * 2); ctx.fill();

  // Richness dots along top arc (1..3 dots matching 2D Settlers!)
  const dotCol = level === 3 ? '#d49a1a' : level === 2 ? '#b86820' : '#6e5f48';
  const dotOffs = level === 1 ? [[64, 28]] : level === 2 ? [[48, 30], [80, 30]] : [[42, 34], [64, 25], [86, 34]];
  ctx.fillStyle = dotCol;
  for (const [dx, dy] of dotOffs) {
    ctx.beginPath(); ctx.arc(dx, dy, 7.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#3b2614'; ctx.lineWidth = 2; ctx.stroke();
  }

  // Distinct ore emblem in center
  if (mineral === MINERAL.WATER) {
    ctx.fillStyle = '#329ce0';
    ctx.beginPath();
    ctx.moveTo(64, 46);
    ctx.quadraticCurveTo(92, 82, 64, 102);
    ctx.quadraticCurveTo(36, 82, 64, 46);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath(); ctx.arc(57, 76, 5, 0, Math.PI * 2); ctx.fill();
  } else {
    const col = mineral === MINERAL.GOLD ? '#eab628'
      : mineral === MINERAL.IRON ? '#c46438'
        : mineral === MINERAL.COAL ? '#2b2f35'
          : '#8c949e';
    const hi = mineral === MINERAL.GOLD ? '#ffe680'
      : mineral === MINERAL.IRON ? '#f0a074'
        : mineral === MINERAL.COAL ? '#5c646d'
          : '#cbd3dc';
    for (const [ox, oy, rr] of [[50, 82, 15], [78, 82, 15], [64, 60, 15]]) {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(ox, oy, rr, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#2d1e10'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.fillStyle = hi;
      ctx.beginPath(); ctx.arc(ox - 4, oy - 5, 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.72, metalness: 0.04 });
  signFaceMatCache.set(key, mat);
  return mat;
}

// 3D delivered plank & stone material piles displayed beside active construction scaffolding!
export function createConstructionPile3D(planksHave = 0, stoneHave = 0, buildProgress = 0) {
  const g = new THREE.Group();
  const visPlanks = planksHave > 0 && buildProgress < 0.94
    ? Math.max(1, Math.round(planksHave * (1 - buildProgress * 0.72)))
    : 0;
  const visStone = stoneHave > 0 && buildProgress < 0.94
    ? Math.max(1, Math.round(stoneHave * (1 - buildProgress * 0.72)))
    : 0;

  if (visPlanks > 0) {
    const stack = new THREE.Group();
    stack.position.set(-1.02, 0.04, 0.82);
    const pGeo = new THREE.BoxGeometry(0.68, 0.085, 0.18);
    const pMat = MATS.timberLight;
    const count = Math.min(8, visPlanks * 2);
    for (let i = 0; i < count; i++) {
      const layer = Math.floor(i / 2);
      const side = (i % 2) === 0 ? -0.10 : 0.10;
      const b = new THREE.Mesh(pGeo, pMat);
      if (layer % 2 === 0) b.position.set(0, 0.05 + layer * 0.082, side);
      else { b.rotation.y = Math.PI / 2; b.position.set(side, 0.05 + layer * 0.082, 0); }
      b.castShadow = true; b.receiveShadow = true;
      stack.add(b);
    }
    g.add(stack);
  }

  if (visStone > 0) {
    const pile = new THREE.Group();
    pile.position.set(0.94, 0.04, 0.76);
    const sGeo = new THREE.DodecahedronGeometry(0.18, 0);
    const count = Math.min(7, visStone * 2);
    const offs = [
      [-0.14, 0.11, -0.06], [0.14, 0.11, -0.04], [0, 0.11, 0.15],
      [-0.08, 0.28, 0.02], [0.11, 0.28, 0.05], [0, 0.42, 0.02], [0.02, 0.11, -0.18],
    ];
    for (let i = 0; i < count; i++) {
      const [ox, oy, oz] = offs[i];
      const st = new THREE.Mesh(sGeo, i % 2 === 0 ? MATS.granite : MATS.stone);
      st.position.set(ox, oy, oz);
      st.rotation.set(i * 0.5, i * 1.1, 0.2);
      st.scale.set(1.15, 0.80, 0.98);
      st.castShadow = true; st.receiveShadow = true;
      pile.add(st);
    }
    g.add(pile);
  }
  return g;
}

// Shared cloth-wind uniform & shader-driven waving pennant flags pinned strictly at the pole!
const flagWindUniform = { value: 0 };
const flagBannerGeo = (() => {
  const g = new THREE.PlaneGeometry(0.68, 0.38, 12, 4);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i) + 0.34; // shift so hoist edge x=0 attaches flush to the pole!
    let y = pos.getY(i);
    const u = x / 0.68; // 0 at pole -> 1 at tail
    // Gentle medieval pennant taper + swallowtail notch at trailing edge
    y *= 1.0 - u * 0.18;
    if (u > 0.78) {
      const vDist = 1.0 - Math.abs(y) / 0.19;
      x -= Math.max(0, vDist) * (u - 0.78) * 0.62;
    }
    pos.setXYZ(i, x, y, 0);
  }
  g.computeVertexNormals();
  return g;
})();

const flagPoleGeo = new THREE.CylinderGeometry(0.032, 0.042, 1.42, 6);
flagPoleGeo.translate(0, 0.71, 0);
const flagFinialGeo = new THREE.SphereGeometry(0.056, 6, 6);
const flagCuffGeo = new THREE.TorusGeometry(0.038, 0.011, 5, 8);
flagCuffGeo.rotateX(Math.PI / 2);

const flagBannerMats = new Map();
function getWavingBannerMaterial(faction) {
  if (flagBannerMats.has(faction)) return flagBannerMats.get(faction);
  const col = faction === 1 ? '#d93832' : '#2d7be8';
  const mat = new THREE.MeshStandardMaterial({
    color: col,
    roughness: 0.68,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = flagWindUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        float fPhaseN = modelMatrix[3].x * 1.15 + modelMatrix[3].z * 0.85;
        float fU = clamp(position.x / 0.68, 0.0, 1.0);
        float dwdx = cos(uWindTime * 4.8 - fU * 5.2 + fPhaseN) * (-5.2 / 0.68) * 0.088 * fU;
        objectNormal = normalize(vec3(-dwdx, 0.0, 1.0));`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float fPhase = modelMatrix[3].x * 1.15 + modelMatrix[3].z * 0.85;
        float pin = smoothstep(0.0, 0.68, position.x);
        float wMain = sin(uWindTime * 4.8 - pin * 5.2 + fPhase) * 0.088;
        float wRip  = sin(uWindTime * 8.4 - pin * 10.5 + position.y * 5.5 + fPhase) * 0.024;
        transformed.z += (wMain + wRip) * pin;
        transformed.y += sin(uWindTime * 3.1 - pin * 3.4 + fPhase) * 0.022 * pin - pin * pin * 0.032;
        transformed.x -= abs(wMain) * 0.28 * pin;`
      );
  };
  mat.customProgramCacheKey = () => `flagstead-waving-flag-v1-${faction}`;
  flagBannerMats.set(faction, mat);
  return mat;
}

export function updateFlagWindTime(time) {
  flagWindUniform.value = time;
}

const rooftopPoleGeo = new THREE.CylinderGeometry(0.022, 0.030, 0.72, 8);
rooftopPoleGeo.translate(0, 0.36, 0);
const rooftopFinialGeo = new THREE.SphereGeometry(0.048, 8, 8);
const rooftopPoleMat = new THREE.MeshStandardMaterial({ color: '#b57f38', roughness: 0.52, metalness: 0.24 });

// Compact animated 3D rooftop pennant anchored onto a sprite building's spire finial
export function createRooftopFlag3D(faction, scale = 1.0) {
  const g = new THREE.Group();
  g.userData.isRooftopFlag = true;

  const pole = new THREE.Mesh(rooftopPoleGeo, rooftopPoleMat);
  pole.castShadow = false;
  pole.receiveShadow = false;
  pole.userData.isRooftopFlag = true;
  g.add(pole);

  const finial = new THREE.Mesh(rooftopFinialGeo, MATS.gold);
  finial.position.y = 0.74;
  finial.castShadow = false;
  finial.receiveShadow = false;
  finial.userData.isRooftopFlag = true;
  g.add(finial);

  const cuffTop = new THREE.Mesh(flagCuffGeo, MATS.gold);
  cuffTop.scale.setScalar(0.85);
  cuffTop.position.y = 0.66;
  cuffTop.castShadow = false;
  cuffTop.userData.isRooftopFlag = true;

  const cuffBot = new THREE.Mesh(flagCuffGeo, MATS.gold);
  cuffBot.scale.setScalar(0.85);
  cuffBot.position.y = 0.38;
  cuffBot.castShadow = false;
  cuffBot.userData.isRooftopFlag = true;
  g.add(cuffTop, cuffBot);

  const banner = new THREE.Mesh(flagBannerGeo, getWavingBannerMaterial(faction));
  banner.position.set(0.022, 0.52, 0);
  banner.scale.set(0.92, 0.88, 1.0);
  banner.castShadow = false;
  banner.receiveShadow = false;
  banner.userData.isRooftopFlag = true;
  g.add(banner);
  g.userData.banner = banner;

  g.scale.setScalar(scale);
  return g;
}

// Create an animated 3D flag with waving cloth banner pinned tightly to the pole
export function createFlagMesh3D(faction) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(flagPoleGeo, MATS.timber);
  pole.castShadow = true;
  g.add(pole);

  const finial = new THREE.Mesh(flagFinialGeo, MATS.gold);
  finial.position.y = 1.44;
  g.add(finial);

  const cuffTop = new THREE.Mesh(flagCuffGeo, MATS.gold);
  cuffTop.position.y = 1.33;
  const cuffBot = new THREE.Mesh(flagCuffGeo, MATS.gold);
  cuffBot.position.y = 1.01;
  g.add(cuffTop, cuffBot);

  const banner = new THREE.Mesh(flagBannerGeo, getWavingBannerMaterial(faction));
  banner.position.set(0.028, 1.17, 0);
  banner.castShadow = true;
  g.add(banner);
  g.userData.banner = banner;
  return g;
}

// Lightweight miniature 3D goods meshes shown waiting on flags AND held snugly between villager hands!
const goodGeoCache = {
  log: new THREE.CylinderGeometry(0.065, 0.065, 0.34, 6),
  plank: new THREE.BoxGeometry(0.32, 0.055, 0.14),
  stone: new THREE.DodecahedronGeometry(0.115, 0),
  crate: new THREE.BoxGeometry(0.20, 0.16, 0.20),
  sack: new THREE.SphereGeometry(0.11, 7, 6),
  barrel: new THREE.CylinderGeometry(0.085, 0.08, 0.22, 8),
  bucket: new THREE.CylinderGeometry(0.095, 0.075, 0.18, 8),
  ingot: new THREE.BoxGeometry(0.20, 0.075, 0.10),
  wheat: new THREE.CylinderGeometry(0.04, 0.085, 0.26, 6),
  fish: new THREE.SphereGeometry(0.10, 6, 5),
  meat: new THREE.SphereGeometry(0.105, 7, 6),
  blade: new THREE.BoxGeometry(0.045, 0.28, 0.018),
  shield: new THREE.CylinderGeometry(0.11, 0.10, 0.03, 8),
};
goodGeoCache.log.rotateZ(Math.PI / 2);
goodGeoCache.sack.scale(0.95, 1.18, 0.95);
goodGeoCache.fish.scale(1.4, 0.45, 0.65);
goodGeoCache.meat.scale(1.25, 0.72, 0.85);
goodGeoCache.shield.rotateX(Math.PI / 2);

const goodMatCache = new Map();
function getGoodMat(color, metalness = 0.06, roughness = 0.78) {
  const k = `${color}:${metalness}:${roughness}`;
  if (goodMatCache.has(k)) return goodMatCache.get(k);
  const m = new THREE.MeshStandardMaterial({ color, metalness, roughness });
  goodMatCache.set(k, m);
  return m;
}

export function createGoodMesh3D(goodType) {
  const g = new THREE.Group();
  if (goodType === GOODS.WOOD) {
    const m = getGoodMat('#7a4e2b');
    for (const [y, z] of [[0.065, -0.05], [0.065, 0.05], [0.165, 0]]) {
      const log = new THREE.Mesh(goodGeoCache.log, m);
      log.position.set(0, y, z);
      g.add(log);
    }
  } else if (goodType === GOODS.PLANK) {
    const m = getGoodMat('#bd8a52');
    for (let k = 0; k < 3; k++) {
      const p = new THREE.Mesh(goodGeoCache.plank, m);
      p.position.y = 0.03 + k * 0.06;
      p.rotation.y = k === 1 ? 0.18 : 0;
      g.add(p);
    }
  } else if (goodType === GOODS.STONE) {
    const m = new THREE.Mesh(goodGeoCache.stone, getGoodMat('#9ca3aa', 0.02, 0.88));
    m.position.y = 0.10;
    g.add(m);
  } else if (goodType === GOODS.GRAIN) {
    const m = new THREE.Mesh(goodGeoCache.wheat, getGoodMat('#e5be48', 0.0, 0.85));
    m.position.y = 0.13;
    g.add(m);
  } else if (goodType === GOODS.FLOUR || goodType === GOODS.BREAD || goodType === GOODS.MEAL) {
    const c = goodType === GOODS.FLOUR ? '#eee6d2' : '#c98842';
    const m = new THREE.Mesh(goodGeoCache.sack, getGoodMat(c));
    m.position.y = 0.12;
    g.add(m);
  } else if (goodType === GOODS.WATER) {
    const body = new THREE.Mesh(goodGeoCache.bucket, getGoodMat('#3c8fc4', 0.05, 0.65));
    body.position.y = 0.09;
    const rim = new THREE.Mesh(goodGeoCache.bucket, getGoodMat('#6e4a2b'));
    rim.scale.set(1.04, 0.2, 1.04);
    rim.position.y = 0.02;
    g.add(body, rim);
  } else if (goodType === GOODS.BEER) {
    const m = new THREE.Mesh(goodGeoCache.barrel, getGoodMat('#7b4b25'));
    m.position.y = 0.11;
    g.add(m);
  } else if (goodType === GOODS.FISH) {
    const m = new THREE.Mesh(goodGeoCache.fish, getGoodMat('#70b5d9', 0.25, 0.42));
    m.position.y = 0.08;
    g.add(m);
  } else if (goodType === GOODS.MEAT || goodType === GOODS.PIG) {
    const m = new THREE.Mesh(goodGeoCache.meat, getGoodMat(goodType === GOODS.PIG ? '#e8a29c' : '#b84b44', 0.02, 0.62));
    m.position.y = 0.085;
    g.add(m);
  } else if (goodType === GOODS.SWORD) {
    const bl = new THREE.Mesh(goodGeoCache.blade, getGoodMat('#cbd3dc', 0.85, 0.28));
    bl.position.y = 0.14;
    g.add(bl);
  } else if (goodType === GOODS.SHIELD) {
    const sh = new THREE.Mesh(goodGeoCache.shield, getGoodMat('#4a7cc2', 0.35, 0.55));
    sh.position.y = 0.11;
    g.add(sh);
  } else if (goodType === GOODS.COAL || goodType === GOODS.IRON_ORE || goodType === GOODS.GOLD_ORE) {
    const c = goodType === GOODS.COAL ? '#2b2f34' : goodType === GOODS.GOLD_ORE ? '#d4a635' : '#8a5c44';
    const m = new THREE.Mesh(goodGeoCache.stone, getGoodMat(c, goodType === GOODS.GOLD_ORE ? 0.55 : 0.15, 0.72));
    m.position.y = 0.10;
    g.add(m);
  } else if (goodType === GOODS.GOLD || goodType === GOODS.IRON) {
    const c = goodType === GOODS.GOLD ? '#f0c43c' : '#8b95a0';
    const m = new THREE.Mesh(goodGeoCache.ingot, getGoodMat(c, 0.78, 0.28));
    m.position.y = 0.04;
    g.add(m);
  } else {
    const m = new THREE.Mesh(goodGeoCache.crate, getGoodMat(getCargoColor(goodType)));
    m.position.y = 0.08;
    g.add(m);
  }
  g.traverse((c) => {
    if (c.isMesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return g;
}

// Create stylized articulated 3D miniature villager / soldier / pack donkey
export function createSettlerMesh3D(s) {
  if (s.role === 'donkey' && animalGlbCache.get('donkey')) {
    const rec = animalGlbCache.get('donkey');
    const wrap = new THREE.Group();
    const cloned = SkeletonUtils.clone(rec.root);
    cloned.scale.setScalar(rec.scale);
    cloned.position.y = rec.yOff;
    wrap.add(cloned);

    let anchorParent = cloned;
    cloned.traverse((obj) => {
      if (obj.name === 'CargoAnchor') anchorParent = obj;
      if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; obj.frustumCulled = false; }
    });
    const cargoHolder = new THREE.Group();
    cargoHolder.scale.setScalar(1.0);
    anchorParent.add(cargoHolder);

    let curGood1 = null, curGood2 = null;
    function setCarriedGoods(g1, g2 = null) {
      if (g1 === curGood1 && g2 === curGood2) return;
      curGood1 = g1; curGood2 = g2;
      while (cargoHolder.children.length > 0) cargoHolder.remove(cargoHolder.children[0]);
      if (g1 && g2) {
        const m1 = createGoodMesh3D(g1); m1.scale.setScalar(0.95); m1.position.set(-0.18, 0, 0);
        const m2 = createGoodMesh3D(g2); m2.scale.setScalar(0.95); m2.position.set(0.18, 0, 0);
        cargoHolder.add(m1, m2);
      } else if (g1) {
        const gm = createGoodMesh3D(g1); gm.scale.setScalar(1.08); cargoHolder.add(gm);
      }
    }

    const mixer = new THREE.AnimationMixer(cloned);
    const actions = {};
    for (const clip of rec.clips) actions[clip.name] = mixer.clipAction(clip);
    let currentAnim = null;
    function setAnim(name, timeScale = 1.0) {
      const next = actions[name] || actions.Idle;
      if (!next) return;
      next.timeScale = timeScale;
      if (currentAnim === next) return;
      if (currentAnim) currentAnim.fadeOut(0.16);
      next.reset().fadeIn(0.16).play();
      currentAnim = next;
    }
    setAnim('Idle', 1.0);
    mixer.update(0.016);
    wrap.userData = { isRigged: true, isDonkey: true, mixer, actions, setAnim, setCarriedGood: (g) => setCarriedGoods(g, null), setCarriedGoods, prevX: null, prevZ: null, smoothYaw: null, role: 'donkey' };
    return wrap;
  }

  const isSoldier = s.role === 'soldier';
  const tunicHex = isSoldier
    ? (s.faction === 1 ? '#c83030' : '#2b70d6')
    : (ROLE_COLORS[s.role] || (s.faction === 1 ? '#cc3535' : '#2d78e0'));

  const useFemale = !isSoldier && s.gender === 'female' && skinnedGlbCache.get('villager_female');
  const rigged = useFemale ? skinnedGlbCache.get('villager_female') : skinnedGlbCache.get('villager');
  if (rigged) {
    const wrap = new THREE.Group();
    const cloned = SkeletonUtils.clone(rigged.root);
    const ageScale = s.role === 'child' ? 0.68 : 1.0;
    cloned.scale.setScalar(rigged.scale * ageScale);
    cloned.position.y = rigged.yOff * ageScale;
    wrap.add(cloned);

    // Role -> Blender-authored Acc_* hats & bold visible tools (every worker holds a tool!)
    const showSet = new Set();
    if (isSoldier) {
      showSet.add('Acc_Hat_Helmet');
      showSet.add('Acc_Tool_Sword');
      showSet.add('Acc_Tool_Shield');
    } else if (s.role === 'woodcutter' || s.role === 'butcher' || s.role === 'cook') {
      showSet.add('Acc_Hat_Forester');
      showSet.add('Acc_Tool_Axe');
    } else if (s.role === 'forester' || s.role === 'baker' || s.role === 'miller' || s.role === 'pigbreeder' || s.role === 'donkeybreeder') {
      showSet.add(s.role === 'baker' || s.role === 'miller' ? 'Acc_Hat_Chef' : 'Acc_Hat_Forester');
      showSet.add('Acc_Tool_Shovel');
    } else if (s.role === 'fisher') {
      showSet.add('Acc_Hat_Forester');
      showSet.add('Acc_Tool_Rod');
    } else if (s.role === 'hunter' || s.role === 'scout') {
      showSet.add('Acc_Hat_Forester');
      showSet.add('Acc_Tool_Bow');
    } else if (s.role === 'carpenter') {
      showSet.add('Acc_Hat_Builder');
      showSet.add('Acc_Tool_Saw');
    } else if (s.role === 'stonemason' || s.role === 'miner') {
      showSet.add('Acc_Hat_Builder');
      showSet.add('Acc_Tool_Pickaxe');
    } else if (
      s.role === 'builder' || s.role === 'smith' || s.role === 'toolsmith' ||
      s.role === 'geologist' || s.role === 'smelter' || s.role === 'minter' || s.role === 'brewer'
    ) {
      showSet.add('Acc_Hat_Builder');
      showSet.add('Acc_Tool_Hammer');
    } else if (s.role === 'farmer') {
      showSet.add('Acc_Hat_Straw');
      showSet.add('Acc_Tool_Scythe');
    }

    let cargoAnchor = null;
    const toolMeshes = [];
    const matchedToolNodes = new Set();
    cloned.traverse((obj) => {
      if (/icosphere/i.test(obj.name || '')) {
        obj.visible = false;
        return;
      }
      if (obj.name && obj.name.startsWith('Acc_')) {
        if (obj.name === 'Acc_Cargo_Crate') {
          cargoAnchor = obj;
          obj.visible = true;
          obj.traverse((ch) => {
            if (ch.isMesh) ch.visible = false;
          });
        } else {
          // Strip BOTH Blender (.001) AND glTF multi-material (_1, _2) suffixes so child primitives stay visible!
          const baseName = obj.name.replace(/(\.\d+|_\d+)+$/, '');
          const vis = showSet.has(baseName);
          if (vis) {
            obj.visible = true;
            if (baseName === 'Acc_Tool_Saw' && !obj.userData._sawScaled && (!obj.parent || !obj.parent.name.startsWith('Acc_Tool_Saw'))) {
              obj.scale.multiplyScalar(1.22);
              obj.userData._sawScaled = true;
            }
            if (baseName.startsWith('Acc_Tool_') && !matchedToolNodes.has(obj)) {
              matchedToolNodes.add(obj);
              toolMeshes.push(obj);
            }
            obj.traverse((ch) => {
              ch.visible = true;
              if (ch.isMesh) {
                ch.castShadow = true;
                ch.receiveShadow = true;
                ch.frustumCulled = false;
              }
              if (baseName.startsWith('Acc_Tool_') && ch !== obj && !matchedToolNodes.has(ch)) {
                matchedToolNodes.add(ch);
                toolMeshes.push(ch);
              }
            });
          } else if (!matchedToolNodes.has(obj)) {
            obj.visible = false;
          }
        }
      }
      if (obj.isMesh && obj.visible) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        let changed = false;
        const nextMats = mats.map((m) => {
          if (m && /^MAT_Tunic/i.test(m.name || '')) {
            changed = true;
            return getTintedTunicMaterial(m, tunicHex);
          }
          return m;
        });
        if (changed) {
          obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
        }
      }
    });

    // Dedicated gravity-aligned fishing line + red bobber floating cleanly in front of the fisher!
    let fishingLine = null;
    if (s.role === 'fisher') {
      fishingLine = new THREE.Group();
      fishingLine.position.set(0.18, 0.56, 0.96);
      const line = new THREE.Mesh(
        new THREE.CylinderGeometry(0.005, 0.005, 0.58, 4),
        new THREE.MeshBasicMaterial({ color: '#f2f7ff', transparent: true, opacity: 0.85 })
      );
      line.position.y = -0.29;
      const bobber = new THREE.Mesh(
        new THREE.SphereGeometry(0.036, 7, 5),
        new THREE.MeshBasicMaterial({ color: '#e63c2e' })
      );
      bobber.position.y = -0.58;
      fishingLine.add(line, bobber);
      fishingLine.visible = false;
      wrap.add(fishingLine);
    }

    function setToolVisible(vis) {
      for (const tm of toolMeshes) tm.visible = vis;
    }

    // Attach dynamic cargo holder to Chest-parented Acc_Cargo_Crate anchor (right between both gripping palms!)
    const cargoHolder = new THREE.Group();
    if (cargoAnchor) {
      // Counter-rotate if Blender bone matrix rotated local Y/Z so carried goods sit upright!
      cargoAnchor.add(cargoHolder);
    } else {
      cargoHolder.position.set(0, 0.62, 0.25);
      cloned.add(cargoHolder);
    }

    let curGoodType = null;
    function setCarriedGood(goodType) {
      if (goodType === curGoodType) return;
      curGoodType = goodType;
      while (cargoHolder.children.length > 0) cargoHolder.remove(cargoHolder.children[0]);
      if (!goodType) return;
      const gm = createGoodMesh3D(goodType);
      // Center vertically on palm grip height and size cleanly between the two hands (~0.18m wide in Blender units)
      const box = new THREE.Box3().setFromObject(gm);
      const sz = new THREE.Vector3();
      const ct = new THREE.Vector3();
      box.getSize(sz);
      box.getCenter(ct);
      const maxDim = Math.max(sz.x, sz.y, sz.z, 0.01);
      const fit = goodType === GOODS.WOOD || goodType === GOODS.PLANK ? 0.30 / maxDim : 0.21 / maxDim;
      gm.scale.setScalar(fit);
      gm.position.set(-ct.x * fit, -ct.y * fit, -ct.z * fit);
      cargoHolder.add(gm);
    }

    const mixer = new THREE.AnimationMixer(cloned);
    const actions = {};
    for (const clip of rigged.clips) {
      actions[clip.name] = mixer.clipAction(clip);
    }
    let currentAnim = null;
    function setAnim(name, timeScale = 1.0) {
      const next = actions[name] || actions.Idle;
      if (!next) return;
      next.timeScale = timeScale;
      if (currentAnim === next) return;
      if (currentAnim) currentAnim.fadeOut(0.16);
      next.reset().fadeIn(0.16).play();
      currentAnim = next;
    }
    setAnim('Idle', 1.0);
    // Offset phase slightly per settler and advance 1 tiny tick so newly spawned rigs never flash bind pose!
    if (actions.Walk) actions.Walk.time = (s.id || 1) * 0.23;
    mixer.update(0.016);

    wrap.userData = {
      isRigged: true,
      mixer,
      actions,
      setAnim,
      setCarriedGood,
      setToolVisible,
      fishingLine,
      prevX: null,
      prevZ: null,
      smoothYaw: null,
      role: s.role,
    };
    return wrap;
  }

  const g = new THREE.Group();
  const tunicMat = new THREE.MeshStandardMaterial({ color: tunicHex, roughness: 0.75 });

  // Torso
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.19, 0.42, 8), tunicMat);
  torso.position.y = 0.44;
  torso.castShadow = true;
  g.add(torso);

  // Head + hair cap / soldier helmet
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.155, 10, 8), MATS.skin);
  head.position.y = 0.78;
  head.castShadow = true;
  g.add(head);

  const cap = new THREE.Mesh(
    isSoldier ? new THREE.ConeGeometry(0.175, 0.22, 8) : new THREE.SphereGeometry(0.16, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.55),
    isSoldier ? MATS.iron : MATS.hair
  );
  cap.position.y = isSoldier ? 0.90 : 0.80;
  g.add(cap);

  // Two swinging legs
  const legGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.28, 6);
  legGeo.translate(0, -0.14, 0);
  const legL = new THREE.Mesh(legGeo, MATS.boots);
  legL.position.set(-0.075, 0.26, 0);
  const legR = new THREE.Mesh(legGeo, MATS.boots);
  legR.position.set(0.075, 0.26, 0);
  g.add(legL, legR);

  // Two swinging arms
  const armGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.26, 6);
  armGeo.translate(0, -0.12, 0);
  const armL = new THREE.Mesh(armGeo, tunicMat);
  armL.position.set(-0.18, 0.58, 0);
  const armR = new THREE.Mesh(armGeo, tunicMat);
  armR.position.set(0.18, 0.58, 0);
  g.add(armL, armR);

  // Tiny held fishing rod / sword preview mesh toggled by role/state
  const cargo = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.20, 0.24), MATS.timberLight);
  cargo.position.set(0, 0.50, 0.26);
  cargo.visible = false;
  g.add(cargo);

  g.userData = { legL, legR, armL, armR, cargo, role: s.role };
  return g;
}

function createFoliageTexture(darkHex, midHex, lightHex) {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = midHex;
  ctx.fillRect(0, 0, s, s);
  let seed = 1337;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 320; i++) {
    const x = rnd() * s, y = rnd() * s;
    const rx = 4 + rnd() * 7, ry = 3 + rnd() * 5;
    ctx.fillStyle = rnd() < 0.35 ? darkHex : rnd() < 0.72 ? midHex : lightHex;
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

function createGroundCardTexture(kind) {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, s, s);
  let seed = kind === 'flowers' ? 6007 : kind === 'flowers_blue' ? 7127 : kind === 'flowers_warm' ? 8231 : kind === 'clover' ? 4919 : kind === 'tall_grass' ? 5581 : 3191;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  if (kind === 'tall_grass') {
    // Tall graceful wild-meadow stalks & feathery golden-green seed plumes
    for (let i = 0; i < 24; i++) {
      const bx = 48 + rnd() * 160;
      const h = 115 + rnd() * 118;
      const lean = (bx - 128) * 0.48 + (rnd() - 0.5) * 58;
      const tx = bx + lean;
      const ty = 250 - h;
      const wBase = 5.5 + rnd() * 4.2;
      const isGolden = rnd() < 0.42;
      const grad = ctx.createLinearGradient(bx, 250, tx, ty);
      grad.addColorStop(0.0, '#366f22');
      grad.addColorStop(0.55, isGolden ? '#7fb23a' : '#58a432');
      grad.addColorStop(1.0, isGolden ? '#e6d85a' : '#a6e056');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - wBase * 0.5, 250);
      ctx.quadraticCurveTo((bx + tx) * 0.5 - wBase * 0.25, 250 - h * 0.55, tx, ty);
      ctx.quadraticCurveTo((bx + tx) * 0.5 + wBase * 0.25, 250 - h * 0.55, bx + wBase * 0.5, 250);
      ctx.closePath();
      ctx.fill();
      if (isGolden && h > 165) {
        ctx.fillStyle = 'rgba(242, 224, 108, 0.90)';
        ctx.beginPath();
        ctx.ellipse(tx, ty + 8, 5.5, 16, lean * 0.006, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  if (kind === 'clover') {
    // Lush low rounded 3-leaf clover cluster + short tender spring shoots
    for (let i = 0; i < 18; i++) {
      const bx = 56 + rnd() * 144;
      const h = 42 + rnd() * 58;
      const lean = (bx - 128) * 0.42 + (rnd() - 0.5) * 32;
      const grad = ctx.createLinearGradient(bx, 248, bx + lean, 248 - h);
      grad.addColorStop(0.0, '#2d6d24');
      grad.addColorStop(1.0, '#78c448');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - 3.5, 248);
      ctx.quadraticCurveTo(bx + lean * 0.4, 248 - h * 0.5, bx + lean, 248 - h);
      ctx.quadraticCurveTo(bx + lean * 0.4 + 3.5, 248 - h * 0.5, bx + 3.5, 248);
      ctx.closePath();
      ctx.fill();
    }
    for (let i = 0; i < 7; i++) {
      const lx = 48 + rnd() * 160;
      const ly = 132 + rnd() * 76;
      const r = 13 + rnd() * 8;
      for (let p = 0; p < 3; p++) {
        const a = (p / 3) * Math.PI * 2 + rnd() * 0.4;
        ctx.fillStyle = p % 2 === 0 ? '#408f34' : '#56aa42';
        ctx.beginPath();
        ctx.ellipse(lx + Math.cos(a) * (r * 0.65), ly + Math.sin(a) * (r * 0.55), r * 0.72, r * 0.62, a, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#92d85a';
        ctx.beginPath();
        ctx.arc(lx + Math.cos(a) * (r * 0.55) - 2, ly + Math.sin(a) * (r * 0.45) - 2, r * 0.25, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  const isFlower = kind === 'flowers' || kind === 'flowers_blue' || kind === 'flowers_warm';
  // Soft feathery sunlit tapered meadow grass blades (matches painterly diorama lawn — zero harsh sticks!)
  const bladeCnt = isFlower ? 28 : 34;
  for (let i = 0; i < bladeCnt; i++) {
    const bx = 56 + rnd() * 144;
    const h = isFlower ? (72 + rnd() * 98) : (64 + rnd() * 108);
    const lean = (bx - 128) * 0.58 + (rnd() - 0.5) * 44;
    const tx = bx + lean;
    const ty = 248 - h;
    const wBase = 6.0 + rnd() * 4.5;
    const grad = ctx.createLinearGradient(bx, 248, tx, ty);
    grad.addColorStop(0.0, '#468627');
    grad.addColorStop(0.55, rnd() < 0.5 ? '#6ea63a' : '#79b240');
    grad.addColorStop(1.0, '#a4da58');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx - wBase * 0.5, 248);
    ctx.quadraticCurveTo((bx + tx) * 0.5 - wBase * 0.25, 248 - h * 0.52, tx, ty);
    ctx.quadraticCurveTo((bx + tx) * 0.5 + wBase * 0.25, 248 - h * 0.52, bx + wBase * 0.5, 248);
    ctx.closePath();
    ctx.fill();
  }
  if (kind === 'flowers') {
    for (let i = 0; i < 6; i++) {
      const fx = 52 + rnd() * 152;
      const fy = 64 + rnd() * 88;
      const yellow = i % 3 === 0;
      const petalCol = yellow ? '#f8dc48' : '#fffdf5';
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2 + rnd() * 0.3;
        ctx.fillStyle = petalCol;
        ctx.beginPath();
        ctx.ellipse(fx + Math.cos(a) * 11, fy + Math.sin(a) * 11, 8.5, 6.2, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = yellow ? '#d98a1c' : '#efc032';
      ctx.beginPath();
      ctx.arc(fx, fy, 6.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'flowers_blue') {
    // Cheerful sky-blue cornflowers/bluebells echoing HQ's blue roofs + tiny white baby's-breath dots
    for (let i = 0; i < 7; i++) {
      const fx = 48 + rnd() * 160;
      const fy = 62 + rnd() * 94;
      const isTiny = i >= 5;
      if (isTiny) {
        ctx.fillStyle = '#fffdf8';
        ctx.beginPath(); ctx.arc(fx, fy, 6.5, 0, Math.PI * 2); ctx.fill();
        continue;
      }
      const petalCol = i % 2 === 0 ? '#5ba8f7' : '#7ec2ff';
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2 + rnd() * 0.3;
        ctx.fillStyle = petalCol;
        ctx.beginPath();
        ctx.ellipse(fx + Math.cos(a) * 11.5, fy + Math.sin(a) * 11.5, 8.8, 6.0, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffe26a';
      ctx.beginPath(); ctx.arc(fx, fy, 5.8, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === 'flowers_warm') {
    // Happy coral-orange poppies, soft lavender blooms & sunny yellow buds
    for (let i = 0; i < 6; i++) {
      const fx = 50 + rnd() * 156;
      const fy = 64 + rnd() * 90;
      const mod = i % 3;
      const petalCol = mod === 0 ? '#f26d52' : mod === 1 ? '#c68ef2' : '#f8dc48';
      const centerCol = mod === 0 ? '#4d2c1c' : mod === 1 ? '#ffe57a' : '#d98a1c';
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2 + rnd() * 0.3;
        ctx.fillStyle = petalCol;
        ctx.beginPath();
        ctx.ellipse(fx + Math.cos(a) * 11, fy + Math.sin(a) * 11, 8.6, 6.4, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = centerCol;
      ctx.beginPath(); ctx.arc(fx, fy, 5.8, 0, Math.PI * 2); ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createToadstoolTexture() {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#c43628';
  ctx.fillRect(0, 0, s, s);
  let seed = 883;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 42; i++) {
    ctx.fillStyle = rnd() < 0.7 ? 'rgba(248,240,224,0.88)' : 'rgba(130,28,20,0.35)';
    ctx.beginPath(); ctx.arc(rnd() * s, rnd() * s, 3 + rnd() * 5.5, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBarkOrRockTexture(kind) {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = kind === 'bark' ? '#614025' : '#8b9096';
  ctx.fillRect(0, 0, s, s);
  let seed = kind === 'bark' ? 519 : 733;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  if (kind === 'bark') {
    for (let i = 0; i < 160; i++) {
      ctx.strokeStyle = rnd() < 0.5 ? 'rgba(42,26,14,0.45)' : 'rgba(132,94,58,0.35)';
      ctx.lineWidth = 1.5 + rnd() * 2.5;
      const x = rnd() * s;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (rnd() - 0.5) * 6, s); ctx.stroke();
    }
  } else {
    for (let i = 0; i < 240; i++) {
      const v = 96 + Math.floor(rnd() * 88);
      ctx.fillStyle = `rgba(${v},${v},${v - 4},0.42)`;
      ctx.beginPath(); ctx.arc(rnd() * s, rnd() * s, 1.5 + rnd() * 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function getCargoColor(goodType) {
  if (goodType === GOODS.WOOD || goodType === GOODS.PLANK) return '#9b6c3e';
  if (goodType === GOODS.STONE) return '#9ca2a8';
  if (goodType === GOODS.GRAIN || goodType === GOODS.GOLD) return '#e5c14b';
  if (goodType === GOODS.FISH || goodType === GOODS.WATER) return '#56b1df';
  if (goodType === GOODS.COAL) return '#2f3439';
  return '#d6c6a5';
}
