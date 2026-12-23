// The vs Players wire protocol between the host (src/net/host.js) and every replica (src/net/replica.js).
// Every message is one ArrayBuffer whose first byte is its type. Control messages (lobby, chat, commands and their
// results) carry UTF-8 JSON after that byte; the state stream (FRAME), PING, PONG and WATCH are binary, little endian,
// with LEB128 varints. Both sides index towers, units, shop units and tech buildings by their position in the index
// tables of the match's map (tablesFor(options.map): defs keyed by namespaced key, src/defs.js) and run lanes of the same
// size, so DATA_SIG (a hash of every map's tables, the lane size, every map layout (MAP_SIG) and PROTO) must match or the
// host refuses the join (a page of a build with 8-row lanes cannot play with one that has 9). The map a match is played
// on travels in START (options.map and layouts { slot: layout id }): the host and every replica pick its tables from it.
// Every index into a table is a uv.
//
// A FRAME (host -> one client) is a delta against what that client already has:
//   u8 FRAME, u8 flags (FULL, BOARD, SHOP, MEVENTS, PHASE, TECH, ARCADE, GEM), uv seq, u32 tick
//   [PHASE]   u8 phase (index in PHASES: the build phase, playing, won, over), u8 winner (0 = none), u8 '-onextra' on,
//             u8 its slot (0 = none)
//   [BOARD]   u8 n, n x player:  u8 slot, u8 bits (alive, left, kicked), num gold, num income, num lives, num lumber,
//                                num wisps, num kills, u8 eliminatedBy (0 = none), and the lane's stats: num creeps
//                                killed, num leaks, num towers built, num towers destroyed
//   [TECH]    u8 n, n x player:  u8 slot, u8 bits (eliminated, label), [num eliminatedAt], [str label],
//                                u8 k, k x uv tech building (index in tech), u8 k, k x num training doneAt
//   [SHOP]    u8 n, n x stock:   uv unit (index in sold), u8 count, u8 bits (open, has next), [u32 next tick]
//   [ARCADE]  the player's own Arcade lumber stock: u8 count, u8 bits (open, has next), [u32 next tick]
//   [GEM]     Gem TD's own rules (START options.rules 'gemtd', in place of BOARD, TECH, SHOP and ARCADE): every player's
//             round, level and Mine, written by src/net/gem.js (writeGemBlock; the bytes are described there)
//   [OWN]     the same bit for Tropical Tower Wars' own rules (options.rules 'ttw'): the rounds, the two teams, every
//             player's numbers and my team's purses, stock and buildings, written by src/net/ttw.js (writeTtwBlock)
//   u8 lanes, per lane: u8 slot, u8 bits (TOWERS, CREEPS, TSTATS, EVENTS)
//     [TOWERS] uv base version, uv version, uv n, n x tower, uv removed, removed x uv (id * 2 + destroyed)
//              tower: uv id, uv def (index in towers), u8 c, u8 r, u8 bits (selling, building), [u8 building, u8 buildTotal] x 1/250 s,
//                     [u8 sell delay x 1/250 s], num spent, uv hp (rounded up), uv maxHp, uv kills
//                     (Gem TD's rules: src/net/gem.js writeGemTower, with the tower's round state; Tropical Tower Wars':
//                     src/net/ttw.js writeTtwTower)
//     [CREEPS] u8 ticks between this lane's updates, uv n, the lane's whole creep list sorted by id: uv id delta,
//              u8 mask (NEW, ABS, DELTA, HP, FLAGS, TARGET)
//              NEW: uv unit (index in units), u8 owner, num maxHp, u16 x, u16 y, u16 hp, uv flags   ABS: u16 x, u16 y
//              DELTA: sv dx, sv dy   HP: u16   FLAGS: uv (CF bits, the leg above CF_LEG_SHIFT)   TARGET: uv what it attacks (0 none, creep id * 2, tower
//              id * 2 + 1)   (x, y in 1/64 tile; hp as a fraction of maxHp x 65535)
//              A creep the client had that is missing from the list is gone.
//     [TSTATS] uv n, n x (uv id, uv hp, uv kills): towers whose hit points or kills changed (same cadence as creeps)
//              (Gem TD's rules: uv id, uv kills, uv mana, rounded; Tropical Tower Wars': uv id, uv kills)
//     [EVENTS] uv n, n x (u8 ticks before the frame tick, u8 code, fields): the watched lane's combat events (Gem TD's
//              rules: the player's own field's too, whichever is watched; Tropical Tower Wars': my team's half's)
//   Under Tropical Tower Wars' rules the lanes are the two halves, their "slot" the team (1 or 2); the enemy's half is not
//   sent while the map's fog masks it (src/net/ttw.js ttwHidden).
//   [MEVENTS] str JSON: match events since the last frame, each with its tick
// Seq numbers let a client spot a lost frame and ask for a FULL one (C.RESYNC).
// Joining: HELLO { v, data, name, nonce, token | rejoin } -> WELCOME { you, token, phase, proof } or ERROR { fatal,
// message, proof }; a player with a rejoin token first sends { rejoin: true } without it and gets PROOF { proof }, then
// sends the token. Every proof is the host's signature for that nonce (src/net/auth.js).
import { TOWERS } from '../data/towers.js?v=699a447cb7ee';
import { LTW_UNITS, LTW_SHOPS, LTW_TECH_ORDER, LTW_RULES } from '../data/ltw.js?v=699a447cb7ee';
import { MAP_SIG, MAP_IDS, isMapId } from '../maps.js?v=699a447cb7ee';
import { defKey } from '../defs.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS, GEMTD_CREEP_DEFS, GEMTD_BOSS_DEFS, GEMTD_ROCK_DEF, GEMTD_RANDOM_GEM_DEF, GEMTD_MINER_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { GEMTD_RULES, GEMTD_ABILITIES } from '../data/gemtd.js?v=699a447cb7ee';
import { TTW_TOWER_DEFS, TTW_BLOCK_DEF, TTW_CREEP_DEFS, TTW_READY_RACES, TTW_ASSUMED } from '../data/ttw_defs.js?v=699a447cb7ee';
import { TTW_RULES, TTW_START, TTW_SHRINES, TTW_CONSTANTS, TTW_DAMAGE, TTW_MAP, TTW_AREAS, TTW_RECTS, TTW_ROUTES, TTW_SPAWNS, TTW_LINKS, TTW_TERRAIN } from '../data/ttw.js?v=699a447cb7ee';
import { TTW_RACES, TTW_RACE_UNITS, TTW_RESEARCHES, TTW_ABILITIES } from '../data/ttw_races.js?v=699a447cb7ee';

export const PROTO = 9;
export const C = { HELLO: 1, LOBBY: 2, CMD: 3, WATCH: 4, PING: 5, RESYNC: 6, LEAVE: 7 };                  // client -> host
export const H = { WELCOME: 16, LOBBY: 17, CHAT: 18, START: 19, FRAME: 20, RESULT: 21, PONG: 22, END: 23, ERROR: 24, PROOF: 25 };
export const F = { FULL: 1, BOARD: 2, SHOP: 4, MEVENTS: 8, PHASE: 16, TECH: 32, ARCADE: 64, GEM: 128, OWN: 128 };   // frame flags (OWN: the block of a map's own rules)
export const LB = { TOWERS: 1, CREEPS: 2, EVENTS: 4, TSTATS: 8 };                                        // lane block
export const CM = { NEW: 1, ABS: 2, DELTA: 4, HP: 8, FLAGS: 16, TARGET: 32 };                            // creep mask
// Creep flags: what the renderer needs from slow, stun, poison, aura and true sight, reincarnation, and which creep
// aura bonuses apply this tick (each bonus has one value in the data, so a bit carries it).
export const CF = { SLOW: 1, STUN: 2, POISON: 4, PSLOW: 8, AURA: 16, SEEN: 32, REVIVE: 64,
  MOVE: 128, ATK: 256, DMG: 512, REGEN: 1024, RPCT: 2048 };
// The bits above CF_LEG_SHIFT carry the creep's leg (the checkpoint it heads for on a map with checkpoints, 0 to 15), so
// the replica's placement checks test the same goals as the host's.
export const CF_LEG_SHIFT = 12;
// Lane event codes. Creeps travel as refs (see writeEvents in host.js), "fix" numbers in 1/16 steps:
//   shot: uv tower, ref target   impact: uv tower, ref creep, u16 x, u16 y   death: ref, num gold, u8 fix, u8 to
//   leak, bash, reborn: ref   spawn: ref, ref from   build, upgrade, selling: uv tower   sell: uv tower, num gold
//   removeTower: uv tower, u8 destroyed   removeCreep: ref   attack: ref creep, what (u8 0 none / 1 tower + uv id /
//   2 creep + ref)   damaged: uv tower, ref creep, fix amount, fix hp   hurt: ref creep, ref by, u8 owner, fix amount,
//   fix hp   destroyed: uv tower, ref by, u8 reason   blast: u16 x, u16 y, u8 owner, num radius, ref creep
//   reincarnate: ref, num at   evade: ref creep, ref by   other: str JSON (an event this version doesn't know)
//   (a creep ref the client never had carries uv unit, u8 owner, u16 x, u16 y)
export const EV = { shot: 1, impact: 2, death: 3, leak: 4, build: 5, upgrade: 6, sell: 7, selling: 8, bash: 9, spawn: 10,
  removeTower: 11, removeCreep: 12, attack: 13, damaged: 14, hurt: 15, destroyed: 16, blast: 17, reincarnate: 18,
  reborn: 19, evade: 20, other: 255 };
export const DESTROY_REASONS = ['attack', 'deathDamage', 'destroy'];
export const PHASES = ['prep', 'playing', 'won', 'over'];
export const Q = 64;                                   // position quantum: 1/64 tile
export const HPQ = 65535;
export const BT = 250;                                 // build and sell timers: 1/250 s
export const FIX = 16;                                 // damage amounts and hit points in events: 1/16

// Index tables shared by both ends, one set per map: { towers: [def], towerIndex: { key: i }, units: [def],
// unitIndex, sold: [unit key], soldIndex, tech: [tech key], techIndex }. Defs are indexed by namespaced key (defKey).
function indexOf(keys) { return Object.freeze(Object.fromEntries(keys.map((k, i) => [k, i]))); }
function makeTables({ towers, units, sold, tech }) {
  const T = { towers: Object.values(towers), units: Object.values(units), sold: sold.slice(), tech: tech.slice() };
  T.towerIndex = indexOf(T.towers.map(defKey)); T.unitIndex = indexOf(T.units.map(defKey));
  T.soldIndex = indexOf(T.sold); T.techIndex = indexOf(T.tech);
  for (const k of ['towers', 'units', 'sold', 'tech']) Object.freeze(T[k]);
  return Object.freeze(T);
}
export const LTW_NET_TABLES = makeTables({ towers: TOWERS, units: LTW_UNITS, sold: LTW_SHOPS.flatMap(s => s.units), tech: LTW_TECH_ORDER });
// Gem TD's own rules (GemMatch, docs/PLAN-maps.md Phase 6): every tower the round can make (the gems, specials and
// slates, the Mazing Rock, the Random Gem) and every creep (the 50 levels and the bosses), by namespaced key (gem:*).
export const GEM_NET_TABLES = makeTables({
  towers: { ...GEMTD_TOWER_DEFS, [GEMTD_ROCK_DEF.key]: GEMTD_ROCK_DEF, [GEMTD_RANDOM_GEM_DEF.key]: GEMTD_RANDOM_GEM_DEF },
  units: { ...GEMTD_CREEP_DEFS, ...GEMTD_BOSS_DEFS }, sold: [], tech: [] });
// Tropical Tower Wars' own rules (TtwMatch, docs/PLAN-maps.md Phase 11): every tower of the playable races in its base
// form (the replica works out a player's tech variants itself), a leaver's block, and every creep and boss (ttw:*).
export const TTW_NET_TABLES = makeTables({ towers: { ...TTW_TOWER_DEFS, [TTW_BLOCK_DEF.key]: TTW_BLOCK_DEF }, units: TTW_CREEP_DEFS, sold: [], tech: [] });
// Line Tower Wars' rules play on every map (src/modes.js) with its tables; a map's own rules (START's options.rules) bring
// their own tables here (keyed by namespaced key, so they never collide with these).
const MAP_TABLES = Object.freeze({ ltw: LTW_NET_TABLES, gemtd: LTW_NET_TABLES, ttw: LTW_NET_TABLES });
const RULE_TABLES = Object.freeze({ gemtd: Object.freeze({ gemtd: GEM_NET_TABLES }), ttw: Object.freeze({ ttw: TTW_NET_TABLES }) });
// The tables a match on `map` (START's options.map; undefined: the lane map) under `rules` (START's options.rules;
// undefined: Line Tower Wars') is streamed with; null for a map or rule set this build can't stream.
export function tablesFor(map = 'ltw', rules = 'ltw') {
  if (!isMapId(map)) return null;
  if (rules === undefined || rules === null || rules === 'ltw') return Object.hasOwn(MAP_TABLES, map) ? MAP_TABLES[map] : null;
  const R = Object.hasOwn(RULE_TABLES, rules) ? RULE_TABLES[rules] : null;
  return R && Object.hasOwn(R, map) ? R[map] : null;
}
// The lane map's tables under their old names.
export const TOWER_IDS = LTW_NET_TABLES.towers.map(defKey);
export const TOWER_INDEX = LTW_NET_TABLES.towerIndex;
export const UNIT_IDS = LTW_NET_TABLES.units.map(defKey);
export const UNIT_INDEX = LTW_NET_TABLES.unitIndex;
export const SOLD = LTW_NET_TABLES.sold;
export const SOLD_INDEX = LTW_NET_TABLES.soldIndex;
export const TECH_IDS = LTW_NET_TABLES.tech;
export const TECH_INDEX = LTW_NET_TABLES.techIndex;
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const tablesSig = (T) => [T.towers.map(defKey).join(','), T.units.map(defKey).join(','), T.sold.join(','), T.tech.join(',')].join('|');
// Gem TD's numbers (its rules, abilities and every tower, creep and boss def): two builds whose generated data differ
// only in a number would otherwise pass HELLO, and the replica's whyNot answers, gemActions and costs (its own engine
// code on the mirrored state) would disagree with what the host accepts.
export const GEM_SIG = fnv(JSON.stringify([GEMTD_RULES, GEMTD_ABILITIES, GEMTD_TOWER_DEFS, GEMTD_CREEP_DEFS, GEMTD_BOSS_DEFS,
  GEMTD_ROCK_DEF, GEMTD_RANDOM_GEM_DEF, GEMTD_MINER_DEF]));
// Tropical Tower Wars' numbers, for the same reason: its rules, start, shrines and constants, the island its halves are
// built from, the playable races with every unit, research and ability, the adapted defs and the values assumed.
export const TTW_SIG = fnv(JSON.stringify([TTW_RULES, TTW_START, TTW_SHRINES, TTW_CONSTANTS, TTW_DAMAGE, TTW_MAP, TTW_AREAS, TTW_RECTS, TTW_ROUTES, TTW_SPAWNS,
  TTW_LINKS, TTW_TERRAIN, TTW_READY_RACES, TTW_RACES, TTW_RACE_UNITS, TTW_RESEARCHES, TTW_ABILITIES, TTW_TOWER_DEFS, TTW_BLOCK_DEF, TTW_CREEP_DEFS, TTW_ASSUMED]));
export const DATA_SIG = fnv([PROTO, ...MAP_IDS.map(m => m + ':' + tablesSig(tablesFor(m))),
  ...Object.entries(RULE_TABLES).flatMap(([rules, maps]) => Object.keys(maps).map(m => rules + '/' + m + ':' + tablesSig(tablesFor(m, rules)))),
  LTW_RULES.laneLength + 'x' + LTW_RULES.laneWidth, MAP_SIG, GEM_SIG, TTW_SIG].join('|'));

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: false });

// ---------------------------------------------------------------------------------------------------- binary
export class Writer {
  constructor(size = 512) { this.buf = new ArrayBuffer(size); this.dv = new DataView(this.buf); this.b = new Uint8Array(this.buf); this.n = 0; }
  need(k) {
    if (this.n + k <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2; while (size < this.n + k) size *= 2;
    const b = new Uint8Array(size); b.set(this.b.subarray(0, this.n));
    this.buf = b.buffer; this.b = b; this.dv = new DataView(this.buf);
  }
  u8(v) { this.need(1); this.b[this.n++] = v; return this; }
  u16(v) { this.need(2); this.dv.setUint16(this.n, v, true); this.n += 2; return this; }
  u32(v) { this.need(4); this.dv.setUint32(this.n, v >>> 0, true); this.n += 4; return this; }
  f64(v) { this.need(8); this.dv.setFloat64(this.n, v, true); this.n += 8; return this; }
  uv(v) {   // unsigned varint, 0 to 2^53
    this.need(8);
    while (v >= 128) { this.b[this.n++] = (v % 128) | 128; v = Math.floor(v / 128); }
    this.b[this.n++] = v;
    return this;
  }
  sv(v) { return this.uv(v >= 0 ? v * 2 : -v * 2 - 1); }   // zigzag
  fix(v) { return this.uv(Number.isFinite(v) && v > 0 ? Math.round(v * FIX) : 0); }   // a non-negative number in 1/16
  // Any number: integers as a tagged zigzag varint, everything else as a float64.
  num(v) {
    if (Number.isInteger(v) && Math.abs(v) < 2 ** 50) return this.uv((v >= 0 ? v * 2 : -v * 2 - 1) * 2);
    return this.uv(1).f64(Number.isFinite(v) ? v : 0);
  }
  str(s) { const b = enc.encode(s); this.uv(b.length); this.need(b.length); this.b.set(b, this.n); this.n += b.length; return this; }
  pos() { return this.n; }
  patch8(at, v) { this.b[at] = v; }
  finish() { return this.buf.slice(0, this.n); }
}

// Reads with bounds checks: a short or corrupt message throws a RangeError, never reads past the end.
export class Reader {
  constructor(buf, at = 0) { this.dv = new DataView(buf); this.b = new Uint8Array(buf); this.n = at; }
  get left() { return this.b.length - this.n; }
  u8() { if (this.n >= this.b.length) throw new RangeError('short message'); return this.b[this.n++]; }
  u16() { const v = this.dv.getUint16(this.n, true); this.n += 2; return v; }
  u32() { const v = this.dv.getUint32(this.n, true); this.n += 4; return v; }
  f64() { const v = this.dv.getFloat64(this.n, true); this.n += 8; return v; }
  uv() {
    let v = 0, k = 1;
    for (let i = 0; i < 8; i++) { const b = this.u8(); v += (b & 127) * k; if (b < 128) return v; k *= 128; }
    throw new RangeError('bad varint');
  }
  sv() { const v = this.uv(); return v % 2 ? -(v + 1) / 2 : v / 2; }
  fix() { return this.uv() / FIX; }
  num() {
    const v = this.uv();
    if (v === 1) return this.f64();
    const z = v / 2; return z % 2 ? -(z + 1) / 2 : z / 2;
  }
  str(max = 1 << 20) {
    const len = this.uv();
    if (len > max || len > this.left) throw new RangeError('bad string');
    const s = dec.decode(this.b.subarray(this.n, this.n + len)); this.n += len; return s;
  }
}

// ---------------------------------------------------------------------------------------------------- messages
export function jsonMsg(type, obj) {
  const body = enc.encode(JSON.stringify(obj));
  const b = new Uint8Array(body.length + 1); b[0] = type; b.set(body, 1);
  return b.buffer;
}
// { type, json } for control messages, { type, r } (a Reader past the type byte) for binary ones; null if unreadable.
export function readMsg(buf, max = Infinity) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < 1 || buf.byteLength > max) return null;
  const type = new Uint8Array(buf, 0, 1)[0];
  if (BINARY.has(type)) return { type, r: new Reader(buf, 1) };
  try {
    const json = JSON.parse(dec.decode(new Uint8Array(buf, 1)));
    return json && typeof json === 'object' && !Array.isArray(json) ? { type, json } : null;
  } catch { return null; }
}
const BINARY = new Set([C.WATCH, C.PING, C.RESYNC, C.LEAVE, H.FRAME, H.PONG]);
export const binMsg = (type) => new Writer(16).u8(type);

// ---------------------------------------------------------------------------------------------------- input hygiene
// Strips control, zero-width, bidi-override and private-use characters, folds whitespace and caps the length, so a
// name or chat line from a peer can't break the layout or impersonate system text. Angle brackets become look-alikes
// so text is harmless even if a UI ever puts it into innerHTML.
const STRIP = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\ufff0-\\uffff]' +
  '|[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]|\\udb40[\\udc00-\\udfff]|[\\udb80-\\udbff][\\udc00-\\udfff]', 'g');
export function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  s = s.slice(0, max * 4).normalize('NFC').replace(/\s+/g, ' ').replace(STRIP, '').replace(/</g, '\u2039').replace(/>/g, '\u203a').replace(/ +/g, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}
export const cleanName = (s) => cleanText(s, 16);
export const cleanChat = (s) => cleanText(s, 255);   // the map's chat line, as Match.command cuts it
export const isId = (s) => typeof s === 'string' && s.length > 0 && s.length <= 8 && /^[A-Za-z0-9]+$/.test(s);
export const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
