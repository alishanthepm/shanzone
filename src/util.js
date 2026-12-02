'use strict';

// Shared helpers: money (integer cents), HTML escaping, categories,
// commission rules and the page layout used by every server-rendered page.

const CATEGORIES = [
  'Electronics',
  'Home Gadgets',
  'Kitchen',
  'Beauty & Personal Care',
  'Car Accessories',
  'Clothing & Accessories',
  'Health & Wellness',
  'Toys & Games',
  'Sports & Outdoors',
  'Beverages & Water',
  'Wood & Bamboo Products',
  'Rural & Fuel Essentials',
  'Documents & Digital Products',
];

const DIGITAL_CATEGORY = 'Documents & Digital Products';

// Countries sellers and buyers may register from (owner's list). Each
// account's currency is derived from its country — see CURRENCY_BY_COUNTRY.
const COUNTRIES = [
  'Pakistan',
  'UAE',
  'Saudi Arabia',
  'United Kingdom',
  'United States',
  'France',
  'Russia',
  'Turkey',
  'Brazil',
];

const CURRENCY_BY_COUNTRY = {
  Pakistan: 'PKR',
  UAE: 'AED',
  'Saudi Arabia': 'SAR',
  'United Kingdom': 'GBP',
  'United States': 'USD',
  France: 'EUR',
  Russia: 'RUB',
  Turkey: 'TRY',
  Brazil: 'BRL',
};

function currencyForCountry(country) {
  return CURRENCY_BY_COUNTRY[country] || 'USD';
}

function money(cents) {
  const n = Number(cents || 0);
  return '$' + (n / 100).toFixed(2);
}

// Format integer minor units with an explicit currency code, e.g.
// moneyCents(45000, 'PKR') → 'PKR 450.00'. Used wherever a listing's own
// currency applies (listings are priced in the seller's country currency).
function moneyCents(cents, currency) {
  const n = Number(cents || 0);
  return `${currency || 'USD'} ${(n / 100).toFixed(2)}`;
}

// Order lifecycle stages, in order. `at` names the orders-table timestamp
// column that records when the stage was reached (Placed uses created_at).
const ORDER_STAGES = [
  { key: 'placed', label: 'Placed', at: 'created_at' },
  { key: 'dispatched', label: 'Dispatched', at: 'dispatched_at' },
  { key: 'shipped', label: 'Shipped', at: 'shipped_at' },
  { key: 'delivered', label: 'Delivered', at: 'delivered_at' },
];

const STAGE_LABELS = {
  placed: 'Placed',
  dispatched: 'Dispatched',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

// Human-readable current stage of an order (for dashboards and admin).
function stageLabel(status) {
  return STAGE_LABELS[status] || String(status || '');
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Seller plans. The key is what is stored in sellers.plan. Prices are
// platform fees in USD (they stay in USD whatever the seller's country
// currency is — see the README). Both Pro plans carry the same Pro
// commission rate, PRO_COMMISSION_BPS, which lives here and nowhere else.
const PRO_COMMISSION_BPS = 1200; // 12%
const PLANS = {
  basic: {
    key: 'basic', name: 'Basic', priceCents: 100, termMonths: 1, pro: false,
    label: 'Basic — $1/month',
    option: 'Basic — $1/month, first month free',
  },
  pro: {
    key: 'pro', name: 'Pro', priceCents: 6000, termMonths: 12, pro: true,
    label: 'Pro — $60 / 12 months',
    option: 'Pro — $60 / 12 months, 12% commission',
  },
  pro6: {
    key: 'pro6', name: 'Pro', priceCents: 3200, termMonths: 6, pro: true,
    label: 'Pro — $32 / 6 months',
    option: 'Pro — $32 / 6 months, 12% commission',
  },
};

// Plan metadata for a stored plan key (unknown keys fall back to Basic).
function planInfo(plan) {
  return PLANS[plan] || PLANS.basic;
}

// True for every plan with Pro benefits (12% commission) — currently the
// 12-month and the 6-month Pro plans.
function isProPlan(plan) {
  const p = PLANS[plan];
  return !!(p && p.pro);
}

// Human-readable plan name + price + term for dashboards and the admin
// console, e.g. "Pro — $32 / 6 months".
function planLabel(plan) {
  return planInfo(plan).label;
}

// Commission in basis points for a seller at order time.
// Owner admin shop: 0%. Pro plan: 12%. First 3 months: 10%. Standard: 15%.
function commissionBps(seller, now = new Date()) {
  if (!seller) return 1500;
  if (seller.is_admin_shop) return 0;
  if (isProPlan(seller.plan)) return PRO_COMMISSION_BPS;
  const created = new Date(seller.created_at);
  const threeMonthsLater = new Date(created);
  threeMonthsLater.setMonth(threeMonthsLater.getMonth() + 3);
  if (now < threeMonthsLater) return 1000;
  return 1500;
}

function isDigitalListing(listing) {
  return listing && (listing.is_digital === 1 || listing.category === DIGITAL_CATEGORY);
}

// One-line summary of where a seller's payouts go: their Payoneer account
// (method + email) or their bank account (existing bank details).
function payoutSummary(s) {
  return s.payout_method === 'payoneer'
    ? `Payoneer — ${esc(s.payoneer_email)}`
    : `Bank — ${esc(s.bank_name)} ${esc(s.bank_account_name)} ${esc(s.bank_account_number)} ${esc(s.iban)}`;
}

// Shared location inputs for the registration and shop-opening forms:
// country dropdown (allowed countries only), Region, city and postal code.
function locationFields(v) {
  const x = v || {};
  const options = COUNTRIES.map(
    (c) => `<option value="${esc(c)}" ${c === x.country ? 'selected' : ''}>${esc(c)}</option>`
  ).join('');
  return `<label>Country
      <select name="country" required><option value="">Select your country</option>${options}</select></label>
    <label>Region <input name="region" required value="${esc(x.region || '')}" placeholder="State / province"></label>
    <label>City <input name="city" required value="${esc(x.city || '')}"></label>
    <label>Postal code <input name="postal_code" required value="${esc(x.postal_code || '')}"></label>`;
}

// Validate the location fields of a submitted form. Returns the values to
// store, or null after flashing a clear error.
function parseLocation(req) {
  const b = req.body;
  const country = String(b.country || '').trim();
  const region = String(b.region || '').trim();
  const city = String(b.city || '').trim();
  const postalCode = String(b.postal_code || '').trim();
  if (!COUNTRIES.includes(country)) {
    flash(req, 'error', 'Please choose your country from the list of countries Shanzone serves.');
    return null;
  }
  if (!region || !city || !postalCode) {
    flash(req, 'error', 'Region, city and postal code are all required.');
    return null;
  }
  return { country, region, city, postalCode };
}

function flash(req, type, text) {
  if (!req.session) req.session = {};
  if (!req.session.flashes) req.session.flashes = [];
  req.session.flashes.push({ type, text });
}

function takeFlashes(req) {
  if (!req.session || !req.session.flashes) return [];
  const f = req.session.flashes;
  req.session.flashes = [];
  return f;
}

function layout(req, title, body) {
  const user = req.user || null;
  const flashes = takeFlashes(req)
    .map((f) => `<div class="flash ${esc(f.type)}">${esc(f.text)}</div>`)
    .join('\n');
  const cartCount = req.session && req.session.cart
    ? Object.values(req.session.cart).reduce((a, b) => a + b, 0)
    : 0;
  const catLinks = CATEGORIES.map(
    (c) => `<a href="/category/${encodeURIComponent(c)}">${esc(c)}</a>`
  ).join('');
  const accountLinks = user
    ? `<a href="/account/orders">My Orders</a>
       ${user.role === 'seller' || user.seller ? '<a href="/seller">Seller Dashboard</a>' : '<a href="/seller/open">Sell on Shanzone</a>'}
       ${user.role === 'admin' ? '<a href="/admin">Admin</a>' : ''}
       <form method="post" action="/logout" class="inline"><button class="linkbtn" type="submit">Logout (${esc(user.name)})</button></form>`
    : `<a href="/login">Login</a> <a href="/register">Register</a> <a href="/seller/open">Sell on Shanzone</a>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — Shanzone</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header class="topbar">
  <a class="logo" href="/">Shanzone</a>
  <form class="search" method="get" action="/search">
    <input type="search" name="q" placeholder="Search products…" value="${esc((req.query && req.query.q) || '')}">
    <button type="submit">Search</button>
  </form>
  <nav class="topnav">
    <a href="/cart">Cart${cartCount ? ` (${cartCount})` : ''}</a>
    <a href="/assistant">Assistant</a>
    <a href="/policies">Policies</a>
    ${accountLinks}
  </nav>
</header>
<nav class="catnav">${catLinks}</nav>
<main class="wrap">
${flashes}
${body}
</main>
<footer class="footer">
  <p>Shanzone — original products only. Buyer payments are held in escrow until delivery is confirmed.
  Disputes are handled personally by the owner, Ali Shan. · <a href="/policies">Marketplace policies</a></p>
</footer>
</body>
</html>`;
}

module.exports = { CATEGORIES, DIGITAL_CATEGORY, COUNTRIES, CURRENCY_BY_COUNTRY, currencyForCountry, money, moneyCents, esc, ORDER_STAGES, stageLabel, PLANS, PRO_COMMISSION_BPS, planInfo, isProPlan, planLabel, commissionBps, isDigitalListing, payoutSummary, locationFields, parseLocation, flash, layout };
