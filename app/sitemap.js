import { getPayload } from "payload";
import config from "@payload-config";

const BASE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || "https://www.pickmyproducts.store";

// The catalogue lives in Postgres, so build the sitemap at request time rather
// than trying to reach the database during `next build`.
export const dynamic = "force-dynamic";

export default async function sitemap() {
  const now = new Date();
  const entries = [
    {
      url: BASE_URL,
      lastModified: now,
      changeFrequency: "daily",
      priority: 1,
    },
    {
      url: `${BASE_URL}/products`,
      lastModified: now,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/privacy`,
      lastModified: now,
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/terms`,
      lastModified: now,
      changeFrequency: "yearly",
      priority: 0.3,
    },
  ];

  try {
    const payload = await getPayload({ config });
    let page = 1;
    let hasNextPage = true;

    while (hasNextPage && page <= 20) {
      const result = await payload.find({
        collection: "products",
        limit: 1000,
        page,
        depth: 0,
        select: { id: true, updatedAt: true },
      });

      for (const doc of result.docs) {
        entries.push({
          url: `${BASE_URL}/products/${doc.id}`,
          lastModified: doc.updatedAt ? new Date(doc.updatedAt) : now,
          changeFrequency: "weekly",
          priority: 0.7,
        });
      }

      hasNextPage = Boolean(result.hasNextPage);
      page += 1;
    }
  } catch (error) {
    // A database hiccup should not take down robots/sitemap discovery; the
    // static storefront URLs above are still useful on their own.
    console.error("Could not build product sitemap entries:", error);
  }

  return entries;
}
