"use client";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useCart } from "@/context/CartContext";
import { useToast } from "@/context/ToastContext";
import { useCurrency } from "@/context/CurrencyContext";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import ProductGrid from "@/components/ProductGrid";
import ProductModal from "@/components/ProductModal";
import CartDrawer from "@/components/CartDrawer";
import CheckoutModal from "@/components/CheckoutModal";
import { useSearchParams } from "next/navigation";
import { fetchAllProducts } from "@/lib/fetchProducts";

// Local fixed categories (add hardcoded categories here if needed, or leave empty)
const FIXED_CATEGORIES = [];

// How many products are rendered at a time. More load automatically as the
// visitor scrolls, so the whole catalogue stays browsable without a huge
// initial page.
const PAGE_SIZE = 60;

export default function ProductsPage() {
  return (
    <Suspense fallback={<div className="products-loading">Loading...</div>}>
      <ProductsPageContent />
    </Suspense>
  );
}

function ProductsPageContent() {
  const { addToCart } = useCart();
  const { showToast } = useToast();
  const { currency, rates } = useCurrency();
  const exchangeRate = rates?.[currency] || 1;
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const loadMoreRef = useRef(null);
  const searchParams = useSearchParams();
  const [search, setSearch] = useState(searchParams.get("search") || "");
  const [activeCategories, setActiveCategories] = useState([]);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [sortBy, setSortBy] = useState("featured");
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [productModalId, setProductModalId] = useState(null);
  // Mobile only: the filter panel is collapsed behind a "Filters" button so the
  // product grid is the first thing on screen. Ignored on desktop, where the
  // panel is always visible.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // ... rest of your existing code continues unchanged here ...

  useEffect(() => {
    let cancelled = false;

    fetchAllProducts({
      onProgress: (loaded, total) => {
        if (!cancelled) setLoadProgress(`${loaded} of ${total}`);
      },
    })
      .then((items) => {
        if (!cancelled) setProducts(items);
      })
      .catch((err) => console.error("Failed to load products:", err))
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadProgress("");
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const categories = useMemo(() => {
    const fromProducts = products.map((p) => p.cat?.name).filter(Boolean);
    return [...new Set([...FIXED_CATEGORIES, ...fromProducts])].sort();
  }, [products]);

  function getProductById(id) {
    return products.find((p) => p.id === id);
  }

  // Every filter change starts the list over at the first batch, so a filter
  // that only matches later products is not hidden behind "Load more".
  function updateSearch(value) {
    setSearch(value);
    setVisibleCount(PAGE_SIZE);
  }

  function toggleCategory(cat) {
    setActiveCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
    setVisibleCount(PAGE_SIZE);
  }

  function updateMinPrice(value) {
    setMinPrice(value);
    setVisibleCount(PAGE_SIZE);
  }

  function updateMaxPrice(value) {
    setMaxPrice(value);
    setVisibleCount(PAGE_SIZE);
  }

  function updateSort(value) {
    setSortBy(value);
    setVisibleCount(PAGE_SIZE);
  }

  function clearFilters() {
    setActiveCategories([]);
    setMinPrice("");
    setMaxPrice("");
    setSortBy("featured");
    setSearch("");
    setVisibleCount(PAGE_SIZE);
  }

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    let items = [...products];

    if (activeCategories.length > 0) {
      items = items.filter((p) => activeCategories.includes(p.cat?.name));
    }
    if (q) {
      items = items.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.cat?.name?.toLowerCase().includes(q)
      );
    }
    if (minPrice !== "") {
      items = items.filter((p) => p.price * exchangeRate >= parseFloat(minPrice));
    }
    if (maxPrice !== "") {
      items = items.filter((p) => p.price * exchangeRate <= parseFloat(maxPrice));
    }

    switch (sortBy) {
      case "price-low":
        items.sort((a, b) => a.price - b.price);
        break;
      case "price-high":
        items.sort((a, b) => b.price - a.price);
        break;
      case "name":
        items.sort((a, b) => a.name.localeCompare(b.name));
        break;
      default:
        break;
    }

    return items;
  }, [products, activeCategories, search, minPrice, maxPrice, sortBy, exchangeRate]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleCount),
    [filteredProducts, visibleCount]
  );

  // Load the next batch automatically as the visitor scrolls near the bottom.
  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || loading || visibleCount >= filteredProducts.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((count) =>
            Math.min(count + PAGE_SIZE, filteredProducts.length)
          );
        }
      },
      { rootMargin: "400px 0px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [loading, visibleCount, filteredProducts.length]);

  function loadMore() {
    setVisibleCount((count) =>
      Math.min(count + PAGE_SIZE, filteredProducts.length)
    );
  }

  function quickAdd(id) {
    const p = getProductById(id);
    if (!p) return;
    addToCart(p, p.sizes?.[0]?.size ?? null, 1);
    showToast(`Added ${p.name} to cart`);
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
  const activeFilterCount =
    activeCategories.length +
    (minPrice !== "" ? 1 : 0) +
    (maxPrice !== "" ? 1 : 0);

  return (
    <>
      <Header
        search={search}
        onSearchChange={updateSearch}
        onOpenCart={openCart}
        onScrollToId={() => {}}
      />

      <div className="products-page">
        <div className="products-page-header">
          <h1>All Products</h1>
          <p>{filteredProducts.length} item{filteredProducts.length !== 1 ? "s" : ""} found</p>
        </div>

        <div className="products-layout">
          <button
            type="button"
            className="filter-toggle"
            aria-expanded={filtersOpen}
            aria-controls="products-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <span>
              Filters
              {activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
            </span>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              aria-hidden="true"
              style={{
                transform: filtersOpen ? "rotate(180deg)" : "none",
                transition: "transform .2s ease",
              }}
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>

          <aside
            id="products-filters"
            className={`filter-panel${filtersOpen ? " open" : ""}`}
          >
            <div className="filter-block">
              <div className="filter-block-head">
                <h3>Categories</h3>
              </div>
              <div className="filter-options">
                {categories.map((cat) => (
                  <label key={cat} className="filter-checkbox">
                    <input
                      type="checkbox"
                      checked={activeCategories.includes(cat)}
                      onChange={() => toggleCategory(cat)}
                    />
                    <span>{cat}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="filter-block">
              <div className="filter-block-head">
                <h3>Price</h3>
              </div>
              <div className="filter-price-row">
                <input
                  type="number"
                  placeholder="Min"
                  value={minPrice}
                  onChange={(e) => updateMinPrice(e.target.value)}
                />
                <span>—</span>
                <input
                  type="number"
                  placeholder="Max"
                  value={maxPrice}
                  onChange={(e) => updateMaxPrice(e.target.value)}
                />
              </div>
            </div>

            <button className="filter-clear" onClick={clearFilters}>
              Clear all filters
            </button>
          </aside>

          <div className="products-main">
            <div className="products-toolbar">
              <select value={sortBy} onChange={(e) => updateSort(e.target.value)}>
                <option value="featured">Featured</option>
                <option value="price-low">Price: Low to High</option>
                <option value="price-high">Price: High to Low</option>
                <option value="name">Name: A–Z</option>
              </select>
            </div>

            {loading ? (
              <div className="products-loading">
                Loading products{loadProgress ? ` (${loadProgress})` : "..."}
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="products-empty">
                No products match your filters.
                <button className="filter-clear" onClick={clearFilters} style={{ marginTop: "12px" }}>
                  Clear filters
                </button>
              </div>
            ) : (
              <>
                <ProductGrid
                  products={visibleProducts}
                  search={search}
                  onOpen={setProductModalId}
                  onQuickAdd={quickAdd}
                />
                {visibleProducts.length < filteredProducts.length ? (
                  <div className="products-loadmore" ref={loadMoreRef}>
                    <button className="filter-clear" onClick={loadMore}>
                      Load more products
                    </button>
                    <span className="products-loadmore-count">
                      Showing {visibleProducts.length} of {filteredProducts.length}
                    </span>
                  </div>
                ) : (
                  <div className="products-loadmore">
                    <span className="products-loadmore-count">
                      Showing all {filteredProducts.length} product
                      {filteredProducts.length === 1 ? "" : "s"}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <Footer />

      <CartDrawer isOpen={cartOpen} onClose={() => setCartOpen(false)} onCheckout={openCheckout} />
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