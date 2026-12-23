// Tropical Tower Wars' match as the world the Line Tower Wars screen draws (docs/PLAN-maps.md, Phase 10; DOM-free, so
// tools/ttw_test.mjs checks it): its two "players" are the teams, its two lanes the halves, each drawn north up (the
// match's local y grows north, the screen's south), the towers, creeps and missiles handed over as cached proxies with
// the flipped positions and their art keys (TTW unit ids collide with Line Tower Wars' art: ttw_art.js), the halves'
// events translated the same way. The fog: the enemy's half is handed over empty (no towers, creeps, missiles or
// events) while no Reveal or -fs lifts the mask (docs/SPEC-ttw.md section 1). In a local game the whole match runs in the
// page, so only this view hides it; online the host does not send a masked half (src/net/ttw.js ttwHidden).
import { TTW_MAP } from '../data/ttw.js?v=699a447cb7ee';
import { TTW_RACES } from '../data/ttw_races.js?v=699a447cb7ee';
import { artOf } from './ttw_art.js?v=699a447cb7ee';

const defProxies = new WeakMap();
// A TTW def with the art key of its TTW sprite (ttw_art.js), and an upgrades list (the screen's mark of a tower).
export function defP(def) {
  if (!def) return def;
  let p = defProxies.get(def);
  if (!p) { p = Object.create(def, { art: { value: artOf(def.id) }, upgrades: { value: def.upgrades || [] } }); defProxies.set(def, p); }
  return p;
}
const isTower = (o) => o && typeof o === 'object' && 'sellValue' in o;

// ---------------------------------------------------------------------------------------------------- the view
// One half as a lane: its towers, creeps, missiles and events as proxies in render coordinates.
class ViewLane {
  constructor(field, view) {
    this.f = field; this.view = view; this.rows = field.rows;
    this.towers = []; this.creeps = []; this.missiles = []; this.events = [];
    this.tp = new WeakMap(); this.cp = new WeakMap(); this.mp = new WeakMap();
    this.stats = field.stats;
  }
  get time() { return this.f.time; }
  visible(c) { return this.f.visible(c._o || c); }
  towerAt(c, r) { const t = this.f.towerAt(c, this.rows - 1 - r); return t ? this.tower(t) : null; }
  tower(t) {
    let p = this.tp.get(t);
    if (!p) { p = Object.create(t); p._o = t; this.tp.set(t, p); }
    p.y = this.rows - t.y; p.r = this.rows - 1 - t.r; p.def = defP(t.def); p.buildTotal = t.def.buildTime || 1;
    const m = this.view.match, o = m.players[t.owner], sale = o && o.sales.find(s => s.tower === t);
    if (sale) { p.saleFrom ??= m.ticks; p.sellAt = this.f.time + Math.max(0, (sale.doneAt - m.ticks) / Math.max(1, sale.doneAt - p.saleFrom)); }
    else if (p.sellAt !== undefined) { p.sellAt = undefined; p.saleFrom = undefined; }
    return p;
  }
  creep(c) {
    let p = this.cp.get(c);
    if (!p) { p = Object.create(c); p._o = c; this.cp.set(c, p); }
    p.y = this.rows - c.y; p.diry = -c.diry;
    return p;
  }
  missile(m) {
    let p = this.mp.get(m);
    if (!p) { p = Object.create(m); p._o = m; this.mp.set(m, p); }
    p.y = this.rows - m.y; p.sy = this.rows - m.sy; p.ty = this.rows - m.ty;
    p.tower = this.tower(m.tower); p.target = m.target ? this.creep(m.target) : null;
    return p;
  }
  // an event of the half in render coordinates
  event(e) {
    const o = { ...e };
    for (const k of ['tower', 'creep', 'target', 'by']) if (e[k] && typeof e[k] === 'object') o[k] = isTower(e[k]) ? this.tower(e[k]) : this.creep(e[k]);
    if (typeof e.y === 'number') o.y = this.rows - e.y;
    if (o.type === 'remove' && o.tower) o.type = 'destroyed';
    return o;
  }
  sync(hidden) {
    const f = this.f;
    this.towers.length = 0; this.creeps.length = 0; this.missiles.length = 0;
    if (!hidden) {
      for (const t of f.towers) if (!t.removed) this.towers.push(this.tower(t));
      for (const c of f.creeps) if (!c.dead) this.creeps.push(this.creep(c));
      for (const m of f.missiles) if (!m.done) this.missiles.push(this.missile(m));
      for (const e of f.events) this.events.push(this.event(e));
    }
    f.events.length = 0;
  }
}
// The match as the Line Tower Wars screen reads a world: teams as its slots, halves as its lanes.
export class TtwView {
  constructor(match, slot) {
    this.match = match; this.slot = slot; this.team = match.players[slot].team; this.map = 'ttw';
    this.ring = [1, 2];
    const me = slot;
    this.players = {};
    for (const t of [1, 2]) {
      this.players[t] = {
        slot: t, kind: 'human',
        get alive() { return !match.teams[t].lost; },
        get name() { return match.teams[t].name; },
        get income() { return match.players[me].team === t ? match.players[me].income : 0; },
        get lives() { return match.teams[t].lives; },
      };
    }
    this.lanes = { 1: new ViewLane(match.fields[1], this), 2: new ViewLane(match.fields[2], this) };
    this.fog = null;
    this.seen = new WeakSet();   // match events already handed to the halves' effects
  }
  get events() { return this.match.events; }
  get time() { return this.match.time; }
  get phase() { return this.match.phase; }
  get winner() { return this.match.winner; }
  get options() { return this.match.options; }
  next() { return null; }
  raceName(r) { return TTW_RACES[r] ? TTW_RACES[r].name : r; }
  teamName(t) { return TTW_MAP.teams[t].name; }
  // the enemy half is masked while no Reveal or -fs lifts it (and after the end, as the map lifts the fog)
  fogged() {
    const m = this.match, other = 3 - this.team;
    return m.phase === 'over' || m.hasMode('fs') || m.revealUntil[this.team] > m.time ? null : other;
  }
  sync() {
    this.fog = this.fogged();
    for (const t of [1, 2]) this.lanes[t].sync(this.fog === t);
    // the match's own build, upgrade and sale events go to their half's effects
    for (const e of this.match.events) {
      if (this.seen.has(e)) continue;
      this.seen.add(e);
      if ((e.type === 'build' || e.type === 'upgrade' || e.type === 'sold') && e.tower) {
        const p = this.match.players[e.slot], t = p ? p.team : null;
        if (!t || this.fog === t) continue;
        const L = this.lanes[t];
        L.events.push(e.type === 'sold' ? { type: 'sell', tower: L.tower(e.tower), gold: e.gold } : { type: e.type, tower: L.tower(e.tower) });
      }
    }
  }
}
