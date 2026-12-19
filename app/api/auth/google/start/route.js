import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OAUTH_STATE_COOKIE = "pmp_oauth_state";
export const OAUTH_STATE_COOKIE_PATH = "/api/auth/google";

/**
 * Start Google sign-in: create a random `state` value, keep it in an httpOnly
 * cookie bound to this browser, and send it to Google. The callback checks the
 * returned `state` against this cookie to block login CSRF.
 */
export function GET(request) {
  const origin = new URL(request.url).origin;
  const clientId =
    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;

  if (!clientId) {
    const url = new URL("/login", origin);
    url.searchParams.set("error", "oauth_failed");
    url.searchParams.set("step", "config");
    return NextResponse.redirect(url);
  }

  const state = randomBytes(32).toString("hex");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    prompt: "select_account",
    state,
  });

  const response = NextResponse.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
  );
  response.cookies.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: OAUTH_STATE_COOKIE_PATH,
    maxAge: 10 * 60,
  });
  return response;
}
