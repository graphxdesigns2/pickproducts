"use client";
import { useCurrency } from "@/context/CurrencyContext";

export default function CurrencySelector() {
  const { currency, setCurrency } = useCurrency();

  return (
    <span className="currency-wrap">
      <select
        value={currency}
        onChange={(e) => setCurrency(e.target.value)}
        className="currency-select"
        aria-label="Select Currency"
      >
        <option value="USD">$ USD</option>
        <option value="CAD">CA$ CAD</option>
        <option value="EUR">€ EUR</option>
        <option value="GBP">£ GBP</option>
      </select>
      <svg
        className="currency-chevron"
        width="10"
        height="6"
        viewBox="0 0 10 6"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M1 1l4 4 4-4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
