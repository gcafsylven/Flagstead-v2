// High-resolution continuous 3D diorama terrain, HD multi-texture grass/soil shader,
// organic building dirt yards, animated ocean shader, draped roads & borders.
import * as THREE from 'three';
import { BUILDING_DEFS, OBJECT_TYPE, SITE_TYPE, TERRAIN, getNeighbors } from './constants.js';
import { ELEV_Y, WATER_LEVEL, CELL_X, CELL_Z, getMapOrigin, gridTo3D, hashInt, worldToGridFloat, sampleElevationGrid, sampleHeight3D } from './worldMath.js';
import { ASSET_QUERY } from './version.js';

const TERRAIN_TEX_BASE = new URL('../assets/textures/terrain/', import.meta.url).href;
const texLoader = new THREE.TextureLoader();
const terrainTexCache = new Map();

function loadTiledTex(file, repeat = true) {
  const key = `${file}:${repeat ? 1 : 0}`;
  if (terrainTexCache.has(key)) return terrainTexCache.get(key);
  const t = texLoader.load(`${TERRAIN_TEX_BASE}${file}?${ASSET_QUERY}`);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = 8;
  terrainTexCache.set(key, t);
  return t;
}

export async function preloadTerrainTextures() {
  const files = [
    ['grass.png', true],
    ['sand_tex.png', true],
    ['rock_tex.png', true],
    ['snow_tex.png', true],
    ['yard_dirt.png', false],
  ];
  await Promise.allSettled(files.map(([file, repeat]) => new Promise((resolve) => {
    const key = `${file}:${repeat ? 1 : 0}`;
    if (terrainTexCache.has(key)) return resolve();
    texLoader.load(
      `${TERRAIN_TEX_BASE}${file}?${ASSET_QUERY}`,
      (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
        t.anisotropy = 8;
        terrainTexCache.set(key, t);
        resolve();
      },
      undefined,
      () => resolve()
    );
  })));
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

  // Wet darkened shoreline band right along water level (wider smooth wet-sand beach sheen!)
  const hWorld = elev * ELEV_Y;
  if (hWorld > WATER_LEVEL - 0.18 && hWorld < WATER_LEVEL + 0.30) {
    const wet = 1 - Math.abs(hWorld - WATER_LEVEL) / 0.30;
    const darken = 1 - Math.max(0, wet) * 0.24;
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

  // Load real seamless HD terrain PNG textures (reused from preload cache when available!)
  const grassTex = loadTiledTex('grass.png', true);
  const sandTex = loadTiledTex('sand_tex.png', true);
  const rockTex = loadTiledTex('rock_tex.png', true);
  const snowTex = loadTiledTex('snow_tex.png', true);

  // Smooth bilinear Fog-of-War visibility texture shared by terrain, water, and atmospheric mist shroud!
  const fogW = map.width;
  const fogH = map.height;
  const fogData = new Uint8Array(fogW * fogH * 4);
  fogData.fill(255);
  const fogTex = new THREE.DataTexture(fogData, fogW, fogH, THREE.RGBAFormat);
  fogTex.magFilter = THREE.LinearFilter;
  fogTex.minFilter = THREE.LinearFilter;
  fogTex.wrapS = THREE.ClampToEdgeWrapping;
  fogTex.wrapT = THREE.ClampToEdgeWrapping;
  fogTex.needsUpdate = true;

  const fogUniforms = {
    uFogTex: { value: fogTex },
    uFogEnabled: { value: 1.0 },
    uFogMapSize: { value: new THREE.Vector2(worldW, worldD) },
    uFogTime: { value: 0.0 },
  };

  // World-space building wear splat texture (R = trodden soil wear, G = soft foundation contact AO).
  // flipY = false so canvas (0..1, 0..1) maps 1:1 with fuv = (worldPos.xz / uFogMapSize) + 0.5!
  const wearCanvas = document.createElement('canvas');
  wearCanvas.width = 512;
  wearCanvas.height = 512;
  const wearCtx = wearCanvas.getContext('2d');
  wearCtx.fillStyle = '#000000';
  wearCtx.fillRect(0, 0, 512, 512);
  const wearTex = new THREE.CanvasTexture(wearCanvas);
  wearTex.flipY = false;
  wearTex.magFilter = THREE.LinearFilter;
  wearTex.minFilter = THREE.LinearFilter;
  wearTex.wrapS = THREE.ClampToEdgeWrapping;
  wearTex.wrapT = THREE.ClampToEdgeWrapping;
  wearTex.needsUpdate = true;

  const wearUniforms = {
    uWearTex: { value: wearTex },
    uWearEnabled: { value: 1.0 },
  };

  function updateWearTexture(state, opts = {}) {
    if (!state?.buildings) return;
    wearCtx.globalCompositeOperation = 'source-over';
    wearCtx.fillStyle = '#000000';
    wearCtx.fillRect(0, 0, 512, 512);
    wearCtx.globalCompositeOperation = 'lighter';

    const wxToU = (wx) => ((wx / worldW) + 0.5) * 512;
    const wzToV = (wz) => ((wz / worldD) + 0.5) * 512;
    const pxPerX = 512 / worldW;
    const pxPerZ = 512 / worldD;

    const drawWearBlob = (wx, wz, rxW, rzW, rot, rAlpha, gAlpha) => {
      const cx = wxToU(wx);
      const cz = wzToV(wz);
      const rx = rxW * pxPerX;
      const rz = rzW * pxPerZ;
      if (rAlpha > 0.005) {
        wearCtx.save();
        wearCtx.translate(cx, cz);
        wearCtx.rotate(rot);
        wearCtx.scale(rx, rz);
        const grad = wearCtx.createRadialGradient(0, 0, 0.14, 0, 0, 1.0);
        grad.addColorStop(0.0, `rgba(255, 0, 0, ${rAlpha})`);
        grad.addColorStop(0.46, `rgba(255, 0, 0, ${rAlpha * 0.88})`);
        grad.addColorStop(0.76, `rgba(255, 0, 0, ${rAlpha * 0.42})`);
        grad.addColorStop(1.0, 'rgba(255, 0, 0, 0.0)');
        wearCtx.fillStyle = grad;
        wearCtx.beginPath();
        wearCtx.arc(0, 0, 1.0, 0, Math.PI * 2);
        wearCtx.fill();
        wearCtx.restore();
      }
      if (gAlpha > 0.005) {
        wearCtx.save();
        wearCtx.translate(cx, cz);
        wearCtx.rotate(rot);
        wearCtx.scale(rx * 0.82, rz * 0.78);
        const grad = wearCtx.createRadialGradient(0, 0, 0.10, 0, 0, 1.0);
        grad.addColorStop(0.0, `rgba(0, 255, 0, ${gAlpha})`);
        grad.addColorStop(0.55, `rgba(0, 255, 0, ${gAlpha * 0.56})`);
        grad.addColorStop(1.0, 'rgba(0, 255, 0, 0.0)');
        wearCtx.fillStyle = grad;
        wearCtx.beginPath();
        wearCtx.arc(0, 0, 1.0, 0, Math.PI * 2);
        wearCtx.fill();
        wearCtx.restore();
      }
    };

    const drawWearSquare = (wx, wz, hwW, hdW, rot, rAlpha, gAlpha) => {
      const cx = wxToU(wx);
      const cz = wzToV(wz);
      const hw = hwW * pxPerX;
      const hd = hdW * pxPerZ;
      const drawLayer = (ch, alpha, sx, sy, blurPx) => {
        if (alpha <= 0.005) return;
        wearCtx.save();
        wearCtx.translate(cx, cz);
        wearCtx.rotate(rot);
        wearCtx.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
        wearCtx.fillStyle = ch === 'r' ? `rgba(255, 0, 0, ${alpha})` : `rgba(0, 255, 0, ${alpha})`;
        const w = hw * 2 * sx;
        const h = hd * 2 * sy;
        wearCtx.beginPath();
        wearCtx.roundRect(-w * 0.5, -h * 0.5, w, h, Math.min(w, h) * 0.20);
        wearCtx.fill();
        wearCtx.restore();
      };
      const baseBlur = Math.max(4, (hw + hd) * 0.16);
      drawLayer('r', rAlpha * 0.52, 1.18, 1.14, baseBlur * 1.15);
      drawLayer('r', rAlpha * 0.72, 0.94, 0.92, baseBlur * 0.65);
      drawLayer('r', rAlpha * 0.85, 0.72, 0.70, baseBlur * 0.35);
      drawLayer('g', gAlpha * 0.85, 0.78, 0.74, baseBlur * 0.75);
    };

    // Natural stony sandy dirt around granite rocks & mountain foothill edges so stones blend organically into grass!
    if (map.objectType) {
      const mw = map.width;
      const mh = map.height;
      for (let y = 0; y < mh; y++) {
        for (let x = 0; x < mw; x++) {
          const i = map.idx(x, y);
          const obj = map.objectType[i];
          if (obj === OBJECT_TYPE.GRANITE) {
            const p = gridTo3D(map, x, y);
            const h = hashInt(i);
            const jx = (((h & 255) / 255) * 2 - 1) * 0.24;
            const jz = ((((h >>> 16) & 255) / 255) * 2 - 1) * 0.20;
            const stageNorm = Math.max(1, map.objectStage?.[i] || 5) / 6;
            const rx = (1.35 + stageNorm * 0.85) * (0.90 + ((h & 63) / 63) * 0.25);
            const rz = (1.08 + stageNorm * 0.68) * (0.90 + (((h >>> 6) & 63) / 63) * 0.25);
            const rot = (((h >>> 12) & 255) / 255) * Math.PI;
            drawWearBlob(p.x + jx, p.z + jz, rx, rz, rot, 0.84, 0.40);
          } else {
            const t = map.terrain[i];
            if (t !== TERRAIN.MOUNTAIN && t !== TERRAIN.WATER && t !== TERRAIN.SNOW) {
              const adjM =
                (x > 0 && map.terrain[map.idx(x - 1, y)] === TERRAIN.MOUNTAIN) ||
                (x < mw - 1 && map.terrain[map.idx(x + 1, y)] === TERRAIN.MOUNTAIN) ||
                (y > 0 && map.terrain[map.idx(x, y - 1)] === TERRAIN.MOUNTAIN) ||
                (y < mh - 1 && map.terrain[map.idx(x, y + 1)] === TERRAIN.MOUNTAIN);
              if (adjM) {
                const p = gridTo3D(map, x, y);
                drawWearBlob(p.x, p.z, 1.55, 1.35, (i % 7) * 0.45, 0.42, 0.16);
              }
            }
          }
        }
      }
    }

    for (const bld of state.buildings.values()) {
      const def = BUILDING_DEFS[bld.type];
      const basePreset = YARD_OFFSETS[bld.type];
      const override = opts.yardOverrides?.[bld.type];
      const preset = (basePreset || override) ? { ...basePreset, ...override } : null;
      const radius = preset?.radius ?? (
        def?.size === SITE_TYPE.LARGE ? 2.75
          : def?.size === SITE_TYPE.MEDIUM ? 2.28
            : def?.size === SITE_TYPE.MINE ? 2.08
              : 1.92
      );
      const back = preset?.back || 0;
      const side = preset?.side || 0;
      const scaleX = preset?.scaleX || 1;
      const scaleZ = preset?.scaleZ || 1;
      const rot = preset?.rot || 0;

      const base = gridTo3D(map, bld.x, bld.y);
      const cx = base.x + (-0.5 * back + 0.866 * side);
      const cz = base.z + (-0.866 * back - 0.5 * side);

      // Lush green meadow dominates HQ walls — warm sandy earth concentrates around gate doorway,
      // plus tight soft contact AO under walls/crates/barrels/tile pile & subtle sandy wear pockets!
      if (bld.type === 'headquarters') {
        // Subtle tight base contact shadow & faint earthy edge under entire castle footprint
        drawWearSquare(cx, cz, radius * 0.90 * scaleX, radius * 0.68 * scaleZ, rot, 0.30, 0.88);
        // Warm sandy entrance apron tucked right against arched wooden double door, stopping short of flag
        drawWearBlob(base.x + 0.34, base.z + 0.68, 1.16, 0.70, rot + 0.45, 0.92, 0.18);
        // Generous worn dirt pocket under left crates/barrels & stacked timber logs
        drawWearBlob(base.x - 2.95, base.z + 0.30, 1.68, 1.18, rot, 0.74, 0.48);
        // Soft sandy tuck under front-left corner barrels
        drawWearBlob(base.x - 1.10, base.z + 0.78, 1.32, 0.82, rot, 0.48, 0.50);
        // Soft earthy dirt pocket around right tile pile
        drawWearBlob(base.x + 1.42, base.z + 0.16, 1.36, 0.92, rot, 0.54, 0.52);
      } else if (bld.type === 'woodcutter') {
        drawWearSquare(cx, cz, radius * 0.88 * scaleX, radius * 0.68 * scaleZ, rot, 0.28, 0.82);
        // Warm doorway sandy apron stopping clearly short of the flag
        drawWearBlob(base.x + 0.42, base.z + 0.52, 0.96, 0.64, rot + 0.45, 0.86, 0.16);
        // Worn woodchip/earth pocket under chopping stump & log stack on front-left
        drawWearBlob(base.x - 1.45, base.z + 0.68, 1.42, 0.92, rot, 0.72, 0.38);
      } else if (bld.type === 'forester') {
        drawWearSquare(cx, cz, radius * 0.86 * scaleX, radius * 0.66 * scaleZ, rot, 0.26, 0.80);
        // Warm doorway sandy apron stopping clearly short of the flag
        drawWearBlob(base.x + 0.40, base.z + 0.46, 0.96, 0.64, rot + 0.45, 0.84, 0.16);
        // Earthy garden pocket around sapling planter bed, crates & water barrel
        drawWearBlob(base.x - 1.50, base.z + 0.74, 1.48, 0.96, rot, 0.68, 0.36);
      } else if (bld.type === 'hunter') {
        drawWearSquare(cx, cz, radius * 0.88 * scaleX, radius * 0.68 * scaleZ, rot, 0.28, 0.82);
        // Warm doorway sandy apron stopping short of the flag
        drawWearBlob(base.x + 0.42, base.z + 0.52, 0.98, 0.64, rot + 0.45, 0.86, 0.16);
        // Worn earth pocket under front-left hide-drying rack & butcher table
        drawWearBlob(base.x - 1.56, base.z + 0.64, 1.52, 0.98, rot, 0.72, 0.38);
      } else if (bld.type === 'sawmill') {
        drawWearSquare(cx, cz, radius * 0.88 * scaleX, radius * 0.68 * scaleZ, rot, 0.28, 0.82);
        // Warm doorway sandy apron stopping short of the flag
        drawWearBlob(base.x + 0.46, base.z + 0.50, 1.02, 0.66, rot + 0.45, 0.86, 0.16);
        // Sawdust / worn earth edge around the front-left timber deck & outer plank pile
        drawWearBlob(base.x - 1.62, base.z + 0.76, 1.92, 1.18, rot, 0.68, 0.36);
      } else if (bld.type === 'quarry') {
        drawWearSquare(cx, cz, radius * 0.90 * scaleX, radius * 0.68 * scaleZ, rot, 0.34, 0.80);
        // Warm doorway sandy apron stopping short of the flag
        drawWearBlob(base.x + 0.50, base.z + 0.50, 1.06, 0.68, rot + 0.45, 0.86, 0.16);
        // Broad dusty quarry earth pocket around left cliff steps, barrels & stone pallets
        drawWearBlob(base.x - 1.88, base.z + 0.66, 2.15, 1.28, rot, 0.86, 0.36);
      } else if (bld.type === 'mill') {
        drawWearSquare(cx, cz, radius * 0.86 * scaleX, radius * 0.66 * scaleZ, rot, 0.28, 0.80);
        // Warm doorway sandy apron stopping short of the flag
        drawWearBlob(base.x + 0.28, base.z + 0.46, 0.92, 0.60, rot + 0.45, 0.86, 0.16);
        // Light worn earth pocket under left flour sacks & barrels
        drawWearBlob(base.x - 1.15, base.z + 0.48, 1.12, 0.78, rot, 0.64, 0.32);
        // Light pocket under right grain wheelbarrow
        drawWearBlob(base.x + 1.08, base.z + 0.26, 0.86, 0.62, rot, 0.58, 0.26);
      } else {
        drawWearSquare(cx, cz, radius * 0.95 * scaleX, radius * 0.84 * scaleZ, rot, 0.90, 0.75);
      }
    }

    wearCtx.globalCompositeOperation = 'source-over';
    wearTex.needsUpdate = true;
  }

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTerrainTime = fogUniforms.uFogTime;
    shader.uniforms.uFogTex = fogUniforms.uFogTex;
    shader.uniforms.uFogEnabled = fogUniforms.uFogEnabled;
    shader.uniforms.uFogMapSize = fogUniforms.uFogMapSize;
    shader.uniforms.uWearTex = wearUniforms.uWearTex;
    shader.uniforms.uWearEnabled = wearUniforms.uWearEnabled;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBiomeWeights;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainNormal;
        varying vec4 vBiomeW;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainNormal = normalize(mat3(modelMatrix) * objectNormal);
        vBiomeW = aBiomeWeights;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTerrainTime;
        uniform sampler2D uFogTex;
        uniform float uFogEnabled;
        uniform vec2 uFogMapSize;
        uniform sampler2D uWearTex;
        uniform float uWearEnabled;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainNormal;
        varying vec4 vBiomeW;

        vec3 tMod289_3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
        vec2 tMod289_2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
        vec3 tPermute(vec3 x) { return tMod289_3(((x * 34.0) + 1.0) * x); }
        // True isotropic 2D Simplex noise mapped smoothly to [0, 1] (zero square grid, zero star artifacts!)
        float tNoise(vec2 v) {
          const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                              -0.577350269189626, 0.024390243902439);
          vec2 i  = floor(v + dot(v, C.yy));
          vec2 x0 = v - i + dot(i, C.xx);
          vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
          vec4 x12 = x0.xyxy + C.xxzz;
          x12.xy -= i1;
          i = tMod289_2(i);
          vec3 p = tPermute(tPermute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
          vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
          m = m * m;
          m = m * m;
          vec3 x = 2.0 * fract(p * C.www) - 1.0;
          vec3 h = abs(x) - 0.5;
          vec3 ox = floor(x + 0.5);
          vec3 a0 = x - ox;
          m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
          vec3 g;
          g.x  = a0.x  * x0.x   + h.x  * x0.y;
          g.yz = a0.yz * x12.xz + h.yz * x12.yw;
          return clamp(0.5 + 0.5 * (130.0 * dot(m, g)), 0.0, 1.0);
        }
        float tFbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 3; i++) {
            v += a * tNoise(p);
            p = rot * p * 2.02 + vec2(4.1, 2.7);
            a *= 0.48;
          }
          return v;
        }
        float tFbm4(vec2 p) {
          float v = 0.0;
          float a = 0.50;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += a * tNoise(p);
            p = rot * p * 2.05 + vec2(3.7, -2.9);
            a *= 0.50;
          }
          return v;
        }
        float tRidged(vec2 p) {
          float v = 0.0;
          float a = 0.56;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 3; i++) {
            float r = 1.0 - abs(2.0 * tNoise(p) - 1.0);
            v += a * (r * r);
            p = rot * p * 2.08 + vec2(-2.3, 4.7);
            a *= 0.46;
          }
          return v;
        }
        float tGrain(vec2 p) {
          mat2 r1 = mat2(0.80, -0.60, 0.60, 0.80);
          mat2 r2 = mat2(-0.55, -0.835, 0.835, -0.55);
          return tNoise(p * 8.5) * 0.48 + tNoise(r1 * p * 17.5) * 0.34 + tNoise(r2 * p * 33.0) * 0.18;
        }
        // Biome-weighted heightfield for subtle tactile procedural micro-relief across all ground
        float groundRelief(vec2 p, vec4 bw) {
          float h = 0.0;
          if (bw.x > 0.02) {
            float gH = tFbm(p * 1.65) * 0.55 + tFbm(p * 5.2) * 0.45;
            h += gH * bw.x;
          }
          if (bw.y > 0.02) {
            float sRip = sin(dot(p, vec2(1.9, 1.15)) + tFbm(p * 0.55) * 3.2) * 0.24;
            float sH = sRip + tFbm(p * 6.5) * 0.36;
            h += sH * bw.y;
          }
          if (bw.z > 0.02) {
            float rH = tRidged(p * 0.72) * 0.62 + tRidged(p * 2.15 + vec2(3.1, -1.7)) * 0.38 + tNoise(p * 8.5) * 0.22;
            h += rH * bw.z;
          }
          if (bw.w > 0.02) {
            float wH = tFbm(p * 0.85) * 0.50 + tNoise(p * 9.5) * 0.16;
            h += wH * bw.w;
          }
          return h;
        }
        // Multi-scale packed-earth relief heightfield for real sunlit 3D soil clods, ruts & gravel
        float soilRelief(vec2 p) {
          float clods = tFbm(p * 1.95 + vec2(1.4, -2.1)) * 0.45;
          float ruts  = sin(dot(p, vec2(1.8, -1.1)) + tNoise(p * 1.4) * 2.2) * 0.09;
          float grit  = (tNoise(p * 9.5) * 0.55 + tNoise(p * 19.0) * 0.45) * 0.26;
          float pebA  = smoothstep(0.71, 0.88, tNoise(p * 6.4 + vec2(3.1, -5.7))) * 0.42;
          float pebB  = smoothstep(0.75, 0.91, tNoise(p * 13.5 - vec2(4.7, 2.3))) * 0.28;
          return clods + ruts + grit + pebA + pebB;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // Smooth domain-warped wet-on-wet watercolor washes (zero triangles or facets!)
        vec2 wp = vTerrainWorldPos.xz;
        vec2 warp = vec2(
          tFbm(wp * 0.052 + vec2(1.7, 9.2)),
          tFbm(wp * 0.052 + vec2(8.3, 2.8))
        );
        float washA = tFbm(wp * 0.072 + warp * 1.40);
        float washB = tFbm(wp * 0.165 - warp * 0.90 + vec2(4.2, -3.6));
        float regMix = clamp(washA * 0.68 + washB * 0.32, 0.0, 1.0);

        // 4 distinct living regional grass styles + 3D hill-slope & height-level shading!
        float styleA    = tFbm(wp * 0.036 - warp * 0.85 + vec2(-6.1, 4.8));
        float styleB    = tFbm(wp * 0.085 + warp * 0.95 + vec2(9.4, -3.2));
        float cloverN   = tFbm(wp * 0.26 + warp * 1.10 + vec2(3.3, 7.9));
        float strawZone = smoothstep(0.46, 0.78, tFbm(wp * 0.068 - vec2(4.2, 7.1)));
        float elevH     = vTerrainWorldPos.y;
        float cloudWave = smoothstep(0.28, 0.82, tFbm(wp * 0.022 + vec2(uTerrainTime * 0.018, -uTerrainTime * 0.012)));

        // 1) Deep lush forest-clover turf
        vec3 deepClover = vec3(0.038, 0.225, 0.048);
        // 2) Vibrant sunny spring lawn
        vec3 springMid  = vec3(0.135, 0.365, 0.045);
        vec3 springHi   = vec3(0.275, 0.515, 0.072);
        // 3) Warm golden wind-combed tall-grass savanna
        vec3 strawGold  = vec3(0.375, 0.405, 0.086);
        // 4) Breezy highland sage-moss & heather
        vec3 highlandSage = vec3(0.145, 0.335, 0.092);

        vec3 grassCol = regMix < 0.5
          ? mix(deepClover, springMid, regMix * 2.0)
          : mix(springMid, springHi, (regMix - 0.5) * 2.0);
        grassCol = mix(grassCol, springHi, smoothstep(0.46, 0.82, styleA) * 0.38);
        grassCol = mix(grassCol, deepClover, smoothstep(0.54, 0.84, cloverN) * 0.40);
        grassCol = mix(grassCol, strawGold, strawZone * (0.28 + 0.20 * smoothstep(0.42, 0.78, styleB)));

        // Soft aquarelle pigment-edge pooling
        float bloomEdge = smoothstep(0.40, 0.49, washA) * (1.0 - smoothstep(0.49, 0.62, washA));
        grassCol *= (1.0 - bloomEdge * 0.085);

        // Isotropic domain-warped Simplex turf (smooth organic flow, zero grid streaks or star dots!)
        float organicMacro = tFbm4(wp * 0.42 + warp * 0.85);
        float organicTurf  = tFbm4(wp * 2.15 + warp * 1.15);
        float organicFine  = tFbm(wp * 6.8 + vec2(organicTurf * 1.4, -organicMacro * 1.2));
        float microVelvet  = tGrain(wp * 0.85);
        grassCol *= (0.88 + organicMacro * 0.24) * (0.88 + organicTurf * 0.24);
        grassCol *= (0.91 + organicFine * 0.18) * (0.93 + microVelvet * 0.14);
        grassCol = mix(grassCol, grassCol * vec3(1.12, 1.16, 0.88), smoothstep(0.54, 0.82, organicTurf) * 0.36);
        grassCol = mix(grassCol, grassCol * vec3(0.92, 0.88, 0.78), smoothstep(0.62, 0.88, 1.0 - organicMacro) * 0.24);

        // Breezy highland sage-moss on elevated hills
        float highMask = smoothstep(2.15, 3.25, elevH);
        grassCol = mix(grassCol, highlandSage * (0.88 + organicTurf * 0.24), highMask * 0.52);

        // 3D hill-slope directional sun/shade + subtle elevation contour pop so height levels read crisply!
        vec3 nW = normalize(vTerrainNormal);
        float sunSlope = clamp(dot(nW, normalize(vec3(-0.48, 0.72, -0.50))), 0.0, 1.0);
        float shadeSlope = clamp(1.0 - sunSlope, 0.0, 1.0);
        grassCol *= mix(vec3(0.88, 0.92, 0.96), vec3(1.13, 1.11, 0.98), smoothstep(0.32, 0.92, sunSlope));
        grassCol *= (1.0 - shadeSlope * 0.08);
        float contourBand = smoothstep(0.0, 0.14, abs(fract(elevH * 0.75) - 0.5));
        grassCol *= (0.965 + contourBand * 0.045);

        // Living animated sunlit wind ripples & gentle cloud-light dapple drifting across the meadow
        float windWave1 = sin(dot(wp, vec2(0.26, 0.16)) - uTerrainTime * 1.15 + washA * 3.0);
        float windWave2 = sin(dot(wp, vec2(0.14, 0.32)) - uTerrainTime * 0.78 + washB * 2.4);
        float windSheen = (smoothstep(0.20, 0.96, windWave1) * 0.068 + smoothstep(0.35, 0.98, windWave2) * 0.026);
        grassCol *= (1.0 + windSheen) * mix(vec3(1.0), vec3(1.06, 1.05, 0.90), windSheen * 4.5);
        grassCol *= (0.93 + cloudWave * 0.13);

        // Rich multi-scale Simplex procedural sand with wind ripples, damp patches & smooth mineral granulation
        float sandDune   = tFbm4(wp * 0.48 + warp * 0.5);
        float sandRipple = sin(dot(wp, vec2(1.85, 1.10)) + washA * 4.5 + tNoise(wp * 0.9) * 1.4) * 0.5 + 0.5;
        float sandGrain  = tGrain(wp * 1.05);
        float sandMineral = tFbm(wp * 4.5 + vec2(2.3, -4.1));
        vec3 sandCol = mix(vec3(0.42, 0.31, 0.16), vec3(0.58, 0.47, 0.27), clamp(sandDune * 0.72 + sandRipple * 0.28, 0.0, 1.0));
        sandCol = mix(sandCol, sandCol * vec3(1.06, 1.03, 0.95), smoothstep(0.45, 0.80, sandMineral) * 0.45);
        sandCol *= (0.89 + sandGrain * 0.22);

        // Craggy multi-scale Simplex mountain rock with ridged strata, weathering & lichen
        float rockRidgeA = tRidged(wp * 0.55 + warp * 0.75);
        float rockRidgeB = tRidged(wp * 1.65 + vec2(-3.2, 5.4));
        float rockMottle = tFbm4(wp * 0.95 - vec2(2.1, 3.8));
        float rockGrain  = tGrain(wp * 1.0);
        float rockFiss   = rockRidgeA * 0.62 + rockRidgeB * 0.38;
        vec3 rockCol = mix(vec3(0.145, 0.142, 0.140), vec3(0.265, 0.258, 0.245), smoothstep(0.18, 0.62, rockFiss * 0.68 + rockMottle * 0.32));
        rockCol = mix(rockCol, vec3(0.375, 0.360, 0.335), smoothstep(0.58, 0.90, rockFiss) * 0.72);
        float lichenMask = smoothstep(0.56, 0.84, rockMottle) * smoothstep(0.45, 0.78, washB) * (1.0 - smoothstep(0.68, 0.92, rockFiss));
        rockCol = mix(rockCol, vec3(0.225, 0.245, 0.195), lichenMask * 0.48);
        rockCol *= (0.86 + rockGrain * 0.28);

        // Textured wind-drifted snow with cool shadow pockets & fine frost grain
        float snowDrift = tFbm4(wp * 0.55);
        float snowGrain = tGrain(wp * 1.1);
        vec3 snowCol = mix(vec3(0.54, 0.63, 0.76), vec3(0.68, 0.75, 0.84), smoothstep(0.24, 0.82, snowDrift));
        snowCol *= (0.94 + snowGrain * 0.12);

        // Noise-broken organic biome transitions (zero straight edges!)
        vec4 bw = max(vBiomeW, vec4(0.0));
        float bSum = max(0.001, bw.x + bw.y + bw.z + bw.w);
        bw /= bSum;
        float edgeN = (tFbm(wp * 0.62 + warp * 0.75) - 0.5) * 0.32 + (tNoise(wp * 2.6) - 0.5) * 0.14;
        vec4 edgeMask = bw * (1.0 - bw) * 4.0;
        bw.x = max(0.0, bw.x + edgeN * edgeMask.x);
        bw.y = max(0.0, bw.y - edgeN * edgeMask.y * 0.85);
        bw.z = max(0.0, bw.z - edgeN * edgeMask.z * 0.90);
        bw.w = max(0.0, bw.w - edgeN * edgeMask.w * 0.80);
        bw /= max(0.001, bw.x + bw.y + bw.z + bw.w);
        vec4 _terrainBiomeW = bw;
        vec3 terrainTexCol = grassCol * bw.x + sandCol * bw.y + rockCol * bw.z + snowCol * bw.w;

        // Native world-space building dirt splatting (deeply textured 3D-relief sandy loam!)
        float _dirtReliefMask = 0.0;
        vec2 wuv = clamp((vTerrainWorldPos.xz / uFogMapSize) + 0.5, 0.0, 1.0);
        vec2 wearSample = uWearEnabled > 0.5 ? texture2D(uWearTex, wuv).rg : vec2(0.0);
        if (wearSample.r > 0.015 || wearSample.g > 0.015) {
          float soilFbm = tFbm(wp * 0.95 + warp * 0.55);
          float clodTex = tFbm(wp * 2.35 + vec2(-1.8, 3.4));
          float soilGrit = tNoise(wp * 6.4) * 0.45 + tNoise(wp * 13.8) * 0.35 + tNoise(wp * 25.0) * 0.20;
          float pebLarge = smoothstep(0.72, 0.87, tNoise(wp * 6.4 + vec2(3.1, -5.7)));
          float pebRing  = smoothstep(0.62, 0.74, tNoise(wp * 6.4 + vec2(3.1, -5.7))) * (1.0 - pebLarge);
          float pebSmall = smoothstep(0.76, 0.91, tNoise(wp * 13.5 - vec2(4.7, 2.3)));
          float rutNoise = smoothstep(0.38, 0.72, tFbm(wp * vec2(1.4, 2.4) + vec2(-2.4, 5.1)));

          vec3 darkUmber = vec3(0.32, 0.225, 0.115);
          vec3 warmLoam  = vec3(0.56, 0.415, 0.215);
          vec3 drySand   = vec3(0.72, 0.565, 0.320);
          vec3 pebbleCol = vec3(0.62, 0.560, 0.460);

          vec3 soilCol = mix(darkUmber, warmLoam, smoothstep(0.18, 0.62, soilFbm * 0.65 + clodTex * 0.35));
          soilCol = mix(soilCol, drySand, smoothstep(0.52, 0.88, soilFbm * 0.60 + clodTex * 0.40) * 0.74 + rutNoise * 0.24);
          // Crisp granular grit + soft crevice rings around embedded pebbles
          soilCol *= (0.80 + soilGrit * 0.44);
          soilCol *= (1.0 - pebRing * 0.26);
          soilCol = mix(soilCol, pebbleCol * (0.90 + soilGrit * 0.22), clamp(pebLarge * 0.85 + pebSmall * 0.62, 0.0, 0.92));

          // Multi-frequency jagged grass-vs-dirt breakup so lush green grass grows organically into the sand!
          float edgeBreak = tFbm(wp * 1.45 + vec2(2.3, -1.7)) * 0.56 + tNoise(wp * 4.2) * 0.44;
          float dirtMask = smoothstep(0.15, 0.58, wearSample.r * 1.18 + (edgeBreak - 0.50) * 0.58)
                         * smoothstep(0.03, 0.14, wearSample.r);
          float mossMask = smoothstep(0.04, 0.38, wearSample.r) * (1.0 - dirtMask) * (0.42 + 0.58 * edgeBreak);
          _dirtReliefMask = dirtMask;

          terrainTexCol = mix(
            terrainTexCol,
            mix(terrainTexCol * vec3(1.12, 0.96, 0.66), vec3(0.24, 0.24, 0.078), 0.44),
            mossMask * 0.64
          );
          terrainTexCol = mix(terrainTexCol, soilCol, dirtMask * 0.95);
          terrainTexCol *= (1.0 - wearSample.g * 0.25);
        }

        // Universal subtle tactile micro-grain so no ground surface looks smooth or plastic
        float uniGrain = tGrain(wp * 0.95);
        terrainTexCol *= (0.955 + uniGrain * 0.09);

        diffuseColor.rgb *= terrainTexCol;

        if (uFogEnabled > 0.5) {
          vec2 fuv = clamp((vTerrainWorldPos.xz / uFogMapSize) + 0.5, 0.0, 1.0);
          float vis = texture2D(uFogTex, fuv).r;
          float exploredMask = smoothstep(0.08, 0.45, vis);
          float visibleMask = smoothstep(0.62, 0.94, vis);
          vec3 fogDim = diffuseColor.rgb * mix(0.50, 1.0, visibleMask);
          diffuseColor.rgb = mix(vec3(0.055, 0.075, 0.11), fogDim, exploredMask);
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          float gEps = 0.06;
          float gC = groundRelief(vTerrainWorldPos.xz, _terrainBiomeW);
          float gX = groundRelief(vTerrainWorldPos.xz + vec2(gEps, 0.0), _terrainBiomeW);
          float gZ = groundRelief(vTerrainWorldPos.xz + vec2(0.0, gEps), _terrainBiomeW);
          float reliefStrength = (_terrainBiomeW.x * 0.030 + _terrainBiomeW.y * 0.050 + _terrainBiomeW.z * 0.130 + _terrainBiomeW.w * 0.038)
                               * (1.0 - _dirtReliefMask * 0.75);
          vec3 gPerturbW = vec3((gC - gX) / gEps, 0.0, (gC - gZ) / gEps);
          vec3 gPerturbV = (viewMatrix * vec4(gPerturbW, 0.0)).xyz;
          normal = normalize(normal + gPerturbV * reliefStrength);
        }
        if (_dirtReliefMask > 0.02) {
          float sEps = 0.045;
          float hC = soilRelief(vTerrainWorldPos.xz);
          float hX = soilRelief(vTerrainWorldPos.xz + vec2(sEps, 0.0));
          float hZ = soilRelief(vTerrainWorldPos.xz + vec2(0.0, sEps));
          vec3 soilPerturbW = vec3((hC - hX) / sEps, 0.0, (hC - hZ) / sEps);
          vec3 soilPerturbV = (viewMatrix * vec4(soilPerturbW, 0.0)).xyz;
          normal = normalize(normal + soilPerturbV * (_dirtReliefMask * 0.095));
        }`
      );
  };
  mat.customProgramCacheKey = () => 'flagstead-aquarelle-terrain-v15-simplex';

  const terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = true;
  terrainMesh.name = 'terrain';

  // Animated 3D Ocean Shader — organic multi-octave FBM waves, turquoise shallows,
  // domain-warped coastal caustics, Fresnel sky reflection & lacy shoreline surf (zero ovals!)
  const waterGeo = new THREE.PlaneGeometry(worldW + 110, worldD + 110, 96, 96);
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
    uFogTex: fogUniforms.uFogTex,
    uFogEnabled: fogUniforms.uFogEnabled,
  };

  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float uTime;
      uniform sampler2D uDepthMap;
      uniform vec2 uMapSize;
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec2 uv = (wp.xz / uMapSize) + 0.5;
        float encoded = 0.0;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
          encoded = texture2D(uDepthMap, uv).r;
        }
        float shoreDamp = smoothstep(0.54, 0.28, encoded);
        // Three non-orthogonal rolling ocean swells (damped softly at the beach)
        float w1 = sin(dot(wp.xz, vec2(0.37, 0.19)) + uTime * 0.95);
        float w2 = sin(dot(wp.xz, vec2(-0.24, 0.44)) + uTime * 1.18 + 1.3) * 0.6;
        float w3 = sin(dot(wp.xz, vec2(0.61, -0.31)) - uTime * 1.42) * 0.35;
        wp.y += (w1 + w2 + w3) * 0.028 * (0.35 + 0.65 * shoreDamp);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uDepthMap;
      uniform vec2 uMapSize;
      uniform vec3 uSunDir;
      uniform sampler2D uFogTex;
      uniform float uFogEnabled;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += amp * vnoise(p);
          p = rot * p * 2.04 + vec2(1.7, 9.2);
          amp *= 0.5;
        }
        return v;
      }

      // Organic dual-direction wave height field (zero oval/grid pattern!)
      float waveH(vec2 xz, float t) {
        vec2 d1 = vec2(0.898, 0.438);   // +26 deg
        vec2 d2 = vec2(0.530, -0.848);  // -58 deg
        float h1 = fbm(xz * 0.42 + d1 * t * 0.34);
        float h2 = fbm(xz * 0.68 + d2 * t * 0.28 + vec2(5.2, -3.1));
        return h1 * 0.62 + h2 * 0.38;
      }

      void main() {
        vec2 uv = (vWorldPos.xz / uMapSize) + 0.5;
        float encoded = 0.0;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
          encoded = texture2D(uDepthMap, uv).r;
        }
        float shoreDist = (encoded - 0.5) * 1.85;
        float shallow = smoothstep(-0.98, 0.04, shoreDist);
        float midZone = smoothstep(-1.75, -0.35, shoreDist);

        // Layered natural ocean palette: deep sapphire -> cerulean -> crystal turquoise shallows
        vec3 deepCol = vec3(0.05, 0.24, 0.42);
        vec3 midCol  = vec3(0.09, 0.46, 0.62);
        vec3 shalCol = vec3(0.16, 0.68, 0.67);
        vec3 col = mix(deepCol, midCol, midZone);
        col = mix(col, shalCol, shallow * 0.92);

        // Finite-difference organic wave normals from dual scrolling FBM
        float eps = 0.20;
        float hc = waveH(vWorldPos.xz, uTime);
        float hx = waveH(vWorldPos.xz + vec2(eps, 0.0), uTime);
        float hz = waveH(vWorldPos.xz + vec2(0.0, eps), uTime);
        vec3 nrm = normalize(vec3((hc - hx) * 1.85, 1.0, (hc - hz) * 1.85));

        // Gentle depth/swell shading modulation
        col *= 0.88 + hc * 0.26;

        // Subtle organic domain-warped sunlit caustics ONLY in shallow coastal water
        if (shallow > 0.15) {
          vec2 warp = vec2(fbm(vWorldPos.xz * 0.55 + vec2(uTime * 0.18, 0.0)), fbm(vWorldPos.xz * 0.55 + vec2(0.0, -uTime * 0.16)));
          float cRaw = fbm(vWorldPos.xz * 1.15 + warp * 1.45 + vec2(uTime * 0.12));
          float caustic = smoothstep(0.56, 0.80, 1.0 - abs(cRaw - 0.5) * 4.2);
          col += vec3(0.24, 0.34, 0.30) * caustic * shallow * 0.42;
        }

        // Fresnel sky reflection for realistic glossy liquid water
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(nrm, viewDir), 0.0), 3.2);
        col = mix(col, vec3(0.65, 0.85, 0.97), clamp(fresnel * 0.58, 0.0, 0.52));

        // Crisp golden sun specular glints sparkling along organic wave ridges
        vec3 halfVec = normalize(uSunDir + viewDir);
        float spec = pow(max(dot(nrm, halfVec), 0.0), 64.0);
        float specSoft = pow(max(dot(nrm, halfVec), 0.0), 14.0);
        col += vec3(1.0, 0.95, 0.82) * (spec * 0.85 + specSoft * 0.16);

        // Soft feathered shoreline surf fading gently onto wet sand (no hard sharp ocean/beach cut!)
        float surfNoise = fbm(vWorldPos.xz * 1.05 + vec2(uTime * 0.18, -uTime * 0.12));
        float distWarp = shoreDist + (surfNoise - 0.5) * 0.22;
        float foamEdge = smoothstep(-0.22, -0.02, distWarp) * (1.0 - smoothstep(0.00, 0.12, distWarp));
        float surfRoll = smoothstep(0.40, 0.88, sin(distWarp * 22.0 - uTime * 1.85 + surfNoise * 3.6) * 0.5 + 0.5)
                       * smoothstep(-0.46, -0.06, shoreDist) * (1.0 - smoothstep(-0.01, 0.08, shoreDist));
        float foam = clamp((foamEdge * 0.58 + surfRoll * 0.34) * smoothstep(0.24, 0.72, surfNoise), 0.0, 0.74);
        col = mix(col, vec3(0.95, 0.98, 1.0), foam);

        // Smooth shoreline transparency fade from crystal turquoise shallows down to 0.0 on dry sand
        float shoreFade = smoothstep(0.07, -0.28, distWarp);
        float alpha = mix(0.95, 0.74, shallow) * shoreFade;
        if (uFogEnabled > 0.5) {
          vec2 fuv = clamp(uv, 0.0, 1.0);
          float vis = texture2D(uFogTex, fuv).r;
          float exploredMask = smoothstep(0.08, 0.45, vis);
          float visibleMask = smoothstep(0.62, 0.94, vis);
          col = mix(vec3(0.055, 0.075, 0.11), col * mix(0.50, 1.0, visibleMask), exploredMask);
          alpha = mix(0.96, alpha, exploredMask);
        }
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = WATER_LEVEL;
  waterMesh.name = 'water';

  // Atmospheric draped cloud-mist Fog of War shroud floating gently above trees & mountains!
  const shroudSegX = Math.max(24, Math.floor(segX / 2));
  const shroudSegZ = Math.max(24, Math.floor(segZ / 2));
  const fogShroudGeo = new THREE.PlaneGeometry(worldW + 14, worldD + 14, shroudSegX, shroudSegZ);
  fogShroudGeo.rotateX(-Math.PI / 2);
  const fPos = fogShroudGeo.attributes.position;
  for (let i = 0; i < fPos.count; i++) {
    const wx = fPos.getX(i);
    const wz = fPos.getZ(i);
    const { gx, gy } = worldToGridFloat(map, wx, wz);
    const elev = sampleElevationGrid(map, gx, gy);
    fPos.setY(i, Math.max(WATER_LEVEL, elev * ELEV_Y) + 4.35);
  }
  fogShroudGeo.computeVertexNormals();

  const fogShroudMat = new THREE.ShaderMaterial({
    uniforms: fogUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec3 vFogWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vFogWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uFogTex;
      uniform float uFogEnabled;
      uniform vec2 uFogMapSize;
      uniform float uFogTime;
      varying vec3 vFogWorldPos;

      float h21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vn(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1,0)), f.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), f.x), f.y);
      }
      float fbm3(vec2 p) {
        float v = 0.0; float a = 0.5;
        mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
        for (int i = 0; i < 3; i++) { v += a * vn(p); p = rot * p * 2.03 + vec2(2.3, 6.1); a *= 0.5; }
        return v;
      }
      void main() {
        if (uFogEnabled < 0.5) discard;
        vec2 rawUv = (vFogWorldPos.xz / uFogMapSize) + 0.5;
        bool inMap = rawUv.x >= 0.0 && rawUv.x <= 1.0 && rawUv.y >= 0.0 && rawUv.y <= 1.0;
        float vis = inMap ? texture2D(uFogTex, clamp(rawUv, 0.0, 1.0)).r : 0.0;
        float drift = fbm3(vFogWorldPos.xz * 0.085 + vec2(uFogTime * 0.035, -uFogTime * 0.022));
        float wisp = fbm3(vFogWorldPos.xz * 0.19 - vec2(uFogTime * 0.028, uFogTime * 0.019));
        float cloud = drift * 0.62 + wisp * 0.38;

        // Visible (vis >= 0.88): crystal clear; Explored (vis ~ 0.58): subtle veil; Unexplored (vis < 0.2): dark billowing shroud!
        float unexp = 1.0 - smoothstep(0.06, 0.42, vis);
        float expVeil = (1.0 - smoothstep(0.62, 0.94, vis)) * (1.0 - unexp);
        float alpha = clamp(unexp * (0.94 + cloud * 0.06) + expVeil * (0.18 + cloud * 0.09), 0.0, 0.98);
        if (alpha < 0.01) discard;

        vec3 unexploredCol = mix(vec3(0.055, 0.075, 0.115), vec3(0.145, 0.175, 0.235), cloud);
        vec3 veilCol = mix(vec3(0.11, 0.14, 0.19), vec3(0.20, 0.24, 0.30), cloud);
        vec3 col = mix(veilCol, unexploredCol, smoothstep(0.15, 0.85, unexp));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const fogShroudMesh = new THREE.Mesh(fogShroudGeo, fogShroudMat);
  fogShroudMesh.renderOrder = 18;
  fogShroudMesh.frustumCulled = false;
  fogShroudMesh.name = 'fogShroud';

  function updateFogTexture(curMap, fogEnabled) {
    fogUniforms.uFogEnabled.value = fogEnabled ? 1.0 : 0.0;
    fogShroudMesh.visible = !!fogEnabled;
    if (!fogEnabled) return;
    for (let py = 0; py < fogH; py++) {
      const wz = ((py / (fogH - 1)) - 0.5) * worldD;
      for (let px = 0; px < fogW; px++) {
        const wx = ((px / (fogW - 1)) - 0.5) * worldW;
        const { gx, gy } = worldToGridFloat(curMap, wx, wz);
        const ix = Math.max(0, Math.min(curMap.width - 1, Math.round(gx)));
        const iy = Math.max(0, Math.min(curMap.height - 1, Math.round(gy)));
        const e = curMap.explored[curMap.idx(ix, iy)];
        const val = e === 2 ? 255 : e === 1 ? 148 : 0;
        const di = (py * fogW + px) * 4;
        fogData[di] = val;
        fogData[di + 1] = val;
        fogData[di + 2] = val;
        fogData[di + 3] = 255;
      }
    }
    fogTex.needsUpdate = true;
  }

  const baseGeo = new THREE.BoxGeometry(worldW + 108, 3.2, worldD + 108);
  const baseMat = new THREE.MeshStandardMaterial({ color: '#14384e', roughness: 0.95 });
  const seaFloor = new THREE.Mesh(baseGeo, baseMat);
  seaFloor.position.y = -2.2;

  return {
    terrainMesh,
    waterMesh,
    waterUniforms,
    fogShroudMesh,
    fogUniforms,
    wearUniforms,
    updateFogTexture,
    updateWearTexture,
    seaFloor,
    dispose() {
      geo.dispose();
      mat.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      depthTex.dispose();
      fogShroudGeo.dispose();
      fogShroudMat.dispose();
      fogTex.dispose();
      wearTex.dispose();
      baseGeo.dispose();
      baseMat.dispose();
    },
  };
}

// Shared organic irregular worn-earth courtyard material + perimeter dressing caches
let yardDirtTex = null;
let yardDirtBumpTex = null;
let yardDirtMat = null;
let yardStoneMat = null;
let yardShrubMat = null;
let yardTuftMat = null;

function getYardDirtMaterial() {
  if (!yardDirtMat) {
    const s = 512;
    const c = document.createElement('canvas');
    c.width = s;
    c.height = s;
    const ctx = c.getContext('2d');

    // Paired 512x512 grayscale bump canvas for tactile sunlit soil roughness, ruts & gravel
    const bc = document.createElement('canvas');
    bc.width = s;
    bc.height = s;
    const bctx = bc.getContext('2d');
    bctx.fillStyle = '#707070';
    bctx.fillRect(0, 0, s, s);

    const cx = s * 0.5;
    const cy = s * 0.5;
    let seed = 8243;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

    // Rough jittered rounded-square courtyard silhouette (~12% corner radius + jagged earth-to-grass edge)
    const traceRoughSquare = (targetCtx, halfSpan, cornerR, jitterAmp, seedPhase = 0) => {
      targetCtx.beginPath();
      const segs = 128;
      const inner = halfSpan - cornerR;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // Superellipse-like rounded square projection along ray
        const maxC = Math.max(Math.abs(ca), Math.abs(sa)) || 1;
        const sx = (ca / maxC) * halfSpan;
        const sy = (sa / maxC) * halfSpan;
        // Clamp corners smoothly to cornerR arc
        const ax = Math.max(-inner, Math.min(inner, sx));
        const ay = Math.max(-inner, Math.min(inner, sy));
        const dx = sx - ax;
        const dy = sy - ay;
        const dl = Math.hypot(dx, dy);
        let px = ax;
        let py = ay;
        if (dl > 0.0001) {
          const cr = Math.min(cornerR, dl);
          px += (dx / dl) * cr;
          py += (dy / dl) * cr;
        }
        // Multi-frequency rough ragged edge wobble (crisp earthy chunks, never smooth oval!)
        const j = jitterAmp * (
          0.42 * Math.sin(a * 9.0 + seedPhase)
          + 0.30 * Math.cos(a * 17.0 - seedPhase * 1.4)
          + 0.18 * Math.sin(a * 29.0 + seedPhase * 2.1)
          + 0.10 * Math.cos(a * 47.0 - seedPhase * 0.7)
        );
        const nLen = Math.hypot(px, py) || 1;
        px += (px / nLen) * j;
        py += (py / nLen) * j;
        if (i === 0) targetCtx.moveTo(cx + px, cy + py);
        else targetCtx.lineTo(cx + px, cy + py);
      }
      targetCtx.closePath();
    };

    // Tightly eroded soil silhouette — strong under the building core, broken into rough irregular patches outward
    ctx.filter = 'blur(6px)';
    // Sparse mossy-loam outer wear patches (zero continuous rectangular frame!)
    traceRoughSquare(ctx, s * 0.43, s * 0.11, 24.0, 0.3);
    ctx.fillStyle = 'rgba(104, 108, 56, 0.28)';
    ctx.fill();
    traceRoughSquare(ctx, s * 0.38, s * 0.095, 20.0, 1.9);
    ctx.fillStyle = 'rgba(136, 114, 72, 0.60)';
    ctx.fill();
    traceRoughSquare(ctx, s * 0.31, s * 0.085, 16.0, 3.7);
    ctx.fillStyle = 'rgba(154, 128, 84, 0.88)';
    ctx.fill();
    ctx.filter = 'none';

    // Irregular bare-earth wear lobes breaking up the square perimeter organically
    for (let i = 0; i < 42; i++) {
      const a = rnd() * Math.PI * 2;
      const dist = s * (0.20 + rnd() * 0.22);
      const px = cx + Math.cos(a) * dist;
      const py = cy + Math.sin(a) * dist;
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(128, 106, 68, 0.36)' : 'rgba(156, 132, 88, 0.30)';
      ctx.beginPath();
      ctx.ellipse(px, py, 12 + rnd() * 24, 8 + rnd() * 18, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Clip detailed soil mottles, ruts, grit & pebbles cleanly inside the rough square alpha
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';

    // 1. ~180 irregular warm-tan & dark-umber soil clumps / mottles
    for (let i = 0; i < 180; i++) {
      const px = cx + (rnd() - 0.5) * s * 0.86;
      const py = cy + (rnd() - 0.5) * s * 0.86;
      const rx = 5 + rnd() * 20;
      const ry = 3 + rnd() * 14;
      const rot = rnd() * Math.PI;
      const dark = rnd() < 0.52;
      ctx.fillStyle = dark
        ? `rgba(98, 76, 46, ${0.14 + rnd() * 0.16})`
        : `rgba(196, 166, 114, ${0.13 + rnd() * 0.15})`;
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();

      bctx.fillStyle = dark ? 'rgba(56, 56, 56, 0.25)' : 'rgba(165, 165, 165, 0.22)';
      bctx.beginPath();
      bctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
      bctx.fill();
    }

    // 2. Subtle worn scuffs, cart tracks & dry-earth grain streaks
    ctx.lineCap = 'round';
    bctx.lineCap = 'round';
    for (let i = 0; i < 28; i++) {
      const x0 = cx + (rnd() - 0.5) * s * 0.72;
      const y0 = cy + (rnd() - 0.5) * s * 0.72;
      const ang = (rnd() < 0.5 ? 0 : Math.PI * 0.5) + (rnd() - 0.5) * 0.35;
      const len = 28 + rnd() * 76;
      const x1 = x0 + Math.cos(ang) * len;
      const y1 = y0 + Math.sin(ang) * len;
      const lw = 2.5 + rnd() * 5.0;
      const rut = rnd() < 0.55;
      ctx.strokeStyle = rut
        ? `rgba(88, 68, 40, ${0.18 + rnd() * 0.14})`
        : `rgba(202, 174, 124, ${0.14 + rnd() * 0.12})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) * 0.5 + (rnd() - 0.5) * 14, (y0 + y1) * 0.5 + (rnd() - 0.5) * 14, x1, y1);
      ctx.stroke();

      bctx.strokeStyle = rut ? 'rgba(32, 32, 32, 0.36)' : 'rgba(190, 190, 190, 0.24)';
      bctx.lineWidth = lw;
      bctx.beginPath();
      bctx.moveTo(x0, y0);
      bctx.lineTo(x1, y1);
      bctx.stroke();
    }

    // 3. ~1,800 fine 1-3px light-sand & dark-loam grit flecks (rough tactile soil!)
    for (let i = 0; i < 1800; i++) {
      const px = cx + (rnd() - 0.5) * s * 0.88;
      const py = cy + (rnd() - 0.5) * s * 0.88;
      const sz = 1.1 + rnd() * 2.4;
      const kind = rnd();
      if (kind < 0.45) {
        ctx.fillStyle = `rgba(74, 56, 32, ${0.28 + rnd() * 0.30})`;
        bctx.fillStyle = 'rgba(28, 28, 28, 0.52)';
      } else if (kind < 0.82) {
        ctx.fillStyle = `rgba(206, 178, 128, ${0.26 + rnd() * 0.26})`;
        bctx.fillStyle = 'rgba(210, 210, 210, 0.48)';
      } else {
        ctx.fillStyle = `rgba(116, 108, 86, ${0.30 + rnd() * 0.24})`;
        bctx.fillStyle = 'rgba(180, 180, 180, 0.42)';
      }
      ctx.fillRect(px, py, sz, sz * (0.75 + rnd() * 0.5));
      bctx.fillRect(px, py, sz, sz);
    }

    // 4. ~95 embedded gravel pebbles & stone chips with highlight/shadow shading in color + bump
    for (let i = 0; i < 95; i++) {
      const px = cx + (rnd() - 0.5) * s * 0.80;
      const py = cy + (rnd() - 0.5) * s * 0.80;
      const rx = 2.4 + rnd() * 4.4;
      const ry = 1.8 + rnd() * 3.2;
      const rot = rnd() * Math.PI;
      const v = 112 + Math.floor(rnd() * 68);
      // Tiny dark contact shadow under pebble
      ctx.fillStyle = 'rgba(54, 42, 26, 0.42)';
      ctx.beginPath();
      ctx.ellipse(px + 1.0, py + 1.2, rx * 1.06, ry * 1.06, rot, 0, Math.PI * 2);
      ctx.fill();
      // Pebble body
      ctx.fillStyle = `rgba(${v + 4}, ${v - 2}, ${v - 14}, ${0.72 + rnd() * 0.22})`;
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
      // Subtle top-left catchlight
      ctx.fillStyle = 'rgba(228, 216, 194, 0.34)';
      ctx.beginPath();
      ctx.ellipse(px - rx * 0.26, py - ry * 0.24, rx * 0.46, ry * 0.38, rot, 0, Math.PI * 2);
      ctx.fill();

      // Bump pebble crest
      bctx.fillStyle = 'rgba(242, 242, 242, 0.82)';
      bctx.beginPath();
      bctx.ellipse(px, py, rx * 0.96, ry * 0.96, rot, 0, Math.PI * 2);
      bctx.fill();
    }

    // Erode organic meadow-grass pockets back out around the mid-to-outer perimeter
    // so the REAL 3D green grass pokes straight through the thinning dirt — zero "doormat" edge!
    ctx.globalCompositeOperation = 'destination-out';
    ctx.filter = 'blur(3.5px)';
    for (let i = 0; i < 92; i++) {
      const a = rnd() * Math.PI * 2;
      // Keep cutouts strictly along outer mid-ring (strongest at edges, leaving core intact)
      const dist = s * (0.29 + Math.pow(rnd(), 0.72) * 0.21);
      const px = cx + Math.cos(a) * dist;
      const py = cy + Math.sin(a) * dist;
      const rx = 8 + rnd() * 20;
      const ry = 6 + rnd() * 14;
      const strength = Math.min(0.95, 0.35 + ((dist / s - 0.28) / 0.16) * 0.65);
      ctx.fillStyle = `rgba(0, 0, 0, ${strength})`;
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    // Smaller crisp nibbles breaking up remaining straight stretches
    ctx.filter = 'blur(1.2px)';
    for (let i = 0; i < 120; i++) {
      const a = rnd() * Math.PI * 2;
      const dist = s * (0.31 + rnd() * 0.19);
      const px = cx + Math.cos(a) * dist;
      const py = cy + Math.sin(a) * dist;
      ctx.fillStyle = `rgba(0, 0, 0, ${0.42 + rnd() * 0.50})`;
      ctx.beginPath();
      ctx.ellipse(px, py, 3 + rnd() * 8, 2 + rnd() * 6, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.filter = 'none';
    ctx.restore();

    yardDirtTex = new THREE.CanvasTexture(c);
    yardDirtTex.colorSpace = THREE.SRGBColorSpace;
    yardDirtTex.anisotropy = 8;

    yardDirtBumpTex = new THREE.CanvasTexture(bc);
    yardDirtBumpTex.anisotropy = 4;

    yardDirtMat = new THREE.MeshStandardMaterial({
      map: yardDirtTex,
      bumpMap: yardDirtBumpTex,
      bumpScale: 0.065,
      transparent: true,
      depthWrite: false,
      roughness: 0.99,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      alphaTest: 0.01,
    });
  }
  return yardDirtMat;
}

function getYardStoneMaterial() {
  if (!yardStoneMat) {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const ctx = c.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0.0, '#cbc7be');
    grad.addColorStop(0.55, '#aba69c');
    grad.addColorStop(1.0, '#7c7a72');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
    let seed = 4421;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 45; i++) {
      const dark = rnd() < 0.5;
      ctx.fillStyle = dark ? `rgba(92,88,80,${0.12 + rnd() * 0.10})` : `rgba(228,224,212,${0.12 + rnd() * 0.10})`;
      ctx.beginPath();
      ctx.ellipse(rnd() * s, rnd() * s, 6 + rnd() * 14, 4 + rnd() * 10, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    yardStoneMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88, metalness: 0.02 });
  }
  return yardStoneMat;
}

let lushBushCardMat = null;
let lushBushCoreMat = null;
function getLushBushMaterials() {
  if (!lushBushCoreMat) {
    lushBushCoreMat = new THREE.MeshStandardMaterial({ color: '#2b5418', roughness: 0.90, metalness: 0.0 });
  }
  if (!lushBushCardMat) {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, s, s);
    let seed = 7731;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    // Layered hand-painted leafy shrub dome (deep shadow bottom -> lush mid -> sunlit crown leaves!)
    for (let layer = 0; layer < 4; layer++) {
      const cnt = layer === 0 ? 34 : layer === 1 ? 42 : layer === 2 ? 34 : 20;
      for (let i = 0; i < cnt; i++) {
        const ang = rnd() * Math.PI * 2;
        const rad = Math.pow(rnd(), 0.58) * (layer === 0 ? 86 : layer === 1 ? 76 : layer === 2 ? 64 : 46);
        const lx = 128 + Math.cos(ang) * rad * 1.12;
        const ly = (layer === 0 ? 156 : layer === 1 ? 140 : layer === 2 ? 120 : 100) + Math.sin(ang) * rad * 0.78;
        if (ly > 236) continue;
        const rx = 18 + rnd() * 14 - layer * 2.2;
        const ry = 13 + rnd() * 10 - layer * 1.4;
        const rot = rnd() * Math.PI;
        // Upper-left sunlight gradient across leaves
        const sun = (1 - (ly / 220)) * 0.65 + (1 - (lx / 256)) * 0.35;
        let col;
        if (layer === 0) col = '#1f4212';
        else if (layer === 1) col = sun > 0.55 ? '#3e7322' : '#2e5819';
        else if (layer === 2) col = sun > 0.52 ? '#5d9830' : '#4a8025';
        else col = sun > 0.48 ? '#86be44' : '#6ca636';
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(lx, ly, Math.max(6, rx), Math.max(5, ry), rot, 0, Math.PI * 2);
        ctx.fill();
        if (layer >= 2 && rnd() < 0.55) {
          ctx.fillStyle = 'rgba(202, 236, 128, 0.24)';
          ctx.beginPath();
          ctx.ellipse(lx - rx * 0.22, ly - ry * 0.22, rx * 0.45, ry * 0.38, rot, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    lushBushCardMat = new THREE.MeshStandardMaterial({
      map: tex,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      roughness: 0.86,
      metalness: 0.0,
    });
  }
  return { coreMat: lushBushCoreMat, cardMat: lushBushCardMat };
}

let daisyClusterMat = null;
let buttercupClusterMat = null;
function getWildflowerClusterMaterials() {
  const buildFlowerTex = (isYellow) => {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, s, s);
    let seed = isYellow ? 9127 : 5209;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

    // Lush soft green leafy base rosette
    for (let i = 0; i < 24; i++) {
      const bx = 66 + rnd() * 124;
      const h = 58 + rnd() * 98;
      const lean = (bx - 128) * 0.65 + (rnd() - 0.5) * 46;
      const tx = bx + lean;
      const ty = 244 - h;
      const w = 11 + rnd() * 8;
      const grad = ctx.createLinearGradient(bx, 244, tx, ty);
      grad.addColorStop(0, '#2e5717');
      grad.addColorStop(0.55, '#52872b');
      grad.addColorStop(1, '#7eb43f');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - w * 0.4, 244);
      ctx.quadraticCurveTo((bx + tx) * 0.5 - w * 0.5, 244 - h * 0.5, tx, ty);
      ctx.quadraticCurveTo((bx + tx) * 0.5 + w * 0.5, 244 - h * 0.5, bx + w * 0.4, 244);
      ctx.closePath();
      ctx.fill();
    }
    // Crisp 5-petal botanical blossoms
    const blossoms = isYellow
      ? [[82, 146], [126, 98], [168, 128], [108, 168], [156, 174], [190, 158]]
      : [[74, 152], [116, 106], [156, 118], [186, 150], [98, 176], [142, 164], [128, 134]];
    for (const [fx, fy] of blossoms) {
      const jx = fx + (rnd() - 0.5) * 14;
      const jy = fy + (rnd() - 0.5) * 12;
      const pr = 11 + rnd() * 5;
      // Subtle slender stem
      ctx.strokeStyle = '#3f6e20';
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(jx * 0.7 + 128 * 0.3, 244); ctx.quadraticCurveTo(jx, (jy + 244) * 0.5, jx, jy); ctx.stroke();
      // Petals
      const pCount = isYellow ? 5 : 6;
      for (let p = 0; p < pCount; p++) {
        const a = (p / pCount) * Math.PI * 2 + rnd() * 0.25;
        ctx.fillStyle = isYellow ? (p % 2 ? '#ffe142' : '#f8cc26') : (p % 2 ? '#fffef8' : '#f0efe2');
        ctx.beginPath();
        ctx.ellipse(jx + Math.cos(a) * pr * 0.92, jy + Math.sin(a) * pr * 0.92, pr * 0.72, pr * 0.48, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = isYellow ? '#dc8c16' : '#f2be2e';
      ctx.beginPath(); ctx.arc(jx, jy, pr * 0.48, 0, Math.PI * 2); ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({
      map: tex,
      alphaTest: 0.28,
      side: THREE.DoubleSide,
      roughness: 0.85,
      metalness: 0.0,
    });
  };
  if (!daisyClusterMat) daisyClusterMat = buildFlowerTex(false);
  if (!buttercupClusterMat) buttercupClusterMat = buildFlowerTex(true);
  return { daisyMat: daisyClusterMat, buttercupMat: buttercupClusterMat };
}

function getYardTuftMaterial() {
  if (!yardTuftMat) {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = s;
    c.height = s;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, s, s);
    let seed = 3191;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 38; i++) {
      const bx = 54 + rnd() * 148;
      const h = 68 + rnd() * 124;
      const tx = bx + (bx - 128) * 0.56 + (rnd() - 0.5) * 44;
      const ty = 248 - h;
      const w = 7.0 + rnd() * 5.0;
      const grad = ctx.createLinearGradient(bx, 248, tx, ty);
      grad.addColorStop(0.0, '#528a29');
      grad.addColorStop(0.55, rnd() < 0.5 ? '#6ea63a' : '#79b240');
      grad.addColorStop(1.0, '#9ad056');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - w * 0.5, 248);
      ctx.quadraticCurveTo((bx + tx) * 0.5 - w * 0.25, 248 - h * 0.52, tx, ty);
      ctx.quadraticCurveTo((bx + tx) * 0.5 + w * 0.25, 248 - h * 0.52, bx + w * 0.5, 248);
      ctx.closePath();
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    yardTuftMat = new THREE.MeshStandardMaterial({
      map: tex,
      alphaTest: 0.30,
      side: THREE.DoubleSide,
      roughness: 0.88,
    });
  }
  return yardTuftMat;
}

// Visual center offsets matching scaled-up BUILDING_MODEL_SPECS in models3d.js so dirt yards hug each building!
export const YARD_OFFSETS = {
  headquarters: { radius: 3.15, back: 1.42, side: -0.22, scaleX: 1.16, scaleZ: 0.86, rot: 0.52 },
  woodcutter:   { radius: 2.15, back: 0.58, side: -0.42, scaleX: 1.12, scaleZ: 0.82, rot: 0.52 },
  forester:     { radius: 2.22, back: 0.64, side: -0.46, scaleX: 1.14, scaleZ: 0.82, rot: 0.52 },
  hunter:       { radius: 2.20, back: 0.60, side: -0.44, scaleX: 1.14, scaleZ: 0.82, rot: 0.52 },
  sawmill:      { radius: 2.62, back: 0.66, side: -0.78, scaleX: 1.18, scaleZ: 0.84, rot: 0.52 },
  quarry:       { radius: 2.75, back: 0.72, side: -0.92, scaleX: 1.20, scaleZ: 0.84, rot: 0.52 },
  mill:         { radius: 1.95, back: 0.56, side: -0.14, scaleX: 1.06, scaleZ: 0.82, rot: 0.42 },
  fortress:     { radius: 3.15, back: 0.45, side: 0.0,   scaleX: 1.0,  scaleZ: 1.0,  rot: 0.0 },
  farm:         { radius: 3.05, back: 0.40, side: 0.0,   scaleX: 1.0,  scaleZ: 1.0,  rot: 0.0 },
  storehouse:   { radius: 2.75, back: 0.35, side: 0.0,   scaleX: 1.0,  scaleZ: 1.0,  rot: 0.0 },
  pigfarm:      { radius: 2.85, back: 0.35, side: 0.0,   scaleX: 1.0,  scaleZ: 1.0,  rot: 0.0 },
  donkeyfarm:   { radius: 2.85, back: 0.35, side: 0.0,   scaleX: 1.0,  scaleZ: 1.0,  rot: 0.0 },
};

export function buildBuildingYardsMesh(state, opts = {}) {
  const group = new THREE.Group();
  const { map } = state;
  const showSteppingStones = opts.showSteppingStones !== false;
  const stoneTransforms = [];
  const boulderTransforms = [];
  const tuftTransforms = [];
  const flowerTransforms = [];
  const shrubTransforms = [];
  const logTransforms = [];
  const seAng = Math.atan2(0.866, 0.5); // ~1.047 rad SE doorway direction

  for (const bld of state.buildings.values()) {
    const def = BUILDING_DEFS[bld.type];
    const basePreset = YARD_OFFSETS[bld.type];
    const override = opts.yardOverrides?.[bld.type];
    const preset = (basePreset || override) ? { ...basePreset, ...override } : null;
    const radius = preset?.radius ?? (
      def?.size === SITE_TYPE.LARGE ? 2.75
        : def?.size === SITE_TYPE.MEDIUM ? 2.28
          : def?.size === SITE_TYPE.MINE ? 2.08
            : 1.92
    );
    const back = preset?.back || 0;
    const side = preset?.side || 0;
    const scaleX = preset?.scaleX || 1;
    const scaleZ = preset?.scaleZ || 1;
    const rot = preset?.rot || 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);

    const base = gridTo3D(map, bld.x, bld.y);
    const cx = base.x + (-0.5 * back + 0.866 * side);
    const cz = base.z + (-0.866 * back - 0.5 * side);

    const toRotatedWorld = (lx, lz) => [
      cx + lx * cosR - lz * sinR,
      cz + lx * sinR + lz * cosR,
    ];

    // Deterministic per-building ground dressing (stepping stones, embedded cobbles, tufts, flowers, clutter props)
    const bHash = hashInt((bld.id || 1) * 97 + bld.x * 13 + bld.y * 29);
    const flag = state.flags.get(bld.flagId);

    // 1. Flat irregular stepping-stone flagstones along the doorway entrance toward the flag
    if (flag && showSteppingStones) {
      const fp = gridTo3D(map, flag.x, flag.y);
      const stoneCnt = bld.type === 'headquarters' ? 7 : 3;
      const startT = bld.type === 'headquarters' ? 0.22 : 0.30;
      for (let k = 0; k < stoneCnt; k++) {
        const sh = hashInt(bHash + k * 53);
        const t = startT + (k / Math.max(1, stoneCnt - 1)) * (0.90 - startT);
        const sideJit = bld.type === 'headquarters'
          ? ((k % 2 === 0 ? -0.18 : 0.16) + (((sh & 255) / 255) - 0.5) * 0.16)
          : ((((sh & 255) / 255) - 0.5) * 0.26);
        const dx = fp.x - base.x;
        const dz = fp.z - base.z;
        const dLen = Math.hypot(dx, dz) || 1;
        const sx = base.x + dx * t + (-dz / dLen) * sideJit;
        const sz = base.z + dz * t + (dx / dLen) * sideJit;
        stoneTransforms.push({
          x: sx,
          y: sampleHeight3D(map, sx, sz) + 0.088,
          z: sz,
          ry: (((sh >>> 8) & 255) / 255) * Math.PI * 2,
          sx: 0.36 + (((sh >>> 16) & 63) / 63) * 0.20,
          sy: 0.078,
          sz: 0.26 + (((sh >>> 22) & 63) / 63) * 0.14,
        });
      }
      if (bld.type === 'headquarters') {
        for (const [fx, fz, fsx, fsz, fry] of [
          [0.02, 0.72, 0.36, 0.26, 0.5],
          [0.86, 0.56, 0.32, 0.24, 1.0],
        ]) {
          const sx = base.x + fx;
          const sz = base.z + fz;
          stoneTransforms.push({
            x: sx,
            y: sampleHeight3D(map, sx, sz) + 0.086,
            z: sz,
            ry: fry,
            sx: fsx,
            sy: 0.072,
            sz: fsz,
          });
        }
      }
    }

    // 2. Smooth rounded sunlit river-boulders tucked around the castle (zero faceted blocks!)
    if (bld.type === 'headquarters') {
      for (const [ox, oz, sVal, ry] of [
        [-3.48,  0.42, 0.26, 0.5],
        [-3.05,  0.72, 0.17, 1.3],
        [-1.30,  1.28, 0.18, 2.1],
        [ 1.98,  0.66, 0.28, 0.8],
        [ 2.40,  0.34, 0.16, 1.7],
        [-3.70, -1.20, 0.24, 2.6],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.02, z: bz, ry, s: sVal });
      }
      // Small stack of 3 dark-bark timber logs with pale cream cut ends outside left crate corner
      const lxBase = base.x - 3.30;
      const lzBase = base.z + 1.04;
      const lyBase = sampleHeight3D(map, lxBase, lzBase);
      logTransforms.push(
        { x: lxBase,        y: lyBase + 0.072, z: lzBase,        ry: 0.52, len: 0.94, r: 0.074 },
        { x: lxBase + 0.10, y: lyBase + 0.072, z: lzBase + 0.14, ry: 0.49, len: 0.90, r: 0.070 },
        { x: lxBase + 0.05, y: lyBase + 0.182, z: lzBase + 0.07, ry: 0.55, len: 0.86, r: 0.068 },
      );
    } else {
      const cobbleCnt = 2 + (bHash & 1);
      for (let k = 0; k < cobbleCnt; k++) {
        const sh = hashInt(bHash + 311 + k * 71);
        const ang = seAng + 1.0 + (k / cobbleCnt) * (Math.PI * 2 - 2.0);
        const dist = radius * (0.64 + (((sh >>> 8) & 63) / 63) * 0.24);
        const [bx, bz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.88 * scaleZ);
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.02, z: bz, ry: k * 1.4, s: 0.18 });
      }
    }

    // Extra scattered 3D micro pebbles resting right in HQ's warm dirt beside flagstones, crates, logs & path edges
    if (bld.type === 'headquarters') {
      for (const [px, pz, pScale] of [
        [ 0.12, 1.08, 0.078], [ 0.52, 1.24, 0.062], [ 0.88, 1.02, 0.088], [ 0.32, 1.62, 0.072],
        [ 1.06, 1.54, 0.095], [ 0.76, 0.92, 0.068], [ 0.44, 0.98, 0.075], [ 0.92, 1.18, 0.064],
        [-2.78, 0.56, 0.082], [-3.12, 0.36, 0.060], [-2.52, 0.86, 0.066], [-1.52, 1.06, 0.074],
        [-0.86, 0.94, 0.058], [ 1.52, 0.54, 0.080], [ 1.84, 0.24, 0.064], [ 1.18, 0.68, 0.055],
      ]) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.028, z: bz, ry: (px * 7 + pz * 11), s: pScale });
      }
    }

    // 3. Soft feathery sunlit meadow grass clumps framing HQ's props & outer yard
    if (bld.type === 'headquarters') {
      const hqTufts = [
        [-3.75,  0.08, 1.05], [-3.22,  0.60, 0.96], [-2.55,  0.90, 0.94],
        [-2.10,  1.15, 0.88], [-1.52,  1.32, 0.90], [-0.90,  1.18, 0.84],
        [ 1.38,  1.06, 0.86], [ 1.88,  0.86, 0.92], [ 2.42,  0.54, 0.95],
        [ 2.55, -0.18, 0.92], [-2.95, -0.45, 0.96], [ 0.08,  1.35, 0.72],
        [-2.80,  1.28, 0.84], [ 1.15,  1.48, 0.76],
      ];
      for (let k = 0; k < hqTufts.length; k++) {
        const [ox, oz, sc] = hqTufts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.25 + k * 0.72, s: sc });
      }
      // Lush white daisy & bright yellow buttercup botanical clusters cleanly framing HQ!
      const hqFlowers = [
        [-3.95,  0.22, 0.72, false], [-3.52,  0.76, 0.64, false],
        [-2.58,  1.26, 0.68, true],  [-2.08,  1.48, 0.72, false],
        [-1.62,  1.54, 0.66, false], [-1.12,  1.46, 0.62, true],
        [ 1.62,  1.04, 0.68, false], [ 2.02,  0.96, 0.70, true],
        [ 2.54,  0.66, 0.64, false], [ 2.86,  0.34, 0.72, true],
        [-3.68, -0.95, 0.62, false],
      ];
      for (let k = 0; k < hqFlowers.length; k++) {
        const [ox, oz, sc, isYellow] = hqFlowers[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.1 + k * 0.6, s: sc, isYellow });
      }
      // Lush painterly leaf-cluster bushes hugging HQ's exact reference positions!
      for (const [ox, oz, sc, ry] of [
        [-3.52, -0.22, 1.02, 0.4],  // far-left behind crates
        [-2.22,  1.06, 0.92, 1.1],  // front-left beside front-bottom tower & logs
        [ 1.62,  0.40, 0.88, 2.0],  // front-right beside tile pile/wall
        [ 2.28, -0.46, 0.98, 2.7],  // behind far-right corner tower
        [-3.72, -1.55, 0.82, 0.9],  // rear-left meadow accent
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else if (bld.type === 'woodcutter' || bld.type === 'forester') {
      // Tasteful custom framing for 2.5D cottages matching HQ's look-dev standard!
      const isFor = bld.type === 'forester';
      const microPebbles = [
        [ 0.16, 0.62, 0.068], [ 0.52, 0.72, 0.058], [ 0.84, 0.52, 0.064],
        [-1.12, 0.92, 0.070], [-1.72, 0.88, 0.060], [-0.42, 0.84, 0.056],
      ];
      for (const [px, pz, pScale] of microPebbles) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.025, z: bz, ry: px * 9 + pz * 7, s: pScale });
      }
      const tuftPts = isFor ? [
        [-2.62,  0.22, 0.92], [-2.28,  0.96, 0.88], [-1.62,  1.24, 0.82],
        [-0.78,  1.10, 0.84], [ 1.18,  0.42, 0.88], [ 1.46, -0.35, 0.90],
        [-2.35, -0.95, 0.92], [ 0.82,  0.98, 0.76],
      ] : [
        [-2.58,  0.18, 0.90], [-2.18,  0.98, 0.86], [-1.32,  1.16, 0.80],
        [-0.36,  1.06, 0.82], [ 1.15,  0.48, 0.86], [ 1.44, -0.28, 0.88],
        [-2.28, -0.98, 0.90], [ 0.78,  0.95, 0.74],
      ];
      for (let k = 0; k < tuftPts.length; k++) {
        const [ox, oz, sc] = tuftPts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.3 + k * 0.75, s: sc });
      }
      const flwPts = [
        [-2.64,  0.45, 0.64, false], [-2.02,  1.22, 0.62, true],
        [-0.95,  1.34, 0.60, false], [ 1.48,  0.62, 0.64, isFor],
        [ 1.66,  0.14, 0.62, !isFor], [-2.42, -0.78, 0.60, false],
      ];
      for (let k = 0; k < flwPts.length; k++) {
        const [ox, oz, sc, isYellow] = flwPts[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.2 + k * 0.7, s: sc, isYellow });
      }
      // Corner volumetric bushes safely OUTSIDE the sprite cutout silhouette
      for (const [ox, oz, sc, ry] of [
        [-2.48, -0.45, 0.82, 0.6],
        [ 1.54, -0.18, 0.80, 2.2],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else if (bld.type === 'hunter') {
      for (const [px, pz, pScale] of [
        [ 0.14, 0.64, 0.068], [ 0.54, 0.74, 0.058], [ 0.84, 0.52, 0.064],
        [-1.30, 0.86, 0.072], [-1.88, 0.90, 0.062], [-0.46, 0.88, 0.058],
      ]) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.025, z: bz, ry: px * 8 + pz * 6, s: pScale });
      }
      const tuftPts = [
        [-2.68,  0.20, 0.90], [-2.26,  1.02, 0.86], [-1.42,  1.22, 0.82],
        [-0.42,  1.10, 0.82], [ 1.24,  0.52, 0.86], [ 1.54, -0.26, 0.88],
        [-2.40, -0.96, 0.90], [ 0.80,  0.96, 0.76],
      ];
      for (let k = 0; k < tuftPts.length; k++) {
        const [ox, oz, sc] = tuftPts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.4 + k * 0.72, s: sc });
      }
      const flwPts = [
        [-2.66,  0.48, 0.62, true], [-2.04,  1.28, 0.64, false],
        [-0.98,  1.32, 0.60, true], [ 1.52,  0.60, 0.64, false],
        [ 1.72,  0.14, 0.60, true], [-2.48, -0.78, 0.62, false],
      ];
      for (let k = 0; k < flwPts.length; k++) {
        const [ox, oz, sc, isYellow] = flwPts[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.3 + k * 0.65, s: sc, isYellow });
      }
      for (const [ox, oz, sc, ry] of [
        [-2.58, -0.48, 0.84, 0.8],
        [ 1.56, -0.22, 0.80, 2.4],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else if (bld.type === 'sawmill') {
      for (const [px, pz, pScale] of [
        [ 0.24, 0.64, 0.070], [ 0.64, 0.72, 0.060], [ 0.92, 0.50, 0.066],
        [-2.20, 1.08, 0.072], [-1.30, 1.24, 0.064], [-0.42, 0.96, 0.058],
      ]) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.025, z: bz, ry: px * 7 + pz * 9, s: pScale });
      }
      const tuftPts = [
        [-3.28,  0.34, 0.92], [-2.76,  1.26, 0.86], [-1.72,  1.42, 0.84],
        [-0.68,  1.28, 0.84], [ 1.38,  0.54, 0.86], [ 1.68, -0.28, 0.88],
        [-2.96, -0.88, 0.90], [ 0.86,  1.02, 0.76],
      ];
      for (let k = 0; k < tuftPts.length; k++) {
        const [ox, oz, sc] = tuftPts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.2 + k * 0.78, s: sc });
      }
      const flwPts = [
        [-3.20,  0.64, 0.64, false], [-2.42,  1.46, 0.64, true],
        [-1.18,  1.52, 0.60, false], [ 1.56,  0.62, 0.64, true],
        [ 1.78,  0.14, 0.62, false], [-3.06, -0.66, 0.60, true],
      ];
      for (let k = 0; k < flwPts.length; k++) {
        const [ox, oz, sc, isYellow] = flwPts[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.1 + k * 0.7, s: sc, isYellow });
      }
      // Bushes cleanly behind rear-left plank pile & far-right wall, never clipping timber deck!
      for (const [ox, oz, sc, ry] of [
        [-3.18, -0.52, 0.88, 0.5],
        [ 1.64, -0.26, 0.82, 2.3],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else if (bld.type === 'quarry') {
      // Rounded quarry boulders & dusty micro-pebbles around cliff steps, barrels & stone pallets
      for (const [ox, oz, sVal, ry] of [
        [-3.48,  0.56, 0.24, 0.6], [-2.78,  1.16, 0.20, 1.4], [-1.92,  1.24, 0.16, 2.2],
        [ 1.66,  0.46, 0.18, 0.9], [-3.22, -0.34, 0.22, 2.5],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.02, z: bz, ry, s: sVal });
      }
      for (const [px, pz, pScale] of [
        [ 0.28, 0.64, 0.072], [ 0.68, 0.72, 0.064], [ 0.94, 0.48, 0.068],
        [-2.38, 0.98, 0.078], [-1.42, 1.18, 0.068], [-0.46, 1.04, 0.062],
        [-3.02, 0.88, 0.082], [-2.68, 0.74, 0.060],
      ]) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.025, z: bz, ry: px * 10 + pz * 7, s: pScale });
      }
      const tuftPts = [
        [-3.68,  0.22, 0.90], [-3.12,  1.28, 0.86], [-2.12,  1.46, 0.82],
        [-0.86,  1.32, 0.82], [ 1.48,  0.62, 0.86], [ 1.78, -0.22, 0.88],
      ];
      for (let k = 0; k < tuftPts.length; k++) {
        const [ox, oz, sc] = tuftPts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.3 + k * 0.75, s: sc });
      }
      const flwPts = [
        [-3.58,  0.54, 0.60, true], [-2.66,  1.48, 0.58, false],
        [ 1.62,  0.66, 0.62, true], [ 1.84,  0.14, 0.60, false],
      ];
      for (let k = 0; k < flwPts.length; k++) {
        const [ox, oz, sc, isYellow] = flwPts[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.2 + k * 0.6, s: sc, isYellow });
      }
      for (const [ox, oz, sc, ry] of [
        [-3.62, -0.68, 0.88, 0.5],
        [ 1.70, -0.24, 0.82, 2.2],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else if (bld.type === 'mill') {
      for (const [px, pz, pScale] of [
        [ 0.06, 0.58, 0.066], [ 0.44, 0.68, 0.058], [ 0.72, 0.52, 0.062],
        [-0.98, 0.78, 0.068], [-1.36, 0.52, 0.060], [ 1.18, 0.48, 0.060],
      ]) {
        const bx = base.x + px;
        const bz = base.z + pz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.025, z: bz, ry: px * 9 + pz * 8, s: pScale });
      }
      const tuftPts = [
        [-1.88,  0.18, 0.90], [-1.52,  0.96, 0.86], [-0.72,  1.06, 0.82],
        [ 1.48,  0.56, 0.84], [ 1.66, -0.18, 0.86], [-1.72, -0.78, 0.88],
      ];
      for (let k = 0; k < tuftPts.length; k++) {
        const [ox, oz, sc] = tuftPts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: 0.25 + k * 0.72, s: sc });
      }
      const flwPts = [
        [-1.92,  0.48, 0.64, false], [-1.28,  1.12, 0.64, true],
        [-0.58,  1.18, 0.60, false], [ 1.56,  0.64, 0.64, true],
        [ 1.74,  0.12, 0.62, false], [-1.78, -0.58, 0.62, true],
      ];
      for (let k = 0; k < flwPts.length; k++) {
        const [ox, oz, sc, isYellow] = flwPts[k];
        const fx = base.x + ox;
        const fz = base.z + oz;
        flowerTransforms.push({ x: fx, y: sampleHeight3D(map, fx, fz) - 0.01, z: fz, ry: 0.15 + k * 0.65, s: sc, isYellow });
      }
      for (const [ox, oz, sc, ry] of [
        [-1.78, -0.28, 0.82, 0.7],
        [ 1.56, -0.34, 0.80, 2.1],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry, s: sc });
      }
    } else {
      const tuftCnt = 8 + (bHash % 5);
      for (let k = 0; k < tuftCnt; k++) {
        const sh = hashInt(bHash + 613 + k * 41);
        const ang = (k / tuftCnt) * Math.PI * 2 + (((sh & 255) / 255) - 0.5) * 0.34;
        let dAng = Math.atan2(Math.sin(ang - seAng), Math.cos(ang - seAng));
        if (Math.abs(dAng) < 0.48) continue;
        const dist = radius * (0.72 + (((sh >>> 8) & 63) / 63) * 0.28);
        const [tx, tz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.90 * scaleZ);
        tuftTransforms.push({ x: tx, y: sampleHeight3D(map, tx, tz) - 0.01, z: tz, ry: k * 0.9, s: 0.78 });
      }
      for (let k = 0; k < 2; k++) {
        const sh = hashInt(bHash + 997 + k * 83);
        const ang = [seAng + 1.9, seAng - 1.6][k];
        const dist = radius * 0.76;
        const [bx, bz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.88 * scaleZ);
        shrubTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz), z: bz, ry: sh * 0.01, s: 0.85 });
      }
    }
  }

  const dummy = new THREE.Object3D();

  // Instanced flat irregular flagstones (smooth rounded tops matching reference entrance!)
  if (stoneTransforms.length > 0) {
    const stoneGeo = new THREE.CylinderGeometry(0.45, 0.52, 1.0, 9);
    const stoneInst = new THREE.InstancedMesh(stoneGeo, getYardStoneMaterial(), stoneTransforms.length);
    stoneTransforms.forEach((st, idx) => {
      dummy.position.set(st.x, st.y, st.z);
      dummy.rotation.set(0, st.ry, 0);
      dummy.scale.set(st.sx, st.sy, st.sz);
      dummy.updateMatrix();
      stoneInst.setMatrixAt(idx, dummy.matrix);
    });
    stoneInst.receiveShadow = true;
    stoneInst.castShadow = false;
    stoneInst.frustumCulled = false;
    stoneInst.renderOrder = 4;
    group.add(stoneInst);
  }

  // Smooth rounded sunlit river-boulders (zero angular faceted edges!)
  if (boulderTransforms.length > 0) {
    const bGeo = new THREE.SphereGeometry(1.0, 12, 9);
    const bInst = new THREE.InstancedMesh(bGeo, getYardStoneMaterial(), boulderTransforms.length);
    boulderTransforms.forEach((bd, idx) => {
      dummy.position.set(bd.x, bd.y, bd.z);
      dummy.rotation.set(0.08, bd.ry, 0.05);
      dummy.scale.set(bd.s * 1.18, bd.s * 0.62, bd.s * 0.96);
      dummy.updateMatrix();
      bInst.setMatrixAt(idx, dummy.matrix);
    });
    bInst.castShadow = true;
    bInst.receiveShadow = true;
    bInst.frustumCulled = false;
    group.add(bInst);
  }

  // Stacked timber logs with dark bark AND bright warm cream cut-wood end disks!
  if (logTransforms.length > 0) {
    const logGeo = new THREE.CylinderGeometry(1.0, 1.0, 1.0, 10);
    logGeo.rotateZ(Math.PI / 2);
    const logMat = new THREE.MeshStandardMaterial({ color: '#6b4526', roughness: 0.90, metalness: 0.0 });
    const logInst = new THREE.InstancedMesh(logGeo, logMat, logTransforms.length);
    const endGeo = new THREE.CircleGeometry(0.92, 10);
    const endMat = new THREE.MeshStandardMaterial({ color: '#e2c494', roughness: 0.82, side: THREE.DoubleSide });
    const endInst = new THREE.InstancedMesh(endGeo, endMat, logTransforms.length * 2);
    logTransforms.forEach((lg, idx) => {
      dummy.position.set(lg.x, lg.y, lg.z);
      dummy.rotation.set(0, lg.ry, 0);
      dummy.scale.set(lg.len, lg.r, lg.r);
      dummy.updateMatrix();
      logInst.setMatrixAt(idx, dummy.matrix);
      const dx = Math.cos(lg.ry) * lg.len * 0.505;
      const dz = -Math.sin(lg.ry) * lg.len * 0.505;
      for (let side = 0; side < 2; side++) {
        const sgn = side === 0 ? 1 : -1;
        dummy.position.set(lg.x + dx * sgn, lg.y, lg.z + dz * sgn);
        dummy.rotation.set(0, lg.ry + Math.PI * 0.5, 0);
        dummy.scale.set(lg.r, lg.r, 1);
        dummy.updateMatrix();
        endInst.setMatrixAt(idx * 2 + side, dummy.matrix);
      }
    });
    logInst.castShadow = true;
    logInst.receiveShadow = true;
    logInst.frustumCulled = false;
    endInst.frustumCulled = false;
    group.add(logInst, endInst);
  }

  // Feathery sunlit meadow grass clumps (3 crossed tapered blades cards)
  if (tuftTransforms.length > 0) {
    const tGeo = new THREE.PlaneGeometry(0.46, 0.38);
    tGeo.translate(0, 0.18, 0);
    const tMat = getYardTuftMaterial();
    for (let p = 0; p < 2; p++) {
      const tInst = new THREE.InstancedMesh(tGeo.clone(), tMat, tuftTransforms.length);
      tuftTransforms.forEach((tf, idx) => {
        dummy.position.set(tf.x, tf.y, tf.z);
        dummy.rotation.set(0, tf.ry + p * Math.PI * 0.5, 0);
        dummy.scale.setScalar(tf.s);
        dummy.updateMatrix();
        tInst.setMatrixAt(idx, dummy.matrix);
      });
      tInst.frustumCulled = false;
      group.add(tInst);
    }
  }

  // Crisp botanical White Daisy & Yellow Buttercup wildflower cluster cards
  if (flowerTransforms.length > 0) {
    const { daisyMat, buttercupMat } = getWildflowerClusterMaterials();
    for (const isYellow of [false, true]) {
      const subset = flowerTransforms.filter((f) => Boolean(f.isYellow) === isYellow);
      if (!subset.length) continue;
      const fGeo = new THREE.PlaneGeometry(0.76, 0.62);
      fGeo.translate(0, 0.28, 0);
      const mat = isYellow ? buttercupMat : daisyMat;
      for (let p = 0; p < 2; p++) {
        const fInst = new THREE.InstancedMesh(fGeo.clone(), mat, subset.length);
        subset.forEach((fl, idx) => {
          dummy.position.set(fl.x, fl.y, fl.z);
          dummy.rotation.set(0, fl.ry + p * Math.PI * 0.5, 0);
          dummy.scale.setScalar(fl.s);
          dummy.updateMatrix();
          fInst.setMatrixAt(idx, dummy.matrix);
        });
        fInst.frustumCulled = false;
        group.add(fInst);
      }
    }
  }

  // Lush volumetric clustered 3D leafy bushes (plump overlapping sunlit-to-shaded foliage puffs — zero pinwheel cards!)
  if (shrubTransforms.length > 0) {
    const puffOffsets = [
      [ 0.00, 0.24,  0.00, 0.28, '#3f7520'],
      [-0.18, 0.17,  0.10, 0.22, '#2d5c16'],
      [ 0.19, 0.16,  0.08, 0.21, '#316218'],
      [-0.10, 0.20, -0.17, 0.21, '#295214'],
      [ 0.14, 0.20, -0.14, 0.20, '#376b1b'],
      [-0.08, 0.34,  0.06, 0.19, '#64a232'],
      [ 0.09, 0.31,  0.07, 0.17, '#58942c'],
      [-0.03, 0.41, -0.02, 0.16, '#84bc42'],
    ];
    // Textured painterly mottled leaf material with per-instance color tint!
    const leafTexCanvas = document.createElement('canvas');
    leafTexCanvas.width = 128; leafTexCanvas.height = 128;
    const lctx = leafTexCanvas.getContext('2d');
    lctx.fillStyle = '#e6ebd8';
    lctx.fillRect(0, 0, 128, 128);
    let ls = 6311;
    const lrnd = () => { ls = (ls * 1664525 + 1013904223) >>> 0; return ls / 4294967296; };
    for (let i = 0; i < 160; i++) {
      lctx.fillStyle = lrnd() < 0.5 ? 'rgba(92, 128, 56, 0.34)' : 'rgba(255, 255, 224, 0.28)';
      lctx.beginPath();
      lctx.ellipse(lrnd() * 128, lrnd() * 128, 8 + lrnd() * 10, 5 + lrnd() * 7, lrnd() * Math.PI, 0, Math.PI * 2);
      lctx.fill();
    }
    const leafTex = new THREE.CanvasTexture(leafTexCanvas);
    leafTex.colorSpace = THREE.SRGBColorSpace;
    const bushMat = new THREE.MeshStandardMaterial({ map: leafTex, roughness: 0.86, metalness: 0.0 });
    const puffGeo = new THREE.SphereGeometry(1.0, 10, 8);
    const totalPuffs = shrubTransforms.length * puffOffsets.length;
    const bushInst = new THREE.InstancedMesh(puffGeo, bushMat, totalPuffs);
    const cTmp = new THREE.Color();
    let idx = 0;
    for (const sb of shrubTransforms) {
      const cosY = Math.cos(sb.ry);
      const sinY = Math.sin(sb.ry);
      for (const [ox, oy, oz, rad, hex] of puffOffsets) {
        const wx = sb.x + (ox * cosY - oz * sinY) * sb.s;
        const wz = sb.z + (ox * sinY + oz * cosY) * sb.s;
        dummy.position.set(wx, sb.y + oy * sb.s * 0.85, wz);
        dummy.rotation.set(0, sb.ry + idx * 0.5, 0);
        dummy.scale.set(rad * 1.18 * sb.s, rad * 0.86 * sb.s, rad * 1.06 * sb.s);
        dummy.updateMatrix();
        bushInst.setMatrixAt(idx, dummy.matrix);
        bushInst.setColorAt(idx, cTmp.set(hex));
        idx++;
      }
    }
    if (bushInst.instanceColor) bushInst.instanceColor.needsUpdate = true;
    bushInst.castShadow = true;
    bushInst.receiveShadow = true;
    bushInst.frustumCulled = false;
    group.add(bushInst);
  }

  return group;
}

// Cached seamless procedural CanvasTexture materials for clean packed-earth dirt paths,
// continuous cobblestone main roads, and 360° radial junction pads (zero square overhang artifacts!)
let dirtRoadMatCache = null;
let stoneRoadMatCache = null;
let dirtPadMatCache = null;
let stonePadMatCache = null;

function createRoadTexture(isStone) {
  const w = isStone ? 256 : 512;
  const h = isStone ? 256 : 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  let bumpCanvas = null;
  let bctx = null;
  if (!isStone) {
    bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = w; bumpCanvas.height = h;
    bctx = bumpCanvas.getContext('2d');
    bctx.fillStyle = '#787878';
    bctx.fillRect(0, 0, w, h);
  }

  let s = isStone ? 9187 : 4219;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

  if (!isStone) {
    // Bright sunlit golden-sand footpath with worn dual tracks, clods, 2400 grit flecks & 115 shaded pebbles!
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, 'rgba(202, 168, 108, 0.00)');
    grad.addColorStop(0.14, 'rgba(190, 154, 96, 0.56)');
    grad.addColorStop(0.28, 'rgba(220, 186, 126, 0.90)');
    grad.addColorStop(0.42, 'rgba(206, 170, 110, 0.94)'); // subtle left worn wheel/foot track
    grad.addColorStop(0.50, 'rgba(236, 206, 148, 0.96)'); // slightly brighter sunlit center ridge
    grad.addColorStop(0.58, 'rgba(206, 170, 110, 0.94)'); // subtle right worn track
    grad.addColorStop(0.72, 'rgba(220, 186, 126, 0.90)');
    grad.addColorStop(0.86, 'rgba(190, 154, 96, 0.56)');
    grad.addColorStop(1.00, 'rgba(202, 168, 108, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Track depression in bump map
    const bGrad = bctx.createLinearGradient(0, 0, w, 0);
    bGrad.addColorStop(0.00, '#808080');
    bGrad.addColorStop(0.38, '#585858');
    bGrad.addColorStop(0.50, '#a8a8a8');
    bGrad.addColorStop(0.62, '#585858');
    bGrad.addColorStop(1.00, '#808080');
    bctx.fillStyle = bGrad;
    bctx.fillRect(0, 0, w, h);

    // ~260 irregular warm-tan & dark-umber soil clumps / clods (seamless vertically)
    for (let i = 0; i < 260; i++) {
      const x = 44 + rnd() * (w - 88);
      const y = rnd() * h;
      const rx = 8.0 + rnd() * 22.0;
      const ry = 5.0 + rnd() * 14.0;
      const rot = rnd() * Math.PI;
      const dark = rnd() < 0.52;
      const col = dark
        ? `rgba(154, 118, 70, ${0.18 + rnd() * 0.16})`
        : `rgba(244, 218, 164, ${0.16 + rnd() * 0.14})`;
      const bcol = dark ? 'rgba(42, 42, 42, 0.28)' : 'rgba(202, 202, 202, 0.26)';
      const drawAt = (yy) => {
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.ellipse(x, yy, rx, ry, rot, 0, Math.PI * 2); ctx.fill();
        bctx.fillStyle = bcol;
        bctx.beginPath(); bctx.ellipse(x, yy, rx, ry, rot, 0, Math.PI * 2); bctx.fill();
      };
      drawAt(y);
      if (y < ry + 4) drawAt(y + h);
      if (y > h - ry - 4) drawAt(y - h);
    }

    // ~2,400 crisp fine sand & dark-loam tactile grit flecks
    for (let i = 0; i < 2400; i++) {
      const x = 36 + rnd() * (w - 72);
      const y = rnd() * h;
      const sz = 1.4 + rnd() * 2.8;
      const dark = rnd() < 0.48;
      ctx.fillStyle = dark
        ? `rgba(116, 86, 48, ${0.26 + rnd() * 0.26})`
        : `rgba(248, 224, 174, ${0.24 + rnd() * 0.26})`;
      ctx.fillRect(x, y, sz, sz * (0.7 + rnd() * 0.5));
      bctx.fillStyle = dark ? 'rgba(20, 20, 20, 0.52)' : 'rgba(235, 235, 235, 0.50)';
      bctx.fillRect(x, y, sz, sz);
    }

    // ~115 varied embedded gravel pebbles with contact shadow, body & sunlit top highlight
    for (let i = 0; i < 115; i++) {
      const x = 86 + rnd() * (w - 172);
      const y = rnd() * h;
      const rx = 3.2 + rnd() * 5.8;
      const ry = 2.2 + rnd() * 4.2;
      const rot = rnd() * Math.PI;
      const v = 148 + Math.floor(rnd() * 58);
      const drawPeb = (yy) => {
        ctx.fillStyle = 'rgba(88, 66, 36, 0.38)';
        ctx.beginPath(); ctx.ellipse(x + 1.4, yy + 1.6, rx * 1.12, ry * 1.12, rot, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(${v + 8}, ${v - 2}, ${v - 20}, ${0.80 + rnd() * 0.18})`;
        ctx.beginPath(); ctx.ellipse(x, yy, rx, ry, rot, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(244, 232, 204, 0.42)';
        ctx.beginPath(); ctx.ellipse(x - rx * 0.24, yy - ry * 0.24, rx * 0.44, ry * 0.36, rot, 0, Math.PI * 2); ctx.fill();
        bctx.fillStyle = 'rgba(248, 248, 248, 0.88)';
        bctx.beginPath(); bctx.ellipse(x, yy, rx * 0.96, ry * 0.96, rot, 0, Math.PI * 2); bctx.fill();
      };
      drawPeb(y);
      if (y < rx + 6) drawPeb(y + h);
      if (y > h - rx - 6) drawPeb(y - h);
    }

    // Rough organic grass-nibbled edges
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 84; i++) {
      const side = i % 2 === 0 ? 0 : 1;
      const x = side === 0 ? (10 + rnd() * 78) : (w - 10 - rnd() * 78);
      const y = rnd() * h;
      const rx = 16 + rnd() * 26;
      const ry = 12 + rnd() * 22;
      const drawNibble = (yy) => {
        ctx.fillStyle = `rgba(0,0,0,${0.48 + rnd() * 0.44})`;
        ctx.beginPath(); ctx.ellipse(x, yy, rx, ry, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
      };
      drawNibble(y);
      if (y < ry + 4) drawNibble(y + h);
      if (y > h - ry - 4) drawNibble(y - h);
    }
    ctx.globalCompositeOperation = 'source-over';
  } else {
    // Interlocking rounded medieval cobblestone highway with clean mossy curbs
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, 'rgba(92, 96, 86, 0.00)');
    grad.addColorStop(0.10, 'rgba(72, 78, 66, 0.85)');
    grad.addColorStop(0.17, 'rgba(84, 80, 74, 0.98)');
    grad.addColorStop(0.83, 'rgba(84, 80, 74, 0.98)');
    grad.addColorStop(0.90, 'rgba(72, 78, 66, 0.85)');
    grad.addColorStop(1.00, 'rgba(92, 96, 86, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const rows = 10;
    const cols = 7;
    const rh = h / rows;
    const cw = (w - 40) / cols;
    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * (cw * 0.48);
      for (let c = -1; c <= cols; c++) {
        const cx = 20 + c * cw + offset + (rnd() - 0.5) * 3.0;
        const cy = r * rh + rh * 0.5 + (rnd() - 0.5) * 2.2;
        if (cx < 20 || cx > w - 20) continue;
        const sw = cw * (0.76 + rnd() * 0.14);
        const sh = rh * (0.70 + rnd() * 0.14);
        const base = 128 + Math.floor(rnd() * 44);
        const warm = Math.floor((rnd() - 0.45) * 16);
        const fillCol = `rgb(${base + warm}, ${base + Math.floor(warm * 0.5)}, ${base - warm * 0.4})`;
        const drawStone = (yy) => {
          ctx.fillStyle = fillCol;
          ctx.beginPath();
          ctx.roundRect(cx - sw * 0.5, yy - sh * 0.5, sw, sh, 6);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,250,240,0.16)';
          ctx.beginPath();
          ctx.ellipse(cx - sw * 0.12, yy - sh * 0.16, sw * 0.28, sh * 0.18, 0, 0, Math.PI * 2);
          ctx.fill();
        };
        drawStone(cy);
        if (cy < sh) drawStone(cy + h);
        if (cy > h - sh) drawStone(cy - h);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;

  if (bumpCanvas) {
    const bumpTex = new THREE.CanvasTexture(bumpCanvas);
    bumpTex.wrapS = THREE.ClampToEdgeWrapping;
    bumpTex.wrapT = THREE.RepeatWrapping;
    bumpTex.anisotropy = 8;
    return { map: tex, bumpMap: bumpTex };
  }
  return tex;
}

function createRoundJunctionMaterial(isStone) {
  const s = isStone ? 128 : 256;
  const canvas = document.createElement('canvas');
  canvas.width = s; canvas.height = s;
  const ctx = canvas.getContext('2d');
  let bumpCanvas = null;
  let bctx = null;
  if (!isStone) {
    bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = s; bumpCanvas.height = s;
    bctx = bumpCanvas.getContext('2d');
    bctx.fillStyle = '#787878';
    bctx.fillRect(0, 0, s, s);
  }
  const cx = s * 0.5, cy = s * 0.5;
  let seed = isStone ? 5501 : 3307;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  if (!isStone) {
    // 360° textured bright sunlit sandy junction pad matching footpaths
    const g = ctx.createRadialGradient(cx, cy, s * 0.08, cx, cy, s * 0.48);
    g.addColorStop(0.0, 'rgba(228, 196, 136, 0.96)');
    g.addColorStop(0.56, 'rgba(214, 180, 120, 0.88)');
    g.addColorStop(0.82, 'rgba(194, 158, 100, 0.50)');
    g.addColorStop(1.0, 'rgba(202, 168, 108, 0.00)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 65; i++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.pow(rnd(), 0.7) * s * 0.36;
      const dark = rnd() < 0.52;
      ctx.fillStyle = dark ? 'rgba(154,118,70,0.20)' : 'rgba(244,218,164,0.18)';
      ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 5 + rnd() * 10, 3 + rnd() * 7, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
      bctx.fillStyle = dark ? 'rgba(42,42,42,0.32)' : 'rgba(205,205,205,0.28)';
      bctx.beginPath(); bctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 5 + rnd() * 10, 3 + rnd() * 7, rnd() * Math.PI, 0, Math.PI * 2); bctx.fill();
    }
    for (let i = 0; i < 550; i++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.pow(rnd(), 0.72) * s * 0.40;
      const px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d;
      const dark = rnd() < 0.5;
      ctx.fillStyle = dark ? 'rgba(116,86,48,0.32)' : 'rgba(248,224,174,0.30)';
      ctx.fillRect(px, py, 1.8, 1.8);
      bctx.fillStyle = dark ? 'rgba(22,22,22,0.52)' : 'rgba(236,236,236,0.50)';
      bctx.fillRect(px, py, 1.8, 1.8);
    }
    for (let i = 0; i < 28; i++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.pow(rnd(), 0.72) * s * 0.33;
      const px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d;
      const rx = 2.6 + rnd() * 3.8, ry = 1.8 + rnd() * 2.8;
      const v = 152 + Math.floor(rnd() * 54);
      ctx.fillStyle = 'rgba(88,66,36,0.36)';
      ctx.beginPath(); ctx.ellipse(px + 1, py + 1.2, rx * 1.1, ry * 1.1, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(${v + 8},${v - 2},${v - 20},0.85)`;
      ctx.beginPath(); ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
      bctx.fillStyle = 'rgba(248,248,248,0.88)';
      bctx.beginPath(); bctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2); bctx.fill();
    }
  } else {
    // Neat circular medieval cobblestone plaza connecting upgraded stone roads seamlessly over flags!
    const g = ctx.createRadialGradient(cx, cy, s * 0.25, cx, cy, s * 0.48);
    g.addColorStop(0.0, 'rgba(84, 80, 74, 0.98)');
    g.addColorStop(0.76, 'rgba(84, 80, 74, 0.96)');
    g.addColorStop(0.92, 'rgba(72, 78, 66, 0.55)');
    g.addColorStop(1.0, 'rgba(72, 78, 66, 0.00)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, s * 0.48, 0, Math.PI * 2); ctx.fill();

    // Concentric rings of neat rounded flagstones
    for (const [rad, cnt, sw, sh] of [[0, 1, 20, 20], [18, 7, 15, 13], [35, 12, 16, 14]]) {
      for (let i = 0; i < cnt; i++) {
        const a = (i / cnt) * Math.PI * 2 + (rad * 0.03);
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        const base = 132 + Math.floor(rnd() * 38);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(a);
        ctx.fillStyle = `rgb(${base + 4}, ${base + 2}, ${base - 2})`;
        ctx.beginPath(); ctx.roundRect(-sw * 0.5, -sh * 0.5, sw, sh, 4); ctx.fill();
        ctx.restore();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const matOpts = {
    map: tex,
    transparent: true,
    depthWrite: false,
    roughness: isStone ? 0.86 : 0.98,
    metalness: isStone ? 0.04 : 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: isStone ? -3 : -1,
  };
  if (bumpCanvas) {
    const bumpTex = new THREE.CanvasTexture(bumpCanvas);
    bumpTex.anisotropy = 8;
    matOpts.bumpMap = bumpTex;
    matOpts.bumpScale = 0.12;
  }
  return new THREE.MeshStandardMaterial(matOpts);
}

function getDirtRoadMaterial() {
  if (!dirtRoadMatCache) {
    const { map, bumpMap } = createRoadTexture(false);
    dirtRoadMatCache = new THREE.MeshStandardMaterial({
      map,
      bumpMap,
      bumpScale: 0.14,
      transparent: true,
      depthWrite: false,
      roughness: 0.98,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
  }
  return dirtRoadMatCache;
}

function getStoneRoadMaterial() {
  if (!stoneRoadMatCache) {
    stoneRoadMatCache = new THREE.MeshStandardMaterial({
      map: createRoadTexture(true),
      transparent: true,
      depthWrite: false,
      roughness: 0.86,
      metalness: 0.04,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
  }
  return stoneRoadMatCache;
}

// Build smooth elevated 3D road ribbons draped tightly across terrain hills.
// Dirt paths & building doorway stubs sit cleanly underneath (y=0.072);
// upgraded cobblestone main roads flow continuously OVER flags (y=0.082)!
export function buildRoadsMesh(state) {
  const group = new THREE.Group();
  const { map } = state;
  const dirtMat = getDirtRoadMaterial();
  const stoneMat = getStoneRoadMaterial();
  if (!dirtPadMatCache) dirtPadMatCache = createRoundJunctionMaterial(false);
  if (!stonePadMatCache) stonePadMatCache = createRoundJunctionMaterial(true);

  const buildRibbon = (pts, mat, halfW, yOff) => {
    if (pts.length < 2) return;
    const positions = [];
    const uvs = [];
    const indices = [];
    const subPts = [];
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

    let accLen = 0;
    let prevPt = null;
    for (let i = 0; i < subPts.length; i++) {
      const cur = gridTo3D(map, subPts[i].gx, subPts[i].gy, yOff);
      if (prevPt) accLen += Math.hypot(cur.x - prevPt.x, cur.y - prevPt.y, cur.z - prevPt.z);
      prevPt = cur;
      const prev = i > 0 ? gridTo3D(map, subPts[i - 1].gx, subPts[i - 1].gy, yOff) : cur;
      const next = i < subPts.length - 1 ? gridTo3D(map, subPts[i + 1].gx, subPts[i + 1].gy, yOff) : cur;
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len; tz /= len;
      const nx = -tz * halfW;
      const nz = tx * halfW;
      const vCoord = accLen / 1.45;
      positions.push(cur.x + nx, cur.y, cur.z + nz);
      positions.push(cur.x - nx, cur.y, cur.z - nz);
      uvs.push(0, vCoord, 1, vCoord);
      if (i > 0) {
        const bIdx = (i - 1) * 2;
        indices.push(bIdx, bIdx + 2, bIdx + 1, bIdx + 1, bIdx + 2, bIdx + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = yOff > 0.078 ? 2 : 1;
    group.add(mesh);
  };

  // Pass 1: Doorway stubs (ALWAYS clean natural warm sandy path, trimmed narrower on HQ so grass surrounds flag)
  for (const bld of state.buildings.values()) {
    const flag = state.flags.get(bld.flagId);
    if (!flag) continue;
    const stubStart = {
      x: bld.x + (flag.x - bld.x) * (bld.type === 'headquarters' ? 0.16 : 0.22),
      y: bld.y + (flag.y - bld.y) * (bld.type === 'headquarters' ? 0.16 : 0.22),
    };
    buildRibbon([stubStart, { x: flag.x, y: flag.y }], dirtMat, bld.type === 'headquarters' ? 0.40 : 0.34, 0.071);
  }

  // Pass 2: Regular dirt roads (drawn under cobblestone main roads)
  for (const road of state.roads.values()) {
    if (!road.path || road.path.length < 2 || road.isUpgraded) continue;
    buildRibbon(road.path, dirtMat, 0.48, 0.072);
  }

  // Pass 3: Upgraded cobblestone main roads (drawn cleanly over dirt stubs & side paths!)
  for (const road of state.roads.values()) {
    if (!road.path || road.path.length < 2 || !road.isUpgraded) continue;
    buildRibbon(road.path, stoneMat, 0.33, 0.082);
  }

  // Pass 4: Seamless 360° radial junction pads under connected flags
  const dirtPadGeo = new THREE.PlaneGeometry(0.72, 0.72);
  dirtPadGeo.rotateX(-Math.PI / 2);
  const stonePadGeo = new THREE.PlaneGeometry(0.78, 0.78);
  stonePadGeo.rotateX(-Math.PI / 2);

  for (const flag of state.flags.values()) {
    if (!flag.buildingId && (!flag.roads || flag.roads.size === 0)) continue;
    let stoneCount = 0;
    if (flag.roads) {
      for (const rId of flag.roads) {
        const r = state.roads.get(rId);
        if (r && r.isUpgraded) stoneCount++;
      }
    }
    // Use round cobblestone plaza only when flag lies on a stone road; otherwise soft organic dirt circle!
    const useStone = stoneCount >= 1;
    const pad = new THREE.Mesh(useStone ? stonePadGeo : dirtPadGeo, useStone ? stonePadMatCache : dirtPadMatCache);
    const fp = gridTo3D(map, flag.x, flag.y, useStone ? 0.083 : 0.073);
    pad.position.set(fp.x, fp.y, fp.z);
    pad.receiveShadow = true;
    pad.renderOrder = useStone ? 3 : 1;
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
    inst.frustumCulled = false;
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
    inst.frustumCulled = false;
    group.add(inst);
  }

  return group;
}
