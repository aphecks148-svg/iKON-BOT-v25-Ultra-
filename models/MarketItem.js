'use strict';

const mongoose = require('mongoose');

/**
 * Central unified catalog for the universal MARKET system.
 *
 * Every item purchasable or sellable through !market lives here.
 * This consolidates catalogs previously scattered across:
 *   - SHOP_ITEMS (cmds_2.js)
 *   - CRATES (cmds_2.js)
 *   - STONES (cmds_4.js)
 *   - WEAPONS, CARS, ARMOR (cmds_7.js)
 *   - PET_ITEMS, SPECIES (cmds_4.js / The-Klerk/src/services/pets.js)
 *   - CROPS, pickaxes, rods, guns (cmds_10.js)
 *   - BUSINESSES, PROPERTIES (cmds_2.js)
 *
 * Simple inventory items are bought/sold directly through Market.
 * Complex ownership items (cars, weapons, pets, businesses, properties)
 * appear in the catalog for browse/info/price but their purchase path
 * integrates with the existing ownership systems.
 */

const MarketItemSchema = new mongoose.Schema(
  {
    // Unique item id — e.g. 'potion', 'fire_stone', 'basic_crate', 'iron_pickaxe'
    itemId: { type: String, required: true, unique: true, index: true },

    // Display name
    name: { type: String, required: true },

    // Emoji for display
    emoji: { type: String, default: '📦' },

    // One of: weapons, vehicles, pets, evolution, crates, mining, farming,
    // rpg, business, collectibles
    category: { type: String, required: true, index: true },

    // One of: common, uncommon, rare, epic, legendary, mythic, divine
    rarity: { type: String, required: true, index: true },

    // Human-readable description
    description: { type: String, default: '' },

    // NPC buy price in K-Cash (coins). 0 = not for sale by NPC.
    buyPrice: { type: Number, default: 0, min: 0, index: true },

    // NPC sell/buyback price in K-Cash. 0 = cannot sell to NPC.
    sellPrice: { type: Number, default: 0, min: 0 },

    // Stock level. null = unlimited. Decremented on purchase, incremented on restock.
    stock: { type: Number, default: null, min: 0 },

    // Whether players can list this item in player-to-player market.
    tradable: { type: Boolean, default: true },

    // Whether the item can be equipped (weapons, armor, tools, etc.)
    equippable: { type: Boolean, default: false },

    // Whether the item is a consumable (potions, food, stones, etc.)
    consumable: { type: Boolean, default: false },

    // Whether the item is a crate/box that can be opened.
    crate: { type: Boolean, default: false },

    // Whether the item is an evolution stone.
    evolutionStone: { type: Boolean, default: false },

    // Whether the item is a vehicle (GTA cars, etc.) — special ownership path.
    vehicle: { type: Boolean, default: false },

    // Whether the item is a weapon (GTA/RPG weapons) — special ownership path.
    weapon: { type: Boolean, default: false },

    // Whether the item is a pet — special ownership path.
    pet: { type: Boolean, default: false },

    // Required hunter level to purchase.
    levelRequired: { type: Number, default: 1, min: 0 },

    // Whether the item is featured in the marketplace.
    featured: { type: Boolean, default: false, index: true },

    // Whether the item is marked as rare/limited.
    rare: { type: Boolean, default: false, index: true },

    // Discount percentage (0-100) applied to buyPrice.
    discount: { type: Number, default: 0, min: 0, max: 100 },

    // Flexible metadata for item-specific data (e.g., crate loot table, pet species, etc.)
    metadata: { type: mongoose.Mixed, default: {} },

    // Timestamps
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// Effective buy price after discount.
MarketItemSchema.virtual('effectiveBuyPrice').get(function () {
  if (!this.discount || this.discount <= 0) return this.buyPrice;
  return Math.floor(this.buyPrice * (1 - this.discount / 100));
});

MarketItemSchema.index({ category: 1, rarity: 1 });
MarketItemSchema.index({ featured: 1, rare: 1 });

module.exports =
  mongoose.models.MarketItem || mongoose.model('MarketItem', MarketItemSchema);
