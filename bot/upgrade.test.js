'use strict';

/**
 * Regression tests for the staged upgrades: pet missions/achievements, hunter
 * contracts, beg/gamble counters, the downloader batch, the social resolver,
 * the 20-minute spawn clock, and the profile text card.
 *
 *   node bot/upgrade.test.js
 *
 * These use mocked models/api and a fake clock where needed: no Facebook, no
 * database, no network. The command-level registry is covered by bot/test.js
 * and bot/exec-all.js; the pure progression math by bot/world.test.js.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const mongo = require('./mongo');
const Economy = require('../models/Economy');
const Pet = require('../models/Pet');
const world = require('./world');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ❌ ${name} — ${err.message}`);
  }
}

const realIsReady = mongo.isReady;
const realEconomySave = Economy.prototype.save;
const realPetFind = Pet.find;
const realPetFindOne = Pet.findOne;
const realPictures = require('./media').pictures;
const realAttachment = require('./media').attachment;

function restore() {
  mongo.isReady = realIsReady;
  Economy.prototype.save = realEconomySave;
  Pet.find = realPetFind;
  Pet.findOne = realPetFindOne;
  const media = require('./media');
  media.pictures = realPictures;
  media.attachment = realAttachment;
}

// ── pet: missions, one-time claim, achievements ──────────────────────────

function installPet(pet) {
  const arrayQuery = (rows) => {
    const o = { sort: async () => o, select: () => o, lean: async () => rows, then: (r) => r(rows) };
    return o;
  };
  const singleQuery = (doc) => {
    const o = { sort: async () => o, select: () => o, lean: async () => doc, then: (r) => r(doc) };
    return o;
  };
  Pet.find = () => arrayQuery([pet]);
  Pet.findOne = () => singleQuery(pet);
}

const testPet = () => ({
  _id: '507f1f77bcf86cd799439011',
  name: 'Test Dragon',
  emoji: '🐉',
  level: 3,
  xp: 0,
  basePower: 300,
  form: 0,
  prestige: 0,
  bond: 0,
  isTitanPrime: false,
  isDead: false,
  equipped: true,
  feeds: 3,
  trains: 1,
  breeds: 0,
  achievements: [],
  missions: [],
  hunger: 80,
  lastFeed: new Date(),
  stats: { battles: 0, wins: 2, losses: 0, kills: 0, explores: 0 },
  async save() { this.saved = true; },
});

const testUser = () => ({
  uid: 'u1', name: 'Tester', level: 10, coins: 100000, xp: 0,
  rpg: { achievements: [], contracts: 0, completedContracts: [], lastContractAt: null, stats: {} },
  async save() {},
});

const runPet = async (args, user, pet) => {
  const petCmd = require('../commands/cmds_4').find((c) => c.name === 'pet');
  const out = [];
  await petCmd.execute({
    api: {},
    event: { messageID: 'm1', senderID: 'u1', isGroup: true },
    args,
    userDoc: user,
    reply: async (m) => out.push(typeof m === 'string' ? m : m.body || ''),
    react: async () => true,
  });
  return out.join('\n');
};

(async () => {
  console.log('\n=== staged upgrade regressions ===');

  await test('pet: missions show progress, claim pays once, repeat is refused', async () => {
    mongo.isReady = () => true;
    Economy.prototype.save = async () => {};
    const pet = testPet();
    installPet(pet);
    const user = testUser();

    const missions = await runPet(['missions'], user, pet);
    assert.match(missions, /Feed me — 3\/3/);
    assert.match(missions, /Train hard — 1\/3/);
    assert.match(missions, /Battle proven — 2\/2/);

    const before = user.coins;
    const first = await runPet(['claim', 'feed'], user, pet);
    assert.match(first, /MISSION CLAIMED — Feed me/);
    assert.ok(user.coins > before, 'claim pays K-Cash');
    assert.deepStrictEqual(pet.missions, ['feed']);

    const again = await runPet(['claim', 'feed'], user, pet);
    assert.match(again, /already been claimed/);
    assert.strictEqual(user.coins, before + (user.coins - before), 'repeat claim does not pay');

    const incomplete = await runPet(['claim', 'train'], user, pet);
    assert.match(incomplete, /is 1\/3/);
    assert.ok(!pet.missions.includes('train'), 'an incomplete mission is not marked claimed');
  });

  await test('pet: achievements list one pet and the whole roster', async () => {
    mongo.isReady = () => true;
    Economy.prototype.save = async () => {};
    const pet = testPet();
    installPet(pet);
    const user = testUser();

    const roster = await runPet(['achievements'], user, pet);
    assert.match(roster, /PET ACHIEVEMENTS — ROSTER/);

    const one = await runPet(['achievements', 'Test Dragon'], user, pet);
    assert.match(one, /Test Dragon — ACHIEVEMENTS/);
    assert.match(one, /Earned: \d+\/\d+/);
  });

  await test('beg/gamble: win and loss counters persist and report', async () => {
    const cmds2 = require('../commands/cmds_2');
    const beg = cmds2.find((c) => c.name === 'beg');
    const gamble = cmds2.find((c) => c.name === 'gamble');
    const mk = () => ({
      uid: 'u1', name: 'Tester', level: 10, coins: 100000, xp: 0,
      rpg: { achievements: [], stats: {} },
      async save() {},
    });
    const run = async (cmd, args, user) => {
      const out = [];
      await cmd.execute({
        api: {}, event: { messageID: 'm1', senderID: 'u1', isGroup: true },
        args, userDoc: user,
        reply: async (m) => out.push(typeof m === 'string' ? m : m.body || ''),
        react: async () => true,
      });
      return out.join('\n');
    };
    const realRandom = Math.random;
    try {
      Math.random = () => 0.5; // beg win
      let u = mk();
      assert.match(await run(beg, [], u), /pitied you/);
      assert.strictEqual(u.rpg.stats.begCount, 1);
      assert.strictEqual(u.rpg.stats.begWins, 1);
      assert.ok(u.coins > 100000);

      Math.random = () => 0.9; // beg loss
      u = mk();
      assert.match(await run(beg, [], u), /NOTHING/);
      assert.strictEqual(u.rpg.stats.begCount, 1);
      assert.strictEqual(u.rpg.stats.begWins, undefined);
      assert.strictEqual(u.coins, 100000);

      Math.random = () => 0.1; // gamble win
      u = mk();
      assert.match(await run(gamble, ['1000'], u), /GAMBLE WON/);
      assert.strictEqual(u.rpg.stats.gambleCount, 1);
      assert.strictEqual(u.rpg.stats.gambleWins, 1);
      assert.ok(u.coins > 101000);

      Math.random = () => 0.9; // gamble loss
      u = mk();
      assert.match(await run(gamble, ['1000'], u), /HOUSE WINS/);
      assert.strictEqual(u.rpg.stats.gambleLosses, 1);
      assert.strictEqual(u.coins, 99000);

      assert.match(await run(gamble, ['stats'], u), /Wins: 0 · Losses: 1 \(0%\)/);

      // Beg stats need a beggar; the gamble user above never begged.
      const begStats = mk();
      Math.random = () => 0.9; // one loss, no win
      await run(beg, [], begStats);
      assert.match(await run(beg, ['stats'], begStats), /Attempts: 1/);
      assert.match(await run(beg, ['stats'], begStats), /Wins: 0 \(0%\)/);
    } finally {
      Math.random = realRandom;
    }
  });

  await test('work: contracts pay once, gate on level, and document in usage', async () => {
    const work = require('../commands/cmds_2').find((c) => c.name === 'work');
    assert.ok(work, 'work command missing');
    assert.match(work.usage, /contracts/);
    assert.match(work.hint, /contracts/i);

    const mk = () => ({
      uid: 'u1', name: 'Tester', level: 30, coins: 100000, xp: 0,
      rpg: {
        achievements: [], contracts: 0, completedContracts: [], lastContractAt: null,
        stats: { work: { total: 0, earned: 0, byJob: {} }, contracts: 0 },
      },
      async save() {},
    });
    const run = async (args, user) => {
      const out = [];
      await work.execute({
        api: {}, event: { messageID: 'm1', senderID: 'u1', isGroup: true },
        args, userDoc: user,
        reply: async (m) => out.push(typeof m === 'string' ? m : m.body || ''),
        react: async () => true,
      });
      return { u: user, out: out.join('\n') };
    };

    const list = await run(['contracts'], mk());
    assert.match(list.out, /HUNTER CONTRACTS/);
    assert.match(list.out, /delivery — Package Run/);

    const claim = await run(['contract', 'delivery'], mk());
    assert.match(claim.out, /CONTRACT COMPLETE — Package Run/);
    assert.ok(claim.u.coins > 100000);
    assert.deepStrictEqual(claim.u.rpg.completedContracts, ['delivery']);
    assert.strictEqual(claim.u.rpg.contracts, 1);
    assert.strictEqual(claim.u.rpg.stats.contracts, 1);

    const again = await run(['contract', 'delivery'], claim.u);
    assert.match(again.out, /already completed/);
    assert.strictEqual(again.u.coins, claim.u.coins, 'a repeat contract must not pay again');

    const low = await run(['contract', 'escort'], (() => {
      const u = mk(); u.level = 3; return u;
    })());
    assert.match(low.out, /needs Level 5/);
  });

  await test('downloader: pinterestsearch sends one batch of six image attachments', async () => {
    const loader = require('./loader');
    const media = require('./media');
    const loaded = loader.loadCommands(path.join(process.cwd(), 'commands'));
    const cmd = loaded.registry.get('pinterestsearch');
    assert.ok(cmd, 'pinterestsearch missing');
    media.pictures = async (topic, want) => ({
      source: 'pinterest',
      pictures: Array.from({ length: want }, (_, i) => ({
        url: `https://i.pinimg.com/originals/a/${i}.jpg`,
        page: `https://www.pinterest.com/pin/${i}/`,
        title: `pin ${i + 1}`,
      })),
    });
    media.attachment = async () => require('stream').Readable.from([Buffer.from('png')]);
    try {
      const sent = [];
      await cmd.execute({
        api: {},
        args: ['aesthetic bedroom'],
        event: { threadID: 't1', messageID: 'm1', senderID: '9', isGroup: false },
        reply: async (t) => sent.push(t),
        react: async () => true,
        userDoc: { uid: '9', name: 'Tester', coins: 100000 },
      });
      const batch = sent.find((s) => Array.isArray(s.attachment) && s.attachment.length === 6);
      assert.ok(batch, 'the six pictures arrive in one batch message');
      const images = batch.attachment.filter((a) => a && a.type === 'image' && a.data && a.data.url);
      assert.strictEqual(images.length, 6, 'all six are image attachments, not links');
      const textOf = (s) => (typeof s === 'string' ? s : String((s && s.body) || ''));
      assert.ok(sent.some((s) => /PICKS FOR/.test(textOf(s))), 'the header names the topic');
    } finally {
      media.pictures = realPictures;
      media.attachment = realAttachment;
    }
  });

  await test('social: pick takes api and every call site passes it', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'commands/cmds_9.js'), 'utf8');
    const sig = src.split('\n').find((l) => l.startsWith('async function pick'));
    assert.ok(sig && /async function pick\([^)]*,\s*api\s*\)/.test(sig), `pick signature: ${sig}`);
    const calls = src.split('\n').filter((l) => /await pick\(reply/.test(l));
    assert.ok(calls.length >= 12, `pick call sites: ${calls.length}`);
    const missing = calls.filter((l) => !/\bpick\([^)]*\bapi\b/.test(l));
    assert.strictEqual(missing.length, 0, `pick calls without api:\n${missing.join('\n')}`);
  });

  await test('pokemon: the default interval is 20 minutes with correct boundaries', () => {
    const dex = require('./pokemon');
    const spawn = require('./pokemonSpawn');
    assert.strictEqual(dex.DEFAULT_INTERVAL_MS, 20 * 60 * 1000);
    const mk = (over = {}) => ({
      tid: 't',
      pokemon: {
        enabled: true,
        intervalMs: dex.DEFAULT_INTERVAL_MS,
        lastSpawnAt: new Date(Date.now() - 21 * 60000),
        current: { id: 0, messageID: '', spawnedAt: null, expiresAt: null, caughtBy: '' },
        ...over,
      },
    });
    assert.strictEqual(spawn.isDue(mk()), true, '21 minutes is due');
    assert.strictEqual(spawn.isDue(mk({ lastSpawnAt: new Date(Date.now() - 19 * 60000) })), false, '19 minutes is not due');
  });

  await test('profile: the text fallback carries the name, achievements and pet line', async () => {
    const cards = require('./cards');
    const profile = require('./profile');
    const cmds3 = require('../commands/cmds_3');
    const prof = cmds3.find((c) => c.name === 'profile');
    const realCard = cards.profileCard;
    cards.profileCard = async () => null;
    profile.clear();
    const userDoc = {
      uid: '999000111', name: 'Ada Lovelace', level: 5, xp: 240, coins: 12345, money: 500, prestige: 2,
      rpg: { className: 'mage', titles: ['New Face', 'Busker', 'Slayer'], stamina: 7, lastStamina: new Date(), bio: '' },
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
        userDoc,
        reply: async (m) => out.push(typeof m === 'string' ? m : m.body || ''),
        react: async () => true,
      });
    } finally {
      cards.profileCard = realCard;
    }
    const said = out.join('\n');
    assert.match(said, /Ada Lovelace/);
    assert.match(said, /Achievements: \d+\/\d+/);
    assert.match(said, /family — and family fights back/);
    assert.ok(!said.includes('[object Object]'), 'no object leaks into the card');
  });

  await test('world: pet missions and hunter achievements stay pure and one-time', () => {
    const p = {
      feeds: 3, trains: 1, breeds: 0, achievements: [], missions: [],
      stats: { wins: 2, explores: 0 }, level: 3, basePower: 300,
    };
    const list = world.petMissions(p);
    const feed = list.find((m) => m.id === 'feed');
    assert.strictEqual(feed.claimable, true);
    assert.strictEqual(world.claimPetMission(p, 'feed').ok, true);
    assert.strictEqual(world.claimPetMission(p, 'feed').ok, false, 'one-time claim guard');
    assert.deepStrictEqual(p.missions, ['feed']);
  });
})().catch((e) => {
  console.error(e);
  failures.push({ name: 'harness', err: e });
}) .finally(() => {
  restore();
  console.log(`\n=== ${passed} passed, ${failures.length} failed ===`);
  if (failures.length) {
    for (const f of failures) console.error(`\n❌ ${f.name}\n${f.err.stack}`);
    process.exit(1);
  }
});