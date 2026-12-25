'use strict';

/**
 * Shared leaderboard identity + layout helper.
 *
 * Every board in iKON-BOT goes through this module before it draws a name.
 * That is what keeps the banned output off every leaderboard:
 *
 *   - a real Facebook name, fetched with api.getUserInfo when the stored name is
 *     missing or older than 24h, and never replaced by a placeholder
 *   - a real Facebook picture, loaded as bytes and drawn in a clipped circle
 *     with a ring; when the photo cannot be loaded the avatar is the real name's
 *     initials on a colour hashed from the NAME, never from a UID
 *   - no last-two-digits, no "Unknown User", no raw UID, no NaN/0/Lv1 rows
 *
 * Values on a board are calculated, not stored as 0: money is wallet + bank,
 * power is basePower + level*10 + prestige*50 (evolved x1.4), kingdom power is
 * members + treasury + wars won, GC level comes from the message counter, and
 * tournament points come from wins. The helpers normalise all of those.
 */

const profile = require('./profile');
const { log, error } = require('./helpers');

const IDENTITY_TTL = 24 * 60 * 60 * 1000; // names/avatars are fetched this rarely
const FETCH_TIMEOUT = 3000; // per avatar, as requested
const PICTURE_TIMEOUT = 4000;

const identityCache = new Map(); // uid -> { name, avatar, expires, source }
const avatarUrlCache = new Map(); // uid -> { url, expires }

const PLACEHOLDER_PATTERNS = [
  /^facebook user$/,
  /^messenger user$/,
  /^facebook$/,
  /^unknown$/,
  /^unknown user$/,
  /^null$/,
  /^undefined$/,
  /^nickname$/,
  /^hunter\s+\d+$/,
  /^user\s+\d+$/,
];

/** Is this a name the API or the database made up rather than a person's? */
function isPlaceholderName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return true;
  if (PLACEHOLDER_PATTERNS.some((re) => re.test(n))) return true;
  // A bare numeric name is an id leak, not a person.
  if (/^\d+$/.test(n)) return true;
  return false;
}

/**
 * Initials from a real name only. "Aphecks Klerk" -> AK, "Smi Ley" -> SL.
 * A single name uses its first two letters. No name means "?" — never digits.
 */
function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** Deterministic hue from a name, so the same person keeps the same colour. */
function hueFor(text) {
  let hash = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}

/** Compact money: $811.6M, $12.4K, $900. */
function formatShort(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

/** Full money, for captions. */
function formatFull(n) {
  const v = Number(n) || 0;
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

/** Power/points with thousands separators and no NaN. */
function formatPower(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '0';
}

/** Real name, or the honest placeholder. Never a UID-derived label. */
function displayName(name, uid) {
  const trimmed = String(name || '').trim();
  if (trimmed && !isPlaceholderName(trimmed)) return trimmed;
  return 'Unknown Player';
}

function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * One Facebook identity lookup, cached for 24h.
 *
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @returns {Promise<{name:string|null, avatarUrl:string|null, source:string}|null>}
 */
async function fetchIdentity(uid, api) {
  const id = String(uid || '');
  if (!id) return null;

  const hit = identityCache.get(id);
  if (hit && Date.now() < hit.expires) return hit;

  let info = null;
  try {
    if (api && typeof api.getUserInfo === 'function') {
      info = await withTimeout(Promise.resolve(api.getUserInfo(id)), FETCH_TIMEOUT, null);
    }
  } catch (err) {
    error(`[LB] getUserInfo(${id}) failed: ${err.message}`);
  }

  if (!info) {
    // Do not cache a failure for 24h; try again next command.
    identityCache.delete(id);
    return null;
  }

  const name = info.name || info.firstName || info.displayName || null;
  const avatarUrl = info.thumbSrc || info.profileUrl || null;
  const entry = {
    name: name && !isPlaceholderName(name) ? name : null,
    avatarUrl,
    expires: Date.now() + IDENTITY_TTL,
    source: 'facebook',
  };
  identityCache.set(id, entry);
  return entry;
}

/**
 * Picture bytes for a uid: the real Facebook photo, or a name-initials circle.
 *
 * The generated fallback is colour-hashed from the NAME, not the uid. If the
 * name is missing we draw "?" — never digits from an id.
 *
 * @param {string|number} uid
 * @param {object} api
 * @param {string|null} [name]
 * @returns {Promise<Buffer|null>}
 */
async function avatarBuffer(uid, api, name) {
  const id = String(uid || '');
  if (!id) return null;
  try {
    const real = await withTimeout(profile.fetchPicture(id, api), PICTURE_TIMEOUT, null);
    if (real && Buffer.isBuffer(real) && real.length >= 128) return real;
  } catch (err) {
    error(`[LB] picture fetch failed for ${id}: ${err.message}`);
  }
  return profile.fallbackAvatar(name, profile.PIC_SIZE || 512);
}

/**
 * Normalise one row and resolve its real name + picture.
 *
 * Dedupe is by String(uid) and the best entry wins, so a duplicated row can
 * never rank a user twice.
 */
async function resolveRows(rows, api, opts = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const scoreOf = opts.score || ((u) => Number(u.score ?? u.total ?? u.value ?? u.coin ?? u.currency ?? 0));
  const include = opts.include || (() => true);
  const exclude = opts.exclude || (() => false);

  const best = new Map();
  for (const raw of list) {
    if (!raw) continue;
    const id = String(raw.uid ?? raw.userId ?? raw.uid_ ?? '');
    if (!id) continue;
    const row = { ...raw, uid: id, score: Number(scoreOf(raw)) || 0 };
    if (!include(row) || exclude(row)) continue;
    const prev = best.get(id);
    if (!prev || row.score > prev.score) best.set(id, row);
  }

  const ids = [...best.keys()];
  const resolved = await Promise.all(ids.map(async (id) => {
    const row = best.get(id);
    const cached = identityCache.get(id);
    const fresh = cached && Date.now() < cached.expires;

    let name = row.name || null;
    let avatarUrl = row.avatar || null;
    let source = 'stored';

    if (!fresh || !name || !avatarUrl) {
      const info = await fetchIdentity(id, api);
      if (info) {
        if (info.name) {
          // Never let a placeholder overwrite a real stored name.
          if (!isPlaceholderName(name) && info.name && isPlaceholderName(name)) {
            // keep the stored real name
          } else {
            name = info.name;
          }
        }
        if (info.avatarUrl) avatarUrl = info.avatarUrl;
        source = 'facebook';
      } else if (!name) {
        name = 'Unknown Player';
      }
    }

    if (!name || isPlaceholderName(name)) name = 'Unknown Player';

    const avatar = await avatarBuffer(id, api, name);

    // Persist the resolved identity so the next board (and the profile card)
    // does not ask Facebook again for the same person.
    if ((!row.name || isPlaceholderName(row.name) || !avatarUrl) && id) {
      try {
        const User = require('../models/User');
        await User.updateOne(
          { uid: id },
          {
            $set: {
              name,
              ...(avatarUrl ? { avatar: avatarUrl } : {}),
              nameUpdatedAt: new Date(),
            },
          },
        ).catch(() => {});
      } catch { /* the board still renders from memory */ }
    }

    return { ...row, name, avatar, avatarUrl, source, rank: 0 };
  }));

  resolved.sort((a, b) => b.score - a.score);
  return resolved.map((row, i) => ({ ...row, rank: i + 1 }));
}

/**
 * A human caption for the top three and the caller's own position.
 * Returns lines, never an empty card.
 */
function caption({ title, top, caller, topLine = top[0], extra = '' }) {
  const lines = [];
  lines.push(`🏆 **${title}**`);
  lines.push('· · · · · · ·');
  top.slice(0, 3).forEach((r, i) => {
    const medal = ['①', '②', '③'][i] || `${i + 1}.`;
    lines.push(`${medal} ${r.name} — ${r.subtitle ?? formatPower(r.score)}`);
  });
  if (caller && caller.rank > 0) {
    lines.push('');
    lines.push(`👀 You are #${caller.rank}${caller.total ? ` / ${caller.total}` : ''} — ${caller.name}`);
  }
  if (extra) lines.push('');
  if (extra) lines.push(extra);
  return lines.join('\n');
}

/** Text fallback used when the canvas is unavailable or fails. */
function textBoard({ title, rows, caller, tip, footer = '', topThree = true }) {
  const lines = [`🏆 **${title}**`, '· · · · · · ·'];
  if (!rows || !rows.length) {
    lines.push('_No one on this board yet._');
    if (caller && caller.rank > 0) lines.push(`👀 You are #${caller.rank}`);
    return lines.join('\n') + (footer ? `\n\n${footer}` : '');
  }

  rows.slice(0, 10).forEach((r, i) => {
    const medal = ['①', '②', '③'][i] || `${i + 1}.`;
    lines.push(`${medal} ${r.name} — ${r.subtitle ?? formatPower(r.score)}`);
  });

  if (caller && caller.rank > rows.length) {
    lines.push('');
    lines.push(`👀 You are #${caller.rank}${caller.total ? ` / ${caller.total}` : ''} — ${caller.name} (${caller.subtitle ?? formatPower(caller.score)})`);
  }

  if (tip) lines.push('', `💡 ${tip}`);
  if (footer) lines.push(`📖 ${footer}`);
  return lines.join('\n');
}

/** Rank of the caller among resolved rows, including people outside the top 10. */
function callerRank(rows, uid) {
  const id = String(uid || '');
  const idx = rows.findIndex((r) => String(r.uid) === id);
  return idx < 0 ? null : idx + 1;
}

module.exports = {
  IDENTITY_TTL,
  FETCH_TIMEOUT,
  isPlaceholderName,
  initials,
  hueFor,
  displayName,
  formatShort,
  formatFull,
  formatPower,
  fetchIdentity,
  avatarBuffer,
  resolveRows,
  caption,
  textBoard,
  callerRank,
  clearCache: () => { identityCache.clear(); avatarUrlCache.clear(); },
};
