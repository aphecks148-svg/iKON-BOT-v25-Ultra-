'use strict';

/**
 * iKON-BOT v2 message-handling pipeline — extracted so you can copy it into
 * your own bot.
 *
 * Chain: MESSAGE -> SLEEP/SAFE GATES -> RATE LIMIT -> PARSER -> SPAM GATE
 *        -> CATCH/SHORTCUTS -> PENDING CHECK -> COMMAND LOOKUP -> TOGGLES
 *        -> USER COOLDOWN -> ADMINS-ONLY -> PERMISSION -> PER-USER LOCK
 *        -> COOLDOWN RESERVE -> PROFILE -> BAN CHECK -> REACTION ACK -> EXECUTE
 *
 * Copy this file into your bot, then replace every TODO block with your own
 * client (sendMessage/typing), command registry, and database/profile layer.
 * The rest of the file is verbatim iKON-BOT logic (spam gate, cooldown,
 * per-user lock, reply helper with typing indicator and anti-ban delay).
 */

// ──────────────────────────────────────────────────────────────
// CONFIG — adapt these to your environment
// ──────────────────────────────────────────────────────────────
const config = {
  PREFIX: process.env.PREFIX || '!',
  REACT_EMOJI: '✅',
  REACTIONS_ENABLED: true,
  DEFAULT_COOLDOWN: 5, // seconds
};

// Bot admins from the environment — comma separated list of user ids.
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const OWNER_ID = process.env.OWNER_ID || '';

function isOwner(senderID) {
  if (!senderID) return false;
  const id = String(senderID);
  if (ADMIN_IDS.includes(id)) return true;
  const oid = String(OWNER_ID || '');
  return Boolean(oid) && id === oid;
}

// ──────────────────────────────────────────────────────────────
// STATE
// ──────────────────────────────────────────────────────────────
const STATE = { startedAt: Date.now(), messagesSeen: 0, commandsRun: 0, errors: 0 };
global.lastSent = global.lastSent || 0; // last time ANY message was sent (ms)

const SEND_DELAY_MS = 700; // minimum gap between ANY two messages (anti-ban)

const THREAD_RATE_LIMIT = 20; // sends per window per chat
const THREAD_RATE_WINDOW_MS = 60000;
const THREAD_PAUSE_MS = 60000; // pause a chat that exceeds it

const USER_COOLDOWN_MS = 5000; // per-user gate between commands (fast path)

const registry = new Map();   // command name -> {name, aliases, category, cooldown, permission, execute, cooldownKey?}
const aliases = new Map();    // alias -> command name

const threadSends = new Map();   // threadID -> [timestamps]
const threadPaused = new Map();  // threadID -> resume timestamp

const commandCooldowns = new Map(); // `${uid}::${name}` -> timestamp of last use
const lockMap = new Map();        // uid -> {since} while a command runs

const botSleeping = false; // set true during sleep hours (e.g. 03:00-05:00)
const botSafeMode = false; // true => only admins get replies

// ──────────────────────────────────────────────────────────────
// PARSER (copied from bot/router.js)
// ──────────────────────────────────────────────────────────────
const DOT_COMMANDS = new Set(['catch', 'pokemon']);

function shape(text, raw = text) {
  const parts = text.split(/\s+/);
  const name = (parts.shift() || '').toLowerCase();
  if (!name) return null;
  return { name, args: parts, raw };
}

function parse(body, prefix = '!') {
  if (typeof body !== 'string') return null;
  const text = body.trim();
  if (!text) return null;
  if (!prefix) return null;
  if (text.startsWith(prefix)) {
    const withoutPrefix = text.slice(prefix.length).trim();
    if (!withoutPrefix) return null;
    return shape(withoutPrefix);
  }
  if (prefix !== '.' && text.startsWith('.')) {
    const dotted = shape(text.slice(1), text);
    if (dotted && DOT_COMMANDS.has(dotted.name)) return dotted;
  }
  return null;
}

function resolve(body, prefix) {
  const parsed = parse(body, prefix);
  if (!parsed) return null;
  const target = aliases.get(parsed.name) || parsed.name;
  return { ...parsed, commandName: target };
}

function findCommand(name) {
  if (!name) return null;
  const key = String(name).toLowerCase();
  return registry.get(key) || registry.get(aliases.get(key)) || null;
}

// ──────────────────────────────────────────────────────────────
// COOLDOWN (copied from bot/cooldown.js)
// ──────────────────────────────────────────────────────────────
const buckets = new Map();

function cooldownCheck(uid, name, sec = 5) {
  const k = `${uid}::${name}`;
  const expiry = buckets.get(k);
  if (!expiry) return 0;
  const now = Date.now();
  if (now >= expiry) { buckets.delete(k); return 0; }
  return Math.ceil((expiry - now) / 1000);
}
function cooldownSet(uid, name, sec = 5) {
  buckets.set(`${uid}::${name}`, Date.now() + Math.max(0, sec) * 1000);
}
function cooldownClear(uid, name) {
  if (name) { buckets.delete(`${uid}::${name}`); return; }
  for (const k of [...buckets.keys()]) if (k.startsWith(`${uid}::`)) buckets.delete(k);
}

// ──────────────────────────────────────────────────────────────
// PER-USER LOCK (copied from bot/lock.js)
// ──────────────────────────────────────────────────────────────
const STALE_MS = 60000;

function lockAcquire(key) {
  const k = String(key);
  const current = lockMap.get(k);
  const now = Date.now();
  if (current && now - current.since < STALE_MS) return null;
  const mine = { since: now };
  lockMap.set(k, mine);
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    if (lockMap.get(k) === mine) lockMap.delete(k);
  };
}
function lockClear() { lockMap.clear(); }

// ──────────────────────────────────────────────────────────────
// FLOOD / SPAM GATE (copied from bot/flood.js, `check`)
// ──────────────────────────────────────────────────────────────
const DEFAULTS = {
  on: true,
  duplicateSec: 12,
  maxPerUser: 8,
  userWindowSec: 10,
  maxPerThread: 50,
  threadWindowSec: 10,
  muteSec: 20,
  maxMuteSec: 600,
};

const threads = new Map();   // threadID -> {times:[], until:0}
const people = new Map();    // `${threadID}::${uid}` -> {times,until,strikes,last}
const repeats = new Map();   // `${threadID}::${uid}::${normalised body}` -> timestamp

function normalise(body) {
  return String(body || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '');
}
function prune(times, windowMs, now) {
  const cutoff = now - windowMs;
  let keep = 0;
  while (keep < times.length && times[keep] <= cutoff) keep += 1;
  if (keep > 0) times.splice(0, keep);
  return times;
}
function isExempt(uid) {
  const who = String(uid || '');
  return isOwner(who);
}
function floodCheck({ threadID, uid, body = '', isCommand = false } = {}) {
  const who = String(uid || '');
  if (!who) return { allowed: true, reason: 'ok', notify: false, holdSec: 0, strikes: 0 };
  if (isExempt(who)) return { allowed: true, reason: 'exempt', notify: false, holdSec: 0, strikes: 0 };

  const lim = DEFAULTS;
  if (!lim.on) return { allowed: true, reason: 'ok', notify: false, holdSec: 0, strikes: 0 };

  const now = Date.now();
  const k = `${threadID}::${who}`;

  let p = people.get(k);
  if (!p) { p = { times: [], until: 0, strikes: 0, last: 0 }; people.set(k, p); }

  // Already serving a hold.
  if (p.until > now) {
    return { allowed: false, reason: 'held', notify: false, holdSec: Math.ceil((p.until - now) / 1000), strikes: p.strikes };
  }
  if (p.until > 0 && p.until <= now) p.strikes = 0;
  p.until = 0;

  // Chat-wide window.
  let t = threads.get(threadID);
  if (!t) { t = { times: [], until: 0 }; threads.set(threadID, t); }
  if (t.until > now) {
    return { allowed: false, reason: 'thread', notify: false, holdSec: Math.ceil((t.until - now) / 1000), strikes: p.strikes };
  }
  t.until = 0;

  // Duplicate (not applied to commands).
  const text = isCommand ? '' : normalise(body);
  let duplicate = false;
  if (text) {
    const dk = `${k}::${text}`;
    const last = repeats.get(dk);
    duplicate = last !== undefined && now - last < lim.duplicateSec * 1000;
    if (!duplicate) repeats.set(dk, now);
  }

  prune(p.times, lim.userWindowSec * 1000, now);
  p.times.push(now);
  p.last = now;
  const overUser = p.times.length > lim.maxPerUser;

  prune(t.times, lim.threadWindowSec * 1000, now);
  t.times.push(now);
  const overThread = t.times.length > lim.maxPerThread;

  if (!duplicate && !overUser && !overThread) {
    p.strikes = 0;
    return { allowed: true, reason: 'ok', notify: false, holdSec: 0, strikes: 0 };
  }

  p.strikes += 1;
  const hold = Math.min(lim.maxMuteSec, lim.muteSec * (2 ** Math.min(p.strikes - 1, 10)));
  p.until = now + hold * 1000;

  let reason = 'rate';
  if (duplicate) reason = 'duplicate';
  else if (overThread) reason = 'thread';

  if (overThread) {
    t.until = now + hold * 1000;
    t.times.length = 0;
  }

  return { allowed: false, reason, notify: true, holdSec: hold, strikes: p.strikes };
}

// ──────────────────────────────────────────────────────────────
// PERMISSIONS (copied from bot/permissions.js, trimmed)
// ──────────────────────────────────────────────────────────────
function adminUids(entries) {
  if (!Array.isArray(entries)) return [];
  const out = [], seen = new Set();
  for (const entry of entries) {
    const raw = (entry && typeof entry === 'object')
      ? (entry.id !== undefined ? entry.id : entry.userID !== undefined ? entry.userID : entry.actorFbId)
      : entry;
    if (raw === undefined || raw === null || raw === '') continue;
    const id = String(raw);
    if (seen.has(id)) continue;
    seen.add(id); out.push(id);
  }
  return out;
}

async function canModerate(api, event) {
  if (isOwner(event && event.senderID)) return true;
  if (!event || event.isGroup === false || !event.threadID) return false;
  try {
    const info = await api.getThreadInfo(event.threadID);
    return adminUids(info && info.adminIDs).includes(String(event.senderID));
  } catch { return false; }
}

async function can(event, api, level = 'all') {
  const wanted = String(level || 'all').toLowerCase();
  if (wanted === 'all' || wanted === 'everyone' || wanted === '' || wanted === '0') return true;
  const senderID = String(event?.senderID || '');
  if (!senderID) return false;
  if (isOwner(senderID)) return true;
  if (wanted === 'owner' || wanted === 'botadmin' || wanted === 'admin') return false;
  if (wanted === 'groupadmin' || wanted === 'group_owner') {
    if (!event || event.isGroup === false) return false;
    try {
      const info = await api.getThreadInfo(event.threadID);
      return adminUids(info && info.adminIDs).includes(senderID);
    } catch { return false; }
  }
  return false;
}

// ──────────────────────────────────────────────────────────────
// REPLY HELPERS (copied from bot/helpers.js, trimmed)
// ──────────────────────────────────────────────────────────────
let lastSendError = '';
function clearSendError() { lastSendError = ''; }

async function reply(api, threadID, msg, messageID = null, isGroup = undefined) {
  if (!api || typeof api.sendMessage !== 'function') return null;
  if (threadID === undefined || threadID === null) return null;

  // Anti-ban: random 2-5s delay between messages.
  await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3000) + 2000));

  const payload = typeof msg === 'string' ? { body: msg } : { ...(msg || {}) };
  if (!payload.body && !payload.attachment) return null;

  const replyTo = messageID === undefined || messageID === null ? null : String(messageID);
  try {
    lastSendError = '';
    const res = await api.sendMessage(payload, threadID, replyTo, !isGroupThread(threadID, isGroup));
    if (res && res.messageID) rememberLastSent(threadID, String(res.messageID));
    return res;
  } catch (err) {
    lastSendError = describeSendError(err);
    console.error(`[HELPER] sendMessage failed on thread ${threadID}: ${lastSendError}`);
    return null;
  }
}

async function react(api, messageID, emoji = '✅') {
  if (!api || !messageID || !emoji) return false;
  const e = String(emoji);
  try {
    if (typeof api.setMessageReaction === 'function') { await api.setMessageReaction(e, messageID); return true; }
    if (typeof api.react === 'function') { await api.react({ type: 'message', messageID, reaction: e }); return true; }
    return false;
  } catch { return false; }
}

async function typing(api, threadID, isTyping = true) {
  if (!api || threadID === undefined || threadID === null) return false;
  if (typeof api.setTypingIndicator !== 'function') return false;
  try { await api.setTypingIndicator(String(threadID), !!isTyping); return true; }
  catch { return false; }
}

function thinkPause(minMs = 250, maxMs = 2600) {
  return Math.floor(minMs + Math.random() * (maxMs - minMs));
}

async function safe(fn, api, threadID, messageID, label = 'handler') {
  try {
    if (typeof fn !== 'function') throw new TypeError('safe() needs a function');
    const result = await fn(api, threadID, messageID);
    return { ok: true, result };
  } catch (err) {
    console.error(`[ERROR] ${label}: ${err && err.message ? err.message : err}`);
    if (err && err.stack) console.error(err.stack);
    await reply(api, threadID, `⚠️ ${label} failed: ${err && err.message ? err.message : 'unknown error'}`, messageID);
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function isGroupThread(threadID, isGroup) {
  if (typeof isGroup === 'boolean') return isGroup;
  return String(threadID || '').startsWith('t_');
}

function describeSendError(err) {
  if (err === null || err === undefined) return 'unknown error';
  if (typeof err === 'string') return err.slice(0, 300);
  if (typeof err !== 'object') return String(err).slice(0, 300);
  const msg = typeof err.message === 'string' ? err.message : '';
  if (msg && msg !== '[object Object]' && msg !== 'Error') return msg.slice(0, 300);
  const bodies = [err, err.error, err.response, err.response && err.response.data, err.data];
  for (const body of bodies) {
    if (!body || typeof body !== 'object') continue;
    const parts = [];
    const push = (v) => {
      if (typeof v === 'string' && v && v !== '[object Object]') parts.push(v);
      else if (typeof v === 'number') parts.push(String(v));
      else if (v && typeof v === 'object') {
        for (const k of ['code', 'message', 'errorSummary', 'reason', 'status']) {
          if (typeof v[k] === 'string' || typeof v[k] === 'number') parts.push(`${k}=${v[k]}`);
        }
      }
    };
    push(body.error); push(body.errorSummary); push(body.error_code); push(body.error_message);
    push(body.message); push(body.code);
    if (body.payload && body.payload.error) push(body.payload.error);
    if (parts.length) return [...new Set(parts)].join(' | ').slice(0, 300);
  }
  if (msg === '[object Object]') return 'Facebook rejected the send; reason hidden — log the raw error';
  const keys = Object.keys(err).slice(0, 8);
  return keys.length ? `unreadable send error (keys: ${keys.join(', ')})` : 'unknown error';
}

const LAST_SENT = new Map();
const MAX_SENT_TRACKED = 500;
const SENT_HISTORY = 3;
function rememberLastSent(threadID, messageID) {
  const key = String(threadID);
  const list = LAST_SENT.get(key) || [];
  list.unshift(messageID);
  LAST_SENT.set(key, list.slice(0, SENT_HISTORY));
  while (LAST_SENT.size > MAX_SENT_TRACKED) LAST_SENT.delete(LAST_SENT.keys().next().value);
}

// ──────────────────────────────────────────────────────────────
// MESSAGE HANDLER — the pipeline
// ──────────────────────────────────────────────────────────────
/**
 * Handle one inbound message.
 *
 * @param {object} api      your messaging client (needs sendMessage, setTypingIndicator,
 *                          setMessageReaction, getThreadInfo, getCurrentUserID)
 * @param {object} event    {threadID, messageID, senderID, body, isGroup, messageReply?, mentions?}
 * @param {object} plugins  TODO: your command loader's exports: { registry, aliases, findCommand }
 * @param {object} cache    TODO: your profile layer: { getOrCreateUser(senderID, api) }
 * @param {object} ai       TODO: your AI client (passed to command handlers as `ai`)
 * @returns {Promise<void>}
 */
async function handleMessage(api, event, { registry: reg, aliases: al, findCommand: fc }, cache, ai) {
  STATE.messagesSeen += 1;

  const body = event.body || '';
  const threadID = event.threadID;
  const messageID = event.messageID;
  const senderID = event.senderID;

  // ── SLEEP MODE ──────────────────────────────────────────────
  if (botSleeping === true) return;

  // ── SAFE MODE ───────────────────────────────────────────────
  if (botSafeMode === true) {
    try { if (!(await canModerate(api, event))) return; } catch { return; }
  }

  // ── PER-THREAD RATE LIMIT ───────────────────────────────────
  const now = Date.now();
  const tKey = String(threadID);
  const pausedUntil = threadPaused.get(tKey);
  if (pausedUntil && now < pausedUntil) return;
  if (pausedUntil && now >= pausedUntil) threadPaused.delete(tKey);
  const threadTimes = threadSends.get(tKey) || [];
  const recent = threadTimes.filter((t) => now - t < THREAD_RATE_WINDOW_MS);
  if (recent.length >= THREAD_RATE_LIMIT) {
    threadPaused.set(tKey, now + THREAD_PAUSE_MS);
    return;
  }
  recent.push(now);
  threadSends.set(tKey, recent);

  // ── PARSER ──────────────────────────────────────────────────
  const prefix = config.PREFIX;
  let parsed = resolve(body, prefix);

  // A tag is not a command: if the parsed name is a real mention and not "ikon",
  // stay quiet.
  // (Copy iKON-BOT's compliance.isMentionToken check here if you use mentions.)

  // ── SPAM GATE ───────────────────────────────────────────────
  const spam = await floodCheck({ threadID, uid: senderID, body, isCommand: !!parsed });
  if (!spam.allowed) return;

  // ── CATCH / REPLY SHORTCUTS ─────────────────────────────────
  // TODO: copy iKON-BOT's pokemonSpawn catch + challenge shortcuts here if needed.

  // ── PENDING CHECK ───────────────────────────────────────────
  // TODO: copy bot/pending.js refusal() if you use an approval system.
  // Here: only `pending`, `approve`, `deny` run in locked chats.

  // ── COMMAND LOOKUP ──────────────────────────────────────────
  const cmd = fc ? fc(parsed ? parsed.name : null) : findCommand(parsed ? parsed.name : null);

  // Bare prefix alone -> tell them the prefix.
  if (body.trim() === prefix) {
    await say(`The prefix here is \`${prefix}\`. Type \`${prefix}help\` for commands.`);
    return;
  }

  // Not a command -> silently ignore (no reply, no cooldown, no reaction).
  if (!cmd) {
    return;
  }

  // ── TOGGLES / MAINTENANCE ───────────────────────────────────
  // TODO: copy bot/toggles.js gate here. Admins bypass per-command gates;
  // maintenance mode holds everyone including the owner.

  // ── PER-USER COOLDOWN REMOVED ───────────────────────────────
  // Removed: this was a duplicate hidden cooldown that applied to ALL commands
  // regardless of their individual cooldown values. Each command now has exactly
  // ONE cooldown, managed by the centralized cooldown system below.

  // ── ADMINS-ONLY ─────────────────────────────────────────────
  // TODO: copy the `!onlyadminon` gate if you use it.

  // ── PERMISSION ──────────────────────────────────────────────
  let allowed = false;
  try { allowed = await can(event, api, cmd.permission); } catch (err) { console.error(`[PERM] check failed: ${err.message}`); }
  if (!allowed) {
    await say(`🚫 You do not have permission to use \`${prefix}${cmd.name}\` (needs: ${cmd.permission}).`);
    return;
  }

  // ── ONE COMMAND AT A TIME (per-user per-command lock) ────────
  // Key includes user ID, thread ID, and command name so that:
  // - Same user + same command + same thread = blocked (duplicate)
  // - Different users = not blocked
  // - Different commands from same user = not blocked
  const lockKey = `${senderID}::${threadID || 'dm'}::${cmd ? cmd.name : 'unknown'}`;
  const release = lockAcquire(lockKey);
  if (!release) {
    await say(`⏳ Still finishing your last command. Give it a second, then try again.`);
    return;
  }

  try {
    // ── COOLDOWN CHECK (no reservation yet) ──────────────────
    // The cooldown must NOT start before the command runs, or a command that
    // refuses (no pet, not started, bad args, etc.) would still lock the user
    // out for the full cooldown. We reserve it only after the command has
    // actually done its work; if it throws, we clear it.
    const cd = Number.isFinite(Number(cmd.cooldown)) ? Number(cmd.cooldown) : config.DEFAULT_COOLDOWN;
    const cdKey = typeof cmd.cooldownKey === 'function' ? String(cmd.cooldownKey(parsed.args) || cmd.name) : cmd.name;
    const left = cooldownCheck(senderID, cdKey, cd);
    if (left > 0) {
      await say(`⏳ Slow down, turbo. Wait ${left}s.`);
      return;
    }

    // ── PROFILE ───────────────────────────────────────────────
    // TODO: copy bot/cache.js getOrCreateUser — never null, never throws.
    let userDoc = null;
    if (cache && cache.getOrCreateUser) {
      try { userDoc = await cache.getOrCreateUser(senderID, api); } catch { userDoc = null; }
    }

    // ── BAN CHECK ─────────────────────────────────────────────
    if (userDoc && userDoc.isBanned) {
      cooldownClear(senderID, cdKey);
      await say(`🚫 You are banned from using the bot${userDoc.banReason ? `: ${userDoc.banReason}` : '.'}`);
      return;
    }

    // ── REACTION ACK ──────────────────────────────────────────
    if (config.REACTIONS_ENABLED) react(api, messageID, config.REACT_EMOJI);

    // ── JAIL GATE (GTA) ─────────────────────────────────────────
    // While a player is jailed, GTA commands are suspended except the two
    // escape hatches: `!gtaescape` (get out) and `!gtabribe` (buy your way
    // out). This is enforced centrally so every GTA command is covered, not
    // just the ones that remember to ask.
    if (userDoc && userDoc.gta && userDoc.gta.jailedUntil && cmd && cmd.category === 'gta') {
      const until = new Date(userDoc.gta.jailedUntil).getTime();
      if (until > Date.now()) {
        const exempt = cmd.name === 'gtaescape' || cmd.name === 'gtabribe';
        if (!exempt) {
          const left = Math.ceil((until - Date.now()) / 60000);
          await say(`🔒 **You are in the cell** — ${left} minute(s) left. GTA work is suspended. \`!gtaescape\` and \`!gtabribe\` still work.`);
          return;
        }
      }
    }

    // ── EXECUTE ───────────────────────────────────────────────
    // The command gets a tiny control so it can say "I refused, don't
    // penalize me" (e.g. no pet, not started, bad args) and have the
    // cooldown cancelled instead of started.
    let skipCooldown = false;
    let replySucceeded = false;
    // Wrap say to track if any reply succeeded
    const trackedSay = async (text, replyTo, label) => {
      const res = await say(text, replyTo, label);
      if (res) replySucceeded = true;
      return res;
    };
    try {
      await cmd.execute({
        api, event, args: parsed.args, config, registry: reg || registry, aliases: al || aliases, ai,
        reply: trackedSay, react: (emoji) => react(api, messageID, emoji), userDoc,
        entered: parsed ? parsed.name : cmd.name,
        skipCooldown: () => { skipCooldown = true; },
      });
      STATE.commandsRun += 1;
      await recordActivity(senderID, true, threadID);
      // Only apply cooldown after successful execution AND successful reply
      if (!skipCooldown && replySucceeded) cooldownSet(senderID, cdKey, cd);
    } catch (err) {
      cooldownClear(senderID, cdKey);
      STATE.errors += 1;
      console.error(`[COMMAND] ${cmd.name} threw: ${err.message}`);
      if (err && err.stack) console.error(err.stack);
      await say(`⚠️ \`${cmd.name}\` crashed: ${err.message}`);
    }
  } finally {
    release();
  }

  // ── say / react bound to this message ──────────────────────
  // defined below so they capture api/threadID/messageID

  function say(text, replyTo = messageID, label = cmd ? cmd.name : 'incoming') {
    return send(api, threadID, text, replyTo, event.isGroup, label);
  }

  async function send(api, threadID, text, replyTo, isGroup, label) {
    clearSendError();
    if (typeof typing === 'function') await typing(api, threadID, true).catch(() => {});
    const pause = thinkPause ? thinkPause() : 0;
    if (pause > 0) await new Promise((r) => setTimeout(r, pause));
    const sinceLast = Date.now() - global.lastSent;
    if (sinceLast < SEND_DELAY_MS) await new Promise((r) => setTimeout(r, SEND_DELAY_MS - sinceLast));
    global.lastSent = Date.now();
    const res = await reply(api, threadID, text, replyTo ?? messageID, isGroup);
    if (typeof typing === 'function') await typing(api, threadID, false).catch(() => {});
    if (res) { noteSendOk(label); } else { noteSendFailure(label, lastSendError || 'sendMessage returned nothing'); }
    return res;
  }

  async function recordActivity(senderID, isCommand, threadID) {
    // TODO: copy bot/helpers.js recordActivity (bumps profile counters, records last group).
  }

  function noteSendOk(name) { STATE.messagesSeen += 1; }
  function noteSendFailure(name, reason) { STATE.errors += 1; console.error(`[SEND] ${name}: ${reason}`); }
}

module.exports = { handleMessage, config, registry, aliases, parse, resolve, findCommand,
  floodCheck, cooldownCheck, cooldownSet, cooldownClear, lockAcquire, lockClear,
  can, canModerate, isOwner, reply, react, typing, thinkPause, safe, isGroupThread,
  STATE };
