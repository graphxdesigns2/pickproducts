import { NextResponse } from "next/server";
import { getPayload, type Payload } from "payload";
import config from "@payload-config";
import { authorizeAdminRequest } from "@/lib/cjAuth";
import { createCjSandboxOrder } from "@/lib/cjOrders";
import { parseCustomerAddress } from "@/lib/customerAddress";
import { isOrderEmailConfigured, sendOrderConfirmationEmail } from "@/lib/orderEmail";
import {
  CartError,
  createTestOrderNumber,
  resolveCart,
} from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin-only zero-cost test order.
 *
 * Creates a real order record with status `paid` and payment provider `test`,
 * linked to an existing storefront customer, without calling PayPal or
 * charging anything. It then runs the normal confirmation-email path and can
 * optionally place a sandbox order at CJ (`isSandbox: 1`) to verify CJ order
 * creation.
 *
 *   GET /api/ops/test-order?productId=123&customerEmail=you@example.com
 *   GET /api/ops/test-order?productId=123&customerEmail=you@example.com&cjSandbox=1
 *   GET /api/ops/test-order?productId=123&customerEmail=you@example.com&dryRun=1
 *   GET /api/ops/test-order?list=1
 *   GET /api/ops/test-order?delete=TEST-...
 *
 * POST accepts the same fields as a JSON body. Log into /admin on the same host
 * first (admin and customer sessions use different cookies).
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

function flag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return ["1", "true", "yes", "on"].includes(
    String(value ?? "").trim().toLowerCase()
  );
}

const COUNTRY_CODES: Record<string, string> = {
  "united states": "US",
  "united states of america": "US",
  usa: "US",
  us: "US",
  canada: "CA",
  "united kingdom": "GB",
  uk: "GB",
  "great britain": "GB",
  australia: "AU",
  germany: "DE",
  france: "FR",
  ireland: "IE",
  netherlands: "NL",
  "new zealand": "NZ",
  mexico: "MX",
};

function normalizeCountryCode(value: unknown, fallback = "US"): string {
  const raw = cleanText(value, 80);
  if (!raw) return fallback;
  if (/^[a-zA-Z]{2}$/.test(raw)) return raw.toUpperCase();
  return COUNTRY_CODES[raw.toLowerCase()] || fallback;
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
    // Empty or non-JSON body is fine; query parameters still work.
  }
  return input;
}

async function findCustomer(
  payload: Payload,
  input: Record<string, unknown>
): Promise<any | null> {
  const idParam = Number(input.customerId);
  if (Number.isInteger(idParam) && idParam > 0) {
    try {
      const customer = await payload.findByID({
        collection: "customers" as any,
        id: idParam,
        depth: 0,
        overrideAccess: true,
      });
      if (customer) return customer;
    } catch {
      // Fall through to email lookup.
    }
  }

  const email = cleanText(
    input.customerEmail ?? input.customer ?? input.email,
    254
  );
  if (!email) return null;

  for (const candidate of Array.from(
    new Set([email, email.toLowerCase()])
  )) {
    const found = await payload.find({
      collection: "customers" as any,
      where: { email: { equals: candidate } },
      limit: 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    });
    const customer = found.docs?.[0];
    if (customer) return customer;
  }
  return null;
}

async function listTestOrders(payload: Payload, baseUrl: string) {
  const found = await payload.find({
    collection: "orders" as any,
    where: { "payment.provider": { equals: "test" } },
    sort: "-createdAt",
    limit: 50,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  });
  const orders = (found.docs as any[]).map((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    email: order.email ?? null,
    customer: order.customer ?? null,
    total: order.total,
    createdAt: order.createdAt,
    fulfillment: order.fulfillment ?? null,
    accountUrl: `${baseUrl}/account/orders`,
    adminUrl: `${baseUrl}/admin/collections/orders/${order.id}`,
    deleteUrl: `${baseUrl}/api/ops/test-order?delete=${encodeURIComponent(
      order.orderNumber
    )}`,
  }));
  return json({
    success: true,
    count: orders.length,
    orders,
  });
}

async function deleteTestOrder(
  payload: Payload,
  orderNumber: string
) {
  const found = await payload.find({
    collection: "orders" as any,
    where: { orderNumber: { equals: orderNumber } },
    limit: 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  });
  const order = found.docs?.[0] as any;
  if (!order) {
    return json(
      { success: false, error: `Order ${orderNumber} was not found.` },
      404
    );
  }
  if (order.payment?.provider !== "test") {
    return json(
      {
        success: false,
        error:
          "Refusing to delete: this is not a test order (payment.provider is not \"test\"). Delete real orders from the admin if needed.",
      },
      400
    );
  }

  await payload.delete({
    collection: "orders" as any,
    id: order.id,
    overrideAccess: true,
  });

  return json({
    success: true,
    deleted: {
      id: order.id,
      orderNumber: order.orderNumber,
      email: order.email ?? null,
      customer: order.customer ?? null,
    },
  });
}

async function createTestOrder(
  payload: Payload,
  input: Record<string, unknown>,
  baseUrl: string
) {
  const productId = cleanText(
    input.productId ?? input.product ?? input.id,
    80
  );
  if (!productId) {
    return json(
      {
        success: false,
        error: "Pass ?productId=<product id>.",
        usage:
          "/api/ops/test-order?productId=123&customerEmail=you@example.com&qty=1",
        emailConfigured: isOrderEmailConfigured(),
      },
      400
    );
  }

  const qtyNumber = Number(input.qty ?? input.quantity ?? 1);
  if (!Number.isInteger(qtyNumber) || qtyNumber < 1 || qtyNumber > 99) {
    return json(
      { success: false, error: "qty must be a whole number between 1 and 99." },
      400
    );
  }

  const size = cleanText(input.size, 100) || undefined;

  let cart;
  try {
    cart = await resolveCart(payload, [
      { id: productId, qty: qtyNumber, size },
    ]);
  } catch (error) {
    if (error instanceof CartError) {
      return json({ success: false, error: error.message }, error.status);
    }
    throw error;
  }

  const customer = await findCustomer(payload, input);
  const suppliedEmail = cleanText(
    input.customerEmail ?? input.customer ?? input.email,
    254
  );
  if (!customer) {
    return json(
      {
        success: false,
        error: suppliedEmail
          ? `No storefront customer account was found with email ${suppliedEmail}.`
          : "Pass ?customerEmail=<the email of your storefront account> so the test order appears in that account.",
        hint: "Sign up / log in at /login first, then use that same email. Customer accounts and admin accounts are separate.",
      },
      404
    );
  }

  const orderEmail =
    cleanText(input.email, 254) || cleanText(customer.email, 254);
  if (!/^[^\s@]+@[^\s@]+$/.test(orderEmail)) {
    return json(
      {
        success: false,
        error: "The customer account has no usable email address.",
      },
      400
    );
  }

  const storedAddress = parseCustomerAddress((customer as any).address);
  const customerName =
    [(customer as any).firstName, (customer as any).lastName]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    cleanText((customer as any).name, 120) ||
    "Test Customer";
  const shippingAddress = {
    name: cleanText(input.name, 120) || customerName,
    line1:
      cleanText(input.line1 ?? input.street ?? input.address, 300) ||
      storedAddress.street ||
      "123 Test Street",
    line2: cleanText(input.line2, 300) || undefined,
    city:
      cleanText(input.city, 120) || storedAddress.city || "Test City",
    state:
      cleanText(input.state, 120) || storedAddress.state || "CA",
    postalCode:
      cleanText(input.postalCode ?? input.zip, 30) ||
      storedAddress.postalCode ||
      "90001",
    countryCode: normalizeCountryCode(
      input.countryCode ?? storedAddress.country,
      "US"
    ),
  };

  const wantCjSandbox = flag(input.cjSandbox ?? input.sandbox);
  const dryRun = flag(input.dryRun);

  if (dryRun) {
    return json({
      success: true,
      dryRun: true,
      message:
        "Nothing was written. Remove dryRun=1 to create the test order.",
      product: {
        id: cart.lines[0]?.product,
        name: cart.lines[0]?.name,
        size: cart.lines[0]?.size || null,
        qty: cart.lines[0]?.qty,
        price: cart.lines[0]?.price,
        cjPid: cart.lines[0]?.cjPid || null,
        cjSku: cart.lines[0]?.cjSku || null,
      },
      totals: cart.totals,
      customer: {
        id: customer.id,
        email: customer.email,
        name: customerName,
      },
      email: orderEmail,
      shippingAddress,
      willCreate: {
        status: "paid",
        paymentProvider: "test",
        emailConfigured: isOrderEmailConfigured(),
        cjSandboxRequested: wantCjSandbox,
      },
    });
  }

  let order: any;
  try {
    order = await payload.create({
      collection: "orders" as any,
      overrideAccess: true,
      data: {
        orderNumber: createTestOrderNumber(),
        status: "paid",
        email: orderEmail,
        customer: customer.id,
        subtotal: cart.totals.subtotal,
        shippingCost: cart.totals.shipping,
        tax: cart.totals.tax,
        total: cart.totals.total,
        currency: "USD",
        items: cart.lines.map((line) => ({
          product: line.product,
          name: line.name,
          size: line.size || undefined,
          price: line.price,
          qty: line.qty,
          lineTotal: line.lineTotal,
          cjPid: line.cjPid || undefined,
          cjSku: line.cjSku || undefined,
        })),
        payment: {
          provider: "test",
          capturedAmount: 0,
          amountMismatch: false,
          paidAt: new Date().toISOString(),
        },
        shippingAddress,
        fulfillment: { status: "unfulfilled" },
        notes:
          "TEST ORDER created by /api/ops/test-order. No payment was collected and nothing should be shipped/fulfilled for real.",
      } as any,
    });
  } catch (error: any) {
    const raw = `${error?.message || ""} ${error?.cause?.message || ""}`;
    if (/invalid input value for enum|enum_orders_payment_provider/i.test(raw)) {
      return json(
        {
          success: false,
          error:
            "The production database enum does not accept the \"test\" payment provider yet.",
          hint: "While logged into /admin, open /api/ops/ensure-schema once, then retry this URL.",
        },
        500
      );
    }
    throw error;
  }

  let emailResult: any;
  try {
    emailResult = await sendOrderConfirmationEmail(order);
  } catch (error: any) {
    emailResult = {
      sent: false,
      error: error?.message || String(error),
    };
  }

  let cjSandbox: any = { requested: false };
  if (wantCjSandbox) {
    const result = await createCjSandboxOrder(payload, order, {
      vid: cleanText(input.vid, 80) || undefined,
      logisticName: cleanText(input.logisticName, 50) || undefined,
      fromCountryCode: cleanText(input.fromCountryCode, 2) || undefined,
      phone: cleanText(input.phone, 30) || undefined,
    });
    cjSandbox = { requested: true, ...result };
  }

  let latestOrder = order;
  try {
    latestOrder = await payload.findByID({
      collection: "orders" as any,
      id: order.id,
      depth: 0,
      overrideAccess: true,
    });
  } catch {
    // Keep the created order data if the re-read fails.
  }

  const warnings: string[] = [];
  if (emailResult?.skipped) {
    warnings.push(
      `Email was not sent: ${emailResult.skipped}. Configure RESEND_API_KEY (and verified EMAIL_FROM) in Vercel, then use the send URL or the order-email route.`
    );
  } else if (emailResult?.error) {
    warnings.push(`Email send failed: ${emailResult.error}`);
  }
  if (wantCjSandbox && !cjSandbox.success) {
    warnings.push(`CJ sandbox order failed: ${cjSandbox.error}`);
  }

  const encodedOrderNumber = encodeURIComponent(order.orderNumber);
  return json({
    success: true,
    message:
      "Test order created (no money was charged). Check the account page, email inbox, and CJ result below.",
    testOrder: {
      id: latestOrder.id,
      orderNumber: latestOrder.orderNumber,
      status: latestOrder.status,
      paymentProvider: latestOrder.payment?.provider ?? null,
      paidAt: latestOrder.payment?.paidAt ?? null,
      total: latestOrder.total,
      currency: latestOrder.currency,
      email: latestOrder.email,
      customer: {
        id: customer.id,
        email: customer.email,
        name: customerName,
      },
      items: latestOrder.items,
      shippingAddress: latestOrder.shippingAddress,
      fulfillment: latestOrder.fulfillment ?? null,
      accountUrl: `${baseUrl}/account/orders`,
      adminUrl: `${baseUrl}/admin/collections/orders/${latestOrder.id}`,
      resendEmailUrl: `${baseUrl}/api/ops/order-email?orderNumber=${encodedOrderNumber}&send=1`,
      previewEmailUrl: `${baseUrl}/api/ops/order-email?orderNumber=${encodedOrderNumber}&preview=1`,
      cleanupUrl: `${baseUrl}/api/ops/test-order?delete=${encodedOrderNumber}`,
    },
    email: {
      configured: isOrderEmailConfigured(),
      ...emailResult,
    },
    cjSandbox,
    warnings,
  });
}

async function handle(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if ("response" in auth) return auth.response;

  const payload = await getPayload({ config });
  const input = await readInput(request);
  const baseUrl = new URL(request.url).origin;

  const deleteRef = cleanText(
    input.delete ?? input.deleteOrder ?? input.remove,
    80
  );
  if (deleteRef) {
    return deleteTestOrder(payload, deleteRef);
  }

  if (flag(input.list)) {
    return listTestOrders(payload, baseUrl);
  }

  return createTestOrder(payload, input, baseUrl);
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

export async function DELETE(request: Request) {
  return handle(request);
}
