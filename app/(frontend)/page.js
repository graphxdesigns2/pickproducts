"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useCart } from "@/context/CartContext";
import { useToast } from "@/context/ToastContext";

import Header from "@/components/Header";
import Hero from "@/components/Hero";
import CategoryRail from "@/components/CategoryRail";
import ProductGrid from "@/components/ProductGrid";
import FeatureStrip from "@/components/FeatureStrip";
import SupportSection from "@/components/SupportSection";
import Footer from "@/components/Footer";
import CartDrawer from "@/components/CartDrawer";
import ProductModal from "@/components/ProductModal";
import CheckoutModal from "@/components/CheckoutModal";
import Carousel from "@/components/Carousel";

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function smoothScrollTo(id, duration) {
  const el = document.getElementById(id);
  if (!el) return;
  const startY = window.scrollY;
  const targetY = el.getBoundingClientRect().top + startY;
  const distance = targetY - startY;
  const startTime = performance.now();
  function step(now) {
    const elapsed = now - startTime;
    const progress = Math.min(elapsed / duration, 1);
    window.scrollTo(0, startY + distance * easeInOutCubic(progress));
    if (progress < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function scrollToId(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
}

export default function Home() {
  const { cart, addToCart } = useCart();
  const { showToast } = useToast();

  const [products, setProducts] = useState([]);
  const [productSource, setProductSource] = useState("trending");
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");

  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [productModalId, setProductModalId] = useState(null);

  const cartCount = cart ? cart.reduce((sum, item) => sum + (item.qty || 1), 0) : 0;

  useEffect(() => {
    let cancelled = false;

    async function loadProducts() {
      try {
        // Prefer the products flagged as trending in the admin. Until any are
        // flagged, show the newest products so the shop section is never empty.
        const trendingRes = await fetch(
          "/api/products?where[trending][equals]=true&limit=100&depth=1"
        );
        const trendingData = await trendingRes.json();
        let items = trendingData.docs || [];
        let source = "trending";

        if (items.length === 0) {
          const latestRes = await fetch("/api/products?limit=100&depth=1");
          const latestData = await latestRes.json();
          items = latestData.docs || [];
          source = "latest";
        }

        if (!cancelled) {
          setProducts(items);
          setProductSource(source);
        }
      } catch (err) {
        console.error("Failed to load products:", err);
      }
    }

    loadProducts();
    return () => {
      cancelled = true;
    };
  }, []);

  function getProductById(id) {
    return products.find((p) => p.id === id);
  }

  const categories = useMemo(() => {
    const names = products.map((p) => p.cat?.name).filter(Boolean);
    return ["All", ...new Set(names)].sort((a, b) =>
      a === "All" ? -1 : b === "All" ? 1 : a.localeCompare(b)
    );
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    let items =
      productSource === "trending"
        ? products.filter((p) => p.trending)
        : [...products];
    items = items.filter(
      (p) => activeCategory === "All" || p.cat?.name === activeCategory
    );
    if (q)
      items = items.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.cat?.name?.toLowerCase().includes(q)
      );
    return items;
  }, [search, activeCategory, products, productSource]);

  function quickAdd(id) {
    const p = getProductById(id);
    if (!p) return;

    const imageUrl =
      p.image?.url ||
      p.images?.[0]?.image?.url ||
      p.images?.[0]?.url ||
      p.featuredImage?.url ||
      (typeof p.image === "string" ? p.image : null);

    const productToCart = {
      ...p,
      name: p.name || p.title,
      image: imageUrl,
    };

    addToCart(productToCart, p.sizes?.[0]?.size ?? null, 1);
    showToast(`Added ${p.name || p.title} to cart`);
  }

  function openCart() {
    setCartOpen(true);
  }
  
  function closeAll() {
    setCartOpen(false);
    setProductModalId(null);
    setCheckoutOpen(false);
  }
  
  function openCheckout() {
    setCartOpen(false);
    setCheckoutOpen(true);
  }

  const activeProduct = productModalId ? getProductById(productModalId) : null;

  return (
    <>
      <div className="utility-bar">
        <span className="dot"></span>
        <span>Free shipping over $50</span>
        <span className="dot"></span>
        <span>24 hour responses</span>
        <span className="dot"></span>
        <span>Secure checkout with Paypal / Google Pay / Apple Pay</span>
        <span className="dot"></span>
      </div>

      <Header
        search={search}
        onSearchChange={setSearch}
        onOpenCart={openCart}
        onScrollToId={scrollToId}
        cartCount={cartCount}
        cart={cart}
      />

      <Hero onSmoothScrollTo={smoothScrollTo} />
      <Carousel onOpen={setProductModalId} />
      <CategoryRail
        categories={categories}
        activeCategory={activeCategory}
        onSelect={setActiveCategory}
      />

      <main className="section" id="shop">
        <div className="section-head">
          <div>
            <h2>{productSource === "trending" ? "Trending right now" : "New this week"}</h2>
            <p>
              {productSource === "trending"
                ? "Handpicked from our top-performing suppliers this week."
                : "The latest arrivals from our supplier catalogue."}
            </p>
          </div>
        </div>
        <ProductGrid
          products={filteredProducts}
          search={search}
          onOpen={setProductModalId}
          onQuickAdd={quickAdd}
        />
        <div style={{ textAlign: "center", marginTop: "28px" }}>
          <Link href="/products" className="btn btn-ghost">
            Browse all products
          </Link>
        </div>
      </main>

      <FeatureStrip />
      <SupportSection />
      <Footer />

      <CartDrawer
        isOpen={cartOpen}
        onClose={() => setCartOpen(false)}
        onCheckout={openCheckout}
      />

      <ProductModal
        key={activeProduct?.id ?? "none"}
        product={activeProduct}
        isOpen={!!activeProduct}
        onClose={closeAll}
      />

      <CheckoutModal isOpen={checkoutOpen} onClose={closeAll} />
    </>
  );
}