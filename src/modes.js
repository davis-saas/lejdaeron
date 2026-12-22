// Which match a game is played with (docs/PLAN-maps.md, principle 2). A new mode is one entry here, not a flag on
// LtwMatch. createMatch is used by the vs Computer session (src/session_local.js), the vs Players host
// (src/net/host.js) and the tools; the vs Players replica (src/net/replica.js) builds no match: it mirrors the host's
// from START, whose options carry the map and, for a map's own rules, `rules`.
//
//   createMatch('ltw', { slots, seed, options })                      -> an LtwMatch on the lane map
//   createMatch('gemtd', { slots, seed, options })                    -> an LtwMatch on Gem TD's fields (Line Tower
//                                                                        Wars rules: the layouts tools/ltw_test.mjs checks)
//   createMatch('gemtd', { slots, seed, rules: 'gemtd' })             -> a GemMatch: Gem TD's own rules (src/gemtd/)
//   createMatch('gemtd', { slots, seed, options: { rules: 'gemtd' } }) -> the same (START's options carry the rules)
//
//   createMatch('ttw', { slots, seed, rules: 'ttw' })                 -> a TtwMatch: Tropical Tower Wars' own rules
//                                                                        (src/ttw/)
import { LtwMatch } from './match.js?v=435e1b9c1d03';
import { GemMatch } from './gemtd/match.js?v=435e1b9c1d03';
import { Bot } from './bot.js?v=435e1b9c1d03';
import { GemBot } from './gemtd/bot.js?v=435e1b9c1d03';
import { TtwMatch } from './ttw/match.js?v=435e1b9c1d03';
import { TtwBot } from './ttw/bot.js?v=435e1b9c1d03';
import { isMapId } from './maps.js?v=435e1b9c1d03';

// The match classes, by rule set.
export const MATCH_CLASSES = Object.freeze({ ltw: LtwMatch, gemtd: GemMatch, ttw: TtwMatch });
// The maps each rule set is played on.
const RULES_MAPS = Object.freeze({ ltw: ['ltw', 'gemtd', 'ttw'], gemtd: ['gemtd'], ttw: ['ttw'] });

// The rule set a match on `map` plays: opts.rules, else opts.options.rules, else Line Tower Wars'. Throws for a rule
// set that does not exist or is not played on that map.
export function rulesFor(map, opts = {}) {
  const want = (opts && opts.rules) ?? (opts && opts.options && opts.options.rules) ?? 'ltw';
  if (!Object.hasOwn(MATCH_CLASSES, want)) throw new Error('unknown rules ' + want);
  if (!RULES_MAPS[want].includes(map)) throw new Error(`the ${want} rules are not played on the ${map} map`);
  return want;
}

// opts: { slots, seed, rng, options, rules }, as the match class takes them. `map` falls back to options.map, then
// 'ltw'; an explicit `map` wins over options.map.
export function createMatch(map, opts = {}) {
  const id = map ?? (opts.options && opts.options.map) ?? 'ltw';
  if (!isMapId(id)) throw new Error('unknown map ' + id);
  const { rules, ...rest } = opts;
  const Cls = MATCH_CLASSES[rulesFor(id, opts)];
  return new Cls({ ...rest, map: id });
}

// The computer player for seat `slot` of `match`: a Gem TD bot on a GemMatch, a Tropical Tower Wars bot on a TtwMatch,
// the Line Tower Wars bot otherwise.
export function createBot(match, slot, difficulty = 'normal') {
  if (match instanceof TtwMatch) return new TtwBot(match, slot, difficulty);
  return match instanceof GemMatch ? new GemBot(match, slot, difficulty) : new Bot(match, slot, difficulty);
}
