import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { getCustomerFromRequest, publicCustomer } from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current storefront customer, read from the `pmp-customer-token` cookie. */
export async function GET(request) {
  try {
    const payload = await getPayload({ config });
    const user = await getCustomerFromRequest(payload, request);
    return NextResponse.json(
      { user: user ? publicCustomer(user) : null },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Customer me failed:", error);
    return NextResponse.json({ user: null }, { status: 200 });
  }
}
