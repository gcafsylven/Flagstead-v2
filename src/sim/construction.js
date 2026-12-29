// Flags, roads, T-junction auto-attachment, building placement, and demolition.

import { BUILDING_DEFS, FACTION, FOOD_GOODS, GOOD_LIST, MINERAL, MINERAL_INFO, OBJECT_TYPE, RAW_PROTEIN_GOODS, ROLE_TOOL_MAP, SITE_TYPE, getNeighbors, getSENeighbor, gridDist } from '../constants.js';
import { MINE_MINERAL_MAP, doesRoadEdgeCutBuilding, evaluateSite, hasMatchingMineSign, isPassableLand, isScenicDecor, isTileUnderBuilding, isTree } from '../mapGen.js';
import { findRoadPath } from '../pathfinding.js';
import { rerouteOrphanedGoods } from './logistics.js';
import { dropGoodAtNearestFlag, findHQ, sendSettlerHome } from './shared.js';
import { addEffect, allocId, edgeKey, emitSound, pushNotification } from './state.js';

export function placeFlag(state, x, y, faction, allowRoadJunction = false) {
  const { map } = state;
  if (!map.inBounds(x, y)) return { ok: false, reason: 'Out of bounds' };
  const idx = map.idx(x, y);
  if (map.owner[idx] !== faction) return { ok: false, reason: 'Outside territory' };
  if (!isPassableLand(map, x, y)) return { ok: false, reason: 'Impassable terrain' };
  if (state.flagAt.has(idx) || state.buildingAt.has(idx) || isTileUnderBuilding(state, x, y)) {
    return { ok: false, reason: 'Tile occupied by building' };
  }
  const obj = map.objectType[idx];
  if (isTree(obj) || obj === OBJECT_TYPE.GRANITE) {
    return { ok: false, reason: 'Blocked by natural obstacle' };
  }
  if (obj === OBJECT_TYPE.WHEAT) {
    return { ok: false, reason: 'Cannot build on farm crop fields' };
  }
  if (isScenicDecor(obj)) {
    map.objectType[idx] = OBJECT_TYPE.NONE;
    map.objectStage[idx] = 0;
  }

  // Check if splitting an existing road of the same faction!
  let roadToSplit = null;
  if ((state.roadVertexCount.get(idx) || 0) > 0) {
    for (const road of state.roads.values()) {
      if (road.faction !== faction) continue;
      const pos = road.path.findIndex((p, k) => k > 0 && k < road.path.length - 1 && p.x === x && p.y === y);
      if (pos !== -1) {
        roadToSplit = { road, splitIdx: pos };
        break;
      }
    }
  }

  if (!(allowRoadJunction && roadToSplit)) {
    const nbs = getNeighbors(x, y, map.width, map.height);
    for (const nb of nbs) {
      const ni = map.idx(nb.x, nb.y);
      if (state.flagAt.has(ni)) {
        return { ok: false, reason: 'Too close to another flag' };
      }
    }
  }

  const flagId = allocId(state);
  const flag = {
    id: flagId,
    x,
    y,
    faction,
    buildingId: null,
    roads: new Set(),
    goods: [],
  };
  state.flags.set(flagId, flag);
  state.flagAt.set(idx, flagId);

  if (roadToSplit) {
    splitRoadAtFlag(state, roadToSplit.road, roadToSplit.splitIdx, flagId);
  }

  state.sitesDirty = true;
  if (faction === FACTION.PLAYER) emitSound(state, 'place_flag', x, y);
  return { ok: true, flag };
}

export function splitRoadAtFlag(state, oldRoad, splitIdx, midFlagId) {
  const pathA = oldRoad.path.slice(0, splitIdx + 1);
  const pathB = oldRoad.path.slice(splitIdx);
  const flagAId = oldRoad.flagA;
  const flagBId = oldRoad.flagB;
  const faction = oldRoad.faction;
  const inheritedTraffic = oldRoad.trafficCount || 0;
  const inheritedUpgraded = !!oldRoad.isUpgraded;

  removeRoadInternal(state, oldRoad.id, false);
  createRoadInternal(state, flagAId, midFlagId, pathA, faction, inheritedTraffic, inheritedUpgraded);
  createRoadInternal(state, midFlagId, flagBId, pathB, faction, inheritedTraffic, inheritedUpgraded);
}

export function findFriendlyRoadAtVertex(state, x, y, faction) {
  for (const road of state.roads.values()) {
    if (road.faction !== faction) continue;
    for (let k = 1; k < road.path.length - 1; k++) {
      if (road.path[k].x === x && road.path[k].y === y) return road;
    }
  }
  return null;
}

export function buildRoad(state, startFlagId, path, faction) {
  const { map } = state;
  if (!path || path.length < 2) return { ok: false, reason: 'Path too short' };
  const flagA = state.flags.get(startFlagId);
  if (!flagA || flagA.faction !== faction) return { ok: false, reason: 'Invalid starting flag' };

  const startPt = path[0];
  if (startPt.x !== flagA.x || startPt.y !== flagA.y) {
    return { ok: false, reason: 'Path does not start at flag' };
  }

  const endPt = path[path.length - 1];
  const endIdx = map.idx(endPt.x, endPt.y);

  // Avoid duplicate road along overlapping edges or cutting through buildings
  for (let k = 0; k < path.length - 1; k++) {
    const a = map.idx(path[k].x, path[k].y);
    const b = map.idx(path[k + 1].x, path[k + 1].y);
    if (state.roadEdgeSet.has(edgeKey(a, b))) {
      return { ok: false, reason: 'Road already exists along that edge' };
    }
    if (doesRoadEdgeCutBuilding(state, path[k].x, path[k].y, path[k + 1].x, path[k + 1].y)) {
      return { ok: false, reason: 'Road cannot pass through a building' };
    }
  }

  // Validate intermediate tiles (allowing crossings on existing friendly roads, which auto-spawn junction flags!)
  const crossingIndices = [];
  for (let k = 1; k < path.length - 1; k++) {
    const pt = path[k];
    const pi = map.idx(pt.x, pt.y);
    if (map.owner[pi] !== faction || !isPassableLand(map, pt.x, pt.y)) {
      return { ok: false, reason: 'Road leaves valid territory' };
    }
    if (state.buildingAt.has(pi) || state.flagAt.has(pi) || isTileUnderBuilding(state, pt.x, pt.y)) {
      return { ok: false, reason: 'Road cannot pass under a building' };
    }
    const obj = map.objectType[pi];
    if (obj === OBJECT_TYPE.GRANITE || obj === OBJECT_TYPE.WHEAT) {
      return { ok: false, reason: 'Blocked by obstacle or crop field' };
    }
    if ((state.roadVertexCount.get(pi) || 0) > 0) {
      if (!findFriendlyRoadAtVertex(state, pt.x, pt.y, faction)) {
        return { ok: false, reason: 'Cannot cross rival road' };
      }
      crossingIndices.push(k);
    }
  }

  let flagBId = state.flagAt.get(endIdx);
  if (flagBId) {
    const flagB = state.flags.get(flagBId);
    if (!flagB || flagB.faction !== faction) {
      return { ok: false, reason: 'Cannot connect to rival flag' };
    }
    if (flagBId === startFlagId && crossingIndices.length === 0) {
      return { ok: false, reason: 'Cannot connect flag to itself' };
    }
  } else if ((state.roadVertexCount.get(endIdx) || 0) > 0) {
    if (!findFriendlyRoadAtVertex(state, endPt.x, endPt.y, faction)) {
      return { ok: false, reason: 'Cannot connect to rival road' };
    }
  }

  // Split path cleanly at any intermediate road crossings, auto-creating junction flags on every crossing!
  let curFlagId = startFlagId;
  let segStart = 0;
  let lastRoad = null;

  for (const ck of crossingIndices) {
    const cpt = path[ck];
    const cRes = placeFlag(state, cpt.x, cpt.y, faction, true);
    if (!cRes.ok) return cRes;
    lastRoad = createRoadInternal(state, curFlagId, cRes.flag.id, path.slice(segStart, ck + 1), faction);
    curFlagId = cRes.flag.id;
    segStart = ck;
  }

  // Create endpoint flag if missing (allowRoadJunction=true splits any target friendly road automatically!)
  if (!flagBId) {
    const res = placeFlag(state, endPt.x, endPt.y, faction, true);
    if (!res.ok) return res;
    flagBId = res.flag.id;
  }

  if (flagBId === curFlagId) {
    return { ok: false, reason: 'Cannot connect flag to itself' };
  }

  lastRoad = createRoadInternal(state, curFlagId, flagBId, path.slice(segStart), faction);
  state.sitesDirty = true;
  if (faction === FACTION.PLAYER) emitSound(state, 'build_road', endPt.x, endPt.y);
  return { ok: true, road: lastRoad, endFlagId: flagBId };
}

export function createRoadInternal(state, flagAId, flagBId, path, faction, inheritedTraffic = 0, inheritedUpgraded = false) {
  const { map } = state;
  const roadId = allocId(state);
  const road = {
    id: roadId,
    flagA: flagAId,
    flagB: flagBId,
    faction,
    path: path.map((p) => ({ x: p.x, y: p.y })),
    carrierId: null,
    donkeyId: null,
    trafficCount: inheritedTraffic,
    isUpgraded: inheritedUpgraded,
  };
  state.roads.set(roadId, road);
  state.flags.get(flagAId)?.roads.add(roadId);
  state.flags.get(flagBId)?.roads.add(roadId);

  for (let k = 1; k < path.length - 1; k++) {
    const pi = map.idx(path[k].x, path[k].y);
    state.roadVertexCount.set(pi, (state.roadVertexCount.get(pi) || 0) + 1);
    if (isScenicDecor(map.objectType[pi]) || isTree(map.objectType[pi])) {
      // roads clear scenic decor and trees standing on the route
      map.objectType[pi] = OBJECT_TYPE.NONE;
      map.objectStage[pi] = 0;
    }
  }
  for (let k = 0; k < path.length - 1; k++) {
    const a = map.idx(path[k].x, path[k].y);
    const b = map.idx(path[k + 1].x, path[k + 1].y);
    state.roadEdgeSet.add(edgeKey(a, b));
  }
  return road;
}

export function removeRoadInternal(state, roadId, rerouteGoods = true) {
  const { map } = state;
  const road = state.roads.get(roadId);
  if (!road) return;

  state.flags.get(road.flagA)?.roads.delete(roadId);
  state.flags.get(road.flagB)?.roads.delete(roadId);

  for (let k = 1; k < road.path.length - 1; k++) {
    const pi = map.idx(road.path[k].x, road.path[k].y);
    const c = (state.roadVertexCount.get(pi) || 1) - 1;
    if (c <= 0) state.roadVertexCount.delete(pi);
    else state.roadVertexCount.set(pi, c);
  }
  for (let k = 0; k < road.path.length - 1; k++) {
    const a = map.idx(road.path[k].x, road.path[k].y);
    const b = map.idx(road.path[k + 1].x, road.path[k + 1].y);
    state.roadEdgeSet.delete(edgeKey(a, b));
  }

  // Release carrier & donkey, clearing any stale reservations they held on flags!
  for (const sid of [road.carrierId, road.donkeyId]) {
    if (sid) {
      for (const f of state.flags.values()) {
        if (f.faction !== road.faction) continue;
        for (const g of f.goods) {
          if (g.reservedByCarrierId === sid) g.reservedByCarrierId = null;
        }
      }
      const s = state.settlers.get(sid);
      if (s) {
        if (s.carrying) dropGoodAtNearestFlag(state, s.carrying, s.x, s.y, s.faction);
        if (s.carryingExtra) dropGoodAtNearestFlag(state, s.carryingExtra, s.x, s.y, s.faction);
        s.carrying = null;
        s.carryingExtra = null;
        s.roadId = null;
        s.state = 'returning_home';
        sendSettlerHome(state, s);
      }
    }
  }

  state.roads.delete(roadId);
  if (rerouteGoods) {
    rerouteOrphanedGoods(state, road.faction);
  }
}

export function removeRoad(state, roadId, faction) {
  const road = state.roads.get(roadId);
  if (!road || road.faction !== faction) return { ok: false };
  removeRoadInternal(state, roadId, true);
  state.sitesDirty = true;
  if (faction === FACTION.PLAYER) emitSound(state, 'demolish');
  return { ok: true };
}

export function removeFlag(state, flagId, faction) {
  const flag = state.flags.get(flagId);
  if (!flag || flag.faction !== faction) return { ok: false, reason: 'Invalid flag' };
  if (flag.buildingId) {
    return { ok: false, reason: 'Demolish the attached building instead' };
  }

  for (const roadId of [...flag.roads]) {
    removeRoadInternal(state, roadId, false);
  }
  state.flagAt.delete(state.map.idx(flag.x, flag.y));
  state.flags.delete(flagId);
  rerouteOrphanedGoods(state, faction);
  state.sitesDirty = true;
  if (faction === FACTION.PLAYER) emitSound(state, 'demolish', flag.x, flag.y);
  return { ok: true };
}

export function placeBuilding(state, type, x, y, faction) {
  const def = BUILDING_DEFS[type];
  if (!def || type === 'headquarters') return { ok: false, reason: 'Invalid building type' };

  const site = evaluateSite(state, x, y, faction);
  const canFit =
    (def.size === SITE_TYPE.MINE && site === SITE_TYPE.MINE) ||
    (def.size === SITE_TYPE.SMALL && (site === SITE_TYPE.SMALL || site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE)) ||
    (def.size === SITE_TYPE.MEDIUM && (site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE)) ||
    (def.size === SITE_TYPE.LARGE && site === SITE_TYPE.LARGE);

  if (!canFit) {
    return { ok: false, reason: 'Terrain cannot fit this building size' };
  }

  if (def.size === SITE_TYPE.MINE) {
    const { map } = state;
    const mIdx = map.idx(x, y);
    if (!map.signMineral[mIdx]) {
      return { ok: false, reason: 'Send out a Geologist from a nearby flag to prospect this mountain first!' };
    }
    if (!hasMatchingMineSign(map, mIdx, type)) {
      const mName = MINERAL_INFO[MINE_MINERAL_MAP[type]]?.name || 'ore';
      return { ok: false, reason: `No matching ${mName} sign at this site!` };
    }
  }

  const { map } = state;
  const idx = map.idx(x, y);
  const se = getSENeighbor(x, y);
  const seIdx = map.idx(se.x, se.y);

  // Use existing standalone flag at SE or create a new one
  let flagId = state.flagAt.get(seIdx);
  let autoConnected = false;

  if (!flagId) {
    flagId = allocId(state);
    const flag = {
      id: flagId,
      x: se.x,
      y: se.y,
      faction,
      buildingId: null,
      roads: new Set(),
      goods: [],
    };
    state.flags.set(flagId, flag);
    state.flagAt.set(seIdx, flagId);

    // Case A: SE entrance tile lies directly ON an existing road -> split that road at SE!
    if ((state.roadVertexCount.get(seIdx) || 0) > 0) {
      for (const road of [...state.roads.values()]) {
        if (road.faction !== faction) continue;
        const pos = road.path.findIndex((p, k) => k > 0 && k < road.path.length - 1 && p.x === se.x && p.y === se.y);
        if (pos !== -1) {
          splitRoadAtFlag(state, road, pos, flagId);
          autoConnected = true;
          break;
        }
      }
    }
  } else {
    const existingFlag = state.flags.get(flagId);
    if (existingFlag && existingFlag.roads.size > 0) autoConnected = true;
  }

  // Clear bush/scenic decor/sign on building tile (never overwrite established wheat crops!)
  map.objectType[idx] = OBJECT_TYPE.NONE;
  map.objectStage[idx] = 0;
  map.signMineral[idx] = MINERAL.NONE;
  if (isScenicDecor(map.objectType[seIdx])) {
    map.objectType[seIdx] = OBJECT_TYPE.NONE;
    map.objectStage[seIdx] = 0;
  }
  for (const nb of getNeighbors(x, y, map.width, map.height)) {
    const ni = map.idx(nb.x, nb.y);
    if (nb.y < y && map.objectType[ni] === OBJECT_TYPE.BUSH) {
      map.objectType[ni] = OBJECT_TYPE.NONE;
      map.objectStage[ni] = 0;
    }
  }

  const bldId = allocId(state);
  const inputStock = {};
  const inputOrdered = {};
  if (def.inputs) {
    for (const g of Object.keys(def.inputs)) {
      inputStock[g] = 0;
      inputOrdered[g] = 0;
    }
  }
  if (def.needsFood) {
    for (const fg of FOOD_GOODS) {
      inputStock[fg] = 0;
      inputOrdered[fg] = 0;
    }
  }
  if (def.needsRawProtein) {
    for (const rg of RAW_PROTEIN_GOODS) {
      inputStock[rg] = 0;
      inputOrdered[rg] = 0;
    }
  }

  const bld = {
    id: bldId,
    type,
    x,
    y,
    faction,
    flagId,
    state: 'constructing',
    buildProgress: 0,
    buildCostDelivered: { plank: 0, stone: 0 },
    buildCostOrdered: { plank: 0, stone: 0 },
    builderId: null,
    workerId: null,
    workerPresent: false,
    storeStock: def.isStorehouse ? Object.fromEntries(GOOD_LIST.map((g) => [g, 0])) : null,
    inputStock,
    inputOrdered,
    workTimer: 0,
    paused: false,
    altOutputIndex: 0,
    soldiers: [],
    soldiersOrdered: 0,
    // Per-building desired soldier garrison count (defaults to 1 for Player!)
    targetSoldiers:
      def.isMilitary && type !== 'headquarters'
        ? faction === FACTION.PLAYER
          ? Math.max(1, Math.min(def.maxSoldiers, state.policies?.military?.defaultTargetSoldiers ?? 1))
          : def.maxSoldiers
        : 0,
    // Gold coin promotion OFF by default for Player (player toggles per-fort or in Manage menu!)
    goldAllowed: faction === FACTION.PLAYER ? !!state.policies.military.defaultGoldAllowed : !!def.isMilitary,
    goldOrdered: 0,
    depleted: false,
    animPhase: 0,
    activeDefenderId: null,
    toolQueue: [],
    isWorking: false,
    missingTool: null,
    residents: def.isHousing
      ? { maleId: null, femaleId: null, malePresent: false, femalePresent: false }
      : null,
    familyTimer: 0,
    childrenIds: def.isHousing ? [] : null,
    students: def.isSchool ? [] : null,
  };

  state.buildings.set(bldId, bld);
  state.buildingAt.set(idx, bldId);
  state.flags.get(flagId).buildingId = bldId;

  // Case B: If the house was placed right next to an existing road (or 2 steps from a flag/road),
  // automatically attach its entrance flag into the road network!
  if (!autoConnected) {
    autoConnected = tryAutoAttachFlagToNearbyRoad(state, flagId, faction);
  }

  state.sitesDirty = true;
  if (faction === FACTION.PLAYER) {
    emitSound(state, autoConnected ? 'build_road' : 'place_building', x, y);
    if (autoConnected) {
      pushNotification(state, `${def.name} placed and automatically attached to your road!`, 'success', x, y);
    }
  }
  return { ok: true, building: bld, autoConnected };
}

export function tryAutoAttachFlagToNearbyRoad(state, flagId, faction) {
  const { map } = state;
  const flag = state.flags.get(flagId);
  if (!flag) return false;

  const seNbs = getNeighbors(flag.x, flag.y, map.width, map.height);
  const seNbSet = new Set(seNbs.map((nb) => map.idx(nb.x, nb.y)));

  // 1. Best case on hex grid: flag is adjacent to TWO consecutive vertices (u, v) of a passing road!
  //    Splice the road right through this flag: (flagA..u -> flag) and (flag -> v..flagB)!
  for (const road of [...state.roads.values()]) {
    if (road.faction !== faction) continue;
    for (let k = 0; k < road.path.length - 1; k++) {
      const u = road.path[k];
      const v = road.path[k + 1];
      const uIdx = map.idx(u.x, u.y);
      const vIdx = map.idx(v.x, v.y);
      if (seNbSet.has(uIdx) && seNbSet.has(vIdx) && !isTileUnderBuilding(state, u.x, u.y) && !isTileUnderBuilding(state, v.x, v.y) && !doesRoadEdgeCutBuilding(state, u.x, u.y, v.x, v.y)) {
        // Preferred: a clean "T" — keep the passing road straight and hang a 1-tile spur from a
        // junction flag on the road tile in front of (below) our entrance flag.
        const opts = [k, k + 1]
          .map((pi) => ({ pi, p: road.path[pi] }))
          .sort((a, b) => b.p.y - a.p.y || Math.abs(a.p.x - flag.x) - Math.abs(b.p.x - flag.x));
        for (const { pi, p } of opts) {
          const pIdx = map.idx(p.x, p.y);
          const isEnd = pi === 0 || pi === road.path.length - 1;
          let juncId = state.flagAt.get(pIdx) || null;
          if (!juncId && isEnd) continue;
          if (!juncId) {
            juncId = allocId(state);
            state.flags.set(juncId, { id: juncId, x: p.x, y: p.y, faction, buildingId: null, roads: new Set(), goods: [] });
            state.flagAt.set(pIdx, juncId);
            splitRoadAtFlag(state, road, pi, juncId);
          }
          createRoadInternal(state, flagId, juncId, [{ x: flag.x, y: flag.y }, { x: p.x, y: p.y }], faction);
          return true;
        }
        const pathA = [...road.path.slice(0, k + 1), { x: flag.x, y: flag.y }];
        const pathB = [{ x: flag.x, y: flag.y }, ...road.path.slice(k + 1)];
        const fA = road.flagA;
        const fB = road.flagB;
        const inheritedTraffic = road.trafficCount || 0;
        const inheritedUpgraded = !!road.isUpgraded;
        removeRoadInternal(state, road.id, false);
        createRoadInternal(state, fA, flagId, pathA, faction, inheritedTraffic, inheritedUpgraded);
        createRoadInternal(state, flagId, fB, pathB, faction, inheritedTraffic, inheritedUpgraded);
        return true;
      }
    }
  }

  // 2. If there is an existing friendly flag within ~3 steps, connect with a short direct road!
  let nearestFlag = null;
  let nearestDist = 3.2;
  for (const other of state.flags.values()) {
    if (other.faction !== faction || other.id === flagId) continue;
    if (other.roads.size === 0 && other.buildingId) {
      const ob = state.buildings.get(other.buildingId);
      if (!ob || ob.type !== 'headquarters') continue;
    }
    const d = gridDist(flag.x, flag.y, other.x, other.y);
    if (d < nearestDist) {
      nearestDist = d;
      nearestFlag = other;
    }
  }
  if (nearestFlag) {
    const path = findRoadPath(state, flag.x, flag.y, nearestFlag.x, nearestFlag.y, faction, 5);
    if (path && path.length >= 2 && path.length <= 5) {
      const res = buildRoad(state, flagId, path, faction);
      if (res.ok) return true;
    }
  }

  // 3. If a passing road runs within ~2.8 steps of our entrance flag (or wraps around the house),
  //    place a junction flag on the nearest valid tile of that road and link our entrance flag to it!
  const roadCandidates = [];
  for (const road of [...state.roads.values()]) {
    if (road.faction !== faction) continue;
    for (let k = 1; k < road.path.length - 1; k++) {
      const pt = road.path[k];
      const d = gridDist(flag.x, flag.y, pt.x, pt.y);
      if (d > 1.2 && d <= 2.9) {
        roadCandidates.push({ pt, d });
      }
    }
  }
  roadCandidates.sort((a, b) => a.d - b.d);
  for (const cand of roadCandidates) {
    const splitRes = placeFlag(state, cand.pt.x, cand.pt.y, faction);
    if (splitRes.ok) {
      const linkPath = findRoadPath(state, flag.x, flag.y, cand.pt.x, cand.pt.y, faction, 5);
      if (linkPath && linkPath.length >= 2) {
        const r = buildRoad(state, flagId, linkPath, faction);
        if (r.ok) return true;
      }
    }
  }

  return false;
}

export function demolishBuilding(state, buildingId, faction, force = false) {
  const bld = state.buildings.get(buildingId);
  if (!bld) return { ok: false };
  if (!force && bld.faction !== faction) return { ok: false };
  if (!force && bld.type === 'headquarters') {
    return { ok: false, reason: 'Cannot demolish your Headquarters' };
  }

  const def = BUILDING_DEFS[bld.type];
  const idx = state.map.idx(bld.x, bld.y);

  // Release builder, worker, house residents/children, and school students safely so they walk home!
  const releaseIds = [bld.builderId, bld.workerId];
  if (bld.residents) {
    if (bld.residents.maleId) releaseIds.push(bld.residents.maleId);
    if (bld.residents.femaleId) releaseIds.push(bld.residents.femaleId);
  }
  if (Array.isArray(bld.childrenIds)) {
    for (const cid of bld.childrenIds) releaseIds.push(cid);
  }
  if (Array.isArray(bld.students)) {
    for (const st of bld.students) releaseIds.push(st.settlerId);
  }
  for (const sid of releaseIds) {
    if (sid) {
      const s = state.settlers.get(sid);
      if (s) {
        if (sid === bld.workerId && ROLE_TOOL_MAP[s.role]) {
          s.returnTool = true;
        }
        if (s.state === 'inside_building' || s.state === 'child_studying') {
          s.x = bld.x;
          s.y = bld.y;
          s.exitDelay = 0;
        }
        s.homeBuildingId = null;
        s.targetBuildingId = null;
        s.schoolBuildingId = null;
        sendSettlerHome(state, s, bld.flagId);
      }
    }
  }

  // March garrisoned soldiers physically back home to HQ instead of teleporting!
  if (!force && bld.soldiers.length > 0) {
    const hq = findHQ(state, bld.faction);
    if (hq && hq.id !== bld.id) {
      bld.soldiers.forEach((sol, k) => {
        const departing = spawnSettler(state, 'soldier', bld.faction, bld.x, bld.y, {
          rank: sol.rank,
          hp: sol.hp,
          maxHp: sol.maxHp,
          exitDelay: k * 0.35,
        });
        sendSettlerHome(state, departing, bld.flagId);
      });
      bld.soldiers = [];
    }
  }

  state.buildingAt.delete(idx);
  state.buildings.delete(buildingId);

  // Detach or remove its entrance flag (AFTER departing occupants have routed along roads!)
  const flag = state.flags.get(bld.flagId);
  if (flag) {
    flag.buildingId = null;
    if (force || flag.roads.size === 0) {
      for (const rId of [...flag.roads]) {
        removeRoadInternal(state, rId, false);
      }
      state.flagAt.delete(state.map.idx(flag.x, flag.y));
      state.flags.delete(flag.id);
    }
  }

  addEffect(state, 'demolish_fire', bld.x, bld.y, { duration: 4.2, buildingType: bld.type, size: def.size });

  if (def.isMilitary) {
    state.bordersDirty = true;
    state.visionDirty = true;
  }
  state.sitesDirty = true;
  rerouteOrphanedGoods(state, bld.faction);
  if (!force && faction === FACTION.PLAYER) emitSound(state, 'demolish', bld.x, bld.y);
  return { ok: true };
}
