import { NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { getPayload } from "payload";
import config from "@payload-config";

function generateRandomPassword() {
  return Math.random().toString(36).slice(-16) + Math.random().toString(36).slice(-16);
}

// A failed sign-in lands on /login with the stage that broke. The full error is
// logged server-side; the URL only carries the stage name so customers never see
// Postgres messages.
function fail(origin, step) {
  const url = new URL("/login", origin);
  url.searchParams.set("error", "oauth_failed");
  url.searchParams.set("step", step);
  return NextResponse.redirect(url);
}

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);

  const googleError = searchParams.get("error");
  if (googleError) {
    return fail(origin, "google");
  }

  const code = searchParams.get("code");
  if (!code) {
    return NextResponse.redirect(new URL("/login?error=missing_code", origin));
  }

  // Dynamically derive redirectUri from the incoming request origin (.com vs .store)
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

  const email = profile?.email;
  if (!email) {
    return fail(origin, "verify_token");
  }

  let payloadCms;
  try {
    payloadCms = await getPayload({ config });
  } catch (error) {
    console.error("Google OAuth: Payload failed to initialise:", error);
    return fail(origin, "payload_init");
  }

  const tempPassword = generateRandomPassword();

  try {
    const existing = await payloadCms.find({
      collection: "customers",
      where: { email: { equals: email } },
      limit: 1,
      depth: 0,
    });

    if (existing.docs.length > 0) {
      // Existing customer - reset their password to our known temp value so we can log in
      await payloadCms.update({
        collection: "customers",
        id: existing.docs[0].id,
        data: { password: tempPassword },
      });
    } else {
      // New customer - create with our known temp password
      await payloadCms.create({
        collection: "customers",
        data: {
          email,
          password: tempPassword,
          ...(profile.name ? { name: profile.name } : {}),
        },
      });
    }
  } catch (error) {
    console.error("Google OAuth: customer lookup/create failed:", error);
    return fail(origin, "customer_lookup");
  }

  let loginResult;
  try {
    loginResult = await payloadCms.login({
      collection: "customers",
      data: { email, password: tempPassword },
    });
  } catch (error) {
    console.error("Google OAuth: customer login failed:", error);
    return fail(origin, "login");
  }

  const response = NextResponse.redirect(new URL("/", origin));
  if (loginResult?.token) {
    response.cookies.set("payload-token", loginResult.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });
  }
  return response;
}
