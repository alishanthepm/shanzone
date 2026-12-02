'use strict';

const express = require('express');
const { db, makeUser } = require('../db');
const { esc, money, layout, flash } = require('../util');
const { loginUser, logoutUser, verifyPassword, requireLogin } = require('../auth');
const orders = require('../orders');

const router = express.Router();

router.get('/register', (req, res) => {
  if (req.user) return res.redirect('/');
  const body = `<h1>Create your account</h1>
  <form method="post" action="/register" class="form">
    <label>Full name <input name="name" required></label>
    <label>Email <input name="email" type="email" required></label>
    <label>Password <input name="password" type="password" required minlength="6"></label>
    <button class="btn" type="submit">Register</button>
  </form>
  <p>Already have an account? <a href="/login">Login</a></p>`;
  res.send(layout(req, 'Register', body));
});

router.post('/register', (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) { flash(req, 'error', 'All fields are required.'); return res.redirect('/register'); }
  const existing = db.get('SELECT id FROM users WHERE email = ?', String(email).toLowerCase());
  if (existing) { flash(req, 'error', 'That email is already registered — please login.'); return res.redirect('/login'); }
  const id = makeUser(name, email, password, 'buyer');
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
  const items = orders.orderItems(o.id)
    .map((i) => `${esc(i.title_snapshot)} × ${i.qty} — ${money(i.price_cents * i.qty)}`)
    .join('<br>');
  const shop = db.get('SELECT shop_name FROM sellers WHERE id = ?', o.seller_id);
  const open = db.get("SELECT * FROM disputes WHERE order_id = ? AND status = 'open'", o.id);
  let actions = '';
  if (viewer === 'buyer') {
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
    <br>Status: <strong>${esc(o.status)}</strong> · Payment: <strong>${esc(o.escrow_status)}</strong> (escrow)
    ${o.tracking ? `<br>Courier: ${esc(o.courier)} · Tracking: ${esc(o.tracking)}` : ''}
    <br>${items}
    ${viewer === 'seller' ? `<br>Deliver to: ${esc(o.buyer_name)}, ${esc(o.address)}, ${esc(o.country)} · Phone: ${esc(o.phone)}` : ''}
    <br>Total paid: <strong>${money(o.total_cents)}</strong> (items ${money(o.subtotal_cents)} + shipping ${money(o.shipping_cents)})
    ${open ? `<br><span class="badge">Dispute open — payment frozen</span>` : ''}
    </p>${actions}</div>`;
}

router.get('/account/orders', requireLogin, (req, res) => {
  const mine = db.all('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC', req.user.id);
  const body = `<h1>My orders</h1>${mine.map((o) => orderRow(o, 'buyer')).join('') || '<p>No orders yet.</p>'}`;
  res.send(layout(req, 'My Orders', body));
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
