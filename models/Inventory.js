'use strict';

const mongoose = require('mongoose');

/**
 * One line in a player's general inventory.
 *
 * Every item the bot holds — market gear, RPG gear, vehicles (mirrored here),
 * tools, potions, materials, costumes — is one of these. The original shape
 * was `{ itemId, qty }`; the optional fields below are additive and every
 * existing reader uses only `itemId`/`qty`, so old rows keep working.
 *
 * Durability rules (see bot/inventoryService.js):
 *   - Reusable items (tools, weapons, vehicles, armor) have `durable: true`,
 *     `maxDurability: 3` and a current `durability` 0..3.
 *   - Consumables (potions, food, ammo, seeds) are `durable: false` and use
 *     `qty` only — never durability.
 *   - Vehicles additionally carry `fuel` 0..3 and `crashed`/`durability`.
 * A missing durability defaults to 3 for durable items and is irrelevant for
 * consumables, so a row bought before this change is still valid.
 */
const ItemSchema = new mongoose.Schema(
  {
    itemId: { type: String, required: true },
    qty: { type: Number, default: 1, min: 0 },

    // Display/grouping metadata. Filled from the MarketItem catalog when the
    // item is acquired; absent on very old rows and treated as "other".
    category: { type: String, default: '' }, // market category: weapons, vehicles, mining, ...
    kind: { type: String, default: '' }, // generic kind: tool, weapon, vehicle, potion, material, costume, ...

    // Durability (reusable items only). 3 = full, 0 = broken.
    durable: { type: Boolean, default: false },
    maxDurability: { type: Number, default: 3, min: 1 },
    durability: { type: Number, default: 3, min: 0 },
    broken: { type: Boolean, default: false },

    // Vehicles: fuel is its own counter, independent of durability.
    fuel: { type: Number, default: null, min: 0, max: 3 }, // null = not a vehicle
    maxFuel: { type: Number, default: 3, min: 1 },

    // Equipped state (RPG gear). Kept on the line so inventory == what is worn.
    equipped: { type: Boolean, default: false },
  },
  { _id: false },
);

const InventorySchema = new mongoose.Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    items: { type: [ItemSchema], default: [] },
  },
  { timestamps: true },
);

module.exports = mongoose.models.Inventory || mongoose.model('Inventory', InventorySchema);
