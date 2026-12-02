'use strict';

const express = require('express');
const { db } = require('../db');
const { esc, moneyCents, layout, flash, isDigitalListing } = require('../util');
const { requireLogin } = require('../auth');
const orders = require('../orders');
const { listingVariations, getVariation } = require('../variations');

const router = express.Router();

// Cart lines are keyed "<listingId>:<variationId|0>" so the same product
// in two different variations is two separate lines.
function cartKey(listingId, variationId) {
  return `${listingId}:${variationId || 0}`;
}

function cartItems(req) {
  const cart = (req.session && req.session.cart) || {};
  const items = [];
  for (const [key, qty] of Object.entries(cart)) {
    const [listingId, variationId] = key.split(':').map(Number);
    const listing = db.get("SELECT * FROM listings WHERE id = ? AND status = 'live'", listingId);
    if (!listing) continue;
    let variation = null;
    if (variationId) {
      variation = getVariation(variationId);
      if (!variation || variation.listing_id !== listing.id) continue; // stale line
    }
    items.push({ listing, qty, variation, key });
  }
  return items;
}

router.post('/cart/add', (req, res) => {
  const listing = db.get("SELECT * FROM listings WHERE id = ? AND status = 'live'", Number(req.body.listing_id));
  if (!listing) { flash(req, 'error', 'That product is not available.'); return res.redirect('/'); }
  // If the listing has variations, the buyer must choose one — and it
  // must be a variation of this listing.
  const vars = listingVariations(listing.id);
  let variation = null;
  if (vars.length) {
    variation = getVariation(req.body.variation_id);
    if (!variation || variation.listing_id !== listing.id) {
      flash(req, 'error', 'Please choose a variation for this product.');
      return res.redirect('/product/' + listing.id);
    }
  }
  if (!req.session.cart) req.session.cart = {};
  const qty = Math.max(1, Math.min(99, Number(req.body.qty) || 1));
  const key = cartKey(listing.id, variation ? variation.id : 0);
  req.session.cart[key] = (req.session.cart[key] || 0) + qty;
  flash(req, 'ok', 'Added to cart.');
  res.redirect('/cart');
});

router.post('/cart/remove', (req, res) => {
  if (req.session.cart) delete req.session.cart[req.body.cart_key];
  res.redirect('/cart');
});

router.get('/cart', (req, res) => {
  const items = cartItems(req);
  // Totals are kept per currency — listings are priced in each seller's
  // own country currency and Shanzone never converts between currencies.
  const totals = {};
  const rows = items.map(({ listing, qty, variation, key }) => {
    const cur = listing.currency || 'USD';
    const unit = variation ? variation.price_cents : listing.price_cents;
    const ship = isDigitalListing(listing) ? 0 : listing.shipping_cents * qty;
    const line = unit * qty + ship;
    totals[cur] = (totals[cur] || 0) + line;
    return `<div class="order"><p><a href="/product/${listing.id}">${esc(listing.title)}</a>${variation ? `<br>Variation: <strong>${esc(variation.label)}</strong>` : ''}<br>
      ${moneyCents(unit, cur)} × ${qty} + shipping ${isDigitalListing(listing) ? 'digital delivery' : moneyCents(listing.shipping_cents * qty, cur)} = <strong>${moneyCents(line, cur)}</strong></p>
      <form method="post" action="/cart/remove" class="inline"><input type="hidden" name="cart_key" value="${esc(key)}"><button class="btn small warn" type="submit">Remove</button></form></div>`;
  }).join('');
  const totalLines = Object.entries(totals)
    .map(([cur, t]) => `<p class="total">Total (${esc(cur)}): <strong>${moneyCents(t, cur)}</strong></p>`)
    .join('');
  const body = `<h1>Your cart</h1>${rows || '<p>Your cart is empty.</p>'}
    ${items.length ? `${totalLines}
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
