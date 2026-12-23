// Many towers at once: the pure logic of the selection box and of orders to a group, with no DOM, so
// tools/group_test.mjs can check it. The modes (src/client/ltw.js and its subclasses, src/main.js for Classic) bring the
// mouse and the match, the consoles draw what comes out.
//
//   A selection is { slot, o: lead } as ever, and { slot, o: lead, group: [towers] } from two towers on, so whatever
//   replaces the selection drops the group. The lead is in the group; its type (def.id) is the ACTIVE TYPE, the one the
//   orders go to; group keeps the order the towers were built in, so orders reach them in a stable order.
//   boxOf(a, b), towersInBox(towers, rectOf, box)      what a dragged box touches
//   groupOf(slot, towers, { at, posOf })               a new selection of them (null: none; one: a plain selection)
//   activeOf(sel), typesOf(sel), withType, stepType    the active type's towers (the lead first), the types, changing it
//   toggled(sel, slot, tower), added(sel, slot, towers, opts)   Shift+click and Shift+drag
//   resolved(sel, byId), replaced(sel, old, now)       the live objects of every member, each frame
//   plan(towers, { why, price, pool })                 who can take an order now, and how many the gold allows
//   Orders                                             sends a group's commands within the host's command budget

// ---------------------------------------------------------------------------------------------------- the box
export const boxOf = (a, b) => [Math.min(a.X, b.X), Math.min(a.Y, b.Y), Math.max(a.X, b.X), Math.max(a.Y, b.Y)];
// The towers whose base tile (rectOf(t) -> [x0, y0, x1, y1], in the box's own coordinates) the box touches.
export function towersInBox(towers, rectOf, [x0, y0, x1, y1]) {
  return towers.filter((t) => { const r = rectOf(t); return r[0] < x1 && r[2] > x0 && r[1] < y1 && r[3] > y0; });
}

// ---------------------------------------------------------------------------------------------------- the selection
export const typeOf = (t) => t.def.id;
export const membersOf = (sel) => (sel ? sel.group || [sel.o] : []);
const pack = (slot, group, o) => (group.length > 1 ? { slot, o, group } : group.length ? { slot, o: group[0] } : null);
// The type there is most of; a tie goes to the type of the tower nearest to `at` (where the drag began: [X, Y] or
// { X, Y }; posOf(t) -> [X, Y]), without a point to the one that comes first.
export function mostOf(towers, at = null, posOf = null) {
  const n = new Map();
  let top = 0, best = null, bd = Infinity;
  for (const t of towers) { const k = (n.get(typeOf(t)) || 0) + 1; n.set(typeOf(t), k); if (k > top) top = k; }
  for (const t of towers) {
    if (n.get(typeOf(t)) !== top) continue;
    const d = at && posOf ? dist(posOf(t), at) : 0;
    if (best === null || d < bd) { best = t; bd = d; }
  }
  return best;   // the lead: the tower of that type nearest to the point
}
const dist = ([X, Y], at) => Math.hypot(X - at.X, Y - at.Y);
export function groupOf(slot, towers, { at = null, posOf = null } = {}) { return pack(slot, towers.slice(), mostOf(towers, at, posOf)); }
// The active type's towers, the lead first and the others in the group's order.
export function activeOf(sel) {
  if (!sel) return [];
  const id = typeOf(sel.o);
  return sel.group ? [sel.o, ...sel.group.filter(t => t !== sel.o && typeOf(t) === id)] : [sel.o];
}
// The types in a selection, in the group's order: [{ id, name, n, on }].
export function typesOf(sel) {
  const by = new Map(), on = sel && typeOf(sel.o);
  for (const t of membersOf(sel)) {
    const x = by.get(typeOf(t));
    if (x) x.n++; else by.set(typeOf(t), { id: typeOf(t), name: t.def.name, n: 1, on: typeOf(t) === on });
  }
  return [...by.values()];
}
export function withType(sel, id) {
  const o = sel && sel.group && sel.group.find(t => typeOf(t) === id);
  return !o || typeOf(sel.o) === id ? sel : { ...sel, o };
}
// The next type (dir 1) or the one before (-1); null when there is only one, so Tab keeps its own meaning.
export function stepType(sel, dir = 1) {
  if (!sel || !sel.group) return null;
  const types = typesOf(sel), i = types.findIndex(t => t.on);
  return types.length < 2 ? null : withType(sel, types[(i + dir + types.length) % types.length].id);
}
// Shift+click: the tower joins the selection, or leaves it if it is in. Its type stays the active one while it has towers.
export function toggled(sel, slot, tower) {
  const all = membersOf(sel);
  if (!all.includes(tower)) return pack(slot, [...all, tower], sel ? sel.o : tower);
  const left = all.filter(t => t !== tower);
  return pack(slot, left, nextLead(sel.o, left));
}
// Shift+drag: these join the selection. The active type stays (or is theirs, where nothing was selected).
export function added(sel, slot, towers, opts) {
  if (!sel) return groupOf(slot, towers, opts);
  const all = membersOf(sel), have = new Set(all);
  return pack(slot, [...all, ...towers.filter(t => !have.has(t))], sel.o);
}
// Who leads when `was` is gone (or not): itself, another of its type, else one of the type most are of.
const nextLead = (was, left) => (left.includes(was) ? was : left.find(t => typeOf(t) === typeOf(was)) || mostOf(left));
// The selection on the live towers (byId: id -> the tower as it is now): an online copy of the match replaces objects,
// a sold or fallen tower is gone. The same object comes back while nothing changed, so a frame allocates nothing.
export function resolved(sel, byId) {
  const g = sel.group;
  let same = true;
  for (let i = 0; same && i < g.length; i++) same = byId.get(g[i].id) === g[i];
  if (same) return sel;
  const live = g.map(t => byId.get(t.id)).filter(Boolean), lead = byId.get(sel.o.id);
  return pack(sel.slot, live, lead || nextLead(sel.o, live));
}
// A tower that became another one (Gem TD's 'replace': a new object with a new id) keeps its place.
export function replaced(sel, old, now) {
  if (!sel || (sel.o !== old && !(sel.group && sel.group.includes(old)))) return sel;
  const o = sel.o === old ? now : sel.o;
  return sel.group ? { ...sel, o, group: sel.group.map(t => (t === old ? now : t)) } : { ...sel, o };
}

// ---------------------------------------------------------------------------------------------------- the orders
// What runs out while a group is being served, and the match's words for it.
export const SHORT = { gold: 'Not enough gold.', lumber: 'Not enough lumber.', food: 'Not enough food.', limit: 'You cannot build more of these.' };
const SHORT_WHY = new Set(Object.values(SHORT));
// Who of `towers` can take an order now. why(t): the match's refusal for that tower alone, or null; price(t) and pool:
// { gold, lumber, food, limit } (what one takes, what there is). -> { go: the towers the pool pays for, in order;
// able: how many could be served with enough of everything; short: the first thing that ran out; why: the refusal when
// none can; total: what the ones in go take }. Towers that are busy (being built, upgraded or sold) are left out quietly.
export function plan(towers, { why, price = null, pool = {} }) {
  const left = { ...pool }, total = {}, go = [];
  let able = 0, short = null, no = null;
  for (const t of towers) {
    const w = why(t);
    if (w && !SHORT_WHY.has(w)) { no ??= w; continue; }
    able++;
    const need = price ? price(t) : null;
    let out = w;
    if (!out && need) for (const k in need) if (need[k] > 0 && left[k] !== undefined && left[k] < need[k]) { out = SHORT[k]; break; }
    if (out) { short ??= out; continue; }
    if (need) for (const k in need) if (need[k] > 0) { if (left[k] !== undefined) left[k] -= need[k]; total[k] = (total[k] || 0) + need[k]; }
    go.push(t);
  }
  return { go, able, short, why: go.length ? null : short || no, total };
}
export const towersText = (n) => `${n} tower${n === 1 ? '' : 's'}`;
// "Upgraded 5 of 8: not enough gold."
export function partText(verb, done, of, why) {
  return `${verb} ${done} of ${of}${why ? ': ' + why[0].toLowerCase() + why.slice(1).replace(/\.$/, '') : ''}.`;
}
// What an upgrade of the whole active type costs, for its tooltip: every price, and how far the gold goes.
export function priceLines(p, each) {
  const words = (k) => [each.gold ? `${(each.gold * k).toLocaleString('en-US')} gold` : '', each.lumber ? `${(each.lumber * k).toLocaleString('en-US')} lumber` : '',
    each.food > 0 ? `${each.food * k} food` : ''].filter(Boolean).join(', ') || 'free';
  if (!p.able) return [];
  return [`Each ${words(1)}. All ${p.able}: ${words(p.able)}.`, ...(p.go.length && p.go.length < p.able ? [`Enough for ${p.go.length} of ${p.able} now.`] : [])];
}

// A group's commands, one after another. A local match answers at once, so they all go in the same instant. Online the
// host takes 12 a second with a burst of 40 (src/net/config.js CMD_RATE) and refuses the rest: a batch takes at most
// BURST at once and RATE a second after that, over every batch together, and the player's own single commands count too
// (note()), which leaves the host's budget room for them and for commands the network bunches up.
export const BURST = 20, RATE = 9;
const TOO_MANY = 'Too many commands.', RETRIES = 40;
// The orders to a tower that overrule one still waiting to go out to it, a group's or a single one.
const OVERRULES = new Set(['upgrade', 'sell', 'cancel', 'destroy', 'removeRock']);
const idOf = (op) => op.tower ?? op;
export class Orders {
  // send(op) -> a promise of { ok, why }; now() in ms and the timers can be a test's
  constructor({ send, instant = false, now = () => performance.now(), later = (f, ms) => setTimeout(f, ms), drop = (id) => clearTimeout(id) }) {
    this.send = send; this.instant = instant; this.now = now; this.later = later; this.drop = drop;
    this.tokens = BURST; this.at = null; this.queue = []; this.live = new Set(); this.timer = null;
    this.last = new Map();   // tower id -> the running batch with the newest order to it
  }
  refill() {
    const t = this.now();
    if (this.at !== null) this.tokens = Math.min(BURST, this.tokens + (t - this.at) / 1000 * RATE);
    this.at = t;
  }
  // a command sent outside the batches: what waits for the same towers is overruled
  note(op = null) {
    if (this.instant) return;
    this.refill(); this.tokens = Math.max(-BURST, this.tokens - 1);
    if (!op || !OVERRULES.has(op.type)) return;
    const ids = op.towers || (op.tower !== undefined ? [op.tower] : []);
    this.overrule(ids);
    for (const id of ids) this.last.delete(id);
  }
  busy(key) { for (const b of this.live) if (b.key === key) return true; return false; }
  // the key of the newest order to a tower, while its batch is still going out
  given(id) { const b = this.last.get(id); return b ? b.key : null; }
  // the ops of an order that are news to their towers: a second press leaves out the ones the first is still serving
  fresh(key, ops) { return ops.filter(op => this.given(idOf(op)) !== key); }
  // Sends ops in order; -> a promise of { done: [ops the match took], why: the first refusal, cut: whether a newer order
  // overruled some, cancelled }, or null when every one of them is going out already (fresh). A tower's newest order
  // counts: one that still waits for it in another batch is dropped. first: ahead of every other batch (a Cancel or a
  // Sell must not wait behind the upgrades it is meant to stop). Stops at the first thing that ran out.
  run(key, ops, { first = false } = {}) {
    const news = this.fresh(key, ops);
    if (!news.length) return null;
    this.overrule(news.map(idOf));
    const b = { key, ops: news, next: 0, out: 0, done: [], why: null, cut: false, stopped: false, ended: false, again: RETRIES };
    const p = new Promise((res) => { b.res = res; });
    for (const op of news) this.last.set(idOf(op), b);
    this.live.add(b); if (first) this.queue.unshift(b); else this.queue.push(b);
    this.pump();
    return p;
  }
  // the unsent ops of batch b for these towers (none given: all of them) never go out; the towers are free for new orders
  trim(b, ids = null) {
    const n = b.ops.length, gone = (op) => !ids || ids.has(idOf(op));
    for (let i = b.next; i < n; i++) if (gone(b.ops[i])) this.free(b, b.ops[i]);
    b.ops = b.ops.filter((op, i) => i < b.next || !gone(op));
    return b.ops.length < n;
  }
  free(b, op) { if (this.last.get(idOf(op)) === b) this.last.delete(idOf(op)); }
  // a newer order for these towers: none that still waits for them goes out
  overrule(list) {
    if (!this.live.size || !list.length) return;
    const ids = new Set(list);
    for (const b of [...this.live]) if (this.trim(b, ids)) { b.cut = true; this.settle(b); }
  }
  // The group's Cancel: the orders on their way to the towers of this type, and the upgrades to it, stop here. ->
  // the towers whose order is out already but does not show on them yet, so that they are cancelled too.
  recall(towers, type) {
    const mine = towers.filter(t => typeOf(t) === type || this.given(t.id) === 'up:' + type);
    this.overrule(mine.map(t => t.id));
    return mine.filter(t => this.given(t.id) === (typeOf(t) === type ? 'sell:' : 'up:') + type);
  }
  pump() {
    if (this.timer !== null) { this.drop(this.timer); this.timer = null; }
    this.refill();
    while (this.queue.length) {
      const b = this.queue[0];
      if (b.ended || b.stopped || b.next >= b.ops.length) { this.queue.shift(); this.settle(b); continue; }
      if (!this.instant) {
        if (this.tokens < 1 - 1e-9) { this.timer = this.later(() => { this.timer = null; this.pump(); }, Math.ceil((1 - this.tokens) / RATE * 1000)); return; }
        this.tokens--;
      }
      const op = b.ops[b.next++];
      b.out++;
      Promise.resolve(this.send(op)).then((r) => this.answer(b, op, r || {}), () => this.answer(b, op, { ok: false, why: null }));
    }
  }
  answer(b, op, r) {
    if (b.ended) return;
    b.out--;
    const mine = this.last.get(idOf(op)) === b;
    if (r.ok !== false) b.done.push(op);   // (null: the link was cut and is back, so nobody knows; not a refusal)
    else if (r.why === TOO_MANY && !mine) b.cut = true;   // (a newer order has overruled it since)
    else if (r.why === TOO_MANY && b.again-- > 0 && !b.stopped) {   // all the same: wait a second, then once more
      b.ops.push(op);
      this.refill(); this.tokens = Math.min(this.tokens, 1 - RATE);
      if (!this.queue.includes(b)) { this.queue.unshift(b); this.pump(); }
      return;
    } else {
      this.free(b, op);
      if (SHORT_WHY.has(r.why)) { if (!b.stopped) b.why = r.why; b.stopped = true; this.trim(b); } else b.why ??= r.why || null;
    }
    this.settle(b);
  }
  settle(b) {
    if (b.ended || b.out || (!b.stopped && b.next < b.ops.length)) return;
    b.ended = true; this.live.delete(b);
    for (const op of b.ops) this.free(b, op);
    b.res({ done: b.done, why: b.why, cut: b.cut, cancelled: false });
  }
  // the match is over, or its screen closed: nothing more goes out
  cancel() {
    if (this.timer !== null) { this.drop(this.timer); this.timer = null; }
    const all = [...this.live];
    this.queue = []; this.live.clear(); this.last.clear();
    for (const b of all) { b.ended = true; b.res({ done: b.done, why: null, cut: b.cut, cancelled: true }); }
  }
}

// ---------------------------------------------------------------------------------------------------- the drag
// The left button from its press to its release, shared by Classic and the Line Tower Wars screen: past DRAG px it is a
// selection box (view.box = { a, b }), its first corner fixed in the world, so the camera may pan or zoom under it.
// A press that picked something (press.hit) is a click up to CLICK px: a hand that slips a little on a creep, or on the
// roof of a tower, well off its base tile, must not turn into an empty box and lose what was picked.
// h: { view(), toWorld(x, y) -> { X, Y } (client px), done(rect, press) (a box let go), click(press) (let go without a
// drag), undo(press) (a box given up: the selection from before the press) }; press is what press() was given.
export const DRAG = 4, CLICK = 12;
export class BoxDrag {
  constructor(h) { this.h = h; this.d = null; }
  get on() { return !!(this.d && this.d.on); }
  start(x, y, press = {}) { this.d = { x0: x, y0: y, x, y, press, at: this.h.toWorld(x, y), on: false }; }
  // held: whether the button is still down (it may have been let go outside the window)
  move(x, y, held) {
    const d = this.d;
    if (!d) return;
    if (!held) { this.cancel(); return; }
    d.x = x; d.y = y;
    if (!d.on && Math.hypot(x - d.x0, y - d.y0) > (d.press.hit ? CLICK : DRAG)) d.on = true;
    this.follow();
  }
  // every frame: the free corner stays under a still mouse while the camera moves
  follow() { const d = this.d; if (d && d.on) this.h.view().box = { a: d.at, b: this.h.toWorld(d.x, d.y) }; }
  release() {
    const d = this.d;
    if (!d) return;
    this.follow();
    const v = this.h.view(), box = v.box;
    this.d = null; v.box = null;
    if (d.on) this.h.done(boxOf(box.a, box.b), { ...d.press, at: d.at }); else this.h.click(d.press);
  }
  // Escape, another window, a screen opening: no selection comes of it. Returns whether a box was open.
  cancel(undo = true) {
    const d = this.d;
    this.d = null;
    if (!d) return false;
    this.h.view().box = null;
    if (d.on && undo) this.h.undo(d.press);
    return d.on;
  }
}
