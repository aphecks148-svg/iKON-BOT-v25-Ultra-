'use strict';

/**
 * bot/failurePenalty.js — CENTRALIZED FAILURE PENALTY ENGINE
 *
 * Every risky activity in iKON-BOT (pet fights, crimes, robberies, heists,
 * GTA missions, battles, etc.) must route its failure penalty through here.
 *
 * Risk levels and multipliers:
 *   normal  → 2.0× the potential success reward
 *   high    → 2.5× the potential success reward
 *   extreme → 3.0× the potential success reward
 *
 * Penalties are applied EXACTLY ONCE per activity via unique activity IDs.
 * Success and failure are mutually exclusive for the same activity.
 */

const mongo = require('./mongo');
const economy = require('./economy');
const User = require('../models/User');

const MULTIPLIERS = { normal: 2.0, high: 2.5, extreme: 3.0 };
const RISK_LEVELS = ['normal', 'high', 'extreme'];

// In-memory dedup set for activity IDs (prevents double-processing).
const processed = new Set();

/** Risk level registry: activityName -> risk level. */
const ACTIVITY_RISK = {
  // Pets
  'pet_fight': 'normal',
  'pet_steal': 'high',
  'pet_battle': 'normal',
  'pet_arena': 'high',
  // Crime
  'crime': 'high',
  'robbery': 'high',
  'heist': 'extreme',
  // GTA
  'gta_mission': 'high',
  'gta_race': 'normal',
  'gta_car_steal': 'high',
  'gta_heist': 'extreme',
  // RPG
  'dungeon': 'high',
  'boss_fight': 'high',
  'pvp_duel': 'normal',
  'boss_raid': 'extreme',
  // Hunting/Fishing/Mining
  'hunt': 'normal',
  'fish': 'normal',
  'mine': 'normal',
  // Business
  'business_risk': 'high',
  'investment': 'high',
  // Default
  'default': 'normal',
};

/** Generate a unique activity ID. */
function makeActivityId(activityName, uid, timestamp) {
  const ts = timestamp || Date.now();
  return `act_${activityName}_${uid}_${ts}`;
}

/** Get risk level for an activity name. */
function getActivityRiskLevel(activityName) {
  return ACTIVITY_RISK[String(activityName || '').toLowerCase()] || 'normal';
}

/** Get failure multiplier for a risk level. */
function getMultiplier(riskLevel) {
  return MULTIPLIERS[riskLevel] || 2.0;
}

/** Calculate failure penalty from potential reward and risk level. */
function calculateFailurePenalty(potentialReward, riskLevel) {
  const reward = Math.max(0, Math.floor(Number(potentialReward || 0)));
  const mult = getMultiplier(riskLevel);
  return Math.floor(reward * mult);
}

/**
 * Process activity start: validate player can afford max penalty.
 * Returns { ok, penalty, reason }.
 */
async function processActivityStart({ activityName, uid, potentialReward, userDoc }) {
  const riskLevel = getActivityRiskLevel(activityName);
  const penalty = calculateFailurePenalty(potentialReward, riskLevel);
  const wallet = clamp(userDoc.coins || 0);
  if (wallet < penalty) {
    return {
      ok: false,
      penalty,
      riskLevel,
      reason: `Insufficient balance. You need at least ${penalty} K-Cash to cover the maximum failure penalty for ${activityName}. Your balance: ${wallet}.`,
    };
  }
  return { ok: true, penalty, riskLevel, reason: null };
}

/**
 * Process activity success: award the potential reward.
 * Returns { ok, awarded }.
 */
async function processActivitySuccess({ activityId, uid, potentialReward, action, userDoc, metadata }) {
  if (processed.has(activityId)) {
    return { ok: false, awarded: 0, reason: 'Activity already processed.' };
  }
  processed.add(activityId);
  const reward = Math.max(0, Math.floor(Number(potentialReward || 0)));
  if (reward > 0) {
    await economy.addMoney(userDoc, reward, action || 'activity_success', { ...metadata, activityId, outcome: 'success' });
  }
  return { ok: true, awarded: reward, reason: null };
}

/**
 * Process activity failure: deduct the failure penalty exactly once.
 * Returns { ok, penalty, deducted, reason }.
 */
async function processActivityFailure({ activityId, uid, potentialReward, riskLevel, action, userDoc, metadata }) {
  if (processed.has(activityId)) {
    return { ok: false, penalty: 0, deducted: 0, reason: 'Activity already processed (duplicate prevention).' };
  }
  processed.add(activityId);
  const rl = riskLevel || getActivityRiskLevel(metadata && metadata.activityName);
  const penalty = calculateFailurePenalty(potentialReward, rl);
  const before = clamp(userDoc.coins || 0);
  const deducted = Math.min(penalty, before);
  await economy.removeMoney(userDoc, deducted, action || 'activity_failure', { ...metadata, activityId, outcome: 'failure', penalty, riskLevel: rl });
  return { ok: true, penalty, deducted, reason: null, balanceAfter: userDoc.coins };
}

/**
 * Record activity outcome (for audit/tracking).
 */
async function recordActivityOutcome({ activityId, uid, activityName, category, outcome, reward, penalty, riskLevel, metadata }) {
  // Best-effort audit log via economy ledger.
  try {
    await economy.recordTransaction(uid, `activity_${outcome}`, outcome === 'success' ? reward : -penalty, 0, {
      activityId, activityName, category, outcome, reward, penalty, riskLevel, ...metadata,
    });
  } catch { /* best effort */ }
}

/**
 * Build a failure notification message.
 */
function failureMessage({ activityName, reason, potentialReward, riskLevel, penalty, balanceAfter }) {
  const mult = getMultiplier(riskLevel);
  return [
    '❌ MISSION FAILED',
    '',
    `Activity: ${activityName}`,
    reason ? `Reason: ${reason}` : '',
    '',
    `Potential reward: ${potentialReward} K-Cash`,
    `Failure multiplier: ${mult}×`,
    `Failure penalty: -${penalty} K-Cash`,
    `Remaining balance: ${balanceAfter} K-Cash`,
  ].filter(Boolean).join('\n');
}

function clamp(v) { return Math.max(0, Math.floor(Number(v || 0))); }

module.exports = {
  MULTIPLIERS,
  RISK_LEVELS,
  ACTIVITY_RISK,
  makeActivityId,
  getActivityRiskLevel,
  getMultiplier,
  calculateFailurePenalty,
  processActivityStart,
  processActivitySuccess,
  processActivityFailure,
  recordActivityOutcome,
  failureMessage,
  registerActivityRisk(name, level) { ACTIVITY_RISK[String(name).toLowerCase()] = level; },
};
