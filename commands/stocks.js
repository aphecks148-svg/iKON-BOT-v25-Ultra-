const { formatMoney } = require('../bot/helpers');
'use strict';

/**
 * One stock market for the whole bot.
 *
 * cmds_2's `!stock` (buy/sell/portfolio) and cmds_11's `!stockprices`
 * used to keep separate ticker tables, so the market you could trade was not
 * the market you could look at. Prices live here in one module-level cache
 * with the same hourly drift both sides read. `!stock list` and
 * `!stockprices` share `stockBoard`.
 */

const CASH = 'K-Cash';
const kc = (v) => `${formatMoney(v)} ${CASH}`;

const STONKS = [
  { ticker: 'IKON', name: 'iKON Corp', emoji: '🏢', price: 200, vol: 8 },
  { ticker: 'PET', name: 'Pet Syndicate', emoji: '🐾', price: 100, vol: 12 },
  { ticker: 'GTA', name: 'GTA Motors', emoji: '🚗', price: 150, vol: 10 },
  { ticker: 'MINE', name: 'MineCo', emoji: '⛏️', price: 60, vol: 15 },
  { ticker: 'BANK', name: 'Vault Bank', emoji: '🏦', price: 240, vol: 6 },
  { ticker: 'CAS', name: 'Casino Inc', emoji: '🎰', price: 180, vol: 18 },
  { ticker: 'FOOD', name: 'Street Eats', emoji: '🍕', price: 80, vol: 14 },
  { ticker: 'TECH', name: 'Tech Hub', emoji: '💻', price: 300, vol: 20 },
  { ticker: 'REAL', name: 'Real Estate Co', emoji: '🏠', price: 400, vol: 9 },
];

const stockPrices = new Map();
let stockUpdatedAt = 0;
const STOCK_DRIFT = 0.02; // ±2% per hour (reduced)

function stockBasePrice(ticker) {
  const s = STONKS.find((x) => x.ticker === ticker);
  return s ? s.price : 0;
}

/** Current price, drifting ±5% once per hour. */
function currentStockPrice(ticker) {
  const base = stockBasePrice(ticker);
  if (!base) return 0;
  const now = Date.now();
  if (!stockPrices.has(ticker) || now - stockUpdatedAt >= 3600000) {
    let price = stockPrices.get(ticker) || base;
    const drift = 1 + (Math.random() * 2 - 1) * STOCK_DRIFT;
    price = Math.max(1, Math.round(price * drift));
    stockPrices.set(ticker, price);
    stockUpdatedAt = now;
  }
  return stockPrices.get(ticker) || base;
}

function stockInfo(ticker) {
  const data = STONKS.find((s) => s.ticker === ticker);
  if (!data) return null;
  const price = currentStockPrice(ticker);
  const changePct = data.price ? ((price - data.price) / data.price) * 100 : 0;
  return { data, price, base: data.price, changePct, vol: data.vol };
}

/** The live price board: ticker, price and change vs base. One renderer
 * for `!stock list` and `!stockprices` so the two cannot drift. */
async function stockBoard(reply, messageID) {
  const lines = STONKS.map((s) => {
    const price = currentStockPrice(s.ticker);
    const changePct = s.price ? ((price - s.price) / s.price) * 100 : 0;
    return `${s.emoji || '📈'} ${s.ticker} — ${kc(price)} (${changePct >= 0 ? '+' : ''}${changePct.toFixed(1)}% vs base)`;
  });
  await reply(
    '📊 **MARKET PRICES**\n'
    + '· · · · · · ·\n' + lines.join('\n') + '\n'
    + '\n📖 Prices are fictional and drift every hour.\n'
    + 'Buy: `!stock buy <ticker> <qty>` · Sell: `!stock sell <ticker> <qty>` · Holdings: `!stock portfolio`',
    messageID,
  );
}

/** Pure portfolio totals/lines for the current prices. */
function portfolioSummary(userDoc) {
  const portfolio = userDoc.stocks || [];
  if (!portfolio.length) return null;
  let totalValue = 0;
  let totalCost = 0;
  const lines = portfolio.map((s) => {
    const price = currentStockPrice(s.ticker);
    const value = price * s.qty;
    const cost = s.avgPrice * s.qty;
    totalValue += value;
    totalCost += cost;
    const pct = cost ? ((value - cost) / cost) * 100 : 0;
    return `${s.ticker} ×${s.qty} @ ${kc(s.avgPrice)} → ${kc(price)}  ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%  ${kc(value)}`;
  }).join('\n');
  const pnl = totalValue - totalCost;
  const pct = totalCost ? (pnl / totalCost) * 100 : 0;
  return { lines, totalValue, totalCost, pnl, pct };
}

function formatPortfolio(userDoc) {
  const summary = portfolioSummary(userDoc);
  if (!summary) return '📭 You own no stocks yet. `!stock buy <ticker> <qty>` to start.';
  return (
    '📊 **YOUR PORTFOLIO**\n'
    + '· · · · · · ·\n' + summary.lines + '\n'
    + '· · · · · · ·\n'
    + `💰 Market value: ${kc(summary.totalValue)}\n`
    + `💵 Cost basis: ${kc(summary.totalCost)}\n`
    + `📈 P/L: ${summary.pnl >= 0 ? '+' : ''}${kc(summary.pnl)} (${summary.pct >= 0 ? '+' : ''}${summary.pct.toFixed(1)}%)\n`
    + '📖 Prices are fictional and drift every hour.'
  );
}

module.exports = {
  STONKS,
  stockBasePrice,
  currentStockPrice,
  stockInfo,
  stockBoard,
  portfolioSummary,
  formatPortfolio,
};