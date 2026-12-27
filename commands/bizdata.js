'use strict';

/**
 * Shared business catalogue used by both the GTA `!business` command and the
 * economy `!biz*` commands, so one data store (`userDoc.business.owned`) feeds
 * a single set of prices, incomes and upgrades.
 */

const { k } = require('../bot/content');

/** Available businesses. Income is per collection cycle (12 hours). */
const BUSINESSES = {
  diner: {
    emoji: '🍔', name: 'Diner', price: k(10000),
    income: k(1000), cycleHours: 12, level: 1,
    desc: 'Greasy spoon on the corner. Steady, small money.',
  },
  'pawn shop': {
    emoji: '💎', name: 'Pawn Shop', price: k(25000),
    income: k(2500), cycleHours: 12, level: 1,
    desc: 'Buy low, sell lower. The streets always need cash fast.',
  },
  'gun shop': {
    emoji: '🔫', name: 'Gun Shop', price: k(50000),
    income: k(5000), cycleHours: 12, level: 1,
    desc: 'Ammo and hardware. Dangerous but profitable.',
  },
  nightclub: {
    emoji: '🎵', name: 'Nightclub', price: k(100000),
    income: k(10000), cycleHours: 12, level: 1,
    desc: 'Bottles, beats and backroom deals. Big money.',
  },
  casino: {
    emoji: '🎰', name: 'Casino', price: k(250000),
    income: k(25000), cycleHours: 12, level: 1,
    desc: 'The house always wins — and the house is you.',
  },
  bank: {
    emoji: '🏦', name: 'Bank', price: k(500000),
    income: k(50000), cycleHours: 12, level: 1,
    desc: 'Vaults, interest and safe deposit boxes. Print money.',
  },
  'shipping company': {
    emoji: '🚢', name: 'Shipping Company', price: k(1000000),
    income: k(100000), cycleHours: 12, level: 1,
    desc: 'Containers crossing oceans. Volume is profit.',
  },
  'tech corp': {
    emoji: '💻', name: 'Tech Corp', price: k(2000000),
    income: k(250000), cycleHours: 12, level: 1,
    desc: 'Code and servers. Scales without sleep.',
  },
  'media empire': {
    emoji: '📺', name: 'Media Empire', price: k(5000000),
    income: k(750000), cycleHours: 12, level: 1,
    desc: 'Screens in every living room. Attention is currency.',
  },
  'luxury hotel chain': {
    emoji: '🏨', name: 'Luxury Hotel Chain', price: k(10000000),
    income: k(2000000), cycleHours: 12, level: 1,
    desc: 'Suites for the elite. Opulence pays.',
  },
};

/** Available properties. Rent is collected once per day. */
const PROPERTIES = {
  apartment: { emoji: '🏢', name: 'Apartment', price: k(25000), income: k(1000), daily: 1 },
  storefront: { emoji: '🏪', name: 'Storefront', price: k(50000), income: k(2500), daily: 1 },
  warehouse: { emoji: '🏭', name: 'Warehouse', price: k(75000), income: k(4000), daily: 1 },
  mansion: { emoji: '🏛️', name: 'Mansion', price: k(200000), income: k(10000), daily: 1 },
  penthouse: { emoji: '🏙️', name: 'Penthouse', price: k(500000), income: k(25000), daily: 1 },
  'office building': { emoji: '🏢', name: 'Office Building', price: k(1000000), income: k(50000), daily: 1 },
  'shopping mall': { emoji: '🏬', name: 'Shopping Mall', price: k(2000000), income: k(100000), daily: 1 },
  skyscraper: { emoji: '🏗️', name: 'Skyscraper', price: k(5000000), income: k(250000), daily: 1 },
  'resort island': { emoji: '🏝️', name: 'Resort Island', price: k(10000000), income: k(500000), daily: 1 },
  'private island chain': { emoji: '🌐', name: 'Private Island Chain', price: k(20000000), income: k(1000000), daily: 1 },
};

/** Upgrades for a business. Each level multiplies income. */
const BIZ_UPGRADES = {
  security: { emoji: '🔒', name: 'Security', costMult: 1.5, incomeMult: 1.1, desc: 'Less likely to be robbed.' },
  marketing: { emoji: '📢', name: 'Marketing', costMult: 1.5, incomeMult: 1.25, desc: 'More customers, more cash.' },
  equipment: { emoji: '⚙️', name: 'Equipment', costMult: 1.5, incomeMult: 1.4, desc: 'Faster turnover, higher yield.' },
};

/** Income for a specific owned business record. */
function bizIncome(biz) {
  const data = BUSINESSES[biz.id];
  if (!data) return 0;
  const levelMult = 1 + ((biz.level || 1) - 1) * 0.2;
  const upgradeMult = (biz.upgrades || []).reduce((m, u) => m * (BIZ_UPGRADES[u] ? BIZ_UPGRADES[u].incomeMult : 1), 1);
  return Math.floor(data.income * levelMult * upgradeMult);
}

module.exports = { BUSINESSES, BIZ_UPGRADES, PROPERTIES, bizIncome };
