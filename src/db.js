'use strict';

// Database layer. Two drivers behind one tiny wrapper:
//  - Production (TURSO_DATABASE_URL set): the `libsql` sync client talks to
//    a remote Turso (SQLite) database, so data SURVIVES host restarts —
//    Render's free tier wipes the local filesystem on every restart, which
//    used to reset the whole marketplace back to the seed products.
//  - Local development (no env var): Node's built-in node:sqlite
//    (DatabaseSync) on a local file, exactly as before.
// Only this file touches the driver. Uploaded files are stored as blobs in
// the media_files table (see files.js) for the same reason: uploads must
// not live only on the ephemeral disk.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { currencyForCountry } = require('./util');

const DATA_DIR = process.env.SHANZONE_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'seed'), { recursive: true });

const DB_PATH = process.env.SHANZONE_DB_PATH || path.join(DATA_DIR, 'shanzone.sqlite');
const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
let raw;
if (TURSO_URL) {
  const LibsqlDatabase = require('libsql');
  raw = new LibsqlDatabase(TURSO_URL, { authToken: process.env.TURSO_AUTH_TOKEN || '' });
} else {
  const { DatabaseSync } = require('node:sqlite');
  raw = new DatabaseSync(DB_PATH);
}

const db = {
  path: DB_PATH,
  dataDir: DATA_DIR,
  exec(sql) { raw.exec(sql); },
  run(sql, ...params) {
    const info = raw.prepare(sql).run(...params);
    return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
  },
  get(sql, ...params) { return raw.prepare(sql).get(...params); },
  all(sql, ...params) { return raw.prepare(sql).all(...params); },
  transaction(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; }
    catch (e) { raw.exec('ROLLBACK'); throw e; }
  },
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'buyer',           -- buyer | seller | admin
  country TEXT DEFAULT '',
  region TEXT DEFAULT '',
  city TEXT DEFAULT '',
  postal_code TEXT DEFAULT '',
  address_doc_path TEXT DEFAULT '',              -- proof of address: bank statement or utility bill
  id_doc_path TEXT DEFAULT '',                   -- identity document: passport or identity card
  currency TEXT NOT NULL DEFAULT 'USD',          -- derived from country
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS captcha_attempts (
  ip TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER,                 -- epoch ms when the restriction ends; NULL = not restricted
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sellers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  shop_name TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  country TEXT NOT NULL,
  region TEXT DEFAULT '',
  city TEXT DEFAULT '',
  postal_code TEXT DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',          -- derived from country
  profile_photo_path TEXT DEFAULT '',            -- seller's own photo (identity check)
  id_doc_path TEXT DEFAULT '',                   -- CNIC / passport / driving licence
  verified INTEGER NOT NULL DEFAULT 0,           -- 1 once the admin verifies identity
  bank_name TEXT DEFAULT '',
  bank_account_name TEXT DEFAULT '',
  bank_account_number TEXT DEFAULT '',
  iban TEXT DEFAULT '',
  payout_method TEXT NOT NULL DEFAULT 'bank',   -- bank | payoneer
  payoneer_email TEXT DEFAULT '',
  plan TEXT NOT NULL DEFAULT 'basic',            -- basic | pro | pro6 (see PLANS in util.js)
  founding INTEGER NOT NULL DEFAULT 0,
  is_admin_shop INTEGER NOT NULL DEFAULT 0,
  subscription_waived INTEGER NOT NULL DEFAULT 0,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  strikes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',         -- active | restricted | terminated
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id INTEGER NOT NULL REFERENCES sellers(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',          -- the seller's currency at listing time
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  delivery_estimate TEXT NOT NULL DEFAULT '7–15 days',
  is_digital INTEGER NOT NULL DEFAULT 0,
  is_branded INTEGER NOT NULL DEFAULT 0,
  brand_doc_path TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',        -- pending | live | rejected
  admin_note TEXT DEFAULT '',                    -- admin-only (e.g. supplier source URL)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS listing_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id),
  kind TEXT NOT NULL,                            -- image | video
  path TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS listing_variations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id),
  label TEXT NOT NULL,                           -- e.g. "Red — Large"
  price_cents INTEGER NOT NULL,                  -- in the listing's currency
  stock INTEGER,                                 -- NULL = unlimited (no stock limits)
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_id INTEGER NOT NULL REFERENCES users(id),
  seller_id INTEGER NOT NULL REFERENCES sellers(id),
  status TEXT NOT NULL DEFAULT 'placed',         -- placed | dispatched | shipped | delivered | cancelled
  escrow_status TEXT NOT NULL DEFAULT 'held',    -- held | frozen | released | refunded
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',          -- the listing/seller currency of this order
  commission_rate_bps INTEGER NOT NULL,
  commission_cents INTEGER NOT NULL,
  seller_net_cents INTEGER NOT NULL,
  buyer_name TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  country TEXT NOT NULL,
  courier TEXT DEFAULT '',
  tracking TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  dispatched_at TEXT,
  shipped_at TEXT,
  delivered_at TEXT
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  listing_id INTEGER NOT NULL,
  title_snapshot TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  variation_id INTEGER,                          -- chosen listing_variations.id, NULL if none
  variation_label TEXT DEFAULT ''                -- snapshot of the chosen variation's label
);
CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  opened_by INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',           -- open | resolved_refund | resolved_release
  resolution_note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id INTEGER REFERENCES sellers(id),
  order_id INTEGER REFERENCES orders(id),
  type TEXT NOT NULL,                            -- escrow_release | refund | adjustment
  amount_cents INTEGER NOT NULL,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  details TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS media_files (
  path TEXT PRIMARY KEY,                 -- e.g. 'uploads/1733…-ab12cd.jpg'
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

// Safe migrations for databases created before later features: add any
// missing columns. No-op on fresh databases (the columns are already in
// the schema above).
function addColumnIfMissing(table, column, ddl) {
  const cols = db.all(`PRAGMA table_info(${table})`).map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

function migrate() {
  // Payoneer payout option.
  addColumnIfMissing('sellers', 'payout_method', "TEXT NOT NULL DEFAULT 'bank'");
  addColumnIfMissing('sellers', 'payoneer_email', "TEXT DEFAULT ''");
  // Location (country / region / city / postal code) + per-country currency.
  for (const [table, col, ddl] of [
    ['users', 'country', "TEXT DEFAULT ''"],
    ['users', 'region', "TEXT DEFAULT ''"],
    ['users', 'city', "TEXT DEFAULT ''"],
    ['users', 'postal_code', "TEXT DEFAULT ''"],
    ['users', 'currency', "TEXT NOT NULL DEFAULT 'USD'"],
    ['sellers', 'region', "TEXT DEFAULT ''"],
    ['sellers', 'city', "TEXT DEFAULT ''"],
    ['sellers', 'postal_code', "TEXT DEFAULT ''"],
    ['sellers', 'currency', "TEXT NOT NULL DEFAULT 'USD'"],
    ['listings', 'currency', "TEXT NOT NULL DEFAULT 'USD'"],
    ['orders', 'currency', "TEXT NOT NULL DEFAULT 'USD'"],
  ]) addColumnIfMissing(table, col, ddl);
  // Registration documents (proof of address + identity) on the user record.
  addColumnIfMissing('users', 'address_doc_path', "TEXT DEFAULT ''");
  addColumnIfMissing('users', 'id_doc_path', "TEXT DEFAULT ''");
  // Seller identity uploads + verification flag.
  addColumnIfMissing('sellers', 'profile_photo_path', "TEXT DEFAULT ''");
  addColumnIfMissing('sellers', 'id_doc_path', "TEXT DEFAULT ''");
  addColumnIfMissing('sellers', 'verified', 'INTEGER NOT NULL DEFAULT 0');
  // Order tracking: the dispatch stage between placed and shipped.
  addColumnIfMissing('orders', 'dispatched_at', 'TEXT');
  // Product variations: orders snapshot the chosen variation. (The
  // listing_variations table itself is created by the schema above —
  // CREATE TABLE IF NOT EXISTS — on every boot.)
  addColumnIfMissing('order_items', 'variation_id', 'INTEGER');
  addColumnIfMissing('order_items', 'variation_label', "TEXT DEFAULT ''");
  // Registration CAPTCHA attempt limits: the captcha_attempts table is
  // created by the schema above (CREATE TABLE IF NOT EXISTS) on every boot.
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

// loc (optional): { country, region, city, postalCode } captured at
// sign-up; the account currency is derived from the country.
// docs (optional): { addressDocPath, idDocPath } — the two documents
// uploaded at registration (proof of address + identity document).
function makeUser(name, email, password, role, loc, docs) {
  const l = loc || {};
  const d = docs || {};
  const salt = crypto.randomBytes(16).toString('hex');
  const info = db.run(
    `INSERT INTO users (name, email, pass_hash, salt, role, country, region, city, postal_code, currency,
       address_doc_path, id_doc_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    name, email.toLowerCase(), hashPassword(password, salt), salt, role,
    l.country || '', l.region || '', l.city || '', l.postalCode || '',
    l.country ? currencyForCountry(l.country) : 'USD',
    d.addressDocPath || '', d.idDocPath || ''
  );
  return info.lastInsertRowid;
}

const SEED_PRODUCTS = [
  {
    title: 'Turbo Jet Fan Blower — 150,000 RPM Portable Electric Air Duster & Dust Cleaner',
    price: 1316, category: 'Home Gadgets',
    images: ['seed/turbo-fan-1.jpg', 'seed/turbo-fan-2.jpg', 'seed/turbo-fan-3.jpg', 'seed/turbo-fan-4.jpg', 'seed/turbo-fan-5.jpg', 'seed/turbo-fan-6.jpg'],
    url: 'https://www.aliexpress.com/item/1005010513544564.html',
    desc: 'Powerful rechargeable turbo jet fan / air duster for cleaning keyboards, PCs, cars and home corners. Blows away dust without canned air. USB rechargeable. Ships from our dropshipping supplier — delivery in 7–15 days, tracking provided.',
  },
  {
    title: 'Garlic Press Crusher — Detachable Manual Garlic Mincer & Squeezer',
    price: 435, category: 'Kitchen',
    images: ['seed/garlic-press-1.jpg', 'seed/garlic-press-2.jpg', 'seed/garlic-press-3.jpg', 'seed/garlic-press-4.jpg', 'seed/garlic-press-5.jpg', 'seed/garlic-press-6.jpg'],
    url: 'https://www.aliexpress.com/item/1005006967503338.html',
    desc: 'Hand garlic press that minces garlic in seconds. Detachable design makes it easy to wash — no lingering smell, no electricity needed. A small tool that saves real time in the kitchen. Dropshipped — delivery in 7–15 days, tracking provided.',
  },
  {
    title: 'Triangle Powder Puff — Soft Velvet Makeup Sponge for Foundation, Black',
    price: 393, category: 'Beauty & Personal Care',
    images: ['seed/powder-puff-1.jpg', 'seed/powder-puff-2.jpg', 'seed/powder-puff-3.jpg', 'seed/powder-puff-4.jpg', 'seed/powder-puff-5.jpg'],
    url: 'https://www.aliexpress.com/item/1005008660459061.html',
    desc: 'Soft velvet triangle powder puff for smooth, even foundation and powder application. The pointed edge reaches under the eyes and around the nose. Washable and reusable. Dropshipped — delivery in 7–15 days, tracking provided.',
  },
  {
    title: 'Foldable Magnetic Car Phone Holder — 360° Rotating Dashboard Mount',
    price: 435, category: 'Car Accessories',
    images: ['seed/car-holder-1.jpg', 'seed/car-holder-2.jpg', 'seed/car-holder-3.jpg', 'seed/car-holder-4.jpg', 'seed/car-holder-5.jpg', 'seed/car-holder-6.jpg'],
    url: 'https://www.aliexpress.com/item/1005009960307408.html',
    desc: 'Strong magnetic car phone holder with a foldable arm and 360° rotation. Mounts on the dashboard so navigation stays in view, hands-free. Folds flat when not in use. Dropshipped — delivery in 7–15 days, tracking provided.',
  },
  {
    title: 'Nano Double-Sided Tape — Traceless Waterproof Reusable Adhesive Gel Tape',
    price: 435, category: 'Home Gadgets',
    images: ['seed/nano-tape-1.jpg', 'seed/nano-tape-2.jpg', 'seed/nano-tape-3.jpg', 'seed/nano-tape-4.jpg', 'seed/nano-tape-5.jpg', 'seed/nano-tape-6.jpg'],
    url: 'https://www.aliexpress.com/item/1005013255421513.html',
    desc: 'Reusable nano gel double-sided tape for hanging photos, fixing rugs, organising cables and more — without drilling holes. Waterproof, washable and removes without traces. Dropshipped — delivery in 7–15 days, tracking provided.',
  },
  {
    title: 'Stainless Steel Peeler, Zester & Grater — 3-in-1 Fruit & Vegetable Tool',
    price: 505, category: 'Kitchen',
    images: ['seed/peeler-1.jpg', 'seed/peeler-2.jpg', 'seed/peeler-3.jpg', 'seed/peeler-4.jpg', 'seed/peeler-5.jpg', 'seed/peeler-6.jpg'],
    url: 'https://www.aliexpress.com/item/1005012814768705.html',
    desc: 'One stainless-steel tool that peels, zests and grates. Sharp, rust-resistant and easy to clean — a compact 3-in-1 helper for everyday cooking. Dropshipped — delivery in 7–15 days, tracking provided.',
  },
];

function seed() {
  db.exec(SCHEMA);
  migrate();
  // Admin account from env (first run only).
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@shanzone.local').toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin-change-me';
  let admin = db.get('SELECT * FROM users WHERE email = ?', adminEmail);
  if (!admin) {
    const id = makeUser('Ali Shan (Admin)', adminEmail, adminPassword, 'admin');
    admin = db.get('SELECT * FROM users WHERE id = ?', id);
  }
  // Admin shop: Shanzone Official.
  let shop = db.get('SELECT * FROM sellers WHERE is_admin_shop = 1');
  if (!shop) {
    // The owner shop is exempt from the identity-upload requirement and
    // is verified by definition; its seeded products are priced in USD.
    const info = db.run(
      `INSERT INTO sellers (user_id, shop_name, owner_name, country, currency, verified, plan, founding, is_admin_shop, subscription_waived)
       VALUES (?, 'Shanzone Official', 'Ali Shan', 'Pakistan', 'USD', 1, 'basic', 0, 1, 1)`,
      admin.id
    );
    shop = db.get('SELECT * FROM sellers WHERE id = ?', info.lastInsertRowid);
  }
  // Seed products (first run only).
  const count = db.get('SELECT COUNT(*) AS c FROM listings WHERE seller_id = ?', shop.id);
  if (count.c === 0) {
    for (const p of SEED_PRODUCTS) {
      const info = db.run(
        `INSERT INTO listings (seller_id, title, description, category, price_cents, currency, shipping_cents, delivery_estimate, status, admin_note)
         VALUES (?, ?, ?, ?, ?, 'USD', 0, '7–15 days', 'live', ?)`,
        shop.id, p.title, p.desc, p.category, p.price,
        'Dropshipping source (AliExpress): ' + p.url
      );
      p.images.forEach((img, i) => {
        db.run('INSERT INTO listing_media (listing_id, kind, path, sort) VALUES (?, ?, ?, ?)',
          info.lastInsertRowid, 'image', img, i);
      });
    }
  }
  return { admin, shop };
}

function logAction(adminId, action, details) {
  db.run('INSERT INTO admin_actions (admin_id, action, details) VALUES (?, ?, ?)', adminId, action, details || '');
}

// Durable uploaded-file storage: bytes live in the database (media_files),
// not only on the host's ephemeral disk. `filePath` is the path the rest of
// the app already stores, e.g. 'uploads/1733…-ab12cd.jpg'.
function saveMediaFile(filePath, mime, buffer) {
  db.run('INSERT OR REPLACE INTO media_files (path, mime, data) VALUES (?, ?, ?)',
    filePath, mime || 'application/octet-stream', buffer);
}
function getMediaFile(filePath) {
  return db.get('SELECT mime, data FROM media_files WHERE path = ?', filePath);
}
function deleteMediaFile(filePath) {
  db.run('DELETE FROM media_files WHERE path = ?', filePath);
}

module.exports = { db, seed, hashPassword, makeUser, logAction, DATA_DIR, DB_PATH, saveMediaFile, getMediaFile, deleteMediaFile };
