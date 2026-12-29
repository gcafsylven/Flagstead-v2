// Settler movement, arrival handlers, housing/children/school lifecycle, and idle carriers.

import { BUILDING_DEFS, FACTION, GOODS, ROLE_TOOL_MAP, getNeighbors, getWorkFrameIdx, gridDist } from '../constants.js';
import { isWaterTerrain } from '../mapGen.js';
import { expandFlagPathToWaypoints, findFlagPath, findGridPath } from '../pathfinding.js';
import { findWildlifeById, getBuildingDoorPoint, produceOutputOnFlag, sendHunterBackToHut } from './buildings.js';
import { checkStartDuel, updateCombatDuel } from './combat.js';
import { deliverGoodToBuilding, routeGoodFromFlag } from './logistics.js';
import { continueScouting, finishOutdoorWork, finishProspectStep, moveGeologistToNextSpot } from './outdoorWork.js';
import { findHQ, returnHQAdult, sendSettlerHome, setSettlerPath, updateSettlerHeading } from './shared.js';
import { addEffect, emitSound, pushNotification } from './state.js';

export function updateSettlers(state, dt) {
  for (const s of [...state.settlers.values()]) {
    if (s.exitDelay > 0) {
      s.exitDelay = Math.max(0, s.exitDelay - dt);
      continue;
    }
    s.animTime += dt;
    if (s.hitFlash > 0) s.hitFlash = Math.max(0, s.hitFlash - dt);
    if (s.emoteTimer > 0) {
      s.emoteTimer = Math.max(0, s.emoteTimer - dt);
      if (s.emoteTimer <= 0) s.emote = null;
    }

    // Frequent charming villager & kid singing, humming, giggles & expressive mood bubbles!
    if (s.role !== 'donkey' && s.state !== 'inside_building' && s.state !== 'child_studying') {
      s.voiceCooldown = (s.voiceCooldown ?? 5) - dt;
      if (s.voiceCooldown <= 0) {
        s.voiceCooldown = s.role === 'child' ? 4.5 + Math.random() * 6.5 : 8.5 + Math.random() * 12.0;
        if (Math.random() < 0.78) {
          if (s.role === 'child') {
            const sing = Math.random() < 0.62;
            s.emote = sing ? '♫' : (Math.random() < 0.5 ? '♪' : '♥');
            s.emoteTimer = 2.6;
          } else if (s.state === 'outdoor_working' || s.state === 'building') {
            const whistleWork = Math.random() < 0.22;
            s.emote = whistleWork ? '♪' : '⚒';
            s.emoteTimer = 2.1;
            if (whistleWork) {
              emitSound(state, 'whistle', s.x, s.y, true);
            }
          } else if (s.state === 'fighting') {
            s.emote = '!';
            s.emoteTimer = 1.4;
          } else {
            const whistle = Math.random() < 0.22;
            s.emote = whistle ? '♪' : '💬';
            s.emoteTimer = 2.4;
            if (whistle) {
              emitSound(state, 'whistle', s.x, s.y, true);
            }
          }
        }
      }
    }

    // Playful child timer ticks while running around the garden (even while mid-skip!)
    if (s.state === 'child_playing') {
      s.playTimer = (s.playTimer ?? 24) - dt;
      if (s.playTimer <= 0) {
        s.state = 'child_waiting_school';
        s.schoolSearchTimer = 0;
      }
    } else if (s.state === 'child_waiting_school') {
      s.schoolSearchTimer = (s.schoolSearchTimer || 0) - dt;
      if (s.schoolSearchTimer <= 0) {
        s.schoolSearchTimer = 1.6;
        if (trySendChildToSchool(state, s)) continue;
      }
    }

    // If a carrier is walking back to the middle of its own road and a new good arrived on either flag, turn around immediately!
    if (s.state === 'walking_to_road' && s.returningToMid) {
      if (updateIdleCarrier(state, s)) {
        s.returningToMid = false;
      }
    }

    // 1. Movement along waypoints (carry remainder distance smoothly across vertices — zero stuttering!)
    if (s.waypoints && s.waypointIdx < s.waypoints.length) {
      let remDist = s.speed * dt;
      let moveWx = 0;
      let moveWy = 0;
      let guard = 0;
      while (remDist > 1e-6 && s.waypoints && s.waypointIdx < s.waypoints.length && guard++ < 8) {
        const oldX = s.x;
        const oldY = s.y;
        const segDx = s.toX - s.fromX;
        const segDy = s.toY - s.fromY;
        const dist = Math.hypot(segDx, segDy);
        const segRem = dist > 0.001 ? dist * (1 - s.progress) : 0;

        if (dist <= 0.001 || remDist >= segRem) {
          s.x = s.toX;
          s.y = s.toY;
          moveWx += (s.x - oldX) * 56;
          moveWy += (s.y - oldY) * 30;
          remDist = Math.max(0, remDist - segRem);
          s.waypointIdx++;
          if (s.waypointIdx < s.waypoints.length) {
            s.fromX = s.x;
            s.fromY = s.y;
            s.toX = s.waypoints[s.waypointIdx].x;
            s.toY = s.waypoints[s.waypointIdx].y;
            s.progress = 0;
            updateSettlerHeading(s, s.toX - s.fromX, s.toY - s.fromY);
          } else {
            s.progress = 1;
            s.waypoints = [];
            s.waypointIdx = 0;
            remDist = 0;
            onSettlerArrived(state, s);
            break;
          }
        } else {
          s.progress += remDist / dist;
          s.x = s.fromX + segDx * s.progress;
          s.y = s.fromY + segDy * s.progress;
          moveWx += (s.x - oldX) * 56;
          moveWy += (s.y - oldY) * 30;
          remDist = 0;
          updateSettlerHeading(s, segDx, segDy);
        }
      }

      // Accumulate true screen-space world pixels traveled so footsteps lock 1:1 to ground speed!
      s.walkDist = (s.walkDist || 0) + Math.hypot(moveWx, moveWy);

      // Live bow-range check while Hunter stalks a moving wild deer or rabbit!
      if (s.state === 'hunter_stalking') {
        const animal = findWildlifeById(state, s.targetAnimalId);
        if (!animal) {
          sendHunterBackToHut(state, s);
          continue;
        }
        const dAnim = gridDist(s.x, s.y, animal.x, animal.y);
        if (animal.state !== 'fallen' && dAnim <= 2.65) {
          s.waypoints = [];
          s.waypointIdx = 0;
          s.progress = 1;
          updateSettlerHeading(s, animal.x - s.x, animal.y - s.y);
          s.state = 'hunter_aiming';
          s.actionTimer = 1.15;
          continue;
        }
      }

      if ((s.role === 'scout' || s.role === 'soldier' || s.role === 'geologist') && s.faction === FACTION.PLAYER) {
        state.visionDirty = true;
      }
      continue;
    }

    // 2. Stationary / action states
    if (s.state === 'carrier_idle') {
      updateIdleCarrier(state, s);
    } else if (s.state === 'hunter_aiming') {
      const animal = findWildlifeById(state, s.targetAnimalId);
      if (!animal || animal.state === 'fallen') {
        if (animal && animal.state === 'fallen') {
          const p = findGridPath(state, Math.round(s.x), Math.round(s.y), Math.round(animal.x), Math.round(animal.y), {
            maxNodes: 100,
            allowEnemy: false,
            faction: s.faction,
          });
          setSettlerPath(s, p || [{ x: animal.x, y: animal.y }]);
          s.state = 'hunter_walking_to_carcass';
        } else {
          sendHunterBackToHut(state, s);
        }
        continue;
      }
      updateSettlerHeading(s, animal.x - s.x, animal.y - s.y);
      s.actionTimer -= dt;
      if (s.actionTimer <= 0) {
        emitSound(state, 'bow_shot', s.x, s.y, true);
        addEffect(state, 'arrow', s.x, s.y, { toX: animal.x, toY: animal.y, duration: 0.24 });
        animal.state = 'fallen';
        animal.fallenTimer = 20.0;
        animal.huntedBy = s.id;

        const p = findGridPath(state, Math.round(s.x), Math.round(s.y), Math.round(animal.x), Math.round(animal.y), {
          maxNodes: 120,
          allowEnemy: false,
          faction: s.faction,
        });
        setSettlerPath(s, p || [{ x: animal.x, y: animal.y }]);
        s.state = 'hunter_walking_to_carcass';
      }
    } else if (s.state === 'hunter_dressing') {
      s.actionTimer -= dt;
      if (s.actionTimer <= 0) {
        const idx = state.wildlife ? state.wildlife.findIndex((a) => a.id === s.targetAnimalId) : -1;
        if (idx !== -1) {
          state.wildlife.splice(idx, 1);
        }
        s.targetAnimalId = null;
        s.carrying = { type: GOODS.MEAT };
        addEffect(state, 'spark', s.x, s.y, { color: '#d95b5b', duration: 0.45 });
        sendHunterBackToHut(state, s);
      }
    } else if (s.state === 'outdoor_working') {
      s.actionTimer -= dt;
      if (s.workSub === 'chop' || s.workSub === 'quarry' || s.workSub === 'till') {
        const workKind = s.workSub === 'chop' ? 'chop' : 'mine';
        const curFrame = getWorkFrameIdx(state.time, s.id, workKind, 6);
        // Fire woodcutter chop / quarry pickaxe / till sound strictly on visual impact frame 4!
        if (s.lastWorkFrame !== 4 && curFrame === 4) {
          if (s.workSub === 'chop') {
            emitSound(state, 'chop', s.x, s.y, true);
            addEffect(state, 'spark', s.x, s.y, { color: '#c48647', duration: 0.35 });
          } else if (s.workSub === 'quarry') {
            emitSound(state, 'pickaxe', s.x, s.y, true);
            addEffect(state, 'spark', s.x, s.y, { color: '#d0d7de', duration: 0.35 });
          } else {
            emitSound(state, 'till', s.x, s.y, true);
            addEffect(state, 'spark', s.x, s.y, { color: '#876038', duration: 0.38 });
          }
        }
        s.lastWorkFrame = curFrame;
      } else {
        s.lastWorkFrame = -1;
        s.foleyTick = (s.foleyTick || 0) - dt;
        if (s.foleyTick <= 0) {
          s.foleyTick = s.workSub === 'saw' ? 0.62 : 0.75;
          if (s.workSub === 'water_sow') {
            emitSound(state, 'water_pour', s.x, s.y, true);
            addEffect(state, 'spark', s.x, s.y, { color: '#6ec8ff', duration: 0.42 });
          } else if (s.workSub === 'fish') {
            emitSound(state, 'splash', s.x, s.y, true);
          } else if (s.workSub === 'saw') {
            emitSound(state, 'saw', s.x, s.y, true);
            addEffect(state, 'spark', s.x, s.y, { color: '#d6a96a', duration: 0.34 });
          } else if (s.workSub === 'draw_water') {
            emitSound(state, 'splash', s.x, s.y, true);
          }
        }
      }
      if (s.actionTimer <= 0) {
        s.lastWorkFrame = -1;
        finishOutdoorWork(state, s);
      }
    } else if (s.state === 'prospecting') {
      s.actionTimer -= dt;
      const curFrame = getWorkFrameIdx(state.time, s.id, 'mine', 6);
      if (s.lastWorkFrame !== 4 && curFrame === 4) {
        emitSound(state, 'pickaxe', s.x, s.y, true);
        addEffect(state, 'spark', s.x, s.y, { color: '#d0d7de', duration: 0.32 });
      }
      s.lastWorkFrame = curFrame;
      if (s.actionTimer <= 0) {
        s.lastWorkFrame = -1;
        finishProspectStep(state, s);
      }
    } else {
      if (s.state !== 'building') s.lastWorkFrame = -1;
      if (s.state === 'scouting_pause') {
        s.actionTimer -= dt;
        if (s.actionTimer <= 0) {
          continueScouting(state, s);
        }
      } else if (s.state === 'child_playing' || s.state === 'child_waiting_school') {
        const home = state.buildings.get(s.homeBuildingId);
        if (!home || home.state !== 'active') {
          sendSettlerHome(state, s);
          continue;
        }
        s.actionTimer -= dt;
        if (s.actionTimer <= 0) {
          s.actionTimer = 1.3 + Math.random() * 2.1;
          // Skip playfully around the cottage garden yard!
          const ang = Math.random() * Math.PI * 2;
          const dist = 0.35 + Math.random() * 0.72;
          const gx = home.x + 0.32 + Math.cos(ang) * dist;
          const gy = home.y + 0.38 + Math.sin(ang) * dist * 0.85;
          setSettlerPath(s, [{ x: gx, y: gy }]);
        }
      } else if (s.state === 'fighting') {
        updateCombatDuel(state, s, dt);
      } else if (s.state === 'waiting_to_fight') {
        checkStartDuel(state, s);
      }
    }
  }
}

export function trySendChildToSchool(state, child) {
  const house = state.buildings.get(child.homeBuildingId);
  if (!house) return false;
  let bestSchool = null;
  let bestPath = null;
  let bestCost = Infinity;
  for (const b of state.buildings.values()) {
    if (b.faction !== child.faction || b.type !== 'school' || b.state !== 'active' || b.paused || !b.workerPresent) continue;
    const def = BUILDING_DEFS[b.type];
    b.students = (b.students || []).filter((st) => state.settlers.has(st.settlerId));
    if (b.students.length >= (def.maxStudents || 4)) continue;
    const fPath = findFlagPath(state, house.flagId, b.flagId, child.faction);
    if (fPath && fPath.cost < bestCost) {
      bestCost = fPath.cost;
      bestSchool = b;
      bestPath = fPath;
    }
  }
  if (!bestSchool || !bestPath) return false;

  if (Array.isArray(house.childrenIds)) {
    const ci = house.childrenIds.indexOf(child.id);
    if (ci !== -1) house.childrenIds.splice(ci, 1);
  }
  bestSchool.students.push({
    settlerId: child.id,
    gender: child.gender,
    studyTimer: 0,
    foodEaten: 0,
    arrived: false,
  });
  child.schoolBuildingId = bestSchool.id;
  child.state = 'child_going_school';
  child.emote = '📚';
  child.emoteTimer = 3.2;
  const wps = expandFlagPathToWaypoints(state, bestPath);
  wps.push({ x: bestSchool.x, y: bestSchool.y });
  setSettlerPath(child, wps);
  return true;
}

export function onSettlerArrived(state, s) {
  // Returning to HQ
  if (s.state === 'returning_home') {
    const hq = findHQ(state, s.faction);
    if (hq) {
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
    }
    state.settlers.delete(s.id);
    return;
  }

  // Newly graduated adult villager moving into Headquarters!
  if (s.state === 'graduated_to_hq') {
    const hq = findHQ(state, s.faction);
    if (hq) {
      if (!hq.adults) hq.adults = { male: 14, female: 14 };
      const gKey = s.gender === 'female' ? 'female' : 'male';
      hq.adults[gKey] = (hq.adults[gKey] || 0) + 1;
      state.stats.graduated = state.stats.graduated || { [FACTION.PLAYER]: 0, [FACTION.AI]: 0 };
      state.stats.graduated[s.faction] = (state.stats.graduated[s.faction] || 0) + 1;
      addEffect(state, 'promote', hq.x, hq.y, { text: '+1 Settler in HQ!', color: '#7ee88a' });
    }
    state.settlers.delete(s.id);
    return;
  }

  // Male or Female peasant resident moving into a Peasant House!
  if (s.state === 'walking_to_move_in') {
    const house = state.buildings.get(s.homeBuildingId);
    if (!house || house.state !== 'active' || !house.residents) {
      sendSettlerHome(state, s);
      return;
    }
    if (s.gender === 'male') house.residents.malePresent = true;
    else house.residents.femalePresent = true;
    s.x = house.x;
    s.y = house.y;
    s.state = 'inside_building';
    if (house.residents.malePresent && house.residents.femalePresent) {
      addEffect(state, 'promote', house.x, house.y, { text: 'Family Home!', color: '#ffd980' });
    }
    return;
  }

  // Child arriving at Village School to begin education!
  if (s.state === 'child_going_school') {
    const school = state.buildings.get(s.schoolBuildingId);
    if (!school || school.state !== 'active' || !Array.isArray(school.students)) {
      sendSettlerHome(state, s);
      return;
    }
    const entry = school.students.find((st) => st.settlerId === s.id);
    if (!entry) {
      sendSettlerHome(state, s);
      return;
    }
    entry.arrived = true;
    s.x = school.x;
    s.y = school.y;
    s.state = 'child_studying';
    return;
  }

  // Carrier / Donkey reaching assigned road
  if (s.state === 'walking_to_road') {
    const road = state.roads.get(s.roadId);
    if (!road) {
      sendSettlerHome(state, s);
      return;
    }
    // When a Pack Donkey arrives on its road, relieve & send home the human carrier (frees +1 adult worker!)
    if (s.role === 'donkey' && road.carrierId && road.carrierId !== s.id) {
      const oldHuman = state.settlers.get(road.carrierId);
      road.carrierId = null;
      if (oldHuman) {
        for (const f of state.flags.values()) {
          if (f.faction !== road.faction) continue;
          for (const g of f.goods) {
            if (g.reservedByCarrierId === oldHuman.id) g.reservedByCarrierId = null;
          }
        }
        if (oldHuman.carrying) {
          const dropF = state.flags.get(road.flagA) || state.flags.get(road.flagB);
          if (dropF) dropF.goods.push(oldHuman.carrying);
          oldHuman.carrying = null;
        }
        oldHuman.roadId = null;
        sendSettlerHome(state, oldHuman);
      }
    }
    s.returningToMid = false;
    s.state = 'carrier_idle';
    updateIdleCarrier(state, s);
    return;
  }

  // Carrier / Donkey arriving at flag to pick up reserved good(s) (Donkey carries up to 2 at once!)
  if (s.state === 'carrier_pickup') {
    const road = state.roads.get(s.roadId);
    if (!road) { sendSettlerHome(state, s); return; }
    const srcFlag = state.flags.get(s.pickupFlagId);
    const dstFlag = state.flags.get(s.dropoffFlagId);
    if (!srcFlag || !dstFlag) {
      s.state = 'carrier_idle';
      return;
    }
    const maxCarry = s.role === 'donkey' ? 2 : 1;
    const picked = [];
    for (let gi = srcFlag.goods.length - 1; gi >= 0 && picked.length < maxCarry; gi--) {
      if (srcFlag.goods[gi].reservedByCarrierId === s.id) {
        const [good] = srcFlag.goods.splice(gi, 1);
        good.reservedByCarrierId = null;
        picked.push(good);
      }
    }
    if (!picked.length) {
      s.state = 'carrier_idle';
      return;
    }
    s.carrying = picked[0];
    s.carryingExtra = picked[1] || null;
    s.state = 'carrier_deliver';
    road.trafficCount = (road.trafficCount || 0) + 0.35 * picked.length;

    const pts = road.flagA === srcFlag.id ? road.path : [...road.path].reverse();
    setSettlerPath(s, pts);
    return;
  }

  // Carrier / Donkey arriving at destination flag with good(s)
  if (s.state === 'carrier_deliver') {
    const road = state.roads.get(s.roadId);
    const dstFlag = state.flags.get(s.dropoffFlagId);
    const carried = [s.carrying, s.carryingExtra].filter(Boolean);
    s.carrying = null;
    s.carryingExtra = null;

    if (carried.length && dstFlag) {
      if (road) {
        road.trafficCount = (road.trafficCount || 0) + carried.length;
        if (!road.isUpgraded && road.trafficCount >= 135) {
          road.isUpgraded = true;
          addEffect(state, 'promote', dstFlag.x, dstFlag.y, { text: 'Stone Road!', color: '#e6d8b5' });
        }
      }

      // Separate goods destined for dstFlag's attached building vs relay goods!
      const doorGoods = [];
      for (const good of carried) {
        if (dstFlag.id === good.destFlagId && good.destBuildingId && state.buildings.has(good.destBuildingId)) {
          doorGoods.push(good);
        } else {
          dstFlag.goods.push(good);
          if (dstFlag.id === good.destFlagId) routeGoodFromFlag(state, good, dstFlag);
        }
      }

      if (doorGoods.length > 0) {
        const targetBld = state.buildings.get(doorGoods[0].destBuildingId);
        if (targetBld) {
          s.carrying = doorGoods[0];
          s.carryingExtra = doorGoods[1] || null;
          s.deliverBuildingId = targetBld.id;
          s.state = 'carrier_entering_building';
          setSettlerPath(s, [getBuildingDoorPoint(state, targetBld)]);
          return;
        }
      }
    }

    resumeCarrierAfterDelivery(state, s, road, dstFlag);
    return;
  }

  // Carrier / Donkey reaches building door -> deliver good(s) & walk back out to the flag
  if (s.state === 'carrier_entering_building') {
    const targetBld = state.buildings.get(s.deliverBuildingId);
    const dstFlag = state.flags.get(s.dropoffFlagId);
    const carried = [s.carrying, s.carryingExtra].filter(Boolean);
    s.carrying = null;
    s.carryingExtra = null;
    s.deliverBuildingId = null;
    for (const good of carried) {
      if (targetBld && good.destBuildingId === targetBld.id) {
        deliverGoodToBuilding(state, good, targetBld);
      } else if (good.destBuildingId && state.buildings.has(good.destBuildingId)) {
        deliverGoodToBuilding(state, good, state.buildings.get(good.destBuildingId));
      } else if (dstFlag) {
        dstFlag.goods.push(good);
        routeGoodFromFlag(state, good, dstFlag);
      }
    }
    if (dstFlag) {
      s.state = 'carrier_exiting_building';
      setSettlerPath(s, [{ x: dstFlag.x, y: dstFlag.y }]);
    } else {
      resumeCarrierAfterDelivery(state, s, state.roads.get(s.roadId), null);
    }
    return;
  }

  if (s.state === 'carrier_exiting_building') {
    resumeCarrierAfterDelivery(state, s, state.roads.get(s.roadId), state.flags.get(s.dropoffFlagId));
    return;
  }

  // Builder arriving at construction site
  if (s.state === 'walking_to_build') {
    const bld = state.buildings.get(s.targetBuildingId);
    if (!bld || bld.state !== 'constructing') {
      sendSettlerHome(state, s);
      return;
    }
    s.buildSpotIdx = 0;
    s.buildSpotTimer = 2.4;
    s.state = 'building';
    updateSettlerHeading(s, bld.x - s.x, bld.y - s.y);
    return;
  }

  if (s.state === 'building_reposition') {
    const bld = state.buildings.get(s.targetBuildingId);
    if (!bld || bld.state !== 'constructing') {
      sendSettlerHome(state, s);
      return;
    }
    s.state = 'building';
    updateSettlerHeading(s, bld.x - s.x, bld.y - s.y);
    return;
  }

  // Worker arriving to occupy building
  if (s.state === 'walking_to_occupy') {
    const bld = state.buildings.get(s.homeBuildingId);
    if (!bld || bld.state !== 'active') {
      sendSettlerHome(state, s);
      return;
    }
    bld.workerPresent = true;
    s.state = 'inside_building';
    return;
  }

  // Soldier arriving to garrison military building
  if (s.state === 'walking_to_garrison') {
    const bld = state.buildings.get(s.targetBuildingId);
    if (!bld || bld.state !== 'active' || bld.faction !== s.faction) {
      sendSettlerHome(state, s);
      return;
    }
    const wasEmpty = bld.soldiers.length === 0;
    bld.soldiersOrdered = Math.max(0, (bld.soldiersOrdered || 0) - 1);
    bld.soldiers.push({ rank: s.rank, hp: s.hp, maxHp: s.maxHp });
    state.settlers.delete(s.id);
    if (wasEmpty) {
      state.bordersDirty = true;
      state.visionDirty = true;
      if (bld.faction === FACTION.PLAYER) {
        pushNotification(state, `${BUILDING_DEFS[bld.type].name} garrisoned! Territory expanded.`, 'success', bld.x, bld.y);
      }
    }
    return;
  }

  // Hunter stalking or walking up to fallen quarry
  if (s.state === 'hunter_stalking') {
    const animal = findWildlifeById(state, s.targetAnimalId);
    if (!animal) {
      sendHunterBackToHut(state, s);
      return;
    }
    const dAnim = gridDist(s.x, s.y, animal.x, animal.y);
    if (animal.state === 'fallen') {
      const p = findGridPath(state, Math.round(s.x), Math.round(s.y), Math.round(animal.x), Math.round(animal.y), {
        maxNodes: 120,
        allowEnemy: false,
        faction: s.faction,
      });
      setSettlerPath(s, p || [{ x: animal.x, y: animal.y }]);
      s.state = 'hunter_walking_to_carcass';
      return;
    }
    if (dAnim <= 2.85) {
      updateSettlerHeading(s, animal.x - s.x, animal.y - s.y);
      s.state = 'hunter_aiming';
      s.actionTimer = 1.15;
      return;
    }
    if ((s.chaseSteps || 0) < 4) {
      s.chaseSteps = (s.chaseSteps || 0) + 1;
      const p = findGridPath(state, Math.round(s.x), Math.round(s.y), Math.round(animal.x), Math.round(animal.y), {
        maxNodes: 300,
        allowEnemy: false,
        faction: s.faction,
      });
      if (p) {
        setSettlerPath(s, p);
        return;
      }
    }
    sendHunterBackToHut(state, s);
    return;
  }

  if (s.state === 'hunter_walking_to_carcass') {
    const animal = findWildlifeById(state, s.targetAnimalId);
    if (!animal) {
      sendHunterBackToHut(state, s);
      return;
    }
    s.x = animal.x;
    s.y = animal.y;
    s.state = 'hunter_dressing';
    s.actionTimer = 0.95;
    return;
  }

  // Outdoor worker arriving at tree/rock/wheat/shore
  if (s.state === 'outdoor_going') {
    if (s.workSub === 'fish') {
      // Orient fisher directly toward the target water shoal (or fallback adjacent water tile) so the rod casts over water!
      const gx = Math.round(s.x);
      const gy = Math.round(s.y);
      let wx = null;
      let wy = null;
      if (s.fishWaterIdx >= 0 && isWaterTerrain(state.map.terrain[s.fishWaterIdx])) {
        wx = s.fishWaterIdx % state.map.width;
        wy = Math.floor(s.fishWaterIdx / state.map.width);
      } else {
        const nbs = getNeighbors(gx, gy, state.map.width, state.map.height);
        const waterNb = nbs.find((nb) => isWaterTerrain(state.map.terrain[state.map.idx(nb.x, nb.y)]));
        if (waterNb) {
          wx = waterNb.x;
          wy = waterNb.y;
        }
      }
      if (wx !== null && wy !== null) {
        updateSettlerHeading(s, wx - gx, wy - gy);
      }
    } else if (s.workSub === 'chop' || s.workSub === 'quarry') {
      // Consistent 3/4 right-facing stance into the tree trunk or granite boulder!
      s.moveAngle = 0;
    } else if (s.workSub === 'saw') {
      const bld = state.buildings.get(s.homeBuildingId);
      if (bld) updateSettlerHeading(s, (bld.x + 0.35) - s.x, (bld.y + 0.38) - s.y);
      s.state = 'outdoor_working';
      s.actionTimer = 3.8;
      return;
    } else if (s.workSub === 'draw_water') {
      const bld = state.buildings.get(s.homeBuildingId);
      if (bld) updateSettlerHeading(s, (bld.x + 0.25) - s.x, (bld.y + 0.15) - s.y);
      s.state = 'outdoor_working';
      s.actionTimer = 3.2;
      return;
    }
    s.state = 'outdoor_working';
    s.actionTimer = 2.6;
    return;
  }

  // Outdoor worker returning to building with gathered good -> drop at flag, then walk all the way to the door!
  if (s.state === 'outdoor_returning') {
    const bld = state.buildings.get(s.homeBuildingId);
    if (!bld) {
      sendSettlerHome(state, s);
      return;
    }
    if (s.carrying) {
      produceOutputOnFlag(state, bld, s.carrying.type);
      s.carrying = null;
    }
    s.state = 'entering_building';
    setSettlerPath(s, [getBuildingDoorPoint(state, bld)]);
    return;
  }

  // Worker has walked all the way inside the front door
  if (s.state === 'entering_building') {
    const bld = state.buildings.get(s.homeBuildingId);
    if (!bld) {
      sendSettlerHome(state, s);
      return;
    }
    bld.workTimer = 0; // Rest inside for the full dutyCooldown before stepping out again!
    s.x = bld.x;
    s.y = bld.y;
    s.state = 'inside_building';
    return;
  }

  // Geologist arriving at flag or mountain tile
  if (s.role === 'geologist' && (s.state === 'walking_to_work' || s.state === 'geologist_moving')) {
    if (s.state === 'walking_to_work') {
      moveGeologistToNextSpot(state, s);
    } else {
      s.state = 'prospecting';
      s.actionTimer = 1.6;
    }
    return;
  }

  // Scout arriving at flag or exploration tile
  if (s.role === 'scout' && (s.state === 'walking_to_work' || s.state === 'scouting_moving')) {
    s.state = 'scouting_pause';
    s.actionTimer = 0.8;
    state.visionDirty = true;
    return;
  }

  // Attacking soldier reaching enemy military building's flag!
  if (s.state === 'marching_attack') {
    s.state = 'waiting_to_fight';
    checkStartDuel(state, s);
    return;
  }

  // Defender returning inside military building after winning a duel!
  if (s.state === 'defender_returning') {
    const bld = state.buildings.get(s.homeBuildingId);
    if (bld && bld.faction === s.faction) {
      bld.activeDefenderId = null;
      bld.soldiers.push({ rank: s.rank, hp: Math.min(s.maxHp, s.hp + 2), maxHp: s.maxHp });
    }
    state.settlers.delete(s.id);
  }
}

export function resumeCarrierAfterDelivery(state, s, road, dstFlag) {
  if (road) {
    s.state = 'carrier_idle';
    if (!updateIdleCarrier(state, s)) {
      const flagId = dstFlag ? dstFlag.id : s.dropoffFlagId;
      const oriented = road.flagA === flagId ? road.path : [...road.path].reverse();
      const len = oriented.length;
      const pts = [];
      if (len === 2) {
        pts.push(
          { x: oriented[0].x, y: oriented[0].y },
          { x: (oriented[0].x + oriented[1].x) * 0.5, y: (oriented[0].y + oriented[1].y) * 0.5 }
        );
      } else {
        const midIdx = Math.floor((len - 1) / 2);
        for (let k = 0; k <= midIdx; k++) pts.push({ x: oriented[k].x, y: oriented[k].y });
        if ((len - 1) % 2 === 1 && midIdx + 1 < len) {
          pts.push({
            x: (oriented[midIdx].x + oriented[midIdx + 1].x) * 0.5,
            y: (oriented[midIdx].y + oriented[midIdx + 1].y) * 0.5,
          });
        }
      }
      setSettlerPath(s, pts);
      s.returningToMid = true;
      s.state = 'walking_to_road';
    }
  } else {
    sendSettlerHome(state, s);
  }
}

export function updateIdleCarrier(state, carrier) {
  const road = state.roads.get(carrier.roadId);
  if (!road) {
    sendSettlerHome(state, carrier);
    return false;
  }
  const flagA = state.flags.get(road.flagA);
  const flagB = state.flags.get(road.flagB);
  if (!flagA || !flagB) return false;

  // Check both ends for an unreserved good whose next hop crosses this road,
  // choosing the highest Transport Priority good first!
  const checks = [
    { src: flagA, dst: flagB },
    { src: flagB, dst: flagA },
  ];

  let bestPick = null;
  let bestPrio = -Infinity;

  for (const chk of checks) {
    for (const good of chk.src.goods) {
      if (good.reservedByCarrierId) continue;
      if (!good.destFlagId) continue;

      const destBld = good.destBuildingId ? state.buildings.get(good.destBuildingId) : null;
      const isReturnToStore = !!(destBld && destBld.storeStock);

      // Anti-deadlock relay cap:
      // - Direct final delivery (chk.dst === destFlagId) is NEVER blocked!
      // - Goods returning to HQ/Storehouse can always flow up to 14 on a busy relay flag.
      // - Congested source flags (>= 8) can push through up to 13 so opposing busy flags NEVER deadlock!
      if (chk.dst.id !== good.destFlagId) {
        const cap = isReturnToStore ? 14 : (chk.src.goods.length >= 8 ? 13 : 9);
        if (chk.dst.goods.length >= cap) continue;
      }

      const basePrio =
        carrier.faction === FACTION.PLAYER && state.policies
          ? (state.policies.transportPriority[good.type] ?? 4)
          : 4;
      // Slightly boost congested flags and goods returning to HQ/Storehouse so flags drain smoothly
      const prio = basePrio + (chk.src.goods.length >= 7 ? 1.5 : 0) + (isReturnToStore ? 0.5 : 0);
      if (prio <= bestPrio) continue;

      const fPath = findFlagPath(state, chk.src.id, good.destFlagId, carrier.faction);
      if (fPath && fPath.roads.length > 0 && fPath.roads[0] === road.id) {
        bestPrio = prio;
        bestPick = { good, src: chk.src, dst: chk.dst };
      }
    }
  }

  if (bestPick) {
    bestPick.good.reservedByCarrierId = carrier.id;
    // Pack donkeys can carry a 2nd unreserved good heading along the same road direction!
    if (carrier.role === 'donkey') {
      for (const extra of bestPick.src.goods) {
        if (extra === bestPick.good || extra.reservedByCarrierId || !extra.destFlagId) continue;
        const fPath = findFlagPath(state, bestPick.src.id, extra.destFlagId, carrier.faction);
        if (fPath && fPath.roads.length > 0 && fPath.roads[0] === road.id) {
          extra.reservedByCarrierId = carrier.id;
          break;
        }
      }
    }
    carrier.pickupFlagId = bestPick.src.id;
    carrier.dropoffFlagId = bestPick.dst.id;
    carrier.state = 'carrier_pickup';
    const pathToFlag = buildRoadWalkSubpath(road.path, carrier.x, carrier.y, bestPick.src.id === road.flagA);
    setSettlerPath(carrier, pathToFlag);
    return true;
  }
  return false;
}

export function buildRoadWalkSubpath(roadPath, cx, cy, towardsA) {
  // Find nearest vertex index on roadPath
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < roadPath.length; i++) {
    const d = Math.hypot(roadPath[i].x - cx, roadPath[i].y - cy);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (towardsA) {
    return roadPath.slice(0, bestIdx + 1).reverse();
  }
  return roadPath.slice(bestIdx);
}
