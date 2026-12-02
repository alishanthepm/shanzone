'use strict';

// Money test — run with: npm run test:money
// Uses a throwaway database. Creates a NEW seller, a $40 product, and a
// $10-shipping order, then walks it through dispatch → ship → buyer
// confirms delivery and asserts the escrow maths:
//   commission = 10% of product price (new seller) = $4.00
//   seller balance after release = 40 − 4 + 10 shipping = $46.00
// Fails loudly (exit 1) if any number is wrong.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shanzone-money-'));
process.env.SHANZONE_DATA_DIR = tmp;
process.env.SHANZONE_DB_PATH = path.join(tmp, 'test.sqlite');
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = '<redacted>';

const assert = (cond, msg) => { if (!cond) { console.error('FAIL:', msg); process.exit(1); } console.log('ok —', msg); };

const { db, seed, makeUser } = require('../src/db');
const orders = require('../src/orders');

seed(); // admin + admin shop + seed products, in the throwaway DB

// New seller (created today → first-3-months 10% rate).
const sellerUserId = makeUser('Test Seller', 'seller@test.local', 'seller-pass', 'seller');
const sInfo = db.run(
  `INSERT INTO sellers (user_id, shop_name, owner_name, country, plan, founding)
   VALUES (?, 'Test Shop', 'Test Seller', 'Pakistan', 'basic', 0)`, sellerUserId);
const seller = db.get('SELECT * FROM sellers WHERE id = ?', sInfo.lastInsertRowid);
assert(seller.balance_cents === 0, 'new seller starts with $0.00 balance');

// $40 product (admin-approved/live, as after admin approval).
const lInfo = db.run(
  `INSERT INTO listings (seller_id, title, description, category, price_cents, shipping_cents, status)
   VALUES (?, 'Money Test Widget', 'test', 'Home Gadgets', 4000, 1000, 'live')`, seller.id);
const listing = db.get('SELECT * FROM listings WHERE id = ?', lInfo.lastInsertRowid);

// Buyer places the order ($40 product + $10 shipping).
const buyerId = makeUser('Test Buyer', 'buyer@test.local', 'buyer-pass', 'buyer');
const [orderId] = orders.createOrders(
  { id: buyerId, name: 'Test Buyer', address: '1 Test Street', phone: '03000000000', country: 'Pakistan' },
  [{ listing, qty: 1 }]
);
let order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
console.log(`order #${orderId}: subtotal=${order.subtotal_cents} shipping=${order.shipping_cents} total=${order.total_cents} commission=${order.commission_cents} net=${order.seller_net_cents} escrow=${order.escrow_status}`);
assert(order.subtotal_cents === 4000, 'subtotal is $40.00');
assert(order.shipping_cents === 1000, 'shipping is $10.00');
assert(order.total_cents === 5000, 'buyer total is $50.00');
assert(order.commission_rate_bps === 1000, 'new-seller commission rate is 10%');
assert(order.commission_cents === 400, 'commission is $4.00');
assert(order.seller_net_cents === 4600, 'seller net is $46.00');
assert(order.escrow_status === 'held', 'payment is held in escrow after checkout');
assert(db.get('SELECT balance_cents FROM sellers WHERE id = ?', seller.id).balance_cents === 0,
  'seller balance is still $0.00 while escrow is held');

// Seller dispatches (courier + tracking entered at dispatch), then marks
// shipped with no new values — shipOrder must reuse the dispatch ones.
// Buyer confirms delivery → escrow released.
orders.dispatchOrder(orderId, seller.id, 'TestCourier', 'TRK-123');
order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
assert(order.status === 'dispatched' && order.dispatched_at, 'order marked dispatched with a timestamp');
orders.shipOrder(orderId, seller.id, '', '');
order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
assert(order.status === 'shipped' && order.shipped_at, 'order marked shipped with a timestamp');
assert(order.courier === 'TestCourier' && order.tracking === 'TRK-123', 'courier + tracking from dispatch carried into shipping');
orders.confirmDelivery(orderId, buyerId);
order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
const balance = db.get('SELECT balance_cents FROM sellers WHERE id = ?', seller.id).balance_cents;
console.log(`after delivery: status=${order.status} escrow=${order.escrow_status} seller balance=${balance}`);
assert(order.status === 'delivered' && order.escrow_status === 'released', 'escrow released on delivery confirmation');
assert(balance === 4600, 'seller balance is $46.00 after escrow release');

// Dispute freeze sanity check on a second order.
const [order2Id] = orders.createOrders(
  { id: buyerId, name: 'Test Buyer', address: '1 Test Street', phone: '03000000000', country: 'Pakistan' },
  [{ listing, qty: 1 }]
);
orders.openDispute(order2Id, buyerId, 'Item not received');
const frozen = db.get('SELECT escrow_status FROM orders WHERE id = ?', order2Id);
assert(frozen.escrow_status === 'frozen', 'opening a dispute freezes the escrow');
orders.resolveDispute(db.get('SELECT id FROM disputes WHERE order_id = ?', order2Id).id, 1, 'refund', 'test refund');
const refunded = db.get('SELECT * FROM orders WHERE id = ?', order2Id);
assert(refunded.escrow_status === 'refunded', 'admin dispute resolution refunds the buyer');
assert(db.get('SELECT balance_cents FROM sellers WHERE id = ?', seller.id).balance_cents === 4600,
  'refund did not touch the seller balance from the first order');

console.log('\nMONEY TEST PASSED — $40 + $10 order → $4.00 commission (10%), seller receives $46.00.');
fs.rmSync(tmp, { recursive: true, force: true });
