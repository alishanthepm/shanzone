'use strict';

const express = require('express');
const { db } = require('../db');
const { esc, money, layout, flash, isDigitalListing } = require('../util');
const { requireLogin } = require('../auth');
const orders = require('../orders');

const router = express.Router();

function cartItems(req) {
  const cart = (req.session && req.session.cart) || {};
  const items = [];
  for (const [id, qty] of Object.entries(cart)) {
    const listing = db.get("SELECT * FROM listings WHERE id = ? AND status = 'live'", Number(id));
    if (listing) items.push({ listing, qty });
  }
  return items;
}

router.post('/cart/add', (req, res) => {
  const listing = db.get("SELECT * FROM listings WHERE id = ? AND status = 'live'", Number(req.body.listing_id));
  if (!listing) { flash(req, 'error', 'That product is not available.'); return res.redirect('/'); }
  if (!req.session.cart) req.session.cart = {};
  const qty = Math.max(1, Math.min(99, Number(req.body.qty) || 1));
  req.session.cart[listing.id] = (req.session.cart[listing.id] || 0) + qty;
  flash(req, 'ok', 'Added to cart.');
  res.redirect('/cart');
});

router.post('/cart/remove', (req, res) => {
  if (req.session.cart) delete req.session.cart[req.body.listing_id];
  res.redirect('/cart');
});

router.get('/cart', (req, res) => {
  const items = cartItems(req);
  let total = 0;
  const rows = items.map(({ listing, qty }) => {
    const ship = isDigitalListing(listing) ? 0 : listing.shipping_cents * qty;
    const line = listing.price_cents * qty + ship;
    total += line;
    return `<div class="order"><p><a href="/product/${listing.id}">${esc(listing.title)}</a><br>
      ${money(listing.price_cents)} × ${qty} + shipping ${isDigitalListing(listing) ? 'digital delivery' : money(listing.shipping_cents * qty)} = <strong>${money(line)}</strong></p>
      <form method="post" action="/cart/remove" class="inline"><input type="hidden" name="listing_id" value="${listing.id}"><button class="btn small warn" type="submit">Remove</button></form></div>`;
  }).join('');
  const body = `<h1>Your cart</h1>${rows || '<p>Your cart is empty.</p>'}
    ${items.length ? `<p class="total">Total: <strong>${money(total)}</strong></p>
    <p>Your payment will be held in escrow by Shanzone and released to each seller only after you confirm delivery.</p>
    <p><a class="btn" href="/checkout">Go to checkout</a></p>` : ''}`;
  res.send(layout(req, 'Cart', body));
});

router.get('/checkout', requireLogin, (req, res) => {
  const items = cartItems(req);
  if (!items.length) { flash(req, 'error', 'Your cart is empty.'); return res.redirect('/cart'); }
  const body = `<h1>Checkout</h1>
  <form method="post" action="/checkout" class="form">
    <label>Full name <input name="name" required value="${esc(req.user.name)}"></label>
    <label>Delivery address <input name="address" required placeholder="Street, city (not needed for digital documents)"></label>
    <label>Phone <input name="phone" required></label>
    <label>Country <input name="country" required></label>
    <button class="btn" type="submit">Place order — payment held in escrow</button>
  </form>
  <p>Phase 1 note: no card is charged. The order is recorded and the payment is modelled as held in escrow until you confirm delivery.</p>`;
  res.send(layout(req, 'Checkout', body));
});

router.post('/checkout', requireLogin, (req, res) => {
  const items = cartItems(req);
  if (!items.length) { flash(req, 'error', 'Your cart is empty.'); return res.redirect('/cart'); }
  const { name, address, phone, country } = req.body;
  if (!name || !address || !phone || !country) { flash(req, 'error', 'All checkout fields are required.'); return res.redirect('/checkout'); }
  const ids = orders.createOrders({ id: req.user.id, name, address, phone, country }, items);
  req.session.cart = {};
  flash(req, 'ok', `Order placed (${ids.map((i) => '#' + i).join(', ')}). Payment is held in escrow until you confirm delivery.`);
  res.redirect('/account/orders');
});

module.exports = router;
