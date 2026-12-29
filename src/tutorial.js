// Guided Tutorial state machine for Flagstead 3D.
// Teaches basics one building at a time: resources -> Woodcutter & roads -> Quarry -> Sawmill
// -> Fishery -> Meat Smoker -> Well -> Peasant House -> Village School
// -> Guardhouse near enemy border -> Attack Enemy Barracks (2 vs 1) -> Victory!

import { FACTION } from './constants.js';
import { findFlagPath } from './pathfinding.js';
import { getAvailableAttackers } from './sim/commands.js';
import { findHQ } from './sim/shared.js';
import { emitSound, pushNotification } from './sim/state.js';

function getConnectedBuildingInfo(state, typeId) {
  const hq = findHQ(state, FACTION.PLAYER);
  let best = null;
  for (const b of state.buildings.values()) {
    if (b.faction !== FACTION.PLAYER || b.type !== typeId) continue;
    const connected = !!(hq && findFlagPath(state, hq.flagId, b.flagId, FACTION.PLAYER));
    const active = b.state === 'active';
    const info = { exists: true, connected, active, building: b };
    if (active && connected) return info;
    if (!best || (connected && !best.connected)) best = info;
  }
  return best || { exists: false, connected: false, active: false, building: null };
}

function buildingRoadStatus(state, typeId, placePrompt) {
  const info = getConnectedBuildingInfo(state, typeId);
  if (!info.exists) return placePrompt;
  if (!info.connected) return 'Now connect its flag to your HQ road network!';
  return 'Road connected!';
}

export const TUTORIAL_STEPS = [
  {
    id: 'welcome_resources',
    title: 'Welcome to Flagstead!',
    body: 'Check the bottom bar for your starting resources: Logs, Planks, Stone, Smoked Meals, and Soldiers. Your castle is your Headquarters (HQ) — all roads start from its blue Entrance Flag. Drag to pan and scroll or pinch to zoom.',
    manualNext: true,
    nextLabel: "Let's Build →",
    allowedBuildings: [],
    categoryHint: null,
    getStatus: () => 'Read the overview, then press "Let\'s Build →" to start.',
    checkDone: () => false,
  },
  {
    id: 'build_woodcutter',
    title: '1. Woodcutter & Roads',
    body: 'Open Small → Woodcutter and click a glowing green pad near the trees north of your HQ. Then tap a glowing golden beacon (or your HQ flag) to connect a Road so carpenters & carriers can walk there!',
    allowedBuildings: ['woodcutter'],
    categoryHint: 'small',
    focusTarget: () => ({ x: 24, y: 31 }),
    focusLabel: 'Show Forest',
    getStatus: (state) => buildingRoadStatus(state, 'woodcutter', 'Open Small → Woodcutter and place it near the forest.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'woodcutter').connected,
  },
  {
    id: 'build_quarry',
    title: '2. Gather Stone',
    body: 'Buildings also need Stone. Open Small → Quarry, place it beside the jagged granite rocks west of your HQ, and connect its road.',
    allowedBuildings: ['quarry'],
    categoryHint: 'small',
    focusTarget: () => ({ x: 20, y: 33 }),
    focusLabel: 'Show Rocks',
    getStatus: (state) => buildingRoadStatus(state, 'quarry', 'Open Small → Quarry and place it beside the granite rocks.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'quarry').connected,
  },
  {
    id: 'build_sawmill',
    title: '3. Saw Logs into Planks',
    body: 'Raw Logs must be sawn into Planks for construction. Open Medium → Sawmill, place it on flat ground, and connect it by road.',
    allowedBuildings: ['sawmill'],
    categoryHint: 'medium',
    getStatus: (state) => buildingRoadStatus(state, 'sawmill', 'Open Medium → Sawmill and place it near your village.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'sawmill').connected,
  },
  {
    id: 'build_fishery',
    title: '4. Fishing the Coast',
    body: 'Your village needs food! Open Small → Fishery and place it near the fish-rich bay south of your HQ, then connect its road. The fisher walks to the shore to catch Raw Fish.',
    allowedBuildings: ['fishery'],
    categoryHint: 'small',
    focusTarget: () => ({ x: 24, y: 39 }),
    focusLabel: 'Show Fishing Bay',
    getStatus: (state) => buildingRoadStatus(state, 'fishery', 'Open Small → Fishery and place it near the southern bay.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'fishery').connected,
  },
  {
    id: 'build_smoker',
    title: '5. Smoke Fish & Meat',
    body: 'Raw Fish and Raw Meat are smoked over firewood into hearty Smoked Meals. Open Medium → Meat Smoker, place it near your village, and connect its road.',
    allowedBuildings: ['barbecue'],
    categoryHint: 'medium',
    getStatus: (state) => buildingRoadStatus(state, 'barbecue', 'Open Medium → Meat Smoker and connect it by road.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'barbecue').connected,
  },
  {
    id: 'build_well',
    title: '6. Grow Citizens: Fresh Water',
    body: 'To grow your population, families need both Smoked Meals and fresh Water. Open Small → Well, place it on green ground, and connect its road.',
    allowedBuildings: ['well'],
    categoryHint: 'small',
    getStatus: (state) => buildingRoadStatus(state, 'well', 'Open Small → Well and connect it by road.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'well').connected,
  },
  {
    id: 'build_house',
    title: '7. Grow Citizens: Peasant House',
    body: 'Open Small → Peasant House and connect it by road. A husband and wife will move in, eat Smoked Meals & Water, and raise children in their garden!',
    allowedBuildings: ['house'],
    categoryHint: 'small',
    getStatus: (state) => buildingRoadStatus(state, 'house', 'Open Small → Peasant House and connect it by road.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'house').connected,
  },
  {
    id: 'build_school',
    title: '8. Grow Citizens: Village School',
    body: 'Open Medium → Village School and connect it by road. Children walk from Peasant Houses to the School and graduate into new Adult Settlers who join your HQ!',
    allowedBuildings: ['school'],
    categoryHint: 'medium',
    getStatus: (state) => buildingRoadStatus(state, 'school', 'Open Medium → Village School and connect it by road.'),
    checkDone: (state) => getConnectedBuildingInfo(state, 'school').connected,
  },
  {
    id: 'build_guardhouse',
    title: '9. Guardhouse on the Enemy Border',
    body: 'An enemy Barracks guards the eastern border! Open Medium → Guardhouse, build it close to the red border, and connect its road. Three soldiers will march in (1 defends, freeing 2 to attack!).',
    allowedBuildings: ['guardhouse'],
    categoryHint: 'medium',
    focusTarget: () => ({ x: 33, y: 34 }),
    focusLabel: 'Show Enemy Border',
    onEnter: (state) => {
      state.tutorial.revealEnemyOutpost = true;
      state.tutorial.pendingAutoFocus = { x: 33, y: 34, zoom: 0.95 };
      state.visionDirty = true;
    },
    getStatus: (state) => {
      const info = getConnectedBuildingInfo(state, 'guardhouse');
      if (!info.exists) return 'Place a Guardhouse near the red eastern border.';
      if (!info.connected) return 'Connect the Guardhouse flag to your road network!';
      if (!info.active) {
        const pct = Math.round((info.building.buildProgress || 0) * 100);
        return `Constructing Guardhouse (${pct}%)...`;
      }
      const garrison = info.building.soldiers?.length || 0;
      return `Waiting for soldiers to garrison (${garrison}/3)...`;
    },
    checkDone: (state) => {
      const info = getConnectedBuildingInfo(state, 'guardhouse');
      if (!info.active) return false;
      const ebId = state.tutorialEnemyBarracksId;
      if (!ebId) return false;
      return getAvailableAttackers(state, ebId, FACTION.PLAYER).total >= 2;
    },
  },
  {
    id: 'attack_enemy',
    title: '10. Capture the Enemy Barracks!',
    body: 'Click the red Enemy Barracks! It has only 1 defender, while your Guardhouse can send 2 soldiers. Set the attack slider to 2 and click ⚔ Launch Attack! Capture it to win!',
    allowedBuildings: [],
    categoryHint: null,
    focusTarget: () => ({ x: 42, y: 34 }),
    focusLabel: 'Focus Enemy Barracks',
    onEnter: (state) => {
      state.tutorial.revealEnemyOutpost = true;
      state.tutorial.pendingAutoFocus = { x: 42, y: 34, zoom: 1.0 };
      state.visionDirty = true;
    },
    getStatus: (state) => {
      for (const s of state.settlers.values()) {
        if (s.faction === FACTION.PLAYER && (s.state === 'marching_attack' || s.state === 'fighting' || s.state === 'waiting_to_fight')) {
          return '⚔ Soldiers marching to battle!';
        }
      }
      return 'Click the red Enemy Barracks and attack with 2 soldiers.';
    },
    checkDone: (state) => {
      const eb = state.buildings.get(state.tutorialEnemyBarracksId);
      return !!(eb && eb.faction === FACTION.PLAYER);
    },
  },
];

export function createTutorialState() {
  return {
    active: true,
    completed: false,
    victoryDismissed: false,
    stepIndex: 0,
    revealEnemyOutpost: false,
    pendingAutoFocus: null,
  };
}

export function getCurrentTutorialStep(state) {
  if (!state?.tutorial) return null;
  if (state.tutorial.stepIndex < 0 || state.tutorial.stepIndex >= TUTORIAL_STEPS.length) return null;
  return TUTORIAL_STEPS[state.tutorial.stepIndex];
}

export function getTutorialStepStatus(state) {
  const step = getCurrentTutorialStep(state);
  if (!step) return '';
  return typeof step.getStatus === 'function' ? step.getStatus(state) : '';
}

export function isBuildingAllowedInTutorial(state, typeId) {
  const step = getCurrentTutorialStep(state);
  if (!step) return false;
  return Array.isArray(step.allowedBuildings) && step.allowedBuildings.includes(typeId);
}

function advanceToStep(state, nextIdx) {
  const tut = state.tutorial;
  if (!tut) return;
  if (nextIdx >= TUTORIAL_STEPS.length) {
    tut.active = false;
    tut.completed = true;
    tut.stepIndex = TUTORIAL_STEPS.length;
    state.winner = FACTION.PLAYER;
    emitSound(state, 'victory');
    pushNotification(state, 'Tutorial Complete! You captured the Enemy Barracks!', 'success');
    return;
  }
  tut.stepIndex = nextIdx;
  const nextStep = TUTORIAL_STEPS[nextIdx];
  if (nextStep?.onEnter) nextStep.onEnter(state);
  pushNotification(state, `Tutorial: ${nextStep.title}`, 'info');
}

export function advanceTutorialManual(state) {
  const step = getCurrentTutorialStep(state);
  if (!state?.tutorial?.active || !step || !step.manualNext) return false;
  advanceToStep(state, state.tutorial.stepIndex + 1);
  return true;
}

export function updateTutorial(state) {
  const tut = state?.tutorial;
  if (!tut || !tut.active || tut.completed) return;
  const step = getCurrentTutorialStep(state);
  if (!step) return;
  if (!step.manualNext && typeof step.checkDone === 'function' && step.checkDone(state)) {
    advanceToStep(state, tut.stepIndex + 1);
  }
}
