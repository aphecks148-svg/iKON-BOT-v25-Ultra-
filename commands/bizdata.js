'use strict';

/**
 * Shared business catalogue used by both the GTA `!business` command and the
 * economy `!biz*` commands, so one data store (`userDoc.business.owned`) feeds
 * a single set of prices, incomes and upgrades.
 */

const { k } = require('../bot/content');

/** Available businesses. Income is per collection cycle (12 hours).
 *
 * Every business now carries a level gate and an optional `requires` chain so
 * the empire must be built in order — you cannot buy the Media Empire before
 * you run a Diner. Income scales with tier: harder-to-unlock businesses pay
 * more per cycle to match the longer climb.
 */
const BUSINESSES = {
  diner: {
    emoji: '🍔', name: 'Diner', price: k(10000),
    income: k(2500), cycleHours: 12, level: 1,
    desc: 'Greasy spoon on the corner. Steady, small money.',
  },
  'pawn shop': {
    emoji: '💎', name: 'Pawn Shop', price: k(40000),
    income: k(7500), cycleHours: 12, level: 5,
    desc: 'Buy low, sell lower. The streets always need cash fast.',
  },
  'gun shop': {
    emoji: '🔫', name: 'Gun Shop', price: k(90000),
    income: k(15000), cycleHours: 12, level: 10,
    desc: 'Ammo and hardware. Dangerous but profitable.',
  },
  nightclub: {
    emoji: '🎵', name: 'Nightclub', price: k(200000),
    income: k(35000), cycleHours: 12, level: 15,
    requires: ['diner', 'pawn shop'],
    desc: 'Bottles, beats and backroom deals. Big money.',
  },
  casino: {
    emoji: '🎰', name: 'Casino', price: k(500000),
    income: k(90000), cycleHours: 12, level: 25,
    requires: ['nightclub'],
    desc: 'The house always wins — and the house is you.',
  },
  bank: {
    emoji: '🏦', name: 'Bank', price: k(1200000),
    income: k(250000), cycleHours: 12, level: 40,
    requires: ['casino'],
    desc: 'Vaults, interest and safe deposit boxes. Print money.',
  },
  'shipping company': {
    emoji: '🚢', name: 'Shipping Company', price: k(3000000),
    income: k(600000), cycleHours: 12, level: 55,
    requires: ['bank'],
    desc: 'Containers crossing oceans. Volume is profit.',
  },
  'tech corp': {
    emoji: '💻', name: 'Tech Corp', price: k(7000000),
    income: k(1500000), cycleHours: 12, level: 70,
    requires: ['shipping company'],
    desc: 'Code and servers. Scales without sleep.',
  },
  'media empire': {
    emoji: '📺', name: 'Media Empire', price: k(15000000),
    income: k(3500000), cycleHours: 12, level: 85,
    requires: ['tech corp'],
    desc: 'Screens in every living room. Attention is currency.',
  },
  'luxury hotel chain': {
    emoji: '🏨', name: 'Luxury Hotel Chain', price: k(30000000),
    income: k(8000000), cycleHours: 12, level: 100,
    requires: ['media empire'],
    desc: 'Suites for the elite. Opulence pays.',
  },
};

/** Available properties. Rent is collected once per day.
 *
 * Properties carry the same tiered level gates and `requires` chains as
 * businesses. The most expensive properties are locked behind a full ownership
 * ladder so progression stays meaningful.
 */
const PROPERTIES = {
  apartment: { emoji: '🏢', name: 'Apartment', price: k(40000), income: k(2500), daily: 1, level: 1 },
  storefront: { emoji: '🏪', name: 'Storefront', price: k(80000), income: k(7500), daily: 1, level: 5 },
  warehouse: { emoji: '🏭', name: 'Warehouse', price: k(160000), income: k(15000), daily: 1, level: 10 },
  mansion: { emoji: '🏛️', name: 'Mansion', price: k(400000), income: k(35000), daily: 1, level: 20, requires: ['apartment', 'storefront'] },
  penthouse: { emoji: '🏙️', name: 'Penthouse', price: k(1000000), income: k(90000), daily: 1, level: 35, requires: ['mansion'] },
  'office building': { emoji: '🏢', name: 'Office Building', price: k(2500000), income: k(250000), daily: 1, level: 50, requires: ['penthouse'] },
  'shopping mall': { emoji: '🏬', name: 'Shopping Mall', price: k(7000000), income: k(600000), daily: 1, level: 65, requires: ['office building'] },
  skyscraper: { emoji: '🏗️', name: 'Skyscraper', price: k(15000000), income: k(1500000), daily: 1, level: 80, requires: ['shopping mall'] },
  'resort island': { emoji: '🏝️', name: 'Resort Island', price: k(30000000), income: k(3500000), daily: 1, level: 90, requires: ['skyscraper'] },
  'private island chain': { emoji: '🌐', name: 'Private Island Chain', price: k(60000000), income: k(10000000), daily: 1, level: 100, requires: ['resort island'] },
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

/** Check whether a hunter meets the level and prerequisite-chain requirements
 * to buy a business or property. `ownedIds` is the list of ids already owned
 * (business or property, either catalogue works since both are keyed by id). */
function meetsRequirements(userDoc, itemId, ownedIds) {
  const data = BUSINESSES[itemId] || PROPERTIES[itemId];
  if (!data) return { ok: false, reason: 'That business or property does not exist.' };
  const level = Number(userDoc && userDoc.level) || 1;
  if (level < (data.level || 1)) {
    return { ok: false, reason: `Needs hunter Level ${data.level || 1} — you are Level ${level}.` };
  }
  const reqs = data.requires || [];
  if (reqs.length) {
    const owned = new Set((ownedIds || []).map((x) => String(x).toLowerCase()));
    const missing = reqs.filter((r) => !owned.has(String(r).toLowerCase()));
    if (missing.length) {
      return { ok: false, reason: `You must own ${missing.join(', ')} first.` };
    }
  }
  return { ok: true };
}

module.exports = { BUSINESSES, BIZ_UPGRADES, PROPERTIES, bizIncome, meetsRequirements };
