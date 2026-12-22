// The maps the menu offers, chosen by their pictures (the map picker in src/client/screens.js). A preview is our own
// picture of the map's layout, 2:1: classic.jpg and ltw.jpg are drawn by the game's renderers (node
// tools/make_map_previews.mjs), ttw.jpg and gemtd.jpg come from the map research (docs/maps-research.md). A map with no
// modes is not playable yet: its card is locked and starts nothing. The paths are written out in full so that
// tools/publish.mjs, which copies every assets/... path a module names, publishes the pictures.
import { BUILD } from '../assets.js?v=81e39cbc57a8';
import { GEMTD_RULES, GEMTD_FIELDS } from '../data/gemtd.js?v=81e39cbc57a8';
import { TTW_RULES, TTW_START } from '../data/ttw.js?v=81e39cbc57a8';

const GEMS = GEMTD_RULES.gemsPerRound, LEVELS = GEMTD_RULES.finalLevel, CHECKPOINTS = GEMTD_FIELDS[0].checkpoints.length;

const V = BUILD || String(Date.now());   // as src/assets.js versions the art: the build's stamp, or a fresh load

// modes: the ways to play a map, in the order its screen offers them (id: what src/main.js starts). Tropical Tower
// Wars and Gem TD play by their own rules (src/client/ttw.js, src/client/gemtd.js); their old Line Tower Wars layouts
// are kept for the headless tools only.
// maxPlayers: the seats the map has (vs Computer offers that many minus one bots, a lobby that many seats).
export const MAPS = [
  { id: 'classic', name: 'Classic', players: '1 player', preview: 'assets/maps/classic.jpg',
    about: 'One road from the demon portal to your castle, and 28 levels of creeps. Build beside the road, upgrade, and hold the gate.',
    modes: [{ id: 'classic', name: 'Classic Defense', text: 'One road and 28 levels of creeps. Build, upgrade and hold the castle.' }] },
  { id: 'ltw', name: 'Line Tower Wars', players: '2 to 8 players', maxPlayers: 8, preview: 'assets/maps/ltw.jpg',
    about: 'Every player holds a lane and mazes it with towers. Creeps you send go to the next player, and a creep that gets through steals a life for you.',
    modes: [
      { id: 'computer', name: 'vs Computer', text: 'Against 1 to 7 computer players, easy to insane. Maze your lane, send creeps, steal lives.' },
      { id: 'players', name: 'vs Players', text: 'Online with 2 to 8 players. Host a game and send the invite link; empty seats can be computers.' },
    ] },
  { id: 'ttw', name: 'Tropical Tower Wars', players: '1 to 6 players', maxPlayers: 6, preview: 'assets/maps/ttw.jpg',
    about: `Two teams of three on the two halves of a tropical island, ${TTW_START.lives} lives each. Pick a race, build its towers in your area, and send creeps from your shrines to the other half: every creep that boards a team's ship costs it a life.`,
    // Tropical Tower Wars' own rules (src/ttw/match.js, docs/SPEC-ttw.md; the client src/client/ttw.js, Phase 10); vs
    // Players: the host's browser runs the TtwMatch (src/net/host.js with src/net/ttw.js, Phase 11).
    modes: [
      { id: 'computer', name: 'vs Computer', text: `Your team against the computer: up to 5 computer players, easy to insane, on the two teams. A round every ${TTW_RULES.round.every} seconds.` },
      { id: 'players', name: 'vs Players', text: 'Online with 2 to 6 players on the two teams. Host a game and send the invite link; empty seats can be computers.' },
      { id: 'practice', name: 'Practice', text: 'Training: your half alone, your sends come to you, the training shrines open.' },
    ] },
  { id: 'gemtd', name: 'Gem TD', players: '1 to 8 players', maxPlayers: 8, preview: 'assets/maps/gemtd.jpg',
    about: `Each player has a field of their own. Every round you place ${GEMS} random gems, keep one (or combine them into a better one) and the rest become rocks of your maze; then the level walks from the spawn past ${CHECKPOINTS} checkpoints to the exit. Survive the ${LEVELS} levels, and rank by how far you get.`,
    // Gem TD's own rules (src/gemtd/match.js, docs/SPEC-gemtd.md); vs Players: the host's browser runs the GemMatch
    // (src/net/host.js with src/net/gem.js, docs/PLAN-maps.md Phase 6).
    modes: [
      { id: 'computer', name: 'vs Computer', text: 'Race 1 to 7 computer players, each on a field of their own, easy to insane. Highest level wins.' },
      { id: 'players', name: 'vs Players', text: 'Online with 2 to 8 players, each on a field of their own. Host a game and send the invite link; empty seats can be computers.' },
      { id: 'practice', name: 'Practice', text: `Your field alone: the ${LEVELS} levels at your own pace (pause and speed up as you like).` },
    ] },
];
export const MAP = Object.fromEntries(MAPS.map((m) => [m.id, m]));
export const playable = (m) => m.modes.length > 0;
// The Line Tower Wars maps (the lane map and its island layout): the same rules, vs Computer and vs Players. (An invite
// that names another map falls back to the lane map.)
export const LTW_MAPS = ['ltw', 'ttw'];
export const mapOf = (id) => MAP[LTW_MAPS.includes(id) ? id : 'ltw'];
// The maps vs Players hosts: the lane map, and Gem TD and Tropical Tower Wars by their own rules (lobby option rules:
// 'gemtd', 'ttw').
export const ONLINE_MAPS = ['ltw', 'gemtd', 'ttw'];
export const onlineMapOf = (id) => MAP[ONLINE_MAPS.includes(id) ? id : 'ltw'];
// The lobby options a vs Players game on map `id` is hosted with.
export const onlineOptions = (id) => (id === 'gemtd' || id === 'ttw' ? { map: id, rules: id } : { map: id });
// What a player defends on the map: a lane, an area of the island, a Gem TD field.
export const areaWord = (id) => ({ ttw: 'area', gemtd: 'field' })[id] || 'lane';
export const previewUrl = (m) => `${m.preview}?v=${V}`;

// The pictures start loading with the page (beside the art), so the picker shows them at once.
if (typeof Image === 'function') for (const m of MAPS) new Image().src = previewUrl(m);
