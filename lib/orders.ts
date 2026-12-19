import type { Payload } from "payload";
import { getCartTotals } from "./pricing";

/** Most units of a single product a customer may put in one order. */
export const MAX_LINE_QTY = 99;
/** Most distinct products a single order may contain. */
export const MAX_CART_LINES = 50;

/**
 * A problem with the submitted cart. `status` is the HTTP status the payment
 * route should answer with, so bad input never surfaces as a 500.
 */
export class CartError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "CartError";
    this.status = status;
  }
}

/** `PMP-<base36 time>-<random>`, unique enough to quote over email. */
export function createOrderNumber(): string {
  const stamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PMP-${stamp}-${random}`;
}

/**
 * Test orders are marked in their order number as well as by
 * `payment.provider = "test"`, so they are easy to spot and clean up without
 * being confused with real customer orders.
 */
export function createTestOrderNumber(): string {
  const stamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `TEST-${stamp}-${random}`;
}

export type ResolvedLine = {
  product: string | number;
  name: string;
  size: string;
  price: number;
  qty: number;
  lineTotal: number;
  cjPid: string;
  cjSku: string;
};

export type ResolvedCart = {
  lines: ResolvedLine[];
  totals: {
    subtotal: number;
    shipping: number;
    tax: number;
    total: number;
  };
};

type RawCartItem = {
  id?: unknown;
  productId?: unknown;
  qty?: unknown;
  quantity?: unknown;
  size?: unknown;
};

function asKey(value: unknown): string {
  return String(value ?? "").trim();
}

/**
 * Validate a cart coming from the browser and re-price it from the database.
 *
 * Prices always come from Payload, never from the client, so a tampered cart
 * cannot change what is charged. Quantities are clamped to whole numbers
 * between 1 and `MAX_LINE_QTY`; duplicates of the same product and size are
 * merged instead of being charged as separate lines.
 */
export async function resolveCart(
  payload: Payload,
  rawItems: unknown
): Promise<ResolvedCart> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new CartError("Cart items are required.");
  }
  if (rawItems.length > MAX_CART_LINES) {
    throw new CartError(
      `An order can contain at most ${MAX_CART_LINES} different products.`
    );
  }

  // product id + size -> quantity, so the same product in two sizes stays two
  // lines while a double-submitted line is merged.
  const quantities = new Map<string, { id: string; size: string; qty: number }>();

  for (const raw of rawItems) {
    const item = (raw ?? {}) as RawCartItem;
    const id = asKey(item.id ?? item.productId);
    if (!id) {
      throw new CartError("A cart item is missing its product id.");
    }

    const qty = Number(item.qty ?? item.quantity ?? 1);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new CartError(
        "Each cart item needs a whole quantity of at least 1."
      );
    }

    const size = typeof item.size === "string" ? item.size.trim() : "";
    const key = `${id}|${size}`;
    const existing = quantities.get(key);
    const merged = (existing?.qty ?? 0) + qty;

    if (merged > MAX_LINE_QTY) {
      throw new CartError(
        `You can order at most ${MAX_LINE_QTY} of a single product.`
      );
    }

    quantities.set(key, { id, size, qty: merged });
  }

  const entries = Array.from(quantities.values());
  const uniqueIds = Array.from(new Set(entries.map((entry) => entry.id)));
  const lookupIds: Array<string | number> = uniqueIds.map((id) =>
    Number.isFinite(Number(id)) ? Number(id) : id
  );

  const found = await payload.find({
    collection: "products",
    where: { id: { in: lookupIds } },
    limit: lookupIds.length,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  });

  const products = new Map<string, any>();
  for (const doc of found.docs as any[]) {
    products.set(String(doc.id), doc);
  }

  const lines: ResolvedLine[] = [];

  for (const entry of entries) {
    const product = products.get(entry.id);
    if (!product) {
      throw new CartError(
        "One of the products in your cart is no longer available. Please remove it and try again.",
        409
      );
    }

    const price = Number(product.price);
    if (!Number.isFinite(price) || price <= 0) {
      throw new CartError(
        `"${product.name}" cannot be ordered right now. Please try again later.`,
        409
      );
    }

    lines.push({
      product: product.id,
      name: String(product.name || "Product"),
      size: entry.size,
      price: Number(price.toFixed(2)),
      qty: entry.qty,
      lineTotal: Number((price * entry.qty).toFixed(2)),
      cjPid: String(product.cjPid || ""),
      cjSku: String(product.cjSku || ""),
    });
  }

  return { lines, totals: getCartTotals(lines) };
}

export type PayerDetails = {
  email?: string;
  name?: string;
  address?: {
    name?: string;
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    countryCode?: string;
    phone?: string;
  };
};

/**
 * Store the cart as a pending order before the payment provider is called, so
 * an abandoned or failed checkout still leaves a record of what was attempted.
 */
export async function createPendingOrder(
  payload: Payload,
  {
    cart,
    provider = "paypal",
    customerId,
    email,
    shippingAddress,
  }: {
    cart: ResolvedCart;
    provider?: string;
    customerId?: string | number | null;
    email?: string | null;
    shippingAddress?: PayerDetails["address"] | null;
  }
): Promise<any> {
  return payload.create({
    collection: "orders" as any,
    overrideAccess: true,
    data: {
      status: "pending",
      email: email || undefined,
      customer: customerId || undefined,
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
      payment: { provider },
      shippingAddress: shippingAddress || undefined,
      fulfillment: { status: "unfulfilled" },
    } as any,
  });
}

export async function findOrderByPaypalOrderId(
  payload: Payload,
  paypalOrderId: string
): Promise<any | null> {
  const result = await payload.find({
    collection: "orders" as any,
    where: { "payment.paypalOrderId": { equals: paypalOrderId } },
    limit: 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  });
  return (result.docs?.[0] as any) ?? null;
}

export async function attachPaypalOrder(
  payload: Payload,
  orderId: string | number,
  paypalOrderId: string,
  provider?: string
): Promise<void> {
  await payload.update({
    collection: "orders" as any,
    id: orderId,
    overrideAccess: true,
    data: {
      payment: {
        provider: provider || "paypal",
        paypalOrderId,
      },
    } as any,
  });
}

/** Record a failed attempt without losing the order or its cart. */
export async function recordPaymentError(
  payload: Payload,
  order: any,
  message: string
): Promise<void> {
  try {
    await payload.update({
      collection: "orders" as any,
      id: order.id,
      overrideAccess: true,
      data: {
        payment: {
          ...(order.payment || {}),
          lastError: message.slice(0, 2000),
        },
      } as any,
    });
  } catch (error) {
    console.error(`Could not record payment error for order ${order.id}:`, error);
  }
}

/**
 * Mark an order paid from a PayPal capture.
 *
 * The captured amount is compared with the stored total; a mismatch is flagged
 * for the admin instead of being silently accepted.
 */
export async function markOrderPaid(
  payload: Payload,
  order: any,
  capture: {
    captureId: string;
    amount: number | null;
    currency: string | null;
    payer: PayerDetails;
  }
): Promise<any> {
  const total = Number(order.total) || 0;
  const mismatch =
    capture.amount === null ||
    Math.abs(capture.amount - total) > 0.01 ||
    (capture.currency !== null && capture.currency !== (order.currency || "USD"));

  if (mismatch) {
    console.error(
      `Order ${order.orderNumber}: captured ${capture.currency} ${capture.amount} but expected ${order.currency} ${total}`
    );
  }

  // Keep whatever the checkout already stored and fill only the gaps from
  // PayPal. Overwriting wholesale would blank a typed-in address.
  const stored = order.shippingAddress || {};
  const captured = capture.payer.address || {};
  const shippingAddress = {
    name: stored.name || capture.payer.name || captured.name,
    line1: stored.line1 || captured.line1,
    line2: stored.line2 || captured.line2,
    city: stored.city || captured.city,
    state: stored.state || captured.state,
    postalCode: stored.postalCode || captured.postalCode,
    countryCode: stored.countryCode || captured.countryCode,
    phone: stored.phone || captured.phone,
  };
  const hasAddress = Boolean(
    shippingAddress.line1 ||
      shippingAddress.city ||
      shippingAddress.phone ||
      shippingAddress.name
  );

  return payload.update({
    collection: "orders" as any,
    id: order.id,
    overrideAccess: true,
    data: {
      status: "paid",
      email: order.email || capture.payer.email || undefined,
      payment: {
        ...(order.payment || {}),
        paypalCaptureId: capture.captureId,
        capturedAmount: capture.amount ?? undefined,
        paidAt: new Date().toISOString(),
        lastError: null,
        amountMismatch: mismatch,
      },
      ...(hasAddress ? { shippingAddress } : {}),
    } as any,
  });
}

/** Pull the first capture and the payer out of a PayPal capture response. */
export function readPaypalCapture(captureData: any): {
  captureId: string;
  amount: number | null;
  currency: string | null;
  payer: PayerDetails;
  customId: string | null;
} {
  const unit = captureData?.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];

  const amountValue = capture?.amount?.value ?? unit?.amount?.value;
  const parsedAmount = Number(amountValue);

  const payer = captureData?.payer || {};
  // With shipping_preference GET_FROM_FILE PayPal returns the delivery address
  // on the purchase unit. The payer object only carries a country.
  const shipping = unit?.shipping || {};
  const phone =
    payer?.phone?.phone_number?.national_number ||
    shipping?.phone_number?.national_number ||
    undefined;
  const address = shipping.address || payer.address;
  const payerName =
    shipping.name?.full_name ||
    [payer.name?.given_name, payer.name?.surname].filter(Boolean).join(" ") ||
    undefined;

  return {
    captureId: String(capture?.id || ""),
    amount: Number.isFinite(parsedAmount) ? parsedAmount : null,
    currency: capture?.amount?.currency_code || unit?.amount?.currency_code || null,
    customId: unit?.custom_id ? String(unit.custom_id) : null,
    payer: {
      email: payer.email_address || undefined,
      name: payerName,
      address: address
        ? {
            line1: address.address_line_1,
            line2: address.address_line_2,
            city: address.admin_area_2,
            state: address.admin_area_1,
            postalCode: address.postal_code,
            countryCode: address.country_code,
            phone,
          }
        : undefined,
    },
  };
}
