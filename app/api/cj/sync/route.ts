import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { authorizeCjRequest } from "@/lib/cjAuth";
import { getCjAccessToken, syncCjAllPages, syncCjPage } from "@/lib/cjSync";

// Give a full pass as much time as the hosting plan allows. Remaining pages are
// picked up by the next cron run thanks to the stored cursor.
export const maxDuration = 60;

const DEFAULT_PAGE_SIZE = 100;
const TIME_BUDGET_MS = 45_000;

function parseSize(value: string | null): number {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(size), DEFAULT_PAGE_SIZE);
}

function requestedAll(request: Request): boolean {
  const { searchParams } = new URL(request.url);
  const flag = searchParams.get("all");
  return flag === "1" || flag === "true";
}

function requestedPage(request: Request): number {
  const { searchParams } = new URL(request.url);
  const page = Number(searchParams.get("page"));
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
}

function requestedSize(request: Request): number {
  const { searchParams } = new URL(request.url);
  return parseSize(searchParams.get("size"));
}

function requestedReset(request: Request): boolean {
  const { searchParams } = new URL(request.url);
  const flag = searchParams.get("reset");
  return flag === "1" || flag === "true";
}

async function runSync(request: Request, { allByDefault = false } = {}) {
  const apiKey = process.env.CJ_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      { error: "CJ_API_KEY environment variable is not set." },
      { status: 500 }
    );
  }

  const size = requestedSize(request);

  try {
    const payload = await getPayload({ config });

    if (allByDefault || requestedAll(request)) {
      const summary = await syncCjAllPages(payload, apiKey, {
        size,
        budgetMs: TIME_BUDGET_MS,
        // `?reset=1` forces a pass from page 1 instead of the stored cursor.
        startPage: requestedReset(request) ? 1 : undefined,
      });

      return NextResponse.json({
        success: true,
        message: summary.done
          ? "Full CJ catalogue synced."
          : `Synced ${summary.pagesProcessed} page(s); the next run continues from page ${summary.nextPage}.`,
        results: summary,
      });
    }

    const page = requestedPage(request);
    const accessToken = await getCjAccessToken(apiKey);
    const result = await syncCjPage(payload, accessToken, page, size);

    return NextResponse.json({
      success: true,
      message: `Processed CJ product sync (Page ${page})`,
      results: result,
    });
  } catch (error: any) {
    console.error("CJ Sync Route Error:", error);
    return NextResponse.json(
      { error: error?.message || "Internal Server Error" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  return runSync(request);
}

export async function GET(request: Request) {
  // Vercel Cron authenticates with CRON_SECRET and walks the whole catalogue.
  // A logged-in admin can do the same with ?all=1, or sync one page with ?page=N.
  const auth = await authorizeCjRequest(request, { allowCron: true });
  if ("response" in auth) return auth.response;

  return runSync(request, { allByDefault: auth.via === "cron" });
}
