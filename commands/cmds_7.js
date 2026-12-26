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
    id: 'newscart', name: 'News Cart Run', rarity: 'common', level: 1, risk: 0.10, reward: [k(400), k(1200)], wanted: 0,
    steps: ['Pushing the cart...', 'Half the papers are still wet...', 'Home before the block turns...'],
  },
  {
    id: 'dougrun', name: 'Courier Run', rarity: 'common', level: 2, risk: 0.15, reward: [k(800), k(2000)], wanted: 0,
    steps: ['Package in the satchel...', 'Taking the long way...', 'Delivered, unsealed, unbothered...'],
  },
  {
    id: 'washes', name: 'Laundry Detour', rarity: 'common', level: 3, risk: 0.12, reward: [k(600), k(1800)], wanted: 0,
    steps: ['Bagging the evidence...', 'Somebody is watching the laundromat...', 'Everything back in the bags...'],
  },
  {
    id: 'towing', name: 'Late Night Tow', rarity: 'common', level: 4, risk: 0.20, reward: [k(1200), k(2800)], wanted: 1,
    steps: ['Hooking it up...', 'It is lighter than it looks...', 'Dropped at the impound...'],
  },
  {
    id: 'parkedin', name: 'Parking Job', rarity: 'common', level: 5, risk: 0.18, reward: [k(1500), k(3200)], wanted: 1,
    steps: ['Circling the block...', 'Somebody else wants this space...', 'Reverse, park, leave...'],
  },
  {
    id: 'errands', name: 'Cross-Town Errands', rarity: 'common', level: 6, risk: 0.15, reward: [k(1800), k(3600)], wanted: 1,
    steps: ['Nine stops...', 'Six of them are on the wrong side...', 'Nobody opened the last one...'],
  },
  {
    id: 'drugrun', name: 'Drug Run', rarity: 'uncommon', level: 8, risk: 0.30, reward: [k(1500), k(4000)], wanted: 1,
    steps: ['Driving to the drop...', 'Handing over the package...', 'Running the checkpoints...'],
  },
  {
    id: 'carsteal', name: 'Car Steal', rarity: 'uncommon', level: 10, risk: 0.35, reward: [k(2000), k(5500)], wanted: 1,
    steps: ['Breaking into the lock...', 'Ignition. Go...', 'Losing the tail...'],
  },
  {
    id: 'protection', name: 'Protection Detail', rarity: 'uncommon', level: 12, risk: 0.28, reward: [k(3000), k(7000)], wanted: 1,
    steps: ['Outside the door...', 'Nobody came...', 'Paid anyway...'],
  },
  {
    id: 'smuggle', name: 'Dock Smuggle', rarity: 'uncommon', level: 14, risk: 0.38, reward: [k(4000), k(9000)], wanted: 2,
    steps: ['Counting the crates...', 'One crate is humming...', 'Off the pier before the fog...'],
  },
  {
    id: 'streetrace', name: 'Street Race', rarity: 'uncommon', level: 16, risk: 0.40, reward: [k(2500), k(8000)], wanted: 1,
    steps: ['Engine screaming...', 'Third corner...', 'Crossing the line...'],
  },
  {
    id: 'forgery', name: 'Forgery Job', rarity: 'uncommon', level: 18, risk: 0.33, reward: [k(5000), k(11000)], wanted: 2,
    steps: ['The stamp is wrong...', 'Nobody has noticed the stamp is wrong...', 'Filed under plausible...'],
  },
  {
    id: 'bankjob', name: 'Bank Job', rarity: 'rare', level: 22, risk: 0.45, reward: [k(3000), k(7000)], wanted: 2,
    steps: ['Casing the bank...', 'Inside. Counting seconds...', 'Out through the alley...'],
  },
  {
    id: 'hitman', name: 'Hitman Contract', rarity: 'rare', level: 26, risk: 0.55, reward: [k(4000), k(9000)], wanted: 3,
    steps: ['Following the target...', 'The shot...', 'Getting off the street...'],
  },
  {
    id: 'hostage', name: 'Hostage Negotiation', rarity: 'rare', level: 30, risk: 0.50, reward: [k(8000), k(18000)], wanted: 3,
    steps: ['Talking them down...', 'They want something...', 'Nobody was supposed to pay that...'],
  },
  {
    id: 'turfwar', name: 'Turf War', rarity: 'rare', level: 34, risk: 0.58, reward: [k(10000), k(22000)], wanted: 3,
    steps: ['Marking the line...', 'They marked it back...', 'Holding what is left...'],
  },
  {
    id: 'heistprep', name: 'Vault Prep', rarity: 'epic', level: 40, risk: 0.42, reward: [k(14000), k(30000)], wanted: 4,
    steps: ['Reading the plans...', 'The plans are wrong...', 'Redrawing them in the car...'],
  },
  {
    id: 'cartel', name: 'Cartel Negotiation', rarity: 'epic', level: 48, risk: 0.62, reward: [k(20000), k(45000)], wanted: 4,
    steps: ['Sitting down...', 'Nobody speaks for a long time...', 'Leaving with more than expected...'],
  },
  {
    id: 'warlord', name: 'Warlord Summons', rarity: 'epic', level: 56, risk: 0.66, reward: [k(30000), k(70000)], wanted: 5,
    steps: ['Waiting in the cold...', 'A car that has not been seen in years...', 'Terms are non-negotiable...'],
  },
  {
    id: 'citywide', name: 'City-Wide Sweep', rarity: 'mythic', level: 66, risk: 0.70, reward: [k(50000), k(120000)], wanted: 5,
    steps: ['Every camera, one at a time...', 'The city is looking the other way...', 'Gone by morning...'],
  },
];

const HARD_MISSION = {
  id: 'coup', name: 'The Vault Coup', risk: 0.60, reward: [k(18000), k(24000)], wanted: 5,
  steps: ['Cutting the power...', 'Inside the vault...', 'The alarm. All of it...', 'Running.'],
};

// ───────────────────────────────────────────────────────────
// THE 15 SOLO MISSIONS — the central gtamission system
// ───────────────────────────────────────────────────────────
const MISSIONS_15 = [
  { id: 'bankheist', name: 'Bank Heist', difficulty: 'Extreme', level: 1, cost: 0, risk: 0.60, reward: [k(10000), k(25000)], wanted: 3, xp: 500,
    steps: ['Case the branch...', 'Cut the alarm...', 'Inside the vault...', 'Out before the sweep.'],
    events: ['A guard rounds the corner early.', 'A security camera catches you on tape.', 'The vault door is stuck.'] },
  { id: 'drugrun', name: 'Drug Run', difficulty: 'Medium', level: 1, cost: 0, risk: 0.35, reward: [k(2000), k(6000)], wanted: 1, xp: 150,
    steps: ['Picking up the load...', 'Driving the long route...', 'Handing it over.'],
    events: ['A checkpoint appears.', 'The load gets hot. Someone follows.', 'The route closes behind you.'] },
  { id: 'streetrace', name: 'Street Race', difficulty: 'Medium', level: 1, cost: 0, risk: 0.40, reward: [k(2500), k(8000)], wanted: 1, xp: 180,
    steps: ['Gearing up...', 'The start...', 'Third corner...', 'Crossing the line.'],
    events: ['A rival brakes late.', 'A car cuts you off.', 'The race gets messy.'] },
  { id: 'taxi', name: 'Taxi Driver', difficulty: 'Easy', level: 1, cost: 0, risk: 0.10, reward: [k(500), k(1500)], wanted: 0, xp: 80,
    steps: ['Picking up the passenger...', 'Driving the route...', 'Dropping them off.'],
    events: ['The passenger changes the destination.', 'A bike bumps you.', 'A fare doubles the tip.'] },
  { id: 'vehicleast', name: 'Vehicle Theft', difficulty: 'Hard', level: 1, cost: 0, risk: 0.45, reward: [k(4000), k(12000)], wanted: 2, xp: 300,
    steps: ['Finding the target...', 'Getting in...', 'Driving out clean.', 'Cutting the trail.'],
    events: ['A parking guard notices you.', 'The car alarm sounds.', 'You get spotted by a plate reader.'] },
  { id: 'cargodelivery', name: 'Cargo Delivery', difficulty: 'Medium', level: 1, cost: 0, risk: 0.25, reward: [k(1500), k(4500)], wanted: 0, xp: 120,
    steps: ['Loading the cargo...', 'The timed route...', 'Unloading on time.'],
    events: ['Roadwork closes the route.', 'A crate shifts and leaks.', 'You are late and the boss is not happy.'] },
  { id: 'assassination', name: 'Assassination Contract', difficulty: 'Hard', level: 1, cost: 0, risk: 0.55, reward: [k(6000), k(15000)], wanted: 3, xp: 400,
    steps: ['Surveilling the target...', 'Closing in...', 'The shot.', 'Getting off the street.'],
    events: ['The target is not alone.', 'A witness spots you.', 'The contract is fake.'] },
  { id: 'policeescape', name: 'Police Escape', difficulty: 'Extreme', level: 1, cost: 0, risk: 0.50, reward: [k(5000), k(14000)], wanted: 4, xp: 450,
    steps: ['Shaking the tail...', 'The first chase...', 'The bottleneck...', 'Getting clear.'],
    events: ['A patrol car pulls alongside you.', 'The road closes.', 'Your car breaks down.'] },
  { id: 'smuggling', name: 'Smuggling Run', difficulty: 'Medium', level: 1, cost: 0, risk: 0.38, reward: [k(3500), k(10000)], wanted: 2, xp: 220,
    steps: ['Loading the secret cargo...', 'Crossing the checkpoint...', 'Dropping it off.'],
    events: ['The scanner beeps.', 'A bag is heavier than it looks.', 'You get pulled aside.'] },
  { id: 'getaway', name: 'High-Risk Getaway', difficulty: 'Extreme', level: 1, cost: 0, risk: 0.65, reward: [k(12000), k(30000)], wanted: 5, xp: 600,
    steps: ['The last job of the night...', 'The escape route...', 'The final dash.', 'Gone before the dawn.'],
    events: ['The whole city is looking.', 'Your car is blocked.', 'Something follows you.'] },
  { id: 'newscart', name: 'News Cart Run', difficulty: 'Easy', level: 1, cost: 0, risk: 0.10, reward: [k(400), k(1200)], wanted: 0, xp: 60,
    steps: ['Pushing the cart...', 'Half the papers are still wet...', 'Home before the block turns.'],
    events: ['A paper bomb.', 'The cart breaks down.'] },
  { id: 'dougrun', name: 'Courier Run', difficulty: 'Easy', level: 1, cost: 0, risk: 0.15, reward: [k(800), k(2000)], wanted: 0, xp: 100,
    steps: ['Package in the satchel...', 'Taking the long way...', 'Delivered, unsealed, unbothered.'],
    events: ['The customer is late.', 'You take a wrong turn.'] },
  { id: 'carsteal', name: 'Car Steal', difficulty: 'Medium', level: 1, cost: 0, risk: 0.35, reward: [k(2000), k(5500)], wanted: 1, xp: 200,
    steps: ['Breaking into the lock...', 'Ignition. Go...', 'Losing the tail.'],
    events: ['A security guard.', 'The alarm.'] },
  { id: 'forgery', name: 'Forgery Job', difficulty: 'Medium', level: 1, cost: 0, risk: 0.33, reward: [k(5000), k(11000)], wanted: 2, xp: 240,
    steps: ['The stamp is wrong...', 'Nobody has noticed the stamp is wrong...', 'Filed under plausible.'],
    events: ['Someone asks to see it again.', 'The paper is wrong.'] },
  { id: 'hostage', name: 'Hostage Negotiation', difficulty: 'Hard', level: 1, cost: 0, risk: 0.50, reward: [k(8000), k(18000)], wanted: 3, xp: 350,
    steps: ['Talking them down...', 'They want something...', 'Nobody was supposed to pay that.'],
    events: ['The hostage moves.', 'Someone brings a gun.'] },
  { id: 'heistprep', name: 'Vault Prep', difficulty: 'Hard', level: 1, cost: 0, risk: 0.42, reward: [k(14000), k(30000)], wanted: 4, xp: 480,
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
  // Solo mission state (the 15-mission gtamission system).
  if (!t.activeMission || typeof t.activeMission !== 'object') t.activeMission = null;
  if (!Array.isArray(t.missionHistory)) t.missionHistory = [];
  // Cars and weapons have 3 lives (3 hits before they are destroyed/stripped).
  for (const c of (t.cars || [])) if (typeof c.lives !== 'number' || c.lives < 1) c.lives = 3;
  for (const w of (t.weapons || [])) if (typeof w.lives !== 'number' || w.lives < 1) w.lives = 3;
  return t;
}

/** Damage a car: return true if it is now destroyed (lives hit 0). */
function damageCar(userDoc, rec, hits = 1) {
  if (!rec) return false;
  rec.lives = clamp((rec.lives == null ? 3 : rec.lives) - hits);
  if (rec.lives <= 0) rec.crashed = true;
  return rec.lives <= 0;
}

/** Damage a weapon: return true if it is now destroyed (lives hit 0). */
function damageWeapon(userDoc, rec, hits = 1) {
  if (!rec) return false;
  rec.lives = clamp((rec.lives == null ? 3 : rec.lives) - hits);
  if (rec.lives <= 0) {
    // destroyed: strip it from the inventory so it cannot be fired/equipped again
    userDoc.gta.weapons = (userDoc.gta.weapons || []).filter((w) => w !== rec);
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
    description: '🎯 The central solo GTA mission system — 15 missions, list/info/start/status/abandon/history/leaderboard/rewards',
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
          + `📖 Then \`!gtamission list\` to see the 15 missions.`,
          event.messageID,
        );
        skipCooldown();
        return;
      }
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        skipCooldown();
        return;
      }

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
          + `\n📋 **15 missions available**\n`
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
          `📋 **THE 15 MISSIONS** · CHAPTER 4: SAVAGE MODE\n`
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
          await reply(`❌ No mission called \`${args[1] || ''}\`. \`!gtamission list\` shows all 15.`, event.messageID);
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
        if (!t.cars.length || !t.weapons.length) {
          await reply('❌ You need a car and a weapon for missions. `!gtabuycar` + `!gtabuyweapon`.', event.messageID);
          skipCooldown();
          return;
        }
        if (!await mainPet(userDoc.uid)) {
          await reply('🐾 You need a pet for a crew job. `!adopt` first.', event.messageID);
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
          await reply(`❌ No mission called \`${args[1] || ''}\`. \`!gtamission list\` shows all 15.`, event.messageID);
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
        let risk = m.risk;
        if (power > 0) risk = Math.max(0.15, Math.min(0.85, risk - power / 8000));
        const failed = Math.random() < risk;

        t.missions = clamp(t.missions) + 1;
        if (failed) {
          t.busts = clamp(t.busts) + 1;
          const stars2 = await addWanted(userDoc, m.wanted);
          await save(userDoc);
          await reply(
            `💥 **IT WENT WRONG — ${m.name.toUpperCase()}**\n`
            + '· · · · · · ·\n'
            + `📉 Bust! Nothing paid.\n`
            + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
            + `💸 No reward. The car takes the damage.\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
        } else {
          const pet = await petBonus(userDoc);
          let reward = rand(m.reward[0], m.reward[1]);
          reward = Math.floor(reward * pet.mult);
          const tax = await cartelTax(userDoc, event, reward);
          const net = Math.max(0, reward - tax);
          await earn(userDoc, net, 'gta:mission', { mission: m.id, reward: net });
          const ups = await grantXp(userDoc, m.xp);
          const stars2 = await addWanted(userDoc, m.wanted);
          // Record history.
          t.missionHistory = t.missionHistory || [];
          t.missionHistory.push({ mission: m.name, id: m.id, result: 'win', date: new Date(), reward: net });
          if (t.missionHistory.length > 50) t.missionHistory = t.missionHistory.slice(-50);
          await save(userDoc);

          await reply(
            `🏆 **MISSION COMPLETE: ${m.name.toUpperCase()}**\n`
            + '· · · · · · ·\n'
            + `💰 +${kc(net)}${tax ? ` (${kc(tax)} to the cartel)` : ''}\n`
            + `⭐ Wanted ${stars(stars2)} (${stars2}/5)\n`
            + `🎖️ XP +${num(m.xp)}${ups.length ? ` — **LEVEL ${ups[ups.length - 1]}**` : ''}\n`
            + `👛 Wallet: ${kc(userDoc.coins)}\n`
            + `📖 ${story()}`,
            + `🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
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
      await save(userDoc);
      // Keep the shared inventory vehicle in step so `!inventory` and
      // `!inventory repair`/`!inventory use` show the same tank.
      const line = await invService.line(String(userDoc.uid), rec.id);
      if (line && line.fuel != null) {
        line.fuel = 3;
        await line.save();
      }

      await reply(`⛽ **TANK FULL.** · CHAPTER 2: FIRST WHIP\n· · · · · · ·\n💸 -500\n🚙 ${base.name}\n📖 ${story()}`, event.messageID);
    }),
  });

  commands.push({
    name: 'gtarepair',
    aliases: [],
    category: 'gta',
    description: '🔧 Get the car off the lift. Cost scales with how fast it is',
    usage: '!gtarepair',
    hint: 'Gets the car off the lift. The bill scales with how fast the thing is.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtarepair', async () => {
      await react('🔧');
      const rec = ownedCar(userDoc);
      if (!rec) {
        await reply('🔑 No active car. `!gtagarage <name>` to pick one.', event.messageID);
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
      // A repair is a repair in both places: the shared line goes back to full
      // durability, and the tank is topped to at least half so the car is not
      // left stranded on the lift.
      const line = await invService.line(String(userDoc.uid), rec.id);
      if (line && line.durable) {
        line.durability = line.maxDurability || 3;
        line.broken = false;
        if (line.fuel != null) line.fuel = Math.max(clamp(line.fuel), 1);
        await line.save();
      }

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
      if (jailed(userDoc)) {
        await reply(`🔒 **Still in the cell.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        skipCooldown();
        return;
      }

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

      await reply(`💥 **BANG.** ${base.name} · ${num(dmg)} dmg · ${num(rec.ammo)} rounds left · weapon lives ${clamp(rec.lives == null ? 3 : rec.lives)}/3`, event.messageID);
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
    description: '🏃 Outrun the police — multi-stage chase, the faster the car the better the odds',
    usage: '!gtaescape',
    hint: 'Outrun a five-star hunt in stages. Your car lives (3 hits) and your speed matters. Lose a stage and the cops close in; get cornered and it is jail.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gtaescape', async () => {
      await react('🏃');
      const t = g(userDoc);
      if (jailed(userDoc)) {
        await reply(`🔒 **You are not going anywhere.** ${jailLeft(userDoc)} minutes left.`, event.messageID);
        return;
      }
      const hunting = t.copsHuntUntil && new Date(t.copsHuntUntil).getTime() > Date.now();
      if (clamp(t.wanted) < 5 && !hunting) {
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
      const chance = Math.max(0.02, Math.min(0.95, pwr / 1200 + bonus / 100));
      // Cars have 3 lives: each lost stage costs one. At 0 the car is totaled.
      const lives = clamp(rec.lives == null ? 3 : rec.lives);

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
        + `🚔 ${clamp(t.wanted)}/5 wanted · 🚗 Car lives: ${lives}/3\n`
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
            + `💥 The ${base.name} takes a hit. Car lives: ${rec.lives}/3\n`
            + (dead ? `💥 THE CAR IS TOTALED — ${t.wanted} wanted.` : ''),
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
    name: 'gtacartel',
    aliases: ['gtacrew', 'gtagang'],
    category: 'gta',
    description: '💀 The cartel in this chat — vault, members, and the 10% tax',
    usage: '!gtacartel',
    hint: 'The cartel in this chat: its vault, its members and the 10% tax they take.',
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
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        skipCooldown();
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
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }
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
        lives: 3,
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
      if (jailed(userDoc)) {
        await reply(`🔒 You are in the can for ${num(jailLeft(userDoc))} more minute(s).`, event.messageID);
        return;
      }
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
        lives: 3,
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
module.exports = commands;
