import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import ExcelJS from "exceljs";
import { issueManualBillOrder } from "./bill-records.js";
import {
  countExportRows,
  createExportFile,
  formatPdfMoney,
  getDashboardAnalytics,
  executeDeletion,
  executeSelectiveDeletion,
  getDeletionCatalog,
  listSelectiveDeletionRecords,
  normalizeExportRequest,
  normalizeDeletionRequest,
  normalizeSelectiveDeletionRequest,
  previewDeletion,
  previewSelectiveDeletion,
} from "./data-exports.js";

test("export PDFs use a font-safe BDT currency label", () => {
  assert.equal(formatPdfMoney(123456), "BDT 123,456");
});

const dateRange = { startDate: "2026-05-01", endDate: "2026-05-01" };
const secret = "test-only-signing-secret";
const owner = "admin@example.test";

function createDatabase() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE cafe_tables (id INTEGER PRIMARY KEY, table_number TEXT, active INTEGER DEFAULT 1, created_at TEXT);
    CREATE TABLE orders (
      id TEXT PRIMARY KEY, table_id INTEGER REFERENCES cafe_tables(id), table_number TEXT,
      order_type TEXT DEFAULT 'dine_in', customer_name TEXT, customer_phone TEXT, instructions TEXT, status TEXT, subtotal INTEGER, discount INTEGER,
      coupon_code TEXT, total INTEGER, created_at TEXT
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, item_id INTEGER,
      item_name TEXT, quantity INTEGER, unit_price INTEGER, unit_cost INTEGER,
      original_price INTEGER NOT NULL DEFAULT 0, charged_price INTEGER NOT NULL DEFAULT 0, discount_label TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE order_messages (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, created_at TEXT);
    CREATE TABLE order_status_history (
      id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT, changed_by TEXT, changed_at TEXT
    );
    CREATE TABLE order_access_tokens (order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE);
    CREATE TABLE order_message_reads (order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE);
    CREATE TABLE payment_transactions (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      transaction_type TEXT,
      payment_method TEXT,
      amount INTEGER,
      reference_transaction_id TEXT REFERENCES payment_transactions(id),
      reference TEXT DEFAULT '',
      idempotency_key TEXT,
      recorded_by TEXT DEFAULT 'admin',
      created_at TEXT
    );
    CREATE TABLE menu_items (
      id INTEGER PRIMARY KEY, name TEXT, category TEXT, description TEXT, price INTEGER,
      unit_cost INTEGER, image TEXT, available INTEGER DEFAULT 1, featured INTEGER DEFAULT 0, created_at TEXT
    );
    CREATE TABLE customer_reviews (
      id INTEGER PRIMARY KEY,
      menu_item_id INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
      order_id TEXT NOT NULL DEFAULT '',
      menu_item_name TEXT, customer_name TEXT, rating INTEGER, content TEXT, photo_url TEXT,
      verified INTEGER DEFAULT 0, is_demo INTEGER DEFAULT 0, status TEXT DEFAULT 'approved', created_at TEXT
    );
    CREATE TABLE expenses (id INTEGER PRIMARY KEY, title TEXT, amount INTEGER, category TEXT, date TEXT, created_at TEXT);
    CREATE TABLE bill_records (
      id TEXT PRIMARY KEY, bill_number TEXT NOT NULL UNIQUE, mode TEXT NOT NULL, order_id TEXT,
      customer_name TEXT NOT NULL DEFAULT '', table_number TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL,
      payment_status TEXT NOT NULL, bill_data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE coupons (code TEXT PRIMARY KEY, created_at TEXT);
    CREATE TABLE website_settings (id INTEGER PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE finance_metadata (metadata_key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare("INSERT INTO finance_metadata (metadata_key,value) VALUES ('tracking_started_at',?)").run("2026-04-01T00:00:00.000Z");
  return db;
}

test("date filters use Bangladesh day bounds and exclude undated records", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO orders (id,created_at) VALUES (?,?)").run("inside-day", "2026-04-30 18:00:00");
    db.prepare("INSERT INTO orders (id,created_at) VALUES (?,?)").run("outside-day", "2026-05-01 18:00:00");
    db.prepare("INSERT INTO orders (id,created_at) VALUES (?,?)").run("undated", null);
    assert.equal(await countExportRows(db, "orders", dateRange), 1);
  } finally {
    db.close();
  }
});

test("exports create CSV, XLSX, and PDF files from selected database rows", async () => {
  const db = createDatabase();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "shahi-export-test-"));
  try {
    db.prepare(`INSERT INTO orders
      (id,table_number,customer_name,instructions,status,subtotal,discount,coupon_code,total,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      "order-1", "01", "Test Customer", "", "Completed", 500, 0, "", 500, "2026-04-30 20:00:00",
    );
    db.prepare("INSERT INTO order_items (order_id,item_id,item_name,quantity,unit_price,unit_cost) VALUES (?,?,?,?,?,?)")
      .run("order-1", 1, "Test Item", 2, 250, 120);
    db.prepare("INSERT INTO menu_items (id,name,category,created_at) VALUES (1,'Test Item','Coffee',?)").run("2026-04-30 20:00:00");
    for (const format of ["csv", "xlsx", "pdf"]) {
      const request = normalizeExportRequest({
        format,
        categories: ["orders"],
        filters: dateRange,
        selectionMode: "all",
        selectedIds: {},
      });
      const outputPath = path.join(directory, `export.${format}`);
      await createExportFile(db, request, outputPath, undefined, [{ id: "orders", label: "Orders", count: 1 }]);
      const contents = await fs.readFile(outputPath);
      if (format === "csv") assert.match(contents.toString("utf8"), /dataCategory/);
      if (format === "xlsx") {
        assert.equal(contents.subarray(0, 2).toString("ascii"), "PK");
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(contents);
        assert.equal(workbook.getWorksheet("Dashboard")?.getCell("D1").value, "SHAHI CAFE · RESTAURANT REVENUE INSIGHTS");
        assert.equal(workbook.getWorksheet("Orders")?.getRow(2).getCell(2).value, "01");
        const zip = await import("jszip").then(({ default: JSZip }) => JSZip.loadAsync(contents));
        assert.ok(Object.keys(zip.files).some((name) => /^xl\/charts\/chart\d+\.xml$/.test(name)));
        assert.match(await zip.file("xl/worksheets/sheet2.xml").async("string"), /autoFilter/);
      }
      if (format === "pdf") {
        assert.equal(contents.subarray(0, 4).toString("ascii"), "%PDF");
        assert.ok(contents.subarray(-32).includes(Buffer.from("%%EOF")));
      }
    }
  } finally {
    db.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("export dashboard aggregates real order, payment, and menu data for the Dhaka date range", async () => {
  const db = createDatabase();
  try {
    db.prepare(`INSERT INTO orders (id,table_number,order_type,status,subtotal,discount,total,created_at)
      VALUES ('order-1','03','dine_in','Completed',800,50,750,'2026-04-30 20:00:00')`).run();
    db.prepare("INSERT INTO order_items (order_id,item_id,item_name,quantity,unit_price,unit_cost) VALUES ('order-1',1,'Chicken Wrap',2,400,200)").run();
    db.prepare("INSERT INTO menu_items (id,name,category,created_at) VALUES (1,'Chicken Wrap','Food','2026-04-30 20:00:00')").run();
    db.prepare(`INSERT INTO payment_transactions (id,order_id,transaction_type,payment_method,amount,created_at)
      VALUES ('payment-1','order-1','payment','cash',750,'2026-04-30 20:05:00')`).run();
    const report = await getDashboardAnalytics(db, dateRange);
    assert.equal(report.kpis.totalRevenue, 800);
    assert.equal(report.kpis.totalOrders, 1);
    assert.equal(report.kpis.itemQuantity, 2);
    assert.deepEqual(report.charts.byDayName.find((entry) => entry.day === "Friday"), { day: "Friday", amount: 800 });
    assert.deepEqual(report.charts.paymentMethods[0], { label: "cash", value: 750 });
    assert.deepEqual(report.charts.categories[0], { label: "Food", value: 800 });
  } finally {
    db.close();
  }
});

test("manual paid bills appear in Finance revenue, item, category, and payment summaries", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,category,price,unit_cost,created_at) VALUES (1,'Tea','Beverages',100,40,'2026-05-01 00:00:00')").run();
    const snapshot = {
      mode: "manual",
      orderId: null,
      order: {
        id: "MANUAL-1234ABCD", orderType: "manual", tableNumber: "", customerName: "Walk-in",
        customerPhone: "", status: "Completed", subtotal: 200, discount: 0, couponCode: "",
        total: 200, items: [{ name: "Tea", quantity: 2, unitPrice: 100 }], paidBalance: 200,
        paymentMethods: ["mobile_wallet"], createdAt: "2026-05-01T04:00:00.000Z",
      },
      settings: { cafeName: "SHAHI CAFE", paperSize: "80mm", taxPercent: 0, serviceChargePercent: 0 },
      overrides: { customerName: "Walk-in", discount: 0, note: "" },
      billNumber: "SC-1234ABCD",
      includeQr: false,
      total: 200,
      paymentStatus: "paid",
      createdAt: "2026-05-01T04:00:00.000Z",
    };
    await issueManualBillOrder(db, snapshot, "2026-05-01 10:00:00", owner);

    const report = await getDashboardAnalytics(db, dateRange);
    assert.equal(report.kpis.totalRevenue, 200);
    assert.equal(report.kpis.totalOrders, 1);
    assert.equal(report.kpis.itemQuantity, 2);
    assert.deepEqual(report.charts.paymentMethods[0], { label: "mobile_wallet", value: 200 });
    assert.deepEqual(report.charts.categories.find((entry) => entry.label === "Beverages"), { label: "Beverages", value: 200 });
  } finally {
    db.close();
  }
});

test("deletion preview blocks parent deletion when related rows are not selected", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO orders (id,created_at) VALUES (?,?)").run("order-1", "2026-04-30 20:00:00");
    db.prepare("INSERT INTO order_items (order_id) VALUES (?)").run("order-1");
    db.prepare("INSERT INTO customer_reviews (id,order_id,created_at) VALUES (1,?,?)").run("order-1", "2026-04-30 20:05:00");
    const request = normalizeDeletionRequest({ categories: ["orders"], filters: dateRange });
    const preview = await previewDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, false);
    assert.equal(preview.totalCount, 1);
    assert.equal(preview.blockers.find((entry) => entry.label === "Order items")?.count, 1);
    assert.equal(preview.blockers.find((entry) => entry.label === "Reviews linked to orders")?.count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
  } finally {
    db.close();
  }
});

test("confirmed deletion removes selected records transactionally and preserves declared relationships", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO cafe_tables (id,created_at) VALUES (1,?)").run("2026-04-30 18:15:00");
    db.prepare("INSERT INTO orders (id,table_id,created_at) VALUES (?,?,?)").run("order-1", 1, "2026-04-30 20:00:00");
    db.prepare("INSERT INTO order_items (order_id) VALUES (?)").run("order-1");
    db.prepare("INSERT INTO order_messages (order_id,created_at) VALUES (?,?)").run("order-1", "2026-04-30 20:30:00");
    db.prepare("INSERT INTO order_status_history (order_id,changed_at) VALUES (?,?)").run("order-1", "2026-04-30 20:35:00");
    db.prepare("INSERT INTO order_access_tokens (order_id) VALUES (?)").run("order-1");
    db.prepare("INSERT INTO order_message_reads (order_id) VALUES (?)").run("order-1");
    db.prepare("INSERT INTO payment_transactions (id,order_id,created_at) VALUES (?,?,?)").run("payment-1", "order-1", "2026-04-30 20:40:00");
    db.prepare("INSERT INTO payment_transactions (id,order_id,reference_transaction_id,created_at) VALUES (?,?,?,?)").run("refund-1", "order-1", "payment-1", "2026-04-30 20:45:00");
    db.prepare("INSERT INTO menu_items (id,created_at) VALUES (1,?)").run("2026-04-30 18:15:00");
    db.prepare("INSERT INTO customer_reviews (id,menu_item_id,created_at) VALUES (1,1,?)").run("2026-04-30 18:20:00");
    db.prepare("INSERT INTO expenses (id,created_at) VALUES (1,?)").run("2026-04-30 18:25:00");
    db.prepare("INSERT INTO expenses (id,created_at) VALUES (2,?)").run("2026-05-01 20:00:00");
    db.prepare("INSERT INTO coupons (code,created_at) VALUES ('SAVE10',?)").run("2026-04-30 18:30:00");

    const request = normalizeDeletionRequest({
      categories: ["orders", "orderItems", "orderMessages", "orderStatusHistory", "transactions", "expenses", "coupons"],
      filters: dateRange,
    });
    const preview = await previewDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, true);
    assert.equal(preview.totalCount, 8);
    assert.equal(preview.totalRecordsDeleted, 10);
    assert.equal(preview.relatedEffects.find((entry) => entry.label === "Order access tokens")?.count, 1);

    const result = await executeDeletion(db, request, preview.confirmationToken, owner, secret, false);
    assert.equal(result.totalDeleted, 10);
    assert.equal(result.categoryDeleted, 8);
    assert.equal(result.relatedDeleted, 2);
    for (const table of ["orders", "order_items", "order_messages", "order_status_history", "order_access_tokens", "order_message_reads", "payment_transactions", "coupons"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, `${table} should be empty`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM menu_items").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM customer_reviews").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM cafe_tables").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 1, "the out-of-range expense must be preserved");
    assert.equal(db.prepare("SELECT id FROM expenses").get().id, 2);
  } finally {
    db.close();
  }
});

test("transactions referenced outside the range and tables in use are blocked", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO cafe_tables (id,created_at) VALUES (1,?)").run("2026-04-30 18:15:00");
    db.prepare("INSERT INTO orders (id,table_id,created_at) VALUES (?,?,?)").run("order-1", 1, "2026-04-30 19:00:00");
    db.prepare("INSERT INTO payment_transactions (id,order_id,created_at) VALUES (?,?,?)").run("payment-1", "order-1", "2026-04-30 19:00:00");
    db.prepare("INSERT INTO payment_transactions (id,order_id,reference_transaction_id,created_at) VALUES (?,?,?,?)").run("refund-later", "order-1", "payment-1", "2026-05-01 20:00:00");

    const transactionRequest = normalizeDeletionRequest({ categories: ["transactions"], filters: dateRange });
    const transactionPreview = await previewDeletion(db, transactionRequest, owner, secret);
    assert.equal(transactionPreview.canDelete, false);
    assert.equal(transactionPreview.blockers.find((entry) => entry.label === "Linked payment transactions")?.count, 1);

    const tableRequest = normalizeSelectiveDeletionRequest({ selectedRecords: { tables: ["1"] } });
    const tablePreview = await previewSelectiveDeletion(db, tableRequest, owner, secret);
    assert.equal(tablePreview.canDelete, false);
    assert.equal(tablePreview.blockers.find((entry) => entry.label === "Tables with order history")?.count, 1);
  } finally {
    db.close();
  }
});

test("deleting products preserves reviews and reports the database set-null effect", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,created_at) VALUES (1,'Iced Coffee',?)").run("2026-04-30 18:15:00");
    db.prepare("INSERT INTO menu_items (id,name,created_at) VALUES (2,'Mocha',?)").run("2026-04-30 18:15:00");
    db.prepare("INSERT INTO customer_reviews (id,menu_item_id,created_at) VALUES (1,1,?)").run("2026-04-30 18:20:00");
    const request = normalizeSelectiveDeletionRequest({ selectedRecords: { products: ["1"] } });
    const preview = await previewSelectiveDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, true);
    assert.equal(preview.totalRecordsDeleted, 1);
    assert.deepEqual(preview.relatedEffects[0], {
      label: "Reviews kept and detached",
      count: 1,
      note: "The database sets their product reference to null; review records are not deleted.",
      deleted: false,
    });

    await executeSelectiveDeletion(db, request, preview.confirmationToken, owner, secret, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM customer_reviews").get().count, 1);
    assert.equal(db.prepare("SELECT menu_item_id FROM customer_reviews WHERE id=1").get().menu_item_id, null);
  } finally {
    db.close();
  }
});

test("stale deletion confirmation is rejected without deleting newer matching rows", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO expenses (id,created_at) VALUES (1,?)").run("2026-04-30 19:00:00");
    const request = normalizeDeletionRequest({ categories: ["expenses"], filters: dateRange });
    const preview = await previewDeletion(db, request, owner, secret);
    db.prepare("INSERT INTO expenses (id,created_at) VALUES (2,?)").run("2026-04-30 19:30:00");
    await assert.rejects(
      executeDeletion(db, request, preview.confirmationToken, owner, secret, false),
      /changed after preview/,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 2);
  } finally {
    db.close();
  }
});

test("deletion ranges cannot exceed seven days", () => {
  assert.throws(() => normalizeDeletionRequest({
    categories: ["expenses"],
    filters: { startDate: "2026-05-01", endDate: "2026-05-08" },
  }), /maximum seven-day date range/);
});

test("products, reviews, and tables are excluded from date-based bulk deletion and listed individually", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,category,price) VALUES (1,'Iced Coffee','Coffee',220)").run();
    db.prepare("INSERT INTO customer_reviews (id,menu_item_id,menu_item_name,customer_name,rating,content) VALUES (11,1,'Iced Coffee','Amin',5,'Great coffee')").run();
    db.prepare("INSERT INTO cafe_tables (id,table_number,active) VALUES (1,'01',1)").run();

    const catalog = getDeletionCatalog();
    assert.deepEqual(catalog.manualSelection.map((category) => category.id), ["products", "reviews", "tables"]);
    assert.equal(catalog.available.some((category) => ["products", "reviews", "tables"].includes(category.id)), false);
    for (const id of ["products", "reviews", "tables"]) {
      assert.throws(() => normalizeDeletionRequest({ categories: [id], filters: dateRange }), /supported database categories/);
    }

    const products = await listSelectiveDeletionRecords(db, "products");
    const reviews = await listSelectiveDeletionRecords(db, "reviews");
    const tables = await listSelectiveDeletionRecords(db, "tables");
    assert.deepEqual(products.records[0], { id: "1", label: "Iced Coffee", summary: "Coffee · ৳220 · Available" });
    assert.match(reviews.records[0].label, /Iced Coffee · 5\/5/);
    assert.match(reviews.records[0].summary, /Amin: Great coffee/);
    assert.equal(tables.records[0].label, "Table 01");
  } finally {
    db.close();
  }
});

test("manual deletion cannot remove an entire protected category and deletes only selected records", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO menu_items (id,name,category,price) VALUES (1,'Iced Coffee','Coffee',220),(2,'Mocha','Coffee',250)").run();
    db.prepare("INSERT INTO customer_reviews (id,menu_item_id,menu_item_name,customer_name,rating,content) VALUES (11,1,'Iced Coffee','Amin',5,'Great coffee'),(12,2,'Mocha','Sara',4,'Nice mocha')").run();
    db.prepare("INSERT INTO cafe_tables (id,table_number,active) VALUES (1,'01',1),(2,'02',1)").run();
    db.prepare("INSERT INTO orders (id,table_id,created_at) VALUES ('table-order',1,'2026-04-30 20:00:00')").run();

    const allProducts = normalizeSelectiveDeletionRequest({ selectedRecords: { products: ["1", "2"] } });
    const allProductsPreview = await previewSelectiveDeletion(db, allProducts, owner, secret);
    assert.equal(allProductsPreview.canDelete, false);
    assert.match(allProductsPreview.blockers[0].message, /at least one record/i);

    const usedTable = normalizeSelectiveDeletionRequest({ selectedRecords: { tables: ["1"] } });
    const usedTablePreview = await previewSelectiveDeletion(db, usedTable, owner, secret);
    assert.equal(usedTablePreview.canDelete, false);
    assert.equal(usedTablePreview.blockers.find((entry) => entry.label === "Tables with order history")?.count, 1);

    const request = normalizeSelectiveDeletionRequest({ selectedRecords: { products: ["1"], reviews: ["11"] } });
    const preview = await previewSelectiveDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, true);
    assert.deepEqual(preview.selectedRecords.map((category) => category.records.map((record) => record.id)), [["1"], ["11"]]);
    const result = await executeSelectiveDeletion(db, request, preview.confirmationToken, owner, secret, false);
    assert.equal(result.totalDeleted, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM menu_items").get().count, 1);
    assert.equal(db.prepare("SELECT id FROM menu_items").get().id, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM customer_reviews").get().count, 1);
    assert.equal(db.prepare("SELECT id FROM customer_reviews").get().id, 12);

    const unusedTable = normalizeSelectiveDeletionRequest({ selectedRecords: { tables: ["2"] } });
    const unusedTablePreview = await previewSelectiveDeletion(db, unusedTable, owner, secret);
    assert.equal(unusedTablePreview.canDelete, true);
    await executeSelectiveDeletion(db, unusedTable, unusedTablePreview.confirmationToken, owner, secret, false);
    assert.equal(db.prepare("SELECT id FROM cafe_tables").get().id, 1);
  } finally {
    db.close();
  }
});

test("owner all-time deletion clears selected business data, resets settings, and preserves relationships", async () => {
  const db = createDatabase();
  const defaultSettings = { address: "Default location", phone: "", story: { intro: "Welcome" } };
  try {
    db.prepare("INSERT INTO cafe_tables (id,table_number,created_at) VALUES (1,'01',NULL)").run();
    db.prepare("INSERT INTO orders (id,table_id,created_at) VALUES ('old-order',1,'2020-01-01 10:00:00')").run();
    db.prepare("INSERT INTO order_items (order_id) VALUES ('old-order')").run();
    db.prepare("INSERT INTO order_messages (order_id,created_at) VALUES ('old-order',NULL)").run();
    db.prepare("INSERT INTO order_status_history (order_id,changed_at) VALUES ('old-order',NULL)").run();
    db.prepare("INSERT INTO order_access_tokens (order_id) VALUES ('old-order')").run();
    db.prepare("INSERT INTO order_message_reads (order_id) VALUES ('old-order')").run();
    db.prepare("INSERT INTO payment_transactions (id,order_id,created_at) VALUES ('payment','old-order',NULL)").run();
    db.prepare("INSERT INTO menu_items (id,name,created_at) VALUES (1,'Old product',NULL)").run();
    db.prepare("INSERT INTO customer_reviews (id,menu_item_id,order_id,created_at) VALUES (1,1,'old-order',NULL)").run();
    db.prepare("INSERT INTO expenses (id,created_at) VALUES (1,NULL)").run();
    db.prepare("INSERT INTO coupons (code,created_at) VALUES ('ROYAL10',NULL),('OLD10','2020-01-01 10:00:00')").run();
    db.prepare("INSERT INTO website_settings (id,settings) VALUES (1,?)").run(JSON.stringify({ address: "Custom location" }));

    const categories = ["orders", "orderItems", "transactions", "expenses", "orderMessages", "orderStatusHistory", "coupons", "products", "reviews", "tables", "websiteSettings"];
    const request = normalizeDeletionRequest({ categories, allTime: true, filters: {} }, { owner: true });
    const preview = await previewDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, true);
    assert.equal(preview.categoryCounts.find((entry) => entry.id === "coupons")?.count, 2);
    assert.equal(preview.categoryCounts.find((entry) => entry.id === "websiteSettings")?.count, 1);
    assert.equal(preview.relatedEffects.find((entry) => entry.label === "Order access tokens")?.count, 1);
    assert.equal(preview.totalRecordsDeleted, 14);

    const result = await executeDeletion(db, request, preview.confirmationToken, owner, secret, false, defaultSettings);
    assert.equal(result.totalDeleted, 14);
    for (const table of ["orders", "order_items", "order_messages", "order_status_history", "order_access_tokens", "order_message_reads", "payment_transactions", "menu_items", "customer_reviews", "expenses", "coupons", "cafe_tables"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, `${table} should be empty`);
    }
    assert.deepEqual(JSON.parse(db.prepare("SELECT settings FROM website_settings WHERE id=1").get().settings), defaultSettings);
  } finally {
    db.close();
  }
});

test("owner can permanently delete bill records without deleting their orders or payments", async () => {
  const db = createDatabase();
  try {
    db.prepare("INSERT INTO orders (id,created_at) VALUES ('order-1','2026-04-30 20:00:00')").run();
    db.prepare(`INSERT INTO payment_transactions
      (id,order_id,transaction_type,payment_method,amount,created_at)
      VALUES ('payment-1','order-1','payment','cash',500,'2026-04-30 20:05:00')`).run();
    db.prepare(`INSERT INTO bill_records
      (id,bill_number,mode,order_id,total,payment_status,bill_data,created_at,updated_at)
      VALUES ('record-1','SC-1234ABCD','order','order-1',500,'paid','{}','2026-04-30 20:06:00','2026-04-30 20:06:00')`).run();

    const catalog = getDeletionCatalog({ owner: true });
    assert.ok(catalog.available.some((category) => category.id === "billRecords"));
    const request = normalizeDeletionRequest({ categories: ["billRecords"], allTime: true, filters: {} }, { owner: true });
    const preview = await previewDeletion(db, request, owner, secret);
    assert.equal(preview.canDelete, true);
    assert.equal(preview.categoryCounts.find((entry) => entry.id === "billRecords")?.count, 1);
    const result = await executeDeletion(db, request, preview.confirmationToken, owner, secret, false);

    assert.equal(result.totalDeleted, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM bill_records").get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payment_transactions").get().count, 1);
  } finally {
    db.close();
  }
});
