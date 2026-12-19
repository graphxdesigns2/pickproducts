import { randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { getPayload } from "payload";
import config from "@payload-config";
import {
  mintCustomerSession,
  readCookie,
  setCustomerCookie,
} from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "pmp_oauth_state";
const OAUTH_STATE_COOKIE_PATH = "/api/auth/google";

function safeEqual(a, b) {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  return (
    aBuffer.length === bBuffer.length && timingSafeEqual(aBuffer, bBuffer)
  );
}

function clearStateCookie(response) {
  response.cookies.set(OAUTH_STATE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: OAUTH_STATE_COOKIE_PATH,
    maxAge: 0,
    expires: new Date(0),
  });
  return response;
}

// A failed sign-in lands on /login with the stage that broke. The full error is
// logged server-side; the URL only carries the stage name so customers never see
// Postgres messages.
function fail(origin, step) {
  const url = new URL("/login", origin);
  url.searchParams.set("error", "oauth_failed");
  url.searchParams.set("step", step);
  return clearStateCookie(NextResponse.redirect(url));
}

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);

  const googleError = searchParams.get("error");
  if (googleError) {
    return fail(origin, "google");
  }

  // Validate the OAuth `state` against the httpOnly cookie set by
  // /api/auth/google/start before doing any token exchange.
  const state = searchParams.get("state") || "";
  const expectedState = readCookie(request, OAUTH_STATE_COOKIE) || "";
  if (!state || !expectedState || !safeEqual(state, expectedState)) {
    return fail(origin, "state");
  }

  const code = searchParams.get("code");
  if (!code) {
    return clearStateCookie(
      NextResponse.redirect(new URL("/login?error=missing_code", origin))
    );
  }

  const redirectUri = `${origin}/api/auth/google/callback`;

  const client = new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );

  let tokens;
  try {
    ({ tokens } = await client.getToken(code));
  } catch (error) {
    console.error("Google OAuth token exchange failed:", error);
    return fail(origin, "token_exchange");
  }

  if (!tokens?.id_token) {
    return fail(origin, "token_exchange");
  }

  let profile;
  try {
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    profile = ticket.getPayload();
  } catch (error) {
    console.error("Google OAuth token verification failed:", error);
    return fail(origin, "verify_token");
  }

  const email =
    typeof profile?.email === "string" ? profile.email.trim() : "";
  if (!email) {
    return fail(origin, "verify_token");
  }
  const emailVerified =
    profile?.email_verified === true || profile?.email_verified === "true";
  if (!emailVerified) {
    return fail(origin, "email_unverified");
  }

  let payloadCms;
  try {
    payloadCms = await getPayload({ config });
  } catch (error) {
    console.error("Google OAuth: Payload failed to initialise:", error);
    return fail(origin, "payload_init");
  }

  let customer;
  try {
    for (const candidate of Array.from(new Set([email, email.toLowerCase()]))) {
      const existing = await payloadCms.find({
        collection: "customers",
        where: { email: { equals: candidate } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      });
      if (existing.docs.length > 0) {
        customer = existing.docs[0];
        break;
      }
    }

    if (!customer) {
      // New customer only: a random unusable password is stored. Existing
      // customers are never updated here, so their password is never reset.
      const tempPassword = randomBytes(32).toString("hex");
      const name = typeof profile.name === "string" ? profile.name : undefined;
      const firstName =
        typeof profile.given_name === "string" ? profile.given_name : undefined;
      const lastName =
        typeof profile.family_name === "string" ? profile.family_name : undefined;
      customer = await payloadCms.create({
        collection: "customers",
        data: {
          email,
          password: tempPassword,
          ...(name ? { name } : {}),
          ...(firstName ? { firstName } : {}),
          ...(lastName ? { lastName } : {}),
        },
        overrideAccess: true,
      });
    }
  } catch (error) {
    console.error("Google OAuth: customer lookup/create failed:", error);
    return fail(origin, "customer_lookup");
  }

  let session;
  try {
    session = await mintCustomerSession(payloadCms, customer);
  } catch (error) {
    console.error("Google OAuth: customer session failed:", error);
    return fail(origin, "login");
  }

  const response = NextResponse.redirect(new URL("/", origin));
  clearStateCookie(response);
  setCustomerCookie(response, session.token);
  return response;
}
