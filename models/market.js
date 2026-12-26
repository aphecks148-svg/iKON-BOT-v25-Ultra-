'use strict';

const MarketItem = require('./MarketItem');
const MarketListing = require('./MarketListing');
const MarketTransaction = require('./MarketTransaction');
const Inventory = require('./Inventory');
const User = require('./User');

/**
 * MARKET SERVICE — centralized marketplace logic for the iKON-BOT universal market.
 *
 * All purchases, sales, listings and transactions flow through here.
 * Simple inventory items are bought/sold directly. Complex ownership items
 * (cars, weapons, pets, businesses, properties) are catalogued here but their
 * purchase path integrates with existing ownership systems.
 *
 * Functions never throw unexpected errors to callers — they return { ok, ... }
 * or { ok: false, reason } so command handlers can present user-friendly
 * messages.
 */

const DEFAULT_PAGE_SIZE = 8;
const DEFAULT_LISTING_EXPIRY_HOURS = 48;
const MARKET_TAX_RATE = 0.05; // 5% marketplace fee on player sales

/* ──────────────────────────────────────────────────────────────
   Helpers
   ───────────────────────────────────────────────────────────── */

function txId() {
  return `mkt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function listingId() {
  return `lst_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function loadInventory(uid) {
  if (!Inventory) return { uid, items: [] };
  let inv = await Inventory.findOne({ uid }).lean();
  if (!inv) {
    inv = await Inventory.create({ uid, items: [] });
  }
  return inv;
}

/**
 * Load (or create) a player's inventory as a LIVE mongoose document, so
 * callers can mutate it and save it. Every mutating path in this file must
 * use this rather than the lean `loadInventory`, otherwise two writes in the
 * same tick can read the same copy of the items array and one is lost.
 *
 * @param {string} uid
 * @returns {Promise<object>} a document with .save()
 */
async function loadInventoryDoc(uid) {
  let inv = await Inventory.findOne({ uid });
  if (!inv) inv = await Inventory.create({ uid, items: [] });
  return inv;
}

/**
 * Fill an inventory line's meta fields from the catalog without clobbering
 * stored values.
 *
 * Fixes a purchase into an EXISTING stack that only set `durable` and left
 * `durability`/`maxDurability` undefined, which showed as `dur NaN/3` and made
 * `useOnce` subtract from NaN. Also clears stale durable/broken flags on a
 * stack whose catalog entry is a consumable.
 *
 * @param {object} line inventory line
 * @param {object} item MarketItem doc
 * @returns {object} the same line
 */
function enrichLineMeta(line, item) {
  if (!line || !item) return line;
  if (!line.category) line.category = item.category || '';
  if (line.kind === undefined || line.kind === null) line.kind = item.kind || '';
  const reusable = item.equippable || item.weapon || item.vehicle
    || ['mining', 'farming', 'fishing', 'hunting', 'weapons', 'armor', 'tools', 'vehicles'].includes(item.category);
  if (reusable) {
    if (line.durable == null) line.durable = true;
    if (line.maxDurability == null) line.maxDurability = 3;
    if (line.durability == null) line.durability = 3;
    if (line.broken == null) line.broken = false;
  } else {
    line.durable = false;
    line.broken = false;
  }
  if (item.vehicle) {
    if (line.fuel == null) line.fuel = 3;
    if (line.maxFuel == null) line.maxFuel = 3;
  }
  return line;
}

async function saveInventory(inv) {
  if (!inv || !inv.save) return;
  await inv.save();
}

function findItemInInv(inv, itemId) {
  return (inv.items || []).find((i) => String(i.itemId) === String(itemId));
}

/**
 * Back-fill an inventory line's metadata (category/kind/durability/fuel) from
 * the catalog, without clobbering existing values. Market purchases call this
 * so a vehicle carries fuel 3/3 and a tool carries durability 3/3 from the
 * moment it is owned.
 */
async function enrichLine(inv, line) {
  const item = await MarketItem.findOne({ itemId: line.itemId }).lean();
  if (!item) return line;
  if (!line.category) line.category = item.category || '';
  if (line.kind === undefined) line.kind = item.kind || '';
  const reusable = item.equippable || item.weapon || item.vehicle
    || ['mining', 'farming', 'fishing', 'hunting', 'weapons', 'armor', 'tools', 'vehicles'].includes(item.category);
  if (reusable) {
    if (line.durable == null) line.durable = true;
    if (line.maxDurability == null) line.maxDurability = 3;
    if (line.durability == null) line.durability = 3;
    if (line.broken == null) line.broken = false;
  }
  if (item.vehicle) {
    if (line.fuel == null) line.fuel = 3;
    if (line.maxFuel == null) line.maxFuel = 3;
  }
  return line;
}

/* ──────────────────────────────────────────────────────────────
   Catalog
   ───────────────────────────────────────────────────────────── */

/** Get all active (buyable) catalog items, optionally filtered by category. */
async function getCatalog({ category, featured, rare, limit = 500, skip = 0 } = {}) {
  const filter = { buyPrice: { $gt: 0 } };
  if (category) filter.category = category;
  if (featured !== undefined) filter.featured = featured;
  if (rare !== undefined) filter.rare = rare;
  return MarketItem.find(filter)
    .sort({ category: 1, rarity: 1, buyPrice: 1 })
    .skip(skip)
    .limit(limit)
    .lean();
}

/** Get a single catalog item by itemId. */
async function getItem(itemId) {
  return MarketItem.findOne({ itemId }).lean();
}

/** Search catalog by name or itemId (case-insensitive substring). */
async function searchItems(query, { limit = 50, skip = 0 } = {}) {
  const regex = new RegExp(String(query), 'i');
  return MarketItem.find({
    $or: [{ itemId: regex }, { name: regex }, { description: regex }],
    buyPrice: { $gt: 0 },
  })
    .sort({ rarity: 1, buyPrice: 1 })
    .skip(skip)
    .limit(limit)
    .lean();
}

/** List all categories that have items. */
async function getCategories() {
  // `distinct` resolves to an array, not a query, so it has no `.sort()`.
  // Chained it threw "sort is not a function" on every !market overview.
  return MarketItem.distinct('category', { buyPrice: { $gt: 0 } });
}

/** Get featured items. */
async function getFeatured({ limit = 20 } = {}) {
  return MarketItem.find({ featured: true, buyPrice: { $gt: 0 } })
    .sort({ buyPrice: 1 })
    .limit(limit)
    .lean();
}

/** Get rare/limited items. */
async function getRare({ limit = 20 } = {}) {
  return MarketItem.find({ rare: true, buyPrice: { $gt: 0 } })
    .sort({ buyPrice: -1 })
    .limit(limit)
    .lean();
}

/** Get crates (crate: true items). */
async function getCrates({ limit = 50 } = {}) {
  return MarketItem.find({ crate: true, buyPrice: { $gt: 0 } })
    .sort({ buyPrice: 1 })
    .limit(limit)
    .lean();
}

/** Get evolution stones (evolutionStone: true items). */
async function getStones({ limit = 50 } = {}) {
  return MarketItem.find({ evolutionStone: true, buyPrice: { $gt: 0 } })
    .sort({ buyPrice: 1 })
    .limit(limit)
    .lean();
}

/* ──────────────────────────────────────────────────────────────
   NPC buy / sell
   ───────────────────────────────────────────────────────────── */

/**
 * Purchase an item from the NPC market.
 * @param {string} uid buyer uid
 * @param {string} itemId catalog item id
 * @param {number} qty quantity
 * @param {object} opts optional { userDoc } pre-loaded user document
 * @returns {Promise<{ok:boolean, reason?, item?, total?, balance?}>}
 */
async function npcBuy(uid, itemId, qty, opts = {}) {
  qty = Math.max(1, Math.floor(Number(qty) || 1));
  const item = await getItem(itemId);
  if (!item) return { ok: false, reason: `❌ No item called \`${itemId}\` in the market catalog.` };
  if (item.buyPrice <= 0) return { ok: false, reason: `❌ \`${item.name}\` is not for sale.` };

  const userDoc = opts.userDoc || (await User.findOne({ uid }).lean());
  if (!userDoc) return { ok: false, reason: '❌ Profile not found.' };

  const level = userDoc.level || 1;
  if (level < (item.levelRequired || 1)) {
    return {
      ok: false,
      reason: `❌ \`${item.name}\` requires Level ${item.levelRequired}. You are Level ${level}.`,
    };
  }

  const unitPrice = item.effectiveBuyPrice || item.buyPrice;
  const total = unitPrice * qty;
  const coins = userDoc.coins || 0;
  if (coins < total) {
    return {
      ok: false,
      reason: `❌ You need ${total.toLocaleString()} K-Cash and have ${coins.toLocaleString()}.`,
    };
  }

  // Stock check
  if (item.stock != null && item.stock < qty) {
    return {
      ok: false,
      reason: `❌ Only ${item.stock} \`${item.name}\` in stock.`,
    };
  }

  // Deduct coins
  userDoc.coins = coins - total;
  await userDoc.save();

  // Decrement stock
  if (item.stock != null) {
    await MarketItem.updateOne({ itemId }, { $inc: { stock: -qty } });
  }

  // Add to inventory. Uses the live document (not the lean copy) so a
  // purchase cannot lose a concurrent write, and the new meta backfill so a
  // consumable is never left with `durable` undefined.
  const inv = await loadInventoryDoc(uid);
  const stack = findItemInInv(inv, itemId);
  if (stack) {
    stack.qty = (stack.qty || 0) + qty;
  } else {
    inv.items.push({ itemId, qty });
  }
  enrichLineMeta(findItemInInv(inv, itemId) || inv.items[inv.items.length - 1], item);
  await inv.save();

  // Record transaction
  await MarketTransaction.create({
    txId: txId(),
    buyerUid: uid,
    sellerUid: null,
    itemId,
    qty,
    price: unitPrice,
    total,
    type: 'npc_buy',
  });

  return {
    ok: true,
    item,
    qty,
    unitPrice,
    total,
    balance: userDoc.coins,
  };
}

/**
 * Sell an item to the NPC market (buyback).
 * @param {string} uid seller uid
 * @param {string} itemId catalog item id
 * @param {number} qty quantity ('all' for all owned)
 * @param {object} opts optional { userDoc, inv } pre-loaded documents
 * @returns {Promise<{ok:boolean, reason?, item?, qty?, payout?, balance?}>}
 */
async function npcSell(uid, itemId, qty, opts = {}) {
  const item = await getItem(itemId);
  if (!item) return { ok: false, reason: `❌ No item called \`${itemId}\` in the market catalog.` };
  if (item.sellPrice <= 0) return { ok: false, reason: `❌ \`${item.name}\` cannot be sold to the market.` };
  if (item.tradable === false) {
    return { ok: false, reason: `❌ \`${item.name}\` is not tradable and cannot be sold to the market.` };
  }

  const userDoc = opts.userDoc || (await User.findOne({ uid }).lean());
  if (!userDoc) return { ok: false, reason: '❌ Profile not found.' };

  const inv = opts.inv || (await loadInventoryDoc(uid));
  const stack = findItemInInv(inv, itemId);
  if (!stack || (stack.qty || 0) <= 0) {
    return { ok: false, reason: `❌ You don't own any \`${item.name}\`.` };
  }

  const owned = stack.qty;
  const sellQty = qty === 'all' || qty === -1 ? owned : Math.max(1, Math.floor(Number(qty) || 1));
  const actualQty = Math.min(sellQty, owned);

  const payout = item.sellPrice * actualQty;

  // Remove from inventory
  if (actualQty >= owned) {
    inv.items = (inv.items || []).filter((i) => String(i.itemId) !== String(itemId));
  } else {
    stack.qty = owned - actualQty;
  }
  await saveInventory(inv);

  // Credit coins
  userDoc.coins = (userDoc.coins || 0) + payout;
  await userDoc.save();

  // Record transaction
  await MarketTransaction.create({
    txId: txId(),
    buyerUid: null,
    sellerUid: uid,
    itemId,
    qty: actualQty,
    price: item.sellPrice,
    total: payout,
    type: 'npc_sell',
  });

  return {
    ok: true,
    item,
    qty: actualQty,
    payout,
    balance: userDoc.coins,
  };
}

/* ──────────────────────────────────────────────────────────────
   Player-to-player listings
   ───────────────────────────────────────────────────────────── */

/** Create a player listing. Reserves items from seller's inventory. */
async function createListing(uid, itemId, qty, price, opts = {}) {
  qty = Math.max(1, Math.floor(Number(qty) || 1));
  price = Math.max(0, Math.floor(Number(price) || 0));
  if (price <= 0) return { ok: false, reason: '❌ Price must be above 0.' };

  const item = await getItem(itemId);
  if (!item) return { ok: false, reason: `❌ No item called \`${itemId}\` in the market catalog.` };
  if (!item.tradable) return { ok: false, reason: `❌ \`${item.name}\` cannot be listed.` };

  const userDoc = opts.userDoc || (await User.findOne({ uid }).lean());
  if (!userDoc) return { ok: false, reason: '❌ Profile not found.' };

  const inv = opts.inv || (await loadInventory(uid));
  const stack = findItemInInv(inv, itemId);
  if (!stack || (stack.qty || 0) < qty) {
    return {
      ok: false,
      reason: `❌ You only own ${stack ? stack.qty : 0} \`${item.name}\`.`,
    };
  }

  // Reserve items: remove from inventory
  if (stack.qty === qty) {
    inv.items = (inv.items || []).filter((i) => String(i.itemId) !== String(itemId));
  } else {
    stack.qty = stack.qty - qty;
  }
  await saveInventory(inv);

  const expiresAt = new Date(Date.now() + DEFAULT_LISTING_EXPIRY_HOURS * 3600 * 1000);
  const lid = listingId();

  await MarketListing.create({
    listingId: lid,
    sellerUid: uid,
    itemId,
    qty,
    price,
    status: 'active',
    expiresAt,
  });

  return { ok: true, listingId: lid, item, qty, price, expiresAt };
}

/** Browse active player listings, optionally filtered by itemId. */
async function getListings({ itemId, page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const filter = { status: 'active' };
  if (itemId) filter.itemId = itemId;

  // Remove expired listings first
  await MarketListing.updateMany(
    { status: 'active', expiresAt: { $lt: new Date() } },
    { $set: { status: 'expired' } },
  );

  const skip = (page - 1) * pageSize;
  const [listings, total] = await Promise.all([
    MarketListing.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    MarketListing.countDocuments(filter),
  ]);

  return { listings, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

/** Get a single listing by id. */
async function getListing(listingId) {
  return MarketListing.findOne({ listingId }).lean();
}

/** Get a user's own active listings. */
async function getMyListings(uid, { page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  // Expire old listings
  await MarketListing.updateMany(
    { status: 'active', expiresAt: { $lt: new Date() } },
    { $set: { status: 'expired' } },
  );

  const skip = (page - 1) * pageSize;
  const [listings, total] = await Promise.all([
    MarketListing.find({ sellerUid: uid, status: 'active' })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    MarketListing.countDocuments({ sellerUid: uid, status: 'active' }),
  ]);

  return { listings, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

/** Cancel a user's own listing. Returns items to inventory. */
async function cancelListing(listingId, uid) {
  const listing = await MarketListing.findOne({ listingId, sellerUid: uid, status: 'active' });
  if (!listing) {
    return { ok: false, reason: '❌ Listing not found or not yours.' };
  }

  // Return items to inventory
  const inv = await loadInventory(uid);
  const stack = findItemInInv(inv, listing.itemId);
  if (stack) {
    stack.qty = (stack.qty || 0) + listing.qty;
  } else {
    inv.items.push({ itemId: listing.itemId, qty: listing.qty });
  }
  await enrichLine(inv, findItemInInv(inv, listing.itemId));
  await saveInventory(inv);

  listing.status = 'cancelled';
  await listing.save();

  return { ok: true, listing };
}

/** Purchase a player listing. Transfers items and money. */
async function purchaseListing(listingId, buyerUid, opts = {}) {
  const listing = await MarketListing.findOne({ listingId, status: 'active' });
  if (!listing) {
    return { ok: false, reason: '❌ Listing not found or no longer active.' };
  }

  // Expired check
  if (listing.expiresAt && new Date() > listing.expiresAt) {
    listing.status = 'expired';
    await listing.save();
    return { ok: false, reason: '❌ This listing has expired.' };
  }

  // Cannot buy your own listing
  if (String(listing.sellerUid) === String(buyerUid)) {
    return { ok: false, reason: '❌ You cannot purchase your own listing.' };
  }

  const item = await getItem(listing.itemId);
  if (!item) return { ok: false, reason: '❌ Item no longer in catalog.' };
  // A listing is only ever created for tradable items, but the listing row is
  // the thing being trusted here — never re-check the seller's word later.
  // If the catalog now says non-tradable, refuse rather than move it.
  if (item.tradable === false) {
    return { ok: false, reason: `❌ \`${item.name}\` is not tradable and can no longer be sold this way.` };
  }

  const total = listing.price * listing.qty;
  const buyer = opts.userDoc || (await User.findOne({ uid: buyerUid }).lean());
  if (!buyer) return { ok: false, reason: '❌ Buyer profile not found.' };

  if ((buyer.coins || 0) < total) {
    return {
      ok: false,
      reason: `❌ You need ${total.toLocaleString()} K-Cash and have ${(buyer.coins || 0).toLocaleString()}.`,
    };
  }

  const seller = await User.findOne({ uid: listing.sellerUid }).lean();
  if (!seller) return { ok: false, reason: '❌ Seller not found.' };

  // Atomically transfer
  const marketplaceFee = Math.floor(total * MARKET_TAX_RATE);
  const sellerPayout = total - marketplaceFee;

  // Deduct from buyer
  buyer.coins = (buyer.coins || 0) - total;
  await buyer.save();

  // Credit to seller (after fee)
  seller.coins = (seller.coins || 0) + sellerPayout;
  await seller.save();

  // Give items to buyer
  const buyerInv = await loadInventoryDoc(buyerUid);
  const buyerStack = findItemInInv(buyerInv, listing.itemId);
  if (buyerStack) {
    buyerStack.qty = (buyerStack.qty || 0) + listing.qty;
  } else {
    buyerInv.items.push({ itemId: listing.itemId, qty: listing.qty });
  }
  enrichLineMeta(buyerStack || buyerInv.items[buyerInv.items.length - 1], item);
  await saveInventory(buyerInv);

  // Mark listing sold
  listing.status = 'sold';
  await listing.save();

  // Record transaction
  await MarketTransaction.create({
    txId: txId(),
    buyerUid: buyerUid,
    sellerUid: listing.sellerUid,
    itemId: listing.itemId,
    qty: listing.qty,
    price: listing.price,
    total,
    type: 'player_purchase',
    listingId,
  });

  return {
    ok: true,
    item,
    qty: listing.qty,
    price: listing.price,
    total,
    fee: marketplaceFee,
    sellerPayout,
    buyerBalance: buyer.coins,
  };
}

/* ──────────────────────────────────────────────────────────────
   Transaction history
   ───────────────────────────────────────────────────────────── */

/** Get transaction history for a user (as buyer or seller). */
async function getHistory(uid, { page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const skip = (page - 1) * pageSize;
  const [txs, total] = await Promise.all([
    MarketTransaction.find({
      $or: [{ buyerUid: uid }, { sellerUid: uid }],
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    MarketTransaction.countDocuments({
      $or: [{ buyerUid: uid }, { sellerUid: uid }],
    }),
  ]);

  return { txs, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

/** Get recent marketplace trades (all users). */
async function getTradeHistory({ page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const skip = (page - 1) * pageSize;
  const [txs, total] = await Promise.all([
    MarketTransaction.find({ type: 'player_purchase' })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    MarketTransaction.countDocuments({ type: 'player_purchase' }),
  ]);

  return { txs, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

/* ──────────────────────────────────────────────────────────────
   Leaderboard
   ───────────────────────────────────────────────────────────── */

/** Top marketplace traders by volume. */
async function getLeaderboard({ limit = 10 } = {}) {
  const pipeline = [
    { $match: { type: 'player_purchase' } },
    {
      $group: {
        _id: '$buyerUid',
        purchases: { $sum: 1 },
        spent: { $sum: '$total' },
      },
    },
    { $sort: { spent: -1 } },
    { $limit: limit },
  ];
  return MarketTransaction.aggregate(pipeline).exec();
}

/* ──────────────────────────────────────────────────────────────
   Admin functions
   ───────────────────────────────────────────────────────────── */

/** Admin: upsert a catalog item. */
async function adminUpsertItem(fields) {
  const { itemId, ...rest } = fields;
  const updated = { ...rest, updatedAt: new Date() };
  return MarketItem.findOneAndUpdate({ itemId }, updated, { upsert: true, new: true }).lean();
}

/** Admin: remove a catalog item. */
async function adminRemoveItem(itemId) {
  return MarketItem.findOneAndDelete({ itemId }).lean();
}

/** Admin: set item price. */
async function adminSetPrice(itemId, buyPrice, sellPrice) {
  return MarketItem.findOneAndUpdate(
    { itemId },
    { buyPrice: Math.max(0, buyPrice), sellPrice: Math.max(0, sellPrice), updatedAt: new Date() },
    { new: true },
  ).lean();
}

/** Admin: set item stock. */
async function adminSetStock(itemId, stock) {
  return MarketItem.findOneAndUpdate(
    { itemId },
    { stock: stock == null ? null : Math.max(0, stock), updatedAt: new Date() },
    { new: true },
  ).lean();
}

/** Admin: restock an item. */
async function adminRestock(itemId, amount) {
  return MarketItem.findOneAndUpdate(
    { itemId },
    { $inc: { stock: Math.max(0, amount) }, updatedAt: new Date() },
    { new: true },
  ).lean();
}

/** Admin: set discount. */
async function adminSetDiscount(itemId, discount) {
  return MarketItem.findOneAndUpdate(
    { itemId },
    { discount: Math.max(0, Math.min(100, discount)), updatedAt: new Date() },
    { new: true },
  ).lean();
}

/** Admin: feature/unfeature an item. */
async function adminFeature(itemId, featured) {
  return MarketItem.findOneAndUpdate(
    { itemId },
    { featured: Boolean(featured), updatedAt: new Date() },
    { new: true },
  ).lean();
}

/** Admin: get full catalog. */
async function adminCatalog({ limit = 500, skip = 0 } = {}) {
  return MarketItem.find({})
    .sort({ category: 1, itemId: 1 })
    .skip(skip)
    .limit(limit)
    .lean();
}

/** Admin: get all transactions. */
async function adminTransactions({ page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const skip = (page - 1) * pageSize;
  const [txs, total] = await Promise.all([
    MarketTransaction.find({})
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    MarketTransaction.countDocuments({}),
  ]);

  return { txs, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

/** Admin: get market settings. */
async function getSettings() {
  return {
    taxRate: MARKET_TAX_RATE,
    listingExpiryHours: DEFAULT_LISTING_EXPIRY_HOURS,
    pageSize: DEFAULT_PAGE_SIZE,
  };
}

/* ──────────────────────────────────────────────────────────────
   Exports
   ───────────────────────────────────────────────────────────── */

module.exports = {
  // Catalog
  getCatalog,
  getItem,
  searchItems,
  getCategories,
  getFeatured,
  getRare,
  getCrates,
  getStones,

  // NPC buy / sell
  npcBuy,
  npcSell,

  // Player listings
  createListing,
  getListings,
  getListing,
  getMyListings,
  cancelListing,
  purchaseListing,

  // Transactions
  getHistory,
  getTradeHistory,
  getLeaderboard,

  // Admin
  adminUpsertItem,
  adminRemoveItem,
  adminSetPrice,
  adminSetStock,
  adminRestock,
  adminSetDiscount,
  adminFeature,
  adminCatalog,
  adminTransactions,
  getSettings,

  // Constants
  DEFAULT_PAGE_SIZE,
  DEFAULT_LISTING_EXPIRY_HOURS,
  MARKET_TAX_RATE,
  txId,
  listingId,
};
