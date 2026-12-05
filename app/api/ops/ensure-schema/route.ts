import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Delete a specific list of products, for cleaning up keyword-import noise.
 *
 * CJ's keyword search is fuzzy, so an import can bring in products that have
 * nothing to do with the keyword ("flashlight" matches "lash", "false
 * eyelashes" returns false nails and hair extensions). The importer now filters
 * those out, but rows imported before the filter have to be removed.
 *
 * This route only deletes the ids it is given — it never guesses. It is a dry
 * run unless `apply=1` is passed, so the first call always lists what would go.
 *
 *   GET /api/ops/cleanup-products?ids=3596,3597            (report only)
 *   GET /api/ops/cleanup-products?ids=3575-3597&apply=1    (delete a range)
 *
 * Admin session required. Order history is unaffected: order lines keep their
 * own name, price and CJ ids, and the product reference is set to null by the
 * foreign key.
 */

const MAX_IDS = 100;

function parseIds(request: Request): number[] | null {
  const raw = new URL(request.url).searchParams.get("ids") || "";
  const ids: number[] = [];

  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;

    // "3575-3597" covers a contiguous block; "3596" a single id.
    const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (!Number.isInteger(from) || !Number.isInteger(to)) continue;
      if (to < from || to - from > MAX_IDS) continue;
      for (let id = from; id <= to; id++) ids.push(id);
      continue;
    }

    const id = Number(token);
    if (Number.isInteger(id) && id > 0) ids.push(id);
  }

  if (ids.length === 0) return null;
  return Array.from(new Set(ids)).slice(0, MAX_IDS);
}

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

  const ids = parseIds(request);
  if (!ids) {
    return NextResponse.json(
      {
        error: "Pass the products to remove as ?ids=1,2,3 or a range ?ids=3575-3597.",
        example: "/api/ops/cleanup-products?ids=3596,3597&apply=1",
      },
      { status: 400 }
    );
  }

  const apply = new URL(request.url).searchParams.get("apply") === "1";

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
          category: (doc.cat as any)?.name ?? doc.cat ?? null,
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
  const failed: Array<{ id: number; error: string }> = [];

  for (const product of found) {
    try {
      await payload.delete({
        collection: "products",
        id: product.id,
        overrideAccess: true,
      });
      deleted.push({ id: product.id, name: product.name });
    } catch (error: any) {
      payload.logger.error(
        `Cleanup: could not delete product ${product.id}: ${error?.message || error}`
      );
      failed.push({ id: product.id, error: error?.message || String(error) });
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
        ? `Deleted ${deleted.length} product(s).`
        : `Deleted ${deleted.length} product(s); ${failed.length} failed. Check the server logs.`,
    deleted,
    failed,
    missing,
  });
}
