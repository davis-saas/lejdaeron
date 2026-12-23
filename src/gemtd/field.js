// One player's Gem TD field (docs/PLAN-maps.md, Phases 3 and 4; docs/SPEC-gemtd.md): the ground, the round and the wave. A
// GemField is a GridField (src/grid_field.js: the grid, the 7 checkpoint legs, the flow fields, the movers) with the
// Gem TD combat rules (src/field_rules.js GEMTD_FIELD_RULES: the src/field_mods.js layer is on) and the round's rules
// on top:
//   - the build phase: the round's 5 Random Gems (one lumber each) on any free buildable tile of the player's whole area
//     (owner decision 4: the shared field corners included); each builds for its build time, then becomes a gem drawn
//     from the Gem Quality table; the older towers are held (no orders) until the wave starts;
//   - the choice, once the 5th gem is up: one action on one of the 5 (gemActions: Keep, Downgrade, Combine x2/x3/x4,
//     the one-hit special); every other placed gem becomes a Mazing Rock, which Remove takes away for free;
//   - the wave: the level's 10 creeps 1.61 s apart (and on the last level the boss, 16.1 s in), ground creeps through
//     the 7 checkpoints in order, flyers checkpoint to checkpoint; a ground creep with no way to its next checkpoint is
//     teleported there ("Block detected", owner decision 3);
//   - the end of the level at 10 deaths or leaks (11 on the last level), paying 5 + 2L gold; a leak below level 10 is a
//     warning that counts, from level 10 it loses the game and the field freezes;
//   - Phase 4 (src/gemtd/specials.js has the mechanics): Keep Slate and Keep Slate Combination, recipes collected over
//     rounds (Combine Special), special upgrades, slate Teleport and stacking, the Miner's Swap, Extra Chance, the kill
//     awards and kill-scaled levels, and every special's and slate's script attack.
// Every number and text comes from src/data/gemtd.js (GEMTD_RULES) and the adapter src/data/gemtd_defs.js.
// The player object (src/gemtd/match.js) holds gold, level, stage, lumber, Gem Quality and the stop times; the field
// holds the round (placed gems, one-hit, the wave) and its towers and creeps.
//
// Stages (player.stage): 'countdown' (before the game starts), 'build' (placing), 'choose' (5 gems up, one action to
// take), 'wave', 'lost', 'done' (finished the last level), 'left' (gone for good: src/gemtd/match.js drop).
import { GridField, INF } from '../grid_field.js?v=699a447cb7ee';
import { Field } from '../field.js?v=699a447cb7ee';
import { GEMTD_FIELD_RULES } from '../field_rules.js?v=699a447cb7ee';
import { GEMTD_FIELDS, GEMTD_RULES, GEMTD_LEVELS, GEMTD_KINDS, GEMTD_GEM_TABLE, GEMTD_ROCK, GEMTD_ABILITIES, GEMTD_MISC } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS, GEMTD_CREEP_DEFS, GEMTD_BOSS_DEFS, GEMTD_ROCK_DEF, GEMTD_RANDOM_GEM_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { nsKey } from '../defs.js?v=699a447cb7ee';
import { burnMult } from '../field_mods.js?v=699a447cb7ee';
import { mulberry32 } from '../rng.js?v=699a447cb7ee';
import * as S from './specials.js?v=699a447cb7ee';

const R = GEMTD_RULES;
// A player's own generator seed: the match seed and the slot, so what one player does never changes another's draws.
export function fieldSeed(seed, slot) {
  let h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(slot, 0xc2b2ae35);
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d); h ^= h >>> 15;
  return h >>> 0;
}
export const gemKey = (id) => nsKey('gemtd', id);
export const towerDef = (id) => GEMTD_TOWER_DEFS[gemKey(id)] || null;
// The creep def of level L (1-based).
export const levelCreep = (L) => GEMTD_CREEP_DEFS[gemKey(GEMTD_LEVELS[L - 1].id)];
// The hit points of level L's whole wave: its creeps, and on the boss level the boss (every boss form has the same hit
// points): the board's progress is the level's damage over this (the map's Sr[L] x xc[..], + 500,000 on level 50).
export function levelHp(L) {
  if (!(L >= 1 && L <= GEMTD_LEVELS.length)) return 0;
  let hp = levelCreep(L).hp * R.spawn.creepsPerLevel;
  if (L === R.boss.level) hp += Object.values(GEMTD_BOSS_DEFS)[0].hp;
  return hp;
}
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : '{' + k + '}'));
// A message of the map's (GEMTD_RULES.messages) with its blanks filled in.
export const gemText = (key, vars = {}) => fill(R.messages[key].text, vars);

// ---------------------------------------------------------------------------------------------------- the ground
// Slot S's field as a GridField layout, straight from GEMTD_FIELDS[S - 1] (docs/SPEC-gemtd.md, The field): '.'
// buildable, ',' walkable, '#' not walkable; 'o' (walkable, outside the area rect) is walkable ground nobody builds on.
// The player builds on the whole area, the corners it shares with a neighbour on the map included (owner decision 4:
// isolated fields, so nobody else builds there). The route: the spawn, the 7 checkpoints, the exit; flyers fly from
// checkpoint to checkpoint. `noMaze`: the route tiles '-maze' makes unbuildable.
const LAYOUTS = new Map();
export function gemLayout(slot) {
  if (LAYOUTS.has(slot)) return LAYOUTS.get(slot);
  const f = GEMTD_FIELDS[slot - 1];
  if (!f) throw new Error('Gem TD has no field for slot ' + slot);
  const fz = (a) => Object.freeze(a.map(p => Object.freeze(p.slice())));
  const L = Object.freeze({
    id: 'gemtd-field-' + f.slot, map: 'gemtd', area: f.slot, name: f.color + ' field', color: f.color,
    cols: f.cols, rows: f.rows, mask: Object.freeze(f.mask.map(row => row.replace(/o/g, ','))),
    spawn: fz([f.spawn]), checkpoints: Object.freeze(f.checkpoints.map(p => fz([p]))), exit: fz([f.exit]),
    fly: fz([...f.checkpoints, f.exit].map(([c, r]) => [c + 0.5, r + 0.5])),
    world: Object.freeze({ x: f.origin[0], y: f.origin[1] }),
    noMaze: fz(f.noMaze), source: Object.freeze({ file: 'src/data/gemtd.js GEMTD_FIELDS', slot: f.slot }),
  });
  LAYOUTS.set(slot, L);
  return L;
}

// ---------------------------------------------------------------------------------------------------- the draw
// The gem a Random Gem becomes at Gem Quality level q: every gem weighted by its quality's weight, the 8 kinds alike
// (GEMTD_RULES.quality.pick: WC3's unit pool, probability = weight / total). `r` is a uniform draw in [0, 1).
export function drawGem(q, r) {
  const W = R.quality.weights[q];
  let total = 0;
  for (const k of GEMTD_KINDS) for (let i = 0; i < W.length; i++) total += W[i];
  let x = r * total;
  for (const k of GEMTD_KINDS) for (let i = 0; i < W.length; i++) {
    if (!(W[i] > 0)) continue;
    if (x < W[i]) return GEMTD_GEM_TABLE[k][i];
    x -= W[i];
  }
  // rounding at the very top: the last gem with weight
  for (let k = GEMTD_KINDS.length - 1; k >= 0; k--) for (let i = W.length - 1; i >= 0; i--) if (W[i] > 0) return GEMTD_GEM_TABLE[GEMTD_KINDS[k]][i];
  throw new Error('Gem Quality level ' + q + ' has no weights');
}

// The combine buttons (GEMTD_RULES.choice.combine): 'x2' when n >= 2 copies were placed, ...
const COMBINE = Object.entries(R.choice.combine).filter(([k, v]) => v && typeof v === 'object' && v.ability)
  .map(([id, v]) => ({ id, ability: v.ability, steps: v.steps, n: id.slice(1), test: countTest(v.count) }));
function countTest(rule) {
  const m = /^(>=|==)(\d+)$/.exec(rule);
  if (!m) throw new Error('unknown combine count ' + rule);
  const k = Number(m[2]);
  return m[1] === '>=' ? (n) => n >= k : (n) => n === k;
}
// The 13 special recipes ({ result, parts }), each a one-hit when the round's first copies hold every part.
const RECIPES = Object.values(GEMTD_TOWER_DEFS).filter(d => d.class === 'special' && d.recipe).map(d => ({ result: d.id, parts: d.recipe.parts }));
const RECIPES_OF = new Map();
for (const rc of RECIPES) for (const p of rc.parts) { if (!RECIPES_OF.has(p)) RECIPES_OF.set(p, []); RECIPES_OF.get(p).push(rc); }
const HOLD_EXCEPT = new Set(R.hold.except);
const GREAT = R.combine.beyondGreat;
const great = (def) => def.id === GREAT || (def.class === 'gem' && def.qualityIndex >= R.quality.weights[0].length - 1);
const SWAP_COST = GEMTD_ABILITIES[R.swap.first].perLevel[0].amcs;        // the Swap's mana (the script gives it back)
const REFUND = GEMTD_MISC.map.UpgradeRefundRate;                          // a cancelled upgrade's gold back
const DE = R.darkEmeraldChain;                                            // Dark Emerald's bounce research
const HELD = 'Your towers are held until the wave starts.';

// ---------------------------------------------------------------------------------------------------- the field
export class GemField extends GridField {
  // slot: the player's slot (1..8), its field; player: the match's player object; match: the GemMatch (messages, the
  // clock); rng: this field's own seeded generator (each player draws alone; by default the one fieldSeed derives from
  // the match's seed, or seed 1 without a match: a field never draws from Math.random); ids: the match's id counter.
  constructor({ slot, player, match = null, rng = null, ids = null } = {}) {
    if (rng !== null && typeof rng !== 'function') throw new Error('GemField: rng must be a generator function');
    super({ rng: rng || mulberry32(fieldSeed(match ? match.seed : 1, slot)), ids, rules: GEMTD_FIELD_RULES, layout: gemLayout(slot) });
    this.slot = slot;
    this.player = player;
    this.match = match;
    this.mazeBuildable = this.buildable.slice();          // the ground with mazing on ('-maze' takes the noMaze tiles)
    this.noMazeTiles = this.layout.noMaze.map(([c, r]) => r * this.cols + c);
    this.placed = [];             // this round's placed towers (Random Gems, then gems), in placement order
    this.firsts = new Set();      // the gem types already counted this round (only the first copy counts for a recipe)
    this.progress = new Map();    // recipe result -> parts seen this round
    this.oneHit = null;           // the last recipe the round's gems completed (its result's raw id)
    this.wave = null;             // the level being played: { level, t0, spawned, total, boss, count, damage, hp }
    this.lastDps = 0;             // the previous level's damage per second (the board, during a build phase)
    this.stats = { kills: 0, leaks: 0, placed: 0, blocks: 0 };
    // Phase 4
    this.sets = new Map();        // collected recipes: part type -> { list (by set index, from 1), live }
    this.marks = [];              // Fire Star's marks: { src, target, burn, next, until }
    this.dots = [];               // Shadow Strike's damage over time: { src, target, damage, every, next, until }
    this.pending = [];            // spells an attack hit casts, after its damage
    this.casting = 0;             // a script spell being cast (its damage's own casts wait in pending)
    this.roundDone = 0;           // Random Gems finished this round (the script's Cw: Extra Chance's lock and index)
    this.ecPool = null;           // the round's 5 Extra Chance draws, rolled when its first gem finishes
    this.swapFirst = null;        // the Swap's first mark, until swapUntil
    this.swapUntil = 0;
  }
  get gold() { return this.player.gold; }
  get stage() { return this.player.stage; }
  // Messages go through the match (a field on its own keeps them as events).
  say(to, key, vars = {}) {
    const text = gemText(key, { player: this.player.name, ...vars });
    if (this.match) this.match.message(to, text); else this.emit({ type: 'message', to, text });
  }
  now() { return this.match ? this.match.playTime : this.time; }

  // ---------- the ground ----------
  // '-maze': mazing off makes every noMaze tile unbuildable (nothing stands there yet: it is allowed only before the
  // first gem).
  setMaze(on) {
    for (const i of this.noMazeTiles) this.buildable[i] = on ? this.mazeBuildable[i] : 0;
  }

  // ---------- the build phase ----------
  // Why a Random Gem can't go on (c, r), or null. WC3's own errors: no lumber left (outside the build phase there is
  // none), not buildable or taken.
  whyNotPlace(c, r) {
    const p = this.player;
    if (p.stage !== 'build' || p.lumber < GEMTD_RANDOM_GEM_DEF.lumberCost) return 'Not enough lumber.';
    if (!this.isBuildable(c, r) || this.towerAt(c, r)) return "Can't build there.";
    const i = r * this.cols + c;
    for (const k of this.creeps) if (!k.dead && !k.def.flying && this.tileOf(k) === i) return "Can't build there.";
    return null;
  }
  // A Random Gem on (c, r): one lumber; it builds for its build time and then becomes a gem (finishGem).
  placeGem(c, r) {
    if (this.whyNotPlace(c, r)) return null;
    const def = GEMTD_RANDOM_GEM_DEF;
    this.player.lumber -= def.lumberCost;
    const t = this.newTower(def, c, r);
    t.building = def.buildTime; t.buildTotal = def.buildTime;
    this.place(t);
    this.placed.push(t);
    this.stats.placed++;
    this.emit({ type: 'build', tower: t });
    return t;
  }
  // Cancelling a Random Gem still building gives its lumber back (the map refunds it by script while the phase is open).
  cancelGem(t) {
    if (this.player.stage !== 'build' || !t || t.removed || t.def.class !== 'random' || !(t.building > 0) || !this.placed.includes(t)) return false;
    this.unplace(t);
    this.placed.splice(this.placed.indexOf(t), 1);
    this.player.lumber += t.def.lumberCost;
    this.emit({ type: 'cancel', tower: t });
    return true;
  }
  newTower(def, c, r) {
    return { id: this.nextId(), def, c, r, x: c + 0.5, y: r + 0.5, cd: 0, target: null, building: 0, kills: 0, owner: this.slot, held: false };
  }
  // Tower `old` becomes a new unit of `def` on its tile (WC3 replaces the unit): same place in the tower list, no path
  // change unless one blocks and the other does not.
  replace(old, def) {
    const t = this.newTower(def, old.c, old.r);
    const k = this.towers.indexOf(old);
    if (k < 0) return null;
    this.towers[k] = t;
    old.removed = true;
    const i = old.r * this.cols + old.c;
    if (this.occupied.get(i) === old) this.occupied.delete(i);
    if (!def.nonBlocking) this.occupied.set(i, t);
    const j = this.placed.indexOf(old);
    if (j >= 0) this.placed[j] = t;
    if (!!old.def.nonBlocking !== !!def.nonBlocking) {
      this.blocked[i] = def.nonBlocking ? this.wall[i] : 1;
      this.towersChanged();
    } else Field.prototype.towersChanged.call(this);   // sight cache only: the tile blocks as before
    this.emit({ type: 'replace', tower: t, old });
    return t;
  }
  // The gem the next finished Random Gem becomes: the player's Gem Quality row, this field's own generator.
  draw() { return drawGem(this.player.quality, this.rng()); }
  // A finished Random Gem becomes a gem from the player's pool; the first copy of each type counts toward the special
  // recipes (the last one completed is the round's one-hit); after the round's last gem the choice opens.
  // Extra Chance (docs/SPEC-gemtd.md) works on finished gems, as the script's construct-finish trigger does (VQ,
  // j 8540-8571): the round's draws are rolled when its first gem finishes and the n-th finished gem takes the n-th
  // (gj, j 11584; none: the normal draw); a round without a target lowers the previous bonus at its first finished gem
  // (vj, j 14501).
  finishGem(t) {
    const p = this.player, idx = this.roundDone++;
    let forced = null;
    if (p.ec) {
      if (!this.ecPool) this.ecPool = S.rollExtra(this.rng, p.ec.target, p.ec.bonus);
      forced = this.ecPool[idx] || null;
    } else if (idx === 0 && p.ecPrev) {
      if (p.ecPrev.bonus === 0) p.ecPrev = null; else p.ecPrev.bonus -= R.extraChance.bonus.roundWithoutTarget.decay;
    }
    const id = forced || this.draw();
    const g = this.replace(t, towerDef(id));
    const ec = this.player.ec;
    if (ec && id === ec.target) this.emit({ type: 'extraChanced', tower: g });
    if (!this.firsts.has(id)) {
      this.firsts.add(id);
      for (const rc of RECIPES_OF.get(id) || []) {
        const n = (this.progress.get(rc.result) || 0) + 1;
        this.progress.set(rc.result, n);
        if (n === rc.parts.length) this.oneHit = rc.result;
      }
    }
    if (this.player.lumber <= 0 && this.placed.every(x => x.def.class !== 'random')) {
      this.player.stage = 'choose';
      this.say(this.slot, 'choose');
      this.extraRoundEnd();
    }
    return g;
  }
  // The round's placed gems that are still standing.
  placedGems() { return this.placed.filter(x => !x.removed && x.def.class === 'gem'); }

  // ---------- the choice ----------
  // The actions on placed gem t during the choice (docs/SPEC-gemtd.md, Choosing): [{ id, ability, result (def key),
  // name }]. Keep and the one-hit on every placed gem; Downgrade above Chipped; Combine when enough copies of t's type
  // were placed (x2 at 2 or more, x3 at exactly 3, x4 at 4 or more, x3 and x4 shown with x2). Empty when t is not one of
  // the round's gems or the choice is not open.
  gemActions(t) {
    if (this.player.stage !== 'choose' || !t || t.removed || t.def.class !== 'gem' || !this.placed.includes(t)) return [];
    const d = t.def, out = [];
    const act = (id, ability, rid) => { const r = towerDef(rid); out.push({ id, ability, result: r.key, name: r.name }); };
    act('keep', null, d.id);
    if (d.downgrade) act('downgrade', R.downgrade.ability, d.downgrade);
    const n = this.placedGems().filter(x => x.def.id === d.id).length;
    for (const c of COMBINE) if (c.test(n) && d.combine && d.combine[c.n]) act(c.id, c.ability, d.combine[c.n]);
    if (this.oneHit) act('special', R.choice.oneHit.ability, this.oneHit);
    // Keep Slate on a Normal gem whose slate the round met (its Normal and one of its Flawed gems), Keep Slate
    // Combination when the partner slate was met too
    const slate = R.choice.keepSlate.slates[d.id];
    if (slate) {
      const ids = new Set(this.placedGems().map(x => x.def.id));
      if (S.slateMet(slate, ids)) {
        act('keepSlate', R.choice.keepSlate.ability, slate);
        if (S.slateMet(S.partnerOf(slate), ids)) act('keepSlateCombination', R.choice.keepSlateCombination.ability, R.choice.keepSlateCombination.combinations[d.id]);
      }
    }
    return out;
  }
  // Takes action `id` on placed gem t: t becomes the result (or stays), every other placed gem a Mazing Rock, the wave
  // starts. Returns the result tower, or null.
  choose(t, id) {
    const a = this.gemActions(t).find(x => x.id === id);
    if (!a) return null;
    const def = GEMTD_TOWER_DEFS[a.result];
    const kept = id === 'keep' ? t : this.replace(t, def);
    for (const o of this.placed) if (o !== t && o !== kept && !o.removed) this.replace(o, GEMTD_ROCK_DEF);
    const name = kept.def.name;
    if (id === 'keep') this.say(this.slot, 'kept', { unit: name });
    else if (id === 'special') this.say(null, 'oneHit', { unit: name });
    else if (id === 'keepSlate' || id === 'keepSlateCombination') {
      this.say(this.slot, 'slateCreated', { slate: R.slates.names[kept.def.id] });
      if (id === 'keepSlateCombination') this.say(null, 'oneHit', { unit: name });
      this.pushSlate(kept);
    } else {
      if (great(kept.def)) this.say(null, 'createdGreat', { unit: name });
      this.say(this.slot, 'created', { unit: name });
    }
    this.emit({ type: 'chosen', tower: kept, action: id });
    this.collectPiece(kept);
    this.placed = []; this.firsts.clear(); this.progress.clear(); this.oneHit = null;
    this.startWave();
    return kept;
  }
  // Remove (A008) on a rock: it goes after the ability's delay, at any time, for free.
  whyNotRemove(t) {
    if (!t || t.removed || !this.towers.includes(t) || !t.def.rock) return 'That is not one of your rocks.';
    if (t.removeAt !== undefined) return 'That rock is already going.';
    return null;
  }
  removeRock(t) {
    if (this.whyNotRemove(t)) return false;
    t.removeAt = this.time + GEMTD_ROCK.remove.delay;
    return true;
  }

  // ---------- Phase 4: slates ----------
  // A new slate that stacks is pushed away (docs/SPEC-gemtd.md, The 12 slates).
  pushSlate(t) {
    if (!S.pushSlate(this, t)) return;
    Field.prototype.towersChanged.call(this);   // it stands over the grid: no path change
    this.say(this.slot, 'slateStacking');
    this.emit({ type: 'slateMoved', tower: t });
  }
  // Teleport (once per slate): to tile (c, r) of the owner's area, unless a slate there would stack. Null if done, else
  // why not.
  whyNotTeleport(t, c, r) {
    if (!t || t.removed || !this.towers.includes(t) || !S.isSlate(t.def)) return 'That is not one of your slates.';
    if (t.teleported) return 'That slate has already teleported.';
    if (t.held) return HELD;
    const [c0, r0, c1, r1] = GEMTD_FIELDS[this.slot - 1].tilesInRect;
    if (!Number.isInteger(c) || !Number.isInteger(r) || c < c0 || c > c1 || r < r0 || r > r1) return gemText('slateOutside');
    if (S.stacksAt(this, t, c + 0.5, r + 0.5)) return gemText('slateWouldStack');
    return null;
  }
  teleportSlate(t, c, r) {
    const why = this.whyNotTeleport(t, c, r);
    if (why) {
      for (const k of ['slateOutside', 'slateWouldStack']) if (why === gemText(k)) this.say(this.slot, k);   // the map's own texts
      return why;
    }
    t.c = c; t.r = r; t.x = c + 0.5; t.y = r + 0.5; t.teleported = true; t.target = null;
    Field.prototype.towersChanged.call(this);
    this.emit({ type: 'teleport', tower: t });
    return null;
  }

  // ---------- Phase 4: recipes collected over rounds ----------
  // A kept piece (every choice's result) of a recipe joins its type's next set; when no other part has fewer live
  // pieces, it gets Combine Special (GEMTD_RULES.collectedSpecial).
  collectPiece(t) {
    const rc = S.COLLECT_RECIPE.get(t.def.id);
    if (!rc) return;
    let set = this.sets.get(t.def.id);
    if (!set) this.sets.set(t.def.id, set = { list: [null], live: 0 });
    t.setIndex = set.list.length; set.list.push(t); set.live++;
    const live = (id) => (this.sets.has(id) ? this.sets.get(id).live : 0);
    if (rc.parts.every(p => p === t.def.id || live(p) >= set.live)) {
      t.canCombine = true;
      this.say(this.slot, 'collectReady', { unit: t.def.name });
      this.emit({ type: 'canCombine', tower: t, result: rc.result });
    }
  }
  whyNotCombine(t) {
    if (!t || t.removed || !this.towers.includes(t) || !t.canCombine) return 'That piece cannot combine a special.';
    if (t.held) return HELD;
    return null;
  }
  // Combine Special (A10R) on piece t: the parts of t's set go (a gem part leaves a rock, a slate part nothing), the
  // special appears where t stood with every part's kills and the Award of their sum.
  combineSpecial(t) {
    if (this.whyNotCombine(t)) return null;
    const rc = S.COLLECT_RECIPE.get(t.def.id), idx = t.setIndex;
    let kills = t.kills || 0;
    for (const p of rc.parts) {
      const set = this.sets.get(p), o = set && set.list[idx];
      if (!o) continue;
      set.list[idx] = null; set.live--;
      if (o === t || o.removed) continue;
      kills += o.kills || 0;
      if (o.def.class === 'gem') this.replace(o, GEMTD_ROCK_DEF); else this.unplace(o);
    }
    const out = this.replace(t, towerDef(rc.result));
    out.kills = kills;
    S.refreshKills(this, out);
    this.say(this.slot, 'collected', { unit: out.def.name, n: kills });
    if (S.isSlate(out.def)) this.pushSlate(out);
    this.emit({ type: 'combined', tower: out, kills });
    return out;
  }

  // ---------- Phase 4: upgrades ----------
  // A special's upgrade (its upgradesTo): the cost now, the new type after the upgrade time; cancelling gives the cost
  // back (UpgradeRefundRate). The tower does not attack meanwhile and keeps its kills.
  whyNotUpgrade(t) {
    if (!t || t.removed || !this.towers.includes(t)) return 'No such tower.';
    const to = t.def.upgradesTo && towerDef(t.def.upgradesTo);
    if (!to) return 'That cannot be upgraded.';
    if (t.upgrade) return 'That is already upgrading.';
    if (t.held) return HELD;
    if (this.player.gold < to.upgradeCost) return 'Not enough gold.';
    return null;
  }
  upgrade(t) {
    if (this.whyNotUpgrade(t)) return false;
    const to = towerDef(t.def.upgradesTo);
    this.player.gold -= to.upgradeCost;
    t.upgrade = { to, cost: to.upgradeCost };
    t.building = to.upgradeTime; t.buildTotal = to.upgradeTime;
    this.emit({ type: 'upgrading', tower: t, to: to.key });
    return true;
  }
  cancelUpgrade(t) {
    if (!t || t.removed || !t.upgrade) return false;
    this.player.gold += Math.floor(t.upgrade.cost * REFUND);
    t.upgrade = null; t.building = 0;
    this.emit({ type: 'upgradeCancelled', tower: t });
    return true;
  }
  finishUpgrade(t) {
    const to = t.upgrade.to;
    t.upgrade = null; t.def = to; t.target = null;
    if (to.mana && t.mana !== undefined) t.mana = Math.min(to.mana.max, t.mana);
    S.refreshKills(this, t);   // the script re-grants the Awards and kill levels
    Field.prototype.towersChanged.call(this);
    this.emit({ type: 'upgraded', tower: t });
  }

  // ---------- Phase 4: the Miner's Swap ----------
  // Two of the player's structures that are not slates trade places: the first mark takes the Miner's mana, the same
  // tower again (or 10 s without a second) cancels and gives it back.
  whyNotSwap(t) {
    if (!t || t.removed || !this.towers.includes(t) || S.isSlate(t.def) || t.def.class === 'random') return 'That cannot be swapped.';
    if (t.held) return HELD;
    if (!this.swapFirst && this.player.mana < SWAP_COST) return 'Not enough mana.';
    return null;
  }
  swap(t) {
    const why = this.whyNotSwap(t);
    if (why) return why;
    const p = this.player, a = this.swapFirst;
    if (!a) {
      p.mana = 0; this.swapFirst = t; this.swapUntil = this.time + R.swap.window;
      this.emit({ type: 'swapMark', tower: t });
      return null;
    }
    this.swapFirst = null;
    if (a === t || a.removed) { p.mana = SWAP_COST; this.emit({ type: 'swapCancelled' }); return null; }
    const ia = a.r * this.cols + a.c, ib = t.r * this.cols + t.c;
    [a.c, t.c] = [t.c, a.c]; [a.r, t.r] = [t.r, a.r]; [a.x, t.x] = [t.x, a.x]; [a.y, t.y] = [t.y, a.y];
    if (this.occupied.get(ia) === a) this.occupied.set(ia, t);
    if (this.occupied.get(ib) === t) this.occupied.set(ib, a);
    a.target = null; t.target = null;
    Field.prototype.towersChanged.call(this);   // two blocking tiles trade towers: the path is the same
    this.emit({ type: 'swap', a, b: t });
    return null;
  }

  // ---------- Phase 4: Extra Chance ----------
  // Setting a target (a kind's Perfect gem or a base slate) for the coming placement: its cost (the old target's back),
  // the bonus from the previous round's target (docs/SPEC-gemtd.md, Extra Chance). Not between the round's first
  // finished gem and its last. Null if set, else why not.
  whyNotExtra(id) {
    const p = this.player;
    if (!p.extra) return 'Extra Chance is off.';
    if (p.quality < R.extraChance.requires.level) return 'Extra Chance needs Gem Quality level ' + R.extraChance.requires.level + '.';
    if (!S.isExtraTarget(id)) return 'That is not an Extra Chance target.';
    if (p.stage === 'build' && this.roundDone > 0) return gemText('extraDuringPlacement');
    if (p.ec && p.ec.target === id) return null;
    if (p.gold < S.extraCost(id)) return 'Not enough gold.';   // the Mine's button needs the gold
    return null;
  }
  setExtra(id) {
    const why = this.whyNotExtra(id);
    if (why) { if (why === gemText('extraDuringPlacement')) this.say(this.slot, 'extraDuringPlacement'); return why; }
    const p = this.player, had = !!p.ec, prev = p.ecPrev;
    if (!(p.ec && p.ec.target === id)) {
      const bonus = this.extraBonus(id);
      if (p.ec) p.gold += S.extraCost(p.ec.target);
      p.gold -= S.extraCost(id);
      p.ec = { target: id, bonus };
    }
    const state = had && (prev ? prev.target : null) !== id ? 'switch' : 'set';
    this.say(this.slot, 'extraSet', { state: R.messages.extraSet.states[state], unit: towerDef(id).name, n: p.ec.bonus });
    this.emit({ type: 'extraSet', target: id, bonus: p.ec.bonus });
    return null;
  }
  // The bonus Extra Chance on `id` has (set now): the target's own if it is the one set, else grown from the previous
  // round's (the same class of target: + perRoundSameClass up to max; the other class: kept as it is).
  extraBonus(id) {
    const p = this.player, prev = p.ecPrev, B = R.extraChance.bonus;
    if (p.ec && p.ec.target === id) return p.ec.bonus;
    if (!prev) return 0;
    return S.isKindTarget(prev.target) === S.isKindTarget(id) ? Math.min(prev.bonus + B.perRoundSameClass, B.max) : prev.bonus;
  }
  clearExtra() {
    const p = this.player;
    if (!p.ec) { this.say(this.slot, 'extraNotActive'); return gemText('extraNotActive'); }
    if (p.stage === 'build' && this.roundDone > 0) { this.say(this.slot, 'extraDuringPlacement'); return gemText('extraDuringPlacement'); }
    p.gold += S.extraCost(p.ec.target);
    p.ec = null;
    this.say(this.slot, 'extraCleared');
    return null;
  }
  // The round's gems are placed: a target held (a kind's Perfect, or a slate's recipe) keeps it with bonus - 4 above
  // a bonus of 3, else clears it; a target missed stays the previous one with its bonus. The target is spent.
  extraRoundEnd() {
    const p = this.player, ec = p.ec, B = R.extraChance.bonus;
    if (ec) {
      const ids = new Set(this.placedGems().map(x => x.def.id));
      const hit = S.isKindTarget(ec.target) ? ids.has(ec.target) : S.slateMet(ec.target, ids);
      if (hit) p.ecPrev = ec.bonus > B.afterHit.keptAbove ? { target: ec.target, bonus: ec.bonus - B.afterHit.cost } : null;
      else p.ecPrev = { target: ec.target, bonus: ec.bonus };
      p.ec = null;
      this.emit({ type: 'extraRound', target: ec.target, hit });
    }
    this.ecPool = null; this.roundDone = 0;
  }

  // ---------- Phase 4: the script's attacks (src/gemtd/specials.js) ----------
  later(fn) { this.pending.push(fn); }
  // An attack starts (its primary shot): Hold, Seize, Wound and Toxin take it over, Elder may cast besides.
  launch(t, d, c, dmg, extra = false) {
    if (!extra) { const h = S.handlers(t.def).start; if (h && h(this, t, c)) return; }
    if (d.bounce && d.bounce.research === DE.research) {
      const n = this.towers.reduce((k, o) => k + (!o.removed && DE.calls[0].units.includes(o.def.id) ? 1 : 0), 0);
      t.bounceTargets = d.bounce.targets + Math.min(DE.levels, n) * DE.perLevel;
    }
    super.launch(t, d, c, dmg, extra);
  }
  // Every damage: an attack's (no kind: the multishots' and splashes' too, as the script's "attack" label) runs the
  // tower's hit handler; so does the damage of a spell the tower itself cast (label 'attack': the map's damage trigger
  // calls any positive damage the script did not deal itself "attack", j 13981-13999, so a script spell's and a poison's
  // damage fire the script's on-hit specials again: specials.js cast, poisonTicks); not the engine's own on-hit
  // effects (Incinerate). A creep under Despair takes more from every source; the spells a hit casts follow its damage.
  damage(t, c, amount, kind, atk, universal = false, label = undefined) {
    if (c.dead) return;
    const despair = c.despairUntil > this.time ? c.despairMult : 0;
    if (t && (kind === undefined || label === 'attack')) {
      const H = S.handlers(t.def), h = H.hit;
      if (h && (kind === undefined || H.labelled)) amount = h(this, t, c, amount);   // Despair's own hit is multiplied there
    }
    if (despair) amount *= despair;
    super.damage(t, c, amount, kind, atk, universal);
    if (this.pending.length && !this.casting) { const q = this.pending; this.pending = []; for (const fn of q) fn(); }
  }
  onKill(t, c) {
    super.onKill(t, c);
    if (t.kills % 10 === 0) S.refreshKills(this, t);
  }

  // ---------- holding ----------
  // The build phase holds every older tower (GEMTD_RULES.hold: not the rocks): no orders until the wave starts.
  hold(on) { for (const t of this.towers) t.held = on && !HOLD_EXCEPT.has(t.def.id); }

  // ---------- the wave ----------
  startWave() {
    const p = this.player, L = p.level;
    this.hold(false);
    p.stage = 'wave';
    const S = R.spawn, def = levelCreep(L);
    let hp = def.hp * S.creepsPerLevel, boss = null;
    if (L === R.boss.level) {
      boss = { at: R.boss.delay, def: this.rollBoss(), done: false };
      hp += boss.def.hp;
    }
    this.wave = { level: L, t0: this.time, def, spawned: 0, total: S.creepsPerLevel, boss, count: 0, damage: 0, hp,
      needed: L === R.levelEnds.bossLevel ? R.levelEnds.bossLevelDeaths : R.levelEnds.afterDeaths };
    this.say(this.slot, 'level', { n: L });
    if (L === R.finalLevel) this.say(null, 'finalLevel');
    this.emit({ type: 'wave', level: L });
    this.spawnDue();
  }
  // The boss's look (cosmetic: every form has the same stats): a d100 picks the row, then one of its units alike.
  rollBoss() {
    const T = R.boss.roll, [lo, hi] = T.die, d = lo + Math.floor(this.rng() * (hi - lo + 1));
    const row = T.table.find(x => d <= x.upTo) || T.table[T.table.length - 1];
    const id = row.units[Math.min(row.units.length - 1, Math.floor(this.rng() * row.units.length))];
    return GEMTD_BOSS_DEFS[gemKey(id)];
  }
  spawnDue() {
    const w = this.wave, S = R.spawn;
    if (!w || this.player.stage !== 'wave') return;
    const el = this.time - w.t0 + 1e-9;
    while (w.spawned < w.total && el >= S.delay + Math.floor(w.spawned / S.perWave) * S.period) { this.spawn(w.def); w.spawned++; }
    if (w.boss && !w.boss.done && el >= w.boss.at) { w.boss.done = true; this.spawn(w.boss.def); }
  }
  spawn(def) {
    const [c, r] = this.layout.spawn[0];
    const k = this.addCreep(def, { owner: this.slot, u: c + 0.5, v: r + 0.5 });
    k.level = this.wave.level;
    this.emit({ type: 'spawn', creep: k });
    return k;
  }
  // The damage dealt to this level's creeps: the full hit points of every finished one (minus what a leaked one had
  // left), and what the living have lost (docs/SPEC-gemtd.md, Scoring).
  levelDamage() {
    const w = this.wave;
    if (!w) return this.player.frozenDamage ?? 0;
    let d = w.damage;
    for (const c of this.creeps) if (!c.dead) d += c.maxHp - Math.max(0, c.hp);
    return d;
  }

  // ---------- movement: blocking ----------
  // A ground creep standing where its leg's goal can't be reached (a full wall) is teleported to that goal, its next
  // checkpoint, and the player is warned (GEMTD_RULES.block; owner decision 3: no path stands in for the engine's
  // attack order and its 3 s window).
  advance(c, step) {
    if (c.dead) return false;   // removed this step (a loss clears the field while the creeps move)
    if (!c.def.flying) {
      const leg = Math.min(c.leg || 0, this.legs - 1);
      if (this.flows[leg][this.tileOf(c)] >= INF) this.teleport(c, leg);
    }
    return super.advance(c, step);
  }
  teleport(c, leg) {
    const g = this.goals[leg][0], gc = g % this.cols;
    c.x = gc + 0.5; c.y = (g - gc) / this.cols + 0.5;
    this.stats.blocks++;
    this.emit({ type: 'block', creep: c, leg });
    if (this.match) this.match.message(this.slot, R.block.message);
  }

  // ---------- the field's hooks ----------
  // A leak: below the safe level a warning that counts toward the level; from it the player loses.
  arrive(c) {
    c.dead = true; c.leaked = true; this.stats.leaks++;
    this.emit({ type: 'leak', creep: c });
    const w = this.wave;
    if (!w || this.player.stage !== 'wave') return;
    w.damage += c.maxHp - Math.max(0, c.hp);
    if (w.level < R.leak.safeBelowLevel) { w.count++; this.say(this.slot, 'leaked'); }
    else this.lose();
  }
  // A kill pays the creep's bounty (WC3: the base plus its dice) to the player and counts toward the level.
  kill(c) {
    S.onDeath(this, c);   // Incinerate
    const d = c.def, gold = d.bountyMax > d.bounty ? d.bounty + Math.floor(this.rng() * (d.bountyMax - d.bounty + 1)) : d.bounty;
    this.player.gold += gold;
    this.stats.kills++;
    this.emit({ type: 'death', creep: c, gold });
    const w = this.wave;
    if (w && this.player.stage === 'wave') { w.count++; w.damage += c.maxHp; }
  }
  // From the safe level on, one leak loses: the spawn stops, the level's damage and time freeze, the player's creeps go.
  lose() {
    const p = this.player;
    p.frozenDamage = this.levelDamage();
    this.freezeDps();
    p.stage = 'lost'; p.lost = true; p.alive = false; p.lostAt = this.now();
    p.stop[p.level] = this.now();
    this.removeOwned(this.slot);
    this.missiles.length = 0; this.marks.length = 0; this.dots.length = 0;
    this.wave = null;
    this.say(null, 'lost');
    this.emit({ type: 'lost', level: p.level });
  }
  // The player has left for good (src/gemtd/match.js drop): like a loss without the message, the field freezes where it
  // stands (the level's damage and time kept for the ranking) and never runs again; a decided seat stays as it is.
  abandon() {
    const p = this.player;
    if (p.stage === 'lost' || p.stage === 'done' || p.stage === 'left') return;
    p.frozenDamage = this.levelDamage();
    if (this.wave) this.freezeDps();
    if (p.stage === 'wave') p.stop[p.level] = this.now();
    p.stage = 'left';
    this.removeOwned(this.slot);
    this.missiles.length = 0; this.marks.length = 0; this.dots.length = 0; this.pending.length = 0;
    this.wave = null; this.swapFirst = null;
    this.emit({ type: 'abandoned', level: p.level });
  }
  // A level that stops for good (a loss, a leaver): its damage per second as it stood is the board's from now on (the
  // map's DPS column keeps the lost level's, j 10438-10444).
  freezeDps() {
    const w = this.wave, el = w ? this.time - w.t0 : 0;
    this.lastDps = el > 0 ? this.levelDamage() / el : 0;
  }
  // The level is over: 5 + 2L gold, the next level, +1 Miner mana, and the next build phase (or the end, after the last).
  endLevel() {
    const p = this.player, w = this.wave, L = w.level;
    const el = this.time - w.t0;
    this.lastDps = el > 0 ? this.levelDamage() / el : 0;
    const gold = R.levelReward.base + R.levelReward.perLevel * L;
    p.gold += gold;
    p.stop[L] = this.now();
    p.level = L + 1;
    p.mana = Math.min(p.manaMax, p.mana + R.swap.manaPerLevel);
    this.wave = null;
    this.emit({ type: 'levelEnd', level: L, gold });
    if (L >= R.finalLevel) {
      p.stage = 'done'; p.finished = true; p.finishedAt = this.now();
      this.say(null, 'finished'); this.say(null, 'congratulations');
      return;
    }
    this.openBuild();
  }
  // A build phase: the round's lumber, the older towers held.
  openBuild() {
    const p = this.player;
    p.stage = 'build'; p.lumber = R.gemsPerRound;
    this.placed = []; this.firsts.clear(); this.progress.clear(); this.oneHit = null;
    this.hold(true);
    if (p.level > 1) this.say(this.slot, 'placeNew');
  }

  // ---------- simulation ----------
  step(dt, now) {
    this.time = now !== undefined ? now : this.time + dt;
    const st = this.player.stage;
    if (st === 'lost' || st === 'done' || st === 'left') return;
    // rocks whose Remove has run out go
    for (let k = this.towers.length - 1; k >= 0; k--) {
      const t = this.towers[k];
      if (t.removeAt !== undefined && t.removeAt <= this.time + 1e-9) { this.unplace(t); this.emit({ type: 'remove', tower: t }); }
    }
    if (st === 'wave') this.spawnDue();
    this.combat(dt);
    S.tick(this, burnMult);
    for (const t of this.towers) if (t.upgrade && t.building <= 1e-9) this.finishUpgrade(t);
    if (this.swapFirst && this.time >= this.swapUntil - 1e-9) { this.swapFirst = null; this.player.mana = SWAP_COST; this.emit({ type: 'swapCancelled' }); }
    for (const t of this.placed) if (t.def.class === 'random' && !t.removed && t.building <= 1e-9) this.finishGem(t);
    const w = this.wave;
    if (w && this.player.stage === 'wave' && w.count >= w.needed) this.endLevel();
  }
}
