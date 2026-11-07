# PickMyProducts.store — Next.js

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
Also used: `BLOB_PUBLIC_READ_WRITE_TOKEN`, `CJ_API_KEY`, `CRON_SECRET`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`,
`PAYPAL_ENV`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`,
`NEXT_PUBLIC_PAYPAL_ENV`, `NEXT_PUBLIC_PAYPAL_CLIENT_ID`.

`.env.local` is git-ignored. Never commit real secrets.

## CJ admin routes

`/api/cj/auth`, `/api/cj/import`, `/api/cj/products` and `/api/cj/sync` require an admin session. Log in at `/admin` and call them from the same browser, or send the `payload-token` cookie from a tool.

The daily Vercel cron calls `GET /api/cj/sync`, which works through CJ's whole
catalogue and keeps a resumable cursor in the `cj-sync-state` global, so a pass
that outlives the function timeout continues on the next run.

Admins can also trigger a sync by hand:

- `GET /api/cj/sync?all=1` — full catalogue pass
- `GET /api/cj/sync?all=1&reset=1` — start a fresh pass from page 1
- `GET /api/cj/sync?page=2` — a single page (100 products)

Each sync also sets each product's category. CJ's category levels are folded
into the storefront categories in `lib/cjCategories.ts`; missing categories are
created automatically and every product's CJ category path is stored in
`cjCategory`. The response lists how many products landed in each category.
Because the category is written on every sync, a manual category change in the
admin is overwritten by the next sync for CJ products.

New products are imported with `trending`/`carousel` off, so tick those in the
admin if they should appear on the homepage.

The cron must authenticate with:

```
Authorization: Bearer $CRON_SECRET
```

Set `CRON_SECRET` in the Vercel project (and in `.env.local` when testing the cron path). Without it, cron requests are rejected. `/api/cj/auth` no longer returns the CJ access token; if this project was deployed with the old open routes, rotate `CJ_API_KEY`.
