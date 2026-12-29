// Road carriers, donkeys, goods routing, distribution policies, and storehouse dispatch.

import { BUILDING_DEFS, FACTION, FOOD_GOODS, GOODS, RAW_PROTEIN_GOODS, ROLE_TOOL_MAP, SOLDIER_RANKS } from '../constants.js';
import { expandFlagPathToWaypoints, findFlagPath } from '../pathfinding.js';
import { BUILD_PERIMETER_SPOTS } from './buildings.js';
import { findHQ, findNearestConnectedStorehouse, spawnSettler, takeHQAdult } from './shared.js';
import { addEffect, allocId, createSoldier, emitSound, pushNotification } from './state.js';

export function reconcileLogisticsState(state, faction) {
  // 1. Clean up stale carrier reservations & immediately deliver goods already sitting at their destination flag!
  for (const flag of state.flags.values()) {
    if (flag.faction !== faction) continue;
    for (let i = flag.goods.length - 1; i >= 0; i--) {
      const g = flag.goods[i];

      // Clear stale reservation if carrier is gone, not picking up, or targeting a different flag
      if (g.reservedByCarrierId) {
        const carrier = state.settlers.get(g.reservedByCarrierId);
        if (!carrier || carrier.state !== 'carrier_pickup' || carrier.pickupFlagId !== flag.id) {
          g.reservedByCarrierId = null;
        }
      }

      // If good is ALREADY sitting on its destination flag, deliver it immediately so flags never clog!
      if (g.destFlagId === flag.id && g.destBuildingId) {
        const bld = state.buildings.get(g.destBuildingId);
        if (bld && bld.faction === faction) {
          flag.goods.splice(i, 1);
          deliverGoodToBuilding(state, g, bld);
          continue;
        }
      }

      // Check if destination building disappeared, paused, stopped accepting this good, or path broke
      const destBld = g.destBuildingId ? state.buildings.get(g.destBuildingId) : null;
      let destInvalid =
        !g.destFlagId ||
        !state.flags.has(g.destFlagId) ||
        (g.destBuildingId && !destBld);
      if (!destInvalid && destBld && !destBld.storeStock && destBld.state === 'active') {
        const dDef = BUILDING_DEFS[destBld.type];
        const acceptsGood =
          (dDef.inputs && dDef.inputs[g.type]) ||
          (dDef.needsFood && FOOD_GOODS.includes(g.type)) ||
          (dDef.needsRawProtein && RAW_PROTEIN_GOODS.includes(g.type)) ||
          (dDef.isMilitary && g.type === GOODS.GOLD && destBld.goldAllowed);
        if (destBld.paused || !acceptsGood || (destBld.inputStock[g.type] || 0) >= 6) {
          destInvalid = true;
        }
      }
      if (destInvalid || !findFlagPath(state, flag.id, g.destFlagId, faction)) {
        g.destBuildingId = null;
        g.destFlagId = null;
        routeGoodFromFlag(state, g, flag);
        // Check again if routing decided this very flag's storehouse should absorb it
        if (g.destFlagId === flag.id && g.destBuildingId) {
          const bld = state.buildings.get(g.destBuildingId);
          if (bld && bld.faction === faction) {
            flag.goods.splice(i, 1);
            deliverGoodToBuilding(state, g, bld);
          }
        }
      }
    }
  }

  // 2. Recompute ALL in-transit ordered counts from ground truth (prevents any permanent order leaks!)
  for (const b of state.buildings.values()) {
    if (b.faction !== faction) continue;
    b.buildCostOrdered = { plank: 0, stone: 0 };
    b.goldOrdered = 0;
    b.soldiersOrdered = 0;
    for (const k of Object.keys(b.inputOrdered)) {
      b.inputOrdered[k] = 0;
    }
  }

  const countInTransitGood = (g) => {
    if (!g || !g.destBuildingId) return;
    const b = state.buildings.get(g.destBuildingId);
    if (!b || b.faction !== faction) return;
    if (b.state === 'constructing') {
      b.buildCostOrdered[g.type] = (b.buildCostOrdered[g.type] || 0) + 1;
    } else if (g.type === GOODS.GOLD && BUILDING_DEFS[b.type].isMilitary && b.type !== 'headquarters') {
      b.goldOrdered = (b.goldOrdered || 0) + 1;
    } else if (!b.storeStock) {
      b.inputOrdered[g.type] = (b.inputOrdered[g.type] || 0) + 1;
    }
  };

  for (const flag of state.flags.values()) {
    if (flag.faction !== faction) continue;
    for (const g of flag.goods) countInTransitGood(g);
  }
  for (const s of state.settlers.values()) {
    if (s.faction !== faction) continue;
    if (s.carrying && s.carrying.destBuildingId) {
      countInTransitGood(s.carrying);
    }
    if (s.state === 'walking_to_garrison' && s.targetBuildingId) {
      const b = state.buildings.get(s.targetBuildingId);
      if (b && b.faction === faction) {
        b.soldiersOrdered = (b.soldiersOrdered || 0) + 1;
      }
    }
  }
}

export function runEconomyDispatch(state, faction) {
  const hq = findHQ(state, faction);
  if (!hq) return;

  // 0. Always reconcile ground-truth in-transit orders & clear stale flag reservations first!
  reconcileLogisticsState(state, faction);

  // A. HQ Soldier Recruitment (Sword + Shield + Beer + 1 Reserve Adult -> Private!)
  const allowRecruit = faction !== FACTION.PLAYER || state.policies.military.autoRecruit;
  while (
    allowRecruit &&
    hq.storeStock[GOODS.SWORD] >= 1 &&
    hq.storeStock[GOODS.SHIELD] >= 1 &&
    hq.storeStock[GOODS.BEER] >= 1
  ) {
    const recruitGender = takeHQAdult(state, faction, 'male', 'soldier') || takeHQAdult(state, faction, null, 'carrier');
    if (!recruitGender) break;
    hq.storeStock[GOODS.SWORD]--;
    hq.storeStock[GOODS.SHIELD]--;
    hq.storeStock[GOODS.BEER]--;
    hq.soldiers.push(createSoldier(0));
    addEffect(state, 'promote', hq.x, hq.y, { text: '+1 Soldier', color: '#6cb0ff' });
    if (faction === FACTION.PLAYER) {
      emitSound(state, 'recruit', hq.x, hq.y);
      pushNotification(state, 'A new Soldier has been recruited at your Headquarters!', 'info', hq.x, hq.y);
    }
  }

  // Sort buildings by player distribution priority so high-priority industries get scarce goods first!
  const factionBuildings = [];
  for (const b of state.buildings.values()) {
    if (b.faction === faction) factionBuildings.push(b);
  }
  factionBuildings.sort((a, b) => getBuildingDistributionWeight(state, b) - getBuildingDistributionWeight(state, a));

  // B1. Assign Builders (Carpenters) BEFORE Road Carriers so carpenters step out with a clean headstart!
  for (const b of factionBuildings) {
    if (b.state !== 'constructing') continue;
    if (!b.builderId || !state.settlers.has(b.builderId)) {
      b.builderId = null;
      const store = findNearestConnectedStorehouse(state, b.flagId, faction);
      if (store) {
        const fPath = findFlagPath(state, store.flagId, b.flagId, faction);
        if (fPath) {
          const builderGender = takeHQAdult(state, faction, null, 'builder');
          if (builderGender) {
            const wps = expandFlagPathToWaypoints(state, fPath);
            const [bxOff, byOff] = BUILD_PERIMETER_SPOTS[0];
            wps.push({ x: b.x + bxOff, y: b.y + byOff });
            const builder = spawnSettler(state, 'builder', faction, store.x, store.y, {
              gender: builderGender,
              homeBuildingId: store.id,
              targetBuildingId: b.id,
              waypoints: wps,
              state: 'walking_to_build',
              buildSpotIdx: 0,
              buildSpotTimer: 2.4,
              speed: 2.0,
              exitDelay: reserveStorehouseExitDelay(state, store, 0.95),
            });
            b.builderId = builder.id;
          }
        }
      }
    }
  }

  // B2. Assign Carriers (and Pack Donkeys on upgraded roads — a donkey frees up the human carrier & carries 2 goods!)
  for (const road of state.roads.values()) {
    if (road.faction !== faction) continue;
    const hasDonkey = !!(road.donkeyId && state.settlers.has(road.donkeyId));
    if (!hasDonkey) road.donkeyId = null;
    const hasCarrier = !!(road.carrierId && state.settlers.has(road.carrierId));
    if (!hasCarrier) road.carrierId = null;

    if (road.isUpgraded && !hasDonkey) {
      dispatchRoadCarrier(state, road, true);
    }
    if (!hasDonkey && !hasCarrier) {
      dispatchRoadCarrier(state, road, false);
    }
  }

  // C. Deliver Construction materials & assign active Workers/Residents
  for (const b of factionBuildings) {
    const def = BUILDING_DEFS[b.type];

    if (b.state === 'constructing') {
      // Order construction materials (plank & stone)
      for (const mat of [GOODS.PLANK, GOODS.STONE]) {
        const needed = (def.cost[mat] || 0) - (b.buildCostDelivered[mat] || 0) - (b.buildCostOrdered[mat] || 0);
        if (needed > 0) {
          if (dispatchGoodFromStorehouse(state, mat, b, faction)) {
            b.buildCostOrdered[mat] = (b.buildCostOrdered[mat] || 0) + 1;
          }
        }
      }
      continue;
    }

    // D. Active building: dispatch Worker if missing (consuming required specialist Tool from storehouse!)
    if (def.worker && (!b.workerId || !state.settlers.has(b.workerId))) {
      b.workerId = null;
      b.workerPresent = false;
      const reqTool = ROLE_TOOL_MAP[def.worker] || null;
      let store = reqTool
        ? findNearestConnectedStorehouse(state, b.flagId, faction, reqTool)
        : findNearestConnectedStorehouse(state, b.flagId, faction);
      // Player strictly needs the specialist tool; AI falls back if out of tools so AI never stalls
      if (!store && reqTool && faction === FACTION.AI) {
        store = findNearestConnectedStorehouse(state, b.flagId, faction);
      }
      if (store) {
        const fPath = findFlagPath(state, store.flagId, b.flagId, faction);
        if (fPath) {
          const workerGender = takeHQAdult(state, faction, null, def.worker);
          if (workerGender) {
            if (reqTool && (store.storeStock[reqTool] || 0) > 0) {
              store.storeStock[reqTool]--;
            }
            b.missingTool = null;
            const wps = expandFlagPathToWaypoints(state, fPath);
            wps.push({ x: b.x, y: b.y });
            const worker = spawnSettler(state, def.worker, faction, store.x, store.y, {
              gender: workerGender,
              homeBuildingId: b.id,
              targetBuildingId: b.id,
              waypoints: wps,
              state: 'walking_to_occupy',
              exitDelay: reserveStorehouseExitDelay(state, store, 0.70),
            });
            b.workerId = worker.id;
          }
        }
      } else if (reqTool && faction === FACTION.PLAYER) {
        const anyConnected = findNearestConnectedStorehouse(state, b.flagId, faction);
        b.missingTool = anyConnected ? reqTool : null;
      }
    }

    // D2. Peasant House: dispatch 1 Male & 1 Female peasant couple to move in!
    if (def.isHousing && b.residents) {
      for (const [idKey, presKey, gender] of [
        ['maleId', 'malePresent', 'male'],
        ['femaleId', 'femalePresent', 'female'],
      ]) {
        if (!b.residents[idKey] || !state.settlers.has(b.residents[idKey])) {
          b.residents[idKey] = null;
          b.residents[presKey] = false;
          const store = findNearestConnectedStorehouse(state, b.flagId, faction);
          if (store) {
            const fPath = findFlagPath(state, store.flagId, b.flagId, faction);
            if (fPath) {
              const resGender = takeHQAdult(state, faction, gender, 'resident');
              if (resGender) {
                const wps = expandFlagPathToWaypoints(state, fPath);
                wps.push({ x: b.x, y: b.y });
                const resSettler = spawnSettler(state, 'resident', faction, store.x, store.y, {
                  gender: resGender,
                  homeBuildingId: b.id,
                  targetBuildingId: b.id,
                  waypoints: wps,
                  state: 'walking_to_move_in',
                  exitDelay: reserveStorehouseExitDelay(state, store, 0.70),
                });
                b.residents[idKey] = resSettler.id;
              }
            }
          }
        }
      }
    }

    // E. Active building: order production inputs as soon as worker/residents are present OR on their way!
    const hasOccupants = b.workerPresent || b.workerId || (b.residents && (b.residents.maleId || b.residents.femaleId));
    if (!b.paused && def.inputs && hasOccupants) {
      const cap = def.maxStock || 6;
      const toolOrders = b.type === 'metalworks' ? (b.toolQueue ? b.toolQueue.length : 0) : null;
      for (const goodType of Object.keys(def.inputs)) {
        if (toolOrders !== null && toolOrders <= 0) continue; // Idle Toolsmith never hoards Iron/Planks!
        const weight = getGoodDistributionWeight(state, faction, goodType, b.type);
        if (weight <= 0) continue; // Stopped by player in Distribution menu!
        const targetStock =
          toolOrders !== null
            ? Math.min(cap, Math.min(4, toolOrders))
            : Math.min(cap, Math.max(1, Math.min(4, Math.ceil(weight * 0.85))));
        const have = (b.inputStock[goodType] || 0) + (b.inputOrdered[goodType] || 0);
        if (have < targetStock) {
          if (dispatchGoodFromStorehouse(state, goodType, b, faction)) {
            b.inputOrdered[goodType] = (b.inputOrdered[goodType] || 0) + 1;
          }
        }
      }
    }

    // F. Mines, Peasant Houses & Schools: order ready-to-eat food (Bread / Cooked Meal) respecting Food Distribution sliders!
    if (!b.paused && def.needsFood && !b.depleted && hasOccupants) {
      const foodWeight = getGoodDistributionWeight(state, faction, 'food', b.type);
      if (foodWeight > 0) {
        const targetFood = Math.max(1, Math.min(4, Math.ceil(foodWeight * 0.85)));
        const totalFood = FOOD_GOODS.reduce(
          (sum, fg) => sum + (b.inputStock[fg] || 0) + (b.inputOrdered[fg] || 0),
          0
        );
        if (totalFood < targetFood) {
          for (const fg of FOOD_GOODS) {
            if (dispatchGoodFromStorehouse(state, fg, b, faction)) {
              b.inputOrdered[fg] = (b.inputOrdered[fg] || 0) + 1;
              break;
            }
          }
        }
      }
    }

    // F2. Barbecue: order Raw Meat or Raw Fish to roast over Logs into Cooked Meals!
    if (!b.paused && def.needsRawProtein && hasOccupants) {
      const totalRaw = RAW_PROTEIN_GOODS.reduce(
        (sum, rg) => sum + (b.inputStock[rg] || 0) + (b.inputOrdered[rg] || 0),
        0
      );
      if (totalRaw < 4) {
        for (const rg of RAW_PROTEIN_GOODS) {
          if (dispatchGoodFromStorehouse(state, rg, b, faction)) {
            b.inputOrdered[rg] = (b.inputOrdered[rg] || 0) + 1;
            break;
          }
        }
      }
    }

    // G. Military buildings: garrison soldiers up to per-building targetSoldiers & deliver gold coins!
    if (def.isMilitary && b.type !== 'headquarters') {
      const hqReserve = faction === FACTION.PLAYER ? state.policies.military.hqReserveMin : 2;
      const desired =
        faction === FACTION.PLAYER
          ? Math.max(1, Math.min(def.maxSoldiers, b.targetSoldiers ?? 1))
          : Math.max(1, Math.round(def.maxSoldiers * 1.0));
      const currentAndIncoming = b.soldiers.length + (b.soldiersOrdered || 0);
      if (currentAndIncoming < desired && hq.soldiers.length > hqReserve) {
        const fPath = findFlagPath(state, hq.flagId, b.flagId, faction);
        if (fPath) {
          // Send a soldier from HQ to garrison
          const sol = hq.soldiers.pop();
          const wps = expandFlagPathToWaypoints(state, fPath);
          wps.push({ x: b.x, y: b.y });
          spawnSettler(state, 'soldier', faction, hq.x, hq.y, {
            homeBuildingId: b.id,
            targetBuildingId: b.id,
            waypoints: wps,
            state: 'walking_to_garrison',
            rank: sol.rank,
            hp: sol.hp,
            maxHp: sol.maxHp,
          });
          b.soldiersOrdered = (b.soldiersOrdered || 0) + 1;
        }
      }

      // Deliver Gold Coin if goldAllowed and at least one soldier can be promoted
      if (b.goldAllowed && b.soldiers.length > 0 && (b.goldOrdered || 0) < 1) {
        const canPromote = b.soldiers.some((s) => s.rank < SOLDIER_RANKS.length - 1);
        if (canPromote && dispatchGoodFromStorehouse(state, GOODS.GOLD, b, faction)) {
          b.goldOrdered = (b.goldOrdered || 0) + 1;
        }
      }
    }
  }

  // H. Re-check any unrouted or stale goods sitting on flags
  for (const flag of state.flags.values()) {
    if (flag.faction !== faction) continue;
    for (const good of flag.goods) {
      if (!good.destFlagId || !state.flags.has(good.destFlagId)) {
        routeGoodFromFlag(state, good, flag);
      } else if (good.destBuildingId && !state.buildings.has(good.destBuildingId)) {
        good.destBuildingId = null;
        routeGoodFromFlag(state, good, flag);
      }
    }
  }
}

export function getGoodDistributionWeight(state, faction, goodKey, buildingType) {
  if (faction !== FACTION.PLAYER || !state.policies) return 3;
  const dist = state.policies.distribution;
  const group = FOOD_GOODS.includes(goodKey) ? 'food' : goodKey;
  if (dist[group] && dist[group][buildingType] !== undefined) {
    return dist[group][buildingType];
  }
  return 3;
}

export function getBuildingDistributionWeight(state, bld) {
  if (bld.faction !== FACTION.PLAYER || !state.policies) return 3;
  if (bld.state === 'constructing') return 6;
  const dist = state.policies.distribution;
  let maxW = 3;
  for (const mapObj of Object.values(dist)) {
    if (mapObj[bld.type] !== undefined) {
      maxW = Math.max(maxW, mapObj[bld.type]);
    }
  }
  return maxW;
}

export function setAllMilitaryGold(state, faction, allowed) {
  for (const b of state.buildings.values()) {
    if (b.faction === faction && BUILDING_DEFS[b.type].isMilitary && b.type !== 'headquarters') {
      b.goldAllowed = allowed;
    }
  }
}

export function reserveStorehouseExitDelay(state, store, gapAfter = 0.85) {
  const now = state.time || 0;
  const readyAt = Math.max(now, store.nextExitTime || 0);
  const delay = readyAt - now;
  store.nextExitTime = readyAt + gapAfter;
  return delay;
}

export function dispatchRoadCarrier(state, road, isDonkey) {
  // Pack donkeys MUST come from real storehouse stock (HQ starts with 1; breed more in Donkey Farm!)
  const storeA = isDonkey
    ? findNearestConnectedStorehouse(state, road.flagA, road.faction, GOODS.DONKEY)
    : findNearestConnectedStorehouse(state, road.flagA, road.faction);
  const storeB = isDonkey
    ? findNearestConnectedStorehouse(state, road.flagB, road.faction, GOODS.DONKEY)
    : findNearestConnectedStorehouse(state, road.flagB, road.faction);

  const pathA = storeA ? findFlagPath(state, storeA.flagId, road.flagA, road.faction) : null;
  const pathB = storeB ? findFlagPath(state, storeB.flagId, road.flagB, road.faction) : null;
  if (!pathA && !pathB) return false;

  // Enter the new road from whichever endpoint (flagA or flagB) is CLOSER to the storehouse!
  // This prevents carriers from walking all the way across the new road to the far flag and back.
  let startAtA = true;
  if (pathA && pathB) {
    startAtA = pathA.length <= pathB.length;
  } else if (pathB) {
    startAtA = false;
  }

  const store = startAtA ? storeA : storeB;
  const fPath = startAtA ? pathA : pathB;
  if (!store || !fPath) return false;

  let carrierGender = 'male';
  if (isDonkey) {
    if ((store.storeStock[GOODS.DONKEY] || 0) <= 0) return false;
    store.storeStock[GOODS.DONKEY]--;
  } else {
    carrierGender = takeHQAdult(state, road.faction, null, 'carrier');
    if (!carrierGender) return false;
  }

  const wps = expandFlagPathToWaypoints(state, fPath);

  // Walk directly from the closer flag to the exact midpoint between the two flags and stop there!
  const oriented = startAtA ? road.path : [...road.path].reverse();
  const len = oriented.length;
  if (len === 2) {
    // 1-step road: stand dead-center halfway between the two flags
    wps.push({
      x: (oriented[0].x + oriented[1].x) * 0.5,
      y: (oriented[0].y + oriented[1].y) * 0.5,
    });
  } else {
    const midIdx = Math.floor((len - 1) / 2);
    for (let k = 1; k <= midIdx; k++) {
      wps.push({ x: oriented[k].x, y: oriented[k].y });
    }
    if ((len - 1) % 2 === 1 && midIdx + 1 < len) {
      wps.push({
        x: (oriented[midIdx].x + oriented[midIdx + 1].x) * 0.5,
        y: (oriented[midIdx].y + oriented[midIdx + 1].y) * 0.5,
      });
    }
  }

  const carrier = spawnSettler(state, isDonkey ? 'donkey' : 'carrier', road.faction, store.x, store.y, {
    gender: carrierGender,
    homeBuildingId: store.id,
    roadId: road.id,
    waypoints: wps,
    state: 'walking_to_road',
    returningToMid: false,
    speed: isDonkey ? 2.45 : 1.9,
    exitDelay: reserveStorehouseExitDelay(state, store, 0.75),
  });
  if (isDonkey) road.donkeyId = carrier.id;
  else road.carrierId = carrier.id;
  return true;
}

export function dispatchGoodFromStorehouse(state, goodType, targetBuilding, faction) {
  const store = findNearestConnectedStorehouse(state, targetBuilding.flagId, faction, goodType);
  if (!store) return false;
  const storeFlag = state.flags.get(store.flagId);
  if (!storeFlag || storeFlag.goods.length >= 8) return false;

  // If target shares a flag (impossible) or connected via flag path:
  const fPath = findFlagPath(state, store.flagId, targetBuilding.flagId, faction);
  if (!fPath) return false;

  store.storeStock[goodType]--;
  const item = {
    id: allocId(state),
    type: goodType,
    destBuildingId: targetBuilding.id,
    destFlagId: targetBuilding.flagId,
    reservedByCarrierId: null,
  };
  storeFlag.goods.push(item);
  return true;
}

export function routeGoodFromFlag(state, good, currentFlag) {
  const faction = currentFlag.faction;

  // 1. Try to find a connected building actively needing this good!
  let bestTarget = null;
  let bestCost = Infinity;

  for (const b of state.buildings.values()) {
    if (b.faction !== faction || b.id === currentFlag.buildingId) continue;
    const def = BUILDING_DEFS[b.type];
    let needs = false;

    if (b.state === 'constructing') {
      const rem = (def.cost[good.type] || 0) - (b.buildCostDelivered[good.type] || 0) - (b.buildCostOrdered[good.type] || 0);
      if (rem > 0) needs = true;
    } else if (!b.paused && (b.workerPresent || b.workerId || (b.residents && (b.residents.maleId || b.residents.femaleId)))) {
      if (def.inputs && def.inputs[good.type]) {
        const w = getGoodDistributionWeight(state, faction, good.type, b.type);
        const have = (b.inputStock[good.type] || 0) + (b.inputOrdered[good.type] || 0);
        const maxNeed = b.type === 'metalworks' ? Math.min(4, b.toolQueue ? b.toolQueue.length : 0) : 4;
        if (w > 0 && have < maxNeed) needs = true;
      } else if (def.needsFood && !b.depleted && FOOD_GOODS.includes(good.type)) {
        const w = getGoodDistributionWeight(state, faction, 'food', b.type);
        const totalFood = FOOD_GOODS.reduce((s, fg) => s + (b.inputStock[fg] || 0) + (b.inputOrdered[fg] || 0), 0);
        if (w > 0 && totalFood < 4) needs = true;
      } else if (def.needsRawProtein && RAW_PROTEIN_GOODS.includes(good.type)) {
        const totalRaw = RAW_PROTEIN_GOODS.reduce((s, rg) => s + (b.inputStock[rg] || 0) + (b.inputOrdered[rg] || 0), 0);
        if (totalRaw < 4) needs = true;
      }
    } else if (def.isMilitary && b.type !== 'headquarters' && good.type === GOODS.GOLD && b.goldAllowed) {
      if ((b.goldOrdered || 0) < 1 && b.soldiers.some((s) => s.rank < SOLDIER_RANKS.length - 1)) {
        needs = true;
      }
    }

    if (needs) {
      const p = findFlagPath(state, currentFlag.id, b.flagId, faction);
      if (p && p.cost < bestCost) {
        bestCost = p.cost;
        bestTarget = b;
      }
    }
  }

  if (bestTarget) {
    good.destBuildingId = bestTarget.id;
    good.destFlagId = bestTarget.flagId;
    if (bestTarget.state === 'constructing') {
      bestTarget.buildCostOrdered[good.type] = (bestTarget.buildCostOrdered[good.type] || 0) + 1;
    } else if (good.type === GOODS.GOLD && BUILDING_DEFS[bestTarget.type].isMilitary) {
      bestTarget.goldOrdered = (bestTarget.goldOrdered || 0) + 1;
    } else {
      bestTarget.inputOrdered[good.type] = (bestTarget.inputOrdered[good.type] || 0) + 1;
    }
    return;
  }

  // 2. Otherwise send to nearest connected Storehouse / HQ
  const store = findNearestConnectedStorehouse(state, currentFlag.id, faction);
  if (store) {
    good.destBuildingId = store.id;
    good.destFlagId = store.flagId;
  } else {
    good.destBuildingId = null;
    good.destFlagId = null;
  }
}

export function rerouteOrphanedGoods(state, faction) {
  for (const flag of state.flags.values()) {
    if (flag.faction !== faction) continue;
    for (const good of flag.goods) {
      good.reservedByCarrierId = null;
      if (!good.destFlagId || !findFlagPath(state, flag.id, good.destFlagId, faction)) {
        good.destBuildingId = null;
        good.destFlagId = null;
        routeGoodFromFlag(state, good, flag);
      }
    }
  }
}

export function deliverGoodToBuilding(state, good, bld) {
  const def = BUILDING_DEFS[bld.type];
  state.stats.deliveries[bld.faction]++;

  if (bld.storeStock && bld.state === 'active') {
    bld.storeStock[good.type] = (bld.storeStock[good.type] || 0) + 1;
    return;
  }
  if (bld.state === 'constructing') {
    bld.buildCostDelivered[good.type] = (bld.buildCostDelivered[good.type] || 0) + 1;
    bld.buildCostOrdered[good.type] = Math.max(0, (bld.buildCostOrdered[good.type] || 0) - 1);
    return;
  }
  if (def.isMilitary && good.type === GOODS.GOLD) {
    bld.goldOrdered = Math.max(0, (bld.goldOrdered || 0) - 1);
    // Promote lowest-rank soldier!
    let lowest = null;
    for (const s of bld.soldiers) {
      if (s.rank < SOLDIER_RANKS.length - 1 && (!lowest || s.rank < lowest.rank)) {
        lowest = s;
      }
    }
    if (lowest) {
      lowest.rank++;
      const rInfo = SOLDIER_RANKS[lowest.rank];
      lowest.maxHp = rInfo.hp;
      lowest.hp = rInfo.hp;
      addEffect(state, 'promote', bld.x, bld.y, { text: `★ ${rInfo.name}!`, color: '#ffd94a' });
      if (bld.faction === FACTION.PLAYER) {
        emitSound(state, 'promote', bld.x, bld.y);
      }
    }
    return;
  }

  // Regular production / mine food / barbecue protein input
  const acceptsGood =
    (def.inputs && def.inputs[good.type]) ||
    (def.needsFood && FOOD_GOODS.includes(good.type)) ||
    (def.needsRawProtein && RAW_PROTEIN_GOODS.includes(good.type));
  if (!acceptsGood) {
    // Building finished construction or no longer accepts this good — bounce it onto its flag toward HQ!
    const bFlag = state.flags.get(bld.flagId);
    if (bFlag) {
      good.destBuildingId = null;
      good.destFlagId = null;
      bFlag.goods.push(good);
      routeGoodFromFlag(state, good, bFlag);
    }
    return;
  }

  bld.inputStock[good.type] = (bld.inputStock[good.type] || 0) + 1;
  bld.inputOrdered[good.type] = Math.max(0, (bld.inputOrdered[good.type] || 0) - 1);
}
