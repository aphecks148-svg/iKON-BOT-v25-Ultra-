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
const { BUSINESSES, PROPERTIES } = require('./bizdata');
const biz = require('./bizcommon');
const jobs = require('./jobsdata');
const stocks = require('./stocks');
const xp = require('../bot/xp');
const { guard } = require('../bot/helpers');

const CASH = 'K-Cash';

const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;


const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Normalize `crypto` (a Mongoose Map in the schema, a plain object in stubs/lean docs). */
function cryptoMap(userDoc) {
  const c = userDoc.crypto;
  if (c instanceof Map) return c;
  if (c && typeof c === 'object') {
    const m = new Map();
    for (const [k, v] of Object.entries(c)) m.set(k, v);
    return m;
  }
  return new Map();
}

/** Positive crypto holdings as [symbol, units] pairs. */
function cryptoEntries(userDoc) {
  return [...cryptoMap(userDoc).entries()].filter(([, q]) => Number(q) > 0);
}

function setCryptoAmount(userDoc, symbol, amount) {
  const m = cryptoMap(userDoc);
  m.set(symbol, amount);
  if (!(userDoc.crypto instanceof Map)) userDoc.crypto = m;
}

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

const JOBS = jobs.JOBS;

const CRYPTO = {
  BTC: { name: 'InGame Bitcoin', emoji: '🪙', base: 100000, vol: 15 },
  ETH: { name: 'InGame Ether',   emoji: '🔷', base: 60000, vol: 12 },
  DOG: { name: 'InGame Doge',   emoji: '🐕', base: 200,   vol: 40 },
  SOL: { name: 'InGame Sol',    emoji: '☀️', base: 16000, vol: 18 },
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
    // Cooldown: one shift per 5 minutes, shared with `!work`.
    const wait = jobs.shiftWaitMs(userDoc);
    if (wait > 0) {
      await reply(`⏳ Shift cooldown. Come back in ${Math.ceil(wait / 1000)}s.`, event.messageID);
      return;
    }
    const result = jobs.rollShift(job, userDoc.coins);
    if (!result.ok) {
      if (result.error === 'insufficient') {
        await reply(`📈 Need at least ${kc(result.needCoins)} K-Cash to trade (your 10% stake must be ${kc(jobs.MIN_TRADE_STAKE)}).`, event.messageID);
      } else {
        await reply('❌ Your job no longer exists. Quit it with `!jobquit`.', event.messageID);
      }
      return;
    }
    const rec = await jobs.recordShift(userDoc, result, {
      credit, debit, grantXp: xp.grantXp, save,
    });
    if (!rec.ok) {
      await reply('❌ You are not employed for that job. Accept one with `!jobaccept <job>`.', event.messageID);
      return;
    }

    let body;
    if (result.trader) {
      body = `📈 **TRADE ${result.win ? 'WON' : 'LOST'}**\n· · · · · · ·\n${result.win ? '+' : '-'}${kc(result.stake)}\n`;
    } else if (result.injury) {
      body = `🤕 **INJURED ON SHIFT — ${j.emoji} ${job.toUpperCase()}**\n· · · · · · ·\nNo wage today.\n💸 Fine: ${kc(result.penalty)}\n`;
    } else {
      body = `💼 **SHIFT DONE — ${j.emoji} ${job.toUpperCase()}**\n· · · · · · ·\n💰 +${kc(result.pay)}\n`;
    }
    body += `👛 Wallet: ${kc(userDoc.coins)}\n`
      + `⭐ XP: +${result.xp} → Level ${userDoc.level}${rec.newTitles.length ? `\n🏷️ New title${rec.newTitles.length > 1 ? 's' : ''}: ${rec.newTitles.join(', ')}` : ''}\n`
      + `📖 ${story()}`;
    if (rec.levels > 0) body = `🎉 **LEVEL UP!** Now Level ${userDoc.level}\n` + body;
    await reply(body, event.messageID);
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
    const toNext = Math.max(0, xp.xpNeeded(userDoc.level || 1) - (userDoc.xp || 0));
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
    const key = biz.findCatalogBiz(id);
    const catalog = key ? BUSINESSES[key] : null;
    if (!catalog) {
      await reply('❌ Unknown business. `!bizlist` shows what is for sale.', event.messageID);
      return;
    }
    if (biz.findBiz(userDoc, key)) {
      await reply(`🏢 You already own ${catalog.name}.`, event.messageID);
      return;
    }
    if ((userDoc.coins || 0) < catalog.price) {
      await reply(`❌ You need ${kc(catalog.price)} to buy ${catalog.name}. You have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    await debit(userDoc, catalog.price, 'biz_create', { biz: key, name: catalog.name });
    const entry = { id: key, level: 1, income: catalog.income, lastCollect: new Date(), upgrades: [], employees: 0 };
    biz.initBiz(userDoc).owned.push(entry);
    await save(userDoc);
    const income = biz.currentIncome(entry);
    await reply(`🏢 **BOUGHT ${catalog.name}!**\n· · · · · · ·\n💰 Cost: ${kc(catalog.price)}\n💰 Income: +${kc(income)}/cycle\n📖 Collect with \`!bizcollect\`.\n📖 ${story()}`, event.messageID);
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
    const resolved = biz.resolveBiz(userDoc, id);
    if (!resolved) {
      await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      return;
    }
    const { owned, data } = resolved;
    const refund = Math.floor(data.price * 0.6);
    userDoc.business.owned = userDoc.business.owned.filter((b) => b.id !== owned.id);
    await credit(userDoc, refund, 'biz_sell', { biz: owned.id, refund });
    await save(userDoc);
    await reply(`🏢 **SOLD ${data.name}**\n· · · · · · ·\n💰 Refund (60%): ${kc(refund)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`, event.messageID);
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
    const resolved = biz.resolveBiz(userDoc, id);
    if (!resolved) {
      await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      return;
    }
    const { owned, data } = resolved;
    const action = (args[1] || '').toLowerCase();
    const count = Math.max(1, clamp(args[2] || 1));
    if (action === 'hire') {
      const cost = count * 2000;
      if ((userDoc.coins || 0) < cost) {
        await reply(`❌ Hiring ${count} employee(s) costs ${kc(cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      await debit(userDoc, cost, 'biz_hire', { biz: owned.id, count });
      owned.employees = (owned.employees || 0) + count;
      await save(userDoc);
      await reply(`👥 **HIRED ${count} employee(s)** at ${data.name}\n💰 Cost: ${kc(cost)}\n💰 Income: +${kc(biz.currentIncome(owned))}/cycle (now ${owned.employees} employee(s))\n📖 ${story()}`, event.messageID);
    } else if (action === 'fire') {
      const fired = Math.min(count, owned.employees || 0);
      if (fired <= 0) {
        await reply(`❌ No employees to fire at ${data.name}.`, event.messageID);
        return;
      }
      owned.employees = (owned.employees || 0) - fired;
      await save(userDoc);
      await reply(`👥 **FIRED ${fired} employee(s)** from ${data.name}.\n💰 Income: +${kc(biz.currentIncome(owned))}/cycle (now ${owned.employees} employee(s))\n📖 ${story()}`);
    } else {
      await reply(`❌ Usage: \`!bizemployee <name> hire|fire [count]\`\n👥 Current employees: ${owned.employees || 0}`, event.messageID);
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
    const lines = owned.map((b) => {
      const data = BUSINESSES[b.id];
      if (!data) return `🏢 ${b.id} L${b.level} · unknown catalogue entry`;
      return `🏢 ${data.emoji} ${data.name} L${b.level} · +${kc(biz.currentIncome(b))}/cycle · upgrades ${(b.upgrades || []).length}/3${b.employees ? ` · 👥 ${b.employees}` : ''}`;
    });
    await reply(`🏢 **BUSINESS INVENTORY**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 Collect with \`!bizcollect\`.`, event.messageID);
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
      const data = BUSINESSES[b.id];
      if (!data) return `🏢 ${b.id} — unknown catalogue entry`;
      const last = b.lastCollect ? new Date(b.lastCollect).getTime() : 0;
      const cycleMs = data.cycleHours * 60 * 60 * 1000;
      const ready = now - last >= cycleMs;
      const remaining = Math.max(0, cycleMs - (now - last));
      return `${ready ? '✅' : '⏳'} ${data.emoji} ${data.name} L${b.level} — ${ready ? 'ready' : `in ${Math.ceil(remaining / 60000)}m`} · ${kc(biz.currentIncome(b))}/cycle`;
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
    const lines = owned.map((b) => {
      const data = BUSINESSES[b.id];
      if (!data) return `🏢 ${b.id} — unknown catalogue entry`;
      const plan = biz.planUpgrade('biz', userDoc, b.id, null);
      if (!plan.ok) return `🏢 ${data.name} L${b.level} — fully upgraded`;
      const after = biz.bizIncomeOf({ ...b, level: b.level + 1, upgrades: [...(b.upgrades || []), plan.next] }, plan.baseIncome);
      const pct = plan.before ? Math.round(((after - plan.before) / plan.before) * 100) : 0;
      return `🏢 ${data.name} L${b.level} — next: ${plan.up.emoji} ${plan.up.name} for ${kc(plan.cost)} (income ${pct >= 0 ? '+' : ''}${pct}%)`;
    });
    await reply(`💸 **BUSINESS EXPENSES**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 Upgrade with \`!bizupgrade <name>\` or \`!bizexpansion <name>\`.`, event.messageID);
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
    const totalIncome = owned.reduce((s, b) => s + biz.currentIncome(b), 0);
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
    const plan = biz.planUpgrade('biz', userDoc, id, null);
    if (!plan.ok) {
      if (plan.error === 'not_owned') {
        await reply('❌ You do not own that business. `!bizinfo` lists yours.', event.messageID);
      } else if (plan.error === 'fully_upgraded') {
        await reply(`🏢 ${plan.name} is fully upgraded.`, event.messageID);
      } else {
        await reply('❌ Unknown business. `!bizlist` shows what is for sale.', event.messageID);
      }
      return;
    }
    if ((userDoc.coins || 0) < plan.cost) {
      await reply(`❌ Expansion costs ${kc(plan.cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    const { after } = await biz.applyUpgrade(userDoc, plan, { debit, save });
    await reply(
      `🔧 **EXPANDED ${plan.data.name}** — ${plan.up.emoji} ${plan.up.name}!\n`
      + '· · · · · · ·\n'
      + `💰 Cost: ${kc(plan.cost)}\n`
      + `📈 Now Level ${plan.owned.level}\n`
      + `💰 Income: +${kc(after)}/cycle (was +${kc(plan.before)})\n`
      + `📖 ${story()}`,
      event.messageID,
    );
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
    const users = await User.find({ 'business.owned.0': { $exists: true } }).limit(200).lean();
    const rows = [];
    for (const u of users) {
      let total = 0;
      let count = 0;
      for (const b of (u.business && u.business.owned) || []) {
        if (b.src === 'gta') continue;
        if (!BUSINESSES[b.id]) continue;
        total += biz.currentIncome(b);
        count += 1;
      }
      if (count) rows.push({ name: u.name || 'Hunter', total, count });
    }
    rows.sort((a, b) => b.total - a.total);
    const top = rows.slice(0, 10);
    if (!top.length) {
      await reply('🏆 No business owners yet.', event.messageID);
      return;
    }
    const lines = top.map((u, i) => `#${i + 1} ${u.name} — ${kc(u.total)}/cycle across ${u.count} business${u.count > 1 ? 'es' : ''}`).join('\n');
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
    await stocks.stockList(reply, event.messageID);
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
    const info = stocks.stockInfo(t);
    if (!info) {
      await reply('❌ Unknown ticker. `!stocklist` shows all.', event.messageID);
      return;
    }
    const { data, price, base, changePct, vol } = info;
    await reply(
      `📈 **${data.emoji} ${t} — ${data.name}**\n`
      + '· · · · · · ·\n'
      + `💰 Current: ${kc(price)}\n`
      + `💵 Base: ${kc(base)} (${changePct >= 0 ? '+' : ''}${changePct.toFixed(1)}%)\n`
      + `🎲 Volatility: ${vol}%\n`
      + `📖 Prices are fictional and drift every hour.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'stockprices',
  aliases: ['stockmarket', 'priceboard'],
  category: 'business',
  description: '📈 Show current market prices and change vs base',
  usage: '!stockprices',
  hint: 'Shows the live price board with each stock\'s change from its base price.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockprices', async () => {
    await react('📊');
    const lines = stocks.STONKS.map((s) => {
      const price = stocks.currentStockPrice(s.ticker);
      const changePct = s.price ? ((price - s.price) / s.price) * 100 : 0;
      return `${s.emoji || '📈'} ${s.ticker} — ${kc(price)} (${changePct >= 0 ? '+' : ''}${changePct.toFixed(1)}% vs base)`;
    });
    await reply(`📊 **MARKET PRICES**\n· · · · · · ·\n${lines.join('\n')}\n\n📖 ${story()}`, event.messageID);
  }),
});

commands.push({
  name: 'stockpnl',
  aliases: ['stockprofit', 'stocksPnl'],
  category: 'business',
  description: '📈 Your stock profit & loss from holdings',
  usage: '!stockpnl',
  hint: 'Shows real market value, cost basis and P/L for your stock holdings.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockpnl', async () => {
    await react('💹');
    const summary = stocks.portfolioSummary(userDoc);
    if (!summary) {
      await reply('📭 You have no stock holdings yet. Buy with `!stock buy <ticker> <qty>`.', event.messageID);
      return;
    }
    await reply(
      '💹 **STOCK P&L**\n· · · · · · ·\n'
      + `${summary.lines}\n`
      + '· · · · · · ·\n'
      + `💰 Market value: ${kc(summary.totalValue)}\n`
      + `💵 Cost basis: ${kc(summary.totalCost)}\n`
      + `📈 P/L: ${summary.pnl >= 0 ? '+' : ''}${kc(summary.pnl)} (${summary.pct >= 0 ? '+' : ''}${summary.pct.toFixed(1)}%)\n`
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
  description: '🏆 Top stock holders by market value',
  usage: '!stockrankings',
  hint: 'Shows real top stock portfolios by current market value.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'stockrankings', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const users = await User.find({ stocks: { $exists: true, $ne: [] } }).limit(200).lean();
    const rows = users.map((u) => {
      let value = 0;
      let cost = 0;
      let qty = 0;
      for (const s of u.stocks || []) {
        const price = stocks.currentStockPrice(s.ticker);
        const q = Number(s.qty) || 0;
        qty += q;
        value += price * q;
        cost += (Number(s.avgPrice) || 0) * q;
      }
      return { name: u.name || 'Hunter', value, cost, pnl: value - cost, qty };
    }).filter((r) => r.qty > 0).sort((a, b) => b.value - a.value).slice(0, 10);
    if (!rows.length) {
      await reply('🏆 No stock traders yet. Be the first with `!stock buy`.', event.messageID);
      return;
    }
    const lines = rows.map((u, i) => `#${i + 1} ${u.name} — ${kc(u.value)} market value · ${kc(u.pnl)} P/L · ${u.qty} share${u.qty === 1 ? '' : 's'}`).join('\n');
    await reply(`🏆 **TOP STOCK HOLDERS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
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
    setCryptoAmount(userDoc, symbol, (Number(cryptoMap(userDoc).get(symbol)) || 0) + amount);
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
    const held = Number(cryptoMap(userDoc).get(symbol)) || 0;
    if (held < amount) {
      await reply(`❌ You only have ${held} ${symbol}.`, event.messageID);
      return;
    }
    if (!userDoc.coin) userDoc.coin = 0;
    setCryptoAmount(userDoc, symbol, held - amount);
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
    const lines = cryptoEntries(userDoc).map(([s, q]) => `  ${CRYPTO[s] ? CRYPTO[s].emoji : '🪙'} ${s}: ${q}`).join('\n') || '  (empty)';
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
    const entries = cryptoEntries(userDoc);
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
  description: '🪙 Your crypto portfolio and premium coin balance',
  usage: '!cryptopnl',
  hint: 'Shows your crypto units, their value at par, and premium coins. Crypto trades 1:1, so there is no separate price P&L.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptopnl', async () => {
    await react('💹');
    const entries = cryptoEntries(userDoc);
    if (!entries.length) {
      await reply('🪙 No crypto holdings. Buy some with `!cryptobuy`.', event.messageID);
      return;
    }
    const lines = entries.map(([s, q]) => `  ${CRYPTO[s] ? CRYPTO[s].emoji : '🪙'} ${s}: ${q}`).join('\n');
    const units = entries.reduce((sum, [, q]) => sum + q, 0);
    const coin = userDoc.coin || 0;
    await reply(
      '💹 **CRYPTO PORTFOLIO**\n'
      + '· · · · · · ·\n'
      + `${lines}\n`
      + '· · · · · · ·\n'
      + `🪙 Units: ${units}\n`
      + `💵 Crypto value at par: ${kc(units)} premium coins\n`
      + `🪙 Premium coin balance: ${kc(coin)}\n`
      + `💰 Total crypto + coins: ${kc(units + coin)}\n`
      + '📖 Crypto trades 1:1 at par, so there is no separate price P&L.\n'
      + `📖 ${story()}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'cryptorankings',
  aliases: ['topcrypto', 'cryptoleaderboard'],
  category: 'business',
  description: '🏆 Top crypto holders by units',
  usage: '!cryptorankings',
  hint: 'Shows real top crypto portfolios by total holdings.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'cryptorankings', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const users = await User.find({ crypto: { $exists: true, $ne: null } }).limit(200).lean();
    const rows = users.map((u) => {
      const holdings = cryptoMap(u);
      let units = 0;
      for (const q of holdings.values()) units += Math.max(0, Number(q) || 0);
      return { name: u.name || 'Hunter', units, coin: Number(u.coin) || 0 };
    }).filter((r) => r.units > 0).sort((a, b) => b.units - a.units).slice(0, 10);
    if (!rows.length) {
      await reply('🏆 No crypto holders yet. Buy some with `!cryptobuy`.', event.messageID);
      return;
    }
    const lines = rows.map((u, i) => `#${i + 1} ${u.name} — ${u.units} unit${u.units === 1 ? '' : 's'} · ${kc(u.coin)} premium coins`).join('\n');
    await reply(`🏆 **TOP CRYPTO HOLDERS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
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
  description: '🏠 Rent a property for a limited term with an upfront fee',
  usage: '!rentproperty <name> [days]',
  hint: 'Pays a fee up front, earns daily rent, and expires after 1-30 days. Collect with !rentcollect.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'rentproperty', async () => {
    await react('🏠');
    const id = String(args[0] || '').toLowerCase();
    const key = biz.findCatalogProp(id);
    const p = key ? PROPERTIES[key] : null;
    if (!p) {
      await reply('❌ Unknown property. Try apartment, storefront, warehouse, mansion, penthouse or office building.', event.messageID);
      return;
    }
    if (biz.findProp(userDoc, key)) {
      await reply('🏠 You already own that property. `!propinfo` to see it.', event.messageID);
      return;
    }
    const days = Math.min(30, Math.max(1, parseInt(args[1] || '7', 10) || 7));
    const fee = Math.max(500, Math.floor(p.price * 0.02 * days / 7));
    if ((userDoc.coins || 0) < fee) {
      await reply(`❌ Renting ${p.name} for ${days} day(s) costs ${kc(fee)}. You have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    await debit(userDoc, fee, 'rent_fee', { property: key, days });
    biz.initProp(userDoc).rented.push({
      id: key,
      startedAt: new Date(),
      expiresAt: Date.now() + days * 86400000,
      // The first rent is collectible a day after the lease starts.
      lastCollect: Date.now(),
    });
    await save(userDoc);
    const expires = new Date(Date.now() + days * 86400000);
    await reply(
      `🏠 **RENTED ${p.name}** — ${days} day(s)\n` + '· · · · · · ·\n'
      + `💰 Rental fee: ${kc(fee)} (paid)\n`
      + `🏠 Daily rent: ${kc(p.income)}\n`
      + `🕒 Expires: ${expires.toISOString().slice(0, 10)}\n`
      + `📖 Collect with \`!rentcollect\` once per day. Rentals expire and the fee is not refunded.`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'rentcollect',
  aliases: ['rentincome', 'collectrent'],
  category: 'business',
  description: '🏠 Collect rent from active rentals',
  usage: '!rentcollect',
  hint: 'Pays each active rental once per day and drops expired ones. Renting costs a fee up front: !rentproperty <name> [days].',
  cooldown: 5,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'rentcollect', async () => {
    await react('💰');
    const prop = biz.initProp(userDoc);
    const now = Date.now();
    const active = [];
    const lines = [];
    let total = 0;
    for (const r of prop.rented) {
      const p = PROPERTIES[r.id];
      if (!p) continue;
      if (r.expiresAt && r.expiresAt <= now) continue;
      if (r.lastCollect && now - r.lastCollect < 86400000) continue;
      active.push(r);
      total += p.income;
      r.lastCollect = now;
      lines.push(`  ${p.emoji} ${p.name}: ${kc(p.income)}`);
    }
    if (!lines.length) {
      const before = prop.rented.length;
      prop.rented = prop.rented.filter((r) => !r.expiresAt || r.expiresAt > now);
      if (prop.rented.length !== before) await save(userDoc);
      await reply('🏠 No rental income ready. Rentals pay once per day; expired leases are cleaned up.', event.messageID);
      return;
    }
    await credit(userDoc, total, 'rent:income', { total, count: lines.length });
    prop.rented = prop.rented.filter((r) => !r.expiresAt || r.expiresAt > now);
    await save(userDoc);
    await reply(
      `🏠 **RENTAL INCOME COLLECTED**\n· · · · · · ·\n`
      + `${lines.join('\n')}\n`
      + `· · · · · · ·\n`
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
  description: '🏆 Top property owners by daily income',
  usage: '!proprankings',
  hint: 'Shows real top property owners by their total daily income.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'proprankings', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('📖 The city grid is down right now.', event.messageID);
      return;
    }
    const users = await User.find({ 'property.owned.0': { $exists: true } }).limit(200).lean();
    const rows = users.map((u) => {
      let count = 0;
      let income = 0;
      for (const p of (u.property && u.property.owned) || []) {
        if (!PROPERTIES[p.id]) continue;
        count += 1;
        income += biz.currentIncome(p);
      }
      return { name: u.name || 'Hunter', count, income };
    }).filter((r) => r.count > 0).sort((a, b) => b.income - a.income).slice(0, 10);
    if (!rows.length) {
      await reply('🏆 No property owners yet. Buy one with `!propbuy <name>`.', event.messageID);
      return;
    }
    const lines = rows.map((u, i) => `#${i + 1} ${u.name} — ${u.count} propert${u.count === 1 ? 'y' : 'ies'} · ${kc(u.income)}/day`).join('\n');
    await reply(`🏆 **TOP PROPERTY OWNERS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  }),
});

// ──────────────────────────────────────────────────────────────
// BUSINESS RANKINGS (aggregate)
// ──────────────────────────────────────────────────────────────
module.exports = commands;
