// The maps the menu offers, chosen by their pictures (the map picker in src/client/screens.js). A preview is our own
// picture of the map's layout, 2:1: classic.jpg and ltw.jpg are drawn by the game's renderers (node
// tools/make_map_previews.mjs), ttw.jpg and gemtd.jpg come from the map research (docs/maps-research.md). A map with no
// modes is not playable yet: its card is locked and starts nothing. The paths are written out in full so that
// tools/publish.mjs, which copies every assets/... path a module names, publishes the pictures.
import { BUILD } from '../assets.js?v=fe51ba6c9e09';

const V = BUILD || String(Date.now());   // as src/assets.js versions the art: the build's stamp, or a fresh load

// modes: the ways to play a map, in the order its screen offers them (id: what src/main.js starts). Tropical Tower
// Wars and Gem TD are map layouts of Line Tower Wars (docs/SPEC-ltw.md "Map layouts"): its rules on their ground.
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
  { id: 'ttw', name: 'Tropical Tower Wars', players: '2 to 6 players', maxPlayers: 6, preview: 'assets/maps/ttw.jpg',
    about: 'Line Tower Wars on the tropical island: each player holds an area of the island and mazes it with towers. Creeps you send go to the next player, and a creep that gets through steals a life for you.',
    modes: [
      { id: 'computer', name: 'vs Computer', text: 'Against 1 to 5 computer players, easy to insane. Maze your area, send creeps, steal lives.' },
      { id: 'players', name: 'vs Players', text: 'Online with 2 to 6 players. Host a game and send the invite link; empty seats can be computers.' },
    ] },
  { id: 'gemtd', name: 'Gem TD', players: '2 to 8 players', maxPlayers: 8, preview: 'assets/maps/gemtd.jpg',
    about: 'Line Tower Wars on the Gem TD fields: creeps walk from the spawn past seven checkpoints to the exit, and you maze the field between them. Creeps you send go to the next player, and a creep that gets through steals a life for you.',
    // Locked for now (owner's call, 6 Nov 2026): games between strong players never end on its long mazes and slow
    // down late on. Restore these modes once that is solved (docs/SPEC-ltw.md "Map layouts", open decision).
    modes: [], modesLater: [
      { id: 'computer', name: 'vs Computer', text: 'Against 1 to 7 computer players, easy to insane. Maze your field, send creeps, steal lives.' },
      { id: 'players', name: 'vs Players', text: 'Online with 2 to 8 players. Host a game and send the invite link; empty seats can be computers.' },
    ] },
];
export const MAP = Object.fromEntries(MAPS.map((m) => [m.id, m]));
export const playable = (m) => m.modes.length > 0;
// The Line Tower Wars maps (the lane map and the two map layouts): the same rules, vs Computer and vs Players.
export const LTW_MAPS = ['ltw', 'ttw', 'gemtd'];
export const mapOf = (id) => MAP[LTW_MAPS.includes(id) ? id : 'ltw'];
// What a player defends on the map: a lane, an area of the island, a Gem TD field.
export const areaWord = (id) => ({ ttw: 'area', gemtd: 'field' })[id] || 'lane';
export const previewUrl = (m) => `${m.preview}?v=${V}`;

// The pictures start loading with the page (beside the art), so the picker shows them at once.
if (typeof Image === 'function') for (const m of MAPS) new Image().src = previewUrl(m);
