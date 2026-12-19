import { NextResponse } from "next/server";
import { getPayload, type Payload } from "payload";
import config from "@payload-config";
import { authorizeAdminRequest } from "@/lib/cjAuth";
import { fulfillPaidOrderWithCj } from "@/lib/cjOrders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin-only CJ fulfillment retry / inspection.
 *
 *   GET /api/ops/fulfill-order?list=failed
 *   GET /api/ops/fulfill-order?orderNumber=PMP-...
 *   GET /api/ops/fulfill-order?orderNumber=PMP-...&vid=<CJ variant id>
 *   POST /api/ops/fulfill-order  { "orderNumber": "PMP-..." }  (or "id")
 *
 * Test orders are refused; use /api/ops/test-order?cjSandbox=1 for sandbox
 * submissions.
 */
function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function cleanText(value: unknown, max = 200): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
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

async function listFailedOrders(payload: Payload) {
  const found = await payload.find({
    collection: "orders" as any,
    where: {
      and: [
        { status: { equals: "paid" } },
        {
          or: [
            { "fulfillment.status": { equals: "failed" } },
            { "fulfillment.status": { equals: "unfulfilled" } },
          ],
        },
      ],
    },
    sort: "-createdAt",
    limit: 50,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  });

  const orders = (found.docs as any[])
    .filter((order) => order.payment?.provider !== "test")
    .map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      email: order.email ?? null,
      total: order.total,
      currency: order.currency,
      createdAt: order.createdAt,
      fulfillment: {
        status: order.fulfillment?.status ?? "unfulfilled",
        error: order.fulfillment?.error ?? null,
        lastAttemptAt: order.fulfillment?.lastAttemptAt ?? null,
        cjOrderId: order.fulfillment?.cjOrderId ?? null,
      },
    }));

  return json({
    success: true,
    count: orders.length,
    orders,
  });
}

async function findOrder(payload: Payload, input: Record<string, unknown>) {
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

async function handle(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if ("response" in auth) return auth.response;

  const payload = await getPayload({ config });
  const input = await readInput(request);
  const list = cleanText(input.list, 40).toLowerCase();

  if (list === "failed" || list === "1" || list === "true") {
    return listFailedOrders(payload);
  }

  const order = await findOrder(payload, input);
  if (!order) {
    return json(
      {
        success: false,
        error: "Order not found. Pass ?orderNumber=PMP-... or ?id=<order id>.",
        usage: {
          list: "/api/ops/fulfill-order?list=failed",
          retry: "/api/ops/fulfill-order?orderNumber=PMP-...",
        },
      },
      404
    );
  }

  const result = await fulfillPaidOrderWithCj(payload, order, {
    vid: cleanText(input.vid, 80) || undefined,
    logisticName: cleanText(input.logisticName, 50) || undefined,
    fromCountryCode: cleanText(input.fromCountryCode, 2) || undefined,
    phone: cleanText(input.phone, 40) || undefined,
  });

  let latest = order;
  try {
    latest = await payload.findByID({
      collection: "orders" as any,
      id: order.id,
      depth: 0,
      overrideAccess: true,
    });
  } catch {
    // Keep the pre-attempt order snapshot if the re-read fails.
  }

  const status = result.success
    ? 200
    : result.stage === "guard"
    ? 409
    : result.stage === "address" || result.stage === "variant"
    ? 422
    : 502;

  return json(
    {
      success: result.success,
      message: result.success
        ? `Order ${order.orderNumber} submitted to CJ (CJ order ${result.orderId}).`
        : `CJ fulfillment failed for order ${order.orderNumber}: ${result.error}`,
      order: {
        id: latest.id,
        orderNumber: latest.orderNumber,
        status: latest.status,
        paymentProvider: latest.payment?.provider ?? null,
        fulfillment: latest.fulfillment ?? null,
        adminUrl: `${new URL(request.url).origin}/admin/collections/orders/${
          latest.id
        }`,
      },
      result,
    },
    status
  );
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
