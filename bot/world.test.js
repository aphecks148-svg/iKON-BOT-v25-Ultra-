'use strict';

/**
 * Stage 1 tests for the shared progression/mission layer and the schema fields
 * it depends on.
 *
 *   node bot/world.test.js
 *
 * These are pure/mocked tests: no Facebook, no database, no network. The
 * command-level contract is covered by bot/test.js and bot/check.js.
 */

const assert = require('assert');
const world = require('./world');
const User = require('../models/User');
const Pet = require('../models/Pet');

let passed = 0;
const failures = [];
const asyncTests = [];

function testAsync(name, fn) {
  asyncTests.push({ name, fn });
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ❌ ${name} — ${err.message}`);
  }
}

function hunter(over = {}) {
  return {
    uid: 'u1',
    name: 'Tester',
    level: 1,
    xp: 0,
    coins: 0,
    prestige: 0,
    rpg: {
      achievements: [],
      contracts: 0,
      completedContracts: [],
      lastContractAt: null,
      stats: {
        battles: 0, wins: 0, losses: 0, quests: 0, bosses: 0, heals: 0,
        duelsWon: 0, duelsLost: 0, monstersSlain: 0, contracts: 0,
        begCount: 0, begWins: 0, gambleCount: 0, gambleWins: 0, gambleLosses: 0,
      },
    },
    ...over,
  };
}

function pet(over = {}) {
  return {
    name: 'Test Dragon',
    level: 1,
    xp: 0,
    basePower: 100,
    form: 0,
    prestige: 0,
    bond: 0,
    isTitanPrime: false,
    feeds: 0,
    trains: 0,
    breeds: 0,
    achievements: [],
    missions: [],
    stats: { battles: 0, wins: 0, losses: 0, kills: 0, explores: 0 },
    ...over,
  };
}

console.log('\n=== world: progression and missions ===');

test('XP curve and title ladder are consistent', () => {
  assert.strictEqual(world.xpNeeded(1), 100);
  assert.strictEqual(world.xpNeeded(10), 1000);
  assert.strictEqual(world.xpToNext(5, 250), 250);
  assert.strictEqual(world.titleForLevel(1).title, 'Rookie');
  assert.strictEqual(world.titleForLevel(10).title, 'Veteran');
  assert.strictEqual(world.titleForLevel(100).title, 'God');
  assert.strictEqual(world.nextTitle(100), null);
  assert.strictEqual(world.nextTitle(9).title, 'Veteran');
});

test('hunter achievements derive from counters and record once', () => {
  const u = hunter({
    level: 30,
    prestige: 1,
    coins: 250000,
    rpg: {
      achievements: [],
      contracts: 5,
      completedContracts: ['delivery', 'escort', 'recovery', 'guard', 'run'],
      lastContractAt: new Date(),
      stats: {
        battles: 40, wins: 30, losses: 30, quests: 12, bosses: 2, heals: 0,
        duelsWon: 6, duelsLost: 1, monstersSlain: 12, contracts: 5,
        begCount: 3, begWins: 2, gambleCount: 4, gambleWins: 2, gambleLosses: 2,
      },
    },
  });

  const list = world.hunterAchievements(u);
  const byId = Object.fromEntries(list.map((a) => [a.id, a]));
  assert.strictEqual(byId.first_blood.earned, true);
  assert.strictEqual(byId.monster_hunter.earned, true);
  assert.strictEqual(byId.quest_master.earned, true);
  assert.strictEqual(byId.duel_oath.earned, true);
  assert.strictEqual(byId.contract_runner.earned, true);
  assert.strictEqual(byId.rebirth.earned, true);
  assert.strictEqual(byId.level_25.earned, true);
  assert.strictEqual(byId.wallet_100k.earned, true);
  assert.strictEqual(byId.comeback.earned, true);
  assert.strictEqual(byId.comeback.progress, 25);

  const fresh = hunter({ level: 1, coins: 0 });
  assert.strictEqual(world.hunterAchievements(fresh).find((a) => a.id === 'first_blood').earned, false);

  const recorded = world.recordHunterAchievement(u, 'first_blood');
  assert.strictEqual(recorded.added, true);
  assert.deepStrictEqual(u.rpg.achievements, ['first_blood']);
  assert.strictEqual(world.recordHunterAchievement(u, 'first_blood').added, false);
});

test('pet achievements derive from counters and survive duplicate records', () => {
  const p = pet({
    level: 30,
    form: 1,
    prestige: 1,
    bond: 2,
    isTitanPrime: true,
    basePower: 1200,
    feeds: 5,
    trains: 5,
    breeds: 1,
    stats: { battles: 3, wins: 5, losses: 1, kills: 2, explores: 5 },
  });

  const list = world.petAchievements(p);
  const byId = Object.fromEntries(list.map((a) => [a.id, a]));
  for (const id of ['evolved', 'titan', 'bonded', 'battle_veteran', 'explorer', 'feeder', 'trainee', 'breeder', 'apex', 'pet_prestige']) {
    assert.strictEqual(byId[id].earned, true, `${id} should be earned`);
  }

  for (const a of list) if (a.earned) world.recordPetAchievement(p, a.id);
  assert.strictEqual(p.achievements.length, list.length);
  assert.strictEqual(new Set(p.achievements).size, p.achievements.length);
});

test('pet missions report progress, guard incomplete claims and prevent double claims', () => {
  const p = pet({ feeds: 3, trains: 1, stats: { wins: 2, explores: 0 } });
  const list = world.petMissions(p);
  const byId = Object.fromEntries(list.map((m) => [m.id, m]));

  assert.strictEqual(byId.feed.claimable, true);
  assert.strictEqual(byId.train.claimable, false);
  assert.strictEqual(byId.battle.claimable, true);
  assert.strictEqual(byId.level_25.claimable, false);

  assert.strictEqual(world.claimPetMission(p, 'train').ok, false);
  const first = world.claimPetMission(p, 'feed');
  assert.strictEqual(first.ok, true);
  assert.deepStrictEqual(first.mission.reward, { coins: 250, xp: 40 });
  assert.deepStrictEqual(p.missions, ['feed']);

  const second = world.claimPetMission(p, 'feed');
  assert.strictEqual(second.ok, false);
  assert.match(second.reason, /already been claimed/);

  // Claiming an incomplete mission must not mark it claimed.
  assert.strictEqual(world.claimPetMission(p, 'level_25').ok, false);
  assert.deepStrictEqual(p.missions, ['feed']);
});

test('schema carries the counters, achievements and contracts the commands write', () => {
  assert.ok(User.schema.paths['rpg.stats.gambleCount'], 'User.rpg.stats.gambleCount missing');
  assert.ok(User.schema.paths['rpg.stats.gambleWins'], 'User.rpg.stats.gambleWins missing');
  assert.ok(User.schema.paths['rpg.stats.begCount'], 'User.rpg.stats.begCount missing');
  assert.ok(User.schema.paths['rpg.completedContracts'], 'User.rpg.completedContracts missing');
  assert.ok(User.schema.paths['rpg.achievements'], 'User.rpg.achievements missing');
  assert.ok(User.schema.paths['rpg.contracts'], 'User.rpg.contracts missing');

  assert.ok(Pet.schema.paths['feeds'], 'Pet.feeds missing');
  assert.ok(Pet.schema.paths['trains'], 'Pet.trains missing');
  assert.ok(Pet.schema.paths['breeds'], 'Pet.breeds missing');
  assert.ok(Pet.schema.paths['achievements'], 'Pet.achievements missing');
  assert.ok(Pet.schema.paths['missions'], 'Pet.missions missing');
});

test('a pet with no counters has no unearned claim and no duplicates', () => {
  const p = pet();
  const list = world.petMissions(p);
  assert.ok(list.every((m) => !m.claimable && !m.claimed));
  assert.strictEqual(list.find((m) => m.id === 'feed').progress, 0);
  assert.strictEqual(list.find((m) => m.id === 'train').progress, 0);
  assert.strictEqual(list.find((m) => m.id === 'battle').progress, 0);
  assert.strictEqual(world.claimPetMission(p, 'feed').ok, false);
  assert.deepStrictEqual(p.missions, []);
});

testAsync('work command exposes and pays hunter contracts once', async () => {
  const work = require('../commands/cmds_2').find((c) => c.name === 'work');
  assert.ok(work, 'work command missing');
  assert.ok(/contracts/.test(work.usage), 'work usage does not document contracts');
  assert.ok(/contract/.test(work.hint), 'work hint does not document contracts');

  const mk = () => ({
    uid: 'u1', name: 'Tester', level: 30, coins: 100000, xp: 0,
    rpg: {
      achievements: [], contracts: 0, completedContracts: [], lastContractAt: null,
      stats: { work: { total: 0, earned: 0, byJob: {} }, contracts: 0 },
    },
    async save() {},
  });
  const run = async (args, user = mk()) => {
    const out = [];
    await work.execute({
      api: {},
      event: { messageID: 'm1', senderID: 'u1', isGroup: true },
      args, userDoc: user,
      reply: async (m) => out.push(String(m)),
      react: async () => true,
    });
    return { u: user, out: out.join('\n') };
  };

  const list = await run(['contracts']);
  assert.match(list.out, /HUNTER CONTRACTS/);
  assert.match(list.out, /delivery — Package Run/);

  const claim = await run(['contract', 'delivery']);
  assert.match(claim.out, /CONTRACT COMPLETE — Package Run/);
  assert.ok(claim.u.coins > 100000, 'contract paid K-Cash');
  assert.deepStrictEqual(claim.u.rpg.completedContracts, ['delivery']);
  assert.strictEqual(claim.u.rpg.contracts, 1);
  assert.strictEqual(claim.u.rpg.stats.contracts, 1);
  assert.ok(claim.u.rpg.lastContractAt instanceof Date);

  const again = await run(['contract', 'delivery'], claim.u);
  assert.match(again.out, /already completed/);
  assert.strictEqual(again.u.coins, claim.u.coins, 'a repeat contract must not pay again');
});

testAsync('pet and profile command docs expose the new subcommands', () => {
  const pet = require('../commands/cmds_4').find((c) => c.name === 'pet');
  const profile = require('../commands/cmds_3').find((c) => c.name === 'profile');
  assert.ok(pet, 'pet command missing');
  assert.ok(profile, 'profile command missing');
  for (const word of ['achievements', 'missions', 'claim']) {
    assert.ok(pet.usage.includes(word), `!pet usage missing ${word}`);
  }
  for (const word of ['achievements', 'title', 'compare']) {
    assert.ok(profile.usage.includes(word), `!profile usage missing ${word}`);
  }
});

(async () => {
  for (const { name, fn } of asyncTests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✅ ${name}`);
    } catch (err) {
      failures.push({ name, err });
      console.log(`  ❌ ${name} — ${err.message}`);
    }
  }

  console.log(`\n=== ${passed} passed, ${failures.length} failed ===`);
  if (failures.length) {
    for (const f of failures) console.error(`\n❌ ${f.name}\n${f.err.stack}`);
    process.exit(1);
  }
})();