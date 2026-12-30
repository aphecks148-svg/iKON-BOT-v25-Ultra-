'use strict';

/**
 * bot/difficulty.js — CENTRALIZED DIFFICULTY & PROBABILITY ENGINE
 *
 * Every risky activity in iKON-BOT uses this engine to calculate
 * success/failure probability based on difficulty level, player stats,
 * equipment, and other modifiers.
 *
 * Base success chances by difficulty:
 *   beginner  → 80% success, 20% failure
 *   easy      → 70% success, 30% failure
 *   normal    → 55% success, 45% failure
 *   hard      → 40% success, 60% failure
 *   expert    → 30% success, 70% failure
 *   master    → 20% success, 80% failure
 *   legendary → 10% success, 90% failure
 */

const DIFFICULTY_LEVELS = {
  beginner:  { success: 0.80, failure: 0.20 },
  easy:      { success: 0.70, failure: 0.30 },
  normal:    { success: 0.55, failure: 0.45 },
  hard:      { success: 0.40, failure: 0.60 },
  expert:    { success: 0.30, failure: 0.70 },
  master:    { success: 0.20, failure: 0.80 },
  legendary: { success: 0.10, failure: 0.90 },
};

// Activity -> default difficulty mapping
const ACTIVITY_DIFFICULTY = {
  // Pets
  'pet_hunt': 'easy',
  'pet_fight': 'normal',
  'pet_steal': 'hard',
  'pet_battle': 'normal',
  'pet_arena': 'hard',
  // Crime
  'crime_rob': 'normal',
  'crime_scam': 'easy',
  'crime_launder': 'hard',
  'crime_bribe': 'normal',
  'robbery': 'hard',
  'heist': 'legendary',
  // GTA
  'gta_mission': 'normal',
  'gta_race': 'normal',
  'steal_car': 'hard',
  'steal_weapon': 'hard',
  'gta_heist': 'legendary',
  // RPG
  'dungeon': 'hard',
  'boss_fight': 'expert',
  'pvp_duel': 'normal',
  'boss_raid': 'legendary',
  // Hunting/Fishing/Mining
  'hunt': 'easy',
  'fish': 'beginner',
  'mine': 'easy',
  'treasure_hunt': 'hard',
  // Exploration
  'explore': 'normal',
  'adventure': 'hard',
  // Default
  'default': 'normal',
};

// Caps to prevent 100% or 0% success
const SUCCESS_CAP = 0.95;
const SUCCESS_FLOOR = 0.05;

/**
 * Get difficulty level for an activity.
 */
function getActivityDifficulty(activityName) {
  return ACTIVITY_DIFFICULTY[String(activityName || '').toLowerCase()] || 'normal';
}

/**
 * Register a new activity difficulty.
 */
function registerActivity(activityName, level) {
  ACTIVITY_DIFFICULTY[String(activityName).toLowerCase()] = level;
}

/**
 * Calculate player advantage modifier (0.0 to 0.3 max bonus).
 * @param {object} modifiers - { level, equipment, skills, pet, tools, preparation }
 * @returns {number} bonus to add to base success chance
 */
function getPlayerAdvantage(modifiers = {}) {
  let advantage = 0;
  // Level contribution (max +0.10)
  const level = Number(modifiers.level || 1);
  advantage += Math.min(0.10, (level - 1) * 0.002);
  // Equipment contribution (max +0.05)
  const equip = Number(modifiers.equipment || 0);
  advantage += Math.min(0.05, equip * 0.01);
  // Skills contribution (max +0.05)
  const skills = Number(modifiers.skills || 0);
  advantage += Math.min(0.05, skills * 0.01);
  // Pet contribution (max +0.05)
  const pet = Number(modifiers.pet || 0);
  advantage += Math.min(0.05, pet * 0.01);
  // Tools contribution (max +0.03)
  const tools = Number(modifiers.tools || 0);
  advantage += Math.min(0.03, tools * 0.01);
  // Preparation/consumables (max +0.02)
  const prep = Number(modifiers.preparation || 0);
  advantage += Math.min(0.02, prep * 0.01);
  return Math.min(0.30, advantage);
}

/**
 * Calculate difficulty modifier (penalty for high difficulty).
 * Returns a negative modifier to reduce success chance.
 */
function calculateDifficultyModifier(difficulty) {
  const levels = DIFFICULTY_LEVELS[difficulty] || DIFFICULTY_LEVELS.normal;
  return levels.success;
}

/**
 * Calculate success chance for an activity.
 * @param {string} activityName
 * @param {object} modifiers - player modifiers
 * @returns {number} success probability (0.0 to 1.0)
 */
function calculateSuccessChance(activityName, modifiers = {}) {
  const difficulty = getActivityDifficulty(activityName);
  const base = DIFFICULTY_LEVELS[difficulty] || DIFFICULTY_LEVELS.normal;
  const advantage = getPlayerAdvantage(modifiers);
  let chance = base.success + advantage;
  // Apply caps
  chance = Math.min(SUCCESS_CAP, Math.max(SUCCESS_FLOOR, chance));
  return chance;
}

/**
 * Calculate failure chance for an activity.
 */
function calculateFailureChance(activityName, modifiers = {}) {
  return 1 - calculateSuccessChance(activityName, modifiers);
}

/**
 * Roll a single outcome for an activity.
 * @returns {{ success: boolean, roll: number, chance: number }}
 */
function rollActivityOutcome(activityName, modifiers = {}) {
  const chance = calculateSuccessChance(activityName, modifiers);
  const roll = Math.random();
  return {
    success: roll < chance,
    roll,
    chance,
    failureChance: 1 - chance,
  };
}

/**
 * Process activity outcome: returns outcome + formatted result data.
 */
function processActivityOutcome(activityName, modifiers = {}) {
  const outcome = rollActivityOutcome(activityName, modifiers);
  const difficulty = getActivityDifficulty(activityName);
  return {
    ...outcome,
    difficulty,
    difficultyLabel: difficulty.charAt(0).toUpperCase() + difficulty.slice(1),
  };
}

/**
 * Format a difficulty result message.
 */
function formatResult({ activityName, outcome, reward, penalty, xp, items, balance }) {
  const diff = outcome.difficultyLabel;
  const pct = Math.round(outcome.chance * 100);
  const failPct = Math.round(outcome.failureChance * 100);
  const lines = [];
  if (outcome.success) {
    lines.push(`✅ ${activityName.toUpperCase()} — SUCCESS`);
    lines.push('');
    lines.push(`Difficulty: ${diff}`);
    lines.push(`Success chance: ${pct}%`);
    lines.push(`Failure chance: ${failPct}%`);
    lines.push(`Result: Activity completed successfully!`);
    if (reward) lines.push(`Reward: ${reward}`);
    if (xp) lines.push(`XP gained: ${xp}`);
    if (items) lines.push(`Items: ${items}`);
    if (balance) lines.push(`Wallet: ${balance}`);
  } else {
    lines.push(`❌ ${activityName.toUpperCase()} — FAILED`);
    lines.push('');
    lines.push(`Difficulty: ${diff}`);
    lines.push(`Success chance: ${pct}%`);
    lines.push(`Failure chance: ${failPct}%`);
    lines.push(`Result: Activity was unsuccessful.`);
    if (penalty) lines.push(`Penalty: -${penalty}`);
    if (balance) lines.push(`Wallet: ${balance}`);
  }
  return lines.join('\n');
}

module.exports = {
  DIFFICULTY_LEVELS,
  ACTIVITY_DIFFICULTY,
  SUCCESS_CAP,
  SUCCESS_FLOOR,
  getActivityDifficulty,
  registerActivity,
  getPlayerAdvantage,
  calculateDifficultyModifier,
  calculateSuccessChance,
  calculateFailureChance,
  rollActivityOutcome,
  processActivityOutcome,
  formatResult,
};
