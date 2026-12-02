'use strict';

// Product variations: a listing may have zero variations (it then sells
// at its base price, exactly as before) or many — each with its own
// label ("Red — Large"), its own price in the listing's currency, and an
// optional stock count. Stock is informational only: Shanzone's rule is
// "no stock limits", so a NULL stock means unlimited and nothing here
// ever blocks a sale for stock reasons.

const { db } = require('./db');

function listingVariations(listingId) {
  return db.all('SELECT * FROM listing_variations WHERE listing_id = ? ORDER BY sort, id', listingId);
}

function getVariation(id) {
  if (!id) return null;
  return db.get('SELECT * FROM listing_variations WHERE id = ?', Number(id)) || null;
}

// Replace a listing's whole variation set (used on listing create/edit —
// the seller form always submits the complete desired set).
function replaceVariations(listingId, rows) {
  db.transaction(() => {
    db.run('DELETE FROM listing_variations WHERE listing_id = ?', listingId);
    rows.forEach((r, i) => {
      db.run('INSERT INTO listing_variations (listing_id, label, price_cents, stock, sort) VALUES (?, ?, ?, ?, ?)',
        listingId, r.label, r.price_cents, r.stock, i);
    });
  });
}

// Parse the variation rows of the seller listing form. The form submits
// repeated fields named var_label / var_price / var_stock (one value per
// row; a single row arrives as a plain string, several as an array).
// Fully blank rows are ignored (the form always shows one spare row).
// Returns { rows, errors }: rows are { label, price_cents, stock } with
// stock null when left blank (unlimited).
function parseVariationFields(body) {
  const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const labels = arr(body.var_label);
  const prices = arr(body.var_price);
  const stocks = arr(body.var_stock);
  const n = Math.max(labels.length, prices.length, stocks.length);
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const label = String(labels[i] == null ? '' : labels[i]).trim();
    const priceRaw = String(prices[i] == null ? '' : prices[i]).trim();
    const stockRaw = String(stocks[i] == null ? '' : stocks[i]).trim();
    if (!label && !priceRaw && !stockRaw) continue; // spare blank row
    const rowNo = rows.length + 1;
    if (!label) { errors.push(`Variation ${rowNo}: a label is required (e.g. "Red — Large").`); continue; }
    const price = Math.round(parseFloat(priceRaw) * 100);
    if (priceRaw === '' || !Number.isFinite(price) || price < 1) {
      errors.push(`Variation "${label}": a valid price is required.`);
      continue;
    }
    let stock = null;
    if (stockRaw !== '') {
      stock = Number(stockRaw);
      if (!Number.isInteger(stock) || stock < 0) {
        errors.push(`Variation "${label}": stock must be a whole number of 0 or more, or left blank for unlimited.`);
        continue;
      }
    }
    const key = label.toLowerCase();
    if (seen.has(key)) { errors.push(`Variation "${label}" is listed twice — each variation needs its own label.`); continue; }
    seen.add(key);
    rows.push({ label, price_cents: price, stock });
  }
  return { rows, errors };
}

module.exports = { listingVariations, getVariation, replaceVariations, parseVariationFields };
