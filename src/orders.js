'use strict';

// Order + escrow logic, shared by the checkout route, buyer/seller/admin
// routes and the money test. All amounts are integer cents.

const { db, logAction } = require('./db');
const { commissionBps, isDigitalListing } = require('./util');

// items: [{ listing, qty, variation? }] — listings grouped per seller;
// one order per seller. When an item carries a variation, the
// variation's price is what the buyer pays and its label is snapshotted
// onto the order item; otherwise the listing's base price applies.
// buyer: { id, name, address, phone, country }
function createOrders(buyer, items) {
  const bySeller = new Map();
  for (const { listing, qty, variation } of items) {
    if (!bySeller.has(listing.seller_id)) bySeller.set(listing.seller_id, []);
    bySeller.get(listing.seller_id).push({ listing, qty, variation: variation || null });
  }
  const orderIds = [];
  db.transaction(() => {
    for (const [sellerId, group] of bySeller) {
      const seller = db.get('SELECT * FROM sellers WHERE id = ?', sellerId);
      let subtotal = 0;
      let shipping = 0;
      for (const { listing, qty, variation } of group) {
        subtotal += (variation ? variation.price_cents : listing.price_cents) * qty;
        if (!isDigitalListing(listing)) shipping += listing.shipping_cents * qty;
      }
      const bps = commissionBps(seller);
      const commission = Math.round((subtotal * bps) / 10000);
      const total = subtotal + shipping;
      const net = total - commission;
      // One order = one seller = one currency (the listing's currency,
      // which is the seller's country currency). No conversion anywhere.
      const currency = group[0].listing.currency || (seller && seller.currency) || 'USD';
      const info = db.run(
        `INSERT INTO orders (buyer_id, seller_id, subtotal_cents, shipping_cents, total_cents, currency,
           commission_rate_bps, commission_cents, seller_net_cents, buyer_name, address, phone, country)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        buyer.id, sellerId, subtotal, shipping, total, currency, bps, commission, net,
        buyer.name, buyer.address, buyer.phone, buyer.country
      );
      const orderId = info.lastInsertRowid;
      for (const { listing, qty, variation } of group) {
        db.run(
          `INSERT INTO order_items (order_id, listing_id, title_snapshot, price_cents, qty, variation_id, variation_label)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          orderId, listing.id, listing.title,
          variation ? variation.price_cents : listing.price_cents, qty,
          variation ? variation.id : null, variation ? variation.label : ''
        );
      }
      orderIds.push(orderId);
    }
  });
  return orderIds;
}

// Seller marks the order dispatched (packed and handed to the courier
// network / on its way to the courier). Courier name + tracking number
// may be entered here, or left for the shipped step — but they must be
// on the order by the time it is marked shipped (see shipOrder).
function dispatchOrder(orderId, sellerId, courier, tracking) {
  const order = db.get('SELECT * FROM orders WHERE id = ? AND seller_id = ?', orderId, sellerId);
  if (!order) throw new Error('Order not found for this seller.');
  if (order.status !== 'placed') throw new Error('Only a placed order can be marked dispatched.');
  db.run("UPDATE orders SET status = 'dispatched', dispatched_at = datetime('now'), courier = ?, tracking = ? WHERE id = ?",
    String(courier || '').trim() || order.courier || '', String(tracking || '').trim() || order.tracking || '', orderId);
  return db.get('SELECT * FROM orders WHERE id = ?', orderId);
}

// Seller marks the order shipped (with the courier, in transit to the
// buyer). Requires a courier name and a tracking number — taken from
// this call, or from the ones already saved at dispatch.
function shipOrder(orderId, sellerId, courier, tracking) {
  const order = db.get('SELECT * FROM orders WHERE id = ? AND seller_id = ?', orderId, sellerId);
  if (!order) throw new Error('Order not found for this seller.');
  if (order.status !== 'dispatched') throw new Error('Only a dispatched order can be marked shipped — mark it dispatched first.');
  const finalCourier = String(courier || '').trim() || order.courier || '';
  const finalTracking = String(tracking || '').trim() || order.tracking || '';
  if (!finalCourier || !finalTracking) {
    throw new Error('A courier name and a tracking number are required to mark the order shipped — enter them here, or at the dispatch step.');
  }
  db.run("UPDATE orders SET status = 'shipped', courier = ?, tracking = ?, shipped_at = datetime('now') WHERE id = ?",
    finalCourier, finalTracking, orderId);
  return db.get('SELECT * FROM orders WHERE id = ?', orderId);
}

// Buyer confirms delivery → escrow released to the seller (minus commission).
function confirmDelivery(orderId, buyerId) {
  const order = db.get('SELECT * FROM orders WHERE id = ? AND buyer_id = ?', orderId, buyerId);
  if (!order) throw new Error('Order not found.');
  if (order.escrow_status === 'frozen') throw new Error('This order has an open dispute — escrow is frozen until the admin resolves it.');
  if (order.escrow_status !== 'held') throw new Error('Escrow for this order is already settled.');
  if (order.status !== 'shipped') throw new Error('Only a shipped order can be confirmed as delivered.');
  db.transaction(() => {
    db.run("UPDATE orders SET status = 'delivered', escrow_status = 'released', delivered_at = datetime('now') WHERE id = ?", orderId);
    db.run('UPDATE sellers SET balance_cents = balance_cents + ? WHERE id = ?', order.seller_net_cents, order.seller_id);
    db.run('INSERT INTO ledger (seller_id, order_id, type, amount_cents, note) VALUES (?, ?, ?, ?, ?)',
      order.seller_id, orderId, 'escrow_release', order.seller_net_cents,
      `Escrow released: total ${order.total_cents} − commission ${order.commission_cents}`);
  });
  return db.get('SELECT * FROM orders WHERE id = ?', orderId);
}

function openDispute(orderId, userId, reason) {
  const order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw new Error('Order not found.');
  const seller = db.get('SELECT * FROM sellers WHERE id = ?', order.seller_id);
  const isBuyer = order.buyer_id === userId;
  const isSeller = seller && seller.user_id === userId;
  if (!isBuyer && !isSeller) throw new Error('Only the buyer or the seller of this order can open a dispute.');
  const existing = db.get("SELECT * FROM disputes WHERE order_id = ? AND status = 'open'", orderId);
  if (existing) throw new Error('A dispute is already open for this order.');
  if (order.escrow_status !== 'held') throw new Error('Escrow for this order is already settled — disputes can only freeze held payments.');
  const info = db.run('INSERT INTO disputes (order_id, opened_by, reason) VALUES (?, ?, ?)', orderId, userId, reason);
  db.run("UPDATE orders SET escrow_status = 'frozen' WHERE id = ?", orderId);
  return info.lastInsertRowid;
}

// resolution: 'refund' | 'release'
function resolveDispute(disputeId, adminId, resolution, note) {
  const dispute = db.get('SELECT * FROM disputes WHERE id = ?', disputeId);
  if (!dispute || dispute.status !== 'open') throw new Error('Dispute is not open.');
  const order = db.get('SELECT * FROM orders WHERE id = ?', dispute.order_id);
  db.transaction(() => {
    if (resolution === 'refund') {
      db.run("UPDATE orders SET escrow_status = 'refunded', status = 'cancelled' WHERE id = ?", order.id);
      db.run('INSERT INTO ledger (seller_id, order_id, type, amount_cents, note) VALUES (?, ?, ?, ?, ?)',
        order.seller_id, order.id, 'refund', -order.total_cents, 'Buyer refunded by admin dispute resolution');
      db.run("UPDATE disputes SET status = 'resolved_refund', resolution_note = ?, resolved_at = datetime('now') WHERE id = ?", note || '', disputeId);
    } else {
      db.run("UPDATE orders SET escrow_status = 'released', status = 'delivered', delivered_at = COALESCE(delivered_at, datetime('now')) WHERE id = ?", order.id);
      db.run('UPDATE sellers SET balance_cents = balance_cents + ? WHERE id = ?', order.seller_net_cents, order.seller_id);
      db.run('INSERT INTO ledger (seller_id, order_id, type, amount_cents, note) VALUES (?, ?, ?, ?, ?)',
        order.seller_id, order.id, 'escrow_release', order.seller_net_cents, 'Escrow released to seller by admin dispute resolution');
      db.run("UPDATE disputes SET status = 'resolved_release', resolution_note = ?, resolved_at = datetime('now') WHERE id = ?", note || '', disputeId);
    }
  });
  logAction(adminId, 'dispute_' + resolution, `Dispute #${disputeId} on order #${order.id}: ${note || ''}`);
}

function orderItems(orderId) {
  return db.all('SELECT * FROM order_items WHERE order_id = ?', orderId);
}

module.exports = { createOrders, dispatchOrder, shipOrder, confirmDelivery, openDispute, resolveDispute, orderItems };
