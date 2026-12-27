'use strict';

/**
 * MODULE 3 — iKON HUNTER ACADEMY (55 commands)
 *
 * iKON City is now a hunter academy. Levels come from chatting, quests and
 * battles. Coins are K-Cash and match the boosted economy from module 2.
 * Prestige is the endgame: rebirth at level 10+ for a permanent +10% income.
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
const { fmt, guard } = require('../bot/helpers');
const cards = require('../bot/cards');
const cache = require('../bot/cache');
const realProfile = require('../bot/profile');
const userTarget = require('../bot/target');
const Group = require('../models/Group');
const dex = require('../bot/pokemon');
const pokemonSpawn = require('../bot/pokemonSpawn');
const toggles = require('../bot/toggles');
const Economy = require('../models/Economy');
const world = require('../bot/world');
const { k } = require('../bot/content');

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
  powerstrike:  { emoji: '💥', name: 'Power Strike',  cost: 500000, effect: '+10% battle win chance · +15% duel damage' },
  luckycharm:   { emoji: '🍀', name: 'Lucky Charm',   cost: 500000, effect: '+10% coin rewards · +10% duel coin bonus' },
  ironwill:     { emoji: '🛡️', name: 'Iron Will',     cost: 500000, effect: 'Halve battle losses · -25% duel damage taken' },
  swiftfoot:    { emoji: '💨', name: 'Swift Foot',    cost: 500000, effect: '+1 max stamina · +1 duel turn' },
  shieldwall:   { emoji: '🛡️', name: 'Shield Wall',   cost: 600000, effect: '-30% duel damage taken' },
  berserk:      { emoji: '⚡', name: 'Berserk',       cost: 600000, effect: '+20% duel damage · +10% damage taken' },
  meditate:     { emoji: '🧘', name: 'Meditate',      cost: 600000, effect: 'Heal 10 HP each duel turn' },
  counterstrike:{ emoji: '🔄', name: 'Counterstrike', cost: 700000, effect: '25% chance to reflect duel damage' },
  focus:        { emoji: '🎯', name: 'Focus',         cost: 700000, effect: '+10% duel hit chance' },
  vampirism:    { emoji: '🧛', name: 'Vampirism',     cost: 700000, effect: 'Heal 15% of duel damage dealt' },
};

// ───────────────────────────────────────────────────────────
// MONSTERS — level 1 slimes all the way up to level 55 dragons
// ───────────────────────────────────────────────────────────
const MONSTERS = [
  // Twenty, by level. Ordered low to high, because the boss fallback picks the
  // hardest thing in here — an unsorted list would send a level 3 hunter to
  // fight the iKON Dragon.
  { name: 'Street Slime', emoji: '🟢', level: 1, coin: [k(200), k(400)] },
  { name: 'Pigeon Golem', emoji: '🐦', level: 2, coin: [k(240), k(480)] },
  { name: 'Sewer Rat King', emoji: '🐀', level: 4, coin: [k(300), k(600)] },
  { name: 'Dumpster Bear', emoji: '🐻', level: 6, coin: [k(360), k(720)] },
  { name: 'Factory Wraith', emoji: '👻', level: 8, coin: [k(440), k(880)] },
  { name: 'Forklift Golem', emoji: '🚜', level: 10, coin: [k(520), k(1040)] },
  { name: 'Vault Warden', emoji: '🗝️', level: 12, coin: [k(620), k(1240)] },
  { name: 'Tarmac Basilisk', emoji: '🦈', level: 14, coin: [k(700), k(1400)] },
  { name: 'Neon Hydra', emoji: '🐍', level: 17, coin: [k(820), k(1640)] },
  { name: 'Casino Baron', emoji: '🎩', level: 20, coin: [k(940), k(1880)] },
  { name: 'Klerk Colossus', emoji: '🗿', level: 23, coin: [k(1060), k(2120)] },
  { name: 'Freighter Chimera', emoji: '🦩', level: 26, coin: [k(1180), k(2360)] },
  { name: 'Interest Golem', emoji: '💸', level: 29, coin: [k(1300), k(2600)] },
  { name: 'Skyline Behemoth', emoji: '🌍', level: 32, coin: [k(1420), k(2840)] },
  { name: 'Klerk Ascendant', emoji: '🗿', level: 35, coin: [k(1560), k(3120)] },
  { name: 'Blacksite Leviathan', emoji: '🐏', level: 38, coin: [k(1700), k(3400)] },
  { name: 'Debt Reaper', emoji: '🔫', level: 42, coin: [k(1850), k(3700)] },
  { name: 'Neon Sovereign', emoji: '👑', level: 46, coin: [k(2000), k(4000)] },
  { name: 'iKON Wyrm', emoji: '🐉', level: 50, coin: [k(2600), k(5200)] },
  { name: 'iKON Dragon', emoji: '🐉', level: 55, coin: [k(3400), k(6800)] },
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
// CLASS WEAKNESSES — every class has a strength and a weakness
// ───────────────────────────────────────────────────────────
const CLASS_WEAKNESSES = {
  warrior: { weakness: 'Mage', vs: '+25% damage taken from Mage skills' },
  mage: { weakness: 'Assassin', vs: '+25% damage taken from Assassin strikes' },
  archer: { weakness: 'Warrior', vs: '+25% damage taken from Warrior hits' },
  assassin: { weakness: 'Archer', vs: '+25% damage taken from Archer shots' },
};

// ───────────────────────────────────────────────────────────
// TALENTS — permanent character talents, unlocked with talent points
// ───────────────────────────────────────────────────────────
const TALENTS = [
  { id: 'hardened', name: 'Hardened', tier: 1, cost: 1, effect: '+5 max stamina', desc: 'Your body takes more punishment before it breaks.' },
  { id: 'keeneye', name: 'Keen Eye', tier: 1, cost: 1, effect: '+5% duel hit chance', desc: 'You notice the opening before they do.' },
  { id: 'toughskin', name: 'Tough Skin', tier: 1, cost: 2, effect: '-5% duel damage taken', desc: 'Blades slide off where they used to bite.' },
  { id: 'blooded', name: 'Blooded', tier: 2, cost: 2, effect: '+10% battle win chance', desc: 'You have seen enough killing to know how to survive it.' },
  { id: 'arcane', name: 'Arcane', tier: 2, cost: 3, effect: '+10% XP from all sources', desc: 'The library yields its secrets faster to you.' },
  { id: 'mercantile', name: 'Mercantile', tier: 2, cost: 2, effect: '+10% coin rewards', desc: 'Every buyer pays a little more when you are doing the selling.' },
  { id: 'lethal', name: 'Lethal', tier: 3, cost: 3, effect: '+15% duel damage', desc: 'Your strikes find the places armor does not reach.' },
  { id: 'unyielding', name: 'Unyielding', tier: 3, cost: 4, effect: 'Halve battle losses', desc: 'You do not stay down when you fall.' },
  { id: 'apex', name: 'Apex Predator', tier: 4, cost: 5, effect: '+20% win chance vs higher-level foes', desc: 'The bigger they are, the harder you hit them.' },
];

const TALENT_COSTS = [0, 1, 2, 4, 7]; // cumulative points needed to reach each tier

// ───────────────────────────────────────────────────────────
// ATTRIBUTES — the six core stats every hunter allocates
// ───────────────────────────────────────────────────────────
const ATTRIBUTES = {
  strength:   { label: 'Strength', emoji: '💪', desc: 'Raw power — raises battle damage and carry limit.' },
  agility:    { label: 'Agility', emoji: '🦶', desc: 'Speed and reflex — raises hit chance and dodge odds.' },
  intelligence: { label: 'Intelligence', emoji: '🧠', desc: 'Sharp mind — raises XP gain and skill effectiveness.' },
  vitality:   { label: 'Vitality', emoji: '❤️', desc: 'Toughness — raises max HP and reduces damage taken.' },
  defense:    { label: 'Defense', emoji: '🛡️', desc: 'Guard and posture — directly reduces incoming damage.' },
  luck:       { label: 'Luck', emoji: '🍀', desc: 'Fortune — raises crit chance and loot quality.' },
};

const ATTRIBUTE_ORDER = ['strength', 'agility', 'intelligence', 'vitality', 'defense', 'luck'];

// ───────────────────────────────────────────────────────────
// AWAKENING — hidden potential tiers, gated by level + XP + quests
// ───────────────────────────────────────────────────────────
const AWAKENING_TIERS = [
  { tier: 1, name: 'First Spark', level: 25, xp: 0, quests: 5, bonus: '+5% all stats', blurb: 'The academy sees something in you now.' },
  { tier: 2, name: 'Wakened Eye', level: 50, xp: 5000, quests: 15, bonus: '+10% all stats', blurb: 'You notice the pattern behind the chaos.' },
  { tier: 3, name: 'Iron Will', level: 75, xp: 20000, quests: 30, bonus: '+15% all stats', blurb: 'Fear no longer changes your mind.' },
  { tier: 4, name: 'Apex', level: 100, xp: 50000, quests: 50, bonus: '+25% all stats', blurb: 'You are what the stories warn about.' },
];

// ───────────────────────────────────────────────────────────
// helpers
// ───────────────────────────────────────────────────────────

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

/** Rank of an owned skill (0 if never upgraded). */
function skillLevel(userDoc, id) {
  const store = rpg(userDoc).skillLevels;
  if (!store) return 0;
  return typeof store.get === 'function' ? (store.get(id) || 0) : Number(store[id] || 0);
}
function hasEquipped(userDoc, itemId) {
  return Boolean(rpg(userDoc).equipped && rpg(userDoc).equipped.get
    ? rpg(userDoc).equipped.get(itemId)
    : rpg(userDoc).equipped[itemId]);
}

/** Permanent prestige income bonus: +10% per rebirth. */
const prestigeBonus = (userDoc) => 1 + clamp(userDoc.prestige) * 0.1;

/** Coin reward with class, skill, prestige and level multipliers applied.
 *
 * Base × (1 + level/100) so higher-level hunters earn proportionally more,
 * plus class/skill/prestige bonuses on top.
 *
 * The base is authored at 1x and read at RPG_MONEY_SCALE, so every RPG reward
 * and every RPG deduction (healer fee, skill cost, duel stakes) moves together
 * and stays proportional. The scale is the constant; the amounts are data, so
 * this stays correct at 10k/1m/1b.
 */
const RPG_MONEY_SCALE = 100;

function coinReward(userDoc, base) {
  const scaled = (Number(base) || 0) * RPG_MONEY_SCALE;
  let mult = prestigeBonus(userDoc);
  mult += Math.max(0, (userDoc.level || 1) - 1) / 100; // +1% per level past 1
  const c = rpg(userDoc).className;
  if (c === 'archer') mult += 0.15;
  if (hasSkill(userDoc, 'luckycharm')) mult += 0.1;
  return Math.floor(scaled * mult);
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

/** Battle win chance: 60% base, nudged by class, gear and skills.
 *
 * Equipped shop items add their battleBonus:
 *   sword +8%, shield +4%, crowbar +3%, titanplate +6%, nullsuit +5%.
 */
function winChance(userDoc) {
  let chance = 0.6;
  if (rpg(userDoc).className === 'warrior') chance += 0.1;
  if (hasSkill(userDoc, 'powerstrike')) chance += 0.1 + 0.05 * skillLevel(userDoc, 'powerstrike');
  if (hasEquipped(userDoc, 'sword')) chance += 0.08;
  if (hasEquipped(userDoc, 'shield')) chance += 0.04;
  if (hasEquipped(userDoc, 'crowbar')) chance += 0.03;
  if (hasEquipped(userDoc, 'titanplate')) chance += 0.06;
  if (hasEquipped(userDoc, 'nullsuit')) chance += 0.05;
  const style = rpg(userDoc).combatStyle;
  if (style === 'aggressive') chance += 0.10;
  if (style === 'precision') chance += 0.10;
  if (style === 'defensive') chance -= 0.05;
  return Math.min(0.9, chance);
}

/** Loss penalty, halved by Iron Will and reduced by a defend stance.
 *
 * Equipped shop items reduce loss:
 *   titanplate -50%, vigilstone -25%.
 */
function lossPenalty(userDoc, base) {
  let amount = base;
  if (hasSkill(userDoc, 'ironwill')) amount /= 2;
  const stance = rpg(userDoc).defending;
  if (stance && Date.now() - new Date(stance).getTime() < 30 * 60 * 1000) amount /= 2;
  if (hasEquipped(userDoc, 'titanplate')) amount /= 2;
  if (hasEquipped(userDoc, 'vigilstone')) amount *= 0.75;
  const style = rpg(userDoc).combatStyle;
  if (style === 'defensive') amount *= 0.85;
  if (style === 'aggressive') amount *= 1.10;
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

/** Add `qty` of an item to an inventory document, creating the stack if needed. */
async function addItem(inv, itemId, qty) {
  const stack = (inv.items || []).find((i) => i.itemId === itemId);
  if (stack) stack.qty = clamp((stack.qty || 0) + qty);
  else inv.items.push({ itemId, qty: clamp(qty) });
  await inv.save();
  return stack ? stack.qty : qty;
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
    const live = await realProfile.fetchRealName(uid || (userDoc && userDoc.uid), api, { force: true });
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


const OWNER = 'Aphecks iKon Klerk';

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
 * held, which is what stops the balance from going negative.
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



/**
 * Award any hunter achievement whose threshold has already been reached.
 * Profile calls this lazily so a badge is never lost because the command that
 * crossed the threshold did not know about the achievement table.
 */
async function refreshHunterAchievements(userDoc) {
  let added = 0;
  for (const a of world.hunterAchievements(userDoc)) {
    if (a.progress >= a.goal) {
      const r = world.recordHunterAchievement(userDoc, a.id);
      if (r.added) added += 1;
    }
  }
  if (added) await save(userDoc);
  return added;
}

/** Get or initialize the hunter's six core attributes. */
function getAttributes(userDoc) {
  const data = rpg(userDoc);
  if (!data.attributes) {
    data.attributes = {
      strength: 5, agility: 5, intelligence: 5, vitality: 5, defense: 5, luck: 5,
    };
    data.attributePoints = 0;
  }
  for (const key of ATTRIBUTE_ORDER) {
    if (!Number.isFinite(Number(data.attributes[key]))) data.attributes[key] = 5;
  }
  if (!Number.isFinite(Number(data.attributePoints))) data.attributePoints = 0;
  return data.attributes;
}

/** Get or initialize the hunter's unlocked talents. */
function getTalents(userDoc) {
  const data = rpg(userDoc);
  if (!Array.isArray(data.talents)) data.talents = [];
  if (!Number.isFinite(Number(data.talentPoints))) data.talentPoints = 0;
  return data;
}

/** Get or initialize the hunter's awakening state. */
function getAwakening(userDoc) {
  const data = rpg(userDoc);
  if (!Number.isFinite(Number(data.awakeningLevel))) data.awakeningLevel = 0;
  if (data.awakened === undefined) data.awakened = false;
  return data;
}

/** Get or initialize the hunter's combat style. */
function getCombatStyle(userDoc) {
  const data = rpg(userDoc);
  if (!data.combatStyle) data.combatStyle = '';
  return data;
}

/** Get or initialize the hunter's survival stats. */
function getSurvival(userDoc) {
  const data = rpg(userDoc);
  if (!data.survival) {
    data.survival = { hunger: 100, thirst: 100, energy: 100, health: 100, lastTick: null };
  }
  for (const key of ['hunger', 'thirst', 'energy', 'health']) {
    if (!Number.isFinite(Number(data.survival[key]))) data.survival[key] = 100;
  }
  if (!data.survival.lastTick) data.survival.lastTick = new Date();
  return data.survival;
}

/** Get or initialize the hunter's reputation map. */
function getReputation(userDoc) {
  const data = rpg(userDoc);
  if (!data.reputation || typeof data.reputation !== 'object') data.reputation = {};
  return data.reputation;
}

/** Read one faction's reputation (0 when unknown). */
function getRep(rep, faction) {
  if (!rep) return 0;
  return typeof rep.get === 'function' ? Number(rep.get(faction) || 0) : Number(rep[faction] || 0);
}

/** Write one faction's reputation. */
function setRep(rep, faction, value) {
  if (!rep) return;
  const clamped = clamp(value);
  if (typeof rep.set === 'function') rep.set(faction, clamped);
  else rep[faction] = clamped;
}

/** Total attribute bonus multiplier for a given attribute. */
function attributeMult(userDoc, key) {
  const attrs = getAttributes(userDoc);
  const base = Number(attrs[key] || 5);
  return 1 + (base - 5) * 0.02; // +2% per point above 5
}

/** Combat style bonuses. */
const COMBAT_STYLES = {
  aggressive: { name: 'Aggressive', emoji: '🔥', desc: '+10% damage, +10% damage taken' },
  defensive: { name: 'Defensive', emoji: '🛡️', desc: '-15% damage taken, -10% damage dealt' },
  balanced: { name: 'Balanced', emoji: '⚖️', desc: 'No bonuses, no penalties — steady and reliable' },
  precision: { name: 'Precision', emoji: '🎯', desc: '+10% hit chance, -5% damage' },
};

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
    description: '🧬 Your hunter ID card — level, XP, rank, titles, stamina, class and every cross-category level on one card',
    usage: '!profile [achievements|title <title>|compare <user>]',
    hint: 'Your hunter ID card: rank, level bar, XP banked and lifetime, plus farm/mine/fish/hunt/GTA levels. `!profile achievements` lists every badge, `!profile compare @user` sizes you up against another hunter. Also answers to `!level` and `!xp`. The loop: `!train` → `!skill` → `!battle` → `!duel` → climb `!top`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'profile', async () => {
      await react('🧬');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'achievements') {
        await refreshHunterAchievements(userDoc);
        const list = world.hunterAchievements(userDoc);
        const earned = list.filter((a) => a.progress >= a.goal);
        const locked = list.filter((a) => a.progress < a.goal);
        const lines = [
          '🏅 **HUNTER ACHIEVEMENTS**',
          '· · · · · · ·',
          `🏅 Earned: ${earned.length}/${list.length}`,
          ...earned.map((a) => `✅ ${a.name} — ${a.desc}`),
        ];
        if (locked.length) {
          lines.push('', '🔒 Still to earn:');
          lines.push(...locked.slice(0, 12).map((a) => `🔒 ${a.name} — ${a.desc} (${a.progress}/${a.goal})`));
          if (locked.length > 12) lines.push(`…and ${locked.length - 12} more.`);
        }
        lines.push('', '📖 `!profile` shows the full ID card.');
        await reply(lines.join('\n'), event.messageID);
        return;
      }
      if (sub === 'title') {
        const t = (args || []).slice(1).join(' ').trim();
        if (!t) {
          const data = rpg(userDoc);
          await reply(`🧬 **TITLES**
· · · · · · ·
Unlocked: ${data.titles.length ? data.titles.join(', ') : 'none yet'}
📖 \`!profile title <title>\` to set your display title.`, event.messageID);
          return;
        }
        const data = rpg(userDoc);
        if (!data.titles.includes(t)) {
          await reply('❌ You have not unlocked that title. `!profile title` to list.', event.messageID);
          return;
        }
        userDoc.title = t;
        await userDoc.save();
        await reply('🧬 Title set to **' + t + '**.', event.messageID);
        return;
      }
      if (sub === 'compare') {
        const target = await resolveTarget((args || [])[1], event, api);
        if (!target) { await reply('❌ Usage: `!profile compare @user`', event.messageID); return; }
        const tLevel = Math.max(1, Number(target.level) || 1);
        const uLevel = Math.max(1, Number(userDoc.level) || 1);
        await reply(`🧬 **COMPARE**
· · · · · · ·
You: Lv ${uLevel} · ${kc(userDoc.coins)}
${target.name || target.uid}: Lv ${tLevel} · ${kc(target.coins)}`, event.messageID);
        return;
      }

      // The engine handed us a profile already — cache.getOrCreateUser creates
      // one for a first-time user and falls back to memory when Mongo is down,
      // so there is no longer a "could not load" path to guard. All that is left
      // is to make the name as real as Facebook can make it.
      const name = await realNameOf(userDoc, event.senderID, api);

      const data = rpg(userDoc);
      // A badge is a fact about counters, not a separate grant: record any
      // threshold the current counters already clear, then show the total.
      await refreshHunterAchievements(userDoc);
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
          farmLevel: userDoc.farm?.level || 1,
          mineLevel: userDoc.mine?.level || 1,
          fishLevel: userDoc.fish?.level || 1,
          huntLevel: userDoc.hunt?.level || 1,
          gtaLevel: userDoc.gta?.level || 1,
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
        + `🌱 Starting allowance: ${kc(cache.STARTING_MONEY)}\n`
        + `🎭 Class: ${cls ? `${cls.emoji} ${cls.name}` : 'Unchosen'}\n`
        + `🏷️ Titles: ${titles}\n`
        + `⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10} ${'▰'.repeat(data.stamina)}${'▱'.repeat(Math.max(0, (hasSkill(userDoc, 'swiftfoot') ? 11 : 10) - data.stamina))}\n`
        + `👑 Prestige: ${clamp(userDoc.prestige)} (+${Math.round((prestigeBonus(userDoc) - 1) * 100)}% income)\n`
        + `🏅 Achievements: ${(userDoc.rpg?.achievements || []).length}/${world.HUNTER_ACHIEVEMENTS.length}\n`
        + `🌾 Farm Lv ${userDoc.farm?.level || 1} · ⛏️ Mine Lv ${userDoc.mine?.level || 1} · 🎣 Fish Lv ${userDoc.fish?.level || 1} · 🏹 Hunt Lv ${userDoc.hunt?.level || 1} · 🚗 GTA Lv ${userDoc.gta?.level || 1}\n`
        + `${data.bio ? `📝 "${data.bio}"\n` : ''}`
        + `📖 ${story()}\n`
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
    description: '👑 Rebirth to level 1 — keep titles, gear, skills, talents and attributes; gain +10% coin income per rebirth, forever',
    usage: '!prestige',
    hint: 'Also `!rebirth` — the same rebirth, one name. Reach Level 10+, then reset to level 1 for a one-time bonus and a permanent +10% income. Titles, gear, skills, talents and attributes all survive. After rebirth you can change class with `!selectclass`. The loop: `!train` → `!prestige` → `!selectclass` → `!battle`.',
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
      const oldClass = rpg(userDoc).className || '';
      const oldSkills = [...(rpg(userDoc).skills || [])];
      const oldTitles = [...(rpg(userDoc).titles || [])];
      const oldTalents = [...(rpg(userDoc).talents || [])];
      const oldTalentPoints = rpg(userDoc).talentPoints || 0;
      const oldAttributes = { ...rpg(userDoc).attributes };
      const oldAttributePoints = rpg(userDoc).attributePoints || 0;

      userDoc.level = 1;
      userDoc.xp = 0;
      userDoc.prestige = clamp(userDoc.prestige) + 1;

      // Permanent rewards survive the rebirth: titles, gear, skills, talents,
      // attributes and their unspent points. Only level, XP and class choice reset.
      const data = rpg(userDoc);
      data.className = '';
      data.skills = oldSkills;
      data.titles = oldTitles;
      data.talents = oldTalents;
      data.talentPoints = oldTalentPoints;
      data.attributes = oldAttributes;
      data.attributePoints = oldAttributePoints;

      await credit(userDoc, bonus, 'game:prestige_bonus', { oldLevel, newPrestige: userDoc.prestige, oldClass });
      await save(userDoc);

      const awake = getAwakening(userDoc);
      const awakeLine = awake.awakeningLevel > 0
        ? `\n✨ Awakening tier ${awake.awakeningLevel} (${AWAKENING_TIERS[awake.awakeningLevel - 1]?.name}) survives the rebirth.`
        : '';

      await reply(
        `👑 PRESTIGE ${userDoc.prestige}\n`
        + '· · · · · · ·\n'
        + `📉 Reset Level ${oldLevel} → 1\n💰 Rebirth bonus: ${kc(bonus)}\n📈 Permanent income bonus: +${Math.round((prestigeBonus(userDoc) - 1) * 100)}%\n👛 Wallet: ${kc(userDoc.coins)}\n🏷️ Titles, gear, skills, talents and attributes survive the rebirth.\n🎭 Class choice cleared — pick again with \`!selectclass\`.${awakeLine}\n📖 ${story()}`,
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
    description: '📜 Hourly hunt mission — assign or claim, costs 1 stamina, pays 2k-5k coins + 100 XP',
    usage: '!quest',
    hint: 'Assigns a mission (work, fish, race, battle or win), then you run `!quest` again to claim once it is done. Costs 1 stamina, refills 1 per 10 minutes. Comes back every hour — unlike `!dailyquest`, which is once per day. The loop: `!quest` → claim → `!train` → `!battle` → next `!quest`.',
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
    aliases: ['dq', 'dailyquests'],
    category: 'rpg',
    description: '🗓️ One daily mission — a fresh posting every 24 hours, costs 1 stamina, pays 2k-5k coins + 100 XP',
    usage: '!dailyquest',
    hint: 'A different mission every time, drawn from the academy posting board. Costs 1 stamina and can only run once per day. Richer payout than the hourly `!quest`. The loop: `!dailyquest` → claim → `!train` → `!battle` → `!duel` → tomorrow.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'dailyquest', async () => {
      await react('🗓️');
      const data = rpg(userDoc);

      const left = claimLeft(userDoc, 'dailyquest', 86400000);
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
      userDoc.timers.dailyquest = new Date();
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
  // 22 · WEEKLYQUEST — weekly objectives, rare rewards
  // ─────────────────────────────────────────────────────────
  {
    name: 'weeklyquest',
    aliases: ['weeklyquests', 'wq'],
    category: 'rpg',
    description: '📅 Weekly objectives — harder than daily, rare rewards, persistent progress, resets every 7 days',
    usage: '!weeklyquest',
    hint: 'A tougher mission posted once per week. Progress persists across the week and resets every 7 days. Complete it for rare coins, XP and attribute points. The loop: `!weeklyquest` → train → battle → complete → next week.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'weeklyquest', async () => {
      await react('📅');
      const data = rpg(userDoc);

      const now = Date.now();
      const weekly = data.weeklyQuest || {};
      const weeklyProgress = data.weeklyQuestProgress || {};
      const resetAt = weekly.resetAt || 0;

      // Reset if the weekly window has passed
      if (!resetAt || now > resetAt) {
        data.weeklyQuest = {
          type: pick(['battle', 'win', 'boss', 'duel']),
          target: pick([10, 15, 20, 25]),
          baseline: Number(data.stats.battles || 0),
          startedAt: new Date(),
        };
        data.weeklyQuestProgress = {};
        data.weeklyQuest.resetAt = now + 7 * 24 * 3600 * 1000;
        await save(userDoc);
      }

      const active = data.weeklyQuest;
      if (!active || !active.type) {
        await reply(
          `📅 NO WEEKLY QUEST\n`
          + '· · · · · · ·\n'
          + `The academy has no weekly posting right now. Try again shortly.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const labelMap = { battle: 'Fight battles', win: 'Win battles', boss: 'Down bosses', duel: 'Win duels' };
      const statMap = { battle: 'battles', win: 'wins', boss: 'bosses', duel: 'duelsWon' };
      const curStat = clamp(data.stats[statMap[active.type]] || 0);
      const prog = Math.max(0, curStat - (Number(active.baseline) || 0));
      const done = prog >= active.target;

      const lines = [
        `📅 **WEEKLY QUEST** — ${labelMap[active.type]}`,
        '· · · · · · ·',
        `🎯 Target: ${active.target}\nProgress: ${num(prog)}/${num(active.target)} ${done ? '✅ DONE' : '⏳ In progress'}`,
        `⏳ Resets in ${fmt.dur(Math.ceil((Number(data.weeklyQuest.resetAt || 0) - now) / 1000))}`,
      ];

      if (!done) {
        lines.push('\n💡 Keep fighting to complete it before the weekly reset.');
        await reply(lines.join('\n') + `\n📖 ${story()}`, event.messageID);
        return;
      }

      // Claim reward
      if (data.stamina < 1) {
        await reply(
          `⚡ NO STAMINA\n`
          + '· · · · · · ·\n'
          + `It refills 1 per 10 minutes.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const coins = coinReward(userDoc, 15000);
      const xp = xpReward(userDoc, 500);
      const attrPt = 1;

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.stats.quests += 1;
      // Mark weekly as claimed by resetting it with a fresh baseline
      const nextType = pick(['battle', 'win', 'boss', 'duel']);
      const nextTarget = pick([10, 15, 20, 25]);
      data.weeklyQuest = {
        type: nextType,
        target: nextTarget,
        baseline: Number(data.stats[statMap[nextType]] || 0),
        resetAt: now + 7 * 24 * 3600 * 1000,
      };
      data.weeklyQuestProgress = {};
      const attrs = getAttributes(userDoc);
      const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
        const v = Number(attrs[k] || 5);
        return !best || v < best.v ? { k, v } : best;
      }, null);
      if (lowest) attrs[lowest.k] = Number(attrs[lowest.k]) + attrPt;

      await credit(userDoc, coins, 'game:weeklyquest_reward', { type: active.type });
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `📅 **WEEKLY QUEST COMPLETE**\n`
        + '· · · · · · ·\n'
        + `🎯 ${labelMap[active.type]} — ${active.target}/${active.target}\n`
        + `💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
        + `💪 +${attrPt} attribute point → ${ATTRIBUTES[lowest.k].label}\n`
        + `⏳ Next weekly quest posts in 7 days.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 8 · EXAM — Hunter examination for rank qualification
  // ─────────────────────────────────────────────────────────
  {
    name: 'exam',
    aliases: ['hunterexam'],
    category: 'rpg',
    description: '📝 Hunter examination — test your level, battles and stats to qualify for rank advancement',
    usage: '!exam',
    hint: 'The academy exam gates rank promotion. Requirements scale by rank: battles won, XP earned, duels won and bosses downed. Pass it to unlock `!rankup`. The loop: `!exam` → `!rankup` → `!battle`.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'exam', async () => {
      await react('📝');
      const data = rpg(userDoc);
      const level = userDoc.level || 1;
      const s = data.stats || {};
      const rank = clamp(data.examRank || 0);

      const ranks = [
        { rank: 1, name: 'E Rank', battles: 0, wins: 0, duels: 0, bosses: 0, xp: 0, reward: 'Access to Rank D missions' },
        { rank: 2, name: 'D Rank', battles: 5, wins: 3, duels: 1, bosses: 0, xp: 1000, reward: 'Access to Rank C missions' },
        { rank: 3, name: 'C Rank', battles: 15, wins: 10, duels: 3, bosses: 2, xp: 5000, reward: 'Access to Rank B missions' },
        { rank: 4, name: 'B Rank', battles: 40, wins: 25, duels: 8, bosses: 6, xp: 15000, reward: 'Access to Rank A missions' },
        { rank: 5, name: 'A Rank', battles: 80, wins: 50, duels: 15, bosses: 12, xp: 40000, reward: 'Access to S Rank missions' },
      ];

      const next = ranks.find((r) => r.rank > rank);
      if (!next) {
        await reply(
          `📝 EXAM — MAX RANK REACHED\n`
          + '· · · · · · ·\n'
          + `You are ${ranks[ranks.length - 1].name}. There is nothing higher to examine for.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const battles = clamp(s.battles || 0);
      const wins = clamp(s.wins || 0);
      const duels = clamp(s.duelsWon || 0);
      const bosses = clamp(s.bosses || 0);
      const lifetime = lifetimeXp(userDoc);

      const missing = [];
      if (battles < next.battles) missing.push(`${next.battles} battles won total (have ${battles})`);
      if (wins < next.wins) missing.push(`${next.wins} battle wins (have ${wins})`);
      if (duels < next.duels) missing.push(`${next.duels} duel wins (have ${duels})`);
      if (bosses < next.bosses) missing.push(`${next.bosses} bosses downed (have ${bosses})`);
      if (lifetime < next.xp) missing.push(`${num(next.xp)} lifetime XP (have ${num(lifetime)})`);

      if (missing.length > 0) {
        await reply(
          `📝 EXAM BLOCKED — ${next.name}\n`
          + '· · · · · · ·\n'
          + `Requirements:\n${missing.map((m) => `• ${m}`).join('\n')}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.examRank = next.rank;
      await save(userDoc);

      await reply(
        `📝 EXAM PASSED — ${next.name}\n`
        + '· · · · · · ·\n'
        + `🎖️ ${next.reward}\n⚔️ ${battles} battles · ${wins} wins · ${duels} duel wins · ${bosses} bosses\n`
        + `Now advance with \`!rankup\`.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 9 · RANKUP — advance Hunter ranks after XP/level/exam requirements
  // ─────────────────────────────────────────────────────────
  {
    name: 'rankup',
    aliases: ['promote'],
    category: 'rpg',
    description: '🎖️ Advance your Hunter rank — requires a passed exam and the level/XP to match',
    usage: '!rankup',
    hint: 'Promote E → D → C → B → A → S after passing `!exam`. Each rank grants attribute points and a permanent stat bonus. The loop: `!exam` → `!rankup` → `!battle`.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'rankup', async () => {
      await react('🎖️');
      const data = rpg(userDoc);
      const level = userDoc.level || 1;
      const rank = clamp(data.examRank || 0);
      const curRank = rank === 0 ? { rank: 0, name: 'Unranked' } : { rank, name: ['E Rank','D Rank','C Rank','B Rank','A Rank','S Rank'][rank - 1] };

      const ranks = [
        { rank: 1, name: 'E Rank', level: 10, xp: 0, attr: 1, bonus: '+2% battle win chance' },
        { rank: 2, name: 'D Rank', level: 20, xp: 5000, attr: 1, bonus: '+5% coin rewards' },
        { rank: 3, name: 'C Rank', level: 35, xp: 20000, attr: 2, bonus: '+10% XP gain' },
        { rank: 4, name: 'B Rank', level: 50, xp: 60000, attr: 2, bonus: '+10% duel damage' },
        { rank: 5, name: 'A Rank', level: 70, xp: 120000, attr: 3, bonus: '+15% stamina regen' },
      ];

      const next = ranks.find((r) => r.rank > rank);
      if (!next) {
        await reply(
          `🎖️ RANK — MAXIMUM\n`
          + '· · · · · · ·\n'
          + `You are already S Rank. There is no higher hunter rank.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (level < next.level) {
        await reply(
          `🎖️ RANKUP BLOCKED — ${next.name}\n`
          + '· · · · · · ·\n'
          + `Need Level ${next.level} (you are ${level}) and a passed ${['','E Rank','D Rank','C Rank','B Rank','A Rank'][rank]} exam.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const lifetime = lifetimeXp(userDoc);
      if (lifetime < next.xp) {
        await reply(
          `🎖️ RANKUP BLOCKED — ${next.name}\n`
          + '· · · · · · ·\n'
          + `Need ${num(next.xp)} lifetime XP (have ${num(lifetime)}).\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.examRank = next.rank;
      const attrs = getAttributes(userDoc);
      const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
        const v = Number(attrs[k] || 5);
        return !best || v < best.v ? { k, v } : best;
      }, null);
      if (lowest) attrs[lowest.k] = Number(attrs[lowest.k]) + next.attr;

      await save(userDoc);

      await reply(
        `🎖️ RANKUP — ${curRank.name} → ${next.name}\n`
        + '· · · · · · ·\n'
        + `💪 +${next.attr} attribute point → ${ATTRIBUTES[lowest.k].label}\n`
        + `📈 Permanent: ${next.bonus}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // 10
  // ─────────────────────────────────────────────────────────
  {
    name: 'adventure',
    aliases: ['adv'],
    category: 'rpg',
    description: '🗺️ Explore iKON City — six regions, 500-3,000 coins, a rare-material find, and a 25% chance of an injury bill instead',
    usage: '!adventure',
    hint: 'Burns 1 stamina and visits one of six city regions. Mostly you find cash; sometimes a material (potion, diamond or scale) goes straight into your pack for `!craft`, and rarely something finds you and you pay an injury bill. For timed missions use `!expedition` and for rare treasure rolls use `!treasurehunt`. The loop: `!adventure` → `!craft` → `!equip` → `!battle`.',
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
      let lootLine = '';
      if (Math.random() < 0.15) {
        const loot = pick([{ id: 'potion', qty: rand(1, 3) }, { id: 'diamond', qty: 1 }, { id: 'scale', qty: rand(1, 3) }]);
        const inv = await getInv(userDoc.uid);
        await addItem(inv, loot.id, loot.qty);
        lootLine = `\n📦 Loot: ${loot.qty}x ${loot.id} added to your pack.`;
      }
      data.adventureRuns = clamp(data.adventureRuns) + 1;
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
        + `You set out toward ${place}.\n🔎 ${find}\n💰 +${kc(coins)}${lootLine}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 Runs: ${data.adventureRuns}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 9 · DUNGEON — multi-stage dungeon run
  // ─────────────────────────────────────────────────────────
  {
    name: 'dungeon',
    aliases: ['dungeons'],
    category: 'rpg',
    description: '🏰 Enter a multi-stage dungeon — three progressively stronger fights, then a boss reward',
    usage: '!dungeon',
    hint: 'Pick a dungeon and fight through three stages. Each stage uses a monster scaled to your level; clear all three for coins, XP and a bonus attribute point. Costs 1 stamina per stage. The loop: `!dungeon` → `!battle` → `!train`.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'dungeon', async () => {
      await react('🏰');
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

      const level = userDoc.level || 1;
      const depth = clamp(level >= 20 ? 5 : level >= 10 ? 3 : 2);
      const stages = [];
      for (let i = 0; i < depth; i += 1) {
        const pool = MONSTERS.filter((m) => m.level >= level - 4 && m.level <= level + 4);
        stages.push(pick(pool.length ? pool : MONSTERS));
      }

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.dungeonRuns = clamp(data.dungeonRuns) + 1;

      const log = [];
      let won = true;
      let coins = 0;
      let xp = 0;

      for (let i = 0; i < stages.length; i += 1) {
        const monster = stages[i];
        const chance = winChance(userDoc) - (monster.level - level) * 0.04;
        if (Math.random() > chance) {
          won = false;
          const fine = lossPenalty(userDoc, 250 + monster.level * 40);
          userDoc.coins = clamp((userDoc.coins || 0) - fine);
          log.push(`❌ Stage ${i + 1}: ${monster.name} (L${monster.level}) defeated you. -${kc(fine)}`);
          break;
        }
        const stageCoins = coinReward(userDoc, 300 + monster.level * 60);
        const stageXp = xpReward(userDoc, 120 + monster.level * 20);
        coins += stageCoins;
        xp += stageXp;
        log.push(`✅ Stage ${i + 1}: ${monster.name} (L${monster.level}) — +${kc(stageCoins)}, +${num(stageXp)} XP`);
      }

      if (won) {
        data.dungeonWins = clamp(data.dungeonWins) + 1;
        const attrs = getAttributes(userDoc);
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        if (lowest) attrs[lowest.k] = Number(attrs[lowest.k]) + 1;
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await credit(userDoc, coins, 'game:dungeon_reward');
        await save(userDoc);
        await reply(
          `🏰 DUNGEON CLEAR — ${depth} STAGES\n`
          + '· · · · · · ·\n'
          + `${log.join('\n')}\n`
          + `💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `💪 +1 attribute point → ${ATTRIBUTES[lowest.k].label}\n👑 Dungeon wins: ${data.dungeonWins}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await credit(userDoc, 0, 'game:dungeon_fail');
      await save(userDoc);
      await reply(
        `🏰 DUNGEON FAILED\n`
        + '· · · · · · ·\n'
        + `${log.join('\n')}\n`
        + `You retreated with ${kc(coins)} earned before the fall.\n⚡ Stamina: ${data.stamina}/10\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 10 · RAID — group boss fight with a shared health pool
  // ─────────────────────────────────────────────────────────
  {
    name: 'raid',
    aliases: ['bossraid'],
    category: 'rpg',
    description: '🛡️ Join the thread raid boss — shared health pool, damage is shared until it falls',
    usage: '!raid',
    hint: 'Fight the raid boss in this chat. Everyone who attacks adds damage to one shared health pool; when it falls the raid is won and the next raid resets. Each attack costs 1 stamina. The loop: `!raid` → `!battle` → `!raid` again. Requires the Group model for the shared pool.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'raid', async () => {
      await react('🛡️');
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

      const tid = String(event.threadID || userDoc.uid);
      let group = await Group.findOne({ tid });
      if (!group) group = await Group.create({ tid, gymBoss: { name: 'Raid Boss', emoji: '👑', maxHp: 60000, hp: 60000, active: true, lastReset: new Date() } });
      if (!group.gymBoss) group.gymBoss = { name: 'Raid Boss', emoji: '👑', maxHp: 60000, hp: 60000, active: true, lastReset: new Date() };
      if (group.gymBoss.hp <= 0 || !group.gymBoss.active) {
        group.gymBoss.hp = group.gymBoss.maxHp;
        group.gymBoss.active = true;
        group.gymBoss.lastReset = new Date();
        await group.save();
      }

      const level = userDoc.level || 1;
      const attrs = getAttributes(userDoc);
      const dmg = 40 + level * 30 + Number(attrs.strength || 5) * 12 + clamp(data.stats.wins) * 3;
      const before = group.gymBoss.hp;
      const after = Math.max(0, before - dmg);
      group.gymBoss.hp = after;
      if (after === 0) group.gymBoss.active = false;
      await group.save();

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.stats.battles = clamp(data.stats.battles) + 1;

      if (after === 0) {
        const coins = coinReward(userDoc, 5000 + level * 1000);
        const xp = xpReward(userDoc, 2500 + level * 500);
        const attrs2 = getAttributes(userDoc);
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs2[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        if (lowest) attrs2[lowest.k] = Number(attrs2[lowest.k]) + 1;
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await credit(userDoc, coins, 'game:raid_reward');
        await save(userDoc);
        await reply(
          `👑 RAID WON!\n`
          + '· · · · · · ·\n'
          + `The Raid Boss fell in this thread.\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `💪 +1 attribute point → ${ATTRIBUTES[lowest.k].label}\n⚡ Next raid resets when the boss is revived.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await save(userDoc);
      await reply(
        `🛡️ RAID HIT\n`
        + '· · · · · · ·\n'
        + `You struck the Raid Boss for ${num(dmg)} damage.\n`
        + `❤️ Boss HP: ${progressBar(Math.round((after / group.gymBoss.maxHp) * 100))} ${num(after)}/${num(group.gymBoss.maxHp)}\n`
        + `⚡ Stamina: ${data.stamina}/10\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 11 · WORLD BOSS — shared global boss with a daily reset
  // ─────────────────────────────────────────────────────────
  {
    name: 'worldboss',
    aliases: ['globalboss'],
    category: 'rpg',
    description: '🌌 Strike the global world boss — one shared health pool for every hunter, resets daily',
    usage: '!worldboss',
    hint: 'The whole server fights one world boss. Every attack adds to its health pool; when it falls the boss resets tomorrow and the hunter who landed the killing blow is rewarded. Costs 1 stamina per hit. The loop: `!worldboss` → `!battle` → `!worldboss`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'worldboss', async () => {
      await react('🌌');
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

      const tid = '__worldboss__';
      let group = await Group.findOne({ tid });
      if (!group) group = await Group.create({ tid, gymBoss: { name: 'The World Boss', emoji: '🌌', maxHp: 2000000, hp: 2000000, active: true, lastReset: new Date() } });
      if (!group.gymBoss) group.gymBoss = { name: 'The World Boss', emoji: '🌌', maxHp: 2000000, hp: 2000000, active: true, lastReset: new Date() };
      const last = group.gymBoss.lastReset ? new Date(group.gymBoss.lastReset).getTime() : 0;
      if (Date.now() - last > 24 * 3600 * 1000 || group.gymBoss.hp <= 0) {
        group.gymBoss.hp = group.gymBoss.maxHp;
        group.gymBoss.lastReset = new Date();
        await group.save();
      }

      const level = userDoc.level || 1;
      const dmg = 1000 + level * 500 + clamp(data.stats.wins) * 100;
      const before = group.gymBoss.hp;
      const after = Math.max(0, before - dmg);
      group.gymBoss.hp = after;
      if (after === 0) group.gymBoss.active = false;
      await group.save();

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.worldBossDamage = clamp(data.worldBossDamage) + dmg;
      data.worldBossLastHit = new Date();

      if (after === 0) {
        const coins = coinReward(userDoc, 25000 + level * 5000);
        const xp = xpReward(userDoc, 10000 + level * 2000);
        const attrs = getAttributes(userDoc);
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        if (lowest) attrs[lowest.k] = Number(attrs[lowest.k]) + 2;
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await credit(userDoc, coins, 'game:worldboss_reward');
        await save(userDoc);
        await reply(
          `🌌 WORLD BOSS FALLEN!\n`
          + '· · · · · · ·\n'
          + `You landed the killing blow.\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `💪 +2 attribute points → ${ATTRIBUTES[lowest.k].label}\n⚡ The boss resets tomorrow.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await save(userDoc);
      await reply(
        `🌌 WORLD BOSS HIT\n`
        + '· · · · · · ·\n'
        + `You dealt ${num(dmg)} damage.\n`
        + `❤️ Boss HP: ${progressBar(Math.round((after / group.gymBoss.maxHp) * 100))} ${num(after)}/${num(group.gymBoss.maxHp)}\n`
        + `🎯 Your total damage this event: ${num(data.worldBossDamage)}\n`
        + `⚡ Stamina: ${data.stamina}/10\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 12 · TREASURE HUNT — hidden treasures and rare finds
  // ─────────────────────────────────────────────────────────
  {
    name: 'treasurehunt',
    aliases: ['treasure'],
    category: 'rpg',
    description: '💎 Search for hidden treasures — common loot, rare materials, or a piece of equipped gear',
    usage: '!treasurehunt',
    hint: 'Spend 1 stamina to search a hidden spot. Most finds are coins and XP; rare finds are materials, and very rare finds are a sword or shield added straight to your inventory. The loop: `!treasurehunt` → `!craft` → `!equip`.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'treasurehunt', async () => {
      await react('💎');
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

      data.stamina -= 1;
      data.lastStamina = new Date();
      data.treasureRuns = clamp(data.treasureRuns) + 1;

      const roll = Math.random();
      const level = userDoc.level || 1;
      let lines = [];
      let coins = 0;
      let xp = 0;
      let inv = null;

      if (roll < 0.55) {
        coins = coinReward(userDoc, rand(100, 800));
        xp = xpReward(userDoc, rand(20, 80));
        lines.push(`🪣 You found a small pouch: +${kc(coins)} and ${num(xp)} XP.`);
      } else if (roll < 0.8) {
        const mat = pick([{ id: 'potion', qty: rand(2, 6) }, { id: 'diamond', qty: rand(1, 3) }, { id: 'scale', qty: rand(2, 5) }]);
        inv = await getInv(userDoc.uid);
        await addItem(inv, mat.id, mat.qty);
        xp = xpReward(userDoc, rand(60, 150));
        lines.push(`🔥 You uncovered ${mat.qty}x ${mat.id}. +${num(xp)} XP.`);
      } else if (roll < 0.95) {
        const loot = pick([{ id: 'sword', emoji: '⚔️', name: 'iKON Sword' }, { id: 'shield', emoji: '🛡️', name: 'Vault Shield' }]);
        inv = await getInv(userDoc.uid);
        await addItem(inv, loot.id, 1);
        coins = coinReward(userDoc, 500);
        xp = xpReward(userDoc, 200);
        lines.push(`✨ A legendary chest held a ${loot.emoji} ${loot.name}! +${kc(coins)} and ${num(xp)} XP.`);
      } else {
        const loot = pick([{ id: 'sword', emoji: '⚔️', name: 'iKON Sword' }, { id: 'shield', emoji: '🛡️', name: 'Vault Shield' }, { id: 'potion', emoji: '🧪', name: 'iKON Potion' }]);
        inv = await getInv(userDoc.uid);
        await addItem(inv, loot.id, 1);
        coins = coinReward(userDoc, 2500);
        xp = xpReward(userDoc, 800);
        lines.push(`💎 MYSTERY TREASURE: a ${loot.emoji} ${loot.name} plus ${kc(coins)} and ${num(xp)} XP!`);
      }

      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);
      await reply(
        `💎 TREASURE HUNT\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n📖 Runs: ${data.treasureRuns}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 13 · EXPEDITION — timed exploration mission with a payoff
  // ─────────────────────────────────────────────────────────
  {
    name: 'expedition',
    aliases: ['expeditions'],
    category: 'rpg',
    description: '🧭 Start a timed expedition — return after the timer to claim the expedition reward',
    usage: '!expedition [destination]',
    hint: 'Pick a destination (market, ruins, deep woods, sky bridge). The mission runs for 10 minutes; while it is active further expeditions are refused. When it finishes, return with `!expedition` to collect coins, XP and a material. The loop: `!expedition` → wait → `!expedition` → `!battle`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'expedition', async () => {
      await react('🧭');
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

      const active = data.expedition;
      if (active && new Date(active.endsAt).getTime() > Date.now()) {
        const left = fmt.dur(Math.ceil((new Date(active.endsAt).getTime() - Date.now()) / 1000));
        await reply(
          `🧭 EXPEDITION IN PROGRESS\n`
          + '· · · · · · ·\n'
          + `You are still heading toward ${active.destination}.\n⏳ Returns in ${left}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (active) {
        // Mission elapsed — pay out and clear the mission so it cannot be claimed twice.
        const destination = active.destination;
        const coins = coinReward(userDoc, 800 + (userDoc.level || 1) * 200);
        const xp = xpReward(userDoc, 300 + (userDoc.level || 1) * 80);
        const inv = await getInv(userDoc.uid);
        await addItem(inv, pick(['potion', 'diamond', 'scale']), rand(1, 3));
        const { levels, newTitles } = await grantXp(userDoc, xp);
        data.expedition = {};
        await credit(userDoc, coins, 'game:expedition_reward');
        await save(userDoc);
        await reply(
          `🧭 EXPEDITION COMPLETE\n`
          + '· · · · · · ·\n'
          + `You returned from ${destination}.\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `📦 Recovered a material for your pack.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const destination = String(args[0] || '').toLowerCase() || pick(['the market', 'the ruins', 'the deep woods', 'the sky bridge']);
      data.expedition = { destination, startedAt: new Date(), endsAt: new Date(Date.now() + 10 * 60 * 1000) };
      data.stamina -= 1;
      data.lastStamina = new Date();
      await save(userDoc);
      await reply(
        `🧭 EXPEDITION STARTED\n`
        + '· · · · · · ·\n'
        + `Destination: ${destination}\n⏳ Returns in 10 minutes.\n`
        + `Come back with \`!expedition\` to claim the reward.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 9
  // ─────────────────────────────────────────────────────────
  {
    name: 'train',
    aliases: ['training', 'trainingground'],
    category: 'rpg',
    description: '💪 Academy training drill — XP, coins, attribute points, or combat ability development',
    usage: '!train [xp | attr | combat]',
    hint: 'Three training modes: `!train xp` (guaranteed XP + coins), `!train attr` (1 attribute point, no coins), `!train combat` (combat skill practice, no XP but refills stamina). Costs 1 stamina per session. The loop: `!train` → `!attributes` → `!battle` → `!duel`.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'train', async () => {
      await react('💪');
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
      const mode = String(args[0] || 'xp').toLowerCase();
      if (!['xp', 'attr', 'combat'].includes(mode)) {
        await reply(
          `❌ INVALID MODE\n`
          + '· · · · · · ·\n'
          + `Modes: \`!train xp\` (XP + coins), \`!train attr\` (1 attribute point), \`!train combat\` (combat practice, +1 stamina)\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      data.stamina -= 1;
      data.lastStamina = new Date();

      if (mode === 'xp') {
        const coins = coinReward(userDoc, 500);
        const xp = xpReward(userDoc, 50);
        await credit(userDoc, coins, 'game:train_reward');
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await save(userDoc);

        await reply(
          `💪 TRAINING COMPLETE (XP)\n`
          + '· · · · · · ·\n'
          + `Three hours of drills, two of stairs, one very sore arm.\n💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (mode === 'attr') {
        const attrs = getAttributes(userDoc);
        const level = userDoc.level || 1;
        const awake = getAwakening(userDoc);
        const totalPoints = level + (awake.awakeningLevel * 3);
        const spent = ATTRIBUTE_ORDER.reduce((s, k) => s + Math.max(0, Number(attrs[k] || 5) - 5), 0);
        if (totalPoints - spent < 1) {
          await reply(
            `💪 TRAINING COMPLETE (ATTR)\n`
            + '· · · · · · ·\n'
            + `No unspent attribute points available right now. Level up or awaken to earn more.\n⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10}\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        // Auto-allocate to the lowest attribute
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        attrs[lowest.k] = Number(attrs[lowest.k]) + 1;
        await save(userDoc);

        await reply(
          `💪 TRAINING COMPLETE (ATTR)\n`
          + '· · · · · · ·\n'
          + `Conditioning session: ${ATTRIBUTES[lowest.k].emoji} ${ATTRIBUTES[lowest.k].label} +1 (${attrs[lowest.k]})\n`
          + `⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // combat mode
      const xp = xpReward(userDoc, 25);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      data.stamina = Math.min(hasSkill(userDoc, 'swiftfoot') ? 11 : 10, data.stamina + 1);
      await save(userDoc);

      await reply(
        `💪 TRAINING COMPLETE (COMBAT)\n`
        + '· · · · · · ·\n'
        + `Sparring drills sharpen your reflexes.\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n⚡ Stamina: ${data.stamina}/${hasSkill(userDoc, 'swiftfoot') ? 11 : 10}\n📖 ${story()}`,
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
    description: '⚔️ Fight a wild monster scaled to your level — 1 stamina, win coins + XP, lose a penalty',
    usage: '!battle',
    hint: 'Picks a monster from the `!monster` bestiary near your level. Win and you are paid coins plus XP; lose and you pay a penalty (halved by Iron Will or a shield). Costs 1 stamina. The loop: `!battle` → `!heal` if needed → `!train` → `!duel` → climb `!top`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'battle', async () => {
      await react('⚔️');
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
      data.stamina -= 1;
      const pool = MONSTERS.filter((m) => m.level <= (userDoc.level || 1) + 3);
      const monster = pool.length ? pick(pool) : MONSTERS[0];

      data.stats.battles += 1;
      const chance = winChance(userDoc);
      const roll = Math.random();

      if (roll < chance) {
        const coins = coinReward(userDoc, rand(1000, 4000));
        const xp = xpReward(userDoc, 150);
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
    description: '🗡️ Quick strike — 1 stamina, 70% hit chance, crits for bigger payouts',
    usage: '!attack',
    hint: 'The cheapest damage in the game. 70% to land (boosted by sword and Power Strike), crits for up to 3,000 coins. Costs 1 stamina and never misses twice in a row. The loop: `!attack` → `!battle` → `!duel` → `!top`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'attack', async () => {
      await react('🗡️');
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
      data.stamina -= 1;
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
      const base = crit ? rand(1600, 3000) : rand(600, 1600);
      const coins = coinReward(userDoc, base);
      const xp = xpReward(userDoc, crit ? 120 : 80);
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
    description: '🛡️ Defensive stance — halve the next hit you take, lasts 30 minutes',
    usage: '!defend',
    hint: 'Drops you into a defensive stance behind a rain barrel. The next damage you take is halved, then the stance is spent. Lasts 30 minutes. Put it up before a boss, not after. The loop: `!defend` → `!boss` → `!battle` → `!heal`.',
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
    description: '💚 Patch up after a fight — use a potion from your pack, or pay the healer 500 coins',
    usage: '!heal',
    hint: 'Drinks a potion from `!inventoryrpg` if you have one, otherwise pays the healer 500 coins. Restores HP, clears your defend stance, and gives +1 stamina. For after a fight, not during one. The loop: `!battle` → `!heal` → `!train` → `!duel`.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'heal', async () => {
      await react('💚');
      const data = rpg(userDoc);
      const cost = coinReward(userDoc, 500);
      const inv = await getInv(userDoc.uid);

      // Heal items from the black market: potion (40), bandage (15), medkit (100)
      const HEAL_ITEMS = { potion: 40, bandage: 15, medkit: 100 };
      const stack = (inv.items || []).find((i) => HEAL_ITEMS[i.itemId] && i.qty > 0);
      const used = stack ? await removeItem(inv, stack.itemId, 1) : 0;
      const healAmount = stack ? HEAL_ITEMS[stack.itemId] : 0;
      const source = used ? `🧪 ${stack.itemId === 'potion' ? 'A potion' : stack.itemId === 'bandage' ? 'A bandage' : 'A trauma kit'} from the black market — heals ${healAmount} HP.` : `🏥 Healer took ${kc(cost)}.`;

      if (!used) {
        if ((userDoc.coins || 0) < cost) {
          await reply(
          `❌ NO POTION, NO CASH\n`
          + '· · · · · · ·\n'
          + `No heal item in your bag and not enough K-Cash to pay the healer.\n🧪 Buy one with \`!buy potion\` (1,000 K-Cash in \`!shop\`).\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
        }
        userDoc.coins = clamp((userDoc.coins || 0) - cost);
      }

      data.stats.heals += 1;
      data.defending = null;
      data.stamina = Math.min(10, data.stamina + 1);
      const xp = xpReward(userDoc, 10);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `${source}\n🩹 Patched up and back on your feet (${healAmount || 'standard'} HP restored).\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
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
    description: '📈 Your fight record — battles, wins, losses, win rate, monsters slain, duels won/lost',
    usage: '!stats',
    hint: 'Your academy record: battles fought, wins and losses, win rate, monsters slain, bosses downed, quests completed, duels won/lost, heals, messages and commands. The numbers you cannot argue with. Pair with `!profile` for the full picture.',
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
    description: '🎭 Hunter classes — Warrior, Mage, Archer, Assassin with passive bonuses and weaknesses',
    usage: '!class',
    hint: 'Warrior (+10% battle win chance, weak vs Mage), Mage (+25% XP, weak vs Assassin), Archer (+15% coins, weak vs Warrior), Assassin (+20% duel/rob winnings, weak vs Archer). Pick one with `!selectclass <id>`. Only `!prestige` can change it later.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'class', async () => {
      await react('🎭');
      const current = CLASSES[rpg(userDoc).className];
      const weakness = current ? CLASS_WEAKNESSES[rpg(userDoc).className] : null;
      const lines = Object.entries(CLASSES).map(([id, c]) => {
        const w = CLASS_WEAKNESSES[id];
        return `${c.emoji} **${c.name}** — ${c.bonus}\n   ⚠️ Weak vs ${w.weakness}: ${w.vs}\n   \`!selectclass ${id}\``;
      });

      await reply(
        `🎭 HUNTER CLASSES\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n${current ? `✅ Yours: ${current.emoji} ${current.name} (${current.bonus}) · ⚠️ Weak vs ${weakness.weakness}: ${weakness.vs}` : '📋 You have not chosen. The registrar is waiting.'}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 17
  // ─────────────────────────────────────────────────────────
  {
    name: 'selectclass',
    aliases: ['setclass', 'cls', 'changeclass'],
    category: 'rpg',
    description: '✅ Choose or change your hunter class — Warrior, Mage, Archer or Assassin (free after `!prestige` rebirth)',
    usage: '!selectclass <warrior | mage | archer | assassin>',
    hint: 'Pick one class. Warrior (+10% battle win chance), Mage (+25% XP), Archer (+15% coins), Assassin (+20% duel/rob winnings). After `!prestige` rebirth your class is cleared and you can pick again for free. Review the full breakdown with `!class`.',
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
      if (data.className && data.className !== '') {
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

      const weakness = CLASS_WEAKNESSES[choice];
      await reply(
        `✅ CLASS LOCKED: ${cls.emoji} ${cls.name}\n`
        + '· · · · · · ·\n'
        + `🎁 Bonus: ${cls.bonus}\n⚠️ Weak vs ${weakness.weakness}: ${weakness.vs}\n📖 "${cls.blurb}" — Instructor Klerk\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 18 · AWAKENING — unlock hidden potential
  // ─────────────────────────────────────────────────────────
  {
    name: 'awakening',
    aliases: ['awaken'],
    category: 'rpg',
    description: '✨ Awaken your hidden potential — level, XP and quest-gated tiers with permanent stat bonuses',
    usage: '!awakening',
    hint: 'Four tiers (First Spark → Wakened Eye → Iron Will → Apex), each gated by level, lifetime XP and quests completed. Awakening gives permanent stat bonuses that survive rebirth. The loop: `!quest` → `!battle` → `!awakening`.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'awakening', async () => {
      await react('✨');
      const data = rpg(userDoc);
      const awake = getAwakening(userDoc);
      const level = userDoc.level || 1;
      const lifetime = lifetimeXp(userDoc);
      const quests = clamp(data.stats.quests || 0);

      const next = AWAKENING_TIERS.find((t) => t.tier > awake.awakeningLevel);
      if (!next) {
        await reply(
          `✨ **AWAKENING — MAXIMUM**\n`
          + '· · · · · · ·\n'
          + `You are already at the Apex tier.\n👑 ${AWAKENING_TIERS[AWAKENING_TIERS.length - 1].name}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const missing = [];
      if (level < next.level) missing.push(`Level ${next.level} (you are ${level})`);
      if (lifetime < next.xp) missing.push(`${num(next.xp)} lifetime XP (you have ${num(lifetime)})`);
      if (quests < next.quests) missing.push(`${next.quests} quests (you have ${num(quests)})`);

      if (!awake.awakened && missing.length > 0) {
        await reply(
          `✨ AWAKENING BLOCKED — ${next.name}\n`
          + '· · · · · · ·\n'
          + `Still needed:\n${missing.map((m) => `• ${m}`).join('\n')}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // Awaken: spend no coins, just gate on requirements. Permanent bonus applied via attribute points.
      awake.awakened = true;
      awake.awakeningLevel = next.tier;
      data.attributePoints = clamp(data.attributePoints || 0) + 3;
      await save(userDoc);

      await reply(
        `✨ **AWAKENING — ${next.name.toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `📊 Tier ${next.tier}: Level ${next.level} · ${num(next.xp)} lifetime XP · ${next.quests} quests\n`
        + `📈 Bonus: ${next.bonus}\n💡 +3 attribute points to spend with \`!attributes\`\n📖 "${next.blurb}"\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 19 · TALENTS — permanent talent tree
  // ─────────────────────────────────────────────────────────
  {
    name: 'talents',
    aliases: ['talenttree'],
    category: 'rpg',
    description: '🔮 View and unlock permanent talents — combat improvements and special attributes',
    usage: '!talents [id]',
    hint: 'Spend talent points (earned per level) on permanent upgrades: Hardened, Keen Eye, Lethal, Apex Predator and more. Talents survive rebirth. The loop: `!level` → `!talents` → `!battle`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'talents', async () => {
      await react('🔮');
      const data = rpg(userDoc);
      const talents = getTalents(userDoc);
      const level = userDoc.level || 1;
      const talentPoints = level * 2; // 2 points per level
      const spent = talents.talents.reduce((sum, id) => {
        const t = TALENTS.find((x) => x.id === id);
        return sum + (t ? t.cost : 0);
      }, 0);
      const available = talentPoints - spent;

      const want = String(args[0] || '').toLowerCase().trim();
      if (want) {
        const talent = TALENTS.find((t) => t.id === want || t.name.toLowerCase() === want);
        if (!talent) {
          await reply(
            `❌ UNKNOWN TALENT\n`
            + '· · · · · · ·\n'
            + `Try: ${TALENTS.map((t) => `\`${t.id}\``).join(', ')}\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if (talents.talents.includes(want)) {
          await reply(`🔮 You already know **${talent.name}**.\n📖 ${story()}`, event.messageID);
          return;
        }
        // Tier gate: need enough points spent in previous tiers
        const tierTalents = TALENTS.filter((t) => t.tier < talent.tier);
        const ownedLower = talents.talents.filter((id) => tierTalents.some((t) => t.id === id));
        const tierCost = TALENT_COSTS[talent.tier - 1] || 0;
        if (ownedLower.length < tierCost) {
          await reply(
            `🔮 TALENT LOCKED — ${talent.name}\n`
            + `Need ${tierCost} talent(s) from lower tiers first. You have ${ownedLower.length}.\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if (available < talent.cost) {
          await reply(
            `🔮 NOT ENOUGH POINTS\n`
            + `${talent.name} costs ${talent.cost} point${talent.cost > 1 ? 's' : ''}. You have ${available} available.\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        talents.talents.push(want);
        await save(userDoc);
        await reply(
          `🔮 TALENT UNLOCKED — ${talent.emoji} **${talent.name}**\n`
          + '· · · · · · ·\n'
          + `🎁 ${talent.effect}\n📖 "${talent.desc}"\n⚡ Points remaining: ${available - talent.cost}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // List view
      const lines = TALENTS.map((t) => {
        const owned = talents.talents.includes(t.id);
        const tierTalents = TALENTS.filter((x) => x.tier < t.tier);
        const ownedLower = talents.talents.filter((id) => tierTalents.some((x) => x.id === id));
        const tierCost = TALENT_COSTS[t.tier - 1] || 0;
        const locked = !owned && ownedLower.length < tierCost;
        const canAfford = !owned && available >= t.cost && !locked;
        const mark = owned ? '✅' : locked ? '🔒' : canAfford ? '🟢' : '⚪';
        return `${mark} ${t.emoji} **${t.name}** (Tier ${t.tier}, ${t.cost}pt) — ${t.effect}`;
      });

      await reply(
        `🔮 **TALENT TREE** — Level ${level}\n`
        + '· · · · · · ·\n'
        + `⚡ Talent points: ${talentPoints} total · ${spent} spent · ${available} available\n`
        + `${lines.join('\n')}\n`
        + `💡 Unlock one: \`!talents <id>\` (e.g. \`!talents hardened\`)\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20 · ATTRIBUTES — six core stats with allocatable points
  // ─────────────────────────────────────────────────────────
  {
    name: 'attributes',
    aliases: ['myattributes'],
    category: 'rpg',
    description: '💪 View and allocate attribute points — Strength, Agility, Intelligence, Vitality, Defense, Luck',
    usage: '!attributes [stat <amount>]',
    hint: 'Six core attributes that shape your combat effectiveness. Gain 1 attribute point per level plus 3 per awakening tier. Allocate them to customize your build. Points are permanent and survive rebirth. The loop: `!level` → `!attributes` → `!battle`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'attributes', async () => {
      await react('💪');
      const data = rpg(userDoc);
      const attrs = getAttributes(userDoc);
      const level = userDoc.level || 1;
      const awake = getAwakening(userDoc);
      const totalPoints = level + (awake.awakeningLevel * 3);
      const spent = ATTRIBUTE_ORDER.reduce((sum, k) => sum + Math.max(0, Number(attrs[k] || 5) - 5), 0);
      const available = totalPoints - spent;

      const sub = String(args[0] || '').toLowerCase().trim();
      if (sub === 'stat' || sub === 'set') {
        const key = String(args[1] || '').toLowerCase().trim();
        const amt = Number(args[2] || 0);
        if (!ATTRIBUTE_ORDER.includes(key)) {
          await reply(
            `❌ INVALID STAT\n`
            + '· · · · · · ·\n'
            + `Valid: ${ATTRIBUTE_ORDER.join(', ')}\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if (amt <= 0) {
          await reply(`❌ Amount must be positive.\n📖 ${story()}`, event.messageID);
          return;
        }
        if (available < amt) {
          await reply(
            `❌ NOT ENOUGH POINTS\n`
            + `You have ${available} attribute point${available > 1 ? 's' : ''} available.\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        const cur = Number(attrs[key] || 5);
        const curSpent = Math.max(0, cur - 5);
        if (spent - curSpent + amt > totalPoints) {
          await reply(`❌ That would exceed your total attribute points.\n📖 ${story()}`, event.messageID);
          return;
        }
        attrs[key] = cur + amt;
        await save(userDoc);
        await reply(
          `💪 ATTRIBUTE ALLOCATED\n`
          + '· · · · · · ·\n'
          + `${ATTRIBUTES[key].emoji} ${ATTRIBUTES[key].label}: ${cur} → ${cur + amt}\n`
          + `⚡ Points remaining: ${available - amt}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      // List view
      const lines = ATTRIBUTE_ORDER.map((k) => {
        const a = ATTRIBUTES[k];
        const val = Number(attrs[k] || 5);
        const bonus = ((val - 5) * 2).toFixed(0);
        return `${a.emoji} **${a.label}**: ${val} (${bonus > 0 ? '+' : ''}${bonus}%) — ${a.desc}`;
      });

      await reply(
        `💪 **ATTRIBUTES** — Level ${level}\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `⚡ Attribute points: ${totalPoints} total · ${spent} spent · ${available} available\n`
        + `📈 Awakening bonus: +${awake.awakeningLevel * 3} points\n`
        + `💡 Allocate: \`!attributes stat <name> <amount>\` (e.g. \`!attributes stat strength 2\`)\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 21
  // ─────────────────────────────────────────────────────────
  {
    name: 'skill',
    aliases: ['skills'],
    category: 'rpg',
    description: '🔮 Skill book — every academy skill, owned or locked, with your class power and skill ranks',
    usage: '!skill',
    hint: 'The full skill book: owned powers show their rank, locked ones show the cost. Buy with `!learn`, upgrade with `!skillupgrade`, and test them in `!battle` or `!duel`. The loop: `!skill` → `!learn` → `!skillupgrade` → `!battle`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'skill', async () => {
      await react('🔮');
      const data = rpg(userDoc);
      const cls = CLASSES[data.className];
      const store = data.skillLevels;
      const rankOf = (id) => (store && typeof store.get === 'function' ? (store.get(id) || 0) : Number(store && store[id]) || 0);

      const lines = Object.entries(SKILLS).map(([id, s]) => {
        const owned = data.skills.includes(id);
        const rank = owned ? rankOf(id) : 0;
        const mark = owned ? '✅' : '🔒';
        return `${mark} ${s.emoji} **${s.name}** — ${s.effect}${owned && rank ? ` · rank ${rank}` : owned ? '' : ` · ${kc(s.cost)}`}`;
      });

      await reply(
        `📖 SKILL BOOK — ${userDoc.name || 'Hunter'}\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `${cls ? `🎭 Class power (${cls.name}): ${cls.bonus}` : '🎭 No class chosen yet — \`!class\`'}\n`
        + `Owned: ${data.skills.filter((id) => SKILLS[id]).length}/${Object.keys(SKILLS).length}\n`
        + `Buy \`!learn <id>\` · Upgrade \`!skillupgrade <id>\`\n📖 ${story()}`,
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
    description: '📚 Buy a permanent academy skill — Power Strike, Lucky Charm, Iron Will, Swift Foot and more',
    usage: '!learn <powerstrike | luckycharm | ironwill | swiftfoot>',
    hint: '5,000 coins per skill, permanent once bought. Check `!skill` and `!skillslist` for what each one does before you spend. The loop: `!learn` → `!skill` → `!battle` → `!duel` → climb `!top`.',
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
    name: 'skillslist',
    aliases: ['skilllist', 'allskills'],
    category: 'rpg',
    description: '📜 Every skill the academy teaches — costs, effects, and which ones you already know',
    usage: '!skillslist',
    hint: 'The full catalogue of purchasable skills: cost, effect, and a ✅ learned marker on the ones you own. Buy one with `!learn <id>`. Check your owned skills with `!skill`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'skillslist', async () => {
      await react('📜');
      const data = rpg(userDoc);
      const owned = new Set(data.skills || []);

      const lines = Object.entries(SKILLS).map(([id, s]) => {
        const have = owned.has(id) ? ' ✅ learned' : ` 💸 ${kc(s.cost)}`;
        return `${s.emoji} **${s.name}** (\`${id}\`) — ${s.effect}${have}`;
      });

      await reply(
        `📜 ACADEMY SKILLS — ALL ${Object.keys(SKILLS).length}\n`
        + '· · · · · · ·\n'
        + lines.join('\n')
        + '\n\n💡 Learn one: `!learn <id>`\n'
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20
  // ─────────────────────────────────────────────────────────
  // NOTE: the old `!inventoryrpg` (rpg) was removed — the single general
  // inventory command was removed with cmds_11. `!equip` / `!unequip` / `!heal`
  // still read and write the same Inventory
  // document, so nothing lost data.
  //
  // ─────────────────────────────────────────────────────────
  // 21
  // ─────────────────────────────────────────────────────────
  {
    name: 'equip',
    aliases: ['eq'],
    category: 'rpg',
    description: '⚔️ Equip a sword, shield, plate or suit — gear that raises your battle win chance',
    usage: '!equip <item>',
    hint: 'Equip an item from `!inventoryrpg` to apply its bonus: sword +8% win chance, shield +4%, crowbar +3%, titan plate +6% win/+50% loss reduction, null suit +5%, vigil stone -25% loss. Unequipped gear does nothing. The loop: `!shop` → `!equip` → `!battle` → `!duel`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'equip', async () => {
      await react('⚔️');
      const data = rpg(userDoc);
      const itemId = String(args[0] || '').toLowerCase().trim();
      const EQUIPPABLE = {
        sword: { emoji: '⚔️', name: 'iKON Sword', bonus: '+8% win chance' },
        shield: { emoji: '🛡️', name: 'Vault Shield', bonus: '+4% win chance' },
        crowbar: { emoji: '🪓', name: 'Crowbar', bonus: '+3% win chance' },
        titanplate: { emoji: '🛡️', name: 'Titan Plate', bonus: '+6% win chance, -50% loss' },
        nullsuit: { emoji: '🥷', name: 'Null Suit', bonus: '+5% win chance' },
        vigilstone: { emoji: '💠', name: 'Vigil Stone', bonus: '-25% loss penalty' },
      };
      if (!EQUIPPABLE[itemId]) {
        await reply(
          `❌ INVALID ITEM\n`
          + '· · · · · · ·\n'
          + `Usage: \`!equip <${Object.keys(EQUIPPABLE).join(' | ')}>\` — potions are drunk, not equipped.\n📖 ${story()}`,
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

      data.equipped[itemId] = true;
      await save(userDoc);

      const meta = EQUIPPABLE[itemId];
      await reply(
        `⚔️ Equipped ${meta.emoji} ${meta.name}\n`
        + '· · · · · · ·\n'
        + `📊 ${meta.bonus}\n`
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
    description: '📦 Stow equipped gear — takes it off and returns it to your pack, stats drop but item stays',
    usage: '!unequip <item>',
    hint: 'Takes an equipped item off and puts it back in `!inventoryrpg`. The stat bonus drops immediately but the item is not lost. Re-equip it anytime with `!equip <item>`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'unequip', async () => {
      await react('📦');
      const data = rpg(userDoc);
      const itemId = String(args[0] || '').toLowerCase().trim();
      const EQUIPPABLE = {
        sword: '⚔️ iKON Sword',
        shield: '🛡️ Vault Shield',
        crowbar: '🪓 Crowbar',
        titanplate: '🛡️ Titan Plate',
        nullsuit: '🥷 Null Suit',
        vigilstone: '💠 Vigil Stone',
      };
      if (!EQUIPPABLE[itemId]) {
        await reply(
          `❌ INVALID ITEM\n`
          + '· · · · · · ·\n'
          + `Usage: \`!unequip <${Object.keys(EQUIPPABLE).join(' | ')}>\`\n📖 ${story()}`,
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

      delete data.equipped[itemId];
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
    description: '👹 Fight an iKON boss — Level 5+, Klerk the Iron, Madame Vault, Aphecks Unbound, 10,000 coins for a win',
    usage: '!boss',
    hint: 'Three named bosses with level gates. `!boss list` shows who is reachable. Win and you take 10,000 coins plus XP; lose and you pay a penalty. Gear, class and skills all shift your odds. The loop: `!train` → `!equip` → `!defend` → `!boss`.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'boss', async () => {
      await react('👹');
      const sub = String((args && args[0]) || '').toLowerCase();
      const bosses = [
        { name: 'Klerk the Iron', emoji: '🤖', lvl: 10 },
        { name: 'Madame Vault', emoji: '🗝️', lvl: 20 },
        { name: 'Aphecks, Unbound', emoji: '👑', lvl: 40 },
      ];
      if (sub === 'list') {
        const lines = bosses.map((b) => `${b.emoji} **${b.name}** — Lv ${b.lvl}+ ${ (userDoc.level || 1) >= b.lvl ? '✅' : '🔒'}`);
        await reply(`👹 **BOSS LIST**
· · · · · · ·
${lines.join('\n')}
📖 \`!boss\` to fight the highest you can.`, event.messageID);
        return;
      }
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
    description: '🤺 Duel another hunter — 5-turn fight, both stake 1,000, skills decide damage and defense',
    usage: '!duel <user>',
    hint: 'Tag a hunter and both of you stake 1,000 K-Cash. Five turns of strikes, with skills modifying damage, defense, healing and counterstrikes. Winner takes the pot. Requires a class from `!selectclass`. The loop: `!train` → `!learn` → `!duel` → `!profile compare`.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'duel', async () => {
      await react('🤺');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'history' || sub === 'stats') {
        const data = rpg(userDoc);
        await reply(`🤺 **DUEL RECORD**
· · · · · · ·
Wins: ${num(data.stats.duelsWon)}
Losses: ${num(data.stats.duelsLost)}
Win rate: ${data.stats.duelsWon + data.stats.duelsLost > 0 ? Math.round(data.stats.duelsWon / (data.stats.duelsWon + data.stats.duelsLost) * 100) + '%' : '—'}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const data = rpg(userDoc);
      const target = await targetOr(reply, event.messageID, args[0], event, 'duel', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Dueling yourself is a strong sign. Seek help at the academy clinic.', event.messageID);
        return;
      }
      if (!data.className) {
        await reply('❌ Pick a class with `!selectclass` before dueling.', event.messageID);
        return;
      }
      const targetData = rpg(target);

      const stake = 100000;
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

      // ── Turn-by-turn 5-turn fight ────────────────────────────────────
      const MAX_TURNS = 5 + (hasSkill(userDoc, 'swiftfoot') ? 1 : 0) + (hasSkill(targetData, 'swiftfoot') ? 1 : 0);
      const BASE_HP = 100;
      let ahp = BASE_HP;
      let bhp = BASE_HP;
      const log = [];

      // Per-fighter skill bonuses
      const aSkills = new Set(data.skills || []);
      const bSkills = new Set(targetData.skills || []);

      const dmgMod = (skills) => {
        let mult = 1;
        let dmgTakenMult = 1;
        if (skills.has('powerstrike')) mult += 0.15;
        if (skills.has('berserk')) { mult += 0.20; dmgTakenMult += 0.10; }
        if (skills.has('shieldwall')) dmgTakenMult -= 0.30;
        return { mult, dmgTakenMult };
      };
      const aMod = dmgMod(aSkills);
      const bMod = dmgMod(bSkills);

      const rollHit = (skills) => Math.random() < (0.8 + (skills.has('focus') ? 0.1 : 0));

      for (let turn = 1; turn <= MAX_TURNS && ahp > 0 && bhp > 0; turn++) {
        // A attacks B
        let admg = 0;
        if (rollHit(aSkills)) {
          admg = Math.floor(rand(12, 22) * aMod.mult * bMod.dmgTakenMult);
          if (bSkills.has('counterstrike') && Math.random() < 0.25) {
            admg = Math.floor(admg * 0.5);
            ahp -= admg;
            log.push(`T${turn} 🤺 ${userDoc.name || 'Hunter'} strikes for ${admg} — ${target.name || 'Hunter'} counterstrikes back for ${admg}!`);
          } else {
            bhp -= admg;
            if (aSkills.has('vampirism')) {
              const heal = Math.floor(admg * 0.15);
              ahp = Math.min(BASE_HP, ahp + heal);
              log.push(`T${turn} 🤺 ${userDoc.name || 'Hunter'} hits ${target.name || 'Hunter'} for ${admg} (vampirism +${heal} HP).`);
            } else {
              log.push(`T${turn} 🤺 ${userDoc.name || 'Hunter'} strikes ${target.name || 'Hunter'} for ${admg} damage.`);
            }
          }
        } else {
          log.push(`T${turn} 🤺 ${userDoc.name || 'Hunter'} swings at ${target.name || 'Hunter'} — missed!`);
        }
        if (aSkills.has('meditate')) { ahp = Math.min(BASE_HP, ahp + 10); }

        if (bhp <= 0) break;

        // B attacks A
        let bdmg = 0;
        if (rollHit(bSkills)) {
          bdmg = Math.floor(rand(12, 22) * bMod.mult * aMod.dmgTakenMult);
          if (aSkills.has('counterstrike') && Math.random() < 0.25) {
            bdmg = Math.floor(bdmg * 0.5);
            bhp -= bdmg;
            log.push(`T${turn} 🤺 ${target.name || 'Hunter'} strikes for ${bdmg} — ${userDoc.name || 'Hunter'} counterstrikes back for ${bdmg}!`);
          } else {
            ahp -= bdmg;
            if (bSkills.has('vampirism')) {
              const heal = Math.floor(bdmg * 0.15);
              bhp = Math.min(BASE_HP, bhp + heal);
              log.push(`T${turn} 🤺 ${target.name || 'Hunter'} hits ${userDoc.name || 'Hunter'} for ${bdmg} (vampirism +${heal} HP).`);
            } else {
              log.push(`T${turn} 🤺 ${target.name || 'Hunter'} strikes ${userDoc.name || 'Hunter'} for ${bdmg} damage.`);
            }
          }
        } else {
          log.push(`T${turn} 🤺 ${target.name || 'Hunter'} swings at ${userDoc.name || 'Hunter'} — missed!`);
        }
        if (bSkills.has('meditate')) { bhp = Math.min(BASE_HP, bhp + 10); }
      }

      const aWon = ahp > bhp;
      const winner = aWon ? userDoc : target;
      const loser = aWon ? target : userDoc;
      const wData = aWon ? data : targetData;
      const lData = aWon ? targetData : data;

      wData.stats.battles += 1;
      wData.stats.wins += 1;
      wData.stats.duelsWon += 1;
      wData.defending = null;
      await payout(winner, stake * 2, 'game:duel_win', { target: loser.name || 'Hunter' });
      await save(winner);
      await recordLoss(loser, 'game:duel_loss', stake);

      const bonus = aSkills.has('luckycharm') || bSkills.has('luckycharm') ? Math.floor(stake * 0.1) : 0;

      await reply(
        `🤺 **DUEL — ${aWon ? 'VICTORY' : 'DEFEAT'}**\n`
        + '· · · · · · ·\n'
        + `vs ${target.name || 'Hunter'}\n`
        + `${log.join('\n')}\n`
        + `· · · · · · ·\n`
        + `🏆 ${winner.name || 'Hunter'}: ${aWon ? ahp : bhp} HP remaining\n`
        + `💀 ${loser.name || 'Hunter'}: ${aWon ? bhp : ahp} HP remaining\n`
        + `💰 Pot: ${kc(stake * 2)}${bonus > 0 ? ` + luckycharm bonus ${kc(bonus)}` : ''}\n`
        + `👛 Your wallet: ${kc(winner.coins)}\n`
        + `🩸 Duel record: ${num(wData.stats.duelsWon)}W / ${num(wData.stats.duelsLost)}L\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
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
    description: '👾 The monster bestiary — slime at level 1 up to the iKON Dragon at level 55, with huntability tags',
    usage: '!monster',
    hint: 'Every wild monster in the academy bestiary, from level 1 slimes to the level 55 iKON Dragon. Each shows its coin payout and whether you can hunt it, it is risky, or it is locked. Fight one with `!battle`.',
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
    description: '🐉 Hunt a scaled random boss — no level gate, payout scales with boss level, gear items boost payout',
    usage: '!huntboss',
    hint: 'A random boss scaled near your level. No level gate and no waiting — just fight. Equipped shop items (blackstar, archiver, ikonforge, ownerssignet, vigilstone, flare, nightvision) improve odds and payout. The loop: `!equip` → `!huntboss` → `!battle` → `!top`.',
    cooldown: 1800,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'huntboss', async () => {
      await react('🐉');
      const level = userDoc.level || 1;
      const data = rpg(userDoc);

      // A boss near your level: within +-5 of your own level, so a newcomer is
      // not handed a boss they cannot possibly beat.
      const bossLevel = Math.max(1, level + rand(-2, 4));
      const bossPool = MONSTERS.filter((m) => Math.abs(m.level - bossLevel) <= 5);
      const boss = pick(bossPool.length ? bossPool : [MONSTERS[MONSTERS.length - 1]]);

      let chance = winChance(userDoc);
      if (bossLevel > level) chance -= 0.05 * Math.ceil((bossLevel - level) / 5);
      chance = Math.max(0.15, chance);

      // Item bonuses from inventory (passive, not consumed)
      const inv = await getInv(userDoc.uid);
      const owned = (inv.items || []).reduce((set, i) => { set.add(i.itemId); return set; }, new Set());
      let coinBonus = 0;
      const itemBonuses = [];
      if (owned.has('blackstar')) { coinBonus += 0.2; itemBonuses.push('blackstar +20%'); }
      if (owned.has('archiver')) { coinBonus += 0.25; itemBonuses.push('archiver +25%'); }
      if (owned.has('ikonforge')) { coinBonus += 0.3; itemBonuses.push('ikonforge +30%'); }
      if (owned.has('ownerssignet')) { coinBonus += 0.5; itemBonuses.push('ownerssignet +50%'); }
      if (owned.has('vigilstone')) { itemBonuses.push('vigilstone +8% hunt'); }
      if (owned.has('flare')) { itemBonuses.push('flare +5% hunt'); }
      if (owned.has('nightvision')) { itemBonuses.push('nightvision +5% hunt'); }

      data.stats.battles += 1;
      if (Math.random() < chance) {
        // Pay from the monster's own table so the reward is tied to what was
        // actually slain and stays consistent with !monster's listing. The
        // coin ranges are already economy-scaled (k()), so pay them directly
        // plus the equipped-item bonus rather than running them through
        // coinReward again, which would double-scale the payout.
        const baseCoins = rand(boss.coin[0], boss.coin[1]);
        const coins = Math.floor(baseCoins * (1 + coinBonus));
        const xp = xpReward(userDoc, 300 + bossLevel * 20);
        data.stats.wins += 1;
        data.stats.bosses += 1;
        await credit(userDoc, coins, 'game:huntboss_win', { boss: boss.name, level: boss.level, items: itemBonuses });
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await save(userDoc);

        const extra = itemBonuses.length ? `\n🎒 Items: ${itemBonuses.join(', ')}` : '';
        await reply(
          `🐉 **SLAIN ${boss.emoji} ${boss.name}** (Lv ${boss.level})\n`
          + '· · · · · · ·\n'
          + `📊 Win chance ${Math.round(chance * 100)}%\n`
          + `💰 +${kc(coins)}${extra}\n`
          + `${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // The penalty scales with the boss so a harder fight costs more, and it
      // stays meaningful at the 1000x economy (was a flat 1,000).
      const loss = lossPenalty(userDoc, Math.max(1000, bossLevel * 250));
      data.stats.losses += 1;
      userDoc.coins = clamp((userDoc.coins || 0) - loss);
      const xp = xpReward(userDoc, 60);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      await save(userDoc);

      await reply(
        `🩸 **${boss.emoji} ${boss.name} (Lv ${boss.level}) FLIES AWAY**\n`
        + '· · · · · · ·\n'
        + `📊 Win chance ${Math.round(chance * 100)}%\n`
        + `💸 -${kc(loss)}\n`
        + `${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
        + `🛡️ Gear and levels win hunts.\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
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
    description: '💉 Free emergency heal — once per hour, no potion needed, restores stamina',
    usage: '!healme',
    hint: 'The academy medic patches you up for free, once per hour. No potion required. Restores HP, clears your defend stance, and gives +1 stamina. The rescue when the shop is shut and you are out.',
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
      data.stamina = Math.min(10, data.stamina + 1);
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
    description: '⚡ Your stamina — spent by quests and adventures, refills 1 per 10 minutes up to 10',
    usage: '!stamina',
    hint: 'The energy that `!quest` and `!adventure` spend. Refills one point every 10 minutes, up to 10 (11 with Swift Foot). Shows how long until the next point. The loop: `!stamina` → `!quest` → `!adventure` → wait → repeat.',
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
    description: '📝 Set your hunter biography — 120 characters of free-form text shown on your profile card',
    usage: '!setbio <text>',
    hint: 'Write a 120-character bio that appears on your `!profile` ID card. It is the only free-form line you get — make it count. The loop: `!setbio` → `!profile` → show off.',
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
    description: "🏷️ Titles — earned at level milestones, with your equipped display title and the next unlock",
    usage: '!title',
    hint: "Titles unlock automatically as you level: New Face, Busker, Slayer, Veteran, Champion, Warlord, Leviathan, Legend, God. `!profile title <name>` equips one you own; it sits above your name on every card. This card shows what you have, what is equipped, and what comes next. Earned, not bought.",
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'title', async () => {
      await react('🏷️');
      const data = rpg(userDoc);
      const level = userDoc.level || 1;
      const owned = data.titles;
      const equipped = userDoc.title || 'none set';
      const next = TITLES.find((t) => !owned.includes(t.title) && level >= t.level)
        || TITLES.find((t) => !owned.includes(t.title));
      const lines = TITLES.map((t) => (
        `${owned.includes(t.title) ? '✅' : level >= t.level ? '🟡' : '🔒'} **${t.title}** — Level ${t.level}${t.title === equipped ? ' · equipped' : ''}`
      ));

      await reply(
        `🏷️ TITLES (Level ${level})\n`
        + '· · · · · · ·\n'
        + `🏷️ Equipped: ${equipped}\n`
        + `${lines.join('\n')}\n`
        + `🎖️ Earned: ${owned.length ? owned.join(', ') : 'none yet'}\n`
        + (next ? `⬆️ Next: ${next.title} at Level ${next.level}\n` : '🏆 Maximum title reached.\n')
        + '📖 Equip one with `!profile title <name>`.\n📖 Titles unlock automatically when you level up.\n📖 ${story()}',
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
    description: '🌐 Academy census — total hunters, average level, total battles, win rate, bosses slain, K-Cash in circulation',
    usage: '!rpgstats',
    hint: 'The whole academy at a glance: how many hunters are enrolled, average level and XP, total battles fought, academy win rate, bosses slain, and total K-Cash in circulation. Pair with `!profile` for your own numbers.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'rpgstats', async () => {
      await react('🌐');
      if (!mongo.isReady()) {
        await reply(
          `💾 CENSUS UNAVAILABLE\n`
          + '· · · · · · ·\n'
          + 'The city grid is down right now.\n'
          + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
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
    description: '🌿 Toggle wild Pokemon spawns in this group chat — on, off, or force a spawn now',
    usage: '!pokemon on | off | spawn',
    hint: 'Group admin only. Turns wild Pokemon spawns on or off for this chat (one every 20 minutes), or forces an immediate spawn with `!pokemon spawn`. Catch one by replying with `!catch <name>`. The loop: `!pokemon on` → `!catch` → `!pokedex`.',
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
  // 35 · POKEMON CATCH
  // ─────────────────────────────────────────────────────────
  {
    name: 'catch',
    aliases: ['pokecatch'],
    category: 'rpg',
    description: '🎯 Catch the Pokemon currently spawned in this group — name it first to claim it',
    usage: '!catch <name>',
    hint: 'Names the Pokemon spawned by `!pokemon` in this chat. First hunter to name it correctly wins it for their `!pokedex`, plus coins and XP. Reply to its message or use the command. The loop: `!pokemon spawn` → `!catch` → `!pokedex`.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'catch', async () => {
      await react('🎯');
      if (!event.isGroup) {
        await reply('❌ Pokemon only spawn in group chats.', event.messageID);
        return;
      }
      const name = args.join(' ');
      if (!name) {
        await reply('❌ Usage: `!catch <name>` — name the Pokemon currently out.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
      if (!group || !group.pokemon || group.pokemon.enabled !== true) {
        await reply('❌ Pokemon are off here. Turn them on with `!pokemon on`.', event.messageID);
        return;
      }
      if (!pokemonSpawn.mayPost(group)) {
        await reply('❌ Catches are paused in this chat.', event.messageID);
        return;
      }
      const cur = group.pokemon.current;
      if (!cur || !cur.messageID || cur.caughtBy) {
        await reply('ℹ️ There is no live Pokemon to catch right now.', event.messageID);
        return;
      }
      if (cur.expiresAt && new Date(cur.expiresAt).getTime() < Date.now()) {
        await reply('⏳ That Pokemon already got away. Wait for the next spawn.', event.messageID);
        return;
      }
      const p = dex.find(name);
      if (!p || p.id !== Number(cur.id)) {
        await reply(`❌ That is not the Pokemon out there now.`, event.messageID);
        return;
      }
      // Claim it — same path as a reply catch.
      cur.caughtBy = String(event.senderID);
      try { await group.save(); } catch (err) {
        await reply('⚠️ Catch failed — try again.', event.messageID);
        return;
      }
      userDoc = await cache.getOrCreateUser(String(event.senderID), api);
      if (!userDoc) return;
      const already = Array.isArray(userDoc.dex) && userDoc.dex.includes(p.id);
      const isNew = !already;
      if (!already) {
        if (!Array.isArray(userDoc.dex)) userDoc.dex = [];
        userDoc.dex.push(p.id);
      }
      userDoc.pokemonCaught = (userDoc.pokemonCaught || 0) + 1;
      const reward = dex.bounty(p);
      await credit(userDoc, reward.coins, 'game:catch_reward', { pokemon: p.id, name: p.name });
      await grantXp(userDoc, reward.xp);
      await save(userDoc);
      await reply(
        `🎉 **${userDoc.name || 'Hunter'} caught ${p.name}!**\n`
        + '· · · · · · ·\n'
        + `${dex.tier(p).symbol} ${dex.tier(p).label} · ${dex.typeLabel(p)}\n`
        + `💰 ${reward.coins.toLocaleString('en-US')} K-Cash · ✨ ${reward.xp.toLocaleString('en-US')} XP\n`
        + `📖 **${isNew ? 'New to your dex!' : 'Another one for the collection.'}**`,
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
    description: '📖 Your Pokemon dex — every species you have caught, filterable by rarity',
    usage: '!pokedex [rarity]',
    hint: 'Your collection of caught Pokemon. They are trophies, not pets — nothing can attack them. Filter by rarity (common, uncommon, rare, epic, legendary, mythic, divine) or see all. Caught via `!catch` after `!pokemon spawn`.',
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
    description: '🐉 Seed the boss table with the city roster — owner only, repopulates boss encounters',
    usage: '!bossseed',
    hint: 'Owner-only command. Fills the boss table with the city roster so a fresh deploy has something to fight. Use `!bossseed reset` to force re-seed existing bosses. Then fight them with `!boss`.',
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
    description: '🔮 Battle simulator — your win chance, possible payout, and exactly what would improve it',
    usage: '!simulate',
    hint: 'Nothing is rolled, nothing is spent, nothing is saved. It runs the same maths as `!battle` and tells you your win chance, possible coin range, and what gear or skills would move the number. The loop: `!simulate` → `!equip` → `!learn` → `!battle`.',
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
    description: '🧙 Academy mentor — names the one free thing you are leaving on the table right now',
    usage: '!mentor',
    hint: 'Reads your profile and prioritizes the next free action: claim `!daily` or `!hourly`, pick a class with `!selectclass`, buy a skill with `!learn`, equip a sword, or spend stamina on `!battle`. Never spends your money for you.',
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
  // RPG quick reference — starter guide and status at a glance
  // ─────────────────────────────────────────────────────────
  {
    name: 'rpg',
    aliases: ['academy', 'hunter'],
    category: 'rpg',
    description: '🎯 Academy dashboard — level, rank, awakening, talents, attributes, weekly quest and next step',
    usage: '!rpg',
    hint: 'Your whole academy status in one glance: level/XP, hunter rank, awakening tier, talents and attributes, equipped gear, skills, weekly quest, battle pass and wallet. `!help rpg` lists every academy command. The loop: `!rpg` → `!exam` → `!rankup` → `!battle`.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'rpg', async () => {
      await react('🎯');
      const data = rpg(userDoc);
      refreshStamina(userDoc);
      const cls = CLASSES[data.className];
      const level = Math.max(1, Number(userDoc.level) || 1);
      const needed = xpNeeded(level);
      const xp = clamp(userDoc.xp || 0);
      const remaining = xpToNext(level, xp);
      const pct = Math.min(100, Math.floor((xp / needed) * 100));
      const equipped = Object.entries(data.equipped || {}).map(([id, item]) => `${item.emoji || '⚙️'} ${item.name}`).join(', ') || 'Nothing';
      const skills = data.skills.length ? data.skills.join(', ') : 'None';
      const rank = clamp(data.examRank || 0);
      const rankName = rank ? ['E Rank','D Rank','C Rank','B Rank','A Rank','S Rank'][rank - 1] || `Rank ${rank}` : 'Unranked';
      const awake = getAwakening(userDoc);
      const talents = getTalents(userDoc);
      const attrs = getAttributes(userDoc);
      const attrSummary = ATTRIBUTE_ORDER.map((k) => `${ATTRIBUTES[k].emoji}${Number(attrs[k] || 5)}`).join(' ');
      const weekly = data.weeklyQuest || {};
      const statKey = { battle: 'battles', win: 'wins', boss: 'bosses', duel: 'duelsWon' }[weekly.type];
      const weeklyCur = statKey ? clamp(data.stats[statKey] || 0) - Number(weekly.baseline || 0) : 0;
      const weeklyLine = weekly.type && weekly.resetAt
        ? `${weekly.type} ${weeklyCur}/${weekly.target}`
        : 'none posted';
      const pass = data.battlePass || { tier: 0, xp: 0 };
      const nextSteps = [];
      if (!data.className) nextSteps.push(`🎭 Pick a class with \`!selectclass\``);
      if (data.stamina < 10) nextSteps.push(`⚡ Stamina is ${data.stamina}/10 — it refills every 10 minutes`);
      if (!rank) nextSteps.push(`🎖️ Take \`!exam\` to earn your first hunter rank`);
      else if (rank < 5 && level >= [10,20,35,50,70][rank - 1]) nextSteps.push(`🎖️ Try \`!rankup\` to reach rank ${rank + 1}`);
      if (!hasEquipped(userDoc, 'sword')) nextSteps.push(`⚔️ Buy a sword with \`!buy potion\` then \`!equip\` it`);
      if (nextSteps.length === 0) nextSteps.push(`⚔️ Try \`!battle\` or \`!attack\` to start fighting`);
      await reply(
        `🎯 **ACADEMY DASHBOARD** — ${userDoc.name || 'Hunter'}\n`
        + '· · · · · · ·\n'
        + `📊 Level ${level} · ${pct}% to next (${remaining}/${needed} XP)\n`
        + `🎖️ Rank: ${rankName} · ✨ Awakening: ${awake.awakeningLevel || 0}/4\n`
        + `🎭 Class: ${cls ? `${cls.emoji} ${cls.name}` : 'Unchosen'}\n`
        + `💪 Attributes: ${attrSummary}\n`
        + `🔮 Talents: ${(talents.talents || []).length} (${level * 2 - (talents.talents || []).reduce((s, id) => s + (TALENTS.find((t) => t.id === id)?.cost || 0), 0)} available)\n`
        + `⚙️ Equipped: ${equipped}\n`
        + `📜 Skills: ${skills}\n`
        + `📅 Weekly: ${weeklyLine}\n`
        + `🎫 Battle pass: tier ${pass.tier} (${num(pass.xp)} XP)\n`
        + `💰 Wallet: ${kc(userDoc.coins)}\n`
        + '· · · · · · ·\n'
        + `Next: ${nextSteps[0]}\n`
        + `📖 \`!help rpg\` — every academy command`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // RPG tournament — bracketed competition with a prize pool
  // ─────────────────────────────────────────────────────────
  {
    name: 'tournament',
    aliases: ['tourney'],
    category: 'rpg',
    description: '🏆 RPG tournament — 500 K-Cash entry, top hunter by battles won takes the purse each hour',
    usage: '!tournament [join|leave|status]',
    hint: 'Pay 500 K-Cash to enter, then win battles to climb the leaderboard. Every hour the top hunter by battles won takes the purse. `!tournament join` to enter, `!tournament leave` to exit, no args for status. The loop: `!tournament join` → `!battle` → `!train` → `!duel` → win.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'tournament', async () => {
      await react('🏆');
      if (!userDoc.tournament) userDoc.tournament = { joined: false, wins: 0, enteredAt: 0 };
      const sub = String(args[0] || '').toLowerCase();

      if (sub === 'join') {
        if (userDoc.tournament.joined) {
          await reply('🏆 You are already in the tournament.', event.messageID);
          return;
        }
        const paid = await wager(userDoc, 50000, 'game:tournament_entry');
        if (!paid.ok) {
          await reply(paid.reason, event.messageID);
          return;
        }
        userDoc.tournament.joined = true;
        userDoc.tournament.enteredAt = Date.now();
        await save(userDoc);
        await reply(
          `🏆 TOURNAMENT JOINED\n`
          + '· · · · · · ·\n'
          + `💸 Entry: 500 K-Cash\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 Win battles to climb the leaderboard.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'leave') {
        if (!userDoc.tournament.joined) {
          await reply('🏆 You are not in the tournament.', event.messageID);
          return;
        }
        userDoc.tournament.joined = false;
        await save(userDoc);
        await reply('🏆 You left the tournament.', event.messageID);
        return;
      }

      // status (default)
      const data = rpg(userDoc);
      await reply(
        `🏆 TOURNAMENT STATUS\n`
        + '· · · · · · ·\n'
        + `🎟️ Joined: ${userDoc.tournament.joined ? 'Yes' : 'No'}\n`
        + `⚔️ Battles: ${data.stats.battles}\n`
        + `🏆 Wins: ${data.stats.wins}\n`
        + `💰 Entry: 500 K-Cash\n`
        + `📖 \`!tournament join\` to enter, \`!tournament leave\` to exit.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Combat upgrades — skill ranks, combat style, battle pass, bounties
  // ─────────────────────────────────────────────────────────
  {
    name: 'skillupgrade',
    aliases: ['upgradeskill'],
    category: 'rpg',
    description: '⬆️ Upgrade an owned skill — raise its rank with coins and XP for a stronger effect',
    usage: '!skillupgrade <skillid>',
    hint: 'Skills bought with `!learn` can be ranked up to level 10. Each rank adds +5% to that skill\'s effect and costs 2,000 K-Cash plus 100 XP per rank, scaling with the current rank. Check `!skill` first. The loop: `!skill` → `!skillupgrade` → `!battle`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'skillupgrade', async () => {
      await react('⬆️');
      const data = rpg(userDoc);
      const id = String(args[0] || '').toLowerCase().trim();
      if (!data.skills.includes(id)) {
        await reply(
          `❌ NOT OWNED\n`
          + '· · · · · · ·\n'
          + `You do not have \`${id}\`. Buy it with \`!learn ${id}\` first.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const store = data.skillLevels;
      const current = store && typeof store.get === 'function' ? (store.get(id) || 0) : Number(store && store[id]) || 0;
      if (current >= 10) {
        await reply(`⬆️ ${SKILLS[id].name} is already rank ${current} (max).`, event.messageID);
        return;
      }
      const cost = 2000 * (current + 1);
      if ((userDoc.coins || 0) < cost) {
        await reply(
          `❌ NOT ENOUGH COINS\n`
          + '· · · · · · ·\n'
          + `${SKILLS[id].name} rank ${current + 1} costs ${kc(cost)}. You have ${kc(userDoc.coins)}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const xp = xpReward(userDoc, 100 * (current + 1));
      userDoc.coins = clamp((userDoc.coins || 0) - cost);
      const { levels, newTitles } = await grantXp(userDoc, xp);
      if (store && typeof store.set === 'function') store.set(id, current + 1);
      else data.skillLevels = { ...(data.skillLevels || {}), [id]: current + 1 };
      await save(userDoc);
      await reply(
        `⬆️ SKILL RANKED UP — ${SKILLS[id].name}\n`
        + '· · · · · · ·\n'
        + `📈 Rank ${current} → ${current + 1} (max 10)\n💰 -${kc(cost)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
        + `✨ Effect bonus: +${(current + 1) * 5}%\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'combatstyle',
    aliases: ['fightingstyle'],
    category: 'rpg',
    description: '🔥 Choose a combat style that changes your battle odds and damage taken',
    usage: '!combatstyle [aggressive | defensive | balanced | precision]',
    hint: 'Aggressive: +10% win chance, +10% damage taken. Defensive: -15% damage taken, -5% win chance. Precision: +10% win chance, -5% damage. Balanced: no bonuses. The style applies to every battle and duel until you change it. The loop: `!combatstyle` → `!battle` → `!duel`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'combatstyle', async () => {
      await react('🔥');
      const data = rpg(userDoc);
      const styles = Object.entries(COMBAT_STYLES);
      const want = String(args[0] || '').toLowerCase().trim();
      if (want && COMBAT_STYLES[want]) {
        data.combatStyle = want;
        await save(userDoc);
        const s = COMBAT_STYLES[want];
        await reply(
          `🔥 COMBAT STYLE SET — ${s.emoji} ${s.name}\n`
          + '· · · · · · ·\n'
          + `${s.desc}\n📈 This applies to every battle and duel.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const lines = styles.map(([id, s]) => `${id === data.combatStyle ? '✅' : '⚪'} **${s.name}** (${id}) — ${s.desc}`).join('\n');
      await reply(
        `🔥 COMBAT STYLES\n`
        + '· · · · · · ·\n'
        + `${lines}\n`
        + `Current: ${data.combatStyle ? COMBAT_STYLES[data.combatStyle].name : 'Balanced (default)'}\n`
        + `Set one with \`!combatstyle <id>\`.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'battlepass',
    aliases: ['rpggamepass'],
    category: 'rpg',
    description: '🎫 Seasonal RPG battle pass — earn pass XP and claim tier rewards',
    usage: '!battlepass [claim]',
    hint: 'A seasonal track with five tiers. Earn pass XP from quests, training and battles, then claim each tier reward when you reach its threshold. The loop: `!battlepass` → train/battle → `!battlepass claim`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'battlepass', async () => {
      await react('🎫');
      const data = rpg(userDoc);
      const pass = data.battlePass || { tier: 0, xp: 0, claimed: [] };
      data.battlePass = pass;
      const tiers = [
        { tier: 0, threshold: 0, coins: 1000, xp: 250, attr: 0, name: 'Recruit' },
        { tier: 1, threshold: 5000, coins: 5000, xp: 1000, attr: 1, name: 'Soldier' },
        { tier: 2, threshold: 15000, coins: 15000, xp: 3000, attr: 1, name: 'Veteran' },
        { tier: 3, threshold: 40000, coins: 40000, xp: 8000, attr: 2, name: 'Elite' },
        { tier: 4, threshold: 100000, coins: 100000, xp: 20000, attr: 3, name: 'Legend' },
      ];
      const current = tiers.find((t) => t.tier === pass.tier) || tiers[0];
      const next = tiers.find((t) => t.tier > pass.tier);
      const claimed = pass.claimed || [];
      const sub = String(args[0] || '').toLowerCase();

      if (sub === 'claim') {
        if (!next) {
          await reply(`🎫 BATTLE PASS — MAX TIER\n· · · · · · ·\nYou are at the final tier. Nothing left to claim.\n📖 ${story()}`, event.messageID);
          return;
        }
        if (pass.xp < next.threshold) {
          await reply(
            `🎫 TOO EARLY TO CLAIM\n`
            + '· · · · · · ·\n'
            + `${next.name} needs ${num(next.threshold)} pass XP (have ${num(pass.xp)}).\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if (claimed.includes(String(next.tier))) {
          await reply(`🎫 You already claimed the ${next.name} reward.`, event.messageID);
          return;
        }
        const coins = coinReward(userDoc, next.coins);
        const xp = xpReward(userDoc, next.xp);
        const attrs = getAttributes(userDoc);
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        if (lowest && next.attr) attrs[lowest.k] = Number(attrs[lowest.k]) + next.attr;
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await credit(userDoc, coins, 'game:battlepass_reward');
        pass.tier = next.tier;
        pass.claimed = [...claimed, String(next.tier)];
        await save(userDoc);
        await reply(
          `🎫 TIER CLAIMED — ${next.name}\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + (next.attr ? `💪 +${next.attr} attribute point → ${ATTRIBUTES[lowest.k].label}\n` : '')
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const lines = tiers.map((t) => {
        const done = pass.tier >= t.tier;
        const claimedHere = claimed.includes(String(t.tier));
        return `${done ? '✅' : '🔒'} **${t.name}** (Tier ${t.tier}) — ${num(t.threshold)} XP · ${kc(t.coins)} · ${num(t.xp)} XP${t.attr ? ` · +${t.attr} attr` : ''}${claimedHere ? ' · claimed' : ''}`;
      });
      await reply(
        `🎫 BATTLE PASS — Tier ${pass.tier} (${current.name})\n`
        + '· · · · · · ·\n'
        + `Pass XP: ${num(pass.xp)}${next ? ` / ${num(next.threshold)} to Tier ${next.tier}` : ' · final tier'}\n`
        + `${lines.join('\n')}\n`
        + `Claim a tier with \`!battlepass claim\`.\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'bounties',
    aliases: ['hunterbounty'],
    category: 'rpg',
    description: '🎯 Take NPC monster bounty contracts and collect rewards when you complete them',
    usage: '!bounties [accept <id> | claim <id>]',
    hint: 'Bounties are contracts against named monsters. Accept up to three at a time, then claim a completed one for coins, XP and attribute points. Harder bounties pay more. The loop: `!bounties` → `!bounties accept <id>` → `!battle` → `!bounties claim <id>`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'bounties', async () => {
      await react('🎯');
      const data = rpg(userDoc);
      if (!data.bounties) data.bounties = { active: [], completed: [] };
      const b = data.bounties;
      const pool = [
        { id: 'rat', name: 'City Rat', level: 2, coins: 300, xp: 80 },
        { id: 'bobby', name: 'Street Thug', level: 8, coins: 1200, xp: 400 },
        { id: 'goblin', name: 'Swamp Goblin', level: 15, coins: 3000, xp: 1000 },
        { id: 'wraith', name: 'Cave Wraith', level: 25, coins: 7000, xp: 2500 },
        { id: 'dragon', name: 'Young Dragon', level: 40, coins: 20000, xp: 7000 },
        { id: 'titanshot', name: 'Titan Shot', level: 55, coins: 50000, xp: 20000 },
      ];
      const sub = String(args[0] || '').toLowerCase();

      if (sub === 'accept') {
        const id = String(args[1] || '').toLowerCase();
        const bounty = pool.find((x) => x.id === id);
        if (!bounty) {
          await reply(`❌ UNKNOWN BOUNTY\n· · · · · · ·\nTry \`!bounties\` for the list.\n📖 ${story()}`, event.messageID);
          return;
        }
        if (b.active.some((x) => x.id === id)) {
          await reply(`🎯 You already have the ${bounty.name} contract.`, event.messageID);
          return;
        }
        if (b.active.length >= 3) {
          await reply(`🎯 LIMIT REACHED\n· · · · · · ·\nYou already have three active contracts. Claim one first.\n📖 ${story()}`, event.messageID);
          return;
        }
        b.active.push({ ...bounty, acceptedAt: new Date() });
        await save(userDoc);
        await reply(
          `🎯 BOUNTY ACCEPTED — ${bounty.name}\n`
          + '· · · · · · ·\n'
          + `Level ${bounty.level} · ${kc(bounty.coins)} · ${num(bounty.xp)} XP\n`
          + `Defeat it, then \`!bounties claim ${id}\`.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'claim') {
        const id = String(args[1] || '').toLowerCase();
        const idx = b.active.findIndex((x) => x.id === id);
        if (idx < 0) {
          await reply(`❌ NO SUCH ACTIVE BOUNTY\n· · · · · · ·\nTry \`!bounties\` for your contracts.\n📖 ${story()}`, event.messageID);
          return;
        }
        const bounty = b.active[idx];
        const chance = Math.min(0.9, winChance(userDoc) - (bounty.level - (userDoc.level || 1)) * 0.05);
        if (Math.random() > chance) {
          b.active.splice(idx, 1);
          await save(userDoc);
          await reply(
            `💀 BOUNTY FAILED — ${bounty.name}\n`
            + '· · · · · · ·\n'
            + `You fell before the contract was settled.\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        b.active.splice(idx, 1);
        b.completed.push({ ...bounty, completedAt: new Date() });
        const coins = coinReward(userDoc, bounty.coins);
        const xp = xpReward(userDoc, bounty.xp);
        const attrs = getAttributes(userDoc);
        const lowest = ATTRIBUTE_ORDER.reduce((best, k) => {
          const v = Number(attrs[k] || 5);
          return !best || v < best.v ? { k, v } : best;
        }, null);
        if (lowest) attrs[lowest.k] = Number(attrs[lowest.k]) + 1;
        const { levels, newTitles } = await grantXp(userDoc, xp);
        await credit(userDoc, coins, 'game:bounty_reward');
        await save(userDoc);
        await reply(
          `🎯 BOUNTY COMPLETE — ${bounty.name}\n`
          + '· · · · · · ·\n'
          + `💰 +${kc(coins)}\n${(await xpTail(userDoc, xp, levels, newTitles)).join('\n')}\n`
          + `💪 +1 attribute point → ${ATTRIBUTES[lowest.k].label}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const lines = pool.map((x) => {
        const active = b.active.some((y) => y.id === x.id);
        const done = b.completed.some((y) => y.id === x.id);
        return `${active ? '🟢' : done ? '✅' : '⚪'} **${x.name}** (L${x.level}) — ${kc(x.coins)} · ${num(x.xp)} XP${active ? ' · active' : done ? ' · completed' : ''}`;
      });
      await reply(
        `🎯 HUNTER BOUNTIES\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `Active: ${b.active.length}/3 · Completed: ${b.completed.length}\n`
        + `Accept: \`!bounties accept <id>\` · Claim: \`!bounties claim <id>\`\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Survival, gathering and reputation
  // ─────────────────────────────────────────────────────────
  {
    name: 'gather',
    aliases: ['resources'],
    category: 'rpg',
    description: '⛏️ Gather raw resources — wood, stone, ore, herbs or scales, scaled to your level',
    usage: '!gather',
    hint: 'Spend stamina and a short cooldown to harvest a resource matched to your level. Materials feed `!craft` and upgrades. The loop: `!gather` → `!craft` → `!equip`.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gather', async () => {
      await react('⛏️');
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

      const last = userDoc.timers && userDoc.timers.gather ? new Date(userDoc.timers.gather).getTime() : 0;
      if (last && Date.now() - last < 600 * 1000) {
        await reply(
          `⛏️ STILL AT THE MINE\n`
          + '· · · · · · ·\n'
          + `Come back in ${fmt.dur(Math.ceil((600 * 1000 - (Date.now() - last)) / 1000))}.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const level = userDoc.level || 1;
      const nodes = [
        { id: 'wood', name: 'wood', min: 1 },
        { id: 'stone', name: 'stone', min: 5 },
        { id: 'ore', name: 'ore', min: 12 },
        { id: 'herb', name: 'herb', min: 20 },
        { id: 'scale', name: 'dragon scale', min: 35 },
      ].filter((n) => level >= n.min);
      const node = pick(nodes.length ? nodes : [{ id: 'wood', name: 'wood' }]);
      const qty = 1 + Math.floor(level / 10);
      const inv = await getInv(userDoc.uid);
      await addItem(inv, node.id, qty);
      if (!userDoc.timers) userDoc.timers = {};
      userDoc.timers.gather = new Date();
      data.gatherRuns = clamp(data.gatherRuns) + 1;
      data.stamina -= 1;
      data.lastStamina = new Date();
      await save(userDoc);

      await reply(
        `⛏️ GATHERED ${qty}x ${node.name}\n`
        + '· · · · · · ·\n'
        + `You worked the ${node.name} patch and filled your pack.\n`
        + `📦 Inventory: ${qty}x ${node.id}\n`
        + `⚡ Stamina: ${data.stamina}/10 · Gathers: ${data.gatherRuns}\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'survival',
    aliases: ['survivalstatus'],
    category: 'rpg',
    description: '❤️ Check or fix your survival state — hunger, thirst, energy and health',
    usage: '!survival [eat | drink | rest]',
    hint: 'Survival drains slowly over real time. `!survival eat` / `!survival drink` consume food or water from your inventory; `!survival rest` restores energy and health. The loop: `!survival eat` → `!battle` → `!survival rest`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'survival', async () => {
      await react('❤️');
      const data = rpg(userDoc);
      const s = getSurvival(userDoc);

      // Passive drain: 1 point per hour per need, never below zero.
      const last = s.lastTick ? new Date(s.lastTick).getTime() : Date.now();
      const hours = Math.max(0, Math.floor((Date.now() - last) / (60 * 60 * 1000)));
      if (hours > 0) {
        s.hunger = clamp(s.hunger - hours);
        s.thirst = clamp(s.thirst - hours);
        s.energy = clamp(s.energy - hours);
        s.health = clamp(s.health - Math.floor(hours / 2));
        s.lastTick = new Date();
      }

      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'eat' || sub === 'food') {
        const inv = await getInv(userDoc.uid);
        const taken = await removeItem(inv, 'food', 1);
        if (!taken) {
          await reply(`🍽️ NO FOOD IN YOUR PACK\n· · · · · · ·\nGather or buy food first.\n📖 ${story()}`, event.messageID);
          return;
        }
        s.hunger = clamp(s.hunger + 35);
        s.health = clamp(s.health + 5);
        await save(userDoc);
        await reply(`🍽️ YOU ATE\n· · · · · · ·\nHunger ${s.hunger}/100 · Health ${s.health}/100\n📖 ${story()}`, event.messageID);
        return;
      }
      if (sub === 'drink' || sub === 'water') {
        const inv = await getInv(userDoc.uid);
        const taken = await removeItem(inv, 'water', 1);
        if (!taken) {
          await reply(`💧 NO WATER IN YOUR PACK\n· · · · · · ·\nGather or buy water first.\n📖 ${story()}`, event.messageID);
          return;
        }
        s.thirst = clamp(s.thirst + 35);
        await save(userDoc);
        await reply(`💧 YOU DRANK\n· · · · · · ·\nThirst ${s.thirst}/100\n📖 ${story()}`, event.messageID);
        return;
      }
      if (sub === 'rest') {
        s.energy = clamp(s.energy + 45);
        s.health = clamp(s.health + 12);
        await save(userDoc);
        await reply(`😴 YOU RESTED\n· · · · · · ·\nEnergy ${s.energy}/100 · Health ${s.health}/100\n📖 ${story()}`, event.messageID);
        return;
      }

      await reply(
        `❤️ SURVIVAL STATUS\n`
        + '· · · · · · ·\n'
        + `🍖 Hunger: ${s.hunger}/100\n💧 Thirst: ${s.thirst}/100\n⚡ Energy: ${s.energy}/100\n❤️ Health: ${s.health}/100\n`
        + `Eat: \`!survival eat\` · Drink: \`!survival drink\` · Rest: \`!survival rest\`\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'reputation',
    aliases: ['factionrep'],
    category: 'rpg',
    description: '🤝 Track and improve faction reputation with the Klerk, the Market, the Underworld and the Academy',
    usage: '!reputation [improve <faction>]',
    hint: 'Reputation is persistent and gates better prices and contracts. `!reputation improve <faction>` costs 500 K-Cash and usually raises it, but can backfire. The loop: `!reputation` → `!reputation improve market` → `!battle`.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'reputation', async () => {
      await react('🤝');
      const data = rpg(userDoc);
      const rep = getReputation(userDoc);
      const factions = [
        { id: 'klerk', name: 'The Klerk Family', desc: 'Authority and safe passage.' },
        { id: 'market', name: 'The Market', desc: 'Better prices and trade deals.' },
        { id: 'underworld', name: 'The Underworld', desc: 'Risky work and big payouts.' },
        { id: 'academy', name: 'The Academy', desc: 'Favored training and exams.' },
      ];

      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'improve' || sub === 'do') {
        const faction = factions.find((f) => f.id === String(args[1] || '').toLowerCase());
        if (!faction) {
          await reply(
            `❌ UNKNOWN FACTION\n`
            + '· · · · · · ·\n'
            + `Factions: ${factions.map((f) => f.id).join(', ')}\n📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        if ((userDoc.coins || 0) < 500) {
          await reply(`💸 YOU NEED 500 K-Cash to attempt this.\n📖 ${story()}`, event.messageID);
          return;
        }
        userDoc.coins = clamp((userDoc.coins || 0) - 500);
        const current = getRep(rep, faction.id);
        const chance = Math.min(0.9, 0.55 + current / 400);
        if (Math.random() < chance) {
          setRep(rep, faction.id, current + 25);
          await save(userDoc);
          await reply(
            `🤝 REPUTATION UP — ${faction.name}\n`
            + '· · · · · · ·\n'
            + `💸 -500 K-Cash\n📈 ${faction.name}: ${current} → ${current + 25}\n📖 ${story()}`,
            event.messageID,
          );
        } else {
          setRep(rep, faction.id, current - 10);
          await save(userDoc);
          await reply(
            `💥 REPUTATION SETBACK — ${faction.name}\n`
            + '· · · · · · ·\n'
            + `💸 -500 K-Cash\n📉 ${faction.name}: ${current} → ${current - 10}\n📖 ${story()}`,
            event.messageID,
          );
        }
        return;
      }

      const lines = factions.map((f) => {
        const value = getRep(rep, f.id);
        const mark = value >= 200 ? '🏆' : value >= 75 ? '✅' : value > 0 ? '🟡' : '⚪';
        return `${mark} **${f.name}** — ${value} · ${f.desc}`;
      });
      await reply(
        `🤝 FACTION REPUTATION\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `Improve one with \`!reputation improve <faction>\` (500 K-Cash).\n📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Craft items from inventory resources
  // ─────────────────────────────────────────────────────────
  {
    name: 'craft',
    aliases: ['forge', 'build'],
    category: 'rpg',
    description: '🔨 Craft gear from materials — sword, shield, crowbar, titan plate, null suit, vigil stone and potions',
    usage: '!craft <item>',
    hint: 'Turn monster-drop materials into gear: `!craft sword` (2 potions), `!craft shield` (3 potions), `!craft crowbar` (2 wood + 1 stone), `!craft titanplate` (5 ore + 2 potions), `!craft nullsuit` (3 scales), `!craft vigilstone` (3 stones), `!craft potion` (1 diamond). Materials drop from monsters in `!battle` or `!gather`. Then `!equip` the result.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'craft', async () => {
      await react('🔨');
      const item = String(args[0] || '').toLowerCase();
      const inv = await getInv(userDoc.uid);

      const recipes = {
        sword: { cost: { potion: 2 }, result: { id: 'sword', emoji: '⚔️', name: 'iKON Sword' } },
        shield: { cost: { potion: 3 }, result: { id: 'shield', emoji: '🛡️', name: 'Vault Shield' } },
        crowbar: { cost: { wood: 2, stone: 1 }, result: { id: 'crowbar', emoji: '🪓', name: 'Crowbar' } },
        titanplate: { cost: { ore: 5, potion: 2 }, result: { id: 'titanplate', emoji: '🛡️', name: 'Titan Plate' } },
        nullsuit: { cost: { scale: 3 }, result: { id: 'nullsuit', emoji: '🥷', name: 'Null Suit' } },
        vigilstone: { cost: { stone: 3 }, result: { id: 'vigilstone', emoji: '💠', name: 'Vigil Stone' } },
        potion: { cost: { diamond: 1 }, result: { id: 'potion', emoji: '🧪', name: 'iKON Potion' } },
      };

      const recipe = recipes[item];
      if (!recipe) {
        await reply(
          `🔨 CRAFTING\n`
          + '· · · · · · ·\n'
          + `Available: \`!craft sword\` (2 potions), \`!craft shield\` (3 potions), \`!craft crowbar\` (2 wood + 1 stone), \`!craft titanplate\` (5 ore + 2 potions), \`!craft nullsuit\` (3 scales), \`!craft vigilstone\` (3 stones), \`!craft potion\` (1 diamond)\n`
          + `📖 Materials drop from monsters in \`!battle\` or \`!gather\`.`,
          event.messageID,
        );
        return;
      }

      for (const [matId, need] of Object.entries(recipe.cost)) {
        const has = inv.items
          .filter((i) => i.itemId === matId)
          .reduce((s, i) => s + Number(i.qty || 0), 0);
        if (has < need) {
          await reply(`❌ Not enough ${matId}. Have ${has}, need ${need}.`, event.messageID);
          return;
        }
      }

      // Consume materials — decrement qty, drop empty stacks
      for (const [matId, need] of Object.entries(recipe.cost)) {
        let stillNeed = need;
        for (const stack of inv.items) {
          if (stack.itemId !== matId) continue;
          const take = Math.min(Number(stack.qty || 0), stillNeed);
          stack.qty = clamp((stack.qty || 0) - take);
          stillNeed -= take;
          if (stillNeed <= 0) break;
        }
      }
      inv.items = inv.items.filter((i) => Number(i.qty || 0) > 0);
      await inv.save();

      // Add result to equipped/inventory
      if (!userDoc.rpg.equipped) userDoc.rpg.equipped = {};
      userDoc.rpg.equipped[recipe.result.id] = recipe.result;
      await save(userDoc);

      await reply(
        `🔨 CRAFTED\n`
        + '· · · · · · ·\n'
        + `${recipe.result.emoji} ${recipe.result.name} added to your gear.\n`
        + `📖 \`!equip ${recipe.result.id}\` to equip it.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Salvage items for materials
  // ─────────────────────────────────────────────────────────
  {
    name: 'salvage',
    aliases: ['scrap', 'dismantle'],
    category: 'rpg',
    description: '🗑️ Salvage equipped gear — break it down to recover crafting materials',
    usage: '!salvage <item>',
    hint: 'Break down an equipped item from `!inventoryrpg` to recover materials: sword returns 1 potion, shield returns 2 potions, potion returns nothing. The item is gone, the materials go back to your pack for `!craft`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'salvage', async () => {
      await react('🗑️');
      const item = String(args[0] || '').toLowerCase();
      const equipped = rpg(userDoc).equipped || {};

      const returns = {
        sword: { potion: 1 },
        shield: { potion: 2 },
        crowbar: { wood: 2 },
        titanplate: { ore: 5 },
        nullsuit: { scale: 3 },
        vigilstone: { stone: 2 },
        potion: {},
      };

      const ret = returns[item];
      const inv = await getInv(userDoc.uid);
      const inInventory = (inv.items || []).some((i) => i.itemId === item);
      if (!ret || (!equipped[item] && !inInventory)) {
        await reply(
          `🗑️ SALVAGE\n`
          + '· · · · · · ·\n'
          + `Salvage: \`!salvage sword\`, \`!salvage shield\`, \`!salvage crowbar\`, \`!salvage titanplate\`, \`!salvage nullsuit\`, \`!salvage vigilstone\`\n`
          + `Equipped: ${Object.keys(equipped).join(', ') || 'nothing'} · Pack: ${inv.items.map((i) => i.itemId).join(', ') || 'empty'}\n`,
          event.messageID,
        );
        return;
      }

      if (equipped[item]) delete equipped[item];
      if (inInventory) await removeItem(inv, item, 1);
      await save(userDoc);

      for (const [matId, qty] of Object.entries(ret)) {
        if (qty <= 0) continue;
        await addItem(inv, matId, qty);
      }
      await inv.save();

      const gained = Object.entries(ret).filter(([_, q]) => q > 0).map(([id, q]) => `${q}x ${id}`).join(', ') || 'nothing';
      await reply(
        `🗑️ SALVAGED\n`
        + '· · · · · · ·\n'
        + `${item} broken down.\n📦 Recovered: ${gained}\n`,
        event.messageID,
      );
    }),
  },

];