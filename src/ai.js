import {
  BUILDING_DEFS,
  FACTION,
  MINERAL,
  OBJECT_TYPE,
  SITE_TYPE,
  TERRAIN,
  getNeighbors,
  getSENeighbor,
  gridDist,
} from './constants.js';
import { evaluateSite, hasMatchingMineSign, isPassableLand, isTileUnderBuilding, isTree } from './mapGen.js';
import { findFlagPath, findRoadPath } from './pathfinding.js';
import {
  buildRoad,
  callGeologist,
  demolishBuilding,
  findHQ,
  getAvailableAttackers,
  launchAttack,
  placeBuilding,
  placeFlag,
} from './simulation.js';

export function createAIController() {
  return {
    thinkTimer: 2.0,
    attackTimer: 55.0,
    buildStep: 0,
  };
}

export function stepAI(state, ai, dt) {
  if (!state.scenario.hasAI || state.paused || state.winner !== null) return;
  const scaledDt = Math.min(dt, 0.1) * state.speed;
  ai.thinkTimer -= scaledDt;
  ai.attackTimer -= scaledDt;

  if (ai.thinkTimer <= 0) {
    ai.thinkTimer = 4.5;
    runAIBuildOrder(state, ai);
  }

  if (ai.attackTimer <= 0) {
    ai.attackTimer = 38.0;
    tryAIAttack(state);
  }
}

function countBuildings(state, faction, type) {
  let n = 0;
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.type === type) n++;
  }
  return n;
}

function countConstructing(state, faction) {
  let n = 0;
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.state === 'constructing') n++;
  }
  return n;
}

function runAIBuildOrder(state, ai) {
  const faction = FACTION.AI;
  const hq = findHQ(state, faction);
  if (!hq) return;

  ensureAllBuildingsConnected(state, faction, hq);

  // Limit simultaneous construction sites so AI doesn't stall on planks/stone
  if (countConstructing(state, faction) >= 2) {
    return;
  }

  // Ordered Flagstead expansion build plan
  const plan = [
    { type: 'woodcutter', target: 2, near: 'tree' },
    { type: 'sawmill', target: 1, near: 'hq' },
    { type: 'quarry', target: 1, near: 'granite' },
    { type: 'barracks', target: 1, near: 'frontier' },
    { type: 'forester', target: 1, near: 'tree' },
    { type: 'fishery', target: 1, near: 'water' },
    { type: 'farm', target: 1, near: 'hq' },
    { type: 'well', target: 1, near: 'hq' },
    { type: 'guardhouse', target: 1, near: 'frontier' },
    { type: 'mill', target: 1, near: 'hq' },
    { type: 'bakery', target: 1, near: 'hq' },
    { type: 'coal_mine', target: 1, near: 'coal' },
    { type: 'iron_mine', target: 1, near: 'iron' },
    { type: 'smelter', target: 1, near: 'hq' },
    { type: 'armory', target: 1, near: 'hq' },
    { type: 'brewery', target: 1, near: 'hq' },
    { type: 'gold_mine', target: 1, near: 'gold' },
    { type: 'mint', target: 1, near: 'hq' },
    { type: 'watchtower', target: 2, near: 'frontier' },
    { type: 'barracks', target: 3, near: 'frontier' },
    { type: 'forester', target: 2, near: 'tree' },
    { type: 'barbecue', target: 1, near: 'hq' },
    { type: 'house', target: 1, near: 'hq' },
    { type: 'guardhouse', target: 3, near: 'frontier' },
    { type: 'watchtower', target: 3, near: 'frontier' },
    { type: 'fortress', target: 1, near: 'frontier' },
  ];

  const playerHQ = findHQ(state, FACTION.PLAYER);

  for (const item of plan) {
    if (countBuildings(state, faction, item.type) < item.target) {
      const spots = findBestBuildSpots(state, faction, item.type, item.near, hq, playerHQ);
      if (spots.length === 0 && BUILDING_DEFS[item.type]?.size === SITE_TYPE.MINE) {
        // Dispatch a geologist to prospect nearby mountain tiles before trying to build a mine!
        if ((state.time - (ai?.lastGeoAt ?? -99)) >= 14) {
          const netFlags = collectConnectedNetworkFlags(state, faction, hq);
          let bestFlag = null;
          let bestDist = Infinity;
          for (const f of netFlags) {
            for (const nb of getNeighbors(f.x, f.y, state.map.width, state.map.height)) {
              const ni = state.map.idx(nb.x, nb.y);
              if (state.map.terrain[ni] === TERRAIN.MOUNTAIN && state.map.objectType[ni] !== OBJECT_TYPE.SIGN) {
                const d = gridDist(f.x, f.y, hq.x, hq.y);
                if (d < bestDist) { bestDist = d; bestFlag = f; }
              }
            }
          }
          if (bestFlag) {
            callGeologist(state, bestFlag.id, faction);
            if (ai) ai.lastGeoAt = state.time;
          }
        }
        continue;
      }
      for (const spot of spots) {
        const res = placeBuilding(state, item.type, spot.x, spot.y, faction);
        if (!res.ok) continue;
        const okConn =
          res.autoConnected && findFlagPath(state, res.building.flagId, hq.flagId, faction)
            ? true
            : connectFlagToNetwork(state, res.building.flagId, faction, hq);
        if (okConn) {
          return;
        }
        // Never leave a brand-new disconnected construction site behind!
        demolishBuilding(state, res.building.id, faction, true);
      }
    }
  }
}

function collectConnectedNetworkFlags(state, faction, hq) {
  const result = [];
  for (const f of state.flags.values()) {
    if (f.faction !== faction) continue;
    if (f.id === hq.flagId || findFlagPath(state, f.id, hq.flagId, faction)) {
      result.push(f);
    }
  }
  return result;
}

function canFootprintConnect(state, x, y, type, faction, netFlags) {
  const { map } = state;
  const se = getSENeighbor(x, y);
  if (!map.inBounds(se.x, se.y)) return false;

  // Quick pre-filter: entrance flag must have at least one walkable non-obstacle neighbor besides (x, y)
  const seIdx = map.idx(se.x, se.y);
  const seNbs = getNeighbors(se.x, se.y, map.width, map.height);
  let openExits = 0;
  for (const nb of seNbs) {
    if (nb.x === x && nb.y === y) continue;
    const ni = map.idx(nb.x, nb.y);
    if (map.owner[ni] !== faction || !isPassableLand(map, nb.x, nb.y)) continue;
    if (state.buildingAt.has(ni)) continue;
    const obj = map.objectType[ni];
    if (isTree(obj) || obj === OBJECT_TYPE.GRANITE || obj === OBJECT_TYPE.WHEAT) continue;
    openExits++;
  }
  if (openExits === 0) return false;

  // If SE lies directly on a road or next to an already-connected flag, check footprint impact cleanly
  const idx = map.idx(x, y);
  state.buildingAt.set(idx, -999);
  state.buildings.set(-999, { id: -999, type, x, y, faction });
  try {
    if (state.flagAt.has(seIdx)) {
      const fId = state.flagAt.get(seIdx);
      if (netFlags.some((nf) => nf.id === fId)) return true;
    }
    if ((state.roadVertexCount.get(seIdx) || 0) > 0) {
      for (const r of state.roads.values()) {
        if (r.faction !== faction) continue;
        if (r.path.some((p, k) => k > 0 && k < r.path.length - 1 && p.x === se.x && p.y === se.y)) {
          if (netFlags.some((nf) => nf.id === r.flagA || nf.id === r.flagB)) return true;
        }
      }
    }
    const nearest = netFlags
      .map((f) => ({ f, dist: gridDist(se.x, se.y, f.x, f.y) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 3);
    for (const cand of nearest) {
      const p = findRoadPath(state, se.x, se.y, cand.f.x, cand.f.y, faction, 56);
      if (p && p.length >= 2) return true;
    }
    return false;
  } finally {
    state.buildingAt.delete(idx);
    state.buildings.delete(-999);
  }
}

function findBestBuildSpots(state, faction, type, nearKind, hq, playerHQ) {
  const { map } = state;
  const def = BUILDING_DEFS[type];
  const scored = [];
  const netFlags = collectConnectedNetworkFlags(state, faction, hq);

  for (let y = 3; y < map.height - 3; y++) {
    for (let x = 3; x < map.width - 3; x++) {
      const i = map.idx(x, y);
      if (map.owner[i] !== faction) continue;

      const site = evaluateSite(state, x, y, faction);
      const fits =
        (def.size === SITE_TYPE.MINE && site === SITE_TYPE.MINE && hasMatchingMineSign(map, i, type)) ||
        (def.size === SITE_TYPE.SMALL && (site === SITE_TYPE.SMALL || site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE)) ||
        (def.size === SITE_TYPE.MEDIUM && (site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE)) ||
        (def.size === SITE_TYPE.LARGE && site === SITE_TYPE.LARGE);

      if (!fits) continue;

      let score = -gridDist(x, y, hq.x, hq.y) * 0.4;

      if (nearKind === 'tree') {
        const tCount = countNearby(map, x, y, 5, (ni) => isTree(map.objectType[ni]));
        if (tCount === 0) continue;
        score += tCount * 3;
      } else if (nearKind === 'granite') {
        const gCount = countNearby(map, x, y, 5, (ni) => map.objectType[ni] === OBJECT_TYPE.GRANITE);
        if (gCount === 0) continue;
        score += gCount * 5;
      } else if (nearKind === 'water') {
        const wCount = countNearby(map, x, y, 5, (ni) => map.terrain[ni] === TERRAIN.WATER);
        if (wCount === 0) continue;
        score += wCount * 4;
      } else if (nearKind === 'coal' || nearKind === 'iron' || nearKind === 'gold') {
        const targetM = nearKind === 'coal' ? MINERAL.COAL : nearKind === 'iron' ? MINERAL.IRON : MINERAL.GOLD;
        const mCount = countNearby(map, x, y, 2, (ni) => map.mineralType[ni] === targetM && map.mineralAmount[ni] > 0);
        if (mCount === 0) continue;
        score += mCount * 10;
      } else if (nearKind === 'frontier' && playerHQ) {
        // Push toward player HQ & nearest mountain!
        const dPlayer = gridDist(x, y, playerHQ.x, playerHQ.y);
        const dHQ = gridDist(x, y, hq.x, hq.y);
        score = -dPlayer * 1.4 + Math.min(dHQ, 14) * 0.5;
        // Prefer staying reasonably spaced from existing military buildings
        for (const b of state.buildings.values()) {
          if (b.faction === faction && BUILDING_DEFS[b.type].isMilitary) {
            if (gridDist(x, y, b.x, b.y) < 4.5) score -= 25;
          }
        }
      } else {
        // Near HQ
        score = -gridDist(x, y, hq.x, hq.y) * 1.5;
      }

      scored.push({ x, y, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const valid = [];
  // Test reachability lazily from highest-scored candidates first
  for (const cand of scored.slice(0, 60)) {
    if (canFootprintConnect(state, cand.x, cand.y, type, faction, netFlags)) {
      valid.push(cand);
      if (valid.length >= 12) break;
    }
  }
  return valid;
}

function countNearby(map, cx, cy, r, predicate) {
  let count = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      if (gridDist(cx, cy, x, y) > r) continue;
      if (predicate(map.idx(x, y))) count++;
    }
  }
  return count;
}

function ensureAllBuildingsConnected(state, faction, hq) {
  for (const b of [...state.buildings.values()]) {
    if (b.faction !== faction || b.id === hq.id) continue;
    if (!findFlagPath(state, b.flagId, hq.flagId, faction)) {
      const connected = connectFlagToNetwork(state, b.flagId, faction, hq);
      if (!connected && b.state === 'constructing' && (b.buildProgress || 0) === 0) {
        demolishBuilding(state, b.id, faction, true);
      }
    }
  }
}

function connectFlagToNetwork(state, flagId, faction, hq) {
  const srcFlag = state.flags.get(flagId);
  if (!srcFlag) return false;
  if (findFlagPath(state, flagId, hq.flagId, faction)) return true;

  // 1. Try direct connection to any of the closest already-connected flags
  const candidates = [];
  for (const f of state.flags.values()) {
    if (f.faction !== faction || f.id === flagId) continue;
    if (f.id === hq.flagId || findFlagPath(state, f.id, hq.flagId, faction)) {
      candidates.push({ flag: f, dist: gridDist(srcFlag.x, srcFlag.y, f.x, f.y) });
    }
  }
  candidates.sort((a, b) => a.dist - b.dist);

  for (const c of candidates.slice(0, 10)) {
    const path = findRoadPath(state, srcFlag.x, srcFlag.y, c.flag.x, c.flag.y, faction, 56);
    if (path && path.length >= 2) {
      const res = buildRoad(state, flagId, path, faction);
      if (res.ok) {
        if (path.length >= 8) {
          for (let k = 4; k <= path.length - 4; k += 4) {
            placeFlag(state, path[k].x, path[k].y, faction);
          }
        }
        return !!findFlagPath(state, flagId, hq.flagId, faction);
      }
    }
  }

  // 2. Try splitting an existing connected road at its closest valid intermediate vertex
  const roadPts = [];
  for (const road of state.roads.values()) {
    if (road.faction !== faction) continue;
    if (!findFlagPath(state, road.flagA, hq.flagId, faction) && road.flagA !== hq.flagId) continue;
    for (let k = 1; k < road.path.length - 1; k++) {
      const pt = road.path[k];
      roadPts.push({ x: pt.x, y: pt.y, dist: gridDist(srcFlag.x, srcFlag.y, pt.x, pt.y) });
    }
  }
  roadPts.sort((a, b) => a.dist - b.dist);

  for (const pt of roadPts.slice(0, 8)) {
    const splitRes = placeFlag(state, pt.x, pt.y, faction);
    if (!splitRes.ok) continue;
    const path = findRoadPath(state, srcFlag.x, srcFlag.y, pt.x, pt.y, faction, 56);
    if (path && path.length >= 2) {
      const res = buildRoad(state, flagId, path, faction);
      if (res.ok) {
        if (path.length >= 8) {
          for (let k = 4; k <= path.length - 4; k += 4) {
            placeFlag(state, path[k].x, path[k].y, faction);
          }
        }
        return !!findFlagPath(state, flagId, hq.flagId, faction);
      }
    }
  }

  return false;
}

function tryAIAttack(state) {
  const faction = FACTION.AI;
  // Find closest player military building in attack range
  let bestTarget = null;
  let bestScore = -Infinity;

  for (const b of state.buildings.values()) {
    if (b.faction !== FACTION.PLAYER || b.state !== 'active') continue;
    if (!BUILDING_DEFS[b.type].isMilitary) continue;
    const avail = getAvailableAttackers(state, b.id, faction);
    if (avail.total >= Math.max(3, b.soldiers.length + 2)) {
      const score = avail.total - b.soldiers.length * 1.5;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = { bld: b, count: Math.min(avail.total, b.soldiers.length + 3) };
      }
    }
  }

  if (bestTarget) {
    launchAttack(state, bestTarget.bld.id, faction, bestTarget.count);
  }
}
