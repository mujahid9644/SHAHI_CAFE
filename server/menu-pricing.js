export function normalizeMenuDiscount({
  price,
  discountType = null,
  discountValue = 0,
  discountStartsAt = null,
  discountEndsAt = null,
}) {
  if (!Number.isSafeInteger(price) || price < 0) throw new Error("Enter a valid menu price.");
  if (discountType !== null && !["percent", "fixed"].includes(discountType)) {
    throw new Error("Choose a valid discount type.");
  }
  if (!Number.isSafeInteger(discountValue) || discountValue < 0) {
    throw new Error("Discount value must be a whole amount greater than or equal to zero.");
  }
  if (discountType === null && discountValue !== 0) throw new Error("Choose a discount type.");
  if (discountType === "percent" && discountValue > 99) throw new Error("Percent discounts must be from 1% to 99%.");
  if (discountType === "fixed" && discountValue > 0 && discountValue >= price) {
    throw new Error("Fixed discounts must be less than the menu price.");
  }
  if (discountValue > 0 && discountType === "percent" && discountValue < 1) {
    throw new Error("Percent discounts must be from 1% to 99%.");
  }
  if (discountValue > 0 && discountType === "fixed" && discountValue < 1) {
    throw new Error("Fixed discounts must be greater than zero.");
  }

  const normalizeDate = (value, label) => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
      throw new Error(`Enter a valid discount ${label} date.`);
    }
    return new Date(value).toISOString();
  };
  const startsAt = normalizeDate(discountStartsAt, "start");
  const endsAt = normalizeDate(discountEndsAt, "end");
  if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
    throw new Error("Discount end date must be after its start date.");
  }

  if (!discountValue) return { discountType: null, discountValue: 0, discountStartsAt: null, discountEndsAt: null };
  return { discountType, discountValue, discountStartsAt: startsAt, discountEndsAt: endsAt };
}

export function getEffectivePrice(item, now = new Date()) {
  const price = Number(item.price);
  if (!Number.isSafeInteger(price) || price < 0) throw new Error("Menu item price is invalid.");

  const discountType = item.discountType ?? item.discount_type ?? null;
  const discountValue = Number(item.discountValue ?? item.discount_value ?? 0);
  const startsAt = item.discountStartsAt ?? item.discount_starts_at ?? null;
  const endsAt = item.discountEndsAt ?? item.discount_ends_at ?? null;
  const timestamp = now instanceof Date ? now.getTime() : Date.parse(now);
  const startTime = startsAt ? Date.parse(startsAt) : null;
  const endTime = endsAt ? Date.parse(endsAt) : null;
  const isScheduled = (!startTime || timestamp >= startTime) && (!endTime || timestamp < endTime);
  const isValid = Number.isSafeInteger(discountValue) && discountValue > 0
    && (discountType === "percent" && discountValue <= 99
      || discountType === "fixed" && discountValue < price);

  if (!isValid || !isScheduled) {
    return { finalPrice: price, hasDiscount: false, savedAmount: 0, discountLabel: "", discountPercent: 0, discountEndsAt: endsAt };
  }

  const finalPrice = discountType === "percent"
    ? Math.round(price * (100 - discountValue) / 100)
    : Math.max(price - discountValue, 0);
  const savedAmount = price - finalPrice;
  if (!savedAmount) {
    return { finalPrice: price, hasDiscount: false, savedAmount: 0, discountLabel: "", discountPercent: 0, discountEndsAt: endsAt };
  }
  return {
    finalPrice,
    hasDiscount: true,
    savedAmount,
    discountLabel: discountType === "percent" ? `${discountValue}% OFF` : `৳${discountValue} OFF`,
    discountPercent: Math.round(savedAmount / price * 100),
    discountEndsAt: endsAt,
  };
}
