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
const invService = require('../bot/inventoryService');
const {
  Kingdom,
  FOUND_COST,
  KNIGHT_DONATION,
  MAX_MEMBERS,
  WAR_MIN,
  WAR_STAKE,
  WAR_COOLDOWN,
  levelOf,
  addXp,
  memberRow,
  rankOf,
  cardLines,
  myKingdom,
  kingdomOf,
  fee,
  resolvePerson,
} = require('./kingdomcommon');
const Pet = require('../models/Pet');
const Group = require('../models/Group');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
const canvasKit = require('../bot/canvas');
// The same real-name resolution the cards use, so a text list and a card cannot
// disagree about who somebody is.
const cards = require('../bot/cards');
const { fmt, guard } = require('../bot/helpers');
const permissions = require('../bot/permissions');
const userTarget = require('../bot/target');
const rarity = require('../bot/content');
const { k } = require('../bot/content');

/** Resolve a target or explain how to tag someone.
 *
 * The resolution order lives in bot/target.js; this is the thin command-facing
 * wrapper so every GTA combat command reports the same usage/not-found text. */
async function targetOr(reply, messageID, ref, event, label, api) {
  if (!ref) {
    await reply(`❌ Usage: \`!${label} <user>\` — tag a hunter or use their ID.`, messageID);
    return null;
  }
  const target = await userTarget.userDoc(ref, event, api);
  if (!target) {
    await reply(`❌ No hunter found for \`${ref}\`.`, messageID);
    return null;
  }
  return target;
}

const CASH = 'K-Cash';
const ULTRA = 'iKON-BOT v2 Ultra';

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
  // ── 15 new cars (levels 80–150), each with a mission boost ──
  { id: 'nightowl', name: 'Nightowl', rarity: 'mythic', level: 80, price: k(1650000), power: 1700, color: '#0b0b12', boost: { risk: -0.05 } },
  { id: 'cragger', name: 'Cragger', rarity: 'mythic', level: 86, price: k(1800000), power: 1850, color: '#7a5c3e', boost: { reward: 0.1 } },
  { id: 'velox', name: 'Velox', rarity: 'legendary', level: 90, price: k(1400000), power: 1600, color: '#c0c6d4', boost: { xp: 0.15 } },
  { id: 'bastion', name: 'Bastion', rarity: 'mythic', level: 94, price: k(1950000), power: 1950, color: '#4a4a4a', boost: { wanted: -1 } },
  { id: 'lumen', name: 'Lumen', rarity: 'legendary', level: 98, price: k(1500000), power: 1680, color: '#00d4ff', boost: { risk: -0.08 } },
  { id: 'gravemech', name: 'Gravemech', rarity: 'mythic', level: 102, price: k(2100000), power: 2050, color: '#2b2b2b', boost: { reward: 0.15 } },
  { id: 'solaris', name: 'Solaris', rarity: 'legendary', level: 106, price: k(1600000), power: 1780, color: '#ffd60a', boost: { cost: -0.1 } },
  { id: 'wraith', name: 'Wraith', rarity: 'mythic', level: 110, price: k(2250000), power: 2150, color: '#1a1a2e', boost: { risk: -0.1 } },
  { id: 'auric', name: 'Auric', rarity: 'legendary', level: 114, price: k(1700000), power: 1880, color: '#b14bff', boost: { xp: 0.2 } },
  { id: 'octane', name: 'Octane', rarity: 'mythic', level: 118, price: k(2400000), power: 2250, color: '#ff6b35', boost: { reward: 0.2 } },
  { id: 'mandible', name: 'Mandible', rarity: 'legendary', level: 122, price: k(1800000), power: 1980, color: '#8b5a2b', boost: { wanted: -2 } },
  { id: 'null', name: 'Null', rarity: 'mythic', level: 126, price: k(2550000), power: 2350, color: '#000000', boost: { risk: -0.12 } },
  { id: 'verdict', name: 'Verdict', rarity: 'mythic', level: 130, price: k(2700000), power: 2450, color: '#3d3d3d', boost: { reward: 0.25, xp: 0.1 } },
  { id: 'apostle', name: 'Apostle', rarity: 'mythic', level: 136, price: k(2850000), power: 2550, color: '#6b1e3a', boost: { risk: -0.15 } },
  { id: 'absolute', name: 'Absolute', rarity: 'mythic', level: 142, price: k(3000000), power: 2650, color: '#d9d9d9', boost: { reward: 0.3, xp: 0.15 } },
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
  // ── 15 new weapons (levels 92–140), each with a mission boost ──
  { id: 'nightrail', name: 'Nightrail Railgun', rarity: 'mythic', level: 92, price: k(950000), dmg: 4200, ammo: 2, boost: { risk: -0.05 } },
  { id: 'frostjean', name: 'Frostjean Cannon', rarity: 'mythic', level: 96, price: k(1100000), dmg: 4600, ammo: 2, boost: { reward: 0.15 } },
  { id: 'magnus', name: 'Magnus Repeater', rarity: 'legendary', level: 100, price: k(760000), dmg: 4000, ammo: 6, boost: { wanted: -1 } },
  { id: 'volcanica', name: 'Volcanica Breacher', rarity: 'mythic', level: 104, price: k(1250000), dmg: 5000, ammo: 1, boost: { dmg: 0.2 } },
  { id: 'nullgate', name: 'Nullgate Launcher', rarity: 'mythic', level: 108, price: k(1400000), dmg: 5400, ammo: 2, boost: { xp: 0.2 } },
  { id: 'ironjazz', name: 'Ironjazz Cannon', rarity: 'legendary', level: 112, price: k(820000), dmg: 4400, ammo: 8, boost: { cost: -0.1 } },
  { id: 'sundown', name: 'Sundown Heat CAPS', rarity: 'mythic', level: 116, price: k(1500000), dmg: 5800, ammo: 1, boost: { risk: -0.08 } },
  { id: 'tombstone', name: 'Tombstone Driver', rarity: 'legendary', level: 120, price: k(880000), dmg: 4800, ammo: 4, boost: { wanted: -2 } },
  { id: 'blacklodge', name: 'Blacklodge Missile', rarity: 'mythic', level: 124, price: k(1600000), dmg: 6200, ammo: 1, boost: { reward: 0.2 } },
  { id: 'silverstorm', name: 'Silverstorm Array', rarity: 'mythic', level: 128, price: k(1750000), dmg: 6600, ammo: 6, boost: { xp: 0.25 } },
  { id: 'gravitas', name: 'Gravitas Hammer', rarity: 'legendary', level: 132, price: k(940000), dmg: 5200, ammo: 2, boost: { cost: -0.15 } },
  { id: 'outlast', name: 'Outlast Engine', rarity: 'mythic', level: 136, price: k(1900000), dmg: 7000, ammo: 2, boost: { risk: -0.1 } },
  { id: 'nightwatch', name: 'Nightwatch Repeater', rarity: 'mythic', level: 140, price: k(2050000), dmg: 7400, ammo: 4, boost: { reward: 0.25 } },
  { id: 'zerohour', name: 'Zero-Hour Launcher', rarity: 'mythic', level: 144, price: k(2200000), dmg: 7800, ammo: 1, boost: { wanted: -2, xp: 0.1 } },
  { id: 'absolutezero', name: 'Absolute Zero Cannon', rarity: 'mythic', level: 150, price: k(2500000), dmg: 9000, ammo: 2, boost: { risk: -0.12, reward: 0.15 } },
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
// THE SOLO MISSIONS — the central gtamission system
// ───────────────────────────────────────────────────────────
const HARD_MISSION = {
  id: 'coup', name: 'The Vault Coup', risk: 0.60, reward: [k(18000), k(24000)], wanted: 5,
  steps: ['Cutting the power...', 'Inside the vault...', 'The alarm. All of it...', 'Running.'],
};

// ───────────────────────────────────────────────────────────
// THE SOLO MISSIONS — the central gtamission system
// ───────────────────────────────────────────────────────────
const MISSIONS_15 = [
  { id: 'bankheist', name: 'Bank Heist', difficulty: 'Extreme', level: 1, cost: 0, risk: 0.60, reward: [k(10000), k(25000)], wanted: 3, xp: 500,
    steps: ['Case the branch...', 'Cut the alarm...', 'Inside the vault...', 'Out before the sweep.'],
    events: ['A guard rounds the corner early.', 'A security camera catches you on tape.', 'The vault door is stuck.'] },
  { id: 'drugrun', name: 'Drug Run', difficulty: 'Medium', level: 2, cost: 0, risk: 0.35, reward: [k(2000), k(6000)], wanted: 1, xp: 150,
    steps: ['Picking up the load...', 'Driving the long route...', 'Handing it over.'],
    events: ['A checkpoint appears.', 'The load gets hot. Someone follows.', 'The route closes behind you.'] },
  { id: 'streetrace', name: 'Street Race', difficulty: 'Medium', level: 2, cost: 0, risk: 0.40, reward: [k(2500), k(8000)], wanted: 1, xp: 180,
    steps: ['Gearing up...', 'The start...', 'Third corner...', 'Crossing the line.'],
    events: ['A rival brakes late.', 'A car cuts you off.', 'The race gets messy.'] },
  { id: 'taxi', name: 'Taxi Driver', difficulty: 'Easy', level: 1, cost: 0, risk: 0.10, reward: [k(500), k(1500)], wanted: 0, xp: 80,
    steps: ['Picking up the passenger...', 'Driving the route...', 'Dropping them off.'],
    events: ['The passenger changes the destination.', 'A bike bumps you.', 'A fare doubles the tip.'] },
  { id: 'vehicleast', name: 'Vehicle Theft', difficulty: 'Hard', level: 3, cost: 0, risk: 0.45, reward: [k(4000), k(12000)], wanted: 2, xp: 300,
    steps: ['Finding the target...', 'Getting in...', 'Driving out clean.', 'Cutting the trail.'],
    events: ['A parking guard notices you.', 'The car alarm sounds.', 'You get spotted by a plate reader.'] },
  { id: 'cargodelivery', name: 'Cargo Delivery', difficulty: 'Medium', level: 1, cost: 0, risk: 0.25, reward: [k(1500), k(4500)], wanted: 0, xp: 120,
    steps: ['Loading the cargo...', 'The timed route...', 'Unloading on time.'],
    events: ['Roadwork closes the route.', 'A crate shifts and leaks.', 'You are late and the boss is not happy.'] },
  { id: 'assassination', name: 'Assassination Contract', difficulty: 'Hard', level: 4, cost: 0, risk: 0.55, reward: [k(6000), k(15000)], wanted: 3, xp: 400,
    steps: ['Surveilling the target...', 'Closing in...', 'The shot.', 'Getting off the street.'],
    events: ['The target is not alone.', 'A witness spots you.', 'The contract is fake.'] },
  { id: 'policeescape', name: 'Police Escape', difficulty: 'Extreme', level: 5, cost: 0, risk: 0.50, reward: [k(5000), k(14000)], wanted: 4, xp: 450,
    steps: ['Shaking the tail...', 'The first chase...', 'The bottleneck...', 'Getting clear.'],
    events: ['A patrol car pulls alongside you.', 'The road closes.', 'Your car breaks down.'] },
  { id: 'smuggling', name: 'Smuggling Run', difficulty: 'Medium', level: 3, cost: 0, risk: 0.38, reward: [k(3500), k(10000)], wanted: 2, xp: 220,
    steps: ['Loading the secret cargo...', 'Crossing the checkpoint...', 'Dropping it off.'],
    events: ['The scanner beeps.', 'A bag is heavier than it looks.', 'You get pulled aside.'] },
  { id: 'getaway', name: 'High-Risk Getaway', difficulty: 'Extreme', level: 6, cost: 0, risk: 0.65, reward: [k(12000), k(30000)], wanted: 5, xp: 600,
    steps: ['The last job of the night...', 'The escape route...', 'The final dash.', 'Gone before the dawn.'],
    events: ['The whole city is looking.', 'Your car is blocked.', 'Something follows you.'] },
  { id: 'newscart', name: 'News Cart Run', difficulty: 'Easy', level: 1, cost: 0, risk: 0.10, reward: [k(400), k(1200)], wanted: 0, xp: 60,
    steps: ['Pushing the cart...', 'Half the papers are still wet...', 'Home before the block turns.'],
    events: ['A paper bomb.', 'The cart breaks down.'] },
  { id: 'dougrun', name: 'Courier Run', difficulty: 'Easy', level: 1, cost: 0, risk: 0.15, reward: [k(800), k(2000)], wanted: 0, xp: 100,
    steps: ['Package in the satchel...', 'Taking the long way...', 'Delivered, unsealed, unbothered.'],
    events: ['The customer is late.', 'You take a wrong turn.'] },
  { id: 'carsteal', name: 'Car Steal', difficulty: 'Medium', level: 4, cost: 0, risk: 0.35, reward: [k(2000), k(5500)], wanted: 1, xp: 200,
    steps: ['Breaking into the lock...', 'Ignition. Go...', 'Losing the tail.'],
    events: ['A security guard.', 'The alarm.'] },
  { id: 'forgery', name: 'Forgery Job', difficulty: 'Medium', level: 5, cost: 0, risk: 0.33, reward: [k(5000), k(11000)], wanted: 2, xp: 240,
    steps: ['The stamp is wrong...', 'Nobody has noticed the stamp is wrong...', 'Filed under plausible.'],
    events: ['Someone asks to see it again.', 'The paper is wrong.'] },
  { id: 'hostage', name: 'Hostage Negotiation', difficulty: 'Hard', level: 6, cost: 0, risk: 0.50, reward: [k(8000), k(18000)], wanted: 3, xp: 350,
    steps: ['Talking them down...', 'They want something...', 'Nobody was supposed to pay that.'],
    events: ['The hostage moves.', 'Someone brings a gun.'] },
  { id: 'heistprep', name: 'Vault Prep', difficulty: 'Hard', level: 8, cost: 0, risk: 0.42, reward: [k(14000), k(30000)], wanted: 4, xp: 480,
    steps: ['Reading the plans...', 'The plans are wrong...', 'Redrawing them in the car.'],
    events: ['A second team is on the site.', 'The plans change overnight.'] },
];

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

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));

/** Clamp a signed fraction (or anything) to [lo, hi] without flooring. */
const bound = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const story = () => pick(CRIME_LORE);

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
  // Solo mission state (the gtamission system).
  if (!t.activeMission || typeof t.activeMission !== 'object') t.activeMission = null;
  if (!Array.isArray(t.missionHistory)) t.missionHistory = [];
  // Cars and weapons have 5 lives each (5 hits before they are crushed).
  for (const c of (t.cars || [])) normalizeGear(c);
  for (const w of (t.weapons || [])) normalizeGear(w);
  return t;
}

/** The player's weapon record, or null when the armoury is empty. */
function ownedWeapon(userDoc, id) {
  const t = g(userDoc);
  const ref = id ? findWeapon(id) : null;
  const want = ref ? ref.id : String(id || t.activeWeapon || '');
  return t.weapons.find((w) => w && String(w.id) === want) || null;
}

/** Damage of the active weapon, 0 when they own nothing. */
function weaponDmg(userDoc) {
  const rec = ownedWeapon(userDoc);
  if (!rec) return 0;
  const base = WEAPON_BY_ID.get(rec.id);
  return base ? clamp(base.dmg) : 0;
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
 * The pet bonus on a mission payout. Best effort: a pet bonus must never be
 * the reason a mission refuses to run, so any failure is a flat multiplier.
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

// ───────────────────────────────────────────────────────────
// GEAR RULES — the single source of truth for durability and fuel
// ───────────────────────────────────────────────────────────

const CAR_LIVES = 5;
const WEAPON_LIVES = 5;
const FUEL_LIVES = 3;

/**
 * The car's remaining fuel, in "uses" out of FUEL_LIVES.
 *
 * Fuel lives in two places and they can disagree: the car record keeps a
 * percentage (`rec.fuel`, 0-100) and the shared inventory line keeps a use
 * counter (`line.fuel`, 0-FUEL_LIVES). The use counter is authoritative for
 * "can I take this out for a job"; the percentage is what the HUD shows.
 * A missing line means the car has never been used on a job, so it starts full.
 */
async function fuelUses(userDoc, rec) {
  const line = await invService.line(String(userDoc.uid), rec.id);
  if (!line || line.fuel == null) return FUEL_LIVES;
  return Math.max(0, Math.min(FUEL_LIVES, Math.round(Number(line.fuel))));
}

/** Consume one fuel use. Returns false when the tank is dry. */
async function spendFuel(userDoc, rec) {
  const line = await invService.line(String(userDoc.uid), rec.id);
  const uses = await fuelUses(userDoc, rec);
  if (uses <= 0) return false;
  if (line && line.fuel != null) {
    line.fuel = uses - 1;
    await line.save();
  }
  rec.fuel = Math.max(0, clamp(Number(rec.fuel) || 0) - Math.floor(100 / FUEL_LIVES));
  await save(userDoc);
  return true;
}

/** Normalize a car/weapon record: 5 lives by default, never below 1 unless crushed. */
function normalizeGear(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  if (typeof rec.lives !== 'number' || !Number.isFinite(rec.lives)) rec.lives = CAR_LIVES;
  if (rec.lives < 0) rec.lives = 0;
  return rec;
}

/** A living pet: alive, and equipped if the owner has one, else the strongest living. */
async function livingPet(uid) {
  if (!mongo.isReady()) return null;
  try {
    // eslint-disable-next-line global-require
    const Pet = require('../models/Pet');
    const filter = { ownerUid: String(uid), isDead: false };
    const equipped = await Pet.findOne({ ...filter, equipped: true }).sort({ basePower: -1, level: -1 });
    if (equipped) return equipped;
    const pets = await Pet.find(filter).sort({ basePower: -1, level: -1 });
    return pets[0] || null;
  } catch {
    return null;
  }
}

/**
 * Pet condition on a mission: 0 when fed and watered, negative when hungry or
 * thirsty. Returns a multiplier and a human note so the mission can say why.
 */
async function petCondition(userDoc) {
  const pet = await livingPet(userDoc.uid);
  if (!pet) return { mult: 1, note: '', state: 'none' };
  const hunger = Number.isFinite(pet.hunger) ? pet.hunger : 100;
  const thirst = Number.isFinite(pet.thirst) ? pet.thirst : 100;
  // Fed and watered: full value. Starving or dry: the pet drags and the job goes worse.
  let mult = 1;
  if (hunger <= 20 || thirst <= 20) mult = 0.7;
  else if (hunger <= 40 || thirst <= 40) mult = 0.85;
  const parts = [];
  if (hunger <= 40) parts.push(`hunger ${Math.round(hunger)}`);
  if (thirst <= 40) parts.push(`thirst ${Math.round(thirst)}`);
  return {
    mult,
    note: parts.length ? `🐾 ${pet.name || 'pet'} is ${parts.join(' and ')} — the crew is dragging` : '',
    state: hunger <= 20 || thirst <= 20 ? 'hungry' : 'okay',
  };
}

/** Take the standard 10% cartel tax on a payout, if the player is in a cartel. */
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

/** Damage a car: return true if it is now destroyed (lives hit 0). */
function damageCar(userDoc, rec, hits = 1) {
  if (!rec) return false;
  rec.lives = clamp((rec.lives == null ? CAR_LIVES : rec.lives) - hits);
  if (rec.lives <= 0) rec.crashed = true;
  return rec.lives <= 0;
}

/** Damage a weapon: return true if it is now crushed (lives hit 0). Kept in the
 * inventory so !gtarepair / !gtaremove can act on it; it cannot be fired while crushed. */
function damageWeapon(userDoc, rec, hits = 1) {
  if (!rec) return false;
  rec.lives = clamp((rec.lives == null ? WEAPON_LIVES : rec.lives) - hits);
  if (rec.lives <= 0) {
    rec.crashed = true;
    // Stays in the inventory: a crushed weapon is removed with !gtaremove or
    // revived with !gtarepair, never silently lost.
  }
  return rec.lives <= 0;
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

/** Bank winnings into the GTA purse as well as the wallet. */
async function bank(userDoc, amount) {
  const t = g(userDoc);
  t.money = clamp(t.money) + clamp(amount);
  await save(userDoc);
}

/**
 * Cartel bonus for a member: the cartel backs its people, so missions are
 * slightly safer and pay a little better, and an escape from a hunt is a
 * little easier. Non-members get nothing. Best effort — a missing cartel
 * or database is a flat 1, never a reason to refuse a mission.
 *
 * @returns {object} { mult, note } where mult is a multiplier on mission risk
 */
async function cartelBoost(userDoc) {
  const t = g(userDoc);
  if (!t.cartel) return { mult: 1, note: '' };
  if (!mongo.isReady()) return { mult: 1, note: '' };
  try {
    const group = await Group.findOne({ 'cartel.name': String(t.cartel) }).catch(() => null);
    if (!group || !group.cartel) return { mult: 1, note: '' };
    const member = (group.cartel.members || []).some((m) => String(m.uid) === String(userDoc.uid));
    const isFounder = String(group.cartel.founder) === String(userDoc.uid);
    if (!member && !isFounder) return { mult: 1, note: '' };
    return { mult: 0.9, note: '💀 Your cartel backs you: the heat is thinner.' };
  } catch {
    return { mult: 1, note: '' };
  }
}

/**
 * Settle a war whose clock has run out, and pay the vault to the winner.
 *
 * Called from the cartel command. Returns a line describing the result, or ''
 * when there was nothing to settle. Idempotent: warWinner is cleared once the
 * vault has been paid.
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

  rows.sort((a, b) => clamp(b.score) - clamp(a.score) || String(a.name).localeCompare(String(b.name)));
  const win = rows[0];
  const payout = clamp(cartel.vault);
  cartel.warWinner = String(win.uid);
  cartel.warWinnerName = String(win.name);
  cartel.warEnds = null;
  cartel.vault = 0;
  try { await group.save(); } catch { /* the reply still states the result */ }

  if (payout > 0) {
    try {
      const winnerDoc = await User.findOne({ uid: win.uid });
      if (winnerDoc) {
        winnerDoc.coins = clamp((winnerDoc.coins || 0) + payout);
        await save(winnerDoc);
        await ledger(winnerDoc.uid, 'gta:war_win', payout, winnerDoc.coins, { cartel: cartel.name, payout });
      }
    } catch { /* the result still reports */ }
  }

  return `🏆 **WAR OVER.** ${win.name} won with ${kc(win.score)} and took ${kc(payout)} out of the vault.`
    + (rows.length > 1 ? ` Runner-up: ${rows[1].name} on ${kc(rows[1].score)}.` : '');
}

/**
 * Score a payout toward the running cartel war, if this chat has one.
 * Best effort: a failed war write must never cost the player the money earned.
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

/**
 * Boost from the player's gear, for mission resolution.
 *
 * Each car/weapon may carry `boost: { risk, reward, dmg, wanted, xp, cost }`
 * as a fraction (e.g. -0.1 = 10% less risk). Only the active car and the
 * equipped weapon contribute, and their effects stack additively, capped so
 * a player cannot stack their way to a free mission.
 *
 * @returns {object} { risk, reward, dmg, wanted, xp, cost } fraction deltas
 */
function gearBoost(userDoc) {
  const t = g(userDoc);
  const out = { risk: 0, reward: 0, dmg: 0, wanted: 0, xp: 0, cost: 0 };
  const keys = ['risk', 'reward', 'dmg', 'wanted', 'xp', 'cost'];

  const apply = (rec, kind) => {
    if (!rec || !rec.id) return;
    const cat = kind === 'car' ? CAR_BY_ID.get(rec.id) : WEAPON_BY_ID.get(rec.id);
    if (!cat || !cat.boost) return;
    for (const k of keys) {
      if (typeof cat.boost[k] === 'number') out[k] = bound(out[k] + cat.boost[k], -0.4, 0.5);
    }
  };
  const activeCar = t.activeCar ? (t.cars.find((c) => c && String(c.id) === String(t.activeCar)) || null) : null;
  const activeWeapon = t.activeWeapon ? (t.weapons.find((w) => w && String(w.id) === String(t.activeWeapon)) || null) : null;
  apply(activeCar, 'car');
  apply(activeWeapon, 'weapon');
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
 * Central jail gate for GTA work.
 *
 * While jailed a player cannot do any GTA job except `!gtaescape` (the escape
 * hatch) and `!gtabribe` (buying your way out). Returns true when the caller
 * should reply and stop. Callers pass their command name so the message is
 * accurate; `gtaescape`/`gtabribe` never pass through here.
 *
 * @param {object} userDoc
 * @param {string} cmdName
 * @param {(text:string)=>Promise<any>} reply
 * @param {string} threadID
 * @returns {Promise<boolean>} true if blocked (caller must return)
 */
async function jailBlocksGta(userDoc, cmdName, reply, threadID) {
  if (!jailed(userDoc)) return false;
  const left = jailLeft(userDoc);
  await reply(`🔒 **You are in the cell** — ${left} minute(s) left. GTA work is suspended until you are out. \`!gtaescape\` and \`!gtabribe\` still work.`, threadID);
  return true;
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
    userDoc.coins = clamp(userDoc.coins - due);
    await save(userDoc);
    await ledger(userDoc.uid, 'gta:cops_theft', -due, userDoc.coins, { stolen: due });
  }
  // The hunt is over either way. The stars are not: they cool down on their own
  // or by bribe, which is the whole reason gtawanted tells you to sit still.
  return due > 0 ? `👮 The hunt ran out. They took ${kc(due)} — half of what you were carrying.` : '';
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
 *
 * Fuel lives in the shared inventory line when there is one (that is where
 * `!gtafuel` writes it), so sync readers use it when they can; otherwise the
 * `gta.cars` counter. Callers in async handlers should prefer the inventory
 * service rather than the returned `rec.fuel` once fuel is being changed.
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
/** Every command in this module, in registration order. */
const commands = [];

// ───────────────────────────────────────────────────────────
// THE LIFE — start, stats, missions
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtastart',
    aliases: [],
    category: 'gta',
    description: '🚗 Start your life of crime. Everything after this costs money',
    usage: '!gtastart',
    hint: 'One command, and it is the only free one. Everything after this costs money, and the car costs the most.',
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
    description: '📊 Your GTA record — level, wanted, garage, armoury, winnings',
    usage: '!gtastats',
    hint: 'Your whole record: level, wanted stars, the garage, the armoury and what you have won.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'gtastats', async () => {
      await react('📊');
      const t = g(userDoc);
      await settleHunt(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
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
    description: '🎯 The central solo GTA mission system — ' + MISSIONS_15.length + ' missions, list/info/start/status/abandon/history/leaderboard/rewards',
    usage: '!gtamission [list|info <mission>|start <mission>|status|abandon|history|leaderboard|rewards]',
    hint: 'The day job. Pick a mission from !gtamission list, start it with !gtamission start <mission>. Only one active mission at a time. Solo street race, heist, taxi and robbery all live here.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ event, userDoc, reply, react, api, args, skipCooldown }) => guard(reply, event.messageID, 'gtamission', async () => {
      await react('🎯');
      const t = g(userDoc);

      // Not started: show a short orientation, don't drown a new player.
      if (!t.started) {
        await reply(
          `🚗 You have not started yet. \`!gtastart\` first.\n`
          + `📖 Then \`!gtamission list\` to see the ${MISSIONS_15.length} missions.`,
          event.messageID,
        );
        skipCooldown();
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtamission', reply, event.threadID)) { skipCooldown(); return; }

      const sub = String(args[0] || '').toLowerCase();

      // ── no subcommand: overview ──
      if (!sub) {
        const active = t.activeMission || null;
        await reply(
          `🎯 **SOLO GTA MISSIONS** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `🏅 Level ${t.level} · ⭐ ${stars(t.wanted)}\n`
          + `💼 Missions run: ${num(t.missions)} · Busts: ${num(t.busts)}\n`
          + (active ? `🎯 **ACTIVE:** ${active.name} (started ${new Date(active.startedAt).toLocaleString()}) — \`!gtamission status\` or abandon with \`!gtamission abandon\`\n` : '🎯 No active mission.\n')
          + `\n📋 **${MISSIONS_15.length} missions available**\n`
          + MISSIONS_15.map((m) => `• ${m.emoji || '🎯'} **${m.name}** — ${m.difficulty}${m.level > (t.level || 1) ? ` 🔒Lv${m.level}` : ''} · ${num(m.reward[0])}–${num(m.reward[1])} K-Cash`).join('\n')
          + `\n\n📖 Subcommands: \`!gtamission list\` · \`!gtamission info <mission>\` · \`!gtamission start <mission>\` · \`!gtamission status\` · \`!gtamission abandon\` · \`!gtamission history\` · \`!gtamission leaderboard\` · \`!gtamission rewards\`\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── list ──
      if (sub === 'list' || sub === 'missions') {
        const ready = MISSIONS_15.filter((m) => (m.level || 1) <= (Number(t.level) || 1));
        const locked = MISSIONS_15.filter((m) => (m.level || 1) > (Number(t.level) || 1));
        const fmt = (m) => `${m.emoji || '🎯'} **${m.name}** — ${m.difficulty}${m.level > (t.level || 1) ? ` 🔒Lv${m.level}` : ''} · ${num(m.reward[0])}–${num(m.reward[1])} K-Cash · ⭐+${m.wanted} · ${num(m.xp)} XP`;
        await reply(
          `📋 **THE ${MISSIONS_15.length} MISSIONS** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `✅ **UNLOCKED** (${ready.length})\n`
          + ready.map(fmt).join('\n')
          + (locked.length ? `\n🔒 **LOCKED** (${locked.length})\n` + locked.map(fmt).join('\n') : '')
          + `\n\n📖 \`!gtamission start <mission>\` to take one.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // ── info <mission> ──
      if (sub === 'info') {
        const q = String(args[1] || '').toLowerCase();
        const m = MISSIONS_15.find((x) => x.id === q || x.name.toLowerCase() === q || x.name.toLowerCase().includes(q))
          || MISSIONS_15.find((x) => x.id.startsWith(q));
        if (!m) {
          await reply(`❌ No mission called \`${args[1] || ''}\`. \`!gtamission list\` shows all ${MISSIONS_15.length}.`, event.messageID);
          skipCooldown();
          return;
        }
        await reply(
          `🎯 **${m.name}** · ${m.difficulty}\n`
          + '· · · · · · ·\n'
          + `📖 ${m.steps.join(' ')}\n\n`
          + `🔒 Level requirement: ${m.level}\n`
          + `💰 Reward: ${num(m.reward[0])}–${num(m.reward[1])} K-Cash\n`
          + `⭐ Wanted: +${m.wanted}\n`
          + `🎖️ XP: ${num(m.xp)}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // ── start <mission> ──
      if (sub === 'start') {
        if (!t.started) {
          await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
          skipCooldown();
          return;
        }
        if (jailed(userDoc)) {
          await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left. Missions resume when you are out.`, event.messageID);
          skipCooldown();
          return;
        }
        // Every mission needs all three: a car, a weapon, and a living pet.
        if (!t.cars.length) {
          await reply('🚗 You need a car for missions. `!gtabuycar` first (or `!gtastart` if you have not begun).\n📖 `!gtamission list` shows everything you can try.', event.messageID);
          skipCooldown();
          return;
        }
        if (!t.weapons.length) {
          await reply('🔫 You need a weapon for missions. `!gtabuyweapon` first — a job goes badly without one.', event.messageID);
          skipCooldown();
          return;
        }
        const pet = await livingPet(userDoc.uid);
        if (!pet) {
          await reply('🐾 You need a living pet for a crew job. `!adopt` first, or `!petwake`/`!petrevive` if yours is dead.', event.messageID);
          skipCooldown();
          return;
        }
        // Fuel: the car needs a use left in the tank.
        const activeCarRec = ownedCar(userDoc);
        if (!activeCarRec) {
          await reply('🚗 You need a car for missions. `!gtabuycar` first.', event.messageID);
          skipCooldown();
          return;
        }
        if (!(await fuelUses(userDoc, activeCarRec) > 0)) {
          await reply(`⛽ The ${CAR_BY_ID.get(activeCarRec.id)?.name || 'car'} is out of fuel uses. \`!gtafuel\` to fill up (${FUEL_LIVES} uses per tank).`, event.messageID);
          skipCooldown();
          return;
        }
        if (t.activeMission) {
          await reply(`🎯 You already have an active mission: \`${t.activeMission.name}\`. Finish or abandon it first with \`!gtamission abandon\`.`, event.messageID);
          skipCooldown();
          return;
        }
        const q = String(args[1] || '').toLowerCase();
        const m = MISSIONS_15.find((x) => x.id === q || x.name.toLowerCase() === q || x.name.toLowerCase().includes(q))
          || MISSIONS_15.find((x) => x.id.startsWith(q));
        if (!m) {
          await reply(`❌ No mission called \`${args[1] || ''}\`. \`!gtamission list\` shows all ${MISSIONS_15.length}.`, event.messageID);
          skipCooldown();
          return;
        }
        if ((m.level || 1) > (Number(t.level) || 1)) {
          await reply(`🔒 **${m.name}** needs Level ${m.level}. You are Level ${t.level}.`, event.messageID);
          skipCooldown();
          return;
        }
        // Entry cost
        if (m.cost > 0) {
          const paid = await spend(userDoc, m.cost, 'gta:mission_entry', { mission: m.id });
          if (!paid.ok) {
            await reply(`${paid.reason}\n💰 Entry cost: ${kc(m.cost)}.`, event.messageID);
            return;
          }
        }
        // Set active mission and immediately resolve it (turn-based, simulated).
        t.activeMission = { id: m.id, name: m.name, startedAt: new Date(), difficulty: m.difficulty, reward: m.reward, wanted: m.wanted, xp: m.xp };
        await save(userDoc);

        await reply(
          `🎯 **MISSION STARTED: ${m.name.toUpperCase()}** · ${m.difficulty}\n`
          + '· · · · · · ·\n'
          + `📍 Risk ~${Math.round(m.risk * 100)}% · Reward ${num(m.reward[0])}–${num(m.reward[1])} K-Cash · ⭐+${m.wanted} · 🎖️ ${num(m.xp)} XP\n`,
          event.messageID,
        );
        // Run the steps.
        for (const step of m.steps) {
          await sleep(500);
          await reply(`▸ ${step}`, event.messageID);
        }
        // Randomized events.
        for (const ev of (m.events || [])) {
          if (Math.random() < 0.5) {
            await reply(`⚠️ ${ev}`, event.messageID);
          }
        }
        // Resolve.
        const power = carPower(userDoc);
        // A mission burns one fuel use from the car's tank.
        await spendFuel(userDoc, ownedCar(userDoc));
        const petState = await petCondition(userDoc);
        const boost = gearBoost(userDoc);
        const cartelB = await cartelBoost(userDoc);
        let risk = m.risk;
        if (power > 0) risk = Math.max(0.15, Math.min(0.85, risk - power / 8000));
        // Gear boosts: the active car and equipped weapon can lower risk, raise
        // reward, add xp or soften the wanted level.
        risk = bound(risk + boost.risk, 0.05, 0.95);
        let rewardMult = 1 + boost.reward;
        let xpMult = 1 + boost.xp;
        // A member's cartel backs the job: slightly safer, slightly better paid.
        risk = bound(risk * cartelB.mult, 0.05, 0.95);
        rewardMult *= (1 / cartelB.mult); // cartelB.mult < 1 lowers risk; reward goes up
        // A hungry or thirsty pet makes the job go worse.
        risk = bound(risk * petState.mult, 0.05, 0.95);
        rewardMult *= petState.mult;
        const wantedBoost = Math.round(boost.wanted);
        const failed = Math.random() < risk;

        t.missions = clamp(t.missions) + 1;
        if (failed) {
          t.busts = clamp(t.busts) + 1;
          // Failure adds five stars and ten minutes in the cell.
          const stars2 = await addWanted(userDoc, 5);
          jail(userDoc, 10, 'gta:mission_jail');
          // 30% chance the cops take a car or a weapon — never a pet. Crushed,
          // not deleted: !gtarepair can save it, !gtareremove clears it.
          const gearPool = [...t.cars.map((c) => ({ kind: 'car', rec: c })), ...t.weapons.map((w) => ({ kind: 'weapon', rec: w }))];
          let taken = null;
          if (gearPool.length && Math.random() < 0.3) {
            const pick = gearPool[Math.floor(Math.random() * gearPool.length)];
            damageCar(userDoc, pick.rec, pick.rec.lives); // crush to 0
            taken = pick;
          }
          await save(userDoc);
          const lines = [
            `💥 **IT WENT WRONG — ${m.name.toUpperCase()}**`,
            '· · · · · · ·',
            '📉 Bust! Nothing paid.',
            `⭐ Wanted ${stars(stars2)} (${stars2}/5) — +5 for the bust`,
            `🔒 Jailed 10 minutes. No GTA work until you are out.`,
          ];
          if (petState.note) lines.push(petState.note);
          if (taken) {
            const nm = taken.kind === 'car' ? CAR_BY_ID.get(taken.rec.id)?.name || 'car' : WEAPON_BY_ID.get(taken.rec.id)?.name || 'weapon';
            lines.push(`🔨 The cops took your ${nm} — it is crushed (0 lives). \`!gtarepair\` to fix it or \`!gtaremove\` to scrap it.`);
          }
          lines.push('📖 ' + story());
          await reply(lines.join('\n'), event.messageID);
        } else {
          let reward = rand(m.reward[0], m.reward[1]);
          reward = Math.floor(reward * rewardMult);
          const tax = await cartelTax(userDoc, event, reward);
          const net = Math.max(0, reward - tax);
          await earn(userDoc, net, 'gta:mission', { mission: m.id, reward: net });
          const ups = await grantXp(userDoc, Math.floor(m.xp * xpMult));
          const stars2 = await addWanted(userDoc, Math.max(0, m.wanted + wantedBoost));
          // Record history.
          t.missionHistory = t.missionHistory || [];
          t.missionHistory.push({ mission: m.name, id: m.id, result: 'win', date: new Date(), reward: net });
          if (t.missionHistory.length > 50) t.missionHistory = t.missionHistory.slice(-50);
          await save(userDoc);

          const lines = [
            `🏆 **MISSION COMPLETE: ${m.name.toUpperCase()}**`,
            '· · · · · · ·',
            `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}`,
            `⭐ Wanted ${stars(stars2)} (${stars2}/5)`,
            `🎖️ XP +${num(m.xp)}${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}`,
            `👛 Wallet: ${kc(userDoc.coins)}`,
          ];
          if (petState.note) lines.push(petState.note);
          if (cartelB.note) lines.push(cartelB.note);
          lines.push('📖 ' + story());
          await reply(lines.join('\n'), event.messageID);
        }
        return;
      }

      // ── status ──
      if (sub === 'status') {
        if (!t.activeMission) {
          await reply(`🎯 No active mission. \`!gtamission start <mission>\` to take one.`, event.messageID);
          skipCooldown();
          return;
        }
        const m = t.activeMission;
        await reply(
          `🎯 **ACTIVE MISSION: ${m.name}** · ${m.difficulty}\n`
          + '· · · · · · ·\n'
          + `📍 Started: ${new Date(m.startedAt).toLocaleString()}\n`
          + `💰 Reward: ${num(m.reward[0])}–${num(m.reward[1])} K-Cash · ⭐+${m.wanted} · 🎖️ ${num(m.xp)} XP\n`
          + `📖 \`!gtamission abandon\` to quit.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // ── abandon ──
      if (sub === 'abandon') {
        if (!t.activeMission) {
          await reply(`🎯 No active mission to abandon.`, event.messageID);
          skipCooldown();
          return;
        }
        const m = t.activeMission;
        t.activeMission = null;
        await save(userDoc);
        await reply(`🚪 **MISSION ABANDONED** — you left \`${m.name}\`. Nothing paid.\n📖 ${story()}`, event.messageID);
        return;
      }

      // ── history ──
      if (sub === 'history') {
        const hist = t.missionHistory || [];
        if (!hist.length) {
          await reply(`🧾 No mission history yet. \`!gtamission start <mission>\` to begin.`, event.messageID);
          skipCooldown();
          return;
        }
        const lines = hist.slice(-15).reverse().map((h) =>
          `${h.result === 'win' ? '✅' : '💥'} ${h.mission} — ${h.date ? new Date(h.date).toLocaleDateString() : '?'}${h.reward ? ` · ${kc(h.reward)}` : ''}`
        );
        await reply(`🧾 **MISSION HISTORY**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 ${story()}`, event.messageID);
        return;
      }

      // ── leaderboard ──
      if (sub === 'leaderboard') {
        if (!mongo.isReady()) {
          await reply('📖 No leaderboard without the database.', event.messageID);
          return;
        }
        const top = await User.find({ 'gta.started': true }).sort({ 'gta.missions': -1 }).limit(10).lean();
        if (!top.length) {
          await reply('🏆 No missions run yet.', event.messageID);
          return;
        }
        const lines = top.map((u, i) => `#${i + 1} ${u.name || 'Hunter'} — ${num(u.gta.missions)} missions · ${num(u.gta.busts)} busts`).join('\n');
        await reply(`🏆 **MISSION LEADERBOARD**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
        return;
      }

      // ── rewards ──
      if (sub === 'rewards') {
        const active = t.activeMission;
        await reply(
          `🎁 **MISSION REWARDS**\n`
          + '· · · · · · ·\n'
          + (active
            ? `📍 Active: ${active.name} — ${num(active.reward[0])}–${num(active.reward[1])} K-Cash · ⭐+${active.wanted} · 🎖️ ${num(active.xp)} XP\n`
            : '📍 No active mission.\n')
          + `🏆 Cartel: 10% of payout to the cartel vault\n`
          + `📖 \`!gtamission list\` · \`!gtamission start <mission>\`\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await reply(`❌ Unknown \`!gtamission\` subcommand \`${sub}\`. Try \`!gtamission list\`.`, event.messageID);
      skipCooldown();
    }),
  });


  commands.push({
    name: 'gtagarage',
    aliases: ['gtakeys', 'gtagarageview'],
    category: 'gta',
    description: '🔑 Your garage — pick which car is active',
    usage: '!gtagarage [car]',
    hint: 'The cars you own, and which one is on the road. The active car is the one that drives.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'gtagarage', async () => {
      await react('🔑');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (!t.cars.length) {
        await reply('🔑 Empty garage. `!gtabuycar <name>` first.', event.messageID);
        skipCooldown();
        return;
      }

      const want = String(args[0] || '').toLowerCase();
      if (!want) {
        const rows = t.cars.map((c) => {
          const base = CAR_BY_ID.get(c.id);
          if (!base) return `• ??? (${c.id})`;
          const flags = [
            c.id === t.activeCar ? '▶ active' : '',
            c.tuned ? '+20 tuned' : '',
            c.crashed ? '💥 crashed' : '',
            `⛽ ${clamp(c.fuel)}%`,
          ].filter(Boolean).join(' · ');
          return `• **${base.name}** — ${num(base.power)} pwr — ${flags}`;
        });
        await reply(
          `🔑 **YOUR GARAGE (${t.cars.length})**\n· · · · · · ·\n${rows.join('\n')}\n\n`
          + `Switch with \`!gtagarage <name>\``,
          event.messageID,
        );
        return;
      }

      const car = findCar(want);
      const rec = car && t.cars.find((c) => c && c.id === car.id);
      if (!rec) {
        await reply(`❌ You do not own that car.`, event.messageID);
        return;
      }
      if (rec.crashed) {
        await reply(`💥 The ${car.name} is on a lift. \`!gtarepair\` first.`, event.messageID);
        return;
      }
      if (clamp(rec.fuel) <= 0) {
        await reply(`⛽ The ${car.name} is dry. \`!gtafuel\` first.`, event.messageID);
        return;
      }

      t.activeCar = rec.id;
      await save(userDoc);
      await reply(`▶ **${car.name}** is the one you take out. · CHAPTER 2: FIRST WHIP\n⚡ ${num(carPower(userDoc))} power\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtaequip',
    aliases: ['equip', 'gtaselect'],
    category: 'gta',
    description: '🎯 Set the car and weapon your missions use',
    usage: '!gtaequip [car <name>] [weapon <name>]',
    hint: 'Marks the car and gun your missions, escapes and heists use. With no arguments it shows your current loadout.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaequip', async () => {
      await react('🎯');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      const rest = args.join(' ').toLowerCase();

      // No arguments: show the loadout.
      if (!rest || rest === 'show' || rest === 'list') {
        const car = t.activeCar ? (CAR_BY_ID.get(t.activeCar) || null) : null;
        const gun = t.activeWeapon ? (WEAPON_BY_ID.get(t.activeWeapon) || null) : null;
        await reply(
          `🎯 **YOUR LOADOUT** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `🚗 Car: ${car ? car.name : 'none'}${car ? ` ⚡ ${num(carPower(userDoc))} pwr` : ''}\n`
          + `🔫 Weapon: ${gun ? gun.name : 'none'}${gun ? ` — ${num(gun.dmg)} dmg` : ''}\n`
          + `🎯 Missions use this car and gun.\n`
          + `📖 \`!gtaequip car <name>\` · \`!gtaequip weapon <name>\``,
          event.messageID,
        );
        return;
      }

      // "car <name>" or "weapon <name>"
      const m = rest.match(/^(car|weapon)\s+(.+)$/);
      if (!m) {
        await reply('🎯 Usage: `!gtaequip car <name>` or `!gtaequip weapon <name>`, or `!gtaequip` to show your loadout.', event.messageID);
        return;
      }
      const kind = m[1];
      const target = m[2];

      if (kind === 'car') {
        const car = findCar(target);
        if (!car) {
          await reply('❌ No such car. `!gtacarshop` lists the lot.', event.messageID);
          return;
        }
        if (!t.cars.some((c) => c && c.id === car.id)) {
          await reply(`🚗 You do not own the ${car.name}. Buy it with \`!gtabuycar ${car.name}\`.`, event.messageID);
          return;
        }
        t.activeCar = car.id;
        await save(userDoc);
        await reply(`🚗 **${car.name}** is now the car your missions use.`, event.messageID);
        return;
      }

      const gun = findWeapon(target);
      if (!gun) {
        await reply('❌ No such weapon. `!gtaweaponshop` lists the stock.', event.messageID);
        return;
      }
      if (!t.weapons.some((w) => w && w.id === gun.id)) {
        await reply(`🔫 You do not own the ${gun.name}. Buy it with \`!gtabuyweapon ${gun.name}\`.`, event.messageID);
        return;
      }
      t.activeWeapon = gun.id;
      await save(userDoc);
      await reply(`🔫 **${gun.name}** is now the weapon your missions use — ${num(gun.dmg)} damage.`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtafuel',
    aliases: ['gtagas'],
    category: 'gta',
    description: '⛽ Fill the tank — 500 coins, and it is never enough',
    usage: '!gtafuel',
    hint: '500 coins for a full tank, and it is never as much as you need.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtafuel', async () => {
      await react('⛽');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtagarage <name>` to pick one.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (clamp(rec.fuel) >= 100 && (await fuelUses(userDoc, rec)) >= FUEL_LIVES) {
        await reply(`⛽ The ${base.name} tank is already full.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 500, 'gta:fuel', { car: rec.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.fuel = 100;
      await save(userDoc);
      // Keep the shared inventory vehicle in step so `!inventory` and
      // `!inventory repair`/`!inventory use` show the same tank.
      const line = await invService.line(String(userDoc.uid), rec.id);
      if (line && line.fuel != null) {
        line.fuel = FUEL_LIVES;
        await line.save();
      }

      await reply(`⛽ **TANK FULL** — ${FUEL_LIVES} uses.\n· · · · · · ·\n💸 -500\n🚙 ${base.name}\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtarepair',
    aliases: ['fix'],
    category: 'gta',
    description: '🔧 Repair a crushed car or weapon — restores all 5 lives',
    usage: '!gtarepair [car|weapon <name>]',
    hint: 'Fixes a crushed car or weapon back to full lives. Costs K-Cash, scaling with the item. With no argument it repairs your active car.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarepair', async () => {
      await react('🔧');
      const t = g(userDoc);
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }

      const what = String(args[0] || '').toLowerCase();
      let rec = null;
      let base = null;
      let kind = '';

      if (what === 'car' || what === 'weapon') {
        kind = what;
        const target = args.slice(1).join(' ') || '';
        if (what === 'car') rec = target ? ownedCar(userDoc, target) : ownedCar(userDoc);
        else rec = target ? (t.weapons.find((w) => w && (String(w.id) === target.toLowerCase() || (WEAPON_BY_ID.get(target.toLowerCase()) && w.id === WEAPON_BY_ID.get(target.toLowerCase()).id))) || t.weapons.find((w) => w && String(w.id).toLowerCase() === target.toLowerCase())) : null;
        if (what === 'weapon') base = rec ? WEAPON_BY_ID.get(rec.id) : null;
        else base = rec ? CAR_BY_ID.get(rec.id) : null;
      } else {
        // No kind: try the active car first, then the active weapon.
        rec = ownedCar(userDoc);
        if (rec) { kind = 'car'; base = CAR_BY_ID.get(rec.id); }
        else {
          rec = t.activeWeapon ? (t.weapons.find((w) => w && w.id === t.activeWeapon) || null) : null;
          if (rec) { kind = 'weapon'; base = WEAPON_BY_ID.get(rec.id); }
        }
      }

      if (!rec || !base) {
        await reply('🔧 Nothing to repair. Use `!gtagarage <name>` to pick a car, and `!gtaweapons` to see your weapons.\n📖 `!gtarepair car <name>` or `!gtarepair weapon <name>`.', event.messageID);
        return;
      }
      if ((rec.lives == null ? CAR_LIVES : rec.lives) > 0) {
        await reply(`🔧 ${base.name} is fine (${rec.lives}/${kind === 'car' ? CAR_LIVES : WEAPON_LIVES}). Nothing to fix.`, event.messageID);
        return;
      }

      // Cost scales with power/damage so a Phantom Prime is a real event.
      const power = kind === 'car' ? base.power : base.dmg;
      const bill = clamp(Math.floor(500 + power * 0.5));
      const paid = await spend(userDoc, bill, 'gta:repair', { gear: kind, id: rec.id });
      if (!paid.ok) {
        await reply(`${paid.reason}\n💵 The bill is ${kc(bill)}.`, event.messageID);
        return;
      }

      rec.lives = kind === 'car' ? CAR_LIVES : WEAPON_LIVES;
      rec.crashed = false;
      await save(userDoc);

      await reply(
        `🔧 **BACK IN THE GARAGE.**\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(bill)}\n`
        + `${kind === 'car' ? '🚗' : '🔫'} ${base.name} · ${rec.lives} lives\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtaremove',
    aliases: ['scrap'],
    category: 'gta',
    description: '🗑️ Scrape a crushed car or weapon — only works on 0-life gear',
    usage: '!gtaremove car|weapon <name>',
    hint: 'Deletes a crushed car or weapon from your garage. It refuses anything that still has lives, so you cannot scrap a good car by accident.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaremove', async () => {
      await react('🗑️');
      const t = g(userDoc);
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }

      const what = String(args[0] || '').toLowerCase();
      let kind = what;
      if (what !== 'car' && what !== 'weapon') {
        // No kind: infer from what is crushed.
        const crushedCar = t.cars.find((c) => c && (c.crashed || c.lives <= 0));
        const crushedWeapon = t.weapons.find((w) => w && (w.crashed || w.lives <= 0));
        if (crushedCar && !crushedWeapon) kind = 'car';
        else if (crushedWeapon && !crushedCar) kind = 'weapon';
        else {
          await reply('🗑️ Which one? `!gtaremove car <name>` or `!gtaremove weapon <name>`.', event.messageID);
          return;
        }
      }

      const target = args.slice(1).join(' ').trim();
      if (!target) {
        await reply(`🗑️ Which ${kind}? Usage: \`!gtaremove ${kind} <name>\`.`, event.messageID);
        return;
      }

      let rec = null;
      if (kind === 'car') rec = t.cars.find((c) => c && (String(c.id) === target.toLowerCase() || (CAR_BY_ID.get(target.toLowerCase()) && c.id === CAR_BY_ID.get(target.toLowerCase()).id)));
      else rec = t.weapons.find((w) => w && (String(w.id) === target.toLowerCase() || (WEAPON_BY_ID.get(target.toLowerCase()) && w.id === WEAPON_BY_ID.get(target.toLowerCase()).id)));

      if (!rec) {
        await reply(`🗑️ No ${kind} called \`${target}\`.`, event.messageID);
        return;
      }
      const lives = rec.lives == null ? (kind === 'car' ? CAR_LIVES : WEAPON_LIVES) : rec.lives;
      if (lives > 0) {
        await reply(`🗑️ Your ${kind} still has ${lives} life(s). Repair it first, or scrap it only when crushed.`, event.messageID);
        return;
      }

      if (kind === 'car') t.cars = t.cars.filter((c) => c !== rec);
      else t.weapons = t.weapons.filter((w) => w !== rec);
      if (t.activeCar && String(t.activeCar) === String(rec.id)) t.activeCar = '';
      if (t.activeWeapon && String(t.activeWeapon) === String(rec.id)) t.activeWeapon = '';
      await save(userDoc);

      await reply(
        `🗑️ **SCRAPPED.**\n`
        + '· · · · · · ·\n'
        + `❌ ${kind === 'car' ? '🚗' : '🔫'} ${target} removed\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });



  commands.push({
    name: 'gtacustomize',
    aliases: ['gtapaintjob'],
    category: 'gta',
    description: '🎨 Repaint the car — 1,000 and a card showing the new colour',
    usage: '!gtacustomize <colour>',
    hint: 'A new colour for 1,000, and a card showing it. It is the cheapest way to enjoy a car.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacustomize', async () => {
      await react('🎨');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtagarage <name>` to pick one.', event.messageID);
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
      await save(userDoc);

      const painted = { ...base, color: colour.hex };
      const card = await carCard(painted, carPower(userDoc), t.wanted, colour.name.toUpperCase());
      if (card) {
        await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
      } else {
        await reply(`🎨 **${base.name} is now ${colour.name}.**\n💸 -1,000\n📖 ${story()}`, event.messageID);
      }
    }),
  });


  commands.push({
    name: 'gtaweapons',
    aliases: ['gtaarmoury', 'gtaguns'],
    category: 'gta',
    description: '🔫 Your armoury — pick which gun is equipped',
    usage: '!gtaweapons [gun]',
    hint: 'The guns you own and which one is in your hand. The equipped one is the one that fires.',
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
        const rows = t.weapons.map((w) => {
          const base = WEAPON_BY_ID.get(w.id);
          if (!base) return `• ??? (${w.id})`;
          return `• **${base.name}** — ${num(base.dmg)} dmg — ${num(w.ammo)} rounds${w.id === t.activeWeapon ? ' — ▶ equipped' : ''}`;
        });
        await reply(
          `🔫 **YOUR ARMOURY (${t.weapons.length})** · CHAPTER 3: GET ARMED\n· · · · · · ·\n${rows.join('\n')}\n\n`
          + `Equip with \`!gtaweapons <gun>\``,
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

      t.activeWeapon = rec.id;
      await save(userDoc);
      await reply(`▶ **${gun.name}** equipped — ${num(gun.dmg)} damage, ${num(rec.ammo)} rounds.`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtashoot',
    aliases: ['gtashootgun', 'gtapistol'],
    category: 'gta',
    description: '💥 Fire the equipped gun — ammo, misses, loot, and 3 lives on your weapon',
    usage: '!gtashoot [@user]',
    hint: 'Fire the equipped gun. Each shot costs a round and can cost a weapon life. Missed shots may drop loot. A dry gun needs resupply via !gtamission or a shop.',
    cooldown: 45,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'gtashoot', async () => {
      await react('💥');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtamission', reply, event.threadID)) { skipCooldown(); return; }

      const rec = ownedWeapon(userDoc);
      if (!rec) {
        await reply('🔫 No gun equipped. `!gtabuyweapon pistol` first.', event.messageID);
        return;
      }
      const base = WEAPON_BY_ID.get(rec.id);
      if (clamp(rec.ammo) <= 0) {
        await reply(`🈳 **EMPTY.** The ${base.name} is dry. Resupply with \`!gtamission\` (or a weapon shop) — ammo does not refill by itself.`, event.messageID);
        return;
      }

      // Fire.
      rec.ammo = clamp(rec.ammo) - 1;
      const stars2 = await addWanted(userDoc, 1);
      const target = args[0] ? await targetOr(reply, event.messageID, args[0], event, 'gtashoot') : null;
      const dmg = weaponDmg(userDoc);

      await reply(`💥 **BANG.** ${base.name} · ${num(dmg)} dmg · ${num(rec.ammo)} rounds left · weapon lives ${clamp(rec.lives == null ? WEAPON_LIVES : rec.lives)}/${WEAPON_LIVES}`, event.messageID);
      await sleep(500);

      const hit = Math.random() < 0.65;

      if (target && hit) {
        // Hit: damage the target's weapon life and raise their heat.
        const frec = ownedWeapon(target);
        let note = '';
        if (frec) {
          const dead = damageWeapon(target, frec, 1);
          await save(target);
          note = dead ? `\n💥 Their ${WEAPON_BY_ID.get(frec.id).name} was DESTROYED.` : `\n🔫 Their weapon lost a life.`;
        }
        await addWanted(target, 2);
        await save(target);
        await reply(
          `🎯 **YOU HIT ${target.name}.**${note}\n`
          + '· · · · · · ·\n'
          + `⭐ They are now wanted ${stars(target.gta.wanted)} (${target.gta.wanted}/5)\n`
          + `⭐ You are wanted ${stars(stars2)} (${stars2}/5)\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      if (Math.random() < 0.25) {
        // A miss or a hit on nobody can drop loot.
        const loot = rand(100, 600);
        await earn(userDoc, loot, 'gta:shoot_loot', {});
        await bank(userDoc, loot);
        await reply(`💵 Dropped something worth ${kc(loot)}. ⭐ Wanted ${stars(stars2)} (${stars2}/5)`, event.messageID);
        return;
      }

      // Miss / nothing.
      await reply(`💨 **Nothing but noise.** ⭐ Wanted ${stars(stars2)} (${stars2}/5)\n📖 ${story()}`, event.messageID);
    }),
  });

// ───────────────────────────────────────────────────────────
// THE HEAT — cops, bribes, escape
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'gtawanted',
    aliases: ['gtawantedlevel', 'gtaheat'],
    category: 'gta',
    description: '⭐ Your wanted level, what the heat is doing, and what it will cost',
    usage: '!gtawanted',
    hint: 'Your wanted level, what the heat is doing to you, and what it will cost to sit still.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtawanted', async () => {
      await react('⭐');
      const t = g(userDoc);
      const collected = await settleHunt(userDoc);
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
        + (collected ? `${collected}\n` : '')
        + (heatLines.length ? `${heatLines.join('\n')}\n` : '')
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + (wanted > 0 ? '📖 Hold still long enough and the heat cools on its own.' : '📖 Nobody is looking. Keep it that way.'),
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtabribe',
    aliases: ['gtapaybribe'],
    category: 'gta',
    description: '🛡️ Buy your way out of a hunt — the heat clears completely',
    usage: '!gtabribe',
    hint: 'Buys your way out of a hunt. The heat clears completely, and it is not cheap.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabribe', async () => {
      await react('🛡️');
      const t = g(userDoc);
      // Bribery works even while jailed: it is the way out of the cell.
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
      t.jailedUntil = null; // paying the bribe also buys your way out of the cell
      await save(userDoc);

      await reply(
        `🛡️ **THE HUNT IS OFF.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(price)}\n`
        + `⭐ Wanted ${stars(0)} (0/5)\n`
        + `🔒 Released from the cell\n`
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
    description: '🏃 Outrun the police — multi-stage chase, the faster the car the better the odds',
    usage: '!gtaescape',
    hint: 'Outrun a five-star hunt in stages. Your car lives (5) and your speed matters. Lose a stage and the cops close in; get cornered and it is jail. A cartel member escapes a little easier.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaescape', async () => {
      await react('🏃');
      const t = g(userDoc);
      // Escaping is the point of the jail: while locked up, `!gtaescape` is the
      // way out, so it is allowed to run even when jailed.
      const hunting = t.copsHuntUntil && new Date(t.copsHuntUntil).getTime() > Date.now();
      if (clamp(t.wanted) < 5 && !hunting && !jailed(userDoc)) {
        await reply('🏃 Nobody is chasing you. Go and start something.', event.messageID);
        return;
      }

      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No car. You cannot outrun a police car on foot. `!gtaescape` needs the garage.', event.messageID);
        return;
      }
      if (rec.crashed) {
        await reply(`💥 The ${CAR_BY_ID.get(rec.id).name} is on a lift. \`!gtarepair\` first.`, event.messageID);
        return;
      }

      const base = CAR_BY_ID.get(rec.id);
      const pwr = carPower(userDoc);
      const bonus = (rec.nitro ? 15 : 0) + (rec.tuned ? 5 : 0) + (rec.carbon ? 10 : 0);
      const cartelB = await cartelBoost(userDoc);
      const boostPct = cartelB.mult < 1 ? 12 : 0; // a member's cartel eases the chase
      const chance = Math.max(0.02, Math.min(0.95, pwr / 1200 + bonus / 100 + boostPct));
      // Cars have 5 lives: each lost stage costs one. At 0 the car is crushed.
      const lives = clamp(rec.lives == null ? CAR_LIVES : rec.lives);

      // Fuel is the car's own counter, not durability: a long chase burns
      // tank even when the car is only scratched. One point per run; when the
      // tank empties the run is called off with a `!gtafuel` nudge rather than
      // letting the player drive on a dry tank.
      const line = await invService.line(String(userDoc.uid), rec.id);
      if (line && line.fuel != null) {
        if (Number(line.fuel) <= 0) {
          await reply(`⛽ The ${base.name} is dry. \`!gtafuel\` first.`, event.messageID);
          return;
        }
        line.fuel = Math.max(0, Number(line.fuel) - 1);
        await line.save();
        rec.fuel = Number(line.fuel) * 100 / (line.maxFuel || 3);
      }

      await reply(
        `🏃 **THE CHASE** · ${base.name} ⚡ ${num(pwr)} power\n`
        + '· · · · · · ·\n'
        + `🚔 ${clamp(t.wanted)}/5 wanted · 🚗 Car lives: ${lives}/${CAR_LIVES}\n`
        + `📍 Stage 1: Shake the tail...`,
        event.messageID,
      );

      let caught = false;
      for (let stage = 1; stage <= 3 && !caught; stage += 1) {
        await sleep(700);
        const stageChance = Math.max(0.03, Math.min(0.95, chance - stage * 0.12));
        if (Math.random() < stageChance) {
          await reply(`▸ Stage ${stage}: you lose them. The gap opens up.`, event.messageID);
        } else {
          // A lost stage costs a car life.
          const dead = damageCar(userDoc, rec, 1);
          await save(userDoc);
          await reply(
            `▸ Stage ${stage}: they cut you off!\n`
            + `💥 The ${base.name} takes a hit. Car lives: ${rec.lives}/${CAR_LIVES}\n`
            + (dead ? `💥 THE CAR IS CRUSHED — ${t.wanted} wanted.` : ''),
            event.messageID,
          );
          if (dead) {
            caught = true;
            await jail(userDoc, 15, 'gta:jail_escape_total');
            t.wanted = 0; t.wantedAt = null; t.copsHuntUntil = null;
            await save(userDoc);
            await reply(
              `🚔 **CAR TOTALED — YOU ARE IN THE CELL.**\n`
              + '· · · · · · ·\n'
              + `🔒 15 minutes.\n`
              + `⭐ The heat is off your record.\n`
              + `📖 ${story()}`,
              event.messageID,
            );
            return;
          }
        }
      }

      if (!caught) {
        // Survived the whole chase.
        t.wanted = Math.max(0, clamp(t.wanted) - 2);
        t.copsHuntUntil = null;
        if (t.wanted === 0) t.wantedAt = null;
        await save(userDoc);
        await reply(
          `🏆 **YOU LOST THEM.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
          + `🚨 The hunt is called off. Car intact.\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
      }
    }),
  });


// ───────────────────────────────────────────────────────────
// HONEST WORK AND THE BIG ONE
// ───────────────────────────────────────────────────────────




// ───────────────────────────────────────────────────────────
// RACING AND PVP
// ───────────────────────────────────────────────────────────


  // ─────────────────────────────────────────────────────────
  // MULTIPLAYER STREET RACE — lobby opens, 10s join window, then green light
  // ─────────────────────────────────────────────────────────




// ───────────────────────────────────────────────────────────
// CARTEL CREATE — start a cartel in this chat
// ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtacreate',
    aliases: ['cartelcreate', 'gtafound'],
    category: 'gta',
    description: '💀 Create a cartel in this chat — you are the founder',
    usage: '!gtacreate <name>',
    hint: 'Found a cartel. Only one cartel per chat. You become the founder and pay the 10% mission tax into the vault.',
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
    hint: 'Join the cartel in this chat. Your 10% mission tax goes to the cartel vault.',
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
    name: 'cartel',
    aliases: ['gtacartel', 'gtacrew', 'gtagang'],
    category: 'gta',
    description: '💀 The cartel in this chat — vault, members, and the 10% tax',
    usage: '!cartel [info|war|leaderboard]',
    hint: 'The cartel in this chat: its vault, its members and the 10% tax they take. `!cartel war` starts a war, `!cartel leaderboard` shows the top cartels.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'cartel', async () => {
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

      // Subcommands: `!cartel info|war|raid|leaderboard`. With none, show the board.
      const sub = String(args[0] || '').toLowerCase();

      if (sub === 'war' || sub === 'attack') {
        if (!await permissions.canModerate(api, event)) {
          await reply('⚔️ **Only an admin can start a war.**', event.messageID);
          return;
        }
        if (cartel.warEnds && new Date(cartel.warEnds).getTime() > Date.now()) {
          const mins = Math.ceil((new Date(cartel.warEnds).getTime() - Date.now()) / 60000);
          await reply(`⚔️ **A war is already running.** ${mins} min left.`, event.messageID);
          return;
        }
        const members = cartel.members || [];
        if (members.length < 2) {
          await reply('⚔️ **Not enough members here to fight.** Two members minimum.', event.messageID);
          return;
        }
        cartel.warEnds = new Date(Date.now() + 30 * 60 * 1000);
        cartel.warScores = [];
        cartel.warWinner = '';
        cartel.warWinnerName = '';
        try { await group.save(); } catch { /* reply still reports */ }
        await reply(
          `⚔️ **THE CARTELS GO TO WAR** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `👥 ${members.length} members line up. Highest score takes the vault.\n`
          + `⏳ 30 minutes. Post something in the chat to hit your mark.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'raid' || sub === 'rob') {
        // Raid the vault: only possible when no war is running, and it costs
        // the raider. A war shields the vault.
        if (cartel.warEnds && new Date(cartel.warEnds).getTime() > Date.now()) {
          await reply('⚔️ The vault is being defended in a war. Come back when it is over.', event.messageID);
          return;
        }
        if (!isMember) {
          await reply('💀 Only cartel members may raid their own vault. You are not in this cartel.', event.messageID);
          return;
        }
        const take = Math.floor(clamp(cartel.vault) * 0.25);
        if (take < 1000) {
          await reply('💀 The vault is too thin to raid.', event.messageID);
          return;
        }
        cartel.vault = clamp(cartel.vault) - take;
        await earn(userDoc, take, 'gta:cartel_raid', { cartel: cartel.name, amount: take });
        try { await group.save(); } catch { /* reply still reports */ }
        await reply(
          `🔫 **YOU RAIDED THE VAULT**\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(take)} raided from \`${cartel.name}\`\n`
          + `🏦 Vault left: ${kc(cartel.vault)}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'leaderboard' || sub === 'top') {
        let boards = [];
        try {
          boards = await Group.find({ 'cartel.name': { $ne: '' } }).sort({ 'cartel.vault': -1 }).limit(10).lean().catch(() => []);
        } catch { boards = []; }
        if (!boards.length) {
          try { boards = (await Group.find({ 'cartel.name': { $ne: '' } }).catch(() => []) || []).slice(0, 10); } catch { boards = []; }
        }
        if (!boards.length) {
          await reply('💀 No cartels on the board yet.', event.messageID);
          return;
        }
        const rows = boards.map((g2, i) =>
          `#${i + 1} ${g2.cartel.name} — vault ${kc(g2.cartel.vault)} · ${num((g2.cartel.members || []).length)} members`
        );
        await reply(`🏆 **CARTEL LEADERBOARD**\n· · · · · · ·\n${rows.join('\n')}\n📖 ${story()}`, event.messageID);
        return;
      }

      // Default: the board (info).
      const war = cartel.warEnds ? new Date(cartel.warEnds).getTime() - Date.now() : 0;
      const taxPaid = isMember ? ' — you pay the 10%' : '';
      let founder = '';
      if (isFounder) founder = 'you';
      else if (cartel.founder) founder = await cards.realName({ uid: cartel.founder }, api);
      if (!founder) founder = cartel.founder || 'unknown';

      await reply(
        `💀 **CARTEL: ${String(cartel.name).toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `🏦 Vault: ${kc(cartel.vault)}\n`
        + `👥 Members: ${num((cartel.members || []).length)}\n`
        + `👑 Founder: ${founder}\n`
        + `⚔️ War: ${war > 0 ? `running, ${Math.ceil(war / 60000)} min left` : 'none running'}\n`
        + `💸 Tax: 10% of every mission payout goes here${taxPaid}.\n`
        + `📖 Subcommands: \`!cartel war\` · \`!cartel raid\` · \`!cartel leaderboard\` · \`!cartel info\`\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtawar',
    aliases: ['gtacartelwar', 'gtagangwar'],
    category: 'gta',
    description: '⚔️ Declare a cartel war on another group — 30 minutes, first to the score',
    usage: '!gtawar',
    hint: 'A cartel war against another group. Thirty minutes, and first to the score takes it.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gtawar', async () => {
      await react('⚔️');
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
    description: '📍 Where you sit on the board, against everyone',
    usage: '!gtarank',
    hint: 'Where you sit on that board, against everybody else.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'gtarank', async () => {
      await react('📍');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (!mongo.isReady()) {
        await reply('📍 No rank without the database. Try again shortly.', event.messageID);
        skipCooldown();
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

  // ───────────────────────────────────────────────────────────
  // PICKING THE STREET CLEAN
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtapickup',
    aliases: ['gtasweep', 'gtachange'],
    category: 'gta',
    description: '🧹 Sweep the street for whatever somebody dropped — small, free, and worth the walk',
    usage: '!gtapickup',
    hint: 'No heat, no risk, no skill. Sometimes there is nothing. Sometimes there is a folding 500.',
    cooldown: 900,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'gtapickup', async () => {
      await react('🧹');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🧹 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) { skipCooldown(); return; }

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
    category: 'business',
    description: '🏢 Buy and manage criminal businesses — passive income empire',
    usage: '!business [buy <type> | resupply | collect | list]',
    hint: 'Buy a business, resupply it, and collect passive income. Businesses: nightclub, garage, warehouse, bunker.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'business', async () => {
      await react('🏢');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      const sub = String(args[0] || 'list').toLowerCase();

      const BIZ_TYPES = {
        nightclub: { price: 50000, income: 2500, name: 'Nightclub', emoji: '💃' },
        garage: { price: 75000, income: 4000, name: 'Chop Shop Garage', emoji: '🔧' },
        warehouse: { price: 150000, income: 8000, name: 'Warehouse', emoji: '🏭' },
        bunker: { price: 300000, income: 15000, name: 'Bunker', emoji: '🛖' },
      };

      if (sub === 'list') {
        const owned = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
        if (!owned.length) {
          await reply(
            `🏢 **BUSINESSES**\n`
            + '· · · · · · ·\n'
            + `💰 Wallet: ${kc(clamp(userDoc.coins || 0))}\n`
            + `🚗 GTA purse: ${kc(clamp(t.money))}\n`
            + `📭 You own no businesses yet.\n`
            + `💡 Buy one with \`!business buy <type>\` — nightclub, garage, warehouse, bunker.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        const lines = owned.filter((b) => b.src === 'gta').map((b) => {
          const ready = Date.now() - (b.lastCollect || 0) >= 216000000
            ? ` 💰 ${kc(clamp(b.income || 0))} ready`
            : ` ⏳ ${Math.ceil((216000000 - (Date.now() - (b.lastCollect || 0))) / 3600000)}h`;
          return `${b.emoji || '🏢'} ${b.name} — ${kc(clamp(b.income || 0))}/hr${ready}`;
        }).join('\n');
        await reply(
          `🏢 **YOUR BUSINESSES**\n`
          + '· · · · · · ·\n'
          + `${lines}\n`
          + `📖 Use \`!business resupply\` to restock and \`!business collect\` to claim income.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'buy') {
        const type = String(args[1] || '').toLowerCase();
        const spec = BIZ_TYPES[type];
        if (!spec) {
          await reply(
            `❌ Unknown business type.\n`
            + `💡 Available: nightclub ${kc(50000)}, garage ${kc(75000)}, warehouse ${kc(150000)}, bunker ${kc(300000)}`,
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
        userDoc.coins = clamp(userDoc.coins - spec.price);
        owned.push({
          id: type,
          name: spec.name,
          emoji: spec.emoji,
          level: 1,
          income: spec.income,
          lastCollect: 0,
          upgrades: [],
          src: 'gta',
        });
        if (!userDoc.business) userDoc.business = { owned: [] };
        userDoc.business.owned = owned;
        await save(userDoc);
        await ledger(userDoc.uid, 'gta:business_buy', -spec.price, clamp(userDoc.coins), { type, name: spec.name });

        await reply(
          `🏢 **BOUGHT ${spec.name.toUpperCase()}**\n`
          + '· · · · · · ·\n'
          + `💰 Cost: ${kc(spec.price)}\n`
          + `📈 Income: ${kc(spec.income)} / hour\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 Collect with \`!business collect\`. Resupply with \`!business resupply\`.`,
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
        userDoc.coins = clamp(userDoc.coins - cost);
        await save(userDoc);
        await ledger(userDoc.uid, 'gta:business_resupply', -cost, clamp(userDoc.coins), { businesses: owned.length });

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
          if (b.src !== 'gta') continue; // skip economy businesses in the GTA collector
          const income = clamp(b.income || 0);
          const last = b.lastCollect || 0;
          if (now - last >= 216000000) { // 6 hours
            total += income;
            b.lastCollect = now;
            collected += 1;
          }
        }
        if (total <= 0) {
          await reply('🏢 No business income ready yet. Come back in 6 hours.', event.messageID);
          return;
        }
        userDoc.coins = clamp((userDoc.coins || 0) + total);
        await save(userDoc);
        await ledger(userDoc.uid, 'gta:business_collect', total, clamp(userDoc.coins), { collected });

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
        + `💡 Usage: \`!business [buy <type> | resupply | collect | list]\``,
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
    description: '🚗 Steal a car from another hunter (needs a weapon + a hit)',
    usage: '!stealcar @user',
    hint: 'Boost a car off a tagged hunter. They keep 3 lives on each car; strip one and you can take it. Bigger cars are harder.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api, skipCooldown }) => guard(reply, event.messageID, 'stealcar', async () => {
      await react('🚗');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;
      if (userDoc.protectedUntil && Date.now() < userDoc.protectedUntil) {
        await reply(`🤝 Your garage is protected until ${new Date(userDoc.protectedUntil).toLocaleString()} — you cannot be robbed.`, event.messageID);
        return;
      }
      if (!t.weapons.length) {
        await reply('❌ You need a weapon to boost a car. `!gtabuyweapon` first.', event.messageID);
        return;
      }
      const foe = await targetOr(reply, event.messageID, args[0], event, 'stealcar', api);
      if (!foe) return;
      if (String(foe.uid) === String(userDoc.uid)) {
        await reply('❌ You cannot steal from yourself.', event.messageID);
        return;
      }
      const ft = g(foe);
      if (!ft.cars || !ft.cars.length) {
        await reply('🚗 That hunter has no cars in their garage.', event.messageID);
        return;
      }
      // Pick one of their cars, preferring one that is not already stripped.
      const pool = ft.cars.filter((c) => c.lives == null || c.lives > 0);
      if (!pool.length) {
        await reply('🚗 Every car in that garage has been stripped.', event.messageID);
        return;
      }
      const car = pool[Math.floor(Math.random() * pool.length)];
      const base = CAR_BY_ID.get(car.id);
      if (!base) {
        await reply('🚗 Unknown car in that garage.', event.messageID);
        return;
      }

      // Bigger cars are harder to boost.
      const risk = Math.max(0.15, Math.min(0.8, 0.55 - (base.power || 0) / 20000));
      if (Math.random() < risk) {
        // Failed boost: you get a hit, they do not lose the car.
        const hit = damageWeapon(userDoc, ownedWeapon(userDoc), 1);
        await save(userDoc);
        await addWanted(userDoc, 1);
        await reply(
          `🚗 **CAR BOOST FAILED — YOU GOT CAUGHT**\n`
          + '· · · · · · ·\n'
          + `👮 The owner had an alarm on the ${base.name}.\n`
          + `🔫 Your weapon${hit ? ' was destroyed' : ' lost a life'}.\n`
          + `⭐ Wanted: ${stars(t.wanted + 1)}\n`
          + `📖 The car got away.`,
          event.messageID,
        );
        return;
      }

      if (t.cars.length >= 10) {
        await reply('🚗 **Garage full.** Sell or scrap a car first.', event.messageID);
        return;
      }

      // Damage the victim's car by one life; if it reaches 0 it is stripped and
      // moved to you.
      const destroyed = damageCar(foe, car, 1);
      await save(foe);
      await addWanted(userDoc, 1);

      if (!destroyed) {
        await reply(
          `🚗 **CAR BOOSTED — ONE LIFE LOST**\n`
          + '· · · · · · ·\n'
          + `🚙 ${base.name} (their car now has ${car.lives} life left)\n`
          + `💰 You can keep chipping: \`!stealcar @${foe.name}\`\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // Car is stripped: move it to your garage (fresh, full lives reset to 3
      // for the copy you now own).
      t.cars.push({
        id: car.id,
        name: car.name,
        emoji: car.emoji || '🚗',
        fuel: 100,
        nitro: false,
        color: car.color || 'stock',
        tuned: false,
        crashed: false,
        carbon: false,
        lives: CAR_LIVES,
        value: car.value || base.price || 5000,
      });
      await save(userDoc);
      await grantXp(userDoc, 75);

      await reply(
        `🚗 **CAR STOLEN**\n`
        + '· · · · · · ·\n'
        + `🚙 ${car.emoji || '🚗'} ${base.name}\n`
        + `💰 Street value: ${kc(car.value || base.price || 5000)}\n`
        + `🏁 Stored in garage (${num(t.cars.length)}/10)\n`
        + `💡 Export with \`!exportcar ${car.id}\` or keep it.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  // ─────────────────────────────────────────────────────────
  // GTA weapon theft — steal a weapon from another hunter
  // ─────────────────────────────────────────────────────────
  commands.push({
    name: 'stealweapon',
    aliases: ['stolengun', 'jackweapon'],
    category: 'gta',
    description: '🔫 Steal a weapon from another hunter (3 lives each)',
    usage: '!stealweapon @user',
    hint: 'Pick a gun off a tagged hunter. They keep 3 lives per weapon; strip one and you can take it.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api, skipCooldown }) => guard(reply, event.messageID, 'stealweapon', async () => {
      await react('🔫');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;
      if (userDoc.protectedUntil && Date.now() < userDoc.protectedUntil) {
        await reply(`🤝 Your arsenal is protected until ${new Date(userDoc.protectedUntil).toLocaleString()} — you cannot be robbed.`, event.messageID);
        return;
      }
      const foe = await targetOr(reply, event.messageID, args[0], event, 'stealweapon', api);
      if (!foe) return;
      if (String(foe.uid) === String(userDoc.uid)) {
        await reply('❌ You cannot steal from yourself.', event.messageID);
        return;
      }
      const ft = g(foe);
      if (!ft.weapons || !ft.weapons.length) {
        await reply('🔫 That hunter has no weapons.', event.messageID);
        return;
      }
      const pool = ft.weapons.filter((w) => w.lives == null || w.lives > 0);
      if (!pool.length) {
        await reply('🔫 Every weapon in that arsenal has been stripped.', event.messageID);
        return;
      }
      const rec = pool[Math.floor(Math.random() * pool.length)];
      const base = WEAPON_BY_ID.get(rec.id);
      if (!base) {
        await reply('🔫 Unknown weapon in that arsenal.', event.messageID);
        return;
      }

      const risk = Math.max(0.15, Math.min(0.8, 0.55 - (base.dmg || 0) / 3000));
      if (Math.random() < risk) {
        const destroyed = damageWeapon(userDoc, ownedWeapon(userDoc), 1);
        await save(userDoc);
        await addWanted(userDoc, 1);
        await reply(
          `🔫 **STEAL FAILED — YOU GOT SHOT**\n`
          + '· · · · · · ·\n'
          + `👮 The owner was ready.\n`
          + `🔫 Your weapon${destroyed ? ' was destroyed' : ' lost a life'}.\n`
          + `⭐ Wanted: ${stars(t.wanted + 1)}`,
          event.messageID,
        );
        return;
      }

      const destroyed = damageWeapon(foe, rec, 1);
      await save(foe);
      await addWanted(userDoc, 1);

      if (!destroyed) {
        await reply(
          `🔫 **WEAPON HIT — ONE LIFE LOST**\n`
          + '· · · · · · ·\n'
          + `🔫 ${base.name} (their weapon now has ${rec.lives} lives left)\n`
          + `💡 Keep chipping with \`!stealweapon @${foe.name}\`\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // Weapon stripped: give it to you (fresh, 3 lives).
      t.weapons.push({
        id: rec.id,
        ammo: clamp(rec.ammo) || 12,
        lives: CAR_LIVES,
        stolen: true,
      });
      await save(userDoc);
      await grantXp(userDoc, 75);

      await reply(
        `🔫 **WEAPON STOLEN**\n`
        + '· · · · · · ·\n'
        + `🔫 ${base.name}${base.emoji ? ' ' + base.emoji : ''}\n`
        + `🔢 Ammo: ${clamp(rec.ammo) || 12}\n`
        + `🛠️ Your arsenal now has ${num(t.weapons.length)} weapon(s).\n`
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
    name: 'protection',
    aliases: ['protectme', 'mobprotection', 'protectgarage'],
    category: 'gta',
    description: '🤝 Pay for protection — shields your cars AND weapons from being stolen for 24 hours',
    usage: '!protection',
    hint: 'Pay the mob to protect your garage and arsenal. While protected, `!stealcar` and `!stealweapon` cannot strip your stuff. Cost: 5% of wallet.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, skipCooldown }) => guard(reply, event.messageID, 'protection', async () => {
      await react('🤝');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        skipCooldown();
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

      userDoc.coins = clamp(userDoc.coins - cost);
      userDoc.protectedUntil = Date.now() + 86400000; // 24 hours
      await save(userDoc);
      await ledger(userDoc.uid, 'gta:protection', -cost, clamp(userDoc.coins), { cost });

      await reply(
        `🤝 **PROTECTION BOUGHT — GARAGE + ARSENAL**\n`
        + '· · · · · · ·\n'
        + `💸 Cost: ${kc(cost)} (5% of wallet)\n`
        + `⏳ Protected: 24 hours (until ${new Date(userDoc.protectedUntil).toLocaleString()})\n`
        + `🚗 Cars protected: ${num((t.cars || []).length)}\n`
        + `🔫 Weapons protected: ${num((t.weapons || []).length)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 \`!stealcar\` / \`!stealweapon\` will fail on you while protected.`,
        event.messageID,
      );
    }),
  });


// ───────────────────────────────────────────────────────────
// CARTEL MANAGEMENT COMMANDS (group-only, gta category)
// ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gtainvite',
    aliases: ['gtacinvite', 'invitecartel'],
    category: 'gta',
    description: '💀 Invite a player to this cartel',
    usage: '!gtainvite <user>',
    hint: 'Invite someone to the cartel in this chat. They join with !gtacjoin.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gtainvite', async () => {
      await react('💀');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.** Found one with `!gtacreate <name>`.', event.messageID); return; }
      if (!Array.isArray(group.cartel.members)) group.cartel.members = [];
      const mine = g(userDoc);
      const isMember = mine.cartel === group.cartel.name || group.cartel.members.some((m) => String(m.uid) === String(userDoc.uid));
      if (!isMember) { await reply('💀 You are not a member. Join with `!gtacjoin`.', event.messageID); return; }
      const who = String(args[0] || '').trim();
      if (!who) { await reply('❌ Usage: `!gtainvite <user>`.', event.messageID); return; }
      let uid = String(event.senderID);
      try { const t = await userTarget.userDoc(who, event, api); if (t) uid = String(t.uid); } catch { /* keep sender */ }
      if (group.cartel.members.some((m) => String(m.uid) === uid)) { await reply('💀 That player is already a member.', event.messageID); return; }
      if (!group.cartel.invites) group.cartel.invites = [];
      group.cartel.invites.push({ uid, name: who, by: String(userDoc.uid), at: new Date() });
      await group.save();
      await reply(`💀 **INVITED** ${who} to ${group.cartel.name}. They can join with \`!gtacjoin\`.`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtaleave',
    aliases: ['gtacleave', 'leavecartel'],
    category: 'gta',
    description: '💀 Leave your current cartel',
    usage: '!gtaleave',
    hint: 'Leave the cartel in this chat. Your cartel rank resets.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaleave', async () => {
      await react('💀');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const t = g(userDoc);
      if (!t.cartel) { await reply('💀 You are not in a cartel.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 No cartel here.', event.messageID); return; }
      if (String(group.cartel.founder) === String(userDoc.uid)) { await reply('💀 The founder cannot leave. Transfer leadership first.', event.messageID); return; }
      group.cartel.members = (group.cartel.members || []).filter((m) => String(m.uid) !== String(userDoc.uid));
      t.cartel = '';
      t.cartelRank = '';
      await group.save();
      await save(userDoc);
      await reply(`💀 **YOU LEFT** ${group.cartel.name}. Your cartel rank has been reset.`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtakick',
    aliases: ['gtackick', 'kickmember'],
    category: 'gta',
    description: '💀 Remove a member from this cartel (leader/officer only)',
    usage: '!gtakick <user>',
    hint: 'Remove a cartel member. Only the founder or an officer can do this.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtakick', async () => {
      await react('💀');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const mine = g(userDoc);
      const isOfficer = String(group.cartel.founder) === String(userDoc.uid) || mine.cartelRank === 'officer' || mine.cartelRank === 'boss';
      if (!isOfficer) { await reply('💀 Only the founder or an officer can kick members.', event.messageID); return; }
      const who = String(args[0] || '').trim();
      if (!who) { await reply('❌ Usage: `!gtakick <user>`.', event.messageID); return; }
      const before = (group.cartel.members || []).length;
      group.cartel.members = (group.cartel.members || []).filter((m) => String(m.uid) !== String(who) && String(m.name).toLowerCase() !== who.toLowerCase());
      if ((group.cartel.members || []).length === before) { await reply('💀 That player is not a member.', event.messageID); return; }
      if (String(group.cartel.founder) === String(who)) { await reply('💀 You cannot kick the founder.', event.messageID); return; }
      await group.save();
      await reply(`💀 **KICKED** ${who} from ${group.cartel.name}.`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtacdonate',
    aliases: ['gtacfund', 'fundcartel'],
    category: 'gta',
    description: '💰 Contribute K-Cash to the cartel vault',
    usage: '!gtacdonate <amount>',
    hint: 'Add money to the cartel vault. Only members can donate.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacdonate', async () => {
      await react('💰');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const mine = g(userDoc);
      const isMember = mine.cartel === group.cartel.name || (group.cartel.members || []).some((m) => String(m.uid) === String(userDoc.uid));
      if (!isMember) { await reply('💀 You are not a member. Join with `!gtacjoin`.', event.messageID); return; }
      const amount = clamp(args[0]);
      if (amount < 1000) { await reply('❌ Minimum donation is 1,000 K-Cash.', event.messageID); return; }
      if ((userDoc.coins || 0) < amount) { await reply(`❌ You need ${kc(amount)} and have ${kc(userDoc.coins)}.`, event.messageID); return; }
      userDoc.coins = clamp(userDoc.coins - amount);
      group.cartel.vault = clamp(group.cartel.vault) + amount;
      await userDoc.save();
      await group.save();
      await reply(`💰 **DONATED TO ${group.cartel.name.toUpperCase()}**\n· · · · · · ·\n💸 Your donation: ${kc(amount)}\n🏦 Vault: ${kc(group.cartel.vault)}\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtacinfo',
    aliases: ['gtacard', 'cartelinfo'],
    category: 'gta',
    description: '💀 Detailed cartel card: vault, members, wars, territory',
    usage: '!gtacinfo',
    hint: 'Full cartel details: vault, member list, wars, rank and your role.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gtacinfo', async () => {
      await react('💀');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const cartel = group.cartel;
      const mine = g(userDoc);
      const isMember = mine.cartel === cartel.name || (cartel.members || []).some((m) => String(m.uid) === String(userDoc.uid));
      const rank = isMember ? (mine.cartelRank || 'member') : 'none';
      const war = cartel.warEnds ? new Date(cartel.warEnds).getTime() - Date.now() : 0;
      const members = (cartel.members || []).map((m) => `  • ${m.name || m.uid}${String(m.uid) === String(cartel.founder) ? ' 👑' : ''}`).join('\n') || '  (none)';
      await reply(
        `💀 **CARTEL: ${String(cartel.name).toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `👑 Founder: ${cartel.founder}\n`
        + `🏦 Vault: ${kc(cartel.vault)}\n`
        + `👥 Members (${num((cartel.members || []).length)}):\n${members}\n`
        + `⚔️ War: ${war > 0 ? `running, ${Math.ceil(war / 60000)} min left` : 'none running'}\n`
        + `⭐ Your rank: ${rank}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'gtaterritory',
    aliases: ['territory', 'gtaterr'],
    category: 'gta',
    description: '🌍 View cartel territory ownership',
    usage: '!gtaterritory',
    hint: 'Shows territory control.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaterritory', async () => {
      await react('🌍');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const territory = group.cartel.territory || {};
      const zones = Object.keys(territory);
      if (!zones.length) { await reply('🌍 This cartel holds no territory yet.', event.messageID); return; }
      const lines = zones.map((z) => `  🌍 ${z} — ${territory[z]} control`).join('\n');
      await reply(`🌍 **TERRITORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtacupgrade',
    aliases: ['gtacup', 'upgrade'],
    category: 'gta',
    description: '⬆️ Upgrade a cartel facility (leader/officer only)',
    usage: '!gtacupgrade <facility>',
    hint: 'Upgrade a cartel facility (vault/security/ops) for bonuses. Costs K-Cash from the vault.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacupgrade', async () => {
      await react('⬆️');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const mine = g(userDoc);
      const isOfficer = String(group.cartel.founder) === String(userDoc.uid) || mine.cartelRank === 'officer' || mine.cartelRank === 'boss';
      if (!isOfficer) { await reply('💀 Only the founder or an officer can upgrade facilities.', event.messageID); return; }
      const facility = String(args[0] || '').toLowerCase();
      const valid = ['vault', 'security', 'ops'];
      if (!valid.includes(facility)) { await reply(`❌ Unknown facility. Try: ${valid.join(', ')}`, event.messageID); return; }
      const cost = 50000;
      if (clamp(group.cartel.vault) < cost) { await reply(`💀 Upgrade costs ${kc(cost)} from the vault. Vault: ${kc(group.cartel.vault)}`, event.messageID); return; }
      group.cartel.vault = clamp(group.cartel.vault) - cost;
      group.cartel[facility + 'Level'] = (group.cartel[facility + 'Level'] || 1) + 1;
      await group.save();
      await reply(`⬆️ **UPGRADED ${facility.toUpperCase()}** to L${group.cartel[facility + 'Level']}\n💸 Cost: ${kc(cost)}\n🏦 Vault: ${kc(group.cartel.vault)}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtacmembers',
    aliases: ['gtaccrew', 'cartelmembers'],
    category: 'gta',
    description: '👥 List this cartel\'s members and ranks',
    usage: '!gtacmembers',
    hint: 'List all cartel members and the founder.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacmembers', async () => {
      await react('👥');
      if (!event.isGroup) { await reply('💀 Group-only.', event.messageID); return; }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.cartel || !group.cartel.name) { await reply('💀 **No cartel here.**', event.messageID); return; }
      const members = group.cartel.members || [];
      if (!members.length) { await reply('👥 No members yet.', event.messageID); return; }
      const lines = members.map((m) => `  • ${m.name || m.uid}${String(m.uid) === String(group.cartel.founder) ? ' 👑' : ''}`).join('\n');
      await reply(`👥 **CARTEL MEMBERS — ${group.cartel.name}**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtacboard',
    aliases: ['gtacrankboard', 'topcartels'],
    category: 'gta',
    description: '🏆 Top cartels by vault',
    usage: '!gtacboard',
    hint: 'Leaderboard of cartels ranked by vault.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacboard', async () => {
      await react('🏆');
      if (!mongo.isReady()) { await reply('📖 No leaderboard without the database.', event.messageID); return; }
      const top = await Group.aggregate([
        { $match: { 'cartel.name': { $ne: '' } } },
        { $project: { name: '$cartel.name', vault: '$cartel.vault', members: { $size: '$cartel.members' } } },
        { $sort: { vault: -1 } },
        { $limit: 10 },
      ]);
      if (!top.length) { await reply('🏆 No cartels yet.', event.messageID); return; }
      const lines = top.map((c, i) => `#${i + 1} ${c.name} — ${kc(c.vault)} · ${num(c.members)} members`).join('\n');
      await reply(`🏆 **TOP CARTELS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
    }),
  });


commands.push({
    name: 'gtamissionhard',
    aliases: ['gtahard', 'gtacoup'],
    category: 'gta',
    description: '💀 The vault coup — 400 power car and a real gun required, 60% bust rate',
    usage: '!gtamissionhard',
    hint: 'The vault coup. It wants a 400-power car and a real gun, and it busts 60% of the time.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtamissionhard', async () => {
      await react('💀');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;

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
        t.copsHuntUntil = new Date(Date.now() + 10 * 60 * 1000);
        t.cars = [];
        t.weapons = [];
        t.activeCar = '';
        t.activeWeapon = '';
        await save(userDoc);
        await reply(
          `🚨 **THE COPS ARE ALL OVER YOU.**\n`
          + '· · · · · · ·\n'
          + `⭐ Wanted ${stars(stars2)} (5/5)\n`
          + `📉 Confiscated: car + weapon.\n`
          + `👮 They will take half your coins unless you bribe or run.\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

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
        + (crew.length ? `👥 Crew split: leader ${kc(perShare + leaderBonus)}, each ${kc(perShare)} x${crew.length}\n` : '')
        + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
        + `🎖️ XP +900${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + (pet.note ? `${pet.note}\n` : '')
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtacarshop',
    aliases: ['carshop', 'gtacars'],
    category: 'gta',
    description: '🏎️ The garage — every car, and the one you should not buy',
    usage: '!gtacarshop',
    hint: 'Every car in the city, with the numbers that matter. There is one in there you should not buy.',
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
    description: '🛒 Buy a car. This is where the money goes',
    usage: '!gtabuycar <name>',
    hint: 'The name is forgiving — id, display name or a prefix all work.',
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
        await reply(`🚗 You already own the ${car.name}. \`!gtagarage\` to switch to it.`, event.messageID);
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

      const card = await carCard(car, car.power, t.wanted, 'NEW');
      const text = `🛒 **${car.name} IS PARKED OUTSIDE.** · CHAPTER 2: FIRST WHIP\n`
        + '· · · · · · ·\n'
        + `💸 -${kc(car.price)}\n`
        + `⚡ ${num(car.power)} power\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`;

      if (card) {
        await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
      } else {
        await reply(text, event.messageID);
      }
    }),
  });

commands.push({
    name: 'gtacrash',
    aliases: ['gtacrashed'],
    category: 'gta',
    description: '💥 How wrecked the car is, and what the mechanic says about it',
    usage: '!gtacrash',
    hint: 'How wrecked the car is and what the mechanic says about it, in that order.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacrash', async () => {
      await react('💥');
      const t = g(userDoc);
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtagarage <name>` to pick one.', event.messageID);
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
    description: '🔧 +20 permanent power, once per car, for 10,000',
    usage: '!gtatune [car]',
    hint: '+20 power, permanently, once per car, for 10,000. The best money in the game.',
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
    name: 'gtanitro',
    aliases: ['gtanitrous'],
    category: 'gta',
    description: '💨 Nitro, once per car — the difference between winning and not',
    usage: '!gtanitro [car]',
    hint: 'Nitro, once per car. It is the difference between winning the night and not.',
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

commands.push({
    name: 'gtaweaponshop',
    aliases: ['gunshop'],
    category: 'gta',
    description: '🔫 The armoury — the full stock, from bare knuckles to the Worldender',
    usage: '!gtaweaponshop',
    hint: 'The whole armoury, from bare knuckles to the Worldender, with the prices.',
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
    description: '🛒 Buy a gun. The railgun costs more than your first three missions',
    usage: '!gtabuyweapon <name>',
    hint: 'Buy a gun. The railgun costs more than your first three missions put together.',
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

      const paid = await spend(userDoc, gun.price, 'gta:buyWeapon', { weapon: gun.id });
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
        + `💸 -${kc(gun.price)}\n`
        + `🎯 ${num(gun.dmg)} damage · 3 uses\n`
        + `👛 Wallet: ${kc(userDoc.coins)}`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtabankrob',
    aliases: ['gtabank', 'gtaheistbank', 'bankrob'],
    category: 'gta',
    description: '🏦 Rob a bank — heavy heat either way, one good payout if it holds',
    usage: '!bankrob [!gtabankrob]',
    hint: 'Rob a bank. Heavy heat either way, and one good payout if it holds together.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtabankrob', async () => {
      await react('🏦');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;

      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon to rob a bank. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
        return;
      }

      const pwr = carPower(userDoc);
      // Car power scales the take and shrinks the risk. Without a car this is a
      // 65% walk into a bank on foot, which should never be tempting.
      const risk = Math.max(0.25, Math.min(0.85, 0.65 - pwr / 4000));
      await reply(`🏦 **THE BANK**\n· · · · · · ·\n📍 Risk ${Math.round(risk * 100)}% · ⭐ +2 stars minimum\n📖 ${story()}`, event.messageID);
      for (const step of ['Case the front...', 'The teller stops talking...', 'Back to the car...', 'Running the checkpoints...']) {
        await sleep(650);
        await reply(`▸ ${step}`);
      }

      await addWanted(userDoc, 2);
      if (Math.random() < risk) {
        await jail(userDoc, 5, 'gta:jail_bank');
        t.cars = [];
        t.weapons = [];
        t.activeCar = '';
        t.activeWeapon = '';
        await save(userDoc);
        await reply(
          `🚔 **YOU GOT THE DOOR BUT NOT THE STREET.**\n`
          + '· · · · · · ·\n'
          + `🔒 5 minutes in the cell.\n`
          + `💸 Nothing taken.\n`
          + `📉 Confiscated: car + weapon.\n`
          + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const pet = await petBonus(userDoc);
      let reward = rand(200000, 600000) + Math.floor(pwr * 4);
      reward = Math.floor(reward * pet.mult);
      const tax = await cartelTax(userDoc, event, reward);
      const net = Math.max(0, reward - tax);

      await earn(userDoc, net, 'gta:bankrob', { reward: net });
      await bank(userDoc, net);
      await warScore(userDoc, event, net);
      const ups = await grantXp(userDoc, 600);

      await reply(
        `💰 **THE VAULT WAS LIGHT.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `💵 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}\n`
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
        + `🎖️ XP +600${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + (pet.note ? `${pet.note}\n` : '')
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtaheist',
    aliases: ['gtajob', 'gtathejob'],
    category: 'gta',
    description: '🎩 The big heist — once a day, 40% bust rate, huge payout',
    usage: '!heist [!gtaheist]',
    hint: 'The big one: once a day, a 40% bust rate and a payout that makes the risk worth it.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaheist', async () => {
      await react('🎩');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;
      if (!t.cars.length || !t.weapons.length) {
        await reply('❌ You need a car and a weapon for the big heist. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
        return;
      }
      if (!await mainPet(userDoc.uid)) {
        await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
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
      const risk = Math.max(0.20, Math.min(0.80, 0.40 - pwr / 6000));
      await reply(`🎩 **THE BIG JOB**\n· · · · · · ·\n📍 Risk ${Math.round(risk * 100)}%\n📖 Everyone gets one good idea a year.`, event.messageID);
      for (const step of ['The plan takes four minutes...', 'The van is loaded...', 'The whole job is on one minute...', 'And it is now that minute.']) {
        await sleep(700);
        await reply(`▸ ${step}`);
      }

      t.lastHeist = new Date();
      await save(userDoc);

      if (Math.random() < risk) {
        await jail(userDoc, 15, 'gta:jail_heist');
        await addWanted(userDoc, 3);
        t.cars = [];
        t.weapons = [];
        t.activeCar = '';
        t.activeWeapon = '';
        await save(userDoc);
        await reply(
          `🚔 **THE JOB WAS A SETUP.**\n`
          + '· · · · · · ·\n'
          + `🔒 15 minutes in the cell.\n`
          + `📉 Confiscated: car + weapon.\n`
          + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const pet = await petBonus(userDoc);
      let reward = rand(1500000, 4000000);
      reward = Math.floor(reward * pet.mult);
      const tax = await cartelTax(userDoc, event, reward);
      const net = Math.max(0, reward - tax);

      await earn(userDoc, net, 'gta:heist', { reward: net });
      await bank(userDoc, net);
      await warScore(userDoc, event, net);
      const ups = await grantXp(userDoc, 1500);

      await reply(
        `🎩 **CLEAN.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}\n`
        + `🎖️ XP +1500${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📅 The van is a write-off. Another one will do.\n`
        + (pet.note ? `${pet.note}\n` : '')
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtawork',
    aliases: ['gtajobshift', 'gtashift'],
    category: 'gta',
    description: '🔧 A legal shift at the chop shop. Small money, zero heat',
    usage: '!work [!gtawork]',
    hint: 'A legal shift at the chop shop. Small money, and not one star of heat.',
    cooldown: 900,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtawork', async () => {
      await react('🔧');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

      // The shift pays a flat 2,000 and does nothing else. It exists so that a
      // player who has blown everything on cars is never completely stuck, and
      // it is deliberately worth less than one store robbery.
      const pay = 2000;
      await earn(userDoc, pay, 'gta:work', { pay });
      await bank(userDoc, pay);
      await grantXp(userDoc, 100);
      await giveAmmo(userDoc, 10);

      await reply(
        `🔧 **SHIFT DONE.** · CHAPTER 1: START\n`
        + '· · · · · · ·\n'
        + `💼 +${kc(pay)} for a full shift\n`
        + `🔫 +10 rounds\n`
        + `⭐ Wanted ${stars(t.wanted)} (${t.wanted}/5) — unchanged\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 The foreman asks why you smell like petrol. You tell him it is the shop.`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtadaily',
    aliases: ['gtaclaim', 'gtabonus', 'daily'],
    category: 'gta',
    description: '🎁 Daily payout. Scales with your level, so it matters later',
    usage: '!daily [!gtadaily]',
    hint: 'The daily payout. It scales with your level, so it is worth more later than it is now.',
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
      const reward = 2000 + clamp(t.level) * 500;
      t.dailyAt = new Date();
      await save(userDoc);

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
    }),
  });

commands.push({
    name: 'gtarace',
    aliases: ['gtaracing', 'gtastreetrace'],
    category: 'gta',
    description: '🏁 Street race — 300 stake, the faster car usually wins',
    usage: '!gtarace [bet]',
    hint: 'A street race with a 300 stake. The faster car usually wins, and "usually" is doing work there.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarace', async () => {
      await react('🏁');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }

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
        await reply('🔑 No active car. `!gtagarage <name>` to pick one.', event.messageID);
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
      const bonus = (rec.nitro ? 15 : 0) + (rec.tuned ? 5 : 0);
      // 45% at the bottom of the range, 95% on a maxed Phantom Prime.
      const chance = Math.max(0.35, Math.min(0.95, 0.45 + (pwr - 300) / 1600 + bonus / 100));

      await reply(`🏁 **STREET RACE**\n· · · · · · ·\n🚙 ${base.name} · ${num(pwr)} pwr\n💰 Staked: ${kc(stake)}\n📖 Two lanes, one working brake light.`, event.messageID);
      await sleep(700);
      await reply('▸ Green light...');
      await sleep(700);

      const won = Math.random() < chance;
      if (won) {
        t.racesWon = clamp(t.racesWon) + 1;
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.raceWins = (userDoc.rpg.stats.raceWins || 0) + 1;
        await save(userDoc);
        await earn(userDoc, stake, 'gta:race_win', { stake });
        await bank(userDoc, stake);
        await warScore(userDoc, event, stake);
        await grantXp(userDoc, 150);
        await reply(
          `🏆 **YOU TOOK THE RACE.** · CHAPTER 4: SAVAGE MODE\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(stake)}\n`
          + `🏁 Record: ${t.racesWon}W/${t.racesLost}L\n`
          + `👛 Wallet: ${kc(userDoc.coins)}`,
          event.messageID,
        );
        return;
      }

      t.racesLost = clamp(t.racesLost) + 1;
      await save(userDoc);
      const paid = await spend(userDoc, stake, 'gta:race_loss', { stake });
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

commands.push({
    name: 'gtaduel',
    aliases: ['gtacarduel', 'gta1v1'],
    category: 'gta',
    description: '⚔️ Car duel against another player — the better car takes it',
    usage: '!gtaduel @user',
    hint: 'Your car against somebody else\'s. The better car takes it, and the pot goes with it.',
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
        await reply('🔑 You have no usable car. `!gtagarage` then `!gtarepair`.', event.messageID);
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

commands.push({
    name: 'gtapvp',
    aliases: ['gtapvpareal', 'gtacheat'],
    category: 'gta',
    description: '🔫 PvP — damage rolls against the other player, coins change hands',
    usage: '!gtapvp @user',
    hint: 'Damage is rolled against the other player, and coins change hands either way.',
    cooldown: 180,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtapvp', async () => {
      await react('🔫');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;

      const foe = await targetOr(reply, event.messageID, args[0], event, 'gtapvp', api);
      if (!foe) return;
      if (String(foe.uid) === String(userDoc.uid)) {
        await reply('🔫 Shooting yourself is not PvP, and the armoury charges full price for it.', event.messageID);
        return;
      }

      const rec = ownedWeapon(userDoc);
      if (!rec) {
        await reply('🔫 No gun equipped. `!gtabuyweapon pistol` first.', event.messageID);
        return;
      }
      if (clamp(rec.ammo) <= 0) {
        await reply(`🈳 **EMPTY.** The ${WEAPON_BY_ID.get(rec.id).name} is dry.`, event.messageID);
        return;
      }

      const myDmg = weaponDmg(userDoc);
      const theirRec = ownedWeapon(foe);
      const theirDmg = theirRec ? weaponDmg(foe) : 25; // unarmed is a valid target
      rec.ammo = clamp(rec.ammo) - 1;
      await save(userDoc);

      await reply(`🔫 **PVP** · CHAPTER 4: SAVAGE MODE\n· · · · · · ·\n🎯 Your ${myDmg} dmg vs their ${theirDmg} dmg\n📖 No weapons on the ground.`, event.messageID);
      await sleep(800);

      const total = myDmg + theirDmg || 1;
      const won = Math.random() < myDmg / total;

      // Winner takes a percentage of the loser's wallet. Capped by what the
      // loser actually has, so the transfer can never mint coins.
      const taken = won ? Math.floor(clamp(foe.coins) * 0.1) : Math.floor(clamp(userDoc.coins) * 0.1);
      await addWanted(foe, won ? 2 : 0);
      await addWanted(userDoc, won ? 1 : 2);
      await save(foe);

      let line;
      if (won) {
        const ok = await spend(foe, taken, 'gta:pvp_loss', { from: userDoc.name });
        await earn(userDoc, taken, 'gta:pvp_win', { from: foe.name });
        await bank(userDoc, taken);
        t.pvpWins = clamp(t.pvpWins) + 1;
        line = `🏆 **YOU WON THE FIGHT.**\n💰 +${kc(taken)} taken from ${foe.name}${taken ? '' : ' — they had nothing on them'}`;
      } else {
        const ok = await spend(userDoc, taken, 'gta:pvp_loss', { from: foe.name });
        await earn(foe, taken, 'gta:pvp_win', { from: userDoc.name });
        foe.gta.pvpWins = clamp(foe.gta.pvpWins) + 1;
        await save(foe);
        line = `💀 **YOU LOST THE FIGHT.**\n💸 -${kc(taken)} to ${foe.name}${taken ? '' : ' — you had nothing on you'}`;
      }
      t.pvpLosses = clamp(t.pvpLosses) + (won ? 0 : 1);
      await grantXp(userDoc, 200);
      await save(userDoc);

      await reply(
        `${line}\n`
        + '· · · · · · ·\n'
        + `⭐ They are wanted ${stars(foe.gta.wanted)} (${foe.gta.wanted}/5)\n`
        + `⭐ You are wanted ${stars(t.wanted)} (${t.wanted}/5)\n`
        + `🔫 ${num(rec.ammo)} rounds left\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtachopshop',
    aliases: ['gtascrap', 'gtsellcar'],
    category: 'gta',
    description: '🔨 Sell a car to the chop shop — half price, no questions asked',
    usage: '!gtachopshop [car]',
    hint: 'Sell a car you own for half its price. The active car cannot be sold.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtachopshop', async () => {
      await react('🔨');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚗 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (!t.cars.length) {
        await reply('🔑 Empty garage. Nothing to sell.', event.messageID);
        return;
      }

      const want = String(args[0] || '').toLowerCase();
      let car = null;
      let rec = null;
      if (!want) {
        // Sell the active car if there is one, otherwise list.
        car = CAR_BY_ID.get(t.activeCar);
        rec = t.activeCar ? t.cars.find((c) => c && c.id === t.activeCar) : null;
        if (!rec) {
          const rows = t.cars.map((c) => {
            const base = CAR_BY_ID.get(c.id);
            if (!base) return `• ??? (${c.id})`;
            return `• **${base.name}** — ${kc(Math.floor(base.price / 2))} scrap${c.id === t.activeCar ? ' (active)' : ''}`;
          });
          await reply(
            `🔨 **CHOP SHOP** — sell a car for half price\n· · · · · · ·\n${rows.join('\n')}\n\n`
            + `Sell with \`!gtachopshop <name>\``,
            event.messageID,
          );
          return;
        }
      } else {
        const base = findCar(want);
        if (!base) {
          await reply(`❌ You do not own a car by that name.`, event.messageID);
          return;
        }
        rec = t.cars.find((c) => c && c.id === base.id);
        if (!rec) {
          await reply(`❌ You do not own the ${base.name}.`, event.messageID);
          return;
        }
        car = base;
      }

      if (rec.id === t.activeCar) {
        await reply('🔑 That is your active car. Switch to another with `!gtagarage` first.', event.messageID);
        return;
      }
      if (rec.crashed) {
        await reply(`💥 The ${car.name} is crashed. \`!gtarepair\` it first, or scrap it as-is for nothing.`, event.messageID);
        return;
      }

      const scrap = Math.floor(car.price / 2);
      t.cars = t.cars.filter((c) => !(c && c.id === rec.id));
      await save(userDoc);

      await earn(userDoc, scrap, 'gta:chopshop', { car: rec.id, scrap });
      await bank(userDoc, scrap);

      await reply(
        `🔨 **CHOPPED.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `🚙 ${car.name}\n`
        + `💰 +${kc(scrap)} scrap\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtacarbon',
    aliases: ['gtacarbonfibre', 'gtabodykit'],
    category: 'gta',
    description: '🧊 Carbon fiber body kit — halves crash chance, once per car, 15,000',
    usage: '!gtacarbon [car]',
    hint: 'Carbon fiber cuts crash chance in half on the driven car. One kit per car.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtacarbon', async () => {
      await react('🧊');
      const t = g(userDoc);
      const rec = ownedCar(userDoc, args[0]);
      if (!rec) {
        await reply('🔑 You do not own that car, or you have not started.', event.messageID);
        return;
      }
      const base = CAR_BY_ID.get(rec.id);
      if (rec.carbon) {
        await reply(`🧊 The ${base.name} already has carbon fiber.`, event.messageID);
        return;
      }

      const paid = await spend(userDoc, 15000, 'gta:carbon', { car: rec.id });
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      rec.carbon = true;
      await save(userDoc);

      await reply(
        `🧊 **CARBON FIBER.** · CHAPTER 4: SAVAGE MODE\n`
        + '· · · · · · ·\n'
        + `🚙 ${base.name}\n`
        + `💸 -15,000\n`
        + `📖 Crash chance halved on this car.`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'gtataxi',
    aliases: ['gtacab', 'gtadriver'],
    category: 'gta',
    description: '🚕 Drive the cab at night — fares, tips, and the one fare you regret',
    usage: '!gtataxi',
    hint: 'A shift behind the wheel. Small money, no heat — and one fare in ten does not pay what it should.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtataxi', async () => {
      await react('🚕');
      const t = g(userDoc);
      if (!t.started) {
        await reply('🚕 You have not started yet. `!gtastart` first.', event.messageID);
        return;
      }
      if (await jailBlocksGta(userDoc, 'gtacartel', reply, event.threadID)) return;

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
      const payout = Math.floor(clamp(car.value || 0) * 0.70);
      t.cars.splice(idx, 1);
      if (t.activeCar === carId) t.activeCar = '';
      await save(userDoc);
      await earn(userDoc, payout, 'gta:exportcar', { car: car.name, payout });
      await bank(userDoc, payout);

      await reply(
        `🚛 **CAR EXPORTED**\n`
        + '· · · · · · ·\n'
        + `${car.emoji} ${car.name}\n`
        + `💰 Export value: ${kc(payout)} (70% of ${kc(clamp(car.value || 0))})\n`
        + `🏦 Banked to GTA purse\n`
        + `🏁 Garage: ${num(t.cars.length)}/10\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

commands.push({
    name: 'moneylaunder',
    aliases: ['launder', 'cleanmoney'],
    category: 'gta',
    description: '🧼 Launder dirty money — clean stolen cash for a fee',
    usage: '!moneylaunder <amount>',
    hint: 'Clean money obtained from crimes. 30% fee, 20% chance of getting caught and losing it all.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'moneylaunder', async () => {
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
        userDoc.coins = clamp(userDoc.coins - amount);
        await save(userDoc);
        await addWanted(userDoc, 1);
        await ledger(userDoc.uid, 'gta:launder_bust', -amount, clamp(userDoc.coins), { amount });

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
      userDoc.coins = clamp(userDoc.coins - amount);
      t.money = clamp(t.money + clean);
      await save(userDoc);
      await ledger(userDoc.uid, 'gta:launder', -amount, clamp(userDoc.coins), { clean, fee });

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
      if (await jailBlocksGta(userDoc, 'gtataxi', reply, event.threadID)) return;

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
