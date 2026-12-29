// Public facade for simulation engine.
// Implementation lives in focused modules under src/sim/*.js.

import { FACTION } from './constants.js';
import { recomputeSiteCache } from './mapGen.js';
import { updateBuildings } from './sim/buildings.js';
import { runEconomyDispatch } from './sim/logistics.js';
import { updateSettlers } from './sim/settlers.js';
import { recomputeBorders, recomputeVision } from './sim/territory.js';
import { updateNatureGrowth, updateWildlife } from './sim/wildlife.js';
import { updateTutorial } from './tutorial.js';

export function stepSimulation(state, dt) {
  if (state.paused || state.winner !== null) return;
  const scaledDt = Math.min(dt, 0.1) * state.speed;
  state.time += scaledDt;

  // 1. Update buildings (production, animations, recruitment)
  updateBuildings(state, scaledDt);

  // 2. Update settlers (carriers, builders, workers, geologists, scouts, soldiers)
  updateSettlers(state, scaledDt);

  // 2b. Update living wildlife (deer, rabbits, ducks, soaring birds, butterflies)
  updateWildlife(state, scaledDt);

  // 3. Periodic economy dispatcher (carriers, workers, material requests, goods routing)
  state.economyTimer += scaledDt;
  if (state.economyTimer >= 0.85) {
    state.economyTimer = 0;
    runEconomyDispatch(state, FACTION.PLAYER);
    if (state.scenario.hasAI) {
      runEconomyDispatch(state, FACTION.AI);
    }
  }

  // 4. Periodic natural growth (saplings -> mature trees, wheat -> ripe wheat)
  state.growthTimer += scaledDt;
  if (state.growthTimer >= 3.0) {
    state.growthTimer = 0;
    updateNatureGrowth(state);
  }

  // 4b. Smooth live fog-of-war exploration reveal when scouts, soldiers, or geologists roam
  state.visionTimer = (state.visionTimer || 0) + scaledDt;
  if (state.visionTimer >= 0.45) {
    state.visionTimer = 0;
    for (const s of state.settlers.values()) {
      if (s.faction === FACTION.PLAYER && s.state !== 'inside_building' && (s.role === 'scout' || s.role === 'soldier' || s.role === 'geologist')) {
        state.visionDirty = true;
        break;
      }
    }
  }

  // 5. Update visual effects
  for (let i = state.effects.length - 1; i >= 0; i--) {
    const e = state.effects[i];
    e.age += scaledDt;
    if (e.age >= e.duration) {
      state.effects.splice(i, 1);
    }
  }

  if (state.bordersDirty) recomputeBorders(state);
  if (state.visionDirty) recomputeVision(state);
  if (state.sitesDirty) {
    recomputeSiteCache(state, FACTION.PLAYER);
    state.sitesDirty = false;
  }

  if (state.tutorial?.active) {
    updateTutorial(state);
  }
}

export {
  createGameState,
  emitSound,
  pushNotification,
  addEffect,
  serializeState,
  deserializeState,
} from './sim/state.js';
export {
  placeFlag,
  buildRoad,
  removeRoad,
  removeFlag,
  placeBuilding,
  demolishBuilding,
} from './sim/construction.js';
export {
  toggleBuildingPause,
  toggleBuildingGold,
  enqueueToolOrder,
  dequeueToolOrder,
  clearToolQueue,
  setBuildingTargetSoldiers,
  callGeologist,
  callScout,
  getAvailableAttackers,
  launchAttack,
} from './sim/commands.js';
export {
  findHQ,
  getFactionTotalGoods,
  getFactionMilitarySummary,
  getFactionPopulationSummary,
  getMineVeinInfo,
} from './sim/shared.js';
export { recomputeBorders, recomputeVision } from './sim/territory.js';
export { setAllMilitaryGold } from './sim/logistics.js';
export {
  advanceTutorialManual,
  getCurrentTutorialStep,
  getTutorialStepStatus,
} from './tutorial.js';
