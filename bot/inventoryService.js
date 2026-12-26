'use strict';

/**
 * Central inventory service — the one place the bot reads and writes items.
 *
 * Everything (market, shop, RPG, GTA, farming) should go through here so there
 * is a single ownership check, a single rule for durability, and no negative
 * quantities or duplicated records.
 *
 * The Inventory document is `{ uid, items: [{ itemId, qty, ...meta }] }`.
 * Meta is optional and back-filled from the MarketItem catalog on acquire when
 * the catalog knows it; old rows without meta still work (they are treated as
 * non-durable consumables of unknown kind).
 *
 * All mutating functions save the document and never let qty or durability go
 * negative. They are deliberately not wrapped in transactions: the bot runs one
 * process per deployment (WEB_CONCURRENCY=1) and these are single-document
 * updates, so a read-modify-write on one inventory document is atomic enough
 * for this scale. If you ever run multiple writers, move the mutations to
 * Mongoose updates / transactions.
 */

const mongoose = require('mongoose');
const Inventory = require('../models/Inventory');
const MarketItem = require('../models/MarketItem');

const THREE = 3;

/** A reusable item breaks at 0 and is never restored by using it. */
function isBroken(line) {
  return Boolean(line && line.durable && Number(line.durability) <= 0);
}

/** Default durability for a catalog item: reusable tools/weapons/vehicles start full. */
function durabilityFor(item) {
  if (!item) return { durable: false, maxDurability: 0, durability: 0 };
  const reusable = item.equippable || item.weapon || item.vehicle
    || ['mining', 'farming', 'fishing', 'hunting', 'weapons', 'armor', 'tools', 'vehicles'].includes(item.category);
  if (!reusable) return { durable: false, maxDurability: 0, durability: 0 };
  return { durable: true, maxDurability: THREE, durability: THREE };
}

/**
 * Load (or create) a player's inventory document.
 * @param {string} uid
 * @returns {Promise<object>} the document (has .save())
 */
async function load(uid) {
  let inv = await Inventory.findOne({ uid });
  if (!inv) inv = await Inventory.create({ uid, items: [] });
  return inv;
}

/**
 * Look up a catalog item and fill in meta defaults for a new line.
 * @param {object} item MarketItem doc (lean or doc)
 */
function metaFor(item) {
  if (!item) return {};
  const d = durabilityFor(item);
  return {
    category: item.category || '',
    kind: item.kind || '',
    durable: d.durable,
    maxDurability: d.maxDurability,
    durability: d.durability,
    fuel: item.vehicle ? THREE : null,
    maxFuel: item.vehicle ? THREE : null,
  };
}

/**
 * Add `qty` of an item. When `item` (a MarketItem) is supplied, missing meta
 * is back-filled. Merging keeps a single stack per itemId.
 * @returns {Promise<object>} the line
 */
async function add(uid, itemId, qty = 1, itemMeta = null) {
  const inv = await load(uid);
  const stack = inv.items.find((i) => i.itemId === itemId);
  const meta = itemMeta || (await MarketItem.findOne({ itemId }).lean());
  const fill = metaFor(meta);

  if (stack) {
    stack.qty = (stack.qty || 0) + qty;
    // Back-fill meta on old rows without clobbering existing durability.
    if (fill.durable && !stack.durable) {
      stack.durable = true;
      stack.maxDurability = fill.maxDurability;
      stack.durability = fill.durability;
      stack.broken = false;
    }
    if (fill.fuel != null && stack.fuel == null) stack.fuel = fill.fuel;
  } else {
    inv.items.push({ itemId, qty, ...fill });
  }
  await inv.save();
  return inv.items.find((i) => i.itemId === itemId);
}

/**
 * Remove up to `qty` of an item. @returns {Promise<number>} how many were removed
 */
async function remove(uid, itemId, qty = 1) {
  const inv = await load(uid);
  const stack = inv.items.find((i) => i.itemId === itemId);
  if (!stack) return 0;
  const taken = Math.min(stack.qty || 0, qty);
  stack.qty = (stack.qty || 0) - taken;
  if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
  await inv.save();
  return taken;
}

/** Consume a consumable by qty. @returns {Promise<boolean>} true if enough were owned */
async function consumeQty(uid, itemId, qty = 1) {
  const inv = await load(uid);
  const stack = inv.items.find((i) => i.itemId === itemId);
  if (!stack || (stack.qty || 0) < qty) return false;
  stack.qty -= qty;
  if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
  await inv.save();
  return true;
}

/**
 * Use a reusable item once: checks ownership + not broken, then -1 durability.
 * @returns {Promise<{ok:boolean, reason?:string, remaining?:number}>}
 */
async function useOnce(uid, itemId) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line || (line.qty || 0) <= 0) return { ok: false, reason: 'you do not own that' };
  if (!line.durable) return { ok: false, reason: 'that is a consumable, not a reusable tool' };
  if (isBroken(line)) return { ok: false, reason: 'that item is broken — repair or replace it first' };
  line.durability = Number(line.durability) - 1;
  if (line.durability <= 0) {
    line.durability = 0;
    line.broken = true;
  }
  await inv.save();
  return { ok: true, remaining: line.durability };
}

/**
 * Repair a reusable item back to full. Never affects fuel (vehicles) or qty.
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
async function repair(uid, itemId) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line) return { ok: false, reason: 'you do not own that' };
  if (!line.durable) return { ok: false, reason: 'that is a consumable; it does not wear out' };
  if (!line.broken && Number(line.durability) >= line.maxDurability) {
    return { ok: false, reason: 'it is already in perfect condition' };
  }
  line.durability = line.maxDurability;
  line.broken = false;
  await inv.save();
  return { ok: true };
}

/**
 * Refuel a vehicle to full. Never touches durability or qty.
 * @returns {Promise<{ok:boolean, reason?:string, fuel?:number}>}
 */
async function refuel(uid, itemId) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line) return { ok: false, reason: 'you do not own that' };
  if (line.fuel == null) return { ok: false, reason: 'that is not a vehicle' };
  if (Number(line.fuel) >= (line.maxFuel || THREE)) return { ok: false, reason: 'the tank is already full' };
  line.fuel = line.maxFuel || THREE;
  await inv.save();
  return { ok: true, fuel: line.fuel };
}

/**
 * Consume one fuel point for a real vehicle activity. Fails if no fuel.
 * @returns {Promise<{ok:boolean, reason?:string, fuel?:number}>}
 */
async function spendFuel(uid, itemId) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line) return { ok: false, reason: 'you do not own that vehicle' };
  if (line.fuel == null) return { ok: false, reason: 'that is not a vehicle' };
  if (Number(line.fuel) <= 0) return { ok: false, reason: 'out of fuel — refuel with !gtafuel' };
  line.fuel = Number(line.fuel) - 1;
  await inv.save();
  return { ok: true, fuel: line.fuel };
}

/**
 * Apply durability wear from a hard activity. Fails if already broken.
 * @returns {Promise<{ok:boolean, reason?:string, durability?:number, broken?:boolean}>}
 */
async function wear(uid, itemId, hits = 1) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line) return { ok: false, reason: 'you do not own that' };
  if (!line.durable) return { ok: false, reason: 'that is not a durable item' };
  if (isBroken(line)) return { ok: false, reason: 'that item is broken' };
  line.durability = Math.max(0, Number(line.durability) - hits);
  if (line.durability <= 0) { line.durability = 0; line.broken = true; }
  await inv.save();
  return { ok: true, durability: line.durability, broken: line.broken };
}

/** Equip/unequip an RPG line (flag only; ownership is the line existing). */
async function setEquipped(uid, itemId, on) {
  const inv = await load(uid);
  const line = inv.items.find((i) => i.itemId === itemId);
  if (!line) return { ok: false, reason: 'you do not own that' };
  line.equipped = Boolean(on);
  await inv.save();
  return { ok: true };
}

/** The single line for an item, or null. Does not save. */
async function line(uid, itemId) {
  const inv = await load(uid);
  return inv.items.find((i) => i.itemId === itemId) || null;
}

/** List a player's items, optionally filtered by category/kind, skipping zero-qty. */
async function list(uid, filter) {
  const inv = await load(uid);
  return inv.items
    .filter((i) => (i.qty || 0) > 0)
    .filter((i) => {
      if (!filter) return true;
      const f = String(filter).toLowerCase();
      if (['all'].includes(f)) return true;
      return String(i.category || '').toLowerCase() === f
        || String(i.kind || '').toLowerCase() === f
        || String(i.itemId).toLowerCase() === f;
    });
}

/** Total resale value using catalog sellPrice (0 when unknown). */
async function value(uid) {
  const items = await list(uid);
  let total = 0;
  for (const i of items) {
    const it = await MarketItem.findOne({ itemId: i.itemId }).lean();
    total += (it ? (it.sellPrice || 0) : 0) * (i.qty || 0);
  }
  return total;
}

module.exports = {
  THREE,
  load,
  line,
  add,
  remove,
  consumeQty,
  useOnce,
  repair,
  refuel,
  spendFuel,
  wear,
  setEquipped,
  list,
  value,
  isBroken,
  durabilityFor,
  metaFor,
};
