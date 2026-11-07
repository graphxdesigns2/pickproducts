import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { authorizeCjRequest } from "@/lib/cjAuth";

export const maxDuration = 60;

/**
 * Remove the fake "was" price the old sync wrote on every product
 * (`was = price × 1.25`). A genuine sale price set by hand will almost never
 * match that exact formula, so it is preserved.
 */
export async function GET(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  try {
    const payload = await getPayload({ config });
    const products = await payload.find({
      collection: "products",
      where: { was: { exists: true } },
      limit: 5000,
      pagination: false,
      depth: 0,
    });

    const fakeIds: Array<string | number> = [];

    for (const doc of products.docs) {
      const price = Number((doc as { price?: number }).price);
      const was = Number((doc as { was?: number }).was);
      if (!Number.isFinite(price) || !Number.isFinite(was)) continue;

      if (Math.abs(was - price * 1.25) <= 0.02) {
        fakeIds.push(doc.id);
      }
    }

    // Payload's local API can update by query, so a few large chunks are much
    // faster than one request per product.
    for (let index = 0; index < fakeIds.length; index += 100) {
      await payload.update({
        collection: "products",
        where: { id: { in: fakeIds.slice(index, index + 100) } },
        data: { was: null },
      });
    }

    return NextResponse.json({
      success: true,
      scanned: products.docs.length,
      cleared: fakeIds.length,
      message:
        fakeIds.length === 0
          ? "No fabricated sale prices found."
          : `Cleared ${fakeIds.length} fabricated sale price(s).`,
    });
  } catch (error) {
    console.error("CJ cleanup route error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Internal Server Error",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  return GET(request);
}
