import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { publicCustomer, setCustomerCookie } from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Storefront customer login.
 *
 * Overrides Payload's `/api/customers/login` so the session token is written to
 * `pmp-customer-token` instead of Payload's shared `payload-token` cookie. That
 * keeps a storefront login from replacing the admin session in the same browser.
 */
export async function POST(request) {
  let body = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { errors: [{ message: "Invalid request body." }] },
      { status: 400 }
    );
  }

  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json(
      { errors: [{ message: "Email and password are required." }] },
      { status: 400 }
    );
  }

  try {
    const payload = await getPayload({ config });
    const result = await payload.login({
      collection: "customers",
      data: { email, password },
      overrideAccess: true,
    });

    if (!result?.token || !result?.user) {
      return NextResponse.json(
        { errors: [{ message: "Invalid email or password." }] },
        { status: 401 }
      );
    }

    const response = NextResponse.json({
      user: publicCustomer(result.user),
      exp: result.exp ?? null,
      message: "Logged in successfully.",
    });
    setCustomerCookie(response, result.token);
    return response;
  } catch {
    return NextResponse.json(
      { errors: [{ message: "Invalid email or password." }] },
      { status: 401 }
    );
  }
}
