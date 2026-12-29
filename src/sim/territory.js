// Territory border computation and fog-of-war vision updates.

import { BUILDING_DEFS, FACTION, gridDist } from '../constants.js';
import { isWaterTerrain } from '../mapGen.js';
import { demolishBuilding, removeRoadInternal } from './construction.js';
import { emitSound } from './state.js';

export function recomputeBorders(state) {
  const { map } = state;
  const oldOwner = new Int8Array(map.owner);
  map.owner.fill(-1);

  // Gather active occupied military buildings
  const anchors = [];
  for (const b of state.buildings.values()) {
    const def = BUILDING_DEFS[b.type];
    if (!def.isMilitary || b.state !== 'active') continue;
    if (b.type !== 'headquarters' && b.soldiers.length === 0) continue;
    anchors.push({ x: b.x, y: b.y, faction: b.faction, radius: def.borderRadius });
  }

  for (let y = 1; y < map.height - 1; y++) {
    for (let x = 1; x < map.width - 1; x++) {
      const i = map.idx(x, y);
      if (isWaterTerrain(map.terrain[i])) continue;
      let bestFaction = -1;
      let bestScore = Infinity;
      for (const a of anchors) {
        const d = gridDist(x, y, a.x, a.y);
        if (d <= a.radius) {
          // Normalized distance lets stronger fortresses push slightly harder
          const score = d / a.radius;
          if (score < bestScore) {
            bestScore = score;
            bestFaction = a.faction;
          }
        }
      }
      map.owner[i] = bestFaction;
    }
  }

  // Destroy any buildings or flags that lost their territory!
  for (const b of [...state.buildings.values()]) {
    if (b.type === 'headquarters') continue;
    const i = map.idx(b.x, b.y);
    if (map.owner[i] !== b.faction) {
      // Military buildings only fall through capture, not border shift; non-military buildings burn down!
      if (!BUILDING_DEFS[b.type].isMilitary) {
        demolishBuilding(state, b.id, b.faction, true);
      }
    }
  }
  for (const f of [...state.flags.values()]) {
    if (f.buildingId) continue;
    const i = map.idx(f.x, f.y);
    if (map.owner[i] !== f.faction) {
      for (const rId of [...f.roads]) removeRoadInternal(state, rId, false);
      state.flagAt.delete(i);
      state.flags.delete(f.id);
    }
  }

  // Also check if any road crosses lost territory
  for (const r of [...state.roads.values()]) {
    let valid = true;
    for (const pt of r.path) {
      if (map.owner[map.idx(pt.x, pt.y)] !== r.faction) {
        valid = false;
        break;
      }
    }
    if (!valid) removeRoadInternal(state, r.id, false);
  }

  // Check if player gained new territory and cache total player tile count for HUD
  let playerGained = 0;
  let playerTiles = 0;
  for (let i = 0; i < map.owner.length; i++) {
    if (map.owner[i] === FACTION.PLAYER) {
      playerTiles++;
      if (oldOwner[i] !== FACTION.PLAYER) playerGained++;
    }
  }
  state.playerTerritoryTiles = playerTiles;
  if (playerGained > 0 && state.time > 1) {
    emitSound(state, 'border_expand');
  }

  state.borderVersion = (state.borderVersion || 0) + 1;
  state.bordersDirty = false;
  state.sitesDirty = true;
  state.visionDirty = true;
}

export function recomputeVision(state) {
  const { map } = state;
  // Demote currently visible (2) to previously seen (1)
  for (let i = 0; i < map.explored.length; i++) {
    if (map.explored[i] === 2) map.explored[i] = 1;
  }

  const revealCircle = (cx, cy, radius) => {
    const rCeil = Math.ceil(radius) + 1;
    const minY = Math.max(0, Math.floor(cy) - rCeil);
    const maxY = Math.min(map.height - 1, Math.ceil(cy) + rCeil);
    const minX = Math.max(0, Math.floor(cx) - rCeil);
    const maxX = Math.min(map.width - 1, Math.ceil(cx) + rCeil);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (gridDist(x, y, cx, cy) <= radius) {
          map.explored[map.idx(x, y)] = 2;
        }
      }
    }
  };

  for (const b of state.buildings.values()) {
    if (b.faction !== FACTION.PLAYER) continue;
    const def = BUILDING_DEFS[b.type];
    const r = def.visionRadius || 5;
    revealCircle(b.x, b.y, b.state === 'active' ? r : 4.5);
  }
  for (const s of state.settlers.values()) {
    if (s.faction !== FACTION.PLAYER) continue;
    if (s.role === 'scout') revealCircle(s.x, s.y, 7.5);
    else if (s.role === 'soldier' || s.role === 'geologist') revealCircle(s.x, s.y, 4.5);
  }
  if (state.tutorial?.revealEnemyOutpost && state.tutorialEnemyBarracksId) {
    const eb = state.buildings.get(state.tutorialEnemyBarracksId);
    if (eb) revealCircle(eb.x, eb.y, 7.5);
  }

  state.fogVersion = (state.fogVersion || 0) + 1;
  state.visionDirty = false;
}
