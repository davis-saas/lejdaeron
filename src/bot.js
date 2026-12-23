// Line Tower Wars computer players. new Bot(match, slot, difficulty) plays one slot of a src/match.js Match; call
// bot.tick(dt) after every match.step(dt). A bot only reads state (its own lane, the lanes next to it in the ring and
// the leaderboard: lives and income) and acts only through match.command, exactly like a human at the console.
//
// How it plays:
// - Maze. It builds a serpentine of tower walls across its lane. Walls are candidates scored by how much they lengthen
//   the creep path (a flow-field probe with the wall's missing tiles blocked) per tower still needed, so it finishes
//   the wall that pays off most and never closes the path.
// - Map layouts (Gem TD fields, Tropical Tower Wars areas: docs/SPEC-ltw.md "Map layouts"). The same play on ground
//   of any shape whose creeps walk from a spawn through checkpoints in order to an exit. The walls come from a plan for
//   that area (planMaze: greedy straight walls, each the one that lengthens the whole route most per tower, never one
//   that cuts a leg), shipped in src/bot_plans.js (tools/gen_bot_plans.mjs) or worked out once when the ground is new.
//   Wall gains, route coverage, flyer coverage and how much of its walk a creep has left are measured on the legs.
//   The lane map keeps its templates and every code path above byte for byte.
// - Defence. Every tower, upgrade and replacement is scored by the damage it adds per pass against the creeps the bot
//   expects (what it has seen in its lane plus what the player feeding it can afford), weighted toward the creep types
//   it is weakest against: air, magic immune, Divine armour (chaos damage) and invisible creeps (true sight). Upgrades
//   look ahead through the build tree, so it saves for strong lines instead of stopping at cheap tiers. Selling is rare:
//   only to swap a cheap maze tower for a stronger line late in the game, when no creep is near.
// - Sending. Gold is split between defence and sending by how threatened the lane is. Sends are scored by income
//   payback (the map's per-slot income value against cost and the bounty the target collects) and by how many creeps
//   would get through the target's defence; stronger bots save up for one big send of the unit the next opponent is
//   weakest against and time it away from that lane's Creep Fix. Sends that lower income are only used far ahead.
// - Technology (phase 3). Wisps go into tech buildings at once: hard and insane bots plan the set of buildings whose
//   Elemental lines are worth most against the strong late creeps (tier 2 with its tier 1, two elements deep), normal
//   bots take the best building one at a time, easy bots pick at random. Upgrades and swaps only look at towers whose
//   requirements the bot owns. Rich hard and insane bots also train an Arcade wisp when a building still adds value.
// - Lumber (phase 3). Far ahead, hard and insane bots buy the Arcade's lumber for a lumber send the next opponent cannot
//   kill, then send it. Towers that attackers destroy leave holes in the maze walls, which the wall logic rebuilds.
// - The build phase (docs/SPEC-ltw.md). The bot thinks as usual (its decisions follow match.time), puts all its gold
//   into the maze and raises its tech, and sends nothing until the shrines open. Shop unlocks, Creep Fix and the late
//   game are read on the map's clock (match.playTime).
// - Hands (src/bot_hands.js). A decision only makes plans: the tech it wants, the ranked list of defence purchases, the
//   send under way (a burst it has committed to, payback sends, a push). act() then gives the orders one at a time, as
//   fast as a person of its level could, checking each again at the press. When gold comes in faster than hands can
//   spend it, small purchases count for less (pressWorth), so it moves on to dearer creeps and upgrades.
// - Difficulty sets the reaction delay, how often it thinks, how noisy and short-sighted its choices are, the maze it
//   aims for, how much it saves and how aggressive it is. Decisions run a few times per second on cached evaluations
//   (flow probes and coverage are recomputed only when towers change), so ten bots fit in a browser frame budget.
import { TOWERS, BUILD_ROOTS } from './data/towers.js?v=699a447cb7ee';
import { LTW_UNITS, LTW_SHOPS, LTW_RULES, LTW_CREEP_FIX, LTW_TECH, LTW_TECH_ORDER, LTW_TOWER_STATS, LTW_ARCADE } from './data/ltw.js?v=699a447cb7ee';
import { typeFactor, armorFactor, avgDamage, TILE } from './field.js?v=699a447cb7ee';
import { flowField, INF, LANE_COLS, LANE_ROWS, SPAWN_U, EXIT_U, tileOf, unitSpeed, RESOURCE_MAX } from './lane.js?v=699a447cb7ee';
import { mulberry32 } from './rng.js?v=699a447cb7ee';
import { BOT_PLANS } from './bot_plans.js?v=699a447cb7ee';
import { BotHands, pressWorth } from './bot_hands.js?v=699a447cb7ee';

const COLS = LANE_COLS, ROWS = LANE_ROWS, N = COLS * ROWS;
const SOLD = LTW_SHOPS.flatMap(s => s.units);
const UNIT_IDS = [...SOLD, ...Object.keys(LTW_UNITS).filter(id => !SOLD.includes(id))];   // the 36 sold + hatchlings
const UNITS = UNIT_IDS.map(id => LTW_UNITS[id]);
const NU = UNITS.length;
const UIDX = Object.fromEntries(UNIT_IDS.map((id, i) => [id, i]));
export const UNIT_INDEX = UIDX;
const DEF_IDS = Object.keys(TOWERS);
const DIDX = Object.fromEntries(DEF_IDS.map((id, i) => [id, i]));
const ARCHER = BUILD_ROOTS.find(id => TOWERS[id].name.startsWith('Archer')) || BUILD_ROOTS[0];
const ELEMENTAL = BUILD_ROOTS.find(id => TOWERS[id].name.startsWith('Elemental')) || ARCHER;
const SIGHT_R = (() => { const r = DEF_IDS.map(id => TOWERS[id].trueSight || 0).filter(Boolean); return (r.length ? Math.max(...r) : 900) / TILE; })();
const TT = UNITS.map(u => TILE / Math.max(1, unitSpeed(u.speed)));   // seconds a creep needs per tile (WC3 speed limits)
const FIX = LTW_CREEP_FIX.periods;

// ---------------------------------------------------------------------------------------------------- difficulty
// think       seconds between decisions (jittered +-25%)          lag        seconds before a new creep is noticed
// noise       log-normal error on every score                     pick       picks one of the best `pick` options
// depth       build-tree lookahead for upgrades                   maze       wall template ('serpentine' or 'loose')
// eslots      Elemental slot by each wall's gap                    mazeShare  extra weight on finishing the maze
// defBase/defGain/defMin   defence share of income, how fast threat raises it, and its floor
// forecast    ticks of the feeder's income it prepares for         panic      share of send money moved on danger
// leakShare/leakMemory     defence share for `leakMemory` seconds after losing a life
// horizon     ticks of income a send is valued over               roiMin     lowest payback ratio it sends at
// burst       saves for big sends that push `leakGoal` creeps through, for up to `saveTicks` ticks of income
// weak        reads the next opponent's defence to pick units      prior      weight of what the feeder can afford
// foresight   seconds ahead it expects new shop units               afford     ticks of feeder income a send may cost
// farAhead    income ratio over every opponent that allows income-losing sends
// replace     late swaps of cheap maze towers into the Elemental lines   fixAware  avoids sends the Creep Fix eats
// alpha       share of the kill estimate it trusts                thrift     how well it sees which orders are worth a
//             press when gold comes in faster than its hands can spend it (0: not at all)   (its speed: src/bot_hands.js)
// tech        how wisps are spent: 'random', 'greedy' (best building now) or 'plan' (the best set of buildings)
// lumber      buys Arcade lumber for a lumber send when far ahead     arcadeWisp trains Arcade wisps when rich
export const DIFFICULTY = {
  easy: {
    think: 2.0, lag: 7, noise: 0.45, pick: 3, depth: 1, maze: 'loose', eslots: false, mazeShare: 0.75,
    defBase: 0.5, defGain: 0.25, defMin: 0.35, forecast: 0, panic: 0.4, leakShare: 0.75, leakMemory: 20,
    horizon: 15, roiMin: 0.15, burst: false, leakGoal: 0, saveTicks: 0, weak: false, prior: 0.1, foresight: 0,
    afford: 2, farAhead: Infinity, replace: false, fixAware: false, alpha: 0.6, thrift: 0.15,
    tech: 'random', lumber: false, arcadeWisp: false,
  },
  normal: {
    think: 1.0, lag: 2.5, noise: 0.18, pick: 2, depth: 5, maze: 'serpentine', eslots: true, mazeShare: 0.85,
    defBase: 0.35, defGain: 0.35, defMin: 0.22, forecast: 0.6, panic: 0.7, leakShare: 0.85, leakMemory: 15,
    horizon: 16, roiMin: 0.25, burst: true, leakGoal: 3, saveTicks: 0.3, weak: true, prior: 0.3, foresight: 30,
    afford: 3, farAhead: 4, replace: false, fixAware: false, alpha: 0.6, thrift: 1,
    tech: 'greedy', lumber: false, arcadeWisp: false,
  },
  hard: {
    think: 0.5, lag: 0.8, noise: 0.04, pick: 1, depth: 8, maze: 'serpentine', eslots: true, mazeShare: 0.95,
    defBase: 0.25, defGain: 0.4, defMin: 0.12, forecast: 0.6, panic: 1, leakShare: 0.9, leakMemory: 12,
    horizon: 20, roiMin: 0.2, burst: true, leakGoal: 4, saveTicks: 0.3, weak: true, prior: 0.45, foresight: 90,
    afford: 4, farAhead: 2.5, replace: true, fixAware: true, alpha: 0.6, thrift: 1,
    tech: 'plan', lumber: true, arcadeWisp: true,
  },
  insane: {
    think: 0.25, lag: 0, noise: 0, pick: 1, depth: 8, maze: 'serpentine', eslots: true, mazeShare: 1,
    defBase: 0.22, defGain: 0.45, defMin: 0.1, forecast: 0.6, panic: 1, leakShare: 0.9, leakMemory: 12,
    horizon: 22, roiMin: 0.2, burst: true, leakGoal: 5, saveTicks: 0.3, weak: true, prior: 0.5, foresight: 120,
    afford: 4, farAhead: 2.2, replace: true, fixAware: true, alpha: 0.6, thrift: 1,
    tech: 'plan', lumber: true, arcadeWisp: true,
  },
};
export const DIFFICULTIES = Object.keys(DIFFICULTY);

// ---------------------------------------------------------------------------------------------------- static tables
// Expected damage per second of a tower against one unit type: the WC3 attack/armour table and armour formula,
// targeting (air/ground, magic vs magic immune), splash and bounce against groups, poison, bash, slows and evasion.
// Invisibility and coverage depend on the lane and are applied later.
const SPLASH_K = 1.6, BOUNCE_K = 2.4;
// `u.air` is how the unit is targeted (the map's Targeted As), `u.flying` how it moves: the Phoenix flies over the
// maze but ground-only towers can hit it and the Creep Fix kills it.
function effOf(d, u) {
  if (u.air ? !d.targetsAir : !d.targetsGround) return 0;
  if (d.attackType === 'magic' && u.magicImmune) return 0;
  const hitF = typeFactor(d.attackType, u.armorType) * armorFactor(u.armor);
  const crowd = (u.copies ?? 3) >= 3 ? 1 : 0.4;
  let e = avgDamage(d) / d.cooldown * hitF;
  // shots wasted on overkill: a 2 HP creep takes a whole 3-damage arrow
  const x = u.hp / Math.max(1e-9, avgDamage(d) * hitF);
  if (x < 6) e *= x < 1 ? x : x / Math.ceil(x);
  if (d.bounce) e *= 1 + (BOUNCE_K - 1) * crowd;
  else if (d.splash) e *= 1 + (SPLASH_K - 1) * crowd;
  if (d.bash) e += d.bash.chance / 100 * d.bash.dmg / d.cooldown * hitF;
  if (!u.magicImmune) {
    if (d.poison) e += d.poison.dps;   // spell damage ignores armour
    const slow = Math.max(d.slow ? d.slow.pct : 0, d.poison && d.poison.slow ? d.poison.slow : 0, d.auraSlow ? d.auraSlow.pct : 0);
    if (slow) e *= 1 + slow / 200;     // slowed creeps stay longer in range of every tower
  }
  if (d.immolation && !u.flying) e += d.immolation.dps * 0.5;
  if (u.evasion) e *= 0.9;
  return e;
}
const EFF = DEF_IDS.map(id => Float64Array.from(UNITS, u => effOf(TOWERS[id], u)));
// Tech planning: what each tower type is worth against the strong creeps of the late game (sold units from 2000 gold
// that need no lumber, weighted by the HP a purchase sends), per gold of its whole build chain.
const LATE = UNITS.map(u => (u.sold && u.cost >= 2000 && !u.lumber ? u.hp * (u.copies ?? 3) : 0));
const LATE_SUM = LATE.reduce((a, b) => a + b, 0) || 1;
const POWER = DEF_IDS.map((id, d) => {
  const t = TOWERS[id]; let s = 0;
  for (let i = 0; i < NU; i++) if (LATE[i]) s += LATE[i] / LATE_SUM * EFF[d][i];
  return s * (t.range + 48) / TILE / Math.max(1, t.value) * (1 + 0.15 * t.tier);
});
// Tech requirements as bit masks over the tech buildings (LTW_TECH_ORDER).
const TECH_BIT = Object.fromEntries(LTW_TECH_ORDER.map((id, i) => [id, 1 << i]));
const REQ = DEF_IDS.map(id => ((LTW_TOWER_STATS[id] && LTW_TOWER_STATS[id].requires) || []).reduce((m, r) => m | (TECH_BIT[r] || 0), 0));
const techMaskOf = (list) => (list || []).reduce((m, id) => m | (TECH_BIT[id] || 0), 0);
// Every node of the build tree below a tower type (itself included), with its depth and the tech it needs on the way.
const rootOf = (id) => { let k = id; while (TOWERS[k].from) k = TOWERS[k].from; return k; };
const SUBTREE = DEF_IDS.map(id => {
  const out = [];
  const walk = (k, depth, need) => { const m = need | REQ[DIDX[k]]; out.push([DIDX[k], depth, m]); for (const n of TOWERS[k].upgrades) walk(n, depth + 1, m); };
  walk(id, 0, 0);
  return out;
});
// The Elemental tower's five element branches, each as [node, tech needed] pairs.
const BRANCHES = TOWERS[ELEMENTAL].upgrades.map(k => SUBTREE[DIDX[k]].map(([n, , need]) => [n, need]));
// What a set of tech buildings is worth: the best reachable node of the best branch, plus half the second best.
function techValue(mask) {
  let b1 = 0, b2 = 0;
  for (const br of BRANCHES) {
    let best = 0;
    for (const [n, need] of br) if (!(need & ~mask) && POWER[n] > best) best = POWER[n];
    if (best > b1) { b2 = b1; b1 = best; } else if (best > b2) b2 = best;
  }
  return b1 + 0.5 * b2;
}
const TECH_REQ = LTW_TECH_ORDER.map(id => techMaskOf(LTW_TECH[id].requires));
// Buildings a player owning `mask` can raise now (their tier-1 building owned).
const techOpen = (mask) => LTW_TECH_ORDER.filter((id, i) => !(mask & TECH_BIT[id]) && !(TECH_REQ[i] & ~mask));
// The best set of up to `k` more buildings (each tier 2 with its tier 1), in an order that can be bought.
function planTech(mask, k) {
  const ids = LTW_TECH_ORDER.filter(id => !(mask & TECH_BIT[id]));
  let best = { v: techValue(mask), set: [] };
  const pick = [];
  const rec = (from, m) => {
    if (pick.length) {
      const ok = pick.every(id => !(TECH_REQ[LTW_TECH_ORDER.indexOf(id)] & ~m));
      if (ok) { const v = techValue(m); if (v > best.v + 1e-12) best = { v, set: pick.slice() }; }
    }
    if (pick.length >= k) return;
    for (let i = from; i < ids.length; i++) { pick.push(ids[i]); rec(i + 1, m | TECH_BIT[ids[i]]); pick.pop(); }
  };
  rec(0, mask);
  return best.set.sort((a, b) => LTW_TECH[a].tier - LTW_TECH[b].tier);
}
const RANGES = [...new Set(DEF_IDS.map(id => TOWERS[id].range))].sort((a, b) => a - b);
const RIDX = Object.fromEntries(RANGES.map((r, i) => [r, i]));
const NR = RANGES.length;
const REACH = RANGES.map(r => (r + 48) / TILE);                 // field.js inRange: range + 48
// Tile offsets within a reach (centre to centre), for summing per-tile route weights on map layouts.
const disk = (R) => { const out = [], k = Math.ceil(R); for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++) if (dc * dc + dr * dr <= R * R) out.push(dc, dr); return Int32Array.from(out); };
const DISKS = REACH.map(disk);
const SIGHT_DISK = disk(SIGHT_R);

// Average length of a flyer's straight flight inside a tower's range, over the spawn band of v (static).
const AIR_Y = Array.from({ length: 15 }, (_, i) => 0.5 + (ROWS - 1) * i / 14);
const AIR = new Float64Array(N * NR).fill(-1);
function airCov(i, ri) {
  const k = i * NR + ri;
  if (AIR[k] >= 0) return AIR[k];
  const c = i % COLS, r = (i - c) / COLS, R = REACH[ri], xc = c + 0.5, yc = r + 0.5;
  let s = 0;
  for (const y of AIR_Y) {
    const dy = y - yc; if (Math.abs(dy) >= R) continue;
    const h = Math.sqrt(R * R - dy * dy), a = Math.max(1, xc - h), b = Math.min(EXIT_U, xc + h);
    if (b > a) s += b - a;
  }
  return (AIR[k] = s / AIR_Y.length);
}

// Maze templates: walls across the lane, gaps alternating between the two edges.
//   serpentine: an 8-tile wall (a one-tile gap) every 2 columns (20 walls, 160 towers, ~193-tile path against 41 open)
//   loose:      a 6-tile wall (a three-tile gap) every 3 columns (13 walls, 78 towers, ~82-tile path), the easy bots'.
//               78 towers is what it had on the map's 8-row lanes; walls of 7 (91 towers, ~106 tiles) made easy bots
//               so hard to break that in 4-bot rings they often outlived the normal ones
function makeTemplate(kind, flip) {
  const [first, step, span] = kind === 'loose' ? [3, 3, ROWS - 3] : [3, 2, ROWS - 1];
  const walls = [];
  for (let c = first, w = 0; c < EXIT_U; c += step, w++) {
    const gapLow = (w % 2 === 0) !== flip;          // the gap is at v = 0 (and the wall at the high v side)
    const tiles = [];
    for (let r = 0; r < ROWS; r++) if (gapLow ? r >= ROWS - span : r < span) tiles.push(r * COLS + c);
    // gap-side end last: an unfinished wall then still forces most of the detour
    if (gapLow) tiles.reverse();
    walls.push({ c, tiles, gapTile: gapLow ? (ROWS - span) * COLS + c : (span - 1) * COLS + c });
  }
  return walls;
}

const hashTowers = (towers) => {
  let h = towers.length | 0;
  for (const t of towers) h = Math.imul(h ^ (t.id * 97 + DIDX[t.def.id] * 7 + (t.sellAt !== undefined ? 3 : 0)), 16777619) >>> 0;
  return h;
};
// Average walk (tiles) from the spawn zone to the exit over the spawn rows: creeps spawn at a random v, so a single
// wall already lengthens the average walk even though the creeps spawning by its gap skip it. Infinity if blocked.
const spawnPath = (dist) => {
  let s = 0;
  for (let r = 0; r < ROWS; r++) { const v = dist[r * COLS + SPAWN_U - 1]; if (v >= INF) return Infinity; s += v; }
  return s / ROWS / 10;
};

// ---------------------------------------------------------------------------------------------------- map layouts
// The other map layouts (docs/SPEC-ltw.md "Map layouts"): an area of any shape whose ground creeps walk from a spawn
// through checkpoints in order to an exit. The bot sees one as a Geom: the grid, which tiles take a tower and which
// can be walked, the route's segments (from the spawn or a checkpoint to the next checkpoint or the exit, each a set of
// tiles) and the flyers' line. The lane map has no Geom and keeps its templates and code paths exactly.
const G_ORTHO = 10, G_DIAG = 14;
const GNB = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, -1], [1, 1], [-1, -1], [-1, 1]];
export class Geom {
  // build, walk: per tile 1/0 (row-major, cols wide); segs: [{ from: [tile], to: [tile] }] in route order;
  // air: the flyers' polyline in tile coordinates [[x, y], ...], or several as [{ line, weight }] (one per spawn group)
  constructor({ cols, rows, build, walk, segs, air, key }) {
    const N = cols * rows;
    this.cols = cols; this.rows = rows; this.N = N;
    this.build = Uint8Array.from(build); this.walk = Uint8Array.from(walk);
    for (let i = 0; i < N; i++) if (this.build[i]) this.walk[i] = 1;
    this.segs = segs.map(s => {
      const from = Int32Array.from(s.from.filter(i => i >= 0 && i < N)), to = Int32Array.from(s.to.filter(i => i >= 0 && i < N));
      const mark = new Uint8Array(N); for (const i of from) mark[i] = 1;
      return { from, to, mark, weight: s.weight ?? 1, leg: s.leg ?? null };
    });
    const lines = !air ? [] : Array.isArray(air[0]) ? [{ line: air, weight: 1 }] : air;
    this.air = lines.filter(a => a.line && a.line.length > 1);
    this.heap = new Int32Array(N * 8 + 16);
    this.tmp = new Int32Array(N);
    this.key = key || geomKey(this);
    this.plans = {};
    // flyers: points every quarter tile along their lines (weighted by the line's share of the flyers), for coverage
    const pts = [];
    let airLen = 0;
    for (const { line, weight } of this.air) for (let k = 0; k + 1 < line.length; k++) {
      const [x0, y0] = line[k], [x1, y1] = line[k + 1], d = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(d * 4));
      for (let j = 0; j < n; j++) pts.push(x0 + (x1 - x0) * (j + 0.5) / n, y0 + (y1 - y0) * (j + 0.5) / n, d / n * weight);
      airLen += d * weight;
    }
    this.airPts = Float64Array.from(pts); this.airLen = Math.max(1, airLen);
    this.airCache = new Float64Array(N * NR).fill(-1);
  }
  passable(blocked, j) { return this.walk[j] && !blocked[j]; }
  // Dijkstra over the 8-connected grid (no corner cutting, octile costs like src/lane.js) from `seeds`; with `stop` (a
  // tile mark) it returns the distance (x10) of the first marked tile reached, else fills `dist` and returns INF.
  dist(blocked, seeds, dist, stop = null) {
    const C = this.cols, R = this.rows, N = this.N, heap = this.heap, walk = this.walk;
    dist.fill(INF);
    let n = 0;
    const push = (v) => { let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (heap[p] <= v) break; heap[i] = heap[p]; i = p; } heap[i] = v; };
    const pop = () => {
      const top = heap[0], v = heap[--n]; let i = 0;
      for (;;) { let l = 2 * i + 1; if (l >= n) break; if (l + 1 < n && heap[l + 1] < heap[l]) l++; if (heap[l] >= v) break; heap[i] = heap[l]; i = l; }
      heap[i] = v; return top;
    };
    for (const i of seeds) if (walk[i] && !blocked[i] && dist[i] !== 0) { dist[i] = 0; push(i); }
    while (n > 0) {
      const key = pop(), i = key % N, d = (key - i) / N;
      if (d > dist[i]) continue;
      if (stop && stop[i]) return d;
      const c = i % C, r = (i - c) / C;
      for (let k = 0; k < 8; k++) {
        const dc = GNB[k][0], dr = GNB[k][1], nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= C || nr >= R) continue;
        const j = nr * C + nc;
        if (!walk[j] || blocked[j]) continue;
        if (dc && dr) { const a = r * C + nc, b = nr * C + c; if (!walk[a] || blocked[a] || !walk[b] || blocked[b]) continue; }
        const nd = d + (dc && dr ? G_DIAG : G_ORTHO);
        if (nd < dist[j]) { dist[j] = nd; push(nd * N + j); }
      }
    }
    return INF;
  }
  // Walking length (tiles) of segment k with `blocked` towers; Infinity when it is cut.
  // (weighted by the leg's share of the creeps).
  segLen(blocked, k) {
    const s = this.segs[k];
    const d = this.dist(blocked, s.to, this.tmp, s.mark);
    return d >= INF ? Infinity : d / G_ORTHO * s.weight;
  }
  routeLen(blocked) {
    let t = 0;
    for (let k = 0; k < this.segs.length; k++) { const l = this.segLen(blocked, k); if (l === Infinity) return Infinity; t += l; }
    return t;
  }
  // One shortest walk of segment k: its tiles in order, and its length. `dist` is filled with the distances to its end,
  // unless `field` (the engine's distance field of the same leg, for the same towers) is given and used instead.
  trace(blocked, k, dist, field = null) {
    const s = this.segs[k], C = this.cols, R = this.rows;
    if (field) dist = field; else this.dist(blocked, s.to, dist);
    let i = -1, best = INF;
    for (const f of s.from) if (dist[f] < best) { best = dist[f]; i = f; }
    const out = [];
    if (i < 0) return { tiles: out, len: Infinity };
    for (let guard = 0; guard < this.N && i >= 0; guard++) {
      out.push(i);
      if (dist[i] === 0) break;
      const c = i % C, r = (i - c) / C;
      let nb = -1, bd = INF;
      for (let q = 0; q < 8; q++) {
        const dc = GNB[q][0], dr = GNB[q][1], nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= C || nr >= R) continue;
        const j = nr * C + nc;
        if (dist[j] >= dist[i]) continue;
        if (dc && dr) { const a = r * C + nc, b = nr * C + c; if (!this.passable(blocked, a) || !this.passable(blocked, b)) continue; }
        const v = dist[j] + (dc && dr ? G_DIAG : G_ORTHO);
        if (v < bd) { bd = v; nb = j; }
      }
      i = nb;
    }
    return { tiles: out, len: best / G_ORTHO * s.weight };
  }
  // Route length of a flyer's line within reach of tile i at range index ri.
  airCov(i, ri) {
    const k = i * NR + ri;
    let v = this.airCache[k];
    if (v >= 0) return v;
    const c = i % this.cols, r = (i - c) / this.cols, x = c + 0.5, y = r + 0.5, R2 = REACH[ri] * REACH[ri], P = this.airPts;
    v = 0;
    for (let j = 0; j < P.length; j += 3) { const dx = P[j] - x, dy = P[j + 1] - y; if (dx * dx + dy * dy <= R2) v += P[j + 2]; }
    return (this.airCache[k] = v);
  }
}
function geomKey(g) {
  let h = 0x811c9dc5;
  const fold = (x) => { h = Math.imul(h ^ x, 16777619) >>> 0; };
  fold(g.cols); fold(g.rows);
  for (let i = 0; i < g.N; i++) fold(g.build[i] * 2 + g.walk[i]);
  for (const s of g.segs) { fold(-1); for (const i of s.from) fold(i); fold(-2); for (const i of s.to) fold(i); }
  return h.toString(36);
}

// The maze a bot aims for on a layout, worked out once per area shape and maze kind (and shared by every bot in the
// process): a greedy choice of straight walls. A candidate wall is a run of free buildable tiles along a row or a
// column, anchored at one end of the run with its gap (one tile, three for 'loose') at the other, or the whole run
// when the creeps can already pass round one of its ends. Each round takes the wall that lengthens the whole route
// (spawn, every checkpoint in order, exit) most per tower, never one that cuts it, until no wall adds enough. Only
// walls across the current route can lengthen it, so only those are measured, and only on the segments they cross.
const LAYOUT_OPEN = 2;            // walls a bot builds at once on a map layout
const PLAN_KINDS = { serpentine: { gap: 1, minGain: 0.2 }, loose: { gap: 3, minGain: 0.55 } };
export const PLAN_KIND_IDS = Object.keys(PLAN_KINDS);
const PLANS = new Map();   // geom key + kind -> plan
export function planMaze(G, kind, { fresh = false } = {}) {
  const ck = G.key + ':' + kind;
  if (PLANS.has(ck) && !fresh) return PLANS.get(ck);
  const { gap, minGain } = PLAN_KINDS[kind] || PLAN_KINDS.serpentine;
  const C = G.cols, R = G.rows, N = G.N, S = G.segs.length, blocked = new Uint8Array(N);
  const dist = new Int32Array(N), marks = new Uint32Array(N), segL = new Float64Array(S);
  const retrace = () => {
    marks.fill(0);
    for (let k = 0; k < S; k++) {
      const t = G.trace(blocked, k, dist); segL[k] = t.len;
      const bit = 1 << (k & 31);
      for (let j = 0; j < t.tiles.length; j++) {
        const i = t.tiles[j]; marks[i] |= bit;
        if (j + 1 < t.tiles.length) {   // a diagonal step also needs both corner tiles free
          const n = t.tiles[j + 1], c0 = i % C, r0 = (i - c0) / C, c1 = n % C, r1 = (n - c1) / C;
          if (c0 !== c1 && r0 !== r1) { marks[r0 * C + c1] |= bit; marks[r1 * C + c0] |= bit; }
        }
      }
    }
  };
  retrace();
  const open = segL.reduce((a, b) => a + b, 0);
  let len = open;
  const walls = [];
  for (let round = 0; round < 400; round++) {
    let best = null;
    for (const horiz of [true, false]) {
      const nLines = horiz ? R : C, along = horiz ? C : R;
      const at = (line, x) => horiz ? line * C + x : x * C + line;
      for (let line = 0; line < nLines; line++) for (let x = 0; x < along;) {
        const free = (k) => G.build[at(line, k)] && !blocked[at(line, k)];
        if (!free(x)) { x++; continue; }
        let b = x; while (b + 1 < along && free(b + 1)) b++;
        const a = x; x = b + 1;
        let touch = 0; for (let k = a; k <= b; k++) touch |= marks[at(line, k)];
        if (!touch || b - a + 1 < 2) continue;
        const pass = (k) => k >= 0 && k < along && G.walk[at(line, k)] && !blocked[at(line, k)];
        const openLow = pass(a - 1), openHigh = pass(b + 1);
        const tries = [];
        if (openLow || openHigh) tries.push([a, b, openLow]);
        if (!openHigh && b - gap - a + 1 >= 2) tries.push([a, b - gap, false]);   // gap at the high end
        if (!openLow && b - (a + gap) + 1 >= 2) tries.push([a + gap, b, true]);   // gap at the low end
        for (const [lo, hi, gapLow] of tries) {
          let tm = 0; for (let k = lo; k <= hi; k++) tm |= marks[at(line, k)];
          if (!tm) continue;
          for (let k = lo; k <= hi; k++) blocked[at(line, k)] = 1;
          let gain = 0;
          for (let s = 0; s < S && gain !== -Infinity; s++) if (tm & (1 << (s & 31))) { const l = G.segLen(blocked, s); gain = l === Infinity ? -Infinity : gain + l - segL[s]; }
          for (let k = lo; k <= hi; k++) blocked[at(line, k)] = 0;
          if (!(gain > 0)) continue;
          const score = gain / (hi - lo + 1);
          if (!best || score > best.score + 1e-9) best = { score, gain, horiz, line, lo, hi, gapLow, at };
        }
      }
    }
    if (!best || best.score < minGain) break;
    const tiles = [];
    // the gap-side end last: an unfinished wall still forces most of the detour
    if (best.gapLow) for (let k = best.hi; k >= best.lo; k--) tiles.push(best.at(best.line, k));
    else for (let k = best.lo; k <= best.hi; k++) tiles.push(best.at(best.line, k));
    for (const i of tiles) blocked[i] = 1;
    walls.push({ tiles, gapTile: tiles[tiles.length - 1], gain: best.gain });
    retrace();
    len = segL.reduce((a, b) => a + b, 0);
  }
  const plan = { walls, len, open, towers: walls.reduce((s, w) => s + w.tiles.length, 0) };
  PLANS.set(ck, plan);
  return plan;
}

// The plan for a layout: the shipped one when it was made for exactly this ground, else worked out now (once).
export function planOf(G, kind) {
  const ck = G.key + ':' + (PLAN_KINDS[kind] ? kind : 'serpentine');
  const p = BOT_PLANS[ck];
  if (p && !PLANS.has(ck)) {
    const walls = p.walls.map(tiles => ({ tiles: tiles.slice(), gapTile: tiles[tiles.length - 1] }));
    PLANS.set(ck, { walls, len: p.len, open: p.open, towers: walls.reduce((s, w) => s + w.tiles.length, 0) });
  }
  return planMaze(G, kind);
}

// The Geom of a lane on another map layout, or null for the lane map. Reads the engine's layout description (see
// docs/SPEC-ltw.md "Map layouts").
const GEOMS = new WeakMap();
export function geomOf(lane) {
  if (!lane) return null;
  if (GEOMS.has(lane)) return GEOMS.get(lane);
  const g = readLayout(lane);
  GEOMS.set(lane, g);
  return g;
}
// The engine's layout (src/maps.js): mask rows ('.' buildable, ',' walkable, '#' wall), spawn / exit tiles, ordered
// checkpoints (each a list of tiles) and the flyers' waypoints after the spawn point. A spawn made of separate groups
// (a middle area of Tropical Tower Wars is fed from two passages, a creep picks one) becomes one first leg per group,
// each weighted by its share, so a wall counts for what it adds to the average walk.
function readLayout(lane) {
  const L = lane.layout;
  if (!L || L.straight || L.id === 'ltw' || !Array.isArray(L.mask)) return null;
  const cols = L.cols, rows = L.rows, N = cols * rows;
  const build = new Uint8Array(N), walk = new Uint8Array(N);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const ch = L.mask[r][c];
    build[r * cols + c] = ch === '.' ? 1 : 0; walk[r * cols + c] = ch === '#' ? 0 : 1;
  }
  const idx = (list) => list.map(([c, r]) => r * cols + c);
  const spawn = idx(L.spawn), cps = (L.checkpoints || []).map(idx), exit = idx(L.exit);
  // spawn groups: 8-connected pieces of the spawn tiles
  const inSpawn = new Set(spawn), seen = new Set(), groups = [];
  for (const i of spawn) {
    if (seen.has(i)) continue;
    const g = [i]; seen.add(i);
    for (let k = 0; k < g.length; k++) {
      const c = g[k] % cols, r = (g[k] - c) / cols;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const j = (r + dr) * cols + c + dc;
        if (c + dc >= 0 && c + dc < cols && r + dr >= 0 && r + dr < rows && inSpawn.has(j) && !seen.has(j)) { seen.add(j); g.push(j); }
      }
    }
    groups.push(g);
  }
  const first = cps.length ? cps[0] : exit, segs = [];
  // a creep enters on a spawn tile drawn at random, so a group's share is its share of the tiles
  for (const g of groups) segs.push({ from: g, to: first, weight: g.length / spawn.length, leg: 0 });
  const chain = [...cps, exit];
  for (let k = 0; k + 1 < chain.length; k++) segs.push({ from: chain[k], to: chain[k + 1], weight: 1, leg: k + 1 });
  const air = groups.map(g => {
    let sx = 0, sy = 0; for (const i of g) { sx += i % cols + 0.5; sy += Math.floor(i / cols) + 0.5; }
    return { line: [[sx / g.length, sy / g.length], ...(L.fly || [])], weight: g.length / spawn.length };
  });
  return new Geom({ cols, rows, build, walk, segs, air, key: L.id + ':' + geomKey({ cols, rows, N, build, walk, segs }) });
}

// ---------------------------------------------------------------------------------------------------- lane view
// What a bot knows about one lane: the creep route, how much of it each spot covers at each range, true-sight
// coverage, and per unit type the HP the lane's towers can take off a group in one pass. Recomputed only when the
// lane's towers change.
export class LaneView {
  constructor(lane) {
    this.lane = lane; this.fv = -1; this.sig = -1;
    this.geo = geomOf(lane);                     // null on the lane map
    this.cols = this.geo ? this.geo.cols : COLS;
    this.gc = new Float64Array((this.geo ? this.geo.N : N) * NR);
    this.marks = null; this.segL = null;
    this.routeX = new Float64Array(0); this.routeY = new Float64Array(0); this.routeW = new Float64Array(0);
    this.routeLen = 1; this.path = 41; this.sighted = new Uint8Array(0); this.sight = 1;
    this.kp = new Float64Array(NU); this.kpNon = new Float64Array(NU); this.kpOk = new Uint8Array(NU);
    this.live = [];
  }
  update() {
    const L = this.lane;
    if (L.flowVersion !== this.fv && this.geo) this.updateRoute();
    else if (L.flowVersion !== this.fv) {
      this.fv = L.flowVersion;
      const route = L.route(1, ROWS >> 1);
      const n = route.length;
      this.routeX = new Float64Array(n); this.routeY = new Float64Array(n); this.routeW = new Float64Array(n);
      let len = 0;
      for (let k = 0; k < n; k++) {
        const [c, r] = route[k];
        this.routeX[k] = c + 0.5; this.routeY[k] = r + 0.5;
        const w = k + 1 < n ? Math.hypot(route[k + 1][0] - c, route[k + 1][1] - r) : 1;
        this.routeW[k] = w; len += w;
      }
      this.routeLen = Math.max(1, len);
      this.path = spawnPath(L.flow);
      this.gc.fill(-1);
      this.sig = -1;
    }
    const sig = hashTowers(L.towers);
    if (sig !== this.sig) {
      this.sig = sig;
      this.live = L.towers.filter(t => t.sellAt === undefined);
      this.kpOk.fill(0);
      // true-sight coverage of the route
      const n = this.routeX.length, seen = new Uint8Array(n);
      let w = 0;
      for (const t of this.live) {
        if (!t.def.trueSight) continue;
        const R = t.def.trueSight / TILE;
        for (let k = 0; k < n; k++) if (!seen[k] && Math.hypot(this.routeX[k] - t.x, this.routeY[k] - t.y) <= R) { seen[k] = 1; w += this.routeW[k]; }
      }
      this.sighted = seen; this.sight = w / this.routeLen;
      if (this.geo) {   // route length on each tile that no true sight covers yet
        const uw = this.unseenW = new Float64Array(this.geo.N);
        for (let k = 0; k < n; k++) if (!seen[k]) uw[Math.floor(this.routeY[k]) * this.cols + Math.floor(this.routeX[k])] += this.routeW[k];
      }
    }
  }
  // On a map layout: one shortest walk of every leg with the lane's towers, weighted by the leg's share of the creeps
  // (the first legs of a spawn made of separate groups), the legs' lengths and which tiles each leg's walk uses.
  updateRoute() {
    const L = this.lane, G = this.geo, S = G.segs.length;
    this.fv = L.flowVersion;
    const dist = new Int32Array(G.N), marks = new Uint32Array(G.N), segL = new Float64Array(S);
    const X = [], Y = [], W = [];
    // the engine's own leg fields when it has them (the same grid rules, already up to date with the towers)
    const F = Array.isArray(L.flows) && L.flows.length === L.legs && L.flows.every(f => f && f.length === G.N) ? L.flows : null;
    let len = 0;
    for (let k = 0; k < S; k++) {
      const leg = G.segs[k].leg;
      const t = G.trace(L.blocked, k, dist, F && leg !== null && leg < F.length ? F[leg] : null), wt = G.segs[k].weight, bit = 1 << (k & 31), tiles = t.tiles;
      segL[k] = t.len;
      for (let j = 0; j < tiles.length; j++) {
        const i = tiles[j], c = i % G.cols, r = (i - c) / G.cols;
        marks[i] |= bit;
        X.push(c + 0.5); Y.push(r + 0.5);
        if (j + 1 < tiles.length) {
          const n = tiles[j + 1], c1 = n % G.cols, r1 = (n - c1) / G.cols;
          W.push(Math.hypot(c1 - c, r1 - r) * wt);
          if (c1 !== c && r1 !== r) { marks[r * G.cols + c1] |= bit; marks[r1 * G.cols + c] |= bit; }   // corner tiles of a diagonal step
        } else W.push(wt);
      }
      len += t.len;
    }
    this.routeX = Float64Array.from(X); this.routeY = Float64Array.from(Y); this.routeW = Float64Array.from(W);
    this.routeLen = Math.max(1, W.reduce((a, b) => a + b, 0));
    const tw = this.tileW = new Float64Array(G.N);   // route length on each tile
    for (let k = 0; k < X.length; k++) tw[Math.floor(Y[k]) * G.cols + Math.floor(X[k])] += W[k];
    this.path = Number.isFinite(len) ? len : G.segs.length * 10;
    this.marks = marks; this.segL = segL;
    this.gc.fill(-1);
    this.sig = -1;
  }
  // Route length within reach of tile i at range index ri.
  ground(i, ri) {
    const k = i * NR + ri;
    let v = this.gc[k];
    if (v >= 0) return v;
    if (this.geo) return (this.gc[k] = this.diskSum(this.tileW, i, DISKS[ri]));
    const c = i % this.cols, r = (i - c) / this.cols, x = c + 0.5, y = r + 0.5, R = REACH[ri], R2 = R * R;
    const X = this.routeX, Y = this.routeY, W = this.routeW;
    v = 0;
    for (let j = 0; j < X.length; j++) { const dx = X[j] - x, dy = Y[j] - y; if (dx * dx + dy * dy <= R2) v += W[j]; }
    return (this.gc[k] = v);
  }
  // Sum of a per-tile array over the tiles whose centres are within a disk (offsets) of tile i's centre.
  diskSum(a, i, D) {
    const C = this.geo.cols, R = this.geo.rows, c = i % C, r = (i - c) / C;
    let v = 0;
    for (let k = 0; k < D.length; k += 2) {
      const cc = c + D[k], rr = r + D[k + 1];
      if (cc >= 0 && rr >= 0 && cc < C && rr < R) v += a[rr * C + cc];
    }
    return v;
  }
  cov(i, ri, flying) { return flying ? (this.geo ? this.geo.airCov(i, ri) : airCov(i, ri)) : this.ground(i, ri); }
  // HP of unit type ui the lane can take off a group in one pass (towers busy while the group is in range).
  kpOf(ui) {
    if (this.kpOk[ui]) return this.kp[ui];
    const u = UNITS[ui], fly = !!u.flying;
    let all = 0, ts = 0;
    for (const t of this.live) {
      const e = EFF[DIDX[t.def.id]][ui];
      if (!e) continue;
      const v = e * this.cov(t.r * this.cols + t.c, RIDX[t.def.range], fly);
      if (t.def.trueSight) ts += v; else all += v;
    }
    this.kpNon[ui] = all * TT[ui];                  // from towers that need another tower's true sight
    const total = u.invisible ? ts + all * this.sight : ts + all;
    this.kp[ui] = total * TT[ui]; this.kpOk[ui] = 1;
    return this.kp[ui];
  }
  // How much of the route (fraction) is still ahead of a creep; 1 at the spawn.
  remaining(c) {
    if (this.geo) {
      const left = this.lane.remaining(c), all = c.def.flying ? this.geo.airLen : this.path;
      return Number.isFinite(left) ? Math.max(0.05, Math.min(1, left / Math.max(1, all))) : 1;
    }
    if (c.def.flying) return Math.max(0.05, (EXIT_U - c.x) / (EXIT_U - 1));
    const d = this.lane.flow[tileOf(c)];
    return d >= INF ? 1 : Math.max(0.05, Math.min(1, d / 10 / Math.max(1, this.path)));
  }
  // Load: the creeps in the lane as a multiple of what the lane can kill in the rest of their walk (>1: leaks likely).
  // The per-pass capacity is for one group; creeps strung out along the route meet the towers one after another.
  load(alpha, filter = null) {
    let rho = 0, lo = 1, hi = 0, n = 0;
    for (const c of this.lane.creeps) {
      if (c.dead || (filter && !filter(c))) continue;
      const ui = UIDX[c.def.id]; if (ui === undefined) continue;
      const rem = this.remaining(c);
      if (rem < lo) lo = rem; if (rem > hi) hi = rem; n++;
      rho += c.hp / (alpha * this.kpOf(ui) * rem + 1);
    }
    if (n > 1) rho /= Math.min(3, 1 + (hi - lo) * this.path / 40);
    return rho;
  }
  // How much of the towers' time the creeps already in the lane take up, for ground and for air (0..1 each).
  // Creeps the towers cannot hit at all take none of it (they leak, but leave the towers free for other creeps).
  busy(alpha) {
    let g = 0, a = 0;
    for (const c of this.lane.creeps) {
      if (c.dead) continue;
      const ui = UIDX[c.def.id]; if (ui === undefined) continue;
      const kp = this.kpOf(ui);
      if (!(kp > 0)) continue;
      const f = Math.min(1, c.hp / (alpha * kp * this.remaining(c)));
      if (UNITS[ui].air) a += f; else g += f;   // by target class: what ties up anti-air towers
    }
    return { ground: Math.min(1, g / 3), air: Math.min(1, a / 3) };
  }
}

// ---------------------------------------------------------------------------------------------------- the bot
const TICK = LTW_RULES.incomeInterval;   // seconds an income tick covers
const STREAM = 0.3;                      // the part of a creep's walk that lies in one tower's reach, for a send spread over seconds
const UNDER_FIRE = 5;                    // s: a tower shot down this soon after it was built is not rebuilt at once, but this much later
const clock = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();   // timing stats only
export class Bot {
  constructor(match, slot, difficulty = 'normal', { seed } = {}) {
    if (!match.player(slot)) throw new Error(`Bot: no player in slot ${JSON.stringify(slot)} (slots are integers)`);
    this.m = match; this.slot = slot;
    this.level = DIFFICULTY[difficulty] ? difficulty : 'normal';
    // a difficulty may tune itself for a map layout (`maps: { ttw: {...} }`); the lane map always plays the base
    const base = DIFFICULTY[this.level], tune = base.maps && base.maps[match.map];
    this.cfg = tune ? { ...base, ...tune } : base;
    const s = (seed ?? match.seed ?? 1) >>> 0;
    this.rng = mulberry32((Math.imul(s, 2654435761) ^ Math.imul(slot + 1, 40503) ^ (DIFFICULTIES.indexOf(this.level) + 1) * 977) >>> 0);
    this.geo = geomOf(match.lanes[slot]);        // a map layout's area, or null on the lane map
    this.cols = this.geo ? this.geo.cols : COLS;
    const flip = this.rng() < 0.5;
    this.walls = this.geo ? planOf(this.geo, this.cfg.maze).walls.map(w => ({ tiles: w.tiles.slice(), gapTile: w.gapTile }))
      : makeTemplate(this.cfg.maze, flip);
    this.templateTiles = new Set(this.walls.flatMap(w => w.tiles));
    // Elemental slots: the tile by each wall's gap, built last and straight as an Elemental (the strong lines start
    // there), so the maze needs no sells to get them; until then the gap is just one tile wider
    this.eslots = new Set(this.cfg.eslots ? this.walls.map(w => w.gapTile) : []);
    this.views = new Map();
    this.hands = new BotHands(match, this.level, Math.imul(s, 31) + slot, (op) => this.cmd(op));
    this.nextThink = this.cfg.think * this.rng();
    this.phase = match.phase; this.idle = true;
    this.todo = null;            // the last decision's defence purchases, best first: { list, top }
    this.burst = null;           // the big send under way: { id, u, left, to }
    this.sends = null;           // the payback sends (and the push) of the last decision: { opts, full, best, bank }
    this.pushing = false; this.techWait = 0; this.wispDue = false; this.lastSend = null;
    this.defAcc = 0; this.sendAcc = 0; this.lastGold = null;
    this.seen = new Map(); this.obs = new Float64Array(NU); this.obsT = 0;
    this.lastLives = null; this.leakT = -1e9; this.share = 0.8;
    this.retry = new Map();      // tile -> time before which a refused build is not retried
    this.builtAt = new Map();    // maze tile -> when it was last built on (see UNDER_FIRE)
    this.usable = Infinity;      // the most gold the hands can put into the defence for now (defend())
    this.prefer = new Map();     // tile -> root to build there (after a swap sale)
    this.wallCache = { fv: -1, gains: null };
    this.lastSwap = -1e9; this.lastSwapLook = -1e9; this.saving = null; this.saveBlock = 0; this.refund = 0; this.sightMemo = new Map();
    this.sale = null;            // the swap sale in its 1 s delay: { t, gold }
    this.W = new Float64Array(NU); this.G = new Float64Array(DEF_IDS.length); this.A = new Float64Array(DEF_IDS.length);
    this.kpMix = 0; this.need = 0; this.danger = 0;
    this.techMask = 0; this.lumberGoal = null;
    this.stats = { thinks: 0, commands: 0, failed: 0, builds: 0, upgrades: 0, sells: 0, sends: 0, sendGold: 0,
      defGold: 0, bursts: 0, pushes: 0, lastOk: 0, ms: 0, maxMs: 0, why: {}, tech: 0, lumber: 0, lumberSends: 0, wisps: 0 };
  }

  // ---------- driving ----------
  // Call after every match.step(dt). Decisions follow the match clock, so a replay with the same calls is identical.
  tick(dt = 0) {
    const m = this.m, p = m.players[this.slot];
    if (!p || !p.alive || p.left || (m.phase !== 'playing' && m.phase !== 'prep')) return;   // a kicked bot gives no more orders
    if (m.phase !== this.phase) { this.phase = m.phase; this.hands.notice(); }   // the shrines have opened
    if (m.time + 1e-9 >= this.nextThink) {
      this.nextThink = m.time + this.cfg.think * (0.75 + 0.5 * this.rng());
      this.think();
      this.idle = false;
    }
    if (!this.idle) this.idle = !this.hands.tick(() => this.nextPress(p));
  }
  cmd(op) {
    const p = this.m.players[this.slot], gold = p.gold, r = this.m.command(this.slot, op);
    if (this.lastGold !== null) this.lastGold -= gold - p.gold;   // what it spends is not income (accounts())
    this.stats.commands++;
    if (r.ok) this.stats.lastOk = this.m.time;
    else { this.stats.failed++; this.stats.why[r.why] = (this.stats.why[r.why] || 0) + 1; }
    return r;
  }
  view(slot) {
    let v = this.views.get(slot);
    if (!v || v.lane !== this.m.lanes[slot]) { v = new LaneView(this.m.lanes[slot]); this.views.set(slot, v); }
    v.update();
    return v;
  }
  noise() {   // log-normal score error
    const s = this.cfg.noise; if (!s) return 1;
    const u = Math.max(1e-9, this.rng()), v = this.rng();
    return Math.exp(s * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
  }
  // The living slot that sends into this lane (the previous one in the ring).
  feeder() {
    const m = this.m;
    for (const s of m.ring) if (s !== this.slot && m.players[s].alive && m.next(s) === this.slot) return s;
    return null;
  }

  think() {
    const t0 = clock();
    this.stats.thinks++;
    const m = this.m, p = m.players[this.slot];
    this.me = this.view(this.slot);
    this.techMask = techMaskOf(p.tech);
    this.observe(p);
    this.accounts(p);
    this.defend(p);
    this.attack(p);
    this.wispDue = this.wantsWisp(p);
    this.lastGold = p.gold;
    const dt = clock() - t0;
    this.stats.ms += dt; if (dt > this.stats.maxMs) this.stats.maxMs = dt;
  }

  // ---------- the next order ----------
  // What the hands do next (src/bot_hands.js), or null: wisps first, then the defence or the sends, whichever has the
  // more gold waiting for the income it gets; the defence before that when creeps are getting through or a sold tower
  // left a hole in the maze. A burst it has begun goes out whole unless its own lane is falling.
  nextPress(p) {
    const tech = this.nextTech(p);
    if (tech) return tech;
    const def = this.nextDefence(p);
    let send = this.nextSend(p);
    if (def && send) {
      const flow = Math.max(25, p.income) / TICK, urgent = this.danger > 1.2 || (def.c.kind === 'build' && this.prefer.has(def.c.i));
      const wait = this.defAcc / (flow * this.share) * (urgent ? 4 : 1), hold = this.sendAcc / (flow * Math.max(0.03, 1 - this.share));
      if (this.burst ? this.danger < 1.4 : hold > wait) return send;
      return def;
    }
    if (def || send) return def || send;
    return this.wispDue ? this.trainWisp(p) : null;
  }
  // The gold every order has to carry for an account to keep up: what is waiting or what an income tick brings, over the
  // presses that account gets until the next tick (half of them, most of them repeats).
  perPress(acc, income) { return Math.max(acc, income) / TICK * this.hands.cfg.same * 2.4 * this.cfg.thrift; }

  // ---------- technology ----------
  // Spends every wisp on a tech building: hard and insane follow a plan, normal takes the best one now, easy any.
  nextTech(p) {
    if (!(p.wisps > 0) || !Array.isArray(p.tech) || this.m.time < this.techWait) return null;
    const cfg = this.cfg, open = techOpen(this.techMask);
    if (!open.length) return null;
    let id;
    if (cfg.tech === 'random') id = open[Math.floor(this.rng() * open.length)];
    else if (cfg.tech === 'greedy') {
      const v0 = techValue(this.techMask);
      let best = -Infinity;
      for (const o of open) { const g = (techValue(this.techMask | TECH_BIT[o]) - v0) * this.noise(); if (g > best) { best = g; id = o; } }
    } else {
      const plan = planTech(this.techMask, Math.min(4, p.wisps));
      id = plan.length ? plan[0] : open.slice().sort((a, b) => techValue(this.techMask | TECH_BIT[b]) - techValue(this.techMask | TECH_BIT[a]))[0];
    }
    return { op: { type: 'tech', id }, done: (r) => {
      if (!r.ok) { this.techWait = this.m.time + 5; return; }
      this.stats.tech++;
      this.techMask = techMaskOf(p.tech);
    } };
  }
  // Rich hard and insane bots train an Arcade wisp (100000 gold, -50000 income) when another building still adds value
  // and their gold sits near the 1,000,000 cap.
  wantsWisp(p) {
    const cfg = this.cfg;
    if (!cfg.arcadeWisp || this.m.phase === 'prep' || !Array.isArray(p.training) || p.training.length || p.wisps > 0) return false;
    if (p.gold < 0.9 * RESOURCE_MAX || p.income < 150000 || p.gold < LTW_ARCADE.wisp.cost) return false;
    const v0 = techValue(this.techMask);
    return techOpen(this.techMask).some(o => techValue(this.techMask | TECH_BIT[o]) > v0 + 1e-12);
  }
  trainWisp(p) {
    return { op: { type: 'arcade', item: 'wisp' }, ok: () => this.wantsWisp(p), done: (r) => {
      this.wispDue = false;
      if (r.ok) { this.stats.wisps++; this.sendAcc = Math.max(0, this.sendAcc - LTW_ARCADE.wisp.cost); }
    } };
  }
  // Far ahead, hard and insane bots save lumber for the lumber send the next opponent is least able to kill.
  lumberPlan(p, tv, myInc, farAhead) {
    const m = this.m, cfg = this.cfg, slot = this.slot, mapT = m.playTime, LC = LTW_ARCADE.lumber.cost;
    if (!farAhead) { this.lumberGoal = null; return; }
    if (!this.lumberGoal) {
      let best = null;
      for (const id of SOLD) {
        const u = LTW_UNITS[id], ui = UIDX[id];
        if (!u.lumber || mapT < u.stock.start) continue;
        const st = m.stockOf(slot, id);
        if (st.count < 1) continue;
        const inc = u.income[String(slot)] || 0;
        if (myInc + inc < myInc * 0.5) continue;
        const one = u.hp * u.copies, kp = cfg.alpha * tv.kpOf(ui);
        if (kp >= one * 0.7) continue;   // the target would kill it
        const total = u.cost + Math.max(0, u.lumber - p.lumber) * LC;
        const score = (one - kp) / total;
        if (!best || score > best.score) best = { id, need: u.lumber, score };
      }
      this.lumberGoal = best;
    }
  }
  // The lumber send's next order: lumber until there is enough, then the send itself.
  nextLumber(p) {
    const g = this.lumberGoal, LC = LTW_ARCADE.lumber.cost;
    if (!g) return null;
    if (p.lumber < g.need) {
      if (this.sendAcc < LC || p.gold < LC) return null;
      return { op: { type: 'arcade', item: 'lumber' }, ok: () => p.gold >= LC && this.lumberGoal === g,
        done: (r) => { if (r.ok) { this.sendAcc -= LC; this.stats.lumber++; } else this.lumberGoal = null; } };
    }
    const u = LTW_UNITS[g.id];
    if (p.gold < u.cost || this.sendAcc < u.cost * 0.5) return null;
    return { op: { type: 'send', unit: g.id }, ok: () => p.gold >= u.cost && this.lumberGoal === g, done: (r) => {
      if (r.ok) { this.sendAcc = Math.max(0, this.sendAcc - u.cost); this.stats.sends++; this.stats.sendGold += u.cost; this.stats.lumberSends++; }
      this.lumberGoal = null;
    } };
  }

  // ---------- perception ----------
  observe(p) {
    const m = this.m, cfg = this.cfg, now = m.time, lane = m.lanes[this.slot], mapT = m.playTime;
    if (this.lastLives !== null && p.lives < this.lastLives) this.leakT = now;
    this.lastLives = p.lives;
    // creeps entering the lane, noticed after the reaction delay; old sightings fade (90 s)
    const k = Math.exp(-(now - this.obsT) / 90); this.obsT = now;
    for (let i = 0; i < NU; i++) this.obs[i] *= k;
    const seen = this.seen, gen = this.stats.thinks;
    for (const c of lane.creeps) {
      let e = seen.get(c.id);
      if (!e) { e = { t: now, done: false, gen }; seen.set(c.id, e); }
      e.gen = gen;
      if (!e.done && now - e.t >= cfg.lag) { e.done = true; const ui = UIDX[c.def.id]; if (ui !== undefined) this.obs[ui] += c.hp; }
    }
    if (seen.size > lane.creeps.length + 64) for (const [id, e] of seen) if (e.gen !== gen) seen.delete(id);
    // what the feeder can afford soon (the prior)
    const f = this.feeder(), fInc = f !== null ? Math.max(25, m.players[f].income) : 25, fLumber = f !== null ? m.players[f].lumber : 0;
    const prior = new Float64Array(NU);
    let ps = 0, hpg = 0, hpgW = 0;
    for (const id of SOLD) {
      const u = LTW_UNITS[id];
      if (u.lumber > fLumber || u.stock.start > mapT + cfg.foresight) continue;
      if (u.cost > fInc * cfg.afford) continue;   // more than a few ticks of the feeder's income
      const hp = u.hp * u.copies;
      let w = hp * (u.cost >= fInc * 0.1 ? 1 : 0.15);
      if (cfg.weak && (u.air || u.divine || u.invisible || u.magicImmune)) w *= 1.5;
      prior[UIDX[id]] = w; ps += w; hpg += w * hp / u.cost; hpgW += w;
    }
    let os = 0; for (let i = 0; i < NU; i++) os += this.obs[i];
    const M = new Float64Array(NU);
    const wPrior = os > 0 ? cfg.prior : 1;
    for (let i = 0; i < NU; i++) M[i] = (os > 0 ? (1 - wPrior) * this.obs[i] / os : 0) + (ps > 0 ? wPrior * prior[i] / ps : 0);
    if (!(ps > 0) && !(os > 0)) M[UIDX[SOLD[0]]] = 1;
    // marginal weights: d(KPmix)/d(KP_u) for the harmonic mix, so the weakest matchups count most
    const v = this.me;
    let inv = 0, ref = 0;
    for (let i = 0; i < NU; i++) if (M[i] > 0) ref += M[i] * v.kpOf(i);
    const floor = Math.max(5, 0.02 * ref);
    for (let i = 0; i < NU; i++) if (M[i] > 0) inv += M[i] / (v.kpOf(i) + floor);
    const kpMix = inv > 0 ? 1 / inv : 0;
    this.kpMix = kpMix;
    for (let i = 0; i < NU; i++) {
      if (!(M[i] > 0)) { this.W[i] = 0; continue; }
      const q = kpMix / (v.kpOf(i) + floor);
      this.W[i] = M[i] * Math.min(25, q * q);
    }
    // per tower type: damage per pass per tile of coverage, ground and air
    this.G.fill(0); this.A.fill(0);
    for (let i = 0; i < NU; i++) {
      const w = this.W[i]; if (!w) continue;
      const u = UNITS[i], tt = TT[i] * w;
      for (let d = 0; d < DEF_IDS.length; d++) {
        let e = EFF[d][i]; if (!e) continue;
        if (u.invisible && !TOWERS[DEF_IDS[d]].trueSight) e *= v.sight;
        if (u.flying) this.A[d] += e * tt; else this.G[d] += e * tt;
      }
    }
    this.invW = 0; for (let i = 0; i < NU; i++) if (UNITS[i].invisible && this.W[i]) { v.kpOf(i); this.invW += this.W[i] * v.kpNon[i]; }
    this.sightMemo.clear();
    // threat: what is in the lane now, and what the feeder could send at once
    this.danger = v.load(cfg.alpha, c => now - (seen.get(c.id)?.t ?? now) >= cfg.lag);
    const hpPerGold = hpgW > 0 ? hpg / hpgW : 1.5;
    this.forecastHP = cfg.forecast * fInc * hpPerGold;
    this.risk = this.forecastHP / (cfg.alpha * kpMix + 1);
    this.need = Math.max(this.danger, this.risk);
  }

  // ---------- gold: a defence account and a sending account ----------
  accounts(p) {
    const cfg = this.cfg, now = this.m.time;
    // what could come (forecast) moves the share up to 0.75; creeps actually in the lane and leaks move it further;
    // in the build phase nothing can be sent, so all of it goes into the maze
    let s = Math.min(0.75, cfg.defBase + cfg.defGain * (this.risk - 1));
    s = Math.max(s, cfg.defBase + cfg.defGain * (this.danger - 1));
    if (this.danger > 1.4) s = Math.max(s, 0.85);
    if (now - this.leakT < cfg.leakMemory) s = Math.max(s, cfg.leakShare);
    s = Math.min(0.97, Math.max(cfg.defMin, s));
    if (this.m.phase === 'prep') s = 1;
    this.share = s;
    const g = p.gold;
    if (this.lastGold === null) { this.defAcc = g * s; this.sendAcc = g - this.defAcc; }
    else {
      let d = g - this.lastGold;
      if (d > 0 && this.refund > 0) { const r = Math.min(d, this.refund); this.refund -= r; this.defAcc += r; d -= r; }
      if (d > 0) { this.defAcc += d * s; this.sendAcc += d * (1 - s); }
    }
    let tot = this.defAcc + this.sendAcc;
    if (tot > g + 1e-6 || tot < g - 1e-6) {
      if (tot <= 0) { this.defAcc = g * s; this.sendAcc = g - this.defAcc; }
      else { const k = g / tot; this.defAcc *= k; this.sendAcc *= k; }
    }
    // emergency: move sending money to defence
    if (this.danger > 1.2 || now - this.leakT < cfg.leakMemory * 0.5) {
      const kept = this.burst && this.need < 2 ? Math.min(this.sendAcc, this.burst.left * this.burst.u.cost) : 0;   // the burst under way
      const moved = Math.min((this.sendAcc - kept) * cfg.panic * (this.saving && this.need < 2 ? 0.5 : 1), Math.max(0, this.usable - this.defAcc));
      this.sendAcc -= moved; this.defAcc += moved;
    }
  }

  // ---------- defence ----------
  value(d, i) {   // damage per pass a tower of type d at tile i adds against the expected creeps
    const ri = RIDX[TOWERS[DEF_IDS[d]].range];
    const g = this.G[d], a = this.A[d];
    return (g ? g * this.me.ground(i, ri) : 0) + (a ? a * this.me.cov(i, ri, true) : 0);
  }
  sightGain(i) {   // extra damage from revealing more of the route to the towers without true sight
    if (!(this.invW > 0)) return 0;
    let g = this.sightMemo.get(i);
    if (g !== undefined) return g;
    const v = this.me, X = v.routeX, Y = v.routeY, Wt = v.routeW, x = i % this.cols + 0.5, y = Math.floor(i / this.cols) + 0.5;
    let w = 0;
    if (v.geo) w = v.diskSum(v.unseenW, i, SIGHT_DISK);
    else for (let k = 0; k < X.length; k++) { const dx = X[k] - x, dy = Y[k] - y; if (!v.sighted[k] && dx * dx + dy * dy <= SIGHT_R * SIGHT_R) w += Wt[k]; }
    g = this.invW * w / v.routeLen;
    this.sightMemo.set(i, g);
    return g;
  }
  // Best (damage gained / gold) over the build tree below `start` (within the lookahead), measured from a tower of
  // type `cur` at tile i that has cost `paid` so far. Only nodes whose tech requirements the bot owns count.
  treeScore(start, i, cur, paid, hasTS, minValue = 0) {
    const v0 = this.value(cur, i), depth = this.cfg.depth, mask = this.techMask;
    let top = -Infinity;
    for (const [n, dep, need] of SUBTREE[start]) {
      if (dep >= depth || (need & ~mask)) continue;
      const def = TOWERS[DEF_IDS[n]];
      if (def.value < minValue) continue;
      let dv = this.value(n, i) - v0;
      if (def.trueSight && !hasTS) dv += this.sightGain(i);
      const r = dv / Math.max(1, def.value - paid);
      if (r > top) top = r;
    }
    return top;
  }
  // The upgrade of tower t that leads toward the best node.
  bestStep(t, i) {
    const cur = DIDX[t.def.id], ts = !!t.def.trueSight;
    let best = null;
    for (const k of t.def.upgrades) {
      if (REQ[DIDX[k]] & ~this.techMask) continue;   // the upgrade needs a tech building the bot lacks
      const s = this.treeScore(DIDX[k], i, cur, t.def.value, ts);
      if (!best || s > best.score) best = { score: s, id: k, cost: TOWERS[k].cost };
    }
    return best;
  }
  wallGains() {
    const lane = this.m.lanes[this.slot];
    if (this.wallCache.fv === lane.flowVersion) return this.wallCache.gains;
    if (this.geo) return this.layoutGains(lane);
    const base = spawnPath(lane.flow), blocked = lane.blocked.slice(), dist = new Int32Array(N);
    const gains = this.walls.map(w => {
      const left = w.tiles.filter(i => !blocked[i]);
      if (!left.length) return { left, gain: 0 };
      for (const i of left) blocked[i] = 1;
      const p = spawnPath(flowField(blocked, dist));
      for (const i of left) blocked[i] = 0;
      return { left, gain: p === Infinity ? -1 : p - base };
    });
    this.wallCache = { fv: lane.flowVersion, gains };
    return gains;
  }
  // On a map layout a wall only lengthens the route once it is whole, and the plan's walls are long, so the bot works
  // on a few at a time in the plan's order: every wall it has started (or that lost a tower to an attacker) and then
  // the next unstarted ones, up to LAYOUT_OPEN open walls; a started wall that cannot take a tower just now, or only
  // waits for its Elemental slot, does not hold the others up. Only those walls are measured: how much finishing each
  // lengthens the route, on the legs whose current walk its missing tiles touch (the other legs cannot change); a wall
  // that would cut a leg scores -1 and waits. Walls further down the plan get `open` 0 and are not built yet.
  layoutGains(lane) {
    const G = this.geo, v = this.me, blocked = lane.blocked.slice(), S = G.segs.length, now = this.m.time;
    const busy = new Set();
    for (const c of lane.creeps) if (!c.dead && !c.def.flying) busy.add(lane.tileOf(c));
    const measure = (left) => {
      let touch = 0; for (const i of left) touch |= v.marks[i];
      if (!touch) return 0;
      for (const i of left) blocked[i] = 1;
      let gain = 0;
      for (let k = 0; k < S && gain >= 0; k++) if (touch & (1 << (k & 31))) { const l = G.segLen(blocked, k); gain = l === Infinity ? -1 : gain + l - v.segL[k]; }
      for (const i of left) blocked[i] = 0;
      return gain < 0 ? -1 : gain;
    };
    const gains = this.walls.map(w => ({ left: w.tiles.filter(i => !blocked[i]), gain: 0, open: 0 }));
    let open = 0;
    this.walls.forEach((w, wi) => {
      const g = gains[wi];
      if (!g.left.length || g.left.length === w.tiles.length) return;
      g.gain = measure(g.left);
      if (g.gain < 0) return;
      g.open = 1;
      if (g.left.some(i => !this.eslots.has(i) && !busy.has(i) && !((this.retry.get(i) || 0) > now))) open++;
    });
    for (let wi = 0; wi < this.walls.length && open < LAYOUT_OPEN; wi++) {
      const g = gains[wi];
      if (g.open || g.left.length !== this.walls[wi].tiles.length) continue;
      g.gain = measure(g.left);
      if (g.gain < 0) continue;
      g.open = 1; open++;
    }
    this.wallCache = { fv: lane.flowVersion, gains };
    return gains;
  }
  tileOfCreep(c) { return this.geo ? this.m.lanes[this.slot].tileOf(c) : tileOf(c); }
  defenseCandidates(p) {
    const m = this.m, cfg = this.cfg, lane = m.lanes[this.slot], v = this.me, now = m.time, out = [];
    // creep tiles (no building on a ground creep)
    const busy = new Set();
    for (const c of lane.creeps) if (!c.dead && !c.def.flying) busy.add(this.tileOfCreep(c));
    // maze walls: damage gained from a longer path, shared over the wall's missing towers, plus the tower itself
    const gains = this.wallGains();
    let kpGround = 0;
    for (let i = 0; i < NU; i++) if (this.W[i] && !UNITS[i].flying) kpGround += this.W[i] * v.kpOf(i);
    let built = 0, total = 0;
    this.walls.forEach((w, wi) => {
      const g = gains[wi]; total += w.tiles.length; built += w.tiles.length - g.left.length;
      if (!g.left.length || g.gain < 0) return;
      if (this.geo && !g.open) return;   // a map layout: only the walls being worked on
      const pathValue = kpGround * g.gain / Math.max(1, v.path) / g.left.length;
      for (const i of g.left) {
        if (busy.has(i) || (this.retry.get(i) || 0) > now) continue;
        const at = this.builtAt.get(i);   // built and shot down again within moments: not under this fire
        if (at !== undefined) { this.builtAt.delete(i); if (now - at < UNDER_FIRE && !this.prefer.has(i)) { this.retry.set(i, now + UNDER_FIRE); continue; } }
        const root = this.prefer.get(i) || (this.eslots.has(i) ? ELEMENTAL : ARCHER), d = DIDX[root];
        const cost = TOWERS[root].cost;
        const score = (pathValue + this.value(d, i)) / cost * (1 + cfg.mazeShare * 2) * (i === w.gapTile ? 0.97 : 1) * (1 - wi * 1e-4);
        out.push({ kind: 'build', id: root, i, cost, score });
      }
    });
    this.mazeDone = total ? built / total : 1;
    // upgrades
    let bestUp = 0;
    for (const t of lane.towers) {
      if (t.building || t.sellAt !== undefined || !t.def.upgrades.length) continue;
      const i = t.r * this.cols + t.c, s = this.bestStep(t, i);
      if (!s || !(s.score > 0)) continue;
      out.push({ kind: 'upgrade', t, id: s.id, cost: s.cost, score: s.score });
      if (s.score > bestUp) bestUp = s.score;
    }
    // swaps: sell a cheap maze tower and start a strong line on its tile (rare). Only toward nodes worth several times
    // what the tower cost, so the sale refund never makes a sideways move look cheap.
    if (cfg.replace && m.playTime > 300 && this.mazeDone > 0.97 && now - this.lastSwap > 6 && now - this.lastSwapLook > 3 && this.prefer.size === 0) {
      this.lastSwapLook = now;
      let best = null;
      for (const t of lane.towers) {
        if (t.building || t.sellAt !== undefined || t.def.value > 1200 || !this.templateTiles.has(t.r * this.cols + t.c)) continue;
        if (rootOf(t.def.id) === ELEMENTAL) continue;
        const i = t.r * this.cols + t.c, x = t.x, y = t.y;
        let near = false;
        for (const c of lane.creeps) if (!c.def.flying && Math.abs(c.x - x) < 3 && Math.abs(c.y - y) < 3) { near = true; break; }
        if (near) continue;
        const back = lane.sellValue(t);   // the tower's point value (the map's sell trigger)
        const s = this.treeScore(DIDX[ELEMENTAL], i, DIDX[t.def.id], back, !!t.def.trueSight, t.spent * 4) * 0.8;   // 0.8: the hole costs path for a moment
        if (s > 0 && (!best || s > best.score)) best = { t, i, root: ELEMENTAL, score: s };
      }
      if (best && best.score > bestUp * 1.25) out.push({ kind: 'swap', ...best, cost: TOWERS[best.root].cost });
    }
    const flow = this.perPress(this.defAcc, p.income * this.share);
    for (const c of out) c.score *= this.noise() * (c.kind === 'swap' ? 1 : pressWorth(c.cost, flow));   // (a swap opens a line of dear upgrades)
    out.sort((a, b) => b.score - a.score);
    if (cfg.pick > 1 && out.length > 1) {   // weaker bots grab one of the top few
      const k = Math.min(cfg.pick, out.length), j = Math.floor(this.rng() * k);
      const [x] = out.splice(j, 1); out.unshift(x);
    }
    return out;
  }
  defend(p) {
    const cfg = this.cfg, m = this.m, lane = m.lanes[this.slot];
    // an attacker destroyed the tower during the sell delay: no gold comes back (the tile is rebuilt all the same)
    if (this.sale && (this.sale.t.sold || this.sale.t.destroyed)) {
      if (this.sale.t.destroyed) this.refund = Math.max(0, this.refund - this.sale.gold);
      this.sale = null;
    }
    // a swap sale finished: its tile is a hole in a wall now and the maze rebuilds it first
    for (const [i, root] of this.prefer) {
      const t = lane.occupied.get(i);
      if (t && t.sellAt === undefined) this.prefer.delete(i);
    }
    const reserve = [...this.prefer.values()].reduce((s, r) => s + TOWERS[r].cost, 0);
    const list = this.defenseCandidates(p);
    this.todo = { list, top: list.length ? list[0].score : 0, reserve, saving: false };
    if (!list.length) {
      // nothing worth buying: release most of the defence account to sending
      if (this.defAcc > 50) { const x = this.defAcc * 0.5; this.defAcc -= x; this.sendAcc += x; }
      return;
    }
    // no more in the defence account than the hands can put into this list until the next income tick or two: the rest
    // goes to the sends. (A lane under fire would keep it all, refilling 10-gold walls with a million gold in the purse.)
    let n = Math.ceil(TICK / this.hands.cfg.same), use = 0;
    for (const c of list) { if (n-- <= 0) break; use += c.cost; }
    const full = this.flush(p);
    this.usable = Math.min(Math.max(200, reserve + use, p.income * 3), (full ? 0.3 : 0.6) * RESOURCE_MAX);
    // In the build phase nothing can be sent, so nothing moves; a full purse earns no share any more, so it is split anew,
    // most of it for the attack: two maxed defences would otherwise stand for an hour.
    if (m.phase !== 'prep' && (this.defAcc > this.usable || full)) { this.defAcc = Math.min(this.usable, p.gold); this.sendAcc = p.gold - this.defAcc; }
    // a defence account that keeps growing with nothing to buy feeds the sends
    if (this.defAcc > Math.max(200, p.income * 6) && this.need < 0.8 && !this.nextDefence(p) && !this.todo.saving) {
      const x = (this.defAcc - p.income * 3) * 0.5; if (x > 0) { this.defAcc -= x; this.sendAcc += x; }
    }
  }
  // Gold is no object any more: the purse is full (more income would be lost).
  flush(p) { return p.gold > 0.95 * RESOURCE_MAX; }
  // Whether candidate c of the last decision can still be bought: its tile free of towers and creeps, its tower as it was.
  still(c) {
    const lane = this.m.lanes[this.slot];
    if (c.kind !== 'build') {
      const t = c.t;
      if (t.sold || t.destroyed || t.building || t.sellAt !== undefined || lane.occupied.get(t.r * this.cols + t.c) !== t) return false;
      return c.kind === 'upgrade' ? t.def.upgrades.includes(c.id) : !lane.creeps.some(k => !k.def.flying && Math.abs(k.x - t.x) < 3 && Math.abs(k.y - t.y) < 3);
    }
    if (lane.blocked[c.i] || (this.retry.get(c.i) || 0) > this.m.time) return false;
    return !lane.creeps.some(k => !k.dead && !k.def.flying && this.tileOfCreep(k) === c.i);
  }
  // The next purchase of the last decision's list, as a press; null when nothing on it can be paid for (it may be saving).
  nextDefence(p) {
    const T = this.todo;
    if (!T) return null;
    T.saving = false;
    for (const c of T.list) {
      if (c.gone) continue;
      if (T.saving && c.score < T.top * 0.6) break;
      const avail = this.defAcc - (c.kind === 'build' && this.prefer.has(c.i) ? 0 : T.reserve);
      if (c.cost > avail || c.cost > p.gold) {
        // worth saving for the best one if it is within reach of a few ticks of defence income
        if (c === T.list[0] && c.cost <= avail + Math.max(25, p.income) * this.share * (2 + this.cfg.saveTicks)) T.saving = true;
        continue;
      }
      if (!this.still(c)) { if (c.kind !== 'build') c.gone = true; continue; }
      return this.buy(p, c);
    }
    return null;
  }
  buy(p, c) {
    const m = this.m, ok = () => c.cost <= p.gold && this.still(c);
    if (c.kind === 'build') return { c, ok, op: { type: 'build', id: c.id, c: c.i % this.cols, r: Math.floor(c.i / this.cols) }, done: (r) => {
      if (!r.ok) { this.retry.set(c.i, m.time + (r.why && r.why.includes('creep') ? 1.5 : 10)); return; }
      this.stats.builds++; this.prefer.delete(c.i); this.paid(c); this.builtAt.set(c.i, m.time);
    } };
    if (c.kind === 'upgrade') return { c, ok, op: { type: 'upgrade', tower: c.t.id, id: c.id }, done: (r) => { c.gone = true; if (r.ok) { this.stats.upgrades++; this.paid(c); } } };
    return { c, ok, op: { type: 'sell', tower: c.t.id }, done: (r) => {
      c.gone = true;
      if (!r.ok) return;
      this.stats.sells++; this.lastSwap = m.time; this.prefer.set(c.i, c.root);
      this.refund += r.gold; this.sale = { t: c.t, gold: r.gold };   // arrives in 1 s and goes to the rebuild
    } };
  }
  paid(c) { c.gone = true; this.defAcc -= c.cost; this.stats.defGold += c.cost; }

  // ---------- sending ----------
  attack(p) {
    const m = this.m, cfg = this.cfg, now = m.time, slot = this.slot, mapT = m.playTime;
    this.sends = null;
    if (m.phase === 'prep') return;   // the shrines and the Arcade are shut
    const T = m.next(slot);
    if (T === null || T === slot) { this.burst = null; return; }
    const tv = this.view(T), tp = m.players[T];
    const myInc = p.income, H = cfg.horizon;
    let maxOther = 0; for (const s of m.ring) if (s !== slot && m.players[s].alive) maxOther = Math.max(maxOther, m.players[s].income);
    const farAhead = myInc >= cfg.farAhead * Math.max(1, maxOther);
    // a full purse: more income is worth nothing now, only what the next opponent finds hardest to stop
    const full = this.flush(p);
    if (cfg.lumber) this.lumberPlan(p, tv, myInc, farAhead);
    if (this.burst) return;   // it goes on with the big send it has begun

    const tBusy = cfg.weak ? tv.busy(cfg.alpha) : { ground: 0, air: 0 };
    const lifeVal = 20 * Math.max(50, myInc) / Math.max(1, tp.lives);
    const fixIn = this.fixIn(T), h = this.hands.cfg;
    // the gold a send has to carry (perPress); sending the last creep again is quicker, so another one has to be worth more
    const flow = this.perPress(this.sendAcc, Math.max(0, myInc) * (1 - this.share));
    const worth = (o) => pressWorth(o.u.cost, flow * (o.id === this.lastSend ? h.same / h.other : 1));
    const opts = [];
    for (const id of SOLD) {
      const u = LTW_UNITS[id], ui = UIDX[id];
      if (u.lumber > p.lumber || mapT < u.stock.start) continue;
      const st = m.stockOf(slot, id);
      if (st.count < 1) continue;
      const inc = u.income[String(slot)] || 0;
      if (inc < 0 && !farAhead && !full) continue;
      if (inc < 0 && myInc + inc < myInc * 0.5) continue;
      const kp = cfg.weak ? cfg.alpha * tv.kpOf(ui) * (1 - (u.air ? tBusy.air : tBusy.ground)) : Infinity;   // easy bots don't look
      const one = u.hp * u.copies;
      const pKill = cfg.weak ? Math.min(1, kp / one) : 1;
      const roi = (inc * H - u.cost - u.copies * u.bounty * pKill) / u.cost;
      // ground creeps sent now would still be walking when the target's Creep Fix sweeps them
      const walk = (u.flying ? (tv.geo ? tv.geo.airLen : EXIT_U) : tv.path) * TT[ui];
      const fixed = cfg.fixAware && !u.air && fixIn < walk + 4;   // the Creep Fix kills what is targeted as ground
      opts.push({ id, u, ui, inc, kp, one, roi, st, fixed, walk });
    }
    if (!opts.length) return;
    // a big send: enough copies to push leakGoal creeps through the target's defence
    let burst = null;
    if (cfg.burst && cfg.weak) {
      const budget = this.sendAcc + Math.max(0, myInc) * (1 - this.share) * cfg.saveTicks;
      for (const o of opts) {
        if (o.fixed || o.kp === Infinity) continue;
        if (o.roi < cfg.roiMin * 0.5 && !(farAhead || full || o.inc >= 0 && tp.lives <= 6)) continue;
        // creeps of this type the target kills per pass, and how many more for each further copy: the copies leave one
        // press after another, so its towers are busy that much longer than with one group (STREAM of its walk)
        const pass = o.kp / o.u.hp, each = pass * h.same / (o.walk * STREAM);
        if (each >= o.u.copies) continue;                              // it kills them as fast as they can be sent
        const goal = Math.min(cfg.leakGoal, Math.max(1, tp.lives));
        const n = Math.ceil((goal + pass) / (o.u.copies - each));
        const nMax = Math.min(o.st.count, Math.floor(budget / o.u.cost));
        if (n > o.st.count || n * o.u.cost > budget) continue;
        const k = Math.max(n, Math.min(nMax, Math.floor(this.sendAcc / o.u.cost)));
        if (cfg.fixAware && !o.u.air && fixIn < o.walk + 4 + n * h.same) continue;   // the last of them would meet the Creep Fix
        const leaks = Math.max(0, k * o.u.copies - pass - k * each);
        const gold = k * o.u.cost;
        const value = (o.inc * H * k - gold - (k * o.u.copies - leaks) * o.u.bounty) + Math.min(leaks, tp.lives + 3) * lifeVal;
        const score = value / gold * worth(o) * this.noise();
        if (!burst || score > burst.score) burst = { ...o, n, k, gold: n * o.u.cost, score, leaks };
      }
    }
    // trickle: the best payback
    let trickle = null;
    if (!full) for (const o of opts) {
      if (o.inc <= 0) continue;
      const s = o.roi * this.noise(), v = s * worth(o);
      if (s >= cfg.roiMin && (!trickle || v > trickle.score)) trickle = { ...o, score: v };
    }
    if (burst && (!trickle || burst.score >= trickle.score * 0.8 || burst.leaks >= tp.lives)) {
      if (burst.gold <= this.sendAcc) {
        const left = Math.min(m.stockOf(slot, burst.id).count, Math.floor(this.sendAcc / burst.u.cost), 64);
        this.burst = { id: burst.id, u: burst.u, left, to: T };
        this.stats.bursts++;
        this.saving = null;
        return;
      }
      if (now >= this.saveBlock) {
        if (!this.saving || this.saving.id !== burst.id) this.saving = { id: burst.id, since: now };
        if (now - this.saving.since < 15 * (cfg.saveTicks + 1)) return;   // keep saving
        this.saveBlock = now + 30;                                        // saved long enough: trickle for a while
      }
      this.saving = null;
    } else this.saving = null;
    // (a purse holds no more than RESOURCE_MAX: a push may never wait for more than it can hold)
    this.sends = { opts, full, best: trickle, bank: Math.min(Math.max(500, myInc) * 6, 0.35 * RESOURCE_MAX) };
  }
  // Seconds to the next Creep Fix of lane T.
  fixIn(T) { const per = FIX[String(T)]; return per ? per - (this.m.playTime % per) : Infinity; }
  // The next send, as a press: the lumber send, the burst under way, payback sends, or a push of gold that piles up.
  nextSend(p) {
    const m = this.m, cfg = this.cfg, slot = this.slot;
    if (m.phase === 'prep') return null;
    const can = (id, u) => this.sendAcc >= u.cost && p.gold >= u.cost && u.lumber <= p.lumber && m.stockOf(slot, id).count > 0;
    const copy = () => { const b = this.burst; return send(b.id, b.u, () => { b.left--; }); };   // the burst's next copy
    const send = (id, u, more) => ({ op: { type: 'send', unit: id }, ok: () => can(id, u), done: (r) => {
      if (!r.ok) { this.burst = null; this.sends = null; return; }
      this.sendAcc -= u.cost; this.stats.sends++; this.stats.sendGold += u.cost; this.lastSend = id;
      if (more) more();
    } });
    const lumber = this.nextLumber(p);
    if (lumber) return lumber;
    if (this.burst) {
      const b = this.burst;
      if (b.left > 0 && can(b.id, b.u) && m.next(slot) === b.to) return copy();
      this.burst = null;
      this.attack(p);        // it is out (or no longer possible): on to the next send at once
      if (this.burst) return can(this.burst.id, this.burst.u) ? copy() : null;
    }
    const S = this.sends;
    if (!S) return null;
    if (S.best && m.stockOf(slot, S.best.id).count < 1) {   // out of stock: the next best
      const flow = this.perPress(this.sendAcc, Math.max(0, p.income) * (1 - this.share));
      S.best = null;
      for (const o of S.opts) {
        if (o.inc <= 0 || o.st.count < 1 || o.roi < cfg.roiMin) continue;
        const v = o.roi * pressWorth(o.u.cost, flow);
        if (!S.best || v > S.best.score) S.best = { ...o, score: v };
      }
    }
    if (S.best && can(S.best.id, S.best.u)) return send(S.best.id, S.best.u);
    // gold piling up with no payback send left in stock: put it into the most HP per gold that doesn't cost income,
    // so two careful players can't sit behind their mazes forever
    if (this.saving || this.sendAcc <= S.bank * (this.pushing ? 0.5 : 1)) { this.pushing = false; return null; }
    const flow = this.perPress(this.sendAcc, Math.max(0, p.income) * (1 - this.share));
    let push = null;
    for (const o of S.opts) {
      if ((S.full ? o.fixed : o.inc < 0) || !can(o.id, o.u)) continue;
      const v = S.full ? o.one / Math.max(1, o.kp) : o.one / o.u.cost * (1 + Math.max(0, o.roi)) * pressWorth(o.u.cost, flow);
      if (!push || v > push.score) push = { ...o, score: v };
    }
    if (!push) { this.pushing = false; return null; }
    return send(push.id, push.u, () => { if (!this.pushing) { this.pushing = true; this.stats.pushes++; } });
  }

  // A short summary for reports and debugging.
  summary() {
    const p = this.m.players[this.slot], lane = this.m.lanes[this.slot];
    return { slot: this.slot, level: this.level, gold: p.gold, income: p.income, lives: p.lives, towers: lane.towers.length,
      path: lane.pathLength(), share: +this.share.toFixed(2), need: +this.need.toFixed(2), kpMix: Math.round(this.kpMix),
      techOwned: Array.isArray(p.tech) ? p.tech.slice() : [], lumber: p.lumber, wisps: p.wisps, ...this.stats };
  }
}
