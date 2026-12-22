// Gem TD's own rules online (docs/PLAN-maps.md, Phase 6): what the host (src/net/host.js) streams of a GemMatch
// (src/gemtd/match.js) beside the generic lane blocks, and the replica's world for it (src/net/replica.js builds a
// GemWorld when START's options.rules is 'gemtd'). Both ends use the index tables of protocol.js tablesFor('gemtd',
// 'gemtd') (GEM_NET_TABLES: towers and creeps by namespaced key).
//
// The GEM block of a FRAME (flag F.GEM, in place of Line Tower Wars' BOARD, TECH, SHOP and ARCADE blocks):
//   u8 n, n x player: u8 slot, u8 parts (CORE, DAMAGE, STOP)
//   [CORE]   u8 bits (alive, left, kicked, lost, finished, maze, extra, gone), u8 stage (index in STAGES), u8 level,
//            num gold, u8 lumber, u8 Gem Quality, num Miner mana, num its max,
//            u8 bits (research, Extra Chance, lostAt, finishedAt, Swap mark, one-hit, wave),
//            [u8 level, u32 done tick]  [uv target (index in towers), num bonus]  [num lostAt]  [num finishedAt]
//            [uv the Swap's first tower]  [uv the round's one-hit special (index in towers)]
//            u8 k, k x uv the round's placed towers (in placement order), u8 Random Gems finished this round,
//            [wave: u8 level, num start time, u8 done, u8 needed, num hit points], num last level's damage per second,
//            uv kills, uv leaks, uv gems placed, uv blocks
//   [DAMAGE] fix the damage dealt on the level (the board, the ranking)
//   [STOP]   u8 first level, u8 k, k x num stop time (the ranking's tie-break; only the levels not yet sent)
// A Gem TD tower in the TOWERS block (instead of Line Tower Wars' tower):
//   uv id, uv def (index in towers), u8 c, u8 r, u8 bits (building, held, teleported, can Combine Special, upgrading,
//   being removed, off its tile), [uv building, uv build total] x 1/250 s, [uv upgrade target (index in towers)],
//   [f64 x, f64 y] (a slate pushed off its tile centre: exact, so the stacking checks answer as the host's), uv kills,
//   uv mana (rounded)
// and in the TSTATS block: uv id, uv kills, uv mana (rounded).
import { GemField, gemLayout, levelCreep } from '../gemtd/field.js?v=435e1b9c1d03';
import { GemMatch } from '../gemtd/match.js?v=435e1b9c1d03';
import { MatchBase, TPS } from '../match_base.js?v=435e1b9c1d03';
import { Field } from '../field.js?v=435e1b9c1d03';
import { GEMTD_RULES } from '../data/gemtd.js?v=435e1b9c1d03';
import { GEMTD_MINER_DEF } from '../data/gemtd_defs.js?v=435e1b9c1d03';
import { defKey } from '../defs.js?v=435e1b9c1d03';
import { BT } from './protocol.js?v=435e1b9c1d03';

const R = GEMTD_RULES;
export const STAGES = ['countdown', 'build', 'choose', 'wave', 'lost', 'done', 'left'];
const PART = { CORE: 1, DAMAGE: 2, STOP: 4 };
const TB = { BUILDING: 1, HELD: 2, TELEPORTED: 4, COMBINE: 8, UPGRADE: 16, REMOVING: 32, OFF: 64 };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const off = (t) => Math.abs(t.x - (t.c + 0.5)) > 1e-9 || Math.abs(t.y - (t.r + 0.5)) > 1e-9;
const keyIndex = (T, def) => (def ? T.towerIndex[defKey(def)] ?? 0 : 0);

// ---------------------------------------------------------------------------------------------------- the host
// What a Gem TD tower looks like on the wire (a change means the host resends it): the host sweeps its fields with this
// (the round changes towers in place: held, Combine Special, a slate's Teleport, the Swap, an upgrade, Remove).
export function gemTowerSig(t) {
  return defKey(t.def) + '/' + t.c + '/' + t.r + '/' + (off(t) ? t.x + ',' + t.y : '') + '/' + (t.building > 0 ? 'b' : '') + (t.held ? 'h' : '')
    + (t.teleported ? 't' : '') + (t.canCombine ? 'c' : '') + (t.removeAt !== undefined ? 'r' : '') + (t.upgrade ? 'u' + t.upgrade.to.id : '');
}
export function writeGemTower(w, t, T) {
  const building = t.building > 0, o = off(t);
  const bits = (building ? TB.BUILDING : 0) | (t.held ? TB.HELD : 0) | (t.teleported ? TB.TELEPORTED : 0) | (t.canCombine ? TB.COMBINE : 0)
    | (t.upgrade ? TB.UPGRADE : 0) | (t.removeAt !== undefined ? TB.REMOVING : 0) | (o ? TB.OFF : 0);
  w.uv(t.id).uv(keyIndex(T, t.def)).u8(clamp(t.c, 0, 255)).u8(clamp(t.r, 0, 255)).u8(bits);
  if (building) w.uv(Math.max(1, Math.round(t.building * BT))).uv(Math.max(1, Math.round((t.buildTotal || t.building) * BT)));
  if (t.upgrade) w.uv(keyIndex(T, t.upgrade.to));
  if (o) w.f64(t.x).f64(t.y);
  w.uv(t.kills || 0).uv(manaOf(t));
}
const manaOf = (t) => Math.max(0, Math.min(65535, Math.round(t.mana || 0)));
// A tower's numbers that change all the time (sent at the lane's cadence): kills and mana, as one comparable number.
export const gemTowerStat = (t) => (t.kills || 0) * 65536 + manaOf(t);

// The GEM block for one client (st: its stream; st.gem: what it has). Returns whether anything was written.
export function writeGemBlock(w, st, m, T, full) {
  if (full || !st.gem) st.gem = { core: {}, dmg: {}, stop: {} };
  const G = st.gem, at = w.pos();
  let n = 0;
  w.u8(0);
  for (const s of m.ring) {
    const p = m.players[s], f = m.fields[s];
    const core = coreSig(p, f), dmg = Math.round(f.levelDamage() * 16), stops = p.stop.length;
    let parts = 0;
    if (G.core[s] !== core) parts |= PART.CORE;
    if (G.dmg[s] !== dmg) parts |= PART.DAMAGE;
    if ((G.stop[s] || 1) < stops) parts |= PART.STOP;
    if (!parts) continue;
    n++;
    w.u8(s).u8(parts);
    if (parts & PART.CORE) { writeCore(w, p, f, T); G.core[s] = core; }
    if (parts & PART.DAMAGE) { w.uv(Math.max(0, dmg)); G.dmg[s] = dmg; }
    if (parts & PART.STOP) {
      const from = G.stop[s] || 1, list = p.stop.slice(from, Math.min(stops, from + 255));
      w.u8(from).u8(list.length);
      for (const v of list) w.num(v || 0);
      G.stop[s] = from + list.length;
    }
  }
  if (!n) { w.n = at; return false; }
  w.patch8(at, n);
  return true;
}
function coreSig(p, f) {
  const wv = f.wave;
  return [p.alive, p.left, p.kicked, p.lost, p.finished, p.maze, p.extra, p.gone, p.stage, p.level, p.gold, p.lumber, p.quality, p.mana, p.manaMax,
    p.research ? p.research.level + ':' + p.research.doneAt : '', p.ec ? p.ec.target + ':' + p.ec.bonus : '', p.ecPrev ? p.ecPrev.target + ':' + p.ecPrev.bonus : '', p.lostAt, p.finishedAt,
    f.swapFirst ? f.swapFirst.id : '', f.oneHit || '', f.placed.map(t => t.id).join('.'), f.roundDone,
    wv ? [wv.level, wv.t0, wv.count, wv.needed, wv.hp].join(':') : '', f.lastDps, f.stats.kills, f.stats.leaks, f.stats.placed, f.stats.blocks].join(',');
}
function writeCore(w, p, f, T) {
  const wv = f.wave;
  w.u8((p.alive ? 1 : 0) | (p.left ? 2 : 0) | (p.kicked ? 4 : 0) | (p.lost ? 8 : 0) | (p.finished ? 16 : 0) | (p.maze ? 32 : 0) | (p.extra ? 64 : 0) | (p.gone ? 128 : 0));
  w.u8(Math.max(0, STAGES.indexOf(p.stage))).u8(clamp(p.level, 0, 255)).num(p.gold).u8(clamp(p.lumber, 0, 255)).u8(clamp(p.quality, 0, 255))
    .num(p.mana).num(p.manaMax);
  const lostAt = typeof p.lostAt === 'number', finAt = typeof p.finishedAt === 'number';
  w.u8((p.research ? 1 : 0) | (p.ec ? 2 : 0) | (lostAt ? 4 : 0) | (finAt ? 8 : 0) | (f.swapFirst ? 16 : 0) | (f.oneHit ? 32 : 0) | (wv ? 64 : 0) | (p.ecPrev ? 128 : 0));
  if (p.research) w.u8(p.research.level).u32(p.research.doneAt);
  if (p.ec) w.uv(T.towerIndex['gem:' + p.ec.target] ?? 0).num(p.ec.bonus);
  if (p.ecPrev) w.uv(T.towerIndex['gem:' + p.ecPrev.target] ?? 0).num(p.ecPrev.bonus);
  if (lostAt) w.num(p.lostAt);
  if (finAt) w.num(p.finishedAt);
  if (f.swapFirst) w.uv(f.swapFirst.id);
  if (f.oneHit) w.uv(T.towerIndex['gem:' + f.oneHit] ?? 0);
  const placed = f.placed.slice(0, 255);
  w.u8(placed.length); for (const t of placed) w.uv(t.id);
  w.u8(clamp(f.roundDone, 0, 255));
  if (wv) w.u8(clamp(wv.level, 0, 255)).num(wv.t0).u8(clamp(wv.count, 0, 255)).u8(clamp(wv.needed, 0, 255)).num(wv.hp);
  w.num(f.lastDps);
  w.uv(f.stats.kills).uv(f.stats.leaks).uv(f.stats.placed).uv(f.stats.blocks);
}

// ---------------------------------------------------------------------------------------------------- the replica
// Reads one Gem TD tower record into { id, def, c, r, x, y, building, buildTotal, held, teleported, canCombine,
// upgradeTo, removing, kills, mana }; def null for an index this page does not have.
export function readGemTower(r, T) {
  const id = r.uv(), def = T.towers[r.uv()] || null, c = r.u8(), row = r.u8(), bits = r.u8();
  const building = bits & TB.BUILDING ? r.uv() / BT : 0, buildTotal = bits & TB.BUILDING ? r.uv() / BT : 0;
  const upgradeTo = bits & TB.UPGRADE ? T.towers[r.uv()] || null : null;
  let x = c + 0.5, y = row + 0.5;
  if (bits & TB.OFF) { x = r.f64(); y = r.f64(); }
  const kills = r.uv(), mana = r.uv();
  return { id, def, c, r: row, x, y, building, buildTotal, held: !!(bits & TB.HELD), teleported: !!(bits & TB.TELEPORTED),
    canCombine: !!(bits & TB.COMBINE), upgradeTo, removing: !!(bits & TB.REMOVING), kills, mana };
}
// Applies a Gem TD tower record to the replica's tower object t (kept for as long as the tower exists).
export function applyGemTower(t, g, hostTime) {
  t.def = g.def; t.c = g.c; t.r = g.r; t.x = g.x; t.y = g.y; t.kills = g.kills; t.mana = g.mana;
  t.doneAt = hostTime + g.building; t.building = g.building; if (g.buildTotal) t.buildTotal = g.buildTotal;
  t.held = g.held;
  if (g.teleported) t.teleported = true; else delete t.teleported;
  if (g.canCombine) t.canCombine = true; else delete t.canCombine;
  if (g.upgradeTo) { if (!t.upgrade || t.upgrade.to !== g.upgradeTo) t.upgrade = { to: g.upgradeTo }; } else t.upgrade = null;
  if (g.removing) { if (t.removeAt === undefined) t.removeAt = hostTime; } else delete t.removeAt;
}

export function readGemBlock(r, w, T) {
  for (let n = r.u8(); n > 0; n--) {
    const slot = r.u8(), parts = r.u8(), p = w.players[slot], f = w.fields[slot];
    if (!p || !f) throw new RangeError('unknown field');
    if (parts & PART.CORE) readCore(r, p, f, T);
    if (parts & PART.DAMAGE) f.damageNow = r.uv() / 16;
    if (parts & PART.STOP) {
      const from = r.u8();
      for (let k = r.u8(), L = from; k > 0; k--, L++) { const v = r.num(); if (v) p.stop[L] = v; else p.stop[L] = undefined; }
    }
  }
}
function readCore(r, p, f, T) {
  const b = r.u8();
  p.alive = !!(b & 1); p.left = !!(b & 2); p.kicked = !!(b & 4); p.lost = !!(b & 8); p.finished = !!(b & 16);
  const maze = !!(b & 32); p.extra = !!(b & 64); p.gone = !!(b & 128);
  if (maze !== p.maze) { p.maze = maze; f.setMaze(maze); }
  p.stage = STAGES[r.u8()] || 'build'; p.level = r.u8(); p.gold = r.num(); p.lumber = r.u8(); p.quality = r.u8(); p.mana = r.num(); p.manaMax = r.num();
  const b2 = r.u8();
  p.research = b2 & 1 ? { level: r.u8(), doneAt: r.u32() } : null;
  if (b2 & 2) { const d = T.towers[r.uv()], bonus = r.num(); p.ec = d ? { target: d.id, bonus } : null; } else p.ec = null;
  if (b2 & 128) { const d = T.towers[r.uv()], bonus = r.num(); p.ecPrev = d ? { target: d.id, bonus } : null; } else p.ecPrev = null;
  p.lostAt = b2 & 4 ? r.num() : null;
  p.finishedAt = b2 & 8 ? r.num() : null;
  f.swapId = b2 & 16 ? r.uv() : null;
  if (b2 & 32) { const d = T.towers[r.uv()]; f.oneHit = d ? d.id : null; } else f.oneHit = null;
  const ids = [];
  for (let k = r.u8(); k > 0; k--) ids.push(r.uv());
  f.placedIds = ids;
  f.roundDone = r.u8();
  if (b2 & 64) {
    const level = r.u8(), t0 = r.num(), count = r.u8(), needed = r.u8(), hp = r.num();
    const def = level >= 1 && level <= R.finalLevel ? levelCreep(level) : null;
    f.wave = { level, t0, def, count, needed, hp };
  } else f.wave = null;
  f.lastDps = r.num();
  f.stats.kills = r.uv(); f.stats.leaks = r.uv(); f.stats.placed = r.uv(); f.stats.blocks = r.uv();
}
// After a frame: the round's references to towers (the placed gems, the Swap's mark) point at the mirrored objects.
export function resolveGemRefs(w) {
  for (const s of w.ring) {
    const f = w.fields[s];
    f.placed = (f.placedIds || []).map(id => f.byId.get(id)).filter(Boolean);
    f.swapFirst = f.swapId !== null && f.swapId !== undefined ? f.byId.get(f.swapId) || null : null;
  }
}
// Puts the mirrored towers into the field's grid (what GemField.place, replace and unplace do): a slate stands beside
// the grid (non-blocking). The replica never moves creeps, so the flow fields stay as they are.
export function mirrorGemField(f) {
  f.towers = [...f.byId.values()].sort((a, b) => a.id - b.id);
  f.occupied.clear(); f.resetBlocked();
  for (const t of f.towers) if (!t.def.nonBlocking) { const i = f.index(t.c, t.r); f.occupied.set(i, t); f.blocked[i] = 1; }
  Field.prototype.towersChanged.call(f);
}

// The replica's world for a Gem TD match: the shape of a GemMatch as the client reads it (src/client/gemtd.js,
// gemtd_hud.js, gemtd_card.js, gemtd_art.js), with every field a real GemField whose towers, round and player mirror
// the host's, so its whyNot* answers and gemActions are the engine's own code on the mirrored state. The match's
// queries (gemActions, the board, the ranking, research) are GemMatch's, called on this world.
export class GemWorld {
  constructor(start) {
    this.time = 0; this.tick = 0; this.me = start.you;
    const o = start.options && typeof start.options === 'object' ? start.options : {};
    if (o.map !== 'gemtd' || o.rules !== 'gemtd') throw new Error('This game is played on a map this page does not have.');
    this.map = 'gemtd'; this.rules = 'gemtd';
    this.options = { map: 'gemtd', rules: 'gemtd', prep: R.start.countdown, maze: o.maze !== false, extra: o.extra !== false };
    this.prepTicks = Math.round(R.start.countdown * TPS);
    this.phase = this.prepTicks > 0 ? 'prep' : 'playing'; this.winner = null; this.ranking = null;
    this.ring = start.ring.slice();
    this.extra = { on: false, slot: null };   // (Line Tower Wars' -onextra: never on here)
    this.players = {}; this.fields = {}; this.lanes = this.fields; this.layouts = {}; this.events = []; this.pending = [];
    for (const q of start.players) {
      this.players[q.slot] = { slot: q.slot, name: q.name, color: q.color, kind: q.kind, difficulty: q.difficulty ?? null,
        gold: 0, level: 1, stage: 'countdown', lumber: 0, quality: 0, research: null, mana: GEMTD_MINER_DEF.mana.start, manaMax: GEMTD_MINER_DEF.mana.max,
        maze: this.options.maze, extra: this.options.extra, ec: null, ecPrev: null, alive: true, left: false, kicked: false, gone: false,
        lost: false, lostAt: null, finished: false, finishedAt: null, stop: [] };
    }
    const named = start.layouts && typeof start.layouts === 'object' ? start.layouts : {};
    for (const s of this.ring) {
      if (!this.players[s] || !Number.isInteger(s) || s < 1 || s > R.players) throw new Error('This game is played on a map this page does not have.');
      const L = gemLayout(s);
      if (named[s] !== undefined && named[s] !== L.id) throw new Error('This game is played on a map this page does not have.');
      this.layouts[s] = L;
      this.fields[s] = replicaField(s, this.players[s]);
      if (!this.players[s].maze) this.fields[s].setMaze(false);
    }
  }
  get ticks() { return Math.floor(this.tick); }
  get playTime() { return this.time - this.prepTicks / TPS; }
  get prepLeft() { return this.phase === 'prep' ? Math.max(0, this.prepTicks - this.tick) / TPS : 0; }
  player(slot) { return MatchBase.prototype.player.call(this, slot); }
  field(slot) { return GemMatch.prototype.field.call(this, slot); }
  towerOf(slot, ref) { return GemMatch.prototype.towerOf.call(this, slot, ref); }
  gemActions(slot, tower) { return GemMatch.prototype.gemActions.call(this, slot, tower); }
  researchCost(slot) { return GemMatch.prototype.researchCost.call(this, slot); }
  whyNotResearch(slot) { return GemMatch.prototype.whyNotResearch.call(this, slot); }
  board() { return GemMatch.prototype.board.call(this); }
  rankingNow() { return GemMatch.prototype.rankingNow.call(this); }
  alivePlayers() { return this.ring.filter(s => this.players[s].alive); }
}

// A real GemField, the mirror of the host's: its towers and round are set by the replica, never played here.
function replicaField(slot, player) {
  const f = new GemField({ slot, player, match: null });
  Object.assign(f, { byId: new Map(), grave: new Map(), towerVer: 0, tracked: [], creepById: new Map(), pending: [],
    rt: 0, delay: null, interval: 4 / TPS, period: 4 / TPS, lastUpdate: null, damageNow: 0, placedIds: [], swapId: null });
  f.levelDamage = () => f.damageNow;   // the host's number (its creeps' hit points are the host's)
  f.visible = (c) => !c.def.invisible || !!c.seen;
  return f;
}
