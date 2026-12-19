import { NextResponse } from "next/server";
import { getPayload, type Payload } from "payload";
import config from "@payload-config";
import { authorizeAdminRequest } from "@/lib/cjAuth";
import { getAccessToken, PAYPAL_API } from "@/lib/paypal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin-only full PayPal refund for a paid order.
 *
 *   GET /api/ops/refund-order?orderNumber=PMP-...             preview only
 *   GET /api/ops/refund-order?orderNumber=PMP-...&confirm=1   issue full refund
 *   POST /api/ops/refund-order  { "orderNumber": "PMP-..." }  same as confirm
 *   POST /api/ops/refund-order  { "orderNumber": "PMP-...", "dryRun": true }
 *
 * `?id=<order id>` works too. Refunds the PayPal capture in full, then marks
 * the order `refunded` so it is skipped by CJ auto-fulfillment and retries.
 * Orders already submitted to CJ must be cancelled with CJ directly.
 *
 * Open it while logged into /admin in the same browser.
 */
function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function cleanText(value: unknown, max = 300): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function flag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return ["1", "true", "yes", "on", "confirm", "refund"].includes(
    String(value ?? "").trim().toLowerCase()
  );
}

async function readInput(request: Request): Promise<Record<string, unknown>> {
  const url = new URL(request.url);
  const input: Record<string, unknown> = {};
  url.searchParams.forEach((value, key) => {
    input[key] = value;
  });
  if (request.method === "GET" || request.method === "HEAD") return input;
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      Object.assign(input, body);
    }
  } catch {
    // Query parameters still work with an empty body.
  }
  return input;
}

async function findOrder(
  payload: Payload,
  input: Record<string, unknown>
): Promise<any | null> {
  const orderNumber = cleanText(input.orderNumber ?? input.order, 100);
  if (orderNumber) {
    const found = await payload.find({
      collection: "orders" as any,
      where: { orderNumber: { equals: orderNumber } },
      limit: 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    });
    return (found.docs?.[0] as any) ?? null;
  }

  const id = Number(input.id ?? input.orderId);
  if (Number.isInteger(id) && id > 0) {
    try {
      return await payload.findByID({
        collection: "orders" as any,
        id,
        depth: 0,
        overrideAccess: true,
      });
    } catch {
      return null;
    }
  }
  return null;
}

function orderSummary(order: any) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status ?? null,
    email: order.email ?? null,
    total: order.total,
    currency: order.currency,
    payment: {
      provider: order.payment?.provider ?? null,
      paypalOrderId: order.payment?.paypalOrderId ?? null,
      paypalCaptureId: order.payment?.paypalCaptureId ?? null,
      capturedAmount: order.payment?.capturedAmount ?? null,
      paidAt: order.payment?.paidAt ?? null,
    },
    fulfillment: {
      status: order.fulfillment?.status ?? "unfulfilled",
      cjOrderId: order.fulfillment?.cjOrderId ?? null,
    },
    notes: order.notes ?? null,
  };
}

function paypalError(data: any, fallback: string): string {
  const detail = data?.details?.[0];
  return (
    detail?.description ||
    detail?.issue ||
    data?.message ||
    data?.error_description ||
    fallback
  );
}

async function getCapture(accessToken: string, captureId: string) {
  const res = await fetch(
    `${PAYPAL_API}/v2/payments/captures/${encodeURIComponent(captureId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

async function markOrderRefunded(
  payload: Payload,
  order: any,
  refund: {
    id: string;
    status: string;
    amount?: string;
    currency?: string;
    note: string;
  }
) {
  const stamp = new Date().toISOString();
  const line = `Refunded via PayPal (${refund.id}, ${refund.status}, ${
    refund.amount ? `${refund.amount} ${refund.currency || ""}`.trim() : "full"
  }) at ${stamp}. ${refund.note}`.trim();
  const notes = order.notes ? `${order.notes}\n${line}` : line;

  return payload.update({
    collection: "orders" as any,
    id: order.id,
    overrideAccess: true,
    data: {
      status: "refunded",
      notes,
    } as any,
  });
}

async function handle(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if ("response" in auth) return auth.response;

  const payload = await getPayload({ config });
  const input = await readInput(request);
  const order = await findOrder(payload, input);

  if (!order) {
    return json(
      {
        success: false,
        error: "Order not found. Pass ?orderNumber=PMP-... or ?id=<order id>.",
        usage: {
          preview: "/api/ops/refund-order?orderNumber=PMP-...",
          refund: "/api/ops/refund-order?orderNumber=PMP-...&confirm=1",
        },
      },
      404
    );
  }

  const summary = orderSummary(order);
  const provider = order.payment?.provider;
  const captureId = cleanText(order.payment?.paypalCaptureId, 120);
  const fulfillmentStatus = order.fulfillment?.status || "unfulfilled";
  const confirmed = flag(input.confirm ?? input.refund ?? input.confirmRefund);
  const dryRun = flag(input.dryRun) || !confirmed;

  const makePreview = (extra: Record<string, unknown> = {}) =>
    json({
      success: true,
      dryRun: true,
      requiresConfirm: !confirmed,
      message: confirmed
        ? "Dry run only. Nothing was refunded."
        : "Preview only. Add &confirm=1 (or POST the orderNumber) to issue the refund.",
      order: summary,
      ...extra,
    });

  if (order.status === "refunded") {
    return json({
      success: true,
      alreadyRefunded: true,
      message: `Order ${order.orderNumber} is already marked refunded.`,
      order: summary,
    });
  }

  if (order.status !== "paid") {
    return json(
      {
        success: false,
        error: `Order ${order.orderNumber} is ${order.status}, not paid. Nothing to refund.`,
        order: summary,
      },
      409
    );
  }

  if (provider === "test") {
    return json(
      {
        success: false,
        error:
          "Test orders have no PayPal payment. Delete them with /api/ops/test-order?delete=TEST-... instead.",
        order: summary,
      },
      409
    );
  }

  if (!captureId) {
    return json(
      {
        success: false,
        error: `Order ${order.orderNumber} has no PayPal capture id recorded.`,
        order: summary,
      },
      409
    );
  }

  // Sandbox PayPal checkouts submit only to CJ's sandbox (no real shipment can
  // exist), so a sandbox `submitted` order is safe to refund. In live mode any
  // submitted order still needs to be cancelled in CJ first.
  const sandboxCheckout = process.env.PAYPAL_ENV !== "live";
  if (
    ["submitted", "shipped", "delivered"].includes(fulfillmentStatus) &&
    !(sandboxCheckout && fulfillmentStatus === "submitted")
  ) {
    return json(
      {
        success: false,
        error: `Order ${order.orderNumber} was already sent to CJ (${fulfillmentStatus}). Cancel it in CJ first; refusing to mark it refunded here.`,
        order: summary,
      },
      409
    );
  }

  if (dryRun) {
    return makePreview({
      message: confirmed
        ? "Dry run only. Nothing was refunded."
        : "Preview only. Add &confirm=1 (or POST the orderNumber) to issue the full refund.",
    });
  }

  let accessToken: string;
  try {
    accessToken = await getAccessToken();
  } catch (error: any) {
    return json(
      {
        success: false,
        error: `Could not get a PayPal access token: ${error?.message || String(error)}`,
      },
      502
    );
  }

  // Check the capture first so a repeated request is idempotent and a
  // partially refunded capture is not touched automatically.
  const captureCheck = await getCapture(accessToken, captureId);
  const captureStatus = String(captureCheck.data?.status || "").toUpperCase();

  if (captureCheck.res.ok) {
    if (captureStatus === "REFUNDED") {
      const refund = captureCheck.data?.refund?.id
        ? captureCheck.data.refund
        : captureCheck.data?.seller_receivable_breakdown?.refunded_amount
        ? { id: "already-refunded", status: "COMPLETED" }
        : { id: "already-refunded", status: "COMPLETED" };
      const updated = await markOrderRefunded(payload, order, {
        id: cleanText(refund.id, 120) || "already-refunded",
        status: "COMPLETED",
        note: "PayPal capture was already fully refunded; order marked refunded.",
      });
      return json({
        success: true,
        alreadyRefunded: true,
        message: `PayPal showed order ${order.orderNumber} as already refunded. Order marked refunded.`,
        order: orderSummary(updated),
      });
    }
    if (captureStatus === "PARTIALLY_REFUNDED") {
      return json(
        {
          success: false,
          error: `PayPal capture for order ${order.orderNumber} is partially refunded. Refusing to issue a second automatic refund; finish it in the PayPal dashboard.`,
          captureStatus,
          order: summary,
        },
        409
      );
    }
    if (!["COMPLETED", "PENDING"].includes(captureStatus)) {
      return json(
        {
          success: false,
          error: `PayPal capture for order ${order.orderNumber} is ${captureStatus || "unknown"}; cannot refund.`,
          captureStatus,
          order: summary,
        },
        409
      );
    }
  } else {
    return json(
      {
        success: false,
        error: `Could not read PayPal capture ${captureId}: ${paypalError(
          captureCheck.data,
          `status ${captureCheck.res.status}`
        )}`,
        order: summary,
      },
      502
    );
  }

  const refundNote = cleanText(
    input.note ?? input.reason ?? "Refunded by store admin.",
    200
  );

  const refundRes = await fetch(
    `${PAYPAL_API}/v2/payments/captures/${encodeURIComponent(
      captureId
    )}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        // PayPal treats a repeated request id as the same refund.
        "PayPal-Request-Id": `refund-${order.orderNumber}`,
      },
      body: JSON.stringify({ note_to_payer: refundNote || undefined }),
    }
  );

  const refundData = await refundRes.json().catch(() => ({}));

  if (!refundRes.ok) {
    // A concurrent/earlier request may have already refunded the capture.
    const recheck = await getCapture(accessToken, captureId);
    if (
      recheck.res.ok &&
      String(recheck.data?.status || "").toUpperCase() === "REFUNDED"
    ) {
      const updated = await markOrderRefunded(payload, order, {
        id: cleanText(refundData?.id, 120) || "already-refunded",
        status: "COMPLETED",
        note: "PayPal capture was already fully refunded; order marked refunded.",
      });
      return json({
        success: true,
        alreadyRefunded: true,
        message: `PayPal showed order ${order.orderNumber} as already refunded. Order marked refunded.`,
        order: orderSummary(updated),
      });
    }

    return json(
      {
        success: false,
        error: `PayPal refund failed for order ${order.orderNumber}: ${paypalError(
          refundData,
          `status ${refundRes.status}`
        )}`,
        paypal: refundData,
        order: summary,
      },
      502
    );
  }

  const refundId = cleanText(refundData?.id, 120) || "unknown-refund-id";
  const refundStatus = cleanText(refundData?.status, 40) || "COMPLETED";
  const refundAmount =
    cleanText(refundData?.amount?.value, 40) ||
    cleanText(order.payment?.capturedAmount, 40);
  const refundCurrency =
    cleanText(refundData?.amount?.currency_code, 10) ||
    cleanText(order.currency, 10);

  const updated = await markOrderRefunded(payload, order, {
    id: refundId,
    status: refundStatus,
    amount: refundAmount,
    currency: refundCurrency,
    note: `Note to payer: ${refundNote}`,
  });

  return json({
    success: true,
    message: `Refunded order ${order.orderNumber} in PayPal (${refundId}, ${refundStatus}) and marked the order refunded.`,
    refund: {
      id: refundId,
      status: refundStatus,
      amount: refundAmount,
      currency: refundCurrency,
    },
    order: orderSummary(updated),
  });
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
