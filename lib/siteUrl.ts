/**
 * Canonical public site URL for canonicals, sitemap, robots and emails.
 *
 * The storefront lives on https://www.pickmyproducts.com. If an old deployment
 * still has NEXT_PUBLIC_SITE_URL pointing at pickmyproducts.store (the retired
 * domain), map it to .com so metadata never advertises the redirecting host.
 */
export const DEFAULT_SITE_URL = "https://www.pickmyproducts.com";

const OLD_HOST = /(^|\.)pickmyproducts\.store$/i;

export function getSiteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return DEFAULT_SITE_URL;

  try {
    const url = new URL(raw);
    if (OLD_HOST.test(url.hostname)) {
      return DEFAULT_SITE_URL;
    }
    const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
    return `${url.origin}${path}`;
  } catch {
    return DEFAULT_SITE_URL;
  }
}
