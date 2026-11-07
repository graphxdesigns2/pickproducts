import LegalPage from "@/components/LegalPage";

export const metadata = {
  title: "Terms of Service | PickMyProducts",
  description:
    "The terms that apply when you browse, order, or return products at PickMyProducts.",
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="November 2026">
      <p>
        These terms apply when you use PickMyProducts.com or place an order with
        us. By using the store, you agree to them.
      </p>

      <h2>Using the store</h2>
      <p>
        You agree to use the store lawfully and not to interfere with checkout,
        place fraudulent orders, or misuse another person&apos;s account or payment
        method. Product images and descriptions come from our supplier network
        and may occasionally differ slightly from the item received.
      </p>

      <h2>Products, prices, and availability</h2>
      <p>
        Our catalogue changes as supplier stock changes. Prices are shown in the
        currency you select for display, but orders are charged in US dollars
        (USD). If an item becomes unavailable after you order, we will contact
        you to offer a replacement or a refund.
      </p>

      <h2>Orders and payment</h2>
      <p>
        Payment is processed by PayPal, Google Pay, or Apple Pay at checkout. An
        order is accepted when payment is confirmed. We may cancel an order if
        we suspect fraud, a pricing error, or a supplier shortage, and any
        captured payment will be refunded.
      </p>

      <h2>Shipping and delivery</h2>
      <p>
        Most orders arrive within 7&ndash;14 business days because items ship
        directly from our supplier network. Delivery estimates are not
        guaranteed and can be affected by customs, weather, or carrier delays.
        Any customs duties or import taxes are the customer&apos;s responsibility.
      </p>

      <h2>Returns and refunds</h2>
      <p>
        You may return unused items in their original packaging within 30 days
        of delivery for a refund to the original payment method. Contact{" "}
        <a href="mailto:support@pickmyproducts.com">
          support@pickmyproducts.com
        </a>{" "}
        before returning anything. Items that arrive damaged or incorrect will
        be replaced or refunded. For hygiene reasons, some personal-care items
        may not be returnable once opened.
      </p>

      <h2>Intellectual property</h2>
      <p>
        The PickMyProducts name, logo, and site design belong to us. Supplier
        product images and descriptions are used with permission for the purpose
        of selling those products.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the extent allowed by law, PickMyProducts is not liable for indirect
        or consequential losses arising from your use of the store. Nothing in
        these terms limits rights you have under applicable consumer law.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms as the store changes. The date at the top of
        this page shows when they were last revised. Continued use of the store
        after a change means you accept the updated terms.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms? Email{" "}
        <a href="mailto:support@pickmyproducts.com">
          support@pickmyproducts.com
        </a>
        .
      </p>
    </LegalPage>
  );
}
