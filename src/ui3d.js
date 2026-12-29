// Clean Flagstead v2 (3D) top bar, build drawer, resource strip & entity inspector popup.
import { BUILDING_DEFS, FACTION, GOODS, SITE_TYPE } from './constants.js';
import { getBuildingUnlockStatus } from './unlocks.js';
import { getFactionMilitarySummary, getFactionTotalGoods } from './simulation.js';

export function createUI3D(stateGetter, sceneApi, actions) {
  const topBar = document.getElementById('v2-top-bar');
  const drawer = document.getElementById('v2-build-drawer');
  const popup = document.getElementById('v2-popup');
  const toastEl = document.getElementById('v2-toast');
  const resStrip = document.getElementById('v2-resources');
  let openSize = null;
  let toastTimer = null;

  function showToast(msg, kind = 'info') {
    toastEl.textContent = msg;
    toastEl.className = `v2-toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  function renderDrawer() {
    if (!openSize) {
      drawer.classList.remove('open');
      drawer.innerHTML = '';
      return;
    }
    const state = stateGetter();
    const list = Object.entries(BUILDING_DEFS).filter(
      ([type, def]) => type !== 'headquarters' && def.size === openSize && def.buildable !== false
    );
    drawer.innerHTML = list.map(([type, def]) => {
      const ul = getBuildingUnlockStatus(state, type, FACTION.PLAYER);
      const cost = Object.entries(def.cost || {})
        .filter(([, n]) => n > 0)
        .map(([g, n]) => `${n} ${g}`)
        .join(', ');
      return `
        <button class="v2-bld-btn ${ul.unlocked ? '' : 'locked'}" data-type="${type}" ${ul.unlocked ? '' : `title="${ul.reason || 'Locked'}" disabled`}>
          <span class="name">${def.name}</span>
          <span class="cost">${ul.unlocked ? (cost || 'Free') : `🔒 ${ul.shortLabel || 'Locked'}`}</span>
        </button>
      `;
    }).join('');
    drawer.classList.add('open');
    drawer.querySelectorAll('button[data-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.type;
        sceneApi.setPlaceType(type);
        openSize = null;
        renderDrawer();
        showToast(`Click a green pad to place ${BUILDING_DEFS[type].name} (Esc to cancel).`, 'info');
      });
    });
  }

  function renderPopup(sel) {
    if (!sel) {
      popup.classList.remove('open');
      popup.innerHTML = '';
      return;
    }
    const state = stateGetter();
    if (sel.type === 'building') {
      const bld = state.buildings.get(sel.id);
      if (!bld) return renderPopup(null);
      const def = BUILDING_DEFS[bld.type] || { name: bld.type };
      popup.innerHTML = `
        <div class="v2-pop-title">${def.name}</div>
        <div class="v2-pop-sub">${bld.state === 'constructing' ? `Building ${Math.round((bld.buildProgress || 0) * 100)}%` : bld.paused ? 'Paused' : bld.workerPresent ? 'Working' : 'Waiting for worker'}</div>
        <div class="v2-pop-actions">
          ${bld.type !== 'headquarters' ? `<button id="pop-pause">${bld.paused ? 'Resume' : 'Pause'}</button>` : ''}
          <button id="pop-road">Draw Road</button>
          ${bld.type !== 'headquarters' ? `<button id="pop-del" class="danger">Demolish</button>` : ''}
        </div>
      `;
      popup.classList.add('open');
      popup.querySelector('#pop-pause')?.addEventListener('click', () => sceneApi.pauseSelected());
      popup.querySelector('#pop-road')?.addEventListener('click', () => {
        sceneApi.setRoadMode(true, bld.flagId);
        showToast('Click a destination flag or open tile to connect road.', 'info');
      });
      popup.querySelector('#pop-del')?.addEventListener('click', () => sceneApi.demolishSelected());
    } else if (sel.type === 'flag') {
      const flag = state.flags.get(sel.id);
      if (!flag) return renderPopup(null);
      popup.innerHTML = `
        <div class="v2-pop-title">Flag #${flag.id}</div>
        <div class="v2-pop-sub">Goods waiting: ${(flag.goods || []).length}</div>
        <div class="v2-pop-actions">
          <button id="pop-road">Draw Road</button>
          <button id="pop-geo">Call Geologist</button>
        </div>
      `;
      popup.classList.add('open');
      popup.querySelector('#pop-road')?.addEventListener('click', () => {
        sceneApi.setRoadMode(true, flag.id);
        showToast('Click a destination flag or open tile to connect road.', 'info');
      });
      popup.querySelector('#pop-geo')?.addEventListener('click', () => sceneApi.callGeologistAtSelected());
    }
  }

  function updateResources() {
    const state = stateGetter();
    const totals = getFactionTotalGoods(state, FACTION.PLAYER);
    const mil = getFactionMilitarySummary(state, FACTION.PLAYER);
    resStrip.innerHTML = `
      <span>🪵 ${totals[GOODS.WOOD] || 0}</span>
      <span>📐 ${totals[GOODS.PLANK] || 0}</span>
      <span>🪨 ${totals[GOODS.STONE] || 0}</span>
      <span>🌾 ${totals[GOODS.GRAIN] || 0}</span>
      <span>🐟 ${totals[GOODS.FISH] || 0}</span>
      <span>⚔️ ${mil.totalSoldiers || 0}</span>
    `;
  }

  // Bind top bar controls
  const sizeMap = { small: SITE_TYPE.SMALL, medium: SITE_TYPE.MEDIUM, large: SITE_TYPE.LARGE, mine: SITE_TYPE.MINE };
  topBar.querySelectorAll('[data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sz = sizeMap[btn.dataset.size];
      openSize = openSize === sz ? null : sz;
      renderDrawer();
    });
  });
  topBar.querySelector('#btn-road')?.addEventListener('click', () => {
    openSize = null;
    renderDrawer();
    const active = !sceneApi.getUIState().roadMode;
    sceneApi.setRoadMode(active, null);
    if (active) showToast('Click a flag or open tile to start drawing a 3D road.', 'info');
  });
  topBar.querySelector('#btn-orbit-l')?.addEventListener('click', () => sceneApi.orbitStep(-1));
  topBar.querySelector('#btn-orbit-r')?.addEventListener('click', () => sceneApi.orbitStep(1));
  topBar.querySelector('#btn-hq')?.addEventListener('click', () => sceneApi.focusOnHQ());
  topBar.querySelector('#btn-new-map')?.addEventListener('click', () => actions.newMap());
  topBar.querySelectorAll('[data-speed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sp = Number(btn.dataset.speed);
      actions.setSpeed(sp);
      topBar.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === sp));
    });
  });

  return { showToast, renderPopup, renderDrawer, updateResources };
}
