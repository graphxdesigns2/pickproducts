import type { Payload } from "payload";
import { fetchCjProductDetail, type CjProductDetail } from "./cjDetails";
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
  selectedBy: "explicit-vid" | "size" | "product-sku" | "first-variant";
};

function variantHaystack(variant: CjProductDetail["variants"] extends Array<infer T> ? T : never): string {
  return `${variant.variantKey || ""} ${variant.variantNameEn || ""}`.toLowerCase();
}

function variantIdOf(variant: any): string {
  return cleanText(variant?.vid || variant?.variantId, 80);
}

function pickCjVariant(
  detail: CjProductDetail,
  pid: string,
  options: { size?: string; explicitVid?: string; productSku?: string }
): PickedVariant | null {
  const variants = Array.isArray(detail.variants) ? detail.variants : [];

  if (options.explicitVid) {
    const matched = variants.find(
      (variant) => variantIdOf(variant) === options.explicitVid
    );
    return {
      pid,
      vid: options.explicitVid,
      sku: cleanText(matched?.variantSku, 100) || undefined,
      variantKey: cleanText(matched?.variantKey, 200) || undefined,
      variantNameEn: cleanText(matched?.variantNameEn, 200) || undefined,
      productName: cleanText(detail.productNameEn, 200) || undefined,
      selectedBy: "explicit-vid",
    };
  }

  if (variants.length === 0) return null;

  const size = cleanText(options.size, 100).toLowerCase();
  const productSku = cleanText(options.productSku, 100).toLowerCase();

  let selected: (typeof variants)[number] | undefined;
  let selectedBy: PickedVariant["selectedBy"] = "first-variant";

  if (productSku) {
    selected = variants.find(
      (variant) => cleanText(variant.variantSku, 100).toLowerCase() === productSku
    );
    if (selected) selectedBy = "product-sku";
  }

  if (!selected && size) {
    selected = variants.find((variant) => {
      const haystack = variantHaystack(variant);
      if (haystack.includes(size)) return true;
      // Match whole option tokens such as "black-m" or "m / red" without
      // letting "s" match every word.
      return haystack
        .split(/[-/,|_;()\s]+/)
        .filter(Boolean)
        .some((part) => part === size);
    });
    if (selected) selectedBy = "size";
  }

  if (!selected) selected = variants[0];

  const vid = variantIdOf(selected);
  const sku = cleanText(selected.variantSku, 100);
  if (!vid && !sku) return null;

  return {
    pid,
    vid: vid || undefined,
    sku: sku || undefined,
    variantKey: cleanText(selected.variantKey, 200) || undefined,
    variantNameEn: cleanText(selected.variantNameEn, 200) || undefined,
    productName: cleanText(detail.productNameEn, 200) || undefined,
    selectedBy,
  };
}

export type CjSandboxOrderOptions = {
  /** Explicit CJ variant id. Useful when testing a product with several variants. */
  vid?: string;
  logisticName?: string;
  fromCountryCode?: string;
  phone?: string;
};

export type CjSandboxOrderResult = {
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
  stage?: "auth" | "variant" | "createOrderV2";
  cjResponse?: unknown;
};

async function fetchCjOrderDetail(
  accessToken: string,
  orderId: string
): Promise<CjSandboxOrderResult["cjDetail"]> {
  try {
    const response = await fetch(
      `${CJ_BASE}/shopping/order/getOrderDetail?orderId=${encodeURIComponent(orderId)}`,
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

/**
 * Create a CJ sandbox order for a test order. `isSandbox` is always hard-coded
 * to 1 here and never taken from user input, so this function can never place a
 * real paid order or trigger real fulfillment. It only creates the order in CJ
 * (status CREATED); no balance is charged.
 */
export async function createCjSandboxOrder(
  payload: Payload,
  order: any,
  options: CjSandboxOrderOptions = {}
): Promise<CjSandboxOrderResult> {
  const apiKey = process.env.CJ_API_KEY?.trim();
  if (!apiKey) {
    return {
      success: false,
      stage: "auth",
      error:
        "CJ_API_KEY is not configured. Add it in Vercel (and redeploy) to create sandbox orders.",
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
        error: "The test order has no line items to send to CJ.",
      };
    }

    const products: Array<Record<string, unknown>> = [];
    const chosenVariants: PickedVariant[] = [];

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

      let detail: CjProductDetail;
      try {
        detail = await fetchCjProductDetail(accessToken, pid);
      } catch (error: any) {
        return {
          success: false,
          stage: "variant",
          error: `Could not load CJ product ${pid}: ${error?.message || String(error)}`,
        };
      }
      const variant = pickCjVariant(detail, pid, {
        size: item.size ? String(item.size) : undefined,
        explicitVid: items.length === 1 ? options.vid : undefined,
        productSku,
      });

      if (!variant) {
        return {
          success: false,
          stage: "variant",
          error: `CJ product ${pid} has no usable variant (no vid or SKU).`,
        };
      }

      chosenVariants.push(variant);

      const line: Record<string, unknown> = {
        quantity: Math.max(1, Math.floor(Number(item.qty) || 1)),
        storeLineItemId: `pmp-line-${String(item.id || chosenVariants.length).slice(0, 20)}`,
      };
      if (variant.vid) line.vid = variant.vid;
      if (variant.sku) line.sku = variant.sku;
      if (variant.variantKey || variant.variantNameEn) {
        line.variantOptions = variant.variantKey || variant.variantNameEn;
      }
      products.push(line);
    }

    const address = order.shippingAddress || {};
    const countryCode =
      normalizeCountryCode(address.countryCode) ||
      DEFAULT_CJ_SANDBOX_SHIPPING.countryCode;
    const shipping = {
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
        cleanText(options.phone, 30) || DEFAULT_CJ_SANDBOX_SHIPPING.phone,
    };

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
      email: cleanText(order.email, 100),
      remark: "PickMyProducts sandbox test order (no real charge)",
      // payType 3 creates the order only; isSandbox 1 is fixed here so this
      // endpoint can never place a real, chargeable CJ order.
      payType: 3,
      isSandbox: 1,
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
          data?.message ||
          `CJ createOrderV2 returned HTTP ${response.status}`,
        cjRequest,
        cjResponse: data ?? responseText.slice(0, 1000),
      };
    }

    const orderId = String(data.data.orderId);
    const logisticsMiss = Boolean(data.data.logisticsMiss);

    await payload.update({
      collection: "orders" as any,
      id: order.id,
      overrideAccess: true,
      data: {
        fulfillment: {
          ...(order.fulfillment || {}),
          status: "submitted",
          cjOrderId: orderId,
        },
      } as any,
    });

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
    };
  } catch (error: any) {
    console.error("CJ sandbox order error:", error);
    return {
      success: false,
      stage: "createOrderV2",
      error: error?.message || String(error),
    };
  }
}
