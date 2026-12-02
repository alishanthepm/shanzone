'use strict';

const express = require('express');
const { db } = require('../db');
const { esc, moneyCents, layout, CATEGORIES, DIGITAL_CATEGORY } = require('../util');
const { listingVariations } = require('../variations');

const router = express.Router();

function firstImage(listingId) {
  const m = db.get("SELECT * FROM listing_media WHERE listing_id = ? AND kind = 'image' ORDER BY sort, id LIMIT 1", listingId);
  return m ? '/files/' + m.path : '';
}

function productCard(l) {
  const img = firstImage(l.id);
  const shop = db.get('SELECT shop_name FROM sellers WHERE id = ?', l.seller_id);
  const vars = listingVariations(l.id);
  const priceHtml = vars.length
    ? `From ${moneyCents(Math.min(...vars.map((x) => x.price_cents)), l.currency)} · ${vars.length} variations`
    : moneyCents(l.price_cents, l.currency);
  return `<article class="card">
    <a href="/product/${l.id}">${img ? `<img src="${esc(img)}" alt="${esc(l.title)}">` : '<div class="noimg">No photo</div>'}</a>
    <h3><a href="/product/${l.id}">${esc(l.title)}</a></h3>
    <p class="price">${priceHtml}</p>
    <p class="ship">${l.category === DIGITAL_CATEGORY || l.is_digital ? 'Digital delivery — no courier' : (l.shipping_cents === 0 ? 'FREE shipping' : 'Shipping ' + moneyCents(l.shipping_cents, l.currency))} · ${esc(l.delivery_estimate)}</p>
    <p class="shop">Sold by <a href="/shop/${l.seller_id}">${esc(shop ? shop.shop_name : '')}</a></p>
  </article>`;
}

function liveListings(where = '', params = []) {
  return db.all(
    `SELECT l.* FROM listings l JOIN sellers s ON s.id = l.seller_id
     WHERE l.status = 'live' AND s.status != 'terminated' ${where} ORDER BY l.created_at DESC`,
    ...params
  );
}

router.get('/', (req, res) => {
  const listings = liveListings();
  const body = `
  <section class="banner">
    <h1>Everything sells on Shanzone</h1>
    <p>From gadgets to groceries — soft drinks and bottled water, wood &amp; bamboo goods,
    rural &amp; fuel essentials, documents of every kind, even dung cakes (uple).
    If it's genuine and you have it, you can sell it here. Buyer money stays in escrow until delivery.</p>
    <p><a class="btn" href="/seller/open">Open your shop — first month free for the first 100 sellers</a></p>
  </section>
  <section class="grid">${listings.map(productCard).join('') || '<p>No products yet.</p>'}</section>`;
  res.send(layout(req, 'Home', body));
});

router.get('/search', (req, res) => {
  const q = (req.query.q || '').trim();
  const listings = q
    ? liveListings('AND (l.title LIKE ? OR l.description LIKE ? OR l.category LIKE ?)', [`%${q}%`, `%${q}%`, `%${q}%`])
    : [];
  const body = `<h1>Search results for “${esc(q)}”</h1>
    <section class="grid">${listings.map(productCard).join('') || '<p>No matching products.</p>'}</section>`;
  res.send(layout(req, 'Search', body));
});

router.get('/category/:name', (req, res) => {
  const name = req.params.name;
  if (!CATEGORIES.includes(name)) return res.status(404).send('Unknown category.');
  const listings = liveListings('AND l.category = ?', [name]);
  const note = name === DIGITAL_CATEGORY
    ? '<p class="note">Documents are digital goods: delivered by file or email after payment — no courier needed. Sellers may only list documents they wrote themselves or have the legal right to sell.</p>'
    : '';
  const body = `<h1>${esc(name)}</h1>${note}
    <section class="grid">${listings.map(productCard).join('') || '<p>No products in this category yet.</p>'}</section>`;
  res.send(layout(req, name, body));
});

router.get('/product/:id', (req, res) => {
  const l = db.get("SELECT * FROM listings WHERE id = ? AND status = 'live'", req.params.id);
  if (!l) return res.status(404).send('Product not found.');
  const media = db.all('SELECT * FROM listing_media WHERE listing_id = ? ORDER BY sort, id', l.id);
  const shop = db.get('SELECT * FROM sellers WHERE id = ?', l.seller_id);
  const gallery = media.map((m) => m.kind === 'image'
    ? `<img class="gal" src="/files/${esc(m.path)}" alt="${esc(l.title)}">`
    : `<video class="gal" controls src="/files/${esc(m.path)}"></video>`).join('');
  const digital = l.is_digital || l.category === DIGITAL_CATEGORY;
  const vars = listingVariations(l.id);
  const startPrice = vars.length ? vars[0].price_cents : l.price_cents;
  const variationPicker = vars.length ? `
      <fieldset class="variations">
        <legend>Choose a variation</legend>
        ${vars.map((x, i) => `<label class="check"><input type="radio" name="variation_id" value="${x.id}" data-price="${x.price_cents}" ${i === 0 ? 'checked' : ''} onchange="document.getElementById('pprice').textContent=this.dataset.cur+' '+(Number(this.dataset.price)/100).toFixed(2)" data-cur="${esc(l.currency || 'USD')}"> ${esc(x.label)} — ${moneyCents(x.price_cents, l.currency)}${x.stock != null ? ` · ${x.stock} in stock` : ''}</label>`).join('')}
      </fieldset>` : '';
  const body = `
  <article class="product">
    <div class="gallery">${gallery || '<div class="noimg">No photo</div>'}</div>
    <div class="pinfo">
      <h1>${esc(l.title)}</h1>
      <p class="price big" id="pprice">${moneyCents(startPrice, l.currency)}</p>
      <p>${digital ? 'Digital delivery (file / email after payment) — no courier.' : (l.shipping_cents === 0 ? '<strong>FREE shipping</strong>' : 'Shipping: ' + moneyCents(l.shipping_cents, l.currency))} · Delivery estimate: ${esc(l.delivery_estimate)}</p>
      <p>Sold by <a href="/shop/${shop.id}">${esc(shop.shop_name)}</a> (${esc(shop.country)})</p>
      <p class="escrow-note">Your payment is held in escrow by Shanzone and only released to the seller after you confirm delivery.</p>
      <form method="post" action="/cart/add">
        <input type="hidden" name="listing_id" value="${l.id}">
        ${variationPicker}
        <label>Qty <input type="number" name="qty" value="1" min="1" max="99"></label>
        <button class="btn" type="submit">Add to cart</button>
      </form>
      <h2>Description</h2>
      <p>${esc(l.description).replace(/\n/g, '<br>')}</p>
      <p class="cat">Category: <a href="/category/${encodeURIComponent(l.category)}">${esc(l.category)}</a></p>
    </div>
  </article>`;
  res.send(layout(req, l.title, body));
});

router.get('/shop/:id', (req, res) => {
  const shop = db.get('SELECT * FROM sellers WHERE id = ?', req.params.id);
  if (!shop || shop.status === 'terminated') return res.status(404).send('Shop not found.');
  const listings = liveListings('AND l.seller_id = ?', [shop.id]);
  const body = `<h1>${esc(shop.shop_name)}</h1>
    <p>Owner: ${esc(shop.owner_name)} · Country: ${esc(shop.country)}${shop.is_admin_shop ? ' · <strong>Official Shanzone shop</strong>' : ''}</p>
    <section class="grid">${listings.map(productCard).join('') || '<p>This shop has no live products yet.</p>'}</section>`;
  res.send(layout(req, shop.shop_name, body));
});

router.get('/policies', (req, res) => {
  const body = `
  <article class="policies">
    <h1>Shanzone marketplace policies</h1>
    <h2>Original products only</h2>
    <p>Every product on Shanzone must be genuine. Replicas and counterfeits are banned in all cases — no document can authorise a fake.</p>
    <h2>Branded products need authorisation</h2>
    <p>Branded products (for example Coke or Pepsi drinks) may only be listed by sellers whose brand authorisation letter or authorised-distributor invoices — in the seller's own name — have been verified by the admin before the listing goes live.</p>
    <h2>Listing media rule</h2>
    <p>Every listing must carry 7–8 of the seller's own photos and 1–2 original videos, so buyers can see the seller genuinely has the product. (The owner's own shop may list with photos only.)</p>
    <h2>Escrow buyer protection</h2>
    <p>Buyer money is held by the platform in escrow and released to the seller only after the buyer confirms delivery. If something goes wrong, either side can open a dispute — the money stays frozen until the owner resolves it.</p>
    <h2>How money moves at launch</h2>
    <p>At launch, buyers pay by <strong>cash on delivery, bank transfer, or Payoneer</strong>. Every payment is confirmed manually by the admin and only then recorded as held in escrow — Payoneer at launch is a manual payment option (a payment request or transfer that the admin confirms), not an automatic checkout gateway. Sellers receive <strong>weekly payouts</strong> to their own bank account or their own Payoneer account, whichever they chose in their shop settings.</p>
    <h2>Returns &amp; refunds</h2>
    <p>Buyers are covered for 30 days: if the item does not arrive, or is not what was described, a dispute can be opened and the escrowed payment refunded.</p>
    <h2>Seller performance &amp; the 3-strike ladder</h2>
    <p>Sellers must ship on time, answer buyers within 24 hours and keep orders defect-free. Rule violations are recorded as strikes:</p>
    <ul>
      <li><strong>Strike 1:</strong> warning + the listing is removed.</li>
      <li><strong>Strike 2:</strong> account restricted — all listings come down, new listings and orders are blocked.</li>
      <li><strong>Strike 3:</strong> account terminated permanently.</li>
    </ul>
    <h2>No off-platform deals</h2>
    <p>Deals started on Shanzone stay on Shanzone. Directing buyers off-platform, or putting outside contact details in listings or messages, is a violation.</p>
    <h2>Digital documents</h2>
    <p>Documents &amp; Digital Products are delivered by file or email after payment. Sellers may only list documents they wrote themselves or have the legal right to sell — no pirated books, copied notes or publisher test banks.</p>
    <h2>Regions &amp; currencies</h2>
    <p>Shanzone serves Pakistan, the UAE, Saudi Arabia, the United Kingdom, the United States, France, Russia, Turkey and Brazil. Everyone gives their country, region, city and postal code when they sign up. Prices are shown in the <strong>seller's own country currency</strong> — PKR for Pakistan, AED for the UAE, SAR for Saudi Arabia, GBP for the United Kingdom, USD for the United States, EUR for France, RUB for Russia, TRY for Turkey and BRL for Brazil. Each order is settled in the currency of its listing; Shanzone does not convert between currencies.</p>
    <h2>Seller identity verification</h2>
    <p>To open a shop, a seller uploads an original photo of themselves and an identity document (CNIC, passport or driving licence). The shop stays unverified until the admin has checked the documents, and payouts are made only to bank or Payoneer accounts in the seller's own name.</p>
    <h2>Plans &amp; commission</h2>
    <p>Basic plan $1/month (first month free for the first 100 sellers); Pro $60 for 12 months, or Pro $32 for 6 months — the same Pro benefits and 12% commission either way. Commission is charged only when you sell: 10% for a seller's first 3 months, 15% standard, 12% on Pro, 0% for the owner's own shop.</p>
  </article>`;
  res.send(layout(req, 'Policies', body));
});

module.exports = router;
