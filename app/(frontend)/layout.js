import "./globals.css";
import Script from "next/script";
import { CartProvider } from "@/context/CartContext";
import { ToastProvider } from "@/context/ToastContext";
import { CustomerProvider } from "@/context/CustomerContext";
import { CurrencyProvider } from "@/context/CurrencyContext";
import PayPalProvider from "@/components/PayPalProvider";

export const metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL || "https://www.pickmyproducts.store"
  ),
  title: "PickMyProducts",
  description: "A curated dropshipping storefront connecting you to trending products from trusted suppliers worldwide.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&family=Work+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <Script
          src="https://pay.google.com/gp/p/js/pay.js"
          strategy="beforeInteractive"
        />
        <CurrencyProvider>
          <PayPalProvider>
            <ToastProvider>
              <CustomerProvider>
                <CartProvider>{children}</CartProvider>
              </CustomerProvider>
            </ToastProvider>
          </PayPalProvider>
        </CurrencyProvider>
      </body>
    </html>
  );
}