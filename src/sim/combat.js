// Military duels and building/frontier capture logic.

import { BUILDING_DEFS, FACTION, SOLDIER_RANKS } from '../constants.js';
import { removeRoadInternal } from './construction.js';
import { sendSettlerHome, setSettlerPath, spawnSettler } from './shared.js';
import { addEffect, emitSound, pushNotification } from './state.js';

export function checkStartDuel(state, attacker) {
  const target = state.buildings.get(attacker.targetBuildingId);
  if (!target || target.faction === attacker.faction) {
    // Already captured or destroyed — walk home
    sendSettlerHome(state, attacker);
    return;
  }

  // If another duel is currently active at this building, wait our turn (just like S2!)
  if (target.activeDefenderId && state.settlers.has(target.activeDefenderId)) {
    return;
  }

  // If building has NO defenders left, CAPTURE IT IMMEDIATELY!
  if (target.soldiers.length === 0) {
    captureBuilding(state, target, attacker);
    return;
  }

  // Pop strongest defender out to duel!
  target.soldiers.sort((a, b) => b.rank - a.rank);
  const defSol = target.soldiers.shift();
  const flag = state.flags.get(target.flagId);
  const fx = flag ? flag.x : target.x;
  const fy = flag ? flag.y : target.y;

  const defender = spawnSettler(state, 'soldier', target.faction, fx + 0.18, fy - 0.08, {
    homeBuildingId: target.id,
    state: 'fighting',
    rank: defSol.rank,
    hp: defSol.hp,
    maxHp: defSol.maxHp,
    combatTargetId: attacker.id,
    attackCooldown: 0.35,
  });

  attacker.x = fx - 0.18;
  attacker.y = fy + 0.08;
  attacker.state = 'fighting';
  attacker.combatTargetId = defender.id;
  attacker.attackCooldown = 0.25;
  target.activeDefenderId = defender.id;
}

export function updateCombatDuel(state, fighter, dt) {
  const opponent = state.settlers.get(fighter.combatTargetId);
  if (!opponent) {
    // Opponent already fell!
    const target = state.buildings.get(fighter.targetBuildingId);
    if (fighter.targetBuildingId && target && target.faction !== fighter.faction) {
      fighter.state = 'waiting_to_fight';
      checkStartDuel(state, fighter);
    } else {
      // Defender returning inside
      const home = state.buildings.get(fighter.homeBuildingId);
      if (home && home.faction === fighter.faction) {
        home.activeDefenderId = null;
        fighter.state = 'defender_returning';
        setSettlerPath(fighter, [{ x: home.x, y: home.y }]);
      } else {
        sendSettlerHome(state, fighter);
      }
    }
    return;
  }

  fighter.attackCooldown -= dt;
  const cdDur = fighter.attackCycleDur || 0.75;
  fighter.attackAnimPhase = Math.max(0, Math.min(1, 1 - fighter.attackCooldown / cdDur));
  if (fighter.attackCooldown <= 0) {
    fighter.attackCycleDur = 0.68 + Math.random() * 0.24;
    fighter.attackCooldown = fighter.attackCycleDur;
    fighter.attackAnimPhase = 0;
    const fStats = SOLDIER_RANKS[fighter.rank];
    const oStats = SOLDIER_RANKS[opponent.rank];

    const roll = fStats.atk + Math.floor(Math.random() * 3) - Math.floor(oStats.def * 0.5);
    const dmg = Math.max(1, roll);
    opponent.hp -= dmg;
    opponent.hitFlash = 0.25;

    addEffect(state, 'clash', (fighter.x + opponent.x) * 0.5, (fighter.y + opponent.y) * 0.5, {
      duration: 0.35,
    });
    emitSound(state, 'sword_clash', fighter.x, fighter.y);

    if (opponent.hp <= 0) {
      // Opponent defeated!
      const oppHome = state.buildings.get(opponent.homeBuildingId);
      if (oppHome && oppHome.activeDefenderId === opponent.id) {
        oppHome.activeDefenderId = null;
      }
      state.settlers.delete(opponent.id);
      state.stats.battlesWon[fighter.faction]++;
      addEffect(state, 'smoke', opponent.x, opponent.y, { duration: 0.8, count: 3, color: '#ff8a8a' });

      fighter.combatTargetId = null;
      if (fighter.targetBuildingId) {
        fighter.state = 'waiting_to_fight';
        checkStartDuel(state, fighter);
      } else {
        // Defender won! Walk back inside
        const home = state.buildings.get(fighter.homeBuildingId);
        if (home) {
          home.activeDefenderId = null;
          fighter.state = 'defender_returning';
          setSettlerPath(fighter, [{ x: home.x, y: home.y }]);
        } else {
          state.settlers.delete(fighter.id);
        }
      }
    }
  }
}

export function captureBuilding(state, bld, victor) {
  const oldFaction = bld.faction;
  const newFaction = victor.faction;
  const def = BUILDING_DEFS[bld.type];

  // Victory / Defeat if Headquarters is captured!
  if (bld.type === 'headquarters') {
    bld.faction = newFaction;
    bld.soldiers = [{ rank: victor.rank, hp: victor.hp, maxHp: victor.maxHp }];
    state.settlers.delete(victor.id);
    state.winner = newFaction;
    addEffect(state, 'promote', bld.x, bld.y, { text: 'VICTORY!', color: '#ffd94a', duration: 3.0 });
    emitSound(state, newFaction === FACTION.PLAYER ? 'victory' : 'defeat');
    pushNotification(
      state,
      newFaction === FACTION.PLAYER
        ? 'Veni, Vidi, Vici! You captured the Rival Headquarters and won the game!'
        : 'Defeat! Your Headquarters was conquered by the Rival Empire.',
      newFaction === FACTION.PLAYER ? 'success' : 'danger',
      bld.x,
      bld.y
    );
    return;
  }

  // Disconnect old enemy roads attached to this building's flag
  const flag = state.flags.get(bld.flagId);
  if (flag) {
    for (const rId of [...flag.roads]) {
      removeRoadInternal(state, rId, false);
    }
    flag.faction = newFaction;
    flag.goods = [];
  }

  bld.faction = newFaction;
  bld.activeDefenderId = null;
  bld.soldiers = [{ rank: victor.rank, hp: victor.hp, maxHp: victor.maxHp }];
  bld.soldiersOrdered = 0;
  bld.goldOrdered = 0;
  bld.goldAllowed = newFaction === FACTION.PLAYER ? !!state.policies.military.defaultGoldAllowed : true;
  state.settlers.delete(victor.id);

  addEffect(state, 'promote', bld.x, bld.y, {
    text: 'Captured!',
    color: newFaction === FACTION.PLAYER ? '#6cb0ff' : '#ff7a7a',
    duration: 2.0,
  });

  if (state.scenario?.isTutorial && bld.id === state.tutorialEnemyBarracksId && newFaction === FACTION.PLAYER) {
    state.winner = FACTION.PLAYER;
    if (state.tutorial) {
      state.tutorial.completed = true;
      state.tutorial.active = false;
    }
    addEffect(state, 'promote', bld.x, bld.y, {
      text: 'TUTORIAL VICTORY!',
      color: '#ffd94a',
      duration: 3.0,
    });
    emitSound(state, 'victory');
    pushNotification(
      state,
      'Tutorial Complete! You captured the Enemy Barracks and mastered the basics of Flagstead!',
      'success',
      bld.x,
      bld.y
    );
  } else if (newFaction === FACTION.PLAYER) {
    emitSound(state, 'capture', bld.x, bld.y);
    pushNotification(state, `You captured an enemy ${def.name}! Connect it to your road network.`, 'success', bld.x, bld.y);
  } else if (oldFaction === FACTION.PLAYER) {
    emitSound(state, 'alarm', bld.x, bld.y);
    pushNotification(state, `Your ${def.name} was captured by the Rival Empire!`, 'danger', bld.x, bld.y);
  }

  state.bordersDirty = true;
  state.visionDirty = true;
  state.sitesDirty = true;
}
