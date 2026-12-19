import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DEFAULT_MARKUP = 1.75;
const MIN_MARKUP = 1.01;
const MAX_MARKUP = 5;

/**
 * One-time reprice of the whole catalogue from the stored CJ cost.
 *
 * The daily CJ sync recomputes `price = cjCostPrice * markup` as its cursor
 * walks the catalogue, so a markup change normally takes several days to show
 * up (one page per run, and only while the sync is actually running). This
 * route applies the same formula to every product at once.
 *
 * Open it while logged into /admin:
 *   GET /api/ops/reprice                 report only, no writes
 *   GET /api/ops/reprice?apply=1         write the new prices
 *   GET /api/ops/reprice?apply=1&markup=2
 *
 * It also clears the fake "was" price the old sync wrote (price x 1.25); a real
 * sale price set in the admin is left alone. Running it twice is harmless: only
 * rows whose price actually differs are written.
 */
function rowsOf(result: any): any[] {
  if (!result) return [];
  if (Array.isArray(result)) return result;
  return result.rows || [];
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const payload = await getPayload({ config });

  let authResult: any = null;
  let authError: string | null = null;
  try {
    authResult = await payload.auth({ headers: request.headers });
  } catch (error: any) {
    authError = error?.message || String(error);
  }
  const user = authResult?.user;

  if (!user || user.collection !== "users") {
    const host = request.headers.get("host") || "this site";
    const cookieNames = String(request.headers.get("cookie") || "")
      .split(";")
      .map((part) => part.split("=")[0].trim())
      .filter(Boolean);
    return json(
      {
        error: "Admin authentication required.",
        diagnostics: {
          sessionDetected: Boolean(user),
          sessionCollection: user?.collection ?? null,
          authError,
          cookieNamesSeen: cookieNames,
          host,
        },
        hint: `Log into https://${host}/admin in this browser, then open this URL again. A storefront login (https://${host}/login) is a customer session and does not count, and the storefront shares the same payload-token cookie, so signing in or out there replaces the admin session.`,
      },
      401
    );
  }

  const params = new URL(request.url).searchParams;
  const markupParam = Number(params.get("markup"));
  const markup =
    Number.isFinite(markupParam) && markupParam >= MIN_MARKUP
      ? Math.min(markupParam, MAX_MARKUP)
      : DEFAULT_MARKUP;
  const apply = params.get("apply") === "1" || params.get("apply") === "true";

  try {
    const columns = await payload.db.execute({
      drizzle: payload.db.drizzle,
      raw: `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products'`,
    });
    const available: string[] = rowsOf(columns).map(
      (row: { column_name: string }) => row.column_name
    );
    const required = ["id", "price", "cj_cost_price", "updated_at"];
    const missing = required.filter((name) => !available.includes(name));
    if (missing.length > 0) {
      return json(
        {
          success: false,
          error: `The products table is missing column(s): ${missing.join(", ")}. Nothing was changed.`,
          availableColumns: available,
        },
        409
      );
    }

    // The fake sale price belongs to the OLD price, so it is cleared in the same
    // statement, before `price` is overwritten.
    const target = `
      SELECT p.id,
             p.price AS old_price,
             round(p.cj_cost_price::numeric * ${markup}, 2) AS new_price
      FROM products p
      WHERE p.cj_cost_price IS NOT NULL
        AND p.cj_cost_price > 0
        AND p.price IS DISTINCT FROM round(p.cj_cost_price::numeric * ${markup}, 2)`;

    const pending = await payload.db.execute({
      drizzle: payload.db.drizzle,
      raw: `SELECT count(*)::int AS n FROM (${target}) t`,
    });
    const wouldChange = Number(rowsOf(pending)[0]?.n ?? 0);

    const totalRows = await payload.db.execute({
      drizzle: payload.db.drizzle,
      raw: `SELECT count(*)::int AS n FROM products`,
    });
    const total = Number(rowsOf(totalRows)[0]?.n ?? 0);

    const noCost = await payload.db.execute({
      drizzle: payload.db.drizzle,
      raw: `SELECT count(*)::int AS n FROM products
            WHERE cj_cost_price IS NULL OR cj_cost_price <= 0`,
    });
    const withoutCost = Number(rowsOf(noCost)[0]?.n ?? 0);

    if (!apply) {
      const preview = await payload.db.execute({
        drizzle: payload.db.drizzle,
        raw: `${target} ORDER BY p.id LIMIT 10`,
      });
      return json({
        success: true,
        applied: false,
        markup,
        totalProducts: total,
        wouldChange,
        unchanged: total - wouldChange,
        withoutCjCost: withoutCost,
        preview: rowsOf(preview),
        hint: "Nothing was written. Add &apply=1 to this URL to write the new prices.",
      });
    }

    const update = await payload.db.execute({
      drizzle: payload.db.drizzle,
      raw: `WITH target AS (${target})
            UPDATE products p
            SET price = t.new_price,
                was = CASE
                        WHEN p.was IS NOT NULL
                         AND abs(p.was - t.old_price * 1.25) <= 0.02 THEN NULL
                        ELSE p.was
                      END,
                updated_at = now()
            FROM target t
            WHERE p.id = t.id
            RETURNING p.id, t.old_price, p.price AS new_price`,
    });

    const changed = rowsOf(update);
    const round = (value: unknown) => Math.round(Number(value) * 100) / 100;

    return json({
      success: true,
      applied: true,
      markup,
      totalProducts: total,
      repriced: changed.length,
      unchanged: total - changed.length,
      withoutCjCost: withoutCost,
      sample: changed.slice(0, 10).map((row: any) => ({
        id: row.id,
        oldPrice: round(row.old_price),
        newPrice: round(row.new_price),
      })),
      note: "Reload the storefront to see the new prices. The daily CJ sync will keep them in line as CJ costs change.",
    });
  } catch (error: any) {
    console.error("Reprice failed:", error);
    return json(
      {
        success: false,
        error: error?.message || String(error),
        cause: error?.cause?.message || null,
        detail: error?.cause?.detail || null,
      },
      500
    );
  }
}
