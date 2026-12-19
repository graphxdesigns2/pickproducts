import { withPayload } from "@payloadcms/next/withPayload";

/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    // The storefront lives on pickmyproducts.com. The old .store domain (and
    // both www / apex variants) permanently redirects there, keeping the path
    // and query string.
    const oldHosts = ["pickmyproducts.store", "www.pickmyproducts.store"];
    return oldHosts.map((host) => ({
      source: "/:path*",
      has: [{ type: "host", value: host }],
      destination: "https://www.pickmyproducts.com/:path*",
      permanent: true,
    }));
  },
};

export default withPayload(nextConfig);
