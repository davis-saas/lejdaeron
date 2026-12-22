// The map layouts Line Tower Wars is played on (docs/SPEC-ltw.md, Map layouts): the straight lanes ('ltw', the default),
// Gem TD's fields ('gemtd', one per player, up to 8) and Tropical Tower Wars' areas ('ttw', up to 6). The rules are
// Line Tower Wars' on every map; a layout only gives the ground a player defends and the route creeps walk.
//
//   layoutFor('gemtd', 3)   -> the frozen layout slot 3 plays on (Teal's field)
//   layoutFor('ltw', 9)     -> LANE_LAYOUT (every slot of the lane map)
import { LTW_RULES } from './data/ltw.js?v=435e1b9c1d03';
import { MAP_LAYOUTS } from './data/maps.js?v=435e1b9c1d03';

export const MAP_IDS = ['ltw', 'gemtd', 'ttw'];
export const MAP_NAMES = { ltw: 'Line Tower Wars', gemtd: MAP_LAYOUTS.gemtd.name, ttw: MAP_LAYOUTS.ttw.name };
export const isMapId = (v) => typeof v === 'string' && MAP_IDS.includes(v);
// How many players a map takes (one area each; the lane map: every slot).
export const mapPlayers = (id) => id === 'ltw' ? LTW_RULES.maxSlots : isMapId(id) ? MAP_LAYOUTS[id].players : 0;

function freeze(L) {
  for (const k of ['mask', 'spawn', 'checkpoints', 'exit', 'fly']) {
    for (const v of L[k]) if (Array.isArray(v)) { for (const w of v) if (Array.isArray(w)) Object.freeze(w); Object.freeze(v); }
    Object.freeze(L[k]);
  }
  if (L.world) Object.freeze(L.world);
  if (L.source) Object.freeze(L.source);
  return Object.freeze(L);
}

// The lane map: 44 x 9, spawn zone u < 2, exit zone u >= 42 (spawnU, exitU), no walls, no checkpoints. `straight` marks
// it: the lane keeps its own spawn draws and its flyers fly straight down the lane (byte for byte what it always did).
function laneLayout() {
  const cols = LTW_RULES.laneLength, rows = LTW_RULES.laneWidth, S = LTW_RULES.spawnZone, E = LTW_RULES.exitZone;
  const mask = [], spawn = [], exit = [];
  for (let r = 0; r < rows; r++) {
    let s = '';
    for (let c = 0; c < cols; c++) s += c < S || c >= E ? ',' : '.';
    mask.push(s);
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < S; c++) spawn.push([c, r]);
  for (let r = 0; r < rows; r++) for (let c = E; c < cols; c++) exit.push([c, r]);
  return freeze({
    id: 'ltw', map: 'ltw', area: 0, name: 'Lane', color: null, cols, rows, mask, spawn, checkpoints: [], exit,
    fly: [[E, rows / 2]], world: null, straight: true, spawnU: S, exitU: E, route: E - S + 1, buildable: (E - S) * rows,
  });
}
export const LANE_LAYOUT = laneLayout();

const BY_ID = new Map([[LANE_LAYOUT.id, LANE_LAYOUT]]);
for (const m of Object.values(MAP_LAYOUTS)) for (const L of m.areas) BY_ID.set(L.id, freeze(L));
export const layoutById = (id) => (typeof id === 'string' && BY_ID.get(id)) || null;

// The layout slot `slot` plays on. Throws for an unknown map, or a slot the map has no area for.
export function layoutFor(map, slot) {
  if (!isMapId(map)) throw new Error('unknown map ' + map);
  const n = mapPlayers(map);
  if (!Number.isInteger(slot) || slot < 1 || slot > n) throw new Error(`${MAP_NAMES[map]} has room for ${n} players (slot ${slot})`);
  return map === 'ltw' ? LANE_LAYOUT : BY_ID.get(map + '-' + slot);
}
// Every map, for a lobby: [{ id, name, players }].
export const MAP_LIST = MAP_IDS.map(id => Object.freeze({ id, name: MAP_NAMES[id], players: mapPlayers(id) }));

function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
// A hash of every layout (part of the netcode's DATA_SIG): two builds with different ground never play together.
export const MAP_SIG = fnv([...BY_ID.values()].map(L => [L.id, L.cols, L.rows, L.mask.join(''), JSON.stringify(L.spawn),
  JSON.stringify(L.checkpoints), JSON.stringify(L.exit), JSON.stringify(L.fly)].join(';')).join('|'));
