// The Tropical Tower Wars computer player (docs/PLAN-maps.md, Phases 7 and 8: any adapted race). It plays the way a
// steady player does:
//   - picks its race when the shrines open (the one it is given, else a seeded free one), walls its area with its
//     race's cheapest tower along the area's wall plan (src/bot_plans.js,
//     the 'loose' plan of its area layout, MAP_LAYOUTS.ttw), checking first that every column keeps a way (the map never
//     refuses a build that blocks, a blocked creep explodes and takes a life and the towers around it);
//   - keeps a share of the gold it earns for its defence (a bank), more when creeps walk out of its area alive and in
//     the middle area; spends the rest on sends, the creep worth the most income for the lumber it costs, so its
//     income grows;
//   - (easy) with food left builds the dearest tower its bank pays for, saving for better ones past half its food;
//   - (normal and up) builds its race's population building when food runs short, then goes through its race's tree by
//     value per gold: each step it could take (a tower, a building or research another tower or ability needs, an
//     upgrade, a research) is worth the damage per second it adds to its defence (the abilities' effects counted:
//     crits, bashes, poisons, auras, spells), and it takes the one worth most for its cost (hard, insane: weighed against
//     the armour of the creeps it has seen, and (insane) it saves for a step worth much more than the ones it can pay for);
//     a step's requirements come first (a build, or an upgrade, or a chain's root: the Centaur Hunter from a Ranger),
//     and it never sells the last tower of a type something requires; at full food (the food binds, not the gold) it
//     takes the step that adds the most, such as selling its weakest tower for a stronger one on the tile, valued as
//     the best of the new tower's upgrade chain it can reach; it upgrades its shrines and spends
//     a round's unused lumber on a boss; (insane) thinks faster, reacts more to leaks, and once the other team's defence
//     is full sends what brings the most hit points against it.
// Its orders go through a pair of hands (src/bot_hands.js): think() keeps its accounts every cfg.think seconds, then
// nextPress() names one order at a time, as fast as a person of its level could give them, until nothing is left to do.
// Deterministic: its decisions follow the match clock and its own seeded generator. Uses only match commands.
//
//   const b = new TtwBot(match, slot, 'normal', { race: 'ThePure' });   // after every match.step(dt): b.tick(dt)
import { MAP_LAYOUTS } from '../data/maps.js?v=699a447cb7ee';
import { BOT_PLANS } from '../bot_plans.js?v=699a447cb7ee';
import { TTW_RULES, TTW_SHRINES, TTW_AREAS, TTW_MAP, TTW_TERRAIN } from '../data/ttw.js?v=699a447cb7ee';
import { TPS } from '../match_base.js?v=699a447cb7ee';
import { TTW_RACE_UNITS, TTW_RESEARCHES } from '../data/ttw_races.js?v=699a447cb7ee';
import { towerDef, researchCost, researchBonus, raceOf, TTW_READY_RACES } from '../data/ttw_defs.js?v=699a447cb7ee';
import { typeFactor, armorFactor, avgDamage } from '../field.js?v=699a447cb7ee';
import { TTW_FIELD_RULES } from '../field_rules.js?v=699a447cb7ee';
import { mulberry32 } from '../rng.js?v=699a447cb7ee';
import { BotHands } from '../bot_hands.js?v=699a447cb7ee';
import { onShrine } from './races.js?v=699a447cb7ee';

const R = TTW_RULES;
// the middle areas: their exit is the ship
const TTW_AREAS_MIDDLE = new Set(TTW_AREAS.filter(a => a.exit === TTW_MAP.teams[a.team].ship).map(a => a.player));
// think: seconds between decisions; share: the part of the gold it earns that goes to the defence (the rest to sends);
// middle: more for the middle area (both columns' creeps walk through it); adapt: how much the share rises for each
// creep that walks out of its area alive (it falls back to its start over time); walls: plan towers it builds first;
// grow: a new tower must cost this many times the average of its towers once half its food is used (it saves for one
// meanwhile, unless creeps are walking out of its area; 0: the dearest it can pay for at once); armour: weighs towers by
// the armour of the creeps it has seen; replace: sells its weakest tower at full food for a stronger one; plan: goes
// through the race tree by value per gold (the population building, buildings, upgrades, researches; off: only towers);
// save: waits for a step worth this many times more per gold than the best it can pay for (0: never); shrine:
// upgrades its shrines by hand; boss: spends a round's unused lumber on a boss; pressure: once the other
// team's towers are worth this share of the most their food allows (their defence can grow no more), a send is
// weighed by the hit points it brings against their towers (their armour and attack types, the mana shield) instead
// of the income it adds (0: never). How fast it gives orders: src/bot_hands.js.
export const TTW_DIFFICULTY = Object.freeze({
  easy: Object.freeze({ think: 1.5, share: 0.3, middle: 0, adapt: 0, walls: 10, grow: 0, armour: false, replace: false, plan: false, save: 0, shrine: false, boss: false, pressure: 0 }),
  normal: Object.freeze({ think: 0.8, share: 0.45, middle: 0.1, adapt: 0.02, walls: 14, grow: 1.3, armour: false, replace: true, plan: true, save: 0, shrine: true, boss: true, pressure: 0 }),
  // between normal and insane (the owner's choice, 2026-12-22; insane is what hard was until then)
  hard: Object.freeze({ think: 0.6, share: 0.435, middle: 0.1, adapt: 0.025, walls: 15, grow: 1.4, armour: true, replace: true, plan: true, save: 0, shrine: true, boss: true, pressure: 0 }),
  insane: Object.freeze({ think: 0.4, share: 0.42, middle: 0.1, adapt: 0.03, walls: 16, grow: 1.5, armour: true, replace: true, plan: true, save: 1.5, shrine: true, boss: true, pressure: 0.9 }),
});
const SHARE_MAX = 0.9;
const DECAY = 1 / 90;           // the share's extra falls by this part per second
const REPLACE_RATIO = 2.5;      // a replacement costs at least this many times the tower it replaces
const ARMOR_SAMPLE = { armorType: 'medium', armor: 6 };   // what a tower is weighed against before any creep is seen

// Average damage per second of tower def d's attack against armour (type, value); 0 when it has no weapon.
function dps(d, at = ARMOR_SAMPLE) {
  if (!d || d.noAttack || !(d.cooldown > 0)) return 0;
  return avgDamage(d) / d.cooldown * typeFactor(d.attackType, at.armorType, TTW_FIELD_RULES) * armorFactor(at.armor);
}
// What tower def d adds to a defence whose towers deal `team` damage per second: its attack with its abilities
// (crit, bash, arrows, splash, Barrage, poison, armour corruption), immolation, spells and auras, a rough estimate in
// damage per second (the bot's judgement, not the map's numbers). `rate`: its research attack speed bonus.
function worthOf(d, at = ARMOR_SAMPLE, team = 0, rate = 0) {
  if (!d) return 0;
  let v = 0, hit = 0;
  if (!d.noAttack && d.cooldown > 0) {
    const avg = avgDamage(d);
    let dmg = avg;
    if (d.crit) dmg *= 1 + (d.crit.chance / 100) * (d.crit.mult - 1);
    if (d.bashHit) dmg += (d.bashHit.chance / 100) * ((d.bashHit.mult ? avg * (d.bashHit.mult - 1) : 0) + d.bashHit.dmg) * (d.bashHit.classes ? 0.1 : 1);
    if (d.arrows && d.mana) dmg += d.arrows.dmg * Math.min(1, d.mana.regen * d.cooldown / Math.max(1, d.arrows.mana));
    if (d.feedback) dmg += d.feedback.mana * d.feedback.ratio * 0.05;
    hit = dmg / d.cooldown * (1 + rate) * typeFactor(d.attackType, at.armorType, TTW_FIELD_RULES) * armorFactor(at.armor);
    if (d.splash) hit *= 1.6;
    v += hit;
    if (d.multishot) v += (d.multishot.damage ?? dmg) * Math.min(d.multishot.extra, 2) / d.cooldown;
    if (d.poison) v += d.poison.dps + d.poison.slow * 0.002 * team;
    if (d.frost) v += 0.01 * team;
    if (d.armorDebuff) v += hit * 0.03 * d.armorDebuff.armor;
  }
  if (d.immolation) v += d.immolation.dps * 0.5;
  for (const s of d.spells || []) {
    const e = s.effect, every = Math.max(1, s.cooldown || 0, d.mana && s.mana ? s.mana / Math.max(0.1, d.mana.regen) : 0);
    if (e.kind === 'damage') v += (e.amount + (e.poison ? e.poison.dps * e.poison.dur : 0)) / every;
    else if (e.kind === 'chain') v += e.amount * (1 + Math.max(0, (e.targets || 1) - 1) * 0.5) / every;
    else if (e.kind === 'buff') v += (e.dmgPct || 0) * (team / 6) * Math.min(1, (e.dur || 0) / every);
  }
  for (const a of d.auras || []) {
    const share = a.to === 'self' ? 0 : Math.min(1, (a.area || 0) / 1500);
    const boost = (a.dmgPct || 0) + (a.atkSpeed || 0);
    if (a.to === 'self') v += boost * hit + (a.manaRegen ? 0.5 * a.manaRegen : 0);
    else if (a.to === 'towers') v += boost * team * share * (a.classes ? 0.3 : 1) + (a.dmg || 0) * share * 2;
    else v += (-(a.armor || 0) * 0.04 + -(a.armorPct || 0) * 0.3 - (a.move || 0) * 0.5) * team * Math.max(share, 0.2);
  }
  return v;
}
// The wall plan of a slot's area as island tiles [c, r] (MAP_LAYOUTS.ttw.areas: mask row 0 is the north).
function planTiles(slot) {
  const L = MAP_LAYOUTS.ttw.areas[slot - 1];
  const key = Object.keys(BOT_PLANS).find(k => k.startsWith(L.id + ':') && k.endsWith(':loose'))
    || Object.keys(BOT_PLANS).find(k => k.startsWith(L.id + ':'));
  if (!key) return [];
  const T = TTW_TERRAIN, C0 = Math.round((L.world.x - T.x0) / T.tile - 0.5), R1 = Math.round((L.world.y - T.y0) / T.tile - 0.5);
  const out = [];
  for (const w of BOT_PLANS[key].walls) for (const i of w) { const lc = i % L.cols, lr = (i - lc) / L.cols; out.push([C0 + lc, R1 - lr]); }
  return out;
}

export class TtwBot {
  constructor(match, slot, difficulty = 'normal', { race = null } = {}) {
    this.m = match; this.slot = slot; this.race = race;
    this.difficulty = Object.hasOwn(TTW_DIFFICULTY, difficulty) ? difficulty : 'normal';
    this.cfg = TTW_DIFFICULTY[this.difficulty];
    this.rng = mulberry32((Math.imul(match.seed >>> 0, 2246822519) ^ Math.imul(slot, 3266489917)) >>> 0);
    const p = match.player(slot);
    this.team = p.team; this.area = p.area;
    this.f = match.fields[p.team];
    this.plan = planTiles(slot);
    this.extra = null;                 // the plan's tiles, then the area's other build tiles (made on first use)
    this.hands = new BotHands(match, this.difficulty, Math.imul(match.seed >>> 0, 37) + slot, (op) => this.cmd(op));
    this.nextThink = 0.5 + this.cfg.think * this.rng();
    this.thoughtAt = null; this.idle = true;   // the time of its last decision; nothing left to do until the next
    this.inRow = 0; this.spent = 0; this.shrinesOpen = false; this.round = match.round;  // defence orders in a row; the gold its last order took; whether it has seen the race shrines open; the round it has seen
    this.extraShare = 0; this.lastPassed = 0;
    this.defBank = 0; this.lastGold = null;   // the gold kept for the defence; the gold it has shared out so far (credit())
    this.share = this.cfg.share; this.cap = Infinity;   // the defence's share of what it earns and the most it keeps, from the last decision
    this.seen = new Map();             // armour key -> weight of the creeps seen in the half
    this.seenTop = 0;                  // the highest creep id seen
    this.pending = null;               // { tile: [c, r], unit } a sale in progress for a replacement
    this.neededBy = null; this.needed = null;   // the unit types its race requires somewhere (keeps())
    this.stats = { built: 0, sent: 0, sold: 0, researched: 0, refused: 0, shrine: 0, bosses: 0 };
    this.refusedAt = new Map();
  }
  tick(dt) {
    const m = this.m;
    if (m.phase === 'over') return;
    const p = m.player(this.slot);
    if (!p || !p.playing) return;
    if (!this.shrinesOpen && m.time >= R.pick.from) { this.shrinesOpen = true; this.hands.notice(); }
    if (m.round !== this.round) { this.round = m.round; this.hands.notice(); }   // it has to see that a round has begun (its income, the new stock)
    if (m.time >= this.nextThink) { this.nextThink = m.time + this.cfg.think; this.think(p); this.idle = false; }
    if (!this.idle) this.idle = !this.hands.tick(() => this.nextPress(p));
  }
  cmd(op) {
    const p = this.m.players[this.slot], gold = p.gold, r = this.m.command(this.slot, op);
    this.spent = Math.max(0, gold - p.gold);
    if (this.lastGold !== null) this.lastGold -= gold - p.gold;   // what it spends is not what it earns (credit())
    if (!r.ok) this.stats.refused++;
    return r;
  }

  // ---------- what it knows ----------
  enemyIncome() {
    let s = 0;
    for (const q of this.m.ring) { const o = this.m.players[q]; if (o.team !== this.team && o.playing) s += o.income; }
    return s;
  }
  myTowers() { return this.m.towersOf(this.slot); }
  defenceValue() {
    let v = 0;
    for (const t of this.myTowers()) if (!t.def.noAttack) v += t.def.registeredCost;
    const p = this.m.players[this.slot];
    for (const id of Object.keys(p.techs)) for (let l = 1; l <= p.techs[id]; l++) v += researchCost(id, l).gold;
    return v;
  }
  // The armour the creeps in its half have had, weighted by their hit points (hard, insane).
  observe() {
    if (!this.cfg.armour) return;
    // creep ids only grow: a creep above the last one seen is new
    let top = this.seenTop;
    for (const c of this.f.creeps) {
      if (c.id <= this.seenTop) continue;
      if (c.id > top) top = c.id;
      const k = c.def.armorType + '|' + c.def.armor;
      this.seen.set(k, (this.seen.get(k) || 0) + c.def.hp);
    }
    this.seenTop = top;
  }
  worth(d, team = 0, rate = 0) {
    if (!this.cfg.armour || !this.seen.size) return worthOf(d, ARMOR_SAMPLE, team, rate);
    let s = 0, w = 0;
    for (const [k, h] of this.seen) { const [armorType, a] = k.split('|'); s += h * worthOf(d, { armorType, armor: Number(a) }, team, rate); w += h; }
    return s / w;
  }
  // Its race (the units it can build, their defs for its tech).
  raceDef() { return raceOf(this.m.players[this.slot].race); }
  // The race units it can build now (requirements met), as defs.
  buildable(p) {
    const race = this.raceDef(), out = [];
    for (const id of race.units) {
      const raw = TTW_RACE_UNITS[id];
      if (!raw.how.includes('build') || this.missing(p, id).length) continue;
      const d = towerDef(id, p.have);
      if (d.buildLimit && this.m.towersOf(this.slot).filter(t => t.def.id === id).length >= d.buildLimit) continue;
      out.push(d);
    }
    return out;
  }
  missing(p, id) { return (TTW_RACE_UNITS[id].requires || []).filter(k => !(p.have[k] > 0)); }
  // Whether tower t is the last finished one of a type its race's units or researches require (never sold).
  keeps(t, mine) {
    const race = this.raceDef(), id = t.def.id;
    if (!race) return false;
    if (this.neededBy !== race) {
      this.neededBy = race;
      this.needed = new Set([...race.units.flatMap(u => TTW_RACE_UNITS[u].requires || []), ...race.researches.flatMap(r => TTW_RESEARCHES[r].requires || [])]);
    }
    return this.needed.has(id) && mine.filter(x => x.def.id === id && !x.building).length <= 1;
  }
  // The race's cheapest attacking tower it can build with no requirement (its walls).
  wallUnit(p) {
    let best = null;
    for (const d of this.buildable(p)) if (!d.noAttack && (!best || d.cost < best.cost)) best = d;
    return best;
  }
  // The race's population building (food made, one allowed).
  popUnit() {
    for (const id of this.raceDef().units) { const d = towerDef(id); if (d.foodMade > 0 && d.noAttack) return d; }
    return null;
  }

  // ---------- one decision ----------
  // Its accounts, every cfg.think seconds.
  think(p) {
    const m = this.m, cfg = this.cfg, dt = this.thoughtAt === null ? 0 : m.time - this.thoughtAt;
    this.thoughtAt = m.time;
    if (!p.race) { this.lastGold = p.gold; return; }
    this.observe();
    // the defence's share of what it earns: more after creeps walked out of its area alive
    const passed = this.f.passed[this.area] || 0;
    if (passed > this.lastPassed) { this.extraShare += cfg.adapt * (passed - this.lastPassed); this.lastPassed = passed; }
    this.extraShare = Math.max(0, this.extraShare * (1 - DECAY * dt));
    const mid = TTW_AREAS_MIDDLE.has(this.area) ? cfg.middle : 0;
    this.share = Math.min(SHARE_MAX, cfg.share + mid + this.extraShare);
    this.cap = this.bankCap(p);
    this.credit(p);
    this.urgent = this.extraShare > 0.1;
    // gold the sends cannot use (no lumber, nothing in stock) goes to the defence
    if (p.lumber < 1) this.defBank = Math.min(p.gold, this.cap);
  }
  // Puts the defence's share of the gold earned since the last time into its bank: at every decision and before every
  // order, so a send never takes the defence's part of an income that came in between two decisions.
  credit(p) {
    const gained = this.lastGold === null ? p.gold : Math.max(0, p.gold - this.lastGold);
    this.defBank = Math.min(p.gold, this.cap, this.defBank + gained * this.share);
    this.lastGold = p.gold;
  }
  // What the hands do next, or null: the race, a sold tower's replacement, the walls, the defence from its bank, the
  // shrines, the sends from the rest. After a few defence orders in a row a send gets its turn (unless creeps are
  // walking out of its area), so the round's lumber is used while the defence has a lot to buy.
  nextPress(p) {
    const m = this.m, cfg = this.cfg;
    if (!p.race) return m.time >= R.pick.from ? this.pickRace() : null;
    this.credit(p);
    let x = this.pending ? this.finishReplace(p) : null;
    if (x) return this.charged(x);
    const wall = this.myTowers().length < cfg.walls ? this.wallUnit(p) : null;
    if (wall && p.gold >= wall.cost && (x = this.buildAt(wall.id, this.plan))) return this.charged(x);
    if (this.inRow >= 3 && !this.urgent && (x = this.nextSend(p))) return x;
    if ((x = this.defend(p))) return this.charged(x);
    if (cfg.shrine && (x = this.shrines(p))) return x;
    return this.nextSend(p);
  }
  nextSend(p) {
    const it = this.pickSend(p, p.gold - this.defBank);
    return it && { op: { type: 'send', unit: it.id }, ok: () => !this.m.whyNotSend(this.slot, it.id),
      done: (r) => { this.inRow = 0; if (r.ok) { this.stats.sent++; if (it.kind === 'boss') this.stats.bosses++; } } };
  }
  // Its race: the one it was given if the shrines offer it, else a seeded one they offer.
  pickRace() {
    const m = this.m, taken = (r) => !onShrine(m, this.slot, r);
    let race = this.race && raceOf(this.race) && !taken(this.race) ? this.race : null;
    if (!race) { const free = TTW_READY_RACES.filter(r => !taken(r)); race = free.length ? free[Math.floor(this.rng() * free.length)] : null; }
    return race && { op: { type: 'pick', race }, ok: () => !taken(race) };
  }
  // The most the defence keeps: twice its dearest next step (a tower or a research); more would only hold back sends.
  bankCap(p) {
    let most = 0;
    const race = this.raceDef();
    for (const id of race.units) most = Math.max(most, towerDef(id, p.have).cost);
    if (this.cfg.plan) for (const id of race.researches) {
      const lv = (p.techs[id] || 0) + 1, c = researchCost(id, lv);
      if (c && lv <= c.levels) most = Math.max(most, c.gold);
    }
    return 2 * most;
  }
  // A defence order: what it costs comes out of the defence's bank.
  charged(x) {
    const done = x.done;
    x.done = (r) => { this.inRow++; if (r.ok) this.defBank = Math.max(0, this.defBank - this.spent); if (done) done(r); };
    return x;
  }
  // The other team's towers: their damage per second by attack type (what a send has to walk through).
  // Also how full their defence is: their towers' worth against the most their food allows.
  readFoes() {
    const m = this.m, by = new Map(), dearest = Math.max(...this.raceDef().towers.map(id => towerDef(id).cost));
    let worth = 0, most = 0;
    for (const t of m.fields[3 - this.team].towers) {
      const d = t.def;
      if (d.noAttack || !(d.cooldown > 0)) continue;
      by.set(d.attackType, (by.get(d.attackType) || 0) + avgDamage(d) / d.cooldown);
      worth += d.registeredCost;
    }
    for (const q of m.ring) if (m.players[q].team !== this.team && m.players[q].playing) most += m.foodCap(q) * dearest;
    this.foes = by; this.foesAt = m.time; this.foesFull = most > 0 ? worth / most : 0;
  }
  // The hit points a creep brings against the other team's towers: its life (and the life its mana shield adds) over
  // the share of their damage its armour lets through.
  toughness(d) {
    let s = 0, w = 0;
    for (const [atk, v] of this.foes) { s += v * typeFactor(atk, d.armorType, TTW_FIELD_RULES) * armorFactor(d.armor); w += v; }
    const through = w > 0 ? s / w : armorFactor(d.armor);
    const shield = d.manaShield && d.mana ? d.mana.max * d.manaShield.perMana : 0;
    return (d.hp + shield) / Math.max(0.01, through);
  }
  // The send worth most: the income it adds per lumber (the round's limit), then per gold, within the budget; (insane)
  // once the other team's defence is full, the hit points it brings against it.
  pickSend(p, budget) {
    const m = this.m, cfg = this.cfg;
    const roundLeft = m.nextRound / TPS - m.time;
    let best = null, bs = -1;
    if (cfg.pressure > 0 && (!this.foes || m.time - this.foesAt > 10)) this.readFoes();
    const late = cfg.pressure > 0 && this.foesFull >= cfg.pressure;
    for (const it of m.shop(this.slot)) {
      if (it.stock < 1 || it.gold > budget || it.gold > p.gold || it.limit > p.lumber) continue;
      if (it.kind === 'boss' && !(cfg.boss && p.lumber >= it.limit && roundLeft < 4)) continue;
      // (late: for what it uses of the round's gold budget and lumber, whichever binds)
      const s = late ? this.toughness(it.def) / Math.max(it.gold / Math.max(1, budget), it.limit / Math.max(1, p.lumber)) + it.def.income * 1e-9
        : it.def.income / it.limit + it.def.income / it.gold * 1e-3;
      if (s > bs) { bs = s; best = it; }
    }
    return best;
  }
  shrines(p) {
    const m = this.m;
    const next = TTW_SHRINES.creep.levels[p.shrine.creep];
    if (next && !p.upgrading.creep && p.shrine.creep === 1 && p.income > 1800 && p.gold - this.defBank >= next.gold + 500) {
      return { op: { type: 'upgradeShrine', shrine: 'creep' }, done: (r) => { if (r.ok) this.stats.shrine++; } };
    }
    const nb = TTW_SHRINES.boss.levels[p.shrine.boss];
    if (nb && !p.upgrading.boss && nb.requires.every(q => m.round >= q.round) && p.gold - this.defBank >= nb.gold * 3) {
      return { op: { type: 'upgradeShrine', shrine: 'boss' }, done: (r) => { if (r.ok) this.stats.shrine++; } };
    }
    return null;
  }
  // The next defence order: the population building, a step of the race tree (normal and up) or a tower (easy), a
  // replacement. Null (or false) when there is none.
  defend(p) {
    const m = this.m, cfg = this.cfg;
    const mine = this.myTowers();
    const foodLeft = m.foodCap(this.slot) - m.foodUsed(this.slot);
    const bank = Math.min(p.gold, this.defBank);
    const pop = cfg.plan ? this.popUnit() : null;
    if (pop && !mine.some(t => t.def.id === pop.id) && mine.length >= cfg.walls && bank >= pop.cost && foodLeft < 6) {
      const x = this.buildAt(pop.id, this.spotsAll());
      if (x) return x;
    }
    const towers = this.buildable(p).filter(d => !d.noAttack);
    // past half its food a new tower must be worth more than its towers' average (it saves for one meanwhile)
    const attackers = mine.filter(t => !t.def.noAttack);
    const avg = attackers.length ? attackers.reduce((s, t) => s + t.def.registeredCost, 0) / attackers.length : 0;
    const dearest = Math.max(0, ...towers.map(x => x.cost));
    const cap = m.foodCap(this.slot);
    const least = cfg.grow && !this.urgent && m.foodUsed(this.slot) >= cap / 2 ? Math.min(dearest, cfg.grow * avg) : 0;
    if (cfg.plan) { const r = this.step(p, mine, foodLeft, bank, least); if (r !== null) return r; }
    else if (foodLeft >= 1) {
      const d = this.bestTower(towers, bank, foodLeft <= 10);
      if (!d || d.cost < least) return false;
      return this.buildAt(d.id, this.spotsAll());
    }
    if (foodLeft >= 1 || !cfg.replace || this.pending) return false;
    // full food: sell the weakest for a stronger one on its tile
    let weak = null;
    for (const t of mine) if (!t.def.noAttack && !t.building && t.def.sellable && !this.keeps(t, mine) && (!weak || t.def.registeredCost < weak.def.registeredCost)) weak = t;
    if (!weak) return false;
    const refund = Math.floor(weak.sellValue);
    const d = this.bestTower(towers.filter(x => x.cost >= Math.max(least, REPLACE_RATIO * weak.def.registeredCost)), bank + refund, true);
    if (!d) return false;
    return this.sellFor(weak, d.id);
  }
  // Sells tower t; `unit` goes on its tile once it is gone (finishReplace).
  sellFor(t, unit) {
    return { op: { type: 'sell', tower: t.id }, ok: () => !this.pending && !t.removed && !this.m.players[this.slot].sales.some(x => x.tower === t), done: (r) => {
      if (!r.ok) return;
      this.pending = { tile: [t.c + this.f.C0, t.r + this.f.R0], unit, at: this.m.time };
      this.stats.sold++;
    } };
  }
  upgradeTo(t, unit) {
    return { op: { type: 'upgrade', tower: t.id, unit }, ok: () => { const p = this.m.players[this.slot]; return !t.removed && !t.building && !this.missing(p, unit).length && p.gold >= towerDef(unit, p.have).cost; } };
  }
  // The race tree by value per gold (see the header): the steps it could take now or by building what they need
  // first, each worth what it adds to the defence. The order for the best it can pay for, false (it waits), or null
  // (no step at all: full food, the caller may replace a tower).
  step(p, mine, foodLeft, bank, least) {
    const m = this.m, race = this.raceDef(), have = p.have;
    const cur = new Map();
    let team = 0;
    for (const t of mine) {
      const rate = t.bonus ? t.bonus.atkSpeed || 0 : 0;
      const w = this.worth(t.def, 0, rate);
      cur.set(t, w); team += w;
    }
    // what the defence gains from tech `extra` ({ id: level }): every tower's variant against its current def
    const gainOf = (extra, techs = null) => {
      const h = { ...have, ...extra };
      let g = 0;
      for (const t of mine) {
        if (t.def.block || !Object.keys(extra).some(k => t.def.techKeys.includes(k) || (TTW_RESEARCHES[k] && TTW_RESEARCHES[k].affects.includes(t.def.id)))) continue;
        const rate = techs ? (researchBonus(t.def.id, techs) || { atkSpeed: 0 }).atkSpeed : (t.bonus ? t.bonus.atkSpeed || 0 : 0);
        g += this.worth(towerDef(t.def.id, h), team, rate) - cur.get(t);
      }
      return g;
    };
    const cands = [];
    const add = (cost, gain, act) => { if (gain > 0 && cost > 0) cands.push({ cost, gain, r: gain / cost, act }); };
    const spots = () => this.spotsAll();
    const limitOk = (id) => { const d = towerDef(id); return !d.buildLimit || mine.filter(t => t.def.id === id).length < d.buildLimit; };
    // the weakest attacking tower it may sell (a replacement's or a requirement's room at full food)
    let weak = null;
    if (this.cfg.replace && !this.pending) for (const t of mine) {
      if (!t.def.noAttack && !t.building && t.def.sellable && !p.sales.some(x => x.tower === t) && !this.keeps(t, mine) && (!weak || cur.get(t) < cur.get(weak))) weak = t;
    }
    // builds unit k: on a free tile, or at full food on the weakest tower's tile once it is sold
    const place = (k) => {
      if (foodLeft >= (towerDef(k).food || 0)) return this.buildAt(k, spots());
      return weak ? this.sellFor(weak, k) : null;
    };
    const roomFor = (n) => foodLeft >= n || !!weak;
    // the units something needs: their cost and the first step toward them (a build; the upgrade of a finished tower
    // when the unit is only an upgrade, or else the build of its chain's root: the Centaur Hunter from a Ranger), null
    // if it cannot get them
    const reqCost = (list, depth = 0) => {
      let c = 0, first = null;
      for (const k of list) {
        const raw = TTW_RACE_UNITS[k];
        if (!raw || !race.units.includes(k) || !limitOk(k) || depth > 3) return null;
        const miss = this.missing(p, k);
        if (miss.length) { const q = reqCost(miss, depth + 1); if (!q) return null; c += q.cost; first ??= q.first; }
        c += towerDef(k, have).cost;
        if (raw.how.includes('build')) { first ??= () => place(k); continue; }
        const t = mine.find(x => !x.building && x.def.upgrades && x.def.upgrades.includes(k) && !p.sales.some(y => y.tower === x));
        if (t) { first ??= () => this.upgradeTo(t, k); continue; }
        const q = raw.from.length ? reqCost([raw.from[0]], depth + 1) : null;
        if (!q) return null;
        c += q.cost; first ??= q.first;
      }
      return { cost: c, first };
    };
    // towers and buildings
    for (const id of race.units) {
      const raw = TTW_RACE_UNITS[id];
      if (!raw.how.includes('build') || !limitOk(id)) continue;
      const d = towerDef(id, have), miss = this.missing(p, id);
      if (!d.noAttack && d.cost < least) continue;
      const own = this.worth(d, team) + gainOf({ [id]: 1 });
      if (!miss.length) { if (foodLeft >= (d.food || 0)) add(d.cost, own, () => this.buildAt(id, spots())); continue; }
      const q = reqCost(miss);
      if (q && roomFor((d.food || 0) + miss.length)) add(d.cost + q.cost, own, q.first);
    }
    // upgrades
    for (const t of mine) {
      if (t.building || t.def.block || !t.def.upgrades || !t.def.upgrades.length || p.sales.some(x => x.tower === t)) continue;
      for (const y of t.def.upgrades) {
        if (!race.units.includes(y) || !limitOk(y)) continue;
        const d = towerDef(y, have), miss = this.missing(p, y);
        const gain = this.worth(d, team, t.bonus ? t.bonus.atkSpeed || 0 : 0) - cur.get(t) + gainOf({ [y]: 1 });
        if (!miss.length) add(d.cost, gain, () => this.upgradeTo(t, y));
        else { const q = reqCost(miss); if (q && roomFor(miss.length)) add(d.cost + q.cost, gain, q.first); }
      }
    }
    // at full food: selling the weakest attacking tower for a stronger one on its tile, for the cost less the refund
    if (foodLeft < 1 && weak) {
      {
        const refund = Math.floor(weak.sellValue);
        // a tower it can build there, valued as the best of its upgrade chain it can reach (an upgrade costs no food)
        const chain = (id, cost, depth, root) => {
          const d = towerDef(id, have), total = cost + d.cost;
          if (!d.noAttack && total >= Math.max(least, REPLACE_RATIO * weak.def.registeredCost)) {
            add(Math.max(1, total - refund), this.worth(d, team) - cur.get(weak), () => (p.gold < towerDef(root, have).cost - refund ? null : this.sellFor(weak, root)));
          }
          if (depth < 4) for (const y of d.upgrades || []) if (race.units.includes(y) && limitOk(y) && !this.missing(p, y).length) chain(y, total, depth + 1, root);
        };
        for (const id of race.units) {
          const raw = TTW_RACE_UNITS[id];
          if (raw.how.includes('build') && limitOk(id) && !this.missing(p, id).length) chain(id, 0, 0, id);
        }
      }
    }
    // researches, at a finished building that offers them
    if (!p.research) for (const id of race.researches) {
      const R = TTW_RESEARCHES[id], lv = (p.techs[id] || 0) + 1, c = researchCost(id, lv);
      if (!c || lv > c.levels || (R.requires || []).some(k => !(have[k] > 0))) continue;
      if (!R.researchedAt.includes('h019') && !mine.some(t => !t.building && R.researchedAt.includes(t.def.id))) continue;
      const techs = { ...p.techs, [id]: lv };
      add(c.gold, gainOf({ [id]: lv }, techs), () => ({ op: { type: 'research', id }, ok: () => p.gold >= c.gold && !p.research, done: (r) => { if (r.ok) this.stats.researched++; } }));
    }
    if (!cands.length) return null;
    // value per gold while food is left; at full food the food binds, so the most value a step adds
    const key = foodLeft < 1 ? (c) => c.gain : (c) => c.r;
    cands.sort((a, b) => key(b) - key(a) || a.cost - b.cost);
    const best = cands[0], can = cands.find(c => c.cost <= bank);
    if (!can) return false;
    if (this.cfg.save && can !== best && key(best) > this.cfg.save * key(can) && !this.urgent && best.cost <= this.bankCap(p)) return false;
    return can.act() || false;
  }
  // The strongest tower it can pay for: the most worth for its cost among the two dearest it can afford (easy: the
  // dearest).
  bestTower(list, gold, short = false) {
    const ok = list.filter(d => d.cost <= gold).sort((a, b) => b.cost - a.cost);
    if (!ok.length) return null;
    if (!this.cfg.armour || short) return ok[0];
    const top = ok.slice(0, 2);
    return top.reduce((a, b) => (this.worth(b) / b.cost * Math.sqrt(b.cost) > this.worth(a) / a.cost * Math.sqrt(a.cost) ? b : a));
  }
  finishReplace(p) {
    const P = this.pending;
    const [c, r] = P.tile, [lc, lr] = this.f.localOf(c, r);
    const late = this.m.time - P.at > 60;
    if (this.f.towerAt(lc, lr) || p.gold < towerDef(P.unit, p.have).cost || this.m.whyNotBuild(this.slot, P.unit, c, r)) { if (late) this.pending = null; return null; }   // still selling, or not yet possible
    return { op: { type: 'build', unit: P.unit, c, r }, ok: () => !this.m.whyNotBuild(this.slot, P.unit, c, r), done: (x) => {
      if (x.ok) this.stats.built++;
      if (x.ok || late) this.pending = null;
    } };
  }
  // Every build tile of its area: the plan's first, then the rest in a seeded random order (a dragon's 700 to 1,200 range
  // covers most of an area from anywhere in it).
  spotsAll() {
    if (!this.extra) {
      const f = this.f, set = new Set(this.plan.map(([c, r]) => c + ',' + r)), rest = [];
      for (let lr = 0; lr < f.rows; lr++) for (let lc = 0; lc < f.cols; lc++) {
        if (!f.isBuildable(lc, lr) || f.areaOfTile(lc, lr) !== this.area) continue;
        const c = lc + f.C0, r = lr + f.R0;
        if (set.has(c + ',' + r)) continue;
        rest.push({ c, r, k: this.rng() });
      }
      rest.sort((a, b) => a.k - b.k);
      this.extra = this.plan.concat(rest.map(o => [o.c, o.r]));
    }
    return this.extra;
  }
  // The build of `unit` on the first tile of `tiles` that is free, buildable for it and keeps every way open; null if none.
  buildAt(unit, tiles) {
    const m = this.m, f = this.f;
    for (const [c, r] of tiles) {
      const [lc, lr] = f.localOf(c, r);
      if (!f.isBuildable(lc, lr) || f.towerAt(lc, lr) || f.areaOfTile(lc, lr) !== this.area) continue;
      const k = c * 1000 + r;
      if ((this.refusedAt.get(k) || -1) > m.time) continue;
      if (f.creepOn(lc, lr)) { this.refusedAt.set(k, m.time + 2); continue; }
      if (!f.wayOpenWith(lc, lr)) { this.refusedAt.set(k, m.time + 30); continue; }
      const why = m.whyNotBuild(this.slot, unit, c, r);
      if (why) return null;   // nothing to do with the tile: gold, food, a requirement
      return { op: { type: 'build', unit, c, r }, ok: () => !m.whyNotBuild(this.slot, unit, c, r) && f.wayOpenWith(lc, lr),
        done: (res) => { if (res.ok) this.stats.built++; else this.refusedAt.set(k, m.time + 5); } };
    }
    return null;
  }
}
