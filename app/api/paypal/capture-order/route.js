import { after, NextResponse } from "next/server";
import { getPayload } from "payload";
import configPromise from "@payload-config";
import { getAccessToken, PAYPAL_API } from "@/lib/paypal";
import {
  findOrderByPaypalOrderId,
  markOrderPaid,
  readPaypalCapture,
  recordPaymentError,
} from "@/lib/orders";
import { sendOrderConfirmationEmail } from "@/lib/orderEmail";
import { fulfillPaidOrderWithCj } from "@/lib/cjOrders";

// CJ order submission runs after the response, so allow time for it to finish.
export const maxDuration = 60;

/**
 * Submit a paid real order to CJ after the capture response has been sent.
 * Best-effort: a CJ failure never affects the payment response and is stored
 * on the order by fulfillPaidOrderWithCj.
 */
function scheduleCjFulfillment(payloadCms, order) {
  if (!order) return;
  if (order.payment?.provider === "test") return;
  const status = order.fulfillment?.status || "unfulfilled";
  if (status === "submitted" || status === "shipped" || status === "delivered") {
    return;
  }

  try {
    after(async () => {
      try {
        const result = await fulfillPaidOrderWithCj(payloadCms, order);
        if (!result.success) {
          console.error(
            `CJ auto-fulfillment failed for ${
              order.orderNumber || order.id
            } (${result.stage || "unknown"}): ${result.error}`
          );
        }
      } catch (error) {
        console.error(
          `CJ auto-fulfillment crashed for ${order.orderNumber || order.id}:`,
          error
        );
      }
    });
  } catch (error) {
    console.error("Could not schedule CJ auto-fulfillment:", error);
  }
}

/**
 * Email the receipt after the payment is recorded. Best-effort only: the
 * customer has already been charged, so a mail failure must never turn the
 * capture into an error response.
 */
async function sendConfirmationEmail(order) {
  if (!order) return;
  try {
    await sendOrderConfirmationEmail(order);
  } catch (error) {
    console.error(
      `Order confirmation email failed for ${order.orderNumber || order.id}:`,
      error
    );
  }
}

function success(order, captureData) {
  return NextResponse.json({
    ...captureData,
    status: captureData?.status || "COMPLETED",
    orderId: order?.id ?? null,
    orderNumber: order?.orderNumber ?? null,
  });
}

async function findOrder(payloadCms, { paypalOrderId, customId }) {
  if (customId && Number.isFinite(Number(customId))) {
    try {
      const byId = await payloadCms.findByID({
        collection: "orders",
        id: Number(customId),
        depth: 0,
        overrideAccess: true,
      });
      if (byId) return byId;
    } catch {
      // No order with that id; fall through to the PayPal order id.
    }
  }

  return findOrderByPaypalOrderId(payloadCms, paypalOrderId);
}

export async function POST(request) {
  try {
    const body = await request.json();
    const orderID = body.orderID || body.orderId;

    if (!orderID) {
      return NextResponse.json(
        { error: "Missing orderID in request body" },
        { status: 400 }
      );
    }

    const config = await configPromise;
    const payloadCms = await getPayload({ config });

    let order = await findOrderByPaypalOrderId(payloadCms, orderID);

    // Already captured (double click, retry, or a second tab): report the
    // stored result instead of capturing a second time.
    if (order?.status === "paid" && order?.payment?.paypalCaptureId) {
      return success(order, { status: "COMPLETED" });
    }

    const accessToken = await getAccessToken();

    const captureRes = await fetch(
      `${PAYPAL_API}/v2/checkout/orders/${orderID}/capture`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          // PayPal treats a repeated request id as the same capture.
          "PayPal-Request-Id": `capture-${orderID}`,
        },
      }
    );

    const captureData = await captureRes.json();

    if (!captureRes.ok) {
      const issue = captureData?.details?.[0]?.issue;

      // The money was already taken by an earlier attempt; read that capture
      // back and finish the local order instead of failing.
      if (issue === "ORDER_ALREADY_CAPTURED") {
        const existingRes = await fetch(
          `${PAYPAL_API}/v2/checkout/orders/${orderID}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const existingData = await existingRes.json();

        if (existingRes.ok) {
          const capture = readPaypalCapture(existingData);
          order = order || (await findOrder(payloadCms, {
            paypalOrderId: orderID,
            customId: capture.customId,
          }));

          let justPaid = false;
          if (order && order.status !== "paid") {
            order = await markOrderPaid(payloadCms, order, capture);
            justPaid = true;
          }
          if (justPaid) {
            await sendConfirmationEmail(order);
            scheduleCjFulfillment(payloadCms, order);
          }

          return success(order, existingData);
        }
      }

      console.error("PayPal Capture API Failure Response:", captureData);
      const errorMessage =
        captureData?.details?.[0]?.description ||
        captureData?.message ||
        `PayPal capture failed with status ${captureRes.status}`;

      if (order) {
        await recordPaymentError(payloadCms, order, errorMessage);
      }

      return NextResponse.json(
        { error: errorMessage, details: captureData },
        { status: captureRes.status }
      );
    }

    const capture = readPaypalCapture(captureData);

    // Prefer the custom_id PayPal echoes back; fall back to the order id.
    order =
      order ||
      (await findOrder(payloadCms, {
        paypalOrderId: orderID,
        customId: capture.customId,
      }));

    if (!order) {
      // Money was captured but the local order is missing. Do not tell the
      // customer it failed; the capture id is logged for reconciliation.
      console.error(
        `Captured PayPal order ${orderID} (capture ${capture.captureId}) but no matching order was found.`
      );
      return success(null, captureData);
    }

    if (captureData.status !== "COMPLETED") {
      await recordPaymentError(
        payloadCms,
        order,
        `PayPal returned status ${captureData.status} for capture ${capture.captureId}`
      );
      return NextResponse.json(
        {
          ...captureData,
          orderId: order.id,
          orderNumber: order.orderNumber,
          error: "The payment is still processing. Please contact support if it does not complete.",
        },
        { status: 202 }
      );
    }

    let justPaid = false;
    if (order.status !== "paid") {
      order = await markOrderPaid(payloadCms, order, capture);
      justPaid = true;
    }
    if (justPaid) {
      await sendConfirmationEmail(order);
      scheduleCjFulfillment(payloadCms, order);
    }

    return success(order, captureData);
  } catch (error) {
    console.error("PayPal Capture Error:", error);
    // Keep the raw error (it can include provider internals) in the logs only.
    return NextResponse.json(
      { error: "We couldn't confirm the payment. Please contact support." },
      { status: 500 }
    );
  }
}
