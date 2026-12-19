import { getSiteUrl } from "@/lib/siteUrl";

const BASE_URL = getSiteUrl();

export default function robots() {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/api"],
    },
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
