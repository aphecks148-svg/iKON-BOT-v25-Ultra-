'use strict';

/**
 * MODULE 7 — STREET LIFE (38 commands)
 *
 * iKON-BOT v2 Ultra. The crime half of iKON City. This module is deliberately
 * a coin sink: cars run to a million, guns to three hundred thousand, and fuel
 * and repairs never stop. Missions pay a tenth of what a car costs, so the
 * loop is "grind missions, lose most of it to the garage" and that is the point.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 * `reply` and `react` are already bound to the current thread, so a command
 * never calls api.sendMessage directly. Car cards go out through
 * `reply({ attachment })`.
 *
 * Every handler is async and internally wrapped in try/catch so a failure is
 * reported to the user instead of escaping into the engine.
 */

const User = require('../models/User');
async function mainPet(uid) {
  if (!mongo.isReady()) return null;
  const filter = { ownerUid: String(uid), isDead: false };
  const equipped = await Pet.findOne({ ...filter, equipped: true }).sort({ basePower: -1, level: -1 });
  if (equipped) return equipped;
  const pets = await Pet.find(filter).sort({ basePower: -1, level: -1 });
  return pets[0] || null;
}
const Economy = require('../models/Economy');
const Inventory = require('../models/Inventory');
const Pet = require('../models/Pet');
const Group = require('../models/Group');
const Kingdom = require('../models/Kingdom');
const cache = require('../bot/cache');
const cooldown = require('../bot/cooldown');
const mongo = require('../bot/mongo');
const canvasKit = require('../bot/canvas');
// The same real-name resolution the cards use, so a text list and a card cannot
// disagree about who somebody is.
const cards = require('../bot/cards');
const { fmt } = require('../bot/helpers');
const permissions = require('../bot/permissions');
const userTarget = require('../bot/target');
const rarity = require('../bot/content');
const { k } = require('../bot/content');
const { BUSINESSES, BIZ_UPGRADES, bizIncome } = require('./bizdata');

const CASH = 'K-Cash';
const ULTRA = 'iKON-BOT v2 Ultra';

/** Active gtarace competition lobbies, keyed by threadID. */
const gtaraceLobbies = new Map();

// ───────────────────────────────────────────────────────────
// THE GARAGE — 13 cars, plus the one nobody should own
// ───────────────────────────────────────────────────────────

/**
 * THE GARAGE — 22 cars, cheapest to fastest.
 *
 * `level` is a hard gate. `prime: true` marks the one car that is not for sale:
 * the old list took `CARS[CARS.length - 1]` as the prime, so appending any car
 * would have promoted a normal car to legendary status and printed a sales pitch
 * for it. The flag replaces that assumption.
 */
const CARS = [
  { id: 'kestrel', name: 'Kestrel', rarity: 'common', level: 1, price: k(8000), power: 90, color: '#9aa0b5' },
  { id: 'hatchback', name: 'Rust Hatchback', rarity: 'common', level: 1, price: k(12000), power: 110, color: '#c0c6d4' },
  { id: 'sultanrs', name: 'Sultan RS', rarity: 'common', level: 3, price: k(18000), power: 140, color: '#9aa0b5' },
  { id: 'coupe', name: 'Night Coupe', rarity: 'common', level: 4, price: k(24000), power: 165, color: '#011627' },
  { id: 'adder', name: 'Adder', rarity: 'uncommon', level: 6, price: k(32000), power: 200, color: '#c0c6d4' },
  { id: 't20', name: 'T20', rarity: 'uncommon', level: 8, price: k(45000), power: 240, color: '#2ec4b6' },
  { id: 'zentorno', name: 'Zentorno', rarity: 'uncommon', level: 10, price: k(60000), power: 285, color: '#ff9f1c' },
  { id: 'comet', name: 'Comet Tribute', rarity: 'uncommon', level: 12, price: k(78000), power: 330, color: '#7b2cbf' },
  { id: 'x80', name: 'X80', rarity: 'rare', level: 15, price: k(95000), power: 380, color: '#e71d36' },
  { id: 'osiris', name: 'Osiris', rarity: 'rare', level: 18, price: k(120000), power: 430, color: '#011627' },
  { id: 'entityxf', name: 'Entity XF', rarity: 'rare', level: 21, price: k(150000), power: 480, color: '#7b2cbf' },
  { id: 'turismor', name: 'Turismo R', rarity: 'rare', level: 24, price: k(185000), power: 535, color: '#00d4ff' },
  { id: 'bulletgt', name: 'Bullet GT', rarity: 'epic', level: 28, price: k(230000), power: 600, color: '#ffd60a' },
  { id: 'cheetah', name: 'Cheetah', rarity: 'epic', level: 32, price: k(290000), power: 670, color: '#06d6a0' },
  { id: 'infernus', name: 'Infernus', rarity: 'epic', level: 36, price: k(360000), power: 745, color: '#ef233c' },
  { id: 'penetrator', name: 'Penetrator', rarity: 'epic', level: 40, price: k(440000), power: 820, color: '#b14bff' },
  { id: 'autarch', name: 'Autarch', rarity: 'legendary', level: 46, price: k(560000), power: 930, color: '#00d4ff' },
  { id: 'dignitas', name: 'Dignitas RS', rarity: 'legendary', level: 52, price: k(720000), power: 1050, color: '#ffd60a' },
  { id: 'deus', name: 'Deus Vayanem', rarity: 'legendary', level: 58, price: k(900000), power: 1180, color: '#ef233c' },
  { id: 'halftrack', name: 'Halftrack', rarity: 'mythic', level: 66, price: k(1200000), power: 1360, color: '#7b2cbf' },
  { id: 'kairoz', name: 'Kairoz Phantom', rarity: 'mythic', level: 74, price: k(1500000), power: 1550, color: '#00d4ff' },
  { id: 'phantomprime', name: 'iKON Phantom Prime', rarity: 'divine', level: 100, prime: true, price: k(2500000), power: 2600, color: '#b14bff' },
];

const CAR_BY_ID = new Map(CARS.map((c) => [c.id, c]));
const CAR_BY_NAME = new Map(CARS.map((c) => [c.name.toLowerCase(), c]));

/**
 * Tolerate "zentorno", "Zentorno", "phantom" and "phantom prime".
 *
 * People type the word they remember, not the row in the table: an id, a name,
 * a two-word name typed as two arguments, or the first few letters of either.
 * All of those are the same car, and a command that only accepts one spelling of
 * it answers "No such car" to somebody standing in front of the garage.
 *
 * A whole word list, not just the first argument: `!gtabuycar Kairoz Phantom` is
 * two tokens and the second one is part of the name.
 *
 * @param {string|string[]} ref one word, or every word of the argument
 * @returns {object|null} the car, or null when nothing matches
 */
function findCar(ref) {
  const raw = Array.isArray(ref) ? ref.join(' ') : String(ref == null ? '' : ref);
  const q = raw.toLowerCase().trim().replace(/\s+/g, ' ');
  if (!q) return null;
  if (CAR_BY_ID.has(q)) return CAR_BY_ID.get(q);
  if (CAR_BY_NAME.has(q)) return CAR_BY_NAME.get(q);
  const flat = q.replace(/[^a-z0-9]/g, '');
  if (!flat) return null;
  for (const c of CARS) {
    if (c.id === flat) return c;
    if (c.name.toLowerCase().replace(/[^a-z0-9]/g, '') === flat) return c;
  }
  // Prefix pass, four characters minimum for the same reason the dex has one:
  // two characters are every car in the garage at once.
  if (flat.length >= 4) {
    for (const c of CARS) {
      if (c.id.startsWith(flat)) return c;
      if (c.name.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(flat)) return c;
    }
  }
  return null;
}

// ───────────────────────────────────────────────────────────
// THE ARMOURY
// ───────────────────────────────────────────────────────────

/**
 * THE ARMOURY — 22 weapons, cheapest to deadliest.
 *
 * Same shape as the garage: `level` gates the expensive end, `rarity` is stated
 * rather than derived from row order, and prices are read 10x through k().
 */
const WEAPONS = [
  { id: 'fists', name: 'Bare Knuckles', rarity: 'common', level: 1, price: k(500), dmg: 25, ammo: 0 },
  { id: 'bat', name: 'Alley Bat', rarity: 'common', level: 1, price: k(1500), dmg: 40, ammo: 0 },
  { id: 'pistol', name: 'Pistol', rarity: 'common', level: 3, price: k(5000), dmg: 65, ammo: 12 },
  { id: 'machete', name: 'Machete', rarity: 'common', level: 5, price: k(9000), dmg: 95, ammo: 0 },
  { id: 'smg', name: 'SMG', rarity: 'common', level: 8, price: k(14000), dmg: 130, ammo: 30 },
  { id: 'revolver', name: 'Heavy Revolver', rarity: 'uncommon', level: 11, price: k(20000), dmg: 175, ammo: 6 },
  { id: 'ak47', name: 'AK47', rarity: 'uncommon', level: 14, price: k(28000), dmg: 230, ammo: 30 },
  { id: 'shotgun', name: 'Shotgun', rarity: 'uncommon', level: 17, price: k(36000), dmg: 300, ammo: 8 },
  { id: 'crossbow', name: 'Heavy Crossbow', rarity: 'uncommon', level: 20, price: k(45000), dmg: 380, ammo: 1 },
  { id: 'sniper', name: 'Sniper', rarity: 'rare', level: 24, price: k(58000), dmg: 480, ammo: 5 },
  { id: 'm240', name: 'M240', rarity: 'rare', level: 28, price: k(72000), dmg: 560, ammo: 100 },
  { id: 'flare', name: 'Flare Launcher', rarity: 'rare', level: 32, price: k(88000), dmg: 640, ammo: 4 },
  { id: 'rpg', name: 'RPG', rarity: 'rare', level: 36, price: k(105000), dmg: 780, ammo: 2 },
  { id: 'tesla', name: 'Tesla Coil', rarity: 'epic', level: 41, price: k(135000), dmg: 940, ammo: 6 },
  { id: 'gatling', name: 'Gatling Array', rarity: 'epic', level: 46, price: k(170000), dmg: 1100, ammo: 300 },
  { id: 'plasma', name: 'Plasma Projector', rarity: 'epic', level: 51, price: k(210000), dmg: 1300, ammo: 15 },
  { id: 'minigun', name: 'Minigun', rarity: 'epic', level: 56, price: k(260000), dmg: 1500, ammo: 200 },
  { id: 'railgun', name: 'Railgun', rarity: 'legendary', level: 63, price: k(340000), dmg: 1900, ammo: 1 },
  { id: 'antimatter', name: 'Anti-Matter Repeater', rarity: 'legendary', level: 70, price: k(450000), dmg: 2400, ammo: 8 },
  { id: 'singularity', name: 'Singularity Launcher', rarity: 'mythic', level: 78, price: k(600000), dmg: 3000, ammo: 3 },
  { id: 'voidcannon', name: 'Void Cannon', rarity: 'mythic', level: 86, price: k(800000), dmg: 3800, ammo: 2 },
  { id: 'worldender', name: 'Worldender', rarity: 'divine', level: 100, price: k(2000000), dmg: 6500, ammo: 1 },
];

const WEAPON_BY_ID = new Map(WEAPONS.map((w) => [w.id, w]));
const WEAPON_BY_NAME = new Map(WEAPONS.map((w) => [w.name.toLowerCase(), w]));

function findWeapon(ref) {
  const q = String(ref || '').toLowerCase().trim();
  if (!q) return null;
  if (WEAPON_BY_ID.has(q)) return WEAPON_BY_ID.get(q);
  if (WEAPON_BY_NAME.has(q)) return WEAPON_BY_NAME.get(q);
  const flat = q.replace(/[^a-z0-9]/g, '');
  for (const w of WEAPONS) {
    if (w.id === flat || w.name.toLowerCase().replace(/[^a-z0-9]/g, '') === flat) return w;
  }
  return null;
}

// ───────────────────────────────────────────────────────────
// MISSIONS
// ───────────────────────────────────────────────────────────

const MISSIONS = [
  // Twenty contracts, cheapest to worst. Risk rises with the payout, and the
  // wanted level rises with it — a five-star job pays enough to matter and
  // gets you noticed enough to matter.
  {
    id: 'newscart', name: 'News Cart Run', rarity: 'common', level: 1, risk: 0.10, reward: [k(800), k(2400)], wanted: 0,
    steps: ['Pushing the cart...', 'Half the papers are still wet...', 'Home before the block turns...'],
  },
  {
    id: 'dougrun', name: 'Courier Run', rarity: 'common', level: 2, risk: 0.15, reward: [k(1600), k(4000)], wanted: 0,
    steps: ['Package in the satchel...', 'Taking the long way...', 'Delivered, unsealed, unbothered...'],
  },
  {
    id: 'washes', name: 'Laundry Detour', rarity: 'common', level: 3, risk: 0.12, reward: [k(1200), k(3600)], wanted: 0,
    steps: ['Bagging the evidence...', 'Somebody is watching the laundromat...', 'Everything back in the bags...'],
  },
  {
    id: 'towing', name: 'Late Night Tow', rarity: 'common', level: 4, risk: 0.20, reward: [k(2400), k(5600)], wanted: 1,
    steps: ['Hooking it up...', 'It is lighter than it looks...', 'Dropped at the impound...'],
  },
  {
    id: 'parkedin', name: 'Parking Job', rarity: 'common', level: 5, risk: 0.18, reward: [k(3000), k(6400)], wanted: 1,
    steps: ['Circling the block...', 'Somebody else wants this space...', 'Reverse, park, leave...'],
  },
  {
    id: 'errands', name: 'Cross-Town Errands', rarity: 'common', level: 6, risk: 0.15, reward: [k(3600), k(7200)], wanted: 1,
    steps: ['Nine stops...', 'Six of them are on the wrong side...', 'Nobody opened the last one...'],
  },
  {
    id: 'drugrun', name: 'Drug Run', rarity: 'uncommon', level: 8, risk: 0.30, reward: [k(3000), k(8000)], wanted: 1,
    steps: ['Driving to the drop...', 'Handing over the package...', 'Running the checkpoints...'],
  },
  {
    id: 'carsteal', name: 'Car Steal', rarity: 'uncommon', level: 10, risk: 0.35, reward: [k(4000), k(11000)], wanted: 1,
    steps: ['Breaking into the lock...', 'Ignition. Go...', 'Losing the tail...'],
  },
  {
    id: 'protection', name: 'Protection Detail', rarity: 'uncommon', level: 12, risk: 0.28, reward: [k(6000), k(14000)], wanted: 1,
    steps: ['Outside the door...', 'Nobody came...', 'Paid anyway...'],
  },
  {
    id: 'smuggle', name: 'Dock Smuggle', rarity: 'uncommon', level: 14, risk: 0.38, reward: [k(8000), k(18000)], wanted: 2,
    steps: ['Counting the crates...', 'One crate is humming...', 'Off the pier before the fog...'],
  },
  {
    id: 'streetrace', name: 'Street Race', rarity: 'uncommon', level: 16, risk: 0.40, reward: [k(5000), k(16000)], wanted: 1,
    steps: ['Engine screaming...', 'Third corner...', 'Crossing the line...'],
  },
  {
    id: 'forgery', name: 'Forgery Job', rarity: 'uncommon', level: 18, risk: 0.33, reward: [k(10000), k(22000)], wanted: 2,
    steps: ['The stamp is wrong...', 'Nobody has noticed the stamp is wrong...', 'Filed under plausible...'],
  },
  {
    id: 'bankjob', name: 'Bank Job', rarity: 'rare', level: 22, risk: 0.45, reward: [k(6000), k(14000)], wanted: 2,
    steps: ['Casing the bank...', 'Inside. Counting seconds...', 'Out through the alley...'],
  },
  {
    id: 'hitman', name: 'Hitman Contract', rarity: 'rare', level: 26, risk: 0.55, reward: [k(8000), k(18000)], wanted: 3,
    steps: ['Following the target...', 'The shot...', 'Getting off the street...'],
  },
  {
    id: 'hostage', name: 'Hostage Negotiation', rarity: 'rare', level: 30, risk: 0.50, reward: [k(16000), k(36000)], wanted: 3,
    steps: ['Talking them down...', 'They want something...', 'Nobody was supposed to pay that...'],
  },
  {
    id: 'turfwar', name: 'Turf War', rarity: 'rare', level: 34, risk: 0.58, reward: [k(20000), k(44000)], wanted: 3,
    steps: ['Marking the line...', 'They marked it back...', 'Holding what is left...'],
  },
  {
    id: 'heistprep', name: 'Vault Prep', rarity: 'epic', level: 40, risk: 0.42, reward: [k(28000), k(60000)], wanted: 4,
    steps: ['Reading the plans...', 'The plans are wrong...', 'Redrawing them in the car...'],
  },
  {
    id: 'cartel', name: 'Cartel Negotiation', rarity: 'epic', level: 48, risk: 0.62, reward: [k(40000), k(90000)], wanted: 4,
    steps: ['Sitting down...', 'Nobody speaks for a long time...', 'Leaving with more than expected...'],
  },
  {
    id: 'warlord', name: 'Warlord Summons', rarity: 'epic', level: 56, risk: 0.66, reward: [k(60000), k(140000)], wanted: 5,
    steps: ['Waiting in the cold...', 'A car that has not been seen in years...', 'Terms are non-negotiable...'],
  },
  {
    id: 'citywide', name: 'City-Wide Sweep', rarity: 'mythic', level: 66, risk: 0.70, reward: [k(100000), k(240000)], wanted: 5,
    steps: ['Every camera, one at a time...', 'The city is looking the other way...', 'Gone by morning...'],
  },
  // ── Ten high-payment contracts: easy, medium, hard ──────────────────
  // Huge payouts, real wanted levels. Easy is low risk but a fat payday;
  // medium is the middle; hard is a true gamble worth the stars.
  { id: 'portrun', name: 'Port Run', rarity: 'rare', level: 40, risk: 0.30, reward: [k(150000), k(300000)], wanted: 2,
    steps: ['Loading the containers...', 'Clearing the dock gate...', 'Out before the tide...'] },
  { id: 'freight', name: 'Freight Interception', rarity: 'rare', level: 45, risk: 0.40, reward: [k(200000), k(400000)], wanted: 3,
    steps: ['Following the truck...', 'Cutting it off...', 'Loading the whole lot...'] },
  { id: 'vanguard', name: 'Vanguard Heist', rarity: 'epic', level: 55, risk: 0.55, reward: [k(400000), k(800000)], wanted: 4,
    steps: ['Casing the compound...', 'The guard shift...', 'Through the main gate...'] },
  { id: 'skyline', name: 'Skyline Job', rarity: 'epic', level: 60, risk: 0.60, reward: [k(500000), k(1000000)], wanted: 4,
    steps: ['Rooftop entry...', 'The vault on top...', 'Down in the helicopter...'] },
  { id: 'bunker', name: 'Bunker Sweep', rarity: 'mythic', level: 70, risk: 0.70, reward: [k(800000), k(1600000)], wanted: 5,
    steps: ['Finding the bunker...', 'Opening it from inside...', 'Taking everything...'] },
  { id: 'metropolis', name: 'Metropolis Takeover', rarity: 'divine', level: 90, risk: 0.80, reward: [k(2000000), k(4000000)], wanted: 5,
    steps: ['Buying the whole district...', 'The Klerks move in...', 'Every vault, every night...'] },
  { id: 'easy1', name: 'Quick Pickup', rarity: 'common', level: 15, risk: 0.15, reward: [k(50000), k(120000)], wanted: 1,
    steps: ['Grab the package...', 'Keep your head down...', 'Deliver clean...'] },
  { id: 'easy2', name: 'Wallet Snatch', rarity: 'common', level: 20, risk: 0.20, reward: [k(80000), k(180000)], wanted: 1,
    steps: ['Spot the mark...', 'The grab...', 'Walk off smooth...'] },
  { id: 'med1', name: 'Cargo Heist', rarity: 'uncommon', level: 35, risk: 0.45, reward: [k(300000), k(600000)], wanted: 3,
    steps: ['Casing the truck...', 'Cutting the locks...', 'Off the back...'] },
  { id: 'med2', name: 'Vault Raid', rarity: 'rare', level: 50, risk: 0.65, reward: [k(600000), k(1200000)], wanted: 5,
    steps: ['The alarm code...', 'The vault door...', 'Out the service tunnel...'] },
];

const HARD_MISSION = {
  id: 'coup', name: 'The Vault Coup', risk: 0.60, reward: [k(36000), k(48000)], wanted: 5,
  steps: ['Cutting the power...', 'Inside the vault...', 'The alarm. All of it...', 'Running.'],
};

const CRIME_LORE = [
  'The vault district counts its money twice a day. So does everyone else.',
  'A Klerk courier saw nothing. A Klerk courier is never asked.',
  'The neon signs flicker in a pattern that means nothing. Probably.',
  'Somebody left a crate of K-Cash on the corner. Nobody moves it.',
  'The factory siren goes unanswered again. That is not your problem.',
  'Rain taps the academy roof like it wants in.',
  'The house always smiles. That is the warning.',
];

const COLORS = [
  { name: 'Midnight', hex: '#011627' }, { name: 'Blood', hex: '#ef233c' },
  { name: 'Gold', hex: '#ffd60a' }, { name: 'Neon Cyan', hex: '#00d4ff' },
  { name: 'Violet', hex: '#b14bff' }, { name: 'Mint', hex: '#06d6a0' },
  { name: 'Ash', hex: '#9aa0b5' }, { name: 'Amber', hex: '#ff9f1c' },
  { name: 'Bone', hex: '#e8e3d3' }, { name: 'Rust', hex: '#a34a1f' },
  { name: 'Deep Sea', hex: '#0b3954' }, { name: 'Toxic', hex: '#7cb518' },
  { name: 'Hot Magenta', hex: '#ff2e88' }, { name: 'Ultraviolet', hex: '#5f0f87' },
  { name: 'Cobalt', hex: '#0047ab' }, { name: 'Ember', hex: '#e85d04' },
  { name: 'Frost', hex: '#a9d6e5' }, { name: 'Chrome', hex: '#d1d5db' },
  { name: 'Obsidian', hex: '#1b1b1f' }, { name: 'Sulphur', hex: '#f5e663' },
  { name: 'Plum', hex: '#6d466b' }, { name: 'Signal Orange', hex: '#fb8500' },
];

// ───────────────────────────────────────────────────────────
// HELPERS
// ───────────────────────────────────────────────────────────

/** Run a handler with a user-facing safety net. */
async function guard(reply, messageID, label, fn) {
  try {
    await fn();
  } catch (err) {
    await reply(`⚠️ \`${label}\` failed: ${err.message}`, messageID);
  }
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const story = () => pick(CRIME_LORE);

// ───────────────────────────────────────────────────────────
// KINGDOM CONSTANTS AND LOOKUPS
//
// These used to live in cmds_3.js. When the kingdom commands were folded into
// this module, the commands moved and the helpers did not, so every kingdom
// command died with `kingdomOf is not defined`. They live here now, with the
// constants they need, and the copy in cmds_3 is gone rather than kept in two
// places that can drift.
// ───────────────────────────────────────────────────────────

const MAX_MEMBERS = 20;    // a kingdom is a chat, not a server
const KNIGHT_DONATION = 1000; // lifetime donations that make a knight
const XP_PER_LEVEL = 1000;
const FOUND_COST = 1000;   // to found: paid into the new treasury
const WAR_COOLDOWN = 60 * 60 * 1000; // one war an hour, per kingdom
const WAR_MIN = 100;       // ...but never less than this
const WAR_STAKE = 2000;    // each side wagers up to this much

const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Find a kingdom by exact name, case-insensitive. */
async function kingdomOf(name) {
  if (!name || !mongo.isReady()) return null;
  return Kingdom.findOne({ name: new RegExp(`^${reEsc(String(name).trim())}$`, 'i') }).catch(() => null);
}

/** The kingdom this hunter belongs to, if it still exists. */
async function myKingdom(userDoc) {
  if (!userDoc.kingdom) return null;
  return kingdomOf(userDoc.kingdom);
}

/** A member row by uid. */
function memberRow(kingdom, uid) {
  return (kingdom.members || []).find((m) => String(m.uid) === String(uid)) || null;
}

/** Level from xp — never stored, so it can never disagree. */
function levelOf(kingdom) {
  return Math.floor(clamp(kingdom.xp) / XP_PER_LEVEL) + 1;
}

/** Rank from donations and the crown. Derived, never stored. */
function rankOf(member, uid, leaderUid) {
  if (String(uid) === String(leaderUid)) return '👑 monarch';
  return clamp(member && member.donated) >= KNIGHT_DONATION ? '⚔️ knight' : '🌾 peasant';
}

/** Add xp and report whether the kingdom levelled up. */
async function addXp(kingdom, amount) {
  const before = levelOf(kingdom);
  kingdom.xp = clamp(kingdom.xp) + clamp(amount);
  await save(kingdom);
  return levelOf(kingdom) > before;
}

/** Resolve a tagged member of this chat into a User document. */
async function resolvePerson(args, event, api) {
  if (!args.length) return null;
  const { target, consumed } = await userTarget.resolveArgs(args, event, api, { doc: true, max: 3 });
  return target ? { person: target, consumed } : null;
}

/** A progress bar, the same shape the rest of the bot draws. */
function meter(pct, label) {
  const filled = Math.max(0, Math.min(10, Math.round(clamp(pct) / 10)));
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  return `${label}\n\`${bar}\` ${Math.max(0, Math.min(100, Math.round(clamp(pct))))}%`;
}

/** The card every kingdom command shares: name, crown, size, treasury. */
function cardLines(k) {
  const lvl = levelOf(k);
  const next = lvl * XP_PER_LEVEL;
  return [
    `👑 **${k.name}** ${k.emoji || '🏰'}`,
    '· · · · · · ·',
    `👑 Monarch: ${k.leaderName || 'unknown'}`,
    `👥 Members: ${num((k.members || []).length)}/${num(MAX_MEMBERS)}`,
    `💰 Treasury: ${kc(k.treasury)}`,
    `⭐ Level ${lvl} — ${num(clamp(k.xp))}/${num(next)} xp`,
    `🚪 ${k.open ? 'Open — anyone may join' : 'Closed — invite only'}`,
  ];
}

const XP_FOR_LEVEL = (level) => level * 500;
const stars = (n) => '★'.repeat(clamp(n)) + '☆'.repeat(Math.max(0, 5 - clamp(n)));

/**
 * The GTA record, backfilled field by field.
 *
 * Backfilling per field matters here more than usual: `cars` and `weapons` are
 * arrays that mongoose hands back as real arrays, but a document saved before
 * this module has no `gta` at all, and a partially written one is missing
 * individual numbers. `undefined + 1` would be NaN and would then persist into
 * every level calculation.
 */
function g(userDoc) {
  if (!userDoc.gta || typeof userDoc.gta !== 'object') userDoc.gta = {};
  const t = userDoc.gta;
  for (const f of [
    'level', 'xp', 'money', 'spent', 'wanted', 'racesWon', 'racesLost', 'pvpWins', 'pvpLosses',
    'missions', 'busts',
  ]) {
    if (!Number.isFinite(t[f])) t[f] = f === 'level' ? 1 : 0;
  }
  t.wanted = Math.max(0, Math.min(5, clamp(t.wanted)));
  if (!Array.isArray(t.cars)) t.cars = [];
  if (!Array.isArray(t.weapons)) t.weapons = [];
  if (typeof t.started !== 'boolean') t.started = false;
  if (typeof t.activeCar !== 'string') t.activeCar = '';
  if (typeof t.activeWeapon !== 'string') t.activeWeapon = '';
  if (typeof t.cartel !== 'string') t.cartel = '';
  return t;
}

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

/** Take coins. Returns { ok } or { ok:false, reason } so callers can reply. */
async function spend(userDoc, amount, action, metadata = {}) {
  const cost = clamp(amount);
  if (cost <= 0) return { ok: true };
  if ((userDoc.coins || 0) < cost) {
    return { ok: false, reason: `💸 **Not enough.** You need ${kc(cost)} and you have ${kc(userDoc.coins)}.` };
  }
  userDoc.coins = clamp(userDoc.coins - cost);
  g(userDoc).spent += cost;
  await save(userDoc);
  await ledger(userDoc.uid, action, -cost, userDoc.coins, metadata);
  return { ok: true };
}

/** Pay out. Returns { ok } or { ok:false, reason } when broke. */
async function earn(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return { ok: true };
  userDoc.coins = clamp((userDoc.coins || 0) + gain);
  await save(userDoc);
  await ledger(userDoc.uid, action, gain, userDoc.coins, metadata);
  return { ok: true };
}

/** Take coins and report what was paid, so kingdom commands can say `paid.took`. */
async function fee(userDoc, amount, action, metadata = {}) {
  const cost = clamp(amount);
  if (cost <= 0) return { ok: true, took: 0 };
  if ((userDoc.coins || 0) < cost) {
    return { ok: false, reason: `💸 **Not enough.** You need ${kc(cost)} and you have ${kc(userDoc.coins)}.` };
  }
  userDoc.coins = clamp(userDoc.coins - cost);
  g(userDoc).spent += cost;
  await save(userDoc);
  await ledger(userDoc.uid, action, -cost, userDoc.coins, metadata);
  return { ok: true, took: cost };
}

/** Bank winnings into the GTA purse as well as the wallet. */
async function bank(userDoc, amount) {
  const t = g(userDoc);
  t.money = clamp(t.money) + clamp(amount);
  await save(userDoc);
}

/** Spend GTA money (gta purse) instead of K-Cash wallet. */
async function spendGta(userDoc, amount, action, metadata = {}) {
  const t = g(userDoc);
  const cost = clamp(amount);
  if (cost <= 0) return { ok: true };
  if ((t.money || 0) < cost) {
    return { ok: false, reason: `💸 **Not enough GTA cash.** You need ${kc(cost)} and you have ${kc(t.money)}.` };
  }
  t.money = clamp(t.money - cost);
  await save(userDoc);
  await ledger(userDoc.uid, action, -cost, t.money, metadata);
  return { ok: true };
}

/** How much fuel a car-using GTA command burns: 1 per command, 3 per mission/race. */
const FUEL_PER_CMD = 1;

/**
 * Drain fuel from the ACTIVE car and, when it hits 0, refuse the command with a
 * fuel message. Also bumps the fuelDrainCount so the caller can schedule a
 * repair every 3 missions or expiry checks every 3 car commands.
 *
 * Returns { ok, reason?, drained? }. Caller should reply(reason) and return when
 * !ok.
 */
function drainFuel(userDoc, kind = 'cmd') {
  const t = g(userDoc);
  const rec = ownedCar(userDoc);
  if (!rec) return { ok: false, reason: '🔑 No active car.' };
  if (rec.crashed) return { ok: false, reason: '💥 That car is on a lift. `!gtarepair` first.' };
  const amount = kind === 'mission' || kind === 'race' ? 3 : FUEL_PER_CMD;
  if (clamp(rec.fuel) < amount) {
    return { ok: false, reason: `⛽ The ${baseName(rec)} is out of fuel (${num(clamp(rec.fuel))}%). \`!gtafuel\` to fill up.` };
  }
  rec.fuel = clamp(rec.fuel) - amount;
  t.fuelDrainCount = clamp(t.fuelDrainCount) + 1;
  if (rec.fuel <= 0) {
    rec.fuel = 0;
    t.fuelExhausted = true;
  }
  return { ok: true, drained: amount, fuel: rec.fuel };
}

/** After every 3 missions the player should repair the car; after 3 car commands
 * a nitro/tune expiry or repair check fires. Returns a message when a repair or
 * expiry is due, else null. */
function autoRepairCheck(userDoc) {
  const t = g(userDoc);
  const rec = ownedCar(userDoc);
  if (!rec) return null;
  const missions = clamp(t.missions) || 0;
  // Every 3rd mission: offer repair if crashed or low fuel.
  if (missions > 0 && missions % 3 === 0) {
    if (rec.crashed || clamp(rec.fuel) < 50) {
      return `🔧 Every 3 missions: \`!gtarepair\` if crashed, \`!gtafuel\` to top up. (${baseName(rec)})`;
    }
  }
  return null;
}

function baseName(rec) {
  const base = CAR_BY_ID.get(rec.id);
  return base ? base.name : rec.id;
}

/**
 * Nitro and tune expire after every 3 car missions or races. Call after a car
 * mission/race; returns an array of messages for whatever expired, or [].
 */
function expireNitroTune(userDoc) {
  const t = g(userDoc);
  const rec = ownedCar(userDoc);
  if (!rec) return [];
  t.carUseCount = clamp(t.carUseCount || 0) + 1;
  if ((t.carUseCount || 0) % 3 !== 0) return [];
  const out = [];
  if (rec.nitro) { rec.nitro = false; out.push(`💨 Nitro on ${baseName(rec)} expired (used 3 car runs).`); }
  if (rec.tuned) { rec.tuned = false; out.push(`🔧 Tuning on ${baseName(rec)} expired (used 3 car runs).`); }
  return out;
}

/** Award GTA xp and roll any level-ups it earned. */
async function grantXp(userDoc, amount) {
  const t = g(userDoc);
  t.xp = clamp(t.xp) + clamp(amount);
  const ups = [];
  // while, not if: one mission can clear several levels at low xp costs.
  while (clamp(t.xp) >= XP_FOR_LEVEL(t.level)) {
    t.xp -= XP_FOR_LEVEL(t.level);
    t.level = clamp(t.level) + 1;
    ups.push(t.level);
  }
  // Cross-category: GTA progress also feeds the global user level.
  try { const x = require('../bot/xp'); await x.grantXp(userDoc, Math.max(1, Math.floor(clamp(amount) / 5))); } catch (e) {}
  await save(userDoc);
  return ups;
}

/** Add stars, clamped to five, and stamp when the heat started. */
async function addWanted(userDoc, amount) {
  const t = g(userDoc);
  t.wanted = Math.max(0, Math.min(5, clamp(t.wanted) + clamp(amount)));
  if (t.wanted > 0 && !t.wantedAt) t.wantedAt = new Date();
  if (t.wanted === 0) t.wantedAt = null;
  await save(userDoc);
  return t.wanted;
}

/** Is this hunter in the can right now? */
function jailed(userDoc) {
  const t = g(userDoc);
  if (!t.jailedUntil) return false;
  if (new Date(t.jailedUntil).getTime() <= Date.now()) {
    t.jailedUntil = null;
    return false;
  }
  return true;
}

/** Minutes left in the cell, 0 when free. */
function jailLeft(userDoc) {
  const t = g(userDoc);
  if (!jailed(userDoc)) return 0;
  return Math.ceil((new Date(t.jailedUntil).getTime() - Date.now()) / 60000);
}

/**
 * Settle an expired five-star hunt.
 *
 * The hunt is a debt that matures: when the ten minutes run out the cops take
 * half the wallet. This is called from the commands that surface heat, because
 * there is no scheduler behind the bot to run it on a timer, and it must not
 * run from g(), which is a pure backfill.
 *
 * Returns a description when it collected, so the caller can tell the player.
 */
async function settleHunt(userDoc) {
  const t = g(userDoc);
  if (!t.copsHuntUntil) return null;
  if (new Date(t.copsHuntUntil).getTime() > Date.now()) return null;

  t.copsHuntUntil = null;
  const due = Math.floor(clamp(userDoc.coins) * 0.5);
  if (due > 0) {
    await spend(userDoc, due, 'gta:cops_theft', { stolen: due });
  }
  // The hunt is over either way. The stars are not: they cool down on their own
  // or by bribe, which is the whole reason gtawanted tells you to sit still.
  return due > 0 ? `👮 The hunt ran out. They took ${kc(due)} — half of what you were carrying.` : '';
}

const WANTED_DECAY_CHARGE = 1000;

/**
 * Cool wanted down one star per minute, charging 1,000 per minute of heat,
 * until the player is clear. There is no global timer in the bot, so this is
 * applied lazily the next time the player touches the heat (a command or the
 * board) — it reads the wall clock and removes a star per elapsed minute, so a
 * player who checks after ten minutes still gets ten minutes of cooling. It
 * must not run from g(), which is a pure backfill.
 *
 * Returns { charge, removed } or null when nothing cooled.
 */
async function applyWantedDecay(userDoc) {
  const t = g(userDoc);
  if (clamp(t.wanted) <= 0) return null;
  const since = t.wantedAt ? new Date(t.wantedAt).getTime() : 0;
  if (!since) return null;
  const elapsed = Math.floor((Date.now() - since) / 60000);
  if (elapsed < 1) return null;

  const minutes = Math.min(elapsed, clamp(t.wanted));
  let charge = 0;
  let removed = 0;
  for (let i = 0; i < minutes; i += 1) {
    if (clamp(t.wanted) <= 0) break;
    const pay = Math.min(WANTED_DECAY_CHARGE, clamp(userDoc.coins || 0));
    if (pay > 0) {
      userDoc.coins = clamp(userDoc.coins) - pay;
      charge += pay;
    }
    t.wanted = clamp(t.wanted) - 1;
    removed += 1;
  }

  if (t.wanted === 0) t.wantedAt = null;
  else t.wantedAt = new Date(); // restart the per-minute clock for the remainder
  if (removed > 0) await save(userDoc);
  return { charge, removed };
}

/** Settle an expired hunt, then cool the stars. Returns lines to show. */
async function refreshHeat(userDoc) {
  const lines = [];
  const settled = await settleHunt(userDoc);
  if (settled) lines.push(settled);
  const decay = await applyWantedDecay(userDoc);
  if (decay && decay.removed > 0) {
    lines.push(`🌡️ The heat cooled: -${decay.removed} star(s)${decay.charge ? `, -${kc(decay.charge)}` : ''}.`);
  }
  return lines;
}

/**
 * A cut of the wallet when a job goes wrong. A failed mission, heist, bank
 * robbery or escape is not free: the player pays a cleanup penalty on top of
 * whatever else the failure costs (confiscation, jail, lost stake). Returns the
 * amount taken, or 0 when the wallet is empty.
 */
async function failLoss(userDoc, action, { pct = 0.15, floor = 1000 } = {}) {
  const wallet = clamp(userDoc.coins || 0);
  if (wallet <= 0) return 0;
  const amount = Math.min(wallet, Math.max(floor, Math.floor(wallet * pct)));
  if (amount <= 0) return 0;
  const paid = await spend(userDoc, amount, action, { penalty: true });
  return paid.ok ? amount : 0;
}

async function jail(userDoc, minutes, action) {
  const t = g(userDoc);
  t.jailedUntil = new Date(Date.now() + minutes * 60000);
  t.busts = clamp(t.busts) + 1;
  await save(userDoc);
  await ledger(userDoc.uid, action, 0, userDoc.coins, { jailMinutes: minutes });
}

/**
 * The player's car record, or null when the garage is empty.
 * `id` accepts an id or a name, so `!gtatune Phantom Prime` works.
 */
function ownedCar(userDoc, id) {
  const t = g(userDoc);
  const ref = id ? findCar(id) : null;
  const want = ref ? ref.id : String(id || t.activeCar || '');
  return t.cars.find((c) => c && String(c.id) === want) || null;
}

/** Power of the active car, 0 when they own nothing. */
function carPower(userDoc) {
  const rec = ownedCar(userDoc);
  if (!rec) return 0;
  const base = CAR_BY_ID.get(rec.id);
  if (!base) return 0;
  return clamp(base.power) + (rec.tuned ? 20 : 0);
}

/** Resolve a car race lobby after the 10-second join window closes. */
async function resolveCarRace(event, lobby, reply) {
  const { participants, threadID } = lobby;
  if (participants.length < 1) return;

  // Winner by weighted random: car power is the weight, luck still matters.
  const totalPower = participants.reduce((s, p) => s + Math.max(1, p.power), 0);
  let roll = Math.random() * totalPower;
  let winnerIdx = 0;
  for (let i = 0; i < participants.length; i += 1) {
    roll -= Math.max(1, participants[i].power);
    if (roll <= 0) { winnerIdx = i; break; }
  }
  const winner = participants[winnerIdx];

  // Prize: 200 per racer, minimum 500.
  const prize = Math.max(500, participants.length * 200);

  // Resolve each participant's userDoc to award the winner and grant XP.
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    const doc = await User.findOne({ uid: p.uid }).catch(() => null);
    if (!doc) continue;
    const t = g(doc);
    if (String(p.uid) === String(winner.uid)) {
      t.racesWon = clamp(t.racesWon) + 1;
      await earn(doc, prize, 'gta:carrace_win', { prize, racers: participants.length });
      await bank(doc, prize);
      await grantXp(doc, 150);
      await addWanted(doc, 1);
    } else {
      t.racesLost = clamp(t.racesLost) + 1;
      await grantXp(doc, 50);
    }
    await save(doc);
  }

  const winPwr = participants[winnerIdx].power;
  const winBase = CAR_BY_ID.get(participants[winnerIdx].id);
  const lines = participants
    .map((p, i) => {
      const mark = i === winnerIdx ? '🏆' : '🏁';
      return `  ${mark} ${p.name} — ${CAR_BY_ID.get(p.id)?.name || p.id} (${num(p.power)} pwr)`;
    })
    .join('\n');

  await reply(
    `🏁 **RACE FINISHED** · CHAPTER 4: SAVAGE MODE\n`
    + '· · · · · · ·\n'
    + `${lines}\n`
    + '· · · · · · ·\n'
    + `🏆 ${winner.name} takes it in the ${winBase?.name ?? 'mystery car'}!\n`
    + `💰 +${kc(prize)} to the winner\n`
    + `👥 ${participants.length} racers, 10 seconds flat.\n`
    + `📖 ${story()}`,
    event.messageID,
  );
}

/**
 * Resolve a gtarace competition lobby. Winner by weighted random (car power is
 * the weight, luck still matters). Winner takes the whole pot plus a power
 * bonus; losers lose their stake. Scratched players (crashed / out of fuel
 * mid-lobby) get their stake back and are not counted as a win or loss.
 */
async function resolveGtaRace(event, lobby, reply) {
  const { participants, threadID, stake } = lobby;
  if (participants.length < 1) return;

  // Winner by weighted random: car power is the weight, luck still matters.
  const totalPower = participants.reduce((s, p) => s + Math.max(1, p.power), 0);
  let roll = Math.random() * totalPower;
  let winnerIdx = 0;
  for (let i = 0; i < participants.length; i += 1) {
    roll -= Math.max(1, participants[i].power);
    if (roll <= 0) { winnerIdx = i; break; }
  }
  const winner = participants[winnerIdx];

  const pot = participants.length * stake;
  const bonus = Math.floor(stake / 4); // power bonus on top of the pot
  const winnerPayout = pot + bonus;

  const standings = [];
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    const doc = await User.findOne({ uid: p.uid }).catch(() => null);
    if (!doc) continue;
    const t = g(doc);
    const rec = ownedCar(doc);
    const usable = rec && !rec.crashed && clamp(rec.fuel) > 0;

    if (String(p.uid) === String(winner.uid)) {
      t.racesWon = clamp(t.racesWon) + 1;
      if (!doc.rpg) doc.rpg = {}; if (!doc.rpg.stats) doc.rpg.stats = {}; doc.rpg.stats.raceWins = (doc.rpg.stats.raceWins || 0) + 1;
      await earn(doc, winnerPayout, 'gta:gtarace_win', { stake, pot, bonus });
      await bank(doc, winnerPayout);
      await warScore(doc, event, winnerPayout);
      await grantXp(doc, 200);
      standings.push({ ...p, place: 1, delta: +winnerPayout, result: 'win' });
    } else if (!usable) {
      // Scratched mid-lobby: refund the stake, no win/loss recorded.
      await grantXp(doc, 25);
      standings.push({ ...p, place: 0, delta: 0, result: 'scratched' });
    } else {
      t.racesLost = clamp(t.racesLost) + 1;
      await spend(doc, stake, 'gta:gtarace_loss', { stake });
      await grantXp(doc, 50);
      await addWanted(doc, 1);
      standings.push({ ...p, place: 0, delta: -stake, result: 'loss' });
    }
    await save(doc);
  }

  standings.sort((a, b) => b.delta - a.delta || clamp(b.power) - clamp(a.power));

  const winBase = CAR_BY_ID.get(winner.carId);
  const lines = standings
    .map((s, i) => {
      const mark = s.place === 1 ? '🏆' : s.result === 'scratched' ? '🚫' : '🏁';
      return `  ${mark} ${s.name} — ${CAR_BY_ID.get(s.carId)?.name || s.carId} (${num(s.power)} pwr) ${s.delta >= 0 ? '+' : ''}${kc(s.delta)}`;
    })
    .join('\n');

  await reply(
    `🏁 **GT RACE FINISHED** · CHAPTER 4: SAVAGE MODE\n`
    + '· · · · · · ·\n'
    + `${lines}\n`
    + '· · · · · · ·\n'
    + `🏆 ${winner.name} takes it in the ${winBase?.name ?? 'mystery car'}!\n`
    + `💰 Pot ${kc(pot)} + ${kc(bonus)} power bonus = +${kc(winnerPayout)} to the winner\n`
    + `👥 ${participants.length} racers, ${kc(stake)} stake each.\n`
    + `📖 ${story()}`,
    event.messageID,
  );
}

/** The player's weapon record, or null when the armoury is empty.
 * Uses the multi-equip array (activeWeapons) when present, else the legacy
 * single activeWeapon. */
function ownedWeapon(userDoc, id) {
  const t = g(userDoc);
  const ref = id ? findWeapon(id) : null;
  const want = ref ? ref.id : String(id || (t.activeWeapons && t.activeWeapons[0]) || t.activeWeapon || '');
  return t.weapons.find((w) => w && String(w.id) === want) || null;
}

/** All equipped weapons (up to 5, repeats allowed), as records. */
function ownedWeapons(userDoc) {
  const t = g(userDoc);
  const slots = (t.activeWeapons && t.activeWeapons.length) ? t.activeWeapons : (t.activeWeapon ? [t.activeWeapon] : []);
  return slots.map((id) => t.weapons.find((w) => w && String(w.id) === id)).filter(Boolean);
}

/** All equipped cars (up to 5), as records. */
function ownedCars(userDoc) {
  const t = g(userDoc);
  const slots = (t.activeCars && t.activeCars.length) ? t.activeCars : (t.activeCar ? [t.activeCar] : []);
  return slots.map((id) => t.cars.find((c) => c && String(c.id) === id)).filter(Boolean);
}

/** Damage of the primary equipped weapon, 0 when they own nothing. */
function weaponDmg(userDoc) {
  const rec = ownedWeapon(userDoc);
  if (!rec) return 0;
  const base = WEAPON_BY_ID.get(rec.id);
  return base ? clamp(base.dmg) : 0;
}

/** Weapon rarity multiplier applied to damage, hit chance, payouts and success odds. */
function weaponRarityMult(userDoc) {
  const rec = ownedWeapon(userDoc);
  if (!rec) return 1;
  const base = WEAPON_BY_ID.get(rec.id);
  if (!base) return 1;
  const bonus = {
    common: 1.00,
    uncommon: 1.05,
    rare: 1.10,
    epic: 1.15,
    legendary: 1.20,
    mythic: 1.25,
    divine: 1.50,
  };
  return bonus[base.rarity] || 1;
}

/** Human-readable rarity description for weapon replies. */
function weaponRarityDesc(rarity) {
  const desc = {
    common: 'Standard issue. Gets the job done.',
    uncommon: 'Better build, slightly deadlier.',
    rare: 'Military grade. Noticeable edge.',
    epic: 'Elite hardware. Rare on the street.',
    legendary: 'Collector\'s piece. Feared by cops.',
    mythic: 'Almost mythical. Owners rarely lose.',
    divine: 'One of a kind. Changes the balance.',
  };
  return desc[rarity] || '';
}

/**
 * Mission payout multiplier from the player's best living pet.
 *
 * The lava dragon rides shotgun: it takes 20% off the payout on every mission.
 * Best effort, and only when the database is up, because a pet bonus must
 * never be the reason a mission refuses to run.
 */
async function petBonus(userDoc) {
  if (!mongo.isReady()) return { mult: 1, note: '' };
  try {
    // eslint-disable-next-line global-require
    const Pet = require('../models/Pet');
    const pet = await Pet.findOne({ ownerUid: String(userDoc.uid), isDead: false }).sort({ basePower: -1 });
    if (pet && pet.type === 'infernal') return { mult: 1.2, note: '🐉 Infernal Wyrm rode shotgun (+20%)' };
    return { mult: 1, note: '' };
  } catch {
    return { mult: 1, note: '' };
  }
}

/** Take the standard 10% cartel tax on a mission payout, if in a cartel. */
async function cartelTax(userDoc, event, amount) {
  const t = g(userDoc);
  if (!t.cartel) return 0;
  if (!mongo.isReady()) return 0;
  const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
  if (!group || !group.cartel || !group.cartel.name) return 0;
  if (String(group.cartel.name) !== String(t.cartel)) return 0;

  const cut = Math.max(1, Math.floor(clamp(amount) * 0.1));
  group.cartel.vault = clamp(group.cartel.vault) + cut;
  try { await group.save(); } catch { return 0; }
  await ledger(userDoc.uid, 'gta:cartel_tax', 0, userDoc.coins, { cartel: t.cartel, cut });
  return cut;
}

/**
 * Settle a war whose clock has run out, and pay the vault to the winner.
 *
 * Called from gtacartel, which is where a player looks to find out how the war
 * went. Returns a line describing the result, or '' when there was nothing to
 * settle. Idempotent: warWinner is cleared once the vault has been paid.
 */
async function resolveWar(group) {
  const cartel = group && group.cartel;
  if (!cartel || !cartel.warEnds) return '';
  if (new Date(cartel.warEnds).getTime() > Date.now()) return '';
  if (cartel.warWinner) return '';

  const rows = (cartel.warScores || []).filter((r) => r && clamp(r.score) > 0);
  if (!rows.length) {
    cartel.warEnds = null;
    cartel.warScores = [];
    try { await group.save(); } catch { /* reported below regardless */ }
    return '⚔️ The war ended with nobody scoring. The vault is untouched.';
  }

  // Highest score wins; name breaks a tie so the result is deterministic.
  rows.sort((a, b) => clamp(b.score) - clamp(a.score) || String(a.name).localeCompare(String(b.name)));
  const win = rows[0];
  const payout = clamp(cartel.vault);
  cartel.warWinner = String(win.uid);
  cartel.warWinnerName = String(win.name);
  cartel.warEnds = null;
  cartel.vault = 0;
  try { await group.save(); } catch { /* the reply still states the result */ }

  // Pay the winner out of the vault.
  if (payout > 0) {
    try {
      const winnerDoc = await User.findOne({ uid: win.uid });
      if (winnerDoc) {
        await earn(winnerDoc, payout, 'gta:war_win', { cartel: cartel.name, payout });
      }
    } catch { /* the result still reports */ }
  }

  return `🏆 **WAR OVER.** ${win.name} won with ${kc(win.score)} and took ${kc(payout)} out of the vault.`
    + (rows.length > 1 ? ` Runner-up: ${rows[1].name} on ${kc(rows[1].score)}.` : '');
}

/**
 * Score a payout toward the running cartel war, if this chat has one.
 *
 * Best effort throughout: a failed war write must never cost the player the
 * money they just earned, so every failure path returns quietly.
 */
async function warScore(userDoc, event, amount) {
  if (!event || !event.isGroup) return;
  if (!mongo.isReady()) return;
  const win = clamp(amount);
  if (win <= 0) return;
  try {
    const group = await Group.findOne({ tid: String(event.threadID) });
    if (!group || !group.cartel || !group.cartel.name) return;
    if (!group.cartel.warEnds) return;
    if (new Date(group.cartel.warEnds).getTime() <= Date.now()) return;
    if (!Array.isArray(group.cartel.warScores)) group.cartel.warScores = [];
    const uid = String(userDoc.uid);
    const row = group.cartel.warScores.find((r) => r && String(r.uid) === uid);
    if (row) row.score = clamp(row.score) + win;
    else group.cartel.warScores.push({ uid, name: userDoc.name, score: win });
    await group.save();
  } catch { /* the war is not worth failing a payout over */ }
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

async function targetOr(reply, messageID, ref, event, label, api) {
  if (!ref) {
    await reply(`❌ Usage: \`!${label} @user\` — tag somebody in this chat.`, messageID);
    return null;
  }
  const target = await resolveTarget(ref, event, api);
  if (!target) {
    await reply(`❌ No hunter found for \`${ref}\`.`, messageID);
    return null;
  }
  return target;
}

/** Give ammo to the active weapon, or the strongest one they own. */
async function giveAmmo(userDoc, rounds) {
  const t = g(userDoc);
  if (!t.weapons.length) return false;
  const rec = ownedWeapon(userDoc) || t.weapons[t.weapons.length - 1];
  const base = WEAPON_BY_ID.get(rec.id);
  rec.ammo = clamp(rec.ammo) + clamp(rounds !== undefined ? rounds : (base ? base.ammo : 10));
  await save(userDoc);
  return true;
}

/**
 * Paint the car card. Returns a data URL, or null when the native canvas binary
 * is missing so the caller can fall back to text.
 */
async function carCard(car, power, wanted, extra = '') {
  const made = canvasKit.create(800, 400);
  if (!made) return null;
  const { ctx } = made;

  const bg = ctx.createLinearGradient(0, 0, 800, 400);
  bg.addColorStop(0, canvasKit.theme.bg1);
  bg.addColorStop(1, canvasKit.theme.bg2);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 800, 400);

  ctx.fillStyle = car.color || canvasKit.theme.accent;
  ctx.fillRect(0, 0, 800, 8);

  // Silhouette block, coloured by the car's paint.
  ctx.fillStyle = car.color || canvasKit.theme.accent;
  ctx.beginPath();
  ctx.moveTo(90, 250);
  ctx.lineTo(150, 180);
  ctx.lineTo(280, 170);
  ctx.lineTo(330, 200);
  ctx.lineTo(650, 200);
  ctx.lineTo(700, 250);
  ctx.lineTo(700, 275);
  ctx.lineTo(90, 275);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#0f0f1a';
  for (const wx of [200, 560]) {
    ctx.beginPath();
    ctx.arc(wx, 278, 30, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = canvasKit.theme.text;
  ctx.font = 'bold 46px iKonSans';
  ctx.fillText(car.name, 60, 100);

  ctx.fillStyle = canvasKit.theme.gold;
  ctx.font = 'bold 32px iKonSans';
  ctx.fillText(`${num(power)} PWR`, 60, 145);

  ctx.fillStyle = canvasKit.theme.accent2;
  ctx.font = '28px iKonSans';
  ctx.fillText(`WANTED ${stars(wanted)}`, 60, 330);

  if (extra) {
    ctx.fillStyle = canvasKit.theme.muted;
    ctx.font = '22px iKonSans';
    ctx.fillText(extra, 300, 145);
  }

  const buffer = await canvasKit.toBuffer(made.canvas);
  return buffer ? `data:image/png;base64,${buffer.toString('base64')}` : null;
}

/** Every command in this module, in registration order. */
const commands = [];

// ───────────────────────────────────────────────────────────
// THE LIFE — start, stats, missions
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtastart',
    aliases: [],
    category: 'gta',
    description: '🚗 Start your life of crime — unlock the garage, missions, and the street economy',
    usage: '!gtastart',
    hint: 'The only free command in this module. After this, everything costs money — start with `!gtawork` to earn, `!gtadaily` to collect, and `!gtacarshop` to see what your garage needs. The loop is earn → buy car → run missions → spend on repairs → earn again.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtastart', async () => {
      await react('🚗');
      const t = g(userDoc);
      if (t.started) {
        await reply(`🚗 You are already in the life, level ${t.level}.\n📖 ${story()}`, event.messageID);
        return;
      }

      t.started = true;
      t.level = 1;
      t.xp = 0;
      t.money = 0;
      t.wanted = 0;
      t.cars = [];
      t.weapons = [];
      // Everyone starts with a beater and a sidearm. The garage does the rest.
      t.cars.push({ id: 'sultanrs', fuel: 100, nitro: false, tuned: false, crashed: false, carbon: false, color: '#9aa0b5' });
      t.weapons.push({ id: 'pistol', ammo: 12 });
      t.activeCar = 'sultanrs';
      t.activeWeapon = 'pistol';
      await save(userDoc);
      await bank(userDoc, 0);

      await reply(
        `🚗 **YOU ARE IN THE LIFE.** · CHAPTER 1: START\n`
        + '· · · · · · ·\n'
        + `🎖️ Level 1 · ⭐ ${stars(0)}\n`
        + `🚙 You are handed a Sultan RS and a Pistol.\n`
        + `💵 Wallet: ${kc(userDoc.coins)}\n\n`
        + 'Missions pay. Cars cost. Fuel costs. The maths is the game.\n'
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtastats',
    aliases: ['gtaprof'],
    category: 'gta',
    description: '📊 Your GTA record — level, wanted, garage, armoury, and lifetime winnings',
    usage: '!gtastats',
    hint: 'Your whole record: level, wanted stars, garage and armoury, and what you have won across missions, races, and heists. Use `!gtastats` to see where you stand before you `!gtamission`.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtastats', async () => {
      await react('📊');
      const t = g(userDoc);
      await settleHunt(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const car = ownedCar(userDoc);
      const base = car ? CAR_BY_ID.get(car.id) : null;
      const need = XP_FOR_LEVEL(t.level);
      const pct = need ? Math.min(100, Math.round((clamp(t.xp) / need) * 100)) : 0;

      await reply(
        `📊 **${userDoc.name} — GTA RECORD** · CHAPTER 1: START\n`
        + '· · · · · · ·\n'
        + `🎖️ Level ${t.level} · XP ${num(t.xp)}/${num(need)} (${pct}%)\n`
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
        + `💰 GTA winnings: ${kc(t.money)}\n`
        + `💸 Lifetime spend: ${kc(t.spent)}\n`
        + `💼 Wallet: ${kc(userDoc.coins)}\n`
        + `🚙 Garage: ${t.cars.length} car(s)${base ? ` — active ${base.name} (${num(carPower(userDoc))} pwr${car.tuned ? ' +20 tuned' : ''})` : ''}\n`
        + `🔫 Armoury: ${t.weapons.length} weapon(s) — ${t.activeWeapon || 'none equipped'}\n`
        + `🏁 Races ${num(t.racesWon)}W/${num(t.racesLost)}L · Missions ${num(t.missions)}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtamission',
    aliases: ['gta', 'gtam'],
    category: 'gta',
    description: '🎯 Take a GTA job — drive, shoot, escape, and hope the heat stays off you',
    usage: '!gtamission',
    hint: 'The day job. Drive, shoot, escape — and hope the heat stays off you. Success pays into your GTA purse; failure adds wanted stars. Run `!gtamission` → `!gtacarshop` → `!gtawork` → `!gtadaily` to keep the economy turning.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ event, userDoc, reply, react, api, args }) => guard(reply, event.messageID, 'gtamission', async () => {
      await react('🎯');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.\nNothing in this city is worth that.`, event.messageID);
        return;
      }

      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon for missions. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }
      // A mission is a car job: it burns fuel and every third mission is when
      // the repair/nitro/tune check fires. Cool the stars first so the run
      // prices the heat the player is actually carrying.
      await refreshHeat(userDoc);
      const fuel = drainFuel(userDoc, 'mission');
      if (!fuel.ok) {
        await reply(`${fuel.reason} 📖 ${story()}`, event.messageID);
        return;
      }
      const expiry = expireNitroTune(userDoc);
      if (expiry.length) {
        await reply(expiry.join('\n') + '\n\n' + story(), event.messageID);
        return;
      }

      // Cars are not just a flex: power below the mission floor makes the job
      // meaningfully harder, which is what keeps the garage worth buying.
      const power = carPower(userDoc);
      const diff = String((args && args[0]) || '').toLowerCase();
      let unlocked = MISSIONS.filter((job) => (job.level || 1) <= (Number(userDoc.level) || 1));
      if (diff === 'easy') unlocked = unlocked.filter((j) => (j.risk || 0) < 0.3);
      else if (diff === 'hard') unlocked = unlocked.filter((j) => (j.risk || 0) >= 0.3 && (j.risk || 0) < 0.6);
      else if (diff === 'legendary') unlocked = unlocked.filter((j) => (j.risk || 0) >= 0.6);
      if (!unlocked.length) unlocked = MISSIONS.filter((job) => (job.level || 1) <= (Number(userDoc.level) || 1));
      const m = pick(unlocked.length ? unlocked : MISSIONS);

      // Weapon rarity effects: better guns lower risk and raise payout.
      const rarityMult = weaponRarityMult(userDoc);
      const weaponRec = ownedWeapon(userDoc);
      const weaponBase = weaponRec ? WEAPON_BY_ID.get(weaponRec.id) : null;
      const risk = power > 0 ? Math.min(0.85, m.risk + (power < 200 ? 0.10 : 0) - (rarityMult - 1) * 0.5) : m.risk + 0.15;

      // ── Message 1: starting ─────────────────────────────────────────
      await reply(
        `🎯 **${m.name.toUpperCase()} — STARTING**\n`
        + '· · · · · · ·\n'
        + `📍 Risk ${Math.round(risk * 100)}% · Reward ${num(m.reward[0])} - ${num(m.reward[1])} ${CASH}\n`
        + `⭐ Hot: a fail leaves up to ${stars(m.wanted || 0)} wanted${m.wanted ? ` (${m.wanted}/5)` : ''}\n`
        + (weaponBase ? `🔫 ${weaponBase.name} (${weaponBase.rarity}) — ${weaponRarityDesc(weaponBase.rarity)}\n` : '')
        + `📖 ${story()}`,
        event.messageID,
      );

      // ── Simulate steps (no extra messages, just timing) ─────────────
      for (const step of m.steps) {
        await sleep(700);
      }

      // Wrap the whole outcome in try/catch so a helper that throws never
      // leaves the player hanging on the STARTING message with no result.
      let outcomeSent = false;
      try {
        const failed = Math.random() < risk;
        t.missions = clamp(t.missions) + 1;
        await save(userDoc);

        if (failed) {
          const stars2 = await addWanted(userDoc, m.wanted);
          const loss = await failLoss(userDoc, 'gta:mission_fail');
          await save(userDoc);
          await reply(
            `💥 **IT WENT WRONG.**\n`
            + '· · · · · · ·\n'
            + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
            + `💸 Nothing paid.${loss ? ` -${kc(loss)} cleanup fee.` : ' The car is scratched.'}\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          outcomeSent = true;
          return;
        }

        const pet = await petBonus(userDoc);
        let reward = rand(m.reward[0], m.reward[1]) * 10;
        reward = Math.floor(reward * pet.mult * rarityMult);
        const crew = [];
        const crewArgs = (args || []).filter((a) => !['easy', 'hard', 'legendary', 'normal'].includes(String(a).toLowerCase()));
        if (crewArgs.length) {
          for (const ref of crewArgs) {
            try { const tgt = await targetOr(reply, event.messageID, ref, event, 'gtamission', api); if (tgt) crew.push(tgt); } catch {}
          }
        }
        const tax = await cartelTax(userDoc, event, reward);
        const net = Math.max(0, reward - tax);

        const shares = [userDoc, ...crew];
        const perShare = Math.floor(net / shares.length);
        const leaderBonus = net - perShare * shares.length;

        await earn(userDoc, perShare + leaderBonus, 'gta:mission', { mission: m.id, reward: net, crew: crew.map((c) => c.uid) });
        await bank(userDoc, perShare + leaderBonus);
        for (const c of crew) {
          await earn(c, perShare, 'gta:mission_share', { from: userDoc.uid, mission: m.id });
          await bank(c, perShare);
        }
        // XP is deliberately NOT coin-derived. Missions now pay 10x, and if XP
        // rode the payout every level gate in the game would be worthless.
        const ups = await grantXp(userDoc, 120 + Math.round(reward / 10));
        // A clean run still leaves a little heat, which is the tax on greed.
        const stars2 = await addWanted(userDoc, 1);

        await reply(
          `✅ **CLEAN GETAWAY.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}${rarityMult > 1 ? ` · ${Math.round((rarityMult - 1) * 100)}% weapon bonus` : ''}\n`
          + (crew.length ? `👥 Crew split: leader ${kc(perShare + leaderBonus)}, each ${kc(perShare)} x${crew.length}\n` : '')
          + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
          + `🎖️ XP +${num(120 + Math.round(reward / 10))}${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + (pet.note ? `${pet.note}\n` : '')
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtamission\` hit an error and did not pay out: ${err.message}`, event.messageID);
        }
      }
    }),
  });

  commands.push({
    name: 'gtamissionhard',
    aliases: ['gtahard', 'gtacoup'],
    category: 'gta',
    description: '💀 The vault coup — 400 power car and a real gun required, 60% bust rate',
    usage: '!gtamissionhard',
    hint: 'The vault coup: a 400-power car and a real gun are required, and it busts 60% of the time. When it pays, it pays into the economy you built with `!gtawork` and `!gtadaily`.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtamissionhard', async () => {
      await react('💀');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }

      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon for the vault coup. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }

      // The gates are checked before the roll, so a player without the hardware
      // is told exactly what to buy instead of watching a 60% bust.
      const power = carPower(userDoc);
      if (power < 400) {
        const need = CARS.filter((c) => c.power + 20 >= 400).slice(0, 4).map((c) => c.name).join(', ');
        await reply(`❌ **Not the car for this.** You have ${num(power)} power, this needs 400.\n🏎️ ${need}`, event.messageID);
        return;
      }
      const dmg = weaponDmg(userDoc);
      if (dmg < 150) {
        const need = WEAPONS.filter((w) => w.dmg >= 150).slice(0, 4).map((w) => w.name).join(', ');
        await reply(`❌ **Not the gun for this.** You have ${num(dmg)} damage, this needs 150.\n🔫 ${need}`, event.messageID);
        return;
      }

      await reply('💀 **THE VAULT COUP**\n· · · · · · ·\n📍 60% bust rate\n📖 Somebody in here is definitely watching.', event.messageID);
      for (const step of HARD_MISSION.steps) {
        await sleep(700);
        await reply(`▸ ${step}`);
      }

      t.missions = clamp(t.missions) + 1;
      await save(userDoc);

      if (Math.random() < HARD_MISSION.risk) {
        const stars2 = await addWanted(userDoc, 5);
        const loss = await failLoss(userDoc, 'gta:mission_hard_fail');
        t.copsHuntUntil = new Date(Date.now() + 10 * 60 * 1000);
        await save(userDoc);
        await reply(
          `🚨 **THE COPS ARE ALL OVER YOU.**\n`
          + '· · · · · · ·\n'
          + `⭐ Wanted ${stars(stars2)} (5/5)\n`
          + (loss ? `💸 -${kc(loss)} cleanup.\n` : '')
          + `👮 They will take half your coins unless you bribe or run.\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // Wrap the outcome in try/catch so a helper that throws never leaves
      // the player hanging on the STARTING message with no result.
      let outcomeSent = false;
      try {
        const pet = await petBonus(userDoc);
        let reward = rand(HARD_MISSION.reward[0], HARD_MISSION.reward[1]) * 10;
        reward = Math.floor(reward * pet.mult);
        const tax = await cartelTax(userDoc, event, reward);
        const net = Math.max(0, reward - tax);

        await earn(userDoc, net, 'gta:mission_hard', { reward: net });
        await bank(userDoc, net);
        const ups = await grantXp(userDoc, 900);
        const stars2 = await addWanted(userDoc, 2);

        await reply(
          `🏆 **THE COUP LANDED.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}\n`
          + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
          + `🎖️ XP +900${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + (pet.note ? `${pet.note}\n` : '')
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtamissionhard\` hit an error and did not pay out: ${err.message}`, event.messageID);
        }
      }
    }),
  });

// ───────────────────────────────────────────────────────────
// THE GARAGE ECONOMY
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtacarshop',
    aliases: ['carshop', 'gtacars'],
    category: 'gta',
    description: '🏎️ The garage — every car for sale, and the one you should not buy',
    usage: '!gtacarshop',
    hint: 'Every car in the city, with price, power, and level. There is one in there you should not buy — the Phantom Prime. Buy with `!gtabuycar`, then fuel with `!gtafuel` and tune with `!gtatune`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, config }) => guard(reply, event.messageID, 'gtacarshop', async () => {
      await react('🏎️');
      const t = g(userDoc);
      // The prime is found by its flag, never by position: the old code took the
      // last row, so appending a car silently put a shoppable car on the throne.
      const forSale = CARS.filter((c) => !c.prime);
      const prime = CARS.find((c) => c.prime) || forSale[forSale.length - 1];

      // A locked car shows what is holding it back, so a level gate reads as a
      // target rather than a shrug.
      const lines = forSale.map((c) => {
        const owned = t.cars.some((x) => x && x.id === c.id);
        const r = rarity.get(c.rarity);
        const need = Number(c.level) || 0;
        const level = Number(userDoc.level) || 1;
        const gate = owned ? '' : need > level ? ` 🔒 Lv ${need}` : '';
        return `${owned ? '✅' : '🔒'} ${r.symbol} **${c.name}** — ${kc(c.price)} · ${num(c.power)} pwr`
          + ` · ${r.label}${gate}`;
      });

      await reply(
        `🏎️ **THE GARAGE** — ${forSale.length} cars\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n\n`
        + `👑 **${prime.name}** — ${kc(prime.price)} · ${num(prime.power)} pwr · CHAPTER 2: FIRST WHIP\n`
        + `📖 One exists. The man who sold it will not say where it came from.\n\n`
        + `💼 You have ${kc(userDoc.coins)}.\n`
        + `🛒 Buy with ${config.PREFIX}gtabuycar <name> — also ${config.PREFIX}gtacarbuy`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtabuycar',
    // The shop printed `!gtabuycar` and people typed `!gtacarbuy`, which came
    // back as "Unknown command". Every spelling a person actually reaches for
    // is here: the two transpositions, the words the other way round, and the
    // verb first.
    aliases: ['gtacarbuy', 'gtacarsbuy', 'buygtacar', 'buycar', 'gtacargobuy'],
    category: 'gta',
    description: '🛒 Buy a car for your garage — this is where the money goes',
    usage: '!gtabuycar <name>',
    hint: 'Buy a car by id, display name, or prefix. After buying, you must `!gtafuel` it before missions, and `!gtarepair` it after crashes. The loop: `!gtawork` earns, `!gtabuycar` spends, `!gtafuel` keeps you moving.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabuycar', async () => {
      await react('🛒');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      // Every word, not just the first: "Kairoz Phantom" is one car.
      const car = findCar(args);
      if (!car) {
        await reply(`❌ No such car. \`!gtacarshop\` lists the lot.`, event.messageID);
        return;
      }
      if (t.cars.some((c) => c && c.id === car.id)) {
        await reply(`🚗 You already own the ${car.name}. \`!gtainv equip\` to switch to it.`, event.messageID);
        return;
      }

      // Level before wallet. Somebody with the cash for a Kairoz at Level 3
      // should be told they are early, not poor — otherwise the 10x economy
      // just means everything is buyable immediately.
      // The gate is on the GTA level, not the RPG one. `rarity.missing()` reads
      // `userDoc.level`, which is the RPG level — a hunter who has been playing
      // GTA for weeks and has never touched the academy would be told they are
      // Level 1 and refused everything in the garage.
      const gtaLevel = g(userDoc).level;
      if (car.level > gtaLevel) {
        await reply(`🔒 **${car.name}** needs GTA **Level ${car.level}** — you are Level ${gtaLevel}.\n🏎️ The garage holds cars you have earned a level for.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, car.price, 'gta:buyCar', { car: car.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      t.cars.push({ id: car.id, fuel: 100, nitro: false, tuned: false, crashed: false, carbon: false, color: car.color });
      t.activeCar = car.id;
      await save(userDoc);

      const text = `🛒 **${car.name} IS PARKED OUTSIDE.** · CHAPTER 2: FIRST WHIP\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(car.price)}\n`
        + `⚡ ${num(car.power)} power\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`;

      await reply(text, event.messageID);
    }),
  });

  commands.push({
    name: 'gtainv',
    aliases: ['gtainventory', 'gtastorage'],
    category: 'gta',
    description: '🎒 GTA inventory — your cars, weapons, ammo, and equipped loadout',
    usage: '!gtainv [equip <id>]',
    hint: 'Everything you own: cars, weapons, ammo, stored items. Equip up to 5 cars and 5 weapons, choose primary — missions use the first equipped car and weapon. Cross-check with `!gtaweapons` and `!gtacarshop`.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtainv', async () => {
      await react('🎒');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'equip') {
        const target = String(args[1] || '').toLowerCase().trim();
        if (!target) {
          await reply('❌ Usage: `!gtainv equip <car-or-weapon-id>`.', event.messageID);
          return;
        }
        const car = findCar(target);
        const weapon = findWeapon(target);
        const rec = car ? t.cars.find((c) => c && c.id === car.id) : (weapon ? t.weapons.find((w) => w && w.id === weapon.id) : null);
        if (!rec) {
          await reply(`❌ You do not own a ${car ? 'car' : 'weapon'} by that name.`, event.messageID);
          return;
        }
        if (car) {
          if (rec.crashed) {
            await reply(`💥 The ${car.name} is on a lift. \`!gtarepair\` first.`, event.messageID);
            return;
          }
          if (clamp(rec.fuel) <= 0) {
            await reply(`⛽ The ${car.name} is dry. \`!gtafuel\` first.`, event.messageID);
            return;
          }
          // Multi-equip cars: up to five, toggle in and out, first one drives.
          const slots = Array.isArray(t.activeCars) ? t.activeCars.slice() : (t.activeCar ? [t.activeCar] : []);
          const idx = slots.indexOf(rec.id);
          if (idx >= 0) {
            slots.splice(idx, 1);
          } else {
            if (slots.length >= 5) {
              await reply(`🧰 You already have 5 cars equipped. \`!gtainv equip ${car.id}\` on one of them to remove it first.`, event.messageID);
              return;
            }
            slots.push(rec.id);
          }
          t.activeCars = slots;
          t.activeCar = slots[0] || '';
          await save(userDoc);
          await reply(`🚙 **${car.name}** ${idx >= 0 ? 'unequipped' : 'equipped'} · ${num(carPower(userDoc))} pwr · ${slots.length}/5 cars`, event.messageID);
        } else {
          if (clamp(rec.ammo) <= 0) {
            await reply(`🈳 The ${weapon.name} is dry.`, event.messageID);
            return;
          }
          t.activeWeapon = rec.id;
          await save(userDoc);
          await reply(`🔫 **${weapon.name}** equipped · ${num(weaponDmg(userDoc))} dmg · ${num(rec.ammo)} ammo`, event.messageID);
        }
        return;
      }

      // Default: list everything.
      const cars = t.cars.filter((c) => c && c.id);
      const weapons = t.weapons.filter((w) => w && w.id);
      const carRows = cars.map((c) => {
        const base = CAR_BY_ID.get(c.id);
        if (!base) return `• ??? (${c.id})`;
        const equippedSlots = Array.isArray(t.activeCars) && t.activeCars.includes(c.id);
        const flags = [
          equippedSlots ? '▶ equipped' : '',
          c.tuned ? '+20 tuned' : '',
          c.nitro ? '💨 nitro' : '',
          c.crashed ? '💥 crashed' : '',
          `⛽ ${clamp(c.fuel)}%`,
        ].filter(Boolean).join(' · ');
        return `• 🚗 **${base.name}** — ${num(base.power)} pwr — ${flags}`;
      });
      const weaponRows = weapons.map((w) => {
        const base = WEAPON_BY_ID.get(w.id);
        if (!base) return `• ??? (${w.id})`;
        return `• 🔫 **${base.name}** — ${num(base.dmg)} dmg · ${num(w.ammo)} rounds · ${base.rarity}${w.id === t.activeWeapon ? ' — ▶ equipped' : ''}`;
      });

      await reply(
        `🎒 **GTA INVENTORY** · CHAPTER 1: START\n`
        + '· · · · · · ·\n'
        + `🚗 CARS (${num(cars.length)}/10)\n`
        + (carRows.length ? carRows.join('\n') : '  (none — `!gtabuycar <name>`)') + '\n'
        + `🔫 WEAPONS (${num(weapons.length)}/10)\n`
        + (weaponRows.length ? weaponRows.join('\n') : '  (none — `!gtabuyweapon <name>`)') + '\n'
        + '· · · · · · ·\n'
        + `Active car: ${t.activeCar ? CAR_BY_ID.get(t.activeCar)?.name || t.activeCar : 'none'}\n`
        + `Active weapon: ${t.activeWeapon ? WEAPON_BY_ID.get(t.activeWeapon)?.name || t.activeWeapon : 'none'}\n`
        + '· · · · · · ·\n'
        + '💡 Equip: `!gtainv equip <id>` (up to 5 cars and 5 weapons)\n'
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtafuel',
    aliases: ['gtagas'],
    category: 'gta',
    description: '⛽ Fill the tank — 500 coins per fill-up, and it is never enough',
    usage: '!gtafuel',
    hint: '500 coins for a full tank. Missions burn fuel, so the loop is `!gtamission` → `!gtafuel` → `!gtamission` until you can afford a bigger car from `!gtacarshop`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtafuel', async () => {
      await react('⛽');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (clamp(rec.fuel) >= 100) {
        await reply(`⛽ The ${base.name} tank is already full.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 500, 'gta:fuel', { car: rec.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.fuel = 100;
      t.fuelExhausted = false;
      await save(userDoc);

      await reply(`⛽ **TANK FULL.** · CHAPTER 2: FIRST WHIP\n· · · · · · ·\n💸 -500\n🚙 ${base.name}\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtarepair',
    aliases: [],
    category: 'gta',
    description: '🔧 Repair your car — cost scales with how fast it is',
    usage: '!gtarepair',
    hint: 'Get the car off the lift. The bill scales with how fast the thing is — a Bugatti costs more to fix than a hatchback. After `!gtacrash`, repair here before your next `!gtamission`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarepair', async () => {
      await react('🔧');
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (!rec.crashed) {
        await reply(`🔧 The ${base.name} is fine. Nothing to fix.`, event.messageID);
        return;
      }

      // Repair scales with power so a Phantom Prime is a real financial event
      // and the starter Sultan RS is not a wall.
      const bill = clamp(Math.floor(500 + (base.power + (rec.tuned ? 20 : 0)) * 0.4));
      const paid = await spend(userDoc, bill, 'gta:repair', { car: rec.id });
      if (!paid.ok) {
        await reply(`${paid.reason}\n💵 The bill is ${kc(bill)}.`, event.messageID);
        return;
      }

      rec.crashed = false;
      rec.fuel = Math.max(clamp(rec.fuel), 50);
      await save(userDoc);

      await reply(
        `🔧 **BACK ON THE ROAD.** · CHAPTER 2: FIRST WHIP\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(bill)}\n`
        + `🚙 ${base.name}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtacrash',
    aliases: ['gtacrashed'],
    category: 'gta',
    description: '💥 Crash your car — damage report and mechanic verdict',
    usage: '!gtacrash',
    hint: 'Crash your car on purpose to see the damage. The mechanic tells you how wrecked it is — then `!gtarepair` to fix it. Damage costs money; that is the economy working.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacrash', async () => {
      await react('💥');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);

      if (t.cars.filter((c) => c && c.crashed).length) {
        const wrecked = t.cars.filter((c) => c && c.crashed)
          .map((c) => `• ${(CAR_BY_ID.get(c.id) || {}).name || c.id}`).join('\n');
        await reply(`💥 **ON THE LIFT**\n· · · · · · ·\n${wrecked}\n🔧 \`!gtarepair\``, event.messageID);
        return;
      }

      await reply(
        `💥 **NOTHING IS ON THE LIFT.**\n`
        + '· · · · · · ·\n'
        + `🚙 ${base.name} is running.\n⛽ Fuel ${num(rec.fuel)}%\n`
        + `📖 The mechanic charges 500 an hour to look at it and find nothing.`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtatune',
    aliases: ['gtatuning'],
    category: 'gta',
    description: '🔧 Tune a car — +20 permanent power, once per car, for 10,000',
    usage: '!gtatune [car]',
    hint: '+20 power, permanently, once per car, for 10,000 coins. The best money in the game — a tuned car wins more `!gtarace` and `!gtaduel` payouts, which feeds back into `!gtabuycar`.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtatune', async () => {
      await react('🔧');
      const t = g(userDoc);
      const rec = ownedCar(userDoc, args[0]);
      if (!rec) {
        await reply('🔑 You do not own that car, or you have not started.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (rec.tuned) {
        await reply(`🔧 The ${base.name} is already tuned. You do not tune it twice.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 10000, 'gta:tune', { car: rec.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.tuned = true;
      await save(userDoc);

      await reply(
        `🔧 **TUNED.** · CHAPTER 2: FIRST WHIP\n`
        + '· · · · · · ·\n'
        + `🚙 ${base.name}: ${num(base.power)} → **${num(base.power + 20)} pwr**\n`
        + `💸 -10,000\n`
        + `📖 It sounds wrong and it is faster.`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtacustomize',
    aliases: ['gtapaintjob'],
    category: 'gta',
    description: '🎨 Repaint your car — 1,000 coins and a card showing the new colour',
    usage: '!gtacustomize <colour>',
    hint: 'A new colour for 1,000 coins, with a card showing it. The cheapest way to enjoy a car — pair it with `!gtatune` and `!gtanitro` before your next `!gtarace`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacustomize', async () => {
      await react('🎨');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      const want = String(args[0] || '').toLowerCase();
      if (!want) {
        await reply(
          `🎨 **THE SWATCH BOOK** · CHAPTER 2: FIRST WHIP\n· · · · · · ·\n${COLORS.map((c) => `• ${c.name} (\`${c.hex}\`)`).join('\n')}\n\n`
          + `Repaint costs 1,000. \`!gtacustomize gold\``,
          event.messageID,
        );
        return;
      }

      const colour = COLORS.find((c) => c.name.toLowerCase() === want || c.hex === want)
        || COLORS.find((c) => c.name.toLowerCase().includes(want));
      if (!colour) {
        await reply(`❌ No such colour. \`!gtacustomize\` lists the swatches.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 1000, 'gta:paint', { car: rec.id, color: colour.name });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.color = colour.hex;
      // A fresh paint job quietly convinces the cops you are not worth chasing:
      // one wanted level off (floor 0).
      const wantedBefore = clamp(t.wanted);
      if (wantedBefore > 0) t.wanted = wantedBefore - 1;
      await save(userDoc);

      const painted = { ...base, color: colour.hex };
      const card = await carCard(painted, carPower(userDoc), t.wanted, colour.name.toUpperCase());
      if (card) {
        await reply(
          { attachment: { type: 'image', data: { url: card } } },
          event.messageID,
        );
      } else {
        await reply(
          `🎨 **${base.name} is now ${colour.name}.**\n`
          + '· · · · · · ·\n'
          + `💸 -1,000\n`
          + (wantedBefore > 0 ? `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5) — one level off\n` : '')
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  });

  commands.push({
    name: 'gtanitro',
    aliases: ['gtanitrous'],
    category: 'gta',
    description: '💨 Nitro for a car — once per car, the edge between winning and losing',
    usage: '!gtanitro [car]',
    hint: 'Nitro, once per car. It is the difference between winning the night and going home empty. Use it before `!gtarace` or `!gtaduel` — the win pays back the `!gtacarshop` investment.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtanitro', async () => {
      await react('💨');
      const rec = ownedCar(userDoc, args[0]);
      if (!rec) {
        await reply('🔑 You do not own that car, or you have not started.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (rec.nitro) {
        await reply(`💨 The ${base.name} already has the bottle. One per car.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 5000, 'gta:nitro', { car: rec.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.nitro = true;
      await save(userDoc);

      await reply(
        `💨 **NITRO ARMED.** · CHAPTER 2: FIRST WHIP\n`
        + '· · · · · · ·\n'
        + `🚙 ${base.name}\n`
        + `💸 -5,000\n`
        + `📖 One burst. You will want it.`,
        event.messageID,
      );
    }),
  });

// ───────────────────────────────────────────────────────────
// THE ARMOURY AND THE SHOOTING
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtaweaponshop',
    aliases: ['gunshop'],
    category: 'gta',
    description: '🔫 The armoury — the full stock, from bare knuckles to the Worldender',
    usage: '!gtaweaponshop',
    hint: 'The whole armoury, from bare knuckles to the Worldender, with prices. Buy with `!gtabuyweapon`, then `!gtaweapons` to equip. Missions need a gun — `!gtamission` without one is a fast way to wanted stars.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaweaponshop', async () => {
      await react('🔫');
      const t = g(userDoc);
      const level = Number(userDoc.level) || 1;
      const lines = WEAPONS.map((w) => {
        const owned = t.weapons.some((x) => x && x.id === w.id);
        const r = rarity.get(w.rarity);
        const need = Number(w.level) || 0;
        const gate = owned ? '' : need > level ? ` 🔒 Lv ${need}` : '';
        return `${owned ? '✅' : '🔒'} ${r.symbol} **${w.name}** — ${kc(w.price)} · ${num(w.dmg)} dmg`
          + ` · ${r.label}${gate}`;
      });
      await reply(
        `🔫 **THE ARMOURY** — ${WEAPONS.length} weapons · CHAPTER 3: GET ARMED\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n\n`
        + `💼 You have ${kc(userDoc.coins)}.\n`
        + `🛒 Buy with \`!gtabuyweapon <name>\``,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtabuyweapon',
    aliases: ['gtagunbuy'],
    category: 'gta',
    description: '🛒 Buy a gun for your arsenal — the railgun costs more than your first three missions',
    usage: '!gtabuyweapon <name>',
    hint: 'Buy a gun by id or name. The railgun costs more than your first three missions put together. Equip it with `!gtaweapons` — missions use your equipped weapon.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabuyweapon', async () => {
      await react('🛒');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const gun = findWeapon(args[0]);
      if (!gun) {
        await reply(`❌ No such weapon. \`!gtaweaponshop\` lists the stock.`, event.messageID);
        return;
      }
      if (t.weapons.some((w) => w && w.id === gun.id)) {
        await reply(`🔫 You already own the ${gun.name}. \`!gtaweapons\` to switch to it.`, event.messageID);
        return;
      }

      // See `gtabuycar`: the gate is on the GTA level, not the RPG one.
      const gtaLevel = g(userDoc).level;
      if (gun.level > gtaLevel) {
        await reply(`🔒 **${gun.name}** needs GTA **Level ${gun.level}** — you are Level ${gtaLevel}.\n🔫 Missions and heists pay for the good ones.`, event.messageID);
        return;
      }

      const paid = await spendGta(userDoc, gun.price, 'gta:buyWeapon', { weapon: gun.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      t.weapons.push({ id: gun.id, ammo: 3 });
      t.activeWeapon = gun.id;
      await save(userDoc);

      await reply(
        `🛒 **${gun.name.toUpperCase()} ACQUIRED.** · CHAPTER 3: GET ARMED\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(gun.price)} GTA cash\n`
        + `🎯 ${num(gun.dmg)} damage · 3 uses · ${gun.rarity.charAt(0).toUpperCase() + gun.rarity.slice(1)} grade\n`
        + `🏦 GTA purse: ${kc((g(userDoc).money || 0))}\n`
        + `🔫 ${weaponRarityDesc(gun.rarity)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtaweapons',
    aliases: ['gtaarmoury', 'gtaguns'],
    category: 'gta',
    description: '🔫 Your armoury — the guns you own, and which one is equipped',
    usage: '!gtaweapons [gun]',
    hint: 'The guns you own and which one is in your hand. The equipped one fires in `!gtamission` and `!gtaduel`. Buy more with `!gtabuyweapon` from `!gtaweaponshop`.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaweapons', async () => {
      await react('🔫');
      const t = g(userDoc);
      if (!t.weapons.length) {
        await reply('🔫 Empty armoury. `!gtabuyweapon <name>` first.', event.messageID);
        return;
      }

      const want = String(args[0] || '').toLowerCase();
      if (!want) {
        const slots = Array.isArray(t.activeWeapons) ? t.activeWeapons : (t.activeWeapon ? [t.activeWeapon] : []);
        const rows = t.weapons.map((w) => {
          const base = WEAPON_BY_ID.get(w.id);
          if (!base) return `• ??? (${w.id})`;
          const on = slots.includes(w.id) ? ' — ▶ equipped' : '';
          return `• **${base.name}** — ${num(base.dmg)} dmg — ${num(w.ammo)} rounds${on}`;
        });
        await reply(
          `🔫 **YOUR ARMOURY (${t.weapons.length})** · CHAPTER 3: GET ARMED\n· · · · · · ·\n${rows.join('\n')}\n\n`
          + `🔧 Equipped: ${slots.length}/5 — \`!gtaweapons <gun>\` toggles one in or out.\n`
          + `📖 Full storage: \`!gtainv\``,
          event.messageID,
        );
        return;
      }

      const gun = findWeapon(want);
      const rec = gun && t.weapons.find((w) => w && w.id === gun.id);
      if (!rec) {
        await reply(`❌ You do not own that gun.`, event.messageID);
        return;
      }
      if (clamp(rec.ammo) <= 0) {
        await reply(`🈳 The ${gun.name} is dry. \`!gtamission\` or a work shift gives ammo.`, event.messageID);
        return;
      }

      // Multi-equip: up to five weapons, repeats allowed, toggle in and out.
      const slots = Array.isArray(t.activeWeapons) ? t.activeWeapons.slice() : (t.activeWeapon ? [t.activeWeapon] : []);
      const idx = slots.indexOf(rec.id);
      if (idx >= 0) {
        slots.splice(idx, 1);
      } else {
        if (slots.length >= 5) {
          await reply(`🧰 You already have 5 equipped. \`!gtaweapons <gun>\` on one of them to remove it first.`, event.messageID);
          return;
        }
        slots.push(rec.id);
      }
      t.activeWeapons = slots;
      t.activeWeapon = slots[0] || '';
      await save(userDoc);
      await reply(`▶ **${gun.name}** ${idx >= 0 ? 'unequipped' : 'equipped'} — ${num(gun.dmg)} damage, ${num(rec.ammo)} rounds. Equipped: ${slots.length}/5.`, event.messageID);
    }),
  });

// ───────────────────────────────────────────────────────────
// THE HEAT — cops, bribes, escape
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtawanted',
    aliases: ['gtawantedlevel', 'gtaheat'],
    category: 'gta',
    description: '⭐ Your wanted level — what the heat is doing, and what it costs to clear',
    usage: '!gtawanted',
    hint: 'Your wanted level, what the heat is doing to you, and what it will cost to sit still. Clear it with `!gtabribe` or let it cool one star a minute. High wanted blocks `!gtamission` payouts.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtawanted', async () => {
      await react('⭐');
      const t = g(userDoc);
      const decayLines = await refreshHeat(userDoc);
      const wanted = clamp(t.wanted);
      const hunting = t.copsHuntUntil && new Date(t.copsHuntUntil).getTime() > Date.now();
      const jailedNow = jailed(userDoc);

      let status = '🟢 **CLEAR.** Nobody is looking for you.';
      if (jailedNow) status = `🔒 **IN THE CELL.** ${jailLeft(userDoc)} minutes left.`;
      else if (wanted >= 5) status = '🚨 **FIVE STARS.** The whole department is out.';
      else if (wanted >= 3) status = '🟠 **UNIT LOOKING.** They will find you soon.';
      else if (wanted > 0) status = '🟡 **SUSPICIOUS.** They have a description, not a name.';

      const heatLines = [];
      if (wanted > 0 && t.wantedAt) {
        heatLines.push(`⏱️ Heat has been on for ${Math.max(0, Math.round((Date.now() - new Date(t.wantedAt).getTime()) / 60000))} min.`);
      }
      if (hunting) {
        const mins = Math.ceil((new Date(t.copsHuntUntil).getTime() - Date.now()) / 60000);
        const due = Math.floor((userDoc.coins || 0) * 0.5);
        heatLines.push(`🚨 **ACTIVE HUNT — ${mins} min left.** They take ${kc(due)} unless you \`!gtabribe\` or \`!gtaescape\`.`);
      }
      if (wanted >= 5) heatLines.push('💀 Five stars and a bust puts you in the cell for 10 minutes.');

      await reply(
        `⭐ **WANTED ${stars(wanted)}** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `${wanted}/5 · ${status}\n`
        + (decayLines.length ? `${decayLines.join('\n')}\n` : '')
        + (heatLines.length ? `${heatLines.join('\n')}\n` : '')
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + (wanted > 0 ? '📖 Hold still long enough and the heat cools on its own.' : '📖 Nobody is looking. Keep it that way.'),
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'mostwanted',
    aliases: ['gtamostwanted', 'mostwantedlist', 'topwanted', 'gtaheatboard'],
    category: 'gta',
    description: '🚨 Most Wanted — top 10 hunters by wanted stars, with a canvas bulletin',
    usage: '!mostwanted',
    hint: 'The ten most hunted people in iKON City, with a bounty and a canvas bulletin. Heat cools one star a minute; bribe it off all at once with `!gtabribe`. Your own wanted level shows in `!gtawanted`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'mostwanted', async () => {
      await react('🚨');
      if (!mongo.isReady()) {
        await reply('💾 The bulletin board is down right now. Try again in a minute.', event.messageID);
        return;
      }
      const hunters = await User.find({ 'gta.wanted': { $gt: 0 } })
        .sort({ 'gta.wanted': -1, 'gta.level': -1 })
        .limit(10)
        .lean();

      if (!hunters.length) {
        await reply(
          `🚨 **MOST WANTED** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + '🟢 The board is clear. Nobody is wanted right now.\n'
          + '📖 Go and start something.',
          event.messageID,
        );
        return;
      }

      const nameOf = (u) => (u.name && String(u.name).trim() ? u.name : `Hunter ${String(u.uid).slice(-4)}`);
      const rows = hunters.map((u, i) => {
        const w = g(u);
        const bounty = (clamp(w.wanted) || 0) * 150000 + (Number(u.level) || 1) * 5000;
        return {
          rank: i + 1,
          uid: String(u.uid),
          name: nameOf(u),
          stars: clamp(w.wanted),
          bounty,
          since: w.wantedAt ? new Date(w.wantedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—',
        };
      });

      const card = await cards.mostWantedCard({ rows, api });
      const top = rows[0];
      if (card) {
        await reply(
          {
            body: `🚨 **MOST WANTED — TOP 10**\n`
            + '· · · · · · ·\n'
            + `👑 ${top.name} is the most hunted · ${stars(top.stars)} · 💰 ${kc(top.bounty)} bounty\n`
            + '📖 Heat cools one star a minute. Bribe it off all at once with `!gtabribe`.\n'
            + `📖 ${story()}`,
            attachment: { type: 'image', data: { url: card } },
          },
          event.messageID,
        );
        return;
      }

      // Text fallback when the canvas binary is unavailable.
      const medals = ['🥇', '🥈', '🥉'];
      const lines = rows.map((r, i) => {
        const medal = medals[i] || `🏅${i - 2}`;
        return `${medal} **${r.name}** — ${stars(r.stars)} · 💰 ${kc(r.bounty)} bounty · since ${r.since}`;
      });
      await reply(
        `🚨 **MOST WANTED — TOP 10** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + lines.join('\n')
        + '\n📖 Heat cools one star a minute. Bribe it off all at once with `!gtabribe`.\n'
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtabribe',
    aliases: ['gtapaybribe'],
    category: 'gta',
    description: '🛡️ Bribe the cops — your wanted heat clears completely',
    usage: '!gtabribe',
    hint: 'Buys your way out of a hunt. The heat clears completely, and it is not cheap. When `!gtawanted` shows five stars, this is the fast way back to `!gtamission` and `!gtadaily`.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabribe', async () => {
      await react('🛡️');
      const t = g(userDoc);
      const decayLines = await refreshHeat(userDoc);
      if (jailed(userDoc)) {
        await reply(`🔒 **Bribery does not work through bars.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }
      const hunting = t.copsHuntUntil && new Date(t.copsHuntUntil).getTime() > Date.now();
      if (clamp(t.wanted) < 5 && !hunting) {
        await reply(`🛡️ Nobody is asking for a bribe. You are wanted ${stars(t.wanted)}.`, event.messageID);
        return;
      }

      // 20% of the wallet, on a floor, so a rich crook cannot buy silence for
      // pocket change and a broke one is not left with no way out.
      const price = Math.max(2000, Math.floor((userDoc.coins || 0) * 0.2));
      const paid = await spend(userDoc, price, 'gta:bribe', { price });
      if (!paid.ok) {
        await reply(
          `${paid.reason}\n🛡️ The bribe is ${kc(price)}. \`!gtaescape\` is free if your car is fast.`,
          event.messageID,
        );
        return;
      }

      t.wanted = 0;
      t.wantedAt = null;
      t.copsHuntUntil = null;
      await save(userDoc);

      await reply(
        `🛡️ **THE HUNT IS OFF.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + (decayLines.length ? `${decayLines.join('\n')}\n` : '')
        + `💸 -${kc(price)}\n`
        + `⭐ Wanted ${stars(0)} (0/5)\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 Nobody says anything. That is how you know it worked.`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtaescape',
    aliases: ['gtaflee', 'gtarun'],
    category: 'gta',
    description: '🏃 Outrun the police — the faster your car, the better the odds',
    usage: '!gtaescape',
    hint: 'Outrun the police. The faster the car, the better the odds — and the odds are never great. A failed escape adds wanted stars; check `!gtawanted` and `!gtabribe` if you are caught.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaescape', async () => {
      await react('🏃');
      const t = g(userDoc);
      if (jailed(userDoc)) {
        await reply(`🔒 **You are not going anywhere.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }
      await refreshHeat(userDoc); // cool the stars by elapsed minutes before the chase
      const hunting = t.copsHuntUntil && new Date(t.copsHuntUntil).getTime() > Date.now();
      if (clamp(t.wanted) < 5 && !hunting) {
        await reply(`🏃 Nobody is chasing you. Go and start something.`, event.messageID);
        return;
      }

      const rec = ownedCar(userDoc);
      const hasWeapon = t.weapons.length > 0;
      const weaponRec = ownedWeapon(userDoc);
      const weaponBase = weaponRec ? WEAPON_BY_ID.get(weaponRec.id) : null;
      const rarityMult = weaponRarityMult(userDoc);
      const level = Number(userDoc.level) || 1;

      // ── Backup: players without a car can still escape ──────────────
      // Car path: full power + nitro/tune + weapon rarity.
      // No car but weapon: on-foot/motorcycle escape, weapon luck only.
      // No car and no weapon: desperate foot chase, level + pet luck.
      let method;
      let chance;
      if (rec && !rec.crashed) {
        const pwr = carPower(userDoc);
        const bonus = (rec.nitro ? 15 : 0) + (rec.tuned ? 5 : 0) + (rarityMult - 1) * 100;
        chance = Math.max(0.02, Math.min(0.95, pwr / 1200 + bonus / 100));
        method = `🚙 ${CAR_BY_ID.get(rec.id).name} · ${num(pwr)} pwr${rec.nitro ? ' 💨' : ''}${rec.tuned ? ' 🔧' : ''}`;
      } else if (hasWeapon) {
        // On foot with a gun: luck-based, weapon rarity helps.
        chance = Math.max(0.05, Math.min(0.70, 0.15 + (rarityMult - 1) * 0.35 + Math.min(0.2, level * 0.01)));
        method = `🏃 On foot · ${weaponBase ? weaponBase.name + ' (' + weaponBase.rarity + ')' : 'weapon'}`;
      } else {
        // Desperate: nothing but nerve and level.
        chance = Math.max(0.03, Math.min(0.40, 0.05 + level * 0.02));
        method = '🏃 Bare feet (no car, no gun)';
      }

      // ── Message 1: starting ─────────────────────────────────────────
      await reply(
        `🏃 **ESCAPE — STARTING**\n`
        + '· · · · · · ·\n'
        + `${method}\n`
        + `📍 Odds ${Math.round(chance * 100)}%\n`
        + (weaponBase && hasWeapon ? `🔫 ${weaponBase.name} (${weaponBase.rarity}) — ${weaponRarityDesc(weaponBase.rarity)}\n` : '')
        + `📖 The sirens are already on you.`,
        event.messageID,
      );
      await sleep(800);

      // Wrap the outcome in try/catch so a helper that throws never leaves
      // the player hanging on the STARTING message with no result.
      let outcomeSent = false;
      try {
        t.racesLost = clamp(t.racesLost) + (Math.random() < chance ? 0 : 1);
        await save(userDoc);

        if (Math.random() < chance) {
          t.wanted = Math.max(0, clamp(t.wanted) - 2);
          t.copsHuntUntil = null;
          if (t.wanted === 0) t.wantedAt = null;
          await save(userDoc);
          await reply(
            `🏆 **YOU LOST THEM.** · CHAPTER 4: SAVAGE MODE\n`
            + '· · · · · · ·\n'
            + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
            + `🚨 The hunt is called off.\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          outcomeSent = true;
          return;
        }

        // Caught, not busted: the sentence is what a failed escape buys.
        await jail(userDoc, 10, 'gta:jail_escape');
        const loss = await failLoss(userDoc, 'gta:escape_fail');
        t.wanted = 0;
        t.wantedAt = null;
        t.copsHuntUntil = null;
        await save(userDoc);
        await reply(
          `🚔 **BOXED IN ON WHEELER AVENUE.**\n`
          + '· · · · · · ·\n'
          + `🔒 10 minutes in the cell.\n`
          + (loss ? `💸 -${kc(loss)} cleanup.\n` : '')
          + `⭐ The heat is off your record.\n`
          + (rec && !rec.crashed ? '' : '🕳️ You had nothing fast to run in.\n')
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtaescape\` hit an error and did not complete: ${err.message}`, event.messageID);
        }
      }
    }),
  });

  commands.push({
    name: 'gtabankrob',
    aliases: ['gtabank', 'gtaheistbank', 'bankrob'],
    category: 'gta',
    description: '🏦 Rob a bank — heavy heat either way, one good payout if it holds',
    usage: '!bankrob [!gtabankrob]',
    hint: 'Rob a bank. Heavy heat either way, and one good payout if it holds together. The payout goes to your GTA purse — spend it on `!gtacarshop` cars or `!gtafuel` to keep running.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabankrob', async () => {
      await react('🏦');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }

      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon to rob a bank. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }
      // A bank job is a car job: fuel burns and every third one runs the
      // repair/nitro/tune check.
      const fuel = drainFuel(userDoc, 'mission');
      if (!fuel.ok) {
        await reply(`${fuel.reason} 📖 ${story()}`, event.messageID);
        return;
      }
      const expiry = expireNitroTune(userDoc);
      if (expiry.length) {
        await reply(expiry.join('\n') + '\n\n' + story(), event.messageID);
        return;
      }

      const pwr = carPower(userDoc);
      const rarityMult = weaponRarityMult(userDoc);
      const weaponRec = ownedWeapon(userDoc);
      const weaponBase = weaponRec ? WEAPON_BY_ID.get(weaponRec.id) : null;
      // Car power scales the take and shrinks the risk. Without a car this is a
      // 65% walk into a bank on foot, which should never be tempting.
      // Weapon rarity adds up to +20% on top.
      const risk = Math.max(0.25, Math.min(0.85, 0.65 - pwr / 4000 - (rarityMult - 1) * 0.15));
      const payout = rand(800000, 2000000) * rarityMult;

      // ── Message 1: starting ─────────────────────────────────────────
      await reply(
        `🏦 **THE BANK — STARTING**\n`
        + '· · · · · · ·\n'
        + `📍 Risk ${Math.round(risk * 100)}% · ⭐ +2 stars minimum\n`
        + `💵 Target: ${kc(Math.floor(payout))}\n`
        + (weaponBase ? `🔫 ${weaponBase.name} (${weaponBase.rarity}) — ${weaponRarityDesc(weaponBase.rarity)}\n` : '')
        + `📖 ${story()}`,
        event.messageID,
      );

      // ── Simulate steps (no extra messages, just timing) ─────────────
      for (const step of ['Case the front...', 'The teller stops talking...', 'Back to the car...', 'Running the checkpoints...']) {
        await sleep(650);
      }

      // Wrap the outcome in try/catch so a helper that throws never leaves
      // the player hanging on the STARTING message with no result.
      let outcomeSent = false;
      try {
        await addWanted(userDoc, 2);
        if (Math.random() < risk) {
          await jail(userDoc, 5, 'gta:jail_bank');
          const loss = await failLoss(userDoc, 'gta:bankrob_fail');
          await save(userDoc);
          await reply(
            `🚔 **YOU GOT THE DOOR BUT NOT THE STREET.**\n`
            + '· · · · · · ·\n'
            + `🔒 5 minutes in the cell.\n`
            + `💸 Nothing taken.\n`
            + (loss ? `💸 -${kc(loss)} cleanup.\n` : '')
            + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          outcomeSent = true;
          return;
        }

        const pet = await petBonus(userDoc);
        let reward = Math.floor(payout * pet.mult);
        const tax = await cartelTax(userDoc, event, reward);
        const net = Math.max(0, reward - tax);

        await earn(userDoc, net, 'gta:bankrob', { reward: net });
        await bank(userDoc, net);
        await warScore(userDoc, event, net);
        const ups = await grantXp(userDoc, 1000);

        await reply(
          `💰 **THE VAULT WAS LIGHT.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💵 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}${rarityMult > 1 ? ` · ${Math.round((rarityMult - 1) * 100)}% weapon bonus` : ''}\n`
          + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
          + `🎖️ XP +1000${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🏦 GTA purse: ${kc((g(userDoc).money || 0))}\n`
          + (pet.note ? `${pet.note}\n` : '')
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtabankrob\` hit an error and did not pay out: ${err.message}`, event.messageID);
        }
      }
    }),
  });

// ───────────────────────────────────────────────────────────
// HONEST WORK AND THE BIG ONE
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtaheist',
    aliases: ['gtajob', 'gtathejob'],
    category: 'gta',
    description: '🎩 The big heist — once a day, 40% bust rate, huge payout',
    usage: '!heist [!gtaheist]',
    hint: 'The big one: once a day, a 40% bust rate, and a payout that makes the risk worth it. Win or lose, the heat goes up — check `!gtawanted` and `!gtabribe` before your next `!gtamission`.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaheist', async () => {
      await react('🎩');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }
      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon for the big heist. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }
      // A heist is a car job: it burns fuel and, every third one, is when the
      // repair/expiry check fires.
      const fuel = drainFuel(userDoc, 'mission');
      if (!fuel.ok) {
        await reply(`${fuel.reason} 📖 ${story()}`, event.messageID);
        return;
      }
      const expiry = expireNitroTune(userDoc);
      if (expiry.length) {
        await reply(expiry.join('\n') + '\n\n' + story(), event.messageID);
        return;
      }
      // Once a day, and the stamp is only written on completion. Otherwise a
      // busted player is locked out until the cooldown expires anyway, which is
      // a confusing way to discover the rule.
      if (t.lastHeist && Date.now() - new Date(t.lastHeist).getTime() < 86400000) {
        const hrs = Math.ceil((86400000 - (Date.now() - new Date(t.lastHeist).getTime())) / 3600000);
        await reply(`🎩 **You have already done this one today.** Come back in ${hrs} hour(s).`, event.messageID);
        return;
      }

      const pwr = carPower(userDoc);
      const rarityMult = weaponRarityMult(userDoc);
      const weaponRec = ownedWeapon(userDoc);
      const weaponBase = weaponRec ? WEAPON_BY_ID.get(weaponRec.id) : null;
      const risk = Math.max(0.15, Math.min(0.75, 0.40 - pwr / 6000 - (rarityMult - 1) * 0.2));

      // ── Message 1: starting ─────────────────────────────────────────
      await reply(
        `🎩 **THE BIG JOB — STARTING**\n`
        + '· · · · · · ·\n'
        + `📍 Risk ${Math.round(risk * 100)}% · Payout ${kc(1500000)} - ${kc(4000000)}\n`
        + (weaponBase ? `🔫 ${weaponBase.name} (${weaponBase.rarity}) — ${weaponRarityDesc(weaponBase.rarity)}\n` : '')
        + `📖 Everyone gets one good idea a year.`,
        event.messageID,
      );

      // ── Simulate steps (no extra messages, just timing) ─────────────
      for (const step of ['The plan takes four minutes...', 'The van is loaded...', 'The whole job is on one minute...', 'And it is now that minute.']) {
        await sleep(700);
      }

      // Wrap the outcome in try/catch so a helper that throws never leaves
      // the player hanging on the STARTING message with no result.
      let outcomeSent = false;
      try {
        t.lastHeist = new Date();
        await save(userDoc);

        if (Math.random() < risk) {
          await jail(userDoc, 15, 'gta:jail_heist');
          await addWanted(userDoc, 3);
          const loss = await failLoss(userDoc, 'gta:heist_fail');
          await save(userDoc);
          await reply(
            `🚔 **THE JOB WAS A SETUP.**\n`
            + '· · · · · · ·\n'
            + `🔒 15 minutes in the cell.\n`
            + (loss ? `💸 -${kc(loss)} cleanup.\n` : '')
            + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
          outcomeSent = true;
          return;
        }

        const pet = await petBonus(userDoc);
        let reward = rand(2500000, 6000000);
        reward = Math.floor(reward * pet.mult * rarityMult);
        const tax = await cartelTax(userDoc, event, reward);
        const net = Math.max(0, reward - tax);

        await earn(userDoc, net, 'gta:heist', { reward: net });
        await bank(userDoc, net);
        await warScore(userDoc, event, net);
        const ups = await grantXp(userDoc, 2000);

        await reply(
          `🎩 **CLEAN.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}${rarityMult > 1 ? ` · ${Math.round((rarityMult - 1) * 100)}% weapon bonus` : ''}\n`
          + `🎖️ XP +2000${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🏦 GTA purse: ${kc((g(userDoc).money || 0))}\n`
          + `📅 The van is a write-off. Another one will do.\n`
          + (pet.note ? `${pet.note}\n` : '')
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtaheist\` hit an error and did not pay out: ${err.message}`, event.messageID);
        }
      }
    }),
  });

  commands.push({
    name: 'gtawork',
    aliases: ['gtajobshift', 'gtashift', 'joblist'],
    category: 'gta',
    description: '🔧 Legal work — up to 10 jobs, pick one. Small money, zero heat',
    usage: '!gtawork list | !gtawork <job>',
    hint: 'Ten legal jobs. `!gtawork list` shows them all; `!gtawork <job>` does one. Small money, not one star of heat — the safe half of the earn → `!gtabuycar` → `!gtamission` loop.',
    cooldown: 900,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtawork', async () => {
      await react('🔧');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const JOBS = {
        miner: { emoji: '⛏️', name: 'Quarry Shift', pay: 6000, xp: 120, ammo: 5, desc: 'Digging ore for the company.' },
        fisher: { emoji: '🎣', name: 'Dock Fisher', pay: 5000, xp: 100, ammo: 5, desc: 'Casting lines off the pier.' },
        cleaner: { emoji: '🧹', name: 'Street Cleaner', pay: 4000, xp: 90, ammo: 0, desc: 'Sweeping up after everyone else.' },
        driver: { emoji: '🚚', name: 'Courier Driver', pay: 7000, xp: 130, ammo: 5, desc: 'Moving boxes, no questions.' },
        cook: { emoji: '🍳', name: 'Food Stall Cook', pay: 4500, xp: 95, ammo: 0, desc: 'Flipping burgers for the crowd.' },
        guard: { emoji: '🛡️', name: 'Shop Guard', pay: 8000, xp: 150, ammo: 5, desc: 'Standing outside a shop, looking intimidating.' },
        laborer: { emoji: '🧱', name: 'Construction Laborer', pay: 5500, xp: 110, ammo: 0, desc: 'Hauling materials up stairs.' },
        cashier: { emoji: '💳', name: 'Store Cashier', pay: 5000, xp: 100, ammo: 0, desc: 'Ringing up purchases, ringing up trouble.' },
        mechanic: { emoji: '🔧', name: 'Parts Mechanic', pay: 7500, xp: 140, ammo: 5, desc: 'Fixing the very things you steal.' },
        pilot: { emoji: '✈️', name: 'Airfield Tug', pay: 9000, xp: 170, ammo: 10, desc: 'Towing planes that do not want to move.' },
      };

      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'list' || !sub) {
        const lines = Object.entries(JOBS).map(([id, j]) => `• ${j.emoji} **${j.name}** (\`${id}\`) — ${kc(j.pay)} · ${j.desc}`);
        await reply(
          `🔧 **LEGAL WORK BOARD (10 JOBS)** · CHAPTER 1: START\n`
          + '· · · · · · ·\n'
          + lines.join('\n')
          + '\n\n💡 Do one: `!gtawork <job>`\n'
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const job = JOBS[sub];
      if (!job) {
        await reply(`❌ Unknown job \`${sub}\`. \`!gtawork list\` shows all 10.`, event.messageID);
        return;
      }

      await earn(userDoc, job.pay, 'gta:work', { job: sub });
      await bank(userDoc, job.pay);
      await grantXp(userDoc, job.xp);
      if (job.ammo) await giveAmmo(userDoc, job.ammo);

      await reply(
        `🔧 **${job.name.toUpperCase()} — DONE.** · CHAPTER 1: START\n`
        + '· · · · · · ·\n'
        + `💼 +${kc(job.pay)}\n`
        + (job.ammo ? `🔫 +${job.ammo} rounds\n` : '')
        + `🎖️ XP +${job.xp}\n`
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5) — unchanged\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${job.desc}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtadaily',
    aliases: ['gtaclaim', 'gtabonus', 'daily'],
    category: 'gta',
    description: '🎁 Daily GTA payout — scales with your level, worth more later',
    usage: '!daily [!gtadaily]',
    hint: 'The daily payout scales with your level, so it is worth more later than now. Collect every day — it is the steady half of the earn → `!gtabuycar` → `!gtamission` → `!gtafuel` economy loop.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtadaily', async () => {
      await react('🎁');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const readyAt = t.dailyAt ? new Date(t.dailyAt).getTime() + 86400000 : 0;
      if (readyAt > Date.now()) {
        const hrs = Math.ceil((readyAt - Date.now()) / 3600000);
        await reply(`🎁 **Already claimed.** Next one in ${hrs} hour(s).`, event.messageID);
        return;
      }

      // 2000 + 500 per level. At level 10 that is a thousand more than the
      // legal shift, which is the reason to keep levelling.
      const reward = 4000 + clamp(t.level) * 1000;
      t.dailyAt = new Date();
      await save(userDoc);

      // Wrap the payout in try/catch so a helper that throws never leaves
      // the player with no reply at all.
      let outcomeSent = false;
      try {
        await earn(userDoc, reward, 'gta:daily', { reward });
        await bank(userDoc, reward);
        const ups = await grantXp(userDoc, 200);

        await reply(
          `🎁 **DAILY.** · CHAPTER 1: START\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(reward)} (level ${t.level})\n`
          + `🎖️ XP +200${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        outcomeSent = true;
      } catch (err) {
        if (!outcomeSent) {
          await reply(`⚠️ \`gtadaily\` hit an error and did not pay out: ${err.message}`, event.messageID);
        }
      }
    }),
  });

// ───────────────────────────────────────────────────────────
// RACING AND PVP
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtarace',
    aliases: ['gtaracing', 'gtastreetrace'],
    category: 'gta',
    description: '🏁 Street race — 300 stake, the faster car usually wins',
    usage: '!gtarace [bet]',
    hint: 'A street race with a 300 stake. The faster car usually wins — and "usually" is doing work there. Wins pay into your GTA purse; spend on `!gtacarshop` upgrades or `!gtatune`.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarace', async () => {
      await react('🏁');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const sub = (args[0] || '').toLowerCase();

      // ── competition: !gtarace join — open a stake lobby ──────────
      if (sub === 'join') {
        const existing = gtaraceLobbies.get(event.threadID);
        if (existing && !existing.resolved && Date.now() < existing.startedAt + 15000) {
          await reply('🏁 A race lobby is already open in this thread. `!gtarace race` to join it.', event.messageID);
          return;
        }
        if (existing) gtaraceLobbies.delete(event.threadID);

        const rec = ownedCar(userDoc);
        if (!rec) {
          await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
          return;
        }
        const base = CAR_BY_ID.get(rec.id);
        if (!base) {
          await reply('🔑 That car is not in the registry.', event.messageID);
          return;
        }
        if (rec.crashed) {
          await reply(`💥 The ${base.name} is on a lift. \`!gtarepair\` first.`, event.messageID);
          return;
        }
        if (clamp(rec.fuel) <= 0) {
          await reply(`⛽ The ${base.name} is dry. \`!gtafuel\` first.`, event.messageID);
          return;
        }

        let stake = Math.floor(clamp(args[1]) / 50) * 50;
        if (!stake) stake = 300;
        stake = Math.max(50, Math.min(5000, stake));
        if (stake > (userDoc.coins || 0)) {
          await reply(`💸 You cannot cover a ${kc(stake)} stake. You have ${kc(userDoc.coins)}.`, event.messageID);
          return;
        }

        const lobby = {
          threadID: event.threadID,
          starter: String(userDoc.uid),
          starterName: userDoc.name,
          stake,
          startedAt: Date.now(),
          resolved: false,
          participants: [{
            uid: String(userDoc.uid),
            name: userDoc.name,
            carId: rec.id,
            power: carPower(userDoc),
            stake,
          }],
        };
        gtaraceLobbies.set(event.threadID, lobby);

        await reply(
          `🏁 **GT RACE LOBBY OPEN**\n`
          + '· · · · · · ·\n'
          + `🚙 Host: ${userDoc.name} — ${base.name} (${num(carPower(userDoc))} pwr)\n`
          + `💰 Stake: ${kc(stake)} each\n`
          + `👥 ${lobby.participants.length}/5 joined\n`
          + `⏳ Race starts in 15 seconds or when 5 join. Type \`!gtarace race\` to enter.\n`
          + `📖 ${story()}`,
          event.messageID,
        );

        // Auto-start after 15s or when the 5th player joins.
        (async () => {
          while (Date.now() - lobby.startedAt < 15000 && lobby.participants.length < 5 && !lobby.resolved) {
            await sleep(1000);
          }
          if (lobby.resolved) return;
          const live = gtaraceLobbies.get(event.threadID);
          if (!live || live.resolved || live !== lobby) return;
          live.resolved = true;
          await resolveGtaRace(event, live, reply);
          gtaraceLobbies.delete(event.threadID);
          for (const p of live.participants) cooldown.clear(String(p.uid), 'gtarace');
        })();
        return;
      }

      // ── competition: !gtarace race — join an open lobby ──────────
      if (sub === 'race') {
        const lobby = gtaraceLobbies.get(event.threadID);
        if (!lobby || lobby.resolved || Date.now() >= lobby.startedAt + 15000) {
          if (lobby) gtaraceLobbies.delete(event.threadID);
          await reply('⏳ No open race lobby in this thread. Start one with `!gtarace join`.', event.messageID);
          return;
        }
        if (lobby.participants.some((p) => String(p.uid) === String(userDoc.uid))) {
          await reply('🏁 You are already in that race.', event.messageID);
          return;
        }
        if (lobby.participants.length >= 5) {
          await reply('🏁 That race is full (5/5). Wait for it to start.', event.messageID);
          return;
        }

        const rec = ownedCar(userDoc);
        if (!rec) {
          await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
          return;
        }
        const base = CAR_BY_ID.get(rec.id);
        if (!base) {
          await reply('🔑 That car is not in the registry.', event.messageID);
          return;
        }
        if (rec.crashed) {
          await reply(`💥 The ${base.name} is on a lift. \`!gtarepair\` first.`, event.messageID);
          return;
        }
        if (clamp(rec.fuel) <= 0) {
          await reply(`⛽ The ${base.name} is dry. \`!gtafuel\` first.`, event.messageID);
          return;
        }
        if (lobby.stake > (userDoc.coins || 0)) {
          await reply(`💸 You cannot cover the ${kc(lobby.stake)} stake. You have ${kc(userDoc.coins)}.`, event.messageID);
          return;
        }

        lobby.participants.push({
          uid: String(userDoc.uid),
          name: userDoc.name,
          carId: rec.id,
          power: carPower(userDoc),
          stake: lobby.stake,
        });
        gtaraceLobbies.set(event.threadID, lobby);

        await reply(
          `🏁 **JOINED THE RACE**\n`
          + '· · · · · · ·\n'
          + `🚙 ${userDoc.name} — ${base.name} (${num(carPower(userDoc))} pwr)\n`
          + `👥 ${lobby.participants.length}/5 joined\n`
          + `⏳ Starts when 5 join or 15s elapse.\n`
          + `📖 ${story()}`,
          event.messageID,
        );

        if (lobby.participants.length >= 5) {
          const live = gtaraceLobbies.get(event.threadID);
          if (live && !live.resolved && live === lobby) {
            live.resolved = true;
            await resolveGtaRace(event, live, reply);
            gtaraceLobbies.delete(event.threadID);
            for (const p of live.participants) cooldown.clear(String(p.uid), 'gtarace');
          }
        }
        return;
      }

      // ── solo: !gtarace (no args) vs AI ───────────────────────────
      if (!t.weapons.length) {
        await reply('❌ You need a weapon to race for stakes. `!gtabuyweapon` first.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }

      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtainv equip` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (rec.crashed) {
        await reply(`💥 The ${base.name} is on a lift. \`!gtarepair\` first.`, event.messageID);
        return;
      }

      // Floor 50, ceiling 5000, and never more than the player actually has.
      let stake = Math.floor(clamp(args[0]) / 50) * 50;
      if (!stake) stake = 300;
      stake = Math.max(50, Math.min(5000, stake));
      if (stake > (userDoc.coins || 0)) {
        await reply(`💸 You cannot cover a ${kc(stake)} stake. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }

      const pwr = carPower(userDoc);
      const rarityMult = weaponRarityMult(userDoc);
      const weaponRec = ownedWeapon(userDoc);
      const weaponBase = weaponRec ? WEAPON_BY_ID.get(weaponRec.id) : null;
      const nitroBonus = (rec.nitro ? 15 : 0) + (rec.tuned ? 5 : 0);
      // 45% at the bottom of the range, 95% on a maxed Phantom Prime.
      const chance = Math.max(0.35, Math.min(0.95, 0.45 + (pwr - 300) / 1600 + nitroBonus / 100 + (rarityMult - 1) * 0.15));

      // ── Message 1: starting ─────────────────────────────────────────
      await reply(
        `🏁 **STREET RACE — STARTING**\n`
        + '· · · · · · ·\n'
        + `🚙 ${base.name} · ${num(pwr)} pwr\n`
        + `💰 Staked: ${kc(stake)}\n`
        + (weaponBase ? `🔫 ${weaponBase.name} (${weaponBase.rarity}) — ${weaponRarityDesc(weaponBase.rarity)}\n` : '')
        + `📖 Two lanes, one working brake light.`,
        event.messageID,
      );
      await sleep(700);

      const won = Math.random() < chance;
      if (won) {
        t.racesWon = clamp(t.racesWon) + 1;
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.raceWins = (userDoc.rpg.stats.raceWins || 0) + 1;
        await save(userDoc);
        const payout = Math.floor(stake * rarityMult);
        await earn(userDoc, payout, 'gta:race_win', { stake, rarityMult });
        await bank(userDoc, payout);
        await warScore(userDoc, event, payout);
        await grantXp(userDoc, 200);
        // ── Message 2: win outcome ────────────────────────────────────
        await reply(
          `🏆 **YOU TOOK THE RACE.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(payout)}${rarityMult > 1 ? ` · ${Math.round((rarityMult - 1) * 100)}% weapon bonus` : ''}\n`
          + `🏁 Record: ${t.racesWon}W/${t.racesLost}L\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🏦 GTA purse: ${kc((g(userDoc).money || 0))}`,
          event.messageID,
        );
        return;
      }

      t.racesLost = clamp(t.racesLost) + 1;
      await save(userDoc);
      const paid = await spend(userDoc, stake, 'gta:race_loss', { stake });
      // ── Message 2: loss outcome ─────────────────────────────────────
      await reply(
        `💥 **YOU LOST THE RACE.**\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(stake)}${paid.ok ? '' : ' (you could not cover it)'}\n`
        + `🏁 Record: ${t.racesWon}W/${t.racesLost}L\n`
        + `📖 The other car did not have a working brake light either.`,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // MULTIPLAYER STREET RACE — lobby opens, 10s join window, then green light
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'carrace',
    aliases: ['race', 'streetrace'],
    category: 'gta',
    description: '🏁 Street race lobby — anyone with a usable car can join, starts in 10 seconds',
    usage: '!carrace | !carrace join',
    hint: 'Start a lobby with `!carrace`. Others join with `!carrace join`. After 10 seconds the race resolves — higher power wins more often, but luck matters. Free entry, car required. The winner takes the pot — a good reason to `!gtatune` first.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'carrace', async () => {
      await react('🏁');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      const rec = ownedCar(userDoc);
      if (!rec || rec.crashed) {
        await reply('🔑 You need a usable car. `!gtainv equip` to pick one, `!gtarepair` if it is crashed.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (!base) {
        await reply('🔑 That car is not in the registry.', event.messageID);
        return;
      }

      const existing = cache.getPendingGame('carrace', event.threadID, 'lobby');

      // ── no lobby: open one ───────────────────────────────────
      if (!existing) {
        const lobby = {
          initiator: String(userDoc.uid),
          initiatorName: userDoc.name,
          threadID: event.threadID,
          participants: [{
            uid: String(userDoc.uid),
            name: userDoc.name,
            id: rec.id,
            power: carPower(userDoc),
          }],
          createdAt: Date.now(),
          expiresAt: Date.now() + 10 * 1000,
          resolved: false,
        };
        cache.putPendingGame('carrace', event.threadID, 'lobby', {
          ...lobby,
          expires: lobby.expiresAt,
        });

        // Resolve after 10 seconds.
        setTimeout(async () => {
          const live = cache.getPendingGame('carrace', event.threadID, 'lobby');
          if (!live || live.resolved) return;
          live.resolved = true;
          await resolveCarRace(event, live, reply);
          cache.takePendingGame('carrace', event.threadID, 'lobby');
        }, 10 * 1000);

        await reply(
          `🏁 **STREET RACE LOBBY OPEN**\n`
          + '· · · · · · ·\n'
          + `🚙 Host: ${userDoc.name} — ${base.name} (${num(carPower(userDoc))} pwr)\n`
          + `⏳ Joins for 10 seconds. Type \`!carrace join\` to enter.\n`
          + `🚗 You need a usable car to join. Free entry.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // ── lobby exists: join it ────────────────────────────────
      const lobby = existing;
      if (Date.now() >= lobby.expiresAt || lobby.resolved) {
        cache.takePendingGame('carrace', event.threadID, 'lobby');
        await reply('⏳ That race already started or is over. Start a new one with `!carrace`.', event.messageID);
        return;
      }
      if (lobby.participants.some((p) => String(p.uid) === String(userDoc.uid))) {
        await reply('🏁 You are already in that race.', event.messageID);
        return;
      }

      lobby.participants.push({
        uid: String(userDoc.uid),
        name: userDoc.name,
        id: rec.id,
        power: carPower(userDoc),
      });
      cache.putPendingGame('carrace', event.threadID, 'lobby', {
        ...lobby,
        expires: lobby.expiresAt,
      });

      await reply(
        `🏁 **JOINED THE RACE**\n`
        + '· · · · · · ·\n'
        + `🚙 ${userDoc.name} — ${base.name} (${num(carPower(userDoc))} pwr)\n`
        + `👥 ${lobby.participants.length} racers so far\n`
        + `⏳ Starts in ${Math.ceil((lobby.expiresAt - Date.now()) / 1000)}s\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtaduel',
    aliases: ['gtacarduel', 'gta1v1'],
    category: 'gta',
    description: '⚔️ Car duel against another player — the better car takes the pot',
    usage: '!gtaduel @user',
    hint: 'Your car against somebody else\'s. The better car takes it, and the pot goes with it. A tuned car from `!gtatune` and nitro from `!gtanitro` tilt the odds — the winner earns, the loser pays.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaduel', async () => {
      await react('⚔️');
      const mine = g(userDoc);
      if (!mine.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      const foe = await targetOr(reply, event.messageID, args[0], event, 'gtaduel', api);
      if (!foe) return;
      if (String(foe.uid) === String(userDoc.uid)) {
        await reply('⚔️ You cannot duel yourself. The police tried that too.', event.messageID);
        return;
      }

      const theirs = g(foe);
      if (!theirs.started) {
        await reply(`⚔️ ${foe.name} is not in the life yet. They have to \`!gtastart\` first.`, event.messageID);
        return;
      }

      const myRec = ownedCar(userDoc);
      const foRec = ownedCar(foe);
      if (!myRec || myRec.crashed) {
        await reply('🔑 You have no usable car. `!gtainv equip` then `!gtarepair`.', event.messageID);
        return;
      }
      if (!foRec || foRec.crashed) {
        await reply(`🔑 ${foe.name} has no usable car. Nothing to duel.`, event.messageID);
        return;
      }

      const myPwr = carPower(userDoc);
      const foPwr = carPower(foe);
      await reply(
        `⚔️ **DUEL** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `🚙 ${CAR_BY_ID.get(myRec.id).name} — ${num(myPwr)} pwr\n`
        + `vs\n`
        + `🚙 ${CAR_BY_ID.get(foRec.id).name} — ${num(foPwr)} pwr\n`
        + `💀 Loser gets 2 stars and a fine.`,
        event.messageID,
      );
      await sleep(800);

      const total = myPwr + foPwr || 1;
      const won = Math.random() < myPwr / total;

      if (won) {
        mine.racesWon = clamp(mine.racesWon) + 1;
        await save(userDoc);
        const fine = 1500;
        const took = await spend(foe, fine, 'gta:duel_fine', { from: userDoc.name });
        if (took.ok) {
          await earn(userDoc, fine, 'gta:duel_win', { from: foe.name });
          await bank(userDoc, fine);
        }
        await addWanted(foe, 2);
        await addWanted(userDoc, 1);
        await save(foe);
        await reply(
          `🏆 **YOU TOOK THE RACE.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `${foe.name} pays ${kc(fine)}${took.ok ? '' : ' — they cannot cover it'}.\n`
          + `⭐ They are wanted ${stars(foe.gta.wanted)} (${foe.gta.wanted}/5)\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      mine.racesLost = clamp(mine.racesLost) + 1;
      await save(userDoc);
      const fine = 1500;
      const took = await spend(userDoc, fine, 'gta:duel_fine', { from: foe.name });
      if (took.ok) {
        await earn(foe, fine, 'gta:duel_win', { from: userDoc.name });
        await bank(foe, fine);
      }
      await addWanted(userDoc, 2);
      await addWanted(foe, 1);
      await save(foe);
      await reply(
        `💥 **YOU LOST THE DUEL.**\n`
        + '· · · · · · ·\n'
        + `💸 Fine: ${kc(fine)}${took.ok ? '' : ' — you cannot cover it'}\n`
        + `⭐ Wanted ${stars(mine.wanted)} (${mine.wanted}/5)\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

// ───────────────────────────────────────────────────────────
// CARTEL CREATE — start a cartel in this chat
// ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtacreate',
    aliases: ['cartelcreate', 'gtafound'],
    category: 'gta',
    description: '💀 Create a cartel in this chat — you are the founder',
    usage: '!gtacreate <name>',
    hint: 'Found a cartel. Only one cartel per chat. You become the founder and pay the 10% mission tax into the vault. The vault funds `!gtawar` and `!gtaheist` payouts for members.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gtacreate', async () => {
      await react('💀');
      if (!event.isGroup) {
        await reply('💀 Cartels need a group chat.', event.messageID);
        return;
      }
      if (!await permissions.canModerate(api, event)) {
        await reply('💀 **Only a chat admin can found a cartel.**', event.messageID);
        return;
      }
      const name = String(args[0] || '').trim();
      if (!name || name.length < 2 || name.length > 30) {
        await reply('❌ Cartel name must be 2–30 characters: `!gtacreate <name>`.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group) {
        await reply('💀 I cannot read this chat.', event.messageID);
        return;
      }
      if (group.cartel && group.cartel.name) {
        await reply(`💀 This chat already has a cartel: **${group.cartel.name}**.`, event.messageID);
        return;
      }
      group.cartel.name = name;
      group.cartel.founder = String(event.senderID);
      group.cartel.members = [{ uid: String(event.senderID), name: userDoc.name, joined: new Date() }];
      try { await group.save(); } catch { /* the cartel still reports */ }
      const mine = g(userDoc);
      mine.cartel = name;
      await save(userDoc);
      await ledger(userDoc.uid, 'gta:cartel_found', 0, userDoc.coins, { cartel: name });
      await reply(
        `💀 **CARTEL FOUNDED: ${name.toUpperCase()}** · CHAPTER 4: SAVAGE MODE\n` + '· · · · · · ·\n'
        + `👑 Founder: ${userDoc.name}\n`
        + `👥 Members: 1\n`
        + `🏦 Vault: 0 K-Cash\n`
        + `💸 10% of mission payouts flows into the vault.\n`
        + `📖 Others join with \`!gtacjoin\`.` + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // CARTEL JOIN — join this chat's cartel
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'gtacjoin',
    aliases: ['carteljoin', 'gtajoin'],
    category: 'gta',
    description: "💀 Join this chat's cartel — pay the 10% tax, share the vault",
    usage: '!gtacjoin',
    hint: 'Join the cartel in this chat. Your 10% mission tax goes to the cartel vault. The vault is what `!gtawar` fights over and `!gtaheist` pays into.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacjoin', async () => {
      await react('💀');
      if (!event.isGroup) {
        await reply('💀 Cartels are group-only.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) {
        await reply('💀 **No cartel here.** Found one with `!gtacreate <name>`.', event.messageID);
        return;
      }
      const mine = g(userDoc);
      if (mine.cartel === group.cartel.name) {
        await reply(`💀 You are already in ${group.cartel.name}.`, event.messageID);
        return;
      }
      if (!Array.isArray(group.cartel.members)) group.cartel.members = [];
      const already = group.cartel.members.some((m) => String(m.uid) === String(event.senderID));
      if (!already) {
        group.cartel.members.push({ uid: String(event.senderID), name: userDoc.name, joined: new Date() });
      }
      try { await group.save(); } catch { /* the membership still reports */ }
      mine.cartel = group.cartel.name;
      await save(userDoc);
      await ledger(userDoc.uid, 'gta:cartel_join', 0, userDoc.coins, { cartel: group.cartel.name });
      await reply(
        `💀 **Joined ${group.cartel.name.toUpperCase()}** · CHAPTER 4: SAVAGE MODE\n` + '· · · · · · ·\n'
        + `👥 Members: ${group.cartel.members.length}\n`
        + `🏦 Vault: ${kc(group.cartel.vault)}\n`
        + `💸 Your 10% mission tax now goes to the cartel vault.\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
// CARTEL AND WAR
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtacartel',
    aliases: ['gtacrew', 'gtagang'],
    category: 'gta',
    description: '💀 The cartel in this chat — vault, members, and the 10% mission tax',
    usage: '!gtacartel',
    hint: 'The cartel in this chat: its vault, its members, and the 10% tax they take. The vault is what `!gtawar` fights over and `!gtaheist` pays into.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gtacartel', async () => {
      await react('💀');
      if (!event.isGroup) {
        await reply('💀 There is no cartel in a DM. Run this in the group chat.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      const cartel = group && group.cartel;
      if (!cartel || !cartel.name) {
        await reply('💀 **No cartel here.** This chat has not set one up.', event.messageID);
        return;
      }

      const outcome = await resolveWar(group);
      if (outcome) {
        await reply(`${outcome}\n📖 ${story()}`, event.messageID);
      }

      const mine = g(userDoc);
      const isFounder = String(cartel.founder) === String(userDoc.uid);
      const isMember = mine.cartel === cartel.name
        || (Array.isArray(cartel.members) && cartel.members.some((m) => String(m.uid) === String(userDoc.uid)));
      // The founder's name, not their uid. This line is who to ask when the
      // cartel needs something, and a 15-digit number cannot be asked anything.
      let founder = '';
      if (isFounder) founder = 'you';
      else if (cartel.founder) {
        founder = await cards.realName({ uid: cartel.founder }, api);
      }
      if (!founder) founder = cartel.founder || 'unknown';
      const war = cartel.warEnds ? new Date(cartel.warEnds).getTime() - Date.now() : 0;
      const taxPaid = isMember ? ' — you pay the 10%' : '';

      await reply(
        `💀 **CARTEL: ${String(cartel.name).toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `🏦 Vault: ${kc(cartel.vault)}\n`
        + `👥 Members: ${num((cartel.members || []).length)}\n`
        + `👑 Founder: ${founder}\n`
        + `⚔️ War: ${war > 0 ? `running, ${Math.ceil(war / 60000)} min left` : 'none running'}\n`
        + `💸 Tax: 10% of every mission payout goes here${taxPaid}.\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtawar',
    aliases: ['gtacartelwar', 'gtagangwar'],
    category: 'gta',
    description: '⚔️ Declare a cartel war — 30 minutes, first to the higher score',
    usage: '!gtawar',
    hint: 'A cartel war against another group. Thirty minutes, and first to the higher score takes the vault. Score with `!gtarace` or `!gtabankrob` — the cartel economy lives or dies here.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'gtawar', async () => {
      await react('⚔️');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'status') {
        const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
        const cartel = group && group.cartel;
        if (!cartel || !cartel.warEnds) { await reply('⚔️ No war running in this chat.', event.messageID); return; }
        const left = Math.max(0, Math.ceil((new Date(cartel.warEnds).getTime() - Date.now()) / 60000));
        await reply('⚔️ **WAR STATUS**\\n· · · · · · ·\\nCartel: ' + cartel.name + '\\nTime left: ' + left + ' min\\nVault: ' + kc(cartel.vault), event.messageID);
        return;
      }
      if (!event.isGroup) {
        await reply('⚔️ Wars need a group chat to happen in.', event.messageID);
        return;
      }
      const t = g(userDoc);

      // Admin only: a bot admin from ADMIN_IDS/OWNER_ID, or an admin of this
      // chat. A war is expensive for everyone in the chat, so it is not a thing
      // any member can start.
      //
      // This used to read `event.senderID === userDoc.uid`, which is always
      // true — userDoc IS the sender's own profile — so every member could start
      // a war. canModerate() is the one place "is this person an admin here" is
      // decided, so no command can re-derive it and get it tautologically true.
      if (!await permissions.canModerate(api, event)) {
        await reply('⚔️ **Only an admin can start a war.**', event.messageID);
        return;
      }

      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group) {
        await reply('💀 I cannot read this chat.', event.messageID);
        return;
      }
      if (!group.cartel || !group.cartel.name) {
        await reply('💀 **There is no cartel here to fight for.**', event.messageID);
        return;
      }
      if (group.cartel.warEnds && new Date(group.cartel.warEnds).getTime() > Date.now()) {
        const mins = Math.ceil((new Date(group.cartel.warEnds).getTime() - Date.now()) / 60000);
        await reply(`⚔️ **A war is already running.** ${mins} min left.`, event.messageID);
        return;
      }

      // Count the members to see if anybody is actually home to fight.
      let members = [];
      try {
        const m = await api.getThreadMembers(event.threadID);
        members = m || [];
      } catch { members = []; }
      if (members.length < 2) {
        await reply('⚔️ **Not enough people here to fight.** Two members minimum.', event.messageID);
        return;
      }

      const war = 30 * 60 * 1000;
      group.cartel.warEnds = new Date(Date.now() + war);
      group.cartel.warScores = [];
      group.cartel.warWinner = '';
      group.cartel.warWinnerName = '';
      try { await group.save(); } catch { /* reply still reports */ }

      await reply(
        `⚔️ **WAR DECLARED.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `💀 ${String(group.cartel.name).toUpperCase()} against everyone.\n`
        + `⏱️ 30 minutes on the clock.\n`
        + `👥 ${members.length} people are in this chat.\n`
        + `🎯 Any member can score with \`!gtarace\` or \`!gtabankrob\`. First side to the higher score takes the vault.\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

// ───────────────────────────────────────────────────────────
// THE BOARD
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtarank',
    aliases: ['gtamyrank', 'gtaposition'],
    category: 'gta',
    description: '📍 Your rank on the GTA board — against everyone',
    usage: '!gtarank',
    hint: 'Where you sit on that board, against everybody else. Ranked by level then money — the same ordering `!gtastats` and `!mostwanted` use.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarank', async () => {
      await react('📍');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (!mongo.isReady()) {
        await reply('📍 No rank without the database. Try again shortly.', event.messageID);
        return;
      }

      // Count everyone strictly ahead of the player on the same ordering the
      // board uses, so the position agrees with the listing above it.
      let ahead = 0;
      let total = 0;
      try {
        total = (await User.countDocuments({ 'gta.started': true })) || 0;
        ahead = (await User.countDocuments({
          'gta.started': true,
          $or: [
            { 'gta.level': { $gt: clamp(t.level) } },
            { 'gta.level': clamp(t.level), 'gta.money': { $gt: clamp(t.money) } },
          ],
        })) || 0;
      } catch {
        await reply('📍 The books are closed. Try again shortly.', event.messageID);
        return;
      }

      const place = ahead + 1;
      const pct = total ? Math.round(((total - ahead) / total) * 100) : 100;
      const car = ownedCar(userDoc);

      await reply(
        `📍 **YOUR POSITION** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `🏆 Rank **#${place}** of ${num(total)}\n`
        + `📈 Top ${Math.max(1, 100 - pct)}%\n`
        + `🎖️ Level ${t.level} · ${kc(t.money)} won\n`
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
        + `🚙 ${car ? CAR_BY_ID.get(car.id).name : 'no car'} · ${num(carPower(userDoc))} pwr\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
  // THE NIGHT SHIFT
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtataxi',
    aliases: ['gtacab', 'gtadriver'],
    category: 'gta',
    description: '🚕 Drive the cab at night — fares, tips, and the one fare you regret',
    usage: '!gtataxi',
    hint: 'A shift behind the wheel. Small money, no heat — and one fare in ten does not pay what it should. The fare goes to your GTA purse, feeding the `!gtabuycar` → `!gtamission` economy.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtataxi', async () => {
      await react('🚕');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚕 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }

      // The shift marker lives on the GTA record, not on the command cooldown,
      // so a restart cannot hand somebody a second shift.
      const last = t.lastTaxi ? new Date(t.lastTaxi).getTime() : 0;
      const left = Math.max(0, last + 1800000 - Date.now());
      if (left > 0) {
        await reply(
          `🚕 You are still on shift.\n`
          + '· · · · · · ·\n'
          + `⏳ Another fare in ${fmt.dur(Math.ceil(left / 1000))}.`,
          event.messageID,
        );
        return;
      }

      // Where the fare is going, and what the drive pays.
      const fares = [
        { to: 'the mall on Fifth', pay: 900, tip: 200 },
        { to: 'the hospital', pay: 1200, tip: 400 },
        { to: 'the airport', pay: 2600, tip: 600 },
        { to: 'the docks', pay: 1800, tip: 100 },
        { to: 'the old warehouse', pay: 2100, tip: 0 },
        { to: 'the stadium', pay: 1500, tip: 800 },
        { to: 'the Klerk building', pay: 3000, tip: 0 },
      ];
      const fare = pick(fares);
      const trouble = Math.random() < 0.1;

      t.lastTaxi = new Date();
      await save(userDoc);

      if (trouble) {
        // The fare that does not pay. A fine, no payout, and a reputation cost
        // that nobody can see except the person who owns the meter.
        await earn(userDoc, 0, 'gta:taxi', { fare: fare.to, trouble: true });
        await grantXp(userDoc, 20);
        await reply(
          `🚕 **THE FARE THAT DID NOT PAY**\n`
          + '· · · · · · ·\n'
          + `📍 Destination: ${fare.to}\n`
          + '💸 You were turned over to the meter office. Nothing collected.\n'
          + '⭐ +20 XP for the experience\n'
          + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5) — unchanged\n`
          + '📖 He looked at your face and remembered it.',
          event.messageID,
        );
        return;
      }

      const total = fare.pay + fare.tip;
      await earn(userDoc, total, 'gta:taxi', { fare: fare.to, pay: total });
      await bank(userDoc, total);
      await grantXp(userDoc, 60);

      await reply(
        `🚕 **SHIFT DONE**\n`
        + '· · · · · · ·\n'
        + `📍 Destination: ${fare.to}\n`
        + `💼 Fare: ${kc(fare.pay)}\n`
        + (fare.tip ? `🎁 Tip: ${kc(fare.tip)}\n` : '')
        + '⭐ +60 XP\n'
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5) — unchanged\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '📖 The meter clicked over. That is the whole job.',
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
  // GTA TOURNAMENT
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtatournament',
    aliases: ['gtatour', 'gtatourney'],
    category: 'gta',
    description: '🏆 GTA tournament — huge prize pool, top drivers race',
    usage: '!gtatournament',
    hint: 'A tournament of drivers. Huge prize pool — 1,000,000 K-Cash and the Carbon RS for the winner. Top drivers race; the rest watch. The prize feeds straight back into `!gtacarshop`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtatournament', async () => {
      await react('🏆');
      if (!mongo.isReady()) { await reply('💾 Tournament offline.', event.messageID); return; }
      const users = await User.find({ 'gta.started': true }).sort({ 'gta.level': -1, 'gta.money': -1 }).limit(8);
      if (users.length < 2) { await reply('🏆 Not enough drivers.', event.messageID); return; }
      let contenders = users.slice();
      const rounds = [];
      while (contenders.length > 1) {
        const next = [];
        for (let i = 0; i < contenders.length; i += 2) {
          if (i + 1 >= contenders.length) { next.push(contenders[i]); continue; }
          const a = contenders[i], b = contenders[i+1];
          const wa = (a.gta.level||0) >= (b.gta.level||0) ? a : b;
          next.push(wa);
          rounds.push(`${a.name} vs ${b.name} → ${wa.name}`);
        }
        contenders = next;
      }
      const winner = contenders[0];
      await earn(winner, 1000000, 'gta:tournament', { winner: String(winner.uid) });
      await bank(winner, 1000000);
      await reply(
        '🏆 **GTA TOURNAMENT — CHAMPION**\n'
        + '· · · · · · ·\n'
        + rounds.join('\n') + '\n'
        + '· · · · · · ·\n'
        + `👑 Winner: ${winner.name}\n`
        + '💰 Prize: 1,000,000 K-Cash + Carbon RS\n'
        + '📖 May the fastest win.',
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
  // PICKING THE STREET CLEAN
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtapickup',
    aliases: ['gtasweep', 'gtachange'],
    category: 'gta',
    description: '🧹 Sweep the street — small, free, and sometimes worth the walk',
    usage: '!gtapickup',
    hint: 'No heat, no risk, no skill. Sometimes there is nothing. Sometimes there is a folding 500. Free money to start the `!gtabuycar` → `!gtamission` loop.',
    cooldown: 900,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtapickup', async () => {
      await react('🧹');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🧹 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }

      const last = t.lastPickup ? new Date(t.lastPickup).getTime() : 0;
      // The sweep has its own marker, separate from the cab: a player who just
      // finished a shift can still walk the street.
      const left = Math.max(0, last + 900000 - Date.now());
      if (left > 0) {
        await reply(
          `🧹 You have just swept this street.\n`
          + '· · · · · · ·\n'
          + `⏳ Come back in ${fmt.dur(Math.ceil(left / 1000))}.`,
          event.messageID,
        );
        return;
      }

      // Most sweeps find nothing. That is the point of a sweep.
      const roll = Math.random();
      let found = 0;
      let what = 'Nothing but receipts and a broken umbrella.';
      if (roll > 0.62) {
        found = rand(40, 260);
        what = 'A handful of coins in a gutter.';
      } else if (roll > 0.2) {
        found = rand(260, 900);
        what = 'A wallet with the photo still in it.';
      } else if (roll > 0.06) {
        found = rand(900, 2400);
        what = 'A folding 500, folded twice.';
      } else {
        found = rand(2400, 6000);
        what = 'An envelope with a name on it, and no name on the envelope.';
      }

      t.lastPickup = new Date();
      await save(userDoc);
      await earn(userDoc, found, 'gta:pickup', { found });
      await bank(userDoc, found);
      await grantXp(userDoc, 15);

      await reply(
        `🧹 **YOU SWEEP THE STREET** · CHAPTER 3: GET ARMED\n`
        + '· · · · · · ·\n'
        + `🔎 ${what}\n`
        + `💰 +${kc(found)}\n`
        + '⭐ +15 XP\n'
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '📖 You do not look back at it. That is how this works.',
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // GTA businesses — buy, resupply, collect passive income
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'business',
    aliases: ['biz', 'businesses'],
    category: 'gta',
    description: '🏢 Buy and manage criminal businesses — your passive income empire',
    usage: '!business [buy <type> | upgrade <name> <type> | resupply | collect | list]',
    hint: 'Buy a business, resupply it, and collect passive income every 4 hours. Businesses: diner, pawn shop, gun shop, nightclub, casino, bank, shipping company, tech corp, media empire, luxury hotel chain. Income flows to `!gtadaily`-scale payouts over time.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'business', async () => {
      await react('🏢');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      const sub = String(args[0] || 'list').toLowerCase();

      const CYCLE_MS = 4 * 60 * 60 * 1000;

      if (sub === 'list') {
        const owned = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
        if (!owned.length) {
          await reply(
            `🏢 **BUSINESSES**\n`
            + '· · · · · · ·\n'
            + `💰 Wallet: ${kc(clamp(userDoc.coins || 0))}\n`
            + `🚗 GTA purse: ${kc(clamp(t.money))}\n`
            + `📭 You own no businesses yet.\n`
            + `💡 Buy one with \`!business buy <type>\` — diner, pawn shop, gun shop, nightclub, casino, bank, shipping company, tech corp, media empire, luxury hotel chain.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        const lines = owned.map((b) => {
          const data = BUSINESSES[b.id];
          if (!data) return `• ??? (${b.id})`;
          const income = bizIncome(b);
          const last = b.lastCollect ? new Date(b.lastCollect).getTime() : 0;
          const ready = Date.now() - last >= CYCLE_MS;
          const wait = Math.ceil(Math.max(0, CYCLE_MS - (Date.now() - last)) / 60000);
          const tags = [
            `Lv ${b.level || 1}`,
            (b.upgrades || []).map((u) => BIZ_UPGRADES[u] ? BIZ_UPGRADES[u].name : u).join(' '),
            ready ? `💰 ${kc(income)} ready` : `⏳ ${wait}m`,
          ].filter(Boolean).join(' · ');
          return `• ${data.emoji} **${data.name}** — ${kc(income)}/cycle (${tags})`;
        }).join('\n');
        await reply(
          `🏢 **YOUR BUSINESSES**\n`
          + '· · · · · · ·\n'
          + `${lines}\n`
          + `📖 Use \`!business upgrade <name> <type>\` to raise income, \`!business collect\` to claim, \`!business resupply\` to restock.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'buy') {
        const type = String(args[1] || '').toLowerCase();
        const spec = BUSINESSES[type];
        if (!spec) {
          await reply(
            `❌ Unknown business type.\n`
            + `💡 Available: ${Object.values(BUSINESSES).map((b) => `${b.name} ${kc(b.price)}`).join(' · ')}`,
            event.messageID,
          );
          return;
        }
        if (clamp(userDoc.coins || 0) < spec.price) {
          await reply(`❌ You need ${kc(spec.price)} to buy a ${spec.name}. Wallet: ${kc(clamp(userDoc.coins || 0))}`, event.messageID);
          return;
        }
        const owned = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
        if (owned.some((b) => b.id === type)) {
          await reply(`❌ You already own a ${spec.name}.`, event.messageID);
          return;
        }
        const paid = await spend(userDoc, spec.price, 'gta:business_buy', { type, name: spec.name });
        if (!paid.ok) {
          await reply(paid.reason, event.messageID);
          return;
        }
        owned.push({
          id: type,
          name: spec.name,
          emoji: spec.emoji,
          level: 1,
          lastCollect: 0,
          upgrades: [],
        });
        if (!userDoc.business) userDoc.business = { owned: [] };
        userDoc.business.owned = owned;
        await save(userDoc);

        await reply(
          `🏢 **BOUGHT ${spec.name.toUpperCase()}**\n`
          + '· · · · · · ·\n'
          + `💰 Cost: ${kc(spec.price)}\n`
          + `📈 Income: ${kc(spec.income)} / 4h cycle\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 Collect with \`!business collect\`. Upgrade with \`!business upgrade <name> <type>\`.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'upgrade') {
        const upgradeTypes = Object.keys(BIZ_UPGRADES);
        let requestedUpgrade = null;
        let nameArgs = args.slice(1);
        if (args.length > 1 && upgradeTypes.includes(String(args[args.length - 1]).toLowerCase())) {
          requestedUpgrade = String(args[args.length - 1]).toLowerCase();
          nameArgs = args.slice(1, -1);
        }
        const id = nameArgs.slice(0).join(' ').toLowerCase();
        const biz = (userDoc.business && userDoc.business.owned || []).find((b) => {
          const data = BUSINESSES[b.id];
          const label = data ? String(data.name).toLowerCase() : '';
          return String(b.id).toLowerCase() === id || label === id || label.includes(id);
        });
        if (!biz) {
          await reply(`❌ You do not own a \`${id}\`. \`!business list\` shows what you own.`, event.messageID);
          return;
        }
        const data = BUSINESSES[biz.id];
        const current = biz.upgrades || [];
        if (current.length >= upgradeTypes.length) {
          await reply(`🏢 The ${data.name} is fully upgraded.`, event.messageID);
          return;
        }
        let next = requestedUpgrade;
        if (!next) next = upgradeTypes.find((u) => !current.includes(u));
        if (current.includes(next)) {
          await reply(`🏢 The ${data.name} already has ${BIZ_UPGRADES[next].name}.`, event.messageID);
          return;
        }
        const up = BIZ_UPGRADES[next];
        const cost = Math.floor(data.price * Math.pow(up.costMult, (biz.level || 1) - 1));
        if (clamp(userDoc.coins || 0) < cost) {
          await reply(`❌ Upgrading to ${up.name} costs ${kc(cost)}. You have ${kc(clamp(userDoc.coins || 0))}.`, event.messageID);
          return;
        }
        const paid = await spend(userDoc, cost, 'gta:business_upgrade', { biz: biz.id, upgrade: next });
        if (!paid.ok) {
          await reply(paid.reason, event.messageID);
          return;
        }
        biz.upgrades = [...current, next];
        await save(userDoc);
        await reply(
          `🔧 **UPGRADED: ${up.name.toUpperCase()}**\n`
          + '· · · · · · ·\n'
          + `🏢 ${data.name} — ${kc(bizIncome(biz))}/cycle now\n`
          + `💸 Cost: ${kc(cost)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins || 0))}\n`
          + `📖 Collect with \`!business collect\`.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'resupply') {
        const owned = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
        if (!owned.length) {
          await reply('❌ You own no businesses. Buy one with `!business buy <type>`.', event.messageID);
          return;
        }
        const cost = 5000;
        if (clamp(userDoc.coins || 0) < cost) {
          await reply(`❌ Resupply costs ${kc(cost)}. Wallet: ${kc(clamp(userDoc.coins || 0))}`, event.messageID);
          return;
        }
        const paid = await spend(userDoc, cost, 'gta:business_resupply', { businesses: owned.length });
        if (!paid.ok) {
          await reply(paid.reason, event.messageID);
          return;
        }
        await save(userDoc);

        await reply(
          `📦 **BUSINESSES RESUPPLIED**\n`
          + '· · · · · · ·\n'
          + `💸 Cost: ${kc(cost)}\n`
          + `🏢 ${num(owned.length)} business(es) restocked\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 Income will flow again. Collect with \`!business collect\`.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'collect') {
        const owned = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
        if (!owned.length) {
          await reply('❌ You own no businesses. Buy one with `!business buy <type>`.', event.messageID);
          return;
        }
        const now = Date.now();
        let total = 0;
        let collected = 0;
        for (const b of owned) {
          const last = b.lastCollect ? new Date(b.lastCollect).getTime() : 0;
          if (now - last < CYCLE_MS) continue;
          total += bizIncome(b);
          b.lastCollect = now;
          collected += 1;
        }
        if (total <= 0) {
          await reply('🏢 No business income ready yet. Come back in four hours.', event.messageID);
          return;
        }
        await earn(userDoc, total, 'gta:business_collect', { collected });
        await save(userDoc);

        await reply(
          `🏢 **BUSINESS INCOME COLLECTED**\n`
          + '· · · · · · ·\n'
          + `🏢 Businesses: ${num(collected)}\n`
          + `💰 Income: ${kc(total)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await reply(
        `❌ Unknown subcommand: \`${sub}\`.\n`
        + `💡 Usage: \`!business [buy <type> | upgrade <name> <type> | resupply | collect | list]\``,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // GTA vehicle theft — steal and export cars
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'stealcar',
    aliases: ['boost', 'jack'],
    category: 'gta',
    description: '🚗 Steal a vehicle for your garage or export',
    usage: '!stealcar',
    hint: 'Boost a car off the street. Store it in your garage or export it for quick cash.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stealcar', async () => {
      await react('🚗');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }
      if (!t.weapons.length) {
        await reply('❌ You need a weapon to boost a car. `!gtabuyweapon` first.', event.messageID);
        return;
      }

      const CARS = [
        { id: 'sentinel', name: 'Sentinel', emoji: '🚗', base: 4000 },
        { id: 'infernus', name: 'Infernus', emoji: '🏎️', base: 12000 },
        { id: 'bulletgt', name: 'Bullet GT', emoji: '🏁', base: 25000 },
        { id: 'supergt', name: 'Super GT', emoji: '🚓', base: 50000 },
      ];
      const car = CARS[Math.floor(Math.random() * CARS.length)];

      const roll = Math.random();
      if (roll < 0.30) {
        await addWanted(userDoc, 1);
        await reply(
          `🚗 **CAR BOOST — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The owner had an alarm.\n`
          + `⭐ Wanted: ${stars(t.wanted)}${Math.min(5, t.wanted + 1)}/5\n`
          + `📖 The car got away.`,
          event.messageID,
        );
        return;
      }

      if (t.cars.length >= 10) {
        await reply('🚗 **Garage full.** Sell or scrap a car first.', event.messageID);
        return;
      }

      t.cars.push({
        id: car.id,
        name: car.name,
        emoji: car.emoji,
        fuel: 100,
        nitro: false,
        color: 'stock',
        tuned: false,
        crashed: false,
        value: car.base,
      });
      await save(userDoc);
      await grantXp(userDoc, 50);

      await reply(
        `🚗 **CAR BOOSTED**\n`
        + '· · · · · · ·\n'
        + `${car.emoji} ${car.name}\n`
        + `💰 Street value: ${kc(car.base)}\n`
        + `🏁 Stored in garage (${num(t.cars.length)}/10)\n`
        + `💡 Export with \`!exportcar ${car.id}\` or keep it.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'stealweapon',
    aliases: ['stealgun'],
    category: 'gta',
    description: '🔫 Steal a weapon off the street for your arsenal',
    usage: '!stealweapon',
    hint: 'Boost a weapon off the street. 25% chance of getting caught and wanted.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stealweapon', async () => {
      await react('🔫');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }

      const STREET_GUNS = [
        { id: 'pistol', name: 'Pistol' },
        { id: 'smg', name: 'SMG' },
        { id: 'shotgun', name: 'Shotgun' },
        { id: 'revolver', name: 'Heavy Revolver' },
      ];
      const gun = STREET_GUNS[Math.floor(Math.random() * STREET_GUNS.length)];

      const roll = Math.random();
      if (roll < 0.25) {
        await addWanted(userDoc, 2);
        await reply(
          `🔫 **WEAPON BOOST — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The owner had an alarm.\n`
          + `⭐ Wanted: ${stars(Math.min(5, t.wanted))}/5\n`
          + `📖 The weapon got away.`,
          event.messageID,
        );
        return;
      }

      if (t.weapons.length >= 10) {
        await reply('🔫 **Arsenal full.** Sell or scrap a weapon first.', event.messageID);
        return;
      }

      t.weapons.push({ id: gun.id, ammo: 3 });
      await save(userDoc);
      await grantXp(userDoc, 50);

      await reply(
        `🔫 **WEAPON BOOSTED**\n`
        + '· · · · · · ·\n'
        + `🔫 ${gun.name}\n`
        + `🧨 Ammo: 3 rounds\n`
        + `💼 Stored in arsenal (${num(t.weapons.length)}/10)\n`
        + `💡 Equip with \`!gtaweapons ${gun.id}\`\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'exportcar',
    aliases: ['sellcar', 'export'],
    category: 'gta',
    description: '🚛 Export a stolen vehicle for quick cash',
    usage: '!exportcar <vehicle-id>',
    hint: 'Export a car from your garage. You lose the vehicle but get 70% of its value instantly.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'exportcar', async () => {
      await react('🚛');
      const carId = String(args[0] || '').toLowerCase();
      if (!carId) {
        await reply('❌ Usage: `!exportcar <vehicle-id>`', event.messageID);
        return;
      }
      const t = g(userDoc);
      const idx = t.cars.findIndex((c) => String(c.id).toLowerCase() === carId);
      if (idx < 0) {
        await reply('❌ You do not own a vehicle with that ID.', event.messageID);
        return;
      }
      const car = t.cars[idx];
      const basePrice = car.value || (CAR_BY_ID.get(car.id)?.price || 0);
      const payout = Math.floor(clamp(basePrice) * 0.70);
      t.cars.splice(idx, 1);
      if (t.activeCar === carId) t.activeCar = '';
      await save(userDoc);
      await earn(userDoc, payout, 'gta:exportcar', { car: car.name, payout });
      await bank(userDoc, payout);

      await reply(
        `🚛 **CAR EXPORTED**\n`
        + '· · · · · · ·\n'
        + `${car.emoji} ${car.name}\n`
        + `💰 Export value: ${kc(payout)} (70% of ${kc(clamp(basePrice))})\n`
        + `🏦 Banked to GTA purse\n`
        + `🏁 Garage: ${num(t.cars.length)}/10\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'exportweapon',
    aliases: ['exportgun'],
    category: 'gta',
    description: '🔫 Export a weapon from your arsenal for cash',
    usage: '!exportweapon <weapon-id>',
    hint: 'Sell a weapon from your arsenal. You lose the weapon but get 70% of its price.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'exportweapon', async () => {
      await react('🔫');
      const weaponId = String(args[0] || '').toLowerCase();
      if (!weaponId) {
        await reply('❌ Usage: `!exportweapon <weapon-id>`', event.messageID);
        return;
      }
      const t = g(userDoc);
      const idx = t.weapons.findIndex((w) => String(w.id).toLowerCase() === weaponId);
      if (idx < 0) {
        await reply('❌ You do not own a weapon with that ID.', event.messageID);
        return;
      }
      const weapon = t.weapons[idx];
      const base = WEAPON_BY_ID.get(weapon.id);
      const basePrice = base ? clamp(base.price || 0) : 0;
      const payout = Math.floor(basePrice * 0.70);
      t.weapons.splice(idx, 1);
      if (t.activeWeapon === weaponId) t.activeWeapon = '';
      await save(userDoc);
      await earn(userDoc, payout, 'gta:exportweapon', { weapon: base?.name || weapon.id, payout });
      await bank(userDoc, payout);

      await reply(
        `🔫 **WEAPON EXPORTED**\n`
        + '· · · · · · ·\n'
        + `🔫 ${base?.name || weapon.id}\n`
        + `💰 Export value: ${kc(payout)} (70% of ${kc(basePrice)})\n`
        + `🏦 Banked to GTA purse\n`
        + `🔫 Arsenal: ${num(t.weapons.length)}/10\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // GTA bounty — place a price on another hunter's head
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'bounty',
    aliases: ['hit', 'contract'],
    category: 'gta',
    description: '🎯 Place a bounty on another hunter — paid to whoever beats them',
    usage: '!bounty <user> <amount>',
    hint: 'Put a price on someone\u2019s head. The bounty is paid to any hunter who defeats them in a pet battle.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bounty', async () => {
      await react('🎯');
      if (!args[0] || !args[1]) {
        await reply('❌ Usage: `!bounty <user> <amount>`', event.messageID);
        return;
      }
      const amount = Number(args[args.length - 1]);
      if (!amount || amount < 1000) {
        await reply('❌ Minimum bounty is 1,000 K-Cash.', event.messageID);
        return;
      }
      const targetRef = args.slice(0, -1).join(' ');

      const target = await targetOr(reply, event.messageID, targetRef, event, 'bounty', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot place a bounty on yourself.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} K-Cash.`, event.messageID);
        return;
      }

      if (!userDoc.bounties) userDoc.bounties = [];
      if (!target.bounties) target.bounties = [];
      userDoc.bounties.push({ target: String(target.uid), amount, placedBy: String(userDoc.uid), placedAt: new Date() });
      target.bounties.push({ hunter: String(userDoc.uid), amount, placedBy: String(userDoc.uid), placedAt: new Date() });

      await spend(userDoc, amount, 'gta:bounty', { target: String(target.uid), amount });
      await save(userDoc);
      await save(target);
      await ledger(userDoc.uid, 'gta:bounty_placed', -amount, clamp(userDoc.coins), { target: String(target.uid) });
      await ledger(String(target.uid), 'gta:bounty_on_head', amount, clamp(target.coins || 0), { from: String(userDoc.uid) });

      await reply(
        `🎯 **BOUNTY PLACED**\n`
        + '· · · · · · ·\n'
        + `🎯 Target: ${target.name}\n`
        + `💰 Bounty: ${kc(amount)}\n`
        + `💸 Paid from your K-Cash wallet\n`
        + `💡 Paid to whoever defeats them in a pet battle.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // GTA underground — moneylaunder, fence, protection
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'moneylaunder',
    aliases: ['launder', 'cleanmoney'],
    category: 'gta',
    description: '🧼 Launder dirty money — clean stolen cash for a fee',
    usage: '!moneylaunder <amount>',
    hint: 'Clean money obtained from crimes. 30% fee, 20% chance of getting caught and losing it all.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'moneylaunder', async () => {
      await react('🧼');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      const amount = Number(args && args[0]);
      if (!amount || amount < 5000) {
        await reply('❌ Minimum to launder is 5,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} K-Cash.`, event.messageID);
        return;
      }

      const roll = Math.random();
      if (roll < 0.20) {
        // Caught — lose the money
        await spend(userDoc, amount, 'gta:launder_bust', { amount });
        await save(userDoc);
        await addWanted(userDoc, 1);

        await reply(
          `🧼 **MONEY LAUNDERING — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The wash was a sting.\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `⭐ Wanted: ${stars(t.wanted)}${Math.min(5, t.wanted + 1)}/5\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 The money is gone.`,
          event.messageID,
        );
        return;
      }

      // Success — clean 70% of the money
      const fee = Math.floor(amount * 0.30);
      const clean = amount - fee;
      await spend(userDoc, amount, 'gta:launder', { clean, fee });
      await bank(userDoc, clean);

      await reply(
        `🧼 **MONEY LAUNDERED**\n`
        + '· · · · · · ·\n'
        + `💰 Dirty: ${kc(amount)}\n`
        + `💸 Fee (30%): ${kc(fee)}\n`
        + `💵 Clean: ${kc(clean)} → GTA purse\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `🚗 GTA purse: ${kc(clamp(t.money))}\n`
        + `📖 The money is clean now.`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'fence',
    aliases: ['fencegoods', 'sellstolen'],
    category: 'gta',
    description: '🔪 Sell stolen goods to a fence — quick cash, no questions',
    usage: '!fence',
    hint: 'Sell items obtained through criminal activity. Quick payout, but the fence takes a cut.',
    cooldown: 900,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fence', async () => {
      await react('🔪');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the cell for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }

      const roll = Math.random();
      if (roll < 0.25) {
        await addWanted(userDoc, 1);
        await reply(
          `🔪 **FENCE — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The fence was an informant.\n`
          + `⭐ Wanted: ${stars(t.wanted)}${Math.min(5, t.wanted + 1)}/5\n`
          + `📖 No payout this time.`,
          event.messageID,
        );
        return;
      }

      const payout = rand(3000, 12000);
      await earn(userDoc, payout, 'gta:fence', { payout });
      await bank(userDoc, payout);
      await addWanted(userDoc, 1);

      await reply(
        `🔪 **FENCE — GOODS SOLD**\n`
        + '· · · · · · ·\n'
        + `💰 Payout: ${kc(payout)}\n`
        + `🏦 Banked to GTA purse\n`
        + `⭐ Wanted: ${stars(t.wanted)}${Math.min(5, t.wanted + 1)}/5\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 The fence never asks where it came from.`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'protection',
    aliases: ['protectme', 'mobprotection'],
    category: 'gta',
    description: '🤝 Pay for protection — 24h immunity for wallet, cars, weapons and missions',
    usage: '!protection',
    hint: 'Pay the mob for protection. Shields your wallet, cars, weapons and GTA missions/payouts for 24 hours. Cost: 5% of wallet money.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'protection', async () => {
      await react('🤝');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      const cost = Math.floor((userDoc.coins || 0) * 0.05);
      if (cost < 1000) {
        await reply(`❌ Protection costs at least 1,000 K-Cash (5% of wallet). Wallet: ${kc(clamp(userDoc.coins || 0))}`, event.messageID);
        return;
      }
      if (userDoc.protectedUntil && Date.now() < userDoc.protectedUntil) {
        await reply(`🤝 You are already protected until ${new Date(userDoc.protectedUntil).toLocaleString()}.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, cost, 'gta:protection', { cost });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      userDoc.protectedUntil = Date.now() + 86400000; // 24 hours
      await save(userDoc);

      await reply(
        `🤝 **PROTECTION BOUGHT**\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)} (5% of wallet)\n`
        + `⏳ Protected: 24 hours\n`
        + `🛡️ Covered: wallet, cars, weapons and GTA missions/payouts\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 Robbers will think twice before targeting you.`,
        event.messageID,
      );
    }),
  });

// ───────────────────────────────────────────────────────────
// THE KINGDOM COMMANDS
// ───────────────────────────────────────────────────────────

commands.push({
  name: 'kingdom',
  aliases: [],
  category: 'kingdom',
  description: '🏰 Your kingdom — view it, found one, or disband it',
  usage: '!kingdom [create <name>|disband|open|close]',
  hint: 'Your kingdom, and the crown over it. Founding one is a decision; the monarch can invite, kick and declare war.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdom', async () => {
    await react('🏰');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }

    const sub = (args[0] || '').toLowerCase();

    // ── found a kingdom ──────────────────────────────
    if (sub === 'create') {
      const name = args.slice(1).join(' ').trim().replace(/\s+/g, ' ');
      if (!name) {
        await reply('❌ Usage: `!kingdom create <name>` — name your kingdom.', event.messageID);
        return;
      }
      if (name.length > 24) {
        await reply('❌ A kingdom name is 24 characters at most. Shorter is mightier.', event.messageID);
        return;
      }
      if (userDoc.kingdom) {
        await reply(`❌ You already march under **${userDoc.kingdom}**. Leave it first (\`!kingdomleave\`).`, event.messageID);
        return;
      }
      if (await kingdomOf(name)) {
        await reply(`❌ A kingdom called **${name}** already holds that land. Pick another name.`, event.messageID);
        return;
      }

      const paid = await fee(userDoc, FOUND_COST, 'kingdom:found');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const k = new Kingdom({
        name,
        leaderUid: String(userDoc.uid),
        leaderName: userDoc.name,
        members: [{ uid: String(userDoc.uid), name: userDoc.name, donated: 0, joinedAt: new Date() }],
        treasury: FOUND_COST,
        xp: 0,
        open: true,
      });
      await save(k);

      userDoc.kingdom = name;
      await save(userDoc);

      await react('👑');
      await reply(
        `🏰 **KINGDOM FOUNDED: ${name}**\n`
        + '· · · · · · ·\n'
        + `👑 You are the monarch, and the first soldier.\n`
        + `💰 Treasury: ${kc(FOUND_COST)} (your founding gift)\n`
        + `🚪 Open — anybody may join with \`!kingdomjoin ${name}\`\n`
        + `📖 Invite your hunters. A kingdom of one is a hermitage.`,
        event.messageID,
      );
      return;
    }

    // ── disband ──────────────────────────────────────
    if (sub === 'disband') {
      const k = await myKingdom(userDoc);
      if (!k) {
        await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
        return;
      }
      if (String(k.leaderUid) !== String(userDoc.uid)) {
        await reply(`❌ Only the monarch of **${k.name}** can disband it. ${k.leaderName} holds the crown.`, event.messageID);
        return;
      }
      const treasury = k.treasury;
      await Kingdom.deleteOne({ _id: k._id }).catch(() => null);
      // Every member's field is cleared, so nobody is left pointing
      // at a kingdom that no longer exists.
      for (const m of k.members || []) {
        const doc = await User.findOne({ uid: String(m.uid) }).catch(() => null);
        if (doc && doc.kingdom === k.name) {
          doc.kingdom = '';
          await save(doc);
        }
      }
      await reply(
        `🔥 **${k.name} HAS FALLEN**\n`
        + '· · · · · · ·\n'
        + `💰 The treasury of ${kc(treasury)} was destroyed with it.\n`
        + `👥 ${num((k.members || []).length)} member(s) are independent again.\n`
        + `📖 There is no ruin left to visit.`,
        event.messageID,
      );
      return;
    }

    // ── open / close ─────────────────────────────────
    if (sub === 'open' || sub === 'close') {
      const k = await myKingdom(userDoc);
      if (!k) {
        await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
        return;
      }
      if (String(k.leaderUid) !== String(userDoc.uid)) {
        await reply(`❌ Only the monarch of **${k.name}** decides who may join.`, event.messageID);
        return;
      }
      k.open = sub === 'open';
      await save(k);
      await reply(
        `🚪 **${k.name} is now ${k.open ? 'OPEN' : 'CLOSED'}**\n`
        + '· · · · · · ·\n'
        + (k.open
          ? `Anybody may join with \`!kingdomjoin ${k.name}\`.\n`
          : `Only an invite from the monarch will bring somebody in.\n`)
        + `📖 Toggle it again with \`!kingdom ${sub === 'open' ? 'close' : 'open'}\`.`,
        event.messageID,
      );
      return;
    }

    // ── view yours ───────────────────────────────────
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply(
        `🏰 **YOU ARE INDEPENDENT**\n`
        + '· · · · · · ·\n'
        + `No kingdom flies your flag.\n`
        + `👑 Found one with \`!kingdom create <name>\` — ${kc(FOUND_COST)}, and you are the monarch.\n`
        + `📖 Or join somebody else's with \`!kingdomjoin <name>\`.`,
        event.messageID,
      );
      return;
    }

    const me = memberRow(k, userDoc.uid);
    const lvl = levelOf(k);
    await reply(
      `${cardLines(k).join('\n')}\n`
      + `⚔️ Wars: ${num(k.stats.warsWon)} won / ${num(k.stats.warsLost)} lost\n`
      + `🎖️ Your rank: ${rankOf(me, userDoc.uid, k.leaderUid)}${me ? ` (${num(clamp(me.donated))} donated)` : ''}\n`
      + `📖 \`!kingdommembers\` for the roster, \`!kingdomwar <name>\` to fight.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdomjoin',
  aliases: ['kjoin'],
  category: 'kingdom',
  description: '🚪 Join an open kingdom by name',
  usage: '!kingdomjoin <name>',
  hint: 'Joins an open kingdom by name. A closed one will not take you, whatever your reputation.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomjoin', async () => {
    await react('🚪');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const name = args.join(' ').trim();
    if (!name) {
      await reply('❌ Usage: `!kingdomjoin <name>` — which kingdom?', event.messageID);
      return;
    }
    if (userDoc.kingdom) {
      await reply(`❌ You already march under **${userDoc.kingdom}**. Leave it first (\`!kingdomleave\`).`, event.messageID);
      return;
    }
    const k = await kingdomOf(name);
    if (!k) {
      await reply(`❌ No kingdom called **${name}** holds that land. Found it with \`!kingdom create ${name}\`.`, event.messageID);
      return;
    }
    if (!k.open) {
      await reply(`❌ **${k.name}** is closed. Only the monarch can bring somebody in.`, event.messageID);
      return;
    }
    if ((k.members || []).length >= MAX_MEMBERS) {
      await reply(`❌ **${k.name}** is at full strength (${num(MAX_MEMBERS)}). It takes no more soldiers.`, event.messageID);
      return;
    }

    k.members.push({ uid: String(userDoc.uid), name: userDoc.name, donated: 0, joinedAt: new Date() });
    await save(k);
    userDoc.kingdom = k.name;
    await save(userDoc);

    await react('⚔️');
    await reply(
      `⚔️ **WELCOME TO ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Monarch: ${k.leaderName}\n`
      + `👥 You are member ${num(k.members.length)}/${num(MAX_MEMBERS)} — a peasant, for now.\n`
      + `💰 Treasury: ${kc(k.treasury)}\n`
      + `📖 Donate with \`!kingdomdonate\` to become a knight (${kc(KNIGHT_DONATION)} lifetime).`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdomleave',
  aliases: ['kleave'],
  category: 'kingdom',
  description: '🚶 Leave your kingdom — the monarch must disband instead',
  usage: '!kingdomleave',
  hint: 'You can walk out any time. The monarch cannot — a kingdom does not abandon its own people.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomleave', async () => {
    await react('🚶');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom.', event.messageID);
      return;
    }
    if (String(k.leaderUid) === String(userDoc.uid)) {
      await reply(
        `❌ You are the monarch of **${k.name}** — a kingdom cannot outlive its crown.\n`
        + `📖 Disband it with \`!kingdom disband\`, or pass the crown by handing the kingdom to a knight first.`,
        event.messageID,
      );
      return;
    }

    k.members = (k.members || []).filter((m) => String(m.uid) !== String(userDoc.uid));
    await save(k);
    userDoc.kingdom = '';
    await save(userDoc);

    await react('🌾');
    await reply(
      `🚶 **YOU LEFT ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👥 ${num(k.members.length)} member(s) remain.\n`
      + `📖 You are independent. Join another with \`!kingdomjoin <name>\`, or found your own.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdominvite',
  aliases: ['kinvite'],
  category: 'kingdom',
  description: '🤝 The monarch brings somebody into the kingdom',
  usage: '!kingdominvite @user',
  hint: 'The monarch pulls somebody in. It is the only way in besides joining an open kingdom yourself.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdominvite', async () => {
    await react('🤝');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(k.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${k.name}** may invite. ${k.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const found = await resolvePerson(args, event, api);
    if (!found) {
      await reply('❌ Usage: `!kingdominvite @user` — tag somebody in this chat.', event.messageID);
      return;
    }
    const person = found.person;
    if (String(person.uid) === String(userDoc.uid)) {
      await reply('🙃 You are already in your own kingdom. That is the whole point of founding it.', event.messageID);
      return;
    }
    if (person.kingdom) {
      await reply(`❌ **${person.name}** already marches under **${person.kingdom}**. They must leave it first.`, event.messageID);
      return;
    }
    if ((k.members || []).length >= MAX_MEMBERS) {
      await reply(`❌ **${k.name}** is at full strength (${num(MAX_MEMBERS)}). It takes no more soldiers.`, event.messageID);
      return;
    }

    k.members.push({ uid: String(person.uid), name: person.name, donated: 0, joinedAt: new Date() });
    await save(k);
    person.kingdom = k.name;
    await save(person);

    await react('⚔️');
    await reply(
      `🤝 **${person.name} JOINS ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Brought in by ${userDoc.name}, the monarch.\n`
      + `👥 ${num(k.members.length)}/${num(MAX_MEMBERS)} members now.\n`
      + `📖 Welcome to the kingdom, ${person.name}.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdomkick',
  aliases: ['kkick'],
  category: 'kingdom',
  description: '🦵 The monarch removes a member from the kingdom',
  usage: '!kingdomkick @user',
  hint: 'The monarch removes a member. It costs nothing, and it is not a small thing to do to somebody.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomkick', async () => {
    await react('🦵');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(k.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${k.name}** may kick. ${k.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const found = await resolvePerson(args, event, api);
    if (!found) {
      await reply('❌ Usage: `!kingdomkick @user` — tag somebody in this chat.', event.messageID);
      return;
    }
    const person = found.person;
    if (String(person.uid) === String(userDoc.uid)) {
      await reply('❌ You cannot kick yourself out of your own kingdom. Disband it instead.', event.messageID);
      return;
    }
    if (!memberRow(k, person.uid)) {
      await reply(`❌ **${person.name}** is not a member of **${k.name}**.`, event.messageID);
      return;
    }

    k.members = (k.members || []).filter((m) => String(m.uid) !== String(person.uid));
    await save(k);
    if (person.kingdom === k.name) {
      person.kingdom = '';
      await save(person);
    }

    await react('🌾');
    await reply(
      `🦵 **${person.name} WAS REMOVED FROM ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Removed by ${userDoc.name}, the monarch.\n`
      + `👥 ${num(k.members.length)} member(s) remain.\n`
      + `📖 ${person.name} is independent again.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdominfo',
  aliases: ['kinfo'],
  category: 'kingdom',
  description: '🔍 Read a kingdom\'s card — its crown, treasury and wars',
  usage: '!kingdominfo [name]',
  hint: 'One kingdom in full: the crown, the treasury and the wars it has fought.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdominfo', async () => {
    await react('🔍');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await kingdomOf(args.join(' ').trim()) || await myKingdom(userDoc);
    if (!k) {
      await reply('❌ Usage: `!kingdominfo <name>` — which kingdom? (Or run it with no name for your own.)', event.messageID);
      return;
    }

    const knights = (k.members || []).filter((m) => clamp(m.donated) >= KNIGHT_DONATION).length;
    await react('🏰');
    await reply(
      `${cardLines(k).join('\n')}\n`
      + `⚔️ Wars: ${num(k.stats.warsWon)} won / ${num(k.stats.warsLost)} lost\n`
      + `⚔️ Knights: ${num(knights)} · 🌾 Peasants: ${num((k.members || []).length - knights)}\n`
      + `💰 Lifetime donations: ${kc(k.stats.donations)}\n`
      + `📖 \`!kingdommembers ${k.name}\` for the roster.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdomdonate',
  aliases: ['kdonate'],
  category: 'kingdom',
  description: '💰 Pay coins into your kingdom\'s treasury',
  usage: '!kingdomdonate <amount>',
  hint: 'Coins into the kingdom treasury. The board is ranked by what is in the pot, so it counts.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomdonate', async () => {
    await react('💰');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    const want = clamp(parseInt(args[0], 10));
    if (!want) {
      await reply('❌ Usage: `!kingdomdonate <amount>` — how many coins?', event.messageID);
      return;
    }

    const paid = await fee(userDoc, want, 'kingdom:donate');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    const me = memberRow(k, userDoc.uid);
    if (me) me.donated = clamp(me.donated) + paid.took;
    k.treasury = clamp(k.treasury) + paid.took;
    k.stats.donations = clamp(k.stats.donations) + paid.took;
    await save(k);
    await save(userDoc);

    const levelled = await addXp(k, Math.floor(paid.took / 10));
    await react('🏦');
    await reply(
      `💰 **DONATION TO ${k.name}**\n`
      + '· · · · · · ·\n'
      + `💸 You gave ${kc(paid.took)} to the treasury.\n`
      + `🏦 Treasury: ${kc(k.treasury)}\n`
      + `⭐ Level ${levelOf(k)}${levelled ? ' — LEVEL UP!' : ''}\n`
      + `🎖️ Your rank: ${rankOf(me, userDoc.uid, k.leaderUid)}\n`
      + `📖 A knight is ${kc(KNIGHT_DONATION)} donated, lifetime.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdommembers',
  aliases: ['kmembers'],
  category: 'kingdom',
  description: '👥 The kingdom roster, ranked by donations',
  usage: '!kingdommembers [name]',
  hint: 'The roster, ranked by what they have donated. Loyalty and money, in that order.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdommembers', async () => {
    await react('👥');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await kingdomOf(args.join(' ').trim()) || await myKingdom(userDoc);
    if (!k) {
      await reply('❌ Usage: `!kingdommembers <name>` — which kingdom? (Or run it with no name for your own.)', event.messageID);
      return;
    }

    const rows = (k.members || [])
      .slice()
      .sort((a, b) => clamp(b.donated) - clamp(a.donated))
      .map((m, i) => `${num(i + 1)}. ${m.name || `Hunter ${String(m.uid).slice(-4)}`} — ${rankOf(m, m.uid, k.leaderUid)} (${num(clamp(m.donated))} donated)`)
      .join('\n');

    await react('📜');
    await reply(
      `👥 **THE ROSTER OF ${k.name}**\n`
      + '· · · · · · ·\n'
      + `${rows || '👥 Empty. A kingdom with nobody in it.'}\n\n`
      + `👑 Monarch: ${k.leaderName}\n`
      + `💰 Treasury: ${kc(k.treasury)}\n`
      + `📖 ${num((k.members || []).length)}/${num(MAX_MEMBERS)} members.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdomwar',
  aliases: ['kwar'],
  category: 'kingdom',
  description: '⚔️ Wager your treasury against another kingdom',
  usage: '!kingdomwar <name>',
  hint: 'The treasury against another kingdom\'s. The winner takes the pot, and no coin is printed along the way.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomwar', async () => {
    await react('⚔️');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const mine = await myKingdom(userDoc);
    if (!mine) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(mine.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${mine.name}** may declare war. ${mine.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const targetName = args.join(' ').trim();
    if (!targetName) {
      await reply('❌ Usage: `!kingdomwar <name>` — which kingdom are you fighting?', event.messageID);
      return;
    }
    const theirs = await kingdomOf(targetName);
    if (!theirs) {
      await reply(`❌ No kingdom called **${targetName}** holds that land.`, event.messageID);
      return;
    }
    if (theirs.name === mine.name) {
      await reply('🙃 A kingdom cannot war itself. That is a civil war with nobody to fight.', event.messageID);
      return;
    }

    // One war an hour, per kingdom. The cooldown is on the kingdom,
    // not the monarch, so passing the crown does not reset it.
    const since = Date.now() - (mine.lastWarAt ? new Date(mine.lastWarAt).getTime() : 0);
    if (since < WAR_COOLDOWN) {
      const left = Math.ceil((WAR_COOLDOWN - since) / 60000);
      await reply(`⏳ **${mine.name}** is licking its wounds. It may war again in ${num(left)} minute(s).`, event.messageID);
      return;
    }
    const sinceTheirs = Date.now() - (theirs.lastWarAt ? new Date(theirs.lastWarAt).getTime() : 0);
    if (sinceTheirs < WAR_COOLDOWN) {
      const left = Math.ceil((WAR_COOLDOWN - sinceTheirs) / 60000);
      await reply(`⏳ **${theirs.name}** is licking its wounds. It may be warred against again in ${num(left)} minute(s).`, event.messageID);
      return;
    }

    // Each side wagers up to the stake, but never more than it has,
    // and never less than the minimum — a war over nothing is a
    // parade, not a war.
    const myWager = Math.max(WAR_MIN, Math.min(WAR_STAKE, clamp(mine.treasury)));
    const theirWager = Math.max(WAR_MIN, Math.min(WAR_STAKE, clamp(theirs.treasury)));
    if (clamp(mine.treasury) < WAR_MIN || clamp(theirs.treasury) < WAR_MIN) {
      await reply(
        `❌ Both kingdoms need at least ${kc(WAR_MIN)} in the treasury to make a war worth fighting.\n`
        + `**${mine.name}** has ${kc(mine.treasury)}; **${theirs.name}** has ${kc(theirs.treasury)}.`,
        event.messageID,
      );
      return;
    }

    // Power: numbers, level and coffers all count, so a rich but
    // tiny kingdom is not unbeatable and a huge poor one is not
    // invincible either.
    const power = (k) => (k.members || []).length * 10 + levelOf(k) * 25 + Math.min(clamp(k.treasury), 5000) / 100;
    const myPower = power(mine);
    const theirPower = power(theirs);
    const chance = Math.max(0.05, Math.min(0.95, myPower / (myPower + theirPower)));
    const won = Math.random() < chance;

    // Move the pot first, so the reply can never report a treasury
    // the war did not actually pay out.
    mine.treasury = clamp(mine.treasury) - myWager;
    theirs.treasury = clamp(theirs.treasury) - theirWager;
    const pot = myWager + theirWager;
    mine.lastWarAt = new Date();
    theirs.lastWarAt = new Date();

    let winner, loser, wonWager, lostWager;
    if (won) {
      winner = mine; loser = theirs; wonWager = myWager; lostWager = theirWager;
      mine.treasury = clamp(mine.treasury) + pot;
      mine.stats.warsWon = clamp(mine.stats.warsWon) + 1;
      theirs.stats.warsLost = clamp(theirs.stats.warsLost) + 1;
    } else {
      winner = theirs; loser = mine; wonWager = theirWager; lostWager = myWager;
      theirs.treasury = clamp(theirs.treasury) + pot;
      theirs.stats.warsWon = clamp(theirs.stats.warsWon) + 1;
      mine.stats.warsLost = clamp(mine.stats.warsLost) + 1;
    }
    await save(mine);
    await save(theirs);

    await addXp(winner, 250);
    await addXp(loser, 50);

    await react(won ? '🏆' : '💀');
    await reply(
      `${won ? '🏆' : '💀'} **WAR: ${mine.name} vs ${theirs.name}**\n`
      + '· · · · · · ·\n'
      + `🏟️ ${mine.name}: ${num(mine.members.length)} soldiers, level ${levelOf(mine)} — ${Math.round(chance * 100)}% to win\n`
      + `🏟️ ${theirs.name}: ${num(theirs.members.length)} soldiers, level ${levelOf(theirs)}\n`
      + `💰 Pot: ${kc(pot)} (${kc(myWager)} vs ${kc(theirWager)})\n`
      + `${won ? `🏆 **${mine.name} WINS** and takes the pot.` : `💀 **${theirs.name} WINS** and takes the pot.`}\n`
      + `👑 ${winner.leaderName} pockets ${kc(pot)} for the treasury.\n`
      + `📖 ${loser.name} lost ${kc(lostWager)}. There is no rematch for an hour.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'kingdoms',
  aliases: ['kings', 'kleaderboard', 'kingdomsboard', 'kboard', 'topkingdoms'],
  category: 'kingdom',
  description: '🏆 The kingdom board, ranked by treasury',
  usage: '!kingdoms',
  hint: 'Every kingdom, ranked by treasury. The one at the top has the most money, which is not the same as the best.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdoms', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const top = await Kingdom.find({}).sort({ treasury: -1 }).limit(10).catch(() => null);
    if (!top || !top.length) {
      await reply(
        `🏆 **THE KINGDOM BOARD IS EMPTY**\n`
        + '· · · · · · ·\n'
        + `No kingdom has been founded yet.\n`
        + `👑 Be the first: \`!kingdom create <name>\` — ${kc(FOUND_COST)}.`,
        event.messageID,
      );
      return;
    }

    const rows = top
      .map((k, i) => `${num(i + 1)}. ${k.emoji || '🏰'} **${k.name}** — ${kc(k.treasury)} · level ${levelOf(k)} · ${num((k.members || []).length)} members`)
      .join('\n');

    await react('📜');
    await reply(
      `🏆 **THE KINGDOM BOARD**\n`
      + '· · · · · · ·\n'
      + `${rows}\n\n`
      + `📖 Ranked by treasury. \`!kingdominfo <name>\` reads a kingdom's card.`,
      event.messageID,
    );
  }),
});

  module.exports = commands;
