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

function money(cents) {
  const n = Number(cents || 0);
  return '$' + (n / 100).toFixed(2);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Commission in basis points for a seller at order time.
// Owner admin shop: 0%. Pro plan: 12%. First 3 months: 10%. Standard: 15%.
function commissionBps(seller, now = new Date()) {
  if (!seller) return 1500;
  if (seller.is_admin_shop) return 0;
  if (seller.plan === 'pro') return 1200;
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

module.exports = { CATEGORIES, DIGITAL_CATEGORY, money, esc, commissionBps, isDigitalListing, payoutSummary, flash, layout };
