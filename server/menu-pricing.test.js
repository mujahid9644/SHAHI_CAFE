import assert from "node:assert/strict";
import test from "node:test";
import { getEffectivePrice, normalizeMenuDiscount } from "./menu-pricing.js";

const now = new Date("2026-12-05T12:00:00.000Z");
const item = (discountType, discountValue, schedule = {}) => ({
  price: 560,
  discountType,
  discountValue,
  ...schedule,
});

test("effective menu price handles percentage rounding and boundaries", () => {
  assert.equal(getEffectivePrice(item(null, 0), now).finalPrice, 560);
  assert.equal(getEffectivePrice(item("percent", 0), now).hasDiscount, false);
  assert.deepEqual(
    getEffectivePrice(item("percent", 10), now),
    { finalPrice: 504, hasDiscount: true, savedAmount: 56, discountLabel: "10% OFF", discountPercent: 10, discountEndsAt: null },
  );
  assert.equal(getEffectivePrice(item("percent", 99), now).finalPrice, 6);
  assert.equal(getEffectivePrice({ price: 99, discountType: "percent", discountValue: 1 }, now).finalPrice, 98);
});

test("effective menu price handles fixed amounts and schedules", () => {
  assert.equal(getEffectivePrice(item("fixed", 50), now).finalPrice, 510);
  assert.equal(getEffectivePrice(item("percent", 10, { discountStartsAt: "2026-12-05T12:01:00Z" }), now).hasDiscount, false);
  assert.equal(getEffectivePrice(item("percent", 10, { discountEndsAt: "2026-12-05T11:59:59Z" }), now).hasDiscount, false);
  assert.equal(getEffectivePrice(item("percent", 10, { discountStartsAt: null, discountEndsAt: null }), now).hasDiscount, true);
});

test("menu discount validation rejects invalid values, prices, and date ranges", () => {
  assert.throws(() => normalizeMenuDiscount({ price: 560, discountType: "fixed", discountValue: 560 }), /less than the menu price/);
  assert.throws(() => normalizeMenuDiscount({ price: 560, discountType: "percent", discountValue: 100 }), /1% to 99%/);
  assert.throws(() => normalizeMenuDiscount({ price: 560, discountType: "other", discountValue: 10 }), /valid discount type/);
  assert.throws(() => normalizeMenuDiscount({ price: 560, discountType: "fixed", discountValue: -1 }), /whole amount/);
  assert.throws(() => normalizeMenuDiscount({
    price: 560,
    discountType: "percent",
    discountValue: 10,
    discountStartsAt: "2026-12-06T00:00:00Z",
    discountEndsAt: "2026-12-05T00:00:00Z",
  }), /end date must be after/);
});
