// A Tropical Tower Wars match (docs/PLAN-maps.md, Phases 7 and 8; docs/SPEC-ttw.md): two fixed teams of three on one island,
// slots 1-3 (WC3 players 0-2, the north) against slots 4-6 (the south). Each team defends its half (src/ttw/field.js
// TtwField) and has 30 shared lives; its sends spawn in the enemy's river as a left and a right copy, walk a column
// and the middle area and board the enemy's ship, which costs that team a life. Every rule and number comes from the
// generated data (src/data/ttw.js TTW_RULES, TTW_START, TTW_SHRINES; src/data/ttw_defs.js); docs/SPEC-ttw.md section
// 17b lists the adaptations.
//
//   const m = new TtwMatch({ slots: [{ slot: 1, kind: 'bot' }, ..., { slot: 6, kind: 'bot' }], seed: 7 });
//   m.command(1, { type: 'pick', race: 'Dragonlord' });            // from 15 s, 5 gold, a race once a game (src/ttw/races.js)
//   m.command(1, { type: 'build', unit: 'h028', c: 20, r: 70 });  // island tiles (TTW_TERRAIN c, r)
//   m.command(1, { type: 'sell', tower: id }); m.command(1, { type: 'cancel', tower: id });   // cancel: a sale or a build
//   m.command(1, { type: 'send', unit: 'u01W' });                 // a creep or a boss from the player's shrines
//   m.command(1, { type: 'upgradeShrine', shrine: 'creep' | 'boss' });
//   m.command(1, { type: 'upgrade', tower: id, unit: 'h02C' });   // cancel it with 'cancel'
//   m.command(1, { type: 'research', id: 'R012' });
//   m.command(1, { type: 'chat', text: '-or' });                  // also the mode line ('-slds') from slot 1 in the first 15 s,
//                                                                 // -random, -repick and -swap
//   m.command(1, { type: 'swapPick', race: 'ThePure' });          // a race from the team's swap pool, while awaiting a swap
//   m.command(1, { type: 'vault', spell: 'torrent' });            // the Tropical Vault (src/ttw/vault.js)
//   m.command(1, { type: 'moveBuilder', c: 20, r: 70 });          // the builder walks (Expose Weakness centres on it)
//   m.command(1, { type: 'chat', text: '-gg 50', select: 2 });    // trading and -share (src/ttw/trade.js); select: the
//                                                                 // owner's slot of the speaker's selected unit
//   m.command(2, { type: 'sell', tower: id, as: 1 });             // a command for an owner who granted control (-share)
//   m.step(dt);
//
// options: { modes: ['sl', 'ds', 'xf', 'uf', ...] (the mode line, as if typed at once), sameRace (tests only: several
// slots may pick one race; the map lets a race be picked once), training (force or forbid training mode) }.
// Events: m.events (message, round, send, board, explode, lives, firstLeak, income, pick, unpick, build, upgrade, built,
// sold, research, shrine, left, over, chat); m.fields[team].events (spawn, death, shot, impact, creepAttack, explode, expire, remove ...).
import { MatchBase, TPS, STEP, ticksOf } from '../match_base.js?v=81e39cbc57a8';
import { mulberry32 } from '../rng.js?v=81e39cbc57a8';
import { TTW_RULES, TTW_START, TTW_SHRINES, TTW_MAP, TTW_AREAS, TTW_CONSTANTS } from '../data/ttw.js?v=81e39cbc57a8';
import { TTW_BLOCK_DEF, creepDef, raceOf, towerDef, researchBonus, researchCost, builderFood } from '../data/ttw_defs.js?v=81e39cbc57a8';
import { TTW_RACE_UNITS, TTW_RESEARCHES } from '../data/ttw_races.js?v=81e39cbc57a8';
import { TtwField } from './field.js?v=81e39cbc57a8';
import * as Races from './races.js?v=81e39cbc57a8';
import * as Vault from './vault.js?v=81e39cbc57a8';
import { tradeChat, setControl } from './trade.js?v=81e39cbc57a8';

export { TPS, STEP };
const R = TTW_RULES, S = TTW_START;
const fail = (why) => ({ ok: false, why });
const MAX_GRACE = 60;
const GOLD_CAP = R.engine.resourceCap;  // WC3's resource cap (docs/SPEC-ttw.md section 6)
export const SLOTS = 6;
// The commands a granted control (-share) lets a teammate give for the owner: the owner's units' orders.
const CONTROLLED = new Set(['build', 'upgrade', 'sell', 'cancel', 'send', 'upgradeShrine', 'research', 'vault', 'moveBuilder']);
export const teamOf = (slot) => TTW_MAP.players[slot - 1].team;
// A field's seeded generator, one per half (the match's own drives the match's rolls).
export const fieldSeed = (seed, team) => (Math.imul(seed >>> 0, 2654435761) ^ Math.imul(team, 40503)) >>> 0;

export class TtwMatch extends MatchBase {
  constructor({ slots = [], seed = 1, rng = null, options = {}, map = 'ttw' } = {}) {
    if (map !== undefined && map !== 'ttw') throw new Error('Tropical Tower Wars is played on its own map, not ' + map);
    super({ seed, rng, prep: 0 });
    this.map = 'ttw';
    this.rules = 'ttw';
    const o = options && typeof options === 'object' ? options : {};
    this.options = { map: 'ttw', rules: 'ttw', modes: Array.isArray(o.modes) ? o.modes.filter(m => Object.hasOwn(R.modes.codes, m)) : [],
      sameRace: !!o.sameRace, training: typeof o.training === 'boolean' ? o.training : null };
    this.ids = { next: 1 };
    const list = slots.map(s => (typeof s === 'number' ? { slot: s } : s)).sort((a, b) => a.slot - b.slot);
    for (const s of list) {
      if (!Number.isInteger(s.slot) || s.slot < 1 || s.slot > SLOTS) throw new Error(`Tropical Tower Wars has room for ${SLOTS} players (slot ${s.slot})`);
      if (this.players[s.slot]) throw new Error('slot used twice: ' + s.slot);
      const P = TTW_MAP.players[s.slot - 1];
      this.players[s.slot] = {
        slot: s.slot, team: P.team, area: P.player, name: s.name || P.color, color: P.color, kind: s.kind || 'human', difficulty: s.difficulty ?? null,
        gold: S.gold, lumber: S.lumber, income: S.income, playing: true,
        race: null, builder: null, foodBonus: 0, built: false, repicked: false, swapped: false, awaitingSwap: false, hidden: false, have: {},
        shrineOff: new Set(), shrineNone: false, affectShrine: false,
        shrine: { creep: S.shrineLevel, boss: S.bossShrineLevel }, shrineAt: { creep: 0, boss: 0 }, shrineEpoch: { creep: 0, boss: 0 },
        upgrading: { creep: null, boss: null }, techs: {}, research: null, stock: new Map(), sales: [],
        opened: false, lastArea: P.player, sends: 0, generator: 0, kills: 0, value: 0,
        leaks: 0, creepTimes: [], creepTime: 0,   // the end board's statistics (leftArea)
        vault: { reveal: 0, rain: 0, torrent: 0, serenity: 0, sweep: 0 }, builderAt: P.start.slice(), control: new Set(),
        alive: true, left: false, leftAt: null, graceTicks: 0, kicked: false,
      };
    }
    this.ring = list.map(s => s.slot);
    this.teams = {};
    for (const t of [1, 2]) this.teams[t] = { team: t, name: TTW_MAP.teams[t].name, lives: S.lives, leaked: false, lost: false };
    this.building = [];   // towers under construction or upgrade (src/ttw/races.js finishBuilding)
    this.swapPool = { 1: [null, null, null], 2: [null, null, null] };
    this.raceUsed = new Set();   // BuilderType.used per race (src/ttw/races.js raceTaken)
    this.fields = {};
    for (const t of [1, 2]) this.fields[t] = new TtwField({ team: t, match: this, rng: mulberry32(fieldSeed(seed, t)), ids: this.ids });
    this.lanes = this.fields;
    this.round = 0;
    this.nextRound = ticksOf(R.round.firstAt);
    this.nextMoney = ticksOf(R.moneyGenerator.every);
    this.antiStuck = [];
    this.areaSell = {};   // area (player id) -> { time, decayAt }
    for (const a of TTW_AREAS) this.areaSell[a.player] = { time: R.sell.time.base, decayAt: null };
    this.modesSet = false;
    this.builderGiven = false; this.randomGone = false; this.repickGone = false;   // the mode triggers' state
    this.torrents = [];   // Arctic Torrents under way (src/ttw/vault.js)
    this.revealUntil = { 1: 0, 2: 0 };
    // training mode: exactly one slot playing, and it is a person (TTW_RULES.sending.training)
    const humans = this.ring.filter(s => this.players[s].kind === 'human');
    this.training = this.options.training ?? (this.ring.length === 1 && humans.length === 1);
    // the short-handed start (TTW_START.shortHanded): the short team's three slots get gold and food
    const n1 = this.playingIn(1).length, n2 = this.playingIn(2).length;
    for (const sh of S.shortHanded) if (sh.team1 === n1 && sh.team2 === n2) {
      for (const s of this.ring) { const p = this.players[s]; if (p.team === sh.bonusTo) { p.gold += sh.gold; p.foodBonus += sh.food; } }
    }
    if (this.training) for (const s of this.ring) this.players[s].lumber = R.sending.training.lumberAtStart;
    if (this.options.modes.length) { const c = this.options.modes; this.options.modes = []; this.applyModes(c, null); }
    this.checked = false;
    this.ranking = null;
  }

  // ---------- queries ----------
  playingIn(team) { return this.ring.filter(s => this.players[s].team === team && this.players[s].playing); }
  field(team) { return this.fields[team] || null; }
  capGold(g) { return Math.min(GOLD_CAP, g); }
  exposers(team) { return Vault.exposers(this, team); }
  fieldOf(slot) { const p = this.player(slot); return p ? this.fields[p.team] : null; }
  towersOf(slot) { const p = this.player(slot); return p ? this.fields[p.team].towers.filter(t => t.owner === slot) : []; }
  towerOf(slot, ref) { const p = this.player(slot); if (!p) return null; return this.fields[p.team].towers.find(t => (t === ref || t.id === ref) && t.owner === slot) || null; }
  foodUsed(slot) { let n = 0; for (const t of this.towersOf(slot)) n += t.def.food || 0; return n; }
  foodCap(slot) {
    const p = this.player(slot);
    if (!p) return 0;
    let cap = p.foodBonus + (p.race ? builderFood(raceOf(p.race)) : 0);
    for (const t of this.towersOf(slot)) if (!t.building && t.def.foodMade && !t.def.block) cap += t.def.foodMade;
    return Math.min(S.food.ceiling, cap);
  }
  // What a player's shrines sell now: [{ id, def, kind, stock, gold, limit }].
  shop(slot) {
    const p = this.player(slot);
    if (!p) return [];
    const out = [];
    for (const kind of ['creep', 'boss']) {
      for (const id of this.sells(p, kind)) {
        const def = creepDef(id);
        out.push({ id, def, kind, stock: this.stockNow(p, def, kind), gold: def.gold, limit: def.limit });
      }
    }
    return out;
  }
  // What a player's creep or boss shrine sells now; in training mode the training shrine's units too (its own stock,
  // counted from the start: the training shrines are never upgraded).
  sells(p, kind) {
    const L = TTW_SHRINES[kind].levels[p.shrine[kind] - 1].sells;
    return this.training ? [...L, ...R.sending.training.shrines[kind].sells] : L;
  }
  // The shrine ('creep' or 'boss') that sells p the unit now, or null. The list decides, not the unit's boss flag: the
  // Creep Shrine sells the Atmodoz Arachnid, which the script flags as a boss (war3map.j 21538).
  soldBy(p, unit) { return ['creep', 'boss'].find(kind => this.sells(p, kind).includes(unit)) || null; }
  // The shop stock of a sendable unit for player p (WC3 shop rules, docs/SPEC-ttw.md section 7, Stock): the start delay
  // counts from the shrine's (re)creation; then the stock is `initial` (0) and grows by one every replenish interval up
  // to the maximum; a purchase below the maximum keeps the running interval, one at the maximum starts it.
  stockNow(p, def, kind) {
    let s = p.stock.get(def.id);
    const train = def.kind === 'training', epoch = train ? 0 : p.shrineEpoch[kind];
    if (!s || s.epoch !== epoch) {
      s = { epoch, openAt: (train ? 0 : p.shrineAt[kind]) + def.stock.start, open: false, count: 0, next: null };
      p.stock.set(def.id, s);
    }
    const now = this.time + 1e-9, max = def.stock.max, every = def.stock.replenish;
    if (!s.open) {
      if (now < s.openAt) return 0;
      s.open = true; s.count = def.stock.initial ?? 0; s.next = s.count < max ? s.openAt + every : null;
    }
    while (s.next !== null && now >= s.next) { s.count++; s.next = s.count < max ? s.next + every : null; }
    return s.count;
  }
  areaOpen(area) {
    const slot = area + 1, p = this.player(slot);
    return !p || !p.playing || p.opened;
  }
  scoreboard() {
    return {
      round: this.round, time: this.time, training: this.training,
      teams: [1, 2].map(t => ({ team: t, name: this.teams[t].name, lives: this.teams[t].lives, leaked: this.teams[t].leaked, lost: this.teams[t].lost })),
      players: this.ring.map(s => {
        const p = this.players[s];
        return { slot: s, team: p.team, name: p.name, color: p.color, race: p.race, gold: p.gold, lumber: p.lumber, income: p.income,
          sends: p.sends, kills: p.kills, value: p.value, leaks: p.leaks, creepTime: p.creepTime, food: this.foodUsed(s), foodCap: this.foodCap(s), playing: p.playing, left: p.left,
          shrine: { ...p.shrine } };
      }),
    };
  }

  // ---------- commands ----------
  command(slot, op) {
    const p = this.player(slot);
    if (!p) return fail('No such player.');
    if (!op || typeof op !== 'object') return fail('Bad command.');
    if (this.phase === 'over') return fail('The game is over.');
    if (op.type === 'chat') return this.chat(slot, op);
    if (p.left || !p.playing) return fail('You have already left.');
    if (op.as !== undefined && op.as !== slot) {
      // shared control (src/ttw/trade.js): the owner's command, paid by the owner; a leaver's units can only be sold
      const o = this.player(op.as);
      if (!CONTROLLED.has(op.type) || !o || !o.control.has(slot)) return fail('You do not control those units.');
      if (!o.playing && op.type !== 'sell' && op.type !== 'cancel') return fail('You do not control those units.');
      return this.act(op.as, op);
    }
    return this.act(slot, op);
  }
  act(slot, op) {
    if (op.type === 'leave') {
      const grace = op.grace ?? 0;
      if (typeof grace !== 'number' || !(grace >= 0) || grace === Infinity) return fail('Bad grace.');
      if (!this.leave(slot, { grace: Math.min(grace, MAX_GRACE) })) return fail('You have already left.');
      return { ok: true, why: null };
    }
    switch (op.type) {
      case 'pick': return Races.pick(this, slot, op.race);
      case 'swapPick': return Races.swapPick(this, slot, op.race);
      case 'build': return this.build(slot, op);
      case 'upgrade': return Races.upgrade(this, slot, op.tower, op.unit);
      case 'sell': return this.sell(slot, op.tower);
      case 'cancel': return this.cancel(slot, op.tower);
      case 'send': return this.send(slot, op.unit);
      case 'upgradeShrine': return this.upgradeShrine(slot, op.shrine);
      case 'research': return this.research(slot, op.id);
      case 'vault': return Vault.cast(this, slot, op.spell);
      case 'moveBuilder': return Vault.moveBuilder(this, slot, op.c, op.r);
      default: return fail('Unknown command.');
    }
  }
  // The race commands (pick, -random, -repick, -swap, swapPick) and upgrades: src/ttw/races.js.
  whyNotBuild(slot, unit, c, r) {
    const p = this.players[slot];
    if (!p.race || p.hidden) return 'You have no builder.';
    const race = raceOf(p.race);
    if (!race.units.includes(unit) || !TTW_RACE_UNITS[unit].how.includes('build')) return 'Your builder cannot build that.';
    const def = towerDef(unit, p.have);
    if (!def) return 'Your builder cannot build that.';
    const req = Races.whyNotRequired(this, p, unit);
    if (req) return req;
    const f = this.fields[p.team];
    if (!Number.isInteger(c) || !Number.isInteger(r)) return "Can't build there.";
    const [lc, lr] = f.localOf(c, r);
    if (!f.isBuildable(lc, lr) || f.towerAt(lc, lr)) return "Can't build there.";
    if (f.creepOn(lc, lr)) return 'Something is in the way.';
    const area = f.areaOfTile(lc, lr);
    if (area !== p.area && !this.areaOpen(area)) return 'Entering this territory is not enabled!';
    if (p.gold < def.cost) return 'Not enough gold.';
    if ((def.lumber || 0) > p.lumber) return 'Not enough lumber.';
    if (def.food && this.foodUsed(slot) + def.food > this.foodCap(slot)) return 'Not enough food.';
    if (def.buildLimit && Races.countOf(this, slot, unit) >= def.buildLimit) return 'You cannot build more of these.';
    return null;
  }
  build(slot, op) {
    const why = this.whyNotBuild(slot, op.unit, op.c, op.r);
    if (why) return fail(why);
    const p = this.players[slot], f = this.fields[p.team], def = towerDef(op.unit, p.have);
    const [lc, lr] = f.localOf(op.c, op.r), area = f.areaOfTile(lc, lr);
    this.enterArea(p, area);
    p.builderAt = f.worldOf(lc + 0.5, lr + 0.5);   // the builder walks to the site
    p.gold -= def.cost; p.lumber -= def.lumber || 0;
    const t = f.makeTower(def, lc, lr, { owner: slot, building: def.buildTime, sellValue: def.registeredCost * R.sell.rate,
      bonus: researchBonus(def.id, p.techs) || undefined });
    f.place(t);
    if (t.building > 0) this.building.push(t);
    p.built = true; p.value += def.cost;
    this.emit({ type: 'build', slot, tower: t });
    return { ok: true, why: null, tower: t.id };
  }
  // A builder entering a playing teammate's opened area pays the entry (TTW_RULES.access.enter): once per visit.
  enterArea(p, area) {
    if (area === p.lastArea) return;
    const owner = this.player(area + 1);
    if (area !== p.area && owner && owner.playing && owner.opened) {
      p.income = Math.floor(p.income * R.access.enter.income);
      this.message(p.slot, `${Math.round((1 - R.access.enter.income) * 100)}% income lost upon entering!`);
    }
    p.lastArea = area;
  }
  // A finished tower's timed sale (TTW_RULES.sell): it lasts the sell time of the area it stands in.
  sell(slot, ref) {
    const p = this.players[slot], t = this.towerOf(slot, ref);
    if (!t) return fail('No such tower.');
    if (!t.def.sellable) return fail('That cannot be sold.');
    if (t.building > 0) return fail('It is still being built.');
    if (p.sales.some(s => s.tower === t)) return fail('It is already being sold.');
    const f = this.fields[p.team], A = this.areaSell[t.area];
    if (A && f.creepsIn(t.area) === 0) A.time = R.sell.time.base;
    const dur = A ? A.time : R.sell.time.base;
    p.sales.push({ tower: t, doneAt: this.ticks + ticksOf(dur) });
    return { ok: true, why: null, time: dur };
  }
  // Cancels a sale, or a construction (its cost back at the map's ConstructionRefundRate).
  cancel(slot, ref) {
    const p = this.players[slot], t = this.towerOf(slot, ref);
    if (!t) return fail('No such tower.');
    const k = p.sales.findIndex(s => s.tower === t);
    if (k >= 0) { p.sales.splice(k, 1); return { ok: true, why: null }; }
    if (t.building > 0 && t.fromId) { Races.cancelUpgrade(this, p, t); return { ok: true, why: null }; }
    if (t.building > 0) {
      this.fields[p.team].unplace(t);
      const rate = TTW_CONSTANTS.ConstructionRefundRate.value;
      p.gold += Math.floor(t.def.cost * rate); p.lumber += Math.floor((t.def.lumber || 0) * rate); p.value -= t.def.cost;
      return { ok: true, why: null };
    }
    return fail('Nothing to cancel.');
  }
  finishSale(p, sale) {
    const t = sale.tower, f = this.fields[p.team];
    if (t.removed) return;
    f.unplace(t);
    const gold = Math.floor(t.sellValue);
    p.gold = Math.min(GOLD_CAP, p.gold + gold);
    const A = this.areaSell[t.area];
    if (A && f.creepsIn(t.area) > 0) { A.time += R.sell.time.perSale; A.decayAt = this.ticks + ticksOf(R.sell.time.decayEvery); }
    this.emit({ type: 'sold', slot: p.slot, tower: t, gold });
    if (p.playing) Races.refreshTech(this, p);
    this.message(p.slot, `Received ${gold} gold for selling ${t.def.name}.`);
  }
  // A send (TTW_RULES.sending): the shrine must sell it and have one in stock; gold and lumber paid, income once, the
  // left and right copies (plus the short-handed and -ds extras) spawned in the enemy's river (training: its own).
  whyNotSend(slot, unit) {
    const p = this.players[slot], def = creepDef(unit);
    if (!def || def.kind === 'spawned') return 'No such unit.';
    const kind = this.soldBy(p, unit);
    if (!kind) return 'Your shrine does not sell that.';
    if (this.stockNow(p, def, kind) < 1) return 'None in stock.';
    if (p.gold < def.gold) return 'Not enough gold.';
    if (p.lumber < def.limit) return 'Not enough lumber.';
    return null;
  }
  send(slot, unit) {
    const why = this.whyNotSend(slot, unit);
    if (why) return fail(why);
    const p = this.players[slot], def = creepDef(unit);
    const s = p.stock.get(unit);
    if (s.count >= def.stock.max) s.next = this.time + def.stock.replenish;
    s.count--;
    p.gold -= def.gold; p.lumber -= def.limit;
    p.sends++;
    p.income += def.income;
    this.generatorCheck(p);
    const copies = this.copies(p.team);
    const target = this.training ? p.team : 3 - p.team, f = this.fields[target];
    const made = [];
    for (const side of ['left', 'right']) for (let k = 0; k < copies[side]; k++) {
      const c = f.spawn(def, side, slot);
      c.copyOf = made.length ? made[0].id : null;
      made.push(c);
    }
    // AntiStuck after 15 s, unless the bought unit runs at maximum speed (the self aura's buff B00T, tested at once);
    // one entry for the whole send: the script waits once and then tests the first unit only (runAntiStuck)
    const A = R.sending.antiStuck;
    if (!def.maxSpeed) this.antiStuck.push({ made, f, unit, at: this.ticks + ticksOf(A.after) });
    if (this.training) p.lumber = R.sending.training.limitAfterSend;
    this.emit({ type: 'send', slot, unit, copies: made.length, team: target });
    return { ok: true, why: null, copies: made.length };
  }
  // The copies a send of team `team` makes now (TTW_RULES.sending.copies): from the current playing counts.
  copies(team) {
    const C = R.sending.copies[team === 1 ? 'Build_Unit_Top' : 'Build_Unit_Bottom'];
    const mine = this.playingIn(team).length, theirs = this.playingIn(3 - team).length;
    const t1 = team === 1 ? mine : theirs, t2 = team === 1 ? theirs : mine;
    const sl = this.hasMode('sl'), ds = this.hasMode('ds');
    let left = C.left, right = sl ? 0 : C.right;
    for (const sh of C.shortHanded) if (sh.team1 === t1 && sh.team2 === t2) { left += sh.left; if (!sl) right += sh.right; }
    if (ds) { left += C.doubleSpawn.left; if (!sl) right += C.doubleSpawn.right; }
    return { left, right };
  }
  hasMode(code) { return this.options.modes.includes(code); }
  generatorCheck(p) {
    const lv = R.moneyGenerator.sends.filter(n => p.sends >= n).length;
    if (lv > p.generator) { p.generator = lv; this.emit({ type: 'generator', slot: p.slot, level: lv }); }
  }
  // A shrine upgrade (TTW_SHRINES): its gold and lumber, its round requirement, done after its time; the shrine is
  // re-created (the stock counts from then).
  upgradeShrine(slot, kind) {
    const p = this.players[slot];
    if (kind !== 'creep' && kind !== 'boss') return fail('No such shrine.');
    const L = TTW_SHRINES[kind].levels, next = L[p.shrine[kind]];
    if (!next) return fail('The shrine is at its last level.');
    if (p.upgrading[kind]) return fail('The shrine is already upgrading.');
    for (const q of next.requires) if (this.round < q.round) return fail(`Requires ${q.name}.`);
    if (p.gold < next.gold) return fail('Not enough gold.');
    if (p.lumber < next.lumber) return fail('Not enough lumber.');
    p.gold -= next.gold; p.lumber -= next.lumber;
    p.upgrading[kind] = { level: next.level, doneAt: this.ticks + ticksOf(next.upgradeTime || 0) };
    return { ok: true, why: null };
  }
  setShrine(p, kind, level) {
    p.shrine[kind] = level; p.shrineAt[kind] = this.time; p.shrineEpoch[kind]++;
    p.upgrading[kind] = null;
    this.emit({ type: 'shrine', slot: p.slot, kind, level });
  }
  // A research at one of the player's finished buildings that offers it (the vault: always): its next level.
  research(slot, id) {
    const p = this.players[slot], Rs = TTW_RESEARCHES[id];
    if (!Rs || !p.race || !raceOf(p.race).researches.includes(id)) return fail('No such research.');
    const lv = (p.techs[id] || 0) + 1;
    if (lv > Rs.levels) return fail('Already researched.');
    for (const k of Rs.requires || []) if (!(p.have[k] > 0)) return fail(`Requires ${TTW_RESEARCHES[k] ? TTW_RESEARCHES[k].name : TTW_RACE_UNITS[k] ? TTW_RACE_UNITS[k].name : k}.`);
    const at = Rs.researchedAt.includes('h019') || this.towersOf(slot).some(t => !t.building && Rs.researchedAt.includes(t.def.id));
    if (!at) return fail('You have no building that researches that.');
    if (p.research) return fail('Already researching.');
    const cost = researchCost(id, lv);
    if (p.gold < cost.gold) return fail('Not enough gold.');
    if (p.lumber < cost.lumber) return fail('Not enough lumber.');
    p.gold -= cost.gold; p.lumber -= cost.lumber; p.value += cost.gold;
    p.research = { id, level: lv, doneAt: this.ticks + ticksOf(cost.time) };
    return { ok: true, why: null };
  }
  finishResearch(p) {
    const { id, level } = p.research;
    p.research = null;
    p.techs[id] = level;
    Races.refreshTech(this, p, true);
    this.emit({ type: 'research', slot: p.slot, id, level });
  }
  // Chat: the mode line (the first 15 s), the race commands, trading and -share (src/ttw/trade.js), -or, the lists of
  // -income, -value and -ct; any other line
  // is said to everyone. Every trigger a line matches runs (the map's chat events are independent).
  chat(slot, op) {
    const text = typeof op.text === 'string' ? op.text.slice(0, 255) : '';
    if (!text) return fail('Nothing to say.');
    // select: the owner's slot of the speaker's first selected unit (0 neutral, 1-6 a player, 7-12 a creep player)
    if (op.select != null && !(Number.isInteger(op.select) && op.select >= 0 && op.select <= 12)) return fail('Bad select.');
    const p = this.players[slot], cmd = text.trim().toLowerCase();
    this.emit({ type: 'chat', slot, text });
    let out = { ok: true, why: null };
    // Trig_Mode_Set_Actions (war3map.j 9283-9293; who may set it: docs/SPEC-ttw.md open question 15): any line holding
    // "-", lower-cased, is parsed once if it ends in two spaces (anyone) and once more if Red (slot 1) said it; the
    // first line that sets a code closes the window
    if (!this.modesSet && !this.training && this.time < R.pick.modeWindow && text.includes('-')) {
      const low = text.toLowerCase(), runs = (low.endsWith('  ') ? 1 : 0) + (slot === 1 ? 1 : 0);
      for (let k = 0; k < runs; k++) {
        const codes = [];
        for (let i = 1; i < low.length; i += 2) { const c = low.slice(i, i + 2); if (Object.hasOwn(R.modes.codes, c)) codes.push(c); }
        if (this.applyModes(codes, slot)) out = { ok: true, why: null, modes: this.options.modes.slice() };
      }
    }
    if (p.playing) {
      const rc = Races.raceChat(this, slot, cmd);
      if (rc) return rc;
      const tc = tradeChat(this, slot, text, op.select);
      if (tc) return tc;
    }
    if (cmd === R.access.open.command && p.playing) {
      if (p.opened) { this.message(slot, 'You have already opened your region.'); return out; }
      p.opened = true; p.income = Math.floor(p.income * R.access.open.income);
      this.message(slot, `Region opened, ${Math.round((1 - R.access.open.income) * 100)}% income lost!`);
    }
    for (const [figure, L] of Object.entries(R.statLists)) if (L.commands.includes(cmd)) this.statList(slot, figure, L);
    return out;
  }
  // -income / -i, -value / -v, -creep time / -ct (TTW_RULES.statLists): to the speaker, every playing slot's figure in
  // slot order, a blank line between the teams; -income adds which team earns more together. One message of several
  // lines, so a screen shows the list whole; `rows`: the slot each line is about, 0 for none (the map writes its name in
  // its colour).
  statList(slot, figure, L) {
    const lines = [], rows = [];
    for (const t of [1, 2]) {
      if (t === 2) { lines.push(' '); rows.push(0); }
      for (const s of this.playingIn(t)) { lines.push(`${this.players[s].name}: ${this.players[s][figure]}`); rows.push(s); }
    }
    if (L.higher) {
      const [a, b] = [1, 2].map(t => this.playingIn(t).reduce((n, s) => n + this.players[s][figure], 0));
      lines.push(a === b ? L.same : this.teams[a > b ? 1 : 2].name + L.higher); rows.push(0);
    }
    this.emit({ type: 'message', to: slot, text: lines.join('\n'), duration: L.duration, rows });
  }
  // One run of parseModeString (war3map.j 9154-9281) and its FinalizeModes: the codes set their flags (-ar and -rm
  // exclude each other); when any flag is set the line "<name> has activated: <every set mode, in the map's order>" is
  // shown and the window closes. FinalizeModes runs every set mode's trigger: -ar / -rm only while no builder has been
  // given, -fs sight (the vaults lose Reveal), -xf / -uf food, -ds gold, -nt no trade (-sl is read by every send).
  // A line parsed twice runs them twice (the gold and food twice), as the map does. `by` null: the options at the start.
  applyModes(codes, by) {
    const C = R.modes.codes, set = new Set(this.options.modes);
    for (const c of codes) {
      if (c === 'rm' && set.has('ar')) continue;
      if (c === 'ar' && set.has('rm')) continue;
      set.add(c);
    }
    if (!set.size) return false;
    this.options.modes = Object.keys(C).filter(c => set.has(c));
    this.modesSet = true;
    if (by !== null) this.message(null, `${this.players[by].name} has activated: ${this.options.modes.map(c => C[c].name).join('/')}`);
    if (set.has('ar') && !this.builderGiven) Races.allRandom(this, C.ar.gold);
    if (set.has('rm') && !this.builderGiven) Races.mirror(this, C.rm.gold);
    for (const s of this.ring) {
      const p = this.players[s];
      if (set.has('xf')) p.foodBonus += C.xf.food;
      if (set.has('uf')) p.foodBonus += C.uf.food;
      if (set.has('ds')) p.gold += C.ds.gold;
    }
    return true;
  }

  // ---------- leaving ----------
  // Nobody leaves or comes back once the match is over (online: the result stands).
  leave(slot, opts) { return this.phase === 'over' ? false : super.leave(slot, opts); }
  rejoin(slot) { return this.phase === 'over' ? false : super.rejoin(slot); }
  // Once the grace is over the leaver stops playing (TTW_RULES.leavers): their towers become value-0 blocks that keep the
  // maze, the towers' sell values are split among the teammate slots (empty ones included, their share is lost), each
  // teammate slot gets +30 food, control is shared both ways with every teammate (they may sell the blocks, for the
  // leaver), the builder explodes (its race stays used: no BuilderUnit_remove), the shrines and the vault are gone, the
  // area opens, and a team with no playing slot loses (Check_All).
  drop(slot) {
    const p = this.players[slot];
    p.alive = false; p.gone = true; p.playing = false;
    if (this.phase === 'over') return;
    const f = this.fields[p.team];
    let gold = 0;
    for (const t of this.towersOf(slot)) {
      if (t.def.block) continue;
      // population buildings (At3c) are only paused: no gold, no block. Every other tower (an invulnerable one too)
      // adds its sell value and becomes a block (the else branch of Trig_Player_Leaves_Generic)
      if (t.def.population) continue;
      gold += Math.floor(t.sellValue);
      // TowerUnit_Replace: a finished block in its place, a construction or an upgrade under way included
      t.def = TTW_BLOCK_DEF; t.sellValue = 0; t.target = null; t.bonus = undefined; t.building = 0; t.fromId = null;
    }
    p.sales.length = 0;
    this.building = this.building.filter(t => t.owner !== slot || t.def.population);
    f.towersChanged();
    p.hidden = true; p.research = null; p.upgrading = { creep: null, boss: null };   // the builder and the buildings are gone
    const mates = TTW_MAP.teams[p.team].players.filter(x => x !== p.area).map(x => x + 1);
    for (const s of mates) { setControl(this, slot, s, true); setControl(this, s, slot, true); }
    const share = Math.floor(gold / mates.length);
    for (const s of mates) {
      const q = this.player(s);
      if (!q || !q.playing) continue;
      q.gold = Math.min(GOLD_CAP, q.gold + share); q.foodBonus += R.leavers.food;
      this.message(s, `You just recieved ${share} gold from ${p.name}.`);
      this.message(s, `You just recieved ${R.leavers.food} food from ${p.name}.`);
    }
    this.message(null, `${p.name} has fled the battlefield.`);
    this.checkAll();
  }
  // Check_All: a team with no playing slot loses (never in training).
  checkAll() {
    if (this.training || this.overAt !== null) return;
    for (const t of [1, 2]) if (this.playingIn(t).length === 0) { this.lose(t); return; }
  }

  // ---------- lives ----------
  // A creep walked out of `area` (player id) after `secs` whole seconds there (TTW_RULES.creepTime,
  // s__CreepUnit_LogCreepTime): the area's player's leak count and average creep time. Statistics only: no event, and
  // nothing of the match reads them.
  leftArea(area, secs) {
    const p = this.player(area + 1), C = R.creepTime;
    if (!p || !p.playing || this.overAt !== null) return;
    p.leaks++;
    p.creepTimes.unshift(secs - (C.middle.includes(area) ? C.lessMiddle : C.less));
    if (p.creepTimes.length > C.last) p.creepTimes.length = C.last;
    p.creepTime = Math.trunc(p.creepTimes.reduce((a, t) => a + t, 0) / p.creepTimes.length);
  }
  // A creep boarded the ship of the field's team (TTW_RULES.leak): a life, the Treasure Wagon, the first-leak bonus.
  boarded(f, c) {
    f.stats.boarded++;
    f.emit({ type: 'board', creep: c });
    if (this.training || this.overAt !== null) return;
    const T = this.teams[f.team];
    if (T.lives > 0) T.lives -= R.leak.lives;
    T.leaked = true;
    this.emit({ type: 'board', team: f.team, unit: c.def.id, sender: c.sender, lives: T.lives });
    if (c.def.onBoard && c.def.onBoard.senderLives) {
      const O = this.teams[3 - f.team];
      O.lives += c.def.onBoard.senderLives;
      this.emit({ type: 'lives', team: O.team, lives: O.lives, why: 'wagon' });
    }
    this.firstLeak(f.team, true);
    if (T.lives <= 0) { T.lives = 0; this.lose(f.team); }
  }
  // A blocked creep exploded in the field's half (TTW_RULES.block): a life (not in training) and the first-leak bonus,
  // no leaked flag. The towers it took are gone: their owners' tech is recomputed (a requirement may be among them).
  exploded(f, c, towers) {
    this.emit({ type: 'explode', team: f.team, unit: c.def.id, towers: towers.length });
    for (const s of new Set(towers.map(t => t.owner))) { const p = this.player(s); if (p && p.playing) Races.refreshTech(this, p); }
    if (this.training || this.overAt !== null) return;
    const T = this.teams[f.team];
    if (T.lives > 0) T.lives -= R.block.lives;
    this.firstLeak(f.team, false);
    if (T.lives <= 0) { T.lives = 0; this.lose(f.team); }
  }
  // The first-leak bonus (TTW_RULES.leak.firstLeakBonus): this team now at 29 and the other above 29. Boarding also
  // needs the other team never to have leaked (BoardTop/BoardBottom test TeamLeaked); a block explosion tests the lives
  // only (TTW_RULES.block.firstLeakBonus: no leaked flag is tested or set).
  firstLeak(team, leakedTest) {
    const T = this.teams[team], O = this.teams[3 - team], at = S.lives - 1;
    if (!(T.lives === at && O.lives > at && !(leakedTest && O.leaked))) return;
    const secs = Math.floor(this.time);
    const band = R.leak.firstLeakBonus.bands.find(b => (b.after === null || secs > b.after) && (b.before === null || secs < b.before));
    if (!band) return;
    for (const s of this.playingIn(O.team)) { const p = this.players[s]; p.income = Math.floor(p.income * band.factor); }
    this.emit({ type: 'firstLeak', team: O.team, factor: band.factor });
    this.message(null, `First Leak! All ${O.name} players get ${Math.round((band.factor - 1) * 100)}% bonus income!`);
  }
  // A creep died (not by boarding): the bounty to the killing tower's owner.
  killed(f, c) {
    if (!c.killer || c.exploded) return;
    const p = this.player(c.killer.owner);
    if (!p) return;
    p.kills++;
    const gold = Math.trunc((c.def.income + R.bounty.defaults.bonus) * R.bounty.defaults.factor);
    if (gold > 0) p.gold = Math.min(GOLD_CAP, p.gold + gold);
  }
  lose(team) {
    if (this.overAt !== null) return;
    this.teams[team].lost = true;
    this.winner = 3 - team;
    const W = this.teams[this.winner];
    this.message(null, `${W.name} won!`, 15);
    this.ranking = [{ team: this.winner, place: 1 }, { team, place: 2 }];
    this.emit({ type: 'won', team: this.winner, score: [this.teams[1].lives, this.teams[2].lives], round: this.round });
    this.overAt = this.ticks;
  }

  // ---------- the clock ----------
  tick() {
    super.tick();
    if (!this.checked) { this.checked = true; this.checkAll(); }
    for (const s of this.ring) {
      const p = this.players[s];
      if (p.left && !p.gone && this.ticks >= p.leftAt + p.graceTicks) this.drop(s);
      if (p.playing) {
        if (p.research && this.ticks >= p.research.doneAt) this.finishResearch(p);
        for (const kind of ['creep', 'boss']) { const u = p.upgrading[kind]; if (u && this.ticks >= u.doneAt) this.setShrine(p, kind, u.level); }
      }
      // a leaver's blocks sold by a teammate who controls them finish too (the gold goes to the leaver)
      if (p.sales.length) {
        const due = p.sales.filter(x => this.ticks >= x.doneAt);
        if (due.length) { p.sales = p.sales.filter(x => this.ticks < x.doneAt); for (const x of due) this.finishSale(p, x); }
      }
    }
    for (const a in this.areaSell) {
      const A = this.areaSell[a];
      if (A.decayAt !== null && this.ticks >= A.decayAt) {
        if (A.time > R.sell.time.min) A.time--;
        A.decayAt = A.time > R.sell.time.min ? this.ticks + ticksOf(R.sell.time.decayEvery) : null;
      }
    }
    if (this.ticks >= this.nextMoney) {
      this.nextMoney += ticksOf(R.moneyGenerator.every);
      for (const s of this.ring) { const p = this.players[s]; if (p.playing && p.generator) p.gold = Math.min(GOLD_CAP, p.gold + R.moneyGenerator.goldPerLevel * p.generator); }
    }
    if (this.ticks >= this.nextRound) { this.nextRound += ticksOf(R.round.every); this.roundTick(); }
    if (this.antiStuck.length && this.antiStuck[0].at <= this.ticks) this.runAntiStuck();
    Vault.tickTorrents(this);
    for (const t of [1, 2]) this.fields[t].step(STEP, this.time);
    Races.finishBuilding(this);
    this.endIfDue();
  }
  runAntiStuck() {
    const A = R.sending.antiStuck;
    let k = 0;
    while (k < this.antiStuck.length && this.antiStuck[k].at <= this.ticks) {
      const { made, f, unit } = this.antiStuck[k++];
      // Build_Unit_Top/Bottom (war3map.j 16274-16287): after the wait, if the first unit of the send has the Feral
      // Hound's buff (B01F) right now, no copy gets AntiStuck (the hounds h07E/h07I themselves always do); otherwise
      // every copy still alive does. AntiStuck adds A099 back when the hound took it, so an earlier hound does not
      // matter. A dead first unit has no buff.
      const u = made[0];
      if (!u.dead && u.houndUntil > f.time + 1e-9 && !A.exceptUnits.includes(unit)) continue;
      for (const c of made) if (!c.dead) f.toShip(c);
    }
    this.antiStuck.splice(0, k);
  }
  // A round (TTW_RULES.round): income, expiry, the automatic shrine upgrades, the catch-up gold, lumber set.
  roundTick() {
    this.round++;
    for (const s of this.ring) { const p = this.players[s]; if (p.playing) p.gold = Math.min(GOLD_CAP, p.gold + p.income); }
    for (const t of [1, 2]) {
      const moved = this.fields[t].expire(R.expiry.after);
      for (const a of Object.keys(moved)) this.message(Number(a) + 1, `${moved[a]} creeps have been removed from your region!`);
    }
    if (!this.training) for (const s of this.ring) {
      const p = this.players[s];
      if (!p.playing) continue;
      const auto = [...TTW_SHRINES.creep.auto].sort((a, b) => b.level - a.level);
      for (const a of auto) if (p.income > a.incomeAbove && p.shrine.creep < a.level) {
        p.gold -= a.gold;
        this.setShrine(p, 'creep', a.level);
        this.message(s, `Your income has reached ${a.incomeAbove}, Shrine upgraded to level ${a.level}!`);
        break;
      }
    }
    for (const t of [2, 1]) this.catchUp(t);
    for (const s of this.ring) this.players[s].lumber = R.sending.limitPerRound;
    this.emit({ type: 'round', round: this.round });
  }
  // The team's strict lowest earner gets share x (teammates' average income - own), rounded down, at least min.
  catchUp(team) {
    const slots = TTW_MAP.teams[team].players.map(x => x + 1);
    const playing = (s) => { const p = this.player(s); return !!(p && p.playing); };
    const inc = (s) => this.players[s].income;
    let id = -1;
    for (const s of slots) {
      if (!playing(s)) continue;
      if (slots.every(o => o === s || !playing(o) || inc(s) < inc(o))) { id = s; break; }
    }
    if (id < 0) { for (const s of slots) if (playing(s)) this.message(s, 'Nobody on your team has the least income.'); return; }
    const mates = slots.filter(o => o !== id && playing(o));
    if (!mates.length) return;
    const avg = Math.floor(mates.reduce((a, o) => a + inc(o), 0) / mates.length);
    const bonus = Math.max(R.round.catchUp.min, Math.trunc((avg - inc(id)) * R.round.catchUp.share));
    const p = this.players[id];
    p.gold = Math.min(GOLD_CAP, p.gold + bonus);
    this.emit({ type: 'catchUp', slot: id, gold: bonus });
  }
  clearEvents() { super.clearEvents(); for (const t of [1, 2]) this.fields[t].events.length = 0; }
}
