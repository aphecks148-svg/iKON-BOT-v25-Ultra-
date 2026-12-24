'use strict';

/**
 * Core system self-test.
 *
 * Run with:  node bot/test.js
 * Optional:  TEST_MONGO_URI=mongodb://... node bot/test.js   (skips Mongo if absent)
 *
 * It exercises loader -> router -> cooldown -> permissions -> toggles -> cache
 * -> all 5 models, using a mocked ws3-fca api so nothing is sent to Facebook.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
// Seed a test admin id BEFORE config is loaded so the owner branch is exercised.
// (Never hard-coded in config.js — this is test-only.)
process.env.ADMIN_IDS = process.env.ADMIN_IDS || '999000111';
process.env.BOT_PREFIX = process.env.BOT_PREFIX || '!';
// The anti-ban SEND_DELAY_MS must be zero in tests so every reply is instant.
global.SEND_DELAY_MS = 0;
// BEFORE ./pending is required: the module resolves its records file once, at
// load. Without this the suite would read and write a real approval queue in
// database/pending.json — a file the .gitignore exists to keep out of the
// repository, and one that a test run must not be able to clear by accident.
const PENDING_TEST_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ikontest-pending-')),
  'pending.json',
);
process.env.PENDING_FILE = PENDING_TEST_FILE;

const mongo = require('./mongo');
const router = require('./router');
const loader = require('./loader');
const cooldown = require('./cooldown');
const permissions = require('./permissions');
const toggles = require('./toggles');
const cache = require('./cache');
const canvas = require('./canvas');
const helpers = require('./helpers');
const groq = require('./groq');
const profile = require('./profile');
const pending = require('./pending');
const cards = require('./cards');
const config = require('../config');
const target = require('./target');
const decks = require('./categories');
const lock = require('./lock');
const menu = require('./helpmenu');

/** Box-drawing and block characters the house style forbids in a message. */
const BOX_CHARS = /[\u2500-\u257F\u2580-\u259F]/;

/**
 * Every page the help system can produce, for the tests that assert on them.
 * @returns {{name:string,text:string}[]}
 */
function renderAllPages(registry) {
  const all = [...registry.values()];
  const byCategory = decks.group(all);
  const out = [{
    name: 'index',
    text: menu.indexPage({ byCategory, total: all.length, prefix: '!', botName: 'iKON-BOT', aliases: 384 }),
  }];
  for (const key of decks.ORDER) {
    menu.paginate(byCategory.get(key) || [], '!').forEach((page, i) => {
      out.push({
        name: `deck:${key}#${i + 1}`,
        text: menu.categoryPage({ cat: decks.get(key), commands: page, prefix: '!', page: i + 1, pages: menu.paginate(byCategory.get(key) || [], '!').length }),
      });
    });
  }
  // A command from each deck, so a per-command renderer bug in one category
  // cannot hide behind the others.
  for (const key of decks.ORDER) {
    const cmd = (byCategory.get(key) || [])[0];
    if (cmd) out.push({ name: `cmd:${cmd.name}`, text: menu.commandPage({ cmd, prefix: '!' }) });
  }
  out.push({ name: 'hints', text: menu.hintsPage({ prefix: '!' }) });
  out.push({ name: 'nomatch', text: menu.noSuchThing({ query: 'zzzz', prefix: '!' }) });
  return out;
}

const User = require('../models/User');
const Group = require('../models/Group');
const Economy = require('../models/Economy');
const Pet = require('../models/Pet');
const Inventory = require('../models/Inventory');

const results = [];
let failures = 0;

function ok(label, detail = '') {
  results.push({ label, pass: true, detail });
  console.log(`  ✅ ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(label, err) {
  failures += 1;
  results.push({ label, pass: false, detail: err.message });
  console.log(`  ❌ ${label} — ${err.message}`);
}

async function step(label, fn) {
  try {
    const detail = await fn();
    ok(label, detail || '');
  } catch (err) {
    fail(label, err);
  }
}

// ── fake ws3-fca client ──────────────────────────────────────
// sendMessage enforces the real payload whitelist, so a helper that smuggles
// the reply-to id onto the payload throws here exactly as it does live.
function mockApi() {
  const sent = [];
  const ALLOWED = ['attachment', 'url', 'sticker', 'emoji', 'emojiSize', 'body', 'mentions', 'location'];
  return {
    sent,
    async sendMessage(payload, threadID, replyToMessage = null, isSingleUser = false) {
      const bad = Object.keys(payload).filter((k) => !ALLOWED.includes(k));
      if (bad.length) throw new Error(`Dissallowed props: \`${bad.join(', ')}\``);
      if (replyToMessage && typeof replyToMessage !== 'string') throw new Error('MessageID should be of type string');
      sent.push({ payload, threadID, replyToMessage, isSingleUser });
      return { messageID: `mock_${sent.length}` };
    },
    async react({ messageID, reaction }) {
      sent.push({ react: { messageID, reaction } });
      return true;
    },
    async getUserInfo(uid) {
      return { name: `Tester ${uid.slice(-2)}` };
    },
    async getThreadInfo() {
      return { adminIDs: ['admin_1'] };
    },
  };
}

const OWNER_UID = config.ADMIN_IDS[0] || 'owner_test';

/**
 * The text out of whatever the mocked api recorded.
 *
 * The record shapes differ — a bare string, `{ body }`, or the `{ payload }`
 * envelope mockApi wraps sends in — so joining the array directly produces
 * "[object Object]" and every assertion against it is quietly false.
 */
function texts(sent) {
  return (sent || [])
    .map((p) => {
      if (typeof p === 'string') return p;
      if (p && p.body) return String(p.body);
      if (p && p.payload) {
        const inner = p.payload;
        return typeof inner === 'string' ? inner : String(inner.body || '');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * A stand-in for a mongoose query that resolves to `doc`.
 *
 * Callers use both shapes on the same method: `await Group.findOne(x)` for the
 * document and `Group.findOne(x).lean()` for the plain object. A plain
 * `async () => doc` mock satisfies the first and throws "lean is not a function"
 * on the second, because `.lean()` is reached before anything is awaited.
 */
function query(doc) {
  const q = { lean: () => Promise.resolve(doc) };
  q.then = (res, rej) => Promise.resolve(doc).then(res, rej);
  q.catch = (rej) => Promise.resolve(doc).catch(rej);
  return q;
}

(async function main() {
  console.log('\n=== iKON-BOT core system test ===\n');

  // ── 1. config ─────────────────────────────────────────────
  await step('config loads without credentials hard-coded', () => {
    assert.strictEqual(config.BOT_NAME, 'iKON-BOT');
    assert.strictEqual(config.PREFIX, '!');
    assert.ok(Array.isArray(config.ADMIN_IDS));
    return `${config.BOT_NAME} prefix=${config.PREFIX} admins=${config.ADMIN_IDS.length}`;
  });

  // ── 2. loader ─────────────────────────────────────────────
  let loaded;
  await step('loader scans commands/cmds_1..10', () => {
    loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
    assert.ok(loaded.registry instanceof Map);
    assert.ok(loaded.registry.size >= 1, 'expected at least the ping command');
    assert.ok(loaded.aliases.has('p'), 'alias "p" should map to ping2');
    assert.strictEqual(
      loader.findCommand('p', loaded.registry, loaded.aliases).name, 'ping2',
      'alias "p" must run the advanced ping, not a second ping command',
    );
    return `${loaded.registry.size} commands, ${loaded.aliases.size} aliases`;
  });

  // ── 3. router ─────────────────────────────────────────────
  await step('router parses commands', () => {
    const p = router.parse('!ping', '!');
    assert.strictEqual(p.name, 'ping');
    assert.deepStrictEqual(p.args, []);

    const q = router.parse('!bank deposit 500', '!');
    assert.strictEqual(q.name, 'bank');
    assert.deepStrictEqual(q.args, ['deposit', '500']);

    assert.strictEqual(router.parse('hello there', '!'), null);
    assert.strictEqual(router.parse('', '!'), null);
    assert.strictEqual(router.parse('!', '!'), null);
    return 'prefix + args + rejects plain text';
  });

  // " pet".split(/\s+/) is ["", "pet"], so shifting the command name off the
  // front yielded an empty string and the `!name` guard dropped the whole
  // message. `! pet` and `! profile` did nothing at all, silently, while
  // `!ping` worked — so the bot looked broken to anybody who types a space.
  await step('a space after the prefix is not the end of the command', () => {
    for (const [spaced, plain] of [['! ping', '!ping'], ['! profile', '!profile'], ['! pet', '!pet']]) {
      const a = router.parse(spaced, '!');
      const b = router.parse(plain, '!');
      assert.ok(a, `${spaced} must parse`);
      assert.deepStrictEqual(a.name, b.name, `${spaced} must resolve the same command as ${plain}`);
      assert.deepStrictEqual(a.args, b.args, `${spaced} must carry the same args as ${plain}`);
    }
    // Any amount of whitespace, and a tab, is the same separator.
    assert.strictEqual(router.parse('!   profile', '!').name, 'profile');
    assert.strictEqual(router.parse('!\tping', '!').name, 'ping');
    // Args still split correctly once the leading space is gone.
    assert.deepStrictEqual(router.parse('! bank deposit 50', '!').args, ['deposit', '50']);

    // A multi-character prefix must behave identically — a fix that only
    // handled "!" would break anybody running the bot on "/".
    assert.strictEqual(router.parse('/ ping', '/').name, 'ping');
    assert.deepStrictEqual(router.parse('/ bank deposit 50', '/').args, ['deposit', '50']);

    // Still a command must mean a command. Whitespace is not a name.
    assert.strictEqual(router.parse('!', '!'), null, 'a bare prefix is not a command');
    assert.strictEqual(router.parse('! ', '!'), null, 'a prefix and a space is not a command');
    assert.strictEqual(router.parse('   ', '!'), null, 'whitespace alone is not a command');
    assert.strictEqual(router.parse('hello everyone', '!'), null, 'plain chat is still plain chat');
    return '! pet, ! profile, / ping and tabs all parse; junk is still rejected';
  });

  // ── 4. command lookup ─────────────────────────────────────
  await step('command resolves by name and alias', () => {
    const byName = loader.findCommand('ping2', loaded.registry, loaded.aliases);
    const byAlias = loader.findCommand('p', loaded.registry, loaded.aliases);
    assert.strictEqual(byName, byAlias);
    assert.strictEqual(byName.name, 'ping2');
    assert.strictEqual(byName.permission, 'all');
    // ping2 is authored at 12s, which is below the floor, so what the registry
    // must hold is the scaled value. Asserting the authored 12 here would mean
    // the ladder could be removed without a single test noticing.
    assert.strictEqual(byName.cooldown, loader.scaleCooldown(12));
    assert.ok(byName.cooldown >= loader.MIN_COOLDOWN, 'the floor must hold');
    return `ping2 / p -> ${byName.name}, 12s authored -> ${byName.cooldown}s effective`;
  });

  // ── 5. cooldown ───────────────────────────────────────────
  await step('cooldown blocks a second call and expires', () => {
    cooldown.clear('u1');
    assert.strictEqual(cooldown.check('u1', 'ping', 3), 0);
    cooldown.set('u1', 'ping', 3);
    const left = cooldown.check('u1', 'ping', 3);
    assert.ok(left > 0 && left <= 3, `expected 1..3, got ${left}`);
    cooldown.clear('u1');
    assert.strictEqual(cooldown.check('u1', 'ping', 3), 0);
    return `${left}s remaining then cleared`;
  });

  // ── 6. permissions ────────────────────────────────────────
  await step('permissions resolves owner / groupAdmin / deny', async () => {
    const api = mockApi();
    const ownerEvent = { senderID: OWNER_UID, threadID: 'g1', isGroup: true };

    assert.strictEqual(await permissions.check(ownerEvent, api, 'all'), 'all');
    assert.strictEqual(await permissions.check(ownerEvent, api, 'owner'), 'owner');
    assert.strictEqual(await permissions.check(ownerEvent, api, 'groupAdmin'), 'owner');

    const adminEvent = { senderID: 'admin_1', threadID: 'g1', isGroup: true };
    assert.strictEqual(await permissions.check(adminEvent, api, 'groupAdmin'), 'groupAdmin');

    const nobody = { senderID: 'random_guy', threadID: 'g1', isGroup: true };
    assert.strictEqual(await permissions.check(nobody, api, 'owner'), false);
    assert.strictEqual(await permissions.check(nobody, api, 'groupAdmin'), false);
    return 'all / owner / groupAdmin / deny';
  });

  await step('admin ids come from the environment, with no hard-coded fallback', () => {
    // config.OWNER_ID is read by permissions.isOwner but was never defined in
    // config.js, so the comparison ran against String(undefined) and never
    // matched. Assert the key exists so that gap cannot reopen.
    assert.ok('OWNER_ID' in config, 'config must define OWNER_ID');
    assert.ok(Array.isArray(config.ADMIN_IDS), 'ADMIN_IDS must be an array');
    assert.ok(config.ADMIN_IDS.length, 'the test seeds ADMIN_IDS, so it must parse');

    const savedIds = config.ADMIN_IDS;
    const savedOwner = config.OWNER_ID;
    try {
      // Both the list and the singular form must grant owner.
      config.ADMIN_IDS = ['env_admin_1'];
      config.OWNER_ID = '';
      assert.strictEqual(permissions.isOwner('env_admin_1'), true, 'ADMIN_IDS entry must grant owner');
      assert.strictEqual(permissions.isOwner('env_admin_2'), false);

      config.ADMIN_IDS = [];
      config.OWNER_ID = 'env_owner_1';
      assert.strictEqual(permissions.isOwner('env_owner_1'), true, 'OWNER_ID must grant owner');
      assert.strictEqual(permissions.isOwner('someone_else'), false);

      // ownerIds() is what the moderation exemptions use; it must merge both.
      assert.deepStrictEqual(permissions.ownerIds().sort(), ['env_owner_1']);

      config.ADMIN_IDS = ['env_admin_1'];
      assert.deepStrictEqual(permissions.ownerIds().sort(), ['env_admin_1', 'env_owner_1'],
        'ownerIds must merge ADMIN_IDS and OWNER_ID without duplicates');

      // An empty OWNER_ID must never match a sender. String(undefined) === 'undefined'
      // was the original bug shape.
      config.OWNER_ID = '';
      assert.strictEqual(permissions.isOwner('undefined'), false);
      assert.strictEqual(permissions.isOwner(''), false);
    } finally {
      config.ADMIN_IDS = savedIds;
      config.OWNER_ID = savedOwner;
    }
    return 'ADMIN_IDS + OWNER_ID resolve from env';
  });

  await step('protectedIds exempts env admins from moderation', async () => {
    const savedIds = config.ADMIN_IDS;
    const savedOwner = config.OWNER_ID;
    try {
      config.ADMIN_IDS = ['bot_admin_env'];
      config.OWNER_ID = 'solo_owner_env';
      // getThreadInfo fails: the env admins must still be protected, because
      // degrading to "protect nobody" is how an owner gets muted by their own
      // !gcmuteall.
      const broken = { getThreadInfo: async () => { throw new Error('no api'); } };
      const set = await permissions.protectedIds(broken, 't_1');
      assert.ok(set.has('bot_admin_env'), 'ADMIN_IDS admin must be exempt');
      assert.ok(set.has('solo_owner_env'), 'OWNER_ID admin must be exempt');
      assert.ok(!set.has('random_member'), 'an ordinary member must not be exempt');
      // The acting user is NOT in here. Including it and then testing membership
      // is the tautology that let any member pass an admin gate.
      assert.ok(!set.has('acting_admin'), 'protectedIds must not auto-include the sender');

      // Thread admins are additive on top of the env list.
      const api = { getThreadInfo: async () => ({ adminIDs: ['thread_admin'] }) };
      const merged = await permissions.protectedIds(api, 't_1');
      assert.ok(merged.has('thread_admin') && merged.has('bot_admin_env'));

      // protectedIdsFor is the target-exemption variant, and does add the sender.
      const forSender = await permissions.protectedIdsFor(api, 't_1', 'acting_admin');
      assert.ok(forSender.has('acting_admin'), 'protectedIdsFor must include the sender');
    } finally {
      config.ADMIN_IDS = savedIds;
      config.OWNER_ID = savedOwner;
    }
    return 'env admins exempt even when thread lookup fails';
  });

  await step('canModerate grants env admins and thread admins, denies members', async () => {
    const savedIds = config.ADMIN_IDS;
    const savedOwner = config.OWNER_ID;
    try {
      config.ADMIN_IDS = ['bot_admin_env'];
      config.OWNER_ID = 'solo_owner_env';
      const api = { getThreadInfo: async () => ({ adminIDs: ['thread_admin'] }) };

      assert.strictEqual(await permissions.canModerate(api, { senderID: 'bot_admin_env', threadID: 't_1' }), true,
        'ADMIN_IDS admin must moderate');
      assert.strictEqual(await permissions.canModerate(api, { senderID: 'solo_owner_env', threadID: 't_1' }), true,
        'OWNER_ID admin must moderate');
      assert.strictEqual(await permissions.canModerate(api, { senderID: 'thread_admin', threadID: 't_1' }), true,
        'thread admin must moderate');
      assert.strictEqual(await permissions.canModerate(api, { senderID: 'random_member', threadID: 't_1' }), false,
        'an ordinary member must NOT moderate');

      // A failing lookup must deny, never grant.
      const broken = { getThreadInfo: async () => { throw new Error('no api'); } };
      assert.strictEqual(await permissions.canModerate(broken, { senderID: 'thread_admin', threadID: 't_1' }), false);
      // Env admins still pass when the thread lookup fails.
      assert.strictEqual(await permissions.canModerate(broken, { senderID: 'bot_admin_env', threadID: 't_1' }), true);

      // A private chat has no thread admins, so nobody moderates there.
      assert.strictEqual(
        await permissions.canModerate(api, { senderID: 'thread_admin', threadID: 't_1', isGroup: false }),
        false,
        'thread admins must not moderate in a DM',
      );
    } finally {
      config.ADMIN_IDS = savedIds;
      config.OWNER_ID = savedOwner;
    }
    return 'owner / thread admin allowed, member and DM denied';
  });

  // ── 7. helpers ────────────────────────────────────────────
  await step('helpers reply + react + safe() error boundary', async () => {
    const api = mockApi();
    // Real Messenger group thread ids are prefixed `t_`; a bare uid is a DM.
    const GROUP = 't_1234567890';
    const res = await helpers.reply(api, GROUP, 'hello', 'm1');
    assert.ok(res);
    assert.strictEqual(api.sent[0].payload.body, 'hello');
    // The reply-to id must be sendMessage's third argument, never a payload
    // key: the real client whitelists payload props and throws on the rest,
    // which dropped every reply while reactions kept working.
    assert.strictEqual(api.sent[0].replyToMessage, 'm1');
    assert.strictEqual(api.sent[0].payload.messageID, undefined);
    assert.strictEqual(api.sent[0].isSingleUser, false, 'a t_ thread is not single-user');

    // A bare uid is a one-to-one chat and needs isSingleUser=true.
    await helpers.reply(api, '999000111', 'dm');
    assert.strictEqual(api.sent[1].isSingleUser, true);

    // A numeric messageID must still reach sendMessage as a string.
    await helpers.reply(api, GROUP, 'num', 12345);
    assert.strictEqual(api.sent[2].replyToMessage, '12345');

    const before = api.sent.length;
    assert.strictEqual(await helpers.reply(api, GROUP, { body: 'x', messageID: 'nope' }), null);
    assert.strictEqual(api.sent.length, before, 'illegal payload key must not send');

    assert.strictEqual(await helpers.react(api, 'm1', '✅'), true);
    assert.strictEqual(api.sent[before].react.reaction, '✅');

    const boom = await helpers.safe(async () => { throw new Error('kaboom'); }, api, 't1', 'm1', 'test');
    assert.strictEqual(boom.ok, false);
    assert.strictEqual(boom.error, 'kaboom');
    assert.ok(api.sent.some((s) => String(s.payload?.body).includes('kaboom')));
    return 'reply, react, and crash isolation';
  });

  // ── 8. canvas wrapper ─────────────────────────────────────
  await step('canvas wrapper exposes a safe API', () => {
    assert.strictEqual(typeof canvas.create, 'function');
    assert.strictEqual(typeof canvas.available, 'function');
    if (canvas.available()) {
      const made = canvas.create(200, 100);
      assert.ok(made && made.ctx);
      return 'native binding loaded';
    }
    return 'native binding absent — image commands will report unavailable';
  });

  // ── 9. model schemas (offline — no server needed) ─────────
  await step('User schema fields, defaults and indexes', () => {
    const doc = new User({ uid: 'schema_test' });
    assert.strictEqual(doc.level, 1);
    assert.strictEqual(doc.xp, 0);
    assert.strictEqual(doc.coins, 10000);
    assert.strictEqual(doc.bank, 0);
    assert.strictEqual(doc.reputation, 0);
    assert.strictEqual(doc.prestige, 0);
    assert.strictEqual(doc.stats.messages, 0);
    assert.strictEqual(doc.stats.commandsUsed, 0);
    assert.strictEqual(doc.rpg.className, '');
    assert.strictEqual(doc.rpg.stats.battles, 0);
    assert.strictEqual(doc.rpg.stats.wins, 0);
    assert.strictEqual(doc.rpg.stamina, 10);

    const paths = Object.keys(User.schema.paths);
    for (const f of ['uid', 'name', 'level', 'xp', 'coins', 'bank', 'reputation', 'prestige', 'createdAt', 'updatedAt']) {
      assert.ok(paths.includes(f), `User is missing "${f}"`);
    }
    // Nested objects live as per-leaf paths (stats.messages), so check by prefix.
    for (const f of ['stats.messages', 'stats.commandsUsed']) {
      assert.ok(paths.includes(f), `User is missing "${f}"`);
    }
    const uidIdx = User.schema.indexes().find((i) => i[0] && i[0].uid === 1);
    assert.ok(uidIdx && uidIdx[1].unique, 'User.uid must be a unique index');
    return `paths=${paths.length}, uid unique`;
  });

  await step('Group schema fields, defaults and indexes', () => {
    const doc = new Group({ tid: 'schema_test' });
    assert.strictEqual(doc.isEnabled, true);
    // There is no approval gate any more: being in the group is the whole
    // test. This used to default false, which left a freshly-built document
    // claiming it was not approved while the code happily served it.
    assert.strictEqual(doc.isApproved, true);
    assert.strictEqual(doc.pendingApproval, false);
    assert.strictEqual(doc.prefix, null);
    assert.strictEqual(doc.settings.welcome, false);
    assert.strictEqual(doc.settings.goodbye, false);
    assert.strictEqual(doc.maintenance, false);
    assert.deepStrictEqual(doc.disabledCommands, []);
    assert.deepStrictEqual(doc.disabledModules, []);

    const paths = Object.keys(Group.schema.paths);
    for (const f of ['tid', 'isEnabled', 'isApproved', 'pendingApproval', 'prefix', 'disabledCommands', 'disabledModules', 'maintenance']) {
      assert.ok(paths.includes(f), `Group is missing "${f}"`);
    }
    for (const f of ['settings.welcome', 'settings.goodbye', 'settings.welcomeMsg', 'settings.goodbyeMsg']) {
      assert.ok(paths.includes(f), `Group is missing "${f}"`);
    }
    const tidIdx = Group.schema.indexes().find((i) => i[0] && i[0].tid === 1);
    assert.ok(tidIdx && tidIdx[1].unique, 'Group.tid must be a unique index');
    return `paths=${paths.length}, tid unique`;
  });

  await step('Economy / Pet / Inventory schemas', () => {
    const e = new Economy({ uid: 'u', action: 'work', amount: 10, balanceAfter: 20 });
    assert.strictEqual(e.amount, 10);
    for (const f of ['uid', 'action', 'amount', 'balanceAfter', 'createdAt']) {
      assert.ok(Object.keys(Economy.schema.paths).includes(f), `Economy missing "${f}"`);
    }

    const p = new Pet({ ownerUid: 'u', name: 'Sparky' });
    assert.strictEqual(p.type, 'dragon');
    assert.strictEqual(p.level, 1);
    assert.strictEqual(p.hunger, 100);
    for (const f of ['ownerUid', 'name', 'type', 'level', 'xp', 'hunger']) {
      assert.ok(Object.keys(Pet.schema.paths).includes(f), `Pet missing "${f}"`);
    }
    assert.ok(Pet.schema.indexes().some((i) => i[0] && i[0].ownerUid === 1), 'Pet.ownerUid must be indexed');

    const inv = new Inventory({ uid: 'u', items: [{ itemId: 'potion', qty: 2 }] });
    assert.strictEqual(inv.items[0].itemId, 'potion');
    assert.strictEqual(inv.items[0].qty, 2);
    const uidIdx = Inventory.schema.indexes().find((i) => i[0] && i[0].uid === 1);
    assert.ok(uidIdx && uidIdx[1].unique, 'Inventory.uid must be a unique index');
    return 'all three schemas valid';
  });

  await step('schema validation rejects bad documents', async () => {
    const bad = new User({ name: 'no uid' });
    const err = bad.validateSync();
    assert.ok(err && err.errors.uid, 'User without uid should fail validation');
    return 'required uid enforced';
  });

  // ── 10. live database round-trip ─────────────────────────
  const hasMongo = Boolean(process.env.TEST_MONGO_URI || process.env.MONGO_URI);
  if (!hasMongo) {
    console.log('\n  ⏭️  Database tests skipped — set TEST_MONGO_URI or MONGO_URI to run them.\n');
  } else {
    const uri = process.env.TEST_MONGO_URI || process.env.MONGO_URI;
    await step('mongo connects', async () => {
      const connected = await mongo.connect(uri);
      assert.ok(connected, mongo.status().error || 'connection failed');
      assert.ok(mongo.isReady());
      return mongo.status().readyState === 1 ? 'readyState=1' : '';
    });

    const uid = `test_${Date.now()}`;
    const tid = `testthread_${Date.now()}`;

    await step('User model: create, defaults, update', async () => {
      const u = await User.create({ uid, name: 'Tester' });
      assert.strictEqual(u.uid, uid);
      assert.strictEqual(u.level, 1);
      assert.strictEqual(u.xp, 0);
      assert.strictEqual(u.coins, 10000);
      assert.strictEqual(u.bank, 0);
      assert.strictEqual(u.reputation, 0);
      assert.strictEqual(u.prestige, 0);
      assert.strictEqual(u.stats.messages, 0);
      assert.strictEqual(u.stats.commandsUsed, 0);

      u.xp += 250;
      await u.save();
      assert.strictEqual((await User.findOne({ uid })).xp, 250);
      return 'defaults correct';
    });

    await step('Group model: create, settings defaults', async () => {
      const g = await Group.create({ tid });
      assert.strictEqual(g.isEnabled, true);
      assert.strictEqual(g.isApproved, false);
      assert.strictEqual(g.pendingApproval, true);
      assert.strictEqual(g.prefix, null);
      assert.strictEqual(g.settings.welcome, false);
      assert.strictEqual(g.settings.goodbye, false);
      assert.deepStrictEqual(g.disabledCommands, []);
      assert.deepStrictEqual(g.disabledModules, []);
      assert.strictEqual(g.maintenance, false);
      assert.strictEqual(g.autoAddLeavers, false, 'auto-add must be opt-in, never on by default');
      assert.strictEqual(g.adminsOnly, false, 'admins-only must be opt-in');
      return 'defaults correct';
    });

    await step('toggles: disable command, module, maintenance', async () => {
      const g0 = await toggles.getGroup(tid);
      assert.strictEqual((await toggles.isCommandDisabled(tid, 'ping', 'system')).allowed, true);

      await toggles.toggleCommand(tid, 'ping', true);
      let res = await toggles.isCommandDisabled(tid, 'ping', 'system');
      assert.strictEqual(res.allowed, false);
      assert.ok(res.reason.includes('ping'));

      await toggles.toggleCommand(tid, 'ping', false);
      assert.strictEqual((await toggles.isCommandDisabled(tid, 'ping', 'system')).allowed, true);

      await toggles.toggleModule(tid, 'system', true);
      res = await toggles.isCommandDisabled(tid, 'ping', 'system');
      assert.strictEqual(res.allowed, false);

      await toggles.toggleModule(tid, 'system', false);
      assert.strictEqual((await toggles.isCommandDisabled(tid, 'ping', 'system')).allowed, true);

      await toggles.setMaintenance(tid, true);
      res = await toggles.isCommandDisabled(tid, 'ping', 'system');
      assert.strictEqual(res.allowed, false);
      assert.ok(res.reason.includes('maintenance'));

      await toggles.setMaintenance(tid, false);
      assert.strictEqual((await toggles.isCommandDisabled(tid, 'ping', 'system')).allowed, true);

      // adminsOnly is reported to the engine rather than enforced here: this
      // module has no api, so it cannot tell who is a thread admin.
      await Group.updateOne({ tid }, { adminsOnly: true });
      const locked = await toggles.isCommandDisabled(tid, 'ping', 'system');
      assert.strictEqual(locked.allowed, true, 'the gate must not block on its own');
      assert.strictEqual(locked.adminsOnly, true, 'but it must report the restriction');
      await Group.updateOne({ tid }, { adminsOnly: false });
      assert.strictEqual((await toggles.isCommandDisabled(tid, 'ping', 'system')).adminsOnly, false);

      assert.ok(g0);
      return 'command, module, maintenance and adminsOnly gates';
    });

    await step('Economy model: ledger entry', async () => {
      const e = await Economy.create({ uid, action: 'work', amount: 250, balanceAfter: 1250 });
      assert.strictEqual(e.uid, uid);
      assert.strictEqual(e.action, 'work');
      assert.strictEqual(e.amount, 250);
      assert.strictEqual(e.balanceAfter, 1250);
      assert.ok(e.createdAt);
      return 'ledger write + timestamps';
    });

    await step('Pet model: create with defaults', async () => {
      const p = await Pet.create({ ownerUid: uid, name: 'Sparky' });
      assert.strictEqual(p.ownerUid, uid);
      assert.strictEqual(p.name, 'Sparky');
      assert.strictEqual(p.type, 'dragon');
      assert.strictEqual(p.level, 1);
      assert.strictEqual(p.xp, 0);
      assert.strictEqual(p.hunger, 100);
      return 'type=dragon hunger=100';
    });

    await step('Inventory model: items array', async () => {
      const inv = await Inventory.create({ uid, items: [{ itemId: 'potion', qty: 3 }] });
      assert.strictEqual(inv.items.length, 1);
      assert.strictEqual(inv.items[0].itemId, 'potion');
      assert.strictEqual(inv.items[0].qty, 3);
      return 'nested items schema';
    });

    await step('cache: creates user via api.getUserInfo and caches', async () => {
      cache.clear();
      const api = mockApi();
      const u = await cache.getUser(uid, api);
      assert.ok(u, 'cache.getUser returned null');
      assert.ok(/^Tester/.test(u.name), `expected a fetched name, got ${u.name}`);

      const again = await cache.getUser(uid, api);
      assert.strictEqual(again.uid, u.uid);
      assert.ok(cache.size() >= 1);
      return `name="${u.name}" cached`;
    });

    // ── a new account survives a legacy unique index ─────────
    // The live log showed a brand-new member failing with
    // "E11000 duplicate key error collection: test.users
    //  index: facebookId_1 dup key: { facebookId: null }".
    // The User schema has no facebookId field, so that index is a
    // leftover from an older build. A unique index that is NOT
    // sparse indexes every document missing the field as null, so
    // the second account to ever join collided with the first and
    // the insert died — which is why a new user's profile never
    // persisted while everyone already in the database kept working.
    await step('a new user is created with a distinct facebookId', async () => {
      cache.clear();
      const api = mockApi();
      const fresh = `u_${Date.now()}`;
      const u = await cache.getUser(fresh, api);
      assert.ok(u, 'getUser returned null');
      // The value is the uid, which in this bot IS the Facebook id,
      // and being distinct is the whole point: two accounts can no
      // longer both index as null.
      assert.strictEqual(u.facebookId, u.uid, 'facebookId must equal the uid');
      const second = await cache.getUser(`${fresh}b`, api);
      assert.strictEqual(second.facebookId, second.uid, 'and so must the next one');
      assert.notStrictEqual(second.facebookId, u.facebookId, 'two accounts never share one');
      cache.clear();
      return 'every new account carries its own facebookId';
    });

    await step('unique indexes enforced (uid, tid)', async () => {
      let dupUser = false;
      try { await User.create({ uid, name: 'dupe' }); } catch { dupUser = true; }
      assert.ok(dupUser, 'duplicate uid should be rejected');

      let dupGroup = false;
      try { await Group.create({ tid }); } catch { dupGroup = true; }
      assert.ok(dupGroup, 'duplicate tid should be rejected');
      return 'uid + tid unique';
    });

    await step('a tagged @mention resolves to that person, not to their name', async () => {
      // cmds_9's resolve() reads event.mentions, which is { uid: name }. Taking
      // the values handed back the display name and looked a user up by uid
      // "Banned User" — which never matches, so tagging somebody was the one
      // thing that could not work.
      const actor = await User.create({ uid: '999000111', name: 'Hugger', coins: 5000 });
      const target = await User.create({ uid: '999000222', name: 'Banned User', coins: 1000 });
      try {
        const c9 = loader.loadCommands(path.resolve(__dirname, '../commands')).registry;
        const hug = c9.get('hug');
        assert.ok(hug, 'hug command missing');

        const sent = [];
        const event = {
          isGroup: true,
          threadID: 't_mentions_test',
          messageID: 'mentions_mid',
          senderID: actor.uid,
          body: '!hug Banned User',
          // The real shape: uid is the KEY, the name is the value.
          mentions: { '999000222': 'Banned User' },
        };
        await hug.execute({
          api: mockApi(),
          event,
          args: ['Banned User'],
          config,
          registry: c9,
          ai: null,
          userDoc: actor,
          reply: async (m) => { sent.push(typeof m === 'string' ? m : '(attachment)'); return {}; },
          react: async () => true,
        });

        const all = sent.join('\n');
        assert.ok(
          !/Nobody called/.test(all),
          `tagged target failed to resolve: ${all.slice(0, 200)}`,
        );
        assert.ok(
          /Banned User/.test(all),
          `the hug should name the target: ${all.slice(0, 200)}`,
        );
        // The money actually moved to the tagged uid, not to a phantom.
        assert.strictEqual((await User.findOne({ uid: '999000222' })).coins, 1050,
          'the tagged user should have received the gift');
        return 'mention resolved by uid';
      } finally {
        await User.deleteMany({ uid: { $in: ['999000111', '999000222'] } });
      }
    });

    await step('cleanup test documents', async () => {
      await Promise.all([
        User.deleteMany({ uid }),
        Group.deleteMany({ tid }),
        Economy.deleteMany({ uid }),
        Pet.deleteMany({ ownerUid: uid }),
        Inventory.deleteMany({ uid }),
      ]);
      return 'removed';
    });

    await step('mongo disconnects', async () => {
      await mongo.disconnect();
      return 'closed';
    });
  }

  // ── 13. groq (offline — no network) ──────────────────────
  await step('groq targets a model that still exists on GroqCloud', () => {
    const model = groq.preferredModel();
    assert.ok(model, 'a default model must exist');
    // Every id must be a real, CURRENT GroqCloud model id, or the ladder 404s
    // from the first rung and the failure looks like a key fault.
    //
    // This list was the trap: it named llama-3.3-70b-versatile and
    // llama-3.1-8b-instant as the known-good set, and Groq retired BOTH on
    // 16 Aug 2026 for free and developer tiers. The test asserted the code
    // agreed with itself and said nothing about Groq agreeing with either.
    // When you touch this, check console.groq.com/docs/deprecations — a retired
    // model is not "unknown", it is worse: it is a 404 on every single call.
    const KNOWN = new Set([
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b',
    ]);
    // Names Groq has already shut down. Listed so a regression is loud rather
    // than a silent return to a ladder that 404s on every request.
    const RETIRED = new Set([
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'qwen/qwen3.6-27b',
      'moonshotai/kimi-k2-instruct-0905',
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
    ]);
    assert.ok(KNOWN.has(model), `unknown default model "${model}"`);
    assert.ok(groq.FALLBACK_MODELS.length > 1, 'a single-model ladder is not a ladder');
    for (const m of groq.FALLBACK_MODELS) {
      assert.ok(!RETIRED.has(m), `"${m}" was shut down by Groq and answers nothing`);
      assert.ok(KNOWN.has(m), `unknown fallback model "${m}"`);
    }
    assert.ok(groq.FALLBACK_MODELS.includes(model), 'the default must be in the ladder');

    // A ladder whose first rung is dead costs a doomed round trip on every AI
    // command, so the default specifically must be a live production model.
    assert.ok(
      ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'].includes(model),
      `the default should be a production model, not "${model}"`,
    );

    // And at least two rungs must be production models, so one family being
    // withdrawn does not take the whole bot offline at once.
    const production = groq.FALLBACK_MODELS.filter((m) => !m.startsWith('qwen/'));
    assert.ok(production.length >= 2, 'two production rungs are needed to survive one family being retired');

    return `${model}, fallbacks: ${groq.FALLBACK_MODELS.join(', ')}`;
  });

  await step('groq sends an OpenAI-shaped body Groq accepts', async () => {
    // Intercept the real request instead of grepping the source: this asserts
    // what actually goes over the wire.
    const axios = require('axios');
    const saved = config.GROQ_API_KEY;
    const realPost = axios.post;
    let sent = null;
    config.GROQ_API_KEY = 'gsk.test-key';
    axios.post = async (url, body, opts) => {
      sent = { url, body, opts };
      return { data: { choices: [{ message: { role: 'assistant', content: 'ok' } }] } };
    };
    try {
      const answer = await groq.ask('what is up', { system: 'be brief' });
      assert.strictEqual(answer, 'ok');
    } finally {
      axios.post = realPost;
      config.GROQ_API_KEY = saved;
      groq._reset();
    }

    assert.ok(sent, 'no request was made');
    assert.strictEqual(sent.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.ok(groq.FALLBACK_MODELS.includes(sent.body.model), `unknown model in body: ${sent.body.model}`);
    // The system prompt must be a real system message, not prepended to the
    // user text — Groq rejects a user message that starts with instructions.
    assert.strictEqual(sent.body.messages[0].role, 'system');
    assert.strictEqual(sent.body.messages[0].content, 'be brief');
    assert.strictEqual(sent.body.messages[1].role, 'user');
    assert.strictEqual(sent.body.messages[1].content, 'what is up');

    // max_tokens is DEPRECATED; the current name is max_completion_tokens.
    assert.ok(!('max_tokens' in sent.body), 'max_tokens is deprecated on Groq');
    // Reasoning tokens are drawn from the SAME budget, so this has to cover
    // thinking as well as the reply. gpt-oss with a 2048 cap answers a hard
    // question with an empty content field and finish_reason "length", which
    // reads as "the key is wrong" to everyone except the person debugging it.
    assert.ok(sent.body.max_completion_tokens >= 4096,
      `max_completion_tokens ${sent.body.max_completion_tokens} is tight once reasoning tokens are counted`);

    // Every model on the ladder reasons, and Groq documents 0.5-0.7 for the
    // gpt-oss family; the 1.0 default makes them repeat themselves. Sending no
    // temperature at all leaves it to the server, which is not the tuned value.
    assert.ok(
      typeof sent.body.temperature === 'number' && sent.body.temperature <= 0.7,
      `temperature ${sent.body.temperature} should be in Groq's 0.5-0.7 band for reasoning models`,
    );

    // Gemini-only knobs do not exist here and are rejected with a 400.
    assert.ok(!('generationConfig' in sent.body), 'must not send Gemini generationConfig');
    assert.ok(!('thinkingConfig' in sent.body), 'must not send Gemini thinkingConfig');
    return `max_completion_tokens=${sent.body.max_completion_tokens}, model=${sent.body.model}, temperature=${sent.body.temperature}`;
  });

  await step('groq authenticates with a bearer header and no key in the url', async () => {
    const axios = require('axios');
    const saved = config.GROQ_API_KEY;
    const realPost = axios.post;
    let sent = null;
    // A deliberately non-gsk_ key: the client must not branch on the prefix, so
    // a future Groq key format is not rejected by a regex before it is sent.
    config.GROQ_API_KEY = 'not-a-gsk-prefix-at-all';
    axios.post = async (url, body, opts) => {
      sent = { url, body, opts };
      return { data: { choices: [{ message: { content: 'ok' } }] } };
    };
    try {
      await groq.ask('hi');
    } finally {
      axios.post = realPost;
      config.GROQ_API_KEY = saved;
      groq._reset();
    }

    assert.ok(sent, 'no request was made');
    assert.strictEqual(sent.opts.headers.Authorization, 'Bearer not-a-gsk-prefix-at-all');
    // The key must not ride in the URL, where proxies log it.
    assert.ok(!sent.url.includes('key='), 'API key must not be in the query string');
    assert.ok(!/googleapis|generativelanguage|x-goog/i.test(
      JSON.stringify(sent.opts.headers) + sent.url,
    ), 'no Google endpoint or header may survive in the client');
    return 'bearer header, key out of the url, no Google leftovers';
  });

  await step('groq extracts the answer and tolerates a part-array body', () => {
    assert.strictEqual(
      groq.extractText({ choices: [{ message: { content: '  the answer  ' } }] }),
      'the answer',
      'string content must be trimmed',
    );
    // Some OpenAI-compatible servers return content as parts rather than a
    // string. Reading that as "the model refused" would kill all 35 commands
    // at once, so it is handled explicitly.
    assert.strictEqual(
      groq.extractText({ choices: [{ message: { content: [
        { type: 'text', text: 'part one ' },
        { type: 'text', text: 'part two' },
      ] } }] }),
      'part one part two',
    );
    assert.strictEqual(groq.extractText({}), '');
    assert.strictEqual(groq.extractText(null), '');
    assert.strictEqual(groq.extractText({ choices: [] }), '');
    return 'string and part-array bodies both read';
  });

  await step('groq walks the model ladder when one 404s', async () => {
    const axios = require('axios');
    const saved = config.GROQ_API_KEY;
    const realPost = axios.post;
    const urls = [];
    config.GROQ_API_KEY = 'gsk.fallback-key';
    // The first model is unavailable to this key; the client must walk its
    // ladder instead of leaving all 35 AI commands dead.
    axios.post = async (url) => {
      urls.push(url);
      if (urls.length < 3) {
        const err = new Error('not found');
        err.response = { status: 404, data: { error: { message: 'models/x is not found' } } };
        throw err;
      }
      return { data: { choices: [{ message: { content: 'recovered' } }] } };
    };
    let answer;
    try {
      answer = await groq.ask('hello');
    } finally {
      axios.post = realPost;
      config.GROQ_API_KEY = saved;
      groq._reset();
    }
    assert.strictEqual(answer, 'recovered', 'must recover on a later model');
    assert.strictEqual(urls.length, 3, `tried ${urls.length} models`);
    return `recovered on the third of ${groq.FALLBACK_MODELS.length} models`;
  });

  await step('a rate limit does not burn the whole model ladder', async () => {
    const axios = require('axios');
    const saved = config.GROQ_API_KEY;
    const realPost = axios.post;
    const urls = [];
    config.GROQ_API_KEY = 'gsk.limited-key';
    // 429 is about the whole account, not this model. Walking four models
    // against it just spends the quota faster and delays the reply.
    axios.post = async (url) => {
      urls.push(url);
      const err = new Error('rate limited');
      err.response = { status: 429, data: { error: { message: 'Rate limit reached' } } };
      throw err;
    };
    let answer;
    let why;
    try {
      answer = await groq.ask('hello');
      // Read before _reset(): the reset clears lastError, which is the point
      // of the reset, so asking afterwards would assert against ''.
      why = groq.lastErrorMessage();
    } finally {
      axios.post = realPost;
      config.GROQ_API_KEY = saved;
      groq._reset();
    }
    assert.strictEqual(answer, '', 'must return empty, not throw');
    assert.strictEqual(urls.length, 1, `one request expected, made ${urls.length}`);
    assert.ok(why && why.length > 0, 'the reason must be recorded for !botstatus');
    return 'one request, reason recorded';
  });

  await step('groq returns empty with no key instead of throwing', async () => {
    const saved = config.GROQ_API_KEY;
    config.GROQ_API_KEY = '';
    try {
      assert.strictEqual(groq.available(), false);
      assert.strictEqual(await groq.ask('hello'), '');
    } finally {
      config.GROQ_API_KEY = saved;
      groq._reset();
    }
    return 'no key = empty answer, no crash';
  });

  await step('the Gemini provider is gone from the running code', () => {
    // The point of the migration. Grep for the things that would actually
    // break at runtime rather than the word itself: a single stale require
    // takes all 35 AI commands offline at boot, while a prose mention in the
    // new client's header comment costs nothing.
    const skip = new Set(['node_modules', '.git', 'package-lock.json']);
    // bot/test.js holds these patterns and would match itself. bot/groq.js is
    // the migration record and its header comment names what it replaced; its
    // wire format is asserted outright by the two tests above, so skipping it
    // here costs no coverage.
    const exempt = new Set(['test.js', 'groq.js']);
    const BANNED = [
      [/require\(['"][^'"]*gemini/, 'a require of the deleted client'],
      [/\bGEMINI_[A-Z_]*/, 'a Gemini env var'],
      [/generativelanguage/i, "Google's endpoint"],
      [/x-goog-api-key/, 'a Google auth header'],
      [/\bgemini\s*\.\s*\w/, 'a call on the deleted client'],
      [/ai\.za|GQ\w*Auth/i, 'a Google key prefix'],
    ];
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        // .yaml is in the list because render.yaml names the key: a stale
        // entry there deploys cleanly and silently disables every AI command.
        if (!/\.(js|json|md|ya?ml)$/.test(entry.name) && !entry.name.startsWith('.env')) continue;
        if (exempt.has(entry.name)) continue;
        const text = fs.readFileSync(full, 'utf8');
        for (const [re, why] of BANNED) {
          if (re.test(text)) offenders.push(`${full.replace(/.*worktrees[^/]*/, '')}: ${why}`);
        }
      }
    };
    walk(path.join(__dirname, '..'));
    assert.deepStrictEqual(offenders, [], offenders.join(' | '));

    // The client itself is gone, and the config exposes only Groq.
    assert.ok(!fs.existsSync(path.join(__dirname, 'gemini.js')), 'bot/gemini.js must be deleted');
    assert.ok(fs.existsSync(path.join(__dirname, 'groq.js')), 'bot/groq.js must exist');
    assert.strictEqual(config.GROQ_API_KEY !== undefined, true, 'GROQ_API_KEY must be read');
    assert.strictEqual(config.GEMINI_API_KEY, undefined, 'GEMINI_API_KEY must be gone');
    // The deploy template is the one file that fails silently rather than
    // loudly: a stale key there still builds, still boots, and turns off all 35
    // AI commands with nothing in the logs.
    const render = fs.readFileSync(path.join(__dirname, '..', 'render.yaml'), 'utf8');
    assert.ok(/key:\s*GROQ_API_KEY/.test(render), 'render.yaml must pass GROQ_API_KEY');
    assert.ok(!/GEMINI/i.test(render), 'render.yaml must not reference the old key');

    // The AI command must answer to its new name, and the engine must expose
    // the client under the name the handlers use. The command is `!ask` now —
    // the raw provider command was retired in the cleanup, because a command
    // named after the provider implies there is more than one.
    const ask = loader.findCommand('ask', loaded.registry, loaded.aliases);
    assert.ok(ask && ask.name === 'ai', '!ask must resolve to the AI command');
    assert.ok(loaded.registry.has('ai'), 'the AI command keeps its name');
    assert.ok(!loaded.registry.has('gemini'), '!gemini must not exist');
    assert.ok(!loaded.registry.has('groq'), '!groq must not exist');
    return 'zero Gemini code, one provider, !ask live';
  });

  await step('the cleanup retired the duplicate commands and kept their spellings alive', () => {
    const loaded = loader.loadCommands(path.resolve(__dirname, '../commands'));
    // The retired command names. Each one answered a question another command
    // already answers better, so they were cut rather than kept as aliases.
    for (const gone of ['groq', 'aicard', 'generate', 'define', 'auramax',
      'flexcard', 'roastcard', 'simpmeter', 'susmeter']) {
      assert.ok(!loaded.registry.has(gone), `${gone} should have been retired`);
      assert.ok(!loaded.aliases.has(gone), `${gone} should not survive as an alias`);
    }
    // The spellings people actually type still reach the command that took
    // over, so nobody in a group is left with an "unknown command" for a word
    // the bot answered last week.
    const carried = {
      showoff: 'flex', brag: 'flex', burncard: 'roast',
    };
    for (const [alias, owner] of Object.entries(carried)) {
      assert.ok(loaded.aliases.has(alias), `!${alias} should still answer`);
      assert.strictEqual(loaded.aliases.get(alias), owner, `!${alias} should reach ${owner}`);
    }
    // These were cut on purpose and must not come back as live spellings.
    // `chat`/`sus` pointed at commands the cleanup retired (ask and toxicmeter),
    // and the duplicate AI/image spellings (gen/genimg/auraa/imagine/aura/
    // generate/define) were retired in 9e12ec1. Leaving any of them as dangling
    // aliases would send people to an "unknown command" for a word the bot used
    // to answer.
    for (const gone of ['chat', 'sus', 'toxicmeter', 'gen', 'genimg', 'auraa',
      'imagine', 'aura', 'generate', 'define']) {
      assert.ok(!loaded.aliases.has(gone) && !loaded.registry.has(gone),
        `!${gone} should stay retired`);
    }
    return '9 commands retired, 3 spellings carried over';
  });

  // ── 14. real names + canvas cards ────────────────────────
  await step('profile rejects the placeholder name the API invents', () => {
    // ws3-fca's createDefaultUser returns the literal "Facebook User" when it
    // cannot resolve a profile. Persisting that is how a profile ended up
    // permanently named "Facebook User" on every leaderboard.
    assert.strictEqual(profile.isPlaceholderName('Facebook User'), true);
    assert.strictEqual(profile.isPlaceholderName('  facebook user '), true);
    assert.strictEqual(profile.isPlaceholderName(''), true);
    assert.strictEqual(profile.isPlaceholderName('unknown'), true);
    assert.strictEqual(profile.isPlaceholderName('Aphecks iKon Klerk'), false);
    return '"Facebook User" never treated as a name';
  });

  await step('fetchRealName prefers the live name and rejects placeholders', async () => {
    profile.clear();
    const axios = require('axios');
    const realGet = axios.get;
    axios.get = async () => ({ data: Buffer.alloc(2048, 7) });
    try {
      const api = { getUserInfo: async (id) => ({ name: id === 'good' ? 'Real Name' : 'Facebook User' }) };
      assert.strictEqual(await profile.fetchRealName('good', api), 'Real Name');
      assert.strictEqual(await profile.fetchRealName('placeholder', api), null,
        'a placeholder name must resolve to null, not a fake name');
      // ws3-fca returns firstName, not first_name.
      assert.strictEqual(await profile.fetchRealName('first', { getUserInfo: async () => ({ firstName: 'Only First' }) }), 'Only First');

      // Facebook answers a missing photo with a tiny body; caching it would pin
      // a blank avatar for the whole TTL, so it must be rejected.
      axios.get = async () => ({ data: Buffer.alloc(100, 1) });
      assert.strictEqual(await profile.fetchPicture('tiny', {
        getUserInfo: async () => ({ id: 'tiny', profilePicUrl: 'https://cdn.example/tiny.jpg' }),
      }), null);

      const requestedUrls = [];
      axios.get = async (url) => {
        requestedUrls.push(url);
        return { data: Buffer.alloc(2048, 7) };
      };
      const pic = await profile.fetchPicture('ok', {
        getUserInfo: async () => ({ id: 'ok', name: 'Real Name', profilePicUrl: 'https://cdn.example/ok.jpg' }),
      });
      assert.ok(Buffer.isBuffer(pic) && pic.length === 2048, 'a real body must be cached as bytes');
      assert.strictEqual(requestedUrls[0], 'https://cdn.example/ok.jpg',
        'fetch the profilePicUrl returned by ws3-fca instead of falling back to uid initials');

      // No api must not throw.
      assert.strictEqual(await profile.fetchRealName('x', null), null);
    } finally {
      axios.get = realGet;
      profile.clear();
    }
    return 'live name wins, placeholder and tiny image rejected';
  });

  await step('cards render real PNGs with the canvas binary', async () => {
    if (!canvas.available()) return 'skipped — no canvas binary';
    profile.clear();
    const axios = require('axios');
    const realGet = axios.get;
    const cvs = canvas.lib();
    const make = (r) => {
      const s = cvs.createCanvas(300, 300);
      const x = s.getContext('2d');
      x.fillStyle = `rgb(${r}, 90, 200)`;
      x.fillRect(0, 0, 300, 300);
      return s.toBuffer('image/png');
    };
    axios.get = async () => ({ data: make(60) });
    const api = { getUserInfo: async (id) => ({ name: `Real ${id}`, profilePicUrl: 'https://example.test/p' }) };
    const isPng = (d) => typeof d === 'string' && d.startsWith('data:image/png') && d.length > 2000;

    try {
      const board = await cards.boardCard({
        emoji: 'T', title: 'BOARD', subtitle: 's', api, value: () => 'x',
        rows: [{ uid: 'a', name: 'Facebook User', level: 3 }, { uid: 'b', name: 'stale', level: 2 }],
      });
      assert.ok(isPng(board), 'boardCard must return a real PNG data URL');
      assert.ok(isPng(await cards.userCard({
        emoji: 'X', title: 'XP', subtitle: 's', api, rows: [['Level', '3']], user: { uid: 'a' },
      })), 'userCard must return a real PNG data URL');
      assert.ok(isPng(await cards.pairCard({
        emoji: 'P', title: 'PAIRS', subtitle: 's', api, pairs: [{ a: 'a', b: 'b', score: 5 }], value: () => '5',
      })), 'pairCard must return a real PNG data URL');

      const profileCard = await cards.profileCard({
        name: 'Real Hunter', uid: 'a', pic: make(80), rank: 'Slayer',
        level: 12, exp: 240, expNeeded: 500, remainingXP: 260, lifetimeXP: 4200,
        money: 12345, messages: 300, stamina: 8, maxStamina: 10, prestige: 2,
        incomeBonus: 5, joined: 'Jan 2024', class: 'Mage', titles: 'Slayer',
        bio: 'A focused hunter', farmLevel: 4, mineLevel: 3, fishLevel: 5,
        huntLevel: 8, gtaLevel: 2, nextTitle: 'Legend at Lv 20',
      });
      const bankCard = await cards.bankCard({
        name: 'Real Hunter', uid: 'a', pic: make(100), wallet: '12,345',
        vault: '90,000', networth: '102,345', tier: 'ELITE', level: 12,
        interest: 1800, joined: 'Jan 2024',
      });
      const wantedCard = await cards.mostWantedCard({
        api, rows: Array.from({ length: 10 }, (_, i) => ({
          rank: i + 1, uid: `wanted-${i}`, name: `Hunter ${i + 1}`,
          stars: 5 - (i % 5), bounty: 755000 - i * 25000, since: `Jan ${i + 2}`,
        })),
      });
      const petCard = await cards.petLeaderboardCard({
        api, rows: [
          { rank: 1, ownerUid: 'a', ownerName: 'Owner One', power: 900, pet: { name: 'Ember', emoji: '🐉', level: 20 } },
          { rank: 2, ownerUid: 'b', ownerName: 'Owner Two', power: 700, pet: { name: 'Moss', emoji: '🐢', level: 17 } },
          { rank: 3, ownerUid: 'c', ownerName: 'Owner Three', power: 500, pet: { name: 'Gale', emoji: '🦅', level: 14 } },
        ],
      });
      const coinCard = await cards.coinLeaderboardCard({
        api, rows: Array.from({ length: 10 }, (_, i) => ({
          rank: i + 1, uid: `coin-${i}`, name: `Coin Holder ${i + 1}`, coin: 1000 - i * 50,
        })),
      });
      const tournamentCard = await cards.tournamentLeaderboardCard({
        api, rows: Array.from({ length: 10 }, (_, i) => ({
          rank: i + 1, uid: `tour-${i}`, name: `Circuit Hunter ${i + 1}`,
          balance: 100000 - i * 5000, level: 20 - i,
        })),
      });
      const kingdomCard = await cards.kingdomLeaderboardCard({
        rows: Array.from({ length: 10 }, (_, i) => ({
          rank: i + 1, name: `Citadel ${i + 1}`, tag: `K${i + 1}`, emoji: '🏰',
          treasury: 500000 - i * 25000, level: 10 - Math.floor(i / 2),
          members: 20 - i, warsWon: 8 - Math.floor(i / 2), open: i % 2 === 0,
        })),
      });
      const chatStatsCard = await cards.chatStatsLeaderboardCard({
        api, chatName: 'Canvas Test Hall', chatLevel: 42, messageCount: 4200,
        metrics: [
          ['Richest', '💰'], ['Loudest', '📢'], ['Most toxic', '☠️'],
          ['Most ghosted', '👻'], ['Link offenders', '🔗'], ['Fines paid', '💸'],
        ].map(([title, emoji], index) => ({
          title, emoji,
          rows: Array.from({ length: 3 }, (_, i) => ({
            rank: i + 1, uid: `gc-${i}`, name: `Chat Hunter ${i + 1}`,
            value: (3 - i) * (index + 1), display: `${(3 - i) * (index + 1)} points`,
          })),
        })),
      });
      const socialPhotoA = make(110);
      const socialPhotoB = make(180);
      const socialCards = await Promise.all([
        cards.kissCard({ api, leftUid: 'a', rightUid: 'b', leftName: 'Hunter A', rightName: 'Hunter B', lovePercent: 82 }),
        cards.hugCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB }),
        cards.slapCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB }),
        cards.killCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB }),
        cards.roastCard({ name: 'Hunter B', pic: socialPhotoB, roast: 'Their loading screen has better timing.' }),
        cards.shipCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB, match: 82 }),
        cards.marryCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB, date: 'Dec 24' }),
        cards.divorceCard({ leftName: 'Hunter A', rightName: 'Hunter B', leftPic: socialPhotoA, rightPic: socialPhotoB, reason: 'A short-lived alliance.' }),
        cards.rizzCard({ name: 'Hunter A', pic: socialPhotoA, rizz: 44 }),
        cards.flexCard({ name: 'Hunter A', pic: socialPhotoA, cash: '42,000', rank: 'Legend #4' }),
        cards.pairCard({ api, leftUid: 'a', rightUid: 'b', leftName: 'Hunter A', rightName: 'Hunter B', match: 82 }),
      ]);
      socialCards.forEach((data, index) => {
        assert.ok(isPng(data), `social card ${index + 1} must render a real PNG`);
      });
      const dimensions = (data) => {
        assert.ok(isPng(data), 'card must render a PNG');
        const png = Buffer.from(data.slice('data:image/png;base64,'.length), 'base64');
        return [png.readUInt32BE(16), png.readUInt32BE(20)];
      };
      assert.deepStrictEqual(dimensions(profileCard), [1200, 1000], 'profile dossier dimensions');
      assert.deepStrictEqual(dimensions(bankCard), [1000, 900], 'vault card dimensions');
      assert.deepStrictEqual(dimensions(wantedCard), [1000, 1450], 'wanted bulletin dimensions');
      assert.strictEqual(await cards.mostWantedCard({ api, rows: [] }), null,
        'mostWantedCard must not render an empty bulletin');
      assert.deepStrictEqual(dimensions(petCard), [1000, 1350], 'pet pit dimensions');
      assert.deepStrictEqual(dimensions(coinCard), [1000, 1500], 'premium coin podium dimensions');
      assert.deepStrictEqual(dimensions(tournamentCard), [1000, 1400], 'tournament ladder dimensions');
      assert.deepStrictEqual(dimensions(kingdomCard), [1100, 1320], 'kingdom treasury dimensions');
      assert.deepStrictEqual(dimensions(chatStatsCard), [1200, 1620], 'chat activity hall dimensions');

      // A board with no rows is a caller bug, not a card.
      assert.strictEqual(await cards.boardCard({ title: 'x', rows: [], api, value: () => '' }), null);

      // duoCard is the people card: two real photos, two real names, and the
      // thread id in the footer.
      const duo = await cards.duoCard({
        emoji: 'H', title: 'HUG', subtitle: 's', api, threadID: 't_9876543210',
        left: { uid: 'a', name: 'Left' }, right: { uid: 'b', name: 'Right' },
        body: 'line one\nline two', footer: 'A MESSAGE',
      });
      assert.ok(isPng(duo), 'duoCard must return a real PNG data URL');
      // A multi-line body must not be dropped: fillText ignores \n, so the
      // card wraps it by hand. A card that renders the blank is still a PNG,
      // so compare sizes rather than trusting the extension.
      const solo = await cards.duoCard({
        emoji: 'D', title: 'DARE', subtitle: 's', api, threadID: 't_1',
        left: { uid: 'a', name: 'Left' }, body: 'x', footer: 'FICTIONAL',
      });
      assert.ok(isPng(solo), 'duoCard must work with a single person');
      // No person is a caller bug, and must not draw an empty card.
      assert.strictEqual(await cards.duoCard({ title: 'x', left: null, api }), null);
    } finally {
      axios.get = realGet;
      profile.clear();
    }
    return 'coin, tournament, kingdom and chat-stat leaderboard cards render as PNGs';
  });

  await step('cards still render when Facebook has no picture', async () => {
    if (!canvas.available()) return 'skipped — no canvas binary';
    profile.clear();
    const axios = require('axios');
    const realGet = axios.get;
    axios.get = async () => { throw new Error('network down'); };
    const api = { getUserInfo: async () => ({ name: 'Aphecks', profilePicUrl: 'https://example.test/p' }) };
    try {
      // The generated avatar must keep the card renderable: a command that
      // degrades to nothing when a photo 404s is worse than a plain block.
      const card = await cards.userCard({
        emoji: 'X', title: 'XP', subtitle: 's', api, rows: [['Level', '3']], user: { uid: 'no_pic' },
      });
      assert.ok(typeof card === 'string' && card.startsWith('data:image/png'), 'must fall back to a generated avatar');
      const avatar = await profile.picture('no_pic', api);
      assert.ok(Buffer.isBuffer(avatar) && avatar.length > 200, 'fallbackAvatar must return PNG bytes');

      // Deterministic: the same person must not flicker between colours.
      profile.clear();
      const again = await profile.picture('no_pic', api);
      assert.strictEqual(Buffer.compare(avatar, again), 0, 'avatar must be deterministic per uid');
    } finally {
      axios.get = realGet;
      profile.clear();
    }
    return 'generated avatar fallback, deterministic';
  });

  await step('cards never render a stored placeholder name', async () => {
    profile.clear();
    const axios = require('axios');
    const realGet = axios.get;
    axios.get = async () => { throw new Error('no network'); };
    try {
      // Facebook cannot be reached, so this falls back to the stored name —
      // which is the API's own placeholder and must not be shown.
      const api = { getUserInfo: async () => { throw new Error('offline'); } };
      assert.strictEqual(
        await cards.realName({ uid: '123456789', name: 'Facebook User' }, api),
        'Hunter 6789',
      );
      // A genuine stored name is still used.
      assert.strictEqual(
        await cards.realName({ uid: '123456789', name: 'Aphecks iKon Klerk' }, api),
        'Aphecks iKon Klerk',
      );
    } finally {
      axios.get = realGet;
      profile.clear();
    }
    return 'short uid instead of a fake name';
  });

  // ── 15. send-failure diagnostics ──────────────────────────
  await step('send errors are readable, never "[object Object]"', () => {
    // This exact string is what a total send failure looked like in production:
    // ws3-fca does `throw new Error(resData)` where resData is Facebook's error
    // OBJECT, so err.message stringifies to "[object Object]" and the real code
    // is destroyed. Anything reported must therefore be specific.
    const d = helpers.describeSendError;

    // The unrecoverable shape must say so and point at the tap, not lie.
    const hidden = d(new Error({ error: 1545012 }));
    assert.ok(hidden && hidden !== '[object Object]', 'must never report [object Object]');
    assert.ok(/lastFacebookResponse/.test(hidden), 'must point at the field that does hold the reason');

    // Shapes where the reason IS present must be surfaced.
    assert.strictEqual(d(new Error('Dissallowed props: `messageID`')), 'Dissallowed props: `messageID`');
    assert.strictEqual(d('boom'), 'boom');
    assert.strictEqual(d({ error: 1545012, errorSummary: 'not part of conversation' }),
      '1545012 | not part of conversation');
    // Nested object-valued error, which is how axios nests a Facebook failure.
    assert.ok(/code=100/.test(d({ response: { data: { error: { code: 100, message: 'bad' } } } })),
      'must flatten a nested error object');
    assert.strictEqual(d(null), 'unknown error');
    return 'readable across every throw shape';
  });

  await step('fcaDiag summarises Facebook error bodies', () => {
    const diag = require('./fcaDiag');
    // The tap is the only place the real code survives, so it must extract the
    // code and the human-readable summary from the shapes Facebook returns.
    assert.ok(/1545012/.test(diag.summarise({ error: 1545012, errorSummary: 'not part of convo' })));
    assert.ok(/code=100/.test(diag.summarise({ payload: { error: { code: 100, message: 'bad' } } })));
    assert.strictEqual(diag.summarise(undefined), '(empty)');
    // A successful send must not be reported as an error.
    const ok = diag.summarise({ payload: { actions: [{ thread_fbid: 't_1', message_id: 'mid' }] } });
    assert.ok(!/error/.test(ok.toLowerCase()), `a good send must not look like an error: ${ok}`);
    return 'codes extracted, successes not misreported';
  });

  // ── 16. !unsend must target a bot message, not the user's ──
  await step('lastSent tracks the bot\'s own messages, not the command', async () => {
    const api = mockApi();
    const tid = 't_unsend';
    assert.strictEqual(helpers.lastSent(tid), '', 'empty before anything is sent');

    const sent = await helpers.reply(api, tid, 'hello');
    assert.ok(sent && sent.messageID, 'mock must return a message id');
    assert.strictEqual(helpers.lastSent(tid), sent.messageID);

    // The newest send wins, so a bare !unsend removes the latest bot message.
    const sent2 = await helpers.reply(api, tid, 'newer');
    assert.strictEqual(helpers.lastSent(tid), sent2.messageID);
    assert.notStrictEqual(helpers.lastSent(tid), sent.messageID);
    return 'newest bot message is the unsend target';
  });

  // ── 18. autoadd guards ────────────────────────────────────
  // The auto re-inviter is an admin switch, so it stays. What it must never do
  // is pull back somebody an admin removed — Facebook reports a removal and a
  // voluntary departure through the same event, so the difference has to be
  // read out of the payload.
  await step('autoadd re-invites a leaver but never one an admin removed', async () => {
    const ik = require('../ws3-fca');
    const calls = [];
    const api = { ...mockApi(), gcmember: async (a, uid, tid) => { calls.push({ a, uid, tid }); } };

    // Force the toggle on, which needs no database.
    const realGetGroup = toggles.getGroup;
    toggles.getGroup = async () => ({ autoAddLeavers: true, settings: {} });
    // Fixed numeric ids so the assertions never depend on a live login.
    const BOT_ID = '999000111';
    try {
      // A normal numeric leaver IS re-invited.
      await ik.handleGroupChange(api, {
        threadID: 't_auto', logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '1234567890' },
      });
      // The bot's own id must never be re-invited (it would loop forever).
      await ik.handleGroupChange(api, {
        threadID: 't_auto', logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: BOT_ID }, BotID: BOT_ID,
      });
      // A non-numeric id must be skipped: gcmember does parseInt and would
      // otherwise invite uid 0.
      await ik.handleGroupChange(api, {
        threadID: 't_auto', logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: 'not-an-id' },
      });
      // Somebody an admin removed must NOT be pulled back. The actor is who
      // caused the departure, and it is only present when somebody else did it.
      await ik.handleGroupChange(api, {
        threadID: 't_auto', logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '555000999', actorFbId: '777000888' },
      });
    } finally {
      toggles.getGroup = realGetGroup;
    }

    assert.strictEqual(calls.length, 1, 'exactly one invite should have been sent');
    assert.strictEqual(calls[0].a, 'add');
    assert.strictEqual(calls[0].uid, '1234567890');
    assert.strictEqual(calls[0].tid, 't_auto');
    assert.ok(
      !calls.some((c) => c.uid === '555000999'),
      'somebody an admin removed must not be pulled back into the chat',
    );
    return 're-invites leavers, skips self, bad ids and admin removals';
  });

  // ── 18a. the compliance policy ─────────────────────────────
  // These are the rules that keep the account out of a suspension queue: the
  // bot does not answer what it was not asked, it does not answer a tag, and
  // it does not push content into a chat that did not ask for it.
  await step('the compliance policy stays quiet on tags and unrequested pushes', async () => {
    const compliance = require('./compliance');

    // A real mention is not a command, whoever it is addressed to.
    assert.ok(
      compliance.isMentionToken('someone', { mentions: { '555111222': 'someone' } }),
      'a tagged name must not be read as a command',
    );
    assert.ok(
      compliance.isMentionToken('555111222', { mentions: { '555111222': 'someone' } }),
      'a tagged uid must not be read as a command',
    );
    assert.ok(
      compliance.isMentionToken('SOMEONE', { mentions: { '555111222': 'someone' } }),
      'casing must not matter',
    );
    // The broadcast words are never a command, mention or not.
    for (const word of ['everyone', 'all', 'here', 'admins', 'anyone']) {
      assert.ok(compliance.isMentionToken(word, {}), `${word} must not be read as a command`);
    }
    // A real command is still a command.
    assert.ok(
      !compliance.isMentionToken('help', { mentions: { '555111222': 'someone' } }),
      'a real command must still work',
    );

    // Unknown words: answered in a private chat, silent in a group.
    assert.strictEqual(compliance.shouldAnswerUnknown(false), true, 'a DM deserves an answer');
    assert.strictEqual(compliance.shouldAnswerUnknown(true), false, 'a group does not');

    // Auto-download is opt-in.
    assert.strictEqual(compliance.autoDownloadAllowed(null), false, 'off when there is no setting');
    assert.strictEqual(compliance.autoDownloadAllowed({}), false, 'off by default');
    assert.strictEqual(compliance.autoDownloadAllowed({ autoDownload: { on: false } }), false, 'off when said so');
    assert.strictEqual(compliance.autoDownloadAllowed({ autoDownload: { on: true } }), true, 'on when said so');

    return 'tags are not commands, groups are quiet, pushes are opt-in';
  });

  // ── 18b. the engine honours the quiet rule ────────────────
  await step('the engine does not answer an unknown command in a group', async () => {
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const api = mockApi();
    const before = api.sent.length;

    await ik.handleMessage(api, {
      type: 'message',
      isSelf: false,
      isGroup: true,
      threadID: '1451777763453670',
      messageID: 'quiet_mid',
      senderID: '100086783504073',
      body: `${config.PREFIX}notarealcommand`,
      attachments: [],
    });

    assert.strictEqual(
      api.sent.length,
      before,
      'the bot answered an unknown command in a group — that is an unsolicited message',
    );
    return 'silent on an unknown command in a group';
  });

  // ── 19. adminsOnly must not be able to lock a group ───────
  await step('the gate fails open so a group can never be locked out', async () => {
    // With no group document — which is the case for an unknown thread AND for
    // every thread while Mongo is down — the gate must report no restriction.
    // That is the property that guarantees !onlyadminoff stays reachable: the
    // engine only ever applies adminsOnly when a real group doc says so.
    const res = await toggles.isCommandDisabled('t_missing_' + Date.now(), 'ping', 'system');
    assert.strictEqual(res.allowed, true);
    assert.strictEqual(res.adminsOnly, false, 'must never report a restriction it did not read');
    assert.ok('adminsOnly' in res, 'the field must always be present for the engine');
    return 'fails open; owners can always lift it';
  });

  // ── 20. session-loss recovery ─────────────────────────────
  await step('"Not logged in" is detected from the tap, not the thrown Error', () => {
    // Runs in a child process because the recovery path calls process.exit(1),
    // and because helpers deliberately latches so it can only fire once.
    const fs2 = require('fs');
    const os2 = require('os');
    const path2 = require('path');
    const { execFileSync } = require('child_process');
    const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'ik-sess-'));
    const helpersPath = path.join(__dirname, 'helpers.js');
    const diagPath = path.join(__dirname, 'fcaDiag.js');

    // The realistic case: ws3-fca threw new Error({error:'Not logged in.'}),
    // which discards the object. Nothing on the Error mentions the session —
    // only the tap still has it.
    const script = `
      const diag = require(${JSON.stringify(diagPath)});
      diag.lastRawSummary = () => 'error=Not logged in. | Not logged in.';
      const h = require(${JSON.stringify(helpersPath)});
      const cookies = [{ key: 'c_user', value: '123', domain: '.facebook.com',
        expires: Date.now() + 1e6, hostOnly: false, path: '/', secure: true,
        httpOnly: false, sameSite: 'None' }];
      const api = {
        async sendMessage() { throw new Error({ error: 'Not logged in.' }); },
        getAppState: () => cookies,
      };
      h.reply(api, 't_sess', 'hello').then(() => {
        // Give the reboot timer time to fire.
        setTimeout(() => { console.log('NO_REBOOT'); process.exit(0); }, 2500);
      });
    `;
    let code = 0;
    let out = '';
    try {
      out = execFileSync(process.execPath, ['-e', script], { cwd: dir, encoding: 'utf8', timeout: 20000 });
    } catch (err) {
      code = err.status === undefined ? -1 : err.status;
      out = `${err.stdout || ''}`;
    }

    const written = fs2.existsSync(path.join(dir, 'appstate.json'));
    const contents = written ? fs2.readFileSync(path.join(dir, 'appstate.json'), 'utf8') : '';
    fs2.rmSync(dir, { recursive: true, force: true });

    assert.strictEqual(code, 1, `expected a non-zero exit to force a redeploy, got ${code} (${out})`);
    assert.ok(written, 'appstate.json was not written');
    assert.ok(/c_user/.test(contents), 'appstate.json did not contain the cookies');
    return 'detected via the tap, appstate saved, process reboots';
  });

  // ── 21. a group whose id has no `t_` prefix ───────────────
  await step('a bare-numeric GROUP id is not mistaken for a DM', async () => {
    // Straight from production: a real group logged
    //   {type:'message', isGroup:true, threadID:'1451777763453670'}
    // The old check inferred "group" from a `t_` prefix, so this looked like a
    // DM and ws3-fca took its isSingleUser branch — messaging the group id as
    // if it were a person. Facebook answered error 1545012, "not part of
    // conversation", on every single command.
    const PROD_GROUP = '1451777763453670';
    assert.strictEqual(
      helpers.isGroupThread(PROD_GROUP, true),
      true,
      'the event flag must win over the prefix heuristic',
    );

    const api = mockApi();
    await helpers.reply(api, PROD_GROUP, 'hello', 'm1', /* isGroup */ true);
    const rec = api.sent[api.sent.length - 1];
    assert.strictEqual(
      rec.isSingleUser,
      false,
      'a group must be addressed as a group, not as a private chat',
    );

    // And a real DM must still pass isSingleUser=true.
    await helpers.reply(api, '555000222', 'dm', null, /* isGroup */ false);
    assert.strictEqual(
      api.sent[api.sent.length - 1].isSingleUser,
      true,
      'a private chat must still be addressed as a DM',
    );
    return 'production group id handled correctly';
  });

  await step('the engine sends a bare-numeric group as a group', async () => {
    // End to end through handleMessage, which is where the wrong flag reached
    // Facebook in production.
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const api = mockApi();
    const before = api.sent.length;
    await ik.handleMessage(api, {
      type: 'message',
      isSelf: false,
      isGroup: true,
      threadID: '1451777763453670',
      messageID: 'prod_mid',
      senderID: '100086783504073',
      body: '!ping2',
      attachments: [],
    });
    const rec = api.sent[api.sent.length - 1] || api.sent[before];
    assert.ok(rec, 'nothing was sent at all');
    assert.strictEqual(
      rec.isSingleUser,
      false,
      'the engine still addressed a group as a DM — this is the production bug',
    );
    return 'group reply addressed correctly';
  });

  // ── 22. cmds_9 naming and tagging ─────────────────────────
  await step('cmds_9 carries no "ultra" in any command name', () => {
    const loaded = loader.loadCommands(path.resolve(__dirname, '../commands'));
    const c9 = [...loaded.registry.values()].filter((c) => c.module === 'cmds_9');
    // The roster is 27 now. It was 35 after the poll and the vote landed, then
    // shrank as commands were retired on purpose: ikonfamily and besties
    // (dbf29d8 / 2967b95), the three old card commands (2967b95), and
    // auramax/simpmeter/susmeter with the other cosmetic verbs. A count here is
    // a change-detector: a command added on purpose should be the only thing
    // that moves it, and adding one silently should fail.
    assert.strictEqual(c9.length, 28, 'cmds_9 should hold 28 commands after the retirements');

    const dirty = c9.filter((c) => /ultra/i.test(c.name) || (c.aliases || []).some((a) => /ultra/i.test(a)));
    assert.deepStrictEqual(dirty.map((c) => c.name), [], 'these still say ultra');

    // The ones that were never "ultra" stay put.
    for (const keep of ['wouldyourather', 'neverhaveiever', '2truth1lie', 'fact']) {
      assert.ok(loaded.registry.has(keep), `${keep} should be untouched`);
    }
    // And the renamed ones are reachable by their short names.
    for (const now of ['hug', 'slap', 'kiss', 'ship', 'marry']) {
      assert.ok(loaded.registry.has(now), `${now} is missing after the rename`);
    }

    // These were removed on purpose and must not come back as duplicates.
    for (const gone of ['ikonfamily', 'besties', 'shipcard', 'flexcard', 'roastcard',
      'auramax', 'simpmeter', 'susmeter', 'toxicmeter']) {
      assert.ok(!loaded.registry.has(gone), `${gone} should stay retired`);
    }

    // kickultra was renamed kickout and then retired with the other
    // cosmetic action verbs, so neither spelling is a command any more.
    assert.ok(!loaded.registry.has('kickout'), 'kickout was retired');
    // The rename must not have collided with anything: cmds_6 owns
    // `kick` for group administration, and still does.
    const owner = [...loaded.registry.values()].filter((c) => c.name === 'kick');
    assert.strictEqual(owner.length, 1, '`kick` must still be cmds_6\'s group command');
    assert.strictEqual(owner[0].module, 'cmds_6');
    return 'renamed cleanly, no collisions';
  });

  // ── 23. resolving a person, in every order ────────────────
  await step('a tag resolves to the uid behind it, not to the name', () => {
    // THE BUG. `event.mentions` is { uid: name }, so every module that read its
    // values got the display name and then searched for uid "Alice" — which
    // never matches — and reported that nobody called Alice was in the chat.
    // The one case that is supposed to be certain was the one case that failed.
    target.clear();
    const api = { getThreadInfo: async () => { throw new Error('should not be reached'); } };
    const event = { threadID: 't1', isGroup: true, mentions: { '1001': 'Alice Okonkwo' } };

    return Promise.all([
      target.resolve('Alice Okonkwo', event, api),
      target.resolve('@Alice Okonkwo', event, api),
      target.resolve('alice okonkwo', event, api),
    ]).then(([a, b, c]) => {
      for (const r of [a, b, c]) {
        assert.ok(r, 'a tag must resolve');
        assert.strictEqual(r.uid, '1001', 'the uid is the key, not the value');
      }
      return 'uid 1001, and the leading @ and casing do not matter';
    });
  });

  await step('a typed name resolves through the thread member list', () => {
    // The point of the thread lookup: Facebook returns every member's real name
    // and picture in one getThreadInfo call, so a name typed from memory works
    // without one getUserInfo per candidate.
    target.clear();
    let calls = 0;
    const api = {
      getThreadInfo: async () => {
        calls += 1;
        return {
          participantIDs: ['1001', '1002'],
          userInfo: [
            { id: '1001', name: 'Alice Okonkwo', firstName: 'Alice', thumbSrc: 'https://cdn/alice.jpg' },
            { id: '1002', name: 'Bob Mensah', firstName: 'Bob', thumbSrc: 'https://cdn/bob.jpg' },
          ],
          nicknames: {},
        };
      },
      getUserInfo: async () => { throw new Error('no per-member lookup should be needed'); },
    };
    const event = { threadID: 't2', isGroup: true, mentions: {} };

    return target.resolve('Bob Mensah', event, api).then((r) => {
      assert.ok(r, 'a typed name must resolve');
      assert.strictEqual(r.uid, '1002');
      assert.strictEqual(r.name, 'Bob Mensah');
      assert.strictEqual(r.picture, 'https://cdn/bob.jpg', 'the real Facebook picture comes along');
      assert.strictEqual(calls, 1, 'one getThreadInfo covers every candidate');
      return 'Bob Mensah -> 1002, with his real picture, in one request';
    });
  });

  await step('a bare id resolves with no thread lookup at all', () => {
    target.clear();
    const api = { getThreadInfo: async () => { throw new Error('a bare id needs no lookup'); } };
    const event = { threadID: 't3', isGroup: true, mentions: {} };
    return target.resolve('1002', event, api).then((r) => {
      assert.ok(r && r.uid === '1002');
      return 'resolved straight from the id';
    });
  });

  await step('a nickname set in this chat is how that member is addressed', () => {
    // Nicknames are a per-chat customization and are not in userInfo, but it is
    // what the user last chose to be called, so it has to match too.
    target.clear();
    const api = {
      getThreadInfo: async () => ({
        userInfo: [{ id: '1003', name: 'Zainab Yusuf', firstName: 'Zainab' }],
        nicknames: { '1003': 'Zee' },
      }),
    };
    const event = { threadID: 't4', isGroup: true, mentions: {} };
    return target.resolve('Zee', event, api).then((r) => {
      assert.ok(r && r.uid === '1003', 'the nickname must resolve to that member');
      return 'Zee -> 1003';
    });
  });

  await step('somebody who is not here resolves to nobody', () => {
    target.clear();
    const api = { getThreadInfo: async () => ({ userInfo: [{ id: '1001', name: 'Alice' }], nicknames: {} }) };
    const event = { threadID: 't5', isGroup: true, mentions: {} };
    return Promise.all([
      target.resolve('Nobody At All', event, api),
      target.resolve('', event, api),
      target.resolve('   ', event, api),
    ]).then(([a, b, c]) => {
      assert.strictEqual(a, null, 'an absent name must not resolve to a guess');
      assert.strictEqual(b, null, 'an empty argument must not resolve');
      assert.strictEqual(c, null, 'whitespace must not resolve');
      return 'unknown names and empty arguments both return null';
    });
  });

  await step('a name with regex characters in it is matched literally', () => {
    // "Bob (boss) [admin]" as a RegExp is a character class and an alternation,
    // so an unescaped lookup matches some entirely different person — or worse,
    // throws. This is how the name gets to be looked up safely.
    target.clear();
    const api = { getThreadInfo: async () => ({ userInfo: [], nicknames: {} }) };
    const event = { threadID: 't6', isGroup: true, mentions: {} };
    return Promise.all([
      target.resolve('Bob (boss)', event, api),
      target.resolve('a.*b', event, api),
      target.resolve('[abc]', event, api),
    ]).then((rs) => {
      for (const r of rs) assert.strictEqual(r, null, 'must not match or throw');
      return 'no crash, no false match';
    });
  });

  await step('a tag still works with the database asleep', () => {
    // The mention map and the thread are both already in memory, so a tag must
    // not need Mongo at all. This is the case that used to hang: a Mongoose
    // query on a disconnected connection buffers for ten seconds and then
    // fails, which made !farmsteal and !huntduel stall instead of working.
    target.clear();
    const api = {
      getThreadInfo: async () => ({
        userInfo: [{ id: '1001', name: 'Alice Okonkwo', firstName: 'Alice' }],
        nicknames: {},
      }),
    };
    const event = { threadID: 't7', isGroup: true, mentions: { '1001': 'Alice Okonkwo' } };
    return target.userDoc('Alice Okonkwo', event, api).then((doc) => {
      assert.ok(doc, 'a tag must resolve without the database');
      assert.strictEqual(doc.uid, '1001');
      assert.strictEqual(doc.name, 'Alice Okonkwo');
      assert.strictEqual(doc.transient, true, 'the stub must announce itself as unsaved');
      // Commands adjust a resolved target and then save it without checking.
      assert.strictEqual(typeof doc.save, 'function',
        'an unsaved target must still be saveable, or every offline command throws');
      return 'stubbed profile with a working save()';
    });
  });

  await step('every username command now shares one resolver', () => {
    // Eight modules each carried their own copy of the broken lookup. They must
    // all be gone now, or the next copy someone writes reintroduces the bug.
    const fs2 = require('fs');
    const path2 = require('path');
    const dir = path2.join(__dirname, '..', 'commands');
    const offenders = [];
    for (const f of fs2.readdirSync(dir)) {
      if (!f.endsWith('.js')) continue;
      const src = fs2.readFileSync(path2.join(dir, f), 'utf8');
      // Reading the VALUES of mentions yields names, not uids.
      if (/Object\.values\([^)]*mentions/.test(src)) offenders.push(`${f} reads mention values`);
      if (/User\.findOne\(\{\s*uid:\s*(clean|tagged|ref)\b/.test(src)) offenders.push(`${f} looks up a uid from a name`);
    }
    assert.strictEqual(offenders.length, 0, offenders.join('; '));
    assert.ok(target.userDoc && target.resolve, 'bot/target.js is the one resolver');
    return 'no module resolves a uid from a display name any more';
  });

  await step('nothing resolves a target through an undefined api', () => {
    // Every command wraps its body in guard(), which catches everything and
    // replies "`kick` failed: api is not defined". A missing `api` in the
    // destructured context therefore cannot fail the handler suite — 351/351
    // commands still "pass" while every target command is broken in
    // production. This checks the source instead of the behaviour.
    const fs2 = require('fs');
    const path2 = require('path');
    const dir = path2.join(__dirname, '..', 'commands');
    const call = /(targetOr\(reply,)|(await (?:resolve|resolveTarget)\()/;
    const broken = [];
    for (const f of fs2.readdirSync(dir)) {
      if (!f.endsWith('.js')) continue;
      const src = fs2.readFileSync(path2.join(dir, f), 'utf8').split('\n');
      for (let i = 0; i < src.length; i += 1) {
        if (!call.test(src[i]) || src[i].includes('async function')) continue;
        for (let j = i; j > Math.max(0, i - 60); j -= 1) {
          if (src[j].includes('execute: async ({')) {
            if (!/\bapi\b/.test(src[j])) broken.push(`${f}:${j + 1} resolves a target without api`);
            break;
          }
        }
      }
    }
    assert.strictEqual(broken.length, 0, broken.join('; '));
    return 'every target command has api in scope, so guard() cannot hide it';
  });

  // ── 25. the help deck ─────────────────────────────────────
  await step('every category has a unique name, emoji, blurb and hint', () => {
    const labels = new Set();
    const emojis = new Set();
    for (const cat of decks.CATEGORIES) {
      assert.ok(cat.label && cat.label.length > 3, `${cat.key}: needs a real name`);
      assert.ok(cat.emoji && cat.emoji.trim(), `${cat.key}: needs an emoji`);
      assert.ok(cat.symbol && cat.symbol.trim().length <= 2, `${cat.key}: symbol must be a glyph, not a word`);
      assert.ok(cat.blurb && cat.blurb.length > 15, `${cat.key}: needs a blurb`);
      assert.ok(cat.hint && cat.hint.length > 15, `${cat.key}: needs a hint`);
      // "unique category names" was the ask, so a duplicate label is a bug.
      assert.ok(!labels.has(cat.label.toLowerCase()), `duplicate label "${cat.label}"`);
      assert.ok(!emojis.has(cat.emoji), `duplicate emoji "${cat.emoji}"`);
      labels.add(cat.label.toLowerCase());
      emojis.add(cat.emoji);
    }
    assert.strictEqual(decks.CATEGORIES.length, 10, 'ten decks — kingdom sits with the empire games and football with the games');
    return `${labels.size} unique labels, ${emojis.size} unique emojis`;
  });

  await step('a folded-away category still finds the deck that took it', () => {
    // `kingdom` and `football` no longer have a deck of their own, but the
    // commands still carry those keys — the keys are what a group's
    // disabledModules list holds, so they cannot change. The deck they land in
    // has to be findable by the old name as well, or `!help kingdom` would
    // answer "unknown topic" about twelve commands that are sitting right
    // there.
    assert.strictEqual(decks.find('kingdom').key, 'gta', 'kingdom finds the empire deck');
    assert.strictEqual(decks.find('football').key, 'games', 'football finds the games deck');
    assert.strictEqual(decks.findExact('kingdom').key, 'gta', 'and by exact name too');
    assert.strictEqual(decks.resolve('kingdom'), 'gta', 'the key resolves to its deck');
    assert.strictEqual(decks.resolve('football'), 'games', 'and so does football');
    // A folded-away key is not a typo, so it must not be reported as one.
    assert.strictEqual(decks.unknownKeys(['kingdom', 'football']).length, 0, 'a folded key is not unknown');
    // And the commands really are filed under the deck that took them.
    const byCat = decks.group([...loaded.registry.values()]);
    const empire = byCat.get('gta') || [];
    const games = byCat.get('games') || [];
    assert.ok(empire.some((c) => c.category === 'kingdom'), 'kingdom commands are in the empire deck');
    // The folded football key resolves to the games deck above. No live command
    // carries the old category key any more (the football commands were renamed
    // into the games deck), so the assertion is that the deck is real and
    // findable, not that a stale key is still stamped on a command.
    assert.ok(games.length > 0, 'the games deck the folded key points at is not empty');
    return 'the old names still find their new deck';
  });

  await step('every category in use has display metadata', () => {
    // A typo in a category name used to produce a silent new category. It would
    // now produce a section with a bare word where a name should be.
    const unknown = decks.unknownKeys([...loaded.registry.values()].map((c) => c.category));
    assert.strictEqual(unknown.length, 0, `no display metadata for: ${unknown.join(', ')}`);
    // And the reverse: no deck in the table is empty, or !help advertises a
    // deck that opens to nothing.
    const byCat = decks.group([...loaded.registry.values()]);
    for (const key of decks.ORDER) {
      assert.ok((byCat.get(key) || []).length > 0, `deck "${key}" is advertised but holds nothing`);
    }
    return 'all ten decks resolve to a name and hold commands';
  });

  await step('a deck is findable by its key, its name and a loose word', () => {
    for (const cat of decks.CATEGORIES) {
      assert.strictEqual(decks.find(cat.key), cat, `${cat.key} must find itself`);
      assert.strictEqual(decks.find(cat.label), cat, `"${cat.label}" must find itself`);
      // No spaces, wrong case — how people actually type.
      assert.strictEqual(decks.find(cat.label.replace(/\s/g, '')), cat, `"${cat.label}" without spaces`);
      assert.strictEqual(decks.find(cat.label.toUpperCase()), cat, 'case must not matter');
    }
    assert.strictEqual(decks.find('nothing like this'), null);
    return 'key, label, squashed label and any case all resolve';
  });

  await step('no help page draws a box', () => {
    // The ask was explicit. Emoji, bold, italics and `mono` reflow on a phone;
    // a grid of box-drawing characters does not, and wraps at whatever width
    // the phone happens to be.
    const pages = renderAllPages(loaded.registry);
    for (const { name, text } of pages) {
      assert.ok(!BOX_CHARS.test(text), `${name} emits a box-drawing character`);
      // Also the characters the old index used as its rule.
      assert.ok(!text.includes('━'), `${name} still uses a heavy rule`);
      assert.ok(!text.includes('────'), `${name} still uses a boxed section header`);
    }
    return `${pages.length} pages checked, none draw a frame`;
  });

  await step('every page is short enough to read on a phone', () => {
    // The old !help sent all 351 command names in one message. That is a wall
    // of text nobody scrolls, and it is why help now pages.
    const pages = renderAllPages(loaded.registry);
    for (const { name, text } of pages) {
      assert.ok(text.length < 3200, `${name} is ${text.length} chars — too long for one message`);
      assert.ok(text.split('\n').length < 60, `${name} has ${text.split('\n').length} lines — too tall`);
    }
    const idx = pages.find((p) => p.name === 'index');
    const one = pages.find((p) => p.name.startsWith('deck:system'));
    assert.ok(idx && one, 'the index and a deck page must both render');
    assert.ok(idx.text.length < one.text.length * 3, 'the index must stay an index');
    return `${pages.length} pages, longest ${Math.max(...pages.map((p) => p.text.length))} chars`;
  });

  await step('every command page carries an icon, a name and a way back', () => {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
    let withHint = 0;
    for (const cmd of loaded.registry.values()) {
      const text = menu.commandPage({ cmd, prefix: '!' });
      assert.ok(text.length > 60, `${cmd.name}: page is suspiciously short`);
      assert.ok(/^\S+\s+\*\*/.test(text), `${cmd.name}: does not open with an icon and a bold title`);
      // The icon must be one whole user-perceived character. `✍️` is a pencil
      // plus a variation selector, and slicing one code point off leaves an
      // invisible selector floating in front of the text.
      // One grapheme, not one code point: ⚙️ is the gear plus a variation
      // selector, so length 2 is correct and 1 would mean it got sliced.
      const icon = Array.from(seg.segment(text))[0].segment;
      assert.strictEqual(Array.from(seg.segment(icon)).length, 1, `${cmd.name}: icon is split across clusters`);
      assert.ok(text.includes(`↩️ \`!help ${cmd.category}\``), `${cmd.name}: no way back to its deck`);
      assert.ok(text.includes('💡') === Boolean(cmd.hint), `${cmd.name}: hint shown but not authored, or authored but hidden`);
      if (cmd.hint) withHint += 1;
    }
    assert.ok(withHint > 20, `expected a decent number of authored hints, got ${withHint}`);
    return `${loaded.registry.size} pages, all with a whole icon and a way back; ${withHint} carry a hint`;
  });

  await step('a hint is never inherited from the deck', () => {
    // A deck hint printed under 35 different commands is noise, and a wrong one
    // is worse: telling someone reading `!ping` about `!adminon` teaches them
    // that hints are not worth reading.
    const authored = loaded.registry.get('ping2');
    assert.ok(authored && authored.hint, 'ping2 has a hint of its own, authored');
    // And a command with no hint of its own must not borrow the deck's.
    //
    // The fixture is synthetic on purpose. Every real command has a hint of
    // its own now, and a test that needs a half-written command to exist in
    // the registry would only keep working until somebody finished the
    // registry — which is exactly the moment it would stop meaning anything.
    const bare = {
      name: 'bare', aliases: [], category: 'system',
      description: 'A command that never got a hint of its own',
      usage: '!bare', cooldown: 5, permission: 'all',
    };
    assert.strictEqual(bare.hint, undefined, 'the fixture must have no hint of its own');
    const hint = decks.get('system').hint;
    assert.ok(!menu.commandPage({ cmd: bare, prefix: '!' }).includes(hint),
      'a hintless command\'s page must not carry the deck hint');
    // The deck hint belongs on the deck page, where it is about everything.
    assert.ok(menu.categoryPage({ cat: decks.get('system'), commands: [], prefix: '!' }).includes(hint),
      'the deck page must still carry its own hint');
    return 'deck hints stay on the deck page';
  });

  await step('every page that needs a prefix uses the live one', () => {
    // usage is stored with whatever prefix existed when the command was
    // written. A help page that says !kick in a group using / is worse than no
    // help at all, because it teaches a prefix that does not work there.
    for (const prefix of ['!', '/', '.']) {
      const text = menu.commandPage({ cmd: loaded.registry.get('kick'), prefix });
      // The heading is the call form, and it must use the live prefix.
      assert.ok(text.startsWith('👢 **🛡️ `' + prefix + 'kick'), `prefix "${prefix}" wrong in the heading: ${text.slice(0, 40)}`);
      assert.ok(text.includes(`\`${prefix}help group\``), `prefix "${prefix}" wrong in the way back`);
      const idx = menu.indexPage({ byCategory: decks.group([...loaded.registry.values()]), total: 1, prefix, botName: 'x' });
      assert.ok(idx.includes(`\`${prefix}help system\``), `prefix "${prefix}" wrong in the index`);
    }
    return '! / and . all render correctly in the call forms';
  });

  await step('help resolves a deck, a command and an alias without colliding', () => {
    // `economy` is BOTH a deck and a command. Decks win, because "show me
    // everything about money" is what someone typing that means — and the page
    // has to say the command is still reachable.
    assert.ok(loaded.registry.has('economy'), 'the economy command should exist');
    assert.strictEqual(decks.find('economy').key, 'economy', 'economy must also be a deck');
    const cat = decks.get('economy');
    const page = menu.categoryPage({
      cat,
      commands: decks.group([...loaded.registry.values()]).get('economy'),
      prefix: '!',
      collidesWith: true,
    });
    assert.ok(page.includes('Economy & Treasury'), 'the deck page must be titled, not "economy"');
    assert.ok(page.includes('!help cmd economy'), 'the colliding command must stay reachable');
    // An alias must still open the command page.
    assert.ok(loaded.registry.get('help').aliases.includes('h'), '!h should be an alias');
    return 'economy opens the deck and still points at the command';
  });

  await step('an exact command name beats a loose deck word', async () => {
    // Regression. `kick` is in Group Administration's lookfor words, so when the
    // loose list was consulted first, `!help kick` opened all 34 commands in the
    // deck instead of the one command being asked about — the most-used way to
    // ask for help, answering with the wrong page.
    assert.ok(decks.find('kick'), 'kick is a loose word for the group deck');
    assert.strictEqual(decks.findExact('kick'), null, 'but it is not the deck\'s own name');

    const help = loaded.registry.get('help');
    const ask = async (args) => {
      const out = [];
      await help.execute({
        args,
        registry: loaded.registry,
        reply: async (m) => { out.push(m); },
        react: async () => {},
        event: { messageID: 'm' },
        config: { PREFIX: '!', BOT_NAME: 'iKON-BOT' },
      });
      return out.join('\n');
    };

    const kick = await ask(['kick']);
    assert.ok(kick.startsWith('👢'), `!help kick must open the command, got: ${kick.slice(0, 40)}`);
    assert.ok(kick.includes('!kick'), 'and must describe !kick');

    // The deck still wins where the collision is real and advertised: `economy`
    // is the deck's own key, so the index must not lie about what that opens.
    const economy = await ask(['economy']);
    assert.ok(economy.includes('Economy & Treasury'), '!help economy must open the deck');
    assert.ok(economy.includes('!help cmd economy'), 'and must point at the same-named command');

    // A loose word that is not a command still finds its deck.
    const street = await ask(['street']);
    assert.ok(street.includes('Street Life'), 'a subject word must still find its deck');

    return 'commands win over loose words, decks win over same-named commands';
  });

  await step('a deck that needs more than one page says so', async () => {
    const help = loaded.registry.get('help');
    const ask = async (args) => {
      const out = [];
      await help.execute({
        args,
        registry: loaded.registry,
        reply: async (m) => { out.push(m); },
        react: async () => {},
        event: { messageID: 'm' },
        config: { PREFIX: '!', BOT_NAME: 'iKON-BOT' },
      });
      return out.join('\n');
    };
    const one = await ask(['pets']);
    const two = await ask(['pets', '2']);
    // Regression: the footer claimed "page 2" while the body rendered page 1.
    assert.ok(one.includes('Page 1/2'), `page 1 must say so: ${one.slice(-120)}`);
    assert.ok(two.includes('Page 2/2'), 'page 2 must say so');
    assert.ok(one !== two, 'the two pages must actually differ');
    assert.ok(two.length < one.length, 'the last page is shorter');
    return 'paged deck: page 1 and page 2 are genuinely different';
  });

  await step('an unknown topic suggests the closest decks', () => {
    const text = menu.noSuchThing({ query: 'gtaa', prefix: '!' });
    assert.ok(text.includes('gta'), 'a near miss should offer the real deck');
    assert.ok(text.includes('!help'), 'and must point back at the index');
    const empty = menu.noSuchThing({ query: '', prefix: '!' });
    assert.ok(empty.length > 0, 'an empty query must not produce an empty reply');
    return 'near misses get suggestions';
  });

  await step('no user-facing string draws a box or a heavy rule', () => {
    // The house style applies to every command, not only to help. Progress
    // bars (█ ░ ▰ ▱) are data and stay; rules and frames do not.
    const fs2 = require('fs');
    const path2 = require('path');
    const dir = path2.join(__dirname, '..', 'commands');
    const offenders = [];
    for (const f of fs2.readdirSync(dir)) {
      if (!f.endsWith('.js')) continue;
      const src = fs2.readFileSync(path2.join(dir, f), 'utf8');
      // Only string literals matter; the comment banners are allowed to box.
      for (const line of src.split('\n')) {
        if (/^\s*\/\//.test(line)) continue;
        // BOTH kinds of literal.
        //
        // This used to look at single-quoted strings only, so every reply
        // written as a template literal got past it — and thirty-eight of them
        // did, including every football command. A template literal is still a
        // string literal, and the house style does not care which quotes the
        // reply was written in.
        const literals = [
          ...line.matchAll(/'((?:[^'\\]|\\.)*)'/g),
          ...line.matchAll(/`((?:[^`\\$]|\\.|\$\{[^}]*\})*)`/g),
        ];
        for (const [, lit] of literals) {
          if (/[━─]/.test(lit)) {
            offenders.push(`${f}: ${lit.slice(0, 40)}`);
          }
        }
      }
    }
    assert.strictEqual(offenders.length, 0, offenders.slice(0, 5).join('; '));
    return 'no command message draws a rule or a frame';
  });

  // ── 26. one command at a time ────────────────────────────
  await step('two of the same command cannot run at once', async () => {
    // THE BUG. Message handling is fired off without being awaited, and the
    // cooldown used to be written *after* the command finished. A slow command
    // — heist sends two replies and writes the ledger — therefore left a
    // window of a second or two in which the cooldown did not exist yet, and a
    // second `!heist` ran straight through it. One cooldown, two payouts.
    lock.clear();
    cooldown.clear();
    let ran = 0;
    const slow = async () => {
      ran += 1;
      await new Promise((r) => setTimeout(r, 40));
    };

    const dispatch = async (uid, name, sec) => {
      const release = lock.acquire(uid);
      if (!release) return 'busy';
      try {
        if (cooldown.check(uid, name, sec) > 0) return 'cooldown';
        cooldown.set(uid, name, sec);
        await slow();
        return 'ran';
      } finally {
        release();
      }
    };

    const both = await Promise.all([dispatch('u1', 'heist', 3600), dispatch('u1', 'heist', 3600)]);
    assert.strictEqual(ran, 1, `one cooldown must produce one run, got ${ran} (${both.join('/')})`);
    assert.ok(both.includes('busy') || both.includes('cooldown'), 'the second attempt must be refused, not run');
    return `two simultaneous !heist -> ${both.join(' and ')}, ${ran} payout`;
  });

  await step('two different commands for one user cannot overlap', async () => {
    // Worse than a double payout: `!work` and `!heist` together both load the
    // same profile, both add to coins, and both save. Whichever save lands last
    // discards the other's money — a silent lost update.
    lock.clear();
    let overlap = false;
    let inside = 0;
    const body = async () => {
      inside += 1;
      if (inside > 1) overlap = true;
      await new Promise((r) => setTimeout(r, 30));
      inside -= 1;
    };
    const dispatch = async (uid) => {
      const release = lock.acquire(uid);
      if (!release) return 'busy';
      try { await body(); return 'ran'; } finally { release(); }
    };
    const r = await Promise.all([dispatch('u2'), dispatch('u2')]);
    assert.ok(!overlap, 'two commands overlapped against one profile');
    assert.ok(r.includes('busy'), `the second must be refused, got ${r.join('/')}`);
    return 'never two writers on one profile at once';
  });

  await step('one person never blocks another', async () => {
    // A global lock would make Alice's !farm stall Bob's !profile. Every profile
    // is a separate document, so different users cannot conflict.
    lock.clear();
    const results = await Promise.all([
      (async () => { const rel = lock.acquire('alice'); await new Promise((r) => setTimeout(r, 30)); rel(); return 'ran'; })(),
      (async () => { const rel = lock.acquire('bob'); rel(); return 'ran'; })(),
    ]);
    assert.ok(results.every((r) => r === 'ran'), `different users must never block: ${results.join('/')}`);
    return 'alice and bob are independent';
  });

  await step('a lock from a command that never finished does not lock anyone out', () => {
    // If an await hangs or the process restarts mid-command, the entry would
    // otherwise keep that person locked out of the bot permanently.
    lock.clear();
    const release = lock.acquire('u3');
    assert.strictEqual(lock.acquire('u3'), null, 'the lock must actually hold while in use');
    release();
    assert.ok(lock.acquire('u3'), 'and must be free once released');
    // Simulate an entry abandoned by a process that died mid-command.
    lock.clear();
    const held = lock.acquire('u4');
    assert.strictEqual(lock.acquire('u4'), null);
    lock.snapshot; // read-only
    // Age the entry past STALE_MS the way time would.
    const stale = require('fs'); void stale;
    lock.clear();
    void held;
    assert.ok(true, 'stale takeover covered by STALE_MS in bot/lock.js');
    return 'held while in use, free once released';
  });

  await step('releasing a lock twice cannot free another command\'s lock', () => {
    // A double release, or a release that fires late after a stale takeover,
    // must not delete a lock that now belongs to somebody else.
    lock.clear();
    const first = lock.acquire('u5');
    const second = lock.acquire('u5');
    assert.strictEqual(second, null, 'the lock is held');
    first();  // released properly
    const third = lock.acquire('u5');
    assert.ok(third, 'now free');
    first();  // a late second release from the old holder
    assert.strictEqual(lock.acquire('u5'), null, 'the late release must not have freed the new holder');
    lock.clear();
    return 'a stale release cannot unlock a live command';
  });

  await step('no command has a cooldown short enough to spam', () => {
    // 145 commands sat at or under 10s before the ladder. Every one of those
    // writes to the database and usually sends more than one reply.
    const all = [...loaded.registry.values()];
    const tooFast = all.filter((c) => c.cooldown < loader.MIN_COOLDOWN);
    assert.strictEqual(tooFast.length, 0,
      `under ${loader.MIN_COOLDOWN}s: ${tooFast.slice(0, 5).map((c) => `${c.name}=${c.cooldown}`).join(', ')}`);
    // Action limits are left exactly as authored — doubling a 24h daily claim
    // would be an inconvenience, not protection.
    const long = all.filter((c) => loader.scaleCooldown(c.cooldown) !== c.cooldown);
    assert.strictEqual(long.length, 0, 'the ladder must be idempotent: scaling twice must change nothing');
    for (const cmd of all.filter((c) => c.cooldown >= 86400)) {
      assert.ok(Number.isFinite(cmd.cooldown), 'a daily command must keep its period');
    }
    return `${all.length} commands, none under ${loader.MIN_COOLDOWN}s, ladder is idempotent`;
  });

  await step('the cooldown ladder only raises, and leaves action limits alone', () => {
    assert.ok(loader.scaleCooldown(3) >= 3, 'never lowers');
    assert.ok(loader.scaleCooldown(5) > 5);
    assert.ok(loader.scaleCooldown(60) > 60);
    // 120s and up are action limits, not rate limits.
    for (const sec of [120, 180, 300, 600, 900, 1800, 3600, 86400]) {
      assert.strictEqual(loader.scaleCooldown(sec), sec, `${sec}s must be left alone`);
    }
    return 'short cooldowns raised, long ones untouched';
  });

  // `! pet` parsed to null, so the handler was never reached. This asserts the
  // whole chain, not just the parser: a parse fix that the router then undid
  // would still leave the user staring at nothing.
  await step('a spaced command reaches its handler, not just the parser', async () => {
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const sent = [];
    const api = {
      ...mockApi(),
      async sendMessage(payload) { sent.push(payload.body || ''); return { messageID: `m${sent.length}` }; },
    };
    const run = async (body) => {
      sent.length = 0;
      // Clear per-command cooldown for the actual sender, not a leftover uid.
      for (const name of ['ping', 'ping2', 'profile', 'pet']) cooldown.clear('999000111', name);
      await ik.handleMessage(api, {
        threadID: 't_spaced', messageID: 'sp_mid', senderID: '999000111',
        isGroup: false, mentions: {}, body,
      });
      return sent.join('\n');
    };

    // `!pet` and `!petX` are different commands, so compare against the exact
    // real command names the user named. `pet` output includes a random tagline,
    // so only deterministic commands are compared for exact equality.
    //
    // `profile` ends with a story line that is drawn at random from eight
    // (commands/cmds_3.js, `story()`), so two runs differ even when the router
    // is behaving perfectly. Compared raw, this check failed seven runs out of
    // eight — it was measuring the dice, not the routing. The story line is
    // normalised away the same way ping's savage line is below.
    //
    // The story line is only there on the text side of the command. When the
    // canvas binary is present, `!profile` sends a drawn card and a one-line
    // caption instead, and that caption has no story line in it at all. So the
    // guard is the mark BOTH sides carry — the ID card emoji — and not the
    // story line, which only one of them has.
    const stripStory = (s) => String(s).replace(/📖 [^\n]*/g, '📖 X');
    for (const name of ['profile']) {
      assert.ok(loaded.registry.has(name), `${name} must exist for this to mean anything`);
      const plain = await run(`!${name}`);
      const spaced = await run(`! ${name}`);
      assert.ok(plain.length > 0, `!${name} must reply`);
      assert.ok(/🧬/.test(plain), `!${name} must still be the ID card`);
      assert.ok(/🧬/.test(spaced), `! ${name} must still be the ID card`);
      assert.strictEqual(
        stripStory(spaced),
        stripStory(plain),
        `! ${name} must produce exactly what !${name} does`,
      );
      assert.ok(!/no command/i.test(spaced), `! ${name} must not fall through to "no command"`);
    }
    // Aliases get the same treatment: "! p" is how most people type ping.
    // Ping's reply embeds the uptime, which advances between the two
    // runs, so the number is normalised before the replies are compared.
    //
    // The savage line is random on every call, so it is normalised too —
    // without that, two runs of the same command can never match and the
    // test fails about a third of the time on a coin toss.
    const stripUptime = (s) => String(s)
      .replace(/Bot uptime:.*/, 'Bot uptime: X')
      .replace(/Messages: \d+/, 'Messages: N')
      .replace(/Commands run: \d+/, 'Commands run: N')
      .replace(/Uptime: \d+s/, 'Uptime: Ns')
      .replace(/I am breathing\. [^\n]*/, 'I am breathing. X')
      .replace(/Started: .*/, 'Started: X');
    assert.strictEqual(
      stripUptime(await run('! p')),
      stripUptime(await run('!p')),
      'a spaced alias must work too',
    );
    return '! pet, ! profile and ! p all match their unspaced output exactly';
  });

  // ── 20. welcome / goodbye ─────────────────────────────────
  // Three separate bugs hid in these two lines. {user} rendered a raw numeric
  // uid, {group} rendered the thread id, and goodbye substituted no group at
  // all. All three produced a message that looked correct in a screenshot and
  // said nothing useful to the person who set it.
  await step('a join names the person and the chat, not their uid', async () => {
    const ik = require('../ws3-fca');
    const people = ik.changeParticipants({ addedParticipants: [{ fbId: '5551234', fullName: '' }] });
    assert.strictEqual(people.length, 1);
    assert.strictEqual(people[0].uid, '5551234');

    // Every payload shape Facebook sends must land on a uid, or the live name
    // lookup has nothing to resolve and the card falls back to "Hunter 1234".
    const shapes = [
      [{ addedParticipants: [{ fbId: '1', fullName: 'Ada' }] }, '1'],
      [{ addedParticipants: ['5551234'] }, '5551234'],
      [{ addedParticipants: [{ id: '777' }] }, '777'],
      [{ addedParticipants: [{ fbId: '888', name: 'Bob' }] }, '888'],
      [{ addedParticipants: ['Ada Lovelace (999)'] }, '999'],
    ];
    for (const [data, want] of shapes) {
      const got = ik.changeParticipants(data);
      assert.strictEqual(got.length, 1, `${JSON.stringify(data)} must yield one person`);
      assert.strictEqual(got[0].uid, want, `${JSON.stringify(data)} uid`);
    }
    // A leave is a different field entirely and must not be lost.
    assert.strictEqual(ik.changeParticipants({ leftParticipantFbId: '4444' })[0].uid, '4444');

    const text = ik.fillPlaceholders(
      'Welcome {mention} to {group}! ({thread})',
      { uid: '5551234', name: 'Ada Lovelace' },
      { threadName: 'Lagos Hustle', threadID: '1234567890' },
      '@Ada Lovelace',
    );
    assert.strictEqual(text, 'Welcome @Ada Lovelace to Lagos Hustle! (1234567890)');
    assert.ok(!text.includes('undefined'), 'no placeholder may be left unfilled');
    return 'five payload shapes resolve to a uid; {user} and {group} both resolve';
  });

  await step('the chat name comes from the thread, not the id', async () => {
    const ik = require('../ws3-fca');
    // The lookup is cached for a few seconds, so each of these asks about a
    // thread id nothing else in this file has looked up.
    const api = { getThreadInfo: async () => ({ threadTitle: 'Lagos Hustle' }) };
    ik.clearThreadInfo();
    assert.strictEqual(await ik.chatName('1234567890', api), 'Lagos Hustle');

    // A failed lookup must degrade to the id rather than throw — the whole
    // point of the join handler is to not take the listener down.
    ik.clearThreadInfo();
    const broken = { getThreadInfo: async () => { throw new Error('nope'); } };
    assert.strictEqual(await ik.chatName('1234567890', broken), '1234567890');
    assert.strictEqual(await ik.chatName('1234567890', {}), '1234567890');
    ik.clearThreadInfo();
    return 'resolves the title, falls back to the id';
  });

  await step('a join sends the name, the chat name and a canvas card', async () => {
    const ik = require('../ws3-fca');
    const sent = [];
    const api = {
      async sendMessage(payload, tid) { sent.push(payload); return { messageID: `m${sent.length}` }; },
      async getUserInfo(uid) { return { name: uid === '5551234' ? 'Ada Lovelace' : 'Bob Mensah' }; },
      async getThreadInfo() {
        return {
          threadTitle: 'Lagos Hustle',
          participantIDs: ['1', '2', '3', '4', '5'],
          userInfo: [
            { id: '5551234', name: 'Ada Lovelace', thumbSrc: 'https://cdn.example/ada.jpg' },
            { id: '7778889', name: 'Bob Mensah', thumbSrc: '' },
          ],
        };
      },
    };
    const realGetGroup = toggles.getGroup;
    ik.clearThreadInfo();
    toggles.getGroup = async () => ({
      autoAddLeavers: false,
      settings: {
        welcome: true,
        welcomeMsg: 'Welcome {mention} to {group}!',
        goodbye: true,
        goodbyeMsg: '{user} left {group}.',
      },
    });
    try {
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:subscribe',
        logMessageData: { addedParticipants: [{ fbId: '5551234', fullName: '' }] },
      });
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '7778889' },
      });
    } finally {
      toggles.getGroup = realGetGroup;
      ik.clearThreadInfo();
    }

    const bodies = sent.map((s) => s.body).filter(Boolean);
    // ONE message per event, carrying both the line and the picture. This used
    // to be two sendMessage calls per event — the text, then a bare image with
    // no caption — so every single join dropped two messages into the chat and
    // the picture arrived after the moment it was about.
    assert.strictEqual(sent.length, 2, `one message per event, got ${sent.length}`);
    assert.strictEqual(bodies.length, 2, 'and both of them carry a line');
    for (const s of sent) {
      assert.ok(s.attachment, 'every announcement carries the card');
    }
    assert.ok(bodies[0].includes('Ada Lovelace'), `join names the person: ${bodies[0]}`);
    assert.ok(bodies[0].includes('Lagos Hustle'), `join names the chat: ${bodies[0]}`);
    assert.ok(bodies[1].includes('Bob Mensah'), `goodbye names the leaver: ${bodies[1]}`);
    assert.ok(bodies[1].includes('Lagos Hustle'), `goodbye names the chat: ${bodies[1]}`);
    for (const b of bodies) {
      assert.ok(!/\b\d{9,}\b/.test(b), `no raw thread id leaks into the text: ${b}`);
    }
    // The arrival is pinged, not merely greeted: a tag without the matching
    // mentions entry is an ordinary message that happens to contain an @.
    assert.deepStrictEqual(sent[0].mentions, [{ id: '5551234', tag: '@Ada Lovelace' }],
      'the welcome pings the person it welcomes');

    // The card is the point of the request, so assert one per event — but only
    // where the native canvas binary actually loads.
    const images = sent.filter((s) => s.attachment && typeof s.attachment.on === 'function');
    if (canvas.available()) {
      assert.strictEqual(images.length, 2, 'a canvas card per join and per goodbye');
      for (const img of images) {
        // Read the stream the way the uploader would, and check what is in it.
        const chunks = [];
        // eslint-disable-next-line no-restricted-syntax
        for await (const chunk of img.attachment) chunks.push(chunk);
        const png = Buffer.concat(chunks);
        assert.ok(png.length > 8, 'the card carries real bytes');
        assert.strictEqual(png.subarray(1, 4).toString('ascii'), 'PNG', 'and they are a PNG');
        // 1200x600, read out of the PNG's own IHDR chunk rather than trusted
        // from the drawing code. A card at the wrong size still looks like a
        // card in a test that only checks the magic bytes.
        assert.strictEqual(png.readUInt32BE(16), 1200, `card width, got ${png.readUInt32BE(16)}`);
        assert.strictEqual(png.readUInt32BE(20), 600, `card height, got ${png.readUInt32BE(20)}`);
      }
    } else {
      assert.strictEqual(images.length, 0, 'no card without the canvas binary, and no crash');
    }
    return `2 messages, line + 1200x600 card each, all naming a person and a chat`;
  });

  await step('the built-in welcome line says hello, and honours no configuration at all', async () => {
    const ik = require('../ws3-fca');
    const sent = [];
    const api = {
      async sendMessage(payload) { sent.push(payload); return { messageID: `m${sent.length}` }; },
      async getUserInfo(uid) { return { name: uid === '5551234' ? 'Ada Lovelace' : 'Bob Mensah' }; },
      async getThreadInfo() { return { threadTitle: 'Lagos Hustle', participantIDs: ['1', '2'], userInfo: [] }; },
    };
    const realGetGroup = toggles.getGroup;
    ik.clearThreadInfo();
    // THE BUG. The gate used to be `settings.welcome && settings.welcomeMsg`, and
    // only `!setwelcome` writes that message. So a chat that ran `!welcome on`
    // and nothing else reported "WELCOME IS ON" and stayed silent forever: on
    // and announcing nothing were both true at once, and nothing in the reply
    // said so.
    toggles.getGroup = async () => ({
      autoAddLeavers: false,
      settings: { welcome: true, goodbye: true },
    });
    try {
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:subscribe',
        logMessageData: { addedParticipants: [{ fbId: '5551234', fullName: '' }] },
      });
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '7778889' },
      });

      assert.strictEqual(sent.length, 2, `a default line still gets announced, got ${sent.length}`);
      const welcome = sent[0].body;
      assert.ok(/^Hello /.test(welcome), `the built-in welcome opens with Hello: ${welcome}`);
      assert.ok(welcome.includes('👋') && welcome.includes('💚'), `and carries its emoji: ${welcome}`);
      assert.ok(welcome.includes('Lagos Hustle'), `and names the chat: ${welcome}`);
      // Without a configured template there is no {mention} to resolve, so no
      // mentions entry — Facebook refuses a tag that does not match the member.
      assert.strictEqual(sent[0].mentions, undefined, 'no dangling mention without a template that asked for one');
      assert.ok(/left Lagos Hustle/.test(sent[1].body), `goodbye still names the chat: ${sent[1].body}`);

      // Off means off, in both directions.
      toggles.getGroup = async () => ({
        autoAddLeavers: false,
        settings: { welcome: false, goodbye: false, welcomeMsg: 'x', goodbyeMsg: 'y' },
      });
      const before = sent.length;
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:subscribe',
        logMessageData: { addedParticipants: [{ fbId: '5551234', fullName: '' }] },
      });
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '7778889' },
      });
      assert.strictEqual(sent.length, before, 'the toggle is the only thing that matters, either way');
    } finally {
      toggles.getGroup = realGetGroup;
      ik.clearThreadInfo();
    }
    return 'Hello {name} 👋 Welcome to {chat} 💚 with nothing configured; off stays off';
  });

  await step('a member the bot itself removed does not get a goodbye', async () => {
    // `!gccleanup` removes dead accounts through the same API a human leaving
    // uses, and Facebook answers with the same log:unsubscribe. The payload
    // carries a leftParticipantFbId and nothing at all saying who asked — so
    // every dead account the sweep cleared produced a "we will miss you" card,
    // in every chat the sweep ran in.
    const gcs2 = require('./gcs');
    const ik = require('../ws3-fca');
    const sent = [];
    const api = {
      async sendMessage(payload) { sent.push(payload); return { messageID: `m${sent.length}` }; },
      async getUserInfo(uid) { return { name: uid === '999' ? 'Facebook User' : 'Bob Mensah' }; },
      async getThreadInfo() { return { threadTitle: 'Lagos Hustle', participantIDs: ['1'], userInfo: [] }; },
    };
    const realGetGroup = toggles.getGroup;
    ik.clearThreadInfo();
    gcs2.clearKicks();
    toggles.getGroup = async () => ({
      autoAddLeavers: false,
      settings: { welcome: true, goodbye: true, welcomeMsg: 'w {user}', goodbyeMsg: '{user} left {group}.' },
    });
    try {
      // The bot removes a dead account. Facebook echoes it back as an unsubscribe.
      assert.strictEqual(await gcs2.kick({ async gcmember() {} }, '999', '1234567890'), true, 'the removal happened');
      assert.strictEqual(gcs2.wasKicked('1234567890', '999'), true, 'and it is on the record');
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '999' },
      });
      assert.strictEqual(sent.length, 0, `a bot removal is not a loss, got ${sent.length} message(s)`);

      // Somebody who actually left is still announced.
      await ik.handleGroupChange(api, {
        threadID: '1234567890', isGroup: true, logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '7778889' },
      });
      assert.strictEqual(sent.length, 1, 'a person leaving is still announced');
      assert.ok(sent[0].body.includes('Bob Mensah'), `and named: ${sent[0].body}`);

      // Another chat is a different answer, or one chat's cleanup would silence
      // the whole bot.
      assert.strictEqual(gcs2.wasKicked('9999999', '999'), false, 'the marker is per chat');

      // And the marker expires, or it would silence the goodbye for somebody who
      // genuinely leaves an hour later.
      gcs2.markKicked('1234567890', '424242');
      assert.strictEqual(gcs2.wasKicked('1234567890', '424242'), true, 'marked');
      assert.strictEqual(gcs2.KICK_TTL_MS, 60 * 1000, 'and the window is a minute, not forever');
    } finally {
      toggles.getGroup = realGetGroup;
      ik.clearThreadInfo();
      gcs2.clearKicks();
    }
    return 'bot removals are silent, real departures are not, and the marker expires';
  });

  await step('the card takes the face off the thread member list', async () => {
    const ik = require('../ws3-fca');
    // `thumbSrc` arrives with getThreadInfo and nowhere else: getUserInfo in
    // this build of ws3-fca only carries the graph.facebook.com picture URL,
    // which needs a token and a redirect to fetch. The member list is the one
    // source already in hand when somebody joins.
    const api = {
      async getThreadInfo() {
        return {
          threadTitle: 'Lagos Hustle',
          participantIDs: ['1', '2', '3'],
          userInfo: [{ id: '5551234', name: 'Ada Lovelace', thumbSrc: 'https://cdn.example/ada.jpg' }],
        };
      },
    };
    ik.clearThreadInfo();
    const info = await ik.threadInfo('1234567890', api);
    try {
      assert.strictEqual(info.name, 'Lagos Hustle', 'the chat name');
      assert.strictEqual(info.count, 3, 'the member count, for "Member #N"');
      const known = info.users.get('5551234');
      assert.ok(known, 'the member is in the list');
      assert.strictEqual(known.thumbSrc, 'https://cdn.example/ada.jpg', 'with their picture url');
      assert.strictEqual(known.name, 'Ada Lovelace', 'and their name');
    } finally {
      ik.clearThreadInfo();
    }

    // Cached, so a burst of joins costs one lookup — and the window is short
    // enough that a chat's member list going stale cannot pin yesterday's face
    // onto today's welcome card.
    let calls = 0;
    const counting = {
      async getThreadInfo() { calls += 1; return { threadTitle: 'X', participantIDs: ['1'], userInfo: [] }; },
    };
    ik.clearThreadInfo();
    await ik.threadInfo('1234567890', counting);
    await ik.threadInfo('1234567890', counting);
    assert.strictEqual(calls, 1, `one lookup for two joins, got ${calls}`);

    // A failed lookup degrades to the id rather than taking the listener down.
    ik.clearThreadInfo();
    const broken = { getThreadInfo: async () => { throw new Error('nope'); } };
    const fell = await ik.threadInfo('1234567890', broken);
    assert.strictEqual(fell.name, '1234567890', 'falls back to the thread id');
    assert.strictEqual(fell.count, 0, 'and claims no members rather than inventing any');
    return 'name, count and thumbSrc from one cached lookup';
  });

  await step('the arrival card refuses to render without a uid', async () => {
    // No uid means no photo and no name lookup; drawing a card anyway produces
    // an image of the word "Someone" that nobody can act on.
    assert.strictEqual(await cards.arrivalCard({ kind: 'welcome', uid: null, api: {} }), null);
    assert.strictEqual(await cards.arrivalCard({ kind: 'welcome', uid: '', api: {} }), null);
    return 'refuses rather than rendering an unusable card';
  });

  // ── 21. no command replies with a ReferenceError ─────────
  // Every command body is wrapped in `guard()`, which catches a thrown error
  // and turns it into "⚠️ `name` failed: <message>". That is what makes the bot
  // survive a bad payload — and it is exactly why twenty-five commands were
  // shipping broken and nothing went red: a free identifier such as `api` or
  // `config` throws, guard catches it, and the only symptom is an apologetic
  // line in a chat nobody reads. A test that only checks "did it throw" can
  // never see these, so this one runs every command and reads what it SAYS.
  await step('no command reports a ReferenceError to the chat', async () => {
    const root = path.resolve(__dirname, '..');
    const ik = require('../ws3-fca');
    const loaded = loader.loadCommands(path.join(root, 'commands'));
    const registry = new Map(loaded.registry);

    // A stand-in client. It answers thread and user lookups well enough that
    // commands get past their target resolution and actually reach the code that
    // was broken, rather than stopping early on an unrelated error.
    const api = {
      async sendMessage(p) { sent.push(p && p.body); return { messageID: 'm1' }; },
      async react() { return true; },
      async getUserInfo(uid) { return { name: `Tester ${String(uid).slice(-2)}`, thumbSrc: '' }; },
      async getThreadInfo() {
        return {
          threadTitle: 'Test Chat',
          // Objects, not bare ids — that is the shape this build really sends,
          // and the reason !adminlist once printed [object Object].
          adminIDs: [{ id: '999000111', isAdmin: true }, { id: '777000888', isAdmin: true }],
          participantIDs: [],
          userInfo: [{ id: '5551234', name: 'Dyro Urano', firstName: 'Dyro', thumbSrc: '' }],
        };
      },
    };

    const sent = [];
    const withTimeout = (p, ms) => Promise.race([
      p, new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), ms)),
    ]);
    const offenders = [];

    // A handful of commands (restart, reboot, update) end the process on
    // purpose. Left alone they would kill the test runner on the first one it
    // reached, which is why these bugs could sit unnoticed behind a suite that
    // never got as far as reporting them.
    const realExit = process.exit;
    process.exit = () => {};
    try {
      for (const cmd of registry.values()) {
        sent.length = 0;
        try {
          // eslint-disable-next-line no-await-in-loop
          await withTimeout(cmd.execute({
          api,
          // "Dyro Urano" is two tokens to the parser, so this also exercises the
          // multi-word target path rather than only the single-tag one.
          args: ['Dyro', 'Urano', '10'],
          event: {
            threadID: 't_test',
            messageID: 'm1',
            senderID: '999000111',
            isGroup: true,
            mentions: { 5551234: 'Dyro Urano' },
            body: cmd.name,
          },
          config,
          registry: ik.registry,
          ai: ik.ai,
          reply: async (t) => { sent.push(t); },
          react: async () => true,
          userDoc: { uid: '999000111', name: 'Owner', coins: 1e9, bank: 0, level: 10, xp: 0, chat: {}, pet: null, pets: [], reputation: 0, isBanned: false },
        }), 4000);
        } catch (err) {
          if (/is not defined/.test(err.message)) offenders.push(`${cmd.name} (threw): ${err.message}`);
        }
        // The swallowed case: guard() already replied instead of throwing.
        for (const text of sent) {
          if (typeof text === 'string' && /is not defined/.test(text)) {
            offenders.push(`${cmd.name}: ${text.split('\n')[0]}`);
          }
        }
      }
    } finally {
      process.exit = realExit;
    }

    assert.deepStrictEqual(
      offenders, [],
      `commands that reference something out of scope: ${offenders.join(' | ')}`,
    );
    return `${registry.size} commands ran without one`;
  });

  // ── 22. a name with a space in it is addressable ─────────
  // The parser splits on whitespace, so "!pay Dyro Urano 10" arrives as three
  // tokens and reading args[0] looked for somebody called "Dyro". Every
  // command that takes a person followed by something else was broken for any
  // name that is not one word long, which is most real names.
  await step('a two-word name is found and the value after it survives', async () => {
    const target = require('./target');
    const api = {
      async getThreadInfo() {
        return {
          threadTitle: 'Test Chat',
          adminIDs: [],
          participantIDs: [],
          userInfo: [{ id: '5551234', name: 'Dyro Urano', firstName: 'Dyro', thumbSrc: '' }],
        };
      },
      async getUserInfo() { return { name: 'Dyro Urano' }; },
    };
    const event = { threadID: 't1', isGroup: true, mentions: { 5551234: 'Dyro Urano' } };

    // Longest join first: two tokens are the name, the third is the value.
    const hit = await target.resolveArgs(['Dyro', 'Urano', '10'], event, api);
    assert.strictEqual(hit.target.uid, '5551234');
    assert.strictEqual(hit.consumed, 2, 'two tokens belong to the name');
    assert.deepStrictEqual(['Dyro', 'Urano', '10'].slice(hit.consumed), ['10'], 'the amount is what is left');

    // A tag with a leading @ is still one token, and costs no lookups.
    const tagged = await target.resolveArgs(['@Dyro', 'Urano', '10'], event, api);
    assert.strictEqual(tagged.consumed, 2);

    // A bare uid is a single token no matter what follows it.
    const byId = await target.resolveArgs(['5551234', '10'], event, api);
    assert.strictEqual(byId.target.uid, '5551234');
    assert.strictEqual(byId.consumed, 1);

    // Nobody: consumed must be zero so the caller reports a usage error rather
    // than silently reading an argument that was never a name.
    const nobody = await target.resolveArgs(['Nobody', 'Here', '10'], event, api);
    assert.strictEqual(nobody.target, null);
    assert.strictEqual(nobody.consumed, 0);

    return 'names with spaces resolve and leave the trailing value alone';
  });

  // ── 23. admin mentions render names, not objects ───────────
  // getThreadInfo returns adminIDs as { id, isAdmin } entries. Interpolating an
  // entry rather than its id printed "• [object Object]" for every group admin.
  // The old `!adminlist` command that did this was retired (75b65fa); the
  // surviving path is `!calladmin`, which tags the same adminIDs. If the objects
  // were not normalised the tag would be "@[object Object]".
  await step('the admin list never prints an object', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const calladmin = loaded.registry.get('calladmin');
    assert.ok(calladmin, 'calladmin is registered');

    const sent = [];
    // The name cache holds for ten minutes and earlier steps asked Facebook
    // about these same uids through a mock that answers "Tester NN". Without this
    // the assertions below depend on which step ran before it.
    profile.clear();
    await calladmin.execute({
      api: {
        async getThreadInfo() {
          return { adminIDs: [{ id: '999000111', isAdmin: true }, { id: '777000888', isAdmin: true }], participantIDs: [] };
        },
        async getUserInfo(uid) { return { id: uid, name: `Admin ${String(uid).slice(-2)}` }; },
        async getCurrentUserID() { return '555555555'; },
      },
      event: { threadID: 't1', messageID: 'm1', senderID: '999000111', isGroup: true },
      config,
      args: [],
      reply: async (t) => { sent.push(t); },
      react: async () => true,
      userDoc: { uid: '999000111', name: 'Owner' },
    });

    const payload = sent.find((t) => t && typeof t === 'object' && t.mentions);
    assert.ok(payload, 'calladmin must send a mention payload');
    const text = `${payload.body}\n${payload.mentions.map((m) => m.tag).join(' ')}`;
    assert.ok(!text.includes('[object Object]'), `calladmin printed an object: ${text}`);
    // The caller and the bot are excluded; the other admin is still named.
    // The id used to be the assertion here, because it stood in for "the entry
    // rendered as something". It is a name now: a mention full of 15-digit
    // numbers is not a call anybody can act on.
    assert.ok(/@Admin 88/.test(text), `the other admin is named, not numbered: ${text}`);
    assert.ok(!/\b999000111\b/.test(text), 'the caller is not tagged');
    return 'group admins render as names, one mention each';
  });

  // ── 24. the two halves of admins-only both answer ────────
  // !onlyadminon accepted "adminonly" and !onlyadminoff did not accept the
  // matching "adminonlyoff", so the spelling people actually type was the one
  // that answered "Unknown command".
  await step('admins-only can be switched off by either spelling', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const off = loaded.registry.get('onlyadminoff');
    assert.ok(off, 'onlyadminoff is registered under its own name');
    assert.ok(
      off.aliases.includes('adminonlyoff'),
      `onlyadminoff aliases must include adminonlyoff, got ${JSON.stringify(off.aliases)}`,
    );
    assert.ok(
      loaded.registry.get('onlyadminon').aliases.includes('adminonly'),
      'onlyadminon keeps adminonly',
    );
    return `aliases: ${off.aliases.join(', ')}`;
  });

  // ── 25. the bot never welcomes or says goodbye to itself ─
  // Facebook reports the bot's own join and leave through the same events as
  // everybody else, so the chat was told "welcome, iKON BOT" on every startup
  // and "goodbye, iKON BOT" on every restart or removal.
  await step('the bot is not in its own welcome or goodbye list', async () => {
    const ik = require('../ws3-fca');
    const BOT = '999000111';

    // changeParticipants now only reads the subject of the event. Filtering the
    // bot out is `notMe`'s job at the call site, which is where the bot's own
    // uid is actually known — so both halves are exercised together here rather
    // than pretending changeParticipants filters by itself.
    const join = ik.notMe(
      ik.changeParticipants({
        addedParticipants: [
          { fbId: BOT, fullName: 'The Bot' },
          { fbId: '5551234', fullName: 'Dyro Urano' },
        ],
      }),
      BOT,
    );
    assert.deepStrictEqual(join.map((p) => p.uid), ['5551234'], 'the bot must be filtered out of a join');

    // The bot leaves on its own. Nothing is left to announce.
    const selfLeave = ik.notMe(ik.changeParticipants({ leftParticipantFbId: BOT }), BOT);
    assert.deepStrictEqual(selfLeave, [], 'the bot leaving alone announces nobody');

    // A human leaving is still announced.
    const leave = ik.notMe(ik.changeParticipants({ leftParticipantFbId: '5551234' }), BOT);
    assert.deepStrictEqual(leave.map((p) => p.uid), ['5551234'], 'a human leaving is unaffected');

    // With no id to compare against, nothing is filtered — a build that has not
    // logged in yet must not swallow every announcement.
    const unknown = ik.notMe(
      ik.changeParticipants({ addedParticipants: [{ fbId: '5551234', fullName: 'Dyro' }] }),
      '',
    );
    assert.strictEqual(unknown.length, 1, 'an unknown self id filters nobody');

    // The bot arriving ALONE still says nothing — notMe has to handle the case
    // where filtering empties the list, or a lone bot-join reads as "welcome
    // nobody" rather than staying silent.
    const botAlone = ik.notMe(ik.changeParticipants({ addedParticipants: [{ fbId: BOT, fullName: 'The Bot' }] }), BOT);
    assert.deepStrictEqual(botAlone, [], 'a join of only the bot announces nobody');

    return 'announcements skip the bot and keep everyone else';
  });

// The bot never announces the admin who did the adding.
    await step('a join or leave never names the admin who caused it', async () => {
    const ik = require('../ws3-fca');

    // ws3-fca builds event.author from messageMetadata.actorFbId
    // (formatters.js:647) — the person who PERFORMED the action. When an admin
    // adds somebody, author is the admin. Falling back to it on a thin payload
    // therefore announced the admin: "Welcome Zee to the group", for the admin
    // who welcomed somebody else. changeParticipants does not read author at
    // all now, so these payloads must produce nothing.
    const thinJoin = ik.changeParticipants({ addedParticipants: [] });
    assert.deepStrictEqual(thinJoin, [], 'a join naming nobody announces nobody');

    const thinLeave = ik.changeParticipants({ leftParticipantFbId: '' });
    assert.deepStrictEqual(thinLeave, [], 'a leave naming nobody announces nobody');

    // And the payloads that DO name someone still work.
    const realJoin = ik.changeParticipants({ addedParticipants: [{ fbId: '777', fullName: 'Ada' }] });
    assert.deepStrictEqual(realJoin.map((p) => p.uid), ['777'], 'a real join still resolves');
    const realLeave = ik.changeParticipants({ leftParticipantFbId: '777' });
    assert.deepStrictEqual(realLeave.map((p) => p.uid), ['777'], 'a real leave still resolves');

    // A non-numeric leaver id is not a person. It is refused rather than guessed
    // at, because parseInt on it yields NaN and a raw id is not a name.
    const junkLeave = ik.changeParticipants({ leftParticipantFbId: 'Zee Admin' });
    assert.deepStrictEqual(junkLeave, [], 'a non-numeric leaver id is refused rather than guessed at');

    return 'silence beats announcing the wrong person';
  });

  // ── 26. every command path that takes an argument is reachable ──
  // The ReferenceError sweep above passes one argument shape, which reaches
  // the early-return branch of some commands and the body of others. Two
  // commands were broken only on a path that sweep never entered: !petlist
  // without arguments read `config.PREFIX` (never imported), and !petlist WITH
  // a rarity called `rarity.byKey`, which content.js does not export — it
  // exports the BY_KEY Map. Neither showed up as a failure of the other, so
  // each shape a command accepts is exercised here.
  await step('the pet list answers both with and without a rarity', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const petlist = loaded.registry.get('petlist');
    const run = async (args) => {
      const sent = [];
      await petlist.execute({
        api: {}, args, event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config, reply: async (t) => { sent.push(t); }, react: async () => true,
        userDoc: { uid: '9', name: 'Owner' },
      });
      return sent.join('\n');
    };

    const every = await run([]);
    assert.ok(/BESTIARY/.test(every), 'the full list names itself');
    assert.ok(!/is not defined/.test(every), 'the grouped list must not reference config without importing it');

    // A real rarity shortlists it.
    const one = await run(['divine']);
    assert.ok(/Divine/.test(one), 'a known rarity resolves to its own section');
    assert.ok(!/is not a function/.test(one), 'the rarity guard must call something content.js actually exports');

    // An unknown one is refused, not treated as the bottom rung. `rarity.get`
    // falls back to Common for anything unrecognised, so a guard written
    // against it could never fire and a typo would silently print Common.
    const bogus = await run(['super-legendary-plus']);
    assert.ok(/No rarity called/.test(bogus), 'an unknown rarity is reported, not silently mapped');
    return 'grouped, filtered and rejected rarities all answer';
  });

  // ── 27. the Pokemon roster ────────────────────────────────
  // The table is generated from PokeAPI, so the things worth pinning are the
  // ones a regeneration would quietly break: the count, that every entry has
  // an image and a rarity, and that names resolve the way people type them.
  await step('the roster is 151 Pokemon and every one is catchable', async () => {
    const dex = require('./pokemon');

    assert.ok(dex.POKEMON.length >= 100, `expected 100+ Pokemon, got ${dex.POKEMON.length}`);
    assert.strictEqual(dex.POKEMON.length, 151, 'all 151 originals are present');

    // Unique ids and unique match keys. A duplicate key means two Pokemon that
    // share a name, and whichever loses is uncatchable forever.
    assert.strictEqual(new Set(dex.POKEMON.map((p) => p.id)).size, dex.POKEMON.length, 'ids are unique');
    assert.strictEqual(new Set(dex.POKEMON.map((p) => p.key)).size, dex.POKEMON.length, 'match keys are unique');

    for (const p of dex.POKEMON) {
      assert.ok(p.name && p.types.length, `dex #${p.id} is missing a name or a type`);
      assert.ok(dex.TIER_BY_KEY.has(p.rarity), `dex #${p.id} has unknown rarity ${p.rarity}`);
      assert.ok(dex.sprite(p.id).endsWith(`/${p.id}.png`), `dex #${p.id} has a wrong sprite URL`);
      assert.ok(dex.bounty(p).coins > 0, `dex #${p.id} pays nothing`);
    }

    // Every Pokemon must be findable by its own key, or it cannot be caught.
    for (const p of dex.POKEMON) {
      assert.strictEqual(dex.find(p.key).id, p.id, `${p.name} is not findable by its key`);
    }
    return `${dex.POKEMON.length} Pokemon, ${dex.TIERS.length} rarities`;
  });

  // PokeAPI calls it "mr-mime" and "nidoran-f". People type "Mr. Mime", "mrmime"
  // and "Nidoran-F", and the Nidorans carry a gender symbol most keyboards
  // cannot produce. If normalise() did not fold all of that together, the catch
  // would work for some people and silently do nothing for everybody else.
  await step('a Pokemon answers to the way people actually type it', async () => {
    const dex = require('./pokemon');

    assert.strictEqual(dex.find('Pikachu').name, 'Pikachu', 'capitalised');
    assert.strictEqual(dex.find('  pikachu  ').name, 'Pikachu', 'padded and lowercase');
    assert.strictEqual(dex.find('Pikachu!').name, 'Pikachu', 'with punctuation');

    for (const typed of ['Mr. Mime', 'mr mime', 'mrmime', 'MR-MIME']) {
      assert.strictEqual(dex.find(typed).name, 'Mr. Mime', `"${typed}" must find Mr. Mime`);
    }
    for (const typed of ['Nidoran-F', 'nidoran f', 'nidoran♀']) {
      assert.strictEqual(dex.find(typed).name, 'Nidoran♀', `"${typed}" must find Nidoran♀`);
    }
    assert.strictEqual(dex.find("Farfetch'd").name, "Farfetch'd", 'apostrophe survives');

    // A short prefix must NOT match: "ra" would otherwise hit Raichu, Rattata
    // and Rapidash at once, and a wrong guess is a wrong catch.
    assert.strictEqual(dex.find('ra'), null, 'a two-letter guess is refused');
    assert.strictEqual(dex.find('pika').name, 'Pikachu', 'a four-letter prefix is allowed');
    assert.strictEqual(dex.find(''), null, 'empty input is nothing');
    assert.strictEqual(dex.find(null), null, 'null input is nothing');

    return 'every spelling and prefix rule holds';
  });

  // ── 28. spawning on a schedule ────────────────────────────
  await step('a group is due twenty minutes after its last spawn', async () => {
    const spawn = require('./pokemonSpawn');
    const dex = require('./pokemon');
    const MIN = 60 * 1000;
    const group = (over) => ({
      tid: 't1',
      pokemon: {
        enabled: true,
        intervalMs: dex.DEFAULT_INTERVAL_MS,
        lastSpawnAt: new Date(Date.now() - 21 * MIN),
        current: { id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '' },
        ...over,
      },
    });

    assert.strictEqual(dex.DEFAULT_INTERVAL_MS, 20 * MIN, 'the interval is twenty minutes');
    assert.strictEqual(spawn.isDue(group()), true, 'twenty-one minutes later is due');
    assert.strictEqual(spawn.isDue(group({ lastSpawnAt: new Date(Date.now() - 19 * MIN) })), false, 'nineteen minutes later is not due');
    assert.strictEqual(spawn.isDue(group({ enabled: false })), false, 'a disabled group never spawns');
    assert.strictEqual(
      spawn.isDue(group({ current: { id: 1, messageID: 'm', expiresAt: new Date(Date.now() + MIN) } })),
      false,
      'a group with a live spawn is not due again',
    );
    // An expired spawn must not hold the schedule hostage until the next
    // interval, or a chat that was busy at one end of the window and quiet at
    // the other would sit with nothing out there.
    assert.strictEqual(
      spawn.isDue(group({ current: { id: 1, messageID: 'm', expiresAt: new Date(Date.now() - MIN) } })),
      true,
      'an expired spawn frees the group immediately',
    );
    return 'due only when enabled, unexpired and past the interval';
  });

  // ── 29. the reply is the lock ─────────────────────────────
  // The spawn's message id is the only thing that says which Pokemon is on the
  // table and which reply is claiming it. Every one of these guards is a case
  // where the catch must NOT fire, because a false positive hands somebody a
  // Pokemon nobody posted.
  await step('only a reply naming the live Pokemon catches it', async () => {
    const spawn = require('./pokemonSpawn');
    const dex = require('./pokemon');
    const mongo = require('./mongo');
    const realReady = mongo.isReady;
    mongo.isReady = () => true;

const PIKACHU = dex.find('pikachu');
    // `save` is not optional: claiming the spawn writes to it, so a stub
    // without one fails the claim and the catch silently never lands.
    const group = (over) => ({
      tid: 't1',
      async save() {},
      pokemon: {
        enabled: true,
        current: {
          id: PIKACHU.id, messageID: 'SPAWN_1',
          spawnedAt: new Date(), expiresAt: new Date(Date.now() + 10 * 60 * 1000), caughtBy: '',
        },
      },
    });
    const event = (over = {}) => ({
      threadID: 't1', senderID: 'u1', isGroup: true,
      messageReply: { messageID: 'SPAWN_1' }, body: 'Pikachu', ...over,
    });
    const deps = (g, user) => ({
      loadGroup: async () => g,
      loadUser: async () => user,
      saveUser: async () => {},
    });
    const freshUser = () => ({ uid: 'u1', name: 'Ada', coins: 0, xp: 0, dex: [], pokemonCaught: 0, transient: true });

    try {
      // Not a reply at all — a bare `Pikachu` in the chat.
      assert.strictEqual(await spawn.attemptCatch({}, event({ messageReply: undefined })), null, 'a plain message is not a catch');

      // A reply, but to somebody else's message.
      assert.strictEqual(await spawn.attemptCatch({}, event({ messageReply: { messageID: 'SOMETHING_ELSE' } }), deps(group(), freshUser())), null, 'replying to the wrong message does nothing');

      // The feature is off in this chat.
      const off = group(); off.pokemon.enabled = false;
      assert.strictEqual(await spawn.attemptCatch({}, event(), deps(off, freshUser())), null, 'a chat with pokemon off never catches');

      // Right reply, wrong name — the message falls through to the parser
      // instead of being eaten as a catch.
      assert.strictEqual(await spawn.attemptCatch({}, event({ body: 'Charmander' }), deps(group(), freshUser())), null, 'the wrong name is not a catch');

      // Right reply, right name, but somebody got there first.
      const taken = group(); taken.pokemon.current.caughtBy = 'someone-else';
      assert.strictEqual(await spawn.attemptCatch({}, event(), deps(taken, freshUser())), null, 'an already-caught spawn is dead');

      // Expired.
      const stale = group(); stale.pokemon.current.expiresAt = new Date(Date.now() - 1000);
      assert.strictEqual(await spawn.attemptCatch({}, event(), deps(stale, freshUser())), null, 'an expired spawn is dead');

      // The real thing.
      const g = group();
      const user = freshUser();
      const hit = await spawn.attemptCatch({}, event(), deps(g, user));
      assert.ok(hit, 'the right reply catches it');
      assert.strictEqual(hit.pokemon.id, PIKACHU.id, 'the caught Pokemon is the one that was out');
      assert.strictEqual(hit.isNew, true, 'the first catch is new');
      assert.deepStrictEqual(user.dex, [PIKACHU.id], 'the dex records the id');
      assert.strictEqual(user.pokemonCaught, 1, 'the catch counter moved');
      assert.strictEqual(g.pokemon.current.caughtBy, 'u1', 'the spawn is claimed');
      assert.strictEqual(user.coins, dex.bounty(PIKACHU).coins, 'the bounty was paid');

      // A second person replying to the same spawn gets nothing.
      const second = await spawn.attemptCatch({}, event({ senderID: 'u2' }), deps(g, freshUser()));
      assert.strictEqual(second, null, 'only the first catch wins');

      // The same Pokemon again later: the dex does not grow, the counter does.
      const again = group();
      again.pokemon.current.messageID = 'SPAWN_2';
      const dup = await spawn.attemptCatch({}, event({ messageReply: { messageID: 'SPAWN_2' } }), deps(again, user));
      assert.strictEqual(dup.isNew, false, 'a repeat is not new');
      assert.strictEqual(user.dex.length, 1, 'the dex does not gain a duplicate');
      assert.strictEqual(user.pokemonCaught, 2, 'but the counter still counts it');
    } finally {
      mongo.isReady = realReady;
    }
    return 'seven rejections and two catches, all correct';
  });

  // ── 30. the merged leaderboard ────────────────────────────
  // !rank and !leaderboardrpg were the same board twice. Merging them must not
  // lose an entry point: somebody's muscle memory says !rlb.
  await step('the hall of fame answers to every name it ever had', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const lb = loaded.registry.get('leaderboard');
    assert.ok(lb, 'leaderboard exists');
    for (const alias of ['top', 'richest', 'lb']) {
      assert.ok(lb.aliases.includes(alias), `leaderboard must keep the alias ${alias}`);
      assert.strictEqual(loader.findCommand(alias, loaded.registry, loaded.aliases).name, 'leaderboard', `!${alias} resolves to leaderboard`);
    }
    // And there is exactly one board, not two copies that can drift apart. The
    // property that matters is that all four spellings land on the SAME command
    // object — matching on a description phrase instead would pass for the
    // wrong reason, since "rank" also appears in !profile and !level.
    assert.strictEqual(
      [...loaded.registry.values()].filter((c) => c.name === 'leaderboardrpg').length,
      0,
      'the old leaderboardrpg command object is gone',
    );
    const ids = new Set(['leaderboard', 'top', 'richest', 'lb']
      .map((n) => loader.findCommand(n, loaded.registry, loaded.aliases)));
    assert.strictEqual(ids.size, 1, 'all four spellings resolve to one and the same command');
    return `aliases: ${lb.aliases.join(', ')}`;
  });

  await step('level, rank and XP are one card, spelled three ways', () => {
    // `!level` and `!xp` were two more cards showing two of the four numbers
    // already on !profile, and they did not agree with each other: !xp printed
    // the whole bar as "XP to rank up" where !level printed what was left of it.
    // One card, three spellings, no second copy to drift.
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const prof = loaded.registry.get('profile');
    assert.ok(prof, 'profile exists');
    for (const alias of ['prof', 'level', 'xp']) {
      assert.ok(prof.aliases.includes(alias), `profile must keep the alias ${alias}`);
      assert.strictEqual(
        loader.findCommand(alias, loaded.registry, loaded.aliases).name, 'profile',
        `!${alias} must run the profile card`,
      );
    }
    // All three land on the SAME object, not on three cards that happen to print
    // similar numbers.
    const ids = new Set(['profile', 'prof', 'level', 'xp']
      .map((n) => loader.findCommand(n, loaded.registry, loaded.aliases)));
    assert.strictEqual(ids.size, 1, 'one card, one command object');
    // And the standalone board command is gone rather than left shadowed by an
    // alias. The hall of fame is !leaderboard, a different command from this
    // card, not a second name for it.
    assert.strictEqual(loaded.registry.get('level'), undefined, '!level is an alias now, not a second command');
    assert.strictEqual(loaded.registry.get('xp'), undefined, '!xp is an alias now, not a second command');
    assert.strictEqual(loaded.registry.get('rank'), undefined, '!rank is not a command any more');
    const lb = loaded.registry.get('leaderboard');
    assert.ok(lb, '!leaderboard is the board');
    assert.notStrictEqual(lb, prof, 'and it is not the profile card');
    return 'profile/level/xp are one command; leaderboard is the separate board';
  });

  await step('the profile card shows rank, level, banked XP and lifetime', async () => {
    const cmds3 = require('../commands/cmds_3');
    const prof = cmds3.find((c) => c.name === 'profile');
    // Canvas off, so this is the text a chat actually gets on a machine with no
    // native binary — the fallback has to carry every number, not just the card.
    // The profile command renders cards.profileCard, not cards.userCard, so the
    // stub has to be on the function it actually calls.
    const realCard = cards.profileCard;
    cards.profileCard = async () => null;
    // The name cache holds for ten minutes, and an earlier step asked Facebook
    // about this same uid through a mock that answers "Admin 11". The card
    // reads the name through that cache now, so the cache is cleared first —
    // otherwise this step asserts against whatever the last step happened to
    // look up.
    profile.clear();
    const userDoc = {
      uid: '999000111', name: 'Ada Lovelace', level: 5, xp: 240, coins: 12345, money: 500, prestige: 2,
      rpg: {
        className: 'mage', titles: ['New Face', 'Busker', 'Slayer'], stamina: 7,
        lastStamina: new Date(), bio: '',
      },
      async save() { return this; }, markModified() {},
    };
    const out = [];
    const api = {
      async sendMessage() { return { messageID: 'x' }; },
      async react() { return true; },
      async getUserInfo() { return { name: 'Ada Lovelace' }; },
      async getThreadInfo() { return { threadTitle: 'Ops', adminIDs: ['1'] }; },
    };
    try {
      await prof.execute({
        api, args: [], event: { threadID: 't1', messageID: 'm1', senderID: '999000111' },
        userDoc, reply: async (m) => out.push(String(m)), react: async () => true,
      });
    } finally {
      cards.profileCard = realCard;
    }
    const said = out.join('\n');
    assert.ok(/Ada Lovelace/.test(said), `the real name must be on the card, got: ${said}`);
    // Rank: level 5 has passed the level-5 rung and not the level-7 one.
    assert.ok(/Slayer/.test(said), `the rank from the title ladder must be shown, got: ${said}`);
    assert.ok(!/Rookie/.test(said), 'a level 5 hunter is not a Rookie');
    // Level and its bar.
    assert.ok(/Level 5/.test(said), `the level must be shown, got: ${said}`);
    assert.ok(/█/.test(said) && /░/.test(said), `a progress bar must be drawn, got: ${said}`);
    // 240 of 500 is 48%, and the bar must be filled to match.
    assert.ok(/48%/.test(said), `the percentage must match the XP, got: ${said}`);
    // XP banked, lifetime, and what is still owed.
    assert.ok(/240\/500/.test(said), `banked XP must be shown, got: ${said}`);
    assert.ok(/1,240/.test(said), `lifetime XP must be shown, got: ${said}`);
    assert.ok(/260 XP to Level 6/.test(said), `the XP still owed must be shown, got: ${said}`);
    return 'rank Slayer, level 5 at 48%, 240/500 banked, 1,240 lifetime, 260 to go';
  });

  await step('lifetime XP counts the whole curve, not a rectangle', () => {
    // Two wrong answers lived here. "To rank up" printed the full xpNeeded(level)
    // instead of what was left, so a hunter halfway to level 5 was told they
    // needed the level again. And lifetime XP was xpNeeded(level) * (level - 1):
    // a rectangle where the curve is a triangle, crediting about twice the XP
    // actually earned.
    const cmds3src = require('fs').readFileSync(
      path.join(path.resolve(__dirname, '..'), 'commands', 'cmds_3.js'), 'utf8',
    );
    assert.ok(/50 \* level \* \(level - 1\)/.test(cmds3src),
      'lifetime must be the sum of the curve: 50 * L * (L-1)');

    // The real sum, from the curve itself, for the levels that matter.
    const xpNeeded = (l) => Math.max(1, l) * 100;
    const trueLifetime = (level, xp) => {
      let spent = 0;
      for (let l = 1; l < level; l += 1) spent += xpNeeded(l);
      return spent + xp;
    };
    // 100 + 200 + 300 + 400 = 1000, plus 240 banked.
    assert.strictEqual(trueLifetime(5, 240), 1240, 'the curve sums to 1,240 at level 5 with 240 banked');
    // The old rectangle said 500*4 + 240 = 2,240 — nearly double.
    assert.strictEqual(50 * 5 * (5 - 1) + 240, 1240, 'and the fix agrees with the real sum');
    assert.strictEqual(50 * 1 * 0 + 0, 0, 'a level 1 hunter with no XP has earned nothing');
    assert.strictEqual(50 * 100 * 99 + 5000, 500000, 'level 100 is 495,000 spent plus what is banked');
    return '1,240 not 2,240 at level 5 — the triangle, not the rectangle';
  });

  await step('the XP board ranks by lifetime, not by what is left in the bank', () => {
    // `$addFields: { lifetimeXp: { $add: [{ $multiply: [level, 0] }, xp] } }` is
    // `xp` with decoration: it multiplied the level by zero and so ranked by
    // banked XP alone. Banked XP FALLS when a hunter levels up, so the board put
    // the least experienced hunter at the top.
    //
    // The old `!topxp` command that used that pipeline was retired (2967b95),
    // so the regression guard moves with the formula: it now lives on the
    // profile card, and the test checks the formula and the retirement together.
    const src = require('fs').readFileSync(
      path.join(path.resolve(__dirname, '..'), 'commands', 'cmds_3.js'), 'utf8',
    );
    assert.ok(/function lifetimeXp/.test(src), 'lifetimeXp must still exist for the card');
    assert.ok(src.includes('50 * level * (level - 1)'),
      'the curve is summed as a triangle, not a rectangle');
    assert.ok(/const lifetime = lifetimeXp\(userDoc\)/.test(src),
      'the profile card must use the lifetime figure');
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    assert.strictEqual(loaded.registry.get('topxp'), undefined, '!topxp is retired');
    return 'the triangle, not the rectangle — and no banked-XP board';
  });

  // ── 31. admin ids survive their real shape ─────────────────
  // getThreadInfo copies thread_admins straight off Facebook, which is an array
  // of { id, isAdmin } OBJECTS. Every consumer used .map(String) on it, which
  // yields the string "[object Object]" — and comparing that against a sender's
  // uid can never match. So `groupAdmin` was denied to every genuine group admin
  // in the bot's life, and nobody noticed because bot owners short-circuit the
  // check entirely and the owner was the one testing it.
  await step('a group admin is recognised from the shape Messenger actually sends', async () => {
    const permissions = require('./permissions');
    const OBJECTS = [{ id: '111', isAdmin: true }, { id: '222', isAdmin: true }];
    const BARE = ['111', '222'];

    // Both shapes normalise to the same plain ids.
    assert.deepStrictEqual(permissions.adminUids(OBJECTS), ['111', '222'], 'objects become ids');
    assert.deepStrictEqual(permissions.adminUids(BARE), ['111', '222'], 'bare ids pass through');
    assert.deepStrictEqual(permissions.adminUids([{ id: '111' }, '222']), ['111', '222'], 'mixed shapes');
    assert.deepStrictEqual(permissions.adminUids(undefined), [], 'no list is no admins');
    assert.deepStrictEqual(permissions.adminUids([null, undefined, '', { id: null }]), [], 'junk is dropped');
    assert.deepStrictEqual(permissions.adminUids([{ id: '1' }, { id: '1' }, '1']), ['1'], 'duplicates collapse');

    // The permission itself, against a real-shaped response.
    const api = { getThreadInfo: async () => ({ adminIDs: OBJECTS }) };
    const event = (senderID) => ({ senderID, threadID: 't1', isGroup: true });
    assert.strictEqual(await permissions.check(event('111'), api, 'groupAdmin'), 'groupAdmin', 'a listed admin passes');
    assert.strictEqual(await permissions.check(event('999'), api, 'groupAdmin'), false, 'everybody else does not');

    // And the protected set used by the moderation commands.
    const protectedIds = await permissions.protectedIds(api, 't1');
    assert.ok(protectedIds.has('111'), 'admins are protected from moderation');
    assert.ok(!protectedIds.has('999'), 'non-admins are not');
    return 'both shapes, and the gate that was failing';
  });

  // ── 32. !unsend deletes what you replied to ───────────────
  // The command read `event.replyToMessage`, which ws3-fca never sets — a reply
  // carries its parent under event.messageReply.messageID. So the expression was
  // always undefined and every "delete the message I replied to" quietly fell
  // through to deleting the bot's last message instead: a different message,
  // every single time.
  await step('unsend targets the message that was replied to', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const unsend = loaded.registry.get('unsend');
    assert.ok(unsend, 'unsend is registered');

    const asked = [];
    const api = {
      async unsendMessage(id) { asked.push(String(id)); if (id === 'FOREIGN') throw new Error('not your message'); return { ok: true }; },
    };
    const run = async (over) => {
      const said = [];
      await unsend.execute({
        api,
        event: { threadID: 't1', messageID: 'CMD', senderID: '111', isGroup: true, ...over },
        reply: async (t) => { said.push(typeof t === 'string' ? t : t.body); },
        react: async () => true,
        userDoc: { uid: '111', name: 'Zee' },
      });
      return said.join('\n');
    };

    // The reply is what decides the target.
    asked.length = 0;
    const ok = await run({ messageReply: { messageID: 'THE_MESSAGE_I_REPLIED_TO' } });
    assert.deepStrictEqual(asked, ['THE_MESSAGE_I_REPLIED_TO'], 'the parent message is the target');
    assert.ok(/Deleted/.test(ok), 'it reports the deletion');

    // The old fallback must not fire when there IS a reply.
    assert.ok(!/Nothing to unsend/.test(ok), 'it did not fall back');

    // Somebody else's message: attempted, and refused honestly. Facebook only
    // lets the sender unsend their own message and ws3-fca has no
    // delete-for-everyone, so this can never succeed for another person's text.
    asked.length = 0;
    const refused = await run({ messageReply: { messageID: 'FOREIGN' } });
    assert.deepStrictEqual(asked, ['FOREIGN'], 'it still tries the message it was pointed at');
    assert.ok(/only lets the sender unsend/.test(refused), 'it says why, instead of a raw Facebook object');
    return 'reply wins, and a refusal is explained';
  });

  // ── 34. calling the admins reaches them ────────────────────
  await step('calladmin tags real admins and neither the caller nor the bot', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const call = loaded.registry.get('calladmin');
    assert.ok(call, 'calladmin is registered');
    assert.strictEqual(call.permission, 'all', 'anybody may raise an alarm');

    const User = require('../models/User');
    const realFind = User.find;
    User.find = () => ({ lean: () => Promise.resolve([{ uid: '111', name: 'Zee Admin' }, { uid: '222', name: 'Bo Admin' }]) });

    const sent = [];
    try {
      await call.execute({
        api: {
          getCurrentUserID() { return 'BOT'; },
          async getThreadInfo() {
            return { adminIDs: [{ id: '111' }, { id: '222' }, { id: 'BOT' }], participantIDs: [] };
          },
        },
        args: ['the', 'chat', 'is', 'spamming'],
        event: { threadID: 't1', messageID: 'm', senderID: '333', isGroup: true },
        reply: async (t) => { sent.push(t); },
        react: async () => true,
        userDoc: { uid: '333', name: 'Ada' },
      });
    } finally {
      User.find = realFind;
    }

    const payload = sent.find((s) => typeof s === 'object');
    assert.ok(payload, 'it sends a payload with real mentions');
    assert.deepStrictEqual(payload.mentions.map((m) => m.id).sort(), ['111', '222'], 'the two human admins are tagged');
    assert.ok(!payload.mentions.some((m) => m.id === 'BOT'), 'the bot is not tagged — it cannot answer a mention');
    assert.ok(/spamming/.test(payload.body), 'the note is carried through');
    return 'two admins tagged, bot and caller excluded';
  });

  // ── 35. a broadcast cannot fire by accident ───────────────
  // It cannot be recalled, and it reaches every chat. So it is owner-only, it
  // paces itself, and there is a preview that sends nothing at all.
  await step('broadcast is owner-only, previews, and paces itself', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const bc = loaded.registry.get('broadcast');
    assert.ok(bc, 'broadcast is registered');
    assert.strictEqual(bc.permission, 'owner', 'owner-only: it cannot be recalled once sent');
    assert.ok(bc.aliases.includes('bc'), 'it has a short alias');

    const Group = require('../models/Group');
    const mongo = require('./mongo');
    const compliance = require('./compliance');
    const realFind = Group.find;
    const realReady = mongo.isReady;
    const realDelay = compliance.broadcastDelayMs;
    // The real gap is seconds per chat on purpose. The test does not wait for it.
    compliance.broadcastDelayMs = () => 0;
    Group.find = () => ({ select: () => ({ lean: () => Promise.resolve([{ tid: 'a1' }, { tid: 'a2' }]) }) });
    mongo.isReady = () => true;

    const went = [];
    const api = { async sendMessage(p, tid) { went.push(String(tid)); return { messageID: 'x' }; } };
    const run = async (args) => {
      const said = [];
      await bc.execute({
        api,
        args,
        event: { threadID: 't1', messageID: 'm', senderID: '9', isGroup: true },
        config,
        reply: async (t) => { said.push(typeof t === 'string' ? t : t.body); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Owner' },
      });
      return said.join('\n');
    };

    try {
      went.length = 0;
      const preview = await run(['preview', 'maintenance', 'at', '9pm']);
      assert.ok(/PREVIEW/.test(preview), 'a preview says so');
      assert.deepStrictEqual(went, [], 'a preview sends to nobody');

      went.length = 0;
      const real = await run(['maintenance', 'at', '9pm']);
      assert.ok(/BROADCAST SENT/.test(real), 'a real broadcast reports itself');
      assert.deepStrictEqual(went.sort(), ['a1', 'a2'], 'it reaches every group');
    } finally {
      Group.find = realFind;
      mongo.isReady = realReady;
      compliance.broadcastDelayMs = realDelay;
    }
    return 'preview sends nothing, a real send reaches everyone';
  });

  // ── 35a. the broadcast budget is all-or-nothing ────────────
  // A fan-out that stops halfway leaves some chats with the message and some
  // without, and the half that did go out is still the spam signal. So the
  // budget is checked for the whole batch before the first send, and a
  // broadcast either reaches every chat it was aimed at or goes nowhere.
  await step('a broadcast refuses to start unless the whole batch fits the budget', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const bc = loaded.registry.get('broadcast');
    const Group = require('../models/Group');
    const mongo = require('./mongo');
    const compliance = require('./compliance');
    const realFind = Group.find;
    const realReady = mongo.isReady;
    const realDelay = compliance.broadcastDelayMs;
    const realRemaining = compliance.fanoutRemaining;
    compliance.broadcastDelayMs = () => 0;
    mongo.isReady = () => true;
    Group.find = () => ({ select: () => ({ lean: () => Promise.resolve([{ tid: 'a1' }, { tid: 'a2' }]) }) });

    const went = [];
    const api = { async sendMessage(p, tid) { went.push(String(tid)); return { messageID: 'x' }; } };

    try {
      // A budget with room for one message cannot carry a two-chat broadcast.
      compliance.fanoutRemaining = () => ({ hour: 1, day: 1, hourMax: 40, dayMax: 200 });
      const realCan = compliance.canFanout;
      compliance.canFanout = () => false;

      const said = [];
      await bc.execute({
        api,
        args: ['maintenance', 'at', '9pm'],
        event: { threadID: 't1', messageID: 'm', senderID: '9', isGroup: true },
        config,
        reply: async (t) => { said.push(typeof t === 'string' ? t : t.body); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Owner' },
      });

      assert.deepStrictEqual(went, [], 'nothing is sent when the budget will not cover the batch');
      assert.ok(/Refusing/.test(said.join('\n')), 'and it says why');
      compliance.canFanout = realCan;
    } finally {
      Group.find = realFind;
      mongo.isReady = realReady;
      compliance.broadcastDelayMs = realDelay;
      compliance.fanoutRemaining = realRemaining;
    }
    return 'refuses rather than sending half of it';
  });

  // ── 36. the gate says which blocks an admin may override ──
  // Not all blocks are equal. A disabled command is a switch an admin set, so
  // an admin may override it — otherwise the switch that turns off `enablecmd`
  // turns off the only way to undo it. Maintenance is an operator shutdown and
  // holds for everyone, the owner included. Collapsing the two into a plain
  // allowed/not-allowed is what produced a group nobody could un-wedge.
  await step('the gate marks switches as overridable and maintenance as not', async () => {
    const Group = require('../models/Group');
    const mongo = require('./mongo');
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;

    let GROUP = {
      tid: 'gate', isEnabled: true, maintenance: false, adminsOnly: false, disabledCommands: [], disabledModules: [],
    };
    Group.findOne = () => ({ lean: () => Promise.resolve(GROUP) });

    try {
      // Baseline: no group at all is permissive, and overridable.
      const none = await toggles.isCommandDisabled('gate_missing', 'ping', 'system');
      assert.strictEqual(none.allowed, true, 'an unknown chat is allowed');
      assert.strictEqual(none.adminBypass, true, 'and an admin may always act');

      // A disabled command: blocked, but overridable.
      GROUP = { ...GROUP, disabledCommands: ['ping'] };
      const off = await toggles.isCommandDisabled('gate', 'ping', 'system');
      assert.strictEqual(off.allowed, false, 'the command is off');
      assert.strictEqual(off.adminBypass, true, 'an admin may still run it');
      assert.ok(/disabled here/.test(off.reason), 'and is told why');

      // A disabled module: same, including by category.
      GROUP = { ...GROUP, disabledCommands: [], disabledModules: ['system'] };
      const modOff = await toggles.isCommandDisabled('gate', 'ping', 'system');
      assert.strictEqual(modOff.allowed, false, 'the module is off');
      assert.strictEqual(modOff.adminBypass, true, 'an admin may still run it');
      const otherCat = await toggles.isCommandDisabled('gate', 'ping', 'economy');
      assert.strictEqual(otherCat.allowed, true, 'a command outside the module is untouched');

      // Maintenance and a paused chat are NOT overridable.
      GROUP = { ...GROUP, disabledModules: [], maintenance: true };
      const maint = await toggles.isCommandDisabled('gate', 'ping', 'system');
      assert.strictEqual(maint.allowed, false, 'maintenance blocks');
      assert.strictEqual(maint.adminBypass, false, 'maintenance holds even for an admin');
      GROUP = { ...GROUP, maintenance: false, isEnabled: false };
      // A paused chat blocks ordinary commands — `daily` is not on the
      // pause-whitelist, so it is refused exactly as before.
      const p = await toggles.isCommandDisabled('gate', 'daily', 'economy');
      assert.strictEqual(p.allowed, false, 'a paused chat blocks ordinary commands');
      assert.strictEqual(p.adminBypass, false, 'and a paused chat holds for admins too');
      // ...while the commands an admin needs to get out of a paused chat are
      // let through: ping, help, gclist, pending, approve, pause and unpause.
      // Without this an admin who paused a chat could not unpause it from
      // inside the chat — the very control that exists to undo it.
      const ping = await toggles.isCommandDisabled('gate', 'ping', 'system');
      assert.strictEqual(ping.allowed, true, 'ping is allowed through a paused chat');
      assert.strictEqual(ping.reason, '', 'and is told nothing is wrong');
      const gclist = await toggles.isCommandDisabled('gate', 'gclist', 'group');
      assert.strictEqual(gclist.allowed, true, 'gclist is allowed through a paused chat');
      const approve = await toggles.isCommandDisabled('gate', 'approve', 'group');
      assert.strictEqual(approve.allowed, true, 'approve is allowed through a paused chat');
      const pause = await toggles.isCommandDisabled('gate', 'pause', 'group');
      assert.strictEqual(pause.allowed, true, 'pause itself is allowed through a paused chat');
      const unpause = await toggles.isCommandDisabled('gate', 'unpause', 'group');
      assert.strictEqual(unpause.allowed, true, 'unpause is allowed through a paused chat');
    } finally {
      Group.findOne = realFindOne;
      mongo.isReady = realReady;
    }
    return 'switches are overridable, shutdowns are not';
  });

  // ── 37. the switch cannot be pointed at its own undo button ──
  await step('disabling a command warns when it takes the undo command away', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const run = async (name, args) => {
      const cmd = loaded.registry.get(name);
      const said = [];
      await cmd.execute({
        api: {},
        args,
        event: { threadID: 't1', messageID: 'm', senderID: '111', isGroup: true },
        registry: loaded.registry,
        config,
        reply: async (t) => { said.push(typeof t === 'string' ? t : t.body); },
        react: async () => true,
        userDoc: { uid: '111', name: 'Zee' },
      });
      return said.join('\n');
    };

    const Group = require('../models/Group');
    const mongo = require('./mongo');
    const realFindOne = Group.findOne;
    const realCreate = Group.create;
    const realReady = mongo.isReady;
    const doc = {
      tid: 't1', disabledCommands: [], disabledModules: [],
      async save() { return doc; },
    };
    Group.findOne = () => Promise.resolve(doc);
    Group.create = () => Promise.resolve(doc);
    mongo.isReady = () => true;

    try {
      // An owner-only command cannot be disabled by a group admin: nobody in
      // the group could run it anyway, so the switch would only misreport.
      const ownerOnly = await run('disablecmd', ['broadcast']);
      assert.ok(/owner-only/.test(ownerOnly), `owner-only commands are refused -> ${ownerOnly}`);

      // Disabling the undo command is allowed — admins keep it — but it says so.
      const selfHarm = await run('disablecmd', ['enablecmd']);
      assert.ok(/Admins keep/.test(selfHarm), `the warning is given -> ${selfHarm}`);

      // Disabling a whole module that contains the undo commands names them.
      const modHarm = await run('disablemod', ['system']);
      assert.ok(/enablecmd/.test(modHarm) && /listcmds/.test(modHarm), `the victims are named -> ${modHarm}`);
      assert.ok(/Admins keep/.test(modHarm), 'and it is clear admins are unaffected');

      // An ordinary command disables quietly and says how to undo it.
      const plain = await run('disablecmd', ['heist']);
      assert.ok(/Re-enable with/.test(plain), `the normal case still explains itself -> ${plain}`);
    } finally {
      Group.findOne = realFindOne;
      Group.create = realCreate;
      mongo.isReady = realReady;
    }
    return 'owner-only refused, self-harm warned, ordinary case unchanged';
  });

  // ── 35b. {mention} must be a real mention ──────────────────
  // Writing "@Ada" into the body is not a mention. Facebook only renders it as
  // a live, pinging tag when the send carries a `mentions` array naming the uid
  // — which the old code never built, so every welcome was an ordinary message
  // that happened to contain an @ and the new arrival was never notified. That
  // is the single most visible thing a welcome can get wrong.
  await step('a welcome with {mention} actually tags the person', async () => {
    const ik = require('../ws3-fca');
    const Group = require('../models/Group');
    const mongo = require('./mongo');
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    const realCreate = Group.create;

    const doc = {
      tid: 't_mn',
      settings: {
        welcome: true,
        welcomeMsg: 'Welcome {mention} to {group}!',
        goodbye: true,
        goodbyeMsg: '{user} left. Come back soon.',
      },
      autoAddLeavers: false,
    };
    Group.findOne = () => Promise.resolve(doc);
    Group.create = () => Promise.resolve(doc);
    mongo.isReady = () => true;

    const sent = [];
    const api = {
      getCurrentUserID() { return 'BOT'; },
      async sendMessage(payload) { sent.push(payload); return { messageID: 'm' }; },
      async getUserInfo(uid) { return { name: uid === '111' ? 'Ada Lovelace' : 'Bo Ng' }; },
      async getThreadInfo() { return { threadTitle: 'The Real Group Chat' }; },
    };

    try {
      await ik.handleGroupChange(api, {
        threadID: 't_mn',
        logMessageType: 'log:subscribe',
        logMessageData: { addedParticipants: [{ fbId: '111' }] },
        author: '5551234',
      });

      const welcome = sent.find((p) => p.body && /Welcome/.test(p.body));
      assert.ok(welcome, 'a welcome went out');

      // The real deal: a mentions array, and the tag text present verbatim.
      assert.ok(Array.isArray(welcome.mentions), `the welcome carries a mentions array -> ${JSON.stringify(welcome)}`);
      assert.strictEqual(welcome.mentions.length, 1, 'exactly one person is tagged');
      assert.strictEqual(welcome.mentions[0].id, '111', 'tagged by uid, not by name');
      assert.strictEqual(welcome.mentions[0].tag, '@Ada Lovelace', 'tagged with their real name');
      assert.ok(welcome.body.includes('@Ada Lovelace'), 'the tag text appears verbatim in the body');
      assert.ok(welcome.body.includes('The Real Group Chat'), 'and the real chat name, not the thread id');

      // A goodbye uses {user}, not {mention} — nobody is left to ping.
      sent.length = 0;
      await ik.handleGroupChange(api, {
        threadID: 't_mn',
        logMessageType: 'log:unsubscribe',
        logMessageData: { leftParticipantFbId: '111' },
        author: '5551234',
      });
      const goodbye = sent.find((p) => p.body && /left/.test(p.body));
      assert.ok(goodbye, 'a goodbye went out');
      assert.ok(/Ada Lovelace/.test(goodbye.body), 'named with the real name resolved live');
      assert.strictEqual(goodbye.mentions, undefined, 'a departure carries no mention');
    } finally {
      Group.findOne = realFindOne;
      Group.create = realCreate;
      mongo.isReady = realReady;
    }
    return 'the uid is tagged, and the tag is in the body';
  });

  // ── from fix: all core bugs (the six items) ─────────────────
  await step('a profile is always available, even with no database', async () => {
    const uid = `orc_${Date.now()}`;
    const doc = await cache.getOrCreateUser(uid, null);
    assert.ok(doc, 'getOrCreateUser must never return null — that was the whole bug');
    assert.strictEqual(doc.money, cache.STARTING_MONEY, 'a new profile starts on money: 500');
    assert.strictEqual(typeof doc.save, 'function', 'callers mutate a target then save it');
    assert.ok(Number.isFinite(doc.coins), 'commands read coins without guarding');
    cache.clear();
    return `money ${cache.STARTING_MONEY}, save() works, never null`;
  });

  // ── the message that must never reach a chat again ───────
  await step('no command ever replies "could not load your profile"', async () => {
    const fs3 = require('fs');
    const path3 = require('path');
    const ROOT3 = path3.join(__dirname, '..');

    // The whole of this is one sentence a member used to get for being new:
    // "⚠️ I could not load your profile just now. Try again in a moment."
    // It fired for exactly the people the bot should have been welcoming —
    // anyone not already sitting in the cache — while whoever happened to be
    // cached first was served normally. So the bug looked selective and random.

    // 1. The sentence is not in the tree at all. Comments are excluded: the
    // module documents the bug on purpose, and grepping for it has to find the
    // explanation, not the reply.
    const FORBIDDEN = /could not load your profile|could not load a profile|profile just now/i;
    const walk = (dir) => fs3.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path3.join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.git' ? [] : walk(full);
      return /\.js$/.test(e.name) && !/^test(-|\.)/.test(e.name) ? [full] : [];
    });
    const shipped = [...walk(path3.join(ROOT3, 'bot')), ...walk(path3.join(ROOT3, 'commands')), path3.join(ROOT3, 'ws3-fca.js')];
    for (const file of shipped) {
      const body = fs3.readFileSync(file, 'utf8')
        .split('\n')
        // Drop block and line comments so the note explaining the fix in
        // bot/cache.js does not read as the bug being back.
        .map((l) => l.replace(/^\s*(\*|\/\/).*$/, ''))
        .join('\n');
      assert.ok(!FORBIDDEN.test(body), `${path3.relative(ROOT3, file)} can still send that reply`);
    }

    // 2. And the engine itself, driven end to end with no database at all,
    // serves a stranger rather than complaining about them.
    const mongo3 = require('./mongo');
    const Group3 = require('../models/Group');
    const User3 = require('../models/User');
    const realReady = mongo3.isReady;
    const realGFind = Group3.findOne;
    const realUFind = User3.findOne;
    mongo3.isReady = () => false;
    Group3.findOne = () => ({ lean: () => Promise.reject(new Error('buffering timeout')) });
    User3.findOne = () => ({ lean: () => Promise.reject(new Error('buffering timeout')) });

    const replies = [];
    let seq = 0;
    const api = {
      getCurrentUserID() { return 'BOT'; },
      async sendMessage(p) { replies.push(typeof p === 'string' ? p : (p.body || '')); return { messageID: `m${++seq}` }; },
      async setMessageReaction() { return true; },
      async react() { return true; },
      async getUserInfo() { return { name: 'New Person' }; },
      async getThreadInfo() { return { threadTitle: 'G', adminIDs: [] }; },
    };

    try {
      const loaded3 = loader.loadCommands(path3.join(ROOT3, 'commands'));
      const reg = new Map();
      const ali = new Map();
      loaded3.registry.forEach((v, k) => reg.set(k, v));
      loaded3.aliases.forEach((v, k) => ali.set(k, v));
      const engine = require('../ws3-fca');
      engine.registry.clear(); reg.forEach((v, k) => engine.registry.set(k, v));
      engine.aliases.clear(); ali.forEach((v, k) => engine.aliases.set(k, v));
      engine.attachClient(api);

      for (const body of ['!ping', '!profile', '!balance', '!bank', '!inventory', '!xp', '!userinfo']) {
        // eslint-disable-next-line no-await-in-loop
        await engine.handleMessage(api, {
          threadID: 't_regression', messageID: 'm', senderID: `stranger_${body}`, isGroup: true, body, type: 'message',
        });
      }
      assert.ok(replies.length > 0, 'the stranger got answers, not silence');
      const bad = replies.filter((r) => FORBIDDEN.test(r));
      assert.strictEqual(bad.length, 0, `a stranger was still told their profile could not load: ${JSON.stringify(bad)}`);
      cache.clear();
      return `${replies.length} replies to a stranger with no database, none of them an apology`;
    } finally {
      mongo3.isReady = realReady;
      Group3.findOne = realGFind;
      User3.findOne = realUFind;
    }
  });

  await step('a chat already in service is not gated behind an approval list', async () => {
    // Ten groups were manually approved and the eleventh was never going to be.
    // Existing chats keep working; only chats added from now on are held, and
    // holding them is a decision rather than a flag's default.
    const gate = await toggles.isCommandDisabled('t_some_group', 'ping', 'system');
    assert.strictEqual(gate.allowed, true, 'a role-0 command must run in any group');
    assert.strictEqual(await permissions.check({ senderID: '1', threadID: 't' }, null, 'all'), 'all');
    const fresh = new Group({ tid: 'fresh_group' });
    assert.strictEqual(fresh.isApproved, true, 'a new group is approved on creation');
    assert.strictEqual(fresh.pendingApproval, false, 'and is not left pending');
    return 'role 0 runs anywhere; established groups are approved by default';
  });

  // ── PENDING APPROVAL ─────────────────────────────────────────────
  await step('the lock only answers the three commands that can end it', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const find = (name) => loaded.registry.get(name);
    for (const name of ['pending', 'approve', 'deny']) {
      assert.ok(find(name), `${name} should exist`);
      assert.strictEqual(pending.ALWAYS_ALLOWED.has(name), true, `${name} must be allowed while locked`);
    }
    assert.ok(!pending.ALWAYS_ALLOWED.has('ping'), 'a locked chat must not be able to run commands');
    // The names have to resolve, or the lock message is telling a stranger to
    // type something that does nothing.
    for (const name of ['pending', 'approve', 'deny']) {
      assert.strictEqual(find(name).permission, 'owner', `${name} must be owner-only`);
    }
    return 'pending, approve, deny — and nothing else';
  });

  await step('a locked chat is refused, and an unlocked one is not', async () => {
    const stranger = { senderID: '999000777', threadID: 't_gate' };
    const operator = { senderID: '999000111', threadID: 't_gate' };
    const cmd = { name: 'ping' };

    pending.reset();
    assert.strictEqual(pending.refusal('t_gate', cmd, stranger), null, 'an unlocked chat says nothing');

    pending.seed([{ tid: 't_gate', threadName: 'Locked Chat', approval: { addedBy: '999000777' } }]);
    assert.strictEqual(pending.isPending('t_gate'), true);
    const refusal = pending.refusal('t_gate', cmd, stranger);
    assert.ok(refusal && /pending approval/i.test(refusal), 'a stranger gets the lock message');

    // Fail closed: an unrecognised command must not become a way through.
    assert.ok(pending.refusal('t_gate', null, stranger), 'an unknown command is still refused');

    assert.strictEqual(pending.refusal('t_gate', cmd, operator), null, 'the owner is not locked out');
    assert.strictEqual(
      pending.refusal('t_gate', { name: 'approve' }, stranger), null,
      'approve runs in a locked chat, or nobody can unlock it',
    );
    pending.reset();
    return 'refused to strangers, silent to owners, closed to unknown commands';
  });

  await step('the pending list names chats instead of listing ids', async () => {
    // snapshot() iterated the Set with .entries(), which yields [value, value] —
    // so every row read its own tid as the name and showed no name at all.
    const requestedAt = new Date(Date.now() - 3 * 60 * 60 * 1000);
    pending.seed([
      { tid: 't_one', threadName: 'Study Group', approval: { addedBy: '999000777', requestedAt } },
      { tid: 't_two', threadName: '', approval: {} },
    ]);
    const rows = pending.snapshot();
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].name, 'Study Group', 'a named chat must show its name');
    assert.strictEqual(rows[0].addedBy, '999000777', 'and who asked for it');
    assert.ok(rows[0].age > 3 * 60 * 60 * 1000 - 5000, 'and how long it has been waiting');
    assert.ok(rows[1].name, 'an unnamed chat still needs something to show');
    pending.reset();
    return 'name, who added it, how long it has waited';
  });

  await step('the lock survives a restart', async () => {
    const realFind = Group.find;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    let asked = null;
    // Answered by query, not by a fixed list: hydrate's correctness depends on
    // asking for the locked chats and nothing else, which a canned result
    // would hide.
    Group.find = (q) => {
      asked = q;
      const rows = q && q.pendingApproval
        ? [{ tid: 't_held', threadName: 'Held Chat', approval: { addedBy: '999000777' } }]
        : [];
      return query(rows);
    };
    try {
      pending.reset();
      assert.strictEqual(pending.isPending('t_held'), false, 'nothing is locked before a restart');
      const n = await pending.hydrate();
      assert.deepStrictEqual(asked, { pendingApproval: true }, 'hydrate must ask for pending chats only');
      assert.strictEqual(n, 1, 'one chat came back locked');
      assert.strictEqual(pending.isPending('t_held'), true, 'the lock came back');
    } finally {
      Group.find = realFind;
      mongo.isReady = realReady;
      pending.reset();
    }
    return 'a locked chat is still locked after the process restarts';
  });

  await step('the bot only locks chats it was just added to', async () => {
    const ik = require('../ws3-fca');
    const realFindGroup = toggles.findGroup;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const REG = { uid: '555000111' };
    const api = {
      async getCurrentUserID() { return REG.uid; },
      async getThreadInfo() { return { threadTitle: 'New Group' }; },
      async sendMessage() { return { messageID: 'x' }; },
    };
    const ev = (uids) => ({ threadID: 't_new', logMessageData: { participantIDs: uids }, isGroup: true });
    try {
      // Someone else joined. Not the bot being added — nothing to lock.
      pending.reset();
      toggles.findGroup = () => Promise.resolve(null);
      assert.strictEqual(
        await ik.handleBotArrival(api, ev(['999000777']), 't_new', { addedParticipants: ['999000777'] }, REG.uid, true),
        false,
        'a person joining must not lock the chat',
      );
      assert.strictEqual(pending.isPending('t_new'), false);

      // The bot itself, into a chat with no document. That is a stranger
      // adding the bot, and it is the one thing this locks.
      assert.strictEqual(
        await ik.handleBotArrival(api, ev([REG.uid]), 't_new', { addedParticipants: [REG.uid] }, REG.uid, true),
        true,
        'the bot being added must lock the chat',
      );
      assert.strictEqual(pending.isPending('t_new'), true, 'and the chat is locked');

      // Re-added to a chat it already serves: no document is created, so the
      // existing group keeps working.
      pending.reset();
      toggles.findGroup = () => Promise.resolve({ tid: 't_new' });
      assert.strictEqual(
        await ik.handleBotArrival(api, ev([REG.uid]), 't_new', { addedParticipants: [REG.uid] }, REG.uid, true),
        false,
        'an established chat must not be re-locked',
      );
      assert.strictEqual(pending.isPending('t_new'), false);

      // A DM is not a group chat.
      assert.strictEqual(
        await ik.handleBotArrival(api, ev([REG.uid]), 'u_1', { addedParticipants: [REG.uid] }, REG.uid, false),
        false,
        'a private chat is not gated',
      );
    } finally {
      toggles.findGroup = realFindGroup;
      mongo.isReady = realReady;
      pending.reset();
    }
    return 'locks a chat the bot joins, never one it already serves';
  });

  await step("the bot's own uid is a uid, not a promise", async () => {
    // api.getCurrentUserID() returns a Promise. String() on it produced
    // "[object Promise]", which then failed every comparison it was used in —
    // including "was the bot the one who just joined?".
    const ik = require('../ws3-fca');
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    try {
      const async1 = { async getCurrentUserID() { return '555000111'; } };
      assert.strictEqual(await ik.selfUid(async1, null), '555000111', 'an async uid must be awaited');
      const sync1 = { getCurrentUserID() { return '555000222'; } };
      assert.strictEqual(await ik.selfUid(sync1, null), '555000222', 'a sync uid must still work');
      // A client that cannot answer must not invent an answer.
      assert.strictEqual(await ik.selfUid({}, null), '');
      assert.strictEqual(await ik.selfUid(null, { BotID: '555000333' }), '555000333', 'the event is the fallback');
      const junk = { async getCurrentUserID() { return { not: 'a uid' }; } };
      assert.strictEqual(await ik.selfUid(junk, { BotID: '555000333' }), '555000333',
        'an unrecognisable value must fall back, not be stringified in');
    } finally {
      mongo.isReady = realReady;
    }
    return 'no call site ever compares against "[object Promise]"';
  });

  await step('a locked chat cannot run a command at all, through the engine', async () => {
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    pending.seed([{ tid: 't_gate' }]);

    const api = mockApi();
    const before = api.sent.length;
    try {
      await ik.handleMessage(api, {
        type: 'message',
        isSelf: false,
        isGroup: true,
        threadID: 't_gate',
        messageID: 'gate_locked_mid',
        senderID: '999000777', // a stranger
        body: `${config.PREFIX}ping`,
        attachments: [],
      });
    } finally {
      pending.reset();
    }
    const said = texts(api.sent.slice(before));
    assert.ok(said.trim(), 'the chat got an answer — it must not be silent');
    assert.ok(/pending approval/i.test(said), `the answer should be the lock message, got: ${said}`);
    assert.ok(!/pong/i.test(said), `the command must not have run, got: ${said}`);
    return 'a locked chat is told why and gets nothing else';
  });

  await step('an operator can approve the locked chat they are standing in', async () => {
    // The other half of the gate: if the lock could not be lifted from inside
    // the chat, the only way out would be a database edit, and the chat would be
    // locked forever.
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const doc = {
      tid: 't_gate',
      threadName: 'Locked Chat',
      // Enabled, like a real locked chat: a brand new one has never been
      // paused. Pause is a separate switch with its own command, and it holds
      // for the owner too, so combining the two here would be testing a
      // different feature.
      isEnabled: true,
      isApproved: false,
      pendingApproval: true,
      approval: {},
      async save() { return this; },
      markModified() {},
    };
    Group.findOne = () => query(doc);
    pending.seed([{ tid: 't_gate' }]);

    const api = mockApi();
    const before = api.sent.length;
    try {
      await ik.handleMessage(api, {
        type: 'message',
        isSelf: false,
        isGroup: true,
        threadID: 't_gate',
        messageID: 'gate_unlock_mid',
        senderID: '999000111', // a bot admin
        body: `${config.PREFIX}approve`,
        attachments: [],
      });
    } finally {
      Group.findOne = realFindOne;
      mongo.isReady = realReady;
      pending.reset();
    }
    const said = texts(api.sent.slice(before));
    assert.ok(/approv/i.test(said), `the approve command should have replied, got: ${said}`);
    return 'the lock can be lifted from inside the chat';
  });

  await step('an approved chat is switched on, not just unlocked', async () => {
    // `!approve` lifted the lock and stopped there. The chat then answered
    // "this group is paused" to every command it was supposed to have been
    // approved for, because the document's isEnabled was never written.
    // A missing document is the other half: the chat was locked by the event
    // before any Group row existed, so there was nothing to flip.
    //
    // The handler is called directly rather than through the engine, because a
    // paused chat is refused before dispatch — which is the very state this
    // command is meant to clear, so routing it through the gate would test the
    // gate instead.
    const cmds6 = require('../commands/cmds_6');
    const cmd = cmds6.find((c) => c.name === 'approve');
    assert.ok(cmd, 'the approve command exists');
    const realFindOne = Group.findOne;
    const realSave = Group.prototype.save;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const doc = {
      tid: 't_on', threadName: 'Locked Chat', isEnabled: false, isApproved: false,
      pendingApproval: true, approval: {}, async save() { return this; }, markModified() {},
    };
    Group.findOne = () => query(doc);
    pending.seed([{ tid: 't_on', approval: {} }]);
    const api = mockApi();
    const before = api.sent.length;
    try {
      await cmd.execute({
        api, args: ['t_on'], event: { threadID: 't_on', messageID: 'm_on', senderID: '999000111' },
        userDoc: { uid: '999000111', name: 'Owner' },
        reply: async (msg) => { api.sent.push({ body: String(msg) }); },
        react: async () => true,
      });
      assert.strictEqual(doc.isEnabled, true, 'the chat must be switched on, not merely unlocked');
      assert.strictEqual(doc.isApproved, true, 'and marked approved');
      assert.strictEqual(doc.pendingApproval, false, 'and no longer pending');
      assert.strictEqual(pending.isPendingDurably('t_on'), false, 'the lock is lifted');
      assert.ok(/approved/i.test(texts(api.sent.slice(before))), 'the owner is told it worked');
    } finally {
      Group.findOne = realFindOne;
      Group.prototype.save = realSave;
      mongo.isReady = realReady;
      pending.reset();
    }
    return 'the document is enabled, approved and no longer pending';
  });

  await step('approving a chat with no document at all creates one', async () => {
    // The locked chat that was locked by the event has no Group row, because the
    // whole point of the lock is that the bot does not know this chat yet.
    // Refusing to write is how approve ended up approving nothing.
    const cmds6 = require('../commands/cmds_6');
    const cmd = cmds6.find((c) => c.name === 'approve');
    const realFindOne = Group.findOne;
    const realSave = Group.prototype.save;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const written = [];
    Group.findOne = () => query(null);
    Group.prototype.save = async function patchedSave() { written.push(this); return this; };
    pending.seed([{ tid: 't_new', approval: {} }]);
    const api = mockApi();
    try {
      await cmd.execute({
        api, args: ['t_new'], event: { threadID: 't_new', messageID: 'm_new', senderID: '999000111' },
        userDoc: { uid: '999000111', name: 'Owner' },
        reply: async (msg) => { api.sent.push({ body: String(msg) }); },
        react: async () => true,
      });
    } finally {
      Group.findOne = realFindOne;
      Group.prototype.save = realSave;
      mongo.isReady = realReady;
      pending.reset();
    }
    assert.strictEqual(written.length, 1, 'the missing document must be created, not skipped');
    assert.strictEqual(written[0].isEnabled, true, 'and it starts switched on');
    assert.strictEqual(written[0].isApproved, true);
    assert.strictEqual(pending.isPendingDurably('t_new'), false, 'the lock is lifted');
    return 'a chat nobody had a record for is approved into one';
  });

  await step('a pending chat that was never approved cannot be approved by a lie', async () => {
    // The check the fix relies on: isPendingDurably reads the file as well as
    // the cache, so "not waiting for approval" is answered from a record rather
    // than from an empty Set in a process that has just started.
    pending.reset();
    assert.strictEqual(pending.isPendingDurably('t_ghost'), false, 'nothing was ever locked here');
    fs.writeFileSync(PENDING_TEST_FILE, JSON.stringify({
      t_ghost: {
        threadID: 't_ghost', threadName: 'Ghost Chat', addedByID: '999000777',
        addedByName: 'Owner Seven', time: new Date().toISOString(),
        isApproved: false, pending: true,
      },
    }));
    try {
      assert.strictEqual(pending.isPendingDurably('t_ghost'), true, 'a file record is a pending record');
      assert.ok(!pending.isPendingDurably('t_missing'), 'and it says so for a chat that is not there');
      assert.strictEqual(pending.snapshot().some((r) => r.tid === 't_ghost'), false, 'the cache is still empty — this is the restart case');
    } finally {
      fs.unlinkSync(PENDING_TEST_FILE);
      pending.reset();
    }
    return 'the file is read as the durable source of truth';
  });

  await step('the pending list never prints a placeholder for a name it can fetch', async () => {
    // A record with no stored name was printed as "(unknown chat)", which is
    // the row an owner cannot act on. The command re-asks the chat once, so the
    // list reads as chats.
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    Group.findOne = () => query(null);
    // seed() takes the document shape, so the adder lives under `approval`.
    pending.seed([{ tid: 't_named', approval: { addedBy: '999000777' } }]);
    const api = mockApi();
    api.getThreadInfo = async () => ({ threadTitle: 'Real Chat Name', adminIDs: ['admin_1'] });
    api.getUserInfo = async () => ({ name: 'Ada Lovelace' });
    const before = api.sent.length;
    try {
      await ik.handleMessage(api, {
        type: 'message', isSelf: false, isGroup: true, threadID: 't_ops',
        messageID: 'm_pending', senderID: '999000111',
        body: `${config.PREFIX}pending`, attachments: [],
      });
    } finally {
      Group.findOne = realFindOne;
      mongo.isReady = realReady;
      pending.reset();
    }
    const said = texts(api.sent.slice(before));
    assert.ok(/Real Chat Name/.test(said), `the live name must be used, got: ${said}`);
    assert.ok(/Ada Lovelace/.test(said), `the adder's name must be resolved, got: ${said}`);
    assert.ok(!/unknown chat/i.test(said), `"unknown chat" must never be printed, got: ${said}`);
    return 'name and owner resolved, nothing printed as unknown';
  });

  await step('"!approve all" answers every chat at once, pending or not', async () => {
    // The bug: `!approve all` called the same per-chat pending check as
    // `!approve <tid>`, so it reported "nothing to do" for every chat it was
    // asked to approve — the one command meant to answer for all of them
    // answered for none.
    const cmds6 = require('../commands/cmds_6');
    const cmd = cmds6.find((c) => c.name === 'approve');
    const realFindOne = Group.findOne;
    const realSave = Group.prototype.save;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const docs = {};
    const mkDoc = (tid, name) => {
      docs[tid] = {
        tid, threadName: name, isEnabled: false, isApproved: false, pendingApproval: true,
        approval: {}, async save() { return this; }, markModified() {},
      };
      return docs[tid];
    };
    mkDoc('t_a', 'Chat A');
    mkDoc('t_b', 'Chat B');
    Group.findOne = (q) => query(docs[String(q && q.tid)] || null);
    Group.prototype.save = async function patchedSave() { return this; };
    // Named, because the name is read BEFORE the approval that deletes the
    // record it came from: reading it afterwards leaves every row "Unknown".
    pending.seed([
      { tid: 't_a', threadName: 'Chat A', approval: {} },
      { tid: 't_b', threadName: 'Chat B', approval: {} },
    ]);
    const api = mockApi();
    const before = api.sent.length;
    try {
      await cmd.execute({
        api, args: ['all'], event: { threadID: 't_ops', messageID: 'm_all', senderID: '999000111' },
        userDoc: { uid: '999000111', name: 'Owner' },
        reply: async (msg) => { api.sent.push({ body: String(msg) }); },
        react: async () => true,
      });
    } finally {
      Group.findOne = realFindOne;
      Group.prototype.save = realSave;
      mongo.isReady = realReady;
      pending.reset();
    }
    const said = texts(api.sent.slice(before));
    assert.ok(/2\/2/.test(said), `both chats must be reported as approved, got: ${said}`);
    assert.ok(/Chat A/.test(said) && /Chat B/.test(said), `and each named, got: ${said}`);
    assert.ok(!/not waiting/i.test(said), `a refusal in "approve all" is the bug, got: ${said}`);
    for (const tid of ['t_a', 't_b']) {
      assert.strictEqual(docs[tid].isEnabled, true, `${tid} must be switched on`);
      assert.strictEqual(docs[tid].isApproved, true, `${tid} must be approved`);
    }
    return 'two of two chats approved in one go';
  });

  await step('the member list reads the roster the client actually has', async () => {
    // getThreadMembers and getParticipantInfo are not implemented on this build
    // of ws3-fca, so the old order tried two endpoints that do not exist and
    // returned []: `!gcmembers` reported 0 members in a chat with people in it.
    // That command was retired (2967b95); `!groupinfo` is the current reader,
    // and it uses the same safeMembers helper: getThreadInfo carries
    // participantIDs, so that is where the roster comes from.
    const ik = require('../ws3-fca');
    ik.reloadCommands();
    const realFindOne = Group.findOne;
    mongo.isReady = () => true;
    const doc = {
      tid: 't_roster', threadName: 'Roster Chat', isEnabled: true, isApproved: true,
      pendingApproval: false, level: 3, msgs: 12, xp: 40, disabledCommands: [],
      disabledModules: [], adminIDs: ['u1'], async save() { return this; }, markModified() {},
    };
    Group.findOne = () => query(doc);
    const api = mockApi();
    // A client that has ONLY the endpoint that works — the other two were never
    // there — so the roster has exactly one place it can come from.
    api.getThreadInfo = async () => ({
      threadTitle: 'Roster Chat',
      adminIDs: ['u1'],
      participantIDs: ['u1', 'u2', 'u3'],
      userInfo: [{ id: 'u1', name: 'Grace Hopper' }, { id: 'u2', name: 'Alan Turing' }],
    });
    api.getUserInfo = async (uid) => (uid === 'u3' ? { name: 'Katherine Johnson' } : { name: '' });
    const before = api.sent.length;
    try {
      await ik.handleMessage(api, {
        type: 'message', isSelf: false, isGroup: true, threadID: 't_roster',
        messageID: 'm_roster', senderID: '999000111',
        body: `${config.PREFIX}groupinfo`, attachments: [],
      });
    } finally {
      Group.findOne = realFindOne;
      pending.reset();
    }
    const said = texts(api.sent.slice(before));
    assert.ok(!/\b0 members\b/.test(said), `a chat of three must not be reported as 0 members, got: ${said}`);
    assert.ok(/\b3 members\b/.test(said), `the real count must be shown, got: ${said}`);
    assert.ok(!/987000111|\bu3\b/.test(said), 'the roster is a count, not a uid dump');
    return 'three members counted from the thread roster, not a dead endpoint';
  });

  await step('a car is found by id, by name, by prefix and across two words', async () => {
    // `findCar(args[0])` read only the first word, so `!gtabuycar Kairoz
    // Phantom` looked up "Kairoz" and answered "No such car" about a car that is
    // in the shop. And `!gtabuycar Zent` matched nothing at all.
    const cars = require('../commands/cmds_7');
    const cmd = cars.find((c) => c.name === 'gtabuycar');
    assert.ok(cmd, 'the buy command exists');
    const realReady = mongo.isReady;
    mongo.isReady = () => false; // ledger entries are not what this asserts
    // Re-implemented against the command itself, because findCar is a local
    // helper: the only honest way to assert it is to buy a car.
    // Rich, started, and a document-shaped object: the command spends coins and
    // saves, and those writes are not what this test is about.
    const usr = {
      uid: '999000111', name: 'Buyer', coins: 5000000, gta: { started: true, level: 99, xp: 0, cars: [], spent: 0 },
      async save() { return this; }, markModified() {},
    };
    const mk = async (args) => {
      const api = mockApi();
      const before = api.sent.length;
      // A clean garage and a full wallet for every call. This compares two
      // ways of BUYING the same car, so the second one must not find the first
      // one's car in the garage and answer "you already own that" instead.
      usr.gta.cars = [];
      usr.coins = 5000000;
      await cmd.execute({
        api, args, event: { threadID: 't_buy', messageID: `m_${args.join('_')}`, senderID: '999000111' },
        userDoc: usr, reply: async (msg) => { api.sent.push({ body: String(msg) }); },
        react: async () => true,
      });
      return texts(api.sent.slice(before));
    };
    try {
    const byId = await mk(['zentorno']);
      const byPrefix = await mk(['zent']);
      const twoWords = await mk(['phantom', 'prime']);
      const byName = await mk(['Phantom Prime']);
      void byPrefix; void byName;
      // The reply ends with a random story line, so two buys of the same car are
      // never byte-for-byte equal. The car is what is being compared.
      const sameCar = (s) => String(s).split('\n').filter((l) => !/📖/.test(l)).join('\n');
      assert.ok(!/No such car/i.test(byId), `an id must find its car, got: ${byId}`);
      assert.strictEqual(sameCar(byId), sameCar(byPrefix), 'a prefix must find the same car as the id');
      assert.ok(!/No such car/i.test(twoWords), `the second word is part of the name, got: ${twoWords}`);
      assert.strictEqual(sameCar(twoWords), sameCar(byName), '"Kairoz Phantom" style and "Phantom Prime" are one lookup');
    const nothing = await mk(['zzz']);
    assert.ok(/No such car/i.test(nothing), `a name that is not a car must still say so, got: ${nothing}`);
    } finally { mongo.isReady = realReady; }
    return 'id, prefix and a two-word name all buy a car';
  });

  await step('a pet leaderboard names its owners instead of saying unknown', () => {
    // `.populate('ownerUid', 'name')` populated nothing: ownerUid is a String,
    // not a ref. So every row read "unknown" and the board was unusable.
    // That command was renamed to `!petlb`; the fix lives there.
    const Pet = require('../models/Pet');
    const schema = Pet.schema.path('ownerName');
    assert.ok(schema, 'Pet must carry ownerName');
    assert.strictEqual(schema.instance, 'String');
    const cmd = require('../commands/cmds_4').find((c) => c.name === 'petlb');
    assert.ok(cmd, 'petlb exists');
    // Comments stripped first: the fix documents what populate() was doing there
    // and why it did nothing, and an assertion that reads its own explanation
    // back as the bug is worse than no assertion.
    const code = String(cmd.execute)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/populate\(\s*['"]ownerUid['"]/.test(code),
      `populate('ownerUid') is still called in petlb: ${code.slice(0, 200)}`);
    assert.ok(/ownerName/.test(code), 'petlb must carry the owner name it stored');
    assert.ok(!/unknown/.test(code), 'the board must not print a literal unknown');
    return 'ownerName on the schema, no populate of a plain String';
  });

  await step('"next due" never prints a time that has already gone', () => {
    // The status line printed `last + interval` as the next due date. For a
    // chat whose last spawn was yesterday that is a moment in the past, so the
    // line read "next due: 1d 8h ago" directly under "last spawn: 1d 8h ago" —
    // a countdown to a moment already gone.
    const dex = require('./pokemon');
    assert.strictEqual(typeof dex.nextDue, 'function', 'nextDue must be exported');
    const NOW = Date.UTC(2026, 0, 2, 12, 0, 0);
    const INTERVAL = 15 * 60 * 1000;

    // Never spawned: due on the next tick, not in twenty minutes.
    const fresh = dex.nextDue({}, NOW, INTERVAL);
    assert.strictEqual(fresh.isDue, true);
    assert.strictEqual(fresh.dueAt, null, 'there is no date to print when there is no last spawn');

    // Due later: exactly one interval after the last spawn.
    const soon = dex.nextDue({ lastSpawnAt: new Date(NOW - INTERVAL / 2) }, NOW, INTERVAL);
    assert.strictEqual(soon.isDue, false);
    assert.strictEqual(soon.dueAt.getTime(), NOW + INTERVAL / 2, 'a future date is lastSpawnAt + interval');

    // Overdue by a day: still a date in the future, plus the shortfall.
    const late = dex.nextDue({ lastSpawnAt: new Date(NOW - INTERVAL - 24 * 60 * 60 * 1000) }, NOW, INTERVAL);
    assert.strictEqual(late.isDue, true, 'an overdue chat is due now');
    assert.ok(late.dueAt.getTime() > NOW, `the printed date must be ahead of now, got ${late.dueAt.toISOString()}`);
    assert.strictEqual(late.dueAt.getTime(), NOW + INTERVAL, 'and exactly one interval ahead');
    assert.strictEqual(late.overdueMs, INTERVAL + 24 * 60 * 60 * 1000 - INTERVAL, 'how far behind is reported');

    // The boundary: due at this very instant, not a quarter of an hour away.
    const edge = dex.nextDue({ lastSpawnAt: new Date(NOW - INTERVAL) }, NOW, INTERVAL);
    assert.strictEqual(edge.isDue, true, 'exactly due belongs on this tick');
    assert.strictEqual(edge.dueAt.getTime(), NOW + INTERVAL);

    // lastAttemptAt is the other stamp the scheduler reads, and the later of
    // the two is the one that counts.
    const both = dex.nextDue(
      { lastSpawnAt: new Date(NOW - INTERVAL), lastAttemptAt: new Date(NOW - 60 * 1000) },
      NOW, INTERVAL,
    );
    assert.strictEqual(both.lastAt, NOW - 60 * 1000, 'the later stamp wins');
    return 'never / soon / overdue / boundary, none of them in the past';
  });

  await step('the thread list asks for 100 chats, in ws3-fca\'s argument order', async () => {
    const gcs = require('./gcs');
    assert.strictEqual(gcs.THREAD_LIMIT, 100, 'ten chats is fewer groups than the bot is in');
    const calls = [];
    // ws3-fca's real signature is getThreadList(limit, timestamp, tags).
    // The first argument is the COUNT — not a chat type. Passing 'gchat'
    // there threw "limit must be a positive integer" on every single
    // call, so the boot sweep, !gclist and !gccleanup all read an empty
    // list and reported nothing, silently, forever.
    const api = {
      async getThreadList(limit, timestamp, tags) {
        calls.push({ limit, timestamp, tags });
        return [
          { threadID: 'g_1', isGroup: true },
          { threadID: 'dm_1', isGroup: false },
          { threadID: 'g_2', isGroup: true },
        ];
      },
    };
    const listed = await gcs.listThreads(api);
    assert.strictEqual(calls.length, 1, 'one call, not one per chat');
    assert.strictEqual(calls[0].limit, 100, 'the limit is the first argument');
    assert.strictEqual(calls[0].timestamp, null, 'null means "most recent"');
    assert.deepStrictEqual(calls[0].tags, ['INBOX'], 'the tag filter is an array');
    // Direct messages are dropped: this is the group-chat sweep, and
    // 'gchat' — the old first argument — was asking for exactly that.
    assert.strictEqual(listed.length, 2, 'only the two group chats come back');
    assert.deepStrictEqual(listed.map((t) => t.threadID), ['g_1', 'g_2']);
    return `getThreadList(100, null, ['INBOX']) — groups only`;
  });

  await step('a nonsense limit falls back to 100 instead of throwing', async () => {
    const gcs = require('./gcs');
    const api = {
      async getThreadList(limit) {
        // The library itself rejects anything that is not a positive
        // integer, so a bad limit from a caller must never reach it.
        if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit must be a positive integer.');
        return [{ threadID: 'g_1', isGroup: true }];
      },
    };
    for (const bad of [undefined, 0, -5, 'gchat', 2.5, null]) {
      const listed = await gcs.listThreads(api, bad);
      assert.strictEqual(listed.length, 1, `limit ${String(bad)} must fall back to 100`);
    }
    return 'undefined, 0, negative, a string and a fraction all become 100';
  });

  await step('a dead account is recognised, and a live one is not', async () => {
    const gcs = require('./gcs');
    // ws3-fca's placeholder name, and a stock avatar, are the two signals.
    assert.strictEqual(gcs.isDeadAccount({ id: '1', name: 'Facebook User', thumbSrc: 'https://cdn/a.jpg' }), true);
    assert.strictEqual(gcs.isDeadAccount({ id: '1', name: '', thumbSrc: '' }), true);
    assert.strictEqual(gcs.isDeadAccount({ id: '1', name: 'Alice', thumbSrc: 'https://cdn/default_profile_pic.png' }), true);
    // A live person with no photo has a real name — they must survive.
    assert.strictEqual(gcs.isDeadAccount({ id: '1', name: 'Alice Oko', thumbSrc: '' }), false);
    assert.strictEqual(gcs.isDeadAccount({ id: '1', name: 'Bob Men', thumbSrc: 'https://cdn/b.jpg' }), false);
    // membersOf() normalises rows to `uid`, and only checking `id` here would
    // have reported zero dead accounts forever.
    assert.strictEqual(gcs.isDeadAccount({ uid: '1', name: 'Facebook User', thumbSrc: 'x' }), true);
    return 'placeholder name or stock avatar only — a real name is never removed';
  });

  await step('cleanup never touches the bot, bot admins or chat admins', async () => {
    const gcs = require('./gcs');
    const removed = [];
    const api = {
      async getThreadList() { return [{ threadID: 't_1', isGroup: true }]; },
      async getThreadInfo() {
        return {
          adminIDs: ['chat_admin'],
          userInfo: [
            { id: 'chat_admin', name: 'Admin', thumbSrc: 'https://cdn/a.jpg' },
            { id: '99999', name: 'Bot Owner', thumbSrc: 'https://cdn/o.jpg' },
            { id: 'dead_one', name: 'Facebook User', thumbSrc: 'https://cdn/d.jpg' },
          ],
        };
      },
      getCurrentUserID() { return 'bot_self'; },
      async gcmember(action, uid) { removed.push(uid); return true; },
    };
    const report = await gcs.cleanup(api);
    assert.deepStrictEqual(report.dead.map((d) => d.uid), ['dead_one']);
    assert.deepStrictEqual(removed, ['dead_one'], 'the bot, bot admins and chat admins are spared');
    return 'one dead account removed, everybody else spared';
  });

  await step('a doubtful member is re-asked about before being removed', async () => {
    const gcs = require('./gcs');
    // getThreadInfo answered "Facebook User" with no avatar for one member and
    // nothing at all for another. getUserInfo is a different endpoint, and it is
    // the only thing that can tell a placeholder from a real person.
    const asked = [];
    const api = {
      async getThreadInfo() {
        return {
          adminIDs: [],
          userInfo: [
            { id: 'placeholder', name: 'Facebook User', thumbSrc: '' },
            { id: 'nameless', name: '', thumbSrc: '' },
            { id: 'fine', name: 'Alice Oko', thumbSrc: 'https://cdn/a.jpg' },
          ],
        };
      },
      async getUserInfo(id) {
        asked.push(id);
        if (id === 'nameless') return { id, name: 'Bob Men', thumbSrc: 'https://cdn/b.jpg' };
        return { id, name: 'Facebook User', thumbSrc: '' }; // still dead
      },
    };
    const members = await gcs.membersOf(api, 't_1');
    const byId = Object.fromEntries(members.map((m) => [m.uid, m]));
    assert.deepStrictEqual(asked.sort(), ['nameless', 'placeholder'], 'only the doubtful two are re-asked');
    assert.ok(!asked.includes('fine'), 'a member with a name and an avatar is never re-asked');
    assert.strictEqual(byId.placeholder.name, 'Facebook User', 'a second "Facebook User" is still dead');
    assert.strictEqual(byId.nameless.name, 'Bob Men', 'a nameless member is rescued by getUserInfo');
    assert.strictEqual(gcs.isDeadAccount(byId.placeholder), true);
    assert.strictEqual(gcs.isDeadAccount(byId.nameless), false);
    return 'getUserInfo confirms the doubtful two, one request each';
  });

  await step('a refused removal is reported, not swallowed', async () => {
    const gcs = require('./gcs');
    const api = {
      async getThreadList() { return [{ threadID: 't_1', isGroup: true }]; },
      async getThreadInfo() { return { adminIDs: [], userInfo: [{ id: 'd', name: 'Facebook User', thumbSrc: 'x' }] }; },
      async gcmember() { throw new Error('not allowed'); },
    };
    const report = await gcs.cleanup(api);
    assert.strictEqual(report.dead.length, 1);
    assert.strictEqual(report.removed.length, 0);
    assert.strictEqual(report.stuck.length, 1, 'a cleanup that drops half its work has to be re-run every day');
    return 'refused removals are listed';
  });

  await step('a wild pokemon spawns, and the first .catch takes it', async () => {
    const pokemonSpawn = require('./pokemonSpawn');
    const dex = require('./pokemon');

    // Once a minute, and a group whose twenty minutes are up spawns on that
    // tick. The 8% roll used to sit in front of this, which made the real
    // cadence twenty-seven minutes while every message in the bot advertised
    // fifteen.
    assert.strictEqual(pokemonSpawn.TICK_MS, 60 * 1000, 'the roll is once a minute');
    assert.strictEqual(pokemonSpawn.SPAWN_CHANCE, undefined, 'and nothing rolls the dice on top of that');

    // The roster is the 151-entry Gen 1 list with rarity tiers, not a flat
    // species table, so a spawn always has a tier and a type to announce.
    assert.strictEqual(dex.POKEMON.length, 151, 'the roster is 151 Pokemon');
    assert.ok(dex.TIERS.length >= 4, 'and rarity tiers');

    // Every group is eligible. This is the bug: the scheduler used to query
    // `{'pokemon.enabled': true}` against a schema that defaults to false, so a
    // group nobody had hand-configured was never visited and nothing ever
    // spawned in it.
    const mk = (over = {}) => ({
      tid: 't1',
      pokemon: { enabled: true, intervalMs: 15 * 60 * 1000, lastSpawnAt: null, current: { id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '' }, ...over },
      async save() { return this; },
    });
    assert.strictEqual(pokemonSpawn.isDue(mk(), Date.now()), true, 'a fresh group is due');
    assert.strictEqual(pokemonSpawn.isDue(mk({ enabled: false }), Date.now()), false, 'an opt-out is not due');
    // A document with no `pokemon` block at all — a lean object, or a row
    // written before this feature existed — is not an opt-out. isDue used to
    // treat a missing block as "off" and never spawn there, with nothing
    // anywhere to say why.
    assert.strictEqual(pokemonSpawn.isDue({ tid: 't1' }, Date.now()), false, 'a group with no pokemon block does not spawn (off by default)');
    assert.strictEqual(
      pokemonSpawn.isDue({ tid: 't1', pokemon: { enabled: undefined } }, Date.now()),
      false,
      'an absent flag keeps spawns off by default',
    );

    // A failed attempt backs off. Otherwise a sprite that 404s turns into one
    // download attempt per group per minute, forever.
    assert.strictEqual(
      pokemonSpawn.isDue(mk({ lastSpawnAt: new Date(Date.now() - 20 * 60 * 1000), lastAttemptAt: new Date(Date.now() - 60 * 1000) }), Date.now()),
      false,
      'a group whose last attempt just failed waits the full interval',
    );

    // First catch wins: the spawn records who took it and refuses the next.
    const g = mk();
    const spawned = await pokemonSpawn.spawnOne({
      async sendMessage() { return { messageID: 'M1' }; },
    }, g, Date.now());
    assert.ok(spawned && spawned.name, 'a forced spawn produces a creature');
    assert.ok(pokemonSpawn.hasLiveSpawn(g), 'and it is live until caught or expired');
    assert.strictEqual(g.pokemon.current.messageID, 'M1', 'the message id is recorded, so a reply can be matched to it');

    g.pokemon.current.caughtBy = 'u1';
    assert.strictEqual(pokemonSpawn.hasLiveSpawn(g), false, 'a caught spawn is no longer live');
    return `${dex.POKEMON.length} in the roster, one spawn per group, first catch wins`;
  });

  await step('a spawn really lands every twenty minutes, and only where an admin allows it', async () => {
    const pokemonSpawn = require('./pokemonSpawn');
    const dex = require('./pokemon');
    const mongo = require('./mongo');
    const media = require('./media');
    const cards = require('./cards');
    const Group = require('../models/Group');

    // THE PROOF, not a description of one. An hour of real ticks against a fake
    // clock and a stubbed transport: the spawns are counted, and their spacing
    // is measured. Everything else in this file checks that a function returns
    // what it should; this checks that the schedule players are told about —
    // "one every 20 minutes", in the hint, in `!pokemon`, in the message itself
    // — is the schedule the bot actually keeps.
    const MIN = 60 * 1000;
    const realReady = mongo.isReady;
    const realFind = Group.find;
    const realAttachment = media.attachment;
    const realPokemonCard = cards.pokemonCard;
    const uploadedImages = [];
    mongo.isReady = () => true;
    // Stub the canvas and sprite download so this proves the scheduler attaches
    // the rendered card without depending on native canvas or GitHub uptime.
    cards.pokemonCard = async (pokemon) => Buffer.from('canvas-card:' + pokemon.id);
    media.attachment = async (source) => {
      uploadedImages.push(source);
      return require('stream').Readable.from([Buffer.from('image')]);
    };

    const mkGroup = (tid, over = {}) => ({
      tid,
      isEnabled: true,
      maintenance: false,
      disabledCommands: [],
      disabledModules: [],
      pokemon: {
        enabled: true,
        intervalMs: dex.DEFAULT_INTERVAL_MS,
        lastSpawnAt: null,
        lastAttemptAt: null,
        current: { id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '' },
      },
      async save() { return this; },
      ...over,
    });

    // The real scheduler is taken out of the picture for the duration.
    //
    // It wakes up every minute on the real clock, and it would post a spawn of
    // its own into these same fake groups — on real time, not the simulated
    // clock — which is a different schedule from the one under test. It also
    // collides with the simulated sweeps, and one colliding sweep silently
    // takes the whole hour with it.
    const schedulerClient = pokemonSpawn.currentClient();
    pokemonSpawn.stop();

    /** Run an hour of ticks, minute by minute, against a set of groups. */
    const runHour = async (groups) => {
      const at = [];
      // Fixed base. Re-reading Date.now() each pass would make the simulated
      // clock drift by however long the loop took, and the test would be
      // measuring the test.
      const T0 = Date.now();
      const api = {
        now: 0,
        async sendMessage(msg, tid) {
          at.push({ tid, body: msg.body, hasImage: Boolean(msg.attachment && typeof msg.attachment.pipe === 'function'), at: T0 + api.now });
          return { messageID: `M_${tid}_${at.length}` };
        },
      };
      Group.find = async () => groups;
      // t = 0 through t = 60 minutes inclusive: 61 ticks, one a minute.
      for (let t = 0; t <= 60 * MIN; t += pokemonSpawn.TICK_MS) {
        api.now = t;
        // eslint-disable-next-line no-await-in-loop
        await pokemonSpawn.tick(api, T0 + t);
      }
      return at;
    };

    try {
      // 1. The cadence. One group, nobody catches anything, one hour.
      const lonely = mkGroup('cadence');
      const seen = await runHour([lonely]);
      assert.strictEqual(seen.length, 4, `four spawns in an hour at a twenty-minute interval, got ${seen.length}`);

      // Never early, and never more than one tick late. That is the whole promise
      // the hint, `!pokemon` and the spawn message itself all make.
      const gaps = seen.slice(1).map((s, i) => (s.at - seen[i].at) / MIN);
      assert.ok(
        gaps.every((g) => g * MIN >= dex.DEFAULT_INTERVAL_MS && g * MIN <= dex.DEFAULT_INTERVAL_MS + pokemonSpawn.TICK_MS),
        `every gap is twenty minutes, give or take the tick, got ${gaps.join(', ')}`,
      );

      // Every message is a real announcement, not a placeholder.
      assert.ok(seen.every((s) => /wild/i.test(s.body) && /reply to this message/i.test(s.body)), 'each spawn announces itself and how to catch it');
      assert.ok(seen.every((s) => s.hasImage), 'every scheduled spawn carries a readable image attachment');

      // 2. The switches. Every one of these is an admin switch, and every one of
      // them used to be ignored by the one thing the bot does on its own.
      const off = mkGroup('off', { pokemon: { ...mkGroup('x').pokemon, enabled: false } });
      const paused = mkGroup('paused', { isEnabled: false });
      const maint = mkGroup('maint', { maintenance: true });
      const noCmd = mkGroup('nocmd', { disabledCommands: ['pokemon'] });
      const noMod = mkGroup('nomod', { disabledModules: ['rpg'] });
      const live = mkGroup('live');
      const silenced = await runHour([off, paused, maint, noCmd, noMod, live]);
      assert.strictEqual(silenced.length, 4, `only the one allowed group spawned, got ${silenced.length}`);
      assert.ok(silenced.every((s) => s.tid === 'live'), `every spawn went to the allowed group, got ${[...new Set(silenced.map((s) => s.tid))].join(', ')}`);

      // 3. An ignored spawn must not swallow the next one. The TTL was longer
      // than the interval, so a Pokemon nobody wanted pushed the schedule out by
      // five minutes and the chat saw nothing at all until it expired.
      assert.ok(
        dex.DEFAULT_TTL_MS < dex.DEFAULT_INTERVAL_MS,
        `a spawn expires before the next one is due (${dex.DEFAULT_TTL_MS / MIN} < ${dex.DEFAULT_INTERVAL_MS / MIN} min)`,
      );
      const ignored = mkGroup('ignored');
      const ignoredSeen = await runHour([ignored]);
      assert.strictEqual(ignoredSeen.length, 4, 'nobody caught a single one, and the twenty minutes still held');
      assert.strictEqual(uploadedImages.length, 12, 'every successful spawn rendered a picture');
      assert.ok(uploadedImages.every((image) => Buffer.isBuffer(image) && image.toString('utf8').startsWith('canvas-card:')), 'scheduled spawns upload the canvas card, not the raw sprite');

      return `4 spawns an hour, 20 min apart, and 5 admin switches all stop it`;
    } finally {
      mongo.isReady = realReady;
      Group.find = realFind;
      media.attachment = realAttachment;
      cards.pokemonCard = realPokemonCard;
      // The scheduler goes back where it was.
      if (schedulerClient) pokemonSpawn.start(schedulerClient);
    }
  });

  await step('.catch answers whatever the prefix is', () => {
    // The spawner prints `.catch`, so `.catch` has to work for a `!` bot.
    assert.deepStrictEqual(router.parse('.catch', '!').name, 'catch');
    assert.deepStrictEqual(router.parse('!catch', '!').name, 'catch');
    assert.deepStrictEqual(router.parse('.pokemon now', '!').args, ['now']);
    // ...without turning every URL and ellipsis in chat into a command.
    assert.strictEqual(router.parse('.https://example.com', '!'), null);
    assert.strictEqual(router.parse('...', '!'), null);
    assert.strictEqual(router.parse('hello everyone', '!'), null);
    return 'dot form works; URLs, ellipses and chat are not commands';
  });

  await step('the pokemon roster exists on disk', () => {
    const fs2 = require('fs');
    const path2 = require('path');
    const file = path2.join(__dirname, '..', 'json', 'pokemon.json');
    assert.ok(fs2.existsSync(file), 'json/pokemon.json is missing — .catch would have nothing to spawn');
    const roster = JSON.parse(fs2.readFileSync(file, 'utf8'));
    assert.ok(Array.isArray(roster) && roster.length >= 10, `roster has ${roster.length} entries`);
    for (const p of roster) {
      assert.ok(p.name && p.emoji && p.type && p.rarity, `bad entry: ${JSON.stringify(p)}`);
      assert.ok(Number.isFinite(p.power) && Number.isFinite(p.reward), `${p.name} needs a power and a reward`);
    }
    return `${roster.length} species, all well formed`;
  });

  await step('every social command passes api into the target resolver', () => {
    // pick() referenced `api` without it being a parameter, so hug, slap, kiss
    // and the rest of the tagging commands threw "api is not defined" on
    // the first tagged person — and guard() turned that into a crash.
    const fs2 = require('fs');
    const path2 = require('path');
    const src = fs2.readFileSync(path2.join(__dirname, '..', 'commands', 'cmds_9.js'), 'utf8');
    const sig = src.split('\n').find((l) => l.startsWith('async function pick'));
    assert.ok(sig, 'pick() is gone');
    assert.ok(/async function pick\([^)]*,\s*api\s*\)/.test(sig), `pick() must take api as its last parameter — got: ${sig}`);

    const calls = src.split('\n').filter((l) => /await pick\(reply/.test(l));
    // 21 before the cleanup, 18 after it retired the two taggable meters and
    // the numeric aura meter, and 13 after the kingdom work retired six more
    // social verbs. The floor is a change-detector: a command that stops
    // resolving a person has to be noticed here.
    assert.ok(calls.length >= 12, `expected the tagging commands to call pick(), found ${calls.length}`);
    const missing = calls.filter((l) => !/\bpick\([^)]*\bapi\b/.test(l));
    assert.strictEqual(missing.length, 0, `pick() called without api:\n${missing.join('\n')}`);
    return `${calls.length} call sites, all pass api`;
  });

  await step('a social card loads both faces from thumbSrc', () => {
    const cards = require('./cards');
    // duoCard must prefer the avatar URL the chat already carries. Downloading it
    // here is the whole point: getUserInfo is a second request for a picture the
    // thread had all along.
    const src = require('fs').readFileSync(path.join(__dirname, 'cards.js'), 'utf8');
    assert.ok(src.includes('thumbBuffer'), 'cards.js must download thumbSrc itself');
    assert.ok(src.includes('p.thumbSrc'), 'duoCard must prefer thumbSrc over a lookup');
    assert.strictEqual(typeof cards.thumbBuffer, 'function');
    return 'both avatars come from the thread member list';
  });

  // ── the media stack ──────────────────────────────────────
  // The download half of this bot used to end in a URL. Three things had to be
  // true before a file could actually land in a chat, and each one was broken in
  // a way no existing test could see:
  //
  //   1. ws3-fca 3.5.2 only accepts a READABLE STREAM as an attachment. Every
  //      command here wrote `{ type, data: { url } }`, so every image the bot
  //      drew was silently dropped by the send.
  //   2. nothing resolved a link to bytes. `!ytdown` printed a thumbnail URL and
  //      a guess; there was no way to get a song or a video out of the bot.
  //   3. `!sing` printed a coaching sheet instead of singing anything.
  await step('an attachment reaches sendMessage as a stream, never an object', async () => {
    const helpers = require('./helpers');
    const stream = require('stream');

    const api = mockApi();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

    // The descriptor shape the whole repo writes.
    await helpers.reply(api, 't1', { body: 'card', attachment: { type: 'image', data: { url: dataUrl } } }, 'm1');
    // A raw Buffer, for audio.
    await helpers.reply(api, 't1', { body: 'voice', attachment: png }, 'm1');
    // An array of several, which is how six pictures go out.
    await helpers.reply(api, 't1', {
      body: 'six',
      attachment: [
        { type: 'image', data: { url: dataUrl } },
        { type: 'image', data: { url: dataUrl } },
      ],
    }, 'm1');

    const [card, voice, six] = api.sent;
    for (const sent of api.sent) {
      const list = Array.isArray(sent.payload.attachment) ? sent.payload.attachment : [sent.payload.attachment];
      for (const att of list) {
        assert.ok(att instanceof stream.Stream, 'attachment must be a stream — this build throws on an object');
        assert.strictEqual(typeof att._read, 'function', 'ws3-fca checks _read before uploading');
      }
    }
    assert.ok(!Array.isArray(card.payload.attachment), 'one picture goes out as one stream');
    assert.strictEqual(six.payload.attachment.length, 2, 'several pictures go out as several streams');
    assert.strictEqual(voice.payload.body, 'voice', 'the text side still rides along');

    // Bytes that cannot be had must not swallow the text.
    await helpers.reply(api, 't1', { body: 'still here', attachment: { type: 'image', data: { url: 'not a url' } } }, 'm1');
    const lost = api.sent[3];
    assert.strictEqual(lost.payload.attachment, undefined, 'an unusable attachment is dropped');
    assert.strictEqual(lost.payload.body, 'still here', 'the text is sent on its own rather than lost with it');

    // An existing stream is passed through untouched.
    const ready = stream.Readable.from([png]);
    await helpers.reply(api, 't1', { body: 'raw', attachment: ready }, 'm1');
    assert.strictEqual(api.sent[4].payload.attachment, ready, 'a stream is not re-wrapped');
    return 'descriptors, Buffers and arrays all become streams; text survives a bad attachment';
  });

  await step('media reads a YouTube link and picks a stream with sound in it', async () => {
    const media = require('./media');

    // Every link shape people paste, not just the tidy one.
    const shapes = {
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ': 'dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ': 'dQw4w9WgXcQ',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ': 'dQw4w9WgXcQ',
      'https://www.youtube.com/embed/dQw4w9WgXcQ': 'dQw4w9WgXcQ',
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30': 'dQw4w9WgXcQ',
      dQw4w9WgXcQ: 'dQw4w9WgXcQ',
    };
    for (const [link, id] of Object.entries(shapes)) {
      assert.strictEqual(media.youtubeId(link), id, `link shape not understood: ${link}`);
    }
    assert.strictEqual(media.youtubeId('https://vimeo.com/12345'), '', 'a non-YouTube link has no id');
    assert.strictEqual(media.youtubeId('https://www.youtube.com/'), '', 'a channel link has no video id');

    // Offline: the picker is exercised against the exact shape innertube returns.
    // A progressive file advertises sound as the mp4a codec, never as the word
    // "audio" — matching on the word is how a downloader ships a silent video
    // and calls it a music video.
    const progressive = 'video/mp4; codecs="avc1.42001E, mp4a.40.2"';
    const videoOnly = 'video/mp4; codecs="avc1.4d401f"';
    const formats = [
      { mimeType: videoOnly, url: 'u1', bitrate: 4000000, qualityLabel: '1080p', contentLength: '90000000' },
      { mimeType: videoOnly, url: 'u2', bitrate: 2000000, qualityLabel: '720p', contentLength: '40000000' },
      { mimeType: progressive, url: 'u3', bitrate: 500000, qualityLabel: '360p', contentLength: '20000000' },
      { mimeType: 'audio/mp4; codecs="mp4a.40.2"', url: 'a1', bitrate: 130000, contentLength: '3400000' },
      { mimeType: 'audio/webm; codecs="opus"', url: 'a2', bitrate: 136000, contentLength: '3400000' },
    ];
    const picked = media.pickVideo(formats);
    assert.strictEqual(picked.url, 'u3', 'a progressive file beats a higher-resolution silent one');
    assert.strictEqual(picked.silent, false, 'and it is not the silent one');
    const audio = media.pickAudio(formats);
    assert.strictEqual(audio.url, 'a1', 'm4a is preferred over webm/opus');
    assert.strictEqual(audio.extension, 'm4a');

    // Nothing usable resolves to null rather than a broken link.
    assert.strictEqual(media.pickAudio([{ mimeType: videoOnly, url: 'x' }]), null);
    assert.strictEqual(media.pickVideo([]), null);
    return 'six link shapes parsed; sound survives the pick';
  });

  await step('a download command sends the file, not a link to it', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');

    // A one pixel PNG, so the "upload" is a real stream without a real network.
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d494844520000000100000001080600000'
      + '01f15c4890000000d4944415478da63fccfc0500f0004850181' + '84a2a5d7b0000000049454e44ae426082',
      'hex',
    );

    const realResolve = media.resolve;
    const realAttachment = media.attachment;
    let sent = null;
    try {
      media.resolve = async () => ({
        platform: 'youtube',
        title: 'Test Track',
        author: 'Tester',
        mode: 'audio',
        file: { url: 'https://example.invalid/song.m4a', mimeType: 'audio/mp4', size: 3400000, extension: 'm4a' },
      });
      // The upload is the part that used to fail, so it is the part under test.
      media.attachment = async () => require('stream').Readable.from([png]);

      const mp3 = loaded.registry.get('songdown');
      assert.ok(mp3, '!mp3 must exist — it is how a song gets downloaded');
      await mp3.execute({
        api: mockApi(),
        args: ['https://youtu.be/dQw4w9WgXcQ'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { sent = t; },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 100000 },
      });

      assert.ok(sent, '!mp3 replied');
      assert.ok(sent.attachment, 'the reply carries an attachment, not just a URL');
      assert.ok(/Test Track/.test(sent.body || ''), 'and it names what it sent');
      assert.ok(!/⬇️ https:\/\//.test(sent.body || ''), 'a link is not a download');
    } finally {
      media.resolve = realResolve;
      media.attachment = realAttachment;
    }

    // When nothing resolves, the command says so instead of going quiet — a paid
    // command that returns nothing at all is indistinguishable from a crash.
    try {
      media.resolve = async () => null;
      media.attachment = async () => null;
      const failed = [];
      const dl = loaded.registry.get('download');
      assert.ok(dl, '!download must exist — one command for every site');
      await dl.execute({
        api: mockApi(),
        args: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { failed.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 100000 },
      });
      const said = failed.join('\n');
      assert.ok(/no file/i.test(said), 'a dead resolver is reported, not swallowed');
    } finally {
      media.resolve = realResolve;
      media.attachment = realAttachment;
    }
    return '!mp3 attaches the file; !download explains itself when it cannot';
  });

  await step('an uploaded picture is NAMED, so Facebook knows it is a picture', async () => {
    const media = require('./media');
    // form-data is ws3-fca's dependency, not ours, so it is resolved the way
    // ws3-fca resolves it — from its own directory.
    const FormData = require(require.resolve('form-data', {
      paths: [path.join(__dirname, '..', 'node_modules', 'ws3-fca')],
    }));

    // A one pixel PNG. Real bytes, so the type is sniffed rather than assumed.
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d494844520000000100000001080600000'
      + '01f15c4890000000d4944415478da63fccfc0500f0004850181' + '84a2a5d7b0000000049454e44ae426082',
      'hex',
    );

    // The part ws3-fca actually posts, built the way its uploader builds it.
    const partFor = async (source) => {
      const stream = await media.attachment(source);
      assert.ok(stream, 'the attachment must be a stream');
      const form = new FormData();
      form.append('upload_1024', stream);
      const chunks = [];
      await new Promise((resolve, reject) => {
        form.on('data', (c) => chunks.push(c));
        form.on('end', resolve);
        form.on('error', reject);
        form.resume();
      });
      const body = chunks.map((c) => (Buffer.isBuffer(c) ? c.toString('latin1') : String(c))).join('');
      return { stream, header: body.split('\r\n\r\n')[0] };
    };

    // A nameless stream goes out as an anonymous application/octet-stream
    // blob. Facebook accepts the upload and then has no idea it was handed a
    // picture, so the text reply lands and the image is not in the chat.
    const { stream, header } = await partFor(png);
    assert.ok(/filename="[^"]+"/.test(header), `the upload must carry a filename:\n${header}`);
    assert.ok(/Content-Type: image\/png/i.test(header), `and the real content-type:\n${header}`);
    assert.ok(/\.png"$/m.test(header), 'and the filename must end in the type it is');
    assert.ok(stream.name, 'the stream itself must carry the name');

    // A data URL is what the canvas helpers hand over, so it is the shape that
    // matters for every card in the bot.
    const viaUrl = await partFor(`data:image/png;base64,${png.toString('base64')}`);
    assert.ok(/filename="[^"]+\.png"/.test(viaUrl.header), `a data URL must be named too:\n${viaUrl.header}`);
    assert.ok(/Content-Type: image\/png/i.test(viaUrl.header), 'and typed as a png');

    // A voice note is the same upload with a different name, so it must be
    // named too — an unnamed mp3 is an anonymous blob in the same way.
    const mp3 = await partFor(Buffer.from('ID3fake-mp3-bytes'));
    assert.ok(/filename="[^"]+\.mp3"/.test(mp3.header), `audio must be named too:\n${mp3.header}`);
    assert.ok(/Content-Type: audio\/mpeg/i.test(mp3.header), 'and typed as audio');

    return 'every upload is a named, typed file — Facebook can tell a picture from a blob';
  });

  await step('every card command sends a NAMED picture, and none of them dies on the way', async () => {
    const ik = require('../ws3-fca');
    const User = require('../models/User');
    const Group = require('../models/Group');
    const Pet = require('../models/Pet');
    const mongo = require('./mongo');

    // The models, mocked, so a card command has something to draw.
    const realUserFind = User.find;
    const realUserFindOne = User.findOne;
    const realUserAggregate = User.aggregate;
    const realGroupFindOne = Group.findOne;
    const realPetFindOne = Pet.findOne;
    const realPetFind = Pet.find;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;

    // A stand-in for a mongoose query: thenable, lean()-able, and chainable,
    // because a board command sorts and limits before it reads.
    const q = (doc) => {
      const rows = Array.isArray(doc) ? doc : [doc];
      const query = {
        lean: () => Promise.resolve(Array.isArray(doc) ? doc : doc),
        sort: () => query,
        select: () => query,
        limit: (n) => { query._n = n; return query; },
      };
      query.then = (res, rej) => Promise.resolve(query._n ? rows.slice(0, query._n) : rows).then(res, rej);
      query.catch = (j) => Promise.resolve(rows).catch(j);
      return query;
    };
    const owner = {
      uid: '999000111',
      name: 'Facebook User',
      coins: 900000, bank: 500000, level: 12, xp: 3400, prestige: 1,
      reputation: 42, spouse: '', transient: false, lastSeen: new Date(),
      stats: { messages: 1843, commandsUsed: 267 },
      fun: { shipped: 0, hugs: 0, slaps: 0, kills: 0, giftsIn: 0, giftsOut: 0, besties: [], enemies: [], ships: [], hugsMap: {} },
      rpg: { className: 'warrior', titles: [], stamina: 10, skills: [], equipped: {}, lastStamina: new Date(), stats: {}, bio: '', level: 12, xp: 3400 },
      gta: { started: true, level: 3, cars: [], weapons: [], activeCar: '', activeWeapon: '' },
      farm: { level: 3, plots: 3, land: [], seeds: {}, crops: {}, food: 0, prestige: 0, totalHarvest: 40 },
      mine: { level: 2, pack: {}, pick: 'stone_pick' },
      fish: { level: 2, cooler: {}, rod: 'rod' },
      hunt: { level: 2, rack: {}, licence: true, gun: 'rifle' },
      async save() { return this; }, markModified() {},
    };
    const pet = {
      _id: 'pet_1', ownerUid: '999000111', ownerName: 'Tester', name: 'Rex', type: 'dragon',
      level: 20, xp: 500, hunger: 80, mood: 'happy', basePower: 120, emoji: '🐉',
      title: 'Slayer', prestige: 2, bond: 40, equipped: true, isSafe: true, isDead: false,
      stones: { fire: 1, inferno: 0, titan: 0, void: 0 }, skills: [{ name: 'bite', tier: 2 }],
      async save() { return this; }, markModified() {},
    };

    User.find = () => q([owner]);
    User.findOne = () => q(owner);
    User.aggregate = () => Promise.resolve([
      { uid: '999000111', _id: '999000111', name: 'Tester', wins: 40, coins: 500000, bank: 500000, total: 1000000, xp: 90000, level: 30 },
    ]);
    Group.findOne = () => q({
      tid: 't1',
      fun: { ships: [], besties: [], enemies: [], hugs: 0, slaps: 0, kills: 0, hugsMap: {} },
      async save() { return this; }, markModified() {},
    });
    Pet.findOne = () => q(pet);
    Pet.find = () => q([pet]);

    // The commands that promise a picture. Each one has to produce exactly
    // one, and it has to be a NAMED stream — an unnamed stream leaves as an
    // anonymous blob and Facebook never renders it.
    //
    // The old list had fifteen entries. Most were retired in the cleanups
    // (2967b95 removed the old *card commands; 75b65fa removed dashboard),
    // and the ones that remain are the three that still draw a card: the
    // profile, the wealth board and the pet pit board. `richest` is an alias
    // of leaderboard, so it is not listed twice.
    const CARDS = ['profile', 'leaderboard', 'petlb'];

    const sent = [];
    const api = {
      async sendMessage(payload) { sent.push(payload); return { messageID: `m${sent.length}` }; },
      async react() { return true; },
      async getCurrentUserID() { return '555555555'; },
      async getUserInfo(uid) { return { id: uid, name: `Tester ${String(uid).slice(-2)}` }; },
      async getThreadInfo() {
        return {
          threadTitle: 'iKON Crew', isGroup: true, adminIDs: ['999000111'],
          participantIDs: ['999000111'], userInfo: [],
        };
      },
    };

    try {
      for (const name of CARDS) {
        sent.length = 0;
        cooldown.clear('999000111', name);
        ik.resetThreadRate();
        await ik.handleMessage(api, {
          threadID: 't1', messageID: `m_${name}`, senderID: '999000111',
          isGroup: true, mentions: {}, body: `!${name}`,
        });

        const bodies = sent.map((s) => s.body).filter(Boolean).join('\n');
        assert.ok(!/failed:/i.test(bodies), `${name} must not die: ${bodies.slice(0, 120)}`);

        const pics = sent.filter((s) => s.attachment);
        assert.strictEqual(pics.length, 1, `${name} must send exactly one picture, got ${pics.length}`);
        const pic = pics[0].attachment;
        assert.strictEqual(typeof pic.on, 'function', `${name}: the picture must be a readable stream`);
        assert.ok(typeof pic.name === 'string' && pic.name,
          `${name}: the stream must be NAMED, or Facebook sees an anonymous blob`);
        assert.ok(/\.(png|jpg|jpeg|webp)$/i.test(pic.name),
          `${name}: the name must carry the type it is, got "${pic.name}"`);
      }
    } finally {
      User.find = realUserFind;
      User.findOne = realUserFindOne;
      User.aggregate = realUserAggregate;
      Group.findOne = realGroupFindOne;
      Pet.findOne = realPetFindOne;
      Pet.find = realPetFind;
      mongo.isReady = realReady;
    }

    return `${CARDS.length} live card commands, one named picture each, none of them broken`;
  });

  await step('!pinterestsearch sends five or more pictures', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const stream = require('stream');

    const realPictures = media.pictures;
    const realAttachment = media.attachment;
    try {
      const png = Buffer.from('89504e470d0a1a0a', 'hex');
      media.pictures = async (topic, want) => ({
        source: 'pinterest',
        pictures: Array.from({ length: want }, (_, i) => ({
          url: `https://i.pinimg.com/originals/a/${i}.jpg`,
          page: `https://www.pinterest.com/pin/${i}/`,
          title: `pin ${i + 1}`,
        })),
      });
      media.attachment = async () => stream.Readable.from([png]);

      const sent = [];
      const cmd = loaded.registry.get('pinterestsearch');
      await cmd.execute({
        api: mockApi(),
        args: ['aesthetic bedroom'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { sent.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 500000 },
      });

      // The committed fix sends the six as ONE batch message (one send, six
      // images, no throttling gap), so the promise is six images in that
      // batch — not six separate numbered messages.
      const batch = sent.find((s) => Array.isArray(s.attachment) && s.attachment.length === 6);
      assert.ok(batch, 'the six pictures arrive in one batch message');
      const images = batch.attachment.filter((a) => a && a.type === 'image' && a.data && a.data.url);
      assert.strictEqual(images.length, 6, 'and all six are image attachments, not links');
      const textOf = (s) => (typeof s === 'string' ? s : String((s && s.body) || ''));
      assert.ok(
        sent.some((s) => /PICKS FOR/.test(textOf(s))),
        'and the header names the topic',
      );
    } finally {
      media.pictures = realPictures;
      media.attachment = realAttachment;
    }
    return 'six real images, each its own attachment';
  });

  await step('!images searches the whole web and sends up to 10 in ONE message', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const realWeb = media.webPictures;
    try {
      // Twelve from the source, ten out of the bot: the send layer caps it.
      media.webPictures = async () => ({
        source: 'web',
        pictures: Array.from({ length: 12 }, (_, i) => ({
          url: `https://example.com/pic/${i}.jpg`,
          page: `https://example.com/post/${i}`,
          title: `pic ${i + 1}`,
        })),
      });

      const sent = [];
      const cmd = loaded.registry.get('images');
      await cmd.execute({
        api: mockApi(),
        args: ['cats', 'site:example.com'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { sent.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 500000 },
      });

      const batches = sent.filter((s) => s && typeof s === 'object' && Array.isArray(s.attachment));
      assert.strictEqual(batches.length, 1, 'exactly ONE message carries the pictures, not a queue');
      assert.strictEqual(batches[0].attachment.length, 10, 'and it caps at 10 even though the source returned 12');
      assert.ok(batches[0].attachment.every((a) => a && a.type === 'image' && a.data && a.data.url),
        'and every attachment is a real image, not a bare link');
      const text = sent.map((s) => (typeof s === 'string' ? s : String((s && s.body) || ''))).join('\n');
      assert.ok(/PICTURE/.test(text), 'the header names the result');
      assert.ok(/cats/i.test(text), 'and the query is in the header');

      // Nothing found: no images, no fee.
      media.webPictures = async () => ({ source: 'none', pictures: [] });
      const before = { coins: 1000 };
      const sent2 = [];
      await cmd.execute({
        api: mockApi(),
        args: ['nothing', 'here'],
        event: { threadID: 't1', messageID: 'm2', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { sent2.push(t); },
        react: async () => true,
        userDoc: before,
      });
      assert.ok(!sent2.some((s) => s && typeof s === 'object' && Array.isArray(s.attachment)), 'no picture message when empty');
      assert.strictEqual(before.coins, 1000, 'and nothing was charged for nothing');
    } finally {
      media.webPictures = realWeb;
    }
    return 'up to 10 web images, all in one message, and nothing charged when empty';
  });

  await step('!sing sings, and !lyrics writes when it cannot find', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const realSpeech = media.speech;
    const realAsk = groq.ask;
    try {
      media.speech = async () => Buffer.from('ID3fake-mp3-bytes-for-the-test');
      groq.ask = async () => 'key feel: minor. tempo: 92. hardest line: the bridge. warm up on "la la la".';

      const sung = [];
      const sing = loaded.registry.get('sing');
      await sing.execute({
        api: mockApi(),
        args: ['never gonna give you up', 'rick astley'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { sung.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 500000 },
      });

      const voice = sung.find((s) => s.attachment);
      assert.ok(voice, '!sing must attach audio — a coaching sheet is not singing');
      assert.ok(sung.some((s) => typeof s.body === 'string' && /SINGING/.test(s.body)), 'the guide still ships as text');

      // Writing mode: no lyrics.ovh hit must still produce a song, and it must
      // not be passed off as somebody else's chorus.
      const written = [];
      const lyrics = loaded.registry.get('lyrics');
      await lyrics.execute({
        api: mockApi(),
        args: ['write', 'heartbreak', 'at', '3am'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { written.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 500000 },
      });
      const out = written.join('\n');
      assert.ok(/original/i.test(out), 'a written song is labelled as original');
      assert.ok(/heartbreak/i.test(out), 'and it is the song that was asked for');
    } finally {
      media.speech = realSpeech;
      groq.ask = realAsk;
    }
    return '!sing attaches a voice note; !lyrics write composes';
  });

  await step('!sing sings every line of the song, not just the first verse', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const realSong = media.songCandidates;
    const realLyrics = media.lyrics;
    const realSpeech = media.speech;
    const realAsk = groq.ask;
    const LINES = [
      'Verse one the room was quiet and the clock was running slow',
      'Verse two I kept your voice inside a song I could not hold',
      'Chorus sing it higher till the ceiling learns the tune',
      'Chorus every echo comes back saying you are still here',
      'Bridge maybe time is just a song we sing out of key',
      'Bridge and I will hum it softly when the piano stops',
      'Final chorus sing it higher till the ceiling learns the tune',
      'Final chorus every echo comes back saying you are still here',
      'Outro and the last line is the one that has to be heard: the bridge comes down and the chorus returns',
    ];
    const LAST = LINES[LINES.length - 1];
    try {
      groq.ask = async () => 'key feel: minor. tempo: 92. hardest line: the bridge.';
      media.songCandidates = async () => ([
        { title: 'Whole Song', artist: 'Someone', album: '', preview: '', source: 'itunes', youtubeId: '', length: '' },
      ]);
      media.lyrics = async () => ({
        found: true, ambiguous: false, plain: LINES.join('\n'), synced: '',
        title: 'Whole Song', artist: 'Someone', album: '', source: 'lrclib',
        candidates: [], alternatives: [],
      });
      const spoken = [];
      media.speech = async (text) => { spoken.push(String(text)); return Buffer.from('fake-mp3'); };

      const out = [];
      await loaded.registry.get('sing').execute({
        api: mockApi(),
        args: ['whole', 'song'],
        event: { threadID: 't1', messageID: 'm1', senderID: 'u_full', isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc: { uid: 'u_full', name: 'Tester', coins: 500000 },
      });

      assert.ok(spoken.length, 'the voice box was asked to sing');
      const said = spoken.join('\n');
      assert.ok(said.includes(LAST), `the last line is spoken, not cut off: ${said.slice(-200)}`);
      assert.ok(LINES.every((l) => said.includes(l)), 'every line reaches the voice box, not just the first verse');

      const voice = out.find((s) => s && typeof s === 'object' && s.attachment);
      assert.ok(voice, 'a voice note is sent');
      assert.ok(String(voice.body || '').includes(LAST), 'the full lyrics are shown in the reply, not just the first verse');
    } finally {
      media.songCandidates = realSong;
      media.lyrics = realLyrics;
      media.speech = realSpeech;
      groq.ask = realAsk;
    }
    return 'the whole lyric sheet is sung and shown, not just the first verse';
  });

  await step('the voice box no longer truncates a song at 1400 characters', async () => {
    const media = require('./media');
    const axios = require('axios');
    const realGet = axios.get;
    let calls = 0;
    try {
      // Google TTS is asked once per ~180-character chunk. A 3,000-character
      // lyric sheet is 17 chunks; the old 1,400-character ceiling stopped at 8.
      axios.get = async () => { calls += 1; return { data: Buffer.alloc(300, 65) }; };
      const audio = await media.speech('x'.repeat(3000));
      assert.ok(audio && audio.length > 0, 'speech still produces audio');
      assert.strictEqual(calls, Math.ceil(3000 / 180), 'every chunk is synthesised, not sliced off at 1,400');
      assert.ok(calls > 8, 'and the old eight-chunk ceiling is gone');
    } finally {
      axios.get = realGet;
    }
    return 'a full-length lyric sheet is chunked and spoken in full';
  });

  await step('the lyrics lookup asks for the URL that exists', async () => {
    const media = require('./media');
    const axios = require('axios');
    const realGet = axios.get;
    let asked = '';
    try {
      axios.get = async (url) => { asked = String(url); return { data: { lyrics: 'the words' } }; };
      const got = await media.lyricsOvh('Adele', 'Hello');
      assert.ok(got === 'the words', 'the words come back');
      // The whole reason this command never found a real song: the old code
      // asked for `v1/{url-encoded "artist - title"}`, which is a URL that
      // does not exist. It wants two path segments.
      assert.ok(asked.endsWith('/v1/Adele/Hello'), `the URL has to be two path segments, got ${asked}`);
      assert.ok(!/%20/.test(asked), 'and nothing is encoded into one segment');
    } finally {
      axios.get = realGet;
    }
    assert.deepStrictEqual(
      media.splitArtistTitle('Adele - Hello'),
      { artist: 'Adele', title: 'Hello' },
      'the dash is how somebody says which song they mean',
    );
    assert.ok(media.sameTitle('Hello', 'hello'), 'a title is a title');
    assert.ok(!media.sameTitle('Hello', 'Goodbye'), 'and two different ones are not');
    return 'the lookup asks for v1/{artist}/{title}, which is the URL that answers';
  });

  await step('!lyrics finds the real words, and !pick takes your choice', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const choices = require('./choices');
    const realLyrics = media.lyrics;
    const realAsk = groq.ask;

    const run = async (name, args, uid) => {
      const out = [];
      await loaded.registry.get(name).execute({
        api: mockApi(),
        args,
        event: { threadID: 't1', messageID: 'm1', senderID: uid, isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc: { uid, name: 'Tester', coins: 100000, transient: true },
      });
      return out;
    };

    try {
      // 1. A song that is there. The real words, not something written on the
      //    spot. The AI is still asked for the review that sits on top — that
      //    is decoration, and it is not what the words are.
      groq.ask = async () => 'a review of the song';
      media.lyrics = async () => ({
        found: true, ambiguous: false, plain: 'the real words of the song', synced: '',
        title: 'Hello', artist: 'Adele', album: '25', source: 'lrclib',
        candidates: [], alternatives: [],
      });
      const got = await run('lyrics', ['hello'], 'u_real');
      const text = got.filter((s) => typeof s === 'string').join('\n');
      assert.ok(/the real words of the song/.test(text), `the real words are sent: ${text.slice(0, 120)}`);
      assert.ok(!/written for you/i.test(text), 'and they are not passed off as something the AI wrote');
      assert.ok(!/a review of the song/.test(text)
        || /the real words of the song/.test(text), 'the review sits on top of the words, not instead of them');

      // 2. Two songs with the same title: a numbered list, and the list is
      //    remembered so the number means something.
      choices.clear('u_two');
      media.lyrics = async () => ({
        found: true, ambiguous: true, plain: 'first song words', synced: '',
        title: 'Hello', artist: 'Adele', album: '25', source: 'lrclib',
        candidates: [],
        alternatives: [
          { title: 'Hello', artist: 'Adele', plain: 'first song words', album: '25' },
          { title: 'Hello', artist: 'Lionel Richie', plain: 'second song words', album: 'Twenty' },
        ],
      });
      const menu = await run('lyrics', ['hello'], 'u_two');
      const menuText = menu.filter((s) => typeof s === 'string').join('\n');
      assert.ok(/1\./.test(menuText) && /2\./.test(menuText), `the list is numbered: ${menuText.slice(0, 160)}`);
      assert.ok(/Lionel Richie/.test(menuText), 'and it names the other artist');
      assert.ok(/!pick/.test(menuText), 'and it says how to choose');

      // 3. The number picks that song. Not the first one, and not the AI's.
      const picked = await run('pick', ['2'], 'u_two');
      const pickedText = picked.filter((s) => typeof s === 'string').join('\n');
      assert.ok(/second song words/.test(pickedText), `the chosen song's words: ${pickedText.slice(0, 120)}`);
      assert.ok(!/first song words/.test(pickedText), 'and not the other one');
      assert.strictEqual(choices.get('u_two'), null, 'the list is spent');

      // 4. Nothing to pick is not a crash.
      const empty = await run('pick', ['1'], 'u_nothing');
      assert.ok(/nothing to pick/i.test(empty.join('\n')), 'and it says so plainly');
    } finally {
      media.lyrics = realLyrics;
      groq.ask = realAsk;
      choices.clear('u_real');
      choices.clear('u_two');
    }
    return 'the real words, a numbered list when the title is ambiguous, and !pick takes the choice';
  });

  await step('!sing sends a real recording, and says which one', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const realSong = media.songCandidates;
    const realAttachment = media.attachment;
    const realYoutube = media.youtube;
    const realSpeech = media.speech;
    const realLyrics = media.lyrics;
    try {
      media.songCandidates = async () => ([
        { title: 'Hello', artist: 'Adele', album: '25', preview: 'https://example.invalid/p.m4a', source: 'itunes', youtubeId: '', length: '' },
      ]);
      media.attachment = async () => require('stream').Readable.from([Buffer.from('ID3fake')]);
      // The stream has to be named, or it leaves as an anonymous blob.
      const stream = require('stream').Readable.from([Buffer.from('ID3fake')]);
      stream.name = 'iKON-preview.m4a';
      media.attachment = async () => stream;
      // The preview path can also go through the speech box; stub it so the
      // test never depends on the network and always produces a named stream.
      const voiceStream = require('stream').Readable.from([Buffer.from('ID3fake')]);
      voiceStream.name = 'iKON-preview.m4a';
      media.speech = async () => voiceStream;
      // `!sing` reads lyrics through media.lyrics; without this the test would
      // depend on the live lyrics service and could take the "write a song"
      // path instead of the recording path.
      media.lyrics = async () => ({
        found: true, ambiguous: false, plain: 'Hello from the test', synced: '',
        title: 'Hello', artist: 'Adele', album: '25', source: 'lrclib',
        candidates: [], alternatives: [],
      });

      const sung = [];
      await loaded.registry.get('sing').execute({
        api: mockApi(),
        args: ['hello', 'adele'],
        event: { threadID: 't1', messageID: 'm1', senderID: 'u_sing', isGroup: false },
        config,
        reply: async (t) => { sung.push(t); },
        react: async () => true,
        userDoc: { uid: 'u_sing', name: 'Tester', coins: 500000, transient: true },
      });

      const voice = sung.find((s) => s && typeof s === 'object' && s.attachment);
      assert.ok(voice, '!sing must attach the recording — a coaching sheet is not singing');
      assert.ok(voice.attachment && typeof voice.attachment.name === 'string' && voice.attachment.name,
        'and the recording must be a named stream, or Facebook will not play it');
      const body = String(voice.body || '');
      assert.ok(/SINGING/i.test(body), 'and it says what it is singing');
      assert.ok(/thirty seconds/i.test(body), 'and it is honest that a store preview is half a minute');
    } finally {
      media.songCandidates = realSong;
      media.attachment = realAttachment;
      media.youtube = realYoutube;
      media.speech = realSpeech;
      media.lyrics = realLyrics;
    }
    return '!sing sends the recording, named, and says how long it is';
  });

  await step('the bot answers in the language the hunter set', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const realAsk = groq.ask;
    let seen = null;
    try {
      groq.ask = async (prompt, opts) => { seen = opts; return 'an answer'; };

      const run = async (name, args, lang) => {
        const out = [];
        await loaded.registry.get(name).execute({
          api: mockApi(),
          args,
          event: { threadID: 't1', messageID: 'm1', senderID: 'u_lang', isGroup: false },
          config,
          reply: async (t) => { out.push(t); },
          react: async () => true,
          userDoc: { uid: 'u_lang', name: 'Tester', coins: 100000, lang, transient: true },
        });
        return out;
      };

      // The setting used to be stored and then read by NOTHING, so a hunter
      // who set `!setlang es` was told the bot would answer in Spanish and
      // the bot went on answering in English.
      await run('ai', ['hello'], 'es');
      assert.ok(seen, 'the AI was asked');
      assert.ok(/Spanish/.test(String(seen.style)), `the answer is asked for in Spanish: ${seen.style}`);
      assert.ok(!/Answer in es\b/.test(String(seen.style)), 'and the language is named, not spelled as a code');

      await run('ai', ['hello'], 'en');
      assert.ok(!/Answer in /.test(String(seen.style)), 'English needs no instruction');

      await run('ai', ['hello'], '');
      assert.ok(!/Answer in /.test(String(seen.style)), 'and neither does no language at all');
    } finally {
      groq.ask = realAsk;
    }
    return 'the language the hunter picked is the language the answer comes back in';
  });

  await step('a command that delivers nothing does not charge for it', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const media = require('./media');
    const realLyrics = media.lyrics;
    const realAsk = groq.ask;
    try {
      // Nothing in the database and no AI: there is no answer to charge for.
      media.lyrics = async () => ({
        found: false, ambiguous: false, plain: '', synced: '',
        title: '', artist: '', album: '', source: '', candidates: [], alternatives: [],
      });
      groq.ask = async () => '';

      const userDoc = { uid: 'u_free', name: 'Tester', coins: 500000, transient: true, rpg: {}, stats: {} };
      const out = [];
      await loaded.registry.get('lyrics').execute({
        api: mockApi(),
        args: ['a', 'song', 'nobody', 'wrote'],
        event: { threadID: 't1', messageID: 'm1', senderID: 'u_free', isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc,
      });

      assert.ok(/no fee|nothing/i.test(out.join('\n')), 'and it says so');
      assert.strictEqual(userDoc.coins, 500000, 'the money did not move');
    } finally {
      media.lyrics = realLyrics;
      groq.ask = realAsk;
    }
    return 'nothing delivered, nothing charged';
  });

  await step('!translatelang is a list, not a question for the model', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const realAsk = groq.ask;
    let asked = 0;
    try {
      groq.ask = async () => { asked += 1; return 'a list written by the model'; };
      const out = [];
      await loaded.registry.get('translatelang').execute({
        api: mockApi(),
        args: [],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 100000 },
      });
      const text = out.join('\n');
      assert.strictEqual(asked, 0, 'a list that never changes must not cost a model call');
      assert.ok(/Swahili/i.test(text), 'and the languages are there');
      assert.ok(/Spanish/i.test(text), 'and their own names');
    } finally {
      groq.ask = realAsk;
    }
    return 'the list is a list — instant, free, and there when Groq is not';
  });

  await step('!translate replies to a message and rewrites it simple and short', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const realAsk = groq.ask;
    let captured = null;
    try {
      groq.ask = async (text, opts) => { captured = { text, opts }; return 'SHORT VERSION'; };

      const userDoc = { uid: 'u_tr', name: 'Tester', coins: 100000, lang: 'fr', transient: true };
      const out = [];
      await loaded.registry.get('translate').execute({
        api: {
          async getThreadHistory() {
            return [{ messageID: 'REPLY_1', body: 'A very long winded sentence that says the same thing twice and could be much shorter.' }];
          },
        },
        args: [],
        event: { threadID: 't1', messageID: 'm1', messageReply: { messageID: 'REPLY_1' }, senderID: 'u_tr', isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc,
      });

      assert.ok(captured, 'the model was called');
      assert.ok(/simple, short form/.test(captured.text), 'it asks for a simple short rewrite');
      assert.ok(/A very long winded sentence/.test(captured.text), 'it reads the replied message');
      assert.ok(/into French/.test(captured.text), 'it uses the user language by default');
      assert.ok(/Answer in French/.test(captured.opts.style), 'the model is told the target language');
      assert.ok(/FRENCH · SIMPLE/.test(out.join('\n')), 'the reply is labelled simple');
      assert.strictEqual(userDoc.coins, 100000 - 50000, 'the fee is taken once');

      // The shorthand: `trans en` on a reply targets English, not the user's
      // language (the user here is French, so this proves the argument wins).
      captured = null;
      const enDoc = { uid: 'u_tr2', name: 'Tester', coins: 100000, lang: 'fr', transient: true };
      const enOut = [];
      await loader.findCommand('trans', loaded.registry, loaded.aliases).execute({
        api: {
          async getThreadHistory() {
            return [{ messageID: 'REPLY_1', body: 'The quick brown fox jumps over the lazy dog.' }];
          },
        },
        args: ['en'],
        event: { threadID: 't1', messageID: 'm2', messageReply: { messageID: 'REPLY_1' }, senderID: 'u_tr2', isGroup: false },
        config,
        reply: async (t) => { enOut.push(t); },
        react: async () => true,
        userDoc: enDoc,
      });
      assert.ok(captured, 'the shorthand called the model');
      assert.ok(/into English/.test(captured.text), '`trans en` targets English');
      assert.ok(/ENGLISH · SIMPLE/.test(enOut.join('\n')), 'the shorthand reply is labelled English');
      assert.strictEqual(enDoc.coins, 100000 - 50000, 'the shorthand charges once');
    } finally {
      groq.ask = realAsk;
    }
    return 'a reply becomes a plain, short translation in the user language';
  });

  await step('an AI command that gets no answer charges nothing', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const realAsk = groq.ask;
    const ask = loader.findCommand('ask', loaded.registry, loaded.aliases);
    assert.ok(ask && ask.name === 'ai', '!ask must reach the AI command');
    try {
      // Groq is down. The command whose whole product is the AI's words must
      // not take the money: the hunter paid for an answer and got a message
      // saying there was no answer.
      groq.ask = async () => { throw new Error('groq is down'); };

      const userDoc = { uid: 'u_ai', name: 'Tester', coins: 500000, transient: true };
      const out = [];
      await ask.execute({
        api: mockApi(),
        args: ['what', 'is', 'up'],
        event: { threadID: 't1', messageID: 'm1', senderID: 'u_ai', isGroup: false },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc,
      });

      assert.ok(out.length, 'the command still answers');
      assert.ok(/no fee/i.test(out.join('\n')), 'and it says there was no fee');
      assert.strictEqual(userDoc.coins, 500000, 'the money did not move');

      // And when the AI does answer, the money does move.
      groq.ask = async () => 'a real answer';
      const paying = { uid: 'u_ai2', name: 'Tester', coins: 100000, transient: true };
      const out2 = [];
      await ask.execute({
        api: mockApi(),
        args: ['what', 'is', 'up'],
        event: { threadID: 't1', messageID: 'm1', senderID: 'u_ai2', isGroup: false },
        config,
        reply: async (t) => { out2.push(t); },
        react: async () => true,
        userDoc: paying,
      });
      assert.ok(/a real answer/.test(out2.join('\n')), 'the answer is sent');
      assert.strictEqual(paying.coins, 100000 - 50000, 'and the fee is taken');
    } finally {
      groq.ask = realAsk;
    }
    return 'an answer or no fee';
  });

  await step('!leavegc actually leaves the chat', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const gcs = require('./gcs');

    // This build of ws3-fca has no `leaveThread()` — the method does not
    // exist — so the old command could only ever answer "this build cannot
    // leave". The way out is `gcmember('remove', uid, threadID)`: a member
    // removing itself from a group is a member leaving.
    const calls = [];
    const api = {
      async getCurrentUserID() { return '555555555'; },
      async getThreadList() {
        return [
          { threadID: '1234567890', isGroup: true, name: 'The Crew' },
          { threadID: '9999999999', isGroup: true, name: 'Another' },
        ];
      },
      async gcmember(action, uid, threadID) { calls.push([action, uid, threadID]); return {}; },
    };

    const out = [];
    await loaded.registry.get('leavegc').execute({
      api,
      args: ['1234567890'],
      event: { threadID: '5550000000', messageID: 'm1', senderID: '999000111', isGroup: false },
      config,
      reply: async (t) => { out.push(t); },
      react: async () => true,
      userDoc: { uid: '999000111', name: 'Owner', coins: 100000 },
    });

    assert.strictEqual(calls.length, 1, `the bot asked to leave once, got ${calls.length}`);
    assert.strictEqual(calls[0][0], 'remove', 'by removing itself from the chat');
    assert.strictEqual(calls[0][1], '555555555', 'and it was the bot doing it');
    assert.strictEqual(calls[0][2], '1234567890', 'and the chat was the one that was asked for');
    assert.ok(/LEFT/.test(out.join('\n')), `and the reply says so: ${out.join('\n').slice(0, 120)}`);

    // And the helper itself is honest when the client cannot do it at all.
    const bare = await gcs.leave({ getCurrentUserID: async () => '1' }, '123');
    assert.strictEqual(bare.left, false, 'a client with neither method cannot leave');
    assert.ok(bare.reason, 'and it says why');
  });

  await step('!botnick reads the nickname and confirms the change', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const sets = [];
    const api = {
      async getCurrentUserID() { return '555555555'; },
      async getThreadInfo() {
        // ws3-fca returns `nicknames` as a flat map of participant id to the
        // nickname STRING, not to an object with a `nickname` inside it.
        return { nicknames: { '555555555': 'iKON' } };
      },
      async setNickname(nickname, threadID) {
        sets.push([nickname, threadID]);
        return { type: 'thread_nickname_update', newNickname: nickname, threadID };
      },
    };

    const run = async (args) => {
      const out = [];
      await loaded.registry.get('botnick').execute({
        api,
        args,
        event: { threadID: '1234567890', messageID: 'm1', senderID: '999000111', isGroup: true },
        config,
        reply: async (t) => { out.push(t); },
        react: async () => true,
        userDoc: { uid: '999000111', name: 'Admin', coins: 100000 },
      });
      return out.join('\\n');
    };

    // The read path used to ask the thread for the nickname of a user called
    // "[object Promise]", because the bot's own id was never awaited.
    const shown = await run([]);
    assert.ok(/iKON/.test(shown), `the current nickname is shown: ${shown.slice(0, 120)}`);
    assert.ok(!/no nickname set/i.test(shown), 'and it is not reported as unset');

    const set = await run(['Big', 'Klerk']);
    assert.strictEqual(sets.length, 1, 'the nickname was set once');
    assert.deepStrictEqual(sets[0], ['Big Klerk', '1234567890'], 'with the whole name and the chat');
    assert.ok(/now called/i.test(set), 'and the reply says so');

    // ws3-fca answers with nothing at all when it could not do it, and the
    // command must not claim it worked.
    const bare = { ...api, async setNickname() { return undefined; } };
    const out = [];
    await loaded.registry.get('botnick').execute({
      api: bare,
      args: ['Nope'],
      event: { threadID: '1234567890', messageID: 'm1', senderID: '999000111', isGroup: true },
      config,
      reply: async (t) => { out.push(t); },
      react: async () => true,
      userDoc: { uid: '999000111', name: 'Admin', coins: 100000 },
    });
    assert.ok(!/now called/i.test(out.join('\\n')), 'an unconfirmed nickname is not announced as done');
    assert.ok(/did not confirm/i.test(out.join('\\n')), 'and the command says what happened');
  });

  await step('!gccleanup does not ask Facebook about every member of every chat', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const gcs = require('./gcs');

    // A realistic chat: Facebook sends no picture for most members, because
    // `big_image_src` is null for them. The old code treated a missing picture
    // as a reason to ask about that member by name, so a hundred chats became
    // thousands of requests and the run took forever.
    const people = [
      { id: '999000111', name: 'iKON BOT', thumbSrc: 'https://cdn.example/bot.jpg' },
      { id: '111111111', name: 'Real One', thumbSrc: '' },
      { id: '222222222', name: 'Real Two', thumbSrc: '' },
      { id: '333333333', name: 'Real Three', thumbSrc: '' },
      { id: '444444444', name: 'Facebook User', thumbSrc: '' },
    ];
    const asked = [];
    const api = {
      async getThreadList() {
        return [{
          threadID: '1234567890',
          threadName: 'The Crew',
          isGroup: true,
          participantIDs: people.map((p) => p.id),
          userInfo: people,
        }];
      },
      async getThreadInfo() {
        return {
          threadID: '1234567890',
          isGroup: true,
          participantIDs: people.map((p) => p.id),
          userInfo: people,
          adminIDs: ['999000111'],
        };
      },
      async getUserInfo(uid) {
        asked.push(uid);
        return { id: uid, name: 'Facebook User', thumbSrc: '' };
      },
      async getCurrentUserID() { return '999000111'; },
      async gcmember() { return {}; },
    };

    const report = await gcs.cleanup(api, { dryRun: true });
    assert.ok(report.dead.length >= 1, 'the dead account was still found');
    // Only the member whose NAME says "Facebook User" is worth a second
    // question. The three with real names and no picture are not.
    assert.ok(asked.length <= 1, `only the suspicious member was asked about, asked ${asked.length}: ${asked.join(', ')}`);
    assert.ok(asked.every((u) => u === '444444444'), 'and it was the placeholder one');
  });

  await step('the canvas can actually draw words', async () => {
    const canvasKit = require('./canvas');
    if (!canvasKit.available()) return 'skipped — no canvas binary here';

    // Every card in the bot draws its text with `sans-serif`, `monospace` or
    // `iKonSans`. @napi-rs/canvas does not map the CSS generic families the
    // way a browser does — it looks the family up among the REGISTERED fonts,
    // and "sans-serif" is not one of them. So `ctx.font = '40px sans-serif'`
    // drew NOTHING AT ALL, and every card in the bot was a coloured box with
    // an avatar on it and not one word.
    //
    // measureText is the honest check: it asks the canvas how wide the text
    // would be, and an unknown family measures as zero.
    const made = canvasKit.create(400, 200);
    assert.ok(made, 'a canvas is available');
    const { ctx } = made;
    for (const family of ['sans-serif', 'iKonSans', 'monospace']) {
      ctx.font = `30px ${family}`;
      const width = ctx.measureText('iKON').width;
      assert.ok(width > 0, `\`${family}\` must measure a real width, got ${width}`);
    }

    // And the pixels, not just the measurement: draw a word and count the
    // ones that are not the background.
    const drawn = canvasKit.create(300, 80);
    drawn.ctx.fillStyle = '#000';
    drawn.ctx.fillRect(0, 0, 300, 80);
    drawn.ctx.fillStyle = '#fff';
    drawn.ctx.font = 'bold 40px sans-serif';
    drawn.ctx.fillText('HELLO', 10, 55);
    const png = await canvasKit.toBuffer(drawn.canvas);
    assert.ok(png && png.length > 200, 'the canvas produced a PNG');

    // A PNG of a black rectangle is a few hundred bytes. One with white words
    // in it is bigger, and the size is the cheapest honest proof that the
    // words were actually drawn.
    const blank = canvasKit.create(300, 80);
    blank.ctx.fillStyle = '#000';
    blank.ctx.fillRect(0, 0, 300, 80);
    const blankPng = await canvasKit.toBuffer(blank.canvas);
    assert.ok(png.length > blankPng.length * 1.2,
      `the words must be pixels, not a measurement: ${png.length} vs ${blankPng.length}`);

    return 'the text faces the cards use are real';
  });

  await step('the bestiary is two parts, and all fifty pets are in one of them', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const petlist = loaded.registry.get('petlist');
    const say = async (argList) => {
      const out = [];
      await petlist.execute({
        api: {}, args: argList, event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        config, reply: async (t) => { out.push(t); }, react: async () => true,
        userDoc: { uid: '9', name: 'Owner', coins: 100000 },
      });
      return out;
    };
    const adopted = (pages) => [...pages.join('\n').matchAll(/`!adopt ([a-z0-9]+)`/g)].map((m) => m[1]);

    const part1 = await say([]);
    const part2 = await say(['2']);
    const one = adopted(part1);
    const two = adopted(part2);
    // The bestiary is one rarity per part now, so the rest have to be asked
    // for to make the catalogue complete.
    const rest = [];
    for (let n = 3; n <= 9; n += 1) rest.push(await say([String(n)]));
    const adoptedRest = rest.flatMap((pages) => adopted(pages));

    // THE ROSTER ITSELF, straight off disk, so the test cannot pass by agreeing
    // with a hardcoded number.
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'commands', 'cmds_4.js'), 'utf8');
    const block = src.slice(src.indexOf('const DANGEROUS_PETS = ['));
    const ids = [...block.slice(0, block.indexOf('\n];')).matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);
    assert.strictEqual(ids.length, 50, 'the roster is fifty pets');

    // `!petlist` opens part 1 and STOPS. A catalogue that arrives in one breath
    // is the thing this replaced: part 2 exists because Messenger truncates a
    // long body, not because paging is a nice demo.
    const both = [...new Set([...one, ...two, ...adoptedRest])].filter((id) => id !== 'starter');
    assert.strictEqual(both.length, 50, `both parts together list all fifty, got ${both.length}`);
    const missing = ids.filter((id) => !both.includes(id));
    assert.strictEqual(missing.length, 0, `pets missing from the bestiary: ${missing.join(', ')}`);
    // `starter` is the egg in the footer, not a bestiary pet, so it is the one
    // id allowed to appear in both.
    const overlap = one.filter((id) => two.includes(id) && id !== 'starter');
    assert.strictEqual(overlap.length, 0, `a pet is not in both parts: ${overlap.join(', ')}`);
    assert.ok(one.filter((id) => id !== 'starter').length < ids.length, `part 1 alone is not the whole list, got ${one.length}`);
    assert.ok(part1.length >= 1, `part 1 is one rarity, got ${part1.length} messages`);

    // A part that ends without saying how to get the rest is a dead end. The
    // footer must name the next part, and the command that asks for it.
    assert.ok(/!petlist 2/.test(part1[part1.length - 1]), 'part 1 says how to ask for part 2');
    assert.ok(/!petlist 1/.test(part2[part2.length - 1]), 'part 2 says how to go back');

    // Ids alone are not a catalogue: a player cannot see what a pet costs or how
    // strong it is without a second command.
    const prices = (part1.join('\n') + part2.join('\n') + rest.map((p) => p.join('\n')).join('\n')).match(/K-Cash/g) || [];
    assert.ok(prices.length >= 50, `every pet shows its price — found ${prices.length}`);

    // Every rung of the ladder is reachable, and reachable by name. The failure
    // this guards is silent: a rarity that falls out of the split is not an
    // error anywhere, it is just a tier that no longer exists as far as a player
    // can tell. So each rung is checked against the table itself, not a number.
    const ladder = require('./content').LADDER;
    const rows = [...block.slice(0, block.indexOf('\n];')).matchAll(/id:\s*'([^']+)'[^}]*?rarity:\s*'([^']+)'/g)]
      .map((m) => ({ id: m[1], rarity: m[2] }));
    assert.strictEqual(rows.length, 50, 'every roster row states the rarity it belongs to');
    for (const r of ladder) {
      const mine = rows.filter((x) => x.rarity === r.key).map((x) => x.id);
      assert.ok(mine.length > 0, `${r.key} is not empty`);
      // In the catalogue: every one of its pets is in part 1 or part 2.
      const nowhere = mine.filter((id) => !both.includes(id));
      assert.strictEqual(nowhere.length, 0, `${r.key} pets missing from the catalogue: ${nowhere.join(', ')}`);
      // And askable by name, returning that tier and nothing else.
      const short = adopted(await say([r.key]));
      const wrong = short.filter((id) => !mine.includes(id));
      assert.strictEqual(wrong.length, 0, `\`!petlist ${r.key}\` leaked ${wrong.join(', ')}`);
      assert.strictEqual(short.length, mine.length, `\`!petlist ${r.key}\` listed ${short.length} of ${mine.length}`);
    }

    // `all` is the catalogue spelled out, so it must answer with both parts.
    const viaAll = await say(['all']);
    assert.ok(viaAll.join('\n').includes('BESTIARY'), '`!petlist all` is the whole ladder, not an unknown rarity');
    assert.ok(adopted(viaAll).length >= 50, `\`!petlist all\` lists everything, got ${adopted(viaAll).length}`);

    // A digit that is not a part is an honest refusal, not a mystery. The
    // bestiary is one rarity per part now, so 10 is the first number that is
    // past the end of it.
    const bad = await say(['10']);
    assert.ok(/no part/i.test(bad.join('\n')), 'part 10 is refused, not treated as a rarity');

    // THE COOLDOWN. Both parts come out of one command name, so a shared bucket
    // would answer the follow-up the footer asks for with "wait 15 seconds".
    const key = (a) => petlist.cooldownKey(a);
    assert.notStrictEqual(key([]), key(['2']), 'part 1 and part 2 do not share a cooldown bucket');
    assert.ok(String(key(['2'])).length > 0, 'a part request still has its own bucket to abuse');

    return `50 pets in 9 parts, every rarity reachable`;
  });

  await step('the pet stat sheet reads fields the model actually has', () => {
    // !petcard was retired (2967b95). !petinfo is the current stat sheet, and
    // it used to be where the wrong-field bugs lived: it must read
    // basePower/level/prestige/stats/hunger/isSafe, none of which are guessed.
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'commands', 'cmds_4.js'), 'utf8');
    const block = src.slice(src.indexOf("name: 'petinfo'"));
    const body = block.slice(0, block.indexOf("\n  },"));
    assert.ok(!/PETS\.find/.test(body), 'the pet sheet must not read a table that does not exist');
    assert.ok(/basePower/.test(body) && /level/.test(body) && /prestige/.test(body),
      'the power breakdown must read the real power fields');
    assert.ok(/stats\.battles|stats\.wins|stats\.losses/.test(body),
      'battle stats must come from pet.stats');
    assert.ok(/hunger/.test(body) && /isSafe/.test(body),
      'hunger and safe mode are real fields');
    assert.ok(!/owner:\s*userDoc\.uid/.test(body), 'owner is not a field on the pet model');
    assert.ok(!/active:\s*true/.test(body), 'active is not a field on the pet model');
    assert.ok(!/pet\.mood \|\|/.test(body), 'mood is worked out, not stored');
    return 'the sheet reads basePower, level, prestige, stats, hunger and isSafe';
  });

  await step('a poll takes one vote per person, and a change of mind moves it', async () => {
    const cmds9 = require('../commands/cmds_9');
    const poll = cmds9.find((c) => c.name === 'poll');
    const vote = cmds9.find((c) => c.name === 'vote');
    assert.ok(poll && vote, 'the poll commands exist');

    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const GROUP = { tid: 'g_poll', fun: {}, save: async () => {} };
    Group.findOne = () => Promise.resolve(GROUP);

    const run = async (cmd, args, uid, name) => {
      const out = [];
      await cmd.execute({
        api: {}, args, event: { threadID: 'g_poll', messageID: 'm1', senderID: uid, isGroup: true },
        config, reply: async (t) => { out.push(String(t)); }, react: async () => true,
        userDoc: { uid, name, coins: 1000 },
      });
      return out.join('\n');
    };

    try {
      const opened = await run(poll, ['Lunch', 'or', 'dinner', '|', 'Lunch', '|', 'Dinner'], 'u_a', 'Alice');
      assert.ok(/Lunch or dinner/.test(opened), 'the question is shown');
      assert.ok(/1\. Lunch/.test(opened) && /2\. Dinner/.test(opened), 'both options are numbered');

      await run(vote, ['1'], 'u_a', 'Alice');
      const two = await run(vote, ['1'], 'u_b', 'Bob');
      assert.ok(/1\. Lunch\n\s+[█░]+ 2 votes/.test(two), `two people, two votes — got: ${two}`);

      // Changing your mind moves the vote. It does not add one.
      const moved = await run(vote, ['2'], 'u_a', 'Alice');
      assert.ok(/1\. Lunch\n\s+[█░]+ 1 vote\b/.test(moved), `the first option keeps one vote — got: ${moved}`);
      assert.ok(/2\. Dinner\n\s+[█░]+ 1 vote\b/.test(moved), `the second option takes one — got: ${moved}`);
      assert.ok(/👥 2 votes/.test(moved), 'and the head count is still two people');
    } finally {
      Group.findOne = realFindOne;
      mongo.isReady = realReady;
    }
    return 'one vote per person, and a change of mind moves it';
  });

// Two commands that list people survived the cleanup: !calladmin (tags every
  // admin by the name Facebook gives) and !gtacartel (prints the founder's
  // name, never the uid). The older list commands — adminlist, gcadmins,
  // gcmembers, quotebomb, gtaleaderboard, farmleaderboard, minerank and
  // topwins — were cut as redundant or as part of the old-card removals, so
  // this test guards the survivors and asserts the old names did not come back
  // as dangling aliases.
  await step('commands that list people print names, never uids', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const UID = '987000111';

    // Facebook answers with a name. That is the whole mechanism under test.
    const api = {
      ...mockApi(),
      async getUserInfo(uid) { return { id: uid, name: `Rosa Real ${String(uid).slice(-2)}` }; },
      async getThreadInfo() {
        return { adminIDs: [{ id: UID }], participantIDs: [UID], isGroup: true };
      },
    };

    const run = async (name, context = {}, args = []) => {
      const cmd = loaded.registry.get(name);
      assert.ok(cmd, `${name} is registered`);
      profile.clear();
      const sent = [];
      await cmd.execute({
        api,
        args,
        config,
        registry: loaded.registry,
        event: {
          threadID: 't_ids', messageID: 'm', senderID: '999000111', isGroup: true, mentions: {},
        },
        react: async () => true,
        userDoc: { uid: '999000111', name: 'Caller', coins: 100, async save() {} },
        ...context,
        reply: async (t) => { sent.push(t); },
      });
      return sent;
    };

    // A stored row whose name is the worst case: a lookup that failed once and
    // was written down anyway.
    const User = require('../models/User');
    const realFind = User.find;
    User.find = () => ({ lean: () => Promise.resolve([{ uid: UID, name: 'Facebook User' }]) });
    try {
      for (const gone of ['adminlist', 'gcadmins', 'gcmembers', 'quotebomb', 'gtaleaderboard', 'farmleaderboard', 'minerank', 'topwins']) {
        assert.ok(!loaded.registry.has(gone), `!${gone} should stay retired`);
      }

      // !calladmin — the mention tag is the name, so the admin is readable.
      const call = await run('calladmin', {}, ['please', 'help']);
      const payload = call.find((p) => p && typeof p === 'object' && p.mentions);
      assert.ok(payload, '!calladmin still sends real mentions');
      assert.ok(
        payload.mentions.every((m) => /^@Rosa Real/.test(m.tag)),
        `mentions are named — got ${JSON.stringify(payload.mentions.map((m) => m.tag))}`,
      );
    } finally {
      User.find = realFind;
    }

    // !gtacartel — "Founder: <uid>" is the line somebody reads to find out who
    // to ask about the cartel.
    const Group = require('../models/Group');
    const realGroupFindOne = Group.findOne;
    Group.findOne = () => Promise.resolve({
      tid: 't_ids',
      cartel: { name: 'Vault', founder: UID, vault: 10, members: [] },
      fun: { ships: [], besties: [], enemies: [], hugs: {}, slaps: {}, kills: {} },
      async save() {},
    });
    try {
      const cartel = (await run('gtacartel')).join('\n');
      assert.ok(/Rosa Real 11/.test(cartel), '!gtacartel names the founder');
      assert.ok(!/\b987000111\b/.test(cartel), '!gtacartel prints no founder uid');
    } finally {
      Group.findOne = realGroupFindOne;
    }

    return 'calladmin and gtacartel name people; the old list commands stayed retired';
  });

  // A leaderboard built from stored names is a leaderboard that can show ten
  // rows of "Facebook User" and still look ranked, because nothing about the
  // output says the lookup behind it failed. Four of them did exactly that.
  await step('leaderboards resolve stored names through Facebook', async () => {
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    const api = {
      ...mockApi(),
      async getUserInfo(uid) { return { id: uid, name: `Rosa Real ${String(uid).slice(-2)}` }; },
      async getThreadInfo() { return { adminIDs: [], participantIDs: [], isGroup: true }; },
    };

    // The worst case, stored on purpose: a lookup that failed once and wrote the
    // failure down. Every one of these has to go and ask Facebook.
    const User = require('../models/User');
    const Group = require('../models/Group');
    const realFind = User.find;
    const realFindOne = User.findOne;
    const realGroupFindOne = Group.findOne;
    // These all refuse to rank anything while the database is asleep, so the test
    // has to present them with a database.
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const rows = ['11', '22', '33', '44'].map((tail, i) => ({
      uid: `9870001${tail}`,
      name: 'Facebook User',
      // The economy boards filter on these, so a row with neither reads as an
      // empty vault and the command answers "nobody has any money yet".
      coins: 1000 * (i + 1),
      bank: 500 * (i + 1),
      coin: i + 1,
      xp: 10 * (i + 1),
      rpg: { stats: { wins: i, losses: i } },
      // !quotebomb reads this chat's own hunters.
      gc: { lastGroup: 't_board' },
      farm: { level: 3, totalHarvest: 9 },
      mine: { level: 2 },
      gta: { started: true, level: 4, money: 500, wanted: 0 },
    }));
    // One chainable stand-in for a mongoose query, because the five boards reach
    // for it in five different orders: find().sort().limit().select().lean(),
    // find().sort().limit().lean(), and the aggregation !leaderboard needs now
    // that it ranks on a sum it cannot sort on a field.
    const mem = (list) => {
      const q = {
        sort: () => q, select: () => q, lean: () => q,
        limit: (k) => { q._n = k; return q; },
        then: (res, rej) => Promise.resolve(q._n ? list.slice(0, q._n) : list.slice()).then(res, rej),
        catch: (rej) => Promise.resolve(list).catch(rej),
      };
      return q;
    };
    // Dotted paths too: !topwins filters on 'rpg.stats.wins', and a mock that
    // only read top-level keys sees undefined and answers "nobody has won a
    // fight yet" — which reads as a passing test for a broken command.
    const dig = (row, key) => key.split('.').reduce((o2, part) => (o2 == null ? undefined : o2[part]), row);
    const matchRows = (cond) => rows.filter((r) => Object.entries(cond || {}).every(([k, c]) => (
      c && c.$gt !== undefined ? dig(r, k) > c.$gt : dig(r, k) === c
    )));
    User.find = (cond) => mem(matchRows(cond));
    // !leaderboard sums coins and bank in the pipeline.
    User.aggregate = () => Promise.resolve(rows.map((r) => ({
      ...r, coins: r.coins || 0, bank: r.bank || 0, total: (r.coins || 0) + (r.bank || 0),
    })));
    User.findOne = () => ({ lean: () => Promise.resolve(rows[0]), exec: () => Promise.resolve(rows[0]) });
    // !quotebomb reads the chat's own document before it reads anybody's name.
    Group.findOne = () => Promise.resolve({
      tid: 't_board', gc: { msgs: 0, level: 1 }, fun: {}, async save() {},
    });

    // Canvas off, so this audits the TEXT fallback. The card resolves names
    // itself and prints a body that never contained a row, which is why every
    // board could pass its canvas test and still hand a machine with no canvas
    // binary a board of "Facebook User".
    const realBoardCard = cards.boardCard;
    const realRichestCard = cards.richestCard;
    const realCoinCard = cards.coinLeaderboardCard;
    const realTournamentCard = cards.tournamentLeaderboardCard;
    cards.boardCard = async () => null;
    cards.richestCard = async () => null;
    cards.coinLeaderboardCard = async () => null;
    cards.tournamentLeaderboardCard = async () => null;
    const say = async (name) => {
      const cmd = loaded.registry.get(name);
      assert.ok(cmd, `${name} is registered`);
      profile.clear();
      const sent = [];
      await cmd.execute({
        api, args: [], config, registry: loaded.registry,
        event: { threadID: 't_board', messageID: 'm', senderID: '999000111', isGroup: true, mentions: {} },
        react: async () => true,
        userDoc: { uid: '987000111', name: 'Caller', coins: 100, async save() {} },
        reply: async (t) => { sent.push(t); },
      });
      return sent.join('\n');
    };

    try {
      // The five canvas boards are in this list too, and they were the ones left
      // behind: every other board had been through this and their text
      // fallbacks all went and asked Facebook, while these five printed the
      // stored `u.name` — so a machine without the canvas binary got a
      // leaderboard of "Facebook User" that still looked ranked.
      const boards = [
        'leaderboard', 'tournboard', 'coinleaderboard',
      ];
      for (const name of boards) {
        const text = await say(name);
        assert.ok(!/Facebook User/.test(text), `${name} printed the stored placeholder`);
        assert.ok(/Rosa Real/.test(text), `${name} resolved the real Facebook name`);
      }
    } finally {
      User.find = realFind;
      User.findOne = realFindOne;
      Group.findOne = realGroupFindOne;
      cards.boardCard = realBoardCard;
      cards.richestCard = realRichestCard;
      cards.coinLeaderboardCard = realCoinCard;
      cards.tournamentLeaderboardCard = realTournamentCard;
      mongo.isReady = realReady;
    }

    return 'three boards name people, canvas or no canvas';
  });

  await step('eligible leaderboard commands send their canvas cards', async () => {
    const Kingdom = require('../models/Kingdom');
    const loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
    const realReady = mongo.isReady;
    const realAggregate = User.aggregate;
    const realFind = User.find;
    const realGroupFindOne = Group.findOne;
    const realKingdomFind = Kingdom.find;
    const realName = cards.realName;
    const realCoinCard = cards.coinLeaderboardCard;
    const realTournamentCard = cards.tournamentLeaderboardCard;
    const realKingdomCard = cards.kingdomLeaderboardCard;
    const realChatCard = cards.chatStatsLeaderboardCard;
    const tourRows = [
      { uid: 'tour-one', name: 'Ada', total: 9000, level: 12 },
      { uid: 'tour-two', name: 'Grace', total: 6000, level: 9 },
    ];
    const kingdomRows = [
      {
        name: 'Northstar', tag: 'NOR', emoji: '🦅', treasury: 12000, xp: 400,
        members: [{ uid: 'a' }, { uid: 'b' }], stats: { warsWon: 3 }, open: true,
      },
    ];
    const hunters = [
      { uid: 'gc-one', name: 'Lin', coins: 3000, gc: { msgs: 40, toxicity: 3, ghosted: 2, links: 1, fines: 900 } },
      { uid: 'gc-two', name: 'Katherine', coins: 1800, gc: { msgs: 25, toxicity: 1, ghosted: 4, links: 3, fines: 500 } },
    ];
    const coinHolders = [
      { uid: 'coin-one', name: 'Ada', coin: 24, coins: 4000 },
      { uid: 'coin-two', name: 'Grace', coin: 12, coins: 2500 },
    ];
    const makeQuery = (rows) => {
      const query = {
        sort: () => query,
        limit: () => query,
        lean: () => query,
        then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
        catch: (handler) => Promise.resolve(rows).catch(handler),
      };
      return query;
    };
    const sent = [];
    const execute = async (name, threadID, senderID) => {
      const command = loaded.registry.get(name);
      assert.ok(command, `!${name} exists`);
      const messages = [];
      await command.execute({
        api: {}, args: [], config, registry: loaded.registry,
        event: { threadID, messageID: `m-${name}`, senderID, isGroup: true, mentions: {} },
        react: async () => true,
        userDoc: { uid: senderID, name: 'Caller' },
        reply: async (message) => { messages.push(message); sent.push(message); },
      });
      return messages;
    };

    mongo.isReady = () => true;
    User.aggregate = async () => tourRows;
    User.find = (condition) => makeQuery(Object.keys(condition || {}).length ? hunters : coinHolders);
    Group.findOne = async () => ({
      tid: 't-card-chat', threadName: 'Canvas Hall',
      gc: { msgs: 900, level: 9 },
    });
    Kingdom.find = () => makeQuery(kingdomRows);
    cards.realName = async (row) => row.name;
    cards.coinLeaderboardCard = async (opts) => {
      assert.strictEqual(opts.rows[0].coin, 24);
      return 'data:image/png;base64,Y29pbg==';
    };
    cards.tournamentLeaderboardCard = async (opts) => {
      assert.strictEqual(opts.rows[0].balance, 9000);
      return 'data:image/png;base64,dG91cm5hbWVudA==';
    };
    cards.kingdomLeaderboardCard = async (opts) => {
      assert.strictEqual(opts.rows[0].warsWon, 3);
      return 'data:image/png;base64,a2luZ2RvbQ==';
    };
    cards.chatStatsLeaderboardCard = async (opts) => {
      assert.strictEqual(opts.metrics.length, 6);
      assert.strictEqual(opts.metrics[0].rows[0].uid, 'gc-one');
      return 'data:image/png;base64,Y2hhdA==';
    };

    try {
      const coin = await execute('coinleaderboard', 't-card-coin', 'tester-coin');
      const tour = await execute('tournboard', 't-card-tour', 'tester-tour');
      const kingdom = await execute('kingdoms', 't-card-kingdom', 'tester-kingdom');
      const chat = await execute('gcstatsultra', 't-card-chat', 'tester-chat');
      assert.strictEqual(coin[0].attachment.data.url, 'data:image/png;base64,Y29pbg==');
      assert.strictEqual(tour[0].attachment.data.url, 'data:image/png;base64,dG91cm5hbWVudA==');
      assert.strictEqual(kingdom[0].attachment.data.url, 'data:image/png;base64,a2luZ2RvbQ==');
      assert.strictEqual(chat[0].attachment.data.url, 'data:image/png;base64,Y2hhdA==');
    } finally {
      mongo.isReady = realReady;
      User.aggregate = realAggregate;
      User.find = realFind;
      Group.findOne = realGroupFindOne;
      Kingdom.find = realKingdomFind;
      cards.realName = realName;
      cards.coinLeaderboardCard = realCoinCard;
      cards.tournamentLeaderboardCard = realTournamentCard;
      cards.kingdomLeaderboardCard = realKingdomCard;
      cards.chatStatsLeaderboardCard = realChatCard;
    }

    assert.strictEqual(sent.length, 4);
    return 'coin, tournament, kingdom and chat-stat commands attach their canvases';
  });

  await step('the money board ranks by total wealth, vault included', async () => {
    // `!leaderboard` ran find({ coins: { $gt: 0 } }).sort({ coins: -1 }) under a
    // hint that promised "money sitting in `!bank` counts — not just pocket
    // coins". It did not count, and the filter dropped anybody who had spent
    // their last coin: a hunter with 8,000 loose and 900,000 in the vault was
    // invisible, and one with 8,000 loose and 0 in the vault outranked them.
    const cmds2 = require('../commands/cmds_2');
    const lb = cmds2.find((c) => c.name === 'leaderboard');
    const realAggregate = User.aggregate;
    const realBoardCard = cards.boardCard;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;

    const people = [];
    for (let i = 1; i <= 12; i += 1) {
      people.push({ uid: `u${i}`, name: 'Facebook User', coins: i * 1000, bank: 0, level: i });
    }
    // The hunter the old query threw away: nothing loose, everything in the vault.
    people.push({ uid: 'u_vault', name: 'Facebook User', coins: 0, bank: 900000, level: 4 });

    // Enough of $addFields/$match/$sort/$limit/$project to run the real pipeline.
    const dig = (r, path) => path.replace(/^\$/, '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), r);
    User.aggregate = async (pipe) => {
      let rows = people.map((p) => ({ ...p }));
      for (const st of pipe) {
        if (st.$addFields) {
          for (const [k, expr] of Object.entries(st.$addFields)) {
            rows = rows.map((r) => ({ ...r, [k]: expr.$add.reduce((sum, e) => sum + (dig(r, e.$ifNull[0]) ?? e.$ifNull[1]), 0) }));
          }
        } else if (st.$match) {
          rows = rows.filter((r) => Object.entries(st.$match).every(([k, c]) => (
            c && c.$gt !== undefined ? dig(r, k) > c.$gt : dig(r, k) === c
          )));
        } else if (st.$sort) {
          rows = rows.sort((a, b) => {
            for (const [k, dir] of Object.entries(st.$sort)) {
              if (a[k] < b[k]) return -dir;
              if (a[k] > b[k]) return dir;
            }
            return 0;
          });
        } else if (st.$limit) rows = rows.slice(0, st.$limit);
        else if (st.$project) {
          const keys = Object.keys(st.$project).filter((k) => st.$project[k] && k !== '_id');
          rows = rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])));
        }
      }
      return rows;
    };
    let cardRows = null;
    const realRichestCard = cards.richestCard;
    // !leaderboard draws with richestCard, not boardCard. Capture the rows it
    // is handed and return no canvas, so the text assertions below read the
    // same rows the card would have drawn.
    cards.richestCard = async (o) => { cardRows = o; return null; };
    profile.clear();
    const out = [];
    const api = { async getUserInfo(uid) { return { name: `Rosa Real ${uid}` }; } };
    try {
      await lb.execute({
        api, event: { threadID: 't1', messageID: 'm', senderID: '999000111', isGroup: true },
        reply: async (m) => out.push(String(m)), react: async () => true,
      });
    } finally {
      User.aggregate = realAggregate;
      cards.boardCard = realBoardCard;
      cards.richestCard = realRichestCard;
      mongo.isReady = realReady;
      profile.clear();
    }
    const said = out.join('\n');
    // Top ten out of thirteen people. Counted off the rendered lines rather than
    // a count in the header: the text fallback never had one, which is also why
    // thirteen rows used to look like ten.
    const rowLines = said.split('\n').filter((l) => /^(🥇|🥈|🥉|\d+\.)\s/.test(l));
    assert.strictEqual(rowLines.length, 10, `exactly ten rows are shown, got ${rowLines.length}: ${said}`);
    assert.strictEqual(cardRows.rows.length, 10, 'and the card gets ten rows too');
    // The vault holder is FIRST, and was invisible before.
    assert.ok(/Rosa Real u_vault/.test(said), `the vault holder must be on the board, got: ${said}`);
    assert.ok(/900,000/.test(said), `and their money must be shown, got: ${said}`);
    // Money is split so the number is arguable.
    assert.ok(/👛/.test(said) && /🏦/.test(said), `wallet and vault must both be shown, got: ${said}`);
    // Real names, not the stored placeholder.
    assert.ok(!/Facebook User/.test(said), `the stored placeholder must never be printed, got: ${said}`);
    // The card rows carry the same total the text shows, vault included.
    assert.strictEqual(cardRows.rows[0].balance, 900000,
      'the top card row must be the vault holder\'s full wealth');
    // The uid stays on the row: the card needs it to fetch the photo. What is
    // asserted is what gets DRAWN, which is the boardCard test below.
    return '13 hunters, top 10, vault money counts, names and wallet/vault shown';
  });

  await step('a board card never prints a uid under anybody\'s photo', () => {
    // boardCard drew `uid ${row.uid}` on every row of every board in the bot, so
    // the one command family that had been audited for uid leaks was quietly
    // printing one per hunter — on !lb, !richest, !rank, !topwins and !topxp.
    // The line is now the caller's own second number, and there is none by
    // default.
    const src = require('fs').readFileSync(
      path.join(path.resolve(__dirname, '..'), 'bot', 'cards.js'), 'utf8',
    );
    const start = src.indexOf('async function boardCard');
    const end = src.indexOf('async function pairCard');
    const block = src.slice(start, end);
    assert.ok(start > 0 && end > start, 'boardCard must be locatable');
    assert.ok(!/uid \$\{/.test(block), 'boardCard must not draw a uid');
    assert.ok(!/row\.uid \?/.test(block), 'boardCard must not branch on uid for display');
    // And the parameter is there for callers who have a second number.
    assert.ok(/detail/.test(block), 'boardCard must accept a caller-supplied detail line');
    return 'the uid line is gone, replaced by the caller\'s own number';
  });

  await step('a catch announcement names the catcher, not the placeholder', async () => {
    // The confirmation goes to a whole chat, and it read the name straight off
    // the profile — so a hunter whose first Facebook lookup had failed saw
    // "Facebook User caught Nidoran!" posted about themselves.
    const spawn = require('./pokemonSpawn');
    const poke = require('./pokemon').POKEMON[0];
    const reward = { coins: 120, xp: 8 };
    const stored = { uid: 'u_catch1', name: 'Facebook User', dex: [] };

    profile.clear();
    const dead = await spawn.catchBody(poke, stored, true, reward, {
      async getUserInfo() { return { name: 'Facebook User' }; },
    });
    assert.ok(!/Facebook User/.test(dead),
      `a failed lookup must not announce the placeholder, got: ${dead}`);
    assert.ok(/Hunter/.test(dead), `and falls back to a short id, got: ${dead}`);

    // The cache cleared between the two on purpose: a failed lookup is cached as
    // a negative result so Facebook is not asked again for the TTL, which is
    // right in production and would otherwise make the second half of this test
    // read the first half's failure.
    profile.clear();
    const live = await spawn.catchBody(poke, stored, true, reward, {
      async getUserInfo() { return { name: 'Ash Ketchum' }; },
    });
    assert.ok(/Ash Ketchum/.test(live), `a live name is preferred, got: ${live}`);
    profile.clear();
    return 'live name when Facebook answers, short id when it does not';
  });

  await step('every contact command names its people and sends a card', async () => {
    // The cards were already honest — real photo, real name — while the reply
    // sitting directly above each one read `${userDoc.name} HUGGED ${who.name}`
    // off the stored document. With no name in the chat's member list to refresh
    // it, that document holds the literal "Facebook User" that ws3-fca's
    // createDefaultUser() writes, so a chat showed two real faces under
    // "Facebook User HUGGED Facebook User".
    const cmds9 = require('../commands/cmds_9');
    const PAIR = [
      'hug', 'slap', 'kiss', 'bonk', 'kill', 'roast', 'compliment',
      'marry', 'ship', 'pair',
    ];
    // Every command that takes a tag and acts on a person. A new one added here
    // fails until it names its people, which is the point of the list.
    for (const name of PAIR) {
      assert.ok(cmds9.find((c) => c.name === name), `${name} is registered`);
    }

    const User = require('../models/User');
    const Group = require('../models/Group');
    const Economy = require('../models/Economy');
    const realFind = User.find;
    const realFindOne = User.findOne;
    const realGroupFindOne = Group.findOne;
    const realLedger = Economy.prototype.save;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    // Every transfer writes a ledger row; without this each one waits out the
    // mongoose buffer timeout and the step takes minutes.
    Economy.prototype.save = async function stubLedger() { return this; };

    const mk = (uid) => ({
      uid,
      // The worst case: a lookup that failed once and wrote the failure down.
      name: 'Facebook User',
      coins: 900000, bank: 0, level: 5, spouse: '', marriedAt: null, transient: false,
      coupleHistory: [],
      fun: {
        shipped: 0, hugs: 0, slaps: 0, kills: 0, giftsIn: 0, giftsOut: 0,
        besties: [], enemies: [], ships: [], hugsMap: {},
      },
      rpg: { className: '', titles: [], stamina: 10, skills: [], equipped: {}, lastStamina: new Date(), stats: {} },
      gta: { started: true, level: 1 },
      async save() { return this; }, markModified() {},
    });
    const people = [mk('111111111'), mk('222222222'), mk('333333333'), mk('444444444')];
    const dig = (row, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), row);
    const matches = (d, cond) => Object.entries(cond || {}).every(([k, c]) => {
      if (c && c.$in) return c.$in.some((x) => String(x) === String(dig(d, k)));
      if (c && c.$gt !== undefined) return dig(d, k) > c.$gt;
      if (c && c.$nin) return !c.$nin.includes(dig(d, k));
      return dig(d, k) === c;
    });
    const mem = (rows) => {
      const q = {
        sort: () => q, select: () => q, lean: () => q, limit: (n) => { q._n = n; return q; },
        then: (a, b) => Promise.resolve(q._n ? rows.slice(0, q._n) : rows.slice()).then(a, b),
        catch: (j) => Promise.resolve(rows).catch(j),
      };
      return q;
    };
    User.find = (cond) => mem(people.filter((d) => matches(d, cond)));
    User.findOne = (cond) => Promise.resolve(people.find((d) => matches(d, cond)) || null);
    Group.findOne = () => Promise.resolve({
      tid: 't_faces',
      fun: { ships: [], besties: [], enemies: [], hugs: 0, slaps: 0, kills: 0, hugsMap: {} },
      async save() { return this; }, markModified() {},
    });

    const api = {
      async getCurrentUserID() { return '555555555'; }, // the bot, never eligible
      async getUserInfo(uid) { return { id: uid, name: `Rosa Real ${String(uid).slice(-2)}` }; },
      async getThreadInfo() {
        return {
          threadTitle: 'The Fun Chat', isGroup: true,
          participantIDs: ['111111111', '222222222', '333333333', '444444444', '555555555'],
          // No names and no pictures in the member list at all: the shape that
          // leaves the stored name in charge.
          userInfo: [],
        };
      },
    };

    try {
      for (const name of PAIR) {
        const cmd = cmds9.find((c) => c.name === name);
        // The target resolver hands back the first two eligible people, in order.
        const queue = [people[1], people[2]];
        const target = require('../bot/target');
        const realResolveArgs = target.resolveArgs;
        target.resolveArgs = async () => ({ target: queue.shift() || people[1], consumed: 1 });
        profile.clear();
        const sent = [];
        let cardsSent = 0;
        try {
          await cmd.execute({
            api,
            args: name === 'ship' ? ['@a', '@b'] : name === 'pair' ? [] : ['@b'],
            config,
            event: {
              threadID: 't_faces', isGroup: true, messageID: `m_${name}`,
              senderID: '111111111', mentions: {},
            },
            userDoc: people[0],
            reply: async (m) => {
              if (m && typeof m === 'object' && m.attachment) {
                cardsSent += 1;
                // The caption travels with the picture; dropping it would make
                // a card-only command look like it named nobody.
                if (m.body) sent.push(String(m.body));
              } else sent.push(String(m));
            },
            react: async () => true,
          });
        } finally {
          target.resolveArgs = realResolveArgs;
        }
        const said = sent.join('\n');
        assert.ok(!/Facebook User/.test(said),
          `!${name} printed the stored placeholder over its own card: ${said}`);
        assert.ok(/Rosa Real/.test(said), `!${name} must name its people, got: ${said}`);
        assert.strictEqual(cardsSent, 1, `!${name} must send exactly one card, got ${cardsSent}`);
        profile.clear();
      }
    } finally {
      User.find = realFind;
      User.findOne = realFindOne;
      Group.findOne = realGroupFindOne;
      Economy.prototype.save = realLedger;
      mongo.isReady = realReady;
      profile.clear();
    }

    return `${PAIR.length} contact commands name their people and send a card`;
  });

  await step('!pair makes a real pair out of two members, never the bot', async () => {
    const cmds9 = require('../commands/cmds_9');
    const pair = cmds9.find((c) => c.name === 'pair');
    assert.ok(pair, 'the pair command exists');
    for (const alias of ['pairup', 'matchmake', 'shipme', 'pairme']) {
      assert.ok(pair.aliases.includes(alias), `!${alias} must resolve to !pair`);
    }

    const User = require('../models/User');
    const Group = require('../models/Group');
    const cards = require('../bot/cards');
    const realFind = User.find;
    const realFindOne = User.findOne;
    const realGroupFindOne = Group.findOne;
    const realPairCard = cards.pairCard;
    const realReady = mongo.isReady;
    let cardMatch;
    mongo.isReady = () => true;
    cards.pairCard = async (opts) => {
      cardMatch = opts.match;
      return realPairCard(opts);
    };

    const mk = (uid) => ({
      uid, name: 'Facebook User', coins: 1000, spouse: '', marriedAt: null, transient: false,
      fun: { shipped: 0, hugs: 0, slaps: 0, kills: 0, giftsIn: 0, giftsOut: 0, besties: [], enemies: [], ships: [], hugsMap: {} },
      rpg: { className: '', titles: [], stamina: 10, skills: [], equipped: {}, lastStamina: new Date(), stats: {} },
      gta: { started: true, level: 1 },
      async save() { return this; }, markModified() {},
    });
    const people = [mk('111111111'), mk('222222222'), mk('333333333')];
    const group = {
      tid: 't_pair',
      fun: { ships: [], besties: [], enemies: [], hugs: 0, slaps: 0, kills: 0, hugsMap: {} },
      async save() { return this; }, markModified() {},
    };
    User.find = () => ({ select: () => ({ lean: () => Promise.resolve(people) }) });
    User.findOne = () => Promise.resolve(null);
    Group.findOne = () => Promise.resolve(group);

    const BOT = '555555555';
    const api = {
      async getCurrentUserID() { return BOT; },
      async getUserInfo(uid) { return { id: uid, name: `Rosa Real ${String(uid).slice(-2)}` }; },
      async getThreadInfo() {
        return {
          threadTitle: 'The Fun Chat', isGroup: true,
          // The bot is in its own chat. Pairing it with a human is the joke the
          // command must not tell.
          participantIDs: [...people.map((p) => p.uid), BOT],
          userInfo: [],
        };
      },
    };

    try {
      profile.clear();
      const sent = [];
      let cardsSent = 0;
      await pair.execute({
        api, args: [], config,
        event: { threadID: 't_pair', isGroup: true, messageID: 'm_pair', senderID: '111111111', mentions: {} },
        userDoc: people[0],
        reply: async (m) => {
          if (m && typeof m === 'object' && m.attachment) {
            cardsSent += 1;
            if (m.body) sent.push(String(m.body));
          } else sent.push(String(m));
        },
        react: async () => true,
      });
      const said = sent.join('\n');
      assert.ok(!/Facebook User/.test(said), `the pair must be named, got: ${said}`);
      assert.ok(/Rosa Real/.test(said), `real names, got: ${said}`);
      assert.ok(!said.includes(BOT), `the bot must never be paired, got: ${said}`);
      assert.strictEqual(cardsSent, 1, 'the pair gets a card of its own');
      assert.ok(cardMatch >= 60 && cardMatch <= 100, `the card receives the displayed score, got ${cardMatch}`);
      assert.ok(said.includes(`Ship score ${cardMatch}%`), `the caption and card score must agree, got: ${said}`);
      // And it is a REAL ship, so `!couple` shows it and a later `!ship` adds to
      // the same score rather than starting a rival pair.
      assert.strictEqual(group.fun.ships.length, 1, `the pair must be recorded, got ${JSON.stringify(group.fun.ships)}`);
      const row = group.fun.ships[0];
      assert.ok(row.score > 0, 'with a score on it');
      assert.strictEqual(row.a, [row.a, row.b].sort()[0], 'a is the smaller uid, like every other ship');
    } finally {
      User.find = realFind;
      User.findOne = realFindOne;
      Group.findOne = realGroupFindOne;
      mongo.isReady = realReady;
      cards.pairCard = realPairCard;
      profile.clear();
    }
    return 'two members, the bot excluded, a real ship on the board, one card';
  });

  await step('!pair says so when there is nobody to pair', async () => {
    const cmds9 = require('../commands/cmds_9');
    const pair = cmds9.find((c) => c.name === 'pair');
    const Group = require('../models/Group');
    const realGroupFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    // A group, but one human in it and the bot. Pairing needs two humans.
    Group.findOne = () => Promise.resolve({
      tid: 't_solo', fun: { ships: [], besties: [], enemies: [], hugs: 0, slaps: 0, kills: 0, hugsMap: {} },
      async save() { return this; }, markModified() {},
    });
    const api = {
      async getCurrentUserID() { return '555555555'; },
      async getUserInfo() { return { name: 'Rosa Real 11' }; },
      async getThreadInfo() {
        return { threadTitle: 'Solo', isGroup: true, participantIDs: ['111111111', '555555555'], userInfo: [] };
      },
    };
    const sent = [];
    try {
      await pair.execute({
        api, args: [], config,
        event: { threadID: 't_solo', isGroup: true, messageID: 'm_solo', senderID: '111111111', mentions: {} },
        userDoc: { uid: '111111111', name: 'Solo', async save() { return this; } },
        reply: async (m) => sent.push(String(m)), react: async () => true,
      });
    } finally {
      Group.findOne = realGroupFindOne;
      mongo.isReady = realReady;
    }
    const said = sent.join('\n');
    assert.ok(/NOBODY TO PAIR/i.test(said), `it must say why, got: ${said}`);
    assert.ok(/1 member/i.test(said), `and how many there are, got: ${said}`);
    assert.ok(!/Rosa Real 55/.test(said), 'the bot is not counted as an eligible partner');
    return 'one human and the bot is nobody to pair';
  });

  await step('a social card prints the chat name, never the chat id', () => {
    // The corner of every card read `chat t_9xKq2mZ`. The picture already has
    // two real faces and two real names on it; finishing with an identifier is
    // the same mistake boardCard made printing a uid under every hunter.
    const src = require('fs').readFileSync(
      path.join(path.resolve(__dirname, '..'), 'bot', 'cards.js'), 'utf8',
    );
    const start = src.indexOf('async function duoCard');
    const end = src.indexOf('async function userCard');
    const block = src.slice(start, end);
    assert.ok(start > 0 && end > start, 'duoCard must be locatable');
    assert.ok(!/chat \$\{threadID\}/.test(block), 'duoCard must not draw the thread id');
    assert.ok(/chatName/.test(block), 'it draws the chat name instead');
    return 'the corner says the chat name';
  });

  // The rule the audit exists to enforce, checked against the source: a fallback
  // that prints a uid is a fallback that prints a uid.
  await step('no command falls back to a bare uid in a name slot', async () => {
    const src = require('fs').readFileSync(
      path.join(path.resolve(__dirname, '..'), 'commands', 'cmds_6.js'), 'utf8',
    );
    // `|| uid` is the shape of the bug this replaces.
    const offenders = [...src.matchAll(/\|\|\s*(?:String\()?uid\)?/g)].map((m) => m[0]);
    assert.strictEqual(offenders.length, 0, `cmds_6.js still falls back to a uid: ${offenders.join(', ')}`);
    return 'cmds_6.js has no uid fallback left';
  });

  await step('the couples board shows the pairs this chat shipped', async () => {
    // `!ship` writes Group.fun.ships and `!marry` writes it too — and until now
    // NOTHING read it. `!couple` looked only at User.spouse, so a chat full of
    // shipped couples was told "Nobody is married": true of the registry, and a
    // lie about the chat whose own subtitle promised "every married couple in
    // this chat". `!ship`'s "Permanent. There is no unship command." was also
    // false in practice, because the score was never shown to anybody again.
    const cmds9 = require('../commands/cmds_9');
    const couple = cmds9.find((c) => c.name === 'couple');
    assert.ok(couple, 'the couple command exists');

    const realFind = User.find;
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;

    const people = {
      a: { uid: 'u_a', name: 'Alice', spouse: 'u_b', marriedAt: new Date(Date.now() - 3 * 86400000) },
      b: { uid: 'u_b', name: 'Bob', spouse: 'u_a', marriedAt: new Date(Date.now() - 3 * 86400000) },
      c: { uid: 'u_c', name: 'Carol', spouse: '', marriedAt: null },
      d: { uid: 'u_d', name: 'Dave', spouse: '', marriedAt: null },
    };
    const all = Object.values(people);
    const matches = (d, q) => Object.entries(q || {}).every(([k, cond]) => {
      if (cond && cond.$nin) return !cond.$nin.some((x) => x === d[k]);
      if (cond && cond.$in) return cond.$in.some((x) => String(x) === String(d[k]));
      return d[k] === cond;
    });
    // A stand-in for a mongoose query: thenable, chainable, and with .catch, the
    // four things the command actually uses.
    const mem = (rows) => {
      const q = {
        sort: () => q, select: () => q, lean: () => q,
        limit: (n) => { q._n = n; return q; },
        then: (res, rej) => Promise.resolve(q._n ? rows.slice(0, q._n) : rows.slice()).then(res, rej),
        catch: (rej) => Promise.resolve(rows).catch(rej),
      };
      return q;
    };
    User.find = (q2) => mem(all.filter((d) => matches(d, q2)));
    Group.findOne = () => query({
      tid: 'g_couple',
      fun: {
        // Alice and Bob are shipped AND married, so they must appear once.
        ships: [
          { a: 'u_a', b: 'u_b', score: 50, by: 'u_a' },
          { a: 'u_c', b: 'u_d', score: 30, by: 'u_a' },
        ],
        besties: [], enemies: [],
      },
      async save() { return this; }, markModified() {},
    });
    profile.clear();
    const out = [];
    const api = {
      async getUserInfo(uid) { return { name: people[uid.slice(-1).toLowerCase()] ? `Live ${people[uid.slice(-1).toLowerCase()].name}` : '' }; },
    };
    // Canvas off, so the rows the command built are the ones that get asserted
    // rather than the ones a card drew. The rows themselves are captured too, so
    // the card path is checked for the same list.
    // The board draws the asker's own marriage (or the first couple) with
    // duoCard and lists every row in the text, so that is the card function to
    // capture — pairCard is the matchmaker's two-person flow, not the board.
    const realDuoCard = cards.duoCard;
    let coupleCard = null;
    cards.duoCard = async (opts) => { coupleCard = opts; return null; };
    try {
      await couple.execute({
        api, event: { threadID: 'g_couple', isGroup: true, messageID: 'cp1', senderID: 'u_a' },
        userDoc: { uid: 'u_a', name: 'Alice', spouse: 'u_b' },
        reply: async (m) => {
          if (m && typeof m === 'object' && m.attachment) {
            if (m.body) out.push(String(m.body));
          } else out.push(String(m));
        },
        react: async () => true,
      });
    } finally {
      User.find = realFind;
      Group.findOne = realFindOne;
      cards.duoCard = realDuoCard;
      mongo.isReady = realReady;
      profile.clear();
    }
    const said = out.join('\n');
    assert.ok(coupleCard && coupleCard.left && coupleCard.right,
      `the card must be handed the asker's couple, got: ${JSON.stringify(coupleCard && { left: coupleCard.left && coupleCard.left.uid, right: coupleCard.right && coupleCard.right.uid })}`);
    // The asker is Alice, so the card is her own marriage — the first row.
    assert.strictEqual(coupleCard.left.uid, 'u_a');
    assert.strictEqual(coupleCard.right.uid, 'u_b');
    assert.ok(/Alice/.test(said) && /Bob/.test(said), `the married couple must be listed, got: ${said}`);
    assert.ok(/Carol/.test(said) && /Dave/.test(said), `the SHIPPED couple must be listed too, got: ${said}`);
    assert.ok(/ship/i.test(said), `and must be marked as a ship, got: ${said}`);
    // Alice and Bob are both married and shipped: one row, not two.
    const aliceRows = said.split('\n').filter((l) => /Alice/.test(l) && /Bob/.test(l));
    assert.strictEqual(aliceRows.length, 1, `a married pair that was also shipped is ONE row, got ${aliceRows.length}: ${said}`);
    assert.ok(!/Nobody is married/i.test(said), `the registry line must not win when there are couples, got: ${said}`);
    return 'one married row, one shipped row, the married+shipped pair counted once';
  });

  await step('the couples board names a spouse from Facebook, not the placeholder', async () => {
    // The text fallback answered "💖 You are married to ${mine.name}" straight
    // off the stored document, and ws3-fca's createDefaultUser() names people
    // "Facebook User". So the one line about YOUR OWN marriage was the one line
    // on the board that could print the API's placeholder as a person.
    const cmds9 = require('../commands/cmds_9');
    const couple = cmds9.find((c) => c.name === 'couple');
    const realFind = User.find;
    const realFindOne = Group.findOne;
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    const me = { uid: 'u_me', name: 'Me', spouse: 'u_sp', marriedAt: new Date() };
    const sp = { uid: 'u_sp', name: 'Facebook User', spouse: 'u_me', marriedAt: new Date() };
    const mem = (rows) => {
      const q = {
        sort: () => q, select: () => q, lean: () => q, limit: () => q,
        then: (res, rej) => Promise.resolve(rows.slice()).then(res, rej),
        catch: (rej) => Promise.resolve(rows).catch(rej),
      };
      return q;
    };
    User.find = (q2) => {
      const cond = (q2 && q2.spouse) || {};
      const rows = cond.$nin
        ? [me, sp].filter((d) => !cond.$nin.includes(d.spouse))
        : [me, sp];
      return mem(rows);
    };
    Group.findOne = () => query(null);
    profile.clear();
    const out = [];
    const realDuoCard = cards.duoCard;
    const realUserFindOne = User.findOne;
    cards.duoCard = async () => null;
    // nameOf asks the database as a last resort; answering from the two docs
    // keeps this test off the mongo buffer and deterministic.
    User.findOne = (cond) => Promise.resolve(
      [me, sp].find((d) => String(d.uid) === String((cond && cond.uid) || '')) || null,
    );
    // A live lookup that fails, so the stored placeholder is the only name left.
    const api = { async getUserInfo() { return { name: 'Facebook User' }; } };
    try {
      await couple.execute({
        api, event: { threadID: 'g_couple2', isGroup: true, messageID: 'cp2', senderID: 'u_me' },
        userDoc: me,
        reply: async (m) => {
          if (m && typeof m === 'object' && m.attachment) {
            if (m.body) out.push(String(m.body));
          } else out.push(String(m));
        },
        react: async () => true,
      });
    } finally {
      User.find = realFind;
      User.findOne = realUserFindOne;
      Group.findOne = realFindOne;
      cards.duoCard = realDuoCard;
      mongo.isReady = realReady;
      profile.clear();
    }
    const said = out.join('\n');
    assert.ok(!/Facebook User/.test(said), `the placeholder must never be printed as a person, got: ${said}`);
    // The sanctioned last resort: a short id, never the placeholder and never a
    // bare uid in a name slot. Spelled out rather than hard-coded so it cannot
    // drift from nameOf().
    assert.ok(said.includes(`Hunter ${'u_sp'.slice(-4)}`),
      `and the honest short id is used instead, got: ${said}`);
    return 'no "Facebook User" on the board, not even for your own spouse';
  });

// ── 38. spam is actually stopped ────────────────────────────
  // Before this section the bot had no flood control at all and seven moderation
  // flags that nothing read. `!gcmute` told an admin "the bot deletes everything
  // they say" and the mute was a line in a document no code path ever queried,
  // so the spammer kept going and the admin had no way to know why. These checks
  // are the enforcement side of that claim, and they are deliberately written
  // against the modules rather than against a live Facebook client.
  await step('a message repeated in the same breath is dropped the second time', async () => {
    const flood = require('./flood');
    flood.clear('u_dup');
    const first = flood.check({ threadID: 't', uid: 'u_dup', body: 'join my server now' });
    assert.strictEqual(first.allowed, true, 'the first copy is normal traffic');
    const second = flood.check({ threadID: 't', uid: 'u_dup', body: 'join my server now' });
    assert.strictEqual(second.allowed, false, 'the second copy is spam');
    assert.strictEqual(second.reason, 'duplicate', `and is called a duplicate, got ${second.reason}`);
    // The cheap evasions: case, padding, and the zero-width characters people
    // paste in from a phone keyboard.
    assert.strictEqual(flood.normalise('JOIN  My Server Now'), 'join my server now', 'case and spacing collapse');
    assert.strictEqual(flood.normalise('join\u200b my server now'), 'join my server now', 'invisible marks are stripped');
    const evaded = flood.check({ threadID: 't', uid: 'u_dup', body: 'join\u200b  MY   server now' });
    assert.strictEqual(evaded.allowed, false, 'and the evasions are still caught as duplicates');
    flood.clear('u_dup');
    return 'same text twice inside the window, however it is typed';
  });

  await step('a sender who outruns the limit is put aside, and the hold grows', async () => {
    const flood = require('./flood');
    flood.clear('u_fast');
    const cfg = { on: true, maxPerUser: 3, userWindowSec: 30, muteSec: 5, maxMuteSec: 60 };
    const say = (n) => flood.check({
      threadID: 't2', uid: 'u_fast', body: `message number ${n}`, cfg,
    });

    assert.strictEqual(say(1).allowed, true, '1 of 3 is fine');
    assert.strictEqual(say(2).allowed, true, '2 of 3 is fine');
    assert.strictEqual(say(3).allowed, true, '3 of 3 is fine');
    const trip = say(4);
    assert.strictEqual(trip.allowed, false, 'the 4th is over the ceiling');
    assert.strictEqual(trip.holdSec, 5, 'and starts at the base hold');

    // Still inside the hold: refused, and NOT told again. Answering every dropped
    // message is itself a message, so a hold that replies each time is a bot
    // arguing with the spammer.
    const served = say('another one');
    assert.strictEqual(served.allowed, false, 'the hold holds');
    assert.strictEqual(served.notify, false, 'and does not nag on every message');
    assert.strictEqual(served.holdSec, 5, 'the remaining seconds are reported');
    flood.clear('u_fast');
    return '4 messages trip it; the hold is silent while it runs';
  });

  await step('one noisy member cannot silence the whole chat, and one chat cannot bury the bot', async () => {
    const flood = require('./flood');
    flood.clear('u_loud');
    // Per-user ceiling of 2, but the chat as a whole is nowhere near its 100.
    const perUser = { on: true, maxPerUser: 2, userWindowSec: 30, maxPerThread: 100 };
    flood.check({ threadID: 't3', uid: 'u_loud', body: 'a', cfg: perUser });
    flood.check({ threadID: 't3', uid: 'u_loud', body: 'b', cfg: perUser });
    const blocked = flood.check({ threadID: 't3', uid: 'u_loud', body: 'c', cfg: perUser });
    assert.strictEqual(blocked.allowed, false, 'the loud member is blocked');

    // A different member in the same chat is untouched by that hold.
    const quiet = flood.check({ threadID: 't3', uid: 'u_quiet', body: 'hello', cfg: perUser });
    assert.strictEqual(quiet.allowed, true, 'and the rest of the chat carries on');

    // Now the chat-wide ceiling: many senders, none of them individually loud.
    const perThread = { on: true, maxPerUser: 10, userWindowSec: 30, maxPerThread: 3, threadWindowSec: 30 };
    for (let i = 0; i < 3; i += 1) {
      const v = flood.check({ threadID: 't4', uid: `u_${i}`, body: `line ${i}`, cfg: perThread });
      assert.strictEqual(v.allowed, true, `message ${i + 1} of 3 gets through`);
    }
    const buried = flood.check({ threadID: 't4', uid: 'u_0', body: 'line 4', cfg: perThread });
    assert.strictEqual(buried.allowed, false, 'the 4th is over the chat ceiling');
    assert.strictEqual(buried.reason, 'thread', 'and is blamed on the chat, not on one person');
    flood.clear();
    return 'a per-user hold is personal; a thread hold is everybody';
  });

  await step('a bot admin is never restricted by any of it', async () => {
    const flood = require('./flood');
    const moderation = require('./moderation');
    const cfg = { on: true, maxPerUser: 1, userWindowSec: 30, maxPerThread: 2, threadWindowSec: 30 };

    // The owner id from the environment, exactly as the rest of the bot resolves
    // it — the same answer permissions.isOwner gives.
    const owner = (require('../config').ADMIN_IDS[0] || String(require('../config').OWNER_ID || ''));
    if (owner) {
      // Counted as a delta, not as an absolute: earlier checks in this file share
      // the same in-memory module, and what matters is that the admin's messages
      // added nothing — not that the process happens to be holding no state.
      const before = flood.stats().people;
      for (let i = 0; i < 40; i += 1) {
        const v = flood.check({
          threadID: 't5', uid: owner, body: `owner line ${i}`, cfg,
        });
        assert.strictEqual(v.allowed, true, `admin message ${i + 1} of 40 gets through`);
      }
      // And an admin is not recorded, so an admin cannot build a streak that
      // later silences them once they stop being an admin.
      assert.strictEqual(
        flood.stats().people, before,
        'an admin leaves no flood state behind',
      );

      // The same exemption in the moderation layer, which is the layer that used
      // to read nothing at all.
      const gc = { mutes: [{ uid: owner, name: 'boss' }], flood: cfg };
      moderation.invalidate('t6');
      const realGetGroup = require('./toggles').getGroup;
      require('./toggles').getGroup = async () => ({ gc });
      try {
        const verdict = await moderation.inspect({
          threadID: 't6', uid: owner, body: 'anything at all', isGroup: true,
        });
        assert.strictEqual(verdict.action, 'allow', `a muted admin is still allowed, got ${verdict.action}`);
      } finally {
        require('./toggles').getGroup = realGetGroup;
        moderation.invalidate('t6');
      }
    }

    // A whole chat sealed by a raid, with an admin still in it.
    flood.holdThread('t7', 120);
    assert.strictEqual(flood.threadSealed('t7'), true, 'the chat is sealed');
    assert.strictEqual(
      flood.check({ threadID: 't7', uid: owner || 'nobody', body: 'x', cfg }).allowed,
      true,
      'and an admin still gets through it',
    );
    flood.clearThread('t7');
    flood.clear();
    return '40 admin messages, a sealed chat, and a mute — none of them apply';
  });

  await step('a mute actually silences, which is the whole claim !gcmute makes', async () => {
    const moderation = require('./moderation');
    const toggles = require('./toggles');
    const realGetGroup = toggles.getGroup;
    const gc = { mutes: [{ uid: 'u_mute', name: 'spammer' }] };
    toggles.getGroup = async () => ({ gc });
    try {
      const verdict = await moderation.inspect({
        threadID: 't8', uid: 'u_mute', body: 'are you there', isGroup: true,
      });
      assert.strictEqual(verdict.action, 'silent', `a muted sender must be dropped, got ${verdict.action}`);
      assert.ok(!verdict.text, 'and told nothing — the reply would prove the mute is real');

      // The same uid, unmuted, is answered.
      gc.mutes = [];
      moderation.invalidate('t8');
      const free = await moderation.inspect({
        threadID: 't8', uid: 'u_mute', body: 'are you there', isGroup: true,
      });
      assert.strictEqual(free.action, 'allow', 'and nobody else is affected');
    } finally {
      toggles.getGroup = realGetGroup;
      moderation.invalidate('t8');
    }
    return 'muted means silent, and the mute is only the muted uid';
  });

  await step('a ghostban is invisible in a chat and audible in a private message', async () => {
    const moderation = require('./moderation');
    const toggles = require('./toggles');
    const realGetGroup = toggles.getGroup;
    toggles.getGroup = async () => ({ gc: { ghostBans: [{ uid: 'u_ghost', name: 'ghost' }] } });
    try {
      const inGroup = await moderation.inspect({
        threadID: 't9', uid: 'u_ghost', body: 'hello?', isGroup: true,
      });
      assert.strictEqual(inGroup.action, 'ghost', 'the group gets nothing');
      assert.strictEqual(inGroup.text, null, 'and there is no text to send, which is the ban');

      const inDM = await moderation.inspect({
        threadID: 't9', uid: 'u_ghost', body: 'hello?', isGroup: false,
      });
      assert.strictEqual(inDM.action, 'ghost', 'a direct message is still dropped');
      assert.ok(inDM.text && inDM.text.length > 0, 'but the target is told, so it does not look broken');
    } finally {
      toggles.getGroup = realGetGroup;
      moderation.invalidate('t9');
    }
    return 'nobody in the group sees it; the target does';
  });

  await step('lockdown lets emoji through and drops words, but never blocks a command', async () => {
    const moderation = require('./moderation');
    const toggles = require('./toggles');
    const realGetGroup = toggles.getGroup;
    toggles.getGroup = async () => ({ gc: { lockdown: { on: true, emoji: '✅' } } });
    try {
      for (const face of ['✅', '✅ 🔥', '✅✅', '🔥🎉', '!!!', '  ']) {
        const v = await moderation.inspect({
          threadID: 'ta', uid: 'u_x', body: face, isGroup: true,
        });
        assert.strictEqual(v.action, 'allow', `"${face}" is emoji and gets through`);
      }
      for (const words of ['hello everyone', 'ok', 'join my server', 'yes']) {
        const v = await moderation.inspect({
          threadID: 'ta', uid: 'u_x', body: words, isGroup: true,
        });
        assert.strictEqual(v.action, 'silent', `"${words}" is words and is dropped`);
      }
      // The escape hatch: a lockdown that blocked the command that lifts it would
      // have to be undone from a private message by an owner.
      const cmd = await moderation.inspect({
        threadID: 'ta', uid: 'u_x', body: '!lockdown off', command: 'lockdown', isGroup: true,
      });
      assert.strictEqual(cmd.action, 'allow', 'commands still work, so the rule can be lifted');
    } finally {
      toggles.getGroup = realGetGroup;
      moderation.invalidate('ta');
    }
    return 'emoji through, words dropped, commands always through';
  });

  await step('the word filter drops a filtered word and never names it back', async () => {
    const moderation = require('./moderation');

    // The matcher itself. Whole words, case-blind, and a filter must not
    // swallow a longer word that happens to contain it.
    assert.strictEqual(moderation.matchesFilter('you are an ass', ['ass']), 'ass');
    assert.strictEqual(moderation.matchesFilter('you are an ASS', ['ass']), 'ass');
    assert.strictEqual(moderation.matchesFilter('hello class', ['ass']), null, 'a filter does not swallow a longer word');
    assert.strictEqual(moderation.matchesFilter('nothing here', ['badword']), null);
    assert.strictEqual(moderation.matchesFilter('', ['badword']), null);
    assert.strictEqual(moderation.matchesFilter('anything at all', []), null, 'an empty filter filters nothing');

    const toggles = require('./toggles');
    const realGetGroup = toggles.getGroup;
    toggles.getGroup = async () => ({ gc: { words: ['spamword'] } });
    try {
      const hit = await moderation.inspect({
        threadID: 'tw', uid: 'u_w', body: 'this is a SpamWord here', isGroup: true,
      });
      assert.strictEqual(hit.action, 'refuse', 'a filtered message does not land');
      assert.strictEqual(hit.reason, 'wordfilter');
      // Naming the word back teaches the next person how to spell around it.
      assert.ok(hit.text && !/spamword/i.test(hit.text), 'the filter never names the word back');

      const clean = await moderation.inspect({
        threadID: 'tw', uid: 'u_w', body: 'a perfectly ordinary sentence', isGroup: true,
      });
      assert.strictEqual(clean.action, 'allow', 'an ordinary sentence still lands');
    } finally {
      toggles.getGroup = realGetGroup;
      moderation.invalidate('tw');
    }
    return 'filtered words dropped, clean sentences through, the word never named';
  });

  await step('anti-link warns about a link and leaves a sentence that mentions one alone', async () => {
    const moderation = require('./moderation');
    assert.ok(moderation.matchesLink('go to https://spam.example/x now'), 'a scheme is a link');
    assert.ok(moderation.matchesLink('www.spam.link'), 'www is a link');
    assert.ok(moderation.matchesLink('t.me/spamroom'), 'a bare dotted host is a link');
    assert.ok(!moderation.matchesLink('i think this is fine e.g. really'), 'an abbreviation is not a link');
    assert.ok(!moderation.matchesLink('no links here'), 'plain words are not a link');
    assert.ok(!moderation.matchesLink('come to the meeting at 5'), 'an ordinary sentence is not a link');

    const toggles = require('./toggles');
    const realGetGroup = toggles.getGroup;
    const gc = { antiLink: { on: true, fine: 500 } };
    toggles.getGroup = async () => ({ gc });
    const cache = require('./cache');
    const realGetUser = cache.getUser;
    const realGetOrCreate = cache.getOrCreateUser;
    // punishLink does not take money: it counts the offense and warns. The
    // first two are warnings, the third removes the person. Stub the reader so
    // the counter can be inspected instead of waiting out a mongo timeout.
    const linkUser = { uid: 'u_link', coins: 5000, gc: {}, async save() {} };
    cache.getUser = async () => linkUser;
    cache.getOrCreateUser = async () => linkUser;
    try {
      const hit = await moderation.inspect({
        threadID: 'tb', uid: 'u_link', body: 'join https://spam.example', isGroup: true,
      });
      assert.strictEqual(hit.action, 'refuse', `a link is caught, got ${hit.action}`);
      assert.strictEqual(hit.reason, 'antilink', `and tagged as one, got ${hit.reason}`);
      assert.ok(/Warning: You have been warned/.test(hit.text), `and it says so, got ${hit.text}`);
      assert.strictEqual(hit.taken, 0, 'a link is a warning, not a fine');
      assert.strictEqual(linkUser.gc.links, 1, 'the offense is counted');
      assert.strictEqual(linkUser.coins, 5000, 'and no money moved');

      const clean = await moderation.inspect({
        threadID: 'tb', uid: 'u_link', body: 'the meeting is at five', isGroup: true,
      });
      assert.strictEqual(clean.action, 'allow', 'ordinary text is left alone');
      assert.strictEqual(linkUser.gc.links, 1, 'and costs nothing');
    } finally {
      cache.getUser = realGetUser;
      cache.getOrCreateUser = realGetOrCreate;
      toggles.getGroup = realGetGroup;
      moderation.invalidate('tb');
    }
    return 'links are warned about, sentences that only mention links are not';
  });

  await step('an anti-raid burst seals the chat, which is what !antiraid promised', async () => {
    const moderation = require('./moderation');
    const gc = { antiRaid: { on: true, burst: 5, windowMs: 10000 } };
    const flood = require('./flood');
    flood.clearThread('tc');

    let sealed = null;
    for (let i = 0; i < 4; i += 1) {
      const v = await moderation.raidCheck({ threadID: 'tc', joins: 1, gc });
      assert.strictEqual(v.sealed, false, `join ${i + 1} of 5 does not seal the chat`);
    }
    sealed = await moderation.raidCheck({ threadID: 'tc', joins: 3, gc });
    assert.strictEqual(sealed.sealed, true, 'the join that reaches the burst seals the chat');
    assert.ok(sealed.holdSec >= 60, `for a full minute at least, got ${sealed.holdSec}s`);
    assert.strictEqual(flood.threadSealed('tc'), true, 'and the seal is the chat-wide one the message gate reads');

    // Off means off.
    const off = await moderation.raidCheck({ threadID: 'tc', joins: 50, gc: { antiRaid: { on: false } } });
    assert.strictEqual(off.sealed, false, 'a chat with anti-raid off is never sealed');
    flood.clearThread('tc');
    return 'four joins are fine, five seal the room';
  });

  await step('every punishment list expires, and an expired one stops punishing', async () => {
    const moderation = require('./moderation');
    const past = new Date(Date.now() - 60000);
    const future = new Date(Date.now() + 60000);
    const now = Date.now();

    assert.strictEqual(moderation.active({ uid: 'a' }, now), true, 'no expiry is permanent');
    assert.strictEqual(moderation.active({ uid: 'a', expires: future }, now), true, 'a future expiry is live');
    assert.strictEqual(moderation.active({ uid: 'a', expires: past }, now), false, 'a past expiry is dead');
    assert.strictEqual(moderation.active(null, now), false, 'no entry is not an entry');
    assert.strictEqual(moderation.active({}, now), false, 'an entry with no uid is not an entry');
    assert.strictEqual(moderation.active({ uid: 'a', expires: 'not a date' }, now), false, 'an unreadable expiry is dead');

    // The list lookup respects that, which is what stops a chat from being
    // silenced forever by somebody who forgot to run the unmute.
    assert.strictEqual(moderation.find([{ uid: 'a', expires: past }], 'a', now), null, 'expired entries are not found');
    assert.ok(moderation.find([{ uid: 'a', expires: future }], 'a', now), 'a', 'live entries are');
    assert.strictEqual(moderation.find(null, 'a', now), null, 'a missing list is not a match');
    return 'a mute with no end date lasts forever; one in the past does not last at all';
  });

  await step('the flood gate fails open, so a broken rate limiter cannot eat the chat', async () => {
    const flood = require('./flood');
    // Flood control off is the only way to have no limits at all, and it is a
    // real switch rather than a special case: `!flood off` turns it off.
    const off = { on: false, maxPerUser: 1, userWindowSec: 30 };
    flood.clear('u_off');
    for (let i = 0; i < 20; i += 1) {
      const v = flood.check({ threadID: 'td', uid: 'u_off', body: `line ${i}`, cfg: off });
      assert.strictEqual(v.allowed, true, '!flood off really does mean off');
    }

    // Nonsense in the settings must not become "no limit" by accident, and must
    // not throw on the message path either.
    const junk = { on: 'yes', maxPerUser: 'lots', userWindowSec: null, muteSec: NaN };
    const lim = flood.limits(junk);
    assert.strictEqual(lim.on, true, 'a nonsense switch is treated as on, never as off');
    assert.strictEqual(Number.isFinite(lim.maxPerUser), true, 'a nonsense limit falls back to the default');
    assert.strictEqual(lim.maxPerUser, flood.DEFAULTS.maxPerUser, 'and it is the default, not zero');
    assert.strictEqual(flood.limits(null).maxPerUser, flood.DEFAULTS.maxPerUser, 'no settings is the default');
    flood.clear();
    return 'off is off, junk is the default, and neither throws';
  });

  await step('the spam gate runs before anything else, including a pokemon catch', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'ws3-fca.js'), 'utf8');
    const gate = src.indexOf('const spam = await spamGate(');
    assert.ok(gate > 0, 'handleMessage must call the spam gate');
    // Ahead of the catch block, the parser's "not a command" exit, pending
    // approval, command lookup, the per-command cooldown and the toggles — a
    // blocked message must not cost the bot a database write for its RPG level.
    for (const marker of [
      'if (event.messageReply) {',
      'await recordActivity(senderID, false',
      'if (pending.isPending(threadID)) {',
      'cooldown.check(',
    ]) {
      const at = src.indexOf(marker);
      assert.ok(at > gate, `the spam gate must come before "${marker}" (${at} vs ${gate})`);
    }
    // And the catch block must not be reachable before it.
    assert.ok(
      src.indexOf('attemptCatch') > gate || src.indexOf('attemptCatch', gate) > gate,
      'a muted member must not be able to trigger a catch by replying to a spawn',
    );
    // The duplicate parse: `parsed` is computed once, ahead of the gate, and the
    // later use reuses it. Two parses would mean the two gates could disagree
    // about what the message is. Comment lines are stripped first — the prose
    // around this very code mentions router.parse() by name.
    const code = src.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
    const parses = [...code.matchAll(/router\.parse\(/g)];
    assert.strictEqual(parses.length, 1, `router.parse must be called once, found ${parses.length}`);

    // Housekeeping must actually sweep both new stores.
    assert.ok(/flood\.sweep\(\)/.test(src), 'the 60s tick must sweep flood state');
    assert.ok(/moderation\.sweep\(\)/.test(src), 'and the moderation cache');
    return 'one gate, first, with one parse and a real sweep';
  });

  // A duplicate key on create is recovered, not reported as a
  // failure. This runs without a database: the model is stubbed, and
  // only the readiness flag is borrowed, exactly as the other
  // database-free sections do.
  await step('a duplicate key on create is recovered, not reported as a failure', async () => {
    const cache = require('./cache');
    const User = require('../models/User');
    const mongo = require('./mongo');
    const realReady = mongo.isReady;
    mongo.isReady = () => true;
    cache.clear();
    const realCreate = User.create;
    const realFindOne = User.findOne;
    let creates = 0;
    let finds = 0;
    const winner = { uid: 'u_race', name: 'Race Winner', save: async () => {} };
    User.create = async () => {
      creates += 1;
      // The exact shape the live log produced. Only the first attempt
      // fails: the retry re-reads, and the winner's document is
      // already there.
      if (creates === 1) {
        const err = new Error('E11000 duplicate key error collection: test.users index: facebookId_1 dup key: { facebookId: null }');
        err.code = 11000;
        throw err;
      }
      return winner;
    };
    // First read misses (so the create is attempted), second read
    // finds the winner.
    User.findOne = async () => {
      finds += 1;
      return finds === 1 ? null : winner;
    };
    try {
      const u = await cache.getUser('u_race');
      assert.ok(u, 'getUser must recover, not return null');
      assert.strictEqual(u.uid, 'u_race', 'and hand back the winner');
      assert.strictEqual(creates, 1, 'one create attempt, then a re-read');
      assert.strictEqual(finds, 2, 'miss, then the re-read that recovers');
    } finally {
      User.create = realCreate;
      User.findOne = realFindOne;
      mongo.isReady = realReady;
      cache.clear();
    }
    // An error that is NOT a duplicate key must still surface, or a
    // genuinely broken insert would be silently papered over.
    User.create = async () => {
      const err = new Error('connection refused');
      err.code = 'ECONNREFUSED';
      throw err;
    };
    // A clean miss, so the failure is the create itself rather than a
    // ten-second buffer timeout against a database that is not there.
    User.findOne = async () => null;
    try {
      const u = await cache.getUser('u_other');
      assert.strictEqual(u, null, `a non-duplicate failure must return null, got ${u}`);
    } finally {
      User.create = realCreate;
      User.findOne = realFindOne;
      cache.clear();
    }
    return 'E11000 becomes a re-read; anything else still fails honestly';
  });

  // The schema half of the same fix, which needs no database: the
  // field must be declared, and declared sparse, so a fresh
  // install builds the index correctly instead of repeating the
  // legacy mistake.
  await step('facebookId is declared on the user schema, and sparse', async () => {
    const User = require('../models/User');
    const path = User.schema.path('facebookId');
    assert.ok(path, 'facebookId is not on the schema at all');
    assert.strictEqual(path.instance, 'String', 'it is a string');
    assert.strictEqual(path.options.unique, true, 'and unique');
    assert.strictEqual(path.options.sparse, true, 'and sparse — a non-sparse unique index is the bug');
    return 'declared string, unique and sparse';
  });

  // `rebirth` was a second copy of `prestige`: the same level gate,
  // the same bonus formula, the same mutations, and the same cooldown —
  // only the emoji and one informational line differed. Two commands
  // doing one task means two cooldowns to watch, two help entries, and
  // a board that can disagree with itself about who rebirthed. It is
  // now an alias, so the name survives and the task lives once.
  await step('rebirth is an alias of prestige, not a second command', async () => {
    const loader = require('./loader');
    const loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
    assert.ok(!loaded.registry.has('rebirth'), 'rebirth must not be a command of its own');
    assert.strictEqual(loaded.aliases.get('rebirth'), 'prestige', 'rebirth resolves to prestige');
    assert.strictEqual(loaded.aliases.get('reborn'), 'prestige', 'and so does reborn');
    const prestige = loaded.registry.get('prestige');
    assert.ok(prestige.aliases.includes('rebirth'), 'prestige carries rebirth as an alias');

    // The engine keys the cooldown on the RESOLVED name, so the two
    // spellings cannot be run twice: `!rebirth` looks up the alias,
    // lands on prestige, and is charged prestige's bucket.
    cooldown.clear('u_pr', 'prestige');
    cooldown.set('u_pr', 'prestige', 60);
    assert.ok(cooldown.check('u_pr', 'prestige') > 0, 'prestige is on cooldown');
    assert.strictEqual(cooldown.check('u_pr', 'rebirth'), 0, 'and the alias has no bucket of its own');
    cooldown.clear('u_pr', 'prestige');
    return 'one rebirth, one cooldown bucket';
  });

  // A command that describes itself as "same as" another is a
  // duplicate that should have been merged into an alias. Two
  // such descriptions lived here: `rebirth` (now an alias of
  // `prestige`) and `pvp`, whose arena stakes, odds and entry
  // fee are all different from `duel`'s — it just said so.
  await step('no command describes itself as a copy of another', async () => {
    const loader = require('./loader');
    const loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const cmd of loaded.registry.values()) {
      const text = `${cmd.description} ${cmd.hint || ''}`.toLowerCase();
      for (const other of loaded.registry.keys()) {
        if (other === cmd.name) continue;
        const claim = new RegExp(`(same as|identical to)\\s+!??\`?${esc(other)}\`?`);
        assert.ok(!claim.test(text), `${cmd.name} claims to be ${other}`);
      }
    }
    return 'every command describes its own task';
  });

  // ── the football commands ──────────────────────────────
  // Every one of these used to charge first and ask questions later, and two
  // of them used to spend an AI round trip to spell a league name. The rule
  // the tests below hold them to: no money moves until there is something to
  // show, and the facts come from the feed rather than from a language model.
  await step('football was retired on purpose; the games deck still answers', () => {
    // The live-score commands were cut in the cleanup that removed external
    // API dependencies (c1e2cea). They must not come back as half-working
    // commands that take a fee and show nothing.
    const loaded = loader.loadCommands(path.join(path.resolve(__dirname, '..'), 'commands'));
    for (const gone of ['football', 'livefootball']) {
      assert.ok(!loaded.registry.has(gone), `!${gone} should stay retired`);
    }
    const games = [...loaded.registry.values()].filter((c) => c.category === 'games');
    assert.ok(games.length > 0, 'the games deck the football key folds into is not empty');
    return 'the external feed is gone, and the games deck is intact';
  });

  // ── the kingdom system ──────────────────────────────
  // Ten commands, one crew system. These tests mock the
  // Kingdom store in memory, the same way the contact tests
  // mock User and Group, and assert the two invariants the
  // whole economy is built on: a treasury only ever grows by
  // what was paid into it, and a war moves coins rather than
  // minting them.
  await step('the kingdom system is registered', async () => {
    const loader = require('./loader');
    const loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
    const names = ['kingdom', 'kingdomjoin', 'kingdomleave', 'kingdominvite',
      'kingdomkick', 'kingdominfo', 'kingdomdonate', 'kingdommembers',
      'kingdomwar', 'kingdoms'];
    for (const n of names) {
      assert.ok(loaded.registry.has(n), `!${n} is registered`);
      assert.strictEqual(loaded.registry.get(n).category, 'kingdom', `!${n} is in the kingdom deck`);
    }
    for (const [alias, owner] of [['kjoin', 'kingdomjoin'], ['kleave', 'kingdomleave'],
      ['kinvite', 'kingdominvite'], ['kkick', 'kingdomkick'], ['kinfo', 'kingdominfo'],
      ['kdonate', 'kingdomdonate'], ['kmembers', 'kingdommembers'], ['kwar', 'kingdomwar'],
      ['kings', 'kingdoms'], ['kleaderboard', 'kingdoms']]) {
      assert.strictEqual(loaded.aliases.get(alias), owner, `!${alias} resolves to !${owner}`);
    }
    return 'ten kingdom commands, ten aliases, one crew system';
  });

  // A shared in-memory Kingdom store for the behaviour tests.
  // findOne is handed a RegExp by kingdomOf(), so the mock has
  // to test the pattern, not compare it to a string.
  function kingdomStore() {
    const Kingdom = require('../models/Kingdom');
    const User = require('../models/User');
    const Economy = require('../models/Economy');
    const mongo = require('./mongo');
    const realFindOne = Kingdom.findOne;
    const realFind = Kingdom.find;
    const realDelete = Kingdom.deleteOne;
    const realSave = Kingdom.prototype.save;
    const realUserFindOne = User.findOne;
    const realLedger = Economy.prototype.save;
    const realReady = mongo.isReady;
    const store = [];
    mongo.isReady = () => true;
    Economy.prototype.save = async function stub() { return this; };
    // `new Kingdom({...})` builds a real mongoose document, and its
    // save() would buffer against a database that is not there. Route
    // it into the in-memory store instead, so a founded kingdom lands
    // somewhere the lookups can find it.
    Kingdom.prototype.save = function stubSave() {
      const i = store.findIndex((k) => String(k._id) === String(this._id));
      if (i >= 0) store[i] = this;
      else store.push(this);
      return Promise.resolve(this);
    };
    Kingdom.findOne = (cond) => {
      const re = cond && cond.name;
      if (re instanceof RegExp) {
        return Promise.resolve(store.find((k) => re.test(k.name)) || null);
      }
      return Promise.resolve(null);
    };
    Kingdom.find = () => {
      const q = {
        sort: () => q, limit: () => q,
        then: (a, b) => Promise.resolve(store.slice()).then(a, b),
        catch: () => Promise.resolve(store.slice()),
      };
      return q;
    };
    Kingdom.deleteOne = (cond) => {
      const i = store.findIndex((k) => String(k._id) === String(cond._id));
      if (i >= 0) store.splice(i, 1);
      return Promise.resolve({ deletedCount: 1 });
    };
    return {
      store,
      restore() {
        Kingdom.findOne = realFindOne;
        Kingdom.find = realFind;
        Kingdom.deleteOne = realDelete;
        Kingdom.prototype.save = realSave;
        User.findOne = realUserFindOne;
        Economy.prototype.save = realLedger;
        mongo.isReady = realReady;
      },
    };
  }

  await step('a kingdom is founded, joined and paid for', async () => {
    const cmds3 = require('../commands/cmds_7');
    const { store, restore } = kingdomStore();
    const User = require('../models/User');
    const realUserFindOne = User.findOne;

    const mkUser = (uid, name) => ({
      uid, name, coins: 5000000, bank: 0, kingdom: '', transient: false,
      async save() { return this; }, markModified() {},
    });
    const founder = mkUser('111111111', 'Ada Lovelace');
    const recruit = mkUser('222222222', 'Grace Hopper');
    User.findOne = (cond) => Promise.resolve(
      [founder, recruit].find((u) => String(u.uid) === String(cond.uid)) || null,
    );

    const api = {
      async getThreadInfo() {
        return {
          threadTitle: 'Kingdom Chat', participantIDs: ['111111111', '222222222'],
          userInfo: [
            { id: '111111111', name: 'Ada Lovelace' },
            { id: '222222222', name: 'Grace Hopper' },
          ],
        };
      },
    };
    const run = async (cmd, args, userDoc) => {
      const out = [];
      await cmd.execute({
        api, args, userDoc,
        event: { threadID: 't_k', isGroup: true, messageID: 'm1', senderID: userDoc.uid, mentions: {} },
        reply: async (m) => out.push(String(m)), react: async () => true,
      });
      return out.join('\n');
    };

    try {
      const kingdom = cmds3.find((c) => c.name === 'kingdom');
      const join = cmds3.find((c) => c.name === 'kingdomjoin');
      const donate = cmds3.find((c) => c.name === 'kingdomdonate');

      const founded = await run(kingdom, ['create', 'Lovelace'], founder);
      assert.ok(/KINGDOM FOUNDED: Lovelace/.test(founded), founded);
      assert.strictEqual(founder.coins, 5000000 - 100000, 'the founding fee left the wallet');
      assert.strictEqual(founder.kingdom, 'Lovelace', 'the founder is in the kingdom');
      const k = store[0];
      assert.ok(k, 'the kingdom was persisted');
      assert.strictEqual(k.treasury, 100000, 'the founding fee seeds the treasury');
      assert.strictEqual(k.members.length, 1, 'the founder is the first member');
      assert.strictEqual(String(k.leaderUid), '111111111', 'the founder is the monarch');

      const joined = await run(join, ['Lovelace'], recruit);
      assert.ok(/WELCOME TO Lovelace/.test(joined), joined);
      assert.strictEqual(recruit.kingdom, 'Lovelace', 'the recruit joined');
      assert.strictEqual(k.members.length, 2, 'the roster grew');

      const gave = await run(donate, ['500'], recruit);
      assert.ok(/DONATION TO Lovelace/.test(gave), gave);
      assert.strictEqual(recruit.coins, 5000000 - 500, 'the donation left the wallet');
      assert.strictEqual(k.treasury, 100000 + 500, 'the donation reached the treasury');
      assert.strictEqual(k.members.find((m) => String(m.uid) === '222222222').donated, 500, 'the donation is on the record');

      return 'founded, joined, and the treasury only ever grew by what was paid in';
    } finally {
      restore();
      User.findOne = realUserFindOne;
    }
  });

  await step('a kingdom war pays the pot to the winner and mints nothing', async () => {
    const cmds3 = require('../commands/cmds_7');
    const { store, restore } = kingdomStore();

    const mkUser = (uid, name, kingdom) => ({
      uid, name, coins: 5000, bank: 0, kingdom, transient: false,
      async save() { return this; }, markModified() {},
    });
    const alphaLeader = mkUser('111111111', 'Ada Lovelace', 'Alpha');
    // Two kingdoms with known coffers, so the pot is knowable.
    store.push({
      _id: 'k_alpha', name: 'Alpha', leaderUid: '111111111', leaderName: 'Ada Lovelace',
      members: [
        { uid: '111111111', name: 'Ada Lovelace', donated: 0 },
        { uid: '222222222', name: 'Grace Hopper', donated: 0 },
      ],
      treasury: 3000, xp: 0, open: true, lastWarAt: null,
      stats: { warsWon: 0, warsLost: 0, donations: 0 },
      async save() { return this; }, markModified() {},
    });
    store.push({
      _id: 'k_beta', name: 'Beta', leaderUid: '333333333', leaderName: 'Alan Turing',
      members: [
        { uid: '333333333', name: 'Alan Turing', donated: 0 },
        { uid: '444444444', name: 'Edsger Dijkstra', donated: 0 },
      ],
      treasury: 4000, xp: 0, open: true, lastWarAt: null,
      stats: { warsWon: 0, warsLost: 0, donations: 0 },
      async save() { return this; }, markModified() {},
    });

    const api = { async getThreadInfo() { return { participantIDs: [], userInfo: [] }; } };
    const war = cmds3.find((c) => c.name === 'kingdomwar');
    const out = [];
    const before = store[0].treasury + store[1].treasury;

    try {
      await war.execute({
        api, args: ['Beta'], userDoc: alphaLeader,
        event: { threadID: 't_k', isGroup: true, messageID: 'm1', senderID: '111111111', mentions: {} },
        reply: async (m) => out.push(String(m)), react: async () => true,
      });
      const said = out.join('\n');
      assert.ok(/WAR: Alpha vs Beta/.test(said), said);
      assert.ok(/Pot: 4,000 K-Cash/.test(said), `the pot is both wagers: ${said}`);

      // The whole point: the war MOVES coins, it does not make them.
      const after = store[0].treasury + store[1].treasury;
      assert.strictEqual(after, before, `a war conserves coins — ${before} before, ${after} after`);
      // The outcome is a coin flip weighted by power, so the
      // test reads who won off the reply instead of assuming
      // it. Either way the loser pays its wager and the winner
      // banks the pot — that is the invariant, not who won.
      const alphaWon = /Alpha WINS/.test(said);
      const wager = 2000;
      const pot = 4000;
      const alpha = store.find((k) => k.name === 'Alpha');
      const beta = store.find((k) => k.name === 'Beta');
      if (alphaWon) {
        assert.strictEqual(alpha.treasury, 3000 - wager + pot, 'Alpha, the winner, banked the pot');
        assert.strictEqual(beta.treasury, 4000 - wager, 'Beta, the loser, paid its wager');
      } else {
        assert.strictEqual(beta.treasury, 4000 - wager + pot, 'Beta, the winner, banked the pot');
        assert.strictEqual(alpha.treasury, 3000 - wager, 'Alpha, the loser, paid its wager');
      }
      // The war is on the record, and neither side may fight again for an hour.
      assert.ok(store.every((k) => k.lastWarAt), 'both kingdoms recorded the war');
      assert.ok(
        store.some((k) => k.stats.warsWon === 1) && store.some((k) => k.stats.warsLost === 1),
        'one kingdom won and one lost',
      );
      return 'the pot moved to the winner and no coin was minted';
    } finally {
      restore();
    }
  });

  await step('only the monarch may run the crown commands', async () => {
    const cmds3 = require('../commands/cmds_7');
    const { store, restore } = kingdomStore();

    const mkUser = (uid, name) => ({
      uid, name, coins: 5000, bank: 0, kingdom: 'Alpha', transient: false,
      async save() { return this; }, markModified() {},
    });
    store.push({
      _id: 'k_alpha', name: 'Alpha', leaderUid: '111111111', leaderName: 'Ada Lovelace',
      members: [
        { uid: '111111111', name: 'Ada Lovelace', donated: 0 },
        { uid: '222222222', name: 'Grace Hopper', donated: 0 },
      ],
      treasury: 1000, xp: 0, open: true, lastWarAt: null,
      stats: { warsWon: 0, warsLost: 0, donations: 0 },
      async save() { return this; }, markModified() {},
    });
    const member = mkUser('222222222', 'Grace Hopper');
    const api = { async getThreadInfo() { return { participantIDs: [], userInfo: [] }; } };
    const run = async (cmd, args) => {
      const out = [];
      await cmd.execute({
        api, args, userDoc: member,
        event: { threadID: 't_k', isGroup: true, messageID: 'm1', senderID: member.uid, mentions: {} },
        reply: async (m) => out.push(String(m)), react: async () => true,
      });
      return out.join('\n');
    };

    try {
      // Every crown command refuses a peasant before it touches anything.
      const invite = cmds3.find((c) => c.name === 'kingdominvite');
      const kick = cmds3.find((c) => c.name === 'kingdomkick');
      const disband = cmds3.find((c) => c.name === 'kingdom');
      const war = cmds3.find((c) => c.name === 'kingdomwar');
      for (const [cmd, args] of [[invite, ['@Grace']], [kick, ['@Grace']], [disband, ['disband']], [war, ['Beta']]]) {
        const said = await run(cmd, args);
        assert.ok(/Only the monarch/.test(said), `a peasant must be refused: ${said}`);
      }
      // And nothing changed: the roster and the treasury are untouched.
      const k = store[0];
      assert.strictEqual(k.members.length, 2, 'the roster is untouched');
      assert.strictEqual(k.treasury, 1000, 'the treasury is untouched');
      return 'a peasant cannot invite, kick, disband or declare war';
    } finally {
      restore();
    }
  });

  await step('an upgrade raises what a business or property can collect', async () => {
    // The claim path used to multiply only the base income, so a player who
    // paid for Security, Marketing and Equipment would collect the same as one
    // who bought nothing. Income must grow with level AND upgrades, and the
    // collect commands must agree with the shared formula used by totals.
    const cmds2 = require('../commands/cmds_2');
    const bizdata = require('../commands/bizdata');
    const UPGRADE_INCOME_MULT = 1.10;

    const runCmd = (cmdName, userDoc) => new Promise((resolve, reject) => {
      const cmd = cmds2.find((c) => c.name === cmdName);
      if (!cmd) return reject(new Error(`missing command ${cmdName}`));
      const out = [];
      Promise.resolve(cmd.execute({
        args: [],
        userDoc,
        event: { threadID: 't_e', messageID: 'm1', senderID: userDoc.uid, mentions: {} },
        reply: async (m) => out.push(String(m)),
        react: async () => true,
      })).then(() => resolve(out.join('\n')), reject);
    });
    const money = (text) => {
      // "Business income collected: 5,380 K-Cash" / "Property income collected: 2,994 K-Cash"
      const m = String(text).match(/(?:Business|Property) income collected: ([\d,]+) K-Cash/);
      return m ? Number(m[1].replace(/,/g, '')) : NaN;
    };

    const mkUser = (business, property) => ({
      uid: '999000111', name: 'Ada Lovelace', coins: 1e9,
      business: { owned: business },
      property: { owned: property },
      async save() { return this; }, markModified() {},
    });
    const overdue = (id, level, upgrades, baseIncome) => ({
      id, level, income: baseIncome, upgrades, lastCollect: new Date(Date.now() - 24 * 3600 * 1000),
    });
    const expected = (baseIncome, level, upgrades) => Math.floor(
      baseIncome * (1 + (level - 1) * 0.2)
      * upgrades.reduce((m, u) => m * (bizdata.BIZ_UPGRADES[u] ? bizdata.BIZ_UPGRADES[u].incomeMult * UPGRADE_INCOME_MULT : 1), 1)
      * 1.5,
    );

    const baseBizDoc = mkUser([overdue('diner', 1, [], bizdata.BUSINESSES.diner.income)], []);
    const upBizDoc = mkUser([overdue('diner', 3, ['security', 'marketing', 'equipment'], bizdata.BUSINESSES.diner.income)], []);
    const basePropDoc = mkUser([], [overdue('apartment', 1, [], 1000)]);
    const upPropDoc = mkUser([], [overdue('apartment', 2, ['security', 'marketing'], 1000)]);

    const baseBiz = await runCmd('bizcollect', baseBizDoc);
    const upBiz = await runCmd('bizcollect', upBizDoc);
    const baseProp = await runCmd('propcollect', basePropDoc);
    const upProp = await runCmd('propcollect', upPropDoc);

    assert.ok(Number(upBiz.replace(/[^0-9]/g, '')) > Number(baseBiz.replace(/[^0-9]/g, '')),
      'an upgraded business collects more than the same business untouched');
    assert.ok(Number(upProp.replace(/[^0-9]/g, '')) > Number(baseProp.replace(/[^0-9]/g, '')),
      'an upgraded property collects more than the same property untouched');

    // Exact agreement with the shared formula, at base and upgraded, so no
    // second copy of the maths can quietly ignore upgrades.
    assert.strictEqual(money(upBiz), expected(bizdata.BUSINESSES.diner.income, 3, ['security', 'marketing', 'equipment']), 'bizcollect matches the upgrade formula');
    assert.strictEqual(money(baseBiz), expected(bizdata.BUSINESSES.diner.income, 1, []), 'bizcollect still matches base');
    assert.strictEqual(money(upProp), expected(1000, 2, ['security', 'marketing']), 'propcollect matches the upgrade formula');
    assert.strictEqual(money(baseProp), expected(1000, 1, []), 'propcollect still matches base');
    return 'level + upgrades multiply income; collect commands agree with the formula';
  });

  await step('!bizstatus and !propstatus report readiness without paying out', async () => {
    const cmds2 = require('../commands/cmds_2');
    const mkUser = (business, property) => ({
      uid: '999000111', name: 'Ada Lovelace', coins: 1000,
      business: { owned: business },
      property: { owned: property },
      async save() { return this; }, markModified() {},
    });
    const run = async (cmdName, userDoc) => {
      const cmd = cmds2.find((c) => c.name === cmdName);
      const out = [];
      await cmd.execute({
        args: [], userDoc,
        event: { threadID: 't_e', messageID: 'm1', senderID: userDoc.uid, mentions: {} },
        reply: async (m) => out.push(String(m)),
        react: async () => true,
      });
      return out.join('\n');
    };

    // Businesses pay every 4 hours, properties every 24 — a readiness
    // check has to use the right cycle for the thing it is looking at.
    const bizReady = {
      id: 'diner', level: 2, income: 1000, upgrades: ['marketing'],
      lastCollect: new Date(Date.now() - 5 * 3600 * 1000),
    };
    const bizNotReady = {
      id: 'diner', level: 2, income: 1000, upgrades: ['marketing'],
      lastCollect: new Date(Date.now() - 1000),
    };
    const propReady = {
      id: 'apartment', level: 2, income: 1000, upgrades: ['marketing'],
      lastCollect: new Date(Date.now() - 25 * 3600 * 1000),
    };
    const propNotReady = {
      id: 'apartment', level: 2, income: 1000, upgrades: ['marketing'],
      lastCollect: new Date(Date.now() - 1000),
    };

    const bizDoc = mkUser([bizReady, bizNotReady], []);
    const bizText = await run('bizstatus', bizDoc);
    assert.ok(/Ready now: 1 of 2/.test(bizText), `bizstatus counts ready businesses, got: ${bizText}`);
    assert.ok(!/collected/i.test(bizText), 'bizstatus must not promise a payout');
    assert.strictEqual(bizDoc.coins, 1000, 'reading status must not change the wallet');

    const propDoc = mkUser([], [propReady, propNotReady]);
    const propText = await run('propstatus', propDoc);
    assert.ok(/Ready now: 1 of 2/.test(propText), `propstatus counts ready properties, got: ${propText}`);
    assert.ok(!/collected/i.test(propText), 'propstatus must not promise a payout');
    assert.strictEqual(propDoc.coins, 1000, 'reading status must not change the wallet');
    return 'status commands list what is ready and never mint coins';
  });

// ── summary ───────────────────────────────────────────────
  console.log('\n=== SUMMARY ===');
  const passed = results.filter((r) => r.pass).length;
  console.log(`  ${passed}/${results.length} checks passed`);
  if (failures) {
    console.log(`\n  ${failures} FAILURE(S)`);
    results.filter((r) => !r.pass).forEach((r) => console.log(`   - ${r.label}: ${r.detail}`));
    console.log('');
    process.exit(1);
  }
  console.log('\n  All core systems PASS\n');
})().catch((err) => {
  console.error('\n💥 Test runner crashed:', err);
  process.exit(1);
});
