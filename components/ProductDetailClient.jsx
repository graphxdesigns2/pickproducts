"use client";

import { useState } from "react";
import Link from "next/link";
import { useCart } from "@/context/CartContext";
import { useCurrency } from "@/context/CurrencyContext";
import { useToast } from "@/context/ToastContext";
import Header from "@/components/Header";
import CartDrawer from "@/components/CartDrawer";
import CheckoutModal from "@/components/CheckoutModal";
import { hasRealDiscount } from "@/lib/pricing";

export default function ProductDetailClient({ product }) {
  const { addToCart } = useCart();
  const { currency, formatDisplayPrice } = useCurrency();
  const { showToast } = useToast();

  const [search, setSearch] = useState("");
  const [size, setSize] = useState(product.sizes?.[0]?.size ?? null);
  const [qty, setQty] = useState(1);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  const hasDiscount = hasRealDiscount(product.price, product.was);
  const description =
    product.desc && product.desc !== product.name
      ? product.desc
      : `Discover ${product.name}${
          product.cat?.name ? ` in ${product.cat.name}` : ""
        }, shipped directly from our supplier network. Secure checkout and worldwide delivery.`;

  function handleAdd() {
    addToCart(
      {
        id: product.id,
        name: product.name,
        price: product.price,
        cat: product.cat,
        image: product.imageUrl ? { url: product.imageUrl } : null,
        cjImage: product.imageUrl,
      },
      size,
      qty
    );
    showToast(`Added ${qty} × ${product.name} to cart`);
    setCartOpen(true);
  }

  return (
    <>
      <Header
        search={search}
        onSearchChange={setSearch}
        onOpenCart={() => setCartOpen(true)}
        onScrollToId={() => {}}
      />

      <main className="product-page">
        <div className="product-page-inner">
          <Link href="/products" className="product-back">
            ← Back to all products
          </Link>

          <div className="product-page-grid">
            <div className="product-page-media">
              {product.imageUrl ? (
                <img
                  src={product.imageUrl}
                  alt={product.name}
                  loading="eager"
                  decoding="async"
                />
              ) : (
                <span aria-hidden="true">🛍️</span>
              )}
            </div>

            <div className="product-page-info">
              {product.cat?.name ? (
                <div className="product-page-cat">{product.cat.name}</div>
              ) : null}

              <h1>{product.name}</h1>

              <div className="product-page-price">
                {hasDiscount ? (
                  <span className="was">
                    {formatDisplayPrice(product.was)}
                  </span>
                ) : null}
                <span>{formatDisplayPrice(product.price)}</span>
              </div>

              <div className="product-page-desc">{description}</div>

              {product.sizes.length > 0 ? (
                <div>
                  <div className="field-label">Option</div>
                  <div className="size-opts">
                    {product.sizes.map((s) => (
                      <button
                        key={s.size}
                        type="button"
                        className={`size-opt${s.size === size ? " selected" : ""}`}
                        onClick={() => setSize(s.size)}
                      >
                        {s.size}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="field-label">Quantity</div>
                <div className="qty-row">
                  <div className="qty-ctrl">
                    <button
                      type="button"
                      onClick={() => setQty(Math.max(1, qty - 1))}
                    >
                      −
                    </button>
                    <span className="n">{qty}</span>
                    <button
                      type="button"
                      onClick={() => setQty(Math.min(20, qty + 1))}
                    >
                      +
                    </button>
                  </div>
                  <span className="stock-note">✓ In stock</span>
                </div>
              </div>

              <button type="button" className="modal-add" onClick={handleAdd}>
                Add {qty} to Cart —{" "}
                {formatDisplayPrice(product.price * qty)}
              </button>

              <p className="product-page-note">
                Ships from our supplier network. Most orders arrive in 7–14
                business days. Secure checkout with PayPal, Google Pay, or
                Apple Pay.
              </p>
              {currency !== "USD" ? (
                <p className="product-page-note">
                  Price shown in {currency}. Checkout is charged in USD.
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </main>

      <CartDrawer
        isOpen={cartOpen}
        onClose={() => setCartOpen(false)}
        onCheckout={() => {
          setCartOpen(false);
          setCheckoutOpen(true);
        }}
      />
      <CheckoutModal
        isOpen={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
      />
    </>
  );
}
