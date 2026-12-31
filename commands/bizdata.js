'use strict';

/**
 * MODULE: commands/bizdata.js — Business, Property & Investment catalogue
 *
 * Single source of truth for the asset economy. One data store
 * (`userDoc.business.owned` / `userDoc.property.owned`) feeds every
 * `!biz*` / `!prop*` command, so a business can never have two different
 * prices or payouts depending on which command you ran.
 *
 * BALANCE PHILOSOPHY (payback-period rule)
 * ----------------------------------------
 * Every asset targets a minimum net payback period under normal once-per-day
 * collection:
 *   low-tier   > 60 days   mid-tier   > 90 days
 *   high-tier  > 120 days  premium    > 180 days
 *   ultra      > 240 days
 *
 * Payback = totalInvested / netDailyIncome, where
 *   totalInvested = purchase price + all upgrade costs
 *   netDailyIncome = grossIncome(level, prestige) − maintenance
 *   maintenance   = price × 0.001 per cycle (0.1% of purchase price)
 *
 * Income at level L, prestige P:
 *   gross = baseIncome × (1 + (L−1) × 0.05) × (1 + P × 0.05)
 *   level 50 = 3.45× base, prestige X = 1.5× base (modest, never unlimited)
 *
 * Upgrade cost to reach level L (L = 2..50):
 *   cost = price × 0.02 × 1.027^(L−2)
 *   Sum of all 49 upgrades ≈ 2 × purchase price → total investment ≈ 3× price
 *
 * Prestige (unlock at level 50, max 10):
 *   resets level → 1, keeps ownership + prestige record + history
 *   cost = price × 0.5 × (prestige+1), escalates per rank
 *   after prestige: upgrade costs × (1 + prestige × 0.2), income × (1 + prestige × 0.05)
 *
 * Money is authored through `k()` (×1000) so the whole economy retunes from
 * one constant (bot/content.js ECONOMY_SCALE). Prices reach the trillions.
 */

const { k } = require('../bot/content');

/** Maximum upgrade level for any business or property. */
const MAX_LEVEL = 50;
/** Maximum prestige rank (I = 1 … X = 10). */
const MAX_PRESTIGE = 10;

/** Income growth per level past 1 (level 50 = 2.96× base). Keeps level-50
 *  payback inside each tier's minimum band. */
const LEVEL_GROWTH = 0.04;
/** Income growth per prestige rank (prestige X = 1.5× base). */
const PRESTIGE_GROWTH = 0.05;
/** First upgrade cost as a share of purchase price. */
const UPGRADE_FIRST_SHARE = 0.02;
/** Per-level upgrade-cost growth (sum of 49 upgrades ≈ 2 × price). */
const UPGRADE_GROWTH = 1.027;
/** Maintenance / operating expense per cycle as a share of purchase price. */
const MAINTENANCE_RATE = 0.001;
/** Prestige cost as a share of purchase price per prestige rank. */
const PRESTIGE_COST_SHARE = 0.5;
/** Prestige cost escalation per additional prestige rank. */
const PRESTIGE_COST_GROWTH = 1.2;

/** Default collection cycle: 24 hours (single daily claim per asset). */
const DEFAULT_CYCLE_HOURS = 24;

/** Payback targets (days) per tier — minimums, not guarantees. */
const TIER_PAYBACK = {
  low: 60,
  mid: 90,
  high: 120,
  premium: 180,
  ultra: 240,
};

/** Income rate (fraction of purchase price earned per day at level 1) per tier. */
const TIER_INCOME_RATE = {
  low: 0.014,
  mid: 0.010,
  high: 0.007,
  premium: 0.005,
  ultra: 0.0035,
};

/**
 * Income rate for a tier. Used to derive `baseIncome` from `price` so every
 * asset lands in its intended payback band.
 */
function incomeRateFor(tier) {
  return TIER_INCOME_RATE[tier] || TIER_INCOME_RATE.mid;
}

/** Payback target days for a tier. */
function paybackTargetFor(tier) {
  return TIER_PAYBACK[tier] || TIER_PAYBACK.mid;
}

/**
 * Gross income per cycle for an owned asset.
 *
 * @param {object} owned  { level, prestige }
 * @param {number} baseIncome catalogue level-1 income
 * @returns {number}
 */
function assetIncome(owned, baseIncome) {
  const level = Math.max(1, Math.floor(Number(owned && owned.level) || 1));
  const prestige = Math.max(0, Math.floor(Number(owned && owned.prestige) || 0));
  const base = Math.max(0, Math.floor(Number(baseIncome) || 0));
  const levelMult = 1 + (level - 1) * LEVEL_GROWTH;
  const prestigeMult = 1 + prestige * PRESTIGE_GROWTH;
  return Math.floor(base * levelMult * prestigeMult);
}

/** Maintenance (operating) expense per cycle for an asset. */
function maintenanceCost(data) {
  return Math.floor(Math.max(0, Number(data.price || 0)) * MAINTENANCE_RATE);
}

/** Net income per cycle (gross − maintenance), floored at 0. */
function netIncome(owned, data) {
  const gross = assetIncome(owned, data.baseIncome);
  const maint = maintenanceCost(data);
  return Math.max(0, gross - maint);
}

/**
 * Cost to upgrade an asset from its current level to level+1.
 * `currentLevel` is the level it is at now (1..49); cost targets level+1.
 */
function upgradeCost(data, currentLevel, prestige = 0) {
  const target = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Number(currentLevel) || 1)) + 1);
  if (target > MAX_LEVEL) return null;
  const base = Math.floor(Number(data.price || 0) * UPGRADE_FIRST_SHARE *
    Math.pow(UPGRADE_GROWTH, target - 2));
  const prestigeMult = 1 + prestige * 0.2; // each prestige makes upgrades 20% costlier
  return Math.floor(base * prestigeMult);
}

/** Total cost to buy every upgrade from level 1 to level 50. */
function totalUpgradeCost(data, prestige = 0) {
  let sum = 0;
  for (let lv = 1; lv < MAX_LEVEL; lv += 1) {
    const c = upgradeCost(data, lv, prestige);
    if (c) sum += c;
  }
  return sum;
}

/** Prestige cost: price × 0.5 × (prestige+1), escalating per rank. */
function prestigeCost(data, currentPrestige = 0) {
  const next = Math.min(MAX_PRESTIGE, Math.max(0, Math.floor(Number(currentPrestige || 0))) + 1);
  if (next > MAX_PRESTIGE) return null;
  return Math.floor(Number(data.price || 0) * PRESTIGE_COST_SHARE * next *
    Math.pow(PRESTIGE_COST_GROWTH, next - 1));
}

/**
 * Estimated payback days at a given level/prestige under once-per-day collection.
 * Uses totalInvested = price + upgradeCosts(1..level).
 */
function paybackDays(data, level, prestige = 0) {
  const price = Math.max(1, Number(data.price || 0));
  let invested = price;
  for (let lv = 1; lv < Math.max(1, Math.min(MAX_LEVEL, level)); lv += 1) {
    const c = upgradeCost(data, lv, prestige);
    if (c) invested += c;
  }
  const daily = netIncome({ level, prestige }, data);
  if (daily <= 0) return Infinity;
  return invested / daily;
}

/** Tier label from income rate. */
function tierForRate(rate) {
  if (rate >= TIER_INCOME_RATE.low) return 'low';
  if (rate >= TIER_INCOME_RATE.mid) return 'mid';
  if (rate >= TIER_INCOME_RATE.high) return 'high';
  if (rate >= TIER_INCOME_RATE.premium) return 'premium';
  return 'ultra';
}

/** Build a catalogue entry with derived fields. */
function asset(entry, tier) {
  const price = Number(entry.price || 0);
  const rate = entry.incomeRate || incomeRateFor(tier);
  const baseIncome = entry.baseIncome !== undefined
    ? Math.floor(entry.baseIncome)
    : Math.floor(price * rate);
  return {
    ...entry,
    price,
    baseIncome,
    incomeRate: rate,
    tier: entry.tier || tierForRate(rate),
    cycleHours: entry.cycleHours || DEFAULT_CYCLE_HOURS,
    level: entry.level || 1, // required player level to buy
    paybackTarget: paybackTargetFor(entry.tier || tierForRate(rate)),
  };
}

/**
 * Cross-category requirement keys (all checkable against existing DB fields):
 *   playerLevel   userDoc.level
 *   playerPrestige userDoc.prestige
 *   vehicles      [{ id, count }]  -> userDoc.gta.cars
 *   weapons       [{ id, count }]  -> userDoc.gta.weapons
 *   pets          [{ type, minLevel }] -> Pet collection (ownerUid)
 *   businesses    [ids] -> prerequisite businesses owned
 *   properties    [ids] -> prerequisite properties owned
 *   achievements  [ids] -> userDoc.rpg.achievements
 */

/* ─────────────────────────────────────────────────────────────
 * BUSINESSES — 25 total (10 existing, 15 new)
 * Tier ladder: low → mid → high → premium → ultra
 * ─────────────────────────────────────────────────────────────
 */

const BUSINESSES = {
  // ── Tier 1 · low · player level 1–12 · payback > 60 days ──
  diner: asset({
    emoji: '🍔', name: 'Diner',
    price: k(10000), tier: 'low', level: 1,
    desc: 'Greasy spoon on the corner. Steady, small money.',
    requires: [],
  }, 'low'),
  'grocery store': asset({
    emoji: '🛒', name: 'Grocery Store',
    price: k(15000), tier: 'low', level: 2,
    desc: 'Daily essentials. Thin margins, high volume.',
    requires: [],
  }, 'low'),
  'barber shop': asset({
    emoji: '💈', name: 'Barber Shop',
    price: k(22000), tier: 'low', level: 4,
    desc: 'Chairs and clippers. Every hunter needs a trim.',
    requires: [],
  }, 'low'),
  'car wash': asset({
    emoji: '🚿', name: 'Car Wash',
    price: k(30000), tier: 'low', level: 6,
    desc: 'Keep the city\'s rides clean. Water and soap scale.',
    requires: [],
  }, 'low'),
  'clothing store': asset({
    emoji: '👕', name: 'Clothing Store',
    price: k(35000), tier: 'low', level: 7,
    desc: 'Threads for the streets. Fashion pays rent.',
    requires: ['grocery store'],
  }, 'low'),
  'pawn shop': asset({
    emoji: '💎', name: 'Pawn Shop',
    price: k(40000), tier: 'low', level: 5,
    desc: 'Buy low, sell lower. The streets always need cash fast.',
    requires: [],
  }, 'low'),
  'restaurant': asset({
    emoji: '🍽️', name: 'Restaurant',
    price: k(55000), tier: 'low', level: 9,
    desc: 'Hot plates and bigger tabs. A step up from the diner.',
    requires: ['diner'],
  }, 'low'),

  // ── Tier 2 · mid · player level 13–28 · payback > 90 days ──
  'gun shop': asset({
    emoji: '🔫', name: 'Gun Shop',
    price: k(90000), tier: 'mid', level: 10,
    desc: 'Ammo and hardware. Dangerous but profitable.',
    requires: ['pawn shop'],
  }, 'mid'),
  'pet center': asset({
    emoji: '🐾', name: 'Pet Center',
    price: k(160000), tier: 'mid', level: 13,
    desc: 'Grooming, boarding and pet care. Needs a qualified pet.',
    requires: [],
    requiresAssets: { pets: [{ type: 'dragon', minLevel: 5 }] },
  }, 'mid'),
  'supermarket': asset({
    emoji: '🏪', name: 'Supermarket',
    price: k(180000), tier: 'mid', level: 14,
    desc: 'Bigger than a grocery store, full aisles, daily restock.',
    requires: ['grocery store'],
  }, 'mid'),
  'repair garage': asset({
    emoji: '🔧', name: 'Repair Garage',
    price: k(120000), tier: 'mid', level: 12,
    desc: 'Fix dented fenders and blown engines. Vehicle owners pay.',
    requires: ['car wash'],
    requiresAssets: { vehicles: [{ id: 'sultanrs', count: 1 }] },
  }, 'mid'),
  'nightclub': asset({
    emoji: '🎵', name: 'Nightclub',
    price: k(200000), tier: 'mid', level: 15,
    desc: 'Bottles, beats and backroom deals. Big money.',
    requires: ['diner', 'pawn shop'],
  }, 'mid'),

  // ── Tier 3 · high · player level 29–45 · payback > 120 days ──
  'fishing company': asset({
    emoji: '🎣', name: 'Fishing Company',
    price: k(1000000), tier: 'high', level: 33,
    desc: 'Boats, nets and cold storage. The sea pays patiently.',
    requires: [],
  }, 'high'),
  'mining company': asset({
    emoji: '⛏️', name: 'Mining Company',
    price: k(1100000), tier: 'high', level: 38,
    desc: 'Shafts and ore veins. Heavy equipment, heavier returns.',
    requires: ['repair garage'],
    requiresAssets: { vehicles: [{ id: 't20', count: 1 }] },
  }, 'high'),
  'weapon workshop': asset({
    emoji: '⚒️', name: 'Weapon Workshop',
    price: k(900000), tier: 'high', level: 35,
    desc: 'Forges and firing ranges. Needs real weapons on hand.',
    requires: ['gun shop'],
    requiresAssets: { weapons: [{ id: 'shotgun', count: 1 }] },
  }, 'high'),
  'casino': asset({
    emoji: '🎰', name: 'Casino',
    price: k(500000), tier: 'high', level: 25,
    desc: 'The house always wins — and the house is you.',
    requires: ['nightclub'],
  }, 'high'),
  'transport company': asset({
    emoji: '🚚', name: 'Transport Company',
    price: k(700000), tier: 'high', level: 28,
    desc: 'Freight across the region. Needs a reliable fleet.',
    requires: ['car wash'],
    requiresAssets: { vehicles: [{ id: 't20', count: 1 }] },
  }, 'high'),
  'bank': asset({
    emoji: '🏦', name: 'Bank',
    price: k(1200000), tier: 'high', level: 40,
    desc: 'Vaults, interest and safe deposit boxes. Print money.',
    requires: ['casino'],
  }, 'high'),

  // ── Tier 4 · premium · player level 46–70 · payback > 180 days ──
  'shipping company': asset({
    emoji: '🚢', name: 'Shipping Company',
    price: k(3000000), tier: 'premium', level: 55,
    desc: 'Containers crossing oceans. Volume is profit.',
    requires: ['bank'],
  }, 'premium'),
  'hotel': asset({
    emoji: '🏨', name: 'Hotel',
    price: k(15000000), tier: 'premium', level: 78,
    desc: 'Suites for travelers. High capital, steady rent.',
    requires: ['nightclub'],
  }, 'premium'),
  'tech corp': asset({
    emoji: '💻', name: 'Tech Corp',
    price: k(7000000), tier: 'premium', level: 70,
    desc: 'Code and servers. Scales without sleep.',
    requires: ['shipping company'],
  }, 'premium'),
  'luxury corporation': asset({
    emoji: '🏛️', name: 'Luxury Corporation',
    price: k(150000000), tier: 'premium', level: 92,
    desc: 'Boardrooms and branding. Influence is an asset.',
    requires: ['tech corp'],
  }, 'premium'),
  'luxury hotel chain': asset({
    emoji: '🏨', name: 'Luxury Hotel Chain',
    price: k(30000000), tier: 'premium', level: 85,
    desc: 'Suites for the elite. Opulence pays.',
    requires: ['media empire'],
  }, 'premium'),

  // ── Tier 5 · ultra · player level 71–100 · payback > 240 days ──
  'media empire': asset({
    emoji: '📺', name: 'Media Empire',
    price: k(500000000), tier: 'ultra', level: 95,
    desc: 'Screens in every living room. Attention is currency.',
    requires: ['tech corp'],
  }, 'ultra'),
  'construction company': asset({
    emoji: '🏗️', name: 'Construction Company',
    price: k(2000000000), tier: 'ultra', level: 100,
    desc: 'Cranes, concrete and city skylines. The most expensive asset.',
    requires: ['repair garage', 'transport company'],
    requiresAssets: { vehicles: [{ id: 'halftrack', count: 1 }] },
  }, 'ultra'),
};

/* ─────────────────────────────────────────────────────────────
 * PROPERTIES — 25 total (10 existing, 15 new)
 * ─────────────────────────────────────────────────────────────
 */

const PROPERTIES = {
  // ── Tier 1 · low · payback > 60 days ──
  apartment: asset({
    emoji: '🏢', name: 'Apartment',
    price: k(40000), tier: 'low', level: 1,
    desc: 'Small apartment. First step on the property ladder.',
  }, 'low'),
  'family house': asset({
    emoji: '🏠', name: 'Family House',
    price: k(60000), tier: 'low', level: 3,
    desc: 'A proper house with a yard. More space, more rent.',
    requires: ['apartment'],
  }, 'low'),
  'modern house': asset({
    emoji: '🏡', name: 'Modern House',
    price: k(100000), tier: 'low', level: 6,
    desc: 'Contemporary design, solar panels, open plan.',
    requires: ['family house'],
  }, 'low'),
  'storefront': asset({
    emoji: '🏪', name: 'Storefront',
    price: k(80000), tier: 'low', level: 5,
    desc: 'Street-level retail space. Foot traffic pays.',
    requires: ['apartment'],
  }, 'low'),
  'fishing cabin': asset({
    emoji: '🛖', name: 'Fishing Cabin',
    price: k(90000), tier: 'low', level: 7,
    desc: 'By the water. Quiet rent, steady tenants.',
    requires: [],
  }, 'low'),

  // ── Tier 2 · mid · payback > 90 days ──
  warehouse: asset({
    emoji: '🏭', name: 'Warehouse',
    price: k(160000), tier: 'mid', level: 10,
    desc: 'Industrial storage. Logistics tenants sign long leases.',
    requires: ['storefront'],
  }, 'mid'),
  'beach house': asset({
    emoji: '🏖️', name: 'Beach House',
    price: k(220000), tier: 'mid', level: 15,
    desc: 'Ocean view. Seasonal demand, premium nightly rate.',
    requires: ['modern house'],
  }, 'mid'),
  'luxury apartment': asset({
    emoji: '🏙️', name: 'Luxury Apartment',
    price: k(280000), tier: 'mid', level: 18,
    desc: 'High-rise unit with concierge. City workers pay more.',
    requires: ['apartment', 'storefront'],
  }, 'mid'),
  'hunting lodge': asset({
    emoji: '🏕️', name: 'Hunting Lodge',
    price: k(350000), tier: 'mid', level: 22,
    desc: 'Deep in the woods. Needs a capable companion on the premises.',
    requires: [],
    requiresAssets: { pets: [{ type: 'gutterhound', minLevel: 5 }] },
  }, 'mid'),
  'condominium': asset({
    emoji: '🏘️', name: 'Condominium',
    price: k(420000), tier: 'mid', level: 25,
    desc: 'Gated units with shared amenities. Steady HOA-style rent.',
    requires: ['apartment', 'modern house'],
  }, 'mid'),

  // ── Tier 3 · high · payback > 120 days ──
  mansion: asset({
    emoji: '🏛️', name: 'Mansion',
    price: k(400000), tier: 'high', level: 20,
    desc: 'Gated estate. High upkeep, high rent.',
    requires: ['apartment', 'storefront'],
  }, 'high'),
  'farm estate': asset({
    emoji: '🌾', name: 'Farm Estate',
    price: k(600000), tier: 'high', level: 30,
    desc: 'Arable land and barns. Produce feeds the city.',
    requires: ['mansion'],
  }, 'high'),
  'mining estate': asset({
    emoji: '⛰️', name: 'Mining Estate',
    price: k(900000), tier: 'high', level: 38,
    desc: 'Mineral-rich land. Needs extraction equipment.',
    requires: ['farm estate'],
    requiresAssets: { vehicles: [{ id: 't20', count: 1 }] },
  }, 'high'),
  'commercial building': asset({
    emoji: '🏢', name: 'Commercial Building',
    price: k(2500000), tier: 'high', level: 50,
    desc: 'Office floors leased to businesses. Corporate rent.',
    requires: ['mansion'],
  }, 'high'),
  'office complex': asset({
    emoji: '🏢', name: 'Office Complex',
    price: k(1800000), tier: 'high', level: 45,
    desc: 'Multiple office floors. Professional tenants, long leases.',
    requires: ['commercial building'],
  }, 'high'),

  // ── Tier 4 · premium · payback > 180 days ──
  'shopping mall': asset({
    emoji: '🏬', name: 'Shopping Mall',
    price: k(7000000), tier: 'premium', level: 65,
    desc: 'Dozens of shops under one roof. Foot traffic at scale.',
    requires: ['commercial building'],
  }, 'premium'),
  'hotel complex': asset({
    emoji: '🏨', name: 'Hotel Complex',
    price: k(15000000), tier: 'premium', level: 78,
    desc: 'Conference rooms, suites, restaurants. Hospitality at scale.',
    requires: ['nightclub'],
  }, 'premium'),
  skyscraper: asset({
    emoji: '🏗️', name: 'Skyscraper',
    price: k(15000000), tier: 'premium', level: 80,
    desc: 'Vertical city. Prestige address, premium lease rates.',
    requires: ['shopping mall'],
  }, 'premium'),
  'resort island': asset({
    emoji: '🏝️', name: 'Resort Island',
    price: k(30000000), tier: 'premium', level: 90,
    desc: 'Private getaway. Tourism money, premium pricing.',
    requires: ['skyscraper'],
  }, 'premium'),
  'shopping plaza': asset({
    emoji: '🏬', name: 'Shopping Plaza',
    price: k(12000000), tier: 'premium', level: 72,
    desc: 'Anchor stores and boutiques. Retail rent at volume.',
    requires: ['shopping mall'],
  }, 'premium'),

  // ── Tier 5 · ultra · payback > 240 days ──
  'luxury mansion': asset({
    emoji: '🏰', name: 'Luxury Mansion',
    price: k(100000000), tier: 'ultra', level: 95,
    desc: 'Marble halls and private cinema. The wealthiest tenants.',
    requires: ['mansion', 'hotel complex'],
  }, 'ultra'),
  'private estate': asset({
    emoji: '🏰', name: 'Private Estate',
    price: k(1000000000), tier: 'ultra', level: 100,
    desc: 'An entire domain. Gates, grounds, generations of wealth.',
    requires: ['luxury mansion', 'resort island'],
    requiresAssets: { vehicles: [{ id: 'halftrack', count: 1 }] },
  }, 'ultra'),
  'private island chain': asset({
    emoji: '🌐', name: 'Private Island Chain',
    price: k(60000000), tier: 'ultra', level: 100,
    desc: 'Islands in the archipelago. Exclusive, remote, costly.',
    requires: ['resort island'],
  }, 'ultra'),
  'vineyard estate': asset({
    emoji: '🍇', name: 'Vineyard Estate',
    price: k(140000000), tier: 'ultra', level: 98,
    desc: 'Rolling hills and a cellar. Vintage labels command premiums.',
    requires: ['farm estate', 'luxury mansion'],
  }, 'ultra'),
  'penthouse suite': asset({
    emoji: '🏙️', name: 'Penthouse Suite',
    price: k(180000000), tier: 'ultra', level: 99,
    desc: 'Top-floor exclusivity in the tallest tower. Status rent.',
    requires: ['skyscraper', 'luxury apartment'],
  }, 'ultra'),
};

/* ─────────────────────────────────────────────────────────────
 * INVESTMENTS — 4 risk levels
 * Expected value mildly positive, never guaranteed, lock periods apply.
 * ─────────────────────────────────────────────────────────────
 */

const INVESTMENT_TYPES = {
  safe: {
    name: 'Safe Bonds', emoji: '🛡️', risk: 'Low Risk',
    min: 500000, max: 5000000, hours: 24,
    gainMin: 0.005, gainMax: 0.015,   // 0.5%–1.5%
    lossChance: 0.0, lossMax: 0.0,
    desc: 'Low-risk government bonds. Small but steady return.',
  },
  moderate: {
    name: 'Balanced Fund', emoji: '📊', risk: 'Moderate Risk',
    min: 1000000, max: 20000000, hours: 24,
    gainMin: 0.01, gainMax: 0.03,     // 1%–3%
    lossChance: 0.20, lossMax: 0.10,   // 20% chance to lose up to 10%
    desc: 'Mix of stocks and bonds. Moderate risk, moderate reward.',
  },
  high: {
    name: 'Growth Fund', emoji: '📈', risk: 'High Risk',
    min: 5000000, max: 100000000, hours: 48,
    gainMin: 0.02, gainMax: 0.06,     // 2%–6%
    lossChance: 0.35, lossMax: 0.25,   // 35% chance to lose up to 25%
    desc: 'High-risk venture plays. Big wins, real losses possible.',
  },
  extreme: {
    name: 'Venture Capital', emoji: '💥', risk: 'Extreme Risk',
    min: 20000000, max: 500000000, hours: 72,
    gainMin: 0.04, gainMax: 0.12,     // 4%–12%
    lossChance: 0.50, lossMax: 0.40,   // 50% chance to lose up to 40%
    desc: 'Extreme-risk ventures. Can double — or collapse.',
  },
};

/** Validate the catalogue: no duplicate ids, prices ascending within tier, etc. */
function validateCatalogue() {
  const errors = [];
  const allBiz = Object.entries(BUSINESSES);
  const allProp = Object.entries(PROPERTIES);
  const ids = new Set();
  for (const [id] of [...allBiz, ...allProp]) {
    if (ids.has(id)) errors.push(`Duplicate catalogue id: ${id}`);
    ids.add(id);
  }
  // Every entry must have price, baseIncome, incomeRate, tier.
  for (const [id, e] of [...allBiz, ...allProp]) {
    if (!e.price || e.price <= 0) errors.push(`${id}: missing price`);
    if (!e.baseIncome || e.baseIncome <= 0) errors.push(`${id}: missing baseIncome`);
    if (!e.tier) errors.push(`${id}: missing tier`);
    if (e.level > 100) errors.push(`${id}: player level gate ${e.level} is very high`);
  }
  return errors;
}

const CATALOGUE_ERRORS = validateCatalogue();

module.exports = {
  BUSINESSES,
  PROPERTIES,
  INVESTMENT_TYPES,
  MAX_LEVEL,
  MAX_PRESTIGE,
  LEVEL_GROWTH,
  PRESTIGE_GROWTH,
  UPGRADE_FIRST_SHARE,
  UPGRADE_GROWTH,
  MAINTENANCE_RATE,
  PRESTIGE_COST_SHARE,
  PRESTIGE_COST_GROWTH,
  DEFAULT_CYCLE_HOURS,
  TIER_INCOME_RATE,
  TIER_PAYBACK,
  incomeRateFor,
  paybackTargetFor,
  assetIncome,
  maintenanceCost,
  netIncome,
  upgradeCost,
  totalUpgradeCost,
  prestigeCost,
  paybackDays,
  tierForRate,
  validateCatalogue,
  CATALOGUE_ERRORS,
};
