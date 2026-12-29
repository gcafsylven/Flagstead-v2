// Core constants and game data for Flagstead

export const TILE_W = 56;
export const TILE_H = 30;
export const ELEV_SCALE = 11.5;

// Shared work-strike animation clock so visual tool impact (frame 4) & acoustic foley stay 1:1 locked!
export const WORK_ANIM_FPS = {
  chop: 7.2,
  mine: 6.8,
  build: 7.8,
  fish: 3.4,
  bow: 5.2,
  scythe: 6.4,
  sow: 5.8,
  plant: 5.6,
  dress: 6.2,
};

export function getWorkFrameIdx(time, settlerId, workKind, workFrames = 6) {
  const fps = WORK_ANIM_FPS[workKind] || 7.2;
  const tCycle = (((time * (fps / workFrames) + settlerId * 0.37) % 1) + 1) % 1;
  return Math.floor(tCycle * workFrames) % workFrames;
}

export const TERRAIN = {
  WATER: 0,
  SAND: 1,
  GRASS: 2,
  MEADOW: 3,
  MOUNTAIN: 4,
  SNOW: 5,
  SWAMP: 6,
  DESERT: 7,
  DRYLAND: 8,
  HIGHLAND: 9,
  DEEP_WATER: 10,
};

export const TERRAIN_NAMES = {
  [TERRAIN.WATER]: 'Coastal Waters',
  [TERRAIN.SAND]: 'Sandy Beach',
  [TERRAIN.GRASS]: 'Grassland',
  [TERRAIN.MEADOW]: 'Fertile Meadow',
  [TERRAIN.MOUNTAIN]: 'Mountain',
  [TERRAIN.SNOW]: 'Snow & Tundra',
  [TERRAIN.SWAMP]: 'Swamp / Marsh',
  [TERRAIN.DESERT]: 'Desert Dunes',
  [TERRAIN.DRYLAND]: 'Dry Steppe',
  [TERRAIN.HIGHLAND]: 'Highland Heath',
  [TERRAIN.DEEP_WATER]: 'Deep Ocean',
};

export const OBJECT_TYPE = {
  NONE: 0,
  TREE_PINE: 1,
  TREE_OAK: 2,
  TREE_BIRCH: 3,
  GRANITE: 4,      // Stone boulder deposit (stage 1..6)
  WHEAT: 5,        // Farm wheat field (stage 0=fallow furrows, 1=sprouts, 2=growing, 3=ripe)
  BUSH: 6,
  SIGN: 7,         // Geologist prospecting sign
  TREE_CYPRESS: 8, // Mediterranean cypress
  TREE_PALM: 9,    // Coastal / desert oasis palm
  TREE_AUTUMN: 10, // Golden highland beech / maple
  BONES: 11,       // Bleached animal skull & ribcage (desert / dryland)
  MUSHROOMS: 12,   // Forest & swamp toadstools / mushrooms
  FLOWERS: 13,     // Meadow wildflower cluster
  REEDS: 14,       // Marsh cattails & reeds
  CACTUS: 15,      // Desert cactus
  FALLEN_LOG: 16,  // Mossy fallen woodland log
  PEBBLES: 17,     // Weathered field stones & ancient Roman ruin pillar
  RUINS: 18,       // Mossy ancient Roman stone archway / temple ruins
  BERRIES: 19,     // Woodland berry bramble bushes (crimson & blueberry)
  STUMP: 20,       // Weathered mossy tree stump with shelf fungi
  FERNS: 21,       // Lush unfurling woodland & highland ferns
  LILYPADS: 22,    // Floating water lily pads & blossoms on calm bays/lakes
  DRIFTWOOD: 23,   // Sun-bleached coastal driftwood & seashells on sandy shores
  CAIRN: 24,       // Alpine stacked stone trail cairn & juniper shrub
  MILESTONE: 25,   // Ancient weathered Roman carved roadside milestone
};

export const MINERAL = {
  NONE: 0,
  COAL: 1,
  IRON: 2,
  GOLD: 3,
  GRANITE: 4,
  WATER: 5,
};

export const MINERAL_INFO = {
  [MINERAL.NONE]: { name: 'Nothing', color: '#8a8275', icon: '×' },
  [MINERAL.COAL]: { name: 'Coal', color: '#2b2d30', icon: '◆' },
  [MINERAL.IRON]: { name: 'Iron Ore', color: '#a86544', icon: '▲' },
  [MINERAL.GOLD]: { name: 'Gold Ore', color: '#f2c12e', icon: '★' },
  [MINERAL.GRANITE]: { name: 'Granite', color: '#9ea7ad', icon: '■' },
  [MINERAL.WATER]: { name: 'Water', color: '#3b9be8', icon: '💧' },
};

// 3 Levels of Mine Richness (Small / Medium / Rich Motherlode)
export const MINE_RICHNESS_INFO = {
  0: { name: 'Depleted', stars: '', color: '#9e5353' },
  1: { name: 'Small Vein', stars: '★', color: '#9fb8c9' },
  2: { name: 'Medium Vein', stars: '★★', color: '#f2c75c' },
  3: { name: 'Rich Motherlode', stars: '★★★', color: '#ffea66' },
};

export function getMineRichnessLevel(amount) {
  if (!amount || amount <= 0) return 0;
  if (amount <= 26) return 1;
  if (amount <= 52) return 2;
  return 3;
}

// Goods transported across the flag & road network
export const GOODS = {
  WOOD: 'wood',
  PLANK: 'plank',
  STONE: 'stone',
  GRAIN: 'grain',
  FLOUR: 'flour',
  WATER: 'water',
  BREAD: 'bread',
  MEAL: 'meal',
  FISH: 'fish',
  PIG: 'pig',
  MEAT: 'meat',
  COAL: 'coal',
  IRON_ORE: 'iron_ore',
  GOLD_ORE: 'gold_ore',
  IRON: 'iron',
  GOLD: 'gold',
  SWORD: 'sword',
  SHIELD: 'shield',
  BEER: 'beer',
  DONKEY: 'donkey',
  // Craftable Tools (ordered manually in the Toolsmith / Metalworks!)
  TOOL_AXE: 'tool_axe',
  TOOL_SAW: 'tool_saw',
  TOOL_PICKAXE: 'tool_pickaxe',
  TOOL_HAMMER: 'tool_hammer',
  TOOL_SCYTHE: 'tool_scythe',
  TOOL_SHOVEL: 'tool_shovel',
  TOOL_ROD: 'tool_rod',
  TOOL_BOW: 'tool_bow',
  TOOL_CLEAVER: 'tool_cleaver',
  TOOL_ROLLING_PIN: 'tool_rolling_pin',
  TOOL_TONGS: 'tool_tongs',
};

export const TOOL_LIST = [
  GOODS.TOOL_AXE,
  GOODS.TOOL_SAW,
  GOODS.TOOL_PICKAXE,
  GOODS.TOOL_HAMMER,
  GOODS.TOOL_SCYTHE,
  GOODS.TOOL_SHOVEL,
  GOODS.TOOL_ROD,
  GOODS.TOOL_BOW,
  GOODS.TOOL_CLEAVER,
  GOODS.TOOL_ROLLING_PIN,
  GOODS.TOOL_TONGS,
];

export const ROLE_TOOL_MAP = {
  woodcutter: GOODS.TOOL_AXE,
  carpenter: GOODS.TOOL_SAW,
  stonemason: GOODS.TOOL_PICKAXE,
  miner: GOODS.TOOL_PICKAXE,
  geologist: GOODS.TOOL_HAMMER,
  smith: GOODS.TOOL_HAMMER,
  toolsmith: GOODS.TOOL_HAMMER,
  farmer: GOODS.TOOL_SCYTHE,
  forester: GOODS.TOOL_SHOVEL,
  fisher: GOODS.TOOL_ROD,
  hunter: GOODS.TOOL_BOW,
  butcher: GOODS.TOOL_CLEAVER,
  baker: GOODS.TOOL_ROLLING_PIN,
  smelter: GOODS.TOOL_TONGS,
  minter: GOODS.TOOL_TONGS,
  brewer: GOODS.TOOL_TONGS,
};

export const GOOD_LIST = Object.values(GOODS);

export const GOOD_INFO = {
  [GOODS.WOOD]:             { name: 'Logs',        color: '#7a4b2a', accent: '#a86e42', category: 'raw' },
  [GOODS.PLANK]:            { name: 'Planks',      color: '#c98e4b', accent: '#e7b575', category: 'construction' },
  [GOODS.STONE]:            { name: 'Stone',       color: '#8f98a0', accent: '#c3cbd1', category: 'construction' },
  [GOODS.GRAIN]:            { name: 'Grain',       color: '#d9b13b', accent: '#f5d76e', category: 'food_raw' },
  [GOODS.FLOUR]:            { name: 'Flour',       color: '#f0ead8', accent: '#ffffff', category: 'food_raw' },
  [GOODS.WATER]:            { name: 'Water',       color: '#3c99e6', accent: '#8fd0ff', category: 'food_raw' },
  [GOODS.BREAD]:            { name: 'Bread',       color: '#c27932', accent: '#e5a45c', category: 'food' },
  [GOODS.MEAL]:             { name: 'Smoked Meal', color: '#c95c24', accent: '#f7b267', category: 'food' },
  [GOODS.FISH]:             { name: 'Raw Fish',    color: '#4e91b8', accent: '#9cd2f0', category: 'food_raw' },
  [GOODS.PIG]:              { name: 'Pig',         color: '#e0969e', accent: '#f7c1c7', category: 'food_raw' },
  [GOODS.MEAT]:             { name: 'Raw Meat',    color: '#b83e3e', accent: '#e67575', category: 'food_raw' },
  [GOODS.COAL]:             { name: 'Coal',        color: '#2b2d30', accent: '#52565c', category: 'mining' },
  [GOODS.IRON_ORE]:         { name: 'Iron Ore',    color: '#8f5236', accent: '#c47c5a', category: 'mining' },
  [GOODS.GOLD_ORE]:         { name: 'Gold Ore',    color: '#b58d22', accent: '#f0c74d', category: 'mining' },
  [GOODS.IRON]:             { name: 'Iron Bar',    color: '#6b7785', accent: '#aebac7', category: 'metal' },
  [GOODS.GOLD]:             { name: 'Gold Coin',   color: '#e6b11e', accent: '#ffea75', category: 'military' },
  [GOODS.SWORD]:            { name: 'Sword',       color: '#9db1c4', accent: '#e0eefc', category: 'military' },
  [GOODS.SHIELD]:           { name: 'Shield',      color: '#4e6f9c', accent: '#c9a646', category: 'military' },
  [GOODS.BEER]:             { name: 'Beer',        color: '#c9801c', accent: '#f5be58', category: 'military' },
  [GOODS.DONKEY]:           { name: 'Pack Donkey', color: '#9c846d', accent: '#d9c6b0', category: 'transport' },
  [GOODS.TOOL_AXE]:         { name: 'Axe',         color: '#7a8a99', accent: '#d8e4f0', category: 'tool', usedBy: 'Woodcutter' },
  [GOODS.TOOL_SAW]:         { name: 'Saw',         color: '#8896a3', accent: '#dce7f2', category: 'tool', usedBy: 'Sawmill' },
  [GOODS.TOOL_PICKAXE]:     { name: 'Pickaxe',     color: '#6d7a87', accent: '#cfdbe6', category: 'tool', usedBy: 'Quarry & Mines' },
  [GOODS.TOOL_HAMMER]:      { name: 'Hammer',      color: '#827366', accent: '#d4c8bc', category: 'tool', usedBy: 'Smith & Geologist' },
  [GOODS.TOOL_SCYTHE]:      { name: 'Scythe',      color: '#8ea0ad', accent: '#e3eff7', category: 'tool', usedBy: 'Farm' },
  [GOODS.TOOL_SHOVEL]:      { name: 'Shovel',      color: '#7d6954', accent: '#c9b8a3', category: 'tool', usedBy: 'Forester' },
  [GOODS.TOOL_ROD]:         { name: 'Fishing Rod', color: '#946636', accent: '#d9b17c', category: 'tool', usedBy: 'Fishery' },
  [GOODS.TOOL_BOW]:         { name: 'Hunting Bow', color: '#875526', accent: '#d49d62', category: 'tool', usedBy: 'Hunter Hut' },
  [GOODS.TOOL_CLEAVER]:     { name: 'Cleaver',     color: '#94a2b0', accent: '#e6f0fa', category: 'tool', usedBy: 'Slaughterhouse' },
  [GOODS.TOOL_ROLLING_PIN]: { name: 'Rolling Pin', color: '#c99352', accent: '#f2cc96', category: 'tool', usedBy: 'Bakery' },
  [GOODS.TOOL_TONGS]:       { name: 'Crucible',    color: '#5a636e', accent: '#aeb8c4', category: 'tool', usedBy: 'Smelter, Mint & Brewery' },
};

export const FOOD_GOODS = [GOODS.BREAD, GOODS.MEAL];
export const RAW_PROTEIN_GOODS = [GOODS.MEAT, GOODS.FISH];

// Extended, natural family & education pacing (seconds at 1x speed)
export const CHILD_TIMERS = {
  BIRTH_TIME: 95.0,
  PLAY_TIME: 110.0,
  SCHOOL_TIME: 90.0,
};

// Build site categories
export const SITE_TYPE = {
  NONE: 0,
  FLAG: 1,
  SMALL: 2,
  MEDIUM: 3,
  LARGE: 4,
  MINE: 5,
};

// Soldier ranks (promoted via Gold Coins in military buildings)
export const SOLDIER_RANKS = [
  { rank: 0, name: 'Private',  hp: 10, atk: 3, def: 1, badge: 'I' },
  { rank: 1, name: 'Corporal', hp: 14, atk: 4, def: 2, badge: 'II' },
  { rank: 2, name: 'Sergeant', hp: 19, atk: 5, def: 3, badge: 'III' },
  { rank: 3, name: 'Officer',  hp: 25, atk: 7, def: 4, badge: 'IV' },
  { rank: 4, name: 'General',  hp: 34, atk: 9, def: 5, badge: '★' },
];

export const FACTION = {
  PLAYER: 0,
  AI: 1,
};

export const FACTION_INFO = {
  [FACTION.PLAYER]: {
    name: 'Romans (You)',
    color: '#2d78e0',
    light: '#6cb0ff',
    dark: '#194587',
    banner: '#2563eb',
  },
  [FACTION.AI]: {
    name: 'Nubians (Rival)',
    color: '#d93838',
    light: '#ff7a7a',
    dark: '#851c1c',
    banner: '#dc2626',
  },
};

export const BUILDING_DEFS = {
  headquarters: {
    id: 'headquarters',
    name: 'Headquarters',
    size: SITE_TYPE.LARGE,
    category: 'hq',
    cost: { plank: 0, stone: 0 },
    buildTime: 0,
    borderRadius: 8.5,
    visionRadius: 11.5,
    isStorehouse: true,
    isMilitary: true,
    maxSoldiers: 12,
    description: 'Heart of your empire. Stores goods, dispatches carriers, and trains soldiers.',
  },
  storehouse: {
    id: 'storehouse',
    name: 'Storehouse',
    size: SITE_TYPE.MEDIUM,
    category: 'economy',
    cost: { plank: 4, stone: 3 },
    buildTime: 16,
    isStorehouse: true,
    description: 'Local warehouse that shortens delivery distances and dispatches carriers.',
  },

  // --- SMALL BUILDINGS ---
  woodcutter: {
    id: 'woodcutter',
    name: 'Woodcutter',
    size: SITE_TYPE.SMALL,
    category: 'economy',
    cost: { plank: 2, stone: 0 },
    buildTime: 9,
    worker: 'woodcutter',
    workRadius: 6,
    cycleTime: 7.5,
    dutyCooldown: 15.0,
    outputs: { [GOODS.WOOD]: 1 },
    action: 'chop_tree',
    description: 'Chops nearby trees into logs.',
  },
  forester: {
    id: 'forester',
    name: 'Forester',
    size: SITE_TYPE.SMALL,
    category: 'economy',
    cost: { plank: 2, stone: 0 },
    buildTime: 9,
    worker: 'forester',
    workRadius: 6,
    cycleTime: 8.5,
    dutyCooldown: 17.0,
    action: 'plant_tree',
    description: 'Plants young saplings so your timber supply never runs dry.',
  },
  quarry: {
    id: 'quarry',
    name: 'Quarry',
    size: SITE_TYPE.SMALL,
    category: 'economy',
    cost: { plank: 2, stone: 0 },
    buildTime: 9,
    worker: 'stonemason',
    workRadius: 6,
    cycleTime: 8.5,
    dutyCooldown: 16.0,
    outputs: { [GOODS.STONE]: 1 },
    action: 'quarry_stone',
    description: 'Carves stone blocks from nearby granite boulders.',
  },
  well: {
    id: 'well',
    name: 'Well',
    size: SITE_TYPE.SMALL,
    category: 'food',
    cost: { plank: 2, stone: 0 },
    buildTime: 8,
    worker: 'wellworker',
    cycleTime: 7.0,
    outputs: { [GOODS.WATER]: 1 },
    action: 'produce',
    description: 'Draws fresh water for farms, bakeries, breweries, houses, and animal farms.',
  },
  fishery: {
    id: 'fishery',
    name: 'Fishery',
    size: SITE_TYPE.SMALL,
    category: 'food',
    cost: { plank: 2, stone: 0 },
    buildTime: 9,
    worker: 'fisher',
    workRadius: 22,
    cycleTime: 8.0,
    dutyCooldown: 23.0,
    outputs: { [GOODS.FISH]: 1 },
    action: 'fish',
    description: 'Land cottage whose fisher walks to nearby lakes or shores to catch Raw Fish (smoke at a Meat Smoker).',
  },
  hunter: {
    id: 'hunter',
    name: 'Hunter Hut',
    size: SITE_TYPE.SMALL,
    category: 'food',
    cost: { plank: 2, stone: 0 },
    buildTime: 9,
    worker: 'hunter',
    workRadius: 18,
    cycleTime: 10.5,
    dutyCooldown: 26.0,
    outputs: { [GOODS.MEAT]: 1 },
    action: 'hunt',
    description: 'Stalks wild deer, boars, foxes, and rabbits for Raw Meat (smoke at a Meat Smoker).',
  },
  barbecue: {
    id: 'barbecue',
    name: 'Meat Smoker',
    size: SITE_TYPE.MEDIUM,
    category: 'food',
    cost: { plank: 2, stone: 1 },
    buildTime: 10,
    worker: 'cook',
    cycleTime: 7.5,
    inputs: { [GOODS.WOOD]: 1 },
    needsRawProtein: true,
    outputs: { [GOODS.MEAL]: 1 },
    maxStock: 6,
    action: 'cook',
    description: 'Smokes 1 Raw Meat or Raw Fish over 1 Log to prepare a hearty Smoked Meal.',
  },
  barracks: {
    id: 'barracks',
    name: 'Barracks',
    size: SITE_TYPE.SMALL,
    category: 'military',
    cost: { plank: 2, stone: 0 },
    buildTime: 10,
    isMilitary: true,
    maxSoldiers: 2,
    borderRadius: 9.2,
    visionRadius: 12.5,
    description: 'Frontier guard post holding up to 2 soldiers. Expands territory once garrisoned.',
  },
  house: {
    id: 'house',
    name: 'Peasant House',
    size: SITE_TYPE.SMALL,
    category: 'population',
    cost: { plank: 2, stone: 1 },
    buildTime: 11,
    isHousing: true,
    needsFood: true,
    inputs: { [GOODS.WATER]: 1 },
    maxStock: 4,
    action: 'house',
    description: 'A male & female peasant move in. Given food & water, a child is born and plays in the garden until ready for school.',
  },

  // --- MEDIUM BUILDINGS ---
  sawmill: {
    id: 'sawmill',
    name: 'Sawmill',
    size: SITE_TYPE.MEDIUM,
    category: 'economy',
    cost: { plank: 2, stone: 2 },
    buildTime: 12,
    worker: 'carpenter',
    cycleTime: 6.5,
    inputs: { [GOODS.WOOD]: 1 },
    outputs: { [GOODS.PLANK]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Saws raw logs into planks for construction.',
  },
  mill: {
    id: 'mill',
    name: 'Windmill',
    size: SITE_TYPE.MEDIUM,
    category: 'food',
    cost: { plank: 2, stone: 2 },
    buildTime: 12,
    worker: 'miller',
    cycleTime: 6.5,
    inputs: { [GOODS.GRAIN]: 1 },
    outputs: { [GOODS.FLOUR]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Grinds grain into fine flour for the bakery.',
  },
  bakery: {
    id: 'bakery',
    name: 'Bakery',
    size: SITE_TYPE.MEDIUM,
    category: 'food',
    cost: { plank: 2, stone: 2 },
    buildTime: 12,
    worker: 'baker',
    cycleTime: 7.0,
    inputs: { [GOODS.FLOUR]: 1, [GOODS.WATER]: 1 },
    outputs: { [GOODS.BREAD]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Bakes nourishing bread from flour and water to feed mines.',
  },
  brewery: {
    id: 'brewery',
    name: 'Brewery',
    size: SITE_TYPE.MEDIUM,
    category: 'military',
    cost: { plank: 2, stone: 2 },
    buildTime: 12,
    worker: 'brewer',
    cycleTime: 8.0,
    inputs: { [GOODS.GRAIN]: 1, [GOODS.WATER]: 1 },
    outputs: { [GOODS.BEER]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Brews beer needed at the Headquarters to recruit soldiers.',
  },
  slaughterhouse: {
    id: 'slaughterhouse',
    name: 'Slaughterhouse',
    size: SITE_TYPE.MEDIUM,
    category: 'food',
    cost: { plank: 2, stone: 2 },
    buildTime: 12,
    worker: 'butcher',
    cycleTime: 7.5,
    inputs: { [GOODS.PIG]: 1 },
    outputs: { [GOODS.MEAT]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Processes pigs into meat for miners.',
  },
  smelter: {
    id: 'smelter',
    name: 'Iron Smelter',
    size: SITE_TYPE.MEDIUM,
    category: 'industry',
    cost: { plank: 2, stone: 2 },
    buildTime: 13,
    worker: 'smelter',
    cycleTime: 8.0,
    inputs: { [GOODS.COAL]: 1, [GOODS.IRON_ORE]: 1 },
    outputs: { [GOODS.IRON]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Smelts iron ore and coal into refined iron bars.',
  },
  armory: {
    id: 'armory',
    name: 'Armory',
    size: SITE_TYPE.MEDIUM,
    category: 'military',
    cost: { plank: 2, stone: 2 },
    buildTime: 13,
    worker: 'smith',
    cycleTime: 9.0,
    inputs: { [GOODS.COAL]: 1, [GOODS.IRON]: 1 },
    outputs: { [GOODS.SWORD]: 1, [GOODS.SHIELD]: 1 },
    alternateOutputs: [GOODS.SWORD, GOODS.SHIELD],
    maxStock: 6,
    action: 'produce',
    description: 'Forges swords and shields alternately to equip new soldiers.',
  },
  metalworks: {
    id: 'metalworks',
    name: 'Toolsmith',
    size: SITE_TYPE.MEDIUM,
    category: 'industry',
    cost: { plank: 2, stone: 2 },
    buildTime: 13,
    worker: 'toolsmith',
    cycleTime: 8.0,
    inputs: { [GOODS.IRON]: 1, [GOODS.PLANK]: 1 },
    outputs: {},
    maxStock: 6,
    action: 'produce_tool',
    description: 'Forges the exact tools you add to its custom order queue from Iron and Planks.',
  },
  mint: {
    id: 'mint',
    name: 'Mint',
    size: SITE_TYPE.MEDIUM,
    category: 'military',
    cost: { plank: 2, stone: 2 },
    buildTime: 13,
    worker: 'minter',
    cycleTime: 10.0,
    inputs: { [GOODS.COAL]: 1, [GOODS.GOLD_ORE]: 1 },
    outputs: { [GOODS.GOLD]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Strikes gold coins used to promote soldiers in military buildings.',
  },
  school: {
    id: 'school',
    name: 'Village School',
    size: SITE_TYPE.MEDIUM,
    category: 'population',
    cost: { plank: 3, stone: 2 },
    buildTime: 13,
    worker: 'teacher',
    isSchool: true,
    needsFood: true,
    maxStudents: 4,
    maxStock: 6,
    action: 'school',
    description: 'Educates children from Peasant Houses using food, graduating them into new Adult Villagers who move into your HQ.',
  },
  guardhouse: {
    id: 'guardhouse',
    name: 'Guardhouse',
    size: SITE_TYPE.MEDIUM,
    category: 'military',
    cost: { plank: 2, stone: 3 },
    buildTime: 13,
    isMilitary: true,
    maxSoldiers: 3,
    borderRadius: 11.4,
    visionRadius: 14.5,
    description: 'Fortified stone watch-bastion holding up to 3 soldiers with wide border reach.',
  },
  watchtower: {
    id: 'watchtower',
    name: 'Watchtower',
    size: SITE_TYPE.MEDIUM,
    category: 'military',
    cost: { plank: 3, stone: 4 },
    buildTime: 16,
    isMilitary: true,
    maxSoldiers: 6,
    borderRadius: 13.8,
    visionRadius: 17.5,
    description: 'Soaring stone tower housing up to 6 soldiers with vast frontier expansion.',
  },

  // --- LARGE BUILDINGS ---
  farm: {
    id: 'farm',
    name: 'Farm',
    size: SITE_TYPE.LARGE,
    category: 'food',
    cost: { plank: 3, stone: 3 },
    buildTime: 15,
    worker: 'farmer',
    workRadius: 7.5,
    cycleTime: 8.5,
    dutyCooldown: 16.0,
    inputs: { [GOODS.WATER]: 1 },
    maxStock: 6,
    outputs: { [GOODS.GRAIN]: 1 },
    action: 'farm',
    description: 'Prepares wide soil fields with a pick, waters crops using fresh water, and harvests golden grain.',
  },
  pigfarm: {
    id: 'pigfarm',
    name: 'Pig Farm',
    size: SITE_TYPE.LARGE,
    category: 'food',
    cost: { plank: 3, stone: 3 },
    buildTime: 15,
    worker: 'pigbreeder',
    cycleTime: 9.0,
    inputs: { [GOODS.GRAIN]: 1, [GOODS.WATER]: 1 },
    outputs: { [GOODS.PIG]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Raises pigs from grain and water.',
  },
  donkeyfarm: {
    id: 'donkeyfarm',
    name: 'Donkey Farm',
    size: SITE_TYPE.LARGE,
    category: 'economy',
    cost: { plank: 3, stone: 3 },
    buildTime: 15,
    worker: 'donkeybreeder',
    cycleTime: 11.5,
    inputs: { [GOODS.GRAIN]: 1, [GOODS.WATER]: 1 },
    outputs: { [GOODS.DONKEY]: 1 },
    maxStock: 6,
    action: 'produce',
    description: 'Breeds pack donkeys from grain and water to assist carriers on busy cobblestone roads.',
  },
  fortress: {
    id: 'fortress',
    name: 'Fortress',
    size: SITE_TYPE.LARGE,
    category: 'military',
    cost: { plank: 4, stone: 6 },
    buildTime: 22,
    isMilitary: true,
    maxSoldiers: 9,
    borderRadius: 16.8,
    visionRadius: 21.0,
    description: 'Monumental stone castle citadel holding up to 9 soldiers with commanding territory.',
  },

  // --- MINES (mountain slopes) ---
  coal_mine: {
    id: 'coal_mine',
    name: 'Coal Mine',
    size: SITE_TYPE.MINE,
    category: 'industry',
    cost: { plank: 3, stone: 0 },
    buildTime: 11,
    worker: 'miner',
    cycleTime: 8.0,
    needsFood: true,
    mineralType: MINERAL.COAL,
    outputs: { [GOODS.COAL]: 1 },
    maxStock: 6,
    action: 'mine',
    description: 'Extracts coal from mountain veins. Requires bread, fish, or meat.',
  },
  iron_mine: {
    id: 'iron_mine',
    name: 'Iron Mine',
    size: SITE_TYPE.MINE,
    category: 'industry',
    cost: { plank: 3, stone: 0 },
    buildTime: 11,
    worker: 'miner',
    cycleTime: 8.5,
    needsFood: true,
    mineralType: MINERAL.IRON,
    outputs: { [GOODS.IRON_ORE]: 1 },
    maxStock: 6,
    action: 'mine',
    description: 'Extracts iron ore from mountain veins. Requires food.',
  },
  gold_mine: {
    id: 'gold_mine',
    name: 'Gold Mine',
    size: SITE_TYPE.MINE,
    category: 'industry',
    cost: { plank: 3, stone: 0 },
    buildTime: 12,
    worker: 'miner',
    cycleTime: 9.5,
    needsFood: true,
    mineralType: MINERAL.GOLD,
    outputs: { [GOODS.GOLD_ORE]: 1 },
    maxStock: 6,
    action: 'mine',
    description: 'Extracts gold ore for minting coins. Requires food.',
  },
  granite_mine: {
    id: 'granite_mine',
    name: 'Granite Mine',
    size: SITE_TYPE.MINE,
    category: 'industry',
    cost: { plank: 3, stone: 0 },
    buildTime: 11,
    worker: 'miner',
    cycleTime: 8.0,
    needsFood: true,
    mineralType: MINERAL.GRANITE,
    outputs: { [GOODS.STONE]: 1 },
    maxStock: 6,
    action: 'mine',
    description: 'Mines deep granite when surface boulders run low. Requires food.',
  },
};

export const BUILDABLE_BY_SITE = {
  [SITE_TYPE.SMALL]: [
    'woodcutter', 'forester', 'quarry', 'well', 'fishery', 'hunter', 'house', 'barracks',
  ],
  [SITE_TYPE.MEDIUM]: [
    'sawmill', 'mill', 'bakery', 'brewery', 'barbecue', 'slaughterhouse',
    'smelter', 'armory', 'metalworks', 'mint', 'school', 'guardhouse', 'watchtower', 'storehouse',
  ],
  [SITE_TYPE.LARGE]: [
    'farm', 'pigfarm', 'donkeyfarm', 'fortress',
  ],
  [SITE_TYPE.MINE]: [
    'coal_mine', 'iron_mine', 'gold_mine', 'granite_mine',
  ],
};

export const SCENARIOS = [
  {
    id: 'green_valley',
    name: 'Green Valley Continent (1v1)',
    description: 'Vast continent with lush valleys, deep ocean bays, highland autumn woods, desert peninsula, swamps, and snowy peaks.',
    width: 108,
    height: 108,
    hasAI: true,
    climate: 'diverse',
    seed: 1042,
  },
  {
    id: 'sands_and_fjords',
    name: 'Sands & Bays (Ocean Archipelago)',
    description: 'Expansive turquoise inlets, palm-lined beaches, sun-baked desert dunes, dry savanna steppes, and rich highland veins.',
    width: 114,
    height: 114,
    hasAI: true,
    climate: 'desert_ocean',
    seed: 4815,
  },
  {
    id: 'frozen_highlands',
    name: 'Northern Highlands (Snow & Marshes)',
    description: 'Rugged highland forests, misty swamps, snow-draped northern peaks, and sweeping coastal fishing fjords.',
    width: 108,
    height: 108,
    hasAI: true,
    climate: 'nordic',
    seed: 9012,
  },
  {
    id: 'duel_island',
    name: 'Mediterranean Duel (Fast 1v1)',
    description: 'Sunlit cypress hills, drylands, rich coastal shoals, and a central gold massif for brisk expansion and combat.',
    width: 84,
    height: 84,
    hasAI: true,
    climate: 'mediterranean',
    seed: 777,
  },
  {
    id: 'gold_rush',
    name: 'Golden Peaks (Mountain Rich)',
    description: 'Colossal mineral ridges, alpine lakes, highland groves, and arid passes separating two rival empires.',
    width: 104,
    height: 104,
    hasAI: true,
    climate: 'highland',
    seed: 31415,
  },
  {
    id: 'sandbox',
    name: 'Imperial Heartland (Giant Sandbox)',
    description: 'Huge peaceful continent spanning deserts, swamps, highlands, snowy ranges, and abundant fishing bays with no rival.',
    width: 120,
    height: 120,
    hasAI: false,
    climate: 'diverse',
    seed: 2026,
  },
];

export const TUTORIAL_SCENARIO = {
  id: 'tutorial',
  name: 'Tutorial Island',
  description: 'Guided step-by-step introduction: resources, roads, fishing, meat smoking, population growth, and capturing an enemy barracks.',
  width: 68,
  height: 68,
  hasAI: false,
  isTutorial: true,
  climate: 'diverse',
  seed: 2027,
};

// Initial Headquarters inventory (1 starter Donkey only — breed more in a Donkey Farm! Plus starter tools!)
export const INITIAL_HQ_GOODS = {
  [GOODS.WOOD]: 18,
  [GOODS.PLANK]: 32,
  [GOODS.STONE]: 28,
  [GOODS.GRAIN]: 8,
  [GOODS.FLOUR]: 4,
  [GOODS.WATER]: 6,
  [GOODS.BREAD]: 10,
  [GOODS.MEAL]: 8,
  [GOODS.FISH]: 6,
  [GOODS.PIG]: 0,
  [GOODS.MEAT]: 6,
  [GOODS.COAL]: 8,
  [GOODS.IRON_ORE]: 4,
  [GOODS.GOLD_ORE]: 2,
  [GOODS.IRON]: 6,
  [GOODS.GOLD]: 4,
  [GOODS.SWORD]: 4,
  [GOODS.SHIELD]: 4,
  [GOODS.BEER]: 6,
  [GOODS.DONKEY]: 1,
  [GOODS.TOOL_AXE]: 3,
  [GOODS.TOOL_SAW]: 2,
  [GOODS.TOOL_PICKAXE]: 3,
  [GOODS.TOOL_HAMMER]: 3,
  [GOODS.TOOL_SCYTHE]: 2,
  [GOODS.TOOL_SHOVEL]: 2,
  [GOODS.TOOL_ROD]: 2,
  [GOODS.TOOL_BOW]: 2,
  [GOODS.TOOL_CLEAVER]: 1,
  [GOODS.TOOL_ROLLING_PIN]: 2,
  [GOODS.TOOL_TONGS]: 2,
};

export const DIRECTIONS_EVEN = [
  { dx: 1, dy: 0, name: 'E' },
  { dx: 0, dy: 1, name: 'SE' },
  { dx: -1, dy: 1, name: 'SW' },
  { dx: -1, dy: 0, name: 'W' },
  { dx: -1, dy: -1, name: 'NW' },
  { dx: 0, dy: -1, name: 'NE' },
];

export const DIRECTIONS_ODD = [
  { dx: 1, dy: 0, name: 'E' },
  { dx: 1, dy: 1, name: 'SE' },
  { dx: 0, dy: 1, name: 'SW' },
  { dx: -1, dy: 0, name: 'W' },
  { dx: 0, dy: -1, name: 'NW' },
  { dx: 1, dy: -1, name: 'NE' },
];

export function getNeighbors(x, y, width, height) {
  const dirs = (y & 1) === 0 ? DIRECTIONS_EVEN : DIRECTIONS_ODD;
  const result = [];
  for (let i = 0; i < 6; i++) {
    const nx = x + dirs[i].dx;
    const ny = y + dirs[i].dy;
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
      result.push({ x: nx, y: ny, dir: i });
    }
  }
  return result;
}

export function getNeighborDir(x, y, dir) {
  const dirs = (y & 1) === 0 ? DIRECTIONS_EVEN : DIRECTIONS_ODD;
  return { x: x + dirs[dir].dx, y: y + dirs[dir].dy };
}

export function getSENeighbor(x, y) {
  return getNeighborDir(x, y, 1);
}

export function getNWNeighbor(x, y) {
  return getNeighborDir(x, y, 4);
}

// Convert grid vertex to world pixel position (before camera transform)
export function gridToWorld(x, y, elev = 0) {
  return {
    wx: (x + (y & 1) * 0.5) * TILE_W,
    wy: y * TILE_H - elev * ELEV_SCALE,
  };
}

// Euclidean distance in hex-grid world units (normalized to ~1 per tile)
export function gridDist(x1, y1, x2, y2) {
  const dx = (x1 + (y1 & 1) * 0.5) - (x2 + (y2 & 1) * 0.5);
  const dy = (y1 - y2) * 0.866;
  return Math.hypot(dx, dy);
}
