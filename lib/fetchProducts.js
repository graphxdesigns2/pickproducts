const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

/**
 * Load every product from the public API, one page at a time.
 *
 * `query` is an optional query string appended to each request, for example
 * "where[trending][equals]=true". `onProgress` is called after each page with
 * the number loaded so far and the total the API reports.
 */
export async function fetchAllProducts({ query = "", onProgress } = {}) {
  const products = [];
  let page = 1;
  let hasNextPage = true;

  while (hasNextPage && page <= MAX_PAGES) {
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      page: String(page),
      depth: "1",
    });

    if (query) {
      for (const [key, value] of new URLSearchParams(query)) {
        params.set(key, value);
      }
    }

    const response = await fetch(`/api/products?${params.toString()}`);
    if (!response.ok) {
      throw new Error(`Failed to load products (HTTP ${response.status})`);
    }

    const data = await response.json();
    products.push(...(data.docs || []));
    hasNextPage = Boolean(data.hasNextPage);
    page += 1;

    if (onProgress) {
      onProgress(products.length, data.totalDocs ?? products.length);
    }
  }

  return products;
}
