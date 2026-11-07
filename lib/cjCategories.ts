import type { Payload } from "payload";

/** Payload category name -> category id. Keys are lower-cased names. */
export type CategoryCache = Map<string, number>;

/**
 * The storefront categories products are grouped into. Existing categories
 * keep their ids; the ones that are missing are created on the first sync.
 */
export const STOREFRONT_CATEGORIES = [
  "Clothing",
  "Electronic",
  "Toys & Games",
  "Pet Supplies",
  "Automotive",
  "Baby",
  "Tools & Home Improvement",
  "Furniture",
  "Home & Garden",
  "Beauty & Health",
  "Jewelry & Accessories",
  "Shoes",
  "Bags & Luggage",
  "Sports & Outdoors",
  "Other",
] as const;

export type StorefrontCategory = (typeof STOREFRONT_CATEGORIES)[number];

type Rule = { name: StorefrontCategory; pattern: RegExp };

/**
 * Rules are tried in order against CJ's category names (first level first,
 * then second/third). CJ's taxonomy does not line up one-to-one with the
 * store's, so this folds it into the storefront categories above. The first
 * match wins, which is why the more specific buckets come before the broad
 * ones (e.g. Tools before Home & Garden).
 */
const CATEGORY_RULES: Rule[] = [
  {
    name: "Shoes",
    pattern: /\bshoes?\b|\bboots?\b|\bsandals?\b|\bslippers?\b|\bsneakers?\b|\bheels?\b/i,
  },
  {
    name: "Bags & Luggage",
    pattern: /\bbags?\b|luggage|backpack|handbag|\bpurse\b|wallet|suitcase/i,
  },
  {
    name: "Jewelry & Accessories",
    pattern: /jewel|jewellery|\bwatches?\b|\brings?\b|necklace|bracelet|earring|ear\s*(?:stud|clip|cuff)|\bbrooch/i,
  },
  {
    name: "Beauty & Health",
    pattern: /beauty|cosmetic|makeup|make-up|skin\s*care|skincare|\bhair\b|\bnails?\b|manicure|pedicure|eyebrow|lip\s*(?:stick|gloss|lacquer)|antibacterial|throat|health|personal\s*care|massage|fragrance|perfume|\bcomb\b/i,
  },
  {
    name: "Baby",
    pattern: /\bbaby\b|\binfant\b|toddler|maternity|mother\s*&\s*kids/i,
  },
  {
    name: "Toys & Games",
    pattern: /\btoys?\b|hobby|\bgames?\b|puzzle|collectible|\bdolls?\b|lego/i,
  },
  {
    name: "Pet Supplies",
    pattern: /\bpets?\b|\bdogs?\b|\bcats?\b|animal\s*suppl/i,
  },
  {
    name: "Automotive",
    pattern: /automotive|automobile|\bcars?\b|vehicle|motorcycle|headlight|steering|off-?road|\btruck\b|exhaust|adblue/i,
  },
  {
    name: "Electronic",
    pattern: /electronic|computer|\boffice\b|phone|cell\s*phone|audio|speaker|camera|bluetooth|\busb\b|charger|\bsmart\b|gadget|tablet|laptop|headphone|earphone/i,
  },
  {
    name: "Tools & Home Improvement",
    pattern: /\btools?\b|hardware|home\s*improvement|industrial|measurement/i,
  },
  {
    name: "Furniture",
    pattern: /furniture|sofa|\bchairs?\b|\btables?\b|\bbed\b|mattress|cabinet|\bshel(f|ves)\b|\bstools?\b/i,
  },
  {
    name: "Home & Garden",
    pattern: /\bhome\b|garden|kitchen|dining|household|decor|lighting|\bbath\b|bedding|cookware|storage|appliance|ornament|flower|plant|vase|\bbowls?\b|\bdishes\b|dish\b|\btrays?\b|\bpots?\b|knife|coffee/i,
  },
  {
    name: "Clothing",
    pattern: /cloth|apparel|underwear|lingerie|sleepwear|swimwear|swimsuit|hoodie|sweatshirt|sweatpants|cardigan|sweater|pullover|knit|pajama|bathrobe|\brobes?\b|beret|\btops?\b|blouse|\bbra\b|panty|legging|jumpsuit|romper|\bvest\b|sleeve|\bshirts?\b|dress|\bpants?\b|trousers?|\bjeans?\b|denim|\bskirts?\b|\bjackets?\b|\bcoats?\b|\bsuits?\b|socks?|scarf|gloves?|\bhats?\b|\bcaps?\b/i,
  },
  {
    name: "Sports & Outdoors",
    pattern: /sport|outdoor|fitness|\bgym\b|yoga|camping|hiking|\bfish\b|fishing|bait|cycling|\bbikes?\b/i,
  },
];

function firstMatch(value: string): StorefrontCategory | null {
  const text = value.trim();
  if (!text) return null;

  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) return rule.name;
  }
  return null;
}

/** Join the CJ category levels into a readable path, e.g. "Women's Clothing > Tops". */
export function cjCategoryPath(item: any): string {
  return [item?.oneCategoryName, item?.twoCategoryName, item?.threeCategoryName]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(" > ");
}

/**
 * Pick a storefront category for a CJ product. Prefers CJ's own category
 * levels; falls back to keywords in the product title when CJ returns no
 * category information.
 */
export function resolveCategoryName(item: any): StorefrontCategory {
  for (const level of [
    item?.oneCategoryName,
    item?.twoCategoryName,
    item?.threeCategoryName,
  ]) {
    if (typeof level !== "string") continue;
    const match = firstMatch(level);
    if (match) return match;
  }

  const title =
    item?.nameEn || item?.productNameEn || item?.productName || item?.name || "";
  return firstMatch(String(title)) || "Other";
}

/**
 * Make sure every storefront category exists in Payload, then return a lookup
 * map. Payload's local API bypasses access control, so this also works from the
 * cron run.
 */
export async function ensureCategoryCache(
  payload: Payload
): Promise<CategoryCache> {
  const cache: CategoryCache = new Map();

  const existing = await payload.find({
    collection: "categories",
    limit: 500,
    pagination: false,
    depth: 0,
  });

  for (const doc of existing.docs) {
    cache.set(String(doc.name).toLowerCase(), Number(doc.id));
  }

  for (const name of STOREFRONT_CATEGORIES) {
    if (cache.has(name.toLowerCase())) continue;

    try {
      const created = await payload.create({
        collection: "categories",
        data: { name },
      });
      cache.set(name.toLowerCase(), Number(created.id));
    } catch (error) {
      // A concurrent request may have created it first; re-read that one.
      console.error(`Could not create category "${name}":`, error);
      const fallback = await payload.find({
        collection: "categories",
        where: { name: { equals: name } },
        limit: 1,
        depth: 0,
      });
      if (fallback.docs[0]) {
        cache.set(name.toLowerCase(), Number(fallback.docs[0].id));
      }
    }
  }

  return cache;
}
