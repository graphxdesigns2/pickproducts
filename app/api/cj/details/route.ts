import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { authorizeCjRequest } from "@/lib/cjAuth";
import { backfillCjDetails, DETAILS_CURSOR_KEY } from "@/lib/cjDetails";
import { getCjAccessToken } from "@/lib/cjSync";

// Each run fetches CJ product details one by one, so it gets the same budget
// as the catalogue sync. The stored cursor resumes on the next call.
export const maxDuration = 60;

const TIME_BUDGET_MS = 45_000;
const DEFAULT_LIMIT = 40;

function requestedLimit(request: Request): number {
  const { searchParams } = new URL(request.url);
  const value = Number(searchParams.get("limit"));
  if (!Number.isFinite(value) || value < 1) return DEFAULT_LIMIT;
  return Math.min(Math.floor(value), 200);
}

function requestedRestart(request: Request): boolean {
  const { searchParams } = new URL(request.url);
  const flag = searchParams.get("restart");
  return flag === "1" || flag === "true";
}

async function runDetails(request: Request) {
  const apiKey = process.env.CJ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "CJ_API_KEY environment variable is not set." },
      { status: 500 }
    );
  }

  try {
    const payload = await getPayload({ config });
    const accessToken = await getCjAccessToken(apiKey);
    const summary = await backfillCjDetails(payload, accessToken, {
      limit: requestedLimit(request),
      budgetMs: TIME_BUDGET_MS,
      restart: requestedRestart(request),
    });

    return NextResponse.json({
      success: true,
      message: summary.skipped
        ? "Detail backfill is already complete. Pass ?restart=1 to run it again."
        : summary.done
          ? `Detail backfill finished: ${summary.described} descriptions and ${summary.sized} size lists imported.`
          : `Processed ${summary.processed} product(s); the next run continues from product ${summary.nextId}.`,
      results: summary,
    });
  } catch (error) {
    console.error("CJ detail backfill route error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Internal Server Error",
      },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  // `?status=1` reports the stored cursor without starting another batch.
  if (new URL(request.url).searchParams.get("status") === "1") {
    const payload = await getPayload({ config });
    const state = await payload.kv.get(DETAILS_CURSOR_KEY).catch(() => null);
    return NextResponse.json({ success: true, state: state ?? null });
  }

  return runDetails(request);
}

export async function POST(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  return runDetails(request);
}
