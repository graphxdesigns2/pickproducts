import LegalPage from "@/components/LegalPage";

export const metadata = {
  title: "Privacy Policy | PickMyProducts",
  description:
    "How PickMyProducts collects, uses, and protects your personal information.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="November 2026">
      <p>
        PickMyProducts.com respects your privacy. This policy explains what
        information we collect when you use our store and how we use it.
      </p>

      <h2>Information we collect</h2>
      <ul>
        <li>
          Contact and shipping details you give us, such as your name, email
          address, phone number, and delivery address.
        </li>
        <li>
          Order details, including the products you buy and the amount charged.
        </li>
        <li>
          Account details if you create an account, such as your email address
          and a hashed password.
        </li>
        <li>
          Basic technical information needed to run the site, such as your
          browser type and the pages you visit.
        </li>
      </ul>
      <p>
        Payment is handled by PayPal, Google Pay, or Apple Pay. We do not receive
        or store your full card number.
      </p>

      <h2>How we use your information</h2>
      <ul>
        <li>To process and deliver your orders.</li>
        <li>To respond to support requests and order questions.</li>
        <li>To detect fraud and keep the store secure.</li>
        <li>To improve our catalogue, pricing, and site experience.</li>
        <li>To send order updates and, if you opt in, occasional store news.</li>
      </ul>

      <h2>When we share information</h2>
      <p>
        We share only what is needed to fulfil your order. This can include our
        suppliers and shipping carriers (name and delivery address), and our
        payment processors (transaction details). We do not sell your personal
        information.
      </p>

      <h2>Cookies and local storage</h2>
      <p>
        The store uses your browser&apos;s local storage to remember your cart and
        your preferred currency. We may also use cookies that are necessary for
        checkout, fraud prevention, and basic analytics.
      </p>

      <h2>Retention and your choices</h2>
      <p>
        We keep order records for as long as needed to meet legal, tax, and
        accounting obligations. You can ask us to access, correct, or delete
        your personal information by emailing{" "}
        <a href="mailto:support@pickmyproducts.com">
          support@pickmyproducts.com
        </a>
        . Some records may need to be kept for legal reasons.
      </p>

      <h2>Children</h2>
      <p>
        The store is not directed to children under 13, and we do not knowingly
        collect their personal information.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        We may update this policy as the store changes. The date at the top of
        this page shows when it was last revised.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about privacy? Email{" "}
        <a href="mailto:support@pickmyproducts.com">
          support@pickmyproducts.com
        </a>
        .
      </p>
    </LegalPage>
  );
}
