// Tropical Tower Wars' console as data (docs/PLAN-maps.md, Phase 10), with no DOM, so tools/ttw_test.mjs can check it
// against the match: the command card's cells, the scoreboard, the top bar's title and the mode line. The console
// (src/client/ttw_hud.js) draws them and runs the cells; every refusal text is the match's (its whyNot* answers, or the
// same tests in the same order where the match has no query).
//
//   ttwCard(m, slot, view) -> 12 cells (the grid Q W E R / A S D F / Z X C V), each null or
//     { id, key (the map's own hotkey: uhot, ahky, ghk1; else the cell's grid key while no other button has it), title,
//       lines: [text], def (the icon: a tower or creep def), race (a race's pick), glyph, badge, cost, lumber, why, poor,
//       off, on, op (the session command) | local ('place', 'pickScreen', 'keep', 'move', 'cancel') }
//   view: { tab: TTW_TABS id, sel: { o: tower } | null (the match's own tower object), placing: def | MOVE | null, keep }
//     (a teammate's tower whose owner shares control with you shows the owner's buttons, op.as: the owner);
//     group: [my towers of the selection's active type, the lead first] for many selected (src/client/group.js), asked:
//     'sell' while their Sell waits for its second click. Such a card's cells have count and, for an order to all of
//     them, ops: [session commands] with order: { key, verb, of, short, follow } (LtwMode.groupOrder)
//   ttwTabs(m), boardModel(m, slot), titleLine(m), nextRoundIn(m), modeLine(m, slot)
// The cells take the map's places: a button the map gives a hotkey sits on that key's cell (WC3's grid hotkeys are
// the buttons' places), the rest fill the free cells in the map's order.
import { TTW_RULES, TTW_SHRINES, TTW_MAP, TTW_ARMOR_NAMES } from '../data/ttw.js?v=699a447cb7ee';
import { TTW_RACE_UNITS, TTW_RACES, TTW_RESEARCHES, TTW_ABILITIES, TTW_SHOP_HOTKEYS } from '../data/ttw_races.js?v=699a447cb7ee';
import { TTW_READY_RACES, towerDef, creepDef, raceOf, researchCost } from '../data/ttw_defs.js?v=699a447cb7ee';
import { whyNotUpgrade, whyNotRequired, countOf, onShrine, swapOffer } from '../ttw/races.js?v=699a447cb7ee';
import { VAULT, EXPOSE } from '../ttw/vault.js?v=699a447cb7ee';
import { TPS } from '../match_base.js?v=699a447cb7ee';
import { plan, priceLines, towersText } from './group.js?v=699a447cb7ee';

const R = TTW_RULES, P = R.pick;
export const CARD_KEYS = ['Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F', 'Z', 'X', 'C', 'V'];
export const CANCEL_AT = 11;
export const KEEP_AT = 8;
// What the view "places" while the player picks where the builder goes (Expose Weakness centres on it: vault.js).
export const MOVE = Object.freeze({ id: 'move', name: 'Builder', move: true, range: EXPOSE.area, targetsGround: true, targetsAir: true });
// Codes of the mode line whose rules the match does not have yet (Mimic Towers: race batch 4): not offered.
const LATER_MODES = new Set(['mt']);
const SELL = 'A082';   // the towers' Sell ability (its hotkey is the map's)
const POOR = new Set(['Not enough gold.', 'Not enough lumber.', 'Not enough food.']);
const VAULT_ORDER = ['reveal', 'rain', 'torrent', 'serenity', 'sweep'];
const key1 = (k) => (typeof k === 'string' && k ? k.toUpperCase() : null);
const abilityKey = (id) => key1(TTW_ABILITIES[id] && TTW_ABILITIES[id].hotkey);
const unitKey = (id) => key1(TTW_RACE_UNITS[id] ? TTW_RACE_UNITS[id].hotkey : TTW_SHOP_HOTKEYS[id]);
// The tabs: the builder (the race pick before a race), the two shrines, the vault; training adds its own shrines.
export function ttwTabs(m) {
  const t = [{ id: 'builder', name: 'Builder', tip: 'Pick a race, then build its towers' },
    { id: 'creep', name: 'Shrine', tip: 'Send creeps from your shrine, upgrade it' },
    { id: 'boss', name: 'Boss Shrine', tip: 'Send bosses, upgrade the shrine' },
    { id: 'vault', name: 'Vault', tip: "The team's spells and the vault's researches" }];
  if (m.training) t.push({ id: 'tcreep', name: 'Training', tip: 'The training creep shrine' }, { id: 'tboss', name: 'Training Bosses', tip: 'The training boss shrine' });
  return t;
}
function cell(c) {
  c.poor = POOR.has(c.why);
  c.off = !!c.why && !c.poor;
  return c;
}
// Puts the cells on the grid: fixed cells (c.at) first, then each cell with a map key on that key's place if free, then
// the rest in order; a cell's key is its map key, else its place's key while no other cell has that key.
function grid(list) {
  const out = new Array(12).fill(null), used = new Set();
  for (const c of list) if (c.at !== undefined) { out[c.at] = c; }
  for (const c of list) {
    if (c.at !== undefined) continue;
    const i = CARD_KEYS.indexOf(c.mapKey);
    if (i >= 0 && !out[i]) { out[i] = c; c.at = i; }
  }
  for (const c of list) {
    if (c.at !== undefined) continue;
    const i = out.indexOf(null);
    if (i < 0) break;   // (no card of the map has more than 12 buttons)
    out[i] = c; c.at = i;
  }
  for (const c of out) if (c && c.mapKey && !used.has(c.mapKey)) { c.key = c.mapKey; used.add(c.key); }
  out.forEach((c, i) => { if (c && !c.key) { c.key = c.id === 'cancel' ? 'Esc' : c.id === 'cancelAll' ? '' : used.has(CARD_KEYS[i]) ? '' : CARD_KEYS[i]; used.add(c.key); } });
  for (const c of out) if (c) { delete c.mapKey; delete c.at; }
  return out;
}
export const count = (n, what) => `${n} ${what}${n === 1 ? '' : what.endsWith('ch') ? 'es' : 's'}`;
const secs = (ticks) => Math.max(0, Math.ceil(ticks / TPS - 1e-9));

// Why a research can't start now (the match's own tests, in its order), or null.
export function whyNotResearch(m, slot, id) {
  const p = m.players[slot], Rs = TTW_RESEARCHES[id];
  if (!Rs || !p.race || !raceOf(p.race).researches.includes(id)) return 'No such research.';
  const lv = (p.techs[id] || 0) + 1;
  if (lv > Rs.levels) return 'Already researched.';
  for (const k of Rs.requires || []) if (!(p.have[k] > 0)) return `Requires ${TTW_RESEARCHES[k] ? TTW_RESEARCHES[k].name : TTW_RACE_UNITS[k] ? TTW_RACE_UNITS[k].name : k}.`;
  const at = Rs.researchedAt.includes('h019') || m.towersOf(slot).some(t => !t.building && Rs.researchedAt.includes(t.def.id));
  if (!at) return 'You have no building that researches that.';
  if (p.research) return 'Already researching.';
  const cost = researchCost(id, lv);
  if (p.gold < cost.gold) return 'Not enough gold.';
  if (p.lumber < cost.lumber) return 'Not enough lumber.';
  return null;
}
// Why a shrine upgrade can't start now (as TtwMatch.upgradeShrine), or null.
export function whyNotShrine(m, slot, kind) {
  const p = m.players[slot], next = TTW_SHRINES[kind].levels[p.shrine[kind]];
  if (!next) return 'The shrine is at its last level.';
  if (p.upgrading[kind]) return 'The shrine is already upgrading.';
  for (const q of next.requires) if (m.round < q.round) return `Requires ${q.name}.`;
  if (p.gold < next.gold) return 'Not enough gold.';
  if (p.lumber < next.lumber) return 'Not enough lumber.';
  return null;
}
// Why a race can't be picked now (as src/ttw/races.js pick), or null.
export function whyNotPick(m, slot, race) {
  const p = m.players[slot];
  if (p.race) return 'You already have a builder.';
  if (!m.training && m.time + 1e-9 < P.from) return 'The races are not available yet.';
  if (!raceOf(race)) return 'That race is not available.';
  if (!onShrine(m, slot, race)) return p.shrineNone && !m.options.sameRace ? 'The shrines offer you no race.' : 'That race is taken.';
  if (p.gold < P.gold) return 'Not enough gold.';
  return null;
}
// The summoning shrines (TTW_RULES.pick.shrines) with the adapted races each sells, in the map's race order.
export function pickShrines() {
  return P.shrines.map(id => ({ id, name: shrineName(id), races: TTW_READY_RACES.filter(r => TTW_RACES[r].shrine.id === id) }));
}
function shrineName(id) { const r = Object.values(TTW_RACES).find(x => x.shrine.id === id); return r ? r.shrine.name : id; }
// A research's next level as a cell.
function researchCell(m, slot, id) {
  const p = m.players[slot], Rs = TTW_RESEARCHES[id], done = p.techs[id] || 0, lv = Math.min(done + 1, Rs.levels), cost = researchCost(id, lv);
  const busy = p.research && p.research.id === id;
  const title = Rs.levels > 1 ? `${Rs.name.replace(/\s*-?\s*\[Level \d+\]$/, '')} (level ${lv} of ${Rs.levels})` : Rs.name;
  return cell({ id: 'rs:' + id, mapKey: key1(Rs.hotkeys && Rs.hotkeys[lv - 1]), title, glyph: 'research', research: id,
    lines: [Rs.tooltip || '', `Researched in ${cost.time} s`].filter(Boolean), cost: busy || done >= Rs.levels ? undefined : cost.gold, lumber: busy || done >= Rs.levels ? 0 : cost.lumber || 0,
    badge: busy ? `${secs(p.research.doneAt - m.ticks)}s` : done >= Rs.levels ? '✓' : Rs.levels > 1 && done ? String(done) : '',
    on: busy, why: busy ? 'Already researching.' : whyNotResearch(m, slot, id), op: { type: 'research', id } });
}
function sendCell(m, slot, s) {
  const d = s.def, why = m.whyNotSend(slot, s.id);
  return cell({ id: 'send:' + s.id, mapKey: unitKey(s.id), title: `${d.name}`, def: d, cost: d.gold, lumber: d.limit,
    lines: [`+${d.income} income`, `${d.hp} hit points, armor ${d.armor} (${TTW_ARMOR_NAMES[d.armorType] || d.armorType}), speed ${d.speed}${d.flying ? ', air' : ''}`],
    badge: String(s.stock), why, op: { type: 'send', unit: s.id } });
}

// Whether slot's player may give orders to tower t: its owner, or a teammate who was given control (-share, or a leaver's
// blocks: src/ttw/trade.js).
export function commands(m, slot, t) {
  const o = m.players[t.owner];
  return t.owner === slot || !!(o && o.team === m.players[slot].team && o.control.has(slot));
}
export function ttwCard(m, slot, view) {
  const p = m.players[slot];
  if (!p) return new Array(12).fill(null);
  const list = [], add = (c) => { list.push(c); return c; };
  const over = m.phase === 'over' || !p.playing;
  if (view.placing) {
    const d = view.placing;
    if (d.move) {
      add({ id: 'moving', at: 0, glyph: 'builder', title: 'Move the builder', on: true, local: 'noop', lines: ['Choose where it stands. Its Expose Weakness reaches the circle shown.'] });
      add({ id: 'cancel', at: CANCEL_AT, glyph: 'cancel', title: 'Cancel', lines: ['Stay where it is.'], local: 'cancel' });
      return grid(list);
    }
    add(cell({ id: 'place', mapKey: unitKey(d.id), title: `Build ${d.name}`, def: d, cost: d.cost, lumber: d.lumber || 0, on: true, local: 'noop',
      lines: [`${p.gold >= d.cost ? 'Click' : 'Not enough gold for'} a spot of your area.`] }));
    add({ id: 'keep', at: KEEP_AT, glyph: 'keep', title: view.keep ? 'Keep building (on)' : 'Keep building', on: !!view.keep, local: 'keep',
      lines: [view.keep ? 'Builds one after another until you cancel.' : 'Build one after another until you cancel (as Shift does).'] });
    add({ id: 'cancel', at: CANCEL_AT, glyph: 'cancel', title: 'Cancel', lines: ['Stop building.'], local: 'cancel' });
    return grid(list);
  }
  if (over) return grid(list);
  if (view.group && view.group.length) return grid(groupCells(m, slot, view.group, view.asked));
  const t = view.sel && view.sel.o && view.sel.o.def && !view.sel.o.removed && commands(m, slot, view.sel.o) ? view.sel.o : null;
  if (t) {
    const cells = towerCells(m, t.owner, t), o = m.players[t.owner];
    if (t.owner === slot) return grid(cells);
    // the owner's orders, paid by the owner; a leaver's towers can only be sold (TtwMatch.command)
    for (const c of cells) { c.op = { ...c.op, as: t.owner }; c.lines = [...c.lines, `For ${o.name}.`]; }
    return grid(cells.filter(c => o.playing || c.op.type === 'sell' || c.op.type === 'cancel'));
  }
  const tab = view.tab;
  if (tab === 'builder') {
    if (p.awaitingSwap) {
      for (const race of swapOffer(m, slot)) add(cell({ id: 'swap:' + race, title: TTW_RACES[race].name, race, lines: [race === p.race ? 'Keep your own race.' : 'Take this race from the pool.'], op: { type: 'swapPick', race } }));
      return grid(list);
    }
    if (!p.race) {
      for (const race of TTW_READY_RACES) {
        const r = TTW_RACES[race];
        add(cell({ id: 'pick:' + race, title: r.name, race, cost: P.gold, lines: [r.tagline || '', `${count(r.towers.length, 'tower')}, ${count(r.buildings.length, 'building')}, food ${r.foodCap}`].filter(Boolean),
          why: whyNotPick(m, slot, race), op: { type: 'pick', race } }));
      }
      add({ id: 'pickScreen', at: 10, glyph: 'shrine', title: 'The summoning shrines', lines: ['Every race of the four shrines, with its story.'], local: 'pickScreen' });
      add({ id: 'random', at: 11, glyph: 'random', title: 'Random race (-random)', lines: ['A random free race, at no cost; your lumber goes to 0.'],
        why: m.time + 1e-9 < P.random.from ? 'The races are not available yet.' : (!m.training && (m.time >= P.random.until || m.randomGone)) ? 'Too late to random.' : null,
        op: { type: 'chat', text: '-random' } });
      list.forEach(cell);
      return grid(list);
    }
    const race = raceOf(p.race);
    for (const id of race.roots) {
      const raw = TTW_RACE_UNITS[id];
      if (!raw.how.includes('build')) continue;
      const d = towerDef(id, p.have);
      if (!d) continue;
      const req = whyNotRequired(m, p, id);
      const why = req || (p.gold < d.cost ? 'Not enough gold.' : (d.lumber || 0) > p.lumber ? 'Not enough lumber.'
        : d.food && m.foodUsed(slot) + d.food > m.foodCap(slot) ? 'Not enough food.'
        : d.buildLimit && countOf(m, slot, id) >= d.buildLimit ? 'You cannot build more of these.' : null);
      add(cell({ id: 'build:' + id, mapKey: unitKey(id), title: `Build ${d.name}`, def: d, cost: d.cost, lumber: d.lumber || 0,
        lines: unitLines(d), why, local: 'place' }));
    }
    if (p.techs[EXPOSE.research] > 0) add(cell({ id: 'move', glyph: 'builder', title: 'Move the builder', local: 'move',
      lines: ['Expose Weakness weakens the creeps around your builder. It also moves to each tower it builds.'] }));
    return grid(list);
  }
  if (tab === 'creep' || tab === 'boss') {
    const kind = tab, shop = m.shop(slot).filter(s => s.kind === kind && s.def.kind !== 'training');
    for (const s of shop) add(sendCell(m, slot, s));
    const L = TTW_SHRINES[kind].levels, next = L[p.shrine[kind]], up = p.upgrading[kind];
    if (next || up) {
      add(cell({ id: 'shrine:' + kind, glyph: kind === 'boss' ? 'bossShrine' : 'shrine', title: up ? `Upgrading to ${L[up.level - 1].name}` : `Upgrade to ${next.name}`,
        lines: [((next && next.tooltip) || '').split('\n')[0], ...(next ? next.requires.map(q => `Requires ${q.name}.`) : [])].filter(Boolean),
        cost: next && !up ? next.gold : undefined, lumber: next && !up ? next.lumber : 0, on: !!up,
        badge: up ? `${secs(up.doneAt - m.ticks)}s` : '', why: up ? 'The shrine is already upgrading.' : whyNotShrine(m, slot, kind), op: { type: 'upgradeShrine', shrine: kind } }));
    }
    return grid(list);
  }
  if (tab === 'tcreep' || tab === 'tboss') {
    const kind = tab === 'tboss' ? 'boss' : 'creep';
    for (const s of m.shop(slot).filter(x => x.kind === kind && x.def.kind === 'training')) add(sendCell(m, slot, s));
    return grid(list);
  }
  if (tab === 'vault') {
    for (const spell of VAULT_ORDER) {
      if (spell === 'reveal' && m.hasMode('fs')) continue;   // -fs removes Reveal from every vault
      const S = VAULT[spell], A = TTW_ABILITIES[S.ability], left = p.vault[spell] - m.time;
      add(cell({ id: 'vault:' + spell, mapKey: abilityKey(S.ability), title: A ? A.name : spell, glyph: 'vault:' + spell,
        lines: [((A && A.tooltip) || '').split('\n')[0], `Cooldown ${S.cooldown} s`].filter(Boolean),
        badge: left > 1e-9 ? `${Math.ceil(left)}s` : '', why: left > 1e-9 ? 'The spell is not ready yet.' : null, op: { type: 'vault', spell } }));
    }
    if (p.race) for (const id of raceOf(p.race).researches) if (TTW_RESEARCHES[id].researchedAt.includes('h019')) add(researchCell(m, slot, id));
    return grid(list);
  }
  return grid(list);
}
// A tower of mine: its upgrades, the researches its building offers, Sell (or the sale's progress), Cancel.
function towerCells(m, slot, t) {
  const p = m.players[slot], list = [], race = p.race ? raceOf(p.race) : null;
  const sale = p.sales.find(s => s.tower === t);
  if (t.building > 0) {
    list.push({ id: 'cancel', at: CANCEL_AT, glyph: 'cancel', title: t.fromId ? 'Cancel the upgrade' : 'Cancel the construction',
      lines: ['Its cost back.'], op: { type: 'cancel', tower: t.id } });
    return list;
  }
  if (race && !t.def.block) {
    for (const unit of t.def.upgrades || []) {
      if (!race.units.includes(unit)) continue;
      const d = towerDef(unit, p.have);
      if (!d) continue;
      list.push(cell({ id: 'up:' + unit, mapKey: unitKey(unit), title: `Upgrade to ${d.name}`, def: d, cost: d.cost, lumber: d.lumber || 0,
        lines: unitLines(d), why: sale ? 'It is being sold.' : whyNotUpgrade(m, slot, t, unit), op: { type: 'upgrade', tower: t.id, unit } }));
    }
    for (const id of race.researches) if (TTW_RESEARCHES[id].researchedAt.includes(t.def.id)) list.push(researchCell(m, slot, id));
  }
  if (sale) {
    list.push({ id: 'cancel', at: CANCEL_AT, glyph: 'cancel', title: 'Cancel the sale', badge: `${secs(sale.doneAt - m.ticks)}s`,
      lines: [`${Math.floor(t.sellValue)} gold when it is done.`], op: { type: 'cancel', tower: t.id } });
  } else if (t.def.sellable) {
    list.push(cell({ id: 'sell', mapKey: abilityKey(SELL), title: 'Sell', glyph: 'sell', lines: [`${Math.floor(t.sellValue)} gold after the sell time of its area.`],
      why: null, op: { type: 'sell', tower: t.id } }));
  }
  return list;
}
// Many towers of mine of one type: its upgrades for as many as gold, lumber, food and the build limit allow, Sell (asks
// first), Cancel for those under way. The building's researches stay one order each, however many buildings there are.
function groupCells(m, slot, all, asked) {
  const p = m.players[slot], list = [], race = p.race ? raceOf(p.race) : null, d0 = all[0].def, onSale = new Set(p.sales.map(s => s.tower));
  const idle = all.filter(t => !(t.building > 0) && !onSale.has(t)), busy = all.filter(t => t.building > 0 || onSale.has(t)), n = idle.length;
  const sell = (armed) => cell({ id: 'sell', ask: 'sell', mapKey: abilityKey(SELL), title: `Sell ${towersText(n)}${armed ? '?' : ''}`, glyph: 'sell', count: `×${n}`, armed,
    lines: [`${idle.reduce((s, t) => s + Math.floor(t.sellValue), 0)} gold in all, after the sell time of each one's area.`, armed ? 'Press again to sell.' : 'Asks again first.'],
    why: null, ...(armed ? { ops: idle.map(t => ({ type: 'sell', tower: t.id })), order: { key: 'sell:' + d0.id, verb: 'Sold' } } : { local: 'ask' }) });
  if (asked === 'sell' && n) {
    list.push(sell(true), { id: 'cancel', at: CANCEL_AT, glyph: 'cancel', title: 'Cancel', lines: [`Keep the ${towersText(n)}.`], local: 'keepAll' });
    return list;
  }
  if (n && race && !d0.block) {
    const food = m.foodCap(slot) - m.foodUsed(slot);
    for (const unit of d0.upgrades || []) {
      if (!race.units.includes(unit)) continue;
      const d = towerDef(unit, p.have);
      if (!d) continue;
      const each = { gold: d.cost, lumber: d.lumber || 0, food: Math.max(0, (d.food || 0) - (d0.food || 0)), limit: d.buildLimit ? 1 : 0 };
      const why = whyNotUpgrade(m, slot, idle[0], unit);   // (towers of one type that are not busy: one answer for all)
      const q = plan(idle, { why: () => why, price: () => each, pool: { gold: p.gold, lumber: p.lumber, food, limit: d.buildLimit ? d.buildLimit - countOf(m, slot, unit) : undefined } });
      list.push(cell({ id: 'up:' + unit, mapKey: unitKey(unit), title: `Upgrade to ${d.name}`, def: d, cost: d.cost, lumber: d.lumber || 0, count: `×${q.able || n}`,
        lines: [...unitLines(d), ...priceLines(q, each)], why: q.why, ops: q.go.map(t => ({ type: 'upgrade', tower: t.id, unit })),
        order: { key: 'up:' + unit, verb: 'Upgraded', of: q.able, short: q.short, follow: true } }));
    }
    for (const id of race.researches) if (TTW_RESEARCHES[id].researchedAt.includes(d0.id)) list.push(researchCell(m, slot, id));
  }
  if (busy.length) {   // (no key, as one tower's Cancel has none: a slip must not undo them all)
    const what = busy.every(t => onSale.has(t)) ? 'sale' : busy.every(t => t.building > 0 && t.fromId) ? 'upgrade' : busy.every(t => t.building > 0 && !t.fromId) ? 'construction' : '';
    list.push({ id: 'cancelAll', at: CANCEL_AT, glyph: 'cancel', title: what ? `Cancel ${count(busy.length, what)}` : `Cancel ${busy.length} orders`, count: `×${busy.length}`,
      lines: [what === 'sale' ? 'They stay.' : 'What the map gives back of their cost.'], ops: busy.map(t => ({ type: 'cancel', tower: t.id })), order: { key: 'cancel:' + d0.id, verb: 'Cancelled' } });
  }
  if (n && d0.sellable) list.push(sell(false));
  return list;
}
// A tower def's lines for a tooltip.
export function unitLines(d) {
  const out = [];
  if (d.noAttack) out.push(d.foodMade ? `+${d.foodMade} food` : 'Does not attack.');
  else {
    const lo = d.dmgBase + d.dice, hi = d.dmgBase + d.dice * d.sides;
    out.push(`${lo}${hi !== lo ? '–' + hi : ''} ${d.attackType} damage every ${d.cooldown} s, range ${d.range}`);
    out.push(`${d.targetsGround && d.targetsAir ? 'Ground and air' : d.targetsAir ? 'Air only' : 'Ground only'}${d.splash ? ', splash' : ''}`);
  }
  out.push(`${d.hp} hit points, armor ${d.armor} (${TTW_ARMOR_NAMES[d.armorType] || d.armorType})${d.food ? `, ${d.food} food` : ''}${d.buildTime ? `, built in ${d.buildTime} s` : ''}`);
  if (d.buildLimit) out.push(`At most ${d.buildLimit}.`);
  return out;
}

// ------------------------------------------------------------------------------------------------- the board
// The scoreboard's title as the map's: "<team 1 lives>/<team 2 lives> - Round NN - [seconds to the next round]".
export const nextRoundIn = (m) => Math.max(0, Math.ceil((m.nextRound - m.ticks) / TPS - 1e-9));
export function titleLine(m) {
  const b = m.teams;
  return `${b[1].lives}/${b[2].lives} - Round ${String(m.round).padStart(2, '0')} - [${nextRoundIn(m)}]`;
}
// The team scoreboard and the end board: each team (name, lives, and the sums of its players' value, income, sends, kills,
// leaks and creep time: the map's end board adds the players' averages up, war3map.j 13435) and its players. Gold and food
// are my own team's only: the map's board has neither.
export function boardModel(m, slot) {
  const sb = m.scoreboard();
  return {
    title: titleLine(m), round: sb.round, next: nextRoundIn(m), training: sb.training,
    teams: sb.teams.map(T => {
      const players = sb.players.filter(q => q.team === T.team).map(q => ({ ...q, me: q.slot === slot, raceName: q.race ? TTW_RACES[q.race].name : '–',
        kind: m.players[q.slot].kind, difficulty: m.players[q.slot].difficulty }));
      const mine = players.some(q => q.me), sum = (k) => players.reduce((a, q) => a + q[k], 0);
      if (!mine) for (const q of players) { delete q.gold; delete q.lumber; delete q.food; delete q.foodCap; }
      return { ...T, players, mine, value: sum('value'), income: sum('income'), sends: sum('sends'), kills: sum('kills'), leaks: sum('leaks'), creepTime: sum('creepTime') };
    }),
  };
}
// The mode line (TTW_RULES.modes): open for Red in the first seconds (not in training) until a line sets a code.
export function modeLine(m, slot) {
  const open = slot === 1 && !m.training && !m.modesSet && m.time < P.modeWindow && m.phase !== 'over';
  return { open, left: Math.max(0, Math.ceil(P.modeWindow - m.time)), codes: Object.entries(R.modes.codes).filter(([code]) => !LATER_MODES.has(code)).map(([code, c]) => ({ code, name: c.name })) };
}
// The chat line that sets the chosen codes (the map reads it in pairs from its second character).
export const modeText = (codes) => '-' + codes.join('');
// The team of a slot and its half's name.
export const teamName = (team) => TTW_MAP.teams[team].name;
