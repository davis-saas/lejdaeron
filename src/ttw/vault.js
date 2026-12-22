// The Tropical Vault's spells and the builders' Expose Weakness (docs/PLAN-maps.md, Phase 9; docs/SPEC-ttw.md section
// 13). Functions of a TtwMatch `m`; TtwMatch calls them. Every number comes from the generated data: the vault's
// abilities (src/data/ttw_races.js TTW_ABILITIES: cooldowns, durations, the Arctic Torrent clap, the Midnight Serenity
// bash) and the script's facts (src/data/ttw.js TTW_RULES.vault: the torrent's path, the sweep's rects, the serenity's
// targets).
//
//   m.command(slot, { type: 'vault', spell: 'reveal' | 'rain' | 'torrent' | 'serenity' | 'sweep' })
//   m.command(slot, { type: 'moveBuilder', c, r })      the builder walks to an island tile (Expose Weakness centres on it)
//
// Reveal (A03W): the whole map seen for its duration (state only: m.revealUntil[team]); gone with -fs.
// Rain of Heaven (A077): the team's towers deal Roa1 more damage for its duration (buff B00Y; Roa1 is read from the
// tooltip, assumed: the base Roar's stock value is not in the data).
// Arctic Torrent (A08E): two walls walk the caster team's river from its ends toward the middle, 27 steps of 100 every
// 0.1 s; at each step each casts A08G (Thunder Clap: the creeps within its area slowed by Htc3 for its duration, not
// magic-immune ones; its 0.01 damage is left out).
// Midnight Serenity (A08H): every allied tower in the team's half (not a population building) gets the A08F bash for 25 s.
// Sweeping Wave (A080): every creep in the team's sweep rect dies, no bounty; the whole team's sweeps go on cooldown.
// Expose Weakness (R0EW at the vault): the builder's aura A0EW: the creeps within its area regenerate Uau2 (-500000) a
// second; with TTW's regeneration floor (src/field_rules.js) they drop to 1 life, never die of it.
import { TTW_RULES, TTW_MAP, TTW_RECTS } from '../data/ttw.js?v=435e1b9c1d03';
import { TTW_ABILITIES as RA, TTW_RESEARCHES } from '../data/ttw_races.js?v=435e1b9c1d03';
import { ticksOf } from '../match_base.js?v=435e1b9c1d03';
import * as X from '../field_mods.js?v=435e1b9c1d03';
import { TILE } from '../field.js?v=435e1b9c1d03';

const V = TTW_RULES.vault, R = TTW_RULES;
const at1 = (id, k) => { const a = RA[id]; if (!a || !a.data[k]) throw new Error('vault: ' + id + ' lacks ' + k); return a.data[k][0]; };
const clap = V.arcticTorrent.casts, bash = RA[V.midnightSerenity.gives].data.spb1[0];
export const VAULT = Object.freeze({
  reveal: { ability: 'A03W', cooldown: at1('A03W', 'acdn'), dur: at1('A03W', 'adur') },
  rain: { ability: 'A077', cooldown: at1('A077', 'acdn'), dur: at1('A077', 'adur'), buff: at1('A077', 'abuf'), dmgPct: at1('A077', 'Roa1') },
  torrent: { ability: V.arcticTorrent.ability, cooldown: at1(V.arcticTorrent.ability, 'acdn'), area: at1(clap, 'aare'), move: -at1(clap, 'Htc3'),
    dur: at1(clap, 'adur'), buff: at1(clap, 'abuf') },
  serenity: { ability: V.midnightSerenity.ability, cooldown: at1(V.midnightSerenity.ability, 'acdn'), dur: V.midnightSerenity.duration,
    chance: at1(bash, 'Hbh1'), stun: at1(bash, 'adur') },
  sweep: { ability: V.sweepingWave.ability, cooldown: at1(V.sweepingWave.ability, 'acdn') },
});
// The values the vault reads that the data marks assumed (docs/SPEC-ttw.md 17b).
export const VAULT_ASSUMED = Object.freeze((RA.A077.assumed || []).map(a => ({ unit: 'h019', what: 'ability A077 ' + a.field, value: a.value, from: a.from, assumed: true })));
const EXPOSE = (() => {
  const rs = Object.values(TTW_RESEARCHES).find(q => q.id === 'R0EW');
  const ab = Object.values(RA).find(a => (a.requires || []).includes(rs.id) && a.base === 'AUau');
  return Object.freeze({ research: rs.id, ability: ab.id, area: ab.data.aare[0], regen: ab.data.Uau2[0], move: ab.data.Uau1[0], buff: ab.data.abuf[0] });
})();
export { EXPOSE };

const inBox = (b, wx, wy) => wx >= b[0] && wx <= b[2] && wy >= b[1] && wy <= b[3];
const fail = (why) => ({ ok: false, why });

// A vault spell of slot's player.
export function cast(m, slot, spell) {
  const p = m.players[slot], S = VAULT[spell];
  if (!S || !Object.hasOwn(VAULT, spell)) return fail('No such spell.');
  if (spell === 'reveal' && m.hasMode('fs')) return fail('No such spell.');   // -fs removes Reveal from every vault
  if (m.time + 1e-9 < p.vault[spell]) return fail('The spell is not ready yet.');
  p.vault[spell] = m.time + S.cooldown;
  const team = p.team, f = m.fields[team];
  if (spell === 'reveal') m.revealUntil[team] = Math.max(m.revealUntil[team], m.time + S.dur);
  else if (spell === 'rain') {
    // every allied structure (atar friend, structure; area 99999): the towers of the caster's half
    for (const t of f.towers) if (!t.removed) X.applyBuff(f, t, S.buff, { level: 1, until: m.time + S.dur, dmgPct: S.dmgPct });
  } else if (spell === 'torrent') {
    const A = V.arcticTorrent;
    m.torrents.push({ f, slot, xl: A.from[0], xr: A.from[1], y: A.y[team], n: 0, at: m.ticks + ticksOf(A.every) });
  } else if (spell === 'serenity') {
    const box = TTW_RECTS[V.midnightSerenity.rect[team]];
    for (const t of f.towers) {
      if (t.removed || t.def.population) continue;
      const [wx, wy] = f.worldOf(t.x, t.y);
      if (!inBox(box, wx, wy)) continue;
      // s__MidnightSerenity_create (war3map.j 21999-22020): every cast adds A08I and starts its own 25 s timer that
      // removes it, whether or not the tower had it. UnitAddAbility on a tower that has it already does nothing, so a
      // second cast inside the 25 s does not extend it; and a cast after the bash ended lasts only until the next
      // pending removal (casts at 0, 10 and 30: the third ends at 35, by the timer of the second). `off`: the removals
      // still pending.
      const off = t.serenity ? t.serenity.off.filter(x => x > m.time) : [];
      off.push(m.time + S.dur);
      const until = t.serenity && t.serenity.until > m.time ? t.serenity.until : off[0];
      t.serenity = { chance: S.chance, stun: S.stun, until, off };
    }
  } else if (spell === 'sweep') sweep(m, p);
  m.emit({ type: 'vault', slot, spell, team });
  return { ok: true, why: null };
}

// SweepingWave_run: the creeps (BOOLEXPR_CREEP: alive, not invulnerable, not the spiderling) in the rect killed with no
// bounty (their death functions run: a Storm Mage still leaves its spiderlings), the line to everyone, and every allied
// vault casts it too (the team cooldown).
function sweep(m, p) {
  const team = p.team, box = TTW_RECTS[V.sweepingWave.rect[team]];
  let count = 0, gold = 0;
  for (const t of [1, 2]) {
    const f = m.fields[t];
    for (const c of f.creeps) {
      if (c.dead || c.def.kind === 'spawned' || c.invulnUntil > f.time) continue;
      const [wx, wy] = f.worldOf(c.x, c.y);
      if (!inBox(box, wx, wy)) continue;
      count++;
      gold += Math.trunc((c.def.income + R.bounty.defaults.bonus) * R.bounty.defaults.factor);
      c.dead = true; c.killer = null; c.swept = true;
    }
    f.collect();
  }
  m.message(null, `${TTW_MAP.teams[team].name} just swept the spawning area, killing ${count} creeps worth a total of ${gold} gold! Next sweep will be avaliable at round ${m.round + V.sweepingWave.nextAfterRounds}.`);
  for (const s of m.ring) { const q = m.players[s]; if (q.team === team && !q.gone) q.vault.sweep = Math.max(q.vault.sweep, m.time + VAULT.sweep.cooldown); }
}

// The Arctic Torrents under way: each step's two claps, then the walls move.
export function tickTorrents(m) {
  if (!m.torrents.length) return;
  const A = V.arcticTorrent, S = VAULT.torrent;
  for (const w of m.torrents) {
    while (w.n < A.steps && m.ticks >= w.at) {
      for (const x of [w.xl, w.xr]) clapAt(w.f, x, w.y, S);
      w.xl += A.step; w.xr -= A.step; w.n++;
      w.at += ticksOf(A.every);
    }
  }
  m.torrents = m.torrents.filter(w => w.n < A.steps);
}
function clapAt(f, wx, wy, S) {
  const [lx, ly] = f.localOfWorld(wx, wy), r = S.area / TILE;
  for (const c of f.creeps) {
    if (c.dead || c.def.magicImmune || Math.hypot(c.x - lx, c.y - ly) > r) continue;
    X.applyBuff(f, c, S.buff, { level: 1, until: f.time + S.dur, move: S.move });
  }
}

// ---------------------------------------------------------------------------------------------- the builder
// The builders with Expose Weakness in the half of `team`: [{ x, y (world), area, regen, move, buff }].
export function exposers(m, team) {
  const out = [];
  for (const s of m.ring) {
    const p = m.players[s];
    if (p.team !== team || !p.race || p.hidden || p.gone || !(p.techs[EXPOSE.research] > 0)) continue;
    out.push({ x: p.builderAt[0], y: p.builderAt[1], area: EXPOSE.area, regen: EXPOSE.regen, move: EXPOSE.move, buff: EXPOSE.buff });
  }
  return out;
}
// The builder walks to island tile (c, r) of its half: a playing teammate's closed area is refused, entering an
// opened one costs its entry (TtwMatch.enterArea).
export function moveBuilder(m, slot, c, r) {
  const p = m.players[slot];
  if (!p.race || p.hidden) return fail('You have no builder.');
  const f = m.fields[p.team];
  if (!Number.isInteger(c) || !Number.isInteger(r)) return fail("Can't go there.");
  const [lc, lr] = f.localOf(c, r);
  if (!f.inside(lc, lr) || f.wall[f.index(lc, lr)]) return fail("Can't go there.");
  const area = f.areaOfTile(lc, lr);
  if (area >= 0 && area !== p.area && !m.areaOpen(area)) return fail('Entering this territory is not enabled!');
  if (area >= 0) m.enterArea(p, area);
  p.builderAt = f.worldOf(lc + 0.5, lr + 0.5);
  return { ok: true, why: null };
}
export const startOf = (slot) => TTW_MAP.players[slot - 1].start.slice();
