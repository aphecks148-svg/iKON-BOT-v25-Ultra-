'use strict';

const mongoose = require('mongoose');

/**
 * Player-to-player marketplace listings.
 *
 * A seller lists an item they own at a price they set. The item is
 * reserved (removed from available inventory) until the listing is
 * purchased, cancelled, or expires.
 */

const MarketListingSchema = new mongoose.Schema(
  {
    // Unique listing id (generated on creation). `unique` alone creates the
    // index; adding `index: true` on top of it would declare the same index
    // twice and make Mongoose log a duplicate-index warning at boot.
    listingId: { type: String, required: true, unique: true },

    // Seller's Facebook uid
    sellerUid: { type: String, required: true, index: true },

    // Item being sold (references MarketItem.itemId)
    itemId: { type: String, required: true, index: true },

    // Quantity available
    qty: { type: Number, required: true, min: 1 },

    // Price per unit in K-Cash
    price: { type: Number, required: true, min: 0 },

    // Listing status: 'active', 'sold', 'cancelled', 'expired'
    status: {
      type: String,
      required: true,
      default: 'active',
      index: true,
      enum: ['active', 'sold', 'cancelled', 'expired'],
    },

    // When the listing expires (null = no expiry)
    expiresAt: { type: Date, default: null, index: true },

    // Timestamps
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// Compound index for browsing active listings by item.
MarketListingSchema.index({ itemId: 1, status: 1 });
// Index for finding a user's own listings.
MarketListingSchema.index({ sellerUid: 1, status: 1 });
// Index for finding expired listings.
MarketListingSchema.index({ status: 1, expiresAt: 1 });

module.exports =
  mongoose.models.MarketListing ||
  mongoose.model('MarketListing', MarketListingSchema);
