"use client";

import { useState } from "react";
import { useCart } from "@/context/CartContext";
import { useToast } from "@/context/ToastContext";
import { getCartTotals } from "@/lib/pricing";
import { PAYMENT_METHODS } from "@/components/PaymentIcons";
import { PayPalButtons, FUNDING } from "@paypal/react-paypal-js";
import GooglePayButton from "@/components/GooglePayButton";
import ApplePayButton from "@/components/ApplePayButton";

const PAYPAL_STYLE = { layout: "vertical", shape: "rect", label: "checkout" };

/** Storefront payment ids -> the provider names stored on the order. */
const PROVIDER_MAP = { paypal: "paypal", gpay: "googlepay", apay: "applepay" };

export default function CheckoutModal({ isOpen, onClose }) {
  const { cart, clearCart } = useCart();
  const { showToast } = useToast();
  const [selectedPayment, setSelectedPayment] = useState("paypal");

  if (!isOpen) return null;

  const { total } = getCartTotals(cart || []);
  const itemCount = (cart || []).reduce((s, c) => s + (c.qty || c.quantity || 1), 0);
  const activeMethod = PAYMENT_METHODS.find((m) => m.id === selectedPayment);

  function placeOrder(order) {
    onClose();
    clearCart();
    showToast(
      order?.orderNumber
        ? `🎉 Order ${order.orderNumber} placed. Keep this number for support.`
        : "🎉 Order placed."
    );
  }

  /**
   * Create the PayPal order.
   *
   * Express wallets (Google Pay, later Apple Pay) hand over the address the
   * buyer chose in their sheet. It is sent along so the pending order is
   * written with a deliverable address even if the capture never happens.
   */
  async function createOrder(options = {}) {
    try {
      const res = await fetch("/api/paypal/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: PROVIDER_MAP[selectedPayment] || "paypal",
          cartItems: cart.map((c) => ({
            id: c.id || c.productId,
            qty: c.qty || c.quantity || 1,
            size: c.size || undefined,
          })),
          shippingAddress: options?.shippingAddress || undefined,
          email: options?.email || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok || (!data.id && !data.orderID)) {
        throw new Error(data.error || data.details || "Failed to create order on server");
      }

      // Return the string order ID directly
      return data.id || data.orderID;
    } catch (err) {
      console.error("createOrder error:", err);
      showToast(`⚠️ ${err.message || "Failed to initiate payment."}`);
      throw err;
    }
  }

  /**
   * Capture the PayPal order and record it.
   *
   * Throws on failure so the Google Pay and Apple Pay sheets show a failure
   * instead of a green tick when the payment did not go through.
   */
  async function captureOrder(data) {
    let captureData;

    try {
      const res = await fetch("/api/paypal/capture-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderID: data.orderID }),
      });

      captureData = await res.json();

      if (!res.ok || captureData.status !== "COMPLETED") {
        throw new Error(
          captureData?.error || "Payment could not be completed. Please try again."
        );
      }
    } catch (err) {
      console.error("captureOrder error:", err);
      showToast(`⚠️ ${err.message || "Payment capture error. Please try again."}`);
      throw err;
    }

    placeOrder(captureData);
    return captureData;
  }

  function onError(err) {
    console.error("PayPal Error Details:", err);
    showToast("⚠️ Something went wrong with the payment provider. Check console for details.");
  }

  return (
    <div className={`modal-overlay${isOpen ? " open" : ""}`}>
      <div className="modal" style={{ gridTemplateColumns: "1fr", maxWidth: "520px" }}>
        <div className="checkout-body">
          <button
            className="modal-close"
            style={{ position: "absolute", top: "14px", right: "14px" }}
            onClick={onClose}
          >
            ✕
          </button>
          <h2>Express Checkout</h2>
          <div className="sub">
            {itemCount} item(s) · Total due <strong className="mono">${total.toFixed(2)} USD</strong>
          </div>

          <div className="field-label" style={{ marginTop: "16px" }}>
            Select Payment Method
          </div>
          <div className="pay-methods">
            {PAYMENT_METHODS.map((m) => (
              <button
                key={m.id}
                className={`pay-method${selectedPayment === m.id ? " selected" : ""}`}
                onClick={() => setSelectedPayment(m.id)}
                aria-label={m.label}
              >
                <m.Icon />
              </button>
            ))}
          </div>

          <div className="notice" style={{ marginTop: "12px", marginBottom: "16px" }}>
            Payment details and shipping address will be safely provided directly through{" "}
            {activeMethod?.label || "your express provider"}.
          </div>

          {itemCount === 0 ? (
            <div className="notice">Your cart is empty.</div>
          ) : selectedPayment === "gpay" ? (
            <GooglePayButton
              total={total}
              createOrder={createOrder}
              captureOrder={captureOrder}
              onError={onError}
            />
          ) : selectedPayment === "apay" ? (
            <ApplePayButton
              total={total}
              createOrder={createOrder}
              captureOrder={captureOrder}
              onError={onError}
            />
          ) : (
            <div style={{ marginTop: "16px" }}>
              <PayPalButtons
                key={selectedPayment}
                fundingSource={FUNDING.PAYPAL}
                style={PAYPAL_STYLE}
                createOrder={() => createOrder()}
                onApprove={(data) => captureOrder(data).catch(() => {})}
                onError={onError}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}