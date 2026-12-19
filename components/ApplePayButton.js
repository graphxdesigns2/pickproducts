"use client";

import { useEffect, useState } from "react";

export default function ApplePayButton({ total, createOrder, captureOrder, onError }) {
  const [isEligible, setIsEligible] = useState(false);
  const [status, setStatus] = useState("loading"); // loading | ready | ineligible | error

  useEffect(() => {
    let cancelled = false;

    async function setupApplePay() {
      // Apple Pay on the web only exists in Safari/WebKit. PayPal's
      // `isEligible` flag is account-wide and also returns true in Chrome,
      // where the payment sheet can never open, so check the platform first.
      if (typeof window === "undefined" || !window.ApplePaySession) {
        setStatus("ineligible");
        return;
      }

      // Poll until the PayPal SDK loaded the Applepay component
      const ready = await waitFor(() => window.paypal?.Applepay);
      if (!ready || cancelled) {
        setStatus("ineligible");
        return;
      }

      try {
        const applePayConfig = await window.paypal.Applepay().config();

        // Check if PayPal deems this buyer/device/domain eligible for Apple Pay
        if (applePayConfig.isEligible && !cancelled) {
          setIsEligible(true);
          setStatus("ready");
        } else if (!cancelled) {
          setStatus("ineligible");
        }
      } catch (err) {
        console.error("Apple Pay setup error:", err);
        if (!cancelled) setStatus("error");
        onError?.(err);
      }
    }

    setupApplePay();
    return () => {
      cancelled = true;
    };
  }, [onError]);

  async function handleApplePayClick() {
    try {
      const applepay = window.paypal.Applepay();
      const config = await applepay.config();

      const paymentRequest = {
        countryCode: config.countryCode || "US",
        currencyCode: "USD",
        merchantCapabilities: config.merchantCapabilities,
        supportedNetworks: config.supportedNetworks,
        requiredBillingContactFields: ["name", "email", "postalAddress"],
        // Apple Pay collects the delivery contact so the pending order has a
        // shippable address and phone even if the buyer never reaches capture.
        requiredShippingContactFields: ["name", "email", "postalAddress", "phone"],
        total: {
          label: "Store Checkout",
          amount: String(total),
          type: "final",
        },
      };

      // Check if native ApplePaySession exists (Safari), otherwise fallback to PayPal's session handler
      const session = window.ApplePaySession
        ? new window.ApplePaySession(4, paymentRequest)
        : await applepay.createSession(paymentRequest);

      session.onvalidatemerchant = async (event) => {
        try {
          const merchantSession = await applepay.validateMerchant({
            validationUrl: event.validationURL,
            displayName: "Store Checkout",
          });
          session.completeMerchantValidation(merchantSession);
        } catch (err) {
          console.error("Apple Pay merchant validation failed:", err);
          session.abort();
        }
      };

      // Shipping is a flat rate already included in `total`. Answering this
      // event keeps the Apple Pay sheet from waiting when the buyer edits their
      // shipping contact.
      session.onshippingcontactselected = () => {
        try {
          session.completeShippingContactSelection({
            newShippingMethods: [],
            newTotal: paymentRequest.total,
            newLineItems: [],
          });
        } catch (err) {
          console.error("Apple Pay shipping contact update failed:", err);
        }
      };

      session.onpaymentauthorized = async (event) => {
        try {
          const shippingContact = event.payment.shippingContact || {};
          const billingContact = event.payment.billingContact || {};
          const shippingAddress = mapAppleContact(shippingContact);
          const email =
            shippingContact.emailAddress ||
            shippingContact.email ||
            billingContact.emailAddress ||
            billingContact.email ||
            undefined;

          const orderId = await createOrder({ shippingAddress, email });

          const confirmResponse = await applepay.confirmOrder({
            orderId,
            token: event.payment.token,
            billingContact: event.payment.billingContact,
            shippingContact: event.payment.shippingContact,
          });

          if (confirmResponse.status === "APPROVED") {
            await captureOrder({ orderID: orderId });
            session.completePayment(
              window.ApplePaySession?.STATUS_SUCCESS || "SUCCESS"
            );
          } else {
            session.completePayment(
              window.ApplePaySession?.STATUS_FAILURE || "FAILURE"
            );
          }
        } catch (err) {
          console.error("Apple Pay payment authorization error:", err);
          session.completePayment(
            window.ApplePaySession?.STATUS_FAILURE || "FAILURE"
          );
          onError?.(err);
        }
      };

      session.begin();
    } catch (err) {
      console.error("Error launching Apple Pay session:", err);
      onError?.(err);
    }
  }

  if (status === "loading") {
    return (
      <div className="notice" style={{ marginTop: "16px" }}>
        Checking Apple Pay availability…
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="notice" style={{ marginTop: "16px" }}>
        Apple Pay couldn&apos;t load. Try PayPal or Google Pay instead.
      </div>
    );
  }

  if (status === "ineligible" || !isEligible) {
    return (
      <div className="notice" style={{ marginTop: "16px" }}>
        Apple Pay isn&apos;t available on this browser or device right now — try PayPal or Google Pay instead.
      </div>
    );
  }

  return (
    <button
      onClick={handleApplePayClick}
      style={{
        width: "100%",
        height: "48px",
        marginTop: "16px",
        backgroundColor: "black",
        color: "white",
        borderRadius: "4px",
        fontSize: "16px",
        fontWeight: "600",
        cursor: "pointer",
        border: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
       Pay
    </button>
  );
}

/** Apple Pay's contact shape -> the shape /api/paypal/create-order accepts. */
function mapAppleContact(contact) {
  if (!contact || typeof contact !== "object") return undefined;

  const lines = Array.isArray(contact.addressLines)
    ? contact.addressLines.filter(Boolean)
    : [];
  const name = [contact.givenName, contact.familyName]
    .filter(Boolean)
    .join(" ")
    .trim();
  const mapped = {
    name: name || undefined,
    line1: lines[0],
    line2: lines.slice(1).join(", ") || undefined,
    city: contact.locality,
    state: contact.administrativeArea,
    postalCode: contact.postalCode,
    countryCode: contact.countryCode
      ? String(contact.countryCode).toUpperCase()
      : undefined,
    phone: contact.phoneNumber || contact.phone || undefined,
  };

  return Object.values(mapped).some(Boolean) ? mapped : undefined;
}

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