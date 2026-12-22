// A Field on a tile grid with a route: the ground every grid mode stands on (docs/PLAN-maps.md, principle 2). It holds
// the grid (walls, buildable tiles, towers' tiles), the route's legs (spawn -> checkpoint 1 -> ... -> exit), one flow
// field per leg, the path checks a build must pass, creep creation and the movers. It knows no mode's rules: Line Tower
// Wars lanes (src/lane.js) add theirs on top, and so will the other maps' fields.
// Coordinates: x runs along the grid's columns (c, 0 to cols), y along its rows (r, 0 to rows). A layout (src/maps.js)
// gives the walls, the buildable tiles, the spawn tiles, the ordered checkpoints and the exit tiles; route tiles are never
// buildable. Ground creeps follow one flow field per leg (distances to the leg's goal over the 8-connected grid, no
// diagonal steps past a tower corner), rebuilt only when towers change. Flyers ignore towers and fly straight from
// waypoint to waypoint. A `straight` layout (the lane map) keeps its own spawn draws and flies straight down the lane.
import { Field } from './field.js?v=435e1b9c1d03';

export const INF = 0x3fffffff;
export const ORTHO = 10, DIAG = 14;              // octile step costs, so straight runs beat zig-zags
// Neighbour order matters only for ties: straight ahead first.
export const NB = [[1, 0], [1, -1], [1, 1], [0, -1], [0, 1], [-1, 0], [-1, -1], [-1, 1]];

// Distance (x10) from every tile of a cols x rows grid to the nearest of `seeds` (tile indices; blocked ones are
// skipped); INF where blocked or unreachable. Dijkstra over the octile grid, no corner cutting. The distances are
// unique whatever the order of the seeds.
let heap = new Int32Array(44 * 9 * 8 + 16);
export function gridField(cols, rows, blocked, seeds, dist) {
  const N = cols * rows;
  if (heap.length < N * 8 + 16) heap = new Int32Array(N * 8 + 16);
  const H = heap;
  dist.fill(INF);
  let n = 0;
  const push = (v) => {
    let i = n++;
    while (i > 0) { const p = (i - 1) >> 1; if (H[p] <= v) break; H[i] = H[p]; i = p; }
    H[i] = v;
  };
  const pop = () => {
    const top = H[0], v = H[--n];
    let i = 0;
    for (;;) {
      let l = 2 * i + 1; if (l >= n) break;
      if (l + 1 < n && H[l + 1] < H[l]) l++;
      if (H[l] >= v) break;
      H[i] = H[l]; i = l;
    }
    H[i] = v;
    return top;
  };
  for (const i of seeds) if (!blocked[i] && dist[i] !== 0) { dist[i] = 0; push(i); }
  while (n > 0) {
    const key = pop(), i = key % N, d = (key - i) / N;
    if (d > dist[i]) continue;
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < 8; k++) {
      const dc = NB[k][0], dr = NB[k][1], nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const j = nr * cols + nc;
      if (blocked[j]) continue;
      if (dc && dr && (blocked[r * cols + nc] || blocked[nr * cols + c])) continue;   // no corner cutting
      const nd = d + (dc && dr ? DIAG : ORTHO);
      if (nd < dist[j]) { dist[j] = nd; push(nd * N + j); }
    }
  }
  return dist;
}

// For each tile, the neighbour a creep should head for next (-1 for goal tiles, blocked or unreachable tiles).
export function nextTiles(cols, rows, blocked, dist, next) {
  const N = cols * rows;
  for (let i = 0; i < N; i++) {
    next[i] = -1;
    if (blocked[i] || dist[i] >= INF || dist[i] === 0) continue;
    const c = i % cols, r = (i - c) / cols;
    let best = -1, bd = INF;
    for (let k = 0; k < 8; k++) {
      const dc = NB[k][0], dr = NB[k][1], nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const j = nr * cols + nc;
      if (blocked[j] || dist[j] >= dist[i]) continue;   // only steps that get closer to the goal
      if (dc && dr && (blocked[r * cols + nc] || blocked[nr * cols + c])) continue;
      const v = dist[j] + (dc && dr ? DIAG : ORTHO);
      if (v < bd) { bd = v; best = j; }
    }
    next[i] = best;
  }
}

export class GridField extends Field {
  // layout: the ground (src/maps.js). rng, ids, rules: as Field's.
  constructor({ rng = Math.random, ids = null, rules, layout } = {}) {
    super({ rng, ids, rules });
    this.mover = this;
    this.layout = layout;
    this.straight = !!layout.straight;   // the lane map: its own spawn draws, flyers straight down the lane
    this.spawnU = layout.spawnU; this.exitU = layout.exitU;   // a straight layout's spawn and exit zones (u < spawnU, u >= exitU)
    const cols = this.cols = layout.cols, rows = this.rows = layout.rows, N = this.N = cols * rows;
    this.wall = new Uint8Array(N);       // 1: not walkable (the layout's '#')
    this.buildable = new Uint8Array(N);  // 1: takes a tower when free (the layout's '.', never a route tile)
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const ch = layout.mask[r][c];
      if (ch === '#') this.wall[r * cols + c] = 1;
      else if (ch === '.') this.buildable[r * cols + c] = 1;
    }
    const idx = ([c, r]) => r * cols + c;
    this.spawnTiles = layout.spawn.map(idx);
    const cps = layout.checkpoints.map(cp => cp.map(idx));
    this.goals = [...cps, layout.exit.map(idx)];   // leg k heads for goals[k]: checkpoint k + 1, the exit last
    this.starts = [this.spawnTiles, ...cps];       // ... from starts[k]: the spawn, then checkpoint k
    this.legs = this.goals.length;
    for (const g of [this.spawnTiles, ...this.goals]) for (const i of g) this.buildable[i] = 0;
    this.flyPath = layout.fly;                       // flyer waypoints: flyPath[k] ends leg k
    this.blocked = new Uint8Array(N);              // walls and towers
    this.blocked.set(this.wall);
    this.occupied = new Map();
    this.flows = this.goals.map(() => new Int32Array(N));
    this.nexts = this.goals.map(() => (N > 32767 ? new Int32Array(N) : new Int16Array(N)));
    this.flow = this.flows[this.legs - 1];         // the exit's field (the lane map's only one)
    this.next = this.nexts[this.legs - 1];
    this.flowVersion = 0;
    this.probes = new Map();      // tile -> the legs' flow fields with that tile blocked, until towers change
    this.chases = new Map();      // walking goals -> distance field to them, until towers change
    this.rebuildFlow();
  }

  // ---------- grid ----------
  index(c, r) { return r * this.cols + c; }
  inside(c, r) { return Number.isInteger(c) && Number.isInteger(r) && c >= 0 && r >= 0 && c < this.cols && r < this.rows; }
  isBuildable(c, r) { return this.inside(c, r) && this.buildable[r * this.cols + c] === 1; }
  clampC(x) { return x < 0 ? 0 : x >= this.cols ? this.cols - 1 : x | 0; }
  clampR(y) { return y < 0 ? 0 : y >= this.rows ? this.rows - 1 : y | 0; }
  // The tile a creep (anything with x, y) stands on, clamped to the grid.
  tileOf(k) { return this.clampR(Math.floor(k.y)) * this.cols + this.clampC(Math.floor(k.x)); }
  // Walls only: every tower's tile free (elimination, a replica re-mirroring its towers).
  resetBlocked() { this.blocked.set(this.wall); }
  towerAt(c, r) { return this.occupied.get(r * this.cols + c) || null; }
  // Puts tower t ({ def, c, r, ... }) on the field: it takes its tile and blocks it, unless its def is `nonBlocking`
  // (creeps walk over it: it stands beside the grid, never in `occupied`). unplace(t) takes it off. Modes call these;
  // Line Tower Wars' Lane keeps its own build code.
  place(t) {
    this.towers.push(t);
    if (!t.def.nonBlocking) { const i = t.r * this.cols + t.c; this.occupied.set(i, t); this.blocked[i] = 1; }
    this.towersChanged();
  }
  unplace(t) {
    const k = this.towers.indexOf(t);
    if (k < 0) return false;
    this.towers.splice(k, 1);
    const i = t.r * this.cols + t.c;
    if (this.occupied.get(i) === t) { this.occupied.delete(i); this.blocked[i] = this.wall[i]; }
    t.removed = true;
    this.towersChanged();
    return true;
  }

  // ---------- flow field ----------
  rebuildFlow() {
    for (let k = 0; k < this.legs; k++) {
      gridField(this.cols, this.rows, this.blocked, this.goals[k], this.flows[k]);
      nextTiles(this.cols, this.rows, this.blocked, this.flows[k], this.nexts[k]);
    }
    this.flowVersion++;
    this.probes.clear();
    if (this.chases) this.chases.clear();
    this.legLen = null;
  }
  towersChanged() { super.towersChanged(); this.rebuildFlow(); }
  // Every leg's distance field (x10) for a blocked grid (this field's, or a copy with towers tried in it).
  legFields(blocked = this.blocked) {
    return this.goals.map(g => gridField(this.cols, this.rows, blocked, g, new Int32Array(this.N)));
  }
  // The walking length (tiles) of each leg, from its nearest start tile; Infinity for a cut leg.
  legLengths(fields = this.flows) {
    return this.starts.map((st, k) => {
      let best = INF;
      for (const i of st) if (fields[k][i] < best) best = fields[k][i];
      return best >= INF ? Infinity : best / ORTHO;
    });
  }
  // Shortest walking distance (tiles) from the spawn through every checkpoint to the exit; Infinity if blocked.
  pathLength() {
    if (this.legs === 1) {
      let best = INF;
      for (const i of this.spawnTiles) best = Math.min(best, this.flow[i]);
      return best >= INF ? Infinity : best / ORTHO;
    }
    return this.legLengths().reduce((a, b) => a + b, 0);
  }
  // Tiles a creep still has to go: walking (its leg's field, then the later legs), or flying (its waypoints).
  remaining(c) {
    const leg = Math.min(c.leg || 0, this.legs - 1);
    if (c.def && c.def.flying) {
      if (this.straight) return Math.max(0, this.exitU - c.x);
      let d = 0, x = c.x, y = c.y;
      for (let k = leg; k < this.flyPath.length; k++) { const [px, py] = this.flyPath[k]; d += Math.hypot(px - x, py - y); x = px; y = py; }
      return d;
    }
    const v = this.flows[leg][this.tileOf(c)];
    if (v >= INF) return Infinity;
    if (!this.legLen) this.legLen = this.legLengths();
    let d = v / ORTHO;
    for (let k = leg + 1; k < this.legs; k++) d += this.legLen[k];
    return d;
  }
  // The tiles a ground creep standing on (c, r) on leg `leg` will walk through, through the later checkpoints, ending
  // on an exit tile.
  route(c, r, leg = 0) {
    const out = [];
    let i = r * this.cols + c;
    for (let k = 0, n = this.N * this.legs; k < n && i >= 0; k++) {
      out.push([i % this.cols, (i / this.cols) | 0]);
      while (this.flows[leg][i] === 0 && leg < this.legs - 1) leg++;
      if (this.flows[leg][i] === 0) break;
      i = this.nexts[leg][i];
    }
    return out;
  }
  // Would blocking tile i still leave every leg a way (from all its start tiles to its goal), and every ground creep a
  // way to its current goal? First the cheap walk (keepsWay); else, leg by leg until one fails, the tiles that can reach
  // the leg's goal with i blocked (kept per tile until towers change: creeps move meanwhile).
  pathOk(i) {
    let p = this.probes.get(i);
    if (!p) {
      if (this.keepsWay(i)) return true;   // the same answer without the search
      p = new Array(this.legs).fill(null);
      this.probes.set(i, p);
    }
    const leg = (k) => p[k] || (p[k] = this.reachable(k, i));
    for (let k = 0; k < this.legs; k++) { const ok = leg(k); for (const s of this.starts[k]) if (!ok[s]) return false; }
    for (const c of this.creeps) if (!c.dead && !c.def.flying && !leg(Math.min(c.leg || 0, this.legs - 1))[this.tileOf(c)]) return false;
    return true;
  }
  // 1 for every tile that can reach leg k's goal with tile i blocked as well: the tiles gridField would give a distance,
  // found by a plain flood (the same moves, no corner cutting) since only whether matters.
  reachable(k, i) {
    const C = this.cols, R = this.rows, N = this.N, B = this.blocked, out = new Uint8Array(N);
    const q = this.reachQueue || (this.reachQueue = new Int32Array(N));
    let h = 0, n = 0;
    for (const g of this.goals[k]) if (g !== i && !B[g] && !out[g]) { out[g] = 1; q[n++] = g; }
    while (h < n) {
      const a = q[h++], ac = a % C, ar = (a - ac) / C;
      for (let t = 0; t < 8; t++) {
        const dc = NB[t][0], dr = NB[t][1], nc = ac + dc, nr = ar + dr;
        if (nc < 0 || nr < 0 || nc >= C || nr >= R) continue;
        const j = nr * C + nc;
        if (out[j] || j === i || B[j]) continue;
        if (dc && dr) { const p = ar * C + nc, o = nr * C + ac; if (p === i || o === i || B[p] || B[o]) continue; }
        out[j] = 1; q[n++] = j;
      }
    }
    return out;
  }
  // Whether, with tile i blocked as well, every leg's start tiles and every ground creep still have a way to their goal
  // that only ever steps closer to it on the flow field as it was last built (its next step first, then any other),
  // each step checked against the grid as it is now: no step onto a blocked tile or onto i, no diagonal past a blocked
  // corner or i, the moves gridField allows either way round. Such a way is a way, so pathOk's full search would say
  // yes too: most tiles of a big field cost no search. False proves nothing: pathOk then searches.
  keepsWay(i) {
    const C = this.cols, R = this.rows, B = this.blocked, N = this.N;
    if (!this.wayGood) { this.wayGood = new Int32Array(N); this.wayBad = new Int32Array(N); this.wayStamp = 0; }
    const G = this.wayGood, D = this.wayBad;   // tiles shown to reach (or not) the goal of the leg stamped, this call
    const may = (a, b) => {   // a step from tile a to tile b with i blocked too
      if (b === i || B[b]) return false;
      const ac = a % C, bc = b % C;
      if (ac === bc || a - ac === b - bc) return true;
      const p = a - ac + bc, q = b - bc + ac;
      return p !== i && q !== i && !B[p] && !B[q];
    };
    const path = [], tried = [];
    const reach = (k, s, g) => {
      if (s === i || B[s]) return false;
      const F = this.flows[k], X = this.nexts[k];
      path.length = 0; tried.length = 0; path.push(s); tried.push(-1);
      while (path.length) {
        const top = path.length - 1, a = path[top];
        if (G[a] === g || F[a] === 0) { for (const j of path) G[j] = g; return true; }
        const ac = a % C, ar = (a - ac) / C;
        let t = tried[top], b = -1;
        while (t < 8 && b < 0) {
          let j = -1;
          if (t < 0) j = X[a];
          else { const nc = ac + NB[t][0], nr = ar + NB[t][1]; if (nc >= 0 && nr >= 0 && nc < C && nr < R) j = nr * C + nc; if (j === X[a]) j = -1; }
          t++;
          if (j >= 0 && D[j] !== g && F[j] < F[a] && may(a, j)) b = j;
        }
        tried[top] = t;
        if (b < 0) { D[a] = g; path.pop(); tried.pop(); } else { path.push(b); tried.push(-1); }
      }
      return false;
    };
    const stamps = [];
    for (let k = 0; k < this.legs; k++) {
      stamps.push(++this.wayStamp);
      for (const s of this.starts[k]) if (!reach(k, s, stamps[k])) return false;
    }
    for (const c of this.creeps) if (!c.dead && !c.def.flying) {
      const k = Math.min(c.leg || 0, this.legs - 1);
      if (!reach(k, this.tileOf(c), stamps[k])) return false;
    }
    return true;
  }

  // ---------- creeps ----------
  // Adds a creep in the spawn zone (a straight layout: random u in the zone, and random v unless given; another layout:
  // a random spawn tile, a random point in its middle half). `from` carries a creep over from another field with its id,
  // HP and buffs. `leg`: the goal it heads for (a hatchling keeps its parent's).
  addCreep(def, opts = {}) {
    const c = this.makeCreep(def, opts);
    this.creeps.push(c);
    return c;
  }
  makeCreep(def, { owner = 0, u, v, hp, from = null, leg = 0 } = {}) {
    const rng = this.rng;
    let x, y;
    if (this.straight) {
      x = u ?? (0.25 + rng() * (this.spawnU - 0.5));
      y = v ?? (0.5 + rng() * (this.rows - 1));
    } else if (u === undefined || v === undefined) {
      const S = this.spawnTiles, i = S[Math.min(S.length - 1, Math.floor(rng() * S.length))], tc = i % this.cols, tr = (i - tc) / this.cols;
      x = u ?? (tc + 0.25 + rng() * 0.5);
      y = v ?? (tr + 0.25 + rng() * 0.5);
    } else { x = u; y = v; }
    // upgrades researched at the start (Line Tower Wars' Initialisation: Necromancer training for players 1-6) add hit
    // points
    const max = from ? from.maxHp : def.hp + ((def.hpBonus && def.hpBonus[String(owner)]) || 0);
    const c = {
      id: from ? from.id : this.nextId(), def, owner, hp: hp ?? (from ? from.hp : max), maxHp: max,
      dist: 0, lane: (rng() - 0.5) * 0.5, x, y, dirx: 1, diry: 0,
      slowPct: from ? from.slowPct : 0, slowUntil: from ? from.slowUntil : 0, auraSlow: 0,
      poisons: from ? from.poisons.slice() : [], stunUntil: from ? from.stunUntil : 0, dead: false,
      walk: from ? from.walk : rng() * 10, leg,
    };
    if (from && from.rebornReady !== undefined) c.rebornReady = from.rebornReady;
    if (from && from.buffs) c.buffs = new Map(from.buffs);   // the src/field_mods.js layer's named buffs and stun
    if (from && from.scriptStunUntil !== undefined) c.scriptStunUntil = from.scriptStunUntil;
    return c;
  }
  // Removes the creeps of one owner: no bounty, no death effects, no hatchlings.
  removeOwned(owner) {
    let n = 0;
    for (const c of this.creeps) if (c.owner === owner && !c.dead) {
      c.dead = true; c.counted = true; c.removed = true; c.reviving = false; n++;
      this.emit({ type: 'remove', creep: c });
    }
    if (n) this.creeps = this.creeps.filter(c => !c.dead);
    return n;
  }

  // ---------- movers ----------
  // Flyers fly straight from waypoint to waypoint (a straight layout: straight down the lane); ground creeps head for
  // the next tile of their leg's flow field, offset sideways by their own `lane` value so they spread across the tile,
  // and take the next leg on reaching a tile of its goal. Returns true when the creep has reached the exit.
  advance(c, step) {
    if (this.straight) return this.advanceLane(c, step);
    c.dist += step;
    if (c.def.flying) return this.flyOn(c, step);
    const COLS = this.cols;
    let left = step;
    for (let k = 0; k < 4 && left > 1e-9; k++) {
      const tc = this.clampC(Math.floor(c.x)), tr = this.clampR(Math.floor(c.y)), i = tr * COLS + tc;
      if (this.reached(c, i)) return true;
      const leg = c.leg;
      let n = this.nexts[leg][i];
      if (n < 0 && this.blocked[i]) n = this.escape(tc, tr, leg);   // safety net: never stay inside a tower
      let tx, ty;
      if (n < 0) { const g = this.goals[leg][0], gc = g % COLS; tx = gc + 0.5; ty = (g - gc) / COLS + 0.5; }   // no way: straight at the goal
      else {
        const nc = n % COLS, nr = (n - nc) / COLS, dc = nc - tc, dr = nr - tr, s = dc && dr ? Math.SQRT1_2 : 1;
        tx = nc + 0.5 - dr * s * c.lane; ty = nr + 0.5 + dc * s * c.lane;
      }
      const dx = tx - c.x, dy = ty - c.y, d = Math.hypot(dx, dy);
      if (d < 1e-9) break;
      c.dirx = dx / d; c.diry = dy / d;
      if (d <= left) { c.x = tx; c.y = ty; left -= d; }
      else { c.x += c.dirx * left; c.y += c.diry * left; left = 0; }
    }
    return this.reached(c, this.tileOf(c));
  }
  // A ground creep on tile i: takes the next leg while i is its leg's goal; true on an exit tile on the last leg.
  reached(c, i) {
    if (!(c.leg >= 0 && c.leg < this.legs)) c.leg = 0;
    while (this.flows[c.leg][i] === 0) {
      if (c.leg === this.legs - 1) return true;
      c.leg++;
    }
    return false;
  }
  // Flyers: straight at fly[leg], then the next waypoint; true at the last one (the exit point).
  flyOn(c, step) {
    const F = this.flyPath;
    if (!(c.leg >= 0)) c.leg = 0;
    let left = step;
    for (let k = 0; k < 4 && left > 1e-9 && c.leg < F.length; k++) {
      const [px, py] = F[c.leg], dx = px - c.x, dy = py - c.y, d = Math.hypot(dx, dy);
      if (d < 1e-9) { c.leg++; continue; }
      c.dirx = dx / d; c.diry = dy / d;
      if (d <= left) { c.x = px; c.y = py; left -= d; c.leg++; }
      else { c.x += c.dirx * left; c.y += c.diry * left; left = 0; }
    }
    return c.leg >= F.length;
  }
  // A straight layout's mover (the lane map, as it always was): flyers straight down the lane, ground creeps on the one
  // flow field.
  advanceLane(c, step) {
    const EXIT_U = this.exitU, COLS = this.cols;
    c.dist += step;
    if (c.def.flying) {
      c.x += step; c.dirx = 1; c.diry = 0;
      return c.x >= EXIT_U;
    }
    let left = step;
    for (let k = 0; k < 4 && left > 1e-9; k++) {
      const tc = this.clampC(Math.floor(c.x)), tr = this.clampR(Math.floor(c.y));
      if (tc >= EXIT_U) return true;
      const i = tr * COLS + tc;
      let n = this.next[i];
      if (n < 0 && this.blocked[i]) n = this.escape(tc, tr, 0);   // safety net: never stay inside a tower
      let tx, ty;
      if (n < 0) { tx = EXIT_U + 0.5; ty = c.y; }
      else {
        const nc = n % COLS, nr = (n - nc) / COLS, dc = nc - tc, dr = nr - tr, s = dc && dr ? Math.SQRT1_2 : 1;
        tx = nc + 0.5 - dr * s * c.lane; ty = nr + 0.5 + dc * s * c.lane;
      }
      const dx = tx - c.x, dy = ty - c.y, d = Math.hypot(dx, dy);
      if (d < 1e-9) break;
      c.dirx = dx / d; c.diry = dy / d;
      if (d <= left) { c.x = tx; c.y = ty; left -= d; }
      else { c.x += c.dirx * left; c.y += c.diry * left; left = 0; }
    }
    return c.x >= EXIT_U;
  }
  escape(tc, tr, leg = 0) {
    const flow = this.flows[Math.min(leg, this.legs - 1)], COLS = this.cols, ROWS = this.rows;
    let best = -1, bd = INF;
    for (const [dc, dr] of NB) {
      const nc = tc + dc, nr = tr + dr;
      if (nc < 0 || nr < 0 || nc >= COLS || nr >= ROWS) continue;
      const j = nr * COLS + nc;
      if (!this.blocked[j] && flow[j] < bd) { bd = flow[j]; best = j; }
    }
    return best;
  }
}
