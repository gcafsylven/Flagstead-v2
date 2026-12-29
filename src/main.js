// Flagstead 3D (v2) Entry Point — connects our decoupled sim engine to Three.js.
import { createAIController, stepAI } from './ai.js';
import { SCENARIOS } from './constants.js';
import { createGameState, stepSimulation } from './simulation.js';
import { createScene3D } from './scene3d.js';
import { createUI3D } from './ui3d.js';
import { initVersionCheck } from './version.js';

initVersionCheck();

const mount = document.getElementById('viewport');
let speed = 1;
let mapSeedOffset = 0;
let state = createGameState(SCENARIOS[0]);
let ai = createAIController();
let uiApi = null;

const sceneApi = createScene3D(mount, state, {
  onToast: (msg, kind) => uiApi?.showToast(msg, kind),
  onSelect: (sel) => uiApi?.renderPopup(sel),
  onStateChange: () => uiApi?.updateResources(),
  onSetSpeed: (sp) => {
    speed = sp;
    uiApi?.syncSpeedButtons?.(sp);
  },
});

uiApi = createUI3D(() => state, sceneApi, {
  setSpeed: (sp) => { speed = sp; },
  newMap: () => {
    mapSeedOffset += 17;
    const sc = { ...SCENARIOS[0], seed: (SCENARIOS[0].seed || 42) + mapSeedOffset };
    state = createGameState(sc);
    ai = createAIController();
    sceneApi.rebuildWorld(state);
    uiApi.renderPopup(null);
    uiApi.updateResources();
    uiApi.showToast('Generated fresh 3D island!', 'success');
  },
});

uiApi.updateResources();

let lastTs = performance.now();
let elapsed = 0;
let resTimer = 0;

function loop(ts) {
  requestAnimationFrame(loop);
  const rawDt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
  lastTs = ts;
  elapsed += rawDt;

  if (speed > 0) {
    stepSimulation(state, rawDt * speed);
    stepAI(state, ai, rawDt * speed);
  }
  sceneApi.renderFrame(rawDt, elapsed);

  resTimer += rawDt;
  if (resTimer >= 0.6) {
    resTimer = 0;
    uiApi.updateResources();
    uiApi.refreshPopup?.();
  }
}

requestAnimationFrame(loop);
