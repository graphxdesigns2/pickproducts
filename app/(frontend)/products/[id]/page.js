import { cache } from "react";
import { notFound } from "next/navigation";
import { getPayload } from "payload";
import config from "@payload-config";
import ProductDetailClient from "@/components/ProductDetailClient";
import Footer from "@/components/Footer";
import { getSiteUrl } from "@/lib/siteUrl";
import { resolveProductVariantOptions } from "@/lib/cjVariants";

// Product data changes whenever the catalogue sync runs, and the local Payload
// API is not a Next.js fetch, so render this page on demand instead of trying
// to prerender thousands of products at build time.
export const dynamic = "force-dynamic";

const BASE_URL = getSiteUrl();

function toPublicProduct(doc) {
  const imageUrl =
    (doc.image && typeof doc.image === "object" && doc.image.url) ||
    doc.cjImage ||
    "";

  const cat =
    doc.cat && typeof doc.cat === "object"
      ? { id: doc.cat.id, name: doc.cat.name }
      : null;

  return {
    id: doc.id,
    name: String(doc.name || "Product"),
    price: typeof doc.price === "number" ? doc.price : 0,
    was: typeof doc.was === "number" ? doc.was : null,
    desc: typeof doc.desc === "string" ? doc.desc : "",
    cat,
    imageUrl,
    sizes: Array.isArray(doc.sizes)
      ? doc.sizes
          .map((entry) => ({ size: entry?.size }))
          .filter((entry) => Boolean(entry.size))
      : [],
  };
}

const getProduct = cache(async (id) => {
  try {
    const payload = await getPayload({ config });
    const doc = await payload.findByID({
      collection: "products",
      id,
      depth: 1,
      overrideAccess: true,
    });
    if (!doc) return null;

    const product = toPublicProduct(doc);
    const options = await resolveProductVariantOptions(payload, doc);
    if (options.length > 0) {
      product.sizes = options;
    }
    return product;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 404
    ) {
      return null;
    }
    console.error("Failed to load product page:", error);
    return null;
  }
});

function metaDescription(product) {
  if (product.desc && product.desc.length > 20) {
    return product.desc.replace(/\s+/g, " ").slice(0, 160).trim();
  }
  return `Shop ${product.name} at PickMyProducts${
    product.cat?.name ? ` in ${product.cat.name}` : ""
  }. Secure checkout and worldwide shipping.`;
}

export async function generateMetadata({ params }) {
  const { id } = await params;
  const product = await getProduct(id);

  if (!product) {
    return {
      title: "Product not found | PickMyProducts",
      robots: { index: false, follow: false },
    };
  }

  const description = metaDescription(product);
  const images = product.imageUrl ? [{ url: product.imageUrl }] : undefined;

  return {
    title: `${product.name} | PickMyProducts`,
    description,
    alternates: { canonical: `/products/${product.id}` },
    openGraph: {
      title: product.name,
      description,
      type: "website",
      url: `/products/${product.id}`,
      images,
    },
    twitter: {
      card: "summary_large_image",
      title: product.name,
      description,
      images: product.imageUrl ? [product.imageUrl] : undefined,
    },
  };
}

export default async function ProductPage({ params }) {
  const { id } = await params;
  const product = await getProduct(id);

  if (!product) notFound();

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: metaDescription(product),
    image: product.imageUrl ? [product.imageUrl] : undefined,
    category: product.cat?.name,
    offers: {
      "@type": "Offer",
      price: product.price.toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: `${BASE_URL}/products/${product.id}`,
    },
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <ProductDetailClient product={product} />
      <Footer />
    </>
  );
}
