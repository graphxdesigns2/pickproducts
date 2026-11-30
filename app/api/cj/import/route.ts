import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { authorizeCjRequest } from "@/lib/cjAuth";
import {
  importCjKeyword,
  importCjKeywordPage,
  readImportCursor,
} from "@/lib/cjImport";
import { getCjAccessToken } from "@/lib/cjSync";

// A pass writes one product at a time, so it gets the same budget as the
// catalogue sync. The stored cursor resumes on the next call.
export const maxDuration = 60;

const DEFAULT_QUERY = "eyelash";
const DEFAULT_PAGE_SIZE = 100;
const TIME_BUDGET_MS = 45_000;

function requestedQuery(request: Request): string {
  const { searchParams } = new URL(request.url);
  const value = (searchParams.get("q") || searchParams.get("keyword") || "")
    .trim()
    .slice(0, 200);
  return value || DEFAULT_QUERY;
}

function requestedSize(request: Request): number {
  const { searchParams } = new URL(request.url);
  const value = Number(searchParams.get("size"));
  if (!Number.isFinite(value) || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(value), DEFAULT_PAGE_SIZE);
}

function requestedPage(request: Request): number | null {
  const { searchParams } = new URL(request.url);
  const raw = searchParams.get("page");
  if (raw === null) return null;
  const page = Number(raw);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), 1000);
}

function requestedFlag(request: Request, name: string): boolean {
  const { searchParams } = new URL(request.url);
  const flag = searchParams.get(name);
  return flag === "1" || flag === "true";
}

async function runImport(request: Request) {
  const apiKey = process.env.CJ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "CJ_API_KEY environment variable is not set." },
      { status: 500 }
    );
  }

  const query = requestedQuery(request);
  const size = requestedSize(request);
  const page = requestedPage(request);

  try {
    const payload = await getPayload({ config });

    // `?status=1` reports the stored cursor without starting another batch.
    if (requestedFlag(request, "status")) {
      const state = await readImportCursor(payload, query);
      return NextResponse.json({
        success: true,
        query,
        state: state ?? null,
      });
    }

    // `?page=N` imports exactly that search page, for spot checks.
    if (page !== null) {
      const accessToken = await getCjAccessToken(apiKey);
      const result = await importCjKeywordPage(
        payload,
        accessToken,
        query,
        page,
        size
      );

      return NextResponse.json({
        success: true,
        message: `Imported CJ search page ${result.page} for "${query}": ${result.created} new, ${result.updated} updated.`,
        results: result,
      });
    }

    const summary = await importCjKeyword(payload, apiKey, query, {
      size,
      budgetMs: TIME_BUDGET_MS,
      // `?reset=1` forces a pass from page 1 instead of the stored cursor.
      restart: requestedFlag(request, "reset"),
    });

    return NextResponse.json({
      success: true,
      message: summary.skipped
        ? `Already imported all "${query}" results. Pass ?reset=1 to run it again.`
        : summary.done
          ? `Finished importing "${query}": ${summary.created} new, ${summary.updated} updated.`
          : `Imported ${summary.pagesProcessed} page(s) for "${query}"; the next run continues from page ${summary.nextPage}.`,
      results: summary,
    });
  } catch (error: any) {
    console.error("CJ keyword import route error:", error);
    return NextResponse.json(
      { error: error?.message || "Internal Server Error" },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  return runImport(request);
}

export async function POST(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  return runImport(request);
}
