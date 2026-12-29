// Flagstead 3D (v2) Entry Point — Welcome Screen, Full Preloader, and Decoupled Three.js Engine.
import { createAIController, stepAI } from './ai.js';
import { SCENARIOS, TUTORIAL_SCENARIO } from './constants.js';
import { createGameState, stepSimulation } from './simulation.js';
import { preloadAllAssets3D } from './models3d.js';
import { preloadTerrainTextures } from './terrain3d.js';
import { createScene3D } from './scene3d.js';
import { createUI3D } from './ui3d.js';
import { APP_VERSION, initVersionCheck } from './version.js';

initVersionCheck();

const welcomeEl = document.getElementById('v2-welcome');
const welcomeVerEl = document.getElementById('v2-welcome-ver');
const welcomeModesEl = document.getElementById('v2-welcome-modes');
const loadingBoxEl = document.getElementById('v2-loading-box');
const loadFillEl = document.getElementById('v2-load-fill');
const loadStatusEl = document.getElementById('v2-load-status');
const startRandomBtn = document.getElementById('btn-start-random');
const startTutorialBtn = document.getElementById('btn-start-tutorial');
const mount = document.getElementById('viewport');

if (welcomeVerEl) welcomeVerEl.textContent = `v${APP_VERSION}`;

let speed = 1;
let mapSeedOffset = 0;
let testMode = false;
let state = null;
let ai = null;
let sceneApi = null;
let uiApi = null;
let started = false;
let lastTs = performance.now();
let elapsed = 0;
let resTimer = 0;

function loop(ts) {
  requestAnimationFrame(loop);
  const rawDt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
  lastTs = ts;
  elapsed += rawDt;

  if (speed > 0 && state && ai) {
    stepSimulation(state, rawDt * speed);
    if (state.scenario?.hasAI && !state.scenario?.isTutorial) {
      stepAI(state, ai, rawDt * speed);
    }
  }
  if (sceneApi) sceneApi.renderFrame(rawDt, elapsed);

  resTimer += rawDt;
  if (resTimer >= 0.35) {
    resTimer = 0;
    uiApi?.updateResources();
    uiApi?.updateTutorialUI?.();
    uiApi?.refreshPopup?.();
  }
}

async function startGame(mode = 'random') {
  if (started) return;
  started = true;
  if (startRandomBtn) startRandomBtn.disabled = true;
  if (startTutorialBtn) startTutorialBtn.disabled = true;
  if (welcomeModesEl) welcomeModesEl.classList.add('hidden');
  if (loadingBoxEl) loadingBoxEl.classList.remove('hidden');

  await preloadAllAssets3D((done, total, label) => {
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
    if (loadFillEl) loadFillEl.style.width = `${pct}%`;
    if (loadStatusEl) loadStatusEl.textContent = label || `Loading... ${pct}%`;
  }, preloadTerrainTextures);

  if (loadStatusEl) loadStatusEl.textContent = mode === 'tutorial' ? 'Preparing tutorial island...' : 'Generating island...';
  await new Promise((r) => setTimeout(r, 16));

  state = createGameState(mode === 'tutorial' ? TUTORIAL_SCENARIO : SCENARIOS[0]);
  state.testMode = testMode;
  state.revealAllMap = testMode;
  ai = createAIController();

  sceneApi = createScene3D(mount, state, {
    onToast: (msg, kind) => uiApi?.showToast(msg, kind),
    onSelect: (sel) => uiApi?.renderPopup(sel),
    onStateChange: () => {
      uiApi?.updateResources();
      uiApi?.updateTutorialUI?.();
    },
    onRoadLockChange: (locked, name) => uiApi?.setRoadLockUI(locked, name),
    onSetSpeed: (sp) => {
      speed = sp;
      uiApi?.syncSpeedButtons?.(sp);
    },
  });

  uiApi = createUI3D(() => state, sceneApi, {
    setSpeed: (sp) => { speed = sp; },
    toggleTestMode: () => {
      testMode = !testMode;
      state.testMode = testMode;
      state.revealAllMap = testMode;
      sceneApi.refreshFog();
      return testMode;
    },
    startTutorial: () => {
      state = createGameState(TUTORIAL_SCENARIO);
      state.testMode = false;
      testMode = false;
      state.revealAllMap = false;
      ai = createAIController();
      sceneApi.rebuildWorld(state);
      uiApi.renderPopup(null);
      uiApi.syncTestModeUI(false);
      uiApi.updateResources();
      uiApi.updateTutorialUI();
      uiApi.showToast('Tutorial started! Follow the guide on the right.', 'info');
    },
    newMap: () => {
      mapSeedOffset += 17;
      const sc = { ...SCENARIOS[0], seed: (SCENARIOS[0].seed || 42) + mapSeedOffset };
      state = createGameState(sc);
      state.testMode = testMode;
      state.revealAllMap = testMode;
      ai = createAIController();
      sceneApi.rebuildWorld(state);
      uiApi.renderPopup(null);
      uiApi.updateResources();
      uiApi.updateTutorialUI();
      uiApi.syncTestModeUI(testMode);
      uiApi.showToast('Generated fresh 3D island!', 'success');
    },
  });

  uiApi.syncTestModeUI(testMode);
  uiApi.updateResources();
  uiApi.updateTutorialUI();

  // Render 1 complete frame behind the loading screen so shaders compile & REAL HQ/trees/villagers show immediately!
  sceneApi.renderFrame(0.016, 0);

  document.body.classList.remove('pre-game');
  if (welcomeEl) {
    welcomeEl.classList.add('fade-out');
    setTimeout(() => welcomeEl.classList.add('hidden'), 380);
  }
  lastTs = performance.now();
  requestAnimationFrame(loop);
}

startRandomBtn?.addEventListener('click', () => {
  startGame('random');
});
startTutorialBtn?.addEventListener('click', () => {
  startGame('tutorial');
});
