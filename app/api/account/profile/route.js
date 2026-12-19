import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import {
  getCustomerFromRequest,
  publicCustomer,
  verifyCustomerPassword,
} from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEXT_FIELDS = {
  firstName: 100,
  lastName: 100,
  phone: 60,
  address: 1000,
};

/**
 * Update the signed-in storefront customer's own profile.
 *
 * Replaces the old client-side PATCH to Payload's `/api/customers/:id`, which
 * relied on the shared `payload-token` cookie and accepted any field the
 * browser sent. Only the whitelisted profile fields and an explicit
 * current-password-verified password change are written here.
 */
export async function PATCH(request) {
  const payload = await getPayload({ config });
  const user = await getCustomerFromRequest(payload, request);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let body = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400 }
    );
  }

  const data = {};
  for (const [field, max] of Object.entries(TEXT_FIELDS)) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      const value =
        typeof body[field] === "string"
          ? body[field].trim().slice(0, max)
          : "";
      data[field] = value || null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, "emailOptIn")) {
    data.emailOptIn = Boolean(body.emailOptIn);
  }

  const newPassword =
    typeof body.newPassword === "string"
      ? body.newPassword
      : typeof body.password === "string"
      ? body.password
      : undefined;

  if (newPassword !== undefined) {
    if (newPassword.length < 8) {
      return NextResponse.json(
        { error: "New password must be at least 8 characters." },
        { status: 400 }
      );
    }
    const currentPassword =
      typeof body.currentPassword === "string" ? body.currentPassword : "";
    if (!currentPassword) {
      return NextResponse.json(
        { error: "Current password is required." },
        { status: 400 }
      );
    }
    const valid = await verifyCustomerPassword(payload, user, currentPassword);
    if (!valid) {
      return NextResponse.json(
        { error: "Current password is incorrect." },
        { status: 400 }
      );
    }
    data.password = newPassword;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ user: publicCustomer(user) });
  }

  try {
    const updated = await payload.update({
      collection: "customers",
      id: user.id,
      data,
      overrideAccess: true,
    });
    return NextResponse.json({ user: publicCustomer(updated) });
  } catch (error) {
    console.error("Account profile update failed:", error);
    return NextResponse.json(
      { error: "Could not update account details." },
      { status: 500 }
    );
  }
}
