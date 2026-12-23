// Tropical Tower Wars' console (docs/PLAN-maps.md, Phase 10): the Line Tower Wars console (src/client/hud.js: the card,
// the messages, the tooltips) with the map's own parts, every one from src/client/ttw_card.js (DOM-free, checked by
// tools/ttw_test.mjs):
//   - the command card on the tabs Builder (the race pick, then the race's towers and buildings), Shrine and Boss Shrine
//     (the sends with their stock, the shrine's next level), Vault (the team spells with their cooldowns, the vault's
//     researches), and in training the training shrines; a tower of mine shows its upgrades, its building's
//     researches, Sell and the sale's progress, Cancel;
//   - the top bar: gold, lumber, income, my team's lives, and the map's scoreboard title "lives1/lives2 - Round NN -
//     [seconds to the next round]";
//   - the team scoreboard (each team's lives; each team's and player's income, value, sends and kills);
//   - the mode line for Red in the map's first seconds (owner decision 11: Red picks the codes; the line it sends is the
//     chat line the map parses);
//   - the race pick screen: the four summoning shrines and their races (src/client/ttw.js opens it);
//   - the info panel, the portrait, the minimap (towers in their owner's colour), the map's messages.
import { LtwHud } from './hud.js?v=699a447cb7ee';
import { ARMOR_NAME, placeTip, cardTipRect } from '../ui.js?v=699a447cb7ee';
import { TTW_RACES, TTW_RESEARCHES } from '../data/ttw_races.js?v=699a447cb7ee';
import { TTW_SHRINES, TTW_RULES } from '../data/ttw.js?v=699a447cb7ee';
import { ttwCard, ttwTabs, boardModel, titleLine, nextRoundIn, modeLine, modeText, unitLines, commands } from './ttw_card.js?v=699a447cb7ee';
import { TTW_HEX as PLAYER_HEX, TTW_TEXT as PLAYER_TEXT, DIFF_NAME, esc, clock, short } from './common.js?v=699a447cb7ee';
import { lastInput, phone } from './touch.js?v=699a447cb7ee';
import { activeOf } from './group.js?v=699a447cb7ee';
import { pixelRatio } from '../device.js?v=699a447cb7ee';
import { TPS } from '../match_base.js?v=699a447cb7ee';

const $ = (id) => document.getElementById(id);
function setText(e, v) { if (!e) return; const s = String(v); if (e.textContent !== s) e.textContent = s; }
function setHtml(e, html) { if (e && e.dataset.v !== html) { e.dataset.v = html; e.innerHTML = html; } }
const GLYPH = { research: ['#2c4a6a', '✦'], shrine: ['#4a3a6a', '⇧'], bossShrine: ['#6a2a1a', '⇧'], random: ['#4a4a24', '?'], builder: ['#2c5a1e', '⚑'],
  'vault:reveal': ['#2a4a6a', '◉'], 'vault:rain': ['#2c5a1e', '☂'], 'vault:torrent': ['#24486a', '≈'], 'vault:serenity': ['#3a2a6a', '☾'], 'vault:sweep': ['#1e4a5a', '∿'] };

export class TtwHud extends LtwHud {
  get m() { return this.mode.match; }
  get slot() { return this.mode.slot; }
  get tabId() { return this.tabs[this.tab] ? this.tabs[this.tab].id : 'builder'; }
  prepTimer() { super.prepTimer('<b>Round 1</b><span>The first round starts in <em></em></span>'); }
  // the window before round 1 (the first income and lumber, so the first sends)
  renderPrep() {
    const m = this.m, pre = m.round === 0 && m.phase !== 'over', n = pre ? nextRoundIn(m) : 0, key = pre ? String(n) : '';
    if (key === this.prepKey) return;
    this.prepKey = key;
    const el = this.prepEl;
    el.classList.toggle('show', pre);
    document.body.classList.toggle('prep', pre);   // (an announcement goes under it)
    el.classList.toggle('soon', pre && n <= 5);
    if (pre) { setText(el.querySelector('em'), clock(n)); el.setAttribute('aria-label', `The first round starts in ${n} seconds.`); }
  }

  // ---------------------------------------------------------------- command card
  buildTabs() {
    this.tabs = ttwTabs(this.m);
    const root = $('cmd-tabs');
    root.innerHTML = '';
    this.tabs.forEach((t, i) => {
      const b = document.createElement('button');
      b.className = 'cmd-tab' + (i === this.tab ? ' on' : '');
      b.dataset.tab = t.id;
      b.innerHTML = `${esc(t.name)}<span class="tab-n"></span>`; b.title = `${t.tip} (Tab cycles)`;
      b.onclick = () => this.setTab(i);
      root.appendChild(b);
    });
  }
  setTab(i) {
    const v = this.act.view();
    if (v.sel && v.sel.o.def.upgrades && commands(this.m, this.slot, v.sel.o)) v.sel = null;   // my tower's card would hide the tab
    this.tab = (i + this.tabs.length) % this.tabs.length;
    [...$('cmd-tabs').children].forEach((b, k) => b.classList.toggle('on', k === this.tab));
    this.hideTip();
    this.refresh(true);
  }
  cardView(view) { return { group: view.sel && view.sel.group ? activeOf(view.sel).map(t => t._o || t) : null, asked: this.asked(view.sel), tab: this.tabId, sel: view.sel && view.sel.o && view.sel.o.def.upgrades ? { o: view.sel.o._o || view.sel.o } : null, placing: view.placing, keep: view.keep }; }
  commandsFor(view) {
    const cells = ttwCard(this.m, this.slot, this.cardView(view));
    this.cells = cells;
    return cells.map((c) => c && { ...c, def: c.def || (c.race ? this.mode.towerDefOf(TTW_RACES[c.race].towers[0]) : undefined),
      sig: `${c.id}|${c.title}|${c.def ? c.def.id : ''}|${c.cost}|${c.lumber || 0}|${c.count !== undefined}`, run: () => this.mode.runCell(c) });
  }
  renderCommands(view) {
    super.renderCommands(view);
    const buttons = $('ltw-commands').children, p = this.m.players[this.slot];
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i], c = this.cmds[i];
      if (!c) continue;
      if (b.dataset.ttw !== b.dataset.sig) {
        b.dataset.ttw = b.dataset.sig;
        if (c.lumber) b.insertAdjacentHTML('beforeend', `<span class="lum"><i class="ico ico-lumber"></i>${c.lumber}</span>`);
        b.insertAdjacentHTML('beforeend', '<span class="badge"></span>');
      }
      setText(b.querySelector('.badge'), c.badge || '');
      if (c.lumber) b.classList.toggle('poor-lumber', p.lumber < c.lumber);
    }
  }
  // a creep's icon: its silhouette on a plate; a tower's: the shared tower icon of its TTW sprite; a race: its first tower
  icon(def) {
    if (!def) return this.glyph('none');
    if (!def.upgrades && def.speed !== undefined) {
      const key = 'ttwc:' + def.id;
      if (this.icons.has(key)) return this.icons.get(key);
      const c = document.createElement('canvas'); c.width = c.height = 108;
      const x = c.getContext('2d'), g = x.createRadialGradient(54, 40, 4, 54, 54, 80);
      g.addColorStop(0, def.boss ? '#6a2a1a' : '#4a3a24'); g.addColorStop(1, '#050403');
      x.fillStyle = g; x.fillRect(0, 0, 108, 108);
      const b = this.r.lookBox(def), s = Math.min(92 / b.fw, 92 / b.fh) * 1.2;
      this.r.drawStill(x, def, 0, 54, 100, s);
      x.strokeStyle = 'rgba(0,0,0,0.8)'; x.lineWidth = 4; x.strokeRect(0, 0, 108, 108);
      this.icons.set(key, c);
      return c;
    }
    // a tower: its TTW sprite (ttw_art.js) on a plate, drawn through the art store (a standing unit's frame is on a page)
    const P = this.mode.defP(def), key = 'ttwt:' + P.art;
    if (this.icons.has(key)) return this.icons.get(key);
    const m = this.man.towers[P.art], c = document.createElement('canvas'); c.width = c.height = 108;
    const x = c.getContext('2d'), g = x.createRadialGradient(54, 44, 4, 54, 54, 76);
    g.addColorStop(0, m && m.building ? '#3a3a3a' : '#3a4a2a'); g.addColorStop(1, '#050403');
    x.fillStyle = g; x.fillRect(0, 0, 108, 108);
    if (m) { const k = Math.min(100 / m.w, 102 / m.h); this.r.sprite(x, m, 54 - (m.w / 2 - m.ax) * k, 106 - (m.h - m.ay) * k, false, null, k); }
    x.strokeStyle = 'rgba(0,0,0,0.8)'; x.lineWidth = 4; x.strokeRect(0, 0, 108, 108);
    this.icons.set(key, c);
    return c;
  }
  glyph(kind) {
    if (!GLYPH[kind]) return super.glyph(kind);
    const key = 'tg:' + kind;
    if (this.icons.has(key)) return this.icons.get(key);
    const c = document.createElement('canvas'); c.width = c.height = 108;
    const x = c.getContext('2d'), [col, ch] = GLYPH[kind], g = x.createRadialGradient(54, 46, 4, 54, 54, 78);
    g.addColorStop(0, col); g.addColorStop(1, '#050403');
    x.fillStyle = g; x.fillRect(0, 0, 108, 108);
    x.font = "900 58px 'Cinzel', serif"; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 5; x.strokeStyle = 'rgba(0,0,0,0.7)'; x.strokeText(ch, 54, 58); x.fillStyle = '#f0c860'; x.fillText(ch, 54, 58);
    x.strokeStyle = 'rgba(0,0,0,0.8)'; x.lineWidth = 4; x.strokeRect(0, 0, 108, 108);
    this.icons.set(key, c);
    return c;
  }
  raceIcon(race) {
    const r = TTW_RACES[race], d = this.mode.towerDefOf(r.towers[0]);
    return d ? this.icon(d) : this.glyph('random');
  }
  showTip(i, el) {
    const c = this.cmds[i]; if (!c) return;
    this.tip = i; this.tipEl = el;
    const t = $('tooltip'), p = this.m.players[this.slot];
    const k = c.id === 'cancel' ? 'Esc' : c.key;
    let html = `<div class="t-title">${esc(c.title)}${k && lastInput() !== 'touch' ? ` (<u>${k}</u>)` : ''}</div>`;
    const cost = [];
    if (c.cost !== undefined) cost.push(`<i class="ico ico-gold"></i><span class="${p.gold < c.cost ? 'poor' : ''}">${c.cost === 0 ? 'Free' : c.cost}</span>`);
    if (c.lumber) cost.push(`<i class="ico ico-lumber"></i><span class="${p.lumber < c.lumber ? 'poor' : ''}">${c.lumber}</span>`);
    if (cost.length) html += `<div class="t-cost">${cost.join(' ')}</div>`;
    html += (c.lines || []).map(l => `<div class="t-line">${esc(l)}</div>`).join('');
    if (c.why) html += `<div class="t-why">${esc(c.why)}</div>`;
    t.innerHTML = html;
    t.classList.add('show');
    placeTip(t, cardTipRect(el));
  }
  objectTipHtml(o) {
    const d = o.def, owner = this.m.players[o.owner];
    const by = owner ? `<div class="t-line"><span>Owner</span> <b style="color:${PLAYER_TEXT[o.owner]}">${esc(owner.name)}</b></div>` : '';
    if (d.upgrades) return `<div class="t-title">${esc(d.name)}</div>${by}` + unitLines(d).map(l => `<div class="t-line">${esc(l)}</div>`).join('');
    const from = this.m.players[o.sender];
    return `<div class="t-title">${esc(d.name)}</div>${from ? `<div class="t-line"><span>Sent by</span> <b style="color:${PLAYER_TEXT[o.sender]}">${esc(from.name)}</b></div>` : ''}`
      + `<div class="t-line"><span>Hit points</span> ${Math.ceil(Math.max(0, o.hp))} / ${o.maxHp}</div>`
      + `<div class="t-line"><span>Armor</span> ${d.armor} ${ARMOR_NAME[d.armorType] || d.armorType} &nbsp; <span>Speed</span> ${d.speed}</div>`;
  }

  // ---------------------------------------------------------------- the team scoreboard
  buildBoard() {
    const root = $('board'), b = boardModel(this.m, this.slot);
    let html = '<div class="bd-title" title="Fold or unfold the scoreboard"><b class="bd-ttl"></b><i class="bd-fold"></i></div>'
      + '<div class="bd-head"><span>Player</span><span title="Income each round">Inc</span><span title="Gold put into the half">Value</span><span title="Creeps sent">Sent</span><span title="Kills">Kills</span></div>';
    for (const T of b.teams) {
      html += `<div class="bd-team" data-team="${T.team}"><b>${esc(T.name)}<em class="tl" title="Lives"></em></b><span class="in"></span><span class="vl"></span><span class="sn"></span><span class="kl"></span></div>`;
      for (const q of T.players) {
        html += `<div class="bd-row" data-slot="${q.slot}" title="Show ${esc(q.name)}'s area"><span class="nm"><i style="background:${PLAYER_HEX[q.slot]}"></i>`
          + `<b style="color:${PLAYER_TEXT[q.slot]}">${esc(q.name)}</b><em></em></span><span class="in"></span><span class="vl"></span><span class="sn"></span><span class="kl"></span></div>`;
      }
    }
    root.innerHTML = html;
    root.classList.add('ttw');
    for (const row of root.querySelectorAll('.bd-row')) row.onclick = () => this.mode.jumpArea(+row.dataset.slot);
    root.classList.toggle('folded', phone());
    root.querySelector('.bd-title').onclick = () => { root.classList.toggle('folded'); this.mode.padForBoard(); };
    this.boardRows = [...root.querySelectorAll('.bd-row')].map(row => ({ row, slot: +row.dataset.slot, em: row.querySelector('em'),
      in: row.querySelector('.in'), vl: row.querySelector('.vl'), sn: row.querySelector('.sn'), kl: row.querySelector('.kl') }));
    this.teamRows = [...root.querySelectorAll('.bd-team')].map(el => ({ el, team: +el.dataset.team, tl: el.querySelector('.tl'),
      in: el.querySelector('.in'), vl: el.querySelector('.vl'), sn: el.querySelector('.sn'), kl: el.querySelector('.kl') }));
  }
  renderBoard() {
    const b = boardModel(this.m, this.slot), by = new Map(b.teams.flatMap(T => T.players).map(q => [q.slot, q]));
    setText(document.querySelector('#board .bd-ttl'), b.title);
    for (const r of this.teamRows) {
      const T = b.teams.find(x => x.team === r.team);
      setText(r.tl, `[${T.lives}]`);
      setText(r.in, short(T.income)); setText(r.vl, short(T.value)); setText(r.sn, T.sends); setText(r.kl, T.kills);
      r.el.classList.toggle('mine', T.mine); r.el.classList.toggle('dead', T.lost);
    }
    for (const r of this.boardRows) {
      const q = by.get(r.slot);
      setText(r.em, q.me ? 'you' : q.left ? 'left' : q.raceName !== '–' ? q.raceName : q.kind === 'bot' ? (DIFF_NAME[q.difficulty] || '').toLowerCase() : '');
      setText(r.in, short(q.income)); setText(r.vl, short(q.value)); setText(r.sn, q.sends); setText(r.kl, q.kills);
      r.row.classList.toggle('me', q.me); r.row.classList.toggle('dead', !q.playing);
      r.row.title = `${q.name}${q.raceName !== '–' ? ', ' + q.raceName : ''}${q.gold !== undefined ? `: ${q.food}/${q.foodCap} food, ${Math.floor(q.gold)} gold` : ''}. Show this area.`;
    }
  }

  // ---------------------------------------------------------------- info panel and portrait
  renderInfo(view) {
    const m = this.m, sel = view.sel && view.sel.o, p = m.players[this.slot];
    if (view.sel && view.sel.group) {
      const all = activeOf(view.sel).map(t => t._o || t), sum = (f) => all.reduce((n, t) => n + f(t), 0);
      return this.renderGroup(view.sel, [['Kills', sum(t => t.kills ?? 0)], ['Sell for', sum(t => (t.def.sellable ? Math.floor(t.sellValue) : 0))], ['Food', sum(t => t.def.food || 0)],
        ['Being built', sum(t => (t.building > 0 ? 1 : 0)) || '–']]);
    }
    let html, key;
    if (sel && sel.def.upgrades) {
      const t = sel._o || sel, d = t.def, owner = m.players[t.owner], sale = owner && owner.sales.find(s => s.tower === t);
      const state = t.building > 0 ? (t.fromId ? 'upgrading' : 'being built') + ` (${Math.ceil(t.building)} s)` : sale ? `being sold (${Math.max(0, Math.ceil((sale.doneAt - m.ticks) / TPS))} s)` : '';
      key = `t${t.id}:${d.id}:${t.kills}:${state}:${Math.floor(t.sellValue)}`;
      html = `<h2>${esc(d.name)}</h2><div class="tier">${owner ? `<span style="color:${PLAYER_TEXT[t.owner]}">${esc(owner.name)}</span>` : ''}${state ? ' · ' + esc(state) : ''}</div>`
        + `<div class="stats wide">${unitLines(d).map(l => `<div><b>${esc(l)}</b></div>`).join('')}</div>`
        + `<div class="tags"><span class="tag">Kills ${t.kills ?? 0}</span>${d.sellable ? `<span class="tag">Sells for ${Math.floor(t.sellValue)}</span>` : ''}</div>`;
    } else if (sel) {
      const d = sel.def, from = m.players[sel.sender];
      key = `c${sel.id}:${Math.ceil(sel.hp)}`;
      html = `<h2>${esc(d.name)}</h2><div class="tier">${d.boss ? 'Boss' : 'Creep'}${from ? ` · sent by <span style="color:${PLAYER_TEXT[sel.sender]}">${esc(from.name)}</span>` : ''}</div>`
        + hpBar(Math.ceil(Math.max(0, sel.hp)), sel.maxHp)
        + `<div class="stats"><div><span>Armor</span><b>${d.armor} ${ARMOR_NAME[d.armorType] || d.armorType}</b></div><div><span>Speed</span><b>${d.speed}</b></div>`
        + `<div><span>Bounty</span><b>${d.bounty}</b></div><div><span>Income</span><b>+${d.income}</b></div></div>`;
    } else {
      const r = p.race ? TTW_RACES[p.race] : null, food = m.foodUsed(this.slot), cap = m.foodCap(this.slot), rs = p.research;
      const builds = r ? m.towersOf(this.slot).filter(t => r.buildings.includes(t.def.id)) : [];
      key = `me:${p.race}:${food}/${cap}:${p.shrine.creep}${p.shrine.boss}:${rs ? rs.id + rs.level : ''}:${builds.length}:${m.round}:${Math.floor(p.gold)}:${p.lumber}:${p.income}:${m.time < TTW_RULES.pick.from}`;
      html = `<h2>${r ? esc(r.name) : 'No race yet'}</h2><div class="tier"><i class="swatch" style="background:${PLAYER_HEX[this.slot]}"></i>${esc(p.name)} · ${esc(m.teams[p.team].name)}</div>
        <div class="stats">
          <div><span>Food</span><b>${food} / ${cap}</b></div>
          <div><span>Income</span><b>${p.income}</b></div>
          <div><span>Shrine</span><b>${p.shrine.creep} / ${TTW_SHRINES.creep.levels.length}</b></div>
          <div><span>Boss Shrine</span><b>${p.shrine.boss} / ${TTW_SHRINES.boss.levels.length}</b></div>
          <div><span>Researching</span><b>${rs ? esc(TTW_RESEARCHES[rs.id].name) : '–'}</b></div>
          <div><span>Buildings</span><b>${builds.length ? builds.map(t => esc(t.def.name)).join(', ') : '–'}</b></div>
        </div>${r ? '' : `<div class="tags"><span class="tag good">${m.time < TTW_RULES.pick.from && !m.training ? `Races from ${TTW_RULES.pick.from} s` : 'Pick a race: Builder tab'}</span></div>`}`;
    }
    if (key !== this.lastInfo) { $('info').innerHTML = html; this.lastInfo = key; this.fitInfo(); }
  }
  drawPortrait(view) {
    const sel = view.sel && view.sel.o, x = this.portrait, S = x.canvas.width;
    x.clearRect(0, 0, S, S);
    if (sel && sel.def.upgrades) { x.drawImage(this.icon(sel.def), 0, 0, S, S); return; }
    if (sel) {
      const b = this.r.lookBox(sel.def), s = Math.min((S - 16) / b.fw, (S - 16) / b.fh) * 1.1;
      this.r.drawStill(x, sel.def, Math.floor(performance.now() / 110), S / 2, S - (b.fh - b.ay) * s, s);
      return;
    }
    const p = this.m.players[this.slot];
    x.drawImage(p.race ? this.raceIcon(p.race) : this.glyph('random'), 0, 0, S, S);
  }

  // ---------------------------------------------------------------- minimap: towers in their owner's colour
  drawMinimap() {
    const c = this.mm, rect = c.getBoundingClientRect(), dpr = pixelRatio();
    if (c.width !== Math.round(rect.width * dpr) || c.height !== Math.round(rect.height * dpr)) { c.width = Math.round(rect.width * dpr); c.height = Math.round(rect.height * dpr); }
    if (!c.width || !c.height) return;
    const w = this.mode.world, x = c.getContext('2d');
    const key = `${c.width}x${c.height}:${w.fog}:${this.r.version || 0}`;
    if (key !== this.mmKey) { this.mmBase = this.r.miniBase(w, this.mode.order, c.width, c.height); this.mmKey = key; }
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.drawImage(this.mmBase, 0, 0);
    const mm = this.r.miniMap(c.width, c.height), { X0, Y0, kx, ky, ox, oy } = mm, d = 2.5 * dpr;
    for (const team of [1, 2]) {
      const lane = w.lanes[team];
      for (const t of lane.towers) { const [X, Y] = this.r.areaXY(team, t.x, t.y); x.fillStyle = PLAYER_HEX[t.owner] || '#fff'; x.fillRect(ox + (X - X0) * kx - d / 2, oy + (Y - Y0) * ky - d / 2, d, d); }
      x.fillStyle = '#ff5040';
      for (const k of lane.creeps) { const [X, Y] = this.r.areaXY(team, k.x, k.y); x.fillRect(ox + (X - X0) * kx - d / 3, oy + (Y - Y0) * ky - d / 3, d / 1.5, d / 1.5); }
    }
    const [vx0, vy0, vx1, vy1] = this.mode.cam.rect();
    x.strokeStyle = 'rgba(255,255,255,0.9)'; x.lineWidth = dpr;
    x.strokeRect(Math.round(ox + (vx0 - X0) * kx) + 0.5, Math.round(oy + (vy0 - Y0) * ky) + 0.5, Math.round((vx1 - vx0) * kx) - 1, Math.round((vy1 - vy0) * ky) - 1);
  }

  // ---------------------------------------------------------------- the mode line (Red, the first seconds)
  modePanel() {
    let el = $('ttw-modes');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ttw-modes'; el.className = 'ltw-only';
      $('view-wrap').appendChild(el);
    }
    return el;
  }
  renderModes() {
    const L = modeLine(this.m, this.slot), el = this.modePanel();
    el.classList.toggle('show', L.open);
    document.body.classList.toggle('ttw-modes', L.open);   // (the timer and the announcements make room)
    if (!L.open) { this.modeKey = ''; return; }
    this.modePick ||= new Set();
    // the buttons are rebuilt only when the picks change (a rebuild under a press would swallow the click); the seconds alone tick
    const key = 'open:' + [...this.modePick].join('');
    if (key === this.modeKey) { setText(el.querySelector('.md-left'), `${L.left} s`); return; }
    this.modeKey = key;
    el.innerHTML = `<div class="md-title"><b>Game modes</b><span class="md-left">${L.left} s</span></div><div class="md-codes">${L.codes.map(c =>
      `<button data-code="${c.code}" class="${this.modePick.has(c.code) ? 'on' : ''}" title="${esc(c.name)}">-${c.code}<small>${esc(c.name)}</small></button>`).join('')}</div>
      <div class="md-go"><button class="wc-btn small" id="md-set" ${this.modePick.size ? '' : 'disabled'}>${this.modePick.size ? 'Set ' + esc(modeText([...this.modePick])) : 'Pick modes'}</button></div>`;
    for (const b of el.querySelectorAll('[data-code]')) b.onclick = () => {
      const k = b.dataset.code;
      if (this.modePick.has(k)) this.modePick.delete(k);
      else { if (k === 'ar') this.modePick.delete('rm'); if (k === 'rm') this.modePick.delete('ar'); this.modePick.add(k); }
      this.modeKey = ''; this.renderModes();
    };
    $('md-set').onclick = () => { const codes = [...this.modePick]; if (codes.length) this.mode.cmd({ type: 'chat', text: modeText(codes) }); };
  }

  // ---------------------------------------------------------------- messages
  colorOf(slot) { return PLAYER_TEXT[slot]; }
  handle(e) {
    const m = this.m, me = this.slot, name = (s) => (m.players[s] ? m.players[s].name : '?');
    const who = (s) => `<b style="color:${PLAYER_TEXT[s] || '#fff'}">${esc(name(s))}</b>`;
    const myTeam = m.players[me].team;
    switch (e.type) {
      case 'message': {
        if (e.to !== null && e.to !== undefined && e.to !== me) break;
        if (e.rows) {   // a list (-income, -value, -ct), one message: "<name in its colour>: <figure>" a line
          this.message(String(e.text).split('\n').map((l, i) => (e.rows[i] ? who(e.rows[i]) + esc(l.slice(name(e.rows[i]).length)) : esc(l))).join('<br>'), '#ffd84a', '', e.duration);
          break;
        }
        for (const line of String(e.text).split('\n')) this.message(line.trim() ? esc(line) : '&nbsp;', e.to === me ? '#ffd84a' : '#e6dcc6', '', e.duration);
        break;
      }
      case 'round': if (e.round === 1) this.announce('Round 1', 'Income and lumber: the shrines sell'); break;
      case 'board': if (e.team !== undefined && e.team === myTeam) this.repeat(`<b>${esc(this.mode.creepName(e.unit))}</b> has boarded the ship! ${e.lives} chances left`, '#ff7a6a'); break;
      case 'explode': if (e.team === myTeam) this.repeat(`A blocked <b>${esc(this.mode.creepName(e.unit))}</b> exploded${e.towers ? ` and took ${e.towers} tower${e.towers === 1 ? '' : 's'}` : ''}${m.training ? '' : ': a life lost'}.`, '#ff9a6a'); break;
      case 'research': if (e.slot === me) this.message(`<b>${esc(TTW_RESEARCHES[e.id].name)}</b> researched.`, '#9dff7a'); break;
      case 'shrine': if (e.slot === me) this.message(`Your ${e.kind === 'boss' ? 'Boss Shrine' : 'Shrine'} is at level ${e.level}.`, '#9dff7a'); break;
      case 'built': if (e.slot === me) this.repeat(`<b>${esc(e.tower.def.name)}</b> is ready.`, '#a6d6ff', 'quiet'); break;
      case 'catchUp': if (e.slot === me) this.message(`Catch-up gold: <b>+${e.gold}</b>.`, '#d9c48c'); break;
      case 'generator': if (e.slot === me) this.message(`Money Generator level ${e.level}.`, '#d9c48c'); break;
      case 'vault': if (m.players[e.slot] && m.players[e.slot].team === myTeam) this.message(`${who(e.slot)} cast <b>${esc(this.mode.spellName(e.spell))}</b>.`, '#a6d6ff'); break;
      case 'won': this.announce(`${m.teams[e.team].name} won!`, `Score ${e.score[0]}-${e.score[1]} after ${e.round} rounds`); break;
      case 'left': this.message(`${who(e.slot)} has left the game.`, '#e6dcc6'); break;
      case 'rejoined': this.message(`${who(e.slot)} is back in the game.`, '#e6dcc6'); break;
    }
  }

  // ---------------------------------------------------------------- per frame
  refresh(force = false) {
    const m = this.m, view = this.act.view(), p = m.players[this.slot], s = this.mode.session;
    this.renderPrep();
    this.renderModes();
    setText($('r-gold'), this.barGold(Math.floor(p.gold)));
    setText($('r-lumber'), p.lumber);
    setText($('r-income'), short(p.income));
    setText($('r-income-t'), m.phase === 'over' ? '' : nextRoundIn(m) + 's');
    setText($('r-lives'), m.teams[p.team].lives);
    setHtml($('tb-title'), `<b class="gold-text">${this.mode.online ? 'vs Players' : this.mode.practice ? 'Practice' : 'vs Computer'}</b><small>${esc(titleLine(m))}${s.paused ? ' · paused' : ''}</small>`);
    this.cmdT -= 1;
    if (force || this.cmdT <= 0) {
      this.renderCommands(view);
      this.renderInfo(view);
      this.renderBoard();
      const tabs = $('cmd-tabs').children;
      for (let i = 0; i < tabs.length; i++) {
        const id = this.tabs[i].id, n = id === 'builder' ? (!p.race && m.time >= TTW_RULES.pick.from ? '!' : '')
          : id === 'creep' || id === 'boss' ? (p.upgrading[id] ? '…' : '') : '';
        setText(tabs[i].querySelector('.tab-n'), n);
      }
      if (this.tip >= 0 && this.cmds[this.tip] && this.tipEl) this.showTip(this.tip, this.tipEl);
      else if (this.tip >= 0) this.hideTip();
      this.cmdT = 6;
    }
    this.drawPortrait(view);
    this.mmT -= 1;
    if (this.mmT <= 0 || force || this.mode.cam.moved) { this.drawMinimap(); this.mmT = 6; this.mode.cam.moved = false; }
  }
}
function hpBar(hp, max) {
  const k = max > 0 ? Math.max(0, Math.min(1, hp / max)) : 0;
  return `<div class="hp ${k > 0.6 ? '' : k > 0.3 ? 'mid' : 'low'}"><i style="width:${(k * 100).toFixed(1)}%"></i><em>${hp} / ${max}</em></div>`;
}
