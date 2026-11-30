import type { Payload } from "payload";
import {
  ensureCategoryCache,
  type CategoryCache,
  type StorefrontCategory,
} from "./cjCategories";
import { getCjAccessToken } from "./cjSync";
import { upsertCjProducts, type CjUpsertError } from "./cjUpsert";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/** Prefix for the per-keyword cursor in Payload's key/value store. */
const IMPORT_CURSOR_PREFIX = "cj-import-cursor:";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
// CJ caps keyword search at 6,000 records.
const MAX_SEARCH_RECORDS = 6_000;

export type KeywordImportPageResult = {
  query: string;
  page: number;
  fetched: number;
  created: number;
  updated: number;
  failed: number;
  totalRecords: number | null;
  totalPages: number | null;
  hasMore: boolean;
  categories: Partial<Record<StorefrontCategory, number>>;
  errors: CjUpsertError[];
};

export type KeywordImportResult = {
  query: string;
  startPage: number;
  nextPage: number;
  done: boolean;
  skipped: boolean;
  pagesProcessed: number;
  fetched: number;
  created: number;
  updated: number;
  failed: number;
  categories: Partial<Record<StorefrontCategory, number>>;
  errors: CjUpsertError[];
  elapsedMs: number;
};

type CursorState = {
  nextPage?: number;
  done?: boolean;
  completedAt?: string;
  lastRunAt?: string;
};

function cursorKey(query: string): string {
  const slug = query
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${IMPORT_CURSOR_PREFIX}${slug || "all"}`;
}

function clampPage(page: number): number {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), 1000);
}

function clampSize(size: number): number {
  if (!Number.isFinite(size) || size < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(size), MAX_PAGE_SIZE);
}

/**
 * Read the resume state for a keyword import. Exported so the admin route can
 * report progress without doing work.
 */
export async function readImportCursor(
  payload: Payload,
  query: string
): Promise<CursorState | null> {
  try {
    return (await payload.kv.get<CursorState>(cursorKey(query))) ?? null;
  } catch (error) {
    console.error(`Could not read CJ import cursor for "${query}":`, error);
    return null;
  }
}

async function writeImportCursor(
  payload: Payload,
  query: string,
  state: CursorState
): Promise<void> {
  try {
    await payload.kv.set(cursorKey(query), state);
  } catch (error) {
    // A failed cursor write must not fail the import itself; the next run
    // simply starts from the stored page again.
    console.error(`Could not save CJ import cursor for "${query}":`, error);
  }
}

type CjKeywordPage = {
  products: any[];
  totalRecords: number | null;
  totalPages: number | null;
};

async function fetchCjKeywordPage(
  accessToken: string,
  query: string,
  page: number,
  size: number
): Promise<CjKeywordPage> {
  const headers = {
    "CJ-Access-Token": accessToken,
    "access-token": accessToken,
    "Content-Type": "application/json",
  };

  const fetchPage = async (features: string) => {
    const params = new URLSearchParams({
      keyWord: query,
      page: String(page),
      size: String(size),
    });
    // `features` makes CJ include category names and descriptions. If CJ
    // rejects the combined value, retry with fewer features, then without any.
    if (features) params.set("features", features);

    const response = await fetch(`${CJ_BASE}/product/listV2?${params}`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });

    try {
      return { response, data: await response.json() };
    } catch {
      return { response, data: { code: response.status } as any };
    }
  };

  let attempt = await fetchPage("enable_category,enable_description");
  if (!attempt.response.ok || attempt.data.code !== 200) {
    attempt = await fetchPage("enable_category");
  }
  if (!attempt.response.ok || attempt.data.code !== 200) {
    attempt = await fetchPage("");
  }
  if (!attempt.response.ok || attempt.data.code !== 200) {
    throw new Error(attempt.data.message || "CJ keyword search failed");
  }

  const data = attempt.data.data ?? {};
  const products: any[] = data.content?.[0]?.productList || data.list || [];

  return {
    products,
    totalRecords:
      typeof data.totalRecords === "number" ? data.totalRecords : null,
    totalPages: typeof data.totalPages === "number" ? data.totalPages : null,
  };
}

/**
 * Fetch one page of CJ keyword-search results and upsert the products.
 * Exported so the admin route can import a single chosen page.
 */
export async function importCjKeywordPage(
  payload: Payload,
  accessToken: string,
  query: string,
  page: number,
  size: number,
  categories?: CategoryCache
): Promise<KeywordImportPageResult> {
  const pageNumber = clampPage(page);
  const pageSize = clampSize(size);

  const { products, totalRecords, totalPages } = await fetchCjKeywordPage(
    accessToken,
    query,
    pageNumber,
    pageSize
  );

  const hasMore =
    totalPages !== null
      ? pageNumber < totalPages
      : totalRecords !== null
        ? pageNumber * pageSize < totalRecords
        : products.length >= pageSize;

  const categoryCache = categories ?? (await ensureCategoryCache(payload));
  const upsert = await upsertCjProducts(payload, products, categoryCache);

  return {
    query,
    page: pageNumber,
    fetched: products.length,
    created: upsert.created,
    updated: upsert.updated,
    failed: upsert.failed,
    totalRecords,
    totalPages,
    hasMore,
    categories: upsert.categories,
    errors: upsert.errors,
  };
}

/**
 * Walk CJ keyword-search pages until the results end or the time budget runs
 * out. The cursor is stored per keyword, so a pass that outlives the function
 * timeout resumes on the next call.
 */
export async function importCjKeyword(
  payload: Payload,
  apiKey: string,
  query: string,
  {
    size = DEFAULT_PAGE_SIZE,
    budgetMs = 45_000,
    maxPages = Math.min(
      1000,
      Math.ceil(MAX_SEARCH_RECORDS / clampSize(size))
    ),
    startPage,
    restart = false,
  }: {
    size?: number;
    budgetMs?: number;
    maxPages?: number;
    startPage?: number;
    restart?: boolean;
  } = {}
): Promise<KeywordImportResult> {
  const started = Date.now();
  const search = query.trim();

  const cursor = restart ? null : await readImportCursor(payload, search);
  const resumePage =
    startPage ?? (cursor?.done ? 1 : Number(cursor?.nextPage) || 1);

  const summary: KeywordImportResult = {
    query: search,
    startPage: resumePage,
    nextPage: resumePage,
    done: false,
    skipped: false,
    pagesProcessed: 0,
    fetched: 0,
    created: 0,
    updated: 0,
    failed: 0,
    categories: {},
    errors: [],
    elapsedMs: 0,
  };

  // Re-running a finished keyword would only rewrite the same rows. Require
  // ?reset=1 (restart) to search it again.
  if (cursor?.done && !restart) {
    summary.done = true;
    summary.skipped = true;
    summary.nextPage = 0;
    summary.elapsedMs = Date.now() - started;
    return summary;
  }

  const accessToken = await getCjAccessToken(apiKey);
  const categoryCache = await ensureCategoryCache(payload);
  let page = resumePage;

  while (
    Date.now() - started < budgetMs &&
    summary.pagesProcessed < maxPages
  ) {
    const result = await importCjKeywordPage(
      payload,
      accessToken,
      search,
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

    // An empty page means CJ has nothing more for this keyword, even if its
    // reported page count disagrees.
    if (!result.hasMore || result.fetched === 0) {
      summary.done = true;
      summary.nextPage = 0;
      break;
    }

    // Persist after each page so a timeout mid-pass does not repeat work.
    await writeImportCursor(payload, search, {
      nextPage: summary.nextPage,
      done: false,
      lastRunAt: new Date().toISOString(),
    });

    page++;
  }

  summary.elapsedMs = Date.now() - started;

  await writeImportCursor(
    payload,
    search,
    summary.done
      ? {
          nextPage: 0,
          done: true,
          completedAt: new Date().toISOString(),
          lastRunAt: new Date().toISOString(),
        }
      : {
          nextPage: summary.nextPage,
          done: false,
          lastRunAt: new Date().toISOString(),
        }
  );

  return summary;
}
