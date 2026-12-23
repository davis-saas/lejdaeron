// What every match has, whatever map it plays (docs/PLAN-maps.md, principle 2): the fixed 1/60 s clock and step/run,
// the seeded random generator, the build phase's clock, the players and the ring of occupied slots, leaving and
// rejoining, the phase and winner, and the match event stream. A mode's match (LtwMatch in src/match.js; Gem TD and
// Tropical Tower Wars later) extends it and supplies tick(), its commands and its rules.
//
// Deterministic: a fixed 1/60 s step and one seeded random generator (injectable) drive everything, so the same seed and
// the same commands replay the same match.
import { mulberry32 } from './rng.js?v=699a447cb7ee';

export const TPS = 60;                 // fixed ticks per second
export const STEP = 1 / TPS;
export const MAX_STEP = 0.25;          // seconds of ticks one step(dt) call may run; a longer dt drops the rest
export const ticksOf = (seconds) => Math.round(seconds * TPS);

export class MatchBase {
  // seed: the match's seed; rng: an injected generator (else mulberry32(seed)); prep: seconds of build phase (0: none).
  constructor({ seed = 1, rng = null, prep = 0 } = {}) {
    this.seed = seed;
    this.prepTicks = ticksOf(prep);       // the map's clock starts when the build phase ends
    this.rng = rng || mulberry32(seed);
    this.ticks = 0; this.time = 0; this.acc = 0;
    this.events = [];
    this.players = {};
    this.ring = [];                       // occupied slots in slot order
    this.winner = null; this.phase = this.prepTicks > 0 ? 'prep' : 'playing'; this.overAt = null;
  }

  // ---------- queries ----------
  // The map's clock: seconds since the build phase ended (negative during it). Every map timer counts on it.
  get playTime() { return (this.ticks - this.prepTicks) / TPS; }
  get prepLeft() { return Math.max(0, this.prepTicks - this.ticks) / TPS; }
  // The player in `slot`, or null. Slots are integers: '3' (a DOM dataset value, a JSON key) or 'toString' is not a slot,
  // because every ring check compares slots with ===.
  player(slot) { return Number.isInteger(slot) && Object.hasOwn(this.players, slot) ? this.players[slot] : null; }
  alivePlayers() { return this.ring.filter(s => this.players[s].alive); }

  // ---------- leaving ----------
  // A player leaves: removed by the mode once `grace` seconds have passed (0 offline, 60 online; the host decides).
  leave(slot, { grace = 0 } = {}) {
    const p = this.player(slot);
    if (!p || p.left || !p.alive) return false;
    p.left = true; p.leftAt = this.ticks; p.graceTicks = typeof grace === 'number' && grace > 0 && grace < Infinity ? ticksOf(grace) : 0;
    this.emit({ type: 'left', slot });
    return true;
  }
  // Back inside the grace (online only, an adaptation): the mode's rejoined(slot) puts the player's ground back in play.
  rejoin(slot) {
    const p = this.player(slot);
    if (!p || !p.left || !p.alive || p.kicked) return false;
    p.left = false; p.leftAt = null;
    this.rejoined(slot);
    this.emit({ type: 'rejoined', slot });
    return true;
  }
  rejoined(slot) {}

  // ---------- events ----------
  emit(e) { e.t = this.time; this.events.push(e); }
  // A map message to one slot (null: everyone). `duration` is the seconds the map shows a timed text for.
  message(to, text, duration) { const e = { type: 'message', to, text }; if (duration !== undefined) e.duration = duration; this.emit(e); }
  clearEvents() { this.events.length = 0; }

  // ---------- simulation ----------
  // Runs the fixed ticks that dt covers. A bad dt (NaN, negative, Infinity) is ignored, and one call runs at most
  // MAX_STEP seconds of ticks: the rest is dropped, so a long pause (a background tab) never freezes the page.
  step(dt = STEP) {
    if (this.phase === 'over' || typeof dt !== 'number' || !(dt >= 0) || dt === Infinity) return 0;
    this.acc = Math.min(this.acc + dt, MAX_STEP);
    let n = 0;
    while (this.acc >= STEP - 1e-9 && this.phase !== 'over') { this.acc -= STEP; this.tick(); n++; }
    return n;
  }
  run(seconds) { const n = ticksOf(seconds); for (let i = 0; i < n && this.phase !== 'over'; i++) this.tick(); }
  // One fixed tick: the mode's. The base only moves the clock.
  tick() { this.ticks++; this.time = this.ticks / TPS; }
  // A decided match ends once its delay (overAt) has run out: phase 'over' and an 'over' event.
  endIfDue() { if (this.overAt !== null && this.ticks >= this.overAt) { this.phase = 'over'; this.emit({ type: 'over', winner: this.winner }); } }
}
