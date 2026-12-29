// Outdoor gathering completion, geologist prospecting, and scout exploration.

import { FACTION, GOODS, MINERAL, OBJECT_TYPE, TERRAIN, getMineRichnessLevel, getNeighbors, gridDist } from '../constants.js';
import { isPassableLand, isScenicDecor, isTree, isWaterTerrain } from '../mapGen.js';
import { findGridPath } from '../pathfinding.js';
import { sendSettlerHome, setSettlerPath } from './shared.js';
import { addEffect, emitSound } from './state.js';

export function finishOutdoorWork(state, worker) {
  const { map } = state;
  const bld = state.buildings.get(worker.homeBuildingId);
  if (!bld) {
    sendSettlerHome(state, worker);
    return;
  }
  const i = map.idx(worker.targetX, worker.targetY);

  if (worker.workSub === 'chop') {
    if (isTree(map.objectType[i])) {
      map.objectType[i] = OBJECT_TYPE.NONE;
      map.objectStage[i] = 0;
      worker.carrying = { type: GOODS.WOOD };
      emitSound(state, 'tree_fall', worker.targetX, worker.targetY, true);
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#9c6633', duration: 0.6 });
      state.sitesDirty = true;
    }
  } else if (worker.workSub === 'plant') {
    if ((map.objectType[i] === OBJECT_TYPE.NONE || isScenicDecor(map.objectType[i])) && !state.buildingAt.has(i) && !state.flagAt.has(i)) {
      const t = map.terrain[i];
      const r = Math.random();
      map.objectType[i] =
        t === TERRAIN.HIGHLAND
          ? (r < 0.45 ? OBJECT_TYPE.TREE_AUTUMN : OBJECT_TYPE.TREE_PINE)
          : r < 0.35
            ? OBJECT_TYPE.TREE_PINE
            : r < 0.72
              ? OBJECT_TYPE.TREE_OAK
              : OBJECT_TYPE.TREE_BIRCH;
      map.objectStage[i] = 1; // Sapling
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#5ec953', duration: 0.6 });
      state.sitesDirty = true;
    }
  } else if (worker.workSub === 'quarry') {
    if (map.objectType[i] === OBJECT_TYPE.GRANITE && map.objectStage[i] > 0) {
      map.objectStage[i]--;
      if (map.objectStage[i] <= 0) {
        map.objectType[i] = OBJECT_TYPE.NONE;
        state.sitesDirty = true;
      }
      worker.carrying = { type: GOODS.STONE };
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#c0c7cc', duration: 0.6 });
    }
  } else if (worker.workSub === 'till') {
    const curObj = map.objectType[i];
    if (
      (curObj === OBJECT_TYPE.NONE || isScenicDecor(curObj)) &&
      !state.buildingAt.has(i) &&
      !state.flagAt.has(i)
    ) {
      // Farmer prepared fresh plowed soil furrows with their pick (ready to be watered & sown!)
      map.objectType[i] = OBJECT_TYPE.WHEAT;
      map.objectStage[i] = 0;
      state.sitesDirty = true;
    }
  } else if (worker.workSub === 'water_sow' || worker.workSub === 'sow') {
    const curObj = map.objectType[i];
    if (
      (curObj === OBJECT_TYPE.NONE || isScenicDecor(curObj) || (curObj === OBJECT_TYPE.WHEAT && map.objectStage[i] === 0)) &&
      !state.buildingAt.has(i) &&
      !state.flagAt.has(i)
    ) {
      map.objectType[i] = OBJECT_TYPE.WHEAT;
      map.objectStage[i] = 1; // Watered & sown -> grows 1 -> 2 -> 3!
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#78d0ff', duration: 0.55 });
      state.sitesDirty = true;
    }
  } else if (worker.workSub === 'harvest') {
    if (map.objectType[i] === OBJECT_TYPE.WHEAT) {
      // Keep established farmland as fallow plowed furrows (stage 0) so nothing can be built on it!
      map.objectStage[i] = 0;
      worker.carrying = { type: GOODS.GRAIN };
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#f2ca4b', duration: 0.6 });
      state.sitesDirty = true;
    }
  } else if (worker.workSub === 'fish') {
    let caught = false;
    if (map.fishAmount && worker.fishWaterIdx >= 0 && map.fishAmount[worker.fishWaterIdx] > 0) {
      map.fishAmount[worker.fishWaterIdx]--;
      caught = true;
    } else if (map.fishAmount) {
      const nbs = getNeighbors(worker.targetX, worker.targetY, map.width, map.height);
      for (const nb of nbs) {
        const ni = map.idx(nb.x, nb.y);
        if (isWaterTerrain(map.terrain[ni]) && map.fishAmount[ni] > 0) {
          map.fishAmount[ni]--;
          caught = true;
          break;
        }
      }
    }
    if (caught) {
      worker.carrying = { type: GOODS.FISH };
      addEffect(state, 'spark', worker.targetX, worker.targetY, { color: '#78c9ff', duration: 0.6 });
    }
  } else if (worker.workSub === 'hunt') {
    worker.carrying = { type: GOODS.MEAT };
  } else if (worker.workSub === 'saw') {
    worker.carrying = { type: GOODS.PLANK };
  } else if (worker.workSub === 'draw_water') {
    worker.carrying = { type: GOODS.WATER };
  }

  const flag = state.flags.get(bld.flagId);
  const rx = flag ? flag.x : bld.x;
  const ry = flag ? flag.y : bld.y;
  const backPath = worker.workSub === 'saw' || worker.workSub === 'draw_water'
    ? [{ x: rx, y: ry }]
    : findGridPath(state, worker.targetX, worker.targetY, rx, ry, {
      maxNodes: worker.workSub === 'fish' ? 1100 : 250,
      allowEnemy: false,
      faction: bld.faction,
    });
  setSettlerPath(worker, backPath || [{ x: rx, y: ry }]);
  worker.state = 'outdoor_returning';
}

export function moveGeologistToNextSpot(state, geo) {
  if (geo.prospectsLeft <= 0) {
    sendSettlerHome(state, geo);
    return;
  }
  const { map } = state;
  const flag = state.flags.get(geo.targetFlagId);
  const cx = flag ? flag.x : Math.round(geo.x);
  const cy = flag ? flag.y : Math.round(geo.y);

  // Pick a nearby un-prospected mountain tile (or land tile)
  const candidates = [];
  for (let dy = -5; dy <= 5; dy++) {
    for (let dx = -5; dx <= 5; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      if (gridDist(cx, cy, x, y) > 5.2) continue;
      const i = map.idx(x, y);
      if (map.owner[i] !== geo.faction) continue;
      if (state.buildingAt.has(i) || state.flagAt.has(i)) continue;
      if (map.signMineral[i] !== 0) continue;
      if (map.terrain[i] === TERRAIN.MOUNTAIN) {
        candidates.push({ x, y, prio: 1 });
      } else if (isPassableLand(map, x, y) && map.objectType[i] === OBJECT_TYPE.NONE) {
        candidates.push({ x, y, prio: 2 });
      }
    }
  }

  candidates.sort((a, b) => a.prio - b.prio || Math.random() - 0.5);
  const pick = candidates[0];
  if (!pick) {
    sendSettlerHome(state, geo);
    return;
  }

  const path = findGridPath(state, Math.round(geo.x), Math.round(geo.y), pick.x, pick.y, {
    maxNodes: 220,
    allowEnemy: false,
    faction: geo.faction,
  });
  if (!path) {
    sendSettlerHome(state, geo);
    return;
  }
  geo.targetX = pick.x;
  geo.targetY = pick.y;
  setSettlerPath(geo, path);
  geo.state = 'geologist_moving';
}

export function finishProspectStep(state, geo) {
  const { map } = state;
  const i = map.idx(geo.targetX, geo.targetY);
  const mType = map.mineralType[i];
  const mAmt = map.mineralAmount[i];

  if (mType !== MINERAL.NONE && mAmt > 0) {
    const tier = mType === MINERAL.WATER ? 2 : getMineRichnessLevel(mAmt);
    map.signMineral[i] = mType;
    map.signSize[i] = tier;
    const tierStars = mType === MINERAL.WATER ? '' : tier === 3 ? ' ★★★' : tier === 2 ? ' ★★' : ' ★';
    geo.emote = '!';
    geo.emoteTimer = 2.0;
    addEffect(state, 'promote', geo.targetX, geo.targetY, {
      text:
        (mType === MINERAL.GOLD
          ? 'Gold'
          : mType === MINERAL.IRON
            ? 'Iron'
            : mType === MINERAL.COAL
              ? 'Coal'
              : mType === MINERAL.GRANITE
                ? 'Granite'
                : 'Water') + tierStars,
      color: mType === MINERAL.GOLD ? '#ffd94a' : mType === MINERAL.IRON ? '#e08b5c' : '#d4d9e0',
    });
    if (geo.faction === FACTION.PLAYER && mType !== MINERAL.WATER) {
      emitSound(state, 'geologist_found', geo.targetX, geo.targetY);
      emitSound(state, 'voice_eureka', geo.targetX, geo.targetY, true);
    }
  } else {
    map.signMineral[i] = 99; // Prospected empty marker
    map.signSize[i] = 1;
  }

  geo.prospectsLeft--;
  moveGeologistToNextSpot(state, geo);
}

export function continueScouting(state, scout) {
  if (scout.scoutStepsLeft <= 0) {
    sendSettlerHome(state, scout);
    return;
  }
  const { map } = state;
  // Pick an unexplored or distant passable tile to reveal fog of war!
  let best = null;
  let bestScore = -Infinity;
  for (let tries = 0; tries < 25; tries++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 4 + Math.random() * 6;
    const tx = Math.round(scout.x + Math.cos(angle) * dist);
    const ty = Math.round(scout.y + Math.sin(angle) * dist);
    if (!map.inBounds(tx, ty) || !isPassableLand(map, tx, ty)) continue;
    const i = map.idx(tx, ty);
    const score = (map.explored[i] === 0 ? 20 : map.explored[i] === 1 ? 8 : 0) + Math.random() * 5;
    if (score > bestScore) {
      bestScore = score;
      best = { x: tx, y: ty };
    }
  }
  if (!best) {
    sendSettlerHome(state, scout);
    return;
  }
  const path = findGridPath(state, Math.round(scout.x), Math.round(scout.y), best.x, best.y, {
    maxNodes: 260,
    allowEnemy: true,
    faction: scout.faction,
  });
  if (!path) {
    sendSettlerHome(state, scout);
    return;
  }
  scout.scoutStepsLeft--;
  setSettlerPath(scout, path);
  scout.state = 'scouting_moving';
}
