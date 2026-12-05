type PriceTagProps = {
  price: number;
  finalPrice?: number;
  hasDiscount?: boolean;
  discountLabel?: string;
  savedAmount?: number;
  showSavings?: boolean;
  currencySymbol?: string;
  className?: string;
};

const money = (amount: number, symbol: string) => `${symbol}${Number(amount || 0).toLocaleString("en-BD")}`;

export function DiscountBadge({ label, endsAt, className = "" }: { label: string; endsAt?: string | null; className?: string }) {
  const endTime = endsAt ? Date.parse(endsAt) : NaN;
  const endsSoon = Number.isFinite(endTime) && endTime > Date.now() && endTime - Date.now() <= 48 * 60 * 60 * 1000;
  return <span className={`discount-badge ${className}`.trim()}>
    <span>{label}</span>
    {endsSoon && <small>Ends soon</small>}
  </span>;
}

export function PriceTag({
  price,
  finalPrice = price,
  hasDiscount = false,
  discountLabel = "",
  savedAmount = price - finalPrice,
  showSavings = false,
  currencySymbol = "৳",
  className = "",
}: PriceTagProps) {
  if (!hasDiscount || finalPrice >= price) {
    return <strong className={`price-tag ${className}`.trim()}>{money(price, currencySymbol)}</strong>;
  }
  return <strong
    className={`price-tag price-tag-discounted ${className}`.trim()}
    aria-label={`Original price ${money(price, currencySymbol)}, now ${money(finalPrice, currencySymbol)}, ${discountLabel}`}
  >
    <del>{money(price, currencySymbol)}</del>
    <ins>{money(finalPrice, currencySymbol)}</ins>
    {showSavings && savedAmount > 0 && <small>Save {money(savedAmount, currencySymbol)}</small>}
  </strong>;
}
