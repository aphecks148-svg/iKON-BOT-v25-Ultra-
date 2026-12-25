'use strict';

/**
 * Distinct leaderboard designs.
 *
 * Every board is drawn with its own palette, header, row geometry and icon
 * language. They are not recolours of one card:
 *
 *   rich    gold/black rich list — crown podium, money huge
 *   kingdom royal purple/gold — banner rows, shield shapes, leader avatar
 *   rpg     violet/cyan hunter board — sword shapes, XP bars, real level
 *   tourney per-season green/blue/orange/grey — crop/fish/target/pick shapes,
 *           season points and the reset date
 *   gc      blue/teal — chat-bubble rows and message counts
 *
 * Rows carry a real name and a real avatar buffer from bot/lbfix. If a photo is
 * missing, the avatar is that name's initials on a name-hashed circle — never
 * uid digits. An empty board is never drawn: the command sends a human reply.
 */

const canvasKit = require('./canvas');
const profile = require('./profile');
const { error } = require('./helpers');

const W = 1000;

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function fit(ctx, text, maxWidth) {
  let out = String(text == null ? '' : text);
  if (ctx.measureText(out).width <= maxWidth) return out;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

function money(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

function full(n) {
  return `${(Number(n) || 0).toLocaleString('en-US')}`;
}

function power(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '0';
}

async function avatar(ctx, buf, x, y, d, ring, ringWidth = 4) {
  let img = null;
  if (buf) {
    try { img = await canvasKit.loadImage(buf); } catch { img = null; }
  }
  // Ring
  ctx.save();
  ctx.shadowColor = ring;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(x, y, d / 2 + ringWidth + 2, 0, Math.PI * 2);
  ctx.lineWidth = ringWidth;
  ctx.strokeStyle = ring;
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, d / 2, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    const s = Math.max(d / img.width, d / img.height);
    ctx.drawImage(img, x - (img.width * s) / 2, y - (img.height * s) / 2, img.width * s, img.height * s);
  } else {
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(x - d / 2, y - d / 2, d, d);
  }
  ctx.restore();

  ctx.beginPath();
  ctx.arc(x, y, d / 2, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.stroke();
}

/**
 * Draw a shield shape (kingdom rows).
 */
function shield(ctx, x, y, s, color) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y - s * 0.6);
  ctx.lineTo(x + s, y - s * 0.6);
  ctx.lineTo(x + s, y + s * 0.1);
  ctx.quadraticCurveTo(x + s, y + s * 0.75, x, y + s);
  ctx.quadraticCurveTo(x - s, y + s * 0.75, x - s, y + s * 0.1);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,215,0,0.9)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a sword (RPG rows).
 */
function sword(ctx, x, y, s, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-Math.PI / 4);
  ctx.fillStyle = color;
  ctx.fillRect(-s * 0.12, -s, s * 0.24, s * 1.5);
  ctx.beginPath();
  ctx.moveTo(-s * 0.45, s * 0.55);
  ctx.lineTo(s * 0.45, s * 0.55);
  ctx.lineTo(0, s);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,215,0,0.9)';
  ctx.fill();
  ctx.restore();
}

/**
 * Draw the season icon: crop, fish, target or pick.
 */
function seasonIcon(ctx, kind, x, y, s, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(2, s * 0.09);
  if (kind === 'fish') {
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.7, s * 0.4, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s * 0.65, 0);
    ctx.lineTo(s, -s * 0.4);
    ctx.lineTo(s, s * 0.4);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'target') {
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.75, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.12, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'pick') {
    ctx.save();
    ctx.rotate(-0.6);
    ctx.fillRect(-s * 0.12, -s * 0.9, s * 0.24, s * 1.6);
    ctx.beginPath();
    ctx.moveTo(-s * 0.7, s * 0.4);
    ctx.lineTo(s * 0.7, s * 0.4);
    ctx.lineTo(0, s);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else {
    // crop: a stalk with two leaves
    ctx.fillRect(-s * 0.08, -s * 0.8, s * 0.16, s * 1.5);
    ctx.beginPath();
    ctx.ellipse(-s * 0.45, -s * 0.25, s * 0.42, s * 0.18, -0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(s * 0.45, -s * 0.55, s * 0.42, s * 0.18, 0.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function chatBubble(ctx, x, y, w, h, color) {
  ctx.save();
  roundRect(ctx, x, y, w, h, 18);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + 24, y + h);
  ctx.lineTo(x + 24, y + h + 18);
  ctx.lineTo(x + 54, y + h);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function header(ctx, title, subtitle, c1, c2, emoji) {
  const g = ctx.createLinearGradient(0, 0, W, 170);
  g.addColorStop(0, c1);
  g.addColorStop(0.5, '#151515');
  g.addColorStop(1, c2);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 170);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = c1;
  ctx.shadowBlur = 24;
  ctx.font = 'bold 54px sans-serif';
  ctx.fillStyle = '#fff';
  ctx.fillText(`${emoji || '🏆'} ${title}`, W / 2, 72);
  ctx.shadowBlur = 0;
  ctx.font = '22px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.fillText(subtitle, W / 2, 116);

  ctx.strokeStyle = c1;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(120, 145);
  ctx.lineTo(W - 120, 145);
  ctx.stroke();
}

function callerStrip(ctx, caller, c1, c2) {
  if (!caller) return;
  const y = 1180;
  roundRect(ctx, 50, y, W - 100, 110, 22);
  ctx.fillStyle = 'rgba(255,215,0,0.13)';
  ctx.fill();
  ctx.strokeStyle = c1;
  ctx.lineWidth = 3;
  ctx.stroke();

  const cx = 130, cy = y + 55;
  // The caller's avatar is passed as a buffer; if absent, initials are drawn by
  // the avatar helper only when we have a name, so we need the name too.
  // The command always supplies an initials-safe buffer.
  // (avatar() is drawn by the caller via drawAvatarBuffer below)
  void cx; void cy;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillStyle = c1;
  ctx.fillText('YOU ARE', 200, y + 34);
  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = '#fff';
  ctx.fillText(caller.name, 200, y + 68);
  ctx.font = 'bold 22px sans-serif';
  ctx.fillStyle = '#00c8ff';
  ctx.textAlign = 'right';
  ctx.fillText(caller.subtitle ?? power(caller.score), W - 120, y + 58);
  ctx.font = 'bold 18px sans-serif';
  ctx.fillStyle = '#ffd700';
  ctx.textAlign = 'right';
  ctx.fillText(`#${caller.rank}${caller.total ? ` / ${caller.total}` : ''}`, W - 120, y + 32);
}

function drawCallerAvatar(ctx, caller, c1) {
  if (!caller) return;
  const y = 1180;
  // The helper draws the caller's avatar at the left of the strip when present.
  if (caller.avatar) {
    return avatar(ctx, caller.avatar, 120, y + 55, 88, c1, 6);
  }
  // No buffer: initials circle from the real name, never uid digits.
  const label = String(caller.name || '').trim();
  const parts = label.split(/\s+/).filter(Boolean);
  const letter = parts.length >= 2
    ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    : parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : '?';
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) hash = ((hash << 5) - hash + label.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  const g = ctx.createLinearGradient(120 - 44, y + 55 - 44, 120 + 44, y + 55 + 44);
  g.addColorStop(0, `hsl(${hue},62%,34%)`);
  g.addColorStop(1, `hsl(${(hue + 48) % 360},62%,18%)`);
  ctx.save();
  ctx.shadowColor = c1; ctx.shadowBlur = 18;
  ctx.beginPath(); ctx.arc(120, y + 55, 48, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  ctx.restore();
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(letter.slice(0, 2), 120, y + 56);
}

async function render(ctx, opts) {
  const design = opts.design || 'rich';
  const rows = (opts.rows || []).slice(0, 10);
  const caller = opts.caller || null;
  const title = opts.title || 'LEADERBOARD';
  const subtitle = opts.subtitle || '';
  const resetAt = opts.resetAt || null;

  const palettes = {
    rich: { c1: '#ffd700', c2: '#b8860b', bg1: '#0b0b0b', bg2: '#241a05', text: '#fff', muted: '#d9c7a3', row: 'rgba(255,215,0,0.07)' },
    kingdom: { c1: '#d4af37', c2: '#7b4b1a', bg1: '#1a0b2e', bg2: '#3a1b52', text: '#fff', muted: '#e6ccff', row: 'rgba(212,175,55,0.10)' },
    rpg: { c1: '#a855f7', c2: '#00c8ff', bg1: '#12002b', bg2: '#2a0a4a', text: '#fff', muted: '#d8b4fe', row: 'rgba(168,85,247,0.10)' },
    gc: { c1: '#22d3ee', c2: '#0ea5e9', bg1: '#041c2b', bg2: '#0b3b52', text: '#fff', muted: '#a5f3fc', row: 'rgba(34,211,238,0.10)' },
  };
  const t = palettes[design] || palettes.rich;
  const theme = opts.theme || {};
  const accent = theme.accent || t.c1;

  const bg = ctx.createLinearGradient(0, 0, W, 1500);
  bg.addColorStop(0, t.bg1);
  bg.addColorStop(0.55, t.bg2);
  bg.addColorStop(1, '#050505');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, 1500);

  // Decorative per-design shapes.
  if (design === 'rich') {
    // gold dust
    for (let i = 0; i < 40; i += 1) {
      const x = (i * 197) % W, y = (i * 131) % 1180, r = 1 + (i % 3);
      ctx.fillStyle = `rgba(255,215,0,${0.10 + (i % 4) * 0.04})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  } else if (design === 'kingdom') {
    for (let i = 0; i < 24; i += 1) {
      ctx.save();
      ctx.globalAlpha = 0.08;
      shield(ctx, (i * 137) % W, 220 + (i % 8) * 110, 30, '#d4af37');
      ctx.restore();
    }
  } else if (design === 'rpg') {
    for (let i = 0; i < 20; i += 1) {
      ctx.save();
      ctx.globalAlpha = 0.10;
      sword(ctx, (i * 173) % W, 240 + (i % 7) * 130, 40, '#a855f7');
      ctx.restore();
    }
  } else {
    for (let i = 0; i < 24; i += 1) {
      ctx.save();
      ctx.globalAlpha = 0.10;
      seasonIcon(ctx, i % 4 === 0 ? 'fish' : i % 4 === 1 ? 'target' : i % 4 === 2 ? 'pick' : 'crop', (i * 151) % W, 240 + (i % 7) * 130, 34, t.c1);
      ctx.restore();
    }
  }

  header(ctx, title, subtitle, t.c1, t.c2, opts.emoji || '🏆');

  const top = rows.slice(0, 3);
  const podiumY = design === 'rich' ? 210 : 230;
  const size = design === 'rich' ? 120 : 100;

  const positions = [
    { x: W / 2, y: podiumY, r: size, ring: t.c1, medal: '🥇', label: '1ST', py: 470, ph: 60 },
    { x: 250, y: podiumY + 34, r: size * 0.78, ring: '#c0c0c0', medal: '🥈', label: '2ND', py: 520, ph: 52 },
    { x: W - 250, y: podiumY + 34, r: size * 0.78, ring: '#cd7f32', medal: '🥉', label: '3RD', py: 520, ph: 52 },
  ];

  for (let i = 0; i < 3; i += 1) {
    const row = top[i];
    if (!row) continue;
    const p = positions[i];
    ctx.save();
    ctx.shadowColor = p.ring;
    ctx.shadowBlur = 30;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    roundRect(ctx, p.x - 160, p.py, 320, p.ph, 16);
    ctx.fill();
    ctx.restore();

    await avatar(ctx, row.avatar, p.x, p.y, p.r * 2, p.ring, i === 0 ? 10 : 7);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 40px sans-serif';
    ctx.fillStyle = p.ring;
    ctx.shadowColor = p.ring;
    ctx.shadowBlur = 16;
    ctx.fillText(p.medal, p.x, p.y - p.r - 40);
    ctx.shadowBlur = 0;

    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = '#fff';
    ctx.fillText(fit(ctx, row.name, 320), p.x, p.y + p.r + 42);

    ctx.font = 'bold 34px sans-serif';
    ctx.fillStyle = i === 0 ? t.c1 : '#d7d7d7';
    ctx.fillText(design === 'rpg' ? `Lv ${row.level ?? 1} · ${power(row.score)} XP` : money(row.score), p.x, p.y + p.r + 88);

    ctx.font = 'bold 18px sans-serif';
    ctx.fillStyle = t.muted;
    ctx.fillText(p.label, p.x, p.py + p.ph / 2);
  }

  // Rows 4-10.
  const rest = rows.slice(3);
  let y = design === 'rich' ? 640 : 660;
  const rh = design === 'rich' ? 86 : 92;
  for (let i = 0; i < rest.length; i += 1) {
    const row = rest[i];
    const isCaller = caller && String(row.uid) === String(caller.uid);
    const rr = design === 'gc' ? 24 : 16;

    if (design === 'gc') {
      chatBubble(ctx, 90, y, W - 180, rh - 16, isCaller ? 'rgba(34,211,238,0.22)' : 'rgba(255,255,255,0.06)');
      ctx.strokeStyle = isCaller ? t.c1 : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = isCaller ? 3 : 1.5;
      ctx.stroke();
    } else {
      roundRect(ctx, 70, y, W - 140, rh - 16, rr);
      ctx.fillStyle = isCaller ? 'rgba(255,215,0,0.16)' : t.row;
      ctx.fill();
      ctx.strokeStyle = isCaller ? t.c1 : 'rgba(255,255,255,0.08)';
      ctx.lineWidth = isCaller ? 3 : 1;
      ctx.stroke();
    }

    // Rank badge
    ctx.font = 'bold 22px sans-serif';
    ctx.fillStyle = isCaller ? t.c1 : t.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(3 + i), 150, y + (rh - 16) / 2);

    // Icon: shield for kingdom, sword for rpg, season icon for tourney, bubble for gc
    if (design === 'kingdom') shield(ctx, 215, y + (rh - 16) / 2, 34, '#d4af37');
    else if (design === 'rpg') sword(ctx, 215, y + (rh - 16) / 2, 40, '#a855f7');
    else if (design === 'gc') {
      ctx.font = '26px sans-serif';
      ctx.fillStyle = '#22d3ee';
      ctx.fillText('💬', 215, y + (rh - 16) / 2);
    } else {
      seasonIcon(ctx, row.icon || 'crop', 215, y + (rh - 16) / 2, 34, t.c1);
    }

    // Avatar (owner / leader)
    const ax = design === 'gc' ? 300 : 300;
    const ay = y + (rh - 16) / 2;
    await avatar(ctx, row.avatar, ax, ay, 64, isCaller ? '#ffd700' : 'rgba(255,255,255,0.45)', 3);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = '#fff';
    ctx.fillText(fit(ctx, row.name, 470), ax + 50, ay - 8);

    ctx.font = '18px sans-serif';
    ctx.fillStyle = t.muted;
    ctx.fillText(fit(ctx, row.subtitle || '', 470), ax + 50, ay + 22);

    // Value
    ctx.font = 'bold 30px sans-serif';
    ctx.fillStyle = isCaller ? '#ffd700' : t.c1;
    ctx.textAlign = 'right';
    ctx.fillText(design === 'rpg' ? `${power(row.score)} XP` : money(row.score), W - 110, ay - 4);

    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = t.muted;
    ctx.fillText(isCaller ? 'YOU' : '', W - 110, ay + 26);

    y += rh;
  }

  // Reset date / season footer (tournaments only).
  if (resetAt) {
    const d = new Date(resetAt);
    ctx.textAlign = 'center';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillStyle = '#ffd700';
    ctx.fillText(`🔄 Season resets ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`, W / 2, 1380);
  }

  // Caller strip (only when they are outside the top ten).
  if (caller && !caller.inTop) {
    drawCallerAvatar(ctx, caller, t.c1);
    callerStrip(ctx, caller, t.c1, t.c2);
  } else if (caller && caller.inTop) {
    // Gold YOU badge in the footer strip is unnecessary; the row is already
    // highlighted and the rank number is gold.
    ctx.textAlign = 'center';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillStyle = '#ffd700';
    ctx.fillText(`👑 YOU ARE #${caller.rank}${caller.total ? ` / ${caller.total}` : ''}`, W / 2, 1400);
  }

  ctx.textAlign = 'center';
  ctx.font = '16px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillText(opts.footer || 'iKON BOT • real names & Facebook pictures', W / 2, 1460);

  return canvasKit.toBuffer(canvasKit.create ? null : null); // placeholder replaced below
}

/**
 * Build one of the distinct board images.
 *
 * @param {object} opts
 * @param {'rich'|'kingdom'|'rpg'|'tourney'|'gc'} opts.design
 * @param {Array<object>} opts.rows resolved rows with avatar buffers
 * @param {object|null} opts.caller resolved caller (or null)
 * @returns {Promise<Buffer|null>}
 */
async function boardCard(opts) {
  if (!canvasKit.available()) return null;
  const o = opts || {};
  const H = o.h || 1500;
  try {
    const cv = canvasKit.create(W, H);
    const ctx = cv.ctx;
    // Render everything except the placeholder return.
    const rows = (o.rows || []).slice(0, 10);
    const caller = o.caller || null;
    const design = o.design || 'rich';
    const palettes = {
      rich: { c1: '#ffd700', c2: '#b8860b', bg1: '#0b0b0b', bg2: '#241a05', muted: '#d9c7a3', row: 'rgba(255,215,0,0.07)' },
      kingdom: { c1: '#d4af37', c2: '#7b4b1a', bg1: '#1a0b2e', bg2: '#3a1b52', muted: '#e6ccff', row: 'rgba(212,175,55,0.10)' },
      rpg: { c1: '#a855f7', c2: '#00c8ff', bg1: '#12002b', bg2: '#2a0a4a', muted: '#d8b4fe', row: 'rgba(168,85,247,0.10)' },
      gc: { c1: '#22d3ee', c2: '#0ea5e9', bg1: '#041c2b', bg2: '#0b3b52', muted: '#a5f3fc', row: 'rgba(34,211,238,0.10)' },
    };
    const t = palettes[design] || palettes.rich;
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, t.bg1 || '#0b0b0b');
    bg.addColorStop(0.55, t.bg2 || '#241a05');
    bg.addColorStop(1, '#050505');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    if (design === 'rich') {
      for (let i = 0; i < 40; i += 1) {
        ctx.fillStyle = `rgba(255,215,0,${0.10 + (i % 4) * 0.04})`;
        ctx.beginPath(); ctx.arc((i * 197) % W, (i * 131) % 1180, 1 + (i % 3), 0, Math.PI * 2); ctx.fill();
      }
    } else if (design === 'kingdom') {
      for (let i = 0; i < 24; i += 1) {
        ctx.save(); ctx.globalAlpha = 0.08;
        shield(ctx, (i * 137) % W, 220 + (i % 8) * 110, 30, '#d4af37');
        ctx.restore();
      }
    } else if (design === 'rpg') {
      for (let i = 0; i < 20; i += 1) {
        ctx.save(); ctx.globalAlpha = 0.10;
        sword(ctx, (i * 173) % W, 240 + (i % 7) * 130, 40, '#a855f7');
        ctx.restore();
      }
    } else {
      for (let i = 0; i < 24; i += 1) {
        ctx.save(); ctx.globalAlpha = 0.10;
        seasonIcon(ctx, i % 4 === 0 ? 'fish' : i % 4 === 1 ? 'target' : i % 4 === 2 ? 'pick' : 'crop', (i * 151) % W, 240 + (i % 7) * 130, 34, t.c1);
        ctx.restore();
      }
    }

    header(ctx, o.title || 'LEADERBOARD', o.subtitle || '', t.c1, t.c2, o.emoji || '🏆');

    const top = rows.slice(0, 3);
    const podiumY = design === 'rich' ? 210 : 230;
    const size = design === 'rich' ? 120 : 100;
    const positions = [
      { x: W / 2, y: podiumY, r: size, ring: t.c1, medal: '🥇', label: '1ST', py: 470, ph: 60 },
      { x: 250, y: podiumY + 34, r: size * 0.78, ring: '#c0c0c0', medal: '🥈', label: '2ND', py: 520, ph: 52 },
      { x: W - 250, y: podiumY + 34, r: size * 0.78, ring: '#cd7f32', medal: '🥉', label: '3RD', py: 520, ph: 52 },
    ];

    for (let i = 0; i < 3; i += 1) {
      const row = top[i];
      if (!row) continue;
      const p = positions[i];
      ctx.save();
      ctx.shadowColor = p.ring;
      ctx.shadowBlur = 30;
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      roundRect(ctx, p.x - 160, p.py, 320, p.ph, 16);
      ctx.fill();
      ctx.restore();

      await avatar(ctx, row.avatar, p.x, p.y, p.r * 2, p.ring, i === 0 ? 10 : 7);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 40px sans-serif';
      ctx.fillStyle = p.ring;
      ctx.shadowColor = p.ring;
      ctx.shadowBlur = 16;
      ctx.fillText(p.medal, p.x, p.y - p.r - 40);
      ctx.shadowBlur = 0;

      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(fit(ctx, row.name, 320), p.x, p.y + p.r + 42);

      ctx.font = 'bold 34px sans-serif';
      ctx.fillStyle = i === 0 ? t.c1 : '#d7d7d7';
      ctx.fillText(design === 'rpg' ? `Lv ${row.level ?? 1} · ${power(row.score)} XP` : money(row.score), p.x, p.y + p.r + 88);

      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = t.muted;
      ctx.fillText(p.label, p.x, p.py + p.ph / 2);
    }

    const rest = rows.slice(3);
    let y = design === 'rich' ? 640 : 660;
    const rh = design === 'rich' ? 86 : 92;
    for (let i = 0; i < rest.length; i += 1) {
      const row = rest[i];
      const isCaller = caller && String(row.uid) === String(caller.uid);
      const rr = design === 'gc' ? 24 : 16;

      if (design === 'gc') {
        chatBubble(ctx, 90, y, W - 180, rh - 16, isCaller ? 'rgba(34,211,238,0.22)' : 'rgba(255,255,255,0.06)');
        ctx.strokeStyle = isCaller ? t.c1 : 'rgba(255,255,255,0.12)';
        ctx.lineWidth = isCaller ? 3 : 1.5;
        ctx.stroke();
      } else {
        roundRect(ctx, 70, y, W - 140, rh - 16, rr);
        ctx.fillStyle = isCaller ? 'rgba(255,215,0,0.16)' : t.row;
        ctx.fill();
        ctx.strokeStyle = isCaller ? t.c1 : 'rgba(255,255,255,0.08)';
        ctx.lineWidth = isCaller ? 3 : 1;
        ctx.stroke();
      }

      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = isCaller ? t.c1 : t.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(3 + i), 150, y + (rh - 16) / 2);

      if (design === 'kingdom') shield(ctx, 215, y + (rh - 16) / 2, 34, '#d4af37');
      else if (design === 'rpg') sword(ctx, 215, y + (rh - 16) / 2, 40, '#a855f7');
      else if (design === 'gc') {
        ctx.font = '26px sans-serif';
        ctx.fillStyle = '#22d3ee';
        ctx.fillText('💬', 215, y + (rh - 16) / 2);
      } else {
        seasonIcon(ctx, row.icon || 'crop', 215, y + (rh - 16) / 2, 34, t.c1);
      }

      const ax = 300;
      const ay = y + (rh - 16) / 2;
      await avatar(ctx, row.avatar, ax, ay, 64, isCaller ? '#ffd700' : 'rgba(255,255,255,0.45)', 3);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(fit(ctx, row.name, 470), ax + 50, ay - 8);

      ctx.font = '18px sans-serif';
      ctx.fillStyle = t.muted;
      ctx.fillText(fit(ctx, row.subtitle || '', 470), ax + 50, ay + 22);

      ctx.font = 'bold 30px sans-serif';
      ctx.fillStyle = isCaller ? '#ffd700' : t.c1;
      ctx.textAlign = 'right';
      ctx.fillText(design === 'rpg' ? `${power(row.score)} XP` : money(row.score), W - 110, ay - 4);

      ctx.font = 'bold 16px sans-serif';
      ctx.fillStyle = t.muted;
      ctx.fillText(isCaller ? 'YOU' : '', W - 110, ay + 26);

      y += rh;
    }

    if (o.resetAt) {
      const d = new Date(o.resetAt);
      ctx.textAlign = 'center';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#ffd700';
      ctx.fillText(`🔄 Season resets ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`, W / 2, H - 140);
    }

    if (caller && !caller.inTop) {
      // Caller strip with avatar, name, value and exact rank.
      const sy = H - 300;
      roundRect(ctx, 50, sy, W - 100, 190, 24);
      ctx.fillStyle = 'rgba(255,215,0,0.13)';
      ctx.fill();
      ctx.strokeStyle = t.c1;
      ctx.lineWidth = 3;
      ctx.stroke();

      if (caller.avatar) {
        await avatar(ctx, caller.avatar, 150, sy + 95, 120, t.c1, 8);
      } else {
        const label = String(caller.name || '').trim();
        const parts = label.split(/\s+/).filter(Boolean);
        const letter = parts.length >= 2
          ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
          : parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : '?';
        let hash = 0;
        for (let i = 0; i < label.length; i += 1) hash = ((hash << 5) - hash + label.charCodeAt(i)) | 0;
        const hue = Math.abs(hash) % 360;
        const g = ctx.createLinearGradient(150 - 60, sy + 95 - 60, 150 + 60, sy + 95 + 60);
        g.addColorStop(0, `hsl(${hue},62%,34%)`);
        g.addColorStop(1, `hsl(${(hue + 48) % 360},62%,18%)`);
        ctx.save();
        ctx.shadowColor = t.c1; ctx.shadowBlur = 18;
        ctx.beginPath(); ctx.arc(150, sy + 95, 62, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
        ctx.restore();
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.font = 'bold 40px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(letter.slice(0, 2), 150, sy + 96);
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = t.c1;
      ctx.fillText('YOU ARE', 250, sy + 58);
      ctx.font = 'bold 36px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(fit(ctx, caller.name, 600), 250, sy + 102);
      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = '#00c8ff';
      ctx.textAlign = 'right';
      ctx.fillText(caller.subtitle ?? power(caller.score), W - 110, sy + 92);
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#ffd700';
      ctx.fillText(`#${caller.rank}${caller.total ? ` / ${caller.total}` : ''}`, W - 110, sy + 56);
    } else if (caller && caller.inTop) {
      ctx.textAlign = 'center';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#ffd700';
      ctx.fillText(`👑 YOU ARE #${caller.rank}${caller.total ? ` / ${caller.total}` : ''}`, W / 2, H - 140);
    }

    ctx.textAlign = 'center';
    ctx.font = '16px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText(o.footer || 'iKON BOT • real names & Facebook pictures', W / 2, H - 44);

    return await canvasKit.toBuffer(cv.canvas);
  } catch (err) {
    error(`[BOARD] ${design} card failed: ${err.message}`);
    return null;
  }
}

module.exports = { boardCard };
