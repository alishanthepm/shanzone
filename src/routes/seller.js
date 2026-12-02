'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db, DATA_DIR } = require('../db');
const { esc, moneyCents, layout, flash, payoutSummary, currencyForCountry, locationFields, parseLocation, CATEGORIES, DIGITAL_CATEGORY, PLANS, planLabel } = require('../util');
const { requireLogin } = require('../auth');
const orders = require('../orders');
const { listingVariations, replaceVariations, parseVariationFields } = require('../variations');
const { orderRow } = require('./account');

const router = express.Router();

const uploadDir = path.join(DATA_DIR, 'uploads');
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, Date.now() + '-' + Math.random().toString(36).slice(2, 8) + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 60 * 1024 * 1024 },
});
const mediaUpload = upload.fields([
  { name: 'images', maxCount: 8 },
  { name: 'videos', maxCount: 2 },
  { name: 'brand_doc', maxCount: 1 },
]);
// Identity uploads for the shop-opening form: the seller's own profile
// picture (image) and an identity document (image or PDF).
const identityUpload = upload.fields([
  { name: 'profile_photo', maxCount: 1 },
  { name: 'id_doc', maxCount: 1 },
]);

function removeUpload(file) {
  if (file) { try { fs.unlinkSync(file.path); } catch {} }
}

function mySeller(req) {
  return req.user ? db.get('SELECT * FROM sellers WHERE user_id = ?', req.user.id) : null;
}

// Payout method fields (bank account or Payoneer), shared by the
// shop-opening form and the dashboard payout form. Choosing Payoneer shows
// the Payoneer email field instead of the bank fields. Payoneer payouts at
// launch are arranged manually by the owner — no automatic integration.
function payoutFields(s) {
  const v = s || { payout_method: 'bank', payoneer_email: '', bank_name: '', bank_account_name: '', bank_account_number: '', iban: '' };
  const method = v.payout_method === 'payoneer' ? 'payoneer' : 'bank';
  return `<label class="check"><input type="radio" name="payout_method" value="bank" ${method === 'bank' ? 'checked' : ''}
      onchange="document.getElementById('payout-bank').style.display='block';document.getElementById('payout-payoneer').style.display='none'"> Bank account</label>
    <label class="check"><input type="radio" name="payout_method" value="payoneer" ${method === 'payoneer' ? 'checked' : ''}
      onchange="document.getElementById('payout-bank').style.display='none';document.getElementById('payout-payoneer').style.display='block'"> Payoneer</label>
    <div id="payout-bank" style="display:${method === 'bank' ? 'block' : 'none'}">
      <label>Bank name <input name="bank_name" value="${esc(v.bank_name || '')}"></label>
      <label>Account holder name <input name="bank_account_name" value="${esc(v.bank_account_name || '')}"></label>
      <label>Account number <input name="bank_account_number" value="${esc(v.bank_account_number || '')}"></label>
      <label>IBAN <input name="iban" value="${esc(v.iban || '')}"></label>
    </div>
    <div id="payout-payoneer" style="display:${method === 'payoneer' ? 'block' : 'none'}">
      <label>Payoneer email <input name="payoneer_email" type="email" value="${esc(v.payoneer_email || '')}"></label>
      <p class="note">Use the email of your own Payoneer account. At launch, Payoneer payouts are arranged manually by the owner each week — this is not an automatic transfer.</p>
    </div>`;
}

// Parse + validate the payout fields of a submitted form. Returns the
// values to store, or null after flashing an error (Payoneer email is
// required and must look like an email when Payoneer is chosen).
function parsePayout(req) {
  const b = req.body;
  if (b.payout_method === 'payoneer') {
    const email = String(b.payoneer_email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      flash(req, 'error', 'A valid Payoneer email is required when Payoneer is your payout method.');
      return null;
    }
    return { method: 'payoneer', payoneerEmail: email, bankName: '', bankAccountName: '', bankAccountNumber: '', iban: '' };
  }
  return {
    method: 'bank', payoneerEmail: '',
    bankName: b.bank_name || '', bankAccountName: b.bank_account_name || '',
    bankAccountNumber: b.bank_account_number || '', iban: b.iban || '',
  };
}

router.get('/seller/open', requireLogin, (req, res) => {
  const existing = mySeller(req);
  if (existing) return res.redirect('/seller');
  const foundingCount = db.get('SELECT COUNT(*) AS c FROM sellers WHERE founding = 1').c;
  const body = `<h1>Open your shop on Shanzone</h1>
  <p>Basic plan: $1/month — <strong>first month free</strong>. The first 100 sellers are Founding Sellers
  (${foundingCount} of 100 spots taken). Pro: $60 for 12 months, or $32 for 6 months — both with 12% commission.
  Commission is only charged when you sell: 10% for your first 3 months, then 15% (12% on Pro).</p>
  <form method="post" action="/seller/open" enctype="multipart/form-data" class="form">
    <label>Shop name <input name="shop_name" required></label>
    <label>Owner name <input name="owner_name" required value="${esc(req.user.name)}"></label>
    <h2>Your location</h2>
    <p class="note">You price your products in your own country's currency (for example PKR in Pakistan, SAR in Saudi Arabia) — it is set automatically from your country.</p>
    ${locationFields(req.user)}
    <label>Plan
      <select name="plan">${Object.values(PLANS).map((p) => `<option value="${p.key}">${esc(p.option)}</option>`).join('')}</select></label>
    <h2>Identity verification (required)</h2>
    <p class="note">Upload a clear, original photo of yourself and your identity document (CNIC, passport or driving licence — image or PDF). Your shop stays <strong>unverified</strong> until the admin has checked them; payouts go only to accounts in your own name.</p>
    <label>Your profile picture (an original photo of you) <input type="file" name="profile_photo" accept="image/*" required></label>
    <label>Identity document (CNIC / passport / driving licence) <input type="file" name="id_doc" accept="image/*,.pdf" required></label>
    <h2>Payout details (money is paid only to your own verified account)</h2>
    <p class="note">Choose how you receive your weekly payouts: your bank account, or your Payoneer account.</p>
    ${payoutFields(null)}
    <button class="btn" type="submit">Open shop</button>
  </form>`;
  res.send(layout(req, 'Open a shop', body));
});

router.post('/seller/open', requireLogin, identityUpload, (req, res) => {
  if (mySeller(req)) return res.redirect('/seller');
  const b = req.body;
  const files = req.files || {};
  const photo = (files.profile_photo || [])[0];
  const idDoc = (files.id_doc || [])[0];
  const fail = (msg) => {
    removeUpload(photo); removeUpload(idDoc);
    flash(req, 'error', msg);
    return res.redirect('/seller/open');
  };
  if (!b.shop_name || !b.owner_name) return fail('Shop name and owner name are required.');
  const loc = parseLocation(req);
  if (!loc) { removeUpload(photo); removeUpload(idDoc); return res.redirect('/seller/open'); }
  if (!photo) return fail('Your profile picture is required — upload an original photo of yourself.');
  if (!photo.mimetype.startsWith('image/')) return fail('Your profile picture must be an image file (JPG or PNG).');
  if (!idDoc) return fail('Your identity document is required — upload your CNIC, passport or driving licence (image or PDF).');
  if (!(idDoc.mimetype.startsWith('image/') || idDoc.mimetype === 'application/pdf')) {
    return fail('Your identity document must be an image or a PDF file.');
  }
  const payout = parsePayout(req);
  if (!payout) { removeUpload(photo); removeUpload(idDoc); return res.redirect('/seller/open'); }
  const foundingCount = db.get('SELECT COUNT(*) AS c FROM sellers WHERE founding = 1').c;
  const founding = foundingCount < 100 ? 1 : 0;
  const info = db.run(
    `INSERT INTO sellers (user_id, shop_name, owner_name, country, region, city, postal_code, currency,
       profile_photo_path, id_doc_path, verified,
       bank_name, bank_account_name, bank_account_number, iban, payout_method, payoneer_email, plan, founding)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    req.user.id, b.shop_name, b.owner_name, loc.country, loc.region, loc.city, loc.postalCode,
    currencyForCountry(loc.country),
    'uploads/' + photo.filename, 'uploads/' + idDoc.filename,
    payout.bankName, payout.bankAccountName,
    payout.bankAccountNumber, payout.iban, payout.method, payout.payoneerEmail,
    PLANS[b.plan] ? b.plan : 'basic', founding
  );
  db.run("UPDATE users SET role = 'seller' WHERE id = ? AND role = 'buyer'", req.user.id);
  flash(req, 'ok', founding
    ? 'Shop opened — you are a Founding Seller, your first month is free! Your identity documents are with the admin for verification.'
    : 'Shop opened — welcome to Shanzone! Your identity documents are with the admin for verification.');
  res.redirect('/seller');
});

router.get('/seller', requireLogin, (req, res) => {
  const seller = mySeller(req);
  if (!seller) return res.redirect('/seller/open');
  const listings = db.all('SELECT * FROM listings WHERE seller_id = ? ORDER BY id DESC', seller.id);
  const myOrders = db.all('SELECT * FROM orders WHERE seller_id = ? ORDER BY id DESC', seller.id);
  const listingRows = listings.map((l) => {
    const imgs = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'image'", l.id).c;
    const vids = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'video'", l.id).c;
    return `<div class="order"><p><strong>${esc(l.title)}</strong><br>
      ${moneyCents(l.price_cents, l.currency)} · ${esc(l.category)} · Status: <strong>${esc(l.status)}</strong> · Media: ${imgs} photos, ${vids} videos
      ${l.is_branded ? ' · Branded (authorisation document required)' : ''}
      <br><a href="/seller/listings/${l.id}/edit">Edit</a></p></div>`;
  }).join('');
  const orderRows = myOrders.map((o) => {
    let html = orderRow(o, 'seller');
    if (o.status === 'placed') {
      html = html.replace('</div>', `<form method="post" action="/seller/orders/${o.id}/dispatch" class="shipform">
        <input name="courier" placeholder="Courier (can add later)" value="${esc(o.courier || '')}"> <input name="tracking" placeholder="Tracking number (can add later)" value="${esc(o.tracking || '')}">
        <button class="btn small" type="submit">Mark dispatched</button></form></div>`);
    }
    if (o.status === 'dispatched') {
      html = html.replace('</div>', `<form method="post" action="/seller/orders/${o.id}/ship" class="shipform">
        <input name="courier" placeholder="Courier" value="${esc(o.courier || '')}" ${o.courier ? '' : 'required'}> <input name="tracking" placeholder="Tracking number" value="${esc(o.tracking || '')}" ${o.tracking ? '' : 'required'}>
        <button class="btn small" type="submit">Mark shipped</button></form></div>`);
    }
    if (o.escrow_status === 'held' && !db.get("SELECT id FROM disputes WHERE order_id = ? AND status = 'open'", o.id)) {
      html = html.replace('</div>', `<form method="post" action="/seller/orders/${o.id}/dispute" class="dispute">
        <input name="reason" placeholder="Reason for dispute" required>
        <button class="btn small warn" type="submit">Open dispute</button></form></div>`);
    }
    return html;
  }).join('');
  const identityBlock = seller.is_admin_shop ? '' : `<h2>Identity verification</h2>
  <p>${seller.profile_photo_path ? `<img src="/files/${esc(seller.profile_photo_path)}" alt="Your profile picture" style="max-width:120px;border-radius:8px"><br>` : 'No profile picture uploaded.<br>'}
  Identity document: ${seller.id_doc_path ? `<a href="/files/${esc(seller.id_doc_path)}" target="_blank">uploaded — view</a>` : 'not uploaded'}
  <br>Verification status: <strong>${seller.verified ? 'Verified ✓' : 'Unverified — your documents are waiting for the admin to check them'}</strong></p>`;
  const regDocsBlock = `<h2>Your uploaded documents</h2>
  <p>Proof of address (bank statement or utility bill): ${req.user.address_doc_path ? `<a href="/files/${esc(req.user.address_doc_path)}" target="_blank">uploaded — view</a>` : 'not uploaded'}
  <br>Identity document (passport or identity card): ${req.user.id_doc_path ? `<a href="/files/${esc(req.user.id_doc_path)}" target="_blank">uploaded — view</a>` : 'not uploaded'}
  <br><span class="note">These are the documents you uploaded when you created your account; the admin can view them in the console.</span></p>`;
  const body = `<h1>Seller dashboard — ${esc(seller.shop_name)}</h1>
  <p>Plan: <strong>${esc(planLabel(seller.plan))}</strong>${seller.founding ? ' · Founding Seller (first month free)' : ''}${seller.is_admin_shop ? ' · Owner shop — 0% commission, subscription waived' : ''}
  <br>Location: ${esc(seller.country)}${seller.region ? ` · ${esc(seller.region)}` : ''}${seller.city ? ` · ${esc(seller.city)}` : ''}${seller.postal_code ? ` · Postal code ${esc(seller.postal_code)}` : ''} · Your currency: <strong>${esc(seller.currency || 'USD')}</strong>
  <br>Balance (released escrow, ready for weekly payout): <strong>${moneyCents(seller.balance_cents, seller.currency)}</strong>
  <br>Strikes: <strong>${seller.strikes}</strong> / 3 ${seller.status !== 'active' ? `· Account status: <strong>${esc(seller.status)}</strong>` : ''}</p>
  ${identityBlock}
  ${regDocsBlock}
  <h2>Payout method</h2>
  <p>You receive payouts to: <strong>${payoutSummary(seller)}</strong><br>
  Payouts are weekly. You can switch between your bank account and Payoneer below.</p>
  <form method="post" action="/seller/payout" class="form">
    ${payoutFields(seller)}
    <button class="btn" type="submit">Save payout method</button>
  </form>
  <p><a class="btn" href="/seller/listings/new">+ Add a listing</a></p>
  <h2>My listings</h2>${listingRows || '<p>No listings yet.</p>'}
  <h2>Orders for my shop</h2>${orderRows || '<p>No orders yet.</p>'}`;
  res.send(layout(req, 'Seller dashboard', body));
});

router.post('/seller/payout', requireLogin, (req, res) => {
  const seller = mySeller(req);
  if (!seller) return res.redirect('/seller/open');
  const payout = parsePayout(req);
  if (!payout) return res.redirect('/seller');
  db.run(
    `UPDATE sellers SET payout_method = ?, payoneer_email = ?, bank_name = ?, bank_account_name = ?,
     bank_account_number = ?, iban = ? WHERE id = ?`,
    payout.method, payout.payoneerEmail, payout.bankName, payout.bankAccountName,
    payout.bankAccountNumber, payout.iban, seller.id
  );
  flash(req, 'ok', payout.method === 'payoneer'
    ? 'Payout method saved — weekly payouts will go to your Payoneer account.'
    : 'Payout method saved — weekly payouts will go to your bank account.');
  res.redirect('/seller');
});

function variationRow(r, cur) {
  const x = r || { label: '', price_cents: '', stock: null };
  return `<div class="varrow">
    <input name="var_label" placeholder="Label — e.g. Red — Large" value="${esc(x.label || '')}">
    <input name="var_price" type="number" step="0.01" min="0.01" placeholder="Price (${esc(cur)})" value="${x.price_cents === '' || x.price_cents == null ? '' : (x.price_cents / 100).toFixed(2)}">
    <input name="var_stock" type="number" step="1" min="0" placeholder="Stock — blank = unlimited" value="${x.stock == null ? '' : x.stock}">
  </div>`;
}

function listingForm(req, l, seller) {
  const v = l || { title: '', description: '', category: 'Home Gadgets', price_cents: '', shipping_cents: 0, delivery_estimate: '7–15 days', is_branded: 0 };
  const cur = (seller && seller.currency) || (l && l.currency) || 'USD';
  const cats = CATEGORIES.map((c) => `<option ${c === v.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const existingVars = l ? listingVariations(l.id) : [];
  const varRows = existingVars.map((r) => variationRow(r, cur)).join('') + variationRow(null, cur);
  return `<form method="post" action="${l ? '/seller/listings/' + l.id + '/edit' : '/seller/listings/new'}" enctype="multipart/form-data" class="form">
    <label>Title <input name="title" required value="${esc(v.title)}"></label>
    <label>Description <textarea name="description" rows="5" required>${esc(v.description)}</textarea></label>
    <label>Category <select name="category">${cats}</select></label>
    <label>Price (${esc(cur)} — your currency) <input name="price" type="number" step="0.01" min="0.01" required value="${v.price_cents === '' ? '' : (v.price_cents / 100).toFixed(2)}"></label>
    <fieldset class="variations">
      <legend>Variations (optional)</legend>
      <p class="note">Selling this product in more than one version — colours, sizes, models? Add one row per variation, each with its own price in ${esc(cur)}. The buyer picks one on the product page and pays that variation's price. Leave every row blank for a single-version product (the price above then applies). Stock is optional — blank means unlimited.</p>
      <div id="varrows">${varRows}</div>
      <button class="btn small" type="button" onclick="var r=document.querySelector('#varrows .varrow:last-child').cloneNode(true);r.querySelectorAll('input').forEach(function(i){i.value=''});document.getElementById('varrows').appendChild(r)">+ Add another variation</button>
    </fieldset>
    <label>Shipping charge (${esc(cur)} — leave 0 for free shipping) <input name="shipping" type="number" step="0.01" min="0" value="${(Number(v.shipping_cents || 0) / 100).toFixed(2)}"></label>
    <label>Delivery estimate <input name="delivery_estimate" value="${esc(v.delivery_estimate)}"></label>
    <label class="check"><input type="checkbox" name="is_branded" ${v.is_branded ? 'checked' : ''}> This is a branded product (authorisation document required — admin must verify it before the listing goes live)</label>
    <label>Photos (7–8 of your own) <input type="file" name="images" accept="image/*" multiple></label>
    <label>Videos (1–2 original videos of the product) <input type="file" name="videos" accept="video/*" multiple></label>
    <label>Brand authorisation document (only if branded) <input type="file" name="brand_doc"></label>
    <p class="note">Rules: original products only, no replicas. Documents &amp; Digital Products are delivered by file/email after payment — no courier — and you may only list documents you wrote yourself or have the legal right to sell. Dropshipping is allowed if the delivery time is stated honestly.</p>
    <button class="btn" type="submit">${l ? 'Save changes' : 'Submit listing'}</button>
  </form>`;
}

router.get('/seller/listings/new', requireLogin, (req, res) => {
  const seller = mySeller(req);
  if (!seller) return res.redirect('/seller/open');
  if (seller.strikes >= 2) { flash(req, 'error', 'Your account is restricted (2+ strikes) — new listings are blocked.'); return res.redirect('/seller'); }
  res.send(layout(req, 'New listing', `<h1>Add a listing</h1>${listingForm(req, null, seller)}`));
});

function validateAndSave(req, res, seller, listingId) {
  const b = req.body;
  const files = req.files || {};
  const newImages = files.images || [];
  const newVideos = files.videos || [];
  let existingImages = 0, existingVideos = 0;
  if (listingId) {
    existingImages = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'image'", listingId).c;
    existingVideos = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'video'", listingId).c;
  }
  const totalImages = existingImages + newImages.length;
  const totalVideos = existingVideos + newVideos.length;
  const errors = [];
  if (!b.title || !b.description) errors.push('Title and description are required.');
  const price = Math.round(parseFloat(b.price || '0') * 100);
  if (!price || price < 1) errors.push('A valid price is required.');
  if (!seller.is_admin_shop) {
    if (totalImages < 7 || totalImages > 8) errors.push(`Listings need 7–8 of your own photos (you have ${totalImages}).`);
    if (totalVideos < 1 || totalVideos > 2) errors.push(`Listings need 1–2 original product videos (you have ${totalVideos}).`);
  } else if (totalImages < 1) {
    errors.push('At least one photo is required.');
  }
  const parsedVars = parseVariationFields(b);
  errors.push(...parsedVars.errors);
  const isBranded = b.is_branded ? 1 : 0;
  const brandDoc = (files.brand_doc || [])[0];
  let existingDoc = '';
  if (listingId) existingDoc = db.get('SELECT brand_doc_path FROM listings WHERE id = ?', listingId).brand_doc_path || '';
  if (isBranded && !brandDoc && !existingDoc) errors.push('Branded listings must include an authorisation document (brand letter or distributor invoices in your name).');
  if (errors.length) {
    flash(req, 'error', errors.join(' '));
    return res.redirect(listingId ? `/seller/listings/${listingId}/edit` : '/seller/listings/new');
  }
  const shipping = Math.max(0, Math.round(parseFloat(b.shipping || '0') * 100));
  const isDigital = b.category === DIGITAL_CATEGORY ? 1 : 0;
  const status = seller.is_admin_shop ? 'live' : 'pending';
  let id = listingId;
  const docPath = brandDoc ? 'uploads/' + brandDoc.filename : existingDoc;
  if (id) {
    db.run(
      `UPDATE listings SET title = ?, description = ?, category = ?, price_cents = ?, shipping_cents = ?,
       delivery_estimate = ?, is_digital = ?, is_branded = ?, brand_doc_path = ?, status = ? WHERE id = ? AND seller_id = ?`,
      b.title, b.description, b.category, price, shipping, b.delivery_estimate || '7–15 days', isDigital, isBranded, docPath, status, id, seller.id
    );
  } else {
    const info = db.run(
      `INSERT INTO listings (seller_id, title, description, category, price_cents, currency, shipping_cents, delivery_estimate, is_digital, is_branded, brand_doc_path, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seller.id, b.title, b.description, b.category, price, seller.currency || 'USD', shipping, b.delivery_estimate || '7–15 days', isDigital, isBranded, docPath, status
    );
    id = info.lastInsertRowid;
  }
  let sort = existingImages;
  for (const f of newImages) db.run('INSERT INTO listing_media (listing_id, kind, path, sort) VALUES (?, ?, ?, ?)', id, 'image', 'uploads/' + f.filename, sort++);
  sort = existingVideos;
  for (const f of newVideos) db.run('INSERT INTO listing_media (listing_id, kind, path, sort) VALUES (?, ?, ?, ?)', id, 'video', 'uploads/' + f.filename, sort++);
  // The form submits the listing's complete variation set (possibly
  // empty — a single-version product).
  replaceVariations(id, parsedVars.rows);
  flash(req, 'ok', seller.is_admin_shop ? 'Listing is live.' : 'Listing submitted — it goes live after admin approval.');
  res.redirect('/seller');
}

router.post('/seller/listings/new', requireLogin, mediaUpload, (req, res) => {
  const seller = mySeller(req);
  if (!seller) return res.redirect('/seller/open');
  if (seller.strikes >= 2) { flash(req, 'error', 'Your account is restricted (2+ strikes) — new listings are blocked.'); return res.redirect('/seller'); }
  validateAndSave(req, res, seller, null);
});

router.get('/seller/listings/:id/edit', requireLogin, (req, res) => {
  const seller = mySeller(req);
  const l = seller && db.get('SELECT * FROM listings WHERE id = ? AND seller_id = ?', req.params.id, seller.id);
  if (!l) return res.status(404).send('Listing not found.');
  res.send(layout(req, 'Edit listing', `<h1>Edit listing</h1>${listingForm(req, l, seller)}`));
});

router.post('/seller/listings/:id/edit', requireLogin, mediaUpload, (req, res) => {
  const seller = mySeller(req);
  const l = seller && db.get('SELECT * FROM listings WHERE id = ? AND seller_id = ?', req.params.id, seller.id);
  if (!l) return res.status(404).send('Listing not found.');
  validateAndSave(req, res, seller, l.id);
});

router.post('/seller/orders/:id/dispatch', requireLogin, (req, res) => {
  const seller = mySeller(req);
  try {
    orders.dispatchOrder(Number(req.params.id), seller.id, req.body.courier, req.body.tracking);
    flash(req, 'ok', 'Order marked as dispatched.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/seller');
});

router.post('/seller/orders/:id/ship', requireLogin, (req, res) => {
  const seller = mySeller(req);
  try {
    orders.shipOrder(Number(req.params.id), seller.id, req.body.courier, req.body.tracking);
    flash(req, 'ok', 'Order marked as shipped.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/seller');
});

router.post('/seller/orders/:id/dispute', requireLogin, (req, res) => {
  try {
    orders.openDispute(Number(req.params.id), req.user.id, req.body.reason || 'No reason given');
    flash(req, 'ok', 'Dispute opened — the payment is frozen until the owner resolves it.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/seller');
});

module.exports = router;
