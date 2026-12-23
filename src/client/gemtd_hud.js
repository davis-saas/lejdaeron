// Gem TD's console (docs/PLAN-maps.md, Phase 5): the Line Tower Wars console (src/client/hud.js: the card, the
// messages, the minimap, the tooltips) with Gem TD's own parts:
//   - the command card from src/client/gemtd_card.js, on two tabs: the Miner (Place Random Gem with the lumber left of
//     the round's 5, Swap, -maze / -extra before the first gem, -air, the recipes) and the Mine (Gem Quality research
//     and its next cost, Extra Chance and its targets); a tower of mine shows its own buttons (the choice on a placed
//     gem, Remove on a rock, a special's upgrade, Combine Special, a slate's Teleport, Swap);
//   - the rank board as the map's (j 10290-10489): its title (my rank, level and Extra Chance target, or my time or
//     damage once I am done), every player's level, gold, damage per second (grey when it is the last level's) and
//     progress on the level (one decimal; a finisher's total time; a loser's frozen progress with ':-('), in ranking order;
//   - the info panel: the selected tower or creep, the Mine's research level and odds, else the field in view;
//   - the map's messages (the leak warning, 'has lost!', Block detected, the level, the choice) and the countdown.
import { LtwHud } from './hud.js?v=699a447cb7ee';
import { ARMOR_NAME, placeTip, cardTipRect } from '../ui.js?v=699a447cb7ee';
import { GEMTD_RULES } from '../data/gemtd.js?v=699a447cb7ee';
import { towerDef } from '../gemtd/field.js?v=699a447cb7ee';
import { gemCard, ONE_ONLY, towerLines, qualityOdds, qualityName, qualityNumeral, boardGold, progressText, boardTitle } from './gemtd_card.js?v=699a447cb7ee';
import { gemText } from '../gemtd/field.js?v=699a447cb7ee';
import { tintOf } from './gemtd_art.js?v=699a447cb7ee';
import { PLAYER_HEX, PLAYER_TEXT, DIFF_NAME, esc, clock, short, botNamed } from './common.js?v=699a447cb7ee';
import { phone, lastInput } from './touch.js?v=699a447cb7ee';
import { activeOf } from './group.js?v=699a447cb7ee';
import { src } from '../assets.js?v=699a447cb7ee';
import { artKey } from '../defs.js?v=699a447cb7ee';

const $ = (id) => document.getElementById(id);
const R = GEMTD_RULES;
export const GEM_TABS = [{ id: 'miner', name: 'Miner', tip: 'Place your gems, Swap' }, { id: 'mine', name: 'Mine', tip: 'Gem Quality and Extra Chance' }];
const STAGE = { countdown: 'starting', build: 'placing', choose: 'choosing', wave: 'wave', lost: 'lost', done: 'finished', left: 'left' };
const AIR = new Set(R.airLevels || []);
const LEVEL_LINE = /^Level (\d+)$/;
const LEFT_WAIT = 600;   // ms a "has left" line waits for an "is gone!!!" that replaces it
function setText(e, v) { if (!e) return; const s = String(v); if (e.textContent !== s) e.textContent = s; }
function setHtml(e, html) { if (e && e.dataset.v !== html) { e.dataset.v = html; e.innerHTML = html; } }
export class GemHud extends LtwHud {
  constructor(mode) {
    super(mode);
    this.ecMenu = null;      // the Mine's Extra Chance targets on the card: 'kinds' | 'slates'
    this.hintKey = '';
    this.leftLines = new Map();   // slot -> when: "has left" waits a moment, as "is gone!!!" may follow at once
  }
  get tabId() { return GEM_TABS[this.tab] ? GEM_TABS[this.tab].id : 'miner'; }
  prepTimer() { super.prepTimer('<b>Gem TD</b><span>The game starts in <em></em></span>'); }
  renderPrep() {
    const w = this.mode.world, prep = w.phase === 'prep', n = prep ? Math.max(1, Math.ceil(w.prepLeft - 1e-9)) : 0;
    const key = prep ? String(n) : '';
    if (key === this.prepKey) return;
    this.prepKey = key;
    const el = this.prepEl;
    el.classList.toggle('show', prep);
    document.body.classList.toggle('prep', prep);
    el.classList.toggle('soon', prep && n <= 3);
    if (prep) { setText(el.querySelector('em'), clock(n)); el.setAttribute('aria-label', `The game starts in ${n} second${n === 1 ? '' : 's'}.`); }
  }

  // ---------------------------------------------------------------- command card
  buildTabs() {
    const root = $('cmd-tabs');
    root.innerHTML = '';
    GEM_TABS.forEach((t, i) => {
      const b = document.createElement('button');
      b.className = 'cmd-tab' + (i === this.tab ? ' on' : '');
      b.innerHTML = `${esc(t.name)}<span class="tab-n"></span>`; b.title = `${t.tip} (Tab cycles)`;
      b.onclick = () => this.setTab(i);
      root.appendChild(b);
    });
  }
  setTab(i) {
    const v = this.act.view();
    if (v.sel && v.sel.o.def.class && v.sel.slot === this.me) v.sel = null;   // my tower's card would hide the tab
    this.ecMenu = null;
    this.tab = (i + GEM_TABS.length) % GEM_TABS.length;
    [...$('cmd-tabs').children].forEach((b, k) => b.classList.toggle('on', k === this.tab));
    this.hideTip();
    this.refresh(true);
  }
  cardView(view) { return { group: view.sel && view.sel.group ? activeOf(view.sel) : null, sel: view.sel, placing: view.placing, aim: view.aim, tab: this.tabId, ecMenu: this.ecMenu }; }
  commandsFor(view) {
    const cells = gemCard(this.mode.world, this.me, this.cardView(view));
    this.cells = cells;
    return cells.map((c) => c && {
      ...c, sig: `${c.id}|${c.badge ?? ''}|${c.title}|${c.def ? c.def.id : ''}|${c.count !== undefined}`,
      run: () => this.mode.runCell(c),
    });
  }
  renderCommands(view) {
    super.renderCommands(view);
    const buttons = $('ltw-commands').children;
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i], c = this.cmds[i];
      if (!c) continue;
      if (b.dataset.gem !== b.dataset.sig) {
        b.dataset.gem = b.dataset.sig;
        if (c.lumber) b.insertAdjacentHTML('beforeend', `<span class="lum"><i class="ico ico-lumber"></i>${c.lumber}</span>`);
        if (c.mana) b.insertAdjacentHTML('beforeend', `<span class="mana">${c.mana}</span>`);
        b.insertAdjacentHTML('beforeend', '<span class="badge"></span>');
      }
      setText(b.querySelector('.badge'), c.badge || '');
      if (c.lumber) b.classList.toggle('poor-lumber', this.mode.world.players[this.me].lumber < c.lumber);
    }
  }
  // the console's art for a gem: its sprite on a plate of its own colour
  icon(def) {
    if (!def || !def.class) return super.icon(def);
    const key = 'gem:' + def.id;
    if (this.icons.has(key)) return this.icons.get(key);
    const m = this.man.towers[artKey(def)], c = document.createElement('canvas');
    c.width = c.height = 108;
    const x = c.getContext('2d'), t = tintOf(def), dark = (k) => `rgb(${Math.round(t[0] * k)},${Math.round(t[1] * k)},${Math.round(t[2] * k)})`;
    const g = x.createRadialGradient(54, 44, 4, 54, 54, 78);
    g.addColorStop(0, def.class === 'random' ? '#5a4a24' : t[0] + t[1] + t[2] < 120 ? '#6a6458' : dark(0.45));   // a black gem on a pale plate
    g.addColorStop(1, '#050403');
    x.fillStyle = g; x.fillRect(0, 0, 108, 108);
    if (m && m.img) {
      const s = Math.min(96 / m.w, 100 / m.h) * (def.class === 'slate' ? 1.05 : 1.15);
      x.drawImage(m.img, ...src(m), 54 - m.ax * s, (def.class === 'slate' ? 60 : 98) - m.ay * s, m.w * s, m.h * s);
    }
    x.strokeStyle = 'rgba(0,0,0,0.8)'; x.lineWidth = 4; x.strokeRect(0, 0, 108, 108);
    this.icons.set(key, c);
    return c;
  }
  // Gem TD's glyphs: plain shapes on a plate (the art pipeline gives the real icons later).
  glyph(kind) {
    const KINDS = { research: '#3a5a7a', extra: '#2c5a1e', extraSlate: '#2c4a3e', swap: '#24486a', maze: '#4a3a24', air: '#2a4a6a', recipes: '#5a4424',
      remove: '#5a3a24', upgrade: '#2c5a1e', combine: '#6a5414', teleport: '#4a2a6a', info: '#3a4a5a' };
    if (!KINDS[kind]) return super.glyph(kind);
    const key = 'gg:' + kind;
    if (this.icons.has(key)) return this.icons.get(key);
    const c = document.createElement('canvas'); c.width = c.height = 108;
    const x = c.getContext('2d');
    const bg = x.createRadialGradient(54, 46, 4, 54, 54, 78);
    bg.addColorStop(0, KINDS[kind]); bg.addColorStop(1, '#050403');
    x.fillStyle = bg; x.fillRect(0, 0, 108, 108);
    x.lineCap = 'round'; x.lineJoin = 'round';
    const gold = '#f0c860', pale = '#e8e2d4';
    const arrow = (x0, y0, x1, y1, col) => {
      const a = Math.atan2(y1 - y0, x1 - x0);
      x.strokeStyle = col; x.fillStyle = col; x.lineWidth = 8;
      x.beginPath(); x.moveTo(x0, y0); x.lineTo(x1 - Math.cos(a) * 10, y1 - Math.sin(a) * 10); x.stroke();
      x.beginPath(); x.moveTo(x1, y1); x.lineTo(x1 - Math.cos(a - 0.5) * 22, y1 - Math.sin(a - 0.5) * 22); x.lineTo(x1 - Math.cos(a + 0.5) * 22, y1 - Math.sin(a + 0.5) * 22); x.closePath(); x.fill();
    };
    const gem = (cx, cy, r, col) => {
      x.fillStyle = col; x.strokeStyle = '#1a1410'; x.lineWidth = 3;
      x.beginPath(); x.moveTo(cx, cy - r); x.lineTo(cx + r * 0.85, cy - r * 0.2); x.lineTo(cx, cy + r); x.lineTo(cx - r * 0.85, cy - r * 0.2); x.closePath(); x.fill(); x.stroke();
      x.fillStyle = 'rgba(255,255,255,0.45)'; x.beginPath(); x.moveTo(cx, cy - r); x.lineTo(cx - r * 0.85, cy - r * 0.2); x.lineTo(cx, cy - r * 0.05); x.closePath(); x.fill();
    };
    const clover = (cx, cy, r) => {
      x.fillStyle = '#5adc4a'; x.strokeStyle = '#123a10'; x.lineWidth = 2.5;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { x.beginPath(); x.arc(cx + dx * r, cy + dy * r, r * 1.05, 0, Math.PI * 2); x.fill(); x.stroke(); }
      x.strokeStyle = '#2a6a1c'; x.lineWidth = 4; x.beginPath(); x.moveTo(cx, cy); x.quadraticCurveTo(cx + r, cy + r * 2.2, cx + r * 0.4, cy + r * 3); x.stroke();
    };
    switch (kind) {
      case 'research': gem(46, 58, 30, '#7ac8ff'); arrow(80, 82, 80, 24, gold); break;
      case 'extra': clover(54, 46, 13); break;
      case 'extraSlate': x.save(); x.translate(54, 66); x.scale(1, 0.55); x.fillStyle = '#9a9a8a'; x.beginPath(); x.arc(0, 0, 38, 0, Math.PI * 2); x.fill(); x.restore(); clover(54, 40, 11); break;
      case 'swap': arrow(22, 40, 86, 40, '#7ad8ff'); arrow(86, 70, 22, 70, gold); break;
      case 'maze':
        x.strokeStyle = pale; x.lineWidth = 9; x.beginPath(); x.moveTo(20, 24); x.lineTo(88, 24); x.lineTo(88, 52); x.lineTo(20, 52); x.lineTo(20, 80); x.lineTo(88, 80); x.stroke(); break;
      case 'air':
        x.strokeStyle = pale; x.lineWidth = 7;
        for (const [cx, cy, s] of [[54, 50, 1], [30, 72, 0.6], [80, 74, 0.6]]) { x.beginPath(); x.moveTo(cx - 26 * s, cy - 8 * s); x.quadraticCurveTo(cx - 10 * s, cy - 18 * s, cx, cy); x.quadraticCurveTo(cx + 10 * s, cy - 18 * s, cx + 26 * s, cy - 8 * s); x.stroke(); }
        break;
      case 'recipes':
        x.fillStyle = '#c8b48a'; x.fillRect(24, 22, 60, 66); x.strokeStyle = '#1a1410'; x.lineWidth = 3; x.strokeRect(24, 22, 60, 66);
        x.strokeStyle = '#5a4424'; x.lineWidth = 3; for (let k = 0; k < 5; k++) { x.beginPath(); x.moveTo(34, 36 + k * 11); x.lineTo(74, 36 + k * 11); x.stroke(); }
        break;
      case 'remove':
        x.fillStyle = '#7a7a72'; x.strokeStyle = '#1a1410'; x.lineWidth = 3;
        x.beginPath(); x.moveTo(26, 84); x.lineTo(34, 50); x.lineTo(56, 40); x.lineTo(80, 54); x.lineTo(84, 84); x.closePath(); x.fill(); x.stroke();
        x.strokeStyle = '#ff5a48'; x.lineWidth = 9; x.beginPath(); x.moveTo(34, 30); x.lineTo(78, 76); x.moveTo(78, 30); x.lineTo(34, 76); x.stroke(); break;
      case 'upgrade': arrow(54, 88, 54, 18, gold); break;
      case 'combine': gem(32, 60, 18, '#ff6a8a'); gem(76, 60, 18, '#6adcff'); gem(54, 36, 20, gold); break;
      case 'info':
        x.fillStyle = pale; x.beginPath(); x.arc(54, 30, 8, 0, Math.PI * 2); x.fill(); x.fillRect(46, 46, 16, 40); break;
      case 'teleport':
        x.strokeStyle = '#c89aff'; x.lineWidth = 5;
        for (const r of [34, 24, 14]) { x.beginPath(); x.ellipse(54, 58, r, r * 0.55, 0, 0.3, Math.PI * 2 - 0.3); x.stroke(); }
        break;
    }
    x.strokeStyle = 'rgba(0,0,0,0.8)'; x.lineWidth = 4; x.strokeRect(0, 0, 108, 108);
    this.icons.set(key, c);
    return c;
  }

  // ---------------------------------------------------------------- tooltips
  showTip(i, el) {
    const c = this.cmds[i]; if (!c) return;
    this.tip = i; this.tipEl = el;
    const t = $('tooltip'), p = this.mode.world.players[this.me];
    const k = c.id === 'cancel' ? 'Esc' : c.key;   // (a finger has no keys)
    let html = `<div class="t-title">${esc(c.title)}${k && lastInput() !== 'touch' ? ` (<u>${k}</u>)` : ''}</div>`;
    const cost = [];
    if (c.cost !== undefined) cost.push(`<i class="ico ico-gold"></i><span class="${p.gold < c.cost ? 'poor' : ''}">${c.cost === 0 ? 'Free' : c.cost}</span>`);
    if (c.lumber) cost.push(`<i class="ico ico-lumber"></i><span class="${p.lumber < c.lumber ? 'poor' : ''}">${c.lumber}</span>`);
    if (c.mana) cost.push(`<span class="${p.mana < c.mana ? 'poor' : ''}">${c.mana} mana</span>`);
    if (cost.length) html += `<div class="t-cost">${cost.join(' ')}</div>`;
    html += (c.lines || []).map(l => `<div class="t-line">${esc(l)}</div>`).join('');
    if (c.why) html += `<div class="t-why">${esc(c.why)}</div>`;
    t.innerHTML = html;
    t.classList.add('show');
    placeTip(t, cardTipRect(el));
  }
  objectTipHtml(o) {
    const w = this.mode.world, owner = w.players[o.owner];
    const by = owner && o.owner !== this.me ? `<div class="t-line"><span>${o.def.class ? 'Owner' : 'Field of'}</span> <b style="color:${PLAYER_TEXT[o.owner]}">${esc(owner.name)}</b></div>` : '';
    if (o.def.class) return `<div class="t-title">${esc(o.def.name)}</div>${by}` + towerLines(o.def).map(l => `<div class="t-line">${esc(l)}</div>`).join('')
      + (o.def.rock || o.def.class === 'random' ? '' : `<div class="t-line"><span>Kills</span> ${o.kills ?? 0}</div>`);
    const d = o.def;
    return `<div class="t-title">${esc(d.name)}</div>${by}<div class="t-line"><span>Hit points</span> ${Math.ceil(Math.max(0, o.hp))} / ${o.maxHp}</div>`
      + `<div class="t-line"><span>Armor</span> ${d.armor} ${ARMOR_NAME[d.armorType] || d.armorType || ''} &nbsp; <span>Speed</span> ${d.speed}</div>`
      + `<div class="t-line">${d.boss ? 'Boss' : d.flying ? 'Air' : 'Ground'}${d.level ? ` · level ${o.level ?? d.level}` : ''}</div>`;
  }

  // ---------------------------------------------------------------- the rank board
  buildBoard() {
    const w = this.mode.world, root = $('board');
    let html = '<div class="bd-title" title="Fold or unfold the ranking"><b>Ranking</b><span class="bd-clock"></span><i class="bd-fold"></i></div>'
      + '<div class="bd-me"></div>'
      + '<div class="bd-head"><span>Player</span><span title="Level">Lvl</span><span>Gold</span><span title="Damage per second on the level">DPS</span><span title="The level\'s hit points dealt">Prog</span></div>';
    for (const s of w.ring) {
      const p = w.players[s];
      html += `<div class="bd-row" data-slot="${s}" title="Show ${esc(p.name)}'s field"><span class="nm"><i style="background:${PLAYER_HEX[s]}"></i>`
        + `<b style="color:${PLAYER_TEXT[s]}">${esc(p.name)}</b><em></em></span><span class="lv"></span><span class="gd"></span><span class="dp"></span><span class="pg"></span></div>`;
    }
    root.innerHTML = html;
    root.classList.add('gem');
    for (const row of root.querySelectorAll('.bd-row')) row.onclick = () => this.mode.jumpTo(+row.dataset.slot);
    root.classList.toggle('folded', phone());
    root.querySelector('.bd-title').onclick = () => { root.classList.toggle('folded'); this.mode.padForBoard(); };
    this.boardRows = [...root.querySelectorAll('.bd-row')].map(row => ({ row, slot: +row.dataset.slot, em: row.querySelector('em'),
      lv: row.querySelector('.lv'), gd: row.querySelector('.gd'), dp: row.querySelector('.dp'), pg: row.querySelector('.pg') }));
    this.boardOrder = '';
  }
  renderBoard() {
    const w = this.mode.world, rows = w.board(), by = new Map(rows.map(r => [r.slot, r]));
    const bc = document.querySelector('#board .bd-clock'), prep = w.phase === 'prep';
    setText(bc, prep ? clock(Math.max(1, Math.ceil(w.prepLeft - 1e-9))) : clock(Math.max(0, w.playTime)));
    bc.classList.toggle('prep', prep);
    for (const r of this.boardRows) {
      const b = by.get(r.slot), p = w.players[r.slot];
      const tag = r.slot === this.me ? 'you' : p.kind === 'bot' && p.difficulty && !botNamed(p) ? (DIFF_NAME[p.difficulty] || p.difficulty).toLowerCase() : '';
      setText(r.em, b.finished ? 'done' : b.lost ? 'lost' : b.left ? 'left' : tag);
      setText(r.lv, b.level);
      setText(r.gd, boardGold(b.gold));
      setText(r.dp, String(Math.round(b.dps)));
      r.dp.classList.toggle('stale', !b.dpsLive);   // the map greys the last level's DPS between waves
      setText(r.pg, progressText(b));
      r.row.classList.toggle('me', r.slot === this.me);
      r.row.classList.toggle('dead', b.lost || b.left);
      r.row.classList.toggle('viewing', r.slot === this.mode.viewedSlot());
      r.row.title = `${p.name}: #${b.place}, level ${b.level}, ${STAGE[b.stage] || b.stage}. Show this field.`;
    }
    const t = boardTitle(w, this.me, rows, (id) => this.defName(id));
    setHtml(document.querySelector('#board .bd-me'), t ? `${esc(t.head)} — ${t.key}: <b class="${t.grey ? 'grey' : ''}">${esc(t.value)}</b>` : '');
    // in ranking order
    const order = rows.slice().sort((a, b) => a.place - b.place || a.slot - b.slot).map(r => r.slot).join(',');
    if (order !== this.boardOrder) {
      this.boardOrder = order;
      const root = $('board');
      for (const s of order.split(',')) { const r = this.boardRows.find(x => x.slot === +s); if (r) root.appendChild(r.row); }
    }
  }

  // ---------------------------------------------------------------- info panel + portrait
  renderInfo(view) {
    const w = this.mode.world, sel = view.sel && view.sel.o, me = this.me, p = w.players[me];
    if (view.sel && view.sel.group) {
      const all = activeOf(view.sel), d = sel.def, sum = (f) => all.reduce((n, t) => n + f(t), 0);
      return this.renderGroup(view.sel, d.rock || d.class === 'random' ? [] : [['Kills', sum(t => t.kills ?? 0)], ['Range', d.range || '–'], ['Upgrading', sum(t => (t.upgrade ? 1 : 0)) || '–']], ONE_ONLY);
    }
    let html, key;
    if (sel && sel.def.class) {
      const d = sel.def, owner = w.players[sel.owner], f = w.fields[view.sel.slot];
      const state = sel.removeAt !== undefined ? 'being removed' : sel.upgrade ? `upgrading to ${sel.upgrade.to.name}` : sel.building > 0 ? 'being placed'
        : f.swapFirst === sel ? 'marked to swap' : sel.held ? 'held until the wave' : '';
      const choose = view.sel.slot === me && w.gemActions(me, sel.id).length > 0;
      key = `t${sel.id}:${d.id}:${sel.kills}:${state}:${choose}:${Math.ceil(sel.building || 0)}`;
      const what = d.class === 'gem' ? `${esc(d.quality)} gem` : d.class === 'special' ? 'Special' : d.class === 'slate' ? 'Slate' : d.rock ? 'Rock' : 'Random Gem';
      html = `<h2>${esc(d.name)}</h2><div class="tier">${what}${state ? ' · ' + esc(state) : ''}${sel.owner !== me && owner ? ` · <span style="color:${PLAYER_TEXT[sel.owner]}">${esc(owner.name)}</span>` : ''}</div>`
        + `<div class="stats wide">${towerLines(d).map(l => `<div><b>${esc(l)}</b></div>`).join('')}</div>`
        + (d.rock || d.class === 'random' ? '' : `<div class="tags"><span class="tag">Kills ${sel.kills ?? 0}</span>${sel.canCombine ? '<span class="tag good">Can combine a special</span>' : ''}${choose ? '<span class="tag good">Choose: see the buttons</span>' : ''}</div>`);
    } else if (sel) {
      const d = sel.def, owner = w.players[sel.owner];
      key = `c${sel.id}:${Math.ceil(sel.hp)}`;
      html = `<h2>${esc(d.name)}</h2><div class="tier">${d.boss ? 'Boss' : `Level ${sel.level ?? d.level ?? ''}`}${d.flying ? ' · air' : ''}${owner ? ` · <span style="color:${PLAYER_TEXT[sel.owner]}">${esc(owner.name)}'s field</span>` : ''}</div>`
        + hpBar(Math.ceil(Math.max(0, sel.hp)), sel.maxHp)
        + `<div class="stats"><div><span>Armor</span><b>${d.armor} ${ARMOR_NAME[d.armorType] || d.armorType || ''}</b></div><div><span>Speed</span><b>${d.speed}</b></div>`
        + `<div><span>Bounty</span><b>${d.bountyMax > d.bounty ? `${d.bounty}–${d.bountyMax}` : d.bounty}</b></div></div>`;
    } else if (this.tabId === 'mine' || this.ecMenu) {
      const cost = w.researchCost(me), rs = p.research, odds = qualityOdds(p.quality);
      key = `M:${p.quality}:${!!rs}:${p.gold >= (cost ?? 0)}:${p.ec ? p.ec.target + p.ec.bonus : ''}:${p.ecPrev ? p.ecPrev.target + p.ecPrev.bonus : ''}`;
      html = `<h2>The Mine</h2><div class="tier">${esc(qualityName(p.quality))}${rs ? ' · researching' : ''}</div>
        <div class="stats">
          <div><span>Gem Quality</span><b>${qualityNumeral(p.quality)} / ${qualityNumeral(R.quality.research.levels)}</b></div>
          <div><span>Next level</span><b>${cost === null ? '–' : cost + ' gold'}</b></div>
          <div><span>Extra Chance</span><b>${!p.extra ? 'off' : p.ec ? esc(this.defName(p.ec.target)) + ` (${p.ec.bonus}x)` : p.ecPrev ? `<span class="grey" title="The previous target: its bonus carries over">${esc(this.defName(p.ecPrev.target))} (${p.ecPrev.bonus}x)</span>` : p.quality < R.extraChance.requires.level ? `at ${qualityNumeral(R.extraChance.requires.level)}` : 'no target'}</b></div>
        </div>
        <div class="tags odds">${odds.map(o => `<span class="tag">${esc(o.name)} ${Math.round(o.pct)}%</span>`).join('')}</div>`;
    } else {
      const slot = this.mode.viewedSlot(), q = w.players[slot], f = w.fields[slot], wv = f.wave, mine = slot === me;
      const b = w.board().find(r => r.slot === slot);
      key = `f${slot}:${q.stage}:${q.level}:${Math.floor(q.gold)}:${q.lumber}:${q.quality}:${q.mana}:${wv ? wv.count : ''}:${f.stats.leaks}:${b.place}`;
      const stage = q.stage === 'build' ? `placing gems (${q.lumber} left)` : q.stage === 'choose' ? 'choosing a gem' : q.stage === 'wave' ? `level ${q.level}${AIR.has(q.level) ? ' (air)' : ''}` : STAGE[q.stage] || q.stage;
      html = `<h2>${mine ? 'Your field' : esc(q.name) + "'s field"}</h2>
        <div class="tier"><i class="swatch" style="background:${PLAYER_HEX[slot]}"></i>${esc(q.name)} · ${q.kind === 'bot' ? `Computer, ${DIFF_NAME[q.difficulty] || ''}` : 'Player'} · #${b.place}</div>
        <div class="stats">
          <div><span>Level</span><b>${b.level}</b></div>
          <div><span>Now</span><b>${esc(stage)}</b></div>
          <div><span>Gold</span><b>${Math.floor(q.gold)}</b></div>
          <div><span>Gem Quality</span><b>${qualityNumeral(q.quality)}</b></div>
          <div><span>Creeps done</span><b>${wv ? `${wv.count} / ${wv.needed}` : '–'}</b></div>
          <div><span>Leaks</span><b>${f.stats.leaks}</b></div>
        </div>`;
    }
    if (key !== this.lastInfo) { $('info').innerHTML = html; this.lastInfo = key; this.fitInfo(); }
  }
  defName(id) { const d = towerDef(id); return d ? d.name : id; }
  drawPortrait(view) {
    const sel = view.sel && view.sel.o, x = this.portrait, S = x.canvas.width;
    if (sel && sel.def.class) { x.clearRect(0, 0, S, S); x.drawImage(this.icon(sel.def), 0, 0, S, S); return; }
    if (!sel && (this.tabId === 'mine' || this.ecMenu)) { x.clearRect(0, 0, S, S); x.drawImage(this.glyph('research'), 0, 0, S, S); return; }
    const t = this.tab; this.tab = 0;   // (the lane console's portrait reads its own tabs)
    super.drawPortrait(view);
    this.tab = t;
  }

  // ---------------------------------------------------------------- messages
  // The match's events (src/gemtd/match.js): the map's messages for me or everyone, the start, research, leavers, the
  // final ranking.
  handle(e) {
    const w = this.mode.world, me = this.me, name = (s) => (w.players[s] ? w.players[s].name : '?');
    const who = (s) => `<b style="color:${PLAYER_TEXT[s] || '#fff'}">${esc(name(s))}</b>`;
    switch (e.type) {
      case 'message': {
        if (e.to !== null && e.to !== undefined && e.to !== me) break;
        const text = String(e.text), lv = LEVEL_LINE.exec(text);
        if (lv) { const n = +lv[1]; this.announce(`Level ${n}`, `${AIR.has(n) ? 'Air · ' : ''}${this.levelName(n)}`); this.message(esc(text), '#ffd84a'); break; }
        if (text === R.block.message) { this.repeat(`<b>${esc(text)}</b>: a creep had no way and was moved to its next checkpoint.`, '#ff9a6a'); break; }
        if (/leaked/i.test(text)) { this.repeat(esc(text), '#ff7a6a'); break; }
        const fin = w.ring.find(s => text === gemText('finalLevel', { player: name(s) }));
        if (fin !== undefined) {   // "is attempting the final level!": the last wave's cue
          if (fin === me) this.announce('The final level', 'The boss and his minions');
          this.message(esc(text), fin === me ? '#ffd84a' : '#e6dcc6');
          break;
        }
        for (const [s] of this.leftLines) if (text === gemText('gone', { player: name(s) })) this.leftLines.delete(s);   // (said instead of "has left")
        if (/has lost!/.test(text)) { this.message(esc(text), e.to === null && text.startsWith(w.players[me].name + ' ') ? '#ff7a6a' : '#e6dcc6'); break; }
        for (const line of text.split('\n')) this.message(esc(line), '#ffd84a');
        break;
      }
      case 'play': this.announce(`Place ${R.gemsPerRound} gems`, 'Then choose one: the others become rocks'); break;
      case 'research': if (e.slot === me) this.message(`<b>${esc(qualityName(e.level))}</b> researched: better gems from now on.`, '#9dff7a'); break;
      case 'ranking': this.message('Every field is done: the final ranking.', '#ffe08a'); break;
      case 'left': this.leftLines.set(e.slot, performance.now()); break;   // (refresh says it, unless "is gone!!!" came)
      case 'rejoined': this.message(`${who(e.slot)} is back in the game.`, '#e6dcc6'); break;
    }
  }
  // My field's events (src/client/gemtd.js passes them on).
  fieldEvent(e) {
    switch (e.type) {
      case 'levelEnd': this.message(`Level ${e.level} done: <b>+${e.gold}</b> gold.`, '#d9c48c'); break;
      case 'extraChanced': this.message(`Extra Chance: <b>${esc(e.tower.def.name)}</b>!`, '#9dff7a'); break;
      case 'upgraded': this.repeat(`<b>${esc(e.tower.def.name)}</b> is ready.`, '#9dff7a'); break;
      case 'swap': this.message('Swapped.', '#a6d6ff'); break;
      case 'swapCancelled': this.message('The Swap is off: the Miner has its mana back.', '#a6d6ff'); break;
      case 'lost': this.announce('You have lost', `On level ${e.level}`); break;
    }
  }
  levelName(n) { const d = this.mode.world.fields[this.me]; return d && d.wave && d.wave.def ? d.wave.def.name : ''; }

  // ---------------------------------------------------------------- per frame
  refresh(force = false) {
    const w = this.mode.world, view = this.act.view(), p = w.players[this.me], s = this.mode.session;
    if (this.leftLines.size) {
      const now = performance.now();
      for (const [slot, at] of this.leftLines) {
        if (now - at < LEFT_WAIT) continue;
        this.leftLines.delete(slot);
        const q = w.players[slot];
        if (q && q.left && !q.gone) this.message(`<b style="color:${PLAYER_TEXT[slot] || '#fff'}">${esc(q.name)}</b> has left the game.`, '#e6dcc6');
      }
    }
    this.renderPrep();
    setText($('r-gold'), this.barGold(Math.floor(p.gold)));
    setText($('r-lumber'), p.lumber);
    setText($('r-glevel'), Math.min(p.level, R.finalLevel));
    setText($('r-quality'), qualityNumeral(p.quality));
    setText($('r-mana'), p.mana);
    const prep = w.phase === 'prep';
    const sub = prep ? '' : w.phase === 'over' ? 'Final ranking' : p.lost ? 'Lost · watching' : p.finished ? 'Finished · watching' : `Level ${Math.min(p.level, R.finalLevel)} · ${STAGE[p.stage] || p.stage}`;
    const time = prep ? `Starts in ${clock(Math.max(1, Math.ceil(w.prepLeft - 1e-9)))}` : clock(Math.max(0, w.playTime));
    setHtml($('tb-title'), `<b class="gold-text">${s.kind !== 'local' ? 'vs Players' : this.mode.practice ? 'Practice' : 'vs Computer'}</b><small>${time}${sub ? ' · ' + esc(sub) : ''}${s.paused ? ' · paused' : ''}</small>`);
    // what to do next, on the battlefield (the choice opens with nothing selected)
    const sel = view.sel && view.sel.o, hint = view.placing || view.aim ? null
      : p.stage === 'choose' && !(sel && sel.def.class === 'gem' && view.sel.slot === this.me) ? `Select one of your ${R.gemsPerRound} new gems to keep or combine it.` : '';
    if (hint !== null && hint !== this.hintKey) { this.hintKey = hint; this.hint(hint); }
    if (hint === null) this.hintKey = null;
    this.cmdT -= 1;
    if (force || this.cmdT <= 0) {
      this.renderCommands(view);
      this.renderInfo(view);
      this.renderBoard();
      const tabs = $('cmd-tabs').children;
      setText(tabs[0].querySelector('.tab-n'), p.stage === 'build' && p.lumber > 0 ? String(p.lumber) : '');
      setText(tabs[1].querySelector('.tab-n'), w.researchCost(this.me) !== null && !p.research && w.whyNotResearch(this.me) === null ? '+' : '');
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
