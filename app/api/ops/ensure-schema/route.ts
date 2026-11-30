import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { pushDevSchema } from "@payloadcms/drizzle";

// Drizzle needs to diff the whole schema and issue DDL, so give it room.
export const maxDuration = 60;

/**
 * One-shot schema push for production.
 *
 * Payload only pushes schema changes when NODE_ENV is not `production`
 * (@payloadcms/db-postgres/dist/connect.js), so a newly added collection has no
 * tables on Vercel until a migration or a manual push runs. This endpoint runs
 * Payload's own push against the live database, which is how the `orders`
 * tables get created.
 *
 * Admin-only and idempotent: Payload skips it when nothing changed. It only
 * prompts (and aborts) if drizzle detects possible data loss, so it will not
 * drop columns behind your back.
 *
 * Delete this route once the migration story is in place.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config });

  const { user } = await payload.auth({ headers: request.headers });
  if (!user || user.collection !== "users") {
    return NextResponse.json(
      { error: "Admin authentication required." },
      { status: 401 }
    );
  }

  try {
    await pushDevSchema(payload.db as never);
    return NextResponse.json({
      success: true,
      message: "Schema is up to date.",
    });
  } catch (error: any) {
    payload.logger.error(`Schema push failed: ${error?.message || error}`);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Schema push failed. Check the server logs.",
      },
      { status: 500 }
    );
  }
}
