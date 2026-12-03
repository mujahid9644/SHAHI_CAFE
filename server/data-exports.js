import fs from "node:fs";
import { once } from "node:events";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const allowedFormats = new Set(["csv", "json", "xlsx", "pdf"]);
const allowedStatuses = new Set(["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled", "pending", "approved", "rejected"]);
const allowedPaymentMethods = new Set(["cash", "card", "mobile_wallet", "bank_transfer", "other"]);
const maxCategories = 20;
const maxSelectedRecords = 500;
const previewLimit = 20;
const exportPageSize = 500;
const maxFileSize = 25 * 1024 * 1024;
const deletionPreviewTtlMs = 5 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const dhakaOffsetMs = 6 * 60 * 60 * 1000;
const moneyKeys = new Set(["amount", "discount", "expenses", "grossSales", "netRevenue", "operatingExpenses", "price", "subtotal", "total", "unitCost", "unitPrice", "cogs", "refunds", "grossProfit", "netProfit", "averageOrderValue"]);

const categories = [
  {
    id: "orders",
    label: "Orders",
    description: "Order totals, status, and customer-provided details.",
    from: "orders o",
    idExpression: "o.id",
    idType: "text",
    fields: [
      ["id", "Order ID", "o.id"], ["tableNumber", "Table", "o.table_number"],
      ["customerName", "Customer name", "o.customer_name"], ["instructions", "Order notes", "o.instructions"],
      ["status", "Status", "o.status"], ["subtotal", "Subtotal (BDT)", "o.subtotal"],
      ["discount", "Discount (BDT)", "o.discount"], ["couponCode", "Coupon", "o.coupon_code"],
      ["total", "Total (BDT)", "o.total"], ["createdAt", "Created at", "o.created_at"],
    ],
    dateField: "o.created_at",
    searchFields: ["o.id", "o.table_number", "o.customer_name"],
    statusField: "o.status",
    orderBy: "o.created_at DESC,o.id",
  },
  {
    id: "orderItems",
    label: "Order items",
    description: "Historical line-item snapshots, including optional cost snapshots.",
    from: "order_items oi JOIN orders o ON o.id=oi.order_id",
    idExpression: "oi.id",
    idType: "number",
    fields: [
      ["id", "Line item ID", "oi.id"], ["orderId", "Order ID", "oi.order_id"],
      ["menuItemId", "Menu item ID", "oi.item_id"], ["name", "Item name", "oi.item_name"],
      ["quantity", "Quantity", "oi.quantity"], ["unitPrice", "Unit price (BDT)", "oi.unit_price"],
      ["unitCost", "Unit cost snapshot (BDT)", "oi.unit_cost"],
      ["orderStatus", "Order status", "o.status"], ["createdAt", "Order created at", "o.created_at"],
    ],
    dateField: "o.created_at",
    searchFields: ["oi.order_id", "oi.item_name"],
    statusField: "o.status",
    orderBy: "o.created_at DESC,oi.id",
  },
  {
    id: "customers",
    label: "Customer order summaries",
    description: "Derived from non-empty customer names on orders; there is no separate customer table or phone field.",
    from: "orders o",
    idExpression: "o.customer_name",
    idType: "text",
    fields: [
      ["customerName", "Customer name", "o.customer_name"], ["orderCount", "Order count", "COUNT(*)"],
      ["totalSpend", "Completed order totals (BDT)", "COALESCE(SUM(CASE WHEN o.status='Completed' THEN o.total ELSE 0 END),0)"],
      ["firstOrderAt", "First matching order", "MIN(o.created_at)"], ["lastOrderAt", "Last matching order", "MAX(o.created_at)"],
    ],
    dateField: "o.created_at",
    searchFields: ["o.customer_name"],
    fixedWhere: "o.customer_name!=''",
    groupBy: "o.customer_name",
    orderBy: "o.customer_name",
  },
  {
    id: "payments",
    label: "Payments",
    description: "Recorded payment entries only; historical payments were not backfilled.",
    from: "payment_transactions t JOIN orders o ON o.id=t.order_id",
    idExpression: "t.id",
    idType: "text",
    fields: [
      ["id", "Transaction ID", "t.id"], ["orderId", "Order ID", "t.order_id"],
      ["paymentMethod", "Payment method", "t.payment_method"], ["amount", "Amount (BDT)", "t.amount"],
      ["reference", "Reference", "t.reference"], ["recordedBy", "Recorded by", "t.recorded_by"],
      ["createdAt", "Recorded at", "t.created_at"],
    ],
    dateField: "t.created_at",
    searchFields: ["t.id", "t.order_id", "t.reference"],
    paymentMethodField: "t.payment_method",
    fixedWhere: "t.transaction_type='payment'",
    orderBy: "t.created_at DESC,t.id",
  },
  {
    id: "transactions",
    label: "Payment transactions",
    description: "Payments, refunds, and void records.",
    from: "payment_transactions t JOIN orders o ON o.id=t.order_id",
    idExpression: "t.id",
    idType: "text",
    fields: [
      ["id", "Transaction ID", "t.id"], ["orderId", "Order ID", "t.order_id"],
      ["transactionType", "Type", "t.transaction_type"], ["paymentMethod", "Payment method", "t.payment_method"],
      ["amount", "Amount (BDT)", "t.amount"], ["reference", "Reference", "t.reference"],
      ["referenceTransactionId", "Related transaction", "t.reference_transaction_id"],
      ["recordedBy", "Recorded by", "t.recorded_by"], ["createdAt", "Recorded at", "t.created_at"],
    ],
    dateField: "t.created_at",
    searchFields: ["t.id", "t.order_id", "t.reference"],
    paymentMethodField: "t.payment_method",
    orderBy: "t.created_at DESC,t.id",
  },
  {
    id: "expenses",
    label: "Expenses",
    description: "Recorded expense entries and recorder attribution.",
    from: "expenses e",
    idExpression: "e.id",
    idType: "number",
    fields: [
      ["id", "Expense ID", "e.id"], ["title", "Title", "e.title"], ["amount", "Amount (BDT)", "e.amount"],
      ["category", "Category", "e.category"], ["date", "Date", "e.date"], ["description", "Details", "e.description"],
      ["recordedBy", "Recorded by", "e.recorded_by"], ["createdAt", "Created at", "e.created_at"],
    ],
    dateField: "e.created_at",
    searchFields: ["e.title", "e.description", "e.category"],
    categoryField: "e.category",
    orderBy: "e.date DESC,e.id",
  },
  {
    id: "products",
    label: "Products",
    description: "Menu products, current prices, and optional current unit costs.",
    from: "menu_items m",
    idExpression: "m.id",
    idType: "number",
    fields: [
      ["id", "Product ID", "m.id"], ["name", "Name", "m.name"], ["category", "Category", "m.category"],
      ["description", "Description", "m.description"], ["price", "Price (BDT)", "m.price"],
      ["unitCost", "Unit cost (BDT)", "m.unit_cost"], ["image", "Image path", "m.image"],
      ["available", "Available", "m.available"], ["featured", "Featured", "m.featured"], ["createdAt", "Created at", "m.created_at"],
    ],
    dateField: "m.created_at",
    searchFields: ["m.name", "m.category", "m.description"],
    categoryField: "m.category",
    orderBy: "m.id",
  },
  {
    id: "productCategories",
    label: "Product categories",
    description: "Derived category counts from menu products.",
    from: "menu_items m",
    idExpression: "m.category",
    idType: "text",
    fields: [
      ["category", "Category", "m.category"], ["productCount", "Product count", "COUNT(*)"],
      ["availableCount", "Available products", "SUM(CASE WHEN m.available=1 THEN 1 ELSE 0 END)"],
    ],
    dateField: "m.created_at",
    searchFields: ["m.category"],
    categoryField: "m.category",
    groupBy: "m.category",
    orderBy: "m.category",
  },
  {
    id: "reviews",
    label: "Reviews",
    description: "Review content and moderation state. Internal reviewer hashes are excluded.",
    from: "customer_reviews r LEFT JOIN menu_items m ON m.id=r.menu_item_id",
    idExpression: "r.id",
    idType: "number",
    fields: [
      ["id", "Review ID", "r.id"], ["menuItemId", "Product ID", "r.menu_item_id"],
      ["itemName", "Product name", "COALESCE(m.name,r.menu_item_name)"],
      ["customerName", "Customer name", "r.customer_name"], ["rating", "Rating", "r.rating"],
      ["content", "Review", "r.content"], ["photoUrl", "Photo URL", "r.photo_url"],
      ["orderId", "Order ID", "r.order_id"], ["verified", "Verified", "r.verified"],
      ["isDemo", "Demo review", "r.is_demo"], ["status", "Status", "r.status"], ["createdAt", "Created at", "r.created_at"],
    ],
    dateField: "r.created_at",
    searchFields: ["r.menu_item_name", "r.customer_name", "r.content"],
    statusField: "r.status",
    orderBy: "r.created_at DESC,r.id",
  },
  {
    id: "orderMessages",
    label: "Order conversations",
    description: "Customer and admin messages attached to orders.",
    from: "order_messages om JOIN orders o ON o.id=om.order_id",
    idExpression: "om.id",
    idType: "number",
    fields: [
      ["id", "Message ID", "om.id"], ["orderId", "Order ID", "om.order_id"],
      ["sender", "Sender", "om.sender"], ["content", "Message", "om.content"], ["createdAt", "Created at", "om.created_at"],
    ],
    dateField: "om.created_at",
    searchFields: ["om.order_id", "om.content"],
    orderBy: "om.created_at DESC,om.id",
  },
  {
    id: "orderStatusHistory",
    label: "Order status history",
    description: "Status changes recorded by the system or an administrator.",
    from: "order_status_history h JOIN orders o ON o.id=h.order_id",
    idExpression: "h.id",
    idType: "number",
    fields: [
      ["id", "History ID", "h.id"], ["orderId", "Order ID", "h.order_id"],
      ["status", "Status", "h.status"], ["changedBy", "Changed by", "h.changed_by"], ["changedAt", "Changed at", "h.changed_at"],
    ],
    dateField: "h.changed_at",
    searchFields: ["h.order_id", "h.status"],
    statusField: "h.status",
    orderBy: "h.changed_at DESC,h.id",
  },
  {
    id: "tables",
    label: "Tables",
    description: "Cafe table numbers and ordering availability.",
    from: "cafe_tables t",
    idExpression: "t.id",
    idType: "number",
    fields: [["id", "Table ID", "t.id"], ["tableNumber", "Table number", "t.table_number"], ["active", "Active", "t.active"], ["createdAt", "Created at", "t.created_at"]],
    dateField: "t.created_at",
    searchFields: ["t.table_number"],
    orderBy: "t.table_number",
  },
  {
    id: "coupons",
    label: "Coupons",
    description: "Coupon codes and discount settings.",
    from: "coupons c",
    idExpression: "c.code",
    idType: "text",
    fields: [
      ["code", "Coupon code", "c.code"], ["discountPercent", "Discount percent", "c.discount_percent"],
      ["active", "Active", "c.active"], ["expiresAt", "Expires at", "c.expires_at"], ["createdAt", "Created at", "c.created_at"],
    ],
    dateField: "c.created_at",
    searchFields: ["c.code"],
    orderBy: "c.code",
  },
];

const unavailableCategories = [
  ["bills", "Bills and invoices", "No bill or invoice table exists in this project."],
  ["inventory", "Ingredients and inventory", "No ingredient, stock, or inventory records exist in this project."],
  ["employees", "Employees and admin users", "This cafe uses one environment-configured admin account; its protected password hash is not exported."],
  ["auditLogs", "Audit logs", "A dedicated audit-log table is not implemented yet."],
  ["financeSummary", "Consolidated finance report", "A consolidated daily finance report is not a separate export yet. Export Orders, Payments, Transactions, and Expenses for the underlying records."],
];

const categoryById = new Map(categories.map((category) => [category.id, category]));
const deleteCategoryIds = ["orders", "orderItems", "transactions", "expenses", "orderMessages", "orderStatusHistory", "coupons"];
const ownerDeletionCategoryIds = [...deleteCategoryIds, "products", "reviews", "tables", "websiteSettings"];
const protectedTables = [
  { table: "admin_sessions", reason: "Admin authentication sessions are required to preserve sign-in security." },
  { table: "admin_credentials", reason: "The owner-managed admin password hash is authentication data and is never deleted or exported." },
  { table: "app_seed_flags", reason: "Initialization markers protect database setup and seeded records." },
  { table: "data_export_jobs", reason: "Private export job history and file access controls are operational records." },
  { table: "finance_metadata", reason: "Financial reporting baselines and metadata are protected." },
  { table: "website_settings", reason: "Live cafe configuration must be managed through Website Settings." },
  { table: "rate_limits", reason: "Request rate-limit state is protected security data; this table exists on PostgreSQL." },
  { table: "order_access_tokens", reason: "Order access tokens are removed automatically only with their parent order." },
  { table: "order_message_reads", reason: "Message-read state is removed automatically only with its parent order." },
];
const websiteSettingsDeletionCategory = {
  id: "websiteSettings",
  label: "Website settings",
  description: "Reset editable website settings to their defaults; keep the required settings row.",
  from: "website_settings ws",
  idExpression: "ws.id",
  idType: "number",
  fields: [],
  dateField: null,
  table: "website_settings",
  idColumn: "id",
};
const deleteCategoryById = new Map(ownerDeletionCategoryIds.map((id) => {
  const category = categoryById.get(id) || websiteSettingsDeletionCategory;
  const table = {
    orders: "orders",
    orderItems: "order_items",
    transactions: "payment_transactions",
    expenses: "expenses",
    products: "menu_items",
    reviews: "customer_reviews",
    orderMessages: "order_messages",
    orderStatusHistory: "order_status_history",
    tables: "cafe_tables",
    coupons: "coupons",
    websiteSettings: "website_settings",
  }[id];
  const idColumn = {
    orders: "id",
    orderItems: "id",
    transactions: "id",
    expenses: "id",
    products: "id",
    reviews: "id",
    orderMessages: "id",
    orderStatusHistory: "id",
    tables: "id",
    coupons: "code",
    websiteSettings: "id",
  }[id];
  return [id, { ...category, table, idColumn }];
}));
const selectiveDeletionCategoryIds = ["products", "reviews", "tables"];
const selectiveDeletionCategoryById = new Map(selectiveDeletionCategoryIds.map((id) => {
  const category = categoryById.get(id);
  const table = { products: "menu_items", reviews: "customer_reviews", tables: "cafe_tables" }[id];
  const label = id === "reviews" ? "Product reviews" : category.label;
  return [id, { ...category, label, table, idColumn: "id" }];
}));

function isValidDate(value) {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function dhakaDateRangeBounds(startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00.000Z`) - dhakaOffsetMs;
  const end = Date.parse(`${endDate}T00:00:00.000Z`) + dayMs - dhakaOffsetMs;
  const toSqlTimestamp = (value) => new Date(value).toISOString().slice(0, 19).replace("T", " ");
  return [toSqlTimestamp(start), toSqlTimestamp(end)];
}

export function getExportCatalog() {
  return {
    available: categories.map(({ id, label, description, fields }) => ({
      id,
      label,
      description,
      deletable: deleteCategoryById.has(id) || selectiveDeletionCategoryById.has(id),
      dateTracked: Boolean(categoryById.get(id).dateField),
      columns: fields.map(([key, title]) => ({ key, label: title })),
    })),
    unavailable: unavailableCategories.map(([id, label, reason]) => ({ id, label, reason })),
    protectedTables,
    dateTrackingNotice: "Older records in tables that did not previously track creation time remain undated and are excluded from date-based actions.",
    formats: [
      { id: "csv", label: "CSV" },
      { id: "json", label: "JSON" },
      { id: "xlsx", label: "Excel workbook (.xlsx)" },
      { id: "pdf", label: "PDF report" },
    ],
  };
}

export function normalizeExportRequest(body, { allowEmptySelection = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Choose export data and format.");
  const format = body.format;
  if (!allowedFormats.has(format)) throw badRequest("Choose a supported export format.");
  const categoryIds = Array.isArray(body.categories) ? [...new Set(body.categories)] : [];
  if (!categoryIds.length || categoryIds.length > maxCategories || categoryIds.some((id) => !categoryById.has(id))) {
    throw badRequest("Choose one or more available data categories.");
  }
  const rawFilters = body.filters && typeof body.filters === "object" && !Array.isArray(body.filters) ? body.filters : {};
  const startDate = rawFilters.startDate || null;
  const endDate = rawFilters.endDate || null;
  if ((startDate && !isValidDate(startDate)) || (endDate && !isValidDate(endDate)) || Boolean(startDate) !== Boolean(endDate) || (startDate && startDate > endDate)) {
    throw badRequest("Choose a valid date range.");
  }
  if (startDate && (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000 > 3650) {
    throw badRequest("Date ranges cannot exceed 10 years.");
  }
  const search = typeof rawFilters.search === "string" ? rawFilters.search.trim() : "";
  const status = typeof rawFilters.status === "string" ? rawFilters.status : "";
  const productCategory = typeof rawFilters.category === "string" ? rawFilters.category.trim() : "";
  const paymentMethod = typeof rawFilters.paymentMethod === "string" ? rawFilters.paymentMethod : "";
  if (search.length > 100 || (status && !allowedStatuses.has(status)) || productCategory.length > 100 || (paymentMethod && !allowedPaymentMethods.has(paymentMethod))) {
    throw badRequest("One or more export filters are invalid.");
  }
  const selectionMode = body.selectionMode === "selected" ? "selected" : body.selectionMode === "all" ? "all" : null;
  if (!selectionMode) throw badRequest("Choose whether to export all matching records or selected records.");
  const inputIds = body.selectedIds && typeof body.selectedIds === "object" && !Array.isArray(body.selectedIds) ? body.selectedIds : {};
  const selectedIds = {};
  let totalIds = 0;
  for (const categoryId of categoryIds) {
    const ids = inputIds[categoryId] === undefined ? [] : inputIds[categoryId];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id || id.length > 120)) {
      throw badRequest("Selected record identifiers are invalid.");
    }
    selectedIds[categoryId] = [...new Set(ids)];
    totalIds += selectedIds[categoryId].length;
  }
  if (totalIds > maxSelectedRecords) throw badRequest(`Select no more than ${maxSelectedRecords} records at a time.`);
  if (selectionMode === "selected" && totalIds === 0 && !allowEmptySelection) throw badRequest("Select at least one record to export.");
  return {
    format,
    categoryIds,
    filters: { startDate, endDate, search, status, category: productCategory, paymentMethod },
    selectionMode,
    selectedIds,
  };
}

export function getDeletionCatalog({ owner = false } = {}) {
  return {
    available: (owner ? ownerDeletionCategoryIds : deleteCategoryIds).map((id) => {
      const { label, description } = deleteCategoryById.get(id);
      return { id, label, description };
    }),
    manualSelection: owner ? [] : selectiveDeletionCategoryIds.map((id) => {
      const { label, description } = selectiveDeletionCategoryById.get(id);
      return { id, label, description };
    }),
    protectedTables: owner
      ? protectedTables.filter(({ table }) => ["admin_sessions", "admin_credentials", "app_seed_flags", "data_export_jobs", "finance_metadata", "rate_limits"].includes(table))
      : protectedTables,
    dateTrackingNotice: "Older records without a creation timestamp are excluded from date-based deletion.",
  };
}

export function normalizeDeletionRequest(body, { owner = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Choose data categories and a date range.");
  const categoryIds = Array.isArray(body.categories) ? [...new Set(body.categories)].sort() : [];
  const allowedCategoryIds = owner ? ownerDeletionCategoryIds : deleteCategoryIds;
  if (!categoryIds.length || categoryIds.length > maxCategories || categoryIds.some((id) => !allowedCategoryIds.includes(id))) {
    throw badRequest("Choose one or more supported database categories to delete.");
  }
  const filters = body.filters && typeof body.filters === "object" && !Array.isArray(body.filters) ? body.filters : {};
  const startDate = filters.startDate;
  const endDate = filters.endDate;
  const allTime = owner && body.allTime === true;
  if (allTime && (startDate || endDate)) throw badRequest("Choose all time or a date range, not both.");
  if (categoryIds.includes("websiteSettings") && !allTime) {
    throw badRequest("Website settings can only be reset by an all-time owner action.");
  }
  if (allTime) {
    return { categoryIds, filters: { startDate: null, endDate: null }, ownerPurge: true };
  }
  if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
    throw badRequest("Choose a valid date or date range before requesting deletion.");
  }
  const dayCount = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / dayMs + 1;
  if (dayCount > 7) throw badRequest("Permanent deletion is limited to a maximum seven-day date range.");
  return { categoryIds, filters: { startDate, endDate }, ownerPurge: owner };
}

export function normalizeSelectiveDeletionRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !body.selectedRecords || typeof body.selectedRecords !== "object" || Array.isArray(body.selectedRecords)) {
    throw badRequest("Select individual products, reviews, or tables before continuing.");
  }
  const selectedRecords = {};
  let total = 0;
  for (const [id, values] of Object.entries(body.selectedRecords)) {
    if (!selectiveDeletionCategoryById.has(id) || !Array.isArray(values)) {
      throw badRequest("Only products, reviews, and tables can be deleted through manual selection.");
    }
    const ids = [...new Set(values.map((value) => {
      if ((typeof value !== "string" && typeof value !== "number") || !/^\d+$/.test(String(value))) {
        throw badRequest("Selected record identifiers are invalid.");
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) throw badRequest("Selected record identifiers are invalid.");
      return parsed;
    }))];
    if (ids.length) selectedRecords[id] = ids;
    total += ids.length;
  }
  if (!total) throw badRequest("Select at least one product, review, or table.");
  if (total > maxSelectedRecords) throw badRequest(`Select no more than ${maxSelectedRecords} records at a time.`);
  return { selectedRecords };
}

function selectiveRecordQuery(categoryId, ids) {
  const placeholders = ids.map(() => "?").join(",");
  if (categoryId === "products") {
    return {
      sql: `SELECT CAST(m.id AS TEXT) AS id,m.name AS name,m.category AS category,m.price AS price,
        m.available AS available,m.created_at AS createdAt
        FROM menu_items m WHERE m.id IN (${placeholders}) ORDER BY m.name,m.id`,
      values: ids,
    };
  }
  if (categoryId === "reviews") {
    return {
      sql: `SELECT CAST(r.id AS TEXT) AS id,COALESCE(m.name,r.menu_item_name) AS itemName,
        r.customer_name AS customerName,r.rating AS rating,r.content AS content,r.status AS status,
        r.created_at AS createdAt
        FROM customer_reviews r LEFT JOIN menu_items m ON m.id=r.menu_item_id
        WHERE r.id IN (${placeholders}) ORDER BY r.created_at DESC,r.id`,
      values: ids,
    };
  }
  return {
    sql: `SELECT CAST(t.id AS TEXT) AS id,t.table_number AS tableNumber,t.active AS active,t.created_at AS createdAt
      FROM cafe_tables t WHERE t.id IN (${placeholders}) ORDER BY t.table_number,t.id`,
    values: ids,
  };
}

function presentSelectiveRecord(categoryId, row) {
  if (categoryId === "products") {
    return {
      id: String(row.id),
      label: row.name || "Unnamed product",
      summary: `${row.category || "Uncategorized"} · ৳${Number(row.price || 0).toLocaleString("en-BD")} · ${row.available ? "Available" : "Unavailable"}`,
    };
  }
  if (categoryId === "reviews") {
    return {
      id: String(row.id),
      label: `${row.itemName || "Product review"} · ${row.rating ?? "—"}/5`,
      summary: `${row.customerName || "Anonymous"}: ${row.content || "No review text"} · ${row.status || "pending"}`,
    };
  }
  return {
    id: String(row.id),
    label: `Table ${row.tableNumber || row.id}`,
    summary: `${row.active ? "Active" : "Inactive"} · Table ID ${row.id}`,
  };
}

export async function listSelectiveDeletionRecords(db, categoryId, page = 1, pageSize = 50) {
  const category = selectiveDeletionCategoryById.get(categoryId);
  if (!category) throw badRequest("Choose Products, Reviews, or Tables.");
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw badRequest("Choose a valid records page.");
  }
  const total = Number((await db.prepare(`SELECT COUNT(*) AS count FROM ${category.table}`).get())?.count || 0);
  const filters = { startDate: null, endDate: null, search: "", status: "", category: "", paymentMethod: "" };
  const rows = await getExportRows(db, categoryId, filters, "all", [], pageSize, (page - 1) * pageSize);
  return {
    page,
    pageSize,
    total,
    records: rows.map((row) => presentSelectiveRecord(categoryId, {
      ...row,
      id: row.export_id,
    })),
  };
}

function deletionDateCondition(dateField, filters) {
  if (!filters.startDate && !filters.endDate) return { sql: "1=1", values: [] };
  if (!dateField) return { sql: "1=0", values: [] };
  const [start, end] = dhakaDateRangeBounds(filters.startDate, filters.endDate);
  return { sql: `${dateField} >= ? AND ${dateField} < ?`, values: [start, end] };
}

function deletionSelect(category, filters, ownerPurge = false) {
  const date = deletionDateCondition(category.dateField, filters);
  const exclusion = category.id === "coupons" && !ownerPurge ? " AND c.code!='ROYAL10'" : "";
  return {
    sql: `SELECT ${category.idExpression} FROM ${category.from} WHERE ${date.sql}${exclusion}`,
    values: date.values,
  };
}

function deletionQueryPlan(request) {
  const queries = [];
  const query = (key, sql, values = []) => queries.push({ key, sql, values });
  for (const id of request.categoryIds) {
    const category = deleteCategoryById.get(id);
    const date = deletionDateCondition(category.dateField, request.filters);
    const exclusion = id === "coupons" && !request.ownerPurge ? " AND c.code!='ROYAL10'" : "";
    query(`count:${id}`, `SELECT COUNT(*) AS count FROM ${category.from} WHERE ${date.sql}${exclusion}`, date.values);
    if (category.dateField) {
      query(`untracked:${id}`, `SELECT COUNT(*) AS count FROM ${category.from} WHERE ${category.dateField} IS NULL${exclusion}`, []);
    } else {
      query(`untracked:${id}`, "SELECT 0 AS count");
    }
  }

  if (request.categoryIds.includes("coupons") && !request.ownerPurge) {
    const date = deletionDateCondition("c.created_at", request.filters);
    query("protected:coupons", `SELECT COUNT(*) AS count FROM coupons c WHERE ${date.sql} AND c.code='ROYAL10'`, date.values);
  }

  if (request.categoryIds.includes("orders")) {
    const orderDate = deletionDateCondition("o.created_at", request.filters);
    const orders = `SELECT o.id FROM orders o WHERE ${orderDate.sql}`;
    const dependencies = [
      { id: "orderItems", label: "Order items", from: "order_items oi JOIN orders o ON o.id=oi.order_id", parentId: "oi.order_id", dateField: "o.created_at" },
      { id: "orderMessages", label: "Order conversations", from: "order_messages om JOIN orders o ON o.id=om.order_id", parentId: "om.order_id", dateField: "om.created_at" },
      { id: "orderStatusHistory", label: "Order status history", from: "order_status_history h JOIN orders o ON o.id=h.order_id", parentId: "h.order_id", dateField: "h.changed_at" },
      { id: "transactions", label: "Payment transactions", from: "payment_transactions t", parentId: "t.order_id", dateField: "t.created_at" },
      { id: "reviews", label: "Reviews linked to orders", from: "customer_reviews r", parentId: "r.order_id", dateField: "r.created_at" },
    ];
    for (const dependency of dependencies) {
      const selected = request.categoryIds.includes(dependency.id);
      const childDate = selected ? deletionDateCondition(dependency.dateField, request.filters) : null;
      const outsideSelection = childDate ? `NOT (${childDate.sql})` : "1=1";
      query(
        `blocker:orders:${dependency.id}`,
        `SELECT COUNT(*) AS count FROM ${dependency.from} WHERE ${dependency.parentId} IN (${orders}) AND ${outsideSelection}`,
        [...orderDate.values, ...(childDate?.values || [])],
      );
    }

    const tableDate = request.categoryIds.includes("tables") ? deletionDateCondition("t.created_at", request.filters) : null;
    const orderExclusion = request.categoryIds.includes("orders") ? ` AND o.id NOT IN (${orders})` : "";
    query(
      "blocker:tables:orders",
      `SELECT COUNT(*) AS count FROM orders o WHERE o.table_id IN (SELECT t.id FROM cafe_tables t WHERE ${tableDate?.sql || "1=0"})${orderExclusion}`,
      [...(tableDate?.values || []), ...(request.categoryIds.includes("orders") ? orderDate.values : [])],
    );

    query(
      "related:orderAccessTokens",
      `SELECT COUNT(*) AS count FROM order_access_tokens oat WHERE oat.order_id IN (${orders})`,
      orderDate.values,
    );
    query(
      "related:orderMessageReads",
      `SELECT COUNT(*) AS count FROM order_message_reads omr WHERE omr.order_id IN (${orders})`,
      orderDate.values,
    );
  } else if (request.categoryIds.includes("tables")) {
    const tableDate = deletionDateCondition("t.created_at", request.filters);
    const tableIds = `SELECT t.id FROM cafe_tables t WHERE ${tableDate.sql}`;
    query(
      "blocker:tables:orders",
      `SELECT COUNT(*) AS count FROM orders o WHERE o.table_id IN (${tableIds})`,
      tableDate.values,
    );
  }

  if (request.categoryIds.includes("transactions")) {
    const transactionDate = deletionDateCondition("t.created_at", request.filters);
    const transactions = `SELECT t.id FROM payment_transactions t WHERE ${transactionDate.sql}`;
    query(
      "blocker:transactions:references",
      `SELECT COUNT(*) AS count FROM payment_transactions child
       WHERE child.reference_transaction_id IN (${transactions})
         AND child.id NOT IN (${transactions})`,
      [...transactionDate.values, ...transactionDate.values],
    );
  }

  if (request.categoryIds.includes("products")) {
    const productSelect = deletionSelect(deleteCategoryById.get("products"), request.filters, request.ownerPurge);
    const reviewSelect = request.categoryIds.includes("reviews")
      ? deletionSelect(deleteCategoryById.get("reviews"), request.filters, request.ownerPurge)
      : null;
    query(
      "related:reviewsUnlinked",
      `SELECT COUNT(*) AS count FROM customer_reviews r
       WHERE r.menu_item_id IN (${productSelect.sql})${reviewSelect ? ` AND r.id NOT IN (${reviewSelect.sql})` : ""}`,
      [...productSelect.values, ...(reviewSelect?.values || [])],
    );
  }
  return queries;
}

function buildDeletionSnapshot(request, counts) {
  const categoryCounts = request.categoryIds.map((id) => ({
    id,
    label: deleteCategoryById.get(id).label,
    count: counts[`count:${id}`] || 0,
    untrackedCount: counts[`untracked:${id}`] || 0,
    protectedCount: id === "coupons" ? counts["protected:coupons"] || 0 : 0,
  }));
  const blockers = [];
  const addBlocker = (key, label, message) => {
    const count = counts[key] || 0;
    if (count) blockers.push({ label, count, message });
  };
  if (request.categoryIds.includes("orders")) {
    addBlocker("blocker:orders:orderItems", "Order items", "Select Order items with the same date range so no order details are removed implicitly.");
    addBlocker("blocker:orders:orderMessages", "Order conversations", "Select Order conversations with the same date range or remove the affected orders from this deletion.");
    addBlocker("blocker:orders:orderStatusHistory", "Order status history", "Select Order status history with the same date range or remove the affected orders from this deletion.");
    addBlocker("blocker:orders:transactions", "Payment transactions", "Select Payment transactions with the same date range or remove the affected orders from this deletion.");
    addBlocker("blocker:orders:reviews", "Reviews linked to orders", "Select Reviews with the same date range or remove the affected orders from this deletion.");
    addBlocker("blocker:tables:orders", "Tables still used by other orders", "Some selected tables are still referenced by orders outside this deletion.");
  } else if (request.categoryIds.includes("tables")) {
    addBlocker("blocker:tables:orders", "Tables still used by orders", "Tables with order history cannot be removed in this operation.");
  }
  if (request.categoryIds.includes("transactions")) {
    addBlocker("blocker:transactions:references", "Linked payment transactions", "Some selected transactions are referenced by transactions outside this date range.");
  }
  const relatedEffects = [];
  const addRelated = (key, label, note, deleted = true) => {
    const count = counts[key] || 0;
    if (count) relatedEffects.push({ label, count, note, deleted });
  };
  if (request.categoryIds.includes("orders")) {
    addRelated("related:orderAccessTokens", "Order access tokens", "Automatically removed with their selected parent orders.");
    addRelated("related:orderMessageReads", "Message-read records", "Automatically removed with their selected parent orders.");
  }
  if (request.categoryIds.includes("products")) {
    addRelated("related:reviewsUnlinked", "Reviews kept and detached", "The database sets their product reference to null; review records are not deleted.", false);
  }
  const totalCount = categoryCounts.reduce((total, category) => total + category.count, 0);
  const totalRecordsDeleted = totalCount + relatedEffects
    .filter((effect) => effect.deleted)
    .reduce((total, effect) => total + effect.count, 0);
  return {
    categoryCounts,
    totalCount,
    totalRecordsDeleted,
    blockers,
    relatedEffects,
    canDelete: totalCount > 0 && blockers.length === 0,
  };
}

async function evaluateDeletionSnapshot(db, request) {
  const plan = deletionQueryPlan(request);
  const counts = {};
  for (const item of plan) {
    const row = await db.prepare(item.sql).get(...item.values);
    counts[item.key] = Number(row?.count || 0);
  }
  return buildDeletionSnapshot(request, counts);
}

function evaluateDeletionSnapshotSync(db, request) {
  const plan = deletionQueryPlan(request);
  const counts = {};
  for (const item of plan) {
    const row = db.prepare(item.sql).get(...item.values);
    counts[item.key] = Number(row?.count || 0);
  }
  return buildDeletionSnapshot(request, counts);
}

function deletionRequestHash(request, owner) {
  return createHash("sha256").update(JSON.stringify({
    owner,
    categoryIds: request.categoryIds || [],
    filters: request.filters || null,
    selectedRecords: request.selectedRecords || null,
    ownerPurge: Boolean(request.ownerPurge),
  })).digest("hex");
}

function snapshotHash(snapshot) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

function signDeletionPreview(request, snapshot, owner, secret) {
  const encoded = Buffer.from(JSON.stringify({
    owner,
    requestHash: deletionRequestHash(request, owner),
    snapshotHash: snapshotHash(snapshot),
    expiresAt: Date.now() + deletionPreviewTtlMs,
  })).toString("base64url");
  return `${encoded}.${createHmac("sha256", secret).update(encoded).digest("base64url")}`;
}

function verifyDeletionPreview(token, request, owner, secret) {
  if (typeof token !== "string" || token.length > 2000) throw Object.assign(new Error("Review the deletion preview again before confirming."), { status: 409 });
  const [encoded, suppliedSignature, extra] = token.split(".");
  if (!encoded || !suppliedSignature || extra) throw Object.assign(new Error("Review the deletion preview again before confirming."), { status: 409 });
  const expected = createHmac("sha256", secret).update(encoded).digest();
  let actual;
  try {
    actual = Buffer.from(suppliedSignature, "base64url");
  } catch {
    throw Object.assign(new Error("Review the deletion preview again before confirming."), { status: 409 });
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw Object.assign(new Error("The deletion confirmation is invalid. Review the data again."), { status: 409 });
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw Object.assign(new Error("The deletion confirmation is invalid. Review the data again."), { status: 409 });
  }
  if (payload.owner !== owner || payload.requestHash !== deletionRequestHash(request, owner) || payload.expiresAt <= Date.now()) {
    throw Object.assign(new Error("The deletion preview expired or changed. Review the data again."), { status: 409 });
  }
  return payload;
}

function deletionSql(category, filters, ownerPurge = false) {
  const selection = deletionSelect(category, filters, ownerPurge);
  const base = `DELETE FROM ${category.table} WHERE ${category.idColumn} IN (${selection.sql})`;
  if (category.id === "transactions") {
    return {
      sql: `${base} AND NOT EXISTS (
        SELECT 1 FROM payment_transactions child
        WHERE child.reference_transaction_id=payment_transactions.id
      )`,
      values: selection.values,
    };
  }
  return { sql: base, values: selection.values };
}

function assertDeletionSnapshot(request, current, payload) {
  if (!current.canDelete || snapshotHash(current) !== payload.snapshotHash) {
    throw Object.assign(new Error("The matching records or their relationships changed after preview. Review the updated deletion summary."), { status: 409 });
  }
}

async function evaluateSelectiveDeletionSnapshot(db, request) {
  const categoryCounts = [];
  const selectedRecords = [];
  const blockers = [];
  const relatedEffects = [];

  for (const id of selectiveDeletionCategoryIds) {
    const ids = request.selectedRecords[id];
    if (!ids?.length) continue;
    const category = selectiveDeletionCategoryById.get(id);
    const selected = selectiveRecordQuery(id, ids);
    const rows = await db.prepare(selected.sql).all(...selected.values);
    if (rows.length !== ids.length) {
      throw Object.assign(new Error("One or more selected records no longer exist. Refresh the list and review your selection."), { status: 409 });
    }
    const total = Number((await db.prepare(`SELECT COUNT(*) AS count FROM ${category.table}`).get())?.count || 0);
    categoryCounts.push({ id, label: category.label, count: rows.length, untrackedCount: 0, protectedCount: 0 });
    selectedRecords.push({ id, label: category.label, records: rows.map((row) => presentSelectiveRecord(id, row)) });

    if (total > 0 && rows.length >= total) {
      blockers.push({
        label: category.label,
        count: rows.length,
        message: `All ${category.label.toLowerCase()} cannot be deleted at once. Leave at least one record.`,
      });
    }
    if (id === "tables") {
      const placeholders = ids.map(() => "?").join(",");
      const orderCount = Number((await db.prepare(
        `SELECT COUNT(DISTINCT table_id) AS count FROM orders WHERE table_id IN (${placeholders})`,
      ).get(...ids))?.count || 0);
      if (orderCount) {
        blockers.push({
          label: "Tables with order history",
          count: orderCount,
          message: "Selected tables referenced by orders cannot be deleted. Keep those tables to preserve order history.",
        });
      }
    }
  }

  if (request.selectedRecords.products?.length) {
    const productIds = request.selectedRecords.products;
    const productPlaceholders = productIds.map(() => "?").join(",");
    const reviewIds = request.selectedRecords.reviews || [];
    const reviewExclusion = reviewIds.length
      ? ` AND r.id NOT IN (${reviewIds.map(() => "?").join(",")})`
      : "";
    const unlinkedCount = Number((await db.prepare(
      `SELECT COUNT(*) AS count FROM customer_reviews r
       WHERE r.menu_item_id IN (${productPlaceholders})${reviewExclusion}`,
    ).get(...productIds, ...reviewIds))?.count || 0);
    if (unlinkedCount) {
      relatedEffects.push({
        label: "Reviews kept and detached",
        count: unlinkedCount,
        note: "The database sets their product reference to null; review records are not deleted.",
        deleted: false,
      });
    }
  }

  const totalCount = categoryCounts.reduce((total, category) => total + category.count, 0);
  return {
    categoryCounts,
    selectedRecords,
    totalCount,
    totalRecordsDeleted: totalCount,
    blockers,
    relatedEffects,
    canDelete: totalCount > 0 && blockers.length === 0,
  };
}

function evaluateSelectiveDeletionSnapshotSync(db, request) {
  const categoryCounts = [];
  const selectedRecords = [];
  const blockers = [];
  const relatedEffects = [];

  for (const id of selectiveDeletionCategoryIds) {
    const ids = request.selectedRecords[id];
    if (!ids?.length) continue;
    const category = selectiveDeletionCategoryById.get(id);
    const selected = selectiveRecordQuery(id, ids);
    const rows = db.prepare(selected.sql).all(...selected.values);
    if (rows.length !== ids.length) {
      throw Object.assign(new Error("One or more selected records no longer exist. Refresh the list and review your selection."), { status: 409 });
    }
    const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${category.table}`).get()?.count || 0);
    categoryCounts.push({ id, label: category.label, count: rows.length, untrackedCount: 0, protectedCount: 0 });
    selectedRecords.push({ id, label: category.label, records: rows.map((row) => presentSelectiveRecord(id, row)) });

    if (total > 0 && rows.length >= total) {
      blockers.push({
        label: category.label,
        count: rows.length,
        message: `All ${category.label.toLowerCase()} cannot be deleted at once. Leave at least one record.`,
      });
    }
    if (id === "tables") {
      const placeholders = ids.map(() => "?").join(",");
      const orderCount = Number(db.prepare(
        `SELECT COUNT(DISTINCT table_id) AS count FROM orders WHERE table_id IN (${placeholders})`,
      ).get(...ids)?.count || 0);
      if (orderCount) {
        blockers.push({
          label: "Tables with order history",
          count: orderCount,
          message: "Selected tables referenced by orders cannot be deleted. Keep those tables to preserve order history.",
        });
      }
    }
  }

  if (request.selectedRecords.products?.length) {
    const productIds = request.selectedRecords.products;
    const productPlaceholders = productIds.map(() => "?").join(",");
    const reviewIds = request.selectedRecords.reviews || [];
    const reviewExclusion = reviewIds.length
      ? ` AND r.id NOT IN (${reviewIds.map(() => "?").join(",")})`
      : "";
    const unlinkedCount = Number(db.prepare(
      `SELECT COUNT(*) AS count FROM customer_reviews r
       WHERE r.menu_item_id IN (${productPlaceholders})${reviewExclusion}`,
    ).get(...productIds, ...reviewIds)?.count || 0);
    if (unlinkedCount) {
      relatedEffects.push({
        label: "Reviews kept and detached",
        count: unlinkedCount,
        note: "The database sets their product reference to null; review records are not deleted.",
        deleted: false,
      });
    }
  }

  const totalCount = categoryCounts.reduce((total, category) => total + category.count, 0);
  return {
    categoryCounts,
    selectedRecords,
    totalCount,
    totalRecordsDeleted: totalCount,
    blockers,
    relatedEffects,
    canDelete: totalCount > 0 && blockers.length === 0,
  };
}

function deleteSelectiveRecordsSync(db, request, snapshot) {
  const counts = new Map(snapshot.categoryCounts.map((entry) => [entry.id, entry.count]));
  const deleted = [];
  for (const id of ["reviews", "products", "tables"]) {
    const ids = request.selectedRecords[id];
    if (!ids?.length) continue;
    const category = selectiveDeletionCategoryById.get(id);
    const changes = db.prepare(`DELETE FROM ${category.table} WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids).changes;
    if (changes !== counts.get(id)) {
      throw Object.assign(new Error("The database changed during deletion. No records were removed; review the summary again."), { status: 409 });
    }
    deleted.push({ id, label: category.label, count: changes });
  }
  const categoryDeleted = deleted.reduce((total, entry) => total + entry.count, 0);
  return { deleted, categoryDeleted, relatedDeleted: 0, totalDeleted: categoryDeleted };
}

async function deleteSelectiveRecordsAsync(db, request, snapshot) {
  const counts = new Map(snapshot.categoryCounts.map((entry) => [entry.id, entry.count]));
  const deleted = [];
  for (const id of ["reviews", "products", "tables"]) {
    const ids = request.selectedRecords[id];
    if (!ids?.length) continue;
    const category = selectiveDeletionCategoryById.get(id);
    const changes = (await db.prepare(`DELETE FROM ${category.table} WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids)).changes;
    if (changes !== counts.get(id)) {
      throw Object.assign(new Error("The database changed during deletion. No records were removed; review the summary again."), { status: 409 });
    }
    deleted.push({ id, label: category.label, count: changes });
  }
  const categoryDeleted = deleted.reduce((total, entry) => total + entry.count, 0);
  return { deleted, categoryDeleted, relatedDeleted: 0, totalDeleted: categoryDeleted };
}

function deleteInOrderSync(db, request, snapshot, defaultSiteSettings) {
  const counts = new Map(snapshot.categoryCounts.map((entry) => [entry.id, entry.count]));
  const deleted = [];
  const order = ["orderMessages", "orderStatusHistory", "orderItems", "transactions", "orders", "reviews", "products", "expenses", "coupons", "tables", "websiteSettings"];
  for (const id of order) {
    if (!request.categoryIds.includes(id)) continue;
    const category = deleteCategoryById.get(id);
    let changes = 0;
    if (id === "websiteSettings") {
      if (!defaultSiteSettings) throw new Error("Default website settings are required to reset website configuration.");
      changes = db.prepare("UPDATE website_settings SET settings=? WHERE id=1").run(JSON.stringify(defaultSiteSettings)).changes;
    } else if (id === "transactions") {
      const statement = deletionSql(category, request.filters, request.ownerPurge);
      while (changes < counts.get(id)) {
        const result = db.prepare(statement.sql).run(...statement.values);
        if (!result.changes) break;
        changes += result.changes;
      }
    } else {
      const statement = deletionSql(category, request.filters, request.ownerPurge);
      changes = db.prepare(statement.sql).run(...statement.values).changes;
    }
    if (changes !== counts.get(id)) throw Object.assign(new Error("The database changed during deletion. No records were removed; review the summary again."), { status: 409 });
    deleted.push({ id, label: category.label, count: changes });
  }
  const categoryDeleted = deleted.reduce((total, entry) => total + entry.count, 0);
  const relatedDeleted = snapshot.relatedEffects.filter((effect) => effect.deleted).reduce((total, effect) => total + effect.count, 0);
  return { deleted, categoryDeleted, relatedDeleted, totalDeleted: categoryDeleted + relatedDeleted };
}

async function deleteInOrderAsync(db, request, snapshot, defaultSiteSettings) {
  const counts = new Map(snapshot.categoryCounts.map((entry) => [entry.id, entry.count]));
  const deleted = [];
  const order = ["orderMessages", "orderStatusHistory", "orderItems", "transactions", "orders", "reviews", "products", "expenses", "coupons", "tables", "websiteSettings"];
  for (const id of order) {
    if (!request.categoryIds.includes(id)) continue;
    const category = deleteCategoryById.get(id);
    let changes = 0;
    if (id === "websiteSettings") {
      if (!defaultSiteSettings) throw new Error("Default website settings are required to reset website configuration.");
      changes = (await db.prepare("UPDATE website_settings SET settings=? WHERE id=1").run(JSON.stringify(defaultSiteSettings))).changes;
    } else if (id === "transactions") {
      const statement = deletionSql(category, request.filters, request.ownerPurge);
      while (changes < counts.get(id)) {
        const result = await db.prepare(statement.sql).run(...statement.values);
        if (!result.changes) break;
        changes += result.changes;
      }
    } else {
      const statement = deletionSql(category, request.filters, request.ownerPurge);
      changes = (await db.prepare(statement.sql).run(...statement.values)).changes;
    }
    if (changes !== counts.get(id)) throw Object.assign(new Error("The database changed during deletion. No records were removed; review the summary again."), { status: 409 });
    deleted.push({ id, label: category.label, count: changes });
  }
  const categoryDeleted = deleted.reduce((total, entry) => total + entry.count, 0);
  const relatedDeleted = snapshot.relatedEffects.filter((effect) => effect.deleted).reduce((total, effect) => total + effect.count, 0);
  return { deleted, categoryDeleted, relatedDeleted, totalDeleted: categoryDeleted + relatedDeleted };
}

export async function previewDeletion(db, request, owner, secret) {
  const snapshot = await evaluateDeletionSnapshot(db, request);
  return {
    ...snapshot,
    confirmationToken: snapshot.canDelete ? signDeletionPreview(request, snapshot, owner, secret) : "",
  };
}

export async function executeDeletion(db, request, token, owner, secret, isPostgres, defaultSiteSettings) {
  const payload = verifyDeletionPreview(token, request, owner, secret);
  if (isPostgres) {
    return db.transaction(async (tx) => {
      const snapshot = await evaluateDeletionSnapshot(tx, request);
      assertDeletionSnapshot(request, snapshot, payload);
      return deleteInOrderAsync(tx, request, snapshot, defaultSiteSettings);
    })();
  }
  let result;
  db.transaction(() => {
    const snapshot = evaluateDeletionSnapshotSync(db, request);
    assertDeletionSnapshot(request, snapshot, payload);
    result = deleteInOrderSync(db, request, snapshot, defaultSiteSettings);
  })();
  return result;
}

export async function previewSelectiveDeletion(db, request, owner, secret) {
  const snapshot = await evaluateSelectiveDeletionSnapshot(db, request);
  return {
    ...snapshot,
    confirmationToken: snapshot.canDelete ? signDeletionPreview(request, snapshot, owner, secret) : "",
  };
}

export async function executeSelectiveDeletion(db, request, token, owner, secret, isPostgres) {
  const payload = verifyDeletionPreview(token, request, owner, secret);
  if (isPostgres) {
    return db.transaction(async (tx) => {
      const snapshot = await evaluateSelectiveDeletionSnapshot(tx, request);
      assertDeletionSnapshot(request, snapshot, payload);
      return deleteSelectiveRecordsAsync(tx, request, snapshot);
    })();
  }
  let result;
  db.transaction(() => {
    const snapshot = evaluateSelectiveDeletionSnapshotSync(db, request);
    assertDeletionSnapshot(request, snapshot, payload);
    result = deleteSelectiveRecordsSync(db, request, snapshot);
  })();
  return result;
}

function buildWhere(category, filters, selectionMode = "all", selectedIds = []) {
  const conditions = category.fixedWhere ? [category.fixedWhere] : [];
  const values = [];
  if (filters.startDate && filters.endDate) {
    if (!category.dateField) {
      conditions.push("1=0");
    } else {
      const [start, end] = dhakaDateRangeBounds(filters.startDate, filters.endDate);
      conditions.push(`${category.dateField} >= ? AND ${category.dateField} < ?`);
      values.push(start, end);
    }
  }
  if (filters.search && category.searchFields?.length) {
    conditions.push(`(${category.searchFields.map((field) => `CAST(${field} AS TEXT) LIKE ?`).join(" OR ")})`);
    values.push(...category.searchFields.map(() => `%${filters.search}%`));
  }
  if (filters.status && category.statusField) {
    conditions.push(`${category.statusField}=?`);
    values.push(filters.status);
  }
  if (filters.category && category.categoryField) {
    conditions.push(`${category.categoryField}=?`);
    values.push(filters.category);
  }
  if (filters.paymentMethod && category.paymentMethodField) {
    conditions.push(`${category.paymentMethodField}=?`);
    values.push(filters.paymentMethod);
  }
  if (selectionMode === "selected") {
    if (!selectedIds.length) conditions.push("1=0");
    else {
      const placeholders = selectedIds.map(() => "?").join(",");
      conditions.push(`${category.idExpression} IN (${placeholders})`);
      values.push(...selectedIds.map((id) => category.idType === "number" && /^\d+$/.test(id) ? Number(id) : String(id)));
    }
  }
  return { clause: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", values };
}

function categorySql(category, filters, selectionMode = "all", selectedIds = [], { includeLimit = false } = {}) {
  const { clause, values } = buildWhere(category, filters, selectionMode, selectedIds);
  const fields = category.fields.map(([key, _label, expression]) => `${expression} AS ${key}`).join(", ");
  const groupBy = category.groupBy ? ` GROUP BY ${category.groupBy}` : "";
  const orderBy = category.orderBy ? ` ORDER BY ${category.orderBy}` : "";
  return {
    countSql: category.groupBy
      ? `SELECT COUNT(*) AS count FROM (SELECT ${category.idExpression} FROM ${category.from} ${clause}${groupBy}) AS export_groups`
      : `SELECT COUNT(*) AS count FROM ${category.from} ${clause}`,
    selectSql: `SELECT ${fields},${category.idExpression} AS export_id FROM ${category.from} ${clause}${groupBy}${orderBy}${includeLimit ? " LIMIT ? OFFSET ?" : ""}`,
    values,
  };
}

function getCategory(categoryId) {
  const category = categoryById.get(categoryId);
  if (!category) throw badRequest("Choose an available data category.");
  return category;
}

export async function countExportRows(db, categoryId, filters, selectionMode = "all", selectedIds = []) {
  const category = getCategory(categoryId);
  const query = categorySql(category, filters, selectionMode, selectedIds);
  const row = await db.prepare(query.countSql).get(...query.values);
  return Number(row?.count || 0);
}

export async function getExportRows(db, categoryId, filters, selectionMode = "all", selectedIds = [], limit = exportPageSize, offset = 0) {
  const category = getCategory(categoryId);
  const query = categorySql(category, filters, selectionMode, selectedIds, { includeLimit: true });
  return db.prepare(query.selectSql).all(...query.values, limit, offset);
}

export async function previewExport(db, request) {
  return Promise.all(request.categoryIds.map(async (categoryId) => {
    const category = getCategory(categoryId);
    const selectedIds = request.selectedIds[categoryId] || [];
    const count = await countExportRows(db, categoryId, request.filters, request.selectionMode, selectedIds);
    const rows = await getExportRows(db, categoryId, request.filters, "all", [], previewLimit, 0);
    const sample = rows.map((row) => {
      const record = Object.fromEntries(category.fields.map(([key]) => [key, row[key]]));
      const labelKey = ["name", "title", "customerName", "orderId", "id", "category", "code"].find((key) => record[key] !== undefined);
      const summaryParts = category.fields
        .filter(([key]) => key !== "content" && key !== "description" && key !== "instructions")
        .slice(0, 4)
        .map(([key, title]) => `${title}: ${row[key] ?? "—"}`);
      return {
        id: String(row.export_id),
        label: labelKey ? String(record[labelKey] ?? "Record") : String(row.export_id),
        summary: summaryParts.join(" · "),
      };
    });
    return {
      id: category.id,
      label: category.label,
      count,
      columns: category.fields.map(([key, label]) => ({ key, label })),
      sample,
      sampleLimit: previewLimit,
    };
  }));
}

function safeCell(value) {
  if (value === null || value === undefined) return "";
  const text = value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value);
  return /^[\t\r ]*[=+\-@]/.test(text) ? `'${text}` : text;
}

function csvCell(value) {
  const text = safeCell(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function excelDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return value;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (dateOnly) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day));
  }
  const timestamp = Date.parse(`${value.replace(" ", "T")}${/(Z|[+-]\d{2}:\d{2})$/i.test(value) ? "" : "Z"}`);
  if (!Number.isFinite(timestamp)) return value;
  const dhaka = new Date(timestamp + 6 * 60 * 60 * 1000);
  return new Date(Date.UTC(dhaka.getUTCFullYear(), dhaka.getUTCMonth(), dhaka.getUTCDate(), dhaka.getUTCHours(), dhaka.getUTCMinutes(), dhaka.getUTCSeconds()));
}

function formattedRow(category, row) {
  return Object.fromEntries(category.fields.map(([key]) => [key, /(At|Date|date|expiresAt)$/i.test(key) ? excelDate(row[key]) : row[key] ?? null]));
}

function drawPdfFooter(doc, pageNumber) {
  const { x, y } = doc;
  doc.save();
  doc.font("Helvetica").fontSize(8).fillColor("#75685c").text(`SHAHI CAFE · Page ${pageNumber}`, 38, doc.page.height - 55, { width: doc.page.width - 76, align: "right", lineBreak: false });
  doc.restore();
  doc.x = x;
  doc.y = y;
}

async function* categoryRows(db, categoryId, filters, selectionMode, selectedIds, onProgress) {
  const count = await countExportRows(db, categoryId, filters, selectionMode, selectedIds);
  let offset = 0;
  while (offset < count) {
    const rows = await getExportRows(db, categoryId, filters, selectionMode, selectedIds, exportPageSize, offset);
    if (!rows.length) break;
    for (const row of rows) {
      yield Object.fromEntries(categoryById.get(categoryId).fields.map(([key]) => [key, row[key] ?? null]));
    }
    offset += rows.length;
    await onProgress?.(rows.length);
  }
}

function watchWritable(stream) {
  let failure = null;
  let notifyFailure;
  const failed = new Promise((resolve) => { notifyFailure = resolve; });
  stream.on("error", (error) => {
    failure = error;
    notifyFailure(error);
  });
  return {
    failed,
    getFailure: () => failure,
  };
}

async function writeChunk(stream, chunk, tracker) {
  if (tracker.getFailure()) throw tracker.getFailure();
  const chunkSize = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
  const nextSize = (stream.exportBytes || 0) + chunkSize;
  if (nextSize > maxFileSize) throw new Error("Export exceeds the 25 MB file limit. Apply narrower filters and retry.");
  stream.exportBytes = nextSize;
  if (!stream.write(chunk)) {
    const outcome = await Promise.race([once(stream, "drain").then(() => null), tracker.failed]);
    if (outcome) throw outcome;
  }
}

async function finishWritable(stream, tracker, endStream = true) {
  const finished = new Promise((resolve) => stream.once("finish", resolve));
  if (endStream) stream.end();
  const outcome = await Promise.race([finished.then(() => null), tracker.failed]);
  if (outcome) throw outcome;
}

async function ensureFileLimit(outputPath) {
  const stats = await fs.promises.stat(outputPath);
  if (stats.size > maxFileSize) throw new Error("Export exceeds the 25 MB file limit. Apply narrower filters and retry.");
}

async function writeCsv(db, request, outputPath, onProgress) {
  const stream = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
  const tracker = watchWritable(stream);
  const headers = ["dataCategory", ...new Set(request.categoryIds.flatMap((id) => categoryById.get(id).fields.map(([key]) => key)))];
  try {
    await writeChunk(stream, `\uFEFF${headers.map(csvCell).join(",")}\r\n`, tracker);
    for (const categoryId of request.categoryIds) {
      for await (const row of categoryRows(db, categoryId, request.filters, request.selectionMode, request.selectedIds[categoryId], onProgress)) {
        const values = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value]));
        await writeChunk(stream, [categoryId, ...headers.slice(1).map((header) => values[header] ?? "")].map(csvCell).join(",") + "\r\n", tracker);
      }
    }
    await finishWritable(stream, tracker);
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

async function writeJson(db, request, outputPath, onProgress) {
  const stream = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
  const tracker = watchWritable(stream);
  try {
    await writeChunk(stream, `{"generatedAt":${JSON.stringify(new Date().toISOString())},"timeZone":"Asia/Dhaka","filters":${JSON.stringify(request.filters)},"datasets":{`, tracker);
    for (let index = 0; index < request.categoryIds.length; index += 1) {
      const categoryId = request.categoryIds[index];
      await writeChunk(stream, `${index ? "," : ""}${JSON.stringify(categoryId)}:[`, tracker);
      let first = true;
      for await (const row of categoryRows(db, categoryId, request.filters, request.selectionMode, request.selectedIds[categoryId], onProgress)) {
        await writeChunk(stream, `${first ? "" : ","}${JSON.stringify(row)}`, tracker);
        first = false;
      }
      await writeChunk(stream, "]", tracker);
    }
    await writeChunk(stream, "}}\n", tracker);
    await finishWritable(stream, tracker);
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

function safeSheetName(name, used) {
  const base = name.replace(/[\[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Data";
  let candidate = base;
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` ${index++}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function writeXlsx(db, request, outputPath, onProgress, categoryCounts) {
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: outputPath,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = "SHAHI CAFE";
  workbook.created = new Date();
  const summary = workbook.addWorksheet("Export summary");
  summary.columns = [{ header: "Export details", key: "label", width: 28 }, { header: "Value", key: "value", width: 50 }];
  const summaryRows = [
    { label: "Generated at (UTC)", value: new Date().toISOString() },
    { label: "Date filter", value: request.filters.startDate ? `${request.filters.startDate} to ${request.filters.endDate} (Bangladesh date)` : "All available records" },
    { label: "Search", value: request.filters.search || "—" },
    { label: "Selected data", value: request.categoryIds.join(", ") },
    ...categoryCounts.map((entry) => ({ label: entry.label, value: entry.count })),
  ];
  for (const row of summaryRows) summary.addRow(row);
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B4636" } };
  summary.commit();
  const usedNames = new Set(["export summary"]);
  for (const categoryId of request.categoryIds) {
    const category = categoryById.get(categoryId);
    const sheet = workbook.addWorksheet(safeSheetName(category.label, usedNames));
    sheet.columns = category.fields.map(([key, label]) => ({
      header: label,
      key,
      width: Math.min(42, Math.max(14, label.length + 3)),
      style: moneyKeys.has(key)
        ? { numFmt: '"৳"#,##0.00;[Red]-"৳"#,##0.00' }
        : {},
    }));
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B4636" } };
    for await (const row of categoryRows(db, categoryId, request.filters, request.selectionMode, request.selectedIds[categoryId], onProgress)) {
      const excelRow = sheet.addRow(formattedRow(category, row));
      category.fields.forEach(([key], index) => {
        if (!/(At|Date|date|expiresAt)$/i.test(key)) return;
        const dateOnly = typeof row[key] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row[key]);
        excelRow.getCell(index + 1).numFmt = dateOnly ? "dd mmm yyyy" : "dd mmm yyyy hh:mm";
      });
      excelRow.commit();
    }
    sheet.commit();
  }
  await workbook.commit();
}

async function writePdf(db, request, outputPath, onProgress, categoryCounts) {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margins: { top: 42, right: 38, bottom: 45, left: 38 }, bufferPages: false });
  const stream = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
  const tracker = watchWritable(stream);
  let pageNumber = 1;
  let documentBytes = 0;
  doc.on("data", (chunk) => {
    documentBytes += chunk.length;
    if (documentBytes > maxFileSize) doc.destroy(new Error("Export exceeds the 25 MB file limit. Apply narrower filters and retry."));
  });
  doc.on("pageAdded", () => {
    pageNumber += 1;
    drawPdfFooter(doc, pageNumber);
  });
  doc.on("error", (error) => stream.destroy(error));
  void tracker.failed.then((error) => doc.destroy(error));
  doc.pipe(stream);
  drawPdfFooter(doc, pageNumber);
  const ensureSpace = (height) => {
    if (doc.y + height > doc.page.height - 48) doc.addPage();
  };
  doc.font("Helvetica-Bold").fontSize(19).fillColor("#342a22").text("SHAHI CAFE · Data Export");
  doc.moveDown(0.35);
  doc.font("Helvetica").fontSize(9).fillColor("#766b5f");
  doc.text(`Generated: ${new Date().toISOString()} · Dates: Asia/Dhaka`);
  doc.text(`Range: ${request.filters.startDate ? `${request.filters.startDate} to ${request.filters.endDate}` : "All available records"}`);
  doc.text(`Categories: ${request.categoryIds.join(", ")}`);
  doc.moveDown(0.7);
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#342a22").text("Export summary");
  const totalCount = categoryCounts.reduce((total, item) => total + item.count, 0);
  doc.font("Helvetica").fontSize(8).text(`Total records: ${totalCount.toLocaleString("en-BD")}`);
  doc.moveDown(0.35);
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#342a22").text("Records by category");
  const labelWidth = 135;
  const barWidth = doc.page.width - 76 - labelWidth - 60;
  const maxCategoryCount = Math.max(1, ...categoryCounts.map((item) => item.count));
  for (const item of categoryCounts) {
    ensureSpace(20);
    const y = doc.y;
    const barX = 38 + labelWidth;
    const filledWidth = item.count ? Math.max(3, (item.count / maxCategoryCount) * barWidth) : 0;
    doc.font("Helvetica").fontSize(8).fillColor("#75685c").text(item.label, 38, y, { width: labelWidth - 8, lineBreak: false });
    doc.save().fillColor("#e9dfd2").roundedRect(barX, y + 2, barWidth, 8, 2).fill().restore();
    if (filledWidth) doc.save().fillColor("#a98457").roundedRect(barX, y + 2, filledWidth, 8, 2).fill().restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#342a22").text(item.count.toLocaleString("en-BD"), barX + barWidth + 7, y, { width: 52, lineBreak: false });
    doc.y = y + 18;
  }
  doc.moveDown(0.4);
  for (const categoryId of request.categoryIds) {
    const category = categoryById.get(categoryId);
    ensureSpace(45);
    doc.moveDown(0.7);
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#5b4636").text(category.label);
    doc.font("Helvetica").fontSize(8).fillColor("#75685c").text(category.description);
    doc.moveDown(0.25);
    for await (const row of categoryRows(db, categoryId, request.filters, request.selectionMode, request.selectedIds[categoryId], onProgress)) {
      const values = category.fields.map(([key, label]) => `${label}: ${row[key] === null || row[key] === undefined ? "—" : String(row[key])}`);
      const block = values.join("  ·  ");
      const height = Math.max(26, doc.heightOfString(block, { width: doc.page.width - 92 }) + 13);
      ensureSpace(height);
      const y = doc.y;
      doc.save().fillColor("#f5f0e9").roundedRect(38, y, doc.page.width - 76, height, 3).fill().restore();
      doc.font("Helvetica").fontSize(7.5).fillColor("#342a22").text(block, 46, y + 6, { width: doc.page.width - 92, lineGap: 2 });
      doc.y = y + height + 3;
    }
  }
  const finished = finishWritable(stream, tracker, false);
  doc.end();
  await finished;
}

export async function createExportFile(db, request, outputPath, onProgress, categoryCounts) {
  if (request.format === "csv") await writeCsv(db, request, outputPath, onProgress);
  else if (request.format === "json") await writeJson(db, request, outputPath, onProgress);
  else if (request.format === "xlsx") await writeXlsx(db, request, outputPath, onProgress, categoryCounts);
  else await writePdf(db, request, outputPath, onProgress, categoryCounts);
  await ensureFileLimit(outputPath);
  return fs.promises.stat(outputPath);
}

export function exportFileName(format) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return `SHAHI_CAFE_Export_${date}.${format}`;
}

export function exportMaximumFileSize() {
  return maxFileSize;
}
