import type { Payload } from "payload";
import {
  ensureCategoryCache,
  resolveCategoryName,
  type CategoryCache,
  type StorefrontCategory,
} from "./cjCategories";
import { cleanCjDescription } from "./cjDetails";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/** Key in Payload's built-in key/value store where the sync cursor lives. */
const SYNC_CURSOR_KEY = "cj-sync-cursor";

export type SyncError = {
  pid: string;
  error: string;
  validationErrors?: unknown;
};

export type SyncPageResult = {
  page: number;
  fetched: number;
  created: number;
  updated: number;
  failed: number;
  hasMore: boolean;
  categories: Partial<Record<StorefrontCategory, number>>;
  errors: SyncError[];
};

export type SyncAllResult = {
  startPage: number;
  nextPage: number;
  done: boolean;
  pagesProcessed: number;
  fetched: number;
  created: number;
  updated: number;
  failed: number;
  categories: Partial<Record<StorefrontCategory, number>>;
  errors: SyncError[];
  elapsedMs: number;
};

export async function getCjAccessToken(apiKey: string): Promise<string> {
  const response = await fetch(`${CJ_BASE}/authentication/getAccessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey }),
  });

  const data = await response.json();

  if (!response.ok || data.code !== 200 || !data.data?.accessToken) {
    throw new Error(data.message || "CJ authentication failed");
  }

  return data.data.accessToken as string;
}

function parsePrice(value: unknown): number {
  // CJ returns values like "12.34 USD" or "12.34--15.00".
  const raw = String(value ?? "0").split(" ")[0].split("--")[0].trim();
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Fetch one page of CJ products and upsert them into Payload by CJ product id.
 * The access token is passed in so a multi-page pass only authenticates once.
 */
export async function syncCjPage(
  payload: Payload,
  accessToken: string,
  page: number,
  size: number,
  categories?: CategoryCache
): Promise<SyncPageResult> {
  const headers = {
    "CJ-Access-Token": accessToken,
    "access-token": accessToken,
    "Content-Type": "application/json",
  };

  const fetchPage = async (features: string) => {
    // `features` makes CJ include its category names and product descriptions.
    // If the endpoint rejects the combined value, the caller retries with fewer
    // features and finally without any, so a sync never fails because of it.
    const url = `${CJ_BASE}/product/listV2?page=${page}&size=${size}${
      features ? `&features=${features}` : ""
    }`;
    const response = await fetch(url, { method: "GET", headers });

    // A rejected feature combination can return a non-JSON error page. Treat
    // that as a failed attempt so the caller can retry with fewer features.
    try {
      return { response, data: await response.json() };
    } catch {
      return { response, data: { code: response.status } as any };
    }
  };

  let { response, data } = await fetchPage(
    "enable_category,enable_description"
  );

  if (!response.ok || data.code !== 200) {
    ({ response, data } = await fetchPage("enable_category"));
  }

  if (!response.ok || data.code !== 200) {
    ({ response, data } = await fetchPage(""));
  }

  if (!response.ok || data.code !== 200) {
    throw new Error(data.message || "Failed to fetch products from CJ");
  }

  const products: any[] =
    data.data?.content?.[0]?.productList || data.data?.list || [];
  const total =
    typeof data.data?.totalRecords === "number"
      ? data.data.totalRecords
      : typeof data.data?.total === "number"
        ? data.data.total
        : null;

  const result: SyncPageResult = {
    page,
    fetched: products.length,
    created: 0,
    updated: 0,
    failed: 0,
    hasMore: total !== null ? page * size < total : products.length >= size,
    categories: {},
    errors: [],
  };

  // The category lookup is shared by every page in a pass; a single-page sync
  // builds its own.
  const categoryCache = categories ?? (await ensureCategoryCache(payload));

  // Look up all existing products for this page in one query instead of one
  // query per product.
  const pids = products
    .map((item) => String(item.id || item.pid || ""))
    .filter(Boolean);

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
    const cjPid = String(item.id || item.pid || "");
    if (!cjPid) {
      result.failed++;
      result.errors.push({ pid: "unknown", error: "Missing CJ product id" });
      continue;
    }

    try {
      const title =
        item.nameEn || item.productNameEn || item.productName || "CJ Product";
      const wholesaleCost = parsePrice(item.sellPrice ?? item.price);
      const retailPrice = Number((wholesaleCost * 1.4).toFixed(2));
      const finalPrice = retailPrice > 0 ? retailPrice : 19.99;

      const categoryName = resolveCategoryName(item);
      const categoryId = categoryCache.get(categoryName.toLowerCase());
      const description = cleanCjDescription(item.description);

      const productData: Record<string, unknown> = {
        name: title,
        price: finalPrice,
        cjPid,
        cjSku: item.sku || item.productSku || "",
        cjCostPrice: wholesaleCost,
        cjImage: item.bigImage || item.productImage || "",
        ...(description ? { desc: description } : {}),
        ...(categoryId !== undefined ? { cat: categoryId } : {}),
      };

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
          price: finalPrice,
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

/**
 * Read the resume page from Payload's key/value store. This uses the built-in
 * `payload-kv` collection, so it needs no extra table of its own.
 */
async function readCursor(payload: Payload): Promise<number> {
  try {
    const state = await payload.kv.get<{ nextPage?: number }>(SYNC_CURSOR_KEY);
    const next = Number(state?.nextPage);
    return Number.isFinite(next) && next >= 1 ? Math.floor(next) : 1;
  } catch (error) {
    console.error("Could not read CJ sync cursor; starting at page 1:", error);
    return 1;
  }
}

async function writeCursor(
  payload: Payload,
  nextPage: number,
  summary: Record<string, unknown>
): Promise<void> {
  try {
    await payload.kv.set(SYNC_CURSOR_KEY, {
      nextPage,
      lastRunAt: new Date().toISOString(),
      lastResult: summary,
    });
  } catch (error) {
    // A failed cursor write must not fail the sync itself; the next run simply
    // starts from the stored page again.
    console.error("Failed to save CJ sync cursor:", error);
  }
}

/**
 * Walk CJ pages starting at the stored cursor until the catalogue ends or the
 * time budget runs out. The cursor is persisted, so on Vercel a pass that does
 * not finish resumes where it stopped on the next cron run.
 */
export async function syncCjAllPages(
  payload: Payload,
  apiKey: string,
  {
    size = 100,
    budgetMs = 45_000,
    maxPages = 200,
    startPage,
  }: {
    size?: number;
    budgetMs?: number;
    maxPages?: number;
    startPage?: number;
  } = {}
): Promise<SyncAllResult> {
  const started = Date.now();
  const resumePage = startPage ?? (await readCursor(payload));
  const accessToken = await getCjAccessToken(apiKey);
  // Read/create the storefront categories once per pass.
  const categoryCache = await ensureCategoryCache(payload);

  const summary: SyncAllResult = {
    startPage: resumePage,
    nextPage: resumePage,
    done: false,
    pagesProcessed: 0,
    fetched: 0,
    created: 0,
    updated: 0,
    failed: 0,
    categories: {},
    errors: [],
    elapsedMs: 0,
  };

  let page = resumePage;

  while (
    Date.now() - started < budgetMs &&
    summary.pagesProcessed < maxPages
  ) {
    const result = await syncCjPage(
      payload,
      accessToken,
      page,
      size,
      categoryCache
    );

    summary.pagesProcessed++;
    summary.fetched += result.fetched;
    summary.created += result.created;
    summary.updated += result.updated;
    summary.failed += result.failed;
    for (const [name, count] of Object.entries(result.categories)) {
      const key = name as StorefrontCategory;
      summary.categories[key] = (summary.categories[key] || 0) + count;
    }
    // Keep the response small: only the first few errors are useful in a log.
    if (summary.errors.length < 50) {
      summary.errors.push(...result.errors.slice(0, 50 - summary.errors.length));
    }
    summary.nextPage = page + 1;

    if (!result.hasMore) {
      summary.done = true;
      summary.nextPage = 1; // next pass starts over from page 1
      break;
    }

    page++;
  }

  summary.elapsedMs = Date.now() - started;

  await writeCursor(payload, summary.nextPage, {
    done: summary.done,
    pagesProcessed: summary.pagesProcessed,
    created: summary.created,
    updated: summary.updated,
    failed: summary.failed,
    categories: summary.categories,
  });

  return summary;
}
