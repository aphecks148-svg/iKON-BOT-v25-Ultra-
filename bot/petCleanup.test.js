'use strict';

/**
 * Stage 1 tests for the pet lifecycle module: the two TTLs, the predicates,
 * and both reaping paths (per-owner and city-wide). No database, no network —
 * the Pet model is injected.
 *
 *   node bot/petCleanup.test.js
 */

const assert = require('assert');
const cleanup = require('./petCleanup');
const { DEAD_PET_TTL_MS, UNSOLD_PET_TTL_MS, isGraveExpired, isUnsoldExpired, reapGraves, sweepExpiredPets } = cleanup;

let passed = 0;
const failures = [];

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

const now = Date.now();
const hour = 60 * 60 * 1000;
const day = 24 * hour;

function fakePet(over = {}) {
  return {
    name: 'Test',
    isDead: false,
    diedAt: null,
    forSale: false,
    saleListedAt: null,
    _id: 'x',
    ...over,
  };
}

function fakeModel(rows) {
  return {
    find: async () => rows,
    deleteOne: async ({ _id }) => {
      const i = rows.findIndex((p) => String(p._id) === String(_id));
      if (i >= 0) rows.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
  };
}

test('dead TTL is 24 hours, not 48', () => {
  assert.strictEqual(DEAD_PET_TTL_MS, 24 * hour);
  assert.ok(DEAD_PET_TTL_MS < 48 * hour);
});

test('unsold TTL is 3 days', () => {
  assert.strictEqual(UNSOLD_PET_TTL_MS, 3 * day);
});

test('dead pet is not expired at 23h59m', () => {
  assert.ok(!isGraveExpired(fakePet({ isDead: true, diedAt: new Date(now - 23.99 * hour) }), now));
});

test('dead pet is expired at 24h1m', () => {
  assert.ok(isGraveExpired(fakePet({ isDead: true, diedAt: new Date(now - 24.02 * hour) }), now));
});

test('live pet with a future diedAt is not expired', () => {
  assert.ok(!isGraveExpired(fakePet({ isDead: false, diedAt: new Date(now - 10 * day) }), now));
});

test('dead pet with no diedAt is not expired (never claim death without a timestamp)', () => {
  assert.ok(!isGraveExpired(fakePet({ isDead: true, diedAt: null }), now));
});

test('listed pet is not expired at 2d23h', () => {
  assert.ok(!isUnsoldExpired(fakePet({ forSale: true, saleListedAt: new Date(now - 2.99 * day) }), now));
});

test('listed pet is expired at 3d1h', () => {
  assert.ok(isUnsoldExpired(fakePet({ forSale: true, saleListedAt: new Date(now - 3.04 * day) }), now));
});

test('unlisted pet is never sold-out expired even with an old listedAt', () => {
  assert.ok(!isUnsoldExpired(fakePet({ forSale: false, saleListedAt: new Date(now - 100 * day) }), now));
});

test('reapGraves removes only this owner\'s expired dead pets', async () => {
  const rows = [
    fakePet({ _id: 'a', ownerUid: 'u1', isDead: true, diedAt: new Date(now - 2 * day) }),
    fakePet({ _id: 'b', ownerUid: 'u1', isDead: true, diedAt: new Date(now - 1000) }),
    fakePet({ _id: 'c', ownerUid: 'u2', isDead: true, diedAt: new Date(now - 2 * day) }),
  ];
  // The injected model must honour the ownerUid filter.
  const model = {
    find: async (q) => rows.filter((p) => String(p.ownerUid) === String(q.ownerUid)),
    deleteOne: async ({ _id }) => {
      const i = rows.findIndex((p) => String(p._id) === String(_id));
      if (i >= 0) rows.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
  };
  const reaped = await reapGraves(model, "u1");
  assert.deepStrictEqual(reaped, ['Test']);
  assert.strictEqual(rows.length, 2);
});

test('sweepExpiredPets deletes expired dead and unsold pets city-wide, keeps live ones', async () => {
  const rows = [
    fakePet({ _id: 'd1', isDead: true, diedAt: new Date(now - 2 * day) }),
    fakePet({ _id: 'd2', isDead: true, diedAt: new Date(now - 1000) }),
    fakePet({ _id: 'l1', isDead: false }),
    fakePet({ _id: 's1', forSale: true, saleListedAt: new Date(now - 4 * day) }),
    fakePet({ _id: 's2', forSale: true, saleListedAt: new Date(now - 1000) }),
  ];
  const summary = await sweepExpiredPets(fakeModel(rows));
  assert.deepStrictEqual(summary.dead.sort(), ['Test']);
  assert.strictEqual(summary.unsold.length, 1);
  assert.strictEqual(rows.length, 3); // d2, l1, s2 survive
});

test('sweepExpiredPets on a clean database reports nothing', async () => {
  const rows = [fakePet({ _id: 'ok', isDead: false }), fakePet({ _id: 'ok2', forSale: true, saleListedAt: new Date(now - 1000) })];
  const summary = await sweepExpiredPets(fakeModel(rows));
  assert.deepStrictEqual(summary, { dead: [], unsold: [] });
  assert.strictEqual(rows.length, 2);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const { name, err } of failures) console.error(`  ❌ ${name}: ${err.stack || err.message}`);
  process.exit(1);
}