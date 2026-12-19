import type { Payload } from "payload";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/** Key in Payload's built-in key/value store for the detail backfill cursor. */
export const DETAILS_CURSOR_KEY = "cj-details-cursor";

const MAX_DESCRIPTION_LENGTH = 4000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** Returns null for an unknown entity so the original text can be kept. */
function decodeEntity(value: string): string | null {
  let code: number | null = null;

  if (value.startsWith("#x") || value.startsWith("#X")) {
    code = Number.parseInt(value.slice(2), 16);
  } else if (value.startsWith("#")) {
    code = Number.parseInt(value.slice(1), 10);
  }

  if (code !== null) {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
    if (code >= 0xd800 && code <= 0xdfff) return "";
    return String.fromCodePoint(code);
  }

  return NAMED_ENTITIES[value.toLowerCase()] ?? null;
}

/**
 * CJ descriptions arrive as HTML. The storefront renders them as plain text,
 * so collapse the markup into readable paragraphs instead of showing tags.
 */
export function cleanCjDescription(input: unknown): string {
  if (typeof input !== "string") return "";

  const text = input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|td|th|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (match, code: string) => {
      const decoded = decodeEntity(code);
      return decoded === null ? match : decoded;
    })
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
  return `${text.slice(0, MAX_DESCRIPTION_LENGTH).replace(/\s+\S*$/, "")}…`;
}

const LETTER_SIZES = [
  "XXXS",
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "2XL",
  "XXXL",
  "3XL",
  "4XL",
  "5XL",
  "6XL",
  "7XL",
];

function normalizeSizeToken(token: string): string | null {
  const trimmed = token.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;

  const upper = trimmed.toUpperCase();
  if (LETTER_SIZES.includes(upper)) return upper;

  if (/^(ONE|FREE)\s*SIZE$/i.test(trimmed)) return "One Size";
  if (upper === "OS" || upper === "F") return "One Size";

  // Shoe and clothing sizes are usually two digits (36, 42, 8.5). Avoid
  // treating long numeric option values, such as 500ml, as a size.
  if (/^\d{1,2}(?:\.\d)?$/.test(trimmed)) {
    const value = Number(trimmed);
    if (value >= 3 && value <= 60) return trimmed;
  }

  if (/^\d{2,3}\s*(?:cm|mm|inch|in)$/i.test(trimmed)) return trimmed;

  return null;
}

function sizeRank(size: string): number {
  const letterIndex = LETTER_SIZES.indexOf(size.toUpperCase());
  if (letterIndex !== -1) return letterIndex;

  const numeric = Number(size);
  if (Number.isFinite(numeric)) return 100 + numeric;

  if (size === "One Size") return 1000;
  return 2000;
}

/**
 * Pull the selectable sizes out of CJ's variant list. `variantKey` joins the
 * options with dashes (for example "Black-XXL"), so every part is considered.
 * Variants that are colours only produce no size, which is correct.
 */
export function extractSizes(
  variants: Array<{ variantKey?: string | null }> | undefined
): Array<{ size: string }> {
  const found = new Set<string>();

  for (const variant of variants ?? []) {
    const key = String(variant?.variantKey || "").trim();
    if (!key) continue;

    // CJ joins options with a dash ("Black-XXL"), but some suppliers use a
    // slash, comma, or pipe between them.
    for (const part of key.split(/[-/,|_;]+/)) {
      const size = normalizeSizeToken(part);
      if (size) found.add(size);
    }
  }

  return Array.from(found)
    .sort((a, b) => sizeRank(a) - sizeRank(b))
    .map((size) => ({ size }));
}

/**
 * Only import sizes for products where a size choice makes sense. This avoids
 * turning colour names or measurements on unrelated products into size chips.
 */
export function productUsesSizes(product: {
  name?: string | null;
  // Payload returns the populated category object at depth > 0, or its id.
  cat?: any;
}): boolean {
  const category =
    product.cat && typeof product.cat === "object" ? product.cat.name : "";
  const text = `${product.name || ""} ${category || ""}`;

  return /cloth|shirt|dress|pants|trouser|jean|skirt|jacket|coat|suit|hoodie|sweater|cardigan|sock|shoe|boot|sandal|slipper|sneaker|heel|underwear|\bbra\b|lingerie|swim|legging|jumpsuit|romper|\bvest\b|\btop\b|blouse|pajama|robe|glove|scarf|\bhat\b|\bcap\b|\bbelt\b|\bring\b|bracelet|bangle|necklace|anklet|\bwatch\b/i.test(
    text
  );
}

export type CjProductDetail = {
  pid?: string;
  productNameEn?: string;
  description?: string;
  bigImage?: string;
  productImageSet?: string[];
  productKeyEn?: string;
  categoryName?: string;
  variants?: Array<{
    vid?: string;
    variantId?: string;
    variantNameEn?: string;
    variantKey?: string;
    variantSku?: string;
    variantSellPrice?: number;
    variantImage?: string;
  }>;
};

export async function fetchCjProductDetail(
  accessToken: string,
  pid: string
): Promise<CjProductDetail> {
  const response = await fetch(
    `${CJ_BASE}/product/query?pid=${encodeURIComponent(pid)}`,
    {
      method: "GET",
      headers: {
        "CJ-Access-Token": accessToken,
        "access-token": accessToken,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }
  );

  const data = await response.json();

  if (!response.ok || data.code !== 200 || !data.data) {
    throw new Error(data.message || "CJ product detail request failed");
  }

  return data.data as CjProductDetail;
}

export type DetailBackfillResult = {
  done: boolean;
  skipped: boolean;
  processed: number;
  updated: number;
  described: number;
  sized: number;
  failed: number;
  nextId: number;
  errors: Array<{ id: string | number; error: string }>;
  elapsedMs: number;
};

type CursorState = { nextId?: number; done?: boolean; completedAt?: string };

async function readCursor(payload: Payload): Promise<CursorState> {
  try {
    return (await payload.kv.get<CursorState>(DETAILS_CURSOR_KEY)) ?? {};
  } catch (error) {
    console.error("Could not read CJ detail cursor:", error);
    return {};
  }
}

async function writeCursor(
  payload: Payload,
  state: CursorState
): Promise<void> {
  try {
    await payload.kv.set(DETAILS_CURSOR_KEY, state);
  } catch (error) {
    console.error("Could not save CJ detail cursor:", error);
  }
}

/**
 * Walk the catalogue in id order and fill in CJ's real description and variant
 * sizes. The cursor is stored in Payload's key/value store, so a run that hits
 * the function time limit resumes where it stopped. Pass `restart` to run a
 * fresh pass after one has completed.
 */
export async function backfillCjDetails(
  payload: Payload,
  accessToken: string,
  {
    limit = 40,
    budgetMs = 45_000,
    restart = false,
  }: {
    limit?: number;
    budgetMs?: number;
    restart?: boolean;
  } = {}
): Promise<DetailBackfillResult> {
  const started = Date.now();
  const result: DetailBackfillResult = {
    done: false,
    skipped: false,
    processed: 0,
    updated: 0,
    described: 0,
    sized: 0,
    failed: 0,
    nextId: 0,
    errors: [],
    elapsedMs: 0,
  };

  const cursor = await readCursor(payload);

  if (cursor.done && !restart) {
    result.done = true;
    result.skipped = true;
    result.nextId = 0;
    result.elapsedMs = Date.now() - started;
    return result;
  }

  let nextId = restart ? 0 : Number(cursor.nextId) || 0;
  const token = accessToken;

  while (Date.now() - started < budgetMs) {
    const batch = await payload.find({
      collection: "products",
      where: { id: { greater_than: nextId } },
      sort: "id",
      limit,
      depth: 1,
    });

    if (batch.docs.length === 0) {
      result.done = true;
      nextId = 0;
      break;
    }

    for (const doc of batch.docs) {
      if (Date.now() - started >= budgetMs) break;

      const id = doc.id;
      nextId = Number(id);

      try {
        const cjPid = String((doc as { cjPid?: string }).cjPid || "");
        if (!cjPid) {
          result.failed++;
          result.errors.push({ id, error: "Product has no CJ pid" });
          continue;
        }

        const detail = await fetchCjProductDetail(token, cjPid);
        const update: Record<string, unknown> = {};

        const name = String(doc.name || "");
        const description = cleanCjDescription(detail.description);
        if (
          description.length >= 20 &&
          description.toLowerCase() !== name.trim().toLowerCase()
        ) {
          update.desc = description;
          result.described++;
        }

        if (productUsesSizes(doc as { name?: string; cat?: unknown })) {
          const sizes = extractSizes(detail.variants);
          if (sizes.length > 0) {
            update.sizes = sizes;
            result.sized++;
          }
        }

        if (!(doc as { cjImage?: string }).cjImage && detail.bigImage) {
          update.cjImage = detail.bigImage;
        }

        if (Object.keys(update).length > 0) {
          await payload.update({
            collection: "products",
            id,
            data: update,
          });
          result.updated++;
        }

        result.processed++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`CJ detail backfill failed for product ${id}:`, message);
        result.failed++;
        if (result.errors.length < 25) {
          result.errors.push({ id, error: message });
        }
      }
    }

    if (result.done) break;

    await writeCursor(payload, { nextId, done: false });

    if (Date.now() - started >= budgetMs) break;
  }

  if (result.done) {
    await writeCursor(payload, {
      nextId: 0,
      done: true,
      completedAt: new Date().toISOString(),
    });
  } else {
    await writeCursor(payload, { nextId, done: false });
  }

  result.nextId = nextId;
  result.elapsedMs = Date.now() - started;
  return result;
}
