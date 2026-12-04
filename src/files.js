'use strict';

// Durable upload handling. The host's filesystem is ephemeral (Render free
// tier wipes it on every restart), so uploaded files — listing photos,
// identity documents, brand documents — are stored as blobs in the
// database (media_files table) and served from there. A disk copy is still
// written as a cache, but the database is the source of truth, so no
// upload ever disappears on a restart.

const fs = require('fs');
const path = require('path');
const { saveMediaFile, getMediaFile, deleteMediaFile, DATA_DIR } = require('./db');

function generatedName(originalname) {
  return Date.now() + '-' + Math.random().toString(36).slice(2, 8) +
    path.extname(originalname || '').toLowerCase();
}

// Middleware that runs AFTER multer (memory storage). Persists every
// uploaded file's bytes into the database and mirrors them to disk, then
// sets file.filename / file.path exactly as multer's disk storage used to,
// so the route handlers need no other changes.
function persistUploads(req, res, next) {
  try {
    const groups = req.files || {};
    for (const field of Object.keys(groups)) {
      for (const file of groups[field]) {
        if (!file || !file.buffer) continue;
        const name = generatedName(file.originalname);
        file.filename = name;
        file.path = path.join(DATA_DIR, 'uploads', name);
        saveMediaFile('uploads/' + name, file.mimetype, file.buffer);
        try { fs.writeFileSync(file.path, file.buffer); } catch {}
      }
    }
    next();
  } catch (e) { next(e); }
}

// Serves /files/uploads/<name> from the database. Mount BEFORE the static
// /files handler; anything not found here falls through to disk (which is
// also how the committed seed images under /files/seed/… are served).
function serveUploads(req, res, next) {
  if (!req.path.startsWith('/uploads/')) return next();
  const rel = decodeURIComponent(req.path.slice(1)); // 'uploads/<name>'
  if (rel.includes('..')) return next();
  let row = null;
  try { row = getMediaFile(rel); } catch {}
  if (!row) return next();
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.send(Buffer.from(row.data));
}

// Replaces the old disk-only removeUpload(): deletes the database blob
// (and the disk cache copy, if present).
function removeStoredUpload(file) {
  if (!file) return;
  if (file.filename) { try { deleteMediaFile('uploads/' + file.filename); } catch {} }
  if (file.path) { try { fs.unlinkSync(file.path); } catch {} }
}

module.exports = { persistUploads, serveUploads, removeStoredUpload };
