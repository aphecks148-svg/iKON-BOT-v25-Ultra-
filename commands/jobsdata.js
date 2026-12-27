'use strict';

/**
 * Single job catalogue and shift resolution for both `!work <job>` (cmds_2)
 * and the `!joblist`/`!jobaccept`/`!jobwork` flow (cmds_11).
 *
 * Before this, the two flows had separate tables and separate payout code:
 * `!jobwork` paid trader 0, used a stub XP hook, and paid full wages after a
 * hunter/hacker injury while `!work` fined but still paid. Everything now
 * rolls through `rollShift` and records through `recordShift`, so both flows
 * share pay, injury, XP, titles and stats.
 */

const MIN_TRADE_STAKE = 150; // 10% of wallet, so the practical minimum is 1,500
const SHIFT_COOLDOWN_MS = 5 * 60 * 1000;

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));

const JOBS = {
  miner:   { emoji: '⛏️', pay: [1800, 3600],  xp: 60, risk: 0,    desc: 'Steady hands, steady pay. No risk.' },
  fisher:  { emoji: '🎣', pay: [1350, 3150],  xp: 50, risk: 0,    desc: 'Calm waters, calm coins.' },
  hunter:  { emoji: '🏹', pay: [2025, 4500],  xp: 70, risk: 0.05, desc: 'Big game, bigger bruises. 5% injury chance (fine, no wage).' },
  farmer:  { emoji: '🚜', pay: [1575, 3375],  xp: 55, risk: 0,    desc: 'Honest dirt. Ties into !farm.' },
  hacker:  { emoji: '💻', pay: [4500, 11250], xp: 120, risk: 0.25, desc: 'High risk, high reward. 25% bust → fine, no wage.' },
  trader:  { emoji: '📈', pay: [0, 0],        xp: 40, risk: 0,    stake: true, desc: 'Market play: 50/50 double or lose your 10% stake.' },
};

// One-time hunter contracts: level-gated, fixed payout, cannot be farmed.
const CONTRACTS = [
  { id: 'delivery', title: 'Package Run', pay: [1200, 2400], xp: 80, minLevel: 1, desc: 'Carry crates across the district without losing one.' },
  { id: 'escort', title: 'VIP Escort', pay: [2250, 4200], xp: 120, minLevel: 5, desc: 'Walk a client across town. Stay alive.' },
  { id: 'recovery', title: 'Data Recovery', pay: [3300, 6000], xp: 160, minLevel: 8, desc: 'Get into the archive and out again.' },
  { id: 'guard', title: 'Warehouse Guard', pay: [2700, 4800], xp: 140, minLevel: 10, desc: 'Stand post for four hours. Nothing moves.' },
  { id: 'run', title: 'One-Way Run', pay: [4500, 8250], xp: 220, minLevel: 15, desc: 'Drop something off before the heat arrives.' },
  { id: 'negotiate', title: 'Negotiation', pay: [6000, 11250], xp: 300, minLevel: 25, desc: 'Talk the deal through. No violence required.' },
];

/** Create the rpg/work stats paths if they do not exist (old docs). */
function ensureWorkState(userDoc) {
  if (!userDoc.rpg) userDoc.rpg = {};
  if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
  if (!userDoc.rpg.stats.work) userDoc.rpg.stats.work = { total: 0, earned: 0, byJob: {} };
  if (!userDoc.rpg.stats.work.byJob || typeof userDoc.rpg.stats.work.byJob !== 'object') {
    userDoc.rpg.stats.work.byJob = {};
  }
  return userDoc.rpg.stats.work;
}

/** Milliseconds until the next shift is allowed (0 when ready). */
function shiftWaitMs(userDoc, ms = SHIFT_COOLDOWN_MS) {
  const last = userDoc.rpg && userDoc.rpg.lastShiftAt ? new Date(userDoc.rpg.lastShiftAt).getTime() : 0;
  if (!last) return 0;
  return Math.max(0, last + ms - Date.now());
}

/** Resolve a job key, returning the job table entry or null. */
function resolveJob(jobKey) {
  const key = String(jobKey || '').toLowerCase();
  return JOBS[key] ? key : null;
}

/**
 * Roll one shift. Pure: no money/XP/stats changes.
 * @param {string} jobKey
 * @param {number} coins current wallet (used for the trader stake)
 */
function rollShift(jobKey, coins) {
  const job = JOBS[jobKey];
  if (!job) return { ok: false, error: 'unknown_job' };

  if (job.stake) {
    const stake = Math.floor((Number(coins) || 0) * 0.1);
    if (stake < MIN_TRADE_STAKE) {
      return { ok: false, error: 'insufficient', stake, needCoins: MIN_TRADE_STAKE * 10 };
    }
    const win = Math.random() < 0.5;
    return {
      ok: true,
      job: jobKey,
      trader: true,
      stake,
      win,
      pay: win ? stake : -stake,
      xp: job.xp,
      penalty: 0,
      injury: false,
    };
  }

  const roll = Math.random();
  if (job.risk > 0 && roll < job.risk) {
    const penalty = jobKey === 'hacker' ? rand(500, 1500) : 750;
    return {
      ok: true,
      job: jobKey,
      pay: 0,
      xp: Math.floor(job.xp * 0.5),
      penalty,
      injury: true,
    };
  }

  return {
    ok: true,
    job: jobKey,
    pay: rand(job.pay[0], job.pay[1]),
    xp: job.xp,
    penalty: 0,
    injury: false,
  };
}

/**
 * Apply a rolled shift: money, XP/titles, stats and the shift cooldown.
 * @param deps {credit, debit, grantXp, save} from the calling module
 */
async function recordShift(userDoc, result, deps) {
  const { credit, debit, grantXp, save } = deps;
  if (!userDoc.rpg || !userDoc.rpg.job || userDoc.rpg.job.job !== result.job) {
    return { ok: false, error: 'not_employed' };
  }
  if (result.pay > 0) await credit(userDoc, result.pay, 'job:shift', { job: result.job });
  else if (result.pay < 0) await debit(userDoc, -result.pay, 'job:shift_loss', { job: result.job });
  if (result.penalty > 0) await debit(userDoc, result.penalty, 'job:fine', { job: result.job });

  const { levels, newTitles } = await grantXp(userDoc, result.xp);
  const stats = ensureWorkState(userDoc);
  stats.total = (stats.total || 0) + 1;
  stats.earned = (stats.earned || 0) + result.pay - result.penalty;
  stats.byJob = stats.byJob || {};
  stats.byJob[result.job] = (stats.byJob[result.job] || 0) + 1;
  if (userDoc.rpg.job) userDoc.rpg.job.shifts = (userDoc.rpg.job.shifts || 0) + 1;
  userDoc.rpg.lastShiftAt = new Date();
  await save(userDoc);
  return { ok: true, levels, newTitles, net: result.pay - result.penalty };
}

module.exports = {
  JOBS,
  CONTRACTS,
  MIN_TRADE_STAKE,
  SHIFT_COOLDOWN_MS,
  ensureWorkState,
  shiftWaitMs,
  resolveJob,
  rollShift,
  recordShift,
};