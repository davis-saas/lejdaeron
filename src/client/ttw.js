// The Tropical Tower Wars screen (docs/PLAN-maps.md, Phase 10): the map's own game (src/ttw/match.js TtwMatch) vs
// Computer, five computer players (src/ttw/bot.js) on the two fixed teams, alone in training (Practice), or online (vs
// Players, Phase 11: attach(session, { online }) from src/client/online.js, the host's match mirrored by src/net/ttw.js). It is the
// Line Tower Wars screen (src/client/ltw.js: the session, the camera, the mouse and touch input, the chat line, the
// menus) with the map's renderer (src/client/ttw_art.js), its console (src/client/ttw_hud.js) and its input:
//   - build: a Builder button (or its key), then a tile of a build area of your half (yours, or a teammate's opened
//     area); a finger taps the tile, then taps it again; Shift keeps building;
//   - a tower of yours: its upgrades, its building's researches, Sell (its timed sale; Cancel stops it);
//   - the race pick: the Builder tab's races, or the summoning shrines' screen with every race's story;
//   - the shrines' sends, the vault's spells, the mode line (Red, the first seconds);
//   - Home / F1 shows your area, F2 the enemy's half, the scoreboard's rows each player's area.
// The world the Line Tower Wars screen draws is a view of the match: src/client/ttw_view.js (its fog included).
import { createLocalSession } from '../session_local.js?v=699a447cb7ee';
import { TTW_MAP, TTW_RULES, TTW_START } from '../data/ttw.js?v=699a447cb7ee';
import { TTW_RACES, TTW_ABILITIES } from '../data/ttw_races.js?v=699a447cb7ee';
import { TTW_TOWER_DEFS, creepDef } from '../data/ttw_defs.js?v=699a447cb7ee';
import { halfGeometry } from '../ttw/field.js?v=699a447cb7ee';
import { VAULT } from '../ttw/vault.js?v=699a447cb7ee';
import { SLOTS } from '../ttw/match.js?v=699a447cb7ee';
import { LtwMode, TOUCH_GROUP, MOUSE_GROUP } from './ltw.js?v=699a447cb7ee';
import { membersOf, typeOf } from './group.js?v=699a447cb7ee';
import { TtwRenderer, renderOfWorld, artOf } from './ttw_art.js?v=699a447cb7ee';
import { TtwHud } from './ttw_hud.js?v=699a447cb7ee';
import { TtwView, defP } from './ttw_view.js?v=699a447cb7ee';
import { pickShrines, whyNotPick, titleLine, boardModel, count, commands, MOVE } from './ttw_card.js?v=699a447cb7ee';
import { MAP } from './maps.js?v=699a447cb7ee';
import { lastInput } from './touch.js?v=699a447cb7ee';
import { screen, hideScreen } from './screens.js?v=699a447cb7ee';
import { TTW_HEX as PLAYER_HEX, TTW_TEXT as PLAYER_TEXT, DIFF_NAME, esc, short } from './common.js?v=699a447cb7ee';
import { sx, sy } from '../render.js?v=699a447cb7ee';

const $ = (id) => document.getElementById(id);
// ---------------------------------------------------------------------------------------------------- help
const ttwKeys = (practice, online = false) => `<ul class="ov-keys">
  <li class="touch-keys">On a touch screen: tap a button or a unit. To build, tap a tile of your area, then tap it again. ${TOUCH_GROUP} Drag to move the view, pinch to zoom, hold a button or a unit for its details.</li>
  <li>From ${TTW_RULES.pick.from} s pick a race (${TTW_RULES.pick.gold} gold) on the <b>Builder</b> tab or the summoning shrines' screen; <b>-random</b> gives a free one until ${TTW_RULES.pick.random.until} s, <b>-repick</b> (${TTW_RULES.pick.repick.gold} gold) another once.</li>
  <li>Every round (${TTW_RULES.round.every} s) pays your income and refills your lumber, the round's send limit: each send costs its gold and lumber and adds its income. A creep that boards your team's ship costs a life; the team at 0 lives loses.</li>
  <li class="mouse-keys">The card's keys are the map's own (the grid keys <b>Q W E R</b> / <b>A S D F</b> / <b>Z X C V</b> where it gives none). <b>Shift</b> keeps building. <b>Tab</b> switches between Builder, Shrine, Boss Shrine and Vault. <b>Delete</b> sells the selected tower.</li>
  ${MOUSE_GROUP}
  <li class="mouse-keys">Pan with the arrow keys, the screen edges or a right or middle drag, zoom with the wheel. <b>Home</b> or <b>F1</b> shows your area, <b>F2</b> the enemy's half; the scoreboard's rows show each player's area.</li>
  <li class="touch-keys">The speech bubble at the top opens the chat line for the map's commands (<b>-random</b>, <b>-repick</b>, <b>-swap</b>, <b>-or</b>${practice ? ', <b>-gold</b>' : ''}).${practice ? '' : ' With a teammate\'s tower selected, <b>-gg N</b> gives them gold, <b>-gl N</b> lumber, and <b>-share</b> lets them command your towers.'} <b>-income</b>, <b>-value</b> and <b>-ct</b> list every player's income, value and average creep time.</li>
  <li class="mouse-keys"><b>Enter</b> opens the chat line for the map's commands (<b>-random</b>, <b>-repick</b>, <b>-swap</b>, <b>-or</b>${practice ? ', <b>-gold</b>' : ''}).${practice ? '' : ' With a teammate\'s tower selected, <b>-gg N</b> gives them gold, <b>-gl N</b> lumber, and <b>-share</b> lets them command your towers.'} <b>-income</b>, <b>-value</b> and <b>-ct</b> list every player's income, value and average creep time.</li>
  <li class="mouse-keys">${online ? '<b>F10</b> opens this menu. An online game has no pause.' : '<b>P</b> pauses, <b>1</b> <b>2</b> <b>3</b> set the speed, <b>F10</b> opens this menu.'}</li>
</ul>`;

// ---------------------------------------------------------------------------------------------------- the mode
export class TtwMode extends LtwMode {
  // setup: { seats: [difficulty | null for slots 2..6] } (vs Computer) or { practice: true } (training, alone)
  start(setup) {
    this.setup = setup;
    this.practice = !!setup.practice;
    const slots = [{ slot: 1, name: TTW_MAP.players[0].color, kind: 'human' }];
    if (!this.practice) (setup.seats || []).forEach((d, i) => { if (d) slots.push({ slot: i + 2, name: TTW_MAP.players[i + 1].color, kind: 'bot', difficulty: d }); });
    this.attach(createLocalSession({ slots, map: 'ttw', options: { rules: 'ttw' } }));
  }
  attach(session, opts) {
    if (opts && opts.online) this.practice = false;   // vs Players (online.js attaches its session directly)
    this.match = session.world; this.slot = session.me;
    this.tv = new TtwView(this.match, this.slot);
    const tv = this.tv, team = this.tv.team;
    // the screen reads the view: its "me" is my team, a tick also hands the halves over
    const wrapped = new Proxy(session, {
      get: (s, k) => (k === 'world' ? tv : k === 'me' ? team : k === 'tick' ? (dt) => { s.tick(dt); tv.sync(); } : typeof s[k] === 'function' ? s[k].bind(s) : s[k]),
      set: (s, k, v) => { s[k] = v; return true; },
    });
    document.body.classList.add('ttw');
    tv.sync();
    super.attach(wrapped, opts);
    this.view.player = this.slot;
    this.actions.sell = (t) => (!commands(this.match, this.slot, t) ? this.hud.error('That is not your tower.')
      : this.cmd({ type: 'sell', tower: t.id, ...(t.owner === this.slot ? {} : { as: t.owner }) }));
    this.sent = 0;
  }
  stop() {
    if (!this.active) return;
    super.stop();
    document.body.classList.remove('ttw');
    $('board').classList.remove('ttw');
    document.body.classList.remove('ttw-modes');
    const md = $('ttw-modes'); if (md) md.classList.remove('show');
  }
  mySlot() { return this.slot; }
  seatOf(slot) { return this.match.players[slot]; }
  leaveNote() { return 'If you leave, your towers become blocks and your team shares their gold; a team with nobody left loses.'; }
  mapIdOf() { return 'ttw'; }
  mapNameOf() { return MAP.ttw.name; }
  rendererFor() { return (this.ttwRenderer ||= new TtwRenderer(this.canvas, this.assets)); }
  makeHud() { return new TtwHud(this); }
  defP(def) { return defP(def); }
  towerDefOf(id) { return TTW_TOWER_DEFS[artOf(id)] || null; }
  creepName(id) { const d = creepDef(id); return d ? d.name : id; }
  spellName(spell) { const S = VAULT[spell], A = S && TTW_ABILITIES[S.ability]; return A ? A.name : spell; }
  intro() {
    const m = this.match, p = m.players[this.slot], T = m.teams[p.team], O = m.teams[3 - p.team];
    this.hud.announce(this.mapName, this.practice ? 'Training: your half alone, your sends come to you' : `${T.name} against ${O.name}`);
    this.hud.message(`Pick a race from ${TTW_RULES.pick.from} s (the <b>Builder</b> tab), build in your area, send creeps from your shrines. ${lastInput() === 'touch' ? 'The <b>Menu</b> button has the controls.' : 'Press <b>F10</b> for the menu and the keys.'}`, '#b9ad94');
  }
  targetTitle() { return "The enemy's half"; }
  keysHelp(online) { return ttwKeys(this.practice, online); }
  roles() { this.view.target = this.practice ? null : 3 - this.tv.team; this.view.feeder = null; }
  jumpTarget() { if (this.view.target) super.jumpTo(this.view.target); }
  // Home / F1: my own area
  jumpTo(slot, first = false) { if (slot === this.tv.team) return this.jumpArea(this.slot); return super.jumpTo(slot, first); }
  jumpArea(s) {
    const p = this.match.players[s], area = p ? p.area : s - 1, team = TTW_MAP.players[area].team, G = halfGeometry(team), box = G.areaBox[area];
    const a = this.renderer.areaOf(team);
    if (!box || !a) return;
    const [x0, y0] = renderOfWorld(team, box[0], box[3]), [x1, y1] = renderOfWorld(team, box[2], box[1]);
    this.cam.center(sx(a.ox + (x0 + x1) / 2), sy(a.oy + (y0 + y1) / 2));
    this.focus = team;
    this.hover();
  }
  track(e) { if (e.type === 'send' && e.slot === this.slot) this.sent += 1; }
  lostTowers() {}
  // The chat line's selected unit, as the map's -givegold, -givelumber and -share read it (src/ttw/trade.js): the slot
  // of a tower's owner, or for a creep a creep player of its sender's team (any of the three: the map answers the same).
  chatOp(text) {
    const op = { type: 'chat', text }, s = this.view.sel && this.view.sel.o;
    if (s) op.select = s.def.upgrades ? s.owner : this.match.players[s.sender] ? SLOTS + 1 + 3 * (this.match.players[s.sender].team - 1) : 0;
    return op;
  }

  // a box, a double click and Shift take my own towers, not my teammates'
  isMine(slot, o) { return super.isMine(slot, o) && o.owner === this.slot; }
  myTowers() { return super.myTowers().filter(t => t.owner === this.slot); }
  synced() { this.tv.sync(); }
  // A group's Cancel also stops what is still going out: the selected towers' orders to this type or up to it that have
  // not been sent, and the ones sent that do not show here yet are cancelled with the rest.
  groupOrder(o) {
    const s = this.view.sel;
    if (o.ops[0].type === 'cancel' && s) {
      const ids = new Set(o.ops.map(op => op.tower)), late = this.orders.recall(membersOf(s), typeOf(s.o)).filter(t => !ids.has(t.id));
      o = { ...o, ops: [...o.ops, ...late.map(t => ({ type: 'cancel', tower: t.id }))] };
    }
    return super.groupOrder(o);
  }

  // ---------------------------------------------------------------- the card's buttons
  runCell(c) {
    if (c.ops) { this.hud.confirm = null; return this.groupOrder({ ...c.order, ops: c.ops }); }
    if (c.op) {
      const op = c.op;
      return this.cmd(op).then((r) => {
        if (!r.ok || !this.active) return;
        if (op.type === 'pick' || op.type === 'swapPick') this.hud.refresh(true);
        if (op.type === 'chat' && op.text.startsWith('-') && this.hud.modePick) this.hud.modePick.clear();
      });
    }
    switch (c.local) {
      case 'place': if (c.def) this.place(c.def); break;
      case 'pickScreen': return this.pickScreen();
      case 'keep': this.actions.keep(); break;
      case 'move': this.place(MOVE); break;
      case 'cancel': this.actions.cancel(); break;
      case 'ask': this.hud.ask(this.view.sel, 'sell'); break;
      case 'keepAll': this.hud.confirm = null; break;
    }
    this.hud.refresh(true);
  }
  place(def) {
    const p = this.match.players[this.slot];
    if (!p.playing) return this.hud.error('You have left.');
    this.view.placing = def.move ? def : defP(def); this.view.sel = null; this.armed = null; this.canvas.classList.add('placing');
    if (lastInput() === 'touch') this.hud.hint(def.move ? 'Tap where the builder goes, then tap it again.' : 'Tap a tile of your area, then tap it again to build.');
    this.hover();
    this.hud.refresh(true);
  }
  // render tile (c, r) of my half to the island tile the match takes
  island(c, r) { const G = halfGeometry(this.tv.team); return [G.C0 + c, G.R0 + (G.rows - 1 - r)]; }
  hover() {
    const v = this.view, pt = this.mouse ? this.cam.toWorld(this.mouse.x, this.mouse.y) : this.touch;
    if (!pt || !this.session) { v.hover = null; v.hoverTower = null; this.hit = null; return; }
    const hit = this.renderer.pickAt(this.world, this.order, pt.X, pt.Y);
    this.hit = hit;
    v.hoverTower = hit && hit.tower ? hit.tower : null; v.hoverSlot = hit ? hit.towerSlot : null;
    if (!hit) { v.hover = null; return; }
    let why = null;
    if (v.placing) {
      if (hit.slot !== this.tv.team || hit.c < 0) why = "Can't build there.";
      else { const [c, r] = this.island(hit.c, hit.r); why = v.placing.move ? null : this.match.whyNotBuild(this.slot, v.placing.id, c, r); }
    }
    v.hover = { slot: hit.slot, c: hit.c, r: hit.r, why };
  }
  build(keep) {
    const h = this.view.hover, def = this.view.placing;
    if (!h || !def) return;
    if (h.slot !== this.tv.team || h.c < 0) return this.hud.error("Can't build there.");
    const [c, r] = this.island(h.c, h.r);
    if (def.move) { this.actions.cancel(); return this.cmd({ type: 'moveBuilder', c, r }); }
    this.send({ type: 'build', unit: def.id, c, r }).then((res) => {
      if (!this.active) return;
      if (!res.ok) { this.hud.error(res.why); if (res.why === 'Not enough gold.') this.actions.cancel(); return; }
      this.tv.sync();
      if (!(keep || this.view.shift || this.view.keep)) {
        this.actions.cancel();
        const t = this.tv.lanes[this.tv.team].towers.find(x => x.id === res.tower);
        if (t) this.view.sel = { slot: this.tv.team, o: t };
      } else if (!this.mouse && this.touch) { this.touch = null; this.armed = null; this.hover(); this.hud.hint('Tap the next tile.'); }
      this.hud.refresh(true);
    });
  }

  // ---------------------------------------------------------------- the race pick screen
  // The four summoning shrines with the races they sell (the adapted ones; the rest come with later batches).
  pickScreen() {
    const local = this.session.kind === 'local', was = this.session.paused;
    if (local) this.session.paused = true;
    const m = this.match, slot = this.slot;
    const body = pickShrines().map(S => `<div class="pk-shrine"><h3>${esc(S.name)}</h3>${S.races.length ? S.races.map(race => {
      const r = TTW_RACES[race], why = whyNotPick(m, slot, race);
      return `<button class="pk-race${why ? ' off' : ''}" data-race="${race}" title="${esc(why || 'Pick ' + r.name)}"><b>${esc(r.name)}</b><em>${esc(r.tagline || '')}</em>`
        + `<span>${count(r.towers.length, 'tower')} · ${count(r.buildings.length, 'building')} · ${count(r.researches.length, 'research')} · food ${r.foodCap}</span>${why ? `<i>${esc(why)}</i>` : ''}</button>`;
    }).join('') : '<p class="pk-none">Its races are not in the game yet.</p>'}</div>`).join('');
    const close = () => { if (local) this.session.paused = was; hideScreen(); this.hud.refresh(true); };
    screen({ title: 'The summoning shrines', sub: `A race costs ${TTW_RULES.pick.gold} gold · one per game`, wide: true, cls: 'pick-box',
      body: `<div class="pk-grid">${body}</div>`, primary: { label: 'Close', run: close } });
    for (const b of document.querySelectorAll('#ov-body .pk-race')) b.onclick = () => {
      this.session.command({ type: 'pick', race: b.dataset.race }).then((r) => {
        if (!r.ok) { this.hud.error(r.why); return; }
        close();
      });
    };
  }

  // ---------------------------------------------------------------- the end
  // The map's final board: "<winner> win! Score: <lives 1>-<lives 2> after <rounds> rounds.", each player's and
  // team's value, income, sends, kills, leaks and average creep time.
  endScreen() {
    this.closeChat();
    this.inMenu = false;
    const m = this.match, p = m.players[this.slot], won = m.winner === p.team, W = m.winner ? m.teams[m.winner] : null;
    const online = !!this.online;
    const line = W ? `${W.name} win! Score: ${m.teams[1].lives}-${m.teams[2].lives} after ${m.round} rounds.` : titleLine(m);
    const nums = (q) => `<span class="st-n"><i>${short(q.value)}</i><i>${short(q.income)}</i><i>${q.sends}</i><i>${q.kills}</i><i>${q.leaks}</i><i>${q.creepTime} s</i></span>`;
    const rows = '<div class="st-head"><span class="st-n"><i>Value</i><i>Income</i><i>Sent</i><i>Killed</i><i title="Creeps that walked out of the area alive">Leaked</i><i title="Average creep time: the last three creeps that left the area">Avg. time</i></span></div>'
      + boardModel(m, this.slot).teams.map(T => `<div class="st-row team${T.mine ? ' me' : ''}"><span class="st-place">${T.team === m.winner ? 'Won' : ''}</span><i></i><b>${esc(T.name)}</b><em>${T.lives} lives</em>${nums(T)}</div>`
        + T.players.map(q => `<div class="st-row${q.me ? ' me' : ''}"><span class="st-place"></span><i class="sw" style="background:${PLAYER_HEX[q.slot]}"></i>`
          + `<b style="color:${PLAYER_TEXT[q.slot]}">${esc(q.name)}</b><em>${[q.me ? 'you' : q.kind === 'bot' ? esc(DIFF_NAME[q.difficulty] || '') : '', q.race ? esc(q.raceName) : '', q.left ? 'left' : ''].filter(Boolean).join(' · ')}</em>${nums(q)}</div>`).join('')).join('');
    screen({
      title: won ? 'Victory' : 'Defeat', sub: line, wide: true,
      body: `<div class="ttw-end"><div class="ov-stats">
          <span>Rounds</span><b>${m.round}</b>
          <span>Your income</span><b>${short(p.income)}</b>
          <span>Your value</span><b>${short(p.value)}</b>
          <span>Creeps sent</span><b>${p.sends}</b>
          <span>Kills</span><b>${p.kills}</b>
        </div><div class="standings">${rows}</div></div>
        <div class="ov-actions"><button class="wc-btn small" id="ov-watch" title="Look at the final board (F10 or Menu shows this again)">Close</button>${online ? '' : '<button class="wc-btn small" id="ov-menu">Menu</button>'}</div>`,
      // online there is no next game in this room: the menu (vs Players hosts another)
      primary: online ? { label: 'Back to menu', run: () => this.quit() } : { label: 'Play again', run: () => this.restart() },
    });
    this.shownOutScreen = false;
    $('ov-watch').onclick = () => hideScreen();
    if ($('ov-menu')) $('ov-menu').onclick = () => this.quit();
  }
}

// ---------------------------------------------------------------------------------------------------- vs Computer setup
// The six seats on the map's two fixed teams: you are Red (team 1); each other seat a computer (easy to insane) or
// open. A team with nobody playing loses at once, so the other team needs a computer.
const TTW_DIFFS = ['easy', 'normal', 'hard', 'insane'];
const SETUP_KEY = 'wc.ttw.setup';
function loadSeats() {
  try { const s = JSON.parse(localStorage.getItem(SETUP_KEY) || 'null'); if (Array.isArray(s) && s.length === 5) return s.map(d => (d === null || TTW_DIFFS.includes(d) ? d : 'normal')); } catch { /* blocked */ }
  return ['normal', 'normal', 'normal', 'normal', 'normal'];
}
export function ttwSetupScreen({ start, back }) {
  const seats = loadSeats();
  const render = () => {
    const team = (t) => TTW_MAP.teams[t].players.map(a => {
      const slot = a + 1, d = slot === 1 ? 'you' : seats[slot - 2];
      return `<div class="seat" data-slot="${slot}"><i class="sw" style="background:${PLAYER_HEX[slot]}"></i><b style="color:${PLAYER_TEXT[slot]}">${esc(TTW_MAP.players[a].color)}</b>`
        + (slot === 1 ? '<span class="who">You</span>' : `<span class="diffs">${[...TTW_DIFFS, null].map(k => `<button data-d="${k ?? ''}" class="${k === d ? 'on' : ''}">${k ? DIFF_NAME[k] : 'Open'}</button>`).join('')}</span>`) + '</div>';
    }).join('');
    const ok = seats.slice(2).some(Boolean);
    screen({
      title: 'vs Computer', sub: MAP.ttw.name, wide: true,
      body: `<div class="setup ttw-setup"><h3>${esc(TTW_MAP.teams[1].name)}</h3>${team(1)}<h3>${esc(TTW_MAP.teams[2].name)}</h3>${team(2)}</div>
        <p class="setup-note">Two teams of three on fixed sides of the island, ${esc(TTW_MAP.teams[1].name)} in the north. Each team has ${TTW_START.lives} lives; a creep that boards a team's ship costs one. A short team gets the map's extra gold and food, and its sends more copies.${ok ? '' : ' <b>The other team needs a computer.</b>'}</p>
        <div class="ov-actions"><button class="wc-btn small" id="su-back">Back</button></div>`,
      primary: { label: 'Start', run: () => { if (!seats.slice(2).some(Boolean)) return; try { localStorage.setItem(SETUP_KEY, JSON.stringify(seats)); } catch { /* not kept */ } start({ map: 'ttw', seats: seats.slice() }); } },
      back,
    });
    $('ov-btn').disabled = !ok;
    for (const row of document.querySelectorAll('#ov-body .seat[data-slot]')) {
      const slot = +row.dataset.slot;
      for (const b of row.querySelectorAll('.diffs button')) b.onclick = () => { seats[slot - 2] = b.dataset.d || null; render(); };
    }
    $('su-back').onclick = back;
  };
  render();
}
