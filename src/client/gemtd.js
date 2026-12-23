// The Gem TD screen (docs/PLAN-maps.md, Phase 5): Gem TD's own game (src/gemtd/match.js GemMatch) vs Computer, the
// computer players (src/gemtd/bot.js) racing on the other fields, or alone for practice; and vs Players (Phase 6:
// attach(session, { online }) from src/client/online.js, the host's GemMatch mirrored by src/net/gem.js). It is the Line Tower Wars
// screen (src/client/ltw.js: the session, the camera, the mouse and touch input, the chat line, the menus) with Gem TD's
// renderer (src/client/gemtd_art.js) and console (src/client/gemtd_hud.js), and Gem TD's input:
//   - Place Random Gem (E, the map's key, or the Miner's card): click spots of your field, one gem a click while the round's lumber
//     lasts (a finger taps a spot, then taps it again); Esc or a right click stops;
//   - the choice: select one of the round's 5 gems, its card has the choice's buttons;
//   - Swap: pick one of your towers, then the other (the Miner's card, or a tower's own button); Teleport: a slate's
//     button, then the spot it goes to;
//   - the rank board's rows, the minimap, Home / F1 (your field) and F2 (the next field) move the camera over every
//     field.
// When every field is done (finished, lost or left) the final ranking shows; a player who lost or finished first sees
// their result and may watch the others.
import { createLocalSession } from '../session_local.js?v=699a447cb7ee';
import { GEMTD_RULES, GEMTD_FIELDS, GEMTD_TOWERS } from '../data/gemtd.js?v=699a447cb7ee';
import { GEMTD_RANDOM_GEM_DEF } from '../data/gemtd_defs.js?v=699a447cb7ee';
import { gemText, towerDef } from '../gemtd/field.js?v=699a447cb7ee';
import { COLLECT_RECIPE } from '../gemtd/specials.js?v=699a447cb7ee';
import { P } from '../render.js?v=699a447cb7ee';
import { LtwMode } from './ltw.js?v=699a447cb7ee';
import { replaced } from './group.js?v=699a447cb7ee';
import { GemRenderer } from './gemtd_art.js?v=699a447cb7ee';
import { GemHud } from './gemtd_hud.js?v=699a447cb7ee';
import { whyNotPlaceNow, RECIPES, EXTRA_CHANCE_QUALITY, EXTRA_INFO, MAP_KEYS, qualityNumeral, boardTime, boardPct } from './gemtd_card.js?v=699a447cb7ee';
import { MAP } from './maps.js?v=699a447cb7ee';
import { lastInput, clickWord } from './touch.js?v=699a447cb7ee';
import { screen, hideScreen, slotsFor } from './screens.js?v=699a447cb7ee';
import { PLAYER_HEX, PLAYER_TEXT, DIFF_NAME, esc, ordinal, short, botNamed, clock } from './common.js?v=699a447cb7ee';

const R = GEMTD_RULES;
const $ = (id) => document.getElementById(id);
const DONE_DELAY = 2500;   // ms between my loss or finish and my result
// -zoom N: WC3's camera distance, 1650 by default (the engine's; the map's Commands help names it); the view's default
// zoom stands for it, and N scales it (a larger N is farther), within the camera's own limits.
const ZOOM_DEFAULT = 1650, ZOOM_HOME = 36;
const KEY = (k) => `<b>${k}</b>`;

const gemKeys = (online) => `<ul class="ov-keys">
  <li class="touch-keys">On a touch screen: tap <b>Place Random Gem</b>, then a spot of your field, then the same spot again. Tap one of your towers twice to select all of its kind in view. Drag to move the view, pinch to zoom, hold a button or a unit for its details.</li>
  <li class="mouse-keys">${KEY(MAP_KEYS.place)} places Random Gems: click a spot of your field for each of the round's ${R.gemsPerRound}. <b>Esc</b> or a right click stops.</li>
  <li>Once the round's last gem is up, select one of them: its buttons keep it (${KEY(MAP_KEYS.keep)}), downgrade it (${KEY(MAP_KEYS.downgrade)}), combine copies (${Object.keys(R.combine.counts).map(n => '×' + n).join(', ')}: ${KEY(MAP_KEYS.x2)}, ${KEY(MAP_KEYS.x3)}) or make the special the round's gems complete (${KEY(MAP_KEYS.special)}). The others become rocks; <b>Remove</b> (${KEY(MAP_KEYS.remove)}) takes a rock away for free. ${KEY(MAP_KEYS.swap)} swaps two towers or rocks.</li>
  <li class="mouse-keys">Hold the <b>left button</b> and drag a box to select many at once, or double-click one for all of its kind in view. <b>Shift</b> adds more or takes one out. <b>Remove</b> then clears every rock of them, an upgrade goes to every special of the lit type; <b>Tab</b> lights the next type.</li>
  <li>Leave the creeps a way through the ${GEMTD_FIELDS[0].checkpoints.length} checkpoints: a creep with no way is moved to its next checkpoint (<b>Block detected</b>). A leak from level ${R.leak.safeBelowLevel} on loses the game.</li>
  <li>The <b>Mine</b> tab researches Gem Quality (better odds for every gem) and, from ${EXTRA_CHANCE_QUALITY}, buys an Extra Chance at one kind's Perfect gem or a slate.</li>
  <li class="mouse-keys"><b>Tab</b> switches between the Miner and the Mine. Pan with the arrow keys, the screen edges or a right or middle drag, zoom with the wheel. <b>Home</b> or <b>F1</b> shows your field, <b>F2</b> the next one; the ranking's rows show theirs.</li>
  <li class="mouse-keys"><b>Enter</b> opens the chat line for the map's commands: <b>-zoom N</b> (the view's distance: 1650 is the default, 2400 a common choice), <b>-air</b> (the air levels), <b>-bars</b>, <b>-maze</b> (until the first gem of level 1 is done), <b>-extra</b> (on level 1 until a gem is done) and <b>-debug</b> (creeps stuck at the start).</li>
  <li class="mouse-keys">${online ? '<b>F10</b> opens this menu.' : '<b>P</b> pauses, <b>1</b> <b>2</b> <b>3</b> set the speed, <b>F10</b> opens this menu.'}</li>
</ul>`;

export class GemMode extends LtwMode {
  constructor(opts) {
    super(opts);
    const cancel = this.actions.cancel;
    this.actions.cancel = () => { cancel(); if (this.view) this.view.aim = null; };
  }
  get fxGem() { return true; }   // (the effects of a Gem TD field: no lives, the map's floating texts)
  isTower(o) { return !!(o && o.def.class); }   // (its defs have a class, not upgrades)
  // -zoom N (the map's chat command): the view's distance as WC3's camera's, the default zoom for 1650
  zoomTo(n) {
    if (!(n > 0)) return;
    const z = (ZOOM_HOME * ZOOM_DEFAULT / n) / P;
    this.cam.zoomBy(z / this.cam.zoom);
    this.hover();
  }
  // setup: { map: 'gemtd', bots: [difficulty, ...] } (no bots: practice, alone on the map)
  start(setup) {
    this.setup = setup;
    this.practice = !setup.bots || setup.bots.length === 0;
    this.attachedLocal = true;
    const slots = this.practice ? [{ slot: 1, name: 'Red', kind: 'human' }] : slotsFor(setup);
    this.attach(createLocalSession({ slots, map: 'gemtd', options: { rules: 'gemtd' } }));
  }
  attach(session, opts) {
    if (!this.attachedLocal) this.practice = false;   // vs Players (online.js attaches its session directly)
    this.attachedLocal = false;
    document.body.classList.add('gemtd');   // (before the console is built: its parts of the page show)
    super.attach(session, opts);
    this.view.aim = null;
    // a field whose player is out says it as the map does ("has lost!", "is gone!!!"); a finisher's field is done
    this.view.outText = (p) => (p.finished ? gemText('finished', { player: p.name }) : p.lost ? gemText('lost', { player: p.name })
      : p.gone ? gemText('gone', { player: p.name }) : `${p.name} has left`);
    this.doneAt = null; this.stage = null;
  }
  stop() {
    if (!this.active) return;
    super.stop();
    document.body.classList.remove('gemtd');
    document.getElementById('board').classList.remove('gem');
  }
  mapIdOf() { return 'gemtd'; }
  mapNameOf() { return MAP.gemtd.name; }
  rendererFor() { return (this.gemRenderer ||= new GemRenderer(this.canvas, this.assets)); }
  makeHud() { return new GemHud(this); }
  intro() {
    const others = this.world.ring.filter(s => s !== this.me), humans = others.filter(s => this.world.players[s].kind === 'human').length;
    this.hud.announce(this.mapName, this.practice ? 'Practice: your field alone'
      : this.online ? `You and ${others.length} other player${others.length === 1 ? '' : 's'}${humans < others.length ? ` (${others.length - humans} computer)` : ''}, each on a field`
      : `You and ${others.length} computer players, each on a field`);
    this.hud.message(`Place ${R.gemsPerRound} gems a round, keep or combine one, survive the wave. ${lastInput() === 'touch' ? 'The <b>Menu</b> button has the controls.' : 'Press <b>F10</b> for the menu and the keys.'}`, '#b9ad94');
  }
  targetTitle() { return 'The next field'; }
  // F2: the next field after the one in view (every field is a race of its own: nobody sends creeps)
  jumpTarget() {
    const o = this.order, i = o.indexOf(this.viewedSlot());
    this.jumpTo(o[(i + 1) % o.length]);
  }
  keysHelp(online) { return gemKeys(online); }
  roles() { this.view.target = null; this.view.feeder = null; }
  get field() { return this.world.fields[this.me]; }

  // ---------------------------------------------------------------- the card's buttons
  runCell(c) {
    const v = this.view, h = this.hud;
    if (c.ops) return this.groupOrder({ ...c.order, ops: c.ops });
    if (c.op) {
      const op = c.op;
      return this.cmd(op).then((r) => {
        if (!r.ok || !this.active) return;
        if (op.type === 'choose' && r.tower) { const t = this.field.towers.find(x => x.id === r.tower); if (t) v.sel = { slot: this.me, o: t }; }
        if (op.type === 'extraChance' || op.type === 'extraCancel') h.ecMenu = null;
        if (op.type === 'swap') this.afterSwap();
        h.refresh(true);
      });
    }
    switch (c.local) {
      case 'place': return this.place(GEMTD_RANDOM_GEM_DEF);
      case 'swap': v.aim = { kind: 'swap' }; v.sel = null; h.hint(`${clickWord()} the first of your towers to swap.`); break;
      case 'swapCancel': { const f = this.field; if (f.swapFirst) this.cmd({ type: 'swap', tower: f.swapFirst.id }); v.aim = null; h.hint(''); break; }
      case 'teleport': {
        const t = v.sel && v.sel.o;
        if (!t) break;
        v.aim = { kind: 'teleport', tower: t }; v.placing = t.def; this.armed = null; this.canvas.classList.add('placing');
        h.hint(lastInput() === 'touch' ? 'Tap a spot of your field, then tap it again to move the slate there.' : 'Click a spot of your field to move the slate there.');
        this.hover();
        break;
      }
      case 'cancel': this.actions.cancel(); break;
      case 'ecKinds': h.ecMenu = 'kinds'; break;
      case 'ecSlates': h.ecMenu = 'slates'; break;
      case 'ecBack': h.ecMenu = null; break;
      case 'recipes': return this.recipes();
      case 'ecInfo': return this.recipes('extra');
    }
    h.refresh(true);
  }
  // after a Swap command: the first mark keeps the aim for the second pick, the second ends it
  afterSwap() {
    const v = this.view, f = this.field;
    if (f.swapFirst) { v.aim = { kind: 'swap' }; v.sel = null; this.hud.hint(`Now ${clickWord().toLowerCase()} the tower to swap it with.`); }
    else { v.aim = null; this.hud.hint(''); }
  }
  place(def) {
    const why = whyNotPlaceNow(this.world, this.me);
    if (why) return this.hud.error(why);
    this.view.placing = def; this.view.aim = null; this.view.sel = null; this.armed = null; this.canvas.classList.add('placing');
    this.hud.hint(lastInput() === 'touch' ? 'Tap a spot of your field, then tap it again to place a gem there.' : '');
    this.hover();
    this.hud.refresh(true);
  }
  build() {
    const h = this.view.hover, def = this.view.placing, aim = this.view.aim;
    if (!h || !def) return;
    if (h.slot !== this.me) return this.hud.error("Can't build there.");
    if (aim && aim.kind === 'teleport') {
      return this.cmd({ type: 'teleport', tower: aim.tower.id, c: h.c, r: h.r }).then((r) => {
        if (!this.active || !r.ok) return;
        this.actions.cancel();
        this.view.sel = { slot: this.me, o: aim.tower };
      });
    }
    this.send({ type: 'place', c: h.c, r: h.r }).then((r) => {
      if (!this.active) return;
      if (!r.ok) { this.hud.error(r.why); if (r.why === 'Not enough lumber.') this.actions.cancel(); return; }
      const p = this.world.players[this.me];
      if (p.lumber <= 0) this.actions.cancel();
      else if (!this.mouse && this.touch) { this.touch = null; this.armed = null; this.hover(); this.hud.hint(`Tap the next spot (${p.lumber} left).`); }
      this.hud.refresh(true);
    });
  }
  // what is under the pointer: the tile, and why the gem (or the teleported slate) could not go there
  hover() {
    const v = this.view, pt = this.mouse ? this.cam.toWorld(this.mouse.x, this.mouse.y) : this.touch;
    if (!pt || !this.session) { v.hover = null; v.hoverTower = null; this.hit = null; return; }
    const hit = this.renderer.pickAt(this.world, this.order, pt.X, pt.Y);
    this.hit = hit;
    v.hoverTower = hit && hit.tower ? hit.tower : null; v.hoverSlot = hit ? hit.towerSlot : null;
    if (!hit) { v.hover = null; return; }
    let why = null;
    if (v.placing) {
      const f = this.field;
      why = hit.slot !== this.me || hit.c < 0 ? "Can't build there."
        : v.aim && v.aim.kind === 'teleport' ? f.whyNotTeleport(v.aim.tower, hit.c, hit.r) : f.whyNotPlace(hit.c, hit.r);
    }
    v.hover = { slot: hit.slot, c: hit.c, r: hit.r, why };
  }
  // a click or a tap: the Swap's picks, else what is under the pointer is selected
  select() {
    const hit = this.hit, v = this.view;
    if (v.aim && v.aim.kind === 'swap') {
      if (hit && hit.tower && hit.towerSlot === this.me) { this.cmd({ type: 'swap', tower: hit.tower.id }).then((r) => { if (r.ok && this.active) this.afterSwap(); }); return; }
      this.actions.cancel(); this.hud.hint('');
    }
    v.sel = hit && hit.creep ? { slot: hit.creepSlot, o: hit.creep } : hit && hit.tower ? { slot: hit.towerSlot, o: hit.tower } : null;
    this.hud.ecMenu = null;
    this.hud.refresh(true);
  }
  back() {
    if (this.view.aim) { if (this.view.aim.kind === 'swap' && this.field.swapFirst) this.cmd({ type: 'swap', tower: this.field.swapFirst.id }); this.actions.cancel(); this.hud.hint(''); this.hud.refresh(true); return; }
    if (this.hud.ecMenu) { this.hud.ecMenu = null; this.hud.refresh(true); return; }
    super.back();
  }
  // the selection stays on the live tower (a choice, an upgrade or a Combine Special replaces it) or creep
  resolveSelection() {
    if (this.resolveGroup()) return;
    const s = this.view.sel;
    if (!s) return;
    const f = this.world.fields[s.slot];
    if (!f) { this.view.sel = null; return; }
    if (s.o.def.class) {
      const t = f.towers.includes(s.o) ? s.o : f.towers.find(t => t.id === s.o.id);
      if (t) s.o = t; else this.view.sel = null;
      return;
    }
    const c = f.creeps.includes(s.o) && !s.o.dead ? s.o : f.creeps.find(k => k.id === s.o.id && !k.dead);
    if (c) s.o = c; else this.view.sel = null;
  }
  // (called every frame with my field, before its events go to the effects) a tower replaced keeps the selection,
  // my field's own events go to the console
  lostTowers(f) {
    if (!f) return;
    const v = this.view;
    for (const e of f.events) {
      if (e.type === 'replace') v.sel = replaced(v.sel, e.old, e.tower);
      else if (e.type === 'swap' || e.type === 'swapCancelled') { if (v.aim && v.aim.kind === 'swap') { v.aim = null; this.hud.hint(''); } }
      this.hud.fieldEvent(e);
    }
  }
  frame(now, dt) {
    super.frame(now, dt);
    if (!this.active) return;
    const w = this.world, p = w.players[this.me];
    // a new build phase: the Miner's card comes back (as the map selects the Miner), unless the Mine's Extra Chance
    // targets are open (a target is picked in the build phase too)
    if (p && p.stage !== this.stage) {
      if (p.stage === 'build' && !this.view.placing && !this.hud.ecMenu) {
        if (this.view.sel && this.view.sel.slot === this.me && this.view.sel.o.def.class) this.view.sel = null;
        if (this.hud.tab !== 0) this.hud.setTab(0); else this.hud.refresh(true);
      }
      this.stage = p.stage;
    }
    // finished the last level while others play on: my result, as a loss shows it (super.frame)
    if (p && p.finished && !this.shownOut && w.phase !== 'over') {
      this.doneAt ??= now;
      if (now - this.doneAt > DONE_DELAY) { this.shownOut = true; this.endScreen(false); }
    }
  }

  // ---------------------------------------------------------------- the recipes and the end
  // The rules screen: the specials and their recipes, each special's upgrades with their costs, the slates (the base
  // ones and their combinations), the Slate FAQ and Extra Chance's bonus (the map's A02O and GMIB, in our words).
  // at: 'extra' opens it at Extra Chance.
  recipes(at = null) {
    const local = this.session.kind === 'local', was = this.session.paused;
    if (local) this.session.paused = true;
    this.inMenu = true;
    screen({
      title: 'Recipes', sub: 'Gem TD · the specials and the slates', wide: true,
      body: rulesHtml(),
      primary: { label: 'Back to the game', run: () => { this.inMenu = false; if (local) this.session.paused = was; hideScreen(); } },
    });
    const body = $('ov-body');
    if (body) {
      if (at) { const e = body.querySelector(`#rules-${at}`); if (e) e.scrollIntoView({ block: 'start' }); }
      const cue = body.querySelector('.scroll-cue');
      const seen = () => { if (cue) cue.classList.toggle('done', body.scrollTop + body.clientHeight >= body.scrollHeight - 4); };
      body.onscroll = seen; seen();
    }
  }
  // My result (final: every field is done, the final ranking), with the ranking as it stands.
  endScreen(final) {
    this.closeChat();
    this.inMenu = false;
    $('announce').classList.remove('show');
    const w = this.world, me = this.me, p = w.players[me], f = w.fields[me], online = !!this.online;
    const hostLive = online && this.online.isHost && !final;   // the host's browser runs the match: leaving ends it for all
    const rank = final && w.ranking ? w.ranking : w.rankingNow(), n = rank.length, mine = rank.find(r => r.slot === me);
    const place = mine ? mine.place : n;
    const title = final ? (p.finished ? 'Congratulations' : 'Final ranking') : p.finished ? `All ${R.finalLevel} levels` : 'You have lost';
    const sub = `${ordinal(place)} of ${n}${p.finished ? ' · finished' : p.lost ? ` · lost on level ${p.level}` : ''}`;
    // each row's ranking key, as the board shows it: a finisher's total time; else the level and its progress
    const board = new Map(w.board().map(b => [b.slot, b]));
    const res = (r) => {
      const q = w.players[r.slot], b = board.get(r.slot);
      if (q.finished) return `Finished · ${b && b.time !== null && b.time !== undefined ? boardTime(b.time) : clock(Math.max(0, q.finishedAt ?? 0))}`;
      const prog = b ? ` · ${boardPct(b.progress)}` : '';
      return q.lost ? `Lost on level ${r.level}${prog}` : q.left ? `Left on level ${r.level}${prog}` : `Level ${r.level}${prog}`;
    };
    const rows = rank.map((r) => {
      const q = w.players[r.slot];
      return `<div class="st-row${r.slot === me ? ' me' : ''}"><span class="st-place">${ordinal(r.place)}</span><i class="sw" style="background:${PLAYER_HEX[r.slot]}"></i>`
        + `<b style="color:${PLAYER_TEXT[r.slot]}">${esc(q.name)}</b><em>${r.slot === me ? 'you' : q.kind === 'bot' && !botNamed(q) ? esc(DIFF_NAME[q.difficulty] || '') : ''}</em><span>${res(r)}</span></div>`;
    }).join('');
    screen({
      title, sub, wide: true,
      body: `<div class="end-grid"><div class="ov-stats">
          <span>Place</span><b>${ordinal(place)} of ${n}</b>
          <span>Level</span><b>${Math.min(p.level, R.finalLevel)}</b>
          <span>Time</span><b>${clock(Math.max(0, (p.finishedAt ?? p.lostAt ?? w.playTime)))}</b>
          <span>Creeps killed</span><b>${f.stats.kills}</b>
          <span>Leaks</span><b>${f.stats.leaks}</b>
          <span>Gems placed</span><b>${f.stats.placed}</b>
          <span>Gem Quality</span><b>${qualityNumeral(p.quality)}</b>
          <span>Gold</span><b>${short(Math.floor(p.gold))}</b>
        </div><div class="standings">${rows}</div></div>
        ${hostLive ? `<p class="ov-note">Your browser runs this match: if you leave, it ends for everyone.</p>
        <div class="ov-actions"><button class="wc-btn small" id="ov-end">End the game</button></div>`
        : `<div class="ov-actions"><button class="wc-btn small" id="ov-watch" title="${final ? 'Look at the fields (F10 or Menu shows this again)' : 'Watch the others play on'}">${final ? 'Close' : 'Keep watching'}</button>${online ? '' : '<button class="wc-btn small" id="ov-menu">Menu</button>'}</div>`}`,
      // online there is no next game in this room: the menu (vs Players hosts another)
      primary: hostLive ? { label: 'Keep watching', run: () => { this.shownOutScreen = false; hideScreen(); } }
        : online ? { label: 'Back to menu', run: () => this.quit() } : { label: 'Play again', run: () => this.restart() },
    });
    this.shownOutScreen = !final;
    if ($('ov-watch')) $('ov-watch').onclick = () => { this.shownOutScreen = false; hideScreen(); };
    if ($('ov-menu')) $('ov-menu').onclick = () => this.quit();
    if ($('ov-end')) $('ov-end').onclick = (ev) => {
      const b = ev.currentTarget;
      if (b.classList.contains('armed')) return this.quit();
      b.classList.add('armed'); b.textContent = `${clickWord()} again to end the game`;
    };
  }
}

// ---------------------------------------------------------------------------------------------------- the rules screen
const nameOf = (id) => { const d = towerDef(id); return d ? d.name : id; };
// A special's (or a combination slate's) upgrades: [{ name, cost }] after it, from the data (upgradesTo, upgradeCost).
function chainOf(id) {
  const out = [];
  for (let d = towerDef(id), n = 0; d && d.upgradesTo && n < 8; n++) { d = towerDef(d.upgradesTo); if (d) out.push({ name: d.name, cost: d.upgradeCost }); }
  return out;
}
const chainHtml = (id) => {
  const c = chainOf(id);
  return c.length ? `<em>Upgrades: ${c.map(x => `${esc(x.name)} (${x.cost} gold)`).join(' → ')}</em>` : '';
};
function rulesHtml() {
  const C = R.choice, slates = C.keepSlate.slates, combos = C.keepSlateCombination.combinations;
  // the base slates by their Normal gem; each combination from its two base slates
  const base = Object.entries(slates).map(([gem, slate]) => ({ gem, slate }));
  const comboOf = new Map();
  for (const [gem, combo] of Object.entries(combos)) { const s = slates[gem]; if (!comboOf.has(combo)) comboOf.set(combo, []); comboOf.get(combo).push(s); }
  const recipeOf = (id) => { const r = [...COLLECT_RECIPE.values()].find(x => x.result === id); return r ? r.parts.map(nameOf) : null; };
  const baseRows = base.map(({ gem, slate }) => {
    const r = GEMTD_TOWERS[slate] && GEMTD_TOWERS[slate].recipe;
    const flawed = r ? `${nameOf(r.normal)} + one of ${r.flawed.map(nameOf).join(', ')}` : `${nameOf(gem)} + a Flawed gem`;
    return `<div class="rc"><b>${esc(nameOf(slate))}</b><span>${esc(flawed)}</span></div>`;
  }).join('');
  const comboRows = [...comboOf].map(([combo, parts]) => `<div class="rc"><b>${esc(nameOf(combo))}</b><span>${[...new Set(parts)].map(nameOf).map(esc).join(' + ')}</span>${chainHtml(combo)}</div>`).join('');
  return `<p class="setup-note">The round's first copy of each gem counts: when the round's gems hold every part of a recipe, each of them can become the special (<b>Combine Special</b>, the one-hit). Kept parts collected over rounds make it with <b>Combine Special</b> too; their kills add up.</p>
    <div class="recipes"><h3>Specials</h3>${RECIPES.map(r => `<div class="rc"><b>${esc(r.name)}</b><span>${r.parts.map(esc).join(' + ')}</span>${chainHtml(r.id)}</div>`).join('')}
      <h3 id="rules-slates">Slates</h3>${baseRows}
      <h3>Slate combinations</h3>${comboRows}</div>
    <div class="rules-faq">
      <p><b>Two kinds of slates.</b> A basic slate comes only as a one-hit: its recipe met by the ${R.gemsPerRound} gems of one build phase (<b>Keep Slate</b> on its Normal gem). A combination slate is made of two basic slates: collect its pieces over several rounds as for a special, or one-hit it when both basic slates come in one build phase (<b>Keep Slate Combination</b>).</p>
      <p><b>Teleport.</b> Creeps walk over slates. Each slate can teleport once, to almost any spot of your maze. A basic slate cannot sit on a like basic slate or on the combination it makes; a combination slate cannot sit on a like combination or on either basic slate of its recipe.</p>
      <p id="rules-extra"><b>Extra Chance.</b> From ${EXTRA_CHANCE_QUALITY}, the Mine sets a target for the next ${R.gemsPerRound} gems: a gem kind (every quality of it, up to its Perfect) for ${R.extraChance.cost.kind} gold, or a basic slate (the Normal and Flawed pieces of both basic slates of its combination) for ${R.extraChance.cost.slate} gold.</p>
      ${EXTRA_INFO.map(l => `<p>${esc(l)}</p>`).join('')}
    </div>
    <div class="scroll-cue">More below ▾</div>`;
}
