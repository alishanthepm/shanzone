'use strict';

const express = require('express');
const { db, logAction } = require('../db');
const { esc, moneyCents, layout, flash, payoutSummary, ORDER_STAGES, stageLabel, planLabel } = require('../util');
const { requireAdmin } = require('../auth');
const orders = require('../orders');
const { listingVariations } = require('../variations');

const router = express.Router();
// Guard only /admin paths — this router is mounted at the app root, so an
// unscoped router.use() would block every route mounted after it.
router.use((req, res, next) => {
  if (req.path === '/admin' || req.path.startsWith('/admin/')) return requireAdmin(req, res, next);
  next();
});

router.get('/admin', (req, res) => {
  const pending = db.all(
    `SELECT l.*, s.shop_name FROM listings l JOIN sellers s ON s.id = l.seller_id
     WHERE l.status = 'pending' ORDER BY l.id`
  );
  const sellers = db.all('SELECT s.*, u.email, u.address_doc_path AS reg_address_doc_path, u.id_doc_path AS reg_id_doc_path FROM sellers s JOIN users u ON u.id = s.user_id ORDER BY s.id');
  const allUsers = db.all("SELECT * FROM users WHERE role != 'admin' ORDER BY id");
  const allOrders = db.all('SELECT * FROM orders ORDER BY id DESC LIMIT 50');
  const openDisputes = db.all(
    `SELECT d.*, o.buyer_id, o.seller_id, o.total_cents, o.currency FROM disputes d JOIN orders o ON o.id = d.order_id
     WHERE d.status = 'open' ORDER BY d.id`
  );
  const actions = db.all('SELECT * FROM admin_actions ORDER BY id DESC LIMIT 30');

  const pendingRows = pending.map((l) => {
    const imgs = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'image'", l.id).c;
    const vids = db.get("SELECT COUNT(*) AS c FROM listing_media WHERE listing_id = ? AND kind = 'video'", l.id).c;
    const vars = listingVariations(l.id);
    const varHtml = vars.length
      ? `<br>Variations: ${vars.map((x) => `${esc(x.label)} — ${moneyCents(x.price_cents, l.currency)}${x.stock != null ? ` (${x.stock} in stock)` : ''}`).join(' · ')}`
      : '';
    return `<div class="order"><p><strong>${esc(l.title)}</strong> — ${esc(l.shop_name)}<br>
      ${moneyCents(l.price_cents, l.currency)} · ${esc(l.category)} · Media: ${imgs} photos, ${vids} videos${l.is_branded ? ' · <strong>Branded</strong>' : ''}${varHtml}
      ${l.is_branded && l.brand_doc_path ? `<br>Authorisation document: <a href="/files/${esc(l.brand_doc_path)}" target="_blank">view document</a>` : ''}
      ${l.is_branded && !l.brand_doc_path ? '<br><strong>No authorisation document uploaded — reject unless the seller provides one.</strong>' : ''}
      </p>
      <form method="post" action="/admin/listings/${l.id}/approve" class="inline"><button class="btn small" type="submit">Approve${l.is_branded ? ' (document verified)' : ''}</button></form>
      <form method="post" action="/admin/listings/${l.id}/reject" class="inline"><button class="btn small warn" type="submit">Reject</button></form></div>`;
  }).join('');

  const sellerRows = sellers.map((s) => `<div class="order"><p><strong>${esc(s.shop_name)}</strong> — ${esc(s.owner_name)}, ${esc(s.country)} · ${esc(s.email)}<br>
    Country: ${esc(s.country)} · Region: ${esc(s.region || '—')} · City: ${esc(s.city || '—')} · Postal code: ${esc(s.postal_code || '—')} · Currency: <strong>${esc(s.currency || 'USD')}</strong><br>
    Plan: ${esc(planLabel(s.plan))}${s.founding ? ' · Founding' : ''}${s.is_admin_shop ? ' · Owner shop (0%)' : ''} · Balance: ${moneyCents(s.balance_cents, s.currency)} · Strikes: ${s.strikes}/3 · Status: ${esc(s.status)}
    <br>Payout: ${payoutSummary(s)}
    <br>Registration documents: ${s.reg_address_doc_path ? `Proof of address: <a href="/files/${esc(s.reg_address_doc_path)}" target="_blank">view</a>` : 'Proof of address: not uploaded'} · ${s.reg_id_doc_path ? `Identity (passport / identity card): <a href="/files/${esc(s.reg_id_doc_path)}" target="_blank">view</a>` : 'Identity (passport / identity card): not uploaded'}
    ${s.is_admin_shop ? '<br>Identity: owner shop — verification exempt.' : `<br>Identity: <strong>${s.verified ? 'Verified ✓' : 'Unverified'}</strong>
    ${s.profile_photo_path ? `<br>Profile picture: <a href="/files/${esc(s.profile_photo_path)}" target="_blank"><img src="/files/${esc(s.profile_photo_path)}" alt="Seller profile picture" style="max-width:80px;vertical-align:middle"></a>` : '<br>No profile picture uploaded.'}
    ${s.id_doc_path ? `<br>Identity document: <a href="/files/${esc(s.id_doc_path)}" target="_blank">view document</a>` : '<br>No identity document uploaded.'}
    ${!s.verified ? `<form method="post" action="/admin/sellers/${s.id}/verify" class="inline"><button class="btn small" type="submit">Verify seller (documents checked)</button></form>` : ''}`}
    </p>
    ${!s.is_admin_shop ? `<form method="post" action="/admin/sellers/${s.id}/strike" class="inline">
      <input name="reason" placeholder="Violation reason" required size="28">
      <button class="btn small warn" type="submit">Record strike</button></form>` : ''}
    </div>`).join('');

  const orderRows = allOrders.map((o) => {
    const items = orders.orderItems(o.id).map((i) => `${esc(i.title_snapshot)}${i.variation_label ? ` (${esc(i.variation_label)})` : ''} × ${i.qty}`).join(', ');
    const timeline = ORDER_STAGES.filter((s) => o[s.at]).map((s) => `${s.label} ${esc(o[s.at])}`).join(' · ');
    return `<div class="order"><p><strong>Order #${o.id}</strong> · Buyer #${o.buyer_id} · Seller #${o.seller_id} · ${esc(o.created_at)}<br>
      ${items}<br>Stage: <strong>${esc(stageLabel(o.status))}</strong>${timeline ? ` · ${timeline}` : ''}${o.courier || o.tracking ? `<br>Courier: ${esc(o.courier || '—')} · Tracking: ${esc(o.tracking || '—')}` : ''} · Escrow: ${esc(o.escrow_status)} · Total ${moneyCents(o.total_cents, o.currency)} · Commission ${moneyCents(o.commission_cents, o.currency)} (${(o.commission_rate_bps / 100).toFixed(0)}%) · Seller net ${moneyCents(o.seller_net_cents, o.currency)}</p></div>`;
  }).join('');

  const disputeRows = openDisputes.map((d) => `<div class="order"><p><strong>Dispute #${d.id}</strong> on order #${d.order_id} (total ${moneyCents(d.total_cents, d.currency)}, escrow frozen)<br>
    Opened by user #${d.opened_by}: ${esc(d.reason)}</p>
    <form method="post" action="/admin/disputes/${d.id}/resolve" class="dispute">
      <input name="note" placeholder="Resolution note">
      <button class="btn small" name="resolution" value="refund" type="submit">Refund buyer</button>
      <button class="btn small" name="resolution" value="release" type="submit">Release to seller</button>
    </form></div>`).join('');

  const userRows = allUsers.map((u) => `<div class="order"><p><strong>${esc(u.name)}</strong> · ${esc(u.email)} · Role: ${esc(u.role)} · ${esc(u.country || '—')}${u.city ? ` · ${esc(u.city)}` : ''} · Registered ${esc(u.created_at)}<br>
    Proof of address (bank statement or utility bill): ${u.address_doc_path ? `<a href="/files/${esc(u.address_doc_path)}" target="_blank">view document</a>` : 'not uploaded'}<br>
    Identity document (passport or identity card): ${u.id_doc_path ? `<a href="/files/${esc(u.id_doc_path)}" target="_blank">view document</a>` : 'not uploaded'}</p></div>`).join('');

  const actionRows = actions.map((a) => `<li>${esc(a.created_at)} — ${esc(a.action)}: ${esc(a.details)}</li>`).join('');

  const body = `<h1>Admin console — Shanzone</h1>
  <h2>Listings waiting for approval (${pending.length})</h2>${pendingRows || '<p>None.</p>'}
  <h2>Open disputes (${openDisputes.length})</h2>${disputeRows || '<p>None.</p>'}
  <h2>Sellers</h2>${sellerRows || '<p>None.</p>'}
  <h2>Registered users (${allUsers.length})</h2>${userRows || '<p>None.</p>'}
  <h2>Recent orders</h2>${orderRows || '<p>None.</p>'}
  <h2>Action log</h2><ul>${actionRows || '<li>No actions yet.</li>'}</ul>`;
  res.send(layout(req, 'Admin', body));
});

router.post('/admin/listings/:id/approve', (req, res) => {
  const l = db.get('SELECT * FROM listings WHERE id = ?', req.params.id);
  if (l) {
    db.run("UPDATE listings SET status = 'live' WHERE id = ?", l.id);
    logAction(req.user.id, 'listing_approved', `#${l.id} ${l.title}${l.is_branded ? ' (branded — document verified)' : ''}`);
    flash(req, 'ok', 'Listing approved and live.');
  }
  res.redirect('/admin');
});

router.post('/admin/listings/:id/reject', (req, res) => {
  const l = db.get('SELECT * FROM listings WHERE id = ?', req.params.id);
  if (l) {
    db.run("UPDATE listings SET status = 'rejected' WHERE id = ?", l.id);
    logAction(req.user.id, 'listing_rejected', `#${l.id} ${l.title}`);
    flash(req, 'ok', 'Listing rejected.');
  }
  res.redirect('/admin');
});

router.post('/admin/sellers/:id/verify', (req, res) => {
  const s = db.get('SELECT * FROM sellers WHERE id = ?', req.params.id);
  if (s && !s.is_admin_shop) {
    db.run('UPDATE sellers SET verified = 1 WHERE id = ?', s.id);
    logAction(req.user.id, 'seller_verified', `${s.shop_name} (identity documents checked)`);
    flash(req, 'ok', `${s.shop_name} is now verified.`);
  }
  res.redirect('/admin');
});

router.post('/admin/sellers/:id/strike', (req, res) => {
  const s = db.get('SELECT * FROM sellers WHERE id = ?', req.params.id);
  if (s && !s.is_admin_shop) {
    const strikes = s.strikes + 1;
    const status = strikes >= 3 ? 'terminated' : strikes === 2 ? 'restricted' : 'active';
    db.run('UPDATE sellers SET strikes = ?, status = ? WHERE id = ?', strikes, status, s.id);
    if (strikes >= 2) db.run("UPDATE listings SET status = 'rejected' WHERE seller_id = ? AND status = 'live'", s.id);
    logAction(req.user.id, 'strike', `${s.shop_name}: strike ${strikes} (${status}) — ${req.body.reason || ''}`);
    flash(req, 'ok', `Strike recorded for ${s.shop_name} (${strikes}/3 — ${status}).`);
  }
  res.redirect('/admin');
});

router.post('/admin/disputes/:id/resolve', (req, res) => {
  try {
    orders.resolveDispute(Number(req.params.id), req.user.id, req.body.resolution === 'refund' ? 'refund' : 'release', req.body.note || '');
    flash(req, 'ok', 'Dispute resolved.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/admin');
});

module.exports = router;
