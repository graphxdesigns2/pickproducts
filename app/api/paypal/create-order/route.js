import { NextResponse } from "next/server";
import { getPayload } from "payload";
import configPromise from "@payload-config";
import { getAccessToken, PAYPAL_API } from "@/lib/paypal";
import {
  CartError,
  attachPaypalOrder,
  createPendingOrder,
  recordPaymentError,
  resolveCart,
} from "@/lib/orders";
import { getCustomerFromRequest } from "@/lib/customerSession";
import { cleanPhone, isValidPhone } from "@/lib/phone";

const PROVIDERS = new Set(["paypal", "googlepay", "applepay"]);

function readProvider(body) {
  const value = String(body?.provider || "").toLowerCase();
  return PROVIDERS.has(value) ? value : "paypal";
}

/** Trim and cap a value the browser sent, so nothing absurd reaches the DB. */
function clean(value, max = 200) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed || undefined;
}

/**
 * Address typed into our own checkout form, when there is one. PayPal's
 * GET_FROM_FILE address is used when the form is empty (see
 * `application_context` below).
 */
function readShippingAddress(input) {
  if (!input || typeof input !== "object") return undefined;

  const address = {
    name: clean(input.name),
    line1: clean(input.line1),
    line2: clean(input.line2),
    city: clean(input.city),
    state: clean(input.state, 100),
    postalCode: clean(input.postalCode, 20),
    countryCode: clean(input.countryCode, 2)?.toUpperCase(),
    phone: cleanPhone(input.phone) || undefined,
  };

  // Keep a full delivery address, or a partial one that at least carries the
  // phone number collected in our checkout form.
  const hasStreetAddress = Boolean(address.line1 && address.city);
  return hasStreetAddress || address.phone ? address : undefined;
}

export async function POST(request) {
  let payloadCms = null;
  let order = null;

  try {
    const body = await request.json();

    const config = await configPromise;
    payloadCms = await getPayload({ config });

    // Re-price from the database. The client's prices are ignored, and the
    // quantities are validated here rather than trusted from the browser.
    const cart = await resolveCart(payloadCms, body.cartItems || body.items);

    // Link the order to the signed-in customer when there is one. Customer
    // sessions live in their own cookie, separate from the admin session.
    let customerId = null;
    let customerEmail = null;
    try {
      const customer = await getCustomerFromRequest(payloadCms, request);
      if (customer) {
        customerId = customer.id;
        customerEmail = customer.email;
      }
    } catch {
      // Guest checkout: no session, nothing to link.
    }

    // CJ rejects real fulfillment when a phone number is missing, and PayPal
    // does not reliably return one. The checkout form now collects it up front
    // and it is stored on the pending order so capture cannot lose it.
    const shippingAddress = readShippingAddress(body?.shippingAddress);
    const phoneCandidates = [
      cleanPhone(body?.phone),
      cleanPhone(shippingAddress?.phone),
    ].filter(Boolean);
    const phone = phoneCandidates.find(isValidPhone) || phoneCandidates[0] || "";
    if (!isValidPhone(phone)) {
      return NextResponse.json(
        { error: "A valid phone number is required for delivery." },
        { status: 400 }
      );
    }

    // The order is written before PayPal is called so a failed or abandoned
    // checkout still leaves a record of what the customer tried to buy.
    order = await createPendingOrder(payloadCms, {
      cart,
      provider: readProvider(body),
      customerId,
      email: customerEmail || clean(body?.email, 254),
      shippingAddress: { ...(shippingAddress || {}), phone },
    });

    const accessToken = await getAccessToken();

    const orderRes = await fetch(`${PAYPAL_API}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        // Makes a retried request return the same PayPal order.
        "PayPal-Request-Id": `create-${order.orderNumber}`,
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        // GET_FROM_FILE makes PayPal use the payer's address on file and echo it
        // back on the order. Without it the capture only carries the payer's
        // name and country, which is not enough to ship anything.
        application_context: {
          brand_name: "PickMyProducts",
          shipping_preference: "GET_FROM_FILE",
          user_action: "PAY_NOW",
        },
        purchase_units: [
          {
            // Echoed back on capture so the order can be found even if the
            // local record is not yet linked to the PayPal order id.
            custom_id: String(order.id),
            invoice_id: order.orderNumber,
            description: `PickMyProducts order ${order.orderNumber}`,
            amount: {
              currency_code: "USD",
              value: Number(cart.totals.total).toFixed(2),
            },
          },
        ],
      }),
    });

    if (!orderRes.ok) {
      const errText = await orderRes.text();
      console.error("PayPal API Error Response:", errText);
      await recordPaymentError(
        payloadCms,
        order,
        `PayPal create failed (${orderRes.status}): ${errText}`
      );
      return NextResponse.json(
        { error: "We couldn't start the payment. Please try again." },
        { status: 502 }
      );
    }

    const paypalOrder = await orderRes.json();

    await attachPaypalOrder(
      payloadCms,
      order.id,
      paypalOrder.id,
      readProvider(body)
    );

    return NextResponse.json({
      id: paypalOrder.id,
      orderNumber: order.orderNumber,
    });
  } catch (error) {
    if (error instanceof CartError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error("PayPal Order Creation Error:", error);

    if (payloadCms && order) {
      await recordPaymentError(payloadCms, order, error?.message || String(error));
    }

    // The raw error can contain SQL and parameters, so it stays in the logs.
    // The Postgres error class is safe to expose and tells a schema problem
    // (42P01 = missing table, 42703 = missing column) from a payment one.
    return NextResponse.json(
      {
        error: "We couldn't start the payment. Please try again.",
        code: error?.code ?? error?.cause?.code ?? null,
      },
      { status: 500 }
    );
  }
}
