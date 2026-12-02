'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db, makeUser, DATA_DIR } = require('../db');
const { esc, moneyCents, layout, flash, locationFields, parseLocation, ORDER_STAGES, stageLabel } = require('../util');
const { loginUser, logoutUser, verifyPassword, requireLogin } = require('../auth');
const orders = require('../orders');
const { issueChallenge, verifyChallenge, captchaBlock, recordFailure, clearFailures, MAX_ATTEMPTS } = require('../captcha');

const router = express.Router();

// Registration document uploads: proof of address (bank statement or
// utility bill) and an identity document (passport or identity card).
// Same storage pattern as the seller shop-opening uploads.
const uploadDir = path.join(DATA_DIR, 'uploads');
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, Date.now() + '-' + Math.random().toString(36).slice(2, 8) + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 60 * 1024 * 1024 },
});
const registrationUpload = upload.fields([
  { name: 'address_doc', maxCount: 1 },
  { name: 'id_doc', maxCount: 1 },
]);

function removeUpload(file) {
  if (file) { try { fs.unlinkSync(file.path); } catch {} }
}

// Registration CAPTCHA image. Every request issues a FRESH challenge:
// the expected answer is stored in the visitor's server-side session and
// the SVG is served from this fixed URL — the answer is never in the URL
// or in the registration page's HTML.
router.get('/captcha.svg', (req, res) => {
  // No new challenges while the connection is under the 26-hour
  // restriction for too many failed attempts.
  if (captchaBlock(req)) {
    return res.status(403).type('text/plain').send('Registration is temporarily restricted from this connection.');
  }
  const svg = issueChallenge(req);
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.send(svg);
});

router.get('/register', (req, res) => {
  if (req.user) return res.redirect('/');
  // Restricted connection (too many failed CAPTCHA attempts): show when
  // registration opens again instead of the form.
  const blockedUntil = captchaBlock(req);
  if (blockedUntil) {
    const body = `<h1>Registration is restricted</h1>
  <p>Too many wrong verification attempts were made from this connection, so creating a new account is restricted for 26 hours.</p>
  <p>Registration will open again on <strong>${esc(new Date(blockedUntil).toUTCString())}</strong>.</p>
  <p>Already have an account? <a href="/login">Login</a></p>`;
    return res.send(layout(req, 'Registration restricted', body));
  }
  const body = `<h1>Create your account</h1>
  <form method="post" action="/register" enctype="multipart/form-data" class="form">
    <label>Full name <input name="name" required></label>
    <label>Email <input name="email" type="email" required></label>
    <label>Password <input name="password" type="password" required minlength="6"></label>
    <h2>Your location</h2>
    <p class="note">Shanzone serves the countries in the list. Your account currency is set from your country (for example PKR for Pakistan, SAR for Saudi Arabia).</p>
    ${locationFields(null)}
    <h2>Your documents (required)</h2>
    <p class="note">Every new account — buyer or seller — must upload both documents (an image or a PDF each). The admin checks them against your account.</p>
    <label>Bank statement or utility bill (proof of your address) <input type="file" name="address_doc" accept="image/*,.pdf" required></label>
    <label>Passport or identity card <input type="file" name="id_doc" accept="image/*,.pdf" required></label>
    <h2>Verification</h2>
    <p class="note">To stop automated sign-ups, solve the picture check before your account is created.</p>
    <p><img class="captcha-img" id="captchaImg" src="/captcha.svg" alt="Picture showing the verification characters" width="230" height="74">
    <button class="btn small" type="button" onclick="document.getElementById('captchaImg').src='/captcha.svg?r='+Date.now()">New code</button></p>
    <label>Type the characters you see <input name="captcha" required autocomplete="off"></label>
    <button class="btn" type="submit">Register</button>
  </form>
  <p>Already have an account? <a href="/login">Login</a></p>`;
  res.send(layout(req, 'Register', body));
});

router.post('/register', registrationUpload, (req, res) => {
  // The multipart middleware has already saved any uploaded files to
  // disk (the form body — including the CAPTCHA answer — only exists
  // after it runs). Every rejection below therefore deletes them again:
  // no files are kept for a registration that does not complete.
  const files = req.files || {};
  const addressDoc = (files.address_doc || [])[0];
  const idDoc = (files.id_doc || [])[0];
  const cleanup = () => { removeUpload(addressDoc); removeUpload(idDoc); };
  const fail = (msg, to) => { cleanup(); flash(req, 'error', msg); return res.redirect(to || '/register'); };
  // Attempt limit first: a connection restricted for too many failed
  // CAPTCHA attempts is refused before any verification or account work.
  const blockedUntil = captchaBlock(req);
  if (blockedUntil) {
    return fail(`Registration is restricted from this connection after too many wrong verification attempts. It opens again on ${new Date(blockedUntil).toUTCString()}.`);
  }
  // The CAPTCHA is verified BEFORE anything else — a wrong, missing or
  // expired code means no account is created. The attempt consumes the
  // challenge (single use), and the re-rendered form serves a fresh one.
  // Every failure is counted per connection (by IP); the 4th failure
  // starts a 26-hour restriction.
  if (!verifyChallenge(req, req.body.captcha)) {
    const st = recordFailure(req);
    if (st.blocked) {
      flash(req, 'error', `Wrong code — too many failed attempts (${MAX_ATTEMPTS}). Registration from this connection is now restricted for 26 hours, until ${new Date(st.blockedUntil).toUTCString()}.`);
    } else {
      flash(req, 'error', `Wrong code — ${st.attemptsLeft} attempt${st.attemptsLeft === 1 ? '' : 's'} left before a 26-hour restriction. The characters were wrong or had expired — please look at the new picture and try again.`);
    }
    cleanup();
    return res.redirect('/register');
  }
  const { name, email, password } = req.body;
  if (!name || !email || !password) return fail('Name, email and password are all required.');
  const loc = parseLocation(req);
  if (!loc) { cleanup(); return res.redirect('/register'); }
  const existing = db.get('SELECT id FROM users WHERE email = ?', String(email).toLowerCase());
  if (existing) return fail('That email is already registered — please login.', '/login');
  // Both registration documents are required — proof of address and an
  // identity document, each an image or a PDF (same validation as the
  // seller shop-opening uploads).
  if (!addressDoc) return fail('Proof of address is required — upload a bank statement or utility bill (image or PDF).');
  if (!(addressDoc.mimetype.startsWith('image/') || addressDoc.mimetype === 'application/pdf')) {
    return fail('Your proof of address must be an image or a PDF file (bank statement or utility bill).');
  }
  if (!idDoc) return fail('An identity document is required — upload your passport or identity card (image or PDF).');
  if (!(idDoc.mimetype.startsWith('image/') || idDoc.mimetype === 'application/pdf')) {
    return fail('Your identity document must be an image or a PDF file (passport or identity card).');
  }
  const id = makeUser(name, email, password, 'buyer', loc, {
    addressDocPath: 'uploads/' + addressDoc.filename,
    idDocPath: 'uploads/' + idDoc.filename,
  });
  clearFailures(req); // a successful registration resets the attempt counter
  loginUser(req, id);
  flash(req, 'ok', 'Welcome to Shanzone!');
  res.redirect('/');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  const body = `<h1>Login</h1>
  <form method="post" action="/login" class="form">
    <input type="hidden" name="next" value="${esc(req.query.next || '')}">
    <label>Email <input name="email" type="email" required></label>
    <label>Password <input name="password" type="password" required></label>
    <button class="btn" type="submit">Login</button>
  </form>
  <p>No account yet? <a href="/register">Register</a></p>`;
  res.send(layout(req, 'Login', body));
});

router.post('/login', (req, res) => {
  const { email, password, next } = req.body;
  const user = db.get('SELECT * FROM users WHERE email = ?', String(email || '').toLowerCase());
  if (!user || !verifyPassword(user, password || '')) {
    flash(req, 'error', 'Wrong email or password.');
    return res.redirect('/login');
  }
  loginUser(req, user.id);
  flash(req, 'ok', `Welcome back, ${user.name}.`);
  res.redirect(next && next.startsWith('/') ? next : '/');
});

router.post('/logout', (req, res) => {
  logoutUser(req);
  res.redirect('/');
});

function orderRow(o, viewer) {
  const cur = o.currency || 'USD';
  const items = orders.orderItems(o.id)
    .map((i) => `${esc(i.title_snapshot)}${i.variation_label ? ` (${esc(i.variation_label)})` : ''} × ${i.qty} — ${moneyCents(i.price_cents * i.qty, cur)}`)
    .join('<br>');
  const shop = db.get('SELECT shop_name FROM sellers WHERE id = ?', o.seller_id);
  const open = db.get("SELECT * FROM disputes WHERE order_id = ? AND status = 'open'", o.id);
  let actions = '';
  if (viewer === 'buyer') {
    actions += `<p><a class="btn small" href="/account/orders/${o.id}/track">Track order</a></p>`;
    if (o.escrow_status === 'held' && o.status === 'shipped') {
      actions += `<form method="post" action="/account/orders/${o.id}/confirm" class="inline"><button class="btn small" type="submit">Confirm delivery — release payment</button></form>`;
    }
    if (o.escrow_status === 'held' && !open) {
      actions += `<form method="post" action="/account/orders/${o.id}/dispute" class="dispute">
        <input name="reason" placeholder="Reason for dispute" required>
        <button class="btn small warn" type="submit">Open dispute</button></form>`;
    }
  }
  return `<div class="order">
    <p><strong>Order #${o.id}</strong> · ${esc(shop ? shop.shop_name : '')} · ${esc(o.created_at)}
    <br>Status: <strong>${esc(stageLabel(o.status))}</strong> · Payment: <strong>${esc(o.escrow_status)}</strong> (escrow)
    ${o.tracking ? `<br>Courier: ${esc(o.courier)} · Tracking: ${esc(o.tracking)}` : ''}
    <br>${items}
    ${viewer === 'seller' ? `<br>Deliver to: ${esc(o.buyer_name)}, ${esc(o.address)}, ${esc(o.country)} · Phone: ${esc(o.phone)}` : ''}
    <br>Total paid: <strong>${moneyCents(o.total_cents, cur)}</strong> (items ${moneyCents(o.subtotal_cents, cur)} + shipping ${moneyCents(o.shipping_cents, cur)})
    ${open ? `<br><span class="badge">Dispute open — payment frozen</span>` : ''}
    </p>${actions}</div>`;
}

router.get('/account/orders', requireLogin, (req, res) => {
  const mine = db.all('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC', req.user.id);
  const body = `<h1>My orders</h1>${mine.map((o) => orderRow(o, 'buyer')).join('') || '<p>No orders yet.</p>'}`;
  res.send(layout(req, 'My Orders', body));
});

// Buyer-facing order tracking: a stage timeline (Placed → Dispatched →
// Shipped → Delivered) with the time each stage was reached, the courier
// and tracking number once the seller has them, and the confirm-delivery
// button while the order is shipped. Buyers can only track their own
// orders — the lookup is scoped to the signed-in buyer.
router.get('/account/orders/:id/track', requireLogin, (req, res) => {
  const o = db.get('SELECT * FROM orders WHERE id = ? AND buyer_id = ?', Number(req.params.id), req.user.id);
  if (!o) return res.status(404).send('Order not found.');
  const cur = o.currency || 'USD';
  const shop = db.get('SELECT shop_name FROM sellers WHERE id = ?', o.seller_id);
  const items = orders.orderItems(o.id)
    .map((i) => `${esc(i.title_snapshot)}${i.variation_label ? ` (${esc(i.variation_label)})` : ''} × ${i.qty} — ${moneyCents(i.price_cents * i.qty, cur)}`)
    .join('<br>');
  const open = db.get("SELECT * FROM disputes WHERE order_id = ? AND status = 'open'", o.id);
  const steps = ORDER_STAGES.map((s) => {
    const at = o[s.at];
    const done = Boolean(at);
    const current = o.status === s.key && o.status !== 'delivered';
    return `<li class="${done ? 'done' : 'todo'}${current ? ' current' : ''}">
      <span class="tlabel">${done ? '✓ ' : ''}${esc(s.label)}</span>
      <span class="ttime">${done ? esc(at) + ' (UTC)' : 'Pending'}</span></li>`;
  }).join('');
  const body = `<h1>Track order #${o.id}</h1>
  <div class="order">
    <p><strong>${esc(shop ? shop.shop_name : '')}</strong> · Ordered ${esc(o.created_at)} (UTC)
    <br>${items}
    <br>Total paid: <strong>${moneyCents(o.total_cents, cur)}</strong> · Payment: <strong>${esc(o.escrow_status)}</strong> (escrow)
    ${o.courier || o.tracking ? `<br>Courier: <strong>${esc(o.courier || '—')}</strong> · Tracking number: <strong>${esc(o.tracking || '—')}</strong>` : '<br>Courier and tracking number will appear here once the seller dispatches your order.'}
    ${o.status === 'cancelled' ? '<br><span class="badge">This order was cancelled and the payment refunded.</span>' : ''}
    ${open ? '<br><span class="badge">Dispute open — payment frozen until the owner resolves it.</span>' : ''}
    </p>
    <ol class="tracking">${steps}</ol>
    ${o.escrow_status === 'held' && o.status === 'shipped'
      ? `<form method="post" action="/account/orders/${o.id}/confirm" class="inline"><button class="btn" type="submit">Confirm delivery — release payment</button></form>` : ''}
    <p><a href="/account/orders">← Back to my orders</a></p>
  </div>`;
  res.send(layout(req, `Track order #${o.id}`, body));
});

router.post('/account/orders/:id/confirm', requireLogin, (req, res) => {
  try {
    orders.confirmDelivery(Number(req.params.id), req.user.id);
    flash(req, 'ok', 'Delivery confirmed — payment released to the seller.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/account/orders');
});

router.post('/account/orders/:id/dispute', requireLogin, (req, res) => {
  try {
    orders.openDispute(Number(req.params.id), req.user.id, req.body.reason || 'No reason given');
    flash(req, 'ok', 'Dispute opened — the payment is frozen until the owner resolves it.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/account/orders');
});

module.exports = router;
module.exports.orderRow = orderRow;
