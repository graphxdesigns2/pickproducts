import { NextResponse } from "next/server";
import { authorizeCjRequest } from "@/lib/cjAuth";

export async function GET(request: Request) {
  const auth = await authorizeCjRequest(request);
  if ("response" in auth) return auth.response;

  const apiKey = process.env.CJ_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      { error: "CJ_API_KEY is not configured" },
      { status: 500 }
    );
  }

  try {
    const response = await fetch(
      "https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apiKey,
        }),
      }
    );

    const data = await response.json();

    if (!response.ok || data.code !== 200) {
      return NextResponse.json(
        {
          error: "CJ authentication failed",
          details: data,
        },
        { status: response.status || 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "CJ authentication successful",
        accessTokenExpiryDate: data.data.accessTokenExpiryDate,
      },
      {
        headers: {
          // Never let a credential check be cached by a CDN or browser.
          "Cache-Control": "private, no-store",
        },
      }
    );
  } catch (error) {
    console.error("CJ authentication error:", error);

    return NextResponse.json(
      { error: "Unable to connect to CJ" },
      { status: 500 }
    );
  }
}