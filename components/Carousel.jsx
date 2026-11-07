"use client";
import { useEffect, useState } from "react";
import { useCurrency } from "@/context/CurrencyContext";

export default function Carousel({ onOpen }) {
  const [products, setProducts] = useState([]);
  const { formatDisplayPrice } = useCurrency();

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        // Use the products picked for the wheel; before any are picked, show
        // the newest arrivals so the marquee still looks alive.
        let res = await fetch(
          "/api/products?limit=50&depth=1&where[carousel][equals]=true"
        );
        let data = await res.json();
        let items = data.docs || [];

        if (items.length === 0) {
          res = await fetch("/api/products?limit=20&depth=1");
          data = await res.json();
          items = data.docs || [];
        }

        if (!cancelled) setProducts(items);
      } catch (err) {
        console.error("Failed to load carousel products:", err);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (products.length === 0) return null;

  const minItemsPerGroup = 10;
  const multiplier = Math.ceil(minItemsPerGroup / products.length);
  const filledProducts = Array(multiplier).fill(products).flat();

  return (
    <div className="marquee-wrap">
      <div className="marquee-track" id="marqueeTrack">
        {[0, 1].map((groupIndex) => (
          <div key={groupIndex} className="marquee-group">
            {filledProducts.map((p, i) => {
              const imageUrl = p.image?.url || p.cjImage;

              return (
                <div
                  className="chip-product"
                  key={`${p.id}-${groupIndex}-${i}`}
                  onClick={() => onOpen && onOpen(p.id)}
                  style={{ cursor: "pointer" }}
                >
                  <div className="ci">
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
                  </div>
                  <div className="cn">{p.name}</div>
                  <div className="cp">{formatDisplayPrice(p.price)}</div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
