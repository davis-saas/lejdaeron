// Gem TD's command card as data (docs/PLAN-maps.md, Phase 5): which buttons the console shows for what is selected,
// with no DOM, so tools/gemtd_test.mjs can check that the choice buttons are the match's own gemActions. The console
// (src/client/gemtd_hud.js) draws the cells and runs them; every refusal text is the match's (its whyNot* answers).
//
//   gemCard(world, me, view) -> 12 cells (in the grid Q W E R / A S D F / Z X C V), each null or
//     { id, key (the map's own hotkey for the button, MAP_KEYS; else the cell's grid key while no other button of the
//     card has it), title, lines: [text], def (its icon), glyph, badge, cost, lumber, mana, why, poor, off, on,
//       op (the session command it sends) | local (what the screen does itself: 'place', 'swap', 'teleport', 'cancel',
//       'tab', 'ecKinds', 'ecSlates', 'ecBack', 'recipes') }
//   view: { sel: { slot, o } | null, placing: def | null, aim: { kind: 'swap' | 'teleport', tower } | null,
//           tab: 'miner' | 'mine', ecMenu: null | 'kinds' | 'slates' }
//     group: [my towers of the selection's active type, the lead first] for many selected (src/client/group.js): the card
//     has Remove for rocks and the upgrade for specials, cells with count, ops: [session commands] and order (LtwMode.groupOrder)
// The Miner's card (nothing of mine selected): Place Random Gem, Swap, and in the map's windows its -maze and -extra
// switches; -air and the recipes. The Mine's card: Gem Quality research, Extra Chance and its targets, the Extra Chance
// information.
// A tower of mine: a placed gem's choice (Keep, Downgrade, Combine x2 / x3 / x4, the one-hit special, Keep Slate, Keep
// Slate Combination), Remove on a rock, a special's upgrade, Combine Special, a slate's Teleport, Swap.
import { GEMTD_RULES, GEMTD_QUALITIES, GEMTD_ABILITIES, GEMTD_TOWERS, GEMTD_RANDOM_GEM, GEMTD_ROCK } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS, GEMTD_RANDOM_GEM_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { towerDef } from '../gemtd/field.js?v=699a447cb7ee';
import { mazeOpen, extraOpen } from '../gemtd/match.js?v=699a447cb7ee';
import { EXTRA_TARGETS, extraCost, isSlate, COLLECT_RECIPE } from '../gemtd/specials.js?v=699a447cb7ee';
import { short } from './common.js?v=699a447cb7ee';
import { plan, priceLines } from './group.js?v=699a447cb7ee';

const R = GEMTD_RULES;
export const CARD_KEYS = ['Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F', 'Z', 'X', 'C', 'V'];
export const CANCEL_AT = 11;
// The map's own hotkeys (its buttons' ahky, the Random Gem's and the upgrades' uhot, Gem Quality's ghk1), by the
// card's button id; a button the map gives no key keeps its grid key.
const AK = (id) => { const k = id && GEMTD_ABILITIES[id] && GEMTD_ABILITIES[id].hotkey; return k && k.trim() ? k.trim().toUpperCase() : null; };
const C = R.choice;
export const MAP_KEYS = Object.freeze({
  place: GEMTD_RANDOM_GEM.hotkey || null, swap: AK(R.swap.first), swapTower: AK(R.swap.first),
  keep: AK(R.buttons.keep), downgrade: AK(R.downgrade.ability), x2: AK(C.combine.x2.ability), x3: AK(C.combine.x3.ability), x4: AK(C.combine.x4.ability),
  special: AK(C.oneHit.ability), keepSlate: AK(C.keepSlate.ability), keepSlateCombination: AK(C.keepSlateCombination.ability),
  remove: AK(GEMTD_ROCK.remove.ability), combineSpecial: AK(R.collectedSpecial.ability), teleport: AK(R.slates.teleport.ability),
  research: R.quality.research.hotkey || null, ecKinds: AK(R.buttons.extraChance.kind), ecSlates: AK(R.buttons.extraChance.slate),
  ecCancel: AK(R.buttons.extraChance.cancel), ecInfo: AK(R.buttons.extraChance.info),
});
const upgradeKey = (to) => (GEMTD_TOWERS[to.id] && GEMTD_TOWERS[to.id].hotkey ? GEMTD_TOWERS[to.id].hotkey.trim().toUpperCase() || null : null);
// a button's tooltip text in the map (GEMTD_ABILITIES' tip), as lines
const tipLines = (id) => ((GEMTD_ABILITIES[id] && GEMTD_ABILITIES[id].tip) || '').split('\n').map(l => l.trim()).filter(Boolean);
// The choice's buttons in their cells (the map's own order: Keep, Downgrade, Combine, the special, the slates).
export const CHOICE_AT = { keep: 0, downgrade: 1, x2: 2, x3: 3, x4: 4, special: 5, keepSlate: 6, keepSlateCombination: 7 };
const CHOICE_TITLE = { keep: 'Keep', downgrade: 'Downgrade', x2: 'Combine ×2', x3: 'Combine ×3', x4: 'Combine ×4', special: 'Combine Special',
  keepSlate: 'Keep Slate', keepSlateCombination: 'Keep Slate Combination' };
const CHOICE_BADGE = { keep: '', downgrade: '−1', x2: '×2', x3: '×3', x4: '×4', special: '★', keepSlate: 'S', keepSlateCombination: 'S+' };
const SWAP_COST = GEMTD_ABILITIES[R.swap.first].perLevel[0].amcs;   // the Swap's mana (as src/gemtd/field.js)
const POOR = new Set(['Not enough gold.', 'Not enough lumber.', 'Not enough mana.']);

function cell(c) {
  c.poor = POOR.has(c.why);
  c.off = !!c.why && !c.poor;
  return c;
}
// The map's windows for -maze (the countdown, or level 1's build phase before a gem is done) and -extra (level 1 until
// a gem is done: the countdown, the build phase, the choice), as src/gemtd/match.js chat answers them.
export const mazeNow = (w, slot) => mazeOpen(w.players[slot], w.fields[slot]);
export const extraNow = (w, slot) => extraOpen(w.players[slot], w.fields[slot]);
// The map's attack types by their in-game names.
export const ATTACK_NAME = { normal: 'Normal', pierce: 'Piercing', siege: 'Siege', magic: 'Magic', chaos: 'Chaos', spells: 'Spells', hero: 'Hero' };
// Why the Miner can't place a gem now, or null (the field's own answer for a tile comes when it is picked).
export function whyNotPlaceNow(w, slot) {
  const p = w.players[slot];
  if (p.lost) return 'You have lost.';
  if (p.finished) return 'You have finished the last level.';
  if (p.stage === 'countdown') return `The game starts in ${Math.ceil(w.prepLeft - 1e-9)} seconds.`;
  if (p.stage !== 'build' || p.lumber < GEMTD_RANDOM_GEM_DEF.lumberCost) return 'Not enough lumber.';
  return null;
}
const pct = (x) => Math.round(x * 100) + '%';
// The map's rules for the Swap, the Teleport and Extra Chance's bonus (its GSAA, A02J and GMIB tooltips), in our words.
const SWAP_LINE = `Any two of your towers or rocks trade places: mark one, then the other. Unless the second is picked within ${R.swap.window} seconds, the Swap resets.`;
const TELEPORT_LINES = ['Moves the slate to another spot of your field. Once per slate.',
  'A basic slate cannot sit on a like basic slate or on the combination it makes; a combination slate cannot sit on a like combination or on either basic slate of its recipe.'];
const B = R.extraChance.bonus;
export const EXTRA_INFO = [
  'The ranking\'s title shows your target: white while one is set, grey for the previous one when none is.',
  'Two classes of target: Perfects (a gem kind) and slates.',
  `The bonus starts at 0x and grows by ${B.perRoundSameClass}x (up to ${B.max}x) only when the new target is of the same class as the previous one.`,
  `A round without a target lowers it by ${B.roundWithoutTarget.decay}x.`,
  `Hitting the target lowers it by ${B.afterHit.cost}x; below 0x, the target and the bonus are cleared.`,
];
const lumberEach = () => `${GEMTD_RANDOM_GEM_DEF.lumberCost === 1 ? 'one' : GEMTD_RANDOM_GEM_DEF.lumberCost} lumber each`;
// A tower's lines for a tooltip or the info panel: damage, speed, range, what it hits, what it does.
export function towerLines(d) {
  if (!d || d.class === 'random') return ['Becomes a gem drawn from your Gem Quality odds when it is done.'];
  if (d.rock) return ['Blocks the creeps. Remove takes it away for free.'];
  const out = [];
  if (!d.noAttack && !d.triggered) {
    const lo = d.dmgBase + d.dice, hi = d.dmgBase + d.dice * d.sides;
    out.push(`Damage ${lo}${hi !== lo ? '–' + hi : ''} ${ATTACK_NAME[d.attackType] || d.attackType || ''}, every ${d.cooldown}s, range ${d.range}`);
  } else if (d.triggered) out.push(`Range ${d.range}: its attack only triggers its abilities`);
  out.push(d.targetsAir && d.targetsGround ? 'Hits ground and air' : d.targetsAir ? 'Hits air only' : 'Hits ground only');
  const fx = [];
  if (d.crit) fx.push(`${d.crit.chance}% critical ×${d.crit.mult}`);
  if (d.multishot) fx.push(`multishot: ${d.multishot.extra} more targets within ${d.multishot.area}`);
  if (d.splash) fx.push(`splash: full within ${d.splash.full}, ${Math.round(d.splash.mediumFactor * 100)}% within ${d.splash.medium}, ${Math.round(d.splash.smallFactor * 100)}% within ${d.splash.small}`);
  if (d.bounce) fx.push(`bouncing within ${d.bounce.range}`);
  if (d.frost) fx.push(`frost slow, ${d.frost.dur}s`);
  if (d.poison) fx.push(`poison ${d.poison.dps}/s, ${d.poison.slow}% slow, ${d.poison.dur}s`);
  if (d.armorDebuff) fx.push(`−${d.armorDebuff.armor} armor, ${d.armorDebuff.dur}s`);
  if (d.auras) for (const a of d.auras) fx.push(auraText(a));
  if (d.burns) for (const b of d.burns) fx.push(`burns ${+(b.damage / b.period).toFixed(1)}/s within ${b.radius}`);
  if (d.bespoke) fx.push(...new Set(d.bespoke.map(b => b.mechanic.replace(/ attack$/, ''))));
  if (fx.length) out.push(fx.join(', '));
  if (d.nonBlocking) out.push('Creeps walk over it.');
  return out;
}
// An aura in a few words: what it does, to whom, how far.
function auraText(a) {
  const what = [a.armor ? `${a.armor > 0 ? '+' : ''}${a.armor} armor` : '', a.atkSpeed ? `+${Math.round(a.atkSpeed * 100)}% attack speed` : '',
    a.move ? `${Math.round(a.move * 100)}% move speed` : '', a.dmgPct ? `+${Math.round(a.dmgPct * 100)}% damage` : ''].filter(Boolean).join(', ') || 'aura';
  return `aura: ${what} to ${a.to === 'towers' ? 'gems' : a.to} within ${a.area}`;
}
// The 13 specials and their parts, for the recipe help: [{ name, parts: [names] }].
export const RECIPES = Object.values(GEMTD_TOWER_DEFS).filter(d => d.class === 'special' && d.recipe)
  .map(d => ({ id: d.id, name: d.name, parts: d.recipe.parts.map(p => (towerDef(p) ? towerDef(p).name : p)) }));
// Gem Quality: the odds of each quality at research level q (GEMTD_RULES.quality.weights), as percentages.
export function qualityOdds(q) {
  const W = R.quality.weights[q] || [], total = W.reduce((s, x) => s + x, 0) || 1;
  return GEMTD_QUALITIES.map((name, i) => ({ name, pct: (W[i] || 0) * 100 / total })).filter(x => x.pct > 0);
}
// p.quality counts the researches done (0 to R.quality.research.levels); the map names the levels from 'Gem Quality I'
// (none done) to its last levelName. qualityName gives the full name, qualityNumeral its numeral alone (for short
// fields: the top bar, the ranking and the result screen), so every place shows the same level.
export const qualityName = (q) => (q > 0 ? R.quality.research.levelNames[q - 1] : 'Gem Quality I');
export const qualityNumeral = (q) => qualityName(q).replace(/^Gem Quality /, '');
// the Mine's Extra Chance buttons appear at this level (GEMTD_RULES.extraChance.requires.level researches)
export const EXTRA_CHANCE_QUALITY = qualityName(R.extraChance.requires.level);

// Each cell's key: the map's own first (the first button with it wins), then its grid key while no other button of the
// card has that key.
function keys(list) {
  const used = new Set();
  for (const c of list) if (c && c.mapKey && !used.has(c.mapKey)) { c.key = c.mapKey; used.add(c.key); }
  list.forEach((c, i) => { if (c && !c.key) { c.key = used.has(CARD_KEYS[i]) ? '' : CARD_KEYS[i]; used.add(c.key); } });
  for (const c of list) if (c) delete c.mapKey;
  return list;
}
export function gemCard(w, me, view) { return keys(buildCard(w, me, view)); }
function buildCard(w, me, view) {
  const list = new Array(12).fill(null), p = w.players[me], f = w.fields[me];
  if (!p || !f) return list;
  const out = p.lost || p.left || w.phase === 'over';
  const put = (i, c, mapKey = MAP_KEYS[c.id] ?? null) => { c.key = ''; c.mapKey = mapKey; list[i] = cell(c); };
  const cancel = (title, lines, local = 'cancel', op = undefined) => put(CANCEL_AT, { id: 'cancel', glyph: 'cancel', title, lines, local: op ? undefined : local, op });
  // placing a Random Gem, teleporting a slate
  if (view.placing) {
    if (view.aim && view.aim.kind === 'teleport') { cancel('Cancel', ['Keep the slate where it is.']); return list; }
    put(0, { id: 'place', def: GEMTD_RANDOM_GEM_DEF, title: 'Place Random Gem', lines: [`${p.lumber} left this round.`], lumber: GEMTD_RANDOM_GEM_DEF.lumberCost, on: true,
      why: whyNotPlaceNow(w, me), local: 'place' });
    cancel('Cancel', ['Stop placing gems.']);
    return list;
  }
  if (out) return list;
  const sel = view.sel && view.sel.slot === me && view.sel.o && view.sel.o.def && view.sel.o.def.class && !view.sel.o.removed ? view.sel.o : null;
  if (view.aim && view.aim.kind === 'swap') {
    cancel(f.swapFirst ? 'Cancel the Swap' : 'Cancel', [f.swapFirst ? 'Gives the Miner its mana back.' : 'Stop picking towers to swap.'],
      f.swapFirst ? 'swapCancel' : 'cancel');
    return list;
  }
  if (sel && view.group) return groupCard(w, me, view.group, put, list);
  if (sel) return towerCard(w, me, sel, put, cancel, list);
  if (view.ecMenu) {
    const ids = view.ecMenu === 'slates' ? EXTRA_TARGETS.slates : EXTRA_TARGETS.kinds;
    const info = tipLines(view.ecMenu === 'slates' ? R.buttons.extraChance.slate : R.buttons.extraChance.kind);
    ids.forEach((id, i) => {
      const d = towerDef(id), on = !!(p.ec && p.ec.target === id), n = f.extraBonus(id);
      put(i, { id: 'ec:' + id, def: d, title: `Extra Chance: ${d.name}`, cost: on ? undefined : extraCost(id), on, badge: `${n}x`,
        lines: [on ? `Your target this round, bonus ${n}x.` : `Target ${d.name}, bonus ${n}x.`, ...info],
        why: on ? null : f.whyNotExtra(id), op: { type: 'extraChance', target: id } });
    });
    cancel('Back', ['Back to the Mine.'], 'ecBack');
    return list;
  }
  if (view.tab === 'mine') {
    const cost = w.researchCost(me), rs = p.research;
    put(0, { id: 'research', glyph: 'research', title: cost === null ? 'Gem Quality (done)' : `Research ${qualityName(p.quality + 1)}`, cost: cost ?? undefined, on: !!rs,
      lines: cost === null ? [] : [`Better odds for every Random Gem: ${qualityOdds(p.quality + 1).map(o => `${o.name} ${pct(o.pct / 100)}`).join(', ')}.`],
      why: rs ? 'The Mine is already researching.' : w.whyNotResearch(me), op: { type: 'research' } });
    const ecWhy = !p.extra ? 'Extra Chance is off.' : p.quality < R.extraChance.requires.level ? `Extra Chance needs ${EXTRA_CHANCE_QUALITY}.` : null;
    put(1, { id: 'ecKinds', glyph: 'extra', title: 'Extra Chance: gems', lines: [`For ${R.extraChance.cost.kind} gold, your next ${R.gemsPerRound} gems are more likely to be the chosen kind, in every quality, up to its Perfect.`], why: ecWhy, local: 'ecKinds' });
    put(2, { id: 'ecSlates', glyph: 'extraSlate', title: 'Extra Chance: slates', lines: [`For ${R.extraChance.cost.slate} gold, your next ${R.gemsPerRound} gems are more likely to be the Normal and Flawed pieces of the chosen base slate and of its partner in a combination.`], why: ecWhy, local: 'ecSlates' });
    if (p.ec) put(3, { id: 'ecCancel', glyph: 'cancel', title: 'Cancel Extra Chance', lines: [`Your target: ${towerDef(p.ec.target).name} (${p.ec.bonus}x). Clears it and gives its gold back.`], why: null, op: { type: 'extraCancel' } });
    if (p.extra) put(4, { id: 'ecInfo', glyph: 'info', title: 'Extra Chance: how the bonus works', lines: EXTRA_INFO, why: null, local: 'ecInfo' });
    return list;
  }
  // the Miner
  put(0, { id: 'place', def: GEMTD_RANDOM_GEM_DEF, title: 'Place Random Gem', lumber: GEMTD_RANDOM_GEM_DEF.lumberCost, badge: p.stage === 'build' ? String(p.lumber) : '',
    lines: [`Places one of the round's ${R.gemsPerRound} gems on your field (${lumberEach()}). Leave the creeps a way through the checkpoints.`], why: whyNotPlaceNow(w, me), local: 'place' });
  put(1, { id: 'swap', glyph: 'swap', title: 'Swap', mana: SWAP_COST, lines: [SWAP_LINE, `Needs ${SWAP_COST} mana and uses all of it (the Miner gets ${R.swap.manaPerLevel} a level). Mana ${p.mana} / ${p.manaMax}.`],
    why: f.swapFirst ? null : p.mana < SWAP_COST ? 'Not enough mana.' : null, local: 'swap' });
  if (mazeNow(w, me)) put(4, { id: 'maze', glyph: 'maze', title: `Mazing: ${p.maze ? 'on' : 'off'} (-maze)`, on: p.maze, lines: ['-maze: with mazing off, the tiles along the creeps\' route stay free. Until the first gem of level 1 is done.'], op: { type: 'chat', text: '-maze' } });
  if (extraNow(w, me)) put(5, { id: 'extra', glyph: 'extra', title: `Extra Chance: ${p.extra ? 'on' : 'off'} (-extra)`, on: p.extra, lines: [`-extra: the Mine's Extra Chance from ${EXTRA_CHANCE_QUALITY}. Until the first gem of level 1 is done.`], op: { type: 'chat', text: '-extra' } });
  put(6, { id: 'air', glyph: 'air', title: 'Air levels (-air)', lines: ['Lists the levels whose creeps fly.'], op: { type: 'chat', text: '-air' } });
  put(8, { id: 'recipes', glyph: 'recipes', title: 'Recipes', lines: ['The specials and the gems that make them.'], local: 'recipes' });
  return list;
}

// Many towers of mine of one type: what makes sense for all of them at once. The rest is for one tower.
export const ONE_ONLY = 'Keep, Combine, Swap and Teleport are for one tower at a time: select just that one.';
function groupCard(w, me, all, put, list) {
  const f = w.fields[me], p = w.players[me], d = all[0].def, n = all.length;
  if (d.rock) {
    const q = plan(all, { why: (t) => f.whyNotRemove(t) });
    put(0, { id: 'remove', glyph: 'remove', title: `Remove ${q.go.length || n} rock${(q.go.length || n) === 1 ? '' : 's'}`, count: `×${q.able || n}`, lines: ['Takes the rocks away, for free.'], why: q.why,
      ops: q.go.map(t => ({ type: 'removeRock', tower: t.id })), order: { key: 'remove', verb: 'Removed', of: q.able } });
  }
  if (d.upgradesTo) {
    const to = towerDef(d.upgradesTo), q = plan(all, { why: (t) => f.whyNotUpgrade(t), price: () => ({ gold: to.upgradeCost }), pool: { gold: p.gold } });
    put(0, { id: 'upgrade', def: to, glyph: 'upgrade', title: `Upgrade to ${to.name}`, cost: to.upgradeCost, count: `×${q.able || n}`, why: q.why,
      lines: [`Takes ${to.upgradeTime}s; the kills stay.`, ...towerLines(to), ...priceLines(q, { gold: to.upgradeCost })],
      ops: q.go.map(t => ({ type: 'upgrade', tower: t.id })), order: { key: 'up:' + to.id, verb: 'Upgraded', of: q.able, short: q.short, follow: true } }, upgradeKey(to));
  }
  put(8, { id: 'oneOnly', glyph: 'info', title: 'One tower at a time', lines: [ONE_ONLY], local: 'none' });
  return list;
}
function towerCard(w, me, t, put, cancel, list) {
  const f = w.fields[me], p = w.players[me], d = t.def;
  if (d.class === 'random') {
    if (t.building > 0 && p.stage === 'build') cancel('Cancel', ['Takes the gem back: the lumber is yours again.'], null, { type: 'cancel', tower: t.id });
    return list;
  }
  const acts = w.gemActions(me, t.id);
  if (acts.length) {
    let free = 0;
    for (const a of acts) {
      let i = CHOICE_AT[a.id];
      if (i === undefined || list[i]) { while (list[free]) free++; i = free; }
      const r = GEMTD_TOWER_DEFS[a.result];
      put(i, { id: 'choose:' + a.id, kind: 'choose', action: a.id, def: r, badge: CHOICE_BADGE[a.id] ?? '', title: `${CHOICE_TITLE[a.id] || a.name}: ${r.name}`,
        lines: [a.id === 'keep' ? `Keeps the ${d.name}; your other gems of the round become rocks.` : `Turns the ${d.name} into ${r.name}; your other gems of the round become rocks.`, ...towerLines(r)],
        why: null, op: { type: 'choose', tower: t.id, action: a.id } }, MAP_KEYS[a.id] ?? null);
    }
    return list;
  }
  if (d.rock) {
    put(0, { id: 'remove', glyph: 'remove', title: 'Remove', lines: ['Takes the rock away, for free.'], why: f.whyNotRemove(t), op: { type: 'removeRock', tower: t.id } });
  }
  if (d.upgradesTo) {
    if (t.upgrade) cancel('Cancel upgrade', ['Gives the gold back.'], null, { type: 'cancelUpgrade', tower: t.id });
    else {
      const to = towerDef(d.upgradesTo);
      put(0, { id: 'upgrade', def: to, glyph: 'upgrade', badge: '↑', title: `Upgrade to ${to.name}`, cost: to.upgradeCost, lines: [`Takes ${to.upgradeTime}s; the kills stay.`, ...towerLines(to)],
        why: f.whyNotUpgrade(t), op: { type: 'upgrade', tower: t.id } }, upgradeKey(to));
    }
  }
  if (t.canCombine) {
    const rc = COLLECT_RECIPE.get(d.id), res = rc ? towerDef(rc.result) : null;
    put(1, { id: 'combineSpecial', glyph: 'combine', def: res || null, badge: '★', title: `Combine Special${res ? ': ' + res.name : ''}`, lines: ['Combines this piece with the other parts you kept; their kills add up.', ...(res ? towerLines(res) : [])],
      why: f.whyNotCombine(t), op: { type: 'combineSpecial', tower: t.id } });
  }
  if (isSlate(d)) {
    if (!t.teleported) put(0, { id: 'teleport', glyph: 'teleport', title: 'Teleport', lines: TELEPORT_LINES, why: t.held ? 'Your towers are held until the wave starts.' : null, local: 'teleport' });
    return list;
  }
  const swapWhy = f.swapFirst === t ? null : f.whyNotSwap(t);
  put(2, { id: 'swapTower', glyph: 'swap', title: f.swapFirst === t ? 'Cancel the Swap' : f.swapFirst ? 'Swap with the marked tower' : 'Swap', mana: f.swapFirst ? undefined : SWAP_COST,
    lines: [f.swapFirst ? 'The two trade places.' : `Marks this tower or rock; pick the other within ${R.swap.window} seconds or the Swap resets. Uses all the Miner's mana.`],
    why: swapWhy, op: { type: 'swap', tower: t.id } });
  return list;
}

// ---------------------------------------------------------------------------------------------------- the rank board
// The map's board formats: progress with one decimal, never 100.0 before the level is done (R2SW, then "99.9"); a time
// as h:mm:ss with two digits each (its ga); gold in full (short only past a million, where the column has no room).
export const boardPct = (x) => { let v = (Math.max(0, x) * 100).toFixed(1); if (+v >= 100) v = '99.9'; return v + '%'; };
const two = (n) => String(n).padStart(2, '0');
export const boardTime = (s) => { const t = Math.max(0, Math.floor(s)); return `${two(Math.floor(t / 3600))}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`; };
export const boardGold = (g) => (g >= 1e6 ? short(Math.floor(g)) : String(Math.floor(g)));
// A board row's progress cell: a finisher's total time, a loser's (or a leaver's) frozen progress and the map's ':-('.
export function progressText(b) {
  if (b.finished) return b.time !== null && b.time !== undefined ? boardTime(b.time) : '✓';
  if (b.lost) return boardPct(b.progress) + ' :-(';
  return boardPct(b.progress);
}
// The board's title for the viewer (the map's Xa): rank and level, then the Extra Chance target (white: this round's,
// grey: the previous one, with its bonus) or Off / N/A; once the viewer is done, the time (finished) or the damage.
export function boardTitle(w, me, rows, name = (id) => id) {
  const b = rows.find(r => r.slot === me), p = w.players[me];
  if (!b || !p) return null;
  const head = `Rank: ${b.place} — Level: ${b.level}`;
  if (b.finished) return { head, key: 'Time', value: b.time !== null && b.time !== undefined ? boardTime(b.time) : '–', grey: false };
  if (b.lost || b.left) return { head, key: 'Damage', value: String(Math.round(b.damage)), grey: false };
  const ec = p.ec || p.ecPrev;
  if (ec) return { head, key: 'Extra', value: `${name(ec.target)} (${ec.bonus}x)`, grey: !p.ec };
  return { head, key: 'Extra', value: p.extra ? 'N/A' : 'Off', grey: false };
}
