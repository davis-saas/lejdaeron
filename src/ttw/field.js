// One half of the Tropical Tower Wars island (docs/PLAN-maps.md, Phase 7; docs/SPEC-ttw.md sections 4, 5, 8, 10): the
// river where the enemy's sends spawn, the three areas of the team that defends it and the ship. One GridField (with
// the src/field_mods.js layer: TTW_FIELD_RULES) covers the whole half, so towers shoot across area borders and creeps
// path over the whole half as WC3's do (an adaptation of the plan's one field per area: docs/PLAN-maps.md Phase 7,
// Implementation notes). The two halves never meet for a creep (their only link is a dead end for both).
//
// Routing is the map's: move orders given when a creep enters a rect (TTW_ROUTES). A copy spawns at its side's spawn
// rect and heads for the column's Start rect; entering a Start rect sends it to that column's Leave rect, entering a
// Leave rect to the ship's load rect, where it boards. Each rect is a goal with its own flow field (rebuilt once per
// tick after towers change); a creep follows the field of its current goal, so a blocked column makes it take the other
// column if one is open, as WC3's pathing does. Each creep records the area it last entered (`area`, the map's
// LastEncounteredPlayer) and when (`since`, whole seconds).
//
// A creep with no way to its goal heads for the nearest tower it can attack (not invulnerable) and attacks it: the
// first attack marks it for the block window, a second one while marked makes it explode after the delay
// (TTW_RULES.block): the match takes the life and this field removes the team's towers within range.
//
// Coordinates: local tiles of the half's bounding box, x along columns, y along rows, y growing north (no flip): local
// (x, y) is world (x0 + 128 (C0 + x), y0 + 128 (R0 + y)). Commands use the island's tiles (c, r: TTW_TERRAIN), which
// this field shifts by (C0, R0).
import { GridField, INF, gridField, nextTiles, NB } from '../grid_field.js?v=699a447cb7ee';
import { TILE } from '../field.js?v=699a447cb7ee';
import * as X from '../field_mods.js?v=699a447cb7ee';
import { TTW_FIELD_RULES } from '../field_rules.js?v=699a447cb7ee';
import { TTW_TERRAIN, TTW_AREAS, TTW_RECTS, TTW_ROUTES, TTW_SPAWNS, TTW_LINKS, TTW_RULES, TTW_MAP } from '../data/ttw.js?v=699a447cb7ee';
import { creepDef } from '../data/ttw_defs.js?v=699a447cb7ee';

const T = TTW_TERRAIN, TL = T.tile, Z = T.layers.zone, W = T.layers.walk;
// A buff with every field the layer reads (one object shape for all of this map's buffs; see setupCreep).
const buff = (o) => ({ armor: o.armor || 0, regen: o.regen || 0, move: o.move || 0, evade: o.evade || 0,
  atkSpeed: o.atkSpeed || 0, dmgPct: o.dmgPct || 0, dmg: 0, manaRegen: 0, until: o.until });
const BLOCK = TTW_RULES.block, MON = TTW_RULES.monument, AURA_REFRESH = TTW_RULES.auras.refresh;
const AREA_CHAR = (a) => String(a.player);

// ---------------------------------------------------------------------------------------------- the half's ground
// Tiles (global c, r) whose centre lies in a rect, bounds included (the script's rect tests; tools/gen_maps.mjs).
function tilesIn([x0, y0, x1, y1]) {
  const out = [];
  for (let r = 0; r < T.rows; r++) for (let c = 0; c < T.cols; c++) {
    const x = T.x0 + TL * (c + 0.5), y = T.y0 + TL * (r + 0.5);
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) out.push([c, r]);
  }
  return out;
}
const GEOMS = {};
// The ground of team `team`'s half, worked out once: its walkable tiles (its areas, its river, the links between them,
// on its side of the line between the two rivers), the build tiles of its areas, the goals and the rect triggers.
export function halfGeometry(team) {
  if (GEOMS[team]) return GEOMS[team];
  const routes = TTW_ROUTES.filter(r => r.team === team);
  const left = routes.find(r => r.side === 'left'), right = routes.find(r => r.side === 'right');
  if (!left || !right || left.goal !== right.goal) throw new Error('ttw field: the routes of team ' + team);
  const areas = TTW_AREAS.filter(a => a.team === team);
  const spawnTile = (name) => { const [x, y] = TTW_SPAWNS[name].center; return [Math.floor((x - T.x0) / TL), Math.floor((y - T.y0) / TL)]; };
  const [sc, sr] = spawnTile(left.spawn), river = Z[sr][sc];
  const chars = new Set([river, ...areas.map(AREA_CHAR)]);
  // the line between the two rivers: the rows of this river against the other's
  const other = TTW_ROUTES.find(r => r.team !== team), [oc, or] = spawnTile(other.spawn), oriver = Z[or][oc];
  let rows = [Infinity, -Infinity], orows = [Infinity, -Infinity];
  for (let r = 0; r < T.rows; r++) for (let c = 0; c < T.cols; c++) {
    if (Z[r][c] === river) rows = [Math.min(rows[0], r), Math.max(rows[1], r)];
    if (Z[r][c] === oriver) orows = [Math.min(orows[0], r), Math.max(orows[1], r)];
  }
  const north = rows[0] > orows[1], mid = north ? (rows[0] + orows[1]) / 2 : (orows[0] + rows[1]) / 2;
  const mySide = (r) => (north ? r > mid : r < mid);
  const links = TTW_LINKS.filter(l => l.zones.some(z => chars.has(z)));
  const inLink = (c, r) => links.some(l => c >= l.box[0] && c <= l.box[2] && r >= l.box[1] && r <= l.box[3]);
  // an area's build tiles are its ground even where the zone layer leaves a tile unzoned (three of Yellow's)
  const areaBuild = new Set();
  for (const a of areas) for (let rr = 0; rr < a.tiles.rows; rr++) for (let cc = 0; cc < a.tiles.cols; cc++) {
    if (a.build[rr][cc] === '1') areaBuild.add((a.tiles.r0 + rr) * T.cols + a.tiles.c0 + cc);
  }
  const walk = (c, r) => W[r][c] === '1' && mySide(r)
    && (chars.has(Z[r][c]) || (Z[r][c] === '+' && inLink(c, r)) || areaBuild.has(r * T.cols + c));
  let C0 = Infinity, C1 = -Infinity, R0 = Infinity, R1 = -Infinity;
  for (let r = 0; r < T.rows; r++) for (let c = 0; c < T.cols; c++) if (walk(c, r)) {
    C0 = Math.min(C0, c); C1 = Math.max(C1, c); R0 = Math.min(R0, r); R1 = Math.max(R1, r);
  }
  const cols = C1 - C0 + 1, rws = R1 - R0 + 1, N = cols * rws;
  const loc = ([c, r]) => [c - C0, r - R0];
  const build = new Uint8Array(N), areaAt = new Int8Array(N).fill(-1);
  for (const a of areas) {
    const t = a.tiles;
    for (let rr = 0; rr < t.rows; rr++) for (let cc = 0; cc < t.cols; cc++) {
      if (a.build[rr][cc] !== '1') continue;
      const c = t.c0 + cc, r = t.r0 + rr;
      if (!walk(c, r)) throw new Error('ttw field: a build tile of ' + a.color + ' is not walkable');
      build[(r - R0) * cols + (c - C0)] = 1;
    }
  }
  // the area each tile's centre stands in (the areas' rects: the map's region tests)
  for (let i = 0; i < N; i++) {
    const c = (i % cols) + C0, r = Math.floor(i / cols) + R0, x = T.x0 + TL * (c + 0.5), y = T.y0 + TL * (r + 0.5);
    for (const a of areas) if (x >= a.box[0] && x <= a.box[2] && y >= a.box[1] && y <= a.box[3]) { areaAt[i] = a.player; break; }
  }
  // goals: the two Start rects, the two Leave rects, the load rect; what entering each one orders
  const names = [left.legs[0].to, left.legs[1].to, right.legs[0].to, right.legs[1].to, left.goal];
  const LOAD = 4;
  const goalTiles = names.map(n => tilesIn(TTW_RECTS[n]).filter(([c, r]) => walk(c, r)).map(loc));
  for (let g = 0; g < names.length; g++) if (!goalTiles[g].length) throw new Error('ttw field: no walkable tile in ' + names[g]);
  const rectAt = new Int8Array(N).fill(-1);
  goalTiles.forEach((ts, g) => { for (const [c, r] of ts) rectAt[r * cols + c] = g; });
  const enter = [];   // goal index entered -> { goal, area }
  for (const rt of [left, right]) for (let k = 0; k + 1 < rt.legs.length; k++) {
    const g = names.indexOf(rt.legs[k].to), next = names.indexOf(rt.legs[k + 1].to);
    enter[g] = { goal: next, area: rt.legs[k + 1].area };
  }
  const spawns = {}, startGoal = {};
  for (const rt of [left, right]) {
    const [x, y] = TTW_SPAWNS[rt.spawn].center;
    spawns[rt.side] = { x: (x - T.x0) / TL - C0, y: (y - T.y0) / TL - R0, name: rt.spawn };
    startGoal[rt.side] = names.indexOf(rt.legs[0].to);
  }
  const mask = [];
  for (let r = 0; r < rws; r++) {
    let s = '';
    for (let c = 0; c < cols; c++) s += !walk(c + C0, r + R0) ? '#' : build[r * cols + c] ? '.' : ',';
    mask.push(s);
  }
  const spawnLoc = Object.values(spawns).map(s => [Math.floor(s.x), Math.floor(s.y)]);
  const centre = (n) => { const R = TTW_RECTS[n]; return [((R[0] + R[2]) / 2 - T.x0) / TL - C0, ((R[1] + R[3]) / 2 - T.y0) / TL - R0]; };
  const layout = {
    id: 'ttw-half-' + team, map: 'ttw', cols, rows: rws, mask, spawn: spawnLoc,
    checkpoints: goalTiles.slice(0, LOAD), exit: goalTiles[LOAD], fly: names.map(centre),
  };
  const areaBox = {};
  for (const a of areas) areaBox[a.player] = a.box;
  // where an expired creep is put: the centre of the exit rect of the area it last entered
  const exitOf = {};
  for (const a of areas) { const [x, y] = centre(a.exit); exitOf[a.player] = { x, y, rect: a.exit }; }
  GEOMS[team] = { team, C0, R0, cols, rows: rws, N, layout, build, areaAt, rectAt, names, LOAD, enter, spawns, startGoal,
    areas: areas.map(a => a.player), areaBox, exitOf, north };
  return GEOMS[team];
}

// The area (player id) a creep or point in local tiles stands in, by the areas' rects; -1 outside.
const inBox = (b, wx, wy) => wx >= b[0] && wx <= b[2] && wy >= b[1] && wy <= b[3];

export class TtwField extends GridField {
  // team: the team that defends this half (1 north, 2 south). match: the TtwMatch (lives, bounty, stats).
  constructor({ team, match = null, rng, ids = null }) {
    const G = halfGeometry(team);
    super({ rng, ids, rules: TTW_FIELD_RULES, layout: G.layout });
    this.team = team; this.match = match; this.geo = G;
    this.C0 = G.C0; this.R0 = G.R0;
    this.LOAD = G.LOAD;
    this.dirty = false;
    this.auraTick = 0;
    this.monument = { x: (MON.x - T.x0) / TL - G.C0, y: (MON.y - T.y0) / TL - G.R0, r: MON.area / TILE, armor: MON.armor, buff: MON.buff };
    this.explosions = [];   // creeps due to explode: { c, at }
    this.stats = { kills: 0, boarded: 0, exploded: 0, expired: 0 };
    this.passed = {};   // area (player id) -> creeps that walked out of it alive (its exit rect), for the computer players
    for (const a of G.areas) this.passed[a] = 0;
  }

  // ---------- coordinates ----------
  localOf(c, r) { return [c - this.C0, r - this.R0]; }
  // World coordinates to local tile units (a point, not a tile).
  localOfWorld(wx, wy) { return [(wx - T.x0) / TL - this.C0, (wy - T.y0) / TL - this.R0]; }
  worldOf(x, y) { return [T.x0 + TL * (this.C0 + x), T.y0 + TL * (this.R0 + y)]; }
  // The area (player id) of local tile (c, r), or -1 (the river, a passage).
  areaOfTile(c, r) { return this.inside(c, r) ? this.geo.areaAt[r * this.cols + c] : -1; }
  areaOfPoint(x, y) {
    const [wx, wy] = this.worldOf(x, y);
    for (const a of this.geo.areas) if (inBox(this.geo.areaBox[a], wx, wy)) return a;
    return -1;
  }

  // ---------- towers ----------
  // A tower for local tile (c, r), every field it gets later set now (one shape, as for creeps: see setupCreep).
  makeTower(def, c, r, { owner, building = 0, sellValue = 0, bonus } = {}) {
    return {
      id: this.nextId(), def, c, r, x: c + 0.5, y: r + 0.5, cd: 0, target: null, building, owner, sellValue, kills: 0,
      area: this.areaOfTile(c, r), bonus, mod: undefined, buffs: new Map(), auraBuffs: new Map(), removed: false,
      aim: 0, firedAt: -1, disarmUntil: 0, wDef: null, wVer: -1, wList: null, wReach: null,
      mana: undefined, spellCd: undefined, fromId: null, serenity: null,
    };
  }
  // Builds never close the way here (the map lets a building stand anywhere its footprint is free); the flow fields
  // are rebuilt once, before the next movement.
  towersChanged() { this.visEpoch++; this.dirty = true; }
  ensureFlow() { if (this.dirty) { this.dirty = false; this.rebuildFlow(); } }
  // Whether every column still has a way (the spawns to the Start rects, the Start rects to the Leave rects, the Leave
  // rects to the ship) with local tile (c, r) blocked too. The map never asks this (a build is never refused for
  // blocking); the computer players do, before they build.
  wayOpenWith(c, r) {
    const C = this.cols, i = r * C + c, was = this.blocked[i];
    this.blocked[i] = 1;
    const G = this.geo, S = this.goals, dist = (this.wayDist ??= new Int32Array(this.N));
    const legs = [[G.startGoal.left, this.spawnTiles.slice(0, 1)], [G.startGoal.right, this.spawnTiles.slice(1, 2)],
      [1, S[0]], [3, S[2]], [this.LOAD, S[1].concat(S[3])]];
    let ok = true;
    for (const [g, from] of legs) {
      gridField(C, this.rows, this.blocked, S[g], dist);
      if (!from.some(t => dist[t] < INF)) { ok = false; break; }
    }
    this.blocked[i] = was;
    return ok;
  }
  creepOn(c, r) { for (const k of this.creeps) if (!k.dead && Math.floor(k.x) === c && Math.floor(k.y) === r) return true; return false; }

  // ---------- creeps ----------
  // A copy of a send: def at side's spawn ('left' | 'right'), owned by `sender` (the buyer's slot).
  spawn(def, side, sender) {
    const sp = this.geo.spawns[side];
    const c = this.makeCreep(def, { owner: sender, u: sp.x, v: sp.y, leg: this.geo.startGoal[side] });
    this.setupCreep(c, this.geo.startGoal[side], sender, side);
    this.creeps.push(c);
    this.emit({ type: 'spawn', creep: c, side });
    return c;
  }
  // Every field a creep gets here or later is set now, in one order, so every creep has one shape (a late new shape
  // makes the engine recompile the hot loops: a 10 ms tick).
  setupCreep(c, goal, sender, side) {
    c.goal = goal; c.leg = goal; c.rect = -1; c.area = -1; c.since = Math.floor(this.time);
    c.sender = sender; c.side = side; c.spawnedAt = this.time;
    c.logArea = -1; c.logSince = 0;   // (the statistic's area and entry: spiderlings have them too, `area` leaves them out)
    c.stuck = false; c.markedUntil = -1; c.atkCd = 0; c.explodeAt = null;
    c.spawned = false; c.copyOf = null; c.exploded = false; c.houndUntil = -1;
    c.invulnUntil = 0; c.shieldReady = 0; c.bloodlustUsed = false; c.mana = 0; c.shieldOn = false;
    c.killer = null; c.counted = false; c.leaked = false; c.idle = false; c.taunt = null; c.scriptStunUntil = undefined;
    c.buffs ??= new Map(); c.auraBuffs = new Map(); c.burners = []; c.burn = 0;
    c.armorDelta = 0; c.moveDown = 0; c.moveUp = 0; c.regenMod = 0; c.speedNow = undefined;
    const d = c.def;
    if (d.maxSpeed) X.applyBuff(this, c, d.maxSpeed.buff, buff({ move: d.maxSpeed.move, until: Infinity }));
    if (d.regenOnSpawn) X.applyBuff(this, c, d.regenOnSpawn.buff, buff({ regen: d.regenOnSpawn.regen, until: Infinity }));
    if (d.mana) c.mana = d.mana.start;
    if (d.manaShield && d.shieldOnSpawn) c.shieldOn = true;
  }
  // Orders a creep straight to the ship (AntiStuck, the Shaman, the Knight, spiderlings).
  toShip(c) { c.goal = this.LOAD; c.leg = this.LOAD; c.stuck = false; }

  // ---------- one step ----------
  step(dt, now) {
    this.time = now;
    this.ensureFlow();
    this.combat(dt);
    this.creepAttacks(dt);
    this.explodeDue();
    this.collect();
  }
  // The script's auras, refreshed every TTW_RULES.auras.refresh s as timed buffs that last one refresh (the Tidal Beast's
  // its delayed removal more), and the Monument's aura; then the layer's own pass.
  auras() {
    if (this.auraTick <= this.time + 1e-9) {
      this.auraTick = this.time + AURA_REFRESH;
      this.scriptAuras();
    }
    X.auras(this);
  }
  scriptAuras() {
    const until = this.time + AURA_REFRESH + 1e-6, M = this.monument, R2 = M.r * M.r;
    for (const c of this.creeps) {
      if (c.dead) continue;
      const dx = c.x - M.x, dy = c.y - M.y;
      if (dx * dx + dy * dy <= R2) X.applyBuff(this, c, M.buff, buff({ armor: M.armor, until }));
    }
    // the builders' Expose Weakness (src/ttw/vault.js): an aura on the creeps around each builder that has it
    if (this.match) for (const e of this.match.exposers(this.team)) {
      const [ex, ey] = this.localOfWorld(e.x, e.y), R = e.area / TILE;
      for (const c of this.creeps) {
        if (c.dead || Math.abs(c.x - ex) > R || Math.abs(c.y - ey) > R || Math.hypot(c.x - ex, c.y - ey) > R) continue;
        X.applyBuff(this, c, e.buff, buff({ regen: e.regen, move: e.move, until }));
      }
    }
    for (const s of this.creeps) {
      const a = s.def.aura;
      if (!a || s.dead) continue;
      const R = a.range / TILE, end = until + (a.linger || 0);
      if (a.to === 'creeps') {
        for (const c of this.creeps) {
          if (c.dead || Math.abs(c.x - s.x) > R || Math.abs(c.y - s.y) > R || Math.hypot(c.x - s.x, c.y - s.y) > R) continue;
          X.applyBuff(this, c, a.buff, buff({ armor: a.armor, regen: a.regen, move: a.move, evade: a.evade, until: end }));
          // the Feral Hound's buff (B01F) is on the creep while it is in the aura; AntiStuck tests it (TtwMatch)
          if (a.removesAntiStuck && end > c.houndUntil) c.houndUntil = end;
        }
      } else {
        for (const t of this.towers) {
          if (t.def.avul || t.def.noAttack || Math.abs(t.x - s.x) > R || Math.abs(t.y - s.y) > R || Math.hypot(t.x - s.x, t.y - s.y) > R) continue;
          X.applyBuff(this, t, a.buff, buff({ atkSpeed: a.atkSpeed, dmgPct: a.dmgPct, until: end }));
        }
      }
    }
  }
  // An evasion buff (the Stalker's aura) dodges the attack; then Field's impact (the creep's own evasion included).
  // The primary target of a hit that lands gets the tower's bash and feedback (onHit below).
  impact(t, c, dmg, x, y, m, d = t.def, extra = false) {
    if (c && !c.dead && c.buffs) {
      let ev = 0;
      for (const b of c.buffs.values()) if (b.evade && b.until > this.time && b.evade > ev) ev = b.evade;
      if (ev > 0 && this.rng() < ev) { this.emit({ type: 'impact', tower: t, creep: c, x, y, missile: d.missile, splash: null, miss: true }); return; }
    }
    this.hitPrimary = !extra && (d.bashHit || d.feedback || (t.serenity && t.serenity.until > this.time)) ? c : null;
    this.hitDmg = dmg;
    super.impact(t, c, dmg, x, y, m, d, extra);
    this.hitPrimary = null;
  }
  // On a landed hit of the primary target: Bash (chance %; the attack's damage x mult more, plus dmg; a stun; only
  // creeps of its classes, none of its notClasses) and Feedback (burns mana, as much damage again x ratio).
  onHit(t, c, d = t.def) {
    if (c === this.hitPrimary && !c.dead) {
      this.hitPrimary = null;
      const B = d.bashHit;
      if (B && !(B.classes && !X.hasClass(c.def, B.classes)) && !(B.notClasses && X.hasClass(c.def, B.notClasses)) && this.rng() * 100 < B.chance) {
        const extra = (B.mult ? this.hitDmg * (B.mult - 1) : 0) + (B.dmg || 0);
        if (extra > 0) this.damage(t, c, extra, undefined, d.attackType);
        if (!c.dead) { c.stunUntil = Math.max(c.stunUntil || 0, this.time + B.stun); this.emit({ type: 'bash', creep: c }); }
      }
      // Midnight Serenity's item bash (A08F, its own roll: src/ttw/vault.js)
      const M = t.serenity;
      if (M && M.until > this.time && !c.dead && this.rng() * 100 < M.chance) {
        c.stunUntil = Math.max(c.stunUntil || 0, this.time + M.stun);
        this.emit({ type: 'bash', creep: c });
      }
      const F = d.feedback;
      if (F && !c.dead && c.mana > 0 && !c.def.magicImmune) {
        const burn = Math.min(c.mana, F.mana);
        c.mana -= burn;
        if (burn * F.ratio > 0) this.damage(t, c, burn * F.ratio, undefined, d.attackType);
      }
      if (c.dead) return;
    }
    super.onHit(t, c, d);
  }
  canHit(t, c) { return !(c.invulnUntil > this.time) && super.canHit(t, c); }
  // Damage with the creeps' scripted reactions: the Knight's Divine Shield (below its life threshold), the Shaman's
  // Bloodlust (once), the Sea Witch's Mana Shield.
  damage(t, c, amount, kind, atk, universal = false) {
    if (c.dead || c.invulnUntil > this.time) return;
    const d = c.def;
    if (d.divineShield && c.hp < d.divineShield.lifeBelow && !(c.shieldReady > this.time)) {
      c.invulnUntil = this.time + d.divineShield.dur; c.shieldReady = this.time + d.divineShield.every;
      this.toShip(c);
      this.emit({ type: 'shield', creep: c });
      return;
    }
    if (d.bloodlustOnAttacked && !c.bloodlustUsed) { c.bloodlustUsed = true; this.bloodlust(c); }
    if (!(c.shieldOn && c.mana > 0)) { super.damage(t, c, amount, kind, atk, universal); return; }
    const before = c.hp;
    super.damage(t, c, amount, kind, atk, universal);
    const lost = before - c.hp;
    if (lost <= 0) return;
    const S = d.manaShield, absorb = Math.min(lost * S.share, c.mana * S.perMana);
    c.mana -= absorb / S.perMana; c.hp += absorb;
    if (c.hp > 0 && c.dead) { c.dead = false; c.killer = null; }
  }
  // The Shaman, first attacked: Bloodlust on one random creep within range (itself possible), both sent to the ship.
  bloodlust(c) {
    const B = c.def.bloodlustOnAttacked, R = B.range / TILE, near = [];
    for (const o of this.creeps) if (!o.dead && Math.hypot(o.x - c.x, o.y - c.y) <= R) near.push(o);
    const o = near[Math.min(near.length - 1, Math.floor(this.rng() * near.length))] || c;
    X.applyBuff(this, o, B.buff, buff({ move: B.move, until: this.time + B.dur }));
    this.toShip(c); this.toShip(o);
  }
  tickBuffs(c, dt) {
    super.tickBuffs(c, dt);
    if (c.def.mana && c.mana < c.def.mana.max) c.mana = Math.min(c.def.mana.max, c.mana + c.def.mana.regen * dt);
  }
  // How far a creep still has to go, in tiles (a targeting order, not a map rule): its flow distance to the rect it is
  // ordered to, plus a margin of 40 tiles (about a column's length) for a creep not yet on its last leg to the ship.
  remaining(c) {
    const v = this.flows[c.goal ?? 0][this.tileOf(c)];
    return v >= INF ? Infinity : v / 10 + (c.goal === this.LOAD ? 0 : 40);
  }

  // ---------- movement and the rect triggers ----------
  advance(c, step) {
    c.dist += step;
    const C = this.cols;
    let left = step;
    for (let k = 0; k < 4 && left > 1e-9; k++) {
      const tc = this.clampC(Math.floor(c.x)), tr = this.clampR(Math.floor(c.y)), i = tr * C + tc;
      if (this.enter(c, i)) return true;
      if (this.flows[c.goal][i] === 0) {   // on its goal without having entered it (it started there): the next order
        if (c.goal === this.LOAD) return true;
        const e = this.geo.enter[c.goal];
        c.goal = e.goal; c.leg = e.goal;
        if (!c.spawned) { c.area = e.area; c.since = Math.floor(this.time); }
        continue;
      }
      let n = this.nexts[c.goal][i];
      if (n < 0 && this.blocked[i]) n = this.escape(tc, tr, c.goal);   // a tower went up under it: step off
      if (n < 0) { c.stuck = this.flows[c.goal][i] >= INF; if (c.stuck) this.chase(c, left); return false; }
      c.stuck = false;
      const nc = n % C, nr = (n - nc) / C, dc = nc - tc, dr = nr - tr, s = dc && dr ? Math.SQRT1_2 : 1;
      const tx = nc + 0.5 - dr * s * c.lane, ty = nr + 0.5 + dc * s * c.lane;
      const dx = tx - c.x, dy = ty - c.y, d = Math.hypot(dx, dy);
      if (d < 1e-9) break;
      c.dirx = dx / d; c.diry = dy / d;
      if (d <= left) { c.x = tx; c.y = ty; left -= d; } else { c.x += c.dirx * left; c.y += c.diry * left; left = 0; }
    }
    return this.enter(c, this.tileOf(c));
  }
  // The creep stands on tile i: entering a rect gives its next order (true: the load rect, it boards).
  enter(c, i) {
    const g = this.geo.rectAt[i];
    if (g === c.rect) return false;
    c.rect = g;
    if (g < 0) return false;
    if (c.area >= 0 && !c.spawned && this.passed[c.area] !== undefined && (g === 1 || g === 3 || g === this.LOAD)) this.passed[c.area]++;
    const now = Math.floor(this.time);
    if (c.logArea >= 0 && this.match && (g === 1 || g === 3 || g === this.LOAD)) this.match.leftArea(c.logArea, now - c.logSince);
    if (g === this.LOAD) return true;
    const e = this.geo.enter[g];
    c.goal = e.goal; c.leg = e.goal;
    c.logArea = e.area; c.logSince = now;
    if (!c.spawned) { c.area = e.area; c.since = Math.floor(this.time); }
    return false;
  }
  arrive(c) { c.dead = true; c.leaked = true; if (this.match) this.match.boarded(this, c); }

  // ---------- blocked creeps ----------
  // The tiles next to a tower a creep can attack (not invulnerable), as a flow field: a blocked creep walks to the
  // nearest one it can reach. Rebuilt with the goals' fields.
  chaseField() {
    if (this.chaseVer === this.flowVersion) return;
    this.chaseVer = this.flowVersion;
    const C = this.cols, Rr = this.rows, seeds = [];
    for (const t of this.towers) {
      if (t.def.avul || t.removed) continue;
      for (const [dc, dr] of NB) {
        const nc = t.c + dc, nr = t.r + dr;
        if (nc >= 0 && nr >= 0 && nc < C && nr < Rr && !this.blocked[nr * C + nc]) seeds.push(nr * C + nc);
      }
    }
    this.chaseDist ??= new Int32Array(this.N);
    this.chaseNext ??= new Int32Array(this.N);
    gridField(C, Rr, this.blocked, seeds, this.chaseDist);
    nextTiles(C, Rr, this.blocked, this.chaseDist, this.chaseNext);
  }
  // A blocked creep moves toward the nearest tower it can attack until one is in reach.
  chase(c, step) {
    if (this.targetOf(c)) return;
    this.chaseField();
    const C = this.cols, i = this.tileOf(c);
    let tx, ty;
    if (this.chaseDist[i] === 0) {   // next to a tower: walk up to the nearest one
      let best = null, bd = Infinity;
      for (const t of this.towers) {
        if (t.def.avul || t.removed || Math.abs(t.c - (i % C)) > 1 || Math.abs(t.r - Math.floor(i / C)) > 1) continue;
        const d = Math.hypot(t.x - c.x, t.y - c.y);
        if (d < bd) { bd = d; best = t; }
      }
      if (!best) return;
      tx = best.x; ty = best.y;
    } else {
      const n = this.chaseNext[i];
      if (n < 0) return;
      const nc = n % C; tx = nc + 0.5; ty = (n - nc) / C + 0.5;
    }
    const dx = tx - c.x, dy = ty - c.y, d = Math.hypot(dx, dy);
    if (d < 1e-9) return;
    c.dirx = dx / d; c.diry = dy / d;
    const k = Math.min(step, d);
    const nx = c.x + c.dirx * k, ny = c.y + c.diry * k;
    if (this.blocked[this.clampR(Math.floor(ny)) * C + this.clampC(Math.floor(nx))]) return;   // never into a tower
    c.x = nx; c.y = ny;
  }
  // The tower a blocked creep attacks: the nearest one it can attack within its attack range (plus a tower's half
  // footprint: WC3 measures to the target's edge).
  targetOf(c) {
    const A = c.def.blockAttack;
    if (!A) return null;
    const reach = (A.range + TILE / 2) / TILE;
    let best = null, bd = Infinity;
    for (const t of this.towers) {
      if (t.def.avul || t.removed) continue;
      const dx = t.x - c.x, dy = t.y - c.y;
      if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
      const d = Math.hypot(dx, dy);
      if (d <= reach && d < bd) { bd = d; best = t; }
    }
    return best;
  }
  // Every blocked creep's attack (TTW_RULES.block): the first marks it for the window, a second while marked makes it
  // explode after the delay.
  creepAttacks(dt) {
    for (const c of this.creeps) {
      if (c.dead || c.explodeAt !== null) continue;
      if (c.atkCd > 0) c.atkCd -= dt;
      if (!c.stuck || c.atkCd > 0) continue;
      const t = this.targetOf(c);
      if (!t) continue;
      c.atkCd = c.def.blockAttack.cooldown;
      c.dirx = t.x - c.x; c.diry = t.y - c.y;
      if (c.markedUntil > this.time) {
        c.explodeAt = this.time + BLOCK.delay;
        this.explosions.push(c);
        this.emit({ type: 'creepAttack', creep: c, tower: t, second: true });
      } else {
        c.markedUntil = this.time + BLOCK.window;
        this.emit({ type: 'creepAttack', creep: c, tower: t, second: false });
      }
    }
  }
  explodeDue() {
    if (!this.explosions.length) return;
    const due = this.explosions.filter(c => c.explodeAt <= this.time + 1e-9);
    if (!due.length) return;
    this.explosions = this.explosions.filter(c => c.explodeAt > this.time + 1e-9);
    for (const c of due) if (!c.dead) this.explode(c);
  }
  // The block explosion: the team loses a life (the match), the creep dies with no bounty (its death function runs),
  // and every tower of this half within range goes without refund, except invulnerable and explosion-immune ones, and
  // except a leaver's: BlockExplosion only takes towers whose owner IsPlayerInForce(udg_Force[blockteam]), and the leave
  // trigger has removed the leaver from that force (ForceRemovePlayer), so their Tower Replacement blocks stay.
  explode(c) {
    c.dead = true; c.killer = null; c.exploded = true;
    this.stats.exploded++;
    const R = BLOCK.towersRemovedWithin / TILE, gone = [];
    const inForce = (slot) => { if (!this.match) return true; const p = this.match.player(slot); return !!p && !p.gone; };
    for (const t of this.towers) {
      if (t.def.avul || t.def.explosionImmune || t.removed || !inForce(t.owner)) continue;
      if (Math.hypot(t.x - c.x, t.y - c.y) <= R) gone.push(t);
    }
    for (const t of gone) { this.unplace(t); this.emit({ type: 'remove', tower: t, why: 'explosion' }); }
    this.emit({ type: 'explode', creep: c, towers: gone.length });
    if (this.match) this.match.exploded(this, c, gone);
  }
  // A creep died (not by boarding): the bounty, and its death function (spiderlings).
  kill(c) {
    this.emit({ type: 'death', creep: c, gold: c.killer && !c.exploded ? c.def.bounty : 0 });
    if (c.killer && !c.exploded) this.stats.kills++;
    if (this.match) this.match.killed(this, c);
    const S = c.def.spawnOnDeath;
    if (S) {
      const sd = creepDef(S.unit);
      for (let k = 0; k < S.count; k++) {
        const s = this.makeCreep(sd, { owner: c.owner, u: c.x, v: c.y, leg: this.LOAD });
        this.setupCreep(s, this.LOAD, c.sender, c.side);
        s.spawned = true; s.rect = c.rect; s.copyOf = c.copyOf;   // spiderlings stay out of the area counts and expiry
        this.creeps.push(s);
        this.emit({ type: 'spawn', creep: s, side: c.side });
      }
    }
  }
  // ---------- the round's creep expiry (TTW_RULES.expiry) ----------
  // Every creep (not a spawned one) standing in an area of this half whose last entry was at least `after` s ago is put
  // on the centre of the exit rect of the area it last entered, which gives it its next order (the load rect: it boards).
  expire(after) {
    const now = Math.floor(this.time), moved = {};
    for (const c of this.creeps) {
      if (c.dead || c.spawned || c.area < 0 || now - c.since < after) continue;
      const a = this.areaOfPoint(c.x, c.y);
      if (a < 0) continue;
      const ex = this.geo.exitOf[c.area];
      c.x = ex.x; c.y = ex.y; c.stuck = false;
      moved[a] = (moved[a] || 0) + 1;
      this.stats.expired++;
      this.emit({ type: 'expire', creep: c, area: a });
      if (this.enter(c, this.tileOf(c))) { c.dead = true; c.leaked = true; if (this.match) this.match.boarded(this, c); }
    }
    if (Object.keys(moved).length) this.collect();
    return moved;
  }
  // Live creeps (not spawned ones) whose last entered area is `player` (the sell time's creep count).
  creepsIn(player) {
    let n = 0;
    for (const c of this.creeps) if (!c.dead && !c.spawned && c.area === player) n++;
    return n;
  }
}
