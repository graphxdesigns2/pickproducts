import { randomUUID } from "node:crypto";
import type { NextResponse } from "next/server";
import type { Payload } from "payload";
import { jwtSign } from "payload";

/**
 * Storefront customers get their own session cookie, separate from Payload's
 * admin `payload-token` cookie.
 *
 * Payload only supports one cookie name for all auth collections, so a
 * storefront login used to overwrite the admin session in the same browser.
 * Customer sessions now live in `pmp-customer-token`: it carries the same kind
 * of Payload-signed JWT (id, collection, email, sid), but only storefront code
 * reads it. Payload's REST API still accepts that token when it is sent as
 * `Authorization: JWT <token>`, which is how server helpers authenticate.
 */
export const CUSTOMER_COOKIE_NAME = "pmp-customer-token";
export const CUSTOMER_TOKEN_TTL_SECONDS = 2 * 60 * 60;

export const CUSTOMER_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: CUSTOMER_TOKEN_TTL_SECONDS,
};

export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie");
  if (!raw) return null;

  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

/** Only expose fields the storefront needs — never password hashes or sessions. */
export function publicCustomer(user: any) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email ?? null,
    name: user.name ?? null,
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    phone: user.phone ?? null,
    address: user.address ?? null,
    emailOptIn: user.emailOptIn ?? null,
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
  };
}

export function setCustomerCookie(response: NextResponse, token: string) {
  response.cookies.set(CUSTOMER_COOKIE_NAME, token, CUSTOMER_COOKIE_OPTIONS);
}

export function clearCustomerCookie(response: NextResponse) {
  response.cookies.set(CUSTOMER_COOKIE_NAME, "", {
    ...CUSTOMER_COOKIE_OPTIONS,
    maxAge: 0,
    expires: new Date(0),
  });
}

/** Resolve the signed-in storefront customer from a raw JWT token. */
export async function getCustomerFromToken(
  payload: Payload,
  token: string
): Promise<any | null> {
  if (!token) return null;
  try {
    const result: any = await payload.auth({
      // Only the Authorization header is passed so an admin `payload-token`
      // cookie on the same request can never leak into customer auth.
      headers: new Headers({ Authorization: `JWT ${token}` }),
    });
    const user = result?.user;
    if (user && user.collection === "customers") return user;
    return null;
  } catch {
    return null;
  }
}

/** Resolve the signed-in storefront customer from the custom cookie. */
export async function getCustomerFromRequest(
  payload: Payload,
  request: Request
): Promise<any | null> {
  const token = readCookie(request, CUSTOMER_COOKIE_NAME);
  if (!token) return null;
  return getCustomerFromToken(payload, token);
}

function normalizeSessions(
  sessions: unknown,
  now: Date
): Array<{ id: string; createdAt: string; expiresAt: string }> {
  if (!Array.isArray(sessions)) return [];
  return sessions
    .filter((session: any) => {
      const expires = new Date(session?.expiresAt).getTime();
      return Boolean(session?.id) && Number.isFinite(expires) && expires > now.getTime();
    })
    .map((session: any) => ({
      id: String(session.id),
      createdAt: new Date(session.createdAt).toISOString(),
      expiresAt: new Date(session.expiresAt).toISOString(),
    }));
}

async function saveSessions(
  payload: Payload,
  userId: string | number,
  sessions: Array<{ id: string; createdAt: string; expiresAt: string }>
) {
  // `sessions` is a hidden Payload auth field with update access disabled, so
  // the local API call uses overrideAccess: true.
  await payload.update({
    collection: "customers" as any,
    id: userId as any,
    data: { sessions } as any,
    overrideAccess: true,
  });
}

/**
 * Create a fresh customer session and sign a JWT with the same shape Payload's
 * JWT strategy expects (id + collection + email + sid). The session id is
 * stored in the customer's `sessions` array so logout and expiry work exactly
 * like Payload's built-in sessions.
 */
export async function mintCustomerSession(
  payload: Payload,
  user: any
): Promise<{ token: string; sid: string; exp: number }> {
  const full: any = await payload.findByID({
    collection: "customers" as any,
    id: user.id as any,
    depth: 0,
    overrideAccess: true,
  });

  const now = new Date();
  const expiresAt = new Date(now.getTime() + CUSTOMER_TOKEN_TTL_SECONDS * 1000);
  const sid = randomUUID();
  const sessions = [
    ...normalizeSessions(full?.sessions, now),
    {
      id: sid,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    },
  ];

  await saveSessions(payload, user.id, sessions);

  const secret = (payload as any).secret || process.env.PAYLOAD_SECRET;
  const { token, exp } = await jwtSign({
    fieldsToSign: {
      id: user.id,
      collection: "customers",
      email: full?.email ?? user.email,
      sid,
    },
    secret,
    tokenExpiration: CUSTOMER_TOKEN_TTL_SECONDS,
  });

  return { token, sid, exp };
}

/** Remove the current customer session from the customer record. */
export async function revokeCustomerSession(
  payload: Payload,
  user: any
): Promise<void> {
  if (!user?.id) return;
  const sid = user._sid || user.sid;
  try {
    const full: any = await payload.findByID({
      collection: "customers" as any,
      id: user.id as any,
      depth: 0,
      overrideAccess: true,
    });
    const existing = Array.isArray(full?.sessions) ? full.sessions : [];
    const sessions = existing
      .filter((session: any) => session.id !== sid)
      .map((session: any) => ({
        id: String(session.id),
        createdAt: new Date(session.createdAt).toISOString(),
        expiresAt: new Date(session.expiresAt).toISOString(),
      }));
    await saveSessions(payload, user.id, sessions);
  } catch (error) {
    console.error("Could not revoke customer session:", error);
  }
}

function readJwtPayload(token: string): any | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Check a customer's current password without leaving an extra session behind.
 * Payload's local login always creates a session, so the one created for the
 * check is removed again straight away.
 */
export async function verifyCustomerPassword(
  payload: Payload,
  user: any,
  password: string
): Promise<boolean> {
  if (!user?.email || typeof password !== "string" || !password) return false;
  try {
    const result: any = await payload.login({
      collection: "customers" as any,
      data: { email: user.email, password } as any,
      overrideAccess: true,
    });
    const token = result?.token;
    if (!token) return false;

    const sid = readJwtPayload(token)?.sid;
    if (sid) {
      const full: any = await payload.findByID({
        collection: "customers" as any,
        id: user.id as any,
        depth: 0,
        overrideAccess: true,
      });
      const existing = Array.isArray(full?.sessions) ? full.sessions : [];
      const sessions = existing
        .filter((session: any) => session.id !== sid)
        .map((session: any) => ({
          id: String(session.id),
          createdAt: new Date(session.createdAt).toISOString(),
          expiresAt: new Date(session.expiresAt).toISOString(),
        }));
      await saveSessions(payload, user.id, sessions);
    }
    return true;
  } catch {
    return false;
  }
}
