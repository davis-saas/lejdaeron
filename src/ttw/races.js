// Tropical Tower Wars races in a match (docs/PLAN-maps.md, Phase 8; docs/SPEC-ttw.md, Race pick): the pick from the
// summoning shrines, -random, -repick, -swap, a player's tech (researches and finished units: the requirements of
// towers and abilities), upgrades and their cancel. Functions of a TtwMatch `m` and its player `p`; TtwMatch calls them.
// Every rule and number comes from TTW_RULES.pick (src/data/ttw.js) and the race catalogue (src/data/ttw_races.js).
//
//   p.race, p.builder                 the race and its builder (null: none)
//   p.hidden                          the builder is hidden while awaiting a swap (no building)
//   p.repicked, p.swapped, p.awaitingSwap, p.built
//   p.shrineOff, p.shrineNone        the races the summoning shrines do not offer p (SetPlayerTechMaxAllowed ... 0 on
//                                     each race's dummy, per player), and whether they offer p none (p has or had a
//                                     builder that has not given them back)
//   p.affectShrine                    the builder's AffectShrine: whether its removal gives its race back to the shrines
//   p.techs { R016: 1 }               research levels; p.have: the research levels plus the player's finished units by
//                                     type ({ h03L: 1 }), what towerDef() reads (an upgrading tower counts as the type it
//                                     upgrades from, as WC3 does until the upgrade is done)
import { TTW_RULES, TTW_CONSTANTS, TTW_MAP, TTW_START } from '../data/ttw.js?v=81e39cbc57a8';
import { TTW_RACE_UNITS } from '../data/ttw_races.js?v=81e39cbc57a8';
import { TTW_READY_RACES, raceOf, towerDef, researchBonus } from '../data/ttw_defs.js?v=81e39cbc57a8';
import * as X from '../field_mods.js?v=81e39cbc57a8';

const P = TTW_RULES.pick;
const fail = (why) => ({ ok: false, why });
const OK = Object.freeze({ ok: true, why: null });
const raceName = (race) => raceOf(race).name || race;

// ---------------------------------------------------------------------------------------------- races in use
// Whether `race` counts as used (BuilderType.used, what RandomRacePick avoids and the give-back of BuilderUnit_remove
// skips): m.raceUsed follows the map's flag exactly, set by BuilderUnit_create (war3map.j 12762) and cleared by
// BuilderUnit_remove (12827). Not the same as "some slot's builder has it": after a full two-way -swap trade the
// second buyer's removal clears the flag of the race the first buyer now holds (docs/SPEC-ttw.md section 17).
export function raceTaken(m, race) {
  if (m.options.sameRace) return false;
  return m.raceUsed.has(race);
}
// Whether the summoning shrines offer `race` to slot's player (its dummy is allowed for that player). Not the same as
// a free race: a race given up by a -swap stays off the shrines although no builder uses it (BuilderSwap__CommandAction
// sets AffectShrine false, war3map.j 13976, so BuilderUnit_remove skips the give-back, 12828-12845).
export function onShrine(m, slot, race) {
  const p = m.players[slot];
  if (!p || !raceOf(race)) return false;
  if (m.options.sameRace) return true;
  return !p.shrineNone && !p.shrineOff.has(race);
}
// Gives p the race's builder (BuilderUnit_create, war3map.j 12757-12790, always with affectshrine true): the race is
// used from now on, its dummy gone from every player's shrines, and p's shrines offer nothing. `say`: the line everyone
// sees ("<name> has <how> <race>."); a race taken from the swap pool has none (BuilderSwap__BuyAction shows nothing).
export function giveRace(m, p, race, how, say = true) {
  p.race = race; p.builder = raceOf(race).builder; p.hidden = false; p.affectShrine = true;
  p.builderAt = TTW_MAP.players[p.slot - 1].start.slice();   // the builder appears at the player's start location
  m.raceUsed.add(race); m.builderGiven = true;
  for (const s of m.ring) m.players[s].shrineOff.add(race);
  p.shrineNone = true;
  m.emit({ type: 'pick', slot: p.slot, race, how });
  if (say) m.message(null, `${p.name} has ${how} ${raceName(race)}.`);
}
// Removes p's builder (BuilderUnit_remove, war3map.j 12822-12847): its race is unused again. With AffectShrine its
// dummy comes back to the shrines of the players of script slots 1 to 5 (our slots 2 to 6) who have no builder, never
// to Red's (the loop runs over PDArr[1..6]; docs/SPEC-ttw.md section 17), and p's shrines offer every unused race
// again. Without AffectShrine (a builder put up for a -swap) no shrine changes.
export function removeBuilder(m, p) {
  if (!p.race) return;
  const race = p.race;
  m.emit({ type: 'unpick', slot: p.slot, race });
  p.race = null; p.builder = null; p.hidden = false;
  m.raceUsed.delete(race);
  if (p.affectShrine) {
    for (const s of m.ring) { const q = m.players[s]; if (q !== p && s >= 2 && !q.race) q.shrineOff.delete(race); }
    p.shrineNone = false;
    p.shrineOff = new Set(TTW_READY_RACES.filter(r => raceTaken(m, r)));
  }
  p.affectShrine = false;
}
// RandomRacePick (war3map.j 13778): a race not used, never the player's own (TTW_READY_RACES: the adapted ones). null
// if none.
export function randomRace(m, p) {
  const free = TTW_READY_RACES.filter(r => r !== p.race && !raceTaken(m, r));
  if (!free.length) return null;
  return free[Math.floor(m.rng() * free.length)];
}

// ---------------------------------------------------------------------------------------------- commands
// A race from the summoning shrines (TTW_RULES.pick): from its stock start, for its price, one race per game.
export function pick(m, slot, race) {
  const p = m.players[slot];
  if (p.race) return fail('You already have a builder.');
  if (!m.training && m.time + 1e-9 < P.from) return fail('The races are not available yet.');
  if (!raceOf(race)) return fail('That race is not available.');
  if (!onShrine(m, slot, race)) return fail(p.shrineNone && !m.options.sameRace ? 'The shrines offer you no race.' : 'That race is taken.');
  if (p.gold < P.gold) return fail('Not enough gold.');
  p.gold -= P.gold;
  giveRace(m, p, race, 'chosen');
  return OK;
}
// The race chat commands; null when `cmd` is none of them (or its trigger is gone): it is plain chat then.
export function raceChat(m, slot, cmd) {
  if (cmd === '-random') return random(m, slot);
  if (cmd === '-repick') return repick(m, slot);
  if (cmd === '-swap') return swap(m, slot);
  return null;
}
// -random (war3map.j 14150-14186): refused with a builder; before 15 s only a message (training too: the trigger tests
// the elapsed time for everyone, 14166-14170); a free random race, lumber 0. Gone at 50 s and with -ar or -rm
// (training: never gone).
function random(m, slot) {
  const p = m.players[slot];
  if (!m.training && (m.time >= P.random.until || m.randomGone)) return null;   // -ar / -rm destroy it when they run
  if (p.race) { m.message(slot, 'You cannot random while you have control over a builder.'); return fail('You already have a builder.'); }
  const et = Math.floor(m.time + 1e-9);
  if (et < P.random.from) {
    // the line names script slot 0 (Red, our slot 1), whoever is in the game (PDArr[0])
    m.message(slot, `Please wait until ${m.players[1] ? m.players[1].name : TTW_MAP.players[0].color} has selected a game mode.`);
    return fail('Not yet.');
  }
  const race = randomRace(m, p);
  if (!race) return fail('No race is free.');
  giveRace(m, p, race, 'randomed');
  p.lumber = 0;   // RandomRun (war3map.j 14132-14135)
  return OK;
}
// -repick (war3map.j 14072-14130): from 15 s (or the mode line) to 50 s, once, not after building or while awaiting
// a swap; the builder is removed, 20 gold paid (WC3 keeps gold at 0 or more), a random race under -ar / -rm, else
// the shrines again. Training has its own: everything of the player's removed, unlimited (14277-14309).
function repick(m, slot) {
  const p = m.players[slot];
  if (m.training) return trainingRepick(m, p);
  if (m.repickGone || m.time >= P.repick.until) return null;   // -rm destroys it when it runs
  if (m.time + 1e-9 < P.repick.from && !m.modesSet) return null;
  if (p.awaitingSwap) { m.message(slot, 'You may not repick while awaiting a swap.'); return fail('Awaiting a swap.'); }
  if (p.repicked) { m.message(slot, 'You may only repick once.'); return fail('Only once.'); }
  if (p.built) { m.message(slot, 'You may not repick after building.'); return fail('You have built.'); }
  p.repicked = true;
  removeBuilder(m, p);
  if (m.hasMode('ar') || m.hasMode('rm')) { const r = randomRace(m, p); if (r) giveRace(m, p, r, 'repicked'); }
  p.gold = Math.max(0, p.gold - P.repick.gold);
  return OK;
}
function trainingRepick(m, p) {
  const f = m.fields[p.team];
  for (const t of m.towersOf(p.slot)) f.unplace(t);
  m.building = m.building.filter(t => t.owner !== p.slot);
  p.sales.length = 0; p.research = null; p.value = 0;
  removeBuilder(m, p);
  refreshTech(m, p);
  return OK;
}
// -swap (war3map.j 13949-14068): until round 1, once, with a builder, before building. The race goes into the team's
// pool, the builder is hidden; every teammate awaiting a swap can take any race of the pool (swapPick), its own back
// to cancel.
function swap(m, slot) {
  const p = m.players[slot];
  if (m.training) return null;
  if (m.round > P.swap.untilRound) { m.message(slot, 'It is too late to swap.'); return fail('Too late.'); }
  if (p.swapped) { m.message(slot, 'You may only swap once.'); return fail('Only once.'); }
  if (!p.race) { m.message(slot, 'You cannot swap without a builder.'); return fail('No builder.'); }
  if (p.built) { m.message(slot, 'You may not swap after building.'); return fail('You have built.'); }
  p.awaitingSwap = true; p.swapped = true; p.hidden = true;
  p.affectShrine = false;   // war3map.j 13976: the race given up never returns to the shrines
  m.swapPool[p.team][(p.area) % 3] = p.race;
  m.emit({ type: 'swap', slot, race: p.race });
  return OK;
}
// What a player awaiting a swap can take: the races in the team's pool.
export const swapOffer = (m, slot) => { const p = m.players[slot]; return p && p.awaitingSwap ? m.swapPool[p.team].filter(Boolean) : []; };
export function swapPick(m, slot, race) {
  const p = m.players[slot];
  if (!p.awaitingSwap) return fail('You are not awaiting a swap.');
  const pool = m.swapPool[p.team], k = pool.indexOf(race);
  if (k < 0) return fail('That race is not offered.');
  pool[k] = null;
  p.awaitingSwap = false;
  if (race === p.race) { p.hidden = false; m.emit({ type: 'pick', slot, race, how: 'kept' }); }
  // BuyAction (war3map.j 13983-14015) shows no line; its own race back keeps the builder, AffectShrine still false (the
  // reset at 14012 indexes PDArr with the unit type, not the player: it changes nothing)
  else { removeBuilder(m, p); giveRace(m, p, race, 'swapped to', false); }
  return OK;
}

// ---------------------------------------------------------------------------------------------- tech
// p.have from the research levels and the player's finished towers (an upgrading one: the type it upgrades from).
function haveOf(m, p) {
  const h = { ...p.techs };
  for (const t of m.towersOf(p.slot)) {
    if (t.def.block) continue;
    const id = t.building > 0 ? t.fromId : t.def.id;
    if (id) h[id] = (h[id] || 0) + 1;
  }
  return h;
}
const sameHave = (a, b) => {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if ((a[k] > 0) !== (b[k] > 0) || (k[0] === 'R' && a[k] !== b[k])) return false;
  return true;
};
// Recomputes p.have; when it changed, every tower of the player takes its variant for the new tech.
export function refreshTech(m, p, force = false) {
  const h = haveOf(m, p);
  if (!force && p.have && sameHave(h, p.have)) { p.have = h; return; }
  p.have = h;
  const f = m.fields[p.team];
  for (const t of m.towersOf(p.slot)) {
    if (t.def.block) continue;
    t.def = towerDef(t.def.id, h);
    t.bonus = researchBonus(t.def.id, p.techs) || undefined;
    if (!t.def.noAttack) X.refreshTower(f, t);
  }
  f.techVersion = (f.techVersion || 0) + 1;
}
// Why `unit` cannot be made now by p for its requirements (null: it can).
export function whyNotRequired(m, p, unit) {
  const raw = TTW_RACE_UNITS[unit], h = p.have || {};
  for (const k of raw.requires || []) if (!(h[k] > 0)) return `Requires ${TTW_RACE_UNITS[k] ? TTW_RACE_UNITS[k].name : k}.`;
  return null;
}
// How many of `unit` p has or is making (the build limit counts both).
export function countOf(m, slot, unit) {
  let n = 0;
  for (const t of m.towersOf(slot)) if (t.def.id === unit) n++;
  return n;
}

// ---------------------------------------------------------------------------------------------- upgrades
// An upgrade of a finished tower to one of its upgrades (WC3: the target's gold, lumber, food and build time; the
// tower does not attack meanwhile; the sell amount grows by the target's registered value, s__TowerUnit_Upgrade).
export function whyNotUpgrade(m, slot, t, unit) {
  const p = m.players[slot];
  if (!t || t.def.block) return 'No such tower.';
  if (t.building > 0) return 'It is still being built.';
  if (p.sales.some(s => s.tower === t)) return 'It is being sold.';
  if (!t.def.upgrades || !t.def.upgrades.includes(unit) || !raceOf(p.race) || !raceOf(p.race).units.includes(unit)) return 'It cannot upgrade to that.';
  const why = whyNotRequired(m, p, unit);
  if (why) return why;
  const d = towerDef(unit, p.have);
  if (p.gold < d.cost) return 'Not enough gold.';
  if ((d.lumber || 0) > p.lumber) return 'Not enough lumber.';
  if ((d.food || 0) > (t.def.food || 0) && m.foodUsed(slot) + d.food - (t.def.food || 0) > m.foodCap(slot)) return 'Not enough food.';
  if (d.buildLimit && countOf(m, slot, unit) >= d.buildLimit) return 'You cannot build more of these.';
  return null;
}
export function upgrade(m, slot, ref, unit) {
  const p = m.players[slot], t = m.towerOf(slot, ref);
  const why = whyNotUpgrade(m, slot, t, unit);
  if (why) return fail(why);
  const d = towerDef(unit, p.have);
  p.gold -= d.cost; p.lumber -= d.lumber || 0; p.value += d.cost;
  t.fromId = t.def.id;
  t.def = d; t.building = d.buildTime; t.target = null;
  t.sellValue += d.registeredCost * TTW_RULES.sell.rate;
  t.bonus = researchBonus(d.id, p.techs) || undefined;
  m.building.push(t);
  m.emit({ type: 'upgrade', slot, tower: t, unit });
  return { ok: true, why: null, tower: t.id };
}
// Cancels an upgrade: the cost back at the map's UpgradeRefundRate, the tower as it was.
export function cancelUpgrade(m, p, t) {
  const d = t.def, rate = TTW_CONSTANTS.UpgradeRefundRate.value;
  p.gold += Math.floor(d.cost * rate); p.lumber += Math.floor((d.lumber || 0) * rate); p.value -= d.cost;
  t.sellValue -= d.registeredCost * TTW_RULES.sell.rate;
  t.def = towerDef(t.fromId, p.have); t.fromId = null; t.building = 0;
  t.bonus = researchBonus(t.def.id, p.techs) || undefined;
  m.building = m.building.filter(x => x !== t);
  if (!t.def.noAttack) X.refreshTower(m.fields[p.team], t);
  refreshTech(m, p);
}
// The towers whose construction or upgrade finished this step: their owners' tech changes.
export function finishBuilding(m) {
  if (!m.building.length) return;
  const done = new Set();
  m.building = m.building.filter(t => {
    if (t.removed || t.def.block) return false;
    if (t.building > 0) return true;
    t.fromId = null;
    done.add(t.owner);
    m.emit({ type: 'built', slot: t.owner, tower: t });
    return false;
  });
  for (const s of done) { const p = m.player(s); if (p && p.playing) refreshTech(m, p); }
}

// ---------------------------------------------------------------------------------------------- -ar and -rm
// All Random (Trig_Allrandom_Command_Actions, war3map.j 13786-13838): -random is gone; every playing slot randoms a
// race ("randomed"), gold set to the mode's gold, lumber 0; then the short-handed start's gold again (no food).
export function allRandom(m, gold) {
  m.randomGone = true;
  for (const s of m.ring) {
    const p = m.players[s];
    if (!p.playing) continue;
    const r = randomRace(m, p);
    if (r) { if (p.race) removeBuilder(m, p); giveRace(m, p, r, 'randomed'); }
    p.gold = gold; p.lumber = 0;
  }
  shortHandedGold(m);
}
// All Random Mirror (Trig_Allrandom_Mirror_Command_Actions, 13844-13908): -random and -repick are gone; script slots
// 0-2 random a race (no line; an empty slot too, its builder removed again below); slot 5, 4, 3 get the race of slot
// 0, 1, 2 (gold set, lumber 0, the line); each playing slot of 0-2 gets the gold and the line too.
export function mirror(m, gold) {
  m.randomGone = true; m.repickGone = true;
  const ghosts = {};
  for (const s of [1, 2, 3]) {
    const p = m.players[s] || (ghosts[s] = { slot: s, name: TTW_MAP.players[s - 1].color, race: null, shrineOff: new Set(), playing: false });
    const r = randomRace(m, p);
    if (!r) continue;
    if (m.players[s]) giveRace(m, p, r, 'randomed', false);
    else { p.race = r; m.raceUsed.add(r); m.builderGiven = true; }
  }
  for (let i2 = 1, i3 = 6; i2 <= 3; i2++, i3--) {
    const a = m.players[i2] || ghosts[i2], b = m.players[i3];
    const race = a ? a.race : null;
    if (b && b.playing && race) {
      if (b.race) removeBuilder(m, b);
      giveRace(m, b, race, 'randomed', false);
      b.gold = gold; b.lumber = 0;
      m.message(null, `${a.name} and ${b.name} have both randomed ${raceName(race)}.`);
    }
    if (!a || !a.playing) {
      // BuilderUnit_remove of the empty slot's builder: its race is unused again
      if (a && a.race) { if (m.players[i2]) removeBuilder(m, a); else { m.raceUsed.delete(a.race); a.race = null; } }
    } else {
      a.gold = gold; a.lumber = 0;
      m.message(null, `${a.name} and ${b ? b.name : TTW_MAP.players[i3 - 1].color} have both randomed ${raceName(a.race)}.`);
    }
  }
  shortHandedGold(m);
}
// The short-handed start's gold (TTW_START.shortHanded) to the short team's slots, again.
function shortHandedGold(m) {
  const n1 = m.playingIn(1).length, n2 = m.playingIn(2).length;
  for (const sh of TTW_START.shortHanded) if (sh.team1 === n1 && sh.team2 === n2) {
    for (const s of m.ring) { const p = m.players[s]; if (p.team === sh.bonusTo) p.gold += sh.gold; }
  }
}
