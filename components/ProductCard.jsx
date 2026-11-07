"use client";
import Link from "next/link";
import { useCurrency } from "@/context/CurrencyContext";
import { hasRealDiscount } from "@/lib/pricing";

export default function ProductCard({ product, onOpen, onQuickAdd }) {
  const { currency, formatDisplayPrice } = useCurrency();
  const p = product;

  // Resolve the image source: Payload media upload URL -> CJ direct CDN URL -> fallback
  const imageUrl = p.image?.url || p.cjImage;

  // Only show a sale when the old price is a genuine markdown, not the fake
  // price × 1.25 value the old sync wrote.
  const hasDiscount = hasRealDiscount(p.price, p.was);

  return (
    <div className="card" onClick={() => onOpen(p.id)}>
      <div className="card-media">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={p.name}
            loading="lazy"
            decoding="async"
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : (
          p.icon
        )}
        {hasDiscount ? <div className="badge">SALE</div> : null}
      </div>
      <div className="card-body">
        <div className="card-title">
          <Link
            href={`/products/${p.id}`}
            onClick={(e) => e.stopPropagation()}
          >
            {p.name}
          </Link>
        </div>
        <div className="card-cat">{p.cat?.name}</div>
        <div className="card-foot">
          <div className="card-price">
            {hasDiscount ? <span className="was">{formatDisplayPrice(p.was)}</span> : null}
            {" "}{formatDisplayPrice(p.price)}
            {currency !== "USD" && (
              <span className="currency-note" style={{ fontSize: "0.75rem", opacity: 0.8, marginLeft: "4px" }}>
                ({currency})
              </span>
            )}
          </div>
          <button
            className="add-btn"
            aria-label="Quick add to cart"
            onClick={(e) => {
              e.stopPropagation();
              onQuickAdd(p.id);
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}