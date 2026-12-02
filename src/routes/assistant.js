'use strict';

/**
 * Shanzone Assistant — Phase 1 stub.
 *
 * Phase 2 will turn this into a built-in AI assistant (LLM-API powered)
 * that helps buyers find products and helps sellers with listings.
 *
 * Phase 1 behaviour is deliberately honest and inert:
 *  - It makes NO external AI calls and offers NO chat.
 *  - It renders a graceful "coming soon" page whether or not
 *    AI_API_KEY is configured (see .env.example).
 *
 * Mount in src/server.js with:
 *   app.use('/assistant', require('./routes/assistant'));
 */

const express = require('express');

const router = express.Router();

function renderAssistantPage(configured) {
  const statusLine = configured
    ? 'An AI API key is configured, but the assistant itself launches in Phase&nbsp;2 — chat is not enabled in this version yet.'
    : 'The assistant is not switched on yet. When it launches, this page will become a chat window.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shanzone Assistant — Coming Soon</title>
<style>
  body { margin:0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:#f6f6f8; color:#1a1a2e; }
  .wrap { max-width: 640px; margin: 8vh auto; padding: 0 16px; }
  .card { background:#fff; border:1px solid #e3e3ea; border-top:4px solid #C9A227; border-radius:12px; padding:32px 28px; box-shadow:0 2px 10px rgba(25,25,112,.06); }
  h1 { margin:0 0 4px; font-size:26px; color:#191970; }
  .badge { display:inline-block; margin:8px 0 16px; padding:3px 10px; border-radius:999px; background:#191970; color:#fff; font-size:12px; letter-spacing:.04em; text-transform:uppercase; }
  p { line-height:1.55; }
  ul { line-height:1.6; padding-left:20px; }
  a.home { color:#191970; font-weight:600; }
</style>
</head>
<body>
  <main class="wrap">
    <section class="card">
      <h1>Shanzone Assistant</h1>
      <span class="badge">Coming soon — Phase 2</span>
      <p>We are building a built-in AI helper for Shanzone buyers and sellers. When it launches, it will be able to:</p>
      <ul>
        <li>Help buyers find products and compare options</li>
        <li>Help sellers write and improve their listings</li>
        <li>Answer common questions about orders, delivery and policies</li>
      </ul>
      <p>${statusLine}</p>
      <p><a class="home" href="/">&larr; Back to the Shanzone storefront</a></p>
    </section>
  </main>
</body>
</html>`;
}

router.get('/', (req, res) => {
  const configured = Boolean(process.env.AI_API_KEY && process.env.AI_API_KEY.trim());
  res.type('html').send(renderAssistantPage(configured));
});

module.exports = router;
