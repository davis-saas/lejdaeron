// The Gem TD computer player (docs/PLAN-maps.md, Phases 3 and 4, and the bot rework after the 2026-12 diagnosis; owner
// decision 5: the bots race on their own fields). It plays the map the way a competent player does:
//   - the maze is a kill zone: a centre Z where the checkpoints' straight legs (which are also the flyers' lines) run
//     closest together, and a wall plan (planZone: walls of the whole field that fold the walk into a disk around Z) so
//     every gem it keeps stands where the creeps walk past it again and again and where the flyers cross. Each round's
//     5 Random Gems go on the next free plan tiles that keep the way open, the ones that see most of the walk and the
//     flight line first (easy: the whole field's loose wall plan, in order);
//   - the choice is the action worth most: a gem's damage over the coming levels times the time a creep spends in its
//     reach on this field (the walk for ground levels, the flight line for flying ones), weighted by how badly the
//     defence needs it on each level (the coming level first); from level 10, or while the defence is thin, a gem that
//     cannot hit the coming level is never kept when another can; a recipe's last missing part is worth the special it
//     completes, and (normal and up) a part of a cheap recipe (Silver, Malachite, Star Ruby, Jade) before level 10 a
//     share of it;
//   - during the wave: Combine Special on every completed set, the special upgrades, Gem Quality research up to the
//     difficulty's cap, (hard, insane) an Extra Chance target with the gold left over, and (insane) the Miner's Swap of
//     a tower onto a better rock's tile.
// Its orders go through a pair of hands (src/bot_hands.js): nextPress() names one order at a time, as fast as a person
// of its level could give them, from each decision (cfg.think) until nothing is left to do.
// Deterministic: its decisions follow the match clock and its own seed. Uses only match commands.
//
//   const b = new GemBot(match, slot, 'normal');   // after every match.step(dt): b.tick(dt)
import { GEMTD_RULES, GEMTD_LEVELS, GEMTD_KINDS } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { GEMTD_FIELD_RULES } from '../field_rules.js?v=699a447cb7ee';
import { typeFactor, armorFactor, avgDamage, TILE, isAirTarget } from '../field.js?v=699a447cb7ee';
import { mulberry32 } from '../rng.js?v=699a447cb7ee';
import { BotHands } from '../bot_hands.js?v=699a447cb7ee';
import { geomOf, planOf } from '../bot.js?v=699a447cb7ee';
import { GEMTD_ZONES } from './zones.js?v=699a447cb7ee';
import { levelCreep, towerDef } from './field.js?v=699a447cb7ee';
import { EXTRA_TARGETS, extraCost, COLLECT_RECIPE } from './specials.js?v=699a447cb7ee';

const R = GEMTD_RULES, FR = GEMTD_FIELD_RULES;
const LAST = GEMTD_LEVELS.length;
// think: seconds between decisions; research: the Gem Quality level it stops buying at; lookahead: levels it weighs a
// gem against; plan: 'zone' (the kill-zone maze, ZONE) or 'field' (the whole field's loose wall plan, easy); pick: plan
// tiles it looks ahead to choose a gem's tile from; recipes: keeps the parts of the cheap recipes (EARLY_RECIPES) before
// level 10, at most recipeMax under way at once, worth recipeW times their share of the special; extra: sets Extra
// Chance targets with spare gold; swap: uses the Miner's Swap; spend: the order gold goes in (see spend()).
export const GEM_DIFFICULTY = Object.freeze({
  easy: Object.freeze({ think: 1.2, research: 3, lookahead: 2, plan: 'field', pick: 1, recipes: false, recipeMax: 0, recipeW: 0, extra: false, swap: false, spend: 'URE' }),
  normal: Object.freeze({ think: 0.6, research: 6, lookahead: 3, plan: 'zone', pick: 4, recipes: true, recipeMax: 1, recipeW: 1, extra: false, swap: false, spend: 'URE' }),
  hard: Object.freeze({ think: 0.3, research: R.quality.research.levels, lookahead: 4, plan: 'zone', pick: 8, recipes: true, recipeMax: 4, recipeW: 2, extra: true, swap: false, spend: 'URE' }),
  insane: Object.freeze({ think: 0.15, research: R.quality.research.levels, lookahead: 4, plan: 'zone', pick: 8, recipes: true, recipeMax: 4, recipeW: 2, extra: true, swap: true, spend: 'RUE' }),
});
// The kill zone's shape (planZone, zoneOf): box: half size (tiles) of the square a wall must reach into; rho: the disk
// whose walk counts in full; lambda: what any other tile of the walk counts; minGain: the least worth per tower of a
// wall; tries: the centres compared.
export const ZONE = Object.freeze({ box: 8, rho: 6, lambda: 0.4, minGain: 0.3, tries: 4 });
// The cheap recipes a bot works toward before level 10 (their parts are Chipped to Normal gems), in
// order of preference: Silver, Malachite, Star Ruby, Jade.
export const EARLY_RECIPES = Object.freeze(['h01A', 'h03X', 'h016', 'h018']);
const NOW_WEIGHT = 3;           // the coming level counts three times: it must be held before the later ones matter
const SPACING = R.spawn.period; // seconds between two creeps of a level
const ZONE_RADIUS = 6;          // tiles around the zone centre whose straight route it counts
const FINS = [3, 5, 7, 9, 12];   // the lengths of the short walls planZone tries
const SEE = 5;                  // tiles a placement looks around for the walk (a mid-range gem's reach)
const AIR_W = 0.5;              // what a tile of the flight line in sight counts against one of the walk

// Damage per second of gem `d` against creep def `u` (one target; splash and bounce a little more), 0 when it can't hit.
// (The Phase 3 measure, kept for the tools that compare against it.)
export function gemEff(d, u) {
  if (!d || d.noAttack || !(d.cooldown > 0)) return 0;
  if (u.flying || u.air ? !d.targetsAir : !d.targetsGround) return 0;
  let e = avgDamage(d) / d.cooldown * typeFactor(d.attackType, u.armorType, FR) * armorFactor(u.armor || 0);
  if (d.bounce) e *= 1.8; else if (d.splash) e *= 1.4;
  if (d.poison && d.poison.dps) e += d.poison.dps;
  if (d.slow || (d.poison && d.poison.slow)) e *= 1.15;
  return e;
}

// What tower def d does to creep def u, as damage sources each with its damage per second and its reach (tiles from
// the tower's centre): the weapon (with its splash, bounce, extra targets, crit, poison and slow folded in) and every
// burn (each hits every creep in its radius). Empty when nothing of it hurts u.
export function sourcesOf(d, u) {
  const out = [], air = isAirTarget(u), arm = armorFactor(u.armor || 0);
  if (d && !d.noAttack && d.cooldown > 0 && (air ? d.targetsAir : d.targetsGround) && !(d.attackType === 'magic' && u.magicImmune)) {
    const tf = typeFactor(d.attackType, u.armorType, FR) * arm;
    let e = avgDamage(d) / d.cooldown * tf;
    if (d.crit && d.crit.chance > 0) e *= 1 + d.crit.chance / 100 * (Math.max(1, d.crit.mult) - 1);
    if (d.bounce) e *= 1.8; else if (d.splash) e *= 1.4;
    if (d.multishot) {   // the extra targets (null: every creep in its area), each with the multishot's damage
      const n = Math.min(d.multishot.extra ?? 4, 4), md = d.multishot.damage ?? avgDamage(d);
      e += n * 0.5 * md / d.cooldown * tf;
    }
    if (d.poison && d.poison.dps) e += d.poison.dps;
    if (d.slow || d.frost || (d.poison && d.poison.slow)) e *= 1.15;
    for (const b of d.bespoke || []) if (b.mechanic === 'burn on target' && b.period > 0) e += b.damage / b.period * Math.min(1, (b.dur || 1) / Math.max(d.cooldown, 1)) * 0.5;
    if (e > 0) out.push({ dps: e, reach: (d.range + 48) / TILE });
  }
  for (const b of (d && d.burns) || []) {
    if (air ? b.air === false : b.ground === false) continue;
    const e = b.damage / b.period * typeFactor(FR.burnAttack ?? 'spells', u.armorType, FR) * (FR.burnUniversal ? 1 : arm) * 1.5;
    if (e > 0) out.push({ dps: e, reach: b.radius / TILE });
  }
  return out;
}
const canHurt = (d, u) => sourcesOf(d, u).length > 0;
// Seconds a tower of a level's 10 creeps keeps busy when each creep spends T seconds in its reach: the creeps come
// SPACING apart, so past one spacing there is always one in reach from the first's entry to the last's exit.
const busy = (T) => Math.min(R.spawn.creepsPerLevel * T, T + (R.spawn.creepsPerLevel - 1) * SPACING);
// Tiles per second a creep of def u walks (the engine's speed limits).
const tilesPerSec = (u) => Math.min(Math.max(u.speed, FR.minSpeed || 0), FR.maxSpeed || Infinity) / TILE;

// The flyers' line as points 0.5 tiles apart (spawn, the checkpoints, the exit).
function flightPoints(f) {
  const pts = [];
  let [x, y] = [f.layout.spawn[0][0] + 0.5, f.layout.spawn[0][1] + 0.5];
  for (const [px, py] of f.flyPath) {
    const n = Math.max(1, Math.ceil(Math.hypot(px - x, py - y) / 0.5));
    for (let k = 0; k < n; k++) pts.push(x + (px - x) * k / n, y + (py - y) * k / n);
    x = px; y = py;
  }
  pts.push(x, y);
  return Float64Array.from(pts);
}

// ---------------------------------------------------------------------------------------------------- the zone
// A wall plan that folds the walk into a disk: greedy straight walls (src/bot.js planMaze's candidates: a run of free
// tiles along a row or a column, its gap of one tile at the closed end) inside the box `box` tiles around (zc, zr), each
// the one that adds most walk tiles within `rho` of the centre (and `lambda` for every other tile of the walk) per
// tower, never one that cuts the route. Returns { tiles (building order), inDisk, len }.
export function planZone(G, zc, zr, { box = 8, rho = 6, lambda = 0.15, minGain = 0.3 } = {}) {
  const C = G.cols, R = G.rows, N = G.N, S = G.segs.length;
  const weight = new Float64Array(N), build = new Uint8Array(N), near = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const c = i % C, r = (i - c) / C;
    weight[i] = lambda + ((c - zc) * (c - zc) + (r - zr) * (r - zr) <= rho * rho ? 1 : 0);
    build[i] = G.build[i];
    near[i] = Math.abs(c - zc) <= box && Math.abs(r - zr) <= box ? 1 : 0;
  }
  const blocked = new Uint8Array(N), dist = new Int32Array(N), marks = new Uint32Array(N), segJ = new Float64Array(S);
  const J = (k) => { const t = G.trace(blocked, k, dist); if (t.len === Infinity) return -Infinity; let v = 0; for (const i of t.tiles) v += weight[i]; return v * G.segs[k].weight; };
  const retrace = () => {
    marks.fill(0);
    for (let k = 0; k < S; k++) {
      const t = G.trace(blocked, k, dist), bit = 1 << (k & 31);
      let v = 0;
      for (let j = 0; j < t.tiles.length; j++) {
        const i = t.tiles[j]; marks[i] |= bit; v += weight[i];
        if (j + 1 < t.tiles.length) {   // a diagonal step also needs both corner tiles free
          const n = t.tiles[j + 1], c0 = i % C, r0 = (i - c0) / C, c1 = n % C, r1 = (n - c1) / C;
          if (c0 !== c1 && r0 !== r1) { marks[r0 * C + c1] |= bit; marks[r1 * C + c0] |= bit; }
        }
      }
      segJ[k] = v * G.segs[k].weight;
    }
  };
  retrace();
  const tiles = [];
  for (let round = 0; round < 400; round++) {
    let best = null;
    for (const horiz of [true, false]) {
      const nLines = horiz ? R : C, along = horiz ? C : R;
      const at = (line, x) => horiz ? line * C + x : x * C + line;
      for (let line = 0; line < nLines; line++) for (let x = 0; x < along;) {
        const free = (k) => build[at(line, k)] && !blocked[at(line, k)];
        if (!free(x)) { x++; continue; }
        let b = x; while (b + 1 < along && free(b + 1)) b++;
        const a = x; x = b + 1;
        let touch = 0; for (let k = a; k <= b; k++) touch |= marks[at(line, k)];
        if (!touch || b - a + 1 < 2) continue;
        const pass = (k) => k >= 0 && k < along && G.walk[at(line, k)] && !blocked[at(line, k)];
        const openLow = pass(a - 1), openHigh = pass(b + 1);
        const tries = [];
        if (openLow || openHigh) tries.push([a, b, openLow]);
        if (!openHigh && b - 1 - a + 1 >= 2) tries.push([a, b - 1, false]);   // gap at the high end
        if (!openLow && b - (a + 1) + 1 >= 2) tries.push([a + 1, b, true]);   // gap at the low end
        // fins: a short wall out of a closed end, the creeps go round its tip
        for (const n of FINS) {
          if (!openLow && a + n - 1 < b - 1) tries.push([a, a + n - 1, false]);
          if (!openHigh && b - n + 1 > a + 1) tries.push([b - n + 1, b, true]);
        }
        for (const [lo, hi, gapLow] of tries) {
          let tm = 0, nz = 0; for (let k = lo; k <= hi; k++) { tm |= marks[at(line, k)]; nz |= near[at(line, k)]; }
          if (!tm || !nz) continue;
          for (let k = lo; k <= hi; k++) blocked[at(line, k)] = 1;
          let gain = 0;
          for (let s = 0; s < S && gain !== -Infinity; s++) if (tm & (1 << (s & 31))) gain += J(s) - segJ[s];
          for (let k = lo; k <= hi; k++) blocked[at(line, k)] = 0;
          if (!(gain > 0)) continue;
          const score = gain / (hi - lo + 1);
          if (!best || score > best.score + 1e-9) best = { score, line, lo, hi, gapLow, at };
        }
      }
    }
    if (!best || best.score < minGain) break;
    // the gap-side end last: an unfinished wall still forces most of the detour
    const w = [];
    if (best.gapLow) for (let k = best.hi; k >= best.lo; k--) w.push(best.at(best.line, k));
    else for (let k = best.lo; k <= best.hi; k++) w.push(best.at(best.line, k));
    for (const i of w) { blocked[i] = 1; tiles.push(i); }
    retrace();
  }
  let inDisk = 0, len = 0;
  for (let k = 0; k < S; k++) { const t = G.trace(blocked, k, dist); len += t.len; for (const i of t.tiles) if (weight[i] > lambda) inDisk++; }
  return { tiles, inDisk, len };
}

// The kill zone of a field, once per ground shape and zone shape (shared by every bot in the process; the shipped ones
// in src/gemtd/zones.js, tools/gen_gemtd_zones.mjs): of the buildable tiles with the most tiles of the straight route
// (the walk of the empty field, which is also the flight line) within ZONE_RADIUS, the centre whose planZone folds the
// most walk into its disk. { c, r, tiles (the plan, in building order), len, inDisk }.
const ZONES = new Map();
export const zoneKey = (G, o) => `${G.key}:${o.box},${o.rho},${o.lambda},${o.minGain},${o.tries}`;
export function zoneOf(G, opts = ZONE) {
  const key = zoneKey(G, opts);
  if (ZONES.has(key)) return ZONES.get(key);
  const z = GEMTD_ZONES[key] || computeZone(G, opts);
  const zone = Object.freeze({ c: z.c, r: z.r, tiles: Object.freeze(z.tiles.slice()), len: z.len, inDisk: z.inDisk });
  ZONES.set(key, zone);
  return zone;
}
export function computeZone(G, opts = ZONE) {
  const C = G.cols, empty = new Uint8Array(G.N), dist = new Int32Array(G.N);
  const straight = [];
  for (let k = 0; k < G.segs.length; k++) for (const i of G.trace(empty, k, dist).tiles) straight.push(i);
  const cands = [];
  for (let i = 0; i < G.N; i++) {
    if (!G.build[i]) continue;
    const c = i % C, r = (i - c) / C;
    let n = 0;
    for (const j of straight) { const jc = j % C, jr = (j - jc) / C; if ((jc - c) * (jc - c) + (jr - r) * (jr - r) <= ZONE_RADIUS * ZONE_RADIUS) n++; }
    cands.push({ n, c, r, i });
  }
  cands.sort((a, b) => b.n - a.n || a.i - b.i);
  // the best few centres, at least 3 tiles apart
  const tops = [];
  for (const z of cands) { if (tops.length >= (opts.tries ?? 4)) break; if (tops.every(o => Math.hypot(o.c - z.c, o.r - z.r) >= 3)) tops.push(z); }
  let best = null;
  for (const z of tops) {
    const p = planZone(G, z.c, z.r, opts);
    const score = p.inDisk + 0.1 * p.len;
    if (!best || score > best.score) best = { score, c: z.c, r: z.r, p };
  }
  return { c: best.c, r: best.r, tiles: best.p.tiles, len: best.p.len, inDisk: best.p.inDisk };
}

export class GemBot {
  constructor(match, slot, difficulty = 'normal', { seed, tune = null } = {}) {
    if (!match.player(slot)) throw new Error(`GemBot: no player in slot ${JSON.stringify(slot)}`);
    this.m = match; this.slot = slot; this.f = match.fields[slot];
    this.level = GEM_DIFFICULTY[difficulty] ? difficulty : 'normal';
    this.cfg = tune ? { ...GEM_DIFFICULTY[this.level], ...tune } : GEM_DIFFICULTY[this.level];
    const s = (seed ?? match.seed ?? 1) >>> 0;
    this.rng = mulberry32((Math.imul(s, 2654435761) ^ Math.imul(slot + 7, 40503)) >>> 0);
    // the maze: the kill zone's plan, or (easy) the whole field's loose wall plan
    const G = geomOf({ layout: this.f.layout });
    if (this.cfg.plan === 'zone' && G) {
      this.zone = zoneOf(G, this.cfg.zone || ZONE);
      this.tiles = this.zone.tiles;
    } else {
      this.zone = null;
      this.tiles = G ? planOf(G, 'loose').walls.flatMap(w => w.tiles) : [];
    }
    this.fly = flightPoints(this.f);
    this.hands = new BotHands(match, this.level, (Math.imul(s, 37) + slot) >>> 0, (op) => this.cmd(op));
    this.idle = true; this.stage = null;    // nothing left to do until the next decision; the stage it has seen
    this.swapTo = null;                     // the rock its marked tower goes to (the Miner's Swap's second mark)
    this.made = new Set();                  // the specials it has made (a recipe pursued once)
    this.nextThink = R.start.countdown + this.cfg.think * this.rng();   // spread over the first moments of play
    this.covers = null;
    this.stats = { commands: 0, failed: 0, placed: 0, chosen: {}, research: 0, why: {}, combined: 0, upgrades: 0, extra: 0, swaps: 0 };
  }
  tick() {
    const m = this.m, p = m.players[this.slot];
    if (!p || p.left || p.lost || p.finished || m.phase !== 'playing') return;
    if (p.stage !== this.stage) { this.stage = p.stage; this.hands.notice(); }   // it has to see that a stage has begun
    if (m.time + 1e-9 >= this.nextThink) { this.nextThink = m.time + this.cfg.think * (0.75 + 0.5 * this.rng()); this.idle = false; }
    if (!this.idle) this.idle = !this.hands.tick(() => this.nextPress(p));
  }
  cmd(op) {
    const r = this.m.command(this.slot, op);
    this.stats.commands++;
    if (!r.ok) { this.stats.failed++; this.stats.why[r.why] = (this.stats.why[r.why] || 0) + 1; }
    return r;
  }
  // What the hands do next, or null: a swap's second mark, a completed set, a swap, the gold, the choice, a gem.
  nextPress(p) {
    this.covers = new Map();   // what a spot sees of the walk and the flight line, for this decision (the walk is fixed meanwhile)
    let x = this.f.swapFirst ? this.swapSecond() : null;
    if (!x && p.stage === 'wave') x = this.combineNext() || (this.cfg.swap ? this.swapBest(p) : null);
    if (!x) x = this.spend(p);
    if (!x && p.stage === 'choose') x = this.choose();
    this.covers = null;
    if (!x && p.stage === 'build' && p.lumber > 0) x = this.place();
    return x;
  }
  // The gold: in the order cfg.spend gives ('U' the special upgrades, cheapest first, during the wave; 'R' Gem Quality
  // research up to the cap; 'E' an Extra Chance target, during the wave), each keeping what an earlier one still waits
  // for (the cheapest upgrade it could not pay for), except Gem Quality's first two levels, which come first anyway.
  // The next order, or null.
  spend(p) {
    let wait = 0;
    for (const ch of this.cfg.spend) {
      if (ch === 'U' && p.stage === 'wave') {
        const up = this.nextUpgrade();
        if (up && up.cost <= p.gold) return { op: { type: 'upgrade', tower: up.t.id }, key: 'upgrade', ok: () => !up.t.removed && !up.t.upgrade && up.cost <= p.gold, done: (r) => { if (r.ok) this.stats.upgrades++; } };
        if (up) wait = Math.max(wait, up.cost);
      }
      else if (ch === 'R' && p.quality < this.cfg.research && !p.research) {
        const cost = this.m.researchCost(this.slot);
        if (cost !== null && cost + (p.quality < 2 ? 0 : wait) <= p.gold) return { op: { type: 'research' }, ok: () => !p.research && cost <= p.gold, done: (r) => { if (r.ok) this.stats.research++; } };
        if (cost !== null) wait = Math.max(wait, cost);
      } else if (ch === 'E' && p.stage === 'wave' && this.cfg.extra && p.extra && !p.ec && p.quality >= R.extraChance.requires.level) {
        const id = this.extraTarget(p);
        if (id && extraCost(id) + wait <= p.gold) return { op: { type: 'extraChance', target: id }, ok: () => !p.ec && p.stage === 'wave', done: (r) => { if (r.ok) this.stats.extra++; } };
      }
    }
    return null;
  }
  // ---------- the creeps' ways ----------
  // The walk ground creeps take now (tile indices, spawn to exit).
  walkTiles() {
    const f = this.f, [sc, sr] = f.layout.spawn[0];
    return f.route(sc, sr, 0).map(([c, r]) => r * f.cols + c);
  }
  // Tiles of `walk` within `reach` of (x, y), and the flight line's length within it.
  groundCover(walk, x, y, reach) {
    const C = this.f.cols, R2 = reach * reach;
    let n = 0;
    for (const j of walk) { const c = j % C, dx = c + 0.5 - x, dy = (j - c) / C + 0.5 - y; if (dx * dx + dy * dy <= R2) n++; }
    return n;
  }
  airCover(x, y, reach) {
    const P = this.fly, R2 = reach * reach;
    let n = 0;
    for (let k = 0; k < P.length; k += 2) { const dx = P[k] - x, dy = P[k + 1] - y; if (dx * dx + dy * dy <= R2) n++; }
    return n * 0.5;
  }

  // groundCover or airCover, remembered for the decision under way (this.covers; none outside nextPress()).
  cover(walk, x, y, reach, air) {
    const m = this.covers;
    if (!m) return air ? this.airCover(x, y, reach) : this.groundCover(walk, x, y, reach);
    const k = `${x},${y},${reach},${air ? 1 : 0}`;
    let v = m.get(k);
    if (v === undefined) { v = air ? this.airCover(x, y, reach) : this.groundCover(walk, x, y, reach); m.set(k, v); }
    return v;
  }

  // ---------- the build phase ----------
  // Per tile: the walk tiles within SEE of its centre, and AIR_W times the flight line's length within SEE + 1
  // (groundCover and airCover from every tile at once).
  sight(walk) {
    const f = this.f, C = f.cols, Rw = f.rows, out = new Float64Array(f.N);
    for (const j of walk) {
      const jc = j % C, jr = (j - jc) / C;
      for (let r = Math.max(0, jr - SEE); r <= Math.min(Rw - 1, jr + SEE); r++) for (let c = Math.max(0, jc - SEE); c <= Math.min(C - 1, jc + SEE); c++) {
        if ((c - jc) * (c - jc) + (r - jr) * (r - jr) <= SEE * SEE) out[r * C + c]++;
      }
    }
    const P = this.fly, A = SEE + 1;
    for (let k = 0; k < P.length; k += 2) {
      const px = P[k], py = P[k + 1];
      for (let r = Math.max(0, Math.floor(py - A - 0.5)); r <= Math.min(Rw - 1, Math.ceil(py + A)); r++) for (let c = Math.max(0, Math.floor(px - A - 0.5)); c <= Math.min(C - 1, Math.ceil(px + A)); c++) {
        const dx = px - c - 0.5, dy = py - r - 0.5;
        if (dx * dx + dy * dy <= A * A) out[r * C + c] += AIR_W * 0.5;
      }
    }
    return out;
  }
  // The next free plan tiles that keep the way open (up to cfg.pick of them); of those, the one that sees most of the
  // walk and the flight line takes the gem. Past the plan: the free tile near the zone (or anywhere) that sees most.
  place() {
    const f = this.f, C = f.cols, S = this.sight(this.walkTiles());
    const score = (i) => S[i];
    // the open plan tiles, in plan order; the way is checked (a costly search) only as far as the choice needs: when the
    // best-scoring of the first `pick` keeps it open no other tile can come into the window and beat it
    const open = [];
    for (const i of this.tiles) { const c = i % C; if (!f.whyNotPlace(c, (i - c) / C)) open.push(i); }
    const head = open.slice(0, this.cfg.pick).map((i, k) => [score(i), k, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    let best = -1;
    if (head.length && f.pathOk(head[0][2])) best = head[0][2];
    else {
      let bs = -Infinity, n = 0;
      for (const i of open) {
        if (!f.pathOk(i)) continue;
        const s = score(i);
        if (s > bs) { bs = s; best = i; }
        if (++n >= this.cfg.pick) break;
      }
    }
    if (best < 0) {
      // the plan is full: the free tiles by what they see, the first that keeps the way open
      const cand = [];
      for (let i = 0; i < f.N; i++) {
        const c = i % C, r = (i - c) / C;
        if (f.whyNotPlace(c, r)) continue;
        cand.push([score(i) - (this.zone ? 0.05 * Math.hypot(c - this.zone.c, r - this.zone.r) : 0), i]);
      }
      cand.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      for (const [, i] of cand) if (f.pathOk(i)) { best = i; break; }
    }
    if (best < 0) return null;
    const c = best % C, r = (best - c) / C, p = this.m.players[this.slot];
    return { op: { type: 'place', c, r }, key: 'place', ok: () => p.stage === 'build' && p.lumber > 0 && !f.whyNotPlace(c, r) && f.pathOk(best), done: (x) => { if (x.ok) this.stats.placed++; } };
  }

  // ---------- the choice ----------
  // How much of level k's wave (its 10 creeps' hit points) tower def d standing at (x, y) can take off: every source's
  // damage per second times the seconds it is kept busy.
  share(d, x, y, k, walk) {
    const u = levelCreep(k), sp = tilesPerSec(u), air = isAirTarget(u);
    let v = 0;
    for (const s of sourcesOf(d, u)) v += s.dps * busy(this.cover(walk, x, y, s.reach, air) / sp);
    return v / (u.hp * R.spawn.creepsPerLevel);
  }
  // The defence the field already has (every tower but this round's), as the share of each coming level it can take.
  defence(L, walk, skip) {
    const f = this.f, out = [];
    for (let k = L; k < L + this.cfg.lookahead && k <= LAST; k++) {
      let v = 0;
      for (const t of f.towers) if (!t.removed && !skip.has(t) && !t.def.rock) v += this.share(t.def, t.x, t.y, k, walk) * this.auraBoost(t, skip);
      out.push(v);
    }
    return out;
  }
  // A tower's own auras on its neighbours (towers' attack speed and damage) as a factor on their worth (rough).
  auraBoost(t, skip) {
    let b = 1;
    for (const o of this.f.towers) {
      if (o === t || o.removed || skip.has(o) || !o.def.auras) continue;
      for (const a of o.def.auras) if (a.to === 'towers' && Math.hypot(o.x - t.x, o.y - t.y) * TILE <= a.area) b += (a.atkSpeed || 0) + (a.dmgPct || 0);
    }
    return b;
  }
  // The worth of def d on tower t's tile: its share of each coming level, weighted by how badly the defence needs it
  // there (a level the field already holds counts little), the coming level first.
  value(d, t, L, walk, have) {
    let v = 0;
    for (let k = L, j = 0; k < L + this.cfg.lookahead && k <= LAST; k++, j++) {
      const need = 1 / Math.max(0.25, have[j]);
      v += this.share(d, t.x, t.y, k, walk) * need * (k === L ? NOW_WEIGHT : 1);
    }
    // an aura for towers: what it adds to the kept towers around it
    for (const a of d.auras || []) if (a.to === 'towers') {
      const pct = (a.atkSpeed || 0) + (a.dmgPct || 0);
      for (const o of this.f.towers) if (!o.removed && !o.def.rock && !this.f.placed.includes(o) && Math.hypot(o.x - t.x, o.y - t.y) * TILE <= a.area) {
        v += pct * this.share(o.def, o.x, o.y, L, walk) / Math.max(0.25, have[0]) * NOW_WEIGHT;
      }
    }
    return v;
  }
  live(id) { const st = this.f.sets.get(id); return st ? st.live : 0; }
  // What keeping def d on tower t adds toward a special recipe, in the units of value(): the recipe's last missing part
  // is worth the special (or 0.8 of its first upgrade, the better) standing on t's tile, where Combine Special puts it;
  // with cfg.recipes, before level 10, a missing part of a cheap recipe is worth a share of that special at
  // the zone's centre, the more of its parts held the more. { worth, special (def, when it completes one) }
  recipeWorth(d, t, L, walk, have) {
    const rc = COLLECT_RECIPE.get(d.id);
    if (!rc || this.made.has(rc.result) || this.live(d.id) > 0) return null;
    const held = rc.parts.filter(p => p !== d.id && this.live(p) > 0).length;
    const sp = towerDef(rc.result), up = sp.upgradesTo ? towerDef(sp.upgradesTo) : null;
    const worth = (at) => Math.max(this.value(sp, at, L, walk, have), up ? 0.8 * this.value(up, at, L, walk, have) : 0);
    if (held === rc.parts.length - 1) return { worth: worth(t), special: sp };
    if (!this.cfg.recipes || !EARLY_RECIPES.includes(rc.result) || L >= R.leak.safeBelowLevel) return null;
    if (!held) {   // a new recipe only while fewer than recipeMax are under way
      const open = EARLY_RECIPES.filter(id => !this.made.has(id) && towerDef(id).recipe.parts.some(p => this.live(p) > 0)).length;
      if (open >= this.cfg.recipeMax) return null;
    }
    const at = this.zone ? { x: this.zone.c + 0.5, y: this.zone.r + 0.5 } : t;
    return { worth: this.cfg.recipeW * worth(at) * (held + 1) / rc.parts.length, special: null };
  }
  choose() {
    const f = this.f, p = this.m.players[this.slot], L = p.level, u = levelCreep(L);
    const gems = f.placedGems();
    if (!gems.length) return null;
    const walk = this.walkTiles(), skip = new Set(f.placed), have = this.defence(L, walk, skip);
    const opts = [];
    for (const t of gems) for (const a of f.gemActions(t)) {
      if (a.id === 'keepSlate' || a.id === 'keepSlateCombination') continue;   // a slate is walked over: a hole in the maze
      const d = GEMTD_TOWER_DEFS[a.result], rw = a.id === 'special' ? null : this.recipeWorth(d, t, L, walk, have);
      let v = this.value(d, t, L, walk, have) + (rw ? rw.worth : 0);
      if (a.id === 'special') v *= 2;   // the one-hit: a special now, and its upgrades later
      opts.push({ t, a, d, v, hits: canHurt(d, u) || !!(rw && rw.special && canHurt(rw.special, u)) });
    }
    // from level 10 (one leak loses) or while the field cannot take the coming level, keep only what can hit it
    const strict = L >= R.leak.safeBelowLevel || have[0] < 1.5;
    const pool = strict && opts.some(o => o.hits) ? opts.filter(o => o.hits) : opts;
    let best = null;
    for (const o of pool) if (!best || o.v > best.v) best = o;
    return { op: { type: 'choose', tower: best.t.id, action: best.a.id }, ok: () => p.stage === 'choose', done: (r) => {
      if (!r.ok) return;
      this.stats.chosen[best.a.id] = (this.stats.chosen[best.a.id] || 0) + 1;
      if (best.d.class === 'special') this.made.add(best.d.id);
    } };
  }

  // ---------- during the wave ----------
  // Combine Special on the next completed set.
  combineNext() {
    const f = this.f, t = f.towers.find(x => x.canCombine && !x.removed);
    return t ? { op: { type: 'combineSpecial', tower: t.id }, key: 'combine', ok: () => t.canCombine && !t.removed, done: (r) => {
      if (!r.ok) return;
      this.stats.combined++;
      const o = f.towers.find(x => x.id === r.tower);
      if (o) this.made.add(o.def.id);
    } } : null;
  }
  // The Miner's Swap (its whole mana, back once a level): the tower worth most more on a rock's tile trades places with
  // that rock (both block, so the walk stays as it is), when that adds at least a tenth to the tower's worth.
  swapBest(p) {
    const f = this.f;
    if (p.mana < p.manaMax || f.swapFirst) return null;
    const walk = this.walkTiles(), L = p.level, n = Math.min(this.cfg.lookahead, LAST - L + 1);
    const lv = []; for (let k = L; k < L + n; k++) { const u = levelCreep(k); lv.push({ u, sp: tilesPerSec(u), air: isAirTarget(u) }); }
    const rocks = f.towers.filter(t => t.def.rock && !t.removed && t.removeAt === undefined);
    let best = null;
    for (const t of f.towers) {
      if (t.removed || t.def.rock || t.def.class === 'slate' || t.def.class === 'random' || t.held) continue;
      // share() over the levels, with each level's sources found once for every tile tried
      const src = lv.map(o => ({ ...o, s: sourcesOf(t.def, o.u) }));
      const worth = (x, y) => { let v = 0; for (const o of src) for (const s of o.s) v += s.dps * busy(this.cover(walk, x, y, s.reach, o.air) / o.sp) / (o.u.hp * R.spawn.creepsPerLevel); return v; };
      const here = worth(t.x, t.y);
      for (const r of rocks) {
        const g = worth(r.x, r.y) - here;
        if (g > 0.1 * here && (!best || g > best.g)) best = { t, r, g };
      }
    }
    if (!best) return null;
    const { t, r } = best;
    return { op: { type: 'swap', tower: t.id }, ok: () => p.mana >= p.manaMax && !f.swapFirst && !t.removed && !t.held && !r.removed && r.removeAt === undefined, done: (x) => { if (x.ok) this.swapTo = r; } };
  }
  // The other mark of a swap under way (the first one lapses by itself, its mana back, after R.swap.window seconds: when
  // the rock is gone the bot lets it).
  swapSecond() {
    const f = this.f, r = this.swapTo, there = () => f.swapFirst && r && !r.removed && r.def.rock && r.removeAt === undefined && !f.swapFirst.removed;
    return there() ? { op: { type: 'swap', tower: r.id }, key: 'swapTo', ok: there, done: (x) => { this.swapTo = null; if (x.ok) this.stats.swaps++; } } : null;
  }
  // The cheapest special upgrade not under way: { t, cost }, null if none.
  nextUpgrade() {
    let best = null;
    for (const t of this.f.towers) {
      if (t.removed || !t.def.upgradesTo || t.upgrade) continue;
      const cost = towerDef(t.def.upgradesTo).upgradeCost;
      if (!best || cost < best.cost || (cost === best.cost && t.id < best.t.id)) best = { t, cost };
    }
    return best;
  }
  // The Perfect gem of the kind worth most on the zone's best tiles for the coming levels (the previous target first,
  // so its bonus keeps growing).
  extraTarget(p) {
    if (p.ecPrev && EXTRA_TARGETS.kinds.includes(p.ecPrev.target)) return p.ecPrev.target;
    const walk = this.walkTiles(), at = this.zone ? { x: this.zone.c + 0.5, y: this.zone.r + 0.5 } : { x: this.f.cols / 2, y: this.f.rows / 2 };
    let best = null;
    for (let i = 0; i < GEMTD_KINDS.length; i++) {
      const id = EXTRA_TARGETS.kinds[i], d = towerDef(id);
      let v = 0;
      for (let k = p.level; k < p.level + 4 && k <= LAST; k++) v += this.share(d, at.x, at.y, k, walk);
      if (!best || v > best.v) best = { id, v };
    }
    return best && best.id;
  }
}
