'use strict';

/**
 * Real Facebook identity — display name and profile picture.
 *
 * Two problems this exists to solve.
 *
 * 1. Fake names in the database. ws3-fca's getUserInfo falls back to
 *    createDefaultUser(), which returns the literal string "Facebook User" when
 *    it cannot resolve a profile. bot/cache.js stored whatever came back, so one
 *    unlucky lookup wrote "Facebook User" into Mongo and it stayed there
 *    forever: every leaderboard and profile card showed it. Placeholder names
 *    from the API are detected here and never persisted.
 *
 * 2. No pictures. getUserInfo returns a graph.facebook.com picture URL that
 *    redirects to the real CDN image. Leaderboards and profile cards now load
 *    those bytes and draw them, with a deterministic generated avatar as the
 *    fallback so a card is never blank.
 *
 * Everything here is best effort and never throws: a command must still answer
 * when Facebook is down.
 */

const canvasKit = require('./canvas');
const { log, error } = require('./helpers');

/**
 * Names ws3-fca invents rather than resolves.
 *
 * Its `createDefaultUser` (getUserInfo.js:110) returns `name: "Facebook User"`
 * and `firstName: "Facebook"` for anyone it cannot resolve, so both are in the
 * list. Missing "facebook" meant a build that returned only firstName put
 * "Facebook" into a welcome as though it were a person's name.
 */
const PLACEHOLDER_NAMES = new Set([
  'facebook user', 'facebook', 'messenger user', 'unknown', '', 'null', 'undefined',
]);

const NAME_TTL = 10 * 60 * 1000;
const PIC_TTL = 30 * 60 * 1000;

/** uid -> { name, picUrl, expires } */
const nameCache = new Map();
/** uid -> Buffer */
const picCache = new Map();

/** Picture edge length. 512 is what we request for better quality. */
const PIC_SIZE = 512;

/**
 * Extract access_token from api cookies (c_user + xs).
 * Facebook's Graph API requires this for profile picture access.
 * @param {object} api ws3-fca client
 * @returns {string|null}
 */
function getAccessToken(api) {
  if (!api || typeof api.getAppState !== 'function') return null;
  try {
    const cookies = api.getAppState();
    if (!Array.isArray(cookies)) return null;
    const c_user = cookies.find(c => c.key === 'c_user');
    const xs = cookies.find(c => c.key === 'xs');
    if (c_user && xs) {
      // Format: c_user value + "|" + xs value (standard FB access token format)
      return `${c_user.value}|${xs.value}`;
    }
  } catch (err) {
    error(`[PROFILE] getAccessToken failed: ${err.message}`);
  }
  return null;
}

/**
 * Build the Facebook Graph API picture URL with access_token.
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @returns {string|null}
 */
function buildPictureUrl(uid, api) {
  const id = String(uid);
  const accessToken = getAccessToken(api);
  if (accessToken) {
    return `https://graph.facebook.com/${id}/picture?width=512&height=512&access_token=${encodeURIComponent(accessToken)}`;
  }
  // Fallback without access_token (public endpoint)
  return `https://graph.facebook.com/${id}/picture?width=512&height=512`;
}

/**
 * Is this a name the API made up rather than a real one?
 *
 * @param {string} name
 * @returns {boolean}
 */
function isPlaceholderName(name) {
  return PLACEHOLDER_NAMES.has(String(name || '').trim().toLowerCase());
}

/**
 * The real display name for a uid, or null.
 *
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @param {{force?:boolean}} [opts] force skips the cache
 * @returns {Promise<string|null>} null when Facebook cannot tell us, or when it
 *   only has a placeholder to offer
 */
async function fetchRealName(uid, api, opts = {}) {
  if (!uid || !api || typeof api.getUserInfo !== 'function') return null;
  const id = String(uid);

  if (!opts.force) {
    const hit = nameCache.get(id);
    if (hit && Date.now() < hit.expires) return hit.name;
  }

  try {
    const info = await api.getUserInfo(id);
    // ws3-fca returns firstName, not first_name. The snake_case key never
    // existed, so that fallback was dead code.
    const name = info && (info.name || info.firstName || info.first_name);
    if (!name || isPlaceholderName(name)) {
      nameCache.set(id, { name: null, expires: Date.now() + NAME_TTL });
      return null;
    }
    const clean = String(name).trim();
    nameCache.set(id, { name: clean, expires: Date.now() + NAME_TTL });
    return clean;
  } catch (err) {
    error(`[PROFILE] getUserInfo(${id}) failed: ${err.message}`);
    nameCache.set(id, { name: null, expires: Date.now() + NAME_TTL });
    return null;
  }
}

/**
 * The picture URL for a uid, or null.
 *
 * Uses the Facebook Graph API endpoint with access_token for reliable access.
 * Falls back to public endpoint if access_token unavailable.
 *
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @returns {Promise<string|null>}
 */
async function fetchPictureUrl(uid, api) {
  if (!uid || !api) return null;
  return buildPictureUrl(uid, api);
}

/**
 * Extract the picture URL from the shapes returned by ws3-fca.
 *
 * getUserInfo returns a profile object with `profilePicUrl`, while member
 * records and some wrappers expose `thumbSrc` (sometimes keyed by uid).
 */
function pictureUrlFromInfo(info, uid) {
  const candidates = Array.isArray(info)
    ? info
    : [info && info[String(uid)], info];
  for (const entry of candidates) {
    if (!entry || typeof entry !== 'object') continue;
    const url = entry.thumbSrc || entry.profilePicUrl;
    if (typeof url === 'string' && url.trim()) return url.trim();
  }
  return null;
}

/**
 * Download a uid's Facebook picture as PNG/JPEG bytes.
 *
 * Follows the graph.facebook.com redirect to the CDN. Returns null on any
 * failure so callers can draw a generated avatar instead.
 *
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @returns {Promise<Buffer|null>}
 */
async function fetchPicture(uid, api) {
  if (!uid) return null;
  const id = String(uid);

  const hit = picCache.get(id);
  if (hit) return hit;

  // Prefer the direct picture URL returned by getUserInfo. In ws3-fca this is
  // normally `profilePicUrl`; `thumbSrc` is used by thread-member records and
  // alternate wrappers.
  if (api && typeof api.getUserInfo === 'function') {
    try {
      const info = await api.getUserInfo(id);
      const pictureUrl = pictureUrlFromInfo(info, id);
      if (pictureUrl) {
        const axios = require('axios');
        const res = await axios.get(pictureUrl, {
          responseType: 'arraybuffer',
          timeout: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || []);
        if (buf.length >= 512) {
          picCache.set(id, buf);
          return buf;
        }
      }
    } catch (err) {
      error(`[PROFILE] thumbSrc fetch failed for ${id}: ${err.message}`);
    }
  }

  // Try Graph API with access_token
  const url = await fetchPictureUrl(uid, api);
  if (!url) return null;

  try {
    const axios = require('axios');
    const res = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 10000,
      // Facebook's picture endpoint answers 302 to the CDN, which axios follows
      // in Node. Being explicit documents that the redirect is expected rather
      // than a misconfiguration.
      maxRedirects: 5,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || []);
    // Facebook answers a missing picture with a tiny 1x1 or an HTML error page.
    // Caching those would pin a blank avatar for 30 minutes.
    if (buf.length < 512) return null;
    picCache.set(id, buf);
    return buf;
  } catch (err) {
    error(`[PROFILE] picture fetch failed for ${id}: ${err.message}`);
    return null;
  }
}

/**
 * A deterministic avatar for a person, used when Facebook has no picture.
 *
 * The colour is derived from the NAME, not the id, and the letters are the
 * name's initials. An id is never drawn on a card: last-two-digits circles and
 * "Hunter 1234" labels are exactly the leak this module exists to prevent.
 *
 * @param {string|number|object} uid user id, or a name when called as (name, size)
 * @param {number} [size]
 * @returns {Promise<Buffer|null>} PNG bytes, or null if the canvas binary is missing
 */
async function fallbackAvatar(uidOrName, size = PIC_SIZE) {
  if (!canvasKit.available()) return null;
  try {
    let id;
    let label = '';
    if (typeof uidOrName === 'object' && uidOrName !== null) {
      label = String(uidOrName.name || '');
      id = String(uidOrName.uid || uidOrName._id || '?');
    } else if (String(uidOrName || '').trim() && !/^\d+$/.test(String(uidOrName).trim())) {
      label = String(uidOrName).trim();
      id = label;
    } else {
      id = String(uidOrName || '?');
    }

    // Initials come from the real name only. With no name we still avoid a UID
    // by drawing a single neutral "?".
    const initials = (() => {
      const parts = label.trim().split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return '?';
    })();

    const hashSource = label || id;
    let hash = 0;
    for (let i = 0; i < hashSource.length; i += 1) {
      hash = ((hash << 5) - hash + hashSource.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;

    const cv = canvasKit.create(size, size);
    const ctx = cv.ctx;
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, `hsl(${hue}, 62%, 34%)`);
    grad.addColorStop(1, `hsl(${(hue + 48) % 360}, 62%, 18%)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Initials from the real name. A missing name is "?", never digits.
    const letter = initials;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `bold ${Math.round(size * 0.34)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(letter).slice(-2), size / 2, size / 2 + 2);

    // create() returns { canvas, ctx }; toBuffer takes the surface itself, which
    // is why every caller in the command modules passes `made.canvas`.
    return canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    error(`[PROFILE] fallbackAvatar failed: ${err.message}`);
    return null;
  }
}

/**
 * Picture bytes for a uid: the real Facebook photo when reachable, otherwise a
 * generated avatar. Returns null only when even the fallback cannot be drawn.
 *
 * @param {string|number} uid
 * @param {object} api ws3-fca client
 * @returns {Promise<Buffer|null>}
 */
async function picture(uid, api, name) {
  const real = await fetchPicture(uid, api);
  if (real) return real;
  // Draw the real name's initials, never digits from the id.
  if (typeof uid === 'object' && uid !== null) return fallbackAvatar(uid, PIC_SIZE);
  if (name) return fallbackAvatar(name, PIC_SIZE);
  return fallbackAvatar(uid, PIC_SIZE);
}

/** Clear the caches. Exposed for tests and !reload. */
function clear() {
  nameCache.clear();
  picCache.clear();
}

module.exports = {
  fetchRealName,
  fetchPicture,
  fetchPictureUrl,
  fallbackAvatar,
  picture,
  isPlaceholderName,
  clear,
  PIC_SIZE,
};
