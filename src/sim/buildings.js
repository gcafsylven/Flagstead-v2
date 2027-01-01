// Building production cycles, construction completion, and outdoor worker dispatch.

import { BUILDING_DEFS, CHILD_TIMERS, FACTION, FOOD_GOODS, GOODS, MINERAL, OBJECT_TYPE, RAW_PROTEIN_GOODS, TERRAIN, getNeighbors, getWorkFrameIdx, gridDist } from '../constants.js';
import { isPassableLand, isScenicDecor, isTree, isWaterTerrain } from '../mapGen.js';
import { expandFlagPathToWaypoints, findFlagPath, findGridPath } from '../pathfinding.js';
import { routeGoodFromFlag } from './logistics.js';
import { findHQ, sendSettlerHome, setSettlerPath, spawnSettler } from './shared.js';
import { addEffect, allocId, emitSound, pushNotification } from './state.js';
import { getUnlockedSet } from '../unlocks.js';

export const BUILD_PERIMETER_SPOTS = [
  [-0.78,  0.58], // front-left
  [ 0.04,  0.76], // front-center
  [ 0.80,  0.56], // front-right
  [ 0.84, -0.34], // right-back
  [ 0.00, -0.68], // back-center
  [-0.82, -0.34], // left-back
];

function worldOffsetToGrid(bx, by, dxWorld, dzWorld) {
  const gy = by + dzWorld / 1.86;
  const baseShift = (by & 1) * 0.5;
  const y0 = Math.floor(gy);
  const ty = gy - y0;
  const targetShift = ((y0 & 1) * 0.5) * (1 - ty) + (((y0 + 1) & 1) * 0.5) * ty;
  return { x: bx + dxWorld / 2.15 + baseShift - targetShift, y: gy };
}

export function getBuildingDoorPoint(state, bld) {
  const flag = bld.flagId ? state.flags.get(bld.flagId) : null;
  if (!flag) return { x: bld.x, y: bld.y };
  const t = bld.type === 'headquarters' ? 0.16 : 0.24;
  return {
    x: bld.x + (flag.x - bld.x) * t,
    y: bld.y + (flag.y - bld.y) * t,
  };
}

export function updateBuildings(state, dt) {
  for (const b of state.buildings.values()) {
    const def = BUILDING_DEFS[b.type];
    b.animPhase += dt;
    b.isWorking = false;

    if (b.state === 'constructing') {
      // Construction advances only while builder is on-site AND materials are delivered!
      const needPlank = def.cost.plank || 0;
      const needStone = def.cost.stone || 0;
      const havePlank = b.buildCostDelivered.plank || 0;
      const haveStone = b.buildCostDelivered.stone || 0;
      const totalNeed = Math.max(1, needPlank + needStone);
      const deliveredRatio = Math.min(1, (havePlank + haveStone) / totalNeed);

      const builder = b.builderId ? state.settlers.get(b.builderId) : null;
      if (builder && (builder.state === 'building' || builder.state === 'building_reposition')) {
        const maxProgress = deliveredRatio;
        const hammering = b.buildProgress < maxProgress && builder.state === 'building';
        builder.isHammering = hammering;
        if (hammering) {
          b.isWorking = true;
          b.buildProgress = Math.min(maxProgress, b.buildProgress + dt / Math.max(4, def.buildTime));
          // Fire hammer sound & sparks strictly on visual impact frame 4!
          const curFrame = getWorkFrameIdx(state.time, builder.id, 'build', 6);
          if (builder.lastWorkFrame !== 4 && curFrame === 4) {
            addEffect(state, 'spark', b.x, b.y, { color: '#e6c387', duration: 0.42 });
            emitSound(state, 'hammer', b.x, b.y, true);
          }
          builder.lastWorkFrame = curFrame;
          // Walk around construction site to hammer from different angles!
          builder.buildSpotTimer = (builder.buildSpotTimer ?? 2.4) - dt;
          if (builder.buildSpotTimer <= 0) {
            const nextIdx = ((builder.buildSpotIdx || 0) + 1) % BUILD_PERIMETER_SPOTS.length;
            const [ox, oy] = BUILD_PERIMETER_SPOTS[nextIdx];
            builder.buildSpotIdx = nextIdx;
            builder.buildSpotTimer = 2.2 + Math.random() * 1.0;
            builder.lastWorkFrame = -1;
            setSettlerPath(builder, [{ x: b.x + ox, y: b.y + oy }]);
            builder.state = 'building_reposition';
          }
        } else if (builder.state === 'building') {
          builder.lastWorkFrame = -1;
        }
        if (b.buildProgress >= 0.999 && havePlank >= needPlank && haveStone >= needStone) {
          builder.isHammering = false;
          builder.lastWorkFrame = -1;
          finishConstruction(state, b, builder);
        }
      }
      continue;
    }

    if (def.isStorehouse) {
      b.isWorking = true;
    } else if (def.isMilitary) {
      b.isWorking = b.soldiers.length > 0;
    }

    // Peasant House life cycle: Male + Female couple + Food + Water -> Child born & plays in garden!
    if (def.action === 'house' && !b.paused && b.residents) {
      b.childrenIds = (b.childrenIds || []).filter((cid) => {
        const ch = state.settlers.get(cid);
        return ch && (ch.state === 'child_playing' || ch.state === 'child_waiting_school');
      });
      const couplePresent = b.residents.malePresent && b.residents.femalePresent;
      if (couplePresent) {
        const foodType = FOOD_GOODS.find((fg) => (b.inputStock[fg] || 0) > 0);
        const hasWater = (b.inputStock[GOODS.WATER] || 0) > 0;
        if (b.childrenIds.length > 0 || (foodType && hasWater)) {
          b.isWorking = true;
        }
        if (b.childrenIds.length < 2 && foodType && hasWater) {
          b.familyTimer = (b.familyTimer || 0) + dt;
          if (b.familyTimer >= CHILD_TIMERS.BIRTH_TIME) {
            b.familyTimer = 0;
            b.inputStock[foodType]--;
            b.inputStock[GOODS.WATER]--;
            const childGender = (b.id + state.nextId) % 2 === 0 ? 'female' : 'male';
            const child = spawnSettler(state, 'child', b.faction, b.x + 0.45, b.y + 0.45, {
              gender: childGender,
              homeBuildingId: b.id,
              state: 'child_playing',
              playTimer: CHILD_TIMERS.PLAY_TIME,
              actionTimer: 0.8,
              speed: 1.45,
              emote: '♥',
              emoteTimer: 2.8,
            });
            b.childrenIds.push(child.id);
            addEffect(state, 'promote', b.x, b.y, { text: 'New Child!', color: '#ffe385' });
            emitSound(state, 'voice_child', b.x, b.y, true);
            if (b.faction === FACTION.PLAYER) {
              pushNotification(state, 'A child was born at a Peasant House and is playing in the garden!', 'success', b.x, b.y);
            }
          }
        }
      }
      continue;
    }

    // Village School: educates children using Food and graduates them into new Adult Settlers for HQ!
    if (def.action === 'school' && !b.paused && b.workerPresent && Array.isArray(b.students)) {
      b.students = b.students.filter((st) => state.settlers.has(st.settlerId));
      const arrivedStudents = b.students.filter((st) => st.arrived);
      if (arrivedStudents.length > 0) {
        b.isWorking = true;
      }
      for (let si = b.students.length - 1; si >= 0; si--) {
        const st = b.students[si];
        if (!st.arrived) continue;
        if (st.foodEaten < 1) {
          const foodType = FOOD_GOODS.find((fg) => (b.inputStock[fg] || 0) > 0);
          if (foodType) {
            b.inputStock[foodType]--;
            st.foodEaten = 1;
          } else {
            continue;
          }
        }
        st.studyTimer = (st.studyTimer || 0) + dt;
        if (st.studyTimer >= CHILD_TIMERS.SCHOOL_TIME) {
          // Promote child to a newly educated Adult Settler who walks into HQ!
          b.students.splice(si, 1);
          const grad = state.settlers.get(st.settlerId);
          if (grad) {
            const flag = state.flags.get(b.flagId);
            grad.role = 'carrier';
            grad.speed = 1.9;
            grad.x = flag ? flag.x : b.x;
            grad.y = flag ? flag.y : b.y;
            grad.schoolBuildingId = null;
            grad.emote = '★';
            grad.emoteTimer = 4.5;
            const hq = findHQ(state, b.faction);
            if (hq) {
              const fPath = flag ? findFlagPath(state, flag.id, hq.flagId, b.faction) : null;
              const wps = fPath ? expandFlagPathToWaypoints(state, fPath) : [{ x: hq.x, y: hq.y }];
              wps.push({ x: hq.x, y: hq.y });
              setSettlerPath(grad, wps);
              grad.state = 'graduated_to_hq';
              grad.homeBuildingId = hq.id;
            } else {
              state.settlers.delete(grad.id);
            }
            addEffect(state, 'promote', b.x, b.y, { text: '+1 Adult!', color: '#8af09f' });
            if (b.faction === FACTION.PLAYER) {
              emitSound(state, 'promote', b.x, b.y);
              pushNotification(state, 'A child graduated from Village School and is heading to your HQ as a new adult!', 'success', b.x, b.y);
            }
          }
        }
      }
      continue;
    }

    // Active building production
    if (b.paused || !b.workerPresent || !def.action) continue;

    const flag = state.flags.get(b.flagId);
    if (!flag) continue;

    // Indoor production, toolsmith manual order crafting, barbecue cooking, & mining buildings
    if (def.action === 'produce' || def.action === 'produce_tool' || def.action === 'cook' || def.action === 'mine') {
      if (flag.goods.length >= 8) continue;

      if (def.action === 'produce_tool') {
        // Toolsmith ONLY crafts what the player explicitly placed in toolQueue!
        if (!Array.isArray(b.toolQueue) || b.toolQueue.length === 0) continue;
        if (def.inputs) {
          let ready = true;
          for (const [g, amt] of Object.entries(def.inputs)) {
            if ((b.inputStock[g] || 0) < amt) {
              ready = false;
              break;
            }
          }
          if (!ready) continue;
        }
        b.isWorking = true;
        b.workTimer += dt;
        if (Math.random() < dt * 0.55) {
          emitSound(state, 'anvil', b.x, b.y, true);
        }
        if (b.workTimer >= def.cycleTime) {
          b.workTimer = 0;
          if (def.inputs) {
            for (const [g, amt] of Object.entries(def.inputs)) {
              b.inputStock[g] -= amt;
            }
          }
          const outTool = b.toolQueue.shift();
          if (outTool) {
            produceOutputOnFlag(state, b, outTool);
          }
        }
      } else if (def.action === 'produce') {
        // Well worker steps out of the Well House cottage door to crank up fresh water from the stone well!
        if (b.type === 'well' && b.workerId && state.settlers.has(b.workerId)) {
          const ww = state.settlers.get(b.workerId);
          if (ww.state !== 'inside_building') {
            b.isWorking = true;
            continue;
          }
          if (flag.goods.length < 8) {
            b.workTimer += dt;
            if (b.workTimer >= 5.0) {
              b.workTimer = 0;
              const door = getBuildingDoorPoint(state, b);
              ww.x = door.x;
              ww.y = door.y;
              const crankSpot = worldOffsetToGrid(b.x, b.y, 0.32, 1.66);
              ww.targetX = crankSpot.x;
              ww.targetY = crankSpot.y;
              ww.workSub = 'draw_water';
              setSettlerPath(ww, [{ x: ww.targetX, y: ww.targetY }]);
              ww.state = 'outdoor_going';
              b.isWorking = true;
            }
          }
          continue;
        }
        // Sawmill worker physically steps outside to the sawhorse & saws lumber with a handsaw!
        if (b.type === 'sawmill' && b.workerId && state.settlers.has(b.workerId)) {
          const carp = state.settlers.get(b.workerId);
          if (carp.state !== 'inside_building') {
            b.isWorking = true;
            continue;
          }
          if ((b.inputStock[GOODS.WOOD] || 0) >= 1 && flag.goods.length < 8) {
            b.workTimer += dt;
            if (b.workTimer >= 3.2) {
              b.workTimer = 0;
              b.inputStock[GOODS.WOOD]--;
              const door = getBuildingDoorPoint(state, b);
              carp.x = door.x;
              carp.y = door.y;
              const cornerPt = worldOffsetToGrid(b.x, b.y, -0.35, 1.48);
              const sawSpot = worldOffsetToGrid(b.x, b.y, -1.32, 1.54);
              carp.targetX = sawSpot.x;
              carp.targetY = sawSpot.y;
              carp.workSub = 'saw';
              setSettlerPath(carp, [cornerPt, sawSpot]);
              carp.state = 'outdoor_going';
              b.isWorking = true;
            }
          }
          continue;
        }
        // Check required inputs
        if (def.inputs) {
          let ready = true;
          for (const [g, amt] of Object.entries(def.inputs)) {
            if ((b.inputStock[g] || 0) < amt) {
              ready = false;
              break;
            }
          }
          if (!ready) continue;
        }
        b.isWorking = true;
        b.workTimer += dt;
        // Ambient indoor craft foley (sawmill sawing, armory anvil, smelter, well water)
        if (Math.random() < dt * 0.45) {
          if (b.type === 'sawmill') emitSound(state, 'saw', b.x, b.y, true);
          else if (b.type === 'armory' || b.type === 'mint' || b.type === 'smelter') emitSound(state, 'anvil', b.x, b.y, true);
          else if (b.type === 'well') emitSound(state, 'splash', b.x, b.y, true);
        }
        if (b.workTimer >= def.cycleTime) {
          b.workTimer = 0;
          if (def.inputs) {
            for (const [g, amt] of Object.entries(def.inputs)) {
              b.inputStock[g] -= amt;
            }
          }
          let outGood;
          if (def.alternateOutputs) {
            outGood = def.alternateOutputs[b.altOutputIndex % def.alternateOutputs.length];
            b.altOutputIndex++;
          } else {
            outGood = Object.keys(def.outputs)[0];
          }
          produceOutputOnFlag(state, b, outGood);
        }
      } else if (def.action === 'cook') {
        // Barbecue: requires 1 Wood + 1 Raw Meat OR 1 Raw Fish -> 1 Cooked Meal!
        const rawType = RAW_PROTEIN_GOODS.find((rg) => (b.inputStock[rg] || 0) > 0);
        if (!rawType || (b.inputStock[GOODS.WOOD] || 0) < 1) continue;
        b.isWorking = true;
        b.workTimer += dt;
        if (b.workTimer >= def.cycleTime) {
          b.workTimer = 0;
          b.inputStock[GOODS.WOOD]--;
          b.inputStock[rawType]--;
          produceOutputOnFlag(state, b, GOODS.MEAL);
        }
      } else if (def.action === 'mine') {
        if (b.depleted) continue;
        // Check if any food is available
        const foodType = FOOD_GOODS.find((fg) => (b.inputStock[fg] || 0) > 0);
        if (!foodType) continue;

        b.isWorking = true;
        b.workTimer += dt;
        if (Math.random() < dt * 0.5) {
          emitSound(state, 'pickaxe', b.x, b.y, true);
        }
        if (b.workTimer >= def.cycleTime) {
          b.workTimer = 0;
          b.inputStock[foodType]--;

          // Extract mineral from this vertex or nearby mountain vertices
          const depositIdx = findMineralDeposit(state.map, b.x, b.y, def.mineralType);
          if (depositIdx === -1) {
            b.depleted = true;
            if (b.faction === FACTION.PLAYER) {
              pushNotification(state, `Your ${def.name} has exhausted its underground vein!`, 'warning', b.x, b.y);
            }
            continue;
          }
          state.map.mineralAmount[depositIdx]--;
          if (state.map.mineralAmount[depositIdx] <= 0) {
            state.map.mineralType[depositIdx] = MINERAL.NONE;
          }
          const outGood = Object.keys(def.outputs)[0];
          produceOutputOnFlag(state, b, outGood);
        }
      }
    }

    // Outdoor gathering buildings (Woodcutter, Forester, Quarry, Farm, Fishery, Hunter)
    // Handled by their Worker settler stepping outside to gather!
    if (
      def.action === 'chop_tree' ||
      def.action === 'plant_tree' ||
      def.action === 'quarry_stone' ||
      def.action === 'farm' ||
      def.action === 'fish' ||
      def.action === 'hunt'
    ) {
      const worker = b.workerId ? state.settlers.get(b.workerId) : null;
      if (!worker) continue;
      if (worker.state !== 'inside_building') {
        b.isWorking = true;
        continue;
      }
      if (def.outputs && flag.goods.length >= 7) continue;

      b.workTimer += dt;
      const cooldown = def.dutyCooldown || 8.0;
      if (b.workTimer >= cooldown) {
        b.workTimer = 0;
        dispatchOutdoorWorker(state, b, worker, def);
      }
    }
  }
}

export function finishConstruction(state, b, builder) {
  const def = BUILDING_DEFS[b.type];
  const prevUnlocked = b.faction === FACTION.PLAYER ? getUnlockedSet(state, FACTION.PLAYER) : null;
  b.state = 'active';
  b.buildProgress = 1;
  b.builderId = null;
  state.stats.buildingsBuilt[b.faction]++;

  if (builder) {
    builder.targetBuildingId = null;
    sendSettlerHome(state, builder, b.flagId);
  }

  addEffect(state, 'smoke', b.x, b.y, { duration: 1.0, count: 4, color: '#fff3d6' });

  if (def.isStorehouse) {
    b.workerPresent = true;
  }

  if (b.faction === FACTION.PLAYER) {
    emitSound(state, 'build_complete', b.x, b.y);
    if (def.isMilitary) {
      pushNotification(state, `${def.name} finished! Waiting for soldiers to garrison and expand borders.`, 'info', b.x, b.y);
    }
    if (prevUnlocked) {
      const newlyUnlocked = [];
      for (const id of getUnlockedSet(state, FACTION.PLAYER)) {
        if (!prevUnlocked.has(id)) {
          newlyUnlocked.push(BUILDING_DEFS[id]?.name || id);
        }
      }
      if (newlyUnlocked.length > 0) {
        pushNotification(state, `🔓 Unlocked: ${newlyUnlocked.join(', ')}!`, 'success', b.x, b.y);
      }
    }
  }
  state.visionDirty = true;
}

export function produceOutputOnFlag(state, bld, goodType) {
  const flag = state.flags.get(bld.flagId);
  if (!flag || flag.goods.length >= 8) return;
  const item = {
    id: allocId(state),
    type: goodType,
    destBuildingId: null,
    destFlagId: null,
    reservedByCarrierId: null,
  };
  flag.goods.push(item);
  routeGoodFromFlag(state, item, flag);
  state.stats.produced[bld.faction][goodType] = (state.stats.produced[bld.faction][goodType] || 0) + 1;
  addEffect(state, 'smoke', bld.x, bld.y, { duration: 0.9, count: 2 });
}

export function findMineralDeposit(map, bx, by, mineralType) {
  const centerIdx = map.idx(bx, by);
  if (map.mineralType[centerIdx] === mineralType && map.mineralAmount[centerIdx] > 0) {
    return centerIdx;
  }
  // Check within radius 2.6 around the mine shaft
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const x = bx + dx;
      const y = by + dy;
      if (!map.inBounds(x, y)) continue;
      if (gridDist(bx, by, x, y) > 2.6) continue;
      const i = map.idx(x, y);
      if (map.mineralType[i] === mineralType && map.mineralAmount[i] > 0) {
        return i;
      }
    }
  }
  return -1;
}

export function findWildlifeById(state, animalId) {
  if (!animalId || !state.wildlife) return null;
  for (const a of state.wildlife) {
    if (a.id === animalId) return a;
  }
  return null;
}

export function sendHunterBackToHut(state, hunter) {
  if (hunter.targetAnimalId) {
    const a = findWildlifeById(state, hunter.targetAnimalId);
    if (a && a.huntedBy === hunter.id && a.state !== 'fallen') {
      a.huntedBy = null;
    }
    hunter.targetAnimalId = null;
  }
  const bld = state.buildings.get(hunter.homeBuildingId);
  if (!bld) {
    sendSettlerHome(state, hunter);
    return;
  }
  const flag = state.flags.get(bld.flagId);
  const rx = flag ? flag.x : bld.x;
  const ry = flag ? flag.y : bld.y;
  const backPath = findGridPath(state, Math.round(hunter.x), Math.round(hunter.y), rx, ry, {
    maxNodes: 420,
    allowEnemy: false,
    faction: bld.faction,
  });
  setSettlerPath(hunter, backPath || [{ x: rx, y: ry }]);
  hunter.state = 'outdoor_returning';
}

export function dispatchOutdoorWorker(state, bld, worker, def) {
  const { map } = state;
  const radius = def.workRadius || 6;
  const flag = state.flags.get(bld.flagId);
  const startX = flag ? flag.x : bld.x;
  const startY = flag ? flag.y : bld.y;

  // REAL WILDLIFE HUNTING: Hunters stalk and shoot actual roaming Deer, Boars, Foxes & Rabbits!
  if (def.action === 'hunt') {
    if (!state.wildlife || state.wildlife.length === 0) return;
    const candidates = [];
    for (const a of state.wildlife) {
      if (a.kind !== 'deer' && a.kind !== 'rabbit' && a.kind !== 'fox' && a.kind !== 'boar') continue;
      if (a.state === 'fallen') continue;
      if (a.huntedBy && state.settlers.has(a.huntedBy) && a.huntedBy !== worker.id) continue;
      const d = gridDist(bld.x, bld.y, a.x, a.y);
      if (d > radius) continue;
      const ax = Math.round(a.x);
      const ay = Math.round(a.y);
      if (!map.inBounds(ax, ay) || !isPassableLand(map, ax, ay)) continue;
      const tileOwner = map.owner[map.idx(ax, ay)];
      if (tileOwner !== -1 && tileOwner !== bld.faction) continue;
      const score = d - (a.kind === 'deer' || a.kind === 'boar' ? 1.2 : 0);
      candidates.push({ animal: a, ax, ay, score });
    }
    candidates.sort((u, v) => u.score - v.score);

    for (const cand of candidates.slice(0, 4)) {
      const path = findGridPath(state, startX, startY, cand.ax, cand.ay, {
        maxNodes: 400,
        allowEnemy: false,
        faction: bld.faction,
      });
      if (path) {
        cand.animal.huntedBy = worker.id;
        worker.x = startX;
        worker.y = startY;
        worker.targetAnimalId = cand.animal.id;
        worker.targetX = cand.ax;
        worker.targetY = cand.ay;
        worker.workSub = 'hunt';
        worker.chaseSteps = 0;
        setSettlerPath(worker, path);
        worker.state = 'hunter_stalking';
        return;
      }
    }
    return;
  }

  let target = null;
  let bestDist = Infinity;

  const rInt = Math.ceil(radius);
  const minY = Math.max(2, bld.y - rInt);
  const maxY = Math.min(map.height - 3, bld.y + rInt);
  const minX = Math.max(2, bld.x - rInt);
  const maxX = Math.min(map.width - 3, bld.x + rInt);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const d = gridDist(bld.x, bld.y, x, y);
      if (d > radius || d < 1.1) continue;
      const i = map.idx(x, y);
      if (state.buildingAt.has(i) || state.flagAt.has(i)) continue;

      if (def.action === 'chop_tree') {
        if (map.owner[i] === bld.faction && isTree(map.objectType[i]) && map.objectStage[i] >= 3) {
          if (d < bestDist) { bestDist = d; target = { x, y, sub: 'chop' }; }
        }
      } else if (def.action === 'plant_tree') {
        if (
          map.owner[i] === bld.faction &&
          (map.terrain[i] === TERRAIN.GRASS || map.terrain[i] === TERRAIN.MEADOW || map.terrain[i] === TERRAIN.HIGHLAND) &&
          (map.objectType[i] === OBJECT_TYPE.NONE || isScenicDecor(map.objectType[i])) &&
          (state.roadVertexCount.get(i) || 0) === 0
        ) {
          // Don't plant right next to a building, mountain mine rim, or water shoreline
          const nbs = getNeighbors(x, y, map.width, map.height);
          const nearBlocked = nbs.some((nb) => {
            const ni = map.idx(nb.x, nb.y);
            return state.buildingAt.has(ni) || map.terrain[ni] === TERRAIN.MOUNTAIN || map.objectType[ni] === OBJECT_TYPE.GRANITE || isWaterTerrain(map.terrain[ni]);
          });
          if (!nearBlocked) {
            const score = d + Math.random() * 2.5;
            if (score < bestDist) { bestDist = score; target = { x, y, sub: 'plant' }; }
          }
        }
      } else if (def.action === 'quarry_stone') {
        if (map.owner[i] === bld.faction && map.objectType[i] === OBJECT_TYPE.GRANITE && map.objectStage[i] > 0) {
          if (d < bestDist) { bestDist = d; target = { x, y, sub: 'quarry' }; }
        }
      } else if (def.action === 'farm') {
        if (map.owner[i] === bld.faction && (state.roadVertexCount.get(i) || 0) === 0) {
          const hasWater = (bld.inputStock[GOODS.WATER] || 0) >= 1;
          if (map.objectType[i] === OBJECT_TYPE.WHEAT && map.objectStage[i] >= 3) {
            // Priority 1: harvest ripe golden wheat with scythe!
            const score = d - 22;
            if (score < bestDist) { bestDist = score; target = { x, y, sub: 'harvest' }; }
          } else if (hasWater && map.objectType[i] === OBJECT_TYPE.WHEAT && map.objectStage[i] === 0 && d <= 6.8) {
            // Priority 2: water & sow already prepared soil furrows using fresh Water!
            const score = d - 10 + Math.random() * 1.4;
            if (score < bestDist) { bestDist = score; target = { x, y, sub: 'water_sow' }; }
          } else if (
            (map.objectType[i] === OBJECT_TYPE.NONE || isScenicDecor(map.objectType[i])) &&
            (map.terrain[i] === TERRAIN.GRASS || map.terrain[i] === TERRAIN.MEADOW || map.terrain[i] === TERRAIN.DRYLAND) &&
            d >= 1.45 &&
            d <= 6.8
          ) {
            // Priority 3: prepare fresh soil furrows with a farming pick/mattock!
            const nbs = getNeighbors(x, y, map.width, map.height);
            const nearBld = nbs.some((nb) => state.buildingAt.has(map.idx(nb.x, nb.y)));
            if (!nearBld) {
              const score = d * 0.65 - 3.5 + Math.random() * 3.8;
              if (score < bestDist) { bestDist = score; target = { x, y, sub: 'till' }; }
            }
          }
        }
      } else if (def.action === 'fish') {
        const tileOwner = map.owner[i];
        if (isPassableLand(map, x, y) && (tileOwner === bld.faction || tileOwner === -1)) {
          const nbs = getNeighbors(x, y, map.width, map.height);
          let bestFishWaterIdx = -1;
          let bestFishAmt = 0;
          for (const nb of nbs) {
            const ni = map.idx(nb.x, nb.y);
            if (isWaterTerrain(map.terrain[ni]) && map.fishAmount && map.fishAmount[ni] > bestFishAmt) {
              bestFishAmt = map.fishAmount[ni];
              bestFishWaterIdx = ni;
            }
          }
          if (bestFishWaterIdx !== -1) {
            const score = d - bestFishAmt * 0.08;
            if (score < bestDist) {
              bestDist = score;
              target = { x, y, sub: 'fish', fishWaterIdx: bestFishWaterIdx };
            }
          }
        }
      }
    }
  }

  if (!target) {
    if (def.action === 'fish' && !bld.depleted) {
      bld.depleted = true;
      if (bld.faction === FACTION.PLAYER) {
        pushNotification(state, 'Your Fishery has fished out the nearby coastal waters!', 'warning', bld.x, bld.y);
      }
    }
    return;
  }
  if (def.action === 'fish') bld.depleted = false;

  // Limit preparing new dry soil beds if too many fallow beds are already waiting for Water
  if (def.action === 'farm' && target.sub === 'till' && (bld.inputStock[GOODS.WATER] || 0) < 1) {
    let fallowCount = 0;
    for (let fy = minY; fy <= maxY; fy++) {
      for (let fx = minX; fx <= maxX; fx++) {
        const fi = map.idx(fx, fy);
        if (map.objectType[fi] === OBJECT_TYPE.WHEAT && map.objectStage[fi] === 0 && gridDist(bld.x, bld.y, fx, fy) <= 6.8) {
          fallowCount++;
        }
      }
    }
    if (fallowCount >= 4) return; // Wait for Water delivery to water existing tilled plots!
  }

  const path = findGridPath(state, startX, startY, target.x, target.y, {
    maxNodes: def.action === 'fish' ? 1100 : 280,
    allowEnemy: false,
    faction: bld.faction,
  });
  if (!path) return;

  if (def.action === 'farm' && target.sub === 'water_sow') {
    if ((bld.inputStock[GOODS.WATER] || 0) < 1) return;
    bld.inputStock[GOODS.WATER]--;
  }

  const door = getBuildingDoorPoint(state, bld);
  const fullPath = [{ x: startX, y: startY }, ...path];
  worker.x = door.x;
  worker.y = door.y;
  worker.targetX = target.x;
  worker.targetY = target.y;
  worker.workSub = target.sub;
  worker.fishWaterIdx = target.fishWaterIdx ?? -1;
  setSettlerPath(worker, fullPath);
  worker.state = 'outdoor_going';
}
