// GLB-first 3D asset loader + cohesive stylized miniature-diorama fallback meshes.
// Drop any exported Blender .glb into v2/assets/models/<key>.glb and it automatically replaces the fallback!
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { OBJECT_TYPE, GOODS } from './constants.js';
import { hashInt } from './worldMath.js';

const MODEL_VERSION = '10';
const glbCache = new Map(); // key -> THREE.Group | null
const skinnedGlbCache = new Map(); // key -> { root, clips, scale, yOff } | null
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

// Attempt to load optional Tripo/Blender .glb (supports EXT_meshopt_compression natively!)
export async function tryLoadGlb(key, targetHeight = 2.4, opts = {}) {
  if (glbCache.has(key)) return glbCache.get(key);
  const url = `${MODELS_BASE_URL}${key}.glb?v=${MODEL_VERSION}`;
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
  headquarters:   { height: 4.55, rotY: SE_FACING, backOffset: 0.95, sideOffset: -0.35 },
  woodcutter:     { height: 2.35, rotY: TRIPO_SE_ROT },
  forester:       { height: 2.35, rotY: TRIPO_SE_ROT },
  quarry:         { height: 2.15, rotY: TRIPO_SE_ROT },
  well:           { height: 1.85, rotY: TRIPO_SE_ROT },
  fishery:        { height: 2.25, rotY: TRIPO_SE_ROT },
  hunter:         { height: 2.25, rotY: TRIPO_SE_ROT },
  barbecue:       { height: 2.10, rotY: TRIPO_SE_ROT },
  barracks:       { height: 2.65, rotY: TRIPO_SE_ROT },
  house:          { height: 2.25, rotY: TRIPO_SE_ROT },
  storehouse:     { height: 3.10, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  sawmill:        { height: 2.75, rotY: TRIPO_SE_ROT },
  mill:           { height: 3.70, rotY: TRIPO_SE_ROT },
  bakery:         { height: 2.70, rotY: TRIPO_SE_ROT },
  brewery:        { height: 2.75, rotY: TRIPO_SE_ROT },
  slaughterhouse: { height: 2.65, rotY: TRIPO_SE_ROT },
  smelter:        { height: 2.85, rotY: TRIPO_SE_ROT },
  armory:         { height: 2.75, rotY: TRIPO_SE_ROT },
  metalworks:     { height: 2.70, rotY: TRIPO_SE_ROT },
  mint:           { height: 2.85, rotY: TRIPO_SE_ROT },
  school:         { height: 2.95, rotY: TRIPO_SE_ROT },
  guardhouse:     { height: 2.95, rotY: TRIPO_SE_ROT },
  watchtower:     { height: 3.75, rotY: TRIPO_SE_ROT },
  farm:           { height: 3.45, rotY: TRIPO_SE_ROT, backOffset: 0.40 },
  pigfarm:        { height: 3.15, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  donkeyfarm:     { height: 3.15, rotY: TRIPO_SE_ROT, backOffset: 0.35 },
  fortress:       { height: 4.05, rotY: TRIPO_SE_ROT, backOffset: 0.45 },
  coal_mine:      { height: 2.30, rotY: TRIPO_SE_ROT },
  iron_mine:      { height: 2.30, rotY: TRIPO_SE_ROT },
  gold_mine:      { height: 2.30, rotY: TRIPO_SE_ROT },
  granite_mine:   { height: 2.30, rotY: TRIPO_SE_ROT },
};

export async function preloadBuildingGlbs(keys = Object.keys(BUILDING_MODEL_SPECS)) {
  const chunkSize = 4;
  for (let i = 0; i < keys.length; i += chunkSize) {
    const chunk = keys.slice(i, i + chunkSize);
    await Promise.allSettled(chunk.map((k) => {
      const spec = BUILDING_MODEL_SPECS[k] || { height: 2.4 };
      return tryLoadGlb(k, spec.height, spec);
    }));
  }
}

// Load a rigged/animated Blender .glb (with NLA animation clips) for SkeletonUtils instancing!
export async function tryLoadSkinnedGlb(key, targetHeight = 0.98) {
  if (skinnedGlbCache.has(key)) return skinnedGlbCache.get(key);
  const url = `${MODELS_BASE_URL}${key}.glb?v=${MODEL_VERSION}`;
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

export function createBuildingMesh3D(type, state = 'active', progress = 1) {
  const glb = state === 'active' ? getLoadedGlbClone(type) : null;
  if (glb) return glb;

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
  return g;
}

// Build GPU-instanced stylized 3D diorama forest, bushes & granite quarry formations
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
    berries: [],
    granite: [],
  };

  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const i = map.idx(x, y);
      const obj = map.objectType[i];
      if (obj === OBJECT_TYPE.NONE) continue;
      const stage = map.objectStage[i] || 3;
      const h = hashInt(i);
      const scaleVar = 0.86 + (((h >>> 8) & 255) / 255) * 0.28;
      const jx = (((h & 255) / 255) * 2 - 1) * 0.24;
      const jz = ((((h >>> 16) & 255) / 255) * 2 - 1) * 0.20;
      const rot = ((h >>> 4) / 268435455) * Math.PI * 2;
      const item = { x, y, i, stage, scaleVar, jx, jz, rot, h };

      if (obj === OBJECT_TYPE.TREE_PINE || obj === OBJECT_TYPE.TREE_CYPRESS) buckets.pine.push(item);
      else if (obj === OBJECT_TYPE.TREE_OAK) buckets.oak.push(item);
      else if (obj === OBJECT_TYPE.TREE_BIRCH) buckets.birch.push(item);
      else if (obj === OBJECT_TYPE.TREE_AUTUMN) buckets.autumn.push(item);
      else if (obj === OBJECT_TYPE.TREE_PALM) buckets.palm.push(item);
      else if (obj === OBJECT_TYPE.BUSH) {
        if ((h % 100) < 35) buckets.bushAut.push(item);
        else buckets.bush.push(item);
      } else if (obj === OBJECT_TYPE.BERRIES) buckets.berries.push(item);
      else if (obj === OBJECT_TYPE.GRANITE) buckets.granite.push(item);
    }
  }

  return { group, buckets };
}

export function populateNatureMeshes(map, buckets, gridTo3DFn) {
  const group = new THREE.Group();
  const dummy = new THREE.Object3D();

  // Shared tree trunk & sculpted cone/sphere geometries
  const trunkGeo = new THREE.CylinderGeometry(0.11, 0.19, 0.85, 7);
  trunkGeo.translate(0, 0.42, 0);
  const pineC1 = new THREE.ConeGeometry(0.76, 1.15, 8); pineC1.translate(0, 1.05, 0);
  const pineC2 = new THREE.ConeGeometry(0.58, 1.05, 8); pineC2.translate(0, 1.72, 0);
  const pineC3 = new THREE.ConeGeometry(0.36, 0.85, 8); pineC3.translate(0, 2.32, 0);

  if (buckets.pine.length > 0) {
    const n = buckets.pine.length;
    const tInst = new THREE.InstancedMesh(trunkGeo, MATS.trunk, n);
    const c1 = new THREE.InstancedMesh(pineC1, MATS.pineFoliage, n);
    const c2 = new THREE.InstancedMesh(pineC2, MATS.pineFoliage, n);
    const c3 = new THREE.InstancedMesh(pineC3, MATS.pineTop, n);
    buckets.pine.forEach((it, idx) => {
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
    for (const m of [tInst, c1, c2, c3]) { m.castShadow = true; m.receiveShadow = true; group.add(m); }
  }

  // Broad sculpted multi-puff deciduous trees (Oak, Sunlit Lime Birch, Warm Autumn)
  const decCluster = (items, foliageMat, heightMul = 1.0, spread = 1.0) => {
    if (!items.length) return;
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
    tInst.castShadow = true; tInst.receiveShadow = true; group.add(tInst);
    puffInsts.forEach((m) => { m.castShadow = true; m.receiveShadow = true; group.add(m); });
  };

  decCluster(buckets.oak, MATS.oakFoliage, 0.96, 1.12);
  decCluster(buckets.birch, MATS.birchFoliage, 1.16, 0.94);
  decCluster(buckets.autumn, MATS.autumnFoliage, 1.02, 1.06);

  // Coastal palms
  if (buckets.palm.length > 0) {
    const n = buckets.palm.length;
    const pTrunk = new THREE.CylinderGeometry(0.08, 0.14, 1.9, 6);
    pTrunk.translate(0, 0.95, 0);
    const frond = new THREE.ConeGeometry(0.85, 0.35, 6);
    frond.translate(0, 1.95, 0);
    const tInst = new THREE.InstancedMesh(pTrunk, MATS.trunk, n);
    const fInst = new THREE.InstancedMesh(frond, MATS.palmFoliage, n);
    buckets.palm.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = it.scaleVar;
      dummy.position.set(p.x + it.jx, p.y - 0.04, p.z + it.jz);
      dummy.rotation.set(0.08, it.rot, 0.06);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      tInst.setMatrixAt(idx, dummy.matrix);
      fInst.setMatrixAt(idx, dummy.matrix);
    });
    tInst.castShadow = true; fInst.castShadow = true;
    group.add(tInst, fInst);
  }

  // Sculpted multi-mound woodland bushes
  const bushGeo = new THREE.DodecahedronGeometry(0.36, 1);
  const addBushes = (items, mat, withBerries = false) => {
    if (!items.length) return;
    const n = items.length;
    const b1 = new THREE.InstancedMesh(bushGeo, mat, n);
    const b2 = new THREE.InstancedMesh(bushGeo, mat, n);
    const b3 = withBerries ? new THREE.InstancedMesh(new THREE.SphereGeometry(0.065, 6, 6), MATS.berryRed, n * 3) : null;
    items.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const s = it.scaleVar * 0.92;
      dummy.position.set(p.x + it.jx, p.y + 0.14 * s, p.z + it.jz);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(1.25 * s, 0.85 * s, 1.05 * s);
      dummy.updateMatrix();
      b1.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(p.x + it.jx + 0.24 * s, p.y + 0.11 * s, p.z + it.jz + 0.12 * s);
      dummy.scale.set(0.88 * s, 0.72 * s, 0.85 * s);
      dummy.updateMatrix();
      b2.setMatrixAt(idx, dummy.matrix);

      if (b3) {
        const offs = [[-0.18, 0.34, 0.18], [0.12, 0.38, 0.10], [0.28, 0.28, 0.22]];
        offs.forEach(([ox, oy, oz], k) => {
          dummy.position.set(p.x + it.jx + ox * s, p.y + oy * s, p.z + it.jz + oz * s);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          b3.setMatrixAt(idx * 3 + k, dummy.matrix);
        });
      }
    });
    b1.castShadow = true; b1.receiveShadow = true; group.add(b1);
    b2.castShadow = true; b2.receiveShadow = true; group.add(b2);
    if (b3) group.add(b3);
  };
  addBushes(buckets.bush, MATS.bushGreen, false);
  addBushes(buckets.bushAut, MATS.bushAutumn, false);
  addBushes(buckets.berries, MATS.bushGreen, true);

  // Clustered faceted 3D Granite Quarry Outcrops (scaled directly by remaining stage 1..6!)
  if (buckets.granite.length > 0) {
    const n = buckets.granite.length;
    const peakGeo = new THREE.DodecahedronGeometry(0.82, 0);
    peakGeo.scale(1.0, 1.38, 0.92);
    const sideGeo = new THREE.DodecahedronGeometry(0.56, 0);
    sideGeo.scale(1.05, 0.95, 1.0);
    const m1 = new THREE.InstancedMesh(peakGeo, MATS.granite, n);
    const m2 = new THREE.InstancedMesh(sideGeo, MATS.graniteDark, n);
    buckets.granite.forEach((it, idx) => {
      const p = gridTo3DFn(map, it.x, it.y);
      const stScale = 0.36 + (Math.max(1, it.stage) / 6) * 0.78;
      dummy.position.set(p.x, p.y + 0.38 * stScale, p.z);
      dummy.rotation.set(0.08, it.rot, -0.05);
      dummy.scale.setScalar(stScale * it.scaleVar);
      dummy.updateMatrix();
      m1.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(p.x + 0.44 * stScale, p.y + 0.22 * stScale, p.z + 0.28 * stScale);
      dummy.rotation.set(-0.1, it.rot + 1.2, 0.12);
      dummy.scale.setScalar(stScale * 0.92);
      dummy.updateMatrix();
      m2.setMatrixAt(idx, dummy.matrix);
    });
    m1.castShadow = true; m1.receiveShadow = true; group.add(m1);
    m2.castShadow = true; m2.receiveShadow = true; group.add(m2);
  }

  return group;
}

// Create an animated 3D flag with waving cloth banner
export function createFlagMesh3D(faction) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.042, 1.35, 6), MATS.timber);
  pole.position.y = 0.675;
  pole.castShadow = true;
  g.add(pole);

  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.058, 6, 6), MATS.gold);
  finial.position.y = 1.38;
  g.add(finial);

  const col = faction === 1 ? '#d93832' : '#2d7be8';
  const bannerMat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, side: THREE.DoubleSide });
  const banner = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.34, 0.035), bannerMat);
  banner.position.set(0.28, 1.15, 0);
  banner.castShadow = true;
  g.add(banner);
  g.userData.banner = banner;
  return g;
}

// Create stylized articulated 3D miniature villager / soldier (rigged Blender GLB when loaded, else procedural fallback!)
export function createSettlerMesh3D(s) {
  const isSoldier = s.role === 'soldier';
  const tunicHex = isSoldier
    ? (s.faction === 1 ? '#c83030' : '#2b70d6')
    : (ROLE_COLORS[s.role] || (s.faction === 1 ? '#cc3535' : '#2d78e0'));

  const rigged = skinnedGlbCache.get('villager');
  if (rigged) {
    const wrap = new THREE.Group();
    const cloned = SkeletonUtils.clone(rigged.root);
    cloned.scale.setScalar(rigged.scale);
    cloned.position.y = rigged.yOff;
    wrap.add(cloned);

    // Role -> hat/tool visibility mapping matching Blender Acc_* bone-parented props
    const showSet = new Set();
    if (isSoldier) {
      showSet.add('Acc_Hat_Helmet');
      showSet.add('Acc_Tool_Sword');
      showSet.add('Acc_Tool_Shield');
    } else if (s.role === 'woodcutter') {
      showSet.add('Acc_Hat_Forester');
      showSet.add('Acc_Tool_Axe');
    } else if (s.role === 'forester' || s.role === 'hunter' || s.role === 'scout') {
      showSet.add('Acc_Hat_Forester');
    } else if (s.role === 'builder' || s.role === 'carpenter' || s.role === 'smith' || s.role === 'stonemason' || s.role === 'smelter') {
      showSet.add('Acc_Hat_Builder');
      showSet.add('Acc_Tool_Hammer');
    } else if (s.role === 'farmer') {
      showSet.add('Acc_Hat_Straw');
    } else if (s.role === 'baker' || s.role === 'miller') {
      showSet.add('Acc_Hat_Chef');
    }

    let cargoMesh = null;
    let toolMesh = null;
    cloned.traverse((obj) => {
      // Hide/show Acc_* prop containers (Blender exports multi-material props as Group or Mesh!)
      if (obj.name && obj.name.startsWith('Acc_')) {
        if (obj.name === 'Acc_Cargo_Crate') {
          cargoMesh = obj;
          obj.visible = false;
        } else {
          const vis = showSet.has(obj.name);
          obj.visible = vis;
          if (vis && obj.name.startsWith('Acc_Tool_')) toolMesh = obj;
        }
      }
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        let changed = false;
        const nextMats = mats.map((m) => {
          if (m && m.name === 'MAT_Tunic') {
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
    // Offset phase slightly per settler so they never march in robotic unison!
    if (actions.Walk) actions.Walk.time = (s.id || 1) * 0.23;

    wrap.userData = {
      isRigged: true,
      mixer,
      actions,
      setAnim,
      cargoMesh,
      toolMesh,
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

export function getCargoColor(goodType) {
  if (goodType === GOODS.WOOD || goodType === GOODS.PLANK) return '#9b6c3e';
  if (goodType === GOODS.STONE) return '#9ca2a8';
  if (goodType === GOODS.GRAIN || goodType === GOODS.GOLD) return '#e5c14b';
  if (goodType === GOODS.FISH || goodType === GOODS.WATER) return '#56b1df';
  if (goodType === GOODS.COAL) return '#2f3439';
  return '#d6c6a5';
}
