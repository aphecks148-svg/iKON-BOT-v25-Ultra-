'use strict';

/**
 * MODULE: commands/bizcommon.js — Shared business/property/prestige rules
 *
 * Rebuilds the asset economy on top of `commands/bizdata.js` (the single
 * catalogue) and `bot/economy.js` (the centralized money engine). One income
 * formula, one upgrade planner, one collect path, one prestige path — used by
 * every `!biz*` / `!prop*` command so prices and payouts can never drift.
 *
 * OWNED ENTRY SHAPE (additive; old documents keep working):
 *   {
 *     id, level (1-50), prestige (0-10), lastCollect, employees,
 *     upgrades: [],                // level numbers purchased
 *     xp,                          // asset xp
 *     totalInvested,               // purchase + all upgrade costs
 *     totalRevenue,                // gross income collected
 *     totalMaintenance,            // maintenance deducted
 *     value,                       // current book value (== totalInvested)
 *     history: [{at, type, amount, note}],  // capped at 50
 *   }
 *
 * INCOME (per 24h cycle):
 *   gross  = baseIncome × (1 + (level−1) × 0.04) × (1 + prestige × 0.05)
 *   maint  = price × 0.001
 *   net    = max(0, gross − maint)   ← what is actually paid out
 *
 * UPGRADE (level → level+1):
 *   cost = price × 0.02 × 1.027^(level−1) × (1 + prestige × 0.2)
 *   sum of all 49 upgrades ≈ 2 × purchase price
 *
 * PRESTIGE (level 50 → reset to 1, prestige +1, max 10):
 *   cost = price × 0.5 × (prestige+1) × 1.2^(prestige)
 *   after prestige: upgrade costs × (1 + prestige × 0.2)
 *   wallet, inventory, RPG level and unrelated progress never touched
 */

const { formatMoney } = require('../bot/helpers');
const {
  BUSINESSES, PROPERTIES, MAX_LEVEL, MAX_PRESTIGE,
  assetIncome, maintenanceCost, netIncome,
  upgradeCost, totalUpgradeCost, prestigeCost, paybackDays,
} = require('./bizdata');
const economy = require('../bot/economy');

const CASH = 'K-Cash';
const MAX_HISTORY = 50;

const kc = (v) => `${formatMoney(v)} ${CASH}`;

/** ── SUBDOC INITIALIZATION ─────────────────────────────────────────── */

function initBiz(userDoc) {
  if (!userDoc.business) userDoc.business = {};
  if (!Array.isArray(userDoc.business.owned)) userDoc.business.owned = [];
  if (!Array.isArray(userDoc.business.partnerships)) userDoc.business.partnerships = [];
  return userDoc.business;
}

function initProp(userDoc) {
  if (!userDoc.property) userDoc.property = {};
  if (!Array.isArray(userDoc.property.owned)) userDoc.property.owned = [];
  if (!Array.isArray(userDoc.property.rented)) userDoc.property.rented = [];
  return userDoc.property;
}

/** ── LOOKUPS ───────────────────────────────────────────────────────── */

function findBiz(userDoc, id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  return initBiz(userDoc).owned.find((x) => {
    const data = BUSINESSES[x.id];
    const name = data ? String(data.name).toLowerCase() : '';
    return String(x.id).toLowerCase() === q || name === q || name.includes(q);
  }) || null;
}

function findProp(userDoc, id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  return initProp(userDoc).owned.find((x) => {
    const data = PROPERTIES[x.id];
    const name = data ? String(data.name).toLowerCase() : '';
    return String(x.id).toLowerCase() === q || name === q || name.includes(q);
  }) || null;
}

function resolveBiz(userDoc, id) {
  const owned = findBiz(userDoc, id);
  if (!owned) return null;
  const data = BUSINESSES[owned.id];
  return data ? { owned, data } : null;
}

function resolveProp(userDoc, id) {
  const owned = findProp(userDoc, id);
  if (!owned) return null;
  const data = PROPERTIES[owned.id];
  return data ? { owned, data } : null;
}

function findCatalogBiz(id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  if (BUSINESSES[q]) return q;
  const hit = Object.entries(BUSINESSES).find(([, b]) => b.name.toLowerCase() === q);
  return hit ? hit[0] : null;
}

function findCatalogProp(id) {
  const q = String(id || '').toLowerCase();
  if (!q) return null;
  if (PROPERTIES[q]) return q;
  const hit = Object.entries(PROPERTIES).find(([, p]) => p.name.toLowerCase() === q);
  return hit ? hit[0] : null;
}

/** ── INCOME / MAINTENANCE ──────────────────────────────────────────── */

function bizIncome(owned, data) {
  return assetIncome(owned, data.baseIncome);
}

function propIncome(owned, data) {
  return assetIncome(owned, data.baseIncome);
}

/** ── UPGRADE PLANNING ──────────────────────────────────────────────── */

/**
 * Plan one level-upgrade (level → level+1). Checks the cap, the player's
 * actual requirements and the wallet cost without mutating anything.
 * @returns {object} {ok, kind, owned, data, nextLevel, cost, before, after,
 *   requiredLevel, requiredPrestige, missing} or {ok:false, error, ...}
 */
async function planUpgrade(kind, userDoc, id) {
  const resolved = kind === 'biz' ? resolveBiz(userDoc, id) : resolveProp(userDoc, id);
  if (!resolved) return { ok: false, error: 'not_owned' };
  const { owned, data } = resolved;
  const level = Math.max(1, Math.floor(Number(owned.level) || 1));
  const prestige = Math.max(0, Math.floor(Number(owned.prestige) || 0));
  if (level >= MAX_LEVEL) {
    return { ok: false, error: 'max_level', name: data.name, level };
  }
  const nextLevel = level + 1;
  const cost = upgradeCost(data, level, prestige);
  if (cost === null) {
    return { ok: false, error: 'max_level', name: data.name, level };
  }
  // Player level gate: each asset tier expects progressively higher hunter level.
  const requiredPlayerLevel = Math.max(data.level || 1, 1 + Math.floor((level - 1) * 2));
  const missing = await checkAssetRequirements(userDoc, owned, data, requiredPlayerLevel, prestige);
  if (!missing.ok) {
    return { ok: false, error: 'requirements', name: data.name, missing: missing.reason, requiredLevel: missing.requiredLevel };
  }
  const before = bizIncome(owned, data);
  const after = netIncome({ level: nextLevel, prestige }, data);
  return {
    ok: true, kind, owned, data, nextLevel, cost,
    before, after, requiredLevel: requiredPlayerLevel, requiredPrestige: prestige,
  };
}

/** Apply a planned upgrade: debit, increment level, record history + totals. */
async function applyUpgrade(kind, userDoc, plan, deps) {
  const { debit, save } = deps;
  await debit(userDoc, plan.cost, kind === 'biz' ? 'biz_upgrade' : 'prop_upgrade', {
    id: plan.owned.id, level: plan.nextLevel, name: plan.data.name,
  });
  plan.owned.level = plan.nextLevel;
  plan.owned.upgrades = (plan.owned.upgrades || []).concat([plan.nextLevel]);
  plan.owned.totalInvested = Math.floor((plan.owned.totalInvested || 0) + plan.cost);
  plan.owned.value = Math.floor((plan.owned.totalInvested || plan.owned.data.price));
  await pushHistory(plan.owned, 'upgrade', plan.cost, `Upgraded to L${plan.nextLevel}`);
  await save(userDoc);
  return { after: netIncome({ level: plan.nextLevel, prestige: plan.owned.prestige }, plan.data) };
}

/** ── PRESTIGE ──────────────────────────────────────────────────────── */

/**
 * Plan a prestige: requires level 50, prestige < 10, and the prestige cost.
 * Resets level → 1 for this asset only, keeps ownership + history + totals.
 */
async function planPrestige(kind, userDoc, id) {
  const resolved = kind === 'biz' ? resolveBiz(userDoc, id) : resolveProp(userDoc, id);
  if (!resolved) return { ok: false, error: 'not_owned' };
  const { owned, data } = resolved;
  const level = Math.max(1, Math.floor(Number(owned.level) || 1));
  const prestige = Math.max(0, Math.floor(Number(owned.prestige) || 0));
  if (level < MAX_LEVEL) {
    return { ok: false, error: 'not_max_level', name: data.name, level };
  }
  if (prestige >= MAX_PRESTIGE) {
    return { ok: false, error: 'max_prestige', name: data.name, prestige };
  }
  const cost = prestigeCost(data, prestige);
  if (cost === null) {
    return { ok: false, error: 'max_prestige', name: data.name, prestige };
  }
  const playerPrestige = Math.max(0, Math.floor(Number(userDoc.prestige) || 0));
  const missing = await checkAssetRequirements(userDoc, owned, data, data.level || 1, playerPrestige);
  if (!missing.ok) {
    return { ok: false, error: 'requirements', name: data.name, missing: missing.reason, requiredLevel: missing.requiredLevel };
  }
  const nextPrestige = prestige + 1;
  return {
    ok: true, kind, owned, data, cost, nextPrestige, currentPrestige: prestige,
    playerPrestige, requiredLevel: data.level || 1,
  };
}

/** Apply a planned prestige: debit, reset level to 1, increment prestige. */
async function applyPrestige(kind, userDoc, plan, deps) {
  const { debit, save } = deps;
  await debit(userDoc, plan.cost, kind === 'biz' ? 'biz_prestige' : 'prop_prestige', {
    id: plan.owned.id, prestige: plan.nextPrestige, name: plan.data.name,
  });
  plan.owned.level = 1;
  plan.owned.prestige = plan.nextPrestige;
  // Upgrade costs scale with prestige; income multiplier is modest. Totals are
  // preserved (cumulative), only the level resets for this asset.
  await pushHistory(plan.owned, 'prestige', plan.cost, `Prestiged to ${plan.nextPrestige}`);
  await save(userDoc);
  return { after: netIncome({ level: 1, prestige: plan.nextPrestige }, plan.data) };
}

/** ── COLLECT ───────────────────────────────────────────────────────── */

function sameDay(a, b) {
  const da = new Date(a); const db = new Date(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

function humanDur(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s || !parts.length) parts.push(`${s}s`);
  return parts.join(' ');
}

/**
 * Collect income from every ready entry in `list`, once per cycle.
 * Deducts maintenance from gross, pays net, and records totals/history.
 * Anti-exploit: an entry collected within the last 2 minutes is treated as
 * "already claimed" (prevents rapid re-runs); each entry collects at most once
 * per cycle because lastCollect is advanced before payout.
 * @returns {Promise<{total,net,collected,pending,nextReadyAt,justClaimed}>}
 */
async function collectOwned(userDoc, list, deps, opts = {}) {
  const { save, ledger, clamp } = deps;
  const perHour = opts.perHour || (() => DEFAULT_CYCLE_HOURS);
  const now = Date.now();
  let total = 0;   // net paid out
  let gross = 0;
  let maintTotal = 0;
  let collected = 0;
  let pending = 0;
  let nextReadyAt = 0;
  let justClaimed = false;
  for (const entry of list) {
    const data = BUSINESSES[entry.id] || PROPERTIES[entry.id];
    if (!data) continue;
    if (entry.src === 'gta') continue;
    const last = entry.lastCollect ? new Date(entry.lastCollect).getTime() : 0;
    const cycleMs = (perHour(data) || DEFAULT_CYCLE_HOURS) * 60 * 60 * 1000;
    if (now - last < cycleMs) {
      pending += 1;
      if (now - last < 120000) justClaimed = true;
      const readyAt = last + cycleMs;
      if (!nextReadyAt || readyAt < nextReadyAt) nextReadyAt = readyAt;
      continue;
    }
    const g = bizIncome(entry, data);
    const m = maintenanceCost(data);
    const n = Math.max(0, g - m);
    entry.lastCollect = new Date();
    entry.totalRevenue = Math.floor((entry.totalRevenue || 0) + g);
    entry.totalMaintenance = Math.floor((entry.totalMaintenance || 0) + m);
    if (n > 0) {
      total += n;
      gross += g;
      maintTotal += m;
      collected += 1;
      await pushHistory(entry, 'income', n, `Collected L${entry.level} income`);
    }
  }
  if (total > 0) {
    await economy.addMoney(userDoc, total, opts.ledgerAction || 'biz_income', {
      source: opts.source || 'businesses',
      collected,
      gross,
      maintenance: maintTotal,
    });
    await save(userDoc);
    await economy.trackIncome(userDoc.uid, total, opts.source || 'businesses', 'bizcollect', userDoc);
  }
  return { total, net: total, gross, collected, pending, nextReadyAt, justClaimed };
}

/** ── REQUIREMENTS (cross-category, existing DB fields only) ─────────── */

/**
 * Check every requirement an asset places on the hunter. All of these read
 * existing shapes: userDoc.level, userDoc.prestige, userDoc.gta.cars,
 * userDoc.gta.weapons, userDoc.rpg.achievements, plus the Pet and Inventory
 * collections (both already modelled). Never invents a new DB field.
 */
async function checkAssetRequirements(userDoc, owned, data, requiredPlayerLevel, playerPrestige) {
  const reqs = data.requiresAssets || {};
  const level = Math.max(1, Math.floor(Number(userDoc && userDoc.level) || 1));
  const prestige = Math.max(0, Math.floor(Number(userDoc && userDoc.prestige) || 0));

  if (level < requiredPlayerLevel) {
    return { ok: false, reason: `Needs hunter Level ${requiredPlayerLevel} — you are Level ${level}.`, requiredLevel: requiredPlayerLevel };
  }
  if (prestige < (reqs.playerPrestige || 0)) {
    return { ok: false, reason: `Needs player Prestige ${reqs.playerPrestige} — you are Prestige ${prestige}.`, requiredPrestige: reqs.playerPrestige };
  }

  // Prerequisite businesses / properties already owned.
  const bizOwned = new Set(((userDoc.business && userDoc.business.owned) || []).map((x) => String(x.id).toLowerCase()));
  const propOwned = new Set(((userDoc.property && userDoc.property.owned) || []).map((x) => String(x.id).toLowerCase()));
  for (const req of (reqs.businesses || [])) {
    if (!bizOwned.has(String(req).toLowerCase())) {
      return { ok: false, reason: `You must own the ${catalogueName(BUSINESSES, req) || req} business first.` };
    }
  }
  for (const req of (reqs.properties || [])) {
    if (!propOwned.has(String(req).toLowerCase())) {
      return { ok: false, reason: `You must own the ${catalogueName(PROPERTIES, req) || req} property first.` };
    }
  }

  // Vehicles (userDoc.gta.cars: [{id,...}]).
  const cars = (userDoc.gta && Array.isArray(userDoc.gta.cars)) ? userDoc.gta.cars : [];
  for (const req of (reqs.vehicles || [])) {
    const have = cars.filter((c) => c && String(c.id).toLowerCase() === String(req.id).toLowerCase()).length;
    if (have < (req.count || 1)) {
      return { ok: false, reason: `Needs ${req.count || 1}× vehicle "${req.id}" — you own ${have}.` };
    }
  }

  // Weapons (userDoc.gta.weapons: [{id,...}]).
  const weapons = (userDoc.gta && Array.isArray(userDoc.gta.weapons)) ? userDoc.gta.weapons : [];
  for (const req of (reqs.weapons || [])) {
    const have = weapons.filter((w) => w && String(w.id).toLowerCase() === String(req.id).toLowerCase()).length;
    if (have < (req.count || 1)) {
      return { ok: false, reason: `Needs ${req.count || 1}× weapon "${req.id}" — you own ${have}.` };
    }
  }

  // Pets (Pet collection: ownerUid + type + level).
  for (const req of (reqs.pets || [])) {
    try {
      const Pet = require('../models/Pet');
      const have = await Pet.countDocuments({
        ownerUid: String(userDoc.uid),
        type: String(req.type),
        isDead: { $ne: true },
        level: { $gte: Number(req.minLevel || 1) },
      });
      if (have < (req.count || 1)) {
        return { ok: false, reason: `Needs ${req.count || 1}× ${req.type} (L${req.minLevel || 1}+) — you own ${have}.` };
      }
    } catch {
      return { ok: false, reason: `Pet requirement (${req.type}) could not be verified.` };
    }
  }

  // Achievements (userDoc.rpg.achievements: [String]).
  const achievements = new Set(((userDoc.rpg && userDoc.rpg.achievements) || []).map(String));
  for (const req of (reqs.achievements || [])) {
    if (!achievements.has(String(req))) {
      return { ok: false, reason: `Needs the "${req}" achievement first.` };
    }
  }

  return { ok: true };
}

function catalogueName(catalogue, id) {
  const entry = catalogue[id] || Object.values(catalogue).find((e) => e.name.toLowerCase() === String(id).toLowerCase());
  return entry ? entry.name : null;
}

/** ── HISTORY ───────────────────────────────────────────────────────── */

async function pushHistory(owned, type, amount, note) {
  if (!Array.isArray(owned.history)) owned.history = [];
  owned.history.unshift({ at: new Date(), type, amount: Math.floor(amount), note: String(note) });
  if (owned.history.length > MAX_HISTORY) owned.history = owned.history.slice(0, MAX_HISTORY);
}

/** ── DASHBOARD SUMMARY ─────────────────────────────────────────────── */

/**
 * Build a profile summary line for one owned asset.
 * @returns {string} one formatted line
 */
function assetSummaryLine(kind, owned, data) {
  const level = Math.max(1, Math.floor(Number(owned.level) || 1));
  const prestige = Math.max(0, Math.floor(Number(owned.prestige) || 0));
  const income = netIncome(owned, data);
  const invested = Math.floor(owned.totalInvested || data.price);
  const revenue = Math.floor(owned.totalRevenue || 0);
  const netProfit = revenue - Math.floor(owned.totalMaintenance || 0);
  const last = owned.lastCollect ? new Date(owned.lastCollect).getTime() : 0;
  const now = Date.now();
  const cycleMs = (data.cycleHours || DEFAULT_CYCLE_HOURS) * 60 * 60 * 1000;
  const ready = now - last >= cycleMs;
  const prestigeLabel = prestige === 0 ? '—' : `P${prestige}`;
  return `${data.emoji} **${data.name}** L${level}/${MAX_LEVEL} · Prestige ${prestigeLabel} · ` +
    `+${kc(income)}/${data.cycleHours}h${ready ? ' ✅' : ' ⏳'} · ` +
    `invested ${kc(invested)} · net ${kc(netProfit)}`;
}

/** Aggregate summary across all owned assets of one kind. */
function assetAggregate(userDoc, kind) {
  const list = kind === 'biz' ? (initBiz(userDoc).owned || []) : (initProp(userDoc).owned || []);
  let invested = 0, revenue = 0, maintenance = 0, income = 0, count = 0;
  for (const entry of list) {
    const data = kind === 'biz' ? BUSINESSES[entry.id] : PROPERTIES[entry.id];
    if (!data) continue;
    count += 1;
    invested += Math.floor(entry.totalInvested || data.price);
    revenue += Math.floor(entry.totalRevenue || 0);
    maintenance += Math.floor(entry.totalMaintenance || 0);
    income += netIncome(entry, data);
  }
  return { count, invested, revenue, maintenance, net: revenue - maintenance, income };
}

module.exports = {
  BUSINESSES, PROPERTIES, MAX_LEVEL, MAX_PRESTIGE,
  CASH, kc,
  initBiz, initProp,
  findBiz, findProp, resolveBiz, resolveProp,
  findCatalogBiz, findCatalogProp,
  bizIncome, propIncome, netIncome, maintenanceCost,
  assetIncome,
  upgradeCost, totalUpgradeCost, prestigeCost,
  planUpgrade, applyUpgrade,
  planPrestige, applyPrestige,
  collectOwned, humanDur, sameDay,
  checkAssetRequirements,
  pushHistory,
  assetSummaryLine, assetAggregate,
  currentIncome: (owned, data) => netIncome(owned, data),
  meetsRequirements: async (userDoc, id, owned) => ({ ok: true }),
  paybackDays,
};
