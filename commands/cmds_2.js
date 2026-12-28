'use strict';

const heistPending = new Map();

/**
 * MODULE 2 — ECONOMY & TREASURY (69 commands: 68 economy + 1 fun)
 *
 * iKON-BOT is a Messenger RPG city. Coins are K-Cash, the bank is a secure
 * vault, and every user is a hunter working the streets for Owner Aphecks.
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
const Economy = require('../models/Economy');
const Inventory = require('../models/Inventory');
const Group = require('../models/Group');
const mongo = require('../bot/mongo');
const cache = require('../bot/cache');
const canvasKit = require('../bot/canvas');
const { fmt, savage, parseAmount, guard } = require('../bot/helpers');
const cards = require('../bot/cards');
const userTarget = require('../bot/target');
const { k, ...rarity } = require('../bot/content');
const xp = require('../bot/xp');
const jobs = require('./jobsdata');
const stocks = require('./stocks');

const CASH = 'K-Cash';

// ───────────────────────────────────────────────────────────
// BOOSTED ECONOMY TABLE — every payout is deliberately generous
//
// Authored at 1x, read ECONOMY_SCALE through k() — see bot/content.js.
// The whole economy runs at 1000x the authored numbers (was 10x), so every
// k() price and payout is 100x the old values. That keeps one choke point:
// raising ECONOMY_SCALE scales items, shop prices, missions, claims, interest
// and every hardcoded bonus together, and the maths stays exact for any size
// (10k, 1m, 1b and beyond) because nothing is capped by a magic constant.
// The few places that state a raw number instead of using k() are bumped
// separately below.
// ───────────────────────────────────────────────────────────
const PAYOUT = {
  daily: k(15000),        // 15,000,000 at the 1000x scale (was 150,000)
  hourly: k(3750),        //  3,750,000    (was 37,500)
  weekly: k(100000),      // 100,000,000   (was 1,000,000)
  monthly: k(400000),     // 400,000,000   (was 4,000,000)
  work: [k(750), k(2250)],        // 750,000–2,250,000      (was 750–2,250)
  beg: [k(150), k(1650)],         // 150,000–1,650,000      (was 150–1,650)
  fish: [k(300), k(1500)],        // 300,000–1,500,000      (was 300–1,500)
  hunt: [k(450), k(1950)],        // 450,000–1,950,000      (was 450–1,950)
  mine: [k(300), k(1650)],        // 300,000–1,650,000      (was 300–1,650)
  crime: [k(750), k(6750)],       // 750,000–6,750,000      (was 750–6,750)
  crimeFine: k(1500),             // 1,500,000              (was 1,500)
  heist: [k(75000), k(225000)],     // 75,000,000–225,000,000   (24h crew heist)
  heistLoss: k(45000),             // 45,000,000              (24h crew heist)
  rob: [k(750), k(8250)],         // 750,000–8,250,000      (was 750–8,250; legacy mirror)
  robFine: k(750),                // 750,000                (was 750; legacy mirror)
};

/** Hard missions pay far above the repeatable job table: a long, risky
 * commitment is supposed to be the best way to make a fortune. These are
 * deliberately 10–40x a single job payout so the ladder has a top tier. */
const HARD_MISSION = {
  // id -> [min, max] payout. Authored at 1x and read through k(), so at the
  // 1000x economy scale these land ~10-40x a single job payout, which is what
  // makes a hard mission the top of the earnings ladder without being absurd.
  heist: [k(25000), k(100000)],     // 25,000,000–100,000,000
  bank: [k(30000), k(120000)],      // 30,000,000–120,000,000
  convoy: [k(40000), k(150000)],    // 40,000,000–150,000,000
  dragon: [k(50000), k(200000)],    // 50,000,000–200,000,000
};

/** Investment types — different risk/reward tiers for `!invest`.
 * min/max are raw coin amounts (current economy units), not k()-scaled. */
const INVESTMENT_TYPES = {
  safe: { name: 'Safe Bonds', min: 500000, max: 5000000, hours: 24, loss: 0.0, gainMin: 0.02, gainMax: 0.08, desc: 'Low-risk government bonds. Small but steady return.' },
  balanced: { name: 'Balanced Fund', min: 1000000, max: 20000000, hours: 24, loss: 0.15, gainMin: 0.05, gainMax: 0.18, desc: 'Mix of stocks and bonds. Moderate risk, moderate reward.' },
  aggressive: { name: 'Aggressive Growth', min: 5000000, max: 100000000, hours: 48, loss: 0.35, gainMin: 0.10, gainMax: 0.35, desc: 'High-risk venture plays. Big wins, big losses.' },
};

/** Passive-income cycle boost: businesses, properties and payday pay ×1.5 on
 * top of the 10× scale. Base data lives in ./bizdata.js (shared with the GTA
 * `!business` command, which I cannot edit), so the multiplier is applied at
 * collect time and mirrored in every display line so text matches payout.
 *
 * Every upgrade one can buy raises this further — see UPGRADE_INCOME_MULT.
 * Each purchase is a ×1.10 multiplier, so buying three upgrades in one
 * business or property is 1.331× on top of the base cycle boost and the
 * level growth; that is deliberate, because upgrades are what a player
 * "invests in" and the amount they can collect should go up when they do. */
const INCOME_BOOST = 1.5;
/** Income multiplier from a single upgrade held by a business or property. */
const UPGRADE_INCOME_MULT = 1.10;

/** Vault interest: 3% a day, capped at 3,750,000 K-Cash (was 37,500). */
const INTEREST_RATE = 0.03;
// 100x the old 37,500 cap. A plain number, not k(): it is compared against
// vault * rate where vault is already a balance in the current (1000x) units,
// and the original 37,500 was likewise a plain cap in those units — so it
// moves with the 100x, not with k()'s extra 1000.
const INTEREST_CAP = 3750000;

/**
 * Shop-price scale.
 *
 * The economy reads 1000x through k(), but the black market has to stay
 * buyable: a potion that cost a whole job's shift is not a potion, it is a
 * wall. Shop prices therefore use their own, much smaller scale (100x the
 * authored number) so the cheap tier stays a few hundred thousand and the
 * endgame stays six figures, while payouts, deductions and the high end of
 * the economy run at the full 1000x. This is the one place the two scales
 * deliberately differ, and the reason is fairness — an item you can never
 * afford is not an item.
 */
const SHOP_SCALE = 100;
const sk = (n) => Math.round((Number(n) || 0) * SHOP_SCALE);

/**
 * THE BLACK MARKET — 25 items, cheapest to dearest.
 *
 * `rarity` is a stated property, not a guess from position, so adding rows
 * cannot change what any other row means. `level` is a hard gate: it is what
 * stops a hunter with more money than sense from simply buying the endgame on
 * day one, which is the whole reason the money was scaled 10x.
 */
const SHOP_ITEMS = {
  // ── COMMON ── Lv 1-10: starter combat gear, healing, crafting basics ──
  iron_sword: { emoji: '⚔️', name: 'Iron Sword', rarity: 'common', level: 1, price: sk(500), desc: 'A blade for your first fight. +5% battle win chance when equipped.', use: { rpg: { battleBonus: 0.05 } }, equippable: true },
  leather_armor: { emoji: '🛡️', name: 'Leather Armor', rarity: 'common', level: 3, price: sk(800), desc: 'Soft but serviceable. -10% damage taken when equipped.', use: { rpg: { lossReduction: 0.10 } }, equippable: true },
  healing_potion: { emoji: '🧪', name: 'Healing Potion', rarity: 'common', level: 1, price: sk(300), desc: 'Restores 50 HP in the middle of a dungeon run.', use: { rpg: { heal: 50 }, pets: { heal: 25 } } },
  bandage: { emoji: '𩸽', name: 'Field Bandage', rarity: 'common', level: 1, price: sk(150), desc: 'Stops the bleeding. Eventually.', use: { rpg: { heal: 20 }, pets: { heal: 10 } } },
  iron_ore: { emoji: '⛏️', name: 'Iron Ore', rarity: 'common', level: 5, price: sk(200), desc: 'Raw ore for crafting weapons and armor.', use: { rpg: { craftMaterial: true } } },
  leather_hide: { emoji: '🦯', name: 'Leather Hide', rarity: 'common', level: 5, price: sk(200), desc: 'Tanned hide for crafting light armor.', use: { rpg: { craftMaterial: true } } },

  // ── UNCOMMON ── Lv 15-30: solid mid-tier gear and stronger consumables ──
  steel_sword: { emoji: '⚔️', name: 'Steel Sword', rarity: 'uncommon', level: 15, price: sk(5000), desc: 'Forged in the factory back room. +8% battle win chance when equipped.', use: { rpg: { battleBonus: 0.08 } }, equippable: true, requires: ['iron_sword'] },
  chainmail: { emoji: '🛡️', name: 'Chainmail', rarity: 'uncommon', level: 18, price: sk(7500), desc: 'Interlocked steel links. -15% damage taken when equipped.', use: { rpg: { lossReduction: 0.15 } }, equippable: true, requires: ['leather_armor'] },
  battle_elixir: { emoji: '⚡', name: 'Battle Elixir', rarity: 'uncommon', level: 20, price: sk(4000), desc: 'Sharpens your edge for one fight. +15% damage on your next battle.', use: { rpg: { battleDamage: 0.15 } } },
  greater_healing_potion: { emoji: '🧪', name: 'Greater Healing Potion', rarity: 'uncommon', level: 25, price: sk(6000), desc: 'Restores 100 HP. For hunters who take too many hits.', use: { rpg: { heal: 100 }, pets: { heal: 50 } } },
  steel_ingot: { emoji: '🔩', name: 'Steel Ingot', rarity: 'uncommon', level: 20, price: sk(1000), desc: 'Refined iron for crafting stronger weapons.', use: { rpg: { craftMaterial: true } } },
  reinforced_leather: { emoji: '🦯', name: 'Reinforced Leather', rarity: 'uncommon', level: 22, price: sk(1200), desc: 'Hardened hide for crafting mid-tier armor.', use: { rpg: { craftMaterial: true } } },

  // ── RARE ── Lv 35-50: powerful gear and revival tools ──
  titan_blade: { emoji: '⚔️', name: 'Titan Blade', rarity: 'rare', level: 35, price: sk(25000), desc: 'Heavy and unwieldy, but devastating. +12% battle win chance when equipped.', use: { rpg: { battleBonus: 0.12 } }, equippable: true, requires: ['steel_sword'] },
  dragon_scale_mail: { emoji: '🛡️', name: 'Dragon Scale Mail', rarity: 'rare', level: 40, price: sk(35000), desc: 'Scales from a fallen dragon. -20% damage taken when equipped.', use: { rpg: { lossReduction: 0.20 } }, equippable: true },
  phoenix_down: { emoji: '🐦', name: 'Phoenix Down', rarity: 'rare', level: 45, price: sk(15000), desc: 'Brings a fallen pet back from the brink.', use: { rpg: { revivePet: true }, pets: { revive: true } } },
  dragon_scale: { emoji: '🐉', name: 'Dragon Scale', rarity: 'rare', level: 35, price: sk(3000), desc: 'Imbued with draconic fire. For crafting epic gear.', use: { rpg: { craftMaterial: true } } },
  battle_standard: { emoji: '🏛️', name: 'Battle Standard', rarity: 'rare', level: 30, price: sk(8000), desc: 'Rally your troops. +10% XP gain on your next battle.', use: { rpg: { xpBonus: 0.10 } } },

  // ── EPIC ── Lv 55-75: elite gear and hunter revival ──
  dragon_slayer: { emoji: '⚔️', name: 'Dragon Slayer', rarity: 'epic', level: 55, price: sk(80000), desc: 'Forged to pierce dragonhide. +18% battle win chance when equipped.', use: { rpg: { battleBonus: 0.18 } }, equippable: true },
  ancient_dragon_armor: { emoji: '🛡️', name: 'Ancient Dragon Armor', rarity: 'epic', level: 65, price: sk(120000), desc: 'Armor from an elder dragon. -30% damage taken when equipped.', use: { rpg: { lossReduction: 0.30 } }, equippable: true },
  supreme_elixir: { emoji: '⚡', name: 'Supreme Elixir', rarity: 'epic', level: 70, price: sk(45000), desc: 'Potent beyond measure. +25% damage on your next battle.', use: { rpg: { battleDamage: 0.25 } } },
  ancient_ore: { emoji: '🔺', name: 'Ancient Ore', rarity: 'epic', level: 55, price: sk(7500), desc: 'Ore from the deep mines. For crafting legendary gear.', use: { rpg: { craftMaterial: true } } },
  resurrection_scroll: { emoji: '📜', name: 'Resurrection Scroll', rarity: 'epic', level: 75, price: sk(60000), desc: 'Returns a fallen hunter from the grave.', use: { rpg: { reviveHunter: true } } },

  // ── LEGENDARY ── Lv 80-95: near-mythic weapons and armor ──
  excalibur: { emoji: '⚔️', name: 'Excalibur', rarity: 'legendary', level: 80, price: sk(250000), desc: 'The sword in the stone, pulled free. +25% battle win chance when equipped.', use: { rpg: { battleBonus: 0.25 } }, equippable: true },
  armor_of_kings: { emoji: '🛡️', name: 'Armor of Kings', rarity: 'legendary', level: 90, price: sk(400000), desc: 'Worn by rulers of old. -40% damage taken when equipped.', use: { rpg: { lossReduction: 0.40 } }, equippable: true },
  nectar_of_immortals: { emoji: '🍯', name: 'Nectar of Immortals', rarity: 'legendary', level: 95, price: sk(150000), desc: 'Full restore and revival in one draught.', use: { rpg: { heal: 9999, reviveHunter: true } } },
  star_forged_ingot: { emoji: '🌟', name: 'Star Forged Ingot', rarity: 'legendary', level: 85, price: sk(25000), desc: 'Ingot fallen from the heavens. For crafting divine gear.', use: { rpg: { craftMaterial: true } } },

  // ── DIVINE ── Lv 100: endgame artifacts ──
  aphecks_wrath: { emoji: '⚔️', name: "Apheck's Wrath", rarity: 'divine', level: 100, price: sk(1000000), desc: 'Owner Aphecks\'s personal blade. +35% battle win chance when equipped.', use: { rpg: { battleBonus: 0.35 } }, equippable: true },
  godforge_armor: { emoji: '🛡️', name: 'Godforge Armor', rarity: 'divine', level: 100, price: sk(1500000), desc: 'Forged in the fires of the city itself. -50% damage taken when equipped.', use: { rpg: { lossReduction: 0.50 } }, equippable: true },
  ambrosia: { emoji: '🍇', name: 'Ambrosia', rarity: 'divine', level: 100, price: sk(500000), desc: 'Food of the gods. Full restore and permanent +5 max HP.', use: { rpg: { heal: 9999, maxHpBonus: 5 } } },

  // ── LIFE ── daily refresh items: buy new ones every day ──
  extra_life: { emoji: '❤️', name: 'Extra Life', rarity: 'common', level: 1, price: sk(1000), desc: 'One more chance. Revives you instantly in battle.', use: { rpg: { reviveHunter: true } } },
  life_crystal: { emoji: '💎', name: 'Life Crystal', rarity: 'uncommon', level: 10, price: sk(5000), desc: 'A crystal that holds a spark of life. Grants +1 battle revive.', use: { rpg: { reviveHunter: true, maxHpBonus: 2 } } },
  phoenix_feather: { emoji: '🪶', name: 'Phoenix Feather', rarity: 'rare', level: 30, price: sk(25000), desc: 'Burns bright and restores a fallen hunter. Grants +1 revive + 10% XP.', use: { rpg: { reviveHunter: true, xpBonus: 0.10 } } },
  elixir_of_life: { emoji: '🫧', name: 'Elixir of Life', rarity: 'epic', level: 60, price: sk(100000), desc: 'The ultimate life potion. Full restore, revive, +5 max HP.', use: { rpg: { heal: 9999, reviveHunter: true, maxHpBonus: 5 } } },

  // ── VEHICLES ── getaway cars for heists and races ──
  rustbucket: { emoji: '🚗', name: 'Rustbucket', rarity: 'common', level: 5, price: sk(15000), desc: 'Three getaway cars, one working radio. +5% race win chance.', use: { rpg: { vehicle: true } }, equippable: true },
  muscle_car: { emoji: '🏎️', name: 'Muscle Car', rarity: 'uncommon', level: 25, price: sk(75000), desc: 'V8 roar, bent frame, no reverse gear. +10% race win chance.', use: { rpg: { vehicle: true, battleBonus: 0.05 } }, equippable: true },
  armored_van: { emoji: '🚐', name: 'Armored Van', rarity: 'rare', level: 50, price: sk(250000), desc: 'Bulletproof plating, slow as molasses. -15% damage taken in heists.', use: { rpg: { vehicle: true, lossReduction: 0.15 } }, equippable: true },
  supercar: { emoji: '🏁', name: 'Supercar', rarity: 'epic', level: 75, price: sk(750000), desc: 'Mid-engine, carbon fiber, police scanner jammed. +15% race win chance.', use: { rpg: { vehicle: true, battleBonus: 0.10 } }, equippable: true },
  limo: { emoji: '🚕', name: 'Stretch Limo', rarity: 'legendary', level: 100, price: sk(2000000), desc: 'Owner Aphecks\'s old ride. +20% race win chance, +10% heist payout.', use: { rpg: { vehicle: true, battleBonus: 0.15, xpBonus: 0.10 } }, equippable: true },

  // ── WEAPONS ── hunter gear for the streets ──
  combat_knife: { emoji: '🔪', name: 'Combat Knife', rarity: 'common', level: 1, price: sk(300), desc: 'Quiet, cheap, and always sharp. +2% battle win chance.', use: { rpg: { battleBonus: 0.02 } }, equippable: true },
  baseball_bat: { emoji: '⚾', name: 'Baseball Bat', rarity: 'common', level: 5, price: sk(800), desc: 'Aluminum, dented, and angry. +4% battle win chance.', use: { rpg: { battleBonus: 0.04 } }, equippable: true },
  crowbar: { emoji: '🦈', name: 'Crowbar', rarity: 'uncommon', level: 15, price: sk(4000), desc: 'Opens doors and heads equally well. +6% battle win chance.', use: { rpg: { battleBonus: 0.06 } }, equippable: true },
  hunting_rifle: { emoji: '🔫', name: 'Hunting Rifle', rarity: 'rare', level: 40, price: sk(30000), desc: 'Scope sight, hard kick, one clean shot. +10% battle win chance.', use: { rpg: { battleBonus: 0.10 } }, equippable: true },
  assault_rifle: { emoji: '💥', name: 'Assault Rifle', rarity: 'epic', level: 65, price: sk(120000), desc: 'Full-auto street sweeper. +15% battle win chance.', use: { rpg: { battleBonus: 0.15 } }, equippable: true },
  railgun: { emoji: '⚡', name: 'Railgun', rarity: 'legendary', level: 90, price: sk(500000), desc: 'Fires a slug at Mach 7. +25% battle win chance.', use: { rpg: { battleBonus: 0.25 } }, equippable: true },
};

// ───────────────────────────────────────────────────────────
// helpers
// ───────────────────────────────────────────────────────────

/** Send an attractive card with a text fallback. Uses textCard with per-command
 *  accent colors so each economy action looks distinct in a busy chat. */
async function sendCard(reply, event, api, userDoc, { title, emoji = '', body = '', footer = '', accent = canvasKit.theme.gold }) {
  try {
    const card = await cards.textCard({
      title, emoji, subtitle: '', body, footer,
      user: userDoc, api, accent,
    });
    if (card) {
      await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
      return;
    }
  } catch { /* fall through to text */ }
  // Text fallback — keep the same info without the image.
  const lines = [title, '', body, '', footer].filter(Boolean);
  await reply(lines.join('\n'), event.messageID);
}

/** Inclusive random integer. */
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

/** Small story line to keep replies feeling like a city, not a spreadsheet. */
const story = () => pick([
  'The neon signs flicker over the wet street.',
  'Somewhere a factory siren goes unanswered.',
  'A stray cat knocks over a bucket of coins.',
  'Owner Aphecks watches from the balcony, nodding once.',
  'The Klerk office is already three phones deep.',
  'Rain taps the awning of the pawn shop.',
  'Somewhere, a vault door slams.',
]);

// Stock market (tickers, hourly prices, listings, portfolio formatting)
// lives in ./stocks so `!stock` and the `!stock*` display commands share one
// market instead of showing different tickers.

async function stockBuy(userDoc, ticker, qty, reply, messageID) {
  if (!ticker || qty < 1) {
    await reply('❌ Usage: `!stock buy <ticker> <qty>`', messageID);
    return;
  }
  const price = stocks.currentStockPrice(ticker);
  if (!price) {
    await reply(`❌ Unknown ticker \`${ticker}\`. Use \`!stock list\`.`, messageID);
    return;
  }
  const cost = price * qty;
  if ((userDoc.coins || 0) < cost) {
    await reply(`❌ Buying ${qty} × ${ticker} costs ${kc(cost)}. You have ${kc(userDoc.coins)}.`, messageID);
    return;
  }
  await debit(userDoc, cost, 'stock:buy', { ticker, qty, price });
  const portfolio = userDoc.stocks || [];
  const existing = portfolio.find((s) => s.ticker === ticker);
  if (existing) {
    const totalQty = existing.qty + qty;
    existing.avgPrice = Math.round(((existing.avgPrice * existing.qty) + (price * qty)) / totalQty);
    existing.qty = totalQty;
  } else {
    portfolio.push({ ticker, qty, avgPrice: price, boughtAt: new Date() });
  }
  userDoc.stocks = portfolio;
  await save(userDoc);
  await reply(
    `📈 **BOUGHT** ${qty} × ${ticker} @ ${kc(price)}\n`
    + `💸 Cost: ${kc(cost)}\n`
    + `👛 Wallet: ${kc(userDoc.coins)}\n`
    + `📖 ${story()}`,
    messageID,
  );
}

async function stockSell(userDoc, ticker, qty, reply, messageID) {
  if (!ticker || qty < 1) {
    await reply('❌ Usage: `!stock sell <ticker> <qty>`', messageID);
    return;
  }
  const portfolio = userDoc.stocks || [];
  const existing = portfolio.find((s) => s.ticker === ticker);
  if (!existing || existing.qty < qty) {
    await reply(`❌ You don't own ${qty} × ${ticker} (you hold ${existing ? existing.qty : 0}).`, messageID);
    return;
  }
  const price = stocks.currentStockPrice(ticker);
  const proceeds = price * qty;
  await credit(userDoc, proceeds, 'stock:sell', { ticker, qty, price });
  existing.qty -= qty;
  if (existing.qty <= 0) {
    userDoc.stocks = portfolio.filter((s) => s.ticker !== ticker);
  } else {
    userDoc.stocks = portfolio;
  }
  await save(userDoc);
  await reply(
    `📉 **SOLD** ${qty} × ${ticker} @ ${kc(price)}\n`
    + `💰 Proceeds: ${kc(proceeds)}\n`
    + `👛 Wallet: ${kc(userDoc.coins)}\n`
    + `📖 ${story()}`,
    messageID,
  );
}

function stockPortfolio(reply, userDoc, messageID) {
  reply(stocks.formatPortfolio(userDoc), messageID);
}

/** Persist a profile, tolerating the in-memory (DB offline) profile. */
async function save(userDoc) {
  if (!userDoc || userDoc.transient) return;
  try {
    await userDoc.save();
  } catch { /* the ledger entry below still records what happened */ }
}

/** Append one line to the audit ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await Economy.create({ uid, action, amount, balanceAfter, metadata });
  } catch { /* auditing is best effort */ }
}

/** Add coins to a wallet and record it. */
async function credit(userDoc, amount, action, metadata) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Take coins from a wallet and record it. */
async function debit(userDoc, amount, action, metadata) {
  userDoc.coins = clamp((userDoc.coins || 0) - amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, -amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Wager coins: deducts the bet, returns {ok, reason}. */
async function wager(userDoc, amount, action) {
  amount = clamp(amount);
  if ((userDoc.coins || 0) < amount) {
    return { ok: false, reason: `💸 You need ${kc(amount)} and have ${kc(userDoc.coins)}.` };
  }
  userDoc.coins = clamp((userDoc.coins || 0) - amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, -amount, userDoc.coins, { bet: amount });
  return { ok: true };
}

/** Pay a winner. Returns the new wallet. */
async function payout(userDoc, amount, action, metadata = {}) {
  userDoc.coins = clamp((userDoc.coins || 0) + amount);
  await save(userDoc);
  await ledger(userDoc.uid, action, amount, userDoc.coins, metadata);
  return userDoc.coins;
}

/** Record a loss. The coins were already taken by wager(). */
async function recordLoss(userDoc, action, amount = 0) {
  await save(userDoc);
  await ledger(userDoc.uid, action, 0, userDoc.coins, { lost: true, amount });
}

/** Milliseconds until a claim timer frees up (0 when ready). */
function claimLeft(userDoc, field, periodMs) {
  const last = userDoc.timers && userDoc.timers[field] ? new Date(userDoc.timers[field]).getTime() : 0;
  if (!last) return 0;
  return Math.max(0, last + periodMs - Date.now());
}

/** Build a claim command (daily / hourly / weekly / monthly share one shape). */
/** Parse a positive integer amount from args, with a fallback default. */
function amountArg(args, fallback) {
  const raw = (args[0] || '').replace(/[,k]/gi, (m) => (m.toLowerCase() === 'k' ? '000' : ''));
  const v = Number.parseInt(raw, 10);
  if (Number.isFinite(v) && v > 0) return v;
  return fallback;
}

/** Resolve a tag, a typed name, or a bare id to a User document.
 *
 * The thread knows who is actually in this chat and what they are really
 * called, which is why this lives in bot/target.js: it is the only place that
 * can turn "@Alice" into a uid. See that file for the whole order of attempts.
 */
async function resolveTarget(ref, event, api) {
  return userTarget.userDoc(ref, event, api);
}

/** Load (or create in memory) an inventory document. */
async function getInv(uid) {
  if (!mongo.isReady()) {
    return { uid, items: [], transient: true, save: async () => {}, };
  }
  try {
    let inv = await Inventory.findOne({ uid });
    if (!inv) inv = await Inventory.create({ uid, items: [] });
    return inv;
  } catch {
    return { uid, items: [], transient: true, save: async () => {} };
  }
}

/** Everything a player owns is worth per cycle, whatever the timers say. */
async function bizIncomeOfAll(userDoc) {
  const b = initBiz(userDoc);
  return b.owned.reduce((sum, biz) => {
    const data = BUSINESSES[biz.id];
    return sum + (data ? bizIncomeOf(biz, data.income) : 0);
  }, 0);
}

async function propIncomeOfAll(userDoc) {
  const p = initProp(userDoc);
  return p.owned.reduce((sum, prop) => {
    const data = PROPERTIES[prop.id];
    return sum + (data ? bizIncomeOf(prop, data.income) : 0);
  }, 0);
}

/* Add qty of an item, merging into an existing stack. */
async function addItem(inv, itemId, qty) {
  const stack = inv.items.find((i) => i.itemId === itemId);
  const item = SHOP_ITEMS[itemId];
  const durable = Boolean(item && item.equippable);
  if (stack) {
    stack.qty += qty;
    if (durable && !stack.durable) {
      stack.durable = true;
      stack.maxDurability = 3;
      stack.durability = 3;
      stack.broken = false;
    }
  } else {
    const entry = { itemId, qty };
    if (durable) {
      entry.durable = true;
      entry.maxDurability = 3;
      entry.durability = 3;
      entry.broken = false;
    }
    inv.items.push(entry);
  }
  await inv.save();
}
/** Remove up to `qty` of an item. @returns {number} how many were removed */
async function removeItem(inv, itemId, qty) {
  const stack = inv.items.find((i) => i.itemId === itemId);
  if (!stack) return 0;
  const taken = Math.min(stack.qty, qty);
  stack.qty -= taken;
  if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
  await inv.save();
  return taken;
}

/** Total resale value of an inventory. The market pays 50%. */
function invValue(inv) {
  return (inv.items || []).reduce((sum, i) => {
    const item = SHOP_ITEMS[i.itemId];
    return sum + (item ? item.price * i.qty : 0);
  }, 0);
}

/** Owner command: pull a target out of a tag / id / name. */
async function targetOr(reply, messageID, ref, event, label, api) {
  if (!ref) {
    await reply(`❌ Usage: \`!${label} <user> [amount]\` — tag a hunter or use their ID.`, messageID);
    return null;
  }
  const target = await resolveTarget(ref, event, api);
  if (!target) {
    await reply(`❌ No hunter found for \`${ref}\`.`, messageID);
    return null;
  }
  return target;
}

// ───────────────────────────────────────────────────────────
// LOTTERY & CRATES
// ───────────────────────────────────────────────────────────

/** One lottery ticket, in the scaled economy. */
const LOTTERY_PRICE = k(50); // 500 K-Cash
/** A draw an hour, settled when someone next looks. */
const LOTTERY_PERIOD_MS = 60 * 60 * 1000;
/** A full board ends the draw early, so a busy chat is not left waiting on the clock. */
const LOTTERY_MAX_TICKETS = 200;
/** At most ten tickets in one buy, so a typo cannot empty a wallet. */
const LOTTERY_MAX_BUY = 10;

/**
 * Settle a lottery draw immediately.
 *
 * Every buy or check triggers an instant draw — no waiting for an hour.
 * The winner is drawn weighted by ticket count — more tickets, more chances —
 * and takes the whole pot. The board is then reset for the next round.
 *
 * @returns {Promise<{pot:number, winUid:string, winName:string, full:boolean}|null>}
 */
async function settleLottery(group) {
  const lot = group.lottery;
  if (!lot) return null;

  const tickets = lot.tickets || [];
  const total = tickets.reduce((s, t) => s + (t.count || 0), 0);
  const full = total >= LOTTERY_MAX_TICKETS;
  if (!total) return null;

  const pot = clamp(lot.pot);
  group.lottery.tickets = [];
  group.lottery.pot = 0;
  group.lottery.lastDrawAt = new Date();
  group.lottery.endsAt = new Date(Date.now() + LOTTERY_PERIOD_MS);

  // Weighted draw: every ticket is one entry.
  let roll = rand(1, total);
  let winner = tickets[0];
  for (const t of tickets) {
    roll -= (t.count || 0);
    if (roll <= 0) { winner = t; break; }
  }
  const winUid = String(winner.uid || '');
  const winName = winner.name || 'someone';
  group.lottery.lastWinner = { uid: winUid, name: winName, amount: pot };
  if (!group.lottery.history) group.lottery.history = [];
  group.lottery.history.push({ uid: winUid, name: winName, amount: pot, at: new Date() });
  if (group.lottery.history.length > 5) group.lottery.history = group.lottery.history.slice(-5);
  group.lottery.jackpot = 0;
  await save(group);

  if (pot > 0 && winUid) {
    try {
      const userDoc = await User.findOne({ uid: winUid });
      if (userDoc) {
        await credit(userDoc, pot, 'lottery_win', { pot });
      }
    } catch { /* crediting is best effort; the draw result still stands */ }
  }

  return { pot, winUid, winName, full };
}

/** Roll a rarity out of a weighted crate table. */
function rollRarity(table) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let roll = rand(1, total);
  for (const [key, w] of table) {
    roll -= w;
    if (roll <= 0) return key;
  }
  return table[table.length - 1][0];
}

/** The black-market crates. Each opens into a real shop item. */
const CRATES = {
  basic: {
    emoji: '🟫', name: 'Basic Crate', price: k(150),
    desc: 'Mostly common, with a rare treat inside.',
    table: [['common', 62], ['uncommon', 28], ['rare', 10]],
  },
  rare: {
    emoji: '🟦', name: 'Rare Crate', price: k(500),
    desc: 'A fair shot at Epic, a slim one at Legendary.',
    table: [['uncommon', 24], ['rare', 38], ['epic', 28], ['legendary', 10]],
  },
  epic: {
    emoji: '🟪', name: 'Epic Crate', price: k(1500),
    desc: 'Legendary is within reach, and Mythic glints.',
    table: [['rare', 26], ['epic', 40], ['legendary', 26], ['mythic', 8]],
  },
};

// ─────────────────────────────────────────────────────────
// BUSINESSES — passive income properties you can buy and upgrade
// ─────────────────────────────────────────────────────────
// Shared business catalogue (commands/bizdata.js) — used by both the GTA
// `!business` command and these `!biz*` commands so one data store drives both.

const {
  BUSINESSES, BIZ_UPGRADES, PROPERTIES,
  bizIncomeOf, currentIncome, initBiz, findBiz, initProp, findProp,
  paydayClaimedToday, planUpgrade, applyUpgrade, collectOwned,
  findCatalogBiz, findCatalogProp,
  meetsRequirements,
} = require('./bizcommon');

/** Collect income from all ready businesses. Returns total collected. */
async function collectBiz(userDoc) {
  if (paydayClaimedToday(userDoc)) return 0;
  const r = await collectOwned(userDoc, initBiz(userDoc).owned, { save, ledger, clamp }, {
    perHour: (d) => d.cycleHours,
    source: 'businesses',
    ledgerAction: 'biz_income',
  });
  return r.total;
}

/** Collect income from all ready properties. Returns total collected. */
async function collectProp(userDoc) {
  if (paydayClaimedToday(userDoc)) return 0;
  const r = await collectOwned(userDoc, initProp(userDoc).owned, { save, ledger, clamp }, {
    perHour: () => 24,
    source: 'properties',
    ledgerAction: 'prop_income',
  });
  return r.total;
}

/** Accrue daily interest on an active loan. */
module.exports = [
  // ─────────────────────────────────────────────────────────
  // 1
  // ─────────────────────────────────────────────────────────
  {
    name: 'balance',
    aliases: ['bal', 'money'],
    category: 'economy',
    description: '💳 Wallet, vault, and hunter tier — your net worth at a glance.',
    usage: '!balance',
    hint: 'Pocket cash vs. vault cash: only the vault is safe from robbers, and it earns !interest every day. `!bank` shows the vault alone; `!networth` folds in gear, businesses and properties.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ api, userDoc, reply, react, event }) => guard(reply, event.messageID, 'balance', async () => {
      await react('💳');
      const coins = userDoc.coins || 0;
      const bank = userDoc.bank || 0;
      const tier = coins + bank >= 1000000000 ? 'LEGEND'
        : coins + bank >= 250000000 ? 'TYCOON'
          : coins + bank >= 50000000 ? 'ELITE' : 'STREET';

      // Fetch real Facebook profile picture and name
      const profile = require('../bot/profile');
      const fbPic = await profile.picture(userDoc.uid, api);
      const fbName = await cards.realName({ uid: userDoc.uid, name: userDoc.name }, api);

      const bankPng = await cards.bankCard({
          name: fbName || userDoc.name || 'Hunter',
          uid: userDoc.uid,
          pic: fbPic,
          wallet: coins.toLocaleString(),
          vault: bank.toLocaleString(),
          networth: (coins + bank).toLocaleString(),
          tier,
          level: userDoc.level || 1,
          interest: Math.round(bank * INTEREST_RATE),
          joined: userDoc.createdAt ? new Date(userDoc.createdAt).toLocaleDateString() : '—',
          story: story(),
          api,
        });
      if (bankPng) {
        await reply({ attachment: { type: 'image', data: { url: bankPng } } }, event.messageID);
      } else {
        const tierDesc = {
          'STREET': 'Just starting out. Keep grinding.',
          'ELITE': 'Building serious wealth.',
          'TYCOON': 'Major player in iKON City.',
          'LEGEND': 'City elite — feared and respected.',
        }[tier] || 'Keep grinding.';
        await reply(
          `💳 **${fbName || userDoc.name || 'Hunter'}** — ${tier}\n`
          + '· · · · · · ·\n'
          + `💵 Wallet: ${kc(coins)}\n`
          + `🏦 Vault: ${kc(bank)}\n`
          + `💎 Net Worth: ${kc(coins + bank)}\n`
          + `⭐ Level: ${userDoc.level || 1}\n`
          + `💰 Interest/Day @${(INTEREST_RATE * 100).toFixed(0)}%: ${kc(Math.round(bank * INTEREST_RATE))}\n`
          + `💬 ${tierDesc}\n`
          + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 5 — CLAIM: daily, hourly, weekly, monthly share one shape.
  //     Merged four near-identical claim() factory calls into
  //     one command with subcommands: !claim <daily|hourly|weekly|monthly>
  // ─────────────────────────────────────────────────────────
  {
    name: 'claim',
    aliases: [],
    category: 'economy',
    description: '🎁 Four claim clocks — daily, hourly, weekly and monthly — free K-Cash on a timer.',
    usage: '!claim <daily|hourly|weekly|monthly>',
    hint: '`!claim daily` is the big one; `!claim hourly` is the one you will actually remember. Claim, then !work a shift, then !buy something at !shop — and !deposit the rest so !interest can grow it. `!claim status` shows all four clocks.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'claim', async () => {
      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'status') {
        const tiers = { daily: 86400000, hourly: 3600000, weekly: 604800000, monthly: 2592000000 };
        const lines = Object.entries(tiers).map(([k, ms]) => {
          const left = claimLeft(userDoc, k, ms);
          return left > 0 ? `⏳ ${k}: ${fmt.dur(Math.ceil(left / 1000))}` : `✅ ${k}: ready`;
        });
        await reply(`🎁 **CLAIM STATUS**
· · · · · · ·
${lines.join('\n')}`, event.messageID);
        return;
      }
      const tiers = {
        daily: { amount: PAYOUT.daily, periodMs: 86400000, icon: '🎁', label: 'daily blessing', accent: '#ffd700' },
        hourly: { amount: PAYOUT.hourly, periodMs: 3600000, icon: '⏰', label: 'hourly paycheck', accent: '#4dff4d' },
        weekly: { amount: PAYOUT.weekly, periodMs: 604800000, icon: '📅', label: 'weekly salary', accent: '#ff4d8c' },
        monthly: { amount: PAYOUT.monthly, periodMs: 2592000000, icon: '🗓️', label: 'monthly empire reward', accent: '#ff9900' },
      };
      const t = tiers[sub];
      if (!t) {
        await reply(
          `🎁 **CLAIM A REWARD**\n`
          + '· · · · · · ·\n'
          + `Usage: \`!claim <daily|hourly|weekly|monthly>\`\n`
          + `• daily — ${kc(PAYOUT.daily)} every 24h\n`
          + `• hourly — ${kc(PAYOUT.hourly)} every hour\n`
          + `• weekly — ${kc(PAYOUT.weekly)} every week\n`
          + `• monthly — ${kc(PAYOUT.monthly)} every month\n`
          + `${savage()}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      await react(t.icon);

      const left = claimLeft(userDoc, sub, t.periodMs);
      if (left > 0) {
        await reply(
          `⏳ Slow down, hunter. ${savage()}\n`
          + `Your next ${sub} ${t.label} unlocks in ${fmt.dur(Math.ceil(left / 1000))}.\n`
          + `${t.icon} ${kc(t.amount)} is waiting. ${story()}`,
          event.messageID,
        );
        return;
      }

      if (!userDoc.timers) userDoc.timers = {};
      userDoc.timers[sub] = new Date();
      await credit(userDoc, t.amount, sub);

      await reply(
        `${t.icon} ${sub.toUpperCase()} CLAIMED!\n`
        + '· · · · · · ·\n'
        + `💰 +${kc(t.amount)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🔐 Vault: ${kc(userDoc.bank)}\n`
        + `💎 Total: ${kc((userDoc.coins || 0) + (userDoc.bank || 0))}\n`
        + `${t.label} · ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 6
  // ─────────────────────────────────────────────────────────
  {
    name: 'work',    aliases: ['job'],
    category: 'business',
    description: '💼 Clock into a shift — six jobs, six hunter contracts, one paycheck at a time.',
    usage: '!work [list|stats|contracts|contract <id>|<job>]',
    hint: '`!work list` shows the jobs board (miner, fisher, hunter, farmer, hacker, trader); `!work contracts` shows one-time hunter contracts. `!work contract <id>` accepts and pays one contract per hour. Farm first with !farm to keep energy up, then !deposit your pay and !buy gear at !shop.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'work', async () => {
      await react('💼');
      const sub = String((args && args[0]) || '').toLowerCase();
      const JOBS = jobs.JOBS;
      const CONTRACTS = jobs.CONTRACTS;
      jobs.ensureWorkState(userDoc);
      const stats = userDoc.rpg.stats.work;

      if (sub === 'contracts') {
        const lines = CONTRACTS.map((c) => (
          `${c.id} — ${c.title}\n`
          + `  ${kc(c.pay[0])}–${kc(c.pay[1])} · ${c.xp} XP · Lv ${c.minLevel}+\n`
          + `  ${c.desc}`
        ));
        const done = (userDoc.rpg.completedContracts || []).length;
        await reply(
          '📜 **HUNTER CONTRACTS**\n'
          + '· · · · · · ·\n'
          + `${lines.join('\n\n')}\n`
          + `· · · · · · ·\n`
          + `✅ Completed: ${done}\n`
          + `📖 One contract per hour per hunter. \`!work contract <id>\` accepts and pays it.`,
          event.messageID,
        );
        return;
      }

      if (sub === 'contract') {
        const id = String((args || [])[1] || '').toLowerCase();
        const c = CONTRACTS.find((x) => x.id === id);
        if (!c) {
          await reply(`❌ Unknown contract \`${id}\`. \`!work contracts\` lists the board.`, event.messageID);
          return;
        }
        const completed = userDoc.rpg.completedContracts || [];
        if (completed.includes(id)) {
          await reply(`✅ You already completed \`${c.title}\`.`, event.messageID);
          return;
        }
        if ((userDoc.level || 1) < c.minLevel) {
          await reply(`🔒 ${c.title} needs Level ${c.minLevel}. You are Level ${userDoc.level || 1}.`, event.messageID);
          return;
        }
        const last = userDoc.rpg.lastContractAt ? new Date(userDoc.rpg.lastContractAt).getTime() : 0;
        const wait = 3600 * 1000 - (Date.now() - last);
        if (wait > 0) {
          await reply(`⏳ One contract at a time. Come back in ${fmt.dur(Math.ceil(wait / 1000))}.`, event.messageID);
          return;
        }

        const pay = rand(c.pay[0], c.pay[1]);
        userDoc.rpg.completedContracts = [...completed, id];
        userDoc.rpg.contracts = (userDoc.rpg.contracts || 0) + 1;
        userDoc.rpg.stats.contracts = (userDoc.rpg.stats.contracts || 0) + 1;
        userDoc.rpg.lastContractAt = new Date();
        await credit(userDoc, pay, 'work:contract', { contract: id, title: c.title });
        const { levels, newTitles } = await xp.grantXp(userDoc, c.xp);
        await save(userDoc);

        await reply(
          `📜 **CONTRACT COMPLETE — ${c.title}**\n`
          + '· · · · · · ·\n'
          + `🎯 ${c.desc}\n`
          + `💰 +${kc(pay)}\n`
          + `⭐ XP: +${c.xp} → Level ${userDoc.level}${newTitles.length ? `\n🏷️ New title${newTitles.length > 1 ? 's' : ''}: ${newTitles.join(', ')}` : ''}\n`
          + `\n👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'list') {
        const lines = Object.entries(JOBS).map(([k, j]) => {
          const pay = j.stake ? '10% wallet stake · 50/50' : `${kc(j.pay[0])}–${kc(j.pay[1])} per shift`;
          return `${j.emoji} **${k}** — ${pay} · ${j.xp} XP · ${j.desc}`;
        });
        await reply('💼 **JOBS BOARD**\n· · · · · · ·\n' + lines.join('\n') + '\n\n📖 `!work <job>` to clock in. Shifts cooldown 5 minutes.', event.messageID);
        return;
      }
      if (sub === 'stats') {
        const byJob = Object.entries(stats.byJob || {}).map(([k, v]) => `  ${JOBS[k] ? JOBS[k].emoji : '💼'} ${k}: ${v} shifts`).join('\n');
        const current = userDoc.rpg.job ? userDoc.rpg.job.job : 'none';
        await reply('💼 **CAREER STATS**\n· · · · · · ·\n' + `Current job: ${current}\nShifts: ${stats.total}\nEarned (net): ${kc(stats.earned)}\nContracts: ${userDoc.rpg.contracts || 0}\n${byJob || '  (none yet)'}`, event.messageID);
        return;
      }

      const jobKey = sub && JOBS[sub] ? sub : (userDoc.rpg.job ? userDoc.rpg.job.job : 'miner');
      if (sub && !JOBS[sub]) {
        await reply(`❌ Unknown job \`${sub}\`. \`!work list\` shows the board.`, event.messageID);
        return;
      }

      const wait = jobs.shiftWaitMs(userDoc);
      if (wait > 0) {
        await reply(`⏳ Shift cooldown. Come back in ${Math.ceil(wait / 1000)}s.`, event.messageID);
        return;
      }

      const current = userDoc.rpg.job;
      if (current && current.job !== jobKey) {
        await reply(
          `❌ You are employed as \`${current.job}\`. Quit with \`!jobquit\` (or work \`!work ${current.job}\`) before switching to \`${jobKey}\`.`,
          event.messageID,
        );
        return;
      }
      if (!current) userDoc.rpg.job = { job: jobKey, startedAt: new Date() };

      const result = jobs.rollShift(jobKey, userDoc.coins);
      if (!result.ok) {
        if (result.error === 'insufficient') {
          await reply(
            `📈 Need at least ${kc(result.needCoins)} K-Cash to trade (your 10% stake must be ${kc(jobs.MIN_TRADE_STAKE)}). \`!work miner\` first.`,
            event.messageID,
          );
        } else {
          await reply('❌ Unknown job. `!work list` shows the board.', event.messageID);
        }
        return;
      }

      const rec = await jobs.recordShift(userDoc, result, {
        credit, debit, grantXp: xp.grantXp, save,
      });
      if (!rec.ok) {
        await reply('❌ You are not employed for that job. Use `!work <job>` or `!jobaccept <job>`.', event.messageID);
        return;
      }

      const job = JOBS[jobKey];
      let body;
      if (result.trader) {
        body = `📈 **TRADE ${result.win ? 'WON' : 'LOST'}**\n· · · · · · ·\n${result.win ? '+' : '-'}${kc(result.stake)}\n`;
      } else if (result.injury) {
        body = `🤕 **INJURED ON SHIFT — ${job.emoji} ${jobKey.toUpperCase()}**\n· · · · · · ·\nNo wage today.\n💸 Fine: ${kc(result.penalty)}\n`;
      } else {
        body = `${job.emoji} **${jobKey.toUpperCase()} SHIFT DONE**\n· · · · · · ·\n💰 +${kc(result.pay)}\n`;
      }
      body += `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `⭐ XP: +${result.xp} → Level ${userDoc.level}${rec.newTitles.length ? `\n🏷️ New title${rec.newTitles.length > 1 ? 's' : ''}: ${rec.newTitles.join(', ')}` : ''}\n`
        + `📖 ${story()}`;
      if (rec.levels > 0) body = `🎉 **LEVEL UP!** Now Level ${userDoc.level}\n` + body;
      await reply(body, event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 7
  // ─────────────────────────────────────────────────────────
  {
    name: 'beg',
    aliases: [],
    category: 'economy',
    description: '🥺 Hold out your hat on the streets — 70% chance of pity, 30% of a cold shoulder.',
    usage: '!beg',
    hint: 'Free coins when the city pities you — not a career path. Graduate to !work, !crime or !hunt once you can stand on your own.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'beg', async () => {
      await react('🥺');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        const s = userDoc.rpg.stats;
        const attempts = s.begCount || 0;
        const wins = s.begWins || 0;
        const rate = attempts ? Math.round((wins / attempts) * 100) : 0;
        await reply(`🥺 **BEGGING STATS**\n· · · · · · ·\nAttempts: ${attempts}\nWins: ${wins} (${rate}%)\nWallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const won = Math.random() < 0.7;
      if (!won) {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        userDoc.rpg.stats.begCount = (userDoc.rpg.stats.begCount || 0) + 1;
        await save(userDoc);
        await reply(
          `🥺 BEGGED — NOTHING\n`
          + '· · · · · · ·\n'
          + 'You held out your hat for an hour. A security guard walked past without looking.\n'
          + '💸 0 K-Cash. The city is cruel tonight.\n'
          + `📖 ${story()}\n`,
          event.messageID,
        );
        return;
      }
      const amount = rand(PAYOUT.beg[0], PAYOUT.beg[1]);
      if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
      userDoc.rpg.stats.begCount = (userDoc.rpg.stats.begCount || 0) + 1;
      userDoc.rpg.stats.begWins = (userDoc.rpg.stats.begWins || 0) + 1;
      await credit(userDoc, amount, 'beg');

      const line = pick([
        'A pawn shop owner drops coins without making eye contact.',
        'A kid sharing their snack budget gives you half.',
        'The Klerk office window slides open a crack.',
        'Someone in a hooded jacket says "get some food, hunter".',
      ]);
      await reply(
        `${line}\n`
        + '· · · · · · ·\n'
        + `💰 +${kc(amount)}. Somebody actually pitied you.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 10
  // ─────────────────────────────────────────────────────────
  {
    name: 'gamble',
    aliases: ['bet'],
    category: 'economy',
    description: '🎰 iKON Casino wheel — 48% win chance, double or nothing.',
    usage: '!gamble <amount>',
    hint: 'You lose more often than you win — the house edge is real. Bet what you can spare after your !claim daily and !work shifts, never your last coin.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gamble', async () => {
      await react('🎰');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        const s = userDoc.rpg.stats;
        const attempts = s.gambleCount || 0;
        const wins = s.gambleWins || 0;
        const losses = s.gambleLosses || 0;
        const rate = attempts ? Math.round((wins / attempts) * 100) : 0;
        await reply(`🎰 **GAMBLE STATS**\n· · · · · · ·\nGambles: ${attempts}\nWins: ${wins} · Losses: ${losses} (${rate}%)\nWallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const bet = amountArg(args, 100);
      if (bet > (userDoc.coins || 0)) {
        await reply(`❌ Not enough K-Cash. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      if (bet <= 0) {
        await reply('❌ Usage: `!gamble <amount>`', event.messageID);
        return;
      }

      if (Math.random() < 0.48) {
        const win = bet * 2;
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        userDoc.rpg.stats.gambleCount = (userDoc.rpg.stats.gambleCount || 0) + 1;
        userDoc.rpg.stats.gambleWins = (userDoc.rpg.stats.gambleWins || 0) + 1;
        await credit(userDoc, win, 'gamble', { bet, win });
        await xp.grantXp(userDoc, Math.max(1, Math.floor(bet / 100)));
        await save(userDoc);
        await reply(
          `🎰 GAMBLE WON\n`
          + '· · · · · · ·\n'
          + `The wheel spun your way. Won ${kc(win)}!\n`
          + `🎲 Bet: ${kc(bet)} · Payout: ${kc(win)}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + '📖 The dealer does not look up · ' + story(),
          event.messageID,
        );
        return;
      }

      await debit(userDoc, bet, 'gamble', { bet, lost: true });
      if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
      userDoc.rpg.stats.gambleCount = (userDoc.rpg.stats.gambleCount || 0) + 1;
      userDoc.rpg.stats.gambleLosses = (userDoc.rpg.stats.gambleLosses || 0) + 1;
      await save(userDoc);
      await reply(
        `🎰 HOUSE WINS\n`
        + '· · · · · · ·\n'
        + `House takes ${kc(bet)}.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '📖 The dealer does not look up · ' + story(),
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 13
  // ─────────────────────────────────────────────────────────
  {
    name: 'leaderboard',
    aliases: ['top', 'richest', 'lb'],
    category: 'economy',
    description: '🏆 Who runs iKON City? Top 10 richest hunters, wallet plus vault.',
    usage: '!leaderboard',
    hint: 'Total wealth counts pockets and vault alike. `!richest`, `!top` and `!lb` are the same board; `!tournboard` is the tournament-side ranking.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ reply, react, event, api, args }) => guard(reply, event.messageID, 'leaderboard', async () => {
      await react('🏆');
      if (!mongo.isReady()) {
        await reply('📖 The city grid is down right now — the ledger of the city is unavailable.', event.messageID);
        return;
      }
      const cat = String((args && args[0]) || 'money').toLowerCase();
      if (cat === 'level' || cat === 'xp') {
        const top = await User.find({}).sort({ level: -1, xp: -1 }).limit(10).lean();
        const lines = top.map((u, i) => `${i + 1}. ${u.name || u.uid} — Lv ${u.level || 1} (${num(u.xp || 0)} XP)`);
        await reply(`🏆 **LEVEL LEADERBOARD**
· · · · · · ·
${lines.join('\n')}`, event.messageID);
        return;
      }
      if (cat === 'pets') {
        const Pet = require('../models/Pet');
        const top = await Pet.find({ isDead: false }).sort({ basePower: -1, level: -1 }).limit(10).lean();
        const lines = top.map((p, i) => `${i + 1}. ${p.name} — ⚡${num((p.basePower || 0) + (p.level || 1) * 10)} (Lv ${p.level}) owner: ${p.ownerName || p.ownerUid}`);
        await reply(`🐾 **PET POWER LEADERBOARD**
· · · · · · ·
${lines.join('\n')}`, event.messageID);
        return;
      }

      // Total wealth, wallet PLUS vault.
      //
      // The query was `find({ coins: { $gt: 0 } }).sort({ coins: -1 })` while
      // the hint under it promised "money sitting in `!bank` counts": it did not
      // count. A hunter with 8,000 in their pocket and 900,000 in the vault
      // ranked below somebody carrying 200,000 loose, on the one board whose job
      // is to say who runs the city.
      //
      // It has to be an aggregation, not a sort. `{ coins: -1 }` cannot sort by
      // a sum, and the `{ coins: { $gt: 0 } }` filter dropped everybody who had
      // spent their last coin — the ones a vault board exists to find.
      const top = await User.aggregate([
        { $addFields: { total: { $add: [{ $ifNull: ['$coins', 0] }, { $ifNull: ['$bank', 0] }] } } },
        { $match: { total: { $gt: 0 } } },
        { $sort: { total: -1, coins: -1 } },
        { $limit: 10 },
        { $project: { uid: 1, name: 1, coins: 1, bank: 1, total: 1, level: 1, _id: 0 } },
      ]);
      if (!top.length) {
        await reply('🏆 Nobody has any K-Cash yet. Be the first.', event.messageID);
        return;
      }

      // A stored name is not a name: createDefaultUser() writes "Facebook User",
      // so ten rows of that still look ranked. Facebook is asked, once per row,
      // and the photo comes off the same uid.
      const names = await Promise.all(top.map((u) => cards.realName(u, api)));
      const total = top.reduce((s, u) => s + (u.total || 0), 0);

      // Build rows for canvas card — include uid so richestCard can fetch real
      // Facebook pictures for every row.
      const rows = top.map((u, i) => ({
        rank: i + 1,
        uid: u.uid,
        name: names[i] || u.name || 'Unknown',
        balance: u.total,
        level: u.level || 1,
      }));
      const card = await cards.richestCard({ rows, api });
      if (card) {
        // Build text body with 4-10
        const restLines = top.slice(3, 10).map((u, i) => 
          `${i + 4}. ${names[i + 3]} — ${kc(u.total)} (Lv ${u.level || 1})`
        );
        await reply({
          body: `🏆 **RICHEST HUNTERS**\n💵 ${kc(total)} on the books.\n\n` + 
            (restLines.length > 0 ? `**4-10:**\n${restLines.join('\n')}` : ''),
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      const medals = ['🥇', '🥈', '🥉'];
      const lines = top.map((u, i) => (
        `${medals[i] || `${i + 1}.`} ${names[i]} — ${kc(u.total)} (Lv ${u.level || 1})\n`
        + `   👛 ${kc(u.coins)} · 🏦 ${kc(u.bank)}`
      ));
      await reply(
        `🏆 **iKON CITY — RICHEST HUNTERS**\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `💵 Total on display: ${kc(total)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'tournboard',
    aliases: ['tournamentboard', 'tourlb'],
    category: 'economy',
    description: '🏆 Tournament ladder — hunters ranked by total wealth, with a champions canvas.',
    usage: '!tournboard',
    hint: 'Tournament and event winners climb here alongside the city rich list. See `!leaderboard` for the full wealth board.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'tournboard', async () => {
      await react('🏆');
      if (!mongo.isReady()) { await reply('📖 The city grid is down right now.', event.messageID); return; }
      const top = await User.aggregate([
        { $addFields: { total: { $add: [{ $ifNull: ['$coins', 0] }, { $ifNull: ['$bank', 0] }] } } },
        { $match: { total: { $gt: 0 } } },
        { $sort: { total: -1 } },
        { $limit: 10 },
      ]);
      // A stored "Facebook User" is not a name. This board used to print the
      // document as it stood, so one failed lookup made the whole row unreadable
      // and the board looked ranked anyway. Ask once per row, the same way the
      // rich list does.
      const names = await Promise.all(top.map((u) => cards.realName(u, api)));
      const rows = top.map((u, i) => ({
        rank: i + 1,
        uid: String(u.uid || ''),
        name: names[i] || u.name || 'Unknown',
        balance: Number(u.total) || 0,
        level: Number(u.level) || 1,
      }));
      const card = await cards.tournamentLeaderboardCard({ rows, api });
      if (card) {
        const leader = rows[0];
        await reply({
          body: `🏆 **CHAMPIONS CIRCUIT** — ${rows.length} hunters on the wealth ladder.\n`
            + `👑 Leader: ${leader.name} · ${kc(leader.balance)} total wealth\n`
            + '💰 Wallet + vault count toward the crown.',
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      const lines = rows.map((row) => `${row.rank}. ${row.name} — ${kc(row.balance)}`).join('\n');
      await reply(
        '🏆 **TOURNAMENT LEADERBOARD**\n'
        + '· · · · · · ·\n'
        + (lines || 'No hunters yet.') + '\n'
        + '📖 Win tournaments to climb.',
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 15
  // ─────────────────────────────────────────────────────────
  {
    name: 'shop',
    aliases: ['store'],
    category: 'economy',
    description: '🛒 iKON Black Market — 25 items across seven rarity shelves, level-gated.',
    usage: '!shop [rarity]',
    hint: 'Browse with `!shop <rarity>`, buy with `!buy <item>`, and recycle with `!sell` at 60% resale. `!shop search <name>` finds anything on the shelves.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, config }) => guard(reply, event.messageID, 'shop', async () => {
      await react('🛒');
      const entries = Object.entries(SHOP_ITEMS);
      const level = Number(userDoc && userDoc.level) || 1;
      const want = String(args[0] || '').toLowerCase().trim();
      const sub = want;

      // search subcommand: !shop search <query>
      if (sub === 'search') {
        const q = String(args.slice(1).join(' ') || '').toLowerCase().trim();
        if (!q) { await reply('❌ Usage: `!shop search <name>`', event.messageID); return; }
        const hits = entries.filter(([, it]) => String(it.name || '').toLowerCase().includes(q) || String(it.id || '').toLowerCase().includes(q));
        if (!hits.length) { await reply(`🔍 No items matching \`${q}\`.`, event.messageID); return; }
        const lines = hits.map(([id, it]) => `${it.emoji} **${it.name}** (${id}) — ${kc(it.price)} · Lv${it.level || 1}`);
        await reply(`🛒 **SEARCH RESULTS**
· · · · · · ·
${lines.join('\n')}`, event.messageID);
        return;
      }

      // One rarity at a time. Twenty-five rows with a description each is a
      // wall, and the interesting part of the market is the ladder, not the
      // inventory list.
      if (want && want !== 'search') {
        if (!rarity.rank(want) && rarity.rank(want) !== 0) {
          await reply(`❓ No rarity called \`${want}\`. Try: ${rarity.LADDER.map((r) => `\`${r.key}\``).join(', ')}`, event.messageID);
          return;
        }
        const picked = entries.filter(([, it]) => it.rarity === want);
        if (!picked.length) {
          await reply(`📭 The ${want} shelf is empty.`, event.messageID);
          return;
        }
        const lines = picked.map(([id, it]) => {
          const locked = (it.level || 1) > level;
          return `${locked ? '🔒' : '🛒'} ${it.emoji} **${it.name}** — ${kc(it.price)} · ${locked ? `needs **Lv${it.level}**` : `Lv${it.level}`}\n   \`!buy ${id}\``;
        });
        await reply(
          `${rarity.symbol(want)} **${rarity.get(want).label} — ${picked.length} of ${entries.length}**\n`
          + '· · · · · · ·\n'
          + `${lines.join('\n')}\n`
          + `↩️ \`${config.PREFIX}shop\` — every shelf`,
          event.messageID,
        );
        return;
      }

      const out = [`🛒 **iKON BLACK MARKET** — ${entries.length} items`];
      for (const r of rarity.LADDER) {
        const group = entries.filter(([, it]) => it.rarity === r.key);
        if (!group.length) continue;
        out.push('', `${r.symbol} **${r.label}** · ${group.length}`);
        out.push(group.map(([id, it]) => {
          const locked = (it.level || 1) > level;
          return locked ? `🔒\`${id}\`` : `\`${id}\``;
        }).join(' '));
      }
      out.push('', '· · · · · · ·');
      out.push(`🔎 \`${config.PREFIX}shop <rarity>\` — prices, and what you can afford`);
      out.push(`💵 Resale value is 60% — the market is greedy, but slightly less so.`);
      await reply(out.join('\n'), event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 16
  // ─────────────────────────────────────────────────────────
  {
    name: 'buy',
    aliases: [],
    category: 'economy',
    description: '🛍️ Buy black-market gear — blades, shields, crystals and endgame loot.',
    usage: '!buy <item> [qty]',
    hint: 'Level gates protect the expensive stock: a fat wallet is not enough without the hunter level. `!shop` first, then `!buy`, and `!sell` later to reclaim 60%.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, config, api }) => guard(reply, event.messageID, 'buy', async () => {
      await react('🛍️');
      // Everything after !buy is the (possibly multi-word) item name/id.
      // Supports: !buy sword, !buy iKON Sword, !buy vault shield, !buy potion
      const rawName = args.slice(0).join(' ').toLowerCase().trim();
      if (!rawName) {
        await reply(
          `❌ Usage: \`!buy <item> [qty]\` — \`!shop\` lists everything.\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      // 1. Exact key match (e.g. "sword", "potion")
      // 2. Exact name match (e.g. "ikon sword", "vault shield")
      // 3. Name contains match (e.g. "sword" matches "iKON Sword")
      let itemId = Object.keys(SHOP_ITEMS).find((k) => k === rawName);
      if (!itemId) {
        itemId = Object.keys(SHOP_ITEMS).find((k) => String(SHOP_ITEMS[k].name || '').toLowerCase() === rawName);
      }
      if (!itemId) {
        itemId = Object.keys(SHOP_ITEMS).find((k) => String(SHOP_ITEMS[k].name || '').toLowerCase().includes(rawName));
      }
      if (!itemId) {
        itemId = rawName;
      }
      const item = SHOP_ITEMS[itemId];
      if (!item) {
        await reply(
          `❌ Unknown item \`${itemId}\`.\n`
          + `🛒 \`${config.PREFIX}shop\` lists all ${Object.keys(SHOP_ITEMS).length}, by rarity.`,
          event.messageID,
        );
        return;
      }
      // The gate is checked before the wallet, so being too low a level reads as
      // "come back later" rather than "you are poor" — which is the opposite of
      // what actually stops them.
      const blocked = rarity.missing(userDoc, item);
      if (blocked) {
        await reply(`${blocked}\n🛒 You are Level ${Number(userDoc.level) || 1}.`, event.messageID);
        return;
      }

      const qty = amountArg(args.slice(1), 1);
      const cost = item.price * qty;
      if (cost > (userDoc.coins || 0)) {
        await reply(`❌ That costs ${kc(cost)} and you have ${kc(userDoc.coins)}. The vendor laughs.`, event.messageID);
        return;
      }

      await debit(userDoc, cost, 'buy', { itemId, qty, cost });
      const inv = await getInv(userDoc.uid);
      const slots = Math.min(Math.max(Number(userDoc.invSlots || 5), 5), 20);
      const alreadyOwns = (inv.items || []).some((i) => i.itemId === itemId);
      const distinctCount = (inv.items || []).length;
      if (!alreadyOwns && distinctCount >= slots) {
        // Refund — the pack is full and this is a new item.
        await credit(userDoc, cost, 'buy_refund', { itemId, qty, cost });
        await reply(
          `❌ Your pack is full (${distinctCount}/${slots} slots).\n`
          + `💸 Refunded ${kc(cost)}.\n`
          + `🎒 Buy more slots with \`!invslot\`, or discard items with \`!remove <item>\`.\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      await addItem(inv, itemId, qty);

      await reply(
        `🛍️ BOUGHT ${item.name}\n`
        + '· · · · · · ·\n'
        + `${item.emoji} ${item.name} x${qty} for ${kc(cost)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '🎒 Check it with `!inventory`\n'
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // 17b remove
  {
    name: 'remove',
    aliases: ['rm', 'discard'],
    category: 'economy',
    description: 'Remove an item from your inventory without selling.',
    usage: '!remove <item> [qty]',
    hint: 'Discard items you no longer need. No refund.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'remove', async () => {
      await react('🗑️');
      const rawName = args.slice(0).join(' ').toLowerCase().trim();
      const inv = await getInv(userDoc.uid);
      let itemId = (inv.items || []).map((i) => i.itemId).find((id) => id === rawName);
      if (!itemId) itemId = (inv.items || []).map((i) => i.itemId).find((id) => id.includes(rawName));
      if (!itemId) {
        await reply('You do not own that item. Check !inventory.', event.messageID);
        return;
      }
      const qty = Number(args[args.length - 1]) || 1;
      const stack = inv.items.find((i) => i.itemId === itemId);
      const removed = Math.min(qty, stack.qty || 0);
      stack.qty -= removed;
      if (stack.qty <= 0) inv.items = inv.items.filter((i) => i.itemId !== itemId);
      await inv.save();
      await reply('Removed ' + removed + 'x ' + itemId + ' from your pack.', event.messageID);
    }),
  },

  // invslot
  {
    name: 'invslot',
    aliases: ['invslots', 'bagslot'],
    category: 'economy',
    description: 'Buy more inventory slots (5 free, up to 20).',
    usage: '!invslot',
    hint: 'Expand your pack. 5 free, up to 20 total.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'invslot', async () => {
      await react('🎒');
      const current = Math.min(Math.max(Number(userDoc.invSlots || 5), 5), 20);
      if (current >= 20) {
        await reply('Your pack is already at max (20 slots).', event.messageID);
        return;
      }
      const cost = 10000 * (current - 4);
      if ((userDoc.coins || 0) < cost) {
        await reply('Need ' + cost + ' K-Cash. You have ' + (userDoc.coins || 0) + '.', event.messageID);
        return;
      }
      userDoc.coins -= cost;
      userDoc.invSlots = current + 1;
      await userDoc.save();
      await reply('Pack expanded to ' + (current + 1) + ' slots. (cost ' + cost + ')', event.messageID);
    }),
  },

  // autoreact (owner only)
  {
    name: 'autoreact',
    aliases: ['ar'],
    category: 'owner',
    description: 'Owner-only: control auto reactions.',
    usage: '!autoreact <on|off|add|remove|list> [emoji]',
    hint: 'Owner only. Toggle auto-reactions and manage emoji list.',
    cooldown: 2,
    permission: 'owner',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'autoreact', async () => {
      await react('😀');
      if (!mongo.isReady()) { await reply('DB down.', event.messageID); return; }
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) { try { group = await Group.create({ tid: String(event.threadID) }); } catch (e) { await reply('No group record.', event.messageID); return; } }
      if (!group.autoReact) group.autoReact = { enabled: false, emojis: [] };
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'on') { group.autoReact.enabled = true; await group.save(); await reply('Auto-react ON.', event.messageID); return; }
      if (sub === 'off') { group.autoReact.enabled = false; await group.save(); await reply('Auto-react OFF.', event.messageID); return; }
      if (sub === 'add') {
        const e = args[1];
        if (!e) { await reply('Usage: !autoreact add <emoji>', event.messageID); return; }
        if (!group.autoReact.emojis.includes(e)) group.autoReact.emojis.push(e);
        await group.save();
        await reply('Added ' + e + '. List: ' + group.autoReact.emojis.join(' '), event.messageID);
        return;
      }
      if (sub === 'remove') {
        const e = args[1];
        group.autoReact.emojis = (group.autoReact.emojis || []).filter((x) => x !== e);
        await group.save();
        await reply('Removed. List: ' + (group.autoReact.emojis.join(' ') || '(empty)'), event.messageID);
        return;
      }
      if (sub === 'list') {
        await reply('Auto-react: ' + (group.autoReact.enabled ? 'ON' : 'OFF') + '\nEmojis: ' + (group.autoReact.emojis.join(' ') || '(none)'), event.messageID);
        return;
      }
      await reply('Usage: !autoreact <on|off|add|remove|list> [emoji]', event.messageID);
    }),
  },

  // autoreact (owner only)
  {
    name: 'autoreact',
    aliases: ['ar'],
    category: 'owner',
    description: 'Owner-only: control auto reactions.',
    usage: '!autoreact <on|off|add|remove|list> [emoji]',
    hint: 'Owner only. Toggle auto-reactions and manage emoji list.',
    cooldown: 2,
    permission: 'owner',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'autoreact', async () => {
      await react('😀');
      if (!mongo.isReady()) { await reply('DB down.', event.messageID); return; }
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) { try { group = await Group.create({ tid: String(event.threadID) }); } catch (e) { await reply('No group record.', event.messageID); return; } }
      if (!group.autoReact) group.autoReact = { enabled: false, emojis: [] };
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'on') { group.autoReact.enabled = true; await group.save(); await reply('Auto-react ON.', event.messageID); return; }
      if (sub === 'off') { group.autoReact.enabled = false; await group.save(); await reply('Auto-react OFF.', event.messageID); return; }
      if (sub === 'add') {
        const e = args[1];
        if (!e) { await reply('Usage: !autoreact add <emoji>', event.messageID); return; }
        if (!group.autoReact.emojis.includes(e)) group.autoReact.emojis.push(e);
        await group.save();
        await reply('Added ' + e + '. List: ' + group.autoReact.emojis.join(' '), event.messageID);
        return;
      }
      if (sub === 'remove') {
        const e = args[1];
        group.autoReact.emojis = (group.autoReact.emojis || []).filter((x) => x !== e);
        await group.save();
        await reply('Removed. List: ' + (group.autoReact.emojis.join(' ') || '(empty)'), event.messageID);
        return;
      }
      if (sub === 'list') {
        await reply('Auto-react: ' + (group.autoReact.enabled ? 'ON' : 'OFF') + '\nEmojis: ' + (group.autoReact.emojis.join(' ') || '(none)'), event.messageID);
        return;
      }
      await reply('Usage: !autoreact <on|off|add|remove|list> [emoji]', event.messageID);
    }),
  },

  // moderation & afk & welcome
  {
    name: 'mute',
    aliases: [],
    category: 'moderation',
    description: 'Mute a user (group admin).',
    usage: '!mute @user [minutes]',
    hint: 'Group admin only. Mutes a user for N minutes (default 10).',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'mute', async () => {
      await react('🔇');
      const target = args[0];
      if (!target) { await reply('Usage: !mute @user [minutes]', event.messageID); return; }
      const mins = Number(args[1]) || 10;
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      if (!group.muted.includes(target)) group.muted.push(target);
      await group.save();
      await reply('🔇 Muted ' + target + ' for ' + mins + ' minutes.', event.messageID);
    }),
  },
  {
    name: 'unmute',
    aliases: [],
    category: 'moderation',
    description: 'Unmute a user (group admin).',
    usage: '!unmute @user',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'unmute', async () => {
      await react('🔊');
      const target = args[0];
      if (!target) { await reply('Usage: !unmute @user', event.messageID); return; }
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) { await reply('No group record.', event.messageID); return; }
      group.muted = (group.muted || []).filter((u) => u !== target);
      await group.save();
      await reply('🔊 Unmuted ' + target + '.', event.messageID);
    }),
  },
  {
    name: 'afk',
    aliases: [],
    category: 'social',
    description: 'Mark yourself AFK.',
    usage: '!afk [reason]',
    hint: 'Sets your AFK status. Use !back to clear.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'afk', async () => {
      await react('💤');
      userDoc.afk = args.join(' ') || 'AFK';
      await userDoc.save();
      await reply('💤 You are now AFK: ' + userDoc.afk, event.messageID);
    }),
  },
  {
    name: 'back',
    aliases: ['unafk'],
    category: 'social',
    description: 'Clear your AFK status.',
    usage: '!back',
    hint: 'Clears AFK.',
    cooldown: 3,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'back', async () => {
      await react('👋');
      userDoc.afk = '';
      await userDoc.save();
      await reply('👋 Welcome back!', event.messageID);
    }),
  },
  {
    name: 'welcome',
    aliases: [],
    category: 'moderation',
    description: 'Set welcome message (group admin).',
    usage: '!welcome set <msg> | !welcome off',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'welcome', async () => {
      await react('👋');
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'off') { group.welcome = ''; await group.save(); await reply('Welcome message disabled.', event.messageID); return; }
      if (sub === 'set') {
        group.welcome = args.slice(1).join(' ');
        await group.save();
        await reply('Welcome message set.', event.messageID);
        return;
      }
      await reply('Usage: !welcome set <msg> | !welcome off', event.messageID);
    }),
  },
  {
    name: 'goodbye',
    aliases: ['farewell'],
    category: 'moderation',
    description: 'Set goodbye message (group admin).',
    usage: '!goodbye set <msg> | !goodbye off',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'goodbye', async () => {
      await react('👋');
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'off') { group.goodbye = ''; await group.save(); await reply('Goodbye message disabled.', event.messageID); return; }
      if (sub === 'set') {
        group.goodbye = args.slice(1).join(' ');
        await group.save();
        await reply('Goodbye message set.', event.messageID);
        return;
      }
      await reply('Usage: !goodbye set <msg> | !goodbye off', event.messageID);
    }),
  },

  // moderation & afk & welcome
  {
    name: 'mute',
    aliases: [],
    category: 'moderation',
    description: 'Mute a user (group admin).',
    usage: '!mute @user [minutes]',
    hint: 'Group admin only. Mutes a user for N minutes (default 10).',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'mute', async () => {
      await react('🔇');
      const target = args[0];
      if (!target) { await reply('Usage: !mute @user [minutes]', event.messageID); return; }
      const mins = Number(args[1]) || 10;
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      if (!group.muted.includes(target)) group.muted.push(target);
      await group.save();
      await reply('🔇 Muted ' + target + ' for ' + mins + ' minutes.', event.messageID);
    }),
  },
  {
    name: 'unmute',
    aliases: [],
    category: 'moderation',
    description: 'Unmute a user (group admin).',
    usage: '!unmute @user',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'unmute', async () => {
      await react('🔊');
      const target = args[0];
      if (!target) { await reply('Usage: !unmute @user', event.messageID); return; }
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) { await reply('No group record.', event.messageID); return; }
      group.muted = (group.muted || []).filter((u) => u !== target);
      await group.save();
      await reply('🔊 Unmuted ' + target + '.', event.messageID);
    }),
  },
  {
    name: 'afk',
    aliases: [],
    category: 'social',
    description: 'Mark yourself AFK.',
    usage: '!afk [reason]',
    hint: 'Sets your AFK status. Use !back to clear.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'afk', async () => {
      await react('💤');
      userDoc.afk = args.join(' ') || 'AFK';
      await userDoc.save();
      await reply('💤 You are now AFK: ' + userDoc.afk, event.messageID);
    }),
  },
  {
    name: 'back',
    aliases: ['unafk'],
    category: 'social',
    description: 'Clear your AFK status.',
    usage: '!back',
    hint: 'Clears AFK.',
    cooldown: 3,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'back', async () => {
      await react('👋');
      userDoc.afk = '';
      await userDoc.save();
      await reply('👋 Welcome back!', event.messageID);
    }),
  },
  {
    name: 'welcome',
    aliases: [],
    category: 'moderation',
    description: 'Set welcome message (group admin).',
    usage: '!welcome set <msg> | !welcome off',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'welcome', async () => {
      await react('👋');
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'off') { group.welcome = ''; await group.save(); await reply('Welcome message disabled.', event.messageID); return; }
      if (sub === 'set') {
        group.welcome = args.slice(1).join(' ');
        await group.save();
        await reply('Welcome message set.', event.messageID);
        return;
      }
      await reply('Usage: !welcome set <msg> | !welcome off', event.messageID);
    }),
  },
  {
    name: 'goodbye',
    aliases: ['farewell'],
    category: 'moderation',
    description: 'Set goodbye message (group admin).',
    usage: '!goodbye set <msg> | !goodbye off',
    hint: 'Group admin only.',
    cooldown: 5,
    permission: 'groupAdmin',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'goodbye', async () => {
      await react('👋');
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) group = await Group.create({ tid: String(event.threadID) });
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'off') { group.goodbye = ''; await group.save(); await reply('Goodbye message disabled.', event.messageID); return; }
      if (sub === 'set') {
        group.goodbye = args.slice(1).join(' ');
        await group.save();
        await reply('Goodbye message set.', event.messageID);
        return;
      }
      await reply('Usage: !goodbye set <msg> | !goodbye off', event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 17
  // ─────────────────────────────────────────────────────────
  {
    name: 'sell',
    aliases: [],
    category: 'economy',
    description: '💰 Sell gear back to the market — 60% of what you paid.',
    usage: '!sell <item> [qty]',
    hint: 'The market is greedy but honest: you reclaim 60% of what you paid. Use it to rotate `!shop` purchases you outgrew.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'sell', async () => {
      await react('💰');
      // Support multi-word item names: !sell iKON Sword, !sell vault shield
      const rawName = args.slice(0).join(' ').toLowerCase().trim();
      let itemId = Object.keys(SHOP_ITEMS).find((k) => k === rawName);
      if (!itemId) {
        itemId = Object.keys(SHOP_ITEMS).find((k) => String(SHOP_ITEMS[k].name || '').toLowerCase() === rawName);
      }
      if (!itemId) {
        itemId = Object.keys(SHOP_ITEMS).find((k) => String(SHOP_ITEMS[k].name || '').toLowerCase().includes(rawName));
      }
      if (!itemId) {
        itemId = rawName;
      }
      const item = SHOP_ITEMS[itemId];
      if (!item) {
        await reply(
          `❌ Unknown item. Sellable: ${Object.keys(SHOP_ITEMS).map((k) => `\`${k}\``).join(', ')}`,
          event.messageID,
        );
        return;
      }

      const inv = await getInv(userDoc.uid);
      const stack = (inv.items || []).find((i) => i.itemId === itemId);
      if (!stack || stack.qty <= 0) {
        await reply(`❌ You don't own any ${item.emoji} ${item.name}.`, event.messageID);
        return;
      }
      const qty = amountArg(args.slice(1), stack.qty);
      const sold = Math.min(qty, stack.qty);
      const payout = Math.floor((item.price * sold) * 0.6);

      await removeItem(inv, itemId, sold);
      await credit(userDoc, payout, 'sell', { itemId, sold, payout });

      await reply(
        `💰 SOLD ${item.name}\n`
        + '· · · · · · ·\n'
        + `${item.emoji} ${item.name} x${sold} for ${kc(payout)} (60% of ${kc(item.price * sold)})\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '🧾 "Come back tomorrow, prices go up."\n'
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 18
  // ─────────────────────────────────────────────────────────
  // NOTE: the old `!inventory` (economy) and `!inventoryrpg` (rpg) were
  // removed — the single general inventory command was removed with cmds_11.
  // These helpers stay because other commands use them directly.

  // ─────────────────────────────────────────────────────────
  // 19
  // ─────────────────────────────────────────────────────────
  {
    name: 'crime',
    aliases: [],
    category: 'economy',
    description: '🦹 Street crime — robbery, scams, laundering and bribes, each with its own risk.',
    usage: '!crime [list|rob|scam|launder|bribe]',
    hint: '`!crime list` shows the board, then pick rob, scam, launder or bribe. Fail and you pay the fine — keep some cash handy for it.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'crime', async () => {
      await react('🦹');
      const sub = String((args && args[0]) || '').toLowerCase();
      const CRIMES = {
        rob:     { emoji: '🔫', pay: [750, 6750],   risk: 0.40, fine: 1000, desc: 'Street robbery. 60% success, 1k fine on failure.' },
        scam:    { emoji: '📧', pay: [450, 3000],   risk: 0.30, fine: 500,  desc: 'Online scam. Lower risk, lower reward.' },
        launder: { emoji: '🧺', pay: [0, 0],        risk: 0.10, fine: 2000, desc: 'Money laundering: converts 10% of wallet to clean bank, 10% chance seized.' },
        bribe:   { emoji: '🤝', pay: [0, 0],        risk: 0.20, fine: 1500, desc: 'Bribe a cop to clear wanted level. 2k cost, 20% chance wasted.' },
      };
      if (sub === 'list') {
        const lines = Object.entries(CRIMES).map(([k, c]) => `${c.emoji} **${k}** — ${c.desc}`);
        await reply('🦹 **CRIME BOARD**\n· · · · · · ·\n' + lines.join('\n') + '\n\n📖 `!crime <type>` to commit.', event.messageID);
        return;
      }
      const type = CRIMES[sub] ? sub : 'rob';
      const c = CRIMES[type];
      if (sub && !CRIMES[sub]) {
        await reply(`❌ Unknown crime \`${sub}\`. \`!crime list\` shows the board.`, event.messageID);
        return;
      }

      if (type === 'launder') {
        const amt = Math.floor(clamp(userDoc.coins || 0) * 0.1);
        if (amt < 100) { await reply('🧺 Need at least 1,000 K-Cash to launder.', event.messageID); return; }
        if (Math.random() < c.risk) {
          await spend(userDoc, amt, 'crime:launder_seized', { amount: amt });
          await reply(`🧺 **SEIZED** — the feds caught the wash. Lost ${kc(amt)}.`, event.messageID);
          return;
        }
        await spend(userDoc, amt, 'crime:launder_out', { amount: amt });
        userDoc.bank = clamp((userDoc.bank || 0) + amt);
        await userDoc.save();
        await reply(`🧺 **LAUNDERED** — ${kc(amt)} moved to bank. Clean money.`, event.messageID);
        return;
      }
      if (type === 'bribe') {
        const cost = 2000;
        if ((userDoc.coins || 0) < cost) { await reply(`🤝 Bribe costs ${kc(cost)}. Wallet: ${kc(userDoc.coins)}`, event.messageID); return; }
        await spend(userDoc, cost, 'crime:bribe', { cost });
        if (Math.random() < c.risk) {
          await reply('🤝 The cop took the money and reported you anyway. Wanted level unchanged.', event.messageID);
          return;
        }
        await reply('🤝 Bribe accepted. Wanted level cleared. For now.', event.messageID);
        return;
      }

      if ((userDoc.coins || 0) < c.fine) {
        await reply(`❌ You need ${kc(c.fine)} in hand — fines are paid in cash.`, event.messageID);
        return;
      }

      // Item bonuses from inventory (passive, not consumed)
      const inv = await getInv(userDoc.uid);
      const owned = (inv.items || []).reduce((set, i) => { set.add(i.itemId); return set; }, new Set());
      let risk = c.risk;
      let bonus = 0;
      let fine = c.fine;
      const bonuses = [];
      if (owned.has('lockpick')) { risk *= 0.8; bonuses.push('lockpick -20% risk'); }
      if (owned.has('nightvision')) { risk *= 0.9; bonuses.push('nightvision -10% risk'); }
      if (owned.has('crowbar')) { bonus += 0.08; bonuses.push('crowbar +8% payout'); }
      if (owned.has('duffelbag')) { bonus += 0.05; bonuses.push('duffelbag +5% payout'); }
      if (owned.has('goldpass')) { bonus += 0.2; bonuses.push('goldpass +20% payout'); }
      if (owned.has('nullsuit')) { fine = Math.floor(fine * 0.8); bonuses.push('nullsuit -20% fine'); }
      risk = Math.max(0.1, risk);

      if (Math.random() < risk) {
        await debit(userDoc, fine, 'crime_fine', { type, items: [...bonuses] });
        await reply(
          `${c.emoji} **CRIME — CAUGHT**\n`
          + '· · · · · · ·\n'
          + `A patrol grabbed you. Fine: ${kc(fine)}.\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }
      const haul = Math.floor((rand(c.pay[0], c.pay[1])) * (1 + bonus));
      await credit(userDoc, haul, 'crime:' + type);
      const extra = bonuses.length ? `\n🎒 Items: ${bonuses.join(', ')}` : '';
      await reply(
        `${c.emoji} **CRIME — CLEAN JOB**\n`
        + '· · · · · · ·\n'
        + `You pulled off a ${type} and made ${kc(haul)}.${extra}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 20
  // ─────────────────────────────────────────────────────────
  {
    name: 'heist',
    aliases: [],
    category: 'economy',
    description: '💣 Crew bank heist — start one, tag allies with !heist join, split the haul.',
    usage: '!heist [user...]',
    hint: '40% shot at 75,000,000–225,000,000 split among the crew; 60% costs the leader 45,000,000. Tag hunters you trust, and bring money you can afford to lose. 24-hour cooldown.',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'heist', async () => {
      await react('💣');
      const thread = String(event.threadID);
      const now = Date.now();

      if (String(args[0] || '').toLowerCase() === 'join') {
        const p = heistPending.get(thread);
        if (!p || p.expires < now) {
          await reply('💣 No pending heist in this chat. Start one with !heist.', event.messageID);
          return;
        }
        const uid = String(userDoc.uid || event.senderID);
        if (p.crew.includes(uid)) {
          await reply('💣 You are already in the crew.', event.messageID);
          return;
        }
        p.crew.push(uid);
        await reply('💣 Joined the crew. ' + p.crew.length + ' member(s). Hold tight.', event.messageID);
        return;
      }

      const sub = String(args[0] || '').toLowerCase();
      if (sub === 'status') {
        const p = heistPending.get(thread);
        if (!p || p.expires < now) { await reply('💣 No pending heist in this chat.', event.messageID); return; }
        const left = Math.max(0, Math.ceil((p.expires - now) / 1000));
        await reply('💣 HEIST STATUS\nCrew: ' + p.crew.length + ' member(s)\nTime left: ' + left + 's', event.messageID);
        return;
      }
      if (sub === 'abort') {
        const p = heistPending.get(thread);
        if (!p) { await reply('💣 No pending heist to abort.', event.messageID); return; }
        if (String(p.leader) !== String(userDoc.uid || event.senderID)) { await reply('💣 Only the leader can abort.', event.messageID); return; }
        heistPending.delete(thread);
        await reply('💣 Heist aborted. Crew dismissed.', event.messageID);
        return;
      }
      const existing = heistPending.get(thread);
      if (existing && existing.expires > now) {
        await reply('💣 A heist is already pending. Type !heist join to join it.', event.messageID);
        return;
      }

      if ((userDoc.coins || 0) < PAYOUT.heistLoss) {
        await reply('❌ A failed heist costs ' + kc(PAYOUT.heistLoss) + '. Fund the crew first.', event.messageID);
        return;
      }

      const crew = [String(userDoc.uid || event.senderID)];
      const pending = { leader: String(userDoc.uid || event.senderID), crew, expires: now + 15000 };
      heistPending.set(thread, pending);
      await reply('💣 Heist started! Type !heist join within 15 seconds to join the crew.', event.messageID);

      setTimeout(async () => {
        const p = heistPending.get(thread);
        if (!p) return;
        heistPending.delete(thread);
        const uids = p.crew;
        const docs = [];
        for (const uid of uids) {
          try {
            const d = await userTarget.userDoc(uid, event, api);
            if (d) docs.push(d);
          } catch {}
        }
        if (docs.length === 0) return;
        const leader = docs[0];
        const crewDocs = docs.slice(1);

        if ((leader.coins || 0) < PAYOUT.heistLoss) {
          await reply('💣 Heist aborted — leader broke.', event.messageID);
          return;
        }

        await reply('💣 Crew is in position. Locks are hot. Hold breath…', event.messageID);

        if (Math.random() < 0.4) {
          const haul = rand(PAYOUT.heist[0], PAYOUT.heist[1]);
          const share = Math.floor(haul / docs.length);
          const lines = [];
          for (const c of crewDocs) {
            await credit(c, share, 'heist_share', { from: String(leader.uid) });
            lines.push('• ' + c.name + ': ' + kc(share));
          }
          const mine = haul - share * crewDocs.length;
          await credit(leader, mine, 'heist', { haul, crew: crewDocs.map((c) => String(c.uid)) });
          await reply(
            '💣 THE HEIST WORKED\n'
            + '· · · · · · ·\n'
            + '💰 Crew split: ' + kc(haul) + '\n'
            + (lines.length ? lines.join('\n') + '\n' : '')
            + '• Leader: ' + kc(mine) + '\n'
            + '👛 Wallet: ' + kc(leader.coins) + '\n'
            + '🚗 Three getaway cars, one working radio.\n'
            + '📖 ' + story(),
            event.messageID,
          );
          return;
        }

        await debit(leader, PAYOUT.heistLoss, 'heist_loss', { crewBusted: true });
        await reply(
          '💥 THE HEIST FAILED\n'
          + '· · · · · · ·\n'
          + 'The crew got rolled up. Loss: ' + kc(PAYOUT.heistLoss) + '.\n'
          + '👛 Wallet: ' + kc(leader.coins) + '\n'
          + '🚔 Owner Aphecks posted your bail. He was not amused.\n'
          + '📖 ' + story(),
          event.messageID,
        );
      }, 15000);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 21
  // ─────────────────────────────────────────────────────────
  {
    name: 'fish',
    aliases: [],
    category: 'economy',
    description: '🎣 Cast at iKON Lake — peaceful catches, steady small coins.',
    usage: '!fish',
    hint: 'No energy cost, no risk: 300,000–1,500,000 per catch. The calm alternative to !hunt and !mine between !claim daily claims.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'fish', async () => {
      await react('🎣');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        await reply(`🎣 **FISHING STATS**
· · · · · · ·
Catches: ${userDoc.rpg.stats.fishCount || 0}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const haul = rand(PAYOUT.fish[0], PAYOUT.fish[1]);
      const catchLine = pick([
        'You pull up a boot. Then, out of politeness, a fish.',
        'The lake gives up a K-Crystal lure worth a fortune.',
        'A bottle, a boot, and—wait. That is a fish.',
        'Something enormous bumps the line, then swims away laughing.',
      ]);
      if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.fishCount = (userDoc.rpg.stats.fishCount || 0) + 1;
      await credit(userDoc, haul, 'fish');

      await reply(
        `🎣 FISH — CATCH\n`
        + '· · · · · · ·\n'
        + `${catchLine}\n`
        + `🐟 Haul: ${kc(haul)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '🧘 No sirens on the lake. Almost peaceful.\n'
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 22
  // ─────────────────────────────────────────────────────────
  {
    name: 'hunt',
    aliases: [],
    category: 'economy',
    description: '🏹 Hunt street beasts for bounty — 450,000–1,950,000 per kill plus XP.',
    usage: '!hunt',
    hint: 'One arrow, one bounty — and it costs energy. `!farm` to recover, then stash the haul with !deposit or spend it at !shop.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'hunt', async () => {
      await react('🏹');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        await reply(`🏹 **HUNTING STATS**
· · · · · · ·
Kills: ${userDoc.rpg.stats.huntCount || 0}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const bounty = rand(PAYOUT.hunt[0], PAYOUT.hunt[1]);
      const beast = pick([
        '🗡️ A Alley Lynx', '🦇 Rooftop Bats', '🐺 Wire Wolves',
        '🕷️ Sewer Spinners', '👹 A Street Ghoul', '🦂 Scrap Scorpions',
      ]);
      const killLine = pick([
        'One arrow. It never saw the second one coming.',
        'It charges, you sidestep, boredom wins.',
        'You get lucky. Luck counts as skill in iKON City.',
      ]);

      userDoc.xp = clamp((userDoc.xp || 0) + 25);
       if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.huntCount = (userDoc.rpg.stats.huntCount || 0) + 1;
      await credit(userDoc, bounty, 'hunt', { xp: 25, beast });

      await reply(
        `🏹 HUNT — ${beast}\n`
        + '· · · · · · ·\n'
        + `${killLine}\n`
        + `💰 Bounty: ${kc(bounty)}\n`
        + `⭐ XP: +25 (total ${Number(userDoc.xp).toLocaleString('en-US')})\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 23
  // ─────────────────────────────────────────────────────────
  {
    name: 'mine',
    aliases: [],
    category: 'economy',
    description: '⛏️ Mine K-Crystals in the tunnels — 300,000–1,650,000 per ore.',
    usage: '!mine',
    hint: 'Wide swings per strike: some veins pay dust, others pay dirt-cheap fortunes. XP on every rock.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api, args }) => guard(reply, event.messageID, 'mine', async () => {
      await react('⛏️');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        await reply(`⛏️ **MINING STATS**
· · · · · · ·
Ores mined: ${userDoc.rpg.stats.mineCount || 0}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const ore = rand(PAYOUT.mine[0], PAYOUT.mine[1]);
      const rock = pick(['K-Crystal', 'Neon Ore', 'Vault Slag', 'Glowstone', 'Klerk Iron']);
      const caveLine = pick([
        'Your pickaxe rings through the tunnel like a phone that nobody answers.',
        'Dust, echo, and then the wall gives something back.',
        'Headlamp flicker. Pickaxe bite. Payday.',
      ]);

      userDoc.xp = clamp((userDoc.xp || 0) + 20);
      if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.mineCount = (userDoc.rpg.stats.mineCount || 0) + 1;
      await credit(userDoc, ore, 'mine', { xp: 20, rock });

      await reply(
        `⛏️ MINE — ${rock}\n`
        + '· · · · · · ·\n'
        + `${caveLine}\n`
        + `💎 Struck ${rock} worth ${kc(ore)}.\n`
        + `⭐ XP: +20 (total ${Number(userDoc.xp).toLocaleString('en-US')})\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 27
  // ─────────────────────────────────────────────────────────
  {
    name: 'double',
    aliases: ['doubleor'],
    category: 'economy',
    description: '🔥 Double or Nothing — flip your whole wallet or lose it.',
    usage: '!double <amount | all>',
    hint: '50/50 on your bet: win doubles it, lose wipes it. The fastest way to build — or empty — a wallet.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'double', async () => {
      await react('🔥');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        await reply(`🔥 **DOUBLE STATS**
· · · · · · ·
Doubles: ${userDoc.rpg.stats.doubleCount || 0}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      const wallet = userDoc.coins || 0;
      if (wallet <= 0) {
        await reply('❌ Nothing to double. Your wallet is a rumour.', event.messageID);
        return;
      }
      const bet = String(args[0] || '').toLowerCase() === 'all' ? wallet : amountArg(args, 0);
      if (bet <= 0) {
        await reply('❌ Usage: `!double <amount>` or `!double all`', event.messageID);
        return;
      }
      if (bet > wallet) {
        await reply(`❌ You only have ${kc(wallet)}. Bold, but broke.`, event.messageID);
        return;
      }

      if (Math.random() < 0.5) {
        await credit(userDoc, bet, 'double', { bet, won: true });
        await reply(
          `🔥 **DOUBLED!** ${kc(bet)} → ${kc(bet * 2)} in your pocket.\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🎉 Owner Aphecks would call that a good decision.\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      await debit(userDoc, bet, 'double', { bet, lost: true });
      await reply(
        `🔥 **GONE.** Lost ${kc(bet)}. Fortune flipped.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🕯️ The candle on your desk burns lower.\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 29
  // ─────────────────────────────────────────────────────────
  {
    name: 'dice',
    aliases: [],
    category: 'economy',
    description: '🎲 Roll two bones — nine or more wins, short of nine loses.',
    usage: '!dice <amount>',
    hint: 'Your stake is placed before the roll lands, so a win returns it with winnings. The oldest game in iKON City.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'dice', async () => {
      await react('🎲');
      const bet = amountArg(args, 100);
      if (bet <= 0) {
        await reply('❌ Usage: `!dice <amount>`', event.messageID);
        return;
      }
      if (bet > (userDoc.coins || 0)) {
        await reply(`❌ Not enough K-Cash. Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      const faces = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
      const d1 = rand(1, 6);
      const d2 = rand(1, 6);
      const sum = d1 + d2;

      // The stake is called before the bones land, so a win pays
      // winnings on top of a placed bet, not a returned one.
      await debit(userDoc, bet, 'dice', { bet, d1, d2, sum, stake: true });

      if (sum >= 9) {
        const win = bet * 2;
        await credit(userDoc, win, 'dice', { bet, d1, d2, sum, win });
        await reply(
          `🎲 DICE — ${faces[d1 - 1]} ${faces[d2 - 1]}\n`
          + '· · · · · · ·\n'
          + `${d1} + ${d2} = **${sum}**\n`
          + `✅ Nine or more. You win ${kc(win)} (stake ${kc(bet)} back with it).\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + '📖 The old bones knock twice for luck.',
          event.messageID,
        );
        return;
      }

      // The stake was already called before the bones
      // landed, so a loss only needs the report.
      await reply(
        `🎲 DICE — ${faces[d1 - 1]} ${faces[d2 - 1]}\n`
        + '· · · · · · ·\n'
        + `${d1} + ${d2} = **${sum}**\n`
        + `❌ Short of nine. Lost ${kc(bet)}.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + '📖 The bones are old and they remember grudges.',
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 30
  // ─────────────────────────────────────────────────────────
  {
    name: 'transfer',
    aliases: ['wire', 'xfer'],
    category: 'economy',
    description: '🏦 Vault-to-vault wire — send K-Cash to another hunter, safe from robbers.',
    usage: '!transfer <user> <amount>',
    hint: 'Moves banked money only, so it can never be stolen mid-wire. `!bank` to check your vault, `!deposit` to fill it.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'transfer', async () => {
      await react('🏦');
      const [ref, rawAmount] = args;
      const amount = amountArg([rawAmount], 0);
      if (!ref || amount <= 0) {
        await reply('❌ Usage: `!transfer <user> <amount>` — moves VAULT money.', event.messageID);
        return;
      }
      if (amount > (userDoc.bank || 0)) {
        await reply(`❌ Your vault only holds ${kc(userDoc.bank)}. Wire what you have.`, event.messageID);
        return;
      }

      const target = await targetOr(reply, event.messageID, ref, event, 'transfer', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Wiring money to yourself is just a slower withdrawal.', event.messageID);
        return;
      }

      await debit(userDoc, amount, 'transfer_out', { to: target.uid, from: 'bank' });
      await credit(target, amount, 'transfer_in', { from: userDoc.uid, to: 'bank' });

      await reply(
        `🏦 BANK WIRE SENT\n`
        + '· · · · · · ·\n'
        + `💸 ${kc(amount)} wired to ${target.name}'s vault.\n`
        + `🔐 Your vault: ${kc(userDoc.bank)}\n`
        + '🛡️ Bank-to-bank, robbers can\'t skim it.\n'
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 31
  // ─────────────────────────────────────────────────────────
  

  // ─────────────────────────────────────────────────────────
  // 32
  // ─────────────────────────────────────────────────────────
  {
    name: 'reseteco',
    aliases: [],
    category: 'economy',
    description: "🔄 [OWNER] Wipe a hunter back to the 1,000,000-coin starter state.",
    usage: '!reseteco <user>',
    hint: 'Owner only: zeroes wallet and vault, clears all claim clocks. The nuclear option for cheating hunters.',
    cooldown: 10,
    permission: 'owner',
    execute: async ({ api, args, event, reply, react }) => guard(reply, event.messageID, 'reseteco', async () => {
      await react('🔄');
      const target = await targetOr(reply, event.messageID, args[0], event, 'reseteco', api);
      if (!target) return;

      const before = (target.coins || 0) + (target.bank || 0);
      target.coins = 10000;
      target.bank = 0;
      if (target.timers) {
        target.timers.daily = null;
        target.timers.hourly = null;
        target.timers.weekly = null;
        target.timers.monthly = null;
      }
      if (!target.transient) {
        try {
          await target.save();
          await ledger(target.uid, 'reseteco', 0, target.coins, { before, owner: String(event.senderID) });
        } catch { /* reset still applied in memory */ }
      }

      await reply(
        `🔄 ${target.name} has been reset.\n`
        + `💸 Before: ${kc(before)}\n`
        + `👛 Now: ${kc(10000)} wallet, empty vault.\n`
        + `⏰ All claim timers cleared.\n`
        + `👑 Signed, Owner Aphecks.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 33
  // ─────────────────────────────────────────────────────────
  {
    name: 'addmoney',
    aliases: ['addbal', 'selfmoney', 'adminmoney', 'addtome', 'addself'],
    category: 'economy',
    description: '💸 [OWNER] Bless a hunter with K-Cash - Aphecks gift',
    usage: '!addmoney <user> <amount>  (or !addmoney <amount> for yourself)',
    hint: 'Owner only. It creates the coins rather than moving them, so the city total rises with the gift. With one numeric argument it credits the caller.',
    cooldown: 10,
    permission: 'owner',
    execute: async ({ api, args, event, reply, react, userDoc }) => guard(reply, event.messageID, 'addmoney', async () => {
      await react('💸');
      // A single numeric argument is the owner blessing themselves. Otherwise
      // the first argument is a (possibly multi-word) target and the rest is
      // the amount.
      let target;
      let consumed = 0;
      if (args.length === 1 && /^\d[\d,]*$/.test(String(args[0]).trim())) {
        target = userDoc;
      } else {
        ({ target, consumed } = await userTarget.resolveArgs(args, event, api, { doc: true }));
      }
      const amount = amountArg(args.slice(consumed), 0);
      if (!target || amount <= 0) {
        await reply('❌ Usage: `!addmoney <user> <amount>` or `!addmoney <amount>` for yourself', event.messageID);
        return;
      }

      target.coins = clamp((target.coins || 0) + amount);
      if (!target.transient) {
        try {
          await target.save();
          await ledger(target.uid, 'addmoney', amount, target.coins, { owner: String(event.senderID) });
        } catch { /* blessing still applied in memory */ }
      }

      await reply(
        `💸 Owner Aphecks blessed ${target.name} with ${kc(amount)}.\n`
        + `👛 New wallet: ${kc(target.coins)}\n`
        + `💛 "Don't waste it, hunter."`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 34
  // ─────────────────────────────────────────────────────────
  {
    name: 'removemoney',
    aliases: ['rmbal'],
    category: 'economy',
    description: '💀 [OWNER] Punish - Take coins from cheaters',
    usage: '!removemoney <user> <amount>',
    hint: 'Owner only. Takes coins off a cheater. The money leaves the wallet, so the total drops with it.',
    cooldown: 10,
    permission: 'owner',
    execute: async ({ api, args, event, reply, react }) => guard(reply, event.messageID, 'removemoney', async () => {
      await react('💀');
      // The name is the first argument and may contain spaces, so resolve it
      // from the head of the list and read the amount from what it left.
      const { target, consumed } = await userTarget.resolveArgs(args, event, api, { doc: true });
      const amount = amountArg(args.slice(consumed), 0);
      if (!target || amount <= 0) {
        await reply('❌ Usage: `!removemoney <user> <amount>`', event.messageID);
        return;
      }
      if (amount > (target.coins || 0)) {
        await reply(`❌ ${target.name} only has ${kc(target.coins)}. Take what exists.`, event.messageID);
        return;
      }

      target.coins = clamp(target.coins - amount);
      if (!target.transient) {
        try {
          await target.save();
          await ledger(target.uid, 'removemoney', -amount, target.coins, { owner: String(event.senderID) });
        } catch { /* punishment still applied in memory */ }
      }

      await reply(
        `💀 ${kc(amount)} stripped from ${target.name}.\n`
        + `👛 Wallet: ${kc(target.coins)}\n`
        + `⚖️ "Cheating ends here." — Aphecks`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 35
  // ─────────────────────────────────────────────────────────
  {
    name: 'economy',
    aliases: ['eco'],
    category: 'economy',
    description: '🌐 iKON City GDP - Total K-Cash in circulation',
    usage: '!economy',
    hint: 'Every K-Cash in circulation, counted from the ledger. It is a city that gets richer as you play.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'economy', async () => {
      await react('🌐');
      if (!mongo.isReady()) {
        await reply('📖 The city grid is down right now — the city census cannot be taken.', event.messageID);
        return;
      }

      const totals = await User.aggregate([
        {
          $group: {
            _id: null,
            coins: { $sum: '$coins' },
            bank: { $sum: '$bank' },
            hunters: { $sum: 1 },
            rich: { $sum: { $cond: [{ $gte: [{ $add: ['$coins', '$bank'] }, 100000] }, 1, 0] } },
          },
        },
      ]);

      const row = totals[0] || { coins: 0, bank: 0, hunters: 0, rich: 0 };
      const circulating = (row.coins || 0) + (row.bank || 0);
      const avg = row.hunters ? Math.floor(circulating / row.hunters) : 0;

      await reply(
        `🌐 iKON CITY GDP\n`
        + '· · · · · · ·\n'
        + `💵 Loose K-Cash: ${kc(row.coins)}\n`
        + `🏦 Vaulted: ${kc(row.bank)}\n`
        + `💠 Total in circulation: ${kc(circulating)}\n`
        + `👥 Hunters: ${Number(row.hunters).toLocaleString('en-US')}\n`
        + `📊 Average net worth: ${kc(avg)}\n`
        + `👑 Tycoons (100k+): ${Number(row.rich).toLocaleString('en-US')}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // NETWORTH — full wealth breakdown
  // ─────────────────────────────────────────────────────────
  {
    name: 'networth',
    aliases: ['worth', 'wealth'],
    category: 'economy',
    description: '💎 Full wealth breakdown — wallet, vault, gear, businesses, properties',
    usage: '!networth',
    hint: 'Adds up everything you own: coins, vault, inventory resale value, business income, property income.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'networth', async () => {
      await react('💎');

      const wallet = clamp(userDoc.coins || 0);
      const vault = clamp(userDoc.bank || 0);
      const inv = await getInv(userDoc.uid);
      const gearValue = invValue(inv);

      const bizIncome = await collectBiz(userDoc);
      const propIncome = await collectProp(userDoc);
      const bizRate = await bizIncomeOfAll(userDoc);
      const propRate = await propIncomeOfAll(userDoc);

      const tier = wallet + vault >= 1000000000 ? 'LEGEND'
        : wallet + vault >= 250000000 ? 'TYCOON'
          : wallet + vault >= 50000000 ? 'ELITE' : 'STREET';

      const total = wallet + vault + gearValue;

      await reply(
        `💎 NET WORTH\n`
        + '· · · · · · ·\n'
        + `👛 Wallet: ${kc(wallet)}\n`
        + `🔐 Vault: ${kc(vault)}\n`
        + `🎒 Gear (resale): ${kc(gearValue)}\n`
        + `🏢 Biz income: ${kc(bizRate)}/cycle`
        + ` (collected ${kc(bizIncome)} this check)\n`
        + `🏠 Prop income: ${kc(propRate)}/day`
        + ` (collected ${kc(propIncome)} this check)\n\n`
        + `Tier: ${tier} · Level ${Number(userDoc.level || 1)}\n`
        + `💠 Total: ${kc(total)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 36
  // ─────────────────────────────────────────────────────────
  {
    name: 'lottery',
    aliases: ['lotto'],
    category: 'economy',
    description: '🎫 iKON Lottery — instant or 2-hour scheduled draw',
    usage: '!lottery [buy <count> | check | history | jackpot | mode <instant|scheduled> | draw]',
    hint: 'Tickets are 500 each. Instant mode draws on every buy; scheduled mode draws every 2 hours. `!lottery check/history/jackpot/mode/draw` for more.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, config, api }) => guard(reply, event.messageID, 'lottery', async () => {
      await react('🎫');
      if (!mongo.isReady()) {
        await reply('📖 The city grid is down right now — the lottery board is unavailable.', event.messageID);
        return;
      }
      let group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) {
        try { group = await Group.create({ tid: String(event.threadID) }); }
        catch (e) { await reply('❌ No arcade record for this chat yet.', event.messageID); return; }
      }

      const sub = (args[0] || '').toLowerCase();

      // Defensive initialization: ensure lottery object exists
      // (handles edge case where Group was created before lottery field was added)
      if (!group.lottery) {
        group.lottery = { pot: 0, tickets: [], endsAt: null, lastDrawAt: null, lastWinner: { uid: '', name: '', amount: 0 } };
      }

      // ── buy tickets ──────────────────────────────────
      if (sub === 'buy') {
        // Settle any previous draw first so the pot a hunter just
        // joined is the live one, and every buy is an instant draw.
        let settled = null;
        try { settled = await settleLottery(group); } catch { settled = null; }
        if (settled) {
          await reply(
            `🎫 **PREVIOUS DRAW**\n`
            + '· · · · · · ·\n'
            + `🏆 ${settled.winName} takes the ${kc(settled.pot)} pot${settled.full ? ' — the board was full' : ''}!\n`,
            event.messageID,
          );
        }

        const count = Math.min(amountArg(args.slice(1), 1), LOTTERY_MAX_BUY);
        const cost = LOTTERY_PRICE * count;
        if (cost > (userDoc.coins || 0)) {
          await reply(`❌ ${count} ticket${count === 1 ? '' : 's'} cost ${kc(cost)} and you have ${kc(userDoc.coins)}.`, event.messageID);
          return;
        }

        await debit(userDoc, cost, 'lottery_buy', { count, cost });

        const lot = group.lottery;
        lot.pot = clamp(lot.pot) + cost;
        let mine = (lot.tickets || []).find((t) => String(t.uid) === String(userDoc.uid));
        if (!mine) {
          mine = { uid: String(userDoc.uid), name: userDoc.name, count: 0 };
          lot.tickets = lot.tickets || [];
          lot.tickets.push(mine);
        }
        mine.count = clamp(mine.count) + count;
        const mineCount = mine.count;
        await save(group);

        // INSTANT DRAW — no waiting for the hour.
        const result = await settleLottery(group);
        const won = result && String(result.winUid) === String(userDoc.uid);

        if (result) {
          await reply(
            `🎫 LOTTERY DRAW — INSTANT RESULT\n`
            + '· · · · · · ·\n'
            + `🎟️ Your tickets: ${mineCount}\n`
            + `💰 Pot: ${kc(result.pot)}\n`
            + `${won ? '🏆 YOU WON ' + kc(result.pot) : '🏆 ' + result.winName + ' won the ' + kc(result.pot) + ' pot.'}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
        } else {
          await reply(
            `🎫 LOTTERY TICKETS BOUGHT\n`
            + '· · · · · · ·\n'
            + `Bought ${count} ticket${count === 1 ? '' : 's'} for ${kc(cost)}.\n`
            + `💰 Pot: ${kc(lot.pot)}\n`
            + `🎟️ Your tickets: ${mineCount}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
            event.messageID,
          );
        }
        return;
      }

      // ── check tickets / board ────────────────────────
      if (sub === 'check' || sub === '') {
        const lot = group.lottery;
        const total = (lot.tickets || []).reduce((s, t) => s + (t.count || 0), 0);
        const mine = (lot.tickets || []).find((t) => String(t.uid) === String(userDoc.uid));

        const lines = [
          `🎫 **iKON LOTTERY**`,
          '· · · · · · ·',
          `💰 Pot: ${kc(lot.pot || 0)}`,
          `🎫 Tickets sold: ${total}${total >= LOTTERY_MAX_TICKETS ? ' — board full' : ''}`,
          `🎟️ Your tickets: ${mine ? mine.count : 0}`,
        ];
        if (lot.lastWinner && lot.lastWinner.uid) {
          const won = String(lot.lastWinner.uid) === String(userDoc.uid);
          lines.push(
            won
              ? `🏆 You won the last draw: ${kc(lot.lastWinner.amount)}!`
              : `🏆 Last draw: ${lot.lastWinner.name} won ${kc(lot.lastWinner.amount)}`,
          );
        }
        lines.push(
          `🛒 \`${config.PREFIX}lottery buy <count>\` — ${kc(LOTTERY_PRICE)} a ticket, max ${LOTTERY_MAX_BUY}`,
          `📖 ${story()}`,
        );
        await reply(lines.join('\n'), event.messageID);
        return;
      }


      // ── history ──────────────────────────────────────
      if (sub === 'history') {
        const lot = group.lottery;
        const hist = (lot.history || []).slice(-5).reverse();
        const lines = ['🎫 **LOTTERY HISTORY**', '· · · · · · ·'];
        if (!hist.length) lines.push('No draws yet.');
        for (const h of hist) lines.push('🏆 ' + (h.name || '?') + ' won ' + kc(h.amount) + ' K-Cash');
        await reply(lines.join('\n'), event.messageID);
        return;
      }

      // ── jackpot ──────────────────────────────────────
      if (sub === 'jackpot') {
        const lot = group.lottery;
        const total = (lot.tickets || []).reduce((s, t) => s + (t.count || 0), 0);
        await reply('🎫 **JACKPOT**\n· · · · · · ·\n💰 Pot: ' + kc(lot.pot || 0) + '\n🎫 Tickets: ' + total + '\nMode: ' + (lot.mode || 'instant'), event.messageID);
        return;
      }

      // ── mode toggle ──────────────────────────────────
      if (sub === 'mode') {
        const m = (args[1] || '').toLowerCase();
        if (m !== 'instant' && m !== 'scheduled') {
          await reply('❌ Usage: !lottery mode <instant|scheduled>', event.messageID);
          return;
        }
        group.lottery.mode = m;
        await save(group);
        await reply('🎫 Lottery mode set to ' + m + '.', event.messageID);
        return;
      }

      // ── force draw ───────────────────────────────────
      if (sub === 'draw') {
        const result = await settleLottery(group);
        if (!result) {
          await reply('🎫 No tickets sold — nothing to draw.', event.messageID);
          return;
        }
        await reply('🎫 **DRAW**\n· · · · · · ·\n🏆 ' + result.winName + ' won ' + kc(result.pot) + ' K-Cash!', event.messageID);
        return;
      }


      // ── history ──────────────────────────────────────
      if (sub === 'history') {
        const lot = group.lottery;
        const hist = (lot.history || []).slice(-5).reverse();
        const lines = ['🎫 **LOTTERY HISTORY**', '· · · · · · ·'];
        if (!hist.length) lines.push('No draws yet.');
        for (const h of hist) lines.push('🏆 ' + (h.name || '?') + ' won ' + kc(h.amount) + ' K-Cash');
        await reply(lines.join('\n'), event.messageID);
        return;
      }

      // ── jackpot ──────────────────────────────────────
      if (sub === 'jackpot') {
        const lot = group.lottery;
        const total = (lot.tickets || []).reduce((s, t) => s + (t.count || 0), 0);
        await reply('🎫 **JACKPOT**\n· · · · · · ·\n💰 Pot: ' + kc(lot.pot || 0) + '\n🎫 Tickets: ' + total + '\nMode: ' + (lot.mode || 'instant'), event.messageID);
        return;
      }

      // ── mode toggle ──────────────────────────────────
      if (sub === 'mode') {
        const m = (args[1] || '').toLowerCase();
        if (m !== 'instant' && m !== 'scheduled') {
          await reply('❌ Usage: !lottery mode <instant|scheduled>', event.messageID);
          return;
        }
        group.lottery.mode = m;
        await save(group);
        await reply('🎫 Lottery mode set to ' + m + '.', event.messageID);
        return;
      }

      // ── force draw ───────────────────────────────────
      if (sub === 'draw') {
        const result = await settleLottery(group);
        if (!result) {
          await reply('🎫 No tickets sold — nothing to draw.', event.messageID);
          return;
        }
        await reply('🎫 **DRAW**\n· · · · · · ·\n🏆 ' + result.winName + ' won ' + kc(result.pot) + ' K-Cash!', event.messageID);
        return;
      }

      // ── unknown subcommand ───────────────────────────
      await reply(
        `❌ Unknown lottery command \`${sub}\`.\n`
        + `🛒 \`${config.PREFIX}lottery buy <count>\` — buy tickets (${kc(LOTTERY_PRICE)} each, max ${LOTTERY_MAX_BUY})\n`
        + `🔍 \`${config.PREFIX}lottery check\` — view your tickets and recent rewards`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // 37
  // ─────────────────────────────────────────────────────────
  {
    name: 'crate',
    aliases: ['crates', 'box'],
    category: 'economy',
    description: '🎁 iKON Crates — buy a box, roll a random item off a rarity shelf',
    usage: '!crate [open <type>]',
    hint: 'Every crate opens straight into your inventory. Rarer crates reach rarer shelves.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, config, api }) => guard(reply, event.messageID, 'crate', async () => {
      await react('🎁');
      const sub = (args[0] || '').toLowerCase();

      // ── open a crate ─────────────────────────────────
      if (sub === 'open') {
        const type = String(args[1] || '').toLowerCase();
        const crate = CRATES[type];
        if (!crate) {
          await reply(
            `❌ No crate called \`${type}\`. Crates: ${Object.keys(CRATES).map((c) => `\`${c}\``).join(', ')}\n`
            + `🎁 \`${config.PREFIX}crate\` lists every box.`,
            event.messageID,
          );
          return;
        }
        if (crate.price > (userDoc.coins || 0)) {
          await reply(`❌ A ${crate.name} costs ${kc(crate.price)} and you have ${kc(userDoc.coins)}.`, event.messageID);
          return;
        }

        await debit(userDoc, crate.price, 'crate_open', { type, price: crate.price });

        // Roll the rarity, then a random item off that
        // shelf. A table typo falls back to the common
        // shelf rather than opening an empty box.
        const rolled = rollRarity(crate.table);
        let shelf = Object.entries(SHOP_ITEMS).filter(([, it]) => it.rarity === rolled);
        if (!shelf.length) shelf = Object.entries(SHOP_ITEMS).filter(([, it]) => it.rarity === 'common');
        const [itemId, item] = shelf[rand(0, shelf.length - 1)];

        const inv = await getInv(userDoc.uid);
        const slots = Math.min(Math.max(Number(userDoc.invSlots || 5), 5), 20);
        const alreadyOwns = (inv.items || []).some((i) => i.itemId === itemId);
        const distinctCount = (inv.items || []).length;
        if (!alreadyOwns && distinctCount >= slots) {
          await credit(userDoc, crate.price, 'crate_refund', { type, price: crate.price });
          await reply(
            `❌ Your pack is full (${distinctCount}/${slots} slots).\n`
            + `💸 Refunded ${kc(crate.price)}.\n`
            + `🎒 Buy more slots with \`!invslot\`, or discard items with \`!remove <item>\`.\n`
            + `📖 ${story()}`,
            event.messageID,
          );
          return;
        }
        await addItem(inv, itemId, 1);

        await reply(
          `🎁 ${crate.name} OPENED\n`
          + '· · · · · · ·\n'
          + `🎉 You pulled ${item.emoji} **${item.name}** — ${rarity.label(item.rarity)}\n`
          + `🗒️ ${item.desc}\n`
          + `👛 Wallet: ${kc(userDoc.coins)}\n`
          + `🎒 Check it with \`${config.PREFIX}inventory\`\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // ── the shelves ──────────────────────────────────
      const lines = Object.entries(CRATES).map(([key, crate]) => {
        const weight = crate.table.reduce((s, [, w]) => s + w, 0);
        const odds = crate.table.map(([rk, w]) => `${rarity.symbol(rk)} ${Math.round((w / weight) * 100)}%`).join(' ');
        return `${crate.emoji} **${crate.name}** — ${kc(crate.price)}\n   ${crate.desc}\n   ${odds}\n   \`${config.PREFIX}crate open ${key}\``;
      });
      await reply(
        `🎁 **iKON CRATES** — ${Object.keys(CRATES).length} boxes\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n\n')}\n`
        + '· · · · · · ·\n'
        + `🎒 Every crate opens straight into your inventory.\n`
        + `⚖️ Resale is 60% — the market is greedy, but slightly less so.`,
        event.messageID,
      );
    }),
  },
// ───────────────────────────────────────────────────────────
  // 36$  — wealth card (picture of your treasury)
  // ───────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────
  // SPLIT A BILL
  // ─────────────────────────────────────────────────────────
  {
    name: 'split',
    aliases: ['splitbill', 'splitmoney'],
    category: 'economy',
    description: '🍕 Split a bill — `!split 50,000 @Alice @Bob` pays everyone their share',
    usage: '!split <amount> <user> [user...]',
    hint: 'You pay the whole amount and the bot divides it. Tag the people you owe — the remainder stays with you, so nothing is ever created.',
    cooldown: 15,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'split', async () => {
      await react('🍕');
      const amount = amountArg(args, 0);
      if (amount <= 0) {
        await reply('❌ Usage: `!split <amount> <user> [user...]`\nExample: `!split 500 @Alice @Bob`', event.messageID);
        return;
      }
      if (amount > (userDoc.coins || 0)) {
        await reply(`❌ You only have ${kc(userDoc.coins)} in your wallet.`, event.messageID);
        return;
      }

      // Who is being split with. Names typed after the amount come first
      // (a name can hold a space, so the resolver reports how many tokens it
      // ate), then anybody tagged on the message who was not named in words.
      const seen = new Set([String(userDoc.uid || event.senderID)]);
      const people = [];
      const take = (doc) => {
        const uid = String(doc.uid);
        if (seen.has(uid)) return;
        seen.add(uid);
        people.push(doc);
      };

      let pool = args.slice(1);
      while (pool.length && people.length < 10) {
        // eslint-disable-next-line no-await-in-loop
        const { target, consumed } = await userTarget.resolveArgs(pool, event, api, { doc: true, max: 3 });
        if (!target || !consumed) break;
        take(target);
        pool = pool.slice(consumed);
      }
      for (const uid of Object.keys((event && event.mentions) || {})) {
        if (people.length >= 10) break;
        // eslint-disable-next-line no-await-in-loop
        const doc = await userTarget.userDoc(uid, event, api);
        if (doc) take(doc);
      }

      if (!people.length) {
        await reply('❌ Nobody to split with. Tag somebody: `!split 500 @Alice`', event.messageID);
        return;
      }

      // You are one of the sharers, so the amount divides between you and them.
      const sharers = people.length + 1;
      const share = Math.floor(amount / sharers);

      await debit(userDoc, amount, 'split', { with: people.map((p) => p.uid) });

      const lines = [];
      for (const p of people) {
        await credit(p, share, 'split_received', { from: userDoc.uid });
        lines.push(`• ${p.name}: ${kc(share)}`);
      }
      // You are one of the sharers, so you get your own share back too — the
      // bill only ever moves the other shares out of your wallet.
      await credit(userDoc, share, 'split_received', { from: userDoc.uid });

      const rounding = amount - share * sharers;
      await reply(
        `🍕 BILL SPLIT\n`
        + '· · · · · · ·\n'
        + `${lines.join('\n')}\n`
        + `• You: ${kc(share)}${rounding ? ` — and you covered the ${kc(rounding)} rounding` : ''}\n`
        + `👛 Your wallet: ${kc(userDoc.coins)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // THE VAULT PAYS ITS 3%
  // ─────────────────────────────────────────────────────────
  {
    name: 'interest',
    aliases: ['vaultinterest', 'accrue'],
    category: 'economy',
    description: '🏦 Let the vault pay 3% a day — straight back into the vault',
    usage: '!interest',
    hint: 'Vault money is safe from robbers AND earns 3% daily, capped at 3,750,000 K-Cash. Loose wallet cash earns nothing — `!deposit` first, then `!interest` once a day.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'interest', async () => {
      await react('🏦');
      const vault = clamp(userDoc.bank);
      if (vault <= 0) {
        await reply('❌ Your vault is empty. Move cash into it with `!deposit` first.', event.messageID);
        return;
      }

      const last = userDoc.timers && userDoc.timers.interest
        ? new Date(userDoc.timers.interest).getTime() : 0;
      const left = last ? Math.max(0, last + 86400000 - Date.now()) : 0;
      if (left > 0) {
        const hours = Math.floor(left / 3600000);
        const mins = Math.floor((left % 3600000) / 60000);
        await reply(
          `⏳ The vault pays once a day.\n`
          + '· · · · · · ·\n'
          + `🕐 Come back in ${hours ? `${hours}h ` : ''}${mins}m.\n`
          + `🔐 Vault: ${kc(vault)}`,
          event.messageID,
        );
        return;
      }

      // 3% a day, capped so a whale vault cannot print money forever.
      const earned = Math.min(Math.floor(vault * INTEREST_RATE), INTEREST_CAP);
      if (earned <= 0) {
        await reply(`❌ ${kc(vault)} is too small to pay interest. Put more in first.`, event.messageID);
        return;
      }

      userDoc.bank = vault + earned;
      if (!userDoc.timers) userDoc.timers = {};
      userDoc.timers.interest = new Date();
      await save(userDoc);
      await ledger(userDoc.uid, 'interest', earned, userDoc.bank, { rate: 0.03 });

      await reply(
        `🏦 VAULT PAID OUT\n`
        + '· · · · · · ·\n'
        + `📈 Earned: ${kc(earned)} (3%)\n`
        + `🔐 Vault: ${kc(vault)} → ${kc(userDoc.bank)}\n`
        + '📖 Back tomorrow for another 3%.\n'
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // ROB — risky street hustle, vault is secure
  // ─────────────────────────────────────────────────────────
  {
    name: 'rob',
    aliases: ['steal', 'mug'],
    category: 'economy',
    description: '🔪 Rob another hunter — 40% chance, vault is secure',
    usage: '!rob @user',
    hint: 'Mention someone and try to take a cut of their wallet. Vault money is safe. Fail and you pay a fine.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'rob', async () => {
      await react('🔪');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'stats') {
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {};
        await reply(`🔪 **ROB STATS**
· · · · · · ·
Rob attempts: ${userDoc.rpg.stats.robCount || 0}
Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }
      if (!mongo.isReady()) {
        await reply('📖 The city grid is down — the streets are quiet.', event.messageID);
        return;
      }

      // Resolve the target from a mention or name.
      const victim = await resolveTarget(args[0] || '', event, api);
      if (!victim) {
        await reply('❌ Who are you robbing? Mention them: `!rob @user`', event.messageID);
        return;
      }
      if (String(victim.uid) === String(userDoc.uid)) {
        await reply('🙃 Robbing yourself is pointless. Pick somebody else.', event.messageID);
        return;
      }

      const theirWallet = clamp(victim.coins || 0);
      if (theirWallet <= 0) {
        await reply(`💸 ${victim.name} is running on empty — nothing in their wallet to take.`, event.messageID);
        return;
      }

      // 40% success. Fail means a fine.
      if (Math.random() < 0.4) {
        // Success: take 25% of their wallet, capped at 7,500.
        const take = Math.min(Math.floor(theirWallet * 0.25), 7500);
        if (take <= 0) {
          await reply(`💸 ${victim.name} has too little on them to make it worth the risk.`, event.messageID);
          return;
        }

        await debit(victim, take, 'rob:lost', { by: userDoc.uid });
        await credit(userDoc, take, 'rob:won', { from: victim.uid });

        await reply(
          `🔪 **Clean getaway.**\n`
          + '· · · · · · ·\n'
          + `💰 You took ${kc(take)} from ${victim.name}'s wallet.\n`
          + `👛 Your wallet: ${kc(userDoc.coins)}\n`
          + `💸 Their wallet: ${kc(victim.coins)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
          event.messageID,
        );
        return;
      }

      // Failure: pay a 750 fine.
      const fine = 750;
      if ((userDoc.coins || 0) < fine) {
        await reply(`❌ Robbing costs ${kc(fine)} up front and you only have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }

      await debit(userDoc, fine, 'rob:fine', { target: victim.uid });
      await reply(
        `🥷 **Caught.** ${victim.name}'s crew spotted you.\n`
        + '· · · · · · ·\n'
        + `💸 Fined ${kc(fine)}.\n`
        + `👛 Your wallet: ${kc(userDoc.coins)}\n`
        + `🔐 Their vault stayed safe.\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // BUSINESSES — buy, upgrade and collect passive income
  // ─────────────────────────────────────────────────────────
  {
    name: 'bizlist',    aliases: [],
    category: 'business',
    description: '🏢 Businesses for sale — buy and earn passive income',
    usage: '!bizlist',
    hint: 'See every business you can buy. Each pays out every 12 hours.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizlist', async () => {
      await react('🏢');
      const list = Object.entries(BUSINESSES).map(([id, b]) => {
        const owned = findBiz(userDoc, id);
        return `${b.emoji} **${b.name}** — ${kc(b.price)} · +${kc(bizIncomeOf({ id, level: 1, upgrades: [] }, b.income))}/${b.cycleHours}h${owned ? ` (L${owned.level} ✅)` : ''}`;
      }).join('\n');
      await reply(
        `🏢 **Businesses for sale**\n` + '· · · · · · ·\n' + list + '\n\n'
        + 'Buy with `!bizbuy <name>`. Collect with `!bizcollect`. Upgrade with `!bizupgrade <name>`.',
        event.messageID,
      );
    }),
  },
  {
    name: 'bizbuy',    aliases: ['buybusiness'],
    category: 'business',
    description: '🏢 Buy a business — passive income every 12 hours',
    usage: '!bizbuy <name>',
    hint: 'Pick a business from !bizlist. It pays out on a timer; collect with !bizcollect.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizbuy', async () => {
      await react('🏢');
      const key = findCatalogBiz(args.slice(0).join(' '));
      const biz = key ? BUSINESSES[key] : null;
      if (!biz) {
        await reply(`❌ No such business. \`!bizlist\` to see what's for sale.`, event.messageID);
        return;
      }
      if (findBiz(userDoc, key)) {
        await reply(`🏢 You already own the ${biz.name}. Upgrade it with !bizupgrade "${key}".`, event.messageID);
        return;
      }
      const price = clamp(biz.price);
      if ((userDoc.coins || 0) < price) {
        await reply(`❌ You need ${kc(price)} to buy the ${biz.name}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      const owned = initBiz(userDoc).owned.map((b) => b.id);
      const req = meetsRequirements(userDoc, key, owned);
      if (!req.ok) {
        await reply(`❌ ${req.reason}`, event.messageID);
        return;
      }
      await debit(userDoc, price, 'biz_buy', { biz: key, name: biz.name });
      initBiz(userDoc).owned.push({
        id: key, level: 1, income: biz.income, lastCollect: new Date(), upgrades: [], employees: 0,
      });
      await save(userDoc);
      await reply(
        `🏢 **${biz.name}** purchased!\n` + '· · · · · · ·\n'
        + `💸 Cost: ${kc(price)}\n`
        + `💰 Income: +${kc(bizIncomeOf({ id: key, level: 1, upgrades: [] }, biz.income))} every ${biz.cycleHours} hours\n`
        + `📖 Collect with !bizcollect`,
        event.messageID,
      );
    }),
  },
  {
    name: 'bizinfo',    aliases: ['mybiz'],
    category: 'business',
    description: '🏢 View your businesses and their income',
    usage: '!bizinfo',
    hint: 'See what you own, what level each is at, and when income is ready to collect.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizinfo', async () => {
      await react('🏢');
      const b = initBiz(userDoc);
      if (!b.owned.length) {
        await reply('🏢 You own no businesses yet. \`!bizlist\` to buy one.', event.messageID);
        return;
      }
      const now = Date.now();
      const lines = b.owned.map((biz) => {
        const data = BUSINESSES[biz.id];
        if (!data) return '';
        const last = biz.lastCollect ? new Date(biz.lastCollect).getTime() : 0;
        const cycleMs = data.cycleHours * 60 * 60 * 1000;
        const ready = now - last >= cycleMs;
        const levelMult = 1 + (biz.level - 1) * 0.2;
        const upgradeMult = (biz.upgrades || []).reduce((m, u) => m * (BIZ_UPGRADES[u] ? BIZ_UPGRADES[u].incomeMult * UPGRADE_INCOME_MULT : 1), 1);
        const income = bizIncomeOf(biz, data.income);
        return `${data.emoji} **${data.name}** L${biz.level} · +${kc(income)}/${data.cycleHours}h · ${ready ? '✅ Ready' : '⏳ Collecting'}`;
      }).filter(Boolean).join('\n');
      await reply(
        `🏢 **Your Businesses**\n` + '· · · · · · ·\n' + lines + '\n\n'
        + 'Collect with `!bizcollect`. Upgrade with `!bizupgrade <name>`.',
        event.messageID,
      );
    }),
  },
  {
    name: 'bizcollect',    aliases: ['collectbiz'],
    category: 'business',
    description: '💰 Collect income from your businesses',
    usage: '!bizcollect [name]',
    hint: 'Pick up ready business income. Without a name, collects from all businesses. With a name, collects from that business only. If !payday was already used today, it reports that today was claimed instead of paying again.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizcollect', async () => {
      await react('💰');
      const b = initBiz(userDoc);
      if (!b.owned.length) {
        await reply('🏢 You own no businesses yet. \`!bizlist\` to buy one.', event.messageID);
        return;
      }
      if (paydayClaimedToday(userDoc)) {
        await reply(
          `💰 Business income was already claimed today with \`!payday\`.\n`
          + `🕒 This payday reset every business timer; try again after the next payday.`,
          event.messageID,
        );
        return;
      }
      const now = Date.now();
      const targets = args.length
        ? [findBiz(userDoc, args.slice(0).join(' ').toLowerCase())].filter(Boolean)
        : b.owned;
      if (args.length && !targets.length) {
        await reply(`❌ You don't own a business named \`${args.slice(0).join(' ')}\`. \`!bizinfo\` lists yours.`, event.messageID);
        return;
      }
      const r = await collectOwned(userDoc, targets, { save, ledger, clamp }, {
        perHour: (d) => d.cycleHours,
        source: 'businesses',
        ledgerAction: 'biz_income',
      });
      if (r.total <= 0) {
        await reply('💰 Nothing ready to collect yet. Your businesses are still cooking.', event.messageID);
        return;
      }
      await reply(
        `💰 **Business income collected: ${kc(r.total)}**\n` + '· · · · · · ·\n'
        + `🏢 Businesses: ${num(r.collected)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n` + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },
  {
    name: 'bizupgrade',    aliases: ['upgradebiz', 'expandbiz', 'bizexpansion'],
    category: 'business',
    description: '🔧 Upgrade a business — more income per cycle',
    usage: '!bizupgrade <name>',
    hint: 'Pick Security, Marketing or Equipment. Each raises income and costs more each time.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizupgrade', async () => {
      await react('🔧');
      await collectBiz(userDoc);
      // Last arg may be an upgrade type (security/marketing/equipment); everything
      // before it is the (possibly multi-word) business name/id.
      const upgradeTypes = Object.keys(BIZ_UPGRADES);
      let requestedUpgrade = null;
      let nameArgs = args;
      if (args.length > 0 && upgradeTypes.includes(String(args[args.length - 1]).toLowerCase())) {
        requestedUpgrade = String(args[args.length - 1]).toLowerCase();
        nameArgs = args.slice(0, -1);
      }
      const id = nameArgs.slice(0).join(' ').toLowerCase();
      const plan = planUpgrade('biz', userDoc, id, requestedUpgrade);
      if (!plan.ok) {
        if (plan.error === 'not_owned') {
          await reply(`❌ You don't own that business. \`!bizinfo\` to see what you own.`, event.messageID);
        } else if (plan.error === 'fully_upgraded') {
          await reply(`🏢 ${plan.name} is fully upgraded.`, event.messageID);
        } else if (plan.error === 'already_has') {
          await reply(`🏢 You already have ${BIZ_UPGRADES[plan.upgrade].name}.\n💡 Available upgrades: ${plan.available.map((u) => BIZ_UPGRADES[u].name).join(', ')}`, event.messageID);
        } else {
          await reply('❌ Unknown business. `!bizlist` shows what is for sale.', event.messageID);
        }
        return;
      }
      if ((userDoc.coins || 0) < plan.cost) {
        await reply(`❌ Upgrading to ${plan.up.name} costs ${kc(plan.cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      const beforeBiz = plan.before;
      const { after: afterIncome } = await applyUpgrade(userDoc, plan, { debit, save });
      await reply(
        `🔧 **${plan.data.name}** upgraded — ${plan.up.emoji} ${plan.up.name}!\n` + '· · · · · · ·\n'
        + `💸 Cost: ${kc(plan.cost)}\n`
        + `📈 Now Level ${plan.owned.level}\n`
        + `💰 Income: +${kc(afterIncome)} every ${plan.data.cycleHours} hours (was +${kc(beforeBiz)})\n`
        + `🧾 Upgrade bonus: +${Math.floor((plan.up.incomeMult - 1) * 100)}% income${plan.up.desc ? ` — ${plan.up.desc}` : ''}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // PROPERTIES — real estate you can own
  // ─────────────────────────────────────────────────────────
  {
    name: 'proplist',    aliases: ['properties', 'prop'],
    category: 'business',
    description: '🏠 Properties for sale — real estate with daily income',
    usage: '!proplist',
    hint: 'Buy real estate. Each property pays daily income. Collect with !propcollect.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'proplist', async () => {
      await react('🏠');
      const list = Object.entries(PROPERTIES).map(([id, p]) => {
        const owned = findProp(userDoc, id);
        return `${p.emoji} **${p.name}** — ${kc(p.price)} · +${kc(bizIncomeOf({ id, level: 1, upgrades: [] }, p.income))}/day${owned ? ` (L${owned.level} ✅)` : ''}`;
      }).join('\n');
      await reply(
        `🏠 **Properties for sale**\n` + '· · · · · · ·\n' + list + '\n\n'
        + 'Buy with `!propbuy <name>`. Collect with `!propcollect`.',
        event.messageID,
      );
    }),
  },
  {
    name: 'propbuy',    aliases: ['buyproperty'],
    category: 'business',
    description: '🏠 Buy a property — daily passive income',
    usage: '!propbuy <name>',
    hint: 'Pick a property from !proplist. It pays daily; collect with !propcollect.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'propbuy', async () => {
      await react('🏠');
      const key = findCatalogProp(args.slice(0).join(' '));
      const prop = key ? PROPERTIES[key] : null;
      if (!prop) {
        await reply(`❌ No such property. \`!proplist\` to see what's for sale.`, event.messageID);
        return;
      }
      if (findProp(userDoc, key)) {
        await reply(`🏠 You already own the ${prop.name}.`, event.messageID);
        return;
      }
      const price = clamp(prop.price);
      if ((userDoc.coins || 0) < price) {
        await reply(`❌ You need ${kc(price)} to buy the ${prop.name}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      const bizOwned = initBiz(userDoc).owned.map((b) => b.id);
      const propOwned = initProp(userDoc).owned.map((p) => p.id);
      const req = meetsRequirements(userDoc, key, [...bizOwned, ...propOwned]);
      if (!req.ok) {
        await reply(`❌ ${req.reason}`, event.messageID);
        return;
      }
      await debit(userDoc, price, 'prop_buy', { prop: key, name: prop.name });
      initProp(userDoc).owned.push({
        id: key, level: 1, income: prop.income, lastCollect: new Date(), upgrades: [], employees: 0,
      });
      await save(userDoc);
      await reply(
        `🏠 **${prop.name}** purchased!\n` + '· · · · · · ·\n'
        + `💸 Cost: ${kc(price)}\n`
        + `💰 Income: +${kc(bizIncomeOf({ id: key, level: 1, upgrades: [] }, prop.income))} per day\n`
        + `📖 Collect with !propcollect`,
        event.messageID,
      );
    }),
  },
  {
    name: 'propcollect',    aliases: ['collectprop'],
    category: 'business',
    description: '💰 Collect income from your properties',
    usage: '!propcollect [name]',
    hint: 'Pick up ready property income. Without a name, collects from all properties. With a name, collects from that property only. If !payday was already used today, it reports that today was claimed instead of paying again.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'propcollect', async () => {
      await react('💰');
      const p = initProp(userDoc);
      if (!p.owned.length) {
        await reply('🏠 You own no properties yet. \`!proplist\` to buy one.', event.messageID);
        return;
      }
      if (paydayClaimedToday(userDoc)) {
        await reply(
          `🏠 Property income was already claimed today with \`!payday\`.\n`
          + `🕒 This payday reset every property timer; try again after the next payday.`,
          event.messageID,
        );
        return;
      }
      const targets = args.length
        ? [findProp(userDoc, args.slice(0).join(' ').toLowerCase())].filter(Boolean)
        : p.owned;
      if (args.length && !targets.length) {
        await reply(`❌ You don't own a property named \`${args.slice(0).join(' ')}\`. \`!propinfo\` lists yours.`, event.messageID);
        return;
      }
      const r = await collectOwned(userDoc, targets, { save, ledger, clamp }, {
        perHour: () => 24,
        source: 'properties',
        ledgerAction: 'prop_income',
      });
      if (r.total <= 0) {
        await reply('💰 Nothing ready to collect yet. Your properties are still earning.', event.messageID);
        return;
      }
      await reply(
        `💰 **Property income collected: ${kc(r.total)}**\n` + '· · · · · · ·\n'
        + `🏠 Properties: ${num(r.collected)}\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n` + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },
  {
    name: 'propupgrade',    aliases: ['upgradeprop'],
    category: 'business',
    description: '🔧 Upgrade a property — more income per day',
    usage: '!propupgrade <name> [type]',
    hint: 'Pick Security, Marketing or Equipment. Each raises income and costs more each time. Use !propinfo to see what you own.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'propupgrade', async () => {
      await react('🔧');
      const upgradeTypes = Object.keys(BIZ_UPGRADES);
      let requestedUpgrade = null;
      let nameArgs = args;
      if (args.length > 0 && upgradeTypes.includes(String(args[args.length - 1]).toLowerCase())) {
        requestedUpgrade = String(args[args.length - 1]).toLowerCase();
        nameArgs = args.slice(0, -1);
      }
      const id = nameArgs.slice(0).join(' ').toLowerCase();
      const plan = planUpgrade('prop', userDoc, id, requestedUpgrade);
      if (!plan.ok) {
        if (plan.error === 'not_owned') {
          await reply(`❌ You don't own that property. \`!propinfo\` to see what you own.`, event.messageID);
        } else if (plan.error === 'fully_upgraded') {
          await reply(`🏠 ${plan.name} is fully upgraded.`, event.messageID);
        } else if (plan.error === 'already_has') {
          await reply(`🏠 You already have ${BIZ_UPGRADES[plan.upgrade].name}.\n💡 Available upgrades: ${plan.available.map((u) => BIZ_UPGRADES[u].name).join(', ')}`, event.messageID);
        } else {
          await reply('❌ Unknown property. `!proplist` shows what is for sale.', event.messageID);
        }
        return;
      }
      if ((userDoc.coins || 0) < plan.cost) {
        await reply(`❌ Upgrading to ${plan.up.name} costs ${kc(plan.cost)}. You have ${kc(userDoc.coins)}.`, event.messageID);
        return;
      }
      const beforeProp = plan.before;
      const { after: afterIncome } = await applyUpgrade(userDoc, plan, { debit, save });
      await reply(
        `🔧 **${plan.data.name}** upgraded — ${plan.up.emoji} ${plan.up.name}!\n` + '· · · · · · ·\n'
        + `💸 Cost: ${kc(plan.cost)}\n`
        + `📈 Now Level ${plan.owned.level}\n`
        + `💰 Income: +${kc(afterIncome)} per day (was +${kc(beforeProp)})\n`
        + `🧾 Upgrade bonus: +${Math.floor((plan.up.incomeMult - 1) * 100)}% income${plan.up.desc ? ` — ${plan.up.desc}` : ''}`,
        event.messageID,
      );
    }),
  },
  {
    name: 'propinfo',    aliases: ['myprop'],
    category: 'business',
    description: '🏠 View your properties and their income',
    usage: '!propinfo',
    hint: 'See what real estate you own and when income is ready.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'propinfo', async () => {
      await react('🏠');
      const p = initProp(userDoc);
      if (!p.owned.length) {
        await reply('🏠 You own no properties yet. \`!proplist\` to buy one.', event.messageID);
        return;
      }
      const now = Date.now();
      const lines = p.owned.map((prop) => {
        const data = PROPERTIES[prop.id];
        if (!data) return `${prop.id} L${prop.level} · unknown catalogue entry`;
        const last = prop.lastCollect ? new Date(prop.lastCollect).getTime() : 0;
        const cycleMs = 24 * 60 * 60 * 1000;
        const ready = now - last >= cycleMs;
        const income = bizIncomeOf(prop, data.income);
        return `${data.emoji} ${data.name} L${prop.level} · +${kc(income)}/day · ${ready ? '✅ Ready' : '⏳ Earning'}`;
      }).join('\n');
      await reply(
        `🏠 **Your Properties**\n` + '· · · · · · ·\n' + lines + '\n\n'
        + 'Collect with `!propcollect`.',
        event.messageID,
      );
    }),
  },
  {
    name: 'propstatus',    aliases: ['propready'],
    category: 'business',
    description: '🏠 What property income is ready to collect right now',
    usage: '!propstatus',
    hint: 'Reads your properties without paying out: shows each one, its rate, and whether the daily timer has come round. `!propcollect` then takes the ready ones.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'propstatus', async () => {
      await react('🏠');
      const p = initProp(userDoc);
      if (!p.owned.length) {
        await reply('🏠 You own no properties yet. `!proplist` to buy one.', event.messageID);
        return;
      }
      const now = Date.now();
      const cycleMs = 24 * 60 * 60 * 1000;
      const lines = p.owned.map((prop) => {
        const data = PROPERTIES[prop.id];
        if (!data) return `${prop.id} L${prop.level} · unknown catalogue entry`;
        const last = prop.lastCollect ? new Date(prop.lastCollect).getTime() : 0;
        const ready = now - last >= cycleMs;
        const income = bizIncomeOf(prop, data.income);
        return `${data.emoji} ${data.name} L${prop.level} · +${kc(income)}/day · ${ready ? '✅ Ready to collect' : `⏳ in ${fmt.dur(cycleMs - (now - last))}`}`;
      });
      const ready = p.owned.filter((prop) => {
        const last = prop.lastCollect ? new Date(prop.lastCollect).getTime() : 0;
        return now - last >= cycleMs;
      });
      const readyIncome = ready.reduce((s, prop) => {
        const data = PROPERTIES[prop.id];
        return s + (data ? bizIncomeOf(prop, data.income) : 0);
      }, 0);
      await reply(
        `🏠 **PROPERTY INCOME**\n` + '· · · · · · ·\n' + lines.join('\n') + '\n\n'
        + `✅ Ready now: ${num(ready.length)} of ${num(p.owned.length)}\n`
        + `💰 Collect with \`!propcollect\`${ready.length ? ` (up to ${kc(readyIncome)})` : ''}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },
  {
    name: 'bizstatus',    aliases: ['bizready'],
    category: 'business',
    description: '🏢 What business income is ready to collect right now',
    usage: '!bizstatus',
    hint: 'Reads your businesses without paying out: shows each one, its rate, and whether the 12-hour timer has come round. `!bizcollect` then takes the ready ones.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bizstatus', async () => {
      await react('🏢');
      const b = initBiz(userDoc);
      if (!b.owned.length) {
        await reply('🏢 You own no businesses yet. `!bizlist` to buy one.', event.messageID);
        return;
      }
      const now = Date.now();
      const lines = b.owned.map((biz) => {
        const data = BUSINESSES[biz.id];
        if (!data) return '';
        const last = biz.lastCollect ? new Date(biz.lastCollect).getTime() : 0;
        const ready = now - last >= data.cycleHours * 3600 * 1000;
        const income = bizIncomeOf(biz, data.income);
        return `${data.emoji} **${data.name}** L${biz.level} · +${kc(income)}/${data.cycleHours}h · ${ready ? '✅ Ready to collect' : `⏳ in ${fmt.dur(data.cycleHours * 3600 * 1000 - (now - last))}`}`;
      }).filter(Boolean);
      const ready = b.owned.filter((biz) => {
        const data = BUSINESSES[biz.id];
        if (!data) return false;
        const last = biz.lastCollect ? new Date(biz.lastCollect).getTime() : 0;
        return now - last >= data.cycleHours * 3600 * 1000;
      });
      await reply(
        `🏢 **BUSINESS INCOME**\n` + '· · · · · · ·\n' + lines.join('\n') + '\n\n'
        + `✅ Ready now: ${num(ready.length)} of ${num(b.owned.length)}\n`
        + `💰 Collect with \`!bizcollect\`${ready.length ? ` (up to ${kc(ready.reduce((s, biz) => s + bizIncomeOf(biz, BUSINESSES[biz.id].income), 0))})` : ''}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'stock',    aliases: ['stocks'],
    category: 'business',
    description: '📈 Buy and sell stocks — prices move every hour',
    usage: '!stock [buy|sell] <ticker> <qty>',
    hint: 'Buy low, sell high. Prices shift every hour. !stock list to see the market.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'stock', async () => {
      await react('📈');
      const cmd = String(args[0] || '').toLowerCase();
      const ticker = String(args[1] || '').toUpperCase();
      const qty = amountArg(args.slice(2), 1);
      if (!cmd || cmd === 'list') {
        await stocks.stockBoard(reply, event.messageID);
        return;
      }
      if (cmd === 'portfolio' || cmd === 'holdings') {
        await stockPortfolio(reply, userDoc, event.messageID);
        return;
      }
      if (cmd === 'buy') {
        await stockBuy(userDoc, ticker, qty, reply, event.messageID);
        return;
      }
      if (cmd === 'sell') {
        await stockSell(userDoc, ticker, qty, reply, event.messageID);
        return;
      }
      await reply(
        '❌ Usage: `!stock list` · `!stock portfolio` · `!stock buy <ticker> <qty>` · `!stock sell <ticker> <qty>`',
        event.messageID,
      );
    }),
  },

  {
    name: 'auction',
    aliases: ['bid', 'auc'],
    category: 'economy',
    description: '🔨 Auction items — bid K-Cash, highest wins',
    usage: '!auction [bid <amount>]',
    hint: 'Bid on items. Highest bidder when the timer ends wins.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'auction', async () => {
      await react('🔨');
      const sub = String((args && args[0]) || '').toLowerCase();
      const thread = String(event.threadID);
      if (!global.auctions) global.auctions = {};
      let auc = global.auctions[thread];

      if (sub === 'bid') {
        const amount = parseAmount(args[1]);
        if (!amount || amount < 1000000) { await reply('❌ Minimum bid is 1,000,000 K-Cash. `!auction bid <amount>`', event.messageID); return; }
        if (!auc) { await reply('🔨 No active auction. Start one with `!auction start`.', event.messageID); return; }
        if (amount <= (auc.highBid || 0)) { await reply('🔨 Bid must be higher than current high bid: ' + kc(auc.highBid || 0), event.messageID); return; }
        if (clamp(userDoc.coins || 0) < amount) { await reply('💸 Not enough K-Cash. Wallet: ' + kc(userDoc.coins), event.messageID); return; }
        auc.highBid = amount;
        auc.highBidder = String(userDoc.uid || event.senderID);
        auc.highBidderName = userDoc.name || 'hunter';
        await reply('🔨 **BID PLACED** — ' + userDoc.name + ' bids ' + kc(amount) + '. Current high: ' + kc(amount), event.messageID);
        return;
      }

      if (sub === 'start') {
        if (auc && auc.endsAt > Date.now()) { await reply('🔨 Auction already running. Ends in ' + Math.ceil((auc.endsAt - Date.now()) / 1000) + 's.', event.messageID); return; }
        const item = pick(['Mystery Pet Egg', 'Revive Crystal', 'Titan Stone', '50,000 K-Cash Voucher']);
        auc = { item, highBid: 1000000, highBidder: null, highBidderName: null, endsAt: Date.now() + 60000, startedBy: String(userDoc.uid) };
        global.auctions[thread] = auc;
        await reply(`🔨 **AUCTION STARTED**
· · · · · · ·
Item: ${item}
Starting bid: 10,000 K-Cash
Ends in 60s. Bid with \`!auction bid <amount>\`.`, event.messageID);
        setTimeout(async () => {
          const a = global.auctions[thread];
          if (!a || a.endsAt > Date.now()) return;
          delete global.auctions[thread];
          if (a.highBidder) {
            await reply(`🔨 **AUCTION ENDED**
🏆 Winner: ${a.highBidderName}
💰 Winning bid: ${kc(a.highBid)}
📦 Item: ${a.item}`, event.messageID);
          } else {
            await reply('🔨 **AUCTION ENDED** — no bids. Item unsold.', event.messageID);
          }
        }, 60000);
        return;
      }

      if (sub === 'status') {
        if (!auc || auc.endsAt <= Date.now()) { await reply('🔨 No active auction. Start one with `!auction start`.', event.messageID); return; }
        const left = Math.ceil((auc.endsAt - Date.now()) / 1000);
        await reply(`🔨 **AUCTION STATUS**
Item: ${auc.item}
High bid: ${kc(auc.highBid)} by ${auc.highBidderName || 'none'}
Ends in: ${left}s`, event.messageID);
        return;
      }

      await reply(`🔨 **AUCTION HOUSE**
· · · · · · ·
!auction start — start a 60s auction
!auction bid <amount> — place a bid (min 10,000)
!auction status — current high bid`, event.messageID);
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Premium coin — money exchange
  // ─────────────────────────────────────────────────────────
  {
    name: 'coin',
    aliases: ['coinbal', 'premium'],
    category: 'economy',
    description: '🪙 Check your premium coin balance and K-Cash wallet',
    usage: '!coin',
    hint: 'Shows how many premium coins you own and your K-Cash wallet. Buy more with !coinbuy, sell with !coinsell.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'coin', async () => {
      await react('🪙');
      await reply(
        `🪙 **PREMIUM COINS**\n`
        + '· · · · · · ·\n'
        + `🪙 Premium coins: ${num(clamp(userDoc.coin || 0))}\n`
        + `💰 K-Cash wallet: ${kc(clamp(userDoc.coins || 0))}\n`
        + `💱 Buy: \`!coinbuy <amount>\` (1 coin = 10,000 K-Cash)\n`
        + `💱 Sell: \`!coinsell <amount>\` (1 coin = 10,000 K-Cash)\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'coinbuy',
    aliases: ['buycoin'],
    category: 'economy',
    description: '💱 Buy premium coins with K-Cash — 10,000 K-Cash per coin',
    usage: '!coinbuy <amount>',
    hint: 'Spend K-Cash to buy premium coins. 1 coin costs 10,000 K-Cash. Minimum 1 coin.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinbuy', async () => {
      await react('💱');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!coinbuy <amount>` — amount must be at least 1 coin.', event.messageID);
        return;
      }
      const cost = amount * 10000;
      if (clamp(userDoc.coins || 0) < cost) {
        await reply(
          `💸 Buying ${amount} coin${amount > 1 ? 's' : ''} costs ${kc(cost)} K-Cash.\n`
          + `👛 You have ${kc(clamp(userDoc.coins || 0))}.\n`
          + `💡 Short ${kc(clamp(cost - (userDoc.coins || 0)))}.\n`,
          event.messageID,
        );
        return;
      }
      userDoc.coins = clamp((userDoc.coins || 0) - cost);
      userDoc.coin = clamp((userDoc.coin || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'coin:buy', -cost, clamp(userDoc.coins), { coins: amount, rate: 10000 });
      await ledger(userDoc.uid, 'coin:acquire', amount, clamp(userDoc.coin), { money: cost });

      await reply(
        `💱 **Bought ${amount} coin${amount > 1 ? 's' : ''}!**\n`
        + '· · · · · · ·\n'
        + `🪙 Coins: ${num(clamp(userDoc.coin))}\n`
        + `💰 K-Cash: ${kc(clamp(userDoc.coins))}\n`
        + `💸 Spent: ${kc(cost)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'coinsell',
    aliases: ['sellcoin'],
    category: 'economy',
    description: '💱 Sell premium coins back for money — 1 coin = 10,000 money',
    usage: '!coinsell <amount>',
    hint: 'Sell premium coins for money at the same 10,000:1 rate. Minimum 1 coin.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinsell', async () => {
      await react('💱');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!coinsell <amount>` — amount must be at least 1 coin.', event.messageID);
        return;
      }
      if (clamp(userDoc.coin || 0) < amount) {
        await reply(
          `❌ You only have ${num(clamp(userDoc.coin || 0))} coin${clamp(userDoc.coin || 0) > 1 ? 's' : ''}.\n`,
          event.messageID,
        );
        return;
      }
      const gain = amount * 10000;
      userDoc.coin = clamp((userDoc.coin || 0) - amount);
      userDoc.coins = clamp((userDoc.coins || 0) + gain);
      await save(userDoc);
      await ledger(userDoc.uid, 'coin:sell', amount, userDoc.coin, { money: gain, rate: 10000 });
      await ledger(userDoc.uid, 'coin:redeem', gain, clamp(userDoc.coins), { coins: amount });

      await reply(
        `💱 **Sold ${amount} coin${amount > 1 ? 's' : ''}!**\n`
        + '· · · · · · ·\n'
        + `🪙 Coins: ${num(clamp(userDoc.coin))}\n`
        + `💰 K-Cash: ${kc(clamp(userDoc.coins))}\n`
        + `💰 Gained: ${kc(gain)}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Premium coin — leaderboard
  // ─────────────────────────────────────────────────────────
  {
    name: 'coinleaderboard',
    aliases: ['coinlb', 'topcoin'],
    category: 'economy',
    description: '🏆 Premium coin kings, ranked on the Mint Masters canvas',
    usage: '!coinleaderboard',
    hint: 'Ranked by premium coin balance — the hardest currency in the city.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ reply, react, event, api }) => guard(reply, event.messageID, 'coinleaderboard', async () => {
      await react('🏆');
      if (!mongo.isReady()) {
        await reply('💾 The city grid is down right now.', event.messageID);
        return;
      }

      const top = await User.find({})
        .sort({ coin: -1, coins: -1 })
        .limit(10)
        .lean();

      if (!top.length || top.every((u) => clamp(u.coin || 0) <= 0)) {
        await reply('🪙 No one holds premium coins yet. Be the first with `!coinbuy`.', event.messageID);
        return;
      }

      // Build rows for canvas card
      // A stored "Facebook User" is not a name. Ask once per row before the
      // card or the text list is built, so a failed lookup cannot pin a
      // placeholder over a real hunter.
      const names = await Promise.all(top.map((u) => cards.realName(u, api)));
      const rows = top.map((u, i) => ({
        rank: i + 1,
        uid: String(u.uid),
        name: names[i] || u.name || 'Unknown',
        coin: clamp(u.coin || 0),
      }));

      const card = await cards.coinLeaderboardCard({ rows, api });
      if (card) {
        const topLine = rows[0];
        const moneyEq = topLine.coin * 10000;
        await reply({
          body: `🪙 **COIN KINGS** — ${rows.length} top premium coin holders.\n`
            + `👑 #1: ${topLine.name} — 🪙 ${num(topLine.coin)} (≈ ${kc(moneyEq)})\n`,
          attachment: { type: 'image', data: { url: card } },
        }, event.messageID);
        return;
      }

      // Text fallback when canvas is unavailable.
      const medals = ['🥇', '🥈', '🥉'];
      const lines = top.map((u, i) => {
        const name = names[i] || u.name || 'Unknown';
        const coins = clamp(u.coin || 0);
        const moneyEq = coins * 10000;
        return `${medals[i] || `${i + 1}.`} ${name} — 🪙 ${num(coins)} (≈ ${kc(moneyEq)})`;
      }).join('\n');

      await reply(
        `🏆 **PREMIUM COIN LEADERBOARD**\n`
        + '· · · · · · ·\n'
        + `${lines}\n`
        + `💱 1 coin = 10,000 money\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // General economy — bank, pay, and the casino block. Payday and the city
  // loan are business-deck commands: they pay out of, or against, business
  // income, so they live with the empire rather than the treasury.
  // ─────────────────────────────────────────────────────────
  {
    name: 'bank',
    aliases: ['vault'],
    category: 'economy',
    description: '🏦 View your bank vault — robbers cannot touch what is inside',
    usage: '!bank',
    hint: 'Your bank vault holds money safely. Deposit with !deposit, withdraw with !withdraw.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'bank', async () => {
      await react('🏦');
      const gtaMoney = (userDoc.gta && userDoc.gta.money) || 0;
      await reply(
        `🏦 **BANK VAULT**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet money: ${kc(clamp(userDoc.coins || 0))}\n`
        + `🏦 Bank vault: ${kc(clamp(userDoc.bank || 0))}\n`
        + `🚗 GTA purse: ${kc(gtaMoney)}\n`
        + `💸 Total: ${kc(clamp(userDoc.coins || 0) + clamp(userDoc.bank || 0) + gtaMoney)}\n`
        + `🪙 Premium coins: ${num(clamp(userDoc.coin || 0))}\n`
        + `📖 ${story()}\n🔫 _In iKON City, a pet is family — and family fights back._`,
        event.messageID,
      );
    }),
  },

  {
    name: 'deposit',
    aliases: ['stash'],
    category: 'economy',
    description: '🏦 Deposit money into your bank vault — safe from robbers',
    usage: '!deposit <amount>',
    hint: 'Move money from your wallet into the bank. Banked money cannot be stolen by !rob.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'deposit', async () => {
      await react('🏦');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!deposit <amount>`', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }
      userDoc.coins = clamp((userDoc.coins || 0) - amount);
      userDoc.bank = clamp((userDoc.bank || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:deposit', -amount, clamp(userDoc.coins), { to: 'bank' });

      await reply(
        `🏦 **Deposited ${kc(amount)} into your bank vault.**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `🏦 Bank: ${kc(clamp(userDoc.bank))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'withdraw',
    aliases: ['takeout', 'cashout'],
    category: 'economy',
    description: '🏦 Withdraw money from your bank vault',
    usage: '!withdraw <amount>',
    hint: 'Move money from your bank vault back to your wallet. Withdrawn money can be stolen.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'withdraw', async () => {
      await react('🏦');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!withdraw <amount>`', event.messageID);
        return;
      }
      if (clamp(userDoc.bank || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.bank || 0))} in the bank.`, event.messageID);
        return;
      }
      userDoc.bank = clamp((userDoc.bank || 0) - amount);
      userDoc.coins = clamp((userDoc.coins || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:withdraw', amount, clamp(userDoc.coins), { from: 'bank' });

      await reply(
        `🏦 **Withdrew ${kc(amount)} from your bank vault.**\n`
        + '· · · · · · ·\n'
        + `💰 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `🏦 Bank: ${kc(clamp(userDoc.bank))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'pay',
    aliases: ['send', 'give', 'coinpay'],
    category: 'economy',
    description: '💸 Send money or premium coins to another hunter',
    usage: '!pay <user> <amount> [coin]',
    hint: 'Transfer K-Cash from your wallet to another hunter. Add `coin` to send premium coins instead.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pay', async () => {
      await react('💸');
      if (!args[0] || !args[1]) {
        await reply('❌ Usage: `!pay <user> <amount> [coin]`', event.messageID);
        return;
      }
      const lastArg = String(args[args.length - 1]).toLowerCase();
      const isCoin = lastArg === 'coin';
      const amount = Number(isCoin ? args[args.length - 2] : args[args.length - 1]);
      if (!amount || amount < 1) {
        await reply('❌ Amount must be at least 1.', event.messageID);
        return;
      }
      const targetRef = args.slice(0, isCoin ? -2 : -1).join(' ');

      const target = await targetOr(reply, event.messageID, targetRef, event, 'pay', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot pay yourself.', event.messageID);
        return;
      }

      if (isCoin) {
        if (clamp(userDoc.coin || 0) < amount) {
          await reply(`❌ You only have ${num(clamp(userDoc.coin || 0))} coin${clamp(userDoc.coin || 0) > 1 ? 's' : ''}.`, event.messageID);
          return;
        }
        userDoc.coin = clamp(userDoc.coin - amount);
        target.coin = clamp((target.coin || 0) + amount);
        await save(userDoc);
        await save(target);
        await ledger(userDoc.uid, 'economy:pay_coin', -amount, clamp(userDoc.coin), { to: String(target.uid) });
        await ledger(String(target.uid), 'economy:receive_coin', amount, clamp(target.coin), { from: String(userDoc.uid) });

        await reply(
          `💸 **Sent ${amount} coin${amount > 1 ? 's' : ''} to ${target.name}!**\n`
          + '· · · · · · ·\n'
          + `🪙 Your coins: ${num(clamp(userDoc.coin))}\n`
          + `🪙 ${target.name}'s coins: ${num(clamp(target.coin))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        if (clamp(userDoc.coins || 0) < amount) {
          await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
          return;
        }
        userDoc.coins = clamp(userDoc.coins - amount);
        target.coins = clamp((target.coins || 0) + amount);
        await save(userDoc);
        await save(target);
        await ledger(userDoc.uid, 'economy:pay', -amount, clamp(userDoc.coins), { to: String(target.uid) });
        await ledger(String(target.uid), 'economy:receive', amount, clamp(target.coins), { from: String(userDoc.uid) });

        await reply(
          `💸 **Sent ${kc(amount)} to ${target.name}!**\n`
          + '· · · · · · ·\n'
          + `💰 Your wallet: ${kc(clamp(userDoc.coins))}\n`
          + `💰 ${target.name}'s wallet: ${kc(clamp(target.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'payday',
    aliases: ['collect', 'income'],
    category: 'business',
    description: '📅 Claim passive income from businesses, properties and matured investments',
    usage: '!payday',
    hint: 'Collect income from every business and property you own plus any matured city investment. Cooldown: 1 hour. After payday, !bizcollect/!propcollect report that today was already claimed until the next payday.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'payday', async () => {
      await react('📅');

      if (paydayClaimedToday(userDoc)) {
        await reply('📅 Payday already claimed today. Try again after the next payday.', event.messageID);
        return;
      }

      const now = Date.now();
      let total = 0;
      let maturedInvestments = 0;
      const bizs = userDoc.business && userDoc.business.owned ? userDoc.business.owned : [];
      const props = userDoc.property && userDoc.property.owned ? userDoc.property.owned : [];

      // Payday is the lump-sum claim: every eligible business/property pays now
      // and its timer moves to now, so a later collector cannot pay the same
      // cycle. GTA businesses are a separate economy and stay with !business.
      for (const b of bizs) {
        if (!b || b.src === 'gta') continue; // GTA businesses are paid by !business, not here
        if (!BUSINESSES[b.id]) continue;
        const data = BUSINESSES[b.id];
        total += bizIncomeOf(b, data.income);
        b.lastCollect = new Date(now);
      }
      for (const p of props) {
        if (!p || !p.income) continue;
        total += bizIncomeOf(p, p.income);
        p.lastCollect = new Date(now);
      }

      // A matured city investment is part of the same claim; an active,
      // not-yet-matured investment stays pending for !investclaim/payday.
      const investment = userDoc.investment;
      if (investment && investment.active && now >= Number(investment.expiresAt || 0)) {
        total += Number(investment.payout) || 0;
        maturedInvestments += 1;
        investment.active = false;
      }

      // Lock collectors only when there was income to claim. If everything was
      // still on cooldown, a collector should see the normal "nothing ready".
      if (total > 0) userDoc.paydayAt = new Date(now);
      userDoc.coins = clamp((userDoc.coins || 0) + total);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:payday', total, clamp(userDoc.coins), {
        businesses: bizs.length,
        properties: props.length,
        investments: maturedInvestments,
      });

      await reply(
        `📅 **PAYDAY CLAIMED**\n`
        + '· · · · · · ·\n'
        + `🏢 Businesses: ${num(bizs.length)}\n`
        + `🏠 Properties: ${num(props.length)}\n`
        + (maturedInvestments ? `📊 Investments: ${num(maturedInvestments)}\n` : '')
        + `💰 Income: ${kc(total)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + (total > 0 ? '💡 Business/property timers were reset by this claim.\n' : '')
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'loan',
    aliases: ['borrow', 'credit'],
    category: 'business',
    description: '💳 Borrow money from the city — with interest',
    usage: '!loan <amount>',
    hint: 'Borrow money now, pay it back later. Interest accrues daily. Min loan: 250,000; max 5,000,000.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'loan', async () => {
      await react('💳');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 250000) {
        await reply('❌ Minimum loan is 250,000 K-Cash.', event.messageID);
        return;
      }
      if (amount > 5000000) {
        await reply('❌ Maximum loan is 5,000,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.loan && userDoc.loan.amount || 0) > 0) {
        await reply(`❌ You already owe ${kc(clamp(userDoc.loan.owed || 0))}. Pay it back first with !repay.`, event.messageID);
        return;
      }

      const rate = 0.05;
      const owed = Math.floor(amount * (1 + rate));
      const dueAt = new Date(Date.now() + 7 * 86400000); // 7 days

      userDoc.loan.amount = amount;
      userDoc.loan.owed = owed;
      userDoc.loan.rate = rate;
      userDoc.loan.takenAt = new Date();
      userDoc.loan.dueAt = dueAt;
      userDoc.coins = clamp((userDoc.coins || 0) + amount);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:loan', amount, clamp(userDoc.coins), { owed, dueAt });

      await reply(
        `💳 **LOAN APPROVED**\n`
        + '· · · · · · ·\n'
        + `💰 Borrowed: ${kc(amount)}\n`
        + `📈 Interest: ${kc(Math.floor(amount * rate))} / day (5%)\n`
        + `💸 Total owed: ${kc(owed)}\n`
        + `📅 Due: ${dueAt.toLocaleDateString()}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 Repay with !repay before the due date or the city takes what it is owed.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'debt',
    aliases: ['owed', 'loans'],
    category: 'business',
    description: '💳 View your outstanding loans and interest',
    usage: '!debt',
    hint: 'See how much you owe the city, the interest rate, and when repayment is due.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'debt', async () => {
      await react('💳');
      const loan = userDoc.loan || {};
      if (!loan.amount || loan.amount <= 0) {
        await reply('💳 **No outstanding debt.** You owe the city nothing.', event.messageID);
        return;
      }
      const now = Date.now();
      const dueAt = loan.dueAt ? new Date(loan.dueAt).getTime() : 0;
      const overdue = dueAt > 0 && now > dueAt;
      const interestDue = overdue ? Math.floor(loan.amount * loan.rate) : 0;

      await reply(
        `💳 **OUTSTANDING DEBT**\n`
        + '· · · · · · ·\n'
        + `💰 Principal: ${kc(clamp(loan.amount))}\n`
        + `💸 Total owed: ${kc(clamp(loan.owed || 0))}\n`
        + `📈 Interest rate: ${(loan.rate * 100).toFixed(0)}% per day\n`
        + `📅 Due: ${loan.dueAt ? new Date(loan.dueAt).toLocaleDateString() : 'N/A'}\n`
        + (overdue ? `⚠️ OVERDUE — ${kc(interestDue)} additional interest today.` : '✅ Current — repay with !repay.') + '\n'
        + `👛 Wallet: ${kc(clamp(userDoc.coins || 0))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'repay',
    aliases: ['payloan', 'settle'],
    category: 'business',
    description: '💳 Repay part or all of your city loan',
    usage: '!repay <amount>',
    hint: 'Repay your loan. Pay the full amount to clear the debt, or part to reduce the principal.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'repay', async () => {
      await react('💳');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 1) {
        await reply('❌ Usage: `!repay <amount>`', event.messageID);
        return;
      }
      const loan = userDoc.loan || {};
      if (!loan.amount || loan.amount <= 0) {
        await reply('❌ You have no outstanding loan.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }

      const repayAmount = Math.min(amount, clamp(loan.owed || 0));
      userDoc.coins = clamp(userDoc.coins - repayAmount);
      loan.owed = clamp(loan.owed - repayAmount);
      loan.amount = clamp(loan.amount - repayAmount);
      if (loan.owed <= 0) {
        loan.amount = 0;
        loan.owed = 0;
        loan.takenAt = null;
        loan.dueAt = null;
      }
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:repay', -repayAmount, clamp(userDoc.coins), { remaining: clamp(loan.owed) });

      if (loan.owed <= 0) {
        await reply(
          `💳 **LOAN PAID IN FULL**\n`
          + '· · · · · · ·\n'
          + `💰 Repaid: ${kc(repayAmount)}\n`
          + `✅ Debt cleared — the city owns you nothing.\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await reply(
          `💳 **LOAN PAYMENT ACCEPTED**\n`
          + '· · · · · · ·\n'
          + `💰 Repaid: ${kc(repayAmount)}\n`
          + `💸 Still owed: ${kc(clamp(loan.owed))}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },


  {
    name: 'coinflip',
    aliases: ['flip'],
    category: 'economy',
    description: '🪙 Coinflip — double or nothing on K-Cash',
    usage: '!coinflip <amount>',
    hint: '50/50 chance to double your bet. Lose it all on tails.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'coinflip', async () => {
      await react('🪙');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:coinflip');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const win = Math.random() < 0.5;
      if (win) {
        const winAmount = amount * 2;
        await payout(userDoc, winAmount, 'casino:coinflip_win');
        await reply(
          `🪙 **COINFLIP — YOU WON!**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:coinflip_loss', amount);
        await reply(
          `🪙 **COINFLIP — YOU LOST**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'slots',
    aliases: ['slotmachine'],
    category: 'economy',
    description: '🎰 Slot machine — tiered payouts on K-Cash',
    usage: '!slots <amount>',
    hint: 'Spin the reels. Three sevens pay 50x, three bars pay 20x, three fruits pay 5x.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'slots', async () => {
      await react('🎰');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:slots');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const symbols = ['🍒', '🍋', '🍊', '🍇', '🔔', '⭐', '7️⃣'];
      const r1 = symbols[Math.floor(Math.random() * symbols.length)];
      const r2 = symbols[Math.floor(Math.random() * symbols.length)];
      const r3 = symbols[Math.floor(Math.random() * symbols.length)];

      let mult = 0;
      if (r1 === r2 && r2 === r3) {
        if (r1 === '7️⃣') mult = 50;
        else if (r1 === '⭐') mult = 20;
        else if (r1 === '🔔') mult = 10;
        else mult = 5;
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        mult = 2;
      }

      const win = mult > 0;
      const winAmount = win ? Math.floor(amount * mult) : 0;

      if (win) {
        await payout(userDoc, winAmount, 'casino:slots_win');
        await reply(
          `🎰 **SLOTS — ${r1} ${r2} ${r3}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Multiplier: ×${mult}\n`
          + `🎉 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:slots_loss', amount);
        await reply(
          `🎰 **SLOTS — ${r1} ${r2} ${r3}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'roulette',
    aliases: [],
    category: 'economy',
    description: '🎡 Roulette — bet on red/black or a number',
    usage: '!roulette <amount> <red|black|number>',
    hint: 'Red/black pays 2x, a single number pays 35x. 0 is green and loses all color bets.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'roulette', async () => {
      await react('🎡');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const bet = String(args[1] || '').toLowerCase();
      if (!bet) {
        await reply('❌ Usage: `!roulette <amount> <red|black|number>`', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:roulette');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const roll = Math.floor(Math.random() * 37); // 0-36
      const redNumbers = [1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36];
      const isRed = redNumbers.includes(roll);
      const isBlack = roll !== 0 && !isRed;

      let win = false;
      let mult = 0;
      if (bet === 'red' && isRed) { win = true; mult = 2; }
      else if (bet === 'black' && isBlack) { win = true; mult = 2; }
      else if (!isNaN(Number(bet)) && Number(bet) === roll) { win = true; mult = 35; }

      const color = roll === 0 ? '🟢' : (isRed ? '🔴' : '⚫');
      const winAmount = win ? Math.floor(amount * mult) : 0;

      if (win) {
        await payout(userDoc, winAmount, 'casino:roulette_win');
        await reply(
          `🎡 **ROULETTE — ${color} ${roll}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)} on ${bet}\n`
          + `💸 Multiplier: ×${mult}\n`
          + `🎉 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:roulette_loss', amount);
        await reply(
          `🎡 **ROULETTE — ${color} ${roll}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)} on ${bet}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  {
    name: 'blackjack',
    aliases: ['bj', '21'],
    category: 'economy',
    description: '🃏 Blackjack — beat the dealer to 21',
    usage: '!blackjack <amount>',
    hint: 'You get two cards. Hit or stand. Beat the dealer without busting. Blackjack pays 3:2.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'blackjack', async () => {
      await react('🃏');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:blackjack');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      const draw = () => Math.floor(Math.random() * 11) + 1; // 1-11
      let player = draw() + draw();
      let dealer = draw() + draw();

      // Simple auto-play: player stands on 17+, dealer stands on 17+
      while (player < 17) player += draw();
      while (dealer < 17) dealer += draw();

      let win = false;
      let mult = 1;
      if (player > 21) {
        win = false; // bust
      } else if (dealer > 21) {
        win = true; mult = 2; // dealer busts
      } else if (player > dealer) {
        win = true; mult = 2;
      } else if (player === dealer) {
        win = false; mult = 1; // tie = house wins
      } else {
        win = false; // dealer wins
      }

      const winAmount = win ? Math.floor(amount * mult) : 0;
      const blackjack = player === 21 && (draw() + draw()) === 21; // simplified

      if (win) {
        await payout(userDoc, winAmount, 'casino:blackjack_win');
        await reply(
          `🃏 **BLACKJACK — YOU ${player > 21 ? 'BUSTED' : 'WON'}**\n`
          + '· · · · · · ·\n'
          + `🃏 Your hand: ${player}\n`
          + `🃏 Dealer: ${dealer}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:blackjack_loss', amount);
        await reply(
          `🃏 **BLACKJACK — YOU LOST**\n`
          + '· · · · · · ·\n'
          + `🃏 Your hand: ${player}\n`
          + `🃏 Dealer: ${dealer}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },


  // ─────────────────────────────────────────────────────────
  // Street crime — armored truck
  // ─────────────────────────────────────────────────────────
  {
    name: 'armoredtruck',
    aliases: ['armored', 'truck'],
    category: 'economy',
    description: '🚛 Hijack an armored truck — big money, high risk',
    usage: '!armoredtruck',
    hint: 'Stop an armored truck and take the cash. 35% chance of getting caught and paying a fine.',
    cooldown: 600,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'armoredtruck', async () => {
      await react('🚛');

      const roll = Math.random();
      if (roll < 0.35) {
        const fine = Math.floor((userDoc.coins || 0) * 0.25);
        userDoc.coins = clamp(userDoc.coins - fine);
        await save(userDoc);
        await ledger(userDoc.uid, 'economy:truck_bust', -fine, clamp(userDoc.coins), { fine });

        await reply(
          `🚛 **ARMORED TRUCK — BUSTED**\n`
          + '· · · · · · ·\n'
          + `👮 The cops were waiting.\n`
          + `💸 Fine: ${kc(fine)} (25% of wallet)\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      const haul = Math.floor(Math.random() * 33001) + 12000; // 12000-45000
      userDoc.coins = clamp((userDoc.coins || 0) + haul);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:armoredtruck', haul, clamp(userDoc.coins), { haul });

      await reply(
        `🚛 **ARMORED TRUCK — CLEAN GETAWAY**\n`
        + '· · · · · · ·\n'
        + `💰 Haul: ${kc(haul)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // City services — insurance, pension, charity, investment
  // ─────────────────────────────────────────────────────────
  {
    name: 'insurance',
    aliases: ['insure', 'protect'],
    category: 'economy',
    description: '🛡️ Insure your wallet money against robbery loss',
    usage: '!insurance <amount>',
    hint: 'Pay a premium to insure wallet money. If you get robbed, the insured amount is returned. Premium: 10% of insured amount, lasts 24 hours.',
    cooldown: 3600,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'insurance', async () => {
      await react('🛡️');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 100000) {
        await reply('❌ Minimum insurance is 100,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }
      const premium = Math.floor(amount * 0.10);
      if (clamp(userDoc.coins || 0) < amount + premium) {
        await reply(`❌ You need ${kc(amount + premium)} (amount + 10% premium). Wallet: ${kc(clamp(userDoc.coins || 0))}`, event.messageID);
        return;
      }

      userDoc.coins = clamp(userDoc.coins - amount - premium);
      if (!userDoc.insurance) userDoc.insurance = { covered: 0, expiresAt: 0 };
      userDoc.insurance.covered = amount;
      userDoc.insurance.expiresAt = Date.now() + 86400000; // 24 hours
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:insurance', -(amount + premium), clamp(userDoc.coins), { covered: amount, premium });

      await reply(
        `🛡️ **INSURANCE ACTIVE**\n`
        + '· · · · · · ·\n'
        + `💰 Covered: ${kc(amount)}\n`
        + `💸 Premium: ${kc(premium)} (10%)\n`
        + `⏳ Expires: 24 hours\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 If robbed, the covered amount is returned to you.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'pension',
    aliases: ['retire', 'pensionfund'],
    category: 'economy',
    description: '🏛️ Contribute to your retirement pension — earns 7.5% daily compound interest',
    usage: '!pension <amount>',
    hint: 'Put money into your pension. It earns 7.5% daily compound interest. Withdrawals before 30 days incur a 20% penalty.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'pension', async () => {
      await react('🏛️');
      const sub = String((args && args[0]) || '').toLowerCase();
      if (sub === 'withdraw') {
        const amt = parseAmount(args[1]);
        if (!userDoc.pension || (userDoc.pension.balance || 0) <= 0) { await reply('🏛️ No pension balance to withdraw.', event.messageID); return; }
        const bal = clamp(userDoc.pension.balance || 0);
        const take = amt > 0 ? Math.min(amt, bal) : bal;
        const daysSince = (Date.now() - (userDoc.pension.lastInterest || Date.now())) / 86400000;
        const penalty = daysSince < 30 ? Math.floor(take * 0.20) : 0;
        const payout = take - penalty;
        userDoc.pension.balance = clamp(bal - take);
        userDoc.coins = clamp((userDoc.coins || 0) + payout);
        await save(userDoc);
        await reply(`🏛️ **PENSION WITHDRAWAL**
· · · · · · ·
Withdrew: ${kc(take)}${penalty ? '\nPenalty (early): ' + kc(penalty) : ''}
Paid out: ${kc(payout)}
Wallet: ${kc(userDoc.coins)}
Remaining: ${kc(userDoc.pension.balance)}`, event.messageID);
        return;
      }
      if (sub === 'status') {
        const bal = clamp((userDoc.pension && userDoc.pension.balance) || 0);
        const contrib = clamp((userDoc.pension && userDoc.pension.contributed) || 0);
        await reply(`🏛️ **PENSION STATUS**
· · · · · · ·
Balance: ${kc(bal)}
Contributed: ${kc(contrib)}
Interest: 7.5% daily compound
Withdraw early = 20% penalty`, event.messageID);
        return;
      }
      const amount = parseAmount(args[0]);
      if (sub && !Number(args[0])) {
        await reply('❌ Usage: `!pension <amount>` to contribute, `!pension withdraw [amount]`, or `!pension status`.', event.messageID);
        return;
      }
      if (!amount || amount < 500000) {
        await reply('❌ Minimum pension contribution is 500,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }

      userDoc.coins = clamp(userDoc.coins - amount);
      if (!userDoc.pension) userDoc.pension = { balance: 0, lastInterest: 0, contributed: 0 };
      userDoc.pension.balance = clamp(userDoc.pension.balance + amount);
      userDoc.pension.contributed = clamp(userDoc.pension.contributed + amount);
      userDoc.pension.lastInterest = Date.now();
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:pension', -amount, clamp(userDoc.coins), { pensionBalance: userDoc.pension.balance });

      await reply(
        `🏛️ **PENSION CONTRIBUTION**\n`
        + '· · · · · · ·\n'
        + `💰 Contributed: ${kc(amount)}\n`
        + `🏛️ Pension balance: ${kc(userDoc.pension.balance)}\n`
        + `📈 Interest: 7.5% daily compound\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 Withdraw early (before 30 days) = 20% penalty.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'charity',
    aliases: ['donate', 'tithe'],
    category: 'economy',
    description: '🤲 Donate to the city poor — gain reputation',
    usage: '!charity <amount>',
    hint: 'Donate money to charity. Gains reputation points. 1 reputation per 10,000 donated.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'charity', async () => {
      await react('🤲');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 100000) {
        await reply('❌ Minimum donation is 100,000 K-Cash.', event.messageID);
        return;
      }
      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }

      const repGain = Math.floor(amount / 10000);
      userDoc.coins = clamp(userDoc.coins - amount);
      userDoc.reputation = clamp((userDoc.reputation || 0) + repGain);
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:charity', -amount, clamp(userDoc.coins), { reputationGain: repGain });

      await reply(
        `🤲 **CHARITY DONATION**\n`
        + '· · · · · · ·\n'
        + `💰 Donated: ${kc(amount)}\n`
        + `⭐ Reputation gained: +${repGain}\n`
        + `🏆 Total reputation: ${clamp(userDoc.reputation || 0)}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 The city remembers those who give.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'invest',    aliases: ['investment', 'cityinvest'],
    category: 'business',
    description: '📊 Invest in city projects — passive returns with risk',
    usage: '!invest <amount> [safe|balanced|aggressive]',
    hint: 'Invest K-Cash in city projects. `!investlist` shows the tiers. Default is balanced (min 1,000,000). Claim a matured investment with `!investclaim`. Cancel early with `!investcancel` (25% fee).',
    cooldown: 86400,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'invest', async () => {
      await react('📊');
      const amount = parseAmount(args[0]);
      const typeKey = String((args && args[1]) || 'balanced').toLowerCase();
      const type = INVESTMENT_TYPES[typeKey];
      if (!type) {
        await reply(`❌ Unknown investment type \`${typeKey}\`. \`!investlist\` shows safe, balanced, aggressive.`, event.messageID);
        return;
      }
      if (!amount || amount < type.min) {
        await reply(`❌ Minimum ${type.name} investment is ${kc(type.min)}.`, event.messageID);
        return;
      }
      if (amount > type.max) {
        await reply(`❌ Maximum ${type.name} investment is ${kc(type.max)}.`, event.messageID);
        return;
      }
      // An investment that matured while the user was away must not be lost by
      // overwriting the record with the new one. Pay it out first, then place
      // the new investment; a still-pending one stays pending and still blocks
      // a new investment until it matures. This runs before the wallet check so
      // a matured payout can cover the new investment.
      const previous = userDoc.investment;
      let autoClaimed = null;
      if (previous && previous.active) {
        const expiresAt = Number(previous.expiresAt) || 0;
        if (expiresAt > 0 && Date.now() < expiresAt) {
          await reply(`❌ You already have an active investment. It matures in ${Math.ceil((expiresAt - Date.now()) / 3600000)} hour(s).`, event.messageID);
          return;
        }
        if (expiresAt > 0 && Date.now() >= expiresAt) {
          userDoc.coins = clamp((userDoc.coins || 0) + Number(previous.payout || 0));
          previous.active = false;
          await save(userDoc);
          await ledger(userDoc.uid, 'economy:invest_claim', Number(previous.payout || 0), clamp(userDoc.coins), {
            originalAmount: previous.amount,
            result: previous.result,
            auto: 'on reinvest',
          });
          autoClaimed = previous;
        } else {
          await reply('❌ Your investment record is incomplete (no maturity time). Contact bot support before investing again.', event.messageID);
          return;
        }
      }

      if (clamp(userDoc.coins || 0) < amount) {
        await reply(`❌ You only have ${kc(clamp(userDoc.coins || 0))} in your wallet.`, event.messageID);
        return;
      }

      userDoc.coins = clamp(userDoc.coins - amount);
      const roll = Math.random();
      let mult = 1;
      let outcome = 'broke even';
      if (roll < type.loss) mult = 1 - type.loss; // loss tier
      else if (roll < 0.50) mult = 0.8; // 30% partial loss
      else if (roll < 0.80) mult = 1 + type.gainMin; // small gain
      else if (roll < 0.95) mult = 1 + ((type.gainMin + type.gainMax) / 2); // good gain
      else mult = 1 + type.gainMax; // great gain

      const payout = Math.floor(amount * mult);
      if (mult < 1) outcome = `lost ${kc(Math.floor(amount - payout))}`;
      else if (mult === 1) outcome = 'broke even';
      else outcome = `gained ${kc(payout - amount)}`;

      const hours = type.hours;
      userDoc.investment = {
        active: true,
        amount,
        payout,
        type: typeKey,
        expiresAt: Date.now() + hours * 3600000,
        result: outcome,
      };
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:invest', -amount, clamp(userDoc.coins), { payout, mult });

      await reply(
        `📊 **INVESTMENT PLACED**\n`
        + '· · · · · · ·\n'
        + (autoClaimed ? `ℹ️ Your previous investment had matured, so it was claimed first: +${kc(autoClaimed.payout)}\n` : '')
        + `💰 Invested: ${kc(amount)}\n`
        + `⏳ Matures: 24 hours\n`
        + `📖 Check back with \`!investclaim\` to collect.`,
        event.messageID,
      );
    }),
  },

  {
    name: 'investclaim',    aliases: ['claiminvest', 'investcollect'],
    category: 'business',
    description: '📊 Claim matured investment returns',
    usage: '!investclaim',
    hint: 'Collect your investment payout after 24 hours.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'investclaim', async () => {
      await react('📊');
      const inv = userDoc.investment;
      if (!inv || !inv.active || Date.now() < inv.expiresAt) {
        await reply('❌ No matured investment to claim.', event.messageID);
        return;
      }

      userDoc.coins = clamp((userDoc.coins || 0) + inv.payout);
      userDoc.investment.active = false;
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:invest_claim', inv.payout, clamp(userDoc.coins), { originalAmount: inv.amount, result: inv.result });

      await reply(
        `📊 **INVESTMENT MATURED**\n`
        + '· · · · · · ·\n'
        + `💰 Original: ${kc(inv.amount)}\n`
        + `💸 Payout: ${kc(inv.payout)}\n`
        + `📈 Result: ${inv.result}\n`
        + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  },

  {
    name: 'investlist',    aliases: ['investtypes', 'investments'],
    category: 'business',
    description: '📊 List available investment types — safe, balanced, aggressive',
    usage: '!investlist',
    hint: 'See the investment tiers, minimums, lock periods and expected returns before placing money with !invest.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'investlist', async () => {
      await react('📊');
      const lines = Object.entries(INVESTMENT_TYPES).map(([key, t]) =>
        `• ${t.name} — ${kc(t.min)}–${kc(t.max)} · ${t.hours}h lock · ${Math.round((t.gainMin + t.gainMax) / 2 * 100)}% avg return · ${t.desc}`
      ).join('\n');
      const inv = userDoc.investment;
      const status = inv && inv.active
        ? `⏳ Active: ${inv.amount} invested, matures in ${Math.ceil((inv.expiresAt - Date.now()) / 3600000)}h`
        : '✅ No active investment';
      await reply(
        `📊 **INVESTMENT TYPES**\n· · · · · · ·\n${lines}\n\n${status}\n📖 Use \`!invest <amount> <type>\` (default: balanced). Claim with \`!investclaim\`. Cancel with \`!investcancel\` (25% fee).`,
        event.messageID,
      );
    }),
  },

  {
    name: 'investcancel',    aliases: ['cancelinvest', 'withdrawinvest'],
    category: 'business',
    description: '📊 Cancel a pending investment — 25% early-withdrawal fee',
    usage: '!investcancel',
    hint: 'Pull your money out before maturity. You keep 75% of the principal; the rest is lost to the early-exit fee.',
    cooldown: 300,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event }) => guard(reply, event.messageID, 'investcancel', async () => {
      await react('📊');
      const inv = userDoc.investment;
      if (!inv || !inv.active) {
        await reply('❌ No active investment to cancel.', event.messageID);
        return;
      }
      if (Date.now() >= inv.expiresAt) {
        await reply('✅ Your investment has already matured. Claim it with \`!investclaim\` instead.', event.messageID);
        return;
      }
      const fee = Math.floor(inv.amount * 0.25);
      const refund = inv.amount - fee;
      userDoc.coins = clamp((userDoc.coins || 0) + refund);
      userDoc.investment.active = false;
      userDoc.investment = null;
      await save(userDoc);
      await ledger(userDoc.uid, 'economy:invest_cancel', -fee, clamp(userDoc.coins), { originalAmount: inv.amount, refund });
      await reply(
        `📊 **INVESTMENT CANCELLED**\n· · · · · · ·\n💰 Principal: ${kc(inv.amount)}\n💸 Early-exit fee (25%): ${kc(fee)}\n💵 Refunded: ${kc(refund)}\n👛 Wallet: ${kc(clamp(userDoc.coins))}\n📖 The remaining 75% is back in your wallet.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Casino — solo coin flip (call your side)
  // Kept separate from the plain `coinflip` so both are reachable:
  //   !coinflip <amount>              (double-or-nothing)
  //   !coinflipcall <amount> heads|tails
  // ─────────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────
  // Casino — crash
  // ─────────────────────────────────────────────────────────
  {
    name: 'crash',
    aliases: [],
    category: 'economy',
    description: '📈 Crash — cash out before the multiplier crashes, or lose it all',
    usage: '!crash <amount> <cashout_x>',
    hint: 'Bet an amount and pick a cashout multiplier (e.g. 2.0). The crash point is random — if it reaches your target, you win bet × cashout. If it crashes first, you lose everything. Minimum 500.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'crash', async () => {
      await react('📈');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const target = Number(args[1]);
      if (!target || target < 1.1 || target > 100) {
        await reply('❌ Cashout must be between 1.1× and 100×. Usage: `!crash <amount> <cashout_x>`', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:crash');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      // Crash point: weighted toward low multipliers (typical crash distribution).
      // Median around 2.0×, long tail to 100×.
      const crash = Math.round((1 + Math.random() * Math.random() * Math.random() * 99) * 100) / 100;
      const won = crash >= target;
      const winAmount = won ? Math.floor(amount * target) : 0;

      if (won) {
        await payout(userDoc, winAmount, 'casino:crash_win');
        await reply(
          `📈 **CRASH — CASHED OUT AT ${target.toFixed(2)}×**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `📉 Crash point: ${crash.toFixed(2)}×\n`
          + `🎉 You cashed out before the crash! Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 Greed is the house's favorite player.`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:crash_loss', amount);
        await reply(
          `📉 **CRASH — CRASHED AT ${crash.toFixed(2)}×**\n`
          + '· · · · · · ·\n'
          + `🎯 Your target: ${target.toFixed(2)}×\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💸 Crashed before you could cash out. Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 The house always crashes last.`,
          event.messageID,
        );
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Casino — mines
  // ─────────────────────────────────────────────────────────
  {
    name: 'mines',
    aliases: ['minefield'],
    category: 'economy',
    description: '💣 Mines — pick safe cells, avoid mines, cash out before you blow up',
    usage: '!mines <amount> <mine_count>',
    hint: 'Bet and choose how many mines (1-24). Three cells are revealed. If all are safe, you win based on difficulty. Hit a mine and you lose everything. Minimum 500.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'mines', async () => {
      await react('💣');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const mineCount = Number(args[1]);
      if (!mineCount || mineCount < 1 || mineCount > 24) {
        await reply('❌ Mine count must be between 1 and 24. Usage: `!mines <amount> <mine_count>`', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:mines');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      // 5x5 grid = 25 cells. Place mines, reveal 3.
      const totalCells = 25;
      const revealed = 3;
      const mines = new Set();
      while (mines.size < mineCount) mines.add(Math.floor(Math.random() * totalCells));
      const revealedCells = new Set();
      while (revealedCells.size < revealed) revealedCells.add(Math.floor(Math.random() * totalCells));

      let hitMine = false;
      for (const cell of revealedCells) {
        if (mines.has(cell)) { hitMine = true; break; }
      }

      const safeCells = revealed - (hitMine ? 1 : 0);
      // Multiplier: more mines = bigger payout. 3 safe cells revealed.
      const baseMult = 1 + (mineCount / 25);
      const mult = hitMine ? 0 : Math.round(baseMult * safeCells * 100) / 100;
      const winAmount = hitMine ? 0 : Math.floor(amount * mult);

      if (hitMine) {
        await recordLoss(userDoc, 'casino:mines_loss', amount);
        await reply(
          `💣 **MINES — BOOM!**\n`
          + '· · · · · · ·\n'
          + `💣 Mines: ${mineCount}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `💥 You hit a mine. Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 One wrong step and it's over.`,
          event.messageID,
        );
      } else {
        await payout(userDoc, winAmount, 'casino:mines_win');
        await reply(
          `💎 **MINES — ALL CLEAR**\n`
          + '· · · · · · ·\n'
          + `💣 Mines: ${mineCount}\n`
          + `💰 Bet: ${kc(amount)}\n`
          + `✅ Safe cells revealed: ${revealed}\n`
          + `🎉 Multiplier: ×${mult}\n`
          + `💸 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 ${story()}`,
          event.messageID,
        );
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Casino — wheel of fortune
  // ─────────────────────────────────────────────────────────
  {
    name: 'wheel',
    aliases: ['wheeloffortune', 'spin'],
    category: 'economy',
    description: '🎡 Wheel of Fortune — spin for multipliers from 0.5× to 100×',
    usage: '!wheel <amount>',
    hint: 'Spin the wheel. Segments: lose, 0.5×, 1×, 1.5×, 2×, 5×, 10×, 25×, 50×, 100×. Weighted so big wins are rare. Minimum 500.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'wheel', async () => {
      await react('🎡');
      const amount = parseAmount(args[0]);
      if (!amount || amount < 50000) {
        await reply('❌ Minimum bet is 50,000 K-Cash.', event.messageID);
        return;
      }
      const wagerResult = await wager(userDoc, amount, 'casino:wheel');
      if (!wagerResult.ok) {
        await reply(wagerResult.reason, event.messageID);
        return;
      }

      // Wheel segments: [multiplier, weight]
      // Weights sum to 1000. Lower multipliers are more common.
      const segments = [
        { mult: 0,   label: '💀 LOSE', weight: 400 },
        { mult: 0.5, label: '0.5×',   weight: 250 },
        { mult: 1,   label: '1×',     weight: 150 },
        { mult: 1.5, label: '1.5×',   weight: 100 },
        { mult: 2,   label: '2×',     weight: 60 },
        { mult: 5,   label: '5×',     weight: 25 },
        { mult: 10,  label: '10×',    weight: 10 },
        { mult: 25,  label: '25×',    weight: 3 },
        { mult: 50,  label: '50×',    weight: 1.5 },
        { mult: 100, label: '100×',   weight: 0.5 },
      ];
      const totalWeight = segments.reduce((s, seg) => s + seg.weight, 0);
      let roll = Math.random() * totalWeight;
      let segment = segments[0];
      for (const seg of segments) {
        roll -= seg.weight;
        if (roll <= 0) { segment = seg; break; }
      }

      const won = segment.mult > 0;
      const winAmount = won ? Math.floor(amount * segment.mult) : 0;

      if (won) {
        await payout(userDoc, winAmount, 'casino:wheel_win');
        await reply(
          `🎡 **WHEEL OF FORTUNE — ${segment.label}**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `🎯 Landed: ${segment.label} (×${segment.mult})\n`
          + `🎉 Payout: ${kc(winAmount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 Lady Luck spun in your favor.`,
          event.messageID,
        );
      } else {
        await recordLoss(userDoc, 'casino:wheel_loss', amount);
        await reply(
          `🎡 **WHEEL OF FORTUNE — 💀 LOSE**\n`
          + '· · · · · · ·\n'
          + `💰 Bet: ${kc(amount)}\n`
          + `🎯 Landed: 💀 LOSE\n`
          + `💸 Lost: ${kc(amount)}\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}\n`
          + `📖 The wheel does not spin twice for the same hunter.`,
          event.messageID,
        );
      }
    }),
  },

  // ─────────────────────────────────────────────────────────
  // Social — AFK
  // ─────────────────────────────────────────────────────────
  {
    name: 'afk',
    aliases: [],
    category: 'fun',
    description: '😴 Set AFK status — let the city know you are away',
    usage: '!afk [reason]',
    hint: 'Mark yourself as away with an optional reason. Use `!afk` with no reason to clear it.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'afk', async () => {
      await react('😴');
      const reason = (args && args.length ? args.join(' ') : '').trim();

      if (!reason) {
        // Clearing AFK
        userDoc.afk = { since: null, reason: '' };
        await save(userDoc);
        await reply(
          `😴 **AFK CLEARED**\n`
          + '· · · · · · ·\n'
          + `Welcome back, ${userDoc.name}. The city missed you.\n`
          + `👛 Wallet: ${kc(clamp(userDoc.coins))}`,
          event.messageID,
        );
        return;
      }

      userDoc.afk = { since: new Date(), reason };
      await save(userDoc);
      await reply(
        `😴 **AFK SET**\n`
        + '· · · · · · ·\n'
        + `🏷️ ${userDoc.name} is away: ${reason}\n`
        + `🕐 Since: just now\n`
        + `📖 Use \`!afk\` with no message to return.`,
        event.messageID,
      );
    }),
  },

  // ─────────────────────────────────────────────────────────
  // MULTIPLAYER CAR RACE LOBBY (economy)
  // ─────────────────────────────────────────────────────────
  {
    name: 'carrace',
    aliases: ['race', 'streetrace'],
    category: 'economy',
    description: '🏁 Multiplayer car race lobby — create/join/leave/start/leaderboard',
    usage: '!carrace [create|join|leave|start|leaderboard]',
    hint: 'A multiplayer race lobby. Others join with !carrace join; the lobby owner starts with !carrace start. Higher power wins more often, luck matters.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'carrace', async () => {
      await react('🏁');
      const sub = String(args[0] || 'create').toLowerCase();
      const threadID = String(event.threadID);
      // Cars live in userDoc.gta.cars (see models/User.js). Older documents may
      // have no gta subdocument at all, so create it before reading.
      const t = userDoc.gta || (userDoc.gta = {});
      const group = await Group.findOne({ tid: threadID }).catch(() => null);
      if (!group) { await reply('🚗 No group state found.', event.messageID); return; }
      if (!group.raceloom) group.raceloom = { host: null, hostName: '', players: [], state: 'open', endsAt: null, winner: null, winnerName: '' };
      const loom = group.raceloom;

      if (sub === 'create') {
        if (loom.host && loom.state === 'open') {
          await reply(`🏁 **A race lobby already exists** (host ${loom.hostName}). Join with \`!carrace join\`.`, event.messageID);
          return;
        }
        if (!t.cars || !t.cars.length) { await reply('🚗 You need a car to race. `!gtabuycar` first.', event.messageID); return; }
        loom.host = String(userDoc.uid);
        loom.hostName = userDoc.name || 'Hunter';
        loom.players = [{ uid: String(userDoc.uid), name: userDoc.name || 'Hunter' }];
        loom.state = 'open';
        loom.endsAt = null;
        await group.save();
        await reply(`🏁 **RACE LOBBY CREATED**\n· · · · · · ·\n👑 Host: ${userDoc.name}\n🚗 Players: 1\n📖 Others join with \`!carrace join\`. Host starts with \`!carrace start\`.`, event.messageID);
        return;
      }

      if (sub === 'join') {
        if (loom.state !== 'open') { await reply(`🏁 The lobby is not open (state: ${loom.state}).`, event.messageID); return; }
        if (loom.players.some((p) => String(p.uid) === String(userDoc.uid))) { await reply('🏁 You are already in this lobby.', event.messageID); return; }
        if (!t.cars || !t.cars.length) { await reply('🚗 You need a car to join. `!gtabuycar` first.', event.messageID); return; }
        if (loom.players.length >= 10) { await reply('🏁 The lobby is full (10 players).', event.messageID); return; }
        loom.players.push({ uid: String(userDoc.uid), name: userDoc.name || 'Hunter' });
        await group.save();
        await reply(`🏁 **JOINED** the race lobby. ${loom.players.length} players. Host: ${loom.hostName}`, event.messageID);
        return;
      }

      if (sub === 'leave') {
        const idx = loom.players.findIndex((p) => String(p.uid) === String(userDoc.uid));
        if (idx === -1) { await reply('🏁 You are not in this lobby.', event.messageID); return; }
        if (String(loom.host) === String(userDoc.uid)) { await reply('🏁 The host cannot leave. Start or cancel the lobby instead.', event.messageID); return; }
        loom.players.splice(idx, 1);
        await group.save();
        await reply('🏁 You left the race lobby.', event.messageID);
        return;
      }

      if (sub === 'start') {
        if (String(loom.host) !== String(userDoc.uid)) { await reply('🏁 Only the host can start the race.', event.messageID); return; }
        if (loom.state !== 'open') { await reply(`🏁 The lobby is not open (state: ${loom.state}).`, event.messageID); return; }
        if (loom.players.length < 2) { await reply('🏁 Need at least 2 players to start.', event.messageID); return; }
        const powerFor = (p) => p.power || rand(1, 5);
        const ranked = [...loom.players].sort((a, b) => powerFor(b) - powerFor(a));
        const winner = ranked[0];
        loom.state = 'done';
        loom.winner = winner.uid;
        loom.winnerName = winner.name;
        loom.endsAt = new Date();
        await group.save();
        const prize = 5000;
        const winnerUser = await User.findOne({ uid: String(winner.uid) }).catch(() => null);
        if (winnerUser) { winnerUser.coins = clamp((winnerUser.coins || 0) + prize); await winnerUser.save(); }
        const lines = ranked.map((p, i) => `${i + 1}. ${p.name} — ${num(powerFor(p))} power`).join('\n');
        await reply(
          `🏁 **RACE COMPLETE**\n· · · · · · ·\n${lines}\n\n🏆 Winner: ${winner.name} — ${kc(prize)} prize\n👛 Winner wallet: ${kc(winnerUser ? winnerUser.coins : 0)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (sub === 'leaderboard') {
        if (!mongo.isReady()) { await reply('📖 No leaderboard without the database.', event.messageID); return; }
        const top = await User.find({ 'gta.racesWon': { $gt: 0 } }).sort({ 'gta.racesWon': -1 }).limit(10).lean();
        if (!top.length) { await reply('🏆 No race winners yet.', event.messageID); return; }
        const lines = top.map((u, i) => `#${i + 1} ${u.name || 'Hunter'} — ${num(u.gta.racesWon)} races won`).join('\n');
        await reply(`🏆 **RACE LEADERBOARD**\n· · · · · · ·\n${lines}\n\n📖 ${story()}`, event.messageID);
        return;
      }

      await reply('❌ Usage: `!carrace [create|join|leave|start|leaderboard]`', event.messageID);
    }),
  },

// ─────────────────────────────────────────────────────────
// 18 — THE GENERAL INVENTORY
//
// This is the ONLY inventory command in the bot. It reads the shared
// General Inventory (models/Inventory.js via bot/inventoryService.js), which
// every purchase, activity and pet feed writes to. There is no second, flat
// backpack: the old economy `!inventory` is replaced by this one, not added
// beside it. It lives in `economy` because that is where it used to be, and
// because it is a wallet-adjacent command — not because there is an
// "inventory category".
// ─────────────────────────────────────────────────────────
{
  name: 'inventory',
  aliases: ['inv', 'bag', 'backpack'],
  category: 'economy',
  description: '🎒 Your General Inventory — every item you own, from one place',
  usage: '!inventory [all|<category>|details <item>|use <item>|equip <item>|unequip <item>|repair <item>|discard <item> [qty]|capacity]',
  hint: 'One inventory for everything: market gear, tools, weapons, vehicles, potions, materials and costumes. Reusable gear has 3 uses; when they hit 0 it breaks and needs `!inventory repair <item>`. `!inventory details <item>` shows qty and durability.',
  cooldown: 5,
  permission: 'all',
  execute: async ({ args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'inventory', async () => {
    await react('🎒');
    const sub = String(args[0] || '').toLowerCase();
    const inv = require('../bot/inventoryService');

    const filter = sub && !['all'].includes(sub) ? sub : 'all';

    // Capacity / value summary works with no arguments.
    if (sub === 'capacity' || sub === 'value') {
      const lines = await inv.list(userDoc.uid);
      await reply(
        `💎 **INVENTORY VALUE**\n`
        + '· · · · · · ·\n'
        + `Items: ${num(lines.length)} unique · qty total ${num(lines.reduce((s, i) => s + (i.qty || 0), 0))}\n`
        + `Resale value: ${kc(await inv.value(userDoc.uid))}\n`
        + `👛 Wallet: ${kc(userDoc.coins || 0)}\n`
        + '🐾 `!inventory pets` — see the pets command for your menagerie',
        event.messageID,
      );
      return;
    }

    const lines = await inv.list(userDoc.uid, filter === 'all' ? undefined : filter);
    if (!lines.length) {
      await reply(
        `🎒 **INVENTORY — EMPTY**\n`
        + '· · · · · · ·\n'
        + 'Nothing here yet. Buy gear with `!shop buy <item>`.\n'
        + '🔧 `!inventory repair <item>` fixes broken tools.',
        event.messageID,
      );
      return;
    }

    if (sub === 'details') {
      const target = String(args[1] || '').trim().toLowerCase();
      if (!target) {
        await reply('❌ Usage: `!inventory details <item>`', event.messageID);
        return;
      }
      const line = lines.find((l) => String(l.itemId).toLowerCase() === target);
      if (!line) {
        await reply(`❌ You do not own \`${target}\`.`, event.messageID);
        return;
      }
      await reply(
        `📦 **${line.itemId}**\n`
        + '· · · · · · ·\n'
        + `📦 ${line.itemId}\n`
        + `qty: x${line.qty}\n`
        + `${line.durable ? `dur ${clamp(line.durability)}/${clamp(line.maxDurability) || 3}` : 'consumable'}\n`
        + (line.fuel != null ? `fuel ${clamp(line.fuel)}/${clamp(line.maxFuel) || 3}\n` : ''),
        event.messageID,
      );
      return;
    }

    if (sub === 'use' || sub === 'equip' || sub === 'unequip' || sub === 'repair' || sub === 'discard') {
      const target = String(args.slice(1).join(' ') || '').trim();
      if (!target) {
        await reply(`❌ Usage: \`!inventory ${sub} <item>\``, event.messageID);
        return;
      }
      const line = lines.find((l) => String(l.itemId).toLowerCase() === target);
      if (!line) {
        await reply(`❌ You do not own \`${target}\`.`, event.messageID);
        return;
      }
      if (sub === 'repair') {
        const r = await inv.repair(userDoc.uid, line.itemId);
        await reply(r.ok
          ? `🔧 **${line.itemId}** repaired to ${clamp(line.maxDurability) || 3}/3.`
          : `❌ ${r.reason}.`, event.messageID);
        return;
      }
      if (sub === 'discard') {
        const r = await inv.remove(userDoc.uid, line.itemId, 1);
        await reply(`🗑️ Discarded ${r} x **${line.itemId}**.`, event.messageID);
        return;
      }
      if (sub === 'use') {
        const r = await inv.useOnce(userDoc.uid, line.itemId);
        await reply(r.ok
          ? `✅ Used **${line.itemId}**. Durability: ${r.remaining}/3${r.remaining === 0 ? ' — BROKEN. Repair with `!inventory repair <item>`.' : ''}`
          : `❌ ${r.reason}.`, event.messageID);
        return;
      }
      const r = await inv.setEquipped(userDoc.uid, line.itemId, sub === 'equip');
      await reply(r.ok
        ? `${sub === 'equip' ? '⚔️' : '📦'} ${line.itemId} ${sub === 'equip' ? 'equipped' : 'unequipped'}.`
        : `❌ ${r.reason}.`, event.messageID);
      return;
    }

    // Default: list the bag.
    const shown = lines.map((l) => {
      const icon = '📦';
      const name = l.itemId;
      const bits = [`x${l.qty || 0}`];
      if (l.durable) bits.push(`dur ${clamp(l.durability)}/${clamp(l.maxDurability) || 3}${l.broken ? ' 💥BROKEN' : ''}`);
      if (l.fuel != null) bits.push(`fuel ${clamp(l.fuel)}/${clamp(l.maxFuel) || 3}`);
      return `${icon} **${name}** (\`${l.itemId}\`) — ${bits.join(' · ')}`;
    });

    await reply(
      `🎒 **${userDoc.name || 'Hunter'}'S GENERAL INVENTORY** · ${filter === 'all' ? 'everything' : filter}\n`
      + '· · · · · · ·\n'
      + `${shown.join('\n')}\n\n`
      + `💎 Resale value: ${kc(await inv.value(userDoc.uid))}\n`
      + '🔧 `!inventory repair <item>` · 🗑️ `!inventory discard <item> [qty]` · `!inventory use <item>` · `!inventory equip <item>`',
      event.messageID,
    );
  }),
},

];