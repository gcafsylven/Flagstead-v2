// Game state initialization, ID allocation, events, and save/load serialization.

import { BUILDING_DEFS, FACTION, GOODS, GOOD_LIST, INITIAL_HQ_GOODS, OBJECT_TYPE, SOLDIER_RANKS, TOOL_LIST, getSENeighbor } from '../constants.js';
import { createMap, recomputeSiteCache } from '../mapGen.js';
import { createTutorialState } from '../tutorial.js';
import { recomputeBorders, recomputeVision } from './territory.js';
import { spawnInitialWildlife } from './wildlife.js';

export function createGameState(scenario) {
  const map = createMap(scenario);
  const state = {
    scenario,
    map,
    time: 0,
    speed: 1,
    paused: false,
    nextId: 1,
    flags: new Map(),
    roads: new Map(),
    buildings: new Map(),
    settlers: new Map(),
    flagAt: new Map(),           // mapIdx -> flagId
    buildingAt: new Map(),       // mapIdx -> buildingId
    roadVertexCount: new Map(),  // mapIdx -> number of roads passing through
    roadEdgeSet: new Set(),      // "idxA-idxB" sorted
    wildlife: [],                // Roaming deer, rabbits, ducks, soaring birds, butterflies!
    effects: [],
    notifications: [],
    stats: {
      produced: { [FACTION.PLAYER]: {}, [FACTION.AI]: {} },
      battlesWon: { [FACTION.PLAYER]: 0, [FACTION.AI]: 0 },
      buildingsBuilt: { [FACTION.PLAYER]: 0, [FACTION.AI]: 0 },
      deliveries: { [FACTION.PLAYER]: 0, [FACTION.AI]: 0 },
      graduated: { [FACTION.PLAYER]: 0, [FACTION.AI]: 0 },
    },
    winner: null, // null | FACTION.PLAYER | FACTION.AI
    economyTimer: 0,
    growthTimer: 0,
    bordersDirty: true,
    sitesDirty: true,
    visionDirty: true,
    fogVersion: 1,
    borderVersion: 1,
    playerTerritoryTiles: 0,
    soundEvents: [],
    revealAllMap: false,
    testMode: false,
    // Player-controllable Flagstead Economy, Transport & Military Policies!
    policies: createDefaultPolicies(),
  };

  for (const g of GOOD_LIST) {
    state.stats.produced[FACTION.PLAYER][g] = 0;
    state.stats.produced[FACTION.AI][g] = 0;
  }

  // Place Player Headquarters
  placeInitialHQ(state, map.playerStart.x, map.playerStart.y, FACTION.PLAYER);

  // Place passive Tutorial Enemy Barracks (1 Private soldier) OR Rival AI Headquarters
  if (scenario.isTutorial) {
    state.policies.military.defaultTargetSoldiers = 3;
    state.policies.military.autoRecruit = false;
    const enemyBarracks = placeTutorialEnemyBarracks(state, map.aiStart.x, map.aiStart.y);
    state.tutorialEnemyBarracksId = enemyBarracks.id;
    state.tutorial = createTutorialState();
  } else if (scenario.hasAI) {
    placeInitialHQ(state, map.aiStart.x, map.aiStart.y, FACTION.AI);
  }

  // Spawn living wildlife across forests, meadows, lakes, and skies!
  spawnInitialWildlife(state);

  recomputeBorders(state);
  recomputeVision(state);
  recomputeSiteCache(state, FACTION.PLAYER);

  pushNotification(
    state,
    scenario.isTutorial
      ? 'Welcome to the Flagstead Tutorial! Follow the guided steps on the right.'
      : 'Welcome, Governor! Build a Woodcutter, Sawmill & Quarry, then connect flags with roads.',
    'info'
  );

  return state;
}

export function createDefaultPolicies() {
  const toolPrios = {};
  for (const t of TOOL_LIST) toolPrios[t] = 7;
  return {
    // Distribution weights (0 = Stop delivery, 1..5 = relative priority)
    distribution: {
      food: { coal_mine: 4, iron_mine: 4, gold_mine: 3, granite_mine: 2, house: 4, school: 4 },
      grain: { mill: 4, brewery: 3, pigfarm: 2, donkeyfarm: 3 },
      water: { bakery: 4, brewery: 3, pigfarm: 2, donkeyfarm: 3, house: 4, farm: 4 },
      coal: { smelter: 4, armory: 4, mint: 3 },
      iron: { armory: 4, metalworks: 4 },
      wood: { sawmill: 5, barbecue: 4 },
    },
    // Carrier pickup priority order (higher number = picked up first at busy flags!)
    transportPriority: {
      [GOODS.GOLD]: 9,
      [GOODS.SWORD]: 8,
      [GOODS.SHIELD]: 8,
      [GOODS.BEER]: 7,
      [GOODS.DONKEY]: 7,
      ...toolPrios,
      [GOODS.PLANK]: 7,
      [GOODS.STONE]: 6,
      [GOODS.BREAD]: 6,
      [GOODS.MEAL]: 6,
      [GOODS.FISH]: 5,
      [GOODS.MEAT]: 5,
      [GOODS.COAL]: 5,
      [GOODS.IRON]: 5,
      [GOODS.IRON_ORE]: 5,
      [GOODS.GOLD_ORE]: 4,
      [GOODS.WOOD]: 4,
      [GOODS.FLOUR]: 4,
      [GOODS.GRAIN]: 3,
      [GOODS.WATER]: 3,
      [GOODS.PIG]: 3,
    },
    // Military management settings (Gold Coins OFF & 1 Soldier per new fort by default!)
    military: {
      defaultGoldAllowed: false,
      defaultTargetSoldiers: 1,
      hqReserveMin: 2,
      garrisonFillRatio: 1.0, // Used by AI; player buildings use per-building targetSoldiers!
      autoRecruit: true,
    },
  };
}

export function allocId(state) {
  return state.nextId++;
}

export function emitSound(state, name, x = null, y = null, foley = false) {
  // Human vocal sounds were removed (they sounded silly) - villagers still show mood bubbles silently.
  if (name.startsWith('voice_')) return;
  if (state.soundEvents.length > 24) return;
  state.soundEvents.push({ name, x, y, foley });
}

export function pushNotification(state, text, type = 'info', x = null, y = null) {
  state.notifications.unshift({
    id: allocId(state),
    text,
    type,
    x,
    y,
    time: state.time,
  });
  if (state.notifications.length > 12) {
    state.notifications.length = 12;
  }
}

export function addEffect(state, type, x, y, extra = {}) {
  state.effects.push({
    type,
    x,
    y,
    age: 0,
    duration: extra.duration || 1.2,
    ...extra,
  });
}

export function edgeKey(a, b) {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export function createSoldier(rank = 0) {
  const r = SOLDIER_RANKS[Math.min(rank, SOLDIER_RANKS.length - 1)];
  return { rank: r.rank, hp: r.hp, maxHp: r.hp };
}

export function placeInitialHQ(state, x, y, faction) {
  const { map } = state;
  const i = map.idx(x, y);
  map.objectType[i] = OBJECT_TYPE.NONE;

  const se = getSENeighbor(x, y);
  const seIdx = map.idx(se.x, se.y);
  map.objectType[seIdx] = OBJECT_TYPE.NONE;

  const flagId = allocId(state);
  const bldId = allocId(state);

  const flag = {
    id: flagId,
    x: se.x,
    y: se.y,
    faction,
    buildingId: bldId,
    roads: new Set(),
    goods: [],
  };
  state.flags.set(flagId, flag);
  state.flagAt.set(seIdx, flagId);

  const stock = {};
  for (const g of GOOD_LIST) {
    stock[g] = INITIAL_HQ_GOODS[g] || 0;
  }

  // In Tutorial mode: generous building supplies, zero weapon/beer stock (no surprise auto-recruits),
  // and strictly 5 soldiers (2 Privates stay in HQ reserve; 2 Corporals + 1 Sergeant pop into Guardhouse -> 2 attackers!)
  let soldiers;
  if (state.scenario?.isTutorial && faction === FACTION.PLAYER) {
    stock[GOODS.WOOD] = 24;
    stock[GOODS.PLANK] = 44;
    stock[GOODS.STONE] = 36;
    stock[GOODS.MEAL] = 10;
    stock[GOODS.WATER] = 8;
    stock[GOODS.SWORD] = 0;
    stock[GOODS.SHIELD] = 0;
    stock[GOODS.BEER] = 0;
    soldiers = [
      createSoldier(0),
      createSoldier(0),
      createSoldier(1),
      createSoldier(1),
      createSoldier(2),
    ];
  } else {
    // Starting garrison: 8 Privates, 2 Corporals, 1 Sergeant
    soldiers = [
      createSoldier(2),
      createSoldier(1),
      createSoldier(1),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
      createSoldier(0),
    ];
  }

  const bld = {
    id: bldId,
    type: 'headquarters',
    x,
    y,
    faction,
    flagId,
    state: 'active',
    buildProgress: 1,
    buildCostDelivered: { plank: 0, stone: 0 },
    buildCostOrdered: { plank: 0, stone: 0 },
    builderId: null,
    workerId: null,
    workerPresent: true,
    storeStock: stock,
    inputStock: {},
    inputOrdered: {},
    workTimer: 0,
    paused: false,
    altOutputIndex: 0,
    soldiers,
    adults: { male: 17, female: 16 },
    goldAllowed: false,
    goldOrdered: 0,
    depleted: false,
    animPhase: 0,
    activeDefenderId: null,
    toolQueue: [],
    isWorking: true,
    missingTool: null,
  };
  state.buildings.set(bldId, bld);
  state.buildingAt.set(i, bldId);
  return bld;
}

export function placeTutorialEnemyBarracks(state, x, y) {
  const { map } = state;
  const i = map.idx(x, y);
  map.objectType[i] = OBJECT_TYPE.NONE;

  const se = getSENeighbor(x, y);
  const seIdx = map.idx(se.x, se.y);
  map.objectType[seIdx] = OBJECT_TYPE.NONE;

  const flagId = allocId(state);
  const bldId = allocId(state);

  const flag = {
    id: flagId,
    x: se.x,
    y: se.y,
    faction: FACTION.AI,
    buildingId: bldId,
    roads: new Set(),
    goods: [],
  };
  state.flags.set(flagId, flag);
  state.flagAt.set(seIdx, flagId);

  const bld = {
    id: bldId,
    type: 'barracks',
    x,
    y,
    faction: FACTION.AI,
    flagId,
    state: 'active',
    buildProgress: 1,
    buildCostDelivered: { plank: 0, stone: 0 },
    buildCostOrdered: { plank: 0, stone: 0 },
    builderId: null,
    workerId: null,
    workerPresent: false,
    inputStock: {},
    inputOrdered: {},
    workTimer: 0,
    paused: false,
    altOutputIndex: 0,
    soldiers: [createSoldier(0)],
    targetSoldiers: 1,
    soldiersOrdered: 0,
    goldAllowed: false,
    goldOrdered: 0,
    depleted: false,
    animPhase: 0,
    activeDefenderId: null,
    toolQueue: [],
    isWorking: false,
    missingTool: null,
  };
  state.buildings.set(bldId, bld);
  state.buildingAt.set(i, bldId);
  return bld;
}


export function serializeState(state) {
  return JSON.stringify({
    scenario: state.scenario,
    time: state.time,
    nextId: state.nextId,
    winner: state.winner,
    stats: state.stats,
    policies: state.policies,
    map: {
      elevation: Array.from(state.map.elevation),
      terrain: Array.from(state.map.terrain),
      objectType: Array.from(state.map.objectType),
      objectStage: Array.from(state.map.objectStage),
      mineralType: Array.from(state.map.mineralType),
      mineralAmount: Array.from(state.map.mineralAmount),
      fishAmount: Array.from(state.map.fishAmount || []),
      signMineral: Array.from(state.map.signMineral),
      signSize: Array.from(state.map.signSize),
      owner: Array.from(state.map.owner),
      explored: Array.from(state.map.explored),
    },
    flags: [...state.flags.values()].map((f) => ({ ...f, roads: [...f.roads] })),
    roads: [...state.roads.values()],
    buildings: [...state.buildings.values()],
    settlers: [...state.settlers.values()],
    wildlife: state.wildlife || [],
  });
}

export function deserializeState(jsonStr) {
  const data = JSON.parse(jsonStr);
  const state = createGameState(data.scenario);
  state.time = data.time;
  state.nextId = data.nextId;
  state.winner = data.winner;
  state.stats = data.stats;
  if (data.policies) state.policies = data.policies;

  state.map.elevation.set(data.map.elevation);
  state.map.terrain.set(data.map.terrain);
  state.map.objectType.set(data.map.objectType);
  state.map.objectStage.set(data.map.objectStage);
  state.map.mineralType.set(data.map.mineralType);
  state.map.mineralAmount.set(data.map.mineralAmount);
  if (data.map.fishAmount && state.map.fishAmount) {
    state.map.fishAmount.set(data.map.fishAmount);
  }
  state.map.signMineral.set(data.map.signMineral);
  state.map.signSize.set(data.map.signSize);
  state.map.owner.set(data.map.owner);
  state.map.explored.set(data.map.explored);

  state.flags.clear();
  state.roads.clear();
  state.buildings.clear();
  state.settlers.clear();
  state.flagAt.clear();
  state.buildingAt.clear();
  state.roadVertexCount.clear();
  state.roadEdgeSet.clear();

  for (const f of data.flags) {
    f.roads = new Set(f.roads);
    state.flags.set(f.id, f);
    state.flagAt.set(state.map.idx(f.x, f.y), f.id);
  }
  for (const r of data.roads) {
    state.roads.set(r.id, r);
    for (let k = 1; k < r.path.length - 1; k++) {
      const pi = state.map.idx(r.path[k].x, r.path[k].y);
      state.roadVertexCount.set(pi, (state.roadVertexCount.get(pi) || 0) + 1);
    }
    for (let k = 0; k < r.path.length - 1; k++) {
      const a = state.map.idx(r.path[k].x, r.path[k].y);
      const b = state.map.idx(r.path[k + 1].x, r.path[k + 1].y);
      state.roadEdgeSet.add(edgeKey(a, b));
    }
  }
  for (const b of data.buildings) {
    const bDef = BUILDING_DEFS[b.type];
    if (b.targetSoldiers === undefined && bDef?.isMilitary && b.type !== 'headquarters') {
      b.targetSoldiers = b.faction === FACTION.PLAYER ? 1 : bDef.maxSoldiers;
    }
    if (b.type === 'headquarters' && !b.adults) {
      b.adults = { male: 14, female: 14 };
    }
    if (bDef?.isHousing && !b.residents) {
      b.residents = { maleId: null, femaleId: null, malePresent: false, femalePresent: false };
      b.childrenIds = b.childrenIds || [];
    }
    if (bDef?.isSchool && !Array.isArray(b.students)) {
      b.students = [];
    }
    if (!Array.isArray(b.toolQueue)) b.toolQueue = [];
    state.buildings.set(b.id, b);
    state.buildingAt.set(state.map.idx(b.x, b.y), b.id);
  }
  for (const s of data.settlers) {
    state.settlers.set(s.id, s);
  }
  if (Array.isArray(data.wildlife) && data.wildlife.length > 0) {
    state.wildlife = data.wildlife;
  }

  recomputeBorders(state);
  recomputeVision(state);
  recomputeSiteCache(state, FACTION.PLAYER);
  return state;
}
