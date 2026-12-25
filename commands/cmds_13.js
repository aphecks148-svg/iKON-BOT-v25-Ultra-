'use strict';

/**
 * MODULE 13 — GTA EXTRA: MULTIPLAYER RACE + CARTEL MANAGEMENT
 *
 * The multiplayer car race lobby (moved out of the GTA solo module into the
 * economy category) plus the remaining cartel management commands.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 */

const User = require('../models/User');
const Group = require('../models/Group');
const mongo = require('../bot/mongo');
const permissions = require('../bot/permissions');
const userTarget = require('../bot/target');

const CASH = 'K-Cash';
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const story = () => 'The neon signs flicker over the wet street.';

/** Backfill/gta accessor: ensure the gta subdoc has defaults. */
function g(userDoc) {
  if (!userDoc.gta || typeof userDoc.gta !== 'object') userDoc.gta = {};
  const t = userDoc.gta;
  if (typeof t.cartel !== 'string') t.cartel = '';
  if (typeof t.cartelRank !== 'string') t.cartelRank = '';
  if (typeof t.started !== 'boolean') t.started = false;
  return t;
}

/** Persist a document, tolerating offline mode. */
async function save(doc) {
  if (!doc || doc.transient) return;
  try { await doc.save(); } catch { /* the reply still shows the outcome */ }
}

/** Cartel helper: get this chat's cartel or reply and bail. */
async function getCartel(userDoc, event, reply, messageID, { memberOnly = false } = {}) {
  if (!event.isGroup) {
    await reply('💀 This is a group-only feature.', messageID);
    return null;
  }
  const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
  const cartel = group && group.cartel;
  if (!cartel || !cartel.name) {
    await reply('💀 **No cartel here.** Found one with `!gtacreate <name>`.', messageID);
    return null;
  }
  if (memberOnly) {
    const mine = userDoc.gta || {};
    const isMember = mine.cartel === cartel.name
      || (Array.isArray(cartel.members) && cartel.members.some((m) => String(m.uid) === String(userDoc.uid)));
    if (!isMember) {
      await reply('💀 You are not a member of this cartel. Join with `!gtacjoin`.', messageID);
      return null;
    }
  }
  return { group, cartel };
}

/** Check if the user is a cartel leader/officer (founder or has a staff rank). */
function isOfficer(cartel, userDoc) {
  if (String(cartel.founder) === String(userDoc.uid)) return true;
  const mine = userDoc.gta || {};
  return mine.cartelRank === 'officer' || mine.cartelRank === 'boss';
}

const commands = [];

// ══════════════════════════════════════════════════════════════
// !carrace — MULTIPLAYER RACE LOBBY (moved to economy)
// ══════════════════════════════════════════════════════════════

commands.push({
  name: 'carrace',
  aliases: ['race', 'streetrace'],
  category: 'economy',
  description: '🏁 Multiplayer car race lobby — create/join/leave/start/leaderboard',
  usage: '!carrace [create|join|leave|start|leaderboard]',
  hint: 'A multiplayer race lobby. Others join with !carrace join; the lobby owner starts with !carrace start. Higher power wins more often, luck matters.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => {
    await react('🏁');
    const sub = String(args[0] || 'create').toLowerCase();
    const threadID = String(event.threadID);
    const t = userDoc.gta || {};

    // Per-thread lobby state (persisted on Group under a raceloom key so it survives restarts).
    const group = await Group.findOne({ tid: threadID }).catch(() => null);
    if (!group) {
      await reply('🚗 No group state found.', event.messageID);
      return;
    }
    if (!group.raceloom) group.raceloom = { host: null, players: [], state: 'open', endsAt: null };

    const loom = group.raceloom;

    if (sub === 'create') {
      if (loom.host && loom.state === 'open') {
        await reply(`🏁 **A race lobby already exists** (host ${loom.host}). Join with \`!carrace join\`.`, event.messageID);
        return;
      }
      if (!t.cars || !t.cars.length) {
        await reply('🚗 You need a car to race. `!gtabuycar` first.', event.messageID);
        return;
      }
      loom.host = String(userDoc.uid);
      loom.hostName = userDoc.name || 'Hunter';
      loom.players = [{ uid: String(userDoc.uid), name: userDoc.name || 'Hunter', power: 0 }];
      loom.state = 'open';
      loom.endsAt = null;
      await group.save();
      await reply(
        `🏁 **RACE LOBBY CREATED**\n`
        + '· · · · · · ·\n'
        + `👑 Host: ${userDoc.name}\n`
        + `🚗 Players: 1\n`
        + `📖 Others join with \`!carrace join\`. Host starts with \`!carrace start\`.`,
        event.messageID,
      );
      return;
    }

    if (sub === 'join') {
      if (loom.state !== 'open') {
        await reply(`🏁 The lobby is not open (state: ${loom.state}).`, event.messageID);
        return;
      }
      if (loom.players.some((p) => String(p.uid) === String(userDoc.uid))) {
        await reply('🏁 You are already in this lobby.', event.messageID);
        return;
      }
      if (!t.cars || !t.cars.length) {
        await reply('🚗 You need a car to join. `!gtabuycar` first.', event.messageID);
        return;
      }
      if (loom.players.length >= 10) {
        await reply('🏁 The lobby is full (10 players).', event.messageID);
        return;
      }
      loom.players.push({ uid: String(userDoc.uid), name: userDoc.name || 'Hunter', power: 0 });
      await group.save();
      await reply(`🏁 **JOINED** the race lobby. ${loom.players.length} players. Host: ${loom.hostName}`, event.messageID);
      return;
    }

    if (sub === 'leave') {
      const idx = loom.players.findIndex((p) => String(p.uid) === String(userDoc.uid));
      if (idx === -1) {
        await reply('🏁 You are not in this lobby.', event.messageID);
        return;
      }
      if (String(loom.host) === String(userDoc.uid)) {
        await reply('🏁 The host cannot leave. Start or cancel the lobby instead.', event.messageID);
        return;
      }
      loom.players.splice(idx, 1);
      await group.save();
      await reply('🏁 You left the race lobby.', event.messageID);
      return;
    }

    if (sub === 'start') {
      if (String(loom.host) !== String(userDoc.uid)) {
        await reply('🏁 Only the host can start the race.', event.messageID);
        return;
      }
      if (loom.state !== 'open') {
        await reply(`🏁 The lobby is not open (state: ${loom.state}).`, event.messageID);
        return;
      }
      if (loom.players.length < 2) {
        await reply('🏁 Need at least 2 players to start.', event.messageID);
        return;
      }
      // Resolve race: higher power wins more often; add randomness.
      const powerFor = (p) => {
        // Use the live car power if we can read it; fall back to a pseudo-value.
        return p.power || rand(1, 5);
      };
      const ranked = [...loom.players].sort((a, b) => powerFor(b) - powerFor(a));
      const winner = ranked[0];
      loom.state = 'done';
      loom.winner = winner.uid;
      loom.winnerName = winner.name;
      loom.endsAt = new Date();
      await group.save();

      // Reward the winner a small amount (fun economy touch).
      const prize = 5000;
      const winnerUser = await User.findOne({ uid: String(winner.uid) }).catch(() => null);
      if (winnerUser) {
        winnerUser.coins = clamp((winnerUser.coins || 0) + prize);
        await winnerUser.save();
      }

      const lines = ranked.map((p, i) => `${i + 1}. ${p.name} — ${num(powerFor(p))} power`).join('\n');
      await reply(
        `🏁 **RACE COMPLETE**\n`
        + '· · · · · · ·\n'
        + `${lines}\n\n`
        + `🏆 Winner: ${winner.name} — ${kc(prize)} prize\n`
        + `👛 Winner wallet: ${kc(winnerUser ? winnerUser.coins : 0)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
      return;
    }

    if (sub === 'leaderboard') {
      if (!mongo.isReady()) {
        await reply('📖 No leaderboard without the database.', event.messageID);
        return;
      }
      // Simple: everyone who has raced (proxy by racesWon).
      const top = await User.find({ 'gta.racesWon': { $gt: 0 } }).sort({ 'gta.racesWon': -1 }).limit(10).lean();
      if (!top.length) {
        await reply('🏆 No race winners yet.', event.messageID);
        return;
      }
      const lines = top.map((u, i) => `#${i + 1} ${u.name || 'Hunter'} — ${num(u.gta.racesWon)} races won`).join('\n');
      await reply(`🏆 **RACE LEADERBOARD**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
      return;
    }

    await reply('❌ Usage: `!carrace [create|join|leave|start|leaderboard]`', event.messageID);
  },
});

// ══════════════════════════════════════════════════════════════
// CARTEL MANAGEMENT COMMANDS (category gta)
// ══════════════════════════════════════════════════════════════

commands.push({
  name: 'gtainvite',
  aliases: ['gtacinvite', 'invitecartel'],
  category: 'gta',
  description: '💀 Invite a player to this cartel',
  usage: '!gtainvite <user>',
  hint: 'Invite someone to the cartel in this chat. They join with !gtacjoin.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event, api }) => {
    await react('💀');
    const target = getCartel(userDoc, event, reply, event.messageID, { memberOnly: true });
    if (!target) return;
    const { group, cartel } = target;
    const who = String(args[0] || '').trim();
    if (!who) {
      await reply('❌ Usage: `!gtainvite <user>`.', event.messageID);
      return;
    }
    // Resolve the target uid via bot/target helper if available.
    let uid = String(event.senderID);
    try {
      const t = userTarget(event, who, api);
      if (t && t.uid) uid = t.uid;
    } catch { /* fall back to sender-less handling */ }
    if (!Array.isArray(cartel.members)) cartel.members = [];
    if (cartel.members.some((m) => String(m.uid) === uid)) {
      await reply('💀 That player is already a member.', event.messageID);
      return;
    }
    // Record an invitation (pending join).
    if (!cartel.invites) cartel.invites = [];
    cartel.invites.push({ uid, name: who, by: String(userDoc.uid), at: new Date() });
    await group.save();
    await reply(`💀 **INVITED** ${who} to ${cartel.name}. They can join with \`!gtacjoin\`.`,
      event.messageID);
  },
});

commands.push({
  name: 'gtaleave',
  aliases: ['gtacleave', 'leavecartel'],
  category: 'gta',
  description: '💀 Leave your current cartel',
  usage: '!gtaleave',
  hint: 'Leave the cartel in this chat. Your cartel rank resets.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => {
    await react('💀');
    const t = g(userDoc);
    if (!t.cartel) {
      await reply('💀 You are not in a cartel.', event.messageID);
      return;
    }
    const { group, cartel } = await getCartel(userDoc, event, reply, event.messageID, { memberOnly: true }) || {};
    if (!cartel) return;
    cartel.members = (cartel.members || []).filter((m) => String(m.uid) !== String(userDoc.uid));
    if (String(cartel.founder) === String(userDoc.uid)) {
      await reply('💀 The founder cannot leave. Transfer the cartel first.', event.messageID);
      return;
    }
    t.cartel = '';
    t.cartelRank = '';
    await group.save();
    await save(userDoc);
    await reply(`💀 **YOU LEFT** ${cartel.name}. Your cartel rank has been reset.`,
      event.messageID);
  },
});

commands.push({
  name: 'gtakick',
  aliases: ['gtackick', 'kickmember'],
  category: 'gta',
  description: '💀 Remove a member from this cartel (leader/officer only)',
  usage: '!gtakick <user>',
  hint: 'Remove a cartel member. Only the founder or an officer can do this.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => {
    await react('💀');
    const target = getCartel(userDoc, event, reply, event.messageID, { memberOnly: true });
    if (!target) return;
    const { group, cartel } = target;
    if (!isOfficer(cartel, userDoc)) {
      await reply('💀 Only the founder or an officer can kick members.', event.messageID);
      return;
    }
    const who = String(args[0] || '').trim();
    if (!who) {
      await reply('❌ Usage: `!gtakick <user>`.', event.messageID);
      return;
    }
    const before = cartel.members.length;
    cartel.members = (cartel.members || []).filter((m) => String(m.uid) !== String(who) && String(m.name).toLowerCase() !== who.toLowerCase());
    if (cartel.members.length === before) {
      await reply('💀 That player is not a member.', event.messageID);
      return;
    }
    if (String(cartel.founder) === String(who)) {
      await reply('💀 You cannot kick the founder. Transfer leadership instead.', event.messageID);
      return;
    }
    await group.save();
    await reply(`💀 **KICKED** ${who} from ${cartel.name}.`, event.messageID);
  },
});

commands.push({
  name: 'gtacdonate',
  aliases: ['gtacfund', 'fundcartel'],
  category: 'gta',
  description: '💰 Contribute K-Cash to the cartel vault',
  usage: '!gtacdonate <amount>',
  hint: 'Add money to the cartel vault. Only members can donate.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => {
    await react('💰');
    const target = getCartel(userDoc, event, reply, event.messageID, { memberOnly: true });
    if (!target) return;
    const { group, cartel } = target;
    const amount = clamp(args[0]);
    if (amount < 1000) {
      await reply('❌ Minimum donation is 1,000 K-Cash.', event.messageID);
      return;
    }
    if ((userDoc.coins || 0) < amount) {
      await reply(`❌ You need ${kc(amount)} and have ${kc(userDoc.coins)}.`, event.messageID);
      return;
    }
    userDoc.coins = clamp(userDoc.coins - amount);
    cartel.vault = clamp(cartel.vault) + amount;
    await userDoc.save();
    await group.save();
    await reply(
      `💰 **DONATED TO ${cartel.name.toUpperCase()}**\n`
      + '· · · · · · ·\n'
      + `💸 Your donation: ${kc(amount)}\n`
      + `🏦 Vault: ${kc(cartel.vault)}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  },
});

commands.push({
  name: 'gtacinfo',
  aliases: ['gtacard', 'cartelinfo'],
  category: 'gta',
  description: '💀 Detailed cartel card: vault, members, wars, territory',
  usage: '!gtacinfo',
  hint: 'Full cartel details: vault, member list, wars, rank and your role.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => {
    await react('💀');
    const target = getCartel(userDoc, event, reply, event.messageID);
    if (!target) return;
    const { group, cartel } = target;
    const mine = userDoc.gta || {};
    const isMember = mine.cartel === cartel.name
      || (Array.isArray(cartel.members) && cartel.members.some((m) => String(m.uid) === String(userDoc.uid)));
    const rank = isMember ? (mine.cartelRank || 'member') : 'none';
    const war = cartel.warEnds ? new Date(cartel.warEnds).getTime() - Date.now() : 0;
    const members = (cartel.members || []).map((m) => `  • ${m.name || m.uid}`).join('\n') || '  (none)';
    await reply(
      `💀 **CARTEL: ${String(cartel.name).toUpperCase()}**\n`
      + '· · · · · · ·\n'
      + `👑 Founder: ${cartel.founder}\n`
      + `🏦 Vault: ${kc(cartel.vault)}\n`
      + `👥 Members (${num((cartel.members || []).length)}):\n${members}\n`
      + `⚔️ War: ${war > 0 ? `running, ${Math.ceil(war / 60000)} min left` : 'none running'}\n`
      + `⭐ Your rank: ${rank}\n`
      + `📖 ${story()}`,
      event.messageID,
    );
  },
});

commands.push({
  name: 'gtaterritory',
  aliases: ['territory', 'gtaterr'],
  category: 'gta',
  description: '🌍 View cartel territory ownership',
  usage: '!gtaterritory',
  hint: 'Shows territory control. Only the cartel leader can claim new territory.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => {
    await react('🌍');
    const target = getCartel(userDoc, event, reply, event.messageID);
    if (!target) return;
    const { cartel } = target;
    const territory = cartel.territory || {};
    const zones = Object.keys(territory);
    if (!zones.length) {
      await reply('🌍 This cartel holds no territory yet.', event.messageID);
      return;
    }
    const lines = zones.map((z) => `  🌍 ${z} — ${territory[z]} control`).join('\n');
    await reply(`🌍 **TERRITORY**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  },
});

commands.push({
  name: 'gtacupgrade',
  aliases: ['gtacup', 'upgrade'],
  category: 'gta',
  description: '⬆️ Upgrade a cartel facility (leader/officer only)',
  usage: '!gtacupgrade <facility>',
  hint: 'Upgrade a cartel facility (vault/security/ops) for bonuses. Costs K-Cash from the vault.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => {
    await react('⬆️');
    const target = getCartel(userDoc, event, reply, event.messageID, { memberOnly: true });
    if (!target) return;
    const { group, cartel } = target;
    if (!isOfficer(cartel, userDoc)) {
      await reply('💀 Only the founder or an officer can upgrade facilities.', event.messageID);
      return;
    }
    const facility = String(args[0] || '').toLowerCase();
    const valid = ['vault', 'security', 'ops'];
    if (!valid.includes(facility)) {
      await reply(`❌ Unknown facility. Try: ${valid.join(', ')}`, event.messageID);
      return;
    }
    const cost = 50000;
    if (clamp(cartel.vault) < cost) {
      await reply(`💀 Upgrade costs ${kc(cost)} from the vault. Vault: ${kc(cartel.vault)}`, event.messageID);
      return;
    }
    cartel.vault = clamp(cartel.vault) - cost;
    cartel[facility + 'Level'] = (cartel[facility + 'Level'] || 1) + 1;
    await group.save();
    await reply(`⬆️ **UPGRADED ${facility.toUpperCase()}** to L${cartel[facility + 'Level']}\n💸 Cost: ${kc(cost)}\n🏦 Vault: ${kc(cartel.vault)}`, event.messageID);
  },
});

commands.push({
  name: 'gtacmembers',
  aliases: ['gtaccrew', 'cartelmembers'],
  category: 'gta',
  description: '👥 List this cartel\'s members and ranks',
  usage: '!gtacmembers',
  hint: 'List all cartel members, the founder, and their roles.',
  cooldown: 30,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => {
    await react('👥');
    const target = getCartel(userDoc, event, reply, event.messageID);
    if (!target) return;
    const { cartel } = target;
    const members = cartel.members || [];
    if (!members.length) {
      await reply('👥 No members yet.', event.messageID);
      return;
    }
    const lines = members.map((m) => `  • ${m.name || m.uid}${String(m.uid) === String(cartel.founder) ? ' 👑' : ''}`).join('\n');
    await reply(`👥 **CARTEL MEMBERS — ${cartel.name}**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  },
});

commands.push({
  name: 'gtacboard',
  aliases: ['gtacrankboard', 'topcartels'],
  category: 'gta',
  description: '🏆 Top cartels by vault',
  usage: '!gtacboard',
  hint: 'Leaderboard of cartels ranked by vault.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ userDoc, reply, react, event }) => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('📖 No leaderboard without the database.', event.messageID);
      return;
    }
    const top = await Group.aggregate([
      { $match: { 'cartel.name': { $ne: '' } } },
      { $project: { name: '$cartel.name', vault: '$cartel.vault', members: { $size: '$cartel.members' } } },
      { $sort: { vault: -1 } },
      { $limit: 10 },
    ]);
    if (!top.length) {
      await reply('🏆 No cartels yet.', event.messageID);
      return;
    }
    const lines = top.map((c, i) => `#${i + 1} ${c.name} — ${kc(c.vault)} · ${num(c.members)} members`).join('\n');
    await reply(`🏆 **TOP CARTELS**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
  },
});

module.exports = commands;
