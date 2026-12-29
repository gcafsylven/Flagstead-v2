// Player/AI building toggles, tool orders, garrison limits, specialists, and attacks.

import { BUILDING_DEFS, FACTION, GOODS, TOOL_LIST, gridDist } from '../constants.js';
import { expandFlagPathToWaypoints, findFlagPath, findGridPath } from '../pathfinding.js';
import { findNearestConnectedStorehouse, sendSettlerHome, spawnSettler, takeHQAdult } from './shared.js';
import { emitSound, pushNotification } from './state.js';

export function toggleBuildingPause(state, buildingId, faction) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction) return false;
  bld.paused = !bld.paused;
  return true;
}

export function toggleBuildingGold(state, buildingId, faction) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction) return false;
  bld.goldAllowed = !bld.goldAllowed;
  return true;
}

export function enqueueToolOrder(state, buildingId, faction, toolType) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction || bld.type !== 'metalworks') return { ok: false };
  if (!TOOL_LIST.includes(toolType)) return { ok: false };
  if (!Array.isArray(bld.toolQueue)) bld.toolQueue = [];
  if (bld.toolQueue.length >= 24) return { ok: false, reason: 'Order queue full (max 24)' };
  bld.toolQueue.push(toolType);
  if (faction === FACTION.PLAYER) emitSound(state, 'click');
  return { ok: true, queueLength: bld.toolQueue.length };
}

export function dequeueToolOrder(state, buildingId, faction, toolType) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction || bld.type !== 'metalworks') return { ok: false };
  if (!Array.isArray(bld.toolQueue)) bld.toolQueue = [];
  const idx = bld.toolQueue.lastIndexOf(toolType);
  if (idx === -1) return { ok: false };
  bld.toolQueue.splice(idx, 1);
  if (faction === FACTION.PLAYER) emitSound(state, 'click');
  return { ok: true, queueLength: bld.toolQueue.length };
}

export function clearToolQueue(state, buildingId, faction) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction || bld.type !== 'metalworks') return { ok: false };
  bld.toolQueue = [];
  return { ok: true };
}

export function setBuildingTargetSoldiers(state, buildingId, faction, targetCount) {
  const bld = state.buildings.get(buildingId);
  if (!bld || bld.faction !== faction) return { ok: false };
  const def = BUILDING_DEFS[bld.type];
  if (!def || !def.isMilitary || bld.type === 'headquarters') return { ok: false };

  const clamped = Math.max(1, Math.min(def.maxSoldiers, Math.round(targetCount)));
  bld.targetSoldiers = clamped;

  // 1. If incoming + stationed exceeds new target, turn excess incoming soldiers back home first!
  if (bld.soldiers.length + (bld.soldiersOrdered || 0) > clamped) {
    for (const s of state.settlers.values()) {
      if (bld.soldiers.length + (bld.soldiersOrdered || 0) <= clamped) break;
      if (s.faction === faction && s.state === 'walking_to_garrison' && s.targetBuildingId === bld.id) {
        s.targetBuildingId = null;
        bld.soldiersOrdered = Math.max(0, (bld.soldiersOrdered || 0) - 1);
        sendSettlerHome(state, s);
      }
    }
  }

  // 2. If already stationed soldiers exceed new target, march excess soldiers back to HQ (lowest rank first, always keeping >= 1)!
  if (bld.soldiers.length > clamped && bld.soldiers.length > 1) {
    bld.soldiers.sort((a, b) => b.rank - a.rank);
    const bldFlag = state.flags.get(bld.flagId);
    const sx = bldFlag ? bldFlag.x : bld.x;
    const sy = bldFlag ? bldFlag.y : bld.y;
    while (bld.soldiers.length > clamped && bld.soldiers.length > 1) {
      const excess = bld.soldiers.pop();
      const departing = spawnSettler(state, 'soldier', faction, sx, sy, {
        rank: excess.rank,
        hp: excess.hp,
        maxHp: excess.maxHp,
        state: 'returning_home',
      });
      sendSettlerHome(state, departing);
    }
  }

  return { ok: true, targetSoldiers: clamped };
}

export function callGeologist(state, flagId, faction) {
  const flag = state.flags.get(flagId);
  if (!flag || flag.faction !== faction) return { ok: false, reason: 'Invalid flag' };
  const reqHammer = faction === FACTION.PLAYER ? GOODS.TOOL_HAMMER : null;
  const store = findNearestConnectedStorehouse(state, flagId, faction, reqHammer);
  if (!store) {
    const anyStore = findNearestConnectedStorehouse(state, flagId, faction);
    if (!anyStore) return { ok: false, reason: 'Flag must be connected to your Headquarters by road!' };
    return { ok: false, reason: 'No Hammer in storehouse! Craft a Hammer in the Toolsmith.' };
  }

  const fPath = findFlagPath(state, store.flagId, flagId, faction);
  if (!fPath) return { ok: false, reason: 'No road path to flag' };

  if (reqHammer && store.storeStock[reqHammer] > 0) {
    store.storeStock[reqHammer]--;
  }

  const geoGender = takeHQAdult(state, faction, null, 'geologist');
  if (!geoGender) {
    if (reqHammer) store.storeStock[reqHammer] = (store.storeStock[reqHammer] || 0) + 1;
    return { ok: false, reason: 'No reserve settlers in Headquarters! Raise more in Peasant Houses & Village School.' };
  }

  const waypoints = expandFlagPathToWaypoints(state, fPath);
  const geo = spawnSettler(state, 'geologist', faction, store.x, store.y, {
    gender: geoGender,
    homeBuildingId: store.id,
    targetFlagId: flagId,
    targetX: flag.x,
    targetY: flag.y,
    waypoints,
    state: 'walking_to_work',
    prospectsLeft: 8,
    returnTool: !!reqHammer,
  });

  if (faction === FACTION.PLAYER) {
    emitSound(state, 'horn_soft', flag.x, flag.y);
    pushNotification(state, 'Geologist dispatched to prospect the mountains!', 'info', flag.x, flag.y);
  }
  return { ok: true, settler: geo };
}

export function callScout(state, flagId, faction) {
  const flag = state.flags.get(flagId);
  if (!flag || flag.faction !== faction) return { ok: false, reason: 'Invalid flag' };
  const store = findNearestConnectedStorehouse(state, flagId, faction);
  if (!store) return { ok: false, reason: 'Flag must be connected to your Headquarters by road!' };

  const fPath = findFlagPath(state, store.flagId, flagId, faction);
  if (!fPath) return { ok: false, reason: 'No road path to flag' };

  const scoutGender = takeHQAdult(state, faction, null, 'scout');
  if (!scoutGender) {
    return { ok: false, reason: 'No reserve settlers in Headquarters! Raise more in Peasant Houses & Village School.' };
  }

  const waypoints = expandFlagPathToWaypoints(state, fPath);
  const scout = spawnSettler(state, 'scout', faction, store.x, store.y, {
    gender: scoutGender,
    homeBuildingId: store.id,
    targetFlagId: flagId,
    targetX: flag.x,
    targetY: flag.y,
    waypoints,
    state: 'walking_to_work',
    scoutStepsLeft: 7,
    speed: 2.3,
  });

  if (faction === FACTION.PLAYER) {
    emitSound(state, 'horn_soft', flag.x, flag.y);
    pushNotification(state, 'Scout dispatched to explore the frontier!', 'info', flag.x, flag.y);
  }
  return { ok: true, settler: scout };
}

export function getAvailableAttackers(state, targetBuildingId, attackerFaction) {
  const target = state.buildings.get(targetBuildingId);
  if (!target || target.faction === attackerFaction) return { total: 0, sources: [] };
  const def = BUILDING_DEFS[target.type];
  if (!def.isMilitary || target.state !== 'active') return { total: 0, sources: [] };

  let total = 0;
  const sources = [];
  for (const bld of state.buildings.values()) {
    if (bld.faction !== attackerFaction || bld.state !== 'active') continue;
    if (state.scenario?.isTutorial && bld.type === 'headquarters') continue;
    const bDef = BUILDING_DEFS[bld.type];
    if (!bDef.isMilitary) continue;
    const dist = gridDist(bld.x, bld.y, target.x, target.y);
    if (dist > 26) continue;
    const minKeep = bld.type === 'headquarters' ? 2 : 1;
    const spare = Math.max(0, bld.soldiers.length - minKeep);
    if (spare > 0) {
      total += spare;
      sources.push({ building: bld, spare, dist });
    }
  }
  sources.sort((a, b) => a.dist - b.dist);
  return { total, sources };
}

export function launchAttack(state, targetBuildingId, attackerFaction, requestedCount) {
  const target = state.buildings.get(targetBuildingId);
  if (!target || target.faction === attackerFaction) return { ok: false, reason: 'Invalid target' };
  const targetFlag = state.flags.get(target.flagId);
  if (!targetFlag) return { ok: false, reason: 'Target has no flag' };

  const { total, sources } = getAvailableAttackers(state, targetBuildingId, attackerFaction);
  if (total === 0) return { ok: false, reason: 'No spare soldiers in range! Build military buildings closer or train more soldiers.' };

  let remaining = Math.min(requestedCount, total);
  let sent = 0;

  for (const src of sources) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, src.spare);
    // Send highest-rank soldiers first!
    src.building.soldiers.sort((a, b) => b.rank - a.rank);

    for (let k = 0; k < take; k++) {
      const sol = src.building.soldiers.shift();
      const srcFlag = state.flags.get(src.building.flagId);
      const sx = srcFlag ? srcFlag.x : src.building.x;
      const sy = srcFlag ? srcFlag.y : src.building.y;
      const path = findGridPath(state, sx, sy, targetFlag.x, targetFlag.y, {
        maxNodes: 900,
        allowEnemy: true,
        faction: attackerFaction,
      });

      if (!path) {
        src.building.soldiers.push(sol);
        continue;
      }

      spawnSettler(state, 'soldier', attackerFaction, sx, sy, {
        homeBuildingId: src.building.id,
        targetBuildingId: target.id,
        waypoints: path,
        state: 'marching_attack',
        rank: sol.rank,
        hp: sol.hp,
        maxHp: sol.maxHp,
        speed: 1.9,
      });
      sent++;
      remaining--;
    }
  }

  if (sent === 0) return { ok: false, reason: 'No overland path to target' };

  if (attackerFaction === FACTION.PLAYER) {
    emitSound(state, 'war_horn', target.x, target.y);
    pushNotification(state, `Attacking enemy ${BUILDING_DEFS[target.type].name} with ${sent} soldier${sent > 1 ? 's' : ''}!`, 'combat', target.x, target.y);
  } else {
    emitSound(state, 'alarm', target.x, target.y);
    pushNotification(state, `Under attack! Rival soldiers are marching on your ${BUILDING_DEFS[target.type].name}!`, 'danger', target.x, target.y);
  }
  return { ok: true, sent };
}
