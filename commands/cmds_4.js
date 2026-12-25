'use strict';

/**
 * MODULE 4 — DANGEROUS PETS (43 commands)
 *
 * iKON-BOT v2 Ultra. Pets in iKON City are not decoration, they are assets.
 * Fifteen species of them are genuinely dangerous, they evolve through
 * evolution stones, and an UNSAFE pet can be attacked by anybody who replies
 * `!petfight` to one of its owner's messages.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 * `reply` and `react` are already bound to the current thread, so a command
 * never calls api.sendMessage directly.
 *
 * Every handler is async and internally wrapped in try/catch so a failure is
 * reported to the user instead of escaping into the engine.
 */

const Pet = require('../models/Pet');
const User = require('../models/User');
const Economy = require('../models/Economy');
const Inventory = require('../models/Inventory');
const Group = require('../models/Group');
const config = require('../config');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
const profile = require('../bot/profile');
const pb = require('../bot/petbattler');
const { fmt } = require('../bot/helpers');
const userTarget = require('../bot/target');
const rarity = require('../bot/content');
const xp = require('../bot/xp');
const world = require('../bot/world');
const petCleanup = require('../bot/petCleanup');
const cards = require('../bot/cards');

const CASH = 'K-Cash';
const ULTRA = 'iKON-BOT v2 Ultra';

// ───────────────────────────────────────────────────────────
// THE 50 DANGEROUS PETS
// ───────────────────────────────────────────────────────────
// Fifty, across seven rarities from common to divine. Prices are post-10x, so a
// divine pet costs about what two years of farming earns — they are meant to be
// something you are still chasing when you max out, not something you buy on
// day two.
//
// `level` is a hard gate, not flavour: Aurelith is unreachable until Level 85,
// so money alone cannot shortcut progression. `rarity` is stated per row rather
// than derived from position, so growing this table cannot change what any
// other table means (see bot/content.js).
// ───────────────────────────────────────────────────────────
const DANGEROUS_PETS = [
  // ── COMMON (7) ─────────────────────────────────────────────
  { id: 'ratking', name: 'Sewer Rat King', emoji: '🐀', rarity: 'common', price: 25000, power: 120, level: 1, lore: 'Crowned by a flooded drain. Still wears the bottle.' },
  { id: 'gutterhound', name: 'Gutter Hound', emoji: '🐕', rarity: 'common', price: 30000, power: 140, level: 1, lore: 'Finds everything. Returns most of it.' },
  { id: 'alleycat', name: 'Alley Cat', emoji: '🐈', rarity: 'common', price: 32000, power: 150, level: 1, lore: 'Nine lives is marketing. It has one and it is fine.' },
  { id: 'trashgoose', name: 'Trash Goose', emoji: '🪿', rarity: 'common', price: 35000, power: 160, level: 1, lore: 'Steals your lunch and your dignity, in that order.' },
  { id: 'straycat', name: 'Stray', emoji: '🐈‍⬛', rarity: 'common', price: 38000, power: 175, level: 1, lore: 'Appears only when the shop is open. Suspicious.' },
  { id: 'feralhound', name: 'Feral Hound', emoji: '🐺', rarity: 'common', price: 42000, power: 190, level: 1, lore: 'Was somebody\'s dog. Decided otherwise.' },
  { id: 'pigeonlord', name: 'Pigeon Lord', emoji: '🐦', rarity: 'common', price: 45000, power: 200, level: 1, lore: 'Runs the roofline. Taxes everyone for passage.' },
  // ── UNCOMMON (7) ───────────────────────────────────────────
  { id: 'voidreaver', name: 'Voidreaver', emoji: '🕳️', rarity: 'uncommon', price: 60000, power: 260, level: 5, lore: 'Devours souls mid-sentence. Owners report tinnitus.' },
  { id: 'bloodfang', name: 'Bloodfang Alpha', emoji: '🐺', rarity: 'uncommon', price: 75000, power: 300, level: 5, lore: 'The werewolf king. Pays for his dinner in wolf.' },
  { id: 'obsidian', name: 'Obsidian Golem', emoji: '🗿', rarity: 'uncommon', price: 85000, power: 340, level: 6, lore: 'Unbreakable. Loosely tested with a hammer.' },
  { id: 'cinderhound', name: 'Cinder Hound', emoji: '🐕‍🦺', rarity: 'uncommon', price: 95000, power: 370, level: 6, lore: 'Its bark smoulders. The yard needs repainting.' },
  { id: 'frostmoth', name: 'Frostmoth', emoji: '🦋', rarity: 'uncommon', price: 105000, power: 400, level: 8, lore: 'Wings freeze on contact. Nobody has touched one twice.' },
  { id: 'brassbeetle', name: 'Brass Beetle', emoji: '🪲', rarity: 'uncommon', price: 115000, power: 430, level: 8, lore: 'Salvages copper from anything. Including walls.' },
  { id: 'swampwyrm', name: 'Swamp Wyrm', emoji: '🐍', rarity: 'uncommon', price: 125000, power: 460, level: 10, lore: 'Dredge the canal for coins. Do not dredge for it.' },
  // ── RARE (7) ──────────────────────────────────────────────
  { id: 'necrotitan', name: 'NecroTitan', emoji: '💀', rarity: 'rare', price: 150000, power: 520, level: 12, lore: 'Undead titan. Does not require dental.' },
  { id: 'thunder', name: 'Thunder Serpent', emoji: '🐍', rarity: 'rare', price: 170000, power: 570, level: 12, lore: 'Lightning god in serpent form. Trips the vault alarms.' },
  { id: 'frost', name: 'Frost Leviathan', emoji: '❄️', rarity: 'rare', price: 190000, power: 620, level: 14, lore: 'Freezes the group chat at 3am.' },
  { id: 'venom', name: 'Venom Queen', emoji: '🕷️', rarity: 'rare', price: 210000, power: 670, level: 14, lore: 'Poison empire. Very punctual.' },
  { id: 'emberdrake', name: 'Ember Drake', emoji: '🦎', rarity: 'rare', price: 230000, power: 720, level: 15, lore: 'Banked its own heat. Pays no rent.' },
  { id: 'gravewarden', name: 'Grave Warden', emoji: '⚰️', rarity: 'rare', price: 250000, power: 770, level: 16, lore: 'Counts the mourners. It is always accurate.' },
  { id: 'stormroc', name: 'Storm Roc', emoji: '🦅', rarity: 'rare', price: 270000, power: 820, level: 18, lore: 'Strikes from the ionosphere. Never lands.' },
  // ── EPIC (7) ───────────────────────────────────────────────
  { id: 'infernal', name: 'Infernal Wyrm', emoji: '🐉', rarity: 'epic', price: 320000, power: 920, level: 20, lore: 'Lava dragon. Warms a room to 200 degrees.' },
  { id: 'kraken', name: 'Abyssal Kraken', emoji: '🐙', rarity: 'epic', price: 360000, power: 1000, level: 22, lore: 'Sea terror. Files complaints from the Mariana Trench.' },
  { id: 'doomhowl', name: 'Doomhowl', emoji: '🐺', rarity: 'epic', price: 400000, power: 1080, level: 24, lore: 'Its scream kills. Bring ear protection.' },
  { id: 'nightmare', name: 'Nightmare Hydra', emoji: '🐲', rarity: 'epic', price: 450000, power: 1180, level: 26, lore: 'Five heads. Five bad decisions.' },
  { id: 'soulripper', name: 'Soulripper', emoji: '👻', rarity: 'epic', price: 500000, power: 1280, level: 28, lore: 'Rips XP straight out of the air.' },
  { id: 'shadowlord', name: 'Shadowlord', emoji: '🌑', rarity: 'epic', price: 550000, power: 1380, level: 30, lore: 'Controls shadows. You will not see it coming.' },
  { id: 'chaos', name: 'Chaos Behemoth', emoji: '🌀', rarity: 'epic', price: 600000, power: 1480, level: 32, lore: 'Pure chaos, unlabelled.' },
  // ── LEGENDARY (8) ─────────────────────────────────────────
  { id: 'ashenwarden', name: 'Ashen Warden', emoji: '🗿', rarity: 'legendary', price: 700000, power: 1650, level: 35, lore: 'Stands where a city used to be. Still on shift.' },
  { id: 'dreadnought', name: 'Dreadnought', emoji: '🦑', rarity: 'legendary', price: 780000, power: 1760, level: 38, lore: 'Drinks ships. Has never been full.' },
  { id: 'seraphine', name: 'Seraphine', emoji: '👼', rarity: 'legendary', price: 860000, power: 1870, level: 40, lore: 'Wings of filed paperwork. Every sin is receipted.' },
  { id: 'wyrmarch', name: 'Wyrmarch', emoji: '🦇', rarity: 'legendary', price: 950000, power: 2000, level: 42, lore: 'Two dragons agreeing to share a sky. Neither is happy.' },
  { id: 'nullwyrm', name: 'Null Wyrm', emoji: '🌑', rarity: 'legendary', price: 1050000, power: 2140, level: 45, lore: 'Occupies the space where a dragon should be.' },
  { id: 'oblivion', name: 'Oblivion Stalker', emoji: '🕷️', rarity: 'legendary', price: 1150000, power: 2290, level: 48, lore: 'You will not see it. You will miss it.' },
  { id: 'phoenix', name: 'Ashwing Phoenix', emoji: '🔥', rarity: 'legendary', price: 1250000, power: 2440, level: 50, lore: 'Dies daily. Returns annoyed.' },
  { id: 'worldeater', name: 'Worldeater', emoji: '🌊', rarity: 'legendary', price: 1400000, power: 2650, level: 55, lore: 'Named after the appetite, not the diet.' },
  // ── MYTHIC (6) ────────────────────────────────────────────
  { id: 'astralhunt', name: 'Astral Hunt', emoji: '🌌', rarity: 'mythic', price: 1700000, power: 2950, level: 58, lore: 'Hunts between seconds. You are usually not in one.' },
  { id: 'nullarch', name: 'Null Archbishop', emoji: '⛪', rarity: 'mythic', price: 1900000, power: 3150, level: 62, lore: 'Baptises the void. The void declines.' },
  { id: 'darkmaw', name: 'Darkmaw Leviathan', emoji: '🦈', rarity: 'mythic', price: 2100000, power: 3350, level: 65, lore: 'Has swallowed a harbour. Digesting politely.' },
  { id: 'eclipse', name: 'Eclipse Sovereign', emoji: '🌑', rarity: 'mythic', price: 2400000, power: 3600, level: 70, lore: 'Casts one shadow. It is on your side.' },
  { id: 'voidtitan', name: 'Void Titan', emoji: '🕳️', rarity: 'mythic', price: 2700000, power: 3900, level: 75, lore: 'A god, minus the paperwork.' },
  { id: 'starscourge', name: 'Starscourge', emoji: '💫', rarity: 'mythic', price: 3000000, power: 4200, level: 80, lore: 'A falling star with opinions.' },
  // ── DIVINE (8) ────────────────────────────────────────────
  { id: 'aurelith', name: 'Aurelith, Dawnbeast', emoji: '🌅', rarity: 'divine', price: 4200000, power: 4800, level: 85, lore: 'Its dawn is the only one that counts.' },
  { id: 'kaimira', name: 'Kaimira the Gilded', emoji: '👑', rarity: 'divine', price: 4800000, power: 5200, level: 88, lore: 'Gold-plated judgement. Always in your favour, always late.' },
  { id: 'nyxaris', name: 'Nyxaris the Silent', emoji: '🌙', rarity: 'divine', price: 5400000, power: 5600, level: 90, lore: 'Has no sound. Has never needed one.' },
  { id: 'severnine', name: 'Severn, the Last Wyrm', emoji: '🐲', rarity: 'divine', price: 6000000, power: 6000, level: 92, lore: 'The final dragon. The ledger says there is no next.' },
  { id: 'oblivionprime', name: 'Oblivion Prime', emoji: '🕳️', rarity: 'divine', price: 7000000, power: 6600, level: 95, lore: 'One of one. Finding it is the achievement.' },
  { id: 'godwyrm', name: 'iKON Godwyrm', emoji: '🔥', rarity: 'divine', price: 8000000, power: 7200, level: 97, lore: 'Answered once, to a question nobody asked.' },
  { id: 'worldsbreath', name: "World's Breath", emoji: '🌬️', rarity: 'divine', price: 9500000, power: 8200, level: 99, lore: 'Inhale once and a season is gone.' },
  { id: 'titanprime', name: 'iKON Titan Prime', emoji: '👑', rarity: 'divine', price: 12000000, power: 10000, level: 100, lore: 'FINAL BOSS. Only ONE exists per bot. Owner Aphecks refuses to say where it came from.' },
];

const PET_BY_ID = new Map(DANGEROUS_PETS.map((p) => [p.id, p]));

/** Pets grouped by rarity, bottom to top, for listings and weighted draws. */
const PETS_BY_RARITY = rarity.LADDER.map((r) => ({
  ...r,
  pets: DANGEROUS_PETS.filter((p) => p.rarity === r.key),
}));

/**
 * The bestiary in two parts, cut on a rarity boundary.
 *
 * Messenger truncates a long body, and a player who asked for the bestiary
 * wants the cheap half first — nobody scrolls to divine. So `!petlist` opens
 * part 1 and part 2 arrives only when it is asked for.
 *
 * The cut is chosen, not hardcoded: walk the ladder and take the prefix whose
 * pet count is closest to half the roster (28/22 today, not 25/25 by chopping a
 * tier in half). Every rung therefore lands whole in exactly one part, and
 * adding a rarity later re-balances the halves on its own instead of silently
 * dropping one out of the list.
 *
 * @returns {Array<{n:number, of:number, rungs:object[], pets:object[]}>}
 */
function bestiaryParts() {
  // One rarity per part. `!petlist` shows one rarity and stops, and the
  // footer names the next one — the old layout sent every rarity in the part
  // at once, which is a wall of 50 lines in one chat.
  const filled = PETS_BY_RARITY.filter((g) => g.pets.length);
  return filled.map((rung, i) => ({
    n: i + 1,
    of: filled.length,
    rungs: [rung],
    pets: rung.pets,
  }));
}

/**
 * What `!petlist <arg>` is asking for.
 *
 * Three readings of one argument, and the order matters: a digit is a part, a
 * word is a rarity. Returning a kind instead of a bare string keeps
 * "part 3 of 2" from silently falling through to the "no rarity called 3" path.
 *
 * @param {string} arg raw first argument, already lowercased by the caller
 * @param {number} total how many parts the bestiary was cut into
 * @returns {{kind:'part'|'all'|'rarity'|'bad', n?:number, key?:string}}
 */
function bestiaryAsk(arg, total) {
  const a = String(arg || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!a) return { kind: 'part', n: 1 };
  // `all` is the catalogue spelled out loud, so it means the whole ladder.
  if (/^(all|every|full)$/.test(a)) return { kind: 'all' };
  // The obvious follow-up to a page that ended in "there is more".
  if (/^(next|more|rest)$/.test(a)) return { kind: 'part', n: Math.min(2, total) };
  const digits = a.match(/^(?:part|page|pg|no|number)?\s*(\d{1,2})$/);
  if (digits) {
    const n = Number(digits[1]);
    return n >= 1 && n <= total ? { kind: 'part', n } : { kind: 'bad' };
  }
  return { kind: 'rarity', key: a };
}

/**
 * The level gate on a pet, phrased as something worth reading.
 *
 * Returns null when the hunter is allowed to buy it. The wording matters: this
 * is the reply that tells someone why the thing they can see is not for them
 * yet, so it says what is missing and what it would take, rather than a bare
 * "permission denied".
 *
 * @param {object} userDoc
 * @param {object} spec a DANGEROUS_PETS row
 * @returns {string|null}
 */
function rarityGate(userDoc, spec) {
  const level = Number(userDoc && userDoc.level) || 1;
  const need = Number(spec.level) || 0;
  if (need <= level) return null;
  const r = rarity.get(spec.rarity);
  return `${r.symbol} **${spec.emoji} ${spec.name}** is ${r.label.toLowerCase()}.\n`
    + `🔒 It needs hunter **Level ${need}** — you are **Level ${level}**.\n`
    + `📈 ${num(need - level)} level to go. \`!work\`, \`!hunt\` and \`!farm\` all pay XP.`;
}

// ───────────────────────────────────────────────────────────
// EVOLUTION LADDER — level requirement + the stone it eats
// ───────────────────────────────────────────────────────────
const EVOLUTIONS = [
  // Ten tiers, ascending by level. `stone` is the one item the gate demands;
  // `null` at the top means ascension, which costs nothing but the level.
  { level: 10, stone: 'fire', title: 'Kindled', blurb: 'Your pet catches fire and stops being a normal pet.' },
  { level: 18, stone: 'frost', title: 'Frostbound', blurb: 'It leaves a rug of frost wherever it sits.' },
  { level: 26, stone: 'storm', title: 'Charged', blurb: 'The air in the room rearranges itself around it.' },
  { level: 34, stone: 'inferno', title: 'Infernal', blurb: 'Smoke pours from its fur. The alarm is not worth it.' },
  { level: 42, stone: 'tide', title: 'Drowned', blurb: 'It drinks seawater and looks disappointed in it.' },
  { level: 52, stone: 'titan', title: 'Titanborn', blurb: 'The ground registers a new footprint.' },
  { level: 62, stone: 'serpent', title: 'Coiled', blurb: 'It has grown opinions about where you walk.' },
  { level: 72, stone: 'eclipse', title: 'Eclipsed', blurb: 'The light bends around it rather than onto it.' },
  { level: 85, stone: 'void', title: 'Void-touched', blurb: 'It looks at you slightly to the left of you.' },
  { level: 100, stone: 'ascendant', title: 'iKON Titan', blurb: 'Ascension. There is no tier above this.' },
];

const STONES = {
  fire: { name: 'Fire Stone', emoji: '🔥', price: 5000, rarity: 'common', desc: 'Warm to the touch. Smells like a forge.' },
  frost: { name: 'Frost Stone', emoji: '🧊', price: 9000, rarity: 'common', desc: 'The condensation never quite dries.' },
  storm: { name: 'Storm Stone', emoji: '⚡', price: 14000, rarity: 'uncommon', desc: 'Hums when the weather turns.' },
  inferno: { name: 'Inferno Stone', emoji: '☄️', price: 22000, rarity: 'uncommon', desc: 'Bites. That is the whole product.' },
  tide: { name: 'Tide Stone', emoji: '🌊', price: 34000, rarity: 'uncommon', desc: 'Wet three inches below the surface.' },
  titan: { name: 'Titan Stone', emoji: '🪨', price: 52000, rarity: 'rare', desc: 'Heavier than your last mistake.' },
  serpent: { name: 'Serpent Stone', emoji: '🐍', price: 78000, rarity: 'rare', desc: 'Warm on one face, cold on the other.' },
  eclipse: { name: 'Eclipse Stone', emoji: '🌓', price: 115000, rarity: 'epic', desc: 'Darker on the side nobody looks at.' },
  void: { name: 'Void Stone', emoji: '🌌', price: 180000, rarity: 'epic', desc: 'Cold, black, and slightly quiet.' },
  ascendant: { name: 'Ascendant Stone', emoji: '👑', price: 320000, rarity: 'legendary', desc: 'Found exactly once. Ask no questions.' },
  revive: { name: 'Revive Crystal', emoji: '💠', price: 25000, rarity: 'rare', desc: 'Pulls a dead pet back. Halves the resurrection bill.' },
};

const FOODS = {
  bread:     { name: 'Bread',           emoji: '🍞', price: 50,    fill: 20,  desc: 'Cheap carbs. Fills a little.' },
  rice:      { name: 'Rice',            emoji: '🍚', price: 100,   fill: 30,  desc: 'A warm bowl. Fills a bit.' },
  apple:     { name: 'Apple',           emoji: '🍎', price: 150,   fill: 35,  desc: 'Fresh and crisp.' },
  fish:      { name: 'Fish',            emoji: '🐟', price: 250,   fill: 50,  desc: 'A real meal.' },
  meat:      { name: 'Meat',            emoji: '🥩', price: 400,   fill: 60,  desc: 'Hearty protein.' },
  steak:     { name: 'Steak',           emoji: '🥩', price: 700,   fill: 75,  desc: 'Premium cut.' },
  cake:      { name: 'Cake',            emoji: '🍰', price: 1000,  fill: 85,  desc: 'Sweet and filling.' },
  feast:     { name: 'Feast',           emoji: '🍗', price: 1500,  fill: 95,  desc: 'A full spread.' },
  banquet:   { name: 'Banquet',         emoji: '🍽️', price: 2500,  fill: 100, desc: 'Everything on the table. Fills the bar.' },
  legendary: { name: 'Legendary Meal',  emoji: '✨', price: 5000,  fill: 100, desc: 'The finest food in iKON City. Fills completely.' },
};
const WATER = { name: 'Water', emoji: '💧', price: 100, fill: 100, desc: 'Clean water. Fills thirst completely.' };

/**
 * What an explore run can actually drop, cheapest stone first.
 *
 * This used to be a hand-written `pick(['fire', 'fire', 'inferno', ...])` next to
 * the zone roll — a second list of stones that quietly fell behind STONES. Deriving
 * it means a new stone is findable the moment it is added to the shop.
 */
const EXPLORE_STONES = Object.keys(STONES)
  .filter((id) => id !== 'revive')
  .sort((a, b) => STONES[a].price - STONES[b].price);

/** Draw a stone, skewed cheap so the top of the ladder stays a story. */
function rollStone() {
  const weights = EXPLORE_STONES.map((_, i) => Math.max(1, EXPLORE_STONES.length - i));
  let roll = Math.random() * weights.reduce((n, w) => n + w, 0);
  for (let i = 0; i < weights.length; i += 1) {
    roll -= weights[i];
    if (roll <= 0) return EXPLORE_STONES[i];
  }
  return EXPLORE_STONES[0];
}

// ───────────────────────────────────────────────────────────
// EXPLORE ZONES — all of them want your pet dead
// ───────────────────────────────────────────────────────────
const ZONES = [
  // Twenty. Ordered mild to nasty, because `!petexplore` draws from the whole
  // list and the "deepest zones" hint finds the highest stone rate by walking
  // it — an unsorted table would advertise the Abyss Sea as the gentle one.
  { name: 'Meadow Road', emoji: '🌿', danger: 4, stones: 0.05 },
  { name: 'Shadow Forest', emoji: '🌲', danger: 8, stones: 0.07 },
  { name: 'Quarry Steps', emoji: '⛰️', danger: 10, stones: 0.08 },
  { name: 'Sunken Docks', emoji: '🚢', danger: 13, stones: 0.09 },
  { name: 'Frozen Wasteland', emoji: '🏔️', danger: 16, stones: 0.10 },
  { name: 'Lava Pits', emoji: '🌋', danger: 20, stones: 0.10 },
  { name: 'Ashen Barrens', emoji: '⛱️', danger: 23, stones: 0.11 },
  { name: 'Abyss Sea', emoji: '🌊', danger: 26, stones: 0.12 },
  { name: 'Fungal Hollow', emoji: '🍄', danger: 29, stones: 0.12 },
  { name: 'Bonespan Canyon', emoji: '🦸', danger: 31, stones: 0.13 },
  { name: 'Hollow Spire', emoji: '🗼', danger: 33, stones: 0.13 },
  { name: 'Chimera Roost', emoji: '🦩', danger: 35, stones: 0.14 },
  { name: 'Glass Wastes', emoji: '🪩', danger: 37, stones: 0.14 },
  { name: 'Obsidian Reach', emoji: '⛏', danger: 39, stones: 0.15 },
  { name: 'Widow Gate', emoji: '💀', danger: 41, stones: 0.15 },
  { name: 'The Ledger', emoji: '💳', danger: 43, stones: 0.16 },
  { name: 'Ember Court', emoji: '🔥', danger: 45, stones: 0.16 },
  { name: 'Hush Line', emoji: '🕇', danger: 47, stones: 0.17 },
  { name: 'Titan Trench', emoji: '🕳️', danger: 49, stones: 0.18 },
  { name: 'Void Realm', emoji: '⛓️', danger: 52, stones: 0.20 },
];

// ───────────────────────────────────────────────────────────
// SKILLS — used by the turn-by-turn battle loop
// ───────────────────────────────────────────────────────────
const SKILLS = [
  { id: 'claw', name: 'Claw', emoji: '🐾', mult: 1.2, cooldown: 0 },
  { id: 'fireball', name: 'Fireball', emoji: '🔥', mult: 1.5, cooldown: 1 },
  { id: 'soulrip', name: 'Soul Rip', emoji: '👻', mult: 1.8, cooldown: 2 },
  { id: 'titan', name: 'Titan Smash', emoji: '💥', mult: 2.2, cooldown: 3 },
];

/**
 * The zone with the best stone odds.
 *
 * This used to be `ZONES.find((z) => z.stones > 0.15)` — "the first zone past
 * 0.15", which is the gentlest of the deep ones, not the deepest. It happened to
 * be right while the table was five rows; the moment a zone was appended it
 * started advertising whichever one happened to be added first.
 */
function deepestZone() {
  return ZONES.reduce((best, z) => (z.stones > best.stones ? z : best), ZONES[0]);
}

// ───────────────────────────────────────────────────────────
// helpers
// ───────────────────────────────────────────────────────────

/** Run a handler with a user-facing safety net. */
async function guard(reply, messageID, label, fn) {
  try {
    await fn();
  } catch (err) {
    await reply(`⚠️ \`${label}\` failed: ${err.message}`, messageID);
  }
}

/** Sleep, so a turn-by-turn fight reads like a fight. */
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

/** Visual bar: █ filled, ░ empty. pct is 0–100. */
const progressBar = (pct, cells = 14) => {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((p / 100) * cells);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, cells - filled))}`;
};

/** Small story line so replies feel like a city, not a spreadsheet. */
const story = () => pick([
  'The iKON streetlights hum one octave lower tonight.',
  'Somewhere, a vault alarm tests itself.',
  'Owner Aphecks has not blinked in six hours.',
  'Rain taps the academy roof like it wants in.',
  'A Klerk courier runs past without looking up.',
  'The neon signs flicker in a pattern that means nothing.',
  'Somebody left a crate of K-Cash on the corner. Nobody moves it.',
  'The factory siren goes unanswered again.',
]);

/** Persist a document, tolerating offline mode. */
async function save(doc) {
  if (!doc || doc.transient) return;
  try {
    await doc.save();
  } catch { /* the reply still shows the outcome */ }
}

/** Append one line to the audit ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await new Economy({ uid, action, amount, balanceAfter, metadata }).save();
  } catch { /* auditing is best effort */ }
}

/**
 * Award every pet achievement whose counter has now been reached.
 * The counters are the source of truth, so a pet that was fed before this
 * function existed can still collect its badge the next time it is fed.
 *
 * @returns {Promise<number>} number of newly earned badges
 */
async function refreshPetAchievements(pet) {
  let added = 0;
  for (const a of world.petAchievements(pet)) {
    if (a.progress >= a.goal) {
      const r = world.recordPetAchievement(pet, a.id);
      if (r.added) added += 1;
    }
  }
  if (added) await save(pet);
  return added;
}

/**
 * Total pet power.
 * power = basePower + (level * 10) + (prestige * 50)
 * Then temporary modifiers: +10% while blessed, -10% while cursed.
 * @param {object} pet
 * @param {object} [owner] the owning User doc, needed for the curse check
 */
function powerOf(pet, owner) {
  const base = Number(pet.basePower) || 0;
  const level = Number(pet.level) || 1;
  const prestige = Number(pet.prestige) || 0;
  let power = base + level * 10 + prestige * 50;

  const now = Date.now();
  if (pet.blessedUntil && now < new Date(pet.blessedUntil).getTime()) power *= 1.1;
  if (owner && owner.cursedUntil && now < new Date(owner.cursedUntil).getTime()) power *= 0.9;
  if (pet.hunger !== undefined && clamp(pet.hunger) <= 0) power *= 0.5;
  if (pet.thirst != null && clamp(pet.thirst) <= 0) power *= 0.5;

  return Math.floor(power);
}

/**
 * The mood of a pet, worked out from what is actually on the record.
 *
 * There is no `mood` field on a pet, and there never was — so every card that
 * printed one printed the literal word "content" for every pet in the city,
 * which is a card that says nothing. The mood is therefore derived, in the
 * order that actually decides it: hunger first, because a hungry animal is a
 * hungry animal whatever its bond says, then the bond, then how hard the pet
 * has been working.
 *
 * @param {object} pet
 * @returns {{emoji:string, label:string, note:string}}
 */
function moodOf(pet) {
  const thirst = pet && pet.thirst != null ? clamp(pet.thirst) : 100;
  const bond = clamp(pet && pet.bond);
  const battles = clamp(pet && pet.stats && pet.stats.battles);
  const fedAgo = pet && pet.lastFeed ? Date.now() - new Date(pet.lastFeed).getTime() : null;

  if (hunger <= 15) return { emoji: '😿', label: 'STARVING', note: 'It has not eaten properly in days. Feed it before it decides to eat your boot.' };
  if (thirst <= 15) return { emoji: '😰', label: 'PARCHED', note: 'It is desperate for water. Buy some at !petshop water.' };
  if (hunger <= 35) return { emoji: '😾', label: 'PECKISH', note: 'Hungry, and not hiding it.' };
  if (thirst <= 35) return { emoji: '😦', label: 'THIRSTY', note: 'A little water would go a long way.' };
  if (bond >= 8) return { emoji: '😻', label: 'DEVOTED', note: 'It would follow you into a raid.' };
  if (bond >= 3) return { emoji: '😸', label: 'BONDED', note: 'It knows your footsteps by now.' };
  if (hunger >= 85 && (fedAgo === null || fedAgo < 6 * 3600 * 1000)) {
    return { emoji: '😺', label: 'CONTENT', note: 'Fed, rested, and still standing.' };
  }
  if (battles > 20) return { emoji: '😤', label: 'BATTLED', note: 'It has been in more fights than you have.' };
  return { emoji: '🐱', label: 'CALM', note: 'Nothing much to report.' };
}

/**
 * The strongest living pet a hunter owns.
 * Prefers the equipped pet, falls back to the strongest by basePower/level.
 */
async function mainPet(uid) {
  if (!mongo.isReady()) return null;
  const filter = { ownerUid: String(uid), isDead: false };
  const equipped = await Pet.findOne({ ...filter, equipped: true }).sort({ basePower: -1, level: -1 });
  if (equipped) return equipped;
  const pets = await Pet.find(filter).sort({ basePower: -1, level: -1 });
  return pets[0] || null;
}

/**
 * The name to write on a pet when it is created.
 *
 * Only used to stamp `ownerName`, never to decide who somebody is at display
 * time — a leaderboard reads the live name and falls back to this. A stored
 * "Facebook User" is the API's placeholder rather than a person, so it is worth
 * no more than an empty string here.
 *
 * @param {{uid?:string,name?:string}} userDoc
 * @returns {string}
 */
function ownerNameOf(userDoc) {
  const name = userDoc && userDoc.name ? String(userDoc.name) : '';
  return profile.isPlaceholderName(name) ? '' : name;
}

/**
 * Who owns a pet, as a name a person would recognise as their own.
 *
 * Three sources, live first: the Facebook name as it is now, then the name
 * stamped on the pet when it was born, then the owner's database row. Live
 * first is the house rule everywhere else people are printed — a board that
 * shows last year's name for somebody who has since changed it is showing the
 * wrong person — and the stamp is what covers the row whose lookup failed.
 *
 * `.populate('ownerUid', 'name')` was the old answer and it populated nothing at
 * all: `ownerUid` is a String, not a ref. So every row read "unknown", which is a
 * board nobody can use.
 *
 * @param {{ownerUid:string,ownerName?:string}} pet
 * @param {object} api ws3-fca client
 * @returns {Promise<string>} never the literal string "unknown"
 */
async function ownerLabel(pet, api) {
  const uid = String((pet && pet.ownerUid) || '');
  try {
    const live = await profile.fetchRealName(uid, api);
    if (live) return live;
  } catch { /* fall through to the stamp */ }
  if (pet && pet.ownerName && !profile.isPlaceholderName(pet.ownerName)) return String(pet.ownerName);
  try {
    const doc = await User.findOne({ uid }).lean();
    if (doc && doc.name && !profile.isPlaceholderName(doc.name)) return String(doc.name);
  } catch { /* fall through to the id */ }
  return uid ? `Hunter ${uid.slice(-4)}` : 'unknown owner';
}

/** Any living pet(s) matching the name, or a specific pet by _id.
 *
 * Returns:
 *   - null when no living pet matches
 *   - a single pet object when exactly one living pet matches
 *   - an array of pet objects when multiple living pets share the name
 *
 * `name` may be a single string or the raw args array (joined with spaces),
 * so a two-word name like `Tiny Dragon` and a numbered name like
 * `Tiny Dragon #2` both resolve.
 *
 * When `name` is a 24-char hex string it is treated as a MongoDB _id lookup
 * (always unique, so it returns a single pet or null). A short hex prefix
 * (6+ chars) is matched as a _id prefix, so `!pet abc123` targets the pet
 * whose _id starts with `abc123`.
 *
 * A bare number (`!pet #2` or `!pet 2`) selects the pet whose unique
 * per-owner number is 2, which is how duplicates that share a name are told
 * apart. A plain name matches both the full name and its base (ignoring a
 * trailing ` #N`), so `!pet Tiny Dragon` still finds every `Tiny Dragon #N`.
 */
/** Apply hunger decay to every living pet and return the survivors.
 *
 * Hunger decays 4 pts/hour since last feed. Pets at hunger 0 die.
 * Runs on every pet lookup so neglected pets die even when the owner
 * never opens !pet.
 */
async function applyHungerDecay(pets) {
  const now = Date.now();
  const HUNGER_DECAY_PER_HOUR = 4; // 100 hunger / 24 hours ≈ 4 per hour
  const THIRST_DECAY_PER_HOUR = 5; // thirst dries a little faster
  for (const p of pets) {
    if (p.isDead) continue;

    const lastFeed = p.lastFeed ? new Date(p.lastFeed).getTime()
      : p.createdAt ? new Date(p.createdAt).getTime() : now;
    const hoursIdle = Math.max(0, (now - lastFeed) / (60 * 60 * 1000));
    const decay = Math.floor(hoursIdle * HUNGER_DECAY_PER_HOUR);
    if (decay > 0) {
      p.hunger = Math.max(0, clamp(p.hunger) - decay);
      p.lastFeed = new Date(now);
      p.markModified('hunger');
      await p.save();
    }

    const lastWater = p.lastWater ? new Date(p.lastWater).getTime()
      : p.createdAt ? new Date(p.createdAt).getTime() : now;
    const hoursDry = Math.max(0, (now - lastWater) / (60 * 60 * 1000));
    const thirstDecay = Math.floor(hoursDry * THIRST_DECAY_PER_HOUR);
    if (thirstDecay > 0) {
      const cur = p.thirst == null ? 100 : clamp(p.thirst);
      p.thirst = Math.max(0, cur - thirstDecay);
      p.lastWater = new Date(now);
      p.markModified('thirst');
      await p.save();
    }

    if (clamp(p.hunger == null ? 100 : p.hunger) <= 0 || clamp(p.thirst == null ? 100 : p.thirst) <= 0) {
      p.isDead = true;
      p.diedAt = new Date();
      await p.save();
    }
  }
  return pets.filter((p) => !p.isDead);
}

/** Find one pet for an owner.
 *
 * Accepts a name (exact or with trailing " #N"), a short Mongo id, or a
 * sequential position from the `!pet` list (`#2` or `2` means the 2nd pet).
 * Returns null when no living pet matches, a single pet document, or an
 * array when several pets share the name (caller must disambiguate).
 */
async function getPet(uid, name) {
  if (!mongo.isReady()) return null;
  const raw = Array.isArray(name) ? name.join(' ') : name;
  const key = String(raw == null ? '' : raw).trim();

  // ── numeric index lookup (from !pet list) ─────────────────
  // "#2" or "2" means the pet at that sequential position in the !pet list
  // sort order (equipped first, then by power, then level). Dead pets count
  // in the position so the number matches what !pet shows.
  if (/^#?\d+$/.test(key)) {
    const index = Number(key.replace(/^#/, ''));
    if (index < 1) return null;
    const allPets = await Pet.find({ ownerUid: String(uid) })
      .sort({ equipped: -1, basePower: -1, level: -1 });
    await applyHungerDecay(allPets); // mutates: may mark neglected pets dead
    if (!allPets.length || index > allPets.length) return null;
    return allPets[index - 1]; // may be dead — caller checks isDead
  }

  // ── name / id lookup ──────────────────────────────────────
  let filter = { ownerUid: String(uid) };
  if (key) {
    if (/^[0-9a-fA-F]{24}$/.test(key)) {
      filter._id = key;
    } else if (/^[0-9a-fA-F]{6,}$/.test(key) && key.length < 24) {
      filter._id = new RegExp(`^${key}`, 'i');
    } else {
      const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Full name (with any trailing " #N") or the base name.
      filter.name = new RegExp(`^(?:${esc})(?: #\\d+)?$`, 'i');
    }
  }
  const pets = await Pet.find(filter).sort({ basePower: -1, level: -1 });
  const living = await applyHungerDecay(pets);
  if (!living.length) return null;
  if (living.length === 1) return living[0];
  return living; // ambiguous: caller must disambiguate
}

/** A name that is unique among one owner's pets.
 *
 * The first pet keeps the plain name; a duplicate gets ` #2`, then ` #3`, and
 * so on. The number is unique across the whole collection (not just the one
 * base name), so `!pet #2` always points at exactly one pet.
 */
async function uniquePetName(ownerUid, baseName) {
  const clean = String(baseName || '').trim() || 'Pet';
  if (!mongo.isReady()) return clean;
  const existing = await Pet.find({ ownerUid: String(ownerUid) }).select('name').lean();
  const names = (existing || []).map((p) => String(p.name || ''));
  const lower = new Set(names.map((n) => n.toLowerCase()));
  if (!lower.has(clean.toLowerCase())) return clean;
  let max = 0;
  for (const n of names) {
    const m = n.match(/#(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let n = Math.max(2, max + 1);
  while (lower.has(`${clean} #${n}`.toLowerCase())) n += 1;
  return `${clean} #${n}`;
}

/** Format an ambiguous pet list so the user can pick the right one. */
function ambiguousPetList(pets, name) {
  const lines = pets.map((p, i) => {
    const mark = p.equipped ? '🎯' : '🐾';
    const shortId = String(p._id).slice(-6);
    return `  ${i + 1}. ${mark} ${p.emoji || '🐉'} **${p.name}** Lv ${p.level} ⚡${num(powerOf(p))} (id: ${shortId})`;
  });
  return `⚠️ You have multiple pets named **${name}**.\n` + lines.join('\n') + '\n🔍 Pick one with `!pet <exact name>` (e.g. `!pet Dragon #2`) or `!pet <id>` (the short id shown above).';
}

/** Debit a wallet and record it. */
async function spend(userDoc, amount, action, metadata) {
  userDoc.coins = clamp((userDoc.coins || 0) - amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, -amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Credit a wallet and record it. */
async function earn(userDoc, amount, action, metadata) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Add stones to a pet's stock. */
function giveStone(pet, stoneId, qty = 1) {
  if (!STONES[stoneId]) return;
  pet.stones[stoneId] = clamp((pet.stones[stoneId] || 0) + qty);
}

/** Take stones from a pet's stock. @returns {boolean} had enough */
function takeStone(pet, stoneId, qty = 1) {
  if (clamp(pet.stones[stoneId] || 0) < qty) return false;
  pet.stones[stoneId] = clamp(pet.stones[stoneId] - qty);
  return true;
}

/** Level a pet up from its XP curve (level * 120). */
async function petXp(pet, amount) {
  pet.xp = clamp((pet.xp || 0) + amount);
  let levels = 0;
  for (let i = 0; i < 500; i += 1) {
    const needed = (Number(pet.level) || 1) * 120;
    if (pet.xp < needed) break;
    pet.xp -= needed;
    pet.level = clamp(pet.level + 1);
    levels += 1;
  }
  return levels;
}

const { DEAD_PET_TTL_MS, UNSOLD_PET_TTL_MS, reapGraves, sweepExpiredPets } = petCleanup;

/**
 * Delete every pet that has expired city-wide: dead pets past the 24h TTL and
 * pets listed for sale that went unsold past the 3-day TTL. The housekeeping
 * tick calls this once a minute, so it is also the backstop for a hunter who
 * never opens the bot.
 *
 * @returns {Promise<{dead:string[], unsold:string[]}>}
 */
async function reapExpiredPets() {
  if (!mongo.isReady()) return { dead: [], unsold: [] };
  return sweepExpiredPets(Pet);
}

/** Resolve a tag, a typed name, or a bare id to a User document.
 *
 * The thread knows who is actually in this chat and what they are really
 * called, which is why this lives in bot/target.js: it is the only place that
 * can turn "@Alice" into a uid. See that file for the whole order of attempts.
 */
async function resolveTarget(ref, event, api) {
  return userTarget.userDoc(ref, event, api);
}

/** Resolve a target or explain how to tag someone. */
async function targetOr(reply, messageID, ref, event, label, api) {
  if (!ref) {
    await reply(`❌ Usage: \`!${label} <user>\` — tag a hunter or use their ID.`, messageID);
    return null;
  }
  const target = await resolveTarget(ref, event, api);
  if (!target) {
    await reply(`❌ No hunter found for \`${ref}\`.`, messageID);
    return null;
  }
  return target;
}

/** Load an inventory doc (potions used by petheal style flows). */
async function getInv(uid) {
  if (!mongo.isReady()) return { uid, items: [], save: async () => {} };
  try {
    let inv = await Inventory.findOne({ uid });
    if (!inv) inv = await Inventory.create({ uid, items: [] });
    return inv;
  } catch {
    return { uid, items: [], save: async () => {} };
  }
}

/** The bleed warning that greets an injured or starving pet. */
function bleedLine(pet) {
  const hunger = clamp(pet.hunger);
  if (pet.isDead) return `${ULTRA}: Your ${pet.name} is BLEEDING out on the academy floor. Revive it.`;
  if (hunger <= 20) return `${ULTRA}: Your ${pet.name} is BLEEDING from hunger. Feed it before something eats it.`;
  if (hunger <= 50) return `${ULTRA}: Your ${pet.name} is limping. Not BLEEDING yet. Feed it.`;
  return '';
}

/**
 * Turn-by-turn pet battle, powered by the petbattler engine.
 *
 * Consumes 1 stamina from the attacker's pet before the fight starts.
 * Payouts differ by mode:
 *   'arena' — house pays the winner 500 coins; loser stats are NOT persisted.
 *   'pvp'   — winner takes 20% of loser's coins; loser loses hunger, may die;
 *             loser stats are persisted.
 *   'hunt'  — the defender is a wild pet; no coin exchange; winner may catch.
 *
 * @param {Function} reply bound reply
 * @param {{attacker:{user:object,pet:object},defender:{user:object,pet:object},mode:string,event:object}} cfg
 * @param {object} [opts] — { wild, catchable }
 */
async function runBattle(reply, { attacker, defender, mode, event }, opts = {}) {
  const atkPet = attacker.pet;
  const defPet = defender.pet;

  // ── stamina gate ──
  if (!pb.canBattle(atkPet)) {
    const missing = 1 - pb.staminaOf(atkPet);
    await reply(
      `⚡ ${atkPet.name} has no stamina.\n`
      + `⏳ ${missing} charge${missing > 1 ? 's' : ''} regenerate in ${missing} hour${missing > 1 ? 's' : ''}.\n`
      + `🍖 Feed it: \`!petfeed\` to refill.`,
      event.messageID,
    );
    return null;
  }
  pb.spendStamina(atkPet);

  const atkPower = powerOf(atkPet);
  const defPower = defPet ? powerOf(defPet) : 0;

  // ── run the simulation ──
  const result = pb.simulateBattle(
    { pet: atkPet, name: atkPet.name, emoji: atkPet.emoji || '🐉' },
    { pet: defPet, name: defPet ? defPet.name : 'Wild', emoji: defPet ? (defPet.emoji || '🐉') : '🦍' },
    { wild: opts.wild === true, maxRounds: opts.maxRounds || 20 },
  );

  const attackerWon = result.winner === 'a';
  const defenderWon = result.winner === 'b';

  let finalWinner = attackerWon ? attacker : defenderWon ? defender : attacker;
  let finalLoser = attackerWon ? defender : defenderWon ? attacker : defender;
  let verdict;

  if (attackerWon) {
    verdict = `🏆 **${atkPet.name} WINS**`;
  } else if (defenderWon) {
    verdict = `🏆 **${defPet.name} WINS**`;
  } else {
    finalWinner = atkPower >= defPower ? attacker : defender;
    finalLoser = atkPower >= defPower ? defender : attacker;
    verdict = '⏱️ **TIME** — the stronger pet takes it';
  }

  const winnerPet = finalWinner.pet;
  const loserPet = finalLoser.pet;

  atkPet.stats = atkPet.stats || {};
  atkPet.stats.battles = clamp(atkPet.stats.battles) + 1;
  if (loserPet && loserPet.stats) {
    loserPet.stats.battles = clamp(loserPet.stats.battles) + 1;
  }
  atkPet.lastBattleAt = new Date();

  // ── payouts ──
  let payoutText = '';
  if (mode === 'arena') {
    const house = 500;
    await earn(finalWinner.user, house, 'pet:arena', {
      opponent: String(finalLoser.user.uid), mode,
    });
    payoutText = `💸 House pays: ${kc(house)}\n👛 ${finalWinner.user.name || 'Winner'} wallet: ${kc(finalWinner.user.coins)}\n`;
  } else if (mode === 'pvp') {
    const loot = Math.floor(clamp(finalLoser.user.coins) * 0.2);
    finalLoser.user.coins = clamp((finalLoser.user.coins || 0) - loot);
    await earn(finalWinner.user, loot, 'pet:battle', {
      loser: String(finalLoser.user.uid), loot, mode,
    });
    await ledger(finalLoser.user.uid, 'pet:battle', -loot, finalLoser.user.coins, {
      winner: String(finalWinner.user.uid), mode,
    });
    payoutText = `💸 Loot taken: ${kc(loot)}\n👛 Winner wallet: ${kc(finalWinner.user.coins)}\n`;

    // Persist loser stats (only in pvp mode)
    loserPet.stats.wins = clamp(loserPet.stats.wins || 0);
    loserPet.stats.losses = clamp(loserPet.stats.losses) + 1;
    loserPet.hunger = Math.max(0, clamp(loserPet.hunger) - 50);
    const loserIsDead = loserPet.hunger <= 0;
    if (loserIsDead) {
      loserPet.isDead = true;
      loserPet.diedAt = new Date();
    }
    if (loserIsDead) {
      payoutText += `💀 **${loserPet.name} IS DEAD.** Revive it: \`!petrevive\` (24h before it is gone).\n`;
    }
  }

  // ── winner XP + evolution ──
  const xpGained = 100;
  const levelsGained = pb.grantXp(winnerPet, xpGained);
  if (finalWinner && finalWinner.user) {
    try { await xp.grantXp(finalWinner.user, 25); } catch (e) { /* ignore */ }
  }
  const evolved = pb.evolveIfReady(winnerPet);
  if (levelsGained || evolved) {
    await save(winnerPet);
  }

  // ── record wins ──
  winnerPet.stats.wins = clamp(winnerPet.stats.wins) + 1;
  if (!attacker.user.rpg) attacker.user.rpg = {}; if (!attacker.user.rpg.stats) attacker.user.rpg.stats = {}; attacker.user.rpg.stats.petWins = (attacker.user.rpg.stats.petWins || 0) + 1;
  winnerPet.stats.kills = clamp(winnerPet.stats.kills) + 1;

  await save(atkPet);
  await save(defPet);
  await save(attacker.user);
  if (finalLoser.user) {
    await save(finalLoser.user);
  }

  // Group-level arena tally for this chat.
  if (mongo.isReady() && event.threadID) {
    try {
      const g = await Group.findOne({ tid: String(event.threadID) });
      if (g) {
        g.petArena = g.petArena || {};
        g.petArena.battles = clamp(g.petArena.battles) + 1;
        g.petArena.wins = clamp(g.petArena.wins) + (String(finalWinner.user.uid) === String(attacker.user.uid) ? 1 : 0);
        await g.save();
      }
    } catch { /* the arena tally is decorative */ }
  }

  // ── render the battle result ──
  const card = pb.battleCard(result, { name: atkPet.name, emoji: atkPet.emoji || '🐉' }, { name: defPet ? defPet.name : 'Wild', emoji: defPet ? (defPet.emoji || '🐉') : '🦍' });

  const aStats = result.aStats;
  const bStats = result.bStats;
  let evoLine = '';
  if (evolved) evoLine = `🔮 **${winnerPet.name} evolved!**\n`;

  if (card) {
    await reply({
      body: `${verdict}\n`
        + evoLine
        + `🏆 ${winnerPet.emoji || '🐉'} ${winnerPet.name} ⚡${num(powerOf(winnerPet))} (+${num(xpGained)} XP${levelsGained ? ` → Lv ${winnerPet.level}` : ''})\n`
        + `${defPet ? `💀 ${loserPet.name} ⚡${num(powerOf(loserPet))} — hunger ${clamp(loserPet.hunger)}/100\n` : ''}`
        + payoutText
        + `📖 ${story()}`,
      attachment: card,
    }, event.messageID);
  } else {
    let battleLog = '';
    const rounds = result.log.slice(0, 8);
    for (const line of rounds) {
      battleLog += `${String(line).replace(/^\*\*/, '').replace(/\*\*$/, '')}\n`;
    }
    battleLog += `\n${hpBarLine(result.aFinal.hp, aStats.hp, atkPet)}\n${hpBarLine(result.bFinal.hp, bStats.hp, defPet)}\n`;

    await reply(
      `${verdict}\n`
      + evoLine
      + '· · · · · · ·\n'
      + battleLog
      + `🏆 ${winnerPet.emoji || '🐉'} ${winnerPet.name} ⚡${num(powerOf(winnerPet))} (+${num(xpGained)} XP${levelsGained ? ` → Lv ${winnerPet.level}` : ''})\n`
      + `${defPet ? `💀 ${loserPet.name} ⚡${num(powerOf(loserPet))} — hunger ${clamp(loserPet.hunger)}/100\n` : ''}`
      + payoutText
      + `📖 ${story()}`
      + `🔫 _In iKON City, a pet is family — and family fights back._`,
      event.messageID,
    );
  }

  return result;
}

/** Render a one-line HP bar for text fallback. */
function hpBarLine(hp, maxHp, pet) {
  const emoji = pet ? (pet.emoji || '🐉') : '🦍';
  const name = pet ? (pet.name || 'Wild') : 'Wild';
  return `${emoji} ${name} ${pb.hpBar(hp, maxHp)} ${Math.max(0, hp)}/${maxHp} HP`;
}

module.exports = [
  // ─────────────────────────────────────────────────────────
  // 1
  // ─────────────────────────────────────────────────────────
  {
    name: 'pet',
    aliases: ['mypet'],
    category: 'pets',
    description: '🐾 Your pet roster — list, view details, breed, release, missions, achievements, and claims',
    usage: '!pet | !pet <name> | !pet #<number> | !pet achievements [name] | !pet missions [name] | !pet claim <id> [name] | !pet breed <a> <b> | !pet release <name>',
    hint: 'No args lists your whole menagerie with power, stamina and safe/equipped marks. `!pet achievements` shows badges, `!pet missions` shows progress, `!pet claim <id> <name>` pays a finished mission. `!pet breed`, `!pet release` round it out. The loop: `!adopt` → `!petfeed` → `!trainpet` → `!petbattle` → `!petlb`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pet', async () => {
      await react('🐾');

      const sub = String((args && args[0]) || '').toLowerCase();

      // ── achievements ───────────────────────────────────────
      // `!pet achievements` with no pet answers for the whole roster: which
      // badges exist and how many of the owner's pets hold each one. With a
      // pet it drills into that one animal. Read-only; nothing is minted here.
      if (sub === 'achievements') {
        const requested = (args || []).slice(1);
        const pet = requested.length ? await getPet(userDoc.uid, requested) : null;

        if (pet && !Array.isArray(pet)) {
          const list = world.petAchievements(pet);
          const earned = list.filter((a) => a.earned);
          const locked = list.filter((a) => !a.earned);
          const lines = [
            `🏅 **${pet.emoji || '🐉'} ${pet.name} — ACHIEVEMENTS**`,
            '· · · · · · ·',
            `🏅 Earned: ${earned.length}/${list.length}`,
            ...earned.map((a) => `✅ ${a.name} — ${a.desc}`),
          ];
          if (locked.length) {
            lines.push('', '🔒 Still to earn:');
            lines.push(...locked.slice(0, 10).map((a) => `🔒 ${a.name} — ${a.desc} (${a.progress}/${a.goal})`));
            if (locked.length > 10) lines.push(`…and ${locked.length - 10} more.`);
          }
          lines.push('', `📖 ${story()}`);
          await reply(lines.join('\n'), event.messageID);
          return;
        }

        const pets = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ basePower: -1, level: -1 });
        if (!pets.length) {
          await reply('🐾 No pets yet. Hatch one with `!petegg` or adopt a starter with `!adopt starter`.', event.messageID);
          return;
        }
        const lines = [`🏅 **PET ACHIEVEMENTS — ROSTER (${pets.length})**`, '· · · · · · ·'];
        for (const def of world.PET_ACHIEVEMENTS) {
          const holders = pets.filter((p) => Array.isArray(p.achievements) && p.achievements.includes(def.id)).length;
          lines.push(`${holders ? '🏅' : '🔒'} ${def.name} — ${holders}/${pets.length} pet${holders === 1 ? '' : 's'}`);
        }
        lines.push('', '📖 Detail for one pet: `!pet achievements <name>`');
        await reply(lines.join('\n'), event.messageID);
        return;
      }

      // ── missions ───────────────────────────────────────────
      // `!pet missions [name]` shows progress and what is claimable. A missing
      // pet defaults to the equipped pet, or the strongest living one, so the
      // plain command is useful instead of a wall of usage text.
      if (sub === 'missions') {
        const requested = (args || []).slice(1);
        let pet = requested.length ? await getPet(userDoc.uid, requested) : null;
        if (!pet && !requested.length) {
          pet = await Pet.findOne({ ownerUid: String(userDoc.uid), isDead: false })
            .sort({ equipped: -1, basePower: -1, level: -1 });
        }
        if (Array.isArray(pet)) {
          await reply(ambiguousPetList(pet, requested.join(' ') || 'your active pet'), event.messageID);
          return;
        }
        if (!pet) {
          await reply('🐾 No pet to show missions for. Adopt one with `!adopt`.', event.messageID);
          return;
        }
        const list = world.petMissions(pet);
        const lines = [
          `🎯 **${pet.emoji || '🐉'} ${pet.name} — MISSIONS**`,
          '· · · · · · ·',
            ...list.map((m) => (
              `${m.claimed ? '✅' : m.claimable ? '🎯' : '▸'} ${m.name} — ${m.progress}/${m.goal}`
              + `${m.claimable ? `  ·  reward ${kc(m.reward.coins)} + ${m.reward.xp} XP` : ''}`
              + `${m.claimed ? '  (claimed)' : ''}`
            )),
          '',
          '💰 Claim a finished mission with `!pet claim <id> <name>`.',
          '📖 Missions pay K-Cash and hunter XP, not pet XP.',
        ];
        await reply(lines.join('\n'), event.messageID);
        return;
      }

      // ── claim a mission ────────────────────────────────────
      // The claim guard runs before the pet is mutated, and the wallet check
      // runs before the mission is marked claimed. A failed claim therefore
      // leaves neither the pet nor the hunter changed.
      if (sub === 'claim') {
        const missionId = String((args || [])[1] || '').toLowerCase();
        const requested = (args || []).slice(2);
        if (!missionId) {
          await reply('❌ Usage: `!pet claim <mission-id> <name>` — run `!pet missions <name>` for the ids.', event.messageID);
          return;
        }
        let pet = requested.length ? await getPet(userDoc.uid, requested) : null;
        if (!pet && !requested.length) {
          pet = await Pet.findOne({ ownerUid: String(userDoc.uid), isDead: false })
            .sort({ equipped: -1, basePower: -1, level: -1 });
        }
        if (Array.isArray(pet)) {
          await reply(ambiguousPetList(pet, requested.join(' ') || 'your active pet'), event.messageID);
          return;
        }
        if (!pet) {
          await reply('🐾 No pet found for that claim.', event.messageID);
          return;
        }
        const entry = world.petMissions(pet).find((m) => m.id === missionId);
        if (!entry) {
          await reply(`❌ Unknown mission \`${missionId}\`. Try \`!pet missions <name>\`.`, event.messageID);
          return;
        }
        if (entry.claimed) {
          await reply(`✅ ${entry.name} has already been claimed.`, event.messageID);
          return;
        }
        if (!entry.claimable) {
          await reply(`🎯 ${entry.name} is ${entry.progress}/${entry.goal}.`, event.messageID);
          return;
        }
        if ((userDoc.coins || 0) < entry.reward.coins) {
          await reply(`💸 ${entry.name} pays ${kc(entry.reward.coins)}. You have ${kc(userDoc.coins)}.`, event.messageID);
          return;
        }

        const claimed = world.claimPetMission(pet, missionId);
        if (!claimed.ok) {
          await reply(`❌ ${claimed.reason}`, event.messageID);
          return;
        }
        await save(pet);
        await earn(userDoc, entry.reward.coins, 'pet:mission', { mission: entry.id, pet: pet.name });
        await xp.grantXp(userDoc, entry.reward.xp);
        await save(userDoc);
        const newBadges = await refreshPetAchievements(pet);

        const lines = [
          `🎯 **MISSION CLAIMED — ${entry.name}**`,
          '· · · · · · ·',
          `💰 +${kc(entry.reward.coins)}`,
          `⭐ Hunter XP +${entry.reward.xp}`,
          `👛 Wallet: ${kc(userDoc.coins)}`,
        ];
        if (newBadges) lines.push(`🏅 New ${newBadges === 1 ? 'badge' : 'badges'} on ${pet.name}!`);
        lines.push(`📖 ${story()}`);
        await reply(lines.join('\n'), event.messageID);
        return;
      }

      // ── breed: combine two pets into a hybrid ───────────────
      if (sub === 'breed') {
        const p1 = await getPet(userDoc.uid, (args || []).slice(1, 2));
        const p2 = await getPet(userDoc.uid, (args || []).slice(2));
        if (!p1 || !p2 || Array.isArray(p1) || Array.isArray(p2)) { await reply('❌ Usage: `!pet breed <pet1> <pet2>` — both must be unambiguous.', event.messageID); return; }
        if (p1.isDead || p2.isDead) { await reply('💀 Both pets must be alive to breed.', event.messageID); return; }
        if (p1.equipped || p2.equipped) { await reply('🎯 Unequip both pets first.', event.messageID); return; }
        if (String(p1._id) === String(p2._id)) { await reply('❌ Cannot breed a pet with itself.', event.messageID); return; }
        const cost = 5000;
        if ((userDoc.coins || 0) < cost) { await reply(`💸 Breeding costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID); return; }
        await spend(userDoc, cost, 'pet:breed', { p1: p1.name, p2: p2.name });
        const hybridPower = Math.floor(((p1.basePower || 100) + (p2.basePower || 100)) / 2 * 1.1);
        const hybrid = new Pet({
          ownerUid: String(userDoc.uid),
          ownerName: userDoc.name || '',
          name: uniquePetName ? await (async () => { const n = p1.name.split(' ')[0] + 'x' + p2.name.split(' ')[0]; return n; })() : (p1.name.split(' ')[0] + 'x' + p2.name.split(' ')[0]),
          type: p1.type,
          basePower: hybridPower,
          level: 1,
          emoji: p1.emoji || '🐉',
          element: p1.element || p2.element || '',
          hunger: 100,
        });
        await hybrid.save();
        await Pet.deleteOne({ _id: p1._id });
        await Pet.deleteOne({ _id: p2._id });
        await reply(`🧬 **BRED!** ${p1.name} × ${p2.name} → **${hybrid.name}** (⚡${num(hybridPower)})\\n💸 Cost: ${kc(cost)}\\n📖 ${story()}`, event.messageID);
        return;
      }

      // ── release: free a pet for a small reward ───────────────
      if (sub === 'release') {
        const target = args.slice(1);
        if (!target.length) { await reply('❌ Usage: `!pet release <name|#id>`', event.messageID); return; }
        const pet = await getPet(userDoc.uid, target);
        if (!pet) { await reply('🐾 No pet matching that.', event.messageID); return; }
        if (Array.isArray(pet)) { await reply(ambiguousPetList(pet, target.join(' '))); return; }
        if (pet.equipped) { await reply('🎯 Unequip first: `!petunequip ' + pet.name + '`', event.messageID); return; }
        const reward = Math.floor(powerOf(pet) * 2);
        await Pet.deleteOne({ _id: pet._id });
        await credit(userDoc, reward, 'pet:release', { pet: pet.name, power: powerOf(pet) });
        await reply('🐾 **' + pet.name + '** released into the wild.\\n💰 Reward: ' + kc(reward) + '\\n👛 Wallet: ' + kc(userDoc.coins), event.messageID);
        return;
      }

      // ── no args: list every pet with a number ─────────────────
      if (!args || !args.length) {
        if (!mongo.isReady()) {
          await reply('💾 The pet registry is offline.', event.messageID);
          return;
        }
        const pets = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ equipped: -1, basePower: -1, level: -1 });
        if (!pets.length) {
          await reply(
            `🐾 You have no pet in iKON City.\n`
            + `🥚 Hatch one with \`!petegg\`, or buy a dangerous one with \`!adopt <id>\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }

        // Assign sequential display numbers. Duplicate base names get #N suffixes
        // stored on the pet, so `!pet #2` always resolves to exactly one pet.
        const lines = [];
        let dupCount = {};
        for (let i = 0; i < pets.length; i++) {
          const p = pets[i];
          const base = p.name.replace(/ #\d+$/, '');
          dupCount[base] = (dupCount[base] || 0) + 1;
          const displayName = dupCount[base] > 1 ? `${base} #${dupCount[base]}` : p.name;
          const mark = p.isDead ? '💀' : (p.equipped ? '🎯' : '🐾');
          const power = powerOf(p);
          const stam = `${'⚡'.repeat(pb.staminaOf(p))}${'◯'.repeat(pb.STAMINA_MAX - pb.staminaOf(p))}`;
          lines.push(`  ${i + 1}. ${mark} ${p.emoji || '🐉'} **${displayName}** Lv ${p.level} ⚡${num(power)} ${stam} (${pb.staminaOf(p)}/${pb.STAMINA_MAX})`);
        }

        const equippedCount = pets.filter((p) => p.equipped).length;
        const deadCount = pets.filter((p) => p.isDead).length;
        await reply(
          `🐾 **${userDoc.name || 'Hunter'}'S PETS** · CHAPTER 3: TITAN AWAKENS\n`
          + '· · · · · · ·\n'
          + `${lines.join('\n')}\n`
          + `· · · · · · ·\n`
          + `🐾 Total: ${num(pets.length)} · Active: ${equippedCount} · Dead: ${deadCount}\n`
          + `💀 = dead · 🎯 = equipped (fights in battles/gym) · 🐾 = roster\n`
          + `🔍 View details: \`!pet <name>\` or \`!pet #<number>\`\n`
          + `⚔️ Set active: \`!petequip <name>\` or \`!petequip #<number>\`\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // ── with args: view one pet in detail ─────────────────────
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(
          `🐾 You have no pet matching \`${args.join(' ')}\`.\n`
          + `🥚 Hatch one with \`!petegg\`, or buy a dangerous one with \`!adopt <id>\`.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const power = powerOf(pet);
      const elem = pet.element || pb.elementFor(pet.type);
      const stam = `${'⚡'.repeat(pb.staminaOf(pet))}${'◯'.repeat(pb.STAMINA_MAX - pb.staminaOf(pet))}`;
      const evo = pet.form >= 1 ? ' 🔮 EVOLVED' : '';
      const skills = pb.skillList(pet);
      const skillStr = skills.map((s) => `${s.emoji}${s.name}`).join(' / ');
      const stones = Object.keys(STONES)
        .filter((id) => clamp(pet.stones[id]) > 0)
        .map((id) => `${STONES[id].emoji} ${clamp(pet.stones[id])}`)
        .join(' ') || 'none';

      const xpNeededForLevel = (Number(pet.level) || 1) * 120;
      const xpPct = xpNeededForLevel > 0 ? Math.round(((pet.xp || 0) / xpNeededForLevel) * 100) : 0;
      const hungerPct = clamp(pet.hunger);

      await reply(
        `🐾 **${pet.emoji || '🐉'} ${pet.name}**${evo}\n`
        + '· · · · · · ·\n'
        + `⚡ Power: ${num(power)}\n`
        + `📊 Level ${pet.level} · ${num(pet.xp)} XP\n${progressBar(xpPct)} ${xpPct}% to next level\n`
        + `🍖 Hunger: ${hungerPct}/100\n${progressBar(hungerPct)}\n`
        + `🔮 Element: ${pb.elementLabel(elem)}\n`
        + `⚡ Stamina: ${stam} (${pb.staminaOf(pet)}/${pb.STAMINA_MAX})\n`
        + `⚔️ Skills: ${skillStr}\n`
        + `🛡️ Safe mode: ${pet.isSafe ? 'ON ✅' : 'OFF ⚠️ EXPOSED'}\n`
        + `💀 State: ${pet.isDead ? 'DEAD' : 'alive'}\n`
        + `💎 Stones: ${stones}\n`
        + `📈 Battles: ${num(pet.stats ? pet.stats.battles : 0)} (${num(pet.stats ? pet.stats.wins : 0)}W)\n`
        + (pet.isSafe ? '🔐 Nobody can attack a safe pet.\n' : '⚠️ Anyone can `!petfight` this pet. No refunds.\n')
        + (bleedLine(pet) ? `${bleedLine(pet)}\n` : '')
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 2
  // ─────────────────────────────────────────────────────────
  {
    name: 'adopt',
    aliases: [],
    category: 'pets',
    description: `🥚 Adopt a starter dragon (1k) or buy one of ${DANGEROUS_PETS.length} dangerous pets outright`,
    usage: '!adopt [starter | <pet id>]',
    hint: '1,000 coins for a starter dragon (safe mode on), or buy one of the fifty dangerous pets from `!petlist`. Each has a level gate — you must be high enough level to own it. The loop: `!adopt starter` → `!petfeed` → `!trainpet` → `!petbattle`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'adopt', async () => {
      await react('🥚');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline. No adoptions until the database wakes.', event.messageID);
        return;
      }

      const owned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
      if (owned >= 5) {
        await reply(
          `🚫 You already house ${owned} pets. iKON City has a zoning limit of five.\n`
          + `💀 Release one with \`!petrelease <name>\`.`,
          event.messageID,
        );
        return;
      }

      const arg = String(args[0] || 'starter').toLowerCase();

      // ── starter dragon ──
      if (arg === 'starter' || arg === 'dragon') {
        const cost = 1000;
        if ((userDoc.coins || 0) < cost) {
          await reply(`❌ A starter dragon costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
          return;
        }
        await spend(userDoc, cost, 'pet:adopt_starter', { pet: 'dragon' });
        const pet = await Pet.create({
          ownerUid: String(userDoc.uid),
          ownerName: ownerNameOf(userDoc),
          name: await uniquePetName(userDoc.uid, 'Tiny Dragon'), type: 'dragon',
          element: 'fire',
          basePower: 100, level: 1, hunger: 100, isSafe: true,
        });
        await reply(
          `🥚 You adopted **${pet.name}** 🐉 for ${kc(cost)}. CHAPTER 1: BORN FROM EGG\n`
          + `⚡ Power: ${num(powerOf(pet))}\n`
          + `🛡️ Safe mode ON — protect it with \`!petsafe\`, or go feral with \`!petsafe off\`.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── dangerous pet ──
      const spec = PET_BY_ID.get(arg);
      if (!spec) {
        await reply(
          `❌ Unknown pet \`${arg}\`.\n`
          + `🐉 \`!petlist\` has all ${DANGEROUS_PETS.length}, by rarity.`,
          event.messageID,
        );
        return;
      }

      // The gate. A divine pet is priced so high that a rich level-1 hunter
      // could otherwise simply buy one, which would make the whole ladder
      // pointless. Levels are what make the top of it a goal rather than a
      // purchase.
      const blocked = rarityGate(userDoc, spec);
      if (blocked) {
        await reply(blocked, event.messageID);
        return;
      }

      // Only ONE iKON Titan Prime exists per bot.
      if (spec.id === 'titanprime') {
        const exists = await Pet.countDocuments({ isTitanPrime: true });
        if (exists > 0) {
          await reply(
            `👑 **There is only ONE iKON Titan Prime in this bot.**\n`
            + `😈 It already belongs to someone. Owner Aphecks says find your own path.`,
            event.messageID,
          );
          return;
        }
      }

      if ((userDoc.coins || 0) < spec.price) {
        await reply(
          `💸 **${spec.emoji} ${spec.name} costs ${kc(spec.price)}.**\n`
          + `👛 You have ${kc(userDoc.coins)}.\n`
          + `📖 Short ${num(spec.price - (userDoc.coins || 0))} ${CASH}. Come back with it.`,
          event.messageID,
        );
        return;
      }

      await spend(userDoc, spec.price, 'pet:adopt', { pet: spec.id, power: spec.power });
      const pet = await Pet.create({
        ownerUid: String(userDoc.uid),
        ownerName: ownerNameOf(userDoc),
        name: await uniquePetName(userDoc.uid, spec.name),
        type: spec.id,
        element: pb.elementFor(spec.id),
        basePower: spec.power,
        level: 1,
        hunger: 100,
        isSafe: true,
        isTitanPrime: spec.id === 'titanprime',
      });

      await reply(
        `${spec.emoji} **YOU ADOPTED ${spec.name.toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `💸 Price: ${kc(spec.price)}\n`
        + `⚡ Base power: ${num(spec.power)}\n`
        + `📖 "${spec.lore}"\n`
        + `🛡️ Safe mode ON. Safe mode costs 500/day — \`!petsafe\` to manage.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 3
  // ─────────────────────────────────────────────────────────
  {
    name: 'petinfo',
    aliases: [],
    category: 'pets',
    description: '🔢 Full pet stats + power breakdown (base + level*10 + prestige*50)',
    usage: '!petinfo [name]',
    hint: 'The full breakdown and the arithmetic behind it: base power, plus level times 10, plus prestige times 50.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petinfo', async () => {
      await react('🔢');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet to inspect. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const base = Number(pet.basePower) || 0;
      const level = Number(pet.level) || 1;
      const prestige = Number(pet.prestige) || 0;
      const stats = pet.stats || {};

      await reply(
        `🔢 **POWER BREAKDOWN — ${pet.name}** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🧬 Base power: ${num(base)}\n`
        + `📊 Level: ${level} → +${num(level * 10)}\n`
        + `👑 Prestige: ${prestige} → +${num(prestige * 50)}\n`
        + `⚡ TOTAL POWER: **${num(powerOf(pet))}**\n`
        + '· · · · · · ·\n'
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `🛡️ Safe: ${pet.isSafe ? 'ON' : 'OFF ⚠️'}\n`
        + `⚔️ Battles: ${num(stats.battles)} · W ${num(stats.wins)} · L ${num(stats.losses)}\n`
        + `👾 Kills: ${num(stats.kills)} · Explores: ${num(stats.explores)}\n`
        + (bleedLine(pet) ? `${bleedLine(pet)}\n` : '')
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 4
  // ─────────────────────────────────────────────────────────
  {
    name: 'petsafe',
    aliases: ['unsafenow'],
    category: 'pets',
    description: '🛡️ Toggle safe mode — safe costs 500/day rent, OFF means anyone can !petfight',
    usage: '!petsafe <on | off>',
    hint: 'Safe costs 500 a day in rent. Unsafe is free, and unsafe means anybody can come and `!petfight` your pet.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petsafe', async () => {
      await react('🛡️');
      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 You have no pet to protect. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      const mode = String(args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(mode)) {
        await reply(
          `🛡️ Safe mode is currently **${pet.isSafe ? 'ON' : 'OFF'}** for ${pet.name}.\n`
          + `💡 Usage: \`!petsafe on\` (500 ${CASH}/day rent) or \`!petsafe off\` (EXPOSED)\n`
          + (pet.isSafe ? '🔐 Nobody can attack it right now.' : '⚠️ Anyone replying `!petfight` to your messages can hit it.'),
          event.messageID,
        );
        return;
      }

      const wantSafe = mode === 'on';

      // ── turning OFF ──
      if (!wantSafe) {
        if (!pet.isSafe) {
          await reply(`⚠️ ${pet.name} is already UNSAFE. It is out there bleeding already.`, event.messageID);
          return;
        }
        pet.isSafe = false;
        pet.lastSafeToggle = new Date();
        await save(pet);
        await ledger(userDoc.uid, 'pet:safe_off', 0, userDoc.coins, { pet: pet.name });

        await reply(
          `⚠️ **SAFE MODE OFF — ${pet.name} IS EXPOSED** · CHAPTER 6: DEATH & LEGENDS\n`
          + '· · · · · · ·\n'
          + `💀 Anyone replying \`!petfight\` to your messages can attack it.\n`
          + `💸 If it loses, they steal 1,000 ${CASH}.\n`
          + `🚫 Rent waived. Protection costs.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── turning ON (costs 500/day rent) ──
      const last = pet.lastRentPaid ? new Date(pet.lastRentPaid).getTime() : 0;
      const dayMs = 24 * 3600 * 1000;
      const owesRent = !last || (Date.now() - last) > dayMs;

      if (owesRent) {
        if ((userDoc.coins || 0) < 500) {
          await reply(
            `💸 Safe mode costs a **500 ${CASH}/day** rent, and you have ${kc(userDoc.coins)}.\n`
            + `⚠️ ${pet.name} stays EXPOSED until you can pay.\n`
            + `📖 ${story()}`
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          return;
        }
        await spend(userDoc, 500, 'pet:safe_rent', { pet: pet.name, period: 'day' });
      }

      pet.isSafe = true;
      pet.lastSafeToggle = new Date();
      if (owesRent) pet.lastRentPaid = new Date();
      await save(pet);

      await reply(
        `🛡️ **SAFE MODE ON — ${pet.name} is locked down**\n`
        + '· · · · · · ·\n'
        + `🏠 Vault rent: ${kc(500)}/day${owesRent ? ' (charged)' : ' (already paid today)'}\n`
        + `🔐 Attackers cannot touch it.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 5
  // ─────────────────────────────────────────────────────────
  {
    name: 'petevolve',
    aliases: [],
    category: 'pets',
    description: '🔥 Evolve your pet — lvl 15 Fire, 30 Inferno, 50 Titan, 75 Void, 100 iKON Titan',
    usage: '!petevolve [name]',
    hint: 'Level 15 Fire, 30 Inferno, 50 Titan, 75 Void, 100 iKON Titan. Each one costs stones, and the stones cost money.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petevolve', async () => {
      await react('🔥');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet to evolve. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\` before evolution.`, event.messageID);
        return;
      }

      const next = EVOLUTIONS.find((e) => (Number(pet.level) || 1) < e.level);
      if (!next) {
        await reply(
          `👑 ${pet.name} has reached **iKON Titan** · CHAPTER 3: TITAN AWAKENS. There is nothing above this.\n`
          + `⚡ Power: ${num(powerOf(pet))}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── not ready ── roast the user ──
      if ((Number(pet.level) || 1) < next.level) {
        const short = next.level - (Number(pet.level) || 1);
        const line = pick([
          'Come back when it can climb a flight of stairs.',
          'Level it. It is not ready. You are not ready.',
          'The stone would be wasted on a pet this small.',
          'Train it. Evolution is not a participation trophy.',
        ]);
        await reply(
          `🔥 **EVOLUTION FAILED — ${pet.name} is not ready**\n`
          + '· · · · · · ·\n'
          + `📊 Needs Level ${next.level}, you are Level ${pet.level} (${short} short).\n`
          + `${next.stone ? `💎 Requires 1x ${STONES[next.stone].emoji} ${STONES[next.stone].name}.\n` : ''}`
          + `${line}\n`
          + `💪 Train with \`!trainpet\`. Stones from \`!petshop\` or \`!petexplore\`.`,
          event.messageID,
        );
        return;
      }

      // ── level reached, need the stone ──
      if (next.stone && !takeStone(pet, next.stone, 1)) {
        await reply(
          `🔥 **EVOLUTION HALTED — missing stone**\n`
          + '· · · · · · ·\n'
          + `📊 Level ${pet.level} ✅ — but you need 1x ${STONES[next.stone].emoji} ${STONES[next.stone].name}.\n`
          + `👛 Buy it for ${kc(STONES[next.stone].price)} with \`!petshop ${next.stone}\`.\n`
          + `🗺️ Or find one in \`!petexplore\` (${Math.round(deepestZone().stones * 100)}% in ${deepestZone().name}).\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── ascend ──
      const before = powerOf(pet);
      pet.basePower = clamp((Number(pet.basePower) || 0) + 150);
      pet.hunger = Math.min(100, clamp(pet.hunger) + 40);
      pet.title = next.title;
      if (next.level >= 100) pet.isTitanPrime = true;
      await save(pet);
      await ledger(userDoc.uid, 'pet:evolve', 0, userDoc.coins, {
        pet: pet.name, title: next.title, level: next.level,
      });

      await reply(
        `🔥 **${next.title.toUpperCase()} — ${pet.name} EVOLVED**\n`
        + '· · · · · · ·\n'
        + `📖 "${next.blurb}"\n`
        + `⚡ Power: ${num(before)} → **${num(powerOf(pet))}** (+150 base)\n`
        + `📊 Level ${pet.level} · Hunger restored to ${clamp(pet.hunger)}\n`
        + (next.level >= 100 ? '👑 **iKON TITAN ASCENDED.** There is no next tier.\n' : `🔥 Next: Level ${(EVOLUTIONS.find((e) => e.level > next.level) || {}).level || '??'} evolution.\n`)
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 6
  // ─────────────────────────────────────────────────────────
  {
    name: 'petshop',
    aliases: [],
    category: 'pets',
    description: '🛒 Feed, evolution stones and Revive Crystals — the whole dangerous supply table',
    usage: '!petshop [item] [qty]',
    hint: 'Food, evolution stones and Revive Crystals. The whole dangerous supply table, and the prices that come with it.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petshop', async () => {
      await react('🛒');
      const catalogue = [
        ...Object.keys(FOODS).map((id) => ({ id, ...FOODS[id] })),
        { id: 'water', name: WATER.name, emoji: WATER.emoji, price: WATER.price, desc: WATER.desc },
        ...Object.keys(STONES).map((id) => ({ id, ...STONES[id] })),
      ];
      const wantId = String(args[0] || '').toLowerCase();

      if (!wantId) {
        const lines = catalogue.map((i) => `${i.emoji} **${i.name}** — ${kc(i.price)}\n   \`!petshop ${i.id} [qty]\``);
        await reply(
          `🛒 **iKON PET SUPPLY**\n`
          + '· · · · · · ·\n'
          + `${lines.join('\n')}\n`
          + `💎 Stones unlock evolution. Crystals bring back the dead.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const item = catalogue.find((i) => i.id === wantId);
      if (!item) {
        await reply(
          `❌ Unknown item \`${wantId}\`. Stock: ${catalogue.map((i) => `\`${i.id}\``).join(', ')}`,
          event.messageID,
        );
        return;
      }

      const qty = Math.max(1, Number.parseInt(args[1], 10) || 1);
      const cost = item.price * qty;
      if ((userDoc.coins || 0) < cost) {
        await reply(`❌ ${qty}x ${item.name} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const isFood = Object.prototype.hasOwnProperty.call(FOODS, item.id);
      const isWater = item.id === 'water';

      const pet = await mainPet(userDoc.uid);
      if (!isFood && !isWater && !pet) {
        await reply('🐾 You need a pet to carry items. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:shop', { item: item.id, qty, cost });

      if (isFood) {
        userDoc.petFood = userDoc.petFood || {};
        userDoc.petFood[item.id] = (userDoc.petFood[item.id] || 0) + qty;
        await save(userDoc);
        await reply(
          `${item.emoji} Bought ${qty}x **${item.name}** for ${kc(cost)}.\n`
          + `🎒 Inventory: ${userDoc.petFood[item.id]}x ${item.name}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      if (isWater) {
        userDoc.petWater = (userDoc.petWater || 0) + qty;
        await save(userDoc);
        await reply(
          `💧 Bought ${qty}x **Water** for ${kc(cost)}.\n`
          + `🎒 Inventory: ${userDoc.petWater}x Water\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      giveStone(pet, item.id, qty);
      await save(pet);
      await reply(
        `🛒 Bought ${qty}x ${item.emoji} **${item.name}** for ${kc(cost)}.\n`
        + `💎 ${pet.name} now holds ${clamp(pet.stones[item.id])}.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + (item.id === 'revive' ? '💀 A dead pet revives for 20,000 + 1 Crystal (or 50,000 bare).\n' : '🔥 Ready for `!petevolve`.\n')
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 7
  // ─────────────────────────────────────────────────────────
  {
    name: 'petexplore',
    aliases: ['explore'],
    category: 'pets',
    description: '🗺️ Send your pet into 5 deadly zones — coins, XP, stones, or injuries',
    usage: '!petexplore [name]',
    hint: 'Five zones, and the deeper ones pay better and hurt worse. A pet can come back carrying nothing but a story.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petexplore', async () => {
      await react('🗺️');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 You have no pet to send anywhere. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\`.`, event.messageID);
        return;
      }

      const last = pet.lastExplore ? new Date(pet.lastExplore).getTime() : 0;
      if (last && Date.now() - last < 3600 * 1000) {
        const left = 3600 * 1000 - (Date.now() - last);
        await reply(
          `😴 ${pet.name} is still out there. It comes back in ${fmt.dur(Math.ceil(left / 1000))}.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }
      if (clamp(pet.thirst == null ? 100 : pet.thirst) < 10) {
        await reply(
          `💧 ${pet.name} is too thirsty to travel (${clamp(pet.thirst == null ? 100 : pet.thirst)}/100 thirst).\n`
          + `🛒 \`!petshop water\``,
          event.messageID,
        );
        return;
      }
      if (clamp(pet.hunger) < 10) {
        await reply(
          `🍖 ${pet.name} is too hungry to travel (${clamp(pet.hunger)}/100 hunger).\n`
          + `🛒 \`!petshop\``,
          event.messageID,
        );
        return;
      }

      const zone = pick(ZONES);
      pet.lastExplore = new Date();
      pet.stats.explores = clamp(pet.stats.explores) + 1;
      pet.hunger = clamp(pet.hunger) - 20;

      // ── the run itself ──
      const coins = rand(50000, 500000);
      const xp = rand(50, 500);

      // 10-ish% stone find, weighted by how deep the zone is.
      const foundStone = Math.random() < Math.max(0.10, zone.stones);
      const stoneId = foundStone ? rollStone() : null;

      // Injury chance scales with the zone's danger.
      const injured = Math.random() < zone.danger / 100;

      await earn(userDoc, coins, 'pet:explore', { zone: zone.name, xp, stone: stoneId });
      const levels = await petXp(pet, xp);
      if (stoneId) giveStone(pet, stoneId, 1);
      await save(pet);
      await refreshPetAchievements(pet);

      const lines = [
        `🗺️ **${pet.name} explored ${zone.emoji} ${zone.name}** · CHAPTER 2: GRIND`,
        '· · · · · · ·',
        `💰 +${kc(coins)}`,
        `✨ +${num(xp)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}`,
        `🍖 Hunger: ${clamp(pet.hunger)}/100`,
      ];
      if (stoneId) lines.push(`💎 Found 1x ${STONES[stoneId].emoji} **${STONES[stoneId].name}**!`);
      else lines.push('💎 No stones this run. Go deeper.');
      if (injured) {
        pet.hunger = clamp(pet.hunger) - 15;
        lines.push('🩹 Your pet came back INJURED (-15 extra hunger).');
      }
      lines.push(`👛 Wallet: ${kc(userDoc.coins)}`);
      lines.push(`📖 ${story()}`);

      await reply(lines.join('\n'), event.messageID);
      if (injured) await save(pet);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 9
  // ─────────────────────────────────────────────────────────
  {
    name: 'petbattle',
    aliases: ['pbattle', 'parena'],
    category: 'pets',
    description: '⚔️ Challenge a hunter — turn-by-turn 5-turn fight, pet skills decide, winner takes 20% + 100 XP',
    usage: '!petbattle <user>',
    hint: '5-turn battle, each pet uses its element skills. Winner takes 20% of loser coins + 100 XP. Feed your pet first — it needs stamina. The target answers with `!petaccept` to take it, or `!petdeny` to refuse.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petbattle', async () => {
      await react('⚔️');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'history') {
        const pets = await Pet.find({ ownerUid: String(userDoc.uid) });
        const lines = pets.map((p) => `🐾 **${p.name}** — W:${clamp(p.stats.wins)} L:${clamp(p.stats.losses)} K:${clamp(p.stats.kills)}`);
        await reply('⚔️ **BATTLE HISTORY**\\n· · · · · · ·\\n' + (lines.length ? lines.join('\\n') : 'No battles yet.'), event.messageID);
        return;
      }
      if (!mongo.isReady()) {
        await reply('💾 The pet arena is closed — The city grid is down right now.', event.messageID);
        return;
      }

      const myPet = await mainPet(userDoc.uid);
      if (!myPet) {
        await reply('🐾 You need a pet to fight with. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      if (!pb.canBattle(myPet)) {
        await reply(
          `⚡ ${myPet.name} has no stamina — you must feed it first.\n`
          + `🍖 \`!petfeed\` refills stamina faster.`,
          event.messageID,
        );
        return;
      }

      const target = await targetOr(reply, event.messageID, args[0], event, 'petbattle', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot duel yourself. The arena has standards.', event.messageID);
        return;
      }

      const theirPet = await mainPet(target.uid);
      if (!theirPet) {
        await reply(`🐾 ${target.name} has no pet. Nothing to fight.`, event.messageID);
        return;
      }
      if (theirPet.isSafe) {
        await reply(
          `🛡️ ${theirPet.name} is in SAFE mode. Protected.\n`
          + `💡 They have to run \`!petsafe off\` before you can challenge them.`,
          event.messageID,
        );
        return;
      }

      // One live challenge per hunter at a time.
      const parked = cache.setPendingBattle(event.threadID, String(target.uid), {
        fromUid: String(event.senderID),
        fromName: userDoc.name,
        threadID: event.threadID,
        expires: Date.now() + 2 * 60 * 1000,
        mode: 'pvp',
      });
      if (!parked) {
        await reply(`⏳ ${target.name} already has a pending challenge. Tell them to answer it.`, event.messageID);
        return;
      }

      await reply(
        `⚔️ **CHALLENGE SENT**\n`
        + '· · · · · · ·\n'
        + `🐾 ${myPet.emoji || '🐉'} ${myPet.name} ⚡${num(powerOf(myPet))} ${pb.elementLabel(myPet.element)}\n`
        + `🎯 vs ${theirPet.emoji || '🐉'} ${theirPet.name} ⚡${num(powerOf(theirPet))} ${pb.elementLabel(theirPet.element)}\n`
        + `⏳ ${target.name} has **2 minutes** to answer with \`!petaccept\` or \`!petdeny\` · CHAPTER 4: SAVAGE WAR.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 10
  // ─────────────────────────────────────────────────────────
  {
    name: 'petaccept',
    aliases: [],
    category: 'pets',
    description: '✅ Accept a pending pet challenge — starts a turn-by-turn fight',
    usage: '!petaccept',
    hint: 'Takes the challenge and starts a turn-by-turn fight. The other hunter is waiting.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ event, userDoc, reply, react }) => guard(reply, event.messageID, 'petaccept', async () => {
      await react('✅');
      if (!mongo.isReady()) {
        await reply('💾 The pet arena is closed — The city grid is down right now.', event.messageID);
        return;
      }

      const challenge = cache.getPendingBattle(event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 No pending challenge for you. Unless it expired.', event.messageID);
        return;
      }
      if (Date.now() >= challenge.expires) {
        cache.clearPendingBattle(event.threadID, String(event.senderID));
        await reply('⌛ That challenge expired. Ask them to send another.', event.messageID);
        return;
      }
      cache.takePendingBattle(event.threadID, String(event.senderID));

      const challenger = await User.findOne({ uid: challenge.fromUid });
      if (!challenger) {
        await reply('❌ The challenger vanished. Fight cancelled.', event.messageID);
        return;
      }

      const myPet = await mainPet(userDoc.uid);
      const theirPet = await mainPet(challenger.uid);
      if (!myPet || !theirPet) {
        await reply('❌ One of the pets is gone now. Fight cancelled.', event.messageID);
        return;
      }
      if (myPet.isSafe) {
        await reply('🛡️ Your pet just went safe. The challenger backs off.', event.messageID);
        return;
      }

      await runBattle(reply, {
        attacker: { user: challenger, pet: theirPet },
        defender: { user: userDoc, pet: myPet },
        quiet: false,
        mode: 'pvp',
        event,
      }, { maxRounds: 5 });
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 11
  // ─────────────────────────────────────────────────────────
  {
    name: 'petdeny',
    aliases: [],
    category: 'pets',
    description: '🚫 Refuse a pet challenge — no shame, only strategy',
    usage: '!petdeny',
    hint: 'No shame and no loss. Refusing is a strategy, not an insult.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ event, userDoc, reply, react }) => guard(reply, event.messageID, 'petdeny', async () => {
      await react('🚫');
      const challenge = cache.getPendingBattle(event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 Nothing to refuse. No challenge is pending for you.', event.messageID);
        return;
      }
      cache.takePendingBattle(event.threadID, String(event.senderID));

      await reply(
        `🚫 **CHALLENGE REFUSED**\n`
        + '· · · · · · ·\n'
        + `🛡️ ${userDoc.name} says no.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 12
  // ─────────────────────────────────────────────────────────
  {
    name: 'petfight',
    aliases: ['pfight', 'stealpet'],
    category: 'pets',
    description: '🔪 REPLY to an unsafe pet owner with this to attack their pet — instant, 1 turn',
    usage: '!petfight (as a reply to the victim\'s message)',
    hint: 'The answer to somebody who challenged you while their pet was unsafe. One turn, and it is instant.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ event, userDoc, reply, react }) => guard(reply, event.messageID, 'petfight', async () => {
      await react('🔪');
      if (!mongo.isReady()) {
        await reply('💾 The arena is closed — The city grid is down right now.', event.messageID);
        return;
      }

      // Who is being attacked? Prefer the reply-to target, then a tag.
      const repliedUid = cache.ownerOfMessage(event.messageReply && event.messageReply.messageID);
      let victimUid = repliedUid || (event.messageReply && event.messageReply.senderID ? String(event.messageReply.senderID) : null);
      let victim = null;

      if (victimUid) victim = await User.findOne({ uid: victimUid });

      if (!victim) {
        // Fall back to a tagged user in the same message.
        const mentioned = event.mentions && Object.keys(event.mentions)[0];
        if (mentioned) {
          victim = await User.findOne({ uid: String(mentioned) });
          victimUid = victim ? String(victim.uid) : null;
        }
      }

      if (!victim || !victimUid) {
        await reply(
          '🔪 **REPLY TO SOMEONE\'S MESSAGE** with `!petfight` to attack their pet.\n'
          + '💡 Targeting only works against an UNSAFE pet. Safe pets are untouchable.\n'
          + '📖 ' + story(),
          event.messageID,
        );
        return;
      }

      if (victimUid === String(event.senderID)) {
        await reply('❌ Attacking your own pet is a cry for help, not a strategy.', event.messageID);
        return;
      }

      const myPet = await mainPet(userDoc.uid);
      if (!myPet) {
        await reply('🐾 You need your own pet to fight with. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (myPet.isSafe) {
        await reply(
          `🛡️ **${myPet.name} IS SAFE.** You can't brawl while your own pet is in hiding.\n`
          + `💡 Turn safe mode off with \`!petsafe off\` to fight again.`,
          event.messageID,
        );
        return;
      }

      const theirPet = await mainPet(victimUid);
      if (!theirPet) {
        await reply(`🐾 ${victim.name} has no pet to attack. Nothing but pride here.`, event.messageID);
        return;
      }
      if (theirPet.isSafe) {
        await reply(
          `🛡️ **${theirPet.name} IS SAFE.** No blood today.\n`
          + `💡 They are paying 500/day for exactly this.`,
          event.messageID,
        );
        return;
      }

      // ── one-turn quick fight: raw power wins ──
      const mine = powerOf(myPet, userDoc);
      const theirs = powerOf(theirPet, victim);
      myPet.stats.battles = clamp(myPet.stats.battles) + 1;
      theirPet.stats.battles = clamp(theirPet.stats.battles) + 1;

      if (mine > theirs) {
        // Attacker wins — the loser's pet dies. Winner takes loot, money, XP.
        myPet.stats.wins = clamp(myPet.stats.wins) + 1;
        myPet.stats.kills = clamp(myPet.stats.kills) + 1;
        theirPet.stats.losses = clamp(theirPet.stats.losses) + 1;

        theirPet.isDead = true;
        theirPet.diedAt = new Date();

        const steal = Math.min(1000, clamp(victim.coins));
        victim.coins = clamp((victim.coins || 0) - steal);
        await earn(userDoc, steal, 'pet:steal', { victim: victimUid, pet: theirPet.name });

        const xpGained = 150 + Math.floor(theirs * 0.3);
        const levelsGained = pb.grantXp(myPet, xpGained);
        const stoneId = rollStone();
        myPet.stones[stoneId] = clamp((myPet.stones[stoneId] || 0) + 1);

        theirPet.hunger = Math.max(0, clamp(theirPet.hunger) - 50);
        myPet.hunger = Math.max(0, clamp(myPet.hunger) - 25);
        myPet.lastBattleAt = new Date();
        theirPet.lastBattleAt = new Date();
        await save(myPet);
        await save(theirPet);
        await save(userDoc);
        await save(victim);
        await ledger(victimUid, 'pet:attacked', -steal, victim.coins, { by: String(userDoc.uid) });

        await reply(
          `⚠️ **UNSAFE PET DETECTED! ${userDoc.name} WON — ${theirPet.name} IS DEAD!**\n`
          + '· · · · · · ·\n'
          + `🐾 ${myPet.emoji} ${myPet.name} ⚡${num(mine)}\n`
          + `💀 vs ${theirPet.emoji} ${theirPet.name} ⚡${num(theirs)}\n`
          + `💸 Stole ${kc(steal)} from ${victim.name}.\n`
          + `💎 Loot: 1x ${STONES[stoneId].emoji} ${STONES[stoneId].name}\n`
          + `⚡ ${myPet.name} gained ${xpGained} XP${levelsGained ? ` → Lv ${myPet.level}` : ''}\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      if (theirs > mine) {
        // Attacker loses — the attacker's pet dies. Victim takes loot, money, XP.
        myPet.stats.losses = clamp(myPet.stats.losses) + 1;
        theirPet.stats.wins = clamp(theirPet.stats.wins) + 1;
        theirPet.stats.kills = clamp(theirPet.stats.kills) + 1;

        myPet.isDead = true;
        myPet.diedAt = new Date();

        const loss = Math.min(1000, clamp(userDoc.coins));
        await spend(userDoc, loss, 'pet:quickfight_loss', { victim: victimUid });
        await earn(victim, loss, 'pet:quickfight_win', { victor: victimUid, pet: myPet.name });

        const xpGained = 150 + Math.floor(mine * 0.3);
        const levelsGained = pb.grantXp(theirPet, xpGained);
        const stoneId = rollStone();
        theirPet.stones[stoneId] = clamp((theirPet.stones[stoneId] || 0) + 1);

        theirPet.hunger = Math.max(0, clamp(theirPet.hunger) - 50);
        myPet.hunger = Math.max(0, clamp(myPet.hunger) - 50);
        myPet.lastBattleAt = new Date();
        theirPet.lastBattleAt = new Date();
        await save(myPet);
        await save(theirPet);
        await save(victim);

        await reply(
          `⚠️ **UNSAFE PET DETECTED! ${victim.name} WON — ${myPet.name} IS DEAD!**\n`
          + '· · · · · · ·\n'
          + `🐾 ${myPet.emoji} ${myPet.name} ⚡${num(mine)} — WEAKER\n`
          + `🛡️ vs ${theirPet.emoji} ${theirPet.name} ⚡${num(theirs)}\n`
          + `💸 You lost ${kc(loss)}.\n`
          + `💎 ${victim.name} looted 1x ${STONES[stoneId].emoji} ${STONES[stoneId].name}\n`
          + `⚡ ${theirPet.name} gained ${xpGained} XP${levelsGained ? ` → Lv ${theirPet.level}` : ''}\n`
          + `🍖 Both pets hunger → ${clamp(myPet.hunger)} / ${clamp(theirPet.hunger)}\n`
          + `💡 Turn safe mode on with \`!petsafe on\` before you post again.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // Exact tie — neither pet wins, neither dies.
      theirPet.hunger = Math.max(0, clamp(theirPet.hunger) - 25);
      myPet.hunger = Math.max(0, clamp(myPet.hunger) - 25);
      myPet.lastBattleAt = new Date();
      await save(myPet);
      await save(theirPet);

      await reply(
        `⚖️ **DRAW — ${myPet.name} and ${theirPet.name} are evenly matched.**\n`
        + '· · · · · · ·\n'
        + `🐾 ${myPet.emoji} ${myPet.name} ⚡${num(mine)}\n`
        + `⚔️ vs ${theirPet.emoji} ${theirPet.name} ⚡${num(theirs)}\n`
        + `🍖 Both pets hunger → ${clamp(myPet.hunger)} / ${clamp(theirPet.hunger)}\n`
        + `💡 No pet dies on a tie. Train up and try again.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 13
  // ─────────────────────────────────────────────────────────
  {
    name: 'petrevive',
    aliases: [],
    category: 'pets',
    description: '💀 Revive a dead pet — 20k + Revive Crystal, or 50k alone. Dead pets vanish after 24h',
    usage: '!petrevive [name]',
    hint: '20,000 and a Revive Crystal, or 50,000 without one. A dead pet is gone for good after 24 hours.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petrevive', async () => {
      await react('💀');
      if (!mongo.isReady()) {
        await reply('💾 The resurrection desk is closed — The city grid is down right now.', event.messageID);
        return;
      }

      // Anything past the 24h window is gone for good.
      const reaped = await reapGraves(Pet, userDoc.uid);
      if (reaped.length) {
        await reply(`🪦 **${reaped.join(', ')}** crossed the 24-hour line and was deleted forever.`, event.messageID);
        return;
      }

      const raw = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
      let pets = [];
      if (!raw) {
        pets = await Pet.find({ ownerUid: String(userDoc.uid), isDead: true }).sort({ diedAt: -1 });
      } else if (/^#?\d+$/.test(raw)) {
        const idx = Number(raw.replace(/^#/, ''));
        const all = await Pet.find({ ownerUid: String(userDoc.uid), isDead: true }).sort({ diedAt: -1 });
        if (idx >= 1 && idx <= all.length) pets = [all[idx - 1]];
      } else if (/^[0-9a-fA-F]{6,24}$/.test(raw)) {
        const p = await Pet.findOne({ ownerUid: String(userDoc.uid), isDead: true, _id: new RegExp('^' + raw, 'i') });
        if (p) pets = [p];
      } else {
        const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        pets = await Pet.find({ ownerUid: String(userDoc.uid), isDead: true, name: new RegExp('^' + esc + '$', 'i') }).sort({ diedAt: -1 });
      }
      if (!pets.length) {
        await reply('💀 You have no dead pet matching that. Your pets are all still breathing.', event.messageID);
        return;
      }
      if (pets.length > 1) {
        const lines = pets.map((p, i) => `  ${i + 1}. 💀 **${p.name}** (id: ${String(p._id).slice(-6)}) — died ${fmt.dur(Math.max(0, (Date.now() - new Date(p.diedAt).getTime()) / 1000))} ago`);
        await reply('⚠️ Multiple dead pets match. Pick one:\n' + lines.join('\n') + '\n🔍 Use `!petrevive #<number>` or `!petrevive <id>`.', event.messageID);
        return;
      }
      const pet = pets[0];

      // Dead long enough that even we cannot bring it back.
      if (graveExpired(pet)) {
        await Pet.deleteOne({ _id: pet._id });
        await reply(`🪦 ${pet.name} was deleted. You were too late by hours.`, event.messageID);
        return;
      }

      const hasCrystal = clamp(pet.stones.revive) > 0;
      const cost = hasCrystal ? 20000 : 50000;
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `💸 Resurrection costs ${kc(cost)}${hasCrystal ? ' (Crystal discount applied)' : ' — buy a Revive Crystal to pay 20,000'}.\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🛒 Crystals: \`!petshop revive\`\n`
          + `⏳ ${pet.name} has ${fmt.dur(Math.max(0, DEAD_PET_TTL_MS - (Date.now() - new Date(pet.diedAt).getTime())) / 1000)} left before it is deleted forever.`,
          event.messageID,
        );
        return;
      }

      await spend(userDoc, cost, 'pet:revive', { pet: pet.name, crystal: hasCrystal });
      if (hasCrystal) takeStone(pet, 'revive', 1);
      pet.isDead = false;
      pet.diedAt = null;
      pet.hunger = 40;
      await save(pet);

      await reply(
        `💀 **${pet.name} IS BACK.** · CHAPTER 6: DEATH & LEGENDS\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)}${hasCrystal ? ' (1x 💠 Revive Crystal used)' : ' — no crystal, full price'}\n`
        + `⚡ Power: ${num(powerOf(pet))}\n`
        + `🍖 Hunger: 40/100 — feed it before someone finds it\n`
        + `🛡️ Safe mode: ${pet.isSafe ? 'ON' : 'OFF ⚠️ still exposed'}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // petdelete — permanently delete a pet (dead or alive)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petdelete',
    aliases: ['deletepet', 'petremove'],
    category: 'pets',
    description: '🗑️ Permanently delete one of your pets — dead or alive, no refunds',
    usage: '!petdelete <name|#id>',
    hint: 'Irreversible. Dead pets can be deleted any time; living pets are deleted immediately. No refunds.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petdelete', async () => {
      await react('🗑️');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline.', event.messageID);
        return;
      }
      const raw = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
      if (!raw) {
        await reply('❌ Usage: `!petdelete <name>` or `!petdelete #<number>`.', event.messageID);
        return;
      }
      let pets = [];
      if (/^#?\d+$/.test(raw)) {
        const idx = Number(raw.replace(/^#/, ''));
        const all = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ equipped: -1, basePower: -1, level: -1 });
        if (idx >= 1 && idx <= all.length) pets = [all[idx - 1]];
      } else if (/^[0-9a-fA-F]{6,24}$/.test(raw)) {
        const p = await Pet.findOne({ ownerUid: String(userDoc.uid), _id: new RegExp('^' + raw, 'i') });
        if (p) pets = [p];
      } else {
        const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        pets = await Pet.find({ ownerUid: String(userDoc.uid), name: new RegExp('^' + esc + '$', 'i') });
      }
      if (!pets.length) {
        await reply(`🐾 No pet matching \`${raw}\`.`, event.messageID);
        return;
      }
      if (pets.length > 1) {
        const lines = pets.map((p, i) => `  ${i + 1}. ${p.isDead ? '💀' : (p.equipped ? '🎯' : '🐾')} **${p.name}** (id: ${String(p._id).slice(-6)})`);
        await reply('⚠️ Multiple pets match. Pick one:\n' + lines.join('\n') + '\n🔍 Use `!petdelete #<number>` or `!petdelete <id>`.', event.messageID);
        return;
      }
      const pet = pets[0];
      await Pet.deleteOne({ _id: pet._id });
      await reply(`🗑️ **${pet.name}** has been deleted permanently.`, event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 14
  // ─────────────────────────────────────────────────────────
  {
    name: 'petfeed',
    aliases: [],
    category: 'pets',
    description: '🍖 Feed your pet a chosen food — fills hunger by the food\'s percentage. Inventory required.',
    usage: '!petfeed <food> [pet name]',
    hint: 'Ten foods in !petshop, each with its own hunger fill. Expensive food fills 100%. You must own the food first — no automatic feeding.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petfeed', async () => {
      await react('🍖');
      const foodId = String(args[0] || '').toLowerCase();
      const petArgs = args.slice(1);
      const food = FOODS[foodId];

      if (!food) {
        const owned = Object.keys(FOODS).filter((id) => (userDoc.petFood || {})[id] > 0);
        const ownedLine = owned.length
          ? `🎒 You own: ${owned.map((id) => `${FOODS[id].emoji} ${id} (${(userDoc.petFood || {})[id]})`).join(', ')}`
          : '🎒 You own no food yet.';
        await reply(
          `❌ Usage: \`!petfeed <food> [pet name]\`\n`
          + `🛒 Foods: ${Object.keys(FOODS).map((id) => `\`${id}\``).join(', ')}\n`
          + `${ownedLine}\n`
          + `🛒 Buy more with \`!petshop\`.`,
          event.messageID,
        );
        return;
      }

      const inv = (userDoc.petFood || {})[foodId] || 0;
      if (inv <= 0) {
        await reply(`❌ You have no ${food.emoji} **${food.name}**. Buy it with \`!petshop ${foodId}\`.`, event.messageID);
        return;
      }

      const pet = await getPet(userDoc.uid, petArgs);
      if (!pet) {
        await reply('🐾 No pet to feed. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petArgs.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\`.`, event.messageID);
        return;
      }
      if (clamp(pet.hunger) >= 100) {
        await reply(`🍖 ${pet.name} is stuffed. Full bar, no appetite.`, event.messageID);
        return;
      }

      // Consume one food from inventory — never automatic.
      userDoc.petFood = userDoc.petFood || {};
      userDoc.petFood[foodId] = (userDoc.petFood[foodId] || 0) - 1;
      pet.hunger = Math.min(100, clamp(pet.hunger) + food.fill);
      pet.lastFeed = new Date();
      pet.feeds = clamp(pet.feeds) + 1;

      // Feed bonus: +1 stamina (capped at STAMINA_MAX).
      const beforeStam = pb.staminaOf(pet);
      pb.restoreStamina(pet, 1);
      const afterStam = pb.staminaOf(pet);
      const stamLine = afterStam > beforeStam
        ? `⚡ Stamina: ${beforeStam} → ${afterStam}/${pb.STAMINA_MAX}\n`
        : '';

      await save(userDoc);
      await save(pet);
      await refreshPetAchievements(pet);

      await reply(
        `🍖 You fed ${pet.name} ${food.emoji} **${food.name}** (+${food.fill}% hunger).\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + stamLine
        + `🎒 ${food.name} left: ${userDoc.petFood[foodId]}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'petwater',
    aliases: [],
    category: 'pets',
    description: '💧 Give your pet water — fills thirst to 100%. Inventory required.',
    usage: '!petwater [pet name]',
    hint: 'Water is bought at !petshop. Without water a pet loses power and can die of thirst.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petwater', async () => {
      await react('💧');
      const petArgs = args.slice();
      const inv = userDoc.petWater || 0;
      if (inv <= 0) {
        await reply('❌ You have no 💧 Water. Buy it with `!petshop water`.', event.messageID);
        return;
      }

      const pet = await getPet(userDoc.uid, petArgs);
      if (!pet) {
        await reply('🐾 No pet to water. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petArgs.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\`.`, event.messageID);
        return;
      }
      if (clamp(pet.thirst == null ? 100 : pet.thirst) >= 100) {
        await reply(`💧 ${pet.name} is not thirsty. Full bar.`, event.messageID);
        return;
      }

      // Consume one water — never automatic.
      userDoc.petWater = (userDoc.petWater || 0) - 1;
      pet.thirst = 100;
      pet.lastWater = new Date();
      await save(userDoc);
      await save(pet);
      await refreshPetAchievements(pet);

      await reply(
        `💧 You gave ${pet.name} **Water**. Thirst filled to 100%.\n`
        + `💧 Thirst: ${clamp(pet.thirst)}/100\n`
        + `🎒 Water left: ${userDoc.petWater}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },


  // ─────────────────────────────────────────────────────────
  // 14.5 — petfood: show your food and water inventory
  // ─────────────────────────────────────────────────────────
  {
    name: 'petfood',
    aliases: ['petinventoryfood', 'food'],
    category: 'pets',
    description: '🍖 Show your pet food and water inventory',
    usage: '!petfood',
    hint: 'Lists every food you own and how many, plus your water. This is the stock that !petfeed and !petwater draw from, so you can check it before you feed.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'petfood', async () => {
      await react('🍖');
      const food = userDoc.petFood || {};
      const owned = Object.keys(FOODS).filter((id) => (food[id] || 0) > 0);
      const water = userDoc.petWater || 0;
      if (!owned.length && water <= 0) {
        await reply(
          '🍖 You have no food or water in your inventory.\n'
          + '🛒 Buy some with `!petshop <food> [qty]` or `!petshop water`.\n'
          + `🍖 Feed with \`!petfeed <food>\` and water with \`!petwater\`.`,
          event.messageID,
        );
        return;
      }
      const lines = owned.map((id) => `${FOODS[id].emoji} ${FOODS[id].name} — ${food[id]}x (fills ${FOODS[id].fill}% hunger)`);
      if (water > 0) lines.push(`💧 Water — ${water}x (fills thirst to 100%)`);
      await reply(
        `🎒 **PET FOOD & WATER**\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `🍖 Feed with \`!petfeed <food> [pet]\`. 💧 Water with \`!petwater [pet]\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 15
  // ─────────────────────────────────────────────────────────
  {
    name: 'trainpet',
    aliases: [],
    category: 'pets',
    description: '💪 Train your pet — XP, power growth, and the occasional accident',
    usage: '!trainpet [name]',
    hint: 'XP and power growth for the pet, with the occasional accident. The accident is the point of the command.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'trainpet', async () => {
      await react('💪');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to train. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (clamp(pet.thirst == null ? 100 : pet.thirst) < 20) {
        await reply(
          `💧 ${pet.name} is too thirsty to train (${clamp(pet.thirst == null ? 100 : pet.thirst)}/100 thirst).\n`
          + `🛒 \`!petshop water\` first.`,
          event.messageID,
        );
        return;
      }
      if (clamp(pet.hunger) < 20) {
        await reply(
          `🍖 ${pet.name} is too hungry to train (${clamp(pet.hunger)}/100).\n`
          + `🛒 \`!petshop\` first.`,
          event.messageID,
        );
        return;
      }

      const xp = rand(60, 220);
      pet.hunger = clamp(pet.hunger) - 15;
      pet.trains = clamp(pet.trains) + 1;
      const before = powerOf(pet);
      const levels = await petXp(pet, xp);
      await save(pet);
      await refreshPetAchievements(pet);
      await ledger(userDoc.uid, 'pet:train', 0, userDoc.coins, { pet: pet.name, xp, levels });

      await reply(
        `💪 **${pet.name} trained all morning.** CHAPTER 2: GRIND\n`
        + '· · · · · · ·\n'
        + `✨ +${num(xp)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`
        + `⚡ Power: ${num(before)} → **${num(powerOf(pet))}**\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },
// ─────────────────────────────────────────────────────────
  // 17
  // ─────────────────────────────────────────────────────────
  {
    name: 'petlist',
    aliases: [],
    category: 'pets',
    description: '🐉 The bestiary — all fifty buyable pets, by rarity',
    usage: '!petlist [1 | 2 | rarity | all]',
    hint: 'Opens on part 1, one rarity at a time. `!petlist 2` for the next rarity, `!petlist divine` for the shortlist.',
    cooldown: 15,
    // Part 1 and part 2 are two different answers to two different questions, so
    // they get a bucket each. A single shared bucket meant the follow-up the
    // footer literally asks for — "send !petlist 2" — came back as "Cooldown:
    // wait 15s", which is the bot refusing the request it just made. Asking for
    // a rarity is its own bucket for the same reason.
    cooldownKey: (args) => {
      const ask = bestiaryAsk(args && args[0], bestiaryParts().length);
      if (ask.kind === 'part') return `petlist:part${ask.n}`;
      if (ask.kind === 'all') return 'petlist:all';
      if (ask.kind === 'rarity') return `petlist:${ask.key}`;
      return 'petlist:unknown';
    },
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, config }) => guard(reply, event.messageID, 'petlist', async () => {
      await react('🐉');
      const parts = bestiaryParts();
      const ask = bestiaryAsk(args[0], parts.length);

      if (ask.kind === 'bad') {
        await reply(
          `❓ There is no part \`${String(args[0]).trim().toLowerCase()}\` — the bestiary is ${parts.length} parts.\n`
          + `Try \`${config.PREFIX}petlist\` for part 1 or \`${config.PREFIX}petlist 2\` for the rest.`,
          event.messageID,
        );
        return;
      }

      if (ask.kind === 'rarity') {
        // A shortlist beats a wall of 50 lines, so asking for a rarity gives
        // the pets that are actually in it rather than everything else too.
        // BY_KEY is the Map, not `get` — get() deliberately falls back to the
        // bottom rung for anything it does not recognise, so it can never
        // report an unknown rarity and the guard below would never fire.
        if (!rarity.BY_KEY.has(ask.key)) {
          await reply(`❓ No rarity called \`${ask.key}\`. Try: ${rarity.LADDER.map((r) => `\`${r.key}\``).join(', ')}, or \`all\``, event.messageID);
          return;
        }
        const picked = DANGEROUS_PETS.filter((p) => p.rarity === ask.key);
        if (!picked.length) {
          await reply(`📭 Nothing in ${ask.key} yet.`, event.messageID);
          return;
        }
        const lines = picked.map((p) => (
          `${p.emoji} **${p.name}** ⚡${num(p.power)} · ${kc(p.price)} · 🔒Lv${p.level}\n   \`!adopt ${p.id}\``
        ));
        await reply(
          `${rarity.symbol(ask.key)} **${rarity.get(ask.key).label} — ${picked.length} of ${DANGEROUS_PETS.length}**\n`
          + '· · · · · · ·\n'
          + `${lines.join('\n')}\n`
          + `↩️ \`${config.PREFIX}petlist\` — back to part 1`,
          event.messageID,
        );
        return;
      }

      // The catalogue. Ids alone are not a catalogue — a player cannot tell what
      // `ratking` costs or how strong it is without a second command — so every
      // pet gets its name, emoji, power, price and the exact command that buys
      // it. It runs long, so it goes out one rarity per message rather than in
      // one body that Messenger truncates.
      const shown = ask.kind === 'all' ? parts : [parts[ask.n - 1]].filter(Boolean);

      /**
       * One part of the ladder: a page per rarity, then a footer that says
       * exactly how to get whatever was left out.
       *
       * @param {object} part an entry from bestiaryParts()
       * @param {boolean} opening true for the first message of the run
       */
      const sendPart = async (part, opening) => {
        const span = part.rungs.map((r) => r.label.toLowerCase()).join(' → ');
        for (let i = 0; i < part.rungs.length; i += 1) {
          const g = part.rungs[i];
          const lines = g.pets.map((p) => (
            `${p.emoji} **${p.name}** ⚡${num(p.power)} · ${kc(p.price)} · 🔒Lv${p.level}\n   \`!adopt ${p.id}\``
          ));
          const head = opening && i === 0
            ? `🐉 **iKON BESTIARY — ${DANGEROUS_PETS.length} DANGEROUS PETS**\n`
              + `📖 ${parts.length} parts · part ${part.n} of ${part.of} · ${span} · every one is buyable with \`!adopt <id>\`\n`
            : `🐉 **BESTIARY ${part.n}/${part.of}** · ${g.symbol} ${g.label.toUpperCase()} · ${g.pets.length} of ${DANGEROUS_PETS.length}\n`;
          // eslint-disable-next-line no-await-in-loop
          await reply(`${head}· · · · · · ·\n${lines.join('\n')}`, event.messageID);
          // eslint-disable-next-line no-await-in-loop
          if (i < part.rungs.length - 1) await wait(400);
        }

        // One rarity at a time, so the next one is named and asked for by
        // number. The footer names the next part and the command that asks
        // for it, because "there is more" is an insult and an instruction is
        // not. `next` only ever means the part after this one, so it is
        // offered from part 1 and nowhere else.
        const other = parts.find((p) => p.n === part.n + 1);
        const rest = other
          ? `➡️ **Part ${other.n} of ${other.of}** — ${other.pets.length} more pets: `
            + `${other.rungs.map((r) => `\`${config.PREFIX}petlist ${r.key}\``).join(', ')}\n`
            + `　 ask for it with \`${config.PREFIX}petlist ${other.n}\``
            + `${ask.kind === 'all' || other.n !== 2 ? '' : ' or `!petlist next`'}\n`
            + (part.n > 1 ? `↩️ \`${config.PREFIX}petlist 1\` — back to the start\\n` : '')
          : `✅ That is all ${DANGEROUS_PETS.length} of them.\\n`;
        await reply(
          `· · · · · · ·\n`
          + `🐉 Part ${part.n}: ${part.pets.length} of ${DANGEROUS_PETS.length} pets.\n`
          + (rest ? `${rest}` : `✅ That is all ${DANGEROUS_PETS.length} of them.\n`)
          + `🔎 \`${config.PREFIX}petlist <rarity>\` — one rarity at a time\n`
          + `🥚 Starter dragon: \`${config.PREFIX}adopt starter\` (1,000)\n`
          + `💡 Divine pets are one of one — price is the smallest part of getting one.`,
          event.messageID,
        );
      };

      for (let i = 0; i < shown.length; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sendPart(shown[i], i === 0);
        // eslint-disable-next-line no-await-in-loop
        if (i < shown.length - 1) await wait(400);
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 18
  // ─────────────────────────────────────────────────────────
  {
    name: 'petbreed',
    aliases: [],
    category: 'pets',
    description: '🧬 Breed two Level 30+ pets for 50k — offspring inherits the stronger bloodline',
    usage: '!petbreed <name1> <name2>',
    hint: 'Two level 30+ pets, 50,000, and the offspring takes the stronger bloodline. One of them does not survive it.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbreed', async () => {
      await react('🧬');
      if (!mongo.isReady()) {
        await reply('💾 The breeding lab is offline.', event.messageID);
        return;
      }

      const [a, b] = args;
      if (!a || !b) {
        await reply('❌ Usage: `!petbreed <name1> <name2>` — both pets must be Level 30+.', event.messageID);
        return;
      }
      if (a.toLowerCase() === b.toLowerCase()) {
        await reply('❌ You cannot breed a pet with itself. Find a second pet.', event.messageID);
        return;
      }

      const owned = await Pet.find({ ownerUid: String(userDoc.uid), isDead: false });
      const find = (ref) => {
        const safe = String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return owned.find((p) => p.name.match(new RegExp(`^${safe}$`, 'i')));
      };
      const parentA = find(a);
      const parentB = find(b);

      if (!parentA || !parentB) {
        await reply('❌ Both pets must be yours and alive. Check `!petlist` of your pets with `!pet`.', event.messageID);
        return;
      }
      if (clamp(parentA.level) < 30 || clamp(parentB.level) < 30) {
        await reply(
          `📊 Both pets need Level 30+.\n`
          + `${parentA.name}: Lv ${parentA.level} · ${parentB.name}: Lv ${parentB.level}\n`
          + `💪 Train them with \`!trainpet\`.`,
          event.messageID,
        );
        return;
      }

      const cost = 50000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 Breeding costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:breed', { parents: [parentA.name, parentB.name] });

      // Child inherits the stronger bloodline, minus a small mutation.
      const stronger = powerOf(parentA) >= powerOf(parentB) ? parentA : parentB;
      const mutation = pick(['Feral', 'Ancient', 'Voidborn', 'Solar', 'Abyssal']);
      const childPower = clamp(Math.floor((Number(stronger.basePower) || 0) * 0.7) + rand(50, 250));
      const child = await Pet.create({
        ownerUid: String(userDoc.uid),
        ownerName: ownerNameOf(userDoc),
        name: await uniquePetName(userDoc.uid, `${mutation} ${stronger.name.split(' ').slice(-1)[0]}cub`),
        type: stronger.type,
        basePower: childPower,
        level: 1,
        hunger: 80,
        isSafe: true,
      });

      // The parents stay alive and keep the record, so breeding is a repeatable
      // achievement path and not a one-off deletion.
      parentA.breeds = clamp(parentA.breeds) + 1;
      parentB.breeds = clamp(parentB.breeds) + 1;
      await save(parentA);
      await save(parentB);
      await refreshPetAchievements(parentA);
      await refreshPetAchievements(parentB);

      await reply(
        `🧬 **A NEW PET WAS BORN** · CHAPTER 5: LOVE & BABY TITANS\n`
        + '· · · · · · ·\n'
        + `🥚 ${child.name}\n`
        + `⚡ Base power: ${num(childPower)} (inherited from ${stronger.name})\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `🍖 Hunger: 80/100\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 19
  // ─────────────────────────────────────────────────────────
  {
    name: 'petegg',
    aliases: ['egg'],
    category: 'pets',
    description: '🥚 Hatch a mystery egg in 24h — the roll decides your bloodline',
    usage: '!petegg',
    hint: 'Twenty-four hours, and the roll decides what is inside. An egg is the cheapest way to a good bloodline.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'petegg', async () => {
      await react('🥚');
      if (!mongo.isReady()) {
        await reply('💾 The hatchery is offline.', event.messageID);
        return;
      }

      const eggs = await Pet.find({ ownerUid: String(userDoc.uid), isDead: false, type: 'egg' });
      const hatching = eggs[0];
      if (hatching) {
        const ready = hatching.createdAt && (Date.now() - new Date(hatching.createdAt).getTime() > 24 * 3600 * 1000);
        if (!ready) {
          const left = 24 * 3600 * 1000 - (Date.now() - new Date(hatching.createdAt).getTime());
          await reply(
            `🥚 Your egg is still wobbling. Hatches in ${fmt.dur(Math.ceil(left / 1000))}.\n`
            + `📖 ${story()}`
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          return;
        }

        // Hatch it.
        const roll = Math.random();
        let spec;
        if (roll < 0.5) spec = PET_BY_ID.get(pick(['voidreaver', 'bloodfang', 'necrotitan', 'obsidian']));
        else if (roll < 0.85) spec = PET_BY_ID.get(pick(['infernal', 'thunder', 'frost', 'venom']));
        else spec = PET_BY_ID.get(pick(['kraken', 'shadowlord', 'doomhowl', 'nightmare', 'chaos']));

        hatching.name = await uniquePetName(userDoc.uid, spec.name);
        hatching.type = spec.id;
        hatching.element = pb.elementFor(spec.id);
        hatching.basePower = spec.power;
        hatching.emoji = spec.emoji;
        hatching.level = 1;
        hatching.xp = 0;
        hatching.hunger = 100;
                 hatching.markModified('name');
         hatching.markModified('type');
         try { await hatching.save(); } catch (e) { console.error('[petegg] hatch save failed:', e && e.message); }

        await reply(
          `🥚💥 **THE EGG HATCHED** · CHAPTER 1: BORN FROM EGG\n`
          + '· · · · · · ·\n'
          + `${spec.emoji} **${hatching.name}** ⚡${num(powerOf(hatching))}\n`
          + `📖 "${spec.lore}"\n`
          + `🍖 Hunger: 100/100 · 🛡️ Safe mode ON\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const cost = 5000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 A mystery egg costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      await spend(userDoc, cost, 'pet:egg', {});

      const egg = await Pet.create({
        ownerUid: String(userDoc.uid),
        ownerName: ownerNameOf(userDoc),
        name: await uniquePetName(userDoc.uid, 'Mystery Egg'),
        type: 'egg',
        basePower: 0,
        level: 1,
        hunger: 100,
        isSafe: true,
      });

      await reply(
        `🥚 You bought a **Mystery Egg** for ${kc(cost)}.\n`
        + '· · · · · · ·\n'
        + `⏳ It hatches in 24 hours. Come back with \`!petegg\`.\n`
        + `📖 Common bloodlines are cheap here. So are the good ones.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20
  // ─────────────────────────────────────────────────────────
  {
    name: 'pethunt',
    aliases: [],
    category: 'pets',
    description: '🗡️ Send your pet hunting — it brings back loot, coins, and occasionally trouble',
    usage: '!pethunt [name]',
    hint: 'The pet goes out and comes back with loot, coins, and the occasional trouble. It is their job now.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pethunt', async () => {
      await react('🗡️');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to send hunting. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      // Stamina gate — one charge per hunt.
      if (!pb.canBattle(pet)) {
        await reply(
          `⚡ ${pet.name} has no stamina — you must feed it first.\n`
          + `🍖 \`!petfeed\` refills stamina faster.`,
          event.messageID,
        );
        return;
      }

      // Spawn a wild species scaled to the hunter.
      const wild = pb.wildSpecies(pet);
      const wildPet = {
        name: wild.name,
        emoji: wild.emoji,
        element: wild.element,
        basePower: wild.basePower,
        level: wild.level,
        type: wild.type,
        stats: { battles: 0, wins: 0, losses: 0, kills: 0, explores: 0 },
        skillTier: 0,
        form: 0,
      };

      await reply(
        `🔍 **${pet.name} ${pet.emoji || '🐉'} encountered ${wild.emoji} ${wild.name}**\n`
        + '· · · · · · ·\n'
        + `⚡ Your power: ${num(powerOf(pet))} (${pb.ELEMENT_EMOJI[pet.element] || '❓'})\n`
        + `🦹 Wild power: ${num(pb.battlePower(wildPet))} (${pb.ELEMENT_EMOJI[wild.element] || '❓'})\n`
        + `🔥 Engaging...`,
        event.messageID,
      );
      await wait(800);

      // Run the battle — wild pet may flee. Stamina is only spent when the
      // fight actually happens, not when the wild pet runs.
      const result = await runBattle(reply, {
        attacker: { user: userDoc, pet },
        defender: { user: { uid: '', name: 'Wild', coins: 0 }, pet: wildPet },
        mode: 'hunt',
        event,
      }, { wild: true });

      if (!result) {
        await reply('⚔️ The wild ' + wild.name + ' got away!', event.messageID);
        return;
      }

      pb.spendStamina(pet);
      // Brief cooldown so it's not spammable.
      pet.lastBattleAt = new Date();

      if (result.winner === 'a') {
        // Victory — try to catch the wild pet.
        const chance = pb.catchChance(pet, wild);
        const didCatch = Math.random() < chance;

        pet.stats = pet.stats || {};
        pet.stats.kills = clamp(pet.stats.kills) + 1;
        const xpGained = 100;
        const levels = pb.grantXp(pet, xpGained);
        const evolved = pb.evolveIfReady(pet);

        let msg = `🗡️ **Hunt complete!** CHAPTER 2: GRIND ${didCatch ? 'CAUGHT ' + wild.emoji + ' ' + wild.name + '!' : wild.emoji + ' ' + wild.name + ' escaped.'}\n`;
        msg += '· · · · · · ·\n';
        msg += `✨ +${num(xpGained)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`;
        if (evolved) msg += `🔮 **${pet.name} evolved!**\n`;
        msg += `⚡ Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`;

        if (didCatch) {
          const caught = await Pet.create({
            ownerUid: String(userDoc.uid),
            ownerName: ownerNameOf(userDoc),
            name: await uniquePetName(userDoc.uid, wild.name),
            type: wild.type,
            element: wild.element,
            basePower: wild.basePower,
            level: wild.level,
            hunger: 80,
            isSafe: true,
            isDead: false,
          });
          msg += `🐾 **${caught.emoji || wild.emoji} ${caught.name}** joined your menagerie!\n`;
          await earn(userDoc, 300, 'pet:hunt', { pet: wild.name, caught: true });
        } else {
          const loot = rand(200, 800) + Math.floor(powerOf(pet) * 0.4);
          await earn(userDoc, loot, 'pet:hunt', { pet: pet.name, wild: wild.name });
          msg += `💰 Loot: ${kc(loot)}\n`;
        }
        msg += `👛 Wallet: ${kc(userDoc.coins)}\n`;
        msg += `📖 ${story()}`;

        await save(pet);
        await reply(msg, event.messageID);
      } else {
        // Lost the hunt.
        const catchChance = pb.catchChance(pet, wild);
        const loot = rand(50, 200);
        await earn(userDoc, loot, 'pet:hunt_fail', { pet: pet.name, wild: wild.name });
        pet.hunger = Math.max(0, clamp(pet.hunger) - 30);
        await save(pet);
        await reply(
          `💀 ${pet.emoji || '🐉'} ${pet.name} was bested by ${wild.emoji} ${wild.name}!\n`
          + '· · · · · · ·\n'
          + `💰 Scrounged ${kc(loot)} from the fight.\n`
          + `🍖 Hunger: ${clamp(pet.hunger)}/100\n${progressBar(clamp(pet.hunger))}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 21
  // ─────────────────────────────────────────────────────────
  {
    name: 'petheist',
    aliases: [],
    category: 'pets',
    description: '🕵️ Three-hunter crew job — tag 2 allies, share the vault split 50/25/25',
    usage: '!petheist <user1> <user2>',
    hint: 'A three-hunter job: tag two allies and the vault splits 50/25/25. It only works if all three turn up.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petheist', async () => {
      await react('🕵️');
      const [refA, refB] = args;
      if (!refA || !refB) {
        await reply('❌ Usage: `!petheist <user1> <user2>` — a heist needs a crew of three.', event.messageID);
        return;
      }

      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 You need a pet for a crew job. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      const a = await resolveTarget(refA, event, api);
      const b = await resolveTarget(refB, event, api);
      if (!a || !b) {
        await reply('❌ Both crew members must be taggable hunters. Try again.', event.messageID);
        return;
      }
      if ([String(a.uid), String(b.uid)].includes(String(event.senderID))
        || String(a.uid) === String(b.uid)) {
        await reply('❌ The crew must be three different hunters.', event.messageID);
        return;
      }

      // Every pet must be alive; safe mode is fine, this is a crew job.
      const crewPets = await Promise.all([mainPet(a.uid), mainPet(b.uid)]);
      if (!crewPets[0] || !crewPets[1]) {
        await reply('❌ Both crew members need a living pet. Recruiting failed.', event.messageID);
        return;
      }

      const crewPower = powerOf(pet) + powerOf(crewPets[0]) + powerOf(crewPets[1]);
      const tier = crewPower > 4000 ? 'THE iKON VAULT' : crewPower > 2000 ? 'the casino reserve' : 'a street strongbox';

      const roll = Math.random();
      if (roll < 0.25) {
        const penalty = 1500;
        await spend(userDoc, penalty, 'pet:heist_fail', { tier });
        pet.hunger = Math.max(0, clamp(pet.hunger) - 30);
        await save(pet);
        await reply(
          `🚨 **THE HEIST FAILED**\n`
          + '· · · · · · ·\n'
          + `🕵️ Your crew tried ${tier} and got made.\n`
          + `💸 Bail: ${kc(penalty)}\n`
          + `🍖 ${pet.name} hunger → ${clamp(pet.hunger)}/100\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const haul = rand(6000, 24000) + Math.floor(crewPower * 3);
      const mine = Math.floor(haul * 0.5);
      const shareA = Math.floor(haul * 0.25);
      const shareB = haul - mine - shareA;

      await earn(userDoc, mine, 'pet:heist', { tier, haul, crew: [a.uid, b.uid] });
      await earn(a, shareA, 'pet:heist_share', { from: String(event.senderID), crew: [String(b.uid)] });
      await earn(b, shareB, 'pet:heist_share', { from: String(event.senderID), crew: [String(a.uid)] });

      pet.stats.kills = clamp(pet.stats.kills) + 1;
      await save(pet);
      await ledger(String(a.uid), 'pet:heist_share', shareA, a.coins, { crew: [String(event.senderID), String(b.uid)] });
      await ledger(String(b.uid), 'pet:heist_share', shareB, b.coins, { crew: [String(event.senderID), String(a.uid)] });

      await reply(
        `🕵️ **THE HEIST CAME OFF CLEAN** · CHAPTER 4: SAVAGE WAR\n`
        + '· · · · · · ·\n'
        + `🎯 Target: ${tier}\n`
        + `💰 Haul: ${kc(haul)}\n`
        + `👛 You: ${kc(mine)}\n`
        + `👛 ${a.name}: ${kc(shareA)}\n`
        + `👛 ${b.name}: ${kc(shareB)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22
  // ─────────────────────────────────────────────────────────
  {
    name: 'petgift',
    aliases: [],
    category: 'pets',
    description: '🎁 Gift 1000 coins of care to another hunter — feeds and heals their pet',
    usage: '!petgift <user>',
    hint: '1,000 coins of care, spent on somebody else\'s pet. It feeds and heals it, and it is not the same as sending money.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petgift', async () => {
      await react('🎁');
      const target = await targetOr(reply, event.messageID, args[0], event, 'petgift', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Gifting yourself is just feeding your own pet. Use `!petfeed`.', event.messageID);
        return;
      }

      const cost = 1000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 A care package costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const theirPet = await mainPet(target.uid);
      if (!theirPet) {
        await reply(`🐾 ${target.name} has no pet. Your gift would be wasted.`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:gift', { to: target.uid });
      theirPet.hunger = Math.min(100, clamp(theirPet.hunger) + 40);
      pb.restoreStamina(theirPet, 1);
      await save(theirPet);
      await ledger(String(target.uid), 'pet:gift_received', 0, target.coins, { from: String(userDoc.uid), amount: cost });

      await reply(
        `🎁 You sent ${target.name} a care package worth ${kc(cost)}.\n`
        + '· · · · · · ·\n'
        + `🍖 ${theirPet.name} hunger → ${clamp(theirPet.hunger)}/100\n`
        + `⚡ ${theirPet.name} stamina +1\n`
        + `👛 Your wallet: ${kc(userDoc.coins)}\n`
        + `💚 Crew looks loyal. ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.5 — petgive (transfer pet ownership to a friend)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petgive',
    aliases: ['giftpet', 'pettotransfer'],
    category: 'pets',
    description: '🎁 Give one of your pets to another hunter — transfers ownership',
    usage: '!petgive <pet name> <user>',
    hint: 'Hand your pet over to a friend. The pet leaves your menagerie and joins theirs. Cannot gift dead or equipped pets.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petgive', async () => {
      await react('🎁');
      if (!args[0] || !args[1]) {
        await reply(
          '❌ Usage: `!petgive <pet name> <user>`\n'
          + `💡 Example: \`!petgive "Tiny Dragon" @Alice\`\n`
          + `📜 Use \`!petinventory\` to see your pets.\n`,
          event.messageID,
        );
        return;
      }

      // Resolve the pet name (everything except the last arg) and the target user (last arg).
      const petName = args.slice(0, -1).join(' ');
      const targetRef = args[args.length - 1];

      const target = await targetOr(reply, event.messageID, targetRef, event, 'petgive', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot give a pet to yourself.', event.messageID);
        return;
      }

      const pet = await getPet(userDoc.uid, petName);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${petName}\`. Use \`!petinventory\` to see your pets.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead and cannot be gifted. Revive it first with \`!petrevive\`.`, event.messageID);
        return;
      }

      // Receiver cannot have more than 5 living pets.
      const owned = await Pet.countDocuments({ ownerUid: String(target.uid), isDead: false });
      if (owned >= 5) {
        await reply(
          `🚫 ${target.name} already houses ${owned} pets — iKON City's zoning limit is five.\n`
          + `💡 They need to release one with \`!petrelease <name>\` first.`,
          event.messageID,
        );
        return;
      }

      // Unequip if it is the active battle pet, and drop safe mode for the new owner.
      if (pet.equipped) {
        pet.equipped = false;
      }
      pet.ownerUid = String(target.uid);
      pet.ownerName = ownerNameOf(target);
      pet.isSafe = true;
      pet.lastRentPaid = null;

      await save(pet);

      await reply(
        `🎁 **You gave ${pet.emoji || '🐉'} ${pet.name} to ${target.name}!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚡ Power: ${num(powerOf(pet))} · Lv ${pet.level}\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `🛡️ Safe mode ON for the new owner — they can run \`!petsafe off\` to expose it.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.7 — petrename (rename a pet)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petrename',
    aliases: ['renamepet'],
    category: 'pets',
    description: '📛 Rename one of your pets — 500 K-Cash',
    usage: '!petrename <name> <new name>',
    hint: 'Costs 500 K-Cash. Cannot rename dead pets. `!petrename #2 NewName` renames pet number 2.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petrename', async () => {
      await react('📛');
      if (!args[0] || !args[1]) {
        await reply('❌ Usage: `!petrename <name> <new name>`', event.messageID);
        return;
      }

      // All args except the last form the pet name; the last arg is the new name.
      // `!petrename tiny dragon danger` renames pet "tiny dragon" to "danger".
      // `!petrename #2 danger` renames pet number 2 to "danger".
      const petName = args.slice(0, -1).join(' ');
      const newName = args[args.length - 1];

      const pet = await getPet(userDoc.uid, petName);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${petName}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 Cannot rename a dead pet.`, event.messageID);
        return;
      }

      if (newName.length < 1 || newName.length > 30) {
        await reply('❌ Pet name must be between 1 and 30 characters.', event.messageID);
        return;
      }

      const cost = 500;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Renaming costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const oldName = pet.name;
      await spend(userDoc, cost, 'pet:rename', { pet: oldName, newName });
      pet.name = newName;
      await save(pet);

      await reply(
        `📛 **Renamed ${oldName} → ${newName}!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.8 — pettrade (trade pet + optional coins with another hunter)
  // ─────────────────────────────────────────────────────────
  {
    name: 'pettrade',
    aliases: ['tradepet'],
    category: 'pets',
    description: '🤝 Trade a pet with another hunter — optional coins/money side-payment',
    usage: '!pettrade <pet name> <user> [coins]',
    hint: 'Both pets must be alive, unsafe, and unequipped. Optional coin amount travels with the trade.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'pettrade', async () => {
      await react('🤝');
      if (!args[0] || !args[1]) {
        await reply(
          '❌ Usage: `!pettrade <pet name> <user> [coins]`\n'
          + `💡 Example: \`!pettrade "Tiny Dragon" @Alice 5000\`\n`,
          event.messageID,
        );
        return;
      }

      // Last arg is either a user mention/ID or a coin amount
      const lastArg = args[args.length - 1];
      let coinAmount = 0;
      let targetRef = lastArg;

      // If last arg looks like a number, it's coins; the user is second-to-last
      const coinMatch = String(lastArg).match(/^\d+$/);
      if (coinMatch && args.length >= 3) {
        coinAmount = Number(lastArg);
        targetRef = args[args.length - 2];
        // Rebuild pet name from everything before targetRef
      }

      const petName = args.slice(0, args.length - (coinAmount > 0 ? 2 : 1)).join(' ');

      const target = await targetOr(reply, event.messageID, targetRef, event, 'pettrade', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot trade with yourself.', event.messageID);
        return;
      }

      const pet = await getPet(userDoc.uid, petName);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${petName}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead and cannot be traded.`, event.messageID);
        return;
      }
      if (pet.equipped) {
        await reply(`⚔️ ${pet.name} is equipped. Unequip it first with \`!petequip\`.`, event.messageID);
        return;
      }
      if (pet.forSale) {
        await reply(`🏷️ ${pet.name} is on the pet market. Unlist it first.`, event.messageID);
        return;
      }
      if (pet.isSafe) {
        await reply(`🛡️ ${pet.name} is in safe mode. Turn it off with \`!petsafe off\` first.`, event.messageID);
        return;
      }

      // Receiver cannot have more than 5 living pets.
      const owned = await Pet.countDocuments({ ownerUid: String(target.uid), isDead: false });
      if (owned >= 5) {
        await reply(`🚫 ${target.name} already has 5 pets — zoning limit reached.`, event.messageID);
        return;
      }

      // Validate coin payment
      if (coinAmount > 0 && clamp(userDoc.coins || 0) < coinAmount) {
        await reply(`💸 You only have ${kc(clamp(userDoc.coins || 0))} — cannot pay ${kc(coinAmount)}.`, event.messageID);
        return;
      }

      // Execute the trade
      pet.ownerUid = String(target.uid);
      pet.ownerName = ownerNameOf(target);
      pet.isSafe = true;
      pet.equipped = false;
      await save(pet);

      if (coinAmount > 0) {
        await spend(userDoc, coinAmount, 'pet:trade', { to: target.uid, pet: pet.name });
        await credit(target, coinAmount, 'pet:trade', { from: String(userDoc.uid), pet: pet.name });
        await save(target);
      }

      await reply(
        `🤝 **Pet Trade Complete!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🐾 ${pet.emoji || '🐉'} ${pet.name} → ${target.name}\n`
        + `⚡ Power: ${num(powerOf(pet))} · Lv ${pet.level}\n`
        + (coinAmount > 0 ? `💸 ${kc(coinAmount)} → ${target.name}\n` : '')
        + `🛡️ Safe mode ON for the new owner.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.9 — petsell (list pet on the market)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petsell',
    aliases: ['listpet'],
    category: 'pets',
    description: '🏷️ List your pet on the pet market for sale',
    usage: '!petsell <name> <price>',
    hint: 'Sets a price in K-Cash. Other hunters can buy it with !petbuy. 5% listing fee. The price is the LAST argument, so names with spaces work: `!petsell Tiny Dragon 5000`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petsell', async () => {
      await react('🏷️');
      if (!args[0]) {
        await reply('❌ Usage: `!petsell <pet name> <price>` — the name may have spaces, the price is the last argument.', event.messageID);
        return;
      }
      // The last argument is always the price; everything before it is the
      // (possibly multi-word) pet name. Splitting on the last arg keeps
      // "!petsell Tiny Dragon 5000" working instead of looking for a pet
      // named "Tiny Dragon 5000".
      const price = Number(args[args.length - 1]);
      const nameArgs = args.slice(0, -1);
      if (!Number.isFinite(price) || price < 1000) {
        await reply('❌ Minimum listing price is 1,000 K-Cash. Usage: `!petsell <pet name> <price>`.', event.messageID);
        return;
      }
      const pet = await getPet(userDoc.uid, nameArgs);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${nameArgs.join(' ')}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, nameArgs.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 Cannot list a dead pet.`, event.messageID);
        return;
      }
      if (pet.equipped) {
        await reply(`⚔️ ${pet.name} is equipped. Unequip it first.`, event.messageID);
        return;
      }
      if (pet.forSale) {
        await reply(`🏷️ ${pet.name} is already on the market for ${kc(pet.salePrice)}.`, event.messageID);
        return;
      }

      const fee = Math.floor(price * 0.05);
      if (clamp(userDoc.coins || 0) < fee) {
        await reply(`💸 Listing fee is ${kc(fee)} (5%). Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, fee, 'pet:market_list', { pet: pet.name, price });
      pet.forSale = true;
      pet.salePrice = price;
      pet.saleListedBy = String(userDoc.uid);
      pet.saleListedAt = new Date();
      await save(pet);

      await reply(
        `🏷️ **${pet.name} listed on the Pet Market!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `💰 Price: ${kc(price)}\n`
        + `💸 Listing fee (5%): ${kc(fee)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `💡 Others can buy it with \`!petbuy ${pet.name}\`\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.10 — petbuy (buy a listed pet from the market)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petbuy',
    aliases: ['buypet'],
    category: 'pets',
    description: '🛒 Buy a pet listed on the pet market',
    usage: '!petbuy <name>',
    hint: 'Buys a pet another hunter has listed with !petsell. Pays the seller directly. The name may have spaces: `!petbuy Tiny Dragon`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbuy', async () => {
      await react('🛒');
      if (!args[0]) {
        await reply('❌ Usage: `!petbuy <name>`', event.messageID);
        return;
      }
      const petName = args.join(' ');

      // Find a pet listed for sale with this name
      const listed = await Pet.findOne({
        forSale: true,
        name: new RegExp(`^${petName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        isDead: false,
      }).sort({ saleListedAt: 1 });

      if (!listed) {
        await reply(`🏷️ No pet named \`${petName}\` is for sale on the market.`, event.messageID);
        return;
      }

      if (String(listed.saleListedBy) === String(userDoc.uid)) {
        await reply('❌ You cannot buy your own pet.', event.messageID);
        return;
      }

      const price = Number(listed.salePrice || 0);
      if (clamp(userDoc.coins || 0) < price) {
        await reply(`💸 ${petName} costs ${kc(price)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      // Receiver cannot have more than 5 living pets.
      const owned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
      if (owned >= 5) {
        await reply('🚫 You already have 5 pets — zoning limit reached.', event.messageID);
        return;
      }

      // 5% market fee goes to the city (burned), rest to seller
      const fee = Math.floor(price * 0.05);
      const sellerPayout = price - fee;

      await spend(userDoc, price, 'pet:market_buy', { pet: listed.name, from: String(listed.saleListedBy) });
      const seller = await User.findOne({ uid: String(listed.saleListedBy) });
      if (seller) {
        await earn(seller, sellerPayout, 'pet:market_sold', { pet: listed.name, to: String(userDoc.uid) });
      }

      listed.forSale = false;
      listed.salePrice = 0;
      listed.saleListedBy = '';
      listed.saleListedAt = null;
      listed.ownerUid = String(userDoc.uid);
      listed.ownerName = ownerNameOf(userDoc);
      listed.isSafe = true;
      listed.equipped = false;
      await save(listed);

      await reply(
        `🛒 **Bought ${listed.emoji || '🐉'} ${listed.name} from the Pet Market!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `💰 Price: ${kc(price)}\n`
        + `🏛️ Market fee (5%): ${kc(fee)}\n`
        + `💸 Seller received: ${kc(sellerPayout)}\n`
        + `⚡ Power: ${num(powerOf(listed))} · Lv ${listed.level}\n`
        + `🛡️ Safe mode ON — run \`!petsafe off\` to expose it.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ───────────────────────────────────────────────────────────
  // 22.11 — petmarket: list every pet you own and what it would sell for
  // ───────────────────────────────────────────────────────────
  {
    name: 'petmarket',
    aliases: ['petselllist', 'mypets'],
    category: 'pets',
    description: '🏪 Every pet you own, with the price you could sell it for',
    usage: '!petmarket',
    hint: 'Lists each of your pets (alive or dead) with its base sale price from the bestiary, its current listing price if it is on the market, and whether it is sellable. Use this to decide what to list with !petsell.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'petmarket', async () => {
      await react('🏪');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline.', event.messageID);
        return;
      }
      const pets = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ isDead: 1, basePower: -1 });
      if (!pets.length) {
        await reply(
          '🏪 You own no pets.\n'
          + `🥚 \`!petegg\` for a mystery egg, or \`!adopt starter\` for 1,000 ${CASH}.`,
          event.messageID,
        );
        return;
      }
      const lines = pets.map((p) => {
        const spec = PET_BY_ID.get(p.type);
        // 'dragon' is the starter adopted via !adopt starter; it is not part of
        // the 50-pet bestiary (see the roster test), so it gets its own price.
        const basePrice = spec ? spec.price : (p.type === 'dragon' ? 1000 : 0);
        // A level-1 pet sells for its base price; each level above 1 adds a
        // little, so a trained pet is worth more than a freshly adopted one.
        const levelMult = 1 + Math.max(0, (p.level || 1) - 1) * 0.25;
        const suggested = Math.floor(basePrice * levelMult);
        const mark = p.isDead ? '💀 dead (not sellable)' : (p.forSale ? `🏷️ listed at ${kc(p.salePrice)}` : '✅ sellable');
        return `${p.isDead ? '💀' : (p.equipped ? '🎯' : '🐾')} **${p.name}** Lv ${p.level} ⚡${num(powerOf(p))} — base ${kc(basePrice)}, suggest ${kc(suggested)} · ${mark}`;
      });
      const listed = pets.filter((p) => p.forSale).length;
      await reply(
        `🏪 **YOUR PET MARKET** · ${pets.length} pet(s)\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `🏷️ ${listed} on the market.`
        + `💡 List one with \`!petsell <name> <price>\`. Unlist with \`!petunlist <name>\`.`
        + (pets.some((p) => p.forSale) ? ' Unlist any of them with `!petunlist <name>`.' : '')
        + `\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ───────────────────────────────────────────────────────────
  // 22.12 — petunlist: take your pet off the market before the 3-day sweep
  // ───────────────────────────────────────────────────────────
  {
    name: 'petunlist',
    aliases: ['petdelist', 'petsellstop'],
    category: 'pets',
    description: '🏷️ Take your pet off the pet market before it is auto-removed',
    usage: '!petunlist <name>',
    hint: 'If a pet of yours is listed for sale and you have not sold it, this pulls it off the market so it is not deleted after 3 days. Nothing is refunded and the pet stays yours.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petunlist', async () => {
      await react('🏷️');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline.', event.messageID);
        return;
      }
      if (!args[0]) {
        await reply('❌ Usage: `!petunlist <name>`', event.messageID);
        return;
      }
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${args.join(' ')}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (!pet.forSale) {
        await reply(`🏷️ ${pet.name} is not on the market.`, event.messageID);
        return;
      }
      const price = pet.salePrice;
      pet.forSale = false;
      pet.salePrice = 0;
      pet.saleListedBy = '';
      pet.saleListedAt = null;
      await save(pet);
      await ledger(userDoc.uid, 'pet:market_unlist', 0, userDoc.coins, { pet: pet.name, wasListedAt: price });
      const age = pet.saleListedAt ? fmt.dur(Math.max(0, (Date.now() - new Date(pet.saleListedAt).getTime()) / 1000)) : 'unknown';
      await reply(
        `🏷️ **${pet.name} taken off the market.**\n`
        + '· · · · · · ·\n'
        + `💰 It was listed at ${kc(price)} and is now yours again.\n`
        + `⏳ It had been listed for ${age}; the 3-day auto-remove will not touch it.\n`
        + `💡 List it again later with \`!petsell ${pet.name} <price>\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22.13 — petboost (temporary power boost using coins)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petboost',
    aliases: ['boostpet'],
    category: 'pets',
    description: '⚡ Temporary power boost — 5,000 coins for +25% power for 1 hour',
    usage: '!petboost [name]',
    hint: 'Consumes 5,000 K-Cash. Boost lasts 1 hour. Cannot stack.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petboost', async () => {
      await react('⚡');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to boost. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 Cannot boost a dead pet.`, event.messageID);
        return;
      }

      const now = Date.now();
      if (pet.blessedUntil && now < new Date(pet.blessedUntil).getTime()) {
        await reply(`✨ ${pet.name} is already blessed. The boost cannot stack.`, event.messageID);
        return;
      }

      const cost = 5000;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Boost costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:boost', { pet: pet.name });
      pet.blessedUntil = new Date(now + 60 * 60 * 1000); // 1 hour
      await save(pet);

      const before = powerOf(pet);
      const after = Math.floor(before * 1.25);

      await reply(
        `⚡ **${pet.name} is boosted!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚡ Power: ${num(before)} → ${num(after)} (+25%)\n`
        + `⏳ Duration: 1 hour\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 23
  // ─────────────────────────────────────────────────────────
  {
    name: 'petplay',
    aliases: [],
    category: 'pets',
    description: '🎾 Play with your pet — free XP, small hunger cost, occasional bonding miracle',
    usage: '!petplay [name]',
    hint: 'Free XP for a little hunger, and now and then something that bonds the two of you for good.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petplay', async () => {
      await react('🎾');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to play with. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (clamp(pet.hunger) < 15) {
        await reply(`🍖 ${pet.name} is too hungry to play. Feed it: \`!petshop\``, event.messageID);
        return;
      }

      const miracle = Math.random() < 0.1;
      const xp = miracle ? rand(200, 400) : rand(20, 90);
      pet.hunger = clamp(pet.hunger) - 10;
      const before = powerOf(pet);
      const levels = await petXp(pet, xp);
      await save(pet);

      await reply(
        `🎾 ${miracle ? '🌟 **A BONDING MIRACLE**' : 'You played fetch.'}\n`
        + '· · · · · · ·\n'
        + `${pick([
          'Your pet brought back the exact stick you threw. Twice. CHAPTER 2: GRIND',
          'It rolled over. Voluntarily. Historic.',
          'It chased its own tail and made it look intentional.',
          'Somebody in the academy was visibly moved.',
        ])}\n`
        + `✨ +${num(xp)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`
        + `⚡ Power: ${num(before)} → ${num(powerOf(pet))}\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 24
  // ─────────────────────────────────────────────────────────
  {
    name: 'petsleep',
    aliases: [],
    category: 'pets',
    description: '😴 Put your pet to sleep — recovers hunger over 8h, free to use',
    usage: '!petsleep [name]',
    hint: 'Eight hours off the clock, and hunger comes back on its own. It is free, which is why everybody does it.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petsleep', async () => {
      await react('😴');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to sleep. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (clamp(pet.hunger) >= 100) {
        await reply(`😴 ${pet.name} is already fully rested. Do not disturb it.`, event.messageID);
        return;
      }

      const last = pet.lastFeed ? new Date(pet.lastFeed).getTime() : 0;
      const rested = last && Date.now() - last > 8 * 3600 * 1000;
      const gain = rested ? 50 : 25;
      pet.hunger = Math.min(100, clamp(pet.hunger) + gain);
      pet.lastFeed = new Date();
      await save(pet);

      await reply(
        `😴 **${pet.name} curled up and slept** · CHAPTER 2: GRIND\n`
        + '· · · · · · ·\n'
        + `🍖 Hunger: +${gain} → ${clamp(pet.hunger)}/100\n${progressBar(clamp(pet.hunger))}\n`
        + `${rested ? '😌 It had been a long day. Proper rest kicked in.' : '💤 A short nap. Nothing heroic.'}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 25
  // ─────────────────────────────────────────────────────────
  {
    name: 'petstats',
    aliases: [],
    category: 'pets',
    description: '📊 Pet stats — career menagerie or detailed battle sheet for one pet',
    usage: '!petstats [name]',
    hint: 'No name: career stats for your whole menagerie. With a name: detailed battle sheet for that pet.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petstats', async () => {
      await react('📊');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline.', event.messageID);
        return;
      }

      // No name → show your equipped (active) pet's detailed battle sheet.
      if (!args[0]) {
        const equipped = await Pet.findOne({ ownerUid: String(userDoc.uid), equipped: true }).sort({ basePower: -1, level: -1 });
        if (!equipped) {
          await reply(
            `📊 You have no equipped pet.\n`
            + `🎯 Equip one with \`!petequip <name>\` from \`!petinventory\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        const pet = equipped;
        const power = powerOf(pet);
        const elem = pet.element || pb.elementFor(pet.type);
        const stats = pet.stats || {};
        const battles = clamp(stats.battles || 0);
        const wins = clamp(stats.wins || 0);
        const losses = clamp(stats.losses || 0);
        const kills = clamp(stats.kills || 0);
        const winRate = battles > 0 ? Math.round((wins / battles) * 100) : 0;
        const stam = `${'⚡'.repeat(pb.staminaOf(pet))}${'◯'.repeat(pb.STAMINA_MAX - pb.staminaOf(pet))}`;
        const skills = pb.skillList(pet);
        const skillStr = skills.map((s) => `${s.emoji}${s.name}`).join(' / ');
        const evo = pet.form >= 1 ? ' 🔮 EVOLVED' : '';

        const xpNeededForLevel = (Number(pet.level) || 1) * 120;
        const xpPct = xpNeededForLevel > 0 ? Math.round(((pet.xp || 0) / xpNeededForLevel) * 100) : 0;
        const hungerPct = clamp(pet.hunger);

        await reply(
          `📊 **${pet.emoji || '🐉'} ${pet.name}**${evo} — ACTIVE PET Battle Sheet\n`
          + '· · · · · · ·\n'
          + `⚡ Power: ${num(power)}\n`
          + `📊 Level ${pet.level} · ${num(pet.xp)} XP\n${progressBar(xpPct)} ${xpPct}% to next level\n`
          + `🔮 Element: ${pb.elementLabel(elem)}\n`
          + `🍖 Hunger: ${hungerPct}/100\n${progressBar(hungerPct)}\n`
          + `⚡ Stamina: ${stam} (${pb.staminaOf(pet)}/${pb.STAMINA_MAX})\n`
          + `🛡️ Safe: ${pet.isSafe ? 'ON ✅' : 'OFF ⚠️'}\n`
          + `💀 State: ${pet.isDead ? 'DEAD' : 'alive'}\n`
          + `⚔️ Battles: ${battles} (${wins}W / ${losses}L) — ${winRate}% win rate\n`
          + `💀 Kills: ${kills}\n`
          + `🔮 Tier: ${pet.skillTier || 0} (×${pb.skillTierMult(pet.skillTier || 0).toFixed(1)})\n`
          + `⚔️ Skills: ${skillStr}\n`
          + `💎 Bond: ${clamp(pet.bond || 0)}\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // With a name → detailed battle sheet for one pet.
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${args.join(' ')}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const power = powerOf(pet);
      const elem = pet.element || pb.elementFor(pet.type);
      const stats = pet.stats || {};
      const battles = clamp(stats.battles || 0);
      const wins = clamp(stats.wins || 0);
      const losses = clamp(stats.losses || 0);
      const kills = clamp(stats.kills || 0);
      const winRate = battles > 0 ? Math.round((wins / battles) * 100) : 0;
      const stam = `${'⚡'.repeat(pb.staminaOf(pet))}${'◯'.repeat(pb.STAMINA_MAX - pb.staminaOf(pet))}`;
      const skills = pb.skillList(pet);
      const skillStr = skills.map((s) => `${s.emoji}${s.name}`).join(' / ');
      const evo = pet.form >= 1 ? ' 🔮 EVOLVED' : '';

      const xpNeededForLevel = (Number(pet.level) || 1) * 120;
      const xpPct = xpNeededForLevel > 0 ? Math.round(((pet.xp || 0) / xpNeededForLevel) * 100) : 0;
      const hungerPct = clamp(pet.hunger);

      await reply(
        `📊 **${pet.emoji || '🐉'} ${pet.name}**${evo} — Battle Sheet\n`
        + '· · · · · · ·\n'
        + `⚡ Power: ${num(power)}\n`
        + `📊 Level ${pet.level} · ${num(pet.xp)} XP\n${progressBar(xpPct)} ${xpPct}% to next level\n`
        + `🔮 Element: ${pb.elementLabel(elem)}\n`
        + `🍖 Hunger: ${hungerPct}/100\n${progressBar(hungerPct)}\n`
        + `⚡ Stamina: ${stam} (${pb.staminaOf(pet)}/${pb.STAMINA_MAX})\n`
        + `🛡️ Safe: ${pet.isSafe ? 'ON ✅' : 'OFF ⚠️'}\n`
        + `💀 State: ${pet.isDead ? 'DEAD' : 'alive'}\n`
        + `⚔️ Battles: ${battles} (${wins}W / ${losses}L) — ${winRate}% win rate\n`
        + `💀 Kills: ${kills}\n`
        + `🔮 Tier: ${pet.skillTier || 0} (×${pb.skillTierMult(pet.skillTier || 0).toFixed(1)})\n`
        + `⚔️ Skills: ${skillStr}\n`
        + `💎 Bond: ${clamp(pet.bond || 0)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 26
  // ─────────────────────────────────────────────────────────
  {
    name: 'petprestige',
    aliases: [],
    category: 'pets',
    description: '♻️ Reset a pet to Level 1 for +50 permanent power per rebirth',
    usage: '!petprestige [name]',
    hint: 'Back to level 1, and +50 permanent power for the trouble. The power is permanent; the level is not.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petprestige', async () => {
      await react('♻️');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet to rebirth. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if ((Number(pet.level) || 1) < 10) {
        await reply(
          `♻️ A pet must reach **Level 10** to be reborn.\n`
          + `📊 ${pet.name} is Level ${pet.level}. ${(10 - (Number(pet.level) || 1))} to go.\n`
          + `💪 Train it: \`!trainpet\``,
          event.messageID,
        );
        return;
      }

      const before = powerOf(pet);
      const oldLevel = pet.level;
      pet.prestige = clamp(pet.prestige) + 1;
      pet.level = 1;
      pet.xp = 0;
      pet.hunger = 60;
      await save(pet);
      await ledger(userDoc.uid, 'pet:prestige', 0, userDoc.coins, { pet: pet.name, prestige: pet.prestige });

      await reply(
        `♻️ **${pet.name} REBORN** · CHAPTER 6: DEATH & LEGENDS\n`
        + '· · · · · · ·\n'
        + `📉 Level ${oldLevel} → 1\n`
        + `⚡ Power: ${num(before)} → **${num(powerOf(pet))}** (+50 prestige)\n`
        + `👑 Prestige: ${pet.prestige} (+${num(pet.prestige * 50)} permanent)\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 27
  // ─────────────────────────────────────────────────────────
  {
    name: 'petcurse',
    aliases: [],
    category: 'pets',
    description: '🧿 Curse a rival pet — -10% power for 2h, costs 3000 and hurts your own luck',
    usage: '!petcurse <user>',
    hint: 'Ten percent off a rival\'s pet for two hours, for 3,000 — and it costs your own luck as well.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petcurse', async () => {
      await react('🧿');
      const target = await targetOr(reply, event.messageID, args[0], event, 'petcurse', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Cursing yourself is a cry for help.', event.messageID);
        return;
      }

      const cost = 3000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 A curse costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const theirPet = await mainPet(target.uid);
      if (!theirPet) {
        await reply(`🐾 ${target.name} has no pet to curse. The air is confused.`, event.messageID);
        return;
      }
      if (theirPet.isSafe) {
        await reply(
          `🛡️ ${theirPet.name} is SAFE. The curse bounces off the vault.\n`
          + `😤 ${kc(cost)} wasted.`,
          event.messageID,
        );
        return;
      }

      // Existing curse stacks are refreshed, not compounded.
      const theirUser = target;
      theirUser.cursedUntil = new Date(Date.now() + 2 * 3600 * 1000);
      await spend(userDoc, cost, 'pet:curse', { to: target.uid });
      await save(theirUser);

      await reply(
        `🧿 **CURSE LANDED** · CHAPTER 4: SAVAGE WAR\n`
        + '· · · · · · ·\n'
        + `🎯 ${target.name}'s ${theirPet.name} is cursed for 2 hours.\n`
        + `📉 -10% power while it lasts.\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `⚠️ Backlash: your next hunt earns 10% less.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 28
  // ─────────────────────────────────────────────────────────
  {
    name: 'petbless',
    aliases: [],
    category: 'pets',
    description: '🙏 Bless your own pet — +10% power for 1h, costs 2000',
    usage: '!petbless [name]',
    hint: 'Ten percent onto your own pet for an hour, for 2,000. A short, expensive good mood.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbless', async () => {
      await react('🙏');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to bless. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const cost = 2000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 A blessing costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:bless', { pet: pet.name });
      pet.blessedUntil = new Date(Date.now() + 3600 * 1000);
      pet.hunger = Math.min(100, clamp(pet.hunger) + 15);
      await save(pet);

      await reply(
        `🙏 **${pet.name} IS BLESSED** · CHAPTER 4: SAVAGE WAR\n`
        + '· · · · · · ·\n'
        + `📈 +10% power for 1 hour.\n`
        + `🍖 Hunger +15 → ${clamp(pet.hunger)}/100\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 29
  // ─────────────────────────────────────────────────────────
  {
    name: 'petlove',
    aliases: [],
    category: 'pets',
    description: '💘 Raise a pet bond — permanent power that survives rebirths and evolution',
    usage: '!petlove [name]',
    hint: 'Permanent power that survives both a rebirth and an evolution. The only bond the game keeps for you.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petlove', async () => {
      await react('💘');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to bond with. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const cost = 7500;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💘 Deep bonding costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:love', { pet: pet.name });
      pet.bond = clamp((pet.bond || 0) + 1);
      pet.basePower = clamp((Number(pet.basePower) || 0) + 25);
      pet.hunger = Math.min(100, clamp(pet.hunger) + 20);
      const before = powerOf(pet) - 25;
      await save(pet);

      const line = pick([
        'It leaned into you and did not move for an hour.',
        'It slept on your feet through the whole shift.',
        'Somebody watched from the doorway and wiped their eye.',
        'It brought you something. You will never know what.',
      ]);

      await reply(
        `💘 **BOND DEEPENED** · CHAPTER 5: LOVE & BABY TITANS\n`
        + '· · · · · · ·\n'
        + `${line}\n`
        + `🔗 Bond level: ${pet.bond}\n`
        + `⚡ Power: ${num(before)} → **${num(powerOf(pet))}** (+25 permanent)\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 30
  // ─────────────────────────────────────────────────────────
  {
    name: 'ikontitan',
    aliases: [],
    category: 'pets',
    description: '👑 Summon the iKON Titan Prime — only ONE exists per bot, and only at max evolution',
    usage: '!ikontitan',
    hint: 'One exists in the whole bot, and only a pet at max evolution can become it. There is no second try.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'ikontitan', async () => {
      await react('👑');
      if (!mongo.isReady()) {
        await reply('💾 The summoning circle is offline.', event.messageID);
        return;
      }

      // Only one Titan Prime may ever exist.
      const existing = await Pet.findOne({ isTitanPrime: true });
      if (existing) {
        const owner = await User.findOne({ uid: existing.ownerUid });
        await reply(
          `👑 **THE iKON TITAN PRIME IS ALREADY SUMMONED.** · CHAPTER 3: TITAN AWAKENS\n`
          + '· · · · · · ·\n'
          + `🐾 ${existing.name} serves ${owner ? owner.name : 'someone'}.\n`
          + `😈 Only one exists per bot. Owner Aphecks does not allow exceptions.`,
          event.messageID,
        );
        return;
      }

      const mine = await Pet.find({ ownerUid: String(userDoc.uid), isDead: false }).sort({ level: -1 });
      const ready = mine.find((p) => (Number(p.level) || 1) >= 100);
      if (!ready) {
        const best = mine[0];
        await reply(
          `👑 **THE SUMMONING FAILS.**\n`
          + '· · · · · · ·\n'
          + `📊 The iKON Titan Prime requires a pet at **Level 100**.\n`
          + (best ? `📈 Your strongest: ${best.name} — Level ${best.level}.\n` : '🐾 You have no pets at all.\n')
          + `🔥 Level it, evolve it with stones, then try again.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // Ascend the pet into the single Titan Prime.
      ready.isTitanPrime = true;
      ready.basePower = 2000;
      ready.title = 'iKON Titan';
      ready.hunger = 100;
      ready.isSafe = true;
      await save(ready);
      await ledger(userDoc.uid, 'pet:titan_summon', 0, userDoc.coins, { pet: ready.name });

      await reply(
        `👑🌟 **THE iKON TITAN PRIME IS SUMMONED**\n`
        + '· · · · · · ·\n'
        + `🐾 ${ready.name} ⚡${num(powerOf(ready))}\n`
        + `📖 Owner Aphecks says: "Finally. Do not waste it."\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 31
  // ─────────────────────────────────────────────────────────
  {
    name: 'petarena',
    aliases: ['arenastats'],
    category: 'pets',
    description: '🏟️ Auto-matchmaking pet battle — house pays, no stake for the loser',
    usage: '!petarena [user]',
    hint: 'Matched against somebody, the house pays and the loser walks away with their pet. No stakes, no pride.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petarena', async () => {
      await react('🏟️');
      const trailer = await cards.petArenaTrailer({});
      if (trailer) await reply({ attachment: { type: 'image', data: { url: trailer } } }, event.messageID);
      if (!mongo.isReady()) {
        await reply('💾 The arena scoreboard is offline.', event.messageID);
        return;
      }

      // If used without a target and no pending battle, show arena stats.
      if (!args[0]) {
        const g = await Group.findOne({ tid: String(event.threadID) });
        const battles = g ? clamp(g.petArena && g.petArena.battles) : 0;
        const wins = g ? clamp(g.petArena && g.petArena.wins) : 0;
        const pending = cache.battleCount();

        await reply(
          `🏟️ **iKON PET ARENA — THIS CHAT** · CHAPTER 4: SAVAGE WAR\n`
          + '· · · · · · ·\n'
          + `⚔️ Battles fought: ${num(battles)}\n`
          + `🏆 Challenger wins: ${num(wins)}\n`
          + `⏳ Live challenges pending: ${num(pending)}\n`
          + (battles ? `📉 Challenger win rate: ${wins ? Math.round((wins / battles) * 100) : 0}%\n` : '')
          + `⚡ Use \`!petarena <user>\` to auto-fight a random hunter, or \`!petbattle <user>\` to challenge someone directly.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const myPet = await mainPet(userDoc.uid);
      if (!myPet) {
        await reply('🐾 You need a pet to fight with. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      if (!pb.canBattle(myPet)) {
        await reply(
          `⚡ ${myPet.name} has no stamina.\n`
          + `🍖 \`!petfeed\` refills stamina faster.`,
          event.messageID,
        );
        return;
      }

      // Auto-matchmaking: scan equipped pets of other hunters in this chat.
      let target = null;
      let theirPet = null;
      if (args[0]) {
        target = await resolveTarget(args[0], event, api);
        if (!target || String(target.uid) === String(event.senderID)) {
          await reply('❌ Tag another hunter to fight.', event.messageID);
          return;
        }
        theirPet = await mainPet(target.uid);
      } else {
        // Scan all users who have an equipped pet for the closest power match.
        const candidates = await User.find({ uid: { $ne: String(event.senderID) } })
          .limit(50)
          .lean();
        const myPower = powerOf(myPet);
        let best = null;
        let bestDiff = Infinity;
        for (const c of candidates) {
          const cp = await Pet.findOne({ ownerUid: String(c.uid), isDead: false, equipped: true });
          if (!cp || cp.isSafe) continue;
          const cpPower = powerOf(cp);
          const diff = Math.abs(myPower - cpPower);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = c;
            theirPet = cp;
            target = c;
          }
        }
        if (!target || !theirPet) {
          await reply(
            `🐾 No suitable opponent found nearby.\n`
            + `🎯 Try \`!petbattle <user>\` to challenge someone directly.`,
            event.messageID,
          );
          return;
        }
      }

      if (!theirPet) {
        await reply(`🐾 ${target.name || 'That hunter'} has no pet to fight.`, event.messageID);
        return;
      }
      if (theirPet.isSafe) {
        await reply(
          `🛡️ ${theirPet.name} is in SAFE mode.\n`
          + `💡 Use \`!petbattle <user>\` to send a formal challenge they can accept.`,
          event.messageID,
        );
        return;
      }

      await reply(
        `🏟️ **MATCHMAKING**\n`
        + '· · · · · · ·\n'
        + `🐾 ${myPet.emoji || '🐉'} ${myPet.name} ⚡${num(powerOf(myPet))} ${pb.elementLabel(myPet.element)}\n`
        + `🎯 vs ${theirPet.emoji || '🐉'} ${theirPet.name} ⚡${num(powerOf(theirPet))} ${pb.elementLabel(theirPet.element)}\n`
        + `💰 House pays the winner 500 — no stake for the loser.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );

      await wait(800);

      await runBattle(reply, {
        attacker: { user: userDoc, pet: myPet },
        defender: { user: target, pet: theirPet },
        mode: 'arena',
        event,
      });
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 32
  // ─────────────────────────────────────────────────────────
  // 33 — petrelease (release to wild, 50% back) / petfree (permanent delete)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petrelease',
    aliases: ['petfree'],
    category: 'pets',
    description: '🕊️ Release a pet into the wild (50% back) or permanently delete (no refund)',
    usage: '!petrelease <name> [free]',
    hint: 'Default: release into the wild, city pays 50% of adoption price. Add `free` to permanently delete with no refund.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petrelease', async () => {
      await react('🕊️');
      if (!mongo.isReady()) {
        await reply('💾 The registry is offline. Nothing is being released.', event.messageID);
        return;
      }
      if (!args[0]) {
        await reply('❌ Usage: `!petrelease <name> [free]`', event.messageID);
        return;
      }

      const lastArg = args[args.length - 1];
      const forceFree = String(lastArg).toLowerCase() === 'free';
      const petNameArgs = forceFree ? args.slice(0, -1) : args;

      const pet = await getPet(userDoc.uid, petNameArgs);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${petNameArgs.join(' ')}\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petNameArgs.join(' ')));
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is already dead. It will be removed after 24 hours.`, event.messageID);
        return;
      }
      if (pet.equipped) {
        await reply(`⚔️ ${pet.name} is equipped as your battle pet. Unequip it first with \`!petequip\`.`, event.messageID);
        return;
      }
      if (pet.forSale) {
        await reply(`🏷️ ${pet.name} is listed on the pet market. Unlist it first with \`!petsell\`.`, event.messageID);
        return;
      }

      const petName = pet.name;

      if (forceFree) {
        // Permanent delete — no refund.
        await Pet.deleteOne({ _id: pet._id });
        await ledger(userDoc.uid, 'pet:free_delete', 0, userDoc.coins, { pet: petName });

        await reply(
          `💀 **${petName} permanently deleted.** · CHAPTER 3: TITAN AWAKENS\n`
          + '· · · · · · ·\n'
          + '💸 No refund — gone forever.\n'
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // Release into the wild — 50% of adoption price refunded.
      const spec = PET_BY_ID.get(pet.type);
      const paid = pet.type === 'dragon' ? 1000 : (spec ? spec.price : 5000);
      const refund = Math.floor(paid * 0.5);

      await Pet.deleteOne({ _id: pet._id });
      await earn(userDoc, refund, 'pet:release', { pet: petName, refund });
      await ledger(userDoc.uid, 'pet:release_delete', 0, userDoc.coins, { pet: petName });

      await reply(
        `🕊️ **${petName} was released into the wild.** · CHAPTER 6: DEATH & LEGENDS\n`
        + '· · · · · · ·\n'
        + `💸 The city paid you ${kc(refund)} (50% of ${kc(paid)}).\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 It walked into the fog without looking back. Gone for good.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 34
  // ─────────────────────────────────────────────────────────
  {
    name: 'petduel',
    aliases: [],
    category: 'pets',
    description: '🤺 Quick ranked duel — no challenge delay, unsafe pets only, 1 turn',
    usage: '!petduel <user>',
    hint: 'A ranked duel with no challenge delay, and only for unsafe pets. One turn, and it is over.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'petduel', async () => {
      await react('🤺');
      if (!mongo.isReady()) {
        await reply('💾 The arena is closed — The city grid is down right now.', event.messageID);
        return;
      }

      const myPet = await mainPet(userDoc.uid);
      if (!myPet) {
        await reply('🐾 You need a pet to duel with. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      const target = await targetOr(reply, event.messageID, args[0], event, 'petduel', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Dueling yourself is not a hobby.', event.messageID);
        return;
      }

      const theirPet = await mainPet(target.uid);
      if (!theirPet) {
        await reply(`🐾 ${target.name} has no pet. Nothing to duel.`, event.messageID);
        return;
      }
      if (theirPet.isSafe) {
        await reply(
          `🛡️ ${theirPet.name} is in SAFE mode. They pay 500/day for exactly this privilege.\n`
          + `😤 Try \`!petcurse\` or wait for them to go unsafe.`,
          event.messageID,
        );
        return;
      }
      if (myPet.isSafe) {
        await reply(
          `🛡️ Your ${myPet.name} is in SAFE mode. Dueling is for unsafe pets only.\n`
          + `🔓 Run \`!petsafe off\` to expose it, then duel again.`,
          event.messageID,
        );
        return;
      }

      await runBattle(reply, {
        attacker: { user: userDoc, pet: myPet },
        defender: { user: target, pet: theirPet },
        mode: 'pvp',
        event,
      }, { maxRounds: 5 });
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 35
  // ─────────────────────────────────────────────────────────
  {
    name: 'petinventory',
    aliases: ['pinv'],
    category: 'pets',
    description: '🎒 Full pet registry — every pet you own, alive or dead, with its stones',
    usage: '!petinventory',
    hint: 'Every pet you own, alive or dead, with the stones each one holds. The full menagerie.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'petinventory', async () => {
      await react('🎒');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline.', event.messageID);
        return;
      }

      const pets = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ isDead: 1, basePower: -1 });
      if (!pets.length) {
        await reply(
          '🎒 You own no pets.\n'
          + `🥚 \`!petegg\` for a mystery egg, or \`!adopt starter\` for 1,000 ${CASH}.`,
          event.messageID,
        );
        return;
      }

      const lines = pets.map((p) => {
        const mark = p.isDead ? '💀' : (p.equipped ? '🎯' : (p.isSafe ? '🛡️' : '⚠️'));
        const shortId = String(p._id).slice(-6);
        const held = Object.keys(STONES)
          .filter((id) => clamp(p.stones[id]) > 0)
          .map((id) => `${STONES[id].emoji}x${clamp(p.stones[id])}`)
          .join(' ');
        const stones = held ? held : '💎0';
        return `${mark} ${p.emoji || '🐉'} **${p.name}** Lv ${p.level} ⚡${num(powerOf(p))} 🍖${clamp(p.hunger)} ${stones} (id: ${shortId})`;
      });
      const reaped = await reapGraves(Pet, userDoc.uid);

      await reply(
        `🎒 **${userDoc.name || 'Hunter'}'S PET REGISTRY** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `🐾 Total: ${num(pets.length)} · Dead: ${num(pets.filter((p) => p.isDead).length)}\n`
        + (reaped.length ? `🪦 Deleted past 24h: ${reaped.join(', ')}\n` : '')
        + `💎 Stones held: ${num(pets.reduce((s, p) => s + Object.keys(STONES).reduce((n, id) => n + clamp(p.stones[id]), 0), 0))}\n`
        + `⚠️ = unsafe pet · 🛡️ = safe · 🎯 = equipped · 💀 = dead\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 36
  // ─────────────────────────────────────────────────────────
  {
    name: 'petequip',
    aliases: ['petactive'],
    category: 'pets',
    description: '🎯 Equip one of your living pets as your active battle pet',
    usage: '!petequip <name>',
    hint: 'Chooses which pet fights for you. One active pet at a time, and it is the one `!petfight` uses.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petequip', async () => {
      await react('🎯');
      const name = args[0];
      if (!name) {
        await reply('❌ Usage: `!petequip <name>` — pick a living pet from `!petinventory`.', event.messageID);
        return;
      }
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(`🐾 No living pet called \`${name}\`. Check \`!petinventory\`.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\` before equipping.`, event.messageID);
        return;
      }

      // Unequip everything first.
      await Pet.updateMany(
        { ownerUid: String(userDoc.uid), equipped: true },
        { $set: { equipped: false } },
      );

      pet.equipped = true;
      await save(pet);

      const elem = pet.element || pb.elementFor(pet.type);
      await reply(
        `🎯 **${pet.emoji || '🐉'} ${pet.name} equipped!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚔️ Active in \`!petbattle\`, \`!petarena\`, \`!pethunt\` and \`!petgym\`.\n`
        + `⚡ Power: ${num(powerOf(pet))}  ${pb.elementLabel(elem)}\n`
        + `⚡ Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 37
  // ─────────────────────────────────────────────────────────
  {
    name: 'petunequip',
    aliases: [],
    category: 'pets',
    description: '🔓 Unequip your active battle pet — they go back to the roster',
    usage: '!petunequip [name]',
    hint: 'Sends your active pet back to the roster, and leaves the slot empty. The pet does not leave.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petunequip', async () => {
      await react('🔓');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet found. Check `!petinventory`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      if (!pet.equipped) {
        const equipped = await Pet.findOne({ ownerUid: String(userDoc.uid), equipped: true });
        if (!equipped) {
          await reply('🐾 No pet is currently equipped.', event.messageID);
          return;
        }
        equipped.equipped = false;
        await save(equipped);
        await reply(`🔓 Unequipped **${equipped.name}**.`, event.messageID);
        return;
      }

      pet.equipped = false;
      await save(pet);
      await reply(`🔓 Unequipped **${pet.name}**.`, event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 38
  // ─────────────────────────────────────────────────────────
  {
    name: 'petskill',
    aliases: ['petskills'],
    category: 'pets',
    description: '📜 List a pet\'s combat skills and their tier',
    usage: '!petskill [name]',
    hint: 'The combat skills a pet has, and the tier each one is at. Tier is what makes a skill worth anything.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petskill', async () => {
      await react('📜');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to inspect. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const elem = pet.element || pb.elementFor(pet.type);
      const baseSkills = pb.skillList(pet);
      const all = pb.allSkills(pet);
      const learned = all.filter((s) => !baseSkills.some((b) => b.id === s.id));
      const tier = Number(pet.skillTier) || 0;
      const tierMult = pb.skillTierMult(tier);
      const tierLabel = tier === pb.SKILL_TIER_MAX ? 'MAX' : `${tier}/${pb.SKILL_TIER_MAX}`;
      const active = pet.activeSkill ? pb.skillById(pet.activeSkill) : null;

      const baseLines = baseSkills.map((s) => {
        const learnedMark = learned.some((l) => l.id === s.id) ? ' 📖' : '';
        return `${s.emoji} **${s.name}**${learnedMark} — ${s.mult}× damage · ${s.desc}`;
      });
      const learnedLines = learned.map((s) => {
        const activeMark = active && active.id === s.id ? ' ⚡ACTIVE' : '';
        return `${s.emoji} **${s.name}**${activeMark} — ${s.mult}× damage · ${s.desc} (learned)`;
      });

      await reply(
        `📜 **${pet.emoji || '🐉'} ${pet.name}**'s Combat Skills · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🔮 Element: ${pb.elementLabel(elem)}\n`
        + `⚔️ Tier: ${tierLabel} (×${tierMult.toFixed(1)} damage)\n`
        + `🎯 Active skill: ${active ? `${active.emoji} ${active.name}` : 'None (random each turn)'}\n`
        + `📚 Learned: ${learned.length}/3\n`
        + `${baseLines.join('\n')}\n`
        + (learnedLines.length ? `\n---\n${learnedLines.join('\n')}\n` : '')
        + `🔼 \`!petskillup <name> <skill>\` to upgrade tier (500×tier coins).\n`
        + `🎓 \`!petlearn <name> <skill>\` to learn a new cross-element skill.\n`
        + `🎯 \`!petskillset <name> <skill>\` to pick your battle skill.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 39
  // ─────────────────────────────────────────────────────────
  {
    name: 'petskillup',
    aliases: ['skillup'],
    category: 'pets',
    description: '🔼 Upgrade a pet\'s skill tier — amplifies all skill damage',
    usage: '!petskillup <name> <skill>',
    hint: 'Lifts a skill one tier, and every bit of that skill\'s damage goes up with it.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petskillup', async () => {
      await react('🔼');
      if (!args[0]) {
        await reply('❌ Usage: `!petskillup <name> <skill> \` — check \`!petskill <name>\` first.', event.messageID);
        return;
      }
      const pet = await getPet(userDoc.uid, [args[0]]);
      if (!pet) {
        await reply('🐾 No living pet to upgrade. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const currentTier = Number(pet.skillTier) || 0;
      if (currentTier >= pb.SKILL_TIER_MAX) {
        await reply(
          `🔝 ${pet.name}'s skills are already at MAX tier (${pb.SKILL_TIER_MAX}).\n`
          + `🔮 Further growth comes from evolving at level 25.`,
          event.messageID,
        );
        return;
      }

      const nextTier = currentTier + 1;
      const cost = 500 * nextTier;
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `💸 Upgrading to tier ${nextTier} costs ${kc(cost)} (500 × ${nextTier}).\n`
          + `👛 Wallet: ${kc(userDoc.coins)}`,
          event.messageID,
        );
        return;
      }

      // The skill argument is informational — tier is global to the pet.
      const skillArg = args[1] || '';
      const skills = pb.skillList(pet);
      const validSkill = skills.find((s) => s.id === skillArg || s.name.toLowerCase() === String(skillArg).toLowerCase());

      if (skillArg && !validSkill) {
        await reply(
          `❌ \`${skillArg}\` is not a skill your pet knows.\n`
          + `📜 Use \`!petskill ${pet.name}\` to see available skills.`,
          event.messageID,
        );
        return;
      }

      await spend(userDoc, cost, 'pet:skillup', { pet: pet.name, tier: nextTier, skill: validSkill ? validSkill.id : 'all' });
      pet.skillTier = nextTier;
      await save(pet);

      const skillName = validSkill ? `${validSkill.emoji} ${validSkill.name}` : 'all skills';
      await reply(
        `🔼 **${pet.name}'s ${skillName} upgraded to Tier ${nextTier}!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚔️ All skills now deal ×${pb.skillTierMult(nextTier).toFixed(1)} damage.\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 39.5 — petlearn (teach a pet a cross-element skill)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petlearn',
    aliases: ['skilllearn', 'teachskill'],
    category: 'pets',
    description: '🎓 Teach your pet a new cross-element combat skill',
    usage: '!petlearn <name> <skill>',
    hint: 'Teaches your pet any skill from any element. Max 3 learned skills. Costs coins based on the skill\'s power.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petlearn', async () => {
      await react('🎓');
      if (!args[0] || !args[1]) {
        await reply(
          '❌ Usage: `!petlearn <name> <skill>`\n'
          + `💡 Example: \`!petlearn "Tiny Dragon" void\`\n`
          + `📜 Use \`!petskill <name>\` to see available skills.\n`,
          event.messageID,
        );
        return;
      }
      const pet = await getPet(userDoc.uid, [args[0]]);
      if (!pet) {
        await reply('🐾 No living pet to teach. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const skillArg = args.slice(1).join(' ');
      const allSkills = pb.allSkills(pet);
      const skill = pb.ALL_SKILLS.find((s) =>
        s.id === skillArg || s.name.toLowerCase() === skillArg.toLowerCase()
      );
      if (!skill) {
        await reply(
          `❌ Unknown skill \`${skillArg}\`.\n`
          + `📜 Use \`!petskill ${pet.name}\` to see all skills.\n`,
          event.messageID,
        );
        return;
      }

      // Already knows it (base or learned).
      if (pb.knowsSkill(pet, skill.id)) {
        await reply(
          `📖 ${pet.name} already knows \`${skill.emoji} ${skill.name}\`.\n`
          + `🎯 Use \`!petskillset ${pet.name} ${skill.id}\` to make it your battle skill.\n`,
          event.messageID,
        );
        return;
      }

      // Max 3 learned skills.
      const learned = allSkills.filter((s) => !pb.skillList(pet).some((b) => b.id === s.id));
      if (learned.length >= 3) {
        await reply(
          `🚫 ${pet.name} has already learned 3 cross-element skills.\n`
          + `💡 You can't learn more. Pick one with \`!petskillset\` instead.\n`,
          event.messageID,
        );
        return;
      }

      // Cost scales with skill multiplier.
      const cost = Math.floor(1500 + skill.mult * 1000);
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `💸 Learning \`${skill.emoji} ${skill.name}\` costs ${kc(cost)}.\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`,
          event.messageID,
        );
        return;
      }

      await spend(userDoc, cost, 'pet:learn_skill', { pet: pet.name, skill: skill.id });
      pet.learnedSkills = [...pet.learnedSkills, skill.id];
      await save(pet);

      await reply(
        `🎓 **${pet.name} learned \`${skill.emoji} ${skill.name}\`!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚔️ ${skill.mult}× damage · ${skill.desc}\n`
        + `📚 Learned skills: ${learned.length + 1}/3\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🎯 Set it as your battle skill: \`!petskillset ${pet.name} ${skill.id}\`\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 39.6 — petskillset (pick active battle skill)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petskillset',
    aliases: ['setskill', 'activeskill'],
    category: 'pets',
    description: '🎯 Set your pet\'s active skill for battle',
    usage: '!petskillset <name> <skill>',
    hint: 'Picks which skill your pet uses every turn in battle. Empty = random each turn.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petskillset', async () => {
      await react('🎯');
      if (!args[0] || !args[1]) {
        await reply(
          '❌ Usage: `!petskillset <name> <skill>`\n'
          + `💡 Example: \`!petskillset "Tiny Dragon" inferno\`\n`
          + `📜 Use \`!petskill <name>\` to see available skills.\n`
          + `🔄 Use \`!petskillset <name> none\` to go back to random.\n`,
          event.messageID,
        );
        return;
      }
      const pet = await getPet(userDoc.uid, [args[0]]);
      if (!pet) {
        await reply('🐾 No living pet to configure. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const skillArg = args.slice(1).join(' ');

      // Clear active skill.
      if (skillArg.toLowerCase() === 'none' || skillArg.toLowerCase() === 'random') {
        pet.activeSkill = '';
        await save(pet);
        await reply(
          `🔄 ${pet.name}'s active skill cleared.\n`
          + `🎲 It will pick a random skill each turn in battle.\n`
          + `📖 ${story()}`
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const allSkills = pb.allSkills(pet);
      const skill = allSkills.find((s) =>
        s.id === skillArg || s.name.toLowerCase() === skillArg.toLowerCase()
      );
      if (!skill) {
        await reply(
          `❌ ${pet.name} doesn't know \`${skillArg}\`.\n`
          + `📜 Use \`!petskill ${pet.name}\` to see known skills.\n`,
          event.messageID,
        );
        return;
      }

      pet.activeSkill = skill.id;
      await save(pet);

      await reply(
        `🎯 **${pet.name}'s battle skill set to \`${skill.emoji} ${skill.name}\`!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `⚔️ ${skill.mult}× damage · ${skill.desc}\n`
        + `⚔️ Tier: ${Number(pet.skillTier) || 0} (×${pb.skillTierMult(Number(pet.skillTier) || 0).toFixed(1)} damage)\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 40
  // ─────────────────────────────────────────────────────────
  {
    name: 'petgym',
    aliases: ['gymboss', 'petboss'],
    category: 'pets',
    description: '🏋️🏽 Daily guild boss — all hunters chip away at a shared health pool',
    usage: '!petgym',
    hint: 'The daily guild boss. Everybody chips at the same health pool, and the day ends when it does.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ event, userDoc, reply, react }) => guard(reply, event.messageID, 'petgym', async () => {
      await react('🏋️🏽');
      if (!mongo.isReady()) {
        await reply('💾 The gym is locked — The city grid is down right now.', event.messageID);
        return;
      }

      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 You need a pet to challenge the guild boss. Adopt one with `!adopt`.', event.messageID);
        return;
      }

      // Stamina gate.
      if (!pb.canBattle(pet)) {
        await reply(
          `⚡ ${pet.name} has no stamina — you must feed it first.\n`
          + `🍖 \`!petfeed\` refills stamina faster.`,
          event.messageID,
        );
        return;
      }

      // Get or initialise the guild boss.
      const g = await Group.findOne({ tid: String(event.threadID) });
      if (!g) {
        await reply('🏋️🏽 No guild hall registered for this chat.', event.messageID);
        return;
      }

      const now = Date.now();
      let boss = pb.gymBoss(g, now);

      // Daily reset check.
      if (pb.gymNeedsReset(boss, now)) {
        boss = pb._resetGym(boss);
        boss.active = true;
      }

      // First attacker of the day starts it.
      if (!boss.active) {
        boss.active = true;
        boss.lastReset = new Date();
      }

      // Spend stamina.
      pb.spendStamina(pet);
      await save(pet);

      // Volley the boss.
      const volley = pb.gymVolley(pet, boss);
      boss.hp = volley.bossHp;

      // Rewards.
      const reward = pb.gymRewards(volley.damage, 0, pb.battlePower(pet));

      // Bonus XP for the pet.
      const xpGained = Math.floor(reward.xp / 5);
      const levels = pb.grantXp(pet, xpGained);
      const evolved = pb.evolveIfReady(pet);

      await earn(userDoc, reward.coins, 'pet:gym', { boss: boss.name, damage: volley.damage });

      // Save boss state.
      g.gymBoss = boss;
      await g.save();
      await save(pet);

      const bossPct = Math.max(0, Math.round((boss.hp / boss.maxHp) * 100));
      const killed = boss.hp <= 0;

      let msg = `🏋️🏽 **${pet.emoji || '🐉'} ${pet.name} vs ${boss.emoji} ${boss.name}** · CHAPTER 2: GRIND\n`;
      msg += '· · · · · · ·\n';
      msg += `${volley.crit ? '💥 CRIT! ' : ''}${pb.elementLabel(pet.element || pb.elementFor(pet.type))} ${pet.name} dealt **${num(volley.damage)}** damage`;
      msg += ` (${volley.elementMult}× element) — boss at **${bossPct}%**\n`;
      msg += `💰 +${kc(reward.coins)}  ✨ +${num(xpGained)} XP${levels ? ` (**LEVEL UP!** → Lv ${pet.level})` : ''}\n`;
      msg += `⚡ Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`;
      if (evolved) msg += `🔮 **${pet.name} evolved!**\n`;
      if (killed) {
        msg += `💀 **THE BOSS IS DOWN!** All hunters get bonus rewards tomorrow.\n`;
        pb.clearGymBoss(boss);
        g.gymBoss = boss;
        await g.save();
      } else {
        msg += `📖 ${story()}`;
      }

      await reply(msg, event.messageID);
    }),
  },
  // ─────────────────────────────────────────────────────────
  // 41$  — pet card (picture of your active pet)
  // ─────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────
  // THE MOOD
  // ─────────────────────────────────────────────────────────
  {
    name: 'petmood',
    aliases: ['mood', 'petfeeling'],
    category: 'pets',
    description: '🐱 How your pet actually feels — hunger, bond and workload, read off the record',
    usage: '!petmood [name]',
    hint: 'Nothing is invented here: a pet with an empty bowl is peckish whatever its bond says.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petmood', async () => {
      await react('🐱');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to read. Adopt one with `!adopt`, or name the pet you mean.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const mood = moodOf(pet);
      const hunger = clamp(pet.hunger);
      const bond = clamp(pet.bond);

      // What would change it. The two levers the pet actually has.
      const fixes = [];
      if (hunger <= 35) fixes.push('🍖 `!petfeed` — 100 K-Cash for 25 hunger');
      if (hunger >= 85) fixes.push('😴 `!petsleep` — free, and it recovers hunger over 8h');
      if (bond < 3) fixes.push('💘 `!petlove` or `!petplay` — bond is permanent power');
      if (clamp(pet.stamina) < 5) fixes.push('⚡ Stamina is spent — it refills one point an hour');

      await reply(
        `🐱 **${pet.name} IS ${mood.label}** · CHAPTER 2: GRIND\n`
        + '· · · · · · ·\n'
        + `${mood.emoji} ${mood.label}\n`
        + `🍖 Hunger: ${hunger}/100\n`
        + `💘 Bond: ${bond}\n`
        + `⚡ Stamina: ${clamp(pet.stamina)}/5\n`
        + `⚔️ Battles won: ${num(clamp(pet.stats && pet.stats.battles))}\n`
        + (fixes.length ? `🛠️ ${fixes.join('\n🛠️ ')}\n` : '')
        + `📖 ${mood.note}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // THE BOND LEDGER + bond buying
  // ─────────────────────────────────────────────────────────
  {
    name: 'petbond',
    aliases: ['bond', 'petbondledger'],
    category: 'pets',
    description: '💘 Bond ledger — view bond points or buy one (1,000 K-Cash)',
    usage: '!petbond [name] [buy]',
    hint: 'No second arg: view the bond ledger. `!petbond <name> buy`: buy one bond point for 1,000 K-Cash (+25 power). Max 10.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbond', async () => {
      await react('💘');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to read. Adopt one with `!adopt`, or name the pet you mean.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }

      const bond = clamp(pet.bond);
      const action = String(args[args.length - 1] || '').toLowerCase();

      // ── buy a bond point ──
      if (action === 'buy') {
        if (bond >= 10) {
          await reply(`💖 ${pet.name}'s bond is already at maximum (10).`, event.messageID);
          return;
        }
        const cost = 1000;
        if (clamp(userDoc.coins || 0) < cost) {
          await reply(`💸 Bonding costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
          return;
        }
        await spend(userDoc, cost, 'pet:bond', { pet: pet.name });
        pet.bond = bond + 1;
        await save(pet);

        await reply(
          `💖 **Bond with ${pet.name} increased!** · CHAPTER 5: LOVE & BABY TITANS\n`
          + '· · · · · · ·\n'
          + `🤝 Bond points: ${bond} → ${pet.bond}/10\n`
          + `⚡ Power bought with bond: +${num((pet.bond) * 25)}\n`
          + `💸 Cost: ${kc(cost)}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 Bond survives \`!petprestige\` and \`!petevolve\`. Power does not forget.`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── view bond ledger ──
      const bought = bond * 25;
      const power = powerOf(pet, userDoc);
      const next = 25 * (bond + 1);

      await reply(
        `💘 **THE BOND LEDGER — ${pet.name}** · CHAPTER 5: LOVE & BABY TITANS\n`
        + '· · · · · · ·\n'
        + `🤝 Bond points: ${bond}\n`
        + `⚡ Power bought with bond: +${num(bought)}\n`
        + `🧬 Base power: ${num(clamp(pet.basePower))}\n`
        + `💪 Total power: ${num(power)}\n`
        + (bond > 0 ? `🎯 The next bond point is worth +25 more power (${num(next)} total from bond).` : '🎯 The first bond point is worth +25 power — `!petbond <name> buy` or `!petlove`.')
        + '\n📖 Bond survives `!petprestige` and `!petevolve`. Power does not forget.',
        event.messageID,
      );
    }),
  },

  {
    name: 'pettournament',
    aliases: ['pettour', 'pettourney'],
    category: 'pets',
    description: '🏆 Pet tournament — huge prize pool, top pets fight',
    usage: '!pettournament',
    hint: 'A tournament of pets. Huge prize pool. Top pets fight to the death.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'pettournament', async () => {
      await react('🏆');
      if (!mongo.isReady()) { await reply('💾 Tournament offline.', event.messageID); return; }
      const pets = await Pet.find({ isDead: false }).sort({ basePower: -1, level: -1 }).limit(8);
      if (pets.length < 2) { await reply('🏆 Not enough pets to run a tournament.', event.messageID); return; }
      // Simple bracket: highest power wins each round.
      let contenders = pets.slice();
      const rounds = [];
      while (contenders.length > 1) {
        const next = [];
        for (let i = 0; i < contenders.length; i += 2) {
          if (i + 1 >= contenders.length) { next.push(contenders[i]); continue; }
          const a = contenders[i], b = contenders[i+1];
          const wa = powerOf(a) >= powerOf(b) ? a : b;
          next.push(wa);
          rounds.push(`${a.emoji || '🐉'} ${a.name} vs ${b.emoji || '🐉'} ${b.name} → ${wa.emoji || '🐉'} ${wa.name}`);
        }
        contenders = next;
      }
      const winner = contenders[0];
      const owner = await User.findOne({ uid: winner.ownerUid });
      if (owner) {
        await earn(owner, 50000000, 'pet:tournament_prize', { pet: winner.name, champion: winner.ownerUid });
      }
      await reply(
        '🏆 **PET TOURNAMENT — CHAMPION**\n'
        + '· · · · · · ·\n'
        + rounds.join('\n') + '\n'
        + '· · · · · · ·\n'
        + `👑 Winner: ${winner.emoji || '🐉'} ${winner.name} (owner: ${owner ? owner.name : winner.ownerUid})\n`
        + '💰 Prize: 500,000 K-Cash + 10x Titan Stones\n'
        + '📖 May the best beast win.',
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 43 — pet leaderboard (top 10 strongest pets)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petlb',
    aliases: ['petleaderboard', 'pettop', 'petpit'],
    category: 'pets',
    description: '🐉 Top 10 strongest pets in the Pit — combat power, owners, canvas card',
    usage: '!petlb',
    hint: 'Ranks every living pet by combat power (basePower + level × 10 + prestige × 50, evolved ×1.4). Safe pets can be seen but not attacked.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'petlb', async () => {
      await react('🐉');
      if (!mongo.isReady()) {
        await reply('💾 The Pit ledger is closed — the city grid is down right now.', event.messageID);
        return;
      }

      // Top contenders by raw basePower, then re-sort by true combat power in JS
      // (battlePower applies the evolved ×1.4 form bonus that the DB cannot see).
      const contenders = await Pet.find({ isDead: false })
        .sort({ basePower: -1, level: -1, prestige: -1 })
        .limit(60)
        .lean();

      if (!contenders.length) {
        await reply('🐾 No pets have been adopted yet. Be the first with `!adopt`.', event.messageID);
        return;
      }

      const rows = contenders
        .map((p) => {
          const power = pb.battlePower(p);
          return {
            rank: 0,
            ownerUid: String(p.ownerUid),
            ownerName: p.ownerName || '',
            pet: {
              name: p.name,
              emoji: p.emoji || '🐉',
              level: Number(p.level) || 1,
              power,
            },
          };
        })
        .sort((a, b) => b.pet.power - a.pet.power)
        .slice(0, 10)
        .map((row, i) => ({ ...row, rank: i + 1 }));

      const card = await cards.petLeaderboardCard({ rows, api });
      if (card) {
        const topLine = rows[0];
        const topOwner = topLine.ownerName && !profile.isPlaceholderName(topLine.ownerName)
          ? topLine.ownerName
          : `Hunter ${String(topLine.ownerUid || '').slice(-4)}`;
        await reply({
          body: `🐉 **PIT KINGS** — ${rows.length} strongest pets in iKON City.\n`
            + `👑 Champion: ${topLine.pet.emoji} ${topLine.pet.name} ⚡${num(topLine.pet.power)} (by ${topOwner})\n`,
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      // Text fallback when canvas is unavailable.
      const medals = ['🥇', '🥈', '🥉'];
      const lines = rows.map((r, i) => {
        const owner = r.ownerName && !profile.isPlaceholderName(r.ownerName)
          ? r.ownerName
          : `Hunter ${String(r.ownerUid || '').slice(-4)}`;
        return `${medals[i] || `${i + 1}.`} ${r.pet.emoji} ${r.pet.name} ⚡${num(r.pet.power)} (Lv ${r.pet.level}) — by ${owner}`;
      }).join('\n');
      await reply(
        `🐉 **PIT KINGS — TOP 10 STRONGEST PETS**\n`
        + '· · · · · · ·\n'
        + `${lines}\n`
        + `💡 Reply \`!petfight\` to an UNSAFE pet owner's message to challenge them.\n`
        + `📖 ${story()}`
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

];