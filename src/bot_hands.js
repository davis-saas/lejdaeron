// A computer player's hands: every order of the three bots (src/bot.js, src/ttw/bot.js, src/gemtd/bot.js) goes through
// one BotHands, so a bot plays at a person's speed instead of giving dozens of orders in one instant.
//   - After an order the hands are busy for a moment: `other` seconds on average before a different order, the shorter
//     `same` before the same press again (the same creep sent once more, the next tower of one type in a row, the same
//     upgrade on the next tower). Every gap is drawn within +-35% of that, so it never ticks like a metronome.
//   - Never more than `max` orders in any second, whatever the gaps would allow. Refused orders count like any other (a
//     person clicked too), so a refusal can never spin.
//   - `react`: seconds a bot takes to see that something it waited for has begun (notice()).
// The gaps come from the hands' own seeded generator: they never disturb the bot's choices, and a seed replays the same.
//
// A bot hands over a function that answers "what next?" with one press, or null when there is nothing to do:
//   { op, key?, ok?(), done?(r) }   op: the match command; key: what counts as the same press (keyOf(op) by default);
//                                   ok: still possible and still wanted, asked again at the moment of the press (the
//                                   hands may still be on their way there); done: the command's answer.
import { mulberry32 } from './rng.js?v=699a447cb7ee';

export const HANDS = Object.freeze({
  easy: Object.freeze({ other: 1.6, same: 0.7, max: 2, react: 1.2 }),
  normal: Object.freeze({ other: 1.0, same: 0.45, max: 3, react: 0.7 }),
  hard: Object.freeze({ other: 0.7, same: 0.32, max: 4, react: 0.45 }),
  insane: Object.freeze({ other: 0.45, same: 0.24, max: 5, react: 0.3 }),
});
const JITTER = 0.35, EPS = 1e-6, SECOND = 1.005;   // (just over a second: two orders exactly 1 s apart count as in one)
const keyOf = (op) => op.type + ':' + (op.id ?? op.unit ?? op.item ?? op.shrine ?? '');

// What a press that moves `cost` gold is worth to hands that have to move `flow` gold a press to keep up with the
// money: all of it when it carries that much, else its part. Cheap orders stop paying once gold comes faster than hands.
export const pressWorth = (cost, flow) => (cost >= flow ? 1 : cost / flow);

export class BotHands {
  // command: gives the order (the bot's cmd()); level: a key of HANDS.
  constructor(match, level, seed, command) {
    this.m = match; this.cfg = HANDS[level] || HANDS.normal; this.command = command;
    this.rng = mulberry32((Math.imul(seed >>> 0, 1597334677) ^ 0x5bd1e995) >>> 0);
    this.last = -1e9; this.key = null; this.k = 1;   // the last press: when, what, and how long its gap is (of the average)
    this.from = -1e9;                                // no press before this (a reaction)
    this.times = [];                                 // the last `max` presses
    this.next = null;                                // the press it has decided on and is moving to
  }
  jitter() { return 1 - JITTER + 2 * JITTER * this.rng(); }
  // The earliest time the hands can press `key`.
  at(key) {
    const c = this.cfg, t = this.last + (key === this.key ? c.same : c.other) * this.k;
    return Math.max(t, this.from, this.times.length >= c.max ? this.times[0] + SECOND : t);
  }
  // Something the bot waited for has begun: no order before it has had time to see it. What it was about to do is off.
  notice() { this.from = Math.max(this.from, this.m.time + this.cfg.react * this.jitter()); this.next = null; }
  // Call every tick while there may be something to do: at most one order. False when `decide` had nothing (ask again
  // once something has changed), true while the hands are busy or have just pressed.
  tick(decide) {
    const now = this.m.time;
    if (!this.next) {
      if (now + EPS < this.at(this.key)) return true;   // not even the same press again yet
      this.next = this.ask(decide);
      if (!this.next) return false;
    }
    if (now + EPS < this.at(this.next.key)) return true;
    if (this.next.ok && !this.next.ok()) {   // it changed meanwhile: something else, if the hands can already do that
      this.next = this.ask(decide);
      if (!this.next) return false;
      if (now + EPS < this.at(this.next.key)) return true;
    }
    const n = this.next;
    this.next = null;
    this.last = now; this.key = n.key; this.k = this.jitter();
    this.times.push(now); if (this.times.length > this.cfg.max) this.times.shift();
    const r = this.command(n.op);
    if (n.done) n.done(r);
    return true;
  }
  ask(decide) { const n = decide(); if (n && n.key === undefined) n.key = keyOf(n.op); return n || null; }
}
