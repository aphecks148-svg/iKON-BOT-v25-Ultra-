'use strict';

const fs = require('fs');
const path = require('path');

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

/**
 * Paint a header band with a title and neon glow. `d` is the resolved
 * per-command design, falling back to the brand theme.
 *
 * `fontFamily` lets a card use a registered display face (the couple card uses
 * Roboto Bold so the title has weight); the generic default keeps every other
 * card exactly as it was. Long titles shrink to fit instead of running off the
 * edge.
 */
function paintHeader(ctx, emoji, title, subtitle, d = theme, fontFamily = 'sans-serif') {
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
  let titleSize = size;
  const maxTitleWidth = W - 48 - emojiWidth - 14 - 24;
  ctx.font = `bold ${titleSize}px ${fontFamily}`;
  while (titleSize > 24 && ctx.measureText(String(title)).width > maxTitleWidth) {
    titleSize -= 2;
    ctx.font = `bold ${titleSize}px ${fontFamily}`;
  }
  ctx.shadowColor = d.accent;
  ctx.shadowBlur = 10;
  ctx.fillText(String(title), 48 + emojiWidth + 14, 66);
  ctx.shadowBlur = 0;

  if (subtitle) {
    ctx.font = `italic 22px ${fontFamily}`;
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
async function drawAvatar(ctx, buf, x, y, d, uid, accent = theme.accent) {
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
  ctx.shadowColor = `rgba(${hexToRgb(accent)},0.6)`;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(x, y, r + 4, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${hexToRgb(accent)},0.08)`;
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
  ctx.strokeStyle = `rgba(${hexToRgb(accent)},0.7)`;
  ctx.shadowColor = `rgba(${hexToRgb(accent)},0.4)`;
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

/** rgba from a hex colour. */
function rgba(hex, alpha) {
  return `rgba(${hexToRgb(hex)},${alpha})`;
}

/** Heart path centred at (x, y); `s` is roughly the half-width. */
function heartPath(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.78);
  ctx.bezierCurveTo(x - s * 1.15, y - s * 0.10, x - s * 0.78, y - s * 1.02, x, y - s * 0.30);
  ctx.bezierCurveTo(x + s * 0.78, y - s * 1.02, x + s * 1.15, y - s * 0.10, x, y + s * 0.78);
  ctx.closePath();
}

/** A small four-point sparkle. */
function sparkle(ctx, x, y, r, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + r * 0.18, y - r * 0.18, x + r, y);
  ctx.quadraticCurveTo(x + r * 0.18, y + r * 0.18, x, y + r);
  ctx.quadraticCurveTo(x - r * 0.18, y + r * 0.18, x - r, y);
  ctx.quadraticCurveTo(x - r * 0.18, y - r * 0.18, x, y - r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

const CARD_FONT_DIR = path.join(__dirname, 'fonts');
let cardFontFamilies = null;

/**
 * Register the bundled display faces.
 *
 * Roboto is the workhorse; a display serif and a script face are layered on top
 * when they are present so the couple card can use a real title/quote pairing
 * instead of one weight. If a file is missing (or the canvas build refuses it)
 * the serif falls back to a system serif, then to `sans-serif`, which the rest
 * of the bot already resolves to a real face, so a card never loses its text.
 *
 * @returns {Promise<{display:string,text:string,serif:string,script:string}>}
 */
async function ensureCardFonts() {
  if (cardFontFamilies) return cardFontFamilies;
  const fallback = 'sans-serif';
  const families = { display: fallback, text: fallback, serif: fallback, script: fallback };
  const c = canvasKit.lib();
  if (c && c.GlobalFonts) {
    try { if (typeof c.GlobalFonts.loadSystemFonts === 'function') c.GlobalFonts.loadSystemFonts(); } catch { /* already loaded */ }
    const listed = (() => {
      try {
        const raw = c.GlobalFonts.families
          || (typeof c.GlobalFonts.getFamilies === 'function' ? c.GlobalFonts.getFamilies() : []);
        return (raw || []).map((f) => (typeof f === 'string' ? f : f.family)).filter(Boolean);
      } catch { return []; }
    })();
    const systemSerif = ['Georgia', 'DejaVu Serif', 'Noto Serif', 'Liberation Serif', 'FreeSerif']
      .find((f) => listed.includes(f));
    const candidates = [
      ['display', 'iKonDisplay', 'Roboto-Bold.ttf'],
      ['text', 'iKonText', 'Roboto-Regular.ttf'],
      ['serif', 'iKonSerif', 'DMSerifDisplay-Regular.ttf'],
      ['script', 'iKonScript', 'Sacramento-Regular.ttf'],
    ];
    for (const [key, family, file] of candidates) {
      try {
        const full = path.join(CARD_FONT_DIR, file);
        if (fs.existsSync(full)) {
          c.GlobalFonts.registerFromPath(full, family);
          families[key] = family;
        }
      } catch { /* a missing face must not blank the card */ }
    }
    // No bundled serif (for example a text-only checkout): use a system serif
    // if one is registered, so the quote still gets a lovely display face.
    if (families.serif === fallback && systemSerif) families.serif = systemSerif;
  }
  cardFontFamilies = families;
  return families;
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
 * The couple command passes `status` (what the pair is) and `quote` (a savage
 * or lovely line) to get the taller, decorated layout; every other caller gets
 * the same card in its compact form.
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
 * @param {string} [opts.status] short label rendered in a ribbon under the header
 * @param {string} [opts.quote] italic serif line inside the glass panel
 * @param {object} opts.api ws3-fca client
 * @returns {Promise<string|null>} PNG data URL, or null without the canvas binary
 */
async function duoCard({
  title, emoji = '❤️', subtitle = '', threadID, chatName = '', left, right = null,
  body = '', footer = '', api, design, status = '', quote = '',
}) {
  if (!canvasKit.available()) return null;
  if (!left) return null;

  const W2 = 800;
  const H = 510;
  const solo = !right;
  const d = cardDesign(design);
  const fonts = await ensureCardFonts();
  const display = fonts.display;
  const text = fonts.text;
  const serif = fonts.serif;

  try {
    const cv = canvasKit.create(W2, H);
    const ctx = cv.ctx;

    // ── backdrop: a deep, glowing gradient with bokeh and a watermark ──
    const bg = ctx.createLinearGradient(0, 0, W2, H);
    bg.addColorStop(0, d.bg1);
    bg.addColorStop(0.45, d.bg2);
    bg.addColorStop(1, d.bg1);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W2, H);

    const sheen = ctx.createLinearGradient(0, 0, W2, H);
    sheen.addColorStop(0, 'rgba(255,255,255,0.10)');
    sheen.addColorStop(0.35, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.12)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, W2, H);

    const wash = (x, y, r, color, alpha) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(color, alpha));
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    wash(W2 * 0.22, H * 0.22, 360, d.accent, 0.16);
    wash(W2 * 0.82, H * 0.82, 380, d.accent2, 0.13);
    wash(W2 / 2, H / 2, 420, d.accent2, 0.07);

    // Bokeh discs, deterministic so the same pair always gets the same card.
    for (let i = 0; i < 18; i++) {
      const x = (i * 173 + 40) % W2;
      const y = (i * 97 + 60) % H;
      const r = 26 + (i % 6) * 20;
      const color = i % 3 === 0 ? d.accent : i % 3 === 1 ? d.accent2 : '#ffffff';
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(color, 0.10 + (i % 4) * 0.025));
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Floating symbols, placed deterministically.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const symbols = ['♥', '★', '✦', '·', '♥', '✧', '•', '♥'];
    for (let i = 0; i < 26; i++) {
      const x = (i * 137 + 24) % (W2 - 40) + 20;
      const y = (i * 89 + 36) % (H - 40) + 20;
      ctx.font = `${14 + (i % 4) * 5}px ${text}`;
      ctx.fillStyle = rgba(i % 2 ? d.accent : d.accent2, 0.16 + (i % 4) * 0.05);
      ctx.fillText(symbols[i % symbols.length], x, y);
    }

    // A huge, very faint heart behind the couple for depth.
    ctx.save();
    ctx.globalAlpha = 0.05;
    heartPath(ctx, W2 / 2, H * 0.52, 250);
    ctx.fillStyle = d.accent2;
    ctx.fill();
    ctx.restore();

    // Frame: a thin inner rule plus corner brackets in the command's colours.
    roundRect(ctx, 18, 18, W2 - 36, H - 36, 26);
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
    cornerAccents(ctx, 8, 8, W2 - 16, H - 16, 20, d.border);

    // Header, in the display face when one is registered.
    paintHeader(ctx, emoji, title, subtitle, d, display);

    // Status ribbon: what this pair is, in one line.
    if (status) {
      ctx.font = `bold 16px ${text}`;
      const tw = ctx.measureText(status).width;
      const pw = Math.min(W2 - 120, tw + 58);
      const px = (W2 - pw) / 2;
      const py = 138;
      const pill = ctx.createLinearGradient(px, 0, px + pw, 0);
      pill.addColorStop(0, rgba(d.accent, 0.30));
      pill.addColorStop(0.5, rgba(d.accent2, 0.22));
      pill.addColorStop(1, rgba(d.accent, 0.30));
      roundRect(ctx, px, py, pw, 32, 16);
      ctx.fillStyle = pill;
      ctx.fill();
      ctx.strokeStyle = rgba(d.accent2, 0.65);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `bold 16px ${text}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = d.text;
      ctx.fillText(fit(ctx, status, pw - 32), W2 / 2, py + 17);
    }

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

    // Geometry. A status ribbon takes a slice of the vertical space, so the
    // avatars sit a little higher and the body gets a taller glass panel.
    const fancy = Boolean(status) || Boolean(quote);
    const cy = fancy ? 254 : 288;
    const size = fancy ? 112 : 128;
    const xs = solo ? [W2 / 2] : [W2 / 2 - 100, W2 / 2 + 100];
    const nameY = fancy ? 332 : 390;

    await drawAvatar(ctx, a.pic, xs[0], cy, size, a.uid, d.accent);
    if (b) await drawAvatar(ctx, b.pic, xs[1], cy, size, b.uid, d.accent);

    // Names, under the photos but pushed outwards so two long names cannot
    // collide in the middle of the card.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = `bold 27px ${display}`;
    ctx.fillStyle = d.text;
    ctx.shadowColor = d.accent;
    ctx.shadowBlur = 8;
    if (solo) {
      ctx.fillText(fit(ctx, a.name, 460), W2 / 2, nameY);
    } else {
      ctx.fillText(fit(ctx, a.name, 300), xs[0] - 60, nameY);
      ctx.fillText(fit(ctx, b.name, 300), xs[1] + 60, nameY);
    }
    ctx.shadowBlur = 0;

    // The heart sits in the clear space between the two, so the direction of
    // the action is unambiguous.
    if (!solo) {
      const hg = ctx.createLinearGradient(xs[0] - 50, cy - 60, xs[1] + 50, cy + 60);
      hg.addColorStop(0, d.accent);
      hg.addColorStop(0.5, d.accent2);
      hg.addColorStop(1, d.accent);
      ctx.save();
      ctx.shadowColor = d.accent;
      ctx.shadowBlur = 26;
      heartPath(ctx, W2 / 2, cy, 30);
      ctx.fillStyle = hg;
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = 0.55;
      heartPath(ctx, W2 / 2 - 8, cy - 9, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();

      // A little script word above the heart: the typography the couple card
      // is named for. Skipped on the compact layout so hug/slap cards stay clean.
      if (fancy) {
        ctx.font = `26px ${fonts.script}`;
        ctx.fillStyle = rgba(d.accent2, 0.9);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('us', W2 / 2, cy - 62);
      }
    }

    // Glass panel behind the body text.
    const bodyText = String(body || '').trim();
    const quoteText = String(quote || '').trim();
    const hasQuote = Boolean(quoteText);
    ctx.font = `${fancy ? 21 : 22}px ${text}`;
    const lines = bodyText ? wrapText(ctx, bodyText, W2 - 120).slice(0, 2) : [];
    const panelY = fancy ? 356 : 408;
    const panelH = fancy
      ? (hasQuote ? 96 : 76)
      : (lines.length > 1 ? 68 : 56);

    if (bodyText || hasQuote) {
      glassPanel(ctx, 40, panelY, W2 - 80, panelH, 16, {
        fill: 'rgba(255,255,255,0.045)',
        stroke: 'rgba(255,255,255,0.08)',
        glow: d.accent,
      });
      // A one-pixel accent rule along the top edge of the panel.
      const ruleGrad = ctx.createLinearGradient(60, panelY, W2 - 60, panelY);
      ruleGrad.addColorStop(0, 'transparent');
      ruleGrad.addColorStop(0.2, d.accent);
      ruleGrad.addColorStop(0.8, d.accent2);
      ruleGrad.addColorStop(1, 'transparent');
      ctx.strokeStyle = ruleGrad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(80, panelY + 1);
      ctx.lineTo(W2 - 80, panelY + 1);
      ctx.stroke();
    }

    if (bodyText) {
      ctx.font = `${fancy ? 21 : 22}px ${text}`;
      ctx.fillStyle = d.muted;
      ctx.textAlign = 'center';
      const maxW = W2 - 120;
      const start = panelY + (fancy ? 26 : 24);
      lines.slice(0, 2).forEach((l, i) => {
        ctx.fillText(fit(ctx, l, maxW), W2 / 2, start + i * 26);
      });
    }

    if (hasQuote) {
      ctx.font = `italic 19px ${serif}`;
      ctx.fillStyle = d.accent2;
      ctx.textAlign = 'center';
      ctx.fillText(fit(ctx, quoteText, W2 - 140), W2 / 2, panelY + panelH - 20);
    }

    // A few sparkles at the edges keep the frame from feeling empty.
    sparkle(ctx, 32, 200, 7, rgba(d.accent2, 0.55));
    sparkle(ctx, W2 - 32, 200, 5, rgba(d.accent, 0.45));
    sparkle(ctx, 32, H - 70, 5, rgba(d.accent2, 0.4));
    sparkle(ctx, W2 - 32, H - 70, 7, rgba(d.accent, 0.5));

    // Footer rule and the disclaimer, plus the chat name in the other corner.
    // The rule only belongs on the tall layout: a compact two-line body panel
    // runs close to the footer, which would leave no room for a divider.
    if (fancy) {
      const fy = H - 48;
      const fdg = ctx.createLinearGradient(48, fy, W2 - 48, fy);
      fdg.addColorStop(0, 'transparent');
      fdg.addColorStop(0.25, d.accent);
      fdg.addColorStop(0.5, d.accent2);
      fdg.addColorStop(0.75, d.accent);
      fdg.addColorStop(1, 'transparent');
      ctx.strokeStyle = fdg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(48, fy);
      ctx.lineTo(W2 - 48, fy);
      ctx.stroke();

      // Small diamonds at the ends of the rule.
      for (const x of [48, W2 - 48]) {
        ctx.save();
        ctx.translate(x, fy);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = d.accent2;
        ctx.fillRect(-3, -3, 6, 6);
        ctx.restore();
      }
    }

    const footerY = fancy ? H - 24 : H - 20;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `bold 15px ${text}`;
    ctx.fillStyle = d.accent2;
    ctx.fillText(fit(ctx, footer || 'Real faces. Real moments.', W2 - 260), 48, footerY);

    // The chat's NAME, not its id. This corner used to read "chat t_9xKq2mZ";
    // the picture already carries two real faces and two real names, and an
    // internal identifier is the one part of the card a viewer cannot use.
    if (chatName) {
      ctx.textAlign = 'right';
      ctx.font = `italic 14px ${serif}`;
      ctx.fillStyle = d.muted;
      ctx.fillText(fit(ctx, `in ${chatName}`, 420), W2 - 48, footerY);
    }

    ctx.textAlign = 'center';
    ctx.font = `11px ${text}`;
    ctx.fillStyle = 'rgba(154,160,181,0.55)';
    ctx.fillText('iKON-BOT v2 Ultra', W2 / 2, fancy ? H - 8 : H - 6);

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

  const tier = dex.tier(pokemon);
  // Rarity palettes — each rarity gets its own unique gradient + accent colour.
  const palettes = {
    common:  { grad: ['#E0E0E0', '#BDBDBD', '#9E9E9E'], frame: '#BDBDBD', glow: 'rgba(189,189,189,0.12)', text: '#F5F5F5', muted: '#CFD8DC' },
    uncommon:{ grad: ['#A5D6A7', '#81C784', '#66BB6A'], frame: '#81C784', glow: 'rgba(129,199,132,0.12)', text: '#E8F5E9', muted: '#C8E6C9' },
    rare:    { grad: ['#64B5F6', '#42A5F5', '#2196F3'], frame: '#42A5F5', glow: 'rgba(66,165,245,0.12)', text: '#E3F2FD', muted: '#BBDEFB' },
    epic:    { grad: ['#CE93D8', '#BA68C8', '#AB47BC'], frame: '#BA68C8', glow: 'rgba(186,104,200,0.12)', text: '#F3E5F5', muted: '#E1BEE7' },
    legendary:{ grad: ['#FFE082', '#FFD54F', '#FFCA28'], frame: '#FFD54F', glow: 'rgba(255,213,79,0.14)', text: '#FFFDE7', muted: '#FFF176' },
    mythic:  { grad: ['#F48FB1', '#F06292', '#EC407A'], frame: '#F06292', glow: 'rgba(240,98,146,0.14)', text: '#FCE4EC', muted: '#F8BBD0' },
  };
  const pal = palettes[pokemon.rarity] || palettes.rare;
  const accent = pal.frame;

  const W = 800, H = 560;

  try {
    const cv = canvasKit.create(W, H);
    if (!cv) return null;
    const ctx = cv.ctx;

    // ── Dark background with type-tinted aura ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a0a12'); bg.addColorStop(0.5, '#161220'); bg.addColorStop(1, '#0f0b16');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Magical glowing aura behind centre, matching type colour
    const aura = ctx.createRadialGradient(W/2, H*0.42, 0, W/2, H*0.42, Math.max(W,H)*0.6);
    aura.addColorStop(0, pal.glow || 'rgba(255,255,255,0.08)'); aura.addColorStop(1, 'transparent');
    ctx.fillStyle = aura; ctx.fillRect(0, 0, W, H);

    // ── Rainbow gradient outer frame (premium holographic) ──
    const rainbow = ctx.createLinearGradient(0, 0, W, H);
    rainbow.addColorStop(0, '#FF0000'); rainbow.addColorStop(1/6, '#FFFF00'); rainbow.addColorStop(2/6, '#00FF00');
    rainbow.addColorStop(3/6, '#00FFFF'); rainbow.addColorStop(4/6, '#0000FF'); rainbow.addColorStop(5/6, '#FF00FF'); rainbow.addColorStop(1, '#FF0000');
    ctx.beginPath(); ctx.roundRect(16, 16, W - 32, H - 32, 30);
    ctx.lineWidth = 8; ctx.strokeStyle = rainbow; ctx.stroke();

    // Inner gold frame
    ctx.beginPath(); ctx.roundRect(24, 24, W - 48, H - 48, 24);
    ctx.lineWidth = 3; ctx.strokeStyle = '#FFD700'; ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1;

    // ── Header ──
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = pal.frame; ctx.shadowBlur = 24;
    ctx.font = 'bold 44px sans-serif'; ctx.fillStyle = '#FFFFFF';
    ctx.fillText('A WILD POKEMON APPEARED!', W / 2, 74);
    ctx.shadowBlur = 0;

    ctx.font = '22px sans-serif'; ctx.fillStyle = pal.text || '#E0E0E0';
    ctx.fillText('A wild ' + (pokemon.name || 'Unknown Pokemon') + ' appeared!', W / 2, 108);

    // Decorative rarity bar under header
    const hg = ctx.createLinearGradient(200, 132, W - 200, 132);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#FFD700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(200, 134); ctx.lineTo(W - 200, 134); ctx.stroke();

    // ── Sprite artwork (centered) ──
    const sx = W / 2, sy = H * 0.54, ar = 150;
    const imageBytes = await thumbBuffer(dex.sprite(id));
    const art = await loadImage(imageBytes);

    // Glow orb behind sprite, matching type colour
    const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, ar + 40);
    sg.addColorStop(0, pal.glow || 'rgba(255,255,255,0.12)'); sg.addColorStop(1, 'transparent');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sx, sy, ar + 40, 0, Math.PI * 2); ctx.fill();

    // Sprite border ring in type colour
    ctx.save(); ctx.shadowColor = pal.frame; ctx.shadowBlur = 28;
    ctx.beginPath(); ctx.arc(sx, sy, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = pal.frame; ctx.stroke(); ctx.restore();

    ctx.save(); ctx.beginPath(); ctx.arc(sx, sy, ar, 0, Math.PI * 2); ctx.clip();
    if (art) {
      const sc = Math.max((ar * 2) / art.width, (ar * 2) / art.height);
      ctx.drawImage(art, sx - art.width * sc / 2, sy - art.height * sc / 2, art.width * sc, art.height * sc);
    } else {
      ctx.fillStyle = '#0d0618'; ctx.fillRect(sx - ar, sy - ar, ar * 2, ar * 2);
    }
    ctx.restore();

    // ── Right panel: info ──
    const px = W * 0.62;

    // Name — large, bold
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.font = 'bold 46px sans-serif'; ctx.fillStyle = pal.text;
    ctx.fillText(fit(ctx, pokemon.name || 'Unknown Pokemon', 290), px, 200);
    ctx.shadowBlur = 0;

    // Pokédex number + type
    ctx.font = '20px sans-serif'; ctx.fillStyle = pal.muted;
    ctx.fillText('#' + String(id).padStart(3, '0') + '  ·  ' + dex.typeLabel(pokemon), px, 242);

    // Tier badge (rarity-colored pill)
    const tierW = 250, tierH = 56;
    const tx = px, ty = 276;
    ctx.beginPath(); ctx.roundRect(tx, ty, tierW, tierH, tierH / 2);
    ctx.fillStyle = pal.frame; ctx.fill();
    ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#0a0a0f';
    const tw = canvasKit.drawEmoji(ctx, tier.symbol, tx + 20, ty + tierH / 2, 26);
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(tier.label, tx + 26 + tw, ty + tierH / 2);

    // Catch instruction
    ctx.font = 'bold 26px sans-serif'; ctx.fillStyle = pal.text;
    ctx.fillText('Reply with its name to catch it!', px, 372);
    ctx.font = '20px sans-serif'; ctx.fillStyle = pal.muted;
    ctx.fillText('First correct reply wins · disappears after ' + Math.round(dex.DEFAULT_TTL_MS / 60000 / 60) + ' min', px, 406);

    // Rarity sparkles around the card
    ctx.font = '22px serif'; ctx.textAlign = 'center';
    const sparkles = ['✦', '✧', '★', '☆'];
    for (let i = 0; i < 14; i++) {
      const x = (i * 113 + 40) % (W - 80) + 40;
      const y = (i * 97 + 140) % (H - 120) + 40;
      ctx.globalAlpha = 0.35 + (i % 4) * 0.15;
      ctx.fillStyle = pal.frame;
      ctx.fillText(sparkles[i % sparkles.length], x, y);
    }
    ctx.globalAlpha = 1;

    // Bottom text: Level and rarity
    const level = dex.pokemonLevelByRarity ? dex.pokemonLevelByRarity(pokemon.rarity) : 5;
    ctx.textAlign = 'center'; ctx.font = 'bold 26px sans-serif'; ctx.fillStyle = '#FFFFFF';
    ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 8;
    ctx.fillText('Level ' + level + '  •  ' + String(pokemon.rarity || 'Unknown').toUpperCase(), W / 2, H - 56);
    ctx.shadowBlur = 0;

    // Footer
    ctx.textAlign = 'right'; ctx.font = '16px sans-serif'; ctx.fillStyle = pal.muted;
    ctx.fillText('iKON-BOT  ·  Pokédex #' + String(id).padStart(3, '0'), W - 34, H - 26);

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
        ? '😢 We will miss you around here.'
        : fit(ctx, threadName || `Thread ${threadID == null ? '' : threadID}`, ARRIVAL_W - 160),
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
  const W = 800, H = 650;
  const match = o.match != null ? o.match : 99;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Dreamy romantic gradient background ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a0a2e'); bg.addColorStop(0.25, '#2d1b5e'); bg.addColorStop(0.5, '#4a1f8c'); bg.addColorStop(0.75, '#2d1b5e'); bg.addColorStop(1, '#1a0a2e');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Bokeh lights (soft blurred circles) ──
    const bokehColors = ['#ff9ecf', '#c9a7ff', '#ffd6a5', '#b5e8ff', '#ff8ac8', '#a7c4ff'];
    for (let i = 0; i < 24; i++) {
      const x = (i * 137) % W, y = (i * 89) % H, r = 50 + (i % 5) * 20;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const c = bokehColors[i % bokehColors.length];
      g.addColorStop(0, c + '44'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ── Floating sparkling particles ──
    ctx.font = '22px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 40; i++) {
      ctx.globalAlpha = 0.35 + (i % 5) * 0.14;
      ctx.fillStyle = i % 2 === 0 ? '#ffd700' : '#ffffff';
      ctx.fillText(['✦', '✧', '★', '☆', '♥', '♡'][i % 6], (i * 107) % (W - 100) + 50, (i * 67) % (H - 140) + 70);
    }
    ctx.globalAlpha = 1;

    // ── Header section ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff1493'; ctx.shadowBlur = 24;
    ctx.font = 'italic bold 56px serif'; ctx.fillStyle = '#ffd700';
    ctx.fillText('♥ SOULMATES ♥', W / 2, 86);
    ctx.shadowBlur = 0;

    ctx.font = '26px serif'; ctx.fillStyle = '#ffebcd';
    ctx.fillStyle = '#fff5e6';
    ctx.fillText('✦ A match written in the stars ✦', W / 2, 122);

    // Golden divider
    const dg = ctx.createLinearGradient(150, 145, W - 150, 145);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.35, '#ffd700'); dg.addColorStop(0.5, '#fff'); dg.addColorStop(0.65, '#ffd700'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(150, 147); ctx.lineTo(W - 150, 147); ctx.stroke();

    // ── Avatars section ──
    const cy = 320, r = 110;
    const leftX = 240, rightX = W - 240;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left avatar - blue/pink gradient glow ring
    const leftGrad = ctx.createLinearGradient(leftX - r - 15, cy - r - 15, leftX + r + 15, cy + r + 15);
    leftGrad.addColorStop(0, '#667eea'); leftGrad.addColorStop(1, '#764ba2');
    ctx.save(); ctx.shadowColor = '#764ba2'; ctx.shadowBlur = 35;
    ctx.beginPath(); ctx.arc(leftX, cy, r + 10, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = leftGrad; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, cy, r, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      const img = await loadImage(leftBuf);
      if (img) {
        const sc = Math.max(220 / img.width, 220 / img.height);
        ctx.drawImage(img, leftX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
      } else {
        ctx.fillStyle = '#2d1b5e'; ctx.fillRect(leftX - r, cy - r, 220, 220);
      }
    } else {
      ctx.fillStyle = '#2d1b5e'; ctx.fillRect(leftX - r, cy - r, 220, 220);
    }
    ctx.restore();

    // Right avatar - pink/gold gradient glow ring
    const rightGrad = ctx.createLinearGradient(rightX - r - 15, cy - r - 15, rightX + r + 15, cy + r + 15);
    rightGrad.addColorStop(0, '#ff6b6b'); rightGrad.addColorStop(1, '#feca57');
    ctx.save(); ctx.shadowColor = '#feca57'; ctx.shadowBlur = 35;
    ctx.beginPath(); ctx.arc(rightX, cy, r + 10, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = rightGrad; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, cy, r, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      const img = await loadImage(rightBuf);
      if (img) {
        const sc = Math.max(220 / img.width, 220 / img.height);
        ctx.drawImage(img, rightX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
      } else {
        ctx.fillStyle = '#2d1b5e'; ctx.fillRect(rightX - r, cy - r, 220, 220);
      }
    } else {
      ctx.fillStyle = '#2d1b5e'; ctx.fillRect(rightX - r, cy - r, 220, 220);
    }
    ctx.restore();

    // ── Center connection heart ──
    const hx = W / 2, hy = cy;
    // Heart glow
    const hg = ctx.createRadialGradient(hx, hy, 0, hx, hy, 110);
    hg.addColorStop(0, 'rgba(255,25,148,0.45)'); hg.addColorStop(1, 'transparent');
    ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(hx, hy, 110, 0, Math.PI * 2); ctx.fill();

    // Heart shape
    ctx.save(); ctx.shadowColor = '#ff1744'; ctx.shadowBlur = 32; ctx.fillStyle = '#ff1744';
    ctx.beginPath();
    const s = 1.15;
    ctx.moveTo(hx, hy + 32 * s);
    ctx.bezierCurveTo(hx - 60 * s, hy - 8 * s, hx - 75 * s, hy - 58 * s, hx, hy - 28 * s);
    ctx.bezierCurveTo(hx + 75 * s, hy - 58 * s, hx + 60 * s, hy - 8 * s, hx, hy + 32 * s);
    ctx.fill(); ctx.restore();

    // Match percentage in center
    ctx.font = 'bold 32px sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6;
    ctx.fillText(match + '%', hx, hy - 4);
    ctx.font = 'bold 14px sans-serif'; ctx.fillText('MATCH', hx, hy + 16);
    ctx.shadowBlur = 0;

    // ── Flying decorative elements ──
    ctx.font = '20px serif';
    const flies = [
      { x: hx - 130, y: hy - 70, t: '✦' }, { x: hx + 125, y: hy - 65, t: '✧' },
      { x: hx - 110, y: hy + 60, t: '♥' }, { x: hx + 115, y: hy + 65, t: '★' },
      { x: hx - 150, y: hy + 10, t: '☆' }, { x: hx + 145, y: hy + 5, t: '♥' },
      { x: hx - 170, y: hy - 30, t: '✨' }, { x: hx + 165, y: hy - 25, t: '✨' },
    ];
    flies.forEach((f) => ctx.fillText(f.t, f.x, f.y));

    // ── Names section ──
    ctx.font = 'bold 30px sans-serif'; ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('✨ ' + (o.leftName || 'Your Name') + ' ✨', leftX, cy + r + 44);
    ctx.fillText('✨ ' + (o.rightName || 'Partner Name') + ' ✨', rightX, cy + r + 44);
    ctx.shadowBlur = 0;

    // ── Connection line between avatars ──
    const connGrad = ctx.createLinearGradient(leftX + r, cy, rightX - r, cy);
    connGrad.addColorStop(0, '#ff6b6b'); connGrad.addColorStop(0.5, '#feca57'); connGrad.addColorStop(1, '#764ba2');
    ctx.strokeStyle = connGrad; ctx.lineWidth = 4; ctx.setLineDash([15, 8]);
    ctx.beginPath(); ctx.moveTo(leftX + r + 8, cy); ctx.lineTo(rightX - r - 8, cy); ctx.stroke();
    ctx.setLineDash([]);

    // ── Footer section ──
    const fy = H - 100;
    const fdg = ctx.createLinearGradient(W / 3, fy - 20, W * 2 / 3, fy - 20);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ffd700'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 3, fy); ctx.lineTo(W * 2 / 3, fy); ctx.stroke();

    ctx.font = 'italic 20px serif'; ctx.fillStyle = '#ffd700';
    ctx.shadowColor = 'rgba(255,215,0,0.6)'; ctx.shadowBlur = 4;
    ctx.fillText(o.footer || '✨ Made with love by iKON BOT ✨', W / 2, fy + 30);
    ctx.shadowBlur = 0;

    ctx.font = '16px serif'; ctx.fillStyle = '#c9a7ff';
    ctx.fillText('• ── 🌹 ── •', W / 2, fy + 52);

    ctx.font = '18px serif'; ctx.fillStyle = '#ffebcd';
    ctx.fillText('💑 💖 🌹 💫 💑', W / 2, fy + 74);

    return await canvasKit.toBuffer(cv.canvas);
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

    // A comic-book gold backdrop with a cold blue accent for the "victim".
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#fff7ad'); bg.addColorStop(0.48, '#fbbf24'); bg.addColorStop(1, '#f97316');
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
	ctx.font='italic bold 44px Georgia'; ctx.fillStyle='#172554';
	ctx.fillText('You got slapped', W/2, 58);
	ctx.shadowBlur=0;

    // Golden divider.
    const dg = ctx.createLinearGradient(140, 88, 660, 88);
    dg.addColorStop(0,'transparent'); dg.addColorStop(0.3,'#2563eb'); dg.addColorStop(0.5,'#fff3b0'); dg.addColorStop(0.7,'#2563eb'); dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(140,88); ctx.lineTo(660,88); ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#1d4ed8'; ctx.fillText('That left a mark.', W/2, 100);

    // Avatars.
    const cy=260, r=70, leftX=190, rightX=610;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left shocked avatar (red ring).
    ctx.save(); ctx.shadowColor='#ef4444'; ctx.shadowBlur=24;
    ctx.beginPath(); ctx.arc(leftX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#ef4444'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX,cy,r,0,Math.PI*2); ctx.clip();
    if (leftBuf){ const img=await loadImage(leftBuf); if(img){ const sc=Math.max(140/img.width,140/img.height); ctx.drawImage(img,leftX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);} else { ctx.fillStyle='#2a2a44'; ctx.fillRect(leftX-r,cy-r,140,140);} }
    else { ctx.fillStyle='#2a2a44'; ctx.fillRect(leftX-r,cy-r,140,140);}
    ctx.restore();

    // Right slapper (blue ring).
    ctx.save(); ctx.shadowColor='#2563eb'; ctx.shadowBlur=24;
    ctx.beginPath(); ctx.arc(rightX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#2563eb'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX,cy,r,0,Math.PI*2); ctx.clip();
    if (rightBuf){ const img=await loadImage(rightBuf); if(img){ const sc=Math.max(140/img.width,140/img.height); ctx.drawImage(img,rightX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);} else { ctx.fillStyle='#2a2a44'; ctx.fillRect(rightX-r,cy-r,140,140);} }
    else { ctx.fillStyle='#2a2a44'; ctx.fillRect(rightX-r,cy-r,140,140);}
    ctx.restore();

    // Comic POW text.
    ctx.save(); ctx.translate(W/2, cy);
    ctx.font='bold 72px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.lineWidth=8; ctx.strokeStyle='#172554'; ctx.fillStyle='#fff7ad';
    ctx.strokeText('BONK!',0,-10); ctx.fillText('BONK!',0,-10);
    ctx.font='bold 36px sans-serif';     ctx.strokeStyle='#172554'; ctx.fillStyle='#fff';
    ctx.strokeText('EDITED!',0,40); ctx.fillText('EDITED!',0,40);
    ctx.restore();

    // Motion lines.
    ctx.strokeStyle='rgba(0,0,0,0.35)'; ctx.lineWidth=3;
    for (let i=0;i<6;i++){ ctx.beginPath(); ctx.moveTo(rightX-110, cy-30+i*12); ctx.lineTo(rightX-60, cy-30+i*12); ctx.stroke(); }


    // Names.
    ctx.font='bold 24px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText(fit(ctx, `PALM REVIEW: ${o.leftName || 'Someone'}`, 340), leftX, cy+r+36);
    ctx.fillText(fit(ctx, o.rightName || 'Someone', 260), rightX, cy+r+36);
    ctx.shadowBlur=0;

    // Footer.
    const fy = H - 50;
    const fdg = ctx.createLinearGradient(120, fy-20, 680, fy-20);
    fdg.addColorStop(0,'transparent'); fdg.addColorStop(0.5,'#2563eb'); fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(120, fy-20); ctx.lineTo(680, fy-20); ctx.stroke();
    ctx.font='bold 15px sans-serif'; ctx.fillStyle='#172554';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Cry about it. We are not your mom.', W/2, fy);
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

    const count = Number(o.memberCount) || 0;
    const ord = (n) => {
      const s = String(n);
      if (s.endsWith('11') || s.endsWith('12') || s.endsWith('13')) return s + 'th';
      if (s.endsWith('1')) return s + 'st';
      if (s.endsWith('2')) return s + 'nd';
      if (s.endsWith('3')) return s + 'rd';
      return s + 'th';
    };

    // ========== NAME + MEMBER INFO ==========
    const name = o.name || 'New Member';
    ctx.font = 'bold 40px sans-serif'; ctx.fillStyle = '#FFF3E0';
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Welcome, ' + name + '! 💖', cx, cy + ar + 50);
    ctx.shadowBlur = 0;

    ctx.font = '22px sans-serif'; ctx.fillStyle = '#FFE0B2';
    ctx.fillText(count ? 'You are our ' + ord(count) + ' member! ✨' : 'Welcome to the crew! ✨', cx, cy + ar + 86);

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

/** Profile card. A compact hunter dossier in midnight blue, cyan and violet. */
async function profileCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1200, H = 1000;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#081827');
    bg.addColorStop(0.48, '#111d3b');
    bg.addColorStop(1, '#21153c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    const aura = ctx.createRadialGradient(220, 320, 8, 220, 320, 470);
    aura.addColorStop(0, 'rgba(34,211,238,0.18)');
    aura.addColorStop(0.55, 'rgba(139,92,246,0.08)');
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 70; i++) {
      const x = (i * 149 + 31) % W;
      const y = (i * 97 + 17) % H;
      ctx.fillStyle = `rgba(173,230,255,${0.12 + (i % 4) * 0.05})`;
      ctx.beginPath();
      ctx.arc(x, y, i % 3 === 0 ? 1.8 : 1, 0, Math.PI * 2);
      ctx.fill();
    }
    cornerAccents(ctx, 18, 18, W - 36, H - 36, 28, '#22d3ee');
    glassPanel(ctx, 38, 34, W - 76, 100, 22, {
      fill: 'rgba(15,31,58,0.78)', stroke: 'rgba(103,232,249,0.35)', glow: '#22d3ee',
    });
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 38px sans-serif';
    ctx.fillStyle = '#f4fbff';
    ctx.fillText('HUNTER DOSSIER', 66, 76);
    ctx.font = '16px sans-serif';
    ctx.fillStyle = '#9db5d5';
    ctx.fillText('iKON CITY  /  PLAYER PROFILE', 68, 108);
    ctx.textAlign = 'right';
    ctx.font = 'bold 15px sans-serif';
    ctx.fillStyle = '#67e8f9';
    ctx.fillText('FIELD RECORD  •  ACTIVE', W - 66, 82);

    const name = String(o.name || 'Hunter');
    const uid = String(o.uid || '—');
    const level = Math.max(1, Number(o.level) || 1);
    const rank = String(o.rank || '—');
    const exp = Math.max(0, Number(o.exp) || 0);
    const need = Math.max(1, Number(o.expNeeded) || 1);

    glassPanel(ctx, 48, 158, 320, 528, 24, {
      fill: 'rgba(9,24,43,0.7)', stroke: 'rgba(34,211,238,0.25)', glow: 'rgba(34,211,238,0.3)',
    });
    const ax = 208, ay = 312, ar = 102;
    ctx.save();
    ctx.shadowColor = '#22d3ee';
    ctx.shadowBlur = 30;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 13, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(34,211,238,0.8)'; ctx.lineWidth = 8; ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.arc(ax, ay, ar + 5, 0, Math.PI * 2); ctx.clip();
    let pic = o.pic;
    if (!pic && o.api) {
      try { pic = await profile.picture(o.uid, o.api); } catch { pic = null; }
    }
    const img = pic ? await loadImage(pic) : null;
    if (img) {
      const scale = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
      ctx.drawImage(img, ax - img.width * scale / 2, ay - img.height * scale / 2, img.width * scale, img.height * scale);
    } else {
      ctx.fillStyle = '#172a4b';
      ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
      ctx.font = 'bold 72px sans-serif';
      ctx.fillStyle = '#dffaff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name.charAt(0).toUpperCase(), ax, ay);
    }
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 29px sans-serif';
    ctx.fillStyle = '#f4fbff';
    ctx.fillText(name, 208, 448, 276);
    ctx.font = '15px monospace';
    ctx.fillStyle = '#8ca8c9';
    ctx.fillText(`ID  ${uid}`, 208, 478, 276);
    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = '#c4b5fd';
    ctx.fillText(String(o.class || 'Unchosen'), 208, 512, 276);
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#f4d58d';
    ctx.fillText(`TITLES  ${String(o.titles || 'None yet')}`, 208, 546, 276);
    glassPanel(ctx, 68, 580, 280, 84, 15, {
      fill: 'rgba(139,92,246,0.12)', stroke: 'rgba(196,181,253,0.28)',
    });
    ctx.textAlign = 'left';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillStyle = '#c4b5fd';
    ctx.fillText('PERSONAL BIO', 84, 604);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = '#d9e5f5';
    const bio = String(o.bio || 'No bio set yet.');
    ctx.fillText(bio.length > 34 ? `${bio.slice(0, 33)}…` : bio, 84, 636, 250);

    const stats = [
      ['RANK', rank, '#fbbf24'], ['LEVEL', String(level), '#a78bfa'],
      ['K-CASH', `${String(o.money || '0')} K`, '#67e8f9'], ['MESSAGES', String(o.messages || '0'), '#60a5fa'],
      ['STAMINA', `${Number(o.stamina) || 0}/${Number(o.maxStamina) || 10}`, '#34d399'],
      ['PRESTIGE', String(Number(o.prestige) || 0), '#f0abfc'],
      ['INCOME BONUS', `${Number(o.incomeBonus) || 0}%`, '#fbbf24'], ['JOINED', String(o.joined || '—'), '#94a3b8'],
    ];
    const statX = 394, statY = 158, statW = 366, statH = 118, gapX = 20, gapY = 16;
    stats.forEach(([label, value, accent], i) => {
      const x = statX + (i % 2) * (statW + gapX);
      const y = statY + Math.floor(i / 2) * (statH + gapY);
      glassPanel(ctx, x, y, statW, statH, 18, {
        fill: 'rgba(13,29,51,0.72)', stroke: `${accent}55`,
      });
      ctx.fillStyle = accent;
      roundRect(ctx, x + 18, y + 19, 5, statH - 38, 2);
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillStyle = '#9eb2cd';
      ctx.fillText(label, x + 38, y + 37);
      ctx.font = 'bold 25px sans-serif';
      ctx.fillStyle = '#f4fbff';
      ctx.fillText(String(value), x + 38, y + 77, statW - 58);
    });

    ctx.textAlign = 'left';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillStyle = '#9db5d5';
    ctx.fillText('SKILL PATHS', 52, 721);
    const farm = Number(o.farmLevel || o.farmLvl || 1);
    const mine = Number(o.mineLevel || o.mineLvl || 1);
    const fish = Number(o.fishLevel || o.fishLvl || 1);
    const hunt = Number(o.huntLevel || o.huntLvl || 1);
    const gta  = Number(o.gtaLevel || o.gtaLvl || 1);
    const cats = [
      ['FARM', farm, '#34d399'], ['MINE', mine, '#a5b4fc'], ['FISH', fish, '#67e8f9'],
      ['HUNT', hunt, '#fbbf24'], ['CITY', gta, '#fb7185'],
    ];
    const catW = 210, catGap = 19;
    cats.forEach(([label, value, accent], i) => {
      const x = 48 + i * (catW + catGap);
      glassPanel(ctx, x, 738, catW, 76, 16, {
        fill: 'rgba(14,31,55,0.74)', stroke: `${accent}66`,
      });
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillStyle = accent;
      ctx.fillText(label, x + 20, 760);
      ctx.font = 'bold 25px sans-serif';
      ctx.fillStyle = '#f4fbff';
      ctx.fillText(`LV ${value}`, x + 20, 789);
    });

    glassPanel(ctx, 48, 832, W - 96, 106, 20, {
      fill: 'rgba(9,24,43,0.74)', stroke: 'rgba(103,232,249,0.25)',
    });
    const xpPct = Math.min(1, exp / need);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px sans-serif';
    ctx.fillStyle = '#67e8f9';
    ctx.fillText(`LEVEL ${level} PROGRESS  •  ${String(o.nextTitle || '—')}`, 72, 858, 1020);
    const xpX = 72, xpY = 884, xpW = 1056, xpH = 15;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    roundRect(ctx, xpX, xpY, xpW, xpH, 8); ctx.fill();
    const xg = ctx.createLinearGradient(xpX, 0, xpX + xpW, 0);
    xg.addColorStop(0, '#22d3ee'); xg.addColorStop(0.58, '#818cf8'); xg.addColorStop(1, '#c084fc');
    ctx.fillStyle = xg;
    if (xpPct > 0) {
      roundRect(ctx, xpX, xpY, Math.max(12, xpW * xpPct), xpH, 8);
      ctx.fill();
    }
    ctx.font = '13px sans-serif';
    ctx.fillStyle = '#b6c8df';
    const remaining = Math.max(0, Number(o.remainingXP) || 0);
    const lifetime = Math.max(0, Number(o.lifetimeXP) || 0);
    ctx.fillText(`${exp.toLocaleString()} / ${need.toLocaleString()} XP   •   ${remaining.toLocaleString()} to next   •   ${lifetime.toLocaleString()} lifetime`, xpX, 920, 850);
    ctx.textAlign = 'right';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillStyle = '#e9d5ff';
    ctx.fillText(`${Math.round(xpPct * 100)}%`, xpX + xpW, 920);

    const fy = 974;
    const fdg = ctx.createLinearGradient(180, fy, 1020, fy);
    fdg.addColorStop(0, 'rgba(34,211,238,0)'); fdg.addColorStop(0.5, '#22d3ee'); fdg.addColorStop(1, 'rgba(192,132,252,0)');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(180, fy); ctx.lineTo(1020, fy); ctx.stroke();
    ctx.font = '13px sans-serif'; ctx.fillStyle = '#8299b7'; ctx.textAlign = 'center';
    ctx.fillText(`iKON HUNTER RECORD  •  ${String(o.story || '')}`, W / 2, 987, 1080);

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
      ctx.fillStyle = '#a78bfa';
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
 * Pet leaderboard card. 1000x1350, indigo-and-teal dragon pit aesthetic.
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

    // Deep indigo-to-teal dragon pit, separated from the wanted board palette.
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#08142e');
    bg.addColorStop(0.32, '#163d49');
    bg.addColorStop(0.72, '#17233c');
    bg.addColorStop(1, '#07121f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const pitGlow = ctx.createRadialGradient(500, 370, 10, 500, 370, 520);
    pitGlow.addColorStop(0, 'rgba(45,212,191,0.13)');
    pitGlow.addColorStop(0.5, 'rgba(99,102,241,0.08)');
    pitGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = pitGlow;
    ctx.fillRect(0, 0, W, H);

    // Quiet star field with teal sparkles.
    for (let i = 0; i < 70; i++) {
      const x = (i * 137 + (i % 7) * 23) % W;
      const y = (i * 89 + (i % 5) * 17) % H;
      const r = (i % 3) * 0.6 + 0.8;
      ctx.fillStyle = i % 4 === 0 ? 'rgba(94,234,212,0.55)' : 'rgba(226,243,255,0.24)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Neon grid
    ctx.strokeStyle = 'rgba(94,234,212,0.045)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 45) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#5eead4'; ctx.shadowBlur = 24;
    ctx.font = 'bold 56px serif';
    ctx.fillStyle = '#a7f3d0';
    ctx.fillText('🐉 THE DRAGON PIT', W / 2, 80);
    ctx.shadowBlur = 0;

    ctx.font = '24px serif';
    ctx.fillStyle = '#c7d2fe';
    ctx.fillText('iKON CITY PET PIT LEADERBOARD — Top 10 Strongest Pets', W / 2, 116);

    const hg = ctx.createLinearGradient(200, 136, 800, 136);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#5eead4'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 138); ctx.lineTo(800, 138); ctx.stroke();

    // Fetch owner avatars and names
    const pics = o.api ? await Promise.all(o.rows.map((row) => profile.fetchPicture(row.ownerUid, o.api))) : o.rows.map(() => null);
    const ownerNames = await Promise.all(o.rows.map((row) => realName({ uid: row.ownerUid, name: row.ownerName || '' }, o.api)));

    // ========== TOP 3 - PODIUM ==========
    const top3 = o.rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 270, radius: 100, ring: '#5eead4', ringWidth: 10, glow: 34, medal: '👑', label: 'CHAMPION', podiumY: 470, podiumH: 64 },
      { x: 260, y: 320, radius: 84, ring: '#c7d2fe', ringWidth: 7, glow: 28, medal: '🥈', label: 'RUNNER-UP', podiumY: 520, podiumH: 44 },
      { x: 740, y: 320, radius: 84, ring: '#fbbf24', ringWidth: 7, glow: 28, medal: '🥉', label: 'BRONZE', podiumY: 520, podiumH: 44 },
    ];

    const podiumPanels = [
      { x: 380, y: 160, w: 240, h: 410, accent: '#5eead4' },   // Champion panel (center)
      { x: 160, y: 220, w: 200, h: 340, accent: '#c7d2fe' },   // Runner-up panel (left)
      { x: 640, y: 220, w: 200, h: 340, accent: '#fbbf24' },   // Bronze panel (right)
    ];
    podiumPanels.forEach((p) => glassPanel(ctx, p.x, p.y, p.w, p.h, 24, {
      fill: 'rgba(7,20,39,0.54)', stroke: `${p.accent}55`, glow: `${p.accent}24`,
    }));

    for (let i = 0; i < 3; i++) {
      const row = top3[i];
      if (!row) continue;
      const pos = podiumPositions[i];

      // Owner avatar with glowing ring
      ctx.save();
      ctx.shadowColor = pos.ring; ctx.shadowBlur = pos.glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pos.radius + pos.ringWidth + 4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${hexToRgb(pos.ring)},0.14)`;
      ctx.fill();
      ctx.restore();

      await drawAvatar(ctx, pics[i], pos.x, pos.y, pos.radius * 2, null, pos.ring);

      // Pet name
      ctx.font = 'bold 26px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 7;
      ctx.fillText(`${row.pet.emoji || '🐉'} ${row.pet.name}`, pos.x, pos.y + pos.radius + 20, 250);
      ctx.shadowBlur = 0;

      // Power
      ctx.font = 'bold 24px serif';
      ctx.fillStyle = '#5eead4';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`⚡ ${(row.power || 0).toLocaleString('en-US')} Power`, pos.x, pos.y + pos.radius + 45);

      // Owner name
      ctx.font = '18px sans-serif';
      ctx.fillStyle = '#a5bed0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`by ${ownerNames[i]}`, pos.x, pos.y + pos.radius + 68, 230);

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
    let rowY = 600;
    const rowHeight = 76;
    const rowGap = 16;

    // Section divider
    const dg = ctx.createLinearGradient(100, rowY - 10, 900, rowY - 10);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#5eead4'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(100, rowY - 6); ctx.lineTo(900, rowY - 6); ctx.stroke();

    ctx.font = 'bold 21px serif';
    ctx.fillStyle = '#5eead4';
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

      ctx.strokeStyle = 'rgba(94,234,212,0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Rank number
      ctx.font = 'bold 26px serif';
      ctx.fillStyle = i < 2 ? '#fbbf24' : '#5eead4';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(row.rank), 110, y + rh / 2);

      // Small avatar
      const avatarX = 195, avatarY = y + rh / 2, avatarDia = 52;
      await drawAvatar(ctx, pics[3 + i], avatarX, avatarY, avatarDia, null, '#5eead4');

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
      ctx.fillStyle = '#a5bed0';
      ctx.fillText(`Lv ${row.pet.level || 1}`, 305, y + rh / 2 + 16);

      // Power (right aligned)
      ctx.font = 'bold 20px serif';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'right';
      ctx.fillText(`⚡ ${(row.power || 0).toLocaleString('en-US')}`, 910, y + rh / 2 - 2);

      // Owner name (right aligned, under power)
      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#a5bed0';
      ctx.fillText(`by ${ownerNames[3 + i]}`, 910, y + rh / 2 + 16);
    }

    // ========== FOOTER ==========
    const fy = H - 44;
    const fdg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#5eead4'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '15px serif';
    ctx.fillStyle = '#a5bed0';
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
 * Most Wanted card. 1000x1450, midnight-blue warrant board with a neon-red
 * alert header, bounty summary, three featured hunters and a ranked warrant roll.
 *
 * Rows: { rank, uid, name, stars (0-5), bounty (number), since (string) }
 */
async function mostWantedCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1450;
  const rows = Array.isArray(o.rows) ? o.rows.slice(0, 10) : [];
  if (!rows.length) return null;
  try {
    const made = canvasKit.create(W, H);
    if (!made) return null;
    const { canvas, ctx } = made;

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#07111f');
    bg.addColorStop(0.42, '#151b32');
    bg.addColorStop(0.72, '#24152a');
    bg.addColorStop(1, '#070d18');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const alarm = ctx.createRadialGradient(500, 420, 10, 500, 420, 630);
    alarm.addColorStop(0, 'rgba(239,68,68,0.12)');
    alarm.addColorStop(0.5, 'rgba(56,189,248,0.055)');
    alarm.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = alarm;
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 5; i += 1) {
      ctx.beginPath();
      ctx.arc(500, 415, 150 + i * 78, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(56,189,248,${0.065 - i * 0.009})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    for (let i = 0; i < 90; i += 1) {
      const x = (i * 137 + (i % 7) * 23) % W;
      const y = (i * 89 + (i % 5) * 17) % H;
      const r = i % 6 === 0 ? 2 : 1;
      ctx.fillStyle = i % 4 === 0 ? 'rgba(248,113,113,0.5)' : 'rgba(186,230,253,0.2)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    ctx.strokeStyle = 'rgba(148,163,184,0.045)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 45) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    cornerAccents(ctx, 18, 18, W - 36, H - 36, 22, '#fb7185');

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('I K O N   C I T Y   /   CENTRAL WARRANT BUREAU', W / 2, 38);
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 28;
    ctx.font = 'bold 58px sans-serif';
    ctx.fillStyle = '#fff1f2';
    ctx.fillText('🚨 MOST WANTED 🚨', W / 2, 84);
    ctx.shadowBlur = 0;

    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText('ACTIVE WARRANTS  •  BOUNTY & HEAT INDEX', W / 2, 124);

    const hg = ctx.createLinearGradient(110, 148, 890, 148);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.45, '#38bdf8');
    hg.addColorStop(0.55, '#fb7185'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(110, 148); ctx.lineTo(890, 148); ctx.stroke();

    const pics = await Promise.all(rows.map((r) => profile.picture(r.uid, o.api)));
    const ownerNames = await Promise.all(rows.map((r) => realName(r, o.api)));
    const starsOf = (n) => '★'.repeat(Math.max(0, Math.min(5, Number(n) || 0)))
      + '☆'.repeat(Math.max(0, 5 - Number(n || 0)));
    const totalBounty = rows.reduce((sum, row) => sum + (Number(row.bounty) || 0), 0);
    const hottest = Math.max(0, ...rows.map((row) => Number(row.stars) || 0));
    const summaries = [
      ['ACTIVE WARRANTS', `${rows.length} HUNTERS`, '🚨'],
      ['TOTAL BOUNTY', `${totalBounty.toLocaleString('en-US')} K-Cash`, '💰'],
      ['CITY ALERT', `${hottest} / 5 STARS`, '⭐'],
    ];
    for (let i = 0; i < summaries.length; i += 1) {
      const x = 55 + i * 300;
      glassPanel(ctx, x, 164, 290, 68, 14, {
        fill: 'rgba(15,23,42,0.72)',
        stroke: i === 1 ? 'rgba(250,204,21,0.32)' : 'rgba(125,211,252,0.25)',
        glow: i === 1 ? 'rgba(250,204,21,0.12)' : null,
      });
      ctx.textAlign = 'left';
      ctx.font = '24px sans-serif';
      ctx.fillStyle = i === 1 ? '#facc15' : '#7dd3fc';
      ctx.fillText(summaries[i][2], x + 20, 198);
      ctx.font = '11px sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(summaries[i][0], x + 56, 185);
      ctx.font = 'bold 17px sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(summaries[i][1], x + 56, 207);
    }

    // ========== TOP 3 - PODIUM ==========
    const top3 = rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 388, radius: 82, ring: '#facc15', glow: 34, medal: '👑', label: 'WARRANT LEADER', podiumY: 582 },
      { x: 205, y: 397, radius: 64, ring: '#38bdf8', glow: 24, medal: '🥈', label: 'HIGH ALERT', podiumY: 572 },
      { x: 795, y: 397, radius: 64, ring: '#fb7185', glow: 24, medal: '🥉', label: 'ON THE RADAR', podiumY: 572 },
    ];

    const wantedPanels = [
      { x: 350, y: 252, w: 300, h: 366, accent: '#facc15' },
      { x: 55, y: 262, w: 300, h: 356, accent: '#38bdf8' },
      { x: 645, y: 262, w: 300, h: 356, accent: '#fb7185' },
    ];
    wantedPanels.forEach((p) => glassPanel(ctx, p.x, p.y, p.w, p.h, 24, {
      fill: 'rgba(8,15,28,0.7)', stroke: `${p.accent}66`, glow: `${p.accent}20`,
    }));

    for (let i = 0; i < Math.min(3, top3.length); i += 1) {
      const row = top3[i];
      const pos = podiumPositions[i];

      ctx.save();
      ctx.shadowColor = pos.ring; ctx.shadowBlur = pos.glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pos.radius + 10, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${hexToRgb(pos.ring)},0.16)`;
      ctx.fill();
      ctx.restore();

      await drawAvatar(ctx, pics[i], pos.x, pos.y, pos.radius * 2, null, pos.ring);

      ctx.font = 'bold 19px sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 5;
      ctx.fillText(fit(ctx, ownerNames[i] || `Hunter ${String(row.uid || '').slice(-4)}`, 260), pos.x, pos.y + pos.radius + 24);
      ctx.shadowBlur = 0;

      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#facc15';
      ctx.fillText(starsOf(row.stars), pos.x, pos.y + pos.radius + 49);

      ctx.font = 'bold 17px sans-serif';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`💰 ${Number(row.bounty || 0).toLocaleString('en-US')} K-Cash`, pos.x, pos.y + pos.radius + 74);

      ctx.font = '40px sans-serif';
      ctx.fillStyle = pos.ring;
      ctx.fillText(pos.medal, pos.x, pos.y - pos.radius - 20);

      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = '12px sans-serif';
      ctx.fillText(`WANTED SINCE ${String(row.since || '—').toUpperCase()}`, pos.x, pos.y + pos.radius + 95);

      ctx.fillStyle = pos.ring;
      const podiumW = 250, podiumH = 28;
      const podiumX = pos.x - podiumW / 2;
      roundRect(ctx, podiumX, pos.podiumY, podiumW, podiumH, 12);
      ctx.fill();
      ctx.fillStyle = '#0b1220';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(pos.label, pos.x, pos.podiumY + podiumH / 2);
    }

    // ========== RANKS 4-10 - LIST ROWS ==========
    const ranks = rows.slice(3, 10);
    let rowY = 675;
    const rowHeight = 78;
    const rowGap = 14;

    const dg = ctx.createLinearGradient(100, rowY - 12, 900, rowY - 12);
    dg.addColorStop(0, 'transparent'); dg.addColorStop(0.5, '#38bdf8'); dg.addColorStop(1, 'transparent');
    ctx.strokeStyle = dg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(100, rowY - 8); ctx.lineTo(900, rowY - 8); ctx.stroke();

    ctx.font = 'bold 20px sans-serif';
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'left';
    ctx.fillText('🔎 RANKS 4–10', 60, rowY - 29);

    for (let i = 0; i < ranks.length; i++) {
      const row = ranks[i];
      const y = rowY + i * (rowHeight + rowGap);

      ctx.fillStyle = i % 2 === 0 ? 'rgba(15,23,42,0.76)' : 'rgba(30,41,59,0.62)';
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

      ctx.strokeStyle = i % 2 === 0 ? 'rgba(56,189,248,0.22)' : 'rgba(248,113,113,0.2)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = 'bold 28px serif';
      ctx.fillStyle = i < 2 ? '#facc15' : '#7dd3fc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(row.rank), 112, y + rowHeight / 2);

      await drawAvatar(ctx, pics[3 + i], 196, y + rowHeight / 2, 54, row.uid, '#38bdf8');

      ctx.font = '24px sans-serif';
      ctx.fillStyle = '#fb7185';
      ctx.textAlign = 'left';
      ctx.fillText('🚨', 268, y + rowHeight / 2 - 4);

      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(fit(ctx, ownerNames[3 + i] || `Hunter ${String(row.uid || '').slice(-4)}`, 470), 306, y + rowHeight / 2 - 8);

      ctx.font = '15px sans-serif';
      ctx.fillStyle = '#facc15';
      ctx.fillText(`HEAT  ${starsOf(row.stars)}`, 306, y + rowHeight / 2 + 18);
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(`SINCE ${String(row.since || '—').toUpperCase()}`, 560, y + rowHeight / 2 + 18);

      ctx.font = 'bold 20px serif';
      ctx.fillStyle = '#fde68a';
      ctx.textAlign = 'right';
      ctx.fillText(`💰 ${Number(row.bounty || 0).toLocaleString('en-US')} K-Cash`, 930, y + rowHeight / 2 + 2);
    }

    // ========== FOOTER ==========
    const fy = H - 46;
    const fdg = ctx.createLinearGradient(200, fy - 20, 800, fy - 20);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#38bdf8'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();

    ctx.font = '16px serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.fillText('🚨 HEAT COOLS 1 STAR / MIN  •  !GTABRIBE CLEARS ALL HEAT  •  STAY OFF THE GRID', W / 2, fy + 14);

    return canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] mostWantedCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Coin leaderboard card. 1000x1500, premium mint-and-gold aesthetic.
 * Top 10 premium coin holders with owner avatars, coin emojis and balances.
 * Rows: { rank, uid, name, coin }
 */
async function coinLeaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1500;
  const rows = Array.isArray(o.rows) ? o.rows.slice(0, 10) : [];
  if (!rows.length) return null;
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
    ctx.font = 'bold 58px serif';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('💎 MINT MASTERS 💎', W / 2, 78);
    ctx.shadowBlur = 0;

    ctx.font = '20px serif';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('THE PREMIUM LEDGER  •  TOP 10 COIN HOLDERS', W / 2, 112);

    const hg = ctx.createLinearGradient(200, 138, 800, 138);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#ffd700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 138); ctx.lineTo(800, 138); ctx.stroke();

    const totalCoins = rows.reduce((sum, row) => sum + (Number(row.coin) || 0), 0);
    const summary = [
      ['RANKED HOLDERS', String(rows.length)],
      ['TOP 10 COINS', totalCoins.toLocaleString('en-US')],
      ['MINT VALUE', `${(totalCoins * 10000).toLocaleString('en-US')} K`],
    ];
    for (let i = 0; i < summary.length; i += 1) {
      const x = 60 + i * 300;
      glassPanel(ctx, x, 158, 280, 72, 14, {
        fill: 'rgba(255,215,0,0.07)',
        stroke: 'rgba(255,215,0,0.28)',
        glow: i === 1 ? 'rgba(255,215,0,0.2)' : null,
      });
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '13px sans-serif';
      ctx.fillStyle = '#cbb789';
      ctx.fillText(summary[i][0], x + 140, 179);
      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#ffd700';
      ctx.fillText(summary[i][1], x + 140, 207);
    }

    // Fetch avatars
    const pics = o.api ? await Promise.all(rows.map((row) => profile.picture(row.uid, o.api))) : rows.map(() => null);

    // ========== TOP 3 - PODIUM ==========
    const top3 = rows.slice(0, 3);
    const podiumPositions = [
      { x: 500, y: 430, radius: 96, ring: '#ffd700', ringWidth: 11, glow: 36, medal: '👑', label: 'MINT SOVEREIGN', podiumY: 640, podiumH: 70 },
      { x: 250, y: 460, radius: 78, ring: '#c0c0c0', ringWidth: 8, glow: 28, medal: '🥈', label: 'SILVER VAULT', podiumY: 660, podiumH: 60 },
      { x: 750, y: 460, radius: 78, ring: '#cd7f32', ringWidth: 8, glow: 28, medal: '🥉', label: 'GOLD BARON', podiumY: 660, podiumH: 60 },
    ];

    for (let i = 0; i < 3; i++) {
      const row = top3[i];
      if (!row) continue;
      const pos = podiumPositions[i];

      // Giant coin emoji above avatar
      ctx.font = '80px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🪙', pos.x, pos.y - pos.radius - 58);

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
    const ranks = rows.slice(3, 10);
    let rowY = 752;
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
 * Tournament wealth ladder. 1000x1400 with a champions podium and ranked
 * hunter cards.
 * Rows: { rank, uid, name, balance, level }
 */
async function tournamentLeaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 1400;
  const rows = Array.isArray(o.rows) ? o.rows.slice(0, 10) : [];
  if (!rows.length) return null;

  try {
    const made = canvasKit.create(W, H);
    if (!made) return null;
    const { canvas, ctx } = made;
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#071a31');
    bg.addColorStop(0.45, '#102a4a');
    bg.addColorStop(1, '#120b2e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < 64; i += 1) {
      const x = (i * 173 + 29) % W;
      const y = (i * 113 + 17) % H;
      ctx.fillStyle = `rgba(116,219,255,${0.12 + (i % 4) * 0.07})`;
      ctx.beginPath();
      ctx.arc(x, y, i % 5 === 0 ? 2.5 : 1.2, 0, Math.PI * 2);
      ctx.fill();
    }

    cornerAccents(ctx, 20, 20, W - 40, H - 40, 24, '#52d7ff');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 22;
    ctx.font = 'bold 54px sans-serif';
    ctx.fillStyle = '#f3fbff';
    ctx.fillText('🏆 CHAMPIONS CIRCUIT', W / 2, 68);
    ctx.shadowBlur = 0;
    ctx.font = '19px sans-serif';
    ctx.fillStyle = '#93dfff';
    ctx.fillText('TOURNAMENT WEALTH LADDER  •  WALLET + VAULT', W / 2, 108);

    const total = rows.reduce((sum, row) => sum + (Number(row.balance) || 0), 0);
    const summaries = [
      ['HUNTERS ON THE LADDER', String(rows.length)],
      ['TOTAL WEALTH', `${total.toLocaleString('en-US')} K`],
      ['CIRCUIT LEADER', fit(ctx, rows[0].name || 'Unknown Hunter', 220)],
    ];
    for (let i = 0; i < summaries.length; i += 1) {
      const x = 55 + i * 300;
      glassPanel(ctx, x, 142, 280, 72, 14, {
        fill: 'rgba(56,189,248,0.07)',
        stroke: 'rgba(125,211,252,0.28)',
        glow: i === 0 ? 'rgba(56,189,248,0.18)' : null,
      });
      ctx.font = '12px sans-serif';
      ctx.fillStyle = '#a6cce0';
      ctx.fillText(summaries[i][0], x + 140, 162);
      ctx.font = 'bold 19px sans-serif';
      ctx.fillStyle = i === 2 ? '#facc15' : '#e0f7ff';
      ctx.fillText(summaries[i][1], x + 140, 190);
    }

    const pics = await Promise.all(rows.map((row) => row.uid
      ? profile.picture(row.uid, o.api)
      : null));
    const podium = [
      { x: 500, y: 355, radius: 86, color: '#ffd166', medal: '👑', tag: 'CHAMPION', baseY: 555 },
      { x: 245, y: 385, radius: 70, color: '#cbd5e1', medal: '🥈', tag: 'FINALIST', baseY: 570 },
      { x: 755, y: 385, radius: 70, color: '#d18a54', medal: '🥉', tag: 'CONTENDER', baseY: 570 },
    ];
    for (let i = 0; i < Math.min(3, rows.length); i += 1) {
      const row = rows[i];
      const place = podium[i];
      ctx.save();
      ctx.shadowColor = place.color;
      ctx.shadowBlur = 24;
      ctx.beginPath();
      ctx.arc(place.x, place.y, place.radius + 12, 0, Math.PI * 2);
      ctx.strokeStyle = place.color;
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.restore();
      await drawAvatar(ctx, pics[i], place.x, place.y, place.radius * 2, row.uid, place.color);

      ctx.font = '35px sans-serif';
      ctx.fillStyle = place.color;
      ctx.fillText(place.medal, place.x, place.y - place.radius - 26);
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#f8fbff';
      ctx.fillText(fit(ctx, row.name || 'Unknown Hunter', 230), place.x, place.y + place.radius + 27);
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText(`${(Number(row.balance) || 0).toLocaleString('en-US')} K`, place.x, place.y + place.radius + 54);
      ctx.font = 'bold 14px sans-serif';
      ctx.fillStyle = place.color;
      roundRect(ctx, place.x - 91, place.baseY, 182, 38, 12);
      ctx.fill();
      ctx.fillStyle = '#071a31';
      ctx.fillText(place.tag, place.x, place.baseY + 20);
    }

    const rest = rows.slice(3);
    const maxBalance = Math.max(1, ...rows.map((row) => Number(row.balance) || 0));
    for (let i = 0; i < rest.length; i += 1) {
      const row = rest[i];
      const y = 650 + i * 88;
      glassPanel(ctx, 54, y, 892, 76, 15, {
        fill: i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(56,189,248,0.065)',
        stroke: 'rgba(125,211,252,0.16)',
      });
      ctx.textAlign = 'left';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#facc15';
      ctx.fillText(`#${row.rank || i + 4}`, 80, y + 27);
      await drawAvatar(ctx, pics[i + 3], 152, y + 38, 50, row.uid, '#38bdf8');
      ctx.font = 'bold 19px sans-serif';
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(fit(ctx, row.name || 'Unknown Hunter', 330), 194, y + 26);
      ctx.font = '13px sans-serif';
      ctx.fillStyle = '#93a9c1';
      ctx.fillText(`LEVEL ${Number(row.level) || 1}  •  CIRCUIT POSITION`, 194, y + 52);

      const barX = 565, barY = y + 34, barW = 170;
      roundRect(ctx, barX, barY, barW, 8, 4);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fill();
      const fillW = Math.max(0, barW * ((Number(row.balance) || 0) / maxBalance));
      if (fillW > 0) {
        roundRect(ctx, barX, barY, fillW, 8, 4);
        const bar = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        bar.addColorStop(0, '#38bdf8');
        bar.addColorStop(1, '#facc15');
        ctx.fillStyle = bar;
        ctx.fill();
      }
      ctx.textAlign = 'right';
      ctx.font = 'bold 19px sans-serif';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`${(Number(row.balance) || 0).toLocaleString('en-US')} K`, 920, y + 38);
    }

    ctx.textAlign = 'center';
    ctx.font = '15px sans-serif';
    ctx.fillStyle = '#9db5ce';
    ctx.fillText('⚔️ Win events • Grow your vault • Claim the crown', W / 2, H - 32);
    return canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] tournamentLeaderboardCard failed: ${err.message}`);
    return null;
  }
}


/**
 * Chat activity leaderboard. Six metric panels share one card; repeat podium
 * appearances earn a chat MVP badge.
 */
async function chatStatsLeaderboardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1200, H = 1620;
  const metrics = Array.isArray(o.metrics) ? o.metrics.slice(0, 6) : [];
  if (!metrics.length) return null;

  try {
    const made = canvasKit.create(W, H);
    if (!made) return null;
    const { canvas, ctx } = made;
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#170b2e');
    bg.addColorStop(0.46, '#24113b');
    bg.addColorStop(1, '#091a30');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < 80; i += 1) {
      const x = (i * 149 + 31) % W;
      const y = (i * 97 + 17) % H;
      ctx.fillStyle = `rgba(196,181,253,${0.08 + (i % 4) * 0.04})`;
      ctx.beginPath();
      ctx.arc(x, y, i % 7 === 0 ? 2.2 : 1, 0, Math.PI * 2);
      ctx.fill();
    }
    cornerAccents(ctx, 20, 20, W - 40, H - 40, 22, '#c4b5fd');

    const honors = new Map();
    for (const metric of metrics) {
      (metric.rows || []).slice(0, 3).forEach((row, index) => {
        const key = String(row.uid || row.name || '');
        if (!key) return;
        const item = honors.get(key) || { name: row.name || 'Hunter', points: 0, podiums: 0 };
        item.name = row.name || item.name;
        item.points += 3 - index;
        item.podiums += 1;
        honors.set(key, item);
      });
    }
    const mvp = [...honors.values()].sort((a, b) => b.points - a.points || b.podiums - a.podiums)[0];

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#c4b5fd';
    ctx.shadowBlur = 22;
    ctx.font = 'bold 52px sans-serif';
    ctx.fillStyle = '#f5f3ff';
    ctx.fillText('📊 THIS CHAT, JUDGED', W / 2, 70);
    ctx.shadowBlur = 0;
    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#c4b5fd';
    ctx.fillText(`${fit(ctx, o.chatName || 'CHAT HALL OF FAME', 520)}  •  SIX WAYS TO MAKE YOUR MARK`, W / 2, 110);

    const stats = [
      ['CHAT LEVEL', String(Number(o.chatLevel) || 1)],
      ['MESSAGES', (Number(o.messageCount) || 0).toLocaleString('en-US')],
      ['CHAT MVP', mvp ? `${fit(ctx, mvp.name, 185)} · ${mvp.podiums} boards` : '—'],
    ];
    for (let i = 0; i < stats.length; i += 1) {
      const x = 50 + i * 370;
      glassPanel(ctx, x, 140, 350, 76, 15, {
        fill: 'rgba(196,181,253,0.07)',
        stroke: 'rgba(196,181,253,0.25)',
        glow: i === 2 ? 'rgba(250,204,21,0.18)' : null,
      });
      ctx.font = '12px sans-serif';
      ctx.fillStyle = '#b9a9d5';
      ctx.fillText(stats[i][0], x + 175, 160);
      ctx.font = i === 2 ? 'bold 17px sans-serif' : 'bold 21px sans-serif';
      ctx.fillStyle = i === 2 ? '#fde68a' : '#f5f3ff';
      ctx.fillText(stats[i][1], x + 175, 190);
    }

    const uniqueUids = [...new Set(metrics.flatMap((metric) => (metric.rows || [])
      .slice(0, 3)
      .map((row) => String(row.uid || ''))
      .filter(Boolean)))];
    const avatarPairs = await Promise.all(uniqueUids.map(async (uid) => [
      uid,
      await profile.picture(uid, o.api),
    ]));
    const avatarByUid = new Map(avatarPairs);
    const colors = ['#fbbf24', '#38bdf8', '#fb7185', '#a78bfa', '#34d399', '#f97316'];

    for (let i = 0; i < metrics.length; i += 1) {
      const metric = metrics[i];
      const col = i % 2;
      const line = Math.floor(i / 2);
      const x = 48 + col * 564;
      const y = 248 + line * 438;
      const accent = colors[i];
      glassPanel(ctx, x, y, 540, 410, 20, {
        fill: 'rgba(255,255,255,0.045)',
        stroke: `${accent}66`,
        glow: i === 0 ? `${accent}22` : null,
      });
      ctx.textAlign = 'left';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = accent;
      ctx.fillText(`${metric.emoji || '◆'}  ${fit(ctx, metric.title || 'CATEGORY', 410)}`, x + 24, y + 38);
      ctx.font = '11px sans-serif';
      ctx.fillStyle = '#9e91b6';
      ctx.fillText('TOP THREE IN THIS CHAT', x + 26, y + 66);
      const rows = (metric.rows || []).slice(0, 3);
      const maxValue = Math.max(1, ...rows.map((row) => Number(row.value) || 0));
      if (!rows.length) {
        ctx.font = '16px sans-serif';
        ctx.fillStyle = '#b8aacd';
        ctx.fillText('No activity recorded yet', x + 26, y + 150);
      }
      for (let j = 0; j < rows.length; j += 1) {
        const row = rows[j];
        const cy = y + 125 + j * 86;
        const pic = avatarByUid.get(String(row.uid || '')) || null;
        await drawAvatar(ctx, pic, x + 55, cy, 48, row.uid, accent);
        ctx.textAlign = 'left';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillStyle = j === 0 ? '#fde68a' : '#c4b5fd';
        ctx.fillText(['🥇', '🥈', '🥉'][j], x + 92, cy - 11);
        ctx.font = 'bold 15px sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(fit(ctx, row.name || 'Unknown Hunter', 210), x + 120, cy - 11);
        ctx.textAlign = 'right';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillStyle = accent;
        ctx.fillText(fit(ctx, row.display || String(row.value || 0), 145), x + 512, cy - 11);

        const barX = x + 120, barY = cy + 12, barW = 230;
        roundRect(ctx, barX, barY, barW, 7, 4);
        ctx.fillStyle = 'rgba(255,255,255,0.1)';
        ctx.fill();
        const fillW = Math.max(0, barW * ((Number(row.value) || 0) / maxValue));
        if (fillW > 0) {
          roundRect(ctx, barX, barY, fillW, 7, 4);
          ctx.fillStyle = accent;
          ctx.fill();
        }
      }
    }

    ctx.textAlign = 'center';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#b8aacd';
    ctx.fillText('🏆 Stand out in more than one category to claim the CHAT MVP title', W / 2, H - 28);
    return canvas.toDataURL('image/png');
  } catch (err) {
    error(`[CARD] chatStatsLeaderboardCard failed: ${err.message}`);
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

    // ── Neon cherry, ink and champagne: a smooch with a dramatic paper trail. ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#160b2c'); bg.addColorStop(0.3, '#4c124f'); bg.addColorStop(0.62, '#c02665'); bg.addColorStop(1, '#101b35');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Floating hearts & roses (bokeh) ──
    const syms = ['💋', '💌', '🪩', '✨', '💘', '✦', '♡', '⚡'];
    ctx.font = '28px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 26; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.16 + (i % 5) * 0.11;
      ctx.fillStyle = ['#fb7185', '#f472b6', '#e879f9', '#a78bfa', '#fde68a'][i % 5];
      ctx.fillText(syms[i % syms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // ── Soft glow orbs ──
    for (let i = 0; i < 6; i++) {
      const ox = (i * 173) % W, oy = (i * 131) % H, or = 100 + (i % 3) * 65;
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
      g.addColorStop(0, 'rgba(232, 121, 249, 0.2)'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, or, 0, Math.PI * 2); ctx.fill();
    }

    // ── Corner accents ──
    cornerAccents(ctx, 8, 8, W - 16, H - 16, 20, '#f472b6');

    // ── HEADER ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#e879f9'; ctx.shadowBlur = 28;
    ctx.font = 'bold 65px Georgia';
    ctx.fillStyle = '#fff1f2';
    ctx.fillText('A kiss was shared', W / 2, 84);
    ctx.shadowBlur = 0;

    // Decorative gold accent bar under header
    accentBar(ctx, 200, 122, W - 400, '#fde68a', '#e879f9');

    // ── Fetch real Facebook photos ──
    const leftBuf = o.leftUid && o.api ? await profile.picture(o.leftUid, o.api) : null;
    const rightBuf = o.rightUid && o.api ? await profile.picture(o.rightUid, o.api) : null;

    const leftX = 250, rightX = 750, ay = 260, ar = 120;

    // ── Left avatar with glowing pink-gold ring ──
    ctx.save(); ctx.shadowColor = '#e879f9'; ctx.shadowBlur = 32;
    ctx.beginPath(); ctx.arc(leftX, ay, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#fde68a'; ctx.stroke(); ctx.restore();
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
    ctx.beginPath(); ctx.arc(leftX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#f472b6'; ctx.stroke();

    // ── Right avatar with glowing pink-gold ring ──
    ctx.save(); ctx.shadowColor = '#e879f9'; ctx.shadowBlur = 32;
    ctx.beginPath(); ctx.arc(rightX, ay, ar + 12, 0, Math.PI * 2); ctx.lineWidth = 9; ctx.strokeStyle = '#fde68a'; ctx.stroke(); ctx.restore();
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
    ctx.beginPath(); ctx.arc(rightX, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 6; ctx.strokeStyle = '#f472b6'; ctx.stroke();

    // ── CENTER: Big glossy lips + floating heart ──
    const cx = W / 2, cy = ay;
    ctx.font = '52px serif'; ctx.fillStyle = '#fda4af';
    ctx.shadowColor = '#fde68a'; ctx.shadowBlur = 16;
    ctx.fillText('💌', cx, cy - 100);
    ctx.shadowBlur = 0;

    ctx.save();
    ctx.shadowColor = '#e879f9'; ctx.shadowBlur = 36;
    ctx.beginPath();
    ctx.ellipse(cx, cy - 8, 90, 56, 0, Math.PI, 2 * Math.PI);
    ctx.ellipse(cx, cy - 8, 90, 56, 0, 0, Math.PI);
    ctx.ellipse(cx, cy + 16, 102, 46, 0, 0, Math.PI);
    ctx.ellipse(cx, cy + 16, 102, 46, Math.PI, 0, 2 * Math.PI);
    ctx.closePath();
    const lipsGrad = ctx.createRadialGradient(cx, cy + 6, 20, cx, cy + 6, 160);
    lipsGrad.addColorStop(0, '#fb7185'); lipsGrad.addColorStop(0.45, '#e11d74'); lipsGrad.addColorStop(0.8, '#9d174d'); lipsGrad.addColorStop(1, '#3b0764');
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
    glassPanel(ctx, 200, 470, W - 400, 72, 20, {
      fill: 'rgba(255, 255, 255, 0.08)',
      stroke: 'rgba(255, 255, 255, 0.14)',
    });
    const barX = 240, barY = 492, barW = W - 480, barH = 28;
    ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 3;
    ctx.strokeRect(barX, barY, barW, barH);
    ctx.fillStyle = 'rgba(255, 105, 180, 0.28)';
    ctx.fillRect(barX, barY, barW, barH);
    const fillW = Math.max(0, (lovePercent / 100) * barW);
    const fillGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
    fillGrad.addColorStop(0, '#e879f9'); fillGrad.addColorStop(0.5, '#fb7185'); fillGrad.addColorStop(1, '#8b5cf6');
    ctx.fillStyle = fillGrad;
    ctx.fillRect(barX, barY, fillW, barH);
    ctx.font = 'bold 17px sans-serif'; ctx.fillStyle = '#FFF8DC'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 4;
    ctx.fillText(`CHEMISTRY: ${lovePercent}%  •  SCIENCE HAS LEFT THE CHAT`, W / 2, barY + barH / 2);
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
    ctx.fillText(fit(ctx, `💖 ${leftName}`, 390), leftX, ay + ar + 50);
    ctx.fillText(fit(ctx, `${rightName} 💖`, 390), rightX, ay + ar + 50);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 21px Georgia'; ctx.fillStyle = '#FFE4E1';
    ctx.fillText(fit(ctx, `${leftName} + ${rightName} — this is now group-chat lore`, 760), W / 2, ay + ar + 82);

    // ── FOOTER ──
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#e879f9'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#fff1f2';
    ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 3;
    ctx.fillText('Love like this makes the whole chat cry.', W / 2, fy + 14);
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
    bg.addColorStop(0,'#ccfbf1'); bg.addColorStop(0.52,'#dbeafe'); bg.addColorStop(1,'#fef3c7');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // bokeh warm
    for(let i=0;i<16;i++){const x=(i*131)%W,y=(i*83)%H,r=30+(i%4)*18;const g=ctx.createRadialGradient(x,y,0,x,y,r);const c=['#ffffff','#99f6e4','#bfdbfe','#fde68a'];g.addColorStop(0,c[i%c.length]+'66');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // warm rays
    ctx.save(); ctx.translate(W/2,H/2);
    for(let i=0;i<8;i++){const a=i*Math.PI/4;ctx.rotate(a);ctx.fillStyle='rgba(20,184,166,0.09)';ctx.fillRect(-3,-200,6,160);ctx.rotate(-a);}ctx.restore();
    const syms=['•','♡','★'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<28;i++){ctx.globalAlpha=0.4+(i%5)*0.1;ctx.fillText(syms[i%syms.length],(i*97)%780+10,(i*61)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#0f766e'; ctx.shadowBlur=18;
    ctx.font='italic bold 40px Georgia'; ctx.fillStyle='#134e4a';
    ctx.fillText('You got a hug', W/2, 58);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,88,660,88);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#0f766e');dg.addColorStop(0.5,'#fef3c7');dg.addColorStop(0.7,'#0f766e');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,88);ctx.lineTo(660,88);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#0f766e'; ctx.fillText('You are not alone.', W/2, 100);
    // avatars leaning in
    const cy=270, r=85, leftX=240, rightX=560;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    for(const [x,buf] of [[leftX,leftBuf],[rightX,rightBuf]]){
      ctx.save(); ctx.shadowColor='#0f766e'; ctx.shadowBlur=26;
      ctx.beginPath(); ctx.arc(x,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#0f766e'; ctx.stroke(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(x,cy,r,0,Math.PI*2); ctx.clip();
      if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(170/img.width,170/img.height);ctx.drawImage(img,x-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,170,170);}}
      else {ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,170,170);}
      ctx.restore();
    }
    // center hug heart
    const hx=W/2, hy=cy;
    const hg=ctx.createRadialGradient(hx,hy,0,hx,hy,90); hg.addColorStop(0,'rgba(20,184,166,0.48)'); hg.addColorStop(1,'transparent');
    ctx.fillStyle=hg; ctx.beginPath(); ctx.arc(hx,hy,90,0,Math.PI*2); ctx.fill();
    ctx.font='bold 23px sans-serif'; ctx.fillStyle='#115e59'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='#5eead4'; ctx.shadowBlur=20;
    ctx.fillText('+1 BUFF', hx, hy);
    ctx.shadowBlur=0;
    ctx.font='28px serif'; ctx.fillStyle='#fff';
    ctx.fillText('♡', hx-95, hy-55); ctx.fillText('♡', hx+95, hy-60); ctx.fillText('♡', hx-75, hy+55); ctx.fillText('♡', hx+80, hy+60);
    // names
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#0f172a'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.5)'; ctx.shadowBlur=6;
    ctx.fillText(o.leftName||'Alex', leftX, cy+r+34);
    ctx.fillText(o.rightName||'Emma', rightX, cy+r+34);
    ctx.shadowBlur=0;
    ctx.font='bold 18px sans-serif'; ctx.fillStyle='#134e4a';
    ctx.fillText(fit(ctx, `${o.leftName||'Someone'} deployed a comfort buff on ${o.rightName||'Someone'}.`, 760), W/2, cy+r+62);
    // footer
    const fy=H-50;
    const fdg=ctx.createLinearGradient(120,fy-20,680,fy-20);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#0f766e');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-20);ctx.lineTo(680,fy-20);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#115e59';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('This hug is for when the world feels too heavy.', W/2, fy); ctx.shadowBlur=0;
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
    bg.addColorStop(0,'#071a2c'); bg.addColorStop(0.5,'#10243a'); bg.addColorStop(1,'#070b18');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // neon grid
    ctx.strokeStyle='rgba(34,211,238,0.13)'; ctx.lineWidth=1;
    for(let x=0;x<W;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke();}
    for(let y=0;y<H;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();}
    // bokeh
    for(let i=0;i<14;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(34,211,238,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms=['◇','✦','+'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillStyle='#67e8f9';
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#22d3ee'; ctx.shadowBlur=20;
    ctx.font='bold 48px Georgia'; ctx.fillStyle='#e0f2fe';
    ctx.fillText('Eliminated', W/2, 56);
    ctx.shadowBlur=0;
    ctx.font='22px serif'; ctx.fillStyle='#fff';
    ctx.fillText('•', W/2-180, 52); ctx.fillText('•', W/2+180, 52);
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#22d3ee');dg.addColorStop(0.5,'#a3e635');dg.addColorStop(0.7,'#22d3ee');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#67e8f9'; ctx.fillText('You are out.', W/2, 104);
    // avatars
    const cy=270, r=85, leftX=220, rightX=580;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    // left winner - cool (green ring)
    ctx.save(); ctx.shadowColor='#a3e635'; ctx.shadowBlur=26;
    ctx.beginPath(); ctx.arc(leftX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#a3e635'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX,cy,r,0,Math.PI*2); ctx.clip();
    if(leftBuf){const img=await loadImage(leftBuf); if(img){const sc=Math.max(170/img.width,170/img.height);ctx.drawImage(img,leftX-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(leftX-r,cy-r,170,170);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(leftX-r,cy-r,170,170);}
    ctx.restore();
    // sunglasses overlay
    ctx.fillStyle='rgba(0,0,0,0.7)'; ctx.fillRect(leftX-40,cy-15,80,22);
    ctx.fillStyle='#a3e635'; ctx.font='bold 14px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText('MVP?', leftX, cy-4);
    // right loser - dizzy (red ring)
    ctx.save(); ctx.shadowColor='#fb7185'; ctx.shadowBlur=26;
    ctx.beginPath(); ctx.arc(rightX,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle='#fb7185'; ctx.stroke(); ctx.restore();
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
    ctx.font='bold 43px Georgia'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.lineWidth=6; ctx.strokeStyle='#082f49'; ctx.fillStyle='#a3e635';
    ctx.strokeText('K.O.', hx, hy-18); ctx.fillText('K.O.', hx, hy-18);
    ctx.font='bold 27px sans-serif'; ctx.strokeStyle='#082f49'; ctx.fillStyle='#e0f2fe';
    ctx.strokeText('BRB', hx, hy+22); ctx.fillText('BRB', hx, hy+22);
    // motion lines
    ctx.strokeStyle='rgba(255,255,255,0.4)'; ctx.lineWidth=2;
    for(let i=0;i<5;i++){ctx.beginPath();ctx.moveTo(rightX-100, cy-20+i*10);ctx.lineTo(rightX-60,cy-20+i*10);ctx.stroke();}
    // names
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText(fit(ctx, `${o.leftName||'Someone'} sent ${o.rightName||'Someone'} back to the lobby.`, 720), W/2, cy+r+40);
    ctx.shadowBlur=0;
    // footer
    const fy=H-50;
    const fdg=ctx.createLinearGradient(120,fy-20,680,fy-20);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#22d3ee');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-20);ctx.lineTo(680,fy-20);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#a5f3fc';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Cry harder. We will not.', W/2, fy); ctx.shadowBlur=0;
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
    ctx.font='italic bold 46px Georgia'; ctx.fillStyle='#fff7ed';
    ctx.fillText('You got roasted', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#ff6600');dg.addColorStop(0.5,'#fff3b0');dg.addColorStop(0.7,'#ff6600');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#fdba74'; ctx.fillText('Served cold.', W/2, 104);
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
    ctx.fillText(fit(ctx, roast, 730), W/2, cy+r+62);
    ctx.shadowBlur=0;
    ctx.font='bold 20px sans-serif'; ctx.fillStyle='#fff';
    ctx.fillText(fit(ctx, `${o.name||'Someone'} survived the spotlight. Barely.`, 720), W/2, cy+r+88);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#ff6600');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#ffcc00';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('That burn left a scar. Sucks to be you.', W/2, fy); ctx.shadowBlur=0;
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
    bg.addColorStop(0,'#dbeafe'); bg.addColorStop(0.5,'#c7d2fe'); bg.addColorStop(1,'#e0f2fe');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    for(let i=0;i<16;i++){const x=(i*131)%W,y=(i*83)%H,r=30+(i%4)*18;const g=ctx.createRadialGradient(x,y,0,x,y,r);const c=['#ffffff','#93c5fd','#c4b5fd','#a5f3fc'];g.addColorStop(0,c[i%c.length]+'77');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    const syms=['•','♡','✦'];
    ctx.font='24px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<30;i++){ctx.globalAlpha=0.4+(i%5)*0.1;ctx.fillText(syms[i%syms.length],(i*97)%780+10,(i*61)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#4f46e5'; ctx.shadowBlur=18;
    ctx.font='italic bold 38px Georgia'; ctx.fillStyle='#312e81';
    ctx.fillText('The chat ships it', W/2, 58);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,88,660,88);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#4f46e5');dg.addColorStop(0.5,'#67e8f9');dg.addColorStop(0.7,'#4f46e5');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,88);ctx.lineTo(660,88);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#3730a3'; ctx.fillText('It is written in the stars.', W/2, 100);
    // avatars
    const cy=260, r=80, leftX=210, rightX=590;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;
    for(const [x,buf,color] of [[leftX,leftBuf,'#4f46e5'],[rightX,rightBuf,'#0891b2']]){
      ctx.save(); ctx.shadowColor=color; ctx.shadowBlur=24;
      ctx.beginPath(); ctx.arc(x,cy,r+6,0,Math.PI*2); ctx.lineWidth=8; ctx.strokeStyle=color; ctx.stroke(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(x,cy,r,0,Math.PI*2); ctx.clip();
      if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(160/img.width,160/img.height);ctx.drawImage(img,x-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,160,160);}}
      else {ctx.fillStyle='#2a2a44';ctx.fillRect(x-r,cy-r,160,160);}
      ctx.restore();
    }
    // center heart with percentage
    const hx=W/2, hy=cy;
    const hg=ctx.createRadialGradient(hx,hy,0,hx,hy,80); hg.addColorStop(0,'rgba(79,70,229,0.35)'); hg.addColorStop(1,'transparent');
    ctx.fillStyle=hg; ctx.beginPath(); ctx.arc(hx,hy,80,0,Math.PI*2); ctx.fill();
    // heart shape
    ctx.save(); ctx.shadowColor='#4f46e5'; ctx.shadowBlur=24; ctx.fillStyle='#6366f1';
    ctx.beginPath();
    const s=1.0;
    ctx.moveTo(hx, hy+28*s);
    ctx.bezierCurveTo(hx-50*s, hy-10*s, hx-65*s, hy-50*s, hx, hy-22*s);
    ctx.bezierCurveTo(hx+65*s, hy-50*s, hx+50*s, hy-10*s, hx, hy+28*s);
    ctx.fill(); ctx.restore();
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.4)'; ctx.shadowBlur=4;
    ctx.fillText(`${o.match || 95}%`, hx, hy-4);
    ctx.font='bold 10px sans-serif'; ctx.fillText('VIBE CHECK', hx, hy+14); ctx.shadowBlur=0;
    // cupid arrow
    ctx.strokeStyle='#0e7490'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(hx-100, hy+10); ctx.lineTo(hx+100, hy-10); ctx.stroke();
    ctx.fillStyle='#0e7490'; ctx.font='18px serif'; ctx.fillText('✦', hx+100, hy-14);
    // floating hearts
    ctx.font='20px serif'; ctx.fillStyle='#fff';
    ctx.fillText('♡', hx-120, hy-60); ctx.fillText('♡', hx+120, hy-65); ctx.fillText('♡', hx-100, hy+60); ctx.fillText('♡', hx+105, hy+65);
    // names
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.5)'; ctx.shadowBlur=6;
    ctx.fillText(fit(ctx, o.leftName||'Someone', 230), leftX, cy+r+30);
    ctx.fillText(fit(ctx, o.rightName||'Someone', 230), rightX, cy+r+30);
    ctx.shadowBlur=0;
    ctx.font='bold 17px sans-serif'; ctx.fillStyle='#312e81';
    ctx.fillText(fit(ctx, `${o.leftName||'Someone'} + ${o.rightName||'Someone'}: the chat is placing bets.`, 720), W/2, cy+r+56);
    // love bar
    const barX=200, barY=cy+r+78, barW=400, barH=10;
    ctx.fillStyle='rgba(255,255,255,0.2)'; ctx.fillRect(barX,barY,barW,barH);
    const pct=Math.min(1,(o.match||95)/100);
    const grad=ctx.createLinearGradient(barX,barY,barX+barW*pct,barY);
    grad.addColorStop(0,'#4f46e5'); grad.addColorStop(1,'#06b6d4');
    ctx.fillStyle=grad; ctx.fillRect(barX,barY,barW*pct,barH);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#4f46e5');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#312e81';
    ctx.shadowColor='rgba(255,255,255,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Everyone knows you belong together.', W/2, fy); ctx.shadowBlur=0;
    ctx.font='bold 12px sans-serif'; ctx.fillStyle='#4f46e5';
    ctx.fillText('AFFECTION SUBJECT TO GROUP-CHAT REVIEW', W/2, fy+18);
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
 * Marry card. 1000x750, luxury wedding celebration aesthetic.
 * Deep romantic gradient, glowing gold frames, sparkling particles,
 * heart connection, elegant typography, left/right real Facebook avatars.
 */
async function marryCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 750;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Deep romantic gradient background ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a0a2e'); bg.addColorStop(0.25, '#2d1b5e'); bg.addColorStop(0.5, '#4a1f8c'); bg.addColorStop(0.75, '#2d1b5e'); bg.addColorStop(1, '#1a0a2e');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Sparkling particles ──
    ctx.font = '22px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 44; i++) {
      ctx.globalAlpha = 0.35 + (i % 5) * 0.14;
      ctx.fillStyle = i % 2 === 0 ? '#ffd700' : '#ffffff';
      ctx.fillText(['✦', '✧', '★', '☆', '♥', '♡'][i % 6], (i * 117) % (W - 140) + 70, (i * 73) % (H - 180) + 90);
    }
    ctx.globalAlpha = 1;

    // ── Outer luxury frame (gold gradient) ──
    const frameGrad = ctx.createLinearGradient(0, 0, W, H);
    frameGrad.addColorStop(0, '#ffd700'); frameGrad.addColorStop(0.33, '#ffeaa7'); frameGrad.addColorStop(0.66, '#ffd700'); frameGrad.addColorStop(1, '#ffd700');
    ctx.beginPath(); ctx.roundRect(18, 18, W - 36, H - 36, 32);
    ctx.lineWidth = 10; ctx.strokeStyle = frameGrad; ctx.stroke();

    // ── Inner frame ──
    ctx.beginPath(); ctx.roundRect(28, 28, W - 56, H - 56, 24);
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.5; ctx.stroke(); ctx.globalAlpha = 1;

    // ── Header section ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff1493'; ctx.shadowBlur = 28;
    ctx.font = 'italic bold 64px Georgia';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('♥ EVER AFTER ♥', W / 2, 96);
    ctx.shadowBlur = 0;

    ctx.font = '30px serif'; ctx.fillStyle = '#fff5e6';
    ctx.fillText('✦ A union written in the stars ✦', W / 2, 136);

    // Golden divider under header
    const hg = ctx.createLinearGradient(180, 160, W - 180, 160);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.35, '#ffd700'); hg.addColorStop(0.5, '#fff'); hg.addColorStop(0.65, '#ffd700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(180, 162); ctx.lineTo(W - 180, 162); ctx.stroke();

    if (o.date) {
      ctx.font = 'bold 20px Georgia'; ctx.fillStyle = '#ffeaa7';
      ctx.fillText(o.date, W / 2, 198);
    }

    // ── Avatars section ──
    const cy = 380, ar = 120;
    const leftX = 280, rightX = W - 280;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left avatar - deep rose/gold glow ring
    const leftGrad = ctx.createLinearGradient(leftX - ar - 20, cy - ar - 20, leftX + ar + 20, cy + ar + 20);
    leftGrad.addColorStop(0, '#d63384'); leftGrad.addColorStop(1, '#ffd700');
    ctx.save(); ctx.shadowColor = '#d63384'; ctx.shadowBlur = 40;
    ctx.beginPath(); ctx.arc(leftX, cy, ar + 14, 0, Math.PI * 2); ctx.lineWidth = 12; ctx.strokeStyle = leftGrad; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (leftBuf) {
      try {
        const img = await loadImage(leftBuf);
        if (img) {
          const sc = Math.max(240 / img.width, 240 / img.height);
          ctx.drawImage(img, leftX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(leftX - ar, cy - ar, 240, 240); }
      } catch { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(leftX - ar, cy - ar, 240, 240); }
    } else {
      ctx.fillStyle = '#2d1b5e'; ctx.fillRect(leftX - ar, cy - ar, 240, 240);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#ffd700'; ctx.stroke();

    // Right avatar - royal blue/gold glow ring
    const rightGrad = ctx.createLinearGradient(rightX - ar - 20, cy - ar - 20, rightX + ar + 20, cy + ar + 20);
    rightGrad.addColorStop(0, '#4a1f8c'); rightGrad.addColorStop(1, '#ffd700');
    ctx.save(); ctx.shadowColor = '#4a1f8c'; ctx.shadowBlur = 40;
    ctx.beginPath(); ctx.arc(rightX, cy, ar + 14, 0, Math.PI * 2); ctx.lineWidth = 12; ctx.strokeStyle = rightGrad; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.clip();
    if (rightBuf) {
      try {
        const img = await loadImage(rightBuf);
        if (img) {
          const sc = Math.max(240 / img.width, 240 / img.height);
          ctx.drawImage(img, rightX - img.width * sc / 2, cy - img.height * sc / 2, img.width * sc, img.height * sc);
        } else { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(rightX - ar, cy - ar, 240, 240); }
      } catch { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(rightX - ar, cy - ar, 240, 240); }
    } else {
      ctx.fillStyle = '#2d1b5e'; ctx.fillRect(rightX - ar, cy - ar, 240, 240);
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#ffd700'; ctx.stroke();

    // ── Center wedding rings heart ──
    const hx = W / 2, hy = cy;
    // Heart glow aura
    const hg2 = ctx.createRadialGradient(hx, hy, 0, hx, hy, 130);
    hg2.addColorStop(0, 'rgba(255,25,148,0.45)'); hg2.addColorStop(1, 'transparent');
    ctx.fillStyle = hg2; ctx.beginPath(); ctx.arc(hx, hy, 130, 0, Math.PI * 2); ctx.fill();

    // Heart shape
    ctx.save(); ctx.shadowColor = '#ff1744'; ctx.shadowBlur = 34; ctx.fillStyle = '#ff1744';
    ctx.beginPath();
    const s = 1.18;
    ctx.moveTo(hx, hy + 34 * s);
    ctx.bezierCurveTo(hx - 64 * s, hy - 10 * s, hx - 80 * s, hy - 60 * s, hx, hy - 30 * s);
    ctx.bezierCurveTo(hx + 80 * s, hy - 60 * s, hx + 64 * s, hy - 10 * s, hx, hy + 34 * s);
    ctx.fill(); ctx.restore();

    // Wedding rings emoji in center of heart
    ctx.font = '48px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#ffd700';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 10;
    ctx.fillText('💍', hx, hy - 2);
    ctx.shadowBlur = 0;

    // Match / together text under heart
    ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = '#ffffff';
    ctx.fillText('Together forever', hx, hy + 46);

    // ── Flying decorative elements ──
    ctx.font = '20px serif';
    const flies = [
      { x: hx - 150, y: hy - 80, t: '✦' }, { x: hx + 145, y: hy - 75, t: '✧' },
      { x: hx - 130, y: hy + 70, t: '♥' }, { x: hx + 125, y: hy + 75, t: '★' },
      { x: hx - 170, y: hy + 10, t: '☆' }, { x: hx + 165, y: hy + 5, t: '♥' },
      { x: hx - 190, y: hy - 40, t: '💍' }, { x: hx + 185, y: hy - 35, t: '💍' },
    ];
    flies.forEach((f) => ctx.fillText(f.t, f.x, f.y));

    // ── Connection line between avatars ──
    const connGrad = ctx.createLinearGradient(leftX + ar, cy, rightX - ar, cy);
    connGrad.addColorStop(0, '#d63384'); connGrad.addColorStop(0.5, '#ffd700'); connGrad.addColorStop(1, '#4a1f8c');
    ctx.strokeStyle = connGrad; ctx.lineWidth = 5; ctx.setLineDash([18, 10]);
    ctx.beginPath(); ctx.moveTo(leftX + ar + 10, cy); ctx.lineTo(rightX - ar - 10, cy); ctx.stroke();
    ctx.setLineDash([]);

    // ── Names section ──
    const leftName = o.leftName || 'My Love';
    const rightName = o.rightName || 'My Heart';
    ctx.font = 'bold 34px Georgia'; ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 10;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(fit(ctx, leftName, 300), leftX, cy + ar + 62);
    ctx.fillText(fit(ctx, rightName, 300), rightX, cy + ar + 62);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 24px Georgia'; ctx.fillStyle = '#ffeaa7';
    ctx.fillText('✨ Just Married ✨', W / 2, cy + ar + 100);

    // ── Footer section ──
    const fy = H - 100;
    const fdg = ctx.createLinearGradient(W / 3, fy - 20, W * 2 / 3, fy - 20);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ffd700'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 3, fy); ctx.lineTo(W * 2 / 3, fy); ctx.stroke();

    ctx.font = 'italic 22px Georgia'; ctx.fillStyle = '#ffd700';
    ctx.shadowColor = 'rgba(255,215,0,0.6)'; ctx.shadowBlur = 5;
    ctx.fillText(o.footer || '✨ Bound by love, sealed by iKON BOT ✨', W / 2, fy + 30);
    ctx.shadowBlur = 0;

    ctx.font = '18px serif'; ctx.fillStyle = '#c9a7ff';
    ctx.fillText('• ── 💍 ── •', W / 2, fy + 52);

    ctx.font = '20px serif'; ctx.fillStyle = '#ffeaa7';
    ctx.fillText('👰 🤵 💍 💐 💖 🥂', W / 2, fy + 74);

    return await canvasKit.toBuffer(cv.canvas);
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

    // Cold slate and ice-blue make this distinct from the warm wedding card.
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#111827'); bg.addColorStop(0.3, '#1e293b'); bg.addColorStop(0.7, '#164e63'); bg.addColorStop(1, '#020617');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Falling rain drops
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.32)'; ctx.lineWidth = 1.5;
    for (let i = 0; i < 40; i++) {
      const x = (i * 47) % W, y = (i * 31) % H;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 2, y + 12); ctx.stroke();
    }

    // Dim glow orbs
    for (let i = 0; i < 12; i++) {
      const x = (i * 149) % W, y = (i * 97) % H, r = 35 + (i % 4) * 18;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(34, 211, 238, 0.14)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 18;
    ctx.font = 'bold 50px Georgia';
    ctx.fillStyle = '#ecfeff';
    ctx.fillText('It is over', W / 2, 72);
    ctx.shadowBlur = 0;

    // Decorative silver line under header
    const hg = ctx.createLinearGradient(200, 108, 800, 108);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#22d3ee'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 110); ctx.lineTo(800, 110); ctx.stroke();

    // ========== AVATARS: real Facebook pictures, drifting apart ==========
    const cy = 320, ar = 100;
    const leftX = 260, rightX = 740;
    const leftBuf = o.leftPic ? await thumbBuffer(o.leftPic) : null;
    const rightBuf = o.rightPic ? await thumbBuffer(o.rightPic) : null;

    // Left avatar with dim silver ring
    ctx.save(); ctx.shadowColor = '#fb7185'; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(leftX, cy, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#fb7185'; ctx.stroke(); ctx.restore();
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
    ctx.beginPath(); ctx.arc(leftX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#fda4af'; ctx.stroke();

    // Right avatar with dim silver ring
    ctx.save(); ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(rightX, cy, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#22d3ee'; ctx.stroke(); ctx.restore();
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
    ctx.beginPath(); ctx.arc(rightX, cy, ar, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = '#67e8f9'; ctx.stroke();

    // Broken heart between avatars (two halves, separated)
    ctx.save();
    ctx.fillStyle = '#fb7185'; ctx.globalAlpha = 0.95;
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
    ctx.font = '38px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#cffafe';
    ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 10;
    ctx.fillText('✈', W / 2, cy - ar - 28);
    ctx.shadowBlur = 0;

    // Tears falling below each avatar
    ctx.fillStyle = '#67e8f9';
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.arc(leftX + (i * 16), cy + ar + 6 + i * 4, 4, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.arc(rightX - (i * 16), cy + ar + 6 + i * 4, 4, 0, Math.PI * 2); ctx.fill();
    }

    // Divorce papers
    ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
    ctx.beginPath(); ctx.roundRect(W / 2 - 70, cy + 40, 140, 26, 8); ctx.fill();
    ctx.font = 'bold 13px sans-serif'; ctx.fillStyle = '#cffafe'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('UNFOLLOW IRL: PENDING', W / 2, cy + 53);

    // ========== NAMES ==========
    const leftName = o.leftName || 'Ex';
    const rightName = o.rightName || 'Ex';
    ctx.font = 'bold 30px sans-serif'; ctx.fillStyle = '#ecfeff';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 8;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(fit(ctx, `${leftName}  ×  ${rightName}`, 880), W / 2, cy + ar + 56);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 20px Georgia'; ctx.fillStyle = '#a5f3fc';
    ctx.fillText(fit(ctx, `${leftName} & ${rightName}: no longer sharing a save file.`, 900), W / 2, cy + ar + 90);

    if (o.reason) {
      ctx.font = '15px sans-serif'; ctx.fillStyle = '#67e8f9';
      ctx.fillText(fit(ctx, o.reason, 880), W / 2, cy + ar + 116);
    }

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#22d3ee'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#cffafe';
    ctx.fillText('Good riddance. You are better off without them.', W / 2, fy + 14);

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
    bg.addColorStop(0,'#120d2b'); bg.addColorStop(0.5,'#1e1b4b'); bg.addColorStop(1,'#071a2c');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    // simple glow particles
    for(let i=0;i<18;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(34,211,238,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // rizz particles
    ctx.font='20px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<20;i++){ctx.globalAlpha=0.5;ctx.fillText('*',(i*73)%880+10,(i*41)%580+10);}ctx.globalAlpha=1;
    const syms=['•','★','X'];
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#a3e635'; ctx.shadowBlur=20;
    ctx.font='italic bold 44px Georgia'; ctx.fillStyle='#ecfccb';
    ctx.fillText('Rizz check', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#a3e635');dg.addColorStop(0.5,'#22d3ee');dg.addColorStop(0.7,'#a3e635');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#a3e635'; ctx.fillText('Charm level: 0', W/2, 104);
    // avatar center
    const cx=W/2, cy=250, r=90;
    const ag=ctx.createRadialGradient(cx,cy,0,cx,cy,r*1.8); ag.addColorStop(0,'rgba(34,211,238,0.3)'); ag.addColorStop(1,'transparent');
    ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(cx,cy,r*1.8,0,Math.PI*2); ctx.fill();
    ctx.save(); ctx.shadowColor='#a3e635'; ctx.shadowBlur=30;
    ctx.beginPath(); ctx.arc(cx,cy,r+8,0,Math.PI*2); ctx.lineWidth=10; ctx.strokeStyle='#a3e635'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.clip();
    const buf = o.pic ? await thumbBuffer(o.pic) : null;
    if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(180/img.width,180/img.height);ctx.drawImage(img,cx-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}}
    else {ctx.fillStyle='#1a1a2e';ctx.fillRect(cx-r,cy-r,180,180);}
    ctx.restore();
    // rizz level text
    ctx.font='italic bold 27px Georgia'; ctx.fillStyle='#ecfccb'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='#a3e635'; ctx.shadowBlur=14;
    ctx.fillText(`CHARM SCORE: ${o.rizz || 0}%`, W/2, cy+r+30);
    ctx.shadowBlur=0;
    // aura bar
    const barX=250, barY=cy+r+52, barW=300, barH=12;
    ctx.fillStyle='rgba(255,255,255,0.15)'; ctx.fillRect(barX,barY,barW,barH);
    const pct=Math.min(1,(o.rizz||0)/100);
    const grad=ctx.createLinearGradient(barX,barY,barX+barW*pct,barY);
    grad.addColorStop(0,'#22d3ee'); grad.addColorStop(1,'#a3e635');
    ctx.fillStyle=grad; ctx.fillRect(barX,barY,barW*pct,barH);
    ctx.strokeStyle='rgba(163,230,53,0.6)'; ctx.lineWidth=1; ctx.strokeRect(barX,barY,barW,barH);
    // text
    ctx.font='bold 20px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    const verdict = (o.rizz||0) > 80 ? 'SMOOTH ENOUGH TO GET A REPLY' : (o.rizz||0) > 55 ? 'CHARM IN BETA; PROMISING' : (o.rizz||0) > 30 ? 'FLIRTING VIA PATCH NOTES' : 'RIZZ NOT FOUND; CHECK WIFI';
    ctx.fillText(fit(ctx, `${o.name||'Someone'} — ${verdict}`, 740), W/2, cy+r+80);
    ctx.shadowBlur=0;
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#22d3ee');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#a5f3fc';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Your crush is laughing. So is everyone else.', W/2, fy); ctx.shadowBlur=0;
    ctx.font='bold 12px sans-serif'; ctx.fillStyle='#a3e635';
    ctx.fillText('COMPLIMENTS ARE A BONUS STAT, NOT A REQUIREMENT', W/2, fy+18);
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
    bg.addColorStop(0,'#071a16'); bg.addColorStop(0.5,'#123a2b'); bg.addColorStop(1,'#082f49');
    ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
    for(let i=0;i<18;i++){const x=(i*157)%W,y=(i*101)%H,r=30+(i%4)*15;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(52,211,153,0.22)');g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
    // money particles
    ctx.font='20px serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<20;i++){ctx.globalAlpha=0.5;    ctx.fillText('¢',(i*73)%880+10,(i*41)%580+10);}ctx.globalAlpha=1;
    const syms=['•','★','O'];
    for(let i=0;i<24;i++){ctx.globalAlpha=0.4+(i%4)*0.12;ctx.fillText(syms[i%syms.length],(i*127)%780+10,(i*67)%480+10);}ctx.globalAlpha=1;
    // header
    ctx.textAlign='center'; ctx.shadowColor='#34d399'; ctx.shadowBlur=20;
    ctx.font='bold 46px Georgia'; ctx.fillStyle='#d1fae5';
    ctx.fillText('Flex check', W/2, 56);
    ctx.shadowBlur=0;
    const dg=ctx.createLinearGradient(140,92,660,92);
    dg.addColorStop(0,'transparent');dg.addColorStop(0.3,'#34d399');dg.addColorStop(0.5,'#fde68a');dg.addColorStop(0.7,'#34d399');dg.addColorStop(1,'transparent');
    ctx.strokeStyle=dg; ctx.lineWidth=3; ctx.beginPath();ctx.moveTo(140,92);ctx.lineTo(660,92);ctx.stroke();
    ctx.font='bold 13px sans-serif'; ctx.fillStyle='#6ee7b7'; ctx.fillText('Balance revealed.', W/2, 104);
    // avatar center
    const cx=W/2, cy=250, r=90;
    const ag=ctx.createRadialGradient(cx,cy,0,cx,cy,r*1.8); ag.addColorStop(0,'rgba(52,211,153,0.35)'); ag.addColorStop(1,'transparent');
    ctx.fillStyle=ag; ctx.beginPath(); ctx.arc(cx,cy,r*1.8,0,Math.PI*2); ctx.fill();
    ctx.save(); ctx.shadowColor='#34d399'; ctx.shadowBlur=30;
    ctx.beginPath(); ctx.arc(cx,cy,r+8,0,Math.PI*2); ctx.lineWidth=10; ctx.strokeStyle='#34d399'; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.clip();
    const buf = o.pic ? await thumbBuffer(o.pic) : null;
    if(buf){const img=await loadImage(buf); if(img){const sc=Math.max(180/img.width,180/img.height);ctx.drawImage(img,cx-img.width*sc/2,cy-img.height*sc/2,img.width*sc,img.height*sc);}else{ctx.fillStyle='#1a1a0a';ctx.fillRect(cx-r,cy-r,180,180);}}
    else {ctx.fillStyle='#1a1a0a';ctx.fillRect(cx-r,cy-r,180,180);}
    ctx.restore();
    // crown
    ctx.font='40px serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText('♛', cx, cy-r-26);
    // gold chains
    ctx.strokeStyle='#fde68a'; ctx.lineWidth=4;
    ctx.beginPath(); ctx.arc(cx,cy+r-10,40,0,Math.PI); ctx.stroke();
    ctx.font='24px serif'; ctx.fillStyle='#fde68a'; ctx.fillText('✦', cx-50, cy+r+5); ctx.fillText('✦', cx+50, cy+r+5);
    // text
    ctx.font='bold 22px sans-serif'; ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=6;
    ctx.fillText(fit(ctx, `${o.name||'Someone'} posted ${o.cash||'0'} K-Cash. Subtlety remains at zero.`, 740), W/2, cy+r+34);
    ctx.shadowBlur=0;
    ctx.font='bold 15px sans-serif'; ctx.fillStyle='#fde68a';
    ctx.fillText(fit(ctx, `${o.rank||'Legend'}  •  BIG BALANCE ENERGY`, 700), W/2, cy+r+58);
    // footer
    const fy=H-45;
    const fdg=ctx.createLinearGradient(120,fy-16,680,fy-16);
    fdg.addColorStop(0,'transparent');fdg.addColorStop(0.5,'#34d399');fdg.addColorStop(1,'transparent');
    ctx.strokeStyle=fdg; ctx.lineWidth=2; ctx.beginPath();ctx.moveTo(120,fy-16);ctx.lineTo(680,fy-16);ctx.stroke();
    ctx.font='bold 14px sans-serif'; ctx.fillStyle='#a7f3d0';
    ctx.shadowColor='rgba(0,0,0,0.6)'; ctx.shadowBlur=2;
    ctx.fillText('Your bank account just had a panic attack. Cry about it.', W/2, fy); ctx.shadowBlur=0;
    ctx.font='bold 12px sans-serif'; ctx.fillStyle='#fde68a';
    ctx.fillText('BALANCE CHECKED. MODESTY NOT FOUND.', W/2, fy+18);
    return cv.canvas.toDataURL('image/png');
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] flexCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Bank vault card. 1000x900, secure bank aesthetic.
 * Deep jade gradient, gold accents, left avatar with emerald/gold rings,
 * right side modern money panels with green/gold accents.
 * Real Facebook avatar via o.pic (pre-fetched by caller) or profile.picture(uid, api).
 */
async function bankCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const W = 1000, H = 900;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Background: luxury gold → deep emerald vault gradient ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#061b1b'); bg.addColorStop(0.25, '#123b32'); bg.addColorStop(0.6, '#184b36'); bg.addColorStop(1, '#071721');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Neon vault particle orbs
    for (let i = 0; i < 40; i++) {
      const x = (i * 149) % W, y = (i * 97) % H, r = 25 + (i % 5) * 22;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(250, 204, 21, 0.09)');
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }

    // ── Corner frame accents ──
    cornerAccents(ctx, 16, 16, W - 32, H - 32, 24, '#34d399');

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#34d399'; ctx.shadowBlur = 26;
    ctx.font = 'bold 56px Georgia';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('iKON BANK VAULT', W / 2, 76);
    ctx.shadowBlur = 0;

    ctx.font = '20px sans-serif'; ctx.fillStyle = '#cbd5e1';
    ctx.fillText('JADE VAULT  •  PRIVATE WEALTH LEDGER', W / 2, 114);

    const hg = ctx.createLinearGradient(150, 130, 850, 130);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#fbbf24'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(150, 136); ctx.lineTo(850, 136); ctx.stroke();

    // ── Avatar (left) with real Facebook picture ──
    const ax = 200, ay = 420, ar = 115;

    // Outer emerald glow ring
    ctx.save(); ctx.shadowColor = '#34d399'; ctx.shadowBlur = 36;
    ctx.beginPath(); ctx.arc(ax, ay, ar + 16, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = '#34d399'; ctx.stroke(); ctx.restore();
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
    ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 7; ctx.strokeStyle = '#34d399'; ctx.stroke();

    // Level badge overlapping avatar bottom-right
    const badgeR = 44;
    ctx.save(); ctx.shadowColor = '#34d399'; ctx.shadowBlur = 18;
    ctx.beginPath(); ctx.arc(ax + ar - 14, ay + ar + 14, badgeR, 0, Math.PI * 2); ctx.fillStyle = '#34d399'; ctx.fill(); ctx.restore();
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
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.stroke();
    // Top accent bar
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy + 6); ctx.lineTo(sx, sy + 6); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#fbbf24'; ctx.textAlign = 'left';
    ctx.fillText('💵 WALLET', sx + 22, sy + 32);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.wallet || '0') + ' K-Cash', sx + 22, sy + 82, sw - 44);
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
    ctx.strokeStyle = '#34d399'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#34d399';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + sw, sy); ctx.lineTo(sx + sw, sy + 6); ctx.lineTo(sx, sy + 6); ctx.closePath(); ctx.fill();

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#34d399'; ctx.textAlign = 'left';
    ctx.fillText('🏦 VAULT', sx + 22, sy + 32);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.vault || '0') + ' K-Cash', sx + 22, sy + 82, sw - 44);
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

    ctx.font = 'bold 15px sans-serif'; ctx.fillStyle = '#c4b5fd'; ctx.textAlign = 'left';
    ctx.fillText('💎 NET WORTH', sx + 22, sy + 30);
    ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left';
    ctx.fillText(String(o.networth || '0') + ' K-Cash', sx + 22, sy + 70, sw - 44);
    ctx.font = '15px serif'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'left';
    ctx.fillText('Wallet + Vault combined', sx + 22, sy + 108);

    sy += 140;

    // ── Secondary stats row (4 mini-panels) ──
    const stats = [
      ['UID', String(o.uid || '—'), '#cbd5e1'],
      ['LEVEL', String(o.level || 1), '#34d399'],
      ['INTEREST / DAY', String(o.interest || '0') + ' K-Cash', '#fbbf24'],
      ['JOINED', String(o.joined || '—'), '#cbd5e1'],
    ];
    stats.forEach(([label, value, accent], i) => {
      const x = sx + (i % 2) * 270;
      const y = sy + Math.floor(i / 2) * 68;
      glassPanel(ctx, x, y, 250, 60, 12, {
        fill: 'rgba(7,36,31,0.7)', stroke: `${accent}66`,
      });
      ctx.textAlign = 'left';
      ctx.font = 'bold 10px sans-serif'; ctx.fillStyle = '#9bbdaf';
      ctx.fillText(label, x + 14, y + 21, 222);
      ctx.font = 'bold 17px sans-serif'; ctx.fillStyle = accent;
      ctx.fillText(value, x + 14, y + 45, 222);
    });

    sy += 145;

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
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#34d399'); fdg.addColorStop(1, 'transparent');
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

    // Cosmic plum and electric violet are reserved for the matchmaker's card.
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#160b2c'); bg.addColorStop(0.25, '#3b0764'); bg.addColorStop(0.6, '#6d28d9'); bg.addColorStop(1, '#0f172a');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Bokeh love orbs
    const orbSyms = ['✨', '💫', '⭐', '🌟'];
    ctx.font = '24px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 22; i++) {
      const x = (i * 97) % W, y = (i * 61) % H;
      ctx.globalAlpha = 0.18 + (i % 4) * 0.11;
      ctx.fillStyle = ['#c4b5fd', '#f0abfc', '#67e8f9', '#a78bfa'][i % 4];
      ctx.fillText(orbSyms[i % orbSyms.length], x, y);
    }
    ctx.globalAlpha = 1;

    // Soft glow orbs behind the pair
    for (let i = 0; i < 5; i++) {
      const ox = (i * 173) % W, oy = (i * 131) % H, or = 100 + (i % 3) * 55;
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
      g.addColorStop(0, 'rgba(192, 132, 252, 0.2)'); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, or, 0, Math.PI * 2); ctx.fill();
    }

    // ========== HEADER ==========
    ctx.textAlign = 'center';
    ctx.shadowColor = '#c084fc'; ctx.shadowBlur = 24;
    ctx.font = 'bold 48px Georgia';
    ctx.fillStyle = '#f5f3ff';
    ctx.fillText('You are a pair', W / 2, 78);
    ctx.shadowBlur = 0;

    // Decorative gold line under header
    const hg = ctx.createLinearGradient(200, 114, 800, 114);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.5, '#c084fc'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(200, 116); ctx.lineTo(800, 116); ctx.stroke();

    // ========== AVATARS: real Facebook pictures ==========
    // Use the shared profile lookup so every card handles ws3-fca's
    // profilePicUrl response as well as thumbSrc.
    async function fetchAvatarBuf(uid) {
      if (!uid || !o.api) return null;
      return profile.picture(String(uid), o.api);
    }

    const leftBuf = await fetchAvatarBuf(o.leftUid);
    const rightBuf = await fetchAvatarBuf(o.rightUid);

    const leftX = 260, rightX = 740, ay = 300, ar = 122;
    const ringColor = '#c084fc';

    // Left avatar with glowing gold ring
    ctx.save(); ctx.shadowColor = '#c084fc'; ctx.shadowBlur = 28;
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
    ctx.save(); ctx.shadowColor = '#c084fc'; ctx.shadowBlur = 28;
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
    ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 28;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 90);
    ctx.bezierCurveTo(cx - 80, cy - 60, cx - 90, cy + 20, cx, cy + 70);
    ctx.bezierCurveTo(cx + 90, cy + 20, cx + 80, cy - 60, cx, cy - 90);
    ctx.closePath();
    const heartGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, 130);
    heartGrad.addColorStop(0, '#e879f9'); heartGrad.addColorStop(0.5, '#a855f7'); heartGrad.addColorStop(1, '#4c1d95');
    ctx.fillStyle = heartGrad;
    ctx.fill();
    ctx.restore();

    // Sparkles around heart
    ctx.font = '22px serif';     ctx.fillStyle = '#67e8f9';
    for (let i = 0; i < 8; i++) {
      const sx = cx + Math.cos(i * 0.79) * 150, sy = cy + Math.sin(i * 0.79) * 150;
      ctx.fillText('✨', sx, sy);
    }

    // Ship score inside heart
    const shipScore = o.match != null
      ? Math.max(0, Math.min(100, Number(o.match) || 0))
      : Math.floor(Math.random() * 41) + 60; // 60-100
    ctx.font = 'bold 52px Georgia'; ctx.fillStyle = '#ecfeff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#312e81'; ctx.shadowBlur = 10;
    ctx.fillText(shipScore + '%', cx, cy - 10);
    ctx.shadowBlur = 0;

    // ========== NAMES ==========
    const leftName = o.leftName || 'Someone';
    const rightName = o.rightName || 'Someone';
    ctx.font = 'bold 30px sans-serif'; ctx.fillStyle = '#f5f3ff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.textAlign = 'center';
    ctx.fillText(fit(ctx, leftName, 260), leftX, ay + ar + 46);
    ctx.fillText(fit(ctx, rightName, 260), rightX, ay + ar + 46);
    ctx.shadowBlur = 0;

    ctx.font = 'italic 20px Georgia'; ctx.fillStyle = '#e9d5ff';
    ctx.fillText(fit(ctx, `${leftName} + ${rightName} — group chat already has theories`, 900), W / 2, ay + ar + 86);

    // ========== FOOTER ==========
    const fy = H - 34;
    const fg = ctx.createLinearGradient(200, fy - 18, 800, fy - 18);
    fg.addColorStop(0, 'transparent'); fg.addColorStop(0.5, '#c084fc'); fg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(200, fy); ctx.lineTo(800, fy); ctx.stroke();
    ctx.font = 'bold 14px sans-serif'; ctx.fillStyle = '#f5f3ff';
    ctx.fillText('The group chat saw it coming. Your hearts did too.', W / 2, fy + 14);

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
  const W = 800, H = 950;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Dark luxury gradient background ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1a0a2e'); bg.addColorStop(0.25, '#2d1b5e'); bg.addColorStop(0.5, '#4a1f8c'); bg.addColorStop(0.75, '#2d1b5e'); bg.addColorStop(1, '#1a0a2e');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Sparkling particles ──
    ctx.font = '22px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 40; i++) {
      ctx.globalAlpha = 0.35 + (i % 5) * 0.14;
      ctx.fillStyle = i % 2 === 0 ? '#ffd700' : '#ffffff';
      ctx.fillText(['✦', '✧', '★', '☆', '❌', '⭕'][i % 6], (i * 107) % (W - 140) + 70, (i * 67) % (H - 220) + 110);
    }
    ctx.globalAlpha = 1;

    // ── Outer luxury frame (gold gradient) ──
    const frameGrad = ctx.createLinearGradient(0, 0, W, H);
    frameGrad.addColorStop(0, '#ffd700'); frameGrad.addColorStop(0.33, '#ffeaa7'); frameGrad.addColorStop(0.66, '#ffd700'); frameGrad.addColorStop(1, '#ffd700');
    ctx.beginPath(); ctx.roundRect(16, 16, W - 32, H - 32, 32);
    ctx.lineWidth = 10; ctx.strokeStyle = frameGrad; ctx.stroke();

    // ── Inner frame ──
    ctx.beginPath(); ctx.roundRect(26, 26, W - 52, H - 52, 24);
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.5; ctx.stroke(); ctx.globalAlpha = 1;

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 28;
    ctx.font = 'italic bold 56px Georgia';
    ctx.fillStyle = '#ffd700';
    ctx.fillText('❌ ⭕ TIC-TAC-TOE ⭕ ❌', W / 2, 90);
    ctx.shadowBlur = 0;

    ctx.font = '28px serif'; ctx.fillStyle = '#fff5e6';
    ctx.fillText('✦ Three in a row to claim the pot ✦', W / 2, 130);

    // Golden divider under header
    const hg = ctx.createLinearGradient(200, 154, W - 200, 154);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.35, '#ffd700'); hg.addColorStop(0.5, '#fff'); hg.addColorStop(0.65, '#ffd700'); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(200, 156); ctx.lineTo(W - 200, 156); ctx.stroke();

    // ── Pot band ──
    const potW = 520, potH = 70, potX = (W - potW) / 2, potY = 194;
    const potGrad = ctx.createLinearGradient(potX, potY, potX + potW, potY);
    potGrad.addColorStop(0, 'rgba(255,215,0,0.18)'); potGrad.addColorStop(0.5, 'rgba(255,215,0,0.42)'); potGrad.addColorStop(1, 'rgba(255,215,0,0.18)');
    ctx.fillStyle = potGrad;
    ctx.beginPath(); ctx.roundRect(potX, potY, potW, potH, 20); ctx.fill();
    ctx.strokeStyle = '#ffd700'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 26px sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(`💰 Pot: ${kcFormat(o.bet)}`, W / 2, potY + potH / 2);

    // ── Player panels ──
    const panelW = 340, panelH = 130, gap = 40;
    const p1X = (W - panelW * 2 - gap) / 2;
    const p2X = p1X + panelW + gap;
    const pY = 290;

    const playerPanel = async (x, name, mark, pic, labelColor, glowColor) => {
      const grad = ctx.createLinearGradient(x, pY, x + panelW, pY + panelH);
      grad.addColorStop(0, 'rgba(255,255,255,0.08)'); grad.addColorStop(1, 'rgba(255,255,255,0.03)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.roundRect(x, pY, panelW, panelH, 20); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 2; ctx.stroke();

      // Mark chip with glow
      ctx.fillStyle = labelColor;
      ctx.shadowColor = glowColor || labelColor; ctx.shadowBlur = 16;
      ctx.font = 'bold 38px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(mark, x + 58, pY + panelH / 2 + 8);
      ctx.shadowBlur = 0;

      // Avatar circle with glow ring
      const ax = x + 152, ay = pY + panelH / 2, ar = 46;
      ctx.save(); ctx.shadowColor = glowColor || labelColor; ctx.shadowBlur = 20;
      ctx.beginPath(); ctx.arc(ax, ay, ar + 10, 0, Math.PI * 2); ctx.lineWidth = 10; ctx.strokeStyle = labelColor; ctx.stroke(); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.clip();
      const buf = pic ? await thumbBuffer(pic) : null;
      if (buf) {
        try {
          const img = await loadImage(buf);
          if (img) {
            const sc = Math.max((ar * 2) / img.width, (ar * 2) / img.height);
            ctx.drawImage(img, ax - img.width * sc / 2, ay - img.height * sc / 2, img.width * sc, img.height * sc);
          } else { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
        } catch { ctx.fillStyle = '#2d1b5e'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2); }
      } else {
        ctx.fillStyle = '#2d1b5e'; ctx.fillRect(ax - ar, ay - ar, ar * 2, ar * 2);
        ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(ar * 0.55)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(name || '?').charAt(0).toUpperCase(), ax, ay + 3);
      }
      ctx.restore();
      ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.strokeStyle = labelColor; ctx.stroke();

      // Name
      ctx.fillStyle = '#fff'; ctx.font = 'bold 22px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
      ctx.fillText(String(name || 'Player').slice(0, 16), ax, pY + panelH - 30);
      ctx.shadowBlur = 0;
    };

    await playerPanel(p1X, o.challenger, '❌', o.pic1, '#ff4d8c', '#ff4d8c');
    await playerPanel(p2X, o.acceptor, '⭕', o.pic2, '#4dff4d', '#4dff4d');

    // ── 3x3 board ──
    const boardW = 560, boardH = 560, boardX = (W - boardW) / 2, boardY = 455;
    const cell = boardW / 3;

    // Board backdrop
    ctx.fillStyle = 'rgba(15,12,41,0.88)';
    ctx.beginPath(); ctx.roundRect(boardX, boardY, boardW, boardH, 28); ctx.fill();
    ctx.strokeStyle = 'rgba(255,215,0,0.25)'; ctx.lineWidth = 3; ctx.stroke();

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.20)'; ctx.lineWidth = 4;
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
        // X glow orb
        const xg = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60);
        xg.addColorStop(0, 'rgba(255,77,140,0.25)'); xg.addColorStop(1, 'transparent');
        ctx.fillStyle = xg; ctx.beginPath(); ctx.arc(cx, cy, 60, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ff4d8c'; ctx.shadowColor = '#ff4d8c'; ctx.shadowBlur = 18;
        ctx.font = 'bold 96px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('❌', cx, cy);
        ctx.shadowBlur = 0;
      } else if (mark === '⭕') {
        // O glow orb
        const og = ctx.createRadialGradient(cx, cy, 0, cx, cy, 60);
        og.addColorStop(0, 'rgba(77,255,77,0.25)'); og.addColorStop(1, 'transparent');
        ctx.fillStyle = og; ctx.beginPath(); ctx.arc(cx, cy, 60, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#4dff4d'; ctx.shadowColor = '#4dff4d'; ctx.shadowBlur = 18;
        ctx.font = 'bold 96px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('⭕', cx, cy);
        ctx.shadowBlur = 0;
      } else {
        // Empty cell glow ring
        ctx.beginPath(); ctx.arc(cx, cy, 30, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.font = '28px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), cx, cy);
      }
    }

    // ── Turn / status banner ──
    const by = boardY + boardH + 34;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath(); ctx.roundRect(60, by, W - 120, 66, 16); ctx.fill();
    ctx.strokeStyle = 'rgba(255,215,0,0.30)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 22px sans-serif';
    let statusText = '';
    if (o.status === 'won') statusText = `🏆 ${o.winner || 'Someone'} wins!`;
    else if (o.status === 'draw') statusText = '🤝 Draw — stakes returned.';
    else if (o.turn) statusText = `⏳ ${o.turn}'s turn`;
    else statusText = 'Board open — pick a square';
    ctx.fillStyle = o.status === 'won' ? '#ffd700' : o.status === 'draw' ? '#c0a8d0' : '#fff';
    ctx.fillText(statusText, W / 2, by + 33);

    // ── Footer ──
    const fy = H - 46;
    const fdg = ctx.createLinearGradient(W / 3, fy - 18, W * 2 / 3, fy - 18);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, '#ffd700'); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 3, fy); ctx.lineTo(W * 2 / 3, fy); ctx.stroke();
    ctx.font = 'italic 20px Georgia'; ctx.fillStyle = '#ffd700';
    ctx.shadowColor = 'rgba(255,215,0,0.6)'; ctx.shadowBlur = 5;
    ctx.fillText('✨ iKON BOT Tic-Tac-Toe ✨', W / 2, fy + 26);
    ctx.shadowBlur = 0;
    ctx.font = '16px serif'; ctx.fillStyle = '#c9a7ff';
    ctx.fillText(`💰 ${kcFormat(o.bet)} pot • ❌ vs ⭕`, W / 2, fy + 46);

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] tttCard failed: ${err.message}`);
    return null;
  }
}

/**
 * Rock paper scissors card. 800x750, arcade arcade theme.
 * One card per RPS state with its own colour design:
 *   'challenge' — teal/green, hands waiting, pot showing
 *   'draw'      — purple/muted, both hands shown, stakes returned
 *   'win'       — gold/green, winner's hand huge, pot paid
 *   'loss'      — red/gold, loser's hand shown, pot lost
 * @param {object} o
 * @param {string} o.challenger — challenger display name
 * @param {string} o.challengerPic — challenger avatar url
 * @param {string} o.target — target display name
 * @param {string} o.targetPic — target avatar url
 * @param {number} o.bet — stake per side
 * @param {string} [o.outcome='challenge'] 'challenge' | 'draw' | 'win' | 'loss'
 * @param {string} [o.mine] my hand emoji (🪨 📄 ✂️)
 * @param {string} [o.theirs] their hand emoji
 * @param {string} [o.winner] winner display name
 * @param {string} [o.wallet] result player's wallet balance
 * @param {string} [o.story] footer line
 * @returns {Promise<string|null>} PNG data URL or null
 */
async function rpsCard(o) {
  if (!canvasKit.available()) return null;
  const o2 = o || {};
  const W = 800, H = 750;
  const outcome = o2.outcome || 'challenge';
  // Colour schemes per outcome.
  const schemes = {
    challenge: { bg1: '#062a2a', bg2: '#0a4a4a', accent: '#10b981', accent2: '#34d399', border: '#10b981', text: '#ffffff', muted: '#9fd8c9', glow: 'rgba(16,185,129,0.20)' },
    draw:      { bg1: '#2a1a3a', bg2: '#4a2a5a', accent: '#a855f7', accent2: '#c084fc', border: '#a855f7', text: '#ffffff', muted: '#d8b4fe', glow: 'rgba(168,85,247,0.20)' },
    win:       { bg1: '#2a1a06', bg2: '#4a3a0a', accent: '#ffd700', accent2: '#ffaa00', border: '#ffd700', text: '#ffffff', muted: '#ffe8a0', glow: 'rgba(255,215,0,0.22)' },
    loss:      { bg1: '#2a0a12', bg2: '#4a1a22', accent: '#ff4444', accent2: '#ff8080', border: '#ff4444', text: '#ffffff', muted: '#ffb4b4', glow: 'rgba(255,68,68,0.22)' },
  };
  const c = schemes[outcome] || schemes.challenge;

  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;

    // ── Outcome background gradient ──
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, c.bg1); bg.addColorStop(0.5, c.bg2); bg.addColorStop(1, c.bg1);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // ── Sparkling particles ──
    ctx.font = '20px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 36; i++) {
      ctx.globalAlpha = 0.3 + (i % 4) * 0.16;
      ctx.fillStyle = i % 2 === 0 ? c.accent2 : '#ffffff';
      ctx.fillText(['✦', '✧', '★', '☆', '✊', '📄', '✂️'][i % 7], (i * 113) % (W - 120) + 60, (i * 79) % (H - 200) + 100);
    }
    ctx.globalAlpha = 1;

    // ── Outer frame (outcome-coloured gold/red/purple) ──
    const frameGrad = ctx.createLinearGradient(0, 0, W, H);
    frameGrad.addColorStop(0, c.accent); frameGrad.addColorStop(0.33, c.accent2); frameGrad.addColorStop(0.66, c.accent); frameGrad.addColorStop(1, c.accent);
    ctx.beginPath(); ctx.roundRect(16, 16, W - 32, H - 32, 32);
    ctx.lineWidth = 10; ctx.strokeStyle = frameGrad; ctx.stroke();

    // ── Inner frame ──
    ctx.beginPath(); ctx.roundRect(26, 26, W - 52, H - 52, 24);
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.45; ctx.stroke(); ctx.globalAlpha = 1;

    // ── Header ──
    ctx.textAlign = 'center';
    ctx.shadowColor = c.accent; ctx.shadowBlur = 28;
    ctx.font = 'italic bold 52px Georgia';
    ctx.fillStyle = c.accent2;
    const headerText = outcome === 'challenge' ? '✊ ROCK PAPER SCISSORS' : outcome === 'draw' ? '✊ DRAW' : outcome === 'win' ? '🏆 YOU WIN' : '💔 YOU LOSE';
    ctx.fillText(headerText, W / 2, 92);
    ctx.shadowBlur = 0;

    ctx.font = '26px serif'; ctx.fillStyle = c.muted;
    ctx.fillText('✦ Rock beats scissors, scissors beats paper, paper beats rock ✦', W / 2, 132);

    // Golden divider
    const hg = ctx.createLinearGradient(180, 156, W - 180, 156);
    hg.addColorStop(0, 'transparent'); hg.addColorStop(0.35, c.accent); hg.addColorStop(0.5, '#fff'); hg.addColorStop(0.65, c.accent); hg.addColorStop(1, 'transparent');
    ctx.strokeStyle = hg; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(180, 158); ctx.lineTo(W - 180, 158); ctx.stroke();

    // ── Pot band ──
    const potW = 480, potH = 66, potX = (W - potW) / 2, potY = 190;
    const potGrad = ctx.createLinearGradient(potX, potY, potX + potW, potY);
    potGrad.addColorStop(0, 'rgba(255,215,0,0.15)'); potGrad.addColorStop(0.5, 'rgba(255,215,0,0.38)'); potGrad.addColorStop(1, 'rgba(255,215,0,0.15)');
    ctx.fillStyle = potGrad;
    ctx.beginPath(); ctx.roundRect(potX, potY, potW, potH, 18); ctx.fill();
    ctx.strokeStyle = '#ffd700'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 24px sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(`💰 Pot: ${kcFormat(o2.bet * 2)} (each staked ${kcFormat(o2.bet)})`, W / 2, potY + potH / 2);

    // ── Player panels ──
    const panelW = 340, panelH = 170, gap = 40;
    const p1X = (W - panelW * 2 - gap) / 2;
    const p2X = p1X + panelW + gap;
    const pY = 280;

    const playerPanel = async (x, name, mark, pic, accentColor, glowColor, isWinner) => {
      const grad = ctx.createLinearGradient(x, pY, x + panelW, pY + panelH);
      grad.addColorStop(0, 'rgba(255,255,255,0.10)'); grad.addColorStop(1, 'rgba(255,255,255,0.03)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.roundRect(x, pY, panelW, panelH, 20); ctx.fill();
      ctx.strokeStyle = accentColor; ctx.lineWidth = isWinner ? 3 : 1.5; ctx.stroke();

      // Big hand emoji
      if (mark) {
        const hw = 110;
        ctx.font = `${hw}px serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.shadowColor = glowColor || accentColor; ctx.shadowBlur = isWinner ? 30 : 12;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(mark, x + panelW / 2, pY + 92);
        ctx.shadowBlur = 0;
      }

      // Name
      ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
      ctx.fillText(fit(ctx, String(name || 'Player').slice(0, 22), panelW - 30), x + panelW / 2, pY + panelH - 34);
      ctx.shadowBlur = 0;

      // If no picture, draw avatar placeholder
      if (!pic) {
        const ax = x + panelW / 2, ay = pY + 50, ar = 34;
        ctx.beginPath(); ctx.arc(ax, ay, ar, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fill();
        ctx.font = 'bold 24px sans-serif'; ctx.fillStyle = accentColor;
        ctx.fillText(String(name || '?').charAt(0).toUpperCase(), ax, ay + 2);
      } else {
        // Small avatar at top-left of panel
        const buf = await thumbBuffer(pic);
        const avX = x + 46, avY = pY + 48, avR = 32;
        ctx.save(); ctx.shadowColor = glowColor || accentColor; ctx.shadowBlur = 16;
        ctx.beginPath(); ctx.arc(avX, avY, avR + 6, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.strokeStyle = accentColor; ctx.stroke(); ctx.restore();
        ctx.save(); ctx.beginPath(); ctx.arc(avX, avY, avR, 0, Math.PI * 2); ctx.clip();
        if (buf) {
          try {
            const img = await loadImage(buf);
            if (img) {
              const sc = Math.max((avR * 2) / img.width, (avR * 2) / img.height);
              ctx.drawImage(img, avX - img.width * sc / 2, avY - img.height * sc / 2, img.width * sc, img.height * sc);
            } else { ctx.fillStyle = '#1a1a2e'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2); }
          } catch { ctx.fillStyle = '#1a1a2e'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2); }
        } else { ctx.fillStyle = '#1a1a2e'; ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2); }
        ctx.restore();
        ctx.beginPath(); ctx.arc(avX, avY, avR, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = accentColor; ctx.stroke();
      }
    };

    await playerPanel(p1X, o2.challenger, o2.mine, o2.challengerPic, c.accent, c.accent2, outcome === 'win' && o2.winner === o2.challenger);
    await playerPanel(p2X, o2.target, o2.theirs, o2.targetPic, c.accent, c.accent2, outcome === 'win' && o2.winner === o2.target);

    // ── Result banner ──
    const by = pY + panelH + 34;
    let resultText = '';
    let resultColor = '#fff';
    if (outcome === 'challenge') {
      resultText = '⏳ Waiting for target to accept!';
      resultColor = c.accent2;
    } else if (outcome === 'draw') {
      resultText = '🤝 DRAW — stakes returned';
      resultColor = c.accent2;
    } else if (outcome === 'win') {
      resultText = `🏆 ${o2.winner} wins!`;
      resultColor = '#ffd700';
    } else if (outcome === 'loss') {
      resultText = `💔 ${o2.winner} wins the pot!`;
      resultColor = '#ff8080';
    }

    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath(); ctx.roundRect(60, by, W - 120, 66, 18); ctx.fill();
    ctx.strokeStyle = c.border; ctx.lineWidth = 2; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 24px sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.fillStyle = resultColor;
    ctx.fillText(resultText, W / 2, by + 33);
    ctx.shadowBlur = 0;

    if (o2.wallet) {
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`👛 Wallet: ${o2.wallet}`, W / 2, by + 70);
    }

    // ── Footer ──
    const fy = H - 60;
    const fdg = ctx.createLinearGradient(W / 3, fy - 16, W * 2 / 3, fy - 16);
    fdg.addColorStop(0, 'transparent'); fdg.addColorStop(0.5, c.accent); fdg.addColorStop(1, 'transparent');
    ctx.strokeStyle = fdg; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 3, fy); ctx.lineTo(W * 2 / 3, fy); ctx.stroke();
    ctx.font = 'italic 20px Georgia'; ctx.fillStyle = c.accent2;
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6;
    ctx.fillText(o2.story || '✨ iKON BOT RPS ✨', W / 2, fy + 26);
    ctx.shadowBlur = 0;

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    const { error } = require('./helpers');
    error(`[CARD] rpsCard failed: ${err.message}`);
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
  rpsCard,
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
  tournamentLeaderboardCard,
  chatStatsLeaderboardCard,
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
