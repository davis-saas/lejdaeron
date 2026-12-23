// The Gem TD adapter (docs/PLAN-maps.md, Phase 2): the generated Gem TD data (src/data/gemtd.js) as engine defs.
// Towers become Field defs (src/field.js with the src/field_mods.js layer: GEMTD_FIELD_RULES switches it on), the levels'
// creeps and the bosses creep defs, the Mazing Rock a blocking tower with no attack. Every def is keyed 'gem:<id>'
// (src/defs.js) and keeps the map's raw `id`; its `art` is that key too (the client's sprites, never an id another map
// uses) and `tint` the map's vertex colour [r, g, b] (src/client/gemtd_art.js draws with it). No number is typed in
// here: each comes from the generated data, or, where the map and the stock data both lack a value, from the map's own
// tooltip, and then it is listed in the def's `assumed` (each entry flagged `assumed: true`, with where it came from)
// and in GEMTD_ASSUMED. docs/SPEC-gemtd.md, Adaptations, gives the reasons.
//
// Exports
//   GEMTD_TOWER_DEFS   { 'gem:<id>': tower def } for the 92 towers (48 gems, 32 specials, 12 slates).
//   GEMTD_CREEP_DEFS   { 'gem:<id>': creep def } for the 50 levels' creeps (each with its `level` and `count`).
//   GEMTD_BOSS_DEFS    { 'gem:<id>': creep def } for the level-50 bosses (`boss: true`).
//   GEMTD_ROCK_DEF     the Mazing Rock: blocks, no attack.
//   GEMTD_RANDOM_GEM_DEF   the Random Gem the Miner places: blocks, no attack, builds in `buildTime` s, then becomes a gem.
//   GEMTD_ASSUMED      every assumed value: [{ unit or ability, what, value, from, assumed: true }].
//   GEMTD_EFFECT_FEATURES   each effect kind of GEMTD_TOWERS -> the def field that carries it.
//   adaptTower(raw), adaptCreep(raw)   the adapters themselves (tests use them). Called after load, adaptTower lists its
//                      assumed values in the def only: GEMTD_ASSUMED is the frozen list of the tables built here.
//
// A tower def: Field's weapon fields (dmgBase, dice, sides, cooldown, range, attackType, weapon, missile, missileSpeed,
// targetsAir, targetsGround, splash, bounce), the layer's (noAttack, nonBlocking, crit, multishot, frost, poison,
// armorDebuff, auras, burns, mana), and `bespoke` (the script mechanics and their spells, played by src/gemtd/specials.js),
// `killLevels`, `markers` (abilities the script only reads), `triggered` (the map's rule: a 1 - 1 attack deals no attack
// damage, it only triggers abilities), the round links (combine, downgrade, recipe, partOf, upgradesTo ...).
import { GEMTD_TOWERS, GEMTD_LEVELS, GEMTD_BOSSES, GEMTD_ROCK, GEMTD_ABILITIES, GEMTD_MECHANICS, GEMTD_RULES, GEMTD_BUILDER,
  GEMTD_RANDOM_GEM } from './gemtd.js?v=699a447cb7ee';
import { nsKey } from '../defs.js?v=699a447cb7ee';

const NS = 'gemtd';
export const GEMTD_ASSUMED = [];

// The effect kinds of GEMTD_TOWERS and where each lands (tools/gemtd_test.mjs fails on a kind not listed).
export const GEMTD_EFFECT_FEATURES = Object.freeze({
  critical: 'crit', multishot: 'multishot', speedAura: 'auras (to towers: atkSpeed)', damageAura: 'auras (to towers: dmgPct)',
  armorAura: 'auras (to enemies: armor)', unholyAura: 'auras (to enemies: move, regen)', poison: 'poison', frost: 'frost',
  corruption: 'armorDebuff', incinerate: 'bespoke (src/gemtd/specials.js)', 'script/info': 'markers / bespoke (the script reads them)',
});

function assume(list, who, what, value, from) {
  const a = { unit: who, what, value, from, assumed: true };
  list.push(a);
  if (!Object.isFrozen(GEMTD_ASSUMED)) GEMTD_ASSUMED.push(a);   // only while this module builds its tables
  return value;
}

// A number from a tower's own tooltip effect: the first capture of `rx` in the effect named `name` (or any effect).
function fromTip(uid, name, rx) {
  const t = GEMTD_TOWERS[uid];
  for (const e of (t && t.tooltip && t.tooltip.effects) || []) {
    if (name && e.name !== name) continue;
    const m = rx.exec(e.text);
    if (m) return Number(m[1]);
  }
  throw new Error(`gemtd_defs: ${uid} has no tooltip value for ${name} ${rx}`);
}
// Whether a tower's tooltip effect named `name` says `rx` (it must exist).
function tipSays(uid, name, rx) {
  const e = ((GEMTD_TOWERS[uid] && GEMTD_TOWERS[uid].tooltip && GEMTD_TOWERS[uid].tooltip.effects) || []).find((x) => x.name === name);
  if (!e) throw new Error(`gemtd_defs: ${uid} has no tooltip effect ${name}`);
  return rx.test(e.text);
}

// The units a target list reaches (WC3: a list naming neither air nor ground reaches both).
function reach(targets) {
  const list = [].concat(targets || []).join(',').split(',');
  const air = list.includes('air'), ground = list.includes('ground');
  return air || ground ? { air, ground } : { air: true, ground: true };
}
const lvl = (arr, level) => (Array.isArray(arr) ? arr[Math.min(level, arr.length) - 1] ?? arr[0] : arr);
const buffOf = (aid, level = 1) => {
  const e = GEMTD_ABILITIES[aid];
  return (e && e.perLevel[level - 1] && e.perLevel[level - 1].abuf) || (e && e.base) || aid;
};
const missileName = (art) => (art ? String(art).split(/[\\/]/).pop().replace(/\.mdl$/i, '').toLowerCase() : undefined);

// ---------------------------------------------------------------------------------------------- the weapon
function weapon(raw, def, assumed) {
  const a = raw.attack || raw.attack2;
  if (!a) { def.noAttack = true; return; }
  let base = a.dmgBase, dice = a.dice, sides = a.sides;
  if (base == null) base = assume(assumed, raw.id, 'dmgBase (ua1b)', 0, 'no damage in the map, stock data or tooltip (its tooltip has no Damage line)');
  if (dice == null) dice = assume(assumed, raw.id, 'dice (ua1d)', 0, 'no dice in the map, stock data or tooltip (its tooltip has no Damage line): none');
  if (sides == null) sides = assume(assumed, raw.id, 'sides (ua1s)', 0, 'no sides in the map, stock data or tooltip (its tooltip has no Damage line): none');
  def.dmgBase = base; def.dice = dice; def.sides = sides;
  def.cooldown = a.cooldown; def.range = a.range;
  def.attackType = a.attackType ?? assume(assumed, raw.id, 'attackType (ua1t)', 'normal',
    'no attack type in the map or stock data; its tooltip says "physical damage" (WC3\'s default weapon type)');
  def.weapon = a.weaponType;
  def.targetsAir = a.targetsAir; def.targetsGround = a.targetsGround;
  if (a.missile) { def.missileSpeed = a.missile.speed; def.missile = missileName(a.missile.art); def.arc = a.missile.arc; }
  if (a.splash) {
    const r = reach(a.splash.targets);
    def.splash = { full: a.splash.full, medium: a.splash.medium, small: a.splash.small, mediumFactor: a.splash.mediumFactor,
      smallFactor: a.splash.smallFactor, targetsAir: r.air, targetsGround: r.ground };
  }
  if (a.bounce) def.bounce = { targets: (a.maxTargets ?? 1) - 1, range: a.bounce.area, loss: a.bounce.damageLoss, research: a.bounce.research };
  if (raw.attack2 && !raw.attack) def.weaponSlot = 2;
  // the map's rule (GEMTD_RULES.triggeredAttacks): a 1 - 1 attack only triggers the tower's abilities
  const T = GEMTD_RULES.triggeredAttacks;
  if (def.dmgBase + def.dice === T.min && def.dmgBase + def.dice * def.sides === T.max) def.triggered = true;
  // a script that sets the attack's damage (Fire Star's BlzSetEventDamage)
  for (const label of raw.script || []) if (GEMTD_MECHANICS[label].attackDamage !== undefined) def.triggered = true;
  if (def.triggered) def.attackDamage = { dmgBase: def.dmgBase, dice: def.dice, sides: def.sides };
  if (def.triggered) { def.dmgBase = 0; def.dice = 0; def.sides = 0; }
}

// ---------------------------------------------------------------------------------------------- effects
function effects(raw, def, assumed) {
  const auras = [];
  for (const e of raw.effects) {
    const level = e.ability === GEMTD_RULES.combine.opalAura && raw.auraLevel ? raw.auraLevel : 1;
    const per = (k) => (Array.isArray(e[k]) && e[k].length > 1 ? e[k] : undefined);
    switch (e.kind) {
      case 'critical': {
        const mult = e.multiplier.filter((m) => m != null);
        if (mult.every((m) => m === 1)) { (def.markers ??= []).push(e.ability); break; }   // 100% x1: the script's hook
        def.crit = { chance: lvl(e.chance, 1), mult: lvl(e.multiplier, 1), ability: e.ability };
        if (per('multiplier')) def.crit.perLevel = { chance: e.chance, mult: e.multiplier };
        break;
      }
      case 'multishot': {
        const n = lvl(e.targetsField, 1);
        def.multishot = { extra: n === 0 ? Infinity : n + 1, damage: lvl(e.damage, 1), area: lvl(e.area, 1),
          maxTotal: lvl(e.maxTotal, 1), ability: e.ability };
        break;
      }
      case 'poison':
        def.poison = { dps: lvl(e.dps, 1), slow: lvl(e.moveFactor, 1) * 100, dur: lvl(e.duration, 1), buff: lvl(e.buff, 1), ability: e.ability };
        break;
      case 'frost': {
        let dur = lvl(e.duration, 1);
        if (dur == null) dur = assume(assumed, raw.id, `frost duration (${e.ability} adur)`, e.durationFromTooltip,
          'no Afra row in the stock data; the map\'s tooltip');
        def.frost = { dur, buff: lvl(e.buff, 1), level: 1, ability: e.ability };
        break;
      }
      case 'corruption': {
        let armor = lvl(e.armor, 1), dur = lvl(e.duration, 1);
        if (armor == null) armor = assume(assumed, raw.id, `corruption armor (${e.ability} Iarp)`, e.armorFromTooltip, 'no AIcb row in the stock data; the map\'s tooltip');
        if (dur == null) dur = assume(assumed, raw.id, `corruption duration (${e.ability} adur)`, e.durationFromTooltip, 'no AIcb row in the stock data; the map\'s tooltip');
        // no buff of its own (abuf empty): the stock one of its base, shared by every corruption (the newest wins)
        def.armorDebuff = { armor, dur, buff: buffOf(e.ability), level: 1, ability: e.ability };
        break;
      }
      case 'speedAura': case 'damageAura': {
        const tg = lvl(e.targets, level);
        const a = { to: 'towers', area: lvl(e.area, level), buff: buffOf(e.ability, level), ability: e.ability, level,
          allies: /(^|,)friend(,|$)/.test(tg) };   // 'friend': allied towers too; 'player': the owner's only
        if (e.kind === 'speedAura') a.atkSpeed = lvl(e.attackSpeed, level); else a.dmgPct = lvl(e.damage, level);
        if (per(e.kind === 'speedAura' ? 'attackSpeed' : 'damage')) a.perLevel = { area: e.area, [e.kind === 'speedAura' ? 'atkSpeed' : 'dmgPct']: e.kind === 'speedAura' ? e.attackSpeed : e.damage };
        auras.push(a);
        break;
      }
      case 'armorAura': {
        const r = reach(lvl(e.targets, 1));
        auras.push({ to: 'enemies', area: lvl(e.area, 1), armor: lvl(e.armor, 1), buff: buffOf(e.ability), ability: e.ability, level: 1, air: r.air, ground: r.ground });
        break;
      }
      case 'unholyAura': {
        const r = reach(lvl(e.targets, 1));
        auras.push({ to: 'enemies', area: lvl(e.area, 1), move: lvl(e.moveSpeed, 1), regen: lvl(e.regen, 1), buff: buffOf(e.ability),
          ability: e.ability, level: 1, air: r.air, ground: r.ground });
        break;
      }
      case 'incinerate':
        (def.bespoke ??= []).push({ mechanic: 'incinerate', ability: e.ability, effect: spellEffect(e.ability, raw.id, assumed) });
        break;
      case 'script/info':
        (def.markers ??= []).push(e.ability);
        break;
      default:
        throw new Error(`gemtd_defs: ${raw.id} has an effect kind with no feature: ${e.kind}`);
    }
  }
  if (auras.length) def.auras = auras;
}

// A script-cast spell (or Incinerate) in the layer's effect terms (src/field_mods.js castSpell: `slow.move` and
// `armor.armor` are what is taken off, so positive); its trigger is the mechanic's (src/gemtd/specials.js). Its air/ground filter is
// its target list (`atar`).
function spellEffect(aid, uid, assumed) {
  const A = GEMTD_ABILITIES[aid], p = A.perLevel[0];
  const r = reach(p.atar);
  const out = { ability: aid, base: A.base, levels: A.levels, air: r.air, ground: r.ground };
  const who = `${uid} ${aid}`;
  switch (A.base) {
    case 'AUfn':   // Frost Nova (WC3 engine): every unit in the area takes Ufn1 (`amount`), the target Ufn1 + Ufn2
      // (`targetAmount`) as well; the map's Facet tooltip reads its numbers the other way round, its fields are what play
      Object.assign(out, { kind: 'damage', amount: p.Ufn1, targetAmount: p.Ufn2,
        area: p.aare ?? assume(assumed, who, 'Frost Nova area (aare)', fromTip(uid, 'Frost Nova', /within (\d+) range/), 'no AUfn row in the stock data; the map\'s tooltip'),
        frost: { dur: p.adur, buff: A.base } });
      break;
    case 'ANfl':   // Forked Lightning: a cone, its length `distance` (Ucs4) and its `area` (aare) (WC3 engine)
      Object.assign(out, { kind: 'damage', targets: p.Ocl2, area: p.aare, distance: p.Ucs4,
        amount: p.Ocl1 ?? assume(assumed, who, 'Forked Lightning damage (Ocl1)', fromTip(uid, 'Lightning', /dealing (\d+) spell damage/), 'no ANfl row in the stock data; the map\'s tooltip') });
      break;
    case 'AHtc':   // Thunder Clap: `dur` (adur) on creeps, `heroDur` (ahdu) on heroes (WC3 engine)
      // its target list names neither air nor ground (both), but the tooltip says ground units only (WC3's Thunder Clap)
      if (r.air && tipSays(uid, 'Thunder Clap', /enemy ground units/))
        out.air = assume(assumed, who, 'Thunder Clap hits air (atar)', false, `the map's target list ('${p.atar}') names neither air nor ground; the map's tooltip: "enemy ground units"`);
      Object.assign(out, { kind: 'damage', amount: p.Htc1, area: p.aare,
        slow: { move: (p.Htc3 ?? assume(assumed, who, 'Thunder Clap slow % (Htc3)', fromTip(uid, 'Thunder Clap', /lose (\d+)% movement speed/), 'no AHtc row in the stock data; the map\'s tooltip') / 100),
          dur: p.adur ?? assume(assumed, who, 'Thunder Clap duration (adur)', fromTip(uid, 'Thunder Clap', /speed for (\d+) seconds/), 'no AHtc row in the stock data and the map sets only the hero duration (ahdu); the map\'s tooltip'),
          heroDur: p.ahdu, buff: A.base } });
      break;
    case 'ACfa':   // the Elder Slate's Vulnerability: an armour debuff
      Object.assign(out, { kind: 'damage', amount: 0, armor: { armor: -p.Ufa2, dur: p.adur, buff: p.abuf } });
      break;
    case 'AEfk':   // Fan of Knives
      Object.assign(out, { kind: 'damage', amount: p.Efk1, area: p.aare, maxTotal: p.Efk2 ?? null,
        targets: p.Efk3 ?? assume(assumed, who, 'Fan of Knives targets (Efk3)', 0, 'no AEfk row in the stock data; its tooltip names no limit ("enemy units within" the area): every unit (0)') });
      if (p.Efk2 == null) assume(assumed, who, 'Fan of Knives total damage (Efk2)', null, 'no AEfk row in the stock data; its tooltip names no total: none');
      break;
    case 'AUcs':   // Carrion Swarm: the map sets only its damage
      Object.assign(out, { kind: 'damage', amount: p.Ucs1, line: true });
      assume(assumed, who, 'Carrion Swarm width, length and total damage', null, 'no AUcs row in the stock data and no tooltip number: the cone of the same slate\'s Forked Lightning (its distance is the Carrion Swarm field Ucs4) and no total (src/gemtd/specials.js)');
      break;
    case 'AEsh':   // Shadow Strike: initial damage, then decaying damage while it slows
      Object.assign(out, { kind: 'damage', amount: p.Esh5, dot: { damage: p.Esh1,
        every: assume(assumed, who, 'Shadow Strike damage interval', fromTip(uid, 'Toxin', /every (\d+) seconds/), 'no AEsh row in the stock data; the map\'s tooltip') },
        slow: { move: p.Esh2, dur: p.adur, buff: p.abuf } });
      break;
    case 'ANic':   // Incinerate: a death explosion, full and half damage areas; Nic1 (WC3's bonus damage multiplier) is
      // carried unexplained (docs/SPEC-gemtd.md, Open question 9)
      Object.assign(out, { kind: 'incinerate', dur: p.adur, buff: p.abuf, bonusMultiplier: p.Nic1, fullDamage: p.Nic2,
        fullArea: p.Nic3, halfDamage: p.Nic4, halfArea: p.Nic5 });
      break;
    default:
      throw new Error(`gemtd_defs: spell ${aid} (${A.base}) has no effect mapping`);
  }
  if (A.levels > 1) out.perLevel = A.perLevel;
  return out;
}

function bespoke(raw, def, assumed) {
  for (const label of raw.script || []) {
    const m = GEMTD_MECHANICS[label];
    const b = { mechanic: label, lines: m.lines };
    for (const k of ['rolls', 'chanceFormula', 'manaNeeded', 'manaSpent', 'stun', 'disarm', 'taunt', 'damage', 'armorLoss',
      'damageMultiplier', 'gold', 'setMoveSpeed', 'attackDamage']) if (m[k] !== undefined) b[k] = m[k];
    if (m.casts) b.spells = m.casts.map((c) => ({ order: c.order, targeted: c.targeted,
      effects: c.abilities.map((aid) => spellEffect(aid, raw.id, assumed)) }));
    (def.bespoke ??= []).push(b);
  }
  for (const b of raw.burn || []) {
    if (b.onTarget) (def.bespoke ??= []).push({ mechanic: 'burn on target', id: b.id, radius: b.radius, period: b.period,
      damage: b.damage, dur: b.duration, lines: b.lines });
    else (def.burns ??= []).push({ id: b.id, radius: b.radius, period: b.period, damage: b.damage });
  }
}

// ---------------------------------------------------------------------------------------------- towers
const LINKS = ['combine', 'downgrade', 'recipe', 'partOf', 'upgradesTo', 'upgradeFrom', 'upgradeCost', 'upgradeTime',
  'upgradeRequires', 'killLevels', 'auraLevel'];
export function adaptTower(raw) {
  const assumed = [];
  const def = { id: raw.id, key: nsKey(NS, raw.id), art: nsKey(NS, raw.id), name: raw.name, class: raw.class, tint: raw.tint };
  if (raw.kind !== undefined) Object.assign(def, { kind: raw.kind, quality: raw.quality, qualityIndex: raw.qualityIndex });
  Object.assign(def, { hp: raw.hp, armor: raw.armor, armorType: raw.armorType, collision: raw.collision, acquire: raw.acquire,
    scale: raw.scale });
  if (raw.pathing === '') def.nonBlocking = true;   // no pathing map: creeps walk over it (the slates)
  weapon(raw, def, assumed);
  effects(raw, def, assumed);
  bespoke(raw, def, assumed);
  if (raw.mana) def.mana = { max: raw.mana.max, start: raw.mana.start, regen: raw.mana.regen };
  for (const k of LINKS) if (raw[k] !== undefined) def[k] = raw[k];
  if (assumed.length) def.assumed = assumed;
  return def;
}

// ---------------------------------------------------------------------------------------------- creeps
export function adaptCreep(raw, extra = {}) {
  const def = { id: raw.id, key: nsKey(NS, raw.id), art: nsKey(NS, raw.id), name: raw.name, tint: raw.tint,
    hp: raw.hpInPlay ?? raw.hp, armor: raw.armor, armorType: raw.armorType, speed: raw.speedInPlay ?? raw.speed, flying: raw.flying, air: raw.air,
    bounty: raw.bountyMin, bountyMax: raw.bountyMax, regen: raw.regen, regenType: raw.regenType, scale: raw.scale, ...extra };
  if (raw.level !== undefined) { def.level = raw.level; def.count = raw.count; }
  if (raw.heroLevel !== undefined) def.heroLevel = raw.heroLevel;
  return def;
}

function table(list, fn) {
  const out = {};
  for (const r of list) {
    const d = fn(r);
    if (Object.hasOwn(out, d.key)) throw new Error('gemtd_defs: def key used twice: ' + d.key);
    out[d.key] = Object.freeze(d);
  }
  return Object.freeze(out);
}

export const GEMTD_TOWER_DEFS = table(Object.values(GEMTD_TOWERS), adaptTower);
export const GEMTD_CREEP_DEFS = table(GEMTD_LEVELS, (r) => adaptCreep(r));
export const GEMTD_BOSS_DEFS = table(Object.values(GEMTD_BOSSES), (r) => adaptCreep(r, { boss: true, level: GEMTD_RULES.boss.level }));

export const GEMTD_ROCK_DEF = Object.freeze({
  id: GEMTD_ROCK.id, key: nsKey(NS, GEMTD_ROCK.id), art: nsKey(NS, GEMTD_ROCK.id), name: GEMTD_ROCK.name, class: 'rock', rock: true,
  tint: GEMTD_ROCK.tint,
  hp: GEMTD_ROCK.hp, armor: GEMTD_ROCK.armor, armorType: GEMTD_ROCK.armorType, scale: GEMTD_ROCK.scale, noAttack: true,
});

export const GEMTD_RANDOM_GEM_DEF = Object.freeze({
  id: GEMTD_RANDOM_GEM.id, key: nsKey(NS, GEMTD_RANDOM_GEM.id), art: nsKey(NS, GEMTD_RANDOM_GEM.id), name: GEMTD_RANDOM_GEM.name,
  class: 'random', noAttack: true,
  lumberCost: GEMTD_RANDOM_GEM.lumberCost, goldCost: GEMTD_RANDOM_GEM.goldCost, buildTime: GEMTD_RANDOM_GEM.buildTime,
});

// The Miner: the map gives it no mana regeneration (its Swap mana comes from the script, GEMTD_RULES.swap)
const minerAssumed = [];
export const GEMTD_MINER_DEF = Object.freeze({
  id: GEMTD_BUILDER.id, key: nsKey(NS, GEMTD_BUILDER.id), name: GEMTD_BUILDER.name, speed: GEMTD_BUILDER.speed,
  mana: { max: GEMTD_BUILDER.mana, start: GEMTD_BUILDER.manaStart,
    regen: GEMTD_BUILDER.manaRegen ?? assume(minerAssumed, GEMTD_BUILDER.id, 'mana regeneration (umpr)', 0,
      'not in the map or the stock data; the map adds mana only by script (+1 per level, GEMTD_RULES.swap)') },
  ...(minerAssumed.length ? { assumed: minerAssumed } : {}),
});
Object.freeze(GEMTD_ASSUMED);
