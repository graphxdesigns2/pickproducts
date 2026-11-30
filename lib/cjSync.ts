import type { Payload } from "payload";
import {
  ensureCategoryCache,
  type CategoryCache,
  type StorefrontCategory,
} from "./cjCategories";
import { upsertCjProducts, type CjUpsertError } from "./cjUpsert";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/** Key in Payload's built-in key/value store where the sync cursor lives. */
const SYNC_CURSOR_KEY = "cj-sync-cursor";

export type SyncError = CjUpsertError;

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

  const upsert = await upsertCjProducts(payload, products, categoryCache);
  result.created = upsert.created;
  result.updated = upsert.updated;
  result.failed = upsert.failed;
  result.categories = upsert.categories;
  result.errors = upsert.errors;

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
