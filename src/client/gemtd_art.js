// Gem TD's placeholder art and its renderer (docs/PLAN-maps.md, Phase 5), until the art pipeline renders the map's own
// models. Every number here that is the map's comes from the generated data: a tower's model (its shape class) and its
// vertex colour (GEMTD_TOWERS[id].tint, the map's uclr / uclg / uclb), the rock's model and tint, each creep's model.
//
// Towers: six neutral shapes (rock, pillar, obelisk, egg, crystal, big crystal), picked from the model the map gives
// the tower (a broken obelisk is an obelisk, a Thunder Lizard egg an egg, an Icecrown crystal a crystal, the Great
// gems' larger ones a big crystal), drawn in greys and multiplied by the tower's exact tint, then masked to the shape
// (the lanes' banner pattern, src/client/lanes.js: multiply, then destination-in). A special is its nearest shape with
// a gold base ring; a slate a flat tinted plate with runes on the ground; the Random Gem a gold "?"; the Mazing Rock the
// lanes' rock2 prop times the rock's tint. Their sprites go into the art manifest as man.towers['gem:<id>'] (the defs'
// `art` keys), so the shared renderer, the effects and the console icons draw them as any tower.
// Creeps: each level's model to the nearest silhouette the art already has (docs/maps-research.md, the reuse table;
// a model with no near match takes the closest body type: small reptiles and water creatures the hatchling, people
// the bandit, flyers the gryphon or the flying sheep), drawn times the creep's own `tint` (src/render.js drawCreep, the
// Extreme creeps' red).
//
// GemRenderer is the world renderer (src/client/world.js) on the 8 Gem TD fields as GemMatch plays them (gemLayout),
// with no tech areas, slates drawn under everything, the Swap's mark, and the Random Gem's ghost without a range.
import { P, TK, sx, sy } from '../render.js?v=699a447cb7ee';
import { SIN, TOP, TILE } from '../level.js?v=699a447cb7ee';
import { LIGHT } from '../device.js?v=699a447cb7ee';
import { src } from '../assets.js?v=699a447cb7ee';
import { artKey } from '../defs.js?v=699a447cb7ee';
import { GEMTD_TOWERS, GEMTD_ROCK, GEMTD_LEVELS, GEMTD_BOSSES, GEMTD_FIELDS } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_TOWER_DEFS, GEMTD_ROCK_DEF, GEMTD_RANDOM_GEM_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { gemLayout } from '../gemtd/field.js?v=699a447cb7ee';
import { WorldRenderer, worldPlan } from './world.js?v=699a447cb7ee';

const Q = LIGHT ? 1 : 1.5;                     // canvas px per manifest px of the placeholder sprites
const SLATE_PICK = 1.1;                        // tiles from a slate's centre that pick it
const REACH = 3.2 * P;                         // how far tall sprites reach above their tile (as src/client/world.js)
const rgb = (t) => `rgb(${t[0]},${t[1]},${t[2]})`;
const WHITE = [255, 255, 255];
export const tintOf = (def) => (def && Array.isArray(def.tint) ? def.tint : WHITE);
export const tintCss = (def) => rgb(tintOf(def));

// ---------------------------------------------------------------------------------------------------- shapes
const base = (path) => String(path || '').split(/[\\/]/).pop().replace(/\.(mdl|mdx|dml)$/i, '');
// The shape class of a tower's model.
export function shapeOf(def) {
  if (!def) return 'obelisk';
  if (def.class === 'random') return 'random';
  if (def.class === 'slate') return 'slate';
  if (def.rock) return 'rock';
  const raw = GEMTD_TOWERS[def.id], m = base(raw && raw.model).toLowerCase();
  if (/egg/.test(m)) return 'egg';
  if (/crystal|iceclaw|iceblock/.test(m)) return def.quality === 'Great' ? 'bigcrystal' : 'crystal';
  if (/obilisk|oblisk|obelisk|ziggurat|resurrection|ressurection|statue|grave|totem/.test(m)) return 'obelisk';
  if (/pillar|column|wall|stalagmite|firepot|torch|coral|pen/.test(m)) return 'pillar';
  if (/rock|rubble|stone|chunk|blocks|trash|magma|bones/.test(m)) return 'rock';
  return 'obelisk';
}
// Shape heights (manifest px above the ground point) and widths.
const SHAPES = { rock: [46, 70], pillar: [92, 46], obelisk: [104, 50], egg: [66, 52], crystal: [96, 64], bigcrystal: [122, 78], random: [80, 56], slate: [0, 84] };

// A neutral shape (greys, its own shading and outline) with its ground point at (0, 0), y up the screen negative.
function paintShape(x, shape, h, w) {
  const grad = (x0, x1, a, b) => { const g = x.createLinearGradient(x0, 0, x1, 0); g.addColorStop(0, a); g.addColorStop(1, b); return g; };
  x.lineJoin = 'round'; x.lineWidth = 2.2; x.strokeStyle = 'rgba(20,18,16,0.85)';
  const poly = (pts, fill) => { x.beginPath(); pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.closePath(); x.fillStyle = fill; x.fill(); x.stroke(); };
  const hw = w / 2;
  switch (shape) {
    case 'rock': {
      poly([[-hw, -4], [-hw * 0.8, -h * 0.55], [-hw * 0.3, -h], [hw * 0.35, -h * 0.9], [hw, -h * 0.45], [hw * 0.85, 0], [0, 6]], grad(-hw, hw, '#f4f4f4', '#8a8a8a'));
      poly([[-hw * 0.3, -h], [hw * 0.35, -h * 0.9], [hw * 0.05, -h * 0.45], [-hw * 0.45, -h * 0.55]], 'rgba(255,255,255,0.55)');
      break;
    }
    case 'pillar': {
      const r = hw * 0.62;
      poly([[-r, 0], [-r, -h * 0.86], [-r * 0.4, -h * 0.94], [0, -h * 0.82], [r * 0.5, -h], [r, -h * 0.9], [r, 0]], grad(-r, r, '#ffffff', '#7c7c7c'));
      poly([[-hw, 2], [-hw, -10], [hw, -10], [hw, 2]], grad(-hw, hw, '#e8e8e8', '#6c6c6c'));
      x.strokeStyle = 'rgba(40,36,30,0.35)'; x.lineWidth = 1.5;
      for (const f of [-0.35, 0, 0.35]) { x.beginPath(); x.moveTo(f * r * 2, -12); x.lineTo(f * r * 2, -h * 0.8); x.stroke(); }
      break;
    }
    case 'obelisk': {
      const r = hw * 0.55;
      poly([[-r, 0], [-r * 0.6, -h * 0.85], [0, -h], [r * 0.6, -h * 0.85], [r, 0]], grad(-r, r, '#ffffff', '#767676'));
      poly([[0, -h], [r * 0.6, -h * 0.85], [r, 0], [0, 0]], 'rgba(0,0,0,0.18)');
      poly([[-hw * 0.9, 3], [-hw * 0.9, -8], [hw * 0.9, -8], [hw * 0.9, 3]], grad(-hw, hw, '#dcdcdc', '#666'));
      break;
    }
    case 'egg': {
      const g = x.createRadialGradient(-hw * 0.3, -h * 0.65, 2, 0, -h * 0.45, h * 0.7);
      g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#7a7a7a');
      x.beginPath(); x.ellipse(0, -h * 0.47, hw * 0.78, h * 0.5, 0, 0, Math.PI * 2); x.fillStyle = g; x.fill(); x.stroke();
      x.fillStyle = 'rgba(40,40,40,0.35)';
      for (const [a, b, r] of [[-0.3, 0.6, 4], [0.25, 0.42, 5], [0.05, 0.75, 3], [-0.15, 0.28, 3.5], [0.4, 0.66, 3]]) { x.beginPath(); x.arc(a * hw, -b * h, r, 0, Math.PI * 2); x.fill(); }
      break;
    }
    case 'crystal': case 'bigcrystal': {
      const shards = shape === 'crystal' ? [[0, 1, 0.24], [-0.42, 0.7, 0.2], [0.42, 0.62, 0.2]]
        : [[0, 1, 0.22], [-0.36, 0.78, 0.2], [0.36, 0.74, 0.2], [-0.7, 0.48, 0.16], [0.7, 0.45, 0.16]];
      for (const [cx, k, r] of shards.slice(1).concat([shards[0]])) {
        const X = cx * hw, R = r * w, H = k * h;
        poly([[X - R, 0], [X - R, -H * 0.78], [X, -H], [X + R, -H * 0.78], [X + R, 0]], grad(X - R, X + R, '#ffffff', '#8a8a8a'));
        poly([[X, -H], [X + R, -H * 0.78], [X + R, 0], [X, 0]], 'rgba(0,0,0,0.16)');
        x.strokeStyle = 'rgba(255,255,255,0.7)'; x.lineWidth = 1.5;
        x.beginPath(); x.moveTo(X - R * 0.55, -H * 0.7); x.lineTo(X - R * 0.55, -H * 0.15); x.stroke();
        x.strokeStyle = 'rgba(20,18,16,0.85)'; x.lineWidth = 2.2;
      }
      break;
    }
  }
}
// A slate: a flat plate on the ground (perspective by SIN) with rune strokes, its ground point at its centre.
function paintSlate(x, w) {
  const hw = w / 2, hh = hw * SIN;
  x.save(); x.scale(1, SIN);
  const g = x.createRadialGradient(-hw * 0.2, -hw * 0.2, 2, 0, 0, hw);
  g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#8c8c8c');
  x.beginPath();
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4 + Math.PI / 8; x.lineTo(Math.cos(a) * hw * 0.92, Math.sin(a) * hw * 0.92); }
  x.closePath(); x.fillStyle = g; x.fill();
  x.lineWidth = 3; x.strokeStyle = 'rgba(20,18,16,0.8)'; x.stroke();
  x.strokeStyle = 'rgba(30,26,20,0.55)'; x.lineWidth = 2.5;
  x.beginPath(); x.arc(0, 0, hw * 0.55, 0, Math.PI * 2); x.stroke();
  for (let k = 0; k < 6; k++) {
    const a = k * Math.PI / 3, r0 = hw * 0.62, r1 = hw * 0.82;
    x.beginPath(); x.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); x.lineTo(Math.cos(a + 0.2) * r1, Math.sin(a + 0.2) * r1); x.stroke();
  }
  x.restore();
  return hh;
}
// The Random Gem (the map's question-mark model): a gold "?" over a small glow.
function paintRandom(x, h) {
  const g = x.createRadialGradient(0, -h * 0.5, 2, 0, -h * 0.5, h * 0.55);
  g.addColorStop(0, 'rgba(255,240,170,0.55)'); g.addColorStop(1, 'rgba(255,200,60,0)');
  x.fillStyle = g; x.fillRect(-h, -h * 1.1, 2 * h, h * 1.2);
  x.font = `900 ${Math.round(h * 0.95)}px Georgia, 'Times New Roman', serif`; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  x.lineWidth = 5; x.strokeStyle = 'rgba(40,24,6,0.9)'; x.strokeText('?', 0, -h * 0.12);
  const t = x.createLinearGradient(0, -h, 0, 0); t.addColorStop(0, '#fff6c2'); t.addColorStop(0.5, '#f5c84a'); t.addColorStop(1, '#9a6a14');
  x.fillStyle = t; x.fillText('?', 0, -h * 0.12);
}

// One placeholder sprite for a tower def: { img, sx, sy, ss, w, h, ax, ay, fx } in manifest px (96 a tile).
function makeSprite(def, man) {
  const shape = shapeOf(def), tint = tintOf(def), sizeK = def.class === 'gem' ? 0.86 + 0.05 * (def.qualityIndex || 0) : def.class === 'special' ? 1.08 : 1;
  const [H0, W0] = SHAPES[shape], h = H0 * sizeK, w = (shape === 'slate' ? W0 : W0 * sizeK);
  const pad = 10, cw = Math.ceil(Math.max(w, 96) + pad * 2), top = shape === 'slate' ? w * SIN / 2 + pad : h + pad + 4, ch = Math.ceil(top + (shape === 'slate' ? w * SIN / 2 + pad : 14));
  const ax = cw / 2, ay = top;
  const mk = () => { const c = document.createElement('canvas'); c.width = Math.ceil(cw * Q); c.height = Math.ceil(ch * Q); const x = c.getContext('2d'); x.setTransform(Q, 0, 0, Q, ax * Q, ay * Q); return [c, x]; };
  const [shp, sx0] = mk();
  if (shape === 'slate') paintSlate(sx0, w);
  else if (shape === 'random') paintRandom(sx0, h);
  else if (shape === 'rock' && def.rock && man.props && man.props.rock2 && man.props.rock2.img) {
    const m = man.props.rock2, k = 1.05;
    sx0.drawImage(m.img, ...src(m), -m.ax * k, -m.ay * k, m.w * k, m.h * k);
  } else paintShape(sx0, shape, h, w);
  if (shape === 'random') return { img: shp, sx: 0, sy: 0, ss: Q, w: cw, h: ch, ax, ay, fx: [], gem: shape };
  // the tint: multiply, then keep only the shape's own pixels
  const [out, x] = mk();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.drawImage(shp, 0, 0);
  x.globalCompositeOperation = 'multiply'; x.fillStyle = rgb(tint); x.fillRect(0, 0, out.width, out.height);
  x.globalCompositeOperation = 'destination-in'; x.drawImage(shp, 0, 0);
  x.globalCompositeOperation = 'source-over';
  x.setTransform(Q, 0, 0, Q, ax * Q, ay * Q);
  if (shape !== 'slate' && !def.rock) {   // a glint on every gem, so a dark tint still reads as a stone
    x.globalCompositeOperation = 'lighter';
    const gy = -h * 0.72, g = x.createRadialGradient(-w * 0.12, gy, 0, -w * 0.12, gy, w * 0.22);
    g.addColorStop(0, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(-w, -h * 1.2, 2 * w, h * 1.2);
    x.globalCompositeOperation = 'source-over';
  }
  if (def.class === 'special') {   // a special: a gold ring at its base
    x.save(); x.scale(1, SIN);
    x.lineWidth = 3.5; x.strokeStyle = 'rgba(255,214,90,0.9)';
    x.beginPath(); x.arc(0, 0, Math.max(w, 60) * 0.55, 0, Math.PI * 2); x.stroke();
    x.restore();
  }
  shp.width = shp.height = 0;
  return { img: out, sx: 0, sy: 0, ss: Q, w: cw, h: ch, ax, ay, fx: [], gem: shape };
}
// Puts every Gem TD tower's placeholder sprite into the manifest (once; the sprites of towers that look alike are
// shared).
export function registerGemArt(man) {
  if (man.gemArt) return;
  man.gemArt = true;
  const made = new Map();
  for (const def of [...Object.values(GEMTD_TOWER_DEFS), GEMTD_ROCK_DEF, GEMTD_RANDOM_GEM_DEF]) {
    const k = artKey(def);
    if (man.towers[k]) continue;
    const key = `${shapeOf(def)}|${tintOf(def).join(',')}|${def.class}|${def.qualityIndex ?? ''}|${def.rock ? 'r' : ''}`;
    if (!made.has(key)) made.set(key, makeSprite(def, man));
    man.towers[k] = made.get(key);
  }
}

// ---------------------------------------------------------------------------------------------------- creeps
// The map's creep models to the silhouettes the art has (docs/maps-research.md, the reuse table, and the nearest body
// type for the rest).
const CREEP_LOOK = {
  rat: 'n00J', skink: 'n00J', zombie: 'u004', gargoyle: 'gryphon', ancientofwonder: 'treant', mountaingiant: 'e000',
  murlocmutant_v1: 'n00J', goblinzeppelin: 'n00I', medivh: 'mage', militia: 'bandit', nagamyrmidon: 'hydra',
  greendragonwelp: 'u005', nerubian: 'cryptfiend', ogrelord: 'thrall', felgaurdblue: 'warlord', hippogryph: 'gryphon',
  wolfrider: 'wolfrider', razormanechief: 'centaur', seaelemental: 'hydra', riddenhippogryph: 'gryphon',
  revenantofthewaves: 'wraith', warwagon_v1: 'h01I', skeletonorc: 'grunt', netherdragon: 'u005', sludgemonster: 'u004',
  spiritwalker: 'o002', heromoonpriestess: 'priestess', snowowl: 'n00I', seaturtlerange: 'n00J',
  ogreoneheaded: 'thrall', pandarenbrewmaster: 'paladin', blackdragon: 'u005', orcwarlock: 'farseer', demoness: 'darkmage',
  evilsylvanas: 'banshee', reddragon: 'u005', tauren: 'warlord', herotaurenchieftain: 'warlord', villagerman: 'bandit',
  spiritwyvern: 'banshee', abomination: 'u004', murgulshadowcaster: 'necromancer', wisp: 'shade', polarbear: 'ugho',
  rexxar: 'wolfrider_fel', lobstrokkred: 'n00J', phoenix: 'h01M', meatwagon: 'h01B', marine: 'knight',
  // the bosses
  warlock: 'darkmage', doomguard: 'deathknight', wendigoshaman: 'farseer', shaman: 'farseer', orcwarlockguldan: 'necromancer',
  spiritofvengeance: 'o002', sorceress: 'mage', infernal: 'infernal',
};
const MODEL_OF = new Map([...GEMTD_LEVELS, ...Object.values(GEMTD_BOSSES)].map(r => [r.id, base(r.model).toLowerCase()]));
// The look key (man.creeps) a Gem TD creep def is drawn with.
export function creepLook(def, creeps) {
  const k = CREEP_LOOK[MODEL_OF.get(def.id)];
  if (k && creeps[k]) return k;
  return def.flying ? (creeps.gryphon ? 'gryphon' : Object.keys(creeps)[0]) : (creeps.grunt ? 'grunt' : Object.keys(creeps)[0]);
}

// ---------------------------------------------------------------------------------------------------- the renderer
export class GemRenderer extends WorldRenderer {
  constructor(canvas, assets) {
    registerGemArt(assets.man);
    super(canvas, assets, worldPlan('gemtd', gemLayout, GEMTD_FIELDS.length));
    this.proxies = new Map();
  }
  // a creep: its silhouette (creepLook) at the size of the lane creeps, a boss a third larger
  look(def) {
    let p = this.proxies.get(def);
    if (!p) {
      p = Object.create(def, { look: { value: creepLook(def, this.man.creeps) }, art: { value: 'gem-look' }, scale: { value: def.boss ? 1.35 : 1 } });
      this.proxies.set(def, p);
    }
    return def.look ? super.look(def) : super.look(p);
  }
  techOf() { return []; }
  // A slate stands over the grid (it blocks nothing, so no tile holds it): under the point within a tile of its centre.
  pickAt(world, order, X, Y) {
    const out = super.pickAt(world, order, X, Y);
    if (out && (out.tower || out.creep)) return out;
    const gx = X / P, gy = (Y / P - TOP) / SIN;
    for (const slot of order) {
      const a = this.areaOf(slot), L = world.lanes[slot];
      if (!a || !L) continue;
      for (const t of L.towers) {
        if (t.def.class !== 'slate' || Math.hypot(gx - a.ox - t.x, gy - a.oy - t.y) > SLATE_PICK) continue;
        const hit = out || { slot, i: order.indexOf(slot), c: -1, r: -1, creep: null };
        hit.tower = t; hit.towerSlot = slot;
        return hit;
      }
    }
    return out;
  }
  // a tower: a slate is drawn with the ground marks, a rock going (Remove) fades over its delay
  drawTowerLtw(ctx, tw, lane, t) {
    if (tw.def.class === 'slate') return;
    if (tw.removeAt !== undefined) { ctx.save(); ctx.globalAlpha = 0.35; this.drawTower(ctx, tw, lane, t); ctx.restore(); return; }
    if (tw.held && tw.def.class !== 'random') { ctx.save(); ctx.globalAlpha = 0.82; this.drawTower(ctx, tw, lane, t); ctx.restore(); return; }
    this.drawTower(ctx, tw, lane, t);
  }
  // As the world's, with a tower's selection ring for Gem TD's towers (whose defs have a class, not upgrades), the
  // slates flat on the ground under everything, and the Swap's first mark.
  groundMarks(ctx, world, slot, i, rect, view, fx, t, shadows, s, tx, ty, n) {
    const a = this.areaOf(slot), lane = world.lanes[slot], [dx, dy] = this.off(a);
    ctx.setTransform(s, 0, 0, s, tx + dx * s, ty + dy * s);
    const lr = [rect[0] - dx, rect[1] - dy, rect[2] - dx, rect[3] - dy];
    const ux0 = lr[0] / P - 2, ux1 = lr[2] / P + 2;
    const vy0 = (lr[1] / P - TOP) / SIN - 0.6, vy1 = ((lr[3] + REACH) / P - TOP) / SIN + 0.6;
    const vis = (o) => o.x >= ux0 && o.x <= ux1 && o.y >= vy0 && o.y <= vy1;
    if (slot === view.me && view.placing) this.drawGrid(ctx, lane, view);
    for (const tw of lane.towers) if (tw.def.class === 'slate' && vis(tw)) this.sprite(ctx, this.man.towers[artKey(tw.def)], sx(tw.x), sy(tw.y), false, null, TK);
    if (fx) fx.drawGround(ctx, lr);
    const sel = view.sel && view.sel.slot === slot && !view.sel.away ? view.sel.o : null;
    const hov = view.hoverTower && view.hoverSlot === slot ? view.hoverTower : null;
    const range = (o) => (o.def.range || 0) / TILE * P;
    if (sel && sel.def.class && range(sel)) this.ring(ctx, sx(sel.x), sy(sel.y), range(sel), 'rgba(255,255,255,0.55)', 1.5, [6, 5], 'rgba(255,255,255,0.05)');
    if (hov && hov !== sel && range(hov)) this.ring(ctx, sx(hov.x), sy(hov.y), range(hov), 'rgba(255,255,255,0.25)', 1, [4, 6]);
    if (shadows) {
      for (const tw of lane.towers) if (vis(tw) && tw.def.class !== 'slate') this.blob(ctx, sx(tw.x) + 1, sy(tw.y) + 1, P * 0.42, 0.14);
      for (const c of lane.creeps) if (vis(c)) this.blob(ctx, sx(c.x) + 1, sy(c.y) + 1, P * (c.def.flying ? 0.16 : 0.2), c.def.flying ? 0.12 : 0.16);
    }
    this.auraRings(ctx, lane, vis, t);
    const mark = lane.swapFirst;
    if (mark && !mark.removed) this.selection(ctx, sx(mark.x), sy(mark.y), P * 0.52, '#5ad8ff', [5, 4]);
    if (sel && view.sel.group) this.groupRings(ctx, view.sel, vis);
    else if (sel) {
      if (sel.def.class) this.selection(ctx, sx(sel.x), sy(sel.y), P * 0.5, sel.owner === view.me ? '#5aff4a' : '#ffd84a');
      else this.selection(ctx, sx(sel.x), sy(sel.y), P * (sel.def.flying ? 0.3 : 0.34), '#ff4a3a');
    }
    const oy = a.oy;
    for (const tw of lane.towers) if (vis(tw) && tw.def.class !== 'slate') n = this.addItem(n, oy + tw.y, 1, tw, i);
    for (const c of lane.creeps) if (vis(c)) n = this.addItem(n, oy + c.y + 0.001, 2, c, i);
    if (fx) for (const d of fx.corpses) if (vis(d)) n = this.addItem(n, oy + d.y, 3, d, i);
    return n;
  }
  // the build grid: the field's buildable tiles (the '-maze' tiles too) that are free
  drawGrid(ctx, lane, view) {
    const h = view.hover;
    if (!h || h.slot !== view.me) return;
    for (let r = Math.max(0, h.r - 4); r <= Math.min(lane.rows - 1, h.r + 4); r++) for (let c = Math.max(0, h.c - 4); c <= Math.min(lane.cols - 1, h.c + 4); c++) {
      if (!lane.isBuildable(c, r)) continue;
      const near = Math.max(Math.abs(c - h.c), Math.abs(r - h.r));
      const ok = !lane.towerAt(c, r);
      const al = near === 0 ? 0.42 : 0.16 * (1 - near / 5);
      ctx.fillStyle = ok ? `rgba(90,255,80,${al})` : `rgba(255,70,50,${al})`;
      const Y0 = sy(r), Y1 = sy(r + 1);
      ctx.fillRect(c * P + 1, Y0 + 1, P - 2, Y1 - Y0 - 2);
    }
  }
  // the ghost of what is being placed: the Random Gem, or a slate being teleported (its range shown)
  drawGhost(ctx, lane, view) {
    const def = view.placing, h = view.hover, m = this.man.towers[artKey(def)];
    const X = sx(h.c + 0.5), Y = sy(h.r + 0.5), ok = h.why === null;
    if (def.range && def.class !== 'random') this.ring(ctx, X, Y, def.range / TILE * P, ok ? 'rgba(160,255,140,0.8)' : 'rgba(255,120,100,0.8)', 1.5, [6, 5], ok ? 'rgba(120,255,100,0.06)' : 'rgba(255,80,60,0.06)');
    ctx.save(); ctx.globalAlpha = 0.65; if (m) this.sprite(ctx, m, X, Y, false, null, TK); ctx.restore();
    if (!ok) { ctx.save(); ctx.globalAlpha = 0.35; ctx.fillStyle = '#ff3020'; ctx.fillRect(h.c * P + 2, sy(h.r) + 2, P - 4, sy(h.r + 1) - sy(h.r) - 4); ctx.restore(); }
  }
}
