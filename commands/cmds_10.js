'use strict';

/**
 * MODULE 10 — FARM / MINE / FISH / HUNT (40 commands)
 *
 * iKON-BOT v2 Ultra. The grind. This module exists so a hunter has something
 * to do at 2am that is not a coinflip.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 *
 * FOUR LOOPS, ONE ECONOMY
 * The loops are not decoration, they are the sinks and taps that close the
 * economy module 2 opened:
 *   farm  -> food. Feeds the pet loop in module 4.
 *   mine  -> stones and ore. The evolve currency in module 4 is stone-flavoured.
 *   fish  -> coins. The only loop here that pays without a tool investment.
 *   hunt  -> rare skins. Pure flex. Nobody needs a ikontitanbeast pelt.
 * Tools degrade, land costs rent, and there is a steal button, because a
 * grinder with no downside is a menu screen, not a game.
 *
 * WHY THREE NAMES CARRY THE `ultra` SUFFIX
 * `mine`, `fish` and `hunt` already exist in cmds_2 as the flat economy
 * grinders (200-1300 a pop, no tools, no durability). They are live commands,
 * and the loader keeps the first definition of a name, so shipping them again
 * here would silently shadow module 2 and break a shipped feature. These three
 * are the durable, tool-driven replacements and they keep the aliases the spec
 * asked for — !m, !dig, !fishing, !fish2, !hunting, !hunt2 — none of which
 * collided with anything. Likewise !sow and !collect rather than !p and !h,
 * which belong to !ping and !help, and the two most typed prefixes in the bot.
 *
 * DURABILITY
 * Every tool has durability and every action that swings one spends it. Tools
 * never repair themselves; !dailyfarm refills them and a replacement is always
 * purchasable. This is the single rule that stops the loops from being free.
 *
 * NOTHING HERE MINTS COINS
 * Payouts come from fixed tables, tool prices are fixed, and every fee is
 * checked against the caller's actual balance before anything is written. Land
 * tax and the hospital bill are real losses, which is the point: the only way
 * to grind is to grind.
 */

const User = require('../models/User');
const Economy = require('../models/Economy');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
const canvasKit = require('../bot/canvas');
// The same real-name resolution the cards use, so a text list and a card cannot
// disagree about who somebody is.
const cards = require('../bot/cards');
const { loadImage } = cards;
const media = require('../bot/media');
const pokemon = require('../bot/pokemon');
const { isGroupThread, guard } = require('../bot/helpers');
const userTarget = require('../bot/target');
const profile = require('../bot/profile');
const { k, ...rarity } = require('../bot/content');
const invService = require('../bot/inventoryService');

/**
 * Highest column a rarity key can sit in.
 *
 * Not one slot for the whole module: crops, fish, ores and gear all end
 * `[... icon, rarity]`, but an animal carries a second price before the icon —
 * `[id, label, meatPrice, skinPrice, weight, icon, rarity]` — so its rarity is
 * one column further right than the rest.
 */
const RARITY_SLOT = 6;

const CASH = 'K-Cash';

// ───────────────────────────────────────────────────────────
// TABLES
// ───────────────────────────────────────────────────────────

/**
 * Ten crops. [ id, label, growMs, sellPrice, icon ]
 *
 * growMs drives the whole pacing curve: wheat lands inside a coffee break and
 * ikonfruit takes eight hours, so the top of the table is a daily login rather
 * than something you can spam. Seed price is derived from the sell price, never
 * hand-written, so a crop can never cost more to plant than it returns.
 */
const CROPS = [
  // Twenty, by grow time. Row shape is [ id, label, growMs, sellPrice, icon, rarity ].
  // The sixth slot is new and load-bearing: rarity used to be derived from this
  // row's position, so appending a crop silently promoted everything below it
  // up a tier and re-scored every tournament.
  ['wheat', 'Wheat', 5 * 60 * 1000, k(100), '\u{1F33E}', 'common'],
  ['rye', 'Rye', 8 * 60 * 1000, k(180), '\u{1F33F}', 'common'],
  ['turnip', 'Turnip', 12 * 60 * 1000, k(240), '\u{1FADC}', 'common'],
  ['barley', 'Barley', 20 * 60 * 1000, k(400), '\u{1F33E}', 'common'],
  ['potato', 'Potato', 30 * 60 * 1000, k(600), '\u{1F954}', 'common'],
  ['onion', 'Onion', 45 * 60 * 1000, k(900), '\u{1F9C5}', 'common'],
  ['tomato', 'Tomato', 60 * 60 * 1000, k(1200), '\u{1F345}', 'common'],
  ['pepper', 'Bell Pepper', 90 * 60 * 1000, k(1800), '\u{1F336}', 'common'],
  ['carrot', 'Carrot', 120 * 60 * 1000, k(2500), '\u{1F955}', 'uncommon'],
  ['pumpkin', 'Pumpkin', 180 * 60 * 1000, k(3000), '\u{1F383}', 'uncommon'],
  ['corn', 'Corn', 240 * 60 * 1000, k(3600), '\u{1F33D}', 'uncommon'],
  ['cabbage', 'Cabbage', 300 * 60 * 1000, k(4200), '\u{1F96C}', 'uncommon'],
  ['sugarcane', 'Sugarcane', 360 * 60 * 1000, k(5000), '\u{1F33D}', 'uncommon'],
  ['cotton', 'Cotton', 480 * 60 * 1000, k(7000), '\u{1F9FB}', 'rare'],
  ['goldapple', 'Gold Apple', 600 * 60 * 1000, k(9000), '\u{1F34E}', 'rare'],
  ['moonroot', 'Moonroot', 720 * 60 * 1000, k(12000), '\u{1F344}', 'rare'],
  ['starlily', 'Starlily', 900 * 60 * 1000, k(18000), '\u{1F33C}', 'rare'],
  ['emberfruit', 'Emberfruit', 1080 * 60 * 1000, k(26000), '\u{1F34E}', 'epic'],
  ['ikonfruit', 'iKon Fruit', 1440 * 60 * 1000, k(40000), '\u{1F34C}', 'epic'],
  ['voidmelon', 'Voidmelon', 2160 * 60 * 1000, k(75000), '\u{1F348}', 'mythic'],
];


/**
 * Ten fish. [ id, label, sellPrice, weight, icon ]
 *
 * weight is the share of the draw pool, so rarity is a table edit rather than
 * code. Shrimp and sardine carry most of the weight, which is why fishing is a
 * reliable coin floor and a megalodon is a story you tell afterwards.
 */
const FISH = [
  // Twenty. [ id, label, sellPrice, weight, icon, rarity ] — weight is the share
  // of the draw pool, so the common fish still keep fishing a reliable income
  // and the legendary ones stay a story you tell afterwards.
  ['sardine', 'Sardine', k(30), 24, '\u{1F41F}', 'common'],
  ['shrimp', 'Shrimp', k(50), 22, '\u{1F990}', 'common'],
  ['anchovy', 'Anchovy', k(80), 20, '\u{1F41F}', 'common'],
  ['mackerel', 'Mackerel', k(120), 18, '\u{1F41F}', 'common'],
  ['bass', 'Bass', k(150), 16, '\u{1F41F}', 'common'],
  ['perch', 'Perch', k(220), 15, '\u{1F41F}', 'common'],
  ['carp', 'Carp', k(280), 13, '\u{1F41F}', 'common'],
  ['salmon', 'Salmon', k(300), 12, '\u{1F41F}', 'common'],
  ['trout', 'Trout', k(450), 11, '\u{1F41F}', 'common'],
  ['tuna', 'Tuna', k(600), 9, '\u{1F41F}', 'common'],
  ['catfish', 'Catfish', k(900), 8, '\u{1F42D}', 'uncommon'],
  ['barracuda', 'Barracuda', k(1400), 7, '\u{1F980}', 'uncommon'],
  ['piranha', 'Piranha', k(3000), 6, '\u{1F418}', 'uncommon'],
  ['sturgeon', 'Sturgeon', k(3500), 6, '\u{1F40F}', 'uncommon'],
  ['shark', 'Shark', k(1500), 5, '\u{1F988}', 'rare'],
  ['octopus', 'Giant Octopus', k(2200), 5, '\u{1F419}', 'rare'],
  ['whale', 'Whale', k(5000), 3, '\u{1F433}', 'rare'],
  ['swordfish', 'Swordfish', k(7000), 3, '\u{1F981}', 'rare'],
  ['megalodon', 'Megalodon', k(20000), 2, '\u{1F9A9}', 'legendary'],
  ['ikonfish', 'iKon Fish', k(50000), 1, '\u{1F41F}', 'divine'],
];


/** Ten ores. [ id, label, sellPrice, weight, icon ]. Weight falls as price climbs. */
const ORES = [
  // Twenty. [ id, label, sellPrice, weight, icon, rarity ]
  ['stone', 'Stone', k(30), 26, '\u{1FAA8}', 'common'],
  ['flint', 'Flint', k(50), 24, '\u{1FAA6}', 'common'],
  ['coal', 'Coal', k(80), 22, '\u{1F311}', 'common'],
  ['clay', 'Clay', k(120), 20, '\u{1FAA4}', 'common'],
  ['copper', 'Copper', k(200), 18, '\u{1FAA8}', 'common'],
  ['iron', 'Iron', k(280), 16, '\u{26CF}', 'common'],
  ['tin', 'Tin', k(380), 15, '\u{1FAA8}', 'common'],
  ['silver', 'Silver', k(600), 13, '\u{1FA99}', 'uncommon'],
  ['gold', 'Gold', k(900), 12, '\u{1FA99}', 'uncommon'],
  ['ruby', 'Ruby', k(1200), 11, '\u{1F48E}', 'uncommon'],
  ['sapphire', 'Sapphire', k(1500), 10, '\u{1F48E}', 'uncommon'],
  ['emerald', 'Emerald', k(3000), 8, '\u{1F48E}', 'uncommon'],
  ['diamond', 'Diamond', k(4000), 7, '\u{1F48E}', 'rare'],
  ['topaz', 'Topaz', k(4800), 6, '\u{1F48E}', 'rare'],
  ['amethyst', 'Amethyst', k(5600), 6, '\u{1F48E}', 'rare'],
  ['titanite', 'Titanite', k(8000), 5, '\u{1F9F4}', 'rare'],
  ['obsidian', 'Obsidian', k(11000), 4, '\u{1F303}', 'epic'],
  ['voidiron', 'Voidiron', k(16000), 3, '\u{1F9F4}', 'epic'],
  ['netherite', 'Netherite', k(25000), 2, '\u{1F9F4}', 'legendary'],
  ['ikonium', 'iKonium', k(50000), 1, '\u{1F9F4}', 'divine'],
];


/** Ten animals. [ id, label, meatPrice, skinPrice, weight, icon ] */
const ANIMALS = [
  // Twenty. [ id, label, meatPrice, skinPrice, weight, icon, rarity ]
  ['squirrel', 'Squirrel', k(25), k(40), 22, '\u{1F43F}', 'common'],
  ['rabbit', 'Rabbit', k(60), k(100), 20, '\u{1F407}', 'common'],
  ['goat', 'Goat', k(90), k(140), 19, '\u{1F410}', 'common'],
  ['fox', 'Fox', k(150), k(300), 18, '\u{1F98A}', 'common'],
  ['deer', 'Deer', k(180), k(300), 17, '\u{1F98C}', 'common'],
  ['badger', 'Badger', k(240), k(380), 16, '\u{1F9A4}', 'common'],
  ['boar', 'Boar', k(360), k(600), 15, '\u{1F417}', 'common'],
  ['lynx', 'Alley Lynx', k(500), k(800), 13, '\u{1F981}', 'uncommon'],
  ['wolf', 'Wolf', k(720), k(1200), 12, '\u{1F43A}', 'uncommon'],
  ['coyote', 'Coyote', k(900), k(1500), 11, '\u{1F98A}', 'uncommon'],
  ['bison', 'Bison', k(1200), k(2000), 10, '\u{1F98E}', 'uncommon'],
  ['bear', 'Bear', k(1800), k(3000), 9, '\u{1F43B}', 'rare'],
  ['mantis', 'Mantis', k(2400), k(4000), 8, '\u{1F98E}', 'rare'],
  ['panther', 'Panther', k(3000), k(5000), 7, '\u{1F98B}', 'rare'],
  ['moose', 'Moose', k(3600), k(6000), 6, '\u{1F98C}', 'rare'],
  ['tiger', 'Tiger', k(6000), k(10000), 5, '\u{1F405}', 'epic'],
  ['lion', 'Lion', k(9000), k(15000), 4, '\u{1F981}', 'epic'],
  ['grizzly', 'Grizzly Titan', k(14000), k(24000), 3, '\u{1F43B}', 'epic'],
  ['dragonbaby', 'Dragon Baby', k(22000), k(38000), 2, '\u{1F409}', 'legendary'],
  ['ikontitanbeast', 'iKon Titanbeast', k(60000), k(100000), 1, '\u{1F995}', 'divine'],
];


/** Picks: price, durability, rare-weight boost. */
const PICKS = [
  // Twenty. [ id, label, price, durability, rareWeightBoost, rarity ]
  ['wooden_pick', 'Wooden Pickaxe', k(1000), 60, 0, 'common'],
  ['stone_pick', 'Stone Pickaxe', k(2000), 70, 1, 'common'],
  ['copper_pick', 'Copper Pickaxe', k(3500), 75, 2, 'common'],
  ['iron_pick', 'Iron Pickaxe', k(5000), 100, 5, 'common'],
  ['steel_pick', 'Steel Pickaxe', k(8000), 100, 6, 'common'],
  ['silver_pick', 'Silver Pickaxe', k(12000), 100, 7, 'common'],
  ['bone_pick', 'Bone Pickaxe', k(18000), 90, 8, 'uncommon'],
  ['jade_pick', 'Jade Pickaxe', k(26000), 110, 9, 'uncommon'],
  ['obsidian_pick', 'Obsidian Pickaxe', k(38000), 110, 10, 'uncommon'],
  ['ruby_pick', 'Ruby Pickaxe', k(55000), 110, 11, 'uncommon'],
  ['titan_pick', 'Titan Pickaxe', k(80000), 120, 12, 'rare'],
  ['sapphire_pick', 'Sapphire Pickaxe', k(120000), 120, 13, 'rare'],
  ['emerald_pick', 'Emerald Pickaxe', k(170000), 120, 14, 'rare'],
  ['diamond_pick', 'Diamond Pickaxe', k(250000), 130, 15, 'rare'],
  ['void_pick', 'Void Pickaxe', k(350000), 130, 16, 'epic'],
  ['eclipse_pick', 'Eclipse Pickaxe', k(500000), 140, 17, 'epic'],
  ['soul_pick', 'Soul Pickaxe', k(700000), 140, 18, 'epic'],
  ['starsurge_pick', 'Starsurge', k(1000000), 150, 19, 'legendary'],
  ['godpick', 'Godsworn Pick', k(1500000), 160, 20, 'mythic'],
  ['ikonium_pick', 'iKonium Pickaxe', k(2500000), 200, 25, 'divine'],
];


/** Rods: price, durability, rare-weight boost. */
const RODS = [
  // Twenty. [ id, label, price, durability, rareWeightBoost, rarity ]
  ['basic_rod', 'Basic Rod', k(1000), 60, 0, 'common'],
  ['bamboo_rod', 'Bamboo Rod', k(1800), 70, 1, 'common'],
  ['carbon_rod', 'Carbon Rod', k(3000), 80, 2, 'common'],
  ['pro_rod', 'Pro Rod', k(5000), 100, 6, 'common'],
  ['glass_rod', 'Glass Rod', k(8000), 80, 7, 'common'],
  ['steel_rod', 'Steel Rod', k(12000), 100, 8, 'common'],
  ['whalebone_rod', 'Whalebone Rod', k(18000), 100, 9, 'uncommon'],
  ['graphite_rod', 'Graphite Rod', k(26000), 110, 10, 'uncommon'],
  ['karbiner_rod', 'Karbiner Rod', k(38000), 110, 11, 'uncommon'],
  ['deep_rod', 'Abyssal Rod', k(55000), 110, 12, 'uncommon'],
  ['titan_rod', 'Titan Rod', k(80000), 120, 13, 'rare'],
  ['coral_rod', 'Coral Rod', k(120000), 120, 14, 'rare'],
  ['lumen_rod', 'Lumen Rod', k(170000), 130, 15, 'rare'],
  ['storm_rod', 'Storm Rod', k(240000), 130, 16, 'epic'],
  ['abyss_rod', 'Abyss Rod', k(340000), 140, 17, 'epic'],
  ['dragon_rod', 'Dragon Rod', k(480000), 140, 18, 'epic'],
  ['leviathan_rod', 'Leviathan Rod', k(700000), 150, 19, 'legendary'],
  ['serpent_rod', 'Serpent Rod', k(950000), 150, 20, 'legendary'],
  ['void_rod', 'Void Rod', k(1400000), 160, 21, 'mythic'],
  ['ikon_rod', 'iKon Rod', k(2200000), 200, 25, 'divine'],
];


/** Guns: price, durability, rare-weight boost. */
const GUNS = [
  // Twenty. [ id, label, price, durability, rareWeightBoost, rarity ]
  ['pistol', 'Pistol', k(2000), 60, 0, 'common'],
  ['revolver', 'Revolver', k(3500), 70, 1, 'common'],
  ['smg_mine', 'Mining SMG', k(6000), 80, 2, 'common'],
  ['rifle', 'Rifle', k(10000), 100, 6, 'common'],
  ['flamethrower', 'Flamethrower', k(15000), 80, 7, 'common'],
  ['shotgun_mine', 'Shotgun', k(22000), 90, 8, 'common'],
  ['carbine', 'Carbine', k(32000), 100, 9, 'uncommon'],
  ['rail_pistol', 'Rail Pistol', k(48000), 100, 10, 'uncommon'],
  ['autocannon', 'Autocannon', k(70000), 110, 11, 'uncommon'],
  ['plasma_mine', 'Plasma Cutter', k(100000), 110, 12, 'uncommon'],
  ['sniper', 'Sniper', k(150000), 120, 13, 'rare'],
  ['cryo_gun', 'Cryo Gun', k(220000), 120, 14, 'rare'],
  ['arc_gun', 'Arc Gun', k(320000), 130, 15, 'rare'],
  ['grav_gun', 'Gravity Gun', k(450000), 130, 16, 'epic'],
  ['tesla_mine', 'Tesla Coil', k(650000), 140, 17, 'epic'],
  ['void_gun', 'Void Gun', k(900000), 140, 18, 'epic'],
  ['railgun', 'Railgun', k(1300000), 150, 19, 'legendary'],
  ['neutron_gun', 'Neutron Disintegrator', k(1800000), 150, 20, 'legendary'],
  ['singularity_gun', 'Singularity Gun', k(2600000), 160, 21, 'mythic'],
  ['ikon_railgun', 'iKon Railgun', k(4000000), 200, 25, 'divine'],
];


/** Fixed costs. Nothing here is derived from a balance at runtime. */
const PLOT_COST = 10000;
const MAX_PLOTS = 10;
const LAND_TAX = 2000;
const STEAL_FINE = 500;
const HOSPITAL = 1000;
const DUEL_ENTRY = 2500;
const DUEL_HUNTS = 3;
const TOURNAMENT_POT = 10000;
const HUNT_LICENSE = 1000;
const PRESTIGE_COINS = 1000000;
const PRESTIGE_LEVEL = 50;
const DAILY_COINS = 5000;
const DAILY_MS = 24 * 60 * 60 * 1000;

/** What share of a catch is paid out on the spot, the rest stays in the barn. */
const CATCH_RATE = 0.3;

/** Weight column index per table — the six tables are not shaped identically. */
const W_FISH = 3;
const W_ANIMAL = 4;// ───────────────────────────────────────────────────────────
// USER STATE
// ───────────────────────────────────────────────────────────

/**
 * Make sure the four loops exist on this hunter.
 *
 * Called at the top of every command in the module. Old accounts predate it, so
 * every field is created on demand rather than trusted to the schema: a missing
 * subdocument here would be a crash twenty commands later.
 *
 * @returns {{farm:object, mine:object, fish:object, hunt:object}}
 */
function s(userDoc) {
  const mk = (v) => (v && typeof v === 'object' ? v : {});
  userDoc.farm = mk(userDoc.farm);
  userDoc.mine = mk(userDoc.mine);
  userDoc.fish = mk(userDoc.fish);
  userDoc.hunt = mk(userDoc.hunt);

  const fm = userDoc.farm;
  if (!Number.isFinite(fm.level)) fm.level = 1;
  if (!Number.isFinite(fm.xp)) fm.xp = 0;
  fm.plots = Math.max(1, Math.min(MAX_PLOTS, clamp(fm.plots) || 3));
  if (!Array.isArray(fm.land)) fm.land = [];
  fm.crops = mk(fm.crops);
  fm.seeds = mk(fm.seeds);
  if (!Number.isFinite(fm.totalHarvest)) fm.totalHarvest = 0;
  if (!Number.isFinite(fm.prestige)) fm.prestige = 0;
  if (!Number.isFinite(fm.food)) fm.food = 0;
  if (!Number.isFinite(fm.stones)) fm.stones = 0;
  if (!Number.isFinite(fm.stolen)) fm.stolen = 0;
  if (typeof fm.taxAt !== 'string') fm.taxAt = '';
  if (typeof fm.dailyAt !== 'string') fm.dailyAt = '';
  // Farming overhaul: weather, livestock, machines, contracts and the live
  // tournament. Old accounts predate all of them, so create the shapes here
  // rather than trusting the schema.
  if (!Number.isFinite(fm.upgrade)) fm.upgrade = 0;
  fm.upgrade = Math.max(0, Math.min(5, Math.round(fm.upgrade)));
  if (typeof fm.weather !== 'string') fm.weather = 'clear';
  if (typeof fm.weatherDay !== 'string') fm.weatherDay = '';
  if (!fm.weatherAt) fm.weatherAt = null;
  if (!fm.livestock || typeof fm.livestock !== 'object') fm.livestock = {};
  for (const [id, row] of Object.entries(fm.livestock)) {
    if (!row || typeof row !== 'object') fm.livestock[id] = { qty: 0, lastCollect: 0, lastBreed: 0, level: 1 };
    else {
      if (!Number.isFinite(row.qty)) row.qty = 0;
      if (!Number.isFinite(row.lastCollect)) row.lastCollect = 0;
      if (!Number.isFinite(row.lastBreed)) row.lastBreed = 0;
      if (!Number.isFinite(row.level)) row.level = 1;
    }
  }
  if (!fm.machine || typeof fm.machine !== 'object') fm.machine = { id: '', dur: 0, expiresAt: null };
  if (!Number.isFinite(fm.machine.dur)) fm.machine.dur = 0;
  if (fm.machine.expiresAt === undefined) fm.machine.expiresAt = null;
  // Farm tools and consumables: old accounts predate these, so create the
  // shapes here rather than trusting the schema.
  if (!fm.tool || typeof fm.tool !== 'object') fm.tool = { id: '', dur: 0 };
  if (!Number.isFinite(fm.tool.dur)) fm.tool.dur = 0;
  if (!fm.fert || typeof fm.fert !== 'object') fm.fert = {};
  if (!Array.isArray(fm.completedContracts)) fm.completedContracts = [];
  if (!fm.lastContractAt) fm.lastContractAt = null;
  if (fm.activeContract === undefined) fm.activeContract = null;
  if (fm.tournament === undefined) fm.tournament = null;

  const mi = userDoc.mine;
  if (!Number.isFinite(mi.level)) mi.level = 1;
  if (!Number.isFinite(mi.xp)) mi.xp = 0;
  mi.ores = mk(mi.ores);
  if (!mi.pick || typeof mi.pick !== 'object') mi.pick = { id: '', dur: 0 };
  if (!Number.isFinite(mi.upgrade)) mi.upgrade = 0;
  mi.upgrade = Math.max(0, Math.min(5, Math.round(mi.upgrade)));
  if (!mi.shaft || typeof mi.shaft !== 'object') mi.shaft = { id: '', dur: 0 };
  if (!Number.isFinite(mi.shaft.dur)) mi.shaft.dur = 0;
  if (mi.exploration === undefined) mi.exploration = null;
  if (!Array.isArray(mi.completedContracts)) mi.completedContracts = [];
  if (!mi.lastContractAt) mi.lastContractAt = null;
  if (mi.activeContract === undefined) mi.activeContract = null;
  if (!Array.isArray(mi.dex)) mi.dex = [];
  if (typeof mi.bestOre !== 'string') mi.bestOre = '';
  if (!Number.isFinite(mi.bosses)) mi.bosses = 0;
  if (!mi.lastBossAt) mi.lastBossAt = null;

  const fi = userDoc.fish;
  if (!Number.isFinite(fi.level)) fi.level = 1;
  if (!Number.isFinite(fi.xp)) fi.xp = 0;
  fi.catch = mk(fi.catch);
  if (!fi.rod || typeof fi.rod !== 'object') fi.rod = { id: '', dur: 0 };
  if (!Number.isFinite(fi.upgrade)) fi.upgrade = 0;
  fi.upgrade = Math.max(0, Math.min(5, Math.round(fi.upgrade)));
  if (!fi.bait || typeof fi.bait !== 'object') fi.bait = {};
  if (!fi.boat || typeof fi.boat !== 'object') fi.boat = { id: '', dur: 0 };
  if (!Number.isFinite(fi.boat.dur)) fi.boat.dur = 0;
  if (!fi.tanks || typeof fi.tanks !== 'object') fi.tanks = {};
  for (const [id, row] of Object.entries(fi.tanks)) {
    if (!row || typeof row !== 'object') fi.tanks[id] = { qty: 0, lastCollect: 0, lastBreed: 0, level: 1 };
    else {
      if (!Number.isFinite(row.qty)) row.qty = 0;
      if (!Number.isFinite(row.lastCollect)) row.lastCollect = 0;
      if (!Number.isFinite(row.lastBreed)) row.lastBreed = 0;
      if (!Number.isFinite(row.level)) row.level = 1;
    }
  }
  if (!Array.isArray(fi.completedContracts)) fi.completedContracts = [];
  if (!fi.lastContractAt) fi.lastContractAt = null;
  if (fi.activeContract === undefined) fi.activeContract = null;
  if (!Array.isArray(fi.dex)) fi.dex = [];
  if (typeof fi.bestFish !== 'string') fi.bestFish = '';

  const hu = userDoc.hunt;
  if (!Number.isFinite(hu.level)) hu.level = 1;
  if (!Number.isFinite(hu.xp)) hu.xp = 0;
  hu.meat = mk(hu.meat);
  hu.skins = mk(hu.skins);
  if (!Number.isFinite(hu.kills)) hu.kills = 0;
  // typeof, not Number.isFinite: isFinite(true) is false, so a licence check
  // written that way would silently void a real licence on every single call.
  if (typeof hu.licensed !== 'boolean') hu.licensed = false;
  if (!hu.gun || typeof hu.gun !== 'object') hu.gun = { id: '', dur: 0 };
  if (typeof hu.injuredUntil !== 'string') hu.injuredUntil = '';
  if (typeof hu.rarest !== 'string') hu.rarest = '';
  if (!hu.track || typeof hu.track !== 'object') hu.track = null;
  if (!hu.trap || typeof hu.trap !== 'object') hu.trap = { id: '', dur: 0, placedAt: 0 };
  if (!Number.isFinite(hu.trap.dur)) hu.trap.dur = 0;
  if (typeof hu.trap.placedAt !== 'number') hu.trap.placedAt = 0;
  if (!hu.companion || typeof hu.companion !== 'object') hu.companion = { id: '', level: 1, xp: 0, fedUntil: null };
  if (!Number.isFinite(hu.companion.level)) hu.companion.level = 1;
  if (!Number.isFinite(hu.companion.xp)) hu.companion.xp = 0;
  if (hu.companion.fedUntil === undefined) hu.companion.fedUntil = null;
  if (!hu.crafts || typeof hu.crafts !== 'object') hu.crafts = {};
  if (!Number.isFinite(hu.permit)) hu.permit = 0;
  hu.permit = Math.max(0, Math.min(3, Math.round(hu.permit)));
  if (!Array.isArray(hu.dex)) hu.dex = [];
  if (typeof hu.bestAnimal !== 'string') hu.bestAnimal = '';
  if (!Number.isFinite(hu.bosses)) hu.bosses = 0;
  if (!hu.lastBossAt) hu.lastBossAt = null;
  if (!Array.isArray(hu.completedContracts)) hu.completedContracts = [];
  if (!hu.lastContractAt) hu.lastContractAt = null;
  if (hu.activeContract === undefined) hu.activeContract = null;

  return { farm: fm, mine: mi, fish: fi, hunt: hu };
}

/** Persist a document, tolerating offline mode. */
async function save(doc) {
  if (!doc || doc.transient) return;
  try {
    await doc.save();
  } catch { /* the reply still shows the outcome */ }
}

/** Append one line to the ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await new Economy({ uid, action, amount, balanceAfter, metadata }).save();
  } catch { /* auditing is best effort */ }
}

/** Take coins, clamped to what the target actually holds. */
async function take(userDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  const have = clamp(userDoc.coins);
  if (want <= 0) return { ok: true, took: 0, short: false };
  if (have < want) {
    userDoc.coins = 0;
    await save(userDoc);
    await ledger(userDoc.uid, action, -have, 0, { ...metadata, wanted: want, short: true });
    return { ok: false, took: have, short: true };
  }
  userDoc.coins = have - want;
  await save(userDoc);
  await ledger(userDoc.uid, action, -want, userDoc.coins, metadata);
  return { ok: true, took: want, short: false };
}

/** Give coins. Clamped at 0 so nothing can go negative. */
async function give(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return 0;
  userDoc.coins = clamp(userDoc.coins) + gain;
  await save(userDoc);
  await ledger(userDoc.uid, action, gain, userDoc.coins, metadata);
  return gain;
}

/**
 * Take a flat fee from the caller, checked BEFORE any other write.
 *
 * A failed fee must leave the balance exactly as it was. take() deliberately
 * drains whatever the target holds, which is right for a victim and wrong for
 * a fee: the "not enough" message would otherwise quote money it just took.
 *
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
async function fee(userDoc, cost, action) {
  const need = clamp(cost);
  if (clamp(userDoc.coins) < need) {
    return {
      ok: false,
      reason: `💸 **Not enough.** ${kc(need)} needed and you have ${kc(userDoc.coins)}.`,
    };
  }
  await take(userDoc, need, action, { cost });
  return { ok: true };
}

// ───────────────────────────────────────────────────────────
// TABLE LOOKUPS
// ───────────────────────────────────────────────────────────

/** Row lookup by id across any of the six-item tables. */
function row(table, id) {
  const key = String(id || '').trim().toLowerCase();
  return table.find((r) => r[0] === key) || null;
}

/** Draw from a weighted table. */
function draw(table, weightIndex) {
  const total = table.reduce((n, r) => n + r[weightIndex], 0);
  let roll = Math.random() * total;
  for (const r of table) {
    roll -= r[weightIndex];
    if (roll <= 0) return r;
  }
  return table[table.length - 1];
}

/**
 * A tool row plus how it performs.
 *
 * `boost` is handed to draw() as extra weight on the rare rows, which is the
 * only reason a diamond pickaxe finds ikonium more often than a wooden one.
 * @returns {{id:string,label:string,price:number,dur:number,boost:number,tier:number}|null}
 */
function gear(table, id) {
  const found = row(table, id);
  if (!found) return null;
  return {
    id: found[0],
    label: found[1],
    price: found[2],
    dur: found[3],
    boost: found[4] || 0,
    tier: rarityOf(table, found[0]),
  };
}

/**
 * How rare an item is, on the shared seven-rung ladder.
 *
 * This used to return `table.indexOf(found)` — "rarity 7" meant "the eighth
 * row". That quietly meant every growth of the table re-scored every other one:
 * append four fish and a sardine became as rare as the old megalodon, which the
 * tournament and duel code both believed. The stated rarity now wins, and the
 * index is only a fallback for a row that has not been given one.
 */
function rarityOf(table, id) {
  const found = row(table, id);
  if (!found) return -1;
  // Scan left from the last column for the rarity key instead of trusting one
  // fixed column: a row that grows a price or an icon stays correct without
  // anyone remembering to move a constant.
  for (let i = Math.min(RARITY_SLOT, found.length - 1); i >= 0; i -= 1) {
    const rank = rarity.rank(found[i]);
    if (rank >= 0) return rank;
  }
  return table.indexOf(found);
}

/**
 * Look up a gear row from whatever the hunter typed.
 *
 * The exact id wins — `iron_pick` must not be mangled into `iron` — and only
 * then is the `_seed` / `_pick` style suffix trimmed, so both `pro_rod` and
 * `pro` work without breaking the canonical names.
 */
function gearById(table, raw, suffixes) {
  const text = String(raw || '').trim().toLowerCase();
  const exact = row(table, text);
  if (exact) return gear(table, exact[0]);
  for (const suffix of suffixes) {
    const trimmed = text.replace(new RegExp(`_${suffix}$`), '');
    if (trimmed !== text) {
      const found = row(table, trimmed);
      if (found) return gear(table, found[0]);
    }
  }
  return null;
}

/**
 * Rebuild a weight table, giving the tool's boost to everything rare.
 *
 * The boost used to land on "row six and up", which was another position-as-rarity
 * test in disguise: the twenty-row tables handed every mid-tier row the top
 * tool's bonus. Comparing stated rarity fixes the intent — a better pickaxe
 * pulls the deep *rare* things more often, not merely the bottom half of a list.
 */
function weighted(table, boost, weightIndex, keepIcon) {
  return table.map((r) => {
    const w = r[weightIndex] + (rarityOf(table, r[0]) >= rarity.rank('rare') ? boost : 0);
    return keepIcon === 5 ? [r[0], r[1], r[2], r[3], w, r[5]] : [r[0], r[1], r[2], w, r[4]];
  });
}

/** Draw an ore with the pickaxe's boost applied. */
function drawOre(pick) {
  return draw(weighted(ORES, pick.boost, 3), 3);
}

/** Draw a fish with the rod's boost applied. */
function drawFish(rod) {
  return draw(weighted(FISH, rod.boost, W_FISH), W_FISH);
}

/** Draw an animal with the gun's boost applied. */
function drawAnimal(gun) {
  return draw(weighted(ANIMALS, gun.boost, W_ANIMAL, 5), W_ANIMAL);
}

// ───────────────────────────────────────────────────────────
// BAGS
// ───────────────────────────────────────────────────────────

/**
 * Render a bag as a tidy line.
 *
 * iconIndex differs between tables — fish and ore carry theirs at [4], animals
 * at [5] because they have meat and skin prices first.
 */
function bag(bucket, table, priceIndex, iconIndex = 4) {
  const keys = Object.keys(bucket || {}).filter((k) => clamp(bucket[k]) > 0);
  if (!keys.length) return '_nothing yet_';
  return keys.map((k) => {
    const found = row(table, k);
    const label = found ? found[1] : k;
    const worth = found ? clamp(found[priceIndex]) * clamp(bucket[k]) : 0;
    return `${found ? found[iconIndex] : '\u{1F4E6}'} **${label}** x${clamp(bucket[k])} _(${num(worth)})_`;
  }).join('\n');
}

/** What a bag is worth if sold right now. */
function bagValue(bucket, table, priceIndex) {
  return Object.keys(bucket || {}).reduce((sum, k) => {
    const found = row(table, k);
    return sum + (found ? clamp(found[priceIndex]) * clamp(bucket[k]) : 0);
  }, 0);
}

// ───────────────────────────────────────────────────────────
// CARDS
// ───────────────────────────────────────────────────────────

/**
 * The farm card: 800x400, sunny farm aesthetic with rolling hills, clouds,
 * sun, and beautiful per-plot tiles showing crop icons, names and timers.
 * Top-right shows the user's real Facebook avatar.
 *
 * Returns a data URL, or null when the native canvas binary is unavailable so
 * the caller can fall back to text. No command may depend on a picture
 * rendering, because on a stripped Android container it will not.
 */
async function farmCard(farm, who, pic) {
  const made = canvasKit.create(800, 400);
  if (!made) return null;
  const { ctx } = made;

  // ── Sunny farm gradient background: sky blue → golden hour → warm sunset ──
  const bg = ctx.createLinearGradient(0, 0, 800, 400);
  bg.addColorStop(0, '#B3E5FC'); bg.addColorStop(0.4, '#FFF9C4'); bg.addColorStop(0.8, '#FFE0B2'); bg.addColorStop(1, '#FFCCBC');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, 800, 400);

  // ── Fluffy clouds ──
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  for (let i = 0; i < 7; i++) {
    const cx = (i * 187) % 800, cy = 70 + (i % 4) * 45, r = 22 + (i % 3) * 14;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + r * 0.9, cy - 8, r * 0.85, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx - r * 0.75, cy - 6, r * 0.8, 0, Math.PI * 2); ctx.fill();
  }

  // ── Sun in corner ──
  ctx.shadowColor = '#FFD54F'; ctx.shadowBlur = 30;
  ctx.fillStyle = '#FFF176';
  ctx.beginPath(); ctx.arc(860, 60, 40, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;

  // ── Rolling green hills ──
  const hill = ctx.createLinearGradient(0, 300, 0, 400);
  hill.addColorStop(0, 'rgba(129, 199, 132, 0.55)'); hill.addColorStop(0.6, 'rgba(76, 175, 80, 0.75)'); hill.addColorStop(1, 'rgba(67, 160, 71, 0.9)');
  ctx.fillStyle = hill;
  ctx.beginPath(); ctx.moveTo(0, 320);
  ctx.bezierCurveTo(180, 340, 380, 300, 560, 330);
  ctx.bezierCurveTo(740, 360, 800, 320, 800, 380);
  ctx.lineTo(800, 400); ctx.lineTo(0, 400); ctx.closePath(); ctx.fill();

  // ── Header ──
  ctx.textAlign = 'left';
  ctx.shadowColor = '#2E7D32'; ctx.shadowBlur = 14;
  ctx.font = 'bold 40px Georgia';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(`\u{1F33E} ${String(who || 'iKON').slice(0, 16)}'s Farm`, 40, 58);
  ctx.shadowBlur = 0;

  ctx.fillStyle = '#4E342E';
  ctx.font = '18px serif';
  ctx.fillText(`Lv ${clamp(farm.level)}  \u{1F33D} ${clamp(farm.plots)} plots  \u{2B50} ${clamp(farm.prestige)}`, 40, 86);

  // ========== USER AVATAR (top right) ==========
  const avX = 735, avY = 52, avR = 30;
  ctx.save(); ctx.shadowColor = '#2E7D32'; ctx.shadowBlur = 16;
  ctx.beginPath(); ctx.arc(avX, avY, avR + 8, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#4CAF50'; ctx.stroke(); ctx.restore();
  ctx.save(); ctx.beginPath(); ctx.arc(avX, avY, avR, 0, Math.PI * 2); ctx.clip();
  if (pic) {
    try {
      const img = await loadImage(pic);
      if (img) {
        const sc = Math.max((avR * 2) / img.width, (avR * 2) / img.height);
        ctx.drawImage(img, avX - img.width * sc / 2, avY - img.height * sc / 2, img.width * sc, img.height * sc);
      } else {
        ctx.fillStyle = '#1e1b4b'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2);
      }
    } catch { ctx.fillStyle = '#1e1b4b'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2); }
  } else {
    ctx.fillStyle = '#1e1b4b'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2);
  }
  ctx.restore();
  ctx.beginPath(); ctx.arc(avX, avY, avR, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = '#4CAF50'; ctx.stroke();

  // ========== PLOT TILES ==========
  const tiles = Math.max(1, Math.min(MAX_PLOTS, clamp(farm.plots)));
  const cols = tiles > 5 ? 5 : tiles;
  const rows = Math.ceil(tiles / cols);
  const pad = 12;
  const w = Math.floor((720 - pad * (cols - 1)) / cols);
  const h = Math.floor((150 - pad * (rows - 1)) / rows);

  for (let i = 0; i < tiles; i += 1) {
    const plot = (Array.isArray(farm.land) ? farm.land[i] : null) || {};
    const x = 40 + (i % cols) * (w + pad);
    const y = 118 + Math.floor(i / cols) * (h + pad);

    const crop = plot.crop ? row(CROPS, plot.crop) : null;
    const ready = plot.crop && Date.now() >= clamp(plot.readyAt);

    // ── Tile background ──
    const tr = 14;
    if (plot.crop) {
      // Planted: rarity-tinted soil
      const rarityColor = crop[5] === 'common' ? 'rgba(160, 220, 120, 0.35)'
        : crop[5] === 'uncommon' ? 'rgba(200, 180, 120, 0.35)'
        : crop[5] === 'rare' ? 'rgba(180, 140, 200, 0.35)'
        : crop[5] === 'epic' ? 'rgba(220, 120, 160, 0.35)'
        : 'rgba(200, 80, 100, 0.35)';
      ctx.fillStyle = ready ? 'rgba(255, 215, 0, 0.35)' : rarityColor;
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
    }
    ctx.beginPath(); ctx.roundRect(x, y, w, h, tr); ctx.fill();

    // ── Tile border ──
    ctx.strokeStyle = ready ? '#FFD700' : (plot.crop ? '#7CB342' : '#BDBDBD');
    ctx.lineWidth = ready ? 3 : 2;
    ctx.stroke();

    // ── Plot number ──
    ctx.fillStyle = '#3E2723';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(`${i + 1}`, x + 10, y + 24);

    // ── Crop emoji (large, centered) ──
    ctx.font = 'bold 38px serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 4;
    ctx.fillText(crop ? crop[4] : '\u{1F333}', x + w / 2, y + h / 2 - 2);
    ctx.shadowBlur = 0;

    // ── Crop name below emoji ──
    ctx.fillStyle = ready ? '#FF8F00' : '#3E2723';
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(crop ? crop[1] : 'Empty plot', x + w / 2, y + h / 2 + 22);

    // ── Timer / status ──
    if (plot.crop) {
      ctx.fillStyle = ready ? '#2E7D32' : '#4E342E';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      if (ready) {
        ctx.fillText('\u{2705} Ready — \`!harvest ${i + 1}\`', x + w / 2, y + h / 2 + 42);
      } else {
        const left = clamp(plot.readyAt) - Date.now();
        ctx.fillText(`${secs(left)} left${plot.watered ? ' \u{1F4A7}' : ''}`, x + w / 2, y + h / 2 + 42);
      }
    } else {
      ctx.fillStyle = '#78909C';
      ctx.font = '13px sans-serif';
      ctx.fillText('Plant something!', x + w / 2, y + h / 2 + 42);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // ========== FOOTER STATS BAR ==========
  const fy = 370;
  const fdx = ctx.createLinearGradient(40, fy - 12, 760, fy - 12);
  fdx.addColorStop(0, 'transparent'); fdx.addColorStop(0.5, '#8BC34A'); fdx.addColorStop(1, 'transparent');
  ctx.strokeStyle = fdx; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(40, fy); ctx.lineTo(760, fy); ctx.stroke();

  ctx.fillStyle = '#3E2723';
  ctx.font = 'bold 16px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`\u{1F331} Harvested ${num(farm.totalHarvest)}`, 40, fy + 20);
  ctx.fillText(`\u{1F35D} Food ${num(farm.food)}`, 300, fy + 20);
  ctx.fillText(`\u{1F48E} Stones ${num(farm.stones)}`, 520, fy + 20);

  const buffer = await canvasKit.toBuffer(made.canvas);
  return buffer ? `data:image/png;base64,${buffer.toString('base64')}` : null;
}

/** One line per plot: the timer, or why it cannot be harvested. */
function landLine(plot) {
  if (!plot || !plot.crop) return 'plant something';
  if (Date.now() < clamp(plot.readyAt)) {
    return `${secs(plot.readyAt - Date.now())} left${plot.watered ? ' \u{1F4A7}' : ''}`;
  }
  return 'ready \u{2705}';
}

/**
 * A result card for the mine/fish/hunt loops. Different accent per loop so the
 * four are distinguishable at a glance in a busy chat.
 */
async function haulCard({ title, subtitle = '', body = '', footer = '', accent = canvasKit.theme.accent }) {
  const made = canvasKit.create(800, 400);
  if (!made) return null;
  const { ctx } = made;

  const bg = ctx.createLinearGradient(0, 0, 800, 400);
  bg.addColorStop(0, canvasKit.theme.bg1);
  bg.addColorStop(1, canvasKit.theme.bg2);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 800, 400);

  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 800, 10);

  ctx.fillStyle = canvasKit.theme.text;
  ctx.font = 'bold 42px iKonSans';
  wrap(ctx, title || 'iKON', 40, 78, 720, 48);

  ctx.fillStyle = canvasKit.theme.accent2;
  ctx.font = 'bold 26px iKonSans';
  if (subtitle) wrap(ctx, subtitle, 40, 138, 720, 32);

  ctx.fillStyle = canvasKit.theme.muted;
  ctx.font = '21px iKonSans';
  wrap(ctx, body || '', 40, subtitle ? 200 : 160, 720, 28);

  ctx.fillStyle = canvasKit.theme.gold;
  ctx.font = 'bold 18px iKonSans';
  wrap(ctx, footer || '', 40, 372, 720, 24);

  const buffer = await canvasKit.toBuffer(made.canvas);
  return buffer ? `data:image/png;base64,${buffer.toString('base64')}` : null;
}

/** Draw wrapped text. Returns the y past the last line drawn. */
function wrap(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '';
  let at = y;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, at);
      line = w;
      at += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, at);
    at += lineHeight;
  }
  return at;
}

/**
 * Send a data URL as a photo, ignoring failure. Text always goes out too.
 *
 * Two things about ws3-fca, both learned the hard way. The reply-to id is
 * sendMessage's THIRD argument: it whitelists payload properties, so putting it
 * on the payload throws "Dissallowed props" and the image never leaves the
 * process. And the attachment has to be a readable STREAM — the
 * `{ type, data: { url } }` descriptor this used to pass is rejected outright,
 * which is why the cards rendered fine locally and arrived as nothing.
 */
async function send(api, threadID, dataUrl, messageID, isGroup = undefined) {
  if (!dataUrl || !api || !threadID) return false;
  const stream = await media.attachment(dataUrl, { type: 'image' });
  if (!stream) return false;
  const replyTo = messageID === undefined || messageID === null ? null : String(messageID);
  try {
    await api.sendMessage({ attachment: stream }, threadID, replyTo, !isGroupThread(threadID, isGroup));
    return true;
  } catch {
    return false;
  }
}

// ───────────────────────────────────────────────────────────
// SMALL HELPERS
// ───────────────────────────────────────────────────────────

const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const num = (v) => Number(v || 0).toLocaleString('en-US');
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick1 = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** 95s / 4m / 2h — the timer format used on cards and in replies. */
function secs(ms) {
  const s = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Seed price: 60% of the sell price, so every crop pays a margin. */
function seedPrice(crop) {
  return Math.max(1, Math.floor(clamp(crop[3]) * 0.6));
}

/** Yield for one harvest, including the permanent prestige bonus. */
function yieldOf(farm) {
  return Math.max(1, Math.floor(rand(2, 5) * (1 + clamp(farm.prestige) * 0.1)));
}

/** Absolute time a crop finishes, 20% sooner on a watered plot. */
function readyAt(crop, watered) {
  return Date.now() + Math.floor(clamp(crop[2]) * (watered ? 0.8 : 1));
}

/** Find the plot row for a 1-based plot number, extending the land array. */
function plotAt(farm, n) {
  const i = clamp(n) - 1;
  if (i < 0 || i >= clamp(farm.plots)) return null;
  if (!Array.isArray(farm.land)) farm.land = [];
  while (farm.land.length <= i) farm.land.push({ crop: '', plantedAt: 0, readyAt: 0, watered: false });
  return farm.land[i];
}

/**
 * The shared inventory line backing a tool, or null.
 *
 * `!mineultra`/`!fishultra`/`!huntultra` keep their durability in
 * `userDoc.mine.pick.dur`, `userDoc.fish.rod.dur` and `userDoc.hunt.gun.dur`,
 * but the item also lives in the general inventory as a durable line
 * (`wooden_pick`, `basic_rod`, `pistol`…). When that line exists the two must
 * not drift: the command reads the inventory value and writes it back, so
 * `!inventory repair`/`!inventory use` cover the same tool.
 *
 * The `dur` field remains the working copy in memory and in the user document,
 * so an account with no inventory line (or Mongo asleep) behaves exactly as
 * before.
 */
async function toolLine(uid, toolId) {
  if (!uid || !toolId) return null;
  if (!mongo.isReady()) return null;
  return invService.line(uid, toolId);
}

/**
 * Read the effective durability for a tool: the shared inventory line when
 * there is one, else the local `dur`.
 *
 * @returns {Promise<number>} current durability, floored at 0
 */
async function toolDur(uid, tool) {
  const line = await toolLine(uid, tool.id);
  if (line && line.durable) return Math.max(0, Math.round(Number(line.durability) || 0));
  return clamp(tool.dur);
}

/**
 * Write a tool's durability to both places. When the inventory line exists it
 * is authoritative and the local `dur` is just a mirror.
 *
 * @returns {Promise<number>} the resulting durability
 */
async function setToolDur(uid, tool, dur) {
  const value = clamp(dur);
  tool.dur = value;
  const line = await toolLine(uid, tool.id);
  if (line && line.durable) {
    line.durability = value;
    line.broken = value <= 0;
    if (value <= 0 && !line.broken) line.durability = 0;
    await line.save();
  }
  return value;
}

/**
 * Spend one durability on a tool, preferring the shared inventory line.
 *
 * @returns {Promise<{'ok'|'broke', durability:number}>}
 */
async function spendTool(uid, tool) {
  const before = await toolDur(uid, tool);
  if (before <= 0) return { ok: 'broke', durability: 0 };
  const after = await setToolDur(uid, tool, before - 1);
  return { ok: after > 0 ? 'ok' : 'broke', durability: after };
}

/** XP needed for the next loop level. Quadratic, so level 50 is a real wall. */
function xpNeed(level) {
  return 500 + clamp(level) * 120;
}

/** Award loop XP. @returns {number} levels gained */
function gain(block, amount) {
  block.xp = clamp(block.xp) + clamp(amount);
  let ups = 0;
  while (clamp(block.xp) >= xpNeed(block.level) && clamp(block.level) < 99) {
    block.xp = clamp(block.xp) - xpNeed(block.level);
    block.level = clamp(block.level) + 1;
    ups += 1;
  }
  return ups;
}

/**
 * Look up a hunter by uid for a payout, or null.
 *
 * Returns null immediately when the database is asleep. A Mongoose query on a
 * disconnected connection buffers rather than failing, so an unguarded findOne
 * here would stall a tournament payout for ten seconds and then pay it to
 * nobody.
 */
async function payoutFor(uid) {
  if (!mongo.isReady()) return null;
  return User.findOne({ uid: String(uid) }).catch(() => null);
}

/**
 * Resolve a @tag, a typed name, or a raw uid to a User document.
 *
 * bot/target.js handles the resolution, including the offline case: the mention
 * map and the thread member list are both already on the event, so a tag still
 * works with the database asleep instead of hanging !farmsteal and !huntduel
 * for ten seconds each on a buffered Mongoose query.
 */
async function resolve(ref, event, api) {
  return userTarget.userDoc(ref, event, api);
}

/**
 * The other hunter in a steal or a duel. Refuses self-targeting, because a
 * hunter who farms themselves is not playing the game.
 * @returns {Promise<object|null>} null after already replying
 */
async function target(reply, messageID, userDoc, args, event, label) {
  if (!args[0]) {
    await reply(`❌ Usage: \`!${label} @user\``, messageID);
    return null;
  }
  const found = await resolve(args[0], event);
  if (!found) {
    await reply(`❌ Nobody called \`${args[0]}\` is registered. Tag a real hunter.`, messageID);
    return null;
  }
  if (String(found.uid) === String(userDoc.uid)) {
    await reply('🙃 That is you. Pick somebody else.', messageID);
    return null;
  }
  return found;
}

const commands = [];// ───────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────
// FARM — the slowest loop, and the one that pays in food
// ───────────────────────────────────────────────────────────

commands.push({
  name: 'farmstart',
  aliases: ['startfarm', 'getfarm'],
  category: 'farming',
  description: '🚜 Claim your farm — 3 plots, free. Start the long game',
  usage: '!farmstart',
  hint: 'Three plots and a starter kit, free. It is the long game and it starts here.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmstart', async () => {
    await react('🚜');
    const fm = s(userDoc).farm;

    // A starter kit, not a windfall: three wheat seeds, so the very first
    // command a new farmer can run is a successful plant.
    fm.seeds.wheat_seed = clamp(fm.seeds.wheat_seed) + 3;
    // Lay out the land rows up front so the farm card and !farm agree with the
    // plot count instead of rendering three empty tiles of undefined.
    while (fm.land.length < clamp(fm.plots)) {
      fm.land.push({ crop: '', plantedAt: 0, readyAt: 0, watered: false });
    }
    await save(userDoc);

    await reply(
      '🚜 **Farm claimed.**\n'
      + `\`Lv ${clamp(fm.level)}\` · \`${clamp(fm.plots)} plots\` · \u{1F33E} **3 wheat seeds**\n`
      + 'Plant with `!plant wheat 1`, sell with `!farmsell wheat 1`.\n'
      + `_Rent is ${kc(LAND_TAX)} a day — !dailyfarm covers it._`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farm',
  aliases: ['myfarm', 'f'],
  category: 'farming',
  description: '🌾 Your plots, timers and stores — with a card',
  usage: '!farm',
  hint: 'Plots, crop timers and stores, rendered as a card. Check it often — crops rot on a timer.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'farm', async () => {
    await react('🌾');
    const fm = s(userDoc).farm;

    // Build the text body with all farm info
    const plots = Array.from({ length: clamp(fm.plots) }, (_, i) => {
      const p = (Array.isArray(fm.land) ? fm.land[i] : null) || {};
      const crop = p.crop ? row(CROPS, p.crop) : null;
      if (!crop) return `${i + 1}. \`empty\``;
      const left = clamp(p.readyAt) - Date.now();
      return `${i + 1}. ${crop[4]} **${crop[1]}** — ${left > 0 ? `\`${secs(left)}\`` : '✅ ready'}`
        + `${p.watered && left > 0 ? ' \u{1F4A7}' : ''}`;
    }).join('\n');

    const seedTypes = Object.keys(fm.seeds).filter((k) => clamp(fm.seeds[k]) > 0).length;
    const bag = num(bagValue(fm.crops, CROPS, 3));
    const food = num(fm.food);
    const harvested = num(fm.totalHarvest);

    // Build farmCard with all the data we need — pass the real farm object so
    // land/crops render, plus the user's name and real Facebook avatar.
    const fbPic = await profile.picture(userDoc.uid, api);
    const card = await farmCard(fm, userDoc.name, fbPic);

    // Send single message with body + attachment
    if (card) {
      await reply({
        body: `🌾 **${userDoc.name}'s farm** — \`Lv ${clamp(fm.level)}\` · ${clamp(fm.plots)}/${MAX_PLOTS} plots\n\n${plots}\n\nStores: ${bag} · Seed types: ${seedTypes} · Food: ${food}\nHarvested: ${harvested}`,
        attachment: { type: 'image', data: { url: card } }
      }, event.messageID);
    } else {
      await reply(
        `🌾 **${userDoc.name}'s farm** — \`Lv ${clamp(fm.level)}\` · ${clamp(fm.plots)}/${MAX_PLOTS} plots\n\n${plots}\n\nStores: ${bag} · Seed types: ${seedTypes} · Food: ${food}\nHarvested: ${harvested}`,
        event.messageID,
      );
    }
  }),
});

commands.push({
  name: 'plant',
  aliases: ['sow', 'plantcrop'],
  category: 'farming',
  description: '🌱 Plant a seed in a plot — !plant wheat 1',
  usage: '!plant <crop> <plot>',
  hint: 'One seed in one plot. The plot number is the row, and it has to be a plot you own.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event, api }) => guard(reply, event.messageID, 'plant', async () => {
    await react('🌱');
    const fm = s(userDoc).farm;

    const crop = row(CROPS, String(args[0] || '').trim().toLowerCase());
    if (!crop) {
      await reply(`❌ Unknown crop. Try \`!farmshop\` for the list of ten.`, event.messageID);
      return;
    }

    const at = clamp(args[1] || 1) || 1;
    const plot = plotAt(fm, at);
    if (!plot) {
      await reply(`❌ Plot ${at} does not exist. You have ${clamp(fm.plots)}. \`!farmexpand\` buys more.`, event.messageID);
      return;
    }
    if (plot.crop) {
      const left = clamp(plot.readyAt) - Date.now();
      await reply(
        left > 0
          ? `🌾 Plot ${at} already has **${row(CROPS, plot.crop)[1]}** growing — \`${secs(left)}\` left.`
          : `🌾 Plot ${at} has **${row(CROPS, plot.crop)[1]}** ready. \`!harvest ${at}\` first.`,
        event.messageID,
      );
      return;
    }

    const seedId = `${crop[0]}_seed`;
    if (clamp(fm.seeds[seedId]) <= 0) {
      await reply(`❌ No ${crop[1]} seeds. \`!farmbuy ${seedId}\` costs ${kc(seedPrice(crop))}.`, event.messageID);
      return;
    }

    fm.seeds[seedId] = clamp(fm.seeds[seedId]) - 1;
    plot.crop = crop[0];
    plot.plantedAt = Date.now();
    // Weather, farm upgrades, an equipped farm tool and the growth multiplier
    // change the growth clock at planting time. A tool in use spends one
    // durability per planting so it cannot be used forever.
    const wx = weatherNow(fm);
    const tool = activeFarmTool(fm);
    if (tool) {
      const spent = await spendTool(userDoc.uid, { id: tool.id, dur: clamp(fm.tool.dur) });
      if (spent.ok === 'broke') {
        // Tool broke during the action; keep it usable-looking but at 0 so the
        // next action tells the player to repair. Do not roll back the seed.
        fm.tool.dur = 0;
      }
    }
    const toolMult = farmToolMult(fm);
    const growth = wx.growth * (1 + clamp(fm.upgrade) * 0.1) * toolMult.growth;
    plot.readyAt = Date.now() + Math.floor(crop[2] / growth);
    plot.watered = false;
    gain(fm, 15);
    await save(userDoc);
    await ledger(userDoc.uid, 'farm:plant', 0, clamp(userDoc.coins), { crop: crop[0], plot: at, weather: wx.id });

    await reply(
      `🌱 **${crop[4]} ${crop[1]}** planted in plot ${at}.\n`
      + `Ready in \`${secs(plot.readyAt - Date.now())}\` — \`!water ${at}\` cuts that by 20%.${tool ? `\n🔧 Tool: ${tool.label} (dur ${clamp(fm.tool.dur)}/${tool.maxDur})` : ''}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'water',
  aliases: ['waterplot', 'sprinkler'],
  category: 'farming',
  description: '💧 Water a plot for 20% faster growth',
  usage: '!water <plot>',
  hint: 'Twenty percent faster growth on a plot, and the water is free. The cheapest upgrade in the bot.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event, api }) => guard(reply, event.messageID, 'water', async () => {
    await react('💧');
    const fm = s(userDoc).farm;
    const at = clamp(args[0] || 1) || 1;
    const plot = plotAt(fm, at);
    if (!plot) {
      await reply(`❌ Plot ${at} does not exist. You have ${clamp(fm.plots)}.`, event.messageID);
      return;
    }
    if (!plot.crop) {
      await reply(`💧 Plot ${at} is empty. Nothing to water — \`!plant\` something.`, event.messageID);
      return;
    }
    if (plot.watered) {
      await reply(`💧 Plot ${at} is already watered. It is not thirsty twice.`, event.messageID);
      return;
    }

    const left = clamp(plot.readyAt) - Date.now();
    if (left <= 0) {
      await reply(`✅ Plot ${at} is ready — water will not make it any riper. \`!harvest ${at}\``, event.messageID);
      return;
    }

    plot.readyAt = Date.now() + Math.floor(left * 0.8);
    plot.watered = true;
    gain(fm, 5);
    await save(userDoc);

    await reply(`💧 Plot ${at} watered — ready in \`${secs(clamp(plot.readyAt) - Date.now())}\`.`, event.messageID);
  }),
});

commands.push({
  name: 'farmtend',
  aliases: ['waterall', 'tend'],
  category: 'farming',
  description: '🚿 Water every growing plot at once',
  usage: '!farmtend',
  hint: 'Waters every plot that has a crop growing and is not yet watered. Costs nothing, one cooldown for the whole farm.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event, api }) => guard(reply, event.messageID, 'farmtend', async () => {
    await react('🚿');
    const fm = s(userDoc).farm;

    const plots = Array.from({ length: clamp(fm.plots) }, (_, i) => i + 1);
    const watered = [];
    let totalXP = 0;

    for (const spot of plots) {
      const plot = plotAt(fm, spot);
      if (!plot || !plot.crop || plot.watered) continue;
      const left = clamp(plot.readyAt) - Date.now();
      if (left <= 0) continue;

      plot.readyAt = Date.now() + Math.floor(left * 0.8);
      plot.watered = true;
      totalXP += 5;
      watered.push(spot);
    }

    if (!watered.length) {
      await reply(`🚿 Nothing needs watering. Every plot is either empty, already watered, or ready to harvest.`, event.messageID);
      return;
    }

    gain(fm, totalXP);
    await save(userDoc);

    await reply(
      `🚿 Watered ${watered.length} plot${watered.length > 1 ? 's' : ''}: ${watered.join(', ')}.\n`
      + `Each plot's grow time cut by 20%. +${totalXP} farm XP.\n`
      + `Check with \`!farm\`.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'harvest',
  aliases: ['reap'],
  category: 'farming',
  description: '🧺 Harvest ready plots into your barn — no number does all of them',
  usage: '!harvest [plot]',
  hint: 'Picks every ready plot into the barn, or one plot if you name it. No number does all of them at once.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event, api }) => guard(reply, event.messageID, 'harvest', async () => {
    await react('🧺');
    const fm = s(userDoc).farm;
    const tournamentLine = await settleFarmTournament(userDoc, event, fm);

    // With no plot number, harvest everything ready. A grinder should not have
    // to press the same button ten times to cash in a good minute.
    const at = args[0] ? clamp(args[0]) : 0;
    if (at && !plotAt(fm, at)) {
      await reply(`❌ Plot ${at} does not exist. You have ${clamp(fm.plots)}.`, event.messageID);
      return;
    }
    const spots = at ? [at] : Array.from({ length: clamp(fm.plots) }, (_, i) => i + 1);

    const got = [];
    let total = 0;
    let first = '';
    for (const spot of spots) {
      const plot = plotAt(fm, spot);
      if (!plot || !plot.crop) continue;

      const left = clamp(plot.readyAt) - Date.now();
      if (left > 0) {
        if (at) {
          await reply(`🌾 Plot ${spot} is still growing — \`${secs(left)}\` left.`, event.messageID);
          return;
        }
        continue;
      }

      const crop = row(CROPS, plot.crop);
      if (!crop) {
        // An unknown crop id in the land array (a renamed table entry) must
        // clear the plot rather than wedge every future harvest.
        plot.crop = '';
        plot.readyAt = 0;
        continue;
      }

      // Weather, farm upgrades, an equipped farm tool and an active machine all change this harvest.
      const wx = weatherNow(fm);
      const machine = activeMachine(fm);
      const toolMult = farmToolMult(fm);
      // Fertilizers buff the whole harvest if the player has any; consuming one
      // per harvest keeps them a consumable, not a permanent upgrade.
      const fert = farmFertById((fm.fert && Object.keys(fm.fert)[0]) || '');
      let amount = yieldOf(fm) * wx.yield * (1 + clamp(fm.upgrade) * 0.15) * toolMult.yield;
      if (machine) amount *= machine.boost;
      if (fert) {
        amount *= (1 + fert.yield);
        // Consume the applied pack.
        if (fm.fert[fert.id] > 0) {
          fm.fert[fert.id] = clamp(fm.fert[fert.id]) - 1;
          if (fm.fert[fert.id] <= 0) delete fm.fert[fert.id];
        }
      }
      amount = Math.max(1, Math.round(amount));
      fm.crops[crop[0]] = clamp(fm.crops[crop[0]]) + amount;
      fm.totalHarvest = clamp(fm.totalHarvest) + amount;
      fm.food = clamp(fm.food) + amount;
      total += amount;
      if (!first) first = crop[0];
      got.push(`${crop[4]} **${crop[1]}** x${amount}`);

      plot.crop = '';
      plot.plantedAt = 0;
      plot.readyAt = 0;
      plot.watered = false;
    }

    if (!got.length) {
      await reply('🧺 Nothing is ready. `!farm` shows the timers.', event.messageID);
      return;
    }

    const ups = gain(fm, 20 + total * 5);
    scoreFarmTournament(userDoc, event, total);
    await save(userDoc);
    await ledger(userDoc.uid, 'farm:harvest', 0, clamp(userDoc.coins), { total, plots: got.length });

    await reply(
      `🧺 Harvested ${num(total)} across ${got.length} plot${got.length > 1 ? 's' : ''}:\n${got.map((g) => `· ${g}`).join('\n')}\n`
      + `Barn worth ${kc(bagValue(fm.crops, CROPS, 3))} — \`!farmsell ${first} 1\`\n`
      + `_Food ${num(fm.food)}, stones ${num(fm.stones)}._${ups ? `\n📈 **Farm level ${clamp(fm.level)}!**` : ''}`
      + `${tournamentLine ? `\n\n${tournamentLine}` : ''}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'barn',
  aliases: ['invfarm', 'storage'],
  category: 'farming',
  description: '🏚️ Everything you have stored — crops, fish, ores, meat, skins',
  usage: '!barn',
  hint: 'Everything you have stored — crops, fish, ores, meat and skins, in one list.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'barn', async () => {
    await react('🏚️');
    const st = s(userDoc);

    const total = bagValue(st.farm.crops, CROPS, 3)
      + bagValue(st.fish.catch, FISH, 2)
      + bagValue(st.mine.ores, ORES, 2)
      + bagValue(st.hunt.meat, ANIMALS, 2)
      + bagValue(st.hunt.skins, ANIMALS, 3);

    await reply(
      `🏚️ **${userDoc.name}**'s barn — ${kc(total)} of stock\n\n`
      + `🌾 **Crops**\n${bag(st.farm.crops, CROPS, 3)}\n\n`
      + `\u{1F41F} **Fish**\n${bag(st.fish.catch, FISH, 2)}\n\n`
      + `⛏️ **Ores**\n${bag(st.mine.ores, ORES, 2)}\n\n`
      + `\u{1F9AA} **Meat**\n${bag(st.hunt.meat, ANIMALS, 2, 5)}\n\n`
      + `\u{1F9B4} **Skins**\n${bag(st.hunt.skins, ANIMALS, 3, 5)}\n\n`
      + `_Food ${num(st.farm.food)} · Stones ${num(st.farm.stones)} · ${num(st.farm.stolen)} stolen_`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmsteal',
  aliases: ['stealfarm', 'croptheft'],
  category: 'farming',
  description: '🥷 Steal crops — 30% works, otherwise a 500 fine and a bad story',
  usage: '!farmsteal @user',
  hint: 'Thirty percent of the time it works. Otherwise it is a 500 fine and a bad story about you.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event, api }) => guard(reply, event.messageID, 'farmsteal', async () => {
    await react('🥷');
    const st = s(userDoc);
    const victim = await target(reply, event.messageID, userDoc, args, event, 'farmsteal');
    if (!victim) return;

    const their = s(victim).farm;
    const stocked = Object.keys(their.crops || {}).filter((k) => clamp(their.crops[k]) > 0);
    if (!stocked.length) {
      await reply(`🥷 ${victim.name} has nothing in the barn. You walked away empty-handed and kept your dignity.`, event.messageID);
      return;
    }

    // The fine is charged on failure only. A 70% failure rate that also cost a
    // fee every single time would make this command unusable, so the risk is
    // the coin, not a double charge.
    if (Math.random() < 0.3) {
      const key = pick1(stocked);
      const crop = row(CROPS, key);
      const amount = Math.max(1, Math.floor(clamp(their.crops[key]) / 2));
      their.crops[key] = clamp(their.crops[key]) - amount;
      st.farm.stolen = clamp(st.farm.stolen) + 1;
      await save(victim);

      await reply(
        `🥷 Clean getaway. You took **${num(amount)}x ${crop ? crop[4] : '\u{1F33E}'} ${crop ? crop[1] : key}** from ${victim.name}'s barn.\n`
        + `_They still have ${num(clamp(their.crops[key]))}._`,
        event.messageID,
      );
      return;
    }

    const paid = await fee(userDoc, STEAL_FINE, 'farm:stealfine');
    if (!paid.ok) {
      await reply(`🥷 Caught — and you cannot even afford the ${kc(STEAL_FINE)} fine. ${victim.name} never has to know.`, event.messageID);
      return;
    }

    await reply(
      `🥷 **Caught.** ${victim.name}'s dog knew somebody was coming.\n`
      + `Fined ${kc(STEAL_FINE)}. The crops are still theirs, unlike your dignity.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'dailyfarm',
  aliases: ['dailyharvest', 'farmdaily'],
  category: 'farming',
  description: '📅 Daily: free seeds, tool refills and 5k coins',
  usage: '!dailyfarm',
  hint: 'Free seeds, refilled tools and 5,000 coins. It is the daily, for the farm instead of the wallet.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'dailyfarm', async () => {
    await react('📅');
    const st = s(userDoc);
    const fm = st.farm;

    // A Date, not a counter, so a restart cannot hand out a second daily. The
    // mongo check mirrors the offline-mode guard used everywhere else here:
    // with no database there is no stored claim date to compare against, and
    // refusing every offline claim would be worse than allowing it.
    // No mongo guard here: dailyAt lives on the document, so it is the
    // authority whether or not the database happens to be reachable. Gating it
    // on the connection would let a hunter claim repeatedly during an outage.
    const last = fm.dailyAt ? Date.parse(fm.dailyAt) : 0;
    if (Number.isFinite(last) && last > 0 && Date.now() - last < DAILY_MS) {
      await reply(`📅 Already claimed. Back in \`${secs(DAILY_MS - (Date.now() - last))}\`.`, event.messageID);
      return;
    }

    const seeds = [];
    for (const id of ['wheat', 'corn', 'potato']) {
      fm.seeds[`${id}_seed`] = clamp(fm.seeds[`${id}_seed`]) + 5;
      const crop = row(CROPS, id);
      seeds.push(`${crop[4]} ${crop[1]} x5`);
    }

    const refilled = [];
    for (const [tool, table] of [[st.mine.pick, PICKS], [st.fish.rod, RODS], [st.hunt.gun, GUNS]]) {
      const found = gear(table, tool.id);
      if (found && clamp(tool.dur) < found.dur) {
        await setToolDur(userDoc.uid, tool, found.dur);
        refilled.push(found.label);
      }
    }

    fm.dailyAt = new Date().toISOString();
    fm.taxAt = fm.taxAt || fm.dailyAt;
    await save(userDoc);
    const got = await give(userDoc, DAILY_COINS, 'farm:daily', { source: 'dailyfarm' });

    await reply(
      '📅 **Daily farm reward**\n\n'
      + `\u{1F33D} Seeds: ${seeds.join(' · ')}\n`
      + `\u{1F6E0} Tool refills: ${refilled.length ? refilled.join(' · ') : '_nothing was worn out_'}\n`
      + `\u{1F4B0} **${kc(got)}**\n\n_Covers your ${kc(LAND_TAX)} land tax._`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmprestige',
  aliases: ['farmreset', 'prestigefarm'],
  category: 'farming',
  description: '♻️ Reset at level 50 for +10% yield forever and an evolution stone',
  usage: '!farmprestige',
  hint: 'Level 50 resets the farm for +10% yield forever, and hands back an evolution stone.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmprestige', async () => {
    await react('♻️');
    const fm = s(userDoc).farm;

    if (clamp(fm.level) < PRESTIGE_LEVEL) {
      await reply(
        `♻️ You need farm level **${PRESTIGE_LEVEL}** to reset. You are at \`${clamp(fm.level)}\`. `
        + `_\`${Math.max(0, xpNeed(fm.level) - clamp(fm.xp))} XP to the next level._`,
        event.messageID,
      );
      return;
    }
    if (clamp(userDoc.coins) < PRESTIGE_COINS) {
      await reply(`💸 **Not enough.** A reset costs ${kc(PRESTIGE_COINS)} and you have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }

    // The bonus is banked BEFORE anything is wiped, so a prestige can never
    // reduce the hunter's own multiplier.
    const next = clamp(fm.prestige) + 1;
    const stones = clamp(fm.stones) + 1;
    const totalHarvest = clamp(fm.totalHarvest);

    fm.prestige = next;
    fm.level = 1;
    fm.xp = 0;
    fm.plots = 3;
    fm.land = [];
    fm.crops = {};
    fm.seeds = {};
    fm.food = 0;
    fm.stones = stones;
    fm.totalHarvest = totalHarvest;

    await take(userDoc, PRESTIGE_COINS, 'farm:prestige', { prestige: next });
    await save(userDoc);

    await reply(
      `♻️ **Farm prestige ${next}.**\n\nLevel, plots, crops and seeds are gone — the ${num(totalHarvest)} you already harvested stays on the record.\n`
      + `Permanent yield bonus: **+${next * 10}%**\n`
      + `\u{1FAA8} Evolution stones: **${num(stones)}**\n`
      + `Paid ${kc(PRESTIGE_COINS)}.`,
      event.messageID,
    );
  }),
});// ───────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────
// MINE — stones and ore, on a pickaxe that wears out
// ───────────────────────────────────────────────────────────

commands.push({
  name: 'mineinventory',
  aliases: ['myore', 'oresinv'],
  category: 'farming',
  description: '🪨 Ore in your pack and what it is worth',
  usage: '!mineinventory',
  hint: 'The ore in your pack and what it is worth if you sold it today.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'mineinventory', async () => {
    await react('🪨');
    const st = s(userDoc);
    const pick = gear(PICKS, st.mine.pick.id);

    await reply(
      `🪨 **Ore pack** — ${kc(bagValue(st.mine.ores, ORES, 2))} unsold\n\n${bag(st.mine.ores, ORES, 2)}\n\n`
      + `Pickaxe: ${pick ? `**${pick.label}** \`${clamp(st.mine.pick.dur)}/${pick.dur}\`` : '_none — `!minebuy wooden_pick`_'}\n`
      + `Mining level \`${clamp(st.mine.level)}\` · stones banked ${num(st.farm.stones)}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minedig',
  aliases: ['deepdig', 'digdeep', 'mineshaft', 'underground'],
  category: 'farming',
  description: '🕳️ Hourly deep dig, big haul — 20% chance the cave comes down on your pickaxe',
  usage: '!minedig',
  hint: 'Once an hour, a big haul, and a 20% chance the cave comes down on your pickaxe. `!underground` and `!mineshaft` are the same action.',
  cooldown: 3600,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'minedig', async () => {
    await react('🕳️');
    const st = s(userDoc);
    const mi = st.mine;

    if (!mi.pick.id) {
      await reply('🕳️ No pickaxe. A deep dig without a tool is just falling. `!mineshop`', event.messageID);
      return;
    }
    const pick = gear(PICKS, mi.pick.id);
    if (!pick || (await toolDur(userDoc.uid, mi.pick)) <= 0) {
      await reply('🕳️ Your pickaxe is broken. `!minebuy` first — you cannot dig with a dead tool.', event.messageID);
      return;
    }

    // Ten swings of wear for an hour of commitment, and the one thing in this
    // module that can destroy a tool outright. It says so plainly below.
    const wear = 10;
    const collapsed = Math.random() < 0.2;

    const haul = [];
    let worth = 0;
    const digging = mineBoostedPick(mi, pick);
    for (let i = 0; i < 6; i += 1) {
      const ore = drawOre(digging);
      const qty = mineOreAmount(mi, rand(1, 3));
      mi.ores[ore[0]] = clamp(mi.ores[ore[0]]) + qty;
      worth += ore[2] * qty;
      if (ore[0] === 'stone') st.farm.stones = clamp(st.farm.stones) + qty;
      noteOre(mi, ore);
      if (!haul.some((h) => h.id === ore[0])) haul.push({ id: ore[0], icon: ore[4], label: ore[1], qty });
    }

    if (collapsed) {
      await scoreMiningTournament(userDoc, event, worth);
      await setToolDur(userDoc.uid, mi.pick, 0);
      await save(userDoc);
      await ledger(userDoc.uid, 'mine:harvest', 0, clamp(userDoc.coins), { dig: true, worth, collapsed: true });

      await reply(
        '🕳️ You went deep and the roof came down.\n'
        + `**${pick.label} destroyed.** The ore you did pull is still in the pack.\n`
        + `Salvage value ${kc(worth)}. \`!minebuy ${pick.id}\` for a fresh one.`,
        event.messageID,
      );
      return;
    }

    await setToolDur(userDoc.uid, mi.pick, clamp(mi.pick.dur) - wear);
    gain(mi, 150);
    await scoreMiningTournament(userDoc, event, worth);
    await save(userDoc);
    await ledger(userDoc.uid, 'mine:harvest', 0, clamp(userDoc.coins), { dig: true, worth });

    await reply(
      `🕳️ **Deep dig.** ${haul.map((h) => `${h.icon} ${h.label} x${h.qty}`).join(' · ')}\n`
      + `Worth ${kc(worth)} if you sell it. The pickaxe took ${wear} durability — \`${clamp(mi.pick.dur)}/${pick.dur}\` left.`
      + (clamp(mi.pick.dur) <= 0 ? ` — **it snapped.** \`!minebuy ${pick.id}\` or \`!inventory repair ${pick.id}\`.` : ''),
      event.messageID,
    );
  }),
});// ───────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────
// FISH — the reliable coin floor
// ───────────────────────────────────────────────────────────

commands.push({
  name: 'fishstart',
  aliases: ['startfish', 'getrod'],
  category: 'farming',
  description: '🎣 Get your first rod — free. The friendliest grind in the bot',
  usage: '!fishstart',
  hint: 'Your first rod, free. The friendliest grind in the bot and the one nobody complains about.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishstart', async () => {
    await react('🎣');
    const fi = s(userDoc).fish;

    if (fi.rod.id) {
      const rod = gear(RODS, fi.rod.id);
      await reply(
        `🎣 You already fish with the **${rod ? rod.label : 'old rod'}** — \`${clamp(fi.rod.dur)}/${rod ? rod.dur : 0}\`.\n`
        + 'Cast with `!fishing`.',
        event.messageID,
      );
      return;
    }

    const rod = RODS[0];
    fi.rod = { id: rod[0], dur: rod[3] };
    // The free starter rod is the same durable item the inventory knows, so it
    // starts at full durability in both places.
    await setToolDur(userDoc.uid, fi.rod, rod[3]);
    await save(userDoc);

    await reply(
      `🎣 **Fishing licence issued** — the ${rod[1]}, free, \`${rod[3]} durability\`.\n`
      + 'Cast with `!fishing`. The rod banks 30% of each catch on the spot and you keep the fish.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishinventory',
  aliases: ['fishinv', 'cooler'],
  category: 'farming',
  description: '🐟 The cooler — every fish and what it is worth',
  usage: '!fishinventory',
  hint: 'The cooler: every fish you have and what it is worth.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishinventory', async () => {
    await react('🐟');
    const st = s(userDoc);
    const rod = gear(RODS, st.fish.rod.id);

    await reply(
      `🐟 **Cooler** — ${kc(bagValue(st.fish.catch, FISH, 2))} unsold\n\n${bag(st.fish.catch, FISH, 2)}\n\n`
      + `Rod: ${rod ? `**${rod.label}** \`${clamp(st.fish.rod.dur)}/${rod.dur}\`` : '_none — `!fishstart`_'}\n`
      + `Fishing level \`${clamp(st.fish.level)}\``,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishtournament',
  aliases: ['fishtourney', 'tournamentfish', 'fishcompete', 'fishingcontest'],
  category: 'farming',
  description: '🏆 GC tournament — 10k to whoever lands the rarest fish before the clock runs out',
  usage: '!fishtournament',
  hint: 'Ten thousand to whoever lands the rarest fish before the clock runs out.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishtournament', async () => {
    await react('🏆');
    const st = s(userDoc);

    if (!event.isGroup) {
      await reply('🏆 Tournaments are a group-chat event. Take this somewhere with witnesses.', event.messageID);
      return;
    }
    if (!st.fish.rod.id) {
      await reply('🎣 You need a rod before you can fish in a tournament. `!fishstart` is free.', event.messageID);
      return;
    }

    // Empty uid makes the key thread-scoped, so two groups can run tournaments
    // at the same time without sharing a pot.
    const board = cache.getPendingGame('fishtournament', event.threadID, '');
    if (board && Date.now() < board.expires) {
      const entries = Array.isArray(board.entries) ? board.entries : [];
      const lines = await Promise.all(entries.map(async (e) => {
        const doc = await payoutFor(e.uid);
        return `${doc ? doc.name : e.uid}: ${e.skin || ''} **${e.label}**`;
      }));

      await reply(
        `🏆 A tournament is already running here — \`${secs(board.expires - Date.now())}\` left.\n\n`
        + `${lines.length ? lines.join('\n') : '_nobody has landed anything yet_'}\n\n`
        + '_Cast with `!fishing`._ The pot pays when the clock runs out.',
        event.messageID,
      );
      return;
    }

    cache.putPendingGame('fishtournament', event.threadID, '', { entries: [], pot: TOURNAMENT_POT });
    await reply(
      '🏆 **Fishing tournament open.**\n'
      + '\u{1F41F} Cast with `!fishing` — your best catch counts.\n'
      + `\u{1FA99} Pot: **${kc(TOURNAMENT_POT)}**\n\n`
      + '_No entry fee. The rarest fish when the clock runs out takes it._',
      event.messageID,
    );
  }),
});

/**
 * Count a cast toward this group's tournament, if one is running.
 *
 * Called from the fishing command, so the tournament cannot be won by shouting
 * in the chat — only by actually holding a rod and casting.
 */
async function tournamentCatch(userDoc, event, fish) {
  if (!event.isGroup || !mongo.isReady()) return;
  const board = cache.getPendingGame('fishtournament', event.threadID, '');
  if (!board || Date.now() >= board.expires) return;

  const entries = Array.isArray(board.entries) ? board.entries : [];
  const tier = rarityOf(FISH, fish[0]);
  const mine = entries.find((e) => e.uid === String(userDoc.uid));

  if (mine) {
    // Best catch wins, so a later sardine never downgrades a megalodon.
    if (tier <= mine.tier) return;
    mine.tier = tier;
    mine.label = fish[1];
    mine.skin = fish[4];
  } else {
    entries.push({ uid: String(userDoc.uid), tier, label: fish[1], skin: fish[4] });
  }
  cache.putPendingGame('fishtournament', event.threadID, '', { entries, pot: board.pot });
}

/**
 * Pay out an expired tournament, if this cast is the one that ends it.
 *
 * Settled lazily on the next cast rather than by a timer: nothing in this
 * module runs a background job, and a pot nobody ever claims is worse than one
 * paid a minute late. Returns null unless the pot actually changed hands, so
 * the fishing reply stays quiet in the normal case.
 *
 * @returns {Promise<string|null>} a line to append, or null
 */
async function settleTournament(userDoc, event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  const board = cache.getPendingGame('fishtournament', event.threadID, '');
  if (!board || Date.now() < board.expires) return null;

  const entries = (Array.isArray(board.entries) ? board.entries : [])
    .filter((e) => e && Number.isFinite(e.tier) && e.tier >= 0);
  cache.takePendingGame('fishtournament', event.threadID, '');

  if (!entries.length) {
    return `\u{1F3C6} _The tournament closed with no catches. The ${kc(TOURNAMENT_POT)} pot stays put._`;
  }

  entries.sort((a, b) => b.tier - a.tier);
  const win = entries[0];
  const won = await payoutFor(win.uid);
  if (!won) return '\u{1F3C6} _The winner left iKON before the pot could be paid._';

  const pot = clamp(board.pot) || TOURNAMENT_POT;
  await give(won, pot, 'fish:tournament', { label: win.label });

  const ties = entries.filter((e) => e.tier === win.tier && e.uid !== win.uid).length;
  return `\u{1F3C6} **Tournament over!** ${won.name} takes ${kc(pot)} for ${win.skin || ''} **${win.label}**.`
    + `${ties ? ` (${ties} tied.)` : ''}`;
}// ───────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────
// HUNT — meat, skins, and a 1k hospital bill for a bad shot
// ───────────────────────────────────────────────────────────

const HUNT_TOURNAMENT_POT = 100000;

/** The live hunting board for this group, or null outside a group. */
function huntTournamentBoard(event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  return cache.getPendingGame('hunttournament', event.threadID, '');
}

/** Add a catch's value to the live group score. */
async function scoreHuntTournament(userDoc, event, worth) {
  const board = huntTournamentBoard(event);
  if (!board || board.settled || !board.endsAt || Date.now() >= board.endsAt) return;
  board.scores = board.scores && typeof board.scores === 'object' ? board.scores : {};
  const key = String(userDoc.uid);
  board.scores[key] = clamp(board.scores[key]) + Math.round(worth);
  cache.putPendingGame('hunttournament', event.threadID, '', board);
}

/** Pay an expired hunting tournament lazily, on the next command in the group. */
async function settleHuntTournament(userDoc, event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  const board = huntTournamentBoard(event);
  if (!board || !board.endsAt || Date.now() < board.endsAt || board.settled) return null;

  cache.takePendingGame('hunttournament', event.threadID, '');
  const entries = Object.entries(board.scores || {})
    .map(([uid, score]) => ({ uid, score: clamp(score) }))
    .filter((e) => e.score > 0);

  if (!entries.length) return '🏆 _The hunting tournament closed with no kills. The pot stays put._';

  entries.sort((a, b) => b.score - a.score);
  const top = entries[0].score;
  const winners = entries.filter((e) => e.score === top);
  const pot = clamp(board.pot) || HUNT_TOURNAMENT_POT;
  const share = Math.floor(pot / winners.length);
  const names = [];
  for (const w of winners) {
    const doc = await payoutFor(w.uid);
    if (doc) {
      await give(doc, share, 'hunt:tournament', { score: top });
      names.push(doc.name);
    }
  }
  const remainder = pot - share * winners.length;
  if (remainder > 0 && winners.length) {
    const winnerDoc = await payoutFor(winners[0].uid);
    if (winnerDoc) await give(winnerDoc, remainder, 'hunt:tournament', { remainder: true });
  }
  return `🏆 **Hunting tournament over!** ${names.join(' and ')} ${names.length === 1 ? 'takes' : 'take'} ${kc(pot)} for ${num(top)} in value.`
    + `${winners.length > 1 ? ` (${winners.length}-way split.)` : ''}`;
}

commands.push({
  name: 'huntstart',
  aliases: ['starthunt', 'getlicense'],
  category: 'farming',
  description: '🎫 Hunting licence — 1k. The most expensive way to shoot a squirrel',
  usage: '!huntstart',
  hint: 'A hunting licence for a thousand. The most expensive way to shoot a squirrel.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntstart', async () => {
    await react('🎫');
    const hu = s(userDoc).hunt;

    if (hu.licensed) {
      await reply(`🎫 You already hold a licence — ${num(clamp(hu.kills))} kills on it. \`!huntshop\` for a gun.`, event.messageID);
      return;
    }

    const paid = await fee(userDoc, HUNT_LICENSE, 'hunt:licence');
    if (!paid.ok) {
      await reply(`${paid.reason}\n_A licence costs ${kc(HUNT_LICENSE)}. You will also need a gun: \`!huntshop\`._`, event.messageID);
      return;
    }

    hu.licensed = true;
    await save(userDoc);

    await reply(
      `🎫 **Licensed** for ${kc(HUNT_LICENSE)}.\n`
      + `A licence is not a gun — \`!huntshop\` starts at ${kc(GUNS[0][2])}.\n`
      + '_Skins are pure flex. Nobody needs an iKon Titanbeast pelt._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntshop',
  aliases: ['armshop', 'huntstore'],
  category: 'farming',
  description: '🔫 Guns — the most expensive toys in the bot',
  usage: '!huntshop',
  hint: 'The guns. The most expensive toys in the bot, and they do not shoot any better than a bow.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntshop', async () => {
    await react('🔫');
    const st = s(userDoc);
    const held = gear(GUNS, st.hunt.gun.id);

    const lines = GUNS.map((g) => {
      const owned = held && held.id === g[0];
      return `${owned ? '✅' : '\u{1F52B}'} **${g[1]}** \`${g[0]}\` ${kc(g[2])} · ${g[3]} durability`
        + `${owned ? ` _dur \u{1F50B}${clamp(st.hunt.gun.dur)}/${g[3]}_` : ''}`;
    }).join('\n');

    await reply(
      `🔫 **Gun shop** — you have ${kc(userDoc.coins)}\n`
      + `${st.hunt.licensed ? '✅ Licence held' : `❌ No licence — \`!huntstart\` ${kc(HUNT_LICENSE)}`}\n\n${lines}\n\n`
      + `_Buy with \`!huntbuy ${GUNS[0][0]}\`. Bigger guns weight the big game more often._\n`
      + `_Every fourth shot ends in a ${kc(HOSPITAL)} hospital bill._`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntbuy',
  aliases: ['buyguns', 'buygun'],
  category: 'farming',
  description: '🔫 Buy or replace a gun — !huntbuy rifle',
  usage: '!huntbuy <gun>',
  hint: 'Buys or replaces your gun. `!huntbuy rifle` is where most people start.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'huntbuy', async () => {
    await react('🔫');
    const st = s(userDoc);
    const want = gearById(GUNS, args[0], ['gun']);

    if (!want) {
      await reply('❌ Unknown gun. `!huntshop` lists all four.', event.messageID);
      return;
    }
    if (!st.hunt.licensed) {
      await reply(`🎫 A licence comes first — \`!huntstart\`, ${kc(HUNT_LICENSE)}. The seller will wait.`, event.messageID);
      return;
    }

    const held = gear(GUNS, st.hunt.gun.id);
    // Same rule as minebuy: 0 durability is not ownership.
    if (held && held.id === want.id && clamp(st.hunt.gun.dur) > 0) {
      await reply(
        `🔫 You already own the ${want.label}, \`${clamp(st.hunt.gun.dur)}/${held.dur}\` durability.\n`
        + `_A replacement is ${kc(want.price)}. !dailyfarm repairs yours free._`,
        event.messageID,
      );
      return;
    }
    if (held && want.tier < held.tier) {
      await reply(
        `🔫 You have the **${held.label}**. The ${want.label} would be a downgrade, so nothing was charged.`,
        event.messageID,
      );
      return;
    }

    const paid = await fee(userDoc, want.price, 'hunt:buy');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    st.hunt.gun = { id: want.id, dur: want.dur };
    await save(userDoc);

    await reply(`🔫 Bought the **${want.label}** for ${kc(want.price)}. Durability: \`${want.dur}/${want.dur}\`. Bigger guns weight the big game more often.\nTake it out: \`!hunting\`.`, event.messageID);
  }),
});

commands.push({
  name: 'huntsell',
  aliases: ['sellmeat', 'huntmarket'],
  category: 'farming',
  description: '💵 Sell meat and skins — !huntsell bear 1',
  usage: '!huntsell <animal> [qty]',
  hint: 'Sells meat and skins. Leave the quantity off and it sells everything on the rack.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'huntsell', async () => {
    await react('💵');
    const st = s(userDoc);

    const animal = row(ANIMALS, String(args[0] || '').trim().toLowerCase());
    if (!animal) {
      await reply('❌ Unknown animal. `!huntinventory` shows the rack.', event.messageID);
      return;
    }

    const haveMeat = clamp(st.hunt.meat[animal[0]]);
    const haveSkin = clamp(st.hunt.skins[animal[0]]);
    if (haveMeat <= 0 && haveSkin <= 0) {
      await reply(`📦 No ${animal[1]} on the rack.`, event.messageID);
      return;
    }

    // Meat and skin sell together: nobody keeps a rack of split pelts on
    // purpose, so the meaningful choice is the quantity, not the split.
    const qty = args[1] ? Math.min(clamp(args[1]), Math.max(haveMeat, haveSkin)) : Math.max(haveMeat, haveSkin);
    const meatQty = Math.min(haveMeat, qty);
    const skinQty = Math.min(haveSkin, qty);
    const worth = animal[2] * meatQty + animal[3] * skinQty;

    st.hunt.meat[animal[0]] = haveMeat - meatQty;
    st.hunt.skins[animal[0]] = haveSkin - skinQty;
    await save(userDoc);
    const got = await give(userDoc, worth, 'hunt:sell', { animal: animal[0], meatQty, skinQty });

    await reply(
      `💵 Sold **${num(meatQty)}x \u{1F9AA} meat** and **${num(skinQty)}x \u{1F9B4} skin** `
      + `from the ${animal[5]} ${animal[1]} for ${kc(got)}.\nBalance ${kc(userDoc.coins)}.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntinventory',
  aliases: ['huntinv', 'rack'],
  category: 'farming',
  description: '🥩 Meat and skins on the rack, with your licence standing',
  usage: '!huntinventory',
  hint: 'Meat and skins on the rack, and whether your licence is still standing.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntinventory', async () => {
    await react('🥩');
    const hu = s(userDoc).hunt;
    const gun = gear(GUNS, hu.gun.id);
    const worth = bagValue(hu.meat, ANIMALS, 2) + bagValue(hu.skins, ANIMALS, 3);
    const best = row(ANIMALS, hu.rarest);
    const bestDex = row(ANIMALS, hu.bestAnimal);
    const track = hu.track && hu.track.id ? hu.track : null;
    const trackLive = track && Number.isFinite(Date.parse(track.expiresAt)) && Date.parse(track.expiresAt) > Date.now();
    const comp = hu.companion && hu.companion.id ? companionById(hu.companion.id) : null;
    const fedComp = !!(hu.companion && hu.companion.fedUntil && Date.now() < Date.parse(hu.companion.fedUntil));
    const trapDef = hu.trap && hu.trap.id ? trapById(hu.trap.id) : null;
    const crafted = Object.values(hu.crafts).filter((q) => clamp(q) > 0).reduce((a, q) => a + clamp(q), 0);

    await reply(
      `🥩 **Hunting rack** — ${kc(worth)} unsold\n\n\u{1F9AA} **Meat**\n${bag(hu.meat, ANIMALS, 2, 5)}\n\n`
      + `\u{1F9B4} **Skins**\n${bag(hu.skins, ANIMALS, 3, 5)}\n\n`
      + `${hu.licensed ? '✅ Licensed' : `❌ No licence — \`!huntstart\` ${kc(HUNT_LICENSE)}`} · ${permitLine(hu)}`
      + `${gun ? ` · **${gun.label}** \`${clamp(hu.gun.dur)}/${gun.dur}\`` : ' · _no gun_'}\n`
      + `Kills ${num(clamp(hu.kills))} · hunting level \`${clamp(hu.level)}\`\n`
      + `Dex ${num(hu.dex.length)}/20 · best ${bestDex ? `${bestDex[1]}` : '—'} · bosses ${num(hu.bosses)}\n`
      + `Track: ${trackLive ? `${row(ANIMALS, track.id)?.[1] || track.id} (live)` : '_none_'}\n`
      + `Trap: ${trapDef ? `${trapDef.emoji} ${trapDef.label} \`${clamp(hu.trap.dur)}/3 uses\`` : '_none_'}\n`
      + `Companion: ${comp ? `${comp.emoji} ${comp.label} lvl ${clamp(hu.companion.level)}${fedComp ? ' (fed)' : ''}` : '_none_'}\n`
      + `Crafts: ${num(crafted)} · rarest ${best ? best[1] : '—'}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntduel',
  aliases: ['duelhunt', 'huntversus'],
  category: 'farming',
  description: '🏹 Duel — 3 hunts each, whoever lands the rarest animal takes the pot',
  usage: '!huntduel @user',
  hint: 'Three hunts each, and the rarest animal takes the pot.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'huntduel', async () => {
    await react('🏹');
    const st = s(userDoc);
    const me = st.hunt;

    if (!me.licensed) {
      await reply('🎫 You need a licence and a gun before you can duel anybody. `!huntstart`, then `!huntshop`.', event.messageID);
      return;
    }

    // One duel per thread, keyed on the empty uid. A board keyed on the
    // challenger's uid would be invisible to whoever accepts it, and two boards
    // would let one hunter open a duel and forget about it.
    const open = cache.getPendingGame('huntduel', event.threadID, '');

    // Step 1: open a duel by challenging somebody.
    if (!open) {
      const rival = await target(reply, event.messageID, userDoc, args, event, 'huntduel');
      if (!rival) return;
      const them = s(rival).hunt;
      if (!them.licensed) {
        await reply(`🎫 ${rival.name} has no licence. Rematch when they have one.`, event.messageID);
        return;
      }

      const paid = await fee(userDoc, DUEL_ENTRY, 'hunt:duelentry');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      // putPendingGame, not setPendingGame: challenging somebody while a stale
      // board is still open must not be silently refused.
      cache.putPendingGame('huntduel', event.threadID, '', {
        pot: DUEL_ENTRY,
        hunts: DUEL_HUNTS,
        a: {
          uid: String(userDoc.uid),
          name: userDoc.name,
          tier: rarityOf(ANIMALS, me.rarest),
          label: me.rarest ? row(ANIMALS, me.rarest)[1] : '',
          hits: 0,
        },
        b: {
          uid: String(rival.uid),
          name: rival.name,
          tier: rarityOf(ANIMALS, them.rarest),
          label: them.rarest ? row(ANIMALS, them.rarest)[1] : '',
          hits: 0,
        },
      });

      await reply(
        `🏹 **Duel opened against ${rival.name}.** Entry ${kc(DUEL_ENTRY)} each — pot ${kc(DUEL_ENTRY * 2)}.\n`
        + `Both of you take **${DUEL_HUNTS} hunts** with \`!hunting\`. Rarest animal wins.\n`
        + `_${rival.name} accepts with \`!huntduel @you\`._ Expires in 2 minutes.`,
        event.messageID,
      );
      return;
    }

    // Step 2: accept somebody's challenge.
    if (open.a.uid === String(userDoc.uid)) {
      await reply('🏹 That is your own duel — wait for somebody to accept it.', event.messageID);
      return;
    }
    if (open.b.uid === String(userDoc.uid)) {
      await reply(`🏹 You are already challenged by ${open.a.name}. Take your ${DUEL_HUNTS} hunts with \`!hunting\`.`, event.messageID);
      return;
    }
    if (!me.gun.id || clamp(me.gun.dur) <= 0) {
      await reply(`🔫 You accepted, but you have no working gun. Nothing was charged — \`!huntbuy pistol\` first.`, event.messageID);
      return;
    }

    const paid = await fee(userDoc, DUEL_ENTRY, 'hunt:duelentry');
    if (!paid.ok) {
      await reply(`${paid.reason}\n_The pot is ${kc(DUEL_ENTRY * 2)} and ${open.a.name} is waiting._`, event.messageID);
      return;
    }

    open.b.uid = String(userDoc.uid);
    open.b.name = userDoc.name;
    open.b.tier = rarityOf(ANIMALS, me.rarest);
    open.b.label = me.rarest ? row(ANIMALS, me.rarest)[1] : '';
    open.b.hits = 0;
    cache.putPendingGame('huntduel', event.threadID, '', open);

    await reply(
      `🏹 **Duel accepted.** ${open.a.name} vs ${userDoc.name} — pot ${kc(DUEL_ENTRY * 2)}.\n`
      + `${open.a.name}'s best: ${open.a.label || '_nothing yet_'}\n`
      + `Yours: ${open.b.label || '_nothing yet_'}\n\n`
      + `_Take ${DUEL_HUNTS} hunts each with \`!hunting\`._`,
      event.messageID,
    );
  }),
});

/**
 * Count a hunt toward this hunter's open duel and settle it once both sides
 * have taken their three.
 *
 * Same lazy settlement as the fishing tournament: the shot on the deadline
 * finishes the duel, rather than a background timer nobody owns.
 *
 * @returns {Promise<string|null>} a line to append to the hunt reply, or null
 */
async function duelCatch(userDoc, event, animal) {
  if (!event.isGroup) return null;
  const duel = cache.getPendingGame('huntduel', event.threadID, '');
  if (!duel) return null;

  const key = String(userDoc.uid);
  const mine = duel.a.uid === key ? duel.a : duel.b.uid === key ? duel.b : null;
  if (!mine) return null;
  const other = mine === duel.a ? duel.b : duel.a;
  const tier = rarityOf(ANIMALS, animal[0]);

  mine.hits += 1;
  if (tier > mine.tier) {
    mine.tier = tier;
    mine.label = animal[1];
  }

  if (mine.hits < DUEL_HUNTS || other.hits < DUEL_HUNTS) {
    cache.putPendingGame('huntduel', event.threadID, '', duel);
    return `🏹 _Duel: you ${mine.hits}/${DUEL_HUNTS}, ${other.name} ${other.hits}/${DUEL_HUNTS}. Best so far: ${mine.label || '—'}._`;
  }

  cache.takePendingGame('huntduel', event.threadID, '');
  const pot = clamp(duel.pot) * 2;

  if (mine.tier === other.tier) {
    // A tie refunds rather than picking a winner by coin flip: this is a flex
    // contest, and settling it arbitrarily leaves both players cheated.
    const half = Math.floor(pot / 2);
    await give(userDoc, half, 'hunt:duelrefund', { reason: 'draw' });
    const otherDoc = await payoutFor(other.uid);
    if (otherDoc) await give(otherDoc, pot - half, 'hunt:duelrefund', { reason: 'draw' });
    return `\u{1F3C6} **Duel drawn** — you and ${other.name} matched at **${mine.label}**. Both refunded.`;
  }

  const iWon = mine.tier > other.tier;
  const won = iWon ? mine : other;
  const loser = iWon ? other : mine;
  const winnerDoc = await payoutFor(won.uid);
  if (!winnerDoc) return '\u{1F3C6} _The winner left before the pot could be paid._';
  await give(winnerDoc, pot, 'hunt:duelwin', { label: won.label });

  return iWon
    ? `\u{1F3C6} **You win ${kc(pot)}** for the **${won.label}** — beating ${other.name}'s ${loser.label}.`
    : `\u{1F3C6} ${other.name} wins ${kc(pot)} for the **${won.label}**. Your best was ${loser.label}.`;
}

// ───────────────────────────────────────────────────────────
// WILD POKEMON
//
// The bot rolls once a minute (bot/pokemon.js) and, 8 rolls in 100, drops one
// wild pokemon into every group chat it is in. The first person to run `.catch`
// banks it. The spawn state is global.pokemonSpawns, not here — this is only the
// two commands that read it.
// ───────────────────────────────────────────────────────────

/** The pokemon block, backfilled. Callers mutate and save. */
function pokeOf(doc) {
  if (!doc.pokemon || typeof doc.pokemon !== 'object') doc.pokemon = {};
  if (!Array.isArray(doc.pokemon.caught)) doc.pokemon.caught = [];
  if (!Number.isFinite(doc.pokemon.count)) doc.pokemon.count = 0;
  if (!Number.isFinite(doc.pokemon.bestPower)) doc.pokemon.bestPower = 0;
  return doc.pokemon;
}

  // ───────────────────────────────────────────────────────────
  // THE KITCHEN
  // ───────────────────────────────────────────────────────────

  /**
   * What a part is worth and where it sits.
   *
   * The four stores all keep their stock in a different shape, so the recipe
   * book has to name the bucket as well as the item. Without this a recipe
   * would have to know about the farm, the mine, the cooler and the larder,
   * and every new store would mean every recipe rewritten.
   *
   * @param {string} kind crop|fish|ore|meat|skin
   * @param {string} id the item id
   * @returns {{label:string,price:number,icon:string,bucket:string}|null}
   */
  function partInfo(kind, id) {
    if (kind === 'crop') {
      const r = row(CROPS, id);
      return r ? { label: r[1], price: r[3], icon: r[4], bucket: 'crop' } : null;
    }
    if (kind === 'fish') {
      const r = row(FISH, id);
      return r ? { label: r[1], price: r[2], icon: r[4], bucket: 'fish' } : null;
    }
    if (kind === 'ore') {
      const r = row(ORES, id);
      return r ? { label: r[1], price: r[2], icon: r[4], bucket: 'ore' } : null;
    }
    if (kind === 'meat') {
      const r = row(ANIMALS, id);
      return r ? { label: r[1], price: r[2], icon: r[5], bucket: 'meat' } : null;
    }
    if (kind === 'skin') {
      const r = row(ANIMALS, id);
      return r ? { label: `${r[1]} Hide`, price: r[3], icon: r[5], bucket: 'skin' } : null;
    }
    return null;
  }

  /** The store a part is sitting in. */
  function bucketOf(userDoc, kind) {
    const st = s(userDoc);
    if (kind === 'crop') return st.farm.crops;
    if (kind === 'fish') return st.fish.catch;
    if (kind === 'ore') return st.mine.ores;
    if (kind === 'meat') return st.hunt.meat;
    if (kind === 'skin') return st.hunt.skins;
    return null;
  }

  /**
   * The recipe book.
   *
   * Every recipe turns raw goods into something worth more than the sum of
   * its parts, and the premium is the same 35% on all of them: cooking is a
   * skill, not a loophole. The parts are consumed and the dish is sold on the
   * spot, so nothing has to be stored and nothing can be sold twice.
   */
  const RECIPES = [
    { id: 'bread', name: 'Bread Loaf', icon: '🍞', parts: [['crop', 'wheat', 3]] },
    { id: 'stew', name: 'Farm Stew', icon: '🍲', parts: [['crop', 'wheat', 2], ['crop', 'potato', 1]] },
    { id: 'cider', name: 'Sweet Cider', icon: '🍺', parts: [['crop', 'sugarcane', 3]] },
    { id: 'pie', name: 'Fish Pie', icon: '🥧', parts: [['fish', 'sardine', 2], ['crop', 'wheat', 1]] },
    { id: 'skewer', name: 'Fish Skewer', icon: '🍢', parts: [['fish', 'bass', 1], ['crop', 'pepper', 1]] },
    { id: 'roast', name: 'Roast Dinner', icon: '🍗', parts: [['meat', 'rabbit', 1], ['crop', 'potato', 1], ['crop', 'carrot', 1]] },
    { id: 'hunterstew', name: "Hunter's Stew", icon: '🥘', parts: [['meat', 'boar', 1], ['crop', 'onion', 1], ['crop', 'corn', 1]] },
    { id: 'ingot', name: 'Iron Ingot', icon: '🧱', parts: [['ore', 'iron', 2], ['ore', 'coal', 1]] },
    { id: 'goldbar', name: 'Gold Bar', icon: '🥇', parts: [['ore', 'gold', 3], ['ore', 'coal', 1]] },
    { id: 'gemcut', name: 'Cut Gem', icon: '💎', parts: [['ore', 'diamond', 1], ['ore', 'silver', 2]] },
  ];

  /** What a dish sells for. Always 35% more than its parts. */
  function dishPrice(recipe) {
    let sum = 0;
    for (const [kind, id, qty] of recipe.parts) {
      const info = partInfo(kind, id);
      if (!info) return 0;
      sum += info.price * qty;
    }
    return Math.floor(sum * 1.35);
  }

  commands.push({
    name: 'recipe',
    aliases: ['cook', 'kitchen', 'recipes'],
    category: 'farming',
    description: '🍳 Cook what you grow into something worth more — `!recipe stew`',
    usage: '!recipe [dish]',
    hint: 'No argument opens the book. Cooking consumes the parts and sells the dish on the spot, at 35% over the raw value.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'recipe', async () => {
      await react('🍳');
      const want = String(args[0] || '').trim().toLowerCase();
      const st = s(userDoc);

      if (!want) {
        const lines = RECIPES.map((r) => {
          const parts = r.parts
            .map(([kind, id, qty]) => {
              const info = partInfo(kind, id);
              return info ? `${qty}× ${info.label}` : `${qty}× ${id}`;
            })
            .join(' + ');
          return `${r.icon} **${r.name}** — ${parts} → ${kc(dishPrice(r))}`;
        });
        await reply(
          `🍳 **THE RECIPE BOOK**\n`
          + '· · · · · · ·\n'
          + `${lines.join('\n')}\n`
          + '📖 `!recipe <dish>` to cook one. You need the parts in the barn, the cooler, the pack or the larder.',
          event.messageID,
        );
        return;
      }

      const recipe = RECIPES.find((r) => r.id === want || r.name.toLowerCase() === want);
      if (!recipe) {
        await reply(
          `❌ No recipe called \`${want}\`.\n`
          + '· · · · · · ·\n'
          + `📖 \`!recipe\` opens the book: ${RECIPES.map((r) => r.id).join(', ')}.`,
          event.messageID,
        );
        return;
      }

      // Everything is checked before anything is consumed, so a recipe you
      // cannot finish costs you nothing.
      const missing = [];
      for (const [kind, id, qty] of recipe.parts) {
        const info = partInfo(kind, id);
        const bucket = bucketOf(userDoc, kind);
        if (!info || !bucket) continue;
        const have = clamp(bucket[id]);
        if (have < qty) missing.push(`${qty - have} more ${info.label}`);
      }
      if (missing.length) {
        await reply(
          `🍳 You are short: ${missing.join(', ')}.\n`
          + '· · · · · · ·\n'
          + '📖 `!barn` shows what you are holding.',
          event.messageID,
        );
        return;
      }

      for (const [kind, id, qty] of recipe.parts) {
        const bucket = bucketOf(userDoc, kind);
        if (!bucket) continue;
        bucket[id] = clamp(bucket[id]) - qty;
      }
      await save(userDoc);

      const paid = await give(userDoc, dishPrice(recipe), 'farm:cook', { recipe: recipe.id });
      const ups = gain(st.farm, 20);

      await reply(
        `🍳 **${recipe.icon} ${recipe.name.toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `📦 ${recipe.parts.map(([kind, id, qty]) => {
          const info = partInfo(kind, id);
          return `${qty}× ${info ? info.label : id}`;
        }).join(' + ')}\n`
        + `💰 Sold for ${kc(paid)}\n`
        + `⭐ Farm XP +20${ups ? ` — **level ${st.farm.level}**` : ''}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '📖 The kitchen smells better than the barn does.',
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
  // THE ALMANAC
  // ───────────────────────────────────────────────────────────

  commands.push({
    name: 'almanac',
    aliases: ['sowguide', 'whattoplant', 'farmguide'],
    category: 'farming',
    description: '📖 What to plant right now — profit per hour for every crop',
    usage: '!almanac',
    hint: 'The yield is two to five, so the figure is the middle of the range. The top of the list is the fastest money on the farm.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'almanac', async () => {
      await react('📖');
      const fm = s(userDoc).farm;
      const now = new Date();
      const month = now.getUTCMonth() + 1;
      const seasons = [
        { name: 'Winter', months: [12, 1, 2], emoji: '❄️' },
        { name: 'Spring', months: [3, 4, 5], emoji: '🌱' },
        { name: 'Summer', months: [6, 7, 8], emoji: '☀️' },
        { name: 'Autumn', months: [9, 10, 11], emoji: '🍂' },
      ];
      const season = seasons.find((s) => s.months.includes(month)) || seasons[0];

      // Yield is 2 to 5, so the middle of the range is the honest figure.
      const rows = CROPS.map((c) => {
        const seed = seedPrice(c);
        const hours = c[2] / 3600000;
        const profit = (3.5 * c[3]) - seed;
        return { c, seed, hours, profit, perHour: hours > 0 ? profit / hours : 0 };
      }).sort((a, b) => b.perHour - a.perHour);

      const lines = rows.slice(0, 10).map((r) => (
        `${r.c[4]} **${r.c[1]}** — seed ${kc(r.seed)} · ${secs(r.c[2])} · profit ${kc(Math.round(r.profit))} · **${kc(Math.round(r.perHour))}/hr**`
      ));

      await reply(
        `📖 **THE ALMANAC** — ${season.emoji} ${season.name}\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `🌱 Farm level ${num(fm.level)} · ${num(clamp(fm.plots))} plots · +${num(clamp(fm.prestige) * 10)}% yield\n`
        + '📖 Profit per hour assumes a yield of 3.5 and no watering. Watering makes it 20% faster.\n'
        + '📖 `!farmshop` lists the seeds, `!plant` puts one in the ground.',
        event.messageID,
      );
    }),
  });
commands.push({
    name: 'farmtournament',
    aliases: ['farmtour', 'farmcompetition', 'farmcontest'],
    category: 'farming',
    description: '🏆 Farming tournament — score harvests before the clock runs out',
    usage: '!farmtournament',
    hint: 'A group tournament with a real pot. Open it, then harvest; every crop added counts toward your score. The top scorer when the clock runs out takes the pot. Ties split.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmtournament', async () => {
      await react('🏆');
      if (!event.isGroup) {
        await reply('🏆 Tournaments are a group-chat event. Take this somewhere with witnesses.', event.messageID);
        return;
      }

      let board = cache.getPendingGame('farmtournament', event.threadID, '');
      if (board && board.endsAt && Date.now() >= board.endsAt && !board.settled) {
        const settled = await settleFarmTournament(userDoc, event, s(userDoc).farm);
        if (settled) await reply(settled, event.messageID);
        cache.takePendingGame('farmtournament', event.threadID, '');
        board = null;
      }

      if (!board) {
        board = {
          pot: TOURNAMENT_POT,
          endsAt: Date.now() + 10 * 60 * 1000,
          scores: {},
          settled: false,
          host: String(userDoc.uid),
        };
        cache.putPendingGame('farmtournament', event.threadID, '', board);
      }

      const key = String(userDoc.uid);
      if (!board.scores || typeof board.scores !== 'object') board.scores = {};
      if (!(key in board.scores)) board.scores[key] = 0;
      cache.putPendingGame('farmtournament', event.threadID, '', board);

      const entries = Object.entries(board.scores)
        .map(([uid, score]) => ({ uid, score: clamp(score) }))
        .sort((a, b) => b.score - a.score);
      const lines = await Promise.all(entries.map(async (e) => {
        const doc = await payoutFor(e.uid);
        return `${doc ? doc.name : e.uid}: ${num(e.score)}`;
      }));
      const left = Math.max(0, board.endsAt - Date.now());

      await reply(
        `🏆 **FARM TOURNAMENT — LIVE**\n`
        + '· · · · · · ·\n'
        + `💰 Pot: **${kc(board.pot)}** · ⏱️ ${secs(left)} left\n`
        + '🌾 Score: every crop harvested with `!harvest` counts.\n'
        + `👑 ${lines.length ? lines.join('\n') : '_nobody has harvested yet_'}\n\n`
        + '_You are in. Harvest to raise your score. The pot pays when the clock runs out or the next command sees the expiry._',
        event.messageID,
      );
    }),
  });
commands.push({
    name: 'hunttournament',
    aliases: ['hunttour', 'huntcompetition', 'huntcontest'],
    category: 'farming',
    description: '🏆 Hunting tournament — a real pot, scored from kills',
    usage: '!hunttournament',
    hint: 'A group tournament with a live pot. Clean shots and trap catches add meat/skin value to your score. The top scorer when the clock runs out takes the pot; ties split.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'hunttournament', async () => {
      await react('🏆');
      if (!event.isGroup) {
        await reply('🏆 Tournaments are a group-chat event. Take this somewhere with witnesses.', event.messageID);
        return;
      }

      let board = huntTournamentBoard(event);
      if (board && board.endsAt && Date.now() >= board.endsAt && !board.settled) {
        const settled = await settleHuntTournament(userDoc, event);
        if (settled) await reply(settled, event.messageID);
        board = null;
      }

      if (!board) {
        board = {
          pot: HUNT_TOURNAMENT_POT,
          endsAt: Date.now() + 10 * 60 * 1000,
          scores: {},
          settled: false,
          host: String(userDoc.uid),
        };
        cache.putPendingGame('hunttournament', event.threadID, '', board);
      }

      const key = String(userDoc.uid);
      if (!board.scores || typeof board.scores !== 'object') board.scores = {};
      if (!(key in board.scores)) board.scores[key] = 0;
      cache.putPendingGame('hunttournament', event.threadID, '', board);

      const entries = Object.entries(board.scores)
        .map(([uid, score]) => ({ uid, score: clamp(score) }))
        .sort((a, b) => b.score - a.score);
      const lines = await Promise.all(entries.map(async (e) => {
        const doc = await payoutFor(e.uid);
        return `${doc ? doc.name : e.uid}: ${num(e.score)}`;
      }));
      const left = Math.max(0, board.endsAt - Date.now());

      await reply(
        `🏆 **HUNTING TOURNAMENT — LIVE**\n`
        + '· · · · · · ·\n'
        + `💰 Pot: **${kc(board.pot)}** · ⏱️ ${secs(left)} left\n`
        + '🏹 Score: meat + skin value from `!hunting` and trap catches.\n'
        + `👑 ${lines.length ? lines.join('\n') : '_nobody has hunted yet_'}\n\n`
        + '_You are in. Hunt to raise your score. The pot pays when the clock runs out or the next command sees the expiry._',
        event.messageID,
      );
    }),
  });


commands.push({
  name: 'farmshop',
  aliases: ['seedshop', 'farmstore'],
  category: 'farming',
  description: '🛒 Every farm price in one place — seeds, land, tools and fertilizer',
  usage: '!farmshop [list|buy <item> [qty]]',
  hint: 'Seeds, land, durable farm tools (hoe/shovel/watering can/sprayer/tractor) and fertilizer packs in one shop. Buy seeds with `!farmbuy`, or anything here with `!farmshop buy <item>`. Tool upkeep: `!toolrepair`/`!toolupgrade`.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmshop', async () => {
    await react('🛒');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    // `buy <item> [qty]` routes to the right store: a crop seed, a farm tool,
    // or a fertilizer pack. `list`/no-arg shows everything.
    if (sub === 'buy') {
      const item = String(args[1] || '').toLowerCase();
      const qty = clamp(args[2]) || 1;
      if (qty > 100) {
        await reply('❌ One order is capped at 100. The market has limits.', event.messageID);
        return;
      }
      // Tool?
      const tool = farmToolById(item);
      if (tool) {
        const held = fm.tool && fm.tool.id;
        const heldDef = farmToolById(held);
        if (heldDef && clamp(fm.tool.dur) > 0 && heldDef.id === tool.id) {
          await reply(`🔧 You already own the **${tool.label}** with ${clamp(fm.tool.dur)}/${tool.maxDur} uses. Buy again only if it is broken.`);
          return;
        }
        if (heldDef && tool.price < heldDef.price) {
          await reply(`🔧 You have the **${heldDef.label}**. The ${tool.label} would be a downgrade, so nothing was charged.`);
          return;
        }
        const cost = tool.price * qty;
        const paid = await fee(userDoc, cost, 'farm:buytool');
        if (!paid.ok) { await reply(paid.reason, event.messageID); return; }
        fm.tool = { id: tool.id, dur: tool.maxDur };
        await save(userDoc);
        await ledger(userDoc.uid, 'farm:buytool', 0, clamp(userDoc.coins), { tool: tool.id, qty, cost });
        await reply(
          `🔧 Bought **${qty}x ${tool.emoji} ${tool.label}** for ${kc(cost)}. Durability \`${tool.maxDur}/${tool.maxDur}\`.\n`
          + '_Equip it with `!farmtooluse ' + tool.id + '`. Repair with `!toolrepair`, upgrade with `!toolupgrade farmtool`. _',
          event.messageID,
        );
        return;
      }
      // Fertilizer?
      const fert = farmFertById(item);
      if (fert) {
        if (qty > 100) {
          await reply('❌ One order is capped at 100 packs. The barn has limits.', event.messageID);
          return;
        }
        const cost = fert.price * qty;
        const paid = await fee(userDoc, cost, 'farm:buyfert');
        if (!paid.ok) { await reply(paid.reason, event.messageID); return; }
        fm.fert[fert.id] = clamp(fm.fert[fert.id]) + qty;
        await save(userDoc);
        await ledger(userDoc.uid, 'farm:buyfert', 0, clamp(userDoc.coins), { fert: fert.id, qty, cost });
        await reply(
          `🌱 Bought **${qty}x ${fert.emoji} ${fert.label}** for ${kc(cost)}.\n`
          + `You hold ${num(clamp(fm.fert[fert.id]))}. One pack is consumed on your next \`!harvest\` and boosts it (${fert.desc}).\n`
          + '_Buy with `!farmshop buy compost 5`._',
          event.messageID,
        );
        return;
      }
      // Seed (fall through to !farmbuy semantics)
      const crop = row(CROPS, item.replace(/_seed$/, ''));
      if (crop) {
        const cost = seedPrice(crop) * qty;
        const paid = await fee(userDoc, cost, 'farm:buyseed');
        if (!paid.ok) { await reply(paid.reason, event.messageID); return; }
        fm.seeds[`${crop[0]}_seed`] = clamp(fm.seeds[`${crop[0]}_seed`]) + qty;
        await save(userDoc);
        await ledger(userDoc.uid, 'farm:buyseed', 0, clamp(userDoc.coins), { crop: crop[0], qty, cost });
        await reply(
          `🛍️ Bought **${qty}x ${crop[4]} ${crop[1]} seed${qty > 1 ? 's' : ''}** for ${kc(cost)}.\n`
          + '_Plant with `!plant ' + crop[0] + ' <plot>`. _',
          event.messageID,
        );
        return;
      }
      await reply('❌ Unknown item. Try `!farmshop` for the list.', event.messageID);
      return;
    }

    // list (default)
    const seeds = CROPS.map((c) => `${c[4]} **${c[1]}** \`${c[0]}_seed\` ${kc(seedPrice(c))} · grows \`${secs(c[2])}\``).join('\n');
    const land = clamp(fm.plots) >= MAX_PLOTS
      ? `📐 **Land is maxed** at ${MAX_PLOTS} plots.`
      : `📐 Plot ${clamp(fm.plots) + 1} — \`!farmexpand\` ${kc(PLOT_COST)} (${clamp(fm.plots)}/${MAX_PLOTS})`;

    const fertLines = FARM_FERTILIZER.map((def) => {
      const held = clamp(fm.fert[def.id]);
      return `${held > 0 ? '🟢' : '⚪'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} — ${def.desc}`
        + `${held > 0 ? ` _holding ${held}_` : ''}`;
    }).join('\n');
    const toolLines = FARM_TOOLS.map((def) => {
      const owned = fm.tool && fm.tool.id === def.id;
      return `${owned ? '✅' : '🛠️'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} — max ${def.maxDur} uses`
        + `${owned ? ` _holding ${clamp(fm.tool.dur)}/${def.maxDur}_` : ''}`;
    }).join('\n');

    await reply(
      `🛒 **Farm shop** — you have ${kc(userDoc.coins)}\n\n`
      + `**Seeds**\n${seeds}\n\n`
      + `**Land**\n${land}\n\n`
      + `**Fertilizer (consumables — one pack per harvest)**\n${fertLines}\n\n`
      + `**Tools (durable — equip with \`!farmtooluse\`)**\n${toolLines}\n\n`
      + '_Buy seeds with `!farmbuy <crop>_seed`, or anything with `!farmshop buy <item> [qty]`. _',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmbuy',
  aliases: ['buyseed', 'farmpurchase'],
  category: 'farming',
  description: '🛍️ Buy seeds — !farmbuy corn_seed',
  usage: '!farmbuy <crop>_seed [qty]',
  hint: 'Buys seeds for a crop. `!farmbuy corn_seed` is the shortest form that works.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'farmbuy', async () => {
    await react('🛍️');
    const fm = s(userDoc).farm;

    // Both `corn_seed` and `corn` work, because asking someone to type the
    // suffix twice is how a command ends up unused.
    const crop = row(CROPS, String(args[0] || '').trim().toLowerCase().replace(/_seed$/, ''));
    if (!crop) {
      await reply('❌ Unknown seed. `!farmshop` lists all ten.', event.messageID);
      return;
    }

    const qty = clamp(args[1] || 1) || 1;
    if (qty > 100) {
      await reply('❌ One order is capped at 100 seeds. The market has limits.', event.messageID);
      return;
    }

    const cost = seedPrice(crop) * qty;
    const paid = await fee(userDoc, cost, 'farm:buyseed');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    const id = `${crop[0]}_seed`;
    fm.seeds[id] = clamp(fm.seeds[id]) + qty;
    await save(userDoc);

    await reply(
      `🛍️ Bought **${qty}x ${crop[4]} ${crop[1]} seed${qty > 1 ? 's' : ''}** for ${kc(cost)}.\n`
      + `You now hold \`${num(clamp(fm.seeds[id]))}\`. \`!plant ${crop[0]} <plot>\``,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmsell',
  aliases: ['sellcrop', 'sellcrops', 'farmmarket'],
  category: 'farming',
  description: '💰 Sell crops — !farmsell wheat 10 (no quantity sells all)',
  usage: '!farmsell <crop> [qty]',
  hint: 'Sells crops. Leave the quantity off and it sells all of them, which is usually what you want.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'farmsell', async () => {
    await react('💰');
    const fm = s(userDoc).farm;

    const crop = row(CROPS, String(args[0] || '').trim().toLowerCase());
    if (!crop) {
      await reply('❌ Unknown crop. `!barn` shows what you are holding.', event.messageID);
      return;
    }

    const have = clamp(fm.crops[crop[0]]);
    if (have <= 0) {
      await reply(`📦 No ${crop[1]} in the barn. Nothing to sell.`, event.messageID);
      return;
    }

    const qty = args[1] ? clamp(args[1]) : have;
    if (qty > have) {
      await reply(`📦 You only have **${num(have)}** ${crop[1]}. Selling all of them instead.`, event.messageID);
    }
    const sold = Math.min(have, qty);

    fm.crops[crop[0]] = have - sold;
    await save(userDoc);
    const got = await give(userDoc, crop[3] * sold, 'farm:sell', { crop: crop[0], qty: sold });

    await reply(
      `💰 Sold **${num(sold)}x ${crop[4]} ${crop[1]}** for ${kc(got)}.\n`
      + `${have - sold > 0 ? `${num(have - sold)} left in the barn.` : 'Barn is clear.'} Balance ${kc(userDoc.coins)}.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmexpand',
  aliases: ['expandfarm', 'buyplot'],
  category: 'farming',
  description: '📐 Buy another plot — 10k each, 10 max',
  usage: '!farmexpand',
  hint: 'Another plot for 10,000, ten plots at the most. The land is the only real upgrade.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmexpand', async () => {
    await react('📐');
    const fm = s(userDoc).farm;

    if (clamp(fm.plots) >= MAX_PLOTS) {
      await reply(`📐 You own every plot there is (${MAX_PLOTS}/${MAX_PLOTS}). Go plant them.`, event.messageID);
      return;
    }

    const paid = await fee(userDoc, PLOT_COST, 'farm:expand');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    fm.plots = clamp(fm.plots) + 1;
    if (!Array.isArray(fm.land)) fm.land = [];
    fm.land.push({ crop: '', plantedAt: 0, readyAt: 0, watered: false });
    await save(userDoc);

    await reply(
      `📐 **Plot ${clamp(fm.plots)}** cleared and ready for ${kc(PLOT_COST)}.\n`
      + `You now farm ${clamp(fm.plots)}/${MAX_PLOTS} plots.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'mineshop',
  aliases: ['pickaxeshop', 'toolshop'],
  category: 'farming',
  description: '🛠️ Pickaxes — the only thing between you and a cave',
  usage: '!mineshop',
  hint: 'The pickaxes, and what they cost. This is the only thing standing between you and a cave.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'mineshop', async () => {
    await react('🛠️');
    const st = s(userDoc);
    const held = gear(PICKS, st.mine.pick.id);

    const lines = PICKS.map((p) => {
      const owned = held && held.id === p[0];
      return `${owned ? '✅' : '\u{1F6E0}'} **${p[1]}** \`${p[0]}\` ${kc(p[2])} · ${p[3]} durability`
        + `${owned ? ` _dur \u{1F50B}${clamp(st.mine.pick.dur)}/${p[3]}_` : ''}`;
    }).join('\n');

    await reply(
      `🛠️ **Mine shop** — you have ${kc(userDoc.coins)}\n\n${lines}\n\n`
      + `_Buy with \`!minebuy ${PICKS[0][0]}\`. Higher tiers weight the deep ores more often._\n`
      + '_Refills come free with `!dailyfarm`._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minebuy',
  aliases: ['buypick', 'buypickaxe'],
  category: 'farming',
  description: '🛠️ Buy or replace a pickaxe — !minebuy diamond_pick',
  usage: '!minebuy <pick>',
  hint: 'Buys or replaces your pickaxe. The good ones are the difference between ore and gravel.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'minebuy', async () => {
    await react('🛠️');
    const st = s(userDoc);
    const want = gearById(PICKS, args[0], ['pick', 'pickaxe']);
    if (!want) {
      await reply('❌ Unknown pickaxe. `!mineshop` lists all four.', event.messageID);
      return;
    }

    const held = gear(PICKS, st.mine.pick.id);
    // A tool at 0 durability is not "already owned" — it is gone. Blocking the
    // re-purchase would leave a broke hunter permanently locked out of the loop
    // with no way back but a daily, which is a dead end rather than a grind.
    if (held && held.id === want.id && clamp(st.mine.pick.dur) > 0) {
      await reply(
        `🛠️ You already own the ${want.label}, \`${clamp(st.mine.pick.dur)}/${held.dur}\` durability left.\n`
        + `_A fresh one is ${kc(want.price)}. !dailyfarm repairs yours free._`,
        event.messageID,
      );
      return;
    }

    // Refuse a downgrade BEFORE taking the money, so the refund below can never
    // be skipped by a throw between the charge and the give-back.
    if (held && want.tier < held.tier) {
      await reply(
        `🛠️ You have the **${held.label}**. The ${want.label} would be a downgrade, so nothing was charged.`,
        event.messageID,
      );
      return;
    }

    const paid = await fee(userDoc, want.price, 'mine:buy');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    st.mine.pick = { id: want.id, dur: want.dur };
    await save(userDoc);

    await reply(
      `🛠️ Bought the **${want.label}** for ${kc(want.price)}. Durability: \`${want.dur}/${want.dur}\`. Expensive tools dig deeper.\n`
      + 'Go break something: `!m`.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minesell',
  aliases: ['sellore', 'oremarket'],
  category: 'farming',
  description: '💎 Sell ore — !minesell diamond 5',
  usage: '!minesell <ore> [qty]',
  hint: 'Sells ore. Leave the quantity off and it sells the lot.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'minesell', async () => {
    await react('💎');
    const st = s(userDoc);

    const ore = row(ORES, String(args[0] || '').trim().toLowerCase());
    if (!ore) {
      await reply('❌ Unknown ore. `!mineinventory` shows the pack.', event.messageID);
      return;
    }

    const have = clamp(st.mine.ores[ore[0]]);
    if (have <= 0) {
      await reply(`📦 No ${ore[1]} in the pack.`, event.messageID);
      return;
    }

    const qty = args[1] ? clamp(args[1]) : have;
    if (qty > have) {
      await reply(`📦 You only have **${num(have)}** ${ore[1]}. Selling all of them instead.`, event.messageID);
    }
    const sold = Math.min(have, qty);

    st.mine.ores[ore[0]] = have - sold;
    await save(userDoc);
    const got = await give(userDoc, ore[2] * sold, 'mine:sell', { ore: ore[0], qty: sold });

    await reply(
      `💎 Sold **${num(sold)}x ${ore[4]} ${ore[1]}** for ${kc(got)}.\nBalance ${kc(userDoc.coins)}.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishshop',
  aliases: ['rodshop', 'tackleshop'],
  category: 'farming',
  description: '🪝 Rods — cheap, and the only reason to ever be broke',
  usage: '!fishshop',
  hint: 'The rods and the prices. The cheap ones exist, and they are the reason to be broke anyway.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishshop', async () => {
    await react('🪝');
    const st = s(userDoc);
    const held = gear(RODS, st.fish.rod.id);

    const lines = RODS.map((r) => {
      const owned = held && held.id === r[0];
      return `${owned ? '✅' : '\u{1F41F}'} **${r[1]}** \`${r[0]}\` ${kc(r[2])} · ${r[3]} durability`
        + `${owned ? ` _dur \u{1F50B}${clamp(st.fish.rod.dur)}/${r[3]}_` : ''}`;
    }).join('\n');

    await reply(
      `🪝 **Tackle shop** — you have ${kc(userDoc.coins)}\n\n${lines}\n\n`
      + `_Buy with \`!fishbuy ${RODS[0][0]}\`. Pro and iKon rods weight the deep fish more often._\n`
      + '_A worn rod is refilled free by `!dailyfarm`._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishbuy',
  aliases: ['buyrod', 'buytackle'],
  category: 'farming',
  description: '🪝 Buy or replace a rod — !fishbuy pro_rod',
  usage: '!fishbuy <rod>',
  hint: 'Buys or replaces your rod. `!fishbuy pro_rod` is the one worth having.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'fishbuy', async () => {
    await react('🪝');
    const st = s(userDoc);
    const want = gearById(RODS, args[0], ['rod']);
    if (!want) {
      await reply('❌ Unknown rod. `!fishshop` lists all three.', event.messageID);
      return;
    }

    const held = gear(RODS, st.fish.rod.id);
    // Same rule as minebuy: 0 durability is not ownership.
    if (held && held.id === want.id && clamp(st.fish.rod.dur) > 0) {
      await reply(
        `🪝 You already own the ${want.label}, \`${clamp(st.fish.rod.dur)}/${held.dur}\` durability.\n`
        + `_A replacement is ${kc(want.price)}. !dailyfarm repairs yours free._`,
        event.messageID,
      );
      return;
    }
    if (held && want.tier < held.tier) {
      await reply(
        `🪝 You have the **${held.label}**. The ${want.label} would be a downgrade, so nothing was charged.`,
        event.messageID,
      );
      return;
    }

    const paid = await fee(userDoc, want.price, 'fish:buy');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    st.fish.rod = { id: want.id, dur: want.dur };
    await save(userDoc);

    await reply(`🪝 Bought the **${want.label}** for ${kc(want.price)}. Durability: \`${want.dur}/${want.dur}\`. Better rods catch rarer fish.\nCast away: \`!fishing\`.`, event.messageID);
  }),
});

commands.push({
  name: 'fishsell',
  aliases: ['sellfish', 'fishmarket'],
  category: 'farming',
  description: '🐟 Sell fish — !fishsell shark 2',
  usage: '!fishsell <fish> [qty]',
  hint: 'Sells fish. Leave the quantity off and it sells the lot.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, args, event }) => guard(reply, event.messageID, 'fishsell', async () => {
    await react('🐟');
    const st = s(userDoc);

    const one = row(FISH, String(args[0] || '').trim().toLowerCase());
    if (!one) {
      await reply('❌ Unknown fish. `!fishinventory` shows the cooler.', event.messageID);
      return;
    }

    const have = clamp(st.fish.catch[one[0]]);
    if (have <= 0) {
      await reply(`📦 No ${one[1]} in the cooler.`, event.messageID);
      return;
    }

    const qty = args[1] ? clamp(args[1]) : have;
    if (qty > have) {
      await reply(`📦 You only have **${num(have)}** ${one[1]}. Selling all of them instead.`, event.messageID);
    }
    const sold = Math.min(have, qty);

    st.fish.catch[one[0]] = have - sold;
    await save(userDoc);
    const got = await give(userDoc, one[2] * sold, 'fish:sell', { fish: one[0], qty: sold });

    await reply(`🐟 Sold **${num(sold)}x ${one[4]} ${one[1]}** for ${kc(got)}. Balance ${kc(userDoc.coins)}.`, event.messageID);
  }),
});

// ───────────────────────────────────────────────────────────
// OVERHAUL — weather, livestock, machines and contracts
// ───────────────────────────────────────────────────────────

const FARM_WEATHERS = [
  { id: 'clear', label: 'Clear Skies', icon: '☀️', growth: 1, yield: 1, note: 'No bonus, no penalty.' },
  { id: 'rain', label: 'Soft Rain', icon: '🌧️', growth: 0.85, yield: 1.15, note: 'Crops grow 15% slower; +15% yield.' },
  { id: 'storm', label: 'Storm Front', icon: '⛈️', growth: 1.25, yield: 0.9, note: 'Crops grow 25% faster; -10% yield.' },
  { id: 'frost', label: 'Frost Warning', icon: '❄️', growth: 1.4, yield: 0.8, note: 'Crops grow 40% faster; -20% yield.' },
  { id: 'heat', label: 'Heat Wave', icon: '🔥', growth: 0.9, yield: 1.1, note: 'Crops grow 10% slower; +10% yield.' },
];

/** Stable UTC day key, so the same day is the same weather for everyone. */
function dayKey(now = new Date()) {
  return `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}`;
}

/** Deterministic seed from the UTC day; no random state to lose on restart. */
function weatherSeed(now = new Date()) {
  const key = dayKey(now);
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Today's weather, computed once per UTC day and stored on the farm.
 *
 * The multiplier is used by `plant` (growth) and `harvest` (yield), so the
 * weather is a real modifier rather than a decorative message. A greenhouse is
 * still just a yield machine here; frost is the case it most needs to soften.
 */
function weatherNow(fm, now = new Date()) {
  if (!fm || typeof fm !== 'object') return FARM_WEATHERS[0];
  const day = dayKey(now);
  if (fm.weatherDay !== day) {
    const wx = FARM_WEATHERS[weatherSeed(now) % FARM_WEATHERS.length];
    fm.weather = wx.id;
    fm.weatherDay = day;
    fm.weatherAt = now;
  }
  return FARM_WEATHERS.find((w) => w.id === fm.weather) || FARM_WEATHERS[0];
}

const LIVESTOCK = [
  { id: 'chicken', label: 'Chicken', emoji: '🐔', cost: 2000, every: 30 * 60 * 1000, food: 1, stones: 0 },
  { id: 'sheep', label: 'Sheep', emoji: '🐑', cost: 3500, every: 60 * 60 * 1000, food: 2, stones: 0 },
  { id: 'goat', label: 'Goat', emoji: '🐐', cost: 6000, every: 2 * 60 * 60 * 1000, food: 3, stones: 1 },
  { id: 'cow', label: 'Cow', emoji: '🐄', cost: 12000, every: 4 * 60 * 60 * 1000, food: 6, stones: 2 },
];

function livestockById(id) {
  return LIVESTOCK.find((l) => l.id === String(id || '').toLowerCase()) || null;
}

/**
 * Collect every due animal, capped at a day of missed intervals so a long
 * offline stretch cannot be farmed in one command. Returns the lines for the
 * reply and the totals the caller should persist on the farm block.
 */
function collectLivestock(fm, now = Date.now(), onlyId = '') {
  const lines = [];
  let count = 0;
  let food = 0;
  let stones = 0;

  for (const def of LIVESTOCK) {
    if (onlyId && def.id !== String(onlyId).toLowerCase()) continue;
    const row = fm.livestock[def.id];
    if (!row || clamp(row.qty) <= 0) continue;
    const elapsed = now - (Number(row.lastCollect) || 0);
    const due = Math.floor(elapsed / def.every);
    if (due <= 0) continue;
    const capped = Math.min(due, 24);
    const mult = 1 + (clamp(row.level) - 1) * 0.25;
    const gotFood = Math.round(def.food * clamp(row.qty) * capped * mult);
    const gotStones = Math.round(def.stones * clamp(row.qty) * capped * mult);
    fm.food = clamp(fm.food) + gotFood;
    fm.stones = clamp(fm.stones) + gotStones;
    row.lastCollect = now;
    count += capped;
    food += gotFood;
    stones += gotStones;
    lines.push(
      `${def.emoji} **${def.label}** x${num(row.qty)} — `
      + `+${num(gotFood)} food · +${num(gotStones)} stones `
      + `(${capped} interval${capped > 1 ? 's' : ''})`,
    );
  }

  return { count, food, stones, lines };
}

const FARM_MACHINES = [
  { id: 'tractor', label: 'Tractor', emoji: '🚜', price: 15000, boost: 1.25, desc: '+25% harvest yield for 24h.' },
  { id: 'harvester', label: 'Harvester', emoji: '🌾', price: 35000, boost: 1.4, desc: '+40% harvest yield for 24h.' },
  { id: 'greenhouse', label: 'Greenhouse', emoji: '🏠', price: 60000, boost: 1.6, desc: '+60% harvest yield for 24h.' },
];

function machineById(id) {
  return FARM_MACHINES.find((m) => m.id === String(id || '').toLowerCase()) || null;
}

/**
 * Farm tools — durable, purchasable implements that live in the farm state
 * (`fm.tool`) just like the pick/rod/gun live in the mine/fish/hunt blocks.
 *
 * Each tool has a real effect, not just a label:
 *   hoe      -> +1 growth speed while planting a plot (cuts the grow clock)
 *   shovel   -> +20% yield on harvest (buries the roots tighter)
 *   watering -> lets ONE plot stay "watered" for a full grow cycle, so it
 *               doesn't need !water and can be watered twice as often
 *   sprayer  -> +15% yield AND +15% growth (fertilizer mist)
 *   tractor  -> +10% yield and +10% growth (a small permanent tractor)
 * Durability is spent per planting/harvest/use and repaired by `!toolrepair`,
 * exactly like the mining pick and fishing rod.
 */
const FARM_TOOLS = [
  // id, label, emoji, price, maxDur, boost fields
  { id: 'hoe', label: 'Hoe', emoji: '⛏️', price: k(500), maxDur: 100, growth: 0.10 },
  { id: 'shovel', label: 'Shovel', emoji: '🪏', price: k(800), maxDur: 100, yield: 0.20 },
  { id: 'watering_can', label: 'Watering Can', emoji: '🪣', price: k(1200), maxDur: 100, water: true },
  { id: 'sprayer', label: 'Fertilizer Sprayer', emoji: '🌱', price: k(2500), maxDur: 100, growth: 0.15, yield: 0.15 },
  { id: 'tractor', label: 'Small Tractor', emoji: '🚜', price: k(4000), maxDur: 150, growth: 0.10, yield: 0.10 },
];

/** Find a farm tool by id or name. */
function farmToolById(id) {
  const q = String(id || '').trim().toLowerCase();
  return FARM_TOOLS.find((t) => t.id === q || t.label.toLowerCase() === q) || null;
}

/** Effective growth/yield multiplier from the equipped farm tool. */
function farmToolMult(fm) {
  const t = fm.tool && fm.tool.id ? farmToolById(fm.tool.id) : null;
  if (!t || clamp(fm.tool.dur) <= 0) return { growth: 1, yield: 1 };
  // Upgrade level adds a flat 5% per level on top of the base growth/yield.
  const lvl = clamp(fm.tool.upLvl) || 0;
  return {
    growth: 1 + (t.growth || 0) * (1 + lvl * 0.05),
    yield: 1 + (t.yield || 0) * (1 + lvl * 0.05),
  };
}

/** The equipped farm tool, if it is still usable. */
function activeFarmTool(fm) {
  const t = fm && fm.tool;
  if (!t || !t.id || clamp(t.dur) <= 0) return null;
  return farmToolById(t.id);
}

/**
 * Farm consumables — fertilizer packs that boost a single harvest, sold by the
 * farm shop. Unlike tools these are stock items (not durable gear); each is
 * consumed once per harvest it is applied to.
 */
const FARM_FERTILIZER = [
  { id: 'compost', label: 'Compost Pack', emoji: '🌿', price: k(300), growth: 0.20, yield: 0, desc: '+20% growth on the next harvest.' },
  { id: 'bone_meal', label: 'Bone Meal', emoji: '🦴', price: k(500), growth: 0, yield: 0.35, desc: '+35% yield on the next harvest.' },
  { id: 'fish_emulsion', label: 'Fish Emulsion', emoji: '🐟', price: k(900), growth: 0.15, yield: 0.15, desc: '+15% growth and +15% yield. Made from fish offcuts.' },
  { id: 'premium_dung', label: 'Premium Dung', emoji: '💩', price: k(2500), growth: 0.30, yield: 0.30, desc: '+30% growth and +30% yield. Premium feed.' },
];

/** Find a fertilizer by id or name. */
function farmFertById(id) {
  const q = String(id || '').trim().toLowerCase();
  return FARM_FERTILIZER.find((f) => f.id === q || f.label.toLowerCase() === q) || null;
}

/** The equipped machine, if it is owned, has uses and its buff is still live. */
function activeMachine(fm, now = Date.now()) {
  const m = fm && fm.machine;
  if (!m || !m.id || clamp(m.dur) <= 0) return null;
  const expires = m.expiresAt ? Date.parse(m.expiresAt) : 0;
  if (!Number.isFinite(expires) || expires <= now) return null;
  return machineById(m.id);
}

const FARM_CONTRACTS = [
  {
    id: 'wheat_run',
    title: 'Wheat Run',
    need: [{ crop: 'wheat', qty: 20 }],
    reward: 2500,
    xp: 150,
    stones: 1,
    ttl: 2 * 60 * 60 * 1000,
    level: 1,
  },
  {
    id: 'mixed_harvest',
    title: 'Mixed Harvest',
    need: [
      { crop: 'corn', qty: 10 },
      { crop: 'potato', qty: 10 },
    ],
    reward: 5000,
    xp: 300,
    stones: 2,
    ttl: 3 * 60 * 60 * 1000,
    level: 10,
  },
  {
    id: 'moonroot_delivery',
    title: 'Moonroot Delivery',
    need: [{ crop: 'moonroot', qty: 2 }],
    reward: 20000,
    xp: 800,
    stones: 5,
    ttl: 6 * 60 * 60 * 1000,
    level: 25,
  },
];

function farmContractById(id) {
  return FARM_CONTRACTS.find((c) => c.id === String(id || '').toLowerCase()) || null;
}

function contractNeedRows(contract) {
  return Array.isArray(contract.need) ? contract.need : [];
}

function contractMissing(fm, contract) {
  const missing = [];
  for (const need of contractNeedRows(contract)) {
    const crop = row(CROPS, need.crop);
    const have = clamp(fm.crops[need.crop]);
    if (have < clamp(need.qty)) {
      missing.push(`${need.qty - have} more ${crop ? crop[1] : need.crop}`);
    }
  }
  return missing;
}

/**
 * Farm tournament payout, settled lazily when the board expires.
 *
 * `fm.tournament` is { host, endsAt, scores, settled }. Harvest adds to the
 * score, and the next `!farmtournament` in the group pays the pot to the top
 * scorer. Ties are split, and an empty board returns the pot to the group.
 */
async function settleFarmTournament(userDoc, event, fm) {
  if (!event.isGroup || !mongo.isReady()) return null;
  const t = fm.tournament;
  if (!t || !t.endsAt || Date.now() < t.endsAt || t.settled) return null;

  const scores = t.scores && typeof t.scores === 'object' ? t.scores : {};
  const entries = Object.keys(scores)
    .map((uid) => ({ uid, score: clamp(scores[uid]) }))
    .filter((e) => e.score > 0);
  t.settled = true;
  fm.tournament = t;
  await save(userDoc);

  if (!entries.length) return '\u{1F3C6} _The tournament closed with no harvests. The pot stays in the group pot._';

  entries.sort((a, b) => b.score - a.score);
  const top = entries[0].score;
  const winners = entries.filter((e) => e.score === top);
  const pot = TOURNAMENT_POT;
  const share = Math.floor(pot / winners.length);
  const docs = [];
  for (const w of winners) {
    const doc = await payoutFor(w.uid);
    if (doc) {
      await give(doc, share, 'farm:tournament', { score: top });
      docs.push(doc.name);
    }
  }
  const remainder = pot - share * winners.length;
  if (remainder > 0 && docs.length) {
    await give(docs[0] && (await payoutFor(winners[0].uid)) || userDoc, remainder, 'farm:tournament', { remainder: true });
  }
  return `\u{1F3C6} **Farm tournament over!** ${docs.join(' and ')} ${docs.length === 1 ? 'takes' : 'take'} ${kc(pot)} for ${num(top)} harvested.`
    + `${winners.length > 1 ? ` (${winners.length}-way split.)` : ''}`;
}

/**
 * The group board for a farming tournament. Keyed on the thread, so two
 * group chats can run one at a time without sharing a pot.
 */
function farmTournamentBoard(event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  return cache.getPendingGame('farmtournament', event.threadID, '');
}

/**
 * Add this harvest to the live tournament score.
 */
function scoreFarmTournament(userDoc, event, total) {
  const board = farmTournamentBoard(event);
  if (!board || board.settled || !board.endsAt || Date.now() >= board.endsAt) return;
  board.scores = board.scores && typeof board.scores === 'object' ? board.scores : {};
  const key = String(userDoc.uid);
  board.scores[key] = clamp(board.scores[key]) + Math.round(total);
  cache.putPendingGame('farmtournament', event.threadID, '', board);
}

/**
 * Settle an expired farm tournament, lazily on the next command in the group.
 * Ties split the pot; an empty board leaves the pot in the group's pending game.
 */
async function settleFarmTournament(userDoc, event, fm) {
  if (!event.isGroup || !mongo.isReady()) return null;
  const board = farmTournamentBoard(event);
  if (!board || !board.endsAt || Date.now() < board.endsAt || board.settled) return null;

  cache.takePendingGame('farmtournament', event.threadID, '');
  const entries = Object.entries(board.scores || {})
    .map(([uid, score]) => ({ uid, score: clamp(score) }))
    .filter((e) => e.score > 0);

  if (!entries.length) {
    return '\u{1F3C6} _The tournament closed with no harvests. The pot stays put._';
  }

  entries.sort((a, b) => b.score - a.score);
  const top = entries[0].score;
  const winners = entries.filter((e) => e.score === top);
  const pot = clamp(board.pot) || TOURNAMENT_POT;
  const share = Math.floor(pot / winners.length);
  const names = [];
  for (const w of winners) {
    const doc = await payoutFor(w.uid);
    if (doc) {
      await give(doc, share, 'farm:tournament', { score: top });
      names.push(doc.name);
    }
  }
  const remainder = pot - share * winners.length;
  if (remainder > 0) {
    const winnerDoc = await payoutFor(winners[0].uid);
    if (winnerDoc) await give(winnerDoc, remainder, 'farm:tournament', { remainder: true });
  }
  return `\u{1F3C6} **Farm tournament over!** ${names.join(' and ')} ${names.length === 1 ? 'takes' : 'take'} ${kc(pot)} for ${num(top)} harvested.`
    + `${winners.length > 1 ? ` (${winners.length}-way split.)` : ''}`;
}

commands.push({
  name: 'farmweather',
  aliases: ['weatherfarm'],
  category: 'farming',
  description: '🌦️ Today\'s farm weather and how it changes growth and yield',
  usage: '!farmweather',
  hint: 'Weather is computed once per UTC day and stored. Rain gives +15% yield, frost -20% but much faster growth, and both feed into the next harvest.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmweather', async () => {
    await react('🌦️');
    const fm = s(userDoc).farm;
    const wx = weatherNow(fm);
    await save(userDoc);

    const upcoming = [1, 2, 3].map((d) => {
      const when = new Date(Date.now() + d * 86400000);
      const w = FARM_WEATHERS[weatherSeed(when) % FARM_WEATHERS.length];
      return `${d}d ${w.icon} ${w.label}`;
    }).join(' · ');

    await reply(
      `🌦️ **FARM WEATHER** — ${wx.icon} ${wx.label}\n`
      + '· · · · · · ·\n'
      + `${wx.note}\n`
      + `🌱 Growth multiplier: ${(wx.growth / 1).toFixed(2)}x (higher is faster)\n`
      + `⭐ Yield multiplier: ${wx.yield.toFixed(2)}x\n`
      + `🌾 Farm level ${clamp(fm.level)} · upgrade ${clamp(fm.upgrade)}/5 · machine `
      + `${activeMachine(fm) ? `${activeMachine(fm).emoji} ${activeMachine(fm).label} (active)` : '_none_'}\n`
      + `📅 Upcoming: ${upcoming}\n`
      + '📖 `!plant` and `!harvest` use today\'s modifiers automatically.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmupgrade',
  aliases: ['upgradefarm'],
  category: 'farming',
  description: '⬆️ Pay to raise farm yield/speed upgrades 0→5',
  usage: '!farmupgrade [buy]',
  hint: 'Each level adds 15% harvest yield and 10% growth speed. This is not plot expansion — `!farmexpand` buys land.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmupgrade', async () => {
    await react('⬆️');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    if (sub && sub !== 'buy') {
      await reply(
        `⬆️ **Farm upgrade** — level ${clamp(fm.upgrade)}/5\n`
        + `Yield ${(1 + clamp(fm.upgrade) * 0.15).toFixed(2)}x · Growth ${(1 / (1 + clamp(fm.upgrade) * 0.1)).toFixed(2)}x\n`
        + `Cost for the next level: ${kc(25000 * (clamp(fm.upgrade) + 1))}\n`
        + '_Buy with `!farmupgrade buy`. Plot expansion is `!farmexpand`._',
        event.messageID,
      );
      return;
    }

    if (clamp(fm.upgrade) >= 5) {
      await reply('⬆️ Farm upgrades are maxed at 5/5. New plots are still available with `!farmexpand`.', event.messageID);
      return;
    }

    const cost = 25000 * (clamp(fm.upgrade) + 1);
    const paid = await fee(userDoc, cost, 'farm:upgrade');
    if (!paid.ok) {
      await reply(`${paid.reason}\n_Next farm upgrade: ${kc(cost)}._`, event.messageID);
      return;
    }

    fm.upgrade = clamp(fm.upgrade) + 1;
    await save(userDoc);
    await ledger(userDoc.uid, 'farm:upgrade', 0, clamp(userDoc.coins), { upgrade: fm.upgrade, cost });

    await reply(
      `⬆️ **Farm upgrade ${fm.upgrade}/5** for ${kc(cost)}.\n`
      + `Yield now **${(1 + clamp(fm.upgrade) * 0.15).toFixed(2)}x** · Growth **${(1 / (1 + clamp(fm.upgrade) * 0.1)).toFixed(2)}x**.\n`
      + `📈 Farm level ${clamp(fm.level)} · ${clamp(fm.plots)} plots.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmanimals',
  aliases: ['livestock', 'animals'],
  category: 'farming',
  description: '🐄 Own livestock, collect production and breed more',
  usage: '!farmanimals [list|buy <animal> [qty]|collect [animal]]',
  hint: 'Each animal produces food (pet feed) and stones every so often. `collect` pays what is due, capped at a day of missed intervals. `buy` costs per animal.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmanimals', async () => {
    await react('🐄');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = livestockById(args[1]);
      if (!def) {
        await reply(`❌ Unknown animal. Try \`!farmanimals\` for the herd.`, event.messageID);
        return;
      }
      const qty = clamp(args[2]) || 1;
      if (qty > 20) {
        await reply('❌ You can buy 20 of one animal at a time. The barn has limits.', event.messageID);
        return;
      }
      const cost = def.cost * qty;
      const paid = await fee(userDoc, cost, 'farm:buyanimal');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      const row = fm.livestock[def.id] || { qty: 0, lastCollect: Date.now(), lastBreed: 0, level: 1 };
      row.qty = clamp(row.qty) + qty;
      if (!Number.isFinite(row.lastCollect) || row.lastCollect <= 0) row.lastCollect = Date.now();
      fm.livestock[def.id] = row;
      await save(userDoc);

      await reply(
        `🐄 Bought **${qty}x ${def.emoji} ${def.label}** for ${kc(cost)}.\n`
        + `You now own ${num(row.qty)}. First production is due in \`${secs(def.every)}\`.\n`
        + `Collect with \`!farmanimals collect\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'collect') {
      const only = args[1] ? livestockById(args[1]) : null;
      if (args[1] && !only) {
        await reply('❌ Unknown animal. Try \`!farmanimals\` for the herd.', event.messageID);
        return;
      }
      const now = Date.now();
      const result = collectLivestock(fm, now, only ? only.id : '');
      if (!result.lines.length) {
        const next = LIVESTOCK.map((d) => {
          const row = fm.livestock[d.id];
          if (!row || clamp(row.qty) <= 0) return null;
          const left = Math.max(0, d.every - (now - (Number(row.lastCollect) || 0)));
          return `${d.emoji} ${d.label}: ${secs(left)}`;
        }).filter(Boolean).join(' · ') || '_no animals_';
        await reply(`🐄 Nothing is due yet.\n${next}`, event.messageID);
        return;
      }
      await save(userDoc);
      await ledger(userDoc.uid, 'farm:livestock', 0, clamp(userDoc.coins), { food: result.food, stones: result.stones });
      await reply(
        `🐄 **Livestock collected**\n`
        + '· · · · · · ·\n'
        + `${result.lines.join('\n')}\n`
        + `📦 Food ${num(fm.food)} · stones ${num(fm.stones)}\n`
        + `💰 Wallet ${kc(userDoc.coins)}`,
        event.messageID,
      );
      return;
    }

    const rows = LIVESTOCK.map((def) => {
      const row = fm.livestock[def.id];
      const qty = row ? clamp(row.qty) : 0;
      const left = row && qty > 0 ? Math.max(0, def.every - (Date.now() - (Number(row.lastCollect) || 0))) : def.every;
      return `${qty > 0 ? '🟢' : '⚪'} **${def.emoji} ${def.label}** \`${def.id}\` — ${num(qty)} owned`
        + `${qty > 0 ? ` · next ${secs(left)}` : ` · ${kc(def.cost)} each`}`;
    });

    await reply(
      `🐄 **YOUR LIVESTOCK** — food ${num(fm.food)} · stones ${num(fm.stones)}\n`
      + '· · · · · · ·\n'
      + `${rows.join('\n')}\n\n`
      + '🛒 Buy: `!farmanimals buy cow 2`\n'
      + '📥 Collect: `!farmanimals collect`\n'
      + '✨ Breed: `!farmbreed` (needs 2 of one animal, 100 food and 1 stone)',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmbreed',
  aliases: ['breedanimals'],
  category: 'farming',
  description: '✨ Breed two of one livestock animal for more food/stones',
  usage: '!farmbreed [animal]',
  hint: 'Costs 100 food and 1 stone, needs at least 2 of one animal, and adds one. A cooldown is enforced by the command.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmbreed', async () => {
    await react('✨');
    const fm = s(userDoc).farm;
    const wanted = args[0] ? livestockById(args[0]) : null;
    if (args[0] && !wanted) {
      await reply('❌ Unknown animal. Try `!farmanimals` for the herd.', event.messageID);
      return;
    }
    const def = wanted || LIVESTOCK.find((d) => clamp((fm.livestock[d.id] || {}).qty) >= 2);
    if (!def) {
      await reply('✨ You need at least 2 of one animal to breed. Buy another with `!farmanimals buy <animal>`.', event.messageID);
      return;
    }
    const row = fm.livestock[def.id];
    if (clamp(row.qty) < 2) {
      await reply(`✨ You need 2 ${def.label} to breed; you have ${num(row.qty)}.`, event.messageID);
      return;
    }
    const costFood = 100 + Math.max(0, clamp(row.qty) - 2) * 20;
    if (clamp(fm.food) < costFood || clamp(fm.stones) < 1) {
      await reply(
        `✨ Breeding ${def.label} costs ${num(costFood)} food and 1 stone.\n`
        + `You have ${num(fm.food)} food and ${num(fm.stones)} stones. Collect or sell first.`,
        event.messageID,
      );
      return;
    }

    fm.food = clamp(fm.food) - costFood;
    fm.stones = clamp(fm.stones) - 1;
    row.qty = clamp(row.qty) + 1;
    row.lastBreed = Date.now();
    await save(userDoc);
    await ledger(userDoc.uid, 'farm:breed', 0, clamp(userDoc.coins), { animal: def.id, qty: row.qty });

    await reply(
      `✨ **Bred a ${def.label}!** ${def.emoji} ${def.label} is now x${num(row.qty)}.\n`
      + `Paid ${num(costFood)} food and 1 stone. Collect with \`!farmanimals collect\`.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmmachine',
  aliases: ['farmmachines'],
  category: 'farming',
  description: '🚜 Buy and activate farm machines that boost harvest yield',
  usage: '!farmmachine [list|buy <machine>|use|clear]',
  hint: 'Machines cost K-Cash, have 3 uses and a 24h buff. `use` spends one use and starts the buff; `buy` replaces a broken machine.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmmachine', async () => {
    await react('🚜');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = machineById(args[1]);
      if (!def) {
        await reply('❌ Unknown machine. Try `!farmmachine` for the shop.', event.messageID);
        return;
      }
      const held = fm.machine && fm.machine.id;
      const heldDef = machineById(held);
      if (heldDef && clamp(fm.machine.dur) > 0 && activeMachine(fm)) {
        await reply(`🚜 You already have an active **${heldDef.label}**. Use or clear it first.`, event.messageID);
        return;
      }
      if (heldDef && clamp(fm.machine.dur) > 0 && !activeMachine(fm)) {
        await reply(`🚜 You already own the **${heldDef.label}** with ${clamp(fm.machine.dur)} uses left. Buy it again only if it is broken.`, event.messageID);
        return;
      }
      const paid = await fee(userDoc, def.price, 'farm:buy machine');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      fm.machine = { id: def.id, dur: 3, expiresAt: null };
      await save(userDoc);
      await ledger(userDoc.uid, 'farm:buy machine', 0, clamp(userDoc.coins), { machine: def.id, cost: def.price });
      await reply(
        `🚜 Bought the **${def.emoji} ${def.label}** for ${kc(def.price)}. Uses \`3/3\`.\n`
        + 'Activate it with `!farmmachine use` for a 24h yield buff.',
        event.messageID,
      );
      return;
    }

    if (sub === 'use') {
      const def = activeMachine(fm);
      if (def) {
        await reply(`🚜 **${def.label}** is already active until \`${secs(Date.parse(fm.machine.expiresAt) - Date.now())}\` left.`, event.messageID);
        return;
      }
      if (!fm.machine || !fm.machine.id || clamp(fm.machine.dur) <= 0) {
        await reply('🚜 No active machine. Buy one with `!farmmachine buy <id>`.', event.messageID);
        return;
      }
      const owned = machineById(fm.machine.id);
      if (!owned) {
        await reply('🚜 That machine is not in the shop. Buy a fresh one.', event.messageID);
        return;
      }
      fm.machine.dur = clamp(fm.machine.dur) - 1;
      fm.machine.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'farm:use machine', 0, clamp(userDoc.coins), { machine: owned.id, dur: fm.machine.dur });
      await reply(
        `🚜 **${owned.emoji} ${owned.label}** active for 24h — harvest yield x${owned.boost}.\n`
        + `Uses left: \`${clamp(fm.machine.dur)}/3\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'clear') {
      if (!fm.machine || !fm.machine.id) {
        await reply('🚜 You have no machine installed.', event.messageID);
        return;
      }
      const old = machineById(fm.machine.id);
      fm.machine = { id: '', dur: 0, expiresAt: null };
      await save(userDoc);
      await reply(`🚜 ${old ? `${old.emoji} ${old.label}` : 'Machine'} removed. The buff is over.`, event.messageID);
      return;
    }

    const lines = FARM_MACHINES.map((def) => {
      const owned = fm.machine && fm.machine.id === def.id;
      return `${owned ? '✅' : '\u{1F6E0}'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} — ${def.desc}`
        + `${owned ? ` _uses \u{1F50B}${clamp(fm.machine.dur)}/3_` : ''}`;
    }).join('\n');
    const active = activeMachine(fm);

    await reply(
      `🚜 **FARM MACHINES** — you have ${kc(userDoc.coins)}\n`
      + '· · · · · · ·\n'
      + `${lines}\n\n`
      + `Active: ${active ? `${active.emoji} ${active.label} (x${active.boost} yield)` : '_none_'}\n`
      + '_Buy with `!farmmachine buy harvester`, then `!farmmachine use`. Harvest checks the active buff._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmtoolbuy',
  aliases: ['farmbuyt'],
  category: 'farming',
  description: '🔧 Buy a durable farm tool (hoe/shovel/watering can/sprayer/tractor). Repair/upgrade with `!toolrepair`/`!toolupgrade`.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmtoolbuy', async () => {
    await react('🔧');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    if (sub !== 'buy') {
      const lines = FARM_TOOLS.map((def) => {
        const owned = fm.tool && fm.tool.id === def.id;
        return `${owned ? '✅' : '🛠️'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} — max ${def.maxDur} uses`
          + `${owned ? ` _holding ${clamp(fm.tool.dur)}/${def.maxDur}_` : ''}`;
      }).join('\n');
      await reply(
        `🔧 **FARM TOOLS** — you have ${kc(userDoc.coins)}\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + 'Equip one with `!farmtooluse <id>`. `!toolrepair` restores it, `!toolupgrade` raises its effect.\n'
        + '📖 Farming consumables (fertilizer) are in `!farmshop buy <fertilizer>`.',
        event.messageID,
      );
      return;
    }

    // sub === 'buy'
    const def = farmToolById(args[1]);
    if (!def) {
      await reply('❌ Unknown farm tool. Try `!farmtoolbuy` for the list.', event.messageID);
      return;
    }
    const held = fm.tool && fm.tool.id;
    const heldDef = farmToolById(held);
    if (heldDef && clamp(fm.tool.dur) > 0 && heldDef.id === def.id) {
      await reply(`🔧 You already own the **${def.label}** with ${clamp(fm.tool.dur)}/${def.maxDur} uses. Buy again only if it is broken.`);
      return;
    }
    if (heldDef && def.price < heldDef.price) {
      await reply(`🔧 You have the **${heldDef.label}**. The ${def.label} would be a downgrade, so nothing was charged.`);
      return;
    }

    const cost = def.price;
    const paid = await fee(userDoc, cost, 'farm:buytool');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }
    fm.tool = { id: def.id, dur: def.maxDur };
    await save(userDoc);
    await ledger(userDoc.uid, 'farm:buytool', 0, clamp(userDoc.coins), { tool: def.id, cost });

    await reply(
      `🔧 Bought the **${def.emoji} ${def.label}** for ${kc(cost)}. Durability \`${def.maxDur}/${def.maxDur}\`.\n`
      + '_Equip it with `!farmtooluse hoe`. Repair with `!toolrepair`, upgrade with `!toolupgrade farmtool`.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'farmtooluse',
  aliases: ['useftool'],
  category: 'farming',
  description: '🌾 Equip a farm tool you own — affects growth/yield and spends durability',
  usage: '!farmtooluse <tool>',
  hint: 'Equips a farm tool from your inventory. It applies to planting/harvesting while you have it. Unequip with `!farmtooluse none`.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmtooluse', async () => {
    await react('🌾');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();
    if (sub === 'none') {
      const old = fm.tool && fm.tool.id ? farmToolById(fm.tool.id) : null;
      fm.tool = { id: '', dur: 0 };
      await save(userDoc);
      await reply(`🌾 ${old ? `${old.emoji} ${old.label}` : 'No tool'} unequipped.`, event.messageID);
      return;
    }
    const def = farmToolById(sub);
    if (!def) {
      await reply('❌ Unknown farm tool. Try `!farmtoolbuy` for the list.', event.messageID);
      return;
    }
    // You must already own it (be "wearing" it), otherwise you cannot equip.
    if (!fm.tool || fm.tool.id !== def.id) {
      // Simpler: tools are single-slot; you must buy it first. Check by the fact
      // the shop keeps one tool slot, so owning = having bought it (id matches).
      await reply(`🛠️ You do not own the **${def.label}**. Buy it with \`!farmtoolbuy ${def.id}\`.`, event.messageID);
      return;
    }
    if (clamp(fm.tool.dur) <= 0) {
      await reply(`🛠️ The **${def.label}** is broken. Repair it with \`!toolrepair\`.`, event.messageID);
      return;
    }
    await save(userDoc);
    await reply(`🌾 Equipped the **${def.emoji} ${def.label}** (dur ${clamp(fm.tool.dur)}/${def.maxDur}).`, event.messageID);
  }),
});



commands.push({
  name: 'farmcontract',
  aliases: ['farmorders'],
  category: 'farming',
  description: '📋 Accept and claim NPC crop contracts for coin, XP and stones',
  usage: '!farmcontract [list|accept <id>|claim|cancel]',
  hint: 'Contracts need crops in your barn, have a time limit and can only be claimed once. Completed ids are remembered.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'farmcontract', async () => {
    await react('📋');
    const fm = s(userDoc).farm;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'list' || !sub) {
      const lines = FARM_CONTRACTS.map((c) => {
        const locked = clamp(fm.level) < c.level ? '🔒' : '🛒';
        const done = fm.completedContracts.includes(c.id) ? ' ✅' : '';
        const active = fm.activeContract && fm.activeContract.id === c.id ? ' ▶' : '';
        return `${locked} **${c.title}** \`${c.id}\` — ${kc(c.reward)} · ${num(c.xp)} XP · ${num(c.stones)} stones${done}${active}`;
      }).join('\n');
      await reply(
        `📋 **FARM CONTRACTS** — farm level ${clamp(fm.level)}\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + `Accept: \`!farmcontract accept <id>\`\n`
        + `Claim: \`!farmcontract claim\`\n`
        + `Active: ${fm.activeContract ? `${fm.activeContract.title} — ${secs(Date.now() - Date.parse(fm.activeContract.acceptedAt))} elapsed / ${secs(fm.activeContract.ttl)}` : '_none_'}`,
        event.messageID,
      );
      return;
    }

    if (sub === 'accept') {
      const def = farmContractById(args[1]);
      if (!def) {
        await reply('❌ Unknown contract. Try `!farmcontract list`.', event.messageID);
        return;
      }
      if (fm.completedContracts.includes(def.id)) {
        await reply(`📋 You already completed **${def.title}**. Pick another contract.`, event.messageID);
        return;
      }
      if (fm.activeContract) {
        await reply(`📋 You already have **${fm.activeContract.title}**. Claim or cancel it first.`, event.messageID);
        return;
      }
      if (clamp(fm.level) < def.level) {
        await reply(`📋 **${def.title}** needs farm level ${def.level}. You are at ${clamp(fm.level)}.`, event.messageID);
        return;
      }
      fm.activeContract = {
        id: def.id,
        title: def.title,
        acceptedAt: new Date().toISOString(),
        ttl: def.ttl,
        need: def.need,
        reward: def.reward,
        xp: def.xp,
        stones: def.stones,
      };
      await save(userDoc);
      await ledger(userDoc.uid, 'farm:contractaccept', 0, clamp(userDoc.coins), { contract: def.id });
      await reply(
        `📋 **${def.title}** accepted.\n`
        + `Deliver: ${def.need.map((n) => `${n.qty}x ${n.crop}`).join(' + ')}\n`
        + `Reward: ${kc(def.reward)} · ${num(def.xp)} XP · ${num(def.stones)} stones\n`
        + `Expires in \`${secs(def.ttl)}\`. Claim with \`!farmcontract claim\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'cancel') {
      if (!fm.activeContract) {
        await reply('📋 You have no active contract.', event.messageID);
        return;
      }
      const old = fm.activeContract;
      fm.activeContract = null;
      await save(userDoc);
      await reply(`📋 **${old.title}** cancelled. The crops stay in your barn.`, event.messageID);
      return;
    }

    if (sub === 'claim') {
      const c = fm.activeContract;
      if (!c) {
        await reply('📋 No active contract. Try `!farmcontract list`.', event.messageID);
        return;
      }
      const def = farmContractById(c.id);
      if (!def) {
        fm.activeContract = null;
        await save(userDoc);
        await reply('📋 That contract no longer exists. It has been cleared.', event.messageID);
        return;
      }
      const acceptedAt = Date.parse(c.acceptedAt);
      if (!Number.isFinite(acceptedAt) || Date.now() - acceptedAt > clamp(c.ttl || def.ttl)) {
        fm.activeContract = null;
        await save(userDoc);
        await reply(`📋 **${def.title}** expired. The crops stay yours. Pick a new contract.`, event.messageID);
        return;
      }
      const missing = contractMissing(fm, def);
      if (missing.length) {
        await reply(`📋 You are short: ${missing.join(', ')}.\n_Ship them with \`!farmsell\` first if you meant to sell, or plant more._`, event.messageID);
        return;
      }
      for (const need of def.need) fm.crops[need.crop] = clamp(fm.crops[need.crop]) - clamp(need.qty);

      const paid = await give(userDoc, def.reward, 'farm:contract', { contract: def.id });
      const ups = gain(fm, def.xp);
      fm.stones = clamp(fm.stones) + def.stones;
      fm.completedContracts = Array.isArray(fm.completedContracts) ? fm.completedContracts : [];
      if (!fm.completedContracts.includes(def.id)) fm.completedContracts.push(def.id);
      fm.activeContract = null;
      fm.lastContractAt = new Date().toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'farm:contractclaim', paid, clamp(userDoc.coins), { contract: def.id });

      await reply(
        `📋 **${def.title}** delivered.\n`
        + `💰 ${kc(paid)} · ⭐ ${num(def.xp)} XP${ups ? ` — **farm level ${clamp(fm.level)}!**` : ''}\n`
        + `\u{1FAA8} +${num(def.stones)} stones · wallet ${kc(userDoc.coins)}\n`
        + '📖 Next: `!farmcontract list`.',
        event.messageID,
      );
      return;
    }

    await reply(
      '📋 **FARM CONTRACTS**\n'
      + '`!farmcontract list` · `accept <id>` · `claim` · `cancel`\n'
      + 'Contracts pay coin, XP and stones and can be claimed once.',
      event.messageID,
    );
  }),
});


// ───────────────────────────────────────────────────────────
// OVERHAUL — the hunting loop: map, tracking, traps, companions,
// bosses, crafting, permits and the dex
// ───────────────────────────────────────────────────────────

const HUNT_TRAPS = [
  { id: 'snare', label: 'Snare', emoji: '🪤', price: 1500, boost: 1, rarity: 'common' },
  { id: 'net', label: 'Catching Net', emoji: '🕸️', price: 4000, boost: 1.6, rarity: 'uncommon' },
  { id: 'bigtrap', label: 'Big Trap', emoji: '🪤', price: 9000, boost: 2.2, rarity: 'rare' },
];

function trapById(id) {
  return HUNT_TRAPS.find((t) => t.id === String(id || '').toLowerCase()) || null;
}

const HUNT_COMPANIONS = [
  { id: 'fox', label: 'Fox Companion', emoji: '🦊', cost: 2500, base: 5 },
  { id: 'wolf', label: 'Wolf Companion', emoji: '🐺', cost: 8000, base: 12 },
  { id: 'tiger', label: 'Tiger Companion', emoji: '🐅', cost: 25000, base: 25 },
];

function companionById(id) {
  return HUNT_COMPANIONS.find((c) => c.id === String(id || '').toLowerCase()) || null;
}

const HUNT_CRAFTS = [
  {
    id: 'bone_knife',
    name: 'Bone Knife',
    emoji: '🗡️',
    parts: [
      ['meat', 'rabbit', 2],
      ['skin', 'squirrel', 1],
    ],
    value: 1200,
  },
  {
    id: 'pelt_cloak',
    name: 'Pelt Cloak',
    emoji: '🧥',
    parts: [
      ['skin', 'bear', 2],
      ['meat', 'boar', 1],
    ],
    value: 3500,
  },
  {
    id: 'hunter_bow',
    name: 'Hunter Bow',
    emoji: '🏹',
    parts: [
      ['meat', 'lynx', 2],
      ['skin', 'fox', 2],
    ],
    value: 5000,
  },
];

function huntCraftById(id) {
  return HUNT_CRAFTS.find((c) => c.id === String(id || '').toLowerCase()) || null;
}

const HUNT_BOSSES = ['tiger', 'lion', 'grizzly', 'dragonbaby', 'ikontitanbeast'];

function huntBossById(id) {
  return row(ANIMALS, id);
}

function permitLine(hu) {
  const names = ['Scout', 'Hunter', 'Master Hunter', 'Legend'];
  return `${names[clamp(hu.permit)]} (permit ${clamp(hu.permit)}/3)`;
}

/**
 * The hunting boss: a rare beast, a real chance, and a cooldown so it is an
 * event rather than a money faucet. The payout scales with the beast's meat
 * and skin values, and permit level widens the win chance.
 */
async function legendaryHunt(userDoc, event, hu) {
  const now = Date.now();
  const last = hu.lastBossAt ? Date.parse(hu.lastBossAt) : 0;
  if (Number.isFinite(last) && now - last < 60 * 60 * 1000) {
    return `🐐 The last boss was already hunted. Come back in \`${secs(60 * 60 * 1000 - (now - last))}\`.`;
  }
  if (!hu.licensed) return '🎫 You need a hunting licence first: `!huntstart`.';
  if (!hu.gun.id || (await toolDur(userDoc.uid, hu.gun)) <= 0) {
    return '🔫 You need a working gun: `!huntshop` / `!huntbuy`.';
  }

  const bossId = pick1(HUNT_BOSSES);
  const boss = huntBossById(bossId);
  if (!boss) return '❌ That boss is not in the bestiary.';

  const gun = gear(GUNS, hu.gun.id);
  const chance = Math.min(0.85, 0.3 + clamp(hu.permit) * 0.08 + (gun ? gun.boost / 1000 : 0));
  const won = Math.random() < chance;

  if (won) {
    const reward = Math.floor((boss[2] * 5 + boss[3] * 2) * (1 + clamp(hu.permit) * 0.1));
    const paid = await give(userDoc, reward, 'hunt:legendary', { boss: bossId });
    hu.meat[boss[0]] = clamp(hu.meat[boss[0]]) + 1;
    hu.skins[boss[0]] = clamp(hu.skins[boss[0]]) + 1;
    hu.kills = clamp(hu.kills) + 1;
    hu.bosses = clamp(hu.bosses) + 1;
    hu.lastBossAt = new Date(now).toISOString();
    if (!hu.dex.includes(boss[0])) hu.dex.push(boss[0]);
    if (rarityOf(ANIMALS, boss[0]) > rarityOf(ANIMALS, hu.bestAnimal)) hu.bestAnimal = boss[0];
    const ups = gain(hu, 300 + rarityOf(ANIMALS, boss[0]) * 50);
    await save(userDoc);
    await ledger(userDoc.uid, 'hunt:legendarywin', paid, clamp(userDoc.coins), { boss: bossId });

    return `🐲 **${boss[5]} ${boss[1]} DOWN.**\n`
      + `💰 ${kc(paid)} · meat/skin on the rack · ${num(hu.bosses)} bosses hunted.\n`
      + `⭐ Hunting XP +${300 + rarityOf(ANIMALS, boss[0]) * 50}${ups ? ` — **level ${clamp(hu.level)}!**` : ''}\n`
      + `📖 Cooldown started: \`!legendaryhunt\` in 1h.`;
  }

  const { durability: left } = await spendTool(userDoc.uid, hu.gun);
  const lost = Math.min(clamp(userDoc.coins), 1000);
  if (lost > 0) await take(userDoc, lost, 'hunt:legendaryloss', { boss: bossId });
  hu.lastBossAt = new Date(now).toISOString();
  await save(userDoc);
  await ledger(userDoc.uid, 'hunt:legendaryloss', -lost, clamp(userDoc.coins), { boss: bossId });

  return `🐘 **${boss[5]} ${boss[1]} ESCAPED.**\n`
    + `Gun durability \`${left}/${gun ? gun.dur : 3}\` · lost ${kc(lost)} · ${num(hu.bosses)} bosses hunted.\n`
    + '📖 Try again in an hour, or upgrade your permit/gun.';
}

commands.push({
  name: 'huntmap',
  aliases: ['wildmap'],
  category: 'farming',
  description: '🗺️ Hunting regions, spawn tables and what each one pays',
  usage: '!huntmap',
  hint: 'The map is the progression: low regions give common meat, high regions need a better gun and permit. No command moves you between regions — the gun/permit gates do it.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntmap', async () => {
    await react('🗺️');
    const hu = s(userDoc).hunt;
    const gun = gear(GUNS, hu.gun.id);
    const regions = [
      ['🌳 Old Forest', 'common', 'squirrel, rabbit, fox, deer', 'Pistol', '🟢'],
      ['🏔️ Mountain Ridge', 'uncommon', 'lynx, wolf, coyote, bison', 'Rifle', '🟡'],
      ['🐘 Swamp', 'rare', 'bear, mantis, panther, moose', 'Shotgun', '🟠'],
      ['🏜️ Badlands', 'epic', 'tiger, lion, grizzly', 'Carbine', '🔴'],
      ['🐉 Dragon Roost', 'legendary', 'dragonbaby, ikontitanbeast', 'Railgun', '⚫'],
    ];

    const lines = regions.map(([name, tier, spawns, gunNeed, tag]) => {
      const needRank = rarity.rank(tier) || 0;
      const mine = gun ? rarity.rank(gun.tier || 'common') >= needRank - 1 : false;
      return `${tag} **${name}** — ${spawns}\n   ${gunNeed} · ${tier} spawns${mine ? ' · ✅ your gun is competitive' : ''}`;
    });

    await reply(
      `🗺️ **HUNTING MAP** — permit ${permitLine(hu)}\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n\n`
      + `🔫 Gun: ${gun ? `${gun.label} (boost ${gun.boost})` : '_none — `!huntshop`_'}\n`
      + `🏹 Kills ${num(hu.kills)} · rarest ${row(ANIMALS, hu.rarest)?.[1] || '—'} · dex ${num(hu.dex.length)}/20\n`
      + '📖 Use `!hunting` to shoot; `!hunttrack <animal>` to target one.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'hunttrack',
  aliases: ['trackanimal'],
  category: 'farming',
  description: '🎯 Track an animal for the next hunt — a matching shot pays a bonus',
  usage: '!hunttrack [animal|stop]',
  hint: 'Sets a 15-minute target. The next hunt uses boosted weight for that animal, and a clean hit pays a bonus. `stop` clears it.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'hunttrack', async () => {
    await react('🎯');
    const hu = s(userDoc).hunt;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'stop') {
      hu.track = null;
      await save(userDoc);
      await reply('🎯 Tracking cleared. The next hunt is a normal shot.', event.messageID);
      return;
    }

    if (!args[0]) {
      const current = hu.track && hu.track.id ? hu.track : null;
      const live = current && Date.now() < Date.parse(current.expiresAt);
      await reply(
        `🎯 **TRACKING** — ${live ? `${row(ANIMALS, current.id)?.[1] || current.id} (expires in ${secs(Date.parse(current.expiresAt) - Date.now())})` : '_nothing tracked_'}\n`
        + 'Track with `!hunttrack bear` or clear with `!hunttrack stop`.\n'
        + 'A matching clean shot pays a bonus and consumes the track.',
        event.messageID,
      );
      return;
    }

    const animal = row(ANIMALS, args[0]);
    if (!animal) {
      await reply('❌ Unknown animal. Try `!huntmap` for the bestiary.', event.messageID);
      return;
    }
    hu.track = { id: animal[0], expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
    await save(userDoc);
    await ledger(userDoc.uid, 'hunt:track', 0, clamp(userDoc.coins), { animal: animal[0] });

    await reply(
      `🎯 Now tracking **${animal[5]} ${animal[1]}** for 15 minutes.\n`
      + 'The next hunt weights that animal more heavily. A clean hit pays a bonus.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'hunttrap',
  aliases: ['animaltrap'],
  category: 'farming',
  description: '🪤 Buy, place and check a trap — a trap catches an animal on its own',
  usage: '!hunttrap [list|buy <trap>|place|check]',
  hint: 'Traps have 3 uses. `place` starts the wait, `check` after 10 minutes rolls a catch and spends one use. A broken trap must be replaced.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'hunttrap', async () => {
    await react('🪤');
    const hu = s(userDoc).hunt;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = trapById(args[1]);
      if (!def) {
        await reply('❌ Unknown trap. Try `!hunttrap` for the shop.', event.messageID);
        return;
      }
      const held = hu.trap && hu.trap.id;
      const heldDef = trapById(held);
      if (heldDef && clamp(hu.trap.dur) > 0 && hu.trap.placedAt > 0) {
        await reply(`🪤 Your ${heldDef.label} is still set. Check or clear it first.`, event.messageID);
        return;
      }
      if (heldDef && clamp(hu.trap.dur) > 0 && hu.trap.placedAt <= 0) {
        await reply(`🪤 You already own the **${heldDef.label}** with ${clamp(hu.trap.dur)} uses left. Buy again only if it is broken.`, event.messageID);
        return;
      }
      const paid = await fee(userDoc, def.price, 'hunt:buy trap');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      hu.trap = { id: def.id, dur: 3, placedAt: 0 };
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:buy trap', 0, clamp(userDoc.coins), { trap: def.id, cost: def.price });
      await reply(
        `🪤 Bought the **${def.emoji} ${def.label}** for ${kc(def.price)}. Uses \`3/3\`.\n`
        + 'Place it with `!hunttrap place`, then check after 10 minutes with `!hunttrap check`.',
        event.messageID,
      );
      return;
    }

    if (sub === 'place') {
      if (!hu.trap || !hu.trap.id || clamp(hu.trap.dur) <= 0) {
        await reply('🪤 No working trap. Buy one with `!hunttrap buy <id>`.', event.messageID);
        return;
      }
      if (hu.trap.placedAt > 0) {
        await reply(`🪤 Your trap is already set. Check it after \`${secs(hu.trap.placedAt + 10 * 60 * 1000 - Date.now())}\`.`, event.messageID);
        return;
      }
      hu.trap.placedAt = Date.now();
      await save(userDoc);
      await reply(
        `🪤 **${trapById(hu.trap.id).emoji} ${trapById(hu.trap.id).label}** set.\n`
        + 'Come back in 10 minutes and run `!hunttrap check`.',
        event.messageID,
      );
      return;
    }

    if (sub === 'check') {
      if (!hu.trap || !hu.trap.id || clamp(hu.trap.dur) <= 0) {
        await reply('🪤 No working trap. Buy one with `!hunttrap buy <id>`.', event.messageID);
        return;
      }
      if (hu.trap.placedAt <= 0) {
        await reply('🪤 The trap is not set. Run `!hunttrap place` first.', event.messageID);
        return;
      }
      const readyAt = hu.trap.placedAt + 10 * 60 * 1000;
      if (Date.now() < readyAt) {
        await reply(`🪤 Too early — come back in \`${secs(readyAt - Date.now())}\`.`, event.messageID);
        return;
      }

      const def = trapById(hu.trap.id);
      const shot = drawAnimal({ boost: def ? def.boost : 1 });
      hu.trap.dur = clamp(hu.trap.dur) - 1;
      hu.trap.placedAt = 0;

      const caught = Math.random() < 0.6;
      if (caught) {
        hu.meat[shot[0]] = clamp(hu.meat[shot[0]]) + 1;
        hu.skins[shot[0]] = clamp(hu.skins[shot[0]]) + 1;
        hu.kills = clamp(hu.kills) + 1;
        if (rarityOf(ANIMALS, shot[0]) > rarityOf(ANIMALS, hu.rarest)) hu.rarest = shot[0];
        if (!hu.dex.includes(shot[0])) hu.dex.push(shot[0]);
        if (rarityOf(ANIMALS, shot[0]) > rarityOf(ANIMALS, hu.bestAnimal)) hu.bestAnimal = shot[0];
        const ups = gain(hu, 20 + Math.round(shot[2] / 100));
        await scoreHuntTournament(userDoc, event, shot[2] + shot[3]);
        await save(userDoc);
        await ledger(userDoc.uid, 'hunt:trap', 0, clamp(userDoc.coins), { animal: shot[0] });
        await reply(
          `🪤 The trap holds a **${shot[5]} ${shot[1]}**!\n`
          + `Meat ${kc(shot[2])} · skin ${kc(shot[3])} · \`!huntsell ${shot[0]} 1\`\n`
          + `Trap uses left: \`${clamp(hu.trap.dur)}/3\`${ups ? ` · 📈 **Hunting level ${clamp(hu.level)}!**` : ''}`,
          event.messageID,
        );
        return;
      }

      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:trap', 0, clamp(userDoc.coins), { empty: true });
      await reply(
        '🪤 The trap is empty.\n'
        + `It held nothing. Uses left: \`${clamp(hu.trap.dur)}/3\`.\n`
        + 'Reset it with `!hunttrap place`.',
        event.messageID,
      );
      return;
    }

    const lines = HUNT_TRAPS.map((def) => {
      const owned = hu.trap && hu.trap.id === def.id;
      return `${owned ? '✅' : '\u{1F6E0}'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} · boost x${def.boost} · ${def.rarity}`
        + `${owned ? ` _uses \u{1F50B}${clamp(hu.trap.dur)}/3_` : ''}`;
    }).join('\n');
    const set = hu.trap && hu.trap.id ? trapById(hu.trap.id) : null;
    const state = set
      ? (hu.trap.placedAt > 0 ? `set, ready in ${secs(Math.max(0, hu.trap.placedAt + 10 * 60 * 1000 - Date.now()))}` : `not set, ${clamp(hu.trap.dur)}/3 uses`)
      : '_no trap_';

    await reply(
      `🪤 **TRAP SHOP** — you have ${kc(userDoc.coins)}\n`
      + '· · · · · · ·\n'
      + `${lines}\n\n`
      + `Current: ${set ? `${set.emoji} ${set.label}` : '_none_'} — ${state}\n`
      + '_Buy, place, wait 10 minutes, check._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntcompanion',
  aliases: ['huntingpet'],
  category: 'farming',
  description: '🐺 Adopt, feed and train a hunting companion',
  usage: '!huntcompanion [status|adopt <id>|feed|train]',
  hint: 'A companion is a tracked beast that boosts your next hunt when fed. Train it with coin for levels. It does not replace the pet system in module 4.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntcompanion', async () => {
    await react('🐺');
    const hu = s(userDoc).hunt;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'adopt') {
      const def = companionById(args[1]);
      if (!def) {
        await reply('❌ Unknown companion. Try `!huntcompanion` for the pack.', event.messageID);
        return;
      }
      if (hu.companion && hu.companion.id === def.id && clamp(hu.companion.level) > 1) {
        await reply(`🐺 You already have a level ${clamp(hu.companion.level)} ${def.label}. Train it instead.`, event.messageID);
        return;
      }
      const paid = await fee(userDoc, def.cost, 'hunt:adopt companion');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      hu.companion = { id: def.id, level: 1, xp: 0, fedUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() };
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:adopt companion', 0, clamp(userDoc.coins), { companion: def.id, cost: def.cost });
      await reply(
        `🐺 Adopted the **${def.emoji} ${def.label}** for ${kc(def.cost)}.\n`
        + 'Feed it with `!huntcompanion feed` and train it with `!huntcompanion train`.\n'
        + 'A fed companion adds +5 to your next hunt weight.',
        event.messageID,
      );
      return;
    }

    if (sub === 'feed') {
      if (!hu.companion || !hu.companion.id) {
        await reply('🐺 You have no companion. Adopt one with `!huntcompanion adopt <id>`.', event.messageID);
        return;
      }
      const def = companionById(hu.companion.id);
      const cost = 250;
      const paid = await fee(userDoc, cost, 'hunt:feed companion');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      hu.companion.fedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:feed companion', -cost, clamp(userDoc.coins), { companion: hu.companion.id });
      await reply(
        `🍖 ${def ? `🐺 ${def.label}` : 'Companion'} fed for ${kc(cost)}.\n`
        + 'It is fed for 24h and gives +5 hunt weight on your next shot.',
        event.messageID,
      );
      return;
    }

    if (sub === 'train') {
      if (!hu.companion || !hu.companion.id) {
        await reply('🐺 You have no companion. Adopt one with `!huntcompanion adopt <id>`.', event.messageID);
        return;
      }
      const def = companionById(hu.companion.id);
      let level = clamp(hu.companion.level);
      if (level >= 25) {
        await reply('🐺 This companion is max level (25).', event.messageID);
        return;
      }
      const cost = 1000 * level;
      const paid = await fee(userDoc, cost, 'hunt:train companion');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      hu.companion.xp = clamp(hu.companion.xp) + 100;
      while (clamp(hu.companion.xp) >= 100 * level && level < 25) {
        hu.companion.xp = clamp(hu.companion.xp) - 100 * level;
        level += 1;
        hu.companion.level = level;
      }
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:train companion', -cost, clamp(userDoc.coins), { companion: hu.companion.id, level: hu.companion.level });
      await reply(
        `✨ ${def ? `🐺 ${def.label}` : 'Companion'} is now level **${clamp(hu.companion.level)}** for ${kc(cost)}.\n`
        + `XP: ${num(hu.companion.xp)}. Higher levels add more hunt weight.`,
        event.messageID,
      );
      return;
    }

    const def = hu.companion && hu.companion.id ? companionById(hu.companion.id) : null;
    const fed = hu.companion && hu.companion.fedUntil && Date.now() < Date.parse(hu.companion.fedUntil);
    await reply(
      `🐺 **HUNTING COMPANION**\n`
      + '· · · · · · ·\n'
      + (def
        ? `${def.emoji} **${def.label}** — level ${clamp(hu.companion.level)} · XP ${num(hu.companion.xp)} · ${fed ? '🍖 fed (24h)' : '🥫 needs feed'}`
        : '_none — adopt a fox, wolf or tiger_')
      + '\n\n'
      + '🛒 Adopt: `!huntcompanion adopt wolf`\n'
      + '🍖 Feed: `!huntcompanion feed` (250)\n'
      + '✨ Train: `!huntcompanion train` (1000 x level)\n'
      + '📖 A fed companion adds +5 to the next hunt\'s weight.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'legendaryhunt',
  aliases: ['legendary', 'bosshunt'],
  category: 'farming',
  description: '🐉 Hunt a rare boss beast for a large payout — 1h cooldown',
  usage: '!legendaryhunt',
  hint: 'A real boss roll with a chance to win. The payout scales with the beast and your permit; a loss still costs gun durability and a small purse. `huntboss` in the RPG module is a separate command.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'legendaryhunt', async () => {
    await react('🐉');
    const hu = s(userDoc).hunt;
    const msg = await legendaryHunt(userDoc, event, hu);
    await reply(msg, event.messageID);
  }),
});

commands.push({
  name: 'huntcraft',
  aliases: ['wildcraft'],
  category: 'farming',
  description: '🔨 Craft hunter gear from meat and skins',
  usage: '!huntcraft [list|craft <id>]',
  hint: 'Each recipe consumes real meat/skin and adds the item to your crafts. Crafted gear has a sale value shown by `!huntcraft list`.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntcraft', async () => {
    await react('🔨');
    const hu = s(userDoc).hunt;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'list' || !sub) {
      const lines = HUNT_CRAFTS.map((c) => {
        const parts = c.parts.map(([kind, id, qty]) => `${qty}x ${kind} ${id}`).join(' + ');
        return `${c.emoji} **${c.name}** \`${c.id}\` — ${parts} → worth ${kc(c.value)}`;
      }).join('\n');
      const owned = Object.entries(hu.crafts)
        .filter(([, qty]) => clamp(qty) > 0)
        .map(([id, qty]) => {
          const c = huntCraftById(id);
          return `${c ? `🧰 ${c.emoji} ${c.name}` : '🧰 ' + id} x${num(qty)}`;
        });
      await reply(
        `🔨 **HUNT CRAFTING** — you hold ${num(hu.kills)} kills\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + `Crafted: ${owned.length ? owned.join(' · ') : '_nothing yet_'}\n`
        + 'Craft with `!huntcraft craft bone_knife`.',
        event.messageID,
      );
      return;
    }

    if (sub === 'craft') {
      const def = huntCraftById(args[1]);
      if (!def) {
        await reply('❌ Unknown recipe. Try `!huntcraft list`.', event.messageID);
        return;
      }
      const missing = [];
      for (const [kind, id, qty] of def.parts) {
        const bucket = kind === 'meat' ? hu.meat : hu.skins;
        const have = clamp(bucket[id]);
        if (have < qty) missing.push(`${qty - have} more ${kind} ${id}`);
      }
      if (missing.length) {
        await reply(`🔨 You are short: ${missing.join(', ')}.`, event.messageID);
        return;
      }
      for (const [kind, id, qty] of def.parts) {
        const bucket = kind === 'meat' ? hu.meat : hu.skins;
        bucket[id] = clamp(bucket[id]) - qty;
      }
      hu.crafts[def.id] = clamp(hu.crafts[def.id]) + 1;
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:craft', 0, clamp(userDoc.coins), { craft: def.id });
      await reply(
        `🔨 Crafted **${def.emoji} ${def.name}** (x${clamp(hu.crafts[def.id])}).\n`
        + `Consumed: ${def.parts.map(([kind, id, qty]) => `${qty}x ${kind} ${id}`).join(' + ')}\n`
        + `Sale value: ${kc(def.value)}`,
        event.messageID,
      );
      return;
    }

    await reply('🔨 **HUNT CRAFTING**\n`!huntcraft list` · `craft <id>`', event.messageID);
  }),
});

commands.push({
  name: 'huntlicense',
  aliases: ['hunterpermit', 'permit'],
  category: 'farming',
  description: '🪪 Check or upgrade your hunting permit level',
  usage: '!huntlicense [upgrade]',
  hint: 'Permit 0 starts after `!huntstart`. Levels 1–3 widen boss odds and high-tier access. Upgrading costs K-Cash and is permanent for this hunt loop.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntlicense', async () => {
    await react('🪪');
    const hu = s(userDoc).hunt;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'upgrade') {
      if (!hu.licensed) {
        await reply('🎫 Buy a licence first: `!huntstart` costs 1k.', event.messageID);
        return;
      }
      if (clamp(hu.permit) >= 3) {
        await reply('🪪 Your permit is maxed (3/3, Legend).', event.messageID);
        return;
      }
      const next = clamp(hu.permit) + 1;
      const cost = 5000 * next;
      const paid = await fee(userDoc, cost, 'hunt:permit');
      if (!paid.ok) {
        await reply(`${paid.reason}\n_Next permit: ${kc(cost)}._`, event.messageID);
        return;
      }
      hu.permit = next;
      await save(userDoc);
      await ledger(userDoc.uid, 'hunt:permit', 0, clamp(userDoc.coins), { permit: next, cost });
      await reply(
        `🪪 **Permit ${next}/3 — ${['Scout', 'Hunter', 'Master Hunter', 'Legend'][next]}** for ${kc(cost)}.\n`
        + `Boss chance +${8 * next}% total. High-tier access widened.`,
        event.messageID,
      );
      return;
    }

    const names = ['Scout', 'Hunter', 'Master Hunter', 'Legend'];
    await reply(
      `🪪 **HUNTING PERMIT** — ${names[clamp(hu.permit)]} (${clamp(hu.permit)}/3)\n`
      + '· · · · · · ·\n'
      + `Licence: ${hu.licensed ? '✅ held' : '❌ none — `!huntstart` 1k'}\n`
      + `Boss chance bonus: +${clamp(hu.permit) * 8}%\n`
      + 'Upgrade with `!huntlicense upgrade`.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'huntcollection',
  aliases: ['wilddex'],
  category: 'farming',
  description: '📖 Your hunting dex and best beast',
  usage: '!huntcollection',
  hint: 'Every animal you have meat or skin for counts once. The dex is 20 animals; rare entries are the flex.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'huntcollection', async () => {
    await react('📖');
    const hu = s(userDoc).hunt;
    const seen = new Set(hu.dex);
    const missing = ANIMALS.filter((a) => !seen.has(a[0]));
    const best = row(ANIMALS, hu.bestAnimal);
    const lines = ANIMALS.map((a) => {
      const got = seen.has(a[0]);
      return `${got ? '🟢' : '⚪'} ${a[5]} ${a[1]} — ${a[2] && a[3] ? `${kc(a[2])} meat / ${kc(a[3])} skin` : ''}`;
    });

    await reply(
      `📖 **HUNTING DEX** — ${num(seen.size)}/20\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n\n`
      + `Best: ${best ? `${best[5]} ${best[1]}` : '_none yet_'}\n`
      + `Meat/skins worth: ${kc(bagValue(hu.meat, ANIMALS, 2) + bagValue(hu.skins, ANIMALS, 3))}\n`
      + `Missing: ${num(missing.length)} — ${missing.slice(0, 5).map((a) => a[1]).join(', ')}${missing.length > 5 ? '…' : ''}`,
      event.messageID,
    );
  }),
});


// ───────────────────────────────────────────────────────────
// OVERHAUL — fishing: map, bait, boats, aquaculture, contracts, dex
// ───────────────────────────────────────────────────────────

const FISH_BAIT = [
  { id: 'worm', label: 'Worm', emoji: '🪱', price: 100, boost: 1, rarity: 'common' },
  { id: 'lure', label: 'Metal Lure', emoji: '🪝', price: 800, boost: 1.5, rarity: 'uncommon' },
  { id: 'chum', label: 'Chum Sack', emoji: '🥩', price: 2500, boost: 2, rarity: 'rare' },
];

function baitById(id) {
  return FISH_BAIT.find((b) => b.id === String(id || '').toLowerCase()) || null;
}

const FISH_BOATS = [
  { id: 'skiff', label: 'Skiff', emoji: '⛵', price: 20000, boost: 1.25 },
  { id: 'trawler', label: 'Trawler', emoji: '🛥️', price: 60000, boost: 1.4 },
  { id: 'mothership', label: 'Mothership', emoji: '🚢', price: 150000, boost: 1.6 },
];

function boatById(id) {
  return FISH_BOATS.find((b) => b.id === String(id || '').toLowerCase()) || null;
}

/** The equipped boat, if owned, in date and still usable. */
function activeBoat(fi, now = Date.now()) {
  const b = fi && fi.boat;
  if (!b || !b.id || clamp(b.dur) <= 0) return null;
  const expires = b.expiresAt ? Date.parse(b.expiresAt) : 0;
  if (!Number.isFinite(expires) || expires <= now) return null;
  return boatById(b.id);
}

const FISH_TANKS = [
  { id: 'tank_small', label: 'Small Tank', emoji: '🫙', cost: 3000, every: 60 * 60 * 1000, fish: 'sardine' },
  { id: 'tank_pond', label: 'Pond Tank', emoji: '💧', cost: 10000, every: 2 * 60 * 60 * 1000, fish: 'carp' },
  { id: 'tank_deep', label: 'Deep Tank', emoji: '🌊', cost: 30000, every: 4 * 60 * 60 * 1000, fish: 'tuna' },
];

function tankById(id) {
  return FISH_TANKS.find((t) => t.id === String(id || '').toLowerCase()) || null;
}

/**
 * Collect aquaculture output, capped at a day of missed intervals. Tanks are
 * keyed like livestock so the shape is familiar and old accounts can backfill.
 */
function collectTanks(fi, now = Date.now(), onlyId = '') {
  const lines = [];
  let count = 0;
  for (const def of FISH_TANKS) {
    if (onlyId && def.id !== String(onlyId).toLowerCase()) continue;
    const row = fi.tanks[def.id];
    if (!row || clamp(row.qty) <= 0) continue;
    const elapsed = now - (Number(row.lastCollect) || 0);
    const due = Math.floor(elapsed / def.every);
    if (due <= 0) continue;
    const capped = Math.min(due, 24);
    const mult = 1 + (clamp(row.level) - 1) * 0.25;
    const qty = Math.round(capped * mult);
    fi.catch[def.fish] = clamp(fi.catch[def.fish]) + qty;
    row.lastCollect = now;
    count += qty;
    lines.push(`${def.emoji} ${def.label} x${clamp(row.qty)} → **${def.fish}** x${num(qty)}`);
  }
  return { count, lines };
}

const FISH_CONTRACTS = [
  {
    id: 'sardine_run',
    title: 'Sardine Run',
    need: [{ fish: 'sardine', qty: 20 }],
    reward: 2000,
    xp: 120,
    ttl: 2 * 60 * 60 * 1000,
    level: 1,
  },
  {
    id: 'tuna_delivery',
    title: 'Tuna Delivery',
    need: [{ fish: 'tuna', qty: 5 }],
    reward: 8000,
    xp: 400,
    ttl: 3 * 60 * 60 * 1000,
    level: 10,
  },
  {
    id: 'megalodon_proof',
    title: 'Megalodon Proof',
    need: [{ fish: 'megalodon', qty: 1 }],
    reward: 25000,
    xp: 1000,
    ttl: 6 * 60 * 60 * 1000,
    level: 25,
  },
];

function fishContractById(id) {
  return FISH_CONTRACTS.find((c) => c.id === String(id || '').toLowerCase()) || null;
}

function fishContractMissing(fi, contract) {
  const missing = [];
  for (const need of contract.need) {
    const have = clamp(fi.catch[need.fish]);
    if (have < clamp(need.qty)) missing.push(`${need.qty - have} more ${need.fish}`);
  }
  return missing;
}

commands.push({
  name: 'fishmap',
  aliases: ['fishingmap'],
  category: 'farming',
  description: '🗺️ Fishing waters, spawn tables and rod/boat requirements',
  usage: '!fishmap',
  hint: 'The water map is the progression: common waters pay coin, deep waters need a better rod and boat. No command moves you — gear and level gate the rare spawns.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishmap', async () => {
    await react('🗺️');
    const fi = s(userDoc).fish;
    const rod = gear(RODS, fi.rod.id);
    const boat = activeBoat(fi);
    const waters = [
      ['🌊 Shoreline', 'common', 'sardine, shrimp, anchovy, mackerel', 'Basic Rod', '🟢'],
      ['🌲 River Bend', 'uncommon', 'bass, perch, carp, sturgeon', 'Carbon Rod', '🟡'],
      ['🐋 Open Water', 'rare', 'tuna, shark, swordfish, whale', 'Pro Rod', '🟠'],
      ['🦈 Abyssal Shelf', 'epic', 'barracuda, megalodon, ikonfish', 'Deep Rod', '🔴'],
      ['🌌 The Trench', 'divine', 'ikonfish', 'iKon Rod', '⚫'],
    ];

    const lines = waters.map(([name, tier, spawns, rodNeed, tag]) => {
      const needRank = rarity.rank(tier) || 0;
      const mine = rod ? rarity.rank(rod.tier || 'common') >= needRank - 1 : false;
      return `${tag} **${name}** — ${spawns}\n   ${rodNeed} · ${tier} spawns${mine ? ' · ✅ your rod is competitive' : ''}`;
    });

    await reply(
      `🗺️ **FISHING MAP** — level ${clamp(fi.level)}\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n\n`
      + `🪝 Rod: ${rod ? `${rod.label} (boost ${rod.boost})` : '_none — `!fishstart`_'}\n`
      + `⛵ Boat: ${boat ? `${boat.emoji} ${boat.label} (active)` : '_none — `!fishboat`_'}\n`
      + `🐟 Cooler ${num(bagValue(fi.catch, FISH, 2))} · dex ${num(fi.dex.length)}/20\n`
      + '📖 Cast with `!fishing`; use `!fishbait` to change the draw.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishbait',
  aliases: ['baitshop'],
  category: 'farming',
  description: '🪝 Buy bait that changes the next cast\'s odds',
  usage: '!fishbait [list|buy <bait> [qty]]',
  hint: 'One bait is consumed per cast and adds its weight boost to the rod. Bait is a stock on the fisher, not a tool, so it never wears out.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishbait', async () => {
    await react('🪝');
    const fi = s(userDoc).fish;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = baitById(args[1]);
      if (!def) {
        await reply('❌ Unknown bait. Try `!fishbait` for the shop.', event.messageID);
        return;
      }
      const qty = clamp(args[2]) || 1;
      if (qty > 100) {
        await reply('❌ One order is capped at 100 bait. The cooler has limits.', event.messageID);
        return;
      }
      const cost = def.price * qty;
      const paid = await fee(userDoc, cost, 'fish:buy bait');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      fi.bait[def.id] = clamp(fi.bait[def.id]) + qty;
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:buy bait', 0, clamp(userDoc.coins), { bait: def.id, qty, cost });
      await reply(
        `🪝 Bought **${qty}x ${def.emoji} ${def.label}** for ${kc(cost)}.\n`
        + `You hold ${num(clamp(fi.bait[def.id]))}. The next cast uses the best bait you own.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'craft') {
      // Farm -> fishing integration: farm produce + a little fish bycatch
      // become chum. This is a real conversion between two subsystems using
      // the same farm/fish blocks, not a second store.
      const fm2 = st.farm;
      const crops = fm2 && fm2.crops ? fm2.crops : {};
      const wheat = clamp(crops.wheat) + clamp(crops.corn) + clamp(crops.potato);
      const bycatch = clamp(fi.catch.bass) + clamp(fi.catch.carp) + clamp(fi.catch.sardine);
      // 4 units of produce (or equivalent fish) per chum sack.
      const makeable = Math.floor((wheat + bycatch) / 4);
      if (!makeable) {
        await reply(
          '🪝 Nothing to craft into chum. Farm crops (`!harvest`) or fish bycatch make the base.\n'
          + '_Sell the surplus with `!farmsell` / `!fishsell` instead._',
          event.messageID,
        );
        return;
      }
      const add = clamp(args[1]) || 1;
      if (add > makeable) {
        await reply(`🪝 Can only craft ${makeable} chum from your current produce.`, event.messageID);
        return;
      }
      let remaining = add * 4;
      for (const id of ['wheat', 'corn', 'potato']) {
        if (remaining <= 0) break;
        const have = clamp(crops[id]);
        const takeNow = Math.min(have, remaining);
        fm2.crops[id] = have - takeNow;
        remaining -= takeNow;
      }
      let fishRem = add;
      for (const id of ['bass', 'carp', 'sardine']) {
        if (fishRem <= 0) break;
        const have = clamp(fi.catch[id]);
        const takeNow = Math.min(have, fishRem);
        fi.catch[id] = have - takeNow;
        fishRem -= takeNow;
      }
      fi.bait.chum = clamp(fi.bait.chum) + add;
      await save(userDoc);

      await reply(
        `🪝 **CRAFTED CHUM**\n`
        + '· · · · · · ·\n'
        + `🥩 ${add}× Chum Sack (boost x2)\n`
        + `🌾 Consumed farm produce + a little fish bycatch.\n`
        + '_Sell surplus first with `!farmsell` / `!fishsell` if you would rather have coins._',
        event.messageID,
      );
      return;
    }

    const lines = FISH_BAIT.map((def) => {
      const owned = clamp(fi.bait[def.id]) > 0;
      return `${owned ? '🟢' : '⚪'} **${def.emoji} ${def.label}** \`${def.id}\` — ${kc(def.price)} · boost x${def.boost} · ${def.rarity}`
        + `${owned ? ` _holding ${num(clamp(fi.bait[def.id]))}_` : ''}`;
    }).join('\n');
    const best = Object.entries(fi.bait)
      .filter(([, q]) => clamp(q) > 0)
      .map(([id]) => baitById(id))
      .filter(Boolean)
      .sort((a, b) => b.boost - a.boost)[0];

    await reply(
      `🪝 **BAIT SHOP** — you have ${kc(userDoc.coins)}\n`
      + '· · · · · · ·\n'
      + `${lines}\n\n`
      + `Best loaded: ${best ? `${best.emoji} ${best.label} (x${best.boost})` : '_none_'}\n`
      + '_Buy with `!fishbait buy chum 5`. One bait is used per cast._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishbreed',
  aliases: ['aquaculture'],
  category: 'farming',
  description: '🐟 Fish tanks that produce fish and can be bred',
  usage: '!fishbreed [list|buy <tank> [qty]|collect [tank]|breed <tank>]',
  hint: 'Tanks produce fish every so often; collect pays what is due, capped at a day. Breeding needs two of one tank and 500 coins, and adds one.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishbreed', async () => {
    await react('🐟');
    const fi = s(userDoc).fish;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = tankById(args[1]);
      if (!def) {
        await reply('❌ Unknown tank. Try `!fishbreed` for the shop.', event.messageID);
        return;
      }
      const qty = clamp(args[2]) || 1;
      if (qty > 20) {
        await reply('❌ You can buy 20 tanks of one type at a time.', event.messageID);
        return;
      }
      const cost = def.cost * qty;
      const paid = await fee(userDoc, cost, 'fish:buy tank');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      const row = fi.tanks[def.id] || { qty: 0, lastCollect: Date.now(), lastBreed: 0, level: 1 };
      row.qty = clamp(row.qty) + qty;
      if (!Number.isFinite(row.lastCollect) || row.lastCollect <= 0) row.lastCollect = Date.now();
      fi.tanks[def.id] = row;
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:buy tank', 0, clamp(userDoc.coins), { tank: def.id, qty, cost });
      await reply(
        `🐟 Bought **${qty}x ${def.emoji} ${def.label}** for ${kc(cost)}.\n`
        + `You now own ${num(row.qty)}. First catch is due in \`${secs(def.every)}\`.\n`
        + 'Collect with `!fishbreed collect`.',
        event.messageID,
      );
      return;
    }

    if (sub === 'collect') {
      const only = args[1] ? tankById(args[1]) : null;
      if (args[1] && !only) {
        await reply('❌ Unknown tank. Try `!fishbreed` for the shop.', event.messageID);
        return;
      }
      const result = collectTanks(fi, Date.now(), only ? only.id : '');
      if (!result.lines.length) {
        const next = FISH_TANKS.map((d) => {
          const row = fi.tanks[d.id];
          if (!row || clamp(row.qty) <= 0) return null;
          const left = Math.max(0, d.every - (Date.now() - (Number(row.lastCollect) || 0)));
          return `${d.emoji} ${d.label}: ${secs(left)}`;
        }).filter(Boolean).join(' · ') || '_no tanks_';
        await reply(`🐟 Nothing is due yet.\n${next}`, event.messageID);
        return;
      }
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:aquaculture', 0, clamp(userDoc.coins), { fish: result.count });
      await reply(
        `🐟 **Aquaculture collected**\n`
        + '· · · · · · ·\n'
        + `${result.lines.join('\n')}\n`
        + `🧊 Cooler: ${num(bagValue(fi.catch, FISH, 2))}\n`
        + 'Sell with `!fishsell`.',
        event.messageID,
      );
      return;
    }

    if (sub === 'breed') {
      const def = tankById(args[1]);
      if (!def) {
        await reply('❌ Unknown tank. Try `!fishbreed` for the shop.', event.messageID);
        return;
      }
      const row = fi.tanks[def.id];
      if (!row || clamp(row.qty) < 2) {
        await reply(`🐟 You need 2 ${def.label} tanks to breed; you have ${row ? num(row.qty) : 0}.`, event.messageID);
        return;
      }
      if (clamp(userDoc.coins) < 500) {
        await reply('🐟 Breeding costs 500. Sell some fish or collect more coins first.', event.messageID);
        return;
      }
      const paid = await fee(userDoc, 500, 'fish:breed tank');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      row.qty = clamp(row.qty) + 1;
      row.lastBreed = Date.now();
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:breed tank', 0, clamp(userDoc.coins), { tank: def.id, qty: row.qty });
      await reply(
        `🐟 **Bred a ${def.label}!** It is now x${num(row.qty)}.\n`
        + 'Paid 500. Collect with `!fishbreed collect`.',
        event.messageID,
      );
      return;
    }

    const rows = FISH_TANKS.map((def) => {
      const row = fi.tanks[def.id];
      const qty = row ? clamp(row.qty) : 0;
      const left = row && qty > 0 ? Math.max(0, def.every - (Date.now() - (Number(row.lastCollect) || 0))) : def.every;
      return `${qty > 0 ? '🟢' : '⚪'} **${def.emoji} ${def.label}** \`${def.id}\` — ${num(qty)} tanks`
        + `${qty > 0 ? ` · next ${secs(left)}` : ` · ${kc(def.cost)} each`} · produces ${def.fish}`;
    });

    await reply(
      `🐟 **AQUACULTURE** — cooler worth ${kc(bagValue(fi.catch, FISH, 2))}\n`
      + '· · · · · · ·\n'
      + `${rows.join('\n')}\n\n`
      + '🛒 Buy: `!fishbreed buy tank_pond 2`\n'
      + '📥 Collect: `!fishbreed collect`\n'
      + '✨ Breed: `!fishbreed breed tank_pond` (2 tanks, 500)',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishboat',
  aliases: ['myboat'],
  category: 'farming',
  description: '⛵ Buy and activate a fishing boat that boosts every cast',
  usage: '!fishboat [list|buy <boat>|use|clear]',
  hint: 'Boats cost K-Cash, have 3 uses and a 24h cast buff. `use` spends one use; `buy` replaces a broken boat. The buff applies on the next `!fishing`.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishboat', async () => {
    await react('⛵');
    const fi = s(userDoc).fish;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'buy') {
      const def = boatById(args[1]);
      if (!def) {
        await reply('❌ Unknown boat. Try `!fishboat` for the shop.', event.messageID);
        return;
      }
      const held = fi.boat && fi.boat.id;
      const heldDef = boatById(held);
      if (heldDef && clamp(fi.boat.dur) > 0 && activeBoat(fi)) {
        await reply(`⛵ You already have an active **${heldDef.label}**. Use or clear it first.`, event.messageID);
        return;
      }
      if (heldDef && clamp(fi.boat.dur) > 0 && !activeBoat(fi)) {
        await reply(`⛵ You already own the **${heldDef.label}** with ${clamp(fi.boat.dur)} uses left. Buy again only if it is broken.`, event.messageID);
        return;
      }
      const paid = await fee(userDoc, def.price, 'fish:buy boat');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }
      fi.boat = { id: def.id, dur: 3, expiresAt: null };
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:buy boat', 0, clamp(userDoc.coins), { boat: def.id, cost: def.price });
      await reply(
        `⛵ Bought the **${def.emoji} ${def.label}** for ${kc(def.price)}. Uses \`3/3\`.\n`
        + 'Activate it with `!fishboat use` for a 24h cast buff.',
        event.messageID,
      );
      return;
    }

    if (sub === 'use') {
      if (activeBoat(fi)) {
        await reply(`⛵ A boat is already active until \`${secs(Date.parse(fi.boat.expiresAt) - Date.now())}\` left.`, event.messageID);
        return;
      }
      if (!fi.boat || !fi.boat.id || clamp(fi.boat.dur) <= 0) {
        await reply('⛵ No active boat. Buy one with `!fishboat buy <id>`.', event.messageID);
        return;
      }
      const owned = boatById(fi.boat.id);
      if (!owned) {
        await reply('⛵ That boat is not in the shop. Buy a fresh one.', event.messageID);
        return;
      }
      fi.boat.dur = clamp(fi.boat.dur) - 1;
      fi.boat.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:use boat', 0, clamp(userDoc.coins), { boat: owned.id, dur: fi.boat.dur });
      await reply(
        `⛵ **${owned.emoji} ${owned.label}** active for 24h — cast boost x${owned.boost}.\n`
        + `Uses left: \`${clamp(fi.boat.dur)}/3\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'clear') {
      if (!fi.boat || !fi.boat.id) {
        await reply('⛵ You have no boat installed.', event.messageID);
        return;
      }
      const old = boatById(fi.boat.id);
      fi.boat = { id: '', dur: 0, expiresAt: null };
      await save(userDoc);
      await reply(`⛵ ${old ? `${old.emoji} ${old.label}` : 'Boat'} removed. The buff is over.`, event.messageID);
      return;
    }

    const lines = FISH_BOATS.map((def) => {
      const owned = fi.boat && fi.boat.id === def.id;
      return `${owned ? '✅' : '\u{1F6E0}'} **${def.emoji} ${def.label}** \`${def.id}\` ${kc(def.price)} · boost x${def.boost}`
        + `${owned ? ` _uses \u{1F50B}${clamp(fi.boat.dur)}/3_` : ''}`;
    }).join('\n');
    const active = activeBoat(fi);

    await reply(
      `⛵ **FISH BOATS** — you have ${kc(userDoc.coins)}\n`
      + '· · · · · · ·\n'
      + `${lines}\n\n`
      + `Active: ${active ? `${active.emoji} ${active.label} (x${active.boost} cast boost)` : '_none_'}\n`
      + '_Buy with `!fishboat buy trawler`, then `!fishboat use`. Cast with `!fishing`._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishcontract',
  aliases: ['fishorders'],
  category: 'farming',
  description: '📋 Accept and claim NPC fish contracts for coin, XP and progress',
  usage: '!fishcontract [list|accept <id>|claim|cancel]',
  hint: 'Contracts need fish in your cooler, have a time limit and can be claimed once. Completed ids are remembered.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishcontract', async () => {
    await react('📋');
    const fi = s(userDoc).fish;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'list' || !sub) {
      const lines = FISH_CONTRACTS.map((c) => {
        const locked = clamp(fi.level) < c.level ? '🔒' : '🛒';
        const done = fi.completedContracts.includes(c.id) ? ' ✅' : '';
        const active = fi.activeContract && fi.activeContract.id === c.id ? ' ▶' : '';
        return `${locked} **${c.title}** \`${c.id}\` — ${kc(c.reward)} · ${num(c.xp)} XP${done}${active}`;
      }).join('\n');
      await reply(
        `📋 **FISH CONTRACTS** — fishing level ${clamp(fi.level)}\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + `Accept: \`!fishcontract accept <id>\`\n`
        + `Claim: \`!fishcontract claim\`\n`
        + `Active: ${fi.activeContract ? `${fi.activeContract.title} — ${secs(Date.now() - Date.parse(fi.activeContract.acceptedAt))} elapsed / ${secs(fi.activeContract.ttl)}` : '_none_'}`,
        event.messageID,
      );
      return;
    }

    if (sub === 'accept') {
      const def = fishContractById(args[1]);
      if (!def) {
        await reply('❌ Unknown contract. Try `!fishcontract list`.', event.messageID);
        return;
      }
      if (fi.completedContracts.includes(def.id)) {
        await reply(`📋 You already completed **${def.title}**. Pick another contract.`, event.messageID);
        return;
      }
      if (fi.activeContract) {
        await reply(`📋 You already have **${fi.activeContract.title}**. Claim or cancel it first.`, event.messageID);
        return;
      }
      if (clamp(fi.level) < def.level) {
        await reply(`📋 **${def.title}** needs fishing level ${def.level}. You are at ${clamp(fi.level)}.`, event.messageID);
        return;
      }
      fi.activeContract = {
        id: def.id,
        title: def.title,
        acceptedAt: new Date().toISOString(),
        ttl: def.ttl,
        need: def.need,
        reward: def.reward,
        xp: def.xp,
      };
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:contractaccept', 0, clamp(userDoc.coins), { contract: def.id });
      await reply(
        `📋 **${def.title}** accepted.\n`
        + `Deliver: ${def.need.map((n) => `${n.qty}x ${n.fish}`).join(' + ')}\n`
        + `Reward: ${kc(def.reward)} · ${num(def.xp)} XP\n`
        + `Expires in \`${secs(def.ttl)}\`. Claim with \`!fishcontract claim\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'cancel') {
      if (!fi.activeContract) {
        await reply('📋 You have no active contract.', event.messageID);
        return;
      }
      const old = fi.activeContract;
      fi.activeContract = null;
      await save(userDoc);
      await reply(`📋 **${old.title}** cancelled. The fish stay in your cooler.`, event.messageID);
      return;
    }

    if (sub === 'claim') {
      const c = fi.activeContract;
      if (!c) {
        await reply('📋 No active contract. Try `!fishcontract list`.', event.messageID);
        return;
      }
      const def = fishContractById(c.id);
      if (!def) {
        fi.activeContract = null;
        await save(userDoc);
        await reply('📋 That contract no longer exists. It has been cleared.', event.messageID);
        return;
      }
      const acceptedAt = Date.parse(c.acceptedAt);
      if (!Number.isFinite(acceptedAt) || Date.now() - acceptedAt > clamp(c.ttl || def.ttl)) {
        fi.activeContract = null;
        await save(userDoc);
        await reply(`📋 **${def.title}** expired. The fish stay yours. Pick a new contract.`, event.messageID);
        return;
      }
      const missing = fishContractMissing(fi, def);
      if (missing.length) {
        await reply(`📋 You are short: ${missing.join(', ')}.\n_Cast more or sell the excess._`, event.messageID);
        return;
      }
      for (const need of def.need) fi.catch[need.fish] = clamp(fi.catch[need.fish]) - clamp(need.qty);

      const paid = await give(userDoc, def.reward, 'fish:contract', { contract: def.id });
      const ups = gain(fi, def.xp);
      fi.completedContracts = Array.isArray(fi.completedContracts) ? fi.completedContracts : [];
      if (!fi.completedContracts.includes(def.id)) fi.completedContracts.push(def.id);
      fi.activeContract = null;
      fi.lastContractAt = new Date().toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'fish:contractclaim', paid, clamp(userDoc.coins), { contract: def.id });

      await reply(
        `📋 **${def.title}** delivered.\n`
        + `💰 ${kc(paid)} · ⭐ ${num(def.xp)} XP${ups ? ` — **fishing level ${clamp(fi.level)}!**` : ''}\n`
        + `🐟 Wallet ${kc(userDoc.coins)}\n`
        + '📖 Next: `!fishcontract list`.',
        event.messageID,
      );
      return;
    }

    await reply(
      '📋 **FISH CONTRACTS**\n'
      + '`!fishcontract list` · `accept <id>` · `claim` · `cancel`\n'
      + 'Contracts pay coin and XP and can be claimed once.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'fishcollection',
  aliases: ['fishdex'],
  category: 'farming',
  description: '📖 Your fishing dex and best fish',
  usage: '!fishcollection',
  hint: 'Every fish species you have caught counts once. The dex is 20 species; the rare entries are the flex.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'fishcollection', async () => {
    await react('📖');
    const fi = s(userDoc).fish;
    const seen = new Set(fi.dex);
    const missing = FISH.filter((f) => !seen.has(f[0]));
    const best = row(FISH, fi.bestFish);
    const lines = FISH.map((f) => {
      const got = seen.has(f[0]);
      return `${got ? '🟢' : '⚪'} ${f[4]} ${f[1]} — ${kc(f[2])}`;
    });

    await reply(
      `📖 **FISHING DEX** — ${num(seen.size)}/20\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n\n`
      + `Best: ${best ? `${best[4]} ${best[1]}` : '_none yet_'}\n`
      + `Cooler worth: ${kc(bagValue(fi.catch, FISH, 2))}\n`
      + `Missing: ${num(missing.length)} — ${missing.slice(0, 5).map((f) => f[1]).join(', ')}${missing.length > 5 ? '…' : ''}`,
      event.messageID,
    );
  }),
});


// ───────────────────────────────────────────────────────────
// OVERHAUL — mining: depth map, shaft exploration, contracts, upgrades,
// guardian bosses, the dex and a real tournament
// ───────────────────────────────────────────────────────────

const MINE_TOURNAMENT_POT = 100000;

const MINE_SHIFTS = [
  { id: 'shallow', label: 'Shallow Diggings', icon: '⛏️', rarity: 'common', ores: ['stone', 'flint', 'coal', 'clay', 'copper'], pick: 'wooden_pick', note: 'Cold rock and old seams. A wooden pick is enough.' },
  { id: 'copper', label: 'Copper Veins', icon: '🟤', rarity: 'uncommon', ores: ['silver', 'gold', 'ruby'], pick: 'iron_pick', note: 'The deep seam starts here. Silver and gold pay the bills.' },
  { id: 'rare', label: 'Rare Depths', icon: '💎', rarity: 'rare', ores: ['sapphire', 'emerald', 'diamond', 'topaz'], pick: 'ruby_pick', note: 'Rare stone waits below the copper. Bring a real pick.' },
  { id: 'underworld', label: 'Underworld', icon: '🌋', rarity: 'epic', ores: ['obsidian', 'voidiron'], pick: 'void_pick', note: 'Heat and pressure. Only the deep picks survive.' },
  { id: 'core', label: 'iKon Core', icon: '⚫', rarity: 'divine', ores: ['netherite', 'ikonium'], pick: 'godpick', note: 'The core of the mountain. This is where bosses live.' },
];

function mineShiftById(id) {
  return MINE_SHIFTS.find((s) => s.id === String(id || '').toLowerCase()) || null;
}

/**
 * Exploration state. `depth` is how far the shaft has been pushed (0-12),
 * `runs` is how many expeditions have been made, and `lastAt` is the last
 * successful run. The object shape is normalised here because older accounts
 * predate the field and strict mode will not invent it for them.
 */
function mineExploration(mi) {
  if (!mi.exploration || typeof mi.exploration !== 'object') mi.exploration = { depth: 0, runs: 0, lastAt: null };
  if (!Number.isFinite(mi.exploration.depth)) mi.exploration.depth = 0;
  if (!Number.isFinite(mi.exploration.runs)) mi.exploration.runs = 0;
  if (!mi.exploration.lastAt) mi.exploration.lastAt = null;
  return mi.exploration;
}

/**
 * The shaft record: `id` is the deepest shift reached, `dur` is the depth.
 * This is terrain, not equipment — it has no durability and is never sold.
 */
function mineShaft(mi) {
  if (!mi.shaft || typeof mi.shaft !== 'object') mi.shaft = { id: '', dur: 0 };
  if (!Number.isFinite(mi.shaft.dur)) mi.shaft.dur = 0;
  return mi.shaft;
}

/** The pick with the mine upgrade folded into its rare-weight boost. */
function mineBoostedPick(mi, pick) {
  return { ...pick, boost: pick.boost + clamp(mi.upgrade) * 1.5 };
}

/** Ore pulled in one action, before any tool weight. */
function mineOreAmount(mi, base) {
  return Math.max(1, Math.round(base * (1 + clamp(mi.upgrade) * 0.12)));
}

/** Record an ore in the dex and advance the best-ore marker. */
function noteOre(mi, ore) {
  if (rarityOf(ORES, ore[0]) > rarityOf(ORES, mi.bestOre)) mi.bestOre = ore[0];
  if (!Array.isArray(mi.dex)) mi.dex = [];
  if (!mi.dex.includes(ore[0])) mi.dex.push(ore[0]);
}

const MINE_CONTRACTS = [
  {
    id: 'coal_run',
    title: 'Coal Run',
    need: [{ ore: 'coal', qty: 20 }],
    reward: 2500,
    xp: 150,
    stones: 1,
    ttl: 2 * 60 * 60 * 1000,
    level: 1,
  },
  {
    id: 'iron_delivery',
    title: 'Iron Delivery',
    need: [
      { ore: 'iron', qty: 10 },
      { ore: 'silver', qty: 5 },
    ],
    reward: 6000,
    xp: 350,
    stones: 2,
    ttl: 3 * 60 * 60 * 1000,
    level: 10,
  },
  {
    id: 'core_proof',
    title: 'Core Proof',
    need: [{ ore: 'netherite', qty: 1 }],
    reward: 25000,
    xp: 1000,
    stones: 5,
    ttl: 6 * 60 * 60 * 1000,
    level: 25,
  },
];

function mineContractById(id) {
  return MINE_CONTRACTS.find((c) => c.id === String(id || '').toLowerCase()) || null;
}

function mineContractMissing(mi, contract) {
  const missing = [];
  for (const need of contract.need || []) {
    const have = clamp(mi.ores[need.ore]);
    if (have < clamp(need.qty)) missing.push(`${need.qty - have} more ${need.ore}`);
  }
  return missing;
}

/** The mining board for this group, or null outside a group. */
function miningTournamentBoard(event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  return cache.getPendingGame('minetournament', event.threadID, '');
}

/** Add a dig's value to the live group score. */
async function scoreMiningTournament(userDoc, event, worth) {
  const board = miningTournamentBoard(event);
  if (!board || board.settled || !board.endsAt || Date.now() >= board.endsAt) return;
  board.scores = board.scores && typeof board.scores === 'object' ? board.scores : {};
  const key = String(userDoc.uid);
  board.scores[key] = clamp(board.scores[key]) + Math.round(worth);
  cache.putPendingGame('minetournament', event.threadID, '', board);
}

/** Pay an expired mining tournament lazily, on the next command in the group. */
async function settleMiningTournament(userDoc, event) {
  if (!event.isGroup || !mongo.isReady()) return null;
  const board = miningTournamentBoard(event);
  if (!board || !board.endsAt || Date.now() < board.endsAt || board.settled) return null;

  cache.takePendingGame('minetournament', event.threadID, '');
  const entries = Object.entries(board.scores || {})
    .map(([uid, score]) => ({ uid, score: clamp(score) }))
    .filter((e) => e.score > 0);

  if (!entries.length) return '🏆 _The mining tournament closed with no digs. The pot stays put._';

  entries.sort((a, b) => b.score - a.score);
  const top = entries[0].score;
  const winners = entries.filter((e) => e.score === top);
  const pot = clamp(board.pot) || MINE_TOURNAMENT_POT;
  const share = Math.floor(pot / winners.length);
  const names = [];
  for (const w of winners) {
    const doc = await payoutFor(w.uid);
    if (doc) {
      await give(doc, share, 'mine:tournament', { score: top });
      names.push(doc.name);
    }
  }
  const remainder = pot - share * winners.length;
  if (remainder > 0 && winners.length) {
    const winnerDoc = await payoutFor(winners[0].uid);
    if (winnerDoc) await give(winnerDoc, remainder, 'mine:tournament', { remainder: true });
  }
  return `🏆 **Mining tournament over!** ${names.join(' and ')} ${names.length === 1 ? 'takes' : 'take'} ${kc(pot)} for ${num(top)} mined.`
    + `${winners.length > 1 ? ` (${winners.length}-way split.)` : ''}`;
}

commands.push({
  name: 'minemap',
  aliases: ['miningmap'],
  category: 'farming',
  description: '🗺️ Mining depths, ore tables and pick requirements',
  usage: '!minemap',
  hint: 'The depth map is the progression: shallow diggings pay stone, the core pays iKonium. Pick tier and mine upgrade gate the rare finds.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'minemap', async () => {
    await react('🗺️');
    const mi = s(userDoc).mine;
    const pick = gear(PICKS, mi.pick.id);
    const explore = mineExploration(mi);
    const shaft = mineShaft(mi);
    const pickRank = pick ? rarityOf(PICKS, pick.id) : -1;

    const lines = MINE_SHIFTS.map((shift) => {
      const needRank = rarity.rank(shift.rarity);
      const competitive = pickRank >= needRank - 1;
      return `${shift.icon} **${shift.label}** — ${shift.ores.map((id) => row(ORES, id)[1]).join(', ')}\n`
        + `   Needs ${row(PICKS, shift.pick)[1]} · ${shift.rarity} ore${competitive ? ' · ✅ your pick is competitive' : ''}\n`
        + `   _${shift.note}_`;
    }).join('\n');

    await reply(
      `🗺️ **MINING MAP** — you have ${kc(userDoc.coins)}\n`
      + '· · · · · · ·\n'
      + `${lines}\n\n`
      + `⛏️ Pick: ${pick ? `**${pick.label}** \`${clamp(mi.pick.dur)}/${pick.dur}\`` : '_none — `!minebuy wooden_pick`_'}\n`
      + `⬆️ Mine upgrade ${clamp(mi.upgrade)}/5 · level ${clamp(mi.level)}\n`
      + `🕳️ Shaft: ${mineShiftById(shaft.id) ? `${mineShiftById(shaft.id).icon} ${mineShiftById(shaft.id).label}` : '_not explored_'} · depth ${num(explore.depth)}/12\n`
      + `🪨 Dex ${num(mi.dex.length)}/20 · best ${row(ORES, mi.bestOre)?.[1] || '—'} · bosses ${num(mi.bosses)}\n`
      + '📖 `!m` to swing, `!minedig` for the hourly deep dig, `!mineexplore` to push the shaft.\n'
      + '📋 `!minecontract` for NPC orders · `!mineboss` for the guardian.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'mineupgrade',
  aliases: ['upgrademining'],
  category: 'farming',
  description: '⬆️ Pay to raise mining yield/rare-weight upgrades 0→5',
  usage: '!mineupgrade [buy]',
  hint: 'Each level adds 12% ore yield and 1.5 pick rare-weight boost. This is not a pick purchase — `!minebuy` changes the tool.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'mineupgrade', async () => {
    await react('⬆️');
    const mi = s(userDoc).mine;
    const sub = String(args[0] || '').toLowerCase();

    if (sub && sub !== 'buy') {
      await reply(
        `⬆️ **Mining upgrade** — level ${clamp(mi.upgrade)}/5\n`
        + `Yield ${(1 + clamp(mi.upgrade) * 0.12).toFixed(2)}x · rare boost +${(clamp(mi.upgrade) * 1.5).toFixed(1)}\n`
        + `Cost for the next level: ${kc(15000 * (clamp(mi.upgrade) + 1))}\n`
        + '_Buy with `!mineupgrade buy`. Pick purchases are `!minebuy`._',
        event.messageID,
      );
      return;
    }

    if (clamp(mi.upgrade) >= 5) {
      await reply('⬆️ Mining upgrades are maxed at 5/5. Better picks are still available at `!mineshop`.', event.messageID);
      return;
    }

    const cost = 15000 * (clamp(mi.upgrade) + 1);
    const paid = await fee(userDoc, cost, 'mine:upgrade');
    if (!paid.ok) {
      await reply(`${paid.reason}\n_Next mining upgrade: ${kc(cost)}._`, event.messageID);
      return;
    }

    mi.upgrade = clamp(mi.upgrade) + 1;
    await save(userDoc);
    await ledger(userDoc.uid, 'mine:upgrade', 0, clamp(userDoc.coins), { upgrade: mi.upgrade, cost });

    await reply(
      `⬆️ **Mining upgrade ${mi.upgrade}/5** for ${kc(cost)}.\n`
      + `Yield now **${(1 + clamp(mi.upgrade) * 0.12).toFixed(2)}x** · rare boost **+${(clamp(mi.upgrade) * 1.5).toFixed(1)}**.\n`
      + `🪨 Level ${clamp(mi.level)} · ${num(mi.dex.length)}/20 dex.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'mineexplore',
  aliases: ['miningexploration'],
  category: 'farming',
  description: '🕳️ Push the shaft deeper — a timed run with ore, stone and dex progress',
  usage: '!mineexplore',
  hint: 'Spend one pick durability, push the shaft one tier deeper and pull a small haul. Depth raises the rare-ore weight. The two-minute cooldown keeps it a run, not a faucet.',
  cooldown: 120,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'mineexplore', async () => {
    await react('🕳️');
    const st = s(userDoc);
    const mi = st.mine;

    if (!mi.pick.id) {
      await reply('🕳️ No pickaxe. `!mineshop` lists them — wooden is 1k.', event.messageID);
      return;
    }
    const pick = gear(PICKS, mi.pick.id);
    if (!pick || (await toolDur(userDoc.uid, mi.pick)) <= 0) {
      await reply('🕳️ Your pickaxe is broken. `!minebuy` first — you cannot explore with a dead tool.', event.messageID);
      return;
    }

    // Deep-location gate: a rank-based requirement, not a single-loop level.
    // This is what keeps the rare/epic/divine shifts behind real progression.
    // The tier the NEXT depth would open is what is gated, so a player cannot
    // skip a deep zone by starting shallower.
    const { top, rank } = gatherRankOf(st);
    const exploreNow = mineExploration(mi);
    const nextDepth = Math.min(12, clamp(exploreNow.depth) + 1);
    const requiredTier = nextDepth >= 11 ? 'core' : nextDepth >= 9 ? 'underworld' : nextDepth >= 6 ? 'rare' : nextDepth >= 3 ? 'copper' : 'shallow';
    const requiredShift = mineShiftById(requiredTier);
    const gate = LOCATION_TIERS.find((l) => l.id === requiredTier);
    if (requiredShift && gate && top < gate.rank) {
      await reply(
        `🔒 **${requiredShift.label} LOCKED**\n`
        + '· · · · · · ·\n'
        + `Depth ${num(nextDepth)}/12 opens the **${requiredShift.label}** tier, but that zone requires gathering rank ${num(gate.rank)} (you are at ${num(top)} — ${rank.name}).\n`
        + '_Spread XP across farm/fish/hunt/mine with `!gather` to see your combined rank._',
        event.messageID,
      );
      return;
    }

    const { ok: state, durability: left } = await spendTool(userDoc.uid, mi.pick);
    const explore = mineExploration(mi);
    const depth = Math.min(12, clamp(explore.depth) + 1);
    explore.depth = depth;
    explore.runs = clamp(explore.runs) + 1;
    explore.lastAt = new Date().toISOString();

    const shaft = mineShaft(mi);
    const tier = depth >= 11 ? 'core' : depth >= 9 ? 'underworld' : depth >= 6 ? 'rare' : depth >= 3 ? 'copper' : 'shallow';
    shaft.id = tier;
    shaft.dur = depth;

    const found = drawOre(mineBoostedPick(mi, pick));
    const amount = mineOreAmount(mi, rand(1, 3));
    mi.ores[found[0]] = clamp(mi.ores[found[0]]) + amount;
    if (found[0] === 'stone') st.farm.stones = clamp(st.farm.stones) + amount;
    noteOre(mi, found);

    const ups = gain(mi, 30 + depth * 5);
    await scoreMiningTournament(userDoc, event, found[2] * amount);
    await save(userDoc);
    await ledger(userDoc.uid, 'mine:explore', 0, clamp(userDoc.coins), { ore: found[0], qty: amount, depth });

    await reply(
      `🕳️ **Shaft depth ${num(depth)}/12 — ${mineShiftById(tier).label}.\n`
      + `You pulled **${found[4]} ${found[1]}** x${num(amount)}`
      + (found[0] === 'stone' ? ` and banked ${num(amount)} stone.` : '.') + '\n'
      + `Pick durability \`${left}/${pick.dur}\`${state === 'broke' ? ' — **it snapped.**' : ''}\n`
      + `Dex ${num(mi.dex.length)}/20 · best ${row(ORES, mi.bestOre)?.[1] || '—'}\n`
      + `⭐ Mining XP +${num(30 + depth * 5)}${ups ? ` — **mining level ${clamp(mi.level)}!**` : ''}\n`
      + '_Push deeper with `!mineexplore`. Sell with `!minesell`._',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minecontract',
  aliases: ['miningorders'],
  category: 'farming',
  description: '📋 Accept and claim NPC ore contracts for coin, XP and stones',
  usage: '!minecontract [list|accept <id>|claim|cancel]',
  hint: 'Contracts need ore in your pack, have a time limit and can only be claimed once. Completed ids are remembered.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'minecontract', async () => {
    await react('📋');
    const mi = s(userDoc).mine;
    const sub = String(args[0] || '').toLowerCase();

    if (sub === 'list' || !sub) {
      const lines = MINE_CONTRACTS.map((c) => {
        const locked = clamp(mi.level) < c.level ? '🔒' : '🛒';
        const done = mi.completedContracts.includes(c.id) ? ' ✅' : '';
        const active = mi.activeContract && mi.activeContract.id === c.id ? ' ▶' : '';
        return `${locked} **${c.title}** \`${c.id}\` — ${kc(c.reward)} · ${num(c.xp)} XP · ${num(c.stones)} stones${done}${active}`;
      }).join('\n');
      await reply(
        `📋 **MINING CONTRACTS** — mining level ${clamp(mi.level)}\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + `Accept: \`!minecontract accept <id>\`\n`
        + `Claim: \`!minecontract claim\`\n`
        + `Active: ${mi.activeContract ? `${mi.activeContract.title} — ${secs(Date.now() - Date.parse(mi.activeContract.acceptedAt))} elapsed / ${secs(mi.activeContract.ttl)}` : '_none_'}`,
        event.messageID,
      );
      return;
    }

    if (sub === 'accept') {
      const def = mineContractById(args[1]);
      if (!def) {
        await reply('❌ Unknown contract. Try `!minecontract list`.', event.messageID);
        return;
      }
      if (mi.completedContracts.includes(def.id)) {
        await reply(`📋 You already completed **${def.title}**. Pick another contract.`, event.messageID);
        return;
      }
      if (mi.activeContract) {
        await reply(`📋 You already have **${mi.activeContract.title}**. Claim or cancel it first.`, event.messageID);
        return;
      }
      if (clamp(mi.level) < def.level) {
        await reply(`📋 **${def.title}** needs mining level ${def.level}. You are at ${clamp(mi.level)}.`, event.messageID);
        return;
      }
      mi.activeContract = {
        id: def.id,
        title: def.title,
        acceptedAt: new Date().toISOString(),
        ttl: def.ttl,
        need: def.need,
        reward: def.reward,
        xp: def.xp,
        stones: def.stones,
      };
      await save(userDoc);
      await ledger(userDoc.uid, 'mine:contractaccept', 0, clamp(userDoc.coins), { contract: def.id });
      await reply(
        `📋 **${def.title}** accepted.\n`
        + `Deliver: ${def.need.map((n) => `${n.qty}x ${n.ore}`).join(' + ')}\n`
        + `Reward: ${kc(def.reward)} · ${num(def.xp)} XP · ${num(def.stones)} stones\n`
        + `Expires in \`${secs(def.ttl)}\`. Claim with \`!minecontract claim\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'cancel') {
      if (!mi.activeContract) {
        await reply('📋 You have no active contract.', event.messageID);
        return;
      }
      const old = mi.activeContract;
      mi.activeContract = null;
      await save(userDoc);
      await reply(`📋 **${old.title}** cancelled. The ore stays in your pack.`, event.messageID);
      return;
    }

    if (sub === 'claim') {
      const c = mi.activeContract;
      if (!c) {
        await reply('📋 No active contract. Try `!minecontract list`.', event.messageID);
        return;
      }
      const def = mineContractById(c.id);
      if (!def) {
        mi.activeContract = null;
        await save(userDoc);
        await reply('📋 That contract no longer exists. It has been cleared.', event.messageID);
        return;
      }
      const acceptedAt = Date.parse(c.acceptedAt);
      if (!Number.isFinite(acceptedAt) || Date.now() - acceptedAt > clamp(c.ttl || def.ttl)) {
        mi.activeContract = null;
        await save(userDoc);
        await reply(`📋 **${def.title}** expired. The ore stays yours. Pick a new contract.`, event.messageID);
        return;
      }
      const missing = mineContractMissing(mi, def);
      if (missing.length) {
        await reply(`📋 You are short: ${missing.join(', ')}.\n_Dig or sell the excess first._`, event.messageID);
        return;
      }
      for (const need of def.need) mi.ores[need.ore] = clamp(mi.ores[need.ore]) - clamp(need.qty);

      const paid = await give(userDoc, def.reward, 'mine:contract', { contract: def.id });
      const ups = gain(mi, def.xp);
      userDoc.farm.stones = clamp(userDoc.farm.stones) + def.stones;
      mi.completedContracts = Array.isArray(mi.completedContracts) ? mi.completedContracts : [];
      if (!mi.completedContracts.includes(def.id)) mi.completedContracts.push(def.id);
      mi.activeContract = null;
      mi.lastContractAt = new Date().toISOString();
      await save(userDoc);
      await ledger(userDoc.uid, 'mine:contractclaim', paid, clamp(userDoc.coins), { contract: def.id });

      await reply(
        `📋 **${def.title}** delivered.\n`
        + `💰 ${kc(paid)} · ⭐ ${num(def.xp)} XP${ups ? ` — **mining level ${clamp(mi.level)}!**` : ''}\n`
        + `💎 +${num(def.stones)} stones · wallet ${kc(userDoc.coins)}\n`
        + '📖 Next: `!minecontract list`.',
        event.messageID,
      );
      return;
    }

    await reply(
      '📋 **MINING CONTRACTS**\n'
      + '`!minecontract list` · `accept <id>` · `claim` · `cancel`\n'
      + 'Contracts pay coin, XP and stones and can be claimed once.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'mineboss',
  aliases: ['guardianboss'],
  category: 'farming',
  description: '😈 Mine the guardian boss for rare ore — 2h cooldown',
  usage: '!mineboss',
  hint: 'A rare guardian blocks the core. A real roll; winning drops netherite/ikonium and pays coin/XP. Losing still costs pick durability. `huntboss` is the separate RPG boss command.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'mineboss', async () => {
    await react('😈');
    const st = s(userDoc);
    const mi = st.mine;

    const last = mi.lastBossAt ? Date.parse(mi.lastBossAt) : 0;
    if (Number.isFinite(last) && Date.now() - last < 2 * 60 * 60 * 1000) {
      await reply(`😈 The last guardian was already defeated. Come back in \`${secs(2 * 60 * 60 * 1000 - (Date.now() - last))}\`.`, event.messageID);
      return;
    }
    if (!mi.pick.id) {
      await reply('😈 You need a pickaxe first: `!minebuy wooden_pick` is 1k.', event.messageID);
      return;
    }
    const pick = gear(PICKS, mi.pick.id);
    if (!pick || (await toolDur(userDoc.uid, mi.pick)) <= 0) {
      await reply('😈 Your pickaxe is broken. Repair or buy one before you challenge the guardian.', event.messageID);
      return;
    }

    const bossId = pick1(['netherite', 'ikonium', 'voidiron', 'obsidian']);
    const boss = row(ORES, bossId);
    if (!boss) return '❌ That guardian is not in the ore table.';

    const chance = Math.min(0.8, 0.25 + clamp(mi.upgrade) * 0.1 + pick.boost / 2000);
    const won = Math.random() < chance;

    if (won) {
      const qty = bossId === 'ikonium' ? 2 : 1;
      mi.ores[bossId] = clamp(mi.ores[bossId]) + qty;
      noteOre(mi, boss);
      const reward = Math.floor(boss[2] * (bossId === 'ikonium' ? 4 : 2));
      const paid = await give(userDoc, reward, 'mine:bosswin', { ore: bossId, qty });
      if (bossId === 'netherite' || bossId === 'ikonium') st.farm.stones = clamp(st.farm.stones) + 1;
      mi.bosses = clamp(mi.bosses) + 1;
      mi.lastBossAt = new Date().toISOString();
      const ups = gain(mi, 500);
      await save(userDoc);
      await ledger(userDoc.uid, 'mine:bosswin', paid, clamp(userDoc.coins), { ore: bossId, qty });

      await reply(
        `😈 **${boss[1]} GUARDIAN DOWN.**\n`
        + `💎 ${num(qty)}x ${boss[4]} ${boss[1]} added · ${kc(paid)} coin · +1 stone\n`
        + `⭐ Mining XP +500${ups ? ` — **mining level ${clamp(mi.level)}!**` : ''}\n`
        + `🪨 Bosses defeated: ${num(mi.bosses)} · dex ${num(mi.dex.length)}/20\n`
        + '📖 The cooldown is 2h. `!minecollection` for the dex.',
        event.messageID,
      );
      return;
    }

    const { durability: left } = await spendTool(userDoc.uid, mi.pick);
    const lost = Math.min(clamp(userDoc.coins), 1000);
    if (lost > 0) await take(userDoc, lost, 'mine:bossloss', { ore: bossId });
    mi.lastBossAt = new Date().toISOString();
    await save(userDoc);
    await ledger(userDoc.uid, 'mine:bossloss', -lost, clamp(userDoc.coins), { ore: bossId });

    await reply(
      `😈 **${boss[1]} ESCAPED.**\n`
      + `Pick durability \`${left}/${pick.dur}\` · lost ${kc(lost)} · bosses defeated ${num(mi.bosses)}\n`
      + '📖 Try again in 2h, or upgrade your mine/pick.',
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minecollection',
  aliases: ['minedex'],
  category: 'farming',
  description: '📖 Your ore dex, best ore, bosses and exploration depth',
  usage: '!minecollection',
  hint: 'Every ore you have ever found counts once. The dex is 20 ores; rare entries are the flex.',
  cooldown: 20,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'minecollection', async () => {
    await react('📖');
    const mi = s(userDoc).mine;
    const explore = mineExploration(mi);
    const shaft = mineShaft(mi);
    const seen = new Set(mi.dex);
    const missing = ORES.filter((o) => !seen.has(o[0]));
    const best = row(ORES, mi.bestOre);
    const lines = ORES.map((o) => {
      const got = seen.has(o[0]);
      return `${got ? '🟢' : '⚪'} ${o[4]} ${o[1]} — ${kc(o[2])}`;
    });

    await reply(
      `📖 **MINING DEX** — ${num(seen.size)}/20\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n\n`
      + `Best: ${best ? `${best[4]} ${best[1]}` : '_none yet_'}\n`
      + `Ore pack worth: ${kc(bagValue(mi.ores, ORES, 2))}\n`
      + `Shaft: ${mineShiftById(shaft.id) ? `${mineShiftById(shaft.id).icon} ${mineShiftById(shaft.id).label}` : '_not explored_'} · depth ${num(explore.depth)}/12\n`
      + `Guardians defeated: ${num(mi.bosses)} · contracts done ${num(mi.completedContracts.length)}/3\n`
      + `Missing: ${num(missing.length)} — ${missing.slice(0, 5).map((o) => o[1]).join(', ')}${missing.length > 5 ? '…' : ''}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'minetournament',
  aliases: ['minetour', 'minecompetition', 'minecontest'],
  category: 'farming',
  description: '🏆 Mining tournament — a real pot, scored from deep digs',
  usage: '!minetournament',
  hint: 'A group tournament with a live pot. Deep digs and exploration add ore value to your score. The top scorer when the clock runs out takes the pot; ties split.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'minetournament', async () => {
    await react('🏆');
    if (!event.isGroup) {
      await reply('🏆 Tournaments are a group-chat event. Take this somewhere with witnesses.', event.messageID);
      return;
    }

    let board = miningTournamentBoard(event);
    if (board && board.endsAt && Date.now() >= board.endsAt && !board.settled) {
      const settled = await settleMiningTournament(userDoc, event);
      if (settled) await reply(settled, event.messageID);
      board = null;
    }

    if (!board) {
      board = {
        pot: MINE_TOURNAMENT_POT,
        endsAt: Date.now() + 10 * 60 * 1000,
        scores: {},
        settled: false,
        host: String(userDoc.uid),
      };
      cache.putPendingGame('minetournament', event.threadID, '', board);
    }

    const key = String(userDoc.uid);
    if (!board.scores || typeof board.scores !== 'object') board.scores = {};
    if (!(key in board.scores)) board.scores[key] = 0;
    cache.putPendingGame('minetournament', event.threadID, '', board);

    const entries = Object.entries(board.scores)
      .map(([uid, score]) => ({ uid, score: clamp(score) }))
      .sort((a, b) => b.score - a.score);
    const lines = await Promise.all(entries.map(async (e) => {
      const doc = await payoutFor(e.uid);
      return `${doc ? doc.name : e.uid}: ${num(e.score)}`;
    }));
    const left = Math.max(0, board.endsAt - Date.now());

    await reply(
      `🏆 **MINING TOURNAMENT — LIVE**\n`
      + '· · · · · · ·\n'
      + `💰 Pot: **${kc(board.pot)}** · ⏱️ ${secs(left)} left\n`
      + '⛏️ Score: every `!minedig` haul and `!mineexplore` find counts.\n'
      + `👑 ${lines.length ? lines.join('\n') : '_nobody has dug yet_'}\n\n`
      + '_You are in. Dig to raise your score. The pot pays when the clock runs out or the next command sees the expiry._',
      event.messageID,
    );
  }),
});


commands.push({
  name: 'gatherrank',
  aliases: ['gatheringrank', 'career'],
  category: 'farming',
  description: '📊 Shared gathering rank — your combined progress across farming, hunting, fishing and mining',
  usage: '!gatherrank',
  hint: 'Ranked from the highest level reached across all four activities. Each activity keeps its own level, but this board shows the combined career rank.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'gather', async () => {
    await react('📊');
    const st = s(userDoc);
    // The shared gathering rank: the strongest of the four subsystems,
    // because each subsystem only levels on its own XP.
    const levels = [
      clamp(st.farm ? st.farm.level : 1),
      clamp(st.mine ? st.mine.level : 1),
      clamp(st.fish ? st.fish.level : 1),
      clamp(st.hunt ? st.hunt.level : 1),
    ];
    const top = Math.max(...levels);
    const ranks = [
      { min: 1, name: 'Beginner Explorer' },
      { min: 5, name: 'Apprentice Gatherer' },
      { min: 12, name: 'Skilled Gatherer' },
      { min: 25, name: 'Professional Explorer' },
      { min: 45, name: 'Master Gatherer' },
      { min: 70, name: 'Elite Survivor' },
      { min: 100, name: 'Legendary Explorer' },
    ];
    const rank = [...ranks].reverse().find((r) => top >= r.min) || ranks[0];
    const lines = [
      `📊 **SHARED GATHERING RANK**`,
      '· · · · · · ·',
      `🏭 Farm Lv ${clamp(st.farm ? st.farm.level : 1)}`,
      `⛏️ Mine Lv ${clamp(st.mine ? st.mine.level : 1)}`,
      `🎣 Fish Lv ${clamp(st.fish ? st.fish.level : 1)}`,
      `🏹 Hunt Lv ${clamp(st.hunt ? st.hunt.level : 1)}`,
      `📈 Combined top level: ${num(top)}`,
      `👑 Rank: **${rank.name}**`,
    ];
    await reply(lines.join('\n'), event.messageID);
  }),
});


/**
 * Shared tool repair/upgrade shop for the three gear items that consume
 * durability: the mining pickaxe (PICKS), the fishing rod (RODS) and the
 * hunting gun (GUNS).
 *
 * Repair uses the gear table as the source of truth, so the price, max
 * durability and boost match the item itself. Repairing the SAME item restores
 * it to full at the item's price; a fresh purchase is `!minebuy` /
 * `!fishbuy` / `!huntbuy`. Neither spends the other's money path — this is the
 * explicit "pay to fix your current tool" action that the free `!dailyfarm`
 * refill (24h, one per day) does not replace.
 */
function gearToolState(st, table, key, tableKey) {
  const tool = st[key] || {};
  const def = gear(table, tool.id);
  if (!def) return null;
  return { def, tool, maxDur: def.dur, cur: clamp(tool.dur) };
}

commands.push({
  name: 'toolrepair',
  aliases: ['toolfix', 'repairtool'],
  category: 'farming',
  description: '🔧 Repair your current pickaxe/rod/gun — restore full durability for a fee',
  usage: '!toolrepair [pick|rod|gun]',
  hint: 'Restores the active tool of that type to full durability. Pick repair costs the pickaxe price, rod repair costs the rod price, gun repair costs the gun price. Free refills are only `!dailyfarm`, once per day.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'toolrepair', async () => {
    await react('🔧');
    const st = s(userDoc);
    const kind = String(args[0] || '').toLowerCase();

    // What is the tool we are fixing? Default: the worn one among pick/rod/gun.
    let target = null;
    let table = null;
    let key = null;
    if (!kind || kind === 'pick' || kind === 'pickaxe') {
      if (st.mine && st.mine.pick && st.mine.pick.id) { key = 'mine.pick'; table = PICKS; target = gearToolState(st, PICKS, 'mine', 'pick'); }
      else if (st.fish && st.fish.rod && st.fish.rod.id) { key = 'fish.rod'; table = RODS; target = gearToolState(st, RODS, 'fish', 'rod'); }
      else if (st.hunt && st.hunt.gun && st.hunt.gun.id) { key = 'hunt.gun'; table = GUNS; target = gearToolState(st, GUNS, 'hunt', 'gun'); }
      else {
        await reply('🔧 No equipped tool. Buy one first: `!mineshop`, `!fishshop` or `!huntshop`.', event.messageID);
        return;
      }
    } else if (kind === 'rod' || kind === 'fishing') {
      if (!st.fish || !st.fish.rod || !st.fish.rod.id) { await reply('🎣 No fishing rod equipped. Try `!fishshop`.', event.messageID); return; }
      table = RODS; target = gearToolState(st, RODS, 'fish', 'rod');
    } else if (kind === 'gun' || kind === 'hunt') {
      if (!st.hunt || !st.hunt.gun || !st.hunt.gun.id) { await reply('🔫 No hunting gun equipped. Try `!huntshop`.', event.messageID); return; }
      table = GUNS; target = gearToolState(st, GUNS, 'hunt', 'gun');
    } else if (kind === 'pick' || kind === 'mining') {
      if (!st.mine || !st.mine.pick || !st.mine.pick.id) { await reply('🛠️ No pickaxe equipped. Try `!mineshop`.', event.messageID); return; }
      table = PICKS; target = gearToolState(st, PICKS, 'mine', 'pick');
    } else if (kind === 'farmtool' || kind === 'farm' || kind === 'hoe' || kind === 'shovel' || kind === 'watering_can' || kind === 'sprayer' || kind === 'tractor') {
      // Farm tool repair: the tool lives in fm.tool (not the general inventory),
      // so repair writes straight to it at max durability for its shop price.
      const fm2 = st.farm;
      const curId = fm2.tool && fm2.tool.id;
      const curDef = farmToolById(curId);
      if (!curDef) { await reply('🌾 No farm tool equipped. Try `!farmtoolbuy`.', event.messageID); return; }
      if (clamp(fm2.tool.dur) >= curDef.maxDur) {
        await reply(`🌾 Your ${curDef.label} is already at full durability (${clamp(fm2.tool.dur)}/${curDef.maxDur}).`, event.messageID);
        return;
      }
      const fcost = curDef.price;
      const fpaid = await fee(userDoc, fcost, 'tool:repairfarm');
      if (!fpaid.ok) {
        await reply(`${fpaid.reason}\n_This repairs your current ${curDef.label}. Buy a fresh one with \`!farmtoolbuy ${curDef.id}\`._`, event.messageID);
        return;
      }
      fm2.tool.dur = curDef.maxDur;
      await save(userDoc);
      await ledger(userDoc.uid, 'tool:repairfarm', 0, clamp(userDoc.coins), { tool: curDef.id, cost: fcost });
      await reply(
        `🔧 **${curDef.label} REPAIRED** for ${kc(fcost)}\n`
        + '· · · · · · ·\n'
        + `🛠️ Durability: ${clamp(fm2.tool.dur)}/${curDef.maxDur} → ${curDef.maxDur}/${curDef.maxDur}\n`
        + '_Refreshed the farm tool. Nothing else changed._',
        event.messageID,
      );
      return;
    } else {
      await reply('🔧 Invalid tool. Use `!toolrepair [pick|rod|gun|farmtool]`.', event.messageID);
      return;
    }

    if (!target) {
      await reply('🔧 That tool is not in the shop. Buy a fresh one first.', event.messageID);
      return;
    }

    if (target.cur >= target.maxDur) {
      await reply(`🔧 Your ${target.def.label} is already at full durability (${target.cur}/${target.maxDur}).`, event.messageID);
      return;
    }

    const cost = target.def.price;
    const paid = await fee(userDoc, cost, 'tool:repair');
    if (!paid.ok) {
      await reply(`${paid.reason}\n_This is a repair of your current ${target.def.label}; buying a fresh one is \`!minebuy\`/\`!fishbuy\`/\`!huntbuy\`._`, event.messageID);
      return;
    }

    // Write through the shared inventory path so the local copy and the
    // general-inventory line cannot drift.
    const uid = String(userDoc.uid);
    if (key === 'mine.pick') await setToolDur(uid, st.mine.pick, target.maxDur);
    else if (key === 'fish.rod') await setToolDur(uid, st.fish.rod, target.maxDur);
    else if (key === 'hunt.gun') await setToolDur(uid, st.hunt.gun, target.maxDur);
    await save(userDoc);

    await reply(
      `🔧 **${target.def.label} REPAIRED** for ${kc(cost)}\n`
      + '· · · · · · ·\n'
      + `🛠️ Durability: ${target.cur}/${target.maxDur} → ${target.maxDur}/${target.maxDur}\n`
      + `_Refreshed the tool in your pack and your state. 🎭 Nothing else changed._`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'toolupgrade',
  aliases: ['upgradegear'],
  category: 'farming',
  description: '⬆️ Upgrade your active tool (pickaxe/rod/gun) — higher rare-weight boost at a cost',
  usage: '!toolupgrade [pick|rod|gun]',
  hint: 'Raises the active tool\'s rare-weight boost (the thing that pulls rare ore/fish/animals more often). Max at a level tied to the tool tier. Each level costs a fixed fee that scales with the current level.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'toolupgrade', async () => {
    await react('⬆️');
    const st = s(userDoc);
    const kind = String(args[0] || '').toLowerCase();

    let table = null;
    let key = null;
    if (kind === 'pick' || kind === 'pickaxe' || kind === 'mining') {
      if (!st.mine || !st.mine.pick || !st.mine.pick.id) { await reply('🛠️ No pickaxe equipped. Try `!mineshop`.', event.messageID); return; }
      table = PICKS; key = 'mine.pick';
    } else if (kind === 'rod' || kind === 'fishing') {
      if (!st.fish || !st.fish.rod || !st.fish.rod.id) { await reply('🎣 No rod equipped. Try `!fishshop`.', event.messageID); return; }
      table = RODS; key = 'fish.rod';
    } else if (kind === 'gun' || kind === 'hunt') {
      if (!st.hunt || !st.hunt.gun || !st.hunt.gun.id) { await reply('🔫 No gun equipped. Try `!huntshop`.', event.messageID); return; }
      table = GUNS; key = 'hunt.gun';
    } else if (kind === 'farmtool' || kind === 'farm' || kind === 'hoe' || kind === 'shovel' || kind === 'watering_can' || kind === 'sprayer' || kind === 'tractor') {
      // Farm tool upgrade: raise growth/yield, maxed at 5/5, stored on fm.tool.upLvl.
      const fm2 = st.farm;
      const curDef = farmToolById(fm2.tool && fm2.tool.id);
      if (!curDef) { await reply('🌾 No farm tool equipped. Try `!farmtoolbuy`.', event.messageID); return; }
      const lvl = clamp(fm2.tool.upLvl) || 0;
      if (lvl >= 5) { await reply(`🌾 ${curDef.label} is maxed out (upgrade level ${lvl}/5).`, event.messageID); return; }
      const cost = Math.round(curDef.price * (0.4 + lvl * 0.15));
      const paid = await fee(userDoc, cost, 'tool:upgradefarm');
      if (!paid.ok) { await reply(`${paid.reason}\n_Next upgrade: ${kc(cost)}._`, event.messageID); return; }
      fm2.tool.upLvl = lvl + 1;
      await save(userDoc);
      await ledger(userDoc.uid, 'tool:upgradefarm', 0, clamp(userDoc.coins), { tool: curDef.id, lvl: lvl + 1, cost });
      await reply(
        `⬆️ **${curDef.label} upgraded** for ${kc(cost)}\n`
        + '· · · · · · ·\n'
        + `🌾 Upgrade level ${lvl + 1}/5 (+growth/yield)\n`
        + `🛠️ Durability: ${clamp(fm2.tool.dur)}/${curDef.maxDur}\n`
        + '_Upgrade raises the tool effect. `!toolrepair` restores durability._',
        event.messageID,
      );
      return;
    } else {
      await reply('⬆️ Invalid tool. Use `!toolupgrade [pick|rod|gun|farmtool]`.', event.messageID);
      return;
    }

    const def = gear(table, st[key].id);
    if (!def) { await reply('⬆️ That tool is not in the shop.', event.messageID); return; }

    // Tool upgrade level is stored on the tool itself, clamped 0-5.
    const lvl = clamp(st[key].upLvl) || 0;
    if (lvl >= 5) {
      await reply(`⬆️ ${def.label} is maxed out (upgrade level ${lvl}/5).`, event.messageID);
      return;
    }

    const cost = Math.round(def.price * (0.4 + lvl * 0.15));
    const paid = await fee(userDoc, cost, 'tool:upgrade');
    if (!paid.ok) { await reply(`${paid.reason}\n_Next upgrade: ${kc(cost)}._`, event.messageID); return; }

    st[key].upLvl = lvl + 1;
    await save(userDoc);
    await ledger(userDoc.uid, 'tool:upgrade', 0, clamp(userDoc.coins), { tool: def.id, lvl: lvl + 1, cost });

    await reply(
      `⬆️ **${def.label} upgraded** for ${kc(cost)}\n`
      + '· · · · · · ·\n'
      + `🔧 Rare-weight boost: x${def.boost} → x${def.boost + 1} (upgrade level ${lvl + 1}/5)\n`
      + `🛠️ Durability: ${clamp(st[key].dur)}/${def.dur}\n`
      + '_Upgrade affects rare drop odds. `!toolrepair` restores durability._',
      event.messageID,
    );
  }),
});


/**
 * Cross-resource crafting: mined ore becomes gear.
 *
 * The `!recipe` cookbook cooks crops/fish/meat into food, but it never turns
 * MINING OUTPUT into TOOLS. That leaves the mine a dead-end: you can sell ore
 * but you cannot use it to get a better pickaxe. These recipes let ore, gems
 * and stone upgrade the active pickaxe, letting the mining loop feed itself
 * (and let a player convert ore into the tools that deepen the mine).
 */
function oreToolRecipes() {
  // [id, name, icon, item, part {kind,id,qty}, upgradeOrRepair]
  // item is the gear id (PICKS/RODS/GUNS ids) upgraded in place; repair sets durability to max.
  return [
    { id: 'stone_tip', name: 'Stone-Tipped Pick', icon: '🪨', item: 'copper_pick', repair: true },
    { id: 'iron_tip', name: 'Iron-Forged Pick', icon: '⚙️', item: 'iron_pick', repair: true },
    { id: 'steel_tip', name: 'Steel-Forged Pick', icon: '⚙️', item: 'steel_pick', repair: true },
    { id: 'gold_tip', name: 'Gold-Inlaid Pick', icon: '🥇', item: 'ruby_pick', repair: true },
    { id: 'diamond_tip', name: 'Diamond-Tipped Pick', icon: '💎', item: 'diamond_pick', repair: true },
    { id: 'void_tip', name: 'Void-Forged Pick', icon: '🌋', item: 'void_pick', repair: true },
  ];
}

/** Where a gear id lives (which table + which user block). */
function gearBucket(id) {
  if (PICKS.some((r) => r[0] === id)) return { table: PICKS, block: 'mine', key: 'pick' };
  if (RODS.some((r) => r[0] === id)) return { table: RODS, block: 'fish', key: 'rod' };
  if (GUNS.some((r) => r[0] === id)) return { table: GUNS, block: 'hunt', key: 'gun' };
  return null;
}

commands.push({
  name: 'orecraft',
  aliases: ['forgeore', 'oreforge'],
  category: 'farming',
  description: '⛏️ Forge mined ore into a better tool — turn iron/stone into a sharper pickaxe',
  usage: '!orecraft <recipe>',
  hint: 'Forges ore you have mined into a tool. Recipes listed by `!orecraft`. Upgrading your active pickaxe in place (`!toolupgrade`) raises rare odds; `!orecraft` turns raw ore into a specific stronger pick. Consumes ore from the mine block.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'orecraft', async () => {
    await react('⛏️');
    const st = s(userDoc);
    const want = String(args[0] || '').trim().toLowerCase();
    const recipes = oreToolRecipes();

    if (!want) {
      await reply(
        `⛏️ **ORE FORGE**\n`
        + '· · · · · · ·\n'
        + `${recipes.map((r) => `${r.icon} **${r.name}** → ${r.item} (repair to full)`).join('\n')}\n`
        + '📖 `!orecraft <name>` to forge. Needs the ore in your mine block.',
        event.messageID,
      );
      return;
    }

    const rec = recipes.find((r) => r.id === want || r.name.toLowerCase() === want);
    if (!rec) { await reply('❌ Unknown forge recipe. Try `!orecraft`.', event.messageID); return; }

    const bucket = gearBucket(rec.item);
    if (!bucket) { await reply('❌ That recipe targets an unknown tool.', event.messageID); return; }

    // The ore must be in the mining block. Iron and gold and diamond are the
    // ores a player actually mines; the recipe consumes a base amount.
    const oreMap = { stone_tip: 'iron', iron_tip: 'iron', steel_tip: 'iron', gold_tip: 'gold', diamond_tip: 'diamond', void_tip: 'voidiron' };
    const oreId = oreMap[rec.id];
    const qty = rec.repair ? 2 : 1;

    // Nothing to forge if you have no pickaxe at all (you would need one to mine).
    if (!st.mine || !st.mine.pick || !st.mine.pick.id) {
      await reply('⛏️ You have no pickaxe. Buy one with `!minebuy` first.', event.messageID);
      return;
    }

    const have = clamp(st.mine.ores[oreId]);
    if (have < qty) {
      await reply(`⛏️ Not enough ${oreId} to forge ${rec.name}. You have ${have}, need ${qty}.\n` + '_Mine more with `!m` / `!mineexplore`._', event.messageID);
      return;
    }

    // Check the target tool exists in a shop table before consuming ore.
    if (!bucket.table.some((r) => r[0] === rec.item)) {
      await reply('❌ That target tool is not in the shop. Try `!orecraft` again.', event.messageID);
      return;
    }

    // Consume the ore.
    st.mine.ores[oreId] = have - qty;
    await save(userDoc);

    // Replace the active pickaxe with the stronger one at full durability.
    const target = gear(bucket.table, rec.item);
    st.mine.pick = { id: rec.item, dur: target.dur, upLvl: 0 };
    await save(userDoc);

    await reply(
      `⛏️ **FORGED: ${rec.name}**\n`
      + '· · · · · · ·\n'
      + `🔨 Used ${qty}x ${oreId}.\n`
      + `🛠️ Your pick is now the **${target.label}** (durability ${target.dur}).\n`
      + '_A stronger pick pulls deeper and rarer ore. `!mineupgrade` adds rare boost on top._',
      event.messageID,
    );
  }),
});

/**
 * Location unlock based on the shared gathering rank.
 *
 * Deep locations (rare/epic/divine shifts) are gated behind a combined rank,
 * not a single subsystem level, so a player who spread XP across farm/fish/hunt
 * cannot shortcut into the best ore by grinding one loop. The gate is a hard
 * requirement checked before any haul.
 */
function gatherRankOf(st) {
  const levels = [
    clamp(st.farm ? st.farm.level : 1),
    clamp(st.mine ? st.mine.level : 1),
    clamp(st.fish ? st.fish.level : 1),
    clamp(st.hunt ? st.hunt.level : 1),
  ];
  const top = Math.max(...levels);
  const ranks = [
    { min: 1, name: 'Beginner Explorer' },
    { min: 5, name: 'Apprentice Gatherer' },
    { min: 12, name: 'Skilled Gatherer' },
    { min: 25, name: 'Professional Explorer' },
    { min: 45, name: 'Master Gatherer' },
    { min: 70, name: 'Elite Survivor' },
    { min: 100, name: 'Legendary Explorer' },
  ];
  return { top, rank: [...ranks].reverse().find((r) => top >= r.min) || ranks[0] };
}

/** Location tiers and the rank they unlock at. */
const LOCATION_TIERS = [
  { id: 'shallow', label: 'Shallow Diggings', icon: '⛏️', rank: 1, note: 'Cold rock. Wooden pick is enough.' },
  { id: 'copper', label: 'Copper Veins', icon: '🟤', rank: 12, note: 'Silver and gold start paying the bills.' },
  { id: 'rare', label: 'Rare Depths', icon: '💎', rank: 45, note: 'Diamond and emerald. Bring a real pick.' },
  { id: 'underworld', label: 'Underworld', icon: '🌋', rank: 70, note: 'Obsidian and voidiron. Heat and pressure.' },
  { id: 'core', label: 'iKon Core', icon: '⚫', rank: 100, note: 'Netherite and iKonium. Boss territory.' },
];

commands.push({
  name: 'location',
  aliases: ['locations', 'unlock'],
  category: 'farming',
  description: '🗺️ Deep locations across all four systems and the rank they unlock at',
  usage: '!location',
  hint: 'Shows where each tier sits and which gathering rank unlocks it. The mining tier gates the shaft in `!mineexplore`.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'location', async () => {
    await react('🗺️');
    const st = s(userDoc);
    const { top, rank } = gatherRankOf(st);
    const lines = LOCATION_TIERS.map((t) => {
      const unlocked = top >= t.rank;
      return `${unlocked ? '✅' : '🔒'} ${t.icon} **${t.label}** — requires gathering rank ${num(t.rank)} (${unlocked ? 'OPEN' : 'locked'}) · ${t.note}`;
    });
    await reply(
      `🗺️ **DEEP LOCATIONS** — combined rank ${rank.name} (level ${num(top)})\n`
      + '· · · · · · ·\n'
      + `${lines.join('\n')}\n`
      + '_Gate is the strongest of your four levels, so spreading XP across loops does not shortcut the best zones._',
      event.messageID,
    );
  }),
});


module.exports = commands;