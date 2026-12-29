// High-resolution continuous 3D diorama terrain, animated ocean shader, draped roads & borders.
import * as THREE from 'three';
import { TERRAIN, getNeighbors } from './constants.js';
import { ELEV_Y, WATER_LEVEL, CELL_X, CELL_Z, getMapOrigin, gridTo3D, worldToGridFloat, sampleElevationGrid } from './worldMath.js';

const BIOME_COLORS = {
  [TERRAIN.DEEP_WATER]: new THREE.Color('#1d5678'),
  [TERRAIN.WATER]: new THREE.Color('#347c96'),
  [TERRAIN.SAND]: new THREE.Color('#dcc68b'),
  [TERRAIN.GRASS]: new THREE.Color('#5f9139'),
  [TERRAIN.MEADOW]: new THREE.Color('#73a443'),
  [TERRAIN.HIGHLAND]: new THREE.Color('#5b8142'),
  [TERRAIN.MOUNTAIN]: new THREE.Color('#8c9198'),
  [TERRAIN.SNOW]: new THREE.Color('#e9eff4'),
  [TERRAIN.SWAMP]: new THREE.Color('#4f6440'),
  [TERRAIN.DESERT]: new THREE.Color('#d8b874'),
  [TERRAIN.DRYLAND]: new THREE.Color('#9ea055'),
};

function createTerrainDetailTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e8e8e8';
  ctx.fillRect(0, 0, size, size);

  // Subtle organic painterly mottling + micro grass blades for rich matte surface breakup
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 3 + rand() * 14;
    const v = Math.round(212 + rand() * 43);
    ctx.fillStyle = `rgba(${v},${v},${v},0.16)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 1600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const v = Math.round(188 + rand() * 64);
    ctx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    ctx.fillRect(x, y, 2, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function sampleBiomeColor(map, gx, gy, elev, outColor) {
  const fx = Math.max(0, Math.min(map.width - 1.001, gx));
  const fy = Math.max(0, Math.min(map.height - 1.001, gy));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;

  const c00 = BIOME_COLORS[map.terrain[map.idx(x0, y0)]] || BIOME_COLORS[TERRAIN.GRASS];
  const c10 = BIOME_COLORS[map.terrain[map.idx(x1, y0)]] || BIOME_COLORS[TERRAIN.GRASS];
  const c01 = BIOME_COLORS[map.terrain[map.idx(x0, y1)]] || BIOME_COLORS[TERRAIN.GRASS];
  const c11 = BIOME_COLORS[map.terrain[map.idx(x1, y1)]] || BIOME_COLORS[TERRAIN.GRASS];

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  let r = c00.r * w00 + c10.r * w10 + c01.r * w01 + c11.r * w11;
  let g = c00.g * w00 + c10.g * w10 + c01.g * w01 + c11.g * w11;
  let b = c00.b * w00 + c10.b * w10 + c01.b * w01 + c11.b * w11;

  // Natural subtle organic grass/soil noise + coastal sand darkening + alpine height brightening
  const n = Math.sin(gx * 0.72 + gy * 0.43) * 0.025 + Math.cos(gx * 1.65 - gy * 1.18) * 0.018;
  r += n * 0.8;
  g += n * 1.05;
  b += n * 0.4;

  // Wet darkened shoreline band right along water level
  const hWorld = elev * ELEV_Y;
  if (hWorld > WATER_LEVEL - 0.14 && hWorld < WATER_LEVEL + 0.16) {
    const wet = 1 - Math.abs(hWorld - WATER_LEVEL) / 0.16;
    const darken = 1 - Math.max(0, wet) * 0.22;
    r *= darken; g *= darken; b *= darken;
  }

  // Slight warm sunlit ridge lift on rolling hills
  const ridge = Math.max(0, Math.min(0.10, (elev - 2.2) * 0.028));
  outColor.setRGB(
    Math.max(0, Math.min(1, r + ridge * 0.7)),
    Math.max(0, Math.min(1, g + ridge * 0.85)),
    Math.max(0, Math.min(1, b + ridge * 0.55))
  );
}

export function buildTerrain3D(map) {
  const { ox, oz } = getMapOrigin(map);
  const segX = Math.max(32, (map.width - 1) * 2);
  const segZ = Math.max(32, (map.height - 1) * 2);
  const worldW = (map.width + 0.5) * CELL_X;
  const worldD = (map.height - 1) * CELL_Z;

  const geo = new THREE.PlaneGeometry(worldW, worldD, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const wx = posAttr.getX(i);
    const wz = posAttr.getZ(i);
    const { gx, gy } = worldToGridFloat(map, wx, wz);
    const elev = sampleElevationGrid(map, gx, gy);
    let y = elev * ELEV_Y;
    // Slight smooth seabed slope so underwater shore depth tints naturally
    if (y < WATER_LEVEL - 0.05) {
      y = Math.min(y, WATER_LEVEL - 0.26 - Math.max(0, WATER_LEVEL - y) * 0.45);
    }
    posAttr.setY(i, y);

    sampleBiomeColor(map, gx, gy, elev, tmpCol);
    colors[i * 3] = tmpCol.r;
    colors[i * 3 + 1] = tmpCol.g;
    colors[i * 3 + 2] = tmpCol.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  // Subtle slope-driven rock blending on steep hillsides for natural geological texture
  const normAttr = geo.attributes.normal;
  const rockCol = new THREE.Color('#7f8387');
  for (let i = 0; i < posAttr.count; i++) {
    const ny = normAttr.getY(i);
    const y = posAttr.getY(i);
    if (y > WATER_LEVEL + 0.35 && ny < 0.88) {
      const rockMix = Math.min(0.65, ((0.88 - ny) / 0.28) * 0.72);
      colors[i * 3] = colors[i * 3] * (1 - rockMix) + rockCol.r * rockMix;
      colors[i * 3 + 1] = colors[i * 3 + 1] * (1 - rockMix) + rockCol.g * rockMix;
      colors[i * 3 + 2] = colors[i * 3 + 2] * (1 - rockMix) + rockCol.b * rockMix;
    }
  }
  geo.attributes.color.needsUpdate = true;

  const detailTex = createTerrainDetailTexture();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: detailTex,
    roughness: 0.92,
    metalness: 0.02,
  });

  const terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = true;
  terrainMesh.name = 'terrain';

  // Animated 3D Water Shader with turquoise shallow shore, deep ocean, foam rings & warm sun glints
  const waterGeo = new THREE.PlaneGeometry(worldW + 110, worldD + 110, 64, 64);
  waterGeo.rotateX(-Math.PI / 2);

  // Bake coarse shore-height texture so water shader knows exact depth/coastline foam
  const depthSize = 128;
  const depthData = new Uint8Array(depthSize * depthSize * 4);
  for (let py = 0; py < depthSize; py++) {
    const wz = ((py / (depthSize - 1)) - 0.5) * worldD;
    for (let px = 0; px < depthSize; px++) {
      const wx = ((px / (depthSize - 1)) - 0.5) * worldW;
      const { gx, gy } = worldToGridFloat(map, wx, wz);
      const h = sampleElevationGrid(map, gx, gy) * ELEV_Y;
      // 0 = deep ocean, 128 = waterline, 255 = high land
      const enc = Math.max(0, Math.min(255, Math.round(128 + (h - WATER_LEVEL) * 140)));
      const di = (py * depthSize + px) * 4;
      depthData[di] = enc;
      depthData[di + 1] = enc;
      depthData[di + 2] = enc;
      depthData[di + 3] = 255;
    }
  }
  const depthTex = new THREE.DataTexture(depthData, depthSize, depthSize, THREE.RGBAFormat);
  depthTex.magFilter = THREE.LinearFilter;
  depthTex.minFilter = THREE.LinearFilter;
  depthTex.needsUpdate = true;

  const waterUniforms = {
    uTime: { value: 0 },
    uDepthMap: { value: depthTex },
    uMapSize: { value: new THREE.Vector2(worldW, worldD) },
    uSunDir: { value: new THREE.Vector3(-0.52, 0.72, 0.45).normalize() },
  };

  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w1 = sin(wp.x * 0.42 + uTime * 1.15) * cos(wp.z * 0.36 + uTime * 0.85);
        float w2 = sin(wp.x * 0.95 - wp.z * 0.68 + uTime * 1.55) * 0.45;
        wp.y += (w1 + w2) * 0.032;
        vWorldPos = wp.xyz;
        vWave = w1 + w2;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uDepthMap;
      uniform vec2 uMapSize;
      uniform vec3 uSunDir;
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        vec2 uv = (vWorldPos.xz / uMapSize) + 0.5;
        float encoded = 0.0;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
          encoded = texture2D(uDepthMap, uv).r;
        }
        float shoreDist = (encoded - 0.5) * 1.85; // ~0 right at waterline, negative in ocean
        float shallow = smoothstep(-0.95, 0.02, shoreDist);

        vec3 deepCol = vec3(0.08, 0.32, 0.50);
        vec3 shallowCol = vec3(0.18, 0.62, 0.68);
        vec3 col = mix(deepCol, shallowCol, shallow);

        // Dual animated water caustic ripple lines
        float r1 = sin(vWorldPos.x * 1.35 + uTime * 1.2 + vWorldPos.z * 0.65);
        float r2 = cos(vWorldPos.z * 1.55 - uTime * 0.95 + vWorldPos.x * 0.52);
        float shimmer = smoothstep(0.68, 1.0, (r1 * r2) * 0.5 + 0.5);
        col += vec3(0.22, 0.30, 0.34) * shimmer * 0.35;

        // Animated shoreline foam ring
        float foamBand = smoothstep(-0.18, 0.02, shoreDist) * (1.0 - smoothstep(0.03, 0.14, shoreDist));
        float foamWave = 0.6 + 0.4 * sin(shoreDist * 38.0 - uTime * 2.4 + vWorldPos.x * 0.8);
        col = mix(col, vec3(0.92, 0.97, 1.0), clamp(foamBand * foamWave * 0.72, 0.0, 0.85));

        // Subtle warm golden sun specular glint on wave crests
        vec3 nrm = normalize(vec3(cos(vWorldPos.x * 0.8 + uTime) * 0.09, 1.0, sin(vWorldPos.z * 0.9 - uTime * 0.8) * 0.09));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 halfVec = normalize(uSunDir + viewDir);
        float spec = pow(max(dot(nrm, halfVec), 0.0), 48.0);
        col += vec3(1.0, 0.94, 0.78) * spec * 0.55;

        float alpha = mix(0.93, 0.76, shallow);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = WATER_LEVEL;
  waterMesh.name = 'water';

  // Gentle wooden diorama rim skirts under island perimeter so ocean never shows empty void
  const baseGeo = new THREE.BoxGeometry(worldW + 108, 3.2, worldD + 108);
  const baseMat = new THREE.MeshStandardMaterial({ color: '#14384e', roughness: 0.95 });
  const seaFloor = new THREE.Mesh(baseGeo, baseMat);
  seaFloor.position.y = -2.2;

  return {
    terrainMesh,
    waterMesh,
    waterUniforms,
    seaFloor,
    dispose() {
      geo.dispose();
      mat.dispose();
      detailTex.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      depthTex.dispose();
      baseGeo.dispose();
      baseMat.dispose();
    },
  };
}

// Build smooth elevated 3D road ribbons draped tightly across terrain hills
export function buildRoadsMesh(state) {
  const group = new THREE.Group();
  const { map } = state;
  const dirtMat = new THREE.MeshStandardMaterial({
    color: '#b89464',
    roughness: 0.94,
    metalness: 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const stoneMat = new THREE.MeshStandardMaterial({
    color: '#8f9398',
    roughness: 0.88,
    metalness: 0.04,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const buildRibbon = (pts, mat, halfW) => {
    if (pts.length < 2) return;
    const positions = [];
    const indices = [];
    const subPts = [];
    // Subdivide each segment smoothly so ribbons hug hill curvature cleanly
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const steps = 4;
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        subPts.push({ gx: a.x + (b.x - a.x) * t, gy: a.y + (b.y - a.y) * t });
      }
    }
    const last = pts[pts.length - 1];
    subPts.push({ gx: last.x, gy: last.y });

    for (let i = 0; i < subPts.length; i++) {
      const cur = gridTo3D(map, subPts[i].gx, subPts[i].gy, 0.075);
      const prev = i > 0 ? gridTo3D(map, subPts[i - 1].gx, subPts[i - 1].gy, 0.075) : cur;
      const next = i < subPts.length - 1 ? gridTo3D(map, subPts[i + 1].gx, subPts[i + 1].gy, 0.075) : cur;
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len; tz /= len;
      const nx = -tz * halfW;
      const nz = tx * halfW;
      positions.push(cur.x + nx, cur.y, cur.z + nz);
      positions.push(cur.x - nx, cur.y, cur.z - nz);
      if (i > 0) {
        const bIdx = (i - 1) * 2;
        indices.push(bIdx, bIdx + 2, bIdx + 1, bIdx + 1, bIdx + 2, bIdx + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  for (const road of state.roads.values()) {
    if (!road.path || road.path.length < 2) continue;
    const isStone = !!road.isUpgraded;
    buildRibbon(road.path, isStone ? stoneMat : dirtMat, isStone ? 0.30 : 0.26);
  }

  // Short doorway path stub from every building's front door directly to its SE flag
  for (const bld of state.buildings.values()) {
    const flag = state.flags.get(bld.flagId);
    if (!flag) continue;
    let isStone = false;
    if (flag.roads) {
      for (const rId of flag.roads) {
        const r = state.roads.get(rId);
        if (r && r.isUpgraded) { isStone = true; break; }
      }
    }
    const stubStart = {
      x: bld.x + (flag.x - bld.x) * 0.22,
      y: bld.y + (flag.y - bld.y) * 0.22,
    };
    buildRibbon([stubStart, { x: flag.x, y: flag.y }], isStone ? stoneMat : dirtMat, isStone ? 0.27 : 0.23);
  }

  // Small circular road pad under every building/connected flag so stubs & roads join smoothly
  const padGeo = new THREE.CircleGeometry(0.30, 12);
  padGeo.rotateX(-Math.PI / 2);
  for (const flag of state.flags.values()) {
    if (!flag.buildingId && (!flag.roads || flag.roads.size === 0)) continue;
    let isStone = false;
    if (flag.roads) {
      for (const rId of flag.roads) {
        const r = state.roads.get(rId);
        if (r && r.isUpgraded) { isStone = true; break; }
      }
    }
    const pad = new THREE.Mesh(padGeo, isStone ? stoneMat : dirtMat);
    const fp = gridTo3D(map, flag.x, flag.y, 0.072);
    pad.position.set(fp.x, fp.y, fp.z);
    pad.receiveShadow = true;
    group.add(pad);
  }

  return group;
}

// Build crisp floating 3D territory border stone/marker instances along faction borders
export function buildTerritoryBorderMesh(state) {
  const { map } = state;
  const group = new THREE.Group();
  const stoneGeo = new THREE.CylinderGeometry(0.10, 0.14, 0.34, 6);
  stoneGeo.translate(0, 0.15, 0);
  const playerMat = new THREE.MeshStandardMaterial({ color: '#3b88f0', emissive: '#133d82', emissiveIntensity: 0.35, roughness: 0.55 });
  const aiMat = new THREE.MeshStandardMaterial({ color: '#e04640', emissive: '#6e1613', emissiveIntensity: 0.35, roughness: 0.55 });

  const playerPts = [];
  const aiPts = [];

  for (let y = 1; y < map.height - 1; y++) {
    for (let x = 1; x < map.width - 1; x++) {
      const i = map.idx(x, y);
      const o = map.owner[i];
      if (o < 0) continue;
      const nbs = getNeighbors(x, y, map.width, map.height);
      const isEdge = nbs.some((nb) => map.owner[map.idx(nb.x, nb.y)] !== o);
      if (!isEdge) continue;
      const p = gridTo3D(map, x, y, 0.0);
      if (o === 0) playerPts.push(p);
      else if (o === 1) aiPts.push(p);
    }
  }

  const dummy = new THREE.Object3D();
  if (playerPts.length > 0) {
    const inst = new THREE.InstancedMesh(stoneGeo, playerMat, playerPts.length);
    playerPts.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, idx * 0.7, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.castShadow = true;
    group.add(inst);
  }
  if (aiPts.length > 0) {
    const inst = new THREE.InstancedMesh(stoneGeo, aiMat, aiPts.length);
    aiPts.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, idx * 0.7, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.castShadow = true;
    group.add(inst);
  }

  return group;
}
