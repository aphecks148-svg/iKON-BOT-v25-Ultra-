'use strict';

const mongoose = require('mongoose');

/**
 * Market transaction history.
 *
 * Every purchase or sale through the !market system is recorded here,
 * whether it is an NPC buy/sell or a player-to-player listing purchase.
 */

const MarketTransactionSchema = new mongoose.Schema(
  {
    // Unique transaction id
    txId: { type: String, required: true, unique: true, index: true },

    // Buyer's Facebook uid
    buyerUid: { type: String, required: true, index: true },

    // Seller's Facebook uid (null for NPC purchases)
    sellerUid: { type: String, default: null, index: true },

    // Item purchased/sold (references MarketItem.itemId)
    itemId: { type: String, required: true, index: true },

    // Quantity
    qty: { type: Number, required: true, min: 1 },

    // Price per unit in K-Cash
    price: { type: Number, required: true, min: 0 },

    // Total price (qty * price)
    total: { type: Number, required: true, min: 0 },

    // Transaction type: 'npc_buy', 'npc_sell', 'player_purchase'
    type: {
      type: String,
      required: true,
      index: true,
      enum: ['npc_buy', 'npc_sell', 'player_purchase'],
    },

    // Listing id if this was a player-to-player purchase. Indexed below,
    // rather than with `index: true` here, to keep one declaration per key.
    listingId: { type: String, default: null },

    // Timestamps
    createdAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

// Index for a user's transaction history (buyer or seller).
MarketTransactionSchema.index({
  $or: [{ buyerUid: 1 }, { sellerUid: 1 }],
  createdAt: -1,
});
// Index for listing-related transactions.
MarketTransactionSchema.index({ listingId: 1 });

module.exports =
  mongoose.models.MarketTransaction ||
  mongoose.model('MarketTransaction', MarketTransactionSchema);
