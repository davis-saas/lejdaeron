// The WC3 combat mechanics Gem TD and Tropical Tower Wars share (docs/PLAN-maps.md, Phase 1), as an opt-in layer of
// src/field.js. Field calls these functions only when its rules switch the layer on (`rules.ext`), and the defs' flags
// below mean something only then; Line Tower Wars and Classic Defense never do, so they play exactly as before (and
// their hot paths do no extra work). Every function takes the field `f` first.
//
// The rules fields of the layer (src/field_rules.js makes them from each map's generated data):
//   ext: true            the layer is on: everything below.
//   spellsRow            spell damage is scaled by the damage table's row ('spells' unless the source names another),
//                        still ignoring armour (Line Tower Wars: spell damage skips the table).
//   minSpeed, maxSpeed   creep speed limits (MinUnitSpeed, MaxUnitSpeed): a slow never takes a creep below minSpeed.
//   frostMove, frostAttack   what a frost attack takes off (FrostMoveSpeedDecrease, FrostAttackSpeedDecrease).
//   moveBonusesStack     whether movement bonuses from different buffs add up (MoveSpeedBonusesStack; slows always do).
//   magicImmunesResist   spell damage does nothing to a magic-immune creep (MagicImmunesResistDamage).
//   stunImmunity         script stuns (stun()): none can start within this many seconds after the last one ended.
//   burnKillBonus        script burns deal base + per x floor(min(kills, capKills) / step) times their damage.
//   burnAttack           the damage table row of the burns ('spells').
//   burnUniversal        the burns' damage type is universal (DAMAGE_TYPE_UNIVERSAL): they hurt magic-immune creeps too.
//
// Defs (towers) can carry, besides Field's own fields:
//   noAttack             no weapon (uaen 0): the tower never attacks (it may still have auras, burns, spells).
//   nonBlocking          creeps walk over it (src/grid_field.js place()).
//   attacks              two (or more) weapons: [{ ...weapon fields (dmgBase, dice, sides, cooldown, range, attackType,
//                        weapon, missile, missileSpeed, targetsAir, targetsGround, splash, bounce ...), enabledBy,
//                        disabledBy }]; a weapon is on while research `enabledBy` is done (and `disabledBy` is not);
//                        the tower keeps or picks a target only if one weapon on can hit it in range, and attacks with
//                        the first such weapon. Every other def field (crit, frost, 'attack' and 'hit' spells ...)
//                        applies to every weapon unless the weapon sets its own; mana and 'auto' spells are the
//                        tower's (its def's), not a weapon's.
//   crit {chance (%), mult}           critical strike: the attack's damage (with its bonuses) times mult (a tower's
//                        own `crit` / `critMult`, set by a mode, override it: Ancient Blood Stone's kill-scaled one).
//   bounce               (Field's) a tower's own `bounceTargets`, set by a mode, overrides the count (Dark Emerald).
//   multishot {extra, damage, area, maxTotal}   Barrage: each attack also hits up to `extra` more creeps within `area`
//                        of the tower (nearest first) with `damage` each (the attack's damage if none), at most
//                        `maxTotal` in all; one 'shot' per target. Not gated by a cooldown (docs/PLAN-maps.md, owner
//                        decision 6). The extra hits trigger no on-hit spells and do not crit.
//   splash {..., mediumFactor, smallFactor, targetsAir, targetsGround}   per-tower splash factors and a target filter
//                        (false: that kind takes no splash; an artillery primary still hits it).
//   frost {dur, buff, level}          on hit: the rules' frostMove (and frostAttack) as a named buff.
//   slow {pct, dur, buff}, poison {dps, slow, dur, buff}   as Field's; the slows become named buffs.
//   armorDebuff {armor, dur, buff, level}   on hit: armour minus `armor` for `dur` seconds (corruption, Desolate).
//   auras [{ to: 'towers' | 'self' | 'enemies', area, buff, ability, level, air, ground, allies, noSelf, classes,
//            notClasses, atkSpeed, dmgPct, dmg, manaRegen (towers), armor, armorPct, move, regen (enemies) }]
//                        towers: every tower of the source's owner within area (itself too unless `noSelf`;
//                        `allies`: every tower; `classes` / `notClasses`: only towers with / without one of those
//                        classes, the def's `classes`); armorPct: a share of the creep's own armour;
//                        self: the source only; enemies: creeps within area, air and ground unless air/ground is false.
//                        A tower's own `auras` list (kill awards, levels set by a mode) adds to its def's.
//   burns [{radius, period, damage, air, ground}]   every `period` s, spell damage to each creep within radius of the
//                        tower, times the kill bonus, credited to the tower (the first tick one period after it is up).
//   immolation           (Field's) with the layer on, its damage is spell damage credited to the tower.
//   mana {max, start, regen}          tower mana.
//   arrows {mana, dmg, slow}          an autocast arrow (Searing, Cold Arrows): while the tower has the mana, each
//                        attack spends it for `dmg` more damage (after the crit) and the slow on hit.
//   poison.skip          creep classes the poison does not affect (WC3's 'nonsapper' target flag).
//   spells [{ id, on: 'attack' | 'hit' | 'auto', chance (0..1), mana (spent), manaNeeded (default: mana), cooldown,
//             range, air, ground, target: 'enemy' | 'self' | 'ally' | 'allyOrSelf', buff, notClasses, effect }]
//                        cast when the tower attacks, when its attack hits, or by itself (auto) when ready, has the mana
//                        and wins its seeded chance roll. An autocast aims at the visible creep furthest along within
//                        range (the tower's reach if none), air and ground unless air/ground is false (an 'ally'
//                        autocast: the nearest other attacking tower in range without the spell's buff, 'allyOrSelf'
//                        the caster too when it is attacking (target flag self; it is the nearest), of no
//                        `notClasses` class); an effect's area
//                        hits every creep in it (seen or not), air and ground unless the effect's air/ground is false.
//                        effect: { kind: 'damage', amount, area, air, ground, attackType, stun, slow {move, dur, buff},
//                        armor {armor, dur, buff}, poison {dps, slow, dur, buff} } | { kind: 'chain', amount,
//                        targets, loss, range } (chain lightning: `targets` creeps in all, the target first, then each
//                        the nearest not yet hit within range of the last, the damage less `loss` a jump) |
//                        { kind: 'buff', buff, dur, level, atkSpeed, dmgPct, dmg } |
//                        { kind: 'custom' } (Field.castCustom, a mode's own).
//
// Buffs, by name (docs/SPEC-gemtd.md, Buff rules): buffs with different names stack; a same-named one exists once, a
// new application overwrites it unless the one in place has a higher level (an aura of a higher level wins the same
// way). A creep's or tower's timed buffs are in `u.buffs` (name -> {level, until, move, armor, regen, atkSpeed,
// dmgPct, dmg, manaRegen}); the auras reaching it this step in `u.auraBuffs`. From them: creep `armorDelta`,
// `moveDown` (the slows, added up), `moveUp` (the bonuses), `regenMod`; tower `mod` {atkSpeed, dmgPct, dmg, manaRegen}
// plus its static `bonus` (researches), the same fields.
// A tower's attack: cooldown / (1 + mod.atkSpeed), none while that rate is 0 or less, damage + mod.dmgPct x (dmgBase + the dice average) + mod.dmg (the
// owner decision: damage auras count ua1b plus the dice average), then the crit.
// Researches change towers through `bonus` and weapons' enabledBy: bump `f.techVersion` when they change.
import { TILE, isAirTarget, avgDamage } from './field.js?v=435e1b9c1d03';

// ---------------------------------------------------------------------------------------------- weapons
const ALL_WEAPONS = new WeakMap();
// Every weapon of a def with `attacks`, each a complete def-like object (the def's fields, then the weapon's own).
export function allWeapons(def) {
  let list = ALL_WEAPONS.get(def);
  if (!list) {
    list = def.attacks.map((a, i) => Object.freeze({ ...def, attacks: undefined, ...a, slot: a.slot ?? i + 1 }));
    ALL_WEAPONS.set(def, list);
  }
  return list;
}
function weaponOn(f, t, w) {
  return (!w.enabledBy || f.hasTech(t, w.enabledBy)) && !(w.disabledBy && f.hasTech(t, w.disabledBy));
}
function cacheWeapons(f, t) {
  const v = f.techVersion || 0;
  if (t.wDef === t.def && t.wVer === v) return;
  const list = allWeapons(t.def).filter(w => weaponOn(f, t, w));
  let range = 0, air = false, ground = false;
  for (const w of list) { range = Math.max(range, w.range); air ||= !!w.targetsAir; ground ||= !!w.targetsGround; }
  t.wDef = t.def; t.wVer = v; t.wList = list; t.wReach = { range, targetsAir: air, targetsGround: ground };
}
// The weapons of tower t that are on.
export function weapons(f, t) { cacheWeapons(f, t); return t.wList; }
// What t's weapons reach together: { range, targetsAir, targetsGround }.
export function reach(f, t) { cacheWeapons(f, t); return t.wReach; }
// The weapon t attacks creep c with: the first one on that can hit it in range (null if none).
export function pickWeapon(f, t, c) {
  const d = Math.hypot(c.x - t.x, c.y - t.y) * TILE;
  for (const w of weapons(f, t)) if (d <= w.range + 48 && f.weaponCanHit(w, c)) return w;
  return null;
}

// ---------------------------------------------------------------------------------------------- the attack
// A cooldown this close to 0 is spent: t.cd counts down in steps of 1/60 s, which floating point leaves a hair above 0
// after a whole number of steps (0.5 - 30 x 1/60 > 0), and the attack would wait one step more.
export const CD_EPS = 1e-9;
// Field.attack with the layer (the cooldown has run out): no attack without a weapon (noAttack) or while disarmed;
// targets as Field does, over every weapon that is on; then the weapon for that target, the modifiers, the crit, the
// 'attack' spells, the shot and the multishot's extra targets. dt: the step that spent the cooldown.
export function attack(f, t, dt = 0) {
  const def = t.def, multi = def.attacks !== undefined;
  if (def.noAttack || t.disarmUntil > f.time || !(attackRate(t) > 0)) return;   // the cooldown waits at 0 meanwhile
  // A target is good while one weapon on can hit it in range (a tower with one weapon: Field's own checks).
  const good = multi ? (c) => !c.dead && pickWeapon(f, t, c) !== null : (c) => f.canHit(t, c) && f.inRange(t, c);
  if (!t.target || !good(t.target)) {
    t.target = null;
    const d = multi ? reach(f, t) : def, R = (d.range + 48) / TILE;
    let best = null;
    for (const c of f.creeps) {
      if (best && c.dist <= best.dist) continue;
      const dx = c.x - t.x, dy = c.y - t.y;
      if (Math.abs(dx) > R || Math.abs(dy) > R) continue;
      if (c.dead || (isAirTarget(c.def) ? !d.targetsAir : !d.targetsGround)) continue;
      if (good(c)) best = c;
    }
    t.target = best;
  }
  const c = t.target;
  if (!c) return;
  const d = multi ? pickWeapon(f, t, c) : def;
  if (!d) return;
  // The cooldown runs from the moment it was spent, not from the step that noticed it: when it ran out inside the last
  // step (-dt < cd <= 0) the overshoot carries into the next one, so a 0.5 s weapon fires every 0.5 s and an aura's
  // odd cooldown keeps its average. A tower that waited for a target (cd ran out before this step) starts it now.
  t.cd = cooldown(f, t, d) + (t.cd < 0 && t.cd > -dt ? t.cd : 0);
  t.aim = Math.atan2(c.y - t.y, c.x - t.x); t.firedAt = f.time;
  const base = attackDamage(f, t, d, d.dmgBase + f.roll(d.dice, d.sides));
  let dmg = (t.crit ?? d.crit) ? crit(f, t, d, c, base) : base, shot = d;
  if (d.arrows && t.mana >= d.arrows.mana) { t.mana -= d.arrows.mana; dmg += d.arrows.dmg; shot = arrowDef(d); }
  f.emit({ type: 'shot', tower: t, target: c });
  if (d.spells) trigger(f, t, 'attack', c, d);
  f.launch(t, shot, c, dmg);
  if (d.multishot) multishot(f, t, d, c, base);   // the extras never crit
}
// The weapon def of an arrow shot: weapon d with the arrow's slow on hit (cached).
const ARROW_DEFS = new WeakMap();
function arrowDef(d) {
  let a = ARROW_DEFS.get(d);
  if (!a) { a = Object.freeze({ ...d, slow: d.arrows.slow ?? d.slow }); ARROW_DEFS.set(d, a); }
  return a;
}
// Whether splash of weapon d from tower t hurts creep o: what the weapon can hit, less the splash's own filter.
export function splashHits(f, t, d, o) {
  if (o.dead || !(t.def.attacks !== undefined ? f.weaponCanHit(d, o) : f.canHit(t, o))) return false;
  return isAirTarget(o.def) ? d.splash.targetsAir !== false : d.splash.targetsGround !== false;
}
// The tower's attack rate: 1 + mod.atkSpeed. At 0 or less the tower does not attack until it rises (attack() returns
// before the cooldown is set, so the tower attacks again on the first step the rate is back above 0); the engine's
// limits on the rate are not modelled (docs/PLAN-maps.md Phase 1 notes).
export function attackRate(t) { return 1 + (t.mod ? t.mod.atkSpeed : 0); }
// The cooldown after an attack of weapon d: divided by the attack rate (above 0 whenever attack() gets here).
export function cooldown(f, t, d) {
  const rate = attackRate(t);
  return rate > 0 ? d.cooldown / rate : d.cooldown;
}
// The attack's damage with the tower's modifiers (rolled = base + dice).
export function attackDamage(f, t, d, rolled) {
  const m = t.mod;
  if (!m) return rolled;
  let dmg = rolled;
  if (m.dmgPct) dmg += avgDamage(d) * m.dmgPct;
  if (m.dmg) dmg += m.dmg;
  return dmg;
}
// Critical strike: a seeded roll per attack (t.crit / t.critMult, set by a mode, override the def's).
export function crit(f, t, d, c, dmg) {
  const cr = t.crit ?? d.crit;
  if (!(f.rng() * 100 < cr.chance)) return dmg;
  const out = dmg * (t.critMult ?? cr.mult);
  f.emit({ type: 'crit', tower: t, target: c, dmg: out });
  return out;
}
// Barrage: the extra targets of one attack (see the header).
export function multishot(f, t, d, primary, dmg) {
  const ms = d.multishot, area = ms.area ?? d.range, R = area / TILE;
  const picks = [];
  for (const o of f.creeps) {
    if (o === primary || o.dead) continue;
    const dx = o.x - t.x, dy = o.y - t.y;
    if (Math.abs(dx) > R || Math.abs(dy) > R) continue;
    const r = Math.hypot(dx, dy) * TILE;
    if (r > area || !f.weaponCanHit(d, o)) continue;
    picks.push({ o, r });
  }
  picks.sort((a, b) => a.r - b.r || a.o.id - b.o.id);
  let total = 0;
  for (let i = 0; i < picks.length && i < ms.extra; i++) {
    const o = picks[i].o, x = ms.damage ?? dmg;
    if (ms.maxTotal !== undefined && total + x > ms.maxTotal) break;
    total += x;
    f.emit({ type: 'shot', tower: t, target: o, extra: true });
    f.launch(t, d, o, x, true);
  }
}

// An artillery shell lands where its target was and hurts what its splash reaches. With the layer, a primary target
// its splash cannot hurt (air, for the splash that excludes air), or a shell with no splash, takes the hit itself
// (docs/PLAN-maps.md, owner decision 6: an artillery primary does damage air).
export function artilleryPrimary(f, m) {
  const c = m.target, s = m.def.splash;
  if (!c || c.dead) return null;
  if (!s || (isAirTarget(c.def) ? s.targetsAir === false : s.targetsGround === false)) return c;
  return null;
}

// ---------------------------------------------------------------------------------------------- buffs
const isCreep = (u) => u.poisons !== undefined;
// Whether def d (a creep's or a tower's) has one of the classes in `list` (its `classes`, WC3's classification).
export const hasClass = (d, list) => { const k = d.classes; if (!k || !k.length) return false; for (const x of list) if (k.includes(x)) return true; return false; };
// Applies a timed buff `name` to creep or tower u: b { level, dur | until, move, armor, regen, atkSpeed, dmgPct, dmg,
// manaRegen, src }. Refused (false) while a same-named one of a higher level lasts.
export function applyBuff(f, u, name, b) {
  const level = b.level ?? 1, until = b.until ?? f.time + (b.dur ?? 0);
  u.buffs ??= new Map();
  const old = u.buffs.get(name);
  if (old && old.until > f.time && old.level > level) return false;
  u.buffs.set(name, { ...b, level, until });
  if (isCreep(u)) refreshCreep(f, u); else refreshTower(f, u);
  return true;
}
// Calls fn(entry) for every buff in force on u, one per name: the timed one or the aura, whichever has the higher level
// (the timed one on a tie).
function eachBuff(f, u, fn) {
  const now = f.time, A = u.auraBuffs, B = u.buffs;
  if (B) for (const [n, b] of B) {
    if (b.until <= now) continue;
    const a = A && A.get(n);
    if (a && (a.level ?? 1) > b.level) continue;
    fn(b);
  }
  if (A) for (const [n, a] of A) {
    const b = B && B.get(n);
    if (b && b.until > now && b.level >= (a.level ?? 1)) continue;
    fn(a);
  }
}
export function refreshCreep(f, c) {
  let armor = 0, down = 0, up = 0, regen = 0;
  const stack = f.rules.moveBonusesStack;
  eachBuff(f, c, (b) => {
    if (b.armor) armor += b.armor;
    if (b.armorPct) armor += b.armorPct * c.def.armor;
    if (b.regen) regen += b.regen;
    if (b.move < 0) down -= b.move;
    else if (b.move > 0) up = stack ? up + b.move : Math.max(up, b.move);
  });
  c.armorDelta = armor; c.moveDown = down; c.moveUp = up; c.regenMod = regen;
}
export function refreshTower(f, t) {
  const m = t.mod ??= { atkSpeed: 0, dmgPct: 0, dmg: 0, manaRegen: 0 };
  const s = t.bonus;
  m.atkSpeed = s ? s.atkSpeed || 0 : 0; m.dmgPct = s ? s.dmgPct || 0 : 0; m.dmg = s ? s.dmg || 0 : 0; m.manaRegen = s ? s.manaRegen || 0 : 0;
  eachBuff(f, t, (b) => {
    if (b.atkSpeed) m.atkSpeed += b.atkSpeed;
    if (b.dmgPct) m.dmgPct += b.dmgPct;
    if (b.dmg) m.dmg += b.dmg;
    if (b.manaRegen) m.manaRegen += b.manaRegen;
  });
}
function dropExpired(f, u) {
  if (!u.buffs || !u.buffs.size) return;
  for (const [n, b] of u.buffs) if (b.until <= f.time) u.buffs.delete(n);
}
const buffName = (a) => a.buff ?? a.ability ?? a.kind;
// A tower whose modifiers nothing reads: no weapon (attack() returns before attackRate and attackDamage) and no mana
// (manaTick reads manaRegen). The aura pass leaves it out (no aura reaches it, its expired buffs stay until addBuff
// replaces them, which ignores them meanwhile): Gem TD's rocks, most of a late field's towers, would otherwise cost a
// check against every tower aura and a refresh on every step. Results are the same either way.
const inert = (t) => t.def.noAttack && !t.def.mana;
// How much an aura does, for a tie between two of the same buff at the same level: its effects' sizes added up (every
// field an aura can carry, Tropical Tower Wars' armorPct and regen too: one buff is one ability, so a tie compares
// like with like).
const auraSize = (a) => Math.abs(a.armor || 0) + Math.abs(a.armorPct || 0) + Math.abs(a.atkSpeed || 0) + Math.abs(a.move || 0)
  + Math.abs(a.regen || 0) + Math.abs(a.dmgPct || 0) + Math.abs(a.dmg || 0) + Math.abs(a.manaRegen || 0);
function putAura(map, name, a) {
  const o = map.get(name);
  if (!o || (a.level ?? 1) > (o.level ?? 1)) map.set(name, a);
  // On a level tie the stronger one wins, whichever source comes first in the tower list (docs/SPEC-gemtd.md,
  // Adaptations: the map's two Paraiba Weakens share a buff at level 1, -4 and -6 armour; docs/SPEC-ttw.md 17b: the
  // same assumption, no tie in the adapted races' data). The unnamed default slow
  // aura (a def's `auraSlow`) likewise, as Field without the layer takes the strongest one.
  else if ((a.level ?? 1) === (o.level ?? 1) && auraSize(a) > auraSize(o)) map.set(name, a);
}

// ---------------------------------------------------------------------------------------------- auras
// The layer's aura pass (Field.auras with rules.ext): expires timed buffs, gathers every aura in range by buff name
// (the highest level wins), the slow aura and immolation, then refreshes every creep's and tower's derived values.
export function auras(f) {
  const C = f.creeps, T = f.towers;
  for (const c of C) {
    c.auraSlow = 0; c.burn = 0;
    if (c.auraBuffs) c.auraBuffs.clear(); else c.auraBuffs = new Map();
    if (c.burners) c.burners.length = 0; else c.burners = [];
    dropExpired(f, c);
  }
  for (const t of T) {
    if (inert(t)) continue;
    if (t.auraBuffs) t.auraBuffs.clear(); else t.auraBuffs = new Map();
    dropExpired(f, t);
  }
  for (const s of T) {
    if (s.building) continue;
    const d = s.def;
    if (d.auraSlow || d.immolation) {
      const R = Math.max(d.auraSlow ? d.auraSlow.range : 0, d.immolation ? d.immolation.range + 64 : 0) / TILE + 1e-6;
      for (const c of C) {
        if (c.dead || Math.abs(c.x - s.x) > R || Math.abs(c.y - s.y) > R) continue;
        const dist = Math.hypot(c.x - s.x, c.y - s.y) * TILE;
        if (d.auraSlow && dist <= d.auraSlow.range && !c.def.magicImmune) putAura(c.auraBuffs, 'auraSlow', { move: -d.auraSlow.pct / 100 });
        if (d.immolation && dist <= d.immolation.range + 64) c.burners.push(s, d.immolation.dps);
      }
    }
    const own = s.auras, list = own ? (d.auras ? d.auras.concat(own) : own) : d.auras;
    if (!list) continue;
    for (const a of list) {
      const name = buffName(a), area = a.area || 0, R = area / TILE + 1e-6;
      if (a.to === 'enemies') {
        for (const c of C) {
          if (c.dead || Math.abs(c.x - s.x) > R || Math.abs(c.y - s.y) > R) continue;
          if (isAirTarget(c.def) ? a.air === false : a.ground === false) continue;
          if (Math.hypot(c.x - s.x, c.y - s.y) * TILE <= area) putAura(c.auraBuffs, name, a);
        }
      } else if (a.to === 'self') { if (!inert(s)) putAura(s.auraBuffs, name, a); }
      else {
        for (const o of T) {
          if (inert(o) || (o !== s && !a.allies && o.owner !== s.owner)) continue;
          if (a.noSelf && o === s) continue;
          if ((a.classes && !hasClass(o.def, a.classes)) || (a.notClasses && hasClass(o.def, a.notClasses))) continue;
          if (o === s || Math.hypot(o.x - s.x, o.y - s.y) * TILE <= area) putAura(o.auraBuffs, name, a);
        }
      }
    }
  }
  for (const c of C) refreshCreep(f, c);
  for (const t of T) if (!inert(t)) refreshTower(f, t);
}

// ---------------------------------------------------------------------------------------------- movement
// Speed with the layer: 0 while stunned; else the creep's base speed (its def's, unless a mode set `baseSpeed`: Gem TD's
// Slow slate) x (1 + bonus - the slows added up by buff name, poisons the strongest per name), within the rules' limits.
export function speedOf(f, c) {
  if (c.stunUntil > f.time || c.scriptStunUntil > f.time || !(c.def.speed > 0)) return 0;
  let down = c.moveDown || 0;
  if (c.poisons.length) {
    if (c.poisons.length === 1) down += (c.poisons[0].slow || 0) / 100;
    else {
      const by = new Map();
      for (const p of c.poisons) { const n = p.buff ?? 'poison', v = (p.slow || 0) / 100; if (!(by.get(n) >= v)) by.set(n, v); }
      for (const v of by.values()) down += v;
    }
  }
  const s = (c.baseSpeed ?? c.def.speed) * (1 + (c.moveUp || 0) - down), R = f.rules;
  return Math.min(R.maxSpeed ?? Infinity, Math.max(R.minSpeed ?? 0, s));
}
// Taunt: the creep walks to its taunter instead of along its route, and stands beside it until the taunt ends.
export function taunt(f, c, by, dur) {
  if (c.dead || !(dur > 0)) return;
  c.taunt = { by, until: f.time + dur };
}
// Moves a taunted creep `step` tiles toward its taunter; false once the taunt is over (the creep walks its route).
export function taunted(f, c, step) {
  const T = c.taunt, by = T.by;
  if (T.until <= f.time || by.sold || by.destroyed || by.removed) { c.taunt = null; return false; }
  const dx = by.x - c.x, dy = by.y - c.y, d = Math.hypot(dx, dy);
  const stop = ((by.def.collision || 0) + (c.def.collision || 0)) / TILE;
  if (d > stop && step > 0) { const k = Math.min(step, d - stop) / d; c.x += dx * k; c.y += dy * k; c.dirx = dx / d; c.diry = dy / d; }
  return true;
}

// ---------------------------------------------------------------------------------------------- stuns
// A script stun (docs/SPEC-gemtd.md, Stuns; GEMTD_RULES.stun): refused within rules.stunImmunity seconds after the last
// script stun ended; one that lands during another moves its end to the later of the two. True if it took.
export function stun(f, c, dur) {
  if (c.dead || !(dur > 0)) return false;
  const now = f.time, end = c.scriptStunUntil;
  if (end !== undefined && end <= now && now - end <= (f.rules.stunImmunity ?? 0)) return false;
  if (end > now) { if (now + dur > end) c.scriptStunUntil = now + dur; }
  else c.scriptStunUntil = now + dur;
  f.emit({ type: 'stun', creep: c, until: c.scriptStunUntil });
  return true;
}

// ---------------------------------------------------------------------------------------------- on hit, buffs ticking
export function onHit(f, t, c, d) {
  if (d.slow) {
    let move = -d.slow.pct / 100;
    // The unnamed default slow (a def's `slow` without a buff name, level 1 unless it sets one): on a level tie the
    // stronger slow in force stays (its duration is refreshed), as Field without the layer keeps the strongest one.
    // A map's named slows (`slow.buff`) follow the buff rule: the new application overwrites.
    if (d.slow.buff === undefined) {
      const old = c.buffs && c.buffs.get('slow');
      if (old && old.until > f.time && old.level === (d.slow.level ?? 1) && old.move < move) move = old.move;
    }
    applyBuff(f, c, d.slow.buff ?? 'slow', { move, dur: d.slow.dur, level: d.slow.level, src: t });
  }
  if (d.frost) applyBuff(f, c, d.frost.buff ?? 'frost', { move: -f.rules.frostMove, atkSpeed: -f.rules.frostAttack, dur: d.frost.dur, level: d.frost.level, src: t });
  if (d.armorDebuff) { const a = d.armorDebuff; applyBuff(f, c, a.buff ?? 'armorDebuff', { armor: -a.armor, dur: a.dur, level: a.level, src: t }); }
  if (d.poison && !(d.poison.skip && hasClass(c.def, d.poison.skip))) {
    c.poisons = c.poisons.filter(p => p.src !== t);
    c.poisons.push({ src: t, dps: d.poison.dps, slow: d.poison.slow, buff: d.poison.buff, until: f.time + d.poison.dur });
  }
}
// The def's own regeneration per second while its type is 'always' (TTW: regen {hp, type}; Gem TD: regen, regenType).
// 'blight' and 'night' regeneration are not modelled (no blight on these fields; day and night come with TTW batch 3).
const ownRegen = (d) => {
  const r = d.regen;
  if (typeof r === 'number') return (d.regenType ?? 'always') === 'always' ? r : 0;
  return r && r.type === 'always' ? r.hp : 0;
};
// After Field's poisons: immolation credited to its tower, then regeneration (the def's, plus auras).
export function tickBuffs(f, c, dt) {
  const B = c.burners;
  if (B && B.length) for (let i = 0; i < B.length && !c.dead; i += 2) f.damage(B[i], c, B[i + 1] * dt, 'spell');
  if (c.dead) return;
  const hps = ownRegen(c.def) + (c.regenMod || 0);
  if (hps > 0 && c.hp < c.maxHp) c.hp = Math.min(c.maxHp, c.hp + hps * dt);
  else if (hps < 0) {
    // rules.regenFloor (Tropical Tower Wars): negative regeneration takes life down to the floor, never kills
    const fl = f.rules.regenFloor;
    if (fl === undefined) { c.hp += hps * dt; if (c.hp <= 0) c.dead = true; }
    else if (c.hp > fl) c.hp = Math.max(fl, c.hp + hps * dt);
  }
}

// ---------------------------------------------------------------------------------------------- burns
export const burnMult = (f, t) => {
  const k = f.rules.burnKillBonus;
  return k ? k.base + k.per * Math.floor(Math.min(t.kills || 0, k.capKills) / k.step) : 1;
};
// Every tower's periodic burns (see the header), on the game clock: tick k at k x period after the tower is up.
export function burnTick(f, dt) {
  for (const t of f.towers) {
    if (t.building) continue;
    const list = t.burns ?? t.def.burns;
    if (!list) continue;
    if (!t.burnNext || t.burnNext.length !== list.length) t.burnNext = list.map(b => f.time + b.period);
    for (let i = 0; i < list.length; i++) {
      while (f.time >= t.burnNext[i] - 1e-9) { t.burnNext[i] += list[i].period; burn(f, t, list[i]); }
    }
  }
}
export function burn(f, t, b) {
  const amount = b.damage * burnMult(f, t), R = b.radius / TILE, atk = f.rules.burnAttack ?? 'spells', uni = !!f.rules.burnUniversal;
  if (!(amount > 0)) return;
  for (const c of f.creeps) {
    if (c.dead || Math.abs(c.x - t.x) > R || Math.abs(c.y - t.y) > R) continue;
    if (isAirTarget(c.def) ? b.air === false : b.ground === false) continue;
    if (Math.hypot(c.x - t.x, c.y - t.y) <= R) f.damage(t, c, amount, 'spell', atk, uni);
  }
}

// ---------------------------------------------------------------------------------------------- mana and spells
// Mana regeneration (the def's plus mana auras) and the autocast spells, before the towers attack.
export function manaTick(f, dt) {
  for (const t of f.towers) {
    const d = t.def;   // mana and autocasts are the tower's, not a weapon's
    if (d.mana) {
      if (t.mana === undefined) t.mana = d.mana.start ?? 0;
      const regen = (d.mana.regen || 0) + (t.mod ? t.mod.manaRegen : 0);
      if (regen) t.mana = Math.min(d.mana.max, Math.max(0, t.mana + regen * dt));
    }
    if (t.building || !d.spells) continue;
    for (const s of d.spells) if (s.on === 'auto') {
      const target = s.target === 'self' ? t : s.target === 'ally' || s.target === 'allyOrSelf' ? allyTarget(f, t, s) : autoTarget(f, t, s);
      if (target) tryCast(f, t, s, target);
    }
  }
}
const airGroundOk = (o, c) => isAirTarget(c.def) ? o.air !== false : o.ground !== false;
function autoTarget(f, t, s) {
  const range = (s.range ?? (t.def.attacks !== undefined ? reach(f, t).range : t.def.range) ?? 0) + 48;
  let best = null;
  for (const c of f.creeps) {
    if (c.dead || !airGroundOk(s, c) || !f.visible(c) || Math.hypot(c.x - t.x, c.y - t.y) * TILE > range) continue;
    if (!best || c.dist > best.dist) best = c;
  }
  return best;
}
// An autocast on a friendly tower: the nearest other attacking tower in range (ties: the older) that lacks the spell's
// buff and has none of its `notClasses` (WC3 casts such a buff on units in combat).
function allyTarget(f, t, s) {
  const range = (s.range ?? 0) / TILE, name = s.effect.buff ?? s.id;
  let best = null, bd = Infinity;
  for (const o of f.towers) {
    if ((o === t && s.target !== 'allyOrSelf') || o.building || !o.target || o.def.noAttack || o.removed) continue;
    if (s.notClasses && hasClass(o.def, s.notClasses)) continue;
    const b = o.buffs && o.buffs.get(name);
    if (b && b.until > f.time) continue;
    const d = Math.hypot(o.x - t.x, o.y - t.y);
    if (d <= range && d < bd) { bd = d; best = o; }
  }
  return best;
}
// The spells of weapon d (the tower's def unless it has two) that fire on `on` ('attack' or 'hit') at creep c.
export function trigger(f, t, on, c, d = t.def) {
  const list = d.spells;
  if (list) for (const s of list) if (s.on === on) tryCast(f, t, s, c);
}
// Casts spell s if it is off cooldown, t has the mana and the seeded chance roll (rolled last) comes up.
export function tryCast(f, t, s, target) {
  const cds = t.spellCd ??= {};
  if (cds[s.id] > f.time) return false;
  const need = s.manaNeeded ?? s.mana ?? 0;
  if (need > 0 && !((t.mana ?? 0) >= need)) return false;
  if (s.chance !== undefined && !(f.rng() < s.chance)) return false;
  if (s.mana) t.mana -= s.mana;
  if (s.cooldown) cds[s.id] = f.time + s.cooldown;
  f.emit({ type: 'cast', tower: t, spell: s.id, target });
  castSpell(f, t, s, target);
  return true;
}
export function castSpell(f, t, s, target) {
  const e = s.effect || { kind: 'custom' };
  if (e.kind === 'damage') {
    let hits = [target];
    if (e.area) {
      const R = e.area / TILE;
      hits = f.creeps.filter(c => !c.dead && airGroundOk(e, c) && Math.hypot(c.x - target.x, c.y - target.y) <= R);
    }
    for (const c of hits) {
      if (c.dead) continue;
      if (e.amount) f.damage(t, c, e.amount, 'spell', e.attackType);
      if (c.dead) continue;
      if (e.stun) stun(f, c, e.stun);
      if (e.slow) applyBuff(f, c, e.slow.buff ?? s.id, { move: -e.slow.move, dur: e.slow.dur, level: e.slow.level, src: t });
      if (e.armor) applyBuff(f, c, e.armor.buff ?? s.id, { armor: -e.armor.armor, dur: e.armor.dur, level: e.armor.level, src: t });
      if (e.poison && !c.def.magicImmune) {
        const P = e.poison;
        c.poisons = c.poisons.filter(p => !(p.src === t && p.buff === P.buff));
        c.poisons.push({ src: t, dps: P.dps, slow: P.slow, buff: P.buff, until: f.time + P.dur });
      }
    }
  } else if (e.kind === 'chain') {
    const hit = new Set(), R = (e.range ?? 0) / TILE;
    let c = target, amount = e.amount;
    for (let k = 0; c && k < e.targets; k++) {
      hit.add(c);
      f.emit({ type: 'chain', tower: t, creep: c, k });
      f.damage(t, c, amount, 'spell', e.attackType);
      amount *= 1 - (e.loss || 0);
      let next = null, bd = Infinity;
      for (const o of f.creeps) {
        if (o.dead || hit.has(o)) continue;
        const d = Math.hypot(o.x - c.x, o.y - c.y);
        if (d <= R && d < bd) { bd = d; next = o; }
      }
      c = next;
    }
  } else if (e.kind === 'buff') {
    const u = target && target.poisons === undefined ? target : t;
    applyBuff(f, u, e.buff ?? s.id, { level: e.level, dur: e.dur, atkSpeed: e.atkSpeed, dmgPct: e.dmgPct, dmg: e.dmg, manaRegen: e.manaRegen, src: t });
  } else f.castCustom(t, s, target);
}
