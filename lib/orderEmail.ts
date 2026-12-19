/**
 * Branded order-confirmation email for PickMyProducts.
 *
 * Sent through Resend's REST API with plain `fetch`, so no extra dependency is
 * needed. Configure it with two Vercel environment variables:
 *
 *   RESEND_API_KEY   re_...   (from https://resend.com/api-keys)
 *   EMAIL_FROM       PickMyProducts <orders@pickmyproducts.com>
 *                    (the domain must be verified in Resend first)
 *
 * Optional:
 *   EMAIL_REPLY_TO   support@pickmyproducts.com
 *   NEXT_PUBLIC_SITE_URL  https://www.pickmyproducts.com
 *
 * When `RESEND_API_KEY` is missing the send is skipped with a log line and
 * checkout still succeeds; nothing here is allowed to throw into the payment
 * route.
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_FROM = "PickMyProducts <orders@pickmyproducts.com>";
const DEFAULT_REPLY_TO = "support@pickmyproducts.com";
const DEFAULT_SITE_URL = "https://www.pickmyproducts.com";
const SUPPORT_EMAIL = "support@pickmyproducts.com";

export type OrderEmailItem = {
  name?: string | null;
  size?: string | null;
  price?: number | string | null;
  qty?: number | string | null;
  lineTotal?: number | string | null;
};

export type OrderEmailOrder = {
  id?: string | number | null;
  orderNumber?: string | null;
  email?: string | null;
  currency?: string | null;
  subtotal?: number | string | null;
  shippingCost?: number | string | null;
  tax?: number | string | null;
  total?: number | string | null;
  items?: OrderEmailItem[] | null;
  payment?: {
    provider?: string | null;
    paidAt?: string | null;
    paypalCaptureId?: string | null;
  } | null;
  shippingAddress?: {
    name?: string | null;
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postalCode?: string | null;
    countryCode?: string | null;
  } | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type BuiltOrderEmail = {
  subject: string;
  html: string;
  text: string;
};

export type OrderEmailResult = {
  sent: boolean;
  skipped?: string;
  error?: string;
  id?: string;
};

export function isOrderEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function singleLine(value: unknown): string {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function toAmount(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeCurrency(value: unknown): string {
  const code = String(value || "USD").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "USD";
}

function formatMoney(value: unknown, currency: string): string {
  const amount = toAmount(value);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

function formatDate(value: unknown): string {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function displayCountry(code: unknown): string {
  const raw = String(code || "")
    .trim()
    .toUpperCase();
  if (!raw) return "";
  try {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(raw) || raw;
  } catch {
    return raw;
  }
}

function paymentMethodLabel(provider: unknown): string {
  switch (String(provider || "").trim().toLowerCase()) {
    case "paypal":
      return "PayPal";
    case "googlepay":
      return "Google Pay";
    case "applepay":
      return "Apple Pay";
    case "test":
      return "Test order (no charge)";
    default:
      return "";
  }
}

function siteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL?.trim() || DEFAULT_SITE_URL
  ).replace(/\/+$/, "");
}

function firstNameOf(order: OrderEmailOrder): string {
  const name = String(order.shippingAddress?.name || "").trim();
  if (!name) return "";
  return name.split(/\s+/)[0] || "";
}

function buildAddressLines(
  order: OrderEmailOrder
): Array<{ text: string; strong?: boolean }> {
  const address = order.shippingAddress || {};
  const lines: Array<{ text: string; strong?: boolean }> = [];

  if (address.name) lines.push({ text: String(address.name).trim(), strong: true });
  if (address.line1) lines.push({ text: String(address.line1).trim() });
  if (address.line2) lines.push({ text: String(address.line2).trim() });

  const city = String(address.city || "").trim();
  const state = String(address.state || "").trim();
  const postalCode = String(address.postalCode || "").trim();
  const region = [state, postalCode].filter(Boolean).join(" ");
  const cityLine = [city, region].filter(Boolean).join(
    city && region ? ", " : ""
  );
  if (cityLine) lines.push({ text: cityLine });

  const country = displayCountry(address.countryCode);
  if (country) lines.push({ text: country });

  return lines;
}

/**
 * Build the subject, HTML body and plain-text fallback for a paid order.
 * All order-controlled values are escaped before they enter the markup.
 */
export function buildOrderConfirmationEmail(
  order: OrderEmailOrder
): BuiltOrderEmail {
  const orderNumber = singleLine(order.orderNumber || "");
  const currency = normalizeCurrency(order.currency);
  const items = Array.isArray(order.items) ? order.items : [];
  const totalQty = items.reduce((sum, item) => {
    const qty = Number(item.qty);
    return sum + (Number.isFinite(qty) && qty > 0 ? qty : 1);
  }, 0);
  const itemCountLabel = `${totalQty} ${totalQty === 1 ? "item" : "items"}`;
  const total = formatMoney(order.total, currency);
  const firstName = firstNameOf(order);
  const orderDate = formatDate(
    order.payment?.paidAt || order.updatedAt || order.createdAt
  );
  const method = paymentMethodLabel(order.payment?.provider);
  const addressLines = buildAddressLines(order);
  const baseUrl = siteUrl();
  const year = new Date().getFullYear();

  const subject = orderNumber
    ? `Your PickMyProducts order ${orderNumber} is confirmed`
    : "Your PickMyProducts order is confirmed";

  const orderNumberEscaped = escapeHtml(orderNumber || "—");
  const preheader = escapeHtml(
    orderNumber
      ? `Order ${orderNumber} is confirmed — ${itemCountLabel}, total ${total}.`
      : `Your order is confirmed — ${itemCountLabel}, total ${total}.`
  );

  const itemRowsHtml = items.length
    ? items
        .map((item) => {
          const qtyNumber = Number(item.qty);
          const qty = Number.isFinite(qtyNumber) && qtyNumber > 0 ? qtyNumber : 1;
          const unitPrice = formatMoney(item.price, currency);
          const lineTotalValue =
            item.lineTotal !== undefined && item.lineTotal !== null
              ? item.lineTotal
              : toAmount(item.price) * qty;
          const lineTotal = formatMoney(lineTotalValue, currency);
          const size = String(item.size || "").trim();
          const meta = `${size ? `Size: ${escapeHtml(size)} &middot; ` : ""}Qty ${qty} &times; ${escapeHtml(unitPrice)}`;

          return `
            <tr>
              <td valign="top" style="padding:14px 12px 14px 0;border-bottom:1px solid #efe9dc;font-family:'Work Sans','Segoe UI',Arial,sans-serif;">
                <div style="font-size:15px;font-weight:600;line-height:1.45;color:#16233d;">${escapeHtml(item.name || "Product")}</div>
                <div style="margin-top:4px;font-size:13px;line-height:1.45;color:#6b768c;">${meta}</div>
              </td>
              <td valign="top" align="right" style="padding:14px 0;border-bottom:1px solid #efe9dc;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:15px;font-weight:600;line-height:1.45;color:#16233d;white-space:nowrap;">${escapeHtml(lineTotal)}</td>
            </tr>`;
        })
        .join("")
    : `
            <tr>
              <td colspan="2" style="padding:14px 0;border-bottom:1px solid #efe9dc;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;color:#6b768c;">No item details are attached to this order.</td>
            </tr>`;

  const shippingCost = toAmount(order.shippingCost);
  const shippingLabel = shippingCost === 0 ? "Free" : formatMoney(shippingCost, currency);

  const addressLinesHtml = addressLines.length
    ? addressLines
        .map((line) =>
          line.strong
            ? `<div style="font-weight:600;color:#16233d;">${escapeHtml(line.text)}</div>`
            : `<div>${escapeHtml(line.text)}</div>`
        )
        .join("")
    : `<div style="color:#6b768c;">Your shipping address was not included with this order. Please reply to this email if anything looks wrong.</div>`;

  const greeting = firstName
    ? `Hi ${escapeHtml(firstName)},`
    : "Hi there,";

  const paymentText = method
    ? `<span style="color:#1f7a4d;font-weight:600;">Payment received</span> &middot; Paid with ${escapeHtml(method)}`
    : `<span style="color:#1f7a4d;font-weight:600;">Payment received</span>`;

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light only" />
  <title>${escapeHtml(subject)}</title>
  <style>
    @media only screen and (max-width: 480px) {
      .email-header { padding: 20px 20px !important; }
      .email-body { padding: 24px 20px !important; }
      .email-footer { padding: 20px 20px 24px !important; }
      .email-title { font-size: 24px !important; line-height: 1.25 !important; }
      .email-brand { font-size: 18px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f1ea;color:#16233d;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:#f4f1ea;">${preheader}</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f1ea;">
    <tr>
      <td align="center" style="padding:28px 12px;">
        <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background-color:#ffffff;border:1px solid #e4dfd2;border-radius:14px;border-collapse:collapse;">
          <!-- Brand header -->
          <tr>
            <td class="email-header" style="background-color:#081226;padding:24px 32px;border-radius:14px 14px 0 0;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" align="center" width="36" height="36" style="width:36px;height:36px;background-color:#132b52;border-radius:10px;color:#f0d798;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:16px;font-weight:700;line-height:36px;">P</td>
                  <td class="email-brand" valign="middle" style="padding-left:11px;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:20px;font-weight:700;letter-spacing:-0.01em;line-height:1.2;white-space:nowrap;">
                    <span style="color:#ffffff;">PickMy</span><span style="color:#f0d798;">Products</span><span style="color:#e2bf6f;">.com</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="height:4px;line-height:4px;font-size:4px;background-color:#c9a24b;">&nbsp;</td>
          </tr>

          <!-- Body -->
          <tr>
            <td class="email-body" style="padding:32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding-bottom:14px;">
                    <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#fbf5e6;border:1px solid #eadcbb;color:#8a6a28;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;line-height:1.2;">Order confirmed</span>
                  </td>
                </tr>
                <tr>
                  <td class="email-title" style="padding-bottom:8px;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:28px;font-weight:700;line-height:1.2;letter-spacing:-0.02em;color:#081226;">
                    ${greeting} Thanks for your order!
                  </td>
                </tr>
                <tr>
                  <td style="padding-bottom:26px;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.65;color:#4d5a72;">
                    We&rsquo;ve received your payment and are getting your order ready. Here&rsquo;s your receipt.
                  </td>
                </tr>

                <!-- Order meta -->
                <tr>
                  <td style="padding-bottom:28px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">
                      <tr>
                        <td width="55%" valign="top" style="padding:14px 16px;background-color:#f8f6f1;border:1px solid #ece6d8;border-right:0;border-radius:10px 0 0 10px;font-family:'Work Sans','Segoe UI',Arial,sans-serif;">
                          <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#7b8497;">Order number</div>
                          <div style="margin-top:5px;font-family:'IBM Plex Mono',Consolas,monospace;font-size:14px;font-weight:600;line-height:1.3;color:#16233d;">${orderNumberEscaped}</div>
                        </td>
                        <td width="45%" valign="top" style="padding:14px 16px;background-color:#f8f6f1;border:1px solid #ece6d8;border-radius:0 10px 10px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;">
                          <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#7b8497;">Order date</div>
                          <div style="margin-top:5px;font-size:14px;font-weight:600;line-height:1.3;color:#16233d;">${escapeHtml(orderDate || "—")}</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Items -->
                <tr>
                  <td style="padding-bottom:8px;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:12px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#7b8497;">Order summary</td>
                </tr>
                <tr>
                  <td>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                      ${itemRowsHtml}
                    </table>
                  </td>
                </tr>

                <!-- Totals -->
                <tr>
                  <td style="padding-top:16px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="42%">&nbsp;</td>
                        <td width="58%" valign="top">
                          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                            <tr>
                              <td style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#5b667c;">Subtotal</td>
                              <td align="right" style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#16233d;white-space:nowrap;">${escapeHtml(formatMoney(order.subtotal, currency))}</td>
                            </tr>
                            <tr>
                              <td style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#5b667c;">Shipping</td>
                              <td align="right" style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#16233d;white-space:nowrap;">${escapeHtml(shippingLabel)}</td>
                            </tr>
                            <tr>
                              <td style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#5b667c;">Tax</td>
                              <td align="right" style="padding:5px 0;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.4;color:#16233d;white-space:nowrap;">${escapeHtml(formatMoney(order.tax, currency))}</td>
                            </tr>
                            <tr>
                              <td colspan="2" style="padding:7px 0 0;border-top:1px solid #e4dfd2;font-size:1px;line-height:1px;">&nbsp;</td>
                            </tr>
                            <tr>
                              <td style="padding:8px 0 0;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:16px;font-weight:700;line-height:1.3;color:#081226;">Total</td>
                              <td align="right" style="padding:8px 0 0;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:18px;font-weight:700;line-height:1.3;color:#081226;white-space:nowrap;">${escapeHtml(total)}</td>
                            </tr>
                          </table>
                          <div style="padding-top:8px;text-align:right;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:11px;line-height:1.4;color:#8a93a5;">Amounts in ${escapeHtml(currency)}</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Shipping address -->
                <tr>
                  <td style="padding:28px 0 8px;font-family:'Outfit','Segoe UI',Arial,sans-serif;font-size:12px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#7b8497;">Shipping address</td>
                </tr>
                <tr>
                  <td>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="padding:16px 18px;background-color:#f8f6f1;border:1px solid #ece6d8;border-radius:10px;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.65;color:#16233d;">
                          ${addressLinesHtml}
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <tr>
                  <td style="padding-top:16px;font-family:'Work Sans','Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.6;color:#6b768c;">
                    ${paymentText}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td class="email-footer" style="padding:22px 32px 26px;border-top:1px solid #efe9dc;background-color:#fbfaf6;border-radius:0 0 14px 14px;font-family:'Work Sans','Segoe UI',Arial,sans-serif;">
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4d5a72;">
                Questions about your order? Reply to this email or contact
                <a href="mailto:${SUPPORT_EMAIL}" style="color:#8a6a28;text-decoration:underline;">${SUPPORT_EMAIL}</a>.
              </p>
              <p style="margin:0 0 14px;font-size:13px;line-height:1.6;color:#4d5a72;">
                <a href="${escapeHtml(`${baseUrl}/account/orders`)}" style="color:#8a6a28;font-weight:600;text-decoration:none;">View your orders</a>
                &nbsp;&middot;&nbsp;
                <a href="${escapeHtml(baseUrl)}" style="color:#8a6a28;font-weight:600;text-decoration:none;">Visit PickMyProducts.com</a>
              </p>
              <p style="margin:0;font-size:11px;line-height:1.6;color:#8a93a5;">
                You received this email because you placed an order at PickMyProducts.com.<br />
                &copy; ${year} PickMyProducts.com. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines: string[] = [
    "PICKMYPRODUCTS.COM",
    "",
    "ORDER CONFIRMED",
    "Thanks for your order! We've received your payment and are getting it ready.",
    "",
    ...(orderNumber ? [`Order number: ${orderNumber}`] : []),
    ...(orderDate ? [`Order date: ${orderDate}`] : []),
    "",
    "ORDER SUMMARY",
  ];

  if (items.length) {
    for (const item of items) {
      const qtyNumber = Number(item.qty);
      const qty = Number.isFinite(qtyNumber) && qtyNumber > 0 ? qtyNumber : 1;
      const size = String(item.size || "").trim();
      const lineTotalValue =
        item.lineTotal !== undefined && item.lineTotal !== null
          ? item.lineTotal
          : toAmount(item.price) * qty;
      textLines.push(
        `${singleLine(item.name) || "Product"}${size ? ` (Size: ${size})` : ""}`,
        `  Qty ${qty} x ${formatMoney(item.price, currency)}  ${formatMoney(lineTotalValue, currency)}`
      );
    }
  } else {
    textLines.push("No item details are attached to this order.");
  }

  textLines.push(
    "",
    `Subtotal: ${formatMoney(order.subtotal, currency)}`,
    `Shipping: ${shippingLabel}`,
    `Tax: ${formatMoney(order.tax, currency)}`,
    `Total: ${total} (${currency})`,
    "",
    "SHIPPING ADDRESS"
  );

  if (addressLines.length) {
    for (const line of addressLines) textLines.push(line.text);
  } else {
    textLines.push(
      "Your shipping address was not included with this order. Please reply to this email if anything looks wrong."
    );
  }

  textLines.push(
    "",
    method ? `Payment received - Paid with ${method}` : "Payment received",
    "",
    `Questions about your order? Reply to this email or contact ${SUPPORT_EMAIL}.`,
    `View your orders: ${baseUrl}/account/orders`,
    baseUrl,
    "",
    `Copyright ${year} PickMyProducts.com. All rights reserved.`
  );

  return { subject, html, text: textLines.join("\n") };
}

/**
 * Send the confirmation for a paid order. Never throws: returns
 * `{ sent: false }` with a reason so the checkout route can carry on.
 */
export async function sendOrderConfirmationEmail(
  order: OrderEmailOrder,
  options: { idempotencyKey?: string } = {}
): Promise<OrderEmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const label = singleLine(order.orderNumber) || String(order.id ?? "unknown");

  if (!apiKey) {
    console.warn(
      `[order-email] RESEND_API_KEY is not configured; skipped confirmation for order ${label}.`
    );
    return { sent: false, skipped: "RESEND_API_KEY is not configured" };
  }

  const to = String(order.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(to)) {
    console.warn(
      `[order-email] Order ${label} has no usable customer email; skipped confirmation.`
    );
    return { sent: false, skipped: "Order has no customer email" };
  }

  const from = process.env.EMAIL_FROM?.trim() || DEFAULT_FROM;
  const replyTo = process.env.EMAIL_REPLY_TO?.trim() || DEFAULT_REPLY_TO;
  const message = buildOrderConfirmationEmail(order);

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        // Resend deduplicates retries with the same key, so a double-submitted
        // capture cannot deliver two copies of the same receipt. Manual
        // resends pass a fresh key so they are actually delivered.
        "Idempotency-Key":
          options.idempotencyKey || `order-confirmation-${label}`,
      },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: replyTo,
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const detail =
        data?.message || data?.error || `Resend returned HTTP ${response.status}`;
      console.error(
        `[order-email] Resend rejected confirmation for order ${label}: ${detail}`
      );
      return { sent: false, error: String(detail) };
    }

    console.log(
      `[order-email] Sent confirmation for order ${label} (Resend id ${data?.id || "unknown"}).`
    );
    return { sent: true, id: data?.id ? String(data.id) : undefined };
  } catch (error: any) {
    const detail = error?.message || String(error);
    console.error(
      `[order-email] Could not send confirmation for order ${label}: ${detail}`
    );
    return { sent: false, error: detail };
  }
}
