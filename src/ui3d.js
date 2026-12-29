// Flagstead v2 (3D) — 2D-style building preview menu, rich building/flag/road/ground inspectors & mobile layout.
import {
  BUILDING_DEFS,
  CHILD_TIMERS,
  FACTION,
  FOOD_GOODS,
  GOODS,
  GOOD_INFO,
  GOOD_LIST,
  MINERAL_INFO,
  MINE_RICHNESS_INFO,
  OBJECT_TYPE,
  RAW_PROTEIN_GOODS,
  SITE_TYPE,
  SOLDIER_RANKS,
  TERRAIN_NAMES,
  TOOL_LIST,
} from './constants.js';
import { evaluateSite } from './mapGen.js';
import { getBuildingUnlockStatus, getCategoryUnlockStatus } from './unlocks.js';
import {
  advanceTutorialManual,
  getAvailableAttackers,
  getCurrentTutorialStep,
  getFactionMilitarySummary,
  getFactionPopulationSummary,
  getFactionTotalGoods,
  getMineVeinInfo,
  getTutorialStepStatus,
} from './simulation.js';
import { TUTORIAL_STEPS } from './tutorial.js';
import { ASSET_QUERY } from './version.js';

const ICON_BASE = new URL('../assets/icons/buildings/', import.meta.url).href;
const RES_ICON_BASE = new URL('../assets/resources/', import.meta.url).href;
const SIZE_LABELS = {
  [SITE_TYPE.SMALL]: 'Small',
  [SITE_TYPE.MEDIUM]: 'Medium',
  [SITE_TYPE.LARGE]: 'Large',
  [SITE_TYPE.MINE]: 'Mines',
};

function resIconHtml(goodType, size = 15) {
  const lbl = GOOD_INFO[goodType]?.name || goodType;
  return `<img class="res-ico" src="${RES_ICON_BASE}${goodType}.png?${ASSET_QUERY}" alt="${lbl}" width="${size}" height="${size}" />`;
}

function goodLabel(g) {
  return GOOD_INFO[g]?.name || g;
}

export function createUI3D(stateGetter, sceneApi, actions) {
  const topBar = document.getElementById('v2-top-bar');
  const drawer = document.getElementById('v2-build-drawer');
  const tooltip = document.getElementById('v2-tooltip');
  const menuEl = document.getElementById('v2-game-menu');
  const popup = document.getElementById('v2-popup');
  const toastEl = document.getElementById('v2-toast');
  const resStrip = document.getElementById('v2-resources');
  const roadLockBar = document.getElementById('v2-road-lock-bar');
  const roadLockText = document.getElementById('v2-road-lock-text');
  const cancelRoadLockBtn = document.getElementById('btn-cancel-road-lock');
  const testModeBtn = document.getElementById('menu-test-mode');
  const tutCard = document.getElementById('v2-tutorial-card');
  const tutStepPill = document.getElementById('tut-step-pill');
  const tutProgressFill = document.getElementById('tut-progress-fill');
  const tutTitle = document.getElementById('tut-title');
  const tutBody = document.getElementById('tut-body');
  const tutStatus = document.getElementById('tut-status');
  const tutNextBtn = document.getElementById('btn-tut-next');
  const tutFocusBtn = document.getElementById('btn-tut-focus');
  const tutExitBtn = document.getElementById('btn-tut-exit');
  const tutCollapseBtn = document.getElementById('btn-tut-collapse');
  const tutVictoryEl = document.getElementById('v2-tutorial-victory');
  const tutPlayRandomBtn = document.getElementById('btn-tut-play-random');
  const tutKeepPlayingBtn = document.getElementById('btn-tut-keep-playing');
  let openSize = null;
  let toastTimer = null;
  let longPress = null;
  let suppressClickUntil = 0;
  let lastPopupSel = null;
  let lastPopupHtml = '';
  let lastTutStepIdx = -1;

  function setRoadLockUI(locked, buildingName = '') {
    if (roadLockBar) {
      roadLockBar.classList.toggle('hidden', !locked);
      if (roadLockText && locked) {
        roadLockText.textContent = buildingName
          ? `Connect road from ${buildingName} — tap a glowing point`
          : 'Connect road — tap a glowing point';
      }
    }
    if (locked) {
      openSize = null;
      renderDrawer();
    }
    topBar.querySelectorAll('.v2-cat-btn[data-size]').forEach((btn) => {
      btn.classList.toggle('road-locked', !!locked);
    });
  }

  function syncTestModeUI(enabled) {
    if (!testModeBtn) return;
    testModeBtn.classList.toggle('on', !!enabled);
    testModeBtn.textContent = enabled ? '🧪 Test Mode: ON' : '🧪 Test Mode: OFF';
  }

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
      .map(([g, n]) => `<span class="cost-chip">${resIconHtml(g, 14)}${n}</span>`);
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
    const list = [...rawList].sort((a, b) => Number(statuses.get(b[0]).unlocked) - Number(statuses.get(a[0]).unlocked));
    const unlockedCount = list.filter(([t]) => statuses.get(t).unlocked).length;

    const tilesHtml = list.map(([type, def]) => {
      const ul = statuses.get(type);
      const cost = Object.entries(def.cost || {})
        .filter(([, n]) => n > 0)
        .map(([g, n]) => `<span class="cost-chip">${resIconHtml(g, 13)}${n}</span>`)
        .join(' ');
      return `
        <button class="v2-bld-tile ${ul.unlocked ? '' : 'locked'}" data-type="${type}">
          ${ul.unlocked ? '' : '<span class="tile-lock" aria-hidden="true">🔒</span>'}
          <span class="tile-name">${def.name}</span>
          <span class="tile-img-wrap"><img src="${ICON_BASE}${type}.png?${ASSET_QUERY}" alt="${def.name}" loading="lazy" /></span>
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

  function buildBuildingHtml(state, bld) {
    const def = BUILDING_DEFS[bld.type] || { name: bld.type, cost: {} };
    const isOwn = bld.faction === FACTION.PLAYER;
    const head = `
      <div class="pop-head">
        <div class="pop-head-l">
          <img class="pop-thumb" src="${ICON_BASE}${bld.type}.png?${ASSET_QUERY}" alt="${def.name}" />
          <div>
            <div class="v2-pop-title">${isOwn ? '' : '⚔ '}${def.name}</div>
            <div class="v2-pop-sub">${isOwn ? (def.description ? def.description.slice(0, 62) : '') : 'Rival Empire Building'}</div>
          </div>
        </div>
        <button class="pop-close" data-act="close" aria-label="Close">×</button>
      </div>
    `;

    if (!isOwn) {
      if (def.isMilitary && bld.state === 'active') {
        const avail = getAvailableAttackers(state, bld.id, FACTION.PLAYER);
        const maxAtk = avail.total || 0;
        const sendDef = Math.min(maxAtk, Math.max(1, (bld.soldiers?.length || 0) + 2));
        return `${head}
          <div class="pop-box">
            <div class="pop-row"><span>Enemy Garrison</span><strong>${bld.soldiers.length}/${def.maxSoldiers}</strong></div>
            <div class="pop-row"><span>Nearby Attackers</span><strong>${maxAtk}</strong></div>
            ${maxAtk > 0 ? `
              <div class="pop-atk-row">
                <span>Send:</span>
                <input type="range" id="atk-slider" min="1" max="${maxAtk}" value="${sendDef}" />
                <strong id="atk-val">${sendDef}</strong>
              </div>
              <div class="v2-pop-actions"><button data-act="attack" class="danger wide">⚔ Launch Attack!</button></div>
            ` : `<div class="v2-pop-sub">Build a military outpost closer to send soldiers.</div>`}
          </div>`;
      }
      return `${head}<div class="pop-box"><div class="v2-pop-sub">Capture nearby rival military forts to claim this land.</div></div>`;
    }

    let statusHtml = '';
    let body = '';

    if (bld.state === 'constructing') {
      const pct = Math.round((bld.buildProgress || 0) * 100);
      const needP = def.cost?.plank || 0;
      const needS = def.cost?.stone || 0;
      const haveP = bld.buildCostDelivered?.plank || 0;
      const haveS = bld.buildCostDelivered?.stone || 0;
      statusHtml = `<span class="pop-pill warn">🔨 Under Construction (${pct}%)</span>`;
      body += `<div class="pop-box">
        <div class="pop-bar"><div class="pop-bar-fill" style="width:${pct}%"></div></div>
        ${needP ? `<div class="pop-row"><span>${resIconHtml(GOODS.PLANK, 15)} Planks delivered</span><strong>${haveP} / ${needP}</strong></div>` : ''}
        ${needS ? `<div class="pop-row"><span>${resIconHtml(GOODS.STONE, 15)} Stone delivered</span><strong>${haveS} / ${needS}</strong></div>` : ''}
        <div class="v2-pop-sub">${bld.builderId ? 'Carpenter assigned & building.' : 'Connect flag to HQ road network!'}</div>
      </div>`;
    } else {
      if (bld.depleted) statusHtml = `<span class="pop-pill bad">⚠ ${bld.type === 'fishery' ? 'Waters Fished Out' : 'Vein Depleted'}</span>`;
      else if (bld.paused) statusHtml = `<span class="pop-pill warn">⏸ Paused</span>`;
      else if (bld.missingTool) statusHtml = `<span class="pop-pill warn">🛠 Needs ${goodLabel(bld.missingTool)}</span>`;
      else if (def.worker && !bld.workerPresent) statusHtml = `<span class="pop-pill warn">🚶 Waiting for Worker</span>`;
      else statusHtml = `<span class="pop-pill ok">✓ Active & Operating</span>`;

      if (bld.storeStock) {
        if (bld.type === 'headquarters') {
          const pop = getFactionPopulationSummary(state, FACTION.PLAYER);
          body += `<div class="pop-box">
            <div class="pop-sec-hd">👥 Population</div>
            <div class="pop-row"><span>Adults in HQ (♂ / ♀)</span><strong>${pop.reserveMale} / ${pop.reserveFemale}</strong></div>
            <div class="pop-row"><span>Children / Students</span><strong>${pop.children} / ${pop.students}</strong></div>
          </div>`;
        }
        const inv = GOOD_LIST.map((g) => {
          const cnt = bld.storeStock[g] || 0;
          return `<div class="pop-inv-cell ${cnt === 0 ? 'empty' : ''}"><span>${resIconHtml(g, 13)} ${goodLabel(g)}</span><strong>${cnt}</strong></div>`;
        }).join('');
        body += `<div class="pop-box"><div class="pop-sec-hd">📦 Stored Inventory</div><div class="pop-inv-grid">${inv}</div></div>`;
      }

      if (def.inputs) {
        const rows = Object.keys(def.inputs).map((g) =>
          `<div class="pop-row"><span>${resIconHtml(g, 15)} ${goodLabel(g)}</span><strong>${bld.inputStock?.[g] || 0} / 4</strong></div>`
        ).join('');
        body += `<div class="pop-box"><div class="pop-sec-hd">Input Stock</div>${rows}</div>`;
      }

      if (bld.type === 'metalworks') {
        const q = bld.toolQueue || [];
        const btns = TOOL_LIST.map((t) => `<button class="mini-chip" data-tool="${t}">+ ${goodLabel(t).replace('Tool ', '')}</button>`).join('');
        body += `<div class="pop-box">
          <div class="pop-sec-hd">🛠 Tool Queue (${q.length}) ${q.length ? '<button class="mini-link" data-act="clear_tools">Clear</button>' : ''}</div>
          <div class="v2-pop-sub">${q.length ? q.map(goodLabel).join(', ') : 'Idle — tap tools to queue.'}</div>
          <div class="chip-wrap">${btns}</div>
        </div>`;
      }

      if (def.action === 'mine') {
        const vein = getMineVeinInfo(state.map, bld.x, bld.y, def.mineralType);
        const rInfo = MINE_RICHNESS_INFO[vein.level] || MINE_RICHNESS_INFO[0];
        body += `<div class="pop-box">
          <div class="pop-row"><span>⛏ Vein Richness</span><strong style="color:${rInfo.color}">${rInfo.stars || '×'} ${rInfo.name}</strong></div>
          <div class="pop-row"><span>Ore Remaining</span><strong>${vein.remaining}</strong></div>
        </div>`;
      }

      if (def.isHousing && bld.residents) {
        const famPct = Math.min(100, Math.round(((bld.familyTimer || 0) / CHILD_TIMERS.BIRTH_TIME) * 100));
        body += `<div class="pop-box">
          <div class="pop-sec-hd">🏡 Family Home</div>
          <div class="pop-row"><span>Husband / Wife</span><strong>${bld.residents.malePresent ? 'Home' : '—'} / ${bld.residents.femalePresent ? 'Home' : '—'}</strong></div>
          <div class="pop-bar"><div class="pop-bar-fill" style="width:${famPct}%"></div></div>
          <div class="v2-pop-sub">Children: ${(bld.childrenIds || []).length}</div>
        </div>`;
      }

      if (def.isSchool && Array.isArray(bld.students)) {
        body += `<div class="pop-box">
          <div class="pop-sec-hd">🏫 Classroom (${bld.students.length}/${def.maxStudents || 4})</div>
          <div class="v2-pop-sub">${bld.students.length ? bld.students.map((st) => `${st.arrived ? 'Studying' : 'Walking'} ${Math.min(100, Math.round(((st.studyTimer || 0) / CHILD_TIMERS.SCHOOL_TIME) * 100))}%`).join(' · ') : 'Waiting for children from Peasant Houses.'}</div>
        </div>`;
      }

      if (def.needsFood) {
        const rows = FOOD_GOODS.map((fg) => `<div class="pop-row"><span>${resIconHtml(fg, 15)} ${goodLabel(fg)}</span><strong>${bld.inputStock?.[fg] || 0}</strong></div>`).join('');
        body += `<div class="pop-box"><div class="pop-sec-hd">Food Supply</div>${rows}</div>`;
      }

      if (def.needsRawProtein) {
        const rows = RAW_PROTEIN_GOODS.map((rg) => `<div class="pop-row"><span>${resIconHtml(rg, 15)} ${goodLabel(rg)}</span><strong>${bld.inputStock?.[rg] || 0}</strong></div>`).join('');
        body += `<div class="pop-box"><div class="pop-sec-hd">Raw Meat / Fish</div>${rows}</div>`;
      }

      if (def.isMilitary) {
        const target = bld.type === 'headquarters' ? def.maxSoldiers : Math.max(1, Math.min(def.maxSoldiers, bld.targetSoldiers ?? 1));
        const chips = (bld.soldiers || []).map((s) => `<span class="soldier-pill">${SOLDIER_RANKS[s.rank]?.badge || '⚔'} ${SOLDIER_RANKS[s.rank]?.name || 'Soldier'}</span>`).join('') || '<span class="v2-pop-sub">Waiting for soldiers...</span>';
        body += `<div class="pop-box">
          <div class="pop-row"><span>⚔ Garrison</span><strong>${bld.soldiers.length} / ${bld.type === 'headquarters' ? 'HQ' : `${target} (max ${def.maxSoldiers})`}</strong></div>
          <div class="chip-wrap">${chips}</div>
          ${bld.type !== 'headquarters' ? `
            <div class="pop-row" style="margin-top:5px;">
              <span>Desired: ${target}</span>
              <div class="pop-step">
                <button data-garrison="${target - 1}" ${target <= 1 ? 'disabled' : ''}>−</button>
                <button data-garrison="${target + 1}" ${target >= def.maxSoldiers ? 'disabled' : ''}>+</button>
              </div>
            </div>
            <div class="pop-row" style="margin-top:4px;">
              <span>🪙 Gold Coins</span>
              <button class="mini-chip ${bld.goldAllowed ? 'on' : ''}" data-act="toggle_gold">${bld.goldAllowed ? 'Allowed' : 'Blocked'}</button>
            </div>
          ` : ''}
        </div>`;
      }
    }

    const actionsHtml = `<div class="v2-pop-actions">
      ${bld.type !== 'headquarters' ? `<button data-act="pause">${bld.paused ? 'Resume' : 'Pause'}</button>` : ''}
      <button data-act="road" class="primary">Draw Road</button>
      ${bld.type !== 'headquarters' ? `<button data-act="demolish" class="danger">Demolish</button>` : ''}
    </div>`;

    return `${head}<div class="pop-status">${statusHtml}</div>${body}${actionsHtml}`;
  }

  function buildFlagHtml(state, flag) {
    const isOwn = flag.faction === FACTION.PLAYER;
    const summary = {};
    for (const g of flag.goods || []) summary[g.type] = (summary[g.type] || 0) + 1;
    const goodsHtml = !flag.goods?.length
      ? '<div class="v2-pop-sub">No goods waiting.</div>'
      : Object.entries(summary).map(([gt, cnt]) => `<div class="pop-row"><span>${resIconHtml(gt, 15)} ${goodLabel(gt)}</span><strong>${cnt}</strong></div>`).join('');

    let roadsHtml = '';
    if (isOwn && flag.roads.size > 0) {
      const rRows = [...flag.roads].map((rId) => {
        const road = state.roads.get(rId);
        if (!road) return '';
        return `<div class="pop-row"><span>${road.isUpgraded ? 'Stone Road' : 'Dirt Path'} (${road.path.length - 1})</span><button class="mini-chip danger" data-cut-road="${rId}">Cut</button></div>`;
      }).join('');
      roadsHtml = `<div class="pop-box"><div class="pop-sec-hd">🛤 Connected Roads (${flag.roads.size})</div>${rRows}</div>`;
    }

    return `
      <div class="pop-head">
        <div>
          <div class="v2-pop-title">🚩 ${isOwn ? 'Flag' : 'Rival Flag'} #${flag.id}</div>
          <div class="v2-pop-sub">(${flag.x}, ${flag.y}) · ${(flag.goods || []).length}/8 waiting</div>
        </div>
        <button class="pop-close" data-act="close" aria-label="Close">×</button>
      </div>
      ${isOwn ? `<div class="v2-pop-actions">
        <button data-act="road" class="primary">Draw Road</button>
        <button data-act="geo">Geologist</button>
        <button data-act="scout">Scout</button>
        ${!flag.buildingId ? `<button data-act="remove_flag" class="danger">Remove</button>` : ''}
      </div>` : `<div class="pop-box"><div class="v2-pop-sub">Rival empire flag.</div></div>`}
      <div class="pop-box"><div class="pop-sec-hd">Waiting Goods</div>${goodsHtml}</div>
      ${roadsHtml}
    `;
  }

  function buildTileHtml(state, x, y) {
    const { map } = state;
    const idx = map.idx(x, y);
    const site = evaluateSite(state, x, y, FACTION.PLAYER);
    const tName = TERRAIN_NAMES[map.terrain[idx]] || 'Land';
    const own = map.owner[idx];
    const signMin = map.signMineral[idx];

    let sub = `${tName} (${x}, ${y})`;
    if (signMin && signMin !== 99 && MINERAL_INFO[signMin]) {
      const tier = MINE_RICHNESS_INFO[map.signSize[idx] || 1];
      sub += ` · ${MINERAL_INFO[signMin].name}${tier?.stars ? ` ${tier.stars}` : ''}`;
    } else if (map.fishAmount && map.fishAmount[idx] > 0) {
      sub += ` · 🐟 Fish: ${map.fishAmount[idx]}`;
    }

    let roadOnTile = null;
    if ((state.roadVertexCount.get(idx) || 0) > 0) {
      for (const r of state.roads.values()) {
        if (r.faction === FACTION.PLAYER && r.path.some((p, k) => k > 0 && k < r.path.length - 1 && p.x === x && p.y === y)) {
          roadOnTile = r;
          break;
        }
      }
    }

    let body = '';
    if (own !== FACTION.PLAYER) {
      body = `<div class="pop-box"><div class="v2-pop-sub">${own === FACTION.AI ? 'Rival territory — capture nearby forts to expand.' : map.fishAmount?.[idx] > 0 ? 'Coastal fishing waters — build a Fishery on shore.' : 'Unclaimed land — expand with Barracks or Guardhouse.'}</div></div>`;
    } else if (roadOnTile) {
      const canFlag = site === SITE_TYPE.FLAG;
      body = `<div class="pop-box"><div class="v2-pop-sub">${canFlag ? 'Place a flag here to split this road into two shorter carrier segments.' : 'Too close to another flag (must be at least 2 tiles away).'}</div></div>
        <div class="v2-pop-actions">
          <button data-act="place_flag_road" class="primary" ${canFlag ? '' : 'disabled'}>🚩 Place Flag (Split Road)</button>
          <button data-cut-road="${roadOnTile.id}" class="danger">✂ Cut Road</button>
        </div>`;
    } else if (map.objectType[idx] === OBJECT_TYPE.WHEAT) {
      body = `<div class="pop-box"><div class="v2-pop-sub">🌾 Farm crop field — cannot place flags or buildings here.</div></div>`;
    } else if (site === SITE_TYPE.NONE) {
      body = `<div class="pop-box"><div class="v2-pop-sub">Cannot place a flag here (blocked by tree, rock, slope, or adjacent flag).</div></div>`;
    } else {
      body = `<div class="v2-pop-actions"><button data-act="place_flag" class="primary wide">🚩 Place Flag</button></div>`;
    }

    return `
      <div class="pop-head">
        <div>
          <div class="v2-pop-title">${roadOnTile ? '🛤 Road Segment' : 'Terrain Tile'}</div>
          <div class="v2-pop-sub">${sub}</div>
        </div>
        <button class="pop-close" data-act="close" aria-label="Close">×</button>
      </div>
      ${body}
    `;
  }

  function renderPopup(sel) {
    lastPopupSel = sel;
    if (!sel) {
      popup.classList.remove('open');
      popup.innerHTML = '';
      lastPopupHtml = '';
      return;
    }
    const state = stateGetter();
    let html = '';
    if (sel.type === 'building') {
      const bld = state.buildings.get(sel.id);
      if (!bld) return renderPopup(null);
      html = buildBuildingHtml(state, bld);
    } else if (sel.type === 'flag') {
      const flag = state.flags.get(sel.id);
      if (!flag) return renderPopup(null);
      html = buildFlagHtml(state, flag);
    } else if (sel.type === 'tile') {
      html = buildTileHtml(state, sel.x, sel.y);
    }
    if (html !== lastPopupHtml) {
      popup.innerHTML = html;
      lastPopupHtml = html;
    }
    popup.classList.add('open');
  }

  function refreshPopup() {
    if (lastPopupSel && popup.classList.contains('open')) {
      renderPopup(lastPopupSel);
    }
  }

  // Single delegated click/input handler so live popup updates never drop event bindings!
  popup.addEventListener('input', (e) => {
    if (e.target.id === 'atk-slider') {
      const val = popup.querySelector('#atk-val');
      if (val) val.textContent = e.target.value;
    }
  });
  popup.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    const sel = lastPopupSel;
    if (act === 'close') { sceneApi.clearSelection(); return; }
    if (act === 'pause') { sceneApi.pauseSelected(); return; }
    if (act === 'demolish') { sceneApi.demolishSelected(); return; }
    if (act === 'toggle_gold') { sceneApi.toggleGoldSelected(); return; }
    if (act === 'clear_tools') { sceneApi.clearToolQueueSelected(); return; }
    if (act === 'geo') { sceneApi.callGeologistAtSelected(); return; }
    if (act === 'scout') { sceneApi.callScoutAtSelected(); return; }
    if (act === 'remove_flag') { sceneApi.removeFlagSelected(); return; }
    if (act === 'attack') {
      const cnt = Number(popup.querySelector('#atk-slider')?.value || 1);
      sceneApi.launchAttackSelected(cnt);
      return;
    }
    if (act === 'road') {
      if (sel?.type === 'building') {
        const bld = stateGetter().buildings.get(sel.id);
        if (bld) { sceneApi.setRoadMode(true, bld.flagId); showToast('Tap a destination flag or open tile to connect road.', 'info'); }
      } else if (sel?.type === 'flag') {
        sceneApi.setRoadMode(true, sel.id);
        showToast('Tap a destination flag or open tile to connect road.', 'info');
      }
      return;
    }
    if (act === 'place_flag' && sel?.type === 'tile') {
      sceneApi.placeFlagAt(sel.x, sel.y, false);
      return;
    }
    if (act === 'place_flag_road' && sel?.type === 'tile') {
      sceneApi.placeFlagAt(sel.x, sel.y, true);
      return;
    }
    if (btn.dataset.cutRoad) {
      sceneApi.removeRoadById(Number(btn.dataset.cutRoad));
      return;
    }
    if (btn.dataset.garrison) {
      sceneApi.setTargetSoldiersSelected(Number(btn.dataset.garrison));
      return;
    }
    if (btn.dataset.tool) {
      sceneApi.enqueueToolSelected(btn.dataset.tool);
    }
  });

  function updateResources() {
    const state = stateGetter();
    const totals = getFactionTotalGoods(state, FACTION.PLAYER);
    const mil = getFactionMilitarySummary(state, FACTION.PLAYER);
    resStrip.innerHTML = `
      <span class="res-pair">${resIconHtml(GOODS.WOOD, 15)}${totals[GOODS.WOOD] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.PLANK, 15)}${totals[GOODS.PLANK] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.STONE, 15)}${totals[GOODS.STONE] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.GRAIN, 15)}${totals[GOODS.GRAIN] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.BREAD, 15)}${totals[GOODS.BREAD] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.MEAL, 15)}${totals[GOODS.MEAL] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.COAL, 15)}${totals[GOODS.COAL] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.IRON, 15)}${totals[GOODS.IRON] || 0}</span>
      <span class="res-pair">${resIconHtml(GOODS.GOLD, 15)}${totals[GOODS.GOLD] || 0}</span>
      <span class="res-pair">⚔️${mil.totalSoldiers || 0}</span>
    `;
    syncCategoryLocks();
  }

  const syncSpeedButtons = (sp) => {
    document.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === sp));
  };

  const sizeMap = { small: SITE_TYPE.SMALL, medium: SITE_TYPE.MEDIUM, large: SITE_TYPE.LARGE, mine: SITE_TYPE.MINE };
  topBar.querySelectorAll('[data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      menuEl.classList.add('hidden');
      if (sceneApi.getUIState().roadLockedAfterBuild) {
        showToast('Connect the road first, or click ✕ / press Esc to skip.', 'warning');
        return;
      }
      const sz = sizeMap[btn.dataset.size];
      openSize = openSize === sz ? null : sz;
      renderDrawer();
    });
  });
  cancelRoadLockBtn?.addEventListener('click', () => {
    sceneApi.setRoadMode(false);
    showToast('Skipped road placement.', 'info');
  });
  testModeBtn?.addEventListener('click', () => {
    const next = actions.toggleTestMode?.();
    syncTestModeUI(next);
    renderDrawer();
    updateResources();
    showToast(
      next
        ? 'Test Mode ON — all buildings unlocked & fog disabled.'
        : 'Test Mode OFF — fog & unlocks restored.',
      next ? 'success' : 'info'
    );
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
  menuEl.querySelector('#menu-tutorial')?.addEventListener('click', () => {
    menuEl.classList.add('hidden');
    actions.startTutorial?.();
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

  function updateTutorialUI() {
    const state = stateGetter();
    const tut = state?.tutorial;
    topBar.querySelectorAll('.v2-cat-btn[data-size]').forEach((b) => b.classList.remove('tut-pulse'));

    if (!tut) {
      tutCard?.classList.add('hidden');
      tutVictoryEl?.classList.add('hidden');
      lastTutStepIdx = -1;
      return;
    }

    if (tut.completed && !tut.victoryDismissed) {
      tutCard?.classList.add('hidden');
      tutVictoryEl?.classList.remove('hidden');
      if (lastTutStepIdx !== tut.stepIndex) {
        lastTutStepIdx = tut.stepIndex;
        syncCategoryLocks();
        renderDrawer();
      }
      return;
    }

    tutVictoryEl?.classList.add('hidden');
    if (!tut.active) {
      tutCard?.classList.add('hidden');
      return;
    }

    const step = getCurrentTutorialStep(state);
    if (!step) {
      tutCard?.classList.add('hidden');
      return;
    }

    if (lastTutStepIdx !== tut.stepIndex) {
      lastTutStepIdx = tut.stepIndex;
      syncCategoryLocks();
      if (openSize) renderDrawer();
    }

    if (tut.pendingAutoFocus) {
      const af = tut.pendingAutoFocus;
      tut.pendingAutoFocus = null;
      sceneApi.refreshFog?.();
      sceneApi.focusOnTile?.(af.x, af.y, af.zoom ?? 1.0);
    }

    tutCard?.classList.remove('hidden');
    const total = TUTORIAL_STEPS.length;
    if (tutStepPill) tutStepPill.textContent = `Step ${tut.stepIndex + 1} / ${total}`;
    if (tutProgressFill) tutProgressFill.style.width = `${Math.round((tut.stepIndex / total) * 100)}%`;
    if (tutTitle) tutTitle.textContent = step.title;
    if (tutBody) tutBody.textContent = step.body;
    if (tutStatus) tutStatus.textContent = getTutorialStepStatus(state);

    if (tutNextBtn) {
      tutNextBtn.classList.toggle('hidden', !step.manualNext);
      if (step.nextLabel) tutNextBtn.textContent = step.nextLabel;
    }
    if (tutFocusBtn) {
      const hasFocus = typeof step.focusTarget === 'function';
      tutFocusBtn.classList.toggle('hidden', !hasFocus);
      if (hasFocus) tutFocusBtn.textContent = `📍 ${step.focusLabel || 'Show on Map'}`;
    }

    if (step.categoryHint && !sceneApi.getUIState().roadLockedAfterBuild && openSize !== sizeMap[step.categoryHint]) {
      const targetType = step.allowedBuildings?.[0];
      const alreadyPlaced = targetType
        ? [...state.buildings.values()].some((b) => b.faction === FACTION.PLAYER && b.type === targetType)
        : false;
      if (!alreadyPlaced) {
        topBar.querySelector(`.v2-cat-btn[data-size="${step.categoryHint}"]`)?.classList.add('tut-pulse');
      }
    }
  }

  tutNextBtn?.addEventListener('click', () => {
    const state = stateGetter();
    if (advanceTutorialManual(state)) {
      syncCategoryLocks();
      if (openSize) renderDrawer();
      updateTutorialUI();
    }
  });
  tutFocusBtn?.addEventListener('click', () => {
    const state = stateGetter();
    const step = getCurrentTutorialStep(state);
    const pt = step?.focusTarget?.(state);
    if (pt) sceneApi.focusOnTile?.(pt.x, pt.y, 1.0);
  });
  tutCollapseBtn?.addEventListener('click', () => {
    const collapsed = tutCard?.classList.toggle('collapsed');
    if (tutCollapseBtn) tutCollapseBtn.textContent = collapsed ? '+' : '−';
  });
  tutExitBtn?.addEventListener('click', () => {
    actions.newMap();
  });
  tutPlayRandomBtn?.addEventListener('click', () => {
    tutVictoryEl?.classList.add('hidden');
    actions.newMap();
  });
  tutKeepPlayingBtn?.addEventListener('click', () => {
    const state = stateGetter();
    if (state?.tutorial) {
      state.tutorial.victoryDismissed = true;
      state.tutorial.active = false;
      state.winner = null;
    }
    tutVictoryEl?.classList.add('hidden');
    syncCategoryLocks();
    renderDrawer();
    updateTutorialUI();
    showToast('Sandbox unlocked — keep building!', 'success');
  });

  return {
    showToast,
    renderPopup,
    refreshPopup,
    renderDrawer,
    updateResources,
    updateTutorialUI,
    syncSpeedButtons,
    setRoadLockUI,
    syncTestModeUI,
  };
}
