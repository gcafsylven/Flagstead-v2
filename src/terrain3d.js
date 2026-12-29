// High-resolution continuous 3D diorama terrain, HD multi-texture grass/soil shader,
// organic building dirt yards, animated ocean shader, draped roads & borders.
import * as THREE from 'three';
import { BUILDING_DEFS, SITE_TYPE, TERRAIN, getNeighbors } from './constants.js';
import { ELEV_Y, WATER_LEVEL, CELL_X, CELL_Z, getMapOrigin, gridTo3D, worldToGridFloat, sampleElevationGrid, sampleHeight3D } from './worldMath.js';
import { ASSET_QUERY } from './version.js';

const TERRAIN_TEX_BASE = new URL('../assets/textures/terrain/', import.meta.url).href;
const texLoader = new THREE.TextureLoader();

function loadTiledTex(file, repeat = true) {
  const t = texLoader.load(`${TERRAIN_TEX_BASE}${file}?${ASSET_QUERY}`);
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

        // Rich meadow patch variation: sunlit clover, mossy woodland patches, loamy specks & tiny wildflower hints!
        float pA = sin(vTerrainWorldPos.x * 0.23 + vTerrainWorldPos.z * 0.17) * cos(vTerrainWorldPos.z * 0.19 - vTerrainWorldPos.x * 0.11);
        float pB = sin(vTerrainWorldPos.x * 0.58 - vTerrainWorldPos.z * 0.43 + sin(vTerrainWorldPos.z * 0.31));
        float pFine = sin(vTerrainWorldPos.x * 1.9 + pB * 1.8) * cos(vTerrainWorldPos.z * 1.7 + pA * 1.6);
        vec3 warmClover = vec3(1.09, 1.07, 0.84);
        vec3 mossyPatch = vec3(0.84, 0.94, 0.80);
        vec3 loamSpeck  = vec3(0.76, 0.67, 0.50);
        float grassMask = smoothstep(0.10, 0.55, bw.x);
        vec3 patchTint = mix(vec3(1.0), warmClover, smoothstep(0.15, 0.68, pA) * 0.48 * grassMask);
        patchTint = mix(patchTint, mossyPatch, smoothstep(-0.15, -0.68, pA) * 0.44 * grassMask);
        patchTint = mix(patchTint, loamSpeck, smoothstep(0.68, 0.96, pB * pFine) * 0.34 * grassMask);
        // Subtle round meadow blossom dots sprinkled across sunlit turf (zero boxy floor() squares!)
        vec2 fCell = vTerrainWorldPos.xz * 1.9;
        vec2 fId = floor(fCell);
        vec2 fUv = fract(fCell) - 0.5;
        float fHash = fract(sin(dot(fId, vec2(12.9898, 78.233))) * 43758.5453);
        vec2 fOff = vec2(fract(fHash * 17.3) - 0.5, fract(fHash * 31.7) - 0.5) * 0.48;
        float fDot = 1.0 - smoothstep(0.05, 0.14, length(fUv - fOff));
        float flowerMask = step(0.92, fHash) * fDot * smoothstep(-0.1, 0.4, pA) * grassMask;
        vec3 flowerCol = fHash > 0.96 ? vec3(0.98, 0.91, 0.55) : vec3(0.97, 0.97, 0.92);
        terrainTexCol = mix(terrainTexCol * patchTint, flowerCol, flowerMask * 0.48);

        // Subtle warm/cool painterly meadow dapple
        float dapple = 1.0 + sin(vTerrainWorldPos.x * 0.18 + vTerrainWorldPos.z * 0.13) * 0.055;
        diffuseColor.rgb *= terrainTexCol * dapple;`
      );
  };
  mat.customProgramCacheKey = () => 'flagstead-hd-terrain-v3';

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

        // Lacy 2-layer noise-broken white shoreline surf rolling onto beaches
        float surfNoise = fbm(vWorldPos.xz * 1.1 + vec2(uTime * 0.22, -uTime * 0.14));
        float distWarp = shoreDist + (surfNoise - 0.5) * 0.16;
        float foamEdge = smoothstep(-0.14, 0.01, distWarp) * (1.0 - smoothstep(0.02, 0.12, distWarp));
        float surfRoll = smoothstep(0.35, 0.85, sin(distWarp * 28.0 - uTime * 2.1 + surfNoise * 4.0) * 0.5 + 0.5)
                       * smoothstep(-0.34, -0.02, shoreDist) * (1.0 - smoothstep(0.01, 0.09, shoreDist));
        float foam = clamp((foamEdge * 0.78 + surfRoll * 0.48) * smoothstep(0.28, 0.72, surfNoise), 0.0, 0.88);
        col = mix(col, vec3(0.95, 0.98, 1.0), foam);

        float alpha = mix(0.95, 0.72, shallow);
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

// Cached seamless procedural CanvasTexture materials for richly textured dirt paths & cobblestone roads
let dirtRoadMatCache = null;
let stoneRoadMatCache = null;

function createRoadTexture(isStone) {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Deterministic pseudo-random helper
  let s = isStone ? 9187 : 4219;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

  if (!isStone) {
    // Organic packed dirt path with feathered grass-blending edges, worn wheel tracks & scattered pebbles
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, 'rgba(138, 108, 68, 0.00)');
    grad.addColorStop(0.11, 'rgba(138, 108, 68, 0.58)');
    grad.addColorStop(0.22, 'rgba(168, 134, 88, 0.94)');
    grad.addColorStop(0.50, 'rgba(182, 147, 98, 0.98)');
    grad.addColorStop(0.78, 'rgba(168, 134, 88, 0.94)');
    grad.addColorStop(0.89, 'rgba(138, 108, 68, 0.58)');
    grad.addColorStop(1.00, 'rgba(138, 108, 68, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle darker twin footpath / cartwheel ruts
    for (const cx of [w * 0.34, w * 0.66]) {
      const rut = ctx.createLinearGradient(cx - 26, 0, cx + 26, 0);
      rut.addColorStop(0, 'rgba(98, 72, 42, 0.00)');
      rut.addColorStop(0.5, 'rgba(98, 72, 42, 0.28)');
      rut.addColorStop(1, 'rgba(98, 72, 42, 0.00)');
      ctx.fillStyle = rut;
      ctx.fillRect(cx - 26, 0, 52, h);
    }

    // Center slightly lighter sandy crown
    const crown = ctx.createLinearGradient(w * 0.40, 0, w * 0.60, 0);
    crown.addColorStop(0, 'rgba(218, 186, 134, 0.00)');
    crown.addColorStop(0.5, 'rgba(218, 186, 134, 0.22)');
    crown.addColorStop(1, 'rgba(218, 186, 134, 0.00)');
    ctx.fillStyle = crown;
    ctx.fillRect(w * 0.40, 0, w * 0.20, h);

    // Loamy blotches & soil grain (tile vertically!)
    for (let i = 0; i < 420; i++) {
      const x = 22 + rnd() * (w - 44);
      const y = rnd() * h;
      const r = 1.5 + rnd() * 6.5;
      const shade = rnd();
      ctx.fillStyle = shade < 0.45
        ? `rgba(116, 86, 52, ${0.14 + rnd() * 0.16})`
        : shade < 0.80
          ? `rgba(210, 178, 126, ${0.14 + rnd() * 0.16})`
          : `rgba(92, 68, 40, ${0.16 + rnd() * 0.16})`;
      ctx.beginPath(); ctx.ellipse(x, y, r * 1.1, r * 0.8, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
      if (y < 10) { ctx.beginPath(); ctx.ellipse(x, y + h, r * 1.1, r * 0.8, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill(); }
      if (y > h - 10) { ctx.beginPath(); ctx.ellipse(x, y - h, r * 1.1, r * 0.8, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill(); }
    }

    // Scattered tiny pebbles & grit along the path
    for (let i = 0; i < 190; i++) {
      const x = 28 + rnd() * (w - 56);
      const y = rnd() * h;
      const r = 1.0 + rnd() * 2.6;
      const v = 135 + Math.floor(rnd() * 65);
      ctx.fillStyle = `rgba(${v}, ${v - 14}, ${v - 32}, ${0.55 + rnd() * 0.3})`;
      ctx.beginPath(); ctx.ellipse(x, y, r * 1.2, r * 0.85, rnd() * Math.PI, 0, Math.PI * 2); ctx.fill();
    }

    // Tiny irregular edge tufts peeking inward so borders feel hand-worn, never ruler-straight
    for (let i = 0; i < 85; i++) {
      const left = rnd() < 0.5;
      const x = left ? 16 + rnd() * 28 : w - 16 - rnd() * 28;
      const y = rnd() * h;
      ctx.fillStyle = `rgba(98, 122, 58, ${0.28 + rnd() * 0.25})`;
      ctx.beginPath(); ctx.arc(x, y, 2.5 + rnd() * 5.0, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    // Interlocking rounded medieval cobblestone road with mortar joints & mossy curbs!
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, 'rgba(92, 96, 86, 0.00)');
    grad.addColorStop(0.08, 'rgba(72, 78, 66, 0.82)');
    grad.addColorStop(0.16, 'rgba(84, 80, 74, 0.98)');
    grad.addColorStop(0.84, 'rgba(84, 80, 74, 0.98)');
    grad.addColorStop(0.92, 'rgba(72, 78, 66, 0.82)');
    grad.addColorStop(1.00, 'rgba(92, 96, 86, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const rows = 10;
    const cols = 7;
    const rh = h / rows;
    const cw = (w - 38) / cols;
    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * (cw * 0.48);
      for (let c = -1; c <= cols; c++) {
        const cx = 19 + c * cw + offset + (rnd() - 0.5) * 3.5;
        const cy = r * rh + rh * 0.5 + (rnd() - 0.5) * 2.5;
        if (cx < 20 || cx > w - 20) continue;
        const sw = cw * (0.76 + rnd() * 0.14);
        const sh = rh * (0.70 + rnd() * 0.14);
        const base = 122 + Math.floor(rnd() * 48);
        const warm = Math.floor((rnd() - 0.45) * 18);
        ctx.fillStyle = `rgb(${base + warm}, ${base + Math.floor(warm * 0.5)}, ${base - warm * 0.4})`;
        const drawStone = (yy) => {
          ctx.beginPath();
          ctx.roundRect(cx - sw * 0.5, yy - sh * 0.5, sw, sh, 6);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,250,240,0.16)';
          ctx.beginPath();
          ctx.ellipse(cx - sw * 0.12, yy - sh * 0.16, sw * 0.28, sh * 0.18, 0, 0, Math.PI * 2);
          ctx.fill();
        };
        const savedFill = ctx.fillStyle;
        drawStone(cy);
        if (cy < sh) { ctx.fillStyle = savedFill; drawStone(cy + h); }
        if (cy > h - sh) { ctx.fillStyle = savedFill; drawStone(cy - h); }
      }
    }

    // Soft mossy stone flecks along road edges
    for (let i = 0; i < 65; i++) {
      const left = rnd() < 0.5;
      const x = left ? 16 + rnd() * 20 : w - 16 - rnd() * 20;
      const y = rnd() * h;
      ctx.fillStyle = `rgba(92, 118, 62, ${0.32 + rnd() * 0.22})`;
      ctx.beginPath(); ctx.arc(x, y, 2.2 + rnd() * 3.8, 0, Math.PI * 2); ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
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
      polygonOffsetFactor: -2,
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
      polygonOffsetFactor: -2,
    });
  }
  return stoneRoadMatCache;
}

// Build smooth elevated 3D road ribbons draped tightly across terrain hills
export function buildRoadsMesh(state) {
  const group = new THREE.Group();
  const { map } = state;
  const dirtMat = getDirtRoadMaterial();
  const stoneMat = getStoneRoadMaterial();

  const buildRibbon = (pts, mat, halfW) => {
    if (pts.length < 2) return;
    const positions = [];
    const uvs = [];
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

    let accLen = 0;
    let prevPt = null;
    for (let i = 0; i < subPts.length; i++) {
      const cur = gridTo3D(map, subPts[i].gx, subPts[i].gy, 0.076);
      if (prevPt) accLen += Math.hypot(cur.x - prevPt.x, cur.y - prevPt.y, cur.z - prevPt.z);
      prevPt = cur;
      const prev = i > 0 ? gridTo3D(map, subPts[i - 1].gx, subPts[i - 1].gy, 0.076) : cur;
      const next = i < subPts.length - 1 ? gridTo3D(map, subPts[i + 1].gx, subPts[i + 1].gy, 0.076) : cur;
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
    group.add(mesh);
  };

  for (const road of state.roads.values()) {
    if (!road.path || road.path.length < 2) continue;
    const isStone = !!road.isUpgraded;
    buildRibbon(road.path, isStone ? stoneMat : dirtMat, isStone ? 0.34 : 0.31);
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
      x: bld.x + (flag.x - bld.x) * (bld.type === 'headquarters' ? 0.16 : 0.22),
      y: bld.y + (flag.y - bld.y) * (bld.type === 'headquarters' ? 0.16 : 0.22),
    };
    buildRibbon([stubStart, { x: flag.x, y: flag.y }], isStone ? stoneMat : dirtMat, isStone ? 0.32 : 0.28);
  }

  // Soft textured road junction pad under every building/connected flag so stubs & roads blend seamlessly
  const padGeo = new THREE.PlaneGeometry(0.76, 0.76);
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
