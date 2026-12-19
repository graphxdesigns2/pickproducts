import type { Payload } from "payload";
import {
  resolveCategoryName,
  type CategoryCache,
  type StorefrontCategory,
} from "./cjCategories";
import { cleanCjDescription } from "./cjDetails";

export type CjUpsertError = {
  pid: string;
  error: string;
  validationErrors?: unknown;
};

export type CjUpsertResult = {
  created: number;
  updated: number;
  failed: number;
  skipped: number;
  categories: Partial<Record<StorefrontCategory, number>>;
  errors: CjUpsertError[];
};

/**
 * CJ product ids that must never be imported again.
 *
 * Deleting a product is not enough: the daily full-catalogue sync upserts every
 * CJ product it walks, so anything removed by hand comes back on a later pass.
 * The cleanup route records deleted products here and the sync skips them.
 */
const EXCLUDED_PIDS_KEY = "cj-excluded-pids";

export async function readExcludedPids(payload: Payload): Promise<string[]> {
  try {
    const stored = await payload.kv.get<string[]>(EXCLUDED_PIDS_KEY);
    return Array.isArray(stored) ? stored.map(String) : [];
  } catch (error) {
    console.error("Could not read the CJ exclusion list:", error);
    return [];
  }
}

export async function addExcludedPids(
  payload: Payload,
  pids: string[]
): Promise<string[]> {
  const current = await readExcludedPids(payload);
  const set = new Set(current);
  for (const pid of pids) {
    if (pid) set.add(String(pid));
  }
  const next = Array.from(set);
  await payload.kv.set(EXCLUDED_PIDS_KEY, next);
  return next;
}

export async function removeExcludedPids(
  payload: Payload,
  pids: string[]
): Promise<string[]> {
  const drop = new Set(pids.map(String));
  const next = (await readExcludedPids(payload)).filter((pid) => !drop.has(pid));
  await payload.kv.set(EXCLUDED_PIDS_KEY, next);
  return next;
}

/** CJ returns prices like "12.34 USD" or "12.34--15.00". */
function parsePrice(value: unknown): number {
  const raw = String(value ?? "0").split(" ")[0].split("--")[0].trim();
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The list endpoint calls the id `id`, the detail endpoint calls it `pid`. */
export function cjProductId(item: any): string {
  return String(item?.id || item?.pid || "");
}

function buildProductData(
  item: any,
  categoryCache: CategoryCache
): Record<string, unknown> {
  const title =
    item.nameEn || item.productNameEn || item.productName || "CJ Product";
  const wholesaleCost = parsePrice(item.sellPrice ?? item.price);
  const retailPrice = Number((wholesaleCost * 1.75).toFixed(2));
  const finalPrice = retailPrice > 0 ? retailPrice : 19.99;

  const categoryName = resolveCategoryName(item);
  const categoryId = categoryCache.get(categoryName.toLowerCase());
  const description = cleanCjDescription(item.description);

  return {
    name: title,
    price: finalPrice,
    cjPid: cjProductId(item),
    cjSku: item.sku || item.productSku || "",
    cjCostPrice: wholesaleCost,
    cjImage: item.bigImage || item.productImage || "",
    ...(description ? { desc: description } : {}),
    ...(categoryId !== undefined ? { cat: categoryId } : {}),
  };
}

/**
 * Upsert a batch of CJ products into Payload by CJ product id.
 *
 * Shared by the full-catalogue sync and the keyword import so both write the
 * same fields, price markup and category mapping.
 */
export async function upsertCjProducts(
  payload: Payload,
  products: any[],
  categoryCache: CategoryCache
): Promise<CjUpsertResult> {
  const result: CjUpsertResult = {
    created: 0,
    updated: 0,
    failed: 0,
    skipped: 0,
    categories: {},
    errors: [],
  };

  // Products removed from the store on purpose must not be re-created by a
  // later sync pass.
  const excluded = new Set(await readExcludedPids(payload));

  // Look up all existing products for this page in one query instead of one
  // query per product.
  const pids = products.map(cjProductId).filter(Boolean);

  type ExistingProduct = {
    id: string | number;
    price: number | null;
    was: number | null;
  };

  const existingByPid = new Map<string, ExistingProduct>();
  if (pids.length > 0) {
    const existing = await payload.find({
      collection: "products",
      where: { cjPid: { in: pids } },
      limit: pids.length,
      pagination: false,
      depth: 0,
    });

    for (const doc of existing.docs) {
      const pid = String((doc as any).cjPid || "");
      if (pid) {
        existingByPid.set(pid, {
          id: doc.id,
          price:
            typeof (doc as any).price === "number" ? (doc as any).price : null,
          was: typeof (doc as any).was === "number" ? (doc as any).was : null,
        });
      }
    }
  }

  for (const item of products) {
    const cjPid = cjProductId(item);
    if (!cjPid) {
      result.failed++;
      result.errors.push({ pid: "unknown", error: "Missing CJ product id" });
      continue;
    }

    if (excluded.has(cjPid)) {
      result.skipped++;
      continue;
    }

    try {
      const productData = buildProductData(item, categoryCache);
      const categoryName = resolveCategoryName(item);

      result.categories[categoryName] =
        (result.categories[categoryName] || 0) + 1;

      const existing = existingByPid.get(cjPid);

      if (existing !== undefined) {
        // The old sync wrote a fake "was" price (price × 1.25) on every
        // product. Clear only that fabricated value; a real sale price set in
        // the admin is left alone.
        if (
          existing.was !== null &&
          existing.price !== null &&
          Math.abs(existing.was - existing.price * 1.25) <= 0.02
        ) {
          productData.was = null;
        }

        await payload.update({
          collection: "products",
          id: existing.id,
          data: productData,
        });
        result.updated++;
      } else {
        const created = await payload.create({
          collection: "products",
          data: productData as any,
        });
        existingByPid.set(cjPid, {
          id: created.id,
          price: Number(productData.price),
          was: null,
        });
        result.created++;
      }
    } catch (error: any) {
      console.error(`Error syncing CJ product ${cjPid}:`, error);
      result.failed++;
      result.errors.push({
        pid: cjPid,
        error: error?.message || String(error),
        validationErrors: error?.data || error?.errors || null,
      });
    }
  }

  return result;
}
