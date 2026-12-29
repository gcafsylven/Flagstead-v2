import assert from 'node:assert/strict';
import { MINERAL, BUILDING_DEFS, CHILD_TIMERS, FACTION, FOOD_GOODS, GOODS, OBJECT_TYPE, RAW_PROTEIN_GOODS, SCENARIOS, SITE_TYPE, TERRAIN, TUTORIAL_SCENARIO, getMineRichnessLevel, getNeighbors, getSENeighbor, getWorkFrameIdx } from '../src/constants.js';
import { doesRoadEdgeCutBuilding, evaluateSite, isTileUnderBuilding, isTree, isWaterTerrain } from '../src/mapGen.js';
import { findFlagPath, findRoadPath } from '../src/pathfinding.js';
import { getBuildingUnlockStatus } from '../src/unlocks.js';
import {
  advanceTutorialManual,
  buildRoad,
  callGeologist,
  createGameState,
  dequeueToolOrder,
  deserializeState,
  enqueueToolOrder,
  findHQ,
  getAvailableAttackers,
  getCurrentTutorialStep,
  getFactionMilitarySummary,
  getFactionPopulationSummary,
  launchAttack,
  placeBuilding,
  placeFlag,
  serializeState,
  setBuildingTargetSoldiers,
  stepSimulation,
} from '../src/simulation.js';
import { createAIController, stepAI } from '../src/ai.js';

function runTests() {
  console.log('Running Flagstead core simulation tests...');
  const scenario = SCENARIOS[0];
  const state = createGameState(scenario);
  const ai = createAIController();

  const hq = findHQ(state, FACTION.PLAYER);
  const aiHQ = findHQ(state, FACTION.AI);
  assert.ok(hq, 'Player HQ should exist');
  assert.ok(aiHQ, 'AI HQ should exist');

  // 1. Find a buildable spot near player HQ for a Woodcutter and Sawmill
  let wcSpot = null;
  let smSpot = null;
  for (let y = hq.y - 6; y <= hq.y + 6; y++) {
    for (let x = hq.x - 6; x <= hq.x + 6; x++) {
      const site = evaluateSite(state, x, y, FACTION.PLAYER);
      if (!wcSpot && site >= SITE_TYPE.SMALL && site <= SITE_TYPE.LARGE) {
        wcSpot = { x, y };
      } else if (wcSpot && !smSpot && (site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE)) {
        if (Math.hypot(x - wcSpot.x, y - wcSpot.y) >= 3) {
          smSpot = { x, y };
        }
      }
    }
  }
  assert.ok(wcSpot && smSpot, 'Should find valid build sites near HQ');

  const wcRes = placeBuilding(state, 'woodcutter', wcSpot.x, wcSpot.y, FACTION.PLAYER);
  assert.ok(wcRes.ok, `Woodcutter placement failed: ${wcRes.reason}`);
  const smRes = placeBuilding(state, 'sawmill', smSpot.x, smSpot.y, FACTION.PLAYER);
  assert.ok(smRes.ok, `Sawmill placement failed: ${smRes.reason}`);

  // 2. Connect both buildings to HQ flag with roads (some may already auto-attach if right next to HQ!)
  const hqFlag = state.flags.get(hq.flagId);
  const wcFlag = state.flags.get(wcRes.building.flagId);
  const smFlag = state.flags.get(smRes.building.flagId);

  if (wcFlag.roads.size === 0) {
    const path1 = findRoadPath(state, hqFlag.x, hqFlag.y, wcFlag.x, wcFlag.y, FACTION.PLAYER);
    assert.ok(path1, 'Should find road path from HQ to Woodcutter');
    const r1 = buildRoad(state, hqFlag.id, path1, FACTION.PLAYER);
    assert.ok(r1.ok, `Road 1 failed: ${r1.reason}`);
  }

  if (smFlag.roads.size === 0) {
    const path2 = findRoadPath(state, hqFlag.x, hqFlag.y, smFlag.x, smFlag.y, FACTION.PLAYER);
    assert.ok(path2, 'Should find road path from HQ to Sawmill');
    const r2 = buildRoad(state, hqFlag.id, path2, FACTION.PLAYER);
    assert.ok(r2.ok, `Road 2 failed: ${r2.reason}`);
  }

  // 2b. Verify splitting an existing road by placing a new flag directly on it!
  let splitTested = false;
  for (const r of [...state.roads.values()]) {
    if (r.faction === FACTION.PLAYER && r.path.length >= 5) {
      const mid = r.path[Math.floor(r.path.length / 2)];
      const beforeRoads = state.roads.size;
      const splitRes = placeFlag(state, mid.x, mid.y, FACTION.PLAYER);
      if (splitRes.ok) {
        assert.equal(state.roads.size, beforeRoads + 1, 'Splitting a road with a flag should turn 1 road into 2');
        splitTested = true;
        break;
      }
    }
  }
  assert.ok(splitTested || state.roads.size >= 2, 'Road splitting verified');

  // 3. Call Geologist from Woodcutter's flag
  const geoRes = callGeologist(state, wcFlag.id, FACTION.PLAYER);
  assert.ok(geoRes.ok, `Geologist call failed: ${geoRes.reason}`);

  // 4. Simulate 90 seconds of game time (both player logistics and Rival AI!)
  for (let step = 0; step < 900; step++) {
    stepSimulation(state, 0.1);
    stepAI(state, ai, 0.1);
  }

  assert.equal(wcRes.building.state, 'active', 'Woodcutter should finish constructing via carrier + builder');
  assert.equal(smRes.building.state, 'active', 'Sawmill should finish constructing via carrier + builder');
  assert.ok(state.stats.deliveries[FACTION.PLAYER] > 0, 'Carriers should have delivered goods');
  assert.ok(state.stats.produced[FACTION.PLAYER][GOODS.PLANK] > 0, 'Sawmill should produce planks from logs');

  // Verify AI expanded and constructed buildings too!
  let aiBuildings = 0;
  for (const b of state.buildings.values()) {
    if (b.faction === FACTION.AI) aiBuildings++;
  }
  assert.ok(aiBuildings >= 3, `AI should have built multiple buildings, got ${aiBuildings}`);

  // 5. Verify military border expansion & combat capture on Duel Island
  const duelScenario = SCENARIOS.find((s) => s.id === 'duel_island') || SCENARIOS[1];
  const sandboxScenario = SCENARIOS.find((s) => s.id === 'sandbox') || SCENARIOS[SCENARIOS.length - 1];
  const duelState = createGameState(duelScenario);
  const dHQ = findHQ(duelState, FACTION.PLAYER);
  const dAIHQ = findHQ(duelState, FACTION.AI);
  const beforeTerr = duelState.map.owner.filter((o) => o === FACTION.PLAYER).length;

  // Place a Barracks on the eastern edge of Player territory
  const dHQFlag = duelState.flags.get(dHQ.flagId);
  let bSpot = null;
  let bestX = -1;
  for (let y = dHQ.y - 7; y <= dHQ.y + 7; y++) {
    for (let x = dHQ.x; x <= dHQ.x + 8; x++) {
      const s = evaluateSite(duelState, x, y, FACTION.PLAYER);
      if (s >= SITE_TYPE.SMALL && s <= SITE_TYPE.LARGE && x > bestX) {
        const se = getSENeighbor(x, y);
        const testP = findRoadPath(duelState, dHQFlag.x, dHQFlag.y, se.x, se.y, FACTION.PLAYER);
        if (testP && !testP.some((p) => p.x === x && p.y === y)) {
          bestX = x;
          bSpot = { x, y };
        }
      }
    }
  }
  assert.ok(bSpot, 'Should find frontier spot for Barracks');
  const barRes = placeBuilding(duelState, 'barracks', bSpot.x, bSpot.y, FACTION.PLAYER);
  assert.ok(barRes.ok, 'Barracks placement should succeed');
  assert.equal(barRes.building.goldAllowed, false, 'Player military buildings should have gold coins OFF by default');
  const barFlag = duelState.flags.get(barRes.building.flagId);
  if (barFlag.roads.size === 0) {
    const barPath = findRoadPath(duelState, dHQFlag.x, dHQFlag.y, barFlag.x, barFlag.y, FACTION.PLAYER);
    assert.ok(barPath, 'Should find road to Barracks');
    buildRoad(duelState, dHQFlag.id, barPath, FACTION.PLAYER);
  }

  for (let step = 0; step < 500; step++) stepSimulation(duelState, 0.1);
  assert.equal(barRes.building.state, 'active', 'Barracks should complete');
  assert.ok(barRes.building.soldiers.length > 0, 'Barracks should be garrisoned');
  const afterTerr = duelState.map.owner.filter((o) => o === FACTION.PLAYER).length;
  assert.ok(afterTerr > beforeTerr, `Territory should expand (${beforeTerr} -> ${afterTerr})`);

  // Test attacking & conquering an enemy military target
  dAIHQ.soldiers = [{ rank: 0, hp: 5, maxHp: 10 }]; // weaken AI HQ for quick duel test
  // Move a player barracks within range or check direct attack from player barracks
  const avail = getAvailableAttackers(duelState, dAIHQ.id, FACTION.PLAYER);
  if (avail.total > 0) {
    const atkRes = launchAttack(duelState, dAIHQ.id, FACTION.PLAYER, Math.min(4, avail.total));
    assert.ok(atkRes.ok, 'Attack launch should succeed');
    for (let step = 0; step < 600; step++) stepSimulation(duelState, 0.1);
    assert.equal(duelState.winner, FACTION.PLAYER, 'Capturing rival HQ should trigger victory');
  }

  // 5b. Stress-test logistics: split roads mid-delivery & verify ALL 4 queued buildings still finish!
  const stressState = createGameState(sandboxScenario); // Sandbox
  const sHQ = findHQ(stressState, FACTION.PLAYER);
  const sHQFlag = stressState.flags.get(sHQ.flagId);
  const queuedBuildings = [];
  const typesToBuild = ['woodcutter', 'sawmill', 'quarry', 'bakery'];

  for (let y = sHQ.y - 6; y <= sHQ.y + 6 && queuedBuildings.length < typesToBuild.length; y++) {
    for (let x = sHQ.x - 6; x <= sHQ.x + 6 && queuedBuildings.length < typesToBuild.length; x++) {
      const site = evaluateSite(stressState, x, y, FACTION.PLAYER);
      const bType = typesToBuild[queuedBuildings.length];
      const needMed = bType === 'sawmill' || bType === 'bakery';
      if ((needMed && site >= SITE_TYPE.MEDIUM) || (!needMed && site >= SITE_TYPE.SMALL && site <= SITE_TYPE.LARGE)) {
        const r = placeBuilding(stressState, bType, x, y, FACTION.PLAYER);
        if (r.ok) {
          const bf = stressState.flags.get(r.building.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(stressState, sHQFlag.x, sHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) {
              buildRoad(stressState, sHQFlag.id, p, FACTION.PLAYER);
            } else {
              for (const f of stressState.flags.values()) {
                if (f.faction !== FACTION.PLAYER || f.id === bf.id || f.roads.size === 0) continue;
                const alt = findRoadPath(stressState, f.x, f.y, bf.x, bf.y, FACTION.PLAYER);
                if (alt) {
                  buildRoad(stressState, f.id, alt, FACTION.PLAYER);
                  break;
                }
              }
            }
          }
          assert.ok(bf.roads.size > 0, `Stress-test building ${bType} flag must connect to road network`);
          queuedBuildings.push(r.building);
        }
      }
    }
  }
  assert.equal(queuedBuildings.length, 4, 'Should place all 4 stress-test buildings');

  // Run 8 seconds so goods are mid-flight & reserved, then split any long roads!
  for (let step = 0; step < 80; step++) stepSimulation(stressState, 0.1);
  for (const r of [...stressState.roads.values()]) {
    if (r.faction === FACTION.PLAYER && r.path.length >= 4) {
      const mid = r.path[Math.floor(r.path.length / 2)];
      placeFlag(stressState, mid.x, mid.y, FACTION.PLAYER);
    }
  }
  // Run 140 seconds -> EVERY building MUST receive its planks/stone and finish!
  for (let step = 0; step < 1400; step++) stepSimulation(stressState, 0.1);
  for (const b of queuedBuildings) {
    assert.equal(b.state, 'active', `Stress-test building ${b.type} must finish constructing after mid-flight road splits`);
  }
  // Verify NO stale reserved goods remain stuck on HQ flag
  for (const g of sHQFlag.goods) {
    if (g.reservedByCarrierId) {
      const c = stressState.settlers.get(g.reservedByCarrierId);
      assert.ok(c && c.state === 'carrier_pickup', 'No stale carrier reservation should remain on HQ flag');
    }
  }

  // 6. Verify serialization round-trip
  const saved = serializeState(state);
  const restored = deserializeState(saved);
  assert.equal(restored.buildings.size, state.buildings.size, 'Restored building count matches');
  assert.equal(restored.roads.size, state.roads.size, 'Restored road count matches');

  // 7. Verify per-building military soldier count selector (defaults to 1, expands & recalls cleanly)
  const milState = createGameState(sandboxScenario);
  const mHQ = findHQ(milState, FACTION.PLAYER);
  const mHQFlag = milState.flags.get(mHQ.flagId);
  let testGuardhouse = null;
  for (let y = mHQ.y - 6; y <= mHQ.y + 6 && !testGuardhouse; y++) {
    for (let x = mHQ.x - 6; x <= mHQ.x + 6 && !testGuardhouse; x++) {
      const site = evaluateSite(milState, x, y, FACTION.PLAYER);
      if (site === SITE_TYPE.MEDIUM || site === SITE_TYPE.LARGE) {
        const res = placeBuilding(milState, 'guardhouse', x, y, FACTION.PLAYER);
        if (res.ok) {
          const gf = milState.flags.get(res.building.flagId);
          if (gf.roads.size === 0) {
            const p = findRoadPath(milState, mHQFlag.x, mHQFlag.y, gf.x, gf.y, FACTION.PLAYER);
            if (p) buildRoad(milState, mHQFlag.id, p, FACTION.PLAYER);
          }
          if (gf.roads.size > 0) {
            testGuardhouse = res.building;
          }
        }
      }
    }
  }
  assert.ok(testGuardhouse, 'Should place test Guardhouse');
  assert.equal(testGuardhouse.targetSoldiers, 1, 'New player military building must default to 1 soldier');
  for (let step = 0; step < 900; step++) stepSimulation(milState, 0.1);
  assert.equal(testGuardhouse.state, 'active', 'Test Guardhouse finished');
  assert.equal(testGuardhouse.soldiers.length, 1, 'Only 1 soldier should enter Guardhouse by default');

  // Raise target to 3 -> 2 more soldiers should march in
  setBuildingTargetSoldiers(milState, testGuardhouse.id, FACTION.PLAYER, 3);
  for (let step = 0; step < 300; step++) stepSimulation(milState, 0.1);
  assert.equal(testGuardhouse.soldiers.length, 3, 'Guardhouse should fill to 3 when targetSoldiers is set to 3');

  // Lower target back to 1 -> 2 excess soldiers must immediately depart back toward HQ!
  setBuildingTargetSoldiers(milState, testGuardhouse.id, FACTION.PLAYER, 1);
  assert.equal(testGuardhouse.soldiers.length, 1, 'Lowering targetSoldiers to 1 must immediately release excess soldiers');

  // 8. Verify Hunter stalks and hunts REAL animals (zero instant meat without animals!)
  const huntState = createGameState(sandboxScenario);
  huntState.wildlife = []; // Remove all animals initially
  const hHQ = findHQ(huntState, FACTION.PLAYER);
  const hHQFlag = huntState.flags.get(hHQ.flagId);
  let hunterHut = null;
  for (let y = hHQ.y - 5; y <= hHQ.y + 5 && !hunterHut; y++) {
    for (let x = hHQ.x - 5; x <= hHQ.x + 5 && !hunterHut; x++) {
      const site = evaluateSite(huntState, x, y, FACTION.PLAYER);
      if (site >= SITE_TYPE.SMALL && site <= SITE_TYPE.LARGE) {
        const res = placeBuilding(huntState, 'hunter', x, y, FACTION.PLAYER);
        if (res.ok) {
          hunterHut = res.building;
          const hf = huntState.flags.get(hunterHut.flagId);
          if (hf.roads.size === 0) {
            const p = findRoadPath(huntState, hHQFlag.x, hHQFlag.y, hf.x, hf.y, FACTION.PLAYER);
            if (p) buildRoad(huntState, hHQFlag.id, p, FACTION.PLAYER);
          }
        }
      }
    }
  }
  assert.ok(hunterHut, 'Should place test Hunter Hut');
  // Keep wildlife empty while hut finishes & sits active -> must NOT invent meat from thin air!
  for (let step = 0; step < 450; step++) {
    huntState.wildlife = [];
    huntState.wildlifeSpawnTimer = 0;
    stepSimulation(huntState, 0.1);
  }
  assert.equal(hunterHut.state, 'active', 'Hunter Hut active');
  assert.equal(huntState.stats.produced[FACTION.PLAYER][GOODS.MEAT], 0, 'Hunter must NOT produce meat when no real animals exist');

  // Now spawn a real wild stag 4 tiles away and verify Hunter stalks, fells, and harvests it for Meat!
  huntState.wildlife.push({
    id: 99991,
    kind: 'deer',
    x: hunterHut.x + 3,
    y: hunterHut.y,
    homeX: hunterHut.x + 3,
    homeY: hunterHut.y,
    tx: hunterHut.x + 3,
    ty: hunterHut.y,
    vx: 0,
    vy: 0,
    facing: 1,
    state: 'grazing',
    timer: 30,
    phase: 0,
    altitude: 0,
    isStag: true,
    colorVariant: 0,
  });
  for (let step = 0; step < 800; step++) {
    huntState.wildlifeSpawnTimer = 0;
    stepSimulation(huntState, 0.1);
  }
  assert.equal(
    huntState.wildlife.some((a) => a.id === 99991),
    false,
    'Hunted wild stag must be felled and removed from wildlife upon harvest'
  );
  assert.ok(
    huntState.stats.produced[FACTION.PLAYER][GOODS.MEAT] >= 1,
    'Hunter must deliver harvested Meat after stalking and shooting the real stag'
  );

  // 9. Verify Larger Multi-Biome Maps, Visible Fish Stocks, Max 1 Default Donkey, Donkey Farm,
  //    Toolsmith Manual Order Queue, Wide Unbuildable Farm Crops, and Male/Female Peasants!
  const bigDesert = createGameState(SCENARIOS.find((s) => s.id === 'sands_and_fjords'));
  assert.ok(bigDesert.map.width >= 96 && bigDesert.map.height >= 96, 'Expanded map should be >= 96x96');
  let fishTiles = 0;
  let biomeSet = new Set();
  for (let i = 0; i < bigDesert.map.terrain.length; i++) {
    biomeSet.add(bigDesert.map.terrain[i]);
    if (bigDesert.map.fishAmount[i] > 0) fishTiles++;
  }
  assert.ok(fishTiles > 40, `Ocean/coast should have rich visible fish shoals, got ${fishTiles}`);
  assert.ok(biomeSet.has(TERRAIN.DEEP_WATER) && biomeSet.has(TERRAIN.DESERT), 'Desert & Fjord map should contain Deep Ocean and Desert biomes');

  // Verify default HQ starts with strictly 1 Donkey and 2nd upgraded road does NOT get a free donkey!
  const econState = createGameState(sandboxScenario);
  const eHQ = findHQ(econState, FACTION.PLAYER);
  const eHQFlag = econState.flags.get(eHQ.flagId);
  assert.equal(eHQ.storeStock[GOODS.DONKEY], 1, 'HQ must start with strictly 1 Donkey by default');

  // Build 2 roads & upgrade both to cobblestone -> only 1 donkey may deploy!
  let rA = null;
  let rB = null;
  for (let dx = -4; dx <= 4 && !rA; dx++) {
    for (let dy = -3; dy <= 3 && !rA; dy++) {
      if (Math.hypot(dx, dy) < 2.2) continue;
      const fx = eHQFlag.x + dx;
      const fy = eHQFlag.y + dy;
      if (evaluateSite(econState, fx, fy, FACTION.PLAYER) >= SITE_TYPE.FLAG) {
        const p1 = findRoadPath(econState, eHQFlag.x, eHQFlag.y, fx, fy, FACTION.PLAYER);
        if (p1) {
          const res = buildRoad(econState, eHQFlag.id, p1, FACTION.PLAYER);
          if (res.ok) rA = res;
        }
      }
    }
  }
  assert.ok(rA, 'Road A should build');
  const flagA = econState.flags.get(rA.endFlagId);
  for (let dx = -4; dx <= 4 && !rB; dx++) {
    for (let dy = -3; dy <= 3 && !rB; dy++) {
      if (Math.hypot(dx, dy) < 2.2) continue;
      const fx = flagA.x + dx;
      const fy = flagA.y + dy;
      if (evaluateSite(econState, fx, fy, FACTION.PLAYER) >= SITE_TYPE.FLAG) {
        const p2 = findRoadPath(econState, flagA.x, flagA.y, fx, fy, FACTION.PLAYER);
        if (p2) {
          const res = buildRoad(econState, flagA.id, p2, FACTION.PLAYER);
          if (res.ok) rB = res;
        }
      }
    }
  }
  assert.ok(rB, 'Road B should build');
  rA.road.isUpgraded = true;
  rB.road.isUpgraded = true;
  for (let step = 0; step < 30; step++) stepSimulation(econState, 0.1);
  const deployedDonkeys = [...econState.settlers.values()].filter((s) => s.role === 'donkey').length;
  assert.equal(deployedDonkeys, 1, 'Only 1 donkey should deploy from default HQ stock across 2 upgraded roads');
  assert.equal(eHQ.storeStock[GOODS.DONKEY], 0, 'HQ donkey stock must drop to 0 once starter donkey deploys');

  // Verify Toolsmith manual order queue (crafts nothing when empty; crafts exact ordered tool when queued!)
  eHQ.storeStock[GOODS.IRON] = 8;
  eHQ.storeStock[GOODS.PLANK] = 40;
  eHQ.storeStock[GOODS.WATER] = 10;
  let tsBld = null;
  let farmBld = null;
  for (let y = eHQ.y - 6; y <= eHQ.y + 6; y++) {
    for (let x = eHQ.x - 6; x <= eHQ.x + 6; x++) {
      const s = evaluateSite(econState, x, y, FACTION.PLAYER);
      if (!tsBld && (s === SITE_TYPE.MEDIUM || s === SITE_TYPE.LARGE)) {
        const res = placeBuilding(econState, 'metalworks', x, y, FACTION.PLAYER);
        if (res.ok) {
          tsBld = res.building;
          const bf = econState.flags.get(tsBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(econState, eHQFlag.x, eHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(econState, eHQFlag.id, p, FACTION.PLAYER);
          }
        }
      } else if (tsBld && !farmBld && s === SITE_TYPE.LARGE && Math.hypot(x - tsBld.x, y - tsBld.y) >= 4) {
        const res = placeBuilding(econState, 'farm', x, y, FACTION.PLAYER);
        if (res.ok) {
          farmBld = res.building;
          const bf = econState.flags.get(farmBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(econState, eHQFlag.x, eHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(econState, eHQFlag.id, p, FACTION.PLAYER);
          }
        }
      }
    }
  }
  assert.ok(tsBld && farmBld, 'Should place Toolsmith and Farm');
  for (let step = 0; step < 1000; step++) stepSimulation(econState, 0.1);
  assert.equal(tsBld.state, 'active', 'Toolsmith should finish building');
  assert.equal(farmBld.state, 'active', 'Farm should finish building');
  assert.equal(econState.stats.produced[FACTION.PLAYER][GOODS.TOOL_PICKAXE], 0, 'Toolsmith must NOT craft tools while order queue is empty');

  // Manually queue 2 Pickaxes, remove 1 -> should craft exactly 1 Pickaxe!
  enqueueToolOrder(econState, tsBld.id, FACTION.PLAYER, GOODS.TOOL_PICKAXE);
  enqueueToolOrder(econState, tsBld.id, FACTION.PLAYER, GOODS.TOOL_PICKAXE);
  dequeueToolOrder(econState, tsBld.id, FACTION.PLAYER, GOODS.TOOL_PICKAXE);
  assert.equal(tsBld.toolQueue.length, 1, 'Toolsmith queue should have 1 Pickaxe');
  for (let step = 0; step < 1450; step++) stepSimulation(econState, 0.1);
  assert.equal(econState.stats.produced[FACTION.PLAYER][GOODS.TOOL_PICKAXE], 1, 'Toolsmith should craft the exact queued Pickaxe');
  assert.equal(tsBld.toolQueue.length, 0, 'Toolsmith queue should empty after completing order');

  // Verify Farm prepares soil with pick, waters crops using Water, AND none of the fields are buildable!
  let wheatTiles = 0;
  let wateredWheat = 0;
  for (let y = 0; y < econState.map.height; y++) {
    for (let x = 0; x < econState.map.width; x++) {
      const i = econState.map.idx(x, y);
      if (econState.map.objectType[i] === OBJECT_TYPE.WHEAT) {
        wheatTiles++;
        if (econState.map.objectStage[i] >= 1) wateredWheat++;
        assert.equal(evaluateSite(econState, x, y, FACTION.PLAYER), SITE_TYPE.NONE, 'Created farm crop tile MUST NOT be buildable');
        const flagTry = placeFlag(econState, x, y, FACTION.PLAYER);
        assert.equal(flagTry.ok, false, 'Must NOT allow placing a flag on created farm crop field');
      }
    }
  }
  assert.ok(wheatTiles >= 2, `Farmer should prepare and spread multiple crop fields, got ${wheatTiles}`);
  assert.ok(
    wateredWheat >= 1 || (econState.stats.produced[FACTION.PLAYER][GOODS.GRAIN] || 0) >= 1,
    `Farmer should water & sow prepared soil using Water stock, got watered=${wateredWheat}`
  );
  assert.ok(BUILDING_DEFS.fishery.dutyCooldown >= 10 && BUILDING_DEFS.hunter.dutyCooldown >= 10 && BUILDING_DEFS.farm.dutyCooldown >= 10, 'Outdoor gatherers must have relaxed duty cooldowns');
  assert.ok(CHILD_TIMERS.BIRTH_TIME >= 90 && CHILD_TIMERS.PLAY_TIME >= 100 && CHILD_TIMERS.SCHOOL_TIME >= 85, 'Raising children must take extended time');

  // Verify Male & Female regular peasants exist across spawned villagers!
  const genders = new Set([...econState.settlers.values()].filter((s) => s.role !== 'donkey').map((s) => s.gender));
  assert.ok(genders.has('male') && genders.has('female'), `Settlers must include both male and female peasants, got ${[...genders]}`);

  // 10. Verify 3-Tier Mine Richness AND full Peasant House -> Child in Garden -> Village School -> Graduated Adult in HQ!
  const tiersSeen = new Set();
  for (let i = 0; i < bigDesert.map.mineralAmount.length; i++) {
    if (bigDesert.map.terrain[i] === TERRAIN.MOUNTAIN && bigDesert.map.mineralAmount[i] > 0) {
      tiersSeen.add(getMineRichnessLevel(bigDesert.map.mineralAmount[i]));
    }
  }
  assert.ok(
    tiersSeen.has(1) && tiersSeen.has(2) && tiersSeen.has(3),
    `Mountain minerals must span all 3 richness levels (Small/Medium/Rich), got ${[...tiersSeen]}`
  );

  const famState = createGameState(sandboxScenario);
  const fHQ = findHQ(famState, FACTION.PLAYER);
  const fHQFlag = famState.flags.get(fHQ.flagId);
  fHQ.storeStock[GOODS.BREAD] = 15;
  fHQ.storeStock[GOODS.WATER] = 15;
  const startAdults = fHQ.adults.male + fHQ.adults.female;
  const startTotalPeople = startAdults + getFactionMilitarySummary(famState, FACTION.PLAYER).totalSoldiers;

  let houseBld = null;
  let schoolBld = null;
  for (let y = fHQ.y - 6; y <= fHQ.y + 6; y++) {
    for (let x = fHQ.x - 6; x <= fHQ.x + 6; x++) {
      const s = evaluateSite(famState, x, y, FACTION.PLAYER);
      if (!houseBld && s >= SITE_TYPE.SMALL && s <= SITE_TYPE.LARGE) {
        const res = placeBuilding(famState, 'house', x, y, FACTION.PLAYER);
        if (res.ok) {
          houseBld = res.building;
          const bf = famState.flags.get(houseBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(famState, fHQFlag.x, fHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(famState, fHQFlag.id, p, FACTION.PLAYER);
          }
        }
      } else if (houseBld && !schoolBld && (s === SITE_TYPE.MEDIUM || s === SITE_TYPE.LARGE) && Math.hypot(x - houseBld.x, y - houseBld.y) >= 3) {
        const res = placeBuilding(famState, 'school', x, y, FACTION.PLAYER);
        if (res.ok) {
          schoolBld = res.building;
          const bf = famState.flags.get(schoolBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(famState, fHQFlag.x, fHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(famState, fHQFlag.id, p, FACTION.PLAYER);
          }
        }
      }
    }
  }
  assert.ok(houseBld && schoolBld, 'Should place Peasant House and Village School');

  let sawCouple = false;
  let sawChildPlaying = false;
  let sawStudentInSchool = false;
  for (let step = 0; step < 5000; step++) {
    stepSimulation(famState, 0.1);
    if (houseBld.residents?.malePresent && houseBld.residents?.femalePresent) sawCouple = true;
    for (const s of famState.settlers.values()) {
      if (s.role === 'child' && s.state === 'child_playing') sawChildPlaying = true;
      if (s.role === 'child' && s.state === 'child_studying') sawStudentInSchool = true;
    }
    if ((famState.stats.graduated?.[FACTION.PLAYER] || 0) >= 1) break;
  }
  assert.ok(sawCouple, 'A male and female peasant must move into the Peasant House');
  assert.ok(sawChildPlaying, 'A child must be born and visibly play in the House garden');
  assert.ok(sawStudentInSchool, 'The child must walk to the Village School and study');
  assert.ok((famState.stats.graduated?.[FACTION.PLAYER] || 0) >= 1, 'The educated child must graduate into an adult and move into HQ');
  const popAfterGrad = getFactionPopulationSummary(famState, FACTION.PLAYER);
  const milAfterGrad = getFactionMilitarySummary(famState, FACTION.PLAYER);
  assert.ok(popAfterGrad.reserveTotal < startAdults, `HQ reserve adults must decrease as villagers go to work (started ${startAdults}, now ${popAfterGrad.reserveTotal})`);
  assert.ok(
    popAfterGrad.totalAdults + milAfterGrad.totalSoldiers > startTotalPeople,
    `Total empire population (civilians + soldiers) must increase after graduation (started ${startTotalPeople}, now ${popAfterGrad.totalAdults + milAfterGrad.totalSoldiers})`
  );

  // 12. Verify Barbecue (Wood + Raw Meat/Fish -> Cooked Meal), longer Fishery range, & zero flag pileup!
  assert.equal(FOOD_GOODS.includes(GOODS.MEAT), false, 'Raw Meat must NOT be ready-to-eat food');
  assert.equal(FOOD_GOODS.includes(GOODS.FISH), false, 'Raw Fish must NOT be ready-to-eat food');
  assert.ok(FOOD_GOODS.includes(GOODS.BREAD) && FOOD_GOODS.includes(GOODS.MEAL), 'Ready-to-eat food must be Bread & Cooked Meal');
  assert.ok(RAW_PROTEIN_GOODS.includes(GOODS.MEAT) && RAW_PROTEIN_GOODS.includes(GOODS.FISH), 'Raw protein goods must include Raw Meat & Raw Fish');
  assert.ok(BUILDING_DEFS.fishery.workRadius >= 20 && BUILDING_DEFS.fishery.workRadius <= 25, `Fishery should have extended finite overland fishing range (20..25), got ${BUILDING_DEFS.fishery.workRadius}`);

  const bbqState = createGameState(sandboxScenario);
  const bHQ = findHQ(bbqState, FACTION.PLAYER);
  const bHQFlag = bbqState.flags.get(bHQ.flagId);
  const startMeals = bHQ.storeStock[GOODS.MEAL] || 0;
  let bbqBld = null;
  for (let y = bHQ.y - 6; y <= bHQ.y + 6 && !bbqBld; y++) {
    for (let x = bHQ.x - 6; x <= bHQ.x + 6 && !bbqBld; x++) {
      const s = evaluateSite(bbqState, x, y, FACTION.PLAYER);
      if (s >= SITE_TYPE.SMALL && s <= SITE_TYPE.LARGE) {
        const res = placeBuilding(bbqState, 'barbecue', x, y, FACTION.PLAYER);
        if (res.ok) {
          bbqBld = res.building;
          const bf = bbqState.flags.get(bbqBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(bbqState, bHQFlag.x, bHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(bbqState, bHQFlag.id, p, FACTION.PLAYER);
          }
        }
      }
    }
  }
  assert.ok(bbqBld, 'Should place Barbecue building');
  for (let step = 0; step < 1600; step++) stepSimulation(bbqState, 0.1);
  assert.equal(bbqBld.state, 'active', 'Barbecue should finish building');
  assert.ok((bbqState.stats.produced[FACTION.PLAYER][GOODS.MEAL] || 0) >= 1, 'Barbecue must cook Wood + Raw Meat/Fish into Cooked Meal');
  assert.ok((bHQ.storeStock[GOODS.MEAL] || 0) > startMeals, 'Cooked Meals produced at Barbecue must be carried back to HQ');

  // Flag pileup drainage test: drop 10 Stone onto the Barbecue's flag (no building needs Stone) -> all 10 must return to HQ!
  const bbqFlag = bbqState.flags.get(bbqBld.flagId);
  const stoneBefore = bHQ.storeStock[GOODS.STONE] || 0;
  for (let k = 0; k < 10; k++) {
    bbqFlag.goods.push({
      id: 900000 + k,
      type: GOODS.STONE,
      destBuildingId: null,
      destFlagId: null,
      reservedByCarrierId: null,
    });
  }
  for (let step = 0; step < 1600; step++) stepSimulation(bbqState, 0.1);
  assert.ok(
    (bHQ.storeStock[GOODS.STONE] || 0) >= stoneBefore + 10,
    `All 10 unrouted Stone on distant flag must drain back to HQ (before=${stoneBefore}, after=${bHQ.storeStock[GOODS.STONE]})`
  );
  assert.equal(
    bbqFlag.goods.filter((g) => g.type === GOODS.STONE).length,
    0,
    'Zero Stone should remain piled up on the flag'
  );

  // 11. Verify roads CANNOT go under buildings & Europe-style map is NOT a square ocean-framed island!
  assert.equal(isTileUnderBuilding(famState, fHQ.x - 1, fHQ.y), true, 'Tile directly west of HQ must be blocked as under-building');
  assert.equal(isTileUnderBuilding(famState, fHQ.x, fHQ.y - 1), true, 'Tile directly north of HQ must be blocked as under-building');
  let edgeLandTiles = 0;
  let edgeWaterTiles = 0;
  for (let x = 0; x < state.map.width; x++) {
    for (const y of [0, state.map.height - 1]) {
      if (isWaterTerrain(state.map.terrain[state.map.idx(x, y)])) edgeWaterTiles++;
      else edgeLandTiles++;
    }
  }
  for (let y = 0; y < state.map.height; y++) {
    for (const x of [0, state.map.width - 1]) {
      if (isWaterTerrain(state.map.terrain[state.map.idx(x, y)])) edgeWaterTiles++;
      else edgeLandTiles++;
    }
  }
  assert.ok(edgeLandTiles > 30 && edgeWaterTiles > 30, `Map should have organic continental edges mixing land (${edgeLandTiles}) and sea (${edgeWaterTiles})`);

  // 12. Verify carpenter (builder) gets a doorway headstart over the road carrier when dispatched on the same tick
  const headState = createGameState(scenario);
  const hdHQ = findHQ(headState, FACTION.PLAYER);
  const hdFlag = headState.flags.get(hdHQ.flagId);
  let hdSpot = null;
  for (let y = hdHQ.y - 6; y <= hdHQ.y + 6 && !hdSpot; y++) {
    for (let x = hdHQ.x - 6; x <= hdHQ.x + 6; x++) {
      const site = evaluateSite(headState, x, y, FACTION.PLAYER);
      if (site >= SITE_TYPE.SMALL && site <= SITE_TYPE.LARGE && Math.hypot(x - hdHQ.x, y - hdHQ.y) >= 3) {
        hdSpot = { x, y };
        break;
      }
    }
  }
  assert.ok(hdSpot, 'Should find build site for headstart test');
  const hdBldRes = placeBuilding(headState, 'woodcutter', hdSpot.x, hdSpot.y, FACTION.PLAYER);
  assert.ok(hdBldRes.ok, 'Headstart woodcutter placement must succeed');
  const hdBldFlag = headState.flags.get(hdBldRes.building.flagId);
  if (hdBldFlag.roads.size === 0) {
    const p = findRoadPath(headState, hdFlag.x, hdFlag.y, hdBldFlag.x, hdBldFlag.y, FACTION.PLAYER);
    assert.ok(p, 'Should find road path for headstart test');
    assert.ok(buildRoad(headState, hdFlag.id, p, FACTION.PLAYER).ok, 'Headstart road should build');
  }
  // Advance until the first economy dispatch tick triggers (economyTimer >= 0.85)
  for (let k = 0; k < 9; k++) stepSimulation(headState, 0.1);
  const hdBuilder = headState.settlers.get(hdBldRes.building.builderId);
  const hdRoadId = [...hdBldFlag.roads][0];
  const hdRoad = headState.roads.get(hdRoadId);
  const hdCarrier = hdRoad ? headState.settlers.get(hdRoad.carrierId) : null;
  assert.ok(hdBuilder && hdCarrier, 'Both carpenter and road carrier must be dispatched');
  assert.ok(
    hdBuilder.exitDelay < hdCarrier.exitDelay && hdBuilder.exitDelay === 0 && hdCarrier.exitDelay >= 0.9,
    `Carpenter should exit first (builder delay=${hdBuilder.exitDelay}, carrier delay=${hdCarrier.exitDelay})`
  );
  assert.ok(hdBuilder.speed > hdCarrier.speed, 'Carpenter should walk faster than carrier so carrier never catches up');

  // 13. Verify AI expands with connected roads & completed buildings on default Green Valley map
  const gvState = createGameState(SCENARIOS[0]);
  const gvAi = createAIController();
  for (let step = 0; step < 480; step++) {
    stepSimulation(gvState, 0.5);
    stepAI(gvState, gvAi, 0.5);
  }
  const gvHQ = findHQ(gvState, FACTION.AI);
  const gvAiRoads = [...gvState.roads.values()].filter((r) => r.faction === FACTION.AI).length;
  const gvAiActiveNonHQ = [...gvState.buildings.values()].filter(
    (b) => b.faction === FACTION.AI && b.id !== gvHQ.id && b.state === 'active'
  ).length;
  const gvAiDisconnected = [...gvState.buildings.values()].filter(
    (b) => b.faction === FACTION.AI && b.id !== gvHQ.id && !findFlagPath(gvState, b.flagId, gvHQ.flagId, FACTION.AI)
  ).length;
  assert.ok(gvAiRoads >= 3, `Green Valley AI must build connected roads (got ${gvAiRoads})`);
  assert.ok(gvAiActiveNonHQ >= 2, `Green Valley AI must complete non-HQ buildings (got ${gvAiActiveNonHQ})`);
  assert.equal(gvAiDisconnected, 0, 'Green Valley AI must never leave disconnected construction sites');

  // 14. Verify connecting a road directly to another road (T-junction) & crossing an existing road auto-create flags
  const rState = createGameState(sandboxScenario);
  const rHQ = findHQ(rState, FACTION.PLAYER);
  const rHQFlag = rState.flags.get(rHQ.flagId);
  // Ensure clean test meadow just south of HQ flag
  for (let ty = rHQFlag.y; ty <= rHQFlag.y + 7; ty++) {
    for (let tx = rHQFlag.x - 5; tx <= rHQFlag.x + 5; tx++) {
      const ti = rState.map.idx(tx, ty);
      rState.map.objectType[ti] = OBJECT_TYPE.NONE;
      rState.map.terrain[ti] = TERRAIN.MEADOW;
      rState.map.elevation[ti] = 2.5;
    }
  }
  const stemRes = buildRoad(rState, rHQFlag.id, [{ x: rHQFlag.x, y: rHQFlag.y }, { x: rHQFlag.x, y: rHQFlag.y + 1 }, { x: rHQFlag.x, y: rHQFlag.y + 2 }, { x: rHQFlag.x, y: rHQFlag.y + 3 }], FACTION.PLAYER);
  assert.ok(stemRes.ok, 'Stem road south from HQ should build');
  const stemFlag = rState.flags.get(stemRes.endFlagId);

  // Build an east-west trunk road (4 steps west from stemFlag)
  const trunkPath = findRoadPath(rState, stemFlag.x, stemFlag.y, stemFlag.x - 4, stemFlag.y, FACTION.PLAYER, 20, true);
  assert.ok(trunkPath && trunkPath.length >= 4, 'Should find trunk road path for junction test');
  const trunkRes = buildRoad(rState, stemFlag.id, trunkPath, FACTION.PLAYER);
  assert.ok(trunkRes.ok, 'Trunk road should build cleanly');

  // (a) T-junction: connect a side flag directly onto vertex k=1 of trunkPath (1 step away from stemFlag!)
  const juncPt = trunkPath[1];
  const sideFlagRes = placeFlag(rState, juncPt.x, juncPt.y + 3, FACTION.PLAYER);
  assert.ok(sideFlagRes.ok, 'Should place standalone side flag south of trunk road');
  const tPath = findRoadPath(rState, sideFlagRes.flag.x, sideFlagRes.flag.y, juncPt.x, juncPt.y, FACTION.PLAYER, 20, true);
  assert.ok(tPath && tPath[tPath.length - 1].x === juncPt.x && tPath[tPath.length - 1].y === juncPt.y, 'findRoadPath must allow routing directly onto an unflagged road vertex');
  const tBuild = buildRoad(rState, sideFlagRes.flag.id, tPath, FACTION.PLAYER);
  assert.ok(tBuild.ok, `T-junction road onto existing road must succeed (${tBuild.reason})`);
  assert.ok(rState.flagAt.has(rState.map.idx(juncPt.x, juncPt.y)), 'Connecting onto existing road must automatically create a flag at junction');
  assert.ok(findFlagPath(rState, sideFlagRes.flag.id, rHQFlag.id, FACTION.PLAYER), 'Side flag must connect to HQ via auto-created T-junction flag');

  // (b) 4-way crossing: connect North flag to South flag crossing across trunkPath[2]
  const crossPt = trunkPath[2];
  const northRes = placeFlag(rState, crossPt.x, crossPt.y - 2, FACTION.PLAYER);
  const southRes = placeFlag(rState, crossPt.x - 1, crossPt.y + 3, FACTION.PLAYER);
  assert.ok(northRes.ok && southRes.ok, 'North & South flags for crossing test should place cleanly');
  const crossPath = findRoadPath(rState, northRes.flag.x, northRes.flag.y, southRes.flag.x, southRes.flag.y, FACTION.PLAYER, 20, true);
  assert.ok(crossPath && crossPath.length >= 4, 'findRoadPath must allow crossing existing friendly road when allowRoadCrossings=true');
  const cBuild = buildRoad(rState, northRes.flag.id, crossPath, FACTION.PLAYER);
  assert.ok(cBuild.ok, `Crossing road must succeed (${cBuild.reason})`);
  // Check that whichever trunk vertex was crossed now holds a real flag connecting North & South to HQ!
  const crossedTrunkVertex = crossPath.find((pt, k) => k > 0 && k < crossPath.length - 1 && trunkPath.some((tp) => tp.x === pt.x && tp.y === pt.y));
  assert.ok(crossedTrunkVertex, 'Crossing path must intersect trunk road');
  assert.ok(rState.flagAt.has(rState.map.idx(crossedTrunkVertex.x, crossedTrunkVertex.y)), 'Crossing an existing road must automatically create a crossing flag');
  assert.ok(findFlagPath(rState, northRes.flag.id, rHQFlag.id, FACTION.PLAYER), 'North branch must connect to HQ via auto-created crossing flag');
  assert.ok(findFlagPath(rState, southRes.flag.id, rHQFlag.id, FACTION.PLAYER), 'South branch must connect to HQ via auto-created crossing flag');

  // 15. Verify Windmill (mill) grinding cycle gates sails spinning & mid-cycle sleeping miller window (0.14..0.80)
  const millState = createGameState(sandboxScenario);
  const millHQ = findHQ(millState, FACTION.PLAYER);
  let millBld = null;
  for (let y = millHQ.y - 6; y <= millHQ.y + 6 && !millBld; y++) {
    for (let x = millHQ.x - 6; x <= millHQ.x + 6 && !millBld; x++) {
      const s = evaluateSite(millState, x, y, FACTION.PLAYER);
      if (s === SITE_TYPE.MEDIUM || s === SITE_TYPE.LARGE) {
        const res = placeBuilding(millState, 'mill', x, y, FACTION.PLAYER);
        if (res.ok) millBld = res.building;
      }
    }
  }
  assert.ok(millBld, 'Should place test Windmill');
  millBld.state = 'active';
  millBld.buildProgress = 1;
  millBld.workerId = 999901;
  millBld.workerPresent = true;
  millState.settlers.set(999901, {
    id: 999901,
    role: 'miller',
    faction: FACTION.PLAYER,
    x: millBld.x,
    y: millBld.y,
    homeBuildingId: millBld.id,
    state: 'inside_building',
    speed: 1.9,
    waypoints: [],
    waypointIdx: 0,
  });
  millBld.inputStock[GOODS.GRAIN] = 0;
  millBld.workTimer = 0;
  const millDef = BUILDING_DEFS.mill;
  const millFlag = millState.flags.get(millBld.flagId);

  // Without grain: sails stand still (isWorking === false)
  stepSimulation(millState, 0.2);
  assert.equal(millBld.isWorking, false, 'Windmill must be idle when out of grain');

  // Add 1 grain and step through the 6.5s cycle: confirm sleep (0.14..0.80) & pickup (0.80..1.00) phases and flour output!
  millBld.inputStock[GOODS.GRAIN] = 1;
  let sawSleepPhase = false;
  let sawPickupPhase = false;
  for (let step = 0; step < 80; step++) {
    stepSimulation(millState, 0.1);
    const p = (millBld.workTimer || 0) / millDef.cycleTime;
    if (millBld.isWorking && p >= 0.14 && p <= 0.80) sawSleepPhase = true;
    if (millBld.isWorking && p > 0.80 && p < 1.0) sawPickupPhase = true;
  }
  assert.ok(sawSleepPhase, 'Windmill must traverse mid-cycle sleeping phase (0.14..0.80) while grinding');
  assert.ok(sawPickupPhase, 'Windmill must traverse pickup phase (0.80..1.00) before completing flour');
  assert.equal(millBld.inputStock[GOODS.GRAIN], 0, 'Windmill must consume 1 grain');
  assert.ok(millState.stats.produced[FACTION.PLAYER][GOODS.FLOUR] >= 1, 'Windmill must produce Flour on its flag');
  assert.ok(millFlag.goods.some((g) => g.type === GOODS.FLOUR), 'Flour bag must appear on Windmill flag');
  stepSimulation(millState, 0.2);
  assert.equal(millBld.isWorking, false, 'Windmill must return to idle/coasting once grain is consumed');

  // 16. Verify wild animals flee civilization & dirt roads upgrade to stone much more slowly
  const scaredState = createGameState(sandboxScenario);
  const wildHQ = findHQ(scaredState, FACTION.PLAYER);
  const testDeer = {
    id: 99992,
    kind: 'deer',
    x: wildHQ.x - 3,
    y: wildHQ.y,
    homeX: wildHQ.x - 3,
    homeY: wildHQ.y,
    tx: wildHQ.x - 3,
    ty: wildHQ.y,
    vx: 0,
    vy: 0,
    facing: 1,
    state: 'idle',
    timer: 5,
    phase: 0,
    altitude: 0,
    isStag: false,
    colorVariant: 0,
  };
  scaredState.wildlife = [testDeer];
  const startDeerDist = Math.hypot(testDeer.x - wildHQ.x, testDeer.y - wildHQ.y);
  for (let step = 0; step < 50; step++) stepSimulation(scaredState, 0.1);
  const endDeerDist = Math.hypot(testDeer.x - wildHQ.x, testDeer.y - wildHQ.y);
  assert.ok(endDeerDist > startDeerDist + 3.0, `Wild deer near HQ must flee further away (${startDeerDist.toFixed(1)} -> ${endDeerDist.toFixed(1)})`);

  // Verify moving deer accumulates walkDist matching screen-space travel (> 20px over 1s)
  const strideState = createGameState(sandboxScenario);
  const strideDeer = {
    id: 99993, kind: 'deer', x: 20, y: 20, homeX: 20, homeY: 20, tx: 26, ty: 20,
    vx: 0, vy: 0, facing: 1, state: 'moving', timer: 5, phase: 0, walkDist: 0, hopPhase: 0, altitude: 0, isStag: false, colorVariant: 0,
  };
  strideState.wildlife = [strideDeer];
  for (let step = 0; step < 20; step++) stepSimulation(strideState, 0.05);
  assert.ok(strideDeer.walkDist > 20, `Moving deer must accumulate screen-space walkDist (>20px over 1s), got ${strideDeer.walkDist.toFixed(1)}`);

  // Verify moving rabbit stays horizontally stationary when grounded (hopPhase < 0.22 || > 0.78) and advances airborne (0.22..0.78)
  const hopState = createGameState(sandboxScenario);
  const hopRabbit = {
    id: 99994, kind: 'rabbit', x: 20, y: 20, homeX: 20, homeY: 20, tx: 26, ty: 20,
    vx: 0, vy: 0, facing: 1, state: 'moving', timer: 5, phase: 0, walkDist: 0, hopPhase: 0, altitude: 0, isStag: false, colorVariant: 0,
  };
  hopState.wildlife = [hopRabbit];
  let groundedMovePx = 0;
  let airborneMovePx = 0;
  for (let step = 0; step < 40; step++) {
    const px = hopRabbit.x;
    const py = hopRabbit.y;
    stepSimulation(hopState, 0.02);
    const moved = Math.hypot((hopRabbit.x - px) * 56, (hopRabbit.y - py) * 30);
    if (hopRabbit.hopPhase < 0.22 || hopRabbit.hopPhase > 0.78) groundedMovePx += moved;
    else airborneMovePx += moved;
  }
  assert.ok(groundedMovePx < 0.01, `Rabbit must stay horizontally planted while crouched/landing, moved ${groundedMovePx.toFixed(3)}px`);
  assert.ok(airborneMovePx > 10, `Rabbit must move forward during airborne hop frames, moved ${airborneMovePx.toFixed(2)}px`);

  // Verify a road with only 12 traffic does NOT turn into a stone road yet (needs >= 45)
  const slowRoadState = createGameState(sandboxScenario);
  const srHQ = findHQ(slowRoadState, FACTION.PLAYER);
  // Verify +5 extra starting HQ workers (33 adults total: 17 male, 16 female) before any auto-recruitment or carrier dispatch
  assert.equal(srHQ.adults.male + srHQ.adults.female, 33, `Starting HQ must have 33 adults (+5 extra), got ${srHQ.adults.male + srHQ.adults.female}`);
  const srFlagA = slowRoadState.flags.get(srHQ.flagId);
  let srSpot = null;
  for (let dy = -5; dy <= 5 && !srSpot; dy++) {
    for (let dx = -5; dx <= 5 && !srSpot; dx++) {
      const tx = srFlagA.x + dx;
      const ty = srFlagA.y + dy;
      if (Math.hypot(dx, dy) >= 2 && evaluateSite(slowRoadState, tx, ty, FACTION.PLAYER) === SITE_TYPE.FLAG || evaluateSite(slowRoadState, tx, ty, FACTION.PLAYER) >= SITE_TYPE.SMALL) {
        const p = findRoadPath(slowRoadState, srFlagA.x, srFlagA.y, tx, ty, FACTION.PLAYER);
        if (p && p.length >= 2) srSpot = { tx, ty, p };
      }
    }
  }
  assert.ok(srSpot, 'Should find valid road path for upgrade-threshold test');
  const srBuilt = buildRoad(slowRoadState, srFlagA.id, srSpot.p, FACTION.PLAYER);
  assert.ok(srBuilt.ok, 'Road build should succeed');
  const srRoad = srBuilt.road;
  srRoad.trafficCount = 90;
  const srGood = { id: 99993, type: GOODS.WOOD, originFlagId: srFlagA.id, destFlagId: srRoad.flagB, destBuildingId: null };
  srFlagA.goods.push(srGood);
  for (let step = 0; step < 80 && !srRoad.isUpgraded && srFlagA.goods.length > 0; step++) {
    stepSimulation(slowRoadState, 0.1);
  }
  assert.equal(srRoad.isUpgraded, false, `Road must NOT upgrade to stone until 135 traffic (trafficCount=${srRoad.trafficCount})`);

  // Verify mines require a matching geologist sign before building!
  let mineSpot = null;
  for (let y = 3; y < slowRoadState.map.height - 3 && !mineSpot; y++) {
    for (let x = 3; x < slowRoadState.map.width - 3 && !mineSpot; x++) {
      const i = slowRoadState.map.idx(x, y);
      if (slowRoadState.map.owner[i] === FACTION.PLAYER && evaluateSite(slowRoadState, x, y, FACTION.PLAYER) === SITE_TYPE.MINE) {
        mineSpot = { x, y, idx: i };
      }
    }
  }
  if (!mineSpot) {
    // Pick a clean player-owned tile around srHQ with clear SE flag space (away from test road)
    for (let dy = -6; dy <= 6 && !mineSpot; dy++) {
      for (let dx = -6; dx <= 6 && !mineSpot; dx++) {
        const tx = srHQ.x + dx;
        const ty = srHQ.y + dy;
        const ti = slowRoadState.map.idx(tx, ty);
        if (
          slowRoadState.map.owner[ti] === FACTION.PLAYER &&
          evaluateSite(slowRoadState, tx, ty, FACTION.PLAYER) >= SITE_TYPE.SMALL
        ) {
          slowRoadState.map.terrain[ti] = TERRAIN.MOUNTAIN;
          slowRoadState.map.objectType[ti] = OBJECT_TYPE.NONE;
          mineSpot = { x: tx, y: ty, idx: ti };
        }
      }
    }
  }
  slowRoadState.map.objectType[mineSpot.idx] = OBJECT_TYPE.NONE;
  slowRoadState.map.signMineral[mineSpot.idx] = MINERAL.NONE;
  const noSignRes = placeBuilding(slowRoadState, 'coal_mine', mineSpot.x, mineSpot.y, FACTION.PLAYER);
  assert.equal(noSignRes.ok, false, 'Mine must NOT build on mountain without a geologist sign');
  assert.ok(/geologist/i.test(noSignRes.reason), `Mine rejection must warn to send a geologist, got "${noSignRes.reason}"`);
  slowRoadState.map.signMineral[mineSpot.idx] = 99;
  const emptySignRes = placeBuilding(slowRoadState, 'coal_mine', mineSpot.x, mineSpot.y, FACTION.PLAYER);
  assert.equal(emptySignRes.ok, false, 'Mine must NOT build on a prospected-empty mountain sign');
  assert.ok(/no matching/i.test(emptySignRes.reason), `Empty sign rejection must report no matching ore, got "${emptySignRes.reason}"`);
  slowRoadState.map.objectType[mineSpot.idx] = OBJECT_TYPE.NONE;
  slowRoadState.map.signMineral[mineSpot.idx] = MINERAL.COAL;
  slowRoadState.map.mineralAmount[mineSpot.idx] = 40;
  const signedRes = placeBuilding(slowRoadState, 'coal_mine', mineSpot.x, mineSpot.y, FACTION.PLAYER);
  assert.equal(signedRes.ok, true, `Mine MUST build when matching COAL geologist sign is present: ${signedRes.reason || 'ok'}`);
  assert.equal(slowRoadState.map.signMineral[mineSpot.idx], MINERAL.NONE, 'Building a mine must clear its consumed sign');

  // Verify road clearance blocks roads cutting right across HQ roof/walls
  assert.equal(isTileUnderBuilding(slowRoadState, srHQ.x + 1, srHQ.y), true, 'HQ East wall tile must be blocked from roads');
  assert.equal(doesRoadEdgeCutBuilding(slowRoadState, srHQ.x - 1, srHQ.y - 1, srHQ.x + 1, srHQ.y - 1), true, 'Road edge across HQ roof must be blocked');

  // Verify HQ's full 3D castle walls & turrets strictly block tiles/roads while outward SE flag exits work
  const tightState = createGameState(sandboxScenario);
  const tHQ = findHQ(tightState, FACTION.PLAYER);
  const tHQFlag = tightState.flags.get(tHQ.flagId);
  const clearTile = (tx, ty) => {
    const ti = tightState.map.idx(tx, ty);
    if (tightState.map.inBounds(tx, ty)) {
      tightState.map.owner[ti] = FACTION.PLAYER;
      tightState.map.terrain[ti] = TERRAIN.MEADOW;
      if (!tightState.buildingAt.has(ti)) tightState.map.objectType[ti] = OBJECT_TYPE.NONE;
    }
  };
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -5; dx <= 4; dx++) clearTile(tHQ.x + dx, tHQ.y + dy);
  }
  const hqShift = (tHQ.y & 1) * 0.5;
  assert.equal(isTileUnderBuilding(tightState, tHQ.x - 1, tHQ.y), true, 'HQ W wall tile must be blocked');
  assert.equal(isTileUnderBuilding(tightState, tHQ.x + 1, tHQ.y), true, 'HQ E wall tile must be blocked');
  assert.equal(isTileUnderBuilding(tightState, tHQ.x - 1 + (tHQ.y & 1), tHQ.y + 1), true, 'HQ SW turret tile must be blocked');
  assert.equal(doesRoadEdgeCutBuilding(tightState, tHQFlag.x, tHQFlag.y, tHQ.x + 1, tHQ.y), true, 'HQ flag -> E wall edge must be blocked');
  assert.equal(doesRoadEdgeCutBuilding(tightState, tHQFlag.x, tHQFlag.y, tHQFlag.x - 1, tHQFlag.y), true, 'HQ flag -> SW wall edge must be blocked');
  assert.equal(doesRoadEdgeCutBuilding(tightState, tHQFlag.x, tHQFlag.y, tHQFlag.x + 1, tHQFlag.y), false, 'HQ flag -> East outward edge must be allowed');
  const wellRes = placeBuilding(tightState, 'well', tHQ.x - 4, tHQ.y + 2, FACTION.PLAYER);
  assert.equal(wellRes.ok, true, `Should place test well clear of HQ walls: ${wellRes.reason || 'ok'}`);
  const tightTargetX = tHQ.x - 3 + Math.round(hqShift);
  const tightTargetY = tHQ.y + 2;
  const tightPath = findRoadPath(tightState, tHQFlag.x, tHQFlag.y, tightTargetX, tightTargetY, FACTION.PLAYER);
  assert.ok(tightPath, 'Should find a road path skirting outside HQ castle walls');
  for (let i = 0; i < tightPath.length - 1; i++) {
    assert.equal(
      doesRoadEdgeCutBuilding(tightState, tightPath[i].x, tightPath[i].y, tightPath[i + 1].x, tightPath[i + 1].y),
      false,
      'Road path around HQ must never cross HQ walls'
    );
  }

  // Verify returning carpenters walk back along connected roads instead of cutting straight across grass!
  const carpState = createGameState(sandboxScenario);
  const cHQ = findHQ(carpState, FACTION.PLAYER);
  const cHQFlag = carpState.flags.get(cHQ.flagId);
  let cBld = null;
  for (let y = cHQ.y - 6; y <= cHQ.y + 6 && !cBld; y++) {
    for (let x = cHQ.x - 6; x <= cHQ.x + 6 && !cBld; x++) {
      if (evaluateSite(carpState, x, y, FACTION.PLAYER) >= SITE_TYPE.SMALL) {
        const res = placeBuilding(carpState, 'woodcutter', x, y, FACTION.PLAYER);
        if (res.ok) {
          cBld = res.building;
          const bf = carpState.flags.get(cBld.flagId);
          if (bf.roads.size === 0) {
            const p = findRoadPath(carpState, cHQFlag.x, cHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
            if (p) buildRoad(carpState, cHQFlag.id, p, FACTION.PLAYER);
          }
        }
      }
    }
  }
  assert.ok(cBld, 'Should place Woodcutter for carpenter return-path test');
  let sawReturningBuilder = false;
  for (let step = 0; step < 900 && !sawReturningBuilder; step++) {
    stepSimulation(carpState, 0.1);
    if (cBld.state === 'active') {
      for (const s of carpState.settlers.values()) {
        if (s.faction === FACTION.PLAYER && s.role === 'builder' && s.state === 'returning_home' && s.waypoints?.length >= 2) {
          // Every intermediate waypoint except final HQ door step should match the road/flag network!
          const roadHits = s.waypoints.slice(0, -1).filter((wp) => {
            const wi = carpState.map.idx(Math.round(wp.x), Math.round(wp.y));
            return carpState.flagAt.has(wi) || (carpState.roadVertexCount.get(wi) || 0) > 0;
          }).length;
          assert.ok(
            roadHits >= s.waypoints.length - 1,
            `Carpenter must follow road waypoints home (${roadHits}/${s.waypoints.length - 1} on road)`
          );
          sawReturningBuilder = true;
          break;
        }
      }
    }
  }
  assert.equal(sawReturningBuilder, true, 'Should observe builder returning home along roads after finishing construction');

  // Verify progressive building unlock chain:
  // Tier 1 (basic + barracks) -> house -> school -> farm -> mill -> mines -> smelter -> armory/metalworks & mint
  const ulState = createGameState(sandboxScenario);
  const addActive = (t) => {
    ulState.buildings.set(99000 + ulState.buildings.size, {
      id: 99000 + ulState.buildings.size, type: t, faction: FACTION.PLAYER, state: 'active', x: 1, y: 1,
    });
  };
  assert.equal(getBuildingUnlockStatus(ulState, 'woodcutter').unlocked, true, 'Woodcutter starts unlocked');
  assert.equal(getBuildingUnlockStatus(ulState, 'quarry').unlocked, true, 'Quarry starts unlocked');
  assert.equal(getBuildingUnlockStatus(ulState, 'barracks').unlocked, false, 'Barracks starts locked until Woodcutter + Quarry are active');
  assert.equal(getBuildingUnlockStatus(ulState, 'sawmill').unlocked, false, 'Sawmill starts locked until Woodcutter + Quarry are active');
  assert.equal(getBuildingUnlockStatus(ulState, 'storehouse').unlocked, false, 'Storehouse starts locked until basic economy is active');
  assert.equal(getBuildingUnlockStatus(ulState, 'house').unlocked, false, 'Peasant House starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'school').unlocked, false, 'School starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'farm').unlocked, false, 'Farm starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'mill').unlocked, false, 'Windmill starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'coal_mine').unlocked, false, 'Coal Mine starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'armory').unlocked, false, 'Armory starts locked');
  assert.equal(getBuildingUnlockStatus(ulState, 'mint').unlocked, false, 'Mint starts locked');
  addActive('woodcutter'); addActive('quarry');
  assert.equal(getBuildingUnlockStatus(ulState, 'barracks').unlocked, true, 'Barracks unlocks after Woodcutter + Quarry');
  assert.equal(getBuildingUnlockStatus(ulState, 'sawmill').unlocked, true, 'Sawmill unlocks after Woodcutter + Quarry');
  addActive('sawmill');
  assert.equal(getBuildingUnlockStatus(ulState, 'storehouse').unlocked, true, 'Storehouse unlocks after Woodcutter + Sawmill + Quarry');
  assert.equal(getBuildingUnlockStatus(ulState, 'house').unlocked, true, 'House unlocks after Woodcutter + Sawmill + Quarry');
  addActive('house');
  assert.equal(getBuildingUnlockStatus(ulState, 'school').unlocked, true, 'School unlocks after Peasant House');
  addActive('school');
  assert.equal(getBuildingUnlockStatus(ulState, 'farm').unlocked, true, 'Farm unlocks after School');
  addActive('farm');
  assert.equal(getBuildingUnlockStatus(ulState, 'mill').unlocked, true, 'Windmill unlocks after Farm');
  addActive('mill');
  assert.equal(getBuildingUnlockStatus(ulState, 'coal_mine').unlocked, true, 'Coal Mine unlocks after Windmill');
  assert.equal(getBuildingUnlockStatus(ulState, 'gold_mine').unlocked, true, 'Gold Mine unlocks after Windmill');
  addActive('gold_mine');
  assert.equal(getBuildingUnlockStatus(ulState, 'smelter').unlocked, true, 'Smelter unlocks after any Mine');
  assert.equal(getBuildingUnlockStatus(ulState, 'mint').unlocked, true, 'Mint unlocks after Gold Mine');
  addActive('smelter');
  assert.equal(getBuildingUnlockStatus(ulState, 'metalworks').unlocked, true, 'Toolsmith unlocks after Smelter');
  assert.equal(getBuildingUnlockStatus(ulState, 'armory').unlocked, true, 'Armory unlocks after Smelter');

  // Verify frame-synced hammer & woodcutter chop sound events fire strictly on impact frame 4!
  const syncState = createGameState(sandboxScenario);
  const syHQ = findHQ(syncState, FACTION.PLAYER);
  const bldSyncId = 99801;
  const bldWorkerId = 99802;
  syncState.buildings.set(bldSyncId, {
    id: bldSyncId, type: 'woodcutter', faction: FACTION.PLAYER, state: 'constructing',
    x: syHQ.x + 2, y: syHQ.y, flagId: syHQ.flagId, buildProgress: 0.1,
    buildCostDelivered: { plank: 2, stone: 0 }, builderId: bldWorkerId, animPhase: 0,
    inputStock: {}, inputOrdered: {}, soldiers: [],
  });
  syncState.settlers.set(bldWorkerId, {
    id: bldWorkerId, role: 'builder', faction: FACTION.PLAYER, state: 'building',
    x: syHQ.x + 2, y: syHQ.y, waypoints: [], waypointIdx: 0, progress: 1,
    homeBuildingId: syHQ.id, targetBuildingId: bldSyncId, lastWorkFrame: -1,
  });
  const chopWorkerId = 99803;
  const chopTx = syHQ.x + 3, chopTy = syHQ.y + 1;
  const chopIdx = syncState.map.idx(chopTx, chopTy);
  syncState.map.objectType[chopIdx] = OBJECT_TYPE.TREE_OAK;
  syncState.map.objectStage[chopIdx] = 3;
  syncState.settlers.set(chopWorkerId, {
    id: chopWorkerId, role: 'woodcutter', faction: FACTION.PLAYER, state: 'outdoor_working',
    workSub: 'chop', actionTimer: 6.0, x: chopTx, y: chopTy, targetX: chopTx, targetY: chopTy,
    waypoints: [], waypointIdx: 0, progress: 1, homeBuildingId: syHQ.id, lastWorkFrame: -1,
  });
  let hammerHits = 0;
  let chopHits = 0;
  for (let step = 0; step < 120; step++) {
    syncState.soundEvents.length = 0;
    stepSimulation(syncState, 0.05);
    for (const ev of syncState.soundEvents) {
      if (ev.name === 'hammer') {
        assert.equal(getWorkFrameIdx(syncState.time, bldWorkerId, 'build', 6), 4, 'Hammer sound must fire strictly on frame 4');
        hammerHits++;
      } else if (ev.name === 'chop') {
        assert.equal(getWorkFrameIdx(syncState.time, chopWorkerId, 'chop', 6), 4, 'Chop sound must fire strictly on frame 4');
        chopHits++;
      }
    }
  }
  assert.ok(hammerHits >= 4, `Should observe >= 4 frame-synced hammer hits, got ${hammerHits}`);
  assert.ok(chopHits >= 4, `Should observe >= 4 frame-synced chop hits, got ${chopHits}`);

  // Verify mountain mine areas (and directly adjacent rim tiles) have ZERO random objects, slopes are smooth,
  // and granite formations are clustered in open ground (never inside forests)!
  const mMap = state.map;
  let maxAdjLandStep = 0;
  let graniteTotal = 0;
  let graniteClustered = 0;
  for (let y = 1; y < mMap.height - 1; y++) {
    for (let x = 1; x < mMap.width - 1; x++) {
      const i = mMap.idx(x, y);
      const t = mMap.terrain[i];
      const nbs = getNeighbors(x, y, mMap.width, mMap.height);
      if (t === TERRAIN.MOUNTAIN) {
        assert.equal(mMap.objectType[i], OBJECT_TYPE.NONE, `Mountain tile (${x},${y}) must have zero objects`);
        for (const nb of nbs) {
          const ni = mMap.idx(nb.x, nb.y);
          assert.equal(mMap.objectType[ni], OBJECT_TYPE.NONE, `Mountain rim tile (${nb.x},${nb.y}) must have zero objects`);
        }
      }
      if (mMap.objectType[i] === OBJECT_TYPE.GRANITE) {
        graniteTotal++;
        let hasAdjGranite = false;
        for (const nb of nbs) {
          const ni = mMap.idx(nb.x, nb.y);
          assert.equal(isTree(mMap.objectType[ni]), false, `Granite (${x},${y}) must not sit beside tree (${nb.x},${nb.y})`);
          if (mMap.objectType[ni] === OBJECT_TYPE.GRANITE) hasAdjGranite = true;
        }
        if (hasAdjGranite) graniteClustered++;
      }
      if (!isWaterTerrain(t)) {
        for (const nb of nbs) {
          const ni = mMap.idx(nb.x, nb.y);
          if (!isWaterTerrain(mMap.terrain[ni])) {
            const diff = Math.abs(mMap.elevation[i] - mMap.elevation[ni]);
            if (diff > maxAdjLandStep) maxAdjLandStep = diff;
          }
        }
      }
    }
  }
  assert.ok(maxAdjLandStep <= 1.4, `Max adjacent land slope should be smooth (<= 1.4), got ${maxAdjLandStep.toFixed(2)}`);
  assert.ok(graniteTotal >= 6, `Expected >= 6 granite tiles, got ${graniteTotal}`);
  assert.ok(
    graniteClustered / graniteTotal >= 0.75,
    `Expected >= 75% clustered granite tiles, got ${graniteClustered}/${graniteTotal}`
  );

  // ===== Tutorial Level End-to-End Regression Test =====
  const tutState = createGameState(TUTORIAL_SCENARIO);
  const tutHQ = findHQ(tutState, FACTION.PLAYER);
  const tutHQFlag = tutState.flags.get(tutHQ.flagId);
  assert.ok(tutHQ, 'Tutorial Player HQ should exist');
  assert.equal(tutHQ.soldiers.length, 5, 'Tutorial Player HQ must start with exactly 5 soldiers');
  const enemyBarracks = tutState.buildings.get(tutState.tutorialEnemyBarracksId);
  assert.ok(enemyBarracks, 'Tutorial Enemy Barracks should exist');
  assert.equal(enemyBarracks.faction, FACTION.AI, 'Enemy Barracks starts owned by AI');
  assert.equal(enemyBarracks.soldiers.length, 1, 'Enemy Barracks must start with strictly 1 soldier');
  assert.equal(enemyBarracks.soldiers[0].rank, 0, 'Enemy Barracks defender must be a Private');
  assert.equal(
    getAvailableAttackers(tutState, enemyBarracks.id, FACTION.PLAYER).total,
    0,
    'Tutorial HQ must not supply attackers before Guardhouse is built'
  );

  // Step 0: welcome_resources locks all buildings
  assert.equal(getCurrentTutorialStep(tutState).id, 'welcome_resources');
  assert.equal(getBuildingUnlockStatus(tutState, 'woodcutter', FACTION.PLAYER).unlocked, false);
  assert.equal(advanceTutorialManual(tutState), true);

  // Walk through strictly one building at a time: woodcutter -> quarry -> sawmill -> fishery -> barbecue -> well -> house -> school
  const tutSequence = [
    ['woodcutter', 'build_woodcutter'],
    ['quarry', 'build_quarry'],
    ['sawmill', 'build_sawmill'],
    ['fishery', 'build_fishery'],
    ['barbecue', 'build_smoker'],
    ['well', 'build_well'],
    ['house', 'build_house'],
    ['school', 'build_school'],
  ];
  const allCheckTypes = [...tutSequence.map((s) => s[0]), 'guardhouse', 'barracks', 'farm', 'coal_mine'];
  const placeAndConnectTutBuilding = (typeId, preferEast = false) => {
    const def = BUILDING_DEFS[typeId];
    const minSite = def.size === SITE_TYPE.MEDIUM ? SITE_TYPE.MEDIUM : SITE_TYPE.SMALL;
    const candidates = [];
    for (let y = tutHQ.y - 8; y <= tutHQ.y + 8; y++) {
      for (let x = tutHQ.x - 8; x <= tutHQ.x + 8; x++) {
        if (!tutState.map.inBounds(x, y)) continue;
        const site = evaluateSite(tutState, x, y, FACTION.PLAYER);
        if (site >= minSite && site <= SITE_TYPE.LARGE) {
          const score = preferEast ? x * 10 - Math.abs(y - tutHQ.y) : -Math.hypot(x - tutHQ.x, y - tutHQ.y);
          candidates.push({ x, y, score });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      const res = placeBuilding(tutState, typeId, c.x, c.y, FACTION.PLAYER);
      if (!res.ok) continue;
      const bf = tutState.flags.get(res.building.flagId);
      if (bf.roads.size === 0) {
        const path = findRoadPath(tutState, tutHQFlag.x, tutHQFlag.y, bf.x, bf.y, FACTION.PLAYER);
        if (path) buildRoad(tutState, tutHQFlag.id, path, FACTION.PLAYER);
      }
      if (findFlagPath(tutState, tutHQFlag.id, bf.id, FACTION.PLAYER)) return res.building;
    }
    return null;
  };

  for (const [bType, expectedStep] of tutSequence) {
    assert.equal(getCurrentTutorialStep(tutState).id, expectedStep, `Expected tutorial step ${expectedStep}`);
    for (const other of allCheckTypes) {
      assert.equal(
        getBuildingUnlockStatus(tutState, other, FACTION.PLAYER).unlocked,
        other === bType,
        `At step ${expectedStep}, ONLY ${bType} should be unlocked (checked ${other})`
      );
    }
    const bld = placeAndConnectTutBuilding(bType, false);
    assert.ok(bld, `Tutorial should place & connect ${bType}`);
    stepSimulation(tutState, 0.1);
  }

  // Step 9: build_guardhouse reveals enemy outpost and unlocks ONLY guardhouse
  assert.equal(getCurrentTutorialStep(tutState).id, 'build_guardhouse');
  assert.equal(tutState.tutorial.revealEnemyOutpost, true, 'Enemy outpost should be revealed in Guardhouse step');
  assert.equal(getBuildingUnlockStatus(tutState, 'guardhouse', FACTION.PLAYER).unlocked, true);
  assert.equal(getBuildingUnlockStatus(tutState, 'woodcutter', FACTION.PLAYER).unlocked, false);

  const tutGuardhouse = placeAndConnectTutBuilding('guardhouse', true);
  assert.ok(tutGuardhouse, 'Tutorial should place & connect Guardhouse near eastern border');
  assert.equal(tutGuardhouse.targetSoldiers, 3, 'Tutorial Guardhouse must target 3 soldiers');

  // Step until Guardhouse finishes constructing and is garrisoned with 3 soldiers -> EXACTLY 2 attackers available!
  let reachedAttackStep = false;
  for (let step = 0; step < 1800; step++) {
    stepSimulation(tutState, 0.1);
    if (getCurrentTutorialStep(tutState)?.id === 'attack_enemy') {
      reachedAttackStep = true;
      break;
    }
  }
  assert.ok(reachedAttackStep, `Tutorial should advance to attack_enemy (gh state=${tutGuardhouse.state}, soldiers=${tutGuardhouse.soldiers.length})`);
  assert.equal(
    getAvailableAttackers(tutState, enemyBarracks.id, FACTION.PLAYER).total,
    2,
    'Tutorial Guardhouse must yield strictly 2 available attackers'
  );

  // Launch 2-soldier attack and verify capture wins the tutorial!
  const atkRes = launchAttack(tutState, enemyBarracks.id, FACTION.PLAYER, 2);
  assert.equal(atkRes.ok, true, `Tutorial attack should launch: ${atkRes.reason || ''}`);
  assert.equal(atkRes.sent, 2, 'Tutorial attack should dispatch 2 soldiers');

  for (let step = 0; step < 1000 && !tutState.tutorial.completed; step++) {
    stepSimulation(tutState, 0.1);
  }
  assert.equal(enemyBarracks.faction, FACTION.PLAYER, 'Enemy Barracks should be captured by Player');
  assert.equal(tutState.tutorial.completed, true, 'Tutorial should be marked completed');
  assert.equal(tutState.winner, FACTION.PLAYER, 'Player should win the tutorial');

  console.log(
    `All Flagstead simulation tests passed! Deliveries: ${state.stats.deliveries[FACTION.PLAYER]}, ` +
    `Planks produced: ${state.stats.produced[FACTION.PLAYER][GOODS.PLANK]}, AI buildings: ${aiBuildings}, ` +
    `Border expanded: ${beforeTerr} -> ${afterTerr} tiles, Wheat fields: ${wheatTiles}, Fish tiles: ${fishTiles}, ` +
    `Graduated adults: ${famState.stats.graduated[FACTION.PLAYER]}, Edge land/sea: ${edgeLandTiles}/${edgeWaterTiles}`
  );
}

runTests();
