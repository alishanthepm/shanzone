'use strict';

// Shanzone — public marketplace, Phase 1.
// Server-rendered Express app: storefront, cart/checkout with escrow,
// seller shops & listings, admin console. No build step.

const fs = require('fs');
const path = require('path');

// Minimal .env loader (no extra dependency).
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const express = require('express');
const { seed, DATA_DIR } = require('./db');
const { serveUploads } = require('./files');
const { sessionMiddleware } = require('./auth');

seed();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/files', serveUploads); // durable uploads from the database first…
app.use('/files', express.static(DATA_DIR)); // …then disk: /files/seed/…, cached uploads
app.use(sessionMiddleware);

app.use(require('./routes/storefront'));
app.use(require('./routes/account'));
app.use(require('./routes/cart'));
app.use(require('./routes/seller'));
app.use(require('./routes/admin'));
app.use('/assistant', require('./routes/assistant'));

app.use((req, res) => res.status(404).send('Not found.'));

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Shanzone Phase 1 listening on http://0.0.0.0:${PORT}`);
});
