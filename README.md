# PickMyProducts.com — Next.js

## Run it locally
```
npm install
npm run dev
```
Then open 

http://localhost:3000

## Environment variables

Local development reads `.env.local`. Copy `.env.example` and fill it in, or
recover the values with `vercel env pull .env.local` (Vercel can only hand back
variables that are not marked *Sensitive*; regenerate those at the provider).

Required: `PAYLOAD_SECRET`, `DATABASE_URL`. Without them Payload cannot start.
Also used: `BLOB_PUBLIC_READ_WRITE_TOKEN`, `CJ_API_KEY`,
`CJ_ORDER_PAY_TYPE` (optional, `2` auto-pay from CJ balance or `3` create
only; defaults to `2`), `CRON_SECRET`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`,
`PAYPAL_ENV`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`,
`NEXT_PUBLIC_PAYPAL_ENV`, `NEXT_PUBLIC_PAYPAL_CLIENT_ID`,
`RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `NEXT_PUBLIC_SITE_URL`.

The live site is `https://www.pickmyproducts.com`; `NEXT_PUBLIC_SITE_URL`
should be set to that in Vercel. Code fallbacks default to `.com`, and
requests to `pickmyproducts.store` / `www.pickmyproducts.store` are
permanently redirected to `.com` in `next.config.mjs`.

`.env.local` is git-ignored. Never commit real secrets.

## CJ admin routes

`/api/cj/auth`, `/api/cj/products`, `/api/cj/sync`, `/api/cj/import`, `/api/cj/details` and `/api/cj/cleanup` require an admin session. Log in at `/admin` and call them from the same browser, or send the `payload-token` cookie from a tool.

Storefront customers use a separate `pmp-customer-token` cookie (set by
`/api/customers/login`, cleared by `/api/customers/logout`), so signing in as a
customer does not replace an admin session in the same browser and vice versa.
Customer-only routes (`/api/customers/me`, `/api/account/profile`,
`/api/account/orders`, checkout customer linking, Google sign-in) read that
cookie, not `payload-token`. Because the cookie is separate, customers signed
in before this change need to log in again once.

The daily Vercel cron calls `GET /api/cj/sync`, which works through CJ's whole
catalogue and keeps a resumable cursor in Payload's key/value store, so a pass
that outlives the function timeout continues on the next run.

Admins can also trigger a sync by hand:

- `GET /api/cj/sync?all=1` — full catalogue pass
- `GET /api/cj/sync?all=1&reset=1` — start a fresh pass from page 1
- `GET /api/cj/sync?page=2` — a single page (100 products)

Each sync also sets each product's category. CJ's category levels are folded
into the storefront categories in `lib/cjCategories.ts`; missing categories are
created automatically. The response lists how many products landed in each
category (`results.categories`). Because the category is written on every sync,
a manual category change in the admin is overwritten by the next sync for CJ
products.

New products are imported with `trending`/`carousel` off, so tick those in the
admin if they should appear on the homepage.

## Import products by keyword

The full sync walks CJ's catalogue, but you can also pull in every product
matching a search keyword — for example to add more eyelashes without waiting
for a full pass:

- `GET /api/cj/import?q=eyelash` — import the next pages of CJ results for "eyelash"
- `GET /api/cj/import?q=eyelash&reset=1` — start over from page 1
- `GET /api/cj/import?q=eyelash&page=3` — import just one page (100 products)
- `GET /api/cj/import?q=eyelash&status=1` — show the stored cursor

`q` defaults to `eyelash`. The cursor is stored per keyword, so a run that hits
the function timeout continues on the next call. Run `?q=lashes` as well to
catch listings that do not use the word "eyelash"; each keyword has its own
cursor. Imported products are upserted by CJ product id, priced with the same
1.4× markup as the full sync, and lashes land in **Beauty & Health**. They
arrive with `trending`/`carousel` off; tick those in the admin if they should
appear on the homepage.

CJ's keyword search is fuzzy: "false eyelashes" also returns false nails, hair
extensions and wigs, and "lash" matches "flashlight". When the keyword is about
lashes, `lib/cjImport.ts` drops results whose titles clearly belong elsewhere
(`isRelevantToKeyword`), and the response reports how many were `filtered`.
Rows imported before that filter existed can be removed with the admin-only ops
route, which is a dry run until `apply=1`:

- `GET /api/ops/ensure-schema?cleanup=3575-3597` — list what would be deleted
- `GET /api/ops/ensure-schema?cleanup=3575-3597&apply=1` — delete those ids

It accepts single ids, comma lists and ranges, and only touches the ids passed
in; order history keeps its own copy of each line's name and price.

Deleting is not enough on its own: the daily `/api/cj/sync` cron upserts every
CJ product it walks, so a removed product would come back. The cleanup therefore
records each deleted product's CJ id in Payload's key/value store
(`cj-excluded-pids`) and `upsertCjProducts` skips those ids on every sync and
import. Inspect or edit that list with:

- `GET /api/ops/ensure-schema?excluded=1` — show the excluded CJ ids
- `GET /api/ops/ensure-schema?restore=<pid>,<pid>` — allow those ids again
  (the next sync/import can then re-create them)

The sync also imports CJ's description and category data in the same request.
Products that already existed before descriptions were imported can be filled
in with the resumable detail backfill:

- `GET /api/cj/details` — import the next 40 products' descriptions and sizes
- `GET /api/cj/details?limit=100` — larger batch (maximum 200)
- `GET /api/cj/details?status=1` — show the stored cursor without doing work
- `GET /api/cj/details?restart=1` — start a fresh pass

CJ's list endpoint does not include variant sizes, so the detail pass makes one
request per product. A free CJ key allows about 1,000 requests per day; run it
in batches over a few days if needed. The cursor is stored in Payload's
key/value store, so each call continues where the previous one stopped.

The old sync wrote a fake "was" price (`price × 1.25`) on every product. The
sync no longer writes it and clears it when it updates a product. To clear all
existing fabricated values in one go, call:

- `GET /api/cj/cleanup`

The cron must authenticate with:

```
Authorization: Bearer $CRON_SECRET
```

Set `CRON_SECRET` in the Vercel project (and in `.env.local` when testing the cron path). Without it, cron requests are rejected. `/api/cj/auth` no longer returns the CJ access token; if this project was deployed with the old open routes, rotate `CJ_API_KEY`.

## Checkout and orders

Checkout goes through PayPal (PayPal, Google Pay or Apple Pay), and every
attempt is stored in the **Orders** collection.

1. `POST /api/paypal/create-order` validates the cart, re-prices every line from
   the database, and writes the order as `pending` *before* calling PayPal. The
   PayPal order carries `custom_id` (the Payload order id) and `invoice_id`
   (the order number) so a capture can always be matched back.
2. `POST /api/paypal/capture-order` captures the payment, then marks the order
   `paid`, stores the PayPal capture id, the captured amount and the payer's
   address/email. A capture whose amount differs from the stored total is kept
   but flagged with `payment.amountMismatch`.
3. The PayPal order is created with `shipping_preference: GET_FROM_FILE`, so the
   PayPal window collects the delivery address and returns it on
   `purchase_units[].shipping`. Only the payer's name and country come back
   without it — not enough to ship — so the capture reads the shipping address
   first and falls back to the payer's. A typed-in address (`shippingAddress` in
   the create-order body) is stored with the pending order and never overwritten
   by a sparser one from PayPal.
4. Both routes are idempotent: retries reuse the same `PayPal-Request-Id`, and
   an order that is already paid is reported from the database instead of being
   captured twice.

A phone number is required at checkout for every payment method (PayPal, Google
Pay and Apple Pay). `CheckoutModal` validates it before enabling the payment
buttons; `create-order` rejects a missing/invalid number with HTTP 400 and
stores the number on the pending order (even when no address has been provided
yet), so a PayPal capture that omits the phone cannot lose it. Google Pay's
address sheet and Apple Pay's shipping contact also contribute name, address and
email to the pending order. CJ then falls back to the linked customer account's
phone only if the order has none.

Cart input is validated server-side: whole quantities between 1 and 99 per
line, at most 50 lines, duplicate product/size pairs merged, and unknown or
zero-priced products rejected with a 4xx instead of a 500.

Customers see their own paid orders at `/account/orders` through the
authenticated `/api/account/orders` route, which returns only sanitized
customer-facing fields for the signed-in customer's orders. Guest orders (no
session at checkout) are visible to admins only. Account updates go through
`/api/account/profile`, which whitelists profile fields and requires the
current password (verified server-side) to change a password.

### Order confirmation email

When an order becomes `paid`, the capture route sends the customer a branded
receipt (items, quantities, unit price, line totals, subtotal/shipping/tax/total,
shipping address, order number and date). The template lives in
`lib/orderEmail.ts` and is plain HTML/text with inline styles, so it renders in
Gmail, Outlook, Apple Mail and mobile clients. It sends through Resend's REST
API with `fetch`; no extra npm package is required.

It is sent only on the transition to paid and uses a Resend `Idempotency-Key`
per order number, so double clicks, retries and the
`ORDER_ALREADY_CAPTURED` recovery path cannot send duplicates. A mail failure
is logged and never turns a successful capture into an error.

To turn it on:

1. Create a Resend account and add the domain `pickmyproducts.com` under
   **Domains**.
2. Add the DNS records Resend shows (SPF/DKIM, and optionally DMARC) at your DNS
   host, then wait until the domain shows **Verified**.
3. In Vercel → Project → Settings → Environment Variables add:
   - `RESEND_API_KEY` — a `re_…` key from Resend → API Keys
   - `EMAIL_FROM` — e.g. `PickMyProducts <orders@pickmyproducts.com>` (the
     address must be on the verified domain)
   - `EMAIL_REPLY_TO` — optional, defaults to `support@pickmyproducts.com`
   - `NEXT_PUBLIC_SITE_URL` — optional, defaults to
     `https://www.pickmyproducts.com`
4. Redeploy so the new variables are picked up.

Without `RESEND_API_KEY` checkout still works; the server logs
`RESEND_API_KEY is not configured; skipped confirmation` and sends nothing.

Admins can preview or resend an existing order's email from the same browser
session as `/admin`:

- `GET /api/ops/order-email?orderNumber=PMP-...` — show recipient/subject and
  whether Resend is configured
- `GET /api/ops/order-email?orderNumber=PMP-...&preview=1` — view the HTML
  template in the browser
- `GET /api/ops/order-email?orderNumber=PMP-...&send=1` — send (or resend) it
- `GET /api/ops/order-email?orderNumber=PMP-...&send=1&to=you@example.com` —
  send a test copy to another inbox without touching the order

`?id=<order id>` works as an alternative to `?orderNumber=`.

### Testing orders without spending money

An admin can create a complete **test order** without calling PayPal. It is a
real order record with `status = paid`, `payment.provider = test`, a
`TEST-...` order number, linked to an existing storefront customer account, and
the normal confirmation email is sent. No money moves and nothing is shipped.

1. Create/sign in to a storefront customer account at `/login`.
2. Log in to `/admin` on the same host (for example
   `https://www.pickmyproducts.com/admin`).
3. After deploying schema changes, open
   `https://www.pickmyproducts.com/api/ops/ensure-schema` once while logged
   into `/admin` so the order tables/enums include `test` provider and the CJ
   fulfillment fields (it is idempotent and reports
   `ordersPaymentProviderHasTest: true`, `ordersFulfillmentHasFailed: true`,
   `ordersHasShippingPhone: true`, `ordersHasFulfillmentError: true`,
   `ordersHasFulfillmentLastAttempt: true`).
4. Open the test-order URL in the same browser (admin cookie required):

   ```
   https://www.pickmyproducts.com/api/ops/test-order?productId=<product id>&customerEmail=<your account email>
   ```

   Optional query parameters (or send them as a JSON body with `POST`):

   - `qty=1` and `size=M` - quantity and variant/size snapshot
   - `dryRun=1` - show the resolved product, totals, customer and address
     without writing anything
   - `cjSandbox=1` - also create a CJ sandbox order (`isSandbox: 1`, no real
     charge/fulfillment) and store its order id as `fulfillment.cjOrderId`
   - `vid=<CJ variant id>` - choose a specific CJ variant; otherwise the first
     matching variant (by product SKU or size) is used
   - `logisticName=...`, `fromCountryCode=CN` - override CJ logistics defaults
   - `name`, `line1`, `line2`, `city`, `state`, `postalCode`, `countryCode`,
     `phone` - override the placeholder / saved customer shipping address

5. The response includes direct links:
   - `testOrder.accountUrl` - `/account/orders`, where the test order appears
     with a **Test order** badge
   - `email` - whether Resend was configured and sent (or skipped/failed);
     use `testOrder.previewEmailUrl` to view the HTML or
     `testOrder.resendEmailUrl` to resend
   - `cjSandbox` - the CJ order id, chosen variant, and CJ order detail
     (status / `isSandbox` flag); check it in CJ with the returned order id
   - `testOrder.adminUrl` - the order in Payload admin
6. Clean up with `testOrder.cleanupUrl` (or
   `GET /api/ops/test-order?delete=TEST-...`). Only orders with
   `payment.provider = test` can be deleted this way; real orders are refused.
   Use `GET /api/ops/test-order?list=1` to list test orders.

`cjSandbox=1` requires `CJ_API_KEY` in Vercel and uses CJ's
`/shopping/order/createOrderV2` with `isSandbox: 1` and `payType: 3` (create
only). It never charges a balance or triggers real logistics/fulfillment. If
CJ rejects a product/logistics combination, the response includes CJ's message
and the exact sandbox request for debugging.

This test covers the storefront order record, account order list, confirmation
email and CJ sandbox order creation. It deliberately skips PayPal. To exercise
the PayPal button/capture path itself without real money, deploy an environment
with PayPal **sandbox** credentials (`PAYPAL_ENV=sandbox`,
`NEXT_PUBLIC_PAYPAL_ENV=sandbox`, sandbox client id/secret) and use a PayPal
sandbox buyer account; the live site is configured with `PAYPAL_ENV=live` and
a live capture charges real money. As a safety guard, whenever `PAYPAL_ENV` is
not `live`, CJ fulfillment still enforces the strict variant/address/phone
checks but submits with `isSandbox: 1` and `payType: 3` (create only), so a
sandbox payment can never create a real chargeable CJ order; the refund route
also allows a sandbox `submitted` order to be refunded.

### Fulfilment

Orders arrive with `fulfillment.status = unfulfilled`. Each line keeps the CJ
product id and SKU it was bought as, so an order can still be fulfilled after
the product is re-synced or deleted.

When a **real** order is captured as `paid`, `capture-order` sends the
confirmation email and then schedules CJ fulfillment after the response using
Next.js `after()`. The order is submitted to CJ's
`/shopping/order/createOrderV2` with `isSandbox: 0` and `payType` controlled by
`CJ_ORDER_PAY_TYPE`:

- `2` (default) — create the order and pay from the CJ balance automatically
- `3` — create the order only; pay/confirm manually in CJ

Test orders (`payment.provider = test`) are never auto-submitted for real
fulfillment. A CJ failure never fails PayPal capture: the failure is stored on
the order (`fulfillment.status = "failed"`, `fulfillment.error`,
`fulfillment.lastAttemptAt`) so the admin can fix the cause and retry.

Variant selection for real orders is strict: the CJ variant is matched from the
line's `size`, the product SKU, or an explicit `vid` passed to the retry route.
`lib/cjVariants.ts` resolves CJ's full variant list for each product (including
colour + size and colour-only products) live from CJ, caches it in Payload's
key/value store for 7 days, and updates the product's `sizes` field. The product
page and quick-add modal show those full option labels (for example
`Black-XXL`), and fulfillment matches the chosen label exactly before falling
back to legacy simple sizes such as `M`/`XXL`. Public variant options are also
available at `GET /api/products/<id>/variants`. If a multi-variant CJ product
still has no unique match, the order is marked failed instead of guessing;
products with a single variant are allowed. Missing shipping name, street, city,
state, postal code, country code, phone or email also fails with a clear error
(phone/email/name can fall back to the linked customer account; the phone number
is required at checkout for every provider).

When CJ creates the order, `fulfillment.status` becomes `submitted` and
`fulfillment.cjOrderId` stores the supplier order id. If saving that id locally
fails after CJ already created the order, the route reports a `warning` rather
than letting a retry create a duplicate.

Admin-only inspection and retry (same browser session as `/admin`, or admin
cookie):

- `GET /api/ops/fulfill-order?list=failed` — paid non-test orders that are
  `unfulfilled` or `failed`, with their last error and attempt time
- `GET /api/ops/fulfill-order?orderNumber=PMP-...` — retry fulfillment (also
  accepts `?id=<order id>`); optional `vid`, `logisticName`, `fromCountryCode`,
  `phone`
- `POST /api/ops/fulfill-order` with `{ "orderNumber": "PMP-..." }` — same retry

Once tracking is available, record `fulfillment.status`, `trackingNumber` and
`trackingUrl` in the admin; the customer's order page shows the tracking link
once it is set.

Admin-only full PayPal refund for a paid order (same browser session as
`/admin`, or admin cookie):

- `GET /api/ops/refund-order?orderNumber=PMP-...` — preview the order and
  capture details without refunding
- `GET /api/ops/refund-order?orderNumber=PMP-...&confirm=1` — refund the full
  PayPal capture and mark the order `refunded`
- `POST /api/ops/refund-order` with `{ "orderNumber": "PMP-..." }` — same as
  confirm; add `"dryRun": true` for a preview

Refunds are idempotent and refuse test orders, unpaid orders, orders already
sent to CJ (`submitted`/`shipped`/`delivered`) and partially refunded captures.
A refunded order is skipped by CJ auto-fulfillment and the fulfillment retry
list.

### Storefront auth and Google sign-in

- `/api/customers/login`, `/api/customers/logout` and `/api/customers/me`
  override Payload's routes to use the `pmp-customer-token` cookie (httpOnly,
  secure in production, `sameSite=lax`, `path=/`, 2 hour lifetime). The token
  is a Payload-signed customer JWT backed by a `sessions` row.
- `/api/auth/google/start` creates a random OAuth `state`, stores it in the
  httpOnly `pmp_oauth_state` cookie scoped to `/api/auth/google` (10 minutes),
  and redirects to Google. The callback compares `state` timing-safely, clears
  the cookie, requires a verified Google email, never resets the password of an
  existing customer, and sets `pmp-customer-token` for the session.
- Supplier-only product fields (`cjPid`, `cjSku`, `cjCostPrice`) are readable
  only by admin (`users`) sessions — not by storefront customers or guests.

### Database schema in production

`push: true` in `payload.config.ts` only takes effect when `NODE_ENV` is not
`production` (`@payloadcms/db-postgres/dist/connect.js`). On Vercel the schema is
therefore **never** pushed, and a new collection starts with no tables — writes
fail with a Postgres "relation does not exist" error.

After deploying a schema change, do one of:

- run the app locally in development against the production `DATABASE_URL`
  (`vercel env pull .env.local && npm run dev`) — the push runs on boot, or
- with an admin session, call `GET /api/ops/ensure-schema`. It creates the
  `orders` / `orders_items` tables with the DDL Payload would generate, adds
  the CJ fulfillment columns/enum values (`shipping_address_phone`,
  `fulfillment_error`, `fulfillment_last_attempt_at`,
  `enum_orders_fulfillment_status = 'failed'`) to existing tables, and is
  idempotent; `?dryRun=1` only reports what is missing. The response reports
  `ordersFulfillmentHasFailed`, `ordersHasShippingPhone`,
  `ordersHasFulfillmentError` and `ordersHasFulfillmentLastAttempt` after
  verifying.

Run `GET /api/ops/ensure-schema` once as admin immediately after deploying
schema changes, before real checkout traffic triggers CJ auto-fulfillment.

`ensure-schema` spells the DDL out because drizzle-kit cannot run on Vercel: the
package is left out of the deployed function, and a bare `drizzle-kit/api`
import is rewritten by Turbopack into a hashed module id that does not resolve
(`Cannot find module 'drizzle-kit-<hash>/api'`). The route only needs the `pg`
connection Payload already has.

One detail the hand-written DDL must get right: array-row ids are **varchar**,
not serial. Payload gives every array row a 24-character hex id and inserts it
explicitly, so a serial `orders_items.id` rejects every order with
`invalid input syntax for type integer: "6b0fd5…"` (SQLSTATE 22P02). The route
creates the column as varchar, and repairs a table where an earlier run made it
integer; its response reports `ordersItemsIdType` so the type can be checked.
The same rule applies to any future array table (`products_sizes`).

The same route also makes `orders_items.product_id` nullable. That column is a
relation to `products` with `ON DELETE set null`, but the first version of the
DDL declared it `NOT NULL`, so Postgres refused to delete any product that
appeared in an order (`null value in column "product_id"`). The relation is
`required: false` in `collections/Orders.ts` for the same reason: an order line
keeps its own name, price and CJ id, so it stays complete after the product is
gone. `?dryRun=1` and the response report `ordersItemsProductNullable`, and the
cleanup endpoint repairs the column before deleting so one call is enough.

Both are stop-gaps. The repeatable fix is a migration: `payload migrate:create`
to generate it, commit the file, then `payload migrate` against production.

### Document locking is off

Payload's per-document edit locks (`payload_locked_documents` and
`payload_locked_documents_rels`) are also missing in production, and every
update/delete calls `checkDocumentLockStatus`, which deletes from that table even
when the caller passes `overrideLock`. In practice that made *any* write fail —
Google sign-in (it updates the customer's password before logging them in) and
marking an order paid were both stuck on
`relation "payload_locked_documents" does not exist`.

`payload.config.ts` therefore sets `lockDocuments: false` on every collection.
That is supported by Payload and skips the lock table entirely. It removes the
"someone else is editing this document" warning in the admin, which a
single-editor store does not need. Once the lock tables exist (migration, or DDL
in `ensure-schema`), the flag can be dropped to get the warning back.

### Going live

`lib/paypal.js` only uses the live PayPal API when `PAYPAL_ENV` is exactly
`live`. Set `PAYPAL_ENV`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`,
`NEXT_PUBLIC_PAYPAL_ENV` and `NEXT_PUBLIC_PAYPAL_CLIENT_ID` to their live
values, otherwise checkout still charges sandbox accounts.

### Google Pay and Apple Pay

Both wallets run through PayPal, so no second processor or merchant account is
needed. The components (`components/GooglePayButton.jsx`,
`components/ApplePayButton.js`) are wired into `CheckoutModal`, and
`PayPalProvider` loads the `googlepay,applepay` SDK components.

What still has to happen on the accounts:

- **PayPal**: Google Pay and Apple Pay are add-on payment methods (APMs). They
  must be enabled on the live business account — usually self-serve under
  Account Settings → Payment methods, otherwise ask PayPal support.
- **Google**: production use of the Google Pay API needs the site approved and
  the domain registered in the Google Pay & Wallet Console. Until then Google's
  `isReadyToPay` returns false and the button shows "not available".
- **Apple**: the domain must be verified through PayPal for merchant
  validation. The PayPal association file is hosted from
  `public/.well-known/apple-developer-merchantid-domain-association`, so it is
  served at
  `https://www.pickmyproducts.com/.well-known/apple-developer-merchantid-domain-association`;
  keep that path static when changing redirects. Apple Pay only runs in Safari
  on Apple hardware; Chrome and Windows will always show "not available", which
  is expected.

`GooglePayButton` reads `NEXT_PUBLIC_PAYPAL_ENV`: `live` selects Google's
`PRODUCTION` environment, anything else stays in `TEST` to match the PayPal
sandbox. The shipping sheet is asked for a delivery address, phone and email
(`shippingAddressRequired`), restricted to `SHIPPING_COUNTRIES` in that file —
trim the list to the markets you actually ship to. The address is sent to
`/api/paypal/create-order` and stored on the pending order before PayPal is
called, so an abandoned or failed capture still leaves something to fulfil
from.

`ApplePayButton` requests the shipping name, email, postal address and phone in
Apple Pay's sheet, maps the shipping contact to the same address shape and sends
it with the email to `create-order`; the native `shippingContact` and
`billingContact` are also passed to `paypal.confirmOrder`. The checkout form's
validated phone number is used as a fallback if the wallet does not provide
one.
