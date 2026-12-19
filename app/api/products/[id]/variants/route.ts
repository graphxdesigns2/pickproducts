import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { resolveProductVariantOptions } from "@/lib/cjVariants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public variant options for a product. Returns the full CJ variant labels
 * (resolved live and cached in Payload's key/value store) so the quick-add
 * modal can show multi-option products before the customer picks one.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const payload = await getPayload({ config });
    let doc: any = null;
    try {
      doc = await payload.findByID({
        collection: "products" as any,
        id,
        depth: 0,
        overrideAccess: true,
      });
    } catch {
      doc = null;
    }

    if (!doc) {
      return NextResponse.json(
        { error: "Product not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const options = await resolveProductVariantOptions(payload, doc);

    return NextResponse.json(
      { options },
      {
        headers: {
          "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (error) {
    console.error(`Could not load variants for product ${id}:`, error);
    return NextResponse.json(
      { error: "Could not load product options." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
