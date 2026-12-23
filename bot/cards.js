'use strict';

/**
 * Canvas cards for the RPG boards — profile, xp, rank and richest.
 *
 * These used to be plain text, which is why the pictures and real names had
 * nowhere to go. Each card takes the rows straight from the database and renders
 * them with a real Facebook photo per hunter, falling back to a generated
 * avatar when Facebook has none.
 *
 * Every function returns a PNG data URL, or null when the native canvas binary
 * is unavailable. Callers must fall back to their text reply on null: on a
 * platform without the prebuilt binding a command that only ever sends an image
 * would be silent.
 */

const canvasKit = require('./canvas');
const profile = require('./profile');
const dex = require('./pokemon');
const { error } = require('./helpers');

const W = 800;
const theme = canvasKit.theme;

/**
 * Resolve a per-command design over the shared brand theme. A command passes
 * its own bg/accent/border colours so every card in the bot looks different —
 * the economy commands burn gold, the combat commands burn red, the social
 * commands burn pink, and so on. Missing fields fall back to the brand theme.
 *
 * @param {object} [design] partial theme override
 * @returns {object} resolved colours {bg1,bg2,accent,accent2,border,text,muted}
 */
function cardDesign(design = {}) {
  return {
    bg1: design.bg1 || theme.bg1,
    bg2: design.bg2 || theme.bg2,
    accent: design.accent || theme.accent,
    accent2: design.accent2 || theme.accent2,
    border: design.border || theme.accent,
    text: design.text || theme.text,
    muted: design.muted || theme.muted,
  };
}

const W2 = 800;

/**
 * The join/leave card is a different shape from the boards on purpose: 1200x600
 * is what Facebook serves unrescaled in a chat, and this is the one image in the
 * bot that gets screenshotted and sent somewhere else.
 */
const ARRIVAL_W = 1200;
const ARRIVAL_H = 600;

/** Rounded rectangle path. */
function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Paint a glassmorphic panel with optional border. */
function glassPanel(ctx, x, y, w, h, r, opts = {}) {
  const { fill = 'rgba(255,255,255,0.04)', stroke = 'rgba(255,255,255,0.08)', glow = null } = opts;
  ctx.save();
  if (glow) {
    ctx.shadowColor = glow;
    ctx.shadowBlur = 16;
  }
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    roundRect(ctx, x, y, w, h, r);
    ctx.stroke();
  }
}

/** Convert hex to rgba string. */
function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `${r},${g},${b}`;
}

/** Draw corner accent brackets. */
function cornerAccents(ctx, x, y, w, h, size = 16, color = theme.accent) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  const c = size;
  // Top-left.
  ctx.beginPath(); ctx.moveTo(x, y + c); ctx.lineTo(x, y); ctx.lineTo(x + c, y); ctx.stroke();
  // Top-right.
  ctx.beginPath(); ctx.moveTo(x + w - c, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + c); ctx.stroke();
  // Bottom-left.
  ctx.beginPath(); ctx.moveTo(x, y + h - c); ctx.lineTo(x, y + h); ctx.lineTo(x + c, y + h); ctx.stroke();
  // Bottom-right.
  ctx.beginPath(); ctx.moveTo(x + w - c, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - c); ctx.stroke();
  ctx.restore();
}

/** Draw a thin gradient accent bar. */
function accentBar(ctx, x, y, w, color1 = theme.accent, color2 = theme.accent2) {
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, color1);
  grad.addColorStop(0.5, color2);
  grad.addColorStop(1, color1);
  ctx.fillStyle = grad;
  ctx.shadowColor = color1;
  ctx.shadowBlur = 8;
  roundRect(ctx, x, y, w, 4, 2);
  ctx.fill();
  ctx.shadowBlur = 0;
}

/** Paint the shared dark gradient background with stars. `d` is the resolved
 *  per-command design, falling back to the brand theme. */
function paintBackground(ctx, h, d = theme) {
  const grad = ctx.createLinearGradient(0, 0, W, h);
  grad.addColorStop(0, d.bg1);
  grad.addColorStop(0.4, d.bg2);
  grad.addColorStop(0.7, d.bg1);
  grad.addColorStop(1, '#0d0618');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, h);

  // Radial glow behind the centre for depth.
  const glow = ctx.createRadialGradient(W / 2, h * 0.35, 0, W / 2, h * 0.35, Math.max(W, h) * 0.6);
  glow.addColorStop(0, `rgba(${hexToRgb(d.accent)},0.08)`);
  glow.addColorStop(0.5, `rgba(${hexToRgb(d.accent2)},0.03)`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, h);

  // Star field with varying brightness.
  for (let i = 0; i < 60; i++) {
    const x = (i * 137 + (i % 7) * 23) % W;
    const y = (i * 89 + (i % 5) * 17) % h;
    const r = (i % 3) + 0.5;
    ctx.fillStyle = `rgba(255,255,255,${0.15 + (i % 5) * 0.08})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    // Brighter stars get a subtle glow.
    if (i % 4 === 0) {
      ctx.fillStyle = `rgba(${hexToRgb(d.accent)},0.15)`;
      ctx.beginPath();
      ctx.arc(x, y, r + 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Neon grid lines for the cyberpunk feel.
  ctx.strokeStyle = `rgba(${hexToRgb(d.accent)},0.06)`;
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 45) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 45) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Vignette for depth.
  const vig = ctx.createRadialGradient(W / 2, h / 2, h * 0.3, W / 2, h / 2, Math.max(W, h) * 0.75);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.3)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, h);
}

/** Paint a header band with a title and neon glow. `d` is the resolved
 *  per-command design, falling back to the brand theme. */
function paintHeader(ctx, emoji, title, subtitle, d = theme) {
  // Outer neon glow in the command's accent colour.
  ctx.save();
  ctx.shadowColor = d.accent;
  ctx.shadowBlur = 24;
  ctx.fillStyle = `rgba(${hexToRgb(d.accent)},0.08)`;
  roundRect(ctx, 20, 20, W - 40, 116, 24);
  ctx.fill();
  ctx.restore();

  // Glassmorphic header panel tinted to the command's accent.
  const hGrad = ctx.createLinearGradient(24, 24, W - 24, 132);
  hGrad.addColorStop(0, `rgba(${hexToRgb(d.accent)},0.18)`);
  hGrad.addColorStop(0.5, `rgba(${hexToRgb(d.accent2)},0.10)`);
  hGrad.addColorStop(1, `rgba(${hexToRgb(d.accent)},0.06)`);
  ctx.fillStyle = hGrad;
  roundRect(ctx, 24, 24, W - 48, 112, 22);
  ctx.fill();

  // Subtle inner border.
  ctx.strokeStyle = `rgba(255,255,255,0.08)`;
  ctx.lineWidth = 1;
  roundRect(ctx, 24, 24, W - 48, 112, 22);
  ctx.stroke();

  // Top accent line with gradient.
  const accentGrad = ctx.createLinearGradient(24, 0, W - 24, 0);
  accentGrad.addColorStop(0, d.accent);
  accentGrad.addColorStop(0.5, d.accent2);
  accentGrad.addColorStop(1, d.accent);
  ctx.fillStyle = accentGrad;
  ctx.shadowColor = d.accent;
  ctx.shadowBlur = 14;
  roundRect(ctx, 24, 24, W - 48, 5, 2.5);
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = d.text;

  const size = 44;
  const emojiWidth = canvasKit.drawEmoji(ctx, emoji, 48, 68, size);
  ctx.font = `bold ${size}px sans-serif`;
  ctx.shadowColor = d.accent;
  ctx.shadowBlur = 10;
  ctx.fillText(String(title), 48 + emojiWidth + 14, 66);
  ctx.shadowBlur = 0;

  if (subtitle) {
    ctx.font = '22px sans-serif';
    const subGrad = ctx.createLinearGradient(48, 0, W - 48, 0);
    subGrad.addColorStop(0, d.accent2);
    subGrad.addColorStop(1, d.accent);
    ctx.fillStyle = subGrad;
    ctx.fillText(subtitle, 48, 108);
  }
}

/**
 * Load an image Buffer with @napi-rs/canvas. Resolves null rather than throwing:
 * a corrupt or unsupported file must not take the whole card down.
 *
 * Async on purpose: @napi-rs/canvas loadImage() returns a Promise, so a sync
 * version would hand drawAvatar a pending Promise and throw "not one of these
 * types: CanvasElement, SVGCanvas, Image" on every real photo.
 *
 * @param {Buffer|null} buf
 * @returns {Promise<object|null>}
 */
async function loadImage(buf) {
  if (!buf) return null;
  try {
    return await canvasKit.lib().loadImage(buf);
  } catch (err) {
    error(`[CARD] loadImage failed: ${err.message}`);
    return null;
  }
}

/**
 * Download a Facebook avatar and decode it.
 *
 * Why the bytes are fetched here instead of handing the URL straight to
 * loadImage(): `thumbSrc` is a plain CDN URL that arrives with the thread's
 * member list, which is the fastest and only always-present source of a
 * picture. But @napi-rs/canvas accepts a URL string and node-canvas does not,
 * and this bot may be running either. Buffer works in both, so the bytes are
 * downloaded first and the loader never sees a string.
 *
 * Facebook's avatar endpoint answers with a redirect to the CDN; axios follows
 * it in Node. Anything under 128 bytes is a 1x1 placeholder or a stub error body,
 * and drawing that would put a blank square where a face should be. The floor is
 * deliberately low: a small solid-colour PNG is a few hundred bytes and is a
 * perfectly valid image, so a higher bar would throw away real avatars on the
 * strength of how well they compress.
 *
 * @param {string} url
 * @returns {Promise<Buffer|null>}
 */
async function thumbBuffer(url) {
  const u = String(url || '').trim();
  if (!u) return null;
  try {
    const axios = require('axios');
    const res = await axios.get(u, {
      responseType: 'arraybuffer',
      timeout: 8000,
      maxRedirects: 5,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || []);
    return buf.length >= 128 ? buf : null;
  } catch (err) {
    error(`[CARD] avatar download failed for ${u.slice(0, 80)}: ${err.message}`);
    return null;
  }
}

/**
 * Draw a circular avatar with fallback chain.
 *
 * @param {object} ctx
 * @param {Buffer|null} buf picture bytes from Facebook, or null
 * @param {number} x centre x
 * @param {number} y centre y
 * @param {number} d diameter
 * @param {string|number} [uid] user id for initial letter fallback
 * @returns {Promise<void>}
 */
async function drawAvatar(ctx, buf, x, y, d, uid) {
  let img = await loadImage(buf);
  const r = d / 2;

  // Fallback chain: Facebook avatar -> placeholder image -> generated avatar with initial
  if (!img && uid) {
    try {
      const axios = require('axios');
      const res = await axios.get('https://i.imgur.com/placeholder.png', {
        responseType: 'arraybuffer',
        timeout: 5000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      const placeholderBuf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || []);
      if (placeholderBuf.length >= 128) {
        img = await loadImage(placeholderBuf);
      }
    } catch (err) {
      // Placeholder download failed, will use generated avatar
    }
  }

  // Outer glow ring.
  ctx.save();
  ctx.shadowColor = `rgba(${hexToRgb(theme.accent)},0.6)`;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(x, y, r + 4, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${hexToRgb(theme.accent)},0.08)`;
  ctx.fill();
  ctx.restore();

  // Clip to circle and draw image.
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    // Cover-fit: centre-crop whatever aspect Facebook returned to a square.
    const scale = Math.max(d / img.width, d / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, x - w / 2, y - h / 2, w, h);
  } else if (uid) {
    // Generated avatar with initial letter
    const id = String(uid);
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) {
      hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const grad = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
    grad.addColorStop(0, `hsl(${hue}, 62%, 34%)`);
    grad.addColorStop(1, `hsl(${(hue + 48) % 360}, 62%, 18%)`);
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, d, d);

    // Initial letter
    const letter = id.replace(/\D/g, '').slice(-2) || id.slice(0, 1).toUpperCase() || '?';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `bold ${Math.round(d * 0.34)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(letter).slice(-2), x, y + 2);
  } else {
    ctx.fillStyle = '#2a2a44';
    ctx.fillRect(x - r, y - r, d, d);
  }
  ctx.restore();

  // Inner ring (bright).
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r - 1, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(${hexToRgb(theme.accent)},0.7)`;
  ctx.shadowColor = `rgba(${hexToRgb(theme.accent)},0.4)`;
  ctx.shadowBlur = 8;
  ctx.stroke();
  ctx.restore();

  // Outer ring (dim).
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r + 3, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = `rgba(${hexToRgb(theme.accent2)},0.3)`;
  ctx.stroke();
  ctx.restore();
}

/**
 * Trim a name to fit a pixel width, with an ellipsis.
 */
function fit(ctx, text, maxWidth) {
  let out = String(text == null ? '' : text);
  if (ctx.measureText(out).width <= maxWidth) return out;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

/**
 * The display name for a row: the real Facebook name when available, otherwise
 * whatever is stored. A stored "Facebook User" is a placeholder the database
 * picked up from a failed lookup, so it is shown as a short id instead — better
 * an honest id than a fake name on a leaderboard.
 *
 * @param {object} row a lean user document
 * @param {object} api ws3-fca client
 * @returns {Promise<string>}
 */
async function realName(row, api) {
  const live = await profile.fetchRealName(row.uid, api, { force: true });
  if (live) return live;
  const stored = row.name;
  if (stored && !profile.isPlaceholderName(stored)) return stored;
  return `Hunter ${String(row.uid || '').slice(-4)}`;
}

/**
 * A two-person card for the social commands: real Facebook photos of both
 * people, their real Facebook names, and the thread the whole thing happened in.
 *
 * The thread id is on the card on purpose. These commands are all per-chat state
 * (a hug count, a marriage, a beef) that lives on the Group document, and a
 * screenshot of a board is otherwise unattributable — you cannot tell which chat
 * a scoreboard came from. It also makes a wrong-thread bug obvious at a glance.
 *
 * Pass `right: null` for a command that acts on one person only (a dare, a
 * pickup line); the layout then centres the single photo.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.emoji]
 * @param {string} [opts.subtitle]
 * @param {string|number} [opts.threadID] shown in the footer
 * @param {{uid?:string,name?:string}} opts.left the person who acted
 * @param {{uid?:string,name?:string}|null} [opts.right] the person acted upon
 *        Both may carry a `thumbSrc` — the avatar URL that came with the chat's
 *        member list. It is preferred over a getUserInfo lookup: the thread
 *        already has it, so the card costs one request instead of two, and it
 *        is the only source that works for somebody who has no cached profile.
 * @param {string} [opts.body] one or two lines of context
 * @param {string} [opts.footer] the disclaimer line
 * @param {object} opts.api ws3-fca client
 * @returns {Promise<string|null>} PNG data URL, or null without the canvas binary
 */
async function duoCard({ title, emoji = '❤️', subtitle = '', threadID, chatName = '', left, right = null, body = '', footer = '', api, design }) {
  if (!canvasKit.available()) return null;
  if (!left) return null;

  const W2 = 800;
  const H = 510;
  const solo = !right;
  const d = cardDesign(design);

  try {
    const cv = canvasKit.create(W2, H);
    const ctx = cv.ctx;

    paintBackground(ctx, H, d);
    paintHeader(ctx, emoji, title, subtitle, d);

    // One round trip for both people: name and photo together, in parallel.
    const person = async (p) => {
      if (!p) return null;
      const uid = p.uid != null ? String(p.uid) : '';
      const live = uid ? await profile.fetchRealName(uid, api) : null;
      const name = live
        || (p.name && !profile.isPlaceholderName(p.name) ? p.name : '')
        || (uid ? `Hunter ${uid.slice(-4)}` : 'Someone');

      // thumbSrc first. It came with the chat, so it is free; getUserInfo is
      // the fallback for a caller that has no thread to read it from.
      const thumb = String(p.thumbSrc || '').trim();
      const pic = thumb ? (await thumbBuffer(thumb)) : null;
      if (pic) return { name, pic, uid };
      return { name, pic: uid ? await profile.picture(uid, api) : null, uid };
    };

    const [a, b] = await Promise.all([person(left), person(right)]);

    // Geometry, all fixed so nothing overlaps:
    //   header band ends y=132, photo top y=224
    //   avatars 128px at x 355 / 545 — 62px of clear space between them for
    //   the arrow, rather than a gap narrower than the circles themselves
    //   names baseline y=390, body y=430, footer y=472
    const cy = 288;
    const size = 128;
    const xs = solo ? [W2 / 2] : [W2 / 2 - 95, W2 / 2 + 95];

    await drawAvatar(ctx, a.pic, xs[0], cy, size, a.uid);
    if (b) await drawAvatar(ctx, b.pic, xs[1], cy, size, b.uid);

    // Names, under the photos but pushed outwards so two long names cannot
    // collide in the middle of the card.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillStyle = d.text;
    const nameY = 390;
    if (solo) {
      ctx.fillText(fit(ctx, a.name, 460), W2 / 2, nameY);
    } else {
      ctx.fillText(fit(ctx, a.name, 300), xs[0] - 60, nameY);
      ctx.fillText(fit(ctx, b.name, 300), xs[1] + 60, nameY);
    }

    // The heart sits in the clear space between the two, so the direction of
    // the action is unambiguous.
    if (!solo) {
      ctx.font = 'bold 34px sans-serif';
      ctx.fillStyle = d.accent;
      ctx.textAlign = 'center';
      ctx.fillText('♥', W2 / 2, cy);
    }

    // Glass panel behind the body text.
    if (body) {
      glassPanel(ctx, 40, 408, W2 - 80, 56, 14, { fill: 'rgba(255,255,255,0.04)', stroke: 'rgba(255,255,255,0.06)' });
    }

    // The body often arrives with hard newlines (a coin total, a rank, a pet
    // line). fillText does not honour \n, so it is wrapped by hand into at most
    // two lines — the alternative is a single ellipsised line that throws away
    // the most interesting part of the card.
    if (body) {
      ctx.font = '22px sans-serif';
      ctx.fillStyle = d.muted;
      ctx.textAlign = 'center';
      const maxW = W2 - 120;
      const words = String(body).split(/\s+/).filter(Boolean);
      const out = [];
      let line = '';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(test).width > maxW) {
          out.push(line);
          line = word;
          if (out.length === 2) break;
        } else {
          line = test;
        }
      }
      if (line && out.length < 2) out.push(line);
      out.slice(0, 2).forEach((l, i) => {
        ctx.fillText(fit(ctx, l, maxW), W2 / 2, 424 + i * 26);
      });
    }

    cornerAccents(ctx, 8, 8, W2 - 16, H - 16, 18, d.border);

    // Footer: the disclaimer, and the thread this all belongs to.
    ctx.textAlign = 'left';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillStyle = d.accent2;
    ctx.fillText(fit(ctx, footer || 'NONE OF THIS IS REAL', 560), 48, H - 20);
    // The chat's name, not its id.
    //
    // This corner used to read "chat t_9xKq2mZ". The picture already carries two
    // real faces and two real names; finishing with an internal identifier is the
    // same mistake boardCard made printing a uid under every hunter, and it is
    // the one part of this card a viewer cannot do anything with.
    if (chatName) {
      ctx.textAlign = 'right';
      ctx.font = '17px sans-serif';
      ctx.fillStyle = d.muted;
      ctx.fillText(fit(ctx, `in ${chatName}`, 420), W2 - 48, H - 20);
    }

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] duoCard failed: ${err.message}`);
    return null;
  }
}

/**
 * A single-user card: the ID card for !profile (and anything else that wants
 * a labelled table for one person).
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.emoji
 * @param {string} opts.subtitle
 * @param {Array<[string, string]>} opts.rows label/value pairs
 * @param {number} [opts.accent] hue for the progress bar
 * @param {object} opts.api ws3-fca client
 * @param {object} opts.user lean-ish user document with uid
 * @returns {Promise<string|null>} PNG data URL, or null without the canvas binary
 */

/**
 * A wild Pokemon encounter card with official artwork, type and rarity.
 * The generated PNG is used for both the scheduled spawn and its catch reply.
 *
 * @param {object} pokemon from the dex
 * @returns {Promise<Buffer|null>} PNG bytes, or null for the raw-sprite fallback
 */
async function pokemonCard(pokemon) {
  const id = Number(pokemon && pokemon.id);
  if (!Number.isInteger(id) || id < 1 || !canvasKit.available()) return null;

  const height = 560;
  const tier = dex.tier(pokemon);
  const accents = {
    common: '#b9c2d0',
    uncommon: '#5dd39e',
    rare: '#56b0ff',
    epic: '#c083ff',
    legendary: '#ffbd59',
    mythic: '#ff5577',
  };
  const accent = accents[pokemon.rarity] || '#00d4ff';

  try {
    const cv = canvasKit.create(W, height);
    if (!cv) return null;
    const ctx = cv.ctx;
    paintBackground(ctx, height);

    // Thin rarity-coloured frame, with enough contrast to survive Messenger's
    // image compression and the dark background.
    roundRect(ctx, 16, 16, W - 32, height - 32, 26);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    paintHeader(ctx, '🌿', 'WILD ENCOUNTER', 'A Pokemon appeared in this chat');
    accentBar(ctx, 24, 148, W - 48);

    // Keep the official artwork uncropped: the sprite is the point of the card.
    glassPanel(ctx, 32, 154, 340, 330, 24, { fill: 'rgba(255,255,255,0.045)', stroke: 'rgba(255,255,255,0.06)' });
    ctx.beginPath();
    ctx.arc(202, 317, 126, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,77,140,0.09)';
    ctx.fill();

    const imageBytes = await thumbBuffer(dex.sprite(id));
    const art = await loadImage(imageBytes);
    if (!art) return null;
    const maxArt = 286;
    const scale = Math.min(maxArt / art.width, maxArt / art.height);
    const imageWidth = art.width * scale;
    const imageHeight = art.height * scale;
    ctx.drawImage(art, 202 - imageWidth / 2, 317 - imageHeight / 2, imageWidth, imageHeight);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 50px sans-serif';
    ctx.fillStyle = theme.text;
    ctx.fillText(fit(ctx, pokemon.name || 'Unknown Pokemon', 438), 410, 205);

    ctx.font = '24px sans-serif';
    ctx.fillStyle = theme.muted;
    ctx.fillText('#' + String(id).padStart(3, '0') + '  ·  ' + dex.typeLabel(pokemon), 414, 252);

    // Glass panel behind tier badge and catch instructions.
    glassPanel(ctx, 402, 276, 362, 180, 18);

    roundRect(ctx, 414, 286, 238, 56, 16);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.font = 'bold 23px sans-serif';
    ctx.fillStyle = '#0f0f1a';
    const tierWidth = canvasKit.drawEmoji(ctx, tier.symbol, 434, 315, 24);
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(tier.label, 434 + tierWidth + 12, 315);

    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = theme.text;
    ctx.fillText('Reply with its name to catch it.', 414, 386);
    ctx.font = '21px sans-serif';
    ctx.fillStyle = theme.muted;
    ctx.fillText('First correct reply wins · disappears after ' + Math.round(dex.DEFAULT_TTL_MS / 60000) + ' min', 414, 426);

    cornerAccents(ctx, 8, 8, W - 16, height - 16, 18, accent);

    ctx.font = '19px sans-serif';
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'right';
    ctx.fillText('iKON-BOT  ·  POKEDEX #' + String(id).padStart(3, '0'), W - 36, height - 38);

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    error('[CARD] pokemonCard failed: ' + err.message);
    return null;
  }
}

async function userCard({ title, emoji, subtitle, rows, api, user, image, design }) {
  if (!canvasKit.available()) return null;
  try {
    const rowH = 46;
    const h = 172 + Math.max(1, rows.length) * rowH + 56;
    const cv = canvasKit.create(W, h);
    const ctx = cv.ctx;
    const d = cardDesign(design);

    paintBackground(ctx, h, d);

    // Neon glow border in the command's accent colour.
    ctx.save();
    ctx.shadowColor = d.accent;
    ctx.shadowBlur = 12;
    ctx.strokeStyle = d.accent;
    ctx.lineWidth = 2;
    roundRect(ctx, 8, 8, W - 16, h - 16, 28);
    ctx.stroke();
    ctx.restore();

    paintHeader(ctx, emoji, title, subtitle, d);
    accentBar(ctx, 24, 148, W - 48, d.accent, d.accent2);

    // Avatar + name block on the left of the body.
    const pic = image ? await thumbBuffer(image) : await profile.picture(user && user.uid, api);
    await drawAvatar(ctx, pic, 92, 208, 112, user && user.uid);

    const name = await realName(user || {}, api);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 36px sans-serif';
    ctx.fillStyle = d.text;
    ctx.fillText(fit(ctx, name, W - 260), 172, 208);

    // Glass panel behind the stat rows.
    const panelY = 252;
    const panelH = Math.max(1, rows.length) * rowH + 16;
    glassPanel(ctx, 32, panelY, W - 64, panelH, 16);

    let y = panelY + rowH;
    for (let i = 0; i < rows.length; i++) {
      const [label, value] = rows[i];
      // Subtle separator line between rows.
      if (i > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.04)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(48, y - rowH + 8);
        ctx.lineTo(W - 48, y - rowH + 8);
        ctx.stroke();
      }
      ctx.font = '24px sans-serif';
      ctx.fillStyle = d.muted;
      ctx.textAlign = 'left';
      ctx.fillText(label, 48, y);

      ctx.font = 'bold 26px sans-serif';
      ctx.fillStyle = d.text;
      ctx.textAlign = 'right';
      ctx.fillText(fit(ctx, value, W - 300), W - 48, y);
      y += rowH;
    }

    cornerAccents(ctx, 8, 8, W - 16, h - 16, 18, d.border);

    ctx.font = '20px sans-serif';
    ctx.fillStyle = d.muted;
    ctx.textAlign = 'center';
    ctx.fillText('iKON-BOT v2 Ultra', W / 2, h - 30);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] userCard failed: ${err.message}`);
    return null;
  }
}

/**
 * A leaderboard card for !rank, !richest, !lb and friends.
 *
 * Rows are drawn in order with a medal for the top three and a real photo per
 * hunter. Pictures are fetched concurrently because ten sequential HTTPS calls
 * to Facebook would add seconds to a chat reply.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.emoji
 * @param {string} opts.subtitle
 * @param {Array<object>} opts.rows lean user documents
 * @param {(row:object, i:number) => string} opts.value renders the right-hand text
 * @param {(row:object, i:number) => string} [opts.detail] the small second line,
 *   for the caller who has a second number worth drawing
 * @param {object} opts.api ws3-fca client
 * @param {number} [opts.limit] how many rows to draw
 * @returns {Promise<string|null>} PNG data URL, or null without the canvas binary
 */
async function boardCard({ title, emoji, subtitle, rows, value, detail, api, limit = 10, wide = false, design }) {
  if (!canvasKit.available()) return null;
  const shown = (rows || []).slice(0, limit);
  if (!shown.length) return null;

  try {
    const rowH = 92;
    const h = 172 + shown.length * rowH + 28;
    const cv = canvasKit.create(W, h);
    const ctx = cv.ctx;
    const d = cardDesign(design);

    paintBackground(ctx, h, d);

    // Neon glow border with the command's accent colour.
    ctx.save();
    ctx.shadowColor = d.accent;
    ctx.shadowBlur = 16;
    ctx.strokeStyle = d.accent;
    ctx.lineWidth = 2;
    roundRect(ctx, 8, 8, W - 16, h - 16, 28);
    ctx.stroke();
    ctx.restore();

    paintHeader(ctx, emoji, title, subtitle, d);
    accentBar(ctx, 24, 148, W - 48, d.accent, d.accent2);

    // Resolve names and pictures together, once, in parallel.
    const [names, pics] = await Promise.all([
      Promise.all(shown.map((r) => realName(r, api))),
      Promise.all(shown.map((r) => profile.picture(r.uid, api))),
    ]);

    const medals = ['🥇', '🥈', '🥉'];
    let y = 172 + rowH / 2;

    // Glass panel behind all rows.
    glassPanel(ctx, 24, 156, W - 48, shown.length * rowH + 8, 18);

    for (let i = 0; i < shown.length; i += 1) {
      const row = shown[i];
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.035)';
        roundRect(ctx, 32, y - rowH / 2 + 4, W - 64, rowH - 8, 14);
        ctx.fill();
      }

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const medal = medals[i];
      if (medal) {
        canvasKit.drawEmoji(ctx, medal, 44, y, 30);
      } else {
        ctx.font = 'bold 30px sans-serif';
        ctx.fillStyle = d.accent2;
        ctx.fillText(`${i + 1}.`, 44, y);
      }

      await drawAvatar(ctx, pics[i], 148, y, 60, shown[i].uid);

      ctx.font = 'bold 27px sans-serif';
      ctx.fillStyle = d.text;
      // A wide row is for a line of prose rather than a number, so the name
      // gives up half its room and the text takes it.
      ctx.fillText(fit(ctx, names[i], wide ? 210 : 380), 194, y - 13);

      ctx.font = '22px sans-serif';
      ctx.fillStyle = d.muted;
      if (wide) {
        // Left-aligned, because a sentence has no right-hand end to align to.
        ctx.textAlign = 'left';
        ctx.fillText(fit(ctx, value(row, i), 460), 414, y - 13);
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(fit(ctx, value(row, i), 300), W - 44, y - 13);
      }

      // The caller's second number, under the value.
      //
      // This line used to read `uid <id>` on every board in the bot. That is the
      // one thing a leaderboard must not put under a person's photo: the row
      // already carries their real name and their real picture, and then the
      // row finished with an internal identifier — which is also why
      // `!gcmembers` and `!gtacartel` were audited for uid leaks while the
      // canvas quietly printed one on all five of these boards.
      const foot = detail ? String(detail(row, i) || '') : '';
      if (foot && !wide) {
        ctx.textAlign = 'right';
        ctx.font = '19px sans-serif';
        ctx.fillStyle = d.accent;
        ctx.fillText(fit(ctx, foot, 300), W - 44, y + 17);
      }

      y += rowH;
    }

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] boardCard failed: ${err.message}`);
    return null;
  }
}

/**
 * A pair board for the social commands — best friends and enemies, where every
 * row is two people rather than one.
 *
 * Drawn as two overlapping avatars so a pair reads at a glance, which a text list
 * of names cannot do.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.emoji
 * @param {string} opts.subtitle
 * @param {Array<{a:string,b:string,score:number}>} opts.pairs uids, not names
 * @param {object} opts.api ws3-fca client
 * @param {(pair:object, i:number) => string} [opts.value] right-hand text
 * @param {number} [opts.limit]
 * @returns {Promise<string|null>} PNG data URL, or null without the canvas binary
 */

/**
 * A single-person card for a chat arrival or departure.
 *
 * The thread NAME is on this card, not just the id, because "Welcome to the
 * arcade" is a lie in a chat called something else entirely.
 *
 * 1200x600, because that is the size Facebook does not rescale on the way into
 * a chat, and this is the one image in the bot people screenshot. Layout, top to
 * bottom: the house gradient, a dark overlay so the type stays legible over any
 * avatar, the person's actual Facebook photo in a circle in the middle, then the
 * line the chat is about.
 *
 * Returns PNG bytes, not a data URL: this card is uploaded straight to
 * Messenger rather than handed to a template, and base64 costs a third again
 * the memory on every single join. Null when it cannot be drawn — the caller
 * falls back to its text line.
 *
 * @param {object} opts
 * @param {'welcome'|'goodbye'} opts.kind
 * @param {string|number} opts.uid
 * @param {string} [opts.name] name from the join event, used if Facebook is slow
 * @param {string} [opts.threadName]
 * @param {string|number} [opts.threadID]
 * @param {string} [opts.picUrl] a `thumbSrc` straight off the thread member list
 * @param {number} [opts.count] how many members the chat has
 * @param {object} opts.api ws3-fca client
 * @returns {Promise<Buffer|null>}
 */
async function arrivalCard({ kind, uid, name, threadName, threadID, picUrl = '', count = 0, api }) {
  if (!canvasKit.available()) return null;
  if (!uid) return null;

  const leaving = kind === 'goodbye';

  try {
    const cv = canvasKit.create(ARRIVAL_W, ARRIVAL_H);
    const ctx = cv.ctx;

    // House gradient with star field and neon grid.
    const grad = ctx.createLinearGradient(0, 0, ARRIVAL_W, ARRIVAL_H);
    grad.addColorStop(0, '#0a0a1a');
    grad.addColorStop(0.4, '#12082a');
    grad.addColorStop(0.7, '#1a0a3a');
    grad.addColorStop(1, '#0d0618');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ARRIVAL_W, ARRIVAL_H);

    // Radial glow for depth.
    const glow = ctx.createRadialGradient(ARRIVAL_W / 2, ARRIVAL_H * 0.4, 0, ARRIVAL_W / 2, ARRIVAL_H * 0.4, ARRIVAL_H * 0.7);
    glow.addColorStop(0, leaving ? 'rgba(255,100,150,0.10)' : 'rgba(0,212,255,0.10)');
    glow.addColorStop(0.5, 'rgba(177,75,255,0.03)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, ARRIVAL_W, ARRIVAL_H);

    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    for (let i = 0; i < 60; i += 1) {
      const x = (i * 137) % ARRIVAL_W;
      const y = (i * 89) % ARRIVAL_H;
      const r = (i % 3) + 1;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (i % 4 === 0) {
        ctx.fillStyle = leaving ? 'rgba(255,100,150,0.15)' : 'rgba(0,212,255,0.15)';
        ctx.beginPath();
        ctx.arc(x, y, r + 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
      }
    }
    ctx.fillStyle = 'rgba(6,6,14,0.46)';
    ctx.fillRect(0, 0, ARRIVAL_W, ARRIVAL_H);

    // Glassmorphic band behind the headline.
    const bandColor = leaving ? 'rgba(255,100,150,0.12)' : 'rgba(0,212,255,0.12)';
    ctx.fillStyle = bandColor;
    roundRect(ctx, 60, 56, ARRIVAL_W - 120, 104, 28);
    ctx.fill();
    ctx.strokeStyle = leaving ? 'rgba(255,100,150,0.2)' : 'rgba(0,212,255,0.2)';
    ctx.lineWidth = 1;
    roundRect(ctx, 60, 56, ARRIVAL_W - 120, 104, 28);
    ctx.stroke();

    // Accent bar.
    const barColor = leaving ? '#ff6496' : '#00d4ff';
    const barGrad = ctx.createLinearGradient(60, 0, ARRIVAL_W - 60, 0);
    barGrad.addColorStop(0, barColor);
    barGrad.addColorStop(0.5, '#b14bff');
    barGrad.addColorStop(1, barColor);
    ctx.fillStyle = barGrad;
    ctx.shadowColor = barColor;
    ctx.shadowBlur = 10;
    roundRect(ctx, 60, 56, ARRIVAL_W - 120, 5, 2.5);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillStyle = leaving ? '#ffb4c8' : '#7fe6ff';
    ctx.fillText(
      leaving ? '🚪  GOODBYE' : '👋  WELCOME',
      ARRIVAL_W / 2,
      108,
    );

    // The face. `thumbSrc` off the thread member list is the fastest source and
    // the only one already in hand; getUserInfo's own picture URL is the
    // fallback for a member who had not appeared in that list yet.
    const id = String(uid);
    const buf = picUrl
      ? await thumbBuffer(picUrl)
      : await profile.picture(id, api);
    await drawAvatar(ctx, buf || await profile.fallbackAvatar(id, 256), ARRIVAL_W / 2, 312, 212, id);

    // The name, from the same lookup the caption uses, so the two cannot
    // disagree — a card saying WELCOME while the body says something else is
    // worse than no card.
    const liveName = await profile.fetchRealName(id, api);
    const shown = liveName
      || (name && !profile.isPlaceholderName(name) ? String(name) : '')
      || `Hunter ${id.slice(-4)}`;

    // Glass panel behind the name and subtitle.
    glassPanel(ctx, 80, 430, ARRIVAL_W - 160, 130, 22, {
      fill: 'rgba(255,255,255,0.05)',
      stroke: 'rgba(255,255,255,0.08)',
    });

    // "WELCOME Ada Lovelace" — the two words the chat is about, as one line.
    ctx.font = 'bold 46px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(
      fit(ctx, `${leaving ? 'GOODBYE' : 'WELCOME'} ${shown}`, ARRIVAL_W - 160),
      ARRIVAL_W / 2,
      478,
    );

    ctx.font = '26px sans-serif';
    ctx.fillStyle = leaving ? '#ffb4c8' : '#9fe8c8';
    ctx.fillText(
      leaving
        ? '😢 We will miss you'
        : fit(ctx, `${threadName || `Thread ${threadID == null ? '' : threadID}`} | Member #${Number(count) || '—'}`, ARRIVAL_W - 160),
      ARRIVAL_W / 2,
      526,
    );

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    error(`[CARD] arrivalCard failed: ${err.message}`);
    return null;
  }
}

/**
 * The bot dashboard — uptime, memory, command count, chat count.
 *
 * A picture, because a dashboard is a thing you look at: the numbers sit in
 * labelled boxes with a status dot, and the version line is the one thing an
 * operator glances at. Text fallbacks on the caller side when the canvas
 * binary is not built, so a platform without it still gets the numbers.
 *
 * @param {object} opts botName, version, uptime, memory, commands, aliases, chats, pending
 * @returns {Promise<string|null>} a PNG data URL, or null
 */
async function botCard(opts) {
  const o = opts || {};
  try {
    const cv = canvasKit.create(W, 320);
    const ctx = cv.ctx;
    const d = cardDesign(o.design);

    paintBackground(ctx, 320, d);

    // Glassmorphic header band with accent bar.
    glassPanel(ctx, 24, 24, W - 48, 110, 22, { fill: 'rgba(255,255,255,0.06)', stroke: 'rgba(255,255,255,0.08)' });
    accentBar(ctx, 24, 24, W - 48, d.accent, d.accent2);

    ctx.font = 'bold 46px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const botEmoji = canvasKit.drawEmoji(ctx, '🤖', 48, 72, 40);
    ctx.fillText(String(o.botName || 'iKON-BOT'), 48 + botEmoji + 14, 72);
    ctx.font = '24px sans-serif';
    const verGrad = ctx.createLinearGradient(48, 0, 300, 0);
    verGrad.addColorStop(0, '#b14bff');
    verGrad.addColorStop(1, '#00d4ff');
    ctx.fillStyle = verGrad;
    ctx.fillText('v' + (o.version || '2.0.0'), 48, 104);

    // Four stat boxes with glassmorphic styling.
    const stats = [
      { label: 'UPTIME', value: String(o.uptime || '—'), color: '#00d4ff' },
      { label: 'COMMANDS', value: String(o.commands || 0), color: '#b14bff' },
      { label: 'ALIASES', value: String(o.aliases || 0), color: '#00d4ff' },
      { label: 'CHATS', value: String(o.chats || 0), color: '#b14bff' },
    ];
    const boxW = (W - 72) / 4;
    const boxH = 120;
    const boxY = 168;
    stats.forEach((s, i) => {
      const x = 24 + i * (boxW + 8);
      glassPanel(ctx, x, boxY, boxW, boxH, 16, { fill: 'rgba(255,255,255,0.04)', stroke: 'rgba(255,255,255,0.06)' });
      // Top accent bar per box.
      const barGrad = ctx.createLinearGradient(x, 0, x + boxW, 0);
      barGrad.addColorStop(0, s.color);
      barGrad.addColorStop(1, 'transparent');
      ctx.fillStyle = barGrad;
      roundRect(ctx, x, boxY, boxW, 3, 1.5);
      ctx.fill();

      ctx.fillStyle = '#9aa0b5';
      ctx.font = '16px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(s.label, x + boxW / 2, boxY + 28);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 30px sans-serif';
      ctx.fillText(String(s.value).slice(0, 12), x + boxW / 2, boxY + 72);
      ctx.textAlign = 'left';
    });

    cornerAccents(ctx, 8, 8, W - 16, 304, 18, d.border);

    // Footer: memory + pending.
    const mem = o.memory || {};
    const rss = Math.round((mem.rss || 0) / 1024 / 1024);
    const heap = Math.round((mem.heapUsed || 0) / 1024 / 1024);
    ctx.font = '20px sans-serif';
    ctx.fillStyle = '#9aa0b5';
    ctx.textAlign = 'left';
    ctx.fillText(`🧠 RSS ${rss}MB · heap ${heap}MB`, 24, 300);
    ctx.textAlign = 'right';
    ctx.fillText(`🔒 Pending ${o.pending || 0}`, W - 24, 300);

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    error(`[CARD] botCard failed: ${err.message}`);
    return null;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.emoji
 * @param {string} [opts.subtitle]
 * @param {string} opts.body the lines under the header, joined with \n
 * @param {string} [opts.footer]
 * @param {object} [opts.user] the hunter document, for the avatar
 * @param {object} [opts.api] ws3-fca client
 * @param {number} [opts.accent] accent colour, defaults to gold
 * @returns {Promise<string|null>} PNG data URL, or null when canvas is missing
 */
async function textCard({ title, emoji = '', subtitle = '', body = '', footer = '', user, api, accent = theme.gold, design }) {
  if (!canvasKit.available()) return null;
  try {
    const lines = String(body || '').split('\n').filter(Boolean);
    const lineH = 32;
    const h = 240 + Math.max(1, lines.length) * lineH + 76;
    const cv = canvasKit.create(W, h);
    const ctx = cv.ctx;
    const d = cardDesign(design);

    paintBackground(ctx, h, d);
    // Gradient accent bar at top.
    const topBarGrad = ctx.createLinearGradient(0, 0, W, 0);
    topBarGrad.addColorStop(0, d.accent);
    topBarGrad.addColorStop(0.5, d.accent2);
    topBarGrad.addColorStop(1, d.accent);
    ctx.fillStyle = topBarGrad;
    ctx.fillRect(0, 0, W, 8);

    paintHeader(ctx, emoji, title, subtitle, d);
    accentBar(ctx, 24, 148, W - 48, d.accent, d.accent2);

    const pic = user ? await thumbBuffer(await profile.picture(user.uid, api)) : null;
    await drawAvatar(ctx, pic, 92, 208, 112, user && user.uid);

    const name = await realName(user || {}, api);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 36px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(fit(ctx, name, W - 260), 172, 208);

    // Glass panel behind the body text.
    const bodyPanelY = 252;
    const bodyPanelH = Math.max(1, lines.length) * lineH + 32;
    glassPanel(ctx, 32, bodyPanelY, W - 64, bodyPanelH, 16);

    let y = bodyPanelY + lineH;
    for (const line of lines) {
      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = '#e0e0e8';
      ctx.textAlign = 'left';
      const wrapped = wrapText(ctx, line, W - 96);
      for (const wline of wrapped) {
        ctx.fillText(wline, 48, y);
        y += lineH;
      }
    }

    if (footer) {
      ctx.font = 'bold 22px sans-serif';
      const footGrad = ctx.createLinearGradient(48, 0, W - 48, 0);
      footGrad.addColorStop(0, d.accent);
      footGrad.addColorStop(1, d.accent2);
      ctx.fillStyle = footGrad;
      ctx.textAlign = 'left';
      ctx.fillText(fit(ctx, footer, W - 96), 48, h - 36);
    }

    cornerAccents(ctx, 8, 8, W - 16, h - 16, 18, d.border);

    ctx.font = '20px sans-serif';
    ctx.fillStyle = 'rgba(154,160,181,0.75)';
    ctx.textAlign = 'center';
    ctx.fillText('iKON-BOT v2 Ultra', W / 2, h - 12);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] textCard failed: ${err.message}`);
    return null;
  }
}

/** Wrap a single line of text to fit within maxWidth, returning an array. */
function wrapText(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/);
  const out = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      out.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

/**
 * A romantic single-pair card for !ship / !couple / !marry style commands.
 * 800x600, dreamy pastel aesthetic with two avatars and a heart match badge.
 *
 * @param {object} opts
 * @param {string} [opts.leftName]
 * @param {string} [opts.rightName]
 * @param {string} [opts.leftPic] avatar url for left person
 * @param {string} [opts.rightPic] avatar url for right person
 * @param {number} [opts.match] match percentage (default 99)
 * @param {string} [opts.footer]
 * @param {object} opts.api
 * @returns {Promise<string|null>}
 */
async function perfectPairCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const H = 600;
  const match = o.match != null ? o.match : 99;
  try {
    const cv = canvasKit.create(800, H);
    const ctx = cv.ctx;

    // Pastel gradient background pink -> purple.
    const bg = ctx.createLinearGradient(0, 0, 800, H);
    bg.addColorStop(0, '#ffd6e8'); bg.addColorStop(0.5, '#e8d5f5'); bg.addColorStop(1, '#d4c5f9');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 800, H);

    // Bokeh lights.
    for (let i = 0; i < 18; i++) {
      const x = (i * 137) % 800, y = (i * 89) % H, r = 40 + (i % 5) * 16;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const colors = ['#ff9ecf', '#c9a7ff', '#ffd6a5', '#b5e8ff'];
      g.addColorStop(0, colors[i % colors.length] + '55'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // Floating emojis.
    const syms = ['*', '~', '+', '.', '<3', '♥', '*', '♥', '@'];
    ctx.font = '24px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 36; i++) {
      ctx.globalAlpha = 0.4 + (i % 5) * 0.12;
      ctx.fillText(syms[i % syms.length], (i * 97) % 780 + 10, (i * 61) % 580 + 10);
    }
    ctx.globalAlpha = 1;

    // Header.
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff4fa3'; ctx.shadowBlur = 18;
    ctx.font = 'italic bold 46px serif';
    ctx.fillStyle = '#ff2d87';
    ctx.fillText('♥ PERFECT PAIR ♥', 400, 70);
    ctx.shadowBlur = 0;
    ctx.font = '22px serif'; ctx.fillStyle = '#fff';
    ctx.fillText('*', 170, 62); ctx.fillText('*', 630, 62);
    ctx.fillText('*', 210, 80); ctx.fillText('*', 590, 80);

    // Golden divider.
    const dg = ctx.createLinearGradient(140, 100, 660, 100);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.3, '#ffd700'); dg.addColorStop(0.5, '#fff3b0'); dg.addColorStop(0.7, '#ffd700'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(140, 100); ctx.lineTo(660, 100); ctx.stroke();
    ctx.font = '16px serif'; ctx.fillStyle = '#ff4fa3';
    ctx.fillText('♡', 280, 106); ctx.fillText('♡', 520, 106);

    // Avatars.
    const cy = 300, r = 95;
    const leftX = 230, rightX = 570;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // blue ring left
    ctx.save(); ctx.shadowColor = '#3b82f6'; ctx.shadowBlur = 28;
    ctx.beginPath(); ctx.arc(leftX, cy, r + 6, 0, Math.PI * 2); ctx.lineWidth = 8; ctx.strokeStyle = '#3b82f6'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, cy, r, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) { const img = await loadImage(leftBuf); if (img) { const sc = Math.max(190 / img.width, 190 / img.height); ctx.drawImage(img, leftX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc); } else { ctx.fillStyle = '#2a2a44'; ctx.fillRect(leftX - r, cy - r, 190, 190); } }
    else { ctx.fillStyle = '#2a2a44'; ctx.fillRect(leftX - r, cy - r, 190, 190); }
    ctx.restore();

    // pink ring right
    ctx.save(); ctx.shadowColor = '#ff69b4'; ctx.shadowBlur = 28;
    ctx.beginPath(); ctx.arc(rightX, cy, r + 6, 0, Math.PI * 2); ctx.lineWidth = 8; ctx.strokeStyle = '#ff69b4'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, cy, r, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) { const img = await loadImage(rightBuf); if (img) { const sc = Math.max(190 / img.width, 190 / img.height); ctx.drawImage(img, rightX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc); } else { ctx.fillStyle = '#2a2a44'; ctx.fillRect(rightX - r, cy - r, 190, 190); } }
    else { ctx.fillStyle = '#2a2a44'; ctx.fillRect(rightX - r, cy - r, 190, 190); }
    ctx.restore();

    // Center heart.
    const hx = 400, hy = cy;
    const hg = ctx.createRadialGradient(hx, hy, 0, hx, hy, 90);
    hg.addColorStop(0, 'rgba(255,60,90,0.6)'); hg.addColorStop(1, 'transparent');
    ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(hx, hy, 90, 0, Math.PI * 2); ctx.fill();
    ctx.save(); ctx.shadowColor = '#ff1744'; ctx.shadowBlur = 30; ctx.fillStyle = '#ff1744';
    ctx.beginPath();
    const s = 1.1;
    ctx.moveTo(hx, hy + 30 * s);
    ctx.bezierCurveTo(hx - 55 * s, hy - 10 * s, hx - 70 * s, hy - 55 * s, hx, hy - 25 * s);
    ctx.bezierCurveTo(hx + 70 * s, hy - 55 * s, hx + 55 * s, hy - 10 * s, hx, hy + 30 * s);
    ctx.fill(); ctx.restore();
    ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 4;
    ctx.fillText(match + '%', hx, hy - 6);
    ctx.font = 'bold 12px sans-serif'; ctx.fillText('MATCH', hx, hy + 14); ctx.shadowBlur = 0;

    // flying hearts/sparkles.
    ctx.font = '18px serif';
    const flies = [{ x: hx - 110, y: hy - 60, t: '<3' }, { x: hx + 105, y: hy - 55, t: '*' }, { x: hx - 95, y: hy + 55, t: '♥' }, { x: hx + 100, y: hy + 60, t: '*' }, { x: hx - 130, y: hy + 10, t: '@' }, { x: hx + 125, y: hy + 5, t: '+' }];
    flies.forEach((f) => ctx.fillText(f.t, f.x, f.y));

    // Names.
    ctx.font = 'bold 26px sans-serif'; ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('♡ ' + (o.leftName || 'Alex') + ' ♡', leftX, cy + r + 40);
    ctx.fillText('♡ ' + (o.rightName || 'Emma') + ' ♡', rightX, cy + r + 40);
    ctx.shadowBlur = 0;

    // Footer.
    const fy = H - 70;
    const fdg = ctx.createLinearGradient(200, fy - 30, 600, fy - 30);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ffd700'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy - 30); ctx.lineTo(600, fy - 30); ctx.stroke();
    ctx.font = 'italic 18px serif'; ctx.fillStyle = '#7c3aed';
    ctx.shadowColor = 'rgba(255,255,255,0.6)'; ctx.shadowBlur = 2;
    ctx.fillText(o.footer || 'Made with <3 by iKON BOT', 400, fy); ctx.shadowBlur = 0;
    ctx.font = '14px serif'; ctx.fillStyle = '#ff4fa3';
    ctx.fillText('• ── ♡ ── •', 400, fy + 22);
    ctx.font = '16px serif'; ctx.fillStyle = '#7c3aed';
    ctx.fillText('🌹 ✨ 💑 ✨ 🌹', 400, fy + 46);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] perfectPairCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Funny slap battle card for the !slap command. 800x500, cartoon/anime style.
 */
async function slapCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Bright yellow->orange gradient.
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#ffe066'); bg.addColorStop(0.5, '#ffc04d'); bg.addColorStop(1, '#ff9a3c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Comic halftone dots.
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let y = 0; y < H; y += 14) {
      for (let x = (y/14)%2*7; x < W; x += 14) {
        ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI*2); ctx.fill();
      }
    }


    // Header.
    ctx.textAlign='center';
    ctx.shadowColor='#ff2d00'; ctx.shadowBlur=16;
	ctx.font='bold 44px sans-serif'; ctx.fillStyle='#fff';
	ctx.fillText('SLAP BATTLE!', W/2, 58);
	ctx.shadowBlur=0;

    // Golden divider.
    const dg = ctx.createLinearGradient(140, 88, 660, 88);
    dg.addColorStop(0,'transparent'); dg.addColorStop(0.3,'#ffd700'); dg.addColorStop(0.5,'#fff3b0'); dg.addColorStop(0.7,'#ffd700'); dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(140,88); ctx.lineTo(660,88); ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ff2d00'; ctx.fillText('• ──  ── •', W/2, 100);

    // Avatars.
    const cy=260, r=80, leftX=200, rightX=600;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left shocked avatar (red ring).
    ctx.save(); ctx.shadowColor='#ff3b30'; ctx.shadowBlur=24;
    ctx.beginPath(); ctx.arc(leftX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#ff3b30'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX,cy,r,0,Math.PI*2); ctx.clip();
    if (leftBuf){ const img=await loadImage(leftBuf); if(img){ const sc=Math.max(160/img.width,160/img.height); ctx.drawImage(img,leftX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);} else { ctx.fillStyle='#2a2a44'; ctx.fillRect(leftX-r,cy-r,160,160);} }
    else { ctx.fillStyle='#2a2a44'; ctx.fillRect(leftX-r,cy-r,160,160);} 
    ctx.restore();

    // Right slapper (blue ring).
    ctx.save(); ctx.shadowColor='#007aff'; ctx.shadowBlur=24;
    ctx.beginPath(); ctx.arc(rightX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#007aff'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX,cy,r,0,Math.PI*2); ctx.clip();
    if (rightBuf){ const img=await loadImage(rightBuf); if(img){ const sc=Math.max(160/img.width,160/img.height); ctx.drawImage(img,rightX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);} else { ctx.fillStyle='#2a2a44'; ctx.fillRect(rightX-r,cy-r,160,160);} }
    else { ctx.fillStyle='#2a2a44'; ctx.fillRect(rightX-r,cy-r,160,160);} 
    ctx.restore();

    // Comic POW text.
    ctx.save(); ctx.translate(W/2, cy);
    ctx.font='bold 72px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.lineWidth=8; ctx.strokeStyle='#ff0000'; ctx.fillStyle='#ffff00';
    ctx.strokeText('POW!',0,-10); ctx.fillText('POW!',0,-10);
    ctx.font='bold 36px sans-serif'; ctx.strokeStyle='#ff0000'; ctx.fillStyle='#fff';
    ctx.strokeText('SLAP!',0,40); ctx.fillText('SLAP!',0,40);
    ctx.restore();

    // Motion lines.
    ctx.strokeStyle='rgba(0,0,0,0.35)'; ctx.lineWidth=3;
    for (let i=0;i<6;i++){ ctx.beginPath(); ctx.moveTo(rightX-110, cy-30+i*12); ctx.lineTo(rightX-60, cy-30+i*12); ctx.stroke(); }


    // Names.
    ctx.font='bold 24px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText('★ ' + (o.leftName || 'Alex') + ' got slapped! ★', leftX, cy+r+36);
    ctx.fillText('★ ' + (o.rightName || 'Emma') + ' ★', rightX, cy+r+36);
    ctx.shadowBlur=0;

    // Footer.
    const fy = H - 50;
    const fdg = ctx.createLinearGradient(120, fy-20, 680, fy-20);
    fdg.addColorStop(0,'transparent'); fdg.addColorStop(0.5,'#ffd700'); fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(120, fy-20); ctx.lineTo(680, fy-20); ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#7c3aed';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy);
	ctx.shadowBlur=0;

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] slapCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Welcome card for !welcome command. 800x500, dreamy anime aesthetic.
 */
/**
 * Welcome card for !welcome command. 1000x600, celebratory golden hour aesthetic.
 * Real Facebook avatar in center with glowing ring, sparkles and confetti.
 * Uses the passed `pic` (thumbSrc / graph.facebook.com picture URL) as the real photo.
 */
async function welcomeCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Warm celebratory gradient: sunrise gold -> peach -> soft pink
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#FFF3E0'); bg.addColorStop(0.3, '#FFCC80'); bg.addColorStop(0.7, '#FFB74D'); bg.addColorStop(1, '#FFAB91');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Bokeh confetti orbs
    const confetti = ['🎉', '✨', '🎊', '🌟', '💫'];
    ctx.font = '26px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 26; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.18 + (i % 4) * 0.12;
      ctx.fillStyle = ['#FFD700', '#FFB74D', '#FF8A65', '#FFAB91', '#FFD700'][i % 5];
      ctx.fillText(confetti[i % confetti.length], x, y);
    }
    ctx.globalAlpha = 1;

    // Soft glow orbs behind the avatar
    for (let i = 0; i < 5; i++) {
      const ox = (i * 173) % W, oy = (i * 131) % H, or = 110 + (i % 3) * 55;
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
      g.addColorStop(0, 'rgba(255, 183, 77, 0.16)'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, or, 0, Math.PI * 2); ctx.fill();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#FF6F00'; ctx.shadowBlur = 26;
    ctx.font = 'bold 64px Georgia';
    ctx.fillStyle = '#FFF8DC';
    ctx.fillText('🎉 WELCOME! 🎉', W / 2, 78);
    ctx.shadowBlur = 0;

    if (o.groupName) {
      ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#FFF3E0';
      ctx.fillText('┊ ' + o.groupName + ' ┊', W / 2, 116);
    }

    // Decorative gold line under header
    const hg = ctx.createLinearGradient(200, 142, 800, 142);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#FFD700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 144); ctx.lineTo(800, 144); ctx.stroke();

    // ========== AVATAR: real Facebook picture ==========
    const cx = W / 2, cy = 320, ar = 116;
    const buf = o.pic ? await thumbBuffer(o.pic) : null;

    // Outer glowing gold ring
    ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 34;
    ctx.beginPath(); ctx.arc(cx, cy, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#FFD700'; ctx.stroke(); ctx.restore();
    // Inner pink ring accent
    ctx.save(); ctx.shadowColor = '#FFB74D'; ctx.shadowBlur = 22;
    ctx.beginPath(); ctx.arc(cx, cy, ar + 4, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#FF8A65'; ctx.stroke(); ctx.restore();

    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (buf) {
      try {
        const img = await loadImage(buf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, cx - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#2a1a4a'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#FFD700'; ctx.stroke();

    // Celebration crown above avatar
    ctx.font = '48px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#FFD700';
    ctx.shadowColor = '#FF6F00'; ctx.shadowBlur = 14;
    ctx.fillText('👑', cx, cy - ar - 34);
    ctx.shadowBlur = 0;

    // ========== NAME + MEMBER INFO ==========
    const name = o.name || 'New Member';
    ctx.font = 'bold 40px sans-serif'; ctx.fillStyle = '#FFF3E0';
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Welcome, ' + name + '! 💖', cx, cy + ar + 50);
    ctx.shadowBlur = 0;

    ctx.font = '22px sans-serif'; ctx.fillStyle = '#FFE0B2';
    ctx.fillText('You are our ' + (o.memberCount || '1,250') + 'th member! ✨', cx, cy + ar + 86);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#FFD700'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.fillText(`💌 Welcome to ${o.groupName || '[Group Name]'} • Made with ❤️ by iKON BOT`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] welcomeCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Goodbye/leave card. 1000x600, emotional twilight aesthetic.
 * Deliberately different from welcomeCard: cool midnight->indigo->rose gradient,
 * silver/white rings (vs welcome's gold rings), 🍂 falling leaves & 💧 teardrops,
 * 💔 broken heart motif. Real Facebook avatar via thumbBuffer(o.pic).
 */
async function goodbyeCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Emotional twilight gradient: deep midnight -> indigo -> dark rose -> charcoal
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0F172A'); bg.addColorStop(0.3, '#1E1B4B'); bg.addColorStop(0.65, '#4B2C4A'); bg.addColorStop(1, '#1A1A2E');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Falling leaves & teardrops drifting down
    const fallSyms = ['🍂', '🍃', '💧', '🌙', '✨'];
    ctx.font = '26px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 26; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.18 + (i % 4) * 0.12;
      ctx.fillStyle = ['#CBD5E1', '#94A3B8', '#FCA5A5', '#C4B5FD', '#A78BFA'][i % 5];
      ctx.fillText(fallSyms[i % fallSyms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // Soft moon glow behind avatar
    const mg = ctx.createRadialGradient(W / 2, 320, 0, W / 2, 320, 220);
    mg.addColorStop(0, 'rgba(165, 180, 255, 0.18)'); mg.addColorStop(1, 'transparent');
    ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(W / 2, 320, 220, 0, Math.PI * 2); ctx.fill();

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#C4B5FD'; ctx.shadowBlur = 24;
    ctx.font = 'bold 58px Georgia';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText('💔 GOODBYE 💔', W / 2, 76);
    ctx.shadowBlur = 0;

    if (o.groupName) {
      ctx.font = 'bold 22px sans-serif'; ctx.fillStyle = '#CBD5E1';
      ctx.fillText('┊ ' + o.groupName + ' ┊', W / 2, 114);
    }

    // Decorative silver line under header
    const hg = ctx.createLinearGradient(200, 140, 800, 140);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#CBD5E1'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 142); ctx.lineTo(800, 142); ctx.stroke();

    // ========== AVATAR: real Facebook picture ==========
    const cx = W / 2, cy = 320, ar = 110;
    const buf = o.pic ? await thumbBuffer(o.pic) : null;

    // Outer glowing silver ring
    ctx.save(); ctx.shadowColor = '#CBD5E1'; ctx.shadowBlur = 30;
    ctx.beginPath(); ctx.arc(cx, cy, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 8; ctx.strokeStyle = '#E2E8F0'; ctx.stroke(); ctx.restore();
    // Inner lavender ring accent
    ctx.save(); ctx.shadowColor = '#C4B5FD'; ctx.shadowBlur = 20;
    ctx.beginPath(); ctx.arc(cx, cy, ar + 4, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#A78BFA'; ctx.stroke(); ctx.restore();

    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (buf) {
      try {
        const img = await loadImage(buf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.globalAlpha = 0.92;
          ctx.drawImage(img, cx - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
          ctx.globalAlpha = 1;
        } else { ctx.fillStyle = '#1A1A2E'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#1A1A2E'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#1A1A2E'; ctx.fillRect(cx - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#CBD5E1'; ctx.stroke();

    // Angel wings flanking the avatar (silver)
    ctx.font = '44px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#CBD5E1';
    ctx.shadowColor = '#64748B'; ctx.shadowBlur = 10;
    ctx.fillText('🕊️', cx - ar - 42, cy); ctx.fillText('🕊️', cx + ar + 42, cy);
    ctx.shadowBlur = 0;

    // ========== NAME + GOODBYE MESSAGE ==========
    const name = o.name || 'Friend';
    ctx.font = 'bold 38px sans-serif'; ctx.fillStyle = '#F8FAFC';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Goodbye, ' + name + ' 🕊️', cx, cy + ar + 46);
    ctx.shadowBlur = 0;

    ctx.font = '22px sans-serif'; ctx.fillStyle = '#CBD5E1';
    ctx.fillText('You will be missed. Come back soon! ✨', cx, cy + ar + 80);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#CBD5E1'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.fillText(`💌 Farewell to ${o.groupName || '[Group Name]'} • Made with 💔 by iKON BOT`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] goodbyeCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Premium profile card. 1000x600, modern gaming aesthetic.
 */
/**
 * Premium profile card. 1000x680, modern gaming aesthetic.
 * Shows: name, UID, rank, level, XP, money, class, titles, stamina, prestige, bio, real Facebook picture.
 */
/**
 * Profile card. 1000x600, Messenger safe with 60px margins.
 * Avatar left (x=180, y=300, r=90) with gold ring.
 * Right side text: Name, UID, Rank, Level, XP, Money, Class, Titles.
 * Uses global.access_token for Facebook avatar URL.
 */
/**
 * Profile card. 1000x600, gaming aesthetic.
 * Deep indigo/purple gradient, neon cyan accents, left avatar with glowing ring,
 * right side modern rounded stat panels, level badge, XP progress bar.
 * Real Facebook avatar via o.pic (pre-fetched by caller) or profile.picture(uid, api).
 */
async function profileCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1520;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Background: deep indigo → violet gaming gradient ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0b0d17'); bg.addColorStop(0.3, '#1a1a3e'); bg.addColorStop(0.7, '#2a1a4e'); bg.addColorStop(1, '#120a26');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Neon particle orbs (subtle depth)
    for (let i = 0; i < 40; i++) {
      const x = (i * 149) % W, y = (i * 97) % H, r = 25 + (i % 5) * 22;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(139, 92, 246, 0.10)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ── Corner frame accents ──
    cornerAccents(ctx, 16, 16, W - 32, H - 32, 24, '#8b5cf6');

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#8b5cf6'; ctx.shadowBlur = 26;
    ctx.font = 'bold 56px Georgia';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('iKON HUNTER ID', W / 2, 76);
    ctx.shadowBlur = 0;

    ctx.font = '20px sans-serif'; ctx.fillStyle = '#cbd5e1';
    ctx.fillText('iKON BOT • Your hunter profile', W / 2, 114);

    const hg = ctx.createLinearGradient(150, 130, 850, 130);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#22d3ee'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(150, 136); ctx.lineTo(850, 136); ctx.stroke();

    // ── Avatar (left) with real Facebook picture ──
    const ax = 200, ay = 420, ar = 115;

    // Outer neon glow ring
    ctx.save(); ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 36;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 16, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = '#22d3ee'; ctx.stroke(); ctx.restore();
    // Inner violet ring
    ctx.save(); ctx.shadowColor = '#a855f7'; ctx.shadowBlur = 26;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 8, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#a855f7'; ctx.stroke(); ctx.restore();

    // Clip circle and draw avatar
    ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.clip();
    let pic = o.pic;
    if (!pic && o.api) {
      try { pic = await profile.picture(o.uid, o.api); } catch { pic = null; }
    }
    let img = null;
    if (pic) {
      try { img = await loadImage(pic); } catch (err) { img = null; }
    }
    if (img) {
      const scale = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
      const w = img.width * scale, h = img.height * scale;
      ctx.drawImage(img, ax - w / 2, ay - h / 2, w, h);
    } else {
      ctx.fillStyle = '#1e1b3a'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
      // Initial letter fallback
      const initial = String(o.name || o.uid || 'H').charAt(0).toUpperCase();
      ctx.font = 'bold 64px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(initial, ax, ay + 6);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#22d3ee'; ctx.stroke();

    // Level badge overlapping avatar bottom-right
    const badgeR = 44;
    ctx.save(); ctx.shadowColor = '#a855f7'; ctx.shadowBlur = 18;
    ctx.beginPath(); ctx.arc(ax + ar - 14, ay + ar + 14, badgeR, 0, Math.PI * 2); ctx.fillStyle = '#a855f7'; ctx.fill(); ctx.restore();
    ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('LVL ' + (o.level || 1), ax + ar - 14, ay + ar + 14);

    // Name under avatar (large, clear)
    ctx.font = 'bold 30px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.fillText(String(o.name || 'Hunter'), ax, ay + ar + 56);
    ctx.shadowBlur = 0;

    // Class
    const cls = String(o.class || 'Unchosen');
    ctx.font = '18px sans-serif'; ctx.fillStyle = '#a855f7'; ctx.textAlign = 'center';
    ctx.fillText('🎭 ' + cls, ax, ay + ar + 86);

    // Titles (if any)
    const titles = String(o.titles || 'None yet');
    ctx.font = '15px serif'; ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center';
    ctx.fillText('🏅 ' + titles, ax, ay + ar + 112);

    // ── Right stat panels (2 columns x 4 rows) ──
    const name  = String(o.name || 'Hunter');
    const uid   = String(o.uid || '—');
    const rank  = String(o.rank || '—');
    const lvl   = Number(o.level || 1);
    const exp   = Number(o.exp || 0);
    const need  = Number(o.expNeeded || 1);
    const money = String(o.money || '0');
    const msgs  = String(o.messages || '0');
    const stam  = String(o.stamina || 0) + '/' + String(o.maxStamina || 10);
    const pres  = String(o.prestige || 0);
    const incB  = String(o.incomeBonus || 0) + '%';
    const joined= String(o.joined || '—');

    const sx = 430, sw = 520;
    const ph = 108, pgap = 18;
    let sy = 175;

    const panel = (px, py, pw, pheight, label, value, accent, emoji) => {
      // Panel background
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      const pr = 12;
      ctx.beginPath(); ctx.moveTo(px + pr, py); ctx.lineTo(px + pw - pr, py);
      ctx.quadraticCurveTo(px + pw, py, px + pw, py + pr);
      ctx.lineTo(px + pw, py + pheight - pr);
      ctx.quadraticCurveTo(px + pw, py + pheight, px + pw - pr, py + pheight);
      ctx.lineTo(px + pr, py + pheight);
      ctx.quadraticCurveTo(px, py + pheight, px, py + pheight - pr);
      ctx.lineTo(px, py + pr);
      ctx.quadraticCurveTo(px, py, px + pr, py);
      ctx.closePath(); ctx.fill();
      // Border
      ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.stroke();
      // Top accent bar
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + pw, py); ctx.lineTo(px + pw, py + 5); ctx.lineTo(px, py + 5); ctx.closePath(); ctx.fill();

      ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(emoji + '  ' + label, px + 20, py + 30);
      ctx.font = 'bold 23px sans-serif'; ctx.fillStyle = '#f8fafc';
      ctx.fillText(String(value), px + 20, py + 66);
    };

    panel(sx, sy, sw, ph, 'NAME', name, '#22d3ee', '👤'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'UID', uid, '#cbd5e1', '🆔'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'RANK', rank, '#fbbf24', '🏆'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'LEVEL', lvl, '#a855f7', '⭐'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'MONEY', money + ' K-Cash', '#22d3ee', '💰'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'MESSAGES', msgs, '#cbd5e1', '💬'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'STAMINA', stam, '#22d3ee', '⚡'); sy += ph + pgap;
    panel(sx, sy, sw, ph, 'PRESTIGE', pres, '#a855f7', '👑'); sy += ph + pgap;

    // ── Bio section ──
    const bioY = sy + 20;
    const bx = 430, bw = 520;
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    const bro = 14;
    ctx.beginPath(); ctx.moveTo(bx + bro, bioY); ctx.lineTo(bx + bw - bro, bioY);
    ctx.quadraticCurveTo(bx + bw, bioY, bx + bw, bioY + bro);
    ctx.lineTo(bx + bw, bioY + 120 - bro);
    ctx.quadraticCurveTo(bx + bw, bioY + 120, bx + bw - bro, bioY + 120);
    ctx.lineTo(bx + bro, bioY + 120);
    ctx.quadraticCurveTo(bx, bioY + 120, bx, bioY + 120 - bro);
    ctx.lineTo(bx, bioY + bro);
    ctx.quadraticCurveTo(bx, bioY, bx + bro, bioY);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.stroke();

    ctx.font = 'bold 16px sans-serif'; ctx.fillStyle = '#22d3ee'; ctx.textAlign = 'left';
    ctx.fillText('📝 BIO', bx + 20, bioY + 30);

    const bioText = String(o.bio || 'No bio set yet. Use `!bio <text>` to write one.');
    ctx.font = '18px serif'; ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'left';
    ctx.fillText(bioText.length > 60 ? bioText.slice(0, 60) + '…' : bioText, bx + 20, bioY + 70);

    // ── Category levels row ──
    const catY = bioY + 150;
    const farm = Number(o.farmLevel || o.farmLvl || 1);
    const mine = Number(o.mineLevel || o.mineLvl || 1);
    const fish = Number(o.fishLevel || o.fishLvl || 1);
    const hunt = Number(o.huntLevel || o.huntLvl || 1);
    const gta  = Number(o.gtaLevel || o.gtaLvl || 1);

    const cats = [
      ['🌾 Farm', farm, '#22d3ee'],
      ['⛏️ Mine', mine, '#cbd5e1'],
      ['🎣 Fish', fish, '#a855f7'],
      ['🏹 Hunt', hunt, '#fbbf24'],
      ['🚗 GTA', gta, '#22d3ee'],
    ];
    const cw = 100, cx0 = 140, cgap = 20;
    cats.forEach(([label, val, col], i) => {
      const cx = cx0 + i * (cw + cgap);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      const cr = 10;
      ctx.beginPath(); ctx.moveTo(cx + cr, catY); ctx.lineTo(cx + cw - cr, catY);
      ctx.quadraticCurveTo(cx + cw, catY, cx + cw, catY + cr);
      ctx.lineTo(cx + cw, catY + 70 - cr);
      ctx.quadraticCurveTo(cx + cw, catY + 70, cx + cw - cr, catY + 70);
      ctx.lineTo(cx + cr, catY + 70);
      ctx.quadraticCurveTo(cx, catY + 70, cx, catY + 70 - cr);
      ctx.lineTo(cx, catY + cr);
      ctx.quadraticCurveTo(cx, catY, cx + cr, catY);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();

      ctx.font = '13px sans-serif'; ctx.fillStyle = col; ctx.textAlign = 'center';
      ctx.fillText(label, cx + cw / 2, catY + 28);
      ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center';
      ctx.fillText(val, cx + cw / 2, catY + 56);
    });

    // ── XP bar (prominent, bottom) ──
    const xpY = catY + 120;
    const xpX = 140, xpW = 720, xpH = 36;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath(); ctx.roundRect(xpX, xpY, xpW, xpH, 18); ctx.fill();
    const xpPct = Math.min(1, exp / Math.max(need, 1));
    const xg = ctx.createLinearGradient(xpX, xpY, xpX + xpW * xpPct, xpY);
    xg.addColorStop(0, '#22d3ee'); xg.addColorStop(1, '#a855f7');
    ctx.fillStyle = xg;
    ctx.beginPath(); ctx.roundRect(xpX, xpY, xpW * xpPct, xpH, 18); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.lineWidth = 2; ctx.strokeRect(xpX, xpY, xpW, xpH);

    const remaining = Number(o.remainingXP || 0);
    const lifetime  = Number(o.lifetimeXP || 0);
    ctx.font = 'bold 18px sans-serif'; ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('XP  ' + exp.toLocaleString() + ' / ' + need.toLocaleString() + '   ·   ' + remaining.toLocaleString() + ' to next   ·   Lifetime: ' + lifetime.toLocaleString(), xpX + 22, xpY + xpH / 2);
    ctx.font = '15px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'right';
    ctx.fillText(Math.round(xpPct * 100) + '%', xpX + xpW - 22, xpY + xpH / 2);

    // ── Next title ──
    const nt = String(o.nextTitle || '—');
    ctx.font = '16px serif'; ctx.fillStyle = '#a855f7'; ctx.textAlign = 'center';
    ctx.fillText('🏷️  Next title: ' + nt, W / 2, xpY + 60);

    // ── Footer ──
    const fy = H - 44;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#22d3ee'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '14px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'center';
    ctx.fillText('💌 iKON BOT Profile • ' + String(o.story || ''), W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] profileCard failed: ${err.message}`);
    return null;
  }
}



/**
 * Vault Kings card. 1000x1200, luxurious amber/gold aesthetic.
 * Top 3 with real Facebook pictures on a gold podium, ranks 4-10 as list rows.
 * Shows VAULT/BANK only (not wallet), sorted by bank DESC.
 * Real Facebook avatars fetched via profile.picture(uid, api).
 */
async function richestCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1200;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Deep amber/gold luxury gradient background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a0f00'); bg.addColorStop(0.3, '#4a3728'); bg.addColorStop(0.7, '#2a1b00'); bg.addColorStop(1, '#0d0800');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Gold glitter particles
    for (let i = 0; i < 40; i++) {
      const x = (i * 237) % W;
      const y = (i * 149) % H;
      const r = 2 + (i % 4);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * 6);
      g.addColorStop(0, 'rgba(255,215,0,0.35)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r * 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Helper to load and draw a real Facebook avatar from pre-fetched picture bytes.
    async function drawAvatar(buf, x, y, radius, ringColor, ringWidth, glowBlur) {
      let img = null;
      if (buf) {
        try { img = await loadImage(buf); } catch (err) { return; }
      } else {
        return;
      }

      // Ring glow
      ctx.save();
      ctx.shadowColor = ringColor;
      ctx.shadowBlur = glowBlur;
      ctx.beginPath();
      ctx.arc(x, y, radius + ringWidth + 2, 0, Math.PI * 2);
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
      ctx.restore();

      // Clip circle
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.clip();

      if (img) {
        const scale = Math.max((radius * 2) / img.width, (radius * 2) / img.height);
        ctx.drawImage(img, x - img.width * scale / 2, y - img.height * scale / 2, img.width * scale, img.height * scale);
      } else {
        ctx.fillStyle = '#1a0f00';
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
      ctx.restore();

      // Ring border
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ffd700'; ctx.shadowBlur = 20;
    ctx.font = 'bold 52px Georgia';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('👑 VAULT KINGS 👑', W / 2, 72);
    ctx.shadowBlur = 0;

    ctx.font = '20px serif'; ctx.fillStyle = '#fbbf24';
    ctx.fillText('iKON VAULT LEADERBOARD • Richest Hunters', W / 2, 102);

    const dg = ctx.createLinearGradient(200, 120, 800, 120);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#fbbf24'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 122); ctx.lineTo(800, 122); ctx.stroke();

    // Fetch real Facebook pictures for every row through the logged-in api,
    // concurrently, so each avatar is a real photo on Messenger instead of a
    // blank box. global.access_token is never set, so the old graph-URL path
    // never drew anything.
    const pics = o.api ? await Promise.all(o.rows.map((row) => profile.fetchPicture(row.uid, o.api))) : o.rows.map(() => null);

    // ========== TOP 3 - REAL FACEBOOK PICTURES BIG ==========
    const top3 = o.rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 220, radius: 90, ring: '#ffd700', ringWidth: 8, glow: 30, label: '1ST', podiumY: 420, podiumH: 50, podiumColor: '#ffd700', medal: '🥇' },
      { x: 240, y: 250, radius: 75, ring: '#c0c0c0', ringWidth: 6, glow: 24, label: '2ND', podiumY: 450, podiumH: 50, podiumColor: '#c0c0c0', medal: '🥈' },
      { x: 760, y: 250, radius: 75, ring: '#cd7f32', ringWidth: 6, glow: 24, label: '3RD', podiumY: 450, podiumH: 50, podiumColor: '#cd7f32', medal: '🥉' },
    ];

    for (let i = 0; i < 3; i++) {
      const user = top3[i];
      if (!user) continue;
      const pos = podiumPositions[i];

      // Draw avatar with real FB pic
      await drawAvatar(pics[i], pos.x, pos.y, pos.radius, pos.ring, pos.ringWidth, pos.glow);

      // Crown above avatar
      ctx.font = '44px serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pos.ring;
      ctx.shadowColor = '#ffd700'; ctx.shadowBlur = 14;
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 32);
      ctx.shadowBlur = 0;

      // Name below avatar
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 5;
      ctx.fillText(user.name, pos.x, pos.y + pos.radius + 34);
      ctx.shadowBlur = 0;

      // Balance (vault only)
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(user.balance.toLocaleString() + ' K-Cash', pos.x, pos.y + pos.radius + 62);

      // Podium base
      ctx.fillStyle = pos.podiumColor;
      const podiumW = 200;
      const podiumX = pos.x - podiumW / 2;
      ctx.beginPath(); ctx.roundRect(podiumX, pos.podiumY, podiumW, pos.podiumH, 10); ctx.fill();
      // Podium label
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = i === 0 ? '#1a0f00' : '#000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pos.label, pos.x, pos.podiumY + pos.podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks4to10 = o.rows.slice(3, 10);
    let rowY = 520;
    const rowHeight = 76;
    const rowGap = 16;

    for (let i = 0; i < ranks4to10.length; i++) {
      const user = ranks4to10[i];
      const y = rowY + i * (rowHeight + rowGap);

      // Round rect background
      const rx = 60, rw = 880, rh = rowHeight, rr = 14;
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(rx + rr, y);
      ctx.lineTo(rx + rw - rr, y);
      ctx.quadraticCurveTo(rx + rw, y, rx + rw, y + rr);
      ctx.lineTo(rx + rw, y + rh - rr);
      ctx.quadraticCurveTo(rx + rw, y + rh, rx + rw - rr, y + rh);
      ctx.lineTo(rx + rr, y + rh);
      ctx.quadraticCurveTo(rx, y + rh, rx, y + rh - rr);
      ctx.lineTo(rx, y + rr);
      ctx.quadraticCurveTo(rx, y, rx + rr, y);
      ctx.closePath();
      ctx.fill();

      // Stroke (gold accent)
      ctx.strokeStyle = 'rgba(255,215,0,0.35)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Rank number (gold)
      ctx.font = 'bold 24px serif';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(user.rank), 110, y + rh / 2);

      // Small avatar (real FB pic)
      const avatarX = 190, avatarY = y + rowHeight / 2, avatarR = 28;
      await drawAvatar(pics[3 + i], avatarX, avatarY, avatarR, '#fbbf24', 2, 0);

      // Name
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 3;
      ctx.fillText(user.name, 235, avatarY);
      ctx.shadowBlur = 0;

      // Balance (vault only)
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'right';
      ctx.fillText(user.balance.toLocaleString() + ' K-Cash', 910, avatarY);
    }

    // ========== FOOTER ==========
    const fy = H - 50;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#fbbf24'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '16px serif'; ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center';
    ctx.fillText('👑 iKON Vault Kings • Made with 💰 by iKON BOT', W / 2, fy + 12);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] richestCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Pet leaderboard card. 1000x1350, dragon pit aesthetic.
 * Top 10 strongest living pets with owner avatars, pet emojis and combat power.
 * Rows: { rank, ownerUid, ownerName, pet: { name, emoji, level, power } }
 */
async function petLeaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1350;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Deep purple / dragon pit gradient background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0f051a');
    bg.addColorStop(0.3, '#2a1a4a');
    bg.addColorStop(0.7, '#1a0a2a');
    bg.addColorStop(1, '#0d0518');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Star field
    for (let i = 0; i < 70; i++) {
      const x = (i * 137 + (i % 7) * 23) % W;
      const y = (i * 89 + (i % 5) * 17) % H;
      const r = (i % 3) + 0.5;
      ctx.fillStyle = `rgba(255,255,255,${0.15 + (i % 5) * 0.08})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Neon grid
    ctx.strokeStyle = 'rgba(255,77,140,0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 45) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 24;
    ctx.font = 'bold 58px serif';
    ctx.fillStyle = '#ff4d8c';
    ctx.fillText('🐉 PIT KINGS 🐉', W / 2, 80);
    ctx.shadowBlur = 0;

    ctx.font = '24px serif';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('iKON CITY PET PIT LEADERBOARD — Top 10 Strongest Pets', W / 2, 116);

    const hg = ctx.createLinearGradient(200, 136, 800, 136);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#ff4d8c'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 138); ctx.lineTo(800, 138); ctx.stroke();

    // Fetch owner avatars and names
    const pics = o.api ? await Promise.all(o.rows.map((row) => profile.fetchPicture(row.ownerUid, o.api))) : o.rows.map(() => null);
    const ownerNames = await Promise.all(o.rows.map((row) => realName({ uid: row.ownerUid, name: row.ownerName || '' }, o.api)));

    // ========== TOP 3 - PODIUM ==========
    const top3 = o.rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 270, radius: 100, ring: '#ff4d8c', ringWidth: 10, glow: 34, medal: '👑', label: 'CHAMPION', podiumY: 470, podiumH: 64 },
      { x: 260, y: 320, radius: 84, ring: '#c0c0c0', ringWidth: 7, glow: 28, medal: '🥈', label: 'RUNNER-UP', podiumY: 490, podiumH: 56 },
      { x: 740, y: 320, radius: 84, ring: '#cd7f32', ringWidth: 7, glow: 28, medal: '🥉', label: 'BRONZE', podiumY: 490, podiumH: 56 },
    ];

    for (let i = 0; i < 3; i++) {
      const row = top3[i];
      if (!row) continue;
      const pos = podiumPositions[i];

      // Giant pet emoji above the avatar
      ctx.font = '72px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.pet.emoji || '🐉', pos.x, pos.y - pos.radius - 56);

      // Owner avatar with glowing ring
      ctx.save();
      ctx.shadowColor = pos.ring; ctx.shadowBlur = pos.glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pos.radius + pos.ringWidth + 4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${hexToRgb(pos.ring)},0.14)`;
      ctx.fill();
      ctx.restore();

      await drawAvatar(ctx, pics[i], pos.x, pos.y, pos.radius * 2, null);

      // Pet name
      ctx.font = 'bold 28px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 7;
      ctx.fillText(row.pet.name, pos.x, pos.y + pos.radius + 34);
      ctx.shadowBlur = 0;

      // Power
      ctx.font = 'bold 24px serif';
      ctx.fillStyle = '#ffd700';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`⚡ ${(row.power || 0).toLocaleString('en-US')} Power`, pos.x, pos.y + pos.radius + 66);

      // Owner name
      ctx.font = '18px sans-serif';
      ctx.fillStyle = '#c0a8d0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`by ${ownerNames[i]}`, pos.x, pos.y + pos.radius + 96);

      // Medal above avatar
      ctx.font = '40px sans-serif';
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 10);

      // Podium base
      ctx.fillStyle = pos.ring;
      const podiumW = 240;
      const podiumX = pos.x - podiumW / 2;
      ctx.beginPath(); ctx.roundRect(podiumX, pos.podiumY, podiumW, pos.podiumH, 14); ctx.fill();
      ctx.fillStyle = i === 0 ? '#0f051a' : '#000';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(pos.label, pos.x, pos.podiumY + pos.podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks = o.rows.slice(3, 10);
    let rowY = 580;
    const rowHeight = 76;
    const rowGap = 16;

    // Section divider
    const dg = ctx.createLinearGradient(100, rowY - 10, 900, rowY - 10);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#ff4d8c'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(100, rowY - 6); ctx.lineTo(900, rowY - 6); ctx.stroke();

    ctx.font = 'bold 21px serif';
    ctx.fillStyle = '#ff4d8c';
    ctx.textAlign = 'left';
    ctx.fillText('⚔️ RANKS 4–10', 60, rowY - 2);

    for (let i = 0; i < ranks.length; i++) {
      const row = ranks[i];
      const y = rowY + i * (rowHeight + rowGap);

      // Row background (zebra striping)
      const rx = 60, rw = 880, rh = rowHeight, rr = 16;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.02)';
      ctx.beginPath();
      ctx.moveTo(rx + rr, y);
      ctx.lineTo(rx + rw - rr, y);
      ctx.quadraticCurveTo(rx + rw, y, rx + rw, y + rr);
      ctx.lineTo(rx + rw, y + rh - rr);
      ctx.quadraticCurveTo(rx + rw, y + rh, rx + rw - rr, y + rh);
      ctx.lineTo(rx + rr, y + rh);
      ctx.quadraticCurveTo(rx, y + rh, rx, y + rh - rr);
      ctx.lineTo(rx, y + rr);
      ctx.quadraticCurveTo(rx, y, rx + rr, y);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,77,140,0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Rank number
      ctx.font = 'bold 26px serif';
      ctx.fillStyle = i < 2 ? '#ffd700' : '#ff4d8c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(row.rank), 110, y + rh / 2);

      // Small avatar
      const avatarX = 195, avatarY = y + rh / 2, avatarDia = 52;
      await drawAvatar(ctx, pics[3 + i], avatarX, avatarY, avatarDia, null);

      // Pet emoji
      ctx.font = '28px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.pet.emoji || '🐉', 265, y + rh / 2 - 2);

      // Pet name
      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(row.pet.name, 305, y + rh / 2 - 4);

      // Level
      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#c0a8d0';
      ctx.fillText(`Lv ${row.pet.level || 1}`, 305, y + rh / 2 + 16);

      // Power (right aligned)
      ctx.font = 'bold 20px serif';
      ctx.fillStyle = '#ffd700';
      ctx.textAlign = 'right';
      ctx.fillText(`⚡ ${(row.power || 0).toLocaleString('en-US')}`, 910, y + rh / 2 - 2);

      // Owner name (right aligned, under power)
      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#c0a8d0';
      ctx.fillText(`by ${ownerNames[3 + i]}`, 910, y + rh / 2 + 16);
    }

    // ========== FOOTER ==========
    const fy = H - 44;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ff4d8c'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '15px serif';
    ctx.fillStyle = '#c0a8d0';
    ctx.textAlign = 'center';
    ctx.fillText('🐉 iKON Pet Pit • Strongest pets rule the city • Safe pets cannot be attacked', W / 2, fy + 12);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] petLeaderboardCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Most Wanted card. 1000x1400, savage red/black treatment: fire particles, a
 * neon grid, a three-wide podium for the top three and numbered rows after it.
 * Every row carries a wanted-star count and a bounty, so the board reads as a
 * police bulletins rather than a generic leaderboard.
 *
 * Rows: { rank, uid, name, stars (0-5), bounty (number), since (string) }
 */
async function mostWantedCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1400;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Blood/black gradient background.
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#14040a');
    bg.addColorStop(0.35, '#3b0a12');
    bg.addColorStop(0.7, '#24060c');
    bg.addColorStop(1, '#0d0205');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Fire sparks.
    const sparks = ['🔥', '💀', '🚨', '⭐', '⚔️'];
    for (let i = 0; i < 90; i++) {
      const x = (i * 137 + (i % 7) * 23) % W;
      const y = (i * 89 + (i % 5) * 17) % H;
      ctx.font = `${14 + (i % 4) * 6}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(sparks[i % sparks.length], x, y);
    }

    // Neon grid.
    ctx.strokeStyle = 'rgba(255,45,85,0.07)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 45) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    // Header.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff2d55';
    ctx.shadowBlur = 26;
    ctx.font = 'bold 60px serif';
    ctx.fillStyle = '#ff4d6d';
    ctx.fillText('⚠ MOST WANTED ⚠', W / 2, 78);
    ctx.shadowBlur = 0;

    ctx.font = '24px serif';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('iKON CITY POLICE BULLETIN — Top 10 Most Hunted', W / 2, 118);

    const hg = ctx.createLinearGradient(120, 140, 880, 140);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#ff2d55'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(120, 142); ctx.lineTo(880, 142); ctx.stroke();

    // Resolve names and photos together, once, in parallel.
    const rows = (o.rows || []).slice(0, 10);
    const pics = o.api ? await Promise.all(rows.map((r) => profile.fetchPicture(r.uid, o.api))) : rows.map(() => null);
    const ownerNames = await Promise.all(rows.map((r) => realName(r, o.api)));

    const starsOf = (n) => '⭐'.repeat(Math.max(0, Math.min(5, Number(n) || 0))) + ' ▫️'.repeat(Math.max(0, 5 - Number(n || 0)));

    // ========== TOP 3 - PODIUM ==========
    const top3 = rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 290, radius: 96, ring: '#ffd700', glow: 36, medal: '👑', label: 'MOST WANTED', podiumY: 480, podiumH: 66 },
      { x: 262, y: 344, radius: 82, ring: '#c0c0c0', glow: 28, medal: '🥈', label: 'SECOND', podiumY: 500, podiumH: 58 },
      { x: 738, y: 344, radius: 82, ring: '#cd7f32', glow: 28, medal: '🥉', label: 'THIRD', podiumY: 500, podiumH: 58 },
    ];

    for (let i = 0; i < 3; i++) {
      const row = top3[i];
      if (!row) continue;
      const pos = podiumPositions[i];

      ctx.font = '64px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(row.stars >= 5 ? '🚨' : '⭐', pos.x, pos.y - pos.radius - 62);

      ctx.save();
      ctx.shadowColor = pos.ring; ctx.shadowBlur = pos.glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pos.radius + 12, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${hexToRgb(pos.ring)},0.14)`;
      ctx.fill();
      ctx.restore();

      await drawAvatar(ctx, pics[i], pos.x, pos.y, pos.radius * 2, null);

      ctx.font = 'bold 30px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.9)'; ctx.shadowBlur = 8;
      ctx.fillText(ownerNames[i] || `Hunter ${String(row.uid || '').slice(-4)}`, pos.x, pos.y + pos.radius + 40);
      ctx.shadowBlur = 0;

      ctx.font = 'bold 22px serif';
      ctx.fillStyle = '#ffd700';
      ctx.fillText(`${starsOf(row.stars)}`, pos.x, pos.y + pos.radius + 74);

      ctx.font = '18px sans-serif';
      ctx.fillStyle = '#ffb3c0';
      ctx.fillText(`💰 bounty ${Number(row.bounty || 0).toLocaleString('en-US')}`, pos.x, pos.y + pos.radius + 104);

      ctx.font = '40px sans-serif';
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 18);

      ctx.fillStyle = pos.ring;
      const podiumW = 250;
      const podiumX = pos.x - podiumW / 2;
      ctx.beginPath(); ctx.roundRect(podiumX, pos.podiumY, podiumW, pos.podiumH, 14); ctx.fill();
      ctx.fillStyle = '#14040a';
      ctx.font = 'bold 20px serif';
      ctx.fillText(pos.label, pos.x, pos.podiumY + pos.podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks = rows.slice(3, 10);
    let rowY = 592;
    const rowHeight = 78;
    const rowGap = 14;

    const dg = ctx.createLinearGradient(100, rowY - 12, 900, rowY - 12);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#ff2d55'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(100, rowY - 8); ctx.lineTo(900, rowY - 8); ctx.stroke();

    ctx.font = 'bold 22px serif';
    ctx.fillStyle = '#ff4d6d';
    ctx.textAlign = 'left';
    ctx.fillText('🔎 RANKS 4–10', 60, rowY - 4);

    for (let i = 0; i < ranks.length; i++) {
      const row = ranks[i];
      const y = rowY + i * (rowHeight + rowGap);

      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.02)';
      ctx.beginPath();
      ctx.moveTo(60 + 16, y);
      ctx.lineTo(940 - 16, y);
      ctx.quadraticCurveTo(940, y, 940, y + 16);
      ctx.lineTo(940, y + rowHeight - 16);
      ctx.quadraticCurveTo(940, y + rowHeight, 940 - 16, y + rowHeight);
      ctx.lineTo(76, y + rowHeight);
      ctx.quadraticCurveTo(60, y + rowHeight, 60, y + rowHeight - 16);
      ctx.lineTo(60, y + 16);
      ctx.quadraticCurveTo(60, y, 76, y);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,45,85,0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = 'bold 28px serif';
      ctx.fillStyle = i < 2 ? '#ffd700' : '#ff4d6d';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(row.rank), 112, y + rowHeight / 2);

      await drawAvatar(ctx, pics[3 + i], 196, y + rowHeight / 2, 54, null);

      ctx.font = '28px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.fillText('🚨', 268, y + rowHeight / 2 - 2);

      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(ownerNames[3 + i] || `Hunter ${String(row.uid || '').slice(-4)}`, 306, y + rowHeight / 2 - 6);

      ctx.font = '16px sans-serif';
      ctx.fillStyle = '#c9a0a8';
      ctx.fillText(`stars ${starsOf(row.stars)}`, 306, y + rowHeight / 2 + 16);

      ctx.font = 'bold 20px serif';
      ctx.fillStyle = '#ffd700';
      ctx.textAlign = 'right';
      ctx.fillText(`💰 ${Number(row.bounty || 0).toLocaleString('en-US')}`, 930, y + rowHeight / 2 - 4);

      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#c9a0a8';
      ctx.fillText(`since ${row.since || '—'}`, 930, y + rowHeight / 2 + 16);
    }

    // ========== FOOTER ==========
    const fy = H - 46;
    const fdg = ctx.createLinearGradient(200, fy - 20, 800, fy - 20);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ff2d55'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '16px serif';
    ctx.fillStyle = '#c9a0a8';
    ctx.textAlign = 'center';
    ctx.fillText('🚨 Ten hunts deep and the whole city is watching • Sit still, or pay the bribe', W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] mostWantedCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Coin leaderboard card. 1000x1400, premium gold aesthetic.
 * Top 10 premium coin holders with owner avatars, coin emojis and balances.
 * Rows: { rank, uid, name, coin }
 */
async function coinLeaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1400;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Deep premium gold / amber gradient background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a0f00');
    bg.addColorStop(0.25, '#4a3728');
    bg.addColorStop(0.6, '#2a1b00');
    bg.addColorStop(1, '#0d0800');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Gold glitter particles
    for (let i = 0; i < 50; i++) {
      const x = (i * 237 + (i % 7) * 23) % W;
      const y = (i * 149 + (i % 5) * 17) % H;
      const r = 2 + (i % 4);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * 6);
      g.addColorStop(0, 'rgba(255,215,0,0.35)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r * 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Coin symbols scattered as subtle watermark
    const coinSyms = ['🪙', '💰', '💸', '👑', '✨'];
    ctx.font = '36px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 18; i++) {
      const x = (i * 197 + (i % 7) * 29) % W;
      const y = (i * 131 + (i % 5) * 21) % H;
      ctx.globalAlpha = 0.04 + (i % 3) * 0.02;
      ctx.fillStyle = '#ffd700';
      ctx.fillText(coinSyms[i % coinSyms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ffd700'; ctx.shadowBlur = 26;
    ctx.font = 'bold 62px serif';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('🪙 COIN KINGS 🪙', W / 2, 86);
    ctx.shadowBlur = 0;

    ctx.font = '26px serif';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('iKON CITY PREMIUM COIN LEADERBOARD — Top 10 Holders', W / 2, 124);

    const hg = ctx.createLinearGradient(200, 144, 800, 144);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#ffd700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 146); ctx.lineTo(800, 146); ctx.stroke();

    // Fetch avatars
    const pics = o.api ? await Promise.all(o.rows.map((row) => profile.fetchPicture(row.uid, o.api))) : o.rows.map(() => null);

    // ========== TOP 3 - PODIUM ==========
    const top3 = o.rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 290, radius: 106, ring: '#ffd700', ringWidth: 11, glow: 36, medal: '👑', label: 'COIN KING', podiumY: 500, podiumH: 70 },
      { x: 250, y: 340, radius: 88, ring: '#c0c0c0', ringWidth: 8, glow: 28, medal: '🥈', label: 'VAULT LORD', podiumY: 520, podiumH: 60 },
      { x: 750, y: 340, radius: 88, ring: '#cd7f32', ringWidth: 8, glow: 28, medal: '🥉', label: 'GOLD BARON', podiumY: 520, podiumH: 60 },
    ];

    for (let i = 0; i < 3; i++) {
      const row = top3[i];
      if (!row) continue;
      const pos = podiumPositions[i];

      // Giant coin emoji above avatar
      ctx.font = '80px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🪙', pos.x, pos.y - pos.radius - 62);

      // Owner avatar with glowing ring
      ctx.save();
      ctx.shadowColor = pos.ring; ctx.shadowBlur = pos.glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pos.radius + pos.ringWidth + 4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${hexToRgb(pos.ring)},0.14)`;
      ctx.fill();
      ctx.restore();

      await drawAvatar(ctx, pics[i], pos.x, pos.y, pos.radius * 2, null);

      // Name
      ctx.font = 'bold 30px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 7;
      ctx.fillText(row.name || 'Unknown', pos.x, pos.y + pos.radius + 36);
      ctx.shadowBlur = 0;

      // Coin balance
      ctx.font = 'bold 26px serif';
      ctx.fillStyle = '#ffd700';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`🪙 ${(row.coin || 0).toLocaleString('en-US')}`, pos.x, pos.y + pos.radius + 70);

      // Medal above avatar
      ctx.font = '44px sans-serif';
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 10);

      // Podium base
      ctx.fillStyle = pos.ring;
      const podiumW = 260;
      const podiumX = pos.x - podiumW / 2;
      ctx.beginPath(); ctx.roundRect(podiumX, pos.podiumY, podiumW, pos.podiumH, 16); ctx.fill();
      ctx.fillStyle = i === 0 ? '#1a0f00' : '#000';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText(pos.label, pos.x, pos.podiumY + pos.podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks = o.rows.slice(3, 10);
    let rowY = 620;
    const rowHeight = 76;
    const rowGap = 16;

    // Section divider
    const dg = ctx.createLinearGradient(100, rowY - 10, 900, rowY - 10);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#ffd700'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(100, rowY - 6); ctx.lineTo(900, rowY - 6); ctx.stroke();

    ctx.font = 'bold 23px serif';
    ctx.fillStyle = '#ffd700';
    ctx.textAlign = 'left';
    ctx.fillText('💎 RANKS 4–10', 60, rowY - 2);

    for (let i = 0; i < ranks.length; i++) {
      const row = ranks[i];
      const y = rowY + i * (rowHeight + rowGap);

      // Row background (zebra striping)
      const rx = 60, rw = 880, rh = rowHeight, rr = 16;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.02)';
      ctx.beginPath();
      ctx.moveTo(rx + rr, y);
      ctx.lineTo(rx + rw - rr, y);
      ctx.quadraticCurveTo(rx + rw, y, rx + rw, y + rr);
      ctx.lineTo(rx + rw, y + rh - rr);
      ctx.quadraticCurveTo(rx + rw, y + rh, rx + rw - rr, y + rh);
      ctx.lineTo(rx + rr, y + rh);
      ctx.quadraticCurveTo(rx, y + rh, rx, y + rh - rr);
      ctx.lineTo(rx, y + rr);
      ctx.quadraticCurveTo(rx, y, rx + rr, y);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,215,0,0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Rank number
      ctx.font = 'bold 26px serif';
      ctx.fillStyle = i < 2 ? '#ffd700' : '#ffd700';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(row.rank), 110, y + rh / 2);

      // Small avatar
      const avatarX = 195, avatarY = y + rh / 2, avatarDia = 52;
      await drawAvatar(ctx, pics[3 + i], avatarX, avatarY, avatarDia, null);

      // Coin emoji
      ctx.font = '28px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('🪙', 265, y + rh / 2 - 2);

      // Name
      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(row.name || 'Unknown', 305, y + rh / 2 - 4);

      // Balance (right aligned)
      ctx.font = 'bold 20px serif';
      ctx.fillStyle = '#ffd700';
      ctx.textAlign = 'right';
      ctx.fillText(`🪙 ${(row.coin || 0).toLocaleString('en-US')}`, 910, y + rh / 2 - 2);

      // Value line (right aligned, under balance)
      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#c0a8d0';
      const moneyEq = (row.coin || 0) * 10000;
      ctx.fillText(`≈ ${moneyEq.toLocaleString('en-US')} money`, 910, y + rh / 2 + 16);
    }

    // ========== FOOTER ==========
    const fy = H - 44;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ffd700'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '15px serif';
    ctx.fillStyle = '#c0a8d0';
    ctx.textAlign = 'center';
    ctx.fillText('🪙 iKON Premium Coin • Buy with !coinbuy • Sell with !coinsell • 1 coin = 10,000 money', W / 2, fy + 12);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] coinLeaderboardCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Leaderboard card. 900x600, gaming aesthetic.
 */
async function leaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 900, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#050a1f'); bg.addColorStop(0.5,'#0f1030'); bg.addColorStop(1,'#1a0a3a');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // neon grid
    ctx.strokeStyle='rgba(0,200,255,0.08)'; ctx.lineWidth=1;
    for(let x=0;x<W;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke();}
    for(let y=0;y<H;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();}
    // bokeh
    for(let i=0;i<16;i++){const x=(i*163)%W,y=(i*97)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(0,200,255,0.18)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms = ['!', '@', '+', '#', '*'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%880+10,(i*67)%580+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#00c8ff'; ctx.shadowBlur=20;
    ctx.font='bold 44px sans-serif'; ctx.fillStyle='#00c8ff';
    ctx.fillText('# LEADERBOARD #', W/2, 56);
    ctx.shadowBlur=0;
    ctx.font='22px serif'; ctx.fillStyle='#fff';
    ctx.fillText('!', W/2-230, 52); ctx.fillText('#', W/2+230, 52);
    const dg=ctx.createLinearGradient(140,92,760,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#00c8ff');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#00c8ff');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(760,92);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#00c8ff'; ctx.fillText('• ── @ ── •', W/2, 104);
    const rows = (o.rows && o.rows.length) ? o.rows : [
      {rank:1,name:'Alex',level:45,xp:15200,max:20000,medal:'1'},
      {rank:2,name:'Emma',level:42,xp:13800,max:20000,medal:'2'},
      {rank:3,name:'John',level:38,xp:11000,max:20000,medal:'3'},
      {rank:4,name:'Sarah',level:35,xp:9800,max:20000,medal:'4'},
      {rank:5,name:'Mike',level:32,xp:8500,max:20000,medal:'5'},
    ];
    let y=130;
    for (const u of rows.slice(0, 3)){
      // glass row
      ctx.fillStyle='rgba(255,255,255,0.06)';
      const rr=14;
      ctx.beginPath(); ctx.moveTo(60+rr,y); ctx.lineTo(W-60-rr,y); ctx.quadraticCurveTo(W-60,y,W-60,y+rr); ctx.lineTo(W-60,y+52-rr); ctx.quadraticCurveTo(W-60,y+52,W-60-rr,y+52); ctx.lineTo(60+rr,y+52); ctx.quadraticCurveTo(60,y+52,60,y+52-rr); ctx.lineTo(60,y+rr); ctx.quadraticCurveTo(60,y,60+rr,y); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(0,200,255,0.35)'; ctx.lineWidth=1.5; ctx.stroke();
      // small avatar
      const ax=100, ay=y+26, ar=18;
      ctx.save(); ctx.beginPath(); ctx.arc(ax,ay,ar,0,Math.PI*2); ctx.clip();
      const buf = u.pic ? await thumbBuffer(u.pic) : null;
      if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(ar*2/img.width,ar*2/img.height);ctx.drawImage(img,ax-img.width*sc/2,ay-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a3a';ctx.fillRect(ax-ar,ay-ar,ar*2,ar*2);}}
      else {ctx.fillStyle='#1a1a3a';ctx.fillRect(ax-ar,ay-ar,ar*2,ar*2);}
      ctx.restore();
      // medal
      ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='left'; ctx.textBaseline='middle';
      ctx.fillText(u.medal||u.rank, 68, y+14);
      // name
      ctx.font='bold 18px sans-serif'; ctx.fillStyle='#fff';
      ctx.fillText(u.name||'User', 130, y+16);
      // level
      ctx.font='14px sans-serif'; ctx.fillStyle='#00c8ff';
      ctx.fillText('LVL '+(u.level||0), 130, y+36);
      // xp text
      ctx.textAlign='right'; ctx.fillStyle='#fff';
      ctx.fillText((u.xp||0).toLocaleString()+' XP', W-70, y+16);
      // xp bar
      const barX=300, barY=y+36, barW=W-370, barH=8;
      ctx.fillStyle='rgba(255,255,255,0.12)'; ctx.fillRect(barX,barY,barW,barH);
      const pct=Math.min(1, (u.xp||0)/(u.max||1));
      const grad=ctx.createLinearGradient(barX,barY,barX+barW*pct,barY);
      grad.addColorStop(0,'#00c8ff'); grad.addColorStop(1,'#ffd700');
      ctx.fillStyle=grad; ctx.fillRect(barX,barY,barW*pct,barH);
      ctx.strokeStyle='rgba(0,200,255,0.4)'; ctx.lineWidth=1; ctx.strokeRect(barX,barY,barW,barH);
      y+=60;
    }
    // footer
    const fy=H-40;
    const fdg=ctx.createLinearGradient(120,fy-16,780,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#00c8ff');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(780,fy-16);ctx.stroke();
    ctx.font='italic 15px serif'; ctx.fillStyle='#00c8ff'; ctx.textAlign='center';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('• ── # Made with @ by iKON BOT • Keep Grinding! ! ── •', W/2, fy); ctx.shadowBlur=0;
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] leaderboardCard failed: ${err.message}`);
    return null;
  }
}


/**
 * LB Leaderboard card. 1000x1200, neon cyberpunk aesthetic.
 * Top 3 with real Facebook pictures on a neon podium, ranks 4-10 as list rows.
 * Real Facebook avatars fetched via profile.picture(uid, api).
 */
async function lbCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1200;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Neon dark blue/cyan cyberpunk gradient background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0f172a'); bg.addColorStop(0.3, '#1e3a8a'); bg.addColorStop(0.7, '#0f172a'); bg.addColorStop(1, '#020617');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Neon grid pattern
    ctx.strokeStyle = 'rgba(0, 200, 255, 0.08)'; ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // Neon particle orbs
    for (let i = 0; i < 24; i++) {
      const x = (i * 157) % W, y = (i * 101) % H, r = 20 + (i % 4) * 25;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(0, 200, 255, 0.14)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // Helper to load and draw a real Facebook avatar from pre-fetched picture bytes.
    async function drawAvatar(buf, x, y, radius, ringColor, ringWidth, glowBlur) {
      let img = null;
      if (buf) {
        try { img = await loadImage(buf); } catch (err) { return; }
      } else {
        return;
      }

      // Ring glow
      ctx.save();
      ctx.shadowColor = ringColor;
      ctx.shadowBlur = glowBlur;
      ctx.beginPath();
      ctx.arc(x, y, radius + ringWidth + 2, 0, Math.PI * 2);
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
      ctx.restore();

      // Clip circle
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.clip();

      if (img) {
        const scale = Math.max((radius * 2) / img.width, (radius * 2) / img.height);
        ctx.drawImage(img, x - img.width * scale / 2, y - img.height * scale / 2, img.width * scale, img.height * scale);
      } else {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
      ctx.restore();

      // Ring border
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#00c8ff'; ctx.shadowBlur = 20;
    ctx.font = 'bold 52px sans-serif';
    ctx.fillStyle = '#00c8ff';
    ctx.fillText('🏅 LEADERBOARD 🏅', W / 2, 72);
    ctx.shadowBlur = 0;

    ctx.font = '20px serif'; ctx.fillStyle = '#cbd5e1';
    ctx.fillText('iKON LEADERBOARD • Top Hunters', W / 2, 102);

    const dg = ctx.createLinearGradient(200, 120, 800, 120);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#00c8ff'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 122); ctx.lineTo(800, 122); ctx.stroke();

    // Fetch real Facebook pictures for every row through the logged-in api,
    // concurrently, so each avatar is a real photo on Messenger instead of a
    // blank box. global.access_token is never set, so the old graph-URL path
    // never drew anything.
    const pics = o.api ? await Promise.all(o.rows.map((row) => profile.fetchPicture(row.uid, o.api))) : o.rows.map(() => null);

    // ========== TOP 3 - REAL FACEBOOK PICTURES BIG ==========
    const top3 = o.rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 220, radius: 90, ring: '#00c8ff', ringWidth: 8, glow: 30, label: '1ST', podiumY: 420, podiumH: 50, podiumColor: '#00c8ff', medal: '🥇' },
      { x: 240, y: 250, radius: 75, ring: '#94a3b8', ringWidth: 6, glow: 24, label: '2ND', podiumY: 450, podiumH: 50, podiumColor: '#94a3b8', medal: '🥈' },
      { x: 760, y: 250, radius: 75, ring: '#fbbf24', ringWidth: 6, glow: 24, label: '3RD', podiumY: 450, podiumH: 50, podiumColor: '#fbbf24', medal: '🥉' },
    ];

    for (let i = 0; i < 3; i++) {
      const user = top3[i];
      if (!user) continue;
      const pos = podiumPositions[i];

      // Draw avatar with real FB pic
      await drawAvatar(pics[i], pos.x, pos.y, pos.radius, pos.ring, pos.ringWidth, pos.glow);

      // Medal above avatar
      ctx.font = '44px serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pos.ring;
      ctx.shadowColor = '#00c8ff'; ctx.shadowBlur = 14;
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 32);
      ctx.shadowBlur = 0;

      // Name below avatar
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 5;
      ctx.fillText(user.name, pos.x, pos.y + pos.radius + 34);
      ctx.shadowBlur = 0;

      // Balance
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#00c8ff';
      ctx.fillText(user.balance.toLocaleString() + ' K-Cash', pos.x, pos.y + pos.radius + 62);

      // Podium base (neon)
      ctx.fillStyle = pos.podiumColor;
      const podiumW = 200;
      const podiumX = pos.x - podiumW / 2;
      ctx.beginPath(); ctx.roundRect(podiumX, pos.podiumY, podiumW, pos.podiumH, 10); ctx.fill();
      // Podium label
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = i === 0 ? '#0f172a' : '#000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pos.label, pos.x, pos.podiumY + pos.podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks4to10 = o.rows.slice(3, 10);
    let rowY = 520;
    const rowHeight = 76;
    const rowGap = 16;

    for (let i = 0; i < ranks4to10.length; i++) {
      const user = ranks4to10[i];
      const y = rowY + i * (rowHeight + rowGap);

      // Round rect background
      const rx = 60, rw = 880, rh = rowHeight, rr = 14;
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(rx + rr, y);
      ctx.lineTo(rx + rw - rr, y);
      ctx.quadraticCurveTo(rx + rw, y, rx + rw, y + rr);
      ctx.lineTo(rx + rw, y + rh - rr);
      ctx.quadraticCurveTo(rx + rw, y + rh, rx + rw - rr, y + rh);
      ctx.lineTo(rx + rr, y + rh);
      ctx.quadraticCurveTo(rx, y + rh, rx, y + rh - rr);
      ctx.lineTo(rx, y + rr);
      ctx.quadraticCurveTo(rx, y, rx + rr, y);
      ctx.closePath();
      ctx.fill();

      // Stroke (cyan accent)
      ctx.strokeStyle = 'rgba(0,200,255,0.35)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Rank number (cyan)
      ctx.font = 'bold 24px serif';
      ctx.fillStyle = '#00c8ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(user.rank), 110, y + rh / 2);

      // Small avatar (real FB pic)
      const avatarX = 190, avatarY = y + rowHeight / 2, avatarR = 28;
      await drawAvatar(pics[3 + i], avatarX, avatarY, avatarR, '#00c8ff', 2, 0);

      // Name
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 3;
      ctx.fillText(user.name, 235, avatarY);
      ctx.shadowBlur = 0;

      // Balance
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = '#00c8ff';
      ctx.textAlign = 'right';
      ctx.fillText(user.balance.toLocaleString() + ' K-Cash', 910, avatarY);
    }

    // ========== FOOTER ==========
    const fy = H - 50;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#00c8ff'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '16px serif'; ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'center';
    ctx.fillText('📊 iKON Leaderboard • Made with ⚡ by iKON BOT', W / 2, fy + 12);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] lbCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Cute kiss card. 800x500, romantic anime style. No emoji in fillText (boxes on Linux).
 */
/**
 * Kiss card V3. 1000x600, Messenger safe with 60px margins.
 * Luxury rose-gold & berry design with glass panels, corner accents,
 * floating hearts & roses, big glossy lips in center, real FB avatars.
 */
async function petArenaTrailer(opts) {
  if (!canvasKit.available()) return null;
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    // red/black gradient
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#1a0000'); bg.addColorStop(0.5,'#4a0000'); bg.addColorStop(1,'#000000');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // fire bokeh
    const fires=['🔥','⚔️','👑','💀'];
    ctx.font='32px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<30;i++){
      const x=(i*113)%W, y=(i*71)%H;
      ctx.globalAlpha=0.25+(i%4)*0.15;
      ctx.fillStyle=['#ff4500','#ff8c00','#ffd700','#ff0000'][i%4];
      ctx.fillText(fires[i%fires.length],x,y);
    }
    ctx.globalAlpha=1;
    // title
    ctx.textAlign='center';
    ctx.font='bold 52px sans-serif';
    ctx.fillStyle='#ff4500';
    ctx.shadowColor='#000'; ctx.shadowBlur=12;
    ctx.fillText('⚔️ PET ARENA - GRAND WAR - LIVE NOW ⚔️', W/2, 90);
    ctx.shadowBlur=0;
    ctx.font='bold 28px sans-serif';
    ctx.fillStyle='#ffd700';
    ctx.fillText('10 TITANS ENTER. 1 SURVIVES.', W/2, 150);
    ctx.font='20px sans-serif';
    ctx.fillStyle='#fff';
    const lines=[
      'Aphecks Kon Klerk\'s ShadowKiller [Lvl 87 TITAN]',
      'VS',
      'Sylent Kyller\'s Nightmare [Lvl 82 DEMON]',
      'VS  8 other beasts...',
      '',
      'WINNER TAKES: 100,000 K-Cash · 5x Titan Stones · ARENA KING',
      'LOSERS LOSE: 10% HP · 1x Stone · Their pride',
      '',
      '.petarena join  -  Enter your pet (5k fee)',
      '.petarena  -  Watch war    |    .petfight  -  Quick fight',
      'ARENA CLOSES IN 10 MINUTES. NO MERCY.',
    ];
    let y=210;
    for(const l of lines){ ctx.fillText(l, W/2, y); y+=32; }
    return cv.toBuffer('image/png');
  } catch(e){ console.error('[CARD] petArenaTrailer', e.message); return null; }
}

async function kissCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Luxury gradient background: rose gold -> deep pink -> berry -> midnight ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#FFF0F5'); bg.addColorStop(0.2, '#FFE4E1'); bg.addColorStop(0.45, '#FF69B4'); bg.addColorStop(0.7, '#8B008B'); bg.addColorStop(1, '#2A1B4D');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Floating hearts & roses (bokeh) ──
    const syms = ['💕', '💖', '💗', '💓', '💘', '🌹', '💐', '✨'];
    ctx.font = '28px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 26; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.16 + (i % 5) * 0.11;
      ctx.fillStyle = ['#FFB6C1', '#FF69B4', '#FF1493', '#C71585', '#FFD700'][i % 5];
      ctx.fillText(syms[i % syms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // ── Soft glow orbs ──
    for (let i = 0; i < 6; i++) {
      const ox = (i * 173) % W, oy = (i * 131) % H, or = 100 + (i % 3) * 65;
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
      g.addColorStop(0, 'rgba(255, 105, 180, 0.18)'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, or, 0, Math.PI * 2); ctx.fill();
    }

    // ── Corner accents ──
    cornerAccents(ctx, 8, 8, W - 16, H - 16, 20, '#FFD700');

    // ── HEADER ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#FF1493'; ctx.shadowBlur = 28;
    ctx.font = 'bold 74px Georgia';
    ctx.fillStyle = '#FFF8DC';
    ctx.fillText('💋 KISSED!', W / 2, 84);
    ctx.shadowBlur = 0;

    // Decorative gold accent bar under header
    accentBar(ctx, 200, 122, W - 400, '#FFD700', '#FF69B4');

    // ── Fetch real Facebook photos ──
    const leftBuf = o.leftUid && o.api ? await profile.picture(o.leftUid, o.api) : null;
    const rightBuf = o.rightUid && o.api ? await profile.picture(o.rightUid, o.api) : null;

    const leftX = 250, rightX = 750, ay = 310, ar = 120;

    // ── Left avatar with glowing pink-gold ring ──
    ctx.save(); ctx.shadowColor = '#FF1493'; ctx.shadowBlur = 32;
    ctx.beginPath(); ctx.arc(leftX, ay, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#FFD700'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, ay, ar, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      try {
        const img = await loadImage(leftBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, leftX - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#1a102e'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#1a102e'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#1a102e'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(leftX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#FF69B4'; ctx.stroke();

    // ── Right avatar with glowing pink-gold ring ──
    ctx.save(); ctx.shadowColor = '#FF1493'; ctx.shadowBlur = 32;
    ctx.beginPath(); ctx.arc(rightX, ay, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#FFD700'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, ay, ar, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      try {
        const img = await loadImage(rightBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, rightX - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#1a102e'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#1a102e'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#1a102e'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(rightX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#FF69B4'; ctx.stroke();

    // ── CENTER: Big glossy lips + floating heart ──
    const cx = W / 2, cy = ay;
    ctx.font = '52px serif'; ctx.fillStyle = '#FF1493';
    ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 16;
    ctx.fillText('💘', cx, cy - 100);
    ctx.shadowBlur = 0;

    ctx.save();
    ctx.shadowColor = '#B71C1C'; ctx.shadowBlur = 36;
    ctx.beginPath();
    ctx.ellipse(cx, cy - 8, 90, 56, 0, Math.PI, 2 * Math.PI);
    ctx.ellipse(cx, cy - 8, 90, 56, 0, 0, Math.PI);
    ctx.ellipse(cx, cy + 16, 102, 46, 0, 0, Math.PI);
    ctx.ellipse(cx, cy + 16, 102, 46, Math.PI, 0, 2 * Math.PI);
    ctx.closePath();
    const lipsGrad = ctx.createRadialGradient(cx, cy + 6, 20, cx, cy + 6, 160);
    lipsGrad.addColorStop(0, '#FF1744'); lipsGrad.addColorStop(0.45, '#E91E63'); lipsGrad.addColorStop(0.8, '#C2185B'); lipsGrad.addColorStop(1, '#8B0000');
    ctx.fillStyle = lipsGrad; ctx.fill();
    ctx.restore();

    // Kiss marks floating around center
    ctx.font = '24px serif'; ctx.fillStyle = '#FFB6C1';
    for (let i = 0; i < 12; i++) {
      const kx = cx + Math.cos(i * 0.52) * 155, ky = cy + Math.sin(i * 0.52) * 155;
      ctx.globalAlpha = 0.75 + (i % 3) * 0.1;
      ctx.fillText('💋', kx, ky);
    }
    ctx.globalAlpha = 1;

    // ── LOVE METER (glass panel) ──
    const lovePercent = (o.lovePercent != null) ? Number(o.lovePercent) : (Math.floor(Math.random() * 81) + 20); // 20-100
    glassPanel(ctx, 200, 430, W - 400, 72, 20, {
      fill: 'rgba(255, 255, 255, 0.08)',
      stroke: 'rgba(255, 255, 255, 0.14)',
    });
    const barX = 240, barY = 452, barW = W - 480, barH = 28;
    ctx.strokeStyle = '#FFD700'; ctx.lineWidth = 3;
    ctx.strokeRect(barX, barY, barW, barH);
    ctx.fillStyle = 'rgba(255, 105, 180, 0.28)';
    ctx.fillRect(barX, barY, barW, barH);
    const fillW = Math.max(0, (lovePercent / 100) * barW);
    const fillGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
    fillGrad.addColorStop(0, '#FF1493'); fillGrad.addColorStop(0.5, '#FF69B4'); fillGrad.addColorStop(1, '#C71585');
    ctx.fillStyle = fillGrad;
    ctx.fillRect(barX, barY, fillW, barH);
    ctx.font = 'bold 17px sans-serif'; ctx.fillStyle = '#FFF8DC'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 4;
    ctx.fillText(`LOVE METER  ${lovePercent}%`, W / 2, barY + barH / 2);
    ctx.shadowBlur = 0;

    // ── NAMES (glass panel) ──
    const leftName = o.leftName || 'Someone';
    const rightName = o.rightName || 'Someone';
    glassPanel(ctx, 120, ay + ar + 18, W - 240, 52, 14, {
      fill: 'rgba(255, 255, 255, 0.06)',
      stroke: 'rgba(255, 255, 255, 0.10)',
    });
    ctx.font = 'bold 34px sans-serif'; ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center';
    ctx.fillText(`💖 ${leftName}`, leftX, ay + ar + 50);
    ctx.fillText(`${rightName} 💖`, rightX, ay + ar + 50);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 21px Georgia'; ctx.fillStyle = '#FFE4E1';
    ctx.fillText(`${leftName} + ${rightName}`, W / 2, ay + ar + 82);

    // ── FOOTER ──
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#FFD700'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 3;
    ctx.fillText(`💌 Messenger Love Sync • ${lovePercent}% Match • Made with ❤️`, W / 2, fy + 14);
    ctx.shadowBlur = 0;

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] kissCard failed: ${err.message}`);
    return null;
  }
}


/**
 * Warm hug card. 800x500, cozy anime style. No emoji in fillText.
 */
async function hugCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#ffd9b3'); bg.addColorStop(0.5,'#ffc4d6'); bg.addColorStop(1,'#ffb3a7');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // bokeh warm
    for(let i=0;i<16;i++){const x=(i*131)%W,y=(i*83)%H,r=30+(i%4)*18;const g=ctx.createRadialGradient(x,y,0,x,y,r);const c=['#ffffff','#ffd9b3','#ffc4d6','#ffe0a3'];g.addColorStop(0,c[i%c.length]+'55');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // warm rays
    ctx.save(); ctx.translate(W/2,H/2);
    for(let i=0;i<8;i++){const a=i*Math.PI/4;ctx.rotate(a);ctx.fillStyle='rgba(255,220,180,0.12)';ctx.fillRect(-3,-200,6,160);ctx.rotate(-a);}ctx.restore();
    const syms=['•','♡','★'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<28;i++){ctx.globalAlpha=0.4+(i%5)*0.1;ctx.fillText(syms[i%syms.length],(i*97)%780+10,(i*61)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#ff8c42'; ctx.shadowBlur=18;
    ctx.font='italic bold 46px serif'; ctx.fillStyle='#ff6b35';
    ctx.fillText('BIG HUG!', W/2, 58);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,88,660,88);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ff8c42');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ff8c42');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,88);ctx.lineTo(660,88);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ff6b35'; ctx.fillText('• ──  ── •', W/2, 100);
    // avatars leaning in
    const cy=270, r=85, leftX=240, rightX=560;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    for(const [x,buf] of [[leftX,leftBuf],[rightX,rightBuf]]){
      ctx.save(); ctx.shadowColor='#ff8c42'; ctx.shadowBlur=26;
      ctx.beginPath(); ctx.arc(x,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#ff8c42'; ctx.stroke(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(x,cy,r,0,Math.PI*2); ctx.clip();
      if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(170/img.width,170/img.height);ctx.drawImage(img,x-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,170,170);}}
      else {ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,170,170);}
      ctx.restore();
    }
    // center hug heart
    const hx=W/2, hy=cy;
    const hg=ctx.createRadialGradient(hx,hy,0,hx,hy,90); hg.addColorStop(0,'rgba(255,120,80,0.55)'); hg.addColorStop(1,'transparent');
    ctx.fillStyle=hg; ctx.beginPath(); ctx.arc(hx,hy,90,0,Math.PI*2); ctx.fill();
    ctx.font='bold 44px sans-serif'; ctx.fillStyle='#ff6b35'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='#ff6b35'; ctx.shadowBlur=20;
    ctx.fillText('HUG!', hx, hy);
    ctx.shadowBlur=0;
    ctx.font='28px serif'; ctx.fillStyle='#fff';
    ctx.fillText('♡', hx-95, hy-55); ctx.fillText('♡', hx+95, hy-60); ctx.fillText('♡', hx-75, hy+55); ctx.fillText('♡', hx+80, hy+60);
    // names
    ctx.font='bold 24px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.5)'; ctx.shadowBlur=6;
    ctx.fillText(o.leftName||'Alex', leftX, cy+r+34);
    ctx.fillText(o.rightName||'Emma', rightX, cy+r+34);
    ctx.shadowBlur=0;
    ctx.font='bold 20px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText((o.leftName||'Alex')+' hugged '+(o.rightName||'Emma')+'!', W/2, cy+r+62);
    // footer
    const fy=H-50;
    const fdg=ctx.createLinearGradient(120,fy-20,680,fy-20);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ff8c42');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-20);ctx.lineTo(680,fy-20);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#7c3aed';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#ff6b35';
    ctx.fillText('• ──  ── •', W/2, fy+20);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] hugCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Funny gaming kill card. 800x500, cartoon game style. No emoji in fillText.
 */
async function killCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#1a0a2e'); bg.addColorStop(0.5,'#0f0a1f'); bg.addColorStop(1,'#000000');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // neon grid
    ctx.strokeStyle='rgba(255,0,100,0.12)'; ctx.lineWidth=1;
    for(let x=0;x<W;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke();}
    for(let y=0;y<H;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();}
    // bokeh
    for(let i=0;i<14;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(255,0,100,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms=['•','★','X'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#ff0066'; ctx.shadowBlur=20;
    ctx.font='bold 52px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText('K.O.!', W/2, 56);
    ctx.shadowBlur=0;
    ctx.font='22px serif'; ctx.fillStyle='#fff';
    ctx.fillText('•', W/2-180, 52); ctx.fillText('•', W/2+180, 52);
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ff0066');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ff0066');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ff0066'; ctx.fillText('• ──  ── •', W/2, 104);
    // avatars
    const cy=270, r=85, leftX=220, rightX=580;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    // left winner - cool (green ring)
    ctx.save(); ctx.shadowColor='#00ff88'; ctx.shadowBlur=26;
    ctx.beginPath(); ctx.arc(leftX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#00ff88'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX,cy,r,0,Math.PI*2); ctx.clip();
    if(leftBuf){const img=await loadImage(leftBuf); if(img){const sc=Math.max(170/img.width,170/img.height);ctx.drawImage(img,leftX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(leftX-r,cy-r,170,170);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(leftX-r,cy-r,170,170);}
    ctx.restore();
    // sunglasses overlay
    ctx.fillStyle='rgba(0,0,0,0.7)'; ctx.fillRect(leftX-40,cy-15,80,22);
    ctx.fillStyle='#00ff88'; ctx.font='bold 14px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText('COOL', leftX, cy-4);
    // right loser - dizzy (red ring)
    ctx.save(); ctx.shadowColor='#ff0066'; ctx.shadowBlur=26;
    ctx.beginPath(); ctx.arc(rightX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#ff0066'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX,cy,r,0,Math.PI*2); ctx.clip();
    if(rightBuf){const img=await loadImage(rightBuf); if(img){const sc=Math.max(170/img.width,170/img.height);ctx.drawImage(img,rightX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(rightX-r,cy-r,170,170);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(rightX-r,cy-r,170,170);}
    ctx.restore();
    // dizzy X eyes
    ctx.strokeStyle='#fff'; ctx.lineWidth=4;
    ctx.beginPath(); ctx.moveTo(rightX-25,cy-20); ctx.lineTo(rightX-5,cy); ctx.moveTo(rightX-5,cy-20); ctx.lineTo(rightX-25,cy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(rightX+5,cy-20); ctx.lineTo(rightX+25,cy); ctx.moveTo(rightX+25,cy-20); ctx.lineTo(rightX+5,cy); ctx.stroke();
    // center comic text
    const hx=W/2, hy=cy;
    const eg=ctx.createRadialGradient(hx,hy,0,hx,hy,100); eg.addColorStop(0,'rgba(255,0,100,0.5)'); eg.addColorStop(1,'transparent');
    ctx.fillStyle=eg; ctx.beginPath(); ctx.arc(hx,hy,100,0,Math.PI*2); ctx.fill();
    ctx.font='bold 52px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.lineWidth=6; ctx.strokeStyle='#ff0000'; ctx.fillStyle='#ffff00';
    ctx.strokeText('BANG!', hx, hy-18); ctx.fillText('BANG!', hx, hy-18);
    ctx.font='bold 34px sans-serif'; ctx.strokeStyle='#ff0000'; ctx.fillStyle='#fff';
    ctx.strokeText('POW!', hx, hy+22); ctx.fillText('POW!', hx, hy+22);
    // motion lines
    ctx.strokeStyle='rgba(255,255,255,0.4)'; ctx.lineWidth=2;
    for(let i=0;i<5;i++){ctx.beginPath();ctx.moveTo(rightX-100, cy-20+i*10);ctx.lineTo(rightX-60,cy-20+i*10);ctx.stroke();}
    // names
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText((o.leftName||'Alex')+' killed '+(o.rightName||'Emma')+'!', W/2, cy+r+40);
    ctx.shadowBlur=0;
    // footer
    const fy=H-50;
    const fdg=ctx.createLinearGradient(120,fy-20,680,fy-20);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ff0066');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-20);ctx.lineTo(680,fy-20);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#c084fc';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#ff0066';
    ctx.fillText('• ──  ── •', W/2, fy+20);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] killCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Funny savage roast card. 800x500, comedy roast battle style. No emoji in fillText.
 */
async function roastCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#ff3300'); bg.addColorStop(0.5,'#cc1100'); bg.addColorStop(1,'#1a0000');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // fire particles
    for(let i=0;i<20;i++){const x=(i*137)%W,y=(i*89)%H,r=20+(i%5)*12;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(255,180,0,0.35)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // smoke
    for(let i=0;i<8;i++){const x=(i*211)%W,y=(i*67)%H,r=40+(i%3)*20;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(80,80,80,0.25)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms=['•','★','X'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<24;i++){ctx.globalAlpha=0.35+(i%4)*0.1;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#ff0000'; ctx.shadowBlur=20;
    ctx.font='bold 52px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText('ROASTED!', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ff6600');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ff6600');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ff6600'; ctx.fillText('• ──  ── •', W/2, 104);
    // avatar center with burning ring
    const cx=W/2, cy=250, r=90;
    ctx.save(); ctx.shadowColor='#ff6600'; ctx.shadowBlur=30;
    ctx.beginPath(); ctx.arc(cx,cy,r+8,0,Math.PI*2); ctx.lineWidth=10; ctx.strokeStyle='#ff6600'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.clip();
    const buf = o.pic ? await thumbBuffer(o.pic) : null;
    if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(180/img.width,180/img.height);ctx.drawImage(img,cx-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}
    ctx.restore();
    // burn toast
    ctx.font='32px serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText('!', cx+r-10, cy-r+10);
    // BURN! text
    ctx.font='bold 56px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.lineWidth=6; ctx.strokeStyle='#ff0000'; ctx.fillStyle='#ffff00';
    ctx.strokeText('BURN!', W/2, cy+r+30); ctx.fillText('BURN!', W/2, cy+r+30);
    // roast line
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.7)'; ctx.shadowBlur=6;
    const roast = o.roast || 'Bro thinks he is the main character.';
    ctx.fillText(roast, W/2, cy+r+62);
    ctx.shadowBlur=0;
    ctx.font='bold 20px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText((o.name||'Alex')+' got roasted!', W/2, cy+r+88);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ff6600');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#ffcc00';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#ff6600';
    ctx.fillText('• ──  ── •', W/2, fy+18);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] roastCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Ship / love match card. 800x500, romantic. No emoji in fillText.
 */
async function shipCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#ffc4e0'); bg.addColorStop(0.5,'#e8d5f5'); bg.addColorStop(1,'#c9a7ff');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    for(let i=0;i<16;i++){const x=(i*131)%W,y=(i*83)%H,r=30+(i%4)*18;const g=ctx.createRadialGradient(x,y,0,x,y,r);const c=['#ffffff','#ff9ecf','#ffd6a5','#c9a7ff'];g.addColorStop(0,c[i%c.length]+'55');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms=['•','♡','★'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<30;i++){ctx.globalAlpha=0.4+(i%5)*0.1;ctx.fillText(syms[i%syms.length],(i*97)%780+10,(i*61)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#ff2d87'; ctx.shadowBlur=18;
    ctx.font='italic bold 46px serif'; ctx.fillStyle='#ff2d87';
    ctx.fillText('SHIP!', W/2, 58);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,88,660,88);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ff69b4');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ff69b4');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,88);ctx.lineTo(660,88);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ff2d87'; ctx.fillText('• ──  ── •', W/2, 100);
    // avatars
    const cy=260, r=80, leftX=210, rightX=590;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    for(const [x,buf,color] of [[leftX,leftBuf,'#ff69b4'],[rightX,rightBuf,'#ff69b4']]){
      ctx.save(); ctx.shadowColor=color; ctx.shadowBlur=24;
      ctx.beginPath(); ctx.arc(x,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle=color; ctx.stroke(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(x,cy,r,0,Math.PI*2); ctx.clip();
      if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(160/img.width,160/img.height);ctx.drawImage(img,x-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,160,160);}}
      else {ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,160,160);}
      ctx.restore();
    }
    // center heart with percentage
    const hx=W/2, hy=cy;
    const hg=ctx.createRadialGradient(hx,hy,0,hx,hy,80); hg.addColorStop(0,'rgba(255,60,90,0.55)'); hg.addColorStop(1,'transparent');
    ctx.fillStyle=hg; ctx.beginPath(); ctx.arc(hx,hy,80,0,Math.PI*2); ctx.fill();
    // heart shape
    ctx.save(); ctx.shadowColor='#ff1744'; ctx.shadowBlur=24; ctx.fillStyle='#ff1744';
    ctx.beginPath();
    const s=1.0;
    ctx.moveTo(hx, hy+28*s);
    ctx.bezierCurveTo(hx-50*s, hy-10*s, hx-65*s, hy-50*s, hx, hy-22*s);
    ctx.bezierCurveTo(hx+65*s, hy-50*s, hx+50*s, hy-10*s, hx, hy+28*s);
    ctx.fill(); ctx.restore();
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.4)'; ctx.shadowBlur=4;
    ctx.fillText((o.match||95)+'%', hx, hy-4);
    ctx.font='bold 11px sans-serif'; ctx.fillText('MATCH', hx, hy+14); ctx.shadowBlur=0;
    // cupid arrow
    ctx.strokeStyle='#ffd700'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(hx-100, hy+10); ctx.lineTo(hx+100, hy-10); ctx.stroke();
    ctx.fillStyle='#ffd700'; ctx.font='18px serif'; ctx.fillText('♡', hx+100, hy-14);
    // floating hearts
    ctx.font='20px serif'; ctx.fillStyle='#fff';
    ctx.fillText('♡', hx-120, hy-60); ctx.fillText('♡', hx+120, hy-65); ctx.fillText('♡', hx-100, hy+60); ctx.fillText('♡', hx+105, hy+65);
    // names
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.5)'; ctx.shadowBlur=6;
    ctx.fillText(o.leftName||'Alex', leftX, cy+r+30);
    ctx.fillText(o.rightName||'Emma', rightX, cy+r+30);
    ctx.shadowBlur=0;
    ctx.font='bold 18px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText((o.leftName||'Alex')+'  '+ (o.rightName||'Emma')+' - Perfect Match!', W/2, cy+r+56);
    // love bar
    const barX=200, barY=cy+r+78, barW=400, barH=10;
    ctx.fillStyle='rgba(255,255,255,0.2)'; ctx.fillRect(barX,barY,barW,barH);
    const pct=Math.min(1,(o.match||95)/100);
    const grad=ctx.createLinearGradient(barX,barY,barX+barW*pct,barY);
    grad.addColorStop(0,'#ff69b4'); grad.addColorStop(1,'#ff1744');
    ctx.fillStyle=grad; ctx.fillRect(barX,barY,barW*pct,barH);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ff69b4');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#7c3aed';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#ff2d87';
    ctx.fillText('• ──  ── •', W/2, fy+18);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] shipCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Wedding marry card. 800x500, luxury wedding style. No emoji in fillText.
 */
/**
 * Marry card. 1000x600, wedding celebration aesthetic.
 * Soft white/gold/rose gradient, 💍 wedding rings, 💐 bouquet, 👰🤵 emojis.
 * Left/right real Facebook avatars from thumbBuffer(o.leftPic / o.rightPic).
 */
async function marryCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Soft wedding gradient: ivory -> blush -> rose gold
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#FFFDF5'); bg.addColorStop(0.35, '#FFE4E1'); bg.addColorStop(0.7, '#FFD1DC'); bg.addColorStop(1, '#E6E6FA');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Bokeh love orbs
    const loveSyms = ['💍', '💐', '✨', '🌹', '💕'];
    ctx.font = '26px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 26; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.18 + (i % 4) * 0.12;
      ctx.fillStyle = ['#FFD700', '#FF69B4', '#FFB6C1', '#C71585', '#FFD700'][i % 5];
      ctx.fillText(loveSyms[i % loveSyms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#C71585'; ctx.shadowBlur = 26;
    ctx.font = 'bold 56px Georgia';
    ctx.fillStyle = '#FFF8DC';
    ctx.fillText('💒 JUST MARRIED! 💒', W / 2, 74);
    ctx.shadowBlur = 0;

    if (o.date) {
      ctx.font = '22px sans-serif'; ctx.fillStyle = '#C71585';
      ctx.fillText(o.date, W / 2, 110);
    }

    // Decorative gold line under header
    const hg = ctx.createLinearGradient(200, 136, 800, 136);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#FFD700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 138); ctx.lineTo(800, 138); ctx.stroke();

    // ========== AVATARS: real Facebook pictures ==========
    const cy = 320, ar = 110;
    const leftX = 280, rightX = 720;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left avatar with glowing gold ring
    ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 34;
    ctx.beginPath(); ctx.arc(leftX, cy, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#FFD700'; ctx.stroke(); ctx.restore();
    // Inner rose ring accent
    ctx.save(); ctx.shadowColor = '#FF69B4'; ctx.shadowBlur = 22;
    ctx.beginPath(); ctx.arc(leftX, cy, ar + 4, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#FFB6C1'; ctx.stroke(); ctx.restore();

    ctx.save(); ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      try {
        const img = await loadImage(leftBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, leftX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#FFD700'; ctx.stroke();

    // Right avatar with glowing gold ring
    ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 34;
    ctx.beginPath(); ctx.arc(rightX, cy, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#FFD700'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.shadowColor = '#FF69B4'; ctx.shadowBlur = 22;
    ctx.beginPath(); ctx.arc(rightX, cy, ar + 4, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#FFB6C1'; ctx.stroke(); ctx.restore();

    ctx.save(); ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      try {
        const img = await loadImage(rightBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, rightX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#FFD700'; ctx.stroke();

    // Wedding rings between avatars
    ctx.font = '48px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#FFD700';
    ctx.shadowColor = '#C71585'; ctx.shadowBlur = 14;
    ctx.fillText('💍', W / 2, cy + 10);
    ctx.shadowBlur = 0;

    // Bouquet above center
    ctx.font = '44px serif'; ctx.fillStyle = '#FF69B4';
    ctx.fillText('💐', W / 2, cy - ar - 36);

    // ========== NAMES ==========
    const leftName = o.leftName || 'Bride';
    const rightName = o.rightName || 'Groom';
    ctx.font = 'bold 38px sans-serif'; ctx.fillStyle = '#FFF8DC';
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(leftName + ' 💖 ' + rightName, W / 2, cy + ar + 52);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 24px serif'; ctx.fillStyle = '#FFB6C1';
    ctx.fillText(leftName + ' & ' + rightName + ' — Just Married!', W / 2, cy + ar + 88);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#FFD700'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.fillText(`💌 iKON BOT Wedding • Made with 💍 by iKON BOT`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] marryCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Divorce card. 1000x600, emotional breakup aesthetic.
 * Dark indigo/gray/teal gradient, 💔 broken heart, 😢 tears, 📜 divorce papers, 🕊️ dove.
 * Left/right real Facebook avatars from thumbBuffer(o.leftPic / o.rightPic), drifting apart.
 */
async function divorceCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Dark breakup gradient: deep indigo -> slate -> charcoal -> midnight
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0F172A'); bg.addColorStop(0.3, '#1E293B'); bg.addColorStop(0.7, '#334155'); bg.addColorStop(1, '#020617');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Falling rain drops
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'; ctx.lineWidth = 1.5;
    for (let i = 0; i < 40; i++) {
      const x = (i * 47) % W, y = (i * 31) % H;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 2, y + 12); ctx.stroke();
    }

    // Dim glow orbs
    for (let i = 0; i < 12; i++) {
      const x = (i * 149) % W, y = (i * 97) % H, r = 35 + (i % 4) * 18;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(148, 163, 184, 0.14)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#CBD5E1'; ctx.shadowBlur = 18;
    ctx.font = 'bold 52px Georgia';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText('💔 IT\'S OVER 💔', W / 2, 72);
    ctx.shadowBlur = 0;

    // Decorative silver line under header
    const hg = ctx.createLinearGradient(200, 108, 800, 108);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#CBD5E1'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 110); ctx.lineTo(800, 110); ctx.stroke();

    // ========== AVATARS: real Facebook pictures, drifting apart ==========
    const cy = 320, ar = 100;
    const leftX = 260, rightX = 740;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left avatar with dim silver ring
    ctx.save(); ctx.shadowColor = '#94A3B8'; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(leftX, cy, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#CBD5E1'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      try {
        const img = await loadImage(leftBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.globalAlpha = 0.88;
          ctx.drawImage(img, leftX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
          ctx.globalAlpha = 1;
        } else { ctx.fillStyle = '#1E293B'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#1E293B'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#1E293B'; ctx.fillRect(leftX - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#94A3B8'; ctx.stroke();

    // Right avatar with dim silver ring
    ctx.save(); ctx.shadowColor = '#94A3B8'; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(rightX, cy, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#CBD5E1'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      try {
        const img = await loadImage(rightBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.globalAlpha = 0.88;
          ctx.drawImage(img, rightX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
          ctx.globalAlpha = 1;
        } else { ctx.fillStyle = '#1E293B'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#1E293B'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#1E293B'; ctx.fillRect(rightX - ar, cy - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#94A3B8'; ctx.stroke();

    // Broken heart between avatars (two halves, separated)
    ctx.save();
    ctx.fillStyle = '#EF4444'; ctx.globalAlpha = 0.95;
    // left half
    ctx.beginPath();
    ctx.moveTo(W / 2 - 6, cy + 24);
    ctx.bezierCurveTo(W / 2 - 58, cy - 10, W / 2 - 76, cy - 52, W / 2 - 6, cy - 24);
    ctx.lineTo(W / 2 - 6, cy + 24);
    ctx.fill();
    // right half
    ctx.beginPath();
    ctx.moveTo(W / 2 + 6, cy + 24);
    ctx.bezierCurveTo(W / 2 + 58, cy - 10, W / 2 + 76, cy - 52, W / 2 + 6, cy - 24);
    ctx.lineTo(W / 2 + 6, cy + 24);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.restore();

    // Dove between avatars
    ctx.font = '40px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#F1F5F9';
    ctx.shadowColor = '#64748B'; ctx.shadowBlur = 10;
    ctx.fillText('𕕀', W / 2, cy - ar - 28);
    ctx.shadowBlur = 0;

    // Tears falling below each avatar
    ctx.fillStyle = '#BFDBFE';
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.arc(leftX + (i * 16), cy + ar + 6 + i * 4, 4, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.arc(rightX - (i * 16), cy + ar + 6 + i * 4, 4, 0, Math.PI * 2); ctx.fill();
    }

    // Divorce papers
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.beginPath(); ctx.roundRect(W / 2 - 70, cy + 40, 140, 26, 8); ctx.fill();
    ctx.font = '14px sans-serif'; ctx.fillStyle = '#CBD5E1'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('divorce decree', W / 2, cy + 53);

    // ========== NAMES ==========
    const leftName = o.leftName || 'Ex';
    const rightName = o.rightName || 'Ex';
    ctx.font = 'bold 36px sans-serif'; ctx.fillStyle = '#F8FAFC';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(leftName + '  ❌  ' + rightName, W / 2, cy + ar + 56);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 22px serif'; ctx.fillStyle = '#CBD5E1';
    ctx.fillText(leftName + ' & ' + rightName + ' — It is Over', W / 2, cy + ar + 90);

    if (o.reason) {
      ctx.font = '16px sans-serif'; ctx.fillStyle = '#94A3B8';
      ctx.fillText(o.reason, W / 2, cy + ar + 116);
    }

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#94A3B8'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.fillText(`💌 iKON BOT Divorce • Made with 💔 by iKON BOT`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] divorceCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Cool rizz/aura card. 800x500, swag style. No emoji in fillText.
 * Simplified version based on flexCard pattern.
 */
async function rizzCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#1a0a2e'); bg.addColorStop(0.5,'#0f0a1f'); bg.addColorStop(1,'#000000');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // simple glow particles
    for(let i=0;i<18;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(180,0,255,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // rizz particles
    ctx.font='20px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<20;i++){ctx.globalAlpha=0.5;ctx.fillText('*',(i*73)%880+10,(i*41)%580+10);}ctx.globalAlpha=1;
    const syms=['•','★','X'];
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#b400ff'; ctx.shadowBlur=20;
    ctx.font='bold 48px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText('RIZZ CHECK!', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#b400ff');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#b400ff');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#b400ff'; ctx.fillText('• ──  ── •', W/2, 104);
    // avatar center
    const cx=W/2, cy=250, r=90;
    const ag=ctx.createRadialGradient(cx,cy,0,cx,cy,r*1.8); ag.addColorStop(0,'rgba(180,0,255,0.4)'); ag.addColorStop(1,'transparent');
    ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(cx,cy,r*1.8,0,Math.PI*2); ctx.fill();
    ctx.save(); ctx.shadowColor='#b400ff'; ctx.shadowBlur=30;
    ctx.beginPath(); ctx.arc(cx,cy,r+8,0,Math.PI*2); ctx.lineWidth=10; ctx.strokeStyle='#b400ff'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.clip();
    const buf = o.pic ? await thumbBuffer(o.pic) : null;
    if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(180/img.width,180/img.height);ctx.drawImage(img,cx-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}
    ctx.restore();
    // rizz level text
    ctx.font='bold 28px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='#b400ff'; ctx.shadowBlur=14;
    ctx.fillText('RIZZ LEVEL: '+(o.rizz||0)+'%', W/2, cy+r+30);
    ctx.shadowBlur=0;
    // aura bar
    const barX=250, barY=cy+r+52, barW=300, barH=12;
    ctx.fillStyle='rgba(255,255,255,0.15)'; ctx.fillRect(barX,barY,barW,barH);
    const pct=Math.min(1,(o.rizz||0)/100);
    const grad=ctx.createLinearGradient(barX,barY,barX+barW*pct,barY);
    grad.addColorStop(0,'#b400ff'); grad.addColorStop(1,'#ff00ff');
    ctx.fillStyle=grad; ctx.fillRect(barX,barY,barW*pct,barH);
    ctx.strokeStyle='rgba(180,0,255,0.5)'; ctx.lineWidth=1; ctx.strokeRect(barX,barY,barW,barH);
    // text
    ctx.font='bold 20px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    const verdict = (o.rizz||0) > 80 ? 'CERTIFIED RIZZ' : (o.rizz||0) > 55 ? 'HAS SOME RIZZ' : (o.rizz||0) > 30 ? 'TRYING' : 'NO RIZZ DETECTED';
    ctx.fillText((o.name||'Alex')+' - '+verdict, W/2, cy+r+80);
    ctx.shadowBlur=0;
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#b400ff');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#c084fc';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#b400ff';
    ctx.fillText('• ──  ── •', W/2, fy+18);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] rizzCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Luxury flex card. 800x500, rich boss style. No emoji in fillText.
 */
async function flexCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 800, H = 500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    const bg = ctx.createLinearGradient(0,0,W,H);
    bg.addColorStop(0,'#0a0a0a'); bg.addColorStop(0.5,'#1a1400'); bg.addColorStop(1,'#2a1f00');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    for(let i=0;i<18;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(255,215,0,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // money particles
    ctx.font='20px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<20;i++){ctx.globalAlpha=0.5;ctx.fillText('$',(i*73)%880+10,(i*41)%580+10);}ctx.globalAlpha=1;
    const syms=['•','★','O'];
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#ffd700'; ctx.shadowBlur=20;
    ctx.font='bold 50px sans-serif'; ctx.fillStyle='#ffd700';
    ctx.fillText('FLEX!', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ffd700');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ffd700');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='16px serif'; ctx.fillStyle='#ffd700'; ctx.fillText('• ──  ── •', W/2, 104);
    // avatar center
    const cx=W/2, cy=250, r=90;
    const ag=ctx.createRadialGradient(cx,cy,0,cx,cy,r*1.8); ag.addColorStop(0,'rgba(255,215,0,0.4)'); ag.addColorStop(1,'transparent');
    ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(cx,cy,r*1.8,0,Math.PI*2); ctx.fill();
    ctx.save(); ctx.shadowColor='#ffd700'; ctx.shadowBlur=30;
    ctx.beginPath(); ctx.arc(cx,cy,r+8,0,Math.PI*2); ctx.lineWidth=10; ctx.strokeStyle='#ffd700'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.clip();
    const buf = o.pic ? await thumbBuffer(o.pic) : null;
    if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(180/img.width,180/img.height);ctx.drawImage(img,cx-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a0a';ctx.fillRect(cx-r,cy-r,180,180);}}
    else {ctx.fillStyle='#1a1a0a';ctx.fillRect(cx-r,cy-r,180,180);}
    ctx.restore();
    // crown
    ctx.font='40px serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText('!', cx, cy-r-26);
    // gold chains
    ctx.strokeStyle='#ffd700'; ctx.lineWidth=4;
    ctx.beginPath(); ctx.arc(cx,cy+r-10,40,0,Math.PI); ctx.stroke();
    ctx.font='24px serif'; ctx.fillStyle='#ffd700'; ctx.fillText('$', cx-50, cy+r+5); ctx.fillText('$', cx+50, cy+r+5);
    // text
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText((o.name||'Alex')+' is flexing '+(o.cash||'0')+' K-Cash!', W/2, cy+r+34);
    ctx.shadowBlur=0;
    ctx.font='16px sans-serif'; ctx.fillStyle='#ffd700';
    ctx.fillText(o.rank||'Legend', W/2, cy+r+58);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ffd700');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='italic 16px serif'; ctx.fillStyle='#ffd700';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Made with love by iKON BOT', W/2, fy); ctx.shadowBlur=0;
    ctx.font='16px serif'; ctx.fillStyle='#ffd700';
    ctx.fillText('• ──  ── •', W/2, fy+18);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] flexCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Bank vault card. 800x500, bank secure style. No emoji in fillText.
 */
/**
 * Bank vault card. 1000x600, Messenger safe with 60px margins.
 * Avatar left (x=180, y=300, r=90) with cyan/gold ring.
 * Right side text: Name, UID, Wallet, Vault, Net Worth, Tier, Level, Interest/Day, Joined.
 * Uses global.access_token for Facebook avatar URL.
 */
/**
 * Bank vault card. 1000x600, secure bank aesthetic.
 * Dark slate/emerald gradient, grid pattern, left avatar with emerald/gold rings,
 * right side modern money panels with green/gold accents.
 * Real Facebook avatar via o.pic (pre-fetched by caller) or profile.picture(uid, api).
 */
async function bankCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1520;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Background: luxury gold → deep emerald vault gradient ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0f172a'); bg.addColorStop(0.25, '#1e293b'); bg.addColorStop(0.6, '#064e3b'); bg.addColorStop(1, '#020617');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Neon vault particle orbs
    for (let i = 0; i < 40; i++) {
      const x = (i * 149) % W, y = (i * 97) % H, r = 25 + (i % 5) * 22;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(16, 185, 129, 0.10)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ── Corner frame accents ──
    cornerAccents(ctx, 16, 16, W - 32, H - 32, 24, '#10b981');

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#10b981'; ctx.shadowBlur = 26;
    ctx.font = 'bold 56px Georgia';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('iKON BANK VAULT', W / 2, 76);
    ctx.shadowBlur = 0;

    ctx.font = '20px sans-serif'; ctx.fillStyle = '#cbd5e1';
    ctx.fillText('💳 Secure Money Card • iKON BOT', W / 2, 114);

    const hg = ctx.createLinearGradient(150, 130, 850, 130);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#22d3ee'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(150, 136); ctx.lineTo(850, 136); ctx.stroke();

    // ── Avatar (left) with real Facebook picture ──
    const ax = 200, ay = 420, ar = 115;

    // Outer emerald glow ring
    ctx.save(); ctx.shadowColor = '#10b981'; ctx.shadowBlur = 36;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 16, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = '#10b981'; ctx.stroke(); ctx.restore();
    // Inner gold ring accent
    ctx.save(); ctx.shadowColor = '#fbbf24'; ctx.shadowBlur = 26;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 8, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#fbbf24'; ctx.stroke(); ctx.restore();

    // Clip circle and draw avatar
    ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.clip();
    let pic = o.pic;
    if (!pic && o.api) {
      try { pic = await profile.picture(o.uid, o.api); } catch { pic = null; }
    }
    let img = null;
    if (pic) {
      try { img = await loadImage(pic); } catch (err) { img = null; }
    }
    if (img) {
      const scale = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
      const w = img.width * scale, h = img.height * scale;
      ctx.drawImage(img, ax - w / 2, ay - h / 2, w, h);
    } else {
      ctx.fillStyle = '#1e1b3a'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
      const initial = String(o.name || o.uid || 'H').charAt(0).toUpperCase();
      ctx.font = 'bold 64px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(initial, ax, ay + 6);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#10b981'; ctx.stroke();

    // Level badge overlapping avatar bottom-right
    const badgeR = 44;
    ctx.save(); ctx.shadowColor = '#10b981'; ctx.shadowBlur = 18;
    ctx.beginPath(); ctx.arc(ax + ar - 14, ay + ar + 14, badgeR, 0, Math.PI * 2); ctx.fillStyle = '#10b981'; ctx.fill(); ctx.restore();
    ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#0f172a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('LVL ' + (o.level || 1), ax + ar - 14, ay + ar + 14);

    // Name under avatar (large, clear)
    ctx.font = 'bold 30px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.fillText(String(o.name || 'Hunter'), ax, ay + ar + 56);
    ctx.shadowBlur = 0;

    // Tier badge under name
    const tier = String(o.tier || 'STREET');
    ctx.font = 'bold 18px sans-serif'; ctx.fillStyle = '#fbbf24'; ctx.textAlign = 'center';
    ctx.fillText('🔑 ' + tier, ax, ay + ar + 86);

    // ── Right side: big money display ──
    const sx = 430, sw = 520;
    let sy = 175;

    // Wallet panel (large, prominent)
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    const pr = 16;
    ctx.beginPath(); ctx.moveTo(sx + pr, sy); ctx.lineTo(sx + sw - pr, sy);
    ctx.quadraticCurveTo(sx + sw, sy, sx + sw, sy + pr);
    ctx.lineTo(sx + sw, sy + 150 - pr);
    ctx.quadraticCurveTo(sx + sw, sy + 150, sx + sw - pr, sy + 150);
    ctx.lineTo(sx + pr, sy + 150);
    ctx.quadraticCurveTo(sx, sy + 150, sx, sy + 150 - pr);
    ctx.lineTo(sx, sy + pr);
    ctx.quadraticCurveTo(sx, sy, sx + pr, sy);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 3; ctx.stroke();
    // Top accent bar
    ctx.fillStyle = '#22d3ee';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy + 6); ctx.lineTo(sx, sy + 6); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#22d3ee'; ctx.textAlign = 'left';
    ctx.fillText('💵 WALLET', sx + 22, sy + 32);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.wallet || '0') + ' K-Cash', sx + 22, sy + 82);
    ctx.font = '15px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left';
    ctx.fillText('Cash in your pocket — spendable anywhere', sx + 22, sy + 114);

    sy += 170;

    // Vault panel (large, prominent)
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.moveTo(sx + pr, sy); ctx.lineTo(sx + sw - pr, sy);
    ctx.quadraticCurveTo(sx + sw, sy, sx + sw, sy + pr);
    ctx.lineTo(sx + sw, sy + 150 - pr);
    ctx.quadraticCurveTo(sx + sw, sy + 150, sx + sw - pr, sy + 150);
    ctx.lineTo(sx + pr, sy + 150);
    ctx.quadraticCurveTo(sx, sy + 150, sx, sy + 150 - pr);
    ctx.lineTo(sx, sy + pr);
    ctx.quadraticCurveTo(sx, sy, sx + pr, sy);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#10b981'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#10b981';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy + 6); ctx.lineTo(sx, sy + 6); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#10b981'; ctx.textAlign = 'left';
    ctx.fillText('🏦 VAULT', sx + 22, sy + 32);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.vault || '0') + ' K-Cash', sx + 22, sy + 82);
    ctx.font = '15px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left';
    ctx.fillText('Safe from robbers — earns 2% daily interest', sx + 22, sy + 114);

    sy += 170;

    // Net worth panel
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.moveTo(sx + pr, sy); ctx.lineTo(sx + sw - pr, sy);
    ctx.quadraticCurveTo(sx + sw, sy, sx + sw, sy + pr);
    ctx.lineTo(sx + sw, sy + 120 - pr);
    ctx.quadraticCurveTo(sx + sw, sy + 120, sx + sw - pr, sy + 120);
    ctx.lineTo(sx + pr, sy + 120);
    ctx.quadraticCurveTo(sx, sy + 120, sx, sy + 120 - pr);
    ctx.lineTo(sx, sy + pr);
    ctx.quadraticCurveTo(sx, sy, sx + pr, sy);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy + 6); ctx.lineTo(sx, sy + 6); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#fbbf24'; ctx.textAlign = 'left';
    ctx.fillText('💎 NET WORTH', sx + 22, sy + 30);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.networth || '0') + ' K-Cash', sx + 22, sy + 80);
    ctx.font = '15px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left';
    ctx.fillText('Wallet + Vault combined', sx + 22, sy + 106);

    sy += 140;

    // ── Secondary stats row (4 mini-panels) ──
    const stats = [
      ['UID', String(o.uid || '—'), '#cbd5e1', '🆔'],
      ['LEVEL', String(o.level || 1), '#10b981', '⭐'],
      ['INTEREST/DAY', String(o.interest || '0') + ' K-Cash', '#22d3ee', '💰'],
      ['JOINED', String(o.joined || '—'), '#cbd5e1', '📅'],
    ];
    const mw = 122, mgap = 16, mx0 = sx;
    stats.forEach(([label, value, col, emoji], i) => {
      const mx = mx0 + i * (mw + mgap);
      ctx.fillStyle = 'rgba(255,255,255,0.04)';
      const mr = 10;
      ctx.beginPath(); ctx.moveTo(mx + mr, sy); ctx.lineTo(mx + mw - mr, sy);
      ctx.quadraticCurveTo(mx + mw, sy, mx + mw, sy + mr);
      ctx.lineTo(mx + mw, sy + 100 - mr);
      ctx.quadraticCurveTo(mx + mw, sy + 100, mx + mw - mr, sy + 100);
      ctx.lineTo(mx + mr, sy + 100);
      ctx.quadraticCurveTo(mx, sy + 100, mx, sy + 100 - mr);
      ctx.lineTo(mx, sy + mr);
      ctx.quadraticCurveTo(mx, sy, mx + mr, sy);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(mx, sy); ctx.lineTo(mx + mw, sy); ctx.lineTo(mx + mw, sy + 4); ctx.lineTo(mx, sy + 4); ctx.closePath(); ctx.fill();

      ctx.font = 'bold 12px sans-serif'; ctx.fillStyle = col; ctx.textAlign = 'center';
      ctx.fillText(emoji + ' ' + label, mx + mw / 2, sy + 28);
      ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center';
      ctx.fillText(value, mx + mw / 2, sy + 60);
    });

    sy += 130;

    // ── Tier description ──
    const tierDesc = {
      'STREET': 'Just starting out. Keep grinding.',
      'ELITE': 'Building serious wealth.',
      'TYCOON': 'Major player in iKON City.',
      'LEGEND': 'City elite — feared and respected.',
    }[tier] || 'Keep grinding.';
    ctx.font = 'italic 16px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'center';
    ctx.fillText('💬 ' + tierDesc, W / 2, sy + 10);

    sy += 60;

    // ── Footer ──
    const fy = H - 44;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#10b981'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '14px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'center';
    ctx.fillText('🔒 iKON BOT Bank Vault • Secure your fortune', W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] bankCard failed: ${err.message}`);
    return null;
  }
}



/**
 * Farm card. 1000x600, bright farm/garden aesthetic.
 * Sunny blue/golden-hour gradient, rolling green hills, farm animals,
 * 🚜 tractor, 🌻 crop emojis, real Facebook farmer avatar.
 * Deliberately bright and nature-themed (vs dark gaming cards).
 */
async function farmCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Bright sunny farm gradient: sky blue -> golden hour -> warm sunset
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#B3E5FC'); bg.addColorStop(0.4, '#FFF9C4'); bg.addColorStop(0.8, '#FFE0B2'); bg.addColorStop(1, '#FFCCBC');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Fluffy clouds
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 6; i++) {
      const cx = (i * 187) % W, cy = 80 + (i % 3) * 40, r = 30 + (i % 4) * 15;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + r, cy - 8, r * 0.9, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx - r * 0.8, cy - 6, r * 0.85, 0, Math.PI * 2); ctx.fill();
    }

    // Rolling green hills
    const hill = ctx.createLinearGradient(0, 340, 0, H);
    hill.addColorStop(0, 'rgba(129, 199, 132, 0.55)'); hill.addColorStop(0.6, 'rgba(76, 175, 80, 0.75)'); hill.addColorStop(1, 'rgba(67, 160, 71, 0.9)');
    ctx.fillStyle = hill;
    ctx.beginPath(); ctx.moveTo(0, 360);
    ctx.bezierCurveTo(200, 380, 400, 340, 600, 370);
    ctx.bezierCurveTo(800, 400, 1000, 350, W, 380);
    ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();

    // Sun in corner
    ctx.shadowColor = '#FFD54F'; ctx.shadowBlur = 30;
    ctx.fillStyle = '#FFF176';
    ctx.beginPath(); ctx.arc(880, 70, 40, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#2E7D32'; ctx.shadowBlur = 14;
    ctx.font = 'bold 50px Georgia';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText('🌾 FARMER\'S MARKET 🌾', W / 2, 62);
    ctx.shadowBlur = 0;

    ctx.font = '22px sans-serif'; ctx.fillStyle = '#1B5E20';
    ctx.fillText(o.name || 'A Farmer', W / 2, 94);

    // Decorative wheat line under header
    const hg = ctx.createLinearGradient(200, 120, 800, 120);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#8D6E63'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 122); ctx.lineTo(800, 122); ctx.stroke();
    ctx.font = '24px serif'; ctx.fillStyle = '#5D4037';
    ctx.fillText('🌾  🌾  🌾', W / 2, 118);

    // ========== FARMER AVATAR (real Facebook picture) ==========
    const ax = 170, ay = 330, ar = 92;
    const buf = o.pic ? await thumbBuffer(o.pic) : null;

    // Straw hat shadow above avatar
    ctx.fillStyle = '#8D6E63';
    ctx.beginPath(); ctx.ellipse(ax, ay - ar - 22, ar + 14, 24, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5D4037';
    ctx.beginPath(); ctx.arc(ax, ay - ar - 22, ar + 12, 0, Math.PI * 2); ctx.fill();

    // Avatar with wooden ring
    ctx.save(); ctx.shadowColor = '#5D4037'; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 8; ctx.strokeStyle = '#8D6E63'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.clip();
    if (buf) {
      try {
        const img = await loadImage(buf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, ax - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#4E342E'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#4E342E'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#4E342E'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#A1887F'; ctx.stroke();

    // Farmer badge
    ctx.save(); ctx.shadowColor = '#5D4037'; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.roundRect(ax + ar - 10, ay + ar + 6, 70, 26, 13); ctx.fillStyle = '#795548'; ctx.fill(); ctx.restore();
    ctx.font = 'bold 18px sans-serif'; ctx.fillStyle = '#FFF3E0'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('LVL ' + (o.level || 1), ax + ar + 25, ay + ar + 19);

    // Name under avatar
    ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#3E2723'; ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(255,255,255,0.6)'; ctx.shadowBlur = 4;
    ctx.fillText(o.name || 'Farmer', ax, ay + ar + 36);
    ctx.shadowBlur = 0;

    // ========== FARM STATS (right side, farmhouse panel) ==========
    const sx = 520, sy = 150, sw = 420, sh = 290;
    // Farmhouse panel
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.beginPath(); ctx.roundRect(sx, sy, sw, sh, 18); ctx.fill();
    ctx.strokeStyle = '#8D6E63'; ctx.lineWidth = 3; ctx.stroke();
    // Roof
    ctx.fillStyle = '#A1887F';
    ctx.beginPath(); ctx.moveTo(sx, sy + 30); ctx.lineTo(sx + sw / 2, sy); ctx.lineTo(sx + sw, sy + 30); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#3E2723'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('🚜 Farm Stats', sx + 24, sy + 42);

    const coins = String(o.coins || 0);
    const seeds = String(o.seeds || 0);
    const lvl = Number(o.level || 1);

    const stat = (y, emoji, label, value, color) => {
      ctx.font = 'bold 18px sans-serif'; ctx.fillStyle = color || '#3E2723'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(emoji + ' ' + label, sx + 24, y);
      ctx.font = 'bold 20px sans-serif'; ctx.fillStyle = '#1B5E20';
      ctx.textAlign = 'right';
      ctx.fillText(value, sx + sw - 24, y);
    };

    stat(sy + 86, '💰', 'Coins', coins, '#1B5E20');
    stat(sy + 126, '🌱', 'Seeds', seeds, '#1B5E20');
    stat(sy + 166, '⭐', 'Level', String(lvl), '#1B5E20');

    ctx.font = '16px sans-serif'; ctx.fillStyle = '#5D4037'; ctx.textAlign = 'center';
    ctx.fillText('Harvest today, feast tomorrow! ✨', sx + sw / 2, sy + 210);

    ctx.font = 'italic 15px serif'; ctx.fillStyle = '#795548'; ctx.textAlign = 'center';
    ctx.fillText('🐔  🐄  🐑  🐖', sx + sw / 2, sy + 240);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#8D6E63'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#3E2723'; ctx.textAlign = 'center';
    ctx.fillText(`🌾 iKON BOT Farm • Made with 🚜 by iKON BOT`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] farmCard failed: ${err.message}`);
    return null;
  }
}



/**
 * Pair card V2. 1000x600, Messenger safe with 60px margins.
 * Top 2 avatars with gold double rings, glowing heart in middle, real names and ship score.
 * Uses global.access_token for Facebook avatar URLs.
 */
async function pairCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 600;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // Luxury gradient background: rose gold -> deep purple -> midnight indigo
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#FFE4E1'); bg.addColorStop(0.25, '#D291BC'); bg.addColorStop(0.6, '#6A3093'); bg.addColorStop(1, '#2A1B4D');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Bokeh love orbs
    const orbSyms = ['✨', '💫', '⭐', '🌟'];
    ctx.font = '24px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 22; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.18 + (i % 4) * 0.11;
      ctx.fillStyle = ['#FFD700', '#FF69B4', '#C71585', '#8A2BE2'][i % 4];
      ctx.fillText(orbSyms[i % orbSyms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // Soft glow orbs behind the pair
    for (let i = 0; i < 5; i++) {
      const ox = (i * 173) % W, oy = (i * 131) % H, or = 100 + (i % 3) * 55;
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
      g.addColorStop(0, 'rgba(255, 105, 180, 0.15)'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, or, 0, Math.PI * 2); ctx.fill();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 24;
    ctx.font = 'bold 62px Georgia';
    ctx.fillStyle = '#FFF8DC';
    ctx.fillText('✨ PERFECT MATCH ✨', W / 2, 78);
    ctx.shadowBlur = 0;

    // Decorative gold line under header
    const hg = ctx.createLinearGradient(200, 114, 800, 114);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#FFD700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 116); ctx.lineTo(800, 116); ctx.stroke();

    // ========== AVATARS: real Facebook pictures ==========
    // Fetch real Facebook photos through the logged-in api.
    // Prefer the direct thumbSrc CDN URL (no access_token needed), then fall
    // back to profile.picture (Graph API or generated avatar).
    async function fetchAvatarBuf(uid) {
      if (!uid || !o.api) return null;
      const id = String(uid);
      // 1. Direct thumbSrc from getUserInfo — fastest, no auth needed
      try {
        const info = await o.api.getUserInfo(id);
        const entry = info && info[id];
        const thumbSrc = entry && entry.thumbSrc;
        if (thumbSrc) {
          const buf = await thumbBuffer(thumbSrc);
          if (buf) return buf;
        }
      } catch { /* fall through to profile.picture */ }
      // 2. profile.picture — Graph API or generated fallback avatar
      return await profile.picture(id, o.api);
    }

    const leftBuf = await fetchAvatarBuf(o.leftUid);
    const rightBuf = await fetchAvatarBuf(o.rightUid);

    const leftX = 260, rightX = 740, ay = 300, ar = 122;
    const ringColor = '#FFD700';

    // Left avatar with glowing gold ring
    ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 28;
    ctx.beginPath(); ctx.arc(leftX, ay, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = ringColor; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, ay, ar, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      try {
        const img = await loadImage(leftBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, leftX - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#2a1a4a'; ctx.fillRect(leftX - ar, ay - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(leftX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#8A2BE2'; ctx.stroke();

    // Right avatar with glowing gold ring
    ctx.save(); ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 28;
    ctx.beginPath(); ctx.arc(rightX, ay, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = ringColor; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, ay, ar, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      try {
        const img = await loadImage(rightBuf);
        if (img) {
          const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
          ctx.drawImage(img, rightX - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2); }
      } catch { ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2); }
    } else {
      ctx.fillStyle = '#2a1a4a'; ctx.fillRect(rightX - ar, ay - ar, ar * 2, ar * 2);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(rightX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#8A2BE2'; ctx.stroke();

    // ========== MIDDLE HEART ==========
    const cx = W / 2, cy = ay;
    ctx.save();
    ctx.shadowColor = '#FF1493'; ctx.shadowBlur = 28;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 90);
    ctx.bezierCurveTo(cx - 80, cy - 60, cx - 90, cy + 20, cx, cy + 70);
    ctx.bezierCurveTo(cx + 90, cy + 20, cx + 80, cy - 60, cx, cy - 90);
    ctx.closePath();
    const heartGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, 130);
    heartGrad.addColorStop(0, '#FF69B4'); heartGrad.addColorStop(0.5, '#FF1493'); heartGrad.addColorStop(1, '#8B008B');
    ctx.fillStyle = heartGrad;
    ctx.fill();
    ctx.restore();

    // Sparkles around heart
    ctx.font = '22px serif'; ctx.fillStyle = '#FFD700';
    for (let i = 0; i < 8; i++) {
      const sx = cx + Math.cos(i * 0.79) * 150, sy = cy + Math.sin(i * 0.79) * 150;
      ctx.fillText('✨', sx, sy);
    }

    // Ship score inside heart
    const shipScore = Math.floor(Math.random() * 41) + 60; // 60-100
    ctx.font = 'bold 56px serif'; ctx.fillStyle = '#FFD700'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#B71C1C'; ctx.shadowBlur = 10;
    ctx.fillText(shipScore + '%', cx, cy - 10);
    ctx.shadowBlur = 0;

    // ========== NAMES ==========
    const leftName = o.leftName || 'Someone';
    const rightName = o.rightName || 'Someone';
    ctx.font = 'bold 36px sans-serif'; ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.textAlign = 'center';
    ctx.fillText(`💖 ${leftName}`, leftX, ay + ar + 46);
    ctx.fillText(`${rightName} 💖`, rightX, ay + ar + 46);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 21px serif'; ctx.fillStyle = '#FFF0F5';
    ctx.fillText(`${leftName} + ${rightName}`, W / 2, ay + ar + 86);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#FFD700'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = '15px serif'; ctx.fillStyle = '#fff';
    ctx.fillText(`💌 Compatibility ${shipScore}% • Messenger Love Sync • Made with ❤️`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] pairCard failed: ${err.message}`);
    return null;
  }
}


/**
 * Tic-tac-toe board card. 800x900, neon board-game theme.
 * Two player avatars flank a 3x3 grid; X/O marks render as large emoji per cell.
 * Shows pot, whose turn it is, and win/draw status.
 *
 * @param {object} o - { challenger, acceptor, board, bet, turn, status, winner, pic1, pic2 }
 * @returns {Promise<string|null>} PNG data URL or null
 */
async function tttCard(o) {
  if (!canvasKit.available()) return null;
  const W = 800, H = 900;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Dark neon board-game background ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0f0c29'); bg.addColorStop(0.5, '#302b63'); bg.addColorStop(1, '#24243e');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Neon grid backdrop
    ctx.strokeStyle = 'rgba(255,77,140,0.12)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 20;
    ctx.font = 'bold 52px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('⭕ ❌  TIC-TAC-TOE  ❌ ⭕', W / 2, 72);
    ctx.shadowBlur = 0;

    // ── Pot band ──
    const potW = 520, potH = 70, potX = (W - potW) / 2, potY = 114;
    const potGrad = ctx.createLinearGradient(potX, potY, potX + potW, potY);
    potGrad.addColorStop(0, 'rgba(255,153,0,0.18)'); potGrad.addColorStop(0.5, 'rgba(255,153,0,0.35)'); potGrad.addColorStop(1, 'rgba(255,153,0,0.18)');
    ctx.fillStyle = potGrad;
    ctx.beginPath(); ctx.roundRect(potX, potY, potW, potH, 16); ctx.fill();
    ctx.strokeStyle = '#ff9900'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 26px sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(`💵 Pot: ${kcFormat(o.bet)}`, W / 2, potY + potH / 2);

    // ── Player panels ──
    const panelW = 340, panelH = 130, gap = 40;
    const p1X = (W - panelW * 2 - gap) / 2;
    const p2X = p1X + panelW + gap;
    const pY = 210;

    const playerPanel = async (x, name, mark, pic, labelColor) => {
      const grad = ctx.createLinearGradient(x, pY, x + panelW, pY + panelH);
      grad.addColorStop(0, 'rgba(255,255,255,0.06)'); grad.addColorStop(1, 'rgba(255,255,255,0.02)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.roundRect(x, pY, panelW, panelH, 18); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 1.5; ctx.stroke();

      // Mark chip
      ctx.fillStyle = labelColor;
      ctx.shadowColor = labelColor; ctx.shadowBlur = 12;
      ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(mark, x + 56, pY + panelH / 2 + 6);
      ctx.shadowBlur = 0;

      // Avatar circle
      const ax = x + 150, ay = pY + panelH / 2, ar = 44;
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 14;
      ctx.beginPath(); ctx.arc(ax, ay, ar + 6, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fill(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.clip();
      const buf = pic ? await thumbBuffer(pic) : null;
      if (buf) {
        try {
          const img = await loadImage(buf);
          if (img) {
            const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
            ctx.drawImage(img, ax - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
          } else { ctx.fillStyle = '#2a2a4a'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
        } catch { ctx.fillStyle = '#2a2a4a'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
      } else {
        ctx.fillStyle = '#2a2a4a'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
        ctx.fillStyle = '#ff4d8c'; ctx.font = `bold ${Math.round(ar * 0.5)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(name || '?').charAt(0).toUpperCase(), ax, ay + 2);
      }
      ctx.restore();
      ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = labelColor; ctx.stroke();

      // Name
      ctx.fillStyle = '#fff'; ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 4;
      ctx.fillText(String(name || 'Player').slice(0, 18), ax, pY + panelH - 26);
      ctx.shadowBlur = 0;
    };

    await playerPanel(p1X, o.challenger, '❌', o.pic1, '#ff4d8c');
    await playerPanel(p2X, o.acceptor, '⭕', o.pic2, '#4dff4d');

    // ── 3x3 board ──
    const boardW = 540, boardH = 540, boardX = (W - boardW) / 2, boardY = 390;
    const cell = boardW / 3;

    ctx.fillStyle = 'rgba(15,12,41,0.85)';
    ctx.beginPath(); ctx.roundRect(boardX, boardY, boardW, boardH, 24); ctx.fill();
    ctx.strokeStyle = 'rgba(255,77,140,0.35)'; ctx.lineWidth = 2; ctx.stroke();

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 3;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath(); ctx.moveTo(boardX + i * cell, boardY); ctx.lineTo(boardX + i * cell, boardY + boardH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(boardX, boardY + i * cell); ctx.lineTo(boardX + boardW, boardY + i * cell); ctx.stroke();
    }

    const board = o.board || [];
    for (let i = 0; i < 9; i++) {
      const cx = boardX + (i % 3) * cell + cell / 2;
      const cy = boardY + Math.floor(i / 3) * cell + cell / 2;
      const mark = board[i];
      if (mark === '❌') {
        ctx.fillStyle = '#ff4d8c'; ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 16;
        ctx.font = 'bold 92px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('❌', cx, cy);
        ctx.shadowBlur = 0;
      } else if (mark === '⭕') {
        ctx.fillStyle = '#4dff4d'; ctx.shadowColor = '#4dff4d'; ctx.shadowBlur = 16;
        ctx.font = 'bold 92px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('⭕', cx, cy);
        ctx.shadowBlur = 0;
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.font = '26px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), cx, cy);
      }
    }

    // ── Turn / status banner ──
    const by = boardY + boardH + 30;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.beginPath(); ctx.roundRect(60, by, W - 120, 62, 14); ctx.fill();
    ctx.strokeStyle = 'rgba(255,77,140,0.25)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 20px sans-serif';
    let statusText = '';
    if (o.status === 'won') statusText = `🏆 ${o.winner || 'Someone'} wins the line!`;
    else if (o.status === 'draw') statusText = '🤝 Draw — stakes returned.';
    else if (o.turn) statusText = `⏳ ${o.turn}'s turn`;
    else statusText = 'Board open — pick a square';
    ctx.fillStyle = o.status === 'won' ? '#ffd700' : o.status === 'draw' ? '#c0a8d0' : '#fff';
    ctx.fillText(statusText, W / 2, by + 31);

    // ── Footer ──
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 600, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#ff4d8c'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(600, fy); ctx.stroke();
    ctx.font = '14px serif'; ctx.fillStyle = '#c0a8d0'; ctx.textAlign = 'center';
    ctx.fillText(`🎮 iKON BOT Tic-Tac-Toe • ${kcFormat(o.bet)} pot • Made with ❌ ⭕`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] tttCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Hangman card. 800x750, dark gallows theme.
 * Shows the gallows with rope progression, word blanks, lives as hearts,
 * guessed letters, and the pot.
 *
 * @param {object} o - { word, guessed, lives, bet, solved, pic }
 * @returns {Promise<string|null>} PNG data URL or null
 */
async function hangmanCard(o) {
  if (!canvasKit.available()) return null;
  const W = 800, H = 750;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Dark mysterious gallows background ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a1a2e'); bg.addColorStop(0.5, '#16213e'); bg.addColorStop(1, '#0f3460');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Star field
    for (let i = 0; i < 40; i++) {
      const x = (i * 137) % W, y = (i * 89) % H;
      ctx.fillStyle = `rgba(255,255,255,${0.1 + (i % 5) * 0.08})`;
      ctx.beginPath(); ctx.arc(x, y, (i % 2) + 0.5, 0, Math.PI * 2); ctx.fill();
    }

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 20;
    ctx.font = 'bold 52px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('🔤  HANGMAN  🔤', W / 2, 66);
    ctx.shadowBlur = 0;

    // ── Pot band ──
    const potW = 520, potH = 56, potX = (W - potW) / 2, potY = 114;
    const potGrad = ctx.createLinearGradient(potX, potY, potX + potW, potY);
    potGrad.addColorStop(0, 'rgba(255,77,140,0.15)'); potGrad.addColorStop(0.5, 'rgba(255,77,140,0.30)'); potGrad.addColorStop(1, 'rgba(255,77,140,0.15)');
    ctx.fillStyle = potGrad;
    ctx.beginPath(); ctx.roundRect(potX, potY, potW, potH, 14); ctx.fill();
    ctx.strokeStyle = '#ff4d8c'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 24px sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(`💰 Pot: ${kcFormat(o.bet)}`, W / 2, potY + potH / 2);

    // ── Gallows (left side) ──
    const gx = 170, gy = 300;
    const wrong = 6 - Math.max(0, Math.min(6, o.lives || 6));
    ctx.strokeStyle = '#8d6e63'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';

    // Gallows frame (always drawn)
    ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx, gy - 240); ctx.lineTo(gx + 160, gy - 240); ctx.lineTo(gx + 160, gy - 200); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(gx - 20, gy); ctx.lineTo(gx + 140, gy); ctx.stroke();

    // Rope hangs from beam
    ctx.beginPath(); ctx.moveTo(gx + 160, gy - 200); ctx.lineTo(gx + 160, gy - 170); ctx.stroke();

    // Body parts drawn as wrong guesses accumulate
    const headR = 22;
    if (wrong >= 1) { ctx.beginPath(); ctx.arc(gx + 160, gy - 170 + headR, headR, 0, Math.PI * 2); ctx.stroke(); }
    if (wrong >= 2) { ctx.beginPath(); ctx.moveTo(gx + 160, gy - 170 + headR); ctx.lineTo(gx + 160, gy - 120); ctx.stroke(); }
    if (wrong >= 3) { ctx.beginPath(); ctx.moveTo(gx + 160, gy - 150); ctx.lineTo(gx + 130, gy - 130); ctx.stroke(); }
    if (wrong >= 4) { ctx.beginPath(); ctx.moveTo(gx + 160, gy - 150); ctx.lineTo(gx + 190, gy - 130); ctx.stroke(); }
    if (wrong >= 5) { ctx.beginPath(); ctx.moveTo(gx + 160, gy - 120); ctx.lineTo(gx + 130, gy - 80); ctx.stroke(); }
    if (wrong >= 6) { ctx.beginPath(); ctx.moveTo(gx + 160, gy - 120); ctx.lineTo(gx + 190, gy - 80); ctx.stroke(); }

    // ── Word blanks (centre-right) ──
    const word = String(o.word || '');
    const guessed = o.guessed || [];
    const letters = word.split('');
    const cellW = 44, cellGap = 10;
    const totalW = letters.length * cellW + (letters.length - 1) * cellGap;
    const startX = W / 2 - totalW / 2 + 50;
    const wy = 440;

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    letters.forEach((ch, i) => {
      const x = startX + i * (cellW + cellGap);
      const revealed = guessed.includes(ch);
      ctx.fillStyle = revealed ? 'rgba(76,175,80,0.25)' : 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.roundRect(x - cellW / 2, wy - cellW / 2, cellW, cellW, 10); ctx.fill();
      ctx.strokeStyle = revealed ? '#4caf50' : 'rgba(255,255,255,0.25)';
      ctx.lineWidth = 2; ctx.stroke();
      ctx.font = 'bold 32px sans-serif';
      ctx.fillStyle = revealed ? '#4caf50' : '#ffffff';
      ctx.shadowColor = revealed ? 'rgba(76,175,80,0.5)' : 'rgba(0,0,0,0.4)';
      ctx.shadowBlur = revealed ? 8 : 0;
      ctx.fillText(revealed ? ch.toUpperCase() : '_', x, wy);
      ctx.shadowBlur = 0;
    });

    // ── Lives hearts ──
    const ly = wy + 80;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 26px sans-serif'; ctx.fillStyle = '#fff';
    ctx.fillText('Lives', W / 2 - 110, ly);
    const hearts = Math.max(0, Math.min(6, o.lives || 6));
    for (let i = 0; i < hearts; i++) {
      ctx.fillStyle = '#ff4d8c'; ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 10;
      ctx.font = 'bold 30px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('❤️', W / 2 - 60 + i * 34, ly);
      ctx.shadowBlur = 0;
    }
    for (let i = hearts; i < 6; i++) {
      ctx.fillStyle = 'rgba(255,77,140,0.25)'; ctx.shadowColor = 'rgba(255,77,140,0.3)'; ctx.shadowBlur = 6;
      ctx.font = 'bold 30px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('❤️', W / 2 - 60 + i * 34, ly);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255,77,140,0.5)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(W / 2 - 60 + i * 34 - 10, ly - 8); ctx.lineTo(W / 2 - 60 + i * 34 + 10, ly + 8); ctx.stroke();
    }

    // ── Guessed letters ──
    const gy2 = ly + 52;
    ctx.font = '18px sans-serif'; ctx.fillStyle = '#c0a8d0'; ctx.textAlign = 'center';
    ctx.fillText('Guessed:', W / 2 - 140, gy2);
    const guessedStr = guessed.slice().sort().join('  ');
    ctx.font = 'bold 22px sans-serif'; ctx.fillStyle = '#fff';
    ctx.fillText(guessedStr || '—', W / 2 + 20, gy2);

    // ── Status banner ──
    const sy = gy2 + 44;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.roundRect(60, sy, W - 120, 56, 14); ctx.fill();
    ctx.strokeStyle = 'rgba(255,77,140,0.2)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let statusText = '';
    if (o.solved) statusText = `🏆 Solved! The word was "${word}".`;
    else if (hearts <= 0) statusText = `💀 The rope takes you. The word was "${word}".`;
    else statusText = '⏳ Guess a letter: !hangletter <a-z>';
    ctx.fillStyle = o.solved ? '#4caf50' : hearts <= 0 ? '#ff4d8c' : '#fff';
    ctx.fillText(statusText, W / 2, sy + 28);

    // ── Footer ──
    const fy = H - 30;
    const fg = ctx.createLinearGradient(200, fy - 18, 600, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#ff4d8c'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(600, fy); ctx.stroke();
    ctx.font = '14px serif'; ctx.fillStyle = '#c0a8d0'; ctx.textAlign = 'center';
    ctx.fillText(`🎮 iKON BOT Hangman • 🔤 Guess the word before the rope takes you`, W / 2, fy + 14);

    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] hangmanCard failed: ${err.message}`);
    return null;
  }
}

/** Format a coin amount as K-Cash (local helper so cards never depend on the command file). */
function kcFormat(v) {
  return `${Number(v || 0).toLocaleString('en-US')} K-Cash`;
}

module.exports = {
  tttCard,
  hangmanCard,
  farmCard,
  arrivalCard,
  botCard,
  duoCard,
  perfectPairCard,
  slapCard,
  roastCard,
  killCard,
  flexCard,
  rizzCard,
  divorceCard,
  marryCard,
  shipCard,
  hugCard,
  kissCard,
  petArenaTrailer,
  welcomeCard,
  goodbyeCard,
  leaderboardCard,
  richestCard,
  petLeaderboardCard,
  mostWantedCard,
  coinLeaderboardCard,
  bankCard,
  profileCard,
  lbCard,
  userCard,
  boardCard,
  pairCard,
  pokemonCard,
  drawAvatar,
  loadImage,
  thumbBuffer,
  realName,
  fit,
  roundRect,
  glassPanel,
  cornerAccents,
  accentBar,
  textCard,
  wrapText,
};
