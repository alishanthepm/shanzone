'use strict';

// Built-in registration CAPTCHA — no external service, no dependencies.
//
// A random code is rendered as a distorted SVG image (rotated/offset
// characters, varied fonts and sizes, noise lines and dots — pure
// server-side string generation). The expected answer is stored ONLY in
// the visitor's server-side session (the sessions table's JSON blob,
// exposed as req.session); it never appears in the page HTML or in the
// image URL — the image is served from the fixed path /captcha.svg and
// each character is a separate SVG <text> element, so the full code
// never appears as a contiguous string anywhere in the response either.
//
// Challenges are single-use (any verification attempt consumes them) and
// expire 10 minutes after they are issued.
//
// Attempt limit: failed verifications are counted per visitor in the
// captcha_attempts table, keyed by IP address — the durable key, because
// a session cookie can simply be cleared. After 4 failed attempts the
// connection is restricted from registering for 26 hours. A successful
// registration clears the counter, and once a restriction has expired
// the visitor starts again with a clean slate.

const crypto = require('crypto');
const { db } = require('./db');

// Easily confused characters are excluded: no 0/O, no 1/l/I.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const TTL_MS = 10 * 60 * 1000;

const FONTS = [
  'Georgia, serif',
  'Verdana, sans-serif',
  "'Courier New', monospace",
  'Arial, sans-serif',
  "'Times New Roman', serif",
];
const INK = ['#1f3a93', '#7b1e3b', '#14532d', '#5b21b6', '#8a3b00', '#0f4c5c'];

function pick(arr) {
  return arr[crypto.randomInt(arr.length)];
}

// Inclusive random integer in [min, max].
function rand(min, max) {
  return min + crypto.randomInt(max - min + 1);
}

function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return code;
}

function renderSvg(code) {
  const W = 230;
  const H = 74;
  const parts = [];
  parts.push(`<rect width="${W}" height="${H}" fill="#f4f1e8"/>`);
  // Background noise: dots and lines behind the characters.
  for (let i = 0; i < 46; i++) {
    parts.push(
      `<circle cx="${rand(0, W)}" cy="${rand(0, H)}" r="${(0.5 + Math.random() * 1.6).toFixed(1)}" fill="${pick(INK)}" opacity="0.35"/>`
    );
  }
  for (let i = 0; i < 6; i++) {
    parts.push(
      `<line x1="${rand(0, W)}" y1="${rand(0, H)}" x2="${rand(0, W)}" y2="${rand(0, H)}" stroke="${pick(INK)}" stroke-width="1" opacity="0.4"/>`
    );
  }
  // The characters: each one offset, rotated, in its own font and size.
  const step = W / (code.length + 1);
  for (let i = 0; i < code.length; i++) {
    const x = Math.round(step * (i + 1) - 12 + rand(-4, 4));
    const y = Math.round(H / 2 + rand(-6, 10));
    const angle = rand(-26, 26);
    const size = rand(32, 44);
    parts.push(
      `<text x="${x}" y="${y}" font-family="${pick(FONTS)}" font-size="${size}" font-weight="bold" fill="${pick(INK)}" transform="rotate(${angle} ${x} ${y})">${code[i]}</text>`
    );
  }
  // Foreground noise: a couple of wavy lines across the characters.
  for (let i = 0; i < 2; i++) {
    parts.push(
      `<path d="M0 ${rand(8, H - 8)} Q ${Math.round(W / 2)} ${rand(0, H)} ${W} ${rand(8, H - 8)}" stroke="${pick(INK)}" stroke-width="1.2" fill="none" opacity="0.45"/>`
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Verification picture">${parts.join('')}</svg>`;
}

// Issue a fresh challenge for this visitor: stores the expected answer in
// the server-side session and returns the SVG to serve to the browser.
function issueChallenge(req) {
  const code = generateCode();
  if (!req.session) req.session = {};
  req.session.captcha = { answer: code.toLowerCase(), expires: Date.now() + TTL_MS };
  return renderSvg(code);
}

// Verify a submitted answer, case-insensitively. The stored challenge is
// ALWAYS consumed by an attempt — success, a wrong answer, a missing
// answer and expiry all destroy it — so a code can never be replayed.
function verifyChallenge(req, input) {
  if (!req.session) return false;
  const challenge = req.session.captcha;
  delete req.session.captcha;
  if (!challenge) return false;
  if (Date.now() > challenge.expires) return false;
  const given = String(input || '').trim().toLowerCase();
  if (!given) return false;
  return given === challenge.answer;
}

// --- Attempt limit -------------------------------------------------------

const MAX_ATTEMPTS = 4;
const BLOCK_MS = 26 * 60 * 60 * 1000; // 26 hours

// The visitor's IP address. The host (Render) puts the real client IP
// first in the X-Forwarded-For header; fall back to Express's req.ip and
// then to the raw socket address.
function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) {
    const first = String(fwd).split(',')[0].trim();
    if (first) return first;
  }
  if (req.ip) return req.ip;
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

// Current attempt state for this visitor:
// { ip, failCount, blockedUntil (epoch ms | null), blocked, attemptsLeft }.
// An expired restriction is cleared lazily — once the 26 hours have
// passed, the record is wiped and the visitor starts fresh.
function attemptState(req) {
  const ip = clientIp(req);
  const row = db.get('SELECT * FROM captcha_attempts WHERE ip = ?', ip);
  if (!row) return { ip, failCount: 0, blockedUntil: null, blocked: false, attemptsLeft: MAX_ATTEMPTS };
  if (row.blocked_until && row.blocked_until <= Date.now()) {
    db.run('DELETE FROM captcha_attempts WHERE ip = ?', ip);
    return { ip, failCount: 0, blockedUntil: null, blocked: false, attemptsLeft: MAX_ATTEMPTS };
  }
  const blocked = Boolean(row.blocked_until);
  return {
    ip,
    failCount: row.fail_count,
    blockedUntil: row.blocked_until,
    blocked,
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - row.fail_count),
  };
}

// The moment (epoch ms) this visitor's restriction ends, or null when
// they are not restricted.
function captchaBlock(req) {
  const st = attemptState(req);
  return st.blocked ? st.blockedUntil : null;
}

// Record one failed verification (wrong, missing or expired code) for
// this visitor. The 4th failure starts the 26-hour restriction. Returns
// the new state. Callers refuse blocked visitors before verifying, so
// this is never called while a restriction is already running.
function recordFailure(req) {
  const st = attemptState(req);
  const failCount = st.failCount + 1;
  const blockedUntil = failCount >= MAX_ATTEMPTS ? Date.now() + BLOCK_MS : null;
  db.run(
    `INSERT INTO captcha_attempts (ip, fail_count, blocked_until, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(ip) DO UPDATE SET
       fail_count = excluded.fail_count,
       blocked_until = excluded.blocked_until,
       updated_at = excluded.updated_at`,
    st.ip, failCount, blockedUntil
  );
  return {
    ip: st.ip,
    failCount,
    blockedUntil,
    blocked: Boolean(blockedUntil),
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - failCount),
  };
}

// A successful registration wipes this visitor's failure counter.
function clearFailures(req) {
  db.run('DELETE FROM captcha_attempts WHERE ip = ?', clientIp(req));
}

module.exports = {
  issueChallenge, verifyChallenge, generateCode, renderSvg, CODE_LENGTH, TTL_MS,
  clientIp, attemptState, captchaBlock, recordFailure, clearFailures,
  MAX_ATTEMPTS, BLOCK_MS,
};
