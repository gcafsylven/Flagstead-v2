// Flagstead v2 (3D) — 2D-style building preview menu, unlock badges, tooltips, mobile press-and-hold & menu dropdown.
import { BUILDING_DEFS, FACTION, GOODS, SITE_TYPE } from './constants.js';
import { getBuildingUnlockStatus, getCategoryUnlockStatus } from './unlocks.js';
import { getFactionMilitarySummary, getFactionTotalGoods } from './simulation.js';

const ICON_BASE = new URL('../assets/icons/buildings/', import.meta.url).href;
const SIZE_LABELS = {
  [SITE_TYPE.SMALL]: 'Small',
  [SITE_TYPE.MEDIUM]: 'Medium',
  [SITE_TYPE.LARGE]: 'Large',
  [SITE_TYPE.MINE]: 'Mines',
};

const COST_ICONS = {
  [GOODS.PLANK]: '📐',
  [GOODS.STONE]: '🪨',
  [GOODS.WOOD]: '🪵',
};

export function createUI3D(stateGetter, sceneApi, actions) {
  const topBar = document.getElementById('v2-top-bar');
  const drawer = document.getElementById('v2-build-drawer');
  const tooltip = document.getElementById('v2-tooltip');
  const menuEl = document.getElementById('v2-game-menu');
  const popup = document.getElementById('v2-popup');
  const toastEl = document.getElementById('v2-toast');
  const resStrip = document.getElementById('v2-resources');
  let openSize = null;
  let toastTimer = null;
  let longPress = null;
  let suppressClickUntil = 0;

  function showToast(msg, kind = 'info') {
    toastEl.textContent = msg;
    toastEl.className = `v2-toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  function showTooltip(anchorEl, html) {
    tooltip.innerHTML = html;
    tooltip.classList.remove('hidden');
    const r = anchorEl.getBoundingClientRect();
    const tw = tooltip.offsetWidth || 220;
    const th = tooltip.offsetHeight || 80;
    const left = Math.max(8, Math.min(window.innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
    let top = r.bottom + 8;
    if (top + th > window.innerHeight - 10) {
      top = Math.max(8, r.top - th - 8);
    }
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function hideTooltip() {
    tooltip.classList.add('hidden');
  }

  function buildTileTooltipHtml(typeId) {
    const state = stateGetter();
    const def = BUILDING_DEFS[typeId];
    if (!def) return '';
    const ul = getBuildingUnlockStatus(state, typeId, FACTION.PLAYER);
    const costParts = Object.entries(def.cost || {})
      .filter(([, n]) => n > 0)
      .map(([g, n]) => `${COST_ICONS[g] || g} ${n}`);
    const reqHtml = !ul.unlocked
      ? `<div class="tt-req-box"><div class="tt-req-hd">🔒 Requires:</div>${(ul.items || []).map((it) => `<div class="tt-req-item ${it.met ? 'met' : 'miss'}">${it.met ? '✓' : '✗'} ${it.label}</div>`).join('')}</div>`
      : '';
    return `<div class="tt-title">${ul.unlocked ? '' : '🔒 '}${def.name}</div><div class="tt-desc">${def.description || ''}</div><div class="tt-cost">Cost: ${costParts.length ? costParts.join(' · ') : 'Free'}</div>${reqHtml}`;
  }

  function syncCategoryLocks() {
    const state = stateGetter();
    const sizeMap = { small: SITE_TYPE.SMALL, medium: SITE_TYPE.MEDIUM, large: SITE_TYPE.LARGE, mine: SITE_TYPE.MINE };
    topBar.querySelectorAll('.v2-cat-btn[data-size]').forEach((btn) => {
      const sz = sizeMap[btn.dataset.size];
      const cst = getCategoryUnlockStatus(state, sz, FACTION.PLAYER);
      btn.classList.toggle('cat-locked', !cst.anyUnlocked);
      const lock = btn.querySelector('.cat-lock');
      if (lock) lock.classList.toggle('hidden', cst.anyUnlocked);
      btn.classList.toggle('active', openSize === sz);
    });
  }

  function renderDrawer() {
    syncCategoryLocks();
    if (!openSize) {
      drawer.classList.remove('open');
      drawer.innerHTML = '';
      hideTooltip();
      return;
    }
    const state = stateGetter();
    const rawList = Object.entries(BUILDING_DEFS).filter(
      ([type, def]) => type !== 'headquarters' && def.size === openSize && def.buildable !== false
    );
    const statuses = new Map(rawList.map(([t]) => [t, getBuildingUnlockStatus(state, t, FACTION.PLAYER)]));
    // Unlocked buildings first, locked buildings after
    const list = [...rawList].sort((a, b) => Number(statuses.get(b[0]).unlocked) - Number(statuses.get(a[0]).unlocked));
    const unlockedCount = list.filter(([t]) => statuses.get(t).unlocked).length;

    const tilesHtml = list.map(([type, def]) => {
      const ul = statuses.get(type);
      const cost = Object.entries(def.cost || {})
        .filter(([, n]) => n > 0)
        .map(([g, n]) => `<span>${COST_ICONS[g] || g}${n}</span>`)
        .join(' ');
      return `
        <button class="v2-bld-tile ${ul.unlocked ? '' : 'locked'}" data-type="${type}">
          ${ul.unlocked ? '' : '<span class="tile-lock" aria-hidden="true">🔒</span>'}
          <span class="tile-name">${def.name}</span>
          <span class="tile-img-wrap"><img src="${ICON_BASE}${type}.png" alt="${def.name}" loading="lazy" /></span>
          <span class="tile-cost">${cost || 'Free'}</span>
        </button>
      `;
    }).join('');

    drawer.innerHTML = `<div class="v2-drawer-head">${SIZE_LABELS[openSize] || ''} buildings <span>(${unlockedCount}/${list.length} unlocked)</span></div><div class="v2-drawer-grid">${tilesHtml}</div>`;
    drawer.classList.add('open');
  }

  // Mobile press-and-hold (300ms) previews tooltip without deploying; quick tap deploys immediately
  const clearLongPress = () => {
    if (longPress?.timer) clearTimeout(longPress.timer);
    longPress = null;
  };
  drawer.addEventListener('contextmenu', (e) => e.preventDefault());
  drawer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    const tile = e.target.closest('[data-type]');
    if (!tile) return;
    clearLongPress();
    const typeId = tile.dataset.type;
    longPress = {
      startX: e.clientX,
      startY: e.clientY,
      longPressed: false,
      timer: setTimeout(() => {
        if (!longPress) return;
        longPress.longPressed = true;
        showTooltip(tile, buildTileTooltipHtml(typeId));
      }, 300),
    };
  });
  drawer.addEventListener('pointermove', (e) => {
    if (!longPress || longPress.longPressed) return;
    if (Math.hypot(e.clientX - longPress.startX, e.clientY - longPress.startY) > 10) clearLongPress();
  });
  const endTouchPress = () => {
    if (!longPress) return;
    const wasHold = longPress.longPressed;
    clearLongPress();
    if (wasHold) {
      hideTooltip();
      suppressClickUntil = performance.now() + 450;
    }
  };
  drawer.addEventListener('pointerup', endTouchPress);
  drawer.addEventListener('pointercancel', endTouchPress);

  drawer.addEventListener('click', (e) => {
    if (performance.now() < suppressClickUntil) return;
    const tile = e.target.closest('[data-type]');
    if (!tile) return;
    const type = tile.dataset.type;
    const ul = getBuildingUnlockStatus(stateGetter(), type, FACTION.PLAYER);
    if (!ul.unlocked) {
      showToast(`${BUILDING_DEFS[type]?.name || type} locked — ${ul.summary || 'unlock prerequisite first'}`, 'warning');
      return;
    }
    sceneApi.setPlaceType(type);
    openSize = null;
    renderDrawer();
    showToast(`Tap a green pad to place ${BUILDING_DEFS[type].name}.`, 'info');
  });

  drawer.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const tile = e.target.closest('[data-type]');
    if (tile) showTooltip(tile, buildTileTooltipHtml(tile.dataset.type));
  });
  drawer.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    if (!e.relatedTarget?.closest?.('[data-type]')) hideTooltip();
  });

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
        showToast('Tap a destination flag or open tile to connect road.', 'info');
      });
      popup.querySelector('#pop-del')?.addEventListener('click', () => sceneApi.demolishSelected());
    } else if (sel.type === 'flag') {
      const flag = state.flags.get(sel.id);
      if (!flag) return renderPopup(null);
      const goods = flag.goods || [];
      const goodsSummary = goods.length
        ? goods.map((g) => g.type).join(', ')
        : 'None';
      popup.innerHTML = `
        <div class="v2-pop-title">Flag #${flag.id}</div>
        <div class="v2-pop-sub">Goods waiting (${goods.length}): ${goodsSummary}</div>
        <div class="v2-pop-actions">
          <button id="pop-road">Draw Road</button>
          <button id="pop-geo">Call Geologist</button>
        </div>
      `;
      popup.classList.add('open');
      popup.querySelector('#pop-road')?.addEventListener('click', () => {
        sceneApi.setRoadMode(true, flag.id);
        showToast('Tap a destination flag or open tile to connect road.', 'info');
      });
      popup.querySelector('#pop-geo')?.addEventListener('click', () => sceneApi.callGeologistAtSelected());
    }
  }

  function updateResources() {
    const state = stateGetter();
    const totals = getFactionTotalGoods(state, FACTION.PLAYER);
    const mil = getFactionMilitarySummary(state, FACTION.PLAYER);
    resStrip.innerHTML = `
      <span>🪵${totals[GOODS.WOOD] || 0}</span>
      <span>📐${totals[GOODS.PLANK] || 0}</span>
      <span>🪨${totals[GOODS.STONE] || 0}</span>
      <span>🌾${totals[GOODS.GRAIN] || 0}</span>
      <span>🐟${totals[GOODS.FISH] || 0}</span>
      <span>⚔️${mil.totalSoldiers || 0}</span>
    `;
    syncCategoryLocks();
  }

  const syncSpeedButtons = (sp) => {
    document.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === sp));
  };

  // Bind top bar controls
  const sizeMap = { small: SITE_TYPE.SMALL, medium: SITE_TYPE.MEDIUM, large: SITE_TYPE.LARGE, mine: SITE_TYPE.MINE };
  topBar.querySelectorAll('[data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      menuEl.classList.add('hidden');
      const sz = sizeMap[btn.dataset.size];
      openSize = openSize === sz ? null : sz;
      renderDrawer();
    });
  });
  topBar.querySelector('#btn-road')?.addEventListener('click', () => {
    menuEl.classList.add('hidden');
    openSize = null;
    renderDrawer();
    const active = !sceneApi.getUIState().roadMode;
    sceneApi.setRoadMode(active, null);
    if (active) showToast('Tap a flag or open tile to start drawing a road.', 'info');
  });
  topBar.querySelector('#btn-game-menu')?.addEventListener('click', () => {
    openSize = null;
    renderDrawer();
    menuEl.classList.toggle('hidden');
  });
  topBar.querySelector('#btn-hq')?.addEventListener('click', () => sceneApi.focusOnHQ());
  topBar.querySelector('#btn-new-map')?.addEventListener('click', () => actions.newMap());
  menuEl.querySelector('#menu-hq')?.addEventListener('click', () => {
    menuEl.classList.add('hidden');
    sceneApi.focusOnHQ();
  });
  menuEl.querySelector('#menu-new-map')?.addEventListener('click', () => {
    menuEl.classList.add('hidden');
    actions.newMap();
  });
  document.querySelectorAll('[data-speed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sp = Number(btn.dataset.speed);
      actions.setSpeed(sp);
      syncSpeedButtons(sp);
    });
  });

  return { showToast, renderPopup, renderDrawer, updateResources };
}
