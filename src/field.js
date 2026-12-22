// The combat core shared by every mode: towers, creeps and missiles, the WC3 damage and armour rules, splash, bounce,
// slow, poison, bash, the slow aura, immolation, true sight, bounty and the event stream the renderer and effects use.
// Line Tower Wars lanes (src/lane.js) add the phase-3 rules on top by overriding hooks (creep auras and regeneration,
// reincarnation, hardened skin, attackers and tower hit points); Classic Defense uses this file as it is.
// Movement is pluggable: a mover's advance(c, tiles) moves a creep `tiles` along its route and returns true when the
// creep has reached the end. Classic Defense (src/game.js) uses a fixed road; Line Tower Wars lanes (src/lane.js) use
// a flow field. Subclasses decide what an arrival or a kill means by overriding arrive(c) and kill(c).
// The combat rules are an input (`rules`): the damage table, its armour columns and the splash factors. By default they
// are src/data/rules.js's (Classic Defense and Line Tower Wars), so both play exactly as before.
// The other maps' WC3 mechanics (docs/PLAN-maps.md, Phase 1) are an opt-in layer, src/field_mods.js, on when the rules
// set `ext` (src/field_rules.js): def flags (crit, multishot, auras, burns, mana and spells, two weapons, frost, armour
// debuffs, noAttack, nonBlocking), the modifier layer, buff-name stacking, speed limits, the spells row, script stuns,
// disarm, taunt, kill credit for every periodic damage and the onKill hook. Line Tower Wars and Classic never set it,
// so they play byte for byte as before.
import { DAMAGE, ARMOR } from './data/rules.js?v=435e1b9c1d03';
import * as X from './field_mods.js?v=435e1b9c1d03';

export const TILE = 128;             // WC3 units per tile (one tower footprint)
export const BUILD_TIME = 1.0;       // construction animation, seconds
export const SPLASH_MED = 0.5, SPLASH_SMALL = 0.25;  // WC3 default splash damage factors
export const MIN_SPEED = 150;        // WC3 default minimum move speed

// The default rules object: { damage: { attackType: [factor per armour type] }, armor: [armour types], splashMed,
// splashSmall }. Another map passes its own (a missing field keeps these values); src/field_rules.js makes Gem TD's and
// Tropical Tower Wars' from their data, with the `ext` layer's fields (src/field_mods.js lists them).
export const DEFAULT_RULES = Object.freeze({ damage: DAMAGE, armor: ARMOR, splashMed: SPLASH_MED, splashSmall: SPLASH_SMALL });

export const armorFactor = (a) => a >= 0 ? 1 - (0.06 * a) / (1 + 0.06 * a) : 2 - Math.pow(0.94, -a);
// The damage table factor of an attack type against an armour type (the default rules' table, or `rules`'s).
export const typeFactor = (atk, armorType, rules = DEFAULT_RULES) => {
  const D = rules.damage;
  return (D[atk] || D.normal)[Math.max(0, rules.armor.indexOf(armorType))];
};
export const avgDamage = (t) => t.dmgBase + t.dice * (t.sides + 1) / 2;

// Air or ground as a target: Line Tower Wars units carry the map's Targeted As (`air`), which can differ from how they
// move (h01M Phoenix flies but is targeted as ground); Classic creeps only have `flying`.
export const isAirTarget = (def) => def.air ?? def.flying;

export class Field {
  // ids: the id counter ({ next }). A match passes one counter to all its lanes, so ids are unique across the match and
  // a creep keeps its id when it walks into another lane; every game or match starts again at 1, whatever ran before.
  // rules: the combat rules (DEFAULT_RULES unless a map brings its own).
  constructor({ rng = Math.random, mover = null, ids = null, rules = DEFAULT_RULES } = {}) {
    this.rng = rng;                  // injectable: Math.random by default, a seeded generator for tests and matches
    this.rules = rules === DEFAULT_RULES ? rules : { ...DEFAULT_RULES, ...rules };
    this.ext = !!this.rules.ext;     // the other maps' layer (src/field_mods.js); never on in Line Tower Wars or Classic
    this.mover = mover;
    this.ids = ids || { next: 1 };
    this.towers = []; this.creeps = []; this.missiles = []; this.events = [];
    this.time = 0;
    this.visEpoch = 0;               // bumped whenever creeps move or towers change; visible() caches per epoch
  }
  emit(e) { this.events.push(e); }
  nextId() { return this.ids.next++; }
  roll(dice, sides) { let s = 0; for (let i = 0; i < dice; i++) s += 1 + Math.floor(this.rng() * sides); return s; }
  // This field's damage table factor (its rules' table).
  typeFactor(atk, armorType) { return typeFactor(atk, armorType, this.rules); }

  // ---------- hooks ----------
  arrive(c) { c.dead = true; c.leaked = true; }   // the creep reached the end of its route
  kill(c) { this.emit({ type: 'death', creep: c, gold: c.def.bounty }); }   // the creep died (not by leaking)
  towersChanged() { this.visEpoch++; }
  // A tower killed a creep (the `ext` layer, just before kill(c)): counts the tower's kills. Modes override it for kill
  // awards and kill-scaled levels (call super to keep the count).
  onKill(t, c) { t.kills = (t.kills || 0) + 1; }
  // Whether research `id` is done for tower t (a weapon's enabledBy). A mode keeps its players' researches; by default a
  // tower's own `techs` set, then the field's.
  hasTech(t, id) { return !!((t.techs && t.techs.has(id)) || (this.techs && this.techs.has(id))); }
  // A spell of kind 'custom' (a map's own, src/field_mods.js castSpell): modes override it.
  castCustom(t, s, target) {}

  // ---------- one simulation step of combat ----------
  combat(dt) {
    for (const t of this.towers) if (t.building > 0) t.building = Math.max(0, t.building - dt);
    this.auras();
    for (const c of this.creeps) this.move(c, dt);
    this.visEpoch++;
    if (this.ext) X.manaTick(this, dt);
    for (const t of this.towers) if (!t.building) this.attack(t, dt);
    for (const m of this.missiles) this.fly(m, dt);
    if (this.missiles.some(m => m.done)) this.missiles = this.missiles.filter(m => !m.done);
    if (this.ext) X.burnTick(this, dt);
    for (const c of this.creeps) this.tickBuffs(c, dt);
    this.collect();
  }
  collect() {
    for (const c of this.creeps) if (c.dead && !c.counted) {
      c.counted = true;
      if (!c.leaked) {
        if (this.ext && c.killer) this.onKill(c.killer, c);
        this.kill(c);
      }
    }
    if (this.creeps.some(c => c.dead)) this.creeps = this.creeps.filter(c => !c.dead);
  }

  auras() {
    if (this.ext) { X.auras(this); return; }
    for (const c of this.creeps) { c.auraSlow = 0; c.burn = 0; }
    for (const t of this.towers) {
      if (t.building) continue;
      const d = t.def;
      if (!d.auraSlow && !d.immolation) continue;
      // cheap reject before the exact distance: outside this box both rings miss (padded, so no edge case changes)
      const R = Math.max(d.auraSlow ? d.auraSlow.range : 0, d.immolation ? d.immolation.range + 64 : 0) / TILE + 1e-6;
      for (const c of this.creeps) {
        if (Math.abs(c.x - t.x) > R || Math.abs(c.y - t.y) > R) continue;
        const dist = Math.hypot(c.x - t.x, c.y - t.y) * TILE;
        if (d.auraSlow && dist <= d.auraSlow.range && !c.def.magicImmune) c.auraSlow = Math.max(c.auraSlow, d.auraSlow.pct);
        if (d.immolation && dist <= d.immolation.range + 64) c.burn += d.immolation.dps;
      }
    }
  }
  speedOf(c) {
    if (this.ext) return X.speedOf(this, c);
    if (c.stunUntil > this.time) return 0;
    let slow = c.slowUntil > this.time ? c.slowPct : 0;
    if (c.auraSlow > slow) slow = c.auraSlow;
    for (const p of c.poisons) { const v = p.slow || 0; if (v > slow) slow = v; }
    const s = c.def.speed * (1 - slow / 100);
    return Math.max(Math.min(MIN_SPEED, c.def.speed), s);
  }
  move(c, dt) {
    if (c.idle) return;              // a creep with no orders stands where it is (Line Tower Wars: a leaver's lane)
    const speed = this.speedOf(c);
    if (c.speedNow !== undefined) c.walk += dt * speed / 60;
    c.speedNow = speed;
    if (this.ext && c.taunt && X.taunted(this, c, speed / TILE * dt)) return;   // walks to its taunter instead (the `ext` layer)
    if (this.mover.advance(c, speed / TILE * dt)) this.arrive(c);
  }
  // Invisible creeps need a finished true-sight tower in range. Cached per creep until creeps move or towers change.
  visible(c) {
    if (!c.def.invisible) return true;
    if (c.visEpoch !== this.visEpoch) {
      c.visEpoch = this.visEpoch;
      c.vis = this.towers.some(t => t.def.trueSight && !t.building && Math.hypot(c.x - t.x, c.y - t.y) * TILE <= t.def.trueSight);
    }
    return c.vis;
  }
  // Whether tower t can attack creep c (any of its enabled weapons, for a tower with two: def.attacks).
  canHit(t, c) {
    const d = t.def;
    if (c.dead) return false;
    if (this.ext && d.attacks !== undefined) { for (const w of X.weapons(this, t)) if (this.weaponCanHit(w, c)) return true; return false; }
    if (isAirTarget(c.def) ? !d.targetsAir : !d.targetsGround) return false;
    if (d.attackType === 'magic' && c.def.magicImmune) return false;
    return this.visible(c);
  }
  weaponCanHit(d, c) {
    if (isAirTarget(c.def) ? !d.targetsAir : !d.targetsGround) return false;
    if (d.attackType === 'magic' && c.def.magicImmune) return false;
    return this.visible(c);
  }
  inRange(t, c, extra = 0) {
    const d = this.ext && t.def.attacks !== undefined ? X.reach(this, t) : t.def;
    return Math.hypot(c.x - t.x, c.y - t.y) * TILE <= d.range + 48 + extra;
  }
  attack(t, dt) {
    t.cd -= dt;
    // the layer (src/field_mods.js attack) fires once the cooldown is spent to within rounding and carries the
    // overshoot; Line Tower Wars and Classic keep their own timing (a strict 0 and no carry), byte for byte
    if (this.ext) { if (t.cd <= X.CD_EPS) X.attack(this, t, dt); return; }
    if (t.cd > 0) return;
    if (!t.target || !this.canHit(t, t.target) || !this.inRange(t, t.target)) {
      t.target = null;
      const d = t.def, R = (d.range + 48) / TILE;
      let best = null;
      for (const c of this.creeps) {
        if (best && c.dist <= best.dist) continue;
        const dx = c.x - t.x, dy = c.y - t.y;
        if (Math.abs(dx) > R || Math.abs(dy) > R) continue;   // cheap reject before the exact checks (pure filters: order is free)
        if (c.dead || (isAirTarget(c.def) ? !d.targetsAir : !d.targetsGround)) continue;
        if (this.canHit(t, c) && this.inRange(t, c)) best = c;
      }
      t.target = best;
    }
    const c = t.target; if (!c) return;
    t.cd = t.def.cooldown;
    t.aim = Math.atan2(c.y - t.y, c.x - t.x); t.firedAt = this.time;
    const d = t.def, dmg = d.dmgBase + this.roll(d.dice, d.sides);
    this.emit({ type: 'shot', tower: t, target: c });
    if (d.weapon === 'instant' || d.weapon === 'normal') { this.impact(t, c, dmg, c.x, c.y); return; }
    const m = { id: this.nextId(), tower: t, def: d, target: c, dmg, x: t.x, y: t.y - 0.45, sx: t.x, sy: t.y - 0.45,
      tx: c.x, ty: c.y, speed: d.missileSpeed / TILE, done: false, bounces: d.bounce ? d.bounce.targets : 0, hit: new Set(), t: 0 };
    if (d.weapon === 'artillery') {   // lands where the target was, after a ballistic arc
      m.flight = Math.max(0.35, Math.hypot(m.tx - m.x, m.ty - m.y) / m.speed);
    }
    this.missiles.push(m);
  }
  // The layer's attacks (src/field_mods.js attack): one attack of weapon d at creep c, at once for an instant or melee
  // weapon, else a missile. `extra`: a multishot's extra target.
  launch(t, d, c, dmg, extra = false) {
    if (d.weapon === 'instant' || d.weapon === 'normal') { this.impact(t, c, dmg, c.x, c.y, undefined, d, extra); return; }
    const m = { id: this.nextId(), tower: t, def: d, target: c, dmg, x: t.x, y: t.y - 0.45, sx: t.x, sy: t.y - 0.45,
      tx: c.x, ty: c.y, speed: d.missileSpeed / TILE, done: false, bounces: t.bounceTargets ?? (d.bounce ? d.bounce.targets : 0), hit: new Set(), t: 0 };
    if (extra) m.extra = true;
    if (d.weapon === 'artillery') {   // lands where the target was, after a ballistic arc
      m.flight = Math.max(0.35, Math.hypot(m.tx - m.x, m.ty - m.y) / m.speed);
    }
    this.missiles.push(m);
  }
  fly(m, dt) {
    m.t += dt;
    if (m.flight) {
      const k = Math.min(1, m.t / m.flight);
      m.x = m.sx + (m.tx - m.sx) * k; m.y = m.sy + (m.ty - m.sy) * k; m.arc = Math.sin(Math.PI * k);
      if (k >= 1) { m.done = true; this.impact(m.tower, this.ext ? X.artilleryPrimary(this, m) : null, m.dmg, m.tx, m.ty, m, m.def, m.extra); }
      return;
    }
    const c = m.target;
    if (!c.dead) { m.tx = c.x; m.ty = c.y; }
    const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy), s = m.speed * dt;
    m.ang = Math.atan2(dy, dx);
    if (d <= s) {
      m.x = m.tx; m.y = m.ty;
      if (c.dead && !m.def.splash) { m.done = true; return; }
      this.impact(m.tower, c.dead ? null : c, m.dmg, m.tx, m.ty, m, m.def, m.extra);
      if (m.bounces > 0 && !m.done) this.bounce(m, c); else m.done = true;
      return;
    }
    m.x += dx / d * s; m.y += dy / d * s;
  }
  bounce(m, from) {
    m.hit.add(from.id); m.bounces--;
    const range = (m.def.bounce.range) / TILE;
    let next = null, bd = Infinity;
    for (const c of this.creeps) {
      if (m.hit.has(c.id) || !this.canHit(m.tower, c)) continue;
      const d = Math.hypot(c.x - from.x, c.y - from.y);
      if (d <= range && d < bd) { bd = d; next = c; }
    }
    if (!next) { m.done = true; return; }
    m.target = next; m.dmg *= 1 - m.def.bounce.loss;
  }
  // `amount` of damage from tower t to creep c. kind 'spell': no armour (and, with the rules' spellsRow, the table's
  // `atk` row, 'spells' unless given; a magic-immune creep takes none under MagicImmunesResistDamage unless the damage
  // is `universal`, WC3's DAMAGE_TYPE_UNIVERSAL); otherwise an attack of type `atk` (the tower's by default) against
  // the creep's armour type and armour (the def's plus its armour buffs, c.armorDelta).
  damage(t, c, amount, kind, atk, universal = false) {
    if (c.dead) return;
    let dmg = amount;
    if (kind !== 'spell') dmg *= this.typeFactor(atk ?? t.def.attackType, c.def.armorType) * armorFactor(this.ext && c.armorDelta ? c.def.armor + c.armorDelta : c.def.armor);
    else if (this.ext) { if (c.def.magicImmune && this.rules.magicImmunesResist && !universal) return; if (this.rules.spellsRow) dmg *= this.typeFactor(atk ?? 'spells', c.def.armorType); }
    c.hp -= dmg;
    if (c.hp <= 0) { c.dead = true; c.killer = t; }
  }
  // An attack of weapon d (the tower's def unless it has two) lands: on creep c (null: on the ground at x, y), with its
  // splash. `extra`: a multishot's extra target (no on-hit spells).
  impact(t, c, dmg, x, y, m, d = t.def, extra = false) {
    this.emit({ type: 'impact', tower: t, creep: c, x, y, missile: d.missile, splash: d.splash && d.weapon !== 'mbounce' ? d.splash : null });
    // Evasion: Line Tower Wars units carry the ability's own chance (`evade`); Classic creeps keep 10%.
    if (c && !c.dead && !(c.def.evasion && this.rng() < (c.def.evade ?? 0.1))) {
      this.damage(t, c, dmg, undefined, d.attackType);
      this.onHit(t, c, d);
      if (this.ext && d.spells && !extra) X.trigger(this, t, 'hit', c, d);
      if (d.bash && this.rng() * 100 < d.bash.chance) { this.damage(t, c, d.bash.dmg, undefined, d.attackType); c.stunUntil = this.time + d.bash.stun; this.emit({ type: 'bash', creep: c }); }
    }
    if (d.splash && d.weapon !== 'mbounce') {
      const R = Math.max(d.splash.full, d.splash.medium, d.splash.small) / TILE;
      for (const o of this.creeps) {
        if (o === c || o.dead) continue;
        if (Math.abs(o.x - x) > R || Math.abs(o.y - y) > R) continue;   // outside every splash ring
        if (!this.ext) { if (!this.canHit(t, o)) continue; }
        else if (!X.splashHits(this, t, d, o)) continue;
        const r = Math.hypot(o.x - x, o.y - y) * TILE;
        const f = r <= d.splash.full ? 1 : r <= d.splash.medium ? (this.ext ? d.splash.mediumFactor ?? this.rules.splashMed : this.rules.splashMed)
          : r <= d.splash.small ? (this.ext ? d.splash.smallFactor ?? this.rules.splashSmall : this.rules.splashSmall) : 0;
        if (f) { this.damage(t, o, dmg * f, undefined, d.attackType); this.onHit(t, o, d); }
      }
    }
  }
  // On-hit effects of weapon d (the tower's def unless it has two): slow, poison; with the `ext` layer frost and armour
  // debuffs too, all as named buffs (src/field_mods.js).
  onHit(t, c, d = t.def) {
    if (c.dead || c.def.magicImmune) return;
    if (this.ext) { X.onHit(this, t, c, d); return; }
    if (d.slow) { c.slowPct = Math.max(c.slowUntil > this.time ? c.slowPct : 0, d.slow.pct); c.slowUntil = this.time + d.slow.dur; }
    if (d.poison) { c.poisons = c.poisons.filter(p => p.src !== t); c.poisons.push({ src: t, dps: d.poison.dps, slow: d.poison.slow, until: this.time + d.poison.dur }); }
  }
  tickBuffs(c, dt) {
    if (c.dead) return;
    if (c.poisons.length && c.poisons.some(p => p.until <= this.time)) c.poisons = c.poisons.filter(p => p.until > this.time);
    for (const p of c.poisons) this.damage(p.src, c, p.dps * dt, 'spell');
    if (this.ext) { X.tickBuffs(this, c, dt); return; }
    if (c.burn && !c.dead) { c.hp -= c.burn * dt; if (c.hp <= 0) { c.dead = true; } }
  }

  // ---------- the `ext` layer's actions, for modes and scripts (src/field_mods.js) ----------
  stun(c, dur) { return X.stun(this, c, dur); }                   // a script stun (true if it took)
  stunned(c) { return c.stunUntil > this.time || c.scriptStunUntil > this.time; }
  disarm(t, dur) { t.disarmUntil = Math.max(t.disarmUntil || 0, this.time + dur); }
  taunt(c, by, dur) { X.taunt(this, c, by, dur); }
  applyBuff(u, name, buff) { return X.applyBuff(this, u, name, buff); }   // a named timed buff on a creep or tower
}
