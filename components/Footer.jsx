import Link from "next/link";

export default function Footer() {
  return (
    <footer>
      <div className="footer-inner">
        <div>
          <div className="logo" style={{ marginBottom: "12px" }}>
            <div className="mark">P</div>
            <div className="word" style={{ color: "var(--white)" }}>PickMy<span>Products</span>.com</div>
          </div>
          <p style={{ fontSize: "12.5px", lineHeight: 1.6, maxWidth: "280px" }}>
            A curated dropshipping storefront connecting you to trending products from trusted suppliers worldwide.
          </p>
        </div>
        <div>
          <h4>Shop</h4>
          <ul>
            <li><Link href="/products">All Products</Link></li>
            <li><Link href="/products">New Arrivals</Link></li>
            <li><Link href="/products">Best Sellers</Link></li>
          </ul>
        </div>
        <div>
          <h4>Support</h4>
          <ul>
            <li><Link href="/#support">Shipping Info</Link></li>
            <li><Link href="/#support">Returns</Link></li>
            <li><Link href="/#support">Track Order</Link></li>
          </ul>
        </div>
        <div>
          <h4>Company</h4>
          <ul>
            <li><Link href="/#about">About Us</Link></li>
            <li><Link href="/privacy">Privacy Policy</Link></li>
            <li><Link href="/terms">Terms of Service</Link></li>
          </ul>
        </div>
      </div>
      <div className="footer-bottom">
        <span>© 2026 PickMyProducts.com — All rights reserved.</span>
      </div>
    </footer>
  );
}
