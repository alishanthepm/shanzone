# Shanzone — Public Marketplace (Phase 1)

A real, deployable multi-vendor marketplace with Amazon/eBay-style ordering:
storefront, cart & checkout, escrow-held payments, seller shops and listings,
and an admin console. Server-rendered Express app — no build step.

## Run it locally

Requirements: **Node.js ≥ 22.5** (the app uses the built-in `node:sqlite`
driver — see "Tech notes" below).

```bash
cd ~/workspace/shanzone-public
cp .env.example .env        # then edit .env — set a strong ADMIN_PASSWORD
npm start                   # → node src/server.js, http://localhost:3000
```

Configuration (`.env`): `PORT`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and
`AI_API_KEY` (Phase 2 placeholder only — see the Phase 2 section below).

## Seeded admin & shop (first run)

On first start the app seeds itself automatically:

- **Admin account** from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env`
  (defaults `admin@shanzone.local` / `admin-change-me` — change these).
  The admin uses the normal `/login` page and gets the `/admin` console.
- **Admin shop "Shanzone Official"** — owner Ali Shan, Pakistan, 0%
  commission, subscription waived, may list with photos only.
- **The shop's 6 real products**, live, free shipping, 7–15 day delivery,
  each with its AliExpress dropshipping source URL in the admin-only note:
  Turbo Jet Fan Blower ($13.16), Garlic Press Crusher ($4.35), Triangle
  Powder Puff ($3.93), Foldable Magnetic Car Phone Holder ($4.35), Nano
  Double-Sided Tape ($4.35), Stainless Steel Peeler/Zester/Grater ($5.05).
  Seed prices follow the owner's pricing rule: **price = the higher of
  cost ÷ 0.75 (25% profit margin on the selling price) or cost + $3.00
  (a minimum $3 profit per product)**.
- **Product photos:** every seeded product carries a real gallery of 5–6
  photos taken from its AliExpress supplier listing (`data/seed/*.jpg`:
  6 each for the Turbo Jet Fan, Garlic Press, Car Phone Holder, Nano Tape
  and Peeler, and 5 for the Powder Puff). The first photo in each set is
  the cover image; the rest render as the product-page gallery. No
  placeholder images are used.

## What Phase 1 includes

- **Auth** — register / login / logout, scrypt-hashed passwords, roles
  (buyer / seller / admin), DB-backed sessions. Registration captures the
  account's location: country (dropdown, allowed countries only),
  region, city and postal code, and requires two uploaded documents —
  proof of address (bank statement or utility bill) and an identity
  document (passport or identity card), an image or PDF each (see the
  "Registration documents" section below) — and is protected by a
  built-in CAPTCHA that must be solved before the account is created —
  4 attempts per connection, then a 26-hour restriction (see the
  "Registration CAPTCHA" section below).
- **Regions & currencies** — accounts are located in one of the nine
  allowed countries (Pakistan, UAE, Saudi Arabia, United Kingdom, United
  States, France, Russia, Turkey, Brazil) and each account's currency is
  derived from its country (PKR, AED, SAR, GBP, USD, EUR, RUB, TRY, BRL).
  Sellers price listings in their own currency; product cards and pages
  show the price with its currency code (e.g. "PKR 450.00"). Orders are
  settled per-order in the listing's currency — no conversion anywhere.
  The seeded owner-shop products remain priced in USD.
- **Seller identity verification** — opening a shop requires an original
  profile picture of the seller and an identity document (CNIC, passport
  or driving licence; image or PDF). The shop stays *unverified* until
  the admin checks the documents in the admin console and verifies it;
  the seller dashboard shows the photo and the verification status. The
  owner's admin shop is exempt.
- **Storefront** — homepage with search, category navigation, product grid
  and the "Everything sells on Shanzone" banner; product pages with media
  gallery; per-shop pages; a Policies page (originals only, branded
  authorisation, 3-strike ladder, escrow protection, 30-day returns).
  Every product-listing view (home, search, category, shop) carries an
  eBay-style filter sidebar — free shipping, price range, selling method,
  seller country, categories with counts — plus a sort control (see the
  "Storefront filters" section below).
- **Categories** — general categories plus *Beverages & Water*,
  *Wood & Bamboo Products*, *Rural & Fuel Essentials* and
  *Documents & Digital Products* (digital goods: file/email delivery after
  payment, no courier charge; only documents the seller owns or may
  legally sell).
- **Cart + checkout** — session cart; checkout form (name, address, phone,
  country); one order per seller per checkout, with commission computed at
  order time: **10%** in a seller's first 3 months, **15%** standard,
  **12%** Pro plan, **0%** for the owner's shop.
- **Escrow flow** — payment is recorded as *held* at checkout; the seller
  marks the order dispatched, then shipped (courier + tracking); the buyer
  confirms delivery and the escrow is *released* to the seller's balance
  minus commission. Balances and every release/refund are written to a
  ledger.
- **Order tracking** — every order moves through Placed → Dispatched →
  Shipped → Delivered, each stage timestamped; buyers follow it live on
  a tracking page (see the "Order tracking" section below).
- **Product variations** — a listing may carry variations (colour,
  size, model…), each with its own price; the buyer picks one on the
  product page and the order snapshots that variation's label and price
  (see the "Product variations" section below).
- **Disputes** — buyer or seller can open a dispute on an order with held
  escrow; the payment freezes; the admin resolves it (refund the buyer or
  release to the seller). Disputes are handled personally by the owner.
- **Sellers** — open a shop (Basic $1/month, first month free for the first
  100 "Founding Sellers"; Pro $60/12 months or Pro $32/6 months — see
  "Seller plans" below) with their location
  (country / region / city / postal code), the required identity uploads
  (profile picture + identity document), and bank **or Payoneer**
  payout details (sellers choose the payout method in their shop settings
  and can switch later from the dashboard; the admin console shows each
  seller's method. Payoneer at launch is manual — a payment request or
  transfer confirmed by the admin — not an automatic gateway);
  listing form enforces the media rule (**7–8 own photos + 1–2 original
  videos**; owner shop exempt) and the branded rule (authorisation document
  upload; admin verifies before the listing goes live); seller dashboard
  with listings, orders, balance and strikes.
- **Admin console** (`/admin`) — approve/reject pending listings and verify
  branded documents, view each seller's country / region / city / postal
  code / currency together with their uploaded profile picture and
  identity document and verify the seller once checked, record strikes
  (strike 2 restricts the account and takes listings down; strike 3
  terminates it), view sellers / orders / open disputes, resolve
  disputes, and a full action log.

## Regions, currencies & seller verification

- **Location at sign-up.** Registration and the shop-opening form both
  capture **country** (a dropdown limited to Pakistan, UAE, Saudi
  Arabia, United Kingdom, United States, France, Russia, Turkey and
  Brazil), **Region** (state/province, free text), **city** and
  **postal code** (required). All four are stored on the user record;
  the shop-opening form stores them on the seller record too (prefilled
  from the account) and the admin console shows them on each seller row.
- **Currency map.** Each account's currency is derived from its country:
  Pakistan → **PKR**, UAE → **AED**, Saudi Arabia → **SAR**, United
  Kingdom → **GBP**, United States → **USD**, France → **EUR**,
  Russia → **RUB**, Turkey → **TRY**, Brazil → **BRL**.
- **Pricing.** A seller sets listing prices in their own account
  currency (the listing form labels the price field with it). The
  currency is stored on the listing and snapshotted onto each order, so
  commission and escrow maths always run per-order in that one currency
  — the platform never converts between currencies. Product cards,
  product pages, cart, order views and the admin console all show
  amounts with their currency code. The six seeded products of the
  owner's shop keep their original USD prices. Plan fees ($1 Basic;
  Pro $60 for 12 months or $32 for 6 months) are platform fees and stay
  in USD.
- **Identity uploads.** The shop-opening form requires (a) an original
  **profile picture** of the seller (image) and (b) an **identity
  document** — CNIC, passport or driving licence (image or PDF). Files
  are stored with the other uploads under `data/uploads/` and the
  references saved on the seller record. A seller is **unverified**
  until the admin opens the seller row in the admin console, checks the
  photo and document, and clicks *Verify seller* (logged in the action
  log). The seller dashboard shows the uploaded photo and the document /
  verification status. The seeded admin shop "Shanzone Official" is
  exempt from the upload requirement and is seeded as verified.

## Order tracking

Every order has a four-stage lifecycle — **Placed → Dispatched → Shipped
→ Delivered** — and each stage records its own timestamp on the order
(`created_at`, `dispatched_at`, `shipped_at`, `delivered_at`; the
`dispatched_at` column is added to older databases by the usual
`migrate()` step). A cancelled order (admin refund after a dispute)
leaves the timeline at the stage it had reached.

- **Seller actions** (seller dashboard, per order; each button appears
  only at the correct stage): *Mark dispatched* on a placed order, then
  *Mark shipped* on a dispatched one. The courier name and tracking
  number can be entered at **either** step — at dispatch, or at the
  shipped step — but both must be on the order before it can be marked
  shipped; the shipped action reuses whatever was saved at dispatch.
- **Buyer tracking page** — every order in *My Orders* has a **Track
  order** link (`/account/orders/<id>/track`, visible only to that
  order's buyer). It shows the stage timeline with a ✓ and the date/time
  (UTC) of each completed stage, the courier name and tracking number
  once the seller has them, and the *Confirm delivery* button while the
  order is shipped — confirming delivery releases the escrow exactly as
  before. Delivery can only be confirmed at the shipped stage.
- **Admin** — the admin console's orders list shows each order's current
  stage, the timestamps of the stages reached, and its courier/tracking.

The escrow flow is unchanged: payment stays *held* through dispatch and
shipping, disputes still freeze it, and it is *released* to the seller
(minus commission) when the buyer confirms delivery.

## Product variations

A seller who sells one product in several versions — colours, sizes,
models — can add **variations** to a listing. Variations are stored in
a `listing_variations` table (label, price, optional stock); orders
snapshot the chosen variation's id, label and price onto the order item
(`order_items.variation_id` / `variation_label`, added to older
databases by the usual `migrate()` step).

- **Seller form.** The create/edit listing form has an optional
  *Variations* section: one row per variation with a label (e.g.
  "Red — Large"), its own price in the listing's currency, and an
  optional stock count. Rows can be added with the "+ Add another
  variation" button; submitting the form replaces the listing's whole
  variation set, so clearing every row returns the listing to a
  single-version product. Validation: every non-blank row needs a label
  and a valid price, stock must be a whole number of 0 or more when
  given, and duplicate labels are rejected. Stock is informational
  only — Shanzone's "no stock limits" rule stands, so a blank stock
  means unlimited and stock never blocks a sale.
- **Product page.** If a listing has variations, the buyer must choose
  one (radio buttons, the first pre-selected); the displayed price
  updates to the chosen variation's price as they pick. Product cards
  show "From <lowest variation price> · N variations". A listing
  without variations looks and sells exactly as before, at its base
  price.
- **Cart & orders.** Each cart line is one listing + one variation
  (the same product in two variations is two lines) and shows the
  variation label and its price. At checkout the order item records
  the variation's label and price snapshot in the listing's currency;
  order totals, commission and escrow are computed from the variation
  price, exactly as they are from a base price. The variation label
  appears in the buyer's orders list, on the tracking page, in the
  seller dashboard's order rows, and in the admin console's orders
  view; the admin listing-approval view lists a pending listing's
  variations and their prices.

## Storefront filters

Every product-listing view — the homepage, search results, category pages
and shop pages — shows an **eBay-style filter sidebar** next to the
results, with a sort control above them. Filtering is done server-side in
the storefront route from **GET query parameters**, so every filtered
view has a shareable link and the current search term (`q`) stays applied
alongside the filters:

- **Categories** — the sidebar lists the categories that have live
  products in the current view, each with its product count; the links
  use the same `/category/<name>` URLs as the top navigation (which is
  unchanged) and carry the other active filters with them.
- **Free shipping** (`free_shipping=1`) — only listings whose shipping
  charge is zero.
- **Price range** (`min` / `max`, in major units, e.g. `min=1.00&max=1.70`)
  — matched against each listing's **effective price**: the cheapest
  variation's price when the listing has variations, otherwise its base
  price. Prices exist in several currencies and are **never converted**:
  the entered numbers are compared against each listing's stored price in
  its own currency, exactly as entered.
- **Selling method** (`method=dropshipping` and/or `method=stock`) — a
  listing counts as *Dropshipping* when it carries a recorded
  dropshipping supplier source (the admin-only supplier note, e.g.
  "Dropshipping source (AliExpress): …"); a listing with no method
  recorded counts as *In stock*.
- **Seller country** (`country=<name>`, repeatable) — only the countries
  that actually have live listings in the current view are offered, each
  with its product count.
- **Sort** (`sort=`) — *Newest first* (the default), *Price: low to
  high* or *Price: high to low*. Price sorts order by the stored price
  number (the same effective price as the range filter); mixed currencies
  are not converted.

The sidebar shows how many products match, and its **Clear all filters**
link returns to the unfiltered view (keeping the category, shop or search
term). On narrow screens the sidebar collapses behind a **Filters**
toggle above the results.

## Registration documents

Creating an account — buyer or seller, both use the same registration
form — requires uploading **two documents**, alongside the location
fields and the CAPTCHA:

1. **Proof of address** — a **bank statement or utility bill**.
2. **Identity document** — a **passport or identity card**.

- **Both are required.** Registration without either file is rejected
  with a clear error and no account is created. Each file must be an
  image or a PDF — the same mimetype validation as the seller
  shop-opening uploads.
- **Ordering & cleanup.** The CAPTCHA is verified before the account is
  created; because the multipart form must be parsed before its fields
  (including the CAPTCHA answer) exist, uploaded files reach the disk
  first — and every rejected registration (wrong CAPTCHA, missing or
  invalid document, duplicate email, bad location) deletes them again,
  so no orphaned files are kept for an account that was never created.
- **Storage.** The files live with the other uploads under
  `data/uploads/`; the references are stored on the user record
  (`users.address_doc_path` / `users.id_doc_path`, added to older
  databases by the usual `migrate()` step).
- **Who sees them.** The admin console shows both documents on each
  seller row (via the seller's user record) and in its **Registered
  users** list, which covers every registered user — buyers included.
  The seller dashboard shows the seller their own two documents under
  "Your uploaded documents".
- These are separate from the **shop-opening** identity uploads
  (profile picture + identity document on the seller record, checked
  when the admin verifies the seller) — those are unchanged.

## Registration CAPTCHA

Creating an account — buyer or seller, both use the same registration
form — requires solving a CAPTCHA first. It is **built into the app**
(`src/captcha.js`): no external service, no API key, no new dependency.

- **Challenge.** A random 6-character code (letters + digits, with easily
  confused characters excluded — no 0/O, no 1/l/I) is rendered as an SVG
  image with distortion: each character is rotated, offset and drawn in
  a different font and size, over background noise dots and lines with
  two wavy lines across the text. The SVG is pure server-side string
  generation — no canvas or image library.
- **Storage.** The expected answer is stored only in the visitor's
  server-side session. It never appears in the page HTML or in the image
  URL (the image is served from the fixed path `/captcha.svg`, and each
  character is a separate SVG element, so the full code never appears as
  a contiguous string in the response either).
- **Form.** The registration form shows the picture, a "New code" button
  that loads a fresh challenge, and an input labelled "Type the
  characters you see". Verification happens **before** the account is
  created and is case-insensitive: a wrong, missing or expired code
  creates no account and re-renders the form with a clear error and a
  new challenge.
- **Single use, short life.** Every verification attempt consumes the
  challenge — success, failure and expiry all destroy it, so a code can
  never be replayed — and a challenge expires **10 minutes** after it is
  issued. Login and other forms do not have a CAPTCHA; it guards
  account creation only.
- **Attempt limit — 4 tries, then a 26-hour restriction.** Failed
  verifications (wrong, missing or expired code) are counted per
  connection in a `captcha_attempts` table, keyed by the visitor's **IP
  address** (the first `X-Forwarded-For` entry set by the host, falling
  back to the socket address) — not by session, so clearing cookies
  does not reset the count. After each failure the form says how many
  attempts are left ("Wrong code — 2 attempts left before a 26-hour
  restriction"). The **4th failure restricts registration from that
  connection for 26 hours**: the registration page then shows the
  restriction and the date/time it lifts, registration submissions are
  refused before any account work, and no new CAPTCHA image is served.
  A successful registration clears the counter, and once the 26 hours
  have passed the visitor starts again with a clean slate.

## Seller plans

A seller picks a plan when opening the shop; the plan key is stored on
the seller record (`sellers.plan`) and the plan catalogue — keys, prices
and terms — lives in one place (`PLANS` in `src/util.js`). Plan fees are
platform fees in USD, whatever the seller's own currency is.

| Key     | Plan  | Price | Term      | Commission |
|---------|-------|-------|-----------|------------|
| `basic` | Basic | $1    | per month | 10% for the seller's first 3 months, then 15% |
| `pro`   | Pro   | $60   | 12 months | 12% |
| `pro6`  | Pro   | $32   | 6 months  | 12% |

- **Basic** — $1/month; the first 100 sellers ("Founding Sellers") get
  their first month free, whatever plan they choose.
- **Pro (12 months)** — $60 one-off for a 12-month term, 12% commission.
- **Pro (6 months)** — $32 one-off for a 6-month term, with exactly the
  same Pro benefits and the same 12% commission; it is the shorter,
  cheaper way onto Pro.

Both Pro plans are recognised by the single `isProPlan()` check in
`src/util.js`, and the 12% Pro rate itself is defined once
(`PRO_COMMISSION_BPS`) and applied by `commissionBps()` at order time.
The owner's admin shop always pays 0% and its subscription is waived.
The chosen plan — name, price and term, e.g. "Pro — $32 / 6 months" —
is shown on the seller dashboard and in the admin console's seller list,
and all three plans are described on the Policies page. As everywhere
in Phase 1, the fee is recorded as a plan choice; nothing is charged.

## Money test

```bash
npm run test:money
```

Uses a throwaway database: a brand-new seller lists a $40 product, a buyer
orders it with $10 shipping, the seller dispatches and ships, the buyer
confirms delivery.
Verified output (Phase 1 build):

```
order #1: subtotal=4000 shipping=1000 total=5000 commission=400 net=4600 escrow=held
after delivery: status=delivered escrow=released seller balance=4600
MONEY TEST PASSED — $40 + $10 order → $4.00 commission (10%), seller receives $46.00.
```

The test also asserts that opening a dispute freezes the escrow and that an
admin refund leaves the seller's other balance untouched.

## What Phase 1 does NOT include (by design)

- **No real payment processing** — no card is charged; payments, escrow and
  payouts are modelled as records/balances only. A payment provider
  (e.g. Stripe) is a later phase and needs the owner's own account.
- No product reviews (Phase 2), no promoted-ads system, no courier API
  integration (courier name + tracking are entered by the seller), no email
  notifications, no CSRF tokens (add before public launch), no password
  reset flow.
- Subscription fees ($1 Basic; Pro $60/12 months or $32/6 months) are
  recorded as plan choices; no recurring billing is charged in Phase 1.

## Tech notes

- Stack: Express 4 + multer for uploads (files stored under `data/uploads/`,
  served at `/files/…`). All state lives in one SQLite file
  (`data/shanzone.sqlite`, created on first run).
- The brief called for `better-sqlite3`, but its native module would not
  build in this environment, so `src/db.js` uses Node's built-in
  `node:sqlite` behind a small better-sqlite3-style wrapper. Only `db.js`
  touches the driver, so swapping back later is a one-file change.
- Sessions are random tokens in a `sessions` table; the session row also
  carries the cart and flash messages.

## Deploying to a public host (remaining steps)

Status 2026-12-02: the code is deployment-ready (binds `0.0.0.0:$PORT`,
everything configurable by env vars, data under one directory), the free
**Render account is created and verified** (Ali Shan,
alishanthepm@gmail.com — no service created, no card added), and
`render.yaml` at the repo root defines the service (Node runtime, free
plan, build `npm install`, start `npm start`, `NODE_VERSION=22`).
Remaining steps, in order:

1. **Push this repo to GitHub.** Create the repo and `git push`.
   `node_modules/`, `.env` and the SQLite database are covered by
   `.gitignore` and must not be pushed.
2. **Render → New Web Service → connect the repo.** Render auto-detects
   `render.yaml` (Blueprint) and creates the `shanzone` web service from
   it — confirm the free plan, build command `npm install` and start
   command `npm start`.
3. **Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the Render dashboard.**
   Both are declared `sync: false` in `render.yaml`, so Render will not
   fill them from the repo — set strong, real values manually before or
   at the first deploy. `PORT` is injected by Render automatically; do
   not set it.
4. **First deploy.** Trigger the deploy (connecting the repo usually
   starts one), wait for it to go live, then open the service URL and
   check: the homepage shows the 6 seeded products, `/login` loads, and
   the admin account from step 3 can sign in.

**Free-tier caveats (read before taking real orders):**

- The free service **spins down after inactivity** — the next visitor
  waits roughly 30–60 seconds for a cold start.
- The free-tier filesystem is **ephemeral**: the SQLite database
  (`data/shanzone.sqlite`) and uploaded files (`data/uploads/`) **can be
  lost on any restart or redeploy**. A persistent free database (e.g.
  Neon Postgres or Turso) — or a host/volume with persistent storage —
  is a **required follow-up before real orders**. Until then, treat the
  Render deployment as a public demo, not the system of record.

Alternatives considered: **Railway** (GitHub signup; free trial credit,
then a small monthly fee; persistent volumes suit SQLite) and **Fly.io**
(signup needs an email **and a credit card**, even for free allowances).
Whichever host is chosen: use strong `ADMIN_EMAIL`/`ADMIN_PASSWORD`
values (never the defaults) and keep the site behind HTTPS (all three
hosts provide it).

## Phase 2 — AI assistant ("Shanzone Assistant")

A built-in AI assistant for buyers and sellers is planned for Phase 2. It
will be powered by an external LLM API and will help buyers find products
and help sellers write and manage listings.

**Scope (defined by the owner):**

1. **Seller listing help.** The assistant helps sellers create and improve
   their listings — in particular titles and descriptions.
2. **Platform questions only.** It answers questions only about the
   Shanzone platform itself: products, categories, orders, escrow,
   commissions, plans, policies, the disputes process, and how to sell or
   buy on Shanzone.
3. **Out-of-scope requests.** For anything outside the platform, the
   assistant must politely decline and redirect the user back to platform
   topics.

Phase 1 only **reserves its place** — nothing about it is functional yet:

- **Configuration:** the `AI_API_KEY` variable in `.env.example` is a
  placeholder for the LLM provider's API key. Phase 1 reads it only to
  decide which message the stub page shows; it is never sent anywhere.
- **Stub page:** `GET /assistant` (router: `src/routes/assistant.js`)
  renders an honest "Coming soon — Phase 2" page. There is **no chat and
  no AI call** in Phase 1, whether or not a key is configured.
