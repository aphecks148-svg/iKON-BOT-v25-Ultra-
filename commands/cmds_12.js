'use strict';

/**
 * MODULE: ADMIN ECONOMY CONTROLS (owner-only)
 *
 * Provides owner-only economy administration commands:
 *   !econstatus   — economy health overview
 *   !econstats    — aggregate economy statistics
 *   !econuser     — user transaction history & income analysis
 *   !econaudit    — full economy audit report
 *   !econsuspicious — suspicious activity report
 *   !econconfig   — view/set reward & price config
 *
 * All commands require 'owner' permission.
 */

const User = require('../models/User');
const Economy = require('../models/Economy');
const mongo = require('../bot/mongo');
const { guard } = require('../bot/helpers');
const economy = require('../bot/economy');

const CASH = 'K-Cash';
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));

const commands = [];

commands.push({
  name: 'econstatus',
  aliases: ['economyStatus', 'econhealth'],
  category: 'admin',
  description: '📊 [OWNER] Economy health overview',
  usage: '!econstatus',
  hint: 'Owner only. Shows total money in circulation, user count, and economy health.',
  cooldown: 10,
  permission: 'owner',
  execute: async ({ reply, react, event }) => guard(reply, event.messageID, 'econstatus', async () => {
    await react('📊');
    if (!mongo.isReady()) {
      await reply('❌ Database not ready.', event.messageID);
      return;
    }
    const users = await User.find({}).lean();
    let totalWallet = 0;
    let totalBank = 0;
    for (const u of users) {
      totalWallet += clamp(u.coins || 0);
      totalBank += clamp(u.bank || 0);
    }
    const txCount = await Economy.countDocuments();
    await reply(
      `📊 **ECONOMY STATUS**\n`
      + '· · · · · · ·\n'
      + `👥 Users: ${num(users.length)}\n`
      + `💰 Total wallet: ${kc(totalWallet)}\n`
      + `🏦 Total bank: ${kc(totalBank)}\n`
      + `💵 Total in circulation: ${kc(totalWallet + totalBank)}\n`
      + `📋 Transactions: ${num(txCount)}\n`
      + `📈 Daily income cap: ${kc(economy.DAILY_INCOME_CAP)}\n`
      + `📈 Weekly income cap: ${kc(economy.WEEKLY_INCOME_CAP)}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'econstats',
  aliases: ['economyStats'],
  category: 'admin',
  description: '📈 [OWNER] Aggregate economy statistics',
  usage: '!econstats',
  hint: 'Owner only. Shows top earners, total transactions by type, and income distribution.',
  cooldown: 10,
  permission: 'owner',
  execute: async ({ reply, react, event }) => guard(reply, event.messageID, 'econstats', async () => {
    await react('📈');
    if (!mongo.isReady()) {
      await reply('❌ Database not ready.', event.messageID);
      return;
    }
    // Aggregate transactions by action type
    const agg = await Economy.aggregate([
      { $group: { _id: '$action', count: { $sum: 1 }, total: { $sum: '$amount' } } },
      { $sort: { total: -1 } },
      { $limit: 20 },
    ]);
    const lines = agg.map((a) => `• ${a._id}: ${num(a.count)} tx, ${kc(Math.abs(a.total))}`).join('\n');
    await reply(
      `📈 **ECONOMY STATS** (top 20 actions)\n`
      + '· · · · · · ·\n'
      + (lines || 'No transactions yet.'),
      event.messageID,
    );
  }),
});

commands.push({
  name: 'econuser',
  aliases: ['economyUser', 'userEcon'],
  category: 'admin',
  description: '👤 [OWNER] User transaction history & income analysis',
  usage: '!econuser <user>',
  hint: 'Owner only. Shows a user\'s balance, income today/week, and recent transactions.',
  cooldown: 10,
  permission: 'owner',
  execute: async ({ args, reply, react, event, api }) => guard(reply, event.messageID, 'econuser', async () => {
    await react('👤');
    if (!mongo.isReady()) {
      await reply('❌ Database not ready.', event.messageID);
      return;
    }
    const { userTarget } = require('../bot/target');
    const { target } = await userTarget.resolveArgs(args, event, api, { doc: true });
    if (!target) {
      await reply('❌ Usage: `!econuser <user>`', event.messageID);
      return;
    }
    const dailyIncome = economy.getDailyIncome(target);
    const weeklyIncome = economy.getWeeklyIncome(target);
    const dailyCapped = economy.isDailyCapped(target);
    const weeklyCapped = economy.isWeeklyCapped(target);
    const recentTx = await Economy.find({ uid: String(target.uid) }).sort({ _id: -1 }).limit(10).lean();
    const txLines = recentTx.map((t) => `• ${t.action}: ${kc(t.amount)} (bal: ${kc(t.balanceAfter)})`).join('\n');
    await reply(
      `👤 **ECONOMY USER: ${target.name}**\n`
      + '· · · · · · ·\n'
      + `💰 Wallet: ${kc(clamp(target.coins))}\n`
      + `🏦 Bank: ${kc(clamp(target.bank))}\n`
      + `📈 Income today: ${kc(dailyIncome)}${dailyCapped ? ' ⚠️ CAPPED' : ''}\n`
      + `📈 Income this week: ${kc(weeklyIncome)}${weeklyCapped ? ' ⚠️ CAPPED' : ''}\n`
      + `📋 Recent transactions:\n${txLines || 'None'}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'econaudit',
  aliases: ['economyAudit'],
  category: 'admin',
  description: '🔍 [OWNER] Full economy audit report',
  usage: '!econaudit',
  hint: 'Owner only. Runs a full economy audit and reports findings.',
  cooldown: 30,
  permission: 'owner',
  execute: async ({ reply, react, event }) => guard(reply, event.messageID, 'econaudit', async () => {
    await react('🔍');
    if (!mongo.isReady()) {
      await reply('❌ Database not ready.', event.messageID);
      return;
    }
    const users = await User.find({}).lean();
    let totalWallet = 0;
    let totalBank = 0;
    let negativeBalances = 0;
    let usersWithLoan = 0;
    for (const u of users) {
      const w = clamp(u.coins || 0);
      const b = clamp(u.bank || 0);
      totalWallet += w;
      totalBank += b;
      if ((u.coins || 0) < 0 || (u.bank || 0) < 0) negativeBalances++;
      if (u.loan && u.loan.amount > 0) usersWithLoan++;
    }
    const txCount = await Economy.countDocuments();
    const uniqueActions = await Economy.distinct('action');
    await reply(
      `🔍 **ECONOMY AUDIT REPORT**\n`
      + '· · · · · · ·\n'
      + `👥 Total users: ${num(users.length)}\n`
      + `💰 Total wallet: ${kc(totalWallet)}\n`
      + `🏦 Total bank: ${kc(totalBank)}\n`
      + `💵 Total in circulation: ${kc(totalWallet + totalBank)}\n`
      + `📋 Total transactions: ${num(txCount)}\n`
      + `🏷️ Unique action types: ${num(uniqueActions.length)}\n`
      + `⚠️ Negative balances: ${num(negativeBalances)}\n`
      + `💳 Users with loans: ${num(usersWithLoan)}\n`
      + `✅ Centralized engine: ACTIVE`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'econsuspicious',
  aliases: ['economySuspicious', 'suspiciousActivity'],
  category: 'admin',
  description: '🚨 [OWNER] Suspicious activity report',
  usage: '!econsuspicious',
  hint: 'Owner only. Reports users with unusual income patterns or potential exploits.',
  cooldown: 30,
  permission: 'owner',
  execute: async ({ reply, react, event }) => guard(reply, event.messageID, 'econsuspicious', async () => {
    await react('🚨');
    if (!mongo.isReady()) {
      await reply('❌ Database not ready.', event.messageID);
      return;
    }
    // Find users with daily income exceeding 80% of cap
    const users = await User.find({}).lean();
    const suspicious = [];
    for (const u of users) {
      const inc = (u.rpg && u.rpg.economyIncome) || {};
      const daily = (inc.daily && inc.daily.amount) || 0;
      if (daily > economy.DAILY_INCOME_CAP * 0.8) {
        suspicious.push({ name: u.name || u.uid, daily, uid: u.uid });
      }
    }
    // Find users with negative balances
    const negative = users.filter((u) => (u.coins || 0) < 0 || (u.bank || 0) < 0);
    const lines = [
      ...suspicious.map((s) => `⚠️ ${s.name}: daily income ${kc(s.daily)} (near cap)`),
      ...negative.map((n) => `❌ ${n.name || n.uid}: negative balance`),
    ];
    await reply(
      `🚨 **SUSPICIOUS ACTIVITY REPORT**\n`
      + '· · · · · · ·\n'
      + (lines.length ? lines.join('\n') : '✅ No suspicious activity detected.')
      + `\n\n📊 Users scanned: ${num(users.length)}`,
      event.messageID,
    );
  }),
});

commands.push({
  name: 'econconfig',
  aliases: ['economyConfig'],
  category: 'admin',
  description: '⚙️ [OWNER] View economy config (caps, rates)',
  usage: '!econconfig',
  hint: 'Owner only. Shows current economy configuration values.',
  cooldown: 10,
  permission: 'owner',
  execute: async ({ reply, react, event }) => guard(reply, event.messageID, 'econconfig', async () => {
    await react('⚙️');
    await reply(
      `⚙️ **ECONOMY CONFIG**\n`
      + '· · · · · · ·\n'
      + `📈 Daily income cap: ${kc(economy.DAILY_INCOME_CAP)}\n`
      + `📈 Weekly income cap: ${kc(economy.WEEKLY_INCOME_CAP)}\n`
      + `🏦 Interest rate: 3% daily\n`
      + `🏦 Interest cap: ${kc(3750000)}\n`
      + `🔒 Centralized engine: ACTIVE\n`
      + `📋 Transaction tracking: ENABLED\n`
      + `🛡️ Negative balance protection: ENABLED`,
      event.messageID,
    );
  }),
});

module.exports = commands;