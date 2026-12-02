import { NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { getPayload } from "payload";
import config from "@payload-config";

function generateRandomPassword() {
  return Math.random().toString(36).slice(-16) + Math.random().toString(36).slice(-16);
}

// TEMPORARY diagnostics: keeps the failing step (and error code) in the URL so a
// failed sign-in is debuggable without Vercel logs. Trim the details once Google
// sign-in is confirmed working.
function describeError(error) {
  // DrizzleQueryError puts the useful part (Postgres code and message) on .cause
  const cause = error?.cause;
  const code = cause?.code ?? error?.code;
  const message = (cause?.message || error?.message || String(error || ""))
    .replace(/\s+/g, " ")
    .trim();
  const parts = [];
  if (code !== undefined && code !== null) parts.push(String(code));
  if (message) parts.push(message);
  return (parts.join(" ") || "unknown").slice(0, 240);
}

function fail(origin, step, error) {
  const url = new URL("/login", origin);
  url.searchParams.set("error", "oauth_failed");
  url.searchParams.set("step", step);
  url.searchParams.set("detail", describeError(error));
  return NextResponse.redirect(url);
}

async function debugReport(origin) {
  const serverClientId = process.env.GOOGLE_CLIENT_ID || "";
  const publicClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";

  const report = {
    redirectUri: `${origin}/api/auth/google/callback`,
    serverClientId,
    publicClientId,
    hasGoogleClientSecret: Boolean(process.env.GOOGLE_CLIENT_SECRET),
    clientIdsMatch: Boolean(serverClientId) && serverClientId === publicClientId,
    nodeEnv: process.env.NODE_ENV || null,
    database: null,
  };

  try {
    const payloadCms = await getPayload({ config });
    const result = await payloadCms.find({
      collection: "customers",
      limit: 1,
      depth: 0,
    });
    report.database = { ok: true, totalDocs: result.totalDocs };
  } catch (error) {
    report.database = { ok: false, error: describeError(error) };
  }

  return NextResponse.json(report);
}

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);

  // GET /api/auth/google/callback?debug=1 reports whether the server-side
  // credentials and the customers table are actually usable in this deployment.
  if (searchParams.get("debug") === "1") {
    return debugReport(origin);
  }

  const googleError = searchParams.get("error");
  if (googleError) {
    return fail(origin, "google", googleError);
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
    return fail(origin, "token_exchange", error);
  }

  if (!tokens?.id_token) {
    return fail(origin, "token_exchange", new Error("Google returned no id_token"));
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
    return fail(origin, "verify_token", error);
  }

  const email = profile?.email;
  if (!email) {
    return fail(origin, "verify_token", new Error("Google account has no email"));
  }

  let payloadCms;
  try {
    payloadCms = await getPayload({ config });
  } catch (error) {
    console.error("Google OAuth: Payload failed to initialise:", error);
    return fail(origin, "payload_init", error);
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
      // Existing customer — reset their password to our known temp value so we can log in
      await payloadCms.update({
        collection: "customers",
        id: existing.docs[0].id,
        data: { password: tempPassword },
      });
    } else {
      // New customer — create with our known temp password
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
    return fail(origin, "customer_lookup", error);
  }

  let loginResult;
  try {
    loginResult = await payloadCms.login({
      collection: "customers",
      data: { email, password: tempPassword },
    });
  } catch (error) {
    console.error("Google OAuth: customer login failed:", error);
    return fail(origin, "login", error);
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
