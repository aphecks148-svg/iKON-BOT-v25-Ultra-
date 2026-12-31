'use strict';

/**
 * bot/prices.js — CENTRALIZED PRICE REGISTRY (trillion-scale economy)
 *
 * Single source of truth for every monetary value in iKON-BOT.
 * Prices authored at 1x, read through k() (ECONOMY_SCALE=1000).
 */

const content = require('./content');
const k = content.k;

const TIERS = {
  basic: 1, standard: 10, advanced: 100, premium: 1000,
  elite: 10000, legendary: 100000, ultimate: 1000000,
};

const SELL_RATIO = 0.6;
function sellPrice(purchasePrice) {
  return Math.floor((Number(purchasePrice) || 0) * SELL_RATIO);
}

const ENTRY_FEES = {};
const OPERATING = {};

// Pet prices (extracted from commands/cmds_4.js DANGEROUS_PETS)
const PETS = {
  ratking: { rarity: "common", price: k(125000), level: 1 },
  gutterhound: { rarity: "common", price: k(150000), level: 1 },
  alleycat: { rarity: "common", price: k(160000), level: 1 },
  trashgoose: { rarity: "common", price: k(175000), level: 1 },
  straycat: { rarity: "common", price: k(190000), level: 1 },
  feralhound: { rarity: "common", price: k(210000), level: 1 },
  pigeonlord: { rarity: "common", price: k(225000), level: 1 },
  voidreaver: { rarity: "uncommon", price: k(300000), level: 5 },
  bloodfang: { rarity: "uncommon", price: k(375000), level: 5 },
  obsidian: { rarity: "uncommon", price: k(425000), level: 6 },
  cinderhound: { rarity: "uncommon", price: k(475000), level: 6 },
  frostmoth: { rarity: "uncommon", price: k(525000), level: 8 },
  brassbeetle: { rarity: "uncommon", price: k(575000), level: 8 },
  swampwyrm: { rarity: "uncommon", price: k(625000), level: 10 },
  necrotitan: { rarity: "rare", price: k(750000), level: 12 },
  thunder: { rarity: "rare", price: k(850000), level: 12 },
  frost: { rarity: "rare", price: k(950000), level: 14 },
  venom: { rarity: "rare", price: k(1050000), level: 14 },
  emberdrake: { rarity: "rare", price: k(1150000), level: 15 },
  gravewarden: { rarity: "rare", price: k(1250000), level: 16 },
  stormroc: { rarity: "rare", price: k(1350000), level: 18 },
  infernal: { rarity: "epic", price: k(1600000), level: 20 },
  kraken: { rarity: "epic", price: k(1800000), level: 22 },
  doomhowl: { rarity: "epic", price: k(2000000), level: 24 },
  nightmare: { rarity: "epic", price: k(2250000), level: 26 },
  soulripper: { rarity: "epic", price: k(2500000), level: 28 },
  shadowlord: { rarity: "epic", price: k(2750000), level: 30 },
  chaos: { rarity: "epic", price: k(3000000), level: 32 },
  ashenwarden: { rarity: "legendary", price: k(3500000), level: 35 },
  dreadnought: { rarity: "legendary", price: k(3900000), level: 38 },
  seraphine: { rarity: "legendary", price: k(4300000), level: 40 },
  wyrmarch: { rarity: "legendary", price: k(4750000), level: 42 },
  nullwyrm: { rarity: "legendary", price: k(5250000), level: 45 },
  oblivion: { rarity: "legendary", price: k(5750000), level: 48 },
  phoenix: { rarity: "legendary", price: k(6250000), level: 50 },
  worldeater: { rarity: "legendary", price: k(7000000), level: 55 },
  astralhunt: { rarity: "mythic", price: k(8500000), level: 58 },
  nullarch: { rarity: "mythic", price: k(9500000), level: 62 },
  darkmaw: { rarity: "mythic", price: k(10500000), level: 65 },
  eclipse: { rarity: "mythic", price: k(12000000), level: 70 },
  voidtitan: { rarity: "mythic", price: k(13500000), level: 75 },
  starscourge: { rarity: "mythic", price: k(15000000), level: 80 },
  aurelith: { rarity: "divine", price: k(21000000), level: 85 },
  kaimira: { rarity: "divine", price: k(24000000), level: 88 },
  nyxaris: { rarity: "divine", price: k(27000000), level: 90 },
  severnine: { rarity: "divine", price: k(30000000), level: 92 },
  oblivionprime: { rarity: "divine", price: k(35000000), level: 95 },
  godwyrm: { rarity: "divine", price: k(40000000), level: 97 },
  worldsbreath: { rarity: "divine", price: k(47500000), level: 99 },
  titanprime: { rarity: "divine", price: k(60000000), level: 100 },
};


// Vehicle prices (extracted from commands/cmds_7.js)
const VEHICLES = {
  kestrel: { rarity: "common", price: k(24000), level: 1 },
  hatchback: { rarity: "common", price: k(36000), level: 1 },
  sultanrs: { rarity: "common", price: k(54000), level: 3 },
  coupe: { rarity: "common", price: k(72000), level: 4 },
  adder: { rarity: "uncommon", price: k(96000), level: 6 },
  t20: { rarity: "uncommon", price: k(135000), level: 8 },
  zentorno: { rarity: "uncommon", price: k(180000), level: 10 },
  comet: { rarity: "uncommon", price: k(234000), level: 12 },
  x80: { rarity: "rare", price: k(285000), level: 15 },
  osiris: { rarity: "rare", price: k(360000), level: 18 },
  entityxf: { rarity: "rare", price: k(450000), level: 21 },
  turismor: { rarity: "rare", price: k(555000), level: 24 },
  bulletgt: { rarity: "epic", price: k(690000), level: 28 },
  cheetah: { rarity: "epic", price: k(870000), level: 32 },
  infernus: { rarity: "epic", price: k(1080000), level: 36 },
  penetrator: { rarity: "epic", price: k(1320000), level: 40 },
  autarch: { rarity: "legendary", price: k(1680000), level: 46 },
  dignitas: { rarity: "legendary", price: k(2160000), level: 52 },
  deus: { rarity: "legendary", price: k(2700000), level: 58 },
  halftrack: { rarity: "mythic", price: k(3600000), level: 66 },
};


// Job pay ranges and contracts (from commands/jobsdata.js)
const JOBS = {"miner":{"emoji":"⛏️","pay":[1800,3600],"xp":60,"risk":0},"fisher":{"emoji":"🎣","pay":[1350,3150],"xp":50,"risk":0},"hunter":{"emoji":"🏹","pay":[2025,4500],"xp":70,"risk":0.05},"farmer":{"emoji":"🚜","pay":[1575,3375],"xp":55,"risk":0},"hacker":{"emoji":"💻","pay":[4500,11250],"xp":120,"risk":0.25},"trader":{"emoji":"📈","pay":[0,0],"xp":40,"risk":0,"stake":true}};
const CONTRACTS = [{"id":"delivery","pay":[1200,2400],"xp":80,"minLevel":1},{"id":"escort","pay":[2250,4200],"xp":120,"minLevel":5},{"id":"recovery","pay":[3300,6000],"xp":160,"minLevel":8},{"id":"guard","pay":[2700,4800],"xp":140,"minLevel":10},{"id":"run","pay":[4500,8250],"xp":220,"minLevel":15},{"id":"negotiate","pay":[6000,11250],"xp":300,"minLevel":25}];

module.exports = {
  k, TIERS, SELL_RATIO, sellPrice, ENTRY_FEES, OPERATING, PETS, VEHICLES, JOBS, CONTRACTS,
};
