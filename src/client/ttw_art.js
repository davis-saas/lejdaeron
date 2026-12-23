// Tropical Tower Wars' placeholder art and its renderer (docs/PLAN-maps.md, Phase 10), until the art pipeline renders
// the map's own models.
//
// Towers follow the race generator's art reuse table (src/data/ttw_races.js TTW_RACE_UNITS[id].art, from
// docs/maps-research.md): 'same model' and 'family' towers draw the sprite it names (a Line Tower Wars tower, or a
// tower of the named family, the family's first tower in src/data/towers.js), a standing unit (a creep sprite named for
// a tower) draws its walk frame 0 facing the camera; a 'new' tower (no sprite of its own yet) draws the sprite of its
// nearest relative that has one (the unit it upgrades from or to), else its race's commonest. The race's buildings
// (population and research buildings) and the leavers' blocks are HUD-only: on the ground they are a plain stone plinth
// with the owner's colour, their parts shown in the console. The sprites go into the art manifest as
// man.towers['ttw:<id>'] (the art key the client's def proxies carry: TTW unit ids collide with Line Tower Wars'), so
// the shared renderer, the effects and the console icons draw them as any tower.
// Creeps: each creep's name to the nearest silhouette the art has (CREEP_LOOK; the map's creep data carries no model),
// bosses a third larger.
//
// TtwRenderer is the world renderer (src/client/world.js) with the map's two halves as its two areas (slot = team: 1
// north, 2 south), each drawn north up (the half's local y grows north; src/client/ttw.js flips what it hands over), no
// tech areas, a name plate per player area, and the fogged half (the enemy's, while no Reveal or -fs lifts it) dimmed
// with nothing of it drawn.
import { P, sx, sy } from '../render.js?v=699a447cb7ee';
import { TTW_TERRAIN } from '../data/ttw.js?v=699a447cb7ee';
import { TTW_RACE_UNITS, TTW_RACES } from '../data/ttw_races.js?v=699a447cb7ee';
import { TTW_TOWER_DEFS, TTW_BLOCK_DEF } from '../data/ttw_defs.js?v=699a447cb7ee';
import { TOWERS } from '../data/towers.js?v=699a447cb7ee';
import { halfGeometry } from '../ttw/field.js?v=699a447cb7ee';
import { TILE } from '../level.js?v=699a447cb7ee';
import { EXPOSE } from '../ttw/vault.js?v=699a447cb7ee';
import { WorldRenderer, worldPlan } from './world.js?v=699a447cb7ee';
import { TTW_HEX as PLAYER_HEX, TTW_TEXT } from './common.js?v=699a447cb7ee';

const T = TTW_TERRAIN, WT = 128;
export const artOf = (id) => 'ttw:' + id;
// The creep sprite each TTW creep is drawn with, by its name (the nearest body type).
export const CREEP_LOOK = {
  'Carrion Beetle': 'cryptfiend', 'Shade': 'shade', 'Spell Breaker': 'spellbreaker', 'Abomination': 'u004', 'Archer': 'dryad',
  'Clockwerk Goblin': 'h01I', 'Ground Spider': 'cryptfiend', 'Crab': 'n00J', 'Shaman': 'farseer', 'Dire Wolf': 'wolfrider',
  'Huntress': 'priestess', 'Spirit of Vengeance': 'o002', 'Spirit Walker': 'o002', 'Tauren': 'warlord', 'Sea Witch': 'hydra',
  'Pit Lord': 'infernal', 'Knight': 'knight', 'Dark Assassin': 'darkmage', 'Raider': 'wolfrider_fel', 'Earth Spirit': 'e000',
  'Dreadlord': 'deathknight', 'Destroyer': 'u005', 'Atmodoz Arachnid': 'cryptfiend', 'Spirit Wyvern': 'banshee',
  'Ghost Guardian': 'wraith', 'Drenaei Ancestor': 'druid', 'Wraith': 'wraith', 'Spirit Wolf': 'wolfrider',
  'Ogre Warlord': 'thrall', 'Gargoyle': 'gryphon', 'Depth Revenant': 'wraith', 'Cray Salamander': 'u005', 'Feral Hound': 'wolfrider',
  'Parallel Void': 'shade', 'Tidal Beast': 'hydra', 'Treasure Wagon': 'h01B', 'Elder Sasquatch': 'ugho', 'Stalker': 'cryptfiend',
  'Undefeatable': 'deathknight', 'Spiderling': 'cryptfiend',
};
export function creepLook(def, creeps) {
  const k = CREEP_LOOK[def.name];
  if (k && creeps[k]) return k;
  return def.flying ? (creeps.gryphon ? 'gryphon' : Object.keys(creeps)[0]) : creeps.grunt ? 'grunt' : Object.keys(creeps)[0];
}

// ---------------------------------------------------------------------------------------------------- towers
// The race generator's family names to Line Tower Wars tower kinds (src/data/towers.js) or creep sprites.
const FAMILY_TOWER = { 'guard tower': 'guard', 'cannon tower': 'cannon', 'arcane tower': 'arcane', 'frost tower': 'frost', 'fire tower': 'fire',
  'water tower': 'water', 'poison tower': 'poison', 'moon tower': 'moon', 'light tower': 'light', 'shroom tower': 'shroom', artillery: 'artillery',
  ballista: 'ballista', rifleman: 'rifle', archer: 'archer', wisp: 'wisp', ogre: 'ogre' };
const FAMILY_CREEP = { treant: 'treant', centaur: 'centaur', 'crypt fiend': 'cryptfiend', 'death knight': 'deathknight', necromancer: 'necromancer',
  banshee: 'banshee', grunt: 'grunt', 'wolf rider': 'wolfrider', knight: 'knight', dryad: 'dryad', 'far seer': 'farseer', gryphon: 'gryphon',
  hydra: 'hydra', kodo: 'packhorse', abomination: 'u004' };
const firstOfKind = (kind) => Object.keys(TOWERS).find(id => TOWERS[id].kind === kind) || null;
// A sprite string of the reuse table to { tower: key } | { creep: key } | null.
export function spriteOf(sprite) {
  if (!sprite) return null;
  const s = String(sprite).split(' (')[0].trim();
  let m = /^tower (\w+)$/.exec(s);
  if (m) return { tower: m[1] };
  m = /^creep (\w+)$/.exec(s);
  if (m) return { creep: m[1] };
  if (FAMILY_TOWER[s]) { const id = firstOfKind(FAMILY_TOWER[s]); return id ? { tower: id } : null; }
  if (FAMILY_CREEP[s]) return { creep: FAMILY_CREEP[s] };
  return null;
}
// What each TTW unit is drawn with: { tower } | { creep } | { building: true }, and how ('same', 'family', 'relative',
// 'race', 'building').
export function ttwSprite(id) {
  const u = TTW_RACE_UNITS[id], d = TTW_TOWER_DEFS[artOf(id)];
  if (!u || id === TTW_BLOCK_DEF.id) return { building: true, how: 'building' };
  const race = TTW_RACES[u.race];
  if ((d && d.noAttack) || (race && race.buildings.includes(id))) return { building: true, how: 'building' };
  const own = spriteOf(u.art && u.art.sprite);
  if (own) return { ...own, how: u.art.reuse === 'same model' ? 'same' : 'family' };
  // a new model: the nearest relative with a sprite (breadth first through what it upgrades from and to)
  const seen = new Set([id]), q = [id];
  while (q.length) {
    const x = q.shift(), r = TTW_RACE_UNITS[x];
    for (const y of [...(r.from || []), ...(r.upgrades || [])]) {
      if (seen.has(y) || !TTW_RACE_UNITS[y]) continue;
      seen.add(y); q.push(y);
      const s = spriteOf(TTW_RACE_UNITS[y].art && TTW_RACE_UNITS[y].art.sprite);
      if (s) return { ...s, how: 'relative' };
    }
  }
  // else the race's commonest sprite, else the archer tower
  const n = new Map();
  for (const x of race ? race.towers : []) { const s = spriteOf(TTW_RACE_UNITS[x].art && TTW_RACE_UNITS[x].art.sprite); if (s) { const k = JSON.stringify(s); n.set(k, (n.get(k) || 0) + 1); } }
  const best = [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return best ? { ...JSON.parse(best[0]), how: 'race' } : { tower: 'h003', how: 'race' };
}
// A creep's walk frame 0 facing the camera as a tower sprite entry (a standing unit).
function standing(man, key) {
  const C = man.creeps[key], a = C && C.anims && C.anims.walk;
  if (!a || !a.rects || !a.rects.length || !a.dirs) return null;
  const d = Math.max(0, a.dirs.indexOf('S')), r = a.rects[d * a.frames];
  if (!r) return null;
  return { pg: a.pg, sx: r[0], sy: r[1], w: r[2], h: r[3], ax: r[4], ay: r[5], fx: [], ss: a.pg.q || 1, img: a.pg.img || null, ox: 0, oy: 0, standing: true };
}
// The HUD-only buildings' plinth: a low stone block (drawn here, white-grey, the owner's colour added on the ground).
function plinth() {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas'), w = 84, h = 70;
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(0,0,0,0.25)'; x.beginPath(); x.ellipse(42, 58, 38, 10, 0, 0, Math.PI * 2); x.fill();
  const g = x.createLinearGradient(8, 0, 76, 0); g.addColorStop(0, '#8a857a'); g.addColorStop(1, '#4e4a42');
  x.fillStyle = g; x.strokeStyle = 'rgba(20,18,16,0.9)'; x.lineWidth = 2;
  x.beginPath(); x.moveTo(10, 30); x.lineTo(42, 18); x.lineTo(74, 30); x.lineTo(74, 52); x.lineTo(42, 64); x.lineTo(10, 52); x.closePath(); x.fill(); x.stroke();
  x.fillStyle = '#b8b2a4'; x.beginPath(); x.moveTo(10, 30); x.lineTo(42, 18); x.lineTo(74, 30); x.lineTo(42, 42); x.closePath(); x.fill(); x.stroke();
  x.beginPath(); x.moveTo(42, 42); x.lineTo(42, 64); x.stroke();
  return { img: c, ss: 1, sx: 0, sy: 0, w, h, ax: 42, ay: 58, fx: [], building: true };
}
export function registerTtwArt(man) {
  if (man.ttwArt) return;
  man.ttwArt = true;
  const stand = new Map(), block = plinth();
  const fallback = man.towers.h003 || Object.values(man.towers)[0];
  for (const id of [...Object.values(TTW_TOWER_DEFS).map(d => d.id), TTW_BLOCK_DEF.id]) {
    const s = ttwSprite(id);
    let m = null;
    if (s.building) m = block;
    else if (s.tower) m = man.towers[s.tower] || null;
    else if (s.creep) { if (!stand.has(s.creep)) stand.set(s.creep, standing(man, s.creep)); m = stand.get(s.creep); }
    man.towers[artOf(id)] = m || fallback;
  }
}

// ---------------------------------------------------------------------------------------------------- the halves
// Team `team`'s half as a map layout for the world renderer: its mask, spawns, Start and Leave rects and the ship drawn
// north up (render row r is the half's local row rows-1-r), at its place on the island.
export function halfLayout(team) {
  const G = halfGeometry(team), L = G.layout, n = L.rows, flip = ([c, r]) => [c, n - 1 - r];
  return {
    id: 'ttw-half-' + team, cols: L.cols, rows: n, mask: L.mask.slice().reverse(), spawn: L.spawn.map(flip), exit: L.exit.map(flip),
    checkpoints: L.checkpoints.map(cp => cp.map(flip)),
    world: { x: T.x0 + WT * G.C0 + WT / 2, y: T.y0 + WT * (G.R0 + n - 1) + WT / 2 },
  };
}
// A WC3 point to a half's render-local tile units (x east, y south from the half's north-west corner).
export function renderOfWorld(team, wx, wy) {
  const G = halfGeometry(team);
  return [(wx - T.x0) / WT - G.C0, G.rows - ((wy - T.y0) / WT - G.R0)];
}

// ---------------------------------------------------------------------------------------------------- the renderer
export class TtwRenderer extends WorldRenderer {
  constructor(canvas, assets) {
    registerTtwArt(assets.man);
    super(canvas, assets, worldPlan('ttw', halfLayout, 2));
    this.proxies = new Map();
  }
  // a creep: its silhouette (creepLook) at the size of the lane creeps, a boss a third larger
  look(def) {
    let p = this.proxies.get(def);
    if (!p) {
      p = Object.create(def, { look: { value: creepLook(def, this.man.creeps) }, art: { value: 'ttw-look' }, scale: { value: def.boss ? 1.35 : 1 } });
      this.proxies.set(def, p);
    }
    return super.look(p);
  }
  techOf() { return []; }
  // the fogged half (world.fog: its team, or null) dimmed over all its ground
  dims(world) {
    const key = String(world.fog);
    if (this.dimKey === key) return this.dimPaths;
    const out = new Map(), a = world.fog ? this.areaOf(world.fog) : null;
    if (a) {
      const path = new Path2D();
      for (let r = 0; r < a.rows; r++) for (let c = 0; c < a.cols; c++) if (a.L.mask[r][c] !== '#') path.rect(sx(a.ox + c), sy(a.oy + r), P, sy(a.oy + r + 1) - sy(a.oy + r));
      out.set(a.slot, path);
    }
    this.dimKey = key; this.dimPaths = out;
    return out;
  }
  // a HUD-only building: its plinth with the owner's colour on the ground around it
  drawTowerLtw(ctx, tw, lane, t) {
    const m = this.man.towers[tw.def.art];
    if (m && m.building) {
      const X = sx(tw.x), Y = sy(tw.y);
      ctx.save(); ctx.globalAlpha = 0.7; ctx.strokeStyle = PLAYER_HEX[tw.owner] || '#888'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(X, Y, P * 0.42, P * 0.42 * 0.6, 0, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
    }
    super.drawTowerLtw(ctx, tw, lane, t);
  }
  // The builder on its way (ttw_card.js MOVE): the reach of its Expose Weakness and a flag, no tower.
  drawGhost(ctx, lane, view) {
    if (!view.placing.move) return super.drawGhost(ctx, lane, view);
    const h = view.hover, ok = h.why === null, X = sx(h.c + 0.5), Y = sy(h.r + 0.5);
    this.ring(ctx, X, Y, view.placing.range / TILE * P, ok ? 'rgba(200,160,255,0.8)' : 'rgba(255,120,100,0.8)', 1.5, [6, 5], 'rgba(180,120,255,0.06)');
    this.flag(ctx, X, Y, PLAYER_HEX[view.player]);
  }
  flag(ctx, X, Y, color) {
    ctx.save();
    ctx.strokeStyle = '#2a1c10'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X, Y - P * 0.8); ctx.stroke();
    ctx.fillStyle = color || '#888'; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(X, Y - P * 0.8); ctx.lineTo(X + P * 0.42, Y - P * 0.65); ctx.lineTo(X, Y - P * 0.48); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  // The builders whose Expose Weakness is researched stand on the ground as a flag with its reach (src/ttw/vault.js);
  // the other builders are not drawn (they are points: docs/SPEC-ttw.md 17b).
  auraRings(ctx, lane, vis, t) {
    super.auraRings(ctx, lane, vis, t);
    const M = lane.view && lane.view.match, team = lane.f && lane.f.team;
    if (!M || lane.view.fog === team) return;
    for (const s of M.ring) {
      const p = M.players[s];
      if (p.team !== team || !p.race || p.hidden || p.gone || !(p.techs[EXPOSE.research] > 0)) continue;
      const [x, y] = renderOfWorld(team, ...p.builderAt);
      this.ring(ctx, sx(x), sy(y), EXPOSE.area / TILE * P, 'rgba(200,160,255,0.35)', 1.5, [4, 7]);
      this.flag(ctx, sx(x), sy(y), PLAYER_HEX[s]);
    }
  }
  plateColors(slot) { return [PLAYER_HEX[slot], TTW_TEXT[slot]]; }
  // Each player's area of the half gets its owner's plate at its north-west corner (in the view); the fogged half says so.
  plate(ctx, world, slot, i, cam, view) {
    const M = world.match, a = this.areaOf(slot), G = halfGeometry(slot);
    if (!M || !a) return;
    for (const area of G.areas) {
      const s = area + 1, p = M.players[s], box = G.areaBox[area];
      const [x0, y0] = renderOfWorld(slot, box[0], box[3]), [x1, y1] = renderOfWorld(slot, box[2], box[1]);
      const at = cam.toScreen(sx(a.ox + x0 + 0.2), sy(a.oy + y0 + 0.2)), end = cam.toScreen(sx(a.ox + x1), sy(a.oy + y1));
      if (end.x < 0 || at.x > this.vw || end.y < 0 || at.y > this.vh) continue;
      const name = p ? p.name : 'Open', role = !p ? 'Nobody plays here' : s === view.player ? 'You' + (p.race ? ' · ' + world.raceName(p.race) : '')
        : (p.race ? world.raceName(p.race) : 'No race yet') + (p.left ? ' · left' : '');
      ctx.font = "800 13px 'Alegreya Sans', sans-serif";
      let w = ctx.measureText(name).width;
      ctx.font = "600 11px 'Alegreya Sans', sans-serif";
      w = Math.max(w, ctx.measureText(role).width) + 30;
      const top = view.insets ? view.insets.top : 6, hgt = 34;
      let x = Math.min(Math.max(6, at.x), end.x - w), y = Math.min(Math.max(top, at.y), end.y - hgt);
      const av = view.avoid;
      if (av && x < av[2] && av[0] < x + w && y < av[3] && av[1] < y + hgt) x = av[2] + 8;
      if (y + hgt <= this.vh - (view.insets ? view.insets.bottom : 6) && x + w > 0 && x < this.vw) this.namePlate(ctx, p ? s : 9, name, role, x, y, w, hgt);
    }
    if (world.fog === slot) {
      const c = cam.toScreen(sx(a.ox + a.cols / 2), sy(a.oy + a.rows / 2));
      ctx.textAlign = 'center'; ctx.font = "900 24px 'Cinzel', serif";
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeText(world.teamName(slot), c.x, c.y);
      ctx.fillStyle = 'rgba(220,206,180,0.7)'; ctx.fillText(world.teamName(slot), c.x, c.y);
      ctx.font = "700 13px 'Alegreya Sans', sans-serif"; ctx.fillStyle = 'rgba(220,206,180,0.6)';
      ctx.fillText("The enemy's half: masked until a Reveal", c.x, c.y + 22);
      ctx.textAlign = 'left';
    }
  }
}
