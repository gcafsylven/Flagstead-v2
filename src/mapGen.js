import {
  BUILDING_DEFS,
  TERRAIN,
  OBJECT_TYPE,
  MINERAL,
  SITE_TYPE,
  getNeighbors,
  getSENeighbor,
  gridDist,
  gridToWorld,
} from './constants.js';

export const MINE_MINERAL_MAP = {
  coal_mine: MINERAL.COAL,
  iron_mine: MINERAL.IRON,
  gold_mine: MINERAL.GOLD,
  granite_mine: MINERAL.GRANITE,
};

export function hasMatchingMineSign(map, idx, type) {
  const reqMineral = MINE_MINERAL_MAP[type];
  if (!reqMineral || !map) return false;
  return (
    map.signMineral[idx] === reqMineral &&
    map.mineralAmount[idx] > 0
  );
}

export function createRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);
  const v00 = hash2D(ix, iy, seed);
  const v10 = hash2D(ix + 1, iy, seed);
  const v01 = hash2D(ix, iy + 1, seed);
  const v11 = hash2D(ix + 1, iy + 1, seed);
  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

function fbm(x, y, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, seed + i * 97) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

export function isWaterTerrain(t) {
  return t === TERRAIN.WATER || t === TERRAIN.DEEP_WATER;
}

export function isTree(obj) {
  return (
    obj === OBJECT_TYPE.TREE_PINE ||
    obj === OBJECT_TYPE.TREE_OAK ||
    obj === OBJECT_TYPE.TREE_BIRCH ||
    obj === OBJECT_TYPE.TREE_CYPRESS ||
    obj === OBJECT_TYPE.TREE_PALM ||
    obj === OBJECT_TYPE.TREE_AUTUMN
  );
}

export function isScenicDecor(obj) {
  return (
    obj === OBJECT_TYPE.BUSH ||
    obj === OBJECT_TYPE.BONES ||
    obj === OBJECT_TYPE.MUSHROOMS ||
    obj === OBJECT_TYPE.FLOWERS ||
    obj === OBJECT_TYPE.REEDS ||
    obj === OBJECT_TYPE.CACTUS ||
    obj === OBJECT_TYPE.FALLEN_LOG ||
    obj === OBJECT_TYPE.PEBBLES ||
    obj === OBJECT_TYPE.RUINS ||
    obj === OBJECT_TYPE.BERRIES ||
    obj === OBJECT_TYPE.STUMP ||
    obj === OBJECT_TYPE.FERNS ||
    obj === OBJECT_TYPE.LILYPADS ||
    obj === OBJECT_TYPE.DRIFTWOOD ||
    obj === OBJECT_TYPE.CAIRN ||
    obj === OBJECT_TYPE.MILESTONE
  );
}

export function createMap(scenario) {
  if (scenario.isTutorial) {
    return createTutorialMap(scenario);
  }
  const { width, height, seed, id: scenarioId, hasAI, climate = 'diverse' } = scenario;
  const rng = createRng(seed);
  const size = width * height;

  const elevation = new Float32Array(size);
  const terrain = new Uint8Array(size);
  const objectType = new Uint8Array(size);
  const objectStage = new Uint8Array(size); // growth stage or remaining stone
  const mineralType = new Uint8Array(size);
  const mineralAmount = new Uint8Array(size);
  const fishAmount = new Uint8Array(size);    // visible ocean/lake fish stock (0..18)
  const signMineral = new Uint8Array(size);   // prospected sign mineral
  const signSize = new Uint8Array(size);      // 1..3 richness
  const owner = new Int8Array(size).fill(-1); // -1 neutral, 0 player, 1 AI
  const explored = new Uint8Array(size);      // 0 unseen, 1 seen, 2 currently visible (player)
  const siteCache = new Uint8Array(size);

  const idx = (x, y) => y * width + x;

  // Player and AI HQ starting spots (spaciously positioned on our much larger continents!)
  const playerStart = {
    x: Math.round(width * 0.24),
    y: Math.round(height * 0.68),
  };
  const aiStart = {
    x: Math.round(width * 0.76),
    y: Math.round(height * 0.30),
  };

  // Grand mountain chains across the continent (like the Alps, Pyrenees, Carpathians & Kjolen!)
  const mountainCenters = [
    { x: Math.round(width * 0.42), y: Math.round(height * 0.46), r: Math.max(6.5, width * 0.105) },
    { x: Math.round(width * 0.64), y: Math.round(height * 0.56), r: Math.max(6.5, width * 0.105) },
    { x: Math.round(width * 0.52), y: Math.round(height * 0.50), r: Math.max(6.0, width * (scenarioId === 'gold_rush' ? 0.14 : 0.085)) },
    { x: Math.round(width * 0.28), y: Math.round(height * 0.24), r: Math.max(5.5, width * 0.085) },
    { x: Math.round(width * 0.80), y: Math.round(height * 0.72), r: Math.max(5.5, width * 0.085) },
    { x: Math.round(width * 0.54), y: Math.round(height * 0.16), r: Math.max(5.0, width * 0.075) },
    { x: Math.round(width * 0.44), y: Math.round(height * 0.80), r: Math.max(5.0, width * 0.075) },
  ];

  // Organic winding sea arms, gulfs, Baltic/Mediterranean-like seas & fjords cutting naturally into the landmass!
  const seaCarves = [];
  if (climate === 'desert_ocean') {
    // Sweeping Mediterranean / Red Sea winding gulfs & coastal bays
    seaCarves.push(
      { x: width * 0.14, y: height * 0.46, r: width * 0.19 },
      { x: width * 0.38, y: height * 0.88, r: width * 0.17 },
      { x: width * 0.62, y: height * 0.12, r: width * 0.18 },
      { x: width * 0.88, y: height * 0.58, r: width * 0.18 },
      { x: width * 0.50, y: height * 0.66, r: width * 0.095 },
      { x: width * 0.46, y: height * 0.30, r: width * 0.085 }
    );
  } else if (climate === 'nordic') {
    // Deep Scandinavian fjords slicing from West & North + glacial inland seas
    seaCarves.push(
      { x: width * 0.08, y: height * 0.34, r: width * 0.19 },
      { x: width * 0.10, y: height * 0.78, r: width * 0.15 },
      { x: width * 0.44, y: height * 0.08, r: width * 0.17 },
      { x: width * 0.72, y: height * 0.06, r: width * 0.15 },
      { x: width * 0.88, y: height * 0.82, r: width * 0.16 },
      { x: width * 0.46, y: height * 0.62, r: width * 0.09 }
    );
  } else {
    // Europe-inspired natural continent: Atlantic bay on West, Mediterranean gulf on South,
    // Baltic/North Sea arm on North, and continuous wild landmass extending East & North-East!
    seaCarves.push(
      { x: width * 0.06, y: height * 0.42, r: width * 0.19 },
      { x: width * 0.08, y: height * 0.86, r: width * 0.15 },
      { x: width * 0.48, y: height * 0.94, r: width * 0.18 },
      { x: width * 0.76, y: height * 0.92, r: width * 0.15 },
      { x: width * 0.38, y: height * 0.06, r: width * 0.16 },
      { x: width * 0.88, y: height * 0.52, r: width * 0.13 },
      { x: width * 0.52, y: height * 0.70, r: width * 0.075 }
    );
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);

      // Strong domain-warping creates dramatic Europe-like peninsulas, crooked bays, & archipelagos!
      const warpX = x + (fbm(x * 0.032, y * 0.032, seed + 307, 3) - 0.5) * 28;
      const warpY = y + (fbm(x * 0.032, y * 0.032, seed + 619, 3) - 0.5) * 28;

      const contNoise = fbm(warpX * 0.024, warpY * 0.024, seed + 17, 4);
      const penNoise = fbm(warpX * 0.058, warpY * 0.058, seed + 193, 3);
      const detailNoise = fbm(x * 0.13, y * 0.13, seed + 211, 2);

      // Base continental height (NO artificial 4-sided square border moat!)
      const seaBias = climate === 'desert_ocean' ? 0.49 : climate === 'nordic' ? 0.45 : 0.42;
      let h = (contNoise - seaBias) * 9.5 + (penNoise - 0.47) * 4.4 + (detailNoise - 0.5) * 1.1;

      // Gently nudge only the western & southern open-sea horizons (leaving north/east continental!)
      const nx = x / (width - 1);
      const ny = y / (height - 1);
      if (nx < 0.10) {
        const edgeFade = smoothstep(1 - nx / 0.10);
        h -= edgeFade * 3.8 * (0.4 + fbm(x * 0.08, y * 0.08, seed + 881, 2));
      }
      if (ny > 0.90 && climate !== 'nordic') {
        const edgeFade = smoothstep((ny - 0.90) / 0.10);
        h -= edgeFade * 3.4 * (0.4 + fbm(x * 0.08, y * 0.08, seed + 997, 2));
      }

      // Carve winding natural bays, fjords, gulfs, and inland seas!
      for (const sea of seaCarves) {
        const d = gridDist(warpX, warpY, sea.x, sea.y);
        if (d < sea.r * 1.25) {
          const eff = Math.max(0, 1 - d / (sea.r * 1.18));
          const blend = smoothstep(eff);
          h = h * (1 - blend * 0.85) + (-2.4) * (blend * 0.85);
        }
      }

      // Add rich multi-level rolling hills, valleys & natural stepped terraces on land
      if (h > 0.45) {
        const landMask = smoothstep(Math.min(1, (h - 0.45) / 1.4));
        const hillWave = (fbm(warpX * 0.056, warpY * 0.056, seed + 733, 3) - 0.47) * 8.6;
        const medWave = (fbm(warpX * 0.105, warpY * 0.105, seed + 1877, 2) - 0.48) * 3.4;
        const ridgeN = 1 - Math.abs(fbm(warpX * 0.078, warpY * 0.078, seed + 1451, 2) * 2 - 1);
        const ridgeLift = (ridgeN * ridgeN - 0.28) * 3.1;
        h += (hillWave + medWave + ridgeLift) * landMask;
        // Distinct readable natural terrace benches on hilltops & valley floors
        h += Math.sin(h * 1.75) * 0.44 * landMask;
      }

      // Add meandering non-conical mountain ridges, spurs & plateau shoulders across the continent
      for (let mIdx = 0; mIdx < mountainCenters.length; mIdx++) {
        const m = mountainCenters[mIdx];
        const wOffX = (fbm(x * 0.09, y * 0.09, seed + 313, 2) - 0.5) * 4.2;
        const wOffY = (fbm(x * 0.09 + 7.1, y * 0.09 - 4.3, seed + 319, 2) - 0.5) * 4.2;
        const wx = x + wOffX;
        const wy = y + wOffY;
        const dxM = (wx - m.x) * 1.15;
        const dyM = wy - m.y;
        const ang = mIdx * 1.15 + (seed % 17) * 0.37;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const along = (dxM * ca + dyM * sa) * 0.74;
        const across = (-dxM * sa + dyM * ca) * 1.18;
        const d = Math.hypot(along, across);
        if (d < m.r * 1.45) {
          const factor = Math.max(0, 1 - d / (m.r * 1.4));
          const ridgeNoise = fbm(wx * 0.13, wy * 0.13, seed + 555, 3);
          const dome = Math.sin(factor * Math.PI * 0.5);
          h += (Math.pow(factor, 1.05) * 5.2) + dome * (ridgeNoise * 4.8);
        }
      }

      // Guarantee a winding natural continental land-corridor connecting Player & AI regions!
      const dxPA = aiStart.x - playerStart.x;
      const dyPA = aiStart.y - playerStart.y;
      const lenSq = dxPA * dxPA + dyPA * dyPA || 1;
      const projT = Math.max(0, Math.min(1, ((x - playerStart.x) * dxPA + (y - playerStart.y) * dyPA) / lenSq));
      const curveOff = Math.sin(projT * Math.PI * 2 + seed) * (width * 0.08);
      const px = playerStart.x + dxPA * projT - (dyPA / Math.sqrt(lenSq)) * curveOff;
      const py = playerStart.y + dyPA * projT + (dxPA / Math.sqrt(lenSq)) * curveOff;
      const dCorridor = gridDist(x, y, px, py);
      if (dCorridor < 8.0 && h < 1.35) {
        const cBlend = smoothstep(1 - dCorridor / 8.0);
        h = h * (1 - cBlend * 0.82) + 1.75 * (cBlend * 0.82);
      }

      // Flatten tight starting HQ courtyards so rolling hills & valleys frame the settlement closely
      for (const start of [playerStart, aiStart]) {
        const d = gridDist(x, y, start.x, start.y);
        if (d < 5.0) {
          const blend = smoothstep(Math.max(0, 1 - d / 5.0));
          h = h * (1 - blend) + 2.4 * blend;
        }
      }

      h = Math.max(0, Math.min(13.5, h < 0.35 ? 0 : h));
      elevation[i] = h === 0 ? 0 : Math.round(h * 10) / 10;

      // Rich multi-biome climate assignment (temperature + moisture + latitude + elevation!)
      const tempNoise = fbm(x * 0.042 + 12, y * 0.042 + 5, seed + 1301, 3);
      const moistNoise = fbm(x * 0.048 + 31, y * 0.048 + 19, seed + 1709, 3);
      const latCold = Math.max(0, (0.35 - y / height) * 0.55); // cooler in far north

      const tempBias =
        climate === 'desert_ocean' ? 0.18 :
        climate === 'mediterranean' ? 0.10 :
        climate === 'nordic' ? -0.22 :
        climate === 'highland' ? -0.06 : 0.0;
      const moistBias =
        climate === 'desert_ocean' ? -0.14 :
        climate === 'nordic' ? 0.08 : 0.0;

      const temp = tempNoise + tempBias - latCold;
      const moist = moistNoise + moistBias;

      if (elevation[i] <= 0.05) {
        terrain[i] = TERRAIN.WATER;
      } else if (elevation[i] < 0.92) {
        terrain[i] = TERRAIN.SAND;
      } else if (elevation[i] >= (climate === 'nordic' ? 8.6 : 10.4)) {
        terrain[i] = TERRAIN.SNOW;
      } else if (elevation[i] >= 6.0) {
        terrain[i] = TERRAIN.MOUNTAIN;
      } else if (climate === 'nordic' && temp < 0.31 && elevation[i] >= 3.2) {
        terrain[i] = TERRAIN.SNOW;
      } else if (elevation[i] >= 4.25) {
        terrain[i] = TERRAIN.HIGHLAND;
      } else if (elevation[i] <= 1.85 && moist > 0.60) {
        terrain[i] = TERRAIN.SWAMP;
      } else if (temp > 0.62 && moist < 0.41) {
        terrain[i] = TERRAIN.DESERT;
      } else if (temp > 0.55 && moist < 0.50) {
        terrain[i] = TERRAIN.DRYLAND;
      } else {
        terrain[i] = moist > 0.51 ? TERRAIN.MEADOW : TERRAIN.GRASS;
      }
    }
  }

  // Raise natural multi-lobe meandering ridge massifs BEFORE smoothing (zero circular cones!)
  const richMountainCenters = [];
  const raiseRichMountainDome = (start, dirX, dirY) => {
    const mx = Math.max(8, Math.min(width - 9, Math.round(start.x + dirX * 10)));
    const my = Math.max(8, Math.min(height - 9, Math.round(start.y + dirY * 9)));
    richMountainCenters.push({ x: mx, y: my, start });
    const rAng = (((start.x * 7 + start.y * 13 + seed) % 360) * Math.PI) / 180;
    const lobes = [
      { cx: mx, cy: my, rad: 6.2, mul: 1.00 },
      { cx: mx + Math.cos(rAng) * 3.4, cy: my + Math.sin(rAng) * 3.4, rad: 5.2, mul: 0.90 },
      { cx: mx - Math.sin(rAng) * 2.8, cy: my + Math.cos(rAng) * 2.8, rad: 4.4, mul: 0.74 },
    ];
    for (let dy = -10; dy <= 10; dy++) {
      for (let dx = -10; dx <= 10; dx++) {
        const x = mx + dx;
        const y = my + dy;
        if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) continue;
        if (gridDist(x, y, start.x, start.y) <= 5.3) continue;
        const wx = x + (fbm(x * 0.18, y * 0.18, seed + 701, 2) - 0.5) * 2.2;
        const wy = y + (fbm(x * 0.18 + 5.2, y * 0.18 - 3.7, seed + 709, 2) - 0.5) * 2.2;
        let lobeH = 0;
        for (const lb of lobes) {
          const ld = gridDist(wx, wy, lb.cx, lb.cy);
          if (ld < lb.rad) {
            const bell = 0.5 * (1 + Math.cos(Math.PI * (ld / lb.rad)));
            const v = Math.pow(bell, 0.82) * lb.mul;
            // Smooth max keeps ridges & saddles organic instead of hard seams
            lobeH = Math.max(lobeH, v) + Math.min(lobeH, v) * 0.14;
          }
        }
        if (lobeH <= 0.01) continue;
        lobeH = Math.min(1.08, lobeH);
        const i = idx(x, y);
        const n = fbm(wx * 0.22, wy * 0.22, seed + 911, 2);
        const targetH = 2.4 + lobeH * (4.3 + 1.8 * n);
        if (targetH > elevation[i]) {
          elevation[i] = Math.round(targetH * 10) / 10;
          if (isWaterTerrain(terrain[i])) {
            terrain[i] = elevation[i] >= 5.9 ? TERRAIN.MOUNTAIN : TERRAIN.GRASS;
          }
        }
      }
    }
  };
  raiseRichMountainDome(playerStart, 1, -1);
  if (hasAI) raiseRichMountainDome(aiStart, -1, 1);

  // Add 6 deterministic rolling grassy hill knolls & sunken lush valley basins for lively height variation!
  const hillKnolls = [];
  for (let k = 0; k < 6; k++) {
    const isBasin = k >= 4;
    const kx = Math.round(width * (0.16 + hash2D(k + 11, seed % 97, seed + 411) * 0.68));
    const ky = Math.round(height * (0.16 + hash2D(seed % 89, k + 23, seed + 419) * 0.68));
    if (gridDist(kx, ky, playerStart.x, playerStart.y) < 5.6) continue;
    if (hasAI && gridDist(kx, ky, aiStart.x, aiStart.y) < 5.6) continue;
    const rad = isBasin ? (5.2 + (k % 2) * 1.4) : (5.0 + (k % 3) * 1.1);
    const delta = isBasin ? -(0.9 + (k % 2) * 0.3) : (1.6 + (k % 3) * 0.45);
    hillKnolls.push({ kx, ky, rad, delta, isBasin });
  }
  for (const kn of hillKnolls) {
    const rCeil = Math.ceil(kn.rad);
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const x = kn.kx + dx;
        const y = kn.ky + dy;
        if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) continue;
        if (gridDist(x, y, playerStart.x, playerStart.y) < 5.4) continue;
        if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) < 5.4) continue;
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i]) || elevation[i] < 1.0) continue;
        const d = gridDist(x, y, kn.kx, kn.ky);
        if (d >= kn.rad) continue;
        const bell = 0.5 * (1 + Math.cos(Math.PI * (d / kn.rad)));
        const nextE = elevation[i] + bell * kn.delta;
        elevation[i] = Math.round(Math.max(kn.isBasin ? 1.15 : 1.0, Math.min(12.8, nextE)) * 10) / 10;
      }
    }
  }

  // Smooth land elevations (1 gentle 6-neighbor pass + 2 slope-clamp relaxation passes)
  // so hills keep crisp multi-level relief while staying smooth and buildable!
  const tempElev = new Float32Array(elevation);
  for (let pass = 0; pass < 1; pass++) {
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i])) continue;
        const nbs = getNeighbors(x, y, width, height);
        let sum = tempElev[i] * 3.0;
        let cnt = 3.0;
        for (const nb of nbs) {
          sum += tempElev[idx(nb.x, nb.y)];
          cnt++;
        }
        elevation[i] = Math.round((sum / cnt) * 10) / 10;
      }
    }
    tempElev.set(elevation);
  }
  const MAX_LAND_STEP = 1.14;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i])) continue;
        const nbs = getNeighbors(x, y, width, height);
        for (const nb of nbs) {
          const ni = idx(nb.x, nb.y);
          if (isWaterTerrain(terrain[ni])) continue;
          const diff = elevation[i] - elevation[ni];
          if (Math.abs(diff) > MAX_LAND_STEP) {
            const adjust = (Math.abs(diff) - MAX_LAND_STEP) * 0.5;
            if (diff > 0) {
              elevation[i] -= adjust;
              elevation[ni] += adjust;
            } else {
              elevation[i] += adjust;
              elevation[ni] -= adjust;
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < elevation.length; i++) {
    if (elevation[i] > 0) elevation[i] = Math.round(elevation[i] * 10) / 10;
  }

  // Re-clamp starting HQ plateau flat & lush with tighter feathered slope into surrounding hills
  for (const start of [playerStart, aiStart]) {
    for (let y = Math.max(3, start.y - 6); y <= Math.min(height - 4, start.y + 6); y++) {
      for (let x = Math.max(3, start.x - 6); x <= Math.min(width - 4, start.x + 6); x++) {
        const d = gridDist(x, y, start.x, start.y);
        const i = idx(x, y);
        if (d <= 2.8) {
          elevation[i] = 2.5;
          terrain[i] = TERRAIN.MEADOW;
        } else if (d <= 5.0 && !isWaterTerrain(terrain[i])) {
          const blend = smoothstep(1 - (d - 2.8) / 2.2);
          elevation[i] = Math.round((elevation[i] * (1 - blend) + 2.5 * blend) * 10) / 10;
        }
      }
    }
  }

  // Final slope-clamp passes outside HQ flat courtyards to guarantee smooth hills everywhere
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i])) continue;
        if (gridDist(x, y, playerStart.x, playerStart.y) <= 2.8) continue;
        if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) <= 2.8) continue;
        for (const nb of getNeighbors(x, y, width, height)) {
          const ni = idx(nb.x, nb.y);
          if (isWaterTerrain(terrain[ni])) continue;
          const diff = elevation[i] - elevation[ni];
          if (Math.abs(diff) > MAX_LAND_STEP) {
            const adjust = (Math.abs(diff) - MAX_LAND_STEP) * 0.5;
            const nbLocked = gridDist(nb.x, nb.y, playerStart.x, playerStart.y) <= 2.8 ||
              (hasAI && gridDist(nb.x, nb.y, aiStart.x, aiStart.y) <= 2.8);
            if (nbLocked) {
              elevation[i] += diff > 0 ? -adjust * 2 : adjust * 2;
            } else if (diff > 0) {
              elevation[i] -= adjust;
              elevation[ni] += adjust;
            } else {
              elevation[i] += adjust;
              elevation[ni] -= adjust;
            }
          }
        }
      }
    }
  }
  // Safety convergence pass relaxing only steep cliffs (> 1.30) without reshaping gentle meadows
  const HARD_MAX_LAND_STEP = 1.30;
  for (let pass = 0; pass < 16; pass++) {
    let changed = false;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i])) continue;
        if (gridDist(x, y, playerStart.x, playerStart.y) <= 2.8) continue;
        if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) <= 2.8) continue;
        for (const nb of getNeighbors(x, y, width, height)) {
          const ni = idx(nb.x, nb.y);
          if (isWaterTerrain(terrain[ni])) continue;
          const diff = elevation[i] - elevation[ni];
          if (Math.abs(diff) > HARD_MAX_LAND_STEP) {
            const adjust = (Math.abs(diff) - HARD_MAX_LAND_STEP) * 0.5;
            const nbLocked = gridDist(nb.x, nb.y, playerStart.x, playerStart.y) <= 2.8 ||
              (hasAI && gridDist(nb.x, nb.y, aiStart.x, aiStart.y) <= 2.8);
            if (nbLocked) {
              elevation[i] += diff > 0 ? -adjust * 2 : adjust * 2;
            } else if (diff > 0) {
              elevation[i] -= adjust;
              elevation[ni] += adjust;
            } else {
              elevation[i] += adjust;
              elevation[ni] -= adjust;
            }
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  // Re-assign alpine elevation biomes from final smoothed land elevations so rock/snow borders match 3D slopes!
  const snowThresh = climate === 'nordic' ? 8.6 : 10.4;
  for (let i = 0; i < terrain.length; i++) {
    if (isWaterTerrain(terrain[i]) || terrain[i] === TERRAIN.SAND) continue;
    const e = elevation[i];
    if (e >= snowThresh) {
      terrain[i] = TERRAIN.SNOW;
    } else if (e >= 5.9) {
      terrain[i] = TERRAIN.MOUNTAIN;
    } else if (e >= 4.25) {
      terrain[i] = TERRAIN.HIGHLAND;
    } else if (terrain[i] === TERRAIN.MOUNTAIN || terrain[i] === TERRAIN.SNOW || terrain[i] === TERRAIN.HIGHLAND) {
      terrain[i] = e <= 2.6 ? TERRAIN.MEADOW : TERRAIN.GRASS;
    }
  }

  // Differentiate Deep Ocean vs Coastal Shallows & populate visible Ocean/Lake Fish Stocks!
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      if (terrain[i] !== TERRAIN.WATER) continue;
      // Check if within 2 steps of any land tile
      let nearLand = false;
      let adjLand = false;
      for (let dy = -2; dy <= 2 && !adjLand; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const nt = terrain[idx(nx, ny)];
          if (!isWaterTerrain(nt)) {
            nearLand = true;
            if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
              adjLand = true;
              break;
            }
          }
        }
      }
      if (!nearLand) {
        terrain[i] = TERRAIN.DEEP_WATER;
      } else {
        // Populate coastal waters & inland lakes with visible fish shoals (densest right off shore)!
        const shoal = fbm(x * 0.21, y * 0.21, seed + 4409, 2);
        if ((adjLand && shoal > 0.34) || (!adjLand && shoal > 0.56)) {
          fishAmount[i] = 7 + Math.floor(rng() * 10); // 7..16 fish per rich spot
        }
      }
    }
  }

  // Guarantee abundant visible fish shoals in the coastal ocean right below/around the player's base!
  for (let y = Math.max(0, playerStart.y - 2); y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      if (terrain[i] !== TERRAIN.WATER) continue;
      if (gridDist(x, y, playerStart.x, playerStart.y) > 22) continue;
      let nearShore = false;
      for (let dy = -3; dy <= 3 && !nearShore; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < width && ny < height && !isWaterTerrain(terrain[idx(nx, ny)])) {
            nearShore = true;
            break;
          }
        }
      }
      if (nearShore && rng() < 0.85) {
        fishAmount[i] = Math.max(fishAmount[i], 13 + Math.floor(rng() * 6));
      }
    }
  }

  // Populate minerals inside mountains + underground water in meadows/valleys
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = idx(x, y);
      if (terrain[i] === TERRAIN.MOUNTAIN) {
        const cNoise = fbm(x * 0.19, y * 0.19, seed + 111, 2);
        const iNoise = fbm(x * 0.19, y * 0.19, seed + 222, 2);
        const gNoise = fbm(x * 0.19, y * 0.19, seed + 333, 2);
        const rNoise = fbm(x * 0.19, y * 0.19, seed + 444, 2);

        const goldBoost = scenarioId === 'gold_rush' ? 0.14 : 0.0;
        const best = Math.max(cNoise, iNoise, gNoise + goldBoost, rNoise - 0.05);
        if (best > 0.41) {
          if (best === gNoise + goldBoost) mineralType[i] = MINERAL.GOLD;
          else if (best === iNoise) mineralType[i] = MINERAL.IRON;
          else if (best === cNoise) mineralType[i] = MINERAL.COAL;
          else mineralType[i] = MINERAL.GRANITE;
          // 3 distinct richness tiers: Small (12..24), Medium (30..48), Rich Motherlode (60..88)!
          if (best > 0.64) {
            mineralAmount[i] = 60 + Math.floor(rng() * 29); // Level 3: Rich
          } else if (best > 0.52) {
            mineralAmount[i] = 30 + Math.floor(rng() * 19); // Level 2: Medium
          } else {
            mineralAmount[i] = 12 + Math.floor(rng() * 13); // Level 1: Small
          }
        }
      } else if (terrain[i] === TERRAIN.GRASS || terrain[i] === TERRAIN.MEADOW || terrain[i] === TERRAIN.HIGHLAND) {
        mineralType[i] = MINERAL.WATER;
        mineralAmount[i] = 99;
      }
    }
  }

  // Guarantee accessible mountain mineral veins inside each smoothed starter mountain dome
  for (const mc of richMountainCenters) {
    const types = [MINERAL.COAL, MINERAL.IRON, MINERAL.GOLD, MINERAL.COAL, MINERAL.IRON];
    const tierAmounts = [72, 40, 18, 42, 68, 20];
    let tIdx = 0;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const x = mc.x + dx;
        const y = mc.y + dy;
        const d = gridDist(x, y, mc.x, mc.y);
        if (d <= 3.3 && x > 4 && y > 4 && x < width - 5 && y < height - 5) {
          const i = idx(x, y);
          if (gridDist(x, y, mc.start.x, mc.start.y) > 6.5) {
            terrain[i] = TERRAIN.MOUNTAIN;
            mineralType[i] = types[tIdx % types.length];
            mineralAmount[i] = tierAmounts[tIdx % tierAmounts.length];
            tIdx++;
          }
        }
      }
    }
  }

  // Helper: keep mountain mine areas AND their immediate rim (plus 1 row north) 100% free of random objects!
  const isMountainOrRim = (x, y) => {
    if (terrain[idx(x, y)] === TERRAIN.MOUNTAIN) return true;
    const nbs = getNeighbors(x, y, width, height);
    for (const nb of nbs) {
      if (terrain[idx(nb.x, nb.y)] === TERRAIN.MOUNTAIN) return true;
    }
    if (y + 1 < height && terrain[idx(x, y + 1)] === TERRAIN.MOUNTAIN) return true;
    return false;
  };

  // Prevent trees/palms from ever spawning inside water or dangling right over the wet waterline
  const isTooCloseToWaterForTree = (x, y) => {
    const i = idx(x, y);
    const t = terrain[i];
    if (isWaterTerrain(t) || elevation[i] < 1.0) return true;
    if (t === TERRAIN.SAND || elevation[i] < 1.45) {
      for (const nb of getNeighbors(x, y, width, height)) {
        if (isWaterTerrain(terrain[idx(nb.x, nb.y)])) return true;
      }
    }
    return false;
  };

  // Palms only grow on pure sandy beaches — never on grass-blended patches or interior desert dunes!
  const isTrueBeachSand = (x, y) => {
    const i = idx(x, y);
    if (terrain[i] !== TERRAIN.SAND || isTooCloseToWaterForTree(x, y)) return false;
    for (const nb of getNeighbors(x, y, width, height)) {
      const nt = terrain[idx(nb.x, nb.y)];
      if (nt === TERRAIN.GRASS || nt === TERRAIN.MEADOW || nt === TERRAIN.HIGHLAND || nt === TERRAIN.DRYLAND || nt === TERRAIN.MOUNTAIN) {
        return false;
      }
    }
    return true;
  };

  // Place varied biome-specific forests (6 tree species!), granite boulders, AND rich natural scenic details
  // (animal bones, mushrooms, wildflowers, swamp reeds, cacti, fallen mossy logs, weathered stones)!
  for (let y = 3; y < height - 3; y++) {
    for (let x = 3; x < width - 3; x++) {
      const i = idx(x, y);
      const t = terrain[i];
      if (t === TERRAIN.WATER) {
        // Floating water lily pads & blossoms in calm shallow coves!
        if (rng() < 0.045) {
          objectType[i] = OBJECT_TYPE.LILYPADS;
          objectStage[i] = 1;
        }
        continue;
      }
      if (t === TERRAIN.DEEP_WATER || isMountainOrRim(x, y)) continue;
      if (t === TERRAIN.SNOW) {
        if (rng() < 0.045) {
          objectType[i] = OBJECT_TYPE.CAIRN;
          objectStage[i] = 1;
        }
        continue;
      }

      if (gridDist(x, y, playerStart.x, playerStart.y) < 3.8) continue;
      if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) < 3.8) continue;

      const forestVal = fbm(x * 0.14, y * 0.14, seed + 707, 3);
      const stoneVal = fbm(x * 0.23, y * 0.23, seed + 808, 2);
      const r = rng();

      const hasNearbyGranite = (gx, gy, minDist = 2.5) => {
        const rad = Math.ceil(minDist);
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            if (Math.hypot(dx, dy) < minDist && objectType[idx(nx, ny)] === OBJECT_TYPE.GRANITE) {
              return true;
            }
          }
        }
        return false;
      };
      const isOpenRockClearing = stoneVal > 0.75 && forestVal < 0.49;

      if (t === TERRAIN.DESERT) {
        if (r < 0.058) {
          objectType[i] = OBJECT_TYPE.BONES;
          objectStage[i] = 1 + (i % 2);
        } else if (r < 0.12) {
          objectType[i] = OBJECT_TYPE.CACTUS;
          objectStage[i] = 1;
        } else if (r < 0.145) {
          objectType[i] = OBJECT_TYPE.RUINS;
          objectStage[i] = 1;
        } else if (r < 0.175) {
          objectType[i] = OBJECT_TYPE.PEBBLES;
          objectStage[i] = 1;
        }
        continue;
      }

      if (t === TERRAIN.SAND) {
        if (r < 0.075 && climate !== 'nordic' && isTrueBeachSand(x, y)) {
          objectType[i] = OBJECT_TYPE.TREE_PALM;
          objectStage[i] = 3;
        } else if (r < 0.135) {
          objectType[i] = OBJECT_TYPE.DRIFTWOOD;
          objectStage[i] = 1;
        } else if (r < 0.175) {
          objectType[i] = OBJECT_TYPE.PEBBLES;
          objectStage[i] = 1;
        } else if (r < 0.198) {
          objectType[i] = OBJECT_TYPE.BONES;
          objectStage[i] = 1;
        }
        continue;
      }

      if (t === TERRAIN.SWAMP) {
        if (r < 0.25) {
          objectType[i] = OBJECT_TYPE.REEDS;
          objectStage[i] = 1;
        } else if (r < 0.38) {
          objectType[i] = OBJECT_TYPE.MUSHROOMS;
          objectStage[i] = 1;
        } else if (r < 0.47) {
          objectType[i] = OBJECT_TYPE.FALLEN_LOG;
          objectStage[i] = 1;
        } else if (r < 0.54) {
          objectType[i] = OBJECT_TYPE.FERNS;
          objectStage[i] = 1;
        } else if (r < 0.59) {
          objectType[i] = OBJECT_TYPE.STUMP;
          objectStage[i] = 1;
        } else if (r < 0.63) {
          objectType[i] = OBJECT_TYPE.BONES;
          objectStage[i] = 1;
        }
        continue;
      }

      if (t === TERRAIN.DRYLAND) {
        if (!isOpenRockClearing && forestVal > 0.60 && r < 0.46) {
          objectType[i] = r < 0.26 ? OBJECT_TYPE.TREE_CYPRESS : OBJECT_TYPE.TREE_OAK;
          objectStage[i] = 3;
        } else if (r < 0.055) {
          objectType[i] = OBJECT_TYPE.BONES;
          objectStage[i] = 1;
        } else if (r < 0.085) {
          objectType[i] = OBJECT_TYPE.RUINS;
          objectStage[i] = 1;
        } else if (r < 0.115) {
          objectType[i] = OBJECT_TYPE.MILESTONE;
          objectStage[i] = 1;
        } else if (r < 0.165) {
          objectType[i] = OBJECT_TYPE.BUSH;
          objectStage[i] = 1;
        } else if (r < 0.205) {
          objectType[i] = OBJECT_TYPE.PEBBLES;
          objectStage[i] = 1;
        }
        continue;
      }

      if (t === TERRAIN.HIGHLAND) {
        if (!isOpenRockClearing && forestVal > 0.50 && r < 0.74) {
          const tr = rng();
          objectType[i] =
            tr < 0.45 ? OBJECT_TYPE.TREE_PINE :
            tr < 0.78 ? OBJECT_TYPE.TREE_AUTUMN : OBJECT_TYPE.TREE_BIRCH;
          objectStage[i] = 3;
        } else if (r < 0.065) {
          objectType[i] = OBJECT_TYPE.MUSHROOMS;
          objectStage[i] = 1;
        } else if (r < 0.115) {
          objectType[i] = OBJECT_TYPE.FERNS;
          objectStage[i] = 1;
        } else if (r < 0.155) {
          objectType[i] = OBJECT_TYPE.CAIRN;
          objectStage[i] = 1;
        } else if (r < 0.195) {
          objectType[i] = OBJECT_TYPE.FALLEN_LOG;
          objectStage[i] = 1;
        } else if (r < 0.23) {
          objectType[i] = OBJECT_TYPE.STUMP;
          objectStage[i] = 1;
        } else if (r < 0.26) {
          objectType[i] = OBJECT_TYPE.PEBBLES;
          objectStage[i] = 1;
        }
        continue;
      }

      // Lush GRASS & MEADOW valleys packed with vibrant botanical & historical details!
      if (!isOpenRockClearing && forestVal > 0.54 && r < 0.78) {
        const tr = rng();
        objectType[i] =
          tr < 0.30 ? OBJECT_TYPE.TREE_PINE :
          tr < 0.56 ? OBJECT_TYPE.TREE_OAK :
          tr < 0.80 ? OBJECT_TYPE.TREE_BIRCH : OBJECT_TYPE.TREE_AUTUMN;
        objectStage[i] = 3;
      } else if (r < 0.036) {
        objectType[i] = OBJECT_TYPE.MUSHROOMS;
        objectStage[i] = 1;
      } else if (r < 0.088) {
        objectType[i] = OBJECT_TYPE.FLOWERS;
        objectStage[i] = 1;
      } else if (r < 0.125) {
        objectType[i] = OBJECT_TYPE.BERRIES;
        objectStage[i] = 1;
      } else if (r < 0.162) {
        objectType[i] = OBJECT_TYPE.FERNS;
        objectStage[i] = 1;
      } else if (r < 0.188) {
        objectType[i] = OBJECT_TYPE.BUSH;
        objectStage[i] = 1;
      } else if (r < 0.208) {
        objectType[i] = OBJECT_TYPE.STUMP;
        objectStage[i] = 1;
      } else if (r < 0.226) {
        objectType[i] = OBJECT_TYPE.FALLEN_LOG;
        objectStage[i] = 1;
      } else if (r < 0.244) {
        objectType[i] = OBJECT_TYPE.PEBBLES;
        objectStage[i] = 1;
      } else if (r < 0.256) {
        objectType[i] = OBJECT_TYPE.RUINS;
        objectStage[i] = 1;
      } else if (r < 0.268) {
        objectType[i] = OBJECT_TYPE.MILESTONE;
        objectStage[i] = 1;
      } else if (r < 0.276) {
        objectType[i] = OBJECT_TYPE.BONES;
        objectStage[i] = 1;
      }
    }
  }

  // Open-meadow white-bark birch groves: bright graceful birch clusters along forest edges & hill slopes!
  for (let y = 3; y < height - 3; y++) {
    for (let x = 3; x < width - 3; x++) {
      const i = idx(x, y);
      if (objectType[i] !== OBJECT_TYPE.NONE) continue;
      if (isMountainOrRim(x, y)) continue;
      const t = terrain[i];
      if (t !== TERRAIN.GRASS && t !== TERRAIN.MEADOW && t !== TERRAIN.HIGHLAND) continue;
      if (gridDist(x, y, playerStart.x, playerStart.y) < 5.0) continue;
      if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) < 5.0) continue;
      const forestVal = fbm(x * 0.088, y * 0.088, seed + 2203, 3);
      const birchPatch = fbm(x * 0.14 + 9.2, y * 0.14 - 4.7, seed + 3313, 2);
      if (forestVal > 0.34 && forestVal <= 0.54 && birchPatch > 0.62 && rng() < 0.24) {
        objectType[i] = OBJECT_TYPE.TREE_BIRCH;
        objectStage[i] = 3;
      }
    }
  }

  // Combined Granite Quarry Cluster Pass: form cohesive multi-rock massifs in open non-forest clearings!
  const isGraniteTerrain = (t) =>
    t === TERRAIN.GRASS || t === TERRAIN.MEADOW || t === TERRAIN.HIGHLAND || t === TERRAIN.DRYLAND || t === TERRAIN.DESERT;

  const hasNearbyGraniteGlobal = (gx, gy, minDist = 7.2) => {
    const rad = Math.ceil(minDist);
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (Math.hypot(dx, dy) < minDist && objectType[idx(nx, ny)] === OBJECT_TYPE.GRANITE) {
          return true;
        }
      }
    }
    return false;
  };

  const hasNearbyTree = (gx, gy, minDist = 2.0) => {
    const rad = Math.ceil(minDist);
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (gridDist(gx, gy, nx, ny) <= minDist && isTree(objectType[idx(nx, ny)])) {
          return true;
        }
      }
    }
    return false;
  };

  const clearTreesNear = (gx, gy, maxDist = 2.0) => {
    const rad = Math.ceil(maxDist);
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = idx(nx, ny);
        if (gridDist(gx, gy, nx, ny) <= maxDist && isTree(objectType[ni])) {
          objectType[ni] = OBJECT_TYPE.NONE;
          objectStage[ni] = 0;
        }
      }
    }
  };

  for (let y = 4; y < height - 4; y++) {
    for (let x = 4; x < width - 4; x++) {
      const i = idx(x, y);
      if (isMountainOrRim(x, y) || !isGraniteTerrain(terrain[i])) continue;
      if (gridDist(x, y, playerStart.x, playerStart.y) <= 4.2) continue;
      if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) <= 4.2) continue;

      const forestVal = fbm(x * 0.14, y * 0.14, seed + 707, 3);
      const stoneVal = fbm(x * 0.23, y * 0.23, seed + 808, 2);
      if (stoneVal <= 0.72 || forestVal >= 0.47) continue;
      if (hasNearbyGraniteGlobal(x, y, 7.2) || hasNearbyTree(x, y, 2.3)) continue;

      const nbs = getNeighbors(x, y, width, height)
        .filter((nb) => {
          if (nb.x < 4 || nb.y < 4 || nb.x >= width - 4 || nb.y >= height - 4) return false;
          const ni = idx(nb.x, nb.y);
          if (isMountainOrRim(nb.x, nb.y) || !isGraniteTerrain(terrain[ni])) return false;
          if (gridDist(nb.x, nb.y, playerStart.x, playerStart.y) <= 4.0) return false;
          if (hasAI && gridDist(nb.x, nb.y, aiStart.x, aiStart.y) <= 4.0) return false;
          if (hasNearbyTree(nb.x, nb.y, 2.0)) return false;
          return true;
        });
      if (nbs.length < 2) continue;

      // Shuffle candidate neighbors deterministically and pick 2–4 combined granite boulders!
      for (let k = nbs.length - 1; k > 0; k--) {
        const j = Math.floor(rng() * (k + 1));
        const tmp = nbs[k]; nbs[k] = nbs[j]; nbs[j] = tmp;
      }
      const clusterExtras = nbs.slice(0, Math.min(nbs.length, 2 + Math.floor(rng() * 3)));
      objectType[i] = OBJECT_TYPE.GRANITE;
      objectStage[i] = 6;
      for (const nb of clusterExtras) {
        const ni = idx(nb.x, nb.y);
        objectType[ni] = OBJECT_TYPE.GRANITE;
        objectStage[ni] = 4 + Math.floor(rng() * 3);
      }
    }
  }

  // Guarantee starter forest grove & a combined 3–4 rock granite quarry massif in open ground for both starts
  const ensureStarterResources = (start) => {
    const outcropOffsets = [
      [-5, -2, 6],
      [-6, -2, 6],
      [-5, -1, 5],
      [-4, -2, 5],
    ];
    for (const [ox, oy, st] of outcropOffsets) {
      const x = Math.max(4, Math.min(width - 5, start.x + ox));
      const y = Math.max(4, Math.min(height - 5, start.y + oy));
      const i = idx(x, y);
      if (
        !isMountainOrRim(x, y) &&
        (terrain[i] === TERRAIN.GRASS || terrain[i] === TERRAIN.MEADOW || terrain[i] === TERRAIN.HIGHLAND) &&
        gridDist(x, y, start.x, start.y) > 3.2
      ) {
        clearTreesNear(x, y, 2.0);
        objectType[i] = OBJECT_TYPE.GRANITE;
        objectStage[i] = st;
      }
    }

    const fx = Math.max(4, Math.min(width - 5, start.x + 4));
    const fy = Math.max(4, Math.min(height - 5, start.y + 2));
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = fx + dx;
        const y = fy + dy;
        if (x < 4 || y < 4 || x >= width - 4 || y >= height - 4) continue;
        const i = idx(x, y);
        if (
          !isMountainOrRim(x, y) &&
          (terrain[i] === TERRAIN.GRASS || terrain[i] === TERRAIN.MEADOW) &&
          gridDist(x, y, start.x, start.y) > 3.5 &&
          !hasNearbyGraniteGlobal(x, y, 2.2)
        ) {
          if (objectType[i] === OBJECT_TYPE.NONE && rng() < 0.84) {
            const tr = rng();
            objectType[i] =
              tr < 0.30 ? OBJECT_TYPE.TREE_PINE :
              tr < 0.55 ? OBJECT_TYPE.TREE_OAK :
              tr < 0.80 ? OBJECT_TYPE.TREE_BIRCH : OBJECT_TYPE.TREE_AUTUMN;
            objectStage[i] = 3;
          }
        }
      }
    }
  };

  ensureStarterResources(playerStart);
  if (hasAI) ensureStarterResources(aiStart);

  // Woodland-edge bush pass: tuck lush green, autumn amber, and berry shrubs along treeline borders
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = idx(x, y);
      if (objectType[i] !== OBJECT_TYPE.NONE) continue;
      if (isMountainOrRim(x, y)) continue;
      const t = terrain[i];
      if (t !== TERRAIN.GRASS && t !== TERRAIN.MEADOW && t !== TERRAIN.HIGHLAND) continue;
      if (gridDist(x, y, playerStart.x, playerStart.y) <= 3.2) continue;
      if (hasAI && gridDist(x, y, aiStart.x, aiStart.y) <= 3.2) continue;

      let treeNeighbors = 0;
      for (const nb of getNeighbors(x, y)) {
        if (nb.x < 0 || nb.y < 0 || nb.x >= width || nb.y >= height) continue;
        if (isTree(objectType[idx(nb.x, nb.y)])) treeNeighbors++;
      }
      if (treeNeighbors >= 1 && treeNeighbors <= 3 && rng() < 0.41) {
        objectType[i] = rng() < 0.17 ? OBJECT_TYPE.BERRIES : OBJECT_TYPE.BUSH;
        objectStage[i] = 1;
      }
    }
  }

  // Final defensive cleanup: guarantee zero random objects inside or bordering mountain mine areas,
  // zero trees standing in or overhanging water, and zero trees directly touching granite quarry formations!
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      if (isMountainOrRim(x, y)) {
        objectType[i] = OBJECT_TYPE.NONE;
        objectStage[i] = 0;
        continue;
      }
      if (isTree(objectType[i]) && isTooCloseToWaterForTree(x, y)) {
        objectType[i] = OBJECT_TYPE.NONE;
        objectStage[i] = 0;
        continue;
      }
      if (objectType[i] === OBJECT_TYPE.TREE_PALM && !isTrueBeachSand(x, y)) {
        objectType[i] = OBJECT_TYPE.NONE;
        objectStage[i] = 0;
        continue;
      }
      if (objectType[i] === OBJECT_TYPE.GRANITE) {
        for (const nb of getNeighbors(x, y, width, height)) {
          const ni = idx(nb.x, nb.y);
          if (isTree(objectType[ni])) {
            objectType[ni] = OBJECT_TYPE.NONE;
            objectStage[ni] = 0;
          }
        }
      }
    }
  }

  return {
    width,
    height,
    seed,
    scenarioId,
    climate,
    playerStart,
    aiStart,
    elevation,
    terrain,
    objectType,
    objectStage,
    mineralType,
    mineralAmount,
    fishAmount,
    signMineral,
    signSize,
    owner,
    explored,
    siteCache,
    idx,
    inBounds(x, y) {
      return x >= 0 && y >= 0 && x < width && y < height;
    },
  };
}

function createTutorialMap(scenario) {
  const width = scenario.width || 68;
  const height = scenario.height || 68;
  const seed = scenario.seed || 2027;
  const scenarioId = scenario.id || 'tutorial';
  const climate = scenario.climate || 'diverse';
  const rng = createRng(seed);
  const size = width * height;

  const elevation = new Float32Array(size);
  const terrain = new Uint8Array(size);
  const objectType = new Uint8Array(size);
  const objectStage = new Uint8Array(size);
  const mineralType = new Uint8Array(size);
  const mineralAmount = new Uint8Array(size);
  const fishAmount = new Uint8Array(size);
  const signMineral = new Uint8Array(size);
  const signSize = new Uint8Array(size);
  const owner = new Int8Array(size).fill(-1);
  const explored = new Uint8Array(size);
  const siteCache = new Uint8Array(size);

  const idx = (x, y) => y * width + x;

  const playerStart = { x: 24, y: 34 };
  const aiStart = { x: 42, y: 34 };

  // Build sunlit island silhouette with curved fish-rich bay directly south of Player HQ
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      const coastNoise = (fbm(x * 0.09, y * 0.09, seed + 41, 3) - 0.5) * 4.2;

      const distWest = x - 7;
      const distEast = (width - 8) - x;
      const distNorth = y - 8;
      const distSouth = (height - 11) - y;
      const minEdge = Math.min(distWest, distEast, distNorth, distSouth) + coastNoise;

      // Carve turquoise fishing bay centered south of HQ at (24, 46)
      const bayDx = (x - 24) / 8.5;
      const bayDy = (y - 46) / 6.2;
      const bayDist = Math.hypot(bayDx, bayDy) + (fbm(x * 0.17, y * 0.17, seed + 137, 2) - 0.5) * 0.18;
      const inBay = y >= 41 && bayDist < 1.0;

      if (minEdge <= 0 || inBay) {
        elevation[i] = 0;
        terrain[i] = TERRAIN.WATER;
        continue;
      }

      // Gentle rolling hills in the north & scenic edges, flat buildable heartland in center
      let h = 2.5;
      if (y < 24) {
        const hillT = smoothstep(Math.min(1, (24 - y) / 14));
        const hillNoise = fbm(x * 0.11, y * 0.11, seed + 301, 3);
        h = 2.5 + hillT * (1.2 + hillNoise * 2.2);
      } else {
        h = 2.4 + (fbm(x * 0.08, y * 0.08, seed + 511, 2) - 0.5) * 0.6;
      }

      // Taper smoothly toward sandy shoreline
      if (minEdge < 2.6) {
        h *= smoothstep(minEdge / 2.6);
      }
      if (y === 40 && x >= 16 && x <= 32) {
        h = Math.min(h, 0.85);
      }

      elevation[i] = h < 0.3 ? 0 : Math.round(h * 10) / 10;
      if (elevation[i] <= 0.05) {
        terrain[i] = TERRAIN.WATER;
      } else if (elevation[i] < 0.92) {
        terrain[i] = TERRAIN.SAND;
      } else if (elevation[i] >= 4.25) {
        terrain[i] = TERRAIN.HIGHLAND;
      } else {
        terrain[i] = fbm(x * 0.09, y * 0.09, seed + 719, 2) > 0.45 ? TERRAIN.MEADOW : TERRAIN.GRASS;
      }
    }
  }

  // Ensure crisp sandy beach rim along y=40 overlooking the bay (and shallow water south at y=41..49)
  for (let x = 15; x <= 33; x++) {
    const shoreY = 40 + Math.round(Math.abs(x - 24) > 7 ? 1 : 0);
    if (shoreY < height) {
      const si = idx(x, shoreY);
      if (terrain[si] !== TERRAIN.WATER) {
        terrain[si] = TERRAIN.SAND;
        elevation[si] = 0.7;
      }
    }
  }

  // Guarantee flat lush heartland around Player HQ AND eastern frontier corridor to Enemy Barracks
  for (let y = 26; y <= 39; y++) {
    for (let x = 15; x <= 48; x++) {
      const i = idx(x, y);
      if (isWaterTerrain(terrain[i])) continue;
      const inHQ = gridDist(x, y, playerStart.x, playerStart.y) <= 10.5;
      const inCorridor = x >= 24 && x <= 46 && y >= 29 && y <= 39;
      if (inHQ || inCorridor) {
        elevation[i] = 2.5;
        terrain[i] = fbm(x * 0.14, y * 0.14, seed + 887, 2) > 0.42 ? TERRAIN.MEADOW : TERRAIN.GRASS;
      }
    }
  }

  // Smooth elevations outside the flat zone (2 gentle passes)
  const tempElev = new Float32Array(elevation);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const i = idx(x, y);
        if (isWaterTerrain(terrain[i])) continue;
        if (gridDist(x, y, playerStart.x, playerStart.y) <= 9.5) continue;
        if (x >= 24 && x <= 46 && y >= 29 && y <= 39) continue;
        const nbs = getNeighbors(x, y, width, height);
        let sum = tempElev[i] * 2.5;
        let cnt = 2.5;
        for (const nb of nbs) {
          sum += tempElev[idx(nb.x, nb.y)];
          cnt++;
        }
        elevation[i] = Math.round((sum / cnt) * 10) / 10;
      }
    }
    tempElev.set(elevation);
  }

  // Classify deep water vs shallow coastal water & populate guaranteed rich fish bay!
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = idx(x, y);
      if (terrain[i] !== TERRAIN.WATER) continue;
      let nearLand = false;
      for (let dy = -2; dy <= 2 && !nearLand; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (!isWaterTerrain(terrain[idx(nx, ny)])) {
            nearLand = true;
            break;
          }
        }
      }
      if (!nearLand) {
        terrain[i] = TERRAIN.DEEP_WATER;
      }
    }
  }
  for (let y = 41; y <= 49; y++) {
    for (let x = 17; x <= 32; x++) {
      const i = idx(x, y);
      if (isWaterTerrain(terrain[i])) {
        terrain[i] = TERRAIN.WATER;
        fishAmount[i] = 14 + Math.floor(rng() * 7);
      }
    }
  }

  // Set underground water for Wells on all grass/meadow/highland tiles
  for (let i = 0; i < size; i++) {
    if (terrain[i] === TERRAIN.GRASS || terrain[i] === TERRAIN.MEADOW || terrain[i] === TERRAIN.HIGHLAND) {
      mineralType[i] = MINERAL.WATER;
      mineralAmount[i] = 99;
    }
  }

  const isReservedClear = (x, y) => {
    if (gridDist(x, y, playerStart.x, playerStart.y) <= 3.6) return true;
    if (gridDist(x, y, aiStart.x, aiStart.y) <= 3.6) return true;
    // Keep eastern frontier road & Guardhouse corridor crystal clear
    if (x >= 28 && x <= 40 && y >= 32 && y <= 36) return true;
    return false;
  };

  // Guaranteed starter forest grove north/northwest of Player HQ for Woodcutter
  const treePalette = [OBJECT_TYPE.TREE_PINE, OBJECT_TYPE.TREE_OAK, OBJECT_TYPE.TREE_BIRCH, OBJECT_TYPE.TREE_AUTUMN];
  const groveCenters = [
    { x: 26, y: 28, r: 2.9 },
    { x: 20, y: 29, r: 2.8 },
  ];
  for (const g of groveCenters) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = g.x + dx;
        const y = g.y + dy;
        if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) continue;
        if (gridDist(x, y, g.x, g.y) > g.r || isReservedClear(x, y)) continue;
        const i = idx(x, y);
        if (terrain[i] === TERRAIN.GRASS || terrain[i] === TERRAIN.MEADOW) {
          objectType[i] = treePalette[Math.floor(rng() * treePalette.length)];
          objectStage[i] = 3;
        }
      }
    }
  }

  // Guaranteed jagged granite boulder cluster west of Player HQ for Quarry
  const graniteSpots = [
    [19, 32, 6],
    [18, 32, 6],
    [19, 33, 5],
    [20, 32, 5],
  ];
  for (const [gx, gy, st] of graniteSpots) {
    // Clear trees within 2.2 tiles of each granite boulder
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (gridDist(gx, gy, nx, ny) <= 2.2 && isTree(objectType[idx(nx, ny)])) {
          objectType[idx(nx, ny)] = OBJECT_TYPE.NONE;
          objectStage[idx(nx, ny)] = 0;
        }
      }
    }
    const gi = idx(gx, gy);
    objectType[gi] = OBJECT_TYPE.GRANITE;
    objectStage[gi] = st;
  }

  // Scenic background groves & natural ground decor outside the buildable heartland
  for (let y = 9; y < height - 9; y++) {
    for (let x = 9; x < width - 9; x++) {
      const i = idx(x, y);
      if (objectType[i] !== OBJECT_TYPE.NONE) continue;
      if (terrain[i] === TERRAIN.WATER) {
        if (rng() < 0.04) {
          objectType[i] = OBJECT_TYPE.LILYPADS;
          objectStage[i] = 1;
        }
        continue;
      }
      if (isWaterTerrain(terrain[i]) || terrain[i] === TERRAIN.SAND) continue;
      if (isReservedClear(x, y)) continue;
      // Keep southern coastal strip clear for Fishery & village buildings
      if (x >= 16 && x <= 32 && y >= 34 && y <= 40) continue;
      // Keep granite clearing clear of stray trees
      let nearGranite = false;
      for (const [gx, gy] of graniteSpots) {
        if (gridDist(x, y, gx, gy) <= 2.4) { nearGranite = true; break; }
      }
      if (nearGranite) continue;

      const outsideHeart = gridDist(x, y, playerStart.x, playerStart.y) > 8.5 && !(x >= 24 && x <= 44 && y >= 29 && y <= 38);
      const forestVal = fbm(x * 0.14, y * 0.14, seed + 707, 3);
      const r = rng();
      if (outsideHeart && forestVal > 0.50 && r < 0.72) {
        objectType[i] = treePalette[Math.floor(rng() * treePalette.length)];
        objectStage[i] = 3;
      } else if (r < 0.045) {
        objectType[i] = OBJECT_TYPE.FLOWERS;
        objectStage[i] = 1;
      } else if (r < 0.07) {
        objectType[i] = OBJECT_TYPE.MUSHROOMS;
        objectStage[i] = 1;
      } else if (r < 0.092 && outsideHeart) {
        objectType[i] = OBJECT_TYPE.BUSH;
        objectStage[i] = 1;
      }
    }
  }

  return {
    width,
    height,
    seed,
    scenarioId,
    climate,
    playerStart,
    aiStart,
    elevation,
    terrain,
    objectType,
    objectStage,
    mineralType,
    mineralAmount,
    fishAmount,
    signMineral,
    signSize,
    owner,
    explored,
    siteCache,
    idx,
    inBounds(x, y) {
      return x >= 0 && y >= 0 && x < width && y < height;
    },
  };
}

// Check whether a vertex can be walked on / have a road or flag
export function isPassableLand(map, x, y) {
  if (!map.inBounds(x, y)) return false;
  const t = map.terrain[map.idx(x, y)];
  return !isWaterTerrain(t) && t !== TERRAIN.SNOW && t !== TERRAIN.SWAMP;
}

// Returns true if (x, y) lies directly ON or UNDER an existing building's isometric footprint
// (preventing roads from visually tunneling behind/under walls and roofs!).
export function isTileUnderBuilding(state, x, y) {
  const { map } = state;
  if (!map.inBounds(x, y)) return false;
  const idx = map.idx(x, y);
  if (state.buildingAt.has(idx)) return true;

  // 1. Immediate ring around any building:
  //    - Small/mine buildings only reserve their own footprint tile (doesRoadEdgeCutBuilding
  //      prevents segments from crossing their roofs/walls), keeping narrow corridors open.
  //    - Medium/Large buildings reserve behind their roof (y < bld.y), leaving W/E gaps open.
  //    - Headquarters reserves NW/NE/W/E (y <= bld.y). Keep SE (door flag) and SW open.
  const nbs = getNeighbors(x, y, map.width, map.height);
  for (const nb of nbs) {
    const bldId = state.buildingAt.get(map.idx(nb.x, nb.y));
    if (!bldId) continue;
    const bld = state.buildings.get(bldId);
    if (!bld) continue;
    const se = getSENeighbor(bld.x, bld.y);
    if (x === se.x && y === se.y) continue;
    const sz = BUILDING_DEFS[bld.type]?.size;
    if (sz === SITE_TYPE.SMALL || sz === SITE_TYPE.MINE) {
      continue;
    } else if (bld.type === 'headquarters') {
      if (y <= bld.y) return true;
    } else {
      if (y < bld.y) return true;
    }
  }

  // 2. Tall Headquarters & Large keeps shield only the high roof/tower tile directly behind them (O(1) lookup)
  if (y + 2 < map.height) {
    const bId = state.buildingAt.get(map.idx(x, y + 2));
    if (bId) {
      const bld = state.buildings.get(bId);
      if (bld && (bld.type === 'headquarters' || BUILDING_DEFS[bld.type]?.size === SITE_TYPE.LARGE)) {
        return true;
      }
    }
  }

  // 3. Reject any tile physically inside a nearby building's 3D XZ footprint (exact AABB for HQ castle walls!)
  const p = gridToXZLocal(x, y);
  for (const bld of state.buildings.values()) {
    if (Math.abs(bld.x - x) > 4 || Math.abs(bld.y - y) > 4) continue;
    const se = getSENeighbor(bld.x, bld.y);
    if (x === se.x && y === se.y) continue;
    if (bld.type === 'headquarters') {
      const bb = getHQAABB(bld);
      if (p.x >= bb.minX && p.x <= bb.maxX && p.z >= bb.minZ && p.z <= bb.maxZ) return true;
      continue;
    }
    const { cx, cz, r } = getBuildingFootprintXZ(bld);
    const rr = r - 0.12;
    const dx = p.x - cx;
    const dz = p.z - cz;
    if (dx * dx + dz * dz < rr * rr) return true;
  }

  return false;
}

// Strict 3D world-space AABB for headquarters.glb castle walls & turrets relative to gridToXZLocal(bld.x, bld.y)
const HQ_AABB_REL = { minX: -3.75, maxX: 2.85, minZ: -3.55, maxZ: 2.15 };

function getHQAABB(bld) {
  const base = gridToXZLocal(bld.x, bld.y);
  return {
    minX: base.x + HQ_AABB_REL.minX,
    maxX: base.x + HQ_AABB_REL.maxX,
    minZ: base.z + HQ_AABB_REL.minZ,
    maxZ: base.z + HQ_AABB_REL.maxZ,
  };
}

function pointInAABB(px, pz, bb) {
  return px >= bb.minX && px <= bb.maxX && pz >= bb.minZ && pz <= bb.maxZ;
}

// Liang-Barsky segment-vs-AABB intersection test
function segIntersectsAABB(ax, az, bx, bz, bb) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  const checks = [
    [-dx, ax - bb.minX],
    [ dx, bb.maxX - ax],
    [-dz, az - bb.minZ],
    [ dz, bb.maxZ - az],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-8) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

// 3D world XZ building center offsets matching BUILDING_MODEL_SPECS in models3d.js
const BLD_OFFSET_XZ = {
  headquarters: { back: 0.95, side: -0.35, r: 3.10 },
  fortress:     { back: 0.45, side: 0.0,   r: 1.72 },
  farm:         { back: 0.40, side: 0.0,   r: 1.65 },
  storehouse:   { back: 0.35, side: 0.0,   r: 1.48 },
  pigfarm:      { back: 0.35, side: 0.0,   r: 1.55 },
  donkeyfarm:   { back: 0.35, side: 0.0,   r: 1.55 },
};

function gridToXZLocal(gx, gy) {
  return { x: (gx + (gy & 1) * 0.5) * 2.15, z: gy * 1.86 };
}

function getBuildingFootprintXZ(bld) {
  const base = gridToXZLocal(bld.x, bld.y);
  const preset = BLD_OFFSET_XZ[bld.type];
  const def = BUILDING_DEFS[bld.type];
  const back = preset?.back || 0;
  const side = preset?.side || 0;
  const r = preset?.r ?? (
    def?.size === SITE_TYPE.LARGE ? 1.65
      : def?.size === SITE_TYPE.MEDIUM ? 1.36
        : 1.10
  );
  return {
    cx: base.x + (-0.5 * back + 0.866 * side),
    cz: base.z + (-0.866 * back - 0.5 * side),
    r,
  };
}

function segToPointDistSq(ax, az, bx, bz, px, pz) {
  const abx = bx - ax, abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq)) : 0;
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

// Reject any road segment that passes inside a 3D building's physical footprint
// (strictly enforcing HQ's full 3D castle AABB while allowing clean outward exits from its SE flag!).
export function doesRoadEdgeCutBuilding(state, ax, ay, bx, by) {
  const pa = gridToXZLocal(ax, ay);
  const pb = gridToXZLocal(bx, by);

  for (const bld of state.buildings.values()) {
    if (Math.abs(bld.x - ax) > 5 || Math.abs(bld.y - ay) > 5) continue;
    const { cx, cz, r } = getBuildingFootprintXZ(bld);
    const se = getSENeighbor(bld.x, bld.y);
    const touchesOwnFlag = (ax === se.x && ay === se.y) || (bx === se.x && by === se.y);

    if (bld.type === 'headquarters') {
      const bb = getHQAABB(bld);
      if (touchesOwnFlag) {
        const ox = ax === se.x && ay === se.y ? bx : ax;
        const oy = ax === se.x && ay === se.y ? by : ay;
        const seXZ = gridToXZLocal(se.x, se.y);
        const oXZ = gridToXZLocal(ox, oy);
        if (pointInAABB(oXZ.x, oXZ.z, bb)) return true;
        const fx = seXZ.x - cx, fz = seXZ.z - cz;
        const ex = oXZ.x - seXZ.x, ez = oXZ.z - seXZ.z;
        // Require road leaving HQ's entrance flag to exit strictly outward/forward (never across HQ walls!)
        if (ex * fx + ez * fz <= 0.05 || oXZ.z < seXZ.z - 0.1 || oXZ.x < seXZ.x - 1.2) return true;
        continue;
      }
      if (pointInAABB(pa.x, pa.z, bb) || pointInAABB(pb.x, pb.z, bb) || segIntersectsAABB(pa.x, pa.z, pb.x, pb.z, bb)) {
        return true;
      }
      continue;
    }

    if (touchesOwnFlag) {
      const ox = ax === se.x && ay === se.y ? bx : ax;
      const oy = ax === se.x && ay === se.y ? by : ay;
      const seXZ = gridToXZLocal(se.x, se.y);
      const oXZ = gridToXZLocal(ox, oy);
      const fx = seXZ.x - cx, fz = seXZ.z - cz;
      const ex = oXZ.x - seXZ.x, ez = oXZ.z - seXZ.z;
      // Only allow edges leaving SE flag outward away from the building center
      if (ex * fx + ez * fz > -0.15 && !(ox === bld.x && oy === bld.y)) continue;
    }

    if (segToPointDistSq(pa.x, pa.z, pb.x, pb.z, cx, cz) < r * r) {
      return true;
    }
  }
  return false;
}

// Compute Flagstead build site quality at (x, y) given current world state
export function evaluateSite(state, x, y, faction) {
  const { map } = state;
  if (x <= 1 || y <= 1 || x >= map.width - 2 || y >= map.height - 2) return SITE_TYPE.NONE;
  const i = map.idx(x, y);
  if (map.owner[i] !== faction) return SITE_TYPE.NONE;
  if (!isPassableLand(map, x, y)) return SITE_TYPE.NONE;

  if (state.buildingAt.has(i) || state.flagAt.has(i)) return SITE_TYPE.NONE;

  const obj = map.objectType[i];
  // Trees, Granite boulders, and Tilled Farm Wheat Fields block ALL construction & flags!
  if (isTree(obj) || obj === OBJECT_TYPE.GRANITE || obj === OBJECT_TYPE.WHEAT) return SITE_TYPE.NONE;

  const nbs = getNeighbors(x, y, map.width, map.height);
  const hasAdjacentFlag = nbs.some((nb) => state.flagAt.has(map.idx(nb.x, nb.y)));
  const hasAdjacentBuilding = nbs.some((nb) => state.buildingAt.has(map.idx(nb.x, nb.y)));
  const underBuilding = isTileUnderBuilding(state, x, y);

  // Keep build-site icons from poking out behind the Headquarters castle towers (O(1) lookup)
  for (let ody = 0; ody <= 2; ody++) {
    const hy = y + ody;
    if (hy >= map.height) continue;
    const minDx = ody === 1 ? -2 : -1;
    for (let odx = minDx; odx <= 1; odx++) {
      const hx = x + odx;
      if (hx < 0 || hx >= map.width) continue;
      const bId = state.buildingAt.get(map.idx(hx, hy));
      if (bId && state.buildings.get(bId)?.type === 'headquarters') return SITE_TYPE.NONE;
    }
  }

  const canPlaceFlag = !hasAdjacentFlag && !underBuilding;

  // Never allow placing a building whose NW/NE/W/E footprint sits directly on top of an existing road!
  const roadUnderNewBuilding = nbs.some((nb) => {
    const ni = map.idx(nb.x, nb.y);
    if ((state.roadVertexCount.get(ni) || 0) <= 0) return false;
    return nb.y <= y;
  });

  if (state.roadVertexCount.get(i) > 0 || hasAdjacentBuilding || roadUnderNewBuilding) {
    return canPlaceFlag ? SITE_TYPE.FLAG : SITE_TYPE.NONE;
  }

  // Also reject placing a building if any existing road segment cuts through its small 3D footprint center
  const cXZ = gridToXZLocal(x, y);
  for (const road of state.roads.values()) {
    if (!road.path) continue;
    for (let k = 0; k < road.path.length - 1; k++) {
      const rp0 = road.path[k], rp1 = road.path[k + 1];
      if (Math.abs(rp0.x - x) > 2 || Math.abs(rp0.y - y) > 2) continue;
      const aXZ = gridToXZLocal(rp0.x, rp0.y);
      const bXZ = gridToXZLocal(rp1.x, rp1.y);
      if (segToPointDistSq(aXZ.x, aXZ.z, bXZ.x, bXZ.z, cXZ.x, cXZ.z) < 0.92 * 0.92) {
        return canPlaceFlag ? SITE_TYPE.FLAG : SITE_TYPE.NONE;
      }
    }
  }

  // Check SE neighbor for building's automatic entrance flag
  const se = getSENeighbor(x, y);
  const seIdx = map.idx(se.x, se.y);
  let seCanHoldFlag = false;
  if (map.inBounds(se.x, se.y) && map.owner[seIdx] === faction && isPassableLand(map, se.x, se.y)) {
    const seObj = map.objectType[seIdx];
    const seClear = !isTree(seObj) && seObj !== OBJECT_TYPE.GRANITE && seObj !== OBJECT_TYPE.WHEAT && !state.buildingAt.has(seIdx);
    if (seClear) {
      if (state.flagAt.has(seIdx)) {
        const existingFlag = state.flags.get(state.flagAt.get(seIdx));
        seCanHoldFlag = existingFlag && !existingFlag.buildingId;
      } else {
        const seNbs = getNeighbors(se.x, se.y, map.width, map.height);
        const seAdjFlag = seNbs.some((nb) => state.flagAt.has(map.idx(nb.x, nb.y)));
        seCanHoldFlag = !seAdjFlag;
      }
    }
  }

  // Road clearance in front of the door: the entrance flag needs at least one free
  // neighbouring tile (other than the building itself) where a road can leave.
  if (seCanHoldFlag) {
    const existing = state.flagAt.get(seIdx);
    const alreadyConnected = existing && state.flags.get(existing)?.roads.size > 0;
    if (!alreadyConnected) {
      const exitFree = getNeighbors(se.x, se.y, map.width, map.height).some((nb) => {
        if (nb.x === x && nb.y === y) return false;
        const ni = map.idx(nb.x, nb.y);
        if (map.owner[ni] !== faction || !isPassableLand(map, nb.x, nb.y)) return false;
        const o = map.objectType[ni];
        if (isTree(o) || o === OBJECT_TYPE.GRANITE || o === OBJECT_TYPE.WHEAT) return false;
        return !state.buildingAt.has(ni) && !isTileUnderBuilding(state, nb.x, nb.y) && !doesRoadEdgeCutBuilding(state, se.x, se.y, nb.x, nb.y);
      });
      if (!exitFree) seCanHoldFlag = false;
    }
  }

  if (!seCanHoldFlag) {
    return canPlaceFlag ? SITE_TYPE.FLAG : SITE_TYPE.NONE;
  }

  const t = map.terrain[i];
  const elev = map.elevation[i];

  if (t === TERRAIN.MOUNTAIN) {
    return SITE_TYPE.MINE;
  }

  // Desert allows flags & roads (and Small outposts on flat dunes!)
  if (t === TERRAIN.DESERT) {
    let maxDiff = 0;
    for (const nb of nbs) {
      const diff = Math.abs(map.elevation[map.idx(nb.x, nb.y)] - elev);
      if (diff > maxDiff) maxDiff = diff;
    }
    return maxDiff <= 2.0 ? SITE_TYPE.SMALL : canPlaceFlag ? SITE_TYPE.FLAG : SITE_TYPE.NONE;
  }

  // Grassland, Meadow, Dryland, Highland, and Sand -> Small, Medium, or Large!
  if (
    t === TERRAIN.GRASS ||
    t === TERRAIN.MEADOW ||
    t === TERRAIN.DRYLAND ||
    t === TERRAIN.HIGHLAND ||
    t === TERRAIN.SAND
  ) {
    let maxDiff = 0;
    let blockedForMedium = false;
    let blockedForLarge = false;
    for (const nb of nbs) {
      const ni = map.idx(nb.x, nb.y);
      const nt = map.terrain[ni];
      const diff = Math.abs(map.elevation[ni] - elev);
      if (diff > maxDiff) maxDiff = diff;
      if (isWaterTerrain(nt) || nt === TERRAIN.MOUNTAIN || nt === TERRAIN.SNOW || nt === TERRAIN.SWAMP) {
        blockedForLarge = true;
      }
      if (isWaterTerrain(nt) || nt === TERRAIN.SWAMP) {
        blockedForMedium = true;
      }
      const nObj = map.objectType[ni];
      if (isTree(nObj) || nObj === OBJECT_TYPE.GRANITE || nObj === OBJECT_TYPE.WHEAT) {
        blockedForLarge = true;
      }
      if (state.buildingAt.has(ni)) {
        blockedForMedium = true;
        blockedForLarge = true;
      }
      if (ni !== seIdx && state.flagAt.has(ni)) {
        blockedForLarge = true;
        blockedForMedium = true;
      }
      if (nb.y === y && nb.x > x && (state.roadVertexCount.get(ni) || 0) > 0) {
        blockedForLarge = true;
      }
    }

    if (!blockedForLarge && maxDiff <= 1.25 && t !== TERRAIN.SAND) {
      return SITE_TYPE.LARGE;
    }
    if (!blockedForMedium && maxDiff <= 2.25) {
      return SITE_TYPE.MEDIUM;
    }
    if (maxDiff <= 3.5) {
      return SITE_TYPE.SMALL;
    }
  }

  return canPlaceFlag ? SITE_TYPE.FLAG : SITE_TYPE.NONE;
}

export function recomputeSiteCache(state, faction = 0) {
  const { map } = state;
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const i = map.idx(x, y);
      if (map.owner[i] === faction) {
        map.siteCache[i] = evaluateSite(state, x, y, faction);
      } else {
        map.siteCache[i] = SITE_TYPE.NONE;
      }
    }
  }
}
