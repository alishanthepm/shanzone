'use strict';

// Authentication & sessions. Passwords are hashed with scrypt + per-user
// salt. Sessions are random tokens in a DB table; the session row's JSON
// `data` blob also carries the cart and flash messages.

const crypto = require('crypto');
const { db, hashPassword } = require('./db');

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function sessionMiddleware(req, res, next) {
  const cookies = parseCookies(req);
  let token = cookies.sid;
  let row = token ? db.get('SELECT * FROM sessions WHERE token = ?', token) : null;
  if (!row) {
    token = crypto.randomBytes(24).toString('hex');
    db.run('INSERT INTO sessions (token, user_id, data) VALUES (?, NULL, ?)', token, '{}');
    row = db.get('SELECT * FROM sessions WHERE token = ?', token);
    res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax`);
  }
  req.sessionToken = token;
  try { req.session = JSON.parse(row.data || '{}'); } catch { req.session = {}; }
  req.user = null;
  if (row.user_id) {
    const user = db.get('SELECT * FROM users WHERE id = ?', row.user_id);
    if (user) {
      req.user = user;
      req.user.seller = db.get('SELECT * FROM sellers WHERE user_id = ?', user.id) || null;
    }
  }
  const originalEnd = res.end.bind(res);
  let saved = false;
  res.end = function (...args) {
    if (!saved) {
      saved = true;
      try { db.run('UPDATE sessions SET data = ? WHERE token = ?', JSON.stringify(req.session || {}), token); } catch {}
    }
    return originalEnd(...args);
  };
  next();
}

function loginUser(req, userId) {
  db.run('UPDATE sessions SET user_id = ? WHERE token = ?', userId, req.sessionToken);
}

function logoutUser(req) {
  db.run('UPDATE sessions SET user_id = NULL WHERE token = ?', req.sessionToken);
  req.user = null;
  req.session = {};
}

function verifyPassword(user, password) {
  const candidate = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(user.pass_hash, 'hex'));
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).send('Admins only.');
  next();
}

module.exports = { sessionMiddleware, loginUser, logoutUser, verifyPassword, requireLogin, requireAdmin };
