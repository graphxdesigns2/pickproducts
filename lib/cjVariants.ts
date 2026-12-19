import type { Payload } from "payload";
import { fetchCjProductDetail, type CjProductDetail } from "./cjDetails";
import { getCjAccessToken } from "./cjSync";

export type CjVariant = NonNullable<CjProductDetail["variants"]>[number];
export type VariantOption = { size: string };

/** Key prefix in Payload's key/value store for resolved variant options. */
const CACHE_PREFIX = "cj-variants:";
// CJ variants rarely change; a week keeps storefront page views from burning
// through the daily CJ API request budget.
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function clean(value: unknown, max = 200): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * Human-readable, deterministic label for every CJ variant. The same function
 * is used to build the storefront options and to match the option a customer
 * chose back to a CJ variant at fulfillment time.
 *
 * Variants with the same key/name are disambiguated with their SKU or CJ
 * variant id so each selectable option maps to exactly one variant.
 */
export function buildVariantLabels(variants: CjVariant[] | undefined): string[] {
  const list = Array.isArray(variants) ? variants : [];

  const bases = list.map((variant) => {
    return (
      clean(variant?.variantKey) ||
      clean(variant?.variantNameEn, 120) ||
      clean(variant?.variantSku, 80) ||
      clean(variant?.vid || variant?.variantId, 80)
    );
  });

  const counts = new Map<string, number>();
  for (const base of bases) {
    if (!base) continue;
    const key = base.toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const seen = new Set<string>();
  return list.map((variant, index) => {
    const base = bases[index] || `Option ${index + 1}`;
    let label = base;

    if ((counts.get(base.toLowerCase()) || 0) > 1) {
      const discriminator =
        clean(variant?.variantSku, 80) ||
        clean(variant?.vid || variant?.variantId, 80) ||
        String(index + 1);
      label = `${base} (${discriminator})`;
    }

    let unique = label;
    let suffix = 2;
    while (seen.has(unique.toLowerCase())) {
      unique = `${label} #${suffix}`;
      suffix += 1;
    }
    seen.add(unique.toLowerCase());
    return unique;
  });
}

export function normalizeProductSizes(sizes: unknown): VariantOption[] {
  if (!Array.isArray(sizes)) return [];

  const seen = new Set<string>();
  const options: VariantOption[] = [];

  for (const entry of sizes) {
    const raw =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? (entry as { size?: unknown }).size
          : "";
    const size = clean(raw);
    if (!size) continue;
    const key = size.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ size });
  }

  return options;
}

/**
 * Selectable storefront options from a CJ detail response. A product with a
 * single variant needs no selector; products with several variants expose
 * each full variant label (colour + size, colour only, etc.).
 */
export function listCjVariantOptions(
  variants: CjVariant[] | undefined
): VariantOption[] {
  const labels = buildVariantLabels(variants);
  if (labels.length <= 1) return [];
  return labels.map((size) => ({ size }));
}

async function syncProductSizes(
  payload: Payload,
  product: any,
  options: VariantOption[]
): Promise<void> {
  if (!product?.id) return;

  const current = normalizeProductSizes(product.sizes).map((entry) => entry.size);
  const next = options.map((entry) => entry.size);
  const unchanged =
    current.length === next.length &&
    current.every((size, index) => size === next[index]);
  if (unchanged) return;

  try {
    const rows = next.map((size) => ({ size }));
    await payload.update({
      collection: "products" as any,
      id: product.id,
      data: { sizes: rows } as any,
      overrideAccess: true,
    });
    product.sizes = rows;
  } catch (error) {
    // The storefront can still use the live options even if the cache/DB write
    // fails; fulfillment fetches CJ live.
    console.error(
      `Could not update sizes for product ${product.id}:`,
      error
    );
  }
}

/**
 * Resolve the full option list for a product from CJ, cached in Payload's
 * key/value store. On any CJ failure it falls back to the sizes already stored
 * on the product so the product page still renders.
 */
export async function resolveProductVariantOptions(
  payload: Payload,
  product: any,
  { force = false }: { force?: boolean } = {}
): Promise<VariantOption[]> {
  const fallback = normalizeProductSizes(product?.sizes);
  const cjPid = clean(product?.cjPid, 100);
  const apiKey = process.env.CJ_API_KEY?.trim();
  if (!cjPid || !apiKey) return fallback;

  type CachedVariants = { options?: VariantOption[]; fetchedAt?: number };
  const cacheKey = `${CACHE_PREFIX}${cjPid}`;

  let cached: CachedVariants | null = null;
  try {
    cached = (await payload.kv.get<CachedVariants>(cacheKey)) ?? null;
  } catch (error) {
    console.error(`Could not read CJ variant cache for ${cjPid}:`, error);
  }

  if (
    !force &&
    cached &&
    Array.isArray(cached.options) &&
    Date.now() - Number(cached.fetchedAt || 0) < CACHE_TTL_MS
  ) {
    const options = normalizeProductSizes(cached.options);
    if (options.length > 0) {
      await syncProductSizes(payload, product, options);
      return options;
    }
    return fallback;
  }

  try {
    const accessToken = await getCjAccessToken(apiKey);
    const detail = await fetchCjProductDetail(accessToken, cjPid);
    const options = listCjVariantOptions(detail.variants);

    try {
      await payload.kv.set(cacheKey, {
        options,
        fetchedAt: Date.now(),
      });
    } catch (error) {
      console.error(`Could not save CJ variant cache for ${cjPid}:`, error);
    }

    if (options.length > 0) {
      await syncProductSizes(payload, product, options);
      return options;
    }
    return fallback;
  } catch (error) {
    console.error(`Could not resolve CJ variants for ${cjPid}:`, error);
    return fallback;
  }
}
