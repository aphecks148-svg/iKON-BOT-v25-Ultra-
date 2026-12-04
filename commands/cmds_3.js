'use strict';

/**
 * MODULE 3 — iKON HUNTER ACADEMY (52 commands)
 *
 * iKON City is now a hunter academy. Levels come from chatting, quests and
 * battles. Coins are K-Cash and match the boosted economy from module 2.
 * Prestige is the endgame: rebirth at level 10+ for a permanent +10% income.
 * Kingdoms live here too: a crew with a treasury, a monarch and a war
 * standing — the RPG progression system, in one module with the hunter.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 * `reply` and `react` are already bound to the current thread, so a command
 * never calls api.sendMessage directly.
 *
 * Every handler is async and internally wrapped in try/catch so a failure is
 * reported to the user instead of escaping into the engine.
 */

const User = require('../models/User');
const Inventory = require('../models/Inventory');
const mongo = require('../bot/mongo');
const canvasKit = require('../bot/canvas');
const { fmt } = require('../bot/helpers');
const cards = require('../bot/cards');
const cache = require('../bot/cache');
const realProfile = require('../bot/profile');
const userTarget = require('../bot/target');
const Group = require('../models/Group');
const dex = require('../bot/pokemon');
const pokemonSpawn = require('../bot/pokemonSpawn');
const toggles = require('../bot/toggles');
const Kingdom = require('../models/Kingdom');
const Economy = require('../models/Economy');
const War = require('../models/War');

const CASH = 'K-Cash';

/** Send a canvas card with a plain-text fallback, using a per-command accent. */
async function sendCard(reply, event, api, userDoc, { title, emoji = '', body = '', footer = '', accent = canvasKit.theme.gold }) {
  try {
    const card = await cards.textCard({
      title, emoji, subtitle: '', body, footer,
      user: userDoc, api, accent,
    });
    if (card) {
      await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
      return;
    }
  } catch { /* fall through to text */ }
  const lines = [title, '', body, '', footer].filter(Boolean);
  await reply(lines.join('\n'), event.messageID);
}

/** Add coins without counting it as a win (no bet was at risk). */
async function credit(userDoc, amount, action, metadata = {}) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  if (mongo.isReady()) {
    try {
      await new Economy({ uid: userDoc.uid, action, amount, balanceAfter: userDoc.coins, metadata }).save();
    } catch { /* auditing is best effort */ }
  }
  return userDoc.coins;
}

/** Take coins as a wager before a result is known. Returns { ok, reason? }. */
async function wager(userDoc, amount, action) {
  amount = clamp(amount);
  if ((userDoc.coins || 0) < amount) {
    return { ok: false, reason: `💸 You need ${kc(amount)} and have ${kc(userDoc.coins)}.` };
  }
  userDoc.coins = clamp(userDoc.coins - amount);
  await save(userDoc);
  if (mongo.isReady()) {
    try {
      await new Economy({ uid: userDoc.uid, action, amount: -amount, balanceAfter: userDoc.coins }).save();
    } catch { /* auditing is best effort */ }
  }
  return { ok: true };
}

/** Pay a winner. Returns the new wallet. */
async function payout(userDoc, amount, action, metadata = {}) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  const rec = rpg(userDoc);
  rec.stats.wins = clamp(rec.stats.wins) + 1;
  rec.stats.streak = clamp(rec.stats.streak) + 1;
  await save(userDoc);
  if (mongo.isReady()) {
    try {
      await new Economy({ uid: userDoc.uid, action, amount, balanceAfter: userDoc.coins, metadata }).save();
    } catch { /* auditing is best effort */ }
  }
  return userDoc.coins;
}

/** Record a loss. The coins were already taken by wager(). */
async function recordLoss(userDoc, action, amount = 0) {
  const rec = rpg(userDoc);
  rec.stats.losses = clamp(rec.stats.losses) + 1;
  rec.stats.streak = 0;
  await save(userDoc);
  if (mongo.isReady()) {
    try {
      await new Economy({ uid: userDoc.uid, action, amount: 0, balanceAfter: userDoc.coins, metadata: { lost: true, amount } }).save();
    } catch { /* auditing is best effort */ }
  }
}

// ───────────────────────────────────────────────────────────
// XP CURVE — level N needs N * 100 XP, so level 10 wants 1000
// ───────────────────────────────────────────────────────────
const xpNeeded = (level) => Math.max(1, level) * 100;

/**
 * XP still owed for the next level.
 *
 * The remaining amount, never the whole bar. `!xp` used to print the full
 * `xpNeeded(level)` as "need to rank up", so a hunter halfway to level 5 was
 * told they needed the entire level again — double what was left, and the one
 * number on the card that is actionable.
 */
const xpToNext = (level, xp) => Math.max(0, xpNeeded(level) - clamp(xp));

/**
 * Every XP point this hunter has earned, ever.
 *
 * Spending XP on levels destroys it, so "banked XP" alone goes *down* on a level
 * up: a hunter at level 5 holding 200 XP looks like a beginner next to someone
 * at level 4 holding 350, and `!topxp` duly ranked the beginner first. Lifetime
 * is what the leaderboard and the card both mean by "how much XP".
 *
 * The curve is `xpNeeded(L) = L * 100`, so the points already spent reaching
 * `level` are the sum of 100+200+…+100*(level-1), which is `50 * L * (L-1)`.
 * The old figure was `xpNeeded(level) * (level - 1)` — a rectangle where the
 * curve is a triangle — so every hunter past level 1 was credited with roughly
 * twice the XP they had actually earned.
 *
 * @param {{level?:number,xp?:number}} userDoc
 * @returns {number}
 */
function lifetimeXp(userDoc) {
  const level = Math.max(1, Number(userDoc && userDoc.level) || 1);
  return Math.round(50 * level * (level - 1) + clamp(userDoc && userDoc.xp));
}

/**
 * The academy rank for a level: the highest title the ladder has handed out.
 *
 * TITLES is the rank ladder and `grantXp` awards its entries as levels are
 * crossed, so "what rank is this hunter" and "what is the next title" are both
 * questions about this one ascending list, asked from opposite ends.
 *
 * @param {{level?:number}} userDoc
 * @returns {{level:number,title:string}} the rung reached, or Rookie at level 1
 */
function academyRank(userDoc) {
  const level = Math.max(1, Number(userDoc && userDoc.level) || 1);
  let reached = { level: 1, title: 'Rookie' };
  for (const t of TITLES) {
    if (level >= t.level) reached = t;
    else break;
  }
  return reached;
}

/**
 * A progress bar for a percentage.
 *
 * Twenty cells, matching the one `!level` drew. The glyphs are data and are the
 * only heavy characters allowed in a reply.
 *
 * @param {number} pct 0-100
 * @param {number} [cells]
 * @returns {string}
 */
function progressBar(pct, cells = 20) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((p / 100) * cells);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, cells - filled))}`;
}

// ───────────────────────────────────────────────────────────
// CLASSES — each grants a passive bonus used by battle/adventure
// ───────────────────────────────────────────────────────────
const CLASSES = {
  warrior: {
    emoji: '⚔️', name: 'Warrior', bonus: '+10% battle win chance',
    blurb: 'Hits first, apologises never.',
  },
  mage: {
    emoji: '🔮', name: 'Mage', bonus: '+25% XP from all sources',
    blurb: 'Burns the academy library for practice.',
  },
  archer: {
    emoji: '🏹', name: 'Archer', bonus: '+15% coin rewards',
    blurb: 'Shoots from very far away, for legal reasons.',
  },
  assassin: {
    emoji: '🗡️', name: 'Assassin', bonus: '+20% duel and rob winnings',
    blurb: 'Was never at the crime. Allegedly.',
  },
};

// ───────────────────────────────────────────────────────────
// SKILLS — learned with !learn for 5,000 K-Cash
// ───────────────────────────────────────────────────────────
const SKILLS = {
  powerstrike: { emoji: '💥', name: 'Power Strike', cost: 5000, effect: '+10% battle win chance' },
  luckycharm: { emoji: '🍀', name: 'Lucky Charm', cost: 5000, effect: '+10% coin rewards' },
  ironwill: { emoji: '🛡️', name: 'Iron Will', cost: 5000, effect: 'Halve battle losses' },
  swiftfoot: { emoji: '💨', name: 'Swift Foot', cost: 5000, effect: '+1 max stamina' },
};

// ───────────────────────────────────────────────────────────
// MONSTERS — level 1 slimes all the way up to level 55 dragons
// ───────────────────────────────────────────────────────────
const MONSTERS = [
  // Twenty, by level. Ordered low to high, because the boss fallback picks the
  // hardest thing in here — an unsorted list would send a level 3 hunter to
  // fight the iKON Dragon.
  { name: 'Street Slime', emoji: '🟢', level: 1, coin: [200, 400] },
  { name: 'Pigeon Golem', emoji: '🐦', level: 2, coin: [240, 480] },
  { name: 'Sewer Rat King', emoji: '🐀', level: 4, coin: [300, 600] },
  { name: 'Dumpster Bear', emoji: '🐻', level: 6, coin: [360, 720] },
  { name: 'Factory Wraith', emoji: '👻', level: 8, coin: [440, 880] },
  { name: 'Forklift Golem', emoji: '🚜', level: 10, coin: [520, 1040] },
  { name: 'Vault Warden', emoji: '🗝️', level: 12, coin: [620, 1240] },
  { name: 'Tarmac Basilisk', emoji: '🦈', level: 14, coin: [700, 1400] },
  { name: 'Neon Hydra', emoji: '🐍', level: 17, coin: [820, 1640] },
  { name: 'Casino Baron', emoji: '🎩', level: 20, coin: [940, 1880] },
  { name: 'Klerk Colossus', emoji: '🗿', level: 23, coin: [1060, 2120] },
  { name: 'Freighter Chimera', emoji: '🦩', level: 26, coin: [1180, 2360] },
  { name: 'Interest Golem', emoji: '💸', level: 29, coin: [1300, 2600] },
  { name: 'Skyline Behemoth', emoji: '🌍', level: 32, coin: [1420, 2840] },
  { name: 'Klerk Ascendant', emoji: '🗿', level: 35, coin: [1560, 3120] },
  { name: 'Blacksite Leviathan', emoji: '🐏', level: 38, coin: [1700, 3400] },
  { name: 'Debt Reaper', emoji: '🔫', level: 42, coin: [1850, 3700] },
  { name: 'Neon Sovereign', emoji: '👑', level: 46, coin: [2000, 4000] },
  { name: 'iKON Wyrm', emoji: '🐉', level: 50, coin: [2600, 5200] },
  { name: 'iKON Dragon', emoji: '🐉', level: 55, coin: [3400, 6800] },
];

// ───────────────────────────────────────────────────────────
// TITLES — unlocked automatically at level milestones
// ───────────────────────────────────────────────────────────
const TITLES = [
  // Twenty milestones, ascending. Level unlocks these automatically in grantXp,
  // and `!titles` draws them in this order, so a new rung goes at the bottom.
  { level: 2, title: 'New Face' },
  { level: 3, title: 'Busker' },
  { level: 5, title: 'Slayer' },
  { level: 7, title: 'Errand Runner' },
  { level: 10, title: 'Veteran' },
  { level: 13, title: 'Fixer' },
  { level: 16, title: 'Operator' },
  { level: 20, title: 'Champion' },
  { level: 24, title: 'Enforcer' },
  { level: 28, title: 'Kingpin' },
  { level: 32, title: 'Shadow Broker' },
  { level: 36, title: 'Cartel Elder' },
  { level: 40, title: 'Warlord' },
  { level: 44, title: 'Red Hand' },
  { level: 48, title: 'Leviathan' },
  { level: 55, title: 'Legend' },
  { level: 62, title: 'Sovereign' },
  { level: 70, title: 'Immortal' },
  { level: 80, title: 'Deity' },
  { level: 100, title: 'God' },
];

// ───────────────────────────────────────────────────────────
// helpers
// ───────────────────────────────────────────────────────────

/** Run a handler with a user-facing safety net. */
async function guard(reply, messageID, label, fn) {
  try {
    await fn();
  } catch (err) {
    await reply(`⚠️ \`${label}\` failed: ${err.message}`, messageID);
  }
}

/** Inclusive random integer. */
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

/** Small story line so replies feel like a city, not a spreadsheet. */
const story = () => pick([
  'The academy courtyard clock chimes a half hour late.',
  'Training dummies are stacked like firewood by the east wall.',
  'A first-year runs past holding a broken shield.',
  'Instructor Klerk watches from the balcony with a clipboard.',
  'Chalk dust hangs in the training hall light.',
  'Somewhere the kitchens are burning something again.',
  'The noticeboard has a fresh bounty notice pinned crooked.',
  'Bells from the vault district ring without warning.',
]);

/** Persist a profile, tolerating the in-memory (DB offline) profile. */
async function save(userDoc) {
  if (!userDoc || userDoc.transient) return;
  try {
    await userDoc.save();
  } catch { /* the numbers stay visible in the reply either way */ }
}

/** Numeric stat counters, so a missing field backfills to 0 instead of NaN. */
const STAT_FIELDS = [
  'battles', 'wins', 'losses', 'quests', 'bosses',
  'heals', 'duelsWon', 'duelsLost', 'monstersSlain', 'streak',
  'workCount', 'raceWins', 'fishCount',
];

const QUEST_OBJECTIVES = [
    { type: 'work', label: 'Work 10 times', stat: 'workCount', target: 10 },
    { type: 'fish', label: 'Fish 5 times', stat: 'fishCount', target: 5 },
    { type: 'race', label: 'Win 3 car races', stat: 'raceWins', target: 3 },
    { type: 'battle', label: 'Fight 5 battles', stat: 'battles', target: 5 },
    { type: 'win', label: 'Win 3 battles', stat: 'wins', target: 3 },
  ];
  function questProgress(data) {
    if (!data.quest || !data.quest.type) return null;
    const obj = QUEST_OBJECTIVES.find((o) => o.type === data.quest.type);
    if (!obj) return null;
    const cur = Number(data.stats[obj.stat]) || 0;
    const prog = cur - (Number(data.quest.baseline) || 0);
    return { obj, prog, target: obj.target, done: prog >= obj.target };
  }
  function assignQuest(data) {
    const obj = pick(QUEST_OBJECTIVES);
    data.quest = { type: obj.type, baseline: Number(data.stats[obj.stat]) || 0, startedAt: new Date() };
    return obj;
  }

/** Access the rpg subdocument, creating defaults when it is missing. */
function rpg(userDoc) {
  if (!userDoc.rpg) userDoc.rpg = {};
  if (!userDoc.rpg.stats || typeof userDoc.rpg.stats !== 'object') userDoc.rpg.stats = {};
  // Backfill per field: docs created before the rpg schema landed can carry a
  // partial stats object, and `undefined + 1` would poison the record with NaN.
  for (const field of STAT_FIELDS) {
    if (!Number.isFinite(Number(userDoc.rpg.stats[field]))) userDoc.rpg.stats[field] = 0;
  }
  if (!Array.isArray(userDoc.rpg.skills)) userDoc.rpg.skills = [];
  if (!Array.isArray(userDoc.rpg.titles)) userDoc.rpg.titles = [];
  if (!userDoc.rpg.equipped) userDoc.rpg.equipped = {};
  if (!Number.isFinite(Number(userDoc.rpg.stamina))) userDoc.rpg.stamina = 10;
  else userDoc.rpg.stamina = clamp(userDoc.rpg.stamina);
  if (!userDoc.rpg.quest) userDoc.rpg.quest = null;
  return userDoc.rpg;
}

/** The class bonus helpers all read from here, so effects stay in one place. */
function hasSkill(userDoc, id) {
  return rpg(userDoc).skills.includes(id);
}
function hasEquipped(userDoc, itemId) {
  return Boolean(rpg(userDoc).equipped && rpg(userDoc).equipped.get
    ? rpg(userDoc).equipped.get(itemId)
    : rpg(userDoc).equipped[itemId]);
}

/** Permanent prestige income bonus: +10% per rebirth. */
const prestigeBonus = (userDoc) => 1 + clamp(userDoc.prestige) * 0.1;

/** Coin reward with class, skill and prestige multipliers applied. */
function coinReward(userDoc, base) {
  let mult = prestigeBonus(userDoc);
  const c = rpg(userDoc).className;
  if (c === 'archer') mult += 0.15;
  if (hasSkill(userDoc, 'luckycharm')) mult += 0.1;
  return Math.floor(base * mult);
}

/** XP reward with class and skill multipliers applied. */
function xpReward(userDoc, base) {
  let mult = 1;
  if (rpg(userDoc).className === 'mage') mult += 0.25;
  return Math.floor(base * mult);
}

/**
 * Grant XP and roll every level the hunter just earned.
 * Titles are granted on the way past their milestone.
 * @returns {{levels:number, newTitles:string[]}}
 */
async function grantXp(userDoc, amount) {
  const gained = clamp(amount);
  userDoc.xp = clamp((userDoc.xp || 0) + gained);

  const newTitles = [];
  let levels = 0;
  // XP curve grows, so a huge quest can cross several levels at once.
  for (let guard = 0; guard < 200; guard += 1) {
    const needed = xpNeeded(userDoc.level || 1);
    if (userDoc.xp < needed) break;
    userDoc.xp -= needed;
    userDoc.level = clamp((userDoc.level || 1) + 1);
    levels += 1;
    for (const t of TITLES) {
      if ((userDoc.level || 1) >= t.level && !rpg(userDoc).titles.includes(t.title)) {
        rpg(userDoc).titles.push(t.title);
        newTitles.push(t.title);
      }
    }
  }
  return { levels, newTitles };
}

/** Battle win chance: 60% base, nudged by class, gear and skills. */
function winChance(userDoc) {
  let chance = 0.6;
  if (rpg(userDoc).className === 'warrior') chance += 0.1;
  if (hasSkill(userDoc, 'powerstrike')) chance += 0.1;
  if (hasEquipped(userDoc, 'sword')) chance += 0.08;
  if (hasEquipped(userDoc, 'shield')) chance += 0.04;
  return Math.min(0.9, chance);
}

/** Loss penalty, halved by Iron Will and reduced by a defend stance. */
function lossPenalty(userDoc, base) {
  let amount = base;
  if (hasSkill(userDoc, 'ironwill')) amount /= 2;
  const stance = rpg(userDoc).defending;
  if (stance && Date.now() - new Date(stance).getTime() < 30 * 60 * 1000) amount /= 2;
  return Math.max(0, Math.floor(amount));
}

/** Stamina regenerates one point every 10 minutes, up to the cap. */
function refreshStamina(userDoc) {
  const data = rpg(userDoc);
  const last = data.lastStamina ? new Date(data.lastStamina).getTime() : 0;
  if (!last) {
    data.lastStamina = new Date();
    return;
  }
  const gained = Math.floor((Date.now() - last) / (10 * 60 * 1000));
  if (gained <= 0) return;
  const cap = hasSkill(userDoc, 'swiftfoot') ? 11 : 10;
  const before = data.stamina;
  data.stamina = Math.min(cap, before + gained);
  if (data.stamina !== before) data.lastStamina = new Date();
}

/** Milliseconds until a claim timer frees up (0 when ready). */
function claimLeft(userDoc, field, periodMs) {
  const last = userDoc.timers && userDoc.timers[field] ? new Date(userDoc.timers[field]).getTime() : 0;
  if (!last) return 0;
  return Math.max(0, last + periodMs - Date.now());
}

/** Load (or create in memory) an inventory document. */
async function getInv(uid) {
  if (!mongo.isReady()) return { uid, items: [], save: async () => {} };
  try {
    let inv = await Inventory.findOne({ uid });
    if (!inv) inv = await Inventory.create({ uid, items: [] });
    return inv;
  } catch {
    return { uid, items: [], save: async () => {} };
  }
}

/** Remove up to `qty` of an item. @returns {number} how many were removed */
async function removeItem(inv, itemId, qty) {
  const stack = (inv.items || []).find((i) => i.itemId === itemId);
  if (!stack) return 0;
  const taken = Math.min(stack.qty, qty);
  stack.qty -= taken;
  if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
  await inv.save();
  return taken;
}

/** Resolve a tag, a typed name, or a bare id to a User document.
 *
 * The thread knows who is actually in this chat and what they are really
 * called, which is why this lives in bot/target.js: it is the only place that
 * can turn "@Alice" into a uid. See that file for the whole order of attempts.
 */
async function resolveTarget(ref, event, api) {
  return userTarget.userDoc(ref, event, api);
}

/** Resolve a target or explain how to tag someone. */
async function targetOr(reply, messageID, ref, event, label, api) {
  if (!ref) {
    await reply(`❌ Usage: \`!${label} <user>\` — tag a hunter or use their ID.`, messageID);
    return null;
  }
  const target = await resolveTarget(ref, event, api);
  if (!target) {
    await reply(`❌ No hunter found for \`${ref}\`.`, messageID);
    return null;
  }
  return target;
}

/**
 * The name to print on somebody's own card.
 *
 * getUserInfo first, because it is the only thing that knows what this person is
 * actually called today. Whatever it returns is checked against the placeholder
 * list, because ws3-fca answers "Facebook User" when it cannot resolve a profile
 * — and an honest short id beats a fake name on your own ID card.
 *
 * Never throws and never returns empty: a failed lookup falls back to the stored
 * name, then to a short id. There is no branch in here that can produce nothing,
 * which is what makes "could not load" unnecessary rather than merely unlikely.
 *
 * @param {object} userDoc the profile the engine already resolved
 * @param {string} uid whose name to look up
 * @param {object} api ws3-fca client
 * @returns {Promise<string>}
 */
async function realNameOf(userDoc, uid, api) {
  const fallback = (userDoc && userDoc.name && !realProfile.isPlaceholderName(userDoc.name))
    ? userDoc.name
    : `Hunter ${String((userDoc && userDoc.uid) || uid || '').slice(-4)}`;

  // Through the profile module, not straight to Facebook.
  //
  // This used to call api.getUserInfo directly, which is the one thing
  // bot/cache.js was written to stop: every command that looked a name up on
  // its own made Facebook answer the same question again, and Facebook flags
  // rapid per-user lookups as scraping. The profile module caches the answer
  // for ten minutes, so `!profile` now asks Facebook once per person per ten
  // minutes instead of three times per call — twice for the name and once
  // more for the picture.
  try {
    const live = await realProfile.fetchRealName(uid || (userDoc && userDoc.uid), api);
    if (!live || realProfile.isPlaceholderName(live)) return fallback;
    return String(live).trim();
  } catch {
    return fallback; // Facebook is having a moment; the card still prints
  }
}

/** Standard "you levelled up" tail shared by XP commands. */
async function xpTail(userDoc, gained, levels, newTitles) {
  const lines = [`✨ +${num(gained)} XP (${num(userDoc.xp)}/${num(xpNeeded(userDoc.level || 1))} to Lv ${(userDoc.level || 1) + 1})`];
  if (levels > 0) lines.push(`🎉 **LEVEL UP!** Now Level ${userDoc.level}`);
  newTitles.forEach((t) => lines.push(`🏷️ Title unlocked: **${t}**`));
  return lines;
}

// ───────────────────────────────────────────────────────────
// WILD POKEMON — helpers
// ───────────────────────────────────────────────────────────

/**
 * This chat's Group document, or null.
 *
 * Pokemon are a group feature, so there is nothing to do in a DM and the
 * commands say so rather than silently doing nothing.
 */
async function pokeGroup(event) {
  if (!mongo.isReady() || !event || !event.isGroup || !event.threadID) return null;
  const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
  if (group && !group.pokemon) {
    // Backfilled with the same defaults the schema states, not with `{}`. A
    // document written before wild Pokemon existed read as OFF here while the
    // scheduler read it as ON, so `!pokemon` reported a setting that had never
    // been turned down and sent the admin off to fix the wrong thing.
    group.pokemon = {
      enabled: true,
      intervalMs: dex.DEFAULT_INTERVAL_MS,
      lastSpawnAt: null,
      lastAttemptAt: null,
      current: {
        id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '',
      },
    };
  }
  return group;
}

/** Persist a group document, tolerating an in-memory one (DB offline). */
async function pokeSave(group) {
  if (!group || group.transient) return;
  try {
    await group.save();
  } catch { /* the reply below still tells the operator what happened */ }
}

/** "on" / "off" / null — null when the argument is neither. */
function onOff(args) {
  const raw = String((args && args[0]) || '').toLowerCase().trim();
  if (raw === 'on' || raw === 'enable' || raw === 'start') return true;
  if (raw === 'off' || raw === 'disable' || raw === 'stop') return false;
  return null;
}

const yesNo = (b) => (b ? 'ON' : 'OFF');

/** What is on the table right now, as one line. */
function currentLine(group) {
  const cur = group.pokemon && group.pokemon.current;
  if (!cur || !cur.messageID) return 'Nothing is out there right now.';
  const p = dex.byId(cur.id);
  if (!p) return 'Something is out there. Its name will not load.';
  if (cur.caughtBy) return `${p.name} was caught. Waiting for the next one.`;
  if (cur.expiresAt && new Date(cur.expiresAt).getTime() < Date.now()) return `${p.name} got away. A new one is due soon.`;
  const left = Math.max(0, new Date(cur.expiresAt || Date.now()).getTime() - Date.now());
  return `**${p.name}** is out there — ${Math.ceil(left / 60000)} min left to reply with its name.`;
}

/**
 * "in 12m" / "3m ago" / "never".
 *
 * A clock time for the next spawn is less useful than how far away it is, and
 * "never" has to be said rather than rendered as 1970.
 */
function ago(date) {
  if (!date || !(date instanceof Date) || Number.isNaN(date.getTime()) || date.getTime() <= 0) return 'never';
  const delta = Math.round((Date.now() - date.getTime()) / 1000);
  return delta >= 0 ? `${fmt.dur(delta)} ago` : `in ${fmt.dur(-delta)}`;
}


// ───────────────────────────────────────────────────────────
// THE KINGDOM SYSTEM — moved from cmds_11 when the deck was
// consolidated from eleven modules to ten. Kingdoms are an
// RPG progression system (a crew with a treasury, a monarch
// and a standing that can be wagered in a war), so they live
// in the hunter academy module. The category stays "kingdom":
// the help deck, the toggles and every stored setting key on
// the category, never on the file.
//
// THE ONE RULE: membership is a fact, not a favour. A hunter
// belongs to exactly one kingdom at a time, held on the User
// document (kingdom), and every command that changes it changes
// both sides — the hunter's field and the kingdom's roster — in
// the same breath, so a kingdom can never list a member who
// says they are independent.
//
// THE MONEY: founding, donations and wars move real coins, so
// they use the same discipline as the economy module: the amount
// is clamped to what is actually there, every transfer is
// ledgered, and a fee that cannot be covered in full leaves the
// balance exactly as it was. A treasury cannot go negative and
// no war can mint money — the pot is only ever what the two
// kingdoms wagered.
//
// RANKS AND LEVELS ARE DERIVED: a knight is a member who has
// donated 1,000 lifetime; a level is xp over 1,000. Neither is
// stored, because two numbers that are supposed to describe one
// thing will eventually disagree.
// ───────────────────────────────────────────────────────────

const OWNER = 'Aphecks iKon Klerk';

// The economics of a kingdom.
const FOUND_COST = 1000;   // to found: paid into the new treasury
const MAX_MEMBERS = 20;    // a kingdom is a chat, not a server
const KNIGHT_DONATION = 1000; // lifetime donations that make a knight
const XP_PER_LEVEL = 1000;
const WAR_STAKE = 2000;    // each side wagers up to this much
const WAR_MIN = 100;       // ...but never less than this
const WAR_COOLDOWN = 60 * 60 * 1000; // one war an hour, per kingdom

// SMALL HELPERS
// ───────────────────────────────────────────────────────────




const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');



/** Append one line to the ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await new Economy({ uid, action, amount, balanceAfter, metadata }).save();
  } catch { /* auditing is best effort */ }
}

/**
 * Take coins from a hunter. Returns {ok:false, short} when they
 * cannot cover it, so a caller can say "you are broke" instead of
 * silently doing nothing. The amount is clamped to what is actually
 * held, which is what stops a kingdom command from printing a
 * negative balance.
 */
async function take(userDoc, amount, action, metadata = {}) {
  const want = clamp(amount);
  const have = clamp(userDoc.coins);
  if (want <= 0) return { ok: true, took: 0, short: false };
  if (have < want) {
    const took = have;
    userDoc.coins = 0;
    await save(userDoc);
    await ledger(userDoc.uid, action, -took, 0, { ...metadata, wanted: want, short: true });
    return { ok: false, took, short: true };
  }
  userDoc.coins = have - want;
  await save(userDoc);
  await ledger(userDoc.uid, action, -want, userDoc.coins, metadata);
  return { ok: true, took: want, short: false };
}

/** Give coins to a hunter. Clamped at 0 so nothing goes negative. */
async function give(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return 0;
  userDoc.coins = clamp(userDoc.coins) + gain;
  await save(userDoc);
  await ledger(userDoc.uid, action, gain, userDoc.coins, metadata);
  return gain;
}

/**
 * A fee that must be covered in full. Unlike take(), which drains
 * whatever is there, a failed fee must leave the balance untouched,
 * or the "not enough" reply ends up quoting the money it just took.
 */
async function fee(userDoc, cost, action) {
  const need = clamp(cost);
  if (clamp(userDoc.coins) < need) {
    return {
      ok: false,
      reason: `💸 **Not enough.** ${kc(need)} needed and you have ${kc(userDoc.coins)}.`,
    };
  }
  const taken = await take(userDoc, need, action, { cost });
  return { ok: true, took: taken.took };
}



// ───────────────────────────────────────────────────────────
// KINGDOM LOOKUPS
// ───────────────────────────────────────────────────────────

/** Find a kingdom by exact name, case-insensitive. */
async function kingdomOf(name) {
  if (!name || !mongo.isReady()) return null;
  return Kingdom.findOne({ name: new RegExp(`^${reEsc(String(name).trim())}$`, 'i') }).catch(() => null);
}

/** The kingdom this hunter belongs to, if it still exists. */
async function myKingdom(userDoc) {
  if (!userDoc.kingdom) return null;
  return kingdomOf(userDoc.kingdom);
}

/** A member row by uid. */
function memberRow(kingdom, uid) {
  return (kingdom.members || []).find((m) => String(m.uid) === String(uid)) || null;
}

/** Level from xp — never stored, so it can never disagree. */
function levelOf(kingdom) {
  return Math.floor(clamp(kingdom.xp) / XP_PER_LEVEL) + 1;
}

/** Rank from donations and the crown. Derived, never stored. */
function rankOf(member, uid, leaderUid) {
  if (String(uid) === String(leaderUid)) return '👑 monarch';
  return clamp(member && member.donated) >= KNIGHT_DONATION ? '⚔️ knight' : '🌾 peasant';
}

/** Add xp and report whether the kingdom levelled up. */
async function addXp(kingdom, amount) {
  const before = levelOf(kingdom);
  kingdom.xp = clamp(kingdom.xp) + clamp(amount);
  await save(kingdom);
  return levelOf(kingdom) > before;
}

/** Resolve a tagged member of this chat into a User document. */
async function resolvePerson(args, event, api) {
  if (!args.length) return null;
  const { target, consumed } = await userTarget.resolveArgs(args, event, api, { doc: true, max: 3 });
  return target ? { person: target, consumed } : null;
}

/** A progress bar, the same shape the rest of the bot draws. */
function meter(pct, label) {
  const filled = Math.max(0, Math.min(10, Math.round(clamp(pct) / 10)));
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  return `${label}\n\`${bar}\` ${Math.max(0, Math.min(100, Math.round(clamp(pct))))}%`;
}

/** The card every kingdom command shares: name, crown, size, treasury. */
function cardLines(k) {
  const lvl = levelOf(k);
  const next = lvl * XP_PER_LEVEL;
  return [
    `👑 **${k.name}** ${k.emoji || '🏰'}`,
    '· · · · · · ·',
    `👑 Monarch: ${k.leaderName || 'unknown'}`,
    `👥 Members: ${num((k.members || []).length)}/${num(MAX_MEMBERS)}`,
    `💰 Treasury: ${kc(k.treasury)}`,
    `⭐ Level ${lvl} — ${num(clamp(k.xp))}/${num(next)} xp`,
    `🚪 ${k.open ? 'Open — anyone may join' : 'Closed — invite only'}`,
  ];
}


// ───────────────────────────────────────────────────────────
// THE KINGDOM COMMANDS
// ───────────────────────────────────────────────────────────

const kingdomCommands = [];

const commands = [];

kingdomCommands.push({
  name: 'kingdom',
  aliases: [],
  category: 'kingdom',
  description: '🏰 Your kingdom — view it, found one, or disband it',
  usage: '!kingdom [create <name>|disband|open|close]',
  hint: 'Your kingdom, and the crown over it. Founding one is a decision; the monarch can invite, kick and declare war.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdom', async () => {
    await react('🏰');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }

    const sub = (args[0] || '').toLowerCase();

    // ── found a kingdom ──────────────────────────────
    if (sub === 'create') {
      const name = args.slice(1).join(' ').trim().replace(/\s+/g, ' ');
      if (!name) {
        await reply('❌ Usage: `!kingdom create <name>` — name your kingdom.', event.messageID);
        return;
      }
      if (name.length > 24) {
        await reply('❌ A kingdom name is 24 characters at most. Shorter is mightier.', event.messageID);
        return;
      }
      if (userDoc.kingdom) {
        await reply(`❌ You already march under **${userDoc.kingdom}**. Leave it first (\`!kingdomleave\`).`, event.messageID);
        return;
      }
      if (await kingdomOf(name)) {
        await reply(`❌ A kingdom called **${name}** already holds that land. Pick another name.`, event.messageID);
        return;
      }

      const paid = await fee(userDoc, FOUND_COST, 'kingdom:found');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const k = new Kingdom({
        name,
        leaderUid: String(userDoc.uid),
        leaderName: userDoc.name,
        members: [{ uid: String(userDoc.uid), name: userDoc.name, donated: 0, joinedAt: new Date() }],
        treasury: FOUND_COST,
        xp: 0,
        open: true,
      });
      await save(k);

      userDoc.kingdom = name;
      await save(userDoc);

      await react('👑');
      await reply(
        `🏰 **KINGDOM FOUNDED: ${name}**\n`
        + '· · · · · · ·\n'
        + `👑 You are the monarch, and the first soldier.\n`
        + `💰 Treasury: ${kc(FOUND_COST)} (your founding gift)\n`
        + `🚪 Open — anybody may join with \`!kingdomjoin ${name}\`\n`
        + `📖 Invite your hunters. A kingdom of one is a hermitage.`,
        event.messageID,
      );
      return;
    }

    // ── disband ──────────────────────────────────────
    if (sub === 'disband') {
      const k = await myKingdom(userDoc);
      if (!k) {
        await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
        return;
      }
      if (String(k.leaderUid) !== String(userDoc.uid)) {
        await reply(`❌ Only the monarch of **${k.name}** can disband it. ${k.leaderName} holds the crown.`, event.messageID);
        return;
      }
      const treasury = k.treasury;
      await Kingdom.deleteOne({ _id: k._id }).catch(() => null);
      // Every member's field is cleared, so nobody is left pointing
      // at a kingdom that no longer exists.
      for (const m of k.members || []) {
        const doc = await User.findOne({ uid: String(m.uid) }).catch(() => null);
        if (doc && doc.kingdom === k.name) {
          doc.kingdom = '';
          await save(doc);
        }
      }
      await reply(
        `🔥 **${k.name} HAS FALLEN**\n`
        + '· · · · · · ·\n'
        + `💰 The treasury of ${kc(treasury)} was destroyed with it.\n`
        + `👥 ${num((k.members || []).length)} member(s) are independent again.\n`
        + `📖 There is no ruin left to visit.`,
        event.messageID,
      );
      return;
    }

    // ── open / close ─────────────────────────────────
    if (sub === 'open' || sub === 'close') {
      const k = await myKingdom(userDoc);
      if (!k) {
        await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
        return;
      }
      if (String(k.leaderUid) !== String(userDoc.uid)) {
        await reply(`❌ Only the monarch of **${k.name}** decides who may join.`, event.messageID);
        return;
      }
      k.open = sub === 'open';
      await save(k);
      await reply(
        `🚪 **${k.name} is now ${k.open ? 'OPEN' : 'CLOSED'}**\n`
        + '· · · · · · ·\n'
        + (k.open
          ? `Anybody may join with \`!kingdomjoin ${k.name}\`.\n`
          : `Only an invite from the monarch will bring somebody in.\n`)
        + `📖 Toggle it again with \`!kingdom ${sub === 'open' ? 'close' : 'open'}\`.`,
        event.messageID,
      );
      return;
    }

    // ── view yours ───────────────────────────────────
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply(
        `🏰 **YOU ARE INDEPENDENT**\n`
        + '· · · · · · ·\n'
        + `No kingdom flies your flag.\n`
        + `👑 Found one with \`!kingdom create <name>\` — ${kc(FOUND_COST)}, and you are the monarch.\n`
        + `📖 Or join somebody else's with \`!kingdomjoin <name>\`.`,
        event.messageID,
      );
      return;
    }

    const me = memberRow(k, userDoc.uid);
    const lvl = levelOf(k);
    await reply(
      `${cardLines(k).join('\n')}\n`
      + `⚔️ Wars: ${num(k.stats.warsWon)} won / ${num(k.stats.warsLost)} lost\n`
      + `🎖️ Your rank: ${rankOf(me, userDoc.uid, k.leaderUid)}${me ? ` (${num(clamp(me.donated))} donated)` : ''}\n`
      + `📖 \`!kingdommembers\` for the roster, \`!kingdomwar <name>\` to fight.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdomjoin',
  aliases: ['kjoin'],
  category: 'kingdom',
  description: '🚪 Join an open kingdom by name',
  usage: '!kingdomjoin <name>',
  hint: 'Joins an open kingdom by name. A closed one will not take you, whatever your reputation.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomjoin', async () => {
    await react('🚪');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const name = args.join(' ').trim();
    if (!name) {
      await reply('❌ Usage: `!kingdomjoin <name>` — which kingdom?', event.messageID);
      return;
    }
    if (userDoc.kingdom) {
      await reply(`❌ You already march under **${userDoc.kingdom}**. Leave it first (\`!kingdomleave\`).`, event.messageID);
      return;
    }
    const k = await kingdomOf(name);
    if (!k) {
      await reply(`❌ No kingdom called **${name}** holds that land. Found it with \`!kingdom create ${name}\`.`, event.messageID);
      return;
    }
    if (!k.open) {
      await reply(`❌ **${k.name}** is closed. Only the monarch can bring somebody in.`, event.messageID);
      return;
    }
    if ((k.members || []).length >= MAX_MEMBERS) {
      await reply(`❌ **${k.name}** is at full strength (${num(MAX_MEMBERS)}). It takes no more soldiers.`, event.messageID);
      return;
    }

    k.members.push({ uid: String(userDoc.uid), name: userDoc.name, donated: 0, joinedAt: new Date() });
    await save(k);
    userDoc.kingdom = k.name;
    await save(userDoc);

    await react('⚔️');
    await reply(
      `⚔️ **WELCOME TO ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Monarch: ${k.leaderName}\n`
      + `👥 You are member ${num(k.members.length)}/${num(MAX_MEMBERS)} — a peasant, for now.\n`
      + `💰 Treasury: ${kc(k.treasury)}\n`
      + `📖 Donate with \`!kingdomdonate\` to become a knight (${kc(KNIGHT_DONATION)} lifetime).`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdomleave',
  aliases: ['kleave'],
  category: 'kingdom',
  description: '🚶 Leave your kingdom — the monarch must disband instead',
  usage: '!kingdomleave',
  hint: 'You can walk out any time. The monarch cannot — a kingdom does not abandon its own people.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomleave', async () => {
    await react('🚶');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom.', event.messageID);
      return;
    }
    if (String(k.leaderUid) === String(userDoc.uid)) {
      await reply(
        `❌ You are the monarch of **${k.name}** — a kingdom cannot outlive its crown.\n`
        + `📖 Disband it with \`!kingdom disband\`, or pass the crown by handing the kingdom to a knight first.`,
        event.messageID,
      );
      return;
    }

    k.members = (k.members || []).filter((m) => String(m.uid) !== String(userDoc.uid));
    await save(k);
    userDoc.kingdom = '';
    await save(userDoc);

    await react('🌾');
    await reply(
      `🚶 **YOU LEFT ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👥 ${num(k.members.length)} member(s) remain.\n`
      + `📖 You are independent. Join another with \`!kingdomjoin <name>\`, or found your own.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdominvite',
  aliases: ['kinvite'],
  category: 'kingdom',
  description: '🤝 The monarch brings somebody into the kingdom',
  usage: '!kingdominvite @user',
  hint: 'The monarch pulls somebody in. It is the only way in besides joining an open kingdom yourself.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdominvite', async () => {
    await react('🤝');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(k.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${k.name}** may invite. ${k.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const found = await resolvePerson(args, event, api);
    if (!found) {
      await reply('❌ Usage: `!kingdominvite @user` — tag somebody in this chat.', event.messageID);
      return;
    }
    const person = found.person;
    if (String(person.uid) === String(userDoc.uid)) {
      await reply('🙃 You are already in your own kingdom. That is the whole point of founding it.', event.messageID);
      return;
    }
    if (person.kingdom) {
      await reply(`❌ **${person.name}** already marches under **${person.kingdom}**. They must leave it first.`, event.messageID);
      return;
    }
    if ((k.members || []).length >= MAX_MEMBERS) {
      await reply(`❌ **${k.name}** is at full strength (${num(MAX_MEMBERS)}). It takes no more soldiers.`, event.messageID);
      return;
    }

    k.members.push({ uid: String(person.uid), name: person.name, donated: 0, joinedAt: new Date() });
    await save(k);
    person.kingdom = k.name;
    await save(person);

    await react('⚔️');
    await reply(
      `🤝 **${person.name} JOINS ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Brought in by ${userDoc.name}, the monarch.\n`
      + `👥 ${num(k.members.length)}/${num(MAX_MEMBERS)} members now.\n`
      + `📖 Welcome to the kingdom, ${person.name}.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdomkick',
  aliases: ['kkick'],
  category: 'kingdom',
  description: '🦵 The monarch removes a member from the kingdom',
  usage: '!kingdomkick @user',
  hint: 'The monarch removes a member. It costs nothing, and it is not a small thing to do to somebody.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomkick', async () => {
    await react('🦵');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(k.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${k.name}** may kick. ${k.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const found = await resolvePerson(args, event, api);
    if (!found) {
      await reply('❌ Usage: `!kingdomkick @user` — tag somebody in this chat.', event.messageID);
      return;
    }
    const person = found.person;
    if (String(person.uid) === String(userDoc.uid)) {
      await reply('❌ You cannot kick yourself out of your own kingdom. Disband it instead.', event.messageID);
      return;
    }
    if (!memberRow(k, person.uid)) {
      await reply(`❌ **${person.name}** is not a member of **${k.name}**.`, event.messageID);
      return;
    }

    k.members = (k.members || []).filter((m) => String(m.uid) !== String(person.uid));
    await save(k);
    if (person.kingdom === k.name) {
      person.kingdom = '';
      await save(person);
    }

    await react('🌾');
    await reply(
      `🦵 **${person.name} WAS REMOVED FROM ${k.name}**\n`
      + '· · · · · · ·\n'
      + `👑 Removed by ${userDoc.name}, the monarch.\n`
      + `👥 ${num(k.members.length)} member(s) remain.\n`
      + `📖 ${person.name} is independent again.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdominfo',
  aliases: ['kinfo'],
  category: 'kingdom',
  description: '🔍 Read a kingdom\'s card — its crown, treasury and wars',
  usage: '!kingdominfo [name]',
  hint: 'One kingdom in full: the crown, the treasury and the wars it has fought.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdominfo', async () => {
    await react('🔍');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await kingdomOf(args.join(' ').trim()) || await myKingdom(userDoc);
    if (!k) {
      await reply('❌ Usage: `!kingdominfo <name>` — which kingdom? (Or run it with no name for your own.)', event.messageID);
      return;
    }

    const knights = (k.members || []).filter((m) => clamp(m.donated) >= KNIGHT_DONATION).length;
    await react('🏰');
    await reply(
      `${cardLines(k).join('\n')}\n`
      + `⚔️ Wars: ${num(k.stats.warsWon)} won / ${num(k.stats.warsLost)} lost\n`
      + `⚔️ Knights: ${num(knights)} · 🌾 Peasants: ${num((k.members || []).length - knights)}\n`
      + `💰 Lifetime donations: ${kc(k.stats.donations)}\n`
      + `📖 \`!kingdommembers ${k.name}\` for the roster.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdomdonate',
  aliases: ['kdonate'],
  category: 'kingdom',
  description: '💰 Pay coins into your kingdom\'s treasury',
  usage: '!kingdomdonate <amount>',
  hint: 'Coins into the kingdom treasury. The board is ranked by what is in the pot, so it counts.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomdonate', async () => {
    await react('💰');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await myKingdom(userDoc);
    if (!k) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    const want = clamp(parseInt(args[0], 10));
    if (!want) {
      await reply('❌ Usage: `!kingdomdonate <amount>` — how many coins?', event.messageID);
      return;
    }

    const paid = await fee(userDoc, want, 'kingdom:donate');
    if (!paid.ok) {
      await reply(paid.reason, event.messageID);
      return;
    }

    const me = memberRow(k, userDoc.uid);
    if (me) me.donated = clamp(me.donated) + paid.took;
    k.treasury = clamp(k.treasury) + paid.took;
    k.stats.donations = clamp(k.stats.donations) + paid.took;
    await save(k);
    await save(userDoc);

    const levelled = await addXp(k, Math.floor(paid.took / 10));
    await react('🏦');
    await reply(
      `💰 **DONATION TO ${k.name}**\n`
      + '· · · · · · ·\n'
      + `💸 You gave ${kc(paid.took)} to the treasury.\n`
      + `🏦 Treasury: ${kc(k.treasury)}\n`
      + `⭐ Level ${levelOf(k)}${levelled ? ' — LEVEL UP!' : ''}\n`
      + `🎖️ Your rank: ${rankOf(me, userDoc.uid, k.leaderUid)}\n`
      + `📖 A knight is ${kc(KNIGHT_DONATION)} donated, lifetime.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdommembers',
  aliases: ['kmembers'],
  category: 'kingdom',
  description: '👥 The kingdom roster, ranked by donations',
  usage: '!kingdommembers [name]',
  hint: 'The roster, ranked by what they have donated. Loyalty and money, in that order.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdommembers', async () => {
    await react('👥');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const k = await kingdomOf(args.join(' ').trim()) || await myKingdom(userDoc);
    if (!k) {
      await reply('❌ Usage: `!kingdommembers <name>` — which kingdom? (Or run it with no name for your own.)', event.messageID);
      return;
    }

    const rows = (k.members || [])
      .slice()
      .sort((a, b) => clamp(b.donated) - clamp(a.donated))
      .map((m, i) => `${num(i + 1)}. ${m.name || `Hunter ${String(m.uid).slice(-4)}`} — ${rankOf(m, m.uid, k.leaderUid)} (${num(clamp(m.donated))} donated)`)
      .join('\n');

    await react('📜');
    await reply(
      `👥 **THE ROSTER OF ${k.name}**\n`
      + '· · · · · · ·\n'
      + `${rows || '👥 Empty. A kingdom with nobody in it.'}\n\n`
      + `👑 Monarch: ${k.leaderName}\n`
      + `💰 Treasury: ${kc(k.treasury)}\n`
      + `📖 ${num((k.members || []).length)}/${num(MAX_MEMBERS)} members.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdomwar',
  aliases: ['kwar'],
  category: 'kingdom',
  description: '⚔️ Wager your treasury against another kingdom',
  usage: '!kingdomwar <name>',
  hint: 'The treasury against another kingdom\'s. The winner takes the pot, and no coin is printed along the way.',
  cooldown: 60,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdomwar', async () => {
    await react('⚔️');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const mine = await myKingdom(userDoc);
    if (!mine) {
      await reply('❌ You are not in a kingdom. Found one with `!kingdom create <name>`.', event.messageID);
      return;
    }
    if (String(mine.leaderUid) !== String(userDoc.uid)) {
      await reply(`❌ Only the monarch of **${mine.name}** may declare war. ${mine.leaderName} holds the crown.`, event.messageID);
      return;
    }
    const targetName = args.join(' ').trim();
    if (!targetName) {
      await reply('❌ Usage: `!kingdomwar <name>` — which kingdom are you fighting?', event.messageID);
      return;
    }
    const theirs = await kingdomOf(targetName);
    if (!theirs) {
      await reply(`❌ No kingdom called **${targetName}** holds that land.`, event.messageID);
      return;
    }
    if (theirs.name === mine.name) {
      await reply('🙃 A kingdom cannot war itself. That is a civil war with nobody to fight.', event.messageID);
      return;
    }

    // One war an hour, per kingdom. The cooldown is on the kingdom,
    // not the monarch, so passing the crown does not reset it.
    const since = Date.now() - (mine.lastWarAt ? new Date(mine.lastWarAt).getTime() : 0);
    if (since < WAR_COOLDOWN) {
      const left = Math.ceil((WAR_COOLDOWN - since) / 60000);
      await reply(`⏳ **${mine.name}** is licking its wounds. It may war again in ${num(left)} minute(s).`, event.messageID);
      return;
    }
    const sinceTheirs = Date.now() - (theirs.lastWarAt ? new Date(theirs.lastWarAt).getTime() : 0);
    if (sinceTheirs < WAR_COOLDOWN) {
      const left = Math.ceil((WAR_COOLDOWN - sinceTheirs) / 60000);
      await reply(`⏳ **${theirs.name}** is licking its wounds. It may be warred against again in ${num(left)} minute(s).`, event.messageID);
      return;
    }

    // Each side wagers up to the stake, but never more than it has,
    // and never less than the minimum — a war over nothing is a
    // parade, not a war.
    const myWager = Math.max(WAR_MIN, Math.min(WAR_STAKE, clamp(mine.treasury)));
    const theirWager = Math.max(WAR_MIN, Math.min(WAR_STAKE, clamp(theirs.treasury)));
    if (clamp(mine.treasury) < WAR_MIN || clamp(theirs.treasury) < WAR_MIN) {
      await reply(
        `❌ Both kingdoms need at least ${kc(WAR_MIN)} in the treasury to make a war worth fighting.\n`
        + `**${mine.name}** has ${kc(mine.treasury)}; **${theirs.name}** has ${kc(theirs.treasury)}.`,
        event.messageID,
      );
      return;
    }

    // Power: numbers, level and coffers all count, so a rich but
    // tiny kingdom is not unbeatable and a huge poor one is not
    // invincible either.
    const power = (k) => (k.members || []).length * 10 + levelOf(k) * 25 + Math.min(clamp(k.treasury), 5000) / 100;
    const myPower = power(mine);
    const theirPower = power(theirs);
    const chance = Math.max(0.05, Math.min(0.95, myPower / (myPower + theirPower)));
    const won = Math.random() < chance;

    // Move the pot first, so the reply can never report a treasury
    // the war did not actually pay out.
    mine.treasury = clamp(mine.treasury) - myWager;
    theirs.treasury = clamp(theirs.treasury) - theirWager;
    const pot = myWager + theirWager;
    mine.lastWarAt = new Date();
    theirs.lastWarAt = new Date();

    let winner, loser, wonWager, lostWager;
    if (won) {
      winner = mine; loser = theirs; wonWager = myWager; lostWager = theirWager;
      mine.treasury = clamp(mine.treasury) + pot;
      mine.stats.warsWon = clamp(mine.stats.warsWon) + 1;
      theirs.stats.warsLost = clamp(theirs.stats.warsLost) + 1;
    } else {
      winner = theirs; loser = mine; wonWager = theirWager; lostWager = myWager;
      theirs.treasury = clamp(theirs.treasury) + pot;
      theirs.stats.warsWon = clamp(theirs.stats.warsWon) + 1;
      mine.stats.warsLost = clamp(mine.stats.warsLost) + 1;
    }
    await save(mine);
    await save(theirs);

    await addXp(winner, 250);
    await addXp(loser, 50);

    await react(won ? '🏆' : '💀');
    await reply(
      `${won ? '🏆' : '💀'} **WAR: ${mine.name} vs ${theirs.name}**\n`
      + '· · · · · · ·\n'
      + `🏟️ ${mine.name}: ${num(mine.members.length)} soldiers, level ${levelOf(mine)} — ${Math.round(chance * 100)}% to win\n`
      + `🏟️ ${theirs.name}: ${num(theirs.members.length)} soldiers, level ${levelOf(theirs)}\n`
      + `💰 Pot: ${kc(pot)} (${kc(myWager)} vs ${kc(theirWager)})\n`
      + `${won ? `🏆 **${mine.name} WINS** and takes the pot.` : `💀 **${theirs.name} WINS** and takes the pot.`}\n`
      + `👑 ${winner.leaderName} pockets ${kc(pot)} for the treasury.\n`
      + `📖 ${loser.name} lost ${kc(lostWager)}. There is no rematch for an hour.`,
      event.messageID,
    );
  }),
});

kingdomCommands.push({
  name: 'kingdoms',
  aliases: ['kings', 'kleaderboard', 'kingdomsboard', 'kboard', 'topkingdoms'],
  category: 'kingdom',
  description: '🏆 The kingdom board, ranked by treasury',
  usage: '!kingdoms',
  hint: 'Every kingdom, ranked by treasury. The one at the top has the most money, which is not the same as the best.',
  cooldown: 10,
  permission: 'all',
  execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kingdoms', async () => {
    await react('🏆');
    if (!mongo.isReady()) {
      await reply('🏰 The kingdoms are asleep. Adopt a database.', event.messageID);
      return;
    }
    const top = await Kingdom.find({}).sort({ treasury: -1 }).limit(10).catch(() => null);
    if (!top || !top.length) {
      await reply(
        `🏆 **THE KINGDOM BOARD IS EMPTY**\n`
        + '· · · · · · ·\n'
        + `No kingdom has been founded yet.\n`
        + `👑 Be the first: \`!kingdom create <name>\` — ${kc(FOUND_COST)}.`,
        event.messageID,
      );
      return;
    }

    const rows = top
      .map((k, i) => `${num(i + 1)}. ${k.emoji || '🏰'} **${k.name}** — ${kc(k.treasury)} · level ${levelOf(k)} · ${num((k.members || []).length)} members`)
      .join('\n');

    await react('📜');
    await reply(
      `🏆 **THE KINGDOM BOARD**\n`
      + '· · · · · · ·\n'
      + `${rows}\n\n`
      + `📖 Ranked by treasury. \`!kingdominfo <name>\` reads a kingdom's card.`,
      event.messageID,
    );
  }),
});

module.exports = [
  // ─────────────────────────────────────────────────────────
  // 1
  // ─────────────────────────────────────────────────────────
  {
    name: 'profile',
    // `!level` and `!xp` were two more cards showing two of the four numbers
    // already on this one, each answering "how far to the next level" with a
    // different and sometimes wrong figure. They are aliases here so one card is
    // the answer and there is nothing left to disagree with itself.
    // `!rank` stays separate: that is the server's hall of fame, not a stat
    // about the person asking.
    aliases: ['prof', 'level', 'xp'],
    category: 'rpg',
    description: '🧬 Your hunter ID card - Level, XP, rank in iKON Academy',
    usage: '!profile',
    hint: 'Your hunter card: rank, level bar, XP banked and lifetime. Also answers to `!level` and `!xp`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'profile', async () => {
      await react('🧬');

      // The engine handed us a profile already — cache.getOrCreateUser creates
      // one for a first-time user and falls back to memory when Mongo is down,
      // so there is no longer a "could not load" path to guard. All that is left
      // is to make the name as real as Facebook can make it.
      const name = await realNameOf(userDoc, event.senderID, api);

      const data = rpg(userDoc);
      // Stamina refills on a timer, so the card has to show the refilled
      // figure — and the refill has to be written down. Reading a card used to
      // show 11/11 stamina and leave 9/10 in the database, so a hunter who
      // only ever checked their card never actually refilled.
      const staminaBefore = data.stamina;
      refreshStamina(userDoc);
      const staminaMoved = data.stamina !== staminaBefore;
      const cls = CLASSES[data.className];
      const titles = data.titles.length ? data.titles.join(', ') : 'None yet';

      // Level, rank and XP, computed once and printed the same way on both
      // paths below. Every figure on this card comes from here, so the canvas
      // and the text fallback cannot drift apart.
      const level = Math.max(1, Number(userDoc.level) || 1);
      const needed = xpNeeded(level);
      const xp = clamp(userDoc.xp);
      const remaining = xpToNext(level, xp);
      const pct = Math.min(100, Math.floor((xp / needed) * 100));
      const lifetime = lifetimeXp(userDoc);
      const rank = academyRank(userDoc);
      const nextTitle = TITLES.find((t) => t.level > level);

      // Real name and real Facebook photo, drawn on canvas. Falls back to the
      // text card when the native binary is missing, so the command always
      // answers something.
      //
      // The card is wrapped because it is the one part of this command that
      // can fail for reasons that have nothing to do with the hunter: a canvas
      // binary that will not start, a Facebook picture that never arrives, a
      // data URL that comes back too big. None of those are worth taking the
      // whole command down for — the numbers are all computed already, and the
      // text card below has every one of them.
      let card = null;
      try {
        // Fetch real Facebook profile picture
        const profile = require('../bot/profile');
        const fbPic = await profile.picture(userDoc.uid, api);
        
        card = await cards.profileCard({
          name,
          uid: userDoc.uid,
          pic: fbPic,
          balance: kc(userDoc.coins),
          level,
          exp: num(xp),
          expNeeded: num(needed),
          remainingXP: num(remaining),
          lifetimeXP: num(lifetime),
          nextTitle: nextTitle ? `${nextTitle.title} at Lv ${nextTitle.level}` : '—',
          rank: `${rank.title} 👑`,
          messages: num(userDoc.messages || 0),
          money: num(userDoc.coins),
          allowance: cache.STARTING_MONEY,
          class: cls ? `${cls.emoji} ${cls.name}` : 'Unchosen',
          titles,
          stamina: data.stamina,
          maxStamina: hasSkill(userDoc, 'swiftfoot') ? 11 : 10,
          prestige: clamp(userDoc.prestige),
          incomeBonus: Math.round((prestigeBonus(userDoc) - 1) * 100),
          bio: userDoc.bio || '',
          joined: userDoc.createdAt ? new Date(userDoc.createdAt).toLocaleDateString() : '—',
          story: story(),
          api,
        });
      } catch {
        card = null;
      }

      // Write the refill down, but only when there was one to write. A read
      // should not become a write every single time.
      if (staminaMoved) await save(userDoc);

      if (card) {
        await reply({
          body: `🧬 **${name}**\n${rank.title} · Level ${level} · ${num(xp)}/${num(needed)} XP`,
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      await reply(
        `🧬 **iKON ACADEMY ID CARD**\n`
        + '· · · · · · ·\n'
        + `👤 ${name}\n`
        + `🏅 Rank: ${rank.title} (${num(rank.level)})\n`
        + `📊 Level ${level} · ${progressBar(pct)} ${pct}%\n`
        + `✨ XP: ${num(xp)}/${num(needed)} banked\n`
        + `📈 Lifetime XP: ${num(lifetime)}\n`
        + `🎯 ${num(remaining)} XP to Level ${level + 1}\n`
        + (nextTitle ? `🏷️ Next title: ${nextTitle.title} at Lv ${nextTitle.level}\n` : '👑 You have every title.\n')
        + `💰 Money: ${kc(userDoc.coins)}\n`
        + `🌱 Starting allowance: ${kc(userDoc.money ?? cache.STARTING_MONEY)}\n`
        + `🎭 Class: ${cls ? `${cls.emoji} ${cls.name}` : 'Unchosen'}\n`
        + `🏷️ Titles: ${titles}\n`
        + `⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10}\n`
        + `👑 Prestige: ${clamp(userDoc.prestige)} (+${Math.round((prestigeBonus(userDoc) - 1) * 100)}% income)\n`
        + `${data.bio ? `📝 "${data.bio}"\n` : ''}`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 2
  // ─────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────
  // 4
  // ─────────────────────────────────────────────────────────
  {
    name: 'prestige',
    aliases: ['rebirth', 'reborn'],
    category: 'rpg',
    description: '👑 Rebirth to level 1 but keep +10% coin bonus forever - For true legends',
    usage: '!prestige',
    hint: 'Also `!rebirth` — the same rebirth, one name. Level 10+ and one per day.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'prestige', async () => {
      await react('👑');
      const level = userDoc.level || 1;
      if (level < 10) {
        await reply(
          `👑 PRESTIGE BLOCKED\n`
          + '· · · · · · ·\n'
          + `Reach **Level 10** first.\n📊 You are Level ${level} — ${num(xpToNext(level, userDoc.xp))} XP short.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const bonus = 10000 * (clamp(userDoc.prestige) + 1);
      const oldLevel = level;
      userDoc.level = 1;
      userDoc.xp = 0;
      userDoc.prestige = clamp(userDoc.prestige) + 1;
      await credit(userDoc, bonus, 'game:prestige_bonus', { oldLevel, newPrestige: userDoc.prestige });
      await save(userDoc);

      await reply(
        `👑 PRESTIGE ${userDoc.prestige}\n`
        + '· · · · · · ·\n'
        + `📉 Reset Level ${oldLevel} → 1\n💰 Rebirth bonus: ${kc(bonus)}\n📈 Permanent income bonus: +${Math.round((prestigeBonus(userDoc) - 1) * 100)}%\n👛 Wallet: ${kc(userDoc.coins)}\n🏷️ Titles and gear survive the rebirth.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 6
  // ─────────────────────────────────────────────────────────
  {
    name: 'quest',
    aliases: ['q'],
    category: 'rpg',
    description: '📜 Daily hunt mission - Complete for 2k-5k coins +100 XP',
    usage: '!quest',
    hint: 'An hour on the clock, and 1 stamina. `!dailyquest` is the one that only comes back once a day; this one comes back every hour.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'quest', async () => {
      await react('📜');
      const data = rpg(userDoc);
      if (data.stamina < 1) {
        await reply(
          `⚡ OUT OF STAMINA\n`
          + '· · · · · · ·\n'
          + `It refills 1 per 10 minutes.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // No active quest -> assign one (free).
      if (!data.quest || !data.quest.type) {
        const obj = assignQuest(data);
        await save(userDoc);
        await reply(
          "📜 QUEST ASSIGNED\n"
          + '· · · · · · ·\n'
          + "🎯 " + obj.label + "\n"
          + "Progress: 0/" + obj.target + "\n"
          + "📖 Complete the objective, then run !quest again to claim the reward (costs 1 stamina).",
          event.messageID,
        );
        return;
      }

      const info = questProgress(data);
      if (!info) { data.quest = null; await save(userDoc); await reply('📜 Quest reset. Run !quest again.', event.messageID); return; }

      if (!info.done) {
        await reply(
          "📜 QUEST IN PROGRESS\n"
          + '· · · · · · ·\n'
          + "🎯 " + info.obj.label + "\n"
          + "Progress: " + Math.max(0, info.prog) + "/" + info.target + "\n"
          + "📖 Keep going!",
          event.messageID,
        );
        return;
      }

      // Claim reward (costs 1 stamina).
      if (data.stamina < 1) {
        await reply(
          "⚡ OUT OF STAMINA\n"
          + '· · · · · · ·\n'
          + "It refills 1 per 10 minutes.\n📖 " + story(),
          event.messageID,
        );
        return;
      }

      const coins = coinReward(userDoc, rand(2000, 5000));
      const xp = xpReward(userDoc, 100);

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.stats.quests += 1;
      data.quest = null;
      await credit(userDoc, coins, 'game:quest_reward', { mission: info.obj.label });
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        "📜 QUEST COMPLETE\n"
        + '· · · · · · ·\n'
        + "🎯 " + info.obj.label + "\n💰 +" + kc(coins) + "\n" + (await xpTail(userDoc, xp, levels, newTitles)).join("\n") + "\n⚡ Stamina: " + data.stamina + "/" + (hasSkill(userDoc, 'swiftfoot') ? 11 : 10) + "\n👛 Wallet: " + kc(userDoc.coins) + "\n📖 " + story(),
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 7
  // ─────────────────────────────────────────────────────────
  {
    name: 'dailyquest',
    aliases: ['dq'],
    category: 'rpg',
    description: '🗓️ A new mission every day - costs 1 stamina',
    usage: '!dailyquest',
    hint: 'One mission a day, and it is a different one each time. 1 stamina, and 24 hours between them.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'dailyquest', async () => {
      await react('🗓️');
      const data = rpg(userDoc);

      const left = claimLeft(userDoc, 'quest', 86400000);
      if (left > 0) {
        await reply(
          `🗓️ DAILY ALREADY CLAIMED\n`
          + '· · · · · · ·\n'
          + `A new one posts in ${fmt.dur(Math.ceil(left / 1000))}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (data.stamina < 1) {
        await reply(
          `⚡ NO STAMINA\n`
          + '· · · · · · ·\n'
          + `It refills 1 per 10 minutes.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const mission = pick([
        'Stand guard at the vault while Klerk counts the money.',
        'Deliver a potion to the healer on the roof.',
        'Duel practice: ten dummies, no excuses.',
        'Chart the new monster nest outside the water towers.',
        'Auctioneer duty: sell a stranger\'s junk for commission.',
      ]);
      const coins = coinReward(userDoc, rand(2000, 5000));
      const xp = xpReward(userDoc, 100);

      if (!userDoc.timers) userDoc.timers = {};
      userDoc.timers.quest = new Date();
      data.stamina -= 1;
      data.lastStamina = new Date();
      data.stats.quests += 1;
      await credit(userDoc, coins, 'game:dailyquest_reward', { mission });
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `🗓️ DAILY MISSION\n`
        + '· · · · · · ·\n'
        + `🎯 ${mission}\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n📆 Come back tomorrow for a new posting.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 8
  // ─────────────────────────────────────────────────────────
  {
    name: 'adventure',
    aliases: ['adv'],
    category: 'rpg',
    description: '🗺️ Go on adventure - Random rewards 500-3000, risk injury',
    usage: '!adventure',
    hint: '500-3,000 and a fair chance of coming back hurt. `!work` is the way to earn without the risk.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'adventure', async () => {
      await react('🗺️');
      const data = rpg(userDoc);
      refreshStamina(userDoc);
      if (data.stamina < 1) {
        await reply(
          `⚡ TOO TIRED\n`
          + '· · · · · · ·\n'
          + `Stamina refills 1 per 10 minutes.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const place = pick([
        'the collapsed metro spur below the market',
        'a rooftop you should not be standing on',
        'the flooded basement of the old arcade',
        'the woods past the water towers',
        'a cargo lift that stopped eleven floors short',
        'the Klerk family vault, briefly and by accident',
      ]);
      data.stamina -= 1;
      data.lastStamina = new Date();

      if (Math.random() < 0.25) {
        const injury = lossPenalty(userDoc, rand(200, 600));
        userDoc.coins = clamp((userDoc.coins || 0) - injury);
        await save(userDoc);
        await reply(
          `🩹 INJURY BILL\n`
          + '· · · · · · ·\n'
          + `You set out toward ${place}.\nSomething found you first.\n💸 -${kc(injury)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const coins = coinReward(userDoc, rand(500, 3000));
      const xp = xpReward(userDoc, rand(50, 150));
      await credit(userDoc, coins, 'game:adventure_reward', { place });
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      const find = pick([
        'A crate of unclaimed K-Cash behind a dead vending machine.',
        'A Klerk badge somebody dropped in a hurry.',
        'Half a dragon scale, which is still a scale.',
        'An abandoned locker with a very light wallet inside.',
        'A shortcut through a door somebody left unlocked.',
      ]);

      await reply(
        `🗺️ ADVENTURE FOUND\n`
        + '· · · · · · ·\n'
        + `You set out toward ${place}.\n🔎 ${find}\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 9
  // ─────────────────────────────────────────────────────────
  {
    name: 'train',
    aliases: [],
    category: 'rpg',
    description: '💪 Train at academy - +50 XP +500 coins, 1h cooldown',
    usage: '!train',
    hint: 'The honest grind: +50 XP and +500 coins, once an hour. It never fails and it never injures you.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'train', async () => {
      await react('💪');
      const coins = coinReward(userDoc, 500);
      const xp = xpReward(userDoc, 50);
      await credit(userDoc, coins, 'game:train_reward');
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `💪 TRAINING COMPLETE\n`
        + '· · · · · · ·\n'
        + `Three hours of drills, two of stairs, one very sore arm.\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 10
  // ─────────────────────────────────────────────────────────
  {
    name: 'battle',
    aliases: ['fight'],
    category: 'rpg',
    description: '⚔️ Battle wild monster - Win coins + XP, lose -100 coins',
    usage: '!battle',
    hint: 'A wild monster, picked to be roughly your level. Win and you are paid; lose and it costs you 100.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'battle', async () => {
      await react('⚔️');
      const data = rpg(userDoc);
      const pool = MONSTERS.filter((m) => m.level <= (userDoc.level || 1) + 3);
      const monster = pool.length ? pick(pool) : MONSTERS[0];

      data.stats.battles += 1;
      const chance = winChance(userDoc);
      const roll = Math.random();

      if (roll < chance) {
        const coins = coinReward(userDoc, rand(500, 2000));
        const xp = xpReward(userDoc, 100);
        data.stats.wins += 1;
        data.stats.monstersSlain += 1;
        data.defending = null;
        await credit(userDoc, coins, 'game:battle_win', { monster: monster.name, level: monster.level });
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await save(userDoc);

        await reply(
          `⚔️ VICTORY\n`
          + '· · · · · · ·\n'
          + `${monster.emoji} ${monster.name} (Lv ${monster.level})\n📊 Win chance: ${Math.round(chance * 100)}% · Roll ${Math.round(roll * 100)}%\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const loss = lossPenalty(userDoc, 100);
      data.stats.losses += 1;
      data.defending = null;
      userDoc.coins = clamp((userDoc.coins || 0) - loss);
      const xp = xpReward(userDoc, 20);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `🩸 DEFEAT\n`
        + '· · · · · · ·\n'
        + `${monster.emoji} ${monster.name} (Lv ${monster.level})\n📊 Win chance: ${Math.round(chance * 100)}% · Roll ${Math.round(roll * 100)}%\n💸 -${kc(loss)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n🛡️ Try \`!equip\` a sword or \`!train\` for a better roll.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 11
  // ─────────────────────────────────────────────────────────
  {
    name: 'attack',
    aliases: ['at'],
    category: 'rpg',
    description: '🗡️ Quick attack - 70% hit chance',
    usage: '!attack',
    hint: '70% to land it. The cheapest damage in the game, and it never misses twice in a row.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'attack', async () => {
      await react('🗡️');
      const data = rpg(userDoc);
      let chance = 0.7;
      if (hasEquipped(userDoc, 'sword')) chance += 0.1;
      if (hasSkill(userDoc, 'powerstrike')) chance += 0.1;
      chance = Math.min(0.95, chance);

      const hit = Math.random() < chance;
      if (!hit) {
        data.stats.battles += 1;
        data.stats.losses += 1;
        await save(userDoc);
        await reply(
          `🗡️ MISSED\n`
          + '· · · · · · ·\n'
          + `You swing at nothing. It was a very confident miss.\n📊 Hit chance ${Math.round(chance * 100)}% — missed.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const crit = Math.random() < 0.2;
      const base = crit ? rand(800, 1500) : rand(300, 800);
      const coins = coinReward(userDoc, base);
      const xp = xpReward(userDoc, crit ? 80 : 40);
      data.stats.battles += 1;
      data.stats.wins += 1;
      await credit(userDoc, coins, 'game:attack_hit', { crit });
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `${crit ? '💥 CRITICAL HIT!' : '✅ HIT'}\n`
        + '· · · · · · ·\n'
        + `Your ${hasEquipped(userDoc, 'sword') ? 'iKON Sword' : 'fists'} land clean.\n📊 Hit chance ${Math.round(chance * 100)}%${crit ? ' · Critical 20%' : ''}\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 12
  // ─────────────────────────────────────────────────────────
  {
    name: 'defend',
    aliases: ['df'],
    category: 'rpg',
    description: '🛡️ Defend stance - Reduce next damage 50%',
    usage: '!defend',
    hint: 'Halves the next hit that lands on you, then it is used up. Put it up before a boss, not after.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'defend', async () => {
      await react('🛡️');
      const data = rpg(userDoc);
      data.defending = new Date();
      await save(userDoc);

      const gear = hasEquipped(userDoc, 'shield') ? ' Your shield is already up.\n' : '';
      await reply(
        `🛡️ DEFENSIVE STANCE\n`
        + '· · · · · · ·\n'
        + `You drop into a defensive stance behind a rain barrel.${gear ? '' : '\n'}🛡️ **Next damage taken is halved.** Stance lasts 30 minutes.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 13
  // ─────────────────────────────────────────────────────────
  {
    name: 'heal',
    aliases: ['hp'],
    category: 'rpg',
    description: '💚 Use potion or 500 coins to heal - Restores for battle',
    usage: '!heal',
    hint: 'A potion if you have one, 500 coins if you do not. It is for after a fight, not during one.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'heal', async () => {
      await react('💚');
      const data = rpg(userDoc);
      const cost = coinReward(userDoc, 500);
      const inv = await getInv(userDoc.uid);
      const used = await removeItem(inv, 'potion', 1);
      const source = used ? '🧪 A potion from the black market.' : `🏥 Healer took ${kc(cost)}.`;

      if (!used) {
        if ((userDoc.coins || 0) < cost) {
          await reply(
          `❌ NO POTION, NO CASH\n`
          + '· · · · · · ·\n'
          + `No potion in your bag and not enough K-Cash to pay the healer.\n🧪 Buy one with \`!buy potion\` (1,000 K-Cash in \`!shop\`).\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
        }
        userDoc.coins = clamp((userDoc.coins || 0) - cost);
      }

      data.stats.heals += 1;
      data.defending = null;
      const xp = xpReward(userDoc, 10);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `${source}\n🩹 Patched up and back on your feet.\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 14
  // ─────────────────────────────────────────────────────────
  {
    name: 'stats',
    aliases: ['mystats'],
    category: 'rpg',
    description: '📈 Your fight stats - Wins, losses, messages sent',
    usage: '!stats',
    hint: 'Your record: battles won and lost, monsters slain, messages sent. The numbers you cannot argue with.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'stats', async () => {
      await react('📈');
      const data = rpg(userDoc);
      const s = data.stats;
      const total = clamp(s.battles);
      const rate = total ? Math.round((s.wins / total) * 100) : 0;

      await reply(
        `📈 ${userDoc.name || 'Hunter'} — FIGHT RECORD\n`
        + '· · · · · · ·\n'
        + `⚔️ Battles: ${num(total)}\n🏆 Wins: ${num(s.wins)}\n🩸 Losses: ${num(s.losses)}\n📊 Win rate: ${rate}%\n📜 Quests: ${num(s.quests)}\n👹 Bosses: ${num(s.bosses)}\n👾 Slain: ${num(s.monstersSlain)}\n🤺 Duels won/lost: ${num(s.duelsWon)}/${num(s.duelsLost)}\n💚 Heals: ${num(s.heals)}\n💬 Messages: ${num(userDoc.stats ? userDoc.stats.messages : 0)}\n🎯 Commands: ${num(userDoc.stats ? userDoc.stats.commandsUsed : 0)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 15
  // ─────────────────────────────────────────────────────────
  {
    name: 'class',
    aliases: ['classes'],
    category: 'rpg',
    description: '🎭 Choose hunter class - Warrior, Mage, Archer, Assassin',
    usage: '!class',
    hint: 'Warrior, Mage, Archer or Assassin, and what each one gives you. It only lists them; `!selectclass` is the one that picks.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'class', async () => {
      await react('🎭');
      const current = CLASSES[rpg(userDoc).className];
      const lines = Object.entries(CLASSES).map(([id, c]) => (
        `${c.emoji} **${c.name}** — ${c.bonus}\n   \`!selectclass ${id}\``
      ));

      await reply(
        `🎭 HUNTER CLASSES\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n${current ? `✅ Yours: ${current.emoji} ${current.name} (${current.bonus})` : '📋 You have not chosen. The registrar is waiting.'}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 17
  // ─────────────────────────────────────────────────────────
  {
    name: 'selectclass',
    aliases: ['setclass', 'cls'],
    category: 'rpg',
    description: '✅ Lock your class - Each class has unique bonus',
    usage: '!selectclass <warrior | mage | archer | assassin>',
    hint: 'One class, and the registrar does not give it back. Only `!prestige` can change a hunter\'s class.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'selectclass', async () => {
      await react('✅');
      const data = rpg(userDoc);
      const choice = String(args[0] || '').toLowerCase().trim();
      const cls = CLASSES[choice];
      if (!cls) {
        await reply(
          `❌ INVALID CLASS\n`
          + '· · · · · · ·\n'
          + `Pick one of: ${Object.keys(CLASSES).map((k) => `\`${k}\``).join(', ')}\n🎭 Full breakdown: \`!class\`\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (data.className === choice) {
        await reply(
          `✅ CLASS ALREADY LOCKED\n`
          + '· · · · · · ·\n'
          + `You are already a ${cls.emoji} ${cls.name}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (data.className) {
        await reply(
          `🚪 REGISTRAR REFUSES\n`
          + '· · · · · · ·\n'
          + `You already chose ${CLASSES[data.className].name}.\n👑 Only prestige can change a hunter's class — reset your level with \`!prestige\`.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.className = choice;
      await save(userDoc);

      await reply(
        `✅ CLASS LOCKED: ${cls.emoji} ${cls.name}\n`
        + '· · · · · · ·\n'
        + `🎁 Bonus: ${cls.bonus}\n📖 "${cls.blurb}" — Instructor Klerk\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 18
  // ─────────────────────────────────────────────────────────
  {
    name: 'skill',
    aliases: ['skills'],
    category: 'rpg',
    description: '🔮 Your skills - Class-based powers',
    usage: '!skill',
    hint: 'The powers your class gives you and the ones you have bought. Skills are what a level does not do.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'skill', async () => {
      await react('🔮');
      const data = rpg(userDoc);
      const owned = data.skills.filter((id) => SKILLS[id]);
      const cls = CLASSES[data.className];

      const learned = owned.length
        ? owned.map((id) => `${SKILLS[id].emoji} **${SKILLS[id].name}** — ${SKILLS[id].effect}`).join('\n')
        : 'None yet. The academy library is patient.';

      await reply(
        `🔮 ${userDoc.name || 'Hunter'}'S SKILLS\n`
        + '· · · · · · ·\n'
        + `${learned}\n${cls ? `🎭 Class power (${cls.name}): ${cls.bonus}` : '🎭 No class chosen yet — \`!class\`'}\n📚 Learn more with \`!learn\`\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 19
  // ─────────────────────────────────────────────────────────
  {
    name: 'learn',
    aliases: ['learnskill', 'sk'],
    category: 'rpg',
    description: '📚 Learn new skill for 5k coins',
    usage: '!learn <powerstrike | luckycharm | ironwill | swiftfoot>',
    hint: '5,000 coins for a permanent skill. `!skill` says what each one does before you spend the money.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'learn', async () => {
      await react('📚');
      const data = rpg(userDoc);
      const id = String(args[0] || '').toLowerCase().trim();
      const skill = SKILLS[id];
      if (!skill) {
        await reply(
          `❌ UNKNOWN SKILL\n`
          + '· · · · · · ·\n'
          + `Pick a skill: ${Object.keys(SKILLS).map((k) => `\`${k}\``).join(', ')}\n📚 Current skills: \`!skill\`\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (data.skills.includes(id)) {
        await reply(
          `📚 ALREADY LEARNED\n`
          + '· · · · · · ·\n'
          + `You already know ${skill.emoji} **${skill.name}**.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const cost = coinReward(userDoc, 5000);
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `❌ NOT ENOUGH COINS\n`
          + '· · · · · · ·\n'
          + `The library wants ${kc(cost)}.\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      userDoc.coins = clamp(userDoc.coins - cost);
      data.skills.push(id);
      const xp = xpReward(userDoc, 75);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `📚 Learned ${skill.emoji} ${skill.name}!\n`
        + '· · · · · · ·\n'
        + `🎁 Effect: ${skill.effect}\n💸 Cost: ${kc(cost)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20
  // ─────────────────────────────────────────────────────────
  {
    name: 'inventoryrpg',
    aliases: ['rpginv'],
    category: 'rpg',
    description: '🎒 RPG inventory - Potions, weapons from shop',
    usage: '!inventoryrpg',
    hint: 'Potions, gear and the rest of it. `!buy` brings more in, `!unequip` takes something off.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'inventoryrpg', async () => {
      await react('🎒');
      const inv = await getInv(userDoc.uid);
      const items = (inv.items || []).filter((i) => i.qty > 0);
      const data = rpg(userDoc);

      if (!items.length) {
        await reply(
          `🎒 EMPTY PACK\n`
          + '· · · · · · ·\n'
          + `Your RPG pack is empty.\n🛒 Gear lives in the black market: \`!shop\` — potions heal, swords win fights.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const NAMES = {
        sword: { emoji: '⚔️', name: 'iKON Sword' },
        shield: { emoji: '🛡️', name: 'Vault Shield' },
        potion: { emoji: '🧪', name: 'iKON Potion' },
        diamond: { emoji: '💎', name: 'K-Crystal Diamond' },
      };
      const lines = items.map((i) => {
        const meta = NAMES[i.itemId] || { emoji: '📦', name: i.itemId };
        const on = hasEquipped(userDoc, i.itemId) ? ' ⭐ EQUIPPED' : '';
        return `${meta.emoji} **${meta.name}** x${i.qty}${on}`;
      });

      await reply(
        `🎒 ${userDoc.name || 'Hunter'}'S RPG PACK\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n⚔️ Equip with \`!equip <item>\`, take off with \`!unequip <item>\`\n🧪 \`!heal\` drinks a potion\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 21
  // ─────────────────────────────────────────────────────────
  {
    name: 'equip',
    aliases: ['eq'],
    category: 'rpg',
    description: '⚔️ Equip sword/shield - Boost battle win chance',
    usage: '!equip <item>',
    hint: 'Equipping a sword and shield raises your battle win rate. Unequipped gear does nothing.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'equip', async () => {
      await react('⚔️');
      const data = rpg(userDoc);
      const itemId = String(args[0] || '').toLowerCase().trim();
      if (!['sword', 'shield'].includes(itemId)) {
        await reply(
          `❌ INVALID ITEM\n`
          + '· · · · · · ·\n'
          + `Usage: \`!equip <sword | shield>\` — potions are drunk, not equipped.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const inv = await getInv(userDoc.uid);
      const stack = (inv.items || []).find((i) => i.itemId === itemId && i.qty > 0);
      if (!stack) {
        await reply(
          `❌ DO NOT OWN\n`
          + '· · · · · · ·\n'
          + `You do not own a ${itemId}. Buy one in \`!shop\`.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.equipped.set(itemId, true);
      await save(userDoc);

      const names = { sword: '⚔️ iKON Sword', shield: '🛡️ Vault Shield' };
      await reply(
        `⚔️ Equipped ${names[itemId]}\n`
        + '· · · · · · ·\n'
        + `📊 Battle win chance is now ${Math.round(winChance(userDoc) * 100)}%.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22
  // ─────────────────────────────────────────────────────────
  {
    name: 'unequip',
    aliases: ['un'],
    category: 'rpg',
    description: '📦 Unequip gear',
    usage: '!unequip <item>',
    hint: 'Takes a piece of gear off and puts it back in the bag. The stats drop; the item does not disappear.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'unequip', async () => {
      await react('📦');
      const data = rpg(userDoc);
      const itemId = String(args[0] || '').toLowerCase().trim();
      if (!['sword', 'shield'].includes(itemId)) {
        await reply(
          `❌ INVALID ITEM\n`
          + '· · · · · · ·\n'
          + `Usage: \`!unequip <sword | shield>\`\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (!hasEquipped(userDoc, itemId)) {
        await reply(
          `📦 NOT EQUIPPED\n`
          + '· · · · · · ·\n'
          + `You are not wearing the ${itemId} anyway.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.equipped.set(itemId, false);
      await save(userDoc);

      await reply(
        `📦 GEAR STOWED\n`
        + '· · · · · · ·\n'
        + `Your ${itemId} is back in the bag.\n📊 Battle win chance back to ${Math.round(winChance(userDoc) * 100)}%.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 23
  // ─────────────────────────────────────────────────────────
  {
    name: 'boss',
    aliases: ['b'],
    category: 'rpg',
    description: '👹 Fight iKON Boss - Need lvl 5+, reward 10k if win',
    usage: '!boss',
    hint: 'The named bosses, level 5 and up, 10,000 for a win. The reward is real and so is the difficulty.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'boss', async () => {
      await react('👹');
      const level = userDoc.level || 1;
      if (level < 5) {
        await reply(
          `👹 CHAMBER LOCKED\n`
          + '· · · · · · ·\n'
          + `You need **Level 5+** and you are Level ${level}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const data = rpg(userDoc);
      const bosses = [
        { name: 'Klerk the Iron', emoji: '🤖', lvl: 10 },
        { name: 'Madame Vault', emoji: '🗝️', lvl: 20 },
        { name: 'Aphecks, Unbound', emoji: '👑', lvl: 40 },
      ];
      const boss = pick(bosses.filter((b) => b.lvl <= level + 15)) || bosses[0];

      data.stats.battles += 1;
      let chance = winChance(userDoc);
      if (level < boss.lvl) chance -= 0.1;
      chance = Math.max(0.2, chance);

      if (Math.random() < chance) {
        const coins = coinReward(userDoc, 10000);
        const xp = xpReward(userDoc, 500);
        data.stats.wins += 1;
        data.stats.bosses += 1;
        data.defending = null;
        await credit(userDoc, coins, 'game:boss_win', { boss: boss.name, level: boss.lvl });
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await save(userDoc);

        await reply(
          `👹 BOSS DOWN — ${boss.emoji} ${boss.name}\n`
          + '· · · · · · ·\n'
          + `Lv ${boss.lvl}\n📊 Win chance ${Math.round(chance * 100)}%\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 The chamber lights come back up. ${story()}`,
          event.messageID,
        );
        return;
      }

      const loss = lossPenalty(userDoc, 500);
      data.stats.losses += 1;
      data.defending = null;
      userDoc.coins = clamp((userDoc.coins || 0) - loss);
      await save(userDoc);

      await reply(
        `🩸 BOSS WINS — ${boss.emoji} ${boss.name}\n`
        + '· · · · · · ·\n'
        + `Lv ${boss.lvl}\n📊 Win chance ${Math.round(chance * 100)}% — it was not enough.\n💸 -${kc(loss)}\n👛 Wallet: ${kc(userDoc.coins)}\n🛡️ Equip gear, pick a stronger class, then go back in.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 24
  // ─────────────────────────────────────────────────────────
  {
    name: 'duel',
    aliases: ['du'],
    category: 'rpg',
    description: '🤺 Duel @user - Winner takes 1k from loser',
    usage: '!duel <user>',
    hint: 'Winner takes 1,000. Both sides stake before the fight — never after.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'duel', async () => {
      await react('🤺');
      const data = rpg(userDoc);
      const target = await targetOr(reply, event.messageID, args[0], event, 'duel', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Dueling yourself is a strong sign. Seek help at the academy clinic.', event.messageID);
        return;
      }

      const stake = 1000;
      if ((userDoc.coins || 0) < stake || (target.coins || 0) < stake) {
        await reply(`❌ Both hunters need ${kc(stake)} to duel.`, event.messageID);
        return;
      }

      // Both sides stake before the result is known — never direct coin writes.
      const a = await wager(userDoc, stake, 'game:duel_challenger');
      if (!a.ok) { await reply(a.reason, event.messageID); return; }
      const b = await wager(target, stake, 'game:duel_accept');
      if (!b.ok) {
        await wager(userDoc, stake, 'game:duel_refund');
        await reply(b.reason, event.messageID);
        return;
      }

      const odds = winChance(userDoc) + (data.stats.duelsWon - data.stats.duelsLost) * 0.02;
      const chance = Math.max(0.2, Math.min(0.85, odds));

      data.stats.battles += 1;
      if (Math.random() < chance) {
        data.stats.wins += 1;
        data.stats.duelsWon += 1;
        data.defending = null;
        await payout(userDoc, stake * 2, 'game:duel_win', { target: target.name });
        await save(userDoc);
        await recordLoss(target, 'game:duel_loss', stake);

        await reply(
          `🤺 **YOU WIN** vs ${target.name}!\n`
          + '· · · · · · ·\n'
          + `📊 Win chance ${Math.round(chance * 100)}%\n`
          + `💰 +${kc(stake * 2)} pot taken\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const loss = lossPenalty(userDoc, stake);
      data.stats.losses += 1;
      data.stats.duelsLost += 1;
      data.defending = null;
      await payout(target, stake * 2, 'game:duel_win', { target: userDoc.name });
      await save(userDoc);
      await recordLoss(userDoc, 'game:duel_loss', stake);

      await reply(
        `🤺 **YOU LOSE** to ${target.name}.\n`
        + '· · · · · · ·\n'
        + `📊 Win chance ${Math.round(chance * 100)}%\n`
        + `💸 -${kc(loss)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🩸 Duel record: ${num(data.stats.duelsWon)}W / ${num(data.stats.duelsLost)}L\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 25
  // ─────────────────────────────────────────────────────────
  {
    name: 'pvp',
    aliases: ['arena'],
    category: 'rpg',
    description: '⚔️ Arena fight - 200 entry, winner takes the purse',
    usage: '!pvp <user>',
    hint: 'Both fighters need 200 to enter. Victory pays a 600 purse; a defeat costs 400. Different stakes and odds from `!duel`.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'pvp', async () => {
      await react('⚔️');
      const data = rpg(userDoc);
      const target = await targetOr(reply, event.messageID, args[0], event, 'pvp', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ The arena does not accept fights against yourself.', event.messageID);
        return;
      }

      // The arena is a coin-flip with the loser paying a 200 entry fee.
      const entry = 200;
      if ((userDoc.coins || 0) < entry || (target.coins || 0) < entry) {
        await reply(`❌ Both fighters need ${kc(entry)} to enter the arena.`, event.messageID);
        return;
      }

      // Both sides stake before the result is known.
      const a = await wager(userDoc, entry, 'game:pvp_entry');
      if (!a.ok) { await reply(a.reason, event.messageID); return; }
      const b = await wager(target, entry, 'game:pvp_entry');
      if (!b.ok) {
        await wager(userDoc, entry, 'game:pvp_refund');
        await reply(b.reason, event.messageID);
        return;
      }

      const chance = Math.max(0.25, Math.min(0.8, winChance(userDoc)));
      data.stats.battles += 1;

      const roll = Math.random() < chance;
      if (roll) {
        const purse = entry * 2;
        data.stats.wins += 1;
        data.stats.duelsWon += 1;
        data.defending = null;
        await payout(userDoc, purse, 'game:pvp_win', { target: target.name });
        await save(userDoc);
        await recordLoss(target, 'game:pvp_loss', entry);

        await reply(
          `⚔️ **ARENA VICTORY** vs ${target.name}\n`
          + '· · · · · · ·\n'
          + `🏟️ Win chance ${Math.round(chance * 100)}%\n`
          + `💰 +${kc(purse)} purse\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 The crowd does not cheer for you. ${story()}`,
          event.messageID,
        );
        return;
      }

      const loss = lossPenalty(userDoc, entry * 2);
      data.stats.losses += 1;
      data.stats.duelsLost += 1;
      data.defending = null;
      await payout(target, purse, 'game:pvp_win', { target: userDoc.name });
      await save(userDoc);
      await recordLoss(userDoc, 'game:pvp_loss', entry);

      await reply(
        `🩸 **ARENA DEFEAT** vs ${target.name}\n`
        + '· · · · · · ·\n'
        + `🏟️ Win chance ${Math.round(chance * 100)}%\n`
        + `💸 -${kc(loss)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 The sand absorbs the blood and the crowd moves on. ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 26
  // ─────────────────────────────────────────────────────────
  {
    name: 'monster',
    aliases: ['monsters'],
    category: 'rpg',
    description: '👾 List monsters - From slime lvl1 to dragon lvl50',
    usage: '!monster',
    hint: 'The whole ladder, from a level 1 slime to a level 50 dragon. It says what is out there and what it wants.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'monster', async () => {
      await react('👾');
      const level = userDoc.level || 1;
      const lines = MONSTERS.map((m) => {
        const tag = m.level <= level ? '✅ huntable' : m.level <= level + 3 ? '⚠️ risky' : '🔒 locked';
        return `${m.emoji} **${m.name}** — Lv ${m.level} · ${kc(m.coin[0])}-${kc(m.coin[1])} · ${tag}`;
      });

      await reply(
        `👾 iKON BESTIARY (Level ${level})\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n⚔️ Fight one with \`!battle\`.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 27
  // ─────────────────────────────────────────────────────────
  {
    name: 'huntboss',
    aliases: ['hb'],
    category: 'rpg',
    description: '🐉 Hunt random boss - Scales with your level',
    usage: '!huntboss',
    hint: 'A random boss scaled to your level. No gate and no waiting, and a payout that scales with it.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'huntboss', async () => {
      await react('🐉');
      const level = userDoc.level || 1;
      const data = rpg(userDoc);

      const scale = rand(0, 5) * 5;
      const bossLevel = Math.max(1, level + scale);
      const bossPool = MONSTERS.filter((m) => Math.abs(m.level - bossLevel) <= 10);
      const boss = pick(bossPool.length ? bossPool : [MONSTERS[MONSTERS.length - 1]]);

      let chance = winChance(userDoc);
      if (bossLevel > level) chance -= 0.05 * Math.ceil((bossLevel - level) / 5);
      chance = Math.max(0.15, chance);

      data.stats.battles += 1;
      if (Math.random() < chance) {
        const coins = coinReward(userDoc, rand(2000, 5000) + bossLevel * 200);
        const xp = xpReward(userDoc, 200 + bossLevel * 10);
        data.stats.wins += 1;
        data.stats.bosses += 1;
        await credit(userDoc, coins, 'game:huntboss_win', { boss: boss.name, level: boss.level });
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await save(userDoc);

        await reply(
          `🐉 **SLAINED ${boss.emoji} ${boss.name}** (Lv ${boss.level})\n`
          + '· · · · · · ·\n'
          + `📊 Win chance ${Math.round(chance * 100)}%\n`
          + `💰 +${kc(coins)}\n`
          + `${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const loss = lossPenalty(userDoc, 600);
      data.stats.losses += 1;
      userDoc.coins = clamp((userDoc.coins || 0) - loss);
      const xp = xpReward(userDoc, 40);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `🩸 **${boss.emoji} ${boss.name} (Lv ${boss.level}) FLIES AWAY**\n`
        + '· · · · · · ·\n'
        + `📊 Win chance ${Math.round(chance * 100)}%\n`
        + `💸 -${kc(loss)}\n`
        + `${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
        + `🛡️ Gear and levels win hunts.\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 28
  // ─────────────────────────────────────────────────────────
  {
    name: 'healme',
    aliases: ['clinic'],
    category: 'rpg',
    description: '💉 Emergency heal - Free once per hour',
    usage: '!healme',
    hint: 'Free, once an hour, and it needs no potion. The rescue for when the shop is shut and you are out.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'healme', async () => {
      await react('💉');
      const left = claimLeft(userDoc, 'healme', 3600000);
      if (left > 0) {
        await reply(
          `💉 CLINIC BUSY\n`
          + '· · · · · · ·\n'
          + `The academy medic already patched you up.\n⏳ Free healing again in ${fmt.dur(Math.ceil(left / 1000))}.\n🧪 Or carry potions: \`!shop\` → \`!buy potion\`.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (!userDoc.timers) userDoc.timers = {};
      userDoc.timers.healme = new Date();
      const data = rpg(userDoc);
      data.stats.heals += 1;
      data.defending = null;
      await save(userDoc);

      await reply(
        `💉 FREE HEAL\n`
        + '· · · · · · ·\n'
        + `The academy medic did not charge you.\n🩹 Wounds closed, stance cleared.\n⏳ One free heal per hour.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 29
  // ─────────────────────────────────────────────────────────
  {
    name: 'stamina',
    aliases: ['sta'],
    category: 'rpg',
    description: '⚡ Your energy - Needed for adventures, refills 1 per 10min',
    usage: '!stamina',
    hint: 'The energy that missions and adventures spend. It refills one point every ten minutes, up to ten.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'stamina', async () => {
      await react('⚡');
      const data = rpg(userDoc);
      refreshStamina(userDoc);
      const cap = hasSkill(userDoc, 'swiftfoot') ? 11 : 10;
      await save(userDoc);

      const last = data.lastStamina ? new Date(data.lastStamina).getTime() : Date.now();
      const untilNext = Math.max(0, last + 10 * 60 * 1000 - Date.now());

      await reply(
        `⚡ STAMINA ${data.stamina}/${cap}\n`
        + '· · · · · · ·\n'
        + `${'▰'.repeat(data.stamina) + '▱'.repeat(Math.max(0, cap - data.stamina))}\n${data.stamina >= cap ? '✅ Fully rested. Go burn it on something.' : `⏳ +1 stamina in ${fmt.dur(Math.ceil(untilNext / 1000))}`}\n🥾 Spent by \`!adventure\` and \`!quest\`.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },
// ─────────────────────────────────────────────────────────
  // 33
  // ─────────────────────────────────────────────────────────
  {
    name: 'setbio',
    aliases: ['bio'],
    category: 'rpg',
    description: '📝 Set hunter biography - Shown in profile',
    usage: '!setbio <text>',
    hint: '120 characters, shown on your `!profile` card. It is the only free-form line you get.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'setbio', async () => {
      await react('📝');
      const text = args.join(' ').trim();
      if (!text) {
        await reply(
          `❌ USAGE\n`
          + '· · · · · · ·\n'
          + `!setbio <text> — 120 characters max.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      if (text.length > 120) {
        await reply(
          `❌ TOO LONG\n`
          + '· · · · · · ·\n'
          + `(${text.length}/120). Trim it.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      rpg(userDoc).bio = text;
      await save(userDoc);

      await reply(
        `📝 BIOGRAPHY UPDATED\n`
        + '· · · · · · ·\n'
        + `"${text}"\n👀 Visible on your \`!profile\` ID card.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 34
  // ─────────────────────────────────────────────────────────
  {
    name: 'title',
    aliases: ['titles'],
    category: 'rpg',
    description: "🏷️ Unlock titles - 'Slayer', 'Legend', 'God' at lvl milestones",
    usage: '!title',
    hint: 'Titles unlock at level milestones. The good ones are earned rather than bought, and they sit above your name.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'title', async () => {
      await react('🏷️');
      const data = rpg(userDoc);
      const level = userDoc.level || 1;
      const owned = data.titles;
      const lines = TITLES.map((t) => (
        `${owned.includes(t.title) ? '✅' : level >= t.level ? '🟡' : '🔒'} **${t.title}** — Level ${t.level}`
      ));

      await reply(
        `🏷️ TITLES (Level ${level})\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n🎖️ Earned: ${owned.length ? owned.join(', ') : 'none yet'}\n📖 Titles unlock automatically when you level up.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 35
  // ─────────────────────────────────────────────────────────
  {
    name: 'rpgstats',
    aliases: ['serverrpg'],
    category: 'rpg',
    description: '🌐 Academy stats - Total hunters, avg level, total battles',
    usage: '!rpgstats',
    hint: 'The academy as a whole: how many hunters, how far along they are, how much fighting has happened.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'rpgstats', async () => {
      await react('🌐');
      if (!mongo.isReady()) {
        await reply(
          `💾 CENSUS UNAVAILABLE\n`
          + '· · · · · · ·\n'
          + 'The city grid is down right now.\n'
          + `📖 ${story()}`,
          + `🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      const rows = await User.aggregate([
        {
          $group: {
            _id: null,
            hunters: { $sum: 1 },
            level: { $sum: '$level' },
            xp: { $sum: '$xp' },
            coins: { $sum: '$coins' },
            prestige: { $sum: '$prestige' },
            battles: { $sum: '$rpg.stats.battles' },
            wins: { $sum: '$rpg.stats.wins' },
            bosses: { $sum: '$rpg.stats.bosses' },
            classed: { $sum: { $cond: [{ $and: [{ $ifNull: ['$rpg.className', ''] }, { $ne: ['$rpg.className', ''] }] }, 1, 0] } },
          },
        },
      ]);
      const row = rows[0] || {};
      const hunters = clamp(row.hunters);
      const battles = clamp(row.battles);
      const avgLevel = hunters ? Math.floor(clamp(row.level) / hunters) : 0;
      const avgXp = hunters ? Math.floor(clamp(row.xp) / hunters) : 0;
      const winRate = battles ? Math.round((clamp(row.wins) / battles) * 100) : 0;

      await reply(
        `🌐 iKON ACADEMY CENSUS\n`
        + '· · · · · · ·\n'
        + `👥 Hunters enrolled: ${num(hunters)}\n📊 Average level: ${num(avgLevel)}\n✨ Average XP: ${num(avgXp)}\n⚔️ Total battles: ${num(battles)}\n🏆 Total wins: ${num(row.wins)}\n📉 Academy win rate: ${winRate}%\n👹 Bosses slain: ${num(row.bosses)}\n🎭 Hunters with a class: ${num(row.classed)}\n👑 Total prestiges: ${num(row.prestige)}\n💰 K-Cash in the academy: ${kc(row.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },
// ─────────────────────────────────────────────────────────
  // 35 · POKEMON — the wild ones
  // ─────────────────────────────────────────────────────────
  {
    name: 'pokemon',
    aliases: ['pokebot', 'pokespawn'],
    category: 'rpg',
    description: '🌿 Admin control for wild Pokemon spawns in this chat',
    usage: '!pokemon on | off | spawn',
    hint: 'One Pokemon every 15 minutes. Catch it by replying to its message with its name.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ api, args, event, reply, react }) => guard(reply, event.messageID, 'pokemon', async () => {
      if (!event.isGroup) {
        await reply('❌ Pokemon only spawn in group chats.', event.messageID);
        return;
      }
      const group = await pokeGroup(event);
      if (!group) {
        await reply('❌ The city grid is offline. Try again shortly.', event.messageID);
        return;
      }

      // No argument, or on/off: report and toggle.
      const want = onOff(args);
      if (want !== null) {
        if (group.pokemon.enabled === want) {
          await reply(
            `ℹ️ Pokemon are already ${yesNo(want)} here.
${currentLine(group)}`,
            event.messageID,
          );
          return;
        }
        group.pokemon.enabled = want;
        if (!want) {
          // Switching off clears the live spawn. Leaving it would let somebody
          // catch one that the admin had just turned off.
          group.pokemon.current = { id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '' };
        } else {
          // Turning on: start the clock now rather than waiting a full interval
          // from whenever this group was last seen, which could be days ago.
          group.pokemon.lastSpawnAt = new Date();
        }
        await pokeSave(group);
        await react(want ? '🌿' : '🚫');
        await reply(
          want
            ? `🌿 **POKEMON ARE ON.**
One every 20 minutes. Reply to its message with its name to catch it.
First spawn due in ${Math.round((Number(group.pokemon.intervalMs) || dex.DEFAULT_INTERVAL_MS) / 60000)} minutes.`
            : '🚫 Pokemon are off in this chat. Nothing will spawn.',
          event.messageID,
        );
        return;
      }

      // "spawn" posts one immediately, which is how an admin checks the setting
      // works without waiting a quarter of an hour.
      if (String(args[0] || '').toLowerCase() === 'spawn') {
        if (!group.pokemon.enabled) {
          await reply('❌ Pokemon are off here. Turn them on with `!pokemon on` first.', event.messageID);
          return;
        }
        if (pokemonSpawn.hasLiveSpawn(group)) {
          await reply(`ℹ️ ${currentLine(group)}`, event.messageID);
          return;
        }
        const p = await pokemonSpawn.spawnNow(api, group);
        if (!p) {
          await reply('❌ Could not post a spawn. Try again in a moment.', event.messageID);
          return;
        }
        await reply(`🌿 Posted a **${p.name}** on request.`, event.messageID);
        return;
      }

      // Bare !pokemon: status.
      const interval = Number(group.pokemon.intervalMs) || dex.DEFAULT_INTERVAL_MS;
      const last = group.pokemon.lastSpawnAt ? new Date(group.pokemon.lastSpawnAt) : null;
      // `dex.nextDue` reads the same two stamps the scheduler reads and clamps a
      // past date forward. Computing it here as `last + interval` is what made a
      // chat whose last spawn was a day ago print "next due: 1d 8h ago" — a
      // countdown to a moment already gone, on the line directly under "last
      // spawn: 1d 8h ago".
      const due = dex.nextDue(group.pokemon);
      // A group that has never spawned is due on the next tick, not in fifteen
      // minutes — saying otherwise here is how an admin talks themselves into
      // thinking the scheduler is asleep.
      const dueIn = !group.pokemon.enabled
        ? 'while they are off'
        : !due.dueAt ? 'any minute now' : ago(due.dueAt);
      // Behind by more than a second is not rounding, and saying so is more
      // useful than a countdown that implies the schedule was kept.
      const behind = due.overdueMs > 1000 ? `\n⚠️ Overdue by ${fmt.dur(due.overdueMs / 1000)} — the next tick posts it.` : '';
      await react('🌿');
      await reply(
        `🌿 **POKEMON IN THIS CHAT: ${yesNo(!!group.pokemon.enabled)}**\n`
        + '· · · · · · ·\n'
        + `⏱️ One every ${Math.round(interval / 60000)} minutes\n`
        + `🕐 Last spawn: ${ago(last)}\n`
        + `⏭️ Next due: ${dueIn}${behind}\n`
        + `🎯 ${currentLine(group)}\n`
        + '· · · · · · ·\n'
        + 'Turn it on or off with `!pokemon on` / `!pokemon off`.'
        + `${!group.pokemon.enabled || pokemonSpawn.mayPost(group) ? '' : '\n⚠️ The scheduler will not post here anyway: ' + toggles.evaluateGroup(group, pokemonSpawn.SWITCH.cmdName, pokemonSpawn.SWITCH.category).reason}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 36 · POKEMON DEX
  // ─────────────────────────────────────────────────────────
  {
    name: 'pokedex',
    aliases: ['dex'],
    category: 'rpg',
    description: '📖 Your Pokemon collection — who you have caught',
    usage: '!pokedex [rarity]',
    hint: 'Caught Pokemon are kept here. They are a collection, not pets — nothing can attack them.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, event, userDoc, reply, react, api }) => guard(reply, event.messageID, 'pokedex', async () => {
      await react('📖');
      const owned = Array.isArray(userDoc.dex) ? userDoc.dex : [];
      const total = dex.POKEMON.length;
      const want = String(args[0] || '').toLowerCase().trim();

      if (want && !dex.TIER_BY_KEY.has(want)) {
        await reply(
          `❓ NO SUCH RARITY\n`
          + '· · · · · · ·\n'
          + `Try: ${dex.TIERS.map((t) => `\`${t.key}\``).join(', ')}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const rows = want
        ? dex.POKEMON.filter((p) => p.rarity === want)
        : dex.POKEMON;

      const lines = [];
      for (const p of rows) {
        const got = owned.includes(p.id);
        lines.push(got ? `${dex.tier(p).symbol} **${p.name}** · ${dex.typeLabel(p)}` : `${dex.tier(p).symbol} \`#${String(p.id).padStart(3, '0')}\` — not caught`);
      }

      const tier = want ? dex.TIER_BY_KEY.get(want) : null;
      const header = tier
        ? `${tier.symbol} **${tier.label.toUpperCase()}** — ${rows.filter((p) => owned.includes(p.id)).length}/${rows.length}`
        : `📖 **YOUR POKEDEX — ${owned.length}/${total}**`;

      await reply(
        `${header}\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n· · · · · · ·\n🎯 ${num(userDoc.pokemonCaught || 0)} caught in total${owned.length < total ? ` · ${total - owned.length} still out there` : ' · **COMPLETE**'}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },
// ─────────────────────────────────────────────────────────
  // 39$  — seed the boss table (owner only)
  // ─────────────────────────────────────────────────────────
  {
    name: 'bossseed',
    aliases: ['seedbosses', 'bossreset'],
    category: 'rpg',
    description: '🐉 Seed the boss table with the city roster (owner only)',
    usage: '!bossseed',
    hint: 'Owner only. Fills the boss table with the city roster, so a fresh deploy has something to fight.',
    cooldown: 60,
    permission: 'owner',
    execute: async ({ args, reply, react, event, config, api }) => guard(reply, event.messageID, 'bossseed', async () => {
      await react('🐉');
      const Boss = require('../models/Boss');
      const Bosses = [
        { name: 'The Sewer King', emoji: '🐀', level: 5, power: 500, location: 'The Flooded Drain', loot: 'Crown of the Rat King', respawnMs: 0 },
        { name: 'Gutter Hound Alpha', emoji: '🐕', level: 8, power: 900, location: 'Alleyways', loot: 'Hound Collar', respawnMs: 0 },
        { name: 'Trash Goose Overlord', emoji: '🪿', level: 12, power: 1600, location: 'The Dump', loot: 'Golden Feather', respawnMs: 0 },
        { name: 'Alley Cat Matriarch', emoji: '🐈‍⬛', level: 18, power: 2600, location: 'Rooftops', loot: 'Nine Lives Charm', respawnMs: 0 },
        { name: 'Ironclad Golem', emoji: '🛡️', level: 25, power: 4200, location: 'The Old Foundry', loot: 'Golem Core', respawnMs: 0 },
        { name: 'Crimson Dragon', emoji: '🐉', level: 40, power: 9000, location: 'Mount Ember', loot: 'Dragon Scale', respawnMs: 0 },
        { name: 'The Klerk', emoji: '👤', level: 99, power: 50000, location: 'City Hall', loot: 'The Crown', respawnMs: 0 },
      ];
      const force = /^reset|force|all/i.test(String(args[0] || '').trim());
      let count = 0;
      for (const b of Bosses) {
        // eslint-disable-next-line no-await-in-loop
        const existing = await Boss.findOne({ name: b.name }).lean();
        if (existing && !force) continue;
        if (existing && force) {
          // eslint-disable-next-line no-await-in-loop
          await Boss.deleteOne({ _id: existing._id });
        }
        // eslint-disable-next-line no-await-in-loop
        await Boss.create(b);
        count += 1;
      }
      await reply(
        `🐉 BOSS TABLE SEEDED\n`
        + '· · · · · · ·\n'
        + `${count} boss${count === 1 ? '' : 'es'} in the roster\n📖 Try \`${config.PREFIX}bossboard\` to see them ranked.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // A BATTLE, WITHOUT THE BATTLE
  // ─────────────────────────────────────────────────────────
  {
    name: 'simulate',
    aliases: ['preview', 'odds'],
    category: 'rpg',
    description: '🔮 Run a battle on paper — your odds, the payoff, and what would improve it',
    usage: '!simulate',
    hint: 'Nothing is rolled, nothing is spent, nothing is saved. It is the same maths `!battle` uses.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'simulate', async () => {
      await react('🔮');
      const data = rpg(userDoc);
      const chance = winChance(userDoc);
      const pool = MONSTERS.filter((m) => m.level <= (userDoc.level || 1) + 3);
      const faces = pool.length ? pool : MONSTERS.slice(0, 1);

      // The same band `!battle` rolls inside, with the same multipliers on it.
      const low = coinReward(userDoc, 500);
      const high = coinReward(userDoc, 2000);
      const loss = lossPenalty(userDoc, 100);

      // What is still on the table, and what each of those things is worth.
      // Written as the same numbers winChance() adds, so the advice cannot
      // drift away from the maths.
      const gains = [];
      if (data.className !== 'warrior') gains.push('⚔️ Be a Warrior — +10% win chance (`!selectclass warrior`)');
      if (!hasSkill(userDoc, 'powerstrike')) gains.push('💥 Power Strike — +10% win chance (`!learn powerstrike`)');
      if (!hasEquipped(userDoc, 'sword')) gains.push('🗡️ A sword — +8% win chance (`!equip sword`)');
      if (!hasEquipped(userDoc, 'shield')) gains.push('🛡️ A shield — +4% win chance (`!equip shield`)');

      const facesLine = faces
        .map((m) => `${m.emoji} ${m.name} (Lv ${m.level})`)
        .join(' · ');

      await reply(
        `🔮 BATTLE SIMULATION\n`
        + '· · · · · · ·\n'
        + `🎯 Win chance: ${Math.round(chance * 100)}%\n👾 You can face: ${facesLine}\n💰 Win: ${kc(low)} – ${kc(high)} and ${xpReward(userDoc, 100)} XP\n💸 Lose: -${kc(loss)} and ${xpReward(userDoc, 20)} XP\n${gains.length ? `🛠️ Still on the table:\n${gains.map((g) => `• ${g}`).join('\n')}` : '✅ You have everything that moves this number.'}\n📖 Nothing was rolled, nothing was spent, nothing was saved.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // THE MENTOR
  // ─────────────────────────────────────────────────────────
  {
    name: 'mentor',
    aliases: ['nextstep', 'whatnext', 'advisor'],
    category: 'rpg',
    description: '🧙 Your academy mentor — the free progress you are leaving on the table',
    usage: '!mentor',
    hint: 'Reads your profile and names the one thing worth doing next. It never spends anything for you.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'mentor', async () => {
      await react('🧙');
      const data = rpg(userDoc);
      const tips = [];

      // The claim timers first: free money beats everything else. The weekly and
      // the monthly come last — they are real, but they are rarely ready, and a
      // list that always starts with them is a list nobody reads.
      if (!claimLeft(userDoc, 'daily', 86400000)) tips.push('💰 `!claim daily` is ready — the largest free payout in the city.');
      if (!claimLeft(userDoc, 'hourly', 3600000)) tips.push('⏰ `!claim hourly` is ready — smaller, but still free.');

      // Then the things that are worth nothing but cost everything.
      if (!data.className) tips.push('🎭 You have no class. `!class` — the Warrior carries +10% on every battle.');
      if (!data.skills.length) tips.push('🔮 You know no skills. `!learn powerstrike` — 5,000 K-Cash for +10% win chance.');
      if (!hasEquipped(userDoc, 'sword')) tips.push('🗡️ Your hands are empty. `!equip sword` — +8% win chance.');
      if (data.stamina >= 3) tips.push(`⚡ ${data.stamina} stamina is sitting there. !dailyquest and !adventure spend it.`);
      if (!data.stats.battles) tips.push('⚔️ You have never fought. `!battle` — 60% before any gear at all.');

      // The next title, because it is the only thing that tells a hunter how
      // close the next level actually is.
      const nextTitle = TITLES.find((t) => (userDoc.level || 1) < t.level);
      if (nextTitle) {
        const away = nextTitle.level - (userDoc.level || 1);
        tips.push(`🏷️ "${nextTitle.title}" unlocks at level ${nextTitle.level} — ${away} level${away === 1 ? '' : 's'} away.`);
      }

      // A vault nobody uses is money waiting to be robbed.
      if (clamp(userDoc.bank) <= 0 && clamp(userDoc.coins) > 0) {
        tips.push('🏦 Your vault is empty. `!deposit` — robbers cannot touch what is inside it.');
      }

      if (!claimLeft(userDoc, 'weekly', 604800000)) tips.push('📅 `!claim weekly` is ready.');
      if (!claimLeft(userDoc, 'monthly', 2592000000)) tips.push('🗓️ `!claim monthly` is ready.');

      const lines = tips.length
        ? tips.slice(0, 6).map((t) => `• ${t}`)
        : ['• Nothing pressing. You have claimed everything and equipped everything. Go and win a fight.'];

      await reply(
        `🧙 THE MENTOR SAYS\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n${tips.length > 6 ? `· · · · · · ·\n…and ${tips.length - 6} more. Come back tomorrow.\n` : ''}📖 The mentor never spends your money for you.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Premium coin — money exchange
  // ─────────────────────────────────────────────────────────
  {
    name: 'coinbuy',
    aliases: ['buycoin'],
    category: 'economy',
    description: '💱 Buy premium coins with money — 10,000 money per coin',
    usage: '!coinbuy <amount>',
    hint: 'Spend money to buy premium coins. 1 coin costs 10,000 money. Minimum 1 coin.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinbuy', async () => {
      await react('💱');
      const amount = Number(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!coinbuy <amount>` — amount must be at least 1 coin.', event.messageID);
        return;
      }
      const cost = amount * 10000;
      if (clamp(userDoc.money || 0) < cost) {
        await reply(
          `💸 Buying ${amount} coin${amount > 1 ? 's' : ''} costs ${kc(cost)} money.\n`
          + `👛 You have ${kc(clamp(userDoc.money || 0))}.\n`
          + `💡 Short ${kc(clamp(cost - (userDoc.money || 0)))}.\n`,
          event.messageID,
        );
        return;
      }
      userDoc.money = clamp(userDoc.money || 0) - cost;
      userDoc.coin = clamp((userDoc.coin || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'coin:buy', -cost, userDoc.money, { coins: amount, rate: 10000 });
      await ledger(userDoc.uid, 'coin:acquire', amount, userDoc.coin, { money: cost });

      await reply(
        `💱 **Bought ${amount} coin${amount > 1 ? 's' : ''}!**\n`
        + '· · · · · · ·\n'
        + `🪙 Coins: ${num(clamp(userDoc.coin))}\n`
        + `💰 Money: ${kc(clamp(userDoc.money))}\n`
        + `💸 Spent: ${kc(cost)}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'coinsell',
    aliases: ['sellcoin'],
    category: 'economy',
    description: '💱 Sell premium coins back for money — 1 coin = 10,000 money',
    usage: '!coinsell <amount>',
    hint: 'Sell premium coins for money at the same 10,000:1 rate. Minimum 1 coin.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinsell', async () => {
      await react('💱');
      const amount = Number(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!coinsell <amount>` — amount must be at least 1 coin.', event.messageID);
        return;
      }
      if (clamp(userDoc.coin || 0) < amount) {
        await reply(
          `❌ You only have ${num(clamp(userDoc.coin || 0))} coin${clamp(userDoc.coin || 0) > 1 ? 's' : ''}.\n`,
          event.messageID,
        );
        return;
      }
      const gain = amount * 10000;
      userDoc.coin = clamp(userDoc.coin || 0) - amount;
      userDoc.money = clamp(userDoc.money || 0) + gain;
      await save(userDoc);
      await ledger(userDoc.uid, 'coin:sell', amount, userDoc.coin, { money: gain, rate: 10000 });
      await ledger(userDoc.uid, 'coin:redeem', gain, userDoc.money, { coins: amount });

      await reply(
        `💱 **Sold ${amount} coin${amount > 1 ? 's' : ''}!**\n`
        + '· · · · · · ·\n'
        + `🪙 Coins: ${num(clamp(userDoc.coin))}\n`
        + `💰 Money: ${kc(clamp(userDoc.money))}\n`
        + `💰 Gained: ${kc(gain)}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Premium coin — leaderboard
  // ─────────────────────────────────────────────────────────
  {
    name: 'coinleaderboard',
    aliases: ['coinlb', 'topcoin'],
    category: 'economy',
    description: '🏆 Top premium coin holders in iKON City',
    usage: '!coinleaderboard',
    hint: 'Ranked by premium coin balance — the hardest currency in the city.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'coinleaderboard', async () => {
      await react('🏆');
      if (!mongo.isReady()) {
        await reply('💾 The city grid is down right now.', event.messageID);
        return;
      }

      const top = await User.find({})
        .sort({ coin: -1, coins: -1 })
        .limit(10)
        .lean();

      if (!top.length || top.every((u) => clamp(u.coin || 0) <= 0)) {
        await reply('🪙 No one holds premium coins yet. Be the first with `!coinbuy`.', event.messageID);
        return;
      }

      // Build rows for canvas card
      const rows = top.map((u, i) => ({
        rank: i + 1,
        uid: String(u.uid),
        name: u.name || 'Unknown',
        coin: clamp(u.coin || 0),
      }));

      const card = await cards.coinLeaderboardCard({ rows, api });
      if (card) {
        const topLine = rows[0];
        const moneyEq = topLine.coin * 10000;
        await reply({
          body: `🪙 **COIN KINGS** — ${rows.length} top premium coin holders.\n`
            + `👑 #1: ${topLine.name} — 🪙 ${num(topLine.coin)} (≈ ${kc(moneyEq)})\n`,
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      // Text fallback when canvas is unavailable.
      const medals = ['🥇', '🥈', '🥉'];
      const lines = top.map((u, i) => {
        const name = u.name || 'Unknown';
        const coins = clamp(u.coin || 0);
        const moneyEq = coins * 10000;
        return `${medals[i] || `${i + 1}.`} ${name} — 🪙 ${num(coins)} (≈ ${kc(moneyEq)})`;
      }).join('\n');

      await reply(
        `🏆 **PREMIUM COIN LEADERBOARD**\n`
        + '· · · · · · ·\n'
        + `${lines}\n`
        + `💱 1 coin = 10,000 money\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // General economy — bank, pay, payday, loans
  // ─────────────────────────────────────────────────────────
  {
    name: 'bank',
    aliases: ['vault', 'balance'],
    category: 'economy',
    description: '🏦 View your bank vault — robbers cannot touch what is inside',
    usage: '!bank',
    hint: 'Your bank vault holds money safely. Deposit with !deposit, withdraw with !withdraw.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bank', async () => {
      await react('🏦');
      const gtaMoney = (userDoc.gta && userDoc.gta.money) || 0;
      await reply(
        `🏦 **BANK VAULT**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet money: ${kc(clamp(userDoc.money || 0))}\n`
        + `🏦 Bank vault: ${kc(clamp(userDoc.bank || 0))}\n`
        + `🚗 GTA purse: ${kc(gtaMoney)}\n`
        + `💸 Total: ${kc(clamp(userDoc.money || 0) + clamp(userDoc.bank || 0) + gtaMoney)}\n`
        + `🪙 Premium coins: ${num(clamp(userDoc.coin || 0))}\n`
        + `📖 ${story()}`,
        + `🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'deposit',
    aliases: ['save', 'stash'],
    category: 'economy',
    description: '🏦 Deposit money into your bank vault — safe from robbers',
    usage: '!deposit <amount>',
    hint: 'Move money from your wallet into the bank. Banked money cannot be stolen by !rob.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'deposit', async () => {
      await react('🏦');
      const amount = Number(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!deposit <amount>`', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }
      userDoc.money = clamp(userDoc.money - amount);
      userDoc.bank = clamp(userDoc.bank || 0) + amount;
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:deposit', -amount, clamp(userDoc.money), { to: 'bank' });

      await reply(
        `🏦 **Deposited ${kc(amount)} into your bank vault.**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `🏦 Bank: ${kc(clamp(userDoc.bank))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'withdraw',
    aliases: ['takeout', 'cashout'],
    category: 'economy',
    description: '🏦 Withdraw money from your bank vault',
    usage: '!withdraw <amount>',
    hint: 'Move money from your bank vault back to your wallet. Withdrawn money can be stolen.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'withdraw', async () => {
      await react('🏦');
      const amount = Number(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!withdraw <amount>`', event.messageID);
        return;
      }
      if (clamp(userDoc.bank || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.bank || 0))} in the bank.`, event.messageID);
        return;
      }
      userDoc.bank = clamp(userDoc.bank - amount);
      userDoc.money = clamp(userDoc.money || 0) + amount;
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:withdraw', amount, clamp(userDoc.money), { from: 'bank' });

      await reply(
        `🏦 **Withdrew ${kc(amount)} from your bank vault.**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `🏦 Bank: ${kc(clamp(userDoc.bank))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'pay',
    aliases: ['send', 'give', 'coinpay'],
    category: 'economy',
    description: '💸 Send money or premium coins to another hunter',
    usage: '!pay <user> <amount> [coin]',
    hint: 'Transfer K-Cash from your wallet to another hunter. Add `coin` to send premium coins instead.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pay', async () => {
      await react('💸');
      if (!args[0] || !args[1]) {
        await reply('❌ Usage: `!pay <user> <amount> [coin]`', event.messageID);
        return;
      }
      const lastArg = String(args[args.length - 1]).toLowerCase();
      const isCoin = lastArg === 'coin';
      const amount = Number(isCoin ? args[args.length - 2] : args[args.length - 1]);
      if (!amount || amount < 1) {
        await reply('❌ Amount must be at least 1.', event.messageID);
        return;
      }
      const targetRef = args.slice(0, isCoin ? -2 : -1).join(' ');

      const target = await targetOr(reply, event.messageID, targetRef, event, 'pay', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot pay yourself.', event.messageID);
        return;
      }

      if (isCoin) {
        if (clamp(userDoc.coin || 0) < amount) {
          await reply(`❌ You only have ${num(clamp(userDoc.coin || 0))} coin${clamp(userDoc.coin || 0) > 1 ? 's' : ''}.`, event.messageID);
          return;
        }
        userDoc.coin = clamp(userDoc.coin - amount);
        target.coin = clamp((target.coin || 0) + amount);
        await save(userDoc);
        await save(target);
        await ledger(userDoc.uid, 'economy:pay_coin', -amount, clamp(userDoc.coin), { to: String(target.uid) });
        await ledger(String(target.uid), 'economy:receive_coin', amount, clamp(target.coin), { from: String(userDoc.uid) });

        await reply(
          `💸 **Sent ${amount} coin${amount > 1 ? 's' : ''} to ${target.name}!**\n`
          + '· · · · · · ·\n'
          + `🪙 Your coins: ${num(clamp(userDoc.coin))}\n`
          + `🪙 ${target.name}'s coins: ${num(clamp(target.coin))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        if (clamp(userDoc.money || 0) < amount) {
          await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
          return;
        }
        userDoc.money = clamp(userDoc.money - amount);
        target.money = clamp((target.money || 0) + amount);
        await save(userDoc);
        await save(target);
        await ledger(userDoc.uid, 'economy:pay', -amount, clamp(userDoc.money), { to: String(target.uid) });
        await ledger(String(target.uid), 'economy:receive', amount, clamp(target.money), { from: String(userDoc.uid) });

        await reply(
          `💸 **Sent ${kc(amount)} to ${target.name}!**\n`
          + '· · · · · · ·\n'
          + `💰 Your wallet: ${kc(clamp(userDoc.money))}\n`
          + `💰 ${target.name}'s wallet: ${kc(clamp(target.money))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'payday',
    aliases: ['collect', 'income'],
    category: 'economy',
    description: '📅 Claim passive income from businesses and properties',
    usage: '!payday',
    hint: 'Collect income from every business and property you own. Cooldown: 1 hour.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'payday', async () => {
      await react('📅');

      let total = 0;
      const bizs = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
      const props = userDoc.property && userDoc.property.owned ? userDoc.property.owned : [];

      for (const b of bizs) {
        const income = clamp((b && b.income) || 0);
        total += income;
      }
      for (const p of props) {
        const income = clamp((p && p.income) || 0);
        total += income;
      }

      userDoc.money = clamp((userDoc.money || 0) + total);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:payday', total, clamp(userDoc.money), { businesses: bizs.length, properties: props.length });

      await reply(
        `📅 **PAYDAY CLAIMED**\n`
        + '· · · · · · ·\n'
        + `🏢 Businesses: ${num(bizs.length)}\n`
        + `🏠 Properties: ${num(props.length)}\n`
        + `💰 Income: ${kc(total)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'loan',
    aliases: ['borrow', 'credit'],
    category: 'economy',
    description: '💳 Borrow money from the city — with interest',
    usage: '!loan <amount>',
    hint: 'Borrow money now, pay it back later. Interest accrues daily. Max loan: 50,000.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'loan', async () => {
      await react('💳');
      const amount = Number(args[0]);
      if (!amount || amount < 2500) {
        await reply('❌ Minimum loan is 2,500 K-Cash.', event.messageID);
        return;
      }
      if (amount > 50000) {
        await reply('❌ Maximum loan is 50,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.loan && userDoc.loan.amount || 0) > 0) {
        await reply(`❌ You already owe ${kc(clamp(userDoc.loan.owed || 0))}. Pay it back first with !repay.`, event.messageID);
        return;
      }

      const rate = 0.05;
      const owed = Math.floor(amount * (1 + rate));
      const dueAt = new Date(Date.now() + 7 * 86400000); // 7 days

      userDoc.loan.amount = amount;
      userDoc.loan.owed = owed;
      userDoc.loan.rate = rate;
      userDoc.loan.takenAt = new Date();
      userDoc.loan.dueAt = dueAt;
      userDoc.money = clamp((userDoc.money || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:loan', amount, clamp(userDoc.money), { owed, dueAt });

      await reply(
        `💳 **LOAN APPROVED**\n`
        + '· · · · · · ·\n'
        + `💰 Borrowed: ${kc(amount)}\n`
        + `📈 Interest: ${kc(Math.floor(amount * rate))} / day (5%)\n`
        + `💸 Total owed: ${kc(owed)}\n`
        + `📅 Due: ${dueAt.toLocaleDateString()}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 Repay with !repay before the due date or the city takes what it is owed.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'debt',
    aliases: ['owed', 'loans'],
    category: 'economy',
    description: '💳 View your outstanding loans and interest',
    usage: '!debt',
    hint: 'See how much you owe the city, the interest rate, and when repayment is due.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'debt', async () => {
      await react('💳');
      const loan = userDoc.loan || {};
      if (!loan.amount || loan.amount <= 0) {
        await reply('💳 **No outstanding debt.** You owe the city nothing.', event.messageID);
        return;
      }
      const now = Date.now();
      const dueAt = loan.dueAt ? new Date(loan.dueAt).getTime() : 0;
      const overdue = dueAt > 0 && now > dueAt;
      const interestDue = overdue ? Math.floor(loan.amount * loan.rate) : 0;

      await reply(
        `💳 **OUTSTANDING DEBT**\n`
        + '· · · · · · ·\n'
        + `💰 Principal: ${kc(clamp(loan.amount))}\n`
        + `💸 Total owed: ${kc(clamp(loan.owed || 0))}\n`
        + `📈 Interest rate: ${(loan.rate * 100).toFixed(0)}% per day\n`
        + `📅 Due: ${loan.dueAt ? new Date(loan.dueAt).toLocaleDateString() : 'N/A'}\n`
        + (overdue ? `⚠️ OVERDUE — ${kc(interestDue)} additional interest today.` : '✅ Current — repay with !repay.') + '\n'
        + `👛 Wallet: ${kc(clamp(userDoc.money || 0))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'repay',
    aliases: ['payloan', 'settle'],
    category: 'economy',
    description: '💳 Repay part or all of your city loan',
    usage: '!repay <amount>',
    hint: 'Repay your loan. Pay the full amount to clear the debt, or part to reduce the principal.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'repay', async () => {
      await react('💳');
      const amount = Number(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!repay <amount>`', event.messageID);
        return;
      }
      const loan = userDoc.loan || {};
      if (!loan.amount || loan.amount <= 0) {
        await reply('❌ You have no outstanding loan.', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }

      const repayAmount = Math.min(amount, clamp(loan.owed || 0));
      userDoc.money = clamp(userDoc.money - repayAmount);
      loan.owed = clamp(loan.owed - repayAmount);
      loan.amount = clamp(loan.amount - repayAmount);
      if (loan.owed <= 0) {
        loan.amount = 0;
        loan.owed = 0;
        loan.takenAt = null;
        loan.dueAt = null;
      }
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:repay', -repayAmount, clamp(userDoc.money), { remaining: clamp(loan.owed) });

      if (loan.owed <= 0) {
        await reply(
          `💳 **LOAN PAID IN FULL**\n`
          + '· · · · · · ·\n'
          + `💰 Repaid: ${kc(repayAmount)}\n`
          + `✅ Debt cleared — the city owns you nothing.\n`
          + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await reply(
          `💳 **LOAN PAYMENT ACCEPTED**\n`
          + '· · · · · · ·\n'
          + `💰 Repaid: ${kc(repayAmount)}\n`
          + `💸 Still owed: ${kc(clamp(loan.owed))}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },


  {
    name: 'coinflip',
    aliases: ['flip'],
    category: 'economy',
    description: '🪙 Coinflip — double or nothing on K-Cash',
    usage: '!coinflip <amount>',
    hint: '50/50 chance to double your bet. Lose it all on tails.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinflip', async () => {
      await react('🪙');
      const amount = Number(args[0]);
      if (!amount || amount < 500) {
        await reply('❌ Minimum bet is 500 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:coinflip');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const win = Math.random() < 0.5;
      if (win) {
        const payout = amount * 2;
        await payout(userDoc, payout, 'casino:coinflip_win');
        await reply(
          `🪙 **COINFLIP — YOU WON!**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Payout: ${kc(payout)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:coinflip_loss', amount);
        await reply(
          `🪙 **COINFLIP — YOU LOST**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'slots',
    aliases: ['slotmachine'],
    category: 'economy',
    description: '🎰 Slot machine — tiered payouts on K-Cash',
    usage: '!slots <amount>',
    hint: 'Spin the reels. Three sevens pay 50x, three bars pay 20x, three fruits pay 5x.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'slots', async () => {
      await react('🎰');
      const amount = Number(args[0]);
      if (!amount || amount < 500) {
        await reply('❌ Minimum bet is 500 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:slots');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const symbols = ['🍒', '🍋', '🍊', '🍇', '🔔', '⭐', '7️⃣'];
      const r1 = symbols[Math.floor(Math.random() * symbols.length)];
      const r2 = symbols[Math.floor(Math.random() * symbols.length)];
      const r3 = symbols[Math.floor(Math.random() * symbols.length)];

      let mult = 0;
      if (r1 === r2 && r2 === r3) {
        if (r1 === '7️⃣') mult = 50;
        else if (r1 === '⭐') mult = 20;
        else if (r1 === '🔔') mult = 10;
        else mult = 5;
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        mult = 2;
      }

      const win = mult > 0;
      const payout = win ? Math.floor(amount * mult) : 0;

      if (win) {
        await payout(userDoc, payout, 'casino:slots_win');
        await reply(
          `🎰 **SLOTS — ${r1} ${r2} ${r3}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Multiplier: ×${mult}\n`
          + `🎉 Payout: ${kc(payout)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:slots_loss', amount);
        await reply(
          `🎰 **SLOTS — ${r1} ${r2} ${r3}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'roulette',
    aliases: ['wheel'],
    category: 'economy',
    description: '🎡 Roulette — bet on red/black or a number',
    usage: '!roulette <amount> <red|black|number>',
    hint: 'Red/black pays 2x, a single number pays 35x. 0 is green and loses all color bets.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'roulette', async () => {
      await react('🎡');
      const amount = Number(args[0]);
      if (!amount || amount < 500) {
        await reply('❌ Minimum bet is 500 K-Cash.', event.messageID);
        return;
      }
      const bet = String(args[1] || '').toLowerCase();
      if (!bet) {
        await reply('❌ Usage: `!roulette <amount> <red|black|number>`', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:roulette');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const roll = Math.floor(Math.random() * 37); // 0-36
      const redNumbers = [1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36];
      const isRed = redNumbers.includes(roll);
      const isBlack = roll !== 0 && !isRed;

      let win = false;
      let mult = 0;
      if (bet === 'red' && isRed) { win = true; mult = 2; }
      else if (bet === 'black' && isBlack) { win = true; mult = 2; }
      else if (!isNaN(Number(bet)) && Number(bet) === roll) { win = true; mult = 35; }

      const color = roll === 0 ? '🟢' : (isRed ? '🔴' : '⚫');
      const payout = win ? Math.floor(amount * mult) : 0;

      if (win) {
        await payout(userDoc, payout, 'casino:roulette_win');
        await reply(
          `🎡 **ROULETTE — ${color} ${roll}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)} on ${bet}\n`
          + `💸 Multiplier: ×${mult}\n`
          + `🎉 Payout: ${kc(payout)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:roulette_loss', amount);
        await reply(
          `🎡 **ROULETTE — ${color} ${roll}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)} on ${bet}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'blackjack',
    aliases: ['bj', '21'],
    category: 'economy',
    description: '🃏 Blackjack — beat the dealer to 21',
    usage: '!blackjack <amount>',
    hint: 'You get two cards. Hit or stand. Beat the dealer without busting. Blackjack pays 3:2.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'blackjack', async () => {
      await react('🃏');
      const amount = Number(args[0]);
      if (!amount || amount < 500) {
        await reply('❌ Minimum bet is 500 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:blackjack');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const draw = () => Math.floor(Math.random() * 11) + 1; // 1-11
      let player = draw() + draw();
      let dealer = draw() + draw();

      // Simple auto-play: player stands on 17+, dealer stands on 17+
      while (player < 17) player += draw();
      while (dealer < 17) dealer += draw();

      let win = false;
      let mult = 1;
      if (player > 21) {
        win = false; // bust
      } else if (dealer > 21) {
        win = true; mult = 2; // dealer busts
      } else if (player > dealer) {
        win = true; mult = 2;
      } else if (player === dealer) {
        win = false; mult = 1; // tie = house wins
      } else {
        win = false; // dealer wins
      }

      const payout = win ? Math.floor(amount * mult) : 0;
      const blackjack = player === 21 && (draw() + draw()) === 21; // simplified

      if (win) {
        await payout(userDoc, payout, 'casino:blackjack_win');
        await reply(
          `🃏 **BLACKJACK — YOU ${player > 21 ? 'BUSTED' : 'WON'}**\n`
          + '· · · · · · ·\n'
          + `🃏 Your hand: ${player}\n`
          + `🃏 Dealer: ${dealer}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Payout: ${kc(payout)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:blackjack_loss', amount);
        await reply(
          `🃏 **BLACKJACK — YOU LOST**\n`
          + '· · · · · · ·\n'
          + `🃏 Your hand: ${player}\n`
          + `🃏 Dealer: ${dealer}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },


  // ─────────────────────────────────────────────────────────
  // Street crime — armored truck
  // ─────────────────────────────────────────────────────────
  {
    name: 'armoredtruck',
    aliases: ['armored', 'truck'],
    category: 'economy',
    description: '🚛 Hijack an armored truck — big money, high risk',
    usage: '!armoredtruck',
    hint: 'Stop an armored truck and take the cash. 35% chance of getting caught and paying a fine.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'armoredtruck', async () => {
      await react('🚛');

      const roll = Math.random();
      if (roll < 0.35) {
        const fine = Math.floor((userDoc.money || 0) * 0.25);
        userDoc.money = clamp(userDoc.money - fine);
        await save(userDoc);
        await ledger(userDoc.uid, 'economy:truck_bust', -fine, clamp(userDoc.money), { fine });

        await reply(
          `🚛 **ARMORED TRUCK — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The cops were waiting.\n`
          + `💸 Fine: ${kc(fine)} (25% of wallet)\n`
          + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const haul = Math.floor(Math.random() * 22001) + 8000; // 8000-30000
      userDoc.money = clamp((userDoc.money || 0) + haul);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:armoredtruck', haul, clamp(userDoc.money), { haul });

      await reply(
        `🚛 **ARMORED TRUCK — CLEAN GETAWAY**\n`
        + '· · · · · · ·\n'
        + `💰 Haul: ${kc(haul)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // City services — insurance, pension, charity, investment
  // ─────────────────────────────────────────────────────────
  {
    name: 'insurance',
    aliases: ['insure', 'protect'],
    category: 'economy',
    description: '🛡️ Insure your wallet money against robbery loss',
    usage: '!insurance <amount>',
    hint: 'Pay a premium to insure wallet money. If you get robbed, the insured amount is returned. Premium: 10% of insured amount, lasts 24 hours.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'insurance', async () => {
      await react('🛡️');
      const amount = Number(args[0]);
      if (!amount || amount < 1000) {
        await reply('❌ Minimum insurance is 1,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }
      const premium = Math.floor(amount * 0.10);
      if (clamp(userDoc.money || 0) < amount + premium) {
        await reply(`❌ You need ${kc(amount + premium)} (amount + 10% premium). Wallet: ${kc(clamp(userDoc.money || 0))}`, event.messageID);
        return;
      }

      userDoc.money = clamp(userDoc.money - amount - premium);
      if (!userDoc.insurance) userDoc.insurance = { covered: 0, expiresAt: 0 };
      userDoc.insurance.covered = amount;
      userDoc.insurance.expiresAt = Date.now() + 86400000; // 24 hours
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:insurance', -(amount + premium), clamp(userDoc.money), { covered: amount, premium });

      await reply(
        `🛡️ **INSURANCE ACTIVE**\n`
        + '· · · · · · ·\n'
        + `💰 Covered: ${kc(amount)}\n`
        + `💸 Premium: ${kc(premium)} (10%)\n`
        + `⏳ Expires: 24 hours\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 If robbed, the covered amount is returned to you.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'pension',
    aliases: ['retire', 'pensionfund'],
    category: 'economy',
    description: '🏛️ Contribute to your retirement pension — earns 5% daily interest',
    usage: '!pension <amount>',
    hint: 'Put money into your pension. It earns 5% daily compound interest. Withdrawals before 30 days incur a 20% penalty.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pension', async () => {
      await react('🏛️');
      const amount = Number(args[0]);
      if (!amount || amount < 5000) {
        await reply('❌ Minimum pension contribution is 5,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }

      userDoc.money = clamp(userDoc.money - amount);
      if (!userDoc.pension) userDoc.pension = { balance: 0, lastInterest: 0, contributed: 0 };
      userDoc.pension.balance = clamp(userDoc.pension.balance + amount);
      userDoc.pension.contributed = clamp(userDoc.pension.contributed + amount);
      userDoc.pension.lastInterest = Date.now();
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:pension', -amount, clamp(userDoc.money), { pensionBalance: userDoc.pension.balance });

      await reply(
        `🏛️ **PENSION CONTRIBUTION**\n`
        + '· · · · · · ·\n'
        + `💰 Contributed: ${kc(amount)}\n`
        + `🏛️ Pension balance: ${kc(userDoc.pension.balance)}\n`
        + `📈 Interest: 5% daily compound\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 Withdraw early (before 30 days) = 20% penalty.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'charity',
    aliases: ['donate', 'tithe'],
    category: 'economy',
    description: '🤲 Donate to the city poor — gain reputation',
    usage: '!charity <amount>',
    hint: 'Donate money to charity. Gains reputation points. 1 reputation per 10,000 donated.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'charity', async () => {
      await react('🤲');
      const amount = Number(args[0]);
      if (!amount || amount < 1000) {
        await reply('❌ Minimum donation is 1,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }

      const repGain = Math.floor(amount / 10000);
      userDoc.money = clamp(userDoc.money - amount);
      userDoc.reputation = clamp((userDoc.reputation || 0) + repGain);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:charity', -amount, clamp(userDoc.money), { reputationGain: repGain });

      await reply(
        `🤲 **CHARITY DONATION**\n`
        + '· · · · · · ·\n'
        + `💰 Donated: ${kc(amount)}\n`
        + `⭐ Reputation gained: +${repGain}\n`
        + `🏆 Total reputation: ${clamp(userDoc.reputation || 0)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 The city remembers those who give.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'invest',
    aliases: ['investment', 'cityinvest'],
    category: 'economy',
    description: '📊 Invest in city projects — passive returns with risk',
    usage: '!invest <amount>',
    hint: 'Invest K-Cash in city projects. Returns after 24 hours with 0-15% profit (or loss). Minimum 10,000.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'invest', async () => {
      await react('📊');
      const amount = Number(args[0]);
      if (!amount || amount < 10000) {
        await reply('❌ Minimum investment is 10,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.money || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.money || 0))} in your wallet.`, event.messageID);
        return;
      }
      if (userDoc.investment && userDoc.investment.active && Date.now() < userDoc.investment.expiresAt) {
        await reply(`❌ You already have an active investment. It matures in ${Math.ceil((userDoc.investment.expiresAt - Date.now()) / 3600000)} hour(s).`, event.messageID);
        return;
      }

      userDoc.money = clamp(userDoc.money - amount);
      const roll = Math.random();
      let mult = 1;
      let outcome = 'broke even';
      if (roll < 0.20) mult = 0.5; // 20% loss
      else if (roll < 0.50) mult = 0.8; // 30% partial loss
      else if (roll < 0.80) mult = 1.10; // 30% small gain
      else if (roll < 0.95) mult = 1.25; // 15% good gain
      else mult = 1.50; // 5% great gain

      const payout = Math.floor(amount * mult);
      if (mult < 1) outcome = `lost ${kc(Math.floor(amount - payout))}`;
      else if (mult === 1) outcome = 'broke even';
      else outcome = `gained ${kc(payout - amount)}`;

      userDoc.investment = {
        active: true,
        amount,
        payout,
        expiresAt: Date.now() + 86400000,
        result: outcome,
      };
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:invest', -amount, clamp(userDoc.money), { payout, mult });

      await reply(
        `📊 **INVESTMENT PLACED**\n`
        + '· · · · · · ·\n'
        + `💰 Invested: ${kc(amount)}\n`
        + `⏳ Matures: 24 hours\n`
        + `📖 Check back with \`!invest claim\` to collect.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'investclaim',
    aliases: ['claiminvest', 'investcollect'],
    category: 'economy',
    description: '📊 Claim matured investment returns',
    usage: '!investclaim',
    hint: 'Collect your investment payout after 24 hours.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'investclaim', async () => {
      await react('📊');
      const inv = userDoc.investment;
      if (!inv || !inv.active || Date.now() < inv.expiresAt) {
        await reply('❌ No matured investment to claim.', event.messageID);
        return;
      }

      userDoc.money = clamp((userDoc.money || 0) + inv.payout);
      userDoc.investment.active = false;
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:invest_claim', inv.payout, clamp(userDoc.money), { originalAmount: inv.amount, result: inv.result });

      await reply(
        `📊 **INVESTMENT MATURED**\n`
        + '· · · · · · ·\n'
        + `💰 Original: ${kc(inv.amount)}\n`
        + `💸 Payout: ${kc(inv.payout)}\n`
        + `📈 Result: ${inv.result}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.money))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  ...kingdomCommands,
];
