import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { issueManualBillOrder, saveBillRecord, syncManualBillPayment } from "./bill-records.js";

function createBillRecordsDatabase() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE bill_records (
    id TEXT PRIMARY KEY,
    bill_number TEXT NOT NULL UNIQUE,
    mode TEXT NOT NULL,
    order_id TEXT,
    customer_name TEXT NOT NULL DEFAULT '',
    table_number TEXT NOT NULL DEFAULT '',
    total INTEGER NOT NULL,
    payment_status TEXT NOT NULL,
    bill_data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE menu_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, unit_cost INTEGER);
  CREATE TABLE orders (
    id TEXT PRIMARY KEY, table_id INTEGER, table_number TEXT NOT NULL, order_type TEXT NOT NULL,
    customer_phone TEXT NOT NULL DEFAULT '', customer_name TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, subtotal INTEGER NOT NULL,
    discount INTEGER NOT NULL, coupon_code TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_id INTEGER, item_name TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL, unit_cost INTEGER,
    original_price INTEGER NOT NULL DEFAULT 0, charged_price INTEGER NOT NULL DEFAULT 0, discount_label TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE order_status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id), status TEXT NOT NULL, changed_by TEXT NOT NULL
  );
  CREATE TABLE payment_transactions (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), transaction_type TEXT NOT NULL,
    payment_method TEXT NOT NULL, amount INTEGER NOT NULL, reference TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE, reference_transaction_id TEXT, recorded_by TEXT NOT NULL, created_at TEXT NOT NULL
  );`);
  return db;
}

function manualSnapshot({ paymentStatus = "paid", total = 200 } = {}) {
  return {
    mode: "manual",
    orderId: null,
    order: {
      id: "MANUAL-1234ABCD",
      orderType: "manual",
      tableNumber: "",
      customerName: "Walk-in",
      customerPhone: "01700000000",
      status: paymentStatus === "paid" ? "Completed" : "Unpaid",
      subtotal: 220,
      discount: 20,
      couponCode: "",
      total: 220,
      items: [
        { name: "Tea", quantity: 2, unitPrice: 100 },
        { name: "Custom snack", quantity: 1, unitPrice: 20 },
      ],
      paidBalance: paymentStatus === "paid" ? total : 0,
      paymentMethods: ["cash"],
      createdAt: "2026-12-04T10:00:00.000Z",
    },
    settings: { cafeName: "SHAHI CAFE", paperSize: "80mm", taxPercent: 0, serviceChargePercent: 0 },
    overrides: { customerName: "Walk-in", discount: 20, note: "" },
    billNumber: "SC-1234ABCD",
    includeQr: false,
    total,
    paymentStatus,
    createdAt: "2026-12-04T10:00:00.000Z",
  };
}

test("issued bill snapshots persist compactly and re-issuing the same bill updates its record", async () => {
  const db = createBillRecordsDatabase();
  try {
    const snapshot = {
      mode: "manual",
      orderId: null,
      order: { id: "MANUAL-1234ABCD", customerName: "Walk-in", tableNumber: "03", items: [{ name: "Tea", quantity: 2, unitPrice: 100 }] },
      settings: { cafeName: "SHAHI CAFE", paperSize: "80mm" },
      overrides: { customerName: "Walk-in", discount: 0, note: "" },
      billNumber: "SC-1234ABCD",
      includeQr: false,
      total: 200,
      paymentStatus: "paid",
      createdAt: "2026-12-04T10:00:00.000Z",
    };

    const first = await saveBillRecord(db, snapshot, "2026-12-04 10:01:00");
    const updated = await saveBillRecord(db, {
      ...snapshot,
      total: 180,
      overrides: { ...snapshot.overrides, discount: 20 },
    }, "2026-12-04 10:02:00");
    const stored = db.prepare("SELECT bill_data AS billData,created_at AS createdAt FROM bill_records WHERE bill_number=?").get("SC-1234ABCD");

    assert.equal(first.id, updated.id);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM bill_records").get().count, 1);
    assert.equal(updated.total, 180);
    assert.equal(stored.createdAt, snapshot.createdAt);
    assert.equal(JSON.parse(stored.billData).overrides.discount, 20);
  } finally {
    db.close();
  }
});

test("issuing a paid manual bill creates one completed order and one Finance payment", async () => {
  const db = createBillRecordsDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,price,unit_cost) VALUES (1,'Tea',100,40)").run();
    const snapshot = manualSnapshot();
    const first = await issueManualBillOrder(db, snapshot, "2026-12-04 10:01:00", "admin@example.test");
    const second = await issueManualBillOrder(db, snapshot, "2026-12-04 10:02:00", "admin@example.test");
    const order = db.prepare("SELECT id,table_number AS tableNumber,order_type AS orderType,status,subtotal,discount,total FROM orders").get();
    const items = db.prepare("SELECT item_id AS itemId,item_name AS name,unit_cost AS unitCost FROM order_items ORDER BY id").all();
    const payment = db.prepare("SELECT payment_method AS paymentMethod,amount FROM payment_transactions").get();

    assert.match(first.orderId, /^SC-[A-F0-9]{32}$/);
    assert.equal(second.orderId, first.orderId);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payment_transactions").get().count, 1);
    assert.deepEqual(order, {
      id: first.orderId, tableNumber: "Counter", orderType: "dine_in",
      status: "Completed", subtotal: 220, discount: 20, total: 200,
    });
    assert.deepEqual(items, [
      { itemId: 1, name: "Tea", unitCost: 40 },
      { itemId: null, name: "Custom snack", unitCost: null },
    ]);
    assert.deepEqual(payment, { paymentMethod: "cash", amount: 200 });
    assert.equal(db.prepare("SELECT order_id AS orderId FROM bill_records").get().orderId, first.orderId);
    await assert.rejects(
      issueManualBillOrder(db, { ...snapshot, total: 210 }, "2026-12-04 10:03:00", "admin@example.test"),
      /already issued/,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
  } finally {
    db.close();
  }
});

test("manual bill order items keep discounted price snapshots", async () => {
  const db = createBillRecordsDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,price,unit_cost) VALUES (1,'Tea',100,40)").run();
    const snapshot = manualSnapshot();
    snapshot.order.subtotal = 200;
    snapshot.order.total = 180;
    snapshot.total = 180;
    snapshot.overrides.discount = 20;
    snapshot.order.items = [
      { name: "Tea", quantity: 2, unitPrice: 90, originalPrice: 100, chargedPrice: 90, discountLabel: "10% OFF", menuItemId: 1 },
    ];
    await issueManualBillOrder(db, snapshot, "2026-12-04 10:01:00", "admin@example.test");
    const item = db.prepare(`SELECT unit_price AS unitPrice,original_price AS originalPrice,
      charged_price AS chargedPrice,discount_label AS discountLabel,unit_cost AS unitCost FROM order_items`).get();
    assert.deepEqual(item, { unitPrice: 90, originalPrice: 100, chargedPrice: 90, discountLabel: "10% OFF", unitCost: 40 });
  } finally {
    db.close();
  }
});

test("issuing an unpaid manual bill creates the order without a Finance payment", async () => {
  const db = createBillRecordsDatabase();
  try {
    const snapshot = manualSnapshot({ paymentStatus: "unpaid" });
    const record = await issueManualBillOrder(db, snapshot, "2026-12-04 10:01:00", "admin@example.test");
    assert.match(record.orderId, /^SC-[A-F0-9]{32}$/);
    assert.equal(db.prepare("SELECT status FROM orders").get().status, "Completed");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payment_transactions").get().count, 0);
  } finally {
    db.close();
  }
});

test("manual order totals include bill tax and service charges", async () => {
  const db = createBillRecordsDatabase();
  try {
    const snapshot = manualSnapshot({ paymentStatus: "unpaid", total: 210 });
    snapshot.settings.taxPercent = 5;
    const record = await issueManualBillOrder(db, snapshot, "2026-12-04 10:01:00", "admin@example.test");
    const order = db.prepare("SELECT subtotal,discount,total FROM orders").get();

    assert.deepEqual(order, { subtotal: 220, discount: 20, total: 210 });
    assert.equal(record.total, 210);
  } finally {
    db.close();
  }
});

test("manual bill record payment status follows recorded payment transactions", async () => {
  const db = createBillRecordsDatabase();
  try {
    const record = await issueManualBillOrder(db, manualSnapshot({ paymentStatus: "unpaid" }), "2026-12-04 10:01:00", "admin@example.test");
    db.prepare(`INSERT INTO payment_transactions
      (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,recorded_by,created_at)
      VALUES ('payment-1',?,'payment','cash',100,'Bill SC-1234ABCD','key-1','admin@example.test','2026-12-04 10:02:00')`).run(record.orderId);

    await syncManualBillPayment(db, record.orderId, 100, "2026-12-04 10:02:00");
    let updated = db.prepare("SELECT payment_status AS paymentStatus,bill_data AS billData FROM bill_records WHERE id=?").get(record.id);
    let snapshot = JSON.parse(updated.billData);
    assert.equal(updated.paymentStatus, "partially_paid");
    assert.equal(snapshot.paymentStatus, "partially_paid");
    assert.equal(snapshot.order.billPaymentStatus, "Partially paid");
    assert.deepEqual(snapshot.order.paymentMethods, ["cash"]);

    db.prepare(`INSERT INTO payment_transactions
      (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,recorded_by,created_at)
      VALUES ('payment-2',?,'payment','card',100,'Bill SC-1234ABCD','key-2','admin@example.test','2026-12-04 10:03:00')`).run(record.orderId);
    await syncManualBillPayment(db, record.orderId, 200, "2026-12-04 10:03:00");
    updated = db.prepare("SELECT payment_status AS paymentStatus,bill_data AS billData FROM bill_records WHERE id=?").get(record.id);
    snapshot = JSON.parse(updated.billData);
    assert.equal(updated.paymentStatus, "paid");
    assert.equal(snapshot.paymentStatus, "paid");
    assert.equal(snapshot.order.paidBalance, 200);
    assert.deepEqual(snapshot.order.paymentMethods, ["cash", "card"]);
  } finally {
    db.close();
  }
});
