// Tropical Tower Wars trading and shared control (docs/PLAN-maps.md, Phase 9; docs/SPEC-ttw.md section 12): the chat
// commands -givegold / -gg, -givelumber / -gl, -share, -unshare, -shareall, -unshareall, and training mode's -gold.
// Functions of a TtwMatch `m`; TtwMatch.chat calls them with the chat line as typed. The map's triggers read the
// owner of the speaker's first selected unit: a chat op carries it as `select` (the owner's slot, 1-6 a player, 7-12 a
// creep player, 0 a neutral unit; absent: nothing selected).
//
// What a granted control allows here: the controller may give the owner's commands (op.as = owner's slot: build,
// upgrade, sell, cancel, send, upgradeShrine, research, vault, moveBuilder), paid by the owner as WC3's shared units are.
import { TTW_MAP } from '../data/ttw.js?v=699a447cb7ee';

const CREEP_SLOTS = (s) => s >= 7 && s <= 12;
const nameOf = (m, s) => (m.players[s] ? m.players[s].name : s >= 1 && s <= 6 ? TTW_MAP.players[s - 1].color : 'Neutral');
// InitCustomTeams (war3map.j 22264-22337): each team's allies are its three players and its three creep players
// (ids 6-8 team 1, 9-11 team 2); neutral (0) is no one's ally.
const teamOf = (s) => (s >= 1 && s <= 6 ? TTW_MAP.players[s - 1].team : CREEP_SLOTS(s) ? TTW_MAP.creepOwners[s - 1].team : 0);
const ally = (m, a, b) => teamOf(b) !== 0 && teamOf(a) === teamOf(b);
// WC3's S2I: an optional sign and the leading digits, else 0.
const s2i = (t) => { const k = /^[-+]?\d+/.exec(t); return k ? parseInt(k[0], 10) : 0; };

// The trading and sharing commands of one chat line; null when the line is none of them.
export function tradeChat(m, slot, text, select) {
  let out = null;
  // the two registrations of each give trigger are substring events: a line holding both fires it twice
  for (const [what, long, short] of [['gold', '-givegold ', '-gg '], ['lumber', '-givelumber ', '-gl ']]) {
    const fires = (text.includes(long) ? 1 : 0) + (text.includes(short) ? 1 : 0);
    for (let k = 0; k < fires; k++) out = give(m, slot, text, select, what, long, short) || out;
  }
  if (out) return out;
  if (text === '-share') return share(m, slot, select, true);
  if (text === '-unshare') return share(m, slot, select, false);
  if (text === '-shareall' || text === '-unshareall') {
    const on = text === '-shareall', p = m.players[slot];
    for (const x of TTW_MAP.teams[p.team].players) {
      const s = x + 1;
      if (s === slot) continue;
      setControl(m, slot, s, on);
      m.message(slot, on ? `You have granted control of your units to ${nameOf(m, s)}.` : `You have taken control of your units from ${nameOf(m, s)}.`);
    }
    return { ok: true, why: null };
  }
  if (m.training && text.includes('-gold')) {
    // Training mode's -gold (war3map.j 14320-14330): the amount after "-gold ", 0 or none gives 500
    const n = s2i(text.slice(6));
    m.players[slot].gold = m.capGold(m.players[slot].gold + (n === 0 ? 500 : n));
    return { ok: true, why: null };
  }
  return null;
}

// Trig_givegold_Actions / Trig_givelumber_Actions (war3map.j 15214-15395).
function give(m, slot, text, select, what, long, short) {
  if (m.hasMode('nt')) return { ok: false, why: 'No trade.' };
  let n = 0, detect = false;
  if (text.startsWith(long)) { n = s2i(text.slice(long.length)); detect = true; }
  if (text.startsWith(short)) { n = s2i(text.slice(short.length)); detect = true; }
  if (!detect) return null;
  const say = (line) => { m.message(slot, line); return { ok: false, why: line }; };
  if (select === undefined || select === null) return say('You must select a unit.');
  if (select === slot) return say(`You cannot give ${what} to yourself.`);
  if (CREEP_SLOTS(select)) return say(`You cannot give ${what} to this player.`);
  if (!ally(m, slot, select)) return say(`You cannot give ${what} to an enemy player.`);
  if (n <= 0) return say(`You cannot give a negative value of ${what}.`);
  const p = m.players[slot];
  if (n > p[what]) { n = p[what]; m.message(slot, `Insufficient ${what}, capping the given ${what} to all that you have.`); }
  p[what] -= n;
  const q = m.players[select];
  if (q) q[what] = what === 'gold' ? m.capGold(q[what] + n) : q[what] + n;   // an empty slot's share is lost
  m.message(slot, `You have given ${n} ${what} to ${nameOf(m, select)}.`);
  if (q) m.message(select, `${p.name} has given you ${n} ${what}.`);
  m.emit({ type: 'give', slot, to: select, what, amount: n });
  return { ok: true, why: null, amount: n };
}

// Trig_Share_Actions / Trig_UnShare_Actions (war3map.j 15686-15760): the checks in the map's order (an ally test
// before the creep players', so the other team's creep owner gets the enemy line and your own team's the creep line).
function share(m, slot, select, on) {
  const say = (line) => { m.message(slot, line); return { ok: false, why: line }; };
  if (select === undefined || select === null) return say('You must select a unit.');
  if (select === slot) return say(on ? 'You already have full control.' : 'You cannot lose control of your own units.');
  if (!ally(m, slot, select)) return say(on ? 'You cannot grant control of your units to an enemy player.' : 'You cannot target an enemy player.');
  if (CREEP_SLOTS(select)) return say(on ? 'You cannot grant control of your units to this player.' : 'This player does not have control of your units.');
  setControl(m, slot, select, on);
  m.message(slot, on ? `You have granted control of your units to ${nameOf(m, select)}.` : `You have taken control of your units from ${nameOf(m, select)}.`);
  return { ok: true, why: null };
}
// Whether `by` controls `owner`'s units.
export function setControl(m, owner, by, on) {
  const p = m.players[owner];
  if (!p) return;
  if (on) p.control.add(by); else p.control.delete(by);
}
