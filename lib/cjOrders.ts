import type { Payload } from "payload";
import { fetchCjProductDetail, type CjProductDetail } from "./cjDetails";
import { buildVariantLabels } from "./cjVariants";
import { getCjAccessToken } from "./cjSync";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/** Default placeholder shipping details for sandbox-only test orders. */
export const DEFAULT_CJ_SANDBOX_SHIPPING = {
  name: "Test Customer",
  line1: "123 Test Street",
  line2: "",
  city: "Test City",
  state: "CA",
  postalCode: "90001",
  countryCode: "US",
  phone: "5555555555",
};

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

function cleanText(value: unknown, max = 500): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function normalizeCountryCode(value: unknown, fallback = ""): string {
  const raw = cleanText(value, 80);
  if (!raw) return fallback;
  if (/^[a-zA-Z]{2}$/.test(raw)) return raw.toUpperCase();
  return COUNTRY_CODES[raw.toLowerCase()] || fallback;
}

function countryName(code: string): string {
  try {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(code) || code;
  } catch {
    return code;
  }
}

type PickedVariant = {
  pid: string;
  vid?: string;
  sku?: string;
  variantKey?: string;
  variantNameEn?: string;
  productName?: string;
  selectedBy:
    | "explicit-vid"
    | "size"
    | "product-sku"
    | "single-variant"
    | "first-variant";
};

function variantHaystack(
  variant: CjProductDetail["variants"] extends Array<infer T> ? T : never
): string {
  return `${variant.variantKey || ""} ${variant.variantNameEn || ""}`.toLowerCase();
}

function variantIdOf(variant: any): string {
  return cleanText(variant?.vid || variant?.variantId, 80);
}

function variantMatchesSize(
  variant: CjProductDetail["variants"] extends Array<infer T> ? T : never,
  size: string
): boolean {
  const haystack = variantHaystack(variant);
  if (haystack.includes(size)) return true;
  // Match whole option tokens such as "black-m" or "m / red" without
  // letting "s" match every word.
  return haystack
    .split(/[-/,|_;()\s]+/)
    .filter(Boolean)
    .some((part) => part === size);
}

function variantLabel(variant: any): string {
  return (
    cleanText(
      variant?.variantKey ||
        variant?.variantNameEn ||
        variant?.variantSku ||
        variantIdOf(variant),
      100
    ) || "unnamed"
  );
}

type VariantPickResult = { variant?: PickedVariant; error?: string };

function pickCjVariant(
  detail: CjProductDetail,
  pid: string,
  options: {
    size?: string;
    explicitVid?: string;
    productSku?: string;
    strict?: boolean;
  }
): VariantPickResult {
  const variants = Array.isArray(detail.variants) ? detail.variants : [];

  const makeVariant = (
    variant: any | undefined,
    vidOverride: string | undefined,
    selectedBy: PickedVariant["selectedBy"]
  ): PickedVariant => ({
    pid,
    vid: vidOverride || variantIdOf(variant) || undefined,
    sku: cleanText(variant?.variantSku, 100) || undefined,
    variantKey: cleanText(variant?.variantKey, 200) || undefined,
    variantNameEn: cleanText(variant?.variantNameEn, 200) || undefined,
    productName: cleanText(detail.productNameEn, 200) || undefined,
    selectedBy,
  });

  if (options.explicitVid) {
    const matched = variants.find(
      (variant) => variantIdOf(variant) === options.explicitVid
    );
    if (options.strict && variants.length > 0 && !matched) {
      return {
        error: `CJ variant "${options.explicitVid}" was not found on product ${pid}.`,
      };
    }
    return {
      variant: makeVariant(matched, options.explicitVid, "explicit-vid"),
    };
  }

  if (variants.length === 0) {
    return { error: `CJ product ${pid} has no variants to choose from.` };
  }

  const selection = cleanText(options.size, 200).toLowerCase();
  const productSku = cleanText(options.productSku, 100).toLowerCase();
  const labels = buildVariantLabels(variants);

  let selected: (typeof variants)[number] | undefined;
  let selectedBy: PickedVariant["selectedBy"] = "first-variant";

  if (selection) {
    // The storefront lists each CJ variant by its full option label (for
    // example "Black-XXL" or a colour-only name). Match that exact label first
    // so multi-option products resolve to the right variant.
    const optionMatches = variants.filter(
      (_variant, index) => labels[index].toLowerCase() === selection
    );
    if (optionMatches.length === 1) {
      selected = optionMatches[0];
      selectedBy = "size";
    }
  }

  if (!selected && selection) {
    // Older carts/orders stored just a simple size such as "M" or "XXL".
    const sizeMatches = variants.filter((variant) =>
      variantMatchesSize(variant, selection)
    );
    if (sizeMatches.length === 1 || (!options.strict && sizeMatches.length > 1)) {
      selected = sizeMatches[0];
      selectedBy = "size";
    } else if (options.strict && sizeMatches.length > 1) {
      return {
        error: `Size "${options.size}" matches ${sizeMatches.length} variants on CJ product ${pid} (${sizeMatches
          .map(variantLabel)
          .join(", ")}); refusing to guess for a real order.`,
      };
    } else if (!selected && options.strict && variants.length > 1) {
      return {
        error: `Selected option "${options.size}" does not match any CJ variant on product ${pid}; ${variants.length} variants are available (${labels
          .slice(0, 8)
          .join(", ")}). Refusing to guess for a real order.`,
      };
    }
  }

  if (!selected && productSku) {
    const skuMatches = variants.filter(
      (variant) =>
        cleanText(variant.variantSku, 100).toLowerCase() === productSku
    );
    if (skuMatches.length === 1 || (!options.strict && skuMatches.length > 1)) {
      selected = skuMatches[0];
      selectedBy = "product-sku";
    } else if (options.strict && skuMatches.length > 1) {
      return {
        error: `SKU "${options.productSku}" matches ${skuMatches.length} variants on CJ product ${pid}; refusing to guess for a real order.`,
      };
    }
  }

  if (!selected) {
    if (options.strict && variants.length > 1) {
      return {
        error: `No CJ variant matched ${
          options.size ? `option "${options.size}"` : "any selected option"
        } for CJ product ${pid}; ${variants.length} variants are available (${labels
          .slice(0, 8)
          .join(", ")}). Refusing to guess for a real order.`,
      };
    }
    selected = variants[0];
    selectedBy = variants.length === 1 ? "single-variant" : "first-variant";
  }

  const vid = variantIdOf(selected);
  const sku = cleanText(selected.variantSku, 100);
  if (!vid && !sku) {
    return {
      error: `CJ product ${pid} has no usable variant (no vid or SKU).`,
    };
  }

  return { variant: makeVariant(selected, undefined, selectedBy) };
}

export type CjOrderStage =
  | "auth"
  | "address"
  | "variant"
  | "createOrderV2"
  | "guard";

export type CjOrderResult = {
  success: boolean;
  orderId?: string;
  orderNumber?: string;
  logisticsMiss?: boolean;
  chosenVariants?: PickedVariant[];
  cjDetail?: {
    orderId?: string;
    orderNum?: string;
    orderStatus?: string;
    isSandbox?: number | string | boolean;
    cjOrderCode?: string;
    logisticName?: string;
    trackNumber?: string | null;
  } | null;
  cjRequest?: Record<string, unknown>;
  error?: string;
  warning?: string;
  stage?: CjOrderStage;
  cjResponse?: unknown;
  payType?: number;
  isSandbox?: number;
};

export type CjSandboxOrderOptions = {
  /** Explicit CJ variant id. Useful when testing a product with several variants. */
  vid?: string;
  logisticName?: string;
  fromCountryCode?: string;
  phone?: string;
};

export type CjFulfillmentOptions = CjSandboxOrderOptions & {
  /** Override the real-order CJ payment mode (2 = balance auto-pay, 3 = create only). */
  payType?: number;
};

type SubmitCjOrderOptions = CjFulfillmentOptions & {
  mode: "sandbox" | "real";
  /**
   * Enforce the same strict variant/address checks as a real order even when
   * submitting to CJ's sandbox (`isSandbox: 1`). Real orders are always strict;
   * legacy sandbox test orders stay relaxed unless this is set.
   */
  strict?: boolean;
};

async function fetchCjOrderDetail(
  accessToken: string,
  orderId: string
): Promise<CjOrderResult["cjDetail"]> {
  try {
    const response = await fetch(
      `${CJ_BASE}/shopping/order/getOrderDetail?orderId=${encodeURIComponent(
        orderId
      )}`,
      {
        method: "GET",
        headers: {
          "CJ-Access-Token": accessToken,
          "access-token": accessToken,
          "Content-Type": "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.code !== 200 || !data?.data) return null;
    const detail = data.data;
    return {
      orderId: detail.orderId ? String(detail.orderId) : undefined,
      orderNum: detail.orderNum ? String(detail.orderNum) : undefined,
      orderStatus: detail.orderStatus ? String(detail.orderStatus) : undefined,
      isSandbox: detail.isSandbox,
      cjOrderCode: detail.cjOrderCode ? String(detail.cjOrderCode) : undefined,
      logisticName: detail.logisticName ? String(detail.logisticName) : undefined,
      trackNumber: detail.trackNumber ?? null,
    };
  } catch {
    return null;
  }
}

function resolveRealPayType(override?: number): number {
  const configured = Number(process.env.CJ_ORDER_PAY_TYPE);
  const candidate = Number.isInteger(override)
    ? Number(override)
    : Number.isInteger(configured)
    ? configured
    : 2;

  // 2 = pay from CJ balance automatically. 3 = create the order only (pay
  // manually in CJ). 1 (hosted page payment) is deprecated by CJ.
  if (candidate === 2 || candidate === 3) return candidate;
  return 2;
}

async function loadLinkedCustomer(
  payload: Payload,
  order: any
): Promise<any | null> {
  const reference =
    typeof order?.customer === "object" && order.customer
      ? order.customer.id
      : order?.customer;
  if (!reference) return null;
  try {
    return await payload.findByID({
      collection: "customers" as any,
      id: reference,
      depth: 0,
      overrideAccess: true,
    });
  } catch {
    return null;
  }
}

async function recordFulfillmentFailure(
  payload: Payload,
  order: any,
  stage: CjOrderStage | undefined,
  errorMessage: string
): Promise<void> {
  const message = `${stage ? `[${stage}] ` : ""}${errorMessage}`.slice(0, 2000);
  try {
    await payload.update({
      collection: "orders" as any,
      id: order.id,
      overrideAccess: true,
      data: {
        fulfillment: {
          ...(order.fulfillment || {}),
          status: "failed",
          error: message,
          lastAttemptAt: new Date().toISOString(),
        },
      } as any,
    });
  } catch (error) {
    console.error(
      `Could not record CJ fulfillment failure for order ${
        order.orderNumber || order.id
      }:`,
      error
    );
  }
}

/**
 * Shared CJ createOrderV2 submission for both sandbox test orders and real
 * paid orders. Callers choose the mode; sandbox mode can never charge a
 * balance or ship anything.
 */
async function submitCjOrder(
  payload: Payload,
  order: any,
  options: SubmitCjOrderOptions
): Promise<CjOrderResult> {
  const isSandbox = options.mode === "sandbox";
  const strict = options.strict ?? !isSandbox;
  // Placeholder shipping details are only for the legacy relaxed test-order
  // path. Sandbox checkouts with a real buyer payload validate like live orders.
  const useSandboxDefaults = isSandbox && !strict;
  const apiKey = process.env.CJ_API_KEY?.trim();
  if (!apiKey) {
    return {
      success: false,
      stage: "auth",
      error:
        "CJ_API_KEY is not configured. Add it in Vercel (and redeploy) to submit orders to CJ.",
    };
  }

  try {
    let accessToken: string;
    try {
      accessToken = await getCjAccessToken(apiKey);
    } catch (error: any) {
      return {
        success: false,
        stage: "auth",
        error: error?.message || "CJ authentication failed.",
      };
    }

    const items = Array.isArray(order.items) ? order.items : [];
    if (items.length === 0) {
      return {
        success: false,
        stage: "variant",
        error: isSandbox
          ? "The test order has no line items to send to CJ."
          : "The order has no line items to send to CJ.",
      };
    }

    const products: Array<Record<string, unknown>> = [];
    const chosenVariants: PickedVariant[] = [];
    const detailCache = new Map<string, CjProductDetail>();

    for (const item of items) {
      let pid = cleanText(item.cjPid, 100);
      let productSku = cleanText(item.cjSku, 100);

      if (!pid) {
        const productId =
          typeof item.product === "object" && item.product
            ? item.product.id
            : item.product;
        if (productId) {
          try {
            const product = await payload.findByID({
              collection: "products",
              id: productId,
              depth: 0,
              overrideAccess: true,
            });
            pid = cleanText((product as any)?.cjPid, 100);
            productSku = productSku || cleanText((product as any)?.cjSku, 100);
          } catch {
            // Fall through to the helpful error below.
          }
        }
      }

      if (!pid) {
        return {
          success: false,
          stage: "variant",
          error: `"${item.name || "Product"}" has no CJ product id (cjPid); it cannot be sent to CJ.`,
        };
      }

      let detail = detailCache.get(pid);
      if (!detail) {
        try {
          detail = await fetchCjProductDetail(accessToken, pid);
          detailCache.set(pid, detail);
        } catch (error: any) {
          return {
            success: false,
            stage: "variant",
            error: `Could not load CJ product ${pid}: ${
              error?.message || String(error)
            }`,
          };
        }
      }

      const pick = pickCjVariant(detail, pid, {
        size: item.size ? String(item.size) : undefined,
        explicitVid: items.length === 1 ? options.vid : undefined,
        productSku,
        strict,
      });

      if (!pick.variant) {
        return {
          success: false,
          stage: "variant",
          error: pick.error || `CJ product ${pid} has no usable variant.`,
        };
      }

      const variant = pick.variant;
      chosenVariants.push(variant);

      const line: Record<string, unknown> = {
        quantity: Math.max(1, Math.floor(Number(item.qty) || 1)),
        storeLineItemId: `pmp-line-${String(item.id || chosenVariants.length).slice(
          0,
          20
        )}`,
      };
      if (variant.vid) line.vid = variant.vid;
      if (variant.sku) line.sku = variant.sku;
      if (variant.variantKey || variant.variantNameEn) {
        line.variantOptions = variant.variantKey || variant.variantNameEn;
      }
      products.push(line);
    }

    const address = order.shippingAddress || {};
    const linkedCustomer = useSandboxDefaults
      ? null
      : await loadLinkedCustomer(payload, order);

    let shipping: {
      name: string;
      line1: string;
      line2: string;
      city: string;
      state: string;
      postalCode: string;
      countryCode: string;
      phone: string;
    };
    let shippingEmail: string;

    if (useSandboxDefaults) {
      const countryCode =
        normalizeCountryCode(address.countryCode) ||
        DEFAULT_CJ_SANDBOX_SHIPPING.countryCode;
      shipping = {
        name: cleanText(address.name, 80) || DEFAULT_CJ_SANDBOX_SHIPPING.name,
        line1:
          cleanText(address.line1, 300) || DEFAULT_CJ_SANDBOX_SHIPPING.line1,
        line2: cleanText(address.line2, 300),
        city: cleanText(address.city, 80) || DEFAULT_CJ_SANDBOX_SHIPPING.city,
        state:
          cleanText(address.state, 80) || DEFAULT_CJ_SANDBOX_SHIPPING.state,
        postalCode:
          cleanText(address.postalCode, 30) ||
          DEFAULT_CJ_SANDBOX_SHIPPING.postalCode,
        countryCode,
        phone:
          cleanText(options.phone, 30) ||
          cleanText(address.phone, 30) ||
          DEFAULT_CJ_SANDBOX_SHIPPING.phone,
      };
      shippingEmail = cleanText(order.email, 100);
    } else {
      const customerName = linkedCustomer
        ? [(linkedCustomer as any).firstName, (linkedCustomer as any).lastName]
            .filter(Boolean)
            .join(" ")
            .trim() ||
          cleanText((linkedCustomer as any).name, 120)
        : "";
      shipping = {
        name: cleanText(address.name, 80) || customerName,
        line1: cleanText(address.line1, 300),
        line2: cleanText(address.line2, 300),
        city: cleanText(address.city, 80),
        state: cleanText(address.state, 80),
        postalCode: cleanText(address.postalCode, 30),
        countryCode: normalizeCountryCode(address.countryCode),
        phone:
          cleanText(options.phone, 30) ||
          cleanText(address.phone, 30) ||
          cleanText((linkedCustomer as any)?.phone, 30),
      };
      shippingEmail = cleanText(
        order.email || (linkedCustomer as any)?.email,
        100
      );

      const missing: string[] = [];
      if (!shipping.name) missing.push("name");
      if (!shipping.line1) missing.push("street");
      if (!shipping.city) missing.push("city");
      if (!shipping.state) missing.push("state");
      if (!shipping.postalCode) missing.push("postal code");
      if (!shipping.countryCode) missing.push("country code");
      if (!shipping.phone) missing.push("phone");
      if (!shippingEmail) missing.push("email");
      if (missing.length > 0) {
        return {
          success: false,
          stage: "address",
          error: `Shipping details are incomplete for CJ: missing ${missing.join(
            ", "
          )}. Update the order or the customer account and retry.`,
        };
      }
    }

    // Real paid orders default to payType 2 (CJ balance auto-payment), which
    // confirms and pays the order in one call. Sandbox test orders always use
    // payType 3 with isSandbox 1 so they can never charge or ship anything.
    const payType = isSandbox ? 3 : resolveRealPayType(options.payType);
    const cjRequest = {
      orderNumber: cleanText(order.orderNumber, 100),
      shippingZip: shipping.postalCode,
      shippingCountry: countryName(shipping.countryCode),
      shippingCountryCode: shipping.countryCode,
      shippingProvince: shipping.state,
      shippingCity: shipping.city,
      shippingCounty: "",
      shippingPhone: shipping.phone,
      shippingCustomerName: shipping.name,
      shippingAddress: shipping.line1,
      shippingAddress2: shipping.line2,
      email: shippingEmail,
      remark: isSandbox
        ? "PickMyProducts sandbox test order (no real charge)"
        : `PickMyProducts order ${cleanText(order.orderNumber, 100)}`,
      payType,
      isSandbox: isSandbox ? 1 : 0,
      logisticName:
        cleanText(options.logisticName, 50) || "CJPacket Ordinary",
      fromCountryCode:
        normalizeCountryCode(options.fromCountryCode, "CN") || "CN",
      platform: "Api",
      products,
    };

    const response = await fetch(
      `${CJ_BASE}/shopping/order/createOrderV2`,
      {
        method: "POST",
        headers: {
          "CJ-Access-Token": accessToken,
          "access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(cjRequest),
        cache: "no-store",
        signal: AbortSignal.timeout(35_000),
      }
    );

    const responseText = await response.text();
    let data: any = null;
    try {
      data = JSON.parse(responseText);
    } catch {
      data = null;
    }

    if (
      !response.ok ||
      !data ||
      data.code !== 200 ||
      data.result === false ||
      !data.data?.orderId
    ) {
      return {
        success: false,
        stage: "createOrderV2",
        error:
          data?.message || `CJ createOrderV2 returned HTTP ${response.status}`,
        cjRequest,
        cjResponse: data ?? responseText.slice(0, 1000),
      };
    }

    const orderId = String(data.data.orderId);
    const logisticsMiss = Boolean(data.data.logisticsMiss);

    let saveWarning: string | undefined;
    try {
      await payload.update({
        collection: "orders" as any,
        id: order.id,
        overrideAccess: true,
        data: {
          fulfillment:
            isSandbox && !strict
              ? {
                  ...(order.fulfillment || {}),
                  status: "submitted",
                  cjOrderId: orderId,
                }
              : {
                  ...(order.fulfillment || {}),
                  status: "submitted",
                  cjOrderId: orderId,
                  error: null,
                  lastAttemptAt: new Date().toISOString(),
                },
        } as any,
      });
    } catch (error: any) {
      // CJ already created the order; report success with the id so the admin
      // can reconcile instead of retrying and creating a duplicate.
      saveWarning = `CJ order ${orderId} was created, but the local order could not be updated: ${
        error?.message || String(error)
      }`;
      console.error(saveWarning, error);
    }

    const cjDetail = await fetchCjOrderDetail(accessToken, orderId);

    return {
      success: true,
      orderId,
      orderNumber: data.data.orderNumber
        ? String(data.data.orderNumber)
        : undefined,
      logisticsMiss,
      chosenVariants,
      cjDetail,
      cjRequest,
      payType,
      isSandbox: isSandbox ? 1 : 0,
      ...(saveWarning ? { warning: saveWarning } : {}),
    };
  } catch (error: any) {
    console.error("CJ order submission error:", error);
    return {
      success: false,
      stage: "createOrderV2",
      error: error?.message || String(error),
    };
  }
}

/**
 * Create a CJ sandbox order for a test order. `isSandbox` is hard-coded to 1
 * here and `payType` to 3, so this function can never place a real paid order
 * or trigger real fulfillment. It only creates the order in CJ (status
 * CREATED); no balance is charged.
 */
export async function createCjSandboxOrder(
  payload: Payload,
  order: any,
  options: CjSandboxOrderOptions = {}
): Promise<CjOrderResult> {
  return submitCjOrder(payload, order, { ...options, mode: "sandbox" });
}

/**
 * Submit a paid real order to CJ for fulfillment.
 *
 * Real orders use isSandbox 0 and payType 2 (CJ balance auto-payment) by
 * default, configurable with CJ_ORDER_PAY_TYPE=2|3. Missing shipping details
 * and ambiguous multi-variant products are rejected instead of guessing, and
 * every failure is stored on the order (`fulfillment.status = "failed"`,
 * `fulfillment.error`, `fulfillment.lastAttemptAt`) so the admin can fix it and
 * retry with `/api/ops/fulfill-order`.
 */
export async function fulfillPaidOrderWithCj(
  payload: Payload,
  order: any,
  options: CjFulfillmentOptions = {}
): Promise<CjOrderResult> {
  if (!order) {
    return { success: false, stage: "guard", error: "Order is missing." };
  }
  if (order.payment?.provider === "test") {
    return {
      success: false,
      stage: "guard",
      error:
        "Test orders are never submitted to CJ for real fulfillment. Use the test-order route's cjSandbox option instead.",
    };
  }
  if (order.status !== "paid") {
    return {
      success: false,
      stage: "guard",
      error: `Order status is "${order.status || "unknown"}"; only paid orders can be fulfilled.`,
    };
  }

  const fulfillmentStatus = order.fulfillment?.status;
  if (
    fulfillmentStatus === "shipped" ||
    fulfillmentStatus === "delivered" ||
    (fulfillmentStatus === "submitted" && order.fulfillment?.cjOrderId)
  ) {
    return {
      success: false,
      stage: "guard",
      error: `Order is already ${fulfillmentStatus}${
        order.fulfillment?.cjOrderId
          ? ` (CJ order ${order.fulfillment.cjOrderId})`
          : ""
      }.`,
    };
  }

  // Sandbox PayPal checkouts must never create a real, chargeable CJ order.
  // Keep the same strict variant/address validation, but force CJ's sandbox
  // flag and payType 3 (create only) whenever PayPal is not in live mode.
  const paypalSandbox = process.env.PAYPAL_ENV !== "live";
  const result = await submitCjOrder(payload, order, {
    ...options,
    mode: paypalSandbox ? "sandbox" : "real",
    strict: true,
  });

  if (!result.success) {
    await recordFulfillmentFailure(
      payload,
      order,
      result.stage,
      result.error || "CJ fulfillment failed."
    );
  }

  return result;
}
