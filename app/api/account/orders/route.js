import { NextResponse } from "next/server";
import { getPayload } from "payload";
import config from "@payload-config";
import { getCustomerFromRequest } from "@/lib/customerSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Shape an order for the customer account page, dropping admin-only data. */
function publicOrder(order) {
  const items = Array.isArray(order.items)
    ? order.items.map((item) => ({
        id: item.id ?? null,
        name: item.name ?? "",
        size: item.size ?? null,
        price: item.price ?? 0,
        qty: item.qty ?? 0,
        lineTotal: item.lineTotal ?? 0,
      }))
    : [];

  const address = order.shippingAddress || null;

  return {
    id: order.id,
    orderNumber: order.orderNumber ?? null,
    status: order.status ?? "pending",
    subtotal: order.subtotal ?? 0,
    shippingCost: order.shippingCost ?? 0,
    tax: order.tax ?? 0,
    total: order.total ?? 0,
    currency: order.currency ?? "USD",
    createdAt: order.createdAt ?? null,
    payment: order.payment?.provider
      ? {
          provider: order.payment.provider,
          paidAt: order.payment.paidAt ?? null,
        }
      : undefined,
    items,
    fulfillment: order.fulfillment
      ? {
          status: order.fulfillment.status ?? "unfulfilled",
          trackingNumber: order.fulfillment.trackingNumber ?? null,
          trackingUrl: order.fulfillment.trackingUrl ?? null,
          shippedAt: order.fulfillment.shippedAt ?? null,
        }
      : undefined,
    shippingAddress: address
      ? {
          name: address.name ?? null,
          line1: address.line1 ?? null,
          line2: address.line2 ?? null,
          city: address.city ?? null,
          state: address.state ?? null,
          postalCode: address.postalCode ?? null,
          countryCode: address.countryCode ?? null,
        }
      : undefined,
  };
}

/** The signed-in customer's own orders. */
export async function GET(request) {
  const payload = await getPayload({ config });
  const user = await getCustomerFromRequest(payload, request);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  try {
    const result = await payload.find({
      collection: "orders",
      where: { customer: { equals: user.id } },
      sort: "-createdAt",
      limit: 50,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    });
    return NextResponse.json(
      { docs: result.docs.map(publicOrder) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Account orders load failed:", error);
    return NextResponse.json(
      { error: "Could not load your orders." },
      { status: 500 }
    );
  }
}
