'use strict';

/**
 * Shared kingdom logic used by the `!kingdom*` commands in cmds_7.
 *
 * The commands themselves are deliberately thin: parse the subcommand, call
 * one of these, render the result. Keeping the lookup, ranks, level curve and
 * fee in one place means the board, the roster and the monarch's card can never
 * disagree about who is a knight or how much a kingdom is worth.
 */
const Kingdom = require('../models/Kingdom');
const userTarget = require('../bot/target');

const FOUND_COST = 250000;
const KNIGHT_DONATION = 100000;
const MAX_MEMBERS = 25;
const WAR_MIN = 50000;
const WAR_STAKE = 250000;
const WAR_COOLDOWN = 60 * 60 * 1000; // one war per kingdom per hour
const XP_PER_LEVEL = 1000;

const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} K-Cash`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

/** Kingdom level is a pure function of xp, so donation cannot desync it. */
function levelOf(k) {
  return 1 + Math.floor(clamp(k && k.xp) / XP_PER_LEVEL);
}

/** Add xp; returns true when the level actually changed. */
async function addXp(k, amount) {
  if (!k) return false;
  const before = levelOf(k);
  k.xp = clamp(k.xp) + clamp(amount);
  return levelOf(k) > before;
}

function memberRow(k, uid) {
  if (!k || !k.members) return null;
  return k.members.find((m) => String(m.uid) === String(uid)) || null;
}

/** The rank label used by every view. Monarch outranks donation, donation outranks membership. */
function rankOf(member, uid, leaderUid) {
  if (!member) return '⚪ Outsider';
  if (String(member.uid) === String(leaderUid)) return '👑 Monarch';
  if (clamp(member.donated) >= KNIGHT_DONATION) return '🛡️ Knight';
  return '🌾 Peasant';
}

/** The fixed header block every kingdom screen shares. */
function cardLines(k) {
  if (!k) return ['🏰 **UNKNOWN KINGDOM**'];
  const members = k.members || [];
  return [
    `🏰 **${k.name}** — level ${levelOf(k)}`,
    `👑 Monarch: ${k.leaderName || 'Unknown'}`,
    `👥 ${num(members.length)}/${num(MAX_MEMBERS)} soldiers · 🚪 ${k.open ? 'Open' : 'Closed'}`,
    `💰 Treasury: ${kc(k.treasury)}`,
    `⚔️ Wars: ${num(k.stats && k.stats.warsWon)} won / ${num(k.stats && k.stats.warsLost)} lost · 💵 Lifetime donations: ${kc(k.stats && k.stats.donations)}`,
  ];
}

/** The kingdom a player belongs to, whether their pointer is current or not. */
async function myKingdom(userDoc) {
  if (!userDoc) return null;
  if (userDoc.kingdom) {
    const byName = await Kingdom.findOne({ name: userDoc.kingdom });
    if (byName) return byName;
  }
  return Kingdom.findOne({
    $or: [
      { leaderUid: String(userDoc.uid) },
      { 'members.uid': String(userDoc.uid) },
    ],
  });
}

/** Find a kingdom by name (exact or case-insensitive), or null. */
async function kingdomOf(name) {
  const key = String(name || '').trim();
  if (!key) return null;
  const exact = await Kingdom.findOne({ name: key });
  if (exact) return exact;
  const safe = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Kingdom.findOne({ name: new RegExp(`^${safe}$`, 'i') });
}

/**
 * Take coins from a player for a kingdom action.
 * Returns { ok: true, took } or { ok: false, reason }.
 * Never returns a positive `took` when the debit failed, so callers cannot
 * credit a treasury for a payment that did not happen.
 */
async function fee(userDoc, amount, action) {
  const cost = clamp(amount);
  if (cost <= 0) return { ok: true, took: 0 };
  if (clamp(userDoc.coins) < cost) {
    return { ok: false, reason: `💸 **Not enough.** You need ${kc(cost)} and you have ${kc(userDoc.coins)}.` };
  }
  userDoc.coins = clamp(userDoc.coins) - cost;
  if (typeof userDoc.save === 'function') await userDoc.save();
  if (action && typeof userDoc.uid === 'string') {
    // Best-effort audit; the command still reports the outcome.
    try {
      const Economy = require('../models/Economy');
      await new Economy({ uid: userDoc.uid, action, amount: -cost, balanceAfter: userDoc.coins, metadata: {} }).save();
    } catch { /* auditing is best effort */ }
  }
  return { ok: true, took: cost };
}

/** Resolve a tag/name/id to a user document for invite/kick. */
async function resolvePerson(args, event, api) {
  const list = Array.isArray(args) ? args : [args];
  const ref = list.join(' ').trim();
  if (!ref) return null;
  const { target } = await userTarget.resolveArgs(list, event, api, { doc: true });
  return target ? { person: target } : null;
}

module.exports = {
  Kingdom,
  FOUND_COST,
  KNIGHT_DONATION,
  MAX_MEMBERS,
  WAR_MIN,
  WAR_STAKE,
  WAR_COOLDOWN,
  XP_PER_LEVEL,
  levelOf,
  addXp,
  memberRow,
  rankOf,
  cardLines,
  myKingdom,
  kingdomOf,
  fee,
  resolvePerson,
};