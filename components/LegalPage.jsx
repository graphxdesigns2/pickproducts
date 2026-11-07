import Link from "next/link";
import Footer from "@/components/Footer";

export default function LegalPage({ title, updated, children }) {
  return (
    <>
      <header className="legal-header">
        <Link className="logo" href="/">
          <div className="word">
            PickMy<span>Products</span>.com
          </div>
        </Link>
        <Link href="/products" className="btn btn-ghost">
          Browse products
        </Link>
      </header>

      <main className="legal-page">
        <h1>{title}</h1>
        {updated ? <p className="legal-updated">Last updated: {updated}</p> : null}
        {children}
      </main>

      <Footer />
    </>
  );
}
