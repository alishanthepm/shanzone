'use strict';

const express = require('express');
const { db } = require('../db');
const { esc, moneyCents, layout, CATEGORIES, COUNTRIES, DIGITAL_CATEGORY } = require('../util');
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
    `SELECT l.*, s.country AS seller_country FROM listings l JOIN sellers s ON s.id = l.seller_id
     WHERE l.status = 'live' AND s.status != 'terminated' ${where} ORDER BY l.created_at DESC`,
    ...params
  );
}

// ---------------------------------------------------------------------------
// Storefront filters (eBay-style sidebar). All filtering is server-side in
// this route, driven by GET query parameters so filtered views are linkable:
//   free_shipping=1 · min=<price> · max=<price> · method=dropshipping|stock
//   country=<seller country> · sort=new|price_asc|price_desc
// ---------------------------------------------------------------------------

// A listing's effective price: the cheapest variation when it has any,
// otherwise its base price. Price-range filtering and price sorts use this.
function effectivePriceCents(l) {
  const vars = listingVariations(l.id);
  return vars.length ? Math.min(...vars.map((v) => v.price_cents)) : l.price_cents;
}

// Selling method: a dropshipped listing records its supplier source in the
// admin-only note ("Dropshipping source (AliExpress): …"). A listing with
// no such record is treated as In stock.
function sellingMethod(l) {
  return /dropship/i.test(l.admin_note || '') ? 'dropshipping' : 'stock';
}

function parseFilters(req) {
  const q = req.query || {};
  const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const toCents = (v) => {
    if (v == null || String(v).trim() === '') return null;
    const n = parseFloat(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
  };
  return {
    freeShipping: q.free_shipping === '1',
    minCents: toCents(q.min),
    maxCents: toCents(q.max),
    minRaw: q.min == null ? '' : String(q.min),
    maxRaw: q.max == null ? '' : String(q.max),
    methods: arr(q.method).filter((m) => m === 'dropshipping' || m === 'stock'),
    countries: arr(q.country).filter((c) => COUNTRIES.includes(c)),
    sort: q.sort === 'price_asc' || q.sort === 'price_desc' ? q.sort : 'new',
  };
}

function filtersActive(f) {
  return f.freeShipping || f.minCents != null || f.maxCents != null
    || f.methods.length > 0 || f.countries.length > 0;
}

// The active filters as [name, value] pairs (for hidden inputs and for
// building links that carry the filters across views).
function filterPairs(f, includeSort = true) {
  const pairs = [];
  if (f.freeShipping) pairs.push(['free_shipping', '1']);
  if (f.minCents != null) pairs.push(['min', (f.minCents / 100).toFixed(2)]);
  if (f.maxCents != null) pairs.push(['max', (f.maxCents / 100).toFixed(2)]);
  for (const m of f.methods) pairs.push(['method', m]);
  for (const c of f.countries) pairs.push(['country', c]);
  if (includeSort && f.sort !== 'new') pairs.push(['sort', f.sort]);
  return pairs;
}

function pairsQs(pairs) {
  return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

function applyFilters(listings, f) {
  const priced = listings.map((l) => ({ l, price: effectivePriceCents(l) }));
  const kept = priced.filter(({ l, price }) => {
    if (f.freeShipping && l.shipping_cents !== 0) return false;
    // Price range is compared against each listing's price in its OWN
    // currency — the numbers are never converted between currencies.
    if (f.minCents != null && price < f.minCents) return false;
    if (f.maxCents != null && price > f.maxCents) return false;
    if (f.methods.length && !f.methods.includes(sellingMethod(l))) return false;
    if (f.countries.length && !f.countries.includes(l.seller_country)) return false;
    return true;
  });
  // Price sorts order by the stored price number (mixed currencies are not
  // converted — see the README). 'new' keeps the SQL order (newest first).
  if (f.sort === 'price_asc') kept.sort((a, b) => a.price - b.price);
  else if (f.sort === 'price_desc') kept.sort((a, b) => b.price - a.price);
  return kept.map((x) => x.l);
}

function sidebarHtml(ctx) {
  const { basePath, f, base, currentCategory, searchQ, matchCount } = ctx;
  const catCounts = {};
  for (const l of base) catCounts[l.category] = (catCounts[l.category] || 0) + 1;
  const catLinks = CATEGORIES
    .filter((c) => catCounts[c] > 0 || c === currentCategory)
    .map((c) => {
      const q = pairsQs(filterPairs(f));
      const href = `/category/${encodeURIComponent(c)}${q ? '?' + q : ''}`;
      return `<li><a href="${esc(href)}"${c === currentCategory ? ' class="active" aria-current="page"' : ''}>${esc(c)}</a> <span class="fcount-n">(${catCounts[c] || 0})</span></li>`;
    }).join('');
  const countryCounts = {};
  for (const l of base) countryCounts[l.seller_country] = (countryCounts[l.seller_country] || 0) + 1;
  const countryBoxes = COUNTRIES
    .filter((c) => countryCounts[c] > 0)
    .map((c) => `<label class="check"><input type="checkbox" name="country" value="${esc(c)}" ${f.countries.includes(c) ? 'checked' : ''}> ${esc(c)} (${countryCounts[c]})</label>`)
    .join('');
  const clearHref = basePath + (searchQ ? `?q=${encodeURIComponent(searchQ)}` : '');
  return `<div class="fside">
    <input type="checkbox" id="ftog" class="ftog">
    <label for="ftog" class="fbtn">Filters</label>
    <form class="filters" method="get" action="${esc(basePath)}">
      ${searchQ ? `<input type="hidden" name="q" value="${esc(searchQ)}">` : ''}
      ${f.sort !== 'new' ? `<input type="hidden" name="sort" value="${esc(f.sort)}">` : ''}
      <p class="fcount"><strong>${matchCount}</strong> matching product${matchCount === 1 ? '' : 's'}</p>
      <fieldset>
        <legend>Categories</legend>
        <ul class="fcats">${catLinks || '<li class="note">No categories yet.</li>'}</ul>
      </fieldset>
      <fieldset>
        <legend>Shipping</legend>
        <label class="check"><input type="checkbox" name="free_shipping" value="1" ${f.freeShipping ? 'checked' : ''}> Free shipping</label>
      </fieldset>
      <fieldset>
        <legend>Price range</legend>
        <div class="frange">
          <input type="number" name="min" step="0.01" min="0" placeholder="Min" value="${esc(f.minRaw)}" aria-label="Minimum price">
          <span>–</span>
          <input type="number" name="max" step="0.01" min="0" placeholder="Max" value="${esc(f.maxRaw)}" aria-label="Maximum price">
        </div>
        <p class="note">Matched against each price in its own currency — no conversion.</p>
      </fieldset>
      <fieldset>
        <legend>Selling method</legend>
        <label class="check"><input type="checkbox" name="method" value="dropshipping" ${f.methods.includes('dropshipping') ? 'checked' : ''}> Dropshipping</label>
        <label class="check"><input type="checkbox" name="method" value="stock" ${f.methods.includes('stock') ? 'checked' : ''}> In stock</label>
      </fieldset>
      ${countryBoxes ? `<fieldset>
        <legend>Seller country</legend>
        ${countryBoxes}
      </fieldset>` : ''}
      <button class="btn small" type="submit">Apply filters</button>
      <p class="clearfilters"><a href="${esc(clearHref)}">Clear all filters</a></p>
    </form>
  </div>`;
}

function sortBarHtml(ctx) {
  const { basePath, f, searchQ, matchCount } = ctx;
  const hidden = filterPairs(f, false)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  const opt = (v, label) => `<option value="${v}" ${f.sort === v ? 'selected' : ''}>${label}</option>`;
  return `<form class="sortbar" method="get" action="${esc(basePath)}">
    ${searchQ ? `<input type="hidden" name="q" value="${esc(searchQ)}">` : ''}
    ${hidden}
    <span class="rcount">${matchCount} result${matchCount === 1 ? '' : 's'}</span>
    <label>Sort by
      <select name="sort" onchange="this.form.submit()">
        ${opt('new', 'Newest first')}${opt('price_asc', 'Price: low to high')}${opt('price_desc', 'Price: high to low')}
      </select>
    </label>
    <button class="btn small" type="submit">Sort</button>
  </form>`;
}

// Shared renderer for every product-listing view (home, search, category,
// shop): heading + filter sidebar + sort bar + product grid. `base` is the
// view's own listing set (already narrowed by category / shop / search
// term); the buyer's filters narrow it further.
function browsePage(req, res, opts) {
  const { title, heading, basePath, base, currentCategory = null, searchQ = '', before = '', note = '', emptyText = 'No products yet.' } = opts;
  const f = parseFilters(req);
  const results = applyFilters(base, f);
  const clearHref = basePath + (searchQ ? `?q=${encodeURIComponent(searchQ)}` : '');
  const grid = results.length
    ? `<section class="grid">${results.map(productCard).join('')}</section>`
    : `<p>${filtersActive(f)
      ? `No products match these filters. <a href="${esc(clearHref)}">Clear all filters</a>`
      : esc(emptyText)}</p>`;
  const body = `${before}
  <h1>${esc(heading)}</h1>${note}
  <div class="browse">
    ${sidebarHtml({ basePath, f, base, currentCategory, searchQ, matchCount: results.length })}
    <div class="fresults">
      ${sortBarHtml({ basePath, f, searchQ, matchCount: results.length })}
      ${grid}
    </div>
  </div>`;
  res.send(layout(req, title, body));
}

router.get('/', (req, res) => {
  const banner = `
  <section class="banner">
    <h1>Everything sells on Shanzone</h1>
    <p>From gadgets to groceries — soft drinks and bottled water, wood &amp; bamboo goods,
    rural &amp; fuel essentials, documents of every kind, even dung cakes (uple).
    If it's genuine and you have it, you can sell it here. Buyer money stays in escrow until delivery.</p>
    <p><a class="btn" href="/seller/open">Open your shop — first month free for the first 100 sellers</a></p>
  </section>`;
  browsePage(req, res, {
    title: 'Home',
    heading: 'Products',
    basePath: '/',
    base: liveListings(),
    before: banner,
    emptyText: 'No products yet.',
  });
});

router.get('/search', (req, res) => {
  const q = (req.query.q || '').trim();
  const base = q
    ? liveListings('AND (l.title LIKE ? OR l.description LIKE ? OR l.category LIKE ?)', [`%${q}%`, `%${q}%`, `%${q}%`])
    : [];
  browsePage(req, res, {
    title: 'Search',
    heading: `Search results for “${q}”`,
    basePath: '/search',
    base,
    searchQ: q,
    emptyText: 'No matching products.',
  });
});

router.get('/category/:name', (req, res) => {
  const name = req.params.name;
  if (!CATEGORIES.includes(name)) return res.status(404).send('Unknown category.');
  const note = name === DIGITAL_CATEGORY
    ? '<p class="note">Documents are digital goods: delivered by file or email after payment — no courier needed. Sellers may only list documents they wrote themselves or have the legal right to sell.</p>'
    : '';
  browsePage(req, res, {
    title: name,
    heading: name,
    basePath: '/category/' + encodeURIComponent(name),
    base: liveListings('AND l.category = ?', [name]),
    currentCategory: name,
    note,
    emptyText: 'No products in this category yet.',
  });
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
  const note = `<p>Owner: ${esc(shop.owner_name)} · Country: ${esc(shop.country)}${shop.is_admin_shop ? ' · <strong>Official Shanzone shop</strong>' : ''}</p>`;
  browsePage(req, res, {
    title: shop.shop_name,
    heading: shop.shop_name,
    basePath: '/shop/' + shop.id,
    base: liveListings('AND l.seller_id = ?', [shop.id]),
    note,
    emptyText: 'This shop has no live products yet.',
  });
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
