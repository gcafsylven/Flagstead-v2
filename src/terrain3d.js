// High-resolution continuous 3D diorama terrain, HD multi-texture grass/soil shader,
// organic building dirt yards, animated ocean shader, draped roads & borders.
import * as THREE from 'three';
import { BUILDING_DEFS, SITE_TYPE, TERRAIN, getNeighbors } from './constants.js';
import { ELEV_Y, WATER_LEVEL, CELL_X, CELL_Z, getMapOrigin, gridTo3D, worldToGridFloat, sampleElevationGrid, sampleHeight3D } from './worldMath.js';

const TERRAIN_TEX_BASE = new URL('../assets/textures/terrain/', import.meta.url).href;
const texLoader = new THREE.TextureLoader();

function loadTiledTex(file, repeat = true) {
  const t = texLoader.load(`${TERRAIN_TEX_BASE}${file}`);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = 8;
  return t;
}

// Brightness-normalized subtle tint multipliers applied ON TOP of rich HD grass/sand/rock/snow PNG textures
const BIOME_TINTS = {
  [TERRAIN.DEEP_WATER]: new THREE.Color('#6a8fa8'),
  [TERRAIN.WATER]: new THREE.Color('#8ba8b5'),
  [TERRAIN.SAND]: new THREE.Color('#f7f0dc'),
  [TERRAIN.GRASS]: new THREE.Color('#f6faee'),
  [TERRAIN.MEADOW]: new THREE.Color('#fffbe4'),
  [TERRAIN.HIGHLAND]: new THREE.Color('#e0e8cf'),
  [TERRAIN.MOUNTAIN]: new THREE.Color('#e6eaef'),
  [TERRAIN.SNOW]: new THREE.Color('#fbfdff'),
  [TERRAIN.SWAMP]: new THREE.Color('#b4bd9b'),
  [TERRAIN.DESERT]: new THREE.Color('#f0dfb2'),
  [TERRAIN.DRYLAND]: new THREE.Color('#e8e2b2'),
};

function sampleBiomeData(map, gx, gy, elev, outColor, outWeights) {
  const fx = Math.max(0, Math.min(map.width - 1.001, gx));
  const fy = Math.max(0, Math.min(map.height - 1.001, gy));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(map.width - 1, x0 + 1);
  const y1 = Math.min(map.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;

  const samples = [
    [map.terrain[map.idx(x0, y0)], (1 - tx) * (1 - ty)],
    [map.terrain[map.idx(x1, y0)], tx * (1 - ty)],
    [map.terrain[map.idx(x0, y1)], (1 - tx) * ty],
    [map.terrain[map.idx(x1, y1)], tx * ty],
  ];

  let r = 0, g = 0, b = 0;
  let wGrass = 0, wSand = 0, wRock = 0, wSnow = 0;

  for (const [terr, w] of samples) {
    const tint = BIOME_TINTS[terr] || BIOME_TINTS[TERRAIN.GRASS];
    r += tint.r * w;
    g += tint.g * w;
    b += tint.b * w;
    if (terr === TERRAIN.SAND || terr === TERRAIN.DESERT || terr === TERRAIN.WATER || terr === TERRAIN.DEEP_WATER) {
      wSand += w;
    } else if (terr === TERRAIN.MOUNTAIN) {
      wRock += w;
    } else if (terr === TERRAIN.SNOW) {
      wSnow += w;
    } else {
      wGrass += w;
    }
  }

  // Organic subtle meadow/sunlight dapple breakup (avoids flat uniform green!)
  const n1 = Math.sin(gx * 0.42 + gy * 0.29) * 0.04;
  const n2 = Math.cos(gx * 1.15 - gy * 0.88) * 0.025;
  r += (n1 + n2) * 0.7;
  g += (n1 + n2) * 0.95;
  b += (n1 + n2) * 0.4;

  // Wet darkened shoreline band right along water level
  const hWorld = elev * ELEV_Y;
  if (hWorld > WATER_LEVEL - 0.16 && hWorld < WATER_LEVEL + 0.18) {
    const wet = 1 - Math.abs(hWorld - WATER_LEVEL) / 0.18;
    const darken = 1 - Math.max(0, wet) * 0.26;
    r *= darken; g *= darken; b *= darken;
  }

  // Gentle sunlit ridge lift on higher hills
  const ridge = Math.max(0, Math.min(0.08, (elev - 2.4) * 0.024));
  outColor.setRGB(
    Math.max(0, Math.min(1.12, r + ridge * 0.8)),
    Math.max(0, Math.min(1.12, g + ridge * 0.9)),
    Math.max(0, Math.min(1.12, b + ridge * 0.6))
  );

  const wSum = wGrass + wSand + wRock + wSnow || 1;
  outWeights[0] = wGrass / wSum;
  outWeights[1] = wSand / wSum;
  outWeights[2] = wRock / wSum;
  outWeights[3] = wSnow / wSum;
}

export function buildTerrain3D(map) {
  const segX = Math.max(32, (map.width - 1) * 2);
  const segZ = Math.max(32, (map.height - 1) * 2);
  const worldW = (map.width + 0.5) * CELL_X;
  const worldD = (map.height - 1) * CELL_Z;

  const geo = new THREE.PlaneGeometry(worldW, worldD, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const biomeWeights = new Float32Array(posAttr.count * 4);
  const tmpCol = new THREE.Color();
  const tmpW = [1, 0, 0, 0];

  for (let i = 0; i < posAttr.count; i++) {
    const wx = posAttr.getX(i);
    const wz = posAttr.getZ(i);
    const { gx, gy } = worldToGridFloat(map, wx, wz);
    const elev = sampleElevationGrid(map, gx, gy);
    let y = elev * ELEV_Y;
    if (y < WATER_LEVEL - 0.05) {
      y = Math.min(y, WATER_LEVEL - 0.26 - Math.max(0, WATER_LEVEL - y) * 0.45);
    }
    posAttr.setY(i, y);

    sampleBiomeData(map, gx, gy, elev, tmpCol, tmpW);
    colors[i * 3] = tmpCol.r;
    colors[i * 3 + 1] = tmpCol.g;
    colors[i * 3 + 2] = tmpCol.b;
    biomeWeights[i * 4] = tmpW[0];
    biomeWeights[i * 4 + 1] = tmpW[1];
    biomeWeights[i * 4 + 2] = tmpW[2];
    biomeWeights[i * 4 + 3] = tmpW[3];
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aBiomeWeights', new THREE.BufferAttribute(biomeWeights, 4));
  geo.computeVertexNormals();

  // Blend in crisp rock_tex.png on steep hillsides & cliffs!
  const normAttr = geo.attributes.normal;
  for (let i = 0; i < posAttr.count; i++) {
    const ny = normAttr.getY(i);
    const y = posAttr.getY(i);
    if (y > WATER_LEVEL + 0.30 && ny < 0.87) {
      const rockAdd = Math.min(0.85, ((0.87 - ny) / 0.25) * 0.88);
      biomeWeights[i * 4] *= (1 - rockAdd);
      biomeWeights[i * 4 + 1] *= (1 - rockAdd);
      biomeWeights[i * 4 + 2] += rockAdd;
      const sum = biomeWeights[i * 4] + biomeWeights[i * 4 + 1] + biomeWeights[i * 4 + 2] + biomeWeights[i * 4 + 3] || 1;
      biomeWeights[i * 4] /= sum;
      biomeWeights[i * 4 + 1] /= sum;
      biomeWeights[i * 4 + 2] /= sum;
      biomeWeights[i * 4 + 3] /= sum;
    }
  }
  geo.attributes.aBiomeWeights.needsUpdate = true;

  // Load real seamless HD terrain PNG textures (grass, sand, rock, snow)
  const grassTex = loadTiledTex('grass.png', true);
  const sandTex = loadTiledTex('sand_tex.png', true);
  const rockTex = loadTiledTex('rock_tex.png', true);
  const snowTex = loadTiledTex('snow_tex.png', true);

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.90,
    metalness: 0.02,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGrassTex = { value: grassTex };
    shader.uniforms.uSandTex = { value: sandTex };
    shader.uniforms.uRockTex = { value: rockTex };
    shader.uniforms.uSnowTex = { value: snowTex };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBiomeWeights;
        varying vec3 vTerrainWorldPos;
        varying vec4 vBiomeW;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vBiomeW = aBiomeWeights;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uGrassTex;
        uniform sampler2D uSandTex;
        uniform sampler2D uRockTex;
        uniform sampler2D uSnowTex;
        varying vec3 vTerrainWorldPos;
        varying vec4 vBiomeW;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec2 wuv = vTerrainWorldPos.xz * 0.21;
        // Rotated secondary macro sample breaks up any visible repeating tile seams!
        mat2 rotM = mat2(0.80, -0.60, 0.60, 0.80);
        vec2 wuv2 = rotM * (vTerrainWorldPos.xz * 0.085) + vec2(3.7, 1.9);
        float macroMix = smoothstep(-0.35, 0.55, sin(vTerrainWorldPos.x * 0.11 + vTerrainWorldPos.z * 0.07) * cos(vTerrainWorldPos.z * 0.09 - vTerrainWorldPos.x * 0.05));

        vec3 g1 = texture2D(uGrassTex, wuv).rgb;
        vec3 g2 = texture2D(uGrassTex, wuv2).rgb;
        vec3 grassCol = mix(g1, g2, macroMix * 0.38);

        vec3 sandCol = mix(texture2D(uSandTex, wuv * 0.92).rgb, texture2D(uSandTex, wuv2).rgb, 0.30);
        vec3 rockCol = mix(texture2D(uRockTex, wuv * 0.85).rgb, texture2D(uRockTex, wuv2 * 1.1).rgb, 0.32);
        vec3 snowCol = texture2D(uSnowTex, wuv * 0.72).rgb;

        vec4 bw = max(vBiomeW, vec4(0.0));
        float bSum = max(0.001, bw.x + bw.y + bw.z + bw.w);
        bw /= bSum;
        vec3 terrainTexCol = grassCol * bw.x + sandCol * bw.y + rockCol * bw.z + snowCol * bw.w;

        // Subtle warm/cool painterly meadow dapple
        float dapple = 1.0 + sin(vTerrainWorldPos.x * 0.18 + vTerrainWorldPos.z * 0.13) * 0.055;
        diffuseColor.rgb *= terrainTexCol * dapple;`
      );
  };
  mat.customProgramCacheKey = () => 'flagstead-hd-terrain-v1';

  const terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = true;
  terrainMesh.name = 'terrain';

  // Animated 3D Water Shader with turquoise shallow shore, deep ocean, foam rings & warm sun glints
  const waterGeo = new THREE.PlaneGeometry(worldW + 110, worldD + 110, 64, 64);
  waterGeo.rotateX(-Math.PI / 2);

  const depthSize = 128;
  const depthData = new Uint8Array(depthSize * depthSize * 4);
  for (let py = 0; py < depthSize; py++) {
    const wz = ((py / (depthSize - 1)) - 0.5) * worldD;
    for (let px = 0; px < depthSize; px++) {
      const wx = ((px / (depthSize - 1)) - 0.5) * worldW;
      const { gx, gy } = worldToGridFloat(map, wx, wz);
      const h = sampleElevationGrid(map, gx, gy) * ELEV_Y;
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
        float shoreDist = (encoded - 0.5) * 1.85;
        float shallow = smoothstep(-0.95, 0.02, shoreDist);

        vec3 deepCol = vec3(0.08, 0.32, 0.50);
        vec3 shallowCol = vec3(0.18, 0.62, 0.68);
        vec3 col = mix(deepCol, shallowCol, shallow);

        float r1 = sin(vWorldPos.x * 1.35 + uTime * 1.2 + vWorldPos.z * 0.65);
        float r2 = cos(vWorldPos.z * 1.55 - uTime * 0.95 + vWorldPos.x * 0.52);
        float shimmer = smoothstep(0.68, 1.0, (r1 * r2) * 0.5 + 0.5);
        col += vec3(0.22, 0.30, 0.34) * shimmer * 0.35;

        float foamBand = smoothstep(-0.18, 0.02, shoreDist) * (1.0 - smoothstep(0.03, 0.14, shoreDist));
        float foamWave = 0.6 + 0.4 * sin(shoreDist * 38.0 - uTime * 2.4 + vWorldPos.x * 0.8);
        col = mix(col, vec3(0.92, 0.97, 1.0), clamp(foamBand * foamWave * 0.72, 0.0, 0.85));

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
      grassTex.dispose();
      sandTex.dispose();
      rockTex.dispose();
      snowTex.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      depthTex.dispose();
      baseGeo.dispose();
      baseMat.dispose();
    },
  };
}

// Shared organic dirt yard texture + material (blends every building warmly into surrounding grass!)
let yardDirtTex = null;
let yardDirtMat = null;
function getYardDirtMaterial() {
  if (!yardDirtMat) {
    yardDirtTex = loadTiledTex('yard_dirt.png', false);
    yardDirtMat = new THREE.MeshStandardMaterial({
      map: yardDirtTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.96,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      alphaTest: 0.01,
    });
  }
  return yardDirtMat;
}

// Visual center offsets matching BUILDING_MODEL_SPECS in models3d.js so dirt yards hug each building footprint!
const YARD_OFFSETS = {
  headquarters: { radius: 3.70, back: 0.95, side: -0.35 },
  fortress:     { radius: 2.85, back: 0.45, side: 0.0 },
  farm:         { radius: 2.75, back: 0.40, side: 0.0 },
  storehouse:   { radius: 2.45, back: 0.35, side: 0.0 },
  pigfarm:      { radius: 2.55, back: 0.35, side: 0.0 },
  donkeyfarm:   { radius: 2.55, back: 0.35, side: 0.0 },
};

export function buildBuildingYardsMesh(state) {
  const group = new THREE.Group();
  const { map } = state;
  const mat = getYardDirtMaterial();

  for (const bld of state.buildings.values()) {
    const def = BUILDING_DEFS[bld.type];
    const preset = YARD_OFFSETS[bld.type];
    const radius = preset
      ? preset.radius
      : def?.size === SITE_TYPE.LARGE ? 2.75
        : def?.size === SITE_TYPE.MEDIUM ? 2.28
          : def?.size === SITE_TYPE.MINE ? 2.08
            : 1.92;
    const back = preset?.back || 0;
    const side = preset?.side || 0;

    const base = gridTo3D(map, bld.x, bld.y);
    const cx = base.x + (-0.5 * back + 0.866 * side);
    const cz = base.z + (-0.866 * back - 0.5 * side);

    const w = radius * 2.12;
    const d = radius * 1.92;
    const geo = new THREE.PlaneGeometry(w, d, 6, 6);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = cx + pos.getX(i);
      const vz = cz + pos.getZ(i);
      const vy = sampleHeight3D(map, vx, vz) + 0.044;
      pos.setXYZ(i, vx, vy, vz);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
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
