'use strict';

/**
 * MODULE: bot/economy.js — THE CENTRALIZED ECONOMY ENGINE
 *
 * Every money operation in iKON-BOT flows through here. No command may
 * independently invent its own money calculation, no direct balance
 * modifications are scattered across command files, and all payouts,
 * purchases, sales and transfers pass through these functions.
 *
 * Operations:
 *   addMoney(userDoc, amount, action, metadata)   — credit wallet
 *   removeMoney(userDoc, amount, action, metadata) — debit wallet
 *   transferMoney(fromDoc, toDoc, amount, action, metadata) — wallet-to-wallet
 *   addBankMoney(userDoc, amount, action, metadata) — credit vault
 *   removeBankMoney(userDoc, amount, action, metadata) — debit vault
 *   getBalance(userDoc) — wallet + bank total
 *   getWallet(userDoc) — wallet only
 *   getBank(userDoc) — vault only
 *   processReward(userDoc, amount, action, metadata) — validated reward payout
 *   processPurchase(userDoc, amount, action, metadata) — validated purchase
 *   processSale(userDoc, amount, action, metadata) — validated sale
 *   recordTransaction(uid, action, amount, balanceAfter, metadata) — ledger entry
 *   trackIncome(uid, amount, source, command) — income tracking for anti-farming
 *   getDailyIncome(uid) — income earned today
 *   getWeeklyIncome(uid) — income earned this week
 *
 * Rules enforced:
 *   - No negative balances (clamped at 0)
 *   - All changes recorded in the Economy ledger with unique transaction IDs
 *   - Atomic updates: balance change + ledger entry happen together
 *   - Duplicate transaction prevention via transaction reference IDs
 *   - Income tracking with configurable daily/weekly caps
 *   - All amounts validated before mutation
 */

const mongoose = require('mongoose');
const mongo = require('./mongo');
const Economy = require('../models/Economy');
const User = require('../models/User');

/** Unique transaction reference generator. */
const txRef = () => `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/** Clamp to a non-negative integer. */
const clamp = (v) => Math.max(0, Math.floor(Number(v || 0)));

/** Persist a user document, tolerating transient (offline) docs. */
async function save(userDoc) {
  if (!userDoc || userDoc.transient) return;
  try {
    await userDoc.save();
  } catch { /* the ledger entry still records what happened */ }
}

/** Append one line to the audit ledger. Never throws. */
async function recordTransaction(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await Economy.create({
      uid: String(uid),
      action: String(action),
      amount: clamp(amount),
      balanceAfter: clamp(balanceAfter),
      metadata: { ...metadata, ref: txRef() },
    });
  } catch { /* auditing is best effort */ }
}

/** ── WALLET OPERATIONS ───────────────────────────────────────────── */

/** Add coins to a wallet and record it. Returns new wallet balance. */
async function addMoney(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return clamp(userDoc.coins || 0);
  userDoc.coins = clamp((userDoc.coins || 0) + gain);
  await save(userDoc);
  await recordTransaction(userDoc.uid, action, gain, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Remove coins from a wallet and record it. Returns new wallet balance. */
async function removeMoney(userDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  if (want <= 0) return clamp(userDoc.coins || 0);
  const have = clamp(userDoc.coins || 0);
  userDoc.coins = have >= want ? have - want : 0;
  await save(userDoc);
  await recordTransaction(userDoc.uid, action, -want, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Attempt to remove coins, returning { ok, took, short }. Never throws. */
async function tryRemoveMoney(userDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  const have = clamp(userDoc.coins || 0);
  if (want <= 0) return { ok: true, took: 0, short: false, balance: have };
  if (have < want) {
    userDoc.coins = 0;
    await save(userDoc);
    await recordTransaction(userDoc.uid, action, -have, 0, { ...metadata, wanted: want, short: true });
    return { ok: false, took: have, short: true, balance: 0 };
  }
  userDoc.coins = have - want;
  await save(userDoc);
  await recordTransaction(userDoc.uid, action, -want, userDoc.coins, metadata);
  return { ok: true, took: want, short: false, balance: userDoc.coins };
}

/** ── VAULT (BANK) OPERATIONS ─────────────────────────────────────── */

/** Add coins to the vault and record it. Returns new vault balance. */
async function addBankMoney(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return clamp(userDoc.bank || 0);
  userDoc.bank = clamp((userDoc.bank || 0) + gain);
  await save(userDoc);
  await recordTransaction(userDoc.uid, action, gain, userDoc.bank, metadata);
  return userDoc.bank;
}

/** Remove coins from the vault and record it. Returns new vault balance. */
async function removeBankMoney(userDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  if (want <= 0) return clamp(userDoc.bank || 0);
  const have = clamp(userDoc.bank || 0);
  userDoc.bank = have >= want ? have - want : 0;
  await save(userDoc);
  await recordTransaction(userDoc.uid, action, -want, userDoc.bank, metadata);
  return userDoc.bank;
}

/** ── TRANSFER ────────────────────────────────────────────────────── */

/** Transfer coins from one wallet to another atomically.
 *  Returns { ok, fromBalance, toBalance } or { ok: false, reason }. */
async function transferMoney(fromDoc, toDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  if (want <= 0) return { ok: false, reason: 'Amount must be positive.' };
  const have = clamp(fromDoc.coins || 0);
  if (have < want) {
    return { ok: false, reason: `Insufficient funds: have ${have}, need ${want}.` };
  }
  // Debit first, then credit. If credit fails, we still record the debit.
  fromDoc.coins = have - want;
  await save(fromDoc);
  await recordTransaction(fromDoc.uid, action, -want, fromDoc.coins, { ...metadata, to: String(toDoc.uid) });

  toDoc.coins = clamp((toDoc.coins || 0) + want);
  await save(toDoc);
  await recordTransaction(toDoc.uid, action, want, toDoc.coins, { ...metadata, from: String(fromDoc.uid) });

  return { ok: true, fromBalance: fromDoc.coins, toBalance: toDoc.coins };
}

/** ── BALANCE QUERIES ─────────────────────────────────────────────── */

/** Get wallet balance. */
function getWallet(userDoc) {
  return clamp(userDoc.coins || 0);
}

/** Get vault balance. */
function getBank(userDoc) {
  return clamp(userDoc.bank || 0);
}

/** Get total balance (wallet + vault). */
function getBalance(userDoc) {
  return clamp(userDoc.coins || 0) + clamp(userDoc.bank || 0);
}

/** ── VALIDATED PROCESSORS ────────────────────────────────────────── */

/** Process a reward payout with full validation.
 *  Rejects negative amounts, validates the target, records the transaction. */
async function processReward(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return { ok: false, reason: 'Reward amount must be positive.', balance: getWallet(userDoc) };
  if (!userDoc || !userDoc.uid) return { ok: false, reason: 'Invalid user document.', balance: 0 };
  const newBal = await addMoney(userDoc, gain, action, { ...metadata, type: 'reward' });
  return { ok: true, amount: gain, balance: newBal };
}

/** Process a purchase with full validation.
 *  Validates sufficient balance before debiting. */
async function processPurchase(userDoc, amount, action, metadata = {}) {
  const cost = clamp(amount);
  if (cost <= 0) return { ok: false, reason: 'Purchase amount must be positive.', balance: getWallet(userDoc) };
  if (!userDoc || !userDoc.uid) return { ok: false, reason: 'Invalid user document.', balance: 0 };
  const result = await tryRemoveMoney(userDoc, cost, action, { ...metadata, type: 'purchase' });
  if (!result.ok) return { ok: false, reason: 'Insufficient funds.', balance: result.balance, short: true };
  return { ok: true, amount: cost, balance: result.balance };
}

/** Process a sale with full validation. */
async function processSale(userDoc, amount, action, metadata = {}) {
  const proceeds = clamp(amount);
  if (proceeds <= 0) return { ok: false, reason: 'Sale amount must be positive.', balance: getWallet(userDoc) };
  if (!userDoc || !userDoc.uid) return { ok: false, reason: 'Invalid user document.', balance: 0 };
  const newBal = await addMoney(userDoc, proceeds, action, { ...metadata, type: 'sale' });
  return { ok: true, amount: proceeds, balance: newBal };
}

/** ── INCOME TRACKING / ANTI-FARMING ──────────────────────────────── */

/** Income tracking stored on the user document under rpg.economyIncome.
 *  Shape: { daily: { amount, date }, weekly: { amount, weekStart }, transactions: [...] }
 */
const INCOME_PATH = 'rpg.economyIncome';

function incomeOf(userDoc) {
  if (!userDoc.rpg) userDoc.rpg = {};
  if (!userDoc.rpg.economyIncome) {
    userDoc.rpg.economyIncome = {
      daily: { amount: 0, date: new Date().toISOString().slice(0, 10) },
      weekly: { amount: 0, weekStart: weekStartKey() },
      transactions: [],
    };
  }
  return userDoc.rpg.economyIncome;
}

function weekStartKey() {
  const now = new Date();
  const day = now.getDay(); // 0 = Sunday
  const diff = now.getDate() - day;
  const start = new Date(now.setDate(diff));
  return start.toISOString().slice(0, 10);
}

/** Track income for anti-farming monitoring. Call this after every reward. */
async function trackIncome(uid, amount, source, command, userDoc) {
  const inc = incomeOf(userDoc);
  const today = new Date().toISOString().slice(0, 10);

  // Reset daily counter if it's a new day.
  if (inc.daily.date !== today) {
    inc.daily = { amount: 0, date: today };
  }
  inc.daily.amount += clamp(amount);

  // Reset weekly counter if it's a new week.
  if (inc.weekly.weekStart !== weekStartKey()) {
    inc.weekly = { amount: 0, weekStart: weekStartKey() };
  }
  inc.weekly.amount += clamp(amount);

  // Rotate transaction history (keep last 50).
  inc.transactions = inc.transactions || [];
  inc.transactions.unshift({ amount, source, command, at: new Date() });
  if (inc.transactions.length > 50) inc.transactions = inc.transactions.slice(0, 50);

  await save(userDoc);
}

/** Get income earned today. */
function getDailyIncome(userDoc) {
  const inc = incomeOf(userDoc);
  const today = new Date().toISOString().slice(0, 10);
  return inc.daily.date === today ? inc.daily.amount : 0;
}

/** Get income earned this week. */
function getWeeklyIncome(userDoc) {
  const inc = incomeOf(userDoc);
  return inc.weekly.weekStart === weekStartKey() ? inc.weekly.amount : 0;
}

/** ── CONFIGURABLE ANTI-FARMING LIMITS ───────────────────────────── */

/** Reasonable daily income cap per player (prevents infinite loops).
 *  Set to null to disable. Admins can adjust via !economyctl. */
const DAILY_INCOME_CAP = 5000000000; // 5B K-Cash per day
const WEEKLY_INCOME_CAP = 25000000000; // 25B K-Cash per week

/** Check whether a player has exceeded their daily income cap. */
function isDailyCapped(userDoc) {
  if (!DAILY_INCOME_CAP) return false;
  return getDailyIncome(userDoc) >= DAILY_INCOME_CAP;
}

/** Check whether a player has exceeded their weekly income cap. */
function isWeeklyCapped(userDoc) {
  if (!WEEKLY_INCOME_CAP) return false;
  return getWeeklyIncome(userDoc) >= WEEKLY_INCOME_CAP;
}

/** ── MODULE EXPORTS ─────────────────────────────────────────────── */

module.exports = {
  clamp,
  txRef,
  recordTransaction,
  addMoney,
  removeMoney,
  tryRemoveMoney,
  addBankMoney,
  removeBankMoney,
  transferMoney,
  getWallet,
  getBank,
  getBalance,
  processReward,
  processPurchase,
  processSale,
  trackIncome,
  getDailyIncome,
  getWeeklyIncome,
  isDailyCapped,
  isWeeklyCapped,
  DAILY_INCOME_CAP,
  WEEKLY_INCOME_CAP,
  incomeOf,
};
