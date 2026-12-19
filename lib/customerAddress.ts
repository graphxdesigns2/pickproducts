/**
 * Customers store their shipping address in a single `address` text column
 * (collections/Customers.ts). The account form submits a structured object,
 * which Payload's text field serialises to a JSON string, so reading it back
 * needs a parser instead of `customer.address?.street` (which is always
 * undefined on a string and made the form look empty after saving).
 *
 * These helpers accept the stored JSON string, an already-parsed object, and
 * an old plain-text address, so existing records keep working.
 */

export type CustomerAddress = {
  street: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

export const EMPTY_CUSTOMER_ADDRESS: CustomerAddress = {
  street: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
};

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function parseCustomerAddress(value: unknown): CustomerAddress {
  let source: unknown = value;

  if (typeof source === "string") {
    const trimmed = source.trim();
    if (!trimmed) return { ...EMPTY_CUSTOMER_ADDRESS };

    if (trimmed.startsWith("{")) {
      try {
        source = JSON.parse(trimmed);
      } catch {
        source = null;
      }
    } else {
      // Legacy plain-text address: keep it in the street field so it is not
      // lost when the form is next saved.
      return { ...EMPTY_CUSTOMER_ADDRESS, street: trimmed };
    }
  }

  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return { ...EMPTY_CUSTOMER_ADDRESS };
  }

  const address = source as Record<string, unknown>;
  return {
    street: text(address.street ?? address.line1),
    city: text(address.city),
    state: text(address.state ?? address.province),
    postalCode: text(
      address.postalCode ?? address.postal_code ?? address.zip
    ),
    country: text(address.country ?? address.countryCode),
  };
}

/** Convert the form fields into the JSON string stored in the text column. */
export function serializeCustomerAddress(value: unknown): string {
  const address = parseCustomerAddress(value);
  return JSON.stringify({
    street: address.street.trim(),
    city: address.city.trim(),
    state: address.state.trim(),
    postalCode: address.postalCode.trim(),
    country: address.country.trim(),
  });
}
