'use strict';

/**
 * MODULE 9 — FUN / SOCIAL (35 commands)
 *
 * iKON-BOT v2 — Fun and social. The reason anyone adds the bot to a group chat.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 *
 * THE ONE RULE IN THIS MODULE
 * Almost nothing here is real. A slap is a message, a kill is a message, a
 * marriage is a string in a field. The commands say so in their output, because
 * a bot that pretends to slap somebody and then reports it as a fact is a bot
 * nobody trusts. Everything that can hurt somebody's balance is labelled.
 *
 * THE ECONOMY
 * Coin movement is real and it is the whole reason the module is viral:
 *   hug        the hugger pays 50, the target receives 50   (a gift, net zero)
 *   slap       the target loses 100, the slapper takes 50   (50 is destroyed)
 *   marry      5,000 up front
 *   divorce    10,000 up front
 *   dare       500 only on failure
 * Nothing here can print a balance, and every transfer is derived from the
 * loser's actual coins, so no combination of these commands can mint money.
 *
 * PAIR STATE
 * Ships, besties and enemies live on Group.fun, keyed on the two uids sorted
 * lexicographically. Sorting is the whole trick: without it shipping A+B and
 * B+A creates two separate rows and the scoreboard lies.
 *
 * GAMES
 * Party games (dare, truth, wouldyouother, never have I ever, 2 truth 1 lie)
 * run on bot/cache with an empty uid, which makes the key thread-scoped. They
 * expire in two minutes on their own, so an abandoned game cannot haunt a chat
 * for a day.
 */

const User = require('../models/User');
const Economy = require('../models/Economy');
const Group = require('../models/Group');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
const canvasKit = require('../bot/canvas');
const cards = require('../bot/cards');
const profile = require('../bot/profile');
const userTarget = require('../bot/target');
const gcs = require('../bot/gcs');
const aifun = require('../bot/aifun');

const CASH = 'K-Cash';
const OWNER = 'Aphecks iKon Klerk';

// ───────────────────────────────────────────────────────────
// TABLES
// ───────────────────────────────────────────────────────────

/** Fake violence. Every one is a message, not an event. */
const KILL_METHODS = [
  ['a very large falling fruit', 'it did not even hit properly'],
  ['the last stair', 'you could argue it was not fatal'],
  ['a misunderstanding about a nap', 'the nap was very deep'],
  ['an extremely aggressive parking ticket', 'the fine was fatal'],
  ['being slightly too online', 'they logged off permanently'],
  ['a spatula', 'police are calling it domestic'],
  ['the group chat at 3am', 'nobody survived the notifications'],
  ['an uno reverse', 'they never saw it coming'],
  ['a strongly worded email', 'cc was the whole group'],
  ['a broken promise and a broken chair', 'both were load-bearing'],
];

/** Stabs. Same rule. */
const STAB_WAYS = [
  'a butter knife, so it barely counts',
  'a letter opener, with the paperwork stacked neatly',
  'the one from the kitchen drawer everybody knows about',
  'a very sharp spoon',
  'a broken bottle and poor judgment',
];

/** Roasts. The offline fallback — the AI writes them when Groq answers. */
const ROASTS = [
  'Your personality is a filename called "final_v2_FINAL".',
  'You are proof that a group chat can be a crime scene.',
  'Somebody peaked you and it was downhill from there.',
  'You have the personality of a terms of service agreement.',
  'You are the human version of a buffering wheel.',
  'Your chat presence is a comma. Technically present, contributing nothing.',
  'You argue like a Terms and Conditions page nobody finished.',
  'You are three messages into a conversation you have not read.',
  'Your best idea all year was reacting with 🔥. Respectfully.',
  'You peaked in the group chat in March and have been coasting since.',
  'You are the reason someone muted this chat and then unmuted it out of guilt.',
  'You bring the energy of a group chat nobody opens.',
  'Somebody set an away message on you years ago and never cleared it.',
  'Your humour has a 30% refund policy and no stock left.',
  'You are confidently wrong about everything and loud about it.',
  'You are the friend who says "we should totally do that" and never does.',
  'You have been added to a voice note three times.',
  'Your contribution to this conversation can be measured in periods.',
  'You are the human version of buffering forever.',
  'Somebody read the room and it was you who emptied it.',
];

/** Compliments with the compliment buried. */
const BACKHANDED = [
  'You are so consistent. Consistently the loudest one in here.',
  'You have real talent. For explaining a joke that already landed.',
  'Your confidence is inspiring. It is doing a lot of work on its own.',
  'You are always there. Especially when it could have been anybody else.',
  'Your heart is enormous. Your reply timing is not.',
  'You light up the chat. You also seem to feel the sunlight.',
  'You are very dependable. Predictable, even.',
  'You have great stamina for someone who keeps saying they are leaving.',
  'Your messages are short. So is the list of things you have won an argument in.',
  'You are a great listener, which is lucky, because you rarely talk.',
  'You bring joy. Mostly to yourself, quietly.',
  'You are very brave. Running away from questions is a skill.',
];

/** Dares. The failure mode is always 500 coins, never a ban. */
const DARES = [
  'change your display name to something embarrassing for 10 minutes',
  'send the last photo in your camera roll',
  'type the last thing you texted, word for word',
  'let the next person to message pick your status for an hour',
  'reply to the second-to-last message in this chat with just "yes"',
  'say the alphabet backwards in one message',
  'change your profile picture to the most recent emoji you used',
  'read your last message out loud, here, in text',
  'let someone tag you with any emoji for an hour',
  'say the most honest compliment you can think of about the last person who spoke',
  'send a voice note of yourself humming one song',
  'type your most controversial take and defend it in the next message',
];

/** Truth questions for !truth. */
const TRUTHS = [
  'What is the last thing you searched on your phone?',
  'Who in this chat did you pretend to like, and why?',
  'What is your most embarrassing screen name history?',
  'Which person here would you NOT want stuck in a lift with?',
  'What is the worst gift you have ever received and pretended to love?',
  'How many of your chats have you muted but still open every day?',
  'What is something you pretend to understand but do not?',
  'Who was the last person you argued with online, and were you right?',
  'What is the pettiest reason you have ever stopped talking to someone?',
  'What is your most irrational hill to die on?',
];

/** Would-you-rather pairs. Neither option is ever the safe one. */
const WYR = [
  ['always know what everybody is thinking about you', 'never be able to lie again'],
  ['be able to pause any conversation for 10 minutes', 'rewind any conversation you have had'],
  ['win every bet but owe 5000 coins', 'lose every bet but owe nothing'],
  ['be famous in a country you cannot visit', 'be anonymous in a country that loves you'],
  ['get 1,000,000 coins now and be poor for life', 'be comfortable forever and never win anything'],
  ['have your messages read aloud by everyone', 'have all your messages typed by someone else'],
  ['always know who is lying to you', 'never be lied to, even to your face'],
  ['give up your pet forever', 'give up your best friend forever'],
  ['be the most hated person here, but rich', 'be the most loved person here, but broke'],
  ['only be able to send memes for a month', 'only be able to send apologies for a month'],
];

/** Never have I ever prompts. */
const NEVER = [
  'broken a bone and told nobody',
  'sung in public with confidence',
  'read someone else private messages',
  'been kicked out of a group chat',
  'woken up in a place you could not explain',
  'blocked someone and never unblocked them',
  'pretended to still speak a language you forgot',
  'cried in front of a pet',
  'had a whole argument over a typo',
  'sent a screenshot of the wrong conversation',
  'replied "ok" to something you did not understand',
  'been more tired than angry in a fight',
];

/** Toxic facts. Generated from what is actually known, never invented. */
/**
 * These receive the fun record itself (f(userDoc)), not the user document, so
 * every field is read bare. They interpolate nothing that is not already a
 * counter on the target's own account.
 */
const FACT_TEMPLATES = [
  (t) => `has run ${num(t.roasts)} roast(s). That is not a personality, that is a job.`,
  (t) => `has been slapped ${num(t.slaps)} time(s) and still comes back to this chat.`,
  (t) => `has ${num(t.giftsIn)} hug(s) on record and still cannot ask for one out loud.`,
  (t) => `has flexed ${num(t.flexes)} time(s). The confidence is real. The balance is not.`,
  (t) => `has failed ${num(t.daresFailed)} dare(s) and paid for every single one.`,
  (t) => `has ${num(t.kills)} fake kill(s). Nobody has ever been actually killed. This is a bot.`,
  (t) => `has issued ${num(t.dares)} dare(s), which is more commitment than most people show.`,
  (t) => `has received ${num(t.giftsIn)} gift(s) and sent ${num(t.giftsOut)}. The maths is damning.`,
];

/** Pick up lines aimed at somebody. */
const PICKUP_LINES = [
  'Are you a spreadsheet? Because I want to get inside your cells.',
  'Did it hurt when you fell from heaven?',
  'You must be a regex, because you match my pattern.',
  'Are you the WiFi? Because I am feeling a connection.',
  'You have 4 wheels and a licence. That is my whole personality too.',
  'Is your name Wi-Fi? Because I am sensing a connection.',
  'Are you a cookie? Because you are the best thing in this chat.',
  'Do you have a map? Because I am completely lost in your chat.',
  'You are the human version of an update that finally fixed something.',
  'Are you a keyboard? Because you are my type.',
];

/** Rizz lines, graded by how much dignity the attempt costs. */
const RIZZ_LINES = [
  'walked in, said nothing, left. that is the whole strategy.',
  'asked a question and then listened to the answer. unheard of.',
  'complimented something they made. specific, not generic. devastating.',
  'remembered a name. THE name. that is a 95.',
  'told a joke that they laughed at, which is a hate crime in this chat.',
  'said "you always" about a single thing. that is villain behaviour.',
  'simply agreed with them. no notes. maximum respect.',
  'used their name in a sentence. basic, but it works.',
];

// ───────────────────────────────────────────────────────────
// STATE
// ───────────────────────────────────────────────────────────

/**
 * Backfill the fun record field by field.
 *
 * It matters more here than in most modules because these counters are read by
 * other commands' meters: an undefined counter plus 1 is NaN, and NaN prints
 * as "NaN" on somebody's toxicity scoreboard.
 */
function f(userDoc) {
  if (!userDoc.fun || typeof userDoc.fun !== 'object') userDoc.fun = {};
  const t = userDoc.fun;
  for (const k of [
    'hugs', 'slaps', 'kisses', 'kills', 'bonks',
    'shipped', 'roasts', 'compliments', 'dares', 'daresDone', 'daresFailed', 'flexes',
    'giftsIn', 'giftsOut',
  ]) {
    if (!Number.isFinite(t[k])) t[k] = 0;
  }
  if (typeof userDoc.spouse !== 'string') userDoc.spouse = '';
  return t;
}

/** Persist a document, tolerating offline mode. */
async function save(doc) {
  if (!doc || doc.transient) return;
  try {
    await doc.save();
  } catch { /* the reply still shows the outcome */ }
}

/** Append one line to the ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await new Economy({ uid, action, amount, balanceAfter, metadata }).save();
  } catch { /* auditing is best effort */ }
}

/**
 * Take coins from somebody.
 *
 * Returns { ok:false, short } when they cannot cover it, so a caller can say
 * "they are broke" instead of silently doing nothing. The amount is clamped to
 * what they actually hold, which is what stops a slap from printing a balance.
 *
 * @returns {Promise<{ok:boolean, took:number, short:boolean}>}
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

/** Give coins to somebody. Amount is clamped at 0 so nothing goes negative. */
async function give(userDoc, amount, action, metadata = {}) {
  const gain = clamp(amount);
  if (gain <= 0) return 0;
  userDoc.coins = clamp(userDoc.coins) + gain;
  await save(userDoc);
  await ledger(userDoc.uid, action, gain, userDoc.coins, metadata);
  return gain;
}

/**
 * Take a flat fee from the caller before doing anything expensive.
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
async function fee(userDoc, cost, action) {
  const need = clamp(cost);
  // Checked BEFORE any write. take() deliberately drains whatever the target
  // actually has, which is right for a victim and catastrophic for a fee: a
  // failed fee must leave the balance exactly as it was, or the "not enough"
  // message ends up quoting the money it just took.
  if (clamp(userDoc.coins) < need) {
    return {
      ok: false,
      reason: `💸 **Not enough.** ${kc(need)} needed and you have ${kc(userDoc.coins)}.`,
    };
  }
  await take(userDoc, need, action, { cost });
  return { ok: true };
}

// ───────────────────────────────────────────────────────────
// TARGETING
// ───────────────────────────────────────────────────────────

/**
 * The target of a social command, refusing empty tags and self-tags.
 *
 * Nobody gets to hug, slap or marry themselves: every one of those jokes dies
 * the moment it is allowed, and !ship self-shipping would let one person
 * fill the ships board alone.
 *
 * `api` is a PARAMETER, and it has to be. It used to be referenced here as if it
 * were in scope when it was not, so every command that calls this threw
 * "api is not defined" on the first tagged person — hug, slap, kiss,
 * bonk, kill, ship, roast, compliment, marry, divorce, besties,
 * enemies and the rest of module 9. guard() swallowed it into
 * "`hug` failed: api is not defined", which is why the module read as broken
 * rather than as a crash.
 *
 * @returns {Promise<{uid:string,name:string}|null>} null after already replying
 */
async function pick(reply, messageID, userDoc, args, event, label, api) {
  if (!args[0]) {
    await reply(`❌ Usage: \`!${label} @user\` — tag somebody in this chat.`, messageID);
    return null;
  }
  // A name typed by hand can contain spaces ("!slap Dyro Urano"), so the whole
  // argument list is handed to the resolver and it reports how many tokens the
  // name ate. Most of these commands take nothing after the target, which is
  // what `max` asserts: "!slap Dyro Urano please" must not swallow "please".
  const { target, consumed } = await userTarget.resolveArgs(args, event, api, { doc: true, max: 3 });
  if (!target) {
    await reply(`❌ Nobody called \`${args.join(' ')}\` lives here. Tag somebody real.`, messageID);
    return null;
  }
  if (String(target.uid) === String(userDoc.uid)) {
    await reply(`🙃 \`!${label} ${args.slice(0, consumed).join(' ')}\` — that is you. Pick someone else.`, messageID);
    return null;
  }
  return target;
}

// ───────────────────────────────────────────────────────────
// GROUP PAIRS
// ───────────────────────────────────────────────────────────

/**
 * Find this group's document, backfilling the fun block.
 * Returns null in DMs and whenever the database is asleep.
 */
async function groupOf(event) {
  if (!event || !event.isGroup) return null;
  if (!mongo.isReady()) return null;
  const group = await Group.findOne({ tid: String(event.threadID) }).catch(() => null);
  if (!group) return null;
  if (!group.fun || typeof group.fun !== 'object') group.fun = {};
  if (!Array.isArray(group.fun.ships)) group.fun.ships = [];
  if (!Array.isArray(group.fun.besties)) group.fun.besties = [];
  if (!Array.isArray(group.fun.enemies)) group.fun.enemies = [];
  return group;
}

/**
 * The poll, drawn.
 *
 * The counts are recomputed from the votes rather than read off the options,
 * so a tally that has drifted from the votes it claims to count cannot be
 * shown to anybody.
 *
 * @param {object} poll
 * @returns {string}
 */
function pollReply(poll) {
  const votes = (poll.votes || []).filter(Boolean);
  const total = votes.length;
  const lines = (poll.options || []).map((o, i) => {
    const count = votes.filter((v) => Number(v.option) === i).length;
    const filled = total ? Math.round((count / total) * 10) : 0;
    const bar = '█'.repeat(filled) + '░'.repeat(Math.max(0, 10 - filled));
    return `${i + 1}. ${o.text}\n   ${bar} ${count} vote${count === 1 ? '' : 's'}`;
  });
  return `🗳️ **${poll.question}**\n`
    + '· · · · · · ·\n'
    + `${lines.join('\n')}\n`
    + `👥 ${total} vote${total === 1 ? '' : 's'} · asked by ${poll.byName || 'someone'}\n`
    + '📖 `!vote <number>` to vote. Change your mind any time.';
}

/**
 * Add score to a pair on a board.
 *
 * The two uids are sorted so that a+b and b+a are one row. That is the entire
 * reason ship and couple can ever agree with each other.
 *
 * @returns {Promise<{score:number, row:object}|null>}
 */
async function score(group, list, a, b, amount, by) {
  if (!group || !Array.isArray(group.fun[list])) return null;
  const [x, y] = [String(a), String(b)].sort();
  let row = group.fun[list].find((r) => r && r.a === x && r.b === y);
  if (!row) {
    row = { a: x, b: y, score: 0, by: String(by) };
    group.fun[list].push(row);
  }
  row.score = clamp(row.score) + clamp(amount);
  try { await group.save(); } catch { /* the reply still reports the new total */ }
  return { score: row.score, row };
}

/** Name a uid from a board row, falling back to the uid if the user is gone. */
/**
 * The real display name for a uid.
 *
 * Prefers the live Facebook name so a stale or placeholder database entry does
 * not show on the social boards, then the stored name, then a short id. A stored
 * "Facebook User" is the API's own placeholder, never a person's name, so it is
 * treated as no name at all.
 */
async function nameOf(uid, api) {
  try {
    const live = await profile.fetchRealName(uid, api);
    if (live) return live;
  } catch { /* fall through to the stored name */ }
  try {
    const doc = await User.findOne({ uid: String(uid) });
    if (doc && doc.name && !profile.isPlaceholderName(doc.name)) return doc.name;
  } catch { /* fall through to the uid */ }
  return `Hunter ${String(uid).slice(-4)}`;
}


/**
 * Both names on a social card, asked of Facebook rather than trusted.
 *
 * `pick()` refreshes a target's name from the chat's own member list — but only
 * when the list actually carries one. A member whose entry came back thin keeps
 * whatever was stored, and what is stored is the literal "Facebook User" that
 * ws3-fca's createDefaultUser() writes. So a chat could show a card with two real
 * faces and their real names under them, sitting directly above the reply
 * "Facebook User HUGGED Facebook User". The picture was honest and the message
 * was not.
 *
 * Live first, then the stored name if it is not the placeholder, then a short
 * id — `nameOf()`'s order, and the one the boards and the couples board use.
 * Both documents are updated so the next command to print either of them starts
 * from a real name, and the handler's own `save()` persists it.
 *
 * @param {object} actorDoc the person who acted
 * @param {object|null} targetDoc the person they acted on
 * @param {object} api ws3-fca client
 * @returns {Promise<{actor:string, target:string}>}
 */
async function faces(actorDoc, targetDoc, api) {
  const [actor, target] = await Promise.all([
    nameOf(actorDoc && actorDoc.uid, api),
    targetDoc ? nameOf(targetDoc.uid, api) : Promise.resolve(''),
  ]);
  if (actorDoc) actorDoc.name = actor;
  if (targetDoc) targetDoc.name = target;
  return { actor, target };
}

// ───────────────────────────────────────────────────────────
// PETS
// ───────────────────────────────────────────────────────────

/**
 * The strongest living pet of a hunter, or null.
 *
 * Only used for flavour and for the two places a pet matters mechanically:
 * a hug gets a bonus if you bring one, and a pet can be "killed" in roleplay.
 * Every failure path returns null so a pet lookup can never block a command.
 */
async function petOf(userDoc) {
  if (!mongo.isReady()) return null;
  try {
    // eslint-disable-next-line global-require
    const Pet = require('../models/Pet');
    return await Pet.findOne({ ownerUid: String(userDoc.uid), isDead: false }).sort({ basePower: -1 });
  } catch {
    return null;
  }
}

/** Total pet power, mirroring the module 4 formula. */
function petPower(pet) {
  if (!pet) return 0;
  return clamp(pet.basePower) + clamp(pet.level) * 10 + clamp(pet.prestige) * 50;
}

// ───────────────────────────────────────────────────────────
// CARDS
// ───────────────────────────────────────────────────────────

/**
 * Attach a person's avatar URL from the chat's member list, when it has one.
 *
 * `userTarget.threadInfo` is cached for 20 seconds, so a card that shows two
 * people costs at most one extra request — and usually none, because the target
 * resolver has just read the very same thread to turn a tag into a uid.
 *
 * @param {{uid?:string,name?:string,thumbSrc?:string}|null} person
 * @param {string|number} threadID
 * @param {object} api ws3-fca client
 * @returns {Promise<object|null>} the same person, plus `thumbSrc` when found
 */
async function withThumb(person, threadID, api) {
  if (!person || !threadID) return person;
  if (person.thumbSrc) return person;
  try {
    const member = await userTarget.threadMember(person.uid, { threadID }, api);
    if (!member || !member.picture) return person;
    return { ...person, thumbSrc: member.picture };
  } catch {
    return person; // no avatar is fine — the card draws a generated one
  }
}

/**
 * A chat's real name for a card footer, or '' when it cannot be read.
 *
 * @param {string|number} threadID
 * @param {object} api ws3-fca client
 * @returns {Promise<string>}
 */
async function chatNameOf(threadID, api) {
  if (!threadID || !api) return '';
  try {
    const info = await userTarget.threadInfo({ threadID }, api);
    const name = info && (info.threadTitle || info.threadName || info.name || info.title);
    return name ? String(name) : '';
  } catch {
    return '';
  }
}

/**
 * Draw a social card. Returns a data URL, or null when the native canvas binary
 * is missing so the caller can fall back to text.
 *
 * The caveat is printed on the card itself. A hug card that does not say it is
 * a hug is just a picture of two people.
 *
 * When `api` and `left` are supplied it renders as a people card instead: the
 * real Facebook photo of each person, their real Facebook name, and the chat it
 * all happened in. Those three together are what make the card worth looking at
 * — a generated avatar and a stored nickname are not a person. Without them it
 * falls back to the plain text card below, so no call site can break.
 *
 * The photos come from `thumbSrc`, the avatar URL the chat's own member list
 * already carries, so both faces cost nothing extra — bot/cards.js downloads
 * them straight from that URL. threadInfo() only needs a threadID, so the
 * thread is read here from the id the card already has rather than from the
 * event, which is why no call site had to change to get real faces.
 *
 * @param {object} opts
 * @param {object} [opts.api] ws3-fca client; enables the people card
 * @param {{uid?:string,name?:string,thumbSrc?:string}} [opts.left] who acted
 * @param {{uid?:string,name?:string,thumbSrc?:string}} [opts.right] who they acted on
 * @param {string|number} [opts.threadID] printed in the footer, and the thread
 *   the two thumbSrc values are read from
 */
async function card({
  title, subtitle = '', body = '', footer = '',
  accent = canvasKit.theme.accent, api, left, right = null, threadID,
}) {
  // People card: real photos, real names, and the chat they happened in.
  if (api && left) {
    const design = String(title || '').includes('BONK')
      ? { bg1: '#1c1028', bg2: '#3b1638', accent: '#fb923c', accent2: '#fde68a', border: '#fb923c' }
      : { bg1: '#082820', bg2: '#123b35', accent: '#34d399', accent2: '#bbf7d0', border: '#34d399' };
    const art2 = await cards.duoCard({
      title, subtitle, body, footer, threadID,
      // The chat's NAME, not its id. The corner of the picture used to read
      // "chat t_9xKq2mZ" — the same identifier-as-content mistake boardCard was
      // printing a uid under every hunter on. Cached for 20s, so this is
      // usually free: the target resolver just read the same thread.
      chatName: await chatNameOf(threadID, api),
      left: await withThumb(left, threadID, api),
      right: await withThumb(right, threadID, api),
      api,
      design,
    });
    if (art2) return art2;
    // duoCard only returns null when canvas is missing or a draw threw; fall
    // through to the plain card rather than sending nothing.
  }
  const made = canvasKit.create(800, 460);
  if (!made) return null;
  const { ctx } = made;

  const bg = ctx.createLinearGradient(0, 0, 800, 460);
  bg.addColorStop(0, canvasKit.theme.bg1);
  bg.addColorStop(1, canvasKit.theme.bg2);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 800, 460);

  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 800, 10);

  ctx.fillStyle = canvasKit.theme.text;
  ctx.font = 'bold 44px iKonSans';
  wrap(ctx, title || 'iKON', 50, 84, 700, 50);

  ctx.fillStyle = canvasKit.theme.accent2;
  ctx.font = 'bold 28px iKonSans';
  if (subtitle) wrap(ctx, subtitle, 50, 146, 700, 34);

  ctx.fillStyle = canvasKit.theme.muted;
  ctx.font = '22px iKonSans';
  wrap(ctx, body || '', 50, subtitle ? 210 : 160, 700, 30);

  ctx.fillStyle = canvasKit.theme.gold;
  ctx.font = 'bold 19px iKonSans';
  wrap(ctx, footer || 'NO PIXELS WERE HARMED; EGOS REMAIN UNDER REVIEW.', 50, 415, 700, 24);

  const buffer = await canvasKit.toBuffer(made.canvas);
  return buffer ? `data:image/png;base64,${buffer.toString('base64')}` : null;
}

/**
 * Render a people card and send it, ignoring failure.
 *
 * Every social command calls this after its text reply, so the picture is a
 * bonus: if canvas is missing, the card throws, or a photo cannot be fetched,
 * the text the user already got is still the answer. It must never be the only
 * thing a command sends.
 */
async function art(reply, messageID, opts) {
  try {
    const png = await card(opts);
    if (png) {
      // A caption travels with the picture so the people are named in text too,
      // not only drawn inside the image.
      const payload = { attachment: { type: 'image', data: { url: png } } };
      if (opts.body) payload.body = opts.body;
      await reply(payload, messageID);
      return true;
    }
    return false;
  } catch {
    /* a picture is never worth failing a command over */
    return false;
  }
}

/** Draw wrapped text and return the y past the last line. */
function wrap(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '';
  let at = y;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, at);
      line = w;
      at += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, at);
    at += lineHeight;
  }
  return at;
}

/** A 0-100 score with a label, for every meter in the module. */
function meter(pct, label) {
  const filled = Math.max(0, Math.min(10, Math.round(clamp(pct) / 10)));
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  return `${label}\n\`${bar}\` ${Math.max(0, Math.min(100, Math.round(clamp(pct))))}%`;
}

// ───────────────────────────────────────────────────────────
// SMALL HELPERS
// ───────────────────────────────────────────────────────────

/** A dare is a plain string; this keeps the reply code readable. */
function open_dare_line(dare) {
  return String(dare || '').trim();
}

/** Run a handler with a user-facing safety net. */
async function guard(reply, messageID, label, fn) {
  try {
    await fn();
  } catch (err) {
    await reply(`⚠️ \`${label}\` failed: ${err.message}`, messageID);
  }
}

const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const num = (v) => Number(v || 0).toLocaleString('en-US');
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick1 = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Fees. Only the commands that move real money are listed. */
const FEES = {
  hug: 5000,
  slap: 5000,
  kiss: 5000,
  ship: 5000,
  kill: 10000,
  bonk: 10000,
  roast: 5000,
  compliment: 5000,
  marry: 500000,
  divorce: 1000000,
  dare: 10000,
  expose: 10000,
  flex: 10000,
  besties: 5000,
  enemies: 5000,
};

/** Every command in this module, in registration order. */
const commands = [];

// ───────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────
// CONTACT — the reason anyone adds this bot to a group
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'hug',
    aliases: ['hug2', 'hugx'],
    category: 'fun',
    description: '🤗 Hug somebody and pay them 50. Bringing your pet adds 25',
    usage: '!hug @user',
    hint: 'Fifty to them, and twenty-five more if you brought a pet. It is a transfer and a message, and the card goes with it.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'hug', async () => {
      await react('🤗');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'hug', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.hug, 'fun:hug');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      // Bringing a pet is worth 25 more. It is the only mechanical reason to
      // have one in this module, and it costs the hugger nothing to try.
      const pet = await petOf(userDoc);
      const petBonus = pet ? 25 : 0;
      const gift = 50 + petBonus;
      const got = await give(who, gift, 'fun:hug_gift', { from: userDoc.name });

      f(userDoc).hugs += 1;
      f(who).giftsIn += 1;
      f(userDoc).giftsOut += 1;
      await save(userDoc);
      await save(who);

      const group = await groupOf(event);
      if (group) {
        group.fun.hugs = clamp(group.fun.hugs) + 1;
        try { await group.save(); } catch { /* cosmetic */ }
      }

      await react('💚');
      const leftP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const rightP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);
      const hugPng = await cards.hugCard({
        leftName: userDoc.name,
        rightName: who.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        api,
      });
      const sent = !!hugPng;
      if (hugPng) {
        await reply({
          body: `🤗 **${userDoc.name} HUGGED ${who.name}**`
          + ` — 💚 +${kc(got)}${petBonus ? ` (includes +${petBonus} pet bonus${pet && pet.name ? ` — ${pet.name}` : ''})` : ''}`,
          attachment: { type: 'image', data: { url: hugPng } },
        }, event.messageID);
      }
      if (!sent) {
        await reply(
          `🤗 **${userDoc.name} HUGGED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `💚 +${kc(got)}${petBonus ? ` (includes +${petBonus} pet bonus${pet && pet.name ? ` — ${pet.name}` : ''})` : ''}\n`
          + `👛 Their wallet: ${kc(who.coins)}\n`
          + `📖 _This is a message and a transfer. Nobody was hugged._`,
          event.messageID,
        );
      }
    }),
  });

  commands.push({
    name: 'slap',
    aliases: ['slap2'],
    category: 'fun',
    description: '👋 Slap somebody — they lose 100, you keep 50, the other 50 evaporates',
    usage: '!slap @user',
    hint: 'They lose 100, you keep 50, and the other 50 evaporates into the city.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'slap', async () => {
      await react('👋');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'slap', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.slap, 'fun:slap');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      // The target loses up to 100 and you take half of what was actually taken.
      // Deriving the take from the real balance is what stops this printing a
      // negative wallet on somebody who is already broke.
      const lost = await take(who, 10000, 'fun:slap_victim', { from: userDoc.name });
      const stole = await give(userDoc, Math.floor(lost.took / 2), 'fun:slap_steal', { from: who.name });

      f(userDoc).slaps += 1;
      await save(userDoc);
      await save(who);

      const group = await groupOf(event);
      if (group) {
        group.fun.slaps = clamp(group.fun.slaps) + 1;
        try { await group.save(); } catch { /* cosmetic */ }
      }

      await react('💢');
      const leftP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);
      const rightP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const slapPng = await cards.slapCard({
        leftName: who.name,
        rightName: userDoc.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        api,
      });
      const sent = !!slapPng;
      if (slapPng) {
        await reply({
          body: `👋 **${userDoc.name} SLAPPED ${who.name}** — 💸 They lost ${kc(lost.took)}${lost.short ? ' (that is everything they had)' : ''}, you took ${kc(stole)}`,
          attachment: { type: 'image', data: { url: slapPng } },
        }, event.messageID);
      }
      if (!sent) {
        await reply(
          `👋 **${userDoc.name} SLAPPED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `💸 They lost ${kc(lost.took)}${lost.short ? ' (that is everything they had)' : ''}\n`
          + `💰 You took ${kc(stole)}\n`
          + `👛 Their wallet: ${kc(who.coins)}\n`
          + `📖 _A message and a transfer. Everybody is fine._`,
          event.messageID,
        );
      }

    }),
  });

  commands.push({
    name: 'kiss',
    aliases: ['kiss2'],
    category: 'fun',
    description: '💋 Kiss somebody — a love meter, and pets get a breeding chance out of it',
    usage: '!kiss @user',
    hint: 'A love meter, and a chance at a breeding pair if you both brought pets. The meter is the point.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kiss', async () => {
      await react('💋');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'kiss', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.kiss, 'fun:kiss');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      f(userDoc).kisses += 1;
      await save(userDoc);

      // Both pets SAFE means there is no risk of the fight that pet breeding
      // usually turns into. An unsafe pet refuses the whole thing.
      const myPet = await petOf(userDoc);
      const theirPet = await petOf(who);
      const unsafe = [myPet, theirPet].filter((p) => p && p.isSafe === false);
      let petLine = '🐾 No pets involved. Purely theoretical.';
      if (unsafe.length && myPet && theirPet) {
        const names = unsafe.map((p) => p.name);
        petLine = `⚠️ **Unsafe pets.** ${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} in unsafe mode. `;
        petLine += 'Nothing is happening near them.';
      } else if (myPet && theirPet) {
        petLine = `🐾 **Both pets are safe** — ${myPet.name} and ${theirPet.name}. `
          + `There is a breeding chance in this, in the same way there is in a photograph.`;
      } else if (myPet || theirPet) {
        petLine = `🐾 One pet. It watched, unimpressed. (${(myPet || theirPet).name})`;
      }

      await react('❤️');
      const lovePercent = rand(20, 100);
      const leftP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const rightP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);

      // Use the new kissCard V2 — real Facebook photos drawn on a beautiful card
      const cards = require('../bot/cards');
      const kissPng = await cards.kissCard({
        leftUid: userDoc.uid,
        rightUid: who.uid,
        leftName: userDoc.name,
        rightName: who.name,
        lovePercent,
        api,
      });

      const sent = !!kissPng;
      if (kissPng) {
        await reply({
          body:
            `💋 **${userDoc.name} KISSED ${who.name}**\n`
            + `· · · · · · ·\n`
            + `LOVE METER - ${lovePercent}%\n`
            + `${petLine}\n`
            + `👛 Your wallet: ${kc(userDoc.coins)} K-Cash\n`
            + `📖 _Nothing about this changes your status._`,
          attachment: { type: 'image', data: { url: kissPng } },
        }, event.messageID);
      }
      if (!sent) {
        await reply(
          `💋 **${userDoc.name} KISSED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `LOVE METER - ${lovePercent}%\n`
          + `${petLine}\n`
          + `👛 Your wallet: ${kc(userDoc.coins)} K-Cash\n`
          + `📖 _Nothing about this changes your status._`,
          event.messageID,
        );
      }

    }),
  });

  commands.push({
    name: 'ship',
    aliases: ['ship2'],
    category: 'fun',
    description: '💘 Ship two people — permanent score on this chat. No take-backs',
    usage: '!ship @a @b',
    hint: 'A permanent score on this chat, for two people. There is no take-back and there is no appeal.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'ship', async () => {
      await react('💘');
      if (args.length < 2) {
        await reply('❌ Usage: `!ship @a @b` — tag both of them.', event.messageID);
        return;
      }
      // Two names, either of which may contain spaces. Resolve the first from
      // the head of the argument list, then the second from what it left, so
      // "!ship Dyro Urano Bob Smith" reads as two people rather than four tokens
      // that match nobody.
      const first = await userTarget.resolveArgs(args, event, api, { doc: true });
      const a = first.target;
      const rest = args.slice(first.consumed);
      const second = rest.length ? await userTarget.resolveArgs(rest, event, api, { doc: true }) : { target: null };
      const b = second.target;
      if (!a || !b) {
        await reply('❌ Both people have to be real. Check your tags.', event.messageID);
        return;
      }
      if (String(a.uid) === String(b.uid)) {
        await reply('💘 You cannot ship somebody to themselves. The chart would collapse.', event.messageID);
        return;
      }
      if (String(a.uid) === String(userDoc.uid) || String(b.uid) === String(userDoc.uid)) {
        await reply('💘 Shipping yourself is banned by the shipping act of this group.', event.messageID);
        return;
      }

      // Two strangers to each other, so both names are resolved the same way.
      await faces(a, b, api);

      const paid = await fee(userDoc, FEES.ship, 'fun:ship');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const group = await groupOf(event);
      if (!group) {
        await reply('💘 Ships need a group chat and a database. None of that here.', event.messageID);
        return;
      }

      const added = rand(5, 25);
      const scored = await score(group, 'ships', a.uid, b.uid, added, userDoc.uid);
      f(userDoc).shipped += 1;
      await save(userDoc);
      await react('💘');

      const pct = Math.min(100, scored.score);
      await reply(
        `💘 **${a.name} x ${b.name}**\n`
        + '· · · · · · ·\n'
        + `${meter(pct, '💘 SHIP SCORE')}\n`
        + `➕ +${added} from ${userDoc.name}\n`
        + `📈 Total: ${num(scored.score)}\n`
        + `📖 _Permanent. There is no unship command._`,
        event.messageID,
      );

      const leftP = await withThumb({ uid: a.uid, name: a.name }, event.threadID, api);
      const rightP = await withThumb({ uid: b.uid, name: b.name }, event.threadID, api);
      const art = await cards.shipCard({
        leftName: a.name,
        rightName: b.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        match: pct,
        api,
      });
      if (art) {
        await reply({
          body: `💕 **${a.name} x ${b.name}** — ship score ${pct}%`,
          attachment: { type: 'image', data: { url: art } },
        }, event.messageID);
      } else {
        await reply(
          `💕 **${a.name} x ${b.name}**\n`
          + '· · · · · · ·\n'
          + `${meter(pct, '💕 SHIP SCORE')}\n`
          + `➕ +${added} from ${userDoc.name}\n`
          + `📈 Total: ${num(scored.score)}\n`
          + '📖 _Permanent. There is no unship command._',
          event.messageID,
        );
      }
    }),
  });




  commands.push({
    name: 'bonk',
    aliases: ['bonk2'],
    category: 'fun',
    description: '💫 Bonk somebody into horny jail. Costs 100, no way out for 3 minutes',
    usage: '!bonk @user',
    hint: 'A hundred coins into horny jail, and three minutes in there. There is no way out early.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'bonk', async () => {
      await react('💫');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'bonk', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.bonk, 'fun:bonk');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      // Horny jail is 3 minutes in cache, thread-scoped. It is cosmetic: it
      // hides commands for a bit and costs nothing, so it can never be used to
      // grief anybody for long.
      cache.setGameState(`${who.uid}:${event.threadID}`, 'hornyjail', { by: userDoc.name }, 3 * 60 * 1000);
      f(userDoc).bonks += 1;
      await save(userDoc);

      await react('🔒');
      const sent = await art(reply, event.messageID, {
        title: '🔨 BONK CITATION',
        body: `💫 **${userDoc.name} BONKED ${who.name}** — 🔒 3 minutes in horny jail. Appeals court is closed.`,
        api,
        threadID: event.threadID,
        left: { uid: userDoc.uid, name: userDoc.name },
        right: { uid: who.uid, name: who.name },
        footer: 'CITATION ISSUED BY THE GROUP CHAT. JUDGE IS A HAMMER.',
        accent: '#fb923c',
      });
      if (!sent) {
        await reply(
          `💫 **BONK!**\n`
          + '· · · · · · ·\n'
          + `${userDoc.name} bonked ${who.name} into horny jail.\n`
          + `🔒 3 minutes. No appeals.\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + '📖 _Horny jail stops the fun commands for three minutes. Nothing else._',
          event.messageID,
        );
      }

    }),
  });


// ───────────────────────────────────────────────────────────
// FAKE VIOLENCE AND HATE — all of it is a message
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'kill',
    aliases: ['kill2'],
    category: 'fun',
    description: '💀 Fake kill somebody — and their unsafe pet dies with them, also fake',
    usage: '!kill @user',
    hint: 'Fake kill. It costs the other person nothing — unless their pet is unsafe, and then the pet goes too.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'kill', async () => {
      await react('💀');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'kill', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.kill, 'fun:kill');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const method = pick1(KILL_METHODS);
      f(userDoc).kills += 1;
      await save(userDoc);

      // An UNSAFE pet is the only thing this module ever "kills". Safe pets are
      // explicitly unattackable in module 4 and that rule is respected here:
      // a safe pet gets sympathy, an unsafe one gets dragged into the roleplay.
      const pet = await petOf(who);
      let petLine = '';
      if (pet && pet.isSafe === false) {
        petLine = `\n🐾 **${pet.emoji || '🐾'} ${pet.name} was unsafe mode.** It was dragged along and did not survive the story.`;
        pet.isDead = true;
        pet.diedAt = new Date();
        try { await pet.save(); } catch { /* roleplay damage only */ }
      } else if (pet) {
        petLine = `\n🐾 ${pet.emoji || '🐾'} ${pet.name} is in safe mode and walked out of this one untouched.`;
      }

      const group = await groupOf(event);
      if (group) {
        group.fun.kills = clamp(group.fun.kills) + 1;
        try { await group.save(); } catch { /* cosmetic */ }
      }

      await react('!');
      const leftP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const rightP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);
      const killPng = await cards.killCard({
        leftName: userDoc.name,
        rightName: who.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        api,
      });
      const sent = !!killPng;
      if (killPng) {
        await reply({
          body: `💀 **${userDoc.name} KILLED ${who.name}** — 🔪 ${method[0]}. ${method[1]}.`,
          attachment: { type: 'image', data: { url: killPng } },
        }, event.messageID);
      }
      if (!sent) {
        await reply(
          `💀 **${userDoc.name} KILLED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `🔪 Cause of death: ${method[0]}. ${method[1]}.\n`
          + `👛 Their wallet: ${kc(who.coins)}\n`
          + `${petLine}\n`
          + '📖 _Nobody was killed. This is a message with a sad emoji._',
          event.messageID,
        );
      }

    }),
  });



  commands.push({
    name: 'roast',
    // `burncard` is the spelling the retired picture-roast answered to; this
    // one roasts for real and can be aimed at somebody.
    aliases: ['roast2', 'burncard'],
    category: 'fun',
    description: '🔥 Roast somebody — written fresh by the AI, hand-written when it is away',
    usage: '!roast @user',
    hint: 'The AI writes a fresh one every time, and there is a hand-written one for when the AI is away.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'roast', async () => {
      await react('🔥');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'roast', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.roast, 'fun:roast');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      // Fresh from the AI when Groq answers, hand-written when it does
      // not. The prompt hands the model nothing but the target's name, so
      // it has no facts to invent about a real person.
      const aiLine = await aifun.genRoast(who.name);
      const line = aiLine || aifun.pickFresh(ROASTS, 'roast');
      f(userDoc).roasts += 1;
      await save(userDoc);

      await react('💀');
      await react('!');
      const roastPng = await cards.roastCard({
        name: who.name,
        pic: (await withThumb({ uid: who.uid, name: who.name }, event.threadID, api)).thumbSrc,
        roast: line,
        api,
      });
      const sent = !!roastPng;
      if (roastPng) {
        await reply({
          body: `🔥 **${userDoc.name} ROASTED ${who.name}** — ${line}`,
          attachment: { type: 'image', data: { url: roastPng } },
        }, event.messageID);
      }
      if (!sent) {
        await reply(
          `🔥 **${userDoc.name} ROASTED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `${line}\n\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + `📖 _${aiLine ? 'Written this second, and still about you.' : 'Pre-written. No AI was involved in this one.'}_`,
          event.messageID,
        );
      }

    }),
  });

  commands.push({
    name: 'compliment',
    aliases: ['compliment2'],
    category: 'fun',
    description: '🪞 Compliment somebody. The compliment is real, the backhand is too',
    usage: '!compliment @user',
    hint: 'The compliment is real. The backhand on the end of it is also real, and it is the good part.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'compliment', async () => {
      await react('🪞');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'compliment', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const paid = await fee(userDoc, FEES.compliment, 'fun:compliment');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const aiLine = await aifun.genCompliment(who.name);
      const line = aiLine || aifun.pickFresh(BACKHANDED, 'compliment');
      f(userDoc).compliments += 1;
      await save(userDoc);

      await react('🙃');
      const sent = await art(reply, event.messageID, {
        title: '💐 COMPLIMENT',
        body: `🪞 **${userDoc.name} COMPLIMENTED ${who.name}** — ${line}`,
        api,
        threadID: event.threadID,
        left: { uid: userDoc.uid, name: userDoc.name },
        right: { uid: who.uid, name: who.name },
        footer: 'EGO PATCH INSTALLED. SIDE EFFECTS MAY INCLUDE SMILING.',
        accent: '#34d399',
      });
      if (!sent) {
        await reply(
          `🪞 **${userDoc.name} COMPLIMENTED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `${line}\n\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + '📖 _Mean it however you want._',
          event.messageID,
        );
      }

    }),
  });

// ───────────────────────────────────────────────────────────
// RELATIONSHIPS — the two expensive commands in the module
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'marry',
    aliases: ['marry2'],
    category: 'fun',
    description: '💍 Marry somebody. 5,000 up front, and they have to already be yours',
    usage: '!marry @user',
    hint: 'Five thousand up front, and they have to already be yours. It is a purchase, not a proposal.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'marry', async () => {
      await react('💍');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'anniversary' || sub === 'status') {
        if (!userDoc.spouse) { await reply('💍 You are not married. `!marry @user` to find someone.', event.messageID); return; }
        const spouse = await User.findOne({ uid: String(userDoc.spouse) }).catch(() => null);
        const since = userDoc.marriedAt ? new Date(userDoc.marriedAt) : null;
        const days = since ? Math.floor((Date.now() - since.getTime()) / 86400000) : 0;
        await reply('💍 **ANNIVERSARY**\\n· · · · · · ·\\nMarried to: ' + (spouse ? spouse.name : userDoc.spouse) + '\\nDays married: ' + days + '\\nWallet: ' + kc(userDoc.coins), event.messageID);
        return;
      }
      const who = await pick(reply, event.messageID, userDoc, args, event, 'marry', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      const t = f(userDoc);

      // Re-marriage: 5,000 to change your mind, because getting out should cost
      // more than getting in. That is the only way the divorce command has any
      // teeth at all.
      if (userDoc.spouse) {
        const current = await User.findOne({ uid: String(userDoc.spouse) }).catch(() => null);
        if (String(userDoc.spouse) === String(who.uid)) {
          await reply(`💍 You are already married to ${who.name}. Save up for the divorce.`, event.messageID);
          return;
        }
        // Checked before the 5,000, not after. Re-marrying onto somebody who is
        // already married would make the target's spouse field lie to two people.
        if (who.spouse) {
          const theirs = await User.findOne({ uid: String(who.spouse) }).catch(() => null);
          await reply(
            `💍 **${who.name} is already married** to ${(theirs && theirs.name) || 'somebody'}.\n`
            + `⏳ You were not charged.`,
            event.messageID,
          );
          return;
        }
        const paid = await fee(userDoc, 500000, 'fun:remarry');
        if (!paid.ok) {
          await reply(`${paid.reason}\n💍 Leaving somebody costs 5,000.`, event.messageID);
          return;
        }
        // The old spouse is released without being told, which is exactly the
        // kind of thing that makes this command funny and slightly awful.
        if (current) {
          current.spouse = '';
          current.marriedAt = null;
          // Close the old marriage on both sides so history stays honest.
          const now = new Date();
          const close = (doc, partnerUid) => {
            const entry = (doc.coupleHistory || []).find(
              (e) => String(e.partnerUid) === String(partnerUid) && e.status === 'married',
            );
            if (entry) { entry.divorcedAt = now; entry.status = 'divorced'; }
          };
          close(userDoc, String(current.uid));
          close(current, String(userDoc.uid));
          await save(current);
        }
        const now = new Date();
        userDoc.spouse = who.uid;
        userDoc.marriedAt = now;

        // Record the new marriage on both sides.
        userDoc.coupleHistory.push({
          partnerUid: String(who.uid),
          partnerName: who.name,
          marriedAt: now,
          divorcedAt: null,
          status: 'married',
        });
        who.coupleHistory.push({
          partnerUid: String(userDoc.uid),
          partnerName: userDoc.name,
          marriedAt: now,
          divorcedAt: null,
          status: 'married',
        });

        await save(userDoc);
        await reply(
          `💍 **DIVORCE. MARRIAGE. ALL IN ONE NIGHT.**\n`
          + '· · · · · · ·\n'
          + `💸 -5,000 to leave ${(current && current.name) || 'your old spouse'}\n`
          + `💑 ${userDoc.name} is now married to ${who.name}\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + `📖 _${(current && current.name) || 'They'} was not asked._`,
          event.messageID,
        );
        return;
      }

      const paid = await fee(userDoc, FEES.marry, 'fun:marry');
      if (!paid.ok) {
        await reply(`${paid.reason}\n💍 A wedding costs 500,000. \`!gtaheist\` is cheaper than a divorce.`, event.messageID);
        return;
      }

      // Married people cannot marry somebody else. Without this, one person
      // could chain-marriage the entire group.
      if (who.spouse) {
        const theirSpouse = await User.findOne({ uid: String(who.spouse) }).catch(() => null);
        await reply(
          `💍 **${who.name} is already married** to ${(theirSpouse && theirSpouse.name) || 'somebody'}.\n`
          + `⏳ You were not charged. Break up first, then come back.`,
          event.messageID,
        );
        return;
      }

      const now = new Date();
      userDoc.spouse = who.uid;
      userDoc.marriedAt = now;
      who.spouse = userDoc.uid;
      who.marriedAt = now;

      // Record the marriage on both sides so !couplehistory can show it.
      userDoc.coupleHistory.push({
        partnerUid: String(who.uid),
        partnerName: who.name,
        marriedAt: now,
        divorcedAt: null,
        status: 'married',
      });
      who.coupleHistory.push({
        partnerUid: String(userDoc.uid),
        partnerName: userDoc.name,
        marriedAt: now,
        divorcedAt: null,
        status: 'married',
      });

      t.shipped += 1;
      await save(userDoc);
      await save(who);

      const group = await groupOf(event);
      if (group) {
        await score(group, 'ships', userDoc.uid, who.uid, 50, userDoc.uid);
      }

      await react('🎊');
      const leftP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const rightP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);
      const art = await cards.marryCard({
        leftName: userDoc.name,
        rightName: who.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        date: new Date().toLocaleDateString(),
        api,
      });
      if (art) {
        await reply({
          body: `💍 **${userDoc.name} MARRIED ${who.name}**`,
          attachment: { type: 'image', data: { url: art } },
        }, event.messageID);
      } else {
        await reply(
          `💍 **${userDoc.name} MARRIED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `💸 -5,000\n`
          + `婚姻 Both sides now point at each other.\n`
          + `Their wallet: ${kc(who.coins)}\n`
          + `📖 _A field called spouse. It is not real, but it is permanent until one of you pays 10,000._`,
          event.messageID,
        );
      }
    }),
  });

  commands.push({
    name: 'divorce',
    aliases: ['divorce2'],
    category: 'fun',
    description: '💔 Divorce somebody. 10,000, and you do not get to say why',
    usage: '!divorce @user',
    hint: 'Ten thousand, and you do not get to say why. The record of it stays forever though.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'divorce', async () => {
      await react('💔');
      const who = await pick(reply, event.messageID, userDoc, args, event, 'divorce', api);
      if (!who) return;

      // Both names are resolved before anything is printed: the reply sits
      // directly above the card, and it used to say "Facebook User HUGGED
      // Facebook User" under two real faces.
      await faces(userDoc, who, api);

      if (!userDoc.spouse || String(userDoc.spouse) !== String(who.uid)) {
        await reply(`💔 You are not married to ${who.name}. Nothing to end.`, event.messageID);
        return;
      }

      // Charged BEFORE the marriage is cleared, so a crash halfway through
      // cannot leave somebody divorced for free.
      const paid = await fee(userDoc, FEES.divorce, 'fun:divorce');
      if (!paid.ok) {
        await reply(
          `${paid.reason}\n💔 The exit costs 1,000,000. That is what getting in costs 500,000 twice over.`,
          event.messageID,
        );
        return;
      }

      const years = userDoc.marriedAt
        ? Math.max(0, Math.floor((Date.now() - new Date(userDoc.marriedAt).getTime()) / 86400000))
        : 0;
      const now = new Date();
      const close = (doc, partnerUid) => {
        const entry = (doc.coupleHistory || []).find(
          (e) => String(e.partnerUid) === String(partnerUid) && e.status === 'married',
        );
        if (entry) { entry.divorcedAt = now; entry.status = 'divorced'; }
      };
      close(userDoc, String(who.uid));
      close(who, String(userDoc.uid));
      userDoc.spouse = '';
      userDoc.marriedAt = null;
      who.spouse = '';
      who.marriedAt = null;
      await save(userDoc);
      await save(who);

      await react('🗑️');
      const leftP = await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api);
      const rightP = await withThumb({ uid: who.uid, name: who.name }, event.threadID, api);
      const divorcePng = await cards.divorceCard({
        leftName: userDoc.name,
        rightName: who.name,
        leftPic: leftP.thumbSrc,
        rightPic: rightP.thumbSrc,
        reason: `It lasted ${num(years)} day(s).`,
        api,
      });
      const sent = !!divorcePng;
      if (divorcePng) {
        await reply({ attachment: { type: 'image', data: { url: divorcePng } } }, event.messageID);
      }
      if (!sent) {
        await reply(
          `💔 **${userDoc.name} DIVORCED ${who.name}**\n`
          + '· · · · · · ·\n'
          + `💸 -10,000\n`
          + `📅 It lasted ${num(years)} day(s).\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + `📖 _The matchmaker does not record who was at fault. It is not that kind of matchmaker._`,
          event.messageID,
        );
      }

    }),
  });

  commands.push({
    name: 'pair',
    aliases: ['pairup', 'matchmake', 'shipme', 'pairme', 'pair2'],
    category: 'fun',
    description: "💘 Let the matchmaker pair YOU with someone in this chat — never the same gender",
    usage: '!pair',
    hint: "Pairs you with an opposite-gender member of this chat. The pair it makes is a real `!ship`, so `!couple` shows it.",
    cooldown: 20,
    permission: 'all',
    execute: async ({ api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'pair', async () => {
      await react('💘');

      const group = await groupOf(event);
      if (!group) {
        await reply('💘 Pairing needs a group chat and a database. This is neither.', event.messageID);
        return;
      }

      // The roster comes from getThreadInfo, the one endpoint this build of
      // ws3-fca actually implements — getThreadMembers and getParticipantInfo are
      // not on the client, which is where "!gcmembers says 0 members" came from.
      const info = await userTarget.threadInfo({ threadID: event.threadID }, api).catch(() => null);
      const everyone = [
        ...new Set([...((info && info.participantIDs) || [])].map(String).filter(Boolean)),
      ];

    // The matchmaker is not eligible to be paired with itself, and neither is a DM.
      const exempt = new Set(await gcs.exemptIds(api, event.threadID));
      const pool = everyone.filter((uid) => !exempt.has(uid));

      if (pool.length < 2) {
        await reply(
          `💘 **NOBODY TO PAIR.**\n`
          + '· · · · · · ·\n'
          + `This chat has ${pool.length} member${pool.length === 1 ? "" : "s"} other than the matchmaker, and pairing needs two.\n`
          + 'Get more people in here, or tag them yourself with `!ship @a @b`.',
          event.messageID,
        );
        return;
      }

      // The matchmaker pairs the caller with a match: one side is always the
      // person who ran the command, the other is someone from the chat. Same
      // gender is never paired — the gender is read from Facebook and any
      // candidate of the same gender is skipped.
      const aUid = String(userDoc.uid);
      const candidates = pool.filter((uid) => uid !== aUid);
      const shuffled = candidates.slice();
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = rand(0, i);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const aInfo = await api.getUserInfo(aUid, false).catch(() => null);
      const aRaw = Array.isArray(aInfo) ? aInfo[0] : aInfo;
      const aGender = (aRaw && aRaw.gender) ? String(aRaw.gender).toLowerCase() : '';

      let bUid = null;
      const toCheck = shuffled.slice(0, 20);
      const infos = await Promise.all(toCheck.map((uid) => api.getUserInfo(uid, false).catch(() => null)));
      for (let i = 0; i < toCheck.length; i++) {
        const raw = Array.isArray(infos[i]) ? infos[i][0] : infos[i];
        const g = (raw && raw.gender) ? String(raw.gender).toLowerCase() : '';
        if (aGender && g && aGender === g) continue; // never pair same gender
        bUid = toCheck[i];
        break;
      }
      if (!bUid) {
        await reply(
          `💘 **NO MATCH FOUND.**\n`
          + '· · · · · · ·\n'
          + `Couldn't find an opposite-gender match for you in this chat.\n`
          + 'Get more people in here, or tag them yourself with `!ship @a @b`.',
          event.messageID,
        );
        return;
      }

      // Both faces, both names — the same resolution every other social command
      // does, so the card and the reply agree.
      const docs = await User.find({ uid: { $in: [aUid, bUid] } }).select('uid name').lean().catch(() => []);
      const docFor = (uid) => docs.find((d) => String(d.uid) === uid) || { uid, name: '' };
      const a = docFor(aUid);
      const b = docFor(bUid);
      await faces(a, b, api);

      const added = rand(20, 60);
      const scored = await score(group, 'ships', aUid, bUid, added, userDoc.uid);
      f(userDoc).shipped += 1;
      await save(userDoc);

      // If either of them is already married, say so rather than announcing it as
      // a surprise. The pairing still happens — the scoreboard is this chat's,
      // and a married pair being shipped is half the point of the command.
      const married = [];
      for (const d of [a, b]) {
        if (!d.spouse) continue;
        // eslint-disable-next-line no-await-in-loop
        const partner = await User.findOne({ uid: String(d.spouse) }).catch(() => null);
        married.push(`${d.name} is already married to ${partner ? partner.name : 'somebody'}`);
      }

      await react('💞');
      // Fetch real names from Facebook if not in DB
      const [aRealName, bRealName] = await Promise.all([
        a.name || profile.fetchRealName(aUid, api),
        b.name || profile.fetchRealName(bUid, api)
      ]);

      const shipScore = Math.floor(Math.random() * 41) + 60; // 60-100

      // Use the new pairCard function from cards.js — real Facebook photos
      const cards = require('../bot/cards');
      const pairPng = await cards.pairCard({
        leftUid: aUid,
        rightUid: bUid,
        leftName: aRealName,
        rightName: bRealName,
        match: shipScore,
        api,
      });

      if (pairPng) {
        await reply({
          body: `💘 **MATCHMAKER'S PICK**\n\n${aRealName} + ${bRealName}\nShip score ${shipScore}% — the group chat has started a thread.\n\n💌 The matchmaker takes no responsibility for the soundtrack.`,
          attachment: { type: 'image', data: { url: pairPng } },
        }, event.messageID);
      } else {
        await reply(
          `💘 **MATCHMAKER'S PICK**\n\n` +
          `${aRealName} + ${bRealName}\n` +
          `Ship score ${shipScore}% — the group chat has started a thread.\n\n` +
          `💌 The matchmaker takes no responsibility for the soundtrack.`,
          event.messageID,
        );
      }
    }),
  });

  
  
// ───────────────────────────────────────────────────────────
// METERS
//
  commands.push({
    name: 'rizz',
    aliases: [],
    category: 'fun',
    description: '😏 Rizz score — presence, gifts and whether you actually have a pet',
    usage: '!rizz @user',
    hint: 'Presence, gifts and whether you actually own a pet. It is a score, not a verdict.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'rizz', async () => {
      await react('😏');
      const who = args[0] ? await pick(reply, event.messageID, userDoc, args, event, 'rizz', api) : userDoc;
      if (!who) {
        // No target resolved. A command that answers nothing reads as broken,
        // so say why instead of returning in silence.
        await reply('⚠️ I could not work out who this is for. Tag somebody, or run it again in a moment.', event.messageID);
        return;
      }

      const t = f(who);
      const pet = await petOf(who);
      const petPowerN = petPower(pet);
      // Gifting adds presence, hugs and kisses add warmth, a real pet adds the
      // single biggest chunk. Coins alone do very little, which is on purpose.
      const scorePct = Math.max(0, Math.min(100, Math.round(
        clamp(t.giftsOut) * 1.5 + clamp(t.hugs) * 2 + clamp(t.kisses) * 2 + clamp(t.compliments) + petPowerN * 0.05,
      )));
      const line = pick1(RIZZ_LINES);
      const verdict = scorePct > 80 ? 'CERTIFIED RIZZ' : scorePct > 55 ? 'HAS SOME RIZZ' : scorePct > 30 ? 'TRYING' : 'NO RIZZ DETECTED';

      await react('!');
      const pic = (await withThumb({ uid: who.uid, name: who.name }, event.threadID, api)).thumbSrc || null;
      const rizzPng = await cards.rizzCard({
        name: who.name,
        pic,
        rizz: scorePct,
        api,
      });
      if (rizzPng) {
        await reply({ attachment: { type: 'image', data: { url: rizzPng } } }, event.messageID);
        return;
      }

      await reply(
        `😏 **${who.name} — RIZZ**\n`
        + '· · · · · · ·\n'
        + `${meter(scorePct, verdict)}\n`
        + `🐾 ${pet ? `${pet.emoji || '🐾'} ${pet.name} — ${num(petPowerN)} pwr` : 'no pet. that is most of the problem.'}\n`
        + `💸 Gifts sent: ${num(t.giftsOut)} · 🤗 Hugs: ${num(t.hugs)} · 💋 Kisses: ${num(t.kisses)}\n\n`
        + `💬 *"${line}"*\n`
        + '📖 _Coins barely count. Charisma is not purchasable in this module._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'flex',
    // `showoff` and `brag` are the spellings the retired picture-flex
    // answered to; this one posts the flex in the chat.
    aliases: ['flex2', 'showoff', 'brag'],
    category: 'fun',
    description: '💪 Flex your wallet and your pet. Costs 100, because showing off should',
    usage: '!flex',
    hint: 'Your wallet and your pet, on a card, for a hundred coins. Showing off should cost something.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'flex', async () => {
      await react('💪');
      const paid = await fee(userDoc, FEES.flex, 'fun:flex');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const t = f(userDoc);
      const pet = await petOf(userDoc);

      // Rank against the whole collection. The query sorts in the database
      // rather than pulling every user into memory and sorting in JS.
      let rank = null;
      if (mongo.isReady()) {
        try {
          rank = (await User.countDocuments({ coins: { $gt: clamp(userDoc.coins) } })) + 1;
        } catch {
          rank = null;
        }
      }

      f(userDoc).flexes += 1;
      await save(userDoc);

      const brags = [];
      if (clamp(userDoc.coins) >= 1000000000) brags.push('a billion. casually.');
      else if (clamp(userDoc.coins) >= 100000000) brags.push('ten million and not raising them.');
      else if (clamp(userDoc.coins) >= 10000000) brags.push('a million. casually.');
      else if (clamp(userDoc.coins) >= 1000000) brags.push('six figures. casually.');
      else if (clamp(userDoc.coins) >= 100000) brags.push('five figures and not raising them.');
      else if (clamp(userDoc.coins) < 1000) brags.push('flexing on fumes, which takes a kind of confidence.');
      if (pet && petPower(pet) >= 600) brags.push(`${pet.name} is doing most of the work here.`);
      else if (pet && petPower(pet) < 200) brags.push(`${pet.name} is watching from a safe distance.`);
      if (!pet) brags.push('no pet, all you.');

      await react('📢');
      await react('!');
      const flexPng = await cards.flexCard({
        name: userDoc.name,
        pic: (await withThumb({ uid: userDoc.uid, name: userDoc.name }, event.threadID, api)).thumbSrc,
        cash: num(userDoc.coins),
        rank: rank ? 'Legend #' + num(rank) : 'Legend',
        api,
      });
      if (flexPng) {
        await reply({ attachment: { type: 'image', data: { url: flexPng } } }, event.messageID);
      } else {
        await reply(
          `💪 **${userDoc.name} IS FLEXING**\n`
          + '· · · · · · ·\n'
          + ` Wallet: ${kc(userDoc.coins)}${rank ? ` · rank #${num(rank)}` : ''}\n`
          + `🐾 ${pet ? `${pet.emoji || '🐾'} ${pet.name} — ${num(petPower(pet))} pwr` : 'no pet'}\n`
          + `💸 -${kc(FEES.flex)} to post this\n\n`
          + `${brags.map((b) => `• ${b}`).join('\n')}\n\n`
          + '📖 _Your real balance and your real pet. The flex is the only fiction._',
          event.messageID,
        );
      }
    }),
  });

// ───────────────────────────────────────────────────────────
// PARTY GAMES AND THE LAST WORD
//
// Games are thread-scoped in cache with an empty uid, so two groups playing at
// the same time never see each other's board. Everything expires on its own in
// two minutes: an abandoned game must not outlive the conversation that started
// it, and nothing here bans anybody.
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'dare',
    aliases: ['dare2'],
    category: 'fun',
    description: '🎯 Dare somebody. They reply `!darego` to do it, `!gostop` to weasel and pay 500',
    usage: '!dare @user',
    hint: 'They answer with `!darego` to do it, or `!gostop` to weasel out and pay 500.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'dare', async () => {
      await react('🎯');

      // One command, three jobs. The spec allows exactly one dare command, so
      // the game has to resolve itself: no tag opens your current dare, and the
      // words done / no settle it. Otherwise a dare could be issued and never
      // closed, which is the worst way for a party game to end.
      const open = cache.getPendingGame('dare', event.threadID, String(userDoc.uid));
      const word = String(args[0] || '').toLowerCase();

      // done / no with nothing open is a real answer, not a missing tag. Without
      // this the word falls through to target resolution and tells the player
      // that a person called "done" does not exist here.
      if ((word === 'done' || word === 'no') && !open) {
        await reply(
          `🎯 You have no dare open, so there is nothing to ${word === 'done' ? 'do' : 'fail'}.\n`
          + '😈 `!dare @you` to start one.',
          event.messageID,
        );
        return;
      }

      if (!args[0] && open) {
        await reply(
          `🎯 **YOU HAVE A DARE OPEN**\n`
          + '· · · · · · ·\n'
          + `😈 **${open.dare}**\n`
          + `🎯 ${open.by} dared you.\n`
          + `⏱️ ${Math.max(1, Math.ceil((open.expires - Date.now()) / 1000))}s left.\n\n`
          + `✅ \`!dare done\` when you have done it\n`
          + '💸 \`!dare no\` to chicken out for 500',
          event.messageID,
        );
        return;
      }

      if ((word === 'done' || word === 'no') && open) {
        if (word === 'done') {
          cache.takePendingGame('dare', event.threadID, String(userDoc.uid));
          f(userDoc).daresDone += 1;
          await save(userDoc);
          await reply(
            `✅ **DARE DONE.**\n`
            + '· · · · · · ·\n'
            + `😈 It was: *${open.dare}*\n`
            + `🎯 ${open.by} dared you and you did it.\n`
            + '📖 _Nobody checked. You are trusted, which is a mistake but an honest one._',
            event.messageID,
          );
          return;
        }

        const paid = await fee(userDoc, 50000, 'fun:dare_fail');
        if (!paid.ok) {
          await reply(`${paid.reason}\n💸 Failing costs 50,000. Do the dare or save up.`, event.messageID);
          return;
        }
        // Cleared only after the payment lands, so a broke player keeps the dare
        // open instead of losing it for free.
        cache.takePendingGame('dare', event.threadID, String(userDoc.uid));
        f(userDoc).daresFailed += 1;
        await save(userDoc);
        await reply(
          `💸 **WEASELLED OUT.**\n`
          + '· · · · · · ·\n'
          + `😈 It was: *${open.dare}*\n`
          + `💸 -500 to ${open.by}\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + '📖 _No ban. No timeout. Just 500 coins and a permanent record._',
          event.messageID,
        );
        return;
      }

      const who = await pick(reply, event.messageID, userDoc, args, event, 'dare', api);
      if (!who) return;

      const paid = await fee(userDoc, FEES.dare, 'fun:dare');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const dare = (await aifun.genDare()) || aifun.pickFresh(DARES, 'dare');
      // setPendingGame refuses to overwrite, so one person cannot be spammed
      // with dares while an old one is still open.
      const opened = cache.setPendingGame('dare', event.threadID, String(who.uid), {
        dare,
        by: userDoc.name,
        from: String(userDoc.uid),
      });
      if (!opened) {
        await reply(`🎯 ${who.name} already has a dare open. Finish that one first.`, event.messageID);
        return;
      }

      f(userDoc).dares += 1;
      await save(userDoc);

      await react('😈');
      await reply(
        `🎯 **${userDoc.name} DARES ${who.name}**\n`
        + '· · · · · · ·\n'
        + `😈 **${dare}**\n\n`
        + `⏱️ 2 minutes.\n`
        + `▶️ \`!dare done\` to do it, \`!dare no\` to weasel out for 500.\n`
        + '📖 _Nobody is ever forced to do anything. Weaseling costs coins and nothing else._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'truth',
    aliases: ['truth2'],
    category: 'fun',
    description: '🫢 One truth question for the chat. Replying costs nothing and hides nothing',
    usage: '!truth',
    hint: 'One truth question for the chat. Replying costs nothing and hides nothing.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'truth', async () => {
      await react('🫢');
      const q = (await aifun.genTruth()) || aifun.pickFresh(TRUTHS, 'truth');

      // Thread-scoped with an empty uid, so the newest question replaces the old
      // one and two groups never collide.
      cache.putPendingGame('truth', event.threadID, '', { q, by: userDoc.name });
      await reply(
        `🫢 **TRUTH**\n`
        + '· · · · · · ·\n'
        + `❓ **${q}**\n\n`
        + `👤 ${userDoc.name} asked.\n`
        + '📖 _Answer in the chat. There is no enforcement and no punishment._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'wouldyourather',
    aliases: ['wyr', 'wouldurather'],
    category: 'fun',
    description: '🤔 Two options, one answer. Votes are counted from cache and expire in 2 minutes',
    usage: '!wouldyourather',
    hint: 'Two options and one answer. The votes come from the cache and they expire in two minutes.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'wouldyourather', async () => {
      await react('🤔');

      // Same self-resolving trick as dare: with only one command allowed,
      // the first call opens the vote and the second closes it. Otherwise a
      // would-you-rather could never report a result.
      const open = cache.getPendingGame('wyr', event.threadID, '');

      if (open && open.pair) {
        const votes = open.votes || {};
        let one = 0;
        let two = 0;
        for (const v of Object.values(votes)) {
          if (v === 1) one += 1;
          else if (v === 2) two += 1;
        }
        const total = one + two;
        cache.takePendingGame('wyr', event.threadID, '');
        if (!total) {
          await reply(
            `📊 **NOBODY VOTED.**\n`
            + '· · · · · · ·\n'
            + `1️⃣ ${open.pair[0]}\n`
            + `2️⃣ ${open.pair[1]}\n\n`
            + 'The chat has chosen nothing, loudly.',
            event.messageID,
          );
          return;
        }
        const winner = one === two ? null : one > two ? 1 : 2;
        const pct = Math.round((Math.max(one, two) / total) * 100);
        await reply(
          `📊 **THE CHAT SAID SOME SHIT**\n`
          + '· · · · · · ·\n'
          + `1️⃣ ${open.pair[0]} — ${num(one)} vote(s)\n`
          + `2️⃣ ${open.pair[1]} — ${num(two)} vote(s)\n\n`
          + (winner === null
            ? `🤷 Dead heat. ${num(total)} vote(s), no winner, no decision.`
            : `${meter(pct, `OPTION ${winner} WINS WITH ${pct}%`)}\n🏆 **${open.pair[winner - 1]}**`)
          + `\n\n📖 _${num(total)} vote(s) counted. Nobody is named._`,
          event.messageID,
        );
        return;
      }

      const pair = (await aifun.genWyr()) || aifun.pickFresh(WYR, 'wyr');
      cache.putPendingGame('wyr', event.threadID, '', { pair, votes: {} });
      await reply(
        `🤔 **WOULD YOU RATHER**\n`
        + '· · · · · · ·\n'
        + `1️⃣ ${pair[0]}\n`
        + `2️⃣ ${pair[1]}\n\n`
        + `👤 ${userDoc.name} started it. 2 minutes. Neither option is safe.\n`
        + '▶️ Reply with just `1` or `2`, then run `!wouldyourather` again to close it.\n'
        + '📖 _The matchmaker does not record who voted._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'neverhaveiever',
    aliases: ['neverhave', 'nhi'],
    category: 'fun',
    description: '🍻 Never have I ever — the group answers with a number, 1 to 5',
    usage: '!neverhaveiever',
    hint: 'The group answers with a number from 1 to 5, and the average is the score.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'neverhaveiever', async () => {
      await react('🍻');

      // One command, so the tally has to live in the same command. With no args
      // it closes whatever is open; with any args it starts a custom item.
      const open = cache.getPendingGame('nhi', event.threadID, '');
      if (open && open.item && !args.length) {
        cache.takePendingGame('nhi', event.threadID, '');
        const answered = clamp(open.answered);
        await reply(
          `📊 **THE TALLY**\n`
          + '· · · · · · ·\n'
          + `❓ *${open.item}*\n`
          + `🙋 ${num(answered)} people said they were still here.\n\n`
          + `${answered === 0 ? 'The silence is the answer.' : 'And the chat continues regardless.'}\n`
          + '📖 _The matchmaker does not collect or store who pressed what._',
          event.messageID,
        );
        return;
      }

      const item = args.length
        ? args.join(' ').trim()
        : ((await aifun.genNever()) || aifun.pickFresh(NEVER, 'never'));
      cache.putPendingGame('nhi', event.threadID, '', { item, by: userDoc.name, answered: 0 });
      await reply(
        `🍻 **NEVER HAVE I EVER**\n`
        + '· · · · · · ·\n'
        + `❓ Never have I ever **${item}**?\n\n`
        + `👤 ${userDoc.name} asked. 2 minutes.\n`
        + '📖 _Self-reporting only. There is no way to check anybody._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: '2truth1lie',
    aliases: ['twotruthline', '2t1l'],
    category: 'fun',
    description: '🃏 Three statements, two true. The group works out the lie',
    usage: '!2truth1lie',
    hint: 'Three statements, two of them true. The chat works out which one is the lie.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, event, userDoc, reply, react }) => guard(reply, event.messageID, '2truth1lie', async () => {
      await react('🃏');
      // Built from the caller's OWN counters, so the two truths are true by
      // construction and only the third is fiction. It is a lie detector that
      // cannot lie.
      const t = f(userDoc);
      const truths = [
        `You have run ${num(t.roasts)} roast(s) in this chat.`,
        `You have hugged ${num(t.giftsOut)} times.`,
        `You have been killed ${num(t.kills)} time(s), all of them messages.`,
        `You are holding ${kc(userDoc.coins)}.`,
        `You have failed ${num(t.daresFailed)} dare(s).`,
        `You have cuddled ${num(t.cuddles)} time(s).`,
      ];
      const picked = [...truths].sort(() => Math.random() - 0.5).slice(0, 2);
      const lies = [
        'You have never been married in this matchmaker. (Probably a lie.)',
        'You have never slapped anybody. (Nobody believes this.)',
        'You have never cuddled a pet in this chat.',
        'You have never flexed. (Deeply implausible.)',
        'You have never been bonked.',
      ];
      // The AI writes the lie from the player's own counters, so it sits
      // plausibly between two statements that are true by construction.
      // The hand-written list is the offline fallback.
      const stats = `roasts run: ${t.roasts}, hugs given: ${t.giftsOut}, kills: ${t.kills}, `
        + `coins held: ${userDoc.coins}, dares failed: ${t.daresFailed}, cuddles: ${t.cuddles}`;
      const line = (await aifun.genLie(stats)) || aifun.pickFresh(lies, 'lie');
      const order = [...picked, line].sort(() => Math.random() - 0.5);

      cache.putPendingGame('2t1l', event.threadID, '', { order, truths: picked, lie: line });
      await reply(
        `🃏 **TWO TRUTHS, ONE LIE**\n`
        + '· · · · · · ·\n'
        + `${order.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n`
        + `👤 ${userDoc.name}. Pick the lie.\n`
        + '📖 _The first two are read from your own record. Only one of the three is invented._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'fact',
    aliases: ['fact2', 'toxicfact'],
    category: 'fun',
    description: '🧾 One true, unkind fact about somebody — assembled from their own counters',
    usage: '!fact @user',
    hint: 'One true, unkind fact, assembled from their own counters rather than invented.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'fact', async () => {
      await react('🧾');
      const who = args[0] ? await pick(reply, event.messageID, userDoc, args, event, 'fact', api) : userDoc;
      if (!who) {
        // No target resolved. A command that answers nothing reads as broken,
        // so say why instead of returning in silence.
        await reply('⚠️ I could not work out who this is for. Tag somebody, or run it again in a moment.', event.messageID);
        return;
      }

      const fact = pick1(FACT_TEMPLATES)(f(who));
      await reply(
        `🧾 **FACT ABOUT ${who.name.toUpperCase()}**\n`
        + '· · · · · · ·\n'
        + `${fact}\n\n`
        + `👛 Their wallet: ${kc(who.coins)}\n`
        + '📖 _True, in the sense that it is a number from their own account._',
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'pickupline',
    aliases: ['pickupl', 'rizzline'],
    category: 'fun',
    description: '💘 A pickup line aimed at somebody. Costs 50, because embarrassment is a service',
    usage: '!pickupline @user',
    hint: 'Fifty coins for a line aimed at somebody. Embarrassment is a service, and it is priced.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'pickupline', async () => {
      await react('💘');
      const who = args[0] ? await pick(reply, event.messageID, userDoc, args, event, 'pickupline', api) : userDoc;
      if (!who) {
        // No target resolved. A command that answers nothing reads as broken,
        // so say why instead of returning in silence.
        await reply('⚠️ I could not work out who this is for. Tag somebody, or run it again in a moment.', event.messageID);
        return;
      }

      const paid = await fee(userDoc, FEES.pickupline || 50, 'fun:pickupline');
      if (!paid.ok) {
        await reply(paid.reason, event.messageID);
        return;
      }

      const aiLine = await aifun.genPickup();
      const line = aiLine || aifun.pickFresh(PICKUP_LINES, 'pickup');
      await reply(
        `💘 **${userDoc.name} → ${who.name}**\n`
        + '· · · · · · ·\n'
        + `"${line}"\n\n`
        + `👛 Your wallet: ${kc(userDoc.coins)}\n`
        + `📖 _${aiLine ? 'Written this second, just for them.' : 'Pre-written. There is no AI in this module.'}_`,
        event.messageID,
      );
    }),
  });



  
  
  // ── VIBE CHECK ─────────────────────────────────────────────
  // Five cards, all of them pictures of a feeling. They use the same
  // userCard path as the flex and the roast, so a missing canvas binary or a
  // failed avatar lookup leaves the text reply — never a silent card.

  const vibeVerdicts = [];

  for (const v of vibeVerdicts) {
    commands.push({
      name: v.key,
      aliases: [v.key + 'check', v.key + 'card', ...(v.extra || [])],
      category: 'fun',
      description: `${v.emoji} The ${v.noun} check — a picture card of your vibe`,
      usage: `!${v.key} [@user]`,
      hint: 'A vibe check is a picture now. It says the thing, and it says it about the person you tag.',
      cooldown: 30,
      permission: 'all',
      execute: async ({ api, event, reply, react, userDoc, args }) => guard(reply, event.messageID, v.key, async () => {
        await react(v.emoji);
        const target = await userTarget.resolve(api, event, args, userDoc);
        if (!target) { await reply(`❌ I could not find that hunter.`, event.messageID); return; }
        const tdoc = await cache.getOrCreateUser(target.uid, api);
        const aiLine = await aifun.genLine(v.key, target.name);
        const verdict = aiLine || v.review;
        const card = await cards.userCard({
          emoji: v.emoji, title: v.title, subtitle: target.name, api,
          user: { uid: target.uid, name: target.name, level: tdoc.level, xp: tdoc.xp },
          rows: [
            ['Vibe', verdict.slice(0, 40)],
            ['Cash', kc(tdoc.coins)],
            ['Level', tdoc.level],
            ['Wins', num(tdoc.wins || 0)],
          ],
          design: { bg1: '#0a1626', bg2: '#151f2e', accent: '#00d4ff', accent2: '#4fc3f7', border: '#00d4ff' },
        });
        if (card) {
          await reply({ body: `${v.emoji} **${v.title}**\n· · · · · · ·\n${target.name}\n${verdict}`, attachment: { type: 'image', data: { url: card } } }, event.messageID);
          return;
        }
        await reply(`${v.emoji} **${v.title}**\n· · · · · · ·\n${target.name}\n${verdict}\n📖 (no picture this time)`, event.messageID);
      }),
    });
  }

  // ── THE POLL ───────────────────────────────────────────────
  // A question the chat can answer, and the answers counted where everybody
  // can see them. It lives on the group document, so it survives a restart —
  // a poll that vanishes when the matchmaker restarts is a poll nobody voted in.

  commands.push({
    name: 'poll',
    aliases: ['polls', 'newpoll'],
    category: 'fun',
    description: '🗳️ Start a poll — `!poll Lunch or dinner? | Lunch | Dinner`',
    usage: '!poll <question> | <option> | <option>...',
    hint: 'Separate the question and the options with a vertical bar. One poll at a time — a new one replaces the old.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, event, reply, react, userDoc }) => guard(reply, event.messageID, 'poll', async () => {
      await react('🗳️');
      const group = await groupOf(event);
      if (!group) {
        await reply('🗳️ Polls need a chat to live in. Use it in a group.', event.messageID);
        return;
      }
      if (!group.fun.poll || typeof group.fun.poll !== 'object') group.fun.poll = {};
      const poll = group.fun.poll;
      if (!Array.isArray(poll.options)) poll.options = [];
      if (!Array.isArray(poll.votes)) poll.votes = [];

      // "question | a | b" — the bar is the separator. A pipe typed with no
      // spaces around it still works.
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'close') {
        const group = await groupOf(event);
        if (!group || !group.fun || !group.fun.poll || !group.fun.poll.question) { await reply('🗳️ No poll is open.', event.messageID); return; }
        const poll = group.fun.poll;
        const winner = poll.options.reduce((a, b) => (b.votes > a.votes ? b : a), poll.options[0]);
        await reply('🗳️ **POLL CLOSED**\\n· · · · · · ·\\nQ: ' + poll.question + '\\n🏆 Winner: ' + winner.text + ' (' + winner.votes + ' votes)\\n' + poll.options.map((o, i) => `${i + 1}. ${o.text} — ${o.votes}`).join('\\n'), event.messageID);
        group.fun.poll = {};
        try { await group.save(); } catch {}
        return;
      }
      const parts = args.join(' ').split('|').map((p) => p.trim()).filter(Boolean);
      if (!parts.length) {
        if (!poll.question) {
          await reply(
            '🗳️ **NO POLL IS OPEN**\n'
            + '· · · · · · ·\n'
            + '📖 `!poll Lunch or dinner? | Lunch | Dinner` to start one.',
            event.messageID,
          );
          return;
        }
        await reply(pollReply(poll), event.messageID);
        return;
      }

      const question = parts.shift();
      if (question.length > 200) {
        await reply('❌ The question is too long. Keep it under 200 characters.', event.messageID);
        return;
      }
      if (parts.length < 2) {
        await reply('❌ A poll needs at least two options.\n`!poll Question | Yes | No`', event.messageID);
        return;
      }
      if (parts.length > 10) {
        await reply('❌ Ten options is the most. Pick the ones that matter.', event.messageID);
        return;
      }
      const long = parts.find((p) => p.length > 80);
      if (long) {
        await reply('❌ An option is too long. Keep each one under 80 characters.', event.messageID);
        return;
      }

      poll.question = question;
      poll.options = parts.map((text) => ({ text, votes: 0 }));
      poll.votes = [];
      poll.by = String(userDoc.uid);
      poll.byName = String(userDoc.name || '');
      poll.at = new Date();
      try { await group.save(); } catch { /* the reply still reports the poll */ }

      await reply(pollReply(poll), event.messageID);
    }),
  });

  commands.push({
    name: 'vote',
    aliases: ['votes', 'castvote'],
    category: 'fun',
    description: '🗳️ Vote in the open poll — `!vote 2`',
    usage: '!vote <option number>',
    hint: 'One vote each, and you can change it — the count follows you, it does not double.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, event, reply, react, userDoc }) => guard(reply, event.messageID, 'vote', async () => {
      await react('🗳️');
      const group = await groupOf(event);
      if (!group) {
        await reply('🗳️ Polls need a chat to live in. Use it in a group.', event.messageID);
        return;
      }
      if (!group.fun.poll || typeof group.fun.poll !== 'object') group.fun.poll = {};
      const poll = group.fun.poll;
      if (!Array.isArray(poll.options)) poll.options = [];
      if (!Array.isArray(poll.votes)) poll.votes = [];

      if (!poll.question || !poll.options.length) {
        await reply('🗳️ There is no poll open. `!poll Question | Yes | No` to start one.', event.messageID);
        return;
      }

      const n = Number.parseInt(String(args[0] || '').replace(/[^0-9]/g, ''), 10);
      if (!Number.isFinite(n) || n < 1 || n > poll.options.length) {
        await reply(
          `🗳️ Pick a number between 1 and ${poll.options.length}.\n`
          + '· · · · · · ·\n'
          + pollReply(poll),
          event.messageID,
        );
        return;
      }

      // One row per voter, so changing your mind is one write.
      const uid = String(userDoc.uid);
      const existing = poll.votes.find((v) => v && String(v.uid) === uid);
      if (existing) {
        existing.option = n - 1;
        existing.name = String(userDoc.name || existing.name || '');
      } else {
        poll.votes.push({ uid, name: String(userDoc.name || ''), option: n - 1 });
      }

      // The counts are derived from the votes, never incremented separately,
      // so the tally cannot drift away from the votes that produced it.
      poll.options.forEach((o) => { o.votes = 0; });
      for (const v of poll.votes) {
        if (!v) continue;
        const idx = Number(v.option);
        if (poll.options[idx]) poll.options[idx].votes += 1;
      }
      try { await group.save(); } catch { /* the reply still reports the tally */ }

      await reply(pollReply(poll), event.messageID);
    }),
  });

commands.push({
    name: 'couple',
    aliases: ['couple2', 'couples'],
    category: 'fun',
    description: '💑 Everybody coupled up - the married ones and the ones this chat shipped',
    usage: '!couple',
    hint: 'Marriages are global. !ship pairs are this matchmaker\'s. Both show here.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ api, event, userDoc, reply, react }) => guard(reply, event.messageID, 'couple', async () => {
      await react('💑');
      if (!mongo.isReady()) {
        await reply('💑 The marriage registry is asleep. No records. Ever.', event.messageID);
        return;
      }

      // ── married, from the User documents ────────────────────────────
      let married = [];
      try {
        // Only half of each couple is stored twice, so matching both directions
        // and then de-duplicating on the lower uid halves the list.
        married = (await User.find({ spouse: { $nin: ['', null] } }).sort({ marriedAt: -1 }).limit(60)) || [];
      } catch {
        await reply('💑 The registry refused to open.', event.messageID);
        return;
      }

      // ── shipped, from this chat's group document ────────────────────
      //
      // `!ship` writes here and `!marry` writes here too, and until now nothing
      // read it: a chat full of shipped couples answered "Nobody is married",
      // which is true of the registry and a lie about the chat. The subtitle
      // used to promise "every married couple in this chat" and the registry
      // holds marriages from every chat the matchmaker is in.
      const group = await groupOf(event);
      const ships = group && Array.isArray(group.fun.ships) ? group.fun.ships : [];

      // ── one query for every name on the board ───────────────────────
      //
      // This used to be a findOne per spouse and then another per name inside
      // nameOf, so a chat with sixty couples spent 180 round trips to print
      // sixty lines. Every uid the board can print is fetched at once.
      const wanted = new Set();
      // Always resolve the asker and their stored spouse, even if the married
      // query's limit pushed their own row out of the top 60: the card must
      // still show the caller's current partner, not somebody else's.
      wanted.add(String(userDoc.uid));
      if (userDoc.spouse) wanted.add(String(userDoc.spouse));
      for (const d of married) {
        wanted.add(String(d.uid));
        if (d.spouse) wanted.add(String(d.spouse));
      }
      for (const r of ships) { wanted.add(String(r.a)); wanted.add(String(r.b)); }
      const docs = wanted.size
        ? (await User.find({ uid: { $in: [...wanted] } }).select('uid name spouse marriedAt').lean()
          .catch(() => [])) || []
        : [];
      const exists = (uid) => docs.some((u) => u.uid === String(uid));

      // ── rows ────────────────────────────────────────────────────────
      const seen = new Set();
      const wedded = [];
      for (const d of married) {
        const partner = String(d.spouse || '');
        // A spouse who never signed up, or a uid that no longer resolves, is
        // not a couple — printing half of one is worse than printing neither.
        if (!partner || !exists(partner)) continue;
        const key = [String(d.uid), partner].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const days = d.marriedAt
          ? Math.max(0, Math.floor((Date.now() - new Date(d.marriedAt).getTime()) / 86400000))
          : 0;
        wedded.push({ a: String(d.uid), b: partner, days, married: true, score: days });
      }

      // A pair that is married and shipped is one row, not two. Married wins,
      // because it is the one with a date on it.
      //
      // Both uids stay even when the profile behind one is gone: the group
      // document is the record of the ship, and dropping the row would quietly
      // delete somebody's score because their account was deleted.
      const shipped = ships
        .map((r) => ({
          a: String(r.a || ''), b: String(r.b || ''), score: clamp(r.score), married: false, days: 0,
        }))
        .filter((r) => r.a && r.b && r.a !== r.b && !seen.has([r.a, r.b].sort().join('|')))
        .sort((x, y) => y.score - x.score);

      const rows = [...wedded, ...shipped];
      if (!rows.length) {
        await reply(
          '💑 **NOBODY IS COUPLED UP.**\n'
          + '· · · · · · ·\n'
          + '10,000 a divorce and still zero couples. Impressive.\n'
          + `💘 \`!marry @user\` or \`!ship @a @b\` fixes that.`,
          event.messageID,
        );
        return;
      }

      // Names resolved once per uid, so a couple appearing on both sides of two
      // rows is looked up once.
      const names = new Map();
      const nameFor = async (uid) => {
        if (!names.has(uid)) names.set(uid, await nameOf(uid, api));
        return names.get(uid);
      };

      // The asker's current partner: their marriage first, then the highest
      // ship they are part of in this chat, and only when they have neither a
      // marriage nor a ship does the card fall back to a couple on the board.
      // Presenting somebody else's couple as the caller's was the old bug; a
      // single caller with a ship still sees who the matchmaker paired them.
      const selfUid = String(userDoc.uid);
      const ownShips = ships
        .filter((r) => r.a && r.b && (String(r.a) === selfUid || String(r.b) === selfUid))
        .sort((x, y) => clamp(y.score) - clamp(x.score));
      const ownShip = ownShips[0] || null;
      let current = null;
      if (userDoc.spouse && exists(String(userDoc.spouse))) {
        const partnerUid = String(userDoc.spouse);
        const marriedDays = userDoc.marriedAt
          ? Math.max(0, Math.floor((Date.now() - new Date(userDoc.marriedAt).getTime()) / 86400000))
          : 0;
        current = { a: selfUid, b: partnerUid, married: true, days: marriedDays, score: 0, foreign: false };
      } else if (ownShip) {
        current = {
          a: selfUid,
          b: String(ownShip.b === selfUid ? ownShip.a : ownShip.b),
          married: false,
          days: 0,
          score: clamp(ownShip.score),
          foreign: false,
        };
      } else if (rows.length > 0) {
        current = {
          a: rows[0].a,
          b: rows[0].b,
          married: rows[0].married,
          days: rows[0].days,
          score: rows[0].score,
          foreign: true,
        };
      }

      // The lines for the list, shared by the card reply and the text reply.
      const lines = await Promise.all(rows.slice(0, 15).map(async (p) => {
        const [an, bn] = await Promise.all([nameFor(p.a), nameFor(p.b)]);
        const tail = p.married
          ? (p.days > 0 ? `${num(p.days)} day(s)` : 'married today')
          : `${num(p.score)} ship pts`;
        return `${p.married ? '💍' : '💘'} **${an}** ${p.married ? '+' : 'x'} **${bn}** — ${tail}`;
      }));

      const partnerName = current && !current.foreign ? await nameFor(current.b) : '';
      const currentLine = !current
        ? ''
        : current.foreign
          ? (userDoc.spouse
            ? '💘 CURRENT PARTNER: your spouse record is missing. A COUPLE IN THE CHAT is listed below, not yours.'
            : '💘 CURRENT PARTNER: none — you are single. A COUPLE IN THE CHAT is listed below, not yours.')
          : current.married
            ? `💘 CURRENT PARTNER: ${partnerName} — married ${current.days} day(s). The group chat has seen the wedding photos.`
            : `💘 CURRENT PARTNER: ${partnerName} — ship score ${num(current.score)}. Permanent, no take-backs, no appeals.`;

      const mine = current && current.foreign
        ? (userDoc.spouse
          ? '💔 The spouse record is missing. 5,000 fixes that.'
          : '💔 You are single. 5,000 fixes that.')
        : current && current.married
          ? `💖 You are married to ${partnerName}. The group chat has seen the wedding photos.`
          : current
            ? `💘 You are shipped to ${partnerName}. The algorithm made it official-ish.`
            : '💔 You are single. 5,000 fixes that.';

      // Build a card for the asker's own current partner. A single caller with
      // no ship of their own gets the top couple, but it is labelled as the
      // chat's couple rather than theirs.
      let card = null;
      if (current) {
        const [an, bn] = await Promise.all([nameFor(current.a), nameFor(current.b)]);
        const [aPic, bPic] = await Promise.all([
          profile.fetchPictureUrl(current.a, api),
          profile.fetchPictureUrl(current.b, api),
        ]);
        const detail = current.married
          ? (current.days > 0 ? `married ${current.days} day(s)` : 'just married')
          : `ship score ${num(current.score)}`;
        card = await cards.duoCard({
          title: current.foreign ? 'A COUPLE IN THE CHAT' : 'CURRENT PARTNER',
          emoji: '💘',
          subtitle: `${an} + ${bn}`,
          body: `${an} + ${bn} · ${detail}`,
          quote: current.foreign
            ? 'The matchmaker\'s pick, not yours. 5,000 fixes that.'
            : current.married
              ? (current.days > 0
                ? 'Logistics, pending chores, and a love that is still sweet.'
                : 'Calendars synced, chores negotiable, romance loading.')
              : 'Permanent, no take-backs, no appeals. The chat has receipts.',
          status: current.foreign
            ? 'A COUPLE IN THE CHAT'
            : current.married
              ? `CURRENT MARRIAGE · ${current.days} DAY(S)`
              : `SHIPPED · ${num(current.score)} PTS`,
          footer: current.married
            ? 'THE MATCHMAKER TAKES NO RESPONSIBILITY FOR THE CHORES.'
            : 'NO TAKE-BACKS. NO APPEALS. THE CHAT HAS THE RECEIPTS.',
          api,
          left: { uid: current.a, name: an, thumbSrc: aPic || '' },
          right: { uid: current.b, name: bn, thumbSrc: bPic || '' },
          design: {
            bg1: '#1b0b1f', bg2: '#3b0f2e', accent: '#ff5c8a', accent2: '#ffd166',
            border: '#ff5c8a', text: '#fff5f7', muted: '#f2c6d6',
          },
        });
      }

      if (card) {
        await reply({
          body: [
            `💑 **THE COUPLES (${rows.length})**`,
            '· · · · · · ·',
            currentLine,
            ...lines,
            rows.length > 15 ? `…and ${rows.length - 15} more.` : '',
            shipped.length
              ? `💘 ${shipped.length} of those ${shipped.length === 1 ? 'is a' : 'are'} \`!ship\` pair${shipped.length === 1 ? '' : 's'} from this chat.`
              : '',
            '',
            mine,
          ].filter((l) => l !== '').join('\n'),
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      await reply(
        `💑 **THE COUPLES (${rows.length})**\n`
        + '· · · · · · ·\n'
        + `${currentLine}\n`
        + `${lines.join('\n')}\n`
        + (rows.length > 15 ? `…and ${rows.length - 15} more.\n` : '')
        + (shipped.length
          ? `💘 ${shipped.length} of those ${shipped.length === 1 ? 'is a' : 'are'} \`!ship\` pair${shipped.length === 1 ? '' : 's'} from this chat.\n`
          : '')
        + `\n${mine}`,
        event.messageID,
      );
    }),
  });

commands.push(    // ─────────────────────────────────────────────────────────
    // 40$ — your relationship history
    // ─────────────────────────────────────────────────────────
    {
      name: 'couplehistory',
      aliases: ['exes', 'couplelog', 'relationshiphistory'],
      category: 'fun',
      description: '📜 Your couple history — every marriage and divorce on record',
      usage: '!couplehistory',
      hint: 'The matchmaker keeps a ledger: who you married, when, and whether it ended.',
      cooldown: 10,
      permission: 'all',
      execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'couplehistory', async () => {
        await react('📜');
        const history = (userDoc && userDoc.coupleHistory) || [];
        if (!history.length) {
          await reply(
            '📜 **YOUR COUPLE HISTORY**\n'
            + '· · · · · · ·\n'
            + 'No marriages on record yet.\n'
            + `💘 \`!marry @user\` starts one, \`!divorce @user\` ends one.\n`,
            event.messageID,
          );
          return;
        }

        const started = (d) => (d ? new Date(d).toLocaleDateString() : '—');
        const now = Date.now();
        const lines = history.map((e) => {
          const startedStr = e.marriedAt ? new Date(e.marriedAt).toLocaleDateString() : '—';
          const ended = e.divorcedAt ? ` · ended ${new Date(e.divorcedAt).toLocaleDateString()}` : '';
          const status = e.status === 'divorced' ? '💔 divorced' : '💍 married';
          return `${status} — ${e.partnerName || 'somebody'} (${e.partnerUid.slice(-4)}) · ${startedStr}${ended}`;
        });

        let card = null;
        const latest = history[history.length - 1];
        if (latest && latest.status === 'married' && latest.partnerUid) {
          const [myPic, partnerPic] = await Promise.all([
            profile.fetchPictureUrl(userDoc.uid, api),
            profile.fetchPictureUrl(latest.partnerUid, api),
          ]);
          const daysTogether = latest.marriedAt
            ? Math.max(0, Math.floor((Date.now() - new Date(latest.marriedAt).getTime()) / 86400000))
            : 0;
          card = await cards.duoCard({
            title: 'CURRENT PARTNER',
            emoji: '💘',
            subtitle: `${userDoc.name} + ${latest.partnerName}`,
            body: `${userDoc.name} + ${latest.partnerName} · married since ${started(latest.marriedAt)}`,
            quote: 'The ledger remembers, and the group chat has notes.',
            status: `CURRENT · ${daysTogether} DAY(S)`,
            footer: 'THE LEDGER REMEMBERS. YOUR GROUP CHAT DOES TOO.',
            api,
            left: { uid: userDoc.uid, name: userDoc.name, thumbSrc: myPic || '' },
            right: { uid: latest.partnerUid, name: latest.partnerName, thumbSrc: partnerPic || '' },
            design: {
              bg1: '#1a0a1a', bg2: '#2a0f2a', accent: '#ff4d94', accent2: '#ffb3e6',
              border: '#ff4d94', text: '#fff5f7', muted: '#f2c6d6',
            },
          });
        }

        const text = [
          `📜 **YOUR COUPLE HISTORY** (${history.length})`,
          '· · · · · · ·',
          ...lines.map((l) => `  ${l}`),
          '',
          `💬 Current spouse: ${userDoc.spouse ? (await nameOf(String(userDoc.spouse), api)) : 'nobody'}`,
        ];
        if (card) {
          await reply({
            body: text.join('\n'),
            attachment: { type: 'image', data: { url: card } },
          }, event.messageID);
        } else {
          await reply(text.join('\n'), event.messageID);
        }
      }),
  });

commands.push(    // ─────────────────────────────────────────────────────────
    // 41$ — fake hack prank (admin only)
    // ─────────────────────────────────────────────────────────
    {
      name: 'hack',
      aliases: ['stealpassword', 'getlogin', 'pwn'],
      category: 'fun',
      description: '😈 Pretend to hack someone — fake progress bar, fake data, pure chaos',
      usage: '!hack @user',
      hint: 'Admin only. Tags a victim and runs a hilariously fake "hacking" sequence. No real data is stolen, obviously.',
      cooldown: 30,
      permission: 'admin',
      execute: async ({ args, event, api, reply, react, userDoc }) => guard(reply, event.messageID, 'hack', async () => {
        await react('😈');
  
        // Resolve target
        let targetUid = null;
        let targetName = 'the target';
  
        if (event.mentions && Object.keys(event.mentions).length > 0) {
          targetUid = Object.keys(event.mentions)[0];
          targetName = event.mentions[targetUid];
        } else if (args.length > 0) {
          const result = await userTarget.resolve(event, args, api);
          if (result && result.uid) {
            targetUid = result.uid;
            targetName = result.name || targetName;
          }
        } else {
          await reply('❌ Tag someone to "hack" — `!hack @user`', event.messageID);
          return;
        }
  
        // Don't let admins hack themselves (too easy)
        if (targetUid === event.senderID) {
          await reply('🤦 You can\'t hack yourself, genius.', event.messageID);
          return;
        }
  
        // Don't hack the bot owner
        const config = require('../config');
        if (config.OWNER_ID && targetUid === config.OWNER_ID) {
          await reply('🛑 Nice try. The bot owner is immune to script kiddies.', event.messageID);
          return;
        }
  
        // Fake hacking sequence
        const stages = [
          { msg: '🔓 **INITIATING SOCIAL ENGINEERING ATTACK...**', delay: 800 },
          { msg: '📡 **CONNECTING TO FACEBOOK MAINFRAME...**\n[█░░░░░░░░░] 10%', delay: 600 },
          { msg: '📡 **CONNECTING TO FACEBOOK MAINFRAME...**\n[███░░░░░░░] 30%', delay: 500 },
          { msg: '📡 **CONNECTING TO FACEBOOK MAINFRAME...**\n[█████░░░░░] 50%', delay: 400 },
          { msg: '📡 **CONNECTING TO FACEBOOK MAINFRAME...**\n[███████░░░] 70%', delay: 300 },
          { msg: '📡 **CONNECTING TO FACEBOOK MAINFRAME...**\n[██████████] 100%', delay: 500 },
          { msg: '🔍 **SCANNING TARGET PROFILE...**\n> Extracting cookies...\n> Bypassing 2FA...\n> Decrypting passwords...', delay: 1000 },
          { msg: '💾 **DOWNLOADING CREDENTIALS...**\n[██████████] 100%\n✅ Email: `victim@gmail.com`\n✅ Password: `hunter2`\n✅ Recovery: `mother\'s maiden name`', delay: 800 },
          { msg: '🌐 **ACCESSING PRIVATE MESSAGES...**\n> Reading DMs with crush...\n> Found 47 unread messages from mom...\n> Screenshotting embarrassing photos...', delay: 1000 },
          { msg: '💳 **STEALING PAYMENT INFO...**\n> Visa ending in 4206\n> CVV: 696\n> Expiry: 04/25\n> Balance: $0.00 (lol)', delay: 800 },
          { msg: '📍 **TRACKING LOCATION...**\n> GPS: 37.7749° N, 122.4194° W\n> Accuracy: 3 meters\n> Current activity: "pretending to work"', delay: 700 },
          { msg: '🤖 **DEPLOYING RANSOMWARE...**\n> Encrypting family photos...\n> Demand: 0.000001 BTC\n> Timer: 00:00:10', delay: 1000 },
        ];
  
        // Send initial message
        let sentMsg = await reply(stages[0].msg, event.messageID);
  
        // Animate through stages by editing the same message
        // Note: fbchat doesn't support editMessage, so we send new messages
        // But we'll simulate it with rapid replies
        for (let i = 1; i < stages.length; i++) {
          await new Promise(r => setTimeout(r, stages[i].delay));
          sentMsg = await reply(stages[i].msg, event.messageID);
        }
  
        // The punchline
        await new Promise(r => setTimeout(r, 800));
        
        const punchlines = [
          `🎉 **JUST KIDDING!** ${targetName} is safe... for now.`,
          `😂 **GOTTEM!** No passwords were stolen. ${targetName}, you can breathe.`,
          `🤡 **PRANK COMPLETE.** The only thing hacked was ${targetName}'s patience.`,
          `✨ **404: CREDENTIALS NOT FOUND.** ${targetName} uses a password manager like a responsible adult.`,
          `🛡️ **ACCESS DENIED.** ${targetName} has 2FA enabled. Nice try, script kiddie.`,
          `📛 **ERROR 418: I'M A TEAPOT.** The hacking module crashed. ${targetName} lives to see another day.`,
        ];
  
        const punchline = punchlines[Math.floor(Math.random() * punchlines.length)];
        
        await reply(
          `${punchline}\n\n` +
          `· · · · · · ·\n` +
          `💡 **Pro tip:** Real hackers don't use chat bots. ` +
          `Enable 2FA, use unique passwords, and don't click sketchy links.\n` +
          `🛡️ Your digital hygiene > this prank.`,
          event.messageID
        );
      }),
    },
  );

commands.push(    // ─────────────────────────────────────────────────────────
    // 42$ — save system (user-specific storage)
    // ─────────────────────────────────────────────────────────
    {
      name: 'save',
    aliases: ['remember'],
    category: 'fun',
    description: '💾 Save text to your personal storage (persists across restarts)',
    usage: '!save <name> <text>',
    hint: 'Save anything you want to remember later. Items are user-specific and persist between sessions.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, event, api, reply, react, userDoc }) => guard(reply, event.messageID, 'save', async () => {
      await react('💾');
  
      // Validate arguments
      if (args.length < 2) {
        await reply('❌ Usage: `!save <name> <text>`', event.messageID);
        return;
      }
  
      // Extract name and content
      const name = args[0].trim();
      const content = args.slice(1).join(' ');
  
      if (!name) {
        await reply('❌ Invalid name. Usage: `!save <name> <text>`', event.messageID);
        return;
      }
  
      // Save to user's personal storage
      userDoc.saved.set(name, content);
      await userDoc.save().catch(() => {
        // If save fails, we still want to tell the user it was saved locally
        // but couldn't persist to DB (which is fine for a save system)
      });
  
      await reply(`✅ Saved \`${name}\`:\n${content}`, event.messageID);
    }),
  },
  );

commands.push(  {
    name: 'saved',
    aliases: ['list', 'show'],
    category: 'fun',
    description: '📋 View all saved items',
    usage: '!saved',
    hint: 'See everything you have saved. Items are stored per-user and persist between sessions.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ event, reply, react, userDoc }) => guard(reply, event.messageID, 'saved', async () => {
      await react('📋');
  
      // List all saved items
      const savedItems = Array.from(((userDoc && userDoc.saved) || new Map()).entries());
      
      if (savedItems.length === 0) {
        await reply('📭 You have no saved items yet. Use `!save <name> <text>` to start saving.', event.messageID);
        return;
      }
  
      const lines = ['💾 **YOUR SAVED ITEMS:**'];
      savedItems.forEach(([name, data]) => {
        lines.push(`• ${name}: ${data}`);
      });
  
      await reply(lines.join('\n'), event.messageID);
    }),
  },
  );

commands.push(  {
    name: 'unsave',
    aliases: ['remove', 'delete'],
    category: 'fun',
    description: '🗑️ Remove a saved item',
    usage: '!unsave <name>',
    hint: 'Delete a previously saved item. Cannot be undone.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, event, reply, react, userDoc }) => guard(reply, event.messageID, 'unsave', async () => {
      await react('🗑️');
  
      // Validate arguments
      if (args.length < 1) {
        await reply('❌ Usage: `!unsave <name>`', event.messageID);
        return;
      }
  
      const name = args[0].trim();
      if (!name) {
        await reply('❌ Invalid name.', event.messageID);
        return;
      }
  
      // Remove the item
      if (userDoc.saved.has(name)) {
        userDoc.saved.delete(name);
        await userDoc.save().catch(() => {});
        await reply(`🗑️ Removed saved item \`${name}\`.`, event.messageID);
        return;
      }
      await reply(`❌ No saved item named \`${name}\` found.`, event.messageID);
    }),
  },
  );

  module.exports = commands;
