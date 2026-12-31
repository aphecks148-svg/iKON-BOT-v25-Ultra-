'use strict';

/**
 * scripts/migrate-economy.js — Safe additive migration for trillion-scale economy.
 *
 * - Never resets wallets/bank/inventory/pets/vehicles/businesses/properties/investments.
 * - Only ensures new additive fields exist with sensible defaults.
 * - Idempotent: safe to run multiple times.
 *
 * Run: node scripts/migrate-economy.js
 */

const mongoose = require('mongoose');
const mongo = require('../bot/mongo');
const User = require('../models/User');

async function migrate() {
  if (!mongo.isReady()) {
    console.error('MongoDB not ready. Set MONGO_URI and retry.');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI);
  const cursor = User.find({}).cursor();
  let n = 0;
  for (let u = await cursor.next(); u; u = await cursor.next()) {
    let changed = false;
    if (!u.business) { u.business = { owned: [], partnerships: [] }; changed = true; }
    if (!Array.isArray(u.business.owned)) { u.business.owned = []; changed = true; }
    for (const b of (u.business.owned || [])) {
      if (b.level === undefined) { b.level = 1; changed = true; }
      if (b.prestige === undefined) { b.prestige = 0; changed = true; }
      if (b.totalInvested === undefined) { b.totalInvested = b.price || 0; changed = true; }
      if (b.totalRevenue === undefined) { b.totalRevenue = 0; changed = true; }
      if (b.totalMaintenance === undefined) { b.totalMaintenance = 0; changed = true; }
      if (b.value === undefined) { b.value = b.totalInvested; changed = true; }
      if (!Array.isArray(b.history)) { b.history = []; changed = true; }
      if (!Array.isArray(b.upgrades)) { b.upgrades = []; changed = true; }
    }
    if (!u.property) { u.property = { owned: [], rented: [] }; changed = true; }
    if (!Array.isArray(u.property.owned)) { u.property.owned = []; changed = true; }
    for (const p of (u.property.owned || [])) {
      if (p.level === undefined) { p.level = 1; changed = true; }
      if (p.prestige === undefined) { p.prestige = 0; changed = true; }
      if (p.totalInvested === undefined) { p.totalInvested = p.price || 0; changed = true; }
      if (p.totalRevenue === undefined) { p.totalRevenue = 0; changed = true; }
      if (p.totalMaintenance === undefined) { p.totalMaintenance = 0; changed = true; }
      if (p.value === undefined) { p.value = p.totalInvested; changed = true; }
      if (!Array.isArray(p.history)) { p.history = []; changed = true; }
      if (!Array.isArray(p.upgrades)) { p.upgrades = []; changed = true; }
    }
    if (u.investment && u.investment.active === undefined) { u.investment.active = false; changed = true; }
    if (changed) { await u.save(); n++; }
  }
  console.log('Migrated', n, 'users.');
  await mongoose.disconnect();
}

migrate().catch((e) => { console.error(e); process.exit(1); });
