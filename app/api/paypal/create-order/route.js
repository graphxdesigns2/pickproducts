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

const PROVIDERS = new Set(["paypal", "googlepay", "applepay"]);

function readProvider(body) {
  const value = String(body?.provider || "").toLowerCase();
  return PROVIDERS.has(value) ? value : "paypal";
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

    // Link the order to the signed-in customer when there is one.
    let customerId = null;
    let customerEmail = null;
    try {
      const auth = await payloadCms.auth({ headers: request.headers });
      if (auth?.user?.collection === "customers") {
        customerId = auth.user.id;
        customerEmail = auth.user.email;
      }
    } catch {
      // Guest checkout: no session, nothing to link.
    }

    // The order is written before PayPal is called so a failed or abandoned
    // checkout still leaves a record of what the customer tried to buy.
    order = await createPendingOrder(payloadCms, {
      cart,
      provider: readProvider(body),
      customerId,
      email: customerEmail,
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
