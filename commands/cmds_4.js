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
const { fmt, guard } = require('../bot/helpers');
const userTarget = require('../bot/target');
const rarity = require('../bot/content');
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

// ── Pet slot pricing ──
// Slots 1-3 are free. Slots 4-10 cost coins, escalating with each purchase.
// Index 0 = slot 4, index 6 = slot 10. Max 10 slots total.
const PET_SLOT_PRICES = [50000, 100000, 175000, 275000, 400000, 600000, 850000];
const MAX_PET_SLOTS = 10;
const FREE_PET_SLOTS = 3;

/** Total pet slots a hunter owns (3 free by default). */
function petSlotLimit(userDoc) {
  return Math.min(Math.max(Number(userDoc.petSlots || FREE_PET_SLOTS), FREE_PET_SLOTS), MAX_PET_SLOTS);
}

/** Coins required to buy the next slot, or null when at the max. */
function nextPetSlotCost(userDoc) {
  const current = petSlotLimit(userDoc);
  if (current >= MAX_PET_SLOTS) return null;
  const index = current - FREE_PET_SLOTS; // slot 4 -> index 0
  return PET_SLOT_PRICES[index] || null;
}

/** Error message if the hunter is at their pet slot limit, else null. */
function petSlotFull(userDoc, owned) {
  const limit = petSlotLimit(userDoc);
  if (owned >= limit) {
    return `🚫 Pet slot limit reached (${owned} / ${limit}). Buy more slots with \`!petslot buy\` or release a pet with \`!petrelease <name>\`.`;
  }
  return null;
}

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
  celestial: { name: 'Celestial Stone', emoji: '☀️', price: 500000, rarity: 'divine', desc: 'Radiates pure solar energy. For the final tier.' },
  abyss:     { name: 'Abyss Stone',     emoji: '🕳️', price: 750000, rarity: 'divine', desc: 'From the bottom of everything. Nothing returns.' },
  revive: { name: 'Revive Crystal', emoji: '💠', price: 25000, rarity: 'rare', desc: 'Pulls a dead pet back. Halves the resurrection bill.' },
  phoenix:   { name: 'Phoenix Down',    emoji: '🐦', price: 45000, rarity: 'epic',   desc: 'Revives a pet instantly with full hunger and thirst.' },
};

// ── PET FOOD — hunger restoration, priced by quality ──
const PET_FOOD = {
  raw_feed:  { emoji: '🍖', name: 'Raw Feed',         price: 100,  restore: 25,  desc: '+25 hunger. The reason pets stay alive.' },
  kibble:    { emoji: '🦴', name: 'Kibble',          price: 200,  restore: 50,  desc: '+50 hunger. Crunchy and filling.' },
  premium:   { emoji: '🍗', name: 'Premium Kibble',  price: 400,  restore: 75,  desc: '+75 hunger. Vet-approved nutrition.' },
  stew:      { emoji: '🍲', name: "Hunter's Stew",   price: 800,  restore: 100, desc: 'Fills hunger completely. Hearty meal.' },
  feast:     { emoji: '🍷', name: "Feast of Champions", price: 1500, restore: 100, stam: 5, desc: 'Full hunger + stamina boost.' },
  ambrosia:  { emoji: '🍇', name: 'Ambrosia',           price: 3000, restore: 100, stam: 10, desc: 'Food of the gods. Full hunger + big stamina boost.' },
};

// ── PET WATER — thirst restoration ──
const PET_WATER = {
  water:     { emoji: '💧', name: 'Water',           price: 50,   restore: 50,  desc: '+50 thirst. Fresh from the tap.' },
  electrolyte: { emoji: '🧃', name: 'Electrolyte Water', price: 150, restore: 100, desc: 'Fills thirst completely.' },
  spring:    { emoji: '⛲', name: 'Mineral Spring',  price: 300,  restore: 100, stam: 2, desc: 'Full thirst + stamina.' },
  nectar:    { emoji: '🍯', name: 'Nectar of Life',   price: 600,  restore: 100, stam: 5, desc: 'Full thirst + major stamina boost.' },
};

// ── PET CUSTOMS — cosmetic gear equipped on the pet ──
const PET_CUSTOMS = {
  hat:    { emoji: '🎩', name: 'Pet Hat',    price: 500,  desc: 'Cosmetic. Makes your pet look fancy.' },
  bowtie: { emoji: '🎀', name: 'Pet Bowtie', price: 750,  desc: 'Cosmetic. Classy.' },
  crown:  { emoji: '👑', name: 'Pet Crown',  price: 2000, desc: 'Cosmetic. Royal treatment.' },
  cloak:  { emoji: '🧥', name: 'Pet Cloak',  price: 3500, desc: 'Cosmetic. Mysterious and shadowy.' },
  mask:   { emoji: '🎭', name: 'Pet Mask',   price: 5000, desc: 'Cosmetic. Hides the pet\'s true face.' },
};

// ── PET BATTLE ITEMS — consumed before/during pet battles ──
const PET_BATTLE = {
  elixir:  { emoji: '⚡', name: 'Pet Battle Elixir',  price: 3000, desc: '+10% pet battle win chance next fight.' },
  armor:   { emoji: '🛡️', name: 'Pet Armor',         price: 5000, desc: '-10% damage taken in next pet battle.' },
  tonic:   { emoji: '💪', name: 'Pet Strength Tonic', price: 2000, desc: '+5 power in next pet battle.' },
  charm:   { emoji: '🍀', name: 'Pet Lucky Charm',   price: 4000, desc: '+15% catch chance on next pet hunt.' },
  ward:    { emoji: '🔮', name: 'Pet Ward Stone',    price: 6000, desc: 'Pet takes no damage from one attack.' },
};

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

  // Overhaul permanents: personality, awakening, mastery and habitat.
  // Old pets default to loyal/unawakened/zero, so this is additive for them.
  const personality = PERSONALITIES[pet.personality] || PERSONALITIES.loyal;
  power *= personality.power;
  if (pet.awakened) power *= 1.25;
  power += Math.floor((Number(pet.mastery) || 0) * 2) + (Number(pet.habitatBonus) || 0);

  const now = Date.now();
  if (pet.blessedUntil && now < new Date(pet.blessedUntil).getTime()) power *= 1.1;
  if (pet.boostUntil && now < new Date(pet.boostUntil).getTime()) power *= 1.25;
  // A curse lands on the pet (petcurse writes pet.cursedUntil); the owner
  // field is kept as a fallback for any caller that passes the userDoc.
  const cursedUntil = pet.cursedUntil || (owner && owner.cursedUntil) || null;
  if (cursedUntil && now < new Date(cursedUntil).getTime()) power *= 0.9;
  if (pet.hunger !== undefined && clamp(pet.hunger) <= 0) power *= 0.5;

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
  const hunger = clamp(pet && pet.hunger);
  const thirst = clamp(pet && pet.thirst);
  const bond = clamp(pet && pet.bond);
  const battles = clamp(pet && pet.stats && pet.stats.battles);
  const fedAgo = pet && pet.lastFeed ? Date.now() - new Date(pet.lastFeed).getTime() : null;

  if (hunger <= 15) return { emoji: '😿', label: 'STARVING', note: 'It has not eaten properly in days. Feed it before it decides to eat your boot.' };
  if (thirst <= 20) return { emoji: '🥀', label: 'DEHYDRATED', note: 'It is dry as the desert. Water it with `!petwater`.' };
  if (hunger <= 35) return { emoji: '😾', label: 'PECKISH', note: 'Hungry, and not hiding it.' };
  if (bond >= 8) return { emoji: '😻', label: 'DEVOTED', note: 'It would follow you into a raid.' };
  if (bond >= 3) return { emoji: '😸', label: 'BONDED', note: 'It knows your footsteps by now.' };
  if (hunger >= 85 && thirst >= 85 && (fedAgo === null || fedAgo < 6 * 3600 * 1000)) {
    return { emoji: '😺', label: 'CONTENT', note: 'Fed, watered, rested, and still standing.' };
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
/** Apply hunger + thirst decay to every living pet and return the survivors.
 *
 * Hunger decays 4 pts/hour since last feed, thirst 3 pts/hour since last
 * drink; a pet at either 0 dies. Runs on every pet lookup so neglected pets
 * die even when the owner never opens !pet.
 */
async function applyHungerDecay(pets) {
  const now = Date.now();
  const HUNGER_DECAY_PER_HOUR = 4; // 100 hunger / 24 hours ≈ 4 per hour
  const THIRST_DECAY_PER_HOUR = 3; // 100 thirst / ~33 hours ≈ 3 per hour
  for (const p of pets) {
    if (p.isDead) continue;

    const lastFeed = p.lastFeed ? new Date(p.lastFeed).getTime()
      : p.createdAt ? new Date(p.createdAt).getTime() : now;
    const lastDrink = p.lastDrink ? new Date(p.lastDrink).getTime()
      : p.createdAt ? new Date(p.createdAt).getTime() : now;
    const hoursIdle = Math.max(0, (now - lastFeed) / (60 * 60 * 1000));
    const hoursThirsty = Math.max(0, (now - lastDrink) / (60 * 60 * 1000));
    const hungerDecay = Math.floor(hoursIdle * HUNGER_DECAY_PER_HOUR);
    const thirstDecay = Math.floor(hoursThirsty * THIRST_DECAY_PER_HOUR);
    if (hungerDecay > 0) {
      p.hunger = Math.max(0, clamp(p.hunger) - hungerDecay);
      p.lastFeed = new Date(now);
      p.markModified('hunger');
    }
    if (thirstDecay > 0) {
      p.thirst = Math.max(0, clamp(p.thirst) - thirstDecay);
      p.lastDrink = new Date(now);
      p.markModified('thirst');
    }

    if (clamp(p.hunger) <= 0 || clamp(p.thirst) <= 0) {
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
  // No name given: fall back to the equipped (active) pet so a player with
  // several pets but one active doesn't get "you have multiple pets" when
  // they just want to send their active pet out. Only ambiguous *named*
  // lookups return an array.
  if (!key) {
    const equipped = await Pet.findOne({ ownerUid: String(uid), equipped: true, isDead: { $ne: true } })
      .sort({ basePower: -1, level: -1 });
    if (equipped) return equipped;
    // Nothing equipped: fall through to the strongest living pet.
    const all = await Pet.find({ ownerUid: String(uid), isDead: { $ne: true } })
      .sort({ basePower: -1, level: -1 });
    const alive = await applyHungerDecay(all);
    if (!alive.length) return null;
    return alive[0];
  }

  let filter = { ownerUid: String(uid) };
  if (key) {
    if (/^[0-9a-fA-F]{24}$/.test(key)) {
      filter._id = key;
    } else if (/^[0-9a-fA-F]{6,}$/.test(key) && key.length < 24) {
      filter._id = new RegExp(`^${key}`, 'i');
    } else {
      const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Full name with an optional trailing number, with or without a space:
      // `necrotitan3`, `necrotitan #3`, and the bare base name all resolve.
      const nameRx = new RegExp(`^(?:${esc})(?:\\s*#?\\d+)?$`, 'i');
      // A pet's stored `name` is its display name (e.g. "iKON Titan Prime"),
      // while its `type` is the species id (e.g. "titanprime"). Let players
      // equip/inspect by either so `!petequip titanprime` finds their
      // titanprime pet instead of saying "no living pet called titanprime".
      filter.$or = [
        { name: nameRx },
        { type: new RegExp(`^${esc}$`, 'i') },
      ];
    }
  }
  const pets = await Pet.find(filter).sort({ basePower: -1, level: -1 });
  // An explicit typed name can target a dead pet (for revive/delete), so do
  // not filter dead ones out here; the caller decides. Only the no-name path
  // and ambiguous lists should ignore corpses.
  if (key) {
    const named = pets;
    if (named.length === 1) return named[0];
    if (named.length > 1) return named;
    return null;
  }
  const living = await applyHungerDecay(pets);
  if (!living.length) return null;
  if (living.length === 1) return living[0];
  return living; // ambiguous: caller must disambiguate
}

/** Resolve a pet plus an optional trailing action token.
 *
 * Commands that take `!cmd <pet name> <action>` must not pass the action
 * token to getPet, or multi-word pet names like "Mastery Pet" fail to resolve.
 * The full argument list is tried first so a pet literally named "train" still
 * works; only when it does not resolve is the last token treated as an action.
 */
async function resolvePetArgs(uid, args, actions) {
  const full = await getPet(uid, args);
  const last = String(args[args.length - 1] || '').toLowerCase();
  if (args.length > 1 && actions.has(last)) {
    const short = await getPet(uid, args.slice(0, -1));
    if (short && !Array.isArray(short)) return { pet: short, action: last, hadAction: true };
    if (Array.isArray(full)) return { pet: full, action: last, hadAction: true };
  }
  return { pet: full, action: args.length > 1 && actions.has(last) ? last : undefined, hadAction: false };
}

/** A name that is unique among one owner's pets.
 *
 * The first pet keeps the plain name; a duplicate gets a trailing number with
 * NO space — `necrotitan`, then `necrotitan2`, `necrotitan3`, and so on. The
 * number is unique across the whole collection (not just the one base name),
 * so `!pet necrotitan3` always resolves to exactly one pet. The old spaced
 * scheme (`necrotitan #2`) is still accepted for existing pets.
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
    const nl = n.toLowerCase();
    const spaced = nl.match(/ #(\d+)$/);
    if (spaced) max = Math.max(max, Number(spaced[1]));
    // Trailing number only counts as a suffix when it belongs to this base
    // name (so "my pet 2" does not bump the counter for "my pet").
    const joined = nl.match(new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`));
    if (joined) max = Math.max(max, Number(joined[1]));
  }
  let n = Math.max(2, max + 1);
  while (lower.has(`${clean}${n}`.toLowerCase())) n += 1;
  return `${clean}${n}`;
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

/** A dead pet is gone for good after this many hours (3 days). */
const GRAVE_HOURS = 72;

/** Has a dead pet been dead long enough to be deleted forever? */
const graveExpired = (pet) => (
  pet.isDead && pet.diedAt && (Date.now() - new Date(pet.diedAt).getTime() > GRAVE_HOURS * 3600 * 1000)
);

/** Delete any pet that has been dead past the 3-day window. */
async function reapGraves(uid) {
  if (!mongo.isReady()) return [];
  const gone = await Pet.find({ ownerUid: String(uid), isDead: true });
  const reaped = [];
  for (const pet of gone) {
    if (graveExpired(pet)) {
      reaped.push(pet.name);
      await Pet.deleteOne({ _id: pet._id });
    }
  }
  return reaped;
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
  const isSpar = mode === 'spar';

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

  // Record the fight and feed progression. Combo/counter/ultimate windows are
  // single-battle buffs, so they are cleared after this battle resolves.
  const battleLines = result.log.map((line) => String(line).replace(/^\*+/, '').replace(/\*+$/, ''));
  recordBattleLog(atkPet, battleLines);
  if (defPet) recordBattleLog(defPet, battleLines);
  if (result.aFinal && result.aFinal.status) Object.assign(atkPet.statuses || {}, result.aFinal.status);
  if (defPet && result.bFinal && result.bFinal.status) Object.assign(defPet.statuses || {}, result.bFinal.status);
  if (winnerPet) {
    winnerPet.mastery = Math.min(100, (Number(winnerPet.mastery) || 0) + 1);
    grantMilestone(winnerPet, 'battle_win', null, 0);
  }
  atkPet.comboUntil = null;
  atkPet.counterUntil = null;
  atkPet.ultimateUntil = null;
  if (defPet) {
    defPet.comboUntil = null;
    defPet.counterUntil = null;
    defPet.ultimateUntil = null;
  }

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
  } else if (mode === 'pvp' && !isSpar) {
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
      payoutText += `💀 **${loserPet.name} IS DEAD.** Revive it: \`!petrevive\` (3 days before it is gone).\n`;
    }
  }

  if (isSpar) {
    payoutText = '🤝 Friendly spar — no stake, no ranking reward and no hunger penalty.\n';
  }

  // ── winner XP + evolution ──
  const xpGained = 100;
  const levelsGained = pb.grantXp(winnerPet, xpGained);
  const evolved = pb.evolveIfReady(winnerPet);
  if (levelsGained || evolved) {
    await save(winnerPet);
  }

  // ── record wins (spar is practice, not a ranked result) ──
  if (!isSpar) {
    winnerPet.stats.wins = clamp(winnerPet.stats.wins) + 1;
    winnerPet.stats.kills = clamp(winnerPet.stats.kills) + 1;
  }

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
      + `📖 ${story()}`,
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

// ───────────────────────────────────────────────────────────
// Pet overhaul — personalities, transformation and care
// ───────────────────────────────────────────────────────────

const PERSONALITIES = {
  brave: { name: 'Brave', emoji: '🦁', power: 1.05, note: 'Hits harder when it is the first attacker.' },
  loyal: { name: 'Loyal', emoji: '💛', power: 1, note: 'Steady. No gimmicks, just a reliable partner.' },
  aggressive: { name: 'Aggressive', emoji: '🔥', power: 1.08, note: 'More damage, slightly less defence.' },
  intelligent: { name: 'Intelligent', emoji: '🧠', power: 1.03, note: 'Better critical chances and skill focus.' },
  defensive: { name: 'Defensive', emoji: '🛡️', power: 1.04, note: 'Takes hits better and holds formation.' },
};

const PERSONALITY_IDS = Object.keys(PERSONALITIES);

const AWAKEN_ABILITIES = {
  fire: 'Ember Nova — burns the target for the rest of the fight.',
  water: 'Tidal Lock — slows the opponent\'s next attack.',
  earth: 'Quake Anchor — reduces incoming damage.',
  wind: 'Gale Step — dodges the next hit.',
  light: 'Dawn Verdict — critical strikes land harder.',
  dark: 'Umbral Edge — ignores one status effect.',
};

const COMBOS = [
  { id: 'steam', name: 'Steam Burst', emoji: '💨', a: 'ember', b: 'squirt', mult: 1.35, desc: 'Fire meets water. A scalding blast that ignores guard.' },
  { id: 'static', name: 'Static Surge', emoji: '⚡', a: 'flamethrower', b: 'judgment', mult: 1.4, desc: 'Fire and judgment in one arc. Chain crit.' },
  { id: 'tidal', name: 'Tidal Crush', emoji: '🌊', a: 'tidalwave', b: 'inferno', mult: 1.45, desc: 'A wave that carries a firestorm inland.' },
  { id: 'sand', name: 'Sandstorm', emoji: '🏜️', a: 'quake', b: 'gust', mult: 1.3, desc: 'A gritty siege that blinds and wears down.' },
  { id: 'frost', name: 'Frostfire', emoji: '🥶', a: 'hurricane', b: 'inferno', mult: 1.4, desc: 'Freeze, then ignite. The target cannot act twice.' },
  { id: 'void', name: 'Void Collapse', emoji: '🕳️', a: 'void', b: 'judgment', mult: 1.5, desc: 'Rare and expensive: remove a slice of existence.' },
];

const ULTIMATES = {
  fire: { name: 'Solar Flare', emoji: '🌞', cost: 70, power: 1.5, desc: 'A sunrise aimed at one opponent.' },
  water: { name: 'Tidal Collapse', emoji: '🌊', cost: 70, power: 1.45, desc: 'The ocean drops onto the target in one wave.' },
  earth: { name: 'Continental Drift', emoji: '🌍', cost: 70, power: 1.5, desc: 'The ground itself moves against the target.' },
  wind: { name: 'Supercell', emoji: '🌪️', cost: 70, power: 1.45, desc: 'A storm that wraps the target and strips its guard.' },
  light: { name: 'Final Judgment', emoji: '✨', cost: 80, power: 1.55, desc: 'A verdict with no appeal and no weakness.' },
  dark: { name: 'Event Horizon', emoji: '🕳️', cost: 80, power: 1.55, desc: 'Everything near the target falls inward.' },
  default: { name: 'Awakened Surge', emoji: '✨', cost: 70, power: 1.4, desc: 'A generic surge of everything the pet has learned.' },
};

const SEASONS = [
  { id: 'autumn', name: 'Autumn Molt', emoji: '🍂', start: '09-01', end: '11-30', challenge: 'Win 3 battles with a pet that has a mutation.' },
  { id: 'winter', name: 'Winter Molt', emoji: '❄️', start: '12-01', end: '02-28', challenge: 'Complete 2 daycare collections in one season.' },
  { id: 'spring', name: 'Spring Molt', emoji: '🌸', start: '03-01', end: '05-31', challenge: 'Reach mastery 50 on any pet.' },
  { id: 'summer', name: 'Summer Molt', emoji: '☀️', start: '06-01', end: '08-31', challenge: 'Catch or rescue one rare pet.' },
];

const BOUNTY_TARGETS = DANGEROUS_PETS.filter((p) => ['rare', 'epic', 'legendary', 'mythic', 'divine'].includes(p.rarity));

/** Initialise additive fields on an old pet so strict saves and new checks never see undefined. */
function ensurePetState(pet) {
  if (!pet) return pet;
  const defaults = {
    personality: 'loyal',
    awakened: false,
    awakenForm: '',
    fusionOf: '',
    fusionName: '',
    mutation: '',
    mastery: 0,
    milestones: [],
    milestoneClaims: [],
    cleanliness: 100,
    stress: 0,
    statuses: {},
    comboUntil: null,
    counterUntil: null,
    ultimateUntil: null,
    ultimateEnergy: 0,
    ultimateCharges: 0,
    battleLog: [],
    daycareActive: false,
    daycareSince: null,
    daycareSpot: '',
    habitatLevel: 0,
    habitatBonus: 0,
    bondSkills: [],
    equipment: {},
    seasonId: '',
    seasonClaimed: false,
    bountyId: '',
    bountyTarget: '',
    bountyReward: 0,
    bountyClaimed: false,
    discovered: [],
    origin: '',
    seasonProgress: 0,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (pet[key] === undefined || pet[key] === null) pet[key] = value;
  }
  if (!Array.isArray(pet.milestones)) pet.milestones = [];
  if (!Array.isArray(pet.battleLog)) pet.battleLog = [];
  if (!Array.isArray(pet.bondSkills)) pet.bondSkills = [];
  if (!Array.isArray(pet.discovered)) pet.discovered = [];
  if (!Array.isArray(pet.milestoneClaims)) pet.milestoneClaims = [];
  if (pet.statuses === null || typeof pet.statuses !== 'object') pet.statuses = {};
  return pet;
}

function personalityOf(pet) {
  return PERSONALITIES[pet && pet.personality] || PERSONALITIES.loyal;
}

/** Power including the overhaul's permanent multipliers. */
function effectivePower(pet) {
  if (!pet) return 0;
  return powerOf(pet);
}

/** Combat power used by the shared battle engine, kept in sync with effectivePower. */
function battlePowerWithOverhaul(pet) {
  if (!pet) return 1;
  const base = pb.battlePower(pet);
  const personality = personalityOf(pet);
  const awakened = pet.awakened ? 1.25 : 1;
  const mastery = Math.floor((Number(pet.mastery) || 0) * 2);
  const habitat = Number(pet.habitatBonus) || 0;
  return Math.max(1, Math.floor(base * personality.power * awakened) + mastery + habitat);
}

/** Milestones are append-only; the same key never pays twice. */
function grantMilestone(pet, key, userDoc, reward = 0) {
  if (!pet) return false;
  ensurePetState(pet);
  const list = pet.milestones;
  if (list.includes(key)) return false;
  list.push(key);
  if (reward > 0 && userDoc) {
    userDoc.coins = clamp((userDoc.coins || 0) + reward);
  }
  return true;
}

/** Claim the one-time rewards for milestones the player has not claimed yet. */
function claimMilestone(pet, userDoc) {
  ensurePetState(pet);
  const rewards = [
    ['battle_win', 250],
    ['evolved', 500],
    ['trained_10', 500],
    ['awakened', 1500],
    ['fused', 1000],
    ['mutated', 750],
    ['mastery_25', 1000],
    ['mastery_50', 2000],
    ['mastery_75', 3000],
    ['mastery_100', 5000],
  ];
  const claimed = pet.milestoneClaims || [];
  const gained = [];
  for (const [key, amount] of rewards) {
    if ((pet.milestones || []).includes(key) && !claimed.includes(key)) {
      claimed.push(key);
      if (userDoc) userDoc.coins = clamp((userDoc.coins || 0) + amount);
      gained.push(`${key} (+${kc(amount)})`);
    }
  }
  pet.milestoneClaims = claimed;
  return gained;
}

/** The next milestone a pet is close to, for progress lines. */
function nextMilestone(pet) {
  const list = pet.milestones || [];
  const all = [
    ['battle_win', 'First battle win'],
    ['evolved', 'First evolution'],
    ['trained_10', '10 training sessions'],
    ['awakened', 'Awakened form'],
    ['fused', 'Fused with another pet'],
    ['mutated', 'A rare mutation'],
    ['mastery_25', 'Mastery 25'],
    ['mastery_50', 'Mastery 50'],
    ['mastery_75', 'Mastery 75'],
    ['mastery_100', 'Mastery 100'],
  ];
  for (const [key, label] of all) if (!list.includes(key)) return { key, label };
  return null;
}

/** Care needs that are actually out of range, in display order. */
function petNeeds(pet) {
  ensurePetState(pet);
  const needs = [];
  const hunger = clamp(pet.hunger);
  const thirst = clamp(pet.thirst);
  const clean = clamp(pet.cleanliness);
  const stress = clamp(pet.stress);
  if (hunger < 70) needs.push(`🍖 Hunger ${hunger}/100 — \`!petfeed\` (+25)`);
  if (thirst < 70) needs.push(`💧 Thirst ${thirst}/100 — \`!petwater\` (full)`);
  if (clean < 70) needs.push(`🧼 Cleanliness ${clean}/100 — \`!petplay\` (+10, also relieves stress)`);
  if (stress > 40) needs.push(`😣 Stress ${stress}/100 — \`!petplay\` (-10, also raises cleanliness)`);
  if (clamp(pet.stamina) < 5) needs.push(`⚡ Stamina ${clamp(pet.stamina)}/${pb.STAMINA_MAX} — \`!petsleep\` to rest or \`!petfeed\` to feed`);
  if (pet.isDead) needs.push('💀 Dead — \`!petrevive\`');
  return needs;
}

/** Persist the last few battle turns without growing without bound. */
function recordBattleLog(pet, lines) {
  if (!pet || !Array.isArray(lines) || !lines.length) return;
  ensurePetState(pet);
  pet.battleLog = [...lines, ...(pet.battleLog || [])].slice(0, 20);
}

/** Skill metadata the battle engine does not store: energy, cooldown, upgrade cost. */
function skillInfo(skill, tier = 0) {
  const mult = Number(skill.mult) || 1;
  return {
    id: skill.id,
    name: skill.name,
    emoji: skill.emoji,
    element: skill.element,
    mult,
    status: skill.status || null,
    statusChance: Number(skill.statusChance) || 0,
    energy: mult >= 1.5 ? 2 : 1,
    cooldown: mult >= 1.5 ? 2 : 1,
    upgradeCost: 500 + Math.floor(mult * 500),
    tier: clamp(tier),
    tierMult: pb.skillTierMult(tier),
  };
}

/** Combo eligibility: both skills must be known by the same pet. */
function findCombo(pet, comboId) {
  const combo = COMBOS.find((c) => c.id === String(comboId || '').toLowerCase());
  if (!combo) return null;
  if (!pb.knowsSkill(pet, combo.a) || !pb.knowsSkill(pet, combo.b)) return null;
  return combo;
}

/** Activate a combo for the next battle only. */
async function activateCombo(pet, comboId, userDoc) {
  const combo = findCombo(pet, comboId);
  if (!combo) return { ok: false, reason: 'skills' };
  ensurePetState(pet);
  pet.comboUntil = new Date(Date.now() + 10 * 60 * 1000);
  await save(pet);
  return { ok: true, combo };
}

/** Counter stance: a defensive posture for the next battle. */
async function activateCounter(pet, userDoc) {
  ensurePetState(pet);
  pet.counterUntil = new Date(Date.now() + 30 * 60 * 1000);
  await save(pet);
  return { ok: true };
}

/** Ultimate energy gain from care/training actions. */
function gainUltimateEnergy(pet, amount) {
  ensurePetState(pet);
  pet.ultimateEnergy = Math.max(0, Math.min(100, (Number(pet.ultimateEnergy) || 0) + amount));
}

/** Activate the ultimate if energy allows; returns the ultimate definition. */
function activateUltimate(pet) {
  ensurePetState(pet);
  const energy = Number(pet.ultimateEnergy) || 0;
  if (energy < 70) return null;
  const def = ULTIMATES[pet.element] || ULTIMATES.default;
  pet.ultimateEnergy = energy - 70;
  pet.ultimateCharges = Math.min(3, (Number(pet.ultimateCharges) || 0) + 1);
  pet.ultimateUntil = new Date(Date.now() + 60 * 60 * 1000);
  return def;
}

/** A fusion needs two living pets of the same element and enough level. */
function fusionEligible(a, b) {
  if (!a || !b || a._id && b._id && String(a._id) === String(b._id)) return false;
  if (a.isDead || b.isDead) return false;
  if ((Number(a.level) || 1) < 20 || (Number(b.level) || 1) < 20) return false;
  const ae = a.element || pb.elementFor(a.type);
  const be = b.element || pb.elementFor(b.type);
  return ae === be;
}

/** Roll a mutation; the pet keeps the record even when no roll hits. */
function mutationRoll(pet) {
  ensurePetState(pet);
  const roll = Math.random();
  if (roll < 0.08) {
    const options = [
      { id: 'golden', name: 'Golden Mutation', emoji: '✨', power: 1.15, note: 'Golden light. +15% power.' },
      { id: 'shadow', name: 'Shadow Mutation', emoji: '🌑', power: 1.1, note: 'A shadow form. +10% power and better evasion.' },
      { id: 'thorn', name: 'Thorn Mutation', emoji: '🌿', power: 1.05, note: 'Living armor. +5% power and status resistance.' },
    ];
    const mutation = pick(options);
    pet.mutation = `${mutation.id}:${mutation.name}`;
    return mutation;
  }
  return null;
}

/** Current season for a date, or null outside every season window. */
function currentSeason(now = Date.now()) {
  const d = new Date(now);
  const cur = (d.getMonth() + 1) * 100 + d.getDate();
  const parse = (s) => {
    const [m, day] = String(s).split('-').map(Number);
    return m * 100 + day;
  };
  for (const s of SEASONS) {
    const start = parse(s.start);
    const end = parse(s.end);
    // Winter runs across New Year, so compare numerically and allow wrapping.
    const active = start <= end ? cur >= start && cur <= end : cur >= start || cur <= end;
    if (active) return s;
  }
  return null;
}

/** Bounty board entries derived from the existing bestiary; no separate table. */
function bountyBoard() {
  return BOUNTY_TARGETS.slice(0, 8).map((p, i) => ({
    id: `bounty-${p.id}`,
    target: p.id,
    label: p.name,
    emoji: p.emoji,
    rarity: p.rarity,
    reward: 5000 * (i + 1),
    detail: `Defeat or capture a ${p.name}-class threat in a duel or hunt.`,
  }));
}

/** Replay entries newest first, capped for a readable message. */
function petReplay(pet) {
  ensurePetState(pet);
  return (pet.battleLog || []).slice(0, 10);
}

// Resolve first arg as item id or pet name for petfeed/petwater.
function resolveItemAndPet(args, catalogue) {
  const first = String(args[0] || '').toLowerCase();
  const item = catalogue[first];
  const petName = item ? args.slice(1).join(' ') : args.join(' ');
  return { item, petName, id: first };
}

module.exports = [
  // ─────────────────────────────────────────────────────────
  // 1
  // ─────────────────────────────────────────────────────────
  {
    name: 'pet',
    aliases: ['mypet'],
    category: 'pets',
    description: '🐾 Your pets — list them all, or view one in detail',
    usage: '!pet | !pet <name> | !pet #<number>',
    hint: 'With no args, lists every pet you own with a number. Use `!pet <name>` or `!pet #<number>` to view one pet in detail. Use `!petequip <name>` to set your active battle pet.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pet', async () => {
      await react('🐾');

      // ── !pet evolve <name> — delegate to the evolution command ──
      if (args[0] && String(args[0]).toLowerCase() === 'evolve') {
        const evoArgs = args.slice(1);
        if (!evoArgs || !evoArgs.length) {
          const lines = EVOLUTIONS.map((e) => `${(e.level % 25 === 0 ? '✅' : '▫️')} Lv ${e.level} — ${e.title}${e.stone ? ` · ${STONES[e.stone].emoji} ${STONES[e.stone].name}` : ' · no stone'} — ${e.blurb}`);
          await reply(
            `🌳 **EVOLUTION TREE**\n· · · · · · ·\n${lines.join('\n')}\n\n`
            + `Usage: \`!pet evolve <name>\` to evolve a pet.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        const pet = await getPet(userDoc.uid, evoArgs);
        if (!pet) {
          await reply('🐾 No living pet to evolve. Adopt one with `!adopt`.', event.messageID);
          return;
        }
        if (Array.isArray(pet)) {
          await reply(ambiguousPetList(pet, evoArgs.join(' ')));
          return;
        }
        if (pet.isDead) {
          await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\` before evolution.`, event.messageID);
          return;
        }
        if (pet.isPokemon) {
          await reply(`🐾 **${pet.name}** is a Pokemon — it cannot evolve through the pet system!`, event.messageID);
          return;
        }

        const next = EVOLUTIONS.find((e) => (Number(pet.level) || 1) < e.level);
        if (!next) {
          await reply(
            `👑 ${pet.name} has reached **iKON Titan**. There is nothing above this.\n`
            + `⚡ Power: ${num(powerOf(pet))}\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if ((Number(pet.level) || 1) < next.level) {
          const short = next.level - (Number(pet.level) || 1);
          await reply(
            `🔥 **EVOLUTION FAILED — ${pet.name} is not ready**\n`
            + '· · · · · · ·\n'
            + `📊 Needs Level ${next.level}, you are Level ${pet.level} (${short} short).\n`
            + `${next.stone ? `💎 Requires 1x ${STONES[next.stone].emoji} ${STONES[next.stone].name}.\n` : ''}`
            + `💪 Train with \`!trainpet\`. Stones from \`!petshop\` or \`!petexplore\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if (next.stone && !takeStone(pet, next.stone, 1)) {
          await reply(
            `🔥 **EVOLUTION HALTED — missing stone**\n`
            + '· · · · · · ·\n'
            + `📊 Level ${pet.level} ✅ — but you need 1x ${STONES[next.stone].emoji} ${STONES[next.stone].name}.\n`
            + `👛 Buy it for ${kc(STONES[next.stone].price)} with \`!petshop ${next.stone}\`.\n`
            + `🗺️ Or find one in \`!petexplore\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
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
          + `📖 ${story()}`,
          event.messageID,
        );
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
    description: `🥚 Adopt a starter dragon (1k) or buy one of ${DANGEROUS_PETS.length} dangerous pets`,
    usage: '!adopt [starter | <pet id>]',
    hint: '1,000 coins for a starter dragon, or buy one of the fifty dangerous pets outright.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'adopt', async () => {
      await react('🥚');
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline. No adoptions until the database wakes.', event.messageID);
        return;
      }

      const owned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
      const limit = Number(userDoc.petSlots || 3);
      if (owned >= limit) {
        await reply(
          `🚫 You already house ${owned} pets. Pet slot limit is ${limit}.\n`
          + `💡 Buy more slots with \`!petslot buy\`, or release one with \`!petrelease <name>\`.`,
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petinfo', async () => {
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
      ensurePetState(pet);
      const personality = personalityOf(pet);
      const next = nextMilestone(pet);
      const equipment = pet.equipment && typeof pet.equipment === 'object' ? pet.equipment : {};
      const equipmentLine = Object.entries(equipment).length
        ? Object.entries(equipment).map(([slot, item]) => `${slot}:${item}`).join(' · ')
        : 'none';

      await reply(
        `🔢 **POWER BREAKDOWN — ${pet.name}** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🧬 Base power: ${num(base)}\n`
        + `📊 Level: ${level} → +${num(level * 10)}\n`
        + `👑 Prestige: ${prestige} → +${num(prestige * 50)}\n`
        + `💙 Personality: ${personality.emoji} ${personality.name} (×${personality.power.toFixed(2)})\n`
        + (pet.awakened ? `✨ Awakened: ${pet.awakenForm || 'yes'}\n` : '🌙 Awakened: no\n')
        + `🧠 Mastery: ${Number(pet.mastery) || 0}/100 · 🏡 Habitat: ${Number(pet.habitatLevel) || 0} (+${num(pet.habitatBonus) || 0})\n`
        + `⚡ TOTAL POWER: **${num(effectivePower(pet))}** (includes personality, awakening, mastery and habitat)\n`
        + '· · · · · · ·\n'
        + `🍖 Hunger: ${clamp(pet.hunger)}/100 · 🧼 Cleanliness: ${clamp(pet.cleanliness)}/100 · 😣 Stress: ${clamp(pet.stress)}/100\n`
        + `🛡️ Safe: ${pet.isSafe ? 'ON' : 'OFF ⚠️'}\n`
        + `⚔️ Battles: ${num(stats.battles)} · W ${num(stats.wins)} · L ${num(stats.losses)}\n`
        + `👾 Kills: ${num(stats.kills)} · Explores: ${num(stats.explores)}\n`
        + `🧬 Fusion: ${pet.fusionOf || 'none'} · 🧪 Mutation: ${pet.mutation || 'none'}\n`
        + `🎒 Equipment: ${equipmentLine}\n`
        + `🏅 Next milestone: ${next ? next.label : 'all reached'}\n`
        + (bleedLine(pet) ? `${bleedLine(pet)}\n` : '')
        + `📖 ${story()}`,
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
          + `📖 ${story()}`,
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
            + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
    description: '🔥 Evolve your pet — lvl 15 Fire, 30 Inferno, 50 Titan, 75 Void, 100 iKON Titan; `tree` shows the full path',
    usage: '!petevolve [name|tree]',
    hint: 'Level 15 Fire, 30 Inferno, 50 Titan, 75 Void, 100 iKON Titan. Each one costs stones, and the stones cost money. `!petevolve tree` prints every tier and requirement; `!petevolution` is the full read-only tree with awakening/fusion/mutation paths.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petevolve', async () => {
      await react('🔥');
      if (String(args[0] || '').toLowerCase() === 'tree') {
        const lines = EVOLUTIONS.map((e) => `${(e.level % 25 === 0 ? '✅' : '▫️')} Lv ${e.level} — ${e.title}${e.stone ? ` · ${STONES[e.stone].emoji} ${STONES[e.stone].name}` : ' · no stone'} — ${e.blurb}`);
        await reply(
          `🌳 **EVOLUTION TREE**\n· · · · · · ·\n${lines.join('\n')}\n\n`
          + `✨ Awakening: Lv 50 + evolution (see \`!petevolution\` for the path).\n`
          + `🧬 Fusion: two Lv 20+ same-element pets, \`!petfusion\`.\n`
          + `🧪 Mutation: \`!petmutation\`.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet to evolve. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (pet.isPokemon) {
        await reply(`🐾 **${pet.name}** is a Pokemon — it cannot evolve through the pet system! Pokemon evolve through battle.`, event.messageID);
        skipCooldown();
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
          + `📖 ${story()}`,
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
          + `💪 Train with \`!trainpet\`. Stones from \`!petshop\` or \`!petexplore\`.\n`,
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
    hint: 'Five zones, and the deeper ones pay better and hurt worse. A pet can come back carrying nothing but a story. 2-hour cooldown.',
    cooldown: 7200000,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petexplore', async () => {
      await react('🗺️');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 You have no pet to send anywhere. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
        skipCooldown();
        return;
      }
      if (pet.isDead) {
        await reply(`💀 ${pet.name} is dead. Revive it with \`!petrevive\`.`, event.messageID);
        skipCooldown();
        return;
      }

      const last = pet.lastExplore ? new Date(pet.lastExplore).getTime() : 0;
      if (last && Date.now() - last < 7200000) {
        const left = 7200000 - (Date.now() - last);
        await reply(
          `😴 ${pet.name} is still out there. It comes back in ${fmt.dur(Math.ceil(left / 1000))}.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        // The pet's own lastExplore is the real gate here — don't also start
        // a separate engine cooldown on a refusal.
        skipCooldown();
        return;
      }
      if (clamp(pet.hunger) < 10) {
        await reply(
          `🍖 ${pet.name} is too hungry to travel (${clamp(pet.hunger)}/100 hunger).\n`
          + `🛒 Feed it: \`!petshop feed\``,
          event.messageID,
        );
        skipCooldown();
        return;
      }
      if (clamp(pet.thirst) < 20) {
        await reply(
          `💧 ${pet.name} is too thirsty to travel (${clamp(pet.thirst)}/100 thirst).\n`
          + `🛒 Water it: \`!petshop water\``,
          event.messageID,
        );
        skipCooldown();
        return;
      }

      const zone = pick(ZONES);
      pet.lastExplore = new Date();
      pet.stats.explores = clamp(pet.stats.explores) + 1;
      pet.hunger = clamp(pet.hunger) - 20;

      // ── the run itself ──
      const coins = rand(3000, 12000);
      const xp = rand(200, 1500);

      // 10-ish% stone find, weighted by how deep the zone is.
      const foundStone = Math.random() < Math.max(0.10, zone.stones);
      const stoneId = foundStone ? rollStone() : null;

      // Injury chance scales with the zone's danger.
      const injured = Math.random() < zone.danger / 100;

      await earn(userDoc, coins, 'pet:explore', { zone: zone.name, xp, stone: stoneId });
      const levels = await petXp(pet, xp);
      if (stoneId) giveStone(pet, stoneId, 1);
      await save(pet);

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
    aliases: ['pbattle', 'parena', 'sparring'],
    category: 'pets',
    description: '⚔️ Challenge a hunter — turn-by-turn 5-turn fight, pet skills decide, winner takes 20% + 100 XP',
    usage: '!petbattle <user>',
    hint: '5-turn battle, each pet uses its element skills. Winner takes 20% of loser coins + 100 XP. Feed your pet first — it needs stamina. The target answers with `!petaccept` to take it, or `!petdeny` to refuse.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react, skipCooldown }) => guard(reply, event.messageID, 'petbattle', async () => {
      await react('⚔️');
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
        + `📖 ${story()}`,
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

      // ── Battle items: consume from inventory, apply temporary status ──
      async function applyBattleItem(ownerUid, petDoc) {
        let inv = await Inventory.findOne({ uid: String(ownerUid) });
        if (!inv) return '';
        for (const [id, item] of Object.entries(PET_BATTLE)) {
          const stack = inv.items.find((i) => i.itemId === id && i.kind === 'battle_item');
          if (!stack || stack.qty <= 0) continue;
          stack.qty -= 1;
          if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== id);
          if (!petDoc.statuses) petDoc.statuses = {};
          if (id === 'elixir') {
            petDoc.statuses.battleBonus = 0.10;
            await inv.save();
            return '⚡ ' + item.name + ' active (+10% win chance).';
          }
          if (id === 'armor') {
            petDoc.statuses.lossReduction = 0.10;
            await inv.save();
            return '🛡️ ' + item.name + ' active (-10% damage taken).';
          }
          if (id === 'tonic') {
            petDoc.statuses.powerBonus = 5;
            await inv.save();
            return '💪 ' + item.name + ' active (+5 power).';
          }
          if (id === 'charm') {
            petDoc.statuses.catchBonus = 0.15;
            await inv.save();
            return '🍀 ' + item.name + ' active (+15% catch chance on next hunt).';
          }
          if (id === 'ward') {
            petDoc.statuses.ward = 1;
            await inv.save();
            return '🔮 ' + item.name + ' active (no damage from one attack).';
          }
        }
        await inv.save();
        return '';
      }

      const challengerItemMsg = await applyBattleItem(challenger.uid, theirPet);
      const defenderItemMsg = await applyBattleItem(userDoc.uid, myPet);
      await save(theirPet);
      await save(myPet);

      const itemLine = [challengerItemMsg, defenderItemMsg].filter(Boolean).join(' · ');
      if (itemLine) await reply(itemLine + '\n📖 ' + story(), event.messageID);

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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 12
  // ─────────────────────────────────────────────────────────
  {
    name: 'petfight',
    aliases: ['pfight', 'attackpet', 'stealpet'],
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
      const repliedUid = cache.ownerOfMessage(event.messageID);
      let victimUid = repliedUid;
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
          + `📖 ${story()}`,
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
    description: '💀 Revive a dead pet — 20k + Revive Crystal, or 50k alone. Dead pets vanish after 3 days',
    usage: '!petrevive [name]',
    hint: '20,000 and a Revive Crystal, or 50,000 without one. A dead pet is gone for good after 3 days.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petrevive', async () => {
      await react('💀');
      if (!mongo.isReady()) {
        await reply('💾 The resurrection desk is closed — The city grid is down right now.', event.messageID);
        return;
      }

      // Anything past the 3-day (72h) window is gone for good.
      const reaped = await reapGraves(userDoc.uid);
      if (reaped.length) {
        await reply(`🪦 **${reaped.join(', ')}** crossed the 72-hour line and was deleted forever.`, event.messageID);
        return;
      }

      const filter = { ownerUid: String(userDoc.uid), isDead: true };
      if (args[0]) {
        const esc = String(args[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Accept the exact name, or with an optional trailing number
        // (necrotitan3 / necrotitan #3), so renamed-and-numbered dead pets resolve.
        // A pet's stored `name` is its display name (e.g. "iKON Titan Prime"),
        // while its `type` is the species id (e.g. "titanprime"). Match either
        // so `!petrevive titanprime` finds the pet instead of saying "no dead pet".
        const nameRx = new RegExp(`^(?:${esc})(?:\\s*#?\\d+)?$`, 'i');
        filter.$or = [{ name: nameRx }, { type: new RegExp(`^${esc}$`, 'i') }];
      }
      const pet = await Pet.findOne(filter).sort({ diedAt: -1 });
      if (!pet) {
        await reply('💀 You have no dead pet. Your pets are all still breathing.', event.messageID);
        return;
      }

      // Dead long enough that even we cannot bring it back.
      if (graveExpired(pet)) {
        await Pet.deleteOne({ _id: pet._id });
        await reply(`🪦 ${pet.name} was deleted. You were too late by hours.`, event.messageID);
        return;
      }

      const hasCrystal = clamp(pet.stones.revive) > 0;
      const hasPhoenix = clamp(pet.stones.phoenix) > 0;
      let cost = hasCrystal ? 20000 : 50000;
      let crystalUsed = false;
      let phoenixUsed = false;

      if (hasPhoenix) {
        // Phoenix Down: instant revive with full hunger/thirst, no coin cost.
        cost = 0;
        phoenixUsed = true;
      } else if ((userDoc.coins || 0) < cost) {
        await reply(
          `💸 Resurrection costs ${kc(cost)}${hasCrystal ? ' (Crystal discount applied)' : ' — buy a Revive Crystal to pay 20,000'}.\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🛒 Crystals: \`!petshop revive_crystal\` · Phoenix Down: \`!petshop phoenix\`\n`
          + `⏳ ${pet.name} has ${fmt.dur(Math.max(0, 72 * 3600 * 1000 - (Date.now() - new Date(pet.diedAt).getTime())) / 1000)} left before it is deleted forever.`,
          event.messageID,
        );
        return;
      }

      await spend(userDoc, cost, 'pet:revive', { pet: pet.name, crystal: crystalUsed, phoenix: phoenixUsed });
      if (crystalUsed) takeStone(pet, 'revive', 1);
      if (phoenixUsed) takeStone(pet, 'phoenix', 1);
      // Fully restore the pet so it is not instantly re-killed by the decay
      // pass (which treats hunger OR thirst at 0 as death). Without resetting
      // thirst/lastDrink a pet that died of thirst would be dead again on the
      // very next lookup.
      if (phoenixUsed) {
        pet.hunger = 100;
        pet.thirst = 100;
      } else {
        pet.hunger = 40;
        pet.thirst = 100;
      }
      pet.lastFeed = now;
      pet.lastDrink = now;
      await save(pet);

      await reply(
        `💀 **${pet.name} IS BACK.** · CHAPTER 6: DEATH & LEGENDS\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)}${phoenixUsed ? ' (1x 🐦 Phoenix Down used — free)' : hasCrystal ? ' (1x 💠 Revive Crystal used)' : ' — no crystal, full price'}\n`
        + `⚡ Power: ${num(powerOf(pet))}\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100 — feed it before someone finds it\n`
        + `🛡️ Safe mode: ${pet.isSafe ? 'ON' : 'OFF ⚠️ still exposed'}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 13b — petdelete (permanently remove a dead pet)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petdelete',
    aliases: ['petdel', 'deletepet', 'purgepet'],
    category: 'pets',
    description: '🪦 Permanently delete a dead pet — no refund, no revive window',
    usage: '!petdelete <name | all>',
    hint: 'Only dead pets can be deleted. Use `all` to purge every dead pet at once. Alive pets must be released with `!petrelease <name> free`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petdelete', async () => {
      await react('🪦');
      if (!mongo.isReady()) {
        await reply('💾 The registry is offline. Nothing was deleted.', event.messageID);
        return;
      }
      if (!args[0]) {
        await reply('❌ Usage: `!petdelete <name>` or `!petdelete all`.', event.messageID);
        return;
      }
      const all = String(args[0]).toLowerCase() === 'all';
      if (all) {
        const dead = await Pet.find({ ownerUid: String(userDoc.uid), isDead: true });
        if (!dead.length) {
          await reply('💀 You have no dead pets to purge.', event.messageID);
          return;
        }
        const names = dead.map((p) => p.name);
        await Pet.deleteMany({ ownerUid: String(userDoc.uid), isDead: true });
        await ledger(userDoc.uid, 'pet:delete_all', 0, userDoc.coins, { pets: names });
        await reply(
          `🪦 **Purged ${names.length} dead pet(s).**\n`
          + '· · · · · · ·\n'
          + `💀 ${names.join(', ')}\n`
          + `📖 Gone for good. No refund.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const petName = args.join(' ');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(`🐾 You have no pet named \`${petName}\`. Use \`!pet\` to see your pets.`, event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName));
        return;
      }
      if (!pet.isDead) {
        await reply(`🐾 ${pet.name} is alive. Use \`!petrelease ${pet.name} free\` to permanently delete a living pet.`, event.messageID);
        return;
      }
      await Pet.deleteOne({ _id: pet._id });
      await ledger(userDoc.uid, 'pet:delete_dead', 0, userDoc.coins, { pet: pet.name });
      await reply(
        `🪦 **${pet.name} permanently deleted.**\n`
        + '· · · · · · ·\n'
        + '💸 No refund — gone forever.\n'
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 14
  // ─────────────────────────────────────────────────────────


  {
    name: 'petfeed',
    aliases: [],
    category: 'pets',
    description: 'Feed your pet — food from !petshop refills hunger by type.',
    usage: '!petfeed [food] [name]',
    hint: 'Food types: raw_feed (+25), kibble (+50), premium (+75), stew (+100/full), feast (+100/full + stamina). Default: raw_feed. Buy with !petshop.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petfeed', async () => {
      await react('🍖');
      const { item, petName, id: rawFoodId } = resolveItemAndPet(args, PET_FOOD);
      const food = item || PET_FOOD.raw_feed;
      const foodId = item ? rawFoodId : 'raw_feed';

      const pet = await getPet(userDoc.uid, petName);
      if (!pet) {
        await reply('No pet to feed. Adopt one with !adopt.', event.messageID);
        skipCooldown();
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName), event.messageID);
        skipCooldown();
        return;
      }
      if (pet.isPokemon) {
        await reply('**' + pet.name + '** is a Pokemon — it does not need feeding! Pokemon are self-sufficient.', event.messageID);
        skipCooldown();
        return;
      }
      if (clamp(pet.hunger) >= 100) {
        await reply(pet.name + ' is stuffed. Full bar, no appetite.', event.messageID);
        skipCooldown();
        return;
      }

      // Consume from inventory; fall back to buying raw_feed for 100 coins.
      let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      if (!inv) await Inventory.create({ uid: String(userDoc.uid), items: [] });
      inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      const stack = inv.items.find((i) => i.itemId === foodId);

      let cost = 0;
      let usedInv = false;
      if (stack && stack.qty > 0) {
        usedInv = true;
        stack.qty -= 1;
        if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== foodId);
      } else if (foodId === 'raw_feed') {
        cost = 100;
        if ((userDoc.coins || 0) < cost) {
          await reply('Raw Feed costs ' + kc(cost) + '. You have ' + kc(userDoc.coins) + '. Buy more with !petshop raw_feed.', event.messageID);
          skipCooldown();
          return;
        }
        await spend(userDoc, cost, 'pet:feed', { pet: pet.name, food: 'raw_feed' });
      } else {
        await reply("You don't own any " + food.name + '. Buy it with !petshop ' + foodId + '.', event.messageID);
        skipCooldown();
        return;
      }

      const before = clamp(pet.hunger);
      pet.hunger = Math.min(100, clamp(pet.hunger) + food.restore);
      pet.lastFeed = new Date();

      let stamLine = '';
      if (food.stam) {
        const beforeStam = pb.staminaOf(pet);
        pb.restoreStamina(pet, food.stam);
        const afterStam = pb.staminaOf(pet);
        stamLine = afterStam > beforeStam
          ? '⚡ Stamina: ' + beforeStam + ' → ' + afterStam + '/' + pb.STAMINA_MAX + '\n'
          : '';
      }

      await inv.save();
      await save(pet);

      const line = usedInv
        ? pet.name + ' ate ' + food.emoji + ' ' + food.name + '.'
        : 'You bought a slab of raw feed for ' + kc(cost) + '. ' + pet.name + ' inhaled it.';

      await reply(
        line + ' · CHAPTER 2: GRIND\n'
        + '🍖 Hunger: ' + before + '/100 → **' + clamp(pet.hunger) + '/100**\n'
        + stamLine
        + '👛 Wallet: ' + kc(userDoc.coins) + '\n'
        + '📖 ' + story(),
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 14b — petwater (thirst from !petshop)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petwater',
    aliases: ['drink'],
    category: 'pets',
    description: 'Water your pet — water from !petshop refills thirst by type.',
    usage: '!petwater [water] [name]',
    hint: 'Water types: water (+50), electrolyte (+100/full), spring (+100/full + stamina). Default: water. Buy with !petshop.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petwater', async () => {
      await react('💧');
      const { item, petName, id: rawWaterId } = resolveItemAndPet(args, PET_WATER);
      const water = item || PET_WATER.water;
      const waterId = item ? rawWaterId : 'water';

      const pet = await getPet(userDoc.uid, petName);
      if (!pet) {
        await reply('No pet to water. Adopt one with !adopt.', event.messageID);
        skipCooldown();
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, petName), event.messageID);
        skipCooldown();
        return;
      }
      if (pet.isPokemon) {
        await reply('**' + pet.name + '** is a Pokemon — it does not need watering! Pokemon are self-sufficient.', event.messageID);
        skipCooldown();
        return;
      }
      if (pet.isDead) {
        await reply(pet.name + ' is dead. Revive it with !petrevive.', event.messageID);
        skipCooldown();
        return;
      }

      const before = clamp(pet.thirst);
      if (before >= 100) {
        await reply(pet.name + ' is already fully watered (' + before + '/100).', event.messageID);
        skipCooldown();
        return;
      }

      // Consume from inventory; fall back to free water.
      let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      if (!inv) await Inventory.create({ uid: String(userDoc.uid), items: [] });
      inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      const stack = inv.items.find((i) => i.itemId === waterId);

      if (stack && stack.qty > 0) {
        stack.qty -= 1;
        if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== waterId);
      } else if (waterId !== 'water') {
        await reply("You don't own any " + water.name + '. Buy it with !petshop ' + waterId + '.', event.messageID);
        skipCooldown();
        return;
      }

      pet.thirst = Math.min(100, clamp(pet.thirst) + water.restore);
      pet.lastDrink = new Date();

      let stamLine = '';
      if (water.stam) {
        const beforeStam = pb.staminaOf(pet);
        pb.restoreStamina(pet, water.stam);
        const afterStam = pb.staminaOf(pet);
        stamLine = afterStam > beforeStam
          ? '⚡ Stamina: ' + beforeStam + ' → ' + afterStam + '/' + pb.STAMINA_MAX + '\n'
          : '';
      }

      await inv.save();
      await save(pet);

      await reply(
        '**' + pet.name + '** drank ' + water.emoji + ' ' + water.name + '.** CHAPTER 2: GRIND\n'
        + '· · · · · · ·\n'
        + '💦 Thirst: ' + before + '/100 → **' + clamp(pet.thirst) + '/100**\n'
        + stamLine
        + '🍖 Hunger: ' + clamp(pet.hunger) + '/100\n'
        + '👛 Wallet: ' + kc(userDoc.coins) + '\n'
        + '📖 ' + story(),
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 14c — petcustom (equip cosmetic customs on pet)
  // ─────────────────────────────────────────────────────────
  {
    name: 'petcustom',
    aliases: ['pcustom'],
    category: 'pets',
    description: '🎩 Equip cosmetic customs on your pet.',
    usage: '!petcustom [list|equip <item>|unequip]',
    hint: 'Customs: hat, bowtie, crown. Buy with !petshop, then equip here.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petcustom', async () => {
      await react('🎩');
      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 No active pet. Adopt one with !adopt.', event.messageID);
        return;
      }
      const sub = String(args[0] || '').toLowerCase();

      if (sub === 'list') {
        let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
        if (!inv) inv = await Inventory.create({ uid: String(userDoc.uid), items: [] });
        const customs = (inv.items || []).filter((i) => i.kind === 'custom' && (i.qty || 0) > 0);
        const equipped = pet.equipment && pet.equipment.custom ? pet.equipment.custom : 'none';
        const lines = customs.length
          ? customs.map((i) => '  ' + (PET_CUSTOMS[i.itemId]?.emoji || '🎁') + ' ' + (PET_CUSTOMS[i.itemId]?.name || i.itemId) + ' x' + i.qty + (i.itemId === equipped ? ' (equipped)' : ''))
          : ['  (none owned — buy with !petshop)'];
        await reply(
          '🎩 **PET CUSTOMS**\n' + '· · · · · · ·\n' + lines.join('\n') + '\nEquipped: ' + equipped + '\n📖 ' + story(),
          event.messageID,
        );
        return;
      }

      if (sub === 'equip') {
        const itemId = String(args[1] || '').toLowerCase();
        const custom = PET_CUSTOMS[itemId];
        if (!custom) {
          await reply('❌ Unknown custom. Stock: ' + Object.keys(PET_CUSTOMS).join(', '), event.messageID);
          return;
        }
        let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
        if (!inv) inv = await Inventory.create({ uid: String(userDoc.uid), items: [] });
        inv = await Inventory.findOne({ uid: String(userDoc.uid) });
        const stack = inv.items.find((i) => i.itemId === itemId && i.kind === 'custom');
        if (!stack || stack.qty <= 0) {
          await reply("You don't own a " + custom.name + '. Buy it with !petshop ' + itemId + '.', event.messageID);
          return;
        }
        if (!pet.equipment) pet.equipment = {};
        pet.equipment.custom = itemId;
        stack.qty -= 1;
        if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
        await inv.save();
        await save(pet);
        await reply('🎩 Equipped ' + custom.emoji + ' ' + custom.name + ' on ' + pet.name + '.\n📖 ' + story(), event.messageID);
        return;
      }

      if (sub === 'unequip') {
        if (!pet.equipment || !pet.equipment.custom) {
          await reply('🎩 ' + pet.name + ' has no custom equipped.', event.messageID);
          return;
        }
        const oldId = pet.equipment.custom;
        const oldCustom = PET_CUSTOMS[oldId];
        let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
        if (!inv) inv = await Inventory.create({ uid: String(userDoc.uid), items: [] });
        inv = await Inventory.findOne({ uid: String(userDoc.uid) });
        const stack = inv.items.find((i) => i.itemId === oldId && i.kind === 'custom');
        if (stack) stack.qty = clamp(stack.qty) + 1;
        else inv.items.push({ itemId: oldId, qty: 1, durable: false, kind: 'custom' });
        pet.equipment.custom = null;
        await inv.save();
        await save(pet);
        await reply('🎩 Unequipped ' + (oldCustom?.emoji || '🎁') + ' ' + (oldCustom?.name || oldId) + ' from ' + pet.name + '.\n📖 ' + story(), event.messageID);
        return;
      }

      await reply('Usage: !petcustom [list|equip <item>|unequip]\nItems: ' + Object.keys(PET_CUSTOMS).join(', '), event.messageID);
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
    cooldown: 300,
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
      if (clamp(pet.hunger) < 20) {
        await reply(
          `🍖 ${pet.name} is too hungry to train (${clamp(pet.hunger)}/100).\n`
          + `🛒 \`!petshop feed\` first.`,
          event.messageID,
        );
        return;
      }
      if (clamp(pet.thirst) < 20) {
        await reply(
          `💧 ${pet.name} is too thirsty to train (${clamp(pet.thirst)}/100 thirst).\n`
          + `🛒 \`!petshop water\` first.`,
          event.messageID,
        );
        return;
      }

      const xp = rand(60, 220);
      pet.hunger = clamp(pet.hunger) - 15;
      const before = powerOf(pet);
      const levels = await petXp(pet, xp);
      await save(pet);
      await ledger(userDoc.uid, 'pet:train', 0, userDoc.coins, { pet: pet.name, xp, levels });

      await reply(
        `💪 **${pet.name} trained all morning.** CHAPTER 2: GRIND\n`
        + '· · · · · · ·\n'
        + `✨ +${num(xp)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`
        + `⚡ Power: ${num(before)} → **${num(powerOf(pet))}**\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `📖 ${story()}`,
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
            + (part.n > 1 ? `↩️ \`${config.PREFIX}petlist 1\` — back to the start\n` : '')
          : `✅ That is all ${DANGEROUS_PETS.length} of them.\n`;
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
    cooldown: 1800,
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

      const breedOwned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
      const breedFull = petSlotFull(userDoc, breedOwned);
      if (breedFull) {
        await reply(breedFull, event.messageID);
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

      // The hint promises "One of them does not survive it." The child inherits
      // the STRONGER bloodline, so the stronger parent survives and the weaker
      // parent is consumed. Removing the weaker one is what stops the obvious
      // exploit of breeding the same pair over and over for unlimited children.
      // Child is created first so a failed save cannot orphan a parent.
      const weaker = stronger === parentA ? parentB : parentA;
      await Pet.deleteOne({ _id: weaker._id });

      await reply(
        `🧬 **A NEW PET WAS BORN** · CHAPTER 5: LOVE & BABY TITANS\n`
        + '· · · · · · ·\n'
        + `🥚 ${child.name}\n`
        + `⚡ Base power: ${num(childPower)} (inherited from ${stronger.name})\n`
        + `💀 ${weaker.name} was consumed in the process.\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `🍖 Hunger: 80/100\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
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
    cooldown: 1800,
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
            + `📖 ${story()}`,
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
        await save(hatching);

        await reply(
          `🥚💥 **THE EGG HATCHED** · CHAPTER 1: BORN FROM EGG\n`
          + '· · · · · · ·\n'
          + `${spec.emoji} **${spec.name}** ⚡${num(powerOf(hatching))}\n`
          + `📖 "${spec.lore}"\n`
          + `🍖 Hunger: 100/100 · 🛡️ Safe mode ON\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const cost = 5000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`💸 A mystery egg costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const eggOwned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
      const eggFull = petSlotFull(userDoc, eggOwned);
      if (eggFull) {
        await reply(eggFull, event.messageID);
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20
  // ─────────────────────────────────────────────────────────
  {
    name: 'pethunt',
    aliases: ['petexpedition'],
    category: 'pets',
    description: '🗡️ Send your pet hunting — expedition types bring back loot, coins, rare catches and occasionally trouble',
    usage: '!pethunt [pet] [hunt|expedition|rare]',
    hint: 'Default hunt is safe coin/loot. Expedition raises risk and reward. Rare has a better catch chance and can produce a rare-tier pet. One stamina per hunt. 6-hour cooldown.',
    cooldown: 21600000,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'pethunt', async () => {
      await react('🗡️');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to send hunting. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
        skipCooldown();
        return;
      if (pet.isPokemon) {
        await reply(`🐾 **${pet.name}** is a Pokemon — it cannot breed! Pokemon do not breed in the pet system.`, event.messageID);
        skipCooldown();
        return;
      }
      }
      ensurePetState(pet);

      const type = String(args[1] || 'hunt').toLowerCase();
      const mode = ['hunt', 'expedition', 'rare'].includes(type) ? type : 'hunt';

      // Curse backlash: if the hunter was cursed recently, their hunt loot is
      // 10% lower (set by !petcurse). Without this the curse's "next hunt earns
      // 10% less" promise was false — the penalty never landed.
      const backlash = userDoc.curseBacklashUntil && Date.now() < new Date(userDoc.curseBacklashUntil).getTime()
        ? 0.9
        : 1;

      // Stamina gate — one charge per hunt.
      if (!pb.canBattle(pet)) {
        await reply(
          `⚡ ${pet.name} has no stamina — you must feed it first.\n`
          + `🍖 \`!petfeed\` refills stamina faster.`,
          event.messageID,
        );
        skipCooldown();
        return;
      }
      if (clamp(pet.thirst) < 20) {
        await reply(
          `💧 ${pet.name} is too thirsty to hunt (${clamp(pet.thirst)}/100 thirst).\n`
          + `🛒 \`!petshop water\` first.`,
          event.messageID,
        );
        skipCooldown();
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

      // Run the battle — wild pet may flee. Stamina is only spent when the
      // fight actually happens, not when the wild pet runs. The battle logs
      // round by round, which is the point of a hunt.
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

      // Brief cooldown so it's not spammable.
      pet.lastBattleAt = new Date();

      if (result.winner === 'a') {
        // Victory — try to catch the wild pet.
        const baseChance = pb.catchChance(pet, wild);
        const charmBonus = Number((pet.statuses && pet.statuses.catchBonus) || 0);
        if (charmBonus > 0) {
          pet.statuses.catchBonus = 0;
        }
        const chance = Math.min(0.95, baseChance + charmBonus + (mode === 'rare' ? 0.2 : mode === 'expedition' ? 0.05 : 0));
        const didCatch = Math.random() < chance;

        pet.stats = pet.stats || {};
        pet.stats.kills = clamp(pet.stats.kills) + 1;
        pet.stats.explores = clamp(pet.stats.explores) + 1;
        pet.mastery = Math.min(100, (Number(pet.mastery) || 0) + 1);
        const xpGained = 100;
        const levels = pb.grantXp(pet, xpGained);
        const evolved = pb.evolveIfReady(pet);
        grantMilestone(pet, 'explored', userDoc, 0);
        const gained = claimMilestone(pet, userDoc);

        let msg = `🗡️ **Hunt complete — ${mode.toUpperCase()}!** CHAPTER 2: GRIND ${didCatch ? 'CAUGHT ' + wild.emoji + ' ' + wild.name + '!' : wild.emoji + ' ' + wild.name + ' escaped.'}\n`;
        msg += '· · · · · · ·\n';
        msg += `✨ +${num(xpGained)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`;
        if (evolved) msg += `🔮 **${pet.name} evolved!**\n`;
        msg += `⚡ Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`;

        if (didCatch) {
          const huntOwned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
          const huntFull = petSlotFull(userDoc, huntOwned);
          if (huntFull) {
            await reply(huntFull, event.messageID);
            return;
          }
          const rareTier = mode === 'rare' && Math.random() < 0.4;
          const caught = await Pet.create({
            ownerUid: String(userDoc.uid),
            ownerName: ownerNameOf(userDoc),
            name: await uniquePetName(userDoc.uid, rareTier ? `Rare ${wild.name}` : wild.name),
            type: wild.type,
            element: wild.element,
            basePower: rareTier ? Math.floor(wild.basePower * 1.5) : wild.basePower,
            level: wild.level + (rareTier ? 1 : 0),
            hunger: 80,
            isSafe: true,
            isDead: false,
          });
          if (rareTier) grantMilestone(caught, 'rare_catch', userDoc, 0);
          msg += `🐾 **${caught.emoji || wild.emoji} ${caught.name}** joined your menagerie!${rareTier ? ' ✨ Rare-tier catch!' : ''}\n`;
          await earn(userDoc, 2000 + (rareTier ? 8000 : 0), 'pet:hunt', { pet: wild.name, caught: true, rare: rareTier });
        } else {
          const loot = Math.floor((rand(1000, 4000) + Math.floor(powerOf(pet) * 0.6)) * (mode === 'rare' ? 1.4 : mode === 'expedition' ? 1.15 : 1) * backlash);
          await earn(userDoc, loot, 'pet:hunt', { pet: pet.name, wild: wild.name, mode });
          msg += `💰 Loot: ${kc(loot)}\n`;
        }
        if (gained.length) msg += `🏆 Milestone rewards: ${gained.join(' · ')}\n`;
        msg += `🧠 Mastery: ${pet.mastery}/100 · 🧬 Explorations: ${pet.stats.explores}\n`;
        msg += `👛 Wallet: ${kc(userDoc.coins)}\n`;
        msg += `📖 ${story()}`;

        await save(pet);
        await reply(msg, event.messageID);
      } else {
        // Lost the hunt.
        const catchChance = pb.catchChance(pet, wild);
        const loot = Math.floor(rand(50, 200) * backlash);
        await earn(userDoc, loot, 'pet:hunt_fail', { pet: pet.name, wild: wild.name });
        pet.hunger = Math.max(0, clamp(pet.hunger) - 30);
        await save(pet);
        await reply(
          `💀 ${pet.emoji || '🐉'} ${pet.name} was bested by ${wild.emoji} ${wild.name}!\n`
          + '· · · · · · ·\n'
          + `💰 Scrounged ${kc(loot)} from the fight.\n`
          + `🍖 Hunger: ${clamp(pet.hunger)}/100\n${progressBar(clamp(pet.hunger))}\n`
          + `📖 ${story()}`,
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
    hint: 'A three-hunter job: tag two allies and the vault splits 50/25/25. It only works if all three turn up. 6-hour cooldown.',
    cooldown: 21600000,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react, skipCooldown }) => guard(reply, event.messageID, 'petheist', async () => {
      await react('🕵️');
      const [refA, refB] = args;
      if (!refA || !refB) {
        await reply('❌ Usage: `!petheist <user1> <user2>` — a heist needs a crew of three.', event.messageID);
        skipCooldown();
        return;
      }

      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 You need a pet for a crew job. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
        return;
      }

      const a = await resolveTarget(refA, event, api);
      const b = await resolveTarget(refB, event, api);
      if (!a || !b) {
        await reply('❌ Both crew members must be taggable hunters. Try again.', event.messageID);
        skipCooldown();
        return;
      }
      if ([String(a.uid), String(b.uid)].includes(String(event.senderID))
        || String(a.uid) === String(b.uid)) {
        await reply('❌ The crew must be three different hunters.', event.messageID);
        skipCooldown();
        return;
      }

      // Every pet must be alive; safe mode is fine, this is a crew job.
      const crewPets = await Promise.all([mainPet(a.uid), mainPet(b.uid)]);
      if (!crewPets[0] || !crewPets[1]) {
        await reply('❌ Both crew members need a living pet. Recruiting failed.', event.messageID);
        skipCooldown();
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
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const haul = rand(60000, 240000) + Math.floor(crewPower * 5);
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22
  // ─────────────────────────────────────────────────────────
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
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react, skipCooldown }) => guard(reply, event.messageID, 'petgive', async () => {
      await react('🎁');
      if (!args[0] || !args[1]) {
        await reply(
          '❌ Usage: `!petgive <pet name> <user>`\n'
          + `💡 Example: \`!petgive "Tiny Dragon" @Alice\`\n`
          + `📜 Use \`!inventory pets\` to see your pets.\n`,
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
        await reply(`🐾 You have no pet named \`${petName}\`. Use \`!inventory pets\` to see your pets.`, event.messageID);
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
      if (pet.forSale) {
        await reply(`🏷️ ${pet.name} is listed on the pet market. Unlist it first with \`!petsell <name>\` / the list command, then gift it.`, event.messageID);
        return;
      }

      // Receiver cannot have more living pets than their pet slot limit.
      const owned = await Pet.countDocuments({ ownerUid: String(target.uid), isDead: false });
      const targetLimit = Number(target.petSlots || 3);
      if (owned >= targetLimit) {
        await reply(
          `🚫 ${target.name} already houses ${owned} pets — pet slot limit is ${targetLimit}.\n`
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
        + `📖 ${story()}`,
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
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petrename', async () => {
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
        skipCooldown();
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
        + `📖 ${story()}`,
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
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react, skipCooldown }) => guard(reply, event.messageID, 'pettrade', async () => {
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
        skipCooldown();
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

      // Re-validate ownership and state right before the write. This closes the
      // TOCTOU window where the pet could be sold, gifted or listed between the
      // initial lookup and the transfer.
      const fresh = await Pet.findOne({ _id: pet._id });
      if (!fresh || String(fresh.ownerUid) !== String(userDoc.uid)) {
        await reply('❌ That pet changed hands while you were trading. Nothing happened.', event.messageID);
        skipCooldown();
        return;
      }
      if (fresh.isDead || fresh.forSale || fresh.isSafe || fresh.equipped) {
        await reply('❌ That pet is no longer tradeable (dead, listed, safe, or equipped). Nothing happened.', event.messageID);
        skipCooldown();
        return;
      }

      // Receiver cannot have more living pets than their pet slot limit.
      const owned = await Pet.countDocuments({ ownerUid: String(target.uid), isDead: false });
      const targetLimit = Number(target.petSlots || 3);
      if (owned >= targetLimit) {
        await reply(`🚫 ${target.name} already has ${targetLimit} pets — pet slot limit reached.`, event.messageID);
        return;
      }

      // Validate coin payment
      if (coinAmount > 0 && clamp(userDoc.coins || 0) < coinAmount) {
        await reply(`💸 You only have ${kc(clamp(userDoc.coins || 0))} — cannot pay ${kc(coinAmount)}.`, event.messageID);
        return;
      }

      // Execute the trade. The pet transfer is the irreversible core; coin
      // movement is compensation-wrapped so a failure cannot leave the buyer
      // holding a free pet or the seller paying for nothing.
      pet.ownerUid = String(target.uid);
      pet.ownerName = ownerNameOf(target);
      pet.isSafe = true;
      pet.equipped = false;
      await save(pet);

      if (coinAmount > 0) {
        try {
          await spend(userDoc, coinAmount, 'pet:trade', { to: target.uid, pet: pet.name });
          await earn(target, coinAmount, 'pet:trade', { from: String(userDoc.uid), pet: pet.name });
          await save(target);
        } catch (err) {
          // Compensation: undo the transfer so the seller keeps the pet and
          // the buyer does not receive coins without the pet.
          try {
            pet.ownerUid = String(userDoc.uid);
            pet.ownerName = ownerNameOf(userDoc);
            pet.isSafe = false;
            pet.equipped = false;
            await save(pet);
          } catch { /* best effort */ }
          await earn(userDoc, coinAmount, 'pet:trade_refund', { to: String(userDoc.uid), pet: pet.name });
          await reply(`⚠️ Trade failed and was rolled back: ${err.message}`, event.messageID);
          return;
        }
      }

      await reply(
        `🤝 **Pet Trade Complete!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🐾 ${pet.emoji || '🐉'} ${pet.name} → ${target.name}\n`
        + `⚡ Power: ${num(powerOf(pet))} · Lv ${pet.level}\n`
        + (coinAmount > 0 ? `💸 ${kc(coinAmount)} → ${target.name}\n` : '')
        + `🛡️ Safe mode ON for the new owner.\n`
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
    cooldown: 180,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petboost', async () => {
      await react('⚡');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to boost. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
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
      if (pet.boostUntil && now < new Date(pet.boostUntil).getTime()) {
        await reply(`⚡ ${pet.name} is already boosted. The boost cannot stack — wait for it to wear off.`, event.messageID);
        return;
      }

      const cost = 5000;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Boost costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await spend(userDoc, cost, 'pet:boost', { pet: pet.name });
      pet.boostUntil = new Date(now + 60 * 60 * 1000); // 1 hour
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 23
  // ─────────────────────────────────────────────────────────
  {
    name: 'petplay',
    aliases: ['playpet'],
    category: 'pets',
    description: '🎾 Play with your pet — free XP, small hunger cost, bonding, cleanliness and mastery progress',
    usage: '!petplay [name]',
    hint: 'Free XP for a little hunger, plus cleanliness, stress relief, occasional bonding and small mastery gains. A bonding miracle can also add a bond point.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petplay', async () => {
      await react('🎾');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to play with. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')));
        return;
      }
      if (pet.isPokemon) {
        await reply(`🐾 **${pet.name}** is a Pokemon — it does not need playing! Pokemon train through battle.`, event.messageID);
        skipCooldown();
        return;
      }
      ensurePetState(pet);
      if (clamp(pet.hunger) < 15) {
        await reply(`🍖 ${pet.name} is too hungry to play. Feed it: \`!petshop feed\``, event.messageID);
        return;
      }

      const miracle = Math.random() < 0.1;
      const bondMiracle = Math.random() < 0.15;
      const xp = miracle ? rand(200, 400) : rand(20, 90);
      pet.hunger = clamp(pet.hunger) - 10;
      pet.cleanliness = Math.min(100, clamp(pet.cleanliness) + 10);
      pet.stress = Math.max(0, clamp(pet.stress) - 10);
      const bondBefore = clamp(pet.bond);
      if (bondMiracle) pet.bond = Math.min(10, bondBefore + 1);
      const masteryBefore = clamp(pet.mastery);
      const masteryGain = Math.random() < 0.3 ? 1 : 0;
      if (masteryGain) pet.mastery = Math.min(100, masteryBefore + masteryGain);
      const before = effectivePower(pet);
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
        + `⚡ Power: ${num(before)} → ${num(effectivePower(pet))}\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100 · 🧼 Cleanliness: ${clamp(pet.cleanliness)}/100 · 😣 Stress: ${clamp(pet.stress)}/100\n`
        + (bondMiracle ? `💘 Bond: ${bondBefore} → **${clamp(pet.bond)}** (play bonded)\n` : '')
        + (masteryGain ? `🧠 Mastery: ${masteryBefore} → **${pet.mastery}/100**\n` : '')
        + `📖 ${story()}`,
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
    cooldown: 900,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petsleep', async () => {
      await react('😴');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to sleep. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 25
  // ─────────────────────────────────────────────────────────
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
    cooldown: 43200,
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
        + `📖 ${story()}`,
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
    cooldown: 900,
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

      // Existing curse stacks are refreshed, not compounded. The curse lands on
      // the PET (powerOf reads pet.cursedUntil), not on the owner — cursing the
      // user had no effect on battle power.
      theirPet.cursedUntil = new Date(Date.now() + 2 * 3600 * 1000);
      await spend(userDoc, cost, 'pet:curse', { to: target.uid });
      await save(theirPet);

      // The backlash is real: the curser's next hunt earns 10% less for 2 hours.
      userDoc.curseBacklashUntil = new Date(Date.now() + 2 * 3600 * 1000);
      await save(userDoc);

      await reply(
        `🧿 **CURSE LANDED** · CHAPTER 4: SAVAGE WAR\n`
        + '· · · · · · ·\n'
        + `🎯 ${target.name}'s ${theirPet.name} is cursed for 2 hours.\n`
        + `📉 -10% power while it lasts.\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `⚠️ Backlash: your next hunt earns 10% less.\n`
        + `📖 ${story()}`,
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
    cooldown: 900,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petbless', async () => {
      await react('🙏');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to bless. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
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
        + `📖 ${story()}`,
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
    cooldown: 1800,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'petlove', async () => {
      await react('💘');
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet to bond with. Adopt one with `!adopt`.', event.messageID);
        skipCooldown();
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
        + `📖 ${story()}`,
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
    cooldown: 43200,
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 31
  // ─────────────────────────────────────────────────────────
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
    cooldown: 180,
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
        // Dead pets can be purged immediately with `free` instead of waiting
        // out the 3-day grave window; otherwise revive via !petrevive.
        if (forceFree) {
          await Pet.deleteOne({ _id: pet._id });
          await ledger(userDoc.uid, 'pet:free_delete_dead', 0, userDoc.coins, { pet: pet.name, dead: true });
          await reply(
            `💀 **${pet.name} permanently deleted** (it was dead, purged immediately). · CHAPTER 3: TITAN AWAKENS\n`
            + '· · · · · · ·\n'
            + '💸 No refund — gone forever.\n'
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        await reply(`💀 ${pet.name} is already dead. Revive it with \`!petrevive ${pet.name}\`, or purge it now with \`!petrelease ${pet.name} free\`. It would also be removed automatically after 3 days.`, event.messageID);
        return;
      }
      if (pet.equipped) {
        await reply(`⚔️ ${pet.name} is equipped as your battle pet. Unequip it first with \`!petequip\`.`, event.messageID);
        return;
      }
      if (pet.forSale) {
        await reply(`🏷️ ${pet.name} is listed on the pet market. Unlist it first with \`!petlist\`.`, event.messageID);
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 34
  // ─────────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────
  // 35
  // ─────────────────────────────────────────────────────────
  // NOTE: `!inventory pets` (and its `!pinv` alias) was removed — pets are
  // listed by `!inventory pets`, which shows each pet's name, level,
  // hunger/thirst, stones and short id. The Pet model and every `!pet*`
  // command are untouched; this only removed the duplicate listing command.
  //
  // ─────────────────────────────────────────────────────────
  // 36
  // ─────────────────────────────────────────────────────────
  {
    name: 'petequip',
    aliases: ['petactive'],
    category: 'pets',
    hiddenFromMenu: true,
    description: '🎯 Equip one of your living pets as your active battle pet',
    usage: '!petequip <name>',
    hint: 'Chooses which pet fights for you. One active pet at a time, and it is the one `!petfight` uses.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petequip', async () => {
      await react('🎯');
      const name = args[0];
      if (!name) {
        await reply('❌ Usage: `!petequip <name>` — pick a living pet from `!inventory pets`.', event.messageID);
        return;
      }
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply(`🐾 No living pet called \`${name}\`. Check \`!inventory pets\`.`, event.messageID);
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
        + `⚔️ Active in \`!petbattle\`, \`!parena\`, \`!pethunt\` and \`!petgym\`.\n`
        + `⚡ Power: ${num(powerOf(pet))}  ${pb.elementLabel(elem)}\n`
        + `⚡ Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 36b — COSTUME / OUTFIT
  // ─────────────────────────────────────────────────────────
  {
    name: 'petoutfit',
    aliases: ['petcostume', 'petwardrobe'],
    category: 'pets',
    description: '👗 List or equip costumes and General Inventory equipment (weapon/armor/shield/accessory/skill book) on one of your pets',
    usage: '!petoutfit [list|equip <item|costume> <pet>|equip <slot> <item> <pet>|off <pet> [slot|costume]]',
    hint: 'Costumes are cosmetic. Weapons, armor, shields, accessories and skill books stay in General Inventory and are referenced here, so unequipping returns them without duplicating ownership. Buy with `!petbuy`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petoutfit', async () => {
      await react('👗');
      const sub = String(args[0] || 'list').toLowerCase();
      const COSTUMES = ['hat', 'bowtie', 'hoodie', 'crown'];
      const COSTUME_LABEL = { hat: 'Tiny Hat', bowtie: 'Bowtie', hoodie: 'Hoodie', crown: 'Royal Crown' };
      const SLOTS = {
        weapon: { label: 'Weapon', emoji: '⚔️' },
        armor: { label: 'Armor', emoji: '🛡️' },
        shield: { label: 'Shield', emoji: '🪖' },
        accessory: { label: 'Accessory', emoji: '📿' },
        skillbook: { label: 'Skill Book', emoji: '📘' },
      };

      const inv = await getInv(userDoc.uid);
      const items = inv.items || [];
      const owned = (id) => Boolean(items.find((i) => i.itemId === id && (i.qty || 0) > 0));
      const petEquipment = async (petName) => {
        const pet = await getPet(userDoc.uid, petName);
        if (!pet) return null;
        if (Array.isArray(pet)) {
          await reply(ambiguousPetList(pet, petName), event.messageID);
          return undefined;
        }
        if (pet.isDead) {
          await reply(`💀 ${pet.name} is dead.`, event.messageID);
          return undefined;
        }
        return pet;
      };

      if (sub === 'list') {
        const costumeLines = COSTUMES.map((c) => `  👗 ${COSTUME_LABEL[c]} — \`${c}\`${owned(c) ? ' ✅' : ''}`).join('\n');
        const slotLines = Object.entries(SLOTS).map(([slot, s]) => `  ${s.emoji} ${s.label} — \`${slot}\``).join('\n');
        await reply(
          `👗 **PET OUTFIT / EQUIPMENT**\n`
          + '· · · · · · ·\n'
          + `COSTUMES\n${costumeLines}\n\n`
          + `EQUIPMENT SLOTS (items stay in General Inventory)\n${slotLines}\n\n`
          + `💡 Costume: \`!petoutfit equip hat <pet>\`\n`
          + `💡 Equipment: \`!petoutfit equip weapon <item> <pet>\`\n`
          + `💡 Unequip: \`!petoutfit off <pet> <slot>\` (or \`off <pet> costume\`)\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'off') {
        const petName = args.slice(1, -1).join(' ');
        const target = String(args[args.length - 1] || '').toLowerCase();
        const pet = await petEquipment(petName);
        if (pet === undefined) return;
        if (!pet) {
          await reply(`🐾 No pet named \`${petName}\`.`, event.messageID);
          return;
        }
        pet.equipment = pet.equipment && typeof pet.equipment === 'object' ? pet.equipment : {};
        if (SLOTS[target]) {
          delete pet.equipment[target];
          await save(pet);
          await reply(`🔓 ${pet.name} unequipped the ${SLOTS[target].label.toLowerCase()}. The item remains in General Inventory.`, event.messageID);
        } else {
          pet.costume = null;
          await save(pet);
          await reply(`👗 ${pet.name} is out of its costume. The item remains in General Inventory.`, event.messageID);
        }
        return;
      }

      if (sub === 'equip') {
        // Old costume syntax: `equip <costume> <pet>`.
        if (COSTUMES.includes(String(args[1] || '').toLowerCase())) {
          const item = String(args[1]).toLowerCase();
          const petName = args.slice(2).join(' ');
          if (!petName) {
            await reply('❌ Usage: `!petoutfit equip <costume> <pet>`', event.messageID);
            return;
          }
          if (!owned(item)) {
            await reply(`🎒 You don't own \`${item}\`. Buy one with \`!petbuy ${item}\`.`, event.messageID);
            return;
          }
          const pet = await petEquipment(petName);
          if (pet === undefined) return;
          if (!pet) {
            await reply(`🐾 No pet named \`${petName}\`.`, event.messageID);
            return;
          }
          pet.costume = item;
          await save(pet);
          await reply(
            `👗 **${pet.emoji || '🐉'} ${pet.name} wears the ${COSTUME_LABEL[item]}!**\n`
            + '· · · · · · ·\n'
            + `💨 Costume equipped (cosmetic, item still in Inventory). Off with \`!petoutfit off ${pet.name} costume\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }

        const slot = String(args[1] || '').toLowerCase();
        const item = String(args[2] || '').toLowerCase();
        const petName = args.slice(3).join(' ');
        if (!SLOTS[slot] || !item || !petName) {
          await reply(
            '❌ Usage: `!petoutfit equip <slot> <item> <pet>`\n'
            + `Slots: ${Object.keys(SLOTS).join(', ')}\n`
            + 'Costumes use: `!petoutfit equip <costume> <pet>`',
            event.messageID,
          );
          return;
        }
        if (!owned(item)) {
          await reply(`🎒 You don't own \`${item}\`. Buy it with \`!petbuy ${item}\` or the Market.`, event.messageID);
          return;
        }
        const pet = await petEquipment(petName);
        if (pet === undefined) return;
        if (!pet) {
          await reply(`🐾 No pet named \`${petName}\`.`, event.messageID);
          return;
        }
        pet.equipment = pet.equipment && typeof pet.equipment === 'object' ? pet.equipment : {};
        pet.equipment[slot] = item;
        await save(pet);
        await reply(
          `🎒 **${pet.emoji || '🐉'} ${pet.name} equipped ${SLOTS[slot].label}: ${item}**\n`
          + '· · · · · · ·\n'
          + `📦 The item stays in General Inventory — equipping does not duplicate or consume it.\n`
          + `🔓 Unequip with \`!petoutfit off ${pet.name} ${slot}\`.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await reply('❌ Usage: `!petoutfit [list|equip <item|costume> <pet>|equip <slot> <item> <pet>|off <pet> [slot|costume]]`', event.messageID);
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
        await reply('🐾 No living pet found. Check `!inventory pets`.', event.messageID);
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
        + `📖 ${story()}`,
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
      const pet = await getPet(userDoc.uid, args);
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
        + `📖 ${story()}`,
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
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No living pet to teach. Adopt one with `!adopt`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
        return;
      }

      // Learning is work for the pet: it must be healthy (fed AND watered)
      // before it can focus on a new skill. Ties the coin cost to real care.
      if (clamp(pet.hunger) < 30 || clamp(pet.thirst) < 30) {
        await reply(
          `🩹 ${pet.name} is too worn out to learn right now `
          + `(hunger ${clamp(pet.hunger)}/100, thirst ${clamp(pet.thirst)}/100).\n`
          + `🍖 Feed it: \`!petfeed\`  ·  💧 Water it: \`!petwater\`\n`
          + `📖 Then come back and teach it the skill.`,
          event.messageID,
        );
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
        + `📖 ${story()}`,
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
      const pet = await getPet(userDoc.uid, args);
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
          + `📖 ${story()}`,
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
        + `📖 ${story()}`,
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
        owner.coins = clamp((owner.coins || 0) + 500000);
        try { await owner.save(); } catch {}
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
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },


// ─────────────────────────────────────────────────────────
// PET SHOP — feed, water, customs, battle items, stones
// ─────────────────────────────────────────────────────────
{
  name: 'petshop',
  aliases: [],
  category: 'pets',
  description: '🛒 Pet supply: food, water, customs, battle items and evolution stones',
  usage: '!petshop [item] [qty]',
  hint: 'Food refills hunger, water refills thirst, customs dress up your pet, battle items boost fights, stones unlock evolution.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petshop', async () => {
    await react('🛒');
    const wantId = String(args[0] || '').toLowerCase();

    if (!wantId) {
      const lines = [
        '── 🍖 FOOD ──',
        ...Object.entries(PET_FOOD).map(([id, i]) => `${i.emoji} **${i.name}** — ${kc(i.price)} (+${i.restore} hunger)\n   \`!petshop ${id} [qty]\``),
        '',
        '── 💧 WATER ──',
        ...Object.entries(PET_WATER).map(([id, i]) => `${i.emoji} **${i.name}** — ${kc(i.price)} (+${i.restore} thirst${i.stam ? ` + stam` : ''})\n   \`!petshop ${id} [qty]\``),
        '',
        '── 🎩 CUSTOMS ──',
        ...Object.entries(PET_CUSTOMS).map(([id, i]) => `${i.emoji} **${i.name}** — ${kc(i.price)}\n   \`!petshop ${id} [qty]\``),
        '',
        '── ⚔️ BATTLE ──',
        ...Object.entries(PET_BATTLE).map(([id, i]) => `${i.emoji} **${i.name}** — ${kc(i.price)}\n   \`!petshop ${id} [qty]\``),
        '',
        '── 💎 STONES ──',
        ...Object.entries(STONES).map(([id, i]) => `${i.emoji || '💎'} **${i.name}** — ${kc(i.price)}\n   \`!petshop ${id} [qty]\``),
      ];
      await reply(
        `🛒 **iKON PET SUPPLY**\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `🍖 Food: \`!petfeed <food> [name]\` · 💧 Water: \`!petwater <water> [name]\`\n`
        + `🎩 Customs: \`!petcustom equip <item>\` · ⚔️ Battle: consumed in \`!petbattle\`\n`
        + `💎 Stones: attach to active pet for evolution.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    // ── FOOD / WATER → General Inventory ──
    const food = PET_FOOD[wantId];
    const water = PET_WATER[wantId];
    if (food || water) {
      const item = food || water;
      const kind = food ? 'food' : 'water';
      const qty = Math.max(1, Number.parseInt(args[1], 10) || 1);
      const cost = item.price * qty;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 ${item.name} x${qty} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      await spend(userDoc, cost, `pet:shop_${kind}`, { item: wantId, qty });
      let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      if (!inv) await Inventory.create({ uid: String(userDoc.uid), items: [] });
      inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      const stack = inv.items.find((i) => i.itemId === wantId);
      if (stack) stack.qty = clamp(stack.qty) + qty;
      else inv.items.push({ itemId: wantId, qty, durable: false, kind: 'consumable' });
      await inv.save();
      await reply(
        `🛒 Bought **${num(qty)}x ${item.emoji} ${item.name}** for ${kc(cost)}.\n`
        + `🥫 In your inventory: ${num(stack ? stack.qty : qty)}x.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    // ── CUSTOMS / BATTLE → General Inventory ──
    const custom = PET_CUSTOMS[wantId];
    const battle = PET_BATTLE[wantId];
    if (custom || battle) {
      const item = custom || battle;
      const qty = Math.max(1, Number.parseInt(args[1], 10) || 1);
      const cost = item.price * qty;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 ${item.name} x${qty} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      await spend(userDoc, cost, `pet:shop_${custom ? 'custom' : 'battle'}`, { item: wantId, qty });
      let inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      if (!inv) await Inventory.create({ uid: String(userDoc.uid), items: [] });
      inv = await Inventory.findOne({ uid: String(userDoc.uid) });
      const stack = inv.items.find((i) => i.itemId === wantId);
      if (stack) stack.qty = clamp(stack.qty) + qty;
      else inv.items.push({ itemId: wantId, qty, durable: false, kind: custom ? 'custom' : 'battle_item' });
      await inv.save();
      await reply(
        `🛒 Bought **${num(qty)}x ${item.emoji} ${item.name}** for ${kc(cost)}.\n`
        + `🥫 In your inventory: ${num(stack ? stack.qty : qty)}x.\n`
        + `${custom ? 'Equip with `!petcustom equip ' + wantId + '`' : 'Consumed in `!petbattle`.'}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    // ── STONES → active pet's stone bag ──
    const stone = STONES[wantId];
    if (stone) {
      const qty = Math.max(1, Number.parseInt(args[1], 10) || 1);
      const cost = stone.price * qty;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 ${stone.name} x${qty} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const pet = await mainPet(userDoc.uid);
      if (!pet) {
        await reply('🐾 You have no active pet. Adopt one first with `!adopt`.', event.messageID);
        return;
      }
      await spend(userDoc, cost, 'pet:shop_item', { item: wantId, qty });
      giveStone(pet, wantId, qty);
      await save(pet);
      await reply(
        `🛒 Bought **${num(qty)}x ${stone.emoji || '💎'} ${stone.name}** for ${kc(cost)}.\n`
        + `🐾 ${pet.name} now holds ${num(clamp(pet.stones[wantId] || 0))}x ${wantId}.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await reply(
      `❌ Unknown item \`${wantId}\`.\n`
      + `🛒 \`!petshop\` lists everything: food, water, customs, battle items, stones.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ─────────────────────────────────────────────────────────
// PET STONES — view all evolution stones and crystals across pets
// ─────────────────────────────────────────────────────────
{
  name: 'petstones',
  aliases: ['stones', 'petgems'],
  category: 'pets',
  description: 'View all evolution stones and crystals across your pets.',
  usage: '!petstones',
  hint: 'Shows every stone and crystal held by each of your pets, plus the revive crystal and phoenix down counts.',
  cooldown: 3,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petstones', async () => {
    await react('💎');
    const pets = await Pet.find({ ownerUid: String(userDoc.uid), isDead: false }).sort({ level: -1, basePower: -1 });
    if (!pets || pets.length === 0) {
      await reply('🐾 You have no pets. Adopt one with `!adopt`.', event.messageID);
      return;
    }

    const lines = [];
    let totalStones = 0;
    let totalCrystals = 0;
    let totalPhoenix = 0;

    for (const pet of pets) {
      const petStones = Object.entries(STONES)
        .filter(([id]) => id !== 'revive' && id !== 'phoenix')
        .filter(([id]) => clamp(pet.stones[id]) > 0)
        .map(([id]) => `${STONES[id].emoji} ${STONES[id].name}: ${clamp(pet.stones[id])}`)
        .join(', ') || 'none';

      const crystals = clamp(pet.stones.revive);
      const phoenix = clamp(pet.stones.phoenix);
      totalStones += Object.values(pet.stones || {}).reduce((a, b) => a + b, 0);
      totalCrystals += crystals;
      totalPhoenix += phoenix;

      lines.push(
        `🐾 ${pet.emoji || '🐉'} **${pet.name}** (Lv ${pet.level})\n`
        + `   Stones: ${petStones}\n`
        + `   💠 Revive: ${crystals} · 🐦 Phoenix: ${phoenix}`
      );
    }

    await reply(
      `💎 **EVOLUTION STONES & CRYSTALS**\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n`
      + '· · · · · · ·\n'
      + `📊 Totals: ${totalStones} stones · ${totalCrystals} 💠 Revive Crystals · ${totalPhoenix} 🐦 Phoenix Downs\n`
      + `🛒 Buy more: \`!petshop\`\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ─────────────────────────────────────────────────────────
// PET MARKET — list a pet, or buy one another hunter listed
// ─────────────────────────────────────────────────────────
{
  name: 'petsell',
  aliases: ['listpet'],
  category: 'pets',
  description: '🏷️ List your pet on the pet market for sale',
  usage: '!petsell <name> <price>',
  hint: 'Sets a price in K-Cash. Other hunters can buy it with !petbuy. 5% listing fee.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petsell', async () => {
    await react('🏷️');
    if (!args[0] || !args[1]) {
      await reply('❌ Usage: `!petsell <name> <price>`', event.messageID);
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
    if (pet.isDead) {
      await reply('💀 Cannot list a dead pet.', event.messageID);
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

    const price = Number(args[args.length - 1]);
    if (!price || price < 1000) {
      await reply('❌ Minimum listing price is 1,000 K-Cash.', event.messageID);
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
      `🏷️ **${pet.name} listed on the Pet Market!**\n`
      + '· · · · · · ·\n'
      + `💰 Price: ${kc(price)}\n`
      + `💸 Listing fee (5%): ${kc(fee)}\n`
      + `👛 Wallet: ${kc(userDoc.coins)}\n`
      + `💡 Others can buy it with \`!petbuy ${pet.name}\`\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petbuy',
  aliases: ['buypet'],
  category: 'pets',
  description: '🛒 Buy a pet listed on the pet market',
  usage: '!petbuy <name>',
  hint: 'Buys a pet another hunter has listed with !petsell. Pays the seller directly.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbuy', async () => {
    await react('🛒');
    if (!args[0]) {
      await reply('❌ Usage: `!petbuy <name>`', event.messageID);
      return;
    }
    const petName = args.join(' ');

    const listed = await Pet.findOne({
      forSale: true,
      name: new RegExp(`^${petName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}$`, 'i'),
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

    const owned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
    const limit = Number(userDoc.petSlots || 3);
    if (owned >= limit) {
      await reply(`🚫 You already have ${limit} pets — pet slot limit reached.\n💡 Buy more slots with \`!petslot buy\`.`, event.messageID);
      return;
    }

    const fee = Math.floor(price * 0.05);
    const sellerPayout = price - fee;

    await spend(userDoc, price, 'pet:market_buy', { pet: listed.name, from: String(listed.saleListedBy) });
    const seller = await User.findOne({ uid: String(listed.saleListedBy) });
    if (seller) {
      seller.coins = clamp((seller.coins || 0) + sellerPayout);
      await save(seller);
      await ledger(String(listed.saleListedBy), 'pet:market_sold', sellerPayout, seller.coins, { pet: listed.name, to: String(userDoc.uid) });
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
      `🛒 **Bought ${listed.emoji || '🐉'} ${listed.name} from the Pet Market!**\n`
      + '· · · · · · ·\n'
      + `💰 Price: ${kc(price)}\n`
      + `🏛️ Market fee (5%): ${kc(fee)}\n`
      + `💸 Seller received: ${kc(sellerPayout)}\n`
      + `⚡ Power: ${num(powerOf(listed))} · Lv ${listed.level}\n`
      + `🛡️ Safe mode ON — run \`!petsafe off\` to expose it.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ───────────────────────────────────────────────────────────
// Group 1 — development, evolution and identity
// ───────────────────────────────────────────────────────────

{
  name: 'petevolution',
  aliases: ['evolutiontree', 'petforms'],
  category: 'pets',
  description: '🌳 Show every evolution path, requirement and possible evolved form for a pet',
  usage: '!petevolution [name]',
  hint: 'The full tree, not just the next step: every tier, its level, its stone, what it does and what comes after. `!petevolve` still performs the next evolution.',
  cooldown: 15,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petevolution', async () => {
    await react('🌳');
    const pet = await getPet(userDoc.uid, args);
    if (!pet) {
      await reply('🐾 No pet to chart. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }

    ensurePetState(pet);
    const level = Number(pet.level) || 1;
    const lines = EVOLUTIONS.map((e) => {
      const done = level >= e.level;
      const hasStone = !e.stone || clamp(pet.stones[e.stone]) > 0;
      const mark = done ? '✅' : (level >= e.level - 1 ? '⬜' : '▫️');
      return `${mark} Lv ${e.level} — ${e.title}${e.stone ? ` · ${STONES[e.stone].emoji} ${STONES[e.stone].name}` : ' · no stone'}${done ? ' (reached)' : ''}${!hasStone && level >= e.level ? ' · MISSING STONE' : ''}`;
    });

    await reply(
      `🌳 **EVOLUTION TREE — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 3: TITAN AWAKENS\n`
      + '· · · · · · ·\n'
      + `Current form: ${pet.form >= 1 ? 'Evolved (form 1)' : 'Base (form 0)'} · Lv ${level} · ${num(powerOf(pet))} power\n`
      + `👑 Final: ${EVOLUTIONS[EVOLUTIONS.length - 1].title} at Lv ${EVOLUTIONS[EVOLUTIONS.length - 1].level}\n`
      + `· · · · · · ·\n`
      + lines.join('\n')
      + '\n· · · · · · ·\n'
      + `✨ Awakening: ${pet.awakened ? `active — ${pet.awakenForm}` : 'requires Lv 50 and an evolution — see `!petevolution` for the path'}\n`
      + `🧬 Fusion: two Lv 20+ pets of the same element via \`!petfusion\`.\n`
      + `🧪 Mutation: a rare roll from \`!petmutation\` (1000 K-Cash).\n`
      + `🔼 Perform the next step with \`!petevolve${pet.isTitanPrime ? ' (already Titan)' : ''}.\`\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petfusion',
  aliases: ['fusionpet'],
  category: 'pets',
  description: '🧬 Combine two eligible pets using strict requirements to produce a new fused pet',
  usage: '!petfusion <petA> <petB>',
  hint: 'Both pets must be alive, Level 20+, same element, and not the same pet. The source pets are consumed and the child records exactly what it inherited. Costs 5,000 K-Cash.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petfusion', async () => {
    await react('🧬');
    if (args.length < 2) {
      await reply(
        '🧬 Usage: `!petfusion <petA> <petB>` — two of your living Lv 20+ pets of the same element.\n'
        + '📖 `!pet` lists your roster. The source pets are consumed; the child is a new pet.\n'
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const a = await getPet(userDoc.uid, [args[0]]);
    const b = await getPet(userDoc.uid, args.slice(1));
    if (!a || !b) {
      await reply('🐾 One or both pets were not found. Check `!pet`.', event.messageID);
      return;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      await reply(ambiguousPetList(Array.isArray(a) ? a : b, args.join(' ')), event.messageID);
      return;
    }
    if (String(a._id) === String(b._id)) {
      await reply('🧬 A pet cannot fuse with itself. Choose two different pets.', event.messageID);
      return;
    }
    if (a.isDead || b.isDead) {
      await reply('🧬 Both pets must be alive. Revive the dead one first.', event.messageID);
      return;
    }

    const reason = !fusionEligible(a, b)
      ? ((Number(a.level) || 1) < 20 || (Number(b.level) || 1) < 20
        ? 'Both pets must be Level 20+.'
        : 'Both pets must share an element.')
      : '';
    if (reason) {
      await reply(
        `🧬 **FUSION REFUSED** — ${reason}\n`
        + `• ${a.name}: Lv ${a.level} · ${pb.elementLabel(a.element || pb.elementFor(a.type))}\n`
        + `• ${b.name}: Lv ${b.level} · ${pb.elementLabel(b.element || pb.elementFor(b.type))}\n`
        + `💡 The result inherits the stronger level/prestige, the union of learned skills and both milestone records.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const cost = 5000;
    if (clamp(userDoc.coins || 0) < cost) {
      await reply(`💸 Fusion costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
      return;
    }

    const inheritedMilestones = [...new Set([...(a.milestones || []), ...(b.milestones || [])])];
    const inheritedSkills = [...new Set([...(a.learnedSkills || []), ...(b.learnedSkills || [])])].slice(0, 3);
    // Spend first, then make the irreversible changes, with compensation if
    // the fusion itself fails. The old order created the child and deleted the
    // sources BEFORE spending, so a failed spend left the player with a free
    // fused pet. Now a failure after the spend refunds the cost.
    await spend(userDoc, cost, 'pet:fusion', { a: a.name, b: b.name });
    try {
      const child = new Pet({
        ownerUid: String(userDoc.uid),
        ownerName: ownerNameOf(userDoc),
        name: `${a.name} + ${b.name}`.slice(0, 60),
        type: a.type,
        emoji: a.emoji || b.emoji,
        basePower: Math.floor(((Number(a.basePower) || 0) + (Number(b.basePower) || 0)) / 2) + 200,
        level: Math.max(Number(a.level) || 1, Number(b.level) || 1),
        prestige: Math.max(Number(a.prestige) || 0, Number(b.prestige) || 0),
        element: a.element || pb.elementFor(a.type),
        form: Math.max(Number(a.form) || 0, Number(b.form) || 0),
        skillTier: Math.max(Number(a.skillTier) || 0, Number(b.skillTier) || 0),
        learnedSkills: inheritedSkills,
        activeSkill: a.activeSkill || '',
        hunger: 100,
        thirst: 100,
        cleanliness: 100,
        stress: 0,
        bond: Math.max(Number(a.bond) || 0, Number(b.bond) || 0),
        personality: a.personality || 'loyal',
        mastery: Math.max(Number(a.mastery) || 0, Number(b.mastery) || 0),
        milestones: inheritedMilestones,
        milestoneClaims: [...new Set([...(a.milestoneClaims || []), ...(b.milestoneClaims || [])])],
        awakened: Boolean(a.awakened || b.awakened),
        awakenForm: a.awakened || b.awakened ? 'Fused Awakening' : '',
        fusionOf: `${a.name} + ${b.name}`,
        fusionName: 'Fused',
        mutation: '',
        isSafe: true,
        equipped: false,
      });
      await child.save();

      // The sources are consumed; record the deletion in the audit ledger.
      await Pet.deleteMany({ _id: { $in: [a._id, b._id] } });
      await ledger(userDoc.uid, 'pet:fusion_consumed', 0, userDoc.coins, {
        child: child.name, sources: [a.name, b.name],
      });
      await save(userDoc);

      await reply(
        `🧬 **FUSION COMPLETE — ${child.emoji || '🐉'} ${child.name}**\n`
        + '· · · · · · ·\n'
        + `👼 Sources consumed: ${a.name} (Lv ${a.level}) and ${b.name} (Lv ${b.level}).\n`
        + `🧬 Inherited: base ${num(child.basePower)} · Lv ${child.level} · prestige ${child.prestige} · form ${child.form} · mastery ${child.mastery}/100.\n`
        + `📚 Skills: ${inheritedSkills.length}/3 · 💘 Bond ${child.bond} · ✨ Awakened: ${child.awakened ? 'yes' : 'no'}\n`
        + `💸 Cost: ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    } catch (err) {
      // Compensation: the spend happened before the fusion, so roll it back.
      await earn(userDoc, cost, 'pet:fusion_refund', { a: a.name, b: b.name });
      await reply(`🧬 Fusion failed and was rolled back: ${err.message}`, event.messageID);
    }
  }),
},

{
  name: 'petmutation',
  aliases: ['mutatepet'],
  category: 'pets',
  description: '🧪 Allow eligible pets to develop rare mutations that change their appearance, attributes or abilities',
  usage: '!petmutation [name]',
  hint: 'Costs 1,000 K-Cash and rolls a rare mutation. About 8% of attempts change the pet: +100 base power and a permanent mutation record. A failed roll still costs the experiment fee.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petmutation', async () => {
    await react('🧪');
    const pet = await getPet(userDoc.uid, args);
    if (!pet) {
      await reply('🐾 No pet to mutate. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    if (pet.isDead) {
      await reply(`💀 ${pet.name} is dead. Revive it before mutation.`, event.messageID);
      return;
    }
    if ((Number(pet.level) || 1) < 15) {
      await reply(`🧪 Mutation needs **Level 15**. ${pet.name} is Level ${pet.level}.`, event.messageID);
      return;
    }

    const cost = 1000;
    if (clamp(userDoc.coins || 0) < cost) {
      await reply(`💸 Mutation experiment costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
      return;
    }

    await spend(userDoc, cost, 'pet:mutate', { pet: pet.name });
    const before = effectivePower(pet);
    const mutation = mutationRoll(pet);
    if (mutation) {
      pet.basePower = Math.max(1, (Number(pet.basePower) || 0) + 100);
      pet.mutation = `${mutation.id}:${mutation.name}`;
      pet.cleanliness = Math.min(100, clamp(pet.cleanliness) + 20);
      grantMilestone(pet, 'mutated', userDoc, 0);
      const gained = claimMilestone(pet, userDoc);
      await save(pet);
      await save(userDoc);
      await reply(
        `🧪 **${pet.emoji || '🐉'} ${pet.name} MUTATED — ${mutation.name}**\n`
        + '· · · · · · ·\n'
        + `${mutation.emoji} ${mutation.note}\n`
        + `⚡ Power: ${num(before)} → **${num(effectivePower(pet))}** (+100 base)\n`
        + `🧬 Record: ${pet.mutation}\n`
        + (gained.length ? `🏆 Milestone rewards: ${gained.join(' · ')}\n` : '')
        + `💸 Cost: ${kc(cost)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await save(pet);
    await reply(
      `🧪 **NO MUTATION THIS TIME** — ${pet.name}\n`
      + '· · · · · · ·\n'
      + `The experiment came back stable. The pet is unchanged (⚡ ${num(effectivePower(pet))}).\n`
      + `💸 Experiment fee: ${kc(cost)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
      + `🔁 Try again after the cooldown, or use \`!petmastery\` / \`!petevolution\` to plan a build.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petawakening',
  aliases: ['awaken'],
  category: 'pets',
  description: '✨ Awaken a pet — Lv 50+ and evolved: permanent 1.25× power',
  usage: '!petawakening [name]',
  hint: 'Requires a Level 50+ pet that has evolved at least once. Costs 25,000 K-Cash. Awakening is permanent and cannot be undone.',
  cooldown: 86400,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petawakening', async () => {
    await react('✨');
    const pet = await getPet(userDoc.uid, args);
    if (!pet) {
      await reply('🐾 No pet to awaken. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')));
      return;
    }
    if (pet.isDead) {
      await reply(`💀 ${pet.name} is dead. Revive it first with \`!petrevive\`.`, event.messageID);
      return;
    }
    if (pet.awakened) {
      await reply(`✨ ${pet.name} is already awakened (${pet.awakenForm || 'awakened'}).`, event.messageID);
      return;
    }
    if ((Number(pet.level) || 1) < 50) {
      await reply(`✨ Awakening needs **Level 50**. ${pet.name} is Level ${pet.level}. Keep training.`, event.messageID);
      return;
    }
    if ((Number(pet.form) || 0) < 1) {
      await reply(`✨ ${pet.name} must evolve at least once before awakening. Use \`!petevolve\`.`, event.messageID);
      return;
    }
    const cost = 25000;
    if (clamp(userDoc.coins || 0) < cost) {
      await reply(`💸 Awakening costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
      return;
    }
    await spend(userDoc, cost, 'pet:awakening', { pet: pet.name });
    pet.awakened = true;
    pet.awakenForm = 'Awakened';
    await save(pet);
    await reply(
      `✨ **${pet.emoji || '🐉'} ${pet.name} AWAKENED!** · CHAPTER 6: DEATH & LEGENDS\n`
      + '· · · · · · ·\n'
      + `⚡ Power: ${num(powerOf(pet))} (×1.25 permanent)\n`
      + `💸 Cost: ${kc(cost)}\n`
      + `👛 Wallet: ${kc(userDoc.coins)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petdaycare',
  aliases: ['daycare'],
  category: 'pets',
  description: '🏠 Daycare — leave a pet to gain XP while you are away (place/collect)',
  usage: '!petdaycare <name> [place|collect]',
  hint: 'Place a pet in daycare and collect it later for XP based on time spent. Max 24h worth of XP per placement.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petdaycare', async () => {
    await react('🏠');
    const sub = String(args[args.length - 1] || '').toLowerCase();
    const isAction = sub === 'place' || sub === 'collect' || sub === 'status';
    const petNameArgs = isAction ? args.slice(0, -1) : args;
    const pet = await getPet(userDoc.uid, petNameArgs);
    if (!pet) {
      await reply('🐾 No pet to daycare. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, petNameArgs.join(' ')));
      return;
    }
    if (pet.isDead) {
      await reply(`💀 ${pet.name} is dead. Revive it first with \`!petrevive\`.`, event.messageID);
      return;
    }
    if (pet.equipped) {
      await reply(`⚔️ ${pet.name} is equipped. Unequip it first with \`!petunequip\`.`, event.messageID);
      return;
    }

    const action = isAction ? sub : 'status';

    if (action === 'place') {
      if (pet.daycareActive) {
        await reply(`🏠 ${pet.name} is already in daycare since ${new Date(pet.daycareSince).toLocaleString()}. Collect it first with \`!petdaycare ${pet.name} collect\`.`, event.messageID);
        return;
      }
      pet.daycareActive = true;
      pet.daycareSince = new Date();
      pet.daycareSpot = 'default';
      await save(pet);
      await reply(
        `🏠 **${pet.name} placed in daycare.**\n`
        + '· · · · · · ·\n'
        + `⏳ It earns 30 XP per hour (max 24h = 720 XP).\n`
        + `📖 Collect it later with \`!petdaycare ${pet.name} collect\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (action === 'collect') {
      if (!pet.daycareActive) {
        await reply(`🏠 ${pet.name} is not in daycare. Place it first with \`!petdaycare ${pet.name} place\`.`, event.messageID);
        return;
      }
      const since = new Date(pet.daycareSince || Date.now());
      const hours = Math.min(24, (Date.now() - since.getTime()) / (3600 * 1000));
      const xp = Math.floor(hours * 30);
      const before = effectivePower(pet);
      const levels = await petXp(pet, xp);
      pet.daycareActive = false;
      pet.daycareSince = null;
      pet.daycareSpot = '';
      await save(pet);
      await reply(
        `🏠 **${pet.name} collected from daycare.**\n`
        + '· · · · · · ·\n'
        + `⏳ Time spent: ${hours.toFixed(1)}h\n`
        + `✨ +${num(xp)} XP${levels ? ` (**LEVEL UP!** → Level ${pet.level})` : ''}\n`
        + `⚡ Power: ${num(before)} → ${num(effectivePower(pet))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    // status
    if (pet.daycareActive) {
      const since = new Date(pet.daycareSince || Date.now());
      const hours = (Date.now() - since.getTime()) / (3600 * 1000);
      const xpSoFar = Math.floor(Math.min(24, hours) * 30);
      await reply(
        `🏠 ${pet.name} is in daycare.\n`
        + '· · · · · · ·\n'
        + `⏳ Time: ${hours.toFixed(1)}h · XP so far: ${num(xpSoFar)}\n`
        + `📖 Collect with \`!petdaycare ${pet.name} collect\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    } else {
      await reply(
        `🏠 ${pet.name} is not in daycare.\n`
        + '· · · · · · ·\n'
        + `📖 Place it with \`!petdaycare ${pet.name} place\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }
  }),
},

{
  name: 'petmastery',
  aliases: ['masterypet'],
  category: 'pets',
  description: '🏆 Track a pet\'s mastery through battles, training and skill usage, unlocking permanent mastery bonuses',
  usage: '!petmastery [name] [train]',
  hint: 'Mastery is permanent and adds +2 power per point. `train` spends 500 K-Cash to gain 1-5 points after a real training session; battles and evolution also feed it.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petmastery', async () => {
    await react('🏆');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['train']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to master. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = resolved.action || '';
    if (action === 'train') {
      if ((Number(pet.level) || 1) < 10) {
        await reply(`🏆 Mastery training needs **Level 10**. ${pet.name} is Level ${pet.level}.`, event.messageID);
        return;
      }
      const cost = 500;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Mastery training costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      await spend(userDoc, cost, 'pet:mastery_train', { pet: pet.name });
      const gain = rand(1, 5);
      pet.mastery = Math.min(100, (Number(pet.mastery) || 0) + gain);
      const beforePower = effectivePower(pet);
      const xp = await petXp(pet, 80);
      const thresholds = [25, 50, 75, 100].filter((t) => (Number(pet.mastery) || 0) >= t && !(pet.milestones || []).includes(`mastery_${t}`));
      for (const t of thresholds) grantMilestone(pet, `mastery_${t}`, userDoc, 0);
      const gained = claimMilestone(pet, userDoc);
      await save(pet);
      await save(userDoc);
      await reply(
        `🏆 **${pet.name} mastered a new skill!** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + `🧠 Mastery: ${Math.max(0, (Number(pet.mastery) || 0) - gain)} → **${pet.mastery}/100** (+${gain})\n`
        + `⚡ Power: ${num(beforePower)} → **${num(effectivePower(pet))}**\n`
        + `✨ +80 XP${xp ? ` (level ${pet.level})` : ''}\n`
        + (thresholds.length ? `🏅 Milestones unlocked: ${thresholds.map((t) => `mastery_${t}`).join(', ')}\n` : '')
        + (gained.length ? `🎁 Rewards: ${gained.join(' · ')}\n` : '')
        + `💸 Cost: ${kc(cost)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const next = nextMilestone(pet);
    await reply(
      `🏆 **MASTERY — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 3: TITAN AWAKENS\n`
      + '· · · · · · ·\n'
      + `🧠 Mastery: **${Number(pet.mastery) || 0}/100** · +${num((Number(pet.mastery) || 0) * 2)} permanent power\n`
      + `⚡ Power: ${num(effectivePower(pet))} (includes mastery)\n`
      + `📚 Milestones: ${(pet.milestones || []).length} known · next: ${next ? next.label : 'none'}\n`
      + `✅ Claimed rewards: ${(pet.milestoneClaims || []).length}\n`
      + `🏅 Progress: ${progressBar((Number(pet.mastery) || 0) / 100 * 100)}\n`
      + `🎓 \`!petmastery ${pet.name} train\` — 500 K-Cash for +1-5 mastery.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petpersonality',
  aliases: ['petnature'],
  category: 'pets',
  description: '💙 Display and develop pet personalities such as Brave, Loyal, Aggressive, Intelligent and Defensive, with balanced gameplay effects',
  usage: '!petpersonality [name] [personality]',
  hint: 'Shows the current personality and all five options. Changing one costs 1,000 K-Cash and requires Level 10. Personalities are permanent power multipliers, not rarity.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petpersonality', async () => {
    await react('💙');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(Object.keys(PERSONALITIES)));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to characterise. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const wanted = resolved.hadAction ? resolved.action : '';
    if (wanted) {
      if (!PERSONALITIES[wanted]) {
        await reply(
          `❌ Unknown personality \`${wanted}\`.\n`
          + `Options: ${PERSONALITY_IDS.join(', ')}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (wanted === pet.personality) {
        await reply(`💙 ${pet.name} is already ${PERSONALITIES[wanted].name}.`, event.messageID);
        return;
      }
      if ((Number(pet.level) || 1) < 10) {
        await reply(`💙 Personality change needs **Level 10**. ${pet.name} is Level ${pet.level}.`, event.messageID);
        return;
      }
      const cost = 1000;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Personality change costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const before = personalityOf(pet);
      await spend(userDoc, cost, 'pet:personality', { pet: pet.name, from: before.name, to: PERSONALITIES[wanted].name });
      pet.personality = wanted;
      await save(pet);
      await save(userDoc);
      await reply(
        `💙 **${pet.name} changed personality: ${before.name} → ${PERSONALITIES[wanted].name}**\n`
        + '· · · · · · ·\n'
        + `${PERSONALITIES[wanted].emoji} ${PERSONALITIES[wanted].note}\n`
        + `⚡ Power: ${num(effectivePower(pet))}\n`
        + `💸 Cost: ${kc(cost)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const current = personalityOf(pet);
    const lines = PERSONALITY_IDS.map((id) => {
      const p = PERSONALITIES[id];
      const mark = id === pet.personality ? '✅' : '▫️';
      return `${mark} ${p.emoji} **${p.name}** — ×${p.power.toFixed(2)} power · ${p.note}`;
    });

    await reply(
      `💙 **PERSONALITY — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 5: LOVE & BABY TITANS\n`
      + '· · · · · · ·\n'
      + `Current: ${current.emoji} **${current.name}** (×${current.power.toFixed(2)} power)\n`
      + `⚡ Power: ${num(effectivePower(pet))} · Lv ${pet.level}\n`
      + `· · · · · · ·\n`
      + lines.join('\n')
      + '\n· · · · · · ·\n'
      + `💡 Change with \`!petpersonality ${pet.name} <id>\` — 1,000 K-Cash, Level 10+.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petmilestone',
  aliases: ['petachievements'],
  category: 'pets',
  description: '🏅 Track individual pet milestones, including battles won, evolution, training and fusion, with one-time rewards',
  usage: '!petmilestone [name] [claim]',
  hint: 'Shows the milestones this pet has earned and the next one. `claim` pays the one-time reward for every unclaimed milestone.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petmilestone', async () => {
    await react('🏅');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['claim']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet with milestones. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = resolved.action || '';
    if (action === 'claim') {
      const before = clamp(userDoc.coins);
      const gained = claimMilestone(pet, userDoc);
      await save(pet);
      await save(userDoc);
      if (!gained.length) {
        await reply(`🏅 ${pet.name} has no unclaimed milestone rewards.`, event.messageID);
        return;
      }
      await reply(
        `🏆 **MILESTONE REWARDS — ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `${gained.join('\n')}\n`
        + `💰 Total: ${kc(clamp(userDoc.coins) - before)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📚 Known milestones: ${(pet.milestones || []).length}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const next = nextMilestone(pet);
    const known = (pet.milestones || []).length;
    await reply(
      `🏅 **MILESTONES — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 6: DEATH & LEGENDS\n`
      + '· · · · · · ·\n'
      + `Known: **${known}** · Claimed rewards: ${(pet.milestoneClaims || []).length}\n`
      + `Next: ${next ? next.label : 'all milestones reached'}\n`
      + `🧠 Mastery: ${Number(pet.mastery) || 0}/100 · ✨ Awakened: ${pet.awakened ? 'yes' : 'no'} · 🧬 Fusion: ${pet.fusionOf || 'none'}\n`
      + `🧪 Mutation: ${pet.mutation || 'none'}\n`
      + `💡 \`!petmilestone ${pet.name} claim\` pays unclaimed milestone rewards.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ───────────────────────────────────────────────────────────
// Group 2 — skills, combat options and rankings
// ───────────────────────────────────────────────────────────

{
  name: 'petskillinfo',
  aliases: ['skillinfo'],
  category: 'pets',
  description: '📖 Inspect individual skills, damage, effects, energy costs, cooldowns and upgrade requirements',
  usage: '!petskillinfo [<skill> | <pet> <skill>]',
  hint: 'No argument lists all 18 skills. With a skill id/name it shows that skill; with a pet and a skill it shows the pet\'s tier multiplier and upgrade cost.',
  cooldown: 15,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petskillinfo', async () => {
    await react('📖');
    const raw = args.join(' ').trim();

    if (!raw) {
      const lines = pb.ALL_SKILLS.map((s) => {
        const info = skillInfo(s);
        return `${s.emoji} **${s.name}** \`${s.id}\` — ${s.mult}× · ${info.energy} energy · ${info.cooldown} cd · ${info.status ? `${s.status} ${Math.round((s.statusChance || 0) * 100)}%` : 'no status'}`;
      });
      await reply(
        `📖 **SKILL DATABASE** — 18 skills across six elements\n`
        + '· · · · · · ·\n'
        + lines.join('\n')
        + '\n· · · · · · ·\n'
        + `🔼 Upgrade a pet\'s whole tier with \`!petskillup <pet> <skill>\` (500 × next tier).\n`
        + `🎓 Learn a cross-element skill with \`!petlearn <pet> <skill>\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    let pet = null;
    let skillArg = raw;
    if (args.length >= 2) {
      pet = await getPet(userDoc.uid, [args[0]]);
      skillArg = args.slice(1).join(' ');
    } else {
      const global = pb.ALL_SKILLS.find((s) => s.id === skillArg.toLowerCase() || s.name.toLowerCase() === skillArg.toLowerCase());
      if (!global) pet = await getPet(userDoc.uid, args);
    }

    const skill = pb.ALL_SKILLS.find((s) => s.id === String(skillArg).toLowerCase() || s.name.toLowerCase() === String(skillArg).toLowerCase());
    if (!skill) {
      await reply(
        `❌ Unknown skill \`${skillArg}\`.\n`
        + '📖 Use `!petskillinfo` for the full database, or `!petskill <pet>` for one pet\'s skills.\n'
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const info = skillInfo(skill);
    const petKnows = pet ? pb.knowsSkill(pet, skill.id) : false;
    const tier = pet ? Number(pet.skillTier) || 0 : 0;

    await reply(
      `📖 **${skill.emoji} ${skill.name}** \`${skill.id}\` · ${pb.elementLabel(skill.element)}\n`
      + '· · · · · · ·\n'
      + `⚔️ Damage: ${skill.mult}× base attack · tier multiplier ×${pb.skillTierMult(tier).toFixed(1)}` + (pet ? '' : ' (pet tier 0)\n')
      + `🌀 Effect: ${skill.desc}\n`
      + `⚡ Energy: ${info.energy} · ⏱ Cooldown: ${info.cooldown} turn(s)\n`
      + `⬆️ Upgrade cost at this tier: ${kc(info.upgradeCost)}\n`
      + (pet
        ? `🎯 ${pet.name}: ${petKnows ? 'knows it' : 'does not know it'} · tier ${tier}/5 · active ${pet.activeSkill || 'random'}\n`
        : '💡 Supply a pet to see whether it knows this skill.\n')
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petcombos',
  aliases: ['skillcombo'],
  category: 'pets',
  description: '✨ Display and perform compatible combinations of pet abilities for strategic combat advantages',
  usage: '!petcombos [pet] [combo]',
  hint: 'Lists five skill pairs. With a pet and a valid combo, activates it for the next battle (10 minutes, +25% power). Both skills must be known.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petcombos', async () => {
    await react('✨');
    const pet = args[0] ? await getPet(userDoc.uid, [args[0]]) : null;
    if (args[0] && !pet) {
      await reply('🐾 Pet not found. Check `!pet`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args[0]), event.messageID);
      return;
    }

    const comboId = args[1] ? String(args[1]).toLowerCase() : '';
    if (!pet) {
      const lines = COMBOS.map((c) => {
        const a = pb.skillById(c.a);
        const b = pb.skillById(c.b);
        return `${c.emoji} **${c.name}** — ${a ? a.emoji + ' ' + a.name : c.a} + ${b ? b.emoji + ' ' + b.name : c.b} · ×${c.mult} · ${c.desc}`;
      });
      await reply(
        `✨ **PET COMBOS** · CHAPTER 3: TITAN AWAKENS\n`
        + '· · · · · · ·\n'
        + lines.join('\n')
        + '\n· · · · · · ·\n'
        + '💡 Usage: `!petcombos <pet> <combo>` — e.g. `!petcombos "Tiny Dragon" steam`.\n'
        + 'Both skills must be known. A combo is a single-battle buff and expires in 10 minutes.\n'
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (!comboId) {
      const lines = COMBOS.map((c) => {
        const ok = findCombo(pet, c.id);
        return `${ok ? '✅' : '▫️'} ${c.emoji} **${c.name}** — ${ok ? 'READY' : 'missing a skill'} · ×${c.mult}`;
      });
      await reply(
        `✨ **COMBOS FOR ${pet.name}**\n`
        + '· · · · · · ·\n'
        + lines.join('\n')
        + `\n🧠 Known skills: ${pb.skillList(pet).map((s) => s.name).join(', ') || 'none'}\n`
        + `💡 Activate one with \`!petcombos ${pet.name} <combo>\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const combo = findCombo(pet, comboId);
    if (!combo) {
      const need = COMBOS.find((c) => c.id === comboId);
      const missing = need
        ? [need.a, need.b].filter((id) => !pb.knowsSkill(pet, id)).map((id) => pb.skillById(id)?.name || id).join(', ')
        : 'unknown combo id';
      await reply(
        `✨ Cannot activate \`${comboId}\` for ${pet.name}: missing ${missing || 'a valid combo'}.\n`
        + `📚 Known: ${pb.skillList(pet).map((s) => s.name).join(', ') || 'none'}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const result = await activateCombo(pet, combo.id, userDoc);
    if (!result.ok) {
      await reply('✨ That combo is not available for this pet.', event.messageID);
      return;
    }
    await save(userDoc);
    await reply(
      `✨ **COMBO ACTIVE — ${combo.name}**\n`
      + '· · · · · · ·\n'
      + `${combo.emoji} ${combo.a} + ${combo.b}: ${combo.desc}\n`
      + `⚡ +25% power for the next battle (expires in 10 minutes).\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petultimate',
  aliases: ['ultimatepet'],
  category: 'pets',
  description: '🌟 Activate a powerful ultimate ability when its energy and battle conditions are satisfied',
  usage: '!petultimate [pet] [status|charge|activate]',
  hint: 'Charge gains 25 ultimate energy (hunger 50+). Activate costs 70 energy, grants a charge and a one-hour +30% power window. Status shows the current state.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petultimate', async () => {
    await react('🌟');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['status', 'charge', 'activate']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to empower. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);
    const action = resolved.action || 'status';
    const def = ULTIMATES[pet.element || pb.elementFor(pet.type)] || ULTIMATES.default;

    if (action === 'charge') {
      if (clamp(pet.hunger) < 50) {
        await reply(`⚡ ${pet.name} needs hunger 50+ to channel ultimate energy (now ${clamp(pet.hunger)}/100).`, event.messageID);
        return;
      }
      gainUltimateEnergy(pet, 25);
      await save(pet);
      await reply(
        `⚡ **ULTIMATE CHARGE — ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `🔋 Energy: ${pet.ultimateEnergy}/100 · Charges: ${pet.ultimateCharges}/3\n`
        + `🍖 Hunger: ${clamp(pet.hunger)}/100\n`
        + `💡 \`!petultimate ${pet.name} activate\` when energy is 70+.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (action === 'activate') {
      if ((Number(pet.ultimateEnergy) || 0) < 70) {
        await reply(
          `🌟 ${pet.name} needs 70 ultimate energy to activate (now ${pet.ultimateEnergy}/100).\n`
          + `⚡ \`!petultimate ${pet.name} charge\` to gain 25.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const before = effectivePower(pet);
      const active = activateUltimate(pet);
      await save(pet);
      await reply(
        `🌟 **ULTIMATE ACTIVATED — ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `✨ ${active.emoji} ${active.name}: ${active.desc}\n`
        + `⚡ Power: ${num(before)} → **${num(effectivePower(pet))}** for one hour\n`
        + `🔋 Energy: ${pet.ultimateEnergy}/100 · Charges: ${pet.ultimateCharges}/3\n`
        + `👛 Wallet unchanged: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await reply(
      `🌟 **ULTIMATE STATUS — ${pet.name}**\n`
      + '· · · · · · ·\n'
      + `🔋 Energy: ${pet.ultimateEnergy}/100 · Charges: ${pet.ultimateCharges}/3\n`
      + `⏳ Window: ${pet.ultimateUntil && new Date(pet.ultimateUntil) > new Date() ? 'active' : 'none'}\n`
      + `✨ Next ultimate: ${def.emoji} ${def.name} — ${def.desc} (cost ${def.cost})\n`
      + `💡 Charge: \`!petultimate ${pet.name} charge\` · Activate: \`!petultimate ${pet.name} activate\`\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petcounter',
  aliases: ['counterattack'],
  category: 'pets',
  description: '🛡️ Use a defensive counterattack against eligible enemy attacks during turn-based combat',
  usage: '!petcounter [pet] [on|off]',
  hint: 'Sets a 30-minute counter stance (+15% power) for the next battle. Default is on. It is consumed by the next battle and cannot be stacked.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petcounter', async () => {
    await react('🛡️');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['on', 'off']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to stance. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = resolved.action || 'on';
    if (action === 'off') {
      pet.counterUntil = null;
      await save(pet);
      await reply(`🛡️ ${pet.name}'s counter stance is off.`, event.messageID);
      return;
    }

    pet.counterUntil = new Date(Date.now() + 30 * 60 * 1000);
    await save(pet);
    await reply(
      `🛡️ **COUNTER STANCE — ${pet.name}**\n`
      + '· · · · · · ·\n'
      + `⚡ +15% power for the next battle · expires in 30 minutes.\n`
      + `🎯 It is consumed by the first battle and cannot be stacked.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petweakness',
  aliases: ['elementweakness'],
  category: 'pets',
  description: '⚖️ Inspect elemental strengths, weaknesses and resistances of owned pets and opponents',
  usage: '!petweakness [pet|opponent]',
  hint: 'Shows the six-element matrix and, when a pet/opponent is named, that entity\'s element plus its best and worst matchups.',
  cooldown: 15,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petweakness', async () => {
    await react('⚖️');
    let pet = null;
    if (args[0]) pet = await getPet(userDoc.uid, args);
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }

    const cycle = pb.CYCLE;
    const beats = { fire: 'wind', water: 'fire', earth: 'water', wind: 'earth' };
    const lines = pb.ELEMENTS.map((e) => {
      const strong = e === 'light' ? 'dark (2×)' : e === 'dark' ? 'light (2×)' : beats[e] ? `${e} → ${beats[e]}` : '—';
      const weak = e === 'light' ? 'dark (2×)' : e === 'dark' ? 'light (2×)' : cycle.find((c) => beats[c] === e) ? `${cycle.find((c) => beats[c] === e)} → ${e}` : '—';
      return `${pb.ELEMENT_EMOJI[e]} **${pb.ELEMENT_FOR[e]}** — strong vs ${strong} · weak vs ${weak}`;
    });

    let targetLine = '📖 No target named; this is the full matrix.';
    if (pet) {
      const elem = pet.element || pb.elementFor(pet.type);
      const supers = pb.ELEMENTS.filter((e) => pb.resolveElement(elem, e).relation === 'super');
      const fins = pb.ELEMENTS.filter((e) => pb.resolveElement(elem, e).relation === 'not');
      targetLine = `🎯 ${pet.name}: ${pb.elementLabel(elem)} · strong vs ${supers.map(pb.elementLabel).join(', ') || 'nothing'} · weak vs ${fins.map(pb.elementLabel).join(', ') || 'nothing'}`;
    }

    await reply(
      `⚖️ **ELEMENT WEAKNESSES** · CHAPTER 4: SAVAGE WAR\n`
      + '· · · · · · ·\n'
      + lines.join('\n')
      + '\n· · · · · · ·\n'
      + targetLine
      + '\n💡 Light and Dark deal 2× to each other; cycle elements use 1.5×/0.75×.\n'
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ───────────────────────────────────────────────────────────
// Group 3 — care, relationships and daycare
// ───────────────────────────────────────────────────────────

{
  name: 'petcare',
    aliases: ['petneeds', 'groompet', 'calmpet'],
  category: 'pets',
  description: '💚 Display care requirements, including hunger, thirst, energy, cleanliness, happiness and health',
  usage: '!petcare [name]',
  hint: 'A live checklist built from the record: what is low, which command fixes it, and what the pet\'s mood and health are. It changes nothing.',
  cooldown: 15,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petcare', async () => {
    await react('💚');
    const pet = await getPet(userDoc.uid, args);
    if (!pet) {
      await reply('🐾 No pet to check. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const mood = moodOf(pet);
    const needs = petNeeds(pet);
    const health = pet.isDead ? 'DEAD' : (clamp(pet.hunger) <= 0 || clamp(pet.thirst) <= 0 ? 'critical' : 'stable');
    const fixes = needs.length
      ? needs.map((n) => `• ${n}`).join('\n')
      : '• ✅ Every need is in a healthy range.';

    await reply(
      `💚 **PET CARE — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 2: GRIND\n`
      + '· · · · · · ·\n'
      + `🍖 Hunger: ${clamp(pet.hunger)}/100 ${progressBar(clamp(pet.hunger))}\n`
      + `💧 Thirst: ${clamp(pet.thirst)}/100 ${progressBar(clamp(pet.thirst))}\n`
      + `⚡ Energy/Stamina: ${pb.staminaOf(pet)}/${pb.STAMINA_MAX}\n`
      + `🧼 Cleanliness: ${clamp(pet.cleanliness)}/100 ${progressBar(clamp(pet.cleanliness))}\n`
      + `😣 Stress: ${clamp(pet.stress)}/100 ${progressBar(100 - clamp(pet.stress))}\n`
      + `💘 Bond: ${clamp(pet.bond)}/10 · ❤️ Health: ${health}\n`
      + `🐱 Mood: ${mood.emoji} ${mood.label} — ${mood.note}\n`
      + '· · · · · · ·\n'
      + `Needs:\n${fixes}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petbondskill',
  aliases: ['loyaltyskill'],
  category: 'pets',
  description: '🤝 Unlock special companion abilities when a pet reaches specific bonding milestones',
  usage: '!petbondskill [pet] [view|unlock]',
  hint: 'Bond 2 unlocks Follow, bond 5 unlocks Guardian, bond 8 unlocks Soul Bond. `unlock` claims the next available ability; bond is earned with `!petbond`, `!petlove` or `!petplay`.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbondskill', async () => {
    await react('🤝');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['view', 'unlock']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to bond with. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const BOND_TREE = [
      { bond: 2, id: 'follow', name: 'Follow', emoji: '👣', desc: 'It finds its way back to you.' },
      { bond: 5, id: 'guardian', name: 'Guardian', emoji: '🛡️', desc: 'It takes a hit for its owner.' },
      { bond: 8, id: 'soulbond', name: 'Soul Bond', emoji: '💘', desc: 'Its power rises when it is with you.' },
    ];
    const owned = pet.bondSkills || [];
    const action = resolved.action || 'view';

    if (action === 'unlock') {
      const next = BOND_TREE.find((t) => t.bond <= clamp(pet.bond) && !owned.includes(t.id));
      if (!next) {
        await reply(
          `🤝 ${pet.name} has every bond skill (bond ${clamp(pet.bond)}/10).\n`
          + `💘 Bond more with \`!petbond ${pet.name} buy\` or \`!petlove\`, then try \`!petbondskill ${pet.name} unlock\`.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      pet.bondSkills = [...owned, next.id];
      await save(pet);
      await reply(
        `🤝 **BOND SKILL UNLOCKED — ${next.name}**\n`
        + '· · · · · · ·\n'
        + `${next.emoji} ${next.desc}\n`
        + `💘 Bond: ${clamp(pet.bond)}/10 · Skills: ${(pet.bondSkills || []).join(', ')}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await reply(
      `🤝 **BOND SKILLS — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 5: LOVE & BABY TITANS\n`
      + '· · · · · · ·\n'
      + `💘 Bond: **${clamp(pet.bond)}/10** · Unlocked: ${owned.length ? owned.join(', ') : 'none'}\n`
      + '· · · · · · ·\n'
      + BOND_TREE.map((t) => {
        const got = owned.includes(t.id);
        const ready = clamp(pet.bond) >= t.bond;
        return `${got ? '✅' : ready ? '⬜' : '▫️'} ${t.emoji} **${t.name}** (bond ${t.bond}) — ${t.desc}`;
      }).join('\n')
      + '\n· · · · · · ·\n'
      + `💡 Unlock with \`!petbondskill ${pet.name} unlock\` when the bond requirement is met.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

// ───────────────────────────────────────────────────────────
// Group 4 — collection, activities, bounties and replays
// ───────────────────────────────────────────────────────────

{
  name: 'petrescue',
  aliases: ['rescuedpet'],
  category: 'pets',
  description: '🚑 Participate in rescue missions to discover abandoned or injured NPC pets',
  usage: '!petrescue [pet]',
  hint: 'Costs 500 K-Cash. A rescue can create a new owned pet with a clear origin record, or fail and leave you with nothing but the story.',
  cooldown: 300,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petrescue', async () => {
    await react('🚑');
    if (clamp(userDoc.coins || 0) < 500) {
      await reply(`💸 A rescue mission costs 500 ${CASH}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
      return;
    }
    await spend(userDoc, 500, 'pet:rescue', { mission: 'stray' });

    const RESCUE_NAMES = ['Mortar', 'Pip', 'Ember', 'Loaf', 'Scrap', 'Nova', 'Bramble', 'Tallow'];
    const name = pick(RESCUE_NAMES);
    const pool = pb.WILD_POOL;
    const base = pool[Math.floor(Math.random() * pool.length)];
    const success = Math.random() < 0.68;

    if (!success) {
      await reply(
        `🚑 **RESCUE FAILED** — no pet came back\n`
        + '· · · · · · ·\n'
        + `📍 The call went out, but the alley was empty by the time you arrived.\n`
        + `💸 Cost: 500 ${CASH} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🔁 Try again later, or \`!petrare\` to see what is out there.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const rescueOwned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });
    const rescueFull = petSlotFull(userDoc, rescueOwned);
    if (rescueFull) {
      await reply(rescueFull, event.messageID);
      return;
    }

    const pet = await Pet.create({
      ownerUid: String(userDoc.uid),
      ownerName: ownerNameOf(userDoc),
      name: await uniquePetName(userDoc.uid, name),
      type: base.type,
      element: base.element,
      basePower: rand(60, 180),
      level: rand(1, 5),
      hunger: 70,
      thirst: 70,
      cleanliness: 60,
      stress: 35,
      isSafe: true,
      isDead: false,
      title: 'Rescued',
      origin: 'rescue',
    });
    await save(pet);
    await ledger(userDoc.uid, 'pet:rescue', 0, userDoc.coins, { pet: pet.name, origin: 'rescue' });

    await reply(
      `🚑 **RESCUE COMPLETE — ${pet.emoji || '🐾'} ${pet.name}**\n`
      + '· · · · · · ·\n'
      + `🏠 Origin: ${pet.origin} · Title: ${pet.title || 'New'}\n`
      + `⚡ Power: ${num(powerOf(pet))} · Lv ${pet.level} · ${pb.elementLabel(pet.element || pb.elementFor(pet.type))}\n`
      + `🍖 Hunger: ${clamp(pet.hunger)}/100 · 😣 Stress: ${clamp(pet.stress)}/100\n`
      + `💸 Cost: 500 ${CASH} · 👛 Wallet: ${kc(userDoc.coins)}\n`
      + `💡 Care it with \`!petfeed\`, \`!petwater\` and \`!petplay\`.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petrare',
  aliases: ['rarepets'],
  category: 'pets',
  description: '💎 Discover and inspect rare pet species and their special acquisition requirements',
  usage: '!petrare [pet]',
  hint: 'Shows rare and higher species, their price/level gate, and whether you already own them. With a pet, shows its rarity and the rare species it is closest to.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petrare', async () => {
    await react('💎');
    const rare = DANGEROUS_PETS.filter((p) => ['rare', 'epic', 'legendary', 'mythic', 'divine'].includes(p.rarity));
    const owned = new Set((await Pet.find({ ownerUid: String(userDoc.uid) })).map((p) => p.name));
    const lines = rare.map((p) => {
      const have = owned.has(p.name) ? ' ✅ owned' : '';
      return `${p.emoji} **${p.name}** · ${p.rarity} · ⚡${num(p.power)} · ${kc(p.price)} · 🔒Lv ${p.level}${have}`;
    });

    let targetLine = '';
    if (args[0]) {
      const pet = await getPet(userDoc.uid, args);
      if (!pet) {
        await reply('🐾 No pet found. Check `!pet`.', event.messageID);
        return;
      }
      if (Array.isArray(pet)) {
        await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
        return;
      }
      const same = rare.filter((p) => p.rarity === pet.rarity || p.power >= (pet.basePower || 0) * 0.8).slice(0, 6);
      targetLine = `🎯 ${pet.name}: ${pet.rarity || 'unknown'} · ⚡${num(powerOf(pet))}\n` + same.map((p) => `• ${p.emoji} ${p.name} (${p.rarity}, ${kc(p.price)})`).join('\n');
    }

    await reply(
      `💎 **RARE SPECIES INDEX** — ${rare.length} rare+ entries\n`
      + '· · · · · · ·\n'
      + lines.join('\n')
      + '\n· · · · · · ·\n'
      + (targetLine || '📖 Name a pet to see its rarity and nearby rare species.\n')
      + `💡 Acquisition: \`!adopt <id>\` for a buyable pet, or find it through hunting/rescue/evolution.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petseason',
  aliases: ['petseasonal'],
  category: 'pets',
  description: '🍂 Participate in seasonal pet events with limited-time challenges and rewards',
  usage: '!petseason [join|claim]',
  hint: 'Shows the current season and challenge. `join` starts it on your main pet; `claim` pays the one-time reward after the required progress.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petseason', async () => {
    await react('🍂');
    const season = currentSeason();
    if (!season) {
      await reply(`🍂 No seasonal event is active right now. The calendar resets with the next molt.`, event.messageID);
      return;
    }

    const pet = await mainPet(userDoc.uid);
    if (!pet) {
      await reply('🐾 Adopt a pet first; the season tracks progress on your main pet.', event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = String(args[0] || 'view').toLowerCase();
    if (action === 'join') {
      if (pet.seasonId === season.id) {
        await reply(`🍂 ${pet.name} is already joined to ${season.name}.`, event.messageID);
        return;
      }
      pet.seasonId = season.id;
      pet.seasonProgress = 0;
      pet.seasonClaimed = false;
      pet.lastSeason = new Date();
      await save(pet);
      await reply(
        `🍂 **SEASON JOINED — ${season.emoji} ${season.name}**\n`
        + '· · · · · · ·\n'
        + `🎯 Challenge: ${season.challenge}\n`
        + `🐾 Tracking pet: ${pet.name}\n`
        + `📈 Progress: ${pet.seasonProgress}/2\n`
        + `💡 Complete the challenge, then \`!petseason claim\` for the reward.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (action === 'claim') {
      if (pet.seasonId !== season.id) {
        await reply(`🍂 ${pet.name} is not joined to ${season.name}. Use \`!petseason join\`.`, event.messageID);
        return;
      }
      if (pet.seasonClaimed) {
        await reply(`🍂 This season has already been claimed on ${pet.name}.`, event.messageID);
        return;
      }
      if (Number(pet.seasonProgress) < 2) {
        await reply(
          `🍂 ${season.name} needs 2 season actions before the claim (now ${pet.seasonProgress}/2).\n`
          + `🏠 Finish your season actions (check \`!petcare\` for your pet's status, \`!pethabitat\` for upgrades).\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const reward = 2500;
      await spend(userDoc, 0, 'pet:season_claim', { pet: pet.name, season: season.id });
      userDoc.coins = clamp((userDoc.coins || 0) + reward);
      pet.seasonClaimed = true;
      pet.lastSeason = new Date();
      await save(pet);
      await save(userDoc);
      await reply(
        `🏆 **SEASON CLAIMED — ${season.emoji} ${season.name}**\n`
        + '· · · · · · ·\n'
        + `🎯 Challenge: ${season.challenge}\n`
        + `💰 Reward: ${kc(reward)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🐾 ${pet.name} · progress ${pet.seasonProgress}/2\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await reply(
      `🍂 **SEASONAL EVENT — ${season.emoji} ${season.name}**\n`
      + '· · · · · · ·\n'
      + `🎯 Challenge: ${season.challenge}\n`
      + `🐾 Main pet: ${pet.name} · ${pet.seasonId === season.id ? 'joined' : 'not joined'}\n`
      + `📈 Progress: ${pet.seasonProgress}/2 · Claimed: ${pet.seasonClaimed ? 'yes' : 'no'}\n`
      + `💡 Join with \`!petseason join\`, then act, then \`!petseason claim\`.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'pethabitat',
  aliases: ['pethome'],
  category: 'pets',
  description: '🏡 Build and upgrade habitats that provide suitable living conditions and bonuses for eligible pets',
  usage: '!pethabitat [pet] [build|view]',
  hint: 'Build costs 1,000 × (next level + 1) K-Cash and raises habitat level by 1 up to 10. Each level adds +15 permanent power and better care conditions.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pethabitat', async () => {
    await react('🏡');
    const resolved = await resolvePetArgs(userDoc.uid, args, new Set(['build', 'view']));
    const pet = resolved.pet;
    if (!pet) {
      await reply('🐾 No pet to house. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = resolved.action || 'view';
    const level = Number(pet.habitatLevel) || 0;
    const bonus = level * 15;

    if (action === 'build') {
      if (level >= 10) {
        await reply(`🏡 ${pet.name}'s habitat is already at max level (10).`, event.messageID);
        return;
      }
      const cost = 1000 * (level + 1);
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(`💸 Habitat level ${level + 1} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      await spend(userDoc, cost, 'pet:habitat', { pet: pet.name, level: level + 1 });
      pet.habitatLevel = level + 1;
      pet.habitatBonus = bonus + 15;
      pet.lastHabitat = new Date();
      await save(pet);
      await reply(
        `🏡 **HABITAT UPGRADED — ${pet.emoji || '🐉'} ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `🏠 Level: ${level} → **${pet.habitatLevel}** · Bonus: +${num(pet.habitatBonus)} power\n`
        + `⚡ Power: ${num(effectivePower(pet))}\n`
        + `💸 Cost: ${kc(cost)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    await reply(
      `🏡 **HABITAT — ${pet.emoji || '🐉'} ${pet.name}** · CHAPTER 5: LOVE & BABY TITANS\n`
      + '· · · · · · ·\n'
      + `🏠 Level: **${level}/10** · Power bonus: +${num(bonus)}\n`
      + `⚡ Power: ${num(effectivePower(pet))}\n`
      + `🧼 Cleanliness: ${clamp(pet.cleanliness)}/100 · 😣 Stress: ${clamp(pet.stress)}/100\n`
      + `💡 Build with \`!pethabitat ${pet.name} build\` — next level costs ${kc(1000 * (level + 1))}.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petcollectionrank',
  aliases: ['collectionrank'],
  category: 'pets',
  description: '🏅 Rank players according to discovered species, rarity, evolution and collection achievements',
  usage: '!petcollectionrank',
  hint: 'Ranks owners by distinct species, highest rarity, evolved pets and total power using existing Pet rows. No separate collection database.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petcollectionrank', async () => {
    await react('🏅');
    if (!mongo.isReady()) {
      await reply('💾 The pet registry is offline.', event.messageID);
      return;
    }
    const pets = await Pet.find({ isDead: false });
    if (!pets.length) {
      await reply('🏅 No living pets in the city yet.', event.messageID);
      return;
    }

    const rarityRank = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4, mythic: 5, divine: 6 };
    const byOwner = new Map();
    for (const p of pets) {
      const uid = String(p.ownerUid);
      const entry = byOwner.get(uid) || { uid, pets: [], species: new Set(), bestRarity: 0, evolved: 0, power: 0, wins: 0 };
      entry.pets.push(p);
      entry.species.add(p.type || p.name);
      entry.bestRarity = Math.max(entry.bestRarity, rarityRank[p.rarity] || 0);
      if (p.form >= 1) entry.evolved += 1;
      entry.power += effectivePower(p);
      entry.wins += clamp(p.stats && p.stats.wins);
      byOwner.set(uid, entry);
    }

    const rows = [...byOwner.values()].map((e) => ({
      ...e,
      score: e.species.size * 100 + e.bestRarity * 500 + e.evolved * 250 + Math.floor(e.power / 10) + e.wins * 20,
    })).sort((a, b) => b.score - a.score);

    const top = rows.slice(0, 10).map((e, i) =>
      `${i + 1}. **${e.pets[0].ownerName || 'unknown'}** — ${e.pets.length} pets · ${e.species.size} species · best rarity ${'✦'.repeat(e.bestRarity)} · ${e.evolved} evolved · ★${num(e.score)}`
    );

    const myEntry = rows.find((e) => e.uid === String(userDoc.uid));
    const myRank = myEntry ? rows.indexOf(myEntry) + 1 : null;

    await reply(
      `🏅 **PET COLLECTION RANKING** — TOP 10\n`
      + '· · · · · · ·\n'
      + top.join('\n')
      + '\n· · · · · · ·\n'
      + (myEntry
        ? `👤 You: **#${myRank}** — ${myEntry.pets.length} pets · ${myEntry.species.size} species · best rarity ${'✦'.repeat(myEntry.bestRarity)} · ${myEntry.evolved} evolved · ★${num(myEntry.score)}\n`
        : '👤 You have no living pets in the collection.\n')
      + `📊 Score = species×100 + rarity×500 + evolved×250 + power÷10 + wins×20.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petbounty',
  aliases: ['petcontract'],
  category: 'pets',
  description: '🎯 Accept special NPC pet contracts involving specific monsters, challenges or boss encounters',
  usage: '!petbounty [board|accept <id>|claim]',
  hint: 'The board lists bounties on rare+ species. Accept one on a living pet, then fight or hunt so the pet has kills/recent battle, and claim for the reward. Each bounty is claimed once.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petbounty', async () => {
    await react('🎯');
    const pet = await mainPet(userDoc.uid);
    if (!pet) {
      await reply('🐾 You need a pet for a bounty. Adopt one with `!adopt`.', event.messageID);
      return;
    }
    ensurePetState(pet);

    const action = String(args[0] || 'board').toLowerCase();

    if (action === 'accept') {
      const id = String(args[1] || '').toLowerCase();
      const entry = bountyBoard().find((b) => b.id === id || b.target === id);
      if (!entry) {
        await reply(`🎯 Unknown bounty. Use \`!petbounty\` for the board.`, event.messageID);
        return;
      }
      if (pet.bountyId && !pet.bountyClaimed) {
        await reply(`🎯 ${pet.name} already has an open bounty (${pet.bountyTarget}). Claim or abandon it first.`, event.messageID);
        return;
      }
      pet.bountyId = entry.id;
      pet.bountyTarget = entry.label;
      pet.bountyReward = entry.reward;
      pet.bountyClaimed = false;
      pet.lastBounty = new Date();
      await save(pet);
      await reply(
        `🎯 **BOUNTY ACCEPTED — ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `🎯 Target: ${entry.emoji} ${entry.label} (${entry.rarity})\n`
        + `📋 ${entry.detail}\n`
        + `💰 Reward: ${kc(entry.reward)}\n`
        + `⚔️ Fight or hunt with ${pet.name} so it has kills/a recent battle, then \`!petbounty claim\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (action === 'claim') {
      if (!pet.bountyId || pet.bountyClaimed) {
        await reply(`🎯 ${pet.name} has no open bounty. Use \`!petbounty accept <id>\`.`, event.messageID);
        return;
      }
      const kills = clamp(pet.stats && pet.stats.kills);
      const last = pet.lastBattleAt ? new Date(pet.lastBattleAt).getTime() : 0;
      if (kills < 1 || (Date.now() - last) > 7 * 24 * 3600 * 1000) {
        await reply(
          `🎯 ${pet.name} needs at least one kill and a battle within 7 days to claim (${kills} kills, last battle ${last ? new Date(last).toLocaleDateString() : 'never'}).\n`
          + `⚔️ \`!petbattle <user>\` or \`!pethunt ${pet.name} rare\` first.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const reward = Number(pet.bountyReward) || 2500;
      await spend(userDoc, 0, 'pet:bounty_claim', { pet: pet.name, bounty: pet.bountyId });
      userDoc.coins = clamp((userDoc.coins || 0) + reward);
      pet.bountyClaimed = true;
      pet.lastBounty = new Date();
      await save(pet);
      await save(userDoc);
      await reply(
        `🏆 **BOUNTY CLAIMED — ${pet.name}**\n`
        + '· · · · · · ·\n'
        + `🎯 Target: ${pet.bountyTarget}\n`
        + `💰 Reward: ${kc(reward)} · 👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🩹 One bounty per pet until a new one is accepted.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const board = bountyBoard();
    await reply(
      `🎯 **PET BOUNTY BOARD**\n`
      + '· · · · · · ·\n'
      + board.map((b) => `${b.id} — ${b.emoji} ${b.label} (${b.rarity}) · ${kc(b.reward)}\n  ${b.detail}`).join('\n\n')
      + '\n· · · · · · ·\n'
      + `🐾 ${pet.name}: ${pet.bountyId && !pet.bountyClaimed ? `open bounty on ${pet.bountyTarget} (${kc(pet.bountyReward)})` : 'no open bounty'}\n`
      + `💡 Accept: \`!petbounty accept <id>\` · Claim: \`!petbounty claim\`\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

{
  name: 'petslot',
  aliases: ['petslots'],
  category: 'pets',
  description: '🏷️ View your pet slots and buy more (3 free, up to 10 total)',
  usage: '!petslot | !petslot buy',
  hint: 'Every hunter starts with 3 free pet slots. Buy slots 4 through 10 with `!petslot buy`. Prices escalate with each slot.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petslot', async () => {
    await react('🏷️');
    const action = String(args[0] || '').toLowerCase();
    const limit = petSlotLimit(userDoc);
    const owned = await Pet.countDocuments({ ownerUid: String(userDoc.uid), isDead: false });

    if (action === 'buy') {
      if (limit >= MAX_PET_SLOTS) {
        await reply(
          `🚫 You already have the maximum ${MAX_PET_SLOTS} pet slots.\n`
          + `💡 Release a pet with \`!petrelease <name>\` to make room.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const cost = nextPetSlotCost(userDoc);
      if (cost == null) {
        await reply(`🚫 No more pet slots can be bought. Limit is ${MAX_PET_SLOTS}.`, event.messageID);
        return;
      }
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `💸 Pet slot ${limit + 1} costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}.\n`
          + `📖 Short ${kc(cost - (userDoc.coins || 0))}. Come back with it.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      await spend(userDoc, cost, 'pet:slot_buy', { from: limit, to: limit + 1 });
      userDoc.petSlots = limit + 1;
      await save(userDoc);
      await reply(
        `🏷️ **PET SLOT BOUGHT**\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)}\n`
        + `📦 Slots: ${limit} → ${limit + 1} / ${MAX_PET_SLOTS}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    // ── view slots ──
    const nextCost = nextPetSlotCost(userDoc);
    const lines = [
      `🏷️ **PET SLOTS** · ${owned} / ${limit} used`,
      `🆓 Free slots: ${FREE_PET_SLOTS}`,
      `💰 Purchased: ${Math.max(0, limit - FREE_PET_SLOTS)} / ${MAX_PET_SLOTS - FREE_PET_SLOTS}`,
    ];
    if (nextCost == null) {
      lines.push('🔒 Maximum slots reached — no more can be bought.');
    } else {
      lines.push(`💸 Next slot (${limit + 1}): ${kc(nextCost)}`);
      lines.push(`💡 Buy with \`!petslot buy\``);
    }
    lines.push(`📖 ${story()}`);
    await reply(lines.join('\n'), event.messageID);
  }),
},

{
  name: 'petreplay',
  aliases: ['battle replay'],
  category: 'pets',
  description: '📜 Review recorded pet battles, including turn-by-turn actions, skill usage and battle outcomes',
  usage: '!petreplay [name]',
  hint: 'Shows the last 10 recorded battle logs for a pet, newest first. Battles are recorded automatically by `!petbattle`, `!pethunt` and sparring.',
  cooldown: 15,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'petreplay', async () => {
    await react('📜');
    const pet = await getPet(userDoc.uid, args);
    if (!pet) {
      await reply('🐾 No pet with a replay. Fight or hunt one first.', event.messageID);
      return;
    }
    if (Array.isArray(pet)) {
      await reply(ambiguousPetList(pet, args.join(' ')), event.messageID);
      return;
    }
    ensurePetState(pet);

    const log = petReplay(pet);
    if (!log.length) {
      await reply(
        `📜 No recorded battles for ${pet.name} yet.\n`
        + `⚔️ Fight with \`!petbattle <user>\` or hunt with \`!pethunt ${pet.name}\`.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    const lines = log.map((entry, i) => {
      const text = String(entry).trim();
      return `**${i + 1}.** ${text.split('\n').slice(0, 6).join('\n')}${text.split('\n').length > 6 ? '\n…' : ''}`;
    });

    await reply(
      `📜 **BATTLE REPLAY — ${pet.emoji || '🐉'} ${pet.name}**\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n\n')}\n`
      + '\n· · · · · · ·\n'
      + `🧠 Mastery: ${pet.mastery}/100 · 🏅 Milestones: ${(pet.milestones || []).length} · 🧬 Fusion: ${pet.fusionOf || 'none'}\n`
      + `💡 Newest first. Fights are capped at the last 20 entries.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
},

];