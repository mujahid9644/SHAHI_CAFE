import { randomBytes, randomUUID } from "node:crypto";

const insertBillRecordSql = `
    INSERT INTO bill_records (
      id,bill_number,mode,order_id,customer_name,table_number,total,payment_status,bill_data,created_at,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(bill_number) DO UPDATE SET
      mode=excluded.mode,order_id=excluded.order_id,customer_name=excluded.customer_name,
      table_number=excluded.table_number,total=excluded.total,payment_status=excluded.payment_status,
      bill_data=excluded.bill_data,updated_at=excluded.updated_at
  `;
const billRecordSql = `
    SELECT id,bill_number AS billNumber,mode,order_id AS orderId,customer_name AS customerName,
      table_number AS tableNumber,total,payment_status AS paymentStatus,created_at AS createdAt,updated_at AS updatedAt
    FROM bill_records WHERE bill_number=?
  `;

function billRecordValues(snapshot, updatedAt) {
  return [
    randomUUID(),
    snapshot.billNumber,
    snapshot.mode,
    snapshot.orderId,
    snapshot.overrides.customerName || snapshot.order.customerName || "",
    snapshot.order.tableNumber || "",
    snapshot.total,
    snapshot.paymentStatus,
    JSON.stringify(snapshot),
    snapshot.createdAt || updatedAt,
    updatedAt,
  ];
}

export function saveBillRecordSync(db, snapshot, updatedAt) {
  db.prepare(insertBillRecordSql).run(...billRecordValues(snapshot, updatedAt));
  return db.prepare(billRecordSql).get(snapshot.billNumber);
}

export async function saveBillRecord(db, snapshot, updatedAt) {
  await db.prepare(insertBillRecordSql).run(...billRecordValues(snapshot, updatedAt));
  return db.prepare(billRecordSql).get(snapshot.billNumber);
}

function manualBillFingerprint(snapshot) {
  const { order, settings, overrides, billNumber, includeQr, total, paymentStatus } = snapshot;
  return JSON.stringify({
    order: {
      tableNumber: order.tableNumber,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      subtotal: order.subtotal,
      items: order.items,
      paymentMethods: order.paymentMethods,
    },
    settings,
    overrides,
    billNumber,
    includeQr,
    total,
    paymentStatus,
  });
}

function createIssuedSnapshot(snapshot, orderId, updatedAt) {
  return {
    ...snapshot,
    orderId,
    order: {
      ...snapshot.order,
      id: orderId,
      status: "Completed",
      total: snapshot.total,
      paidBalance: snapshot.paymentStatus === "paid" ? snapshot.total : 0,
      createdAt: updatedAt,
    },
    createdAt: updatedAt,
  };
}

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

function insertManualOrder(tx, snapshot, orderId, updatedAt, recordedBy, asyncMode) {
  const order = snapshot.order;
  const discount = snapshot.overrides.discount ?? 0;
  const total = snapshot.total;
  const tableNumber = order.tableNumber || "Counter";
  const record = (operation) => operation(
    "INSERT INTO orders (id,table_id,table_number,order_type,customer_phone,customer_name,instructions,status,subtotal,discount,coupon_code,total,created_at) VALUES (?,NULL,?,'dine_in',?,?,?,'Completed',?,?, '',?,?)",
    [orderId, tableNumber, order.customerPhone || "", order.customerName || "", `Manual bill ${snapshot.billNumber}`, order.subtotal, discount, total, updatedAt],
  );
  const addItems = asyncMode
    ? async () => {
      await record((sql, values) => tx.prepare(sql).run(...values));
      for (const item of order.items) {
        const menuItem = item.menuItemId
          ? await tx.prepare("SELECT id,unit_cost AS unitCost FROM menu_items WHERE id=?").get(item.menuItemId)
          : await tx.prepare("SELECT id,unit_cost AS unitCost FROM menu_items WHERE name=? AND price=? ORDER BY id LIMIT 1").get(item.name, item.unitPrice);
        await tx.prepare(`INSERT INTO order_items
          (order_id,item_id,item_name,quantity,unit_price,unit_cost,original_price,charged_price,discount_label)
          VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(orderId, menuItem?.id ?? null, item.name, item.quantity, item.unitPrice, menuItem?.unitCost ?? null, item.originalPrice ?? item.unitPrice, item.chargedPrice ?? item.unitPrice, item.discountLabel || "");
      }
      await tx.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,'Completed','admin')").run(orderId);
      if (snapshot.paymentStatus === "paid" && snapshot.total > 0) {
        await tx.prepare(`INSERT INTO payment_transactions
          (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,reference_transaction_id,recorded_by,created_at)
          VALUES (?,?,'payment',?,?,?,?,NULL,?,?)`).run(
          randomUUID(), orderId, order.paymentMethods?.[0] || "cash", snapshot.total,
          `Bill ${snapshot.billNumber}`, randomUUID(), recordedBy, updatedAt,
        );
      }
    }
    : () => {
      record((sql, values) => tx.prepare(sql).run(...values));
      for (const item of order.items) {
        const menuItem = item.menuItemId
          ? tx.prepare("SELECT id,unit_cost AS unitCost FROM menu_items WHERE id=?").get(item.menuItemId)
          : tx.prepare("SELECT id,unit_cost AS unitCost FROM menu_items WHERE name=? AND price=? ORDER BY id LIMIT 1").get(item.name, item.unitPrice);
        tx.prepare(`INSERT INTO order_items
          (order_id,item_id,item_name,quantity,unit_price,unit_cost,original_price,charged_price,discount_label)
          VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(orderId, menuItem?.id ?? null, item.name, item.quantity, item.unitPrice, menuItem?.unitCost ?? null, item.originalPrice ?? item.unitPrice, item.chargedPrice ?? item.unitPrice, item.discountLabel || "");
      }
      tx.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,'Completed','admin')").run(orderId);
      if (snapshot.paymentStatus === "paid" && snapshot.total > 0) {
        tx.prepare(`INSERT INTO payment_transactions
          (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,reference_transaction_id,recorded_by,created_at)
          VALUES (?,?,'payment',?,?,?,?,NULL,?,?)`).run(
          randomUUID(), orderId, order.paymentMethods?.[0] || "cash", snapshot.total,
          `Bill ${snapshot.billNumber}`, randomUUID(), recordedBy, updatedAt,
        );
      }
    };
  return addItems();
}

export async function syncManualBillPayment(db, orderId, paidBalance, updatedAt) {
  const records = await db.prepare("SELECT id,bill_data AS billData FROM bill_records WHERE order_id=? AND mode='manual'").all(orderId);
  const methods = await db.prepare(`
    SELECT DISTINCT t.payment_method AS paymentMethod FROM payment_transactions t
    WHERE t.order_id=? AND t.transaction_type='payment' AND NOT EXISTS (
      SELECT 1 FROM payment_transactions v WHERE v.transaction_type='void' AND v.reference_transaction_id=t.id
    )
  `).all(orderId);
  const paymentMethods = methods.map((entry) => entry.paymentMethod).filter(Boolean);
  for (const record of records) {
    const snapshot = JSON.parse(record.billData);
    const total = Number(snapshot.total);
    const paymentStatus = paidBalance >= total ? "paid" : paidBalance > 0 ? "partially_paid" : "unpaid";
    snapshot.paymentStatus = paymentStatus;
    snapshot.order.paidBalance = paidBalance;
    snapshot.order.total = total;
    snapshot.order.paymentMethods = paymentMethods;
    snapshot.order.billPaymentStatus = paymentStatus === "paid"
      ? "Paid" : paymentStatus === "partially_paid" ? "Partially paid" : "Unpaid";
    await db.prepare(`
      UPDATE bill_records
      SET total=?,payment_status=?,bill_data=?,updated_at=?
      WHERE id=?
    `).run(total, paymentStatus, JSON.stringify(snapshot), updatedAt, record.id);
  }
}

export async function issueManualBillOrder(db, snapshot, updatedAt, recordedBy, asyncDatabase = false) {
  if (snapshot.mode !== "manual") return saveBillRecord(db, snapshot, updatedAt);
  const run = async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(`bill-record:${snapshot.billNumber}`);
    const existing = await tx.prepare("SELECT id,bill_data AS billData,order_id AS orderId FROM bill_records WHERE bill_number=?").get(snapshot.billNumber);
    if (existing?.orderId) {
      const savedSnapshot = JSON.parse(existing.billData);
      if (manualBillFingerprint(snapshot) !== manualBillFingerprint(savedSnapshot)) {
        throw conflict("This manual bill was already issued. Start a new bill to make changes, or reprint it from Bill records.");
      }
      const order = await tx.prepare("SELECT id FROM orders WHERE id=?").get(existing.orderId);
      if (!order) throw conflict("This bill's order was removed. It remains available in Bill records for reprinting.");
      return tx.prepare(billRecordSql).get(snapshot.billNumber);
    }
    const orderId = `SC-${randomBytes(16).toString("hex").toUpperCase()}`;
    const issuedSnapshot = createIssuedSnapshot(snapshot, orderId, updatedAt);
    await insertManualOrder(tx, issuedSnapshot, orderId, updatedAt, recordedBy, true);
    return saveBillRecord(tx, issuedSnapshot, updatedAt);
  };
  if (asyncDatabase) return db.transaction(run)();
  return db.transaction(() => {
    const tx = db;
    const existing = tx.prepare("SELECT id,bill_data AS billData,order_id AS orderId FROM bill_records WHERE bill_number=?").get(snapshot.billNumber);
    if (existing?.orderId) {
      const savedSnapshot = JSON.parse(existing.billData);
      if (manualBillFingerprint(snapshot) !== manualBillFingerprint(savedSnapshot)) {
        throw conflict("This manual bill was already issued. Start a new bill to make changes, or reprint it from Bill records.");
      }
      const order = tx.prepare("SELECT id FROM orders WHERE id=?").get(existing.orderId);
      if (!order) throw conflict("This bill's order was removed. It remains available in Bill records for reprinting.");
      return tx.prepare(billRecordSql).get(snapshot.billNumber);
    }
    const orderId = `SC-${randomBytes(16).toString("hex").toUpperCase()}`;
    const issuedSnapshot = createIssuedSnapshot(snapshot, orderId, updatedAt);
    insertManualOrder(tx, issuedSnapshot, orderId, updatedAt, recordedBy, false);
    return saveBillRecordSync(tx, issuedSnapshot, updatedAt);
  })();
}
