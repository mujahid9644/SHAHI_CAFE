import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateBillPaymentAmount,
  calculateBillTotals,
  createBillPdf,
  defaultBillSettings,
  formatBillPdfMoney,
  normalizeBillItems,
  normalizePricedBillItems,
  normalizeBillOverrides,
  normalizeBillSettings,
} from "./bills.js";

test("bill PDFs use a font-safe currency label", () => {
  assert.equal(formatBillPdfMoney(1234, "৳"), "BDT 1,234");
  assert.equal(formatBillPdfMoney(1234, "$"), "$1,234");
});

test("new bill settings default to thermal receipt paper", () => {
  assert.equal(defaultBillSettings().paperSize, "80mm");
});

test("thermal receipt PDF keeps a small issued bill on one page", async () => {
  const settings = { ...defaultBillSettings(), paperSize: "80mm" };
  const order = {
    id: "MANUAL-THERMAL",
    orderType: "manual",
    tableNumber: "03",
    customerName: "Walk-in",
    customerPhone: "",
    createdAt: "2026-12-04T10:00:00.000Z",
    subtotal: 1800,
    discount: 0,
    couponCode: "",
    total: 1800,
    items: Array.from({ length: 6 }, (_, index) => ({
      name: `Thermal receipt test item ${index + 1}`,
      quantity: 1,
      unitPrice: 300,
    })),
    paidBalance: 1800,
    paymentMethods: ["cash"],
  };
  const { buffer } = await createBillPdf(order, settings, {}, { billNumber: "SC-THERMAL" });
  const pageCount = (buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length;
  assert.equal(pageCount, 1);
});

test("bill payment settlement records only the outstanding amount", () => {
  assert.equal(calculateBillPaymentAmount(900, 250), 650);
  assert.equal(calculateBillPaymentAmount(900, 900), 0);
  assert.equal(calculateBillPaymentAmount(900, 1000), 0);
  assert.throws(() => calculateBillPaymentAmount(-1, 0), /balance is invalid/);
});

test("manual and add-on bill items are normalized without altering source orders", async () => {
  const additions = normalizeBillItems([{ name: "Extra latte", quantity: 2, unitPrice: 220 }]);
  assert.equal(additions.subtotal, 440);
  assert.deepEqual(additions.items, [{ name: "Extra latte", quantity: 2, unitPrice: 220 }]);
  assert.deepEqual(normalizeBillItems([], { allowEmpty: true }), { items: [], subtotal: 0 });
  assert.throws(() => normalizeBillItems([{ name: "   ", quantity: 1, unitPrice: 10 }]), /item name/);
  assert.throws(() => normalizeBillItems([{ name: "Coffee", quantity: 101, unitPrice: 10 }]), /quantity/);

  const settings = defaultBillSettings();
  const manualOrder = {
    id: "MANUAL-TEST",
    orderType: "manual",
    tableNumber: "",
    customerName: "Walk-in",
    customerPhone: "",
    createdAt: "2026-12-04T10:00:00.000Z",
    subtotal: additions.subtotal,
    discount: 0,
    couponCode: "",
    total: additions.subtotal,
    items: additions.items,
    paidBalance: additions.subtotal,
    paymentMethods: ["cash"],
  };
  const result = await createBillPdf(manualOrder, settings, {}, { billNumber: "SC-1234ABCD" });
  assert.equal(result.billNumber, "SC-1234ABCD");
  assert.equal(result.paymentStatus, "Paid");
  assert.equal(result.totals.total, 440);
});

test("priced bill items accept custom lines and snapshot the effective menu price", async () => {
  const menuItem = {
    id: 1,
    name: "test",
    price: 4000,
    discountType: "percent",
    discountValue: 15,
  };
  const result = await normalizePricedBillItems([
    { name: "test", quantity: 1, unitPrice: 4000, menuItemId: 1 },
    { name: "Extra sauce", quantity: 1, unitPrice: 100 },
  ], {
    lookupMenuItem: async (id) => id === menuItem.id ? menuItem : null,
    now: new Date("2026-12-05T00:00:00.000Z"),
  });

  assert.equal(result.subtotal, 3500);
  assert.deepEqual(result.items, [
    { name: "test", quantity: 1, unitPrice: 3400, menuItemId: 1, originalPrice: 4000, chargedPrice: 3400, discountLabel: "15% OFF" },
    { name: "Extra sauce", quantity: 1, unitPrice: 100, originalPrice: 100, chargedPrice: 100, discountLabel: "" },
  ]);
  await assert.rejects(
    normalizePricedBillItems([{ name: "Free extra", quantity: 1, unitPrice: 0 }], { lookupMenuItem: async () => null }),
    /Custom item price must be greater than zero/,
  );
  await assert.rejects(
    normalizePricedBillItems([{ name: "Unavailable", quantity: 1, unitPrice: 100, menuItemId: 2 }], { lookupMenuItem: async () => null }),
    /selected menu item is no longer available/,
  );
});

test("bill settings and per-copy edits are validated without changing order totals", async () => {
  const settings = normalizeBillSettings({
    ...defaultBillSettings({ address: "Dhaka", phone: "0123" }),
    taxPercent: 5,
    serviceChargePercent: 10,
    paperSize: "80mm",
  });
  const order = {
    id: "SC-0123456789ABCDEF0123456789ABCDEF",
    orderType: "dine_in",
    tableNumber: "03",
    customerName: "Original customer",
    customerPhone: "01700000000",
    createdAt: "2026-12-04 10:00:00",
    subtotal: 1000,
    discount: 100,
    couponCode: "SAVE10",
    total: 900,
    items: [{ name: "Coffee", quantity: 2, unitPrice: 500 }],
    paidBalance: 0,
    paymentMethods: [],
  };
  const edits = normalizeBillOverrides({ discount: "200", customerName: "Updated name", note: "Print-only note" }, order.subtotal);
  assert.deepEqual(calculateBillTotals(order, settings, edits), {
    subtotal: 1000,
    discount: 200,
    taxableAmount: 800,
    tax: 40,
    serviceCharge: 80,
    total: 920,
  });
  const { buffer, billNumber, totals, paymentStatus } = await createBillPdf(order, settings, edits, { includeQr: true });
  assert.equal(buffer.subarray(0, 4).toString("ascii"), "%PDF");
  assert.equal(billNumber, "SC-89ABCDEF");
  assert.equal(totals.total, 920);
  assert.equal(paymentStatus, "Unpaid");
  assert.equal(order.discount, 100);
  assert.equal(order.customerName, "Original customer");
  assert.throws(() => normalizeBillOverrides({ discount: 1001 }, order.subtotal), /subtotal/);
});

test("bill settings reject unsupported paper sizes and unsafe logo paths", () => {
  assert.throws(() => normalizeBillSettings({ ...defaultBillSettings(), paperSize: "letter" }), /A4 or 80mm/);
  assert.throws(() => normalizeBillSettings({ ...defaultBillSettings(), logoUrl: "/uploads/../private.png" }), /secure HTTPS/);
});
