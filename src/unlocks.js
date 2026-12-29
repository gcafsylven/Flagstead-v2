// Progressive building unlock system for Flagstead.
// Guides players gently from basic resource huts & Barracks -> Peasant House -> School
// -> Crops, Livestock & Windmill -> Mountain Mines -> Smelting, Tools, Armory, Mint & Fortress.

import { BUILDABLE_BY_SITE, BUILDING_DEFS, FACTION } from './constants.js';
import { getCurrentTutorialStep, isBuildingAllowedInTutorial } from './tutorial.js';

const ANY_MINE_TYPES = ['coal_mine', 'iron_mine', 'gold_mine', 'granite_mine'];

// Each entry lists prerequisites:
//   - string: that exact building type must be active
//   - { anyOf: string[], label: string }: at least one listed building type must be active
export const BUILDING_UNLOCK_RULES = {
  // Tier 0: Woodcutter & Quarry first before anything else!
  woodcutter: [],
  quarry: [],

  // Tier 1: Unlocked once both Woodcutter and Quarry are active
  forester: ['woodcutter', 'quarry'],
  sawmill: ['woodcutter', 'quarry'],
  well: ['woodcutter', 'quarry'],
  fishery: ['woodcutter', 'quarry'],
  hunter: ['woodcutter', 'quarry'],
  barbecue: ['woodcutter', 'quarry'],
  barracks: ['woodcutter', 'quarry'],

  // Tier 2: Peasant House & Storehouse (once basic lumber + stone industry is running)
  house: ['woodcutter', 'sawmill', 'quarry'],
  storehouse: ['woodcutter', 'sawmill', 'quarry'],

  // Tier 3: School (educates children growing up in Peasant Houses)
  school: ['house'],

  // Tier 4: Farms, Livestock, Windmill, Food & Guardhouse
  farm: ['school'],
  pigfarm: ['school'],
  donkeyfarm: ['school'],
  guardhouse: ['school'],
  mill: ['farm'],
  brewery: ['farm'],
  bakery: ['mill'],
  slaughterhouse: ['pigfarm'],
  watchtower: ['guardhouse'],

  // Tier 5: Mountain Mines (unlock after Windmill so food & village economy are established)
  coal_mine: ['mill'],
  iron_mine: ['mill'],
  gold_mine: ['mill'],
  granite_mine: ['mill'],

  // Tier 6: Advanced Industry — Smelting, Toolsmith, Armory, Gold Mint & Fortress
  smelter: [{ anyOf: ANY_MINE_TYPES, label: 'Any Mine' }],
  metalworks: ['smelter'],
  armory: ['smelter'],
  mint: ['gold_mine'],
  fortress: ['watchtower'],
};

export function hasActiveBuilding(state, faction, typeId) {
  for (const b of state.buildings.values()) {
    if (b.faction === faction && b.state === 'active' && b.type === typeId) return true;
  }
  return false;
}

export function getBuildingUnlockStatus(state, typeId, faction = FACTION.PLAYER) {
  if (state?.testMode && faction === FACTION.PLAYER) {
    return { unlocked: true, items: [], summary: '' };
  }
  if (state?.tutorial?.active && faction === FACTION.PLAYER) {
    if (isBuildingAllowedInTutorial(state, typeId)) {
      return { unlocked: true, items: [], summary: '' };
    }
    const step = getCurrentTutorialStep(state);
    return {
      unlocked: false,
      items: [{ label: step?.title ? `Complete: ${step.title}` : 'Tutorial step', met: false }],
      summary: 'Unlocked in a later tutorial step',
    };
  }
  const rules = BUILDING_UNLOCK_RULES[typeId];
  if (!rules || rules.length === 0) {
    return { unlocked: true, items: [], summary: '' };
  }
  const items = [];
  let allMet = true;
  for (const req of rules) {
    if (typeof req === 'string') {
      const met = hasActiveBuilding(state, faction, req);
      if (!met) allMet = false;
      items.push({ label: BUILDING_DEFS[req]?.name || req, met });
    } else if (req && Array.isArray(req.anyOf)) {
      const met = req.anyOf.some((id) => hasActiveBuilding(state, faction, id));
      if (!met) allMet = false;
      items.push({ label: req.label || req.anyOf.map((id) => BUILDING_DEFS[id]?.name || id).join(' / '), met });
    }
  }
  const missing = items.filter((it) => !it.met).map((it) => it.label);
  return {
    unlocked: allMet,
    items,
    summary: allMet ? '' : `Requires: ${missing.join(', ')}`,
  };
}

export function getUnlockedSet(state, faction = FACTION.PLAYER) {
  const set = new Set();
  for (const ids of Object.values(BUILDABLE_BY_SITE)) {
    for (const id of ids) {
      if (getBuildingUnlockStatus(state, id, faction).unlocked) {
        set.add(id);
      }
    }
  }
  return set;
}

export function getCategoryUnlockStatus(state, size, faction = FACTION.PLAYER) {
  const ids = BUILDABLE_BY_SITE[size] || [];
  let unlockedCount = 0;
  let nextHint = '';
  for (const id of ids) {
    const st = getBuildingUnlockStatus(state, id, faction);
    if (st.unlocked) unlockedCount++;
    else if (!nextHint) nextHint = `${BUILDING_DEFS[id]?.name || id}: ${st.summary}`;
  }
  return {
    anyUnlocked: unlockedCount > 0,
    unlockedCount,
    totalCount: ids.length,
    nextHint,
  };
}
