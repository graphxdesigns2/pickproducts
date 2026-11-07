/**
 * True only for a genuine markdown. The old CJ sync wrote
 * `was = price × 1.25` on every product, so that exact ratio is treated as a
 * fabricated sale even before the database cleanup runs.
 */
export function hasRealDiscount(price, was) {
  const current = Number(price);
  const original = Number(was);

  if (!Number.isFinite(current) || !Number.isFinite(original)) return false;
  if (original <= current) return false;
  if (Math.abs(original - current * 1.25) <= 0.02) return false;

  return true;
}

export function getCartTotals(cart = []) {
  const subtotal = cart.reduce((s, c) => {
    const price = Number(c.price) || 0;
    const qty = Number(c.qty) || 1;
    return s + price * qty;
  }, 0);

  const shipping = subtotal >= 50 || subtotal === 0 ? 0 : 5.99;
  const tax = subtotal * 0.07;
  const total = subtotal + shipping + tax;

  return {
    subtotal: Number(subtotal.toFixed(2)),
    shipping: Number(shipping.toFixed(2)),
    tax: Number(tax.toFixed(2)),
    total: Number(total.toFixed(2)),
  };
}