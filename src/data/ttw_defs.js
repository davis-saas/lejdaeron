// The Tropical Tower Wars adapter (docs/PLAN-maps.md, Phase 7): the generated TTW data (src/data/ttw.js, the creeps,
// bosses and spawned units; src/data/ttw_races.js, the races' towers and researches) as engine defs. Creeps and bosses
// become creep defs for src/ttw/field.js, the races' towers Field tower defs (src/field.js with the src/field_mods.js
// layer: TTW_FIELD_RULES switches it on). Every def is keyed 'ttw:<id>' (src/defs.js) and keeps the map's raw `id`. No
// number is typed in here: each comes from the generated data; where the data leaves a value unknown the adapter makes
// an assumption, lists it in the def's `assumed` and in TTW_ASSUMED, and docs/SPEC-ttw.md (Adaptations) gives the reason.
//
// Exports
//   TTW_CREEP_DEFS     { 'ttw:<id>': creep def } for the sendable creeps, the bosses, the spawned units (Spiderling) and
//                      the training mode shrines' own units (kind 'training').
//   TTW_TOWER_DEFS     { 'ttw:<id>': tower def } for the races adapted so far (TTW_READY_RACES: batch 1, Phase 8).
//   TTW_BLOCK_DEF      the leaver's Tower Replacement block (no attack, worth nothing).
//   TTW_READY_RACES    the races whose towers are adapted.
//   TTW_ASSUMED        every assumed value: [{ unit, what, value, from, assumed: true }].
//   creepDef(id), towerDef(id, have)    a def by raw id; towerDef with a player's tech ({ R016: 1, h03L: 1, ... }: research
//                      levels and finished unit counts) gives the variant (abilities whose requirements are met, at
//                      their rlev level; range and damage researches; the second weapon), cached.
//   researchBonus(id, techs)            the tower's static modifiers from researches ({ atkSpeed }), or null.
//   raceOf(name), adaptCreep(raw), adaptTower(raw)
//
// A creep def: hp, armor, armorType, speed, regen {hp, type}, income (= bounty), gold, limit (lumber), stock, shop,
// shrineLevel, boss, evasion/evade (its own evasion ability), maxSpeed (A06N: a self speed aura, buff B00T),
// magicImmune (ACmi), mana {max, start, regen} and manaShield {perMana, share} (A0MS), divineShield {lifeBelow, dur,
// every} (A098), bloodlustOnAttacked {range, move, dur} (the Shaman), regenOnSpawn (A08Y), spawnOnDeath {unit, count},
// onBoard {senderLives}, aura {range, to: 'creeps' | 'towers', buff, armor, regen, move, evade, atkSpeed, dmgPct,
// linger} (the bosses' script auras), blockAttack {range, acquire, cooldown} (the melee attack the map uses only to find
// a blocked creep; there is no `weapon`, so no engine attacker code acts on it).
// A tower def: Field's weapon fields (dmgBase, dice, sides, cooldown, range, attackType, weapon, missileSpeed,
// targetsAir, targetsGround, splash), weapon2 (the weapon a research puts in place of the first), cost, food,
// foodMade, buildLimit, buildTime, sellValue (75% of the registered cost), sellable (A082), avul (invulnerable: no
// creep attacks it, no explosion removes it), explosionImmune (A04I), population (At3c), classes (utyp), upgrades,
// requires (the units and researches it needs), mana, race; techKeys (the tech its variants depend on), specs (its
// abilities with their requirements), researchFx; and in a variant the src/field_mods.js fields its abilities give:
// crit, bashHit {chance, mult, dmg, stun, classes, notClasses}, poison {.., skip}, frost, armorDebuff, immolation,
// auras, arrows {mana, dmg, slow}, feedback {mana, ratio}, multishot, spells (Inner Fire on allies, the attack hooks'
// Shadow Strike and Chain Lightning).
import { TTW_CREEPS, TTW_BOSSES, TTW_SPAWNED, TTW_TRAINING, TTW_ABILITIES as MAP_ABILITIES, TTW_RULES, TTW_START } from './ttw.js?v=435e1b9c1d03';
import { TTW_RACES, TTW_RACE_UNITS, TTW_RESEARCHES, TTW_BATCHES, TTW_ABILITIES as RACE_ABILITIES } from './ttw_races.js?v=435e1b9c1d03';
import { nsKey } from '../defs.js?v=435e1b9c1d03';

const NS = 'ttw';
export const TTW_ASSUMED = [];
function assume(list, who, what, value, from) {
  const a = { unit: who, what, value, from, assumed: true };
  list.push(a);
  if (!Object.isFrozen(TTW_ASSUMED)) TTW_ASSUMED.push(a);
  return value;
}

// ---------------------------------------------------------------------------------------------- creeps
// An evasion ability's chance: the map's field, else the stock value of its base (ACev: DataA1).
function evasionOf(aid) {
  const a = MAP_ABILITIES[aid];
  if (!a) return null;
  if (a.fields && typeof a.fields.Eev1 === 'number') return a.fields.Eev1;
  if (a.stock && (a.stock.code === 'AEev' || a.base === 'ACev') && typeof a.stock.DataA1 === 'number') return a.stock.DataA1;
  return null;
}
const field = (aid, k) => { const a = MAP_ABILITIES[aid]; return a && a.fields ? a.fields[k] : undefined; };
// The BonusMod amount of one aura bonus: attack_speed is in percent (its level-1 ability gives 0.01 per point), armour
// in armour points (TTW_RULES.bonus).
function bonusValue(kind, amount) {
  if (kind === 'attack_speed') return amount * TTW_RULES.bonus.attack_speed.level1.value;
  if (kind === 'armor') return amount;
  throw new Error('ttw_defs: unknown aura bonus ' + kind);
}
// A boss's script aura (scripted.aura: range, who, onEnter ops) as one effect the field applies every refresh.
function auraOf(raw) {
  const s = raw.scripted && raw.scripted.aura;
  if (!s) return null;
  const a = { range: s.range, to: s.targets.who === 'allies' ? 'creeps' : 'towers', buff: raw.id, level: s.level || 1, linger: 0 };
  for (const op of s.onEnter) {
    if (op.op === 'bonus') {
      const v = bonusValue(op.bonus, op.amount);
      if (op.bonus === 'attack_speed') a.atkSpeed = (a.atkSpeed || 0) + v; else a.armor = (a.armor || 0) + v;
    } else if (op.op === 'addAbility') {
      const ab = MAP_ABILITIES[op.ability];
      if (!ab) throw new Error('ttw_defs: aura ability missing ' + op.ability);
      if (ab.base === 'AUau') {   // Unholy Aura with targets self: its own movement (fraction) and regeneration
        if (ab.fields.Uau1) a.move = (a.move || 0) + ab.fields.Uau1;
        if (ab.fields.Uau2) a.regen = (a.regen || 0) + ab.fields.Uau2;
      } else if (ab.base === 'ACev') a.evade = evasionOf(op.ability);
      else if (ab.base === 'Aspb') {   // a hidden spell book holding a self-only Command Aura: the damage change
        const inner = MAP_ABILITIES[ab.fields.spb1];
        if (!inner || inner.base !== 'ACac') throw new Error('ttw_defs: spell book without a damage aura ' + op.ability);
        a.dmgPct = (a.dmgPct || 0) + inner.fields.Cac1;
      } else if (ab.base === 'AId1') { /* an effect-only armour item ability with 0 armour (the aura's look) */ }
      else throw new Error('ttw_defs: unhandled aura ability ' + op.ability + ' (' + ab.base + ')');
    } else if (op.op === 'removeAbility') {
      // the Feral Hound takes Anti Stuck (A099) and its buff off the creeps it reaches
      if (op.ability === TTW_RULES.sending.antiStuck.ability) a.removesAntiStuck = true;
    } else if (op.op === 'mute') a.mutesItems = true;   // the towers' items stop working (no items before Phase 8)
    else throw new Error('ttw_defs: unhandled aura op ' + op.op);
  }
  for (const op of s.onLeave || []) if (op.op === 'delayed') a.linger = Math.max(a.linger, op.seconds);
  return a;
}
// A creep weapon value the data leaves missing (null) is the one most of the other creeps have (the first in key order
// on a tie): attack range 100 and acquisition range 500 today, read here rather than typed in.
const ALL_CREEPS = [...Object.values(TTW_CREEPS), ...Object.values(TTW_BOSSES), ...Object.values(TTW_SPAWNED)];
function commonWeapon(field) {
  const n = new Map();
  for (const c of ALL_CREEPS) { const v = c.weapon && c.weapon[field]; if (v !== null && v !== undefined) n.set(v, (n.get(v) || 0) + 1); }
  let best = null, bn = 0;
  for (const [v, k] of n) if (k > bn) { best = v; bn = k; }
  if (best === null) throw new Error('ttw_defs: no creep has a weapon ' + field);
  return best;
}
const WEAPON_COMMON = { range: commonWeapon('range'), acquire: commonWeapon('acquire'), cooldown: commonWeapon('cooldown') };
export function adaptCreep(raw) {
  const assumed = [];
  const def = {
    id: raw.id, key: nsKey(NS, raw.id), name: raw.name, kind: raw.kind, hp: raw.hp, armor: raw.armor ?? 0,
    armorType: raw.armorType, speed: raw.speed, flying: false, air: false, collision: raw.collision || 0,
    income: raw.income, bounty: raw.income, gold: raw.gold, limit: raw.limit, stock: raw.stock && { ...raw.stock }, shop: raw.shop,
    shrineLevel: raw.shrineLevel, boss: !!raw.boss, level: raw.level, classes: (raw.classes || []).slice(),
    regen: { hp: raw.regen.hp, type: raw.regen.type },
  };
  if (raw.flies) throw new Error('ttw_defs: ' + raw.id + ' flies (the map has no flying creeps)');
  if (def.regen.type === null) {
    // the base unit's stock regeneration type is not in stock.json (docs/SPEC-ttw.md open question 2)
    const night = /night/i.test(raw.tooltip || '');
    def.regen.type = assume(assumed, raw.id, 'regeneration type', night ? 'night' : 'always',
      night ? 'its tooltip mentions night regeneration' : 'the stock type of most neutral units (stock.json lacks the base unit ' + raw.base + ')');
  }
  if (def.stock && def.stock.start === null) {
    // the map leaves the stock start delay blank and stock.json lacks the base unit (docs/SPEC-ttw.md open question 2):
    // sold from the start (only training mode's own units: no shrine creep or boss lacks it)
    def.stock.start = assume(assumed, raw.id, 'stock start', 0,
      'the map leaves it blank and stock.json lacks the base unit ' + raw.base + '; taken as no delay');
  }
  for (const aid of raw.abilities || []) {
    const ab = MAP_ABILITIES[aid];
    const ev = evasionOf(aid);
    if (ev !== null) { def.evasion = true; def.evade = Math.max(def.evade || 0, ev); }
    else if (aid === 'ACmi') def.magicImmune = true;
    else if (ab && ab.base === 'AOae') def.maxSpeed = { move: ab.fields.Oae1, buff: ab.fields.abuf };
    else if (ab && ab.base === 'ANms') def.manaShield = { perMana: ab.fields.Nms1, share: ab.fields.Nms2 };
    else if (ab && ab.base === 'AHds') def.divineShieldAbility = { dur: ab.fields.Dur, cooldown: ab.fields.Cool };
  }
  if (raw.mana && raw.mana.max) def.mana = { ...raw.mana };
  const sc = raw.scripted || {};
  if (sc.whenAttacked && sc.whenAttacked.lifeBelow !== undefined) {
    if (!def.divineShieldAbility) throw new Error('ttw_defs: ' + raw.id + ' has a shield trigger but no Divine Shield');
    def.divineShield = { lifeBelow: sc.whenAttacked.lifeBelow, dur: def.divineShieldAbility.dur, every: sc.whenAttacked.markerFor };
  }
  if (sc.whenAttacked && sc.whenAttacked.then && sc.whenAttacked.then.ability) {
    const b = MAP_ABILITIES[sc.whenAttacked.then.ability];
    def.bloodlustOnAttacked = { range: sc.whenAttacked.then.range, move: b.fields.Blo2, atkSpeed: b.fields.Blo1, dur: b.fields.Dur, buff: b.fields.abuf };
  }
  if (sc.castOnSpawn) {
    const b = MAP_ABILITIES[sc.castOnSpawn.ability];
    if (!b || b.base !== 'Ainf') throw new Error('ttw_defs: unhandled spawn cast ' + sc.castOnSpawn.ability);
    // Inner Fire with duration 0: permanent (docs/SPEC-ttw.md section 8, inferred)
    def.regenOnSpawn = { regen: b.fields.Inf4, buff: b.fields.abuf };
  }
  if (sc.onDeath && sc.onDeath.spawn) def.spawnOnDeath = { unit: sc.onDeath.spawn, count: sc.onDeath.count, antiStuckAfter: sc.onDeath.antiStuckAfter };
  if (sc.onBoard) def.onBoard = { senderLives: sc.onBoard.senderLives };
  if (raw.onBoard) def.onBoard = { senderLives: raw.onBoard.senderLives };
  if (sc.onSpawn && sc.onSpawn.order === 'manashieldon') def.shieldOnSpawn = true;
  const aura = auraOf(raw);
  if (aura) def.aura = aura;
  const W = WEAPON_COMMON;
  if (raw.weapon) def.blockAttack = { range: raw.weapon.range ?? W.range, acquire: raw.weapon.acquire ?? W.acquire, cooldown: raw.weapon.cooldown ?? W.cooldown };
  if (raw.weapon) {
    if (raw.weapon.range == null) assume(assumed, raw.id, 'attack range', W.range, 'the attack range most other creeps have');
    if (raw.weapon.acquire == null) assume(assumed, raw.id, 'acquisition range', W.acquire, 'the acquisition range most other creeps have');
    if (raw.weapon.cooldown == null) assume(assumed, raw.id, 'attack cooldown', W.cooldown, 'the cooldown most other creeps have');
  }
  if (assumed.length) def.assumed = assumed;
  return def;
}

// ---------------------------------------------------------------------------------------------- towers
const reachOf = (targets) => {
  const l = [].concat(targets || []);
  const air = l.includes('air'), ground = l.includes('ground');
  return air || ground ? { air, ground } : { air: true, ground: true };
};
const WEAPONS = { missile: 'missile', msplash: 'missile', instant: 'instant', normal: 'normal', artillery: 'artillery' };
// One weapon of the generated data as Field's weapon fields.
function weaponFields(raw, a) {
  const w = WEAPONS[a.weapon];
  if (!w || a.damage === null || a.damage.base === null || a.cooldown === null || a.range === null || !a.attackType) throw new Error('ttw_defs: ' + raw.id + ' lacks weapon data');
  const r = reachOf(a.targets);
  const out = {
    dmgBase: a.damage.base, dice: a.damage.dice || 0, sides: a.damage.sides || 0, cooldown: a.cooldown, range: a.range,
    attackType: a.attackType, weapon: w, missileSpeed: a.missile ? a.missile.speed : 0,
    missile: a.missile && a.missile.art ? String(a.missile.art).split(/[\\/]/).pop().replace(/\.mdl$/i, '').toLowerCase() : undefined,
    targetsAir: r.air, targetsGround: r.ground, splash: undefined,
  };
  if (a.splash) {
    const sr = reachOf(a.splash.targets);
    out.splash = { full: a.splash.full, medium: a.splash.medium, small: a.splash.small,
      mediumFactor: a.splash.mediumFactor, smallFactor: a.splash.smallFactor, targetsAir: sr.air, targetsGround: sr.ground };
  }
  return out;
}

// ---- abilities: what each one does to a tower def, by its WC3 base (the generator's `code`, else `base`) ----
// WC3 target flags: the class words a creep or tower must have ('ancient', 'sapper', ...), the 'non' ones it must not.
const CLASS_WORDS = ['ancient', 'sapper', 'mechanical', 'suicidal', 'undead', 'giant', 'tauren', 'organic'];
function targetsOf(ab, lv) {
  const a = ab.data.atar;
  const t = a ? String(a[Math.min(lv, a.length) - 1] ?? '').toLowerCase().split(',').filter(Boolean) : [];
  const classes = t.filter(x => CLASS_WORDS.includes(x)), notClasses = t.filter(x => x.startsWith('non') && CLASS_WORDS.includes(x.slice(3))).map(x => x.slice(3));
  return { list: t, self: t.includes('self'), friend: t.includes('friend') || t.includes('allies') || t.includes('player'),
    enemies: t.includes('enemies') || t.includes('enemy'), classes: classes.length ? classes : undefined, notClasses: notClasses.length ? notClasses : undefined };
}
const at = (ab, k, lv) => { const a = ab.data[k]; if (!a || !a.length) return undefined; return a[Math.min(lv, a.length) - 1]; };
const buffOf = (ab, lv) => { const b = at(ab, 'abuf', lv); return b ? String(b).split(',')[0] : ab.id; };
// An aura, every field set (one object shape).
function aura(o) {
  return { to: o.to, area: o.area || 0, buff: o.buff, ability: o.ability, level: o.level || 1, air: o.air, ground: o.ground, allies: !!o.allies,
    noSelf: !!o.noSelf, classes: o.classes, notClasses: o.notClasses, atkSpeed: o.atkSpeed || 0, dmgPct: o.dmgPct || 0, dmg: o.dmg || 0,
    manaRegen: o.manaRegen || 0, armor: o.armor || 0, armorPct: o.armorPct || 0, move: o.move || 0, regen: o.regen || 0 };
}
// The map's attack hooks that order the tower to cast its own spell at the creep it attacks (war3map.j 20632-20634
// GhostVengeance_Attack: "chainlightning"; 20670-20672 Masterhunter_Attack: "shadowstrike"): hook -> base ability.
const HOOK_ORDERS = { GhostVengeance_Attack: 'AOcl', Masterhunter_Attack: 'AEsh' };
// Autocast spells a player switches on: assumed on (docs/SPEC-ttw.md, Adaptations).
const AUTOCAST_ON = true;
// Applies ability `ab` at level `lv` to variant def v (already a copy). `hooked`: the base the tower's attack hook casts.
function applyAbility(v, ab, lv, hooked, assumed) {
  const k = ab.code || ab.base, T = targetsOf(ab, lv), id = ab.id;
  const towersAura = (fields) => {
    if (T.self && !T.friend) { v.auras = [...(v.auras || []), aura({ to: 'self', buff: buffOf(ab, lv), ability: id, level: lv, ...fields })]; return; }
    v.auras = [...(v.auras || []), aura({ to: 'towers', area: at(ab, 'aare', lv), buff: buffOf(ab, lv), ability: id, level: lv, allies: true,
      noSelf: !T.self, classes: T.classes, notClasses: T.notClasses, ...fields })];
  };
  const enemiesAura = (fields) => {
    v.auras = [...(v.auras || []), aura({ to: 'enemies', area: at(ab, 'aare', lv), buff: buffOf(ab, lv), ability: id, level: lv,
      air: T.list.includes('air') || !T.list.includes('ground'), ground: T.list.includes('ground') || !T.list.includes('air'), ...fields })];
  };
  switch (k) {
    case 'AOcr': case 'ACct':
      v.crit = { chance: at(ab, 'Ocr1', lv), mult: at(ab, 'Ocr2', lv) }; return;
    case 'AHbh': case 'ACbh': case 'ANb2':
      v.bashHit = { chance: at(ab, 'Hbh1', lv), mult: at(ab, 'Hbh2', lv) || 0, dmg: at(ab, 'Hbh3', lv) || 0, stun: at(ab, 'adur', lv),
        classes: T.classes, notClasses: T.notClasses }; return;
    case 'Aspo':
      v.poison = { dps: at(ab, 'Spo1', lv) || 0, slow: (at(ab, 'Spo2', lv) || 0) * 100, dur: at(ab, 'adur', lv), buff: buffOf(ab, lv), skip: T.notClasses }; return;
    case 'Aven': case 'ACvs':
      v.poison = { dps: at(ab, 'Poi1', lv) || 0, slow: (at(ab, 'Poi3', lv) || 0) * 100, dur: at(ab, 'adur', lv), buff: buffOf(ab, lv), skip: T.notClasses }; return;
    case 'Afra': case 'Afrb':
      v.frost = { dur: at(ab, 'adur', lv), buff: buffOf(ab, lv), level: lv }; return;
    case 'AIcb':
      v.armorDebuff = { armor: at(ab, 'Iarp', lv), dur: at(ab, 'adur', lv), buff: buffOf(ab, lv), level: lv }; return;
    case 'Apig': case 'ANpi': case 'AEim':
      v.immolation = { dps: at(ab, 'Eim1', lv), range: at(ab, 'aare', lv) }; return;
    case 'AEar': case 'ACat':
      towersAura({ dmgPct: at(ab, 'Ear1', lv) }); return;
    case 'ACac': case 'AOac': case 'AIcd':
      // Ear4 (the "flat bonus" flag) 1: Cac1 is damage points; otherwise a share of the attack's damage
      towersAura(at(ab, 'Ear4', lv) === 1 ? { dmg: at(ab, 'Cac1', lv) } : { dmgPct: at(ab, 'Cac1', lv) }); return;
    case 'ACav': case 'AHad':
      if (!T.enemies) return;   // a friendly armour aura: the towers' armour matters to nothing here
      // Had2 (the "percent bonus" flag) 1: Had1 is a share of the creep's armour
      enemiesAura(at(ab, 'Had2', lv) === 1 ? { armorPct: at(ab, 'Had1', lv) } : { armor: at(ab, 'Had1', lv) }); return;
    case 'AOae': case 'SCae':
      if (T.enemies) enemiesAura({ move: at(ab, 'Oae1', lv) || 0 });
      else towersAura({ atkSpeed: at(ab, 'Oae2', lv) || 0 });
      return;
    case 'AUau':
      if (T.enemies) enemiesAura({ move: at(ab, 'Uau1', lv) || 0, regen: at(ab, 'Uau2', lv) || 0 });
      return;
    case 'AHab': {
      const x = at(ab, 'Hab1', lv), regen = v.mana ? v.mana.regen : 0;
      towersAura({ manaRegen: at(ab, 'Hab2', lv) === 1 ? x * regen : x }); return;
    }
    case 'AHfa': case 'ACsa':
      if (!AUTOCAST_ON) return;
      v.arrows = { mana: at(ab, 'amcs', lv) || 0, dmg: at(ab, 'Hfa1', lv) || 0, slow: undefined }; return;
    case 'ANfa': case 'ACcw':
      if (!AUTOCAST_ON) return;
      v.arrows = { mana: at(ab, 'amcs', lv) || 0, dmg: at(ab, 'Hca1', lv) || 0,
        slow: { pct: (at(ab, 'Hca2', lv) || 0) * 100, dur: at(ab, 'adur', lv), buff: buffOf(ab, lv), level: lv } }; return;
    case 'Afbk':
      v.feedback = { mana: at(ab, 'fbk1', lv) || 0, ratio: at(ab, 'fbk2', lv) ?? 1 }; return;
    case 'Aroc':
      // Barrage: Efk3 more targets than WC3 counts (the tooltip's "Extra enemies attacked"), Efk1 damage each (as Gem TD)
      v.multishot = { extra: (at(ab, 'Efk3', lv) || 0) + 1, damage: at(ab, 'Efk1', lv), area: at(ab, 'aare', lv), maxTotal: at(ab, 'Efk2', lv) }; return;
    case 'Ainf':
      if (!AUTOCAST_ON) return;
      v.spells = [...(v.spells || []), { id, on: 'auto', target: T.self ? 'allyOrSelf' : 'ally', mana: at(ab, 'amcs', lv) || 0, cooldown: at(ab, 'acdn', lv) || 0,
        range: at(ab, 'Inf3', lv), buff: buffOf(ab, lv), notClasses: T.notClasses, air: undefined, ground: undefined, chance: undefined,
        effect: { kind: 'buff', buff: buffOf(ab, lv), dur: at(ab, 'adur', lv), level: lv, dmgPct: at(ab, 'Inf1', lv) || 0 } }];
      return;
    case 'AEsh': case 'ACss': {
      if (hooked !== k && hooked !== ab.base) return;   // only the attack hook casts it
      const every = at(ab, 'acas', lv), dur = at(ab, 'adur', lv);
      v.spells = [...(v.spells || []), { id, on: 'attack', target: 'enemy', mana: at(ab, 'amcs', lv) || 0, cooldown: at(ab, 'acdn', lv) || 0,
        range: at(ab, 'aran', lv), buff: buffOf(ab, lv), notClasses: undefined, air: undefined, ground: undefined, chance: undefined,
        effect: { kind: 'damage', amount: at(ab, 'Esh5', lv) || 0, attackType: undefined,
          poison: { dps: (at(ab, 'Esh1', lv) || 0) / every, slow: (at(ab, 'Esh2', lv) || 0) * 100, dur, buff: buffOf(ab, lv) } } }];
      return;
    }
    case 'AOcl': {
      if (hooked !== k && hooked !== ab.base) return;
      // Ocl2 is WC3's "Number of Targets", the primary target included (listed as assumed in adaptTower)
      v.spells = [...(v.spells || []), { id, on: 'attack', target: 'enemy', mana: at(ab, 'amcs', lv) || 0, cooldown: at(ab, 'acdn', lv) || 0,
        range: at(ab, 'aran', lv), buff: buffOf(ab, lv), notClasses: undefined, air: undefined, ground: undefined, chance: undefined,
        effect: { kind: 'chain', amount: at(ab, 'Ocl1', lv), targets: at(ab, 'Ocl2', lv), loss: at(ab, 'Ocl3', lv), range: at(ab, 'aare', lv) } }];
      return;
    }
    default:
      throw new Error('ttw_defs: ability ' + id + ' (' + k + ', ' + ab.mechanic + ') is not adapted');
  }
}
// The mechanics that do nothing by themselves (an icon, the map's machinery, a research's icon) and the builder's own
// Expose Weakness (A0EW: the builder is no unit on our field; docs/SPEC-ttw.md, Adaptations).
const INERT_MECHANICS = new Set(['info', 'system', 'research', 'detection', 'spell-dummy']);
const SKIPPED_ABILITIES = new Set(['A082', 'Avul', 'At3c', 'A04I', 'A0EW']);

// The value of a research effect at level lv: base + mod x (lv - 1) (a blank base or mod is 0).
const effectAt = (e, lv) => (e.base ?? 0) + (e.mod ?? 0) * (lv - 1);
export function adaptTower(raw) {
  const ab = raw.abilities || [];
  const def = {
    id: raw.id, key: nsKey(NS, raw.id), name: raw.name, race: raw.race, role: raw.role,
    cost: raw.cost.gold, lumber: raw.cost.lumber || 0, food: raw.cost.food || 0, foodMade: raw.foodMade || 0,
    buildTime: raw.buildTime, buildLimit: raw.registered && raw.registered.buildLimit > 0 ? raw.registered.buildLimit : null,
    sellValue: raw.sellValue, registeredCost: raw.registered ? raw.registered.cost : raw.cost.gold,
    hp: raw.hp, armor: raw.armor, armorType: raw.armorType, abilities: ab.slice(), classes: (raw.classes || []).slice(),
    sellable: ab.includes('A082'), avul: ab.includes('Avul'), explosionImmune: ab.includes('A04I'), population: ab.includes('At3c'),
    researches: (raw.researchesUsed || []).slice(), upgrades: (raw.upgrades || []).slice(), requires: (raw.requires || []).slice(),
    how: (raw.how || []).slice(), from: (raw.from || []).slice(),
    mana: raw.mana && raw.mana.max ? { max: raw.mana.max, start: raw.mana.start ?? 0, regen: raw.mana.regen || 0 } : undefined,
  };
  const assumed = [];
  for (const a of raw.assumed || []) assume(assumed, raw.id, 'unit field ' + a.field, a.value, a.from);
  const weapons = raw.attacks || [];
  if (!weapons.length) def.noAttack = true;
  else {
    if (weapons.length > 2) throw new Error('ttw_defs: ' + raw.id + ' has more than two weapons');
    Object.assign(def, weaponFields(raw, weapons[0]));
    if (weapons[0].enabledBy) throw new Error('ttw_defs: ' + raw.id + ' has a first weapon a research switches on');
    if (weapons[1]) {
      // the second weapon a research switches on replaces the first (renw base 2; the generator's replacesWeapon1)
      if (!weapons[1].enabledBy || !weapons[1].replacesWeapon1) throw new Error('ttw_defs: ' + raw.id + ': a second weapon that does not replace the first');
      def.weapon2 = { ...weaponFields(raw, weapons[1]), enabledBy: weapons[1].enabledBy };
    }
  }
  // what changes the def with the player's tech: the abilities (their requirements and the researches raising their
  // level), the researches' range and damage effects, the second weapon's research
  const specs = [], keys = new Set();
  const hook = raw.registered && raw.registered.hooks ? HOOK_ORDERS[raw.registered.hooks.attack] : undefined;
  for (const aid of ab) {
    const A = RACE_ABILITIES[aid];
    if (!A || SKIPPED_ABILITIES.has(aid) || INERT_MECHANICS.has(A.mechanic)) continue;
    for (const a of A.assumed || []) assume(assumed, raw.id, 'ability ' + aid + ' ' + a.field, a.value, a.from);
    // Chain Lightning's Number of Targets (Ocl2) counts the primary target (WC3 engine knowledge); a tooltip that says
    // "bounces up to N times" for Ocl2 N is the author's wording, not what the game plays
    if ((A.code || A.base) === 'AOcl' && A.data.Ocl2) assume(assumed, raw.id, 'ability ' + aid + ' Ocl2 (number of targets, the primary one included)',
      A.data.Ocl2, 'WC3 engine knowledge: Chain Lightning\'s Number of Targets counts the first target; the tooltip reads ' + JSON.stringify(A.tooltip || ''));
    const levelBy = [];
    for (const rid of A.raisedBy || []) {
      const R = TTW_RESEARCHES[rid];
      for (const e of R.effects) if (e.effect === 'rlev' && e.code === aid) levelBy.push({ id: rid, e });
    }
    // the levels a research can raise it to: its own count (alev, else the stock count), or the levels the map fills
    // when no stock row gives the count (A01V: three levels of data, raised twice by R00W)
    const levels = Math.max(A.levels || 1, A.dataLevels || 1);
    if (levelBy.length && levels > (A.levels || 1)) assume(assumed, raw.id, 'ability ' + aid + ' level count', levels,
      'the levels the map fills (no stock row gives the base\'s count; the alev field is blank)');
    specs.push({ ab: A, requires: (A.requires || []).slice(), levelBy, levels });
    for (const k of A.requires || []) keys.add(k);
    for (const l of levelBy) keys.add(l.id);
  }
  const fx = [];
  for (const rid of Object.keys(TTW_RESEARCHES)) {
    const R = TTW_RESEARCHES[rid];
    if (!R.affects.includes(raw.id)) continue;
    for (const e of R.effects) if (e.effect === 'ratr' || e.effect === 'ratt') {
      fx.push({ id: rid, effect: e.effect, e });
      keys.add(rid);
      if (e.effect === 'ratt') assume(assumed, raw.id, 'research ' + rid + ' attack damage bonus (ratt)', 'base damage x ' + effectAt(e, 1) + (e.mod ? ' + ' + e.mod + ' a level' : ''),
        'WC3\'s Attack Damage Bonus (%): a share of the base damage (ua1b) per level, as the map\'s tooltips for fractional values show (R02E 0.11: 5 / 15 / 45 a level by tier; R02C 0.3: Guardsmen +3; R02I 0.5: +75 / +750); flat bonuses are ratx');
    }
  }
  if (def.weapon2) keys.add(def.weapon2.enabledBy);
  def.techKeys = [...keys].sort();
  def.specs = specs;
  def.researchFx = fx;
  if (assumed.length) def.assumed = assumed;
  return def;
}

// ---------------------------------------------------------------------------------------------- tables
// Every def of a table has the same fields in the same order (undefined where it lacks one): one object shape, so the
// engine's hot loops never meet a new def shape late in a game and recompile (a 10 ms tick).
function uniform(defs, extra = []) {
  const keys = [];
  for (const d of defs) for (const k of Object.keys(d)) if (!keys.includes(k)) keys.push(k);
  for (const k of extra) if (!keys.includes(k)) keys.push(k);
  return defs.map(d => { const o = {}; for (const k of keys) o[k] = d[k]; return o; });
}
function table(list, fn, extra) {
  const out = {};
  for (const d of uniform(list.map(fn), extra)) out[d.key] = Object.freeze(d);
  return Object.freeze(out);
}
// (the training shrines' units are not in ALL_CREEPS: the common weapon values above are those of the normal game's units)
export const TTW_CREEP_DEFS = table([...Object.values(TTW_CREEPS), ...Object.values(TTW_BOSSES), ...Object.values(TTW_SPAWNED),
  ...Object.values(TTW_TRAINING)], adaptCreep);
// The races whose towers are adapted: batch 1 (docs/ttw-races.md).
export const TTW_READY_RACES = Object.freeze(TTW_BATCHES[1].slice());
const readyUnits = [];
for (const r of TTW_READY_RACES) for (const id of TTW_RACES[r].units) readyUnits.push(TTW_RACE_UNITS[id]);
const L = TTW_RULES.leavers;
const BLOCK = {
  id: L.towersBecome, key: nsKey(NS, L.towersBecome), name: 'Tower Replacement', noAttack: true, cost: L.blockValue,
  sellValue: L.blockValue, registeredCost: L.blockValue, food: 0, foodMade: 0, sellable: true, avul: false, block: true,
  techKeys: [], specs: [], researchFx: [],
};
// the fields a researched variant sets (src/field_mods.js): every def carries them
const VARIANT_FIELDS = ['crit', 'bashHit', 'poison', 'frost', 'armorDebuff', 'immolation', 'auras', 'arrows', 'feedback', 'multishot',
  'spells', 'noAttack', 'block', 'weapon2', 'mana', 'splash', 'missile', 'assumed'];
const towerTable = table([...readyUnits, null], (raw) => (raw ? adaptTower(raw) : BLOCK), VARIANT_FIELDS);
export const TTW_BLOCK_DEF = towerTable[BLOCK.key];
export const TTW_TOWER_DEFS = Object.freeze(Object.fromEntries(Object.entries(towerTable).filter(([k]) => k !== BLOCK.key)));
// assume() has listed the base defs' values already (each once); a value only a cached def carries is added here
for (const d of Object.values(TTW_TOWER_DEFS)) for (const a of d.assumed || []) if (!TTW_ASSUMED.includes(a)) TTW_ASSUMED.push(a);
Object.freeze(TTW_ASSUMED);

export const creepDef = (id) => TTW_CREEP_DEFS[nsKey(NS, id)] || null;
export const raceOf = (name) => (TTW_READY_RACES.includes(name) ? TTW_RACES[name] : null);
// The builder's food (TTW_START.food.byBuilder).
export const builderFood = (race) => TTW_START.food.byBuilder[race.builder] ?? 0;

// A tower def for a player's tech `have`: { <research id>: level, <unit id>: how many finished } (a research or a
// unit the map requires counts when above 0). The variant (cached) has the abilities whose requirements are met, at
// the level their rlev researches give, the researches' range (ratr) and damage (ratt: a share of the base damage), and
// the second weapon in place of the first once its research is done.
const VARIANTS = new Map();
export function towerDef(id, have = null) {
  const base = TTW_TOWER_DEFS[nsKey(NS, id)];
  if (!base) return null;
  const K = base.techKeys;
  let key = base.key;
  for (let i = 0; i < K.length; i++) key += (i ? ',' : '|') + ((have && have[K[i]]) || 0);
  let v = VARIANTS.get(key);
  if (v) return v;
  v = { ...base };
  const lv = (k) => (have && have[k]) || 0;
  if (base.weapon2 && lv(base.weapon2.enabledBy) > 0) { const { enabledBy, ...w } = base.weapon2; Object.assign(v, w); }
  const dmg0 = v.dmgBase;   // the base damage (ua1b) of the weapon in use: ratt's share is of it
  for (const x of base.researchFx) {
    const l = lv(x.id);
    if (l > 0 && x.effect === 'ratr') v.range += effectAt(x.e, l);
    if (l > 0 && x.effect === 'ratt') v.dmgBase += dmg0 * effectAt(x.e, l);
  }
  for (const s of base.specs) {
    if (!s.requires.every(k => lv(k) > 0)) continue;
    let level = 1;
    for (const b of s.levelBy) if (lv(b.id) > 0) level += effectAt(b.e, lv(b.id));
    level = Math.max(1, Math.min(s.levels, Math.round(level)));
    applyAbility(v, s.ab, level, HOOK_ORDERS[TTW_RACE_UNITS[id].registered?.hooks?.attack]);
  }
  v = Object.freeze(v);
  VARIANTS.set(key, v);
  return v;
}
// The tech keys a def depends on (for the match: what to recompute when a player's tech changes).
export const techKeysOf = (id) => (TTW_TOWER_DEFS[nsKey(NS, id)] || TTW_BLOCK_DEF).techKeys;
export function researchBonus(id, techs) {
  let atkSpeed = 0;
  if (techs) for (const rid of Object.keys(techs)) {
    const lv = techs[rid], R = TTW_RESEARCHES[rid];
    if (!(lv > 0) || !R || !R.affects.includes(id)) continue;
    for (const e of R.effects) if (e.effect === 'rats') atkSpeed += effectAt(e, lv);
  }
  return atkSpeed ? { atkSpeed } : null;
}
// A research's cost and time at level `lv` (1-based): base + perLevel x (lv - 1).
export function researchCost(rid, lv) {
  const R = TTW_RESEARCHES[rid];
  if (!R) return null;
  const at = (x) => x.base + (x.perLevel ?? 0) * (lv - 1);
  return { gold: at(R.gold), lumber: at(R.lumber), time: at(R.time), levels: R.levels, at: R.researchedAt.slice() };
}
