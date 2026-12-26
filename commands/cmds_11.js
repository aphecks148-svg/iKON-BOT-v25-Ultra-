'use strict';

/**
 * MODULE 11 — UNIVERSAL MARKET
 *
 * The single marketplace for iKON-BOT. Consolidates every shop, buy, sell,
 * crate and listing command from across the bot into one !market command.
 *
 * Exports a plain array. No factories, no legacy loader.
 *
 * Shape required for every command:
 * { name, aliases, category, description, usage, cooldown, permission, execute }
 *
 * execute receives: { api, event, args, config, registry, ai, reply, react, userDoc }
 * `reply` and `react` are already bound to the current thread, so a command
 * never calls api.sendMessage directly.
 *
 * Every handler is async and internally wrapped in try/catch so a failure is
 * reported to the user instead of escaping into the engine.
 */

const User = require('../models/User');
const Inventory = require('../models/Inventory');
const MarketItem = require('../models/MarketItem');
const MarketListing = require('../models/MarketListing');
const MarketTransaction = require('../models/MarketTransaction');
const market = require('../models/market');
const Pet = require('../models/Pet');
const mongo = require('../bot/mongo');
const inv = require('../bot/inventoryService');
const { guard } = require('../bot/helpers');

const CASH = 'K-Cash';
const PAGE_SIZE = 8;

const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));

const raritySymbol = (r) => {
  switch (String(r).toLowerCase()) {
    case 'common': return '⚪';
    case 'uncommon': return '🟢';
    case 'rare': return '🔵';
    case 'epic': return '🟣';
    case 'legendary': return '🟠';
    case 'mythic': return '🟡';
    case 'divine': return '🔴';
    default: return '⚪';
  }
};

const categoryLabel = (c) => {
  const labels = {
    weapons: '⚔️ Weapons & Combat',
    vehicles: '🚗 Vehicles & Transport',
    pets: '🐾 Pets & Companions',
    evolution: '💎 Evolution & Special Items',
    crates: '🎁 Crates & Mystery Boxes',
    mining: '⛏️ Mining & Materials',
    farming: '🌾 Farming & Agriculture',
    rpg: '📜 RPG & Hunter Equipment',
    business: '🏢 Business & Property Items',
    collectibles: '🎭 Collectibles & Miscellaneous',
  };
  return labels[c] || c;
};

/** Paginate an array into pages of PAGE_SIZE. */
function paginate(arr, page) {
  const total = Math.ceil(arr.length / PAGE_SIZE) || 1;
  const p = Math.max(1, Math.min(page, total));
  const start = (p - 1) * PAGE_SIZE;
  const slice = arr.slice(start, start + PAGE_SIZE);
  return { slice, page: p, total, start };
}

/** Build a compact item line for catalog listings. */
function itemLine(it) {
  const stock = it.stock == null ? '∞' : it.stock;
  const disc = it.discount && it.discount > 0 ? ` ~${it.discount}%` : '';
  const price = it.effectiveBuyPrice || it.buyPrice;
  return `${raritySymbol(it.rarity)} **${it.emoji} ${it.name}** \`${it.itemId}\` — ${kc(price)}${disc} (stock ${stock})`;
}

/** Build a detailed item info block. */
function infoBlock(it) {
  const lines = [
    `${raritySymbol(it.rarity)} **${it.emoji} ${it.name}**`,
    `🆔 \`${it.itemId}\`  •  ${categoryLabel(it.category)}  •  ${it.rarity}`,
    it.description ? `📝 ${it.description}` : '',
    it.buyPrice > 0 ? `💰 Buy: ${kc(it.effectiveBuyPrice || it.buyPrice)}${it.discount > 0 ? ` (was ${kc(it.buyPrice)})` : ''}` : '',
    it.sellPrice > 0 ? `💸 Sell: ${kc(it.sellPrice)}` : '',
    it.stock != null ? `📦 Stock: ${it.stock}` : '📦 Stock: unlimited',
    it.levelRequired > 1 ? `🔒 Level ${it.levelRequired}+` : '',
    it.tradable ? '🔄 Tradable' : '🔒 Not tradable',
    it.crate ? '🎁 Crate — openable' : '',
    it.evolutionStone ? '💎 Evolution stone' : '',
    it.featured ? '⭐ Featured' : '',
    it.rare ? '💎 Rare/Limited' : '',
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * Resolve an item id or name to a catalog item.
 * Accepts exact itemId, case-insensitive name match, or partial name match.
 */
async function resolveItem(query) {
  if (!query) return null;
  const exact = await MarketItem.findOne({ itemId: query }).lean();
  if (exact) return exact;
  const byName = await MarketItem.findOne({
    name: { $regex: new RegExp(`^${query}$`, 'i') },
  }).lean();
  if (byName) return byName;
  const partial = await MarketItem.findOne({
    name: { $regex: new RegExp(query, 'i') },
    buyPrice: { $gt: 0 },
  }).lean();
  return partial;
}

const commands = [];

// ══════════════════════════════════════════════════════════════════════
// !market — main marketplace (all subcommands handled inline)
// ══════════════════════════════════════════════════════════════════════

commands.push({
  name: 'market',
  aliases: ['mkt', 'marketplace'],
  category: 'market',
  description: '🛒 Universal marketplace — browse, buy, sell, trade every item',
  usage: '!market [browse|categories|search|info|buy|sell|...]',
  hint: 'One market for all of iKON City. `!market browse` to see everything, `!market help` for subcommands.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'market', async () => {
    await react('🛒');
    const sub = (args[0] || '').toLowerCase();

    // ── no subcommand: marketplace overview ──
    if (!sub) {
      const featured = await market.getFeatured({ limit: 6 });
      const categories = await market.getCategories();
      const lines = [
        '🛒 **UNIVERSAL MARKET** — iKON City Bazaar',
        '· · · · · · ·',
        `👤 ${userDoc.name || 'Hunter'} — ${kc(userDoc.coins || 0)}`,
        '',
        '⭐ **Featured**',
        featured.length
          ? featured.map((it) => `  ${raritySymbol(it.rarity)} ${it.emoji} **${it.name}** — ${kc(it.effectiveBuyPrice || it.buyPrice)}`).join('\n')
          : '  No featured items.',
        '',
        '📂 **Categories** (' + categories.length + ')',
        categories.map((c) => `  • ${categoryLabel(c)}`).join('\n'),
        '',
        '📖 Subcommands:',
        '  !market browse [page]   • Browse all items',
        '  !market categories      • List all categories',
        '  !market search <item>   • Search for an item',
        '  !market info <item>     • View item details',
        '  !market buy <item> [qty]• Purchase from market',
        '  !market sell <item> [qty]• Sell to market (buyback)',
        '  !market inventory       • Your market inventory',
        '  !market price <item>    • Check current prices',
        '  !market compare <a> <b> • Compare two items',
        '  !market featured        • Featured products',
        '  !market rare            • Rare & limited items',
        '  !market crates          • Crates & mystery boxes',
        '  !market stones          • Evolution stones',
        '  !market list <item> <qty> <price>  • List item for sale',
        '  !market listings        • Browse player listings',
        '  !market listing <id>    • View a listing',
        '  !market purchase <id>   • Buy a player listing',
        '  !market cancel <id>     • Cancel your listing',
        '  !market mylistings      • Your active listings',
        '  !market history         • Your transaction history',
        '  !market tradehistory    • Recent marketplace trades',
        '  !market leaderboard     • Top marketplace traders',
        '',
        'Owner: !marketadmin <additem|removeitem|edititem|setprice|stock|restock|discount|feature|unfeature|catalog|transactions|settings>',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── browse ──
    if (sub === 'browse' || sub === 'list' || sub === 'all') {
      const page = clamp(args[1]) || 1;
      const category = args[2] || '';
      const items = await market.getCatalog({ category: category || undefined, limit: 500 });
      if (!items.length) {
        await reply('📦 The market catalog is empty.', event.messageID);
        return;
      }
      const { slice, page: p, total } = paginate(items, page);
      const catLabel = category ? ` in ${categoryLabel(category)}` : '';
      const lines = [
        `📦 **MARKET BROWSE**${catLabel} — page ${p}/${total}`,
        '· · · · · · ·',
        ...slice.map((it) => itemLine(it)),
        '',
        `📄 ${items.length} item(s) total • ${kc(userDoc.coins || 0)} in wallet`,
        `💡 Use \`!market info <item>\` for details, \`!market buy <item> [qty]\` to purchase.`,
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── categories ──
    if (sub === 'categories' || sub === 'cats') {
      const categories = await market.getCategories();
      if (!categories.length) {
        await reply('📂 No categories yet.', event.messageID);
        return;
      }
      const lines = [
        '📂 **MARKET CATEGORIES**',
        '· · · · · · ·',
        ...categories.map((c) => `  ${categoryLabel(c)}`),
        '',
        '💡 Use \`!market browse <category>\` to browse a category.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── search ──
    if (sub === 'search' || sub === 'find') {
      const query = args.slice(1).join(' ').trim();
      if (!query) {
        await reply('❌ Usage: `!market search <item>`', event.messageID);
        return;
      }
      const items = await market.searchItems(query, { limit: 30 });
      if (!items.length) {
        await reply(`🔍 No items matching \`${query}\`.`, event.messageID);
        return;
      }
      const lines = [
        `🔍 **SEARCH** — \`${query}\` (${items.length} result${items.length !== 1 ? 's' : ''})`,
        '· · · · · · ·',
        ...items.map((it) => itemLine(it)),
        '',
        '💡 Use \`!market info <item>\` for details.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── info ──
    if (sub === 'info' || sub === 'details' || sub === 'view') {
      const query = args.slice(1).join(' ').trim();
      if (!query) {
        await reply('❌ Usage: `!market info <item>`', event.messageID);
        return;
      }
      const item = await resolveItem(query);
      if (!item) {
        await reply(`❌ No item called \`${query}\` in the market catalog.`, event.messageID);
        return;
      }
      await reply(infoBlock(item), event.messageID);
      return;
    }

    // ── buy ──
    if (sub === 'buy' || sub === 'purchase') {
      const query = args[1];
      if (!query) {
        await reply('❌ Usage: `!market buy <item> [qty]`', event.messageID);
        return;
      }
      const qty = clamp(args[2]) || 1;
      const item = await resolveItem(query);
      if (!item) {
        await reply(`❌ No item called \`${query}\` in the market catalog.`, event.messageID);
        return;
      }

      const result = await market.npcBuy(userDoc.uid, item.itemId, qty, { userDoc });
      if (!result.ok) {
        await reply(result.reason, event.messageID);
        return;
      }

      await reply(
        `✅ **PURCHASED**\n`
        + '· · · · · · ·\n'
        + `${raritySymbol(item.rarity)} ${item.emoji} **${item.name}** x${result.qty}\n`
        + `💰 Cost: ${kc(result.total)}\n`
        + `👛 Wallet: ${kc(result.balance)}\n`
        + '📦 Item added to your inventory.\n',
        event.messageID,
      );
      return;
    }

    // ── sell ──
    if (sub === 'sell') {
      const query = args[1];
      if (!query) {
        await reply('❌ Usage: `!market sell <item> [qty|all]`', event.messageID);
        return;
      }
      const qtyRaw = (args[2] || '').toLowerCase();
      const qty = qtyRaw === 'all' || qtyRaw === 'everything' ? 'all' : (clamp(args[2]) || 1);
      const item = await resolveItem(query);
      if (!item) {
        await reply(`❌ No item called \`${query}\` in the market catalog.`, event.messageID);
        return;
      }

      const result = await market.npcSell(userDoc.uid, item.itemId, qty, { userDoc });
      if (!result.ok) {
        await reply(result.reason, event.messageID);
        return;
      }

      await reply(
        `✅ **SOLD**\n`
        + '· · · · · · ·\n'
        + `${raritySymbol(item.rarity)} ${item.emoji} **${item.name}** x${result.qty}\n`
        + `💸 Payout: ${kc(result.payout)}\n`
        + `👛 Wallet: ${kc(result.balance)}\n`
        + '📖 "Come back tomorrow, prices go up."',
        event.messageID,
      );
      return;
    }

    // ── inventory ──
    if (sub === 'inventory' || sub === 'inv' || sub === 'backpack') {
      const inventory = await Inventory.findOne({ uid: userDoc.uid }).lean();
      const items = (inventory && inventory.items) || [];
      const owned = items.filter((i) => (i.qty || 0) > 0);
      if (!owned.length) {
        await reply(
          '🎒 **BACKPACK — EMPTY**\n'
          + '· · · · · · ·\n'
          + 'Your backpack is empty.\n'
          + `🛒 Load up at the market: \`!market browse\`\n`,
          event.messageID,
        );
        return;
      }
      const lines = [];
      let totalValue = 0;
      for (const i of owned) {
        const it = await MarketItem.findOne({ itemId: i.itemId }).lean();
        const name = it ? it.name : i.itemId;
        const emoji = it ? it.emoji : '📦';
        const sellPrice = it ? it.sellPrice : 0;
        const value = sellPrice * i.qty;
        totalValue += value;
        lines.push(`${emoji} **${name}** x${i.qty} — resale ${kc(value)}`);
      }
      await reply(
        `🎒 ${userDoc.name || 'Hunter'}'S BACKPACK\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n\n`
        + `💎 Resale value: ${kc(totalValue)}\n`
        + `👛 Wallet: ${kc(userDoc.coins || 0)}\n`
        + '💡 Use \`!market sell <item> [qty]\` to sell items.\n',
        event.messageID,
      );
      return;
    }

    // ── price ──
    if (sub === 'price' || sub === 'prices') {
      const query = args.slice(1).join(' ').trim();
      if (query) {
        const item = await resolveItem(query);
        if (!item) {
          await reply(`❌ No item called \`${query}\`.`, event.messageID);
          return;
        }
        const lines = [
          `🏷️ **${item.emoji} ${item.name}** (\`${item.itemId}\`)`,
          `  💰 Buy: ${item.buyPrice > 0 ? kc(item.effectiveBuyPrice || item.buyPrice) : 'not for sale'}`,
          `  💸 Sell: ${item.sellPrice > 0 ? kc(item.sellPrice) : 'cannot sell'}`,
        ];
        await reply(lines.join('\n'), event.messageID);
      } else {
        const items = await market.getCatalog({ limit: 200 });
        const lines = [
          '🏷️ **MARKET PRICES** (top 200)',
          '· · · · · · ·',
          ...items.map((it) => `${raritySymbol(it.rarity)} ${it.emoji} **${it.name}** — buy ${kc(it.effectiveBuyPrice || it.buyPrice)} / sell ${it.sellPrice > 0 ? kc(it.sellPrice) : '—'}`),
        ];
        await reply(lines.join('\n'), event.messageID);
      }
      return;
    }

    // ── compare ──
    if (sub === 'compare' || sub === 'vs') {
      const q1 = args[1];
      const q2 = args[2];
      if (!q1 || !q2) {
        await reply('❌ Usage: `!market compare <item1> <item2>`', event.messageID);
        return;
      }
      const [a, b] = await Promise.all([resolveItem(q1), resolveItem(q2)]);
      if (!a) {
        await reply(`❌ No item called \`${q1}\`.`, event.messageID);
        return;
      }
      if (!b) {
        await reply(`❌ No item called \`${q2}\`.`, event.messageID);
        return;
      }
      await reply(
        `⚖️ **COMPARISON**\n`
        + '· · · · · · ·\n'
        + `${raritySymbol(a.rarity)} **${a.emoji} ${a.name}** (\`${a.itemId}\`)\n`
        + `  💰 Buy: ${kc(a.effectiveBuyPrice || a.buyPrice)}  •  💸 Sell: ${kc(a.sellPrice)}\n`
        + `  📦 Stock: ${a.stock == null ? '∞' : a.stock}  •  ${categoryLabel(a.category)}\n`
        + '\n'
        + `vs\n`
        + '\n'
        + `${raritySymbol(b.rarity)} **${b.emoji} ${b.name}** (\`${b.itemId}\`)\n`
        + `  💰 Buy: ${kc(b.effectiveBuyPrice || b.buyPrice)}  •  💸 Sell: ${kc(b.sellPrice)}\n`
        + `  📦 Stock: ${b.stock == null ? '∞' : b.stock}  •  ${categoryLabel(b.category)}`,
        event.messageID,
      );
      return;
    }

    // ── featured ──
    if (sub === 'featured') {
      const items = await market.getFeatured({ limit: 20 });
      if (!items.length) {
        await reply('⭐ No featured items right now.', event.messageID);
        return;
      }
      const lines = [
        '⭐ **FEATURED PRODUCTS**',
        '· · · · · · ·',
        ...items.map((it) => itemLine(it)),
        '',
        '💡 Use \`!market buy <item>\` to purchase.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── rare ──
    if (sub === 'rare' || sub === 'limited') {
      const items = await market.getRare({ limit: 20 });
      if (!items.length) {
        await reply('💎 No rare items right now.', event.messageID);
        return;
      }
      const lines = [
        '💎 **RARE & LIMITED ITEMS**',
        '· · · · · · ·',
        ...items.map((it) => itemLine(it)),
        '',
        '💡 These items may have limited stock or high demand.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── crates ──
    if (sub === 'crates' || sub === 'boxes') {
      const items = await market.getCrates({ limit: 20 });
      if (!items.length) {
        await reply('🎁 No crates available right now.', event.messageID);
        return;
      }
      const lines = [
        '🎁 **CRATES & MYSTERY BOXES**',
        '· · · · · · ·',
        ...items.map((it) => itemLine(it)),
        '',
        '💡 Buy with \`!market buy <crate> [qty]\`. Open crates with the crate-opening system.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── stones ──
    if (sub === 'stones' || sub === 'evo') {
      const items = await market.getStones({ limit: 30 });
      if (!items.length) {
        await reply('💎 No evolution stones available right now.', event.messageID);
        return;
      }
      const lines = [
        '💎 **EVOLUTION STONES**',
        '· · · · · · ·',
        ...items.map((it) => itemLine(it)),
        '',
        '💡 Purchase stones here, then use evolution commands to evolve your pets.',
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── list ──
    if (sub === 'list') {
      const query = args[1];
      if (!query) {
        await reply('❌ Usage: `!market list <item> [qty] [price]`', event.messageID);
        return;
      }
      const qty = clamp(args[2]) || 1;
      const price = clamp(args[3]);
      if (price <= 0) {
        await reply('❌ Price must be above 0.', event.messageID);
        return;
      }
      const item = await resolveItem(query);
      if (!item) {
        await reply(`❌ No item called \`${query}\` in the market catalog.`, event.messageID);
        return;
      }

      const result = await market.createListing(userDoc.uid, item.itemId, qty, price, { userDoc });
      if (!result.ok) {
        await reply(result.reason, event.messageID);
        return;
      }

      await reply(
        `✅ **LISTED**\n`
        + '· · · · · · ·\n'
        + `${raritySymbol(item.rarity)} ${item.emoji} **${item.name}** x${result.qty}\n`
        + `💰 Price: ${kc(result.price)} each (${kc(result.price * result.qty)} total)\n`
        + `📋 Listing: \`${result.listingId}\`\n`
        + `⏰ Expires: ${new Date(result.expiresAt).toLocaleString()}\n`
        + '📦 Items reserved from your inventory.\n',
        event.messageID,
      );
      return;
    }

    // ── listings ──
    if (sub === 'listings') {
      const page = clamp(args[1]) || 1;
      const itemId = args[2] || '';
      const result = await market.getListings({ itemId: itemId || undefined, page, pageSize: PAGE_SIZE });
      if (!result.listings.length) {
        await reply('📜 No active listings right now.', event.messageID);
        return;
      }
      const lines = [
        `📜 **PLAYER LISTINGS** — page ${result.page}/${result.pages}`,
        '· · · · · · ·',
      ];
      for (const lst of result.listings) {
        const it = await MarketItem.findOne({ itemId: lst.itemId }).lean();
        const name = it ? it.name : lst.itemId;
        const emoji = it ? it.emoji : '📦';
        const sym = it ? raritySymbol(it.rarity) : '⚪';
        lines.push(
          `${sym} ${emoji} **${name}** x${lst.qty} — ${kc(lst.price)} ea (${kc(lst.price * lst.qty)} total)\n` +
          `   \`${lst.listingId}\` • expires ${new Date(lst.expiresAt).toLocaleString()}`,
        );
      }
      lines.push('', `💡 \`!market purchase <id>\` to buy a listing.`);
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── listing ──
    if (sub === 'listing') {
      const lid = args[1];
      if (!lid) {
        await reply('❌ Usage: `!market listing <id>`', event.messageID);
        return;
      }
      const lst = await market.getListing(lid);
      if (!lst) {
        await reply(`❌ Listing \`${lid}\` not found.`, event.messageID);
        return;
      }
      const it = await MarketItem.findOne({ itemId: lst.itemId }).lean();
      const name = it ? it.name : lst.itemId;
      const emoji = it ? it.emoji : '📦';
      const sym = it ? raritySymbol(it.rarity) : '⚪';
      const status = lst.status === 'active' ? '✅ Active' : `⚪ ${lst.status}`;
      await reply(
        `📄 **LISTING \`${lst.listingId}\`**\n`
        + '· · · · · · ·\n'
        + `${sym} ${emoji} **${name}** x${lst.qty}\n`
        + `💰 ${kc(lst.price)} each — ${kc(lst.price * lst.qty)} total\n`
        + `👤 Seller: ${lst.sellerUid}\n`
        + `📊 Status: ${status}\n`
        + `⏰ Expires: ${lst.expiresAt ? new Date(lst.expiresAt).toLocaleString() : 'never'}\n`,
        event.messageID,
      );
      return;
    }

    // ── purchase (player listing) ──
    if (sub === 'purchase' || sub === 'buylisting') {
      const lid = args[1];
      if (!lid) {
        await reply('❌ Usage: `!market purchase <listingId>`', event.messageID);
        return;
      }
      const result = await market.purchaseListing(lid, userDoc.uid, { userDoc });
      if (!result.ok) {
        await reply(result.reason, event.messageID);
        return;
      }

      await reply(
        `✅ **PURCHASED FROM PLAYER**\n`
        + '· · · · · · ·\n'
        + `${raritySymbol(result.item.rarity)} ${result.item.emoji} **${result.item.name}** x${result.qty}\n`
        + `💰 Cost: ${kc(result.total)}\n`
        + `👛 Wallet: ${kc(result.buyerBalance)}\n`
        + `📦 Item added to your inventory.\n`,
        event.messageID,
      );
      return;
    }

    // ── cancel ──
    if (sub === 'cancel' || sub === 'unlist') {
      const lid = args[1];
      if (!lid) {
        await reply('❌ Usage: `!market cancel <listingId>`', event.messageID);
        return;
      }
      const result = await market.cancelListing(lid, userDoc.uid);
      if (!result.ok) {
        await reply(result.reason, event.messageID);
        return;
      }

      const it = await MarketItem.findOne({ itemId: result.listing.itemId }).lean();
      const name = it ? it.name : result.listing.itemId;
      const emoji = it ? it.emoji : '📦';
      await reply(
        `✅ **CANCELLED**\n`
        + '· · · · · · ·\n'
        + `${emoji} **${name}** x${result.listing.qty}\n`
        + '📦 Items returned to your inventory.\n',
        event.messageID,
      );
      return;
    }

    // ── mylistings ──
    if (sub === 'mylistings' || sub === 'mylist') {
      const page = clamp(args[1]) || 1;
      const result = await market.getMyListings(userDoc.uid, { page, pageSize: PAGE_SIZE });
      if (!result.listings.length) {
        await reply('📒 You have no active listings.', event.messageID);
        return;
      }
      const lines = [
        `📒 **MY LISTINGS** — page ${result.page}/${result.pages}`,
        '· · · · · · ·',
      ];
      for (const lst of result.listings) {
        const it = await MarketItem.findOne({ itemId: lst.itemId }).lean();
        const name = it ? it.name : lst.itemId;
        const emoji = it ? it.emoji : '📦';
        const sym = it ? raritySymbol(it.rarity) : '⚪';
        lines.push(
          `${sym} ${emoji} **${name}** x${lst.qty} — ${kc(lst.price)} ea (${kc(lst.price * lst.qty)} total)\n` +
          `   \`${lst.listingId}\` • expires ${new Date(lst.expiresAt).toLocaleString()}`,
        );
      }
      lines.push('', '💡 \`!market cancel <id>\` to remove a listing.');
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── history ──
    if (sub === 'history' || sub === 'tx' || sub === 'transactions') {
      const page = clamp(args[1]) || 1;
      const result = await market.getHistory(userDoc.uid, { page, pageSize: PAGE_SIZE });
      if (!result.txs.length) {
        await reply('🧾 No transaction history yet.', event.messageID);
        return;
      }
      const lines = [
        `🧾 **TRANSACTION HISTORY** — page ${result.page}/${result.pages}`,
        '· · · · · · ·',
      ];
      for (const tx of result.txs) {
        const typeLabel = tx.type === 'npc_buy' ? '🛒 Bought' : tx.type === 'npc_sell' ? '💸 Sold' : '🤝 Player trade';
        const other = tx.type === 'npc_buy' ? 'Market' : tx.type === 'npc_sell' ? 'Market' : `Player ${tx.sellerUid}`;
        lines.push(
          `${typeLabel} ${tx.itemId} x${tx.qty} — ${kc(tx.total)} • ${other}`,
        );
      }
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── tradehistory ──
    if (sub === 'tradehistory' || sub === 'trades') {
      const page = clamp(args[1]) || 1;
      const result = await market.getTradeHistory({ page, pageSize: PAGE_SIZE });
      if (!result.txs.length) {
        await reply('🤝 No recent trades.', event.messageID);
        return;
      }
      const lines = [
        '🤝 **RECENT MARKETPLACE TRADES**',
        '· · · · · · ·',
      ];
      for (const tx of result.txs) {
        lines.push(
          `🛒 ${tx.buyerUid} bought ${tx.itemId} x${tx.qty} for ${kc(tx.total)} from ${tx.sellerUid}`,
        );
      }
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── leaderboard ──
    if (sub === 'leaderboard' || sub === 'top') {
      const top = await market.getLeaderboard({ limit: 10 });
      if (!top.length) {
        await reply('🏆 No marketplace traders yet.', event.messageID);
        return;
      }
      const lines = [
        '🏆 **TOP MARKETPLACE TRADERS**',
        '· · · · · · ·',
      ];
      for (const t of top) {
        lines.push(`  #${top.indexOf(t) + 1} User ${t._id} — ${t.purchases} purchase${t.purchases !== 1 ? 's' : ''}, ${kc(t.spent)} spent`);
      }
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── unknown subcommand ──
    await reply(
      `❌ Unknown market command \`${sub}\`.\n`
      + `🛒 \`!market\` — open the marketplace\n`
      + `📖 \`!market help\` — list all subcommands`,
      event.messageID,
    );
  }),
});

// ══════════════════════════════════════════════════════════════════════
// !marketadmin — owner/admin commands (all subcommands handled inline)
// ══════════════════════════════════════════════════════════════════════

commands.push({
  name: 'marketadmin',
  aliases: ['madmin'],
  category: 'marketadmin',
  description: '👑 Market administration (owner only)',
  usage: '!marketadmin <additem|removeitem|edititem|setprice|stock|restock|discount|feature|unfeature|catalog|transactions|settings>',
  hint: 'Owner-only commands to manage the market catalog, prices, stock, and settings.',
  cooldown: 3,
  permission: 'owner',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'marketadmin', async () => {
    await react('👑');
    const sub = (args[0] || '').toLowerCase();

    // ── no subcommand: show help ──
    if (!sub) {
      await reply(
        '👑 **MARKETADMIN** — owner commands\n'
        + '· · · · · · ·\n'
        + '!marketadmin additem <itemId> <name> <category> <rarity> <buyPrice> [sellPrice]\n'
        + '!marketadmin removeitem <itemId>\n'
        + '!marketadmin edititem <itemId> <field> <value>\n'
        + '!marketadmin setprice <itemId> <buyPrice> [sellPrice]\n'
        + '!marketadmin stock <itemId> <stock>\n'
        + '!marketadmin restock <itemId> <amount>\n'
        + '!marketadmin discount <itemId> <percent>\n'
        + '!marketadmin feature <itemId>\n'
        + '!marketadmin unfeature <itemId>\n'
        + '!marketadmin catalog [page]\n'
        + '!marketadmin transactions [page]\n'
        + '!marketadmin settings',
        event.messageID,
      );
      return;
    }

    // ── additem ──
    if (sub === 'additem') {
      const [itemId, name, category, rarity, buyPrice, sellPrice] = args.slice(1);
      if (!itemId || !name || !category || !rarity || !buyPrice) {
        await reply('❌ Usage: !marketadmin additem <itemId> <name> <category> <rarity> <buyPrice> [sellPrice]', event.messageID);
        return;
      }
      const bp = clamp(buyPrice);
      const sp = sellPrice ? clamp(sellPrice) : 0;
      const item = await market.adminUpsertItem({ itemId, name, category, rarity, buyPrice: bp, sellPrice: sp });
      await reply(
        `✅ **ITEM ADDED**\n`
        + `🆔 ${item.itemId}\n`
        + `📛 ${item.name}\n`
        + `📂 ${item.category}\n`
        + `✨ ${item.rarity}\n`
        + `💰 Buy: ${kc(item.effectiveBuyPrice || item.buyPrice)}\n`
        + `💸 Sell: ${kc(item.sellPrice)}\n`,
        event.messageID,
      );
      return;
    }

    // ── removeitem ──
    if (sub === 'removeitem') {
      const itemId = args[1];
      if (!itemId) {
        await reply('❌ Usage: !marketadmin removeitem <itemId>', event.messageID);
        return;
      }
      const removed = await market.adminRemoveItem(itemId);
      if (!removed) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ Removed \`${itemId}\` from the market catalog.`, event.messageID);
      return;
    }

    // ── edititem ──
    if (sub === 'edititem') {
      const [itemId, field, value] = args.slice(1);
      if (!itemId || !field || value === undefined) {
        await reply('❌ Usage: !marketadmin edititem <itemId> <field> <value>', event.messageID);
        return;
      }
      const allowed = ['name', 'category', 'rarity', 'description', 'emoji', 'tradable', 'equippable', 'consumable', 'crate', 'evolutionStone', 'vehicle', 'weapon', 'pet', 'levelRequired', 'rare', 'featured'];
      if (!allowed.includes(field)) {
        await reply(`❌ Field \`${field}\` is not editable. Allowed: ${allowed.join(', ')}`, event.messageID);
        return;
      }
      const update = { [field]: value, updatedAt: new Date() };
      if (update[field] === 'true') update[field] = true;
      if (update[field] === 'false') update[field] = false;
      const item = await MarketItem.findOneAndUpdate({ itemId }, update, { new: true }).lean();
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ Updated \`${itemId}\`. ${field} = ${value}.`, event.messageID);
      return;
    }

    // ── setprice ──
    if (sub === 'setprice') {
      const [itemId, buyPrice, sellPrice] = args.slice(1);
      if (!itemId || !buyPrice) {
        await reply('❌ Usage: !marketadmin setprice <itemId> <buyPrice> [sellPrice]', event.messageID);
        return;
      }
      const item = await market.adminSetPrice(itemId, clamp(buyPrice), sellPrice ? clamp(sellPrice) : 0);
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(
        `✅ **PRICE SET**\n`
        + `🆔 ${item.itemId}\n`
        + `💰 Buy: ${kc(item.effectiveBuyPrice || item.buyPrice)}\n`
        + `💸 Sell: ${kc(item.sellPrice)}\n`,
        event.messageID,
      );
      return;
    }

    // ── stock ──
    if (sub === 'stock') {
      const [itemId, stock] = args.slice(1);
      if (!itemId || stock === undefined) {
        await reply('❌ Usage: !marketadmin stock <itemId> <stock>', event.messageID);
        return;
      }
      const stk = stock === '-1' ? null : clamp(stock);
      const item = await market.adminSetStock(itemId, stk);
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ Stock for \`${itemId}\` set to ${stk == null ? 'unlimited' : stk}.`, event.messageID);
      return;
    }

    // ── restock ──
    if (sub === 'restock') {
      const [itemId, amount] = args.slice(1);
      if (!itemId || !amount) {
        await reply('❌ Usage: !marketadmin restock <itemId> <amount>', event.messageID);
        return;
      }
      const item = await market.adminRestock(itemId, clamp(amount));
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ Restocked \`${itemId}\`. Stock: ${item.stock == null ? 'unlimited' : item.stock}.`, event.messageID);
      return;
    }

    // ── discount ──
    if (sub === 'discount') {
      const [itemId, discount] = args.slice(1);
      if (!itemId || discount === undefined) {
        await reply('❌ Usage: !marketadmin discount <itemId> <percent>', event.messageID);
        return;
      }
      const item = await market.adminSetDiscount(itemId, clamp(discount));
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(
        `✅ Discount for \`${itemId}\` set to ${item.discount}%. Effective buy: ${kc(item.effectiveBuyPrice || item.buyPrice)}.`,
        event.messageID,
      );
      return;
    }

    // ── feature ──
    if (sub === 'feature') {
      const itemId = args[1];
      if (!itemId) {
        await reply('❌ Usage: !marketadmin feature <itemId>', event.messageID);
        return;
      }
      const item = await market.adminFeature(itemId, true);
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ \`${itemId}\` is now featured.`, event.messageID);
      return;
    }

    // ── unfeature ──
    if (sub === 'unfeature') {
      const itemId = args[1];
      if (!itemId) {
        await reply('❌ Usage: !marketadmin unfeature <itemId>', event.messageID);
        return;
      }
      const item = await market.adminFeature(itemId, false);
      if (!item) {
        await reply(`❌ Item \`${itemId}\` not found.`, event.messageID);
        return;
      }
      await reply(`✅ \`${itemId}\` is no longer featured.`, event.messageID);
      return;
    }

    // ── catalog ──
    if (sub === 'catalog') {
      const page = clamp(args[1]) || 1;
      const items = await market.adminCatalog({ limit: 200, skip: (page - 1) * 200 });
      if (!items.length) {
        await reply('📋 Catalog is empty.', event.messageID);
        return;
      }
      const lines = [
        `📋 **FULL CATALOG** — page ${page}`,
        '· · · · · · ·',
        ...items.map((it) => `${raritySymbol(it.rarity)} \`${it.itemId}\` — ${it.name} (${it.category}, ${it.rarity}) buy ${kc(it.effectiveBuyPrice || it.buyPrice)} sell ${kc(it.sellPrice)} stock ${it.stock == null ? '∞' : it.stock}`),
      ];
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── transactions ──
    if (sub === 'transactions') {
      const page = clamp(args[1]) || 1;
      const result = await market.adminTransactions({ page, pageSize: PAGE_SIZE });
      if (!result.txs.length) {
        await reply('🧾 No transactions yet.', event.messageID);
        return;
      }
      const lines = [
        `🧾 **ALL TRANSACTIONS** — page ${result.page}/${result.pages}`,
        '· · · · · · ·',
      ];
      for (const tx of result.txs) {
        const typeLabel = tx.type === 'npc_buy' ? '🛒 NPC Buy' : tx.type === 'npc_sell' ? '💸 NPC Sell' : '🤝 Player Trade';
        lines.push(`${typeLabel} ${tx.buyerUid} ← ${tx.sellerUid || 'Market'} ${tx.itemId} x${tx.qty} ${kc(tx.total)}`);
      }
      await reply(lines.join('\n'), event.messageID);
      return;
    }

    // ── settings ──
    if (sub === 'settings') {
      const settings = await market.getSettings();
      await reply(
        '⚙️ **MARKET SETTINGS**\n'
        + '· · · · · · ·\n'
        + `💸 Marketplace tax: ${(settings.taxRate * 100).toFixed(0)}%\n`
        + `⏰ Listing expiry: ${settings.listingExpiryHours} hours\n`
        + `📄 Page size: ${settings.pageSize}\n`,
        event.messageID,
      );
      return;
    }

    // ── unknown subcommand ──
    await reply(`❌ Unknown marketadmin command \`${sub}\`.`, event.messageID);
  }),
});

// ══════════════════════════════════════════════════════════════════════
// !inventory — the one general inventory (market category)
// ══════════════════════════════════════════════════════════════════════
//
// Single source of truth for everything a player owns that is not a pet:
// market gear, RPG gear, vehicles, tools, potions, materials, costumes.
// `!inventory pets` lists owned pets from the separate Pet registry. Pet
// records are NOT merged into inventory — only a view over them.
//
// Reusable items (tools/weapons/vehicles/armor) have 3-use durability; the
// first `use`/activity spends one. Consumables use qty only. Fuel (vehicles)
// and durability are independent counters.

const INV_CATEGORIES = {
  weapons: 'Weapons',
  vehicles: 'Vehicles',
  tools: 'Tools',
  potions: 'Potions',
  materials: 'Materials',
  costumes: 'Costumes',
  armor: 'Armor & Shields',
  equipment: 'Equipment',
};

const KIND_LABELS = {
  tool: '🧰 Tool',
  weapon: '⚔️ Weapon',
  vehicle: '🚗 Vehicle',
  potion: '🧪 Potion',
  material: '🧵 Material',
  costume: '👗 Costume',
  armor: '🛡️ Armor',
  consumable: '🍖 Consumable',
  crate: '🎁 Crate',
  evolution: '💎 Evolution Stone',
  other: '📦 Item',
};

/** Human description of one inventory line (with durability/fuel state). */
function describeLine(line) {
  const meta = KIND_LABELS[line.kind] || KIND_LABELS.other;
  const bits = [`x${line.qty || 0}`];
  if (line.durable) {
    bits.push(`dur ${Math.max(0, Math.round(line.durability || 0))}/${line.maxDurability || 3}${line.broken ? ' 💥BROKEN' : ''}`);
  }
  if (line.fuel != null) bits.push(`fuel ${Math.max(0, Math.round(line.fuel))}/${line.maxFuel || 3}`);
  if (line.equipped) bits.push('⭐ equipped');
  return `${meta} ${bits.join(' · ')}`;
}

/** Resolve owned lines against the catalog for display names/emoji. */
async function resolveLines(lines) {
  const ids = [...new Set(lines.map((l) => l.itemId))];
  const catalog = await MarketItem.find({ itemId: { $in: ids } }).lean();
  const byId = new Map(catalog.map((c) => [c.itemId, c]));
  return lines.map((l) => ({ ...l, _catalog: byId.get(l.itemId) || null }));
}
function nameByCatalog(l) { return (l._catalog && l._catalog.name) || l.itemId; }
function itemIconByCatalog(l) { return (l._catalog && l._catalog.emoji) || '📦'; }

commands.push({
  name: 'inventory',
  aliases: ['inv', 'bag', 'backpack', 'inventoryall'],
  category: 'market',
  description: '🎒 Your general inventory — items, vehicles, tools, pets. Use `!inventory <sub>`',
  usage: '!inventory [all|weapons|vehicles|tools|potions|materials|costumes|equipment|pets|details <item>|use <item>|equip <item>|unequip <item>|repair <item>|discard <item> [qty]|sort [category]|capacity]',
  hint: 'One inventory for everything. `!inventory vehicles` shows your cars with fuel/durability. `!inventory pets` shows your pets. Reusable tools/weapons/vehicles have 3 uses; when they reach 0 they break and need repair.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'inventory', async () => {
    await react('🎒');
    const sub = String(args[0] || '').toLowerCase();

    // ── pets: owned pets from the separate Pet registry ──
    if (sub === 'pets' || sub === 'pet') {
      if (!mongo.isReady()) {
        await reply('💾 The pet registry is offline. Try again shortly.', event.messageID);
        return;
      }
      const pets = await Pet.find({ ownerUid: String(userDoc.uid) }).sort({ isDead: 1, basePower: -1 });
      if (!pets.length) {
        await reply(
          '🎒 You own no pets.\n'
          + '· · · · · · ·\n'
          + '🥚 `!petegg` for a mystery egg, or `!adopt starter` for 1,000 K-Cash.\n'
          + '📖 Pet care (feed/heal/battle) still lives under `!pet…`.',
          event.messageID,
        );
        return;
      }
      const lines = pets.map((p) => {
        const mark = p.isDead ? '💀' : (p.equipped ? '🎯' : (p.isSafe ? '🛡️' : '⚠️'));
        const stones = Object.keys(p.stones || {}).reduce((s, k) => s + (clamp(p.stones[k]) || 0), 0);
        const id = String(p._id || '').slice(-6);
        return `${mark} ${p.emoji || '🐉'} **${p.name}** (${p.type || 'pet'}) Lv ${p.level} 🍖${clamp(p.hunger)} 💧${clamp(p.thirst)}${stones ? ` 💎${stones}` : ''} (id:${id})`;
      });
      await reply(
        `🎒 **${userDoc.name || 'Hunter'}'S PETS** · ${num(pets.length)} owned\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n\n`
        + '⚠️ unsafe · 🛡️ safe · 🎯 equipped · 💀 dead\n'
        + '🛠 Care/evolution/feeding: `!pet…` (kept separate from this inventory by design)\n'
        + '🥚 `!petegg` · 🎯 `!petequip` · ❤️ `!petfeed`',
        event.messageID,
      );
      return;
    }

    // ── no/'' subcommand: full list ──
    const filter = sub && !['all', 'pets'].includes(sub) ? sub : 'all';

    // detail / use / equip / unequip / repair / discard need a target item
    const wantsItem = ['details', 'use', 'equip', 'unequip', 'repair', 'discard'].includes(sub);
    if (wantsItem) {
      // `discard <item> [qty]` — pull a trailing integer off as the quantity.
      let target = String(args.slice(1).join(' ') || '').trim();
      let qtyArg = 1;
      if (sub === 'discard') {
        const m = target.match(/^(.*?)\s+(\d+)$/);
        if (m && m[1]) { target = m[1]; qtyArg = parseInt(m[2], 10) || 1; }
      }
      if (!target) {
        await reply(`❌ Usage: \`!inventory ${sub} <item>\``
          + (sub === 'discard' ? ' [qty]' : '')
          + '\n📖 `!inventory all` lists what you own.', event.messageID);
        return;
      }
      const lines = await inv.list(userDoc.uid);
      // resolve by itemId or by catalog name
      let resolved = lines.find((l) => String(l.itemId).toLowerCase() === target.toLowerCase());
      if (!resolved) {
        const q = target.toLowerCase();
        const catalog = await MarketItem.find({}).lean();
        const match = catalog.find((c) => String(c.itemId).toLowerCase() === q
          || String(c.name || '').toLowerCase() === q
          || String(c.name || '').toLowerCase().includes(q));
        if (match) resolved = lines.find((l) => l.itemId === match.itemId);
      }
      if (!resolved) {
        await reply(`❌ You do not own \`${target}\`.`, event.messageID);
        return;
      }

      if (sub === 'details') {
        const cat = await MarketItem.findOne({ itemId: resolved.itemId }).lean();
        await reply(
          `📦 **${resolved.itemId}**\n`
          + '· · · · · · ·\n'
          + `${(cat && cat.emoji) || '📦'} ${cat ? cat.name : resolved.itemId}\n`
          + `qty: x${resolved.qty}\n`
          + describeLine(resolved) + '\n'
          + (cat ? `\ncategory: ${cat.category || '—'}\n${cat.description ? 'desc: ' + cat.description : ''}` : ''),
          event.messageID,
        );
        return;
      }

      if (sub === 'use') {
        if (!resolved.durable) {
          await reply(`🧪 ${resolved.itemId} is a consumable — \`!inventory use\` is for reusable tools. Use it with its command (e.g. \`!heal\`).`, event.messageID);
          return;
        }
        if (resolved.fuel != null) {
          await reply(`🚗 ${resolved.itemId} is a vehicle — fuel/durability are spent by the activity that uses it (\`!gtafuel\` to refuel).`, event.messageID);
          return;
        }
        const r = await inv.useOnce(userDoc.uid, resolved.itemId);
        await reply(r.ok
          ? `✅ Used **${resolved.itemId}**. Durability: ${r.remaining}/3${r.remaining === 0 ? ' — it is now BROKEN. Repair with `!inventory repair <item>`.' : ''}`
          : `❌ ${r.reason}.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'equip' || sub === 'unequip') {
        if (!resolved.durable) {
          await reply(`❌ ${resolved.itemId} is not equippable.`, event.messageID);
          return;
        }
        const r = await inv.setEquipped(userDoc.uid, resolved.itemId, sub === 'equip');
        await reply(r.ok
          ? `${sub === 'equip' ? '⚔️' : '📦'} ${resolved.itemId} ${sub === 'equip' ? 'equipped' : 'unequipped'}.\n📖 Read on: \`!inventory all\`.`
          : `❌ ${r.reason}.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'repair') {
        const r = await inv.repair(userDoc.uid, resolved.itemId);
        await reply(r.ok
          ? `🔧 **${resolved.itemId}** repaired to ${resolved.maxDurability || 3}/3.`
          : `❌ ${r.reason}.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'discard') {
          const removed = await inv.remove(userDoc.uid, resolved.itemId, qtyArg);
          await reply(`🗑️ Discarded ${removed} x **${resolved.itemId}**.`, event.messageID);
          return;
        }
      return;
    }

    // ── sort / capacity ──
    if (sub === 'sort') {
      const cat = String(args[1] || '').toLowerCase();
      const lines = await inv.list(userDoc.uid, cat || 'all');
      const resolved = await resolveLines(lines);
      const header = `🎒 **SORTED${cat ? ' — ' + (INV_CATEGORIES[cat] || cat) : ' (all)'}**\n· · · · · · ·\n`;
      const body = resolved.length
        ? resolved.map((l) => `${itemIconByCatalog(l)} **${nameByCatalog(l)}** — ${describeLine(l)}`).join('\n')
        : 'Nothing here.';
      await reply(header + body + '\n🔧 `!inventory repair <item>` · 🗑️ `!inventory discard <item> [qty]`', event.messageID);
      return;
    }

    if (sub === 'capacity') {
      const lines = await inv.list(userDoc.uid);
      await reply(
        `🎒 **CAPACITY**\n· · · · · · ·\n`
        + `Items: ${num(lines.length)} unique · qty total ${num(lines.reduce((s, i) => s + (i.qty || 0), 0))}\n`
        + `Resale value: ${kc(await inv.value(userDoc.uid))}\n`
        + `👛 Wallet: ${kc(userDoc.coins || 0)}\n`
        + '🐾 `!inventory pets` · 🛒 `!market browse`', event.messageID,
      );
      return;
    }

    // ── category listing ──
    const wanted = filter === 'all' ? 'all' : filter;
    const lines = await inv.list(userDoc.uid, wanted === 'all' ? undefined : wanted);
    if (!lines.length) {
      await reply(
        `🎒 **${INV_CATEGORIES[wanted] || wanted || 'INVENTORY'} — EMPTY**\n`
        + '· · · · · · ·\n'
        + 'Nothing here yet. Buy gear at `!market browse`.\n'
        + '🔧 `!inventory repair <item>` fixes broken tools.',
        event.messageID,
      );
      return;
    }

    // Resolve display names/emoji from the catalog for a nicer list.
    const ids = [...new Set(lines.map((l) => l.itemId))];
    const catalog = await MarketItem.find({ itemId: { $in: ids } }).lean();
    const byId = new Map(catalog.map((c) => [c.itemId, c]));
    const shown = lines.map((l) => {
      const meta = byId.get(l.itemId);
      const icon = (meta && meta.emoji) || '📦';
      const name = (meta && meta.name) || l.itemId;
      return `${icon} **${name}** (\`${l.itemId}\`) — ${describeLine(l)}`;
    });
    await reply(
      `🎒 **${INV_CATEGORIES[wanted] || 'GENERAL INVENTORY'}** · ${userDoc.name || 'Hunter'}\n`
      + '· · · · · · ·\n'
      + `${shown.join('\n')}\n\n`
      + `💎 Resale value: ${kc(await inv.value(userDoc.uid))}\n`
      + '🔧 `!inventory repair <item>` · `!inventory discard <item> [qty]` · `!inventory use <item>`\n'
      + '🐾 `!inventory pets` shows your pets.',
        event.messageID,
      );
  }),
});

module.exports = commands;
