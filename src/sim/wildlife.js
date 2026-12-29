// Nature tree regrowth and living wildlife spawning/movement.

import { OBJECT_TYPE, TERRAIN, TILE_H, TILE_W, getNeighbors, gridDist } from '../constants.js';
import { isTree, isWaterTerrain } from '../mapGen.js';
import { allocId } from './state.js';

function smoothRowShift(fy) {
  const y0 = Math.floor(fy);
  const ty = fy - y0;
  return (y0 & 1) * 0.5 * (1 - ty) + ((y0 + 1) & 1) * 0.5 * ty;
}

export function updateNatureGrowth(state) {
  const { map } = state;
  for (let i = 0; i < map.objectType.length; i++) {
    const obj = map.objectType[i];
    if (isTree(obj) && map.objectStage[i] < 3) {
      if (Math.random() < 0.35) {
        map.objectStage[i]++;
      }
    } else if (obj === OBJECT_TYPE.WHEAT && map.objectStage[i] >= 1 && map.objectStage[i] < 3) {
      if (Math.random() < 0.24) {
        map.objectStage[i]++;
      }
    }
  }
}


export function spawnInitialWildlife(state) {
  const { map } = state;
  const animals = [];

  const isMountainRim = (gx, gy) => {
    if (!map.inBounds(gx, gy)) return true;
    if (map.terrain[map.idx(gx, gy)] === TERRAIN.MOUNTAIN) return true;
    return getNeighbors(gx, gy, map.width, map.height).some((nb) => map.terrain[map.idx(nb.x, nb.y)] === TERRAIN.MOUNTAIN);
  };

  const isLushLand = (x, y) => {
    if (!map.inBounds(x, y) || isMountainRim(x, y)) return false;
    const t = map.terrain[map.idx(x, y)];
    return t === TERRAIN.GRASS || t === TERRAIN.MEADOW || t === TERRAIN.HIGHLAND || t === TERRAIN.DRYLAND;
  };
  const isCoastalWater = (x, y) => map.inBounds(x, y) && map.terrain[map.idx(x, y)] === TERRAIN.WATER;

  const pushAnimal = (kind, x, y, extra = {}) => {
    const isFlyer = kind === 'bird' || kind === 'seagull' || kind === 'eagle';
    animals.push({
      id: allocId(state),
      kind,
      x,
      y,
      homeX: x,
      homeY: y,
      tx: x,
      ty: y,
      vx: 0,
      vy: 0,
      facing: Math.random() < 0.5 ? 1 : -1,
      state: isFlyer ? 'flying' : 'idle',
      timer: Math.random() * 3,
      phase: Math.random() * Math.PI * 2,
      walkDist: 0,
      hopPhase: 0,
      altitude: kind === 'eagle' ? 88 + Math.random() * 28 : kind === 'seagull' ? 68 + Math.random() * 22 : kind === 'bird' ? 56 + Math.random() * 24 : 0,
      isStag: kind === 'deer' && Math.random() < 0.45,
      colorVariant: Math.floor(Math.random() * 3),
      ...extra,
    });
  };

  // Spawn wildlife well outside the starting HQ courtyard so wild animals stay away from civilization!
  const ps = map.playerStart;
  const starterOrder = ['deer', 'rabbit', 'fox', 'sheep', 'butterfly', 'deer', 'boar', 'rabbit', 'sheep', 'butterfly', 'fox', 'deer'];
  for (let tries = 0; tries < 220 && animals.length < 14; tries++) {
    const x = ps.x + Math.round((Math.random() - 0.5) * 40);
    const y = ps.y + Math.round((Math.random() - 0.5) * 40);
    if (gridDist(x, y, ps.x, ps.y) < 9.0) continue;
    if (map.aiStart && gridDist(x, y, map.aiStart.x, map.aiStart.y) < 9.0) continue;
    if (!map.inBounds(x, y)) continue;
    const t = map.terrain[map.idx(x, y)];
    if (isLushLand(x, y)) {
      pushAnimal(starterOrder[animals.length % starterOrder.length], x, y);
    } else if (t === TERRAIN.SWAMP) {
      pushAnimal('frog', x, y);
    } else if (isCoastalWater(x, y)) {
      pushAnimal(Math.random() < 0.65 ? 'duck' : 'swan', x, y);
    }
  }

  // Populate biome-appropriate wildlife across the entire large island (away from HQ settlements)
  const targetTotal = Math.min(175, Math.round((map.width * map.height) / 68));
  for (let tries = 0; tries < targetTotal * 4 && animals.length < targetTotal; tries++) {
    const x = 4 + Math.floor(Math.random() * (map.width - 8));
    const y = 4 + Math.floor(Math.random() * (map.height - 8));
    if (gridDist(x, y, ps.x, ps.y) < 8.5) continue;
    if (map.aiStart && gridDist(x, y, map.aiStart.x, map.aiStart.y) < 8.5) continue;
    const t = map.terrain[map.idx(x, y)];
    if (t === TERRAIN.GRASS || t === TERRAIN.MEADOW) {
      if (isMountainRim(x, y)) continue;
      const r = Math.random();
      const kind =
        r < 0.25 ? 'deer' : r < 0.48 ? 'rabbit' : r < 0.64 ? 'fox' : r < 0.78 ? 'sheep' : r < 0.88 ? 'boar' : 'butterfly';
      pushAnimal(kind, x, y);
    } else if (t === TERRAIN.HIGHLAND) {
      if (isMountainRim(x, y)) continue;
      const r = Math.random();
      pushAnimal(r < 0.35 ? 'sheep' : r < 0.65 ? 'boar' : r < 0.85 ? 'deer' : 'fox', x, y);
    } else if (t === TERRAIN.DRYLAND || t === TERRAIN.DESERT) {
      if (isMountainRim(x, y)) continue;
      if (Math.random() < 0.45) {
        pushAnimal(Math.random() < 0.55 ? 'fox' : 'rabbit', x, y);
      }
    } else if (t === TERRAIN.SWAMP) {
      pushAnimal(Math.random() < 0.72 ? 'frog' : 'boar', x, y);
    } else if (t === TERRAIN.SNOW) {
      if (Math.random() < 0.4) {
        pushAnimal(Math.random() < 0.5 ? 'fox' : 'deer', x, y);
      }
    } else if (t === TERRAIN.WATER && Math.random() < 0.22) {
      pushAnimal(Math.random() < 0.68 ? 'duck' : 'swan', x, y);
    }
  }

  // Spawn soaring flocks of woodland birds, coastal seagulls & mountain eagles!
  const flockCount = Math.max(7, Math.round(map.width / 12));
  for (let f = 0; f < flockCount; f++) {
    const fx = 8 + Math.random() * (map.width - 16);
    const fy = 8 + Math.random() * (map.height - 16);
    const angle = Math.random() * Math.PI * 2;
    const t = map.terrain[map.idx(Math.round(fx), Math.round(fy))];
    const kind = isWaterTerrain(t) || t === TERRAIN.SAND ? 'seagull' : t === TERRAIN.MOUNTAIN || t === TERRAIN.HIGHLAND || t === TERRAIN.SNOW ? 'eagle' : 'bird';
    const count = kind === 'eagle' ? 1 : 2 + Math.floor(Math.random() * 2);
    const spd = kind === 'eagle' ? 2.4 : kind === 'seagull' ? 2.1 : 1.9;
    for (let k = 0; k < count; k++) {
      pushAnimal(kind, fx + k * 0.75, fy + (k % 2) * 0.6, {
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * (spd * 0.72),
        facing: Math.cos(angle) >= 0 ? 1 : -1,
        state: 'flying',
        phase: k * 1.15,
      });
    }
  }

  state.wildlife = animals;
}

export function updateWildlife(state, dt) {
  const { map } = state;
  if (!state.wildlife) return;

  for (const a of state.wildlife) {
    const isFlyer = a.kind === 'bird' || a.kind === 'seagull' || a.kind === 'eagle';
    a.phase += dt * (a.kind === 'butterfly' ? 9 : a.kind === 'eagle' ? 4.2 : isFlyer ? 7 : a.kind === 'frog' ? 8 : 5);

    if (isFlyer) {
      // Gentle soaring arcs across the island
      const turnRate = a.kind === 'eagle' ? 0.18 : 0.28;
      const turn = Math.sin(state.time * 0.25 + a.id) * turnRate * dt;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const nvx = a.vx * cos - a.vy * sin;
      const nvy = a.vx * sin + a.vy * cos;
      a.vx = nvx;
      a.vy = nvy;
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      // Softly steer back inward near map edges
      if (a.x < 4) a.vx = Math.abs(a.vx);
      if (a.x > map.width - 5) a.vx = -Math.abs(a.vx);
      if (a.y < 4) a.vy = Math.abs(a.vy);
      if (a.y > map.height - 5) a.vy = -Math.abs(a.vy);
      a.facing = a.vx >= 0 ? 1 : -1;
      continue;
    }

    if (a.kind === 'butterfly') {
      a.timer -= dt;
      if (a.timer <= 0) {
        a.timer = 1.5 + Math.random() * 2.5;
        const ang = Math.random() * Math.PI * 2;
        const dist = 1.2 + Math.random() * 2.8;
        a.tx = Math.max(3, Math.min(map.width - 4, a.homeX + Math.cos(ang) * dist));
        a.ty = Math.max(3, Math.min(map.height - 4, a.homeY + Math.sin(ang) * dist));
      }
      const dx = a.tx - a.x;
      const dy = a.ty - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.08) {
        a.x += (dx / d) * 0.85 * dt;
        a.y += (dy / d) * 0.85 * dt;
        a.facing = dx >= 0 ? 1 : -1;
      }
      continue;
    }

    // Ground & water animals: deer, rabbit, fox, boar, sheep, frog, duck, swan
    if (a.state === 'fallen') {
      a.fallenTimer = (a.fallenTimer ?? 15) - dt;
      if (a.fallenTimer <= 0 && (!a.huntedBy || !state.settlers.has(a.huntedBy))) {
        const idx = state.wildlife.indexOf(a);
        if (idx !== -1) state.wildlife.splice(idx, 1);
      }
      continue;
    }

    const isSkittishWild = a.kind === 'deer' || a.kind === 'rabbit' || a.kind === 'fox' || a.kind === 'boar' || a.kind === 'sheep';
    const isActivelyHunted = !!(a.huntedBy && state.settlers.has(a.huntedBy));
    const isMountainRim = (gx, gy) => {
      if (!map.inBounds(gx, gy)) return true;
      if (map.terrain[map.idx(gx, gy)] === TERRAIN.MOUNTAIN) return true;
      return getNeighbors(gx, gy, map.width, map.height).some((nb) => map.terrain[map.idx(nb.x, nb.y)] === TERRAIN.MOUNTAIN);
    };
    const isValidWildTile = (kind, gx, gy, idx) => {
      if (!map.inBounds(gx, gy) || isMountainRim(gx, gy)) return false;
      const t = map.terrain[idx];
      if (state.buildingAt.has(idx) || state.flagAt.has(idx) || (state.roadVertexCount.get(idx) || 0) > 0) return false;
      return (
        t === TERRAIN.GRASS || t === TERRAIN.MEADOW || t === TERRAIN.HIGHLAND || t === TERRAIN.DRYLAND ||
        (kind === 'fox' && (t === TERRAIN.DESERT || t === TERRAIN.SNOW))
      );
    };
    const isNearCiv = (px, py, bldDist, flagDist) => {
      for (const b of state.buildings.values()) {
        if (gridDist(px, py, b.x, b.y) < bldDist) return true;
      }
      for (const fl of state.flags.values()) {
        if (gridDist(px, py, fl.x, fl.y) < flagDist) return true;
      }
      return false;
    };

    // Wild animals get scared of nearby civilization (buildings, flags, non-hunter settlers) and flee deeper into the wild!
    if (isSkittishWild && !isActivelyHunted) {
      let threatX = 0;
      let threatY = 0;
      let nearestThreatDist = Infinity;
      for (const b of state.buildings.values()) {
        const limit = b.type === 'hunter' ? 4.5 : 7.0;
        const db = gridDist(a.x, a.y, b.x, b.y);
        if (db < limit && db < nearestThreatDist) {
          nearestThreatDist = db;
          threatX = b.x;
          threatY = b.y;
        }
      }
      for (const fl of state.flags.values()) {
        const df = gridDist(a.x, a.y, fl.x, fl.y);
        if (df < 4.5 && df < nearestThreatDist) {
          nearestThreatDist = df;
          threatX = fl.x;
          threatY = fl.y;
        }
      }
      for (const s of state.settlers.values()) {
        if (s.role === 'hunter') continue;
        const ds = gridDist(a.x, a.y, s.x, s.y);
        if (ds < 4.2 && ds < nearestThreatDist) {
          nearestThreatDist = ds;
          threatX = s.x;
          threatY = s.y;
        }
      }

      if (nearestThreatDist < Infinity && (!a.fleeing || a.state !== 'moving')) {
        const baseAng = nearestThreatDist > 0.05
          ? Math.atan2(a.y - threatY, a.x - threatX)
          : Math.random() * Math.PI * 2;
        let bestX = a.x;
        let bestY = a.y;
        let bestScore = -Infinity;
        for (let tries = 0; tries < 10; tries++) {
          const spread = tries === 0 ? 0 : (Math.random() - 0.5) * 1.4;
          const ang = baseAng + spread;
          const fleeDist = 5.0 + Math.random() * 4.0;
          const nx = Math.max(3, Math.min(map.width - 4, a.x + Math.cos(ang) * fleeDist));
          const ny = Math.max(3, Math.min(map.height - 4, a.y + Math.sin(ang) * fleeDist));
          const gx = Math.round(nx);
          const gy = Math.round(ny);
          const idx = map.idx(gx, gy);
          if (!isValidWildTile(a.kind, gx, gy, idx)) continue;
          const dAfter = gridDist(nx, ny, threatX, threatY);
          if (dAfter <= nearestThreatDist + 1.0) continue;
          const civPenalty = isNearCiv(nx, ny, 6.5, 3.5) ? -4.0 : 0;
          const score = dAfter + civPenalty;
          if (score > bestScore) {
            bestScore = score;
            bestX = nx;
            bestY = ny;
          }
        }
        if (bestScore > -Infinity) {
          a.tx = bestX;
          a.ty = bestY;
          a.state = 'moving';
          a.fleeing = true;
        }
      }
    }

    if (a.state === 'moving') {
      const prevX = a.x;
      const prevY = a.y;
      const dx = a.tx - a.x;
      const dy = a.ty - a.y;
      const d = Math.hypot(dx, dy);
      const isHopper = a.kind === 'rabbit' || a.kind === 'frog';
      const baseSpd =
        a.kind === 'rabbit'
          ? 0.92
          : a.kind === 'fox'
            ? 0.78
            : a.kind === 'deer'
              ? 0.68
              : a.kind === 'boar'
                ? 0.62
                : a.kind === 'frog'
                  ? 0.62
                  : a.kind === 'duck' || a.kind === 'swan'
                    ? 0.46
                    : 0.42;
      const spd = a.fleeing ? baseSpd * (isHopper ? 1.7 : 1.8) : baseSpd;
      let moveSpd = spd;

      if (isHopper) {
        const hopFreq = (a.kind === 'rabbit' ? 1.75 : 1.35) * (a.fleeing ? 1.45 : 1.0);
        const hp = ((a.hopPhase || 0) + dt * hopFreq) % 1;
        a.hopPhase = hp;
        // Move horizontally ONLY during airborne leap frames (0.22..0.78); plant firmly on crouch/land!
        moveSpd = hp < 0.22 || hp > 0.78 ? 0 : spd * Math.sin((Math.PI * (hp - 0.22)) / 0.56) * 2.8;
      }

      const canStop = !isHopper || a.hopPhase < 0.18 || a.hopPhase > 0.80;
      if (d < 0.08 && canStop) {
        a.x = a.tx;
        a.y = a.ty;
        if (isHopper) a.hopPhase = 0;
        if (a.fleeing) {
          a.fleeing = false;
          a.homeX = a.x;
          a.homeY = a.y;
        }
        a.state = (a.kind === 'deer' || a.kind === 'sheep' || a.kind === 'boar') && Math.random() < 0.65 ? 'grazing' : 'idle';
        a.timer = 2.0 + Math.random() * 4.5;
      } else if (d >= 0.01 && moveSpd > 0) {
        const stepLen = Math.min(d, moveSpd * dt);
        const nx = a.x + (dx / d) * stepLen;
        const ny = a.y + (dy / d) * stepLen;
        const ngX = Math.round(nx);
        const ngY = Math.round(ny);
        if (map.inBounds(ngX, ngY) && map.terrain[map.idx(ngX, ngY)] === TERRAIN.MOUNTAIN) {
          a.tx = prevX;
          a.ty = prevY;
          a.state = 'idle';
          a.timer = 1.0 + Math.random() * 2.0;
        } else {
          a.x = nx;
          a.y = ny;
        }
      }

      // Accumulate exact screen-space world pixels traveled so steps lock 1:1 to ground speed!
      const dWx = ((a.x + smoothRowShift(a.y)) - (prevX + smoothRowShift(prevY))) * TILE_W;
      const dWy = (a.y - prevY) * TILE_H;
      const stepPx = Math.hypot(dWx, dWy);
      if (stepPx > 0) a.walkDist = (a.walkDist || 0) + stepPx;
      if (Math.abs(dWx) > 0.02) a.facing = dWx >= 0 ? 1 : -1;
      else if (d >= 0.08 && Math.abs(dx) > 0.02) a.facing = dx >= 0 ? 1 : -1;
    } else {
      a.timer -= dt;
      if (a.timer <= 0) {
        // Pick a nearby valid destination tile (keeping wild animals clear of towns & roads!)
        let picked = false;
        for (let tries = 0; tries < 8; tries++) {
          const ang = Math.random() * Math.PI * 2;
          const isWaterBird = a.kind === 'duck' || a.kind === 'swan';
          const dist = isWaterBird || a.kind === 'frog' ? 1.2 + Math.random() * 2.5 : 1.5 + Math.random() * 4.2;
          const nx = Math.max(3, Math.min(map.width - 4, a.x + Math.cos(ang) * dist));
          const ny = Math.max(3, Math.min(map.height - 4, a.y + Math.sin(ang) * dist));
          const gx = Math.round(nx);
          const gy = Math.round(ny);
          const idx = map.idx(gx, gy);
          const t = map.terrain[idx];
          if (isWaterBird) {
            if (t === TERRAIN.WATER) {
              a.tx = nx; a.ty = ny; a.state = 'moving'; picked = true; break;
            }
          } else if (a.kind === 'frog') {
            if ((t === TERRAIN.SWAMP || t === TERRAIN.GRASS) && !state.buildingAt.has(idx)) {
              a.tx = nx; a.ty = ny; a.state = 'moving'; a.hopPhase = 0; picked = true; break;
            }
          } else {
            if (isValidWildTile(a.kind, gx, gy, idx) && !isNearCiv(nx, ny, 6.5, 3.5)) {
              a.tx = nx; a.ty = ny; a.state = 'moving'; if (a.kind === 'rabbit') a.hopPhase = 0; picked = true; break;
            }
          }
        }
        if (!picked) a.timer = 1.5 + Math.random() * 2;
      }
    }
  }

  // Natural woodland ecology: gently repopulate huntable game (deer, rabbits, foxes, boars) in forests over time!
  state.wildlifeSpawnTimer = (state.wildlifeSpawnTimer || 0) + dt;
  if (state.wildlifeSpawnTimer >= 8.5) {
    state.wildlifeSpawnTimer = 0;
    let gameCount = 0;
    for (const a of state.wildlife) {
      if ((a.kind === 'deer' || a.kind === 'rabbit' || a.kind === 'fox' || a.kind === 'boar') && a.state !== 'fallen') {
        gameCount++;
      }
    }
    const maxGame = Math.max(24, Math.min(95, Math.round((map.width * map.height) / 100)));
    if (gameCount < maxGame) {
      for (let tries = 0; tries < 35; tries++) {
        const x = 4 + Math.floor(Math.random() * (map.width - 8));
        const y = 4 + Math.floor(Math.random() * (map.height - 8));
        const idx = map.idx(x, y);
        const t = map.terrain[idx];
        if ((t !== TERRAIN.GRASS && t !== TERRAIN.MEADOW && t !== TERRAIN.HIGHLAND) || state.buildingAt.has(idx) || state.flagAt.has(idx) || (state.roadVertexCount.get(idx) || 0) > 0) continue;
        const nbs = getNeighbors(x, y, map.width, map.height);
        if (!nbs.some((nb) => isTree(map.objectType[map.idx(nb.x, nb.y)]))) continue;
        let nearCiv = false;
        for (const b of state.buildings.values()) {
          if (gridDist(x, y, b.x, b.y) < 8.5) { nearCiv = true; break; }
        }
        if (!nearCiv) {
          for (const fl of state.flags.values()) {
            if (gridDist(x, y, fl.x, fl.y) < 4.5) { nearCiv = true; break; }
          }
        }
        if (nearCiv) continue;
        const r = Math.random();
        const kind = r < 0.36 ? 'deer' : r < 0.66 ? 'rabbit' : r < 0.84 ? 'fox' : 'boar';
        state.wildlife.push({
          id: allocId(state),
          kind,
          x,
          y,
          homeX: x,
          homeY: y,
          tx: x,
          ty: y,
          vx: 0,
          vy: 0,
          facing: Math.random() < 0.5 ? 1 : -1,
          state: 'idle',
          timer: 1.5 + Math.random() * 2.5,
          phase: Math.random() * Math.PI * 2,
          walkDist: 0,
          hopPhase: 0,
          altitude: 0,
          isStag: kind === 'deer' && Math.random() < 0.45,
          colorVariant: Math.floor(Math.random() * 3),
        });
        break;
      }
    }
  }
}
