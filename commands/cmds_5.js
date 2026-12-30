'use strict';

/**
 * MODULE 5 — GAMES (40 commands)
 *
 * iKON-BOT v2 Ultra. The arcade in iKON City is the only place the Klerks
 * still gamble against each other instead of paperwork. Every game here moves
 * real K-Cash, so the money path is the part that matters most: a wager is
 * taken before a result is known, and a pot is only ever paid out from coins
 * that were actually collected.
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
const Group = require('../models/Group');
const cache = require('../bot/cache');
const mongo = require('../bot/mongo');
const economy = require('../bot/economy');
const canvasKit = require('../bot/canvas');
const { fmt, parseAmount, guard } = require('../bot/helpers');
const cards = require('../bot/cards');
const profile = require('../bot/profile');
const userTarget = require('../bot/target');
const aifun = require('../bot/aifun');
const xp = require('../bot/xp');

const CASH = 'K-Cash';
const ULTRA = 'iKON-BOT v2 Ultra';

/** Parse an amount from the args, accepting 2k/10m/1b suffixes, with a fallback. */
function amountArg(args, fallback) {
  const v = parseAmount(args && args[0]);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}
const BROKE = `💸 **Broke ass.** Farm \`!daily\` (10,000), \`!hourly\` (2,500) first.`;

// ───────────────────────────────────────────────────────────
// CONTENT TABLES
// ───────────────────────────────────────────────────────────

const EIGHT_BALL = [
  'It is certain.', 'It is decidedly so.', 'Without a doubt.', 'Yes — definitely.',
  'You may rely on it.', 'As I see it, yes.', 'Most likely.', 'Outlook good.',
  'Yes.', 'Signs point to yes.', 'Reply hazy, try again.', 'Ask again later.',
  'Better not tell you now.', 'Cannot predict now.', 'Concentrate and ask again.',
  'Do not count on it.', 'My reply is no.', 'My sources say no.', 'Outlook not so good.',
  'Very doubtful.', 'Absolutely not.', 'Never.', 'The arcade is closed. Come back tomorrow.',
  'A coin flip would answer this better.', 'Ask Owner Aphecks. He will not answer either.',
];

const TRIVIA = [
  { q: 'Which gas do plants absorb during photosynthesis?', a: ['carbon dioxide', 'co2', 'co2'] },
  { q: 'How many bones are in the adult human body?', a: ['206', 'two hundred and six'] },
  { q: 'What is the capital of Japan?', a: ['tokyo'] },
  { q: 'Which planet is known as the Red Planet?', a: ['mars'] },
  { q: 'Who wrote "1984"?', a: ['george orwell', 'orwell'] },
  { q: 'What is the smallest prime number?', a: ['2', 'two'] },
  { q: 'How many continents are there?', a: ['7', 'seven'] },
  { q: 'What does CPU stand for?', a: ['central processing unit'] },
  { q: 'Which element has the symbol Au?', a: ['gold'] },
  { q: 'How many minutes are in a full day?', a: ['1440', 'one thousand four hundred and forty'] },
  { q: 'What is the hardest natural substance?', a: ['diamond', 'diamonds'] },
  { q: 'In which year did the Berlin Wall fall?', a: ['1989'] },
  { q: 'What is the largest ocean?', a: ['pacific', 'the pacific'] },
  { q: 'Who painted the Mona Lisa?', a: ['leonardo da vinci', 'da vinci'] },
  { q: 'What is the square root of 144?', a: ['12', 'twelve'] },
];

const RIDDLES = [
  { q: 'I have keys but no locks, space but no room. You can enter, but you cannot exit. What am I?', a: ['keyboard'] },
  { q: 'The more you take, the more you leave behind. What am I?', a: ['footsteps', 'foot steps', 'steps'] },
  { q: 'What has a head, a tail, is brown, and has no body?', a: ['coin', 'a coin', 'money'] },
  { q: 'What can travel around the world while staying in a corner?', a: ['stamp', 'a stamp', 'postage stamp'] },
  { q: 'What has hands but cannot clap?', a: ['clock', 'a clock'] },
  { q: 'What gets wetter the more it dries?', a: ['towel', 'a towel'] },
  { q: 'I am tall when I am young and short when I am old. What am I?', a: ['candle', 'a candle'] },
  { q: 'What has many teeth but cannot bite?', a: ['comb', 'a comb', 'zipper'] },
  { q: 'What runs but never walks, has a bed but never sleeps?', a: ['river', 'a river'] },
];

const QUOTES = [
  { text: 'We are what we repeatedly do. Excellence, then, is not an act, but a habit.', author: 'Aristotle' },
  { text: 'The only way to do great work is to love what you do.', author: 'Steve Jobs' },
  { text: 'Simplicity is the ultimate sophistication.', author: 'Leonardo da Vinci' },
  { text: 'It always seems impossible until it is done.', author: 'Nelson Mandela' },
  { text: 'The best way to predict the future is to invent it.', author: 'Alan Kay' },
  { text: 'Discipline is choosing between what you want now and what you want most.', author: 'Abraham Lincoln' },
  { text: 'Everything should be made as simple as possible, but not simpler.', author: 'Albert Einstein' },
  { text: 'Do not watch the clock. Do what it does and keep going.', author: 'Sam Rayburn' },
];

const JOKES = [
  'A slime walks into a bar. The barkeeper says "We do not serve your kind." The slime says "So pour me a drink instead."',
  'Why do programmers prefer dark mode? Because light attracts bugs.',
  'I told my wife I was checking the smoke alarm. She said "Good, it has been beeping for six hours."',
  'The vault asked the robber for a password. He said "letmein". The vault said "close, but that is the WiFi."',
  'Owner Aphecks programmed the arcade door. It only opens for people who have paid their taxes. Nobody can get in.',
  'A Klerk asked the casino why the slot machines hum. "Because," said the owner, "they are thinking about it."',
  'Why was the math book sad? It had too many problems.',
  'I would tell you a UDP joke, but you might not get it.',
];

const STORY = [
  'The iKON streetlights hum one octave lower tonight.',
  'Somewhere in the vault district, a vault alarm tests itself.',
  'Owner Aphecks has not blinked in six hours.',
  'Rain taps the academy roof like it wants in.',
  'A Klerk courier runs past without looking up.',
  'The neon signs flicker in a pattern that means nothing.',
  'Somebody left a crate of K-Cash on the corner. Nobody moves it.',
  'The factory siren goes unanswered again.',
  'A fight breaks out near the slots. It ends quickly.',
  'The house always smiles. That is the warning.',
];

// ───────────────────────────────────────────────────────────
// HELPERS
// ───────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const clamp = (v) => Math.max(0, Math.floor(Number(v) || 0));
const kc = (v) => `${Number(v || 0).toLocaleString('en-US')} ${CASH}`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

/** Render and send a tic-tac-toe board card with a text fallback. */
async function sendTttBoard(reply, event, cards, profile, api, o, bodyPrefix) {
  const pic1 = await profile.picture(String(o.challengerUid), api);
  const pic2 = await profile.picture(String(o.acceptorUid), api);
  const card = await cards.tttCard({
    challenger: o.challenger, acceptor: o.acceptor, board: o.board, bet: o.bet,
    turn: o.turn, status: o.status || 'playing', winner: o.winner, pic1, pic2,
  });
  const body = `${bodyPrefix || ''}\n💵 Pot: ${kc(o.bet)}\n${o.status === 'won' ? `🏆 ${o.winner || 'Someone'} wins!` : o.status === 'draw' ? '🤝 Draw — stakes returned.' : `⏳ ${o.turn || 'Next'}'s turn`}\n💡 Reply with a number 1-9 to play!`;
  return await reply({
    body,
    attachment: card ? { type: 'image', data: { url: card } } : null,
  }, event.messageID);
}

/** Render and send a hangman card with a text fallback. */
async function sendHangmanCard(reply, event, cards, profile, api, o, bodyPrefix) {
  const pic = await profile.picture(String(event.senderID), api);
  const card = await cards.hangmanCard({
    word: o.word, guessed: o.guessed, lives: o.lives, bet: o.bet,
    solved: o.solved || false, pic,
  });
  const body = `${bodyPrefix || ''}\n💰 Pot: ${kc(o.bet)}\n${o.solved ? `🏆 Solved! The word was "${o.word}".` : o.lives <= 0 ? `💀 The rope takes you. The word was "${o.word}".` : `⏳ Guess a letter: !hangletter <a-z>`}\n📖 ${story()}`;
  return await reply({
    body,
    attachment: card ? { type: 'image', data: { url: card } } : null,
  }, event.messageID);
}

const story = () => pick(STORY);

/** Send a canvas card with a plain-text fallback, using a per-command accent. */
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
  const lines = [title, '', body, '', footer].filter(Boolean);
  await reply(lines.join('\n'), event.messageID);
}

/** Add coins without counting it as a win (no bet was at risk). */
async function credit(userDoc, amount, action, metadata = {}) {
  const rec = g(userDoc);
  rec.lastPlayed = new Date();
  await economy.addMoney(userDoc, amount, action, metadata);
  await save(userDoc);
  return userDoc.coins;
}

/** Remove coins (a loss or fine). Mirrors credit but subtracts. */
async function debit(userDoc, amount, action, metadata = {}) {
  const rec = g(userDoc);
  rec.lastPlayed = new Date();
  await economy.removeMoney(userDoc, amount, action, metadata);
  await save(userDoc);
  return userDoc.coins;
}

/** Persist a document, tolerating offline mode. */
async function save(doc) {
  if (!doc || doc.transient) return;
  try {
    await doc.save();
  } catch { /* the reply still shows the outcome */ }
}

/** Append one line to the audit ledger. Never throws. */
async function ledger(uid, action, amount, balanceAfter, metadata = {}) {
  if (!mongo.isReady()) return;
  try {
    await new Economy({ uid, action, amount, balanceAfter, metadata }).save();
  } catch { /* auditing is best effort */ }
}

/**
 * The per-user games record, backfilled field by field.
 *
 * Backfilling the whole object at once is not enough: an older document can
 * have `games` present but a field missing, and `undefined + 1` is NaN, which
 * would then persist straight into the leaderboards.
 */
function g(userDoc) {
  if (!userDoc.games || typeof userDoc.games !== 'object') userDoc.games = {};
  const rec = userDoc.games;
  for (const f of ['wins', 'losses', 'wagered', 'bestWin', 'luckyCharm', 'streak', 'towerFloor', 'towerBest', 'godWins']) {
    if (!Number.isFinite(rec[f])) rec[f] = 0;
  }
  if (!Number.isFinite(rec.lastPlayed)) rec.lastPlayed = null;
  return rec;
}

/** Take a bet. Returns { ok } or { ok:false, reason } so callers can reply. */
async function wager(userDoc, amount, action) {
  if (amount <= 0) return { ok: false, reason: '❌ Bet must be more than 0.' };
  if ((userDoc.coins || 0) < amount) return { ok: false, reason: BROKE };

  const rec = g(userDoc);
  rec.wagered = clamp(rec.wagered) + amount;
  rec.lastPlayed = new Date();
  await economy.removeMoney(userDoc, amount, action, { bet: amount });
  await save(userDoc);
  return { ok: true };
}

/** Pay a winner. Returns the new wallet. */
async function payout(userDoc, amount, action, metadata = {}) {
  const rec = g(userDoc);
  rec.wins = clamp(rec.wins) + 1;
  rec.streak = clamp(rec.streak) + 1;
  if (amount > clamp(rec.bestWin)) rec.bestWin = amount;
  await economy.addMoney(userDoc, amount, action, metadata);
  await save(userDoc);
  return userDoc.coins;
}

/** Record a loss. The coins were already taken by wager(). */
async function recordLoss(userDoc, action) {
  const rec = g(userDoc);
  rec.losses = clamp(rec.losses) + 1;
  rec.streak = 0;
  await save(userDoc);
  await economy.recordTransaction(userDoc.uid, action, 0, economy.getWallet(userDoc), { lost: true });
}

/**
 * Resolve a lit bomb: the holder is blown up and the pot is paid out.
 *
 * A bot cannot promise a background timer will survive a restart, so
 * the bomb has no clock of its own. It is resolved the next time
 * anybody looks at it — a pass, a fresh light, or the expiry check —
 * which is also what stops the pot from silently vanishing, the thing
 * it used to do: a stake was taken by wager() and never paid to
 * anyone.
 *
 * The pot goes to whoever passed it last. A bomb that goes off before
 * it was ever passed is refunded to the hunter who lit it, so no
 * stake is ever dropped on the floor.
 */
async function detonateBomb(group, reason) {
  const bomb = group.gameBomb;
  if (!bomb) return null;

  const pot = clamp(bomb.amount);
  const holderUid = String(bomb.holderUid || '');
  const holderName = bomb.holderName || 'someone';
  const passerUid = bomb.passedFrom ? String(bomb.passedFrom) : '';
  const passerName = bomb.passedFromName || '';
  const litUid = bomb.litBy ? String(bomb.litBy) : holderUid;
  const litName = bomb.litByName || holderName;
  const litCount = clamp(bomb.passes);

  group.gameBomb = undefined;
  await save(group);

  const wonByPasser = Boolean(passerUid) && passerUid !== holderUid;
  const winnerUid = wonByPasser ? passerUid : litUid;
  const winnerName = wonByPasser ? passerName : litName;

  if (pot > 0 && winnerUid) {
    const winner = await User.findOne({ uid: winnerUid });
    if (winner) {
      // A refund hands the stake back without counting as a win;
      // a pot won from a pass does. Always through payout() so the
      // ledger, wins and streak are recorded — never direct coin writes.
      if (wonByPasser) {
        await payout(winner, pot, 'game:bomb_pot', { holderUid, holderName, reason });
      } else {
        await payout(winner, pot, 'game:bomb_refund', { holderUid, holderName, reason });
      }
    }
  }

  return { pot, holderUid, holderName, winnerUid, winnerName, wonByPasser, litCount };
}

/** The blast report, shared by the fuse, expiry and re-light paths. */
function boomMessage(done, headline) {
  if (!done) return '💣 Nothing to report.';
  const lines = [
    '💣 **BOOM**',
    '· · · · · · ·',
    headline,
    `📮 It blew up in ${done.holderName}'s hands.`,
  ];
  if (done.pot > 0) {
    if (done.wonByPasser) {
      lines.push(`🏆 ${done.winnerName} ditched it in time and takes the ${kc(done.pot)} pot.`);
    } else {
      lines.push(`↩️ It never moved — ${done.winnerName}'s ${kc(done.pot)} stake is returned.`);
    }
  }
  lines.push(`📖 ${story()}`);
  return lines.join('\n');
}

/** Permanent luck bonus, as a probability nudge. Capped so it stays a nudge. */
function luck(userDoc) {
  return Math.min(0.15, clamp(g(userDoc).luckyCharm) * 0.01);
}

/**
 * Parse a bet amount.
 *
 * Deliberately does NOT clamp to the wallet: an unaffordable bet must be
 * refused with the "Broke ass" line rather than quietly shrunk to whatever the
 * hunter can afford, or a typo silently wipes their whole balance.
 */
function betArg(args, fallback) {
  const raw = Number.parseInt(
    String(args[0] || '').replace(/[,k]/gi, (m) => (m.toLowerCase() === 'k' ? '000' : '')),
    10,
  );
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return raw;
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

/** resolveTarget with the two failure replies already sent. */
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

/**
 * Same as `targetOr`, for a command that takes a bet after the name.
 *
 * A typed name can contain spaces, so `betArg(args.slice(1))` was reading the
 * second half of a two-word name as the stake. Resolving the name first and
 * taking the stake from whatever it did not eat fixes both at once.
 *
 * @returns {Promise<{target:object|null, consumed:number}>} already replied on failure
 */
async function targetArgsOr(reply, messageID, args, event, label, api) {
  const list = Array.isArray(args) ? args : [];
  if (!list[0]) {
    await reply(`❌ Usage: \`!${label} <user> [amount]\` — tag somebody in this chat.`, messageID);
    return { target: null, consumed: 0 };
  }
  const { target, consumed } = await userTarget.resolveArgs(list, event, api, { doc: true });
  if (!target) {
    await reply(`❌ No hunter found for \`${list.join(' ')}\`.`, messageID);
    return { target: null, consumed: 0 };
  }
  return { target, consumed };
}

/** Refuse the command when the hunter is banned from the arcade. */
async function bannedCheck(reply, userDoc, event) {
  const left = cache.gameBanLeft(userDoc.uid);
  if (left <= 0) return false;
  await reply(
    `🚫 **THE ARCADE HAS BANNED YOU**\n`
    + '· · · · · · ·\n'
    + `⏳ Back in ${fmt.dur(Math.ceil(left / 1000))}.\n`
    + `📖 You pulled the trigger. Do it again in an hour.`,
    event.messageID,
  );
  return true;
}

/**
 * `!xxxaccept no` declines a duel inside the accept command itself, which
 * saves a whole command slot versus a dedicated deny command.
 * @returns {Promise<boolean>} true when the hunter ducked, caller must stop
 */
async function duck(game, args, userDoc, reply, event) {
  if (String(args[0] || '').toLowerCase() !== 'no') return false;
  cache.takePendingGame(game, event.threadID, String(event.senderID));
  await reply(`🚫 ${userDoc.name} ducks the ${game}. The pot stays untouched.`, event.messageID);
  return true;
}

/** The other player's mark on a tic-tac-toe board. */
function opposite(mark) {
  return mark === '⭕' ? '❌' : '⭕';
}

/** Render the 4x4 mini-chess board. Shared so the two views cannot disagree. */
function chessBoard(board) {
  const grid = [
    [null, null, null, null],
    [null, null, null, null],
    [null, null, null, null],
    [null, null, null, null],
  ];
  for (const [p, ch] of [[board.wK, '♔'], [board.wN, '♘'], [board.bK, '♚'], [board.bN, '♞']]) {
    if (p) grid[p[1]][p[0]] = ch;
  }
  return '  a b c d\n'
    + grid.map((row, i) => `${i + 1} ${row.map((c) => c || '·').join(' ')}`).join('\n');
}

/** Every command in this module, in registration order. */
const commands = [];

// ───────────────────────────────────────────────────────────
// WORD GAMES
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'hangmanbet',
    aliases: ['hm'],
    category: 'games',
    description: '🔤 Hangman — guess the word one letter at a time, ropes included',
    usage: '!hangmanbet [amount]',
    hint: 'Defaults to a 20,000 coin stake. Every wrong letter burns a rope; solve it with `!hangletter <a-z>` before six wrong guesses and the pot doubles. Six wrong and the rope takes you — stake lost.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'hangmanbet', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🔤');

      const bet = betArg(args, 20000);
      const staked = await wager(userDoc, bet, 'game:hangman');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const WORDS = ['arcade', 'klerk', 'vault', 'neon', 'casino', 'factory', 'courier', 'alchemy',
        'monopoly', 'lantern', 'obsidian', 'paradox', 'quartz', 'reverie', 'spectrum', 'threshold'];
      const word = pick(WORDS);
      cache.setGameState(event.senderID, 'hangman', {
        word, bet, guessed: [], lives: 6,
      }, 5 * 60 * 1000);

      // Render hangman card with real Facebook avatar.
      const pic = await profile.picture(event.senderID, api);
      const card = await cards.hangmanCard({
        word, guessed: [], lives: 6, bet, solved: false, pic,
      });

      await reply({
        body: `🔤 **HANGMAN** — ${kc(bet)} on the line\n💡 Guess a letter: \`!hangletter <a-z>\`\n📖 ${story()}`,
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);
    }),
  });

  commands.push({
    name: 'hangletter',
    aliases: ['hl'],
    category: 'games',
    hiddenFromMenu: true,
    description: '🔤 Guess one letter of your open hangman word',
    usage: '!hangletter <a-z>',
    hint: 'One letter at a time, a-z only. Six ropes total: solve the word and the pot (2x your `!hangmanbet` stake) pays out; run out of ropes and the stake is lost. Opens a fresh game with `!hangmanbet`.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'hangletter', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🔤');

      const state = cache.getGameState(event.senderID);
      if (!state || state.game !== 'hangman') {
        await reply('📭 No hangman game open. Start one with `!hangmanbet`.', event.messageID);
        return;
      }

      const guess = String(args[0] || '').toLowerCase().replace(/[^a-z]/g, '');
      if (guess.length !== 1) {
        await reply('❌ One letter at a time, a-z only.', event.messageID);
        return;
      }

      const { word, bet } = state.payload;
      const guessed = state.payload.guessed;
      if (guessed.includes(guess)) {
        await reply(`🔤 You already guessed **${guess}**.`, event.messageID);
        return;
      }

      guessed.push(guess);
      const board = word.split('').map((ch) => (guessed.includes(ch) ? ch : '_')).join(' ');
      const lives = clamp(state.payload.lives);

      if (word.includes(guess)) {
        // Every letter revealed is a win. Without this the game could only be
        // lost: the board filled up and nothing ever paid out.
        const solved = word.split('').every((ch) => guessed.includes(ch));
        if (solved) {
          cache.clearGameState(event.senderID);
          await payout(userDoc, bet * 2, 'game:hangman_win', { word, bet });
          await sendHangmanCard(reply, event, cards, profile, api, {
            word, guessed, lives, bet, solved: true,
          }, `🔤 🏆 **SOLVED** — ${word}\n💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}`);
          return;
        }

        cache.setGameState(event.senderID, 'hangman', state.payload, 5 * 60 * 1000);
        await sendHangmanCard(reply, event, cards, profile, api, {
          word, guessed, lives, bet, solved: false,
        }, `🔤 ✅ **${guess}** is in the word.\n💡 Keep going: !hangletter <a-z>`);
        return;
      }

      const left = lives - 1;
      if (left <= 0) {
        cache.clearGameState(event.senderID);
        await recordLoss(userDoc, 'game:hangman_loss');
        await sendHangmanCard(reply, event, cards, profile, api, {
          word, guessed, lives: 0, bet, solved: false,
        }, `🔤 💀 **The rope takes you.** The word was **${word}**.\n💸 -${kc(bet)}`);
        return;
      }

      state.payload.lives = left;
      cache.setGameState(event.senderID, 'hangman', state.payload, 5 * 60 * 1000);
      await sendHangmanCard(reply, event, cards, profile, api, {
        word, guessed, lives: left, bet, solved: false,
      }, `🔤 ❌ No **${guess}** in there.\n💡 Keep going: !hangletter <a-z>`);
    }),
  });

  commands.push({
    name: 'mathduel',
    aliases: ['md'],
    category: 'games',
    description: '🧮 Math duel @user — first correct answer takes the pot',
    usage: '!mathduel <user> <amount>',
    hint: 'A question and a pot. The first correct answer takes all of it, and the clock is sixty seconds. The target answers with `!mathaccept` to take it, or `!mathaccept no` to duck. The acceptor answers with `!mathsolve <number>`.',
    cooldown: 120,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'mathduel', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🧮');

      const { target, consumed } = await targetArgsOr(reply, event.messageID, args, event, 'mathduel', api);
      if (!target) return;
      const bet = betArg(args.slice(consumed), 1000);
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Doing sums with yourself is not a duel.', event.messageID);
        return;
      }
      if ((target.coins || 0) < bet) {
        await reply(`💸 ${target.name} only has ${kc(target.coins)}.`, event.messageID);
        return;
      }

      const parked = cache.setPendingGame('mathduel', event.threadID, String(target.uid), {
        fromUid: String(event.senderID), fromName: userDoc.name, bet,
      });
      if (!parked) {
        await reply(`⏳ ${target.name} already has a math duel.`, event.messageID);
        return;
      }
      const mathMsg = await sendCard(reply, event, api, userDoc, {
        title: '🧮 MATH DUEL', emoji: '🧮',
        body: `💵 Pot: ${kc(bet)}\n⏳ ${target.name}: reply \`accept\` to take the duel, or \`no\` to duck.`,
        footer: story(),
        accent: '#3aa0ff',
      });
      if (mathMsg && mathMsg.messageID) {
        cache.setChallengeHandler(mathMsg.messageID, {
          game: 'mathduel', challengerUid: String(event.senderID), targetUid: String(target.uid),
          threadID: event.threadID, bet,
        });
      }
    }),
  });

  commands.push({
    name: 'mathaccept',
    aliases: ['ma'],
    category: 'games',
    description: '🧮 Take a math duel — solve with !mathsolve before 60 seconds',
    usage: '!mathaccept',
    hint: 'Both sides stake before the question appears, so the pot is real coins on both sides. Sixty seconds to solve with `!mathsolve <number>`; first right answer takes the doubled pot, a wrong answer pays the bet. Cross: `!mathduel`.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ args, event, userDoc, reply, react, api }) => guard(reply, event.messageID, 'mathaccept', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🧮');

      if (await duck('mathduel', args, userDoc, reply, event)) return;
      const challenge = cache.takePendingGame('mathduel', event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 No math duel waiting.', event.messageID);
        return;
      }
      const challenger = await User.findOne({ uid: challenge.fromUid });
      if (!challenger) {
        await reply('❌ Challenger left the city.', event.messageID);
        return;
      }

      const bet = challenge.bet;
      if ((userDoc.coins || 0) < bet || (challenger.coins || 0) < bet) {
        await reply('❌ Pot uncovered. Void.', event.messageID);
        return;
      }

      // Both sides stake before the question is asked. Without this a correct
      // answer paid out 2x the bet that had never been collected from either
      // side, which printed coins the arcade never held.
      const a = await wager(challenger, bet, 'game:mathduel_challenger');
      if (!a.ok) { await reply(a.reason, event.messageID); return; }
      const b = await wager(userDoc, bet, 'game:mathduel_accept');
      if (!b.ok) {
        await wager(challenger, bet, 'game:mathduel_refund');
        await reply(b.reason, event.messageID);
        return;
      }

      const n = rand(12, 60) + rand(12, 60);
      cache.setGameState(event.senderID, 'mathduel', { question: n, bet }, 60 * 1000);

      const qMsg = await sendCard(reply, event, api, userDoc, {
        title: '🧮 YOUR QUESTION', emoji: '🧮',
        body: `❓ What is ${n} + ${n}?\n💵 Pot: ${kc(bet * 2)}\n⏱️ 60 seconds. Reply with the answer, or \`!mathsolve <number>\``,
        footer: story(),
        accent: '#3aa0ff',
      });
      if (qMsg && qMsg.messageID) {
        cache.setReplyHandler(qMsg.messageID, {
          game: 'mathduel', threadID: event.threadID, uid: String(event.senderID),
          handler: 'mathsolve', bet, ttlMs: 60 * 1000,
        });
      }
    }),
  });

  commands.push({
    name: 'mathsolve',
    aliases: ['ms'],
    category: 'games',
    description: '✅ Answer your open math duel question',
    usage: '!mathsolve <number>',
    hint: 'Answer your open math duel with a number. Correct: you take the doubled pot set up by `!mathaccept`. Wrong: your bet is lost and the question closes. Sixty-second clock.',
    cooldown: 5,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ args, event, userDoc, reply, react, api }) => guard(reply, event.messageID, 'mathsolve', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✅');

      const state = cache.getGameState(event.senderID);
      if (!state || state.game !== 'mathduel') {
        await reply('📭 No math question open. Take a duel with `!mathaccept`.', event.messageID);
        return;
      }

      const guess = Number.parseInt(args[0], 10);
      // Cleared up front so a wrong guess cannot be retried against the same
      // question, whatever the clock says afterwards.
      cache.clearGameState(event.senderID);
      const q = state.payload.question;
      const answer = q * 2;
      const bet = state.payload.bet;

      if (guess === answer) {
        await payout(userDoc, bet * 2, 'game:mathduel_win', { answer, bet });
        await sendCard(reply, event, api, userDoc, {
          title: '✅ CORRECT', emoji: '🧮',
          body: `${answer} — correct!\n💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      await recordLoss(userDoc, 'game:mathduel_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '❌ WRONG', emoji: '🧮',
        body: `${q} + ${q} = ${answer}\n💸 -${kc(bet)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'chainword',
    aliases: ['cw'],
    category: 'games',
    description: '⛓️ Chain word — last letter starts the next, break it and pay 20,000',
    usage: '!chainword <word>',
    hint: 'Opening a chain stakes 20,000 coins. Keep the last letter matching or pay 20,000 to break someone else\'s chain and end it. The chain lives ten minutes per chat. Cross: `!bank`, `!shop` to refill.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'chainword', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('⛓️');

      const word = String(args[0] || '').toLowerCase().trim();
      if (!/^[a-z]{3,20}$/.test(word)) {
        await reply('❌ Usage: `!chainword <word>` — 3 to 20 letters, a-z only.', event.messageID);
        return;
      }

      const chain = cache.getGameState(`chain:${event.threadID}`);
      const open = chain && chain.payload && chain.payload.open;

      // Starting a chain, or continuing one the hunter opened themselves.
      if (!open || open.ownerUid === String(event.senderID)) {
        if (!open) {
          const staked = await wager(userDoc, 20000, 'game:chainword');
          if (!staked.ok) {
            await reply(staked.reason, event.messageID);
            return;
          }
        }
        cache.setGameState(`chain:${event.threadID}`, 'chain', {
          open: { ownerUid: String(event.senderID), last: word.slice(-1), words: [word] },
        }, 10 * 60 * 1000);
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ CHAIN STARTED', emoji: '⛓️',
          body: `📝 ${word}\n▶️ Next word must start with **${word.slice(-1)}**. Break it and pay 20,000.\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#a855f7',
        });
        return;
      }

      // Somebody else's chain: this hunter must supply a matching word or pay.
      if (word[0] !== open.last) {
        const staked = await wager(userDoc, 20000, 'game:chainword_break');
        if (!staked.ok) {
          await reply(staked.reason, event.messageID);
          return;
        }
        cache.clearGameState(`chain:${event.threadID}`);
        await recordLoss(userDoc, 'game:chainword_break');
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ CHAIN BROKEN', emoji: '💥',
          body: `"${word}" starts with ${word[0]}, not ${open.last}.\n💸 -${kc(20000)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#ff4444',
        });
        return;
      }

      open.last = word.slice(-1);
      open.words.push(word);
      cache.setGameState(`chain:${event.threadID}`, 'chain', { open }, 10 * 60 * 1000);
      await sendCard(reply, event, api, userDoc, {
        title: `⛓️ ${open.words.length} IN THE CHAIN`, emoji: '⛓️',
        body: `📝 ${open.words.join(' → ')}\n▶️ Next word must start with **${open.last}**.\n👛 Wallet: ${kc(userDoc.coins)}`,
        footer: story(),
        accent: '#a855f7',
      });
    }),
  });

  commands.push({
    name: 'bombgame',
    aliases: ['bomb'],
    category: 'games',
    description: '💣 Light the group bomb — it ticks, then somebody is holding it',
    usage: '!bombgame <amount>',
    hint: 'Default stake 1000 coins; the fuse burns 2-5 passes and only `!passbomb @user` moves it. Whoever holds it at zero pays the pot — add `!passbomb @user [amount]` to top up the pot before you pass it on. Cross: `!passbomb`, `!bank`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'bombgame', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('💣');

      if (!mongo.isReady()) {
        await reply('❌ The bomb needs the city grid online. Try again shortly.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) });
      if (!group) {
        await reply('❌ No arcade record for this chat yet.', event.messageID);
        return;
      }

      // One bomb at a time. A bomb already ticking is resolved
      // before a new one is lit, otherwise a second stake would
      // be wagered and then dropped — the old code kept the old
      // pot and threw the new stake away.
      if (group.gameBomb && group.gameBomb.holderUid) {
        const cold = group.gameBomb.expires && new Date(group.gameBomb.expires).getTime() < Date.now();
        if (!cold) {
          await reply(
            `💣 A bomb is already ticking in ${group.gameBomb.holderName}'s hands.\n`
            + `⏱️ ${clamp(group.gameBomb.fuse)} pass(es) left before it blows. Pass it with \`!passbomb\` first.`,
            event.messageID,
          );
          return;
        }
        const done = await detonateBomb(group, 'expired');
        await reply(boomMessage(done, 'The old bomb cooled off and blew up where it sat.'), event.messageID);
      }

      const bet = betArg(args, 1000);
      const staked = await wager(userDoc, bet, 'game:bomb');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const fuse = rand(2, 5);
      const litBefore = group.gameBomb ? clamp(group.gameBomb.passes) : 0;
      group.gameBomb = {
        holderUid: String(event.senderID),
        holderName: userDoc.name,
        amount: bet,
        passes: litBefore + 1,
        fuse,
        litBy: String(event.senderID),
        litByName: userDoc.name,
        passedFrom: '',
        passedFromName: '',
        expires: new Date(Date.now() + 10 * 60 * 1000),
      };
      try {
        await group.save();
      } catch {
        await reply('❌ The bomb would not light. Your stake is back.', event.messageID);
        await payout(userDoc, bet, 'game:bomb_refund', { bet });
        return;
      }

      await sendCard(reply, event, api, userDoc, {
        title: '💣 THE BOMB IS LIT', emoji: '💣',
        body: `⏱️ It blows after ${fuse} pass(es). Nobody can defuse it — only pass it.\n📮 ${userDoc.name}, you are holding it. Pass it with \`!passbomb @user\`.\n🪙 Add to the pot when you pass: \`!passbomb @user [amount]\`.\n🔁 Bombs lit: ${group.gameBomb.passes}\n💵 It carries ${kc(bet)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'passbomb',
    aliases: ['pb'],
    category: 'games',
    hiddenFromMenu: true,
    description: '💣 Pass the lit bomb to somebody else in this chat',
    usage: '!passbomb @user',
    hint: 'Hand the lit bomb to a tagged hunter; the fuse ticks down and zero passes means it blows in their hands — the pot then goes to the passer. Top up with `!passbomb @user [amount]` before you hand it over. Cross: `!bombgame`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ api, args, userDoc, reply, react, event }) => guard(reply, event.messageID, 'passbomb', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('💣');

      if (!mongo.isReady()) {
        await reply('❌ The bomb needs the city grid online. Try again shortly.', event.messageID);
        return;
      }
      const group = await Group.findOne({ tid: String(event.threadID) });
      if (!group || !group.gameBomb || !group.gameBomb.holderUid) {
        await reply('💣 Nothing is ticking. Light it with `!bombgame`.', event.messageID);
        return;
      }

      // Out of time: it blows up where it sits and the pot
      // is paid out, instead of rolling under the seats with
      // nobody paid and the stake gone.
      if (group.gameBomb.expires && new Date(group.gameBomb.expires).getTime() < Date.now()) {
        const done = await detonateBomb(group, 'expired');
        await reply(boomMessage(done, 'It cooled off and blew up where it sat.'), event.messageID);
        return;
      }

      if (String(group.gameBomb.holderUid) !== String(event.senderID)) {
        await reply(`💣 ${group.gameBomb.holderName} is holding it. Not you.`, event.messageID);
        return;
      }

      const target = await targetOr(reply, event.messageID, args[0], event, 'passbomb', api);
      if (!target) return;
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot pass the bomb to yourself.', event.messageID);
        return;
      }

      // The passer may raise the pot. The top-up is
      // collected before the bomb moves, so it is at risk
      // from the moment it leaves their hands.
      const topUp = args[1] ? betArg(args.slice(1), 0) : 0;
      if (topUp > 0) {
        const topped = await wager(userDoc, topUp, 'game:bomb_topup');
        if (!topped.ok) {
          await reply(topped.reason, event.messageID);
          return;
        }
        group.gameBomb.amount = clamp(group.gameBomb.amount) + topUp;
      }

      // Remember who handed it over, then move it and tick
      // the fuse down. The passer is recorded before the
      // holder moves, so a blast on this pass pays them.
      group.gameBomb.passedFrom = String(event.senderID);
      group.gameBomb.passedFromName = userDoc.name;
      group.gameBomb.holderUid = String(target.uid);
      group.gameBomb.holderName = target.name;
      group.gameBomb.fuse = clamp(group.gameBomb.fuse) - 1;

      // The fuse ran out on this pass: it blows up in the
      // recipient's hands and the pot goes to the passer.
      if (group.gameBomb.fuse <= 0) {
        const done = await detonateBomb(group, 'fuse');
        await reply(boomMessage(done, `It blew up in ${done.holderName}'s hands.`), event.messageID);
        return;
      }

      try {
        await group.save();
      } catch {
        await reply('❌ The pass failed. The bomb is still yours.', event.messageID);
        return;
      }

      await sendCard(reply, event, api, userDoc, {
        title: '💣 PASSED', emoji: '💣',
        body: `📮 ${target.name}, it is yours now. ${clamp(group.gameBomb.fuse)} pass(es) left before it blows.\n💵 It carries ${kc(group.gameBomb.amount)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

// ───────────────────────────────────────────────────────────
// BOARD GAMES — tic-tac-toe and 4x4 mini chess
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'tictactoe',
    aliases: ['ttt'],
    category: 'games',
    description: '⭕ Tic-tac-toe @user — first to a line takes the pot',
    usage: '!tictactoe <user> <amount>',
    hint: 'Nine squares and a pot. First to a line takes it, and the other person is told to wait for their turn. The target answers with `!tttaccept` to take it, or `!tttaccept no` to duck. Play moves with `!tttplay <1-9>`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'tictactoe', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('⭕');

      const { target, consumed } = await targetArgsOr(reply, event.messageID, args, event, 'tictactoe', api);
      if (!target) return;
      const bet = betArg(args.slice(consumed), 1000);
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ Tic-tac-toe needs two hunters.', event.messageID);
        return;
      }
      if ((target.coins || 0) < bet) {
        await reply(`💸 ${target.name} only has ${kc(target.coins)}.`, event.messageID);
        return;
      }

      const parked = cache.setPendingGame('ttt', event.threadID, String(target.uid), {
        fromUid: String(event.senderID), fromName: userDoc.name, bet,
      });
      if (!parked) {
        await reply(`⏳ ${target.name} already has a board waiting.`, event.messageID);
        return;
      }
      const boardMsg = await sendCard(reply, event, api, userDoc, {
        title: '⭕ TIC-TAC-TOE', emoji: '⭕',
        body: `💵 Pot: ${kc(bet)}\n⏳ ${target.name}: reply \`accept\` to take the duel, or \`no\` to duck.`,
        footer: story(),
        accent: '#ff9900',
      });
      if (boardMsg && boardMsg.messageID) {
        cache.setChallengeHandler(boardMsg.messageID, {
          game: 'ttt', challengerUid: String(event.senderID), targetUid: String(target.uid),
          threadID: event.threadID, bet,
        });
      }
    }),
  });

  commands.push({
    name: 'tttaccept',
    aliases: ['ta'],
    category: 'games',
    description: '⭕ Take a tic-tac-toe duel — pass a square to play first',
    usage: '!tttaccept [1-9]',
    hint: 'Both sides stake before the board opens, so the pot is covered. Pass `[1-9]` to play your first square, or accept bare and move with `!tttplay <1-9>`. First to a line takes the doubled pot. Cross: `!tictactoe`.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'tttaccept', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('⭕');

      if (await duck('ttt', args, userDoc, reply, event)) return;
      const challenge = cache.takePendingGame('ttt', event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 No board waiting for you.', event.messageID);
        return;
      }
      const challenger = await User.findOne({ uid: challenge.fromUid });
      if (!challenger) {
        await reply('❌ Challenger left the city.', event.messageID);
        return;
      }

      const bet = challenge.bet;
      if ((userDoc.coins || 0) < bet || (challenger.coins || 0) < bet) {
        await reply('❌ Pot uncovered. Void.', event.messageID);
        return;
      }

      // The acceptor may pass a square to play first, or accept bare and play
      // via !tttplay. Both are advertised, so both have to work.
      const square = Number.parseInt(args[0], 10);
      const hasSquare = args[0] !== undefined && args[0] !== '';
      if (hasSquare && (!Number.isFinite(square) || square < 1 || square > 9)) {
        cache.setPendingGame('ttt', event.threadID, String(event.senderID), challenge);
        await reply('❌ Pick a square from 1 to 9 — or `!tttaccept no` to duck.', event.messageID);
        return;
      }

      const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
      const board = new Array(9).fill(null);
      const render = () => (
        `${board[0] || '1️⃣'} ${board[1] || '2️⃣'} ${board[2] || '3️⃣'}\n`
        + `${board[3] || '4️⃣'} ${board[4] || '5️⃣'} ${board[5] || '6️⃣'}\n`
        + `${board[6] || '7️⃣'} ${board[7] || '8️⃣'} ${board[8] || '9️⃣'}`
      );
      const line = (mark) => LINES.some(([a, b, c]) => board[a] === mark && board[b] === mark && board[c] === mark);

      const a = await wager(challenger, bet, 'game:ttt_challenger');
      if (!a.ok) { await reply(a.reason, event.messageID); return; }
      const b = await wager(userDoc, bet, 'game:ttt_accept');
      if (!b.ok) {
        await wager(challenger, bet, 'game:ttt_refund');
        await reply(b.reason, event.messageID);
        return;
      }

      // Build the board card — get real Facebook avatars for both hunters.
      const pic1 = await profile.picture(challenge.fromUid, api);
      const pic2 = await profile.picture(String(event.senderID), api);
      const card = await cards.tttCard({
        challenger: challenger.name,
        acceptor: userDoc.name,
        board, bet,
        turn: hasSquare ? challenger.name : userDoc.name,
        status: 'playing',
        pic1, pic2,
      });

      // Send single message with body + attachment, falling back to text.
      const boardMsg = await reply({
        body: `⭕ **BOARD OPEN** — ${userDoc.name} takes ⭕, ${challenger.name} takes ❌.\n💵 Pot: ${kc(bet)}\n💡 Reply to this message with a number 1-9 to play!`,
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);

      // Register the board message as replyable for ttt moves
      if (boardMsg && boardMsg.messageID) {
        cache.setReplyHandler(boardMsg.messageID, {
          game: 'ttt',
          threadID: event.threadID,
          uid: hasSquare ? String(challenge.fromUid) : String(event.senderID), // Next player to move
          handler: 'ttt',
          ttlMs: 30 * 60 * 1000, // 30 minutes
        });
      }

      // Accepted without a square: open the board and let the acceptor move.
      if (!hasSquare) {
        cache.putPendingGame('tttplay', event.threadID, String(event.senderID), {
          toUid: String(challenge.fromUid), toName: challenger.name, bet, board, mark: '⭕',
        });
        await reply(`⭕ ${userDoc.name}, your turn: \`!tttplay <1-9>\` (or reply to the board)`, event.messageID);
        return;
      }

      board[square - 1] = '⭕';
      await sendTttBoard(reply, event, cards, profile, api, {
        challenger: challenger.name, acceptor: userDoc.name,
        challengerUid: challenge.fromUid, acceptorUid: String(event.senderID),
        board, bet, turn: challenger.name, status: 'playing',
      }, `⭕ ${userDoc.name} played ${square}.`);

      if (line('⭕')) {
        await payout(userDoc, bet * 2, 'game:ttt_win', { bet, square });
        await reply(
          `🏆 **YOU WIN** — ${square} completes the line!\n`
          + `💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      if (board.every((v) => v !== null)) {
        await payout(userDoc, bet, 'game:ttt_draw', { bet });
        await payout(challenger, bet, 'game:ttt_draw', { bet });
        await reply(`🤝 **DRAW.** Stakes returned.\n📖 ${story()}`, event.messageID);
        return;
      }

      // The house answers for the challenger: block a threat, else take a square.
      const empty = board.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
      const threat = (mark) => LINES.find(([x, y, z]) => (
        (board[x] === mark && board[y] === mark && board[z] === null)
        || (board[x] === mark && board[z] === mark && board[y] === null)
        || (board[y] === mark && board[z] === mark && board[x] === null)
      ));
      const winAt = threat('❌');
      const blockAt = threat('⭕');
      const spot = winAt ? winAt.find((i) => board[i] === null)
        : (blockAt ? blockAt.find((i) => board[i] === null) : pick(empty));

      board[spot] = '❌';
      await sleep(600);
      const autoMsg = await sendTttBoard(reply, event, cards, profile, api, {
        challenger: challenger.name, acceptor: userDoc.name,
        challengerUid: challenge.fromUid, acceptorUid: String(event.senderID),
        board, bet, turn: userDoc.name, status: 'playing',
      }, `❌ ${challenger.name} plays ${spot + 1}.`);

      if (line('❌')) {
        await recordLoss(userDoc, 'game:ttt_loss');
        await reply(
          `🏆 **${challenger.name} WINS** — line complete.\n`
          + `💸 -${kc(bet)}\n📖 ${story()}`,
          event.messageID,
        );
        if (autoMsg && autoMsg.messageID) cache.clearReplyHandler(autoMsg.messageID);
        return;
      }

      if (board.every((v) => v !== null)) {
        await payout(userDoc, bet, 'game:ttt_draw');
        await payout(challenger, bet, 'game:ttt_draw');
        await reply(`🤝 **FULL BOARD, DRAW.** Stakes returned.`, event.messageID);
        if (autoMsg && autoMsg.messageID) cache.clearReplyHandler(autoMsg.messageID);
        return;
      }

      const parked = cache.setPendingGame('tttplay', event.threadID, String(challenge.fromUid), {
        toUid: String(event.senderID), toName: userDoc.name, bet, board, mark: '❌',
      });
      if (parked) {
        // Register the auto-move message as replyable
        if (autoMsg && autoMsg.messageID) {
          cache.setReplyHandler(autoMsg.messageID, {
            game: 'ttt',
            threadID: event.threadID,
            uid: String(event.senderID),
            handler: 'ttt',
            ttlMs: 30 * 60 * 1000,
          });
        }
        await sendTttBoard(reply, event, cards, profile, api, {
          challenger: challenger.name, acceptor: userDoc.name,
          challengerUid: challenge.fromUid, acceptorUid: String(event.senderID),
          board, bet, turn: challenger.name, status: 'playing',
        }, `⭕ Board open. ${challenger.name}, reply \`!tttplay <1-9>\` (or reply to the board)`);
      }
    }),
  });

  commands.push({
    name: 'tttplay',
    aliases: ['tp'],
    category: 'games',
    description: '❌ Continue an open tic-tac-toe board with a square 1-9',
    usage: '!tttplay <1-9>',
    hint: 'Your mark is set when the board opens — play only empty squares 1-9, and out-of-turn taps are refused. Complete a line to take the doubled pot; a full board returns both stakes. Cross: `!tttaccept`.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'tttplay', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;

      // Skip if already handled by reply handler
      if (event._replyHandled) return;

      const challenge = cache.takePendingGame('tttplay', event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 No open board for you.', event.messageID);
        return;
      }
      // Each player owns one mark. Without this both sides would lay the same
      // mark and could "win" a line the opponent actually built.
      const mark = challenge.mark || '❌';
      await react(mark);

      const square = Number.parseInt(args[0], 10);
      if (!Number.isFinite(square) || square < 1 || square > 9 || challenge.board[square - 1]) {
        cache.setPendingGame('tttplay', event.threadID, String(event.senderID), challenge);
        await reply('❌ Pick an empty square from 1 to 9.', event.messageID);
        return;
      }

      const board = challenge.board;
      const bet = challenge.bet;
      const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
      const line = (m) => LINES.some(([x, y, z]) => board[x] === m && board[y] === m && board[z] === m);
      const render = () => (
        `${board[0] || '1️⃣'} ${board[1] || '2️⃣'} ${board[2] || '3️⃣'}\n`
        + `${board[3] || '4️⃣'} ${board[4] || '5️⃣'} ${board[5] || '6️⃣'}\n`
        + `${board[6] || '7️⃣'} ${board[7] || '8️⃣'} ${board[8] || '9️⃣'}`
      );

      board[square - 1] = mark;
      const moveMsg = await sendTttBoard(reply, event, cards, profile, api, {
        challenger: userDoc.name, acceptor: challenge.toName || 'Opponent',
        challengerUid: String(event.senderID), acceptorUid: String(challenge.toUid),
        board, bet, turn: challenge.toName, status: 'playing',
      }, `${mark} ${userDoc.name} plays ${square}.`);

      if (line(mark)) {
        await payout(userDoc, bet * 2, 'game:ttt_win', { bet, square });
        await reply(
          `🏆 **YOU WIN** — ${square} completes the line!\n`
          + `💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          event.messageID,
        );
        if (moveMsg && moveMsg.messageID) cache.clearReplyHandler(moveMsg.messageID);
        return;
      }

      if (board.every((v) => v !== null)) {
        await payout(userDoc, bet, 'game:ttt_draw', { bet });
        const other = await User.findOne({ uid: challenge.toUid });
        if (other) await payout(other, bet, 'game:ttt_draw', { bet });
        await reply('🤝 **DRAW.** Stakes returned.', event.messageID);
        if (moveMsg && moveMsg.messageID) cache.clearReplyHandler(moveMsg.messageID);
        return;
      }

      cache.setPendingGame('tttplay', event.threadID, challenge.toUid, {
        toUid: String(event.senderID), toName: userDoc.name, bet, board, mark: opposite(mark),
      });

      // Register the move message as replyable for the next player
      if (moveMsg && moveMsg.messageID) {
        cache.setReplyHandler(moveMsg.messageID, {
          game: 'ttt',
          threadID: event.threadID,
          uid: String(challenge.toUid),
          handler: 'ttt',
          ttlMs: 30 * 60 * 1000,
        });
      }
      await reply(`${challenge.toName}, your turn: \`!tttplay <1-9>\` (or reply to the board)`, event.messageID);
    }),
  });

// ───────────────────────────────────────────────────────────
// HEAD-TO-HEAD DUELS — challenge, accept (or duck), settle
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'rpsduel',
    aliases: ['rps'],
    category: 'games',
    description: '✊ Rock paper scissors duel @user — best of one, pot doubles',
    usage: '!rpsduel <user> <amount>',
    hint: 'One round of rock, paper or scissors. The pot doubles on the result. The target answers with `!rpsaccept rock|paper|scissors` to take it, or `!rpsaccept no` to duck.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ api, args, event, userDoc, reply, react }) => guard(reply, event.messageID, 'rpsduel', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✊');

      const { target, consumed } = await targetArgsOr(reply, event.messageID, args, event, 'rpsduel', api);
      if (!target) return;
      const bet = betArg(args.slice(consumed), 500);
      if (String(target.uid) === String(event.senderID)) {
        await reply('❌ You cannot rock-paper-scissors yourself.', event.messageID);
        return;
      }
      if ((target.coins || 0) < bet) {
        await reply(`💸 ${target.name} only has ${kc(target.coins)}.`, event.messageID);
        return;
      }

      const parked = cache.setPendingGame('rps', event.threadID, String(target.uid), {
        fromUid: String(event.senderID), fromName: userDoc.name, bet,
      });
      if (!parked) {
        await reply(`⏳ ${target.name} already has a throw waiting.`, event.messageID);
        return;
      }
      const card = await cards.rpsCard({
        challenger: userDoc.name,
        challengerPic: userDoc.profile || '',
        target: target.name,
        targetPic: target.profile || '',
        bet,
        outcome: 'challenge',
        story: story(),
      });
      if (card) {
        await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
        return;
      }
      await reply(`💵 Pot: ${kc(bet)}\n⏳ ${target.name}: \`!rpsaccept rock|paper|scissors\` — add \`no\` to duck.`, event.messageID);
    }),
  });

  commands.push({
    name: 'rpsaccept',
    aliases: ['rpa'],
    category: 'games',
    description: '✊ Take an RPS duel and throw your hand',
    usage: '!rpsaccept <rock|paper|scissors>',
    hint: 'Throw `rock`, `paper` or `scissors` after both sides stake. Rock beats scissors, scissors beats paper, paper beats rock; a tie returns both stakes. Cross: `!rpsduel`.',
    cooldown: 30,
    permission: 'all',
    hiddenFromMenu: true,
    execute: async ({ args, event, userDoc, reply, react, api }) => guard(reply, event.messageID, 'rpsaccept', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✊');

      if (await duck('rps', args, userDoc, reply, event)) return;
      const challenge = cache.takePendingGame('rps', event.threadID, String(event.senderID));
      if (!challenge) {
        await reply('📭 No RPS challenge for you.', event.messageID);
        return;
      }
      const challenger = await User.findOne({ uid: challenge.fromUid });
      if (!challenger) {
        await reply('❌ Challenger left. Pot void.', event.messageID);
        return;
      }

      // Aliases are accepted, but the throw is drawn from the three distinct
      // hands only. Rolling over the whole table would hand the challenger's
      // side of the table a 2-in-6 chance of any one hand.
      const HANDS = { rock: '🪨', paper: '📄', scissors: '✂️', r: '🪨', p: '📄', s: '✂️' };
      const THREE_HANDS = ['🪨', '📄', '✂️'];
      const mineRaw = String(args[0] || '').toLowerCase();
      const mine = HANDS[mineRaw];
      if (!mine) {
        // Hand the challenge back: a typo must not destroy the duel.
        cache.setPendingGame('rps', event.threadID, String(event.senderID), challenge);
        await reply('❌ Throw `rock`, `paper` or `scissors`.', event.messageID);
        return;
      }

      const bet = challenge.bet;
      if ((userDoc.coins || 0) < bet || (challenger.coins || 0) < bet) {
        await reply('❌ Pot no longer covered. Void.', event.messageID);
        return;
      }
      const a = await wager(challenger, bet, 'game:rps_challenger');
      if (!a.ok) { await reply(a.reason, event.messageID); return; }
      const b = await wager(userDoc, bet, 'game:rps_accept');
      if (!b.ok) {
        await wager(challenger, bet, 'game:rps_refund');
        await reply(b.reason, event.messageID);
        return;
      }

      const theirs = pick(THREE_HANDS);
      await reply('✊ ...', event.messageID);
      await sleep(1200);

      const BEATS = { '🪨': '✂️', '✂️': '📄', '📄': '🪨' };
      const pot = bet * 2;
      let winner;
      if (mine === theirs) winner = null;
      else if (BEATS[mine] === theirs) winner = userDoc;
      else winner = challenger;

      if (!winner) {
        await payout(userDoc, bet, 'game:rps_draw', { bet });
        await payout(challenger, bet, 'game:rps_draw', { bet });
        const card = await cards.rpsCard({
          challenger: challenger.name,
          challengerPic: challenger.profile || '',
          target: userDoc.name,
          targetPic: userDoc.profile || '',
          bet,
          outcome: 'draw',
          mine,
          theirs,
          wallet: kc(userDoc.coins),
          story: story(),
        });
        if (card) {
          await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
          return;
        }
        await reply(`${mine} vs ${theirs} — DRAW.\nStakes returned.\n👛 Wallet: ${kc(userDoc.coins)}`, event.messageID);
        return;
      }

      await payout(winner, pot, 'game:rps_win', { bet, mine, theirs });
      const loser = winner === userDoc ? challenger : userDoc;
      await recordLoss(loser, 'game:rps_loss');
      // 'win' when the current player is the winner, 'loss' otherwise.
      const outcome = winner === userDoc ? 'win' : 'loss';
      const card = await cards.rpsCard({
        challenger: challenger.name,
        challengerPic: challenger.profile || '',
        target: userDoc.name,
        targetPic: userDoc.profile || '',
        bet,
        outcome,
        mine,
        theirs,
        winner: winner.name,
        wallet: kc(userDoc.coins),
        story: story(),
      });
      if (card) {
        await reply({ attachment: { type: 'image', data: { url: card } } }, event.messageID);
        return;
      }
      await reply(`${mine} vs ${theirs}\n🏆 ${winner.name} takes ${kc(pot)}\n👛 Wallet: ${kc(userDoc.coins)}`, event.messageID);
    }),
  });

// ───────────────────────────────────────────────────────────
// SOLO GAMES — the hunter plays the house
// ───────────────────────────────────────────────────────────

  commands.push({
    name: 'russianroulette',
    aliases: ['rr', 'rrgame'],
    category: 'games',
    description: '💀 Six chambers, one bullet. Win the pot or get banned for an hour',
    usage: '!russianroulette [amount]',
    hint: 'Default stake 1000 coins. One chamber in six fires: five of six doubles your pot, one bang loses the stake and bans you from games for one hour. Luck charms do not save you here. Cross: `!bank`, `!shop`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'russianroulette', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('💀');

      const bet = betArg(args, 1000);
      const staked = await wager(userDoc, bet, 'game:russianroulette');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const bullet = rand(1, 6);
      await reply(`💀 Cylinder open. One chamber. Spinning…`, event.messageID);
      await sleep(1200);

      if (bullet !== 1) {
        await payout(userDoc, bet * 2, 'game:rr_win', { bet });
        const rec = g(userDoc);
        await sendCard(reply, event, api, userDoc, {
          title: '💀 CLICK — EMPTY', emoji: '💀',
          body: `You walked away with ${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n🔥 Streak: ${rec.streak}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      cache.banFromGames(userDoc.uid, 60 * 60 * 1000);
      await recordLoss(userDoc, 'game:rr_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '💥 CLICK — BANG', emoji: '💀',
        body: `💸 -${kc(bet)}\n🚫 The arcade has banned you for one hour.\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'gambaall',
    aliases: ['gamball'],
    category: 'games',
    description: '🎰 Gamble the entire wallet in one pull. No survivors',
    usage: '!gambaall',
    hint: 'All-in on one pull: stake your entire wallet and a 30% roll doubles it, otherwise everything is gone. Your permanent lucky charm nudges the odds by at most 15%. No refunds, no halfway. Cross: `!bank`, `!shop`.',
    cooldown: 60,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gambaall', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🎰');

      const all = clamp(userDoc.coins);
      if (all <= 0) {
        await sendCard(reply, event, api, userDoc, {
          title: '💸 BROKE ASS', emoji: '💸',
          body: `Farm \`!daily\` (10,000), \`!hourly\` (2,500) first.\n📖 ${story()}`,
          footer: story(),
          accent: '#ff4444',
        });
        return;
      }

      const staked = await wager(userDoc, all, 'game:gambaall');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const rec = g(userDoc);
      await sleep(1500);

      // Luck is a nudge, not a promise: at most 15% better than fair.
      const edge = Math.random() * (1 - 2 * luck(userDoc));
      if (edge < 0.3) {
        await payout(userDoc, all * 2, 'game:gambaall_win', { all });
        await sendCard(reply, event, api, userDoc, {
          title: '🎰 JACKPOT', emoji: '🎰',
          body: `💰 ${kc(all * 2)} off a ${kc(all)} stake\n👛 Wallet: ${kc(userDoc.coins)}\n📖 The house always smiles. That is the warning.`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      await recordLoss(userDoc, 'game:gambaall_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '🎰 NOTHING', emoji: '🎰',
        body: `💸 -${kc(all)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'anarchy',
    aliases: ['ultranothing'],
    category: 'games',
    description: '🌀 Roll against the iKON algorithm. Usually nothing. Sometimes not',
    usage: '!anarchy [amount]',
    hint: 'Stake any amount and roll 1-100: 95 or higher pays triple, 80-95 refunds your stake, below 80 loses it. The algorithm decides, and it usually decides against you. Cross: `!bank`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'anarchy', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🌀');

      const bet = betArg(args, 1000);
      const staked = await wager(userDoc, bet, 'game:anarchy');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      await sleep(1000);
      const roll = rand(1, 100);
      if (roll > 95) {
        await payout(userDoc, bet * 3, 'game:anarchy_win', { bet, roll });
        await sendCard(reply, event, api, userDoc, {
          title: '🌀 THE ALGORITHM LIED', emoji: '🌀',
          body: `🎲 ${roll} — that should not have happened\n💰 +${kc(bet * 3)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      if (roll > 80) {
        await payout(userDoc, bet, 'game:anarchy_refund', { bet, roll });
        await sendCard(reply, event, api, userDoc, {
          title: '🌀 NOTHING HAPPENED', emoji: '🌀',
          body: `${roll}. Nothing happened. Your stake is returned.\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      await recordLoss(userDoc, 'game:anarchy_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '🌀 NOTHING. NOT A THING.', emoji: '🌀',
        body: `${roll}.\n💸 -${kc(bet)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'eightballultra',
    aliases: ['8ball'],
    category: 'games',
    description: '🎱 Ask the 8-Ball a question. It costs you and it always answers',
    usage: '!eightballultra <question>',
    hint: 'Fifty coins, and it always answers. The 8-Ball has never been wrong, which is the problem.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'eightballultra', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🎱');

      const q = args.join(' ').trim();
      if (!q) {
        await sendCard(reply, event, api, userDoc, {
          title: '❌ USAGE', emoji: '🎱',
          body: `!eightballultra <question> — ask it something.\n📖 ${story()}`,
          footer: story(),
          accent: '#ff4444',
        });
        return;
      }

      const staked = await wager(userDoc, 50, 'game:eightball');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      await sendCard(reply, event, api, userDoc, {
        title: '🎱 THE 8-BALL ANSWERS', emoji: '🎱',
        body: `💭 "${q}"\n⏳ ...\n📖 ${story()}`,
        footer: story(),
        accent: '#7c3aed',
      });
      await sleep(1100);
      await sendCard(reply, event, api, userDoc, {
        title: '🔮 THE 8-BALL SPEAKS', emoji: '🔮',
        body: `**${pick(EIGHT_BALL)}**\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        footer: story(),
        accent: '#06b6d4',
      });
    }),
  });

  commands.push({
    name: 'jokeultra',
    aliases: ['joke'],
    category: 'games',
    description: '😂 Tell a joke for 10 coins. The house is always laughing',
    usage: '!jokeultra',
    hint: 'Ten coins taken up front, win or lose — the joke comes from AI when it answers, from the table when it does not. You pay for the tell, not the laugh. Cross: `!shop`, `!bank`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'jokeultra', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('😂');

      // The 10 coins are charged up front rather than conditionally: Messenger
      // gives us no way to read reactions back off a message, so a "react to
      // keep your coins" mechanic could never actually be checked and would
      // just be a promise the bot cannot keep.
      const staked = await wager(userDoc, 10, 'game:joke');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      // Fresh from the AI when Groq answers, the hand-written table when
      // it does not. Either way the stake is already taken, so a game is
      // never skipped over a slow model.
      const text = (await aifun.genJoke()) || aifun.pickFresh(JOKES, 'joke');

      await sendCard(reply, event, api, userDoc, {
        title: '😂 JOKE', emoji: '😂',
        body: `**${text}**\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff9900',
      });
    }),
  });

  commands.push({
    name: 'quoteultra',
    aliases: ['quote'],
    category: 'games',
    description: '💬 Guess the author of a quote — bet on your memory',
    usage: '!quoteultra [amount]',
    hint: 'Default stake 2000 coins; pot doubles to the first right author name within 90 seconds. Answer with `!quoteanswer <name>` — a substring match counts. Wrong answer loses the bet. Cross: `!quoteanswer`.',
    cooldown: 45,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'quoteultra', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('💬');

      const bet = betArg(args, 2000);
      const staked = await wager(userDoc, bet, 'game:quote');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const q = (await aifun.genQuote()) || aifun.pickFresh(QUOTES, 'quote');
      cache.setGameState(event.senderID, 'quote', { author: q.author, bet }, 90 * 1000);
      const card = await cards.textCard({
        title: '💬 WHO SAID THIS?', emoji: '💬', body: `"${q.text}"\n\n💵 Pot: ${kc(bet * 2)}\n⏱️ 90 seconds. \`!quoteanswer <name>\`\n📖 ${story()}`,
        user: userDoc, api, accent: '#ec4899',
      });
      const msg = await reply({
        body: `💬 **WHO SAID THIS?**\n· · · · · · ·\n"${q.text}"\n\n💵 Pot: ${kc(bet * 2)}\n⏱️ 90 seconds. \`!quoteanswer <name>\`\n📖 ${story()}`,
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);
      if (msg && msg.messageID) {
        cache.setReplyHandler(msg.messageID, {
          game: 'quote', threadID: event.threadID, uid: String(event.senderID),
          handler: 'quoteanswer', bet, ttlMs: 90 * 1000,
        });
      }
    }),
  });

  commands.push({
    name: 'quoteanswer',
    aliases: ['qa'],
    category: 'games',
    hiddenFromMenu: true,
    description: '✅ Name the author of an open quote',
    usage: '!quoteanswer <author>',
    hint: 'Answer an open quote inside its 90-second window. Right: you take the doubled pot from `!quoteultra`. Wrong: the bet is lost and the quote closes. Partial author names match. Cross: `!quoteultra`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'quoteanswer', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✅');

      const state = cache.getGameState(event.senderID);
      if (!state || state.game !== 'quote') {
        await sendCard(reply, event, api, userDoc, {
          title: '📭 NO QUOTE OPEN', emoji: '💬',
          body: 'Start one with `!quoteultra`.\n📖 ' + story(),
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      const guess = String(args.join(' ')).toLowerCase().trim();
      cache.clearGameState(event.senderID);
      const author = state.payload.author;
      const bet = state.payload.bet;

      if (guess && author.toLowerCase().includes(guess)) {
        await payout(userDoc, bet * 2, 'game:quote_win', { author, bet });
        await sendCard(reply, event, api, userDoc, {
          title: '✅ CORRECT', emoji: '💬',
          body: `${author}\n💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      await recordLoss(userDoc, 'game:quote_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '❌ WRONG', emoji: '💬',
        body: `It was ${author}\n💸 -${kc(bet)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'riddleultra',
    aliases: ['riddle'],
    category: 'games',
    description: '🧩 Solve a riddle for the pot',
    usage: '!riddleultra [amount]',
    hint: 'Default stake 300 coins, pot doubles, two minutes to solve. Answer with `!riddleanswer <answer>` — word-level matching accepts close forms. Wrong or out of time loses the bet. Cross: `!riddleanswer`.',
    cooldown: 45,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'riddleultra', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🧩');

      const bet = betArg(args, 300);
      const staked = await wager(userDoc, bet, 'game:riddle');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const r = (await aifun.genRiddle()) || aifun.pickFresh(RIDDLES, 'riddle');
      cache.setGameState(event.senderID, 'riddle', { answer: r.a, bet }, 120 * 1000);
      const card = await cards.textCard({
        title: '🧩 RIDDLE', emoji: '🧩', body: `${r.q}\n\n💵 Pot: ${kc(bet * 2)}\n⏱️ 2 minutes. \`!riddleanswer <answer>\`\n📖 ${story()}`,
        user: userDoc, api, accent: '#a855f7',
      });
      const msg = await reply({
        body: `🧩 **RIDDLE**\n· · · · · · ·\n${r.q}\n\n💵 Pot: ${kc(bet * 2)}\n⏱️ 2 minutes. \`!riddleanswer <answer>\`\n📖 ${story()}`,
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);
      if (msg && msg.messageID) {
        cache.setReplyHandler(msg.messageID, {
          game: 'riddle', threadID: event.threadID, uid: String(event.senderID),
          handler: 'riddleanswer', bet, ttlMs: 120 * 1000,
        });
      }
    }),
  });

  commands.push({
    name: 'riddleanswer',
    aliases: ['ra'],
    category: 'games',
    hiddenFromMenu: true,
    description: '✅ Answer an open riddle',
    usage: '!riddleanswer <answer>',
    hint: 'Your one-shot answer to the open riddle. Right: doubled pot from `!riddleultra`. Wrong: bet lost, riddle closes. AI word matching accepts variants like "a keyboard" for "keyboard". Cross: `!riddleultra`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'riddleanswer', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✅');

      const state = cache.getGameState(event.senderID);
      if (!state || state.game !== 'riddle') {
        await sendCard(reply, event, api, userDoc, {
          title: '📭 NO RIDDLE OPEN', emoji: '🧩',
          body: 'Start one with `!riddleultra`.\n📖 ' + story(),
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      const guess = String(args.join(' ')).toLowerCase().trim();
      cache.clearGameState(event.senderID);
      const bet = state.payload.bet;

      // Word-level matching: an AI riddle may accept "a keyboard" where
      // the player typed "keyboard", but "mars" must not hit "marseille".
      const right = aifun.answerHits(guess, state.payload.answer);
      if (right) {
        await payout(userDoc, bet * 2, 'game:riddle_win', { bet });
        await sendCard(reply, event, api, userDoc, {
          title: '✅ CORRECT', emoji: '🧩',
          body: `💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      await recordLoss(userDoc, 'game:riddle_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '❌ WRONG', emoji: '🧩',
        body: `It was "${state.payload.answer[0]}"\n💸 -${kc(bet)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'triviaultra',
    aliases: ['tq'],
    category: 'games',
    description: '🧠 Trivia sprint — answer before the clock runs out',
    usage: '!triviaultra [amount]',
    hint: 'Default stake 500 coins; pot doubles, 30 seconds on the clock. A correct answer pays out plus 10 XP and a trivia win on your arcade record. Cross: `!triviaanswer`, `!bank`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'triviaultra', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('🧠');

      const bet = betArg(args, 500);
      const staked = await wager(userDoc, bet, 'game:trivia');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const t = (await aifun.genTrivia()) || aifun.pickFresh(TRIVIA, 'trivia');
      cache.setGameState(event.senderID, 'trivia', { answer: t.a, bet }, 30 * 1000);
      const card = await cards.textCard({
        title: '🧠 TRIVIA SPRINT', emoji: '🧠', body: `${t.q}\n\n💵 ${kc(bet)} on the line\n⏱️ 30 seconds. \`!triviaanswer <answer>\`\n📖 ${story()}`,
        user: userDoc, api, accent: '#06b6d4',
      });
      const msg = await reply({
        body: `🧠 **TRIVIA SPRINT** — ${kc(bet)} on the line\n· · · · · · ·\n❓ ${t.q}\n⏱️ 30 seconds. \`!triviaanswer <answer>\`\n📖 ${story()}`,
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);
      if (msg && msg.messageID) {
        cache.setReplyHandler(msg.messageID, {
          game: 'trivia', threadID: event.threadID, uid: String(event.senderID),
          handler: 'triviaanswer', bet, ttlMs: 30 * 1000,
        });
      }
    }),
  });

  commands.push({
    name: 'triviaanswer',
    aliases: [],
    category: 'games',
    hiddenFromMenu: true,
    description: '✅ Answer an open trivia question',
    usage: '!triviaanswer <answer>',
    hint: 'Answer inside the 30-second sprint opened by `!triviaultra`. Correct: doubled pot plus 10 XP. Wrong: the bet is lost and the question closes. First correct answer wins. Cross: `!triviaultra`.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'triviaanswer', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('✅');

      const state = cache.getGameState(event.senderID);
      if (!state || state.game !== 'trivia') {
        await sendCard(reply, event, api, userDoc, {
          title: '📭 NO TRIVIA OPEN', emoji: '🧠',
          body: 'Start one with `!triviaultra`.\n📖 ' + story(),
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      const guess = String(args.join(' ')).toLowerCase().trim();
      cache.clearGameState(event.senderID);
      const bet = state.payload.bet;
      const right = aifun.answerHits(guess, state.payload.answer);

      if (right) {
        await payout(userDoc, bet * 2, 'game:trivia_win', { bet });
        await xp.grantXp(userDoc, 10);
        if (!userDoc.rpg) userDoc.rpg = {}; if (!userDoc.rpg.stats) userDoc.rpg.stats = {}; userDoc.rpg.stats.triviaWins = (userDoc.rpg.stats.triviaWins || 0) + 1;
        await sendCard(reply, event, api, userDoc, {
          title: '✅ CORRECT', emoji: '🧠',
          body: `💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
        return;
      }

      await recordLoss(userDoc, 'game:trivia_loss');
      await sendCard(reply, event, api, userDoc, {
        title: '❌ WRONG', emoji: '🧠',
        body: `💸 -${kc(bet)}\n📖 ${story()}`,
        footer: story(),
        accent: '#ff4444',
      });
    }),
  });

  commands.push({
    name: 'gstats',
    aliases: ['arcadestats', 'gs'],
    category: 'games',
    description: '📊 Your arcade record — wins, losses, wagered, biggest win',
    usage: '!gstats',
    hint: 'Wins, losses, total wagered, biggest win, win rate, streak and lucky charm percent — the charm nudges every gamble by up to 15%. Your arcade record follows you across every game. Cross: `!streakgame`, `!bank`.',
    cooldown: 20,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'gstats', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('📊');

      const rec = g(userDoc);
      const played = clamp(rec.wins) + clamp(rec.losses);
      const rate = played ? Math.round((clamp(rec.wins) / played) * 100) : 0;

      await sendCard(reply, event, api, userDoc, {
        title: `📊 ${userDoc.name} — ARCADE RECORD`, emoji: '📊',
        body: `🎮 Games played: ${num(played)}\n🏆 Wins: ${num(rec.wins)} · 💀 Losses: ${num(rec.losses)}\n📉 Win rate: ${rate}%\n💸 Total wagered: ${kc(rec.wagered)}\n💰 Biggest win: ${kc(rec.bestWin)}\n🔥 Current streak: ${num(rec.streak)}\n🍀 Lucky charm: ${num(rec.luckyCharm)}%\n📖 ${story()}`,
        footer: story(),
        accent: '#c0a8d0',
      });
    }),
  });


  
  commands.push({
    name: 'trivianight',
    aliases: ['quiznight', 'trivia', 'quiz'],
    category: 'games',
    description: '❓ Host a trivia night — first correct answer wins the pot',
    usage: '!trivianight <bet>',
    hint: 'You stake the pot and post a trivia question to the whole chat; the first correct reply within 30 seconds takes it. A chat-wide race, not a solo sprint. Cross: `!triviaultra`, `!bank`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ args, reply, react, event, userDoc, api }) => guard(reply, event.messageID, 'trivianight', async () => {
      await react('❓');
      const bet = clamp(amountArg(args, 1));
      if (bet <= 0) { await reply('📖 Usage: `!trivianight <bet>`.', event.messageID); return; }
      const staked = await wager(userDoc, bet, 'game:trivianight');
      if (!staked.ok) { await reply(staked.reason, event.messageID); return; }

      const q = pick(TRIVIA);
      const card = await cards.textCard({
        title: '❓ TRIVIA NIGHT', emoji: '❓', body: q.q + '\n\n💵 Pot: ' + kc(bet) + '\n📖 Reply with your answer. First correct reply wins the pot.\n⏱️ 30 seconds.',
        user: userDoc, api, accent: '#06b6d4',
      });
      const msg = await reply({
        body: '❓ **TRIVIA NIGHT** — pot ' + kc(bet) + '\n' + '· · · · · · ·\n' + q.q + '\n' + '📖 Reply with your answer. First correct reply wins the pot.\n⏱️ 30 seconds.',
        attachment: card ? { type: 'image', data: { url: card } } : null,
      }, event.messageID);
      if (msg && msg.messageID) {
        cache.setReplyHandler(msg.messageID, {
          game: 'trivia', threadID: event.threadID, uid: String(userDoc.uid),
          handler: 'trivia', bet, ttlMs: 30 * 1000,
          extra: { answer: q.a },
        });
      }
    }),
  });

  // ───────────────────────────────────────────────────────────
  // THE DICE CUP — a roller, not a gamble
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'dicecup',
    aliases: ['roll', 'roller'],
    category: 'games',
    description: '🎲 Roll dice — `!dicecup 3d6+2` shows every face and the total',
    usage: '!dicecup <dice>d<sides>[+/-modifier]',
    hint: 'Free roller — 1 to 10 dice, 2 to 1000 sides, optional modifier. Shows every face and the total; it costs nothing and wins nothing, so it is not a bet.',
    cooldown: 5,
    permission: 'all',
    execute: async ({ args, reply, react, event }) => guard(reply, event.messageID, 'dicecup', async () => {
      await react('🎲');
      const raw = String(args[0] || '').trim().toLowerCase();
      if (!raw) {
        await reply('❌ Usage: `!dicecup <dice>d<sides>[+/-modifier]`\nExamples: `!dicecup 3d6`, `!dicecup 2d20+5`, `!dicecup d100`', event.messageID);
        return;
      }

      const m = /^(\d*)d(\d+)([+-]\d+)?$/.exec(raw);
      if (!m) {
        await reply(`❌ \`${raw}\` is not a dice expression.\nExamples: \`3d6\`, \`2d20+5\`, \`d100\``, event.messageID);
        return;
      }
      const count = m[1] === '' ? 1 : Number.parseInt(m[1], 10);
      const sides = Number.parseInt(m[2], 10);
      const mod = m[3] ? Number.parseInt(m[3], 10) : 0;

      // Bounded on purpose: `1000d1000` is not a dice roll, it is a way to make
      // the bot print a wall of numbers in a group chat.
      if (!Number.isFinite(count) || count < 1 || count > 10) {
        await reply('❌ Between 1 and 10 dice. The cup is not that big.', event.messageID);
        return;
      }
      if (!Number.isFinite(sides) || sides < 2 || sides > 1000) {
        await reply('❌ Between 2 and 1000 sides.', event.messageID);
        return;
      }

      const faces = [];
      let sum = 0;
      for (let i = 0; i < count; i += 1) {
        const roll = rand(1, sides);
        sum += roll;
        faces.push(roll);
      }
      const total = sum + mod;

      // A die with six faces gets a face; anything else gets the number.
      const face = (n) => (sides === 6 ? ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'][n - 1] : String(n));
      const natural = ` ${faces.map(face).join(' · ')}`;

      await reply(
        `🎲 **${count}d${sides}${mod ? (mod > 0 ? `+${mod}` : mod) : ''}**\n`
        + '· · · · · · ·\n'
        + `⚀ Rolled:${natural}\n`
        + `➕ Sum ${num(sum)}${mod ? ` · Modifier ${mod > 0 ? '+' : ''}${mod}` : ''}\n`
        + `🎯 Total: ${num(total)}\n`
        + '📖 Free. It took nothing and it won nothing.',
        event.messageID,
      );
    }),
  });

  // ───────────────────────────────────────────────────────────
  // THE DAILY STREAK
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'streakgame',
    aliases: ['streak', 'dailygame'],
    category: 'games',
    description: '🔥 The daily streak — come back tomorrow, and the payout grows',
    usage: '!streakgame',
    hint: 'Claim once a day: payout grows 500 coins per streak day (cap 50,000), and every third day buys a permanent +1% lucky charm that nudges every gamble. Miss a day and the counter resets — the charm stays. Cross: `!gstats`.',
    cooldown: 30,
    permission: 'all',
    execute: async ({ userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'streakgame', async () => {
      await react('🔥');
      const rec = g(userDoc);

      // Whole calendar days, in UTC, so the streak does not flip because
      // somebody's clock is a minute over midnight.
      const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
      const today = dayKey(new Date());
      const last = userDoc.streakDay ? dayKey(new Date(userDoc.streakDay)) : null;
      const gap = last ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86400000) : null;

      if (gap === 0) {
        await sendCard(reply, event, api, userDoc, {
          title: '🔥 STREAK ALREADY CLAIMED', emoji: '🔥',
          body: `Day ${num(clamp(userDoc.streakCount))} of the streak — come back tomorrow.\n📖 One claim a day. The arcade closes at midnight.\n📖 ${story()}`,
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      // A missed day does not take the charm away — it only resets the counter.
      const streak = gap === 1 ? clamp(userDoc.streakCount) + 1 : 1;
      const pay = Math.min(1000 + (streak - 1) * 500, 50000);
      const charmDay = streak % 3 === 0;
      if (charmDay) rec.luckyCharm = clamp(rec.luckyCharm) + 1;

      userDoc.streakCount = streak;
      userDoc.streakDay = new Date();
      await credit(userDoc, pay, 'streakgame', { streak, charm: charmDay });

      const broke = gap !== null && gap > 1;
      await sendCard(reply, event, api, userDoc, {
        title: `🔥 STREAK DAY ${num(streak)}`, emoji: '🔥',
        body: `💰 +${kc(pay)}\n${charmDay ? '🍀 +1 lucky charm — every gamble is 1% luckier, forever\n' : ''}🎰 Lucky charm: ${num(clamp(rec.luckyCharm))} (+${Math.min(15, clamp(rec.luckyCharm))}%)\n${broke ? `💔 The streak broke — you missed ${num(gap - 1)} day(s). The charm stayed.\n` : ''}📖 Come back tomorrow. The payout grows with the streak.`,
        footer: story(),
        accent: '#ff9900',
      });
    }),
  });

  // ───────────────────────────────────────────────────────────
  // HILO — higher or lower card guess
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'hilo',
    aliases: ['higherlower'],
    category: 'games',
    description: '⬆️⬇️ Higher or lower — guess if the next card is higher or lower',
    usage: '!hilo <amount> <higher|lower>',
    hint: 'Stake an amount and a card is shown. Guess if the next card will be higher or lower. Correct: double your stake. Wrong: lose your stake. Equal: push (stake returned). Cross: `!gstats`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'hilo', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('⬆️');

      const bet = betArg(args, 1000);
      const guess = String(args[1] || '').toLowerCase();
      if (guess !== 'higher' && guess !== 'lower') {
        await reply('❌ Usage: `!hilo <amount> <higher|lower>`', event.messageID);
        return;
      }

      const staked = await wager(userDoc, bet, 'game:hilo');
      if (!staked.ok) {
        await reply(staked.reason, event.messageID);
        return;
      }

      const drawCard = () => ({ v: rand(1, 13), s: pick(['♠', '♥', '♦', '♣']) });
      const cardName = (c) => {
        const face = c.v === 1 ? 'A' : c.v === 11 ? 'J' : c.v === 12 ? 'Q' : c.v === 13 ? 'K' : String(c.v);
        return `${face}${c.s}`;
      };

      const card1 = drawCard();
      const card2 = drawCard();
      const correct = (guess === 'higher' && card2.v > card1.v)
        || (guess === 'lower' && card2.v < card1.v);
      const tie = card1.v === card2.v;

      cache.clearGameState(event.senderID);

      if (tie) {
        await payout(userDoc, bet, 'game:hilo_draw', { bet });
        await sendCard(reply, event, api, userDoc, {
          title: '⬆️⬇️ HILO — TIE', emoji: '🃏',
          body: `💵 Stake: ${kc(bet)}\n🃏 ${cardName(card1)} → ${cardName(card2)}\n🤝 Equal — stake returned.\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#c0a8d0',
        });
        return;
      }

      if (correct) {
        await payout(userDoc, bet * 2, 'game:hilo_win', { bet });
        await sendCard(reply, event, api, userDoc, {
          title: '⬆️⬇️ HILO — WIN', emoji: '🃏',
          body: `💵 Stake: ${kc(bet)}\n🃏 ${cardName(card1)} → ${cardName(card2)}\n✅ You guessed ${guess} — correct!\n💰 +${kc(bet * 2)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#4dff4d',
        });
      } else {
        await recordLoss(userDoc, 'game:hilo_loss');
        await sendCard(reply, event, api, userDoc, {
          title: '⬆️⬇️ HILO — LOSE', emoji: '🃏',
          body: `💵 Stake: ${kc(bet)}\n🃏 ${cardName(card1)} → ${cardName(card2)}\n❌ You guessed ${guess} — wrong.\n💸 -${kc(bet)}\n👛 Wallet: ${kc(userDoc.coins)}\n📖 ${story()}`,
          footer: story(),
          accent: '#ff4444',
        });
      }
    }),
  });

  // ───────────────────────────────────────────────────────────
  // WORD CHAIN — up to 5 players join, take turns extending the chain
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'wordchain',
    aliases: ['wc'],
    category: 'games',
    description: '⛓️ Word chain — join with up to 4 others, last letter starts the next word',
    usage: '!wordchain join | start | list | leave | <word>',
    hint: 'Join a word chain game with `!wordchain join` (max 5 players per chat). Once started, players take turns in join order — each word must start with the last letter of the previous word. A wrong word or out-of-turn play eliminates you. Last player standing takes the pot. Cross: `!gstats`.',
    cooldown: 10,
    permission: 'all',
    execute: async ({ args, userDoc, reply, react, event, api }) => guard(reply, event.messageID, 'wordchain', async () => {
      if (await bannedCheck(reply, userDoc, event)) return;
      await react('⛓️');

      const sub = String(args[0] || '').toLowerCase();
      const key = `chain:${event.threadID}`;
      const state = cache.getGameState(key);

      // ── Join ──
      if (sub === 'join') {
        if (state && state.game === 'wordchain' && state.payload.started) {
          await reply('❌ A word chain is already in progress in this chat. Wait for it to end.', event.messageID);
          return;
        }
        const payload = state && state.game === 'wordchain' ? state.payload : { players: [], words: [], turn: 0, last: '', started: false, pot: 0 };
        const already = payload.players.find((p) => p.uid === String(event.senderID));
        if (already) {
          await reply('❌ You are already in this chain.', event.messageID);
          return;
        }
        if (payload.players.length >= 5) {
          await reply('❌ The chain is full — 5 players maximum.', event.messageID);
          return;
        }
        payload.players.push({ uid: String(event.senderID), name: userDoc.name, out: false });
        payload.pot += 5000;
        cache.setGameState(key, 'wordchain', payload, 30 * 60 * 1000);
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ WORD CHAIN — JOINED', emoji: '⛓️',
          body: `👤 ${userDoc.name} joined.\n👥 Players: ${payload.players.length}/5\n💵 Pot: ${kc(payload.pot)}\n💡 Start with \`!wordchain start\` once everyone has joined.\n📖 ${story()}`,
          footer: story(),
          accent: '#a855f7',
        });
        return;
      }

      // ── Leave ──
      if (sub === 'leave') {
        if (!state || state.game !== 'wordchain') {
          await reply('📭 No word chain in this chat.', event.messageID);
          return;
        }
        const payload = state.payload;
        const idx = payload.players.findIndex((p) => p.uid === String(event.senderID));
        if (idx < 0) {
          await reply('❌ You are not in this chain.', event.messageID);
          return;
        }
        payload.players.splice(idx, 1);
        payload.pot -= 5000;
        if (payload.players.length === 0) {
          cache.clearGameState(key);
          await reply('⛓️ The chain is empty and has been disbanded.', event.messageID);
          return;
        }
        cache.setGameState(key, 'wordchain', payload, 30 * 60 * 1000);
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ WORD CHAIN — LEFT', emoji: '⛓️',
          body: `👤 ${userDoc.name} left.\n👥 Players: ${payload.players.length}/5\n💵 Pot: ${kc(payload.pot)}\n📖 ${story()}`,
          footer: story(),
          accent: '#a855f7',
        });
        return;
      }

      // ── List ──
      if (sub === 'list') {
        if (!state || state.game !== 'wordchain') {
          await reply('📭 No word chain in this chat. Start one with `!wordchain join`.', event.messageID);
          return;
        }
        const payload = state.payload;
        const list = payload.players.map((p, i) => `${i + 1}. ${p.name}${p.out ? ' (out)' : ''}${i === payload.turn ? ' ◀ your turn' : ''}`).join('\n');
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ WORD CHAIN — PLAYERS', emoji: '⛓️',
          body: `👥 ${payload.players.length}/5\n${list}\n🔤 Chain: ${payload.words.join(' → ') || '(not started)'}\n▶️ Next letter: ${payload.last || '—'}\n💵 Pot: ${kc(payload.pot)}\n📖 ${story()}`,
          footer: story(),
          accent: '#a855f7',
        });
        return;
      }

      // ── Start ──
      if (sub === 'start') {
        if (!state || state.game !== 'wordchain') {
          await reply('📭 No word chain in this chat. Join with `!wordchain join`.', event.messageID);
          return;
        }
        const payload = state.payload;
        if (payload.started) {
          await reply('❌ The chain has already started.', event.messageID);
          return;
        }
        if (payload.players.length < 2) {
          await reply('❌ Need at least 2 players to start.', event.messageID);
          return;
        }
        payload.started = true;
        payload.turn = 0;
        cache.setGameState(key, 'wordchain', payload, 30 * 60 * 1000);
        const current = payload.players[payload.turn];
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ WORD CHAIN — STARTED', emoji: '⛓️',
          body: `🎮 The chain begins!\n👥 ${payload.players.length} players\n💵 Pot: ${kc(payload.pot)}\n👤 ${current.name}, you go first — play any word: \`!wordchain <word>\`\n📖 ${story()}`,
          footer: story(),
          accent: '#a855f7',
        });
        return;
      }

      // ── Play a word ──
      if (!state || state.game !== 'wordchain' || !state.payload.started) {
        await reply('📭 No active word chain. Join with `!wordchain join` and start with `!wordchain start`.', event.messageID);
        return;
      }

      const payload = state.payload;
      const word = String(args[0] || '').toLowerCase().trim();
      if (!/^[a-z]{3,20}$/.test(word)) {
        await reply('❌ Word must be 3 to 20 letters, a-z only.', event.messageID);
        return;
      }

      const current = payload.players[payload.turn];
      if (!current || String(current.uid) !== String(event.senderID)) {
        await reply(`⏳ It is ${current ? current.name : 'someone'}\'s turn, not yours.`, event.messageID);
        return;
      }
      if (current.out) {
        await reply('❌ You are out of this chain.', event.messageID);
        return;
      }

      if (payload.last && word[0] !== payload.last) {
        // Wrong letter — eliminate this player
        current.out = true;
        payload.pot -= 5000;
        const active = payload.players.filter((p) => !p.out);
        if (active.length <= 1) {
          const winner = active[0];
          if (winner) {
            const winnerDoc = await User.findOne({ uid: winner.uid });
            if (winnerDoc) await payout(winnerDoc, payload.pot, 'game:wordchain_win', { pot: payload.pot });
          }
          cache.clearGameState(key);
          await sendCard(reply, event, api, userDoc, {
            title: '⛓️ WORD CHAIN — OVER', emoji: '⛓️',
            body: `❌ "${word}" starts with ${word[0]}, not ${payload.last}.\n👤 ${current.name} is out.\n🏆 ${winner ? winner.name : 'Nobody'} takes ${kc(payload.pot)}.\n📖 ${story()}`,
            footer: story(),
            accent: '#ff4444',
          });
          return;
        }
        cache.setGameState(key, 'wordchain', payload, 30 * 60 * 1000);
        await advanceTurn(payload);
        await sendCard(reply, event, api, userDoc, {
          title: '⛓️ WORD CHAIN — OUT', emoji: '⛓️',
          body: `❌ "${word}" starts with ${word[0]}, not ${payload.last}.\n👤 ${current.name} is out.\n👥 ${active.length} players left.\n▶️ ${payload.players[payload.turn].name}, your turn — last letter: ${payload.last}\n📖 ${story()}`,
          footer: story(),
          accent: '#ff4444',
        });
        return;
      }

      // Valid word — extend chain
      payload.last = word.slice(-1);
      payload.words.push(word);
      cache.setGameState(key, 'wordchain', payload, 30 * 60 * 1000);
      await advanceTurn(payload);
      const next = payload.players[payload.turn];
      await sendCard(reply, event, api, userDoc, {
        title: '⛓️ WORD CHAIN — CHAIN EXTENDED', emoji: '⛓️',
        body: `✅ "${word}"\n🔗 ${payload.words.join(' → ')}\n▶️ Next letter: ${payload.last}\n👤 ${next.name}, your turn: \`!wordchain <word>\`\n📖 ${story()}`,
        footer: story(),
        accent: '#a855f7',
      });
    }),
  });

  async function advanceTurn(payload) {
    let next = (payload.turn + 1) % payload.players.length;
    while (payload.players[next].out) {
      next = (next + 1) % payload.players.length;
    }
    payload.turn = next;
  }

  // ───────────────────────────────────────────────────────────
  // CASINO GAMES — moved from economy category
  // ───────────────────────────────────────────────────────────
  commands.push({
    name: 'gamble',
    aliases: ['bet'],
    category: 'games',
    description: '🎰 iKON Casino wheel — 48% win chance, double or nothing.',
    usage: '!gamble <amount>',
    hint: 'You lose more often than you win — the house edge is real. Bet what you can spare after your daily and work shifts, never your last coin.',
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
  });

  commands.push({
    name: 'dice',
    aliases: [],
    category: 'games',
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
  });

  commands.push({
    name: 'double',
    aliases: ['doubleor'],
    category: 'games',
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
          + `📖 ${story()}`,
          event.messageID,
        );
        return;
      }

      await debit(userDoc, bet, 'double', { bet, lost: true });
      await reply(
        `🔥 **GONE.** Lost ${kc(bet)}. Fortune flipped.\n`
        + `👛 Wallet: ${kc(userDoc.coins)}\n`
        + `🕯️ The candle on your desk burns lower.\n`
        + `📖 ${story()}`,
        event.messageID,
      );
    }),
  });

  commands.push({
    name: 'coinflip',
    aliases: ['flip'],
    category: 'games',
    description: '🪙 Coinflip — double or nothing on K-Cash',
    usage: '!coinflip <amount>',
    hint: '50/50 chance to double your bet. Lose it all on tails. Minimum bet 50,000 K-Cash.',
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
  });

  commands.push({
    name: 'slots',
    aliases: ['slotmachine'],
    category: 'games',
    description: '🎰 Slot machine — tiered payouts on K-Cash',
    usage: '!slots <amount>',
    hint: 'Spin the reels. Three sevens pay 50x, three stars pay 20x, three bells pay 10x, three fruits pay 5x. Minimum bet 50,000 K-Cash.',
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
  });

  commands.push({
    name: 'roulette',
    aliases: [],
    category: 'games',
    description: '🎡 Roulette — bet on red/black or a number',
    usage: '!roulette <amount> <red|black|number>',
    hint: 'Red/black pays 2x, a single number pays 35x. 0 is green and loses all color bets. Minimum bet 50,000 K-Cash.',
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
  });

  commands.push({
    name: 'blackjack',
    aliases: ['bj', '21'],
    category: 'games',
    description: '🃏 Blackjack — beat the dealer to 21',
    usage: '!blackjack <amount>',
    hint: 'You get two cards. Hit or stand. Beat the dealer without busting. Blackjack pays 3:2. Minimum bet 50,000 K-Cash.',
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

      while (player < 17) player += draw();
      while (dealer < 17) dealer += draw();

      let win = false;
      let mult = 1;
      if (player > 21) {
        win = false;
      } else if (dealer > 21) {
        win = true; mult = 2;
      } else if (player > dealer) {
        win = true; mult = 2;
      } else if (player === dealer) {
        win = false; mult = 1;
      } else {
        win = false;
      }

      const winAmount = win ? Math.floor(amount * mult) : 0;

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
  });

  commands.push({
    name: 'crash',
    aliases: [],
    category: 'games',
    description: '📈 Crash — cash out before the multiplier crashes, or lose it all',
    usage: '!crash <amount> <cashout_x>',
    hint: 'Bet an amount and pick a cashout multiplier (e.g. 2.0). The crash point is random — if it reaches your target, you win bet × cashout. If it crashes first, you lose everything. Minimum 50,000 K-Cash.',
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
  });

  commands.push({
    name: 'mines',
    aliases: ['minefield'],
    category: 'games',
    description: '💣 Mines — pick safe cells, avoid mines, cash out before you blow up',
    usage: '!mines <amount> <mine_count>',
    hint: 'Bet and choose how many mines (1-24). Three cells are revealed. If all are safe, you win based on difficulty. Hit a mine and you lose everything. Minimum bet 50,000 K-Cash.',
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
  });

  commands.push({
    name: 'wheel',
    aliases: ['wheeloffortune', 'spin'],
    category: 'games',
    description: '🎡 Wheel of Fortune — spin for multipliers from 0.5× to 100×',
    usage: '!wheel <amount>',
    hint: 'Spin the wheel. Segments: lose, 0.5×, 1×, 1.5×, 2×, 5×, 10×, 25×, 50×, 100×. Weighted so big wins are rare. Minimum bet 50,000 K-Cash.',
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
  });

module.exports = commands;
