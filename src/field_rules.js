// The combat rules objects (src/field.js `rules`, with the src/field_mods.js layer switched on) of the maps that bring
// their own: every number comes from the map's generated data (src/data/gemtd.js, src/data/ttw.js), none is typed in.
// Line Tower Wars and Classic Defense keep field.js's DEFAULT_RULES (src/data/rules.js), without the layer.
//
//   new GridField({ ..., rules: GEMTD_FIELD_RULES })   a Gem TD field
//   fieldRulesFor('ttw')                                -> TTW_FIELD_RULES
import { DEFAULT_RULES } from './field.js?v=81e39cbc57a8';
import { GEMTD_DAMAGE, GEMTD_ARMOR, GEMTD_MISC, GEMTD_RULES } from './data/gemtd.js?v=81e39cbc57a8';
import { TTW_DAMAGE, TTW_ARMOR, TTW_CONSTANTS } from './data/ttw.js?v=81e39cbc57a8';

// The layer's fields from a map's gameplay constants ({ name: { value } }).
function fromConstants(K) {
  const v = (name) => {
    if (!K[name] || typeof K[name].value !== 'number') throw new Error('gameplay constant missing: ' + name);
    return K[name].value;
  };
  return {
    ext: true,
    spellsRow: true,                                  // spell damage uses the table's spells row (WC3 engine)
    minSpeed: v('MinUnitSpeed'), maxSpeed: v('MaxUnitSpeed'),
    frostMove: v('FrostMoveSpeedDecrease'), frostAttack: v('FrostAttackSpeedDecrease'),
    moveBonusesStack: !!v('MoveSpeedBonusesStack'),
    magicImmunesResist: !!v('MagicImmunesResistDamage'),
    defenseArmor: v('DefenseArmor'),                  // field.js armorFactor's 0.06 (checked by tools/field_test.mjs)
  };
}

// Gem TD Plus 1.6.14: its own damage table, speed limits 220-522, frost 20%, the script's stun immunity and the kill
// bonus of its burns (whose attack type is the JASS NORMAL: the spells row; whose damage type is universal, which WC3
// lets through magic immunity).
export const GEMTD_FIELD_RULES = Object.freeze({
  ...DEFAULT_RULES,
  damage: GEMTD_DAMAGE, armor: GEMTD_ARMOR,
  ...fromConstants(GEMTD_MISC.used),
  stunImmunity: GEMTD_RULES.stun.immunity,
  burnKillBonus: GEMTD_RULES.burnKillBonus,
  burnAttack: GEMTD_RULES.burnKillBonus.attack,
  burnUniversal: GEMTD_RULES.burnKillBonus.damageType === 'DAMAGE_TYPE_UNIVERSAL',
});

// Tropical Tower Wars v5.54d: its own damage table, speed limits 150-522, frost 40%. Its script has no stun of its own
// and no burns with a kill bonus.
export const TTW_FIELD_RULES = Object.freeze({
  ...DEFAULT_RULES,
  damage: TTW_DAMAGE, armor: TTW_ARMOR,
  ...fromConstants(TTW_CONSTANTS),
  // WC3 engine knowledge (assumed, docs/SPEC-ttw.md 17b and open question 16, unverified: to check before batch 2):
  // negative life regeneration never kills, it stops at 1 life.
  // The builders' Expose Weakness (A0EW, -500000 a second) cancels the Undefeatable's 500000 regeneration with it.
  regenFloor: 1,
});

// The rules of a rule set ('gemtd', 'ttw'; anything else: DEFAULT_RULES).
export function fieldRulesFor(set) {
  return set === 'gemtd' ? GEMTD_FIELD_RULES : set === 'ttw' ? TTW_FIELD_RULES : DEFAULT_RULES;
}
