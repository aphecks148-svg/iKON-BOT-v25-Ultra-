const { formatMoney } = require('../bot/helpers');
'use strict';

/**
 * Shared business/property rules for the economy `!biz*` commands and the
 * management commands in cmds_11.
 *
 * One income formula, one lookup (id or name), one upgrade planner. The
 * commands in cmds_2 and cmds_11 used to each keep a private copy, which is
 * how the same business could end up with different costs and payouts.
 *
 * Income model: catalogue base × level multiplier (1 + 20% per level past 1)
 * × upgrade multipliers (each upgrade is ×1.10 on top of its own incomeMult)
 * × employee multiplier (+5% per employee) × the 1.5 passive-income boost.
 * The base always comes from the catalogue, never from a snapshot on the
 * document, so an old record with an inflated `income` field cannot compound.
 */

const { BUSINESSES, BIZ_UPGRADES, PROPERTIES, meetsRequirements } = require('./bizdata');
const economy = require('../bot/economy');
const CASH = 'K-Cash';
const INCOME_BOOST = 1.25;
const UPGRADE_INCOME_MULT = 1.10;
const EMPLOYEE_INCOME_MULT = 0.05;

const kc = (v) => `${formatMoney(v)} ${CASH}`;

/** Income one owned business/property would pay right now. */
function bizIncomeOf(owned, baseIncome) {
  const base = Math.max(0, Math.floor(Number(baseIncome) || 0));
  const level = Math.max(1, Math.floor(Number(owned && owned.level) || 1));
  const levelMult = 1 + (level - 1) * 0.2;
  const upgradeMult = (owned && owned.upgrades || []).reduce(
    (m, u) => m * (BIZ_UPGRADES[u] ? BIZ_UPGRADES[u].incomeMult * UPGRADE_INCOME_MULT : 1),
    1,
  );
  const employees = Math.max(0, Math.floor(Number(owned && owned.employees) || 0));
  const employeeMult = 1 + employees * EMPLOYEE_INCOME_MULT;
  return Math.floor(base * levelMult * upgradeMult * employeeMult * INCOME_BOOST);
}

/** Current income for an owned entry, using its catalogue base. */
function currentIncome(owned) {
  const data = BUSINESSES[owned.id] || PROPERTIES[owned.id];
  if (!data) return 0;
  return bizIncomeOf(owned, data.income);
}

/** Initialize the business subdocument, including any legacy/extra lists. */
function initBiz(userDoc) {
  if (!userDoc.business) userDoc.business = {};
  if (!Array.isArray(userDoc.business.owned)) userDoc.business.owned = [];
  if (!Array.isArray(userDoc.business.partnerships)) userDoc.business.partnerships = [];
  return userDoc.business;
}

/** Initialize the property subdocument, including short-term rentals. */
function initProp(userDoc) {
  if (!userDoc.property) userDoc.property = {};
  if (!Array.isArray(userDoc.property.owned)) userDoc.property.owned = [];
  if (!Array.isArray(userDoc.property.rented)) userDoc.property.rented = [];
  return userDoc.property;
}

/** Find an owned business by id or by name (exact or unique partial). */
function findBiz(userDoc, id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  return initBiz(userDoc).owned.find((x) => {
    const data = BUSINESSES[x.id];
    const name = data ? String(data.name).toLowerCase() : '';
    return String(x.id).toLowerCase() === q || name === q || name.includes(q);
  }) || null;
}

/** Find an owned property by id or by name (exact or unique partial). */
function findProp(userDoc, id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  return initProp(userDoc).owned.find((x) => {
    const data = PROPERTIES[x.id];
    const name = data ? String(data.name).toLowerCase() : '';
    return String(x.id).toLowerCase() === q || name === q || name.includes(q);
  }) || null;
}

/** Resolve an owned business to its record and catalogue entry. */
function resolveBiz(userDoc, id) {
  const owned = findBiz(userDoc, id);
  if (!owned) return null;
  const data = BUSINESSES[owned.id];
  return data ? { owned, data } : null;
}

/** Resolve an owned property to its record and catalogue entry. */
function resolveProp(userDoc, id) {
  const owned = findProp(userDoc, id);
  if (!owned) return null;
  const data = PROPERTIES[owned.id];
  return data ? { owned, data } : null;
}

/** Catalogue business key by id or name (for buy/create commands). */
function findCatalogBiz(id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  if (BUSINESSES[q]) return q;
  const hit = Object.entries(BUSINESSES).find(([, b]) => b.name.toLowerCase() === q);
  return hit ? hit[0] : null;
}

/** Catalogue property key by id or name (for rent commands). */
function findCatalogProp(id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  if (PROPERTIES[q]) return q;
  const hit = Object.entries(PROPERTIES).find(([, p]) => p.name.toLowerCase() === q);
  return hit ? hit[0] : null;
}

/** Calendar-day comparison in the server's local timezone. */
function sameDay(a, b) {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear()
    && da.getMonth() === db.getMonth()
    && da.getDate() === db.getDate();
}

/**
 * Collect income from every ready entry in `list`, once per cycle.
 * The formula lives here so `!bizcollect`, `!propcollect` and the status
 * commands cannot drift apart. `perHour` maps a catalogue entry to its cycle
 * length in hours (businesses use their own; properties pay daily).
 * @returns {Promise<{total:number, collected:number}>}
 */
async function collectOwned(userDoc, list, deps, opts = {}) {
  const { save, ledger, clamp } = deps;
  const perHour = opts.perHour || ((data) => data.cycleHours);
  const now = Date.now();
  let total = 0;
  let collected = 0;
  for (const entry of list) {
    const data = BUSINESSES[entry.id] || PROPERTIES[entry.id];
    if (!data) continue;
    // GTA entries live in the same arrays but are a separate economy.
    if (entry.src === 'gta') continue;
    const last = entry.lastCollect ? new Date(entry.lastCollect).getTime() : 0;
    const cycleMs = perHour(data) * 60 * 60 * 1000;
    if (now - last < cycleMs) continue;
    entry.lastCollect = new Date();
    total += bizIncomeOf(entry, data.income);
    collected += 1;
  }
  if (total > 0) {
    await economy.addMoney(userDoc, total, opts.ledgerAction || 'biz_income', {
      source: opts.source || 'businesses',
      collected,
    });
    await save(userDoc);
  }
  return { total, collected };
}

const UPGRADE_TYPES = Object.keys(BIZ_UPGRADES);

/**
 * Apply a planned upgrade: pay, push the upgrade key, raise the level.
 * The base `income` snapshot is deliberately left alone — current income is
 * derived from the catalogue plus level/upgrades/employees, so an old
 * inflated snapshot cannot compound.
 */
async function applyUpgrade(userDoc, plan, deps) {
  const { debit, save } = deps;
  await debit(userDoc, plan.cost, plan.kind === 'biz' ? 'biz_upgrade' : 'prop_upgrade', {
    id: plan.owned.id,
    upgrade: plan.next,
  });
  plan.owned.upgrades = (plan.owned.upgrades || []).concat([plan.next]);
  plan.owned.level += 1;
  await save(userDoc);
  return { after: bizIncomeOf(plan.owned, plan.baseIncome) };
}

/**
 * Plan (but do not apply) one business/property upgrade.
 * @param {'biz'|'prop'} kind
 * @returns {{ok:true, owned, data, up, next, cost, before, baseIncome}
 *         | {ok:false, error, ...}}
 */
const MAX_UPGRADES = 10;

function planUpgrade(kind, userDoc, id, requestedUpgrade) {
  const resolved = kind === 'biz' ? resolveBiz(userDoc, id) : resolveProp(userDoc, id);
  if (!resolved) return { ok: false, error: 'not_owned' };
  const { owned, data } = resolved;
  const current = owned.upgrades || [];

  if (current.length >= MAX_UPGRADES) {
    return { ok: false, error: 'fully_upgraded', name: data.name };
  }
  let next = null;
  if (requestedUpgrade) {
    if (!UPGRADE_TYPES.includes(requestedUpgrade)) return { ok: false, error: 'bad_upgrade' };
    next = requestedUpgrade;
  } else {
    // Cycle through upgrade types: pick the one with fewest purchases so far.
    const counts = {};
    for (const u of UPGRADE_TYPES) counts[u] = 0;
    for (const u of current) counts[u] = (counts[u] || 0) + 1;
    let minCount = Infinity;
    for (const u of UPGRADE_TYPES) {
      if (counts[u] < minCount) { minCount = counts[u]; next = u; }
    }
  }

  const up = BIZ_UPGRADES[next];
  const upgradeLevel = current.length + 1;
  // Difficult requirements: each upgrade level requires higher player level
  const requiredPlayerLevel = 1 + upgradeLevel * 5;
  if ((userDoc.level || 1) < requiredPlayerLevel) {
    return { ok: false, error: 'level_too_low', name: data.name, requiredLevel: requiredPlayerLevel };
  }
  // Steeper cost scaling: 2.0x per level instead of 1.5x
  const costMult = 2.0;
  const cost = kind === 'biz'
    ? Math.floor(data.price * Math.pow(costMult, upgradeLevel))
    : Math.floor(data.income * 10 * Math.pow(costMult, upgradeLevel));
  return {
    ok: true,
    kind,
    owned,
    data,
    up,
    next,
    cost,
    before: bizIncomeOf(owned, data.income),
    baseIncome: data.income,
    requiredLevel: requiredPlayerLevel,
  };
}

module.exports = {
  BUSINESSES,
  BIZ_UPGRADES,
  PROPERTIES,
  UPGRADE_TYPES,
  INCOME_BOOST,
  UPGRADE_INCOME_MULT,
  EMPLOYEE_INCOME_MULT,
  kc,
  bizIncomeOf,
  currentIncome,
  initBiz,
  initProp,
  findBiz,
  findProp,
  resolveBiz,
  resolveProp,
  findCatalogBiz,
  findCatalogProp,
  applyUpgrade,
  collectOwned,
  sameDay,
  planUpgrade,
  meetsRequirements,
};