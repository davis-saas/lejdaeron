// Draws a Line Tower Wars match on a map layout (docs/SPEC-ltw.md "Map layouts": Gem TD, Tropical Tower Wars) as one
// world: every player's area in its real place on the map (each layout's `world` position), the ground between them,
// the spawns, Gem TD's checkpoints and the exits. Lane-local x, y (a layout's tile c, r: x east, y south) are drawn
// through a per-area translation, so every sprite helper of the lane renderer (src/client/lanes.js) works unchanged.
//
// World tiles: `plan.ref` is the WC3 point at the centre of world tile (0, 0) (the westmost area's x, the northmost
// area's y); an area's tile (c, r) is world tile (ox + c, oy + r).
// The ground between the areas comes from the map's own pathing (GEMTD_MAP, TTW_TERRAIN), loaded with the renderer;
// until it is in (or without it) only the areas are drawn. When the art pipeline has a ground for the map
// (manifest.maps[id]: { ground, x0, y0, x1, y1 (world tiles), layout: [{type, x, y, flip, z}] }) it is drawn instead.
//
// Per frame: the ground chunks in view (made at the current zoom, LRU), the area marks (dimmed areas of absent or
// eliminated players, spawn and exit glows, checkpoint runes), then one depth sort of every area's towers, creeps,
// corpses and tech area with the props in view, then missiles, particles and bars per area, then the name plates.
import { P, K, TK, sx, sy, hexA } from '../render.js?v=699a447cb7ee';
import { SIN, TOP, TILE } from '../level.js?v=699a447cb7ee';
import { mulberry32 } from '../rng.js?v=699a447cb7ee';
import { art, loadImage } from '../assets.js?v=699a447cb7ee';
import { canvasScale, LIGHT } from '../device.js?v=699a447cb7ee';
import { LaneRenderer, mirrorPattern } from './lanes.js?v=699a447cb7ee';
import { PLAYER_HEX, PLAYER_TEXT, botNamed } from './common.js?v=699a447cb7ee';
import { layoutFor, mapPlayers } from '../maps.js?v=699a447cb7ee';

const WT = 128;                 // WC3 units per tile
const CH = 16;                  // tiles per ground chunk side
const MAX_CHUNKS = 96;          // chunks kept (LRU)
const FAR_UP = 30;              // device px per tile from which the map art's tiles are drawn (its far image below)
const TILE_KEEP = LIGHT ? 24 : 40;   // map art tiles kept decoded
const BUILDS = 8;               // ground chunks made again per frame after a zoom
const CHUNK_PX = (LIGHT ? 16 : 64) * 1e6;   // and their pixels at most (4 bytes each)
const REACH = 3.2 * P;          // how far tall sprites reach above their tile (logical px), for culling
const DARK = '#070906';
// Where an area's name plate sits: the north-west corner of its largest piece of buildable ground (not a walled-off
// pocket, the forest or ground another area shares), as [c, r].
function plateTile(L) {
  const { cols, rows, mask } = L, seen = new Uint8Array(cols * rows);
  let best = null, bestN = 0;
  for (let i = 0; i < cols * rows; i++) {
    const c0 = i % cols, r0 = (i - c0) / cols;
    if (seen[i] || mask[r0][c0] !== '.') continue;
    const q = [i]; seen[i] = 1;
    let n = 0, nw = i;
    while (q.length) {
      const j = q.pop(), c = j % cols, r = (j - c) / cols; n++;
      if (c + r < (nw % cols) + Math.floor(nw / cols)) nw = j;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = c + dc, nr = r + dr, k = nr * cols + nc;
        if (nc >= 0 && nr >= 0 && nc < cols && nr < rows && !seen[k] && mask[nr][nc] === '.') { seen[k] = 1; q.push(k); }
      }
    }
    if (n > bestN) { bestN = n; best = [nw % cols, Math.floor(nw / cols)]; }
  }
  return best || [0, 0];
}
// The commonest colour of an image's outer border (a few px; the mean of its most frequent coarse bucket), as an
// rgb() string; DARK if it cannot be read.
function rimColour(img) {
  try {
    const n = 64, c = document.createElement('canvas'); c.width = c.height = n;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data, B = new Map();
    for (let y = 0; y < n; y++) for (let i = 0; i < n; i++) {
      if (y > 1 && y < n - 2 && i > 1 && i < n - 2) continue;
      const o = (y * n + i) * 4, k = (d[o] >> 5) * 64 + (d[o + 1] >> 5) * 8 + (d[o + 2] >> 5);
      const b = B.get(k) || B.set(k, [0, 0, 0, 0]).get(k);
      b[0] += d[o]; b[1] += d[o + 1]; b[2] += d[o + 2]; b[3]++;
    }
    let best = null; for (const b of B.values()) if (!best || b[3] > best[3]) best = b;
    return `rgb(${Math.round(best[0] / best[3])},${Math.round(best[1] / best[3])},${Math.round(best[2] / best[3])})`;
  } catch { return DARK; }
}
const SHADOWS_FROM = 30;
// ground kinds
const OUT = 0, BLOCK = 1, WALK = 2, BUILD = 3, SHALLOW = 4, DEEP = 5, SAND = 6, STONE = 7;
const byKey = (a, b) => a.key - b.key;
const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const MASK_KIND = { '.': BUILD, ',': WALK, '#': BLOCK, 'o': WALK };

// ---------------------------------------------------------------- the plan of a map
// { id, ref, areas: [area], bySlot: Map, bounds: [x0, y0, x1, y1] (world tiles) }; area: { slot, L (layout), ox, oy,
// cols, rows, spawn {x, y}, exit {x, y}, checkpoints [{x, y}], tech [[x, y]] }. layoutOf(slot): the areas' layouts
// (Line Tower Wars' map layouts by default; Gem TD's own game passes its fields, src/gemtd/field.js gemLayout), n: how
// many areas the map has.
export function worldPlan(mapId, layoutOf = (s) => layoutFor(mapId, s), n = mapPlayers(mapId)) {
  const layouts = [];
  for (let s = 1; s <= n; s++) layouts.push(layoutOf(s));
  const ref = { x: Math.min(...layouts.map(L => L.world.x)), y: Math.max(...layouts.map(L => L.world.y)) };
  const areas = layouts.map((L, i) => {
    const ox = Math.round((L.world.x - ref.x) / WT), oy = Math.round((ref.y - L.world.y) / WT);
    const centre = (tiles) => {
      if (!tiles || !tiles.length) return null;
      let x = 0, y = 0;
      for (const [c, r] of tiles) { x += c + 0.5; y += r + 0.5; }
      return { x: x / tiles.length, y: y / tiles.length };
    };
    const a = { slot: i + 1, L, ox, oy, cols: L.cols, rows: L.rows, spawn: centre(L.spawn), exit: centre(L.exit),
      spawns: spawnGroups(L.spawn), checkpoints: (L.checkpoints || []).map(centre).filter(Boolean) };
    a.tech = techSpots(L);
    return a;
  });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of areas) { x0 = Math.min(x0, a.ox); y0 = Math.min(y0, a.oy); x1 = Math.max(x1, a.ox + a.cols); y1 = Math.max(y1, a.oy + a.rows); }
  return { id: mapId, ref, areas, bySlot: new Map(areas.map(a => [a.slot, a])), bounds: [x0, y0, x1, y1] };
}
// The centres of a layout's spawn tiles in connected groups (a TTW middle area is fed from two rects).
function spawnGroups(tiles) {
  const left = new Set(tiles.map(([c, r]) => c + ',' + r)), out = [];
  for (const [c, r] of tiles) {
    if (!left.has(c + ',' + r)) continue;
    const q = [[c, r]], g = [];
    left.delete(c + ',' + r);
    while (q.length) {
      const [a, b] = q.pop(); g.push([a, b]);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = (a + dc) + ',' + (b + dr); if (left.has(k)) { left.delete(k); q.push([a + dc, b + dr]); } }
    }
    let x = 0, y = 0;
    for (const [a, b] of g) { x += a + 0.5; y += b + 0.5; }
    out.push({ x: x / g.length, y: y / g.length });
  }
  return out;
}
// The tech area of a map layout: 15 spots (tech buildings, then wisps) on unbuildable ground of the area away from the
// creeps' way, nearest the area's north-west corner; where the area has too few, a row just north of it.
function techSpots(L) {
  const route = new Set([...(L.spawn || []), ...(L.exit || []), ...(L.checkpoints || []).flat()].map(([c, r]) => c + ',' + r));
  const free = [];
  const at = (c, r) => (r >= 0 && r < L.rows && c >= 0 && c < L.cols ? L.mask[r][c] : '#');
  for (let r = 0; r < L.rows; r++) for (let c = 0; c < L.cols; c++) {
    if (at(c, r) !== '#') continue;
    // a wall tile next to the area's ground, with walls on both sides along the row (room for the sprite)
    let near = false;
    for (let dr = -1; dr <= 1 && !near; dr++) for (let dc = -1; dc <= 1; dc++) if (at(c + dc, r + dr) !== '#' && !route.has((c + dc) + ',' + (r + dr))) near = true;
    if (near && at(c - 1, r) === '#' && at(c + 1, r) === '#') free.push([c + 0.5, r + 0.75]);
  }
  free.sort((a, b) => (a[1] + a[0] * 0.25) - (b[1] + b[0] * 0.25));
  const spots = [];
  for (const p of free) {
    if (spots.length >= 15) break;
    if (spots.some(q => Math.abs(q[0] - p[0]) < 1.05 && Math.abs(q[1] - p[1]) < 0.9)) continue;
    spots.push(p);
  }
  for (let k = 0; spots.length < 15; k++) spots.push([0.6 + (k % 12) * 1.1, -0.45 - Math.floor(k / 12) * 0.95]);
  return spots;
}

// ---------------------------------------------------------------- the map art (manifest 'maps', tools/blender/maps.py)
// The ground the art pipeline rendered for a map: { w, h (manifest px), x0, y0 (its map tiles), top, world {x, y} (the
// WC3 point at the corner of its map tile 0, 0), sets {normal, light: {tiles [[file, x, y, w, h]]}}, far, overview,
// layout [{type, x, y, flip, z}] (map tiles) }. Pixel (px, py) shows map tile (x0 + px / 96, y0 + (py / 96 - top) / SIN).
// Returned with the set this device loads (q: its px per manifest px, as the ground's), the offset of its map tiles in
// world tiles (ox, oy) and the image's corner in logical px (X0, Y0); null without it.
function mapArtOf(man, plan) {
  const A = man.maps && man.maps[plan.id];
  if (!A || !A.sets || !A.world || !A.far) return null;
  const set = (LIGHT && A.sets.light) || A.sets.normal || A.sets.light;
  if (!set || !set.tiles || !set.tiles.length) return null;
  const ox = (A.world.x - (plan.ref.x - WT / 2)) / WT, oy = ((plan.ref.y + WT / 2) - A.world.y) / WT;
  return { ...A, set, q: set.scale || 1, ox, oy, X0: sx(ox + A.x0), Y0: sy(oy + A.y0) - (A.top || 0) * P };
}

// ---------------------------------------------------------------- the map's own ground (between the areas)
// { cols, rows, ox, oy (world tile of its tile 0, 0), kinds: Uint8Array } from the extracted map data.
export async function loadBackground(plan) {
  try {
    if (plan.id === 'gemtd') {
      const { GEMTD_MAP: M } = await import('../data/gemtd.js?v=699a447cb7ee');
      const kinds = new Uint8Array(M.cols * M.rows);
      for (let r = 0; r < M.rows; r++) for (let c = 0; c < M.cols; c++) kinds[r * M.cols + c] = MASK_KIND[M.mask[r][c]] ?? BLOCK;
      return { cols: M.cols, rows: M.rows, ox: Math.round((M.origin[0] - plan.ref.x) / WT), oy: Math.round((plan.ref.y - M.origin[1]) / WT), kinds };
    }
    if (plan.id === 'ttw') {
      const { TTW_TERRAIN: T, TTW_MAP: TM } = await import('../data/ttw.js?v=699a447cb7ee');
      const kinds = new Uint8Array(T.cols * T.rows), Ly = T.layers, pl = TM.playable;
      const texKind = (ch) => {
        const name = T.textures[ch.charCodeAt(0) - 97] || '';
        return name === 'Zsan' ? SAND : name === 'Ztil' || name === 'Zbks' || name === 'Zbkl' ? STONE : name === 'Zgrs' || name === 'Zvin' ? BUILD : WALK;
      };
      for (let r = 0; r < T.rows; r++) for (let c = 0; c < T.cols; c++) {
        const R = T.rows - 1 - r;   // north up
        let k;
        if (c < pl.c0 || c >= pl.c1 || r < pl.r0 || r >= pl.r1) k = OUT;
        else if (Ly.water[r][c] === '2') k = DEEP;
        else if (Ly.walk[r][c] !== '1') k = Ly.water[r][c] === '1' ? SHALLOW : BLOCK;
        else if (Ly.water[r][c] === '1') k = SHALLOW;
        else if (Ly.build[r][c] === '1') k = texKind(Ly.tex[r][c]) === SAND ? SAND : BUILD;
        else k = texKind(Ly.tex[r][c]);
        if (k === BUILD && Ly.build[r][c] !== '1') k = WALK;
        kinds[R * T.cols + c] = k;
      }
      // tile (0, 0) north-up has its centre at (x0 + 64, y0 + 128 (rows - 1) + 64)
      const cx = T.x0 + WT / 2, cy = T.y0 + WT * (T.rows - 1) + WT / 2;
      return { cols: T.cols, rows: T.rows, ox: Math.round((cx - plan.ref.x) / WT), oy: Math.round((plan.ref.y - cy) / WT), kinds, trees: treesOf(T, plan) };
    }
  } catch (err) { console.warn('map ground:', err.message); }
  return null;
}
// TTW's trees (TTW_TERRAIN.trees {id: [[x, y, scale %]]}) in world tiles, for the fallback props.
function treesOf(T, plan) {
  const out = [];
  for (const list of Object.values(T.trees || {})) for (const [x, y] of list) out.push([(x - plan.ref.x) / WT + 0.5, (plan.ref.y - y) / WT + 0.5]);
  return out;
}

// ---------------------------------------------------------------- the renderer
export class WorldRenderer extends LaneRenderer {
  // plan: worldPlan(map); players: the match's slots (absent areas are drawn dimmed)
  constructor(canvas, assets, plan) {
    super(canvas, assets);
    this.plan = plan;
    this.bg = null;
    this.chunks = new Map();          // 'cx,cy' -> { canvas, cs, version }
    this.chunkCs = 0; this.inSight = 0;
    this.version = 0;                 // bumped when the ground's content changes (background in, players known)
    this.present = new Set();
    this.gateGlow = [['#62c8ff', '#d4f4ff'], ['#ff5a4a', '#ffc4a8']];
    this.props = [];                  // the lane props are not drawn here
    this.wprops = [];                 // world props: { m, x, y, z, flip, key, box (world logical px) }
    this.res = 2 * (this.man.ground.q || 1);
    this.mapArt = mapArtOf(this.man, plan);
    this.tiles = new Map();           // the map art's ground tiles: file -> { img, at (last use) } (LRU, TILE_KEEP)
    this.far = null;                  // the map art's far image (a quarter of the normal set), once loaded
    this.rim = DARK;                  // the ground past the art's edge: the average colour of the art's border (the sea, the jungle)
    if (this.mapArt && this.mapArt.far) loadImage(this.mapArt.far.file).then((img) => { this.far = img; this.rim = rimColour(img); this.version++; this.miniCanvas = null; }, () => {});
    this.patterns = null;
    this.ready = loadBackground(plan).then((bg) => { this.bg = bg; this.wprops = this.buildWorldProps(); this.version++; this.chunks.clear(); this.miniCanvas = null; });
    this.wprops = this.buildWorldProps();
  }
  setPlayers(slots) { this.present = new Set(slots); this.version++; this.chunks.clear(); this.miniCanvas = null; }

  // world tile -> logical px; an area's offset in logical px
  wx(x) { return x * P; }
  wy(y, z = 0) { return sy(y, z); }
  areaOf(slot) { return this.plan.bySlot.get(slot); }
  off(a) { return [a.ox * P, a.oy * SIN * P]; }
  // the logical px of a point of an area (i: the index in `order`, as the lane renderer takes it)
  areaXY(slot, x, y) { const a = this.areaOf(slot); return a ? [sx(a.ox + x), sy(a.oy + y)] : [0, 0]; }
  // the kind of a world tile
  kindAt(gx, gy) {
    for (const a of this.plan.areas) {
      const c = gx - a.ox, r = gy - a.oy;
      if (c < 0 || r < 0 || c >= a.cols || r >= a.rows) continue;
      const ch = a.L.mask[r][c];
      if (ch !== '#') return ch === '.' ? BUILD : WALK;
    }
    const b = this.bg;
    if (b) {
      const c = gx - b.ox, r = gy - b.oy;
      if (c >= 0 && r >= 0 && c < b.cols && r < b.rows) return b.kinds[r * b.cols + c];
      return OUT;
    }
    for (const a of this.plan.areas) {
      const c = gx - a.ox, r = gy - a.oy;
      if (c >= 0 && r >= 0 && c < a.cols && r < a.rows) return BLOCK;
    }
    return OUT;
  }
  // world bounds in logical px (the ground, and the room above the north edge for tall sprites)
  worldPx() {
    const b = this.bg, A = this.mapArt;
    let [X0, Y0, X1, Y1] = this.plan.bounds;
    if (b) { X0 = Math.min(X0, b.ox); Y0 = Math.min(Y0, b.oy); X1 = Math.max(X1, b.ox + b.cols); Y1 = Math.max(Y1, b.oy + b.rows); }
    if (A) { X0 = Math.min(X0, Math.floor(A.ox + A.x0)); Y0 = Math.min(Y0, Math.floor(A.oy + A.y0)); X1 = Math.max(X1, Math.ceil(A.ox + A.x1)); Y1 = Math.max(Y1, Math.ceil(A.oy + A.y1)); }
    return [X0, Y0, X1, Y1];
  }
  worldRect() { const [x0, y0, x1, y1] = this.worldPx(); return [sx(x0), sy(y0), sx(x1), sy(y1)]; }

  // ---------------------------------------------------------------- props
  // From the map art when it exists; else trees on the walls next to walkable ground (TTW: the map's own trees),
  // deterministic, never on an area's walkable tiles; a waygate at every spawn, a portal at every exit.
  buildWorldProps() {
    const M = this.man.props, list = [];
    const add = (type, x, y, flip = false, z = 0, k = K) => {
      const m = this.propOf(type);
      if (!m || !m.img && !m.pg) return;
      list.push({ m, x, y, z, flip, k, key: y, box: [sx(x) - m.ax * k, sy(y, z) - m.ay * k, m.w * k, m.h * k] });
    };
    const A = this.mapArt;
    // the tech areas stay clear of the fallback trees (world tiles of every spot)
    const spots = this.plan.areas.flatMap(a => a.tech.map(([x, y]) => [a.ox + x, a.oy + y]));
    const clear = (x, y) => !spots.some(([u, v]) => Math.abs(u - x) < 1.1 && y - v > -0.6 && y - v < 1.6);
    if (A && Array.isArray(A.layout)) for (const p of A.layout) add(p.type, A.ox + p.x, A.oy + p.y, !!p.flip, p.z || 0);
    else {
      const rnd = mulberry32(this.plan.id === 'gemtd' ? 811 : 377);
      const trees = ['oak1', 'oak2', 'oak3', 'oak4', 'pine1', 'pine2', 'pine3', 'birch1', 'birch2'].filter(k => M[k]);
      const palms = ['lane_tree1', 'lane_tree2', 'lane_tree3', 'lane_tree4', 'oak3', 'birch1'].filter(k => M[k]);
      const pick = (a) => a[Math.floor(rnd() * a.length)];
      const kinds = (x, y) => this.kindAt(x, y);
      const walkable = (k) => k === WALK || k === BUILD || k === SAND || k === STONE || k === SHALLOW;
      if (this.bg && this.bg.trees) {
        for (const [x, y] of this.bg.trees) if (!walkable(kinds(Math.floor(x), Math.floor(y))) && rnd() < 0.55 && palms.length && clear(x, y + 0.3)) add(pick(palms), x + (rnd() - 0.5) * 0.3, y + 0.3, rnd() < 0.5);
      } else if (trees.length) {
        const [x0, y0, x1, y1] = this.worldPx();
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          if (kinds(x, y) !== BLOCK) continue;
          let near = 99;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (walkable(kinds(x + dx, y + dy))) near = Math.min(near, Math.max(Math.abs(dx), Math.abs(dy)));
          if (near > 2 || rnd() > (near === 1 ? 0.55 : 0.35)) continue;
          const tx = x + 0.5 + (rnd() - 0.5) * 0.4, ty = y + 0.6 + (rnd() - 0.5) * 0.3, fl = rnd() < 0.5;
          if (clear(tx, ty)) add(pick(trees), tx, ty, fl);
        }
      }
    }
    for (const a of this.plan.areas) {
      for (const s of a.spawns) add('lane_waygate', a.ox + s.x, a.oy + s.y + 0.15, false, 0, K * 0.62);
      if (a.exit) add('lane_portal', a.ox + a.exit.x, a.oy + a.exit.y + 0.15, false, 0, K * 0.62);
    }
    for (const p of list) p.gate = p.m === M.lane_waygate || p.m === M.lane_portal;
    list.sort(byKey);
    return list;
  }

  // ---------------------------------------------------------------- ground chunks
  pats(x) {
    if (this.patterns) return this.patterns;
    const g = this.man.ground;
    if (!g.img || g.missing) return (this.patterns = null);
    this.patterns = {
      forest: mirrorPattern(x, g, 420, 12, 1300, 180), grass: mirrorPattern(x, g, 480, 380, 960, 190),
      dirt: mirrorPattern(x, g, 40, 1120, 520, 300),
    };
    return this.patterns;
  }
  chunk(cx, cy, cs) {
    const key = cx + ',' + cy;
    let ch = this.chunks.get(key);
    if (ch && ch.cs === cs && ch.version === this.version) { this.chunks.delete(key); this.chunks.set(key, ch); return ch; }
    const X0 = sx(cx * CH), Y0 = sy(cy * CH), w = CH * P, h = CH * SIN * P;
    const c = document.createElement('canvas');
    c.width = Math.ceil(w * cs); c.height = Math.ceil(h * cs);
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.setTransform(cs, 0, 0, cs, -X0 * cs, -Y0 * cs);
    const wait = this.paintTiles(x, cx * CH, cy * CH, CH, CH, cs);
    if (ch) { this.chunks.delete(key); ch.canvas.width = ch.canvas.height = 0; }   // (a Map keeps a replaced key's place)
    ch = { canvas: c, cs, version: this.version, wait };
    this.chunks.set(key, ch);
    // the LRU: at most MAX_CHUNKS (twice the chunks in view where more show) and CHUNK_PX pixels, never the ones in view
    let px = 0;
    for (const v of this.chunks.values()) px += v.canvas.width * v.canvas.height;
    while (this.chunks.size > this.inSight && (this.chunks.size > Math.max(MAX_CHUNKS, this.inSight * 2) || px > CHUNK_PX)) {
      const k0 = this.chunks.keys().next().value, v = this.chunks.get(k0);
      px -= v.canvas.width * v.canvas.height; v.canvas.width = v.canvas.height = 0;
      this.chunks.delete(k0);
    }
    return ch;
  }
  // Paints world tiles gx0.. gx0 + n, gy0.. gy0 + m into x (logical px transform set).
  paintTiles(x, gx0, gy0, n, m, cs) {
    const p = this.pats(x), A = this.mapArt;
    const col = { [OUT]: DARK, [BLOCK]: '#1d2a14', [WALK]: '#6b5236', [BUILD]: '#3f6a22', [SHALLOW]: '#2f6f78', [DEEP]: '#173f5c', [SAND]: '#b49a62', [STONE]: '#6e675a' };
    const fill = (k) => {
      if (!p) return col[k];
      if (k === BUILD) return p.grass;
      if (k === WALK) return p.dirt;
      if (k === BLOCK) return p.forest;
      return col[k];
    };
    const yy = (r) => sy(r);
    // 1. the map art's ground where it is in (its tiles close up, its far image far out or while a tile loads); the
    // chunk is made again when a tile it waits for arrives
    let wait = false;
    if (A && this.far) {
      const X0 = A.X0, Y0 = A.Y0, cx0 = sx(gx0), cy0 = sy(gy0), cx1 = sx(gx0 + n), cy1 = sy(gy0 + m);
      x.fillStyle = this.rim; x.fillRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      x.drawImage(this.far, X0, Y0, A.w * K, A.h * K);
      if (cs * P > FAR_UP) for (const t of A.set.tiles) {
        const [file, tx, ty, tw, th] = t, X = X0 + tx * K, Y = Y0 + ty * K;
        if (X > cx1 || Y > cy1 || X + tw * K < cx0 || Y + th * K < cy0) continue;
        const img = this.tile(file);
        if (img) x.drawImage(img, X, Y, tw * K, th * K); else wait = true;
      }
    } else {
      // 2. the fallback: one fill per tile kind, the tiles a hair larger so no seam shows
      for (let r = gy0; r < gy0 + m; r++) for (let c = gx0; c < gx0 + n; c++) {
        const k = this.kindAt(c, r);
        x.fillStyle = fill(k);
        x.fillRect(sx(c) - 0.5, yy(r) - 0.5, P + 1, yy(r + 1) - yy(r) + 1);
        if (k === SAND && p) { x.globalAlpha = 0.55; x.fillStyle = p.dirt; x.fillRect(sx(c), yy(r), P, yy(r + 1) - yy(r)); x.globalAlpha = 1; }
        if (k === STONE) { x.fillStyle = 'rgba(255,240,210,0.08)'; x.fillRect(sx(c), yy(r), P, 2); x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(sx(c), yy(r + 1) - 2, P, 2); }
        if (k === DEEP || k === SHALLOW) {
          x.fillStyle = k === DEEP ? 'rgba(120,200,255,0.06)' : 'rgba(200,255,240,0.08)';
          if ((c + r) % 3 === 0) x.fillRect(sx(c) + P * 0.2, yy(r) + 6, P * 0.5, 1.5);
        }
      }
      // soft edges: walls and water darken where they meet open ground
      for (let r = gy0; r < gy0 + m; r++) for (let c = gx0; c < gx0 + n; c++) {
        const k = this.kindAt(c, r);
        if (k !== BLOCK && k !== OUT) continue;
        const open = (a, b) => { const q = this.kindAt(a, b); return q !== BLOCK && q !== OUT; };
        x.fillStyle = 'rgba(0,0,0,0.28)';
        if (open(c, r + 1)) x.fillRect(sx(c), yy(r + 1) - 5, P, 5);
        if (open(c - 1, r)) x.fillRect(sx(c), yy(r), 4, yy(r + 1) - yy(r));
        if (open(c + 1, r)) x.fillRect(sx(c + 1) - 4, yy(r), 4, yy(r + 1) - yy(r));
        if (open(c, r - 1)) { x.fillStyle = 'rgba(255,240,200,0.06)'; x.fillRect(sx(c), yy(r), P, 2); }
      }
    }
    // 3. each area: its buildable tiles' faint grid, its edge in its owner's colour (grey where nobody plays), its route
    for (const a of this.plan.areas) {
      const c0 = Math.max(gx0, a.ox), c1 = Math.min(gx0 + n, a.ox + a.cols), r0 = Math.max(gy0, a.oy), r1 = Math.min(gy0 + m, a.oy + a.rows);
      if (c0 >= c1 || r0 >= r1) continue;
      const mask = a.L.mask, on = this.present.has(a.slot);
      x.lineWidth = 1 / cs;
      x.strokeStyle = 'rgba(10,22,4,0.22)';
      x.beginPath();
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
        if (mask[r - a.oy][c - a.ox] !== '.') continue;
        x.moveTo(sx(c), yy(r)); x.lineTo(sx(c + 1), yy(r)); x.moveTo(sx(c), yy(r)); x.lineTo(sx(c), yy(r + 1));
      }
      x.stroke();
      // far out (a tile a few device px) the edge keeps 3 device px and the ground takes a light wash of the owner's
      // colour, so whose area is whose still reads at the map's farthest level
      const far = cs * P < 20, hex = PLAYER_HEX[a.slot] || '#ffffff';
      const inside = (c, r) => { const cc = c - a.ox, rr = r - a.oy; return cc >= 0 && rr >= 0 && cc < a.cols && rr < a.rows && mask[rr][cc] === '.'; };
      if (far && on) {
        x.fillStyle = hexA(hex, 0.16);
        for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) if (inside(c, r)) x.fillRect(sx(c), yy(r), P, yy(r + 1) - yy(r));
      }
      const lw = Math.max(2, 3 / cs), o = lw / 2;
      x.strokeStyle = on ? hexA(hex, far ? 0.85 : 0.55) : 'rgba(150,150,150,0.25)'; x.lineWidth = lw;
      x.beginPath();
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
        if (!inside(c, r)) continue;
        if (!inside(c, r - 1)) { x.moveTo(sx(c), yy(r) + o); x.lineTo(sx(c + 1), yy(r) + o); }
        if (!inside(c, r + 1)) { x.moveTo(sx(c), yy(r + 1) - o); x.lineTo(sx(c + 1), yy(r + 1) - o); }
        if (!inside(c - 1, r)) { x.moveTo(sx(c) + o, yy(r)); x.lineTo(sx(c) + o, yy(r + 1)); }
        if (!inside(c + 1, r)) { x.moveTo(sx(c + 1) - o, yy(r)); x.lineTo(sx(c + 1) - o, yy(r + 1)); }
      }
      x.stroke();
      // the route's tiles: spawn and exit plates, checkpoint runes with their number
      for (const [list, color] of [[a.L.spawn, '#62c8ff'], [a.L.exit, '#ff5a4a'], ...(a.L.checkpoints || []).map(t => [t, '#ffd84a'])]) {
        for (const [c, r] of list) {
          const X = sx(a.ox + c), Y = yy(a.oy + r);
          x.fillStyle = hexA(color, 0.16); x.fillRect(X + 1, Y + 1, P - 2, yy(a.oy + r + 1) - Y - 2);
        }
      }
      (a.checkpoints || []).forEach((q, i) => {
        const X = sx(a.ox + q.x), Y = yy(a.oy + q.y);
        x.save(); x.translate(X, Y); x.scale(1, SIN);
        for (const [rad, w, al] of [[0.62, 3, 0.7], [0.42, 1.5, 0.45]]) { x.beginPath(); x.arc(0, 0, rad * P, 0, Math.PI * 2); x.lineWidth = w; x.strokeStyle = hexA('#ffd84a', al); x.stroke(); }
        x.restore();
        x.font = "900 17px 'Cinzel', serif"; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.lineWidth = 3; x.strokeStyle = 'rgba(0,0,0,0.7)'; x.strokeText(String(i + 1), X, Y + 1);
        x.fillStyle = '#ffe9a0'; x.fillText(String(i + 1), X, Y + 1);
      });
    }
    return wait;
  }
  chunkScale(s) {
    const A = this.mapArt, res = A ? 2 * A.q : this.res;
    return canvasScale(CH * P * 2, CH * SIN * P * 2, Math.min(res, s));
  }
  // A ground tile of the map art (its set's image), or null while it loads; a tile that arrives drops the chunks that
  // waited for it, which are made again.
  tile(file) {
    let t = this.tiles.get(file);
    if (t) { t.at = performance.now(); return t.img; }
    t = { img: null, at: performance.now() };
    this.tiles.set(file, t);
    loadImage(file).then((img) => {
      t.img = img;
      for (const [k, ch] of this.chunks) if (ch.wait) { ch.canvas.width = ch.canvas.height = 0; this.chunks.delete(k); }
      if (this.tiles.size > TILE_KEEP) {   // the least recently used tiles go (never one just loaded)
        const old = [...this.tiles.entries()].filter(([, v]) => v.img && v !== t).sort((a, b) => a[1].at - b[1].at);
        for (const [f, v] of old.slice(0, this.tiles.size - TILE_KEEP)) { if (v.img.close) v.img.close(); this.tiles.delete(f); }
      }
    }, () => { t.img = null; });
    return null;
  }

  // ---------------------------------------------------------------- frame
  // The indices (in order) of the areas the camera can see.
  inView(cam, order) {
    const [x0, y0, x1, y1] = cam.rect(), out = [];
    order.forEach((slot, i) => {
      const a = this.areaOf(slot);
      if (!a) return;
      const X0 = sx(a.ox) - P * 2, X1 = sx(a.ox + a.cols) + P * 2, Y0 = sy(a.oy) - REACH, Y1 = sy(a.oy + a.rows) + REACH;
      if (X1 >= x0 && X0 <= x1 && Y1 >= y0 && Y0 <= y1) out.push(i);
    });
    return out;
  }
  visibleRange(cam, n) { return [0, n - 1]; }   // (the lane renderer's; the world uses inView)

  draw(world, order, cam, view, fxs, t) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.rim; ctx.fillRect(0, 0, W, H);
    if (!W || !H) return;
    const s = cam.zoom * this.dpr;
    art.frame(s * P);
    const tx = Math.round(W / 2 - cam.x * s), ty = Math.round(H / 2 - cam.y * s);
    const rect = cam.rect();
    // 1. the ground chunks in view (a zoom in motion scales the ones there are)
    const still = !cam.zooming && !cam.live;
    if (still || !this.chunkCs) this.chunkCs = this.chunkScale(s);
    const cs = this.chunkCs, k = s / cs;
    const yw = (Y) => (Y / P - TOP) / SIN;
    const cx0 = Math.floor(rect[0] / P / CH), cx1 = Math.floor(rect[2] / P / CH), cy0 = Math.floor(yw(rect[1]) / CH), cy1 = Math.floor(yw(rect[3]) / CH);
    const [wx0, wy0, wx1, wy1] = this.worldPx();
    const ya = Math.max(cy0, Math.floor(wy0 / CH) - 1), yb = Math.min(cy1, Math.ceil(wy1 / CH)), xa = Math.max(cx0, Math.floor(wx0 / CH) - 1), xb = Math.min(cx1, Math.ceil(wx1 / CH));
    this.inSight = Math.max(0, (yb - ya + 1) * (xb - xa + 1));   // the LRU keeps at least twice the chunks in view
    let builds = 0;
    for (let cy = Math.max(cy0, Math.floor(wy0 / CH) - 1); cy <= Math.min(cy1, Math.ceil(wy1 / CH)); cy++) {
      for (let cx = Math.max(cx0, Math.floor(wx0 / CH) - 1); cx <= Math.min(cx1, Math.ceil(wx1 / CH)); cx++) {
        // a zoom in motion scales the chunks there are; once it stops, at most BUILDS chunks a frame are made again
        // at the new scale (the rest are scaled until their turn), so the first frame after a zoom never stalls
        const old = this.chunks.get(cx + ',' + cy), fresh = old && old.version === this.version;
        const want = fresh && (!still || builds >= BUILDS) ? old.cs : cs;
        if (!fresh || old.cs !== want) builds++;
        const ch = this.chunk(cx, cy, want);
        const X = Math.round(tx + sx(cx * CH) * s), Y = Math.round(ty + sy(cy * CH) * s);
        const X2 = Math.round(tx + sx((cx + 1) * CH) * s), Y2 = Math.round(ty + sy((cy + 1) * CH) * s);
        ctx.drawImage(ch.canvas, 0, 0, ch.canvas.width, ch.canvas.height, X, Y, X2 - X + (k > 1 ? 1 : 0), Y2 - Y + (k > 1 ? 1 : 0));
      }
    }
    ctx.setTransform(s, 0, 0, s, tx, ty);
    const vis = this.inView(cam, order);
    // 2. areas: dimmed where the player is out (or absent), spawn and exit glows
    const dims = this.dims(world);
    for (const a of this.plan.areas) {
      const path = dims.get(a.slot);
      if (!path) continue;
      const X0 = sx(a.ox), Y0 = sy(a.oy), X1 = sx(a.ox + a.cols), Y1 = sy(a.oy + a.rows);
      if (X1 < rect[0] || X0 > rect[2] || Y1 < rect[1] || Y0 > rect[3]) continue;
      ctx.fillStyle = this.present.has(a.slot) ? 'rgba(6,8,12,0.5)' : 'rgba(6,8,12,0.32)';
      ctx.fill(path);
    }
    for (const i of vis) {
      const slot = order[i], a = this.areaOf(slot), alive = world.players[slot].alive, [dx, dy] = this.off(a);
      ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s);
      this.areaGates(ctx, a, t, alive, false);
    }
    // 3. per area ground marks (grid, decals, rings, shadows, selection), then one depth sort over all areas in view
    const shadows = !this.man.light || cam.zoom * P >= SHADOWS_FROM;
    let n = 0;
    for (const i of vis) n = this.groundMarks(ctx, world, order[i], i, rect, view, fxs[order[i]], t, shadows, s, tx, ty, n);
    for (const p of this.wprops) if (overlap(p.box, [rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1] + REACH])) n = this.addItem(n, p.key, 0, p, -1);
    const items = this.items;
    items.length = 0;
    for (let q = 0; q < n; q++) items.push(this.pool[q]);
    items.sort(byKey);
    let cur = null;
    for (const it of items) {
      if (it.area !== cur) {
        cur = it.area;
        if (cur < 0) ctx.setTransform(s, 0, 0, s, tx, ty);
        else { const a = this.areaOf(order[cur]), [dx, dy] = this.off(a); ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s); }
      }
      const slot = cur >= 0 ? order[cur] : null, lane = slot !== null ? world.lanes[slot] : null;
      if (it.kind === 1) this.drawTowerLtw(ctx, it.o, lane, t);
      else if (it.kind === 2) this.drawCreep(ctx, it.o, lane, t, fxs[slot]);
      else if (it.kind === 3) fxs[slot].drawCorpse(ctx, it.o, this);
      else if (it.kind === 5 || it.kind === 6) this.drawTech(ctx, it.o, t);
      else { const p = it.o; this.sprite(ctx, p.m, sx(p.x), sy(p.y, p.z), p.flip, null, p.k); if (p.m.fx && p.m.fx.length && !p.gate) this.propFx(ctx, p, t); }
    }
    for (const i of vis) {
      const slot = order[i];
      if (slot !== view.me || !view.placing || !view.hover || view.hover.slot !== slot) continue;
      const a = this.areaOf(slot), [dx, dy] = this.off(a);
      ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s);
      this.drawGhost(ctx, world.lanes[slot], view);
    }
    // 4. missiles, particles, bars, the gates' own glow
    for (const i of vis) {
      const slot = order[i], a = this.areaOf(slot), [dx, dy] = this.off(a);
      ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s);
      if (world.players[slot].alive) this.areaGates(ctx, a, t, true, true);
      const lr = [rect[0] - dx, rect[1] - dy, rect[2] - dx, rect[3] - dy];
      this.drawAirLane(ctx, world.lanes[slot], 0, lr, fxs[slot], cam.level === 0);
    }
    // 5. name plates
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const i of vis) this.plate(ctx, world, order[i], i, cam, view);
    if (view.box) { ctx.setTransform(s, 0, 0, s, tx, ty); this.selectBox(ctx, view.box, 1 / cam.zoom); }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  // The ground of the areas nobody plays (absent, out, left) as one path each, without the tiles a living player's area
  // shares with it (Gem TD's fields overlap at their corners). Made again when someone drops out.
  dims(world) {
    const key = this.plan.areas.map(a => (this.present.has(a.slot) ? (world.players[a.slot] && world.players[a.slot].alive ? 'L' : 'D') : '-')).join('');
    if (this.dimKey === key) return this.dimPaths;
    const live = this.plan.areas.filter(a => key[a.slot - 1] === 'L'), out = new Map();
    const liveAt = (gx, gy) => live.some(a => { const c = gx - a.ox, r = gy - a.oy; return c >= 0 && r >= 0 && c < a.cols && r < a.rows && a.L.mask[r][c] !== '#'; });
    for (const a of this.plan.areas) {
      if (key[a.slot - 1] === 'L') continue;
      const path = new Path2D(), mask = a.L.mask;
      for (let r = 0; r < a.rows; r++) for (let c = 0; c < a.cols; c++) {
        if (mask[r][c] === '#' || liveAt(a.ox + c, a.oy + r)) continue;
        path.rect(sx(a.ox + c), sy(a.oy + r), P, sy(a.oy + r + 1) - sy(a.oy + r));
      }
      out.set(a.slot, path);
    }
    this.dimKey = key; this.dimPaths = out;
    return out;
  }
  addItem(n, key, kind, o, area) {
    let it = this.pool[n];
    if (!it) it = this.pool[n] = { key: 0, kind: 0, o: null, area: -1 };
    it.key = key; it.kind = kind; it.o = o; it.area = area;
    return n + 1;
  }
  // An area's ground marks under its sprites, and its sprites into the depth sort (keys in world tiles).
  groundMarks(ctx, world, slot, i, rect, view, fx, t, shadows, s, tx, ty, n) {
    const a = this.areaOf(slot), lane = world.lanes[slot], [dx, dy] = this.off(a);
    ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s);
    const lr = [rect[0] - dx, rect[1] - dy, rect[2] - dx, rect[3] - dy];
    const ux0 = lr[0] / P - 2, ux1 = lr[2] / P + 2;
    const vy0 = (lr[1] / P - TOP) / SIN - 0.6, vy1 = ((lr[3] + REACH) / P - TOP) / SIN + 0.6;
    const vis = (o) => o.x >= ux0 && o.x <= ux1 && o.y >= vy0 && o.y <= vy1;
    if (slot === view.me && view.placing) this.drawGrid(ctx, lane, view);
    if (fx) fx.drawGround(ctx, lr);
    for (const tw of lane.towers) if (vis(tw)) this.towerRing(ctx, tw, t, false);
    const sel = view.sel && view.sel.slot === slot && !view.sel.away ? view.sel.o : null;
    const hov = view.hoverTower && view.hoverSlot === slot ? view.hoverTower : null;
    if (sel && sel.def.range) this.ring(ctx, sx(sel.x), sy(sel.y), sel.def.range / TILE * P, 'rgba(255,255,255,0.55)', 1.5, [6, 5], 'rgba(255,255,255,0.05)');
    if (hov && hov !== sel) this.ring(ctx, sx(hov.x), sy(hov.y), hov.def.range / TILE * P, 'rgba(255,255,255,0.25)', 1, [4, 6]);
    if (shadows) {
      for (const tw of lane.towers) if (vis(tw)) this.blob(ctx, sx(tw.x) + 1, sy(tw.y) + 1, P * 0.42, 0.14);
      for (const c of lane.creeps) if (vis(c)) this.blob(ctx, sx(c.x) + 1, sy(c.y) + 1, P * (c.def.flying ? 0.16 : 0.2), c.def.flying ? 0.12 : 0.16);
    }
    this.auraRings(ctx, lane, vis, t);
    if (sel && view.sel.group) this.groupRings(ctx, view.sel, vis);
    else if (sel) {
      if (sel.def.upgrades || sel.def.tech) this.selection(ctx, sx(sel.x), sy(sel.y), P * 0.5, sel.owner === (view.player ?? view.me) ? '#5aff4a' : '#ffd84a');
      else this.selection(ctx, sx(sel.x), sy(sel.y), P * (sel.def.flying ? 0.3 : 0.34), '#ff4a3a');
      const tg = sel.attacking;
      if (tg && !tg.dead && !tg.destroyed && (lane.towers.includes(tg) || lane.creeps.includes(tg))) this.selection(ctx, sx(tg.x), sy(tg.y), P * (tg.def.upgrades ? 0.46 : 0.3), '#ff9a2a', [5, 4]);
    }
    const oy = a.oy;
    for (const tw of lane.towers) if (vis(tw)) n = this.addItem(n, oy + tw.y, 1, tw, i);
    for (const c of lane.creeps) if (vis(c)) n = this.addItem(n, oy + c.y + 0.001, 2, c, i);
    if (fx) for (const d of fx.corpses) if (vis(d)) n = this.addItem(n, oy + d.y, 3, d, i);
    for (const sp of this.techOf(world, slot)) if (vis(sp)) n = this.addItem(n, oy + sp.y, sp.id ? 5 : 6, sp, i);
    return n;
  }
  // The tech area of a player: spots of their area (worldPlan techSpots), buildings in purchase order, then wisps.
  techOf(world, slot) {
    const p = world.players[slot], a = this.areaOf(slot), out = [];
    if (!p || !p.alive || !a) return out;
    for (const id of Array.isArray(p.tech) ? p.tech : []) { if (out.length >= a.tech.length) return out; const [x, y] = a.tech[out.length]; out.push({ id, x, y }); }
    for (let k = 0; k < (p.wisps || 0) && out.length < a.tech.length; k++) { const [x, y] = a.tech[out.length]; out.push({ id: null, x, y }); }
    return out;
  }
  // spawn (blue) and exit (red) glows of an area (lane-local), as the lane's gates
  areaGates(ctx, a, t, alive, air) {
    const al = alive ? 1 : 0.35, [[s1, s2], [e1, e2]] = this.gateGlow;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const pts = [...a.spawns.map(p => [p, s1, s2, 0]), ...(a.exit ? [[a.exit, e1, e2, 1.7]] : [])];
    for (const [p, c1, c2, ph] of pts) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.4 + ph);
      if (air) {
        const X = sx(p.x), Y = sy(p.y + 0.15, 0.8);
        this.glowAdd(ctx, X, Y, P * 0.6, c1, (0.18 + 0.08 * pulse) * al);
        continue;
      }
      ctx.save(); ctx.translate(sx(p.x), sy(p.y)); ctx.scale(1, SIN);
      this.glowAdd(ctx, 0, 0, P * 1.1, c1, (0.3 + 0.12 * pulse) * al);
      this.glowAdd(ctx, 0, 0, P * 0.5, c2, (0.16 + 0.1 * pulse) * al);
      ctx.restore();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- placing
  drawGrid(ctx, lane, view) {
    const h = view.hover;
    if (!h || h.slot !== view.me) return;
    const a = this.areaOf(view.me);
    for (let r = Math.max(0, h.r - 4); r <= Math.min(a.rows - 1, h.r + 4); r++) for (let c = Math.max(0, h.c - 4); c <= Math.min(a.cols - 1, h.c + 4); c++) {
      if (a.L.mask[r][c] !== '.') continue;
      const near = Math.max(Math.abs(c - h.c), Math.abs(r - h.r));
      const ok = !lane.towerAt(c, r);
      const al = near === 0 ? 0.42 : 0.16 * (1 - near / 5);
      ctx.fillStyle = ok ? `rgba(90,255,80,${al})` : `rgba(255,70,50,${al})`;
      const Y0 = sy(r), Y1 = sy(r + 1);
      ctx.fillRect(c * P + 1, Y0 + 1, P - 2, Y1 - Y0 - 2);
    }
  }

  // ---------------------------------------------------------------- name plates
  // At the area's north-west corner (kept in the view while any of the area shows), stepping around the timer window
  // and the messages as the lane plates do; a banner over an area whose player is out.
  plate(ctx, world, slot, i, cam, view) {
    const p = world.players[slot], a = this.areaOf(slot);
    a.plateAt ||= plateTile(a.L);
    const at = cam.toScreen(sx(a.ox + a.plateAt[0] + 0.2), sy(a.oy + a.plateAt[1] + 0.2));
    const end = cam.toScreen(sx(a.ox + a.cols), sy(a.oy + a.rows));
    const role = slot === view.me ? `Your ${view.areaWord || 'area'}` : slot === view.target ? 'Your creeps go here' : slot === view.feeder ? 'Sends creeps to you' : '';
    const name = p.name + (p.kind === 'bot' && p.difficulty && !botNamed(p) ? ` · ${p.difficulty[0].toUpperCase()}${p.difficulty.slice(1)}` : '');
    const hgt = role ? 34 : 22;
    const top = view.insets ? view.insets.top : 6, floor = this.vh - (view.insets ? view.insets.bottom : 6);
    ctx.font = "800 13px 'Alegreya Sans', sans-serif";
    let w = ctx.measureText(name).width;
    ctx.font = "600 11px 'Alegreya Sans', sans-serif";
    if (role) w = Math.max(w, ctx.measureText(role).width);
    w += 30;
    let x = Math.min(Math.max(6, at.x), end.x - w), y = Math.min(Math.max(top, at.y), end.y - hgt);
    const tm = view.timer;
    if (tm && x < tm[2] && tm[0] < x + w && y < tm[3] && tm[1] < y + hgt) { if (tm[3] + 4 + hgt <= end.y) y = tm[3] + 4; else x = tm[2] + 8; }
    if (y + hgt <= floor && x + w > 0 && x < this.vw) {
      const av = view.avoid;
      if (av && x < av[2] && av[0] < x + w && y < av[3] && av[1] < y + hgt) x = av[2] + 8;
      this.namePlate(ctx, slot, name, role, x, y, w, hgt);
    }
    if (!p.alive) {
      const c = cam.toScreen(sx(a.ox + a.cols / 2), sy(a.oy + a.rows / 2));
      const text = view.outText ? view.outText(p) : p.label ? `${p.name} was ${p.label.toLowerCase()}` : p.left ? `${p.name} has left` : `${p.name} is out`;
      ctx.textAlign = 'center'; ctx.font = "900 26px 'Cinzel', serif";
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeText(text, c.x, c.y);
      ctx.fillStyle = 'rgba(220,206,180,0.75)'; ctx.fillText(text, c.x, c.y);
      ctx.textAlign = 'left';
    }
  }

  // ---------------------------------------------------------------- picking
  // X, Y: logical world px. { slot, i, c, r, creep, tower, tech } for the area under the point (its tile c, r), or for
  // the nearest creep or tower of any area.
  pickAt(world, order, X, Y) {
    const gx = X / P, gy = (Y / P - TOP) / SIN;
    let out = null;
    for (let i = 0; i < order.length; i++) {
      const a = this.areaOf(order[i]);
      if (!a) continue;
      const c = Math.floor(gx - a.ox), r = Math.floor(gy - a.oy);
      if (c < 0 || r < 0 || c >= a.cols || r >= a.rows) continue;
      const here = { slot: order[i], i, c, r, creep: null, tower: null };
      if (!out || (a.L.mask[r][c] !== '#' && out.wall)) { out = here; out.wall = a.L.mask[r][c] === '#'; }
    }
    // creeps of every area under the point
    let bd = 1e9, cr = null, crSlot = null;
    for (const slot of order) {
      const a = this.areaOf(slot), L = world.lanes[slot];
      if (!a || !L) continue;
      const [dx, dy] = this.off(a), lx = X - dx, ly = Y - dy;
      for (const k of L.creeps) {
        if (k.def.invisible && !L.visible(k)) continue;
        if (Math.abs(sx(k.x) - lx) > 80 || Math.abs(sy(k.y) - ly) > 120) continue;
        const { X: cx, Y: cy } = this.creepCenter(k), lk = this.look(k.def);
        const d = Math.hypot(lx - cx, ly - cy);
        if (d < Math.max(14, lk.fw * lk.k * 0.45) && d < bd) { bd = d; cr = k; crSlot = slot; }
      }
    }
    if (cr) { out ||= { slot: crSlot, i: order.indexOf(crSlot), c: -1, r: -1, tower: null }; out.creep = cr; out.creepSlot = crSlot; return out; }
    // a tower on the tile, or the body of a tall one standing a row or two south of the point
    for (let dr = 0; dr <= 3; dr++) for (const slot of order) {
      const a = this.areaOf(slot), L = world.lanes[slot];
      if (!a || !L) continue;
      const c = Math.floor(gx - a.ox), r = Math.floor(gy - a.oy) + dr;
      if (c < 0 || r < 0 || c >= a.cols || r >= a.rows) continue;
      const tw = L.towerAt(c, r);
      if (!tw) continue;
      const [dx, dy] = this.off(a);
      if (dr === 0 || overlap([X - dx, Y - dy, 1, 1], this.towerBox(tw))) {
        out ||= { slot, i: order.indexOf(slot), c: -1, r: -1, creep: null };
        out.tower = tw; out.towerSlot = slot; return out;
      }
    }
    // a tech building or wisp
    for (const slot of order) {
      const a = this.areaOf(slot);
      if (!a) continue;
      const [dx, dy] = this.off(a), pt = [X - dx, Y - dy, 1, 1];
      for (const sp of this.techOf(world, slot)) if (overlap(pt, this.techBox(sp))) {
        out ||= { slot, i: order.indexOf(slot), c: -1, r: -1, creep: null, tower: null };
        if (!out.tech || sp.y > out.tech.y) { out.tech = sp; out.techSlot = slot; }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- minimap
  // The whole map, its aspect kept: { X0, Y0, kx, ky, ox, oy } maps logical world px to minimap px.
  miniMap(w, h) {
    const [X0, Y0, X1, Y1] = this.worldRect(), k = Math.min(w / (X1 - X0), h / (Y1 - Y0));
    return { X0, Y0, kx: k, ky: k, ox: (w - (X1 - X0) * k) / 2, oy: (h - (Y1 - Y0) * k) / 2, dot: 2 };
  }
  miniBase(world, order, w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, w, h);
    const mm = this.miniMap(w, h), [gx0, gy0, gx1, gy1] = this.worldPx();
    const col = { [OUT]: '#000', [BLOCK]: '#16220f', [WALK]: '#6b5236', [BUILD]: '#3f6a22', [SHALLOW]: '#2f6f78', [DEEP]: '#173f5c', [SAND]: '#a08a58', [STONE]: '#5e584c' };
    const A = this.mapArt;
    if (A && this.far) x.drawImage(this.far, mm.ox + (A.X0 - mm.X0) * mm.kx, mm.oy + (A.Y0 - mm.Y0) * mm.ky, A.w * K * mm.kx, A.h * K * mm.ky);
    else for (let r = gy0; r < gy1; r++) for (let q = gx0; q < gx1; q++) {
      const k = this.kindAt(q, r);
      if (k === OUT) continue;
      x.fillStyle = col[k];
      const X = mm.ox + (sx(q) - mm.X0) * mm.kx, Y = mm.oy + (sy(r) - mm.Y0) * mm.ky;
      x.fillRect(Math.floor(X), Math.floor(Y), Math.ceil(P * mm.kx) + 1, Math.ceil(SIN * P * mm.ky) + 1);
    }
    for (const a of this.plan.areas) {
      const on = this.present.has(a.slot), alive = on && world.players[a.slot] && world.players[a.slot].alive;
      const X = mm.ox + (sx(a.ox) - mm.X0) * mm.kx, Y = mm.oy + (sy(a.oy) - mm.Y0) * mm.ky;
      const W2 = a.cols * P * mm.kx, H2 = a.rows * SIN * P * mm.ky;
      if (!alive) { x.fillStyle = 'rgba(0,0,0,0.5)'; x.fillRect(X, Y, W2, H2); }
      if (on) { x.strokeStyle = hexA(PLAYER_HEX[a.slot], alive ? 0.8 : 0.35); x.lineWidth = 1; x.strokeRect(X + 0.5, Y + 0.5, W2 - 1, H2 - 1); }
    }
    return c;
  }
  // the minimap's frame around my area
  miniArea(slot, mm) {
    const a = this.areaOf(slot);
    return a ? [mm.ox + (sx(a.ox) - mm.X0) * mm.kx, mm.oy + (sy(a.oy) - mm.Y0) * mm.ky, a.cols * P * mm.kx, a.rows * SIN * P * mm.ky] : null;
  }
  // camera bounds (logical px) and an area's centre
  camBounds() { const [x0, y0, x1, y1] = this.worldRect(); return [x0 - P, y0 - P * 2, x1 + P, y1 + P]; }
  areaCenter(slot) { const a = this.areaOf(slot); return { X: sx(a.ox + a.cols / 2), Y: sy(a.oy + a.rows / 2) }; }
  // the area at the middle of the view (or the nearest one)
  slotAt(order, X, Y) {
    let best = null, bd = Infinity;
    for (const slot of order) {
      const a = this.areaOf(slot);
      if (!a) continue;
      const cx = Math.max(sx(a.ox), Math.min(sx(a.ox + a.cols), X)), cy = Math.max(sy(a.oy), Math.min(sy(a.oy + a.rows), Y));
      const d = Math.hypot(X - cx, Y - cy);
      if (d < bd) { bd = d; best = slot; }
    }
    return best;
  }
}
