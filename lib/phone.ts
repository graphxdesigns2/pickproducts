/**
 * Phone numbers are required by CJ for every real shipping order. Collecting
 * one at checkout keeps fulfillment from failing when PayPal or a wallet does
 * not return a phone number.
 */
export function cleanPhone(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/**
 * Accept common international formats: digits, spaces, dashes, dots,
 * parentheses and a leading plus. E.164 allows at most 15 digits; 7 is the
 * shortest usable subscriber number.
 */
export function isValidPhone(value: unknown): boolean {
  const phone = cleanPhone(value);
  if (!phone) return false;
  if (!/^[+()\-.\s\d]+$/.test(phone)) return false;

  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}
