// Tropical Tower Wars' own rules online (docs/PLAN-maps.md, Phase 11): what the host (src/net/host.js) streams of a
// TtwMatch (src/ttw/match.js) beside the generic lane blocks, and the replica's world for it (src/net/replica.js builds a
// TtwWorld when START's options.rules is 'ttw'). Both ends use the index tables of protocol.js tablesFor('ttw', 'ttw')
// (TTW_NET_TABLES: towers and creeps by namespaced key).
//
// The lanes are the two halves of the island, by team (1 north, 2 south). The enemy's half is masked by the map's fog
// until a Reveal or -fs lifts it, so the host does not send it before then (ttwHidden): a modified page cannot see it
// either. The other team's gold, lumber, stock, researches and plans never leave the host.
//
// The OWN block of a FRAME (flag F.OWN, in place of Line Tower Wars' BOARD, TECH, SHOP and ARCADE blocks):
//   u8 head bits (CLOCK, TEAMS, RARE)
//   [CLOCK] uv round, uv tick of the next round
//   [TEAMS] 2 x (uv lives, u8 bits (leaked, lost))
//   [RARE]  str JSON { modes, set (the mode line is closed), reveal (my team's Reveal lasts until), rg (-random gone), pg (-repick gone),
//           pool (my team's swap pool) }
//   u8 n, n x player: u8 slot, u8 parts (STATS, PUBLIC, PURSE, STOCK, PRIVATE, TECHS)
//   [STATS]   num income, uv sends, uv kills, num value, uv leaks, num average creep time
//   [PUBLIC]  u8 bits (alive, left, gone, playing, hidden, built, opened, kicked), u8 race (0 none, else 1 + its index in
//             TTW_READY_RACES), u8 Money Generator level, u8 shrine level, u8 boss shrine level, num extra food (the last
//             four of the other team: as at the start)
//   and of my own team only:
//   [PURSE]   num gold, num lumber
//   [STOCK]   u8 k, k x (uv unit (index in units), uv shrine epoch, u8 count, u8 bits (open, has next), [num opens at], [num
//             next restock at]) (seconds)
//   [PRIVATE] str JSON { rs (research [id, level, done tick]), up ([creep, boss] shrine upgrades [level, done tick]), at, ep (the
//             shrines' creation times and epochs), sales ([[tower, done tick]]), v (the vault's cooldowns end, VAULT_KEYS), b
//             (the builder's place), c (who has control: -share), off (races off my shrines), n, a, rp, sw, aw, bt (flags) }
//   [TECHS]   u8 k, k x (uv research (index in RESEARCH_IDS), u8 level) (the other team's only while its half is seen)
// A Tropical Tower Wars tower in the TOWERS block:
//   uv id, uv def (index in towers: its base form), u8 c, u8 r (the half's own tiles), u8 owner, u8 bits (building, an upgrade),
//   [uv building x 1/250 s], [uv the tower it upgrades from (index in towers)], num sell value, uv kills
// and in the TSTATS block: uv id, uv kills.
import { TtwMatch, TPS, SLOTS } from '../ttw/match.js?v=699a447cb7ee';
import * as Races from '../ttw/races.js?v=699a447cb7ee';
import { TTW_READY_RACES, raceOf } from '../data/ttw_defs.js?v=699a447cb7ee';
import { TTW_RESEARCHES } from '../data/ttw_races.js?v=699a447cb7ee';
import { TTW_START } from '../data/ttw.js?v=699a447cb7ee';
import { defKey } from '../defs.js?v=699a447cb7ee';
import { BT } from './protocol.js?v=699a447cb7ee';

export const VAULT_KEYS = ['reveal', 'rain', 'torrent', 'serenity', 'sweep'];
const RESEARCH_IDS = Object.keys(TTW_RESEARCHES);
const RESEARCH_INDEX = Object.freeze(Object.fromEntries(RESEARCH_IDS.map((id, i) => [id, i])));
const HEAD = { CLOCK: 1, TEAMS: 2, RARE: 4 };
const PART = { STATS: 1, PUBLIC: 2, PURSE: 4, STOCK: 8, PRIVATE: 16, TECHS: 32 };
const TB = { BUILDING: 1, UPGRADE: 2 };
const KINDS = ['creep', 'boss'];
const NS = 'ttw:';
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------------------------------- the host
// Whether the fog masks the enemy's half from `team` now (docs/SPEC-ttw.md section 1; TtwView.fogged is the client's).
export const ttwHidden = (m, team) => m.phase !== 'over' && !m.hasMode('fs') && !(m.revealUntil[team] > m.time);
// What a tower looks like on the wire (a change means the host resends it): the host sweeps the halves with this.
export const ttwTowerSig = (t) => defKey(t.def) + '/' + (t.building > 0 ? 'b' : '') + (t.fromId || '') + '/' + t.sellValue;
export function writeTtwTower(w, t, T) {
  const building = t.building > 0;
  w.uv(t.id).uv(T.towerIndex[defKey(t.def)] ?? 0).u8(clamp(t.c, 0, 255)).u8(clamp(t.r, 0, 255)).u8(t.owner)
    .u8((building ? TB.BUILDING : 0) | (t.fromId ? TB.UPGRADE : 0));
  if (building) w.uv(Math.max(1, Math.round(t.building * BT)));
  if (t.fromId) w.uv(T.towerIndex[NS + t.fromId] ?? 0);
  w.num(t.sellValue).uv(t.kills || 0);
}
// A match event as it travels: a tower as its id (its half is its slot's), everything else is plain.
export const packTtwEvent = (e) => (e.tower && typeof e.tower === 'object' ? { ...e, tower: e.tower.id } : e);
// Whether a match event goes to a client of `team` (hidden: the enemy's half is masked from it now). The map's messages
// carry their own addressee; what the other team buys, researches and trades is its own business.
const TEAM_ONLY = new Set(['research', 'shrine', 'generator', 'catchUp', 'give', 'swap', 'vault', 'income']);
const SEEN_ONLY = new Set(['build', 'upgrade', 'built', 'sold']);
export function ttwEventFor(m, e, team, hidden) {
  const p = e.slot !== undefined ? m.players[e.slot] : null;
  if (!p || p.team === team) return true;
  return !TEAM_ONLY.has(e.type) && !(hidden && SEEN_ONLY.has(e.type));
}

// The OWN block for one client (st: its stream, st.home its team; st.own: what it has). Whether anything was written.
export function writeTtwBlock(w, st, m, T, full) {
  if (full || !st.own) st.own = { clock: '', teams: '', rare: '', p: {} };
  const O = st.own, at = w.pos(), hidden = ttwHidden(m, st.home);
  let head = 0;
  w.u8(0);
  const clock = m.round + '/' + m.nextRound;
  if (O.clock !== clock) { O.clock = clock; head |= HEAD.CLOCK; w.uv(m.round).uv(m.nextRound); }
  const teams = [1, 2].map(t => m.teams[t].lives + (m.teams[t].leaked ? 'k' : '') + (m.teams[t].lost ? 'x' : '')).join('/');
  if (O.teams !== teams) {
    O.teams = teams; head |= HEAD.TEAMS;
    for (const t of [1, 2]) w.uv(m.teams[t].lives).u8((m.teams[t].leaked ? 1 : 0) | (m.teams[t].lost ? 2 : 0));
  }
  const rare = JSON.stringify({ modes: m.options.modes, set: m.modesSet, reveal: m.revealUntil[st.home], rg: m.randomGone, pg: m.repickGone, pool: m.swapPool[st.home] });
  if (O.rare !== rare) { O.rare = rare; head |= HEAD.RARE; w.str(rare); }
  const nAt = w.pos();
  let n = 0;
  w.u8(0);
  for (const s of m.ring) {
    const p = m.players[s], mine = p.team === st.home, P = O.p[s] ||= { stats: '', pub: '', purse: '', stock: {}, priv: '', techs: '' };
    const from = w.pos();
    let parts = 0;
    w.u8(s); const partsAt = w.pos(); w.u8(0);
    const stats = [p.income, p.sends, p.kills, p.value, p.leaks, p.creepTime].join();
    if (P.stats !== stats) {
      P.stats = stats; parts |= PART.STATS;
      w.num(p.income).uv(p.sends).uv(p.kills).num(p.value).uv(p.leaks).num(p.creepTime);
    }
    const bits = (p.alive ? 1 : 0) | (p.left ? 2 : 0) | (p.gone ? 4 : 0) | (p.playing ? 8 : 0) | (p.hidden ? 16 : 0) | (p.built ? 32 : 0) | (p.opened ? 64 : 0) | (p.kicked ? 128 : 0);
    const race = TTW_READY_RACES.indexOf(p.race) + 1;
    // (the other team's shrines, generator and food are its own: they go out as at the start)
    const own = mine ? [p.generator, p.shrine.creep, p.shrine.boss, p.foodBonus] : [0, TTW_START.shrineLevel, TTW_START.bossShrineLevel, 0];
    const pub = [bits, race, ...own].join();
    if (P.pub !== pub) { P.pub = pub; parts |= PART.PUBLIC; w.u8(bits).u8(race).u8(own[0]).u8(own[1]).u8(own[2]).num(own[3]); }
    if (mine) {
      const purse = p.gold + '/' + p.lumber;
      if (P.purse !== purse) { P.purse = purse; parts |= PART.PURSE; w.num(p.gold).num(p.lumber); }
      if (writeStock(w, m, p, P, T)) parts |= PART.STOCK;
      const priv = privateOf(p);
      if (P.priv !== priv) { P.priv = priv; parts |= PART.PRIVATE; w.str(priv); }
    }
    if (mine || !hidden) {
      const ids = Object.keys(p.techs).filter(id => Object.hasOwn(RESEARCH_INDEX, id)), techs = ids.map(id => id + p.techs[id]).join();
      if (P.techs !== techs) { P.techs = techs; parts |= PART.TECHS; w.u8(ids.length); for (const id of ids) w.uv(RESEARCH_INDEX[id]).u8(p.techs[id]); }
    }
    if (!parts) { w.n = from; continue; }
    w.patch8(partsAt, parts); n++;
  }
  if (!head && !n) { w.n = at; return false; }
  w.patch8(at, head); w.patch8(nAt, n);
  return true;
}
// What p's shrines sell, as the match counts it now: the units whose stock this client has otherwise.
function writeStock(w, m, p, P, T) {
  const at = w.pos();
  let k = 0;
  w.u8(0);
  if (p.playing) for (const { id, def } of m.shop(p.slot)) {
    const s = p.stock.get(id), sig = s.epoch + '/' + (s.open ? s.count + '/' + s.next : 'x' + s.openAt);
    if (P.stock[id] === sig) continue;
    P.stock[id] = sig; k++;
    w.uv(T.unitIndex[defKey(def)] ?? 0).uv(s.epoch).u8(clamp(s.count, 0, 255)).u8((s.open ? 1 : 0) | (s.next !== null ? 2 : 0));
    if (!s.open) w.num(s.openAt);
    if (s.next !== null) w.num(s.next);
  }
  if (!k) { w.n = at; return false; }
  w.patch8(at, k);
  return true;
}
function privateOf(p) {
  return JSON.stringify({ rs: p.research ? [p.research.id, p.research.level, p.research.doneAt] : null,
    up: KINDS.map(k => (p.upgrading[k] ? [p.upgrading[k].level, p.upgrading[k].doneAt] : null)), at: KINDS.map(k => p.shrineAt[k]), ep: KINDS.map(k => p.shrineEpoch[k]),
    sales: p.sales.map(s => [s.tower.id, s.doneAt]), v: VAULT_KEYS.map(k => p.vault[k]), b: p.builderAt, c: [...p.control],
    off: [...p.shrineOff].map(r => TTW_READY_RACES.indexOf(r)).sort((a, b) => a - b), n: p.shrineNone, a: p.affectShrine, rp: p.repicked, sw: p.swapped, aw: p.awaitingSwap, bt: p.lastArea });
}

// ---------------------------------------------------------------------------------------------------- the replica
// Reads one tower record into { id, def, c, r, owner, building, fromId, sellValue, kills }; def null for an index this
// page does not have.
export function readTtwTower(r, T) {
  const id = r.uv(), def = T.towers[r.uv()] || null, c = r.u8(), row = r.u8(), owner = r.u8(), bits = r.u8();
  const building = bits & TB.BUILDING ? r.uv() / BT : 0;
  const from = bits & TB.UPGRADE ? T.towers[r.uv()] : null;
  return { id, def, c, r: row, owner, building, fromId: from ? from.id : null, sellValue: r.num(), kills: r.uv() };
}
// Applies a tower record to the replica's tower: a real tower of the half (TtwField.makeTower), kept as long as it exists.
export function applyTtwTower(f, t, g, hostTime) {
  if (!t) { t = f.makeTower(g.def, g.c, g.r, { owner: g.owner }); t.id = g.id; f.byId.set(g.id, t); t.sold = false; }
  t.def = g.def; t.owner = g.owner; t.building = g.building; t.doneAt = hostTime + g.building; t.fromId = g.fromId;
  t.sellValue = g.sellValue; t.kills = g.kills;
  return t;
}
// Puts the mirrored towers into the half's grid (what TtwField.place and unplace do) and marks their owners' tech.
export function mirrorTtwField(w, f) {
  f.towers = [...f.byId.values()].sort((a, b) => a.id - b.id);
  f.occupied.clear(); f.resetBlocked();
  for (const t of f.towers) { const i = f.index(t.c, t.r); f.occupied.set(i, t); f.blocked[i] = 1; }
  f.towersChanged();
  for (const s of w.ring) if (w.players[s].team === f.team) w.techDirty.add(s);
}

export function readTtwBlock(r, w, T) {
  const head = r.u8();
  if (head & HEAD.CLOCK) { w.round = r.uv(); w.nextRound = r.uv(); }
  if (head & HEAD.TEAMS) for (const t of [1, 2]) { w.teams[t].lives = r.uv(); const b = r.u8(); w.teams[t].leaked = !!(b & 1); w.teams[t].lost = !!(b & 2); }
  if (head & HEAD.RARE) {
    const o = JSON.parse(r.str());
    w.options.modes = o.modes; w.modesSet = o.set; w.revealUntil[w.home] = o.reveal; w.randomGone = o.rg; w.repickGone = o.pg;
    w.swapPool[w.home] = o.pool;
  }
  for (let n = r.u8(); n > 0; n--) {
    const slot = r.u8(), parts = r.u8(), p = w.player(slot);
    if (!p) throw new RangeError('unknown player');
    if (parts & PART.STATS) { p.income = r.num(); p.sends = r.uv(); p.kills = r.uv(); p.value = r.num(); p.leaks = r.uv(); p.creepTime = r.num(); }
    if (parts & PART.PUBLIC) {
      const b = r.u8(), race = r.u8();
      p.alive = !!(b & 1); p.left = !!(b & 2); p.gone = !!(b & 4); p.playing = !!(b & 8); p.hidden = !!(b & 16); p.built = !!(b & 32); p.opened = !!(b & 64); p.kicked = !!(b & 128);
      p.race = race ? TTW_READY_RACES[race - 1] || null : null; p.builder = p.race ? raceOf(p.race).builder : null;
      p.generator = r.u8(); p.shrine.creep = r.u8(); p.shrine.boss = r.u8(); p.foodBonus = r.num();
    }
    if (parts & PART.PURSE) { p.gold = r.num(); p.lumber = r.num(); }
    if (parts & PART.STOCK) for (let k = r.u8(); k > 0; k--) {
      const def = T.units[r.uv()], epoch = r.uv(), count = r.u8(), bits = r.u8();
      const openAt = bits & 1 ? 0 : r.num(), next = bits & 2 ? r.num() : null;
      if (def) p.stock.set(def.id, { epoch, openAt, open: !!(bits & 1), count, next });
    }
    if (parts & PART.PRIVATE) {
      const o = JSON.parse(r.str());
      p.research = o.rs ? { id: o.rs[0], level: o.rs[1], doneAt: o.rs[2] } : null;
      KINDS.forEach((k, i) => { const u = o.up[i]; p.upgrading[k] = u ? { level: u[0], doneAt: u[1] } : null; p.shrineAt[k] = o.at[i]; p.shrineEpoch[k] = o.ep[i]; });
      p.salesOf = o.sales; VAULT_KEYS.forEach((k, i) => { p.vault[k] = o.v[i]; });
      p.builderAt = o.b; p.control = new Set(o.c); p.shrineOff = new Set(o.off.map(i => TTW_READY_RACES[i]));
      p.shrineNone = o.n; p.affectShrine = o.a; p.repicked = o.rp; p.swapped = o.sw; p.awaitingSwap = o.aw; p.lastArea = o.bt;
    }
    if (parts & PART.TECHS) {
      p.techs = {};
      for (let k = r.u8(); k > 0; k--) { const id = RESEARCH_IDS[r.uv()], lv = r.u8(); if (id) p.techs[id] = lv; }
      w.techDirty.add(slot);
    }
  }
}
// After a frame: the sales point at the mirrored towers, and the players whose towers or researches changed get their
// tech, each tower in its variant (the engine's own code: Races.refreshTech).
export function settleTtw(w) {
  for (const s of w.ring) {
    const p = w.players[s], f = w.fields[p.team];
    p.sales = (p.salesOf || []).map(([id, doneAt]) => ({ tower: f.byId.get(id), doneAt })).filter(x => x.tower);
  }
  for (const s of w.techDirty) Races.refreshTech(w, w.players[s], true);
  w.techDirty.clear();
}
// A match event on this page: its tower the mirrored one (it may be gone already). false: nothing to show it with.
export function unpackTtwEvent(w, e) {
  if (typeof e.tower !== 'number') return true;
  const p = w.player(e.slot), f = p ? w.fields[p.team] : null, t = f ? f.byId.get(e.tower) || f.grave.get(e.tower)?.t : null;
  if (!t) return false;
  e.tower = t;
  return true;
}

// The replica's world for a Tropical Tower Wars match: a TtwMatch that is never stepped or commanded, whose players, teams
// and halves mirror the host's, so the console, the card and the scoreboard (src/client/ttw_card.js) ask it the match's
// own questions (whyNotBuild, whyNotSend, shop, foodCap, scoreboard ...) on the mirrored state.
export class TtwWorld extends TtwMatch {
  constructor(start) {
    const o = start.options && typeof start.options === 'object' ? start.options : {}, bad = () => new Error('This game is played on a map this page does not have.');
    if (o.map !== 'ttw' || o.rules !== 'ttw' || !Array.isArray(start.players) || start.players.some(q => !q || !Number.isInteger(q.slot) || q.slot < 1 || q.slot > SLOTS)) throw bad();
    super({ slots: start.players.map(q => ({ slot: q.slot, name: q.name, kind: q.kind, difficulty: q.difficulty ?? null })), seed: start.seed,
      options: { sameRace: !!o.sameRace, training: false } });
    if (!this.player(start.you)) throw bad();
    this.tick = 0; this.me = start.you;
    this.home = this.players[start.you].team;       // my team: my half's lane
    this.laneIds = [1, 2];                          // the lanes are the halves, by team
    this.layouts = {}; this.pending = []; this.techDirty = new Set();
    this.extra = { on: false, slot: null };         // (Line Tower Wars' -onextra: never on here)
    const named = start.layouts && typeof start.layouts === 'object' ? start.layouts : {};
    for (const t of this.laneIds) {
      const f = this.fields[t], L = f.geo.layout;
      if (named[t] !== undefined && named[t] !== L.id) throw bad();
      this.layouts[t] = L;
      Object.assign(f, { slot: t, byId: new Map(), grave: new Map(), towerVer: 0, tracked: [], creepById: new Map(), pending: [],
        rt: 0, delay: null, interval: 4 / TPS, period: 4 / TPS, lastUpdate: null });
      f.visible = (c) => !c.def.invisible || !!c.seen;   // the host's true-sight answer travels with each creep
    }
    // the clock is the host's (tick, from the frames), not a stepped one
    Object.defineProperty(this, 'ticks', { get() { return Math.floor(this.tick); }, set() {} });
  }
  // The stock on the host's clock (world.time runs a little behind it, for the creeps), counted on a copy: what the host
  // last said stays as it said it.
  stockNow(p, def, kind) {
    const s = p.stock.get(def.id);
    return TtwMatch.prototype.stockNow.call({ time: this.tick / TPS }, { shrineAt: p.shrineAt, shrineEpoch: p.shrineEpoch, stock: new Map(s ? [[def.id, { ...s }]] : []) }, def, kind);
  }
}
