// Gem TD's specials, slates and round extras (docs/PLAN-maps.md, Phase 4; docs/SPEC-gemtd.md): the script mechanics
// the src/field_mods.js layer has no general shape for, as functions src/gemtd/field.js (GemField) calls.
//   - Kill awards and kill-scaled levels (refreshKills): the Award tier of a tower's kills as a self aura, Viper's
//     Enhance and Ancient Blood Stone's Critical Strike at level min(kills / 10 + 1, the ability's levels);
//   - the bespoke attacks (onAttackStart, onAttackDamage, onDeath, tick): Hold, Seize, Wound, Toxin, Elder, Initiate,
//     Frost Nova, Blood Lightning, Despair, Wildfire (Fire Star's marks), Lucky China Jade, the Slow slate's cut and
//     Incinerate, each from its def's `bespoke` entry (GEMTD_MECHANICS through the adapter);
//   - slates: what stacks with what, the push of a new slate that stacks;
//   - recipes collected over rounds (Combine Special): which recipe a kept piece belongs to;
//   - Extra Chance: the targets, their cost, the round's 5 pre-rolled gems.
// Every number comes from src/data/gemtd.js (GEMTD_RULES, the abilities) and the adapter src/data/gemtd_defs.js.
import { GEMTD_RULES, GEMTD_ABILITIES, GEMTD_KINDS, GEMTD_GEM_TABLE, GEMTD_QUALITIES } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { nsKey } from '../defs.js?v=699a447cb7ee';
import { TILE, isAirTarget } from '../field.js?v=699a447cb7ee';

const R = GEMTD_RULES;
const def = (id) => GEMTD_TOWER_DEFS[nsKey('gemtd', id)] || null;
const rint = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));   // WC3 GetRandomInt(lo, hi)
// A roll test of GEMTD_MECHANICS ('==1', '<=35', '>1', '<=chance') on die value v.
function test(rule, v, vars = {}) {
  const m = /^(==|<=|>=|<|>)(\w+)$/.exec(rule);
  if (!m) throw new Error('specials: unknown roll test ' + rule);
  const k = m[2] in vars ? vars[m[2]] : Number(m[2]);
  return m[1] === '==' ? v === k : m[1] === '<=' ? v <= k : m[1] === '>=' ? v >= k : m[1] === '<' ? v < k : v > k;
}
const roll = (rng, r) => rint(rng, r.die[0], r.die[1]);

// ---------------------------------------------------------------------------------------------------- recipes
// Each part type's recipe (one per type, the script's table): a gem -> its special, a base slate -> its combination.
export const COLLECT_RECIPE = new Map();
for (const d of Object.values(GEMTD_TOWER_DEFS)) {
  if (!d.recipe || d.recipe.normal) continue;   // base slates have no collected recipe (one-hit only)
  for (const p of d.recipe.parts) {
    if (COLLECT_RECIPE.has(p)) throw new Error('specials: ' + p + ' is a part of two recipes');
    COLLECT_RECIPE.set(p, { result: d.id, parts: d.recipe.parts });
  }
}
export const isSlate = (d) => d && d.class === 'slate';
// The base slates (made from gems) and the combination each belongs to.
const BASE_SLATES = Object.values(GEMTD_TOWER_DEFS).filter(d => isSlate(d) && d.recipe && d.recipe.normal).map(d => d.id);
const COMBINATION_OF = new Map(BASE_SLATES.map(id => [id, COLLECT_RECIPE.get(id).result]));
// The other base slate of a base slate's combination (the script's partner).
export const partnerOf = (id) => COLLECT_RECIPE.get(id).parts.find(p => p !== id);

// ---------------------------------------------------------------------------------------------------- slates
// The slates slate id `id` stacks with (GEMTD_RULES.slates.stacksWith).
const STACKS = new Map();
for (const id of BASE_SLATES) STACKS.set(id, new Set([id, COMBINATION_OF.get(id)]));
for (const id of new Set(COMBINATION_OF.values())) STACKS.set(id, new Set([id, ...def(id).recipe.parts]));
// Whether slate t standing at (x, y) (tile units) would stack with another slate of the field.
export function stacksAt(f, t, x, y) {
  const S = STACKS.get(t.def.id), r = R.slates.stackRadius / TILE;
  if (!S) return false;
  for (const o of f.towers) if (o !== t && !o.removed && S.has(o.def.id) && Math.hypot(o.x - x, o.y - y) <= r) return true;
  return false;
}
// A new slate that stacks is moved `push` at a random angle, again until it does not (GEMTD_RULES.slates.onCreate),
// kept on the field's grid. True if it moved.
export function pushSlate(f, t) {
  let moved = false;
  for (let n = 0; n < 256 && stacksAt(f, t, t.x, t.y); n++) {
    const a = f.rng() * 2 * Math.PI, d = R.slates.onCreate.push / TILE;
    t.x = Math.min(f.cols - 0.5, Math.max(0.5, t.x + d * Math.cos(a)));
    t.y = Math.min(f.rows - 0.5, Math.max(0.5, t.y + d * Math.sin(a)));
    moved = true;
  }
  if (moved) { t.c = Math.floor(t.x); t.r = Math.floor(t.y); }
  return moved;
}

// ---------------------------------------------------------------------------------------------------- kills
const AW = R.killAwards.tiers;
// The Award tier of `kills` (the last one reached), or null.
export function awardTier(kills) {
  let out = null;
  for (const t of AW) if (kills >= t.kills) out = t;
  return out;
}
// The level of a kill-levelled ability (docs/SPEC-gemtd.md, Kill bonuses): min(kills / 10 + 1, its levels).
export const killLevel = (kills, levels) => Math.max(1, Math.min(levels, Math.floor((kills || 0) / 10) + 1));
const levelled = (d, aid) => !!(d.killLevels && d.killLevels.some(k => k.ability === aid));
const levelsOf = (aid) => (GEMTD_ABILITIES[aid] ? GEMTD_ABILITIES[aid].levels : 1);
// A tower's kill bonuses from its kills: the Award (a self damage aura, replacing the previous tier), its kill-levelled
// auras (a higher level of the same buff wins over the def's level 1) and Critical Strike.
export function refreshKills(f, t) {
  const d = t.def, k = t.kills || 0, own = [];
  const tier = awardTier(k);
  if (tier) own.push({ to: 'self', area: 0, buff: tier.award, ability: tier.award, level: 1, dmgPct: tier.damage });
  for (const a of d.auras || []) {
    if (!a.perLevel || !levelled(d, a.ability)) continue;
    const L = killLevel(k, levelsOf(a.ability)), i = L - 1;
    if (L <= 1) continue;
    const b = { ...a, level: L, perLevel: undefined };
    for (const [key, arr] of Object.entries(a.perLevel)) if (Array.isArray(arr) && arr[i] != null) b[key] = arr[i];
    own.push(b);
  }
  t.auras = own.length ? own : undefined;
  if (d.crit && d.crit.perLevel && levelled(d, d.crit.ability)) {
    const i = killLevel(k, levelsOf(d.crit.ability)) - 1, P = d.crit.perLevel;
    t.crit = { ...d.crit, chance: P.chance[i] ?? d.crit.chance, mult: P.mult[i] ?? d.crit.mult };
  } else t.crit = undefined;
}

// ---------------------------------------------------------------------------------------------------- spells
// A spell effect (src/data/gemtd_defs.js spellEffect) at ability level L: the level's own fields where the map sets them.
function at(e, L) {
  if (!e.perLevel || L <= 1) return e;
  const p = e.perLevel[Math.min(L, e.perLevel.length) - 1] || {}, o = { ...e };
  const set = (k, field) => { if (p[field] != null) o[k] = p[field]; };
  switch (e.base) {
    case 'AEfk': set('amount', 'Efk1'); set('area', 'aare'); break;
    case 'AHtc': set('amount', 'Htc1'); set('area', 'aare'); break;
    case 'ANfl': set('amount', 'Ocl1'); set('area', 'aare'); set('targets', 'Ocl2'); set('distance', 'Ucs4'); break;
    case 'AUfn': set('amount', 'Ufn1'); set('targetAmount', 'Ufn2'); break;
    case 'AEsh':
      set('amount', 'Esh5');
      if (p.Esh1 != null) o.dot = { ...e.dot, damage: p.Esh1 };
      if (p.adur != null || p.Esh2 != null) o.slow = { ...e.slow, dur: p.adur ?? e.slow.dur, move: p.Esh2 ?? e.slow.move };
      break;
    case 'ACfa': if (p.Ufa2 != null || p.adur != null) o.armor = { ...e.armor, armor: p.Ufa2 != null ? -p.Ufa2 : e.armor.armor, dur: p.adur ?? e.armor.dur }; break;
    default: break;
  }
  return o;
}
const reaches = (e, c) => !c.dead && (isAirTarget(c.def) ? e.air !== false : e.ground !== false);
// The creeps in a cone from tower t toward creep c (Forked Lightning, and Carrion Swarm on the same geometry): within
// `distance` of t, ahead of it, at most `area` off the line; c first, then the nearest to t; at most `max` (0: all).
function cone(f, t, c, e, max) {
  const dx = c.x - t.x, dy = c.y - t.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  const D = e.distance / TILE, W = e.area / TILE, out = reaches(e, c) ? [c] : [];
  const rest = [];
  for (const o of f.creeps) {
    if (o === c || !reaches(e, o)) continue;
    const px = o.x - t.x, py = o.y - t.y, along = px * ux + py * uy;
    if (along < 0 || along > D || Math.abs(px * uy - py * ux) > W) continue;
    rest.push({ o, d: Math.hypot(px, py) });
  }
  rest.sort((a, b) => a.d - b.d || a.o.id - b.o.id);
  for (const r of rest) { if (max && out.length >= max) break; out.push(r.o); }
  return out;
}
const around = (f, x, y, e, area) => f.creeps.filter(o => reaches(e, o) && Math.hypot(o.x - x, o.y - y) * TILE <= area);
// Casts spell effect e (at level L) from tower t at creep c. `geometry`: the cone of a spell that has none in the
// map (Carrion Swarm: the same slate's Forked Lightning).
// The cast's damage may roll the tower's on-hit specials again (field.js damage): a spell they cast waits until this one
// has done all its damage (f.casting holds the field's pending spells back), and each takes its mana when rolled, so a
// chain stops when the tower's mana runs out.
export function cast(f, t, e0, c, L = 1, geometry = null) {
  f.casting = (f.casting || 0) + 1;
  try { castNow(f, t, e0, c, L, geometry); } finally { f.casting--; }
  if (!f.casting && f.pending && f.pending.length) { const q = f.pending; f.pending = []; for (const fn of q) fn(); }
}
function castNow(f, t, e0, c, L, geometry) {
  const e = at(e0, L);
  f.emit({ type: 'cast', tower: t, spell: e.ability, target: c });
  // the tower's own spell damage: the map's damage trigger labels it "attack" (field.js damage), so it fires the
  // tower's script on-hit specials again, each with its own mana and chance
  const hurt = (o, amount) => { if (!o.dead && amount > 0) f.damage(t, o, amount, 'spell', undefined, false, 'attack'); };
  switch (e.base) {
    case 'AEfk': for (const o of around(f, t.x, t.y, e, e.area)) hurt(o, e.amount); break;
    case 'AHtc':
      for (const o of around(f, t.x, t.y, e, e.area)) {
        hurt(o, e.amount);
        if (!o.dead) f.applyBuff(o, e.slow.buff, { move: -e.slow.move, dur: e.slow.dur, level: L, src: t });
      }
      break;
    case 'ACfa': if (!c.dead) f.applyBuff(c, e.armor.buff, { armor: -e.armor.armor, dur: e.armor.dur, level: L, src: t }); break;
    case 'ANfl': for (const o of cone(f, t, c, e, e.targets)) hurt(o, e.amount); break;
    case 'AUcs': for (const o of cone(f, t, c, { ...e, distance: geometry.distance, area: geometry.area }, 0)) hurt(o, e.amount); break;
    case 'AUfn':   // WC3's Frost Nova: Ufn1 is the area damage (every unit in it), Ufn2 the target's own on top
      for (const o of around(f, c.x, c.y, e, e.area)) {
        hurt(o, o === c ? e.amount + e.targetAmount : e.amount);
        if (!o.dead) f.applyBuff(o, e.frost.buff, { move: -f.rules.frostMove, atkSpeed: -f.rules.frostAttack, dur: e.frost.dur, src: t });
      }
      break;
    case 'AEsh':
      hurt(c, e.amount);
      if (!c.dead) {
        f.applyBuff(c, e.slow.buff, { move: -e.slow.move, dur: e.slow.dur, level: L, src: t });
        // a recast by the same tower refreshes the damage and the time left, and keeps the running 2 s tick (a recast
        // faster than the tick would otherwise starve it: the Poison Slate casts every 1.25 s)
        const old = f.dots.find(d => d.src === t && d.target === c && !d.done);
        if (old) { old.damage = e.dot.damage; old.until = f.time + e.slow.dur; }
        else f.dots.push({ src: t, target: c, damage: e.dot.damage, every: e.dot.every, next: f.time + e.dot.every, until: f.time + e.slow.dur });
      }
      break;
    default: throw new Error('specials: no cast for ' + e.base);
  }
}

// ---------------------------------------------------------------------------------------------------- the bespoke attacks
// The handlers of each def, built once from its `bespoke` entries: { start(f, t, c) -> interrupt?, hit(f, t, c, amount)
// -> amount, death(f, c) }.
const HANDLERS = new Map();
const kills = (t) => t.kills || 0;
const countOwned = (f, ids) => f.towers.reduce((n, o) => n + (!o.removed && ids.includes(o.def.id) ? 1 : 0), 0);
const mana = (t) => (t.mana ?? (t.def.mana ? t.def.mana.start : 0));
const spellCost = (e) => { const p = GEMTD_ABILITIES[e.ability].perLevel[0]; return p.amcs || 0; };
// The tower types with a script mechanic that `pred` accepts.
const withMechanic = (pred) => Object.values(GEMTD_TOWER_DEFS).filter(d => (d.bespoke || []).some(pred)).map(d => d.id);
// Taunt (Hold, Seize): the owner's towers within the range of the target, except the taunting slates themselves (the
// script's filter), are ordered to attack it.
const TAUNT_EXCEPT = new Set(withMechanic(b => b.taunt));
function taunt(f, by, c, range) {
  const r = range / TILE;
  for (const o of f.towers) {
    if (o === by || o.removed || o.held || o.building || TAUNT_EXCEPT.has(o.def.id)) continue;
    if (Math.hypot(o.x - c.x, o.y - c.y) <= r && f.canHit(o, c)) o.target = c;
  }
}
// The script's own damage ("code": not an attack, so no attack handler fires): physical, armour applies.
const codeDamage = (f, t, c, b) => f.damage(t, c, b.damage.base + b.damage.perKill * kills(t), 'code', b.damage.attackType);

function build(d) {
  const h = {};
  for (const b of d.bespoke || []) {
    switch (b.mechanic) {
      case 'Hold Slate attack':   // Hold: stun, taunt, the damage, disarm (when the target is not stunned), all of it
        // only if the stun took (j 8383-8402: `if UP(mA, 1.50)` wraps it; the stun immunity refuses one)
        h.start = (f, t, c) => {
          if (f.stunned(c)) return true;
          if (!f.stun(c, b.stun[0])) return true;
          taunt(f, t, c, b.taunt.range);
          codeDamage(f, t, c, b);
          f.disarm(t, b.disarm[0]);
          return true;
        };
        break;
      case 'Ancient Slate attack':   // Seize
        h.start = (f, t, c) => {
          if (f.stunned(c)) return true;
          const [lo, hi] = b.rolls[0].real, dur = lo + f.rng() * (hi - lo);
          if (!f.stun(c, dur)) return true;   // a refused stun ends it (j 14672-14677, before the disarm and the rest)
          f.disarm(t, b.disarm[0]);
          const n = countOwned(f, [d.id]), A = isAirTarget(c.def) ? b.armorLoss.air : b.armorLoss.ground;
          f.applyBuff(c, d.id, { armor: -(A.perSlate * n + A.plus), dur, src: t });
          taunt(f, t, c, b.taunt.range);
          codeDamage(f, t, c, b);
          return true;
        };
        break;
      case 'Damage Slate attack':   // Wound
        h.start = (f, t, c) => { codeDamage(f, t, c, b); f.disarm(t, b.disarm[0]); return true; };
        break;
      case 'Poison Slate attack': {   // Toxin: Shadow Strike at the kill-scaled level while the mana lasts
        const e = b.spells[0].effects[0];
        h.start = (f, t, c) => {
          if (!(mana(t) >= b.manaNeeded)) return true;
          t.mana = mana(t) - spellCost(e);
          cast(f, t, e, c, killLevel(kills(t), e.levels));
          return true;
        };
        break;
      }
      case 'Gem_Slate_Elder': {   // Elder: 35% for one of four spells, at the kill-scaled level (the attack goes on)
        const [chance, pick] = b.rolls;
        h.start = (f, t, c) => {
          if (!(mana(t) >= b.manaNeeded) || !chance.tests.some(x => test(x, roll(f.rng, chance)))) return false;
          const v = roll(f.rng, pick), i = pick.tests.findIndex(x => test(x, v));
          const e = b.spells[i].effects[0];
          t.mana = mana(t) - spellCost(e);
          cast(f, t, e, c, killLevel(kills(t), e.levels));
          return false;
        };
        break;
      }
      case 'Gem_Spell_Slate': {   // Initiate: on an attack hit, 25% for one of three
        const [chance, pick] = b.rolls;
        const geometry = b.spells.map(s => s.effects[0]).find(e => e.base === 'ANfl');
        h.hit = (f, t, c, amount) => {
          if (!chance.tests.some(x => test(x, roll(f.rng, chance)))) return amount;
          const v = roll(f.rng, pick), i = pick.tests.findIndex(x => test(x, v));
          const e = b.spells[i].effects[0], cost = spellCost(e);
          if (mana(t) >= cost) { t.mana = mana(t) - cost; f.later(() => cast(f, t, e, c, 1, geometry)); }
          return amount;
        };
        break;
      }
      case 'Gem_Special_Tourmaline': case 'Gem_Special_Tourmaline_Facet': {   // Frost Nova: 1 in 5 hits with the mana
        const e = b.spells[0].effects[0], r = b.rolls[0];
        h.hit = (f, t, c, amount) => {
          if (!(mana(t) >= b.manaNeeded) || r.tests.some(x => test(x, roll(f.rng, r)))) return amount;
          t.mana = mana(t) - b.manaSpent;
          f.later(() => cast(f, t, e, c));
          return amount;
        };
        break;
      }
      case 'Gem_Special_Blood_Stone': {   // Blood Lightning: chance by the Blood Stones owned, kill-scaled level
        const own = (d.killLevels || []).map(k => k.ability);
        const e = b.spells[0].effects.find(x => own.includes(x.ability)) || b.spells[0].effects[0];
        const F = b.chanceFormula, r = b.rolls[0], types = withMechanic(x => x.mechanic === b.mechanic);
        h.hit = (f, t, c, amount) => {
          if (!(mana(t) >= b.manaNeeded)) return amount;
          const chance = F.base + F.perExtra * (countOwned(f, types) - 1);
          if (!r.tests.some(x => test(x, roll(f.rng, r), { chance }))) return amount;
          t.mana = mana(t) - spellCost(e);
          f.later(() => cast(f, t, e, c, killLevel(kills(t), e.levels)));
          return amount;
        };
        break;
      }
      case 'Gem_Special_Dark_Emerald___Damage': {   // Despair: 1 in 8 hits stun 1.5 s and mark the target x1.2
        const r = b.rolls[0];
        h.hit = (f, t, c, amount) => {
          if (f.stunned(c) || !r.tests.some(x => test(x, roll(f.rng, r))) || !f.stun(c, b.stun[0])) return amount;
          c.despairUntil = f.time + b.stun[0]; c.despairMult = b.damageMultiplier;
          return amount * b.damageMultiplier;
        };
        break;
      }
      case 'Gem_Special_Fire_Star___On_Damage': {   // Wildfire: the attack deals nothing, it marks the creep
        const mark = d.bespoke.find(x => x.mechanic === 'burn on target');
        h.hit = (f, t, c) => {
          const m = f.marks.find(x => x.src === t && x.target === c);
          if (m) m.until = f.time + mark.dur;
          else f.marks.push({ src: t, target: c, burn: mark, next: f.time + mark.period, until: f.time + mark.dur });
          return b.attackDamage;
        };
        break;
      }
      case 'Gem_Special_Jade': {   // Lucky China Jade: 1% gold (level / 2), else 1% a 2 s stun
        const r = b.rolls[0];
        h.hit = (f, t, c, amount) => {
          const v = roll(f.rng, r);
          if (test(r.tests[0], v)) {
            const gold = Math.floor(f.player.level / b.gold.levelDivisor);
            f.player.gold += gold;
            f.emit({ type: 'gold', tower: t, gold });
          } else if (test(r.tests[1], v) && !f.stunned(c) && f.stun(c, b.stun[0])) f.emit({ type: 'stunHit', tower: t, creep: c });
          return amount;
        };
        break;
      }
      case 'Slow Slate attack':   // the creep's own speed becomes 85% of its default, for good (never compounding),
        // when the attack starts (l9 runs on EVENT_PLAYER_UNIT_ATTACKED, j 2428, 12367: an evaded attack still cuts it)
        h.start = (f, t, c) => { c.baseSpeed = c.def.speed * b.setMoveSpeed.ofDefault; return false; };
        break;
      case 'incinerate': {   // a creep its attacks hit that dies within the time explodes
        const e = b.effect;
        h.hit = (f, t, c, amount) => { c.incinerate = { src: t, until: f.time + e.dur, e }; return amount; };
        break;
      }
      case 'burn on target': break;   // Fire Star's marks (above)
      default: throw new Error('specials: ' + d.id + ' has a mechanic with no handler: ' + b.mechanic);
    }
  }
  return h;
}
export function handlers(d) {
  let h = HANDLERS.get(d);
  if (!h) {
    h = build(d);
    // the hit handlers of the script check only its damage label ("attack"), not that an attack dealt it; Incinerate
    // is the engine ability's own on-attack effect
    h.labelled = !!h.hit && (d.bespoke || []).every(b => b.mechanic !== 'incinerate');
    HANDLERS.set(d, h);
  }
  return h;
}
// A creep that dies under Incinerate explodes: full damage within the full area, half within the half area (spell
// damage from the Incinerate's tower).
export function onDeath(f, c) {
  const I = c.incinerate;
  if (!I || I.until < f.time || I.src.removed) return;
  const e = I.e;
  f.emit({ type: 'explode', creep: c, tower: I.src });
  for (const o of f.creeps) {
    if (o === c || o.dead) continue;
    const r = Math.hypot(o.x - c.x, o.y - c.y) * TILE;
    if (r <= e.fullArea) f.damage(I.src, o, e.fullDamage, 'spell');
    else if (r <= e.halfArea) f.damage(I.src, o, e.halfDamage, 'spell');
  }
}
// The timed effects GemField keeps: Fire Star's marks (a burn centred on the marked creep, with the Fire Star's kill
// bonus) and Shadow Strike's damage over time.
export function tick(f, burnMult) {
  if (f.marks.length) {
    for (const m of f.marks) {
      const b = m.burn;
      while (!m.done && f.time >= m.next - 1e-9) {
        if (m.target.dead || m.src.removed || m.next > m.until + 1e-9) { m.done = true; break; }
        m.next += b.period;
        const amount = b.damage * burnMult(f, m.src), R2 = b.radius / TILE;
        for (const o of f.creeps) if (!o.dead && Math.hypot(o.x - m.target.x, o.y - m.target.y) <= R2)
          f.damage(m.src, o, amount, 'spell', f.rules.burnAttack, !!f.rules.burnUniversal);
      }
    }
    f.marks = f.marks.filter(m => !m.done);
  }
  if (f.dots.length) {
    for (const d of f.dots) {
      while (!d.done && f.time >= d.next - 1e-9) {
        if (d.target.dead || d.next > d.until + 1e-9) { d.done = true; break; }
        d.next += d.every;
        f.damage(d.src, d.target, d.damage, 'spell', undefined, false, 'attack');
      }
    }
    f.dots = f.dots.filter(d => !d.done);
  }
  poisonTicks(f);
}
// A poison (Aspo) hurts once a second in WC3, each tick from the poisoning tower and labelled "attack" by the map's
// damage trigger, so it fires that tower's script on-hit special (Lucky China Jade's gold and stun roll) at every tick.
// The poison's damage itself stays the field's continuous damage per second (src/field.js); a re-poison by the same
// tower keeps the running tick.
export const POISON_TICK = 1;
const POISON_HIT = new Map();   // def -> its labelled hit handler, or null
function poisonHit(d) {
  if (!POISON_HIT.has(d)) { const h = handlers(d); POISON_HIT.set(d, d.poison && h.labelled ? h.hit : null); }
  return POISON_HIT.get(d);
}
function poisonTicks(f) {
  for (const c of f.creeps) {
    if (c.dead || !c.poisons || (!c.poisons.length && !c.poisonTicks)) continue;
    let ticks = c.poisonTicks;
    for (const p of c.poisons) {
      const h = p.src && !p.src.removed ? poisonHit(p.src.def) : null;
      if (!h) continue;
      if (!ticks) ticks = c.poisonTicks = new Map();
      let next = ticks.get(p.src) ?? f.time + POISON_TICK;
      while (!c.dead && f.time >= next - 1e-9 && next <= p.until + 1e-9) {
        next += POISON_TICK;
        h(f, p.src, c, p.dps);
        if (f.pending.length) { const q = f.pending; f.pending = []; for (const fn of q) fn(); }
      }
      ticks.set(p.src, next);
    }
    if (ticks) for (const src of ticks.keys()) if (!c.poisons.some(p => p.src === src && p.until > f.time)) ticks.delete(src);
    if (ticks && !ticks.size) c.poisonTicks = undefined;
  }
}

// ---------------------------------------------------------------------------------------------------- Extra Chance
const EC = R.extraChance;
const KQ = EC.kindQualities.qualities.map(q => GEMTD_QUALITIES.indexOf(q));
const PERFECT = KQ[KQ.length - 1];
// The targets the Mine offers: each kind's Perfect gem, and the base slates.
export const EXTRA_TARGETS = Object.freeze({
  kinds: Object.freeze(GEMTD_KINDS.map(k => GEMTD_GEM_TABLE[k][PERFECT])),
  slates: Object.freeze(BASE_SLATES.slice()),
});
const KIND_OF = new Map(GEMTD_KINDS.map(k => [GEMTD_GEM_TABLE[k][PERFECT], k]));
export const isKindTarget = (id) => KIND_OF.has(id);
export const isExtraTarget = (id) => KIND_OF.has(id) || BASE_SLATES.includes(id);
export const extraCost = (id) => (isKindTarget(id) ? EC.cost.kind : EC.cost.slate);
// The quality index of a kind roll's value x (Chipped .. Perfect by the weights).
function kindQuality(x) {
  const W = EC.kindQualities.weights;
  for (let i = 0; i < W.length - 1; i++) { if (x < W[i]) return KQ[i]; x -= W[i]; }
  return KQ[KQ.length - 1];
}
// The round's 5 forced draws for target `id` at bonus b (0 = the normal draw), from generator rng (the script's
// GetRandomReal / GetRandomInt order).
export function rollExtra(rng, id, b) {
  const n = EC.rolls, out = new Array(n).fill(null);
  if (isKindTarget(id)) {
    const C = EC.chance.kind, bias = Math.pow(C.bias.base, b - C.bias.offset);
    const w = (b >= C.steps ? C.total : C.initial + C.perStep * b) / C.total;
    const row = GEMTD_GEM_TABLE[KIND_OF.get(id)];
    for (let i = 0; i < n; i++) {
      let x = rng(), q = -1;
      if (x <= bias) q = x < EC.kindQualities.weights[0] ? KQ[0] : PERFECT;
      else if (x <= w) q = kindQuality(x / w);
      out[i] = q >= 0 ? row[q] : null;
    }
    return out;
  }
  const C = EC.chance.slate, bias = Math.pow(C.bias.base, b - C.bias.offset);
  const r = []; let biased = false;
  for (let i = 0; i < n; i++) { r.push(rng()); biased = biased || r[i] <= bias; }
  const w = (biased || b >= C.steps ? C.total : C.initial + C.perStep * b) / C.total;
  const P = EC.slateParts;
  let due = null;   // the slate whose Flawed gem comes next
  for (let i = 0; i < n; i++) {
    let y = r[i];
    if (!(y <= w)) continue;
    y /= w;
    if (!due) {
      if (biased && i < n - 1) y = Math.floor(i / 2);
      const own = def(id).recipe.flawed.length === 2 ? P.two : P.three;
      due = y < own ? id : partnerOf(id);
      out[i] = def(due).recipe.normal;
    } else {
      const F = def(due).recipe.flawed, v = y * F.length;
      out[i] = v <= 1 ? F[0] : v <= 2 ? F[1] : F[Math.min(2, F.length - 1)];
      due = null;
    }
  }
  for (let i = n - 1; i >= 2; i--) {   // the script's shuffle: i = 4, 3, 2 swaps with a random 0..i
    const j = rint(rng, 0, i), x = out[i]; out[i] = out[j]; out[j] = x;
  }
  return out;
}
// Whether the round's placed gems (their raw ids) met base slate `id`: its Normal gem and one of its Flawed gems.
export function slateMet(id, ids) {
  const r = def(id).recipe;
  return ids.has(r.normal) && r.flawed.some(g => ids.has(g));
}
