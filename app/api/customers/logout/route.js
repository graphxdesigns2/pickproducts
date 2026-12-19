import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import {
  clearCustomerCookie,
  getCustomerFromRequest,
  revokeCustomerSession,
} from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Storefront customer logout — only touches the customer cookie/session. */
export async function POST(request) {
  try {
    const payload = await getPayload({ config });
    const user = await getCustomerFromRequest(payload, request);
    if (user) {
      await revokeCustomerSession(payload, user);
    }
  } catch (error) {
    console.error("Customer logout failed:", error);
  }

  const response = NextResponse.json({ message: "Logout successful." });
  clearCustomerCookie(response);
  return response;
}
