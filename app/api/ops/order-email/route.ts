import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import {
  buildOrderConfirmationEmail,
  isOrderEmailConfigured,
  sendOrderConfirmationEmail,
} from "@/lib/orderEmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin-only preview / resend for the order-confirmation email.
 *
 *   GET /api/ops/order-email?orderNumber=PMP-...            describe the email
 *   GET /api/ops/order-email?orderNumber=PMP-...&preview=1  render the HTML
 *   GET /api/ops/order-email?orderNumber=PMP-...&send=1     send it
 *   GET /api/ops/order-email?orderNumber=PMP-...&send=1&to=you@example.com
 *
 * `?id=<order id>` works too, and `&to=` sends a test copy to another inbox
 * without changing the order record. Open it while logged into /admin.
 */
function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const payload = await getPayload({ config });

  let authResult: any = null;
  let authError: string | null = null;
  try {
    authResult = await payload.auth({ headers: request.headers });
  } catch (error: any) {
    authError = error?.message || String(error);
  }
  const user = authResult?.user;

  if (!user || user.collection !== "users") {
    const host = request.headers.get("host") || "this site";
    return json(
      {
        error: "Admin authentication required.",
        diagnostics: {
          sessionDetected: Boolean(user),
          sessionCollection: user?.collection ?? null,
          authError,
          host,
        },
        hint: `Log into https://${host}/admin in this browser, then open this URL again.`,
      },
      401
    );
  }

  const params = new URL(request.url).searchParams;
  const orderNumber = (params.get("orderNumber") || "").trim();
  const idParam = Number(params.get("id"));

  if (!orderNumber && !(Number.isInteger(idParam) && idParam > 0)) {
    return json(
      {
        success: false,
        error: "Pass ?orderNumber=PMP-... or ?id=<order id>.",
        emailConfigured: isOrderEmailConfigured(),
      },
      400
    );
  }

  let order: any = null;
  try {
    if (orderNumber) {
      const found = await payload.find({
        collection: "orders" as any,
        where: { orderNumber: { equals: orderNumber } },
        limit: 1,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      });
      order = (found.docs?.[0] as any) ?? null;
    } else {
      order = await payload.findByID({
        collection: "orders" as any,
        id: idParam,
        depth: 0,
        overrideAccess: true,
      });
    }
  } catch (error: any) {
    return json(
      {
        success: false,
        error: "Could not read the order. Check the server logs.",
      },
      500
    );
  }

  if (!order) {
    return json(
      {
        success: false,
        error: `Order ${orderNumber || idParam} was not found.`,
      },
      404
    );
  }

  const toOverride = (params.get("to") || "").trim();
  if (toOverride && !/^[^\s@]+@[^\s@]+$/.test(toOverride)) {
    return json(
      { success: false, error: "?to must be an email address." },
      400
    );
  }

  const emailOrder = toOverride ? { ...order, email: toOverride } : order;
  const preview =
    params.get("preview") === "1" || params.get("preview") === "true";

  if (preview) {
    const message = buildOrderConfirmationEmail(emailOrder);
    return new NextResponse(message.html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const wantsSend = params.get("send") === "1" || params.get("send") === "true";

  if (!wantsSend) {
    const message = buildOrderConfirmationEmail(emailOrder);
    return json({
      success: true,
      sent: false,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      to: emailOrder.email || null,
      from: process.env.EMAIL_FROM?.trim() || null,
      replyTo: process.env.EMAIL_REPLY_TO?.trim() || null,
      emailConfigured: isOrderEmailConfigured(),
      subject: message.subject,
      hint: "Add &preview=1 to view the HTML, or &send=1 to send the email.",
    });
  }

  if (!isOrderEmailConfigured()) {
    return json(
      {
        success: false,
        sent: false,
        error:
          "RESEND_API_KEY is not set. Add it in Vercel (and redeploy) to send email.",
      },
      400
    );
  }

  const result = await sendOrderConfirmationEmail(emailOrder, {
    // A manual resend must not be swallowed by the automatic send's
    // idempotency key (Resend keeps keys for 24 hours).
    idempotencyKey: `order-confirmation-${order.orderNumber}-manual-${Date.now()}`,
  });
  return json(
    {
      success: result.sent,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      to: emailOrder.email || null,
      ...result,
    },
    result.sent ? 200 : 502
  );
}
