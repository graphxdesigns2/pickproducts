"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useCart } from "@/context/CartContext";
import { useCurrency } from "@/context/CurrencyContext";
import { useToast } from "@/context/ToastContext";
import { hasRealDiscount } from "@/lib/pricing";

function storedSizes(product) {
  if (!Array.isArray(product?.sizes)) return [];
  return product.sizes
    .map((entry) => ({ size: entry?.size }))
    .filter((entry) => typeof entry.size === "string" && entry.size.trim());
}

export default function ProductModal({ product, isOpen, onClose }) {
  const { addToCart } = useCart();
  const { formatDisplayPrice } = useCurrency();
  const { showToast } = useToast();
  // The parent gives this component a key per product, so opening another
  // product remounts it with fresh options/quantity instead of syncing state.
  const [sizes, setSizes] = useState(() => storedSizes(product));
  const [size, setSize] = useState(() => storedSizes(product)[0]?.size ?? null);
  const [optionsLoading, setOptionsLoading] = useState(Boolean(product?.id));
  const [qty, setQty] = useState(1);

  useEffect(() => {
    const productId = product?.id;
    if (!productId) return;

    let cancelled = false;
    fetch(`/api/products/${productId}/variants`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.options)) return;
        const next = data.options
          .map((entry) => ({ size: entry?.size }))
          .filter((entry) => typeof entry.size === "string" && entry.size.trim());
        if (next.length > 0) {
          setSizes(next);
          setSize((current) =>
            next.some((entry) => entry.size === current) ? current : next[0].size
          );
        }
      })
      .catch((err) => console.error("Failed to load product options:", err))
      .finally(() => {
        if (!cancelled) setOptionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [product?.id]);

  if (!product) return null;
  const p = product;

  // Resolve the image source: Payload upload -> CJ CDN direct URL -> fallback icon
  const imageUrl = p.image?.url || p.cjImage;
  const needsOption = sizes.length > 0 && !size;
  const addDisabled = optionsLoading || needsOption;

  function handleAdd() {
    if (addDisabled) return;
    addToCart(p, size, qty);
    onClose();
    showToast(`Added ${qty} × ${p.name} to cart`);
  }

  const currentPrice = typeof p.price === 'number' ? p.price : 0;
  const wasPrice = hasRealDiscount(currentPrice, p.was)
    ? Number(p.was)
    : null;

  return (
    <div className={`modal-overlay${isOpen ? " open" : ""}`}>
      <div className="modal">
        <div className="modal-media">
          {imageUrl ? (
            <img 
              src={imageUrl} 
              alt={p.name} 
              style={{ width: "100%", height: "100%", objectFit: "cover" }} 
            />
          ) : (
            p.icon
          )}
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-info">
          <div className="cat">{p.cat?.name}</div>
          <h2>{p.name}</h2>
          <div className="modal-price">
            {wasPrice ? <span className="was" style={{ fontSize: "14px" }}>{formatDisplayPrice(wasPrice)} </span> : null}{formatDisplayPrice(currentPrice)}
          </div>
          <div className="desc">
            {p.desc && p.desc !== p.name
              ? p.desc
              : `Discover ${p.name} at PickMyProducts.`}
          </div>
          <Link
            href={`/products/${p.id}`}
            className="modal-details-link"
            onClick={onClose}
          >
            View full details →
          </Link>
          {sizes.length > 0 && (
            <div>
              <div className="field-label">Option</div>
              <div className="size-opts">
                {sizes.map((s) => (
                  <button
                    key={s.id || s.size}
                    type="button"
                    className={`size-opt${s.size === size ? " selected" : ""}`}
                    onClick={() => setSize(s.size)}
                  >
                    {s.size}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <div className="field-label">Quantity</div>
            <div className="qty-row">
              <div className="qty-ctrl">
                <button onClick={() => setQty(Math.max(1, qty - 1))}>−</button>
                <span className="n">{qty}</span>
                <button onClick={() => setQty(Math.min(20, qty + 1))}>+</button>
              </div>
              <span className="stock-note">✓ In stock</span>
            </div>
          </div>
          <button
            className="modal-add"
            onClick={handleAdd}
            disabled={addDisabled}
            style={addDisabled ? { opacity: 0.6, cursor: "wait" } : undefined}
          >
            {optionsLoading
              ? "Loading options…"
              : `Add ${qty} to Cart — ${formatDisplayPrice(currentPrice * qty)}`}
          </button>
        </div>
      </div>
    </div>
  );
}