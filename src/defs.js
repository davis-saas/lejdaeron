// Namespaced def keys (docs/PLAN-maps.md, principle 4). The three maps reuse the same raw WC3 ids for different units
// (Gem TD's h004 is not Line Tower Wars' h004), so stats, art and the netcode's index tables key a def on its
// namespaced key, never on the raw id:
//   - Line Tower Wars and Classic Defense keep their bare ids as keys (the legacy namespace ''): nothing they save, send
//     or draw changes.
//   - Gem TD defs are 'gem:<id>', Tropical Tower Wars defs 'ttw:<id>'.
// A def may carry `key` (its namespaced key) and `art` (the sprite it is drawn with); without them both are its id.
//
//   nsKey('gemtd', 'h004')        -> 'gem:h004'
//   splitKey('ttw:h003')          -> { ns: 'ttw', id: 'h003' }
//   namespaced('gemtd', GEMTD_TOWERS)  -> { 'gem:h004': { ...def, key: 'gem:h004' }, ... }
//   defKey(def), artKey(def)      -> what stats / protocol tables and sprites look the def up by

// The namespace prefix of every rule set ('' for the legacy one).
export const NAMESPACES = Object.freeze({ ltw: '', classic: '', gemtd: 'gem', ttw: 'ttw' });
const PREFIXES = new Set(Object.values(NAMESPACES).filter(Boolean));

// The key of raw id `id` in the namespace of rule set `set` (a set id, or a bare prefix such as 'gem').
export function nsKey(set, id) {
  if (typeof id !== 'string' || !id) throw new Error('bad def id ' + id);
  const ns = Object.hasOwn(NAMESPACES, set) ? NAMESPACES[set] : set;
  if (ns && !PREFIXES.has(ns)) throw new Error('unknown namespace ' + set);
  return ns ? ns + ':' + id : id;
}
// { ns, id } of a key: ns '' for a bare (legacy) key.
export function splitKey(key) {
  const i = typeof key === 'string' ? key.indexOf(':') : -1;
  return i < 0 ? { ns: '', id: key } : { ns: key.slice(0, i), id: key.slice(i + 1) };
}
// What a def is looked up by: in stats and protocol tables (defKey), and in the art manifest (artKey).
export const defKey = (def) => def.key ?? def.id;
export const artKey = (def) => def.art ?? def.id;

// A copy of a table of defs ({ id: def } or [def]) keyed by namespaced key, each def with its `key` set. The raw `id`
// stays (it is what the map's script and object data call the unit).
export function namespaced(set, table) {
  const out = {};
  for (const def of Array.isArray(table) ? table : Object.values(table)) {
    const key = nsKey(set, def.id);
    if (Object.hasOwn(out, key)) throw new Error('def key used twice: ' + key);
    out[key] = { ...def, key };
  }
  return out;
}
