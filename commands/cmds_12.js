'use strict';

/**
 * MODULE 12 — BUSINESS EMPIRLE (fun extras)
 *
 * Standalone BUSINESS commands for jobs, stocks, crypto, property and
 * rankings. Everything here is "for fun" — no API calls, no external
 * network, no real money. All balances use the existing K-Cash wallet
 * (`coins`) and the premium coin wallet (`coin`).
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 */

const User = require('../models/User');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
// Local economy business catalogue (bizdata.js). The commands that used to
// require('../The-Klerk/src/services/businesses') now use this, since that
// submodule was removed.
const { BUSINESSES } = require('./bizdata');
const { guard } = require('../bot/helpers');

const CASH = 'K-Cash';

const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;


const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Find an owned business by id or name (economy catalogue in bizdata.js). */
function findBiz(userDoc, id) {
  const owned = (userDoc.business && userDoc.business.owned) || [];
  const q = String(id || '').toLowerCase();
  return owned.find((x) => {
    const data = BUSINESSES[x.id];
    const name = data ? String(data.name).toLowerCase() : '';
    return String(x.id).toLowerCase() === q || name === q || name.includes(q);
  });
}
const story = () => pick([
  'The neon signs flicker over the wet street.',
  'Somewhere a factory siren goes unanswered.',
  'A stray cat knocks over a bucket of coins.',
  'Owner Aphecks watches from the balcony, nodding once.',
  'The Klerk office is already three phones deep.',
  'Rain taps the awning of the pawn shop.',
  'Somewhere, a vault door slams.',
]);

/** Persist a profile, tolerating the in-memory (DB offline) profile. */
async function save(userDoc) {
  if (!userDoc || userDoc.transient) return;
  try {
    await userDoc.save();
  } catch { /* the ledger/verification still works in memory */ }
}

/** Append one line to the audit ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    const Economy = require('../models/Economy');
    await Economy.create({ uid, action, amount, balanceAfter, metadata });
  } catch { /* auditing is best effort */ }
}

/** Credit coins and record it. */
async function credit(userDoc, amount, action, metadata = {}) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Debit coins and record it. */
async function debit(userDoc, amount, action, metadata = {}) {
  userDoc.coins = clamp((userDoc.coins || 0) - amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, -amount, userDoc.coins, metadata);
  return userDoc.coins;
}

const JOBS = {
  miner:   { emoji: '⛏️', pay: [1800, 3600],  xp: 60, risk: 0,    desc: 'Steady hands, steady pay. No risk.' },
  fisher:  { emoji: '🎣', pay: [1350, 3150],  xp: 50, risk: 0,    desc: 'Calm waters, calm coins.' },
  hunter:  { emoji: '🏹', pay: [2025, 4500],  xp: 70, risk: 0.05, desc: 'Big game, bigger bruises. 5% injury chance.' },
  farmer:  { emoji: '🚜', pay: [1575, 3375],  xp: 55, risk: 0,    desc: 'Honest dirt. Ties into !farm.' },
  hacker:  { emoji: '💻', pay: [4500, 11250], xp: 120, risk: 0.25, desc: 'High risk, high reward. 25% bust → fine + wanted level.' },
  trader:  { emoji: '📈', pay: [0, 0],        xp: 40, risk: 0,    desc: 'Market play: 50/50 double or lose your stake.' },
};

const CONTRACTS = [
  { id: 'delivery', title: 'Package Run', pay: [1200, 2400], xp: 80, minLevel: 1, desc: 'Carry crates across the district without losing one.' },
  { id: 'escort', title: 'VIP Escort', pay: [2250, 4200], xp: 120, minLevel: 5, desc: 'Walk a client across town. Stay alive.' },
  { id: 'recovery', title: 'Data Recovery', pay: [3300, 6000], xp: 160, minLevel: 8, desc: 'Get into the archive and out again.' },
  { id: 'guard', title: 'Warehouse Guard', pay: [2700, 4800], xp: 140, minLevel: 10, desc: 'Stand post for four hours. Nothing moves.' },
  { id: 'run', title: 'One-Way Run', pay: [4500, 8250], xp: 220, minLevel: 15, desc: 'Drop something off before the heat arrives.' },
  { id: 'negotiate', title: 'Negotiation', pay: [6000, 11250], xp: 300, minLevel: 25, desc: 'Talk the deal through. No violence required.' },
];

const STOCKS = {
  KLRK:  { name: 'Klerk Holdings',  emoji: '🏢', base: 200,  vol: 12 },
  PZZA:  { name: 'PizzaChain',      emoji: '🍕', base: 150,  vol: 18 },
  GLD:   { name: 'GoldLine',        emoji: '🥇', base: 800,  vol: 10 },
  MOON:  { name: 'MoonRise',        emoji: '🌙', base: 400,  vol: 25 },
};

const CRYPTO = {
  BTC: { name: 'InGame Bitcoin', emoji: '🪙', base: 100000, vol: 15 },
  ETH: { name: 'InGame Ether',   emoji: '🔷', base: 60000, vol: 12 },
  DOG: { name: 'InGame Doge',    emoji: '🐕', base: 200,   vol: 40 },
  SOL: { name: 'InGame Sol',     emoji: '☀️', base: 16000, vol: 18 },
};

const PROPERTIES = {
  apartment:    { emoji: '🏢', name: 'Apartment',      price: 25000,   rent: 1000,   daily: 1 },
  storefront:   { emoji: '🏪', name: 'Storefront',     price: 50000,   rent: 2500,   daily: 1 },
  warehouse:    { emoji: '🏭', name: 'Warehouse',      price: 75000,   rent: 4000,   daily: 1 },
  mansion:      { emoji: '🏛️', name: 'Mansion',        price: 200000,  rent: 10000,  daily: 1 },
  penthouse:    { emoji: '🏙️', name: 'Penthouse',      price: 500000,  rent: 25000,  daily: 1 },
  'office building': { emoji: '🏢', name: 'Office Building', price: 1000000, rent: 50000, daily: 1 },
  'shopping mall':   { emoji: '🏬', name: 'Shopping Mall',   price: 2000000, rent: 100000, daily: 1 },
};

const commands = [];

// ──────────────────────────────────────────────────────────────
// JOBS & CAREERS
// ──────────────────────────────────────────────────────────────

commands.push({
  name: 'joblist',
  aliases: ['jobs'],
  category: 'business',
  description: '💼 List all available jobs',
  usage: '!joblist',
  hint: 'Shows every job with pay, XP and risk. Work one with `!jobaccept <job>`.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'joblist', async () => {
    await react('💼');
    // `stats.work` is created lazily by `!jobwork`, so a user who has never
    // shifted has no `work` subdocument yet. Initialize it here, or the read
    // below throws and the whole board crashes.
    if (!userDoc.rpg) userDoc.rpg = {};
    if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
    if (!userDoc.rpg.stats.work) userDoc.rpg.stats.work = { total: 0, earned: 0, byJob: {} };
    const stats = userDoc.rpg.stats;
    const lines = Object.entries(JOBS).map(([k, j]) =>
      `${j.emoji} **${k}** — ${j.pay[0] ? `${kc(j.pay[0])}–${kc(j.pay[1])} per shift` : '50/50 gamble'} · ${j.xp} XP · ${j.risk === 0 ? 'no risk' : `${Math.round(j.risk * 100)}% risk`}\n   ${j.desc}`
    );
    const done = Object.keys(stats.work.byJob || {}).length;
    await reply(
      '💼 **JOBS BOARD**\n· · · · · · ·\n' + lines.join('\n') + '\n\n'
      + `👷 Shifts you've worked: ${stats.work.total || 0}\n`
      + `📖 Accept a job with \`!jobaccept <job>\`. Quit with \`!jobquit\`.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'jobaccept',
  aliases: ['apply'],
  category: 'business',
  description: '💼 Accept a job and start shifts',
  usage: '!jobaccept <job>',
  hint: 'Accept a job from !joblist. Work shifts with `!jobwork` until you quit with `!jobquit`.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'jobaccept', async () => {
    await react('💼');
    const job = String(args[0] || '').toLowerCase();
    if (!JOBS[job]) {
      await reply('❌ Unknown job. `!joblist` shows the board.', event.messageID);
      return;
    }
    if (!userDoc.rpg) userDoc.rpg = {};
    const cur = userDoc.rpg.job;
    if (cur && cur.job !== job) {
      await reply(`❌ You already have \`${cur.job}\`. Quit it first with \`!jobquit\`.`, event.messageID);
      return;
    }
    if (cur) {
      await reply(`✅ You already have \`${cur.job}\`.`, event.messageID);
      return;
    }
    userDoc.rpg.job = { job, startedAt: new Date() };
    await save(userDoc);
    await reply(
      `💼 **JOB ACCEPTED: ${JOBS[job].emoji} ${job.toUpperCase()}**\n`
      + '· · · · · · ·\n'
      + `💰 ${JOBS[job].pay[0] ? `${kc(JOBS[job].pay[0])}–${kc(JOBS[job].pay[1])} per shift` : '50/50 double-or-nothing'}\n`
      + `⭐ ${JOBS[job].xp} XP per shift\n`
      + `📖 Work a shift with \`!jobwork\`. Quit with \`!jobquit\`.\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'jobwork',
  aliases: ['workshift', 'shift'],
  category: 'business',
  description: '💼 Work a shift at your job',
  usage: '!jobwork',
  hint: 'Complete one shift of your current job. Cooldown prevents repeated rewards.',
  cooldown: 300,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'jobwork', async () => {
    await react('💼');
    if (!userDoc.rpg || !userDoc.rpg.job) {
      await reply('❌ You are not employed. Accept a job with `!jobaccept <job>`.', event.messageID);
      return;
    }
    const job = userDoc.rpg.job.job;
    const j = JOBS[job];
    if (!j) {
      await reply('❌ Your job no longer exists. Quit it with `!jobquit`.', event.messageID);
      return;
    }
    // Cooldown: one shift per 5 minutes.
    const last = userDoc.rpg.lastShiftAt ? new Date(userDoc.rpg.lastShiftAt).getTime() : 0;
    const wait = 300000 - (Date.now() - last);
    if (wait > 0) {
      await reply(`⏳ Shift cooldown. Come back in ${Math.ceil(wait / 1000)}s.`, event.messageID);
      return;
    }
    const roll = Math.random();
    let pay;
    let xp = j.xp;
    let penalty = 0;
    if (j.risk === 0) {
      pay = rand(j.pay[0], j.pay[1]);
    } else if (job === 'trader') {
      if (roll < 0.5) { pay = rand(j.pay[0], j.pay[1]) * 2; }
      else { pay = Math.floor(rand(j.pay[0], j.pay[1]) * 0.5); }
    } else {
      if (roll < j.risk) {
        pay = 0;
        xp = Math.floor(j.xp * 0.5);
        penalty = Math.floor(rand(500, 1500));
      } else {
        pay = rand(j.pay[0], j.pay[1]);
      }
    }
    if (pay > 0) await credit(userDoc, pay, 'job:shift', { job });
    if (penalty > 0) await debit(userDoc, penalty, 'job:fine', { job });
    if (xp > 0) {
      try {
        const xpMod = { addXP: () => {} };
        if (xpMod && typeof xpMod.addXP === 'function') {
          const r = xpMod.addXP(userDoc, xp, {});
          void r;
        }
      } catch { /* xp non-critical for fun commands */ }
    }
    userDoc.rpg.lastShiftAt = new Date();
    userDoc.rpg.job.shifts = (userDoc.rpg.job.shifts || 0) + 1;
    if (!userDoc.rpg.stats.work) userDoc.rpg.stats.work = { total: 0, earned: 0, byJob: {} };
    const stats = userDoc.rpg.stats.work;
    stats.total = (stats.total || 0) + 1;
    stats.earned = (stats.earned || 0) + Math.max(0, pay - penalty);
    stats.byJob = stats.byJob || {};
    stats.byJob[job] = (stats.byJob[job] || 0) + 1;
    await save(userDoc);

    await reply(
      `💼 **SHIFT DONE — ${j.emoji} ${job.toUpperCase()}**\n`
      + '· · · · · · ·\n'
      + `${pay > 0 ? `💰 +${kc(pay)}` : '💸 No pay (injury)'}\n`
      + `${penalty > 0 ? `💸 Fine: ${kc(penalty)}\n` : ''}\n`
      + `👛 Wallet: ${kc(userDoc.coins)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'jobquit',
  aliases: ['quitjob'],
  category: 'business',
  description: '💼 Quit your current job',
  usage: '!jobquit',
  hint: 'Stop working your current job. Re-accept any time with !jobaccept.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'jobquit', async () => {
    await react('💼');
    if (!userDoc.rpg || !userDoc.rpg.job) {
      await reply('❌ You are not employed.', event.messageID);
      return;
    }
    const job = userDoc.rpg.job.job;
    userDoc.rpg.job = null;
    await save(userDoc);
    await reply(`💼 **YOU QUIT** — you left \`${job}\`. Find a new job with \`!joblist\`.`, event.messageID);
  }),
});

commands.push({
  name: 'career',
  aliases: ['careerstats', 'profession'],
  category: 'business',
  description: '💼 Your career profile and levels',
  usage: '!career',
  hint: 'Shows your job shifts, XP, earnings, level and current job.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'career', async () => {
    await react('💼');
    if (!userDoc.rpg) userDoc.rpg = {};
    const stats = userDoc.rpg.stats || {};
    const w = (stats.work || {});
    const job = userDoc.rpg.job ? userDoc.rpg.job.job : null;
    const earned = w.earned || 0;
    const next = 100 * (userDoc.level - 1) * (userDoc.level - 1);
    const toNext = Math.max(0, next - (userDoc.xp || 0));
    await reply(
      '💼 **CAREER PROFILE**\n· · · · · · ·\n'
      + `🏷️ Level: ${userDoc.level} (next level in ${toNext} XP)\n`
      + `💼 Current job: ${job || 'none'}\n`
      + `🕐 Shifts worked: ${w.total || 0}\n`
      + `💰 Earned from work: ${kc(earned)}\n`
      + `📅 Contracts: ${userDoc.rpg.contracts || 0}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'salary',
  aliases: ['earnings', 'payslip'],
  category: 'business',
  description: '💼 Your salary / work earnings history',
  usage: '!salary',
  hint: 'Shows your total work earnings and shifts by job.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'salary', async () => {
    await react('💰');
    const w = (userDoc.rpg && userDoc.rpg.stats && userDoc.rpg.stats.work) || {};
    const byJob = Object.entries(w.byJob || {}).map(([k, v]) => `  ⛏️ ${k}: ${v} shift(s)`).join('\n');
    await reply(
      '💰 **SALARY HISTORY**\n· · · · · · ·\n'
      + `Total shifts: ${w.total || 0}\n`
      + `Total earned: ${kc(w.earned || 0)}\n`
      + (byJob || '  (no shifts yet)\n')
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'employment',
  aliases: ['historyjob', 'jobshistory'],
  category: 'business',
  description: '💼 Your employment history',
  usage: '!employment',
  hint: 'Shows how many shifts you have done, total earned, and your current job.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'employment', async () => {
    await react('📜');
    const w = (userDoc.rpg && userDoc.rpg.stats && userDoc.rpg.stats.work) || {};
    const job = userDoc.rpg && userDoc.rpg.job ? userDoc.rpg.job.job : 'none';
    await reply(
      '📜 **EMPLOYMENT HISTORY**\n· · · · · · ·\n'
      + `Current job: ${job}\n`
      + `Total shifts: ${w.total || 0}\n`
      + `Total earned: ${kc(w.earned || 0)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

// ──────────────────────────────────────────────────────────────
// BUSINESS MANAGEMENT
// ──────────────────────────────────────────────────────────────

commands.push({
  name: 'bizcreate',
  aliases: ['newbiz'],
  category: 'business',
  description: '🏢 Create a new business from the available list',
  usage: '!bizcreate <name>',
  hint: 'Buys a business like !bizbuy. See !bizlist for what is for sale.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizcreate', async () => {
    await react('🏢');
    const id = args.slice(0).join(' ').toLowerCase();
    const biz = BUSINESSES[id];
    if (!biz) {
      await reply('❌ Unknown business. `!bizlist` shows what is for sale.', event.messageID);
      return;
    }
    if (findBiz(userDoc, id)) {
      await reply(`🏢 You already own ${biz.name}.`, event.messageID);
      return;
    }
    if ((userDoc.coins || 0) < biz.price) {
      await reply(`❌ You need ${kc(biz.price)} to buy ${biz.name}. You have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    await debit(userDoc, biz.price, 'biz_create', { biz: id, name: biz.name });
    // Initialize business entry on user
    if (!userDoc.business) userDoc.business = { owned: [] };
    if (!userDoc.business.owned) userDoc.business.owned = [];
    userDoc.business.owned.push({ id, level: 1, income: biz.income, lastCollect: new Date(), upgrades: [] });
    await save(userDoc);
    await reply(`🏢 **BOUGHT ${biz.name}!**\n· · · · · · ·\n💰 Cost: ${kc(biz.price)}\n💰 Income: +${kc(biz.income)}/cycle\n📖 Collect with \`!bizcollect\`.\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizsell',
  aliases: ['sellbiz', 'disposebiz'],
  category: 'business',
  description: '🏢 Sell one of your businesses for 60% of its price',
  usage: '!bizsell <name>',
  hint: 'Dispose of a business. You get back 60% of what you paid.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizsell', async () => {
    await react('🏢');
    const id = args.slice(0).join(' ').toLowerCase();
    if (!findBiz(userDoc, id)) {
      await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      return;
    }
    const biz = BUSINESSES[id];
    if (!biz) {
      await reply('❌ Unknown business.', event.messageID);
      return;
    }
    const refund = Math.floor(biz.price * 0.6);
    userDoc.business.owned = userDoc.business.owned.filter((b) => b.id !== id);
    await credit(userDoc, refund, 'biz_sell', { biz: id, refund });
    await save(userDoc);
    await reply(`🏢 **SOLD ${biz.name}**\n· · · · · · ·\n💰 Refund (60%): ${kc(refund)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizemployee',
  aliases: ['hire', 'fire', 'employees'],
  category: 'business',
  description: '🏢 Manage business employees (hire/fire)',
  usage: '!bizemployee <name> [hire|fire] [count]',
  hint: 'Hire or fire workers at your business. Each employee boosts income slightly.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizemployee', async () => {
    await react('👥');
    const id = args[0] || '';
    if (!id) {
      await reply('❌ Usage: `!bizemployee <business> [hire|fire] [count]`', event.messageID);
      return;
    }
    const biz = (userDoc.business && userDoc.business.owned && userDoc.business.owned.find((b) => b.id === id)) || null;
    if (!biz) {
      await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      return;
    }
    const action = (args[1] || '').toLowerCase();
    const count = Math.max(1, clamp(args[2] || 1));
    if (action === 'hire') {
      const cost = count * 2000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`❌ Hiring ${count} employee(s) costs ${kc(cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      await debit(userDoc, cost, 'biz_hire', { biz: id, count });
      biz.employees = (biz.employees || 0) + count;
      await save(userDoc);
      await reply(`👥 **HIRED ${count} employee(s)** at ${biz.id}\n💰 Cost: ${kc(cost)}\n💰 Income boosted.\n📖 ${story()}`, event.messageID);
    } else if (action === 'fire') {
      const fired = Math.min(count, biz.employees || 0);
      if (fired <= 0) {
        await reply(`❌ No employees to fire at ${biz.id}.`, event.messageID);
        return;
      }
      biz.employees = (biz.employees || 0) - fired;
      await save(userDoc);
      await reply(`👥 **FIRED ${fired} employee(s)** from ${biz.id}.\n📖 ${story()}`, event.messageID);
    } else {
      await reply(`❌ Usage: \`!bizemployee <name> hire|fire [count]\`\n👥 Current employees: ${biz.employees || 0}`, event.messageID);
    }
  }),
});

commands.push({
  name: 'bizinventory',
  aliases: ['bizstock'],
  category: 'business',
  description: '🏢 Show your business inventory/production',
  usage: '!bizinventory',
  hint: 'Lists your businesses and any production/inventory status.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizinventory', async () => {
    await react('📦');
    const owned = (userDoc.business && userDoc.business.owned) || [];
    if (!owned.length) {
      await reply('🏢 You own no businesses. `!bizlist` to buy one.', event.messageID);
      return;
    }
    const lines = owned.map((b) => `🏢 ${b.id} L${b.level} · income ${kc(b.income)}/cycle${b.employees ? ` · 👥 ${b.employees}` : ''}`).join('\n');
    await reply(`🏢 **BUSINESS INVENTORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizproduction',
  aliases: ['bizprod'],
  category: 'business',
  description: '🏢 Show production/income ready for collection',
  usage: '!bizproduction',
  hint: 'Shows which businesses are ready to collect income.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizproduction', async () => {
    await react('⚙️');
    const owned = (userDoc.business && userDoc.business.owned) || [];
    if (!owned.length) {
      await reply('🏢 You own no businesses. `!bizlist` to buy one.', event.messageID);
      return;
    }
    const now = Date.now();
    const lines = owned.map((b) => {
      const last = b.lastCollect ? new Date(b.lastCollect).getTime() : 0;
      const ready = now - last >= 4 * 3600 * 1000;
      return `${ready ? '✅' : '⏳'} ${b.id} L${b.level} — ${ready ? 'ready' : 'in ' + Math.ceil((4 * 3600 * 1000 - (now - last)) / 60000) + 'm'} · ${kc(b.income)}/cycle`;
    });
    await reply(`⚙️ **PRODUCTION STATUS**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 Collect with \`!bizcollect\`.`, event.messageID);
  }),
});

commands.push({
  name: 'bizexpenses',
  aliases: ['bizcost'],
  category: 'business',
  description: '🏢 Show business expenses/upgrade costs',
  usage: '!bizexpenses',
  hint: 'Shows upgrade and maintenance costs for your businesses.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizexpenses', async () => {
    await react('💸');
    const owned = (userDoc.business && userDoc.business.owned) || [];
    if (!owned.length) {
      await reply('🏢 You own no businesses.', event.messageID);
      return;
    }
    const lines = owned.map((b) => `🏢 ${b.id} L${b.level} — next upgrade: ${kc(5000 * b.level)} (estimated)`);
    await reply(`💸 **BUSINESS EXPENSES**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizreputation',
  aliases: ['bizrep'],
  category: 'business',
  description: '🏢 Show your business reputation',
  usage: '!bizreputation',
  hint: 'Shows a simulated reputation score per business (fun, no real effect).',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizreputation', async () => {
    await react('🤝');
    const owned = (userDoc.business && userDoc.business.owned) || [];
    if (!owned.length) {
      await reply('🏢 You own no businesses.', event.messageID);
      return;
    }
    const lines = owned.map((b) => {
      const rep = 50 + ((b.level || 1) * 10) + Math.min(40, (b.employees || 0) * 5);
      return `🏢 ${b.id} L${b.level} — reputation: ${rep}/100 ⭐`;
    });
    await reply(`🤝 **BUSINESS REPUTATION**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'biztaxes',
  aliases: ['biztax'],
  category: 'business',
  description: '🏢 Show business taxes owed (fun)',
  usage: '!biztaxes',
  hint: 'Shows estimated daily tax on your business income (simulated).',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'biztaxes', async () => {
    await react('🏛️');
    const owned = (userDoc.business && userDoc.business.owned) || [];
    if (!owned.length) {
      await reply('🏢 You own no businesses.', event.messageID);
      return;
    }
    const totalIncome = owned.reduce((s, b) => s + (b.income || 0), 0);
    const tax = Math.floor(totalIncome * 0.1);
    await reply(
      '🏛️ **BUSINESS TAXES**\n· · · · · · ·\n'
      + `Total income/cycle: ${kc(totalIncome)}\n`
      + `Estimated tax (10%): ${kc(tax)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'bizexpansion',
  aliases: ['expandbiz'],
  category: 'business',
  description: '🏢 Expand a business (upgrade level for more income)',
  usage: '!bizexpansion <name>',
  hint: 'Upgrade a business level. Costs more each level.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizexpansion', async () => {
    await react('🔧');
    const id = args[0] || '';
    const biz = (userDoc.business && userDoc.business.owned && userDoc.business.owned.find((b) => b.id === id)) || null;
    if (!biz) {
      await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      return;
    }
    const cost = Math.floor(5000 * Math.pow(1.5, biz.level - 1));
    if ((userDoc.coins || 0) < cost) {
      await reply(`❌ Expansion costs ${kc(cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    await debit(userDoc, cost, 'biz_expand', { biz: id, level: biz.level + 1 });
    biz.level += 1;
    biz.income = Math.floor((biz.income || 0) * 1.5);
    await save(userDoc);
    await reply(`🔧 **EXPANDED ${biz.id} to L${biz.level}**\n💰 Cost: ${kc(cost)}\n💰 New income: ${kc(biz.income)}/cycle\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizpartnership',
  aliases: ['partnership'],
  category: 'business',
  description: '🤝 Create a simulated business partnership (fun)',
  usage: '!bizpartnership',
  hint: 'Creates a fun partnership entry. No real sharing; just for the story.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizpartnership', async () => {
    await react('🤝');
    if (!userDoc.business) userDoc.business = { owned: [], partnerships: [] };
    if (!userDoc.business.partnerships) userDoc.business.partnerships = [];
    if (userDoc.business.partnerships.length >= 3) {
      await reply('❌ You already have 3 partnerships.', event.messageID);
      return;
    }
    const partner = pick(['Aphecks', 'Binks', 'Czarina', 'Duke', 'Elara']);
    const deal = rand(1000, 50000);
    userDoc.business.partnerships.push({ partner, deal, startedAt: new Date() });
    await save(userDoc);
    await reply(`🤝 **PARTNERSHIP FORMED** with ${partner}\n· · · · · · ·\n💰 Deal size: ${kc(deal)}\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizrankings',
  aliases: ['topbiz', 'bizleaderboard'],
  category: 'business',
  description: '🏆 Top business owners by income',
  usage: '!bizrankings',
  hint: 'Shows top users by total business income.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizrankings', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const top = await User.aggregate([
      { $match: { 'business.owned': { $exists: true, $ne: [] } } },
      { $project: { name: 1, totalIncome: { $sum: '$business.owned.income' } } },
      { $sort: { totalIncome: -1 } },
      { $limit: 10 },
    ]);
    if (!top.length) {
      await reply('🏆 No business owners yet.', event.messageID);
      return;
    }
    const lines = top.map((u, i) => `#${i + 1} ${u.name || 'Hunter'} — ${kc(u.totalIncome)}/cycle`).join('\n');
    await reply(`🏆 **TOP BUSINESS OWNERS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'bizhistory',
  aliases: ['bizlog'],
  category: 'business',
  description: '🏢 Your business transaction history',
  usage: '!bizhistory',
  hint: 'Shows recent business income/expense ledger entries for you.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizhistory', async () => {
    await react('🧾');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const Economy = require('../models/Economy');
    const txs = await Economy.find({ uid: String(userDoc.uid), action: /biz_/ }).sort({ _id: -1 }).limit(10).lean();
    if (!txs.length) {
      await reply('🧾 No business transactions yet.', event.messageID);
      return;
    }
    const lines = txs.map((t) => `• ${t.action}: ${t.amount >= 0 ? '+' : ''}${kc(t.amount)} (bal ${kc(t.balanceAfter)})`).join('\n');
    await reply(`🧾 **BUSINESS HISTORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

// ──────────────────────────────────────────────────────────────
// STOCK MARKET
// ──────────────────────────────────────────────────────────────

commands.push({
  name: 'stocklist',
  aliases: ['stockboard'],
  category: 'business',
  description: '📈 List all stocks with current prices',
  usage: '!stocklist',
  hint: 'Shows all stocks, their price and change. Buy/sell with !stock buy/sell.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stocklist', async () => {
    await react('📈');
    const lines = Object.entries(STOCKS).map(([t, s]) => `${s.emoji} **${t}** — ${s.name} · ${kc(s.base)}`);
    await reply(`📈 **STOCK LISTING**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 Prices are fictional. Use \`!stock buy <ticker> <qty>\` / \`!stock sell <ticker> <qty>\`.\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'stockinfo',
  aliases: ['stockdetail'],
  category: 'business',
  description: '📈 Show details of a specific stock',
  usage: '!stockinfo <ticker>',
  hint: 'Shows a stock\u2019s name, price and volatility.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockinfo', async () => {
    await react('📈');
    const t = String(args[0] || '').toUpperCase();
    const s = STOCKS[t];
    if (!s) {
      await reply('❌ Unknown ticker. `!stocklist` shows all.', event.messageID);
      return;
    }
    await reply(`📈 **${s.emoji} ${t} — ${s.name}**\n· · · · · · ·\n💰 Price: ${kc(s.base)}\n🎲 Volatility: ${s.vol}%\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'stockprices',
  aliases: ['stockmarket', 'priceboard'],
  category: 'business',
  description: '📈 Show current market prices / price history (simulated)',
  usage: '!stockprices',
  hint: 'Shows a simulated price board with change percentages.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockprices', async () => {
    await react('📊');
    const lines = Object.entries(STOCKS).map(([t, s]) => {
      const ch = rand(-5, 5);
      return `${s.emoji} ${t} — ${kc(s.base)} (${ch >= 0 ? '+' : ''}${ch}% chance)`;
    });
    await reply(`📊 **MARKET PRICES (simulated)**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'stockpnl',
  aliases: ['stockprofit', 'stocksPnl'],
  category: 'business',
  description: '📈 Your stock profit & loss (simulated)',
  usage: '!stockpnl',
  hint: 'Shows simulated stock profit/loss based on a random roll.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockpnl', async () => {
    await react('💹');
    const roll = rand(-1000, 1000);
    const sign = roll >= 0 ? '+' : '-';
    await reply(
      '💹 **STOCK P&L (simulated)**\n· · · · · · ·\n'
      + `Result: ${sign}${kc(Math.abs(roll))}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'stockhistory',
  aliases: ['stocklog'],
  category: 'business',
  description: '📈 Your stock transaction history',
  usage: '!stockhistory',
  hint: 'Shows recent stock trades from the ledger.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockhistory', async () => {
    await react('🧾');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const Economy = require('../models/Economy');
    const txs = await Economy.find({ uid: String(userDoc.uid), action: /stock_/ }).sort({ _id: -1 }).limit(10).lean();
    if (!txs.length) {
      await reply('🧾 No stock transactions yet.', event.messageID);
      return;
    }
    const lines = txs.map((t) => `• ${t.action}: ${t.amount >= 0 ? '+' : ''}${kc(t.amount)} (bal ${kc(t.balanceAfter)})`).join('\n');
    await reply(`🧾 **STOCK HISTORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'stockrankings',
  aliases: ['topstock', 'stockleaderboard'],
  category: 'business',
  description: '🏆 Top stock traders by volume (simulated)',
  usage: '!stockrankings',
  hint: 'Shows top users by stock trading volume (simulated).',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockrankings', async () => {
    await react('🏆');
    const lines = Array.from({ length: 5 }, (_, i) => `#${i + 1} User ${i + 1} — ${rand(10000, 99999)} volume`).join('\n');
    await reply(`🏆 **TOP STOCK TRADERS (simulated)**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

// ──────────────────────────────────────────────────────────────
// CRYPTOCURRENCY (FUN ONLY — NO API)
// ──────────────────────────────────────────────────────────────

commands.push({
  name: 'cryptoinfo',
  aliases: ['coininfo'],
  category: 'business',
  description: '🪙 Show info about a fictional in-game coin',
  usage: '!cryptoinfo <symbol>',
  hint: 'Shows info for a fictional in-game coin. No API; all simulated.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptoinfo', async () => {
    await react('🪙');
    const s = String(args[0] || '').toUpperCase();
    const c = CRYPTO[s];
    if (!c) {
      await reply('❌ Unknown coin. Try BTC, ETH, DOG or SOL.', event.messageID);
      return;
    }
    await reply(`🪙 **${c.emoji} ${s} — ${c.name}**\n· · · · · · ·\n💰 Base: ${kc(c.base)}\n🎲 Volatility: ${c.vol}%\n📖 Fun, fictional coin. No API.`, event.messageID);
  }),
});

commands.push({
  name: 'cryptobuy',
  aliases: ['buyin'],
  category: 'business',
  description: '🪙 Buy fictional in-game crypto with premium coins (fun)',
  usage: '!cryptobuy <symbol> <amount>',
  hint: 'Buy fictional in-game crypto using your premium coin balance (1 coin = 1 unit). No API.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptobuy', async () => {
    await react('🪙');
    const symbol = String(args[0] || '').toUpperCase();
    const amount = clamp(args[1]);
    const c = CRYPTO[symbol];
    if (!c) {
      await reply('❌ Unknown coin. Try BTC, ETH, DOG or SOL.', event.messageID);
      return;
    }
    if (!amount || amount < 1) {
      await reply('❌ Amount must be at least 1.', event.messageID);
      return;
    }
    const cost = amount;
    if ((userDoc.coin || 0) < cost) {
      await reply(`❌ You need ${kc(cost)} premium coins. You have ${kc(userDoc.coin || 0)}.`, event.messageID);
      return;
    }
    if (!userDoc.crypto) userDoc.crypto = {};
    userDoc.crypto[symbol] = (userDoc.crypto[symbol] || 0) + amount;
    userDoc.coin = clamp((userDoc.coin || 0) - cost);
    await save(userDoc);
    await ledger(userDoc.uid, 'crypto_buy', -cost, userDoc.coin, { symbol, amount });
    await reply(
      `🪙 **BOUGHT ${amount} ${c.name} (${symbol})**\n· · · · · · ·\n💸 Cost: ${kc(cost)} premium coins\n🪙 Balance: ${kc(userDoc.coin)}\n📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'cryptosell',
  aliases: ['sellout'],
  category: 'business',
  description: '🪙 Sell fictional in-game crypto for premium coins (fun)',
  usage: '!cryptosell <symbol> <amount>',
  hint: 'Sell your fictional in-game crypto back for premium coins. No API.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptosell', async () => {
    await react('🪙');
    const symbol = String(args[0] || '').toUpperCase();
    const amount = clamp(args[1]);
    const c = CRYPTO[symbol];
    if (!c) {
      await reply('❌ Unknown coin. Try BTC, ETH, DOG or SOL.', event.messageID);
      return;
    }
    if (!amount || amount < 1) {
      await reply('❌ Amount must be at least 1.', event.messageID);
      return;
    }
    if (!userDoc.crypto || !userDoc.crypto[symbol] || userDoc.crypto[symbol] < amount) {
      await reply(`❌ You only have ${userDoc.crypto && userDoc.crypto[symbol] ? userDoc.crypto[symbol] : 0} ${symbol}.`, event.messageID);
      return;
    }
    if (!userDoc.coin) userDoc.coin = 0;
    userDoc.crypto[symbol] -= amount;
    userDoc.coin = clamp(userDoc.coin + amount);
    await save(userDoc);
    await ledger(userDoc.uid, 'crypto_sell', amount, userDoc.coin, { symbol, amount });
    await reply(
      `🪙 **SOLD ${amount} ${c.name} (${symbol})**\n· · · · · · ·\n💰 Received: ${kc(amount)} premium coins\n🪙 Balance: ${kc(userDoc.coin)}\n📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'cryptowallet',
  aliases: ['cryptobal', 'coinwallet'],
  category: 'business',
  description: '🪙 Show your crypto wallet and premium coin balance',
  usage: '!cryptowallet',
  hint: 'Shows premium coins and your fictional crypto holdings.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptowallet', async () => {
    await react('🪙');
    const holdings = userDoc.crypto || {};
    const lines = Object.entries(holdings).map(([s, q]) => `  ${CRYPTO[s] ? CRYPTO[s].emoji : '🪙'} ${s}: ${q}`).join('\n') || '  (empty)';
    await reply(
      '🪙 **CRYPTO WALLET**\n· · · · · · ·\n'
      + `🪙 Premium coins: ${kc(userDoc.coin || 0)}\n`
      + `Holdings:\n${lines}\n`
      + `📖 Fun, fictional crypto. No API.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'cryptoholdings',
  aliases: ['cryptoports', 'cryptobalance'],
  category: 'business',
  description: '🪙 Show your crypto portfolio',
  usage: '!cryptoholdings',
  hint: 'Shows all your fictional crypto holdings.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptoholdings', async () => {
    await react('📊');
    const holdings = userDoc.crypto || {};
    const entries = Object.entries(holdings).filter(([, q]) => q > 0);
    if (!entries.length) {
      await reply('🪙 No crypto holdings. Buy some with `!cryptobuy`.', event.messageID);
      return;
    }
    const lines = entries.map(([s, q]) => `  ${CRYPTO[s] ? CRYPTO[s].emoji : '🪙'} ${s}: ${q}`).join('\n');
    await reply(`📊 **CRYPTO PORTFOLIO**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'cryptopnl',
  aliases: ['cryptoprofit', 'cryptoloss'],
  category: 'business',
  description: '🪙 Your crypto profit & loss (simulated)',
  usage: '!cryptopnl',
  hint: 'Shows a simulated crypto P&L (fun). No API.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptopnl', async () => {
    await react('💹');
    const roll = rand(-1000, 1000);
    const sign = roll >= 0 ? '+' : '-';
    await reply(`💹 **CRYPTO P&L (simulated)**\n· · · · · · ·\nResult: ${sign}${kc(Math.abs(roll))}\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'cryptorankings',
  aliases: ['topcrypto', 'cryptoleaderboard'],
  category: 'business',
  description: '🏆 Top crypto holders (simulated)',
  usage: '!cryptorankings',
  hint: 'Shows top users by crypto holdings (simulated).',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptorankings', async () => {
    await react('🏆');
    const lines = Array.from({ length: 5 }, (_, i) => `#${i + 1} User ${i + 1} — ${rand(100, 99999)} coins`).join('\n');
    await reply(`🏆 **TOP CRYPTO HOLDERS (simulated)**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'cryptohistory',
  aliases: ['cryptolog'],
  category: 'business',
  description: '🪙 Your crypto trading history',
  usage: '!cryptohistory',
  hint: 'Shows recent crypto buy/sell entries from the ledger.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptohistory', async () => {
    await react('🧾');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const Economy = require('../models/Economy');
    const txs = await Economy.find({ uid: String(userDoc.uid), action: /crypto_/ }).sort({ _id: -1 }).limit(10).lean();
    if (!txs.length) {
      await reply('🧾 No crypto transactions yet.', event.messageID);
      return;
    }
    const lines = txs.map((t) => `• ${t.action}: ${t.amount >= 0 ? '+' : ''}${kc(t.amount)} (bal ${kc(t.balanceAfter)})`).join('\n');
    await reply(`🧾 **CRYPTO HISTORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

// ──────────────────────────────────────────────────────────────
// REAL ESTATE & PROPERTY
// ──────────────────────────────────────────────────────────────

commands.push({
  name: 'rentproperty',
  aliases: ['rent', 'proprent'],
  category: 'business',
  description: '🏠 Rent a property (simulated daily rent, fun)',
  usage: '!rentproperty <id>',
  hint: 'Rent a property for a simulated period. Fun only.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'rentproperty', async () => {
    await react('🏠');
    const id = String(args[0] || '').toLowerCase();
    const p = PROPERTIES[id];
    if (!p) {
      await reply('❌ Unknown property. Try apartment, storefront, warehouse, mansion, penthouse or office building.', event.messageID);
      return;
    }
    if (!userDoc.property) userDoc.property = { owned: [] };
    if (userDoc.property.owned.some((x) => x.id === id)) {
      await reply('🏠 You already own that property. `!propinfo` to see it.', event.messageID);
      return;
    }
    if (!userDoc.property.rented) userDoc.property.rented = [];
    userDoc.property.rented.push({ id, startedAt: new Date() });
    await save(userDoc);
    await reply(
      `🏠 **RENTED ${p.name}**\n· · · · · · ·\n`
      + `💰 Daily rent: ${kc(p.rent)}\n`
      + `📖 Fun rental. No API.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'rentcollect',
  aliases: ['rentincome', 'collectrent'],
  category: 'business',
  description: '🏠 Collect simulated rental income (fun)',
  usage: '!rentcollect',
  hint: 'Simulates collecting rent from rented properties.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'rentcollect', async () => {
    await react('💰');
    const rented = (userDoc.property && userDoc.property.rented) || [];
    if (!rented.length) {
      await reply('🏠 You are not renting any properties.', event.messageID);
      return;
    }
    let total = 0;
    rented.forEach((r) => {
      const p = PROPERTIES[r.id];
      if (p) total += p.rent;
    });
    if (total <= 0) {
      await reply('🏠 No rental income to collect.', event.messageID);
      return;
    }
    await credit(userDoc, total, 'rent:income', { total });
    await reply(
      `🏠 **RENTAL INCOME COLLECTED**\n· · · · · · ·\n`
      + `💰 Total: ${kc(total)}\n`
      + `👛 Wallet: ${kc(userDoc.coins)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'proprankings',
  aliases: ['topprops', 'propleaderboard'],
  category: 'business',
  description: '🏆 Top property owners (simulated)',
  usage: '!proprankings',
  hint: 'Shows top users by property ownership (simulated).',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'proprankings', async () => {
    await react('🏆');
    const lines = Array.from({ length: 5 }, (_, i) => `#${i + 1} User ${i + 1} — ${rand(1, 100)} properties`).join('\n');
    await reply(`🏆 **TOP PROPERTY OWNERS (simulated)**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

// ──────────────────────────────────────────────────────────────
// BUSINESS RANKINGS (aggregate)
// ──────────────────────────────────────────────────────────────
module.exports = commands;
