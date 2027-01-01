// High-resolution continuous 3D diorama terrain, HD multi-texture grass/soil shader,
// organic building dirt yards, animated ocean shader, draped roads & borders.
import * as THREE from 'three';
import { BUILDING_DEFS, SITE_TYPE, TERRAIN, getNeighbors } from './constants.js';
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

      drawWearSquare(cx, cz, radius * 0.95 * scaleX, radius * 0.84 * scaleZ, rot, 0.95, 0.78);

      // Extra organic dirt pockets around HQ's left crates/barrels, front wall, and right tile pile
      if (bld.type === 'headquarters') {
        drawWearBlob(base.x - 2.65, base.z - 0.10, 1.85, 1.35, rot, 0.62, 0.55); // left crates/barrels
        drawWearBlob(base.x - 0.85, base.z + 0.55, 1.80, 1.05, rot, 0.56, 0.52); // front-left tower/barrels
        drawWearBlob(base.x + 1.05, base.z + 0.05, 1.75, 1.15, rot, 0.58, 0.48); // right wall tile pile
        drawWearBlob(base.x + 0.32, base.z + 0.92, 1.25, 0.88, rot, 0.48, 0.25); // gate threshold apron (stops before flag!)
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
        uniform float uTerrainTime;
        uniform sampler2D uFogTex;
        uniform float uFogEnabled;
        uniform vec2 uFogMapSize;
        uniform sampler2D uWearTex;
        uniform float uWearEnabled;
        varying vec3 vTerrainWorldPos;
        varying vec4 vBiomeW;

        float tHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.5);
          return fract(p.x * p.y);
        }
        float tNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(tHash21(i), tHash21(i + vec2(1.0, 0.0)), f.x),
            mix(tHash21(i + vec2(0.0, 1.0)), tHash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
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

        // Deeper, richer natural meadow greens (less lime!)
        vec3 deepMoss   = vec3(0.068, 0.175, 0.038);
        vec3 midMeadow  = vec3(0.115, 0.255, 0.046);
        vec3 sunlitSage = vec3(0.178, 0.315, 0.056);
        vec3 warmOchre  = vec3(0.205, 0.225, 0.068);
        vec3 grassCol = regMix < 0.5
          ? mix(deepMoss, midMeadow, regMix * 2.0)
          : mix(midMeadow, sunlitSage, (regMix - 0.5) * 2.0);
        grassCol = mix(grassCol, warmOchre, smoothstep(0.62, 0.92, washB) * 0.14);

        // Tiny touch of aquarelle pigment-edge pooling
        float bloomEdge = smoothstep(0.42, 0.50, washA) * (1.0 - smoothstep(0.50, 0.62, washA));
        grassCol *= (1.0 - bloomEdge * 0.085);

        // Soft painterly grass-blade & cold-press paper texture (tactile, zero harsh noise)
        float paperTooth = tNoise(wp * 0.90 + warp * 0.55) * 0.55 + tNoise(wp * 2.15) * 0.45;
        float bladeTex = tNoise(vec2(wp.x * 3.6 + warp.x * 1.1, wp.y * 5.6 + warp.y * 1.1)) * 0.62
                       + tNoise(vec2(wp.x * 7.8, wp.y * 6.4)) * 0.38;
        grassCol *= (0.955 + paperTooth * 0.075) * (0.958 + bladeTex * 0.084);
        // Subtle sunlit clover/meadow micro-dapple in brighter washes
        float cloverSpeck = smoothstep(0.68, 0.90, tNoise(wp * 3.1 + vec2(11.4, -6.2))) * smoothstep(0.35, 0.80, regMix);
        grassCol = mix(grassCol, grassCol * vec3(1.10, 1.11, 0.92), cloverSpeck * 0.35);

        // Living animated sunlit wind ripples drifting across the meadow
        float windWave1 = sin(dot(wp, vec2(0.26, 0.16)) - uTerrainTime * 1.15 + washA * 3.0);
        float windWave2 = sin(dot(wp, vec2(0.14, 0.32)) - uTerrainTime * 0.78 + washB * 2.4);
        float windSheen = (smoothstep(0.20, 0.96, windWave1) * 0.062 + smoothstep(0.35, 0.98, windWave2) * 0.024);
        grassCol *= (1.0 + windSheen) * mix(vec3(1.0), vec3(1.05, 1.04, 0.91), windSheen * 4.5);

        // Smooth painterly sand, rock, and snow (zero triangles)
        vec3 sandCol = vec3(0.46, 0.35, 0.18) * (0.95 + washB * 0.10) * (0.98 + paperTooth * 0.04);
        vec3 rockCol = vec3(0.225, 0.218, 0.208) * (0.91 + washB * 0.18) * (0.97 + paperTooth * 0.06);
        vec3 snowCol = vec3(0.62, 0.70, 0.80) * (0.96 + washA * 0.08);

        vec4 bw = max(vBiomeW, vec4(0.0));
        float bSum = max(0.001, bw.x + bw.y + bw.z + bw.w);
        bw /= bSum;
        vec3 terrainTexCol = grassCol * bw.x + sandCol * bw.y + rockCol * bw.z + snowCol * bw.w;

        // Native world-space building dirt splatting (zero floating decal/doormat!)
        vec2 wuv = clamp((vTerrainWorldPos.xz / uFogMapSize) + 0.5, 0.0, 1.0);
        vec2 wearSample = uWearEnabled > 0.5 ? texture2D(uWearTex, wuv).rg : vec2(0.0);
        if (wearSample.r > 0.015 || wearSample.g > 0.015) {
          float soilFbm = tFbm(wp * 0.65 + warp * 0.55);
          float soilGrit = tNoise(wp * 4.6) * 0.55 + tNoise(wp * 11.2) * 0.45;
          float pebbleSpec = smoothstep(0.74, 0.90, tNoise(wp * 6.5 + vec2(3.1, -5.7)));
          float rutNoise = smoothstep(0.40, 0.72, tFbm(wp * vec2(1.15, 2.2) + vec2(-2.4, 5.1)));

          vec3 darkUmber = vec3(0.118, 0.086, 0.044);
          vec3 warmLoam  = vec3(0.228, 0.172, 0.094);
          vec3 drySand   = vec3(0.312, 0.246, 0.144);
          vec3 pebbleCol = vec3(0.285, 0.272, 0.242);

          vec3 soilCol = mix(darkUmber, warmLoam, smoothstep(0.22, 0.68, soilFbm));
          soilCol = mix(soilCol, drySand, smoothstep(0.58, 0.92, soilFbm) * 0.65 + rutNoise * 0.22);
          soilCol *= (0.86 + soilGrit * 0.28);
          soilCol = mix(soilCol, pebbleCol, pebbleSpec * 0.68);

          // Multi-frequency jagged grass-vs-dirt breakup so real meadow grass pokes naturally into the soil!
          float edgeBreak = tFbm(wp * 1.45 + vec2(2.3, -1.7)) * 0.58 + tNoise(wp * 4.2) * 0.42;
          float dirtMask = smoothstep(0.14, 0.60, wearSample.r * 1.18 + (edgeBreak - 0.50) * 0.60)
                         * smoothstep(0.03, 0.14, wearSample.r);
          float mossMask = smoothstep(0.04, 0.36, wearSample.r) * (1.0 - dirtMask) * (0.45 + 0.55 * edgeBreak);

          // Trampled olive-moss transition ring before soil core
          terrainTexCol = mix(
            terrainTexCol,
            mix(terrainTexCol * vec3(1.06, 0.90, 0.68), vec3(0.165, 0.172, 0.066), 0.48),
            mossMask * 0.72
          );
          terrainTexCol = mix(terrainTexCol, soilCol, dirtMask * 0.94);
          terrainTexCol *= (1.0 - wearSample.g * 0.34);
        }

        diffuseColor.rgb *= terrainTexCol;

        if (uFogEnabled > 0.5) {
          vec2 fuv = clamp((vTerrainWorldPos.xz / uFogMapSize) + 0.5, 0.0, 1.0);
          float vis = texture2D(uFogTex, fuv).r;
          float exploredMask = smoothstep(0.08, 0.45, vis);
          float visibleMask = smoothstep(0.62, 0.94, vis);
          vec3 fogDim = diffuseColor.rgb * mix(0.50, 1.0, visibleMask);
          diffuseColor.rgb = mix(vec3(0.055, 0.075, 0.11), fogDim, exploredMask);
        }`
      );
  };
  mat.customProgramCacheKey = () => 'flagstead-aquarelle-terrain-v9-wear';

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
    yardStoneMat = new THREE.MeshStandardMaterial({ color: '#aba292', roughness: 0.92, metalness: 0.02 });
  }
  return yardStoneMat;
}

function getYardShrubMaterial() {
  if (!yardShrubMat) {
    yardShrubMat = new THREE.MeshStandardMaterial({ color: '#4c7c2c', roughness: 0.88, metalness: 0.0 });
  }
  return yardShrubMat;
}

function getYardTuftMaterial() {
  if (!yardTuftMat) {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = s;
    c.height = s;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, s, s);
    let seed = 3191;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 16; i++) {
      const bx = 26 + rnd() * 76;
      const tx = bx + (bx - 64) * 0.45 + (rnd() - 0.5) * 20;
      const ty = 26 + rnd() * 56;
      ctx.strokeStyle = rnd() < 0.5 ? '#4f842c' : '#6ca43c';
      ctx.lineWidth = 4.5 + rnd() * 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, 124);
      ctx.quadraticCurveTo((bx + tx) * 0.5, ty + 28, tx, ty);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    yardTuftMat = new THREE.MeshStandardMaterial({
      map: tex,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.92,
    });
  }
  return yardTuftMat;
}

// Visual center offsets matching scaled-up BUILDING_MODEL_SPECS in models3d.js so dirt yards hug each building!
export const YARD_OFFSETS = {
  headquarters: { radius: 3.15, back: 1.42, side: -0.22, scaleX: 1.16, scaleZ: 0.86, rot: 0.52 },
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

    // 1. Flat stepping-stone slabs along the doorway path toward the flag
    if (flag && showSteppingStones) {
      const fp = gridTo3D(map, flag.x, flag.y);
      const stoneCnt = bld.type === 'headquarters' ? 4 : 3;
      const startT = bld.type === 'headquarters' ? 0.24 : 0.30;
      for (let k = 0; k < stoneCnt; k++) {
        const sh = hashInt(bHash + k * 53);
        const t = startT + (k / Math.max(1, stoneCnt - 1)) * (0.86 - startT);
        const sideJit = (((sh & 255) / 255) - 0.5) * 0.26;
        const dx = fp.x - base.x;
        const dz = fp.z - base.z;
        const dLen = Math.hypot(dx, dz) || 1;
        const sx = base.x + dx * t + (-dz / dLen) * sideJit;
        const sz = base.z + dz * t + (dx / dLen) * sideJit;
        stoneTransforms.push({
          x: sx,
          y: sampleHeight3D(map, sx, sz) + 0.036,
          z: sz,
          ry: (((sh >>> 8) & 255) / 255) * Math.PI * 2,
          sx: 0.34 + (((sh >>> 16) & 63) / 63) * 0.14,
          sy: 0.06,
          sz: 0.24 + (((sh >>> 22) & 63) / 63) * 0.10,
        });
      }
      // Flanking flagstones framing HQ's front gate sill
      if (bld.type === 'headquarters') {
        for (const [fx, fz, fsx, fsz, fry] of [
          [-0.22, 0.72, 0.30, 0.22, 0.4],
          [ 0.92, 0.52, 0.28, 0.20, 1.1],
        ]) {
          const sx = base.x + fx;
          const sz = base.z + fz;
          stoneTransforms.push({
            x: sx,
            y: sampleHeight3D(map, sx, sz) + 0.032,
            z: sz,
            ry: fry,
            sx: fsx,
            sy: 0.055,
            sz: fsz,
          });
        }
      }
    }

    // 2. Clustered embedded cobblestones & weathered fieldstones around the worn dirt perimeter
    const cobbleCnt = bld.type === 'headquarters' ? 12 : (3 + (bHash & 1));
    for (let k = 0; k < cobbleCnt; k++) {
      const sh = hashInt(bHash + 311 + k * 71);
      const ang = seAng + 0.85 + (k / cobbleCnt) * (Math.PI * 2 - 1.7) + (((sh & 255) / 255) - 0.5) * 0.32;
      const dist = radius * (0.58 + (((sh >>> 8) & 63) / 63) * 0.34);
      const [sx, sz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.88 * scaleZ);
      stoneTransforms.push({
        x: sx,
        y: sampleHeight3D(map, sx, sz) + 0.024,
        z: sz,
        ry: (((sh >>> 12) & 255) / 255) * Math.PI * 2,
        sx: 0.18 + (((sh >>> 4) & 63) / 63) * 0.22,
        sy: 0.075 + (((sh >>> 20) & 31) / 31) * 0.04,
        sz: 0.14 + (((sh >>> 18) & 63) / 63) * 0.16,
      });
    }

    // Extra embedded rounded fieldstones hugging HQ's outer left/front/right dirt edges
    if (bld.type === 'headquarters') {
      for (const [ox, oz, sVal, ry] of [
        [-3.55,  0.42, 0.22, 0.5],
        [-3.18,  0.78, 0.15, 1.3],
        [-1.35,  1.26, 0.16, 2.1],
        [ 1.65,  0.78, 0.20, 0.8],
        [ 2.12,  0.48, 0.14, 1.7],
        [ 2.45, -0.55, 0.24, 0.2],
        [-3.45, -1.35, 0.26, 2.6],
      ]) {
        const bx = base.x + ox;
        const bz = base.z + oz;
        boulderTransforms.push({ x: bx, y: sampleHeight3D(map, bx, bz) + 0.03, z: bz, ry, s: sVal });
      }
      // Small bundle of 3 stacked timber logs / spare planks resting just outside HQ's left crate corner
      const lxBase = base.x - 3.35;
      const lzBase = base.z + 0.92;
      const lyBase = sampleHeight3D(map, lxBase, lzBase);
      logTransforms.push(
        { x: lxBase,        y: lyBase + 0.065, z: lzBase,        ry: 0.56, len: 0.86, r: 0.068 },
        { x: lxBase + 0.08, y: lyBase + 0.065, z: lzBase + 0.13, ry: 0.52, len: 0.82, r: 0.064 },
        { x: lxBase + 0.04, y: lyBase + 0.165, z: lzBase + 0.06, ry: 0.58, len: 0.78, r: 0.062 },
      );
    }

    // 3. Fuller perimeter grass tufts breaking up the worn-dirt-to-meadow boundary
    const tuftCnt = bld.type === 'headquarters' ? 16 : (8 + (bHash % 5));
    for (let k = 0; k < tuftCnt; k++) {
      const sh = hashInt(bHash + 613 + k * 41);
      const ang = (k / tuftCnt) * Math.PI * 2 + (((sh & 255) / 255) - 0.5) * 0.34;
      let dAng = Math.atan2(Math.sin(ang - seAng), Math.cos(ang - seAng));
      if (Math.abs(dAng) < 0.48) continue;
      const dist = radius * (0.72 + (((sh >>> 8) & 63) / 63) * 0.28);
      const [tx, tz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.90 * scaleZ);
      tuftTransforms.push({
        x: tx,
        y: sampleHeight3D(map, tx, tz) - 0.01,
        z: tz,
        ry: (((sh >>> 12) & 255) / 255) * Math.PI * 2,
        s: 0.76 + (((sh >>> 18) & 63) / 63) * 0.48,
      });
      // Tiny wildflower sprigs tucked into ~half the border tufts
      if (bld.type === 'headquarters' && (sh % 2 === 0)) {
        const fx = tx + ((((sh >>> 3) & 63) / 63) - 0.5) * 0.32;
        const fz = tz + ((((sh >>> 9) & 63) / 63) - 0.5) * 0.32;
        flowerTransforms.push({
          x: fx,
          y: sampleHeight3D(map, fx, fz) + 0.09,
          z: fz,
          color: (k % 3 === 0) ? '#f6d85a' : (k % 3 === 1 ? '#f4f1e6' : '#7eb6f2'),
        });
      }
    }

    // Extra subtle foreground tufts hugging the 2.5D HQ PNG's bottom walls/crates/barrels/tiles
    if (bld.type === 'headquarters') {
      const hqTufts = [
        [-3.20, 0.52, 0.92],
        [-2.65, 0.78, 0.88],
        [-1.95, 1.02, 0.86],
        [-0.95, 1.08, 0.82],
        [ 1.35, 0.95, 0.80],
        [ 1.95, 0.58, 0.90],
        [ 2.28, 0.12, 0.84],
      ];
      for (let k = 0; k < hqTufts.length; k++) {
        const [ox, oz, sc] = hqTufts[k];
        const tx = base.x + ox;
        const tz = base.z + oz;
        tuftTransforms.push({
          x: tx,
          y: sampleHeight3D(map, tx, tz) - 0.01,
          z: tz,
          ry: 0.4 + k * 1.1,
          s: sc,
        });
      }
    }

    // 4. Compact garden corner shrubs anchoring outer yard edges into meadow
    const shrubCnt = bld.type === 'headquarters' ? 3 : (2 + ((bHash >>> 3) & 1));
    const shrubAngles = bld.type === 'headquarters'
      ? [2.58, 3.62, -0.35]
      : [seAng + 1.85, seAng + 3.25, seAng - 1.55];
    for (let k = 0; k < shrubCnt; k++) {
      const sh = hashInt(bHash + 997 + k * 83);
      const ang = shrubAngles[k % shrubAngles.length] + (((sh & 255) / 255) - 0.5) * 0.22;
      const dist = radius * (bld.type === 'headquarters' ? 0.78 : 0.68) + (((sh >>> 8) & 63) / 63) * 0.24;
      const [bx, bz] = toRotatedWorld(Math.cos(ang) * dist * scaleX, Math.sin(ang) * dist * 0.88 * scaleZ);
      if (bld.type === 'headquarters' && Math.abs(bz - (base.z + 0.85)) < 0.75 && Math.abs(bx - (base.x - 0.68)) < 3.0) {
        continue;
      }
      shrubTransforms.push({
        x: bx,
        y: sampleHeight3D(map, bx, bz) + 0.09,
        z: bz,
        ry: (((sh >>> 12) & 255) / 255) * Math.PI * 2,
        s: 0.88 + (((sh >>> 18) & 63) / 63) * 0.42,
      });
    }
  }

  const dummy = new THREE.Object3D();

  // Instanced flat stepping stones & embedded cobbles (fresh geo per rebuild so clearGroup disposes cleanly!)
  if (stoneTransforms.length > 0) {
    const stoneGeo = new THREE.CylinderGeometry(0.46, 0.54, 1.0, 6);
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
    stoneInst.renderOrder = 2;
    group.add(stoneInst);
  }

  // Instanced rounded mossy fieldstones / small boulders
  if (boulderTransforms.length > 0) {
    const bGeo = new THREE.DodecahedronGeometry(1.0, 1);
    const bInst = new THREE.InstancedMesh(bGeo, getYardStoneMaterial(), boulderTransforms.length);
    boulderTransforms.forEach((bd, idx) => {
      dummy.position.set(bd.x, bd.y, bd.z);
      dummy.rotation.set(0.25, bd.ry, 0.12);
      dummy.scale.set(bd.s * 1.18, bd.s * 0.62, bd.s * 0.96);
      dummy.updateMatrix();
      bInst.setMatrixAt(idx, dummy.matrix);
    });
    bInst.castShadow = true;
    bInst.receiveShadow = true;
    bInst.frustumCulled = false;
    group.add(bInst);
  }

  // Small bundle of stacked spare timber logs outside HQ
  if (logTransforms.length > 0) {
    const logGeo = new THREE.CylinderGeometry(1.0, 1.0, 1.0, 8);
    logGeo.rotateZ(Math.PI / 2);
    const logMat = new THREE.MeshStandardMaterial({ color: '#7a5230', roughness: 0.92, metalness: 0.0 });
    const logInst = new THREE.InstancedMesh(logGeo, logMat, logTransforms.length);
    logTransforms.forEach((lg, idx) => {
      dummy.position.set(lg.x, lg.y, lg.z);
      dummy.rotation.set(0, lg.ry, 0);
      dummy.scale.set(lg.len, lg.r, lg.r);
      dummy.updateMatrix();
      logInst.setMatrixAt(idx, dummy.matrix);
    });
    logInst.castShadow = true;
    logInst.receiveShadow = true;
    logInst.frustumCulled = false;
    group.add(logInst);
  }

  // Instanced perimeter crossed grass tufts
  if (tuftTransforms.length > 0) {
    const tGeo1 = new THREE.PlaneGeometry(0.36, 0.30);
    tGeo1.translate(0, 0.14, 0);
    const tGeo2 = new THREE.PlaneGeometry(0.36, 0.30);
    tGeo2.translate(0, 0.14, 0);
    const tMat = getYardTuftMaterial();
    const tInst1 = new THREE.InstancedMesh(tGeo1, tMat, tuftTransforms.length);
    const tInst2 = new THREE.InstancedMesh(tGeo2, tMat, tuftTransforms.length);
    tuftTransforms.forEach((tf, idx) => {
      dummy.position.set(tf.x, tf.y, tf.z);
      dummy.rotation.set(0, tf.ry, 0);
      dummy.scale.setScalar(tf.s);
      dummy.updateMatrix();
      tInst1.setMatrixAt(idx, dummy.matrix);
      dummy.rotation.set(0, tf.ry + Math.PI * 0.5, 0);
      dummy.updateMatrix();
      tInst2.setMatrixAt(idx, dummy.matrix);
    });
    tInst1.frustumCulled = false;
    tInst2.frustumCulled = false;
    group.add(tInst1, tInst2);
  }

  // Tiny wildflower buds nestled around the outer dirt border tufts
  if (flowerTransforms.length > 0) {
    const fGeo = new THREE.SphereGeometry(0.055, 6, 5);
    const fMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.0 });
    const fInst = new THREE.InstancedMesh(fGeo, fMat, flowerTransforms.length);
    const cTmp = new THREE.Color();
    flowerTransforms.forEach((fl, idx) => {
      dummy.position.set(fl.x, fl.y, fl.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1.1, 0.75, 1.1);
      dummy.updateMatrix();
      fInst.setMatrixAt(idx, dummy.matrix);
      fInst.setColorAt(idx, cTmp.set(fl.color));
    });
    if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
    fInst.frustumCulled = false;
    group.add(fInst);
  }

  // Instanced compact rounded corner shrubs
  if (shrubTransforms.length > 0) {
    const shrubGeo = new THREE.DodecahedronGeometry(0.24, 1);
    const shrubInst = new THREE.InstancedMesh(shrubGeo, getYardShrubMaterial(), shrubTransforms.length);
    shrubTransforms.forEach((sb, idx) => {
      dummy.position.set(sb.x, sb.y, sb.z);
      dummy.rotation.set(0, sb.ry, 0);
      dummy.scale.set(1.15 * sb.s, 0.72 * sb.s, 1.05 * sb.s);
      dummy.updateMatrix();
      shrubInst.setMatrixAt(idx, dummy.matrix);
    });
    shrubInst.castShadow = true;
    shrubInst.receiveShadow = true;
    shrubInst.frustumCulled = false;
    group.add(shrubInst);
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
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  let s = isStone ? 9187 : 4219;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

  if (!isStone) {
    // Clean stylized warm golden-ochre footpath grounding naturally into deeper green meadow
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, 'rgba(168, 142, 96, 0.00)');
    grad.addColorStop(0.14, 'rgba(168, 142, 96, 0.68)');
    grad.addColorStop(0.28, 'rgba(190, 164, 116, 0.94)');
    grad.addColorStop(0.50, 'rgba(196, 170, 122, 0.96)');
    grad.addColorStop(0.72, 'rgba(190, 164, 116, 0.94)');
    grad.addColorStop(0.86, 'rgba(168, 142, 96, 0.68)');
    grad.addColorStop(1.00, 'rgba(168, 142, 96, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Gentle low-contrast warm/cool painterly blotches (no gritty dark pebbles)
    for (let i = 0; i < 110; i++) {
      const x = 30 + rnd() * (w - 60);
      const y = rnd() * h;
      const r = 6.0 + rnd() * 14.0;
      ctx.fillStyle = rnd() < 0.5
        ? `rgba(156, 130, 86, ${0.10 + rnd() * 0.08})`
        : `rgba(214, 190, 140, ${0.09 + rnd() * 0.08})`;
      ctx.beginPath(); ctx.ellipse(x, y, r * 1.25, r * 0.85, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
      if (y < 18) { ctx.beginPath(); ctx.ellipse(x, y + h, r * 1.25, r * 0.85, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill(); }
      if (y > h - 18) { ctx.beginPath(); ctx.ellipse(x, y - h, r * 1.25, r * 0.85, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill(); }
    }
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
  return tex;
}

function createRoundJunctionMaterial(isStone) {
  const s = 128;
  const canvas = document.createElement('canvas');
  canvas.width = s; canvas.height = s;
  const ctx = canvas.getContext('2d');
  const cx = s * 0.5, cy = s * 0.5;
  let seed = isStone ? 5501 : 3307;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  if (!isStone) {
    // 360° clean warm golden-ochre junction pad blending seamlessly into footpaths
    const g = ctx.createRadialGradient(cx, cy, s * 0.08, cx, cy, s * 0.48);
    g.addColorStop(0.0, 'rgba(196, 170, 122, 0.96)');
    g.addColorStop(0.56, 'rgba(186, 160, 112, 0.90)');
    g.addColorStop(0.82, 'rgba(168, 142, 96, 0.56)');
    g.addColorStop(1.0, 'rgba(168, 142, 96, 0.00)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 24; i++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.pow(rnd(), 0.7) * s * 0.32;
      ctx.fillStyle = rnd() < 0.5 ? 'rgba(156,130,86,0.12)' : 'rgba(214,190,140,0.12)';
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 4 + rnd() * 7, 0, Math.PI * 2); ctx.fill();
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
  return new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    roughness: isStone ? 0.86 : 0.96,
    metalness: isStone ? 0.04 : 0.0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: isStone ? -3 : -1,
  });
}

function getDirtRoadMaterial() {
  if (!dirtRoadMatCache) {
    dirtRoadMatCache = new THREE.MeshStandardMaterial({
      map: createRoadTexture(false),
      transparent: true,
      depthWrite: false,
      roughness: 0.96,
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

  // Pass 1: Doorway stubs (ALWAYS clean natural dirt path, never awkward angled cobblestone!)
  for (const bld of state.buildings.values()) {
    const flag = state.flags.get(bld.flagId);
    if (!flag) continue;
    const stubStart = {
      x: bld.x + (flag.x - bld.x) * (bld.type === 'headquarters' ? 0.16 : 0.22),
      y: bld.y + (flag.y - bld.y) * (bld.type === 'headquarters' ? 0.16 : 0.22),
    };
    buildRibbon([stubStart, { x: flag.x, y: flag.y }], dirtMat, bld.type === 'headquarters' ? 0.38 : 0.31, 0.071);
  }

  // Pass 2: Regular dirt roads (drawn under cobblestone main roads)
  for (const road of state.roads.values()) {
    if (!road.path || road.path.length < 2 || road.isUpgraded) continue;
    buildRibbon(road.path, dirtMat, 0.34, 0.072);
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
