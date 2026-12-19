"use client";

import { useEffect, useRef, useState } from "react";

// Set NEXT_PUBLIC_PAYPAL_ENV=live in production. Anything else stays in
// Google's TEST environment, matching PayPal sandbox.
const GOOGLE_PAY_ENV =
  process.env.NEXT_PUBLIC_PAYPAL_ENV === "live" ? "PRODUCTION" : "TEST";

/**
 * Countries the Google Pay shipping sheet accepts. Trim this to the markets
 * you actually deliver to — the buyer cannot enter an address outside it.
 */
const SHIPPING_COUNTRIES = [
  "US",
  "CA",
  "GB",
  "AU",
  "IE",
  "NZ",
  "FR",
  "DE",
  "ES",
  "IT",
  "NL",
  "BE",
  "AT",
  "CH",
  "SE",
  "NO",
  "DK",
  "FI",
  "PT",
  "PL",
  "JP",
  "KR",
  "SG",
  "MX",
];

/**
 * Renders Google's own native "Buy with G Pay" button and drives the
 * PayPal <-> Google Pay confirmation flow directly, per PayPal's
 * documented Google Pay integration:
 * https://developer.paypal.com/docs/checkout/apm/google-pay/
 *
 * Props:
 * - total: string/number, the cart total to display in Google's sheet
 *   (the actual charge amount is still decided server-side in createOrder)
 * - createOrder: async ({ shippingAddress, email }) => orderId
 * - captureOrder: async ({ orderID }) => void
 * - onError: (err) => void
 */
export default function GooglePayButton({ total, createOrder, captureOrder, onError }) {
  const containerRef = useRef(null);
  const [status, setStatus] = useState("loading"); // loading | ready | ineligible | error

  useEffect(() => {
    let cancelled = false;

    async function setup() {
      // Both SDKs load async; poll briefly instead of assuming order.
      const ready = await waitFor(
        () => window.paypal?.Googlepay && window.google?.payments?.api
      );
      if (!ready || cancelled) {
        setStatus("ineligible");
        return;
      }

      try {
        const googlePayConfig = await window.paypal.Googlepay().config();

        const paymentsClient = new window.google.payments.api.PaymentsClient({
          environment: GOOGLE_PAY_ENV,
          paymentDataCallbacks: {
            onPaymentAuthorized: (paymentData) =>
              handlePaymentAuthorized(paymentData, {
                createOrder,
                captureOrder,
                onError,
              }),
          },
        });

        const isReadyToPayRequest = {
          apiVersion: 2,
          apiVersionMinor: 0,
          allowedPaymentMethods: googlePayConfig.allowedPaymentMethods,
        };

        const { result } = await paymentsClient.isReadyToPay(isReadyToPayRequest);

        if (!result || cancelled) {
          setStatus("ineligible");
          return;
        }

        const button = paymentsClient.createButton({
          onClick: () =>
            onGooglePayClick(paymentsClient, googlePayConfig, total),
          buttonType: "buy",
          buttonColor: "black",
          buttonSizeMode: "fill",
        });

        if (containerRef.current) {
          containerRef.current.innerHTML = "";
          containerRef.current.appendChild(button);
        }
        setStatus("ready");
      } catch (err) {
        console.error("Google Pay setup error:", err);
        if (!cancelled) setStatus("error");
        onError?.(err);
      }
    }

    setup();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  if (status === "ineligible") {
    return (
      <div className="notice" style={{ marginTop: "16px" }}>
        Google Pay isn&apos;t available in this browser right now — try PayPal instead.
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="notice" style={{ marginTop: "16px" }}>
        Google Pay couldn&apos;t load. Try PayPal instead, or refresh the page.
      </div>
    );
  }

  return <div ref={containerRef} style={{ marginTop: "16px", minHeight: "45px" }} />;
}

async function onGooglePayClick(paymentsClient, googlePayConfig, total) {
  const paymentDataRequest = {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: googlePayConfig.allowedPaymentMethods,
    merchantInfo: googlePayConfig.merchantInfo,
    transactionInfo: {
      countryCode: googlePayConfig.countryCode || "US",
      currencyCode: "USD",
      totalPriceStatus: "FINAL",
      totalPrice: String(total),
    },
    callbackIntents: ["PAYMENT_AUTHORIZATION"],
    // A physical order is useless without somewhere to ship it, so Google's
    // sheet asks for the address and contact details up front. They are then
    // stored on our own order by createOrder.
    shippingAddressRequired: true,
    shippingAddressParameters: {
      allowedCountryCodes: SHIPPING_COUNTRIES,
      phoneNumberRequired: true,
      emailRequired: true,
    },
  };

  // loadPaymentData triggers Google's payment sheet; the actual order
  // creation/confirmation happens inside the onPaymentAuthorized callback
  // registered on the PaymentsClient above.
  await paymentsClient.loadPaymentData(paymentDataRequest);
}

/** Google's address shape -> the shape /api/paypal/create-order accepts. */
function mapGoogleAddress(address) {
  if (!address) return undefined;

  const line2 = [address.address2, address.address3].filter(Boolean).join(", ");
  const mapped = {
    name: address.name,
    line1: address.address1,
    line2: line2 || undefined,
    city: address.locality,
    state: address.administrativeArea,
    postalCode: address.postalCode,
    countryCode: address.countryCode,
    phone: address.phoneNumber || address.phone || undefined,
  };

  return mapped.line1 && mapped.city ? mapped : undefined;
}

async function handlePaymentAuthorized(paymentData, { createOrder, captureOrder, onError }) {
  try {
    const info = paymentData?.paymentMethodData?.info || {};
    const shippingAddress = mapGoogleAddress(
      paymentData?.shippingAddress || info.shippingAddress
    );
    const email = paymentData?.email || info.email || undefined;

    // createOrder writes our pending order with the address before PayPal is
    // called, so a failed capture still leaves something to fulfil from.
    const orderId = await createOrder({ shippingAddress, email });

    const googlepay = window.paypal.Googlepay();
    const confirmResponse = await googlepay.confirmOrder({
      orderId,
      paymentMethodData: paymentData.paymentMethodData,
    });

    if (confirmResponse.status === "APPROVED") {
      await captureOrder({ orderID: orderId });
      return { transactionState: "SUCCESS" };
    }

    if (confirmResponse.status === "PAYER_ACTION_REQUIRED") {
      // 3-D Secure or similar challenge. The method lives on the Googlepay
      // namespace; there is no paypal.initiatePayerAction.
      await googlepay.initiatePayerAction({ orderId });
      await captureOrder({ orderID: orderId });
      return { transactionState: "SUCCESS" };
    }

    throw new Error(`Unexpected confirmOrder status: ${confirmResponse.status}`);
  } catch (err) {
    console.error("Google Pay authorization error:", err);
    onError?.(err);
    return {
      transactionState: "ERROR",
      error: {
        intent: "PAYMENT_AUTHORIZATION",
        message: err?.message || "Payment could not be completed.",
      },
    };
  }
}

// Polls a condition every 100ms up to ~5s, since Google's and PayPal's
// scripts both load asynchronously and we can't guarantee order.
function waitFor(condition, timeoutMs = 5000, intervalMs = 100) {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = () => {
      if (condition()) return resolve(true);
      if (Date.now() - start >= timeoutMs) return resolve(false);
      setTimeout(check, intervalMs);
    };
    check();
  });
}
