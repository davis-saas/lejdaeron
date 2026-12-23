// A Gem TD match (docs/PLAN-maps.md, Phase 3; docs/SPEC-gemtd.md): up to 8 players race through the same 50 levels, each
// alone on a field of their own (src/gemtd/field.js GemField). Nothing passes between the fields: each has its own
// seeded generator, gold, level and round, and every field ticks in step on the match clock. The race is the shared
// clock, the board and the messages everyone sees.
//
//   const m = new GemMatch({ slots: [{ slot: 1, name: 'You', kind: 'human' }, { slot: 2, kind: 'bot' }], seed: 7 });
//   m.command(1, { type: 'place', c: 20, r: 10 });               // a Random Gem (one lumber)
//   m.command(1, { type: 'cancel', tower: towerId });             // a Random Gem still building: the lumber back
//   m.gemActions(1, towerId)                                      // -> [{ id: 'keep' | 'downgrade' | 'x2' | ..., result }]
//   m.command(1, { type: 'choose', tower: towerId, action: 'x2' });
//   m.command(1, { type: 'removeRock', tower: rockId });
//   m.command(1, { type: 'research' });                           // the next Gem Quality level, at the Mine
//   m.command(1, { type: 'chat', text: '-maze' });                // -maze, -extra, -air, -debug
//   Phase 4 (docs/SPEC-gemtd.md; src/gemtd/specials.js):
//   m.command(1, { type: 'combineSpecial', tower });              // a collected set's piece (Combine Special)
//   m.command(1, { type: 'upgrade', tower }); m.command(1, { type: 'cancelUpgrade', tower });   // a special's upgrade
//   m.command(1, { type: 'teleport', tower, c, r });              // a slate's one Teleport, inside the area
//   m.command(1, { type: 'swap', tower });                        // the Miner's Swap: mark one, then the other
//   m.command(1, { type: 'extraChance', target: 'h03S' });        // a kind's Perfect gem or a base slate (the Mine)
//   m.command(1, { type: 'extraCancel' });
//   m.step(dt);
//
// The game opens with the map's countdown (GEMTD_RULES.start.countdown, phase 'prep'), during which '-maze' and
// '-extra' can be toggled; at 0 every player's gold is set to the start gold and level 1's build phase opens. The match
// is over when every seat has finished, lost or left for good (a leaver inside the host's grace keeps it going); the map
// names no winner, so the match ends with its ranking (owner decision 2: level, then the damage dealt on it, then the
// levels' stop times; ties share a place).
//
// Events: m.events (match: message, play, research, ranking, over, left, rejoined, chat); m.fields[slot].events (the
// field's: build, replace, remove, chosen, wave, spawn, block, leak, death, levelEnd, lost, and combat: shot, impact).
// `lanes` is the same object as `fields`, for the tools that walk every area of a match.
import { MatchBase, TPS, STEP, ticksOf } from '../match_base.js?v=699a447cb7ee';
import { mulberry32 } from '../rng.js?v=699a447cb7ee';
import { GEMTD_RULES, GEMTD_FIELDS } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_MINER_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { GemField, gemText, towerDef, fieldSeed, levelHp } from './field.js?v=699a447cb7ee';

export { TPS, STEP, fieldSeed };
const R = GEMTD_RULES;
const fail = (why) => ({ ok: false, why });
const MAX_GRACE = 60;   // seconds a dropped online player keeps their seat (the host decides; offline 0)
// The remake's own answers to '-debug' and '-bars' (the map prints "Debugging..." and asks for a bug report; '-bars'
// toggles WC3's status bars over the towers, which have none here: docs/SPEC-gemtd.md, Adaptations).
const DEBUG_LINES = ['Debugging...', 'Nothing was stuck: every creep is on its way to its next checkpoint.'];
const BARS_LINE = 'Towers show no status bars here: there is nothing to toggle.';

// When '-maze' and '-extra' may still switch (the map's HR and lR, j 4664-4703 and 12436-12456): '-maze' during the
// countdown, or on level 1 while the round's gems are being placed and none has finished yet (a Random Gem still
// building does not count: the map counts finished gems, Cw); '-extra' on level 1 before the spawn starts with no gem
// of the round finished (the choice resets the count, so the choice stage still allows it).
export const mazeOpen = (p, f) => p.stage === 'countdown' || (p.level === 1 && p.stage === 'build' && f.roundDone === 0);
export const extraOpen = (p, f) => p.level === 1 && f.roundDone === 0 && (p.stage === 'countdown' || p.stage === 'build' || p.stage === 'choose');

export class GemMatch extends MatchBase {
  // slots: [{ slot, name, kind, difficulty }] (or slot numbers), at most one per field (1..8). options: { maze, extra }
  // (both on by default, like the map; '-maze' and '-extra' toggle them per player before the first gem).
  constructor({ slots = [], seed = 1, rng = null, options = {}, map = 'gemtd' } = {}) {
    if (map !== undefined && map !== 'gemtd') throw new Error('Gem TD is played on the Gem TD map, not ' + map);
    super({ seed, rng, prep: R.start.countdown });
    this.map = 'gemtd';
    this.rules = 'gemtd';
    const o = options && typeof options === 'object' ? options : {};
    this.options = { map: 'gemtd', rules: 'gemtd', prep: R.start.countdown,
      maze: typeof o.maze === 'boolean' ? o.maze : true, extra: typeof o.extra === 'boolean' ? o.extra : true };
    this.ids = { next: 1 };
    this.fields = {};
    this.lanes = this.fields;
    this.layouts = {};
    const list = slots.map(s => (typeof s === 'number' ? { slot: s } : s)).sort((a, b) => a.slot - b.slot);
    for (const s of list) {
      if (!Number.isInteger(s.slot) || s.slot < 1 || s.slot > R.players) throw new Error(`Gem TD has room for ${R.players} players (slot ${s.slot})`);
      if (this.players[s.slot]) throw new Error('slot used twice: ' + s.slot);
      const color = GEMTD_FIELDS[s.slot - 1].color;
      const p = {
        slot: s.slot, name: s.name || color, color, kind: s.kind || 'human', difficulty: s.difficulty ?? null,
        gold: 0, level: 1, stage: 'countdown', lumber: 0, quality: 0, research: null,
        mana: GEMTD_MINER_DEF.mana.start, manaMax: GEMTD_MINER_DEF.mana.max,
        maze: this.options.maze, extra: this.options.extra,
        ec: null,              // Extra Chance: this round's { target, bonus } (the Mine's choice)
        ecPrev: null,          // the previous round's target and bonus (the next one's bonus grows from it)
        alive: true, left: false, leftAt: null, graceTicks: 0, kicked: false,
        lost: false, lostAt: null, finished: false, finishedAt: null, frozenDamage: null,
        stop: [],              // stop[L]: the game time level L ended (cleared or lost), the ranking's last key
      };
      this.players[s.slot] = p;
      const field = new GemField({ slot: s.slot, player: p, match: this, rng: mulberry32(fieldSeed(seed, s.slot)), ids: this.ids });
      if (!p.maze) field.setMaze(false);
      this.fields[s.slot] = field;
      this.layouts[s.slot] = field.layout;
    }
    this.ring = list.map(s => s.slot);
    this.ranking = null;   // the final ranking, once the match is over
  }

  // ---------- queries ----------
  field(slot) { return Object.hasOwn(this.fields, slot) ? this.fields[slot] : null; }
  towerOf(slot, ref) {
    const f = this.field(slot);
    if (!f) return null;
    return f.towers.find(t => t === ref || t.id === ref) || null;
  }
  // The actions placed gem `tower` (an id or the tower) offers its owner now: [{ id, ability, result, name }] (src/gemtd/
  // field.js gemActions). The one list the host, the replica and the HUD all build their buttons from.
  gemActions(slot, tower) {
    const f = this.field(slot), p = this.player(slot);
    if (!f || !p || p.left || this.phase === 'over') return [];
    return f.gemActions(this.towerOf(slot, tower));
  }
  // ---------- leaving ----------
  // A player who has lost or finished may leave as well (MatchBase.leave refuses anyone no longer alive): the seat is
  // decided, so nothing on the field changes, but a dropped connection still has the host's grace before the seat is
  // gone and everyone is told "is gone!!!" (drop); back inside it, rejoin puts the seat back as it was.
  leave(slot, { grace = 0 } = {}) {
    if (this.phase === 'over') return false;   // as command() refuses: the match is decided and nothing more is streamed
    const p = this.player(slot);
    if (p && !p.left && !p.gone && (p.lost || p.finished)) {
      p.left = true; p.leftAt = this.ticks; p.graceTicks = typeof grace === 'number' && grace > 0 && grace < Infinity ? ticksOf(grace) : 0;
      this.emit({ type: 'left', slot });
      return true;
    }
    return super.leave(slot, { grace });
  }
  rejoin(slot) {
    if (this.phase === 'over') return false;
    const p = this.player(slot);
    if (p && p.left && !p.gone && !p.kicked && (p.lost || p.finished)) {
      p.left = false; p.leftAt = null;
      this.emit({ type: 'rejoined', slot });
      return true;
    }
    if (p && p.gone) return false;
    return super.rejoin(slot);
  }
  // Once a leaver's grace has run out the seat is gone for good (no rejoin): the field stops where it stands, its
  // creeps and shots are removed, and the level's damage and time are kept for the ranking. A seat already decided
  // (lost or finished) has nothing left to stop. Everyone is told "is gone!!!" then (j 13405-13415: the map says it when
  // the player leaves, which there is always for good; a dropped connection here has the host's grace first).
  drop(slot) {
    const p = this.players[slot];
    p.alive = false; p.gone = true;
    this.fields[slot].abandon();
    this.fields[slot].say(null, 'gone');
  }
  // The next Gem Quality level's cost, or null at the last level.
  researchCost(slot) {
    const p = this.player(slot), Q = R.quality.research;
    return p && p.quality < Q.levels ? Q.costs[p.quality] : null;
  }
  // The board (docs/SPEC-gemtd.md, Scoring; the map's qn, j 10436-10489): per player level (the last level for a
  // finisher), gold, the level's damage, its damage per second (`dpsLive` false: the previous level's during a build
  // phase, the lost level's after a loss), its progress (damage / the level's hit points: the level being played, or
  // the one a loss or a leave froze; 0 while placing), a finisher's total time (`time`, on the game clock), and the
  // place in the ranking.
  board() {
    const rank = this.rankingNow();
    const place = new Map(rank.map(r => [r.slot, r.place]));
    return this.ring.map(s => {
      const p = this.players[s], f = this.fields[s], w = f.wave;
      const damage = f.levelDamage(), el = w ? f.time - w.t0 : 0;
      const frozen = !w && (p.lost || p.stage === 'left');
      const hp = w ? w.hp : frozen ? levelHp(p.level) : 0;
      const time = p.finished ? (p.stop[R.finalLevel] ?? p.finishedAt ?? null) : null;
      return { slot: s, name: p.name, color: p.color, level: Math.min(p.level, R.finalLevel), gold: p.gold, stage: p.stage,
        damage, dps: w ? (el > 0 ? damage / el : 0) : f.lastDps, dpsLive: !!w, progress: hp > 0 ? damage / hp : 0, time,
        lost: p.lost, finished: p.finished, left: p.left, gone: !!p.gone, place: place.get(s) };
    });
  }
  // The players in ranking order (GEMTD_RULES.ranking): level reached (a finisher on finishedLevel), then the damage
  // dealt on that level, then the stop times from that level down, earlier first; equal players share a place.
  rankingNow() {
    const key = (s) => {
      const p = this.players[s];
      const level = p.finished ? R.ranking.finishedLevel : p.level;
      return { slot: s, level, damage: p.finished ? 0 : this.fields[s].levelDamage(), stop: p.stop };
    };
    const cmp = (a, b) => {
      if (a.level !== b.level) return b.level - a.level;
      if (a.damage !== b.damage) return b.damage - a.damage;
      for (let L = a.level === R.ranking.finishedLevel ? a.level - 1 : a.level; L >= 1; L--) {
        const x = a.stop[L] || 0, y = b.stop[L] || 0;
        if (x !== y) return x - y;
      }
      return 0;
    };
    const list = this.ring.map(key).sort((a, b) => cmp(a, b) || a.slot - b.slot);
    let place = 0;
    return list.map((k, i) => {
      if (i === 0 || cmp(list[i - 1], k) !== 0) place = i + 1;
      return { slot: k.slot, place, level: Math.min(k.level, R.finalLevel), finished: this.players[k.slot].finished,
        lost: this.players[k.slot].lost, damage: k.damage };
    });
  }

  // ---------- commands ----------
  // op: { type: 'place', c, r } | { type: 'cancel', tower } | { type: 'choose', tower, action } | { type: 'removeRock', tower }
  //     | { type: 'research' } | { type: 'combineSpecial', tower } | { type: 'upgrade' | 'cancelUpgrade', tower }
  //     | { type: 'teleport', tower, c, r } | { type: 'swap', tower } | { type: 'extraChance', target } | { type: 'extraCancel' }
  //     | { type: 'chat', text } | { type: 'leave', grace }. Returns { ok, why, ... }.
  command(slot, op) {
    const p = this.player(slot);
    if (!p) return fail('No such player.');
    if (!op || typeof op !== 'object') return fail('Bad command.');
    if (this.phase === 'over') return fail('The game is over.');
    if (op.type === 'chat') return this.chat(slot, op);
    if (p.left) return fail('You have already left.');
    if (op.type === 'leave') {
      const grace = op.grace ?? 0;
      if (typeof grace !== 'number' || !(grace >= 0) || grace === Infinity) return fail('Bad grace.');
      if (!this.leave(slot, { grace: Math.min(grace, MAX_GRACE) })) return fail('You have already left.');
      return { ok: true, why: null };
    }
    if (p.lost) return fail(gemText('lost', { player: p.name }));
    const f = this.fields[slot];
    switch (op.type) {
      case 'place': {
        if (!Number.isInteger(op.c) || !Number.isInteger(op.r)) return fail("Can't build there.");
        const why = f.whyNotPlace(op.c, op.r);
        if (why) return fail(why);
        const t = f.placeGem(op.c, op.r);
        return { ok: true, why: null, tower: t.id };
      }
      case 'choose': {
        const t = this.towerOf(slot, op.tower);
        if (!t) return fail('No such tower.');
        if (!f.gemActions(t).some(a => a.id === op.action)) return fail(p.stage === 'choose' ? 'That gem cannot do that.' : 'Place your 5 gems first.');
        const kept = f.choose(t, op.action);
        return { ok: true, why: null, tower: kept.id };
      }
      case 'cancel': {
        if (!f.cancelGem(this.towerOf(slot, op.tower))) return fail('That is not a Random Gem being built.');
        return { ok: true, why: null };
      }
      case 'removeRock': {
        const t = this.towerOf(slot, op.tower);
        const why = f.whyNotRemove(t);
        if (why) return fail(why);
        f.removeRock(t);
        return { ok: true, why: null };
      }
      case 'research': return this.research(slot);
      case 'combineSpecial': {
        const t = this.towerOf(slot, op.tower), why = f.whyNotCombine(t);
        if (why) return fail(why);
        return { ok: true, why: null, tower: f.combineSpecial(t).id };
      }
      case 'upgrade': {
        const t = this.towerOf(slot, op.tower), why = f.whyNotUpgrade(t);
        if (why) return fail(why);
        f.upgrade(t);
        return { ok: true, why: null };
      }
      case 'cancelUpgrade':
        if (!f.cancelUpgrade(this.towerOf(slot, op.tower))) return fail('That is not upgrading.');
        return { ok: true, why: null };
      case 'teleport': {
        const why = f.teleportSlate(this.towerOf(slot, op.tower), op.c, op.r);
        return why ? fail(why) : { ok: true, why: null };
      }
      case 'swap': {
        const why = f.swap(this.towerOf(slot, op.tower));
        return why ? fail(why) : { ok: true, why: null };
      }
      case 'extraChance': {
        const why = f.setExtra(op.target);
        return why ? fail(why) : { ok: true, why: null, bonus: p.ec.bonus };
      }
      case 'extraCancel': {
        const why = f.clearExtra();
        return why ? fail(why) : { ok: true, why: null };
      }
      default: return fail('Unknown command.');
    }
  }
  // Gem Quality at the Mine (GEMTD_RULES.quality.research): the next level for its gold, done after its research time.
  // The Mine is never held, so this works in every stage but the countdown (no gold yet) and after a loss.
  whyNotResearch(slot) {
    const p = this.player(slot), cost = this.researchCost(slot);
    if (cost === null) return 'Gem Quality is at its last level.';
    if (p.research) return 'The Mine is already researching.';
    if (p.gold < cost) return 'Not enough gold.';
    return null;
  }
  research(slot) {
    const why = this.whyNotResearch(slot);
    if (why) return fail(why);
    const p = this.players[slot], Q = R.quality.research, cost = this.researchCost(slot);
    p.gold -= cost;
    p.research = { level: p.quality + 1, doneAt: this.ticks + ticksOf(Q.timeBase + Q.timeIncrement * p.quality) };
    return { ok: true, why: null, gold: cost };
  }
  finishResearch(p) {
    p.quality = p.research.level; p.research = null;
    this.emit({ type: 'research', slot: p.slot, level: p.quality });
    if (p.quality === R.quality.research.levels) this.message(null, gemText('maxedOut', { player: p.name }));
  }
  // The map's chat commands (case does not matter, the whole line; -zoom takes a value): -maze and -extra before the
  // player's first gem (mazeOpen, extraOpen), -air, -bars, -zoom N (the view: the client acts on the reply's `zoom`),
  // -debug (re-orders creeps stuck in the spawn: this engine's creeps never lose their orders, so it only says so).
  // Any other line is said to everyone.
  chat(slot, op) {
    const text = typeof op.text === 'string' ? op.text.slice(0, 255) : '';
    if (!text) return fail('Nothing to say.');
    const p = this.players[slot], f = this.fields[slot], cmd = text.trim().toLowerCase();
    this.emit({ type: 'chat', slot, text });
    const zoom = /^-zoom\s+(\d+(?:\.\d+)?)$/.exec(cmd);
    if (zoom) return { ok: true, why: null, zoom: Number(zoom[1]) };
    switch (cmd) {
      case '-maze':
        if (!mazeOpen(p, f)) { this.message(slot, gemText('mazeRefused')); return { ok: true, why: null }; }
        p.maze = !p.maze; f.setMaze(p.maze);
        this.message(slot, gemText('maze', { state: R.messages.maze.states[p.maze ? 'on' : 'off'] }));
        return { ok: true, why: null, maze: p.maze };
      case '-extra':
        if (!extraOpen(p, f)) { this.message(slot, gemText('extraRefused')); return { ok: true, why: null }; }
        p.extra = !p.extra;
        this.message(slot, gemText('extra', { state: R.messages.extra.states[p.extra ? 'on' : 'off'] }));
        return { ok: true, why: null, extra: p.extra };
      case '-air': this.message(slot, gemText('air')); return { ok: true, why: null };
      case '-debug': for (const line of DEBUG_LINES) this.message(slot, line); return { ok: true, why: null };
      case '-bars': this.message(slot, BARS_LINE); return { ok: true, why: null };
      default: return { ok: true, why: null };
    }
  }

  // ---------- the game ----------
  // The countdown is over: every player's gold is the start gold and level 1's build phase opens.
  start() {
    this.phase = 'playing';
    for (const s of this.ring) {
      const p = this.players[s];
      p.gold = R.start.gold;
      this.fields[s].openBuild();
    }
    this.emit({ type: 'play' });
  }
  tick() {
    super.tick();
    if (this.phase === 'prep') { if (this.ticks >= this.prepTicks) this.start(); else return; }
    for (const s of this.ring) {
      const p = this.players[s];
      if (p.left && !p.gone && this.ticks >= p.leftAt + p.graceTicks) this.drop(s);
      if (p.research && this.ticks >= p.research.doneAt) this.finishResearch(p);
      this.fields[s].step(STEP, this.time);
    }
    // a leaver still inside the host's grace keeps the match going (the field plays on and the seat may come back): only
    // a seat gone for good (drop) counts as decided
    if (this.overAt === null && this.ring.every(s => { const p = this.players[s]; return p.finished || p.lost || p.gone; })) this.end();
    this.endIfDue();
  }
  // Every seat has finished, lost or gone: the final ranking, then the match is over.
  end() {
    this.ranking = this.rankingNow();
    this.emit({ type: 'ranking', ranking: this.ranking });
    this.overAt = this.ticks;
  }
  clearEvents() { super.clearEvents(); for (const s of this.ring) this.fields[s].events.length = 0; }
}
