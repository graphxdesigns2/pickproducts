import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";

type AuthorizationResult =
  | { via: "admin" | "cron" }
  | { response: NextResponse };

type AdminCheck = "admin" | "unauthenticated" | "error";

function safeEqual(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);

  return (
    aBuffer.length === bBuffer.length && timingSafeEqual(aBuffer, bBuffer)
  );
}

/**
 * Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is
 * configured on the project. Without that env var, cron requests are rejected.
 */
function hasValidCronSecret(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const header = request.headers.get("authorization");
  if (!header) return false;

  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  return safeEqual(match[1].trim(), secret);
}

/**
 * Block cookie-authenticated requests triggered by another site. Normal
 * requests from the admin UI are same-origin; CLI requests have no
 * Origin/Sec-Fetch-Site header and are left to the auth check.
 */
function isCrossSiteRequest(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return true;

  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    return new URL(origin).origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

async function checkAdmin(request: Request): Promise<AdminCheck> {
  try {
    const payload = await getPayload({ config });
    const { user } = await payload.auth({ headers: request.headers });

    const collection = (user as { collection?: string } | null)?.collection;
    return collection === "users" ? "admin" : "unauthenticated";
  } catch (error) {
    console.error("CJ admin auth check failed:", error);
    return "error";
  }
}

/**
 * Authorize an admin-only ops route: admin users (logged into /admin) are
 * allowed, cross-site cookie requests are rejected, and customer sessions are
 * never allowed. Cron requests are not accepted here; use
 * `authorizeCjRequest` with `allowCron` for cron-capable routes.
 */
export async function authorizeAdminRequest(
  request: Request
): Promise<AuthorizationResult> {
  if (isCrossSiteRequest(request)) {
    return {
      response: NextResponse.json(
        { error: "Cross-site requests are not allowed." },
        { status: 403 }
      ),
    };
  }

  const admin = await checkAdmin(request);

  if (admin === "admin") return { via: "admin" };
  if (admin === "error") {
    return {
      response: NextResponse.json(
        { error: "Unable to verify admin session." },
        { status: 503 }
      ),
    };
  }

  return {
    response: NextResponse.json(
      { error: "Admin authentication required." },
      { status: 401 }
    ),
  };
}

/**
 * Authorize a CJ admin route.
 *
 * - Admin users (logged into /admin) are allowed.
 * - Cron requests are allowed only when `allowCron` is true and they present
 *   the CRON_SECRET bearer token.
 * - Customer sessions are never allowed.
 */
export async function authorizeCjRequest(
  request: Request,
  { allowCron = false }: { allowCron?: boolean } = {}
): Promise<AuthorizationResult> {
  if (allowCron && hasValidCronSecret(request)) {
    return { via: "cron" };
  }

  return authorizeAdminRequest(request);
}
