import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import {
  addExcludedPids,
  readExcludedPids,
  removeExcludedPids,
} from "@/lib/cjUpsert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * DDL for the `orders` collection, in Payload's Postgres naming scheme.
 *
 * Payload only pushes schema changes when NODE_ENV is not `production`
 * (@payloadcms/db-postgres/dist/connect.js), so on Vercel a new collection has
 * no tables and every checkout fails on `insert into "orders"`.
 *
 * The statements are spelled out instead of running Payload's own push because
 * drizzle-kit cannot be shipped: it is excluded from the deployed function and
 * a bare `drizzle-kit/api` import is rewritten by Turbopack into a hashed
 * external id that does not resolve ("Cannot find module
 * 'drizzle-kit-<hash>/api'"). This route only needs the `pg` connection Payload
 * already has.
 *
 * Everything is idempotent, so a partial run can be retried. Table, column and
 * enum names match what Payload generates for collections/Orders.ts, which is
 * why a later `payload migrate:create` sees no drift.
 */
const STATEMENTS = [
  // --- enums ---------------------------------------------------------------
  `DO $$ BEGIN
     CREATE TYPE "enum_orders_status" AS ENUM ('pending', 'paid', 'refunded', 'cancelled');
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  `DO $$ BEGIN
     CREATE TYPE "enum_orders_payment_provider" AS ENUM ('paypal', 'googlepay', 'applepay', 'test');
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  // Databases created before test orders existed have the three original
  // values only; add "test" without touching existing orders.
  `ALTER TYPE "enum_orders_payment_provider" ADD VALUE IF NOT EXISTS 'test'`,
  `DO $$ BEGIN
     CREATE TYPE "enum_orders_fulfillment_status" AS ENUM ('unfulfilled', 'submitted', 'failed', 'shipped', 'delivered');
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  `ALTER TYPE "enum_orders_fulfillment_status" ADD VALUE IF NOT EXISTS 'failed'`,

  // --- orders --------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS "orders" (
     "id" serial PRIMARY KEY NOT NULL,
     "order_number" varchar NOT NULL,
     "status" "enum_orders_status" DEFAULT 'pending' NOT NULL,
     "email" varchar,
     "customer_id" integer,
     "subtotal" numeric NOT NULL,
     "shipping_cost" numeric NOT NULL,
     "tax" numeric NOT NULL,
     "total" numeric NOT NULL,
     "currency" varchar DEFAULT 'USD' NOT NULL,
     "payment_provider" "enum_orders_payment_provider" DEFAULT 'paypal',
     "payment_paypal_order_id" varchar,
     "payment_paypal_capture_id" varchar,
     "payment_captured_amount" numeric,
     "payment_amount_mismatch" boolean DEFAULT false,
     "payment_paid_at" timestamp(3) with time zone,
     "payment_last_error" varchar,
     "shipping_address_name" varchar,
     "shipping_address_line1" varchar,
     "shipping_address_line2" varchar,
     "shipping_address_city" varchar,
     "shipping_address_state" varchar,
     "shipping_address_postal_code" varchar,
     "shipping_address_country_code" varchar,
     "shipping_address_phone" varchar,
     "fulfillment_status" "enum_orders_fulfillment_status" DEFAULT 'unfulfilled',
     "fulfillment_cj_order_id" varchar,
     "fulfillment_error" varchar,
     "fulfillment_last_attempt_at" timestamp(3) with time zone,
     "fulfillment_tracking_number" varchar,
     "fulfillment_tracking_url" varchar,
     "fulfillment_shipped_at" timestamp(3) with time zone,
     "notes" varchar,
     "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
     "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
   )`,
  `DO $$ BEGIN
     ALTER TABLE "orders"
       ADD CONSTRAINT "orders_customer_id_customers_id_fk"
       FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
       ON DELETE set null ON UPDATE no action;
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  // Columns added for real CJ fulfillment (shipping phone, failure status
  // details). Existing production tables predate them.
  `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "shipping_address_phone" varchar`,
  `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "fulfillment_error" varchar`,
  `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "fulfillment_last_attempt_at" timestamp(3) with time zone`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "orders_order_number_idx" ON "orders" USING btree ("order_number")`,
  `CREATE INDEX IF NOT EXISTS "orders_status_idx" ON "orders" USING btree ("status")`,
  `CREATE INDEX IF NOT EXISTS "orders_customer_id_idx" ON "orders" USING btree ("customer_id")`,
  `CREATE INDEX IF NOT EXISTS "orders_payment_payment_paypal_order_id_idx" ON "orders" USING btree ("payment_paypal_order_id")`,
  `CREATE INDEX IF NOT EXISTS "orders_payment_payment_paypal_capture_id_idx" ON "orders" USING btree ("payment_paypal_capture_id")`,
  `CREATE INDEX IF NOT EXISTS "orders_updated_at_idx" ON "orders" USING btree ("updated_at")`,
  `CREATE INDEX IF NOT EXISTS "orders_created_at_idx" ON "orders" USING btree ("created_at")`,

  // --- orders_items (the items array) --------------------------------------
  // `id` is a varchar, not a serial: Payload stores each array row's id as a
  // 24-char hex string (baseIDField's ObjectId), and inserts it explicitly.
  // With a serial column every order fails with
  // `invalid input syntax for type integer: "6b0fd5..."`.
  `CREATE TABLE IF NOT EXISTS "orders_items" (
     "_order" integer NOT NULL,
     "_parent_id" integer NOT NULL,
     "id" varchar PRIMARY KEY NOT NULL,
     "product_id" integer,
     "name" varchar NOT NULL,
     "size" varchar,
     "price" numeric NOT NULL,
     "qty" numeric NOT NULL,
     "line_total" numeric NOT NULL,
     "cj_pid" varchar,
     "cj_sku" varchar
   )`,
  // Repair a table created by the earlier (wrong) DDL.
  `DO $$ BEGIN
     IF EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'orders_items'
         AND column_name = 'id'
         AND data_type NOT IN ('character varying', 'text')
     ) THEN
       ALTER TABLE "orders_items" ALTER COLUMN "id" DROP DEFAULT;
       ALTER TABLE "orders_items" ALTER COLUMN "id" TYPE varchar USING "id"::varchar;
       DROP SEQUENCE IF EXISTS "orders_items_id_seq" CASCADE;
     END IF;
   END $$`,
  `DO $$ BEGIN
     ALTER TABLE "orders_items"
       ADD CONSTRAINT "orders_items_parent_id_fk"
       FOREIGN KEY ("_parent_id") REFERENCES "orders"("id")
       ON DELETE cascade ON UPDATE no action;
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  // The product relation is ON DELETE set null, so the column has to accept
  // null. Earlier DDL created it NOT NULL, which made every product that was
  // ever ordered impossible to delete (`null value in column "product_id"`).
  `DO $$ BEGIN
     IF EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'orders_items'
         AND column_name = 'product_id'
         AND is_nullable = 'NO'
     ) THEN
       ALTER TABLE "orders_items" ALTER COLUMN "product_id" DROP NOT NULL;
     END IF;
   END $$`,
  `DO $$ BEGIN
     ALTER TABLE "orders_items"
       ADD CONSTRAINT "orders_items_product_id_products_id_fk"
       FOREIGN KEY ("product_id") REFERENCES "products"("id")
       ON DELETE set null ON UPDATE no action;
   EXCEPTION WHEN duplicate_object THEN null; END $$`,
  `CREATE INDEX IF NOT EXISTS "orders_items_order_idx" ON "orders_items" USING btree ("_order")`,
  `CREATE INDEX IF NOT EXISTS "orders_items_parent_id_idx" ON "orders_items" USING btree ("_parent_id")`,
  `CREATE INDEX IF NOT EXISTS "orders_items_product_id_idx" ON "orders_items" USING btree ("product_id")`,
];

async function tableExists(payload: any, table: string): Promise<boolean> {
  const result = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT to_regclass('public.${table}') AS reg`,
  });
  const row = result?.rows?.[0] as { reg?: string | null } | undefined;
  return Boolean(row?.reg);
}

/** Postgres data_type of a column, or null when the column does not exist. */
async function columnType(
  payload: any,
  table: string,
  column: string
): Promise<string | null> {
  const result = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}'`,
  });
  const row = result?.rows?.[0] as { data_type?: string } | undefined;
  return row?.data_type ?? null;
}

/** Array row ids must hold Payload's ObjectId hex strings. */
function idColumnIsText(dataType: string | null): boolean {
  return dataType === "character varying" || dataType === "text";
}

/** Whether a Postgres enum type currently contains a label. */
async function enumHasValue(
  payload: any,
  enumName: string,
  value: string
): Promise<boolean> {
  const result = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT 1 AS ok
          FROM pg_enum e
          JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = '${enumName}' AND e.enumlabel = '${value}'
          LIMIT 1`,
  });
  return Boolean(result?.rows?.[0]);
}

/** `is_nullable` ("YES"/"NO") of a column, or null when it does not exist. */
async function columnNullable(
  payload: any,
  table: string,
  column: string
): Promise<string | null> {
  const result = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}'`,
  });
  const row = result?.rows?.[0] as { is_nullable?: string } | undefined;
  return row?.is_nullable ?? null;
}

/**
 * Drop NOT NULL from `orders_items.product_id` when an older schema still has
 * it. The foreign key is ON DELETE set null, so Postgres rejects deleting a
 * product that appears in any order. Returns true when a change was made.
 */
async function relaxOrderItemProduct(payload: any): Promise<boolean> {
  if ((await columnNullable(payload, "orders_items", "product_id")) !== "NO") {
    return false;
  }

  await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `ALTER TABLE "orders_items" ALTER COLUMN "product_id" DROP NOT NULL`,
  });
  payload.logger.info("Dropped NOT NULL from orders_items.product_id.");
  return true;
}

/**
 * Parse "3575-3597" or "3596,3597" into ids, or null when nothing usable was
 * passed. Used by the keyword-import cleanup below.
 */
function parseIdList(raw: string | null): number[] | null {
  if (!raw) return null;

  const ids: number[] = [];
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;

    const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (!Number.isInteger(from) || !Number.isInteger(to)) continue;
      if (to < from || to - from > 100) continue;
      for (let id = from; id <= to; id++) ids.push(id);
      continue;
    }

    const id = Number(token);
    if (Number.isInteger(id) && id > 0) ids.push(id);
  }

  if (ids.length === 0) return null;
  return Array.from(new Set(ids)).slice(0, 100);
}

/**
 * Delete specific products, for removing keyword-import noise.
 *
 * CJ's search is fuzzy, so an import can bring in products unrelated to the
 * keyword ("flashlight" matches "lash", "false eyelashes" returns false nails
 * and hair extensions). The importer filters those out now; this removes rows
 * imported before that. Only the ids passed in are touched, and nothing is
 * deleted unless apply=1 is also present.
 */
async function cleanupProducts(payload: any, ids: number[], apply: boolean) {
  const found: any[] = [];
  const missing: number[] = [];

  for (const id of ids) {
    try {
      const doc = await payload.findByID({
        collection: "products",
        id,
        depth: 0,
        overrideAccess: true,
      });
      if (doc) {
        found.push({
          id: doc.id,
          name: doc.name,
          price: doc.price,
          cjPid: doc.cjPid ?? null,
          createdAt: doc.createdAt,
        });
      }
    } catch {
      missing.push(id);
    }
  }

  if (!apply) {
    return NextResponse.json({
      success: true,
      applied: false,
      message: `Dry run: ${found.length} product(s) would be deleted. Add &apply=1 to delete them.`,
      products: found,
      missing,
    });
  }

  const deleted: any[] = [];
  const failed: Array<{
    id: number;
    error: string;
    code?: string | null;
    detail?: string | null;
    constraint?: string | null;
    table?: string | null;
  }> = [];

  // Record the CJ ids first. Without this the daily catalogue sync would
  // simply create the products again on a later pass.
  const pids = found.map((product) => String(product.cjPid || "")).filter(Boolean);
  try {
    await addExcludedPids(payload, pids);
  } catch (error: any) {
    payload.logger.error(
      `Cleanup: could not record the exclusion list, nothing deleted: ${error?.message || error}`
    );
    return NextResponse.json(
      {
        success: false,
        applied: false,
        error:
          "Could not save the exclusion list, so nothing was deleted (the sync would bring the products back). Check the server logs.",
      },
      { status: 500 }
    );
  }

  // An order line's product is ON DELETE set null, so the column must accept
  // null. Older schemas made it NOT NULL, which is why deleting an ordered
  // product failed. Repair it here so one call finishes the job.
  let relaxedProductColumn = false;
  try {
    relaxedProductColumn = await relaxOrderItemProduct(payload);
  } catch (error: any) {
    payload.logger.error(
      `Cleanup: could not drop NOT NULL from orders_items.product_id: ${error?.message || error}`
    );
  }

  for (const product of found) {
    try {
      await payload.delete({
        collection: "products",
        id: product.id,
        overrideAccess: true,
      });
      deleted.push({ id: product.id, name: product.name });
    } catch (error: any) {
      const cause = error?.cause ?? {};
      payload.logger.error(
        `Cleanup: could not delete product ${product.id}: ${error?.message || error} ${cause?.detail || ""}`
      );
      failed.push({
        id: product.id,
        error: error?.message || String(error),
        // The cause names the real problem: a foreign key, a null violation,
        // a missing table. The wrapper message alone is useless.
        code: cause?.code ?? error?.code ?? null,
        detail: cause?.detail ?? null,
        constraint: cause?.constraint ?? null,
        table: cause?.table ?? null,
      });
    }
  }

  payload.logger.info(
    `Cleanup: deleted ${deleted.length}/${found.length} product(s) on request.`
  );

  return NextResponse.json({
    success: failed.length === 0,
    applied: true,
    message:
      failed.length === 0
        ? `Deleted ${deleted.length} product(s) and excluded ${pids.length} CJ id(s) from future syncs.`
        : `Deleted ${deleted.length} product(s); ${failed.length} failed. Check the server logs.`,
    deleted,
    failed,
    missing,
    excludedPids: pids,
    relaxedProductColumn,
  });
}

/**
 * Read-only diagnosis for a product that will not delete: which foreign keys
 * point at `products`, how many rows reference this id, and whether a trigger
 * or a lock is in the way.
 */
async function diagnoseProduct(payload: any, id: number) {
  const fks = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT con.conname AS constraint,
                 rel.relname AS referencing_table,
                 att.attname AS referencing_column,
                 con.confdeltype AS on_delete
          FROM pg_constraint con
          JOIN pg_class rel ON rel.oid = con.conrelid
          JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
          WHERE con.contype = 'f'
            AND con.confrelid = 'public.products'::regclass`,
  });

  const constraints: any[] = [];
  for (const row of fks?.rows || []) {
    let references = null;
    try {
      const count = await payload.db.execute({
        drizzle: payload.db.drizzle,
        raw: `SELECT count(*)::int AS n FROM "${row.referencing_table}" WHERE "${row.referencing_column}" = ${id}`,
      });
      references = count?.rows?.[0]?.n ?? null;
    } catch (error: any) {
      references = `error: ${error?.message || error}`;
    }
    constraints.push({ ...row, references });
  }

  const triggers = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT tgname AS name FROM pg_trigger
          WHERE tgrelid = 'public.products'::regclass AND NOT tgisinternal`,
  });

  const locks = await payload.db.execute({
    drizzle: payload.db.drizzle,
    raw: `SELECT pid, state, wait_event_type, left(query, 120) AS query
          FROM pg_stat_activity
          WHERE datname = current_database() AND state <> 'idle'
          LIMIT 10`,
  });

  return NextResponse.json({
    success: true,
    productId: id,
    foreignKeys: constraints,
    triggers: triggers?.rows || [],
    activeQueries: locks?.rows || [],
  });
}

/**
 * One-shot schema fix for production, admin only.
 *
 * Open it while logged into /admin:
 *   GET /api/ops/ensure-schema            create the orders tables
 *   GET /api/ops/ensure-schema?dryRun=1   only report what would run
 *
 * It also removes keyword-import noise by explicit id:
 *   GET /api/ops/ensure-schema?cleanup=3575-3597            (report only)
 *   GET /api/ops/ensure-schema?cleanup=3575-3597&apply=1    (delete)
 *
 * It is idempotent and does nothing once the tables exist. Delete it once a real
 * Payload migration is in place.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config });

  const { user } = await payload.auth({ headers: request.headers });
  if (!user || user.collection !== "users") {
    const host = request.headers.get("host") || "this site";
    return NextResponse.json(
      {
        error: "Admin authentication required.",
        hint: `Log into https://${host}/admin in this browser, then open this URL again. A storefront login (https://${host}/login) is a customer session and does not count, and an admin login on the other domain is a different cookie.`,
      },
      { status: 401 }
    );
  }

  const params = new URL(request.url).searchParams;

  // `?diag=3597` explains why a product cannot be deleted.
  const diagId = Number(params.get("diag"));
  if (Number.isInteger(diagId) && diagId > 0) {
    try {
      return await diagnoseProduct(payload, diagId);
    } catch (error: any) {
      return NextResponse.json(
        { success: false, error: error?.message || String(error) },
        { status: 500 }
      );
    }
  }

  // Import cleanup runs instead of the schema work, so one route covers both
  // one-shot operations without needing another folder to deploy.
  const cleanupIds = parseIdList(params.get("cleanup") || params.get("cleanupIds"));
  if (cleanupIds) {
    return cleanupProducts(payload, cleanupIds, params.get("apply") === "1");
  }

  // Inspect or edit the list of CJ ids the sync must never re-create.
  if (params.get("excluded") === "1") {
    return NextResponse.json({
      success: true,
      excludedPids: await readExcludedPids(payload),
    });
  }

  const restore = params.get("restore");
  if (restore) {
    const pids = restore
      .split(",")
      .map((pid) => pid.trim())
      .filter(Boolean);
    const remaining = await removeExcludedPids(payload, pids);
    return NextResponse.json({
      success: true,
      message: `Removed ${pids.length} CJ id(s) from the exclusion list; a later sync can import them again.`,
      excludedPids: remaining,
    });
  }

  const dryRun = params.get("dryRun") === "1";

  let ordersExists: boolean;
  let itemsExists: boolean;
  let itemIdType: string | null;
  let itemProductNullable: string | null;
  let testProviderExists = false;
  let failedFulfillmentExists = false;
  let shippingPhoneExists = false;
  let fulfillmentErrorExists = false;
  let fulfillmentLastAttemptExists = false;
  try {
    ordersExists = await tableExists(payload, "orders");
    itemsExists = await tableExists(payload, "orders_items");
    itemIdType = itemsExists ? await columnType(payload, "orders_items", "id") : null;
    itemProductNullable = itemsExists
      ? await columnNullable(payload, "orders_items", "product_id")
      : null;
    testProviderExists = ordersExists
      ? await enumHasValue(payload, "enum_orders_payment_provider", "test")
      : false;
    failedFulfillmentExists = ordersExists
      ? await enumHasValue(payload, "enum_orders_fulfillment_status", "failed")
      : false;
    shippingPhoneExists = ordersExists
      ? Boolean(await columnType(payload, "orders", "shipping_address_phone"))
      : false;
    fulfillmentErrorExists = ordersExists
      ? Boolean(await columnType(payload, "orders", "fulfillment_error"))
      : false;
    fulfillmentLastAttemptExists = ordersExists
      ? Boolean(await columnType(payload, "orders", "fulfillment_last_attempt_at"))
      : false;
  } catch (error: any) {
    payload.logger.error(`Schema check failed: ${error?.message || error}`);
    return NextResponse.json(
      {
        success: false,
        error: "Could not read the database schema. Check the server logs.",
      },
      { status: 500 }
    );
  }

  const needsIdRepair = itemsExists && !idColumnIsText(itemIdType);
  const needsProductRepair = itemsExists && itemProductNullable === "NO";
  const needsTestProvider = ordersExists && !testProviderExists;
  const needsFailedFulfillment = ordersExists && !failedFulfillmentExists;
  const needsShippingPhone = ordersExists && !shippingPhoneExists;
  const needsFulfillmentError = ordersExists && !fulfillmentErrorExists;
  const needsFulfillmentLastAttempt =
    ordersExists && !fulfillmentLastAttemptExists;
  const needsFulfillmentSchema =
    needsFailedFulfillment ||
    needsShippingPhone ||
    needsFulfillmentError ||
    needsFulfillmentLastAttempt;

  if (
    ordersExists &&
    itemsExists &&
    !needsIdRepair &&
    !needsProductRepair &&
    !needsTestProvider &&
    !needsFulfillmentSchema
  ) {
    return NextResponse.json({
      success: true,
      applied: false,
      message: "Schema is already up to date.",
      ordersItemsIdType: itemIdType,
      ordersItemsProductNullable: itemProductNullable,
      ordersPaymentProviderHasTest: testProviderExists,
      ordersFulfillmentHasFailed: failedFulfillmentExists,
      ordersHasShippingPhone: shippingPhoneExists,
      ordersHasFulfillmentError: fulfillmentErrorExists,
      ordersHasFulfillmentLastAttempt: fulfillmentLastAttemptExists,
      statements: [],
    });
  }

  if (dryRun) {
    return NextResponse.json({
      success: true,
      applied: false,
      message:
        `Dry run: "orders" ${ordersExists ? "exists" : "is missing"}, ` +
        `"orders_items" ${itemsExists ? "exists" : "is missing"}` +
        (needsIdRepair
          ? `, its "id" column is ${itemIdType} instead of varchar (orders would fail to save)`
          : "") +
        (needsProductRepair
          ? `, "product_id" is NOT NULL (an ordered product cannot be deleted)`
          : "") +
        (needsTestProvider
          ? `, and the payment provider enum lacks "test" (test orders would fail to save)`
          : "") +
        (needsFailedFulfillment
          ? `, and the fulfillment status enum lacks "failed"`
          : "") +
        (needsShippingPhone ||
        needsFulfillmentError ||
        needsFulfillmentLastAttempt
          ? `, and the orders table lacks fulfillment columns (${[
              needsShippingPhone ? "shipping_address_phone" : null,
              needsFulfillmentError ? "fulfillment_error" : null,
              needsFulfillmentLastAttempt
                ? "fulfillment_last_attempt_at"
                : null,
            ]
              .filter(Boolean)
              .join(", ")})`
          : "") +
        ". Nothing was executed.",
      ordersItemsIdType: itemIdType,
      ordersItemsProductNullable: itemProductNullable,
      ordersPaymentProviderHasTest: testProviderExists,
      ordersFulfillmentHasFailed: failedFulfillmentExists,
      ordersHasShippingPhone: shippingPhoneExists,
      ordersHasFulfillmentError: fulfillmentErrorExists,
      ordersHasFulfillmentLastAttempt: fulfillmentLastAttemptExists,
      statements: STATEMENTS,
    });
  }

  const executed: string[] = [];
  for (const statement of STATEMENTS) {
    try {
      await payload.db.execute({
        drizzle: payload.db.drizzle,
        raw: statement,
      });
      executed.push(statement);
    } catch (error: any) {
      payload.logger.error(
        `Schema statement failed (${error?.code || "no code"}): ${error?.message || error}`
      );
      return NextResponse.json(
        {
          success: false,
          applied: executed.length > 0,
          error: `Statement ${executed.length + 1} of ${STATEMENTS.length} failed: ${
            error?.message || "unknown error"
          }`,
          executed,
        },
        { status: 500 }
      );
    }
  }

  // Prove the tables are usable rather than trusting the DDL.
  const verifiedIdType = await columnType(payload, "orders_items", "id");
  const verifiedProductNullable = await columnNullable(
    payload,
    "orders_items",
    "product_id"
  );
  const verifiedTestProvider = await enumHasValue(
    payload,
    "enum_orders_payment_provider",
    "test"
  );
  const verifiedFailedFulfillment = await enumHasValue(
    payload,
    "enum_orders_fulfillment_status",
    "failed"
  );
  const verifiedShippingPhone = Boolean(
    await columnType(payload, "orders", "shipping_address_phone")
  );
  const verifiedFulfillmentError = Boolean(
    await columnType(payload, "orders", "fulfillment_error")
  );
  const verifiedFulfillmentLastAttempt = Boolean(
    await columnType(payload, "orders", "fulfillment_last_attempt_at")
  );
  const ok =
    (await tableExists(payload, "orders")) &&
    (await tableExists(payload, "orders_items")) &&
    idColumnIsText(verifiedIdType) &&
    verifiedProductNullable === "YES" &&
    verifiedTestProvider &&
    verifiedFailedFulfillment &&
    verifiedShippingPhone &&
    verifiedFulfillmentError &&
    verifiedFulfillmentLastAttempt;

  payload.logger.info(
    `Orders schema ensured (${executed.length} statements, verified: ${ok}, items.id: ${verifiedIdType}, items.product_id nullable: ${verifiedProductNullable}, payment provider has test: ${verifiedTestProvider}, fulfillment has failed: ${verifiedFailedFulfillment}, shipping phone: ${verifiedShippingPhone}, fulfillment error: ${verifiedFulfillmentError}, fulfillment lastAttemptAt: ${verifiedFulfillmentLastAttempt}).`
  );

  return NextResponse.json({
    success: ok,
    applied: true,
    ordersItemsIdType: verifiedIdType,
    ordersItemsProductNullable: verifiedProductNullable,
    ordersPaymentProviderHasTest: verifiedTestProvider,
    ordersFulfillmentHasFailed: verifiedFailedFulfillment,
    ordersHasShippingPhone: verifiedShippingPhone,
    ordersHasFulfillmentError: verifiedFulfillmentError,
    ordersHasFulfillmentLastAttempt: verifiedFulfillmentLastAttempt,
    message: ok
      ? "Orders tables are ready. Checkout, test orders and CJ fulfillment can now record orders."
      : `Statements ran but some schema checks failed ("orders_items"."id" is ${verifiedIdType}, "product_id" nullable=${verifiedProductNullable}, payment provider test=${verifiedTestProvider}, fulfillment failed=${verifiedFailedFulfillment}, shipping phone=${verifiedShippingPhone}, fulfillment error=${verifiedFulfillmentError}, lastAttemptAt=${verifiedFulfillmentLastAttempt}); check the server logs.`,
    executed,
  });
}
