// Shared faction queries, HQ population helpers, settler spawning, and good dropping.

import { FACTION, GOODS, GOOD_LIST, ROLE_TOOL_MAP, getMineRichnessLevel, gridDist } from '../constants.js';
import { expandFlagPathToWaypoints, findFlagPath, findGridPath } from '../pathfinding.js';
import { deliverGoodToBuilding, routeGoodFromFlag } from './logistics.js';
import { allocId } from './state.js';

export function findHQ(state, faction) {
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.type === 'headquarters') return b;
  }
  return null;
}

export function getFactionTotalGoods(state, faction) {
  const totals = {};
  for (const g of GOOD_LIST) totals[g] = 0;
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.state === 'active' && b.storeStock) {
      for (const g of GOOD_LIST) {
        totals[g] += b.storeStock[g] || 0;
      }
    }
  }
  return totals;
}

export function getFactionMilitarySummary(state, faction) {
  let totalSoldiers = 0;
  const byRank = [0, 0, 0, 0, 0];
  let territoryTiles = 0;
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.state === 'active' && b.soldiers) {
      for (const s of b.soldiers) {
        totalSoldiers++;
        byRank[s.rank] = (byRank[s.rank] || 0) + 1;
      }
    }
  }
  for (const s of state.settlers.values()) {
    if (s.faction === faction && s.role === 'soldier') {
      totalSoldiers++;
      byRank[s.rank] = (byRank[s.rank] || 0) + 1;
    }
  }
  for (let i = 0; i < state.map.owner.length; i++) {
    if (state.map.owner[i] === faction) territoryTiles++;
  }
  return { totalSoldiers, byRank, territoryTiles };
}

export function getFactionPopulationSummary(state, faction) {
  const hq = findHQ(state, faction);
  const reserveMale = hq?.adults?.male ?? 0;
  const reserveFemale = hq?.adults?.female ?? 0;
  let children = 0;
  let students = 0;
  let activeAdults = 0;
  for (const s of state.settlers.values()) {
    if (s.faction !== faction || s.role === 'donkey' || s.role === 'soldier') continue;
    if (s.role === 'child') {
      if (s.state === 'child_going_school' || s.state === 'child_studying') students++;
      else children++;
    } else {
      activeAdults++;
    }
  }
  return {
    reserveMale,
    reserveFemale,
    reserveTotal: reserveMale + reserveFemale,
    children,
    students,
    activeAdults,
    totalAdults: reserveMale + reserveFemale + activeAdults,
  };
}

export function takeHQAdult(state, faction, preferredGender = null, role = 'carrier') {
  const hq = findHQ(state, faction);
  if (!hq) return preferredGender || 'male';
  if (!hq.adults) hq.adults = { male: 14, female: 14 };
  const canFemale = preferredGender === 'female' || (preferredGender === null && MIXED_GENDER_ROLES.has(role));
  const canMale = preferredGender === 'male' || preferredGender === null;

  let chosen = null;
  if (preferredGender === 'male') {
    if ((hq.adults.male || 0) > 0) chosen = 'male';
  } else if (preferredGender === 'female') {
    if ((hq.adults.female || 0) > 0) chosen = 'female';
  } else {
    if (canFemale && canMale && (hq.adults.male || 0) > 0 && (hq.adults.female || 0) > 0) {
      // Strict alternating 50/50 parity so male-only roles never skew mixed-role workers toward women!
      hq.nextMixedGender = hq.nextMixedGender === 'female' ? 'male' : 'female';
      chosen = hq.nextMixedGender;
    } else if (canFemale && (hq.adults.female || 0) > 0) {
      chosen = 'female';
    } else if (canMale && (hq.adults.male || 0) > 0) {
      chosen = 'male';
    }
  }

  if (chosen) {
    hq.adults[chosen]--;
    return chosen;
  }
  if (faction === FACTION.AI) {
    return preferredGender || (MIXED_GENDER_ROLES.has(role) && Math.random() < 0.5 ? 'female' : 'male');
  }
  return null;
}

export function returnHQAdult(state, faction, gender) {
  const hq = findHQ(state, faction);
  if (!hq) return;
  if (!hq.adults) hq.adults = { male: 14, female: 14 };
  const gKey = gender === 'female' ? 'female' : 'male';
  hq.adults[gKey] = (hq.adults[gKey] || 0) + 1;
}

export function getMineVeinInfo(map, bx, by, mineralType) {
  const centerIdx = map.idx(bx, by);
  let remaining = 0;
  let centerAmt = 0;
  if (map.mineralType[centerIdx] === mineralType && map.mineralAmount[centerIdx] > 0) {
    centerAmt = map.mineralAmount[centerIdx];
    remaining += centerAmt;
  }
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (dx === 0 && dy === 0) continue;
      const x = bx + dx;
      const y = by + dy;
      if (!map.inBounds(x, y)) continue;
      if (gridDist(bx, by, x, y) > 2.6) continue;
      const i = map.idx(x, y);
      if (map.mineralType[i] === mineralType && map.mineralAmount[i] > 0) {
        remaining += map.mineralAmount[i];
      }
    }
  }
  const level = getMineRichnessLevel(centerAmt > 0 ? centerAmt : Math.min(80, Math.round(remaining * 0.4)));
  return { remaining, centerAmt, level };
}

export function findNearestConnectedStorehouse(state, flagId, faction, requiredGood = null) {
  let best = null;
  let bestCost = Infinity;
  for (const b of state.buildings.values()) {
    if (b.faction !== faction || b.state !== 'active' || !b.storeStock) continue;
    if (requiredGood && (b.storeStock[requiredGood] || 0) <= 0) continue;
    const p = findFlagPath(state, flagId, b.flagId, faction);
    if (p && p.cost < bestCost) {
      bestCost = p.cost;
      best = b;
    }
  }
  return best;
}

const MIXED_GENDER_ROLES = new Set([
  'carrier',
  'builder',
  'farmer',
  'baker',
  'miller',
  'brewer',
  'wellworker',
  'pigbreeder',
  'donkeybreeder',
  'forester',
  'fisher',
  'woodcutter',
  'butcher',
  'cook',
  'scout',
  'teacher',
  'resident',
  'child',
]);

export function spawnSettler(state, role, faction, x, y, extra = {}) {
  const id = allocId(state);
  const defaultGender = MIXED_GENDER_ROLES.has(role)
    ? (id % 2 === 0 ? 'female' : 'male')
    : 'male';
  const s = {
    id,
    role,
    faction,
    gender: defaultGender,
    x,
    y,
    fromX: x,
    fromY: y,
    toX: x,
    toY: y,
    progress: 1,
    speed: extra.speed || 1.85,
    waypoints: [],
    waypointIdx: 0,
    state: 'idle',
    carrying: null,
    homeBuildingId: null,
    targetBuildingId: null,
    targetFlagId: null,
    roadId: null,
    actionTimer: 0,
    targetX: x,
    targetY: y,
    rank: 0,
    hp: 10,
    maxHp: 10,
    combatTargetId: null,
    attackCooldown: 0,
    hitFlash: 0,
    animTime: Math.random() * 10,
    walkDist: 0,        // Exact pixel distance walked -> locks feet to ground with zero sliding!
    moveAngle: Math.PI * 0.5, // Exact 2D screen movement angle in radians
    emote: null,
    emoteTimer: 0,
    voiceCooldown: 5 + Math.random() * 14,
    exitDelay: 0,
    ...extra,
  };
  if (s.waypoints && s.waypoints.length > 0) {
    s.waypointIdx = 0;
    s.fromX = x;
    s.fromY = y;
    s.toX = s.waypoints[0].x;
    s.toY = s.waypoints[0].y;
    s.progress = s.fromX === s.toX && s.fromY === s.toY ? 1 : 0;
  }
  state.settlers.set(id, s);
  return s;
}

export function sendSettlerHome(state, s, originFlagId = null) {
  const hq = findHQ(state, s.faction);
  if (!hq) {
    state.settlers.delete(s.id);
    return;
  }
  const hqFlag = state.flags.get(hq.flagId);

  // Prefer walking back along connected roads from the building's / nearest flag!
  if (hqFlag) {
    let startFlag = null;
    if (originFlagId != null) {
      const f = state.flags.get(originFlagId);
      if (f && f.faction === s.faction) startFlag = f;
    }
    if (!startFlag) {
      const rx = Math.round(s.x);
      const ry = Math.round(s.y);
      if (state.map.inBounds(rx, ry)) {
        const curIdx = state.map.idx(rx, ry);
        const bId = state.buildingAt.get(curIdx);
        if (bId != null) {
          const bld = state.buildings.get(bId);
          if (bld && bld.faction === s.faction && bld.flagId != null) {
            const f = state.flags.get(bld.flagId);
            if (f && f.faction === s.faction) startFlag = f;
          }
        }
        if (!startFlag) {
          const fId = state.flagAt.get(curIdx);
          if (fId != null) {
            const f = state.flags.get(fId);
            if (f && f.faction === s.faction) startFlag = f;
          }
        }
      }
    }
    if (!startFlag) {
      let bestDist = 2.2;
      for (const f of state.flags.values()) {
        if (f.faction !== s.faction) continue;
        const d = gridDist(s.x, s.y, f.x, f.y);
        if (d <= bestDist) {
          bestDist = d;
          startFlag = f;
        }
      }
    }
    if (startFlag) {
      const fPath = findFlagPath(state, startFlag.id, hqFlag.id, s.faction);
      if (fPath) {
        const wps = expandFlagPathToWaypoints(state, fPath);
        if (Math.hypot(s.x - startFlag.x, s.y - startFlag.y) > 0.2) {
          wps.unshift({ x: startFlag.x, y: startFlag.y });
        }
        wps.push({ x: hq.x, y: hq.y });
        setSettlerPath(s, wps);
        s.state = 'returning_home';
        s.homeBuildingId = hq.id;
        return;
      }
    }
  }

  const tx = hqFlag ? hqFlag.x : hq.x;
  const ty = hqFlag ? hqFlag.y : hq.y;
  const path = findGridPath(state, Math.round(s.x), Math.round(s.y), tx, ty, {
    maxNodes: 500,
    allowEnemy: true,
    faction: s.faction,
  });
  if (path) {
    const wps = hqFlag ? [...path, { x: hq.x, y: hq.y }] : path;
    setSettlerPath(s, wps);
    s.state = 'returning_home';
    s.homeBuildingId = hq.id;
  } else {
    // Still restore settler / tool / donkey to HQ if cut off so population never leaks
    if (s.role === 'soldier') {
      hq.soldiers.push({ rank: s.rank, hp: s.maxHp, maxHp: s.maxHp });
    } else if (s.role === 'donkey' && hq.storeStock) {
      hq.storeStock[GOODS.DONKEY] = (hq.storeStock[GOODS.DONKEY] || 0) + 1;
    } else if (s.role !== 'child') {
      if (s.returnTool && ROLE_TOOL_MAP[s.role] && hq.storeStock) {
        const t = ROLE_TOOL_MAP[s.role];
        hq.storeStock[t] = (hq.storeStock[t] || 0) + 1;
      }
      returnHQAdult(state, s.faction, s.gender);
    }
    state.settlers.delete(s.id);
  }
}

export function updateSettlerHeading(s, dxGrid, dyGrid) {
  if (Math.abs(dxGrid) < 0.01 && Math.abs(dyGrid) < 0.01) return;
  // Convert hex grid step into true screen-space vector (TILE_W=56, TILE_H=30)
  const sx = dxGrid * 56;
  const sy = dyGrid * 30;
  s.moveAngle = Math.atan2(sy, sx);
  if (Math.abs(sx) >= Math.abs(sy) * 0.65) {
    s.facingDir = sx >= 0 ? 'right' : 'left';
  } else {
    s.facingDir = sy >= 0 ? 'down' : 'up';
  }
}

export function setSettlerPath(s, path) {
  if (!path || path.length === 0) {
    s.waypoints = [];
    s.waypointIdx = 0;
    s.progress = 1;
    return;
  }
  s.waypoints = path;
  s.waypointIdx = 0;
  s.fromX = s.x;
  s.fromY = s.y;
  s.toX = path[0].x;
  s.toY = path[0].y;
  s.progress = Math.hypot(s.toX - s.fromX, s.toY - s.fromY) < 0.01 ? 1 : 0;
  const lookPt = path.length > 1 && s.progress >= 1 ? path[1] : path[0];
  updateSettlerHeading(s, lookPt.x - s.x, lookPt.y - s.y);
}

export function dropGoodAtNearestFlag(state, good, x, y, faction) {
  let bestFlag = null;
  let bestDist = Infinity;
  for (const f of state.flags.values()) {
    if (f.faction !== faction || f.goods.length >= 9) continue;
    const d = gridDist(x, y, f.x, f.y);
    if (d < bestDist) {
      bestDist = d;
      bestFlag = f;
    }
  }
  if (bestFlag) {
    good.reservedByCarrierId = null;
    // If dropped directly at its destination flag, deliver immediately!
    if (good.destFlagId === bestFlag.id && good.destBuildingId) {
      const bld = state.buildings.get(good.destBuildingId);
      if (bld && bld.faction === faction) {
        deliverGoodToBuilding(state, good, bld);
        return;
      }
    }
    bestFlag.goods.push(good);
    // Keep existing valid destination if still reachable from this flag; otherwise re-route!
    const stillValid =
      good.destFlagId &&
      state.flags.has(good.destFlagId) &&
      (!good.destBuildingId || state.buildings.has(good.destBuildingId)) &&
      findFlagPath(state, bestFlag.id, good.destFlagId, faction);
    if (!stillValid) {
      good.destBuildingId = null;
      good.destFlagId = null;
      routeGoodFromFlag(state, good, bestFlag);
    }
  }
}
