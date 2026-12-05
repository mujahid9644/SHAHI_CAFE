import express from "express";
import session from "express-session";
import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import multer from "multer";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { waitUntil } from "@vercel/functions";
import { createPostgresDatabase, initializePostgresDatabase } from "./postgres.js";
import { getAdminPasswordHash, updateAdminPassword } from "./admin-credentials.js";
import { deleteInactiveExportHistory } from "./export-history.js";
import { issueManualBillOrder, saveBillRecord } from "./bill-records.js";
import { getEffectivePrice, normalizeMenuDiscount } from "./menu-pricing.js";
import {
  createMenuCategory,
  deleteMenuCategory,
  listMenuCategories,
  MenuCategoryError,
  menuCategoryExists,
  seedMenuCategories,
} from "./menu-categories.js";
import {
  calculateBillPaymentAmount,
  calculateBillTotals,
  createBillPdf,
  defaultBillSettings,
  normalizeBillItems,
  normalizeBillOverrides,
  normalizeBillSettings,
} from "./bills.js";
import {
  countExportRows,
  createExportFile,
  exportFileName,
  getExportCatalog,
  getDeletionCatalog,
  listSelectiveDeletionRecords,
  normalizeDeletionRequest,
  normalizeSelectiveDeletionRequest,
  normalizeExportRequest,
  previewExport,
  previewDeletion,
  previewSelectiveDeletion,
  executeDeletion,
  executeSelectiveDeletion,
} from "./data-exports.js";

const app = express();
const databaseTimestamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const isVercel = Boolean(process.env.VERCEL);
const port = Number(process.env.PORT || 3001);
const trustProxyHops = process.env.TRUST_PROXY_HOPS?.trim() || "0";
if (!/^\d+$/.test(trustProxyHops) || Number(trustProxyHops) > 10) {
  throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 10.");
}
app.set("trust proxy", Number(trustProxyHops));
const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString("hex");
if (isVercel && (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET)) {
  throw new Error("Set ADMIN_PASSWORD and SESSION_SECRET in the Vercel project environment.");
}
const configuredSiteUrl = process.env.SITE_URL?.trim() || "";
let publicSiteOrigin = "";
if (configuredSiteUrl) {
  let parsedSiteUrl;
  try {
    parsedSiteUrl = new URL(configuredSiteUrl);
  } catch {
    throw new Error("SITE_URL must be a valid HTTPS origin without a path.");
  }
  if (parsedSiteUrl.protocol !== "https:" || parsedSiteUrl.username || parsedSiteUrl.password || parsedSiteUrl.pathname !== "/" || parsedSiteUrl.search || parsedSiteUrl.hash) {
    throw new Error("SITE_URL must be a valid HTTPS origin without a path.");
  }
  publicSiteOrigin = parsedSiteUrl.origin;
}
if (process.env.NODE_ENV === "production" && !publicSiteOrigin) {
  throw new Error("Set SITE_URL to the production HTTPS origin before starting the production server.");
}
const configuredCorsOrigins = new Set((process.env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean));
for (const origin of configuredCorsOrigins) {
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error("CORS_ORIGINS must contain valid origins separated by commas.");
  }
  if (parsedOrigin.origin !== origin || parsedOrigin.username || parsedOrigin.password
    || process.env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:") {
    throw new Error("CORS_ORIGINS entries must be HTTPS origins without a path in production.");
  }
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSiteSettings = {
  address: "Location not set — update Website Settings.",
  phone: "",
  email: "",
  latitude: "",
  longitude: "",
  mapEmbedUrl: "",
  directionsUrl: "",
  hours: Object.fromEntries(["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map((day) => [day, { open: "", close: "" }])),
  social: { instagram: "", facebook: "", tiktok: "" },
  story: {
    intro: "Add your cafe introduction here. Share what guests can expect without making claims about your history.",
    beginning: "Add the real story of how SHAHI CAFE began.",
    philosophy: "Describe the values that guide your cafe, ingredients, and hospitality.",
    coffee: "Tell guests about your coffee, beans, and brewing approach.",
    food: "Describe your kitchen standards and how your menu is prepared.",
    whyChoose: "Share what makes a visit to SHAHI CAFE meaningful to your guests.",
  },
  galleryImages: [],
  reviewsRequirePurchase: false,
};
let db;
if (isVercel) {
  db = createPostgresDatabase(process.env.DATABASE_URL);
} else {
  const { default: Database } = await import("better-sqlite3");
  db = new Database(path.join(__dirname, "shahi.sqlite"));
}
const uploadPath = path.join(__dirname, "../public/uploads");
if (!isVercel) fs.mkdirSync(uploadPath, { recursive: true });
const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "") || "";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const storageBucket = process.env.SUPABASE_STORAGE_BUCKET || "shahi-uploads";
const exportsBucket = process.env.SUPABASE_EXPORTS_BUCKET?.trim() || "";
if (isVercel && (!supabaseUrl || !supabaseServiceKey)) {
  throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for image uploads.");
}
const supabase = supabaseUrl && supabaseServiceKey
  ? createClient(supabaseUrl, supabaseServiceKey, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;
const useLocalRealtimeFallback = !isVercel && (!process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_ANON_KEY);
const localRealtimeChannels = new Map();
const realtimeTopic = (kind, value) => `${kind}-${createHmac("sha256", sessionSecret).update(`${kind}:${value}`).digest("hex")}`;
const orderMessageTopic = (orderId) => realtimeTopic("order", orderId);
const tableReplyTopic = (tableNumber, conversationId) => realtimeTopic("reply", `${tableNumber}:${conversationId}`);
const adminOrderMessageTopic = () => realtimeTopic("admin-orders", "all");
const adminTableMessageTopic = () => realtimeTopic("admin-tables", "all");
const publishLocalRealtimeMessage = (topic, event, payload) => {
  const channel = localRealtimeChannels.get(topic) || { cursor: 0, events: [] };
  channel.cursor += 1;
  channel.events.push({ id: channel.cursor, event, payload, publishedAt: Date.now() });
  if (channel.events.length > 100) channel.events.shift();
  localRealtimeChannels.set(topic, channel);
  if (localRealtimeChannels.size > 500) {
    const oldestTopic = localRealtimeChannels.keys().next().value;
    if (oldestTopic && oldestTopic !== topic) localRealtimeChannels.delete(oldestTopic);
  }
};
const broadcastMessage = async (topic, event, payload) => {
  if (useLocalRealtimeFallback) {
    publishLocalRealtimeMessage(topic, event, payload);
    return;
  }
  if (!supabase) throw Object.assign(new Error("Live messaging is not configured."), { status: 502 });
  const channel = supabase.channel(topic, { config: { broadcast: { ack: true } } });
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Live messaging connection timed out.")), 8000);
      channel.subscribe((status, error) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timeout);
          resolve();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          clearTimeout(timeout);
          reject(error || new Error("Live messaging channel could not connect."));
        }
      });
    });
    const result = await channel.send({ type: "broadcast", event, payload });
    if (result !== "ok") throw new Error("Live message was not acknowledged.");
  } catch (error) {
    console.error("Supabase Realtime broadcast failed.", error);
    throw Object.assign(new Error("Live messaging is temporarily unavailable. Please try again."), { status: 502 });
  } finally {
    clearTimeout(timeout);
    await supabase.removeChannel(channel);
  }
};
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const allowed = { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "image/webp": [".webp"] };
    const extension = path.extname(file.originalname).toLowerCase();
    if (allowed[file.mimetype]?.includes(extension)) return callback(null, true);
    callback(Object.assign(new Error("Upload a JPG, PNG, or WebP image."), { status: 400 }));
  },
});
const hasValidImageSignature = async (file) => {
  const header = file.buffer.subarray(0, 12);
  const bytesRead = header.length;
  const extension = path.extname(file.originalname).toLowerCase();
  if (bytesRead >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return [".jpg", ".jpeg"].includes(extension) && file.mimetype === "image/jpeg";
  if (bytesRead >= 8 && header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return extension === ".png" && file.mimetype === "image/png";
  if (bytesRead >= 12 && header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP") return extension === ".webp" && file.mimetype === "image/webp";
  return false;
};
const verifyImageUpload = async (req, res, next) => {
  if (!req.file) return next();
  if (await hasValidImageSignature(req.file)) return next();
  return res.status(400).json({ error: "The uploaded file is not a valid JPG, PNG, or WebP image." });
};
const saveUploadedImage = async (file) => {
  const filename = `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`;
  if (isVercel) {
    const { error } = await supabase.storage.from(storageBucket).upload(filename, file.buffer, {
      cacheControl: "31536000",
      contentType: file.mimetype,
      upsert: false,
    });
    if (error) {
      const uploadError = new Error("Could not save this image to Supabase Storage.");
      uploadError.status = 502;
      throw uploadError;
    }
    return supabase.storage.from(storageBucket).getPublicUrl(filename).data.publicUrl;
  }
  await fs.promises.writeFile(path.join(uploadPath, filename), file.buffer, { flag: "wx" });
  return `/uploads/${filename}`;
};
if (isVercel) {
  await initializePostgresDatabase(db, sessionSecret);
} else {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price INTEGER NOT NULL CHECK(price >= 0),
    unit_cost INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0),
    discount_type TEXT CHECK(discount_type IS NULL OR discount_type IN ('percent','fixed')),
    discount_value INTEGER NOT NULL DEFAULT 0 CHECK(discount_value >= 0),
    discount_starts_at TEXT,
    discount_ends_at TEXT,
    image TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1,
    featured INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS menu_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    sort_order INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cafe_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_number TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    table_id INTEGER REFERENCES cafe_tables(id),
    table_number TEXT NOT NULL,
    order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK(order_type IN ('dine_in','online')),
    customer_phone TEXT NOT NULL DEFAULT '',
    delivery_address TEXT NOT NULL DEFAULT '',
    delivery_area TEXT NOT NULL DEFAULT '',
    delivery_latitude REAL,
    delivery_longitude REAL,
    customer_name TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'New Order',
    subtotal INTEGER NOT NULL DEFAULT 0,
    discount INTEGER NOT NULL DEFAULT 0,
    coupon_code TEXT NOT NULL DEFAULT '',
    total INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_access_tokens (
    order_id TEXT PRIMARY KEY NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    changed_by TEXT NOT NULL CHECK(changed_by IN ('system','admin')),
    changed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK(sender IN ('customer','admin')),
    content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1000),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_message_reads (
    order_id TEXT PRIMARY KEY NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_id INTEGER,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL,
    unit_cost INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0),
    original_price INTEGER NOT NULL DEFAULT 0,
    charged_price INTEGER NOT NULL DEFAULT 0,
    discount_label TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount >= 0),
    category TEXT NOT NULL,
    date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    recorded_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS payment_transactions (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    transaction_type TEXT NOT NULL CHECK(transaction_type IN ('payment','refund','void')),
    payment_method TEXT NOT NULL DEFAULT '',
    amount INTEGER NOT NULL CHECK(amount > 0),
    reference TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT NOT NULL UNIQUE,
    reference_transaction_id TEXT REFERENCES payment_transactions(id),
    recorded_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (
      (transaction_type = 'void' AND reference_transaction_id IS NOT NULL AND payment_method = '')
      OR (transaction_type = 'payment' AND reference_transaction_id IS NULL AND payment_method IN ('cash','card','mobile_wallet','bank_transfer','other'))
      OR (transaction_type = 'refund' AND reference_transaction_id IS NOT NULL AND payment_method IN ('cash','card','mobile_wallet','bank_transfer','other'))
    )
  );
  CREATE TABLE IF NOT EXISTS finance_metadata (
    metadata_key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY,
    discount_percent INTEGER NOT NULL CHECK(discount_percent BETWEEN 1 AND 90),
    active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS customer_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    menu_item_id INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
    menu_item_name TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    reviewer_hash TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
    content TEXT NOT NULL,
    photo_url TEXT NOT NULL DEFAULT '',
    order_id TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0,
    is_demo INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(menu_item_id, reviewer_hash)
  );
  CREATE TABLE IF NOT EXISTS app_seed_flags (
    flag TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS website_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    settings TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_sessions (
    sid TEXT PRIMARY KEY,
    session_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_credentials (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS data_export_jobs (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    created_by TEXT NOT NULL,
    format TEXT NOT NULL CHECK(format IN ('csv','json','xlsx','pdf')),
    categories TEXT NOT NULL,
    filters TEXT NOT NULL,
    selection_mode TEXT NOT NULL CHECK(selection_mode IN ('all','selected')),
    selected_ids TEXT NOT NULL,
    category_counts TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed')),
    record_count INTEGER NOT NULL DEFAULT 0,
    processed_count INTEGER NOT NULL DEFAULT 0,
    file_size INTEGER NOT NULL DEFAULT 0,
    storage_key TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    completed_at TEXT,
    download_count INTEGER NOT NULL DEFAULT 0
  );
`);
for (const [table, column, definition] of [
  ["menu_items", "discount_type", "TEXT"],
  ["menu_items", "discount_value", "INTEGER NOT NULL DEFAULT 0"],
  ["menu_items", "discount_starts_at", "TEXT"],
  ["menu_items", "discount_ends_at", "TEXT"],
  ["order_items", "original_price", "INTEGER NOT NULL DEFAULT 0"],
  ["order_items", "charged_price", "INTEGER NOT NULL DEFAULT 0"],
  ["order_items", "discount_label", "TEXT NOT NULL DEFAULT ''"],
]) {
  const columns = db.pragma(`table_info(${table})`).map((column) => column.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
db.exec("UPDATE order_items SET original_price=unit_price WHERE original_price=0 AND unit_price<>0");
db.exec("UPDATE order_items SET charged_price=unit_price WHERE charged_price=0 AND unit_price<>0");
const exportJobColumns = db.pragma("table_info(data_export_jobs)").map((column) => column.name);
if (!exportJobColumns.includes("request_hash")) {
  db.exec("ALTER TABLE data_export_jobs ADD COLUMN request_hash TEXT NOT NULL DEFAULT ''");
}
for (const table of ["menu_items", "cafe_tables", "expenses", "coupons"]) {
  const columns = db.pragma(`table_info(${table})`).map((column) => column.name);
  if (!columns.includes("created_at")) db.exec(`ALTER TABLE ${table} ADD COLUMN created_at TEXT`);
}
db.exec("CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at)");
db.exec("CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON order_status_history(order_id,id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_order_messages_order ON order_messages(order_id,id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_customer_reviews_order_id ON customer_reviews(order_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_payment_transactions_order ON payment_transactions(order_id,created_at,id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_payment_transactions_reference ON payment_transactions(reference_transaction_id)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_transactions_void_once ON payment_transactions(reference_transaction_id) WHERE transaction_type='void'");
db.exec("CREATE INDEX IF NOT EXISTS idx_data_export_jobs_owner_created ON data_export_jobs(created_by,created_at)");
for (const [index, table, column] of [
  ["idx_menu_items_created_at", "menu_items", "created_at"],
  ["idx_cafe_tables_created_at", "cafe_tables", "created_at"],
  ["idx_coupons_created_at", "coupons", "created_at"],
  ["idx_expenses_created_at", "expenses", "created_at"],
  ["idx_orders_created_at", "orders", "created_at"],
  ["idx_customer_reviews_created_at", "customer_reviews", "created_at"],
  ["idx_customer_reviews_order_id", "customer_reviews", "order_id"],
  ["idx_order_messages_created_at", "order_messages", "created_at"],
  ["idx_order_status_history_changed_at", "order_status_history", "changed_at"],
  ["idx_payment_transactions_created_at", "payment_transactions", "created_at"],
]) db.exec(`CREATE INDEX IF NOT EXISTS ${index} ON ${table}(${column})`);

const orderColumns = db.pragma("table_info(orders)").map((column) => column.name);
if (!orderColumns.includes("table_number")) {
  db.exec("ALTER TABLE orders ADD COLUMN table_number TEXT NOT NULL DEFAULT ''");
  db.exec("UPDATE orders SET table_number = (SELECT table_number FROM cafe_tables WHERE cafe_tables.id = orders.table_id)");
}
for (const [column, definition] of [["subtotal", "INTEGER NOT NULL DEFAULT 0"], ["discount", "INTEGER NOT NULL DEFAULT 0"], ["coupon_code", "TEXT NOT NULL DEFAULT ''"]]) {
  if (!orderColumns.includes(column)) db.exec(`ALTER TABLE orders ADD COLUMN ${column} ${definition}`);
}
const orderTableInfo = db.pragma("table_info(orders)");
const tableIdColumn = orderTableInfo.find((column) => column.name === "table_id");
if (!orderTableInfo.some((column) => column.name === "order_type") || tableIdColumn?.notnull) {
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE orders_new (
          id TEXT PRIMARY KEY,
          table_id INTEGER REFERENCES cafe_tables(id),
          table_number TEXT NOT NULL,
          order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK(order_type IN ('dine_in','online')),
          customer_phone TEXT NOT NULL DEFAULT '',
          delivery_address TEXT NOT NULL DEFAULT '',
          delivery_area TEXT NOT NULL DEFAULT '',
          delivery_latitude REAL,
          delivery_longitude REAL,
          customer_name TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'New Order',
          subtotal INTEGER NOT NULL DEFAULT 0,
          discount INTEGER NOT NULL DEFAULT 0,
          coupon_code TEXT NOT NULL DEFAULT '',
          total INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO orders_new (
          id,table_id,table_number,order_type,customer_phone,delivery_address,delivery_area,
          delivery_latitude,delivery_longitude,customer_name,instructions,status,
          subtotal,discount,coupon_code,total,created_at
        )
        SELECT id,table_id,table_number,'dine_in','','','',NULL,NULL,customer_name,instructions,
          status,subtotal,discount,coupon_code,total,created_at FROM orders;
        DROP TABLE orders;
        ALTER TABLE orders_new RENAME TO orders;
      `);
      const foreignKeyViolations = db.pragma("foreign_key_check");
      if (foreignKeyViolations.length) throw new Error("Order schema migration found broken foreign-key references.");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}
if (!isVercel) {
  db.prepare(`INSERT OR IGNORE INTO order_message_reads (order_id,last_read_message_id)
    SELECT order_id,MAX(id) FROM order_messages GROUP BY order_id`).run();
}
const reviewColumns = db.pragma("table_info(customer_reviews)").map((column) => column.name);
if (!reviewColumns.includes("is_demo")) db.exec("ALTER TABLE customer_reviews ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0");
for (const [table, column, definition] of [
  ["menu_items", "unit_cost", "INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0)"],
  ["menu_items", "available", "INTEGER NOT NULL DEFAULT 1"],
  ["menu_items", "featured", "INTEGER NOT NULL DEFAULT 0"],
  ["menu_items", "created_at", "TEXT"],
  ["order_items", "unit_cost", "INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0)"],
  ["cafe_tables", "active", "INTEGER NOT NULL DEFAULT 1"],
  ["cafe_tables", "created_at", "TEXT"],
  ["expenses", "recorded_by", "TEXT"],
  ["expenses", "created_at", "TEXT"],
  ["coupons", "created_at", "TEXT"],
]) {
  const columns = db.pragma(`table_info(${table})`).map((entry) => entry.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
const financeMetadataColumns = db.pragma("table_info(finance_metadata)").map((column) => column.name);
if (!financeMetadataColumns.includes("metadata_key")) {
  if (financeMetadataColumns.includes("key") && financeMetadataColumns.includes("value")) {
    db.exec("ALTER TABLE finance_metadata RENAME COLUMN key TO metadata_key");
  } else {
    throw new Error("The existing finance_metadata table has an unsupported schema; preserve it and review the migration before starting.");
  }
}

const seedItems = [
  ["Espresso", "Coffee", "A bold, velvety shot with a golden crema.", 180, "/uploads/coffee/espresso.webp", 1],
  ["Americano", "Coffee", "A double espresso opened up with hot water.", 220, "/uploads/coffee/americano.webp", 0],
  ["Cappuccino", "Coffee", "Double espresso, steamed milk and cloud-soft foam.", 280, "/uploads/coffee/cappuccino.webp", 1],
  ["Classic Latte", "Coffee", "A smooth espresso with perfectly steamed milk.", 290, "/uploads/coffee/latte.webp", 0],
  ["Mocha", "Coffee", "Rich chocolate folded into a silky espresso.", 330, "/uploads/coffee/mocha.webp", 0],
  ["Caramel Latte", "Coffee", "Silky espresso with house caramel and milk.", 320, "/uploads/coffee/latte.webp", 1],
  ["Iced Mocha", "Coffee", "Chocolate, espresso and cold milk over ice.", 340, "/uploads/coffee/iced-coffee.webp", 1],
  ["Iced Coffee", "Coffee", "Slow chilled coffee, served over ice.", 270, "/uploads/coffee/latte.webp", 0],
  ["Cold Coffee", "Coffee", "A creamy, chilled coffee with a little sweetness.", 300, "/uploads/coffee/iced-coffee.webp", 0],
  ["Flat White", "Coffee", "A smooth double shot finished with microfoam.", 300, "/uploads/coffee/flat-white.webp", 0],
  ["Chicken Club", "Food", "Grilled chicken, crisp lettuce and house sauce.", 420, "/uploads/general/ChikenClub.png", 1],
  ["Chicken Sandwich", "Food", "Crispy chicken, garden greens and creamy mayo.", 390, "/uploads/food/chicken-sandwich.webp", 0],
  ["Shahi Smash Burger", "Food", "Juicy smash patty, aged cheddar, signature sauce.", 560, "/uploads/food/shahi-burger.webp", 1],
  ["Truffle Fries", "Food", "Golden fries tossed with herbs and parmesan.", 260, "/uploads/food/golden-fries.webp", 0],
  ["French Fries", "Food", "Crispy, golden-cut potatoes with sea salt.", 190, "/uploads/food/golden-fries.webp", 0],
  ["Chicken Nuggets", "Food", "Tender, golden chicken bites with house dip.", 320, "/uploads/food/chicken-nuggets.webp", 0],
  ["Creamy Alfredo Pasta", "Food", "Silky parmesan cream, herbs and tender chicken.", 480, "/uploads/food/alfredo-pasta.webp", 1],
  ["Margherita Pizza", "Food", "San Marzano tomato, mozzarella and fresh basil.", 520, "/uploads/food/margherita-pizza.webp", 0],
  ["Chicken Wrap", "Food", "Grilled chicken, greens and spiced yogurt in a warm wrap.", 360, "/uploads/food/chicken-wrap.webp", 0],
  ["Chocolate Brownie", "Snacks & Desserts", "Warm dark chocolate brownie, baked in-house.", 240, "/uploads/desserts/chocolate-brownie.webp", 1],
  ["Chocolate Cake", "Snacks & Desserts", "Decadent chocolate layers with a soft ganache.", 290, "/uploads/desserts/chocolate-cake.webp", 0],
  ["New York Cheesecake", "Snacks & Desserts", "Creamy baked cheesecake with berry compote.", 310, "/uploads/desserts/cheesecake.webp", 0],
  ["Butter Cookies", "Snacks & Desserts", "Small-batch, buttery cookies with a crisp edge.", 160, "/uploads/desserts/butter-cookies.webp", 0],
  ["Sugar Donuts", "Snacks & Desserts", "Soft, pillowy donuts with a fine sugar dusting.", 180, "/uploads/desserts/sugar-donuts.webp", 0],
];
const existingImagePaths = {
  "photo-1510707577719-ae7c14805e3a": "/uploads/coffee/espresso.webp",
  "photo-1514432324607-a09d9b4aefdd": "/uploads/coffee/americano.webp",
  "photo-1572442388796-11668a67e53d": "/uploads/coffee/cappuccino.webp",
  "photo-1461023058943-07fcbe16d735": "/uploads/coffee/latte.webp",
  "photo-1578314675249-a6910f80cc4e": "/uploads/coffee/mocha.webp",
  "photo-1517701604599-bb29b565090c": "/uploads/coffee/iced-coffee.webp",
  "photo-1442512595331-e89e73853f31": "/uploads/coffee/flat-white.webp",
  "photo-1553909489-cd47e0ef937f": "/uploads/general/image-unavailable.svg",
  "photo-1521390188846-e2a3a97453a0": "/uploads/food/chicken-sandwich.webp",
  "photo-1568901346375-23c9450c58cd": "/uploads/food/shahi-burger.webp",
  "photo-1573080496219-bb080dd4f877": "/uploads/food/golden-fries.webp",
  "photo-1562967914-608f82629710": "/uploads/food/chicken-nuggets.webp",
  "photo-1473093295043-cdd812d0e601": "/uploads/food/alfredo-pasta.webp",
  "photo-1574071318508-1cdbab80d002": "/uploads/food/margherita-pizza.webp",
  "photo-1626700051175-6818013e1d4f": "/uploads/food/chicken-wrap.webp",
  "photo-1606313564200-e75d5e30476c": "/uploads/desserts/chocolate-brownie.webp",
  "photo-1578985545062-69928b1d9587": "/uploads/desserts/chocolate-cake.webp",
  "photo-1533134242443-d4fd215305ad": "/uploads/desserts/cheesecake.webp",
  "photo-1499636136210-6f4ee915583e": "/uploads/desserts/butter-cookies.webp",
  "photo-1551024506-0bccd828d307": "/uploads/desserts/sugar-donuts.webp",
};
const migrateMenuImages = db.prepare("UPDATE menu_items SET image = ? WHERE image = ?");
for (const [oldImage, localPath] of Object.entries(existingImagePaths)) migrateMenuImages.run(localPath, oldImage);
migrateMenuImages.run("/uploads/general/image-unavailable.svg", "/uploads/food/chicken-club.webp");
const itemCount = db.prepare("SELECT COUNT(*) AS count FROM menu_items").get().count;
const menuSeedFlag = "starter-menu-v1";
if (!db.prepare("SELECT 1 FROM app_seed_flags WHERE flag=?").get(menuSeedFlag)) {
  if (!itemCount) {
    const insert = db.prepare("INSERT INTO menu_items (name,category,description,price,image,featured,created_at) VALUES (?,?,?,?,?,?,?)");
    const createdAt = databaseTimestamp();
    const seed = db.transaction(() => seedItems.forEach((item) => insert.run(...item, createdAt)));
    seed();
  }
  db.prepare("INSERT OR IGNORE INTO app_seed_flags (flag) VALUES (?)").run(menuSeedFlag);
}
await seedMenuCategories(db);
const demoReviewSeedFlag = "demo-reviews-v1";
if (!db.prepare("SELECT 1 FROM app_seed_flags WHERE flag=?").get(demoReviewSeedFlag)) {
  const demoReviews = [
    ["Cappuccino", "Alex Morgan", 5, "A smooth cup with lovely foam and a balanced coffee flavor.", 26],
    ["Classic Latte", "Samira Khan", 5, "Comforting, creamy, and just right for a quiet afternoon.", 23],
    ["Mocha", "Taylor Reed", 4, "A pleasant mix of chocolate and coffee without being too sweet.", 20],
    ["Shahi Smash Burger", "Jordan Lee", 5, "The burger was filling, flavorful, and nicely put together.", 18],
    ["Chicken Sandwich", "Mina Rahman", 4, "Fresh tasting with a good crunch. I would order it again.", 16],
    ["Creamy Alfredo Pasta", "Rafi Ahmed", 5, "Rich and comforting pasta with a generous portion.", 13],
    ["Chocolate Brownie", "Casey Park", 5, "Warm, chocolatey, and a lovely treat with coffee.", 11],
    ["Iced Coffee", "Nadia Islam", 4, "Refreshing and easy to enjoy on a warm day.", 9],
    ["French Fries", "Avery Brooks", 4, "Crispy fries with a simple, satisfying seasoning.", 6],
    ["New York Cheesecake", "Farhan Hossain", 5, "A smooth dessert with a nice balance of sweetness.", 3],
  ];
  const insertDemoReview = db.prepare(`
    INSERT OR IGNORE INTO customer_reviews
      (menu_item_id,menu_item_name,customer_name,reviewer_hash,rating,content,verified,is_demo,status,created_at)
    VALUES (?,?,?,?,?,?,0,1,'approved',datetime('now',?))
  `);
  const seedDemoReviews = db.transaction(() => {
    for (const [itemName, customerName, rating, content, daysAgo] of demoReviews) {
      const item = db.prepare("SELECT id,name FROM menu_items WHERE name=?").get(itemName);
      if (!item) continue;
      const demoHash = createHmac("sha256", sessionSecret).update(`demo-review-v1:${item.id}`).digest("hex");
      insertDemoReview.run(item.id, item.name, customerName, demoHash, rating, content, `-${daysAgo} days`);
    }
    db.prepare("INSERT INTO app_seed_flags (flag) VALUES (?)").run(demoReviewSeedFlag);
  });
  seedDemoReviews();
}
const tableCount = db.prepare("SELECT COUNT(*) AS count FROM cafe_tables").get().count;
const tableSeedFlag = "starter-tables-v1";
if (!db.prepare("SELECT 1 FROM app_seed_flags WHERE flag=?").get(tableSeedFlag)) {
  if (!tableCount) {
    const insertTable = db.prepare("INSERT INTO cafe_tables (table_number,created_at) VALUES (?,?)");
    const createdAt = databaseTimestamp();
    for (let number = 1; number <= 8; number += 1) insertTable.run(String(number).padStart(2, "0"), createdAt);
  }
  db.prepare("INSERT OR IGNORE INTO app_seed_flags (flag) VALUES (?)").run(tableSeedFlag);
}
const starterCouponSeedFlag = "starter-coupon-royal10-v1";
if (!db.prepare("SELECT 1 FROM app_seed_flags WHERE flag=?").get(starterCouponSeedFlag)) {
  db.prepare("INSERT OR IGNORE INTO coupons (code,discount_percent,active,created_at) VALUES ('ROYAL10',10,1,?)").run(databaseTimestamp());
  db.prepare("INSERT OR IGNORE INTO app_seed_flags (flag) VALUES (?)").run(starterCouponSeedFlag);
}
db.prepare("INSERT OR IGNORE INTO finance_metadata (metadata_key,value) VALUES ('tracking_started_at',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO website_settings (id,settings) VALUES (1,?)").run(JSON.stringify(defaultSiteSettings));
db.exec("CREATE INDEX IF NOT EXISTS idx_customer_reviews_status_item ON customer_reviews(status,menu_item_id,created_at)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_reviews_order_item ON customer_reviews(order_id,menu_item_id) WHERE order_id!=''");
}
await db.exec(`CREATE TABLE IF NOT EXISTS bill_settings (
id INTEGER PRIMARY KEY CHECK(id = 1),
settings TEXT NOT NULL,
updated_at TEXT NOT NULL
)`);
await db.exec(`CREATE TABLE IF NOT EXISTS bill_records (
id TEXT PRIMARY KEY,
bill_number TEXT NOT NULL UNIQUE,
mode TEXT NOT NULL CHECK(mode IN ('order','manual')),
order_id TEXT,
customer_name TEXT NOT NULL DEFAULT '',
table_number TEXT NOT NULL DEFAULT '',
total INTEGER NOT NULL CHECK(total >= 0),
payment_status TEXT NOT NULL,
bill_data TEXT NOT NULL,
created_at TEXT NOT NULL,
updated_at TEXT NOT NULL
)`);
await db.exec("CREATE INDEX IF NOT EXISTS idx_bill_records_updated ON bill_records(updated_at)");
await db.exec("CREATE INDEX IF NOT EXISTS idx_bill_records_order ON bill_records(order_id)");
const initialSiteSettings = await db.prepare("SELECT settings FROM website_settings WHERE id=1").get();
const initialBillSettings = defaultBillSettings(JSON.parse(initialSiteSettings?.settings || "{}"));
await db.prepare("INSERT OR IGNORE INTO bill_settings (id,settings,updated_at) VALUES (1,?,?)")
.run(JSON.stringify(initialBillSettings), databaseTimestamp());
const receiptDefaultMigration = await db.prepare("SELECT value FROM finance_metadata WHERE metadata_key='bill_receipt_default_v1'").get();
if (!receiptDefaultMigration) {
  const saved = await db.prepare("SELECT settings FROM bill_settings WHERE id=1").get();
  const savedSettings = JSON.parse(saved?.settings || "{}");
  const legacyDefaults = { ...initialBillSettings, paperSize: "A4" };
  const unchangedDefaults = Object.keys(legacyDefaults).every((key) => JSON.stringify(savedSettings[key]) === JSON.stringify(legacyDefaults[key]));
  if (unchangedDefaults) {
    savedSettings.paperSize = "80mm";
    await db.prepare("UPDATE bill_settings SET settings=?,updated_at=? WHERE id=1")
      .run(JSON.stringify(savedSettings), databaseTimestamp());
  }
  await db.prepare("INSERT OR IGNORE INTO finance_metadata (metadata_key,value) VALUES ('bill_receipt_default_v1','complete')").run();
}

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

let adminEmail = process.env.ADMIN_EMAIL || "admin@shahicafe.com";
let adminPassword = process.env.ADMIN_PASSWORD;
const savedAdminCredential = await db.prepare("SELECT 1 FROM admin_credentials WHERE username=?").get(adminEmail.toLowerCase());
if (!adminPassword && !savedAdminCredential) {
  adminPassword = randomBytes(12).toString("base64url");
  console.log(`\nSHAHI CAFE initial admin login\nEmail: ${adminEmail}\nTemporary password: ${adminPassword}\nSet ADMIN_PASSWORD to replace it.\n`);
}
if (!adminPassword) adminPassword = randomBytes(12).toString("base64url");
const passwordHash = bcrypt.hashSync(adminPassword, 12);
const ownerAdminId = process.env.OWNER_ADMIN_ID?.trim() || "";
const ownerAdminPassword = process.env.OWNER_ADMIN_PASSWORD || "";
if (Boolean(ownerAdminId) !== Boolean(ownerAdminPassword)) {
  throw new Error("Set both OWNER_ADMIN_ID and OWNER_ADMIN_PASSWORD, or leave both unset.");
}
if (ownerAdminPassword && ownerAdminPassword.length < 12) {
  throw new Error("OWNER_ADMIN_PASSWORD must contain at least 12 characters.");
}
const ownerPasswordHash = ownerAdminPassword ? bcrypt.hashSync(ownerAdminPassword, 12) : "";
const statuses = ["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled"];
const revenueOrderStatusesSql = "('Confirmed', 'Preparing', 'Ready to Serve', 'Completed')";
const money = (value) => Number.isInteger(value) && value >= 0;
const validDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const dateInDhaka = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type) => parts.find((value) => value.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const readSiteSettings = async () => JSON.parse((await db.prepare("SELECT settings FROM website_settings WHERE id=1").get()).settings);
const isHttpsUrl = (value) => {
  if (!value) return true;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
};
const isMapsUrl = (value, embed = false) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && ["google.com", "www.google.com", "maps.google.com"].includes(url.hostname)
      && (embed ? url.pathname.startsWith("/maps/embed") : url.pathname.startsWith("/maps"));
  } catch { return false; }
};
const validateSiteSettings = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Website settings are invalid.";
  const textFields = ["address", "phone", "email", "latitude", "longitude"];
  if (textFields.some((key) => typeof value[key] !== "string" || value[key].length > 320)) return "Check the address and contact fields.";
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) return "Enter a valid contact email address.";
  if (value.latitude && (!Number.isFinite(Number(value.latitude)) || Number(value.latitude) < -90 || Number(value.latitude) > 90)) return "Latitude must be between -90 and 90.";
  if (value.longitude && (!Number.isFinite(Number(value.longitude)) || Number(value.longitude) < -180 || Number(value.longitude) > 180)) return "Longitude must be between -180 and 180.";
  if (!isMapsUrl(value.mapEmbedUrl, true) || !isMapsUrl(value.directionsUrl)) return "Use a secure Google Maps URL for map and directions.";
  const days = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
  if (!value.hours || days.some((day) => !value.hours[day] || !["open", "close"].every((key) => typeof value.hours[day][key] === "string" && (!value.hours[day][key] || /^([01]\d|2[0-3]):[0-5]\d$/.test(value.hours[day][key]))))) return "Enter valid opening and closing times.";
  const socialKeys = ["instagram", "facebook", "tiktok"];
  if (!value.social || socialKeys.some((key) => typeof value.social[key] !== "string" || value.social[key].length > 500 || !isHttpsUrl(value.social[key]))) return "Social media links must use secure HTTPS URLs.";
  const storyKeys = ["intro", "beginning", "philosophy", "coffee", "food", "whyChoose"];
  if (!value.story || storyKeys.some((key) => typeof value.story[key] !== "string" || value.story[key].length > 3000)) return "Story content must be under 3,000 characters per section.";
  if (!Array.isArray(value.galleryImages) || value.galleryImages.length > 12 || value.galleryImages.some((image) => typeof image !== "string" || image.length > 500 || !(isHttpsUrl(image) || /^\/uploads\/[A-Za-z0-9._-]+$/.test(image)))) return "Gallery images must be secure image URLs (maximum 12).";
  if (typeof value.reviewsRequirePurchase !== "boolean") return "Review purchase verification must be enabled or disabled.";
  return "";
};
const rateLimits = new Map();
const allowRate = async (key, max, windowMs) => {
  const now = Date.now();
  if (isVercel) {
    const row = await db.prepare(`
      INSERT INTO rate_limits (key,window_started_at,request_count) VALUES (?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET
        window_started_at=CASE WHEN rate_limits.window_started_at + ? <= ? THEN ? ELSE rate_limits.window_started_at END,
        request_count=CASE WHEN rate_limits.window_started_at + ? <= ? THEN 1 ELSE rate_limits.request_count + 1 END
      RETURNING request_count
    `).get(key, now, windowMs, now, now, windowMs, now);
    return row.request_count <= max;
  }
  if (rateLimits.size > 2000) {
    for (const [storedKey, entry] of rateLimits) if (now >= entry.until) rateLimits.delete(storedKey);
  }
  const entry = rateLimits.get(key);
  if (entry && now < entry.until) {
    if (entry.count >= max) return false;
    entry.count += 1;
    return true;
  }
  rateLimits.set(key, { count: 1, until: now + windowMs });
  return true;
};
const requireAdmin = (req, res, next) => req.session.admin ? next() : res.status(401).json({ error: "Admin sign-in required." });
const requireOwner = (req, res, next) => req.session.owner && req.session.ownerId === ownerAdminId && ownerPasswordHash
  ? next()
  : res.status(401).json({ error: "Owner sign-in required." });
const failedLogins = new Map();
const privateExportDirectory = path.join(__dirname, "private-exports");
if (!isVercel) fs.mkdirSync(privateExportDirectory, { recursive: true, mode: 0o700 });
const exportJobResponse = (job) => ({
  id: job.id,
  format: job.format,
  categories: JSON.parse(job.categories),
  categoryCounts: JSON.parse(job.categoryCounts),
  status: job.status,
  recordCount: Number(job.recordCount),
  processedCount: Number(job.processedCount),
  fileSize: Number(job.fileSize),
  error: job.status === "failed" ? job.error : "",
  createdAt: job.createdAt,
  expiresAt: job.expiresAt,
  completedAt: job.completedAt,
  downloadCount: Number(job.downloadCount),
});

async function cleanupExpiredExports() {
  const now = new Date().toISOString();
  const expired = await db.prepare("SELECT id,format,storage_key AS storageKey FROM data_export_jobs WHERE expires_at<=?").all(now);
  for (const job of expired) {
    await removeStoredExport(job.storageKey);
  }
  await db.prepare("DELETE FROM data_export_jobs WHERE expires_at<=?").run(now);
}

async function removeStoredExport(storageKey) {
  if (!storageKey) return;
  if (isVercel) {
    if (!supabase || !exportsBucket) throw new Error("Private export storage is not configured.");
    const { error } = await supabase.storage.from(exportsBucket).remove([storageKey]);
    if (error) throw error;
    return;
  }
  const filePath = path.join(privateExportDirectory, path.basename(storageKey));
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function runExportJob(jobId, request, categoryCounts) {
  const categoryCount = categoryCounts.reduce((sum, item) => sum + item.count, 0);
  const outputDirectory = isVercel ? os.tmpdir() : privateExportDirectory;
  const outputPath = path.join(outputDirectory, `shahi-export-${jobId}.${request.format}`);
  const storageKey = isVercel ? `exports/${jobId}.${request.format}` : `shahi-export-${jobId}.${request.format}`;
  let completed = false;
  let uploaded = false;
  try {
    await db.prepare("UPDATE data_export_jobs SET status='running',record_count=? WHERE id=? AND status='queued'").run(categoryCount, jobId);
    const stats = await createExportFile(
      db,
      request,
      outputPath,
      async (increment) => db.prepare("UPDATE data_export_jobs SET processed_count=processed_count+? WHERE id=? AND status='running'").run(increment, jobId),
      categoryCounts,
    );
    if (isVercel) {
      if (!supabase || !exportsBucket) throw new Error("Private export storage is not configured.");
      const contentType = {
        csv: "text/csv; charset=utf-8",
        json: "application/json; charset=utf-8",
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        pdf: "application/pdf",
      }[request.format];
      const { error } = await supabase.storage.from(exportsBucket).upload(storageKey, await fs.promises.readFile(outputPath), {
        contentType,
        upsert: false,
      });
      if (error) throw error;
      uploaded = true;
    }
    await db.prepare("UPDATE data_export_jobs SET status='completed',processed_count=record_count,file_size=?,storage_key=?,completed_at=? WHERE id=? AND status='running'")
      .run(stats.size, storageKey, new Date().toISOString(), jobId);
    completed = true;
  } catch (error) {
    console.error("Data export job failed:", error);
    const message = error?.message === "Export exceeds the 25 MB file limit. Apply narrower filters and retry."
      ? error.message
      : "Export generation failed. Try narrower filters and retry.";
    await db.prepare("UPDATE data_export_jobs SET status='failed',error=? WHERE id=? AND status IN ('queued','running')")
      .run(message, jobId);
  } finally {
    if (isVercel || !completed) {
      if (isVercel && uploaded) {
        try {
          const { error } = await supabase.storage.from(exportsBucket).remove([storageKey]);
          if (error) console.error("Unable to remove incomplete private export:", error);
        } catch (error) {
          console.error("Unable to remove incomplete private export:", error);
        }
      }
      try {
        await fs.promises.unlink(outputPath);
      } catch (error) {
        if (error.code !== "ENOENT") console.error("Unable to remove temporary export file:", error);
      }
    }
  }
}

class DatabaseSessionStore extends session.Store {
  expiry(sessionData) {
    const cookie = sessionData.cookie || {};
    const expiresAt = cookie.expires ? new Date(cookie.expires).getTime() : Date.now() + Number(cookie.maxAge || 12 * 60 * 60 * 1000);
    if (!Number.isFinite(expiresAt)) throw new Error("Admin session expiry is invalid.");
    return expiresAt;
  }

  get(sid, callback) {
    Promise.resolve().then(async () => {
      const row = await db.prepare("SELECT session_json AS sessionJson,expires_at AS expiresAt FROM admin_sessions WHERE sid=?").get(sid);
      if (!row) return null;
      if (Number(row.expiresAt) <= Date.now()) {
        await db.prepare("DELETE FROM admin_sessions WHERE sid=?").run(sid);
        return null;
      }
      return JSON.parse(row.sessionJson);
    }).then((value) => callback(null, value), callback);
  }

  set(sid, sessionData, callback) {
    Promise.resolve().then(async () => {
      await db.prepare("DELETE FROM admin_sessions WHERE expires_at<=?").run(Date.now());
      await db.prepare("INSERT INTO admin_sessions (sid,session_json,expires_at) VALUES (?,?,?) ON CONFLICT(sid) DO UPDATE SET session_json=excluded.session_json,expires_at=excluded.expires_at").run(sid, JSON.stringify(sessionData), this.expiry(sessionData));
    }).then(() => callback?.(null), (error) => callback ? callback(error) : Promise.reject(error));
  }

  touch(sid, sessionData, callback) {
    Promise.resolve().then(() => db.prepare("UPDATE admin_sessions SET expires_at=? WHERE sid=?").run(this.expiry(sessionData), sid))
      .then(() => callback?.(null), (error) => callback ? callback(error) : Promise.reject(error));
  }

  destroy(sid, callback) {
    Promise.resolve().then(() => db.prepare("DELETE FROM admin_sessions WHERE sid=?").run(sid))
      .then(() => callback?.(null), (error) => callback ? callback(error) : Promise.reject(error));
  }
}
const sessionCookieSameSite = (process.env.SESSION_COOKIE_SAME_SITE || "lax").toLowerCase();
if (!["lax", "strict", "none"].includes(sessionCookieSameSite)) {
  throw new Error("SESSION_COOKIE_SAME_SITE must be lax, strict, or none.");
}
if (sessionCookieSameSite === "none" && !isVercel && process.env.NODE_ENV !== "production") {
  throw new Error("SESSION_COOKIE_SAME_SITE=none requires HTTPS.");
}
app.use(session({
  store: new DatabaseSessionStore(),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: sessionCookieSameSite, secure: isVercel || process.env.NODE_ENV === "production", maxAge: 12 * 60 * 60 * 1000 },
}));
if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 12) {
  throw new Error("ADMIN_PASSWORD must contain at least 12 characters.");
}
if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  throw new Error("Set SESSION_SECRET to a stable, private value in production.");
}

const securityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  "frame-src 'self' https://www.google.com https://maps.google.com",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join("; ");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    res.locals.cspNonce = randomBytes(16).toString("base64");
    res.setHeader("Content-Security-Policy", securityPolicy.replace("script-src 'self'", `script-src 'self' 'nonce-${res.locals.cspNonce}'`));
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  next();
});
const allowedMutationOrigins = new Set([
  ...(publicSiteOrigin ? [publicSiteOrigin] : []),
  ...configuredCorsOrigins,
]);
if (isVercel) {
  for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
    if (host && /^[A-Za-z0-9.-]+$/.test(host)) allowedMutationOrigins.add(`https://${host}`);
  }
}
if (process.env.NODE_ENV !== "production") {
  allowedMutationOrigins.add("http://localhost:5173");
  allowedMutationOrigins.add("http://127.0.0.1:5173");
  allowedMutationOrigins.add("http://localhost:4173");
  allowedMutationOrigins.add("http://127.0.0.1:4173");
}
app.use("/api", (req, res, next) => {
  const origin = req.get("origin");
  if (origin && allowedMutationOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, X-Order-Id, X-Order-Created-At");
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key, Authorization");
      res.setHeader("Access-Control-Max-Age", "600");
      return res.sendStatus(204);
    }
  }
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (origin && allowedMutationOrigins.has(origin)) return next();
  if (!origin && !req.get("cookie")) return next();
  return res.status(403).json({ error: "This request origin is not allowed." });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/menu", async (_req, res) => {
  const items = await db.prepare(`SELECT id,name,category,description,price,image,available,featured,
    unit_cost AS unitCost,discount_type AS discountType,discount_value AS discountValue,
    discount_starts_at AS discountStartsAt,discount_ends_at AS discountEndsAt
    FROM menu_items WHERE available = 1 ORDER BY featured DESC, id`).all();
  res.json(items.map((item) => ({ ...item, ...getEffectivePrice(item) })));
});
app.get("/api/menu/categories", async (_req, res) => {
  res.json(await listMenuCategories(db));
});
app.get("/api/site-settings", async (_req, res) => res.json(await readSiteSettings()));
app.get("/api/reviews/menu", async (_req, res) => {
  const items = await db.prepare(`
    SELECT m.id,m.name,m.category,m.description,m.price,m.image,m.available,m.featured,
      m.unit_cost AS unitCost,m.discount_type AS discountType,m.discount_value AS discountValue,
      m.discount_starts_at AS discountStartsAt,m.discount_ends_at AS discountEndsAt,
      COALESCE(AVG(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.rating END),0) AS averageRating,
      COUNT(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.id END) AS reviewCount,
      COUNT(CASE WHEN r.status='approved' AND r.is_demo=1 THEN r.id END) AS demoReviewCount,
      MAX(CASE WHEN r.status='approved' THEN r.created_at END) AS latestReviewAt
    FROM menu_items m LEFT JOIN customer_reviews r ON r.menu_item_id=m.id
    WHERE m.available=1
    GROUP BY m.id
    ORDER BY m.id
  `).all();
  res.json(items.map((item) => ({ ...item, ...getEffectivePrice(item) })));
});
app.get("/api/reviews/summary", async (_req, res) => {
  const rows = await db.prepare("SELECT rating,COUNT(*) AS count FROM customer_reviews WHERE status='approved' AND is_demo=0 GROUP BY rating").all();
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let totalReviews = 0;
  let score = 0;
  rows.forEach(({ rating, count }) => {
    distribution[rating] = count;
    totalReviews += count;
    score += rating * count;
  });
  const demoReviewCount = (await db.prepare("SELECT COUNT(*) AS count FROM customer_reviews WHERE status='approved' AND is_demo=1").get()).count;
  res.json({ averageRating: totalReviews ? score / totalReviews : 0, totalReviews, demoReviewCount, distribution });
});
app.get("/api/reviews/latest", async (_req, res) => {
  res.json(await db.prepare(`
    SELECT id,menu_item_id AS menuItemId,menu_item_name AS itemName,customer_name AS customerName,
      rating,content,photo_url AS photoUrl,verified,status='approved' AS approved,is_demo AS isDemo,created_at AS createdAt
    FROM customer_reviews WHERE status='approved' AND is_demo=0 ORDER BY created_at DESC,id DESC LIMIT 3
  `).all());
});
app.get("/api/reviews/items/:id", async (req, res) => {
  const itemId = Number(req.params.id);
  if (!Number.isInteger(itemId) || itemId < 1) return res.status(400).json({ error: "Choose a valid menu item." });
  res.json(await db.prepare(`
    SELECT id, menu_item_id AS menuItemId, menu_item_name AS itemName, customer_name AS customerName,
      rating, content, photo_url AS photoUrl, verified, status='approved' AS approved,is_demo=1 AS isDemo,created_at AS createdAt
    FROM customer_reviews WHERE menu_item_id=? AND status='approved'
    ORDER BY created_at DESC,id DESC
  `).all(itemId));
});
app.post("/api/reviews/upload", async (req, res, next) => {
  if (!await allowRate(`review-upload:${req.ip}`, 8, 60 * 60 * 1000)) return res.status(429).json({ error: "Too many photo uploads. Please try again later." });
  next();
}, imageUpload.single("image"), verifyImageUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a JPG, PNG, or WebP photo." });
  res.status(201).json({ url: await saveUploadedImage(req.file) });
});
app.post("/api/reviews", async (req, res) => {
  if (!await allowRate(`review-submit:${req.ip}`, 5, 60 * 60 * 1000)) return res.status(429).json({ error: "Too many review submissions. Please try again later." });
  const { menuItemId, customerName, rating, content, photoUrl = "", orderId = "", reviewerToken } = req.body || {};
  if (!Number.isInteger(menuItemId) || menuItemId < 1 || typeof customerName !== "string" || customerName.trim().length < 2 || customerName.length > 80) return res.status(400).json({ error: "Enter your name and choose a menu item." });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || typeof content !== "string" || content.trim().length < 10 || content.length > 2000) return res.status(400).json({ error: "Choose a 1–5 star rating and write at least 10 characters." });
  const isStoredPhoto = typeof photoUrl === "string" && (
    /^\/uploads\/[A-Za-z0-9._-]+$/.test(photoUrl)
    || (supabaseUrl && photoUrl.startsWith(`${supabaseUrl}/storage/v1/object/public/${storageBucket}/`))
  );
  if (typeof photoUrl !== "string" || (photoUrl && !isStoredPhoto)) return res.status(400).json({ error: "Upload a valid review photo." });
  if (typeof orderId !== "string" || orderId.length > 80 || typeof reviewerToken !== "string" || !/^[a-f0-9-]{36}$/i.test(reviewerToken)) return res.status(400).json({ error: "Refresh the page and submit your review again." });
  const item = await db.prepare("SELECT id,name FROM menu_items WHERE id=? AND available=1").get(menuItemId);
  if (!item) return res.status(404).json({ error: "This menu item is not available for review." });
  const settings = await readSiteSettings();
  let verified = false;
  if (settings.reviewsRequirePurchase && !orderId) return res.status(400).json({ error: "Enter a completed order ID to verify your purchase." });
  if (orderId) {
    const purchase = await db.prepare(`
      SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id=o.id
      WHERE o.id=? AND oi.item_id=? AND o.status='Completed' LIMIT 1
    `).get(orderId.trim(), menuItemId);
    if (!purchase) return res.status(400).json({ error: "A completed order containing this item is required." });
    verified = true;
  }
  const reviewerHash = createHmac("sha256", sessionSecret).update(reviewerToken).digest("hex");
  if (await db.prepare("SELECT id FROM customer_reviews WHERE menu_item_id=? AND reviewer_hash=?").get(menuItemId, reviewerHash)) return res.status(409).json({ error: "You have already submitted a review for this item." });
  try {
    const result = await db.prepare(`
      INSERT INTO customer_reviews (menu_item_id,menu_item_name,customer_name,reviewer_hash,rating,content,photo_url,order_id,verified)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(menuItemId, item.name, customerName.trim(), reviewerHash, rating, content.trim(), photoUrl, orderId.trim(), verified ? 1 : 0);
    res.status(201).json({ id: result.lastInsertRowid, status: "pending" });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "You have already submitted a review for this item." });
    throw error;
  }
});
app.get("/api/tables", async (_req, res) => {
  res.json(await db.prepare("SELECT id, table_number, active FROM cafe_tables ORDER BY table_number").all());
});
app.post("/api/coupons/validate", async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return res.status(400).json({ error: "Enter a valid coupon code." });
  const coupon = await db.prepare("SELECT code,discount_percent AS discountPercent FROM coupons WHERE code=? AND active=1 AND (expires_at IS NULL OR expires_at>=?)").get(code, dateInDhaka());
  if (!coupon) return res.status(404).json({ error: "That coupon is unavailable or has expired." });
  res.json(coupon);
});
app.post("/api/orders", async (req, res) => {
  if (!await allowRate(`order-place:${req.ip}`, 60, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many orders from this connection. Please try again in a few minutes." });
  const { tableNumber, customerName = "", instructions = "", items } = req.body || {};
  const orderType = req.body?.orderType || "dine_in";
  const customerPhoneInput = req.body?.customerPhone ?? "";
  const deliveryAddressInput = req.body?.deliveryAddress ?? "";
  const deliveryAreaInput = req.body?.deliveryArea ?? "";
  const deliveryLatitude = req.body?.deliveryLatitude ?? null;
  const deliveryLongitude = req.body?.deliveryLongitude ?? null;
  if (!["dine_in", "online"].includes(orderType)) return res.status(400).json({ error: "Choose a valid order method." });
  const couponCode = typeof req.body?.couponCode === "string" ? req.body.couponCode.trim().toUpperCase() : "";
  if (typeof customerName !== "string" || customerName.length > 100 || typeof instructions !== "string" || instructions.length > 500) return res.status(400).json({ error: "Please check your order details." });
  if (orderType === "dine_in" && (typeof tableNumber !== "string" || !/^\d{2}$/.test(tableNumber))) return res.status(400).json({ error: "Choose a valid table." });
  if (orderType === "online" && (typeof deliveryAddressInput !== "string" || deliveryAddressInput.trim().length < 8 || deliveryAddressInput.length > 500
    || typeof deliveryAreaInput !== "string" || deliveryAreaInput.length > 100
    || typeof customerPhoneInput !== "string" || !customerPhoneInput.trim() || customerPhoneInput.length > 30)) {
    return res.status(400).json({ error: "Enter a complete delivery address and a mobile number." });
  }
  let customerPhone = "";
  if (orderType === "online") {
    if (!/^[+0-9\s().-]+$/.test(customerPhoneInput)) return res.status(400).json({ error: "Enter a valid Bangladesh mobile number." });
    const digits = customerPhoneInput.replace(/\D/g, "");
    const localNumber = digits.startsWith("880") ? `0${digits.slice(3)}` : digits;
    if (!/^01[3-9]\d{8}$/.test(localNumber)) return res.status(400).json({ error: "Enter a valid Bangladesh mobile number, such as 01XXXXXXXXX." });
    customerPhone = localNumber;
  }
  if ((deliveryLatitude === null) !== (deliveryLongitude === null)
    || (deliveryLatitude !== null && (typeof deliveryLatitude !== "number" || !Number.isFinite(deliveryLatitude) || deliveryLatitude < -90 || deliveryLatitude > 90))
    || (deliveryLongitude !== null && (typeof deliveryLongitude !== "number" || !Number.isFinite(deliveryLongitude) || deliveryLongitude < -180 || deliveryLongitude > 180))) {
    return res.status(400).json({ error: "The shared map location is invalid. Try using your location again." });
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) return res.status(400).json({ error: "Your cart is empty or too large." });
  const table = orderType === "dine_in"
    ? await db.prepare("SELECT id FROM cafe_tables WHERE table_number = ? AND active = 1").get(tableNumber)
    : null;
  if (orderType === "dine_in" && !table) return res.status(400).json({ error: "That table is not available for ordering." });
  const normalized = [];
  for (const entry of items) {
    if (!Number.isInteger(entry?.id) || !Number.isInteger(entry?.quantity) || entry.quantity < 1 || entry.quantity > 25) return res.status(400).json({ error: "Please check item quantities." });
    if (entry.expectedPrice !== undefined && !money(entry.expectedPrice)) return res.status(400).json({ error: "The expected item price is invalid." });
    const item = await db.prepare(`SELECT id,name,price,unit_cost AS unitCost,discount_type AS discountType,
      discount_value AS discountValue,discount_starts_at AS discountStartsAt,discount_ends_at AS discountEndsAt
      FROM menu_items WHERE id = ? AND available = 1`).get(entry.id);
    if (!item) return res.status(400).json({ error: "One of your items is no longer available. Refresh the menu and try again." });
    const effectivePrice = getEffectivePrice(item);
    if (entry.expectedPrice !== undefined && entry.expectedPrice !== effectivePrice.finalPrice) {
      return res.status(409).json({ error: "Price updated. Review the prices in your bag, then place your order again." });
    }
    normalized.push({
      ...item, ...effectivePrice, quantity: entry.quantity,
      originalPrice: item.price, price: effectivePrice.finalPrice,
    });
  }
  const subtotal = normalized.reduce((sum, item) => sum + item.price * item.quantity, 0);
  let discount = 0;
  if (couponCode) {
    if (!/^[A-Z0-9_-]{3,30}$/.test(couponCode)) return res.status(400).json({ error: "Enter a valid coupon code." });
    const coupon = await db.prepare("SELECT discount_percent FROM coupons WHERE code=? AND active=1 AND (expires_at IS NULL OR expires_at>=?)").get(couponCode, dateInDhaka());
    if (!coupon) return res.status(400).json({ error: "That coupon is unavailable or has expired." });
    discount = Math.round(subtotal * coupon.discount_percent / 100);
  }
  const total = subtotal - discount;
  const orderTableNumber = orderType === "online" ? "Online" : tableNumber;
  const orderDeliveryAddress = orderType === "online" ? deliveryAddressInput.trim() : "";
  const orderDeliveryArea = orderType === "online" ? deliveryAreaInput.trim() : "";
  const orderDeliveryLatitude = orderType === "online" ? deliveryLatitude : null;
  const orderDeliveryLongitude = orderType === "online" ? deliveryLongitude : null;
  const orderId = `SC-${randomBytes(16).toString("hex").toUpperCase()}`;
  const accessToken = randomBytes(32).toString("hex");
  const accessTokenHash = createHash("sha256").update(accessToken).digest("hex");
  if (isVercel) {
    await db.transaction(async (tx) => {
      await tx.prepare(`INSERT INTO orders (
        id,table_id,table_number,order_type,customer_phone,delivery_address,delivery_area,
        delivery_latitude,delivery_longitude,customer_name,instructions,subtotal,discount,coupon_code,total
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        orderId, table?.id ?? null, orderTableNumber, orderType, customerPhone, orderDeliveryAddress, orderDeliveryArea,
        orderDeliveryLatitude, orderDeliveryLongitude, customerName.trim(), instructions.trim(), subtotal, discount, couponCode, total,
      );
      await tx.prepare("INSERT INTO order_access_tokens (order_id,token_hash) VALUES (?,?)").run(orderId, accessTokenHash);
      await tx.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,?,?)").run(orderId, "New Order", "system");
      for (const item of normalized) {
        await tx.prepare(`INSERT INTO order_items
          (order_id,item_id,item_name,quantity,unit_price,unit_cost,original_price,charged_price,discount_label)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(orderId, item.id, item.name, item.quantity, item.price, item.unitCost, item.originalPrice, item.price, item.discountLabel);
      }
    })();
  } else {
    const saveOrder = db.transaction(() => {
      db.prepare(`INSERT INTO orders (
        id,table_id,table_number,order_type,customer_phone,delivery_address,delivery_area,
        delivery_latitude,delivery_longitude,customer_name,instructions,subtotal,discount,coupon_code,total
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        orderId, table?.id ?? null, orderTableNumber, orderType, customerPhone, orderDeliveryAddress, orderDeliveryArea,
        orderDeliveryLatitude, orderDeliveryLongitude, customerName.trim(), instructions.trim(), subtotal, discount, couponCode, total,
      );
      db.prepare("INSERT INTO order_access_tokens (order_id,token_hash) VALUES (?,?)").run(orderId, accessTokenHash);
      db.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,?,?)").run(orderId, "New Order", "system");
      const addItem = db.prepare(`INSERT INTO order_items
        (order_id,item_id,item_name,quantity,unit_price,unit_cost,original_price,charged_price,discount_label)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      for (const item of normalized) addItem.run(orderId, item.id, item.name, item.quantity, item.price, item.unitCost, item.originalPrice, item.price, item.discountLabel);
    });
    saveOrder();
  }
  res.status(201).json({ id: orderId, status: "New Order", subtotal, discount, couponCode, total, tableNumber: orderTableNumber, orderType, accessToken, messageTopic: orderMessageTopic(orderId) });
});
const getCustomerOrderWithAccess = async (req) => {
  const order = await db.prepare("SELECT id,status,table_number AS tableNumber,order_type AS orderType FROM orders WHERE id=?").get(req.params.id);
  if (!order) return null;
  const access = await db.prepare("SELECT token_hash AS tokenHash,created_at AS createdAt FROM order_access_tokens WHERE order_id=?").get(req.params.id);
  if (!access) return order;
  const createdAtValue = /(?:Z|[+-]\d{2}:\d{2})$/i.test(access.createdAt)
    ? access.createdAt
    : `${access.createdAt.replace(" ", "T")}Z`;
  const createdAt = Date.parse(createdAtValue);
  if (!Number.isFinite(createdAt) || Date.now() - createdAt > 12 * 60 * 60 * 1000) return null;
  const token = req.get("authorization")?.match(/^Bearer ([A-Fa-f0-9]{64})$/)?.[1];
  if (!token) return null;
  const candidateHash = createHash("sha256").update(token).digest("hex");
  const expected = Buffer.from(access.tokenHash, "hex");
  const candidate = Buffer.from(candidateHash, "hex");
  return expected.length === candidate.length && timingSafeEqual(expected, candidate) ? order : null;
};
app.get("/api/orders/:id", async (req, res) => {
  if (!/^SC-[A-F0-9]{32}$/.test(req.params.id)) return res.status(404).json({ error: "Order not found." });
  const order = await getCustomerOrderWithAccess(req);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const statusHistory = (await db.prepare("SELECT status,changed_by AS changedBy,changed_at AS changedAt FROM order_status_history WHERE order_id=? ORDER BY id DESC LIMIT 50").all(req.params.id)).reverse();
  const items = await db.prepare(`SELECT item_name AS name,quantity,original_price AS originalPrice,
    charged_price AS chargedPrice,discount_label AS discountLabel,unit_cost AS unitCost
    FROM order_items WHERE order_id=? ORDER BY id`).all(req.params.id);
  res.json({ ...order, items, messageTopic: orderMessageTopic(req.params.id), statusHistory });
});
app.get("/api/orders/:id/messages", async (req, res) => {
  if (!/^SC-[A-F0-9]{32}$/.test(req.params.id)) return res.status(404).json({ error: "Order not found." });
  if (!await allowRate(`order-message-read:${req.ip}`, 180, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many message checks. Please try again later." });
  const order = await getCustomerOrderWithAccess(req);
  if (!order) return res.status(404).json({ error: "Order not found." });
  res.json([]);
});
app.post("/api/orders/:id/messages", async (req, res) => {
  if (!/^SC-[A-F0-9]{32}$/.test(req.params.id)) return res.status(404).json({ error: "Order not found." });
  if (!await allowRate(`order-message-send:${req.ip}`, 30, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many messages. Please try again later." });
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!content || content.length > 1000) return res.status(400).json({ error: "Write a message up to 1,000 characters." });
  const order = await getCustomerOrderWithAccess(req);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const message = { id: randomUUID(), orderId: req.params.id, sender: "customer", content, createdAt: new Date().toISOString() };
  await Promise.all([
    broadcastMessage(orderMessageTopic(req.params.id), "order-message", message),
    broadcastMessage(adminOrderMessageTopic(), "order-message-notification", message),
  ]);
  res.status(201).json(message);
});
app.get("/api/realtime/messages", async (req, res) => {
  if (!useLocalRealtimeFallback) return res.status(404).json({ error: "Local live-message polling is unavailable." });
  const topic = typeof req.query.topic === "string" ? req.query.topic : "";
  const after = typeof req.query.after === "string" ? Number(req.query.after) : 0;
  const since = typeof req.query.since === "string" ? Number(req.query.since) : 0;
  if (!/^(?:order|admin-orders|reply|admin-tables)-[a-f0-9]{64}$/.test(topic)
    || !Number.isSafeInteger(after) || after < 0
    || !Number.isFinite(since) || since < 0) {
    return res.status(400).json({ error: "Invalid live-message subscription." });
  }
  if (!await allowRate(`realtime-poll:${req.ip}`, 3000, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many live-message checks. Please try again later." });
  const channel = localRealtimeChannels.get(topic);
  const events = (channel?.events || [])
    .filter((entry) => entry.id > after && (after > 0 || entry.publishedAt >= since))
    .map(({ id, event, payload }) => ({ id, event, payload }));
  res.setHeader("Cache-Control", "no-store");
  res.json({ events, nextCursor: channel?.cursor || after });
});
app.post("/api/table-messages/session", async (req, res) => {
  if (!await allowRate(`table-message-session:${req.ip}`, 20, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many new conversations. Please try again later." });
  const tableNumber = typeof req.body?.tableNumber === "string" ? req.body.tableNumber : "";
  if (!/^\d{2}$/.test(tableNumber)) return res.status(400).json({ error: "Choose an available table before messaging the cafe." });
  const table = await db.prepare("SELECT table_number FROM cafe_tables WHERE table_number=? AND active=1").get(tableNumber);
  if (!table) return res.status(400).json({ error: "That table is not available for messaging." });
  const conversationId = randomUUID();
  res.status(201).json({ tableNumber, conversationId, replyTopic: tableReplyTopic(tableNumber, conversationId) });
});
app.post("/api/table-messages", async (req, res) => {
  if (!await allowRate(`table-message-send:${req.ip}`, 30, 10 * 60 * 1000)) return res.status(429).json({ error: "Too many messages. Please try again later." });
  const tableNumber = typeof req.body?.tableNumber === "string" ? req.body.tableNumber : "";
  const conversationId = typeof req.body?.conversationId === "string" ? req.body.conversationId : "";
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!/^\d{2}$/.test(tableNumber) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
    return res.status(400).json({ error: "Start a valid table conversation before sending a message." });
  }
  if (!content || content.length > 1000) return res.status(400).json({ error: "Write a message up to 1,000 characters." });
  const table = await db.prepare("SELECT table_number FROM cafe_tables WHERE table_number=? AND active=1").get(tableNumber);
  if (!table) return res.status(400).json({ error: "That table is not available for messaging." });
  const message = { id: randomUUID(), tableNumber, conversationId, sender: "customer", content, createdAt: new Date().toISOString() };
  await broadcastMessage(adminTableMessageTopic(), "table-message", message);
  res.status(201).json(message);
});

app.post("/api/admin/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 200) return res.status(400).json({ error: "Enter a valid email and password." });
  const key = req.ip;
  if (isVercel && !await allowRate(`admin-login:${key}`, 5, 15 * 60 * 1000)) return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  const attempt = failedLogins.get(key);
  if (!isVercel && attempt?.blockedUntil && attempt.blockedUntil > Date.now()) return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  const currentPasswordHash = await getAdminPasswordHash(db, adminEmail.toLowerCase(), passwordHash);
  const validPassword = bcrypt.compareSync(password, currentPasswordHash);
  if (email.toLowerCase() !== adminEmail.toLowerCase() || !validPassword) {
    const current = attempt?.blockedUntil && attempt.blockedUntil <= Date.now() ? { count: 0 } : (attempt || { count: 0 });
    current.count += 1;
    if (current.count >= 5) current.blockedUntil = Date.now() + 15 * 60 * 1000;
    if (!isVercel) failedLogins.set(key, current);
    return res.status(current.blockedUntil ? 429 : 401).json({ error: current.blockedUntil ? "Too many sign-in attempts. Try again in 15 minutes." : "Email or password is incorrect." });
  }
  if (isVercel) await db.prepare("DELETE FROM rate_limits WHERE key=?").run(`admin-login:${key}`);
  else failedLogins.delete(key);
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: "Unable to start a secure session." });
    req.session.admin = true;
    res.json({ email: adminEmail });
  });
});
app.post("/api/admin/logout", requireAdmin, (req, res) => req.session.destroy((error) => error ? res.status(500).json({ error: "Unable to end your session." }) : res.json({ ok: true })));
app.get("/api/admin/session", (req, res) => res.json({ authenticated: Boolean(req.session.admin), email: req.session.admin ? adminEmail : null }));
app.post("/api/owner/login", async (req, res) => {
  const { id, password } = req.body || {};
  if (typeof id !== "string" || typeof password !== "string" || id.length > 100 || password.length > 200) {
    return res.status(400).json({ error: "Enter the owner ID and password." });
  }
  if (!ownerAdminId || !ownerPasswordHash) {
    return res.status(503).json({ error: "Owner access is not configured. Set OWNER_ADMIN_ID and OWNER_ADMIN_PASSWORD on the server." });
  }
  const key = `owner:${req.ip}`;
  if (isVercel && !await allowRate(`owner-login:${req.ip}`, 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }
  const attempt = failedLogins.get(key);
  if (!isVercel && attempt?.blockedUntil && attempt.blockedUntil > Date.now()) {
    return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }
  const validPassword = bcrypt.compareSync(password, ownerPasswordHash);
  if (id.trim().toLowerCase() !== ownerAdminId.toLowerCase() || !validPassword) {
    const current = attempt?.blockedUntil && attempt.blockedUntil <= Date.now() ? { count: 0 } : (attempt || { count: 0 });
    current.count += 1;
    if (current.count >= 5) current.blockedUntil = Date.now() + 15 * 60 * 1000;
    if (!isVercel) failedLogins.set(key, current);
    return res.status(current.blockedUntil ? 429 : 401).json({ error: current.blockedUntil ? "Too many sign-in attempts. Try again in 15 minutes." : "Owner ID or password is incorrect." });
  }
  if (isVercel) await db.prepare("DELETE FROM rate_limits WHERE key=?").run(`owner-login:${req.ip}`);
  else failedLogins.delete(key);
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: "Unable to start a secure owner session." });
    req.session.owner = true;
    req.session.ownerId = ownerAdminId;
    res.json({ id: ownerAdminId, adminEmail });
  });
});
app.post("/api/owner/logout", requireOwner, (req, res) => req.session.destroy((error) => error ? res.status(500).json({ error: "Unable to end your owner session." }) : res.json({ ok: true })));
app.get("/api/owner/session", (req, res) => {
  const authenticated = Boolean(ownerPasswordHash && req.session.owner && req.session.ownerId === ownerAdminId);
  res.json({
    authenticated,
    id: authenticated ? ownerAdminId : null,
    configured: Boolean(ownerAdminId && ownerPasswordHash),
    adminEmail: authenticated ? adminEmail : null,
  });
});
app.post("/api/owner/admin-password", requireOwner, async (req, res) => {
  const { ownerPassword, newPassword } = req.body || {};
  if (typeof ownerPassword !== "string" || ownerPassword.length > 200 || typeof newPassword !== "string" || newPassword.length > 200) {
    return res.status(400).json({ error: "Enter your owner password and a new admin password." });
  }
  if (!bcrypt.compareSync(ownerPassword, ownerPasswordHash)) {
    return res.status(401).json({ error: "The owner password is incorrect." });
  }
  if (newPassword.length < 12) {
    return res.status(400).json({ error: "The new admin password must contain at least 12 characters." });
  }
  if (Buffer.byteLength(newPassword, "utf8") > 72) {
    return res.status(400).json({ error: "The new admin password must be no more than 72 UTF-8 bytes." });
  }
  try {
    const invalidatedSessions = await updateAdminPassword(
      db,
      isVercel,
      adminEmail.toLowerCase(),
      bcrypt.hashSync(newPassword, 12),
      databaseTimestamp(),
    );
    res.json({ ok: true, adminEmail, invalidatedSessions });
  } catch (error) {
    console.error("Unable to update admin credentials:", error);
    res.status(500).json({ error: "Unable to update the admin password. Check the server logs and try again." });
  }
});
app.get("/api/owner/export-history", requireOwner, async (_req, res) => {
  try {
    const summary = await db.prepare(`
      SELECT COUNT(*) AS totalCount,
        SUM(CASE WHEN status IN ('completed','failed') THEN 1 ELSE 0 END) AS removableCount,
        SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END) AS activeCount
      FROM data_export_jobs
    `).get();
    const jobs = await db.prepare(`
      SELECT id,format,categories,status,record_count AS recordCount,
        created_at AS createdAt,expires_at AS expiresAt
      FROM data_export_jobs ORDER BY created_at DESC LIMIT 50
    `).all();
    res.json({
      totalCount: Number(summary.totalCount || 0),
      removableCount: Number(summary.removableCount || 0),
      activeCount: Number(summary.activeCount || 0),
      jobs: jobs.map((job) => ({ ...job, categories: JSON.parse(job.categories), recordCount: Number(job.recordCount) })),
    });
  } catch (error) {
    console.error("Unable to load owner export history:", error);
    res.status(500).json({ error: "Unable to load export history." });
  }
});
app.post("/api/owner/export-history/delete", requireOwner, async (req, res) => {
  if (req.body?.confirmation !== "DELETE EXPORT HISTORY") {
    return res.status(400).json({ error: "Type DELETE EXPORT HISTORY to confirm." });
  }
  try {
    const result = await deleteInactiveExportHistory(
      db,
      removeStoredExport,
      (error, jobId) => console.error(`Unable to remove export history entry ${jobId}:`, error),
    );
    res.json(result);
  } catch (error) {
    console.error("Unable to delete owner export history:", error);
    res.status(500).json({ error: "Unable to delete export history." });
  }
});
app.get("/api/admin/data-exports/catalog", requireAdmin, (_req, res) => res.json(getExportCatalog()));
app.get("/api/owner/deletion/catalog", requireOwner, (_req, res) => res.json(getDeletionCatalog({ owner: true })));
app.get("/api/owner/deletion/records/:category", requireOwner, async (req, res) => {
  try {
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    res.json(await listSelectiveDeletionRecords(db, req.params.category, page));
  } catch (error) {
    if (!error.status) console.error("Unable to load records for selective deletion:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to load records for selective deletion." });
  }
});
app.post("/api/admin/data-exports/preview", requireAdmin, async (req, res) => {
  try {
    const request = normalizeExportRequest(req.body, { allowEmptySelection: true });
    res.json(await previewExport(db, request));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to preview export data." });
  }
});
app.post("/api/owner/deletion/preview", requireOwner, async (req, res) => {
  try {
    const request = normalizeDeletionRequest(req.body, { owner: true });
    const result = await previewDeletion(db, request, req.session.ownerId, sessionSecret);
    res.json(result);
  } catch (error) {
    if (!error.status) console.error("Unable to preview permanent deletion:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to preview permanent deletion." });
  }
});
app.post("/api/owner/deletion/execute", requireOwner, async (req, res) => {
  try {
    const request = normalizeDeletionRequest(req.body, { owner: true });
    const result = await executeDeletion(
      db,
      request,
      req.body?.confirmationToken,
      req.session.ownerId,
      sessionSecret,
      isVercel,
      defaultSiteSettings,
    );
    res.json(result);
  } catch (error) {
    if (!error.status) console.error("Unable to permanently delete selected records:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to permanently delete the selected records." });
  }
});
app.post("/api/owner/deletion/selection/preview", requireOwner, async (req, res) => {
  try {
    const request = normalizeSelectiveDeletionRequest(req.body);
    res.json(await previewSelectiveDeletion(db, request, req.session.ownerId, sessionSecret));
  } catch (error) {
    if (!error.status) console.error("Unable to preview selective deletion:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to preview the selected records." });
  }
});
app.post("/api/owner/deletion/selection/execute", requireOwner, async (req, res) => {
  try {
    const request = normalizeSelectiveDeletionRequest(req.body);
    res.json(await executeSelectiveDeletion(
      db,
      request,
      req.body?.confirmationToken,
      req.session.ownerId,
      sessionSecret,
      isVercel,
    ));
  } catch (error) {
    if (!error.status) console.error("Unable to delete selected records:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to delete the selected records." });
  }
});
app.post("/api/admin/data-exports/jobs", requireAdmin, async (req, res) => {
  try {
    if (isVercel && (!supabase || !exportsBucket)) return res.status(503).json({ error: "Private export storage is not configured. Contact the administrator." });
    const request = normalizeExportRequest(req.body);
    const owner = adminEmail.toLowerCase();
    const rawIdempotencyKey = req.get("Idempotency-Key") || randomUUID();
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(rawIdempotencyKey)) return res.status(400).json({ error: "The export request key is invalid." });
    const requestId = createHash("sha256").update(`${owner}:${rawIdempotencyKey}`).digest("hex");
    const requestHash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    let job = await db.prepare("SELECT id,request_hash AS requestHash,status FROM data_export_jobs WHERE request_id=? AND created_by=?").get(requestId, owner);
    if (job) {
      if (job.requestHash !== requestHash) return res.status(409).json({ error: "That request key was already used for different export options." });
      return res.status(202).json({ id: job.id, status: job.status, reused: true });
    }
    const active = await db.prepare("SELECT COUNT(*) AS count FROM data_export_jobs WHERE created_by=? AND status IN ('queued','running')").get(owner);
    if (Number(active.count) >= 2) return res.status(429).json({ error: "You already have two exports running. Wait for one to finish before starting another." });
    const categoryCounts = await Promise.all(request.categoryIds.map(async (id) => {
      const catalogEntry = getExportCatalog().available.find((entry) => entry.id === id);
      return {
        id,
        label: catalogEntry.label,
        count: await countExportRows(db, id, request.filters, request.selectionMode, request.selectedIds[id]),
      };
    }));
    const now = new Date();
    const id = randomUUID();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    await db.prepare(`
      INSERT INTO data_export_jobs
        (id,request_id,request_hash,created_by,format,categories,filters,selection_mode,selected_ids,category_counts,status,record_count,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'queued',0,?,?)
      ON CONFLICT(request_id) DO NOTHING
    `).run(
      id,
      requestId,
      requestHash,
      owner,
      request.format,
      JSON.stringify(request.categoryIds),
      JSON.stringify(request.filters),
      request.selectionMode,
      JSON.stringify(request.selectedIds),
      JSON.stringify(categoryCounts),
      createdAt,
      expiresAt,
    );
    job = await db.prepare("SELECT id,request_hash AS requestHash,status FROM data_export_jobs WHERE request_id=? AND created_by=?").get(requestId, owner);
    if (!job) throw new Error("Export job could not be created.");
    if (job.id === id) {
      const work = runExportJob(id, request, categoryCounts).catch((error) => console.error("Unexpected export worker failure:", error));
      if (isVercel) waitUntil(work);
      else void work;
    } else if (job.requestHash !== requestHash) {
      return res.status(409).json({ error: "That request key was already used for different export options." });
    }
    res.status(202).json({ id: job.id, status: job.status, reused: job.id !== id });
  } catch (error) {
    console.error("Unable to create data export:", error);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to create export job." });
  }
});
app.get("/api/admin/data-exports/jobs", requireAdmin, async (req, res) => {
  try {
    await cleanupExpiredExports();
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const rows = await db.prepare(`
      SELECT id,format,categories,category_counts AS categoryCounts,status,record_count AS recordCount,
        processed_count AS processedCount,file_size AS fileSize,error,created_at AS createdAt,
        expires_at AS expiresAt,completed_at AS completedAt,download_count AS downloadCount
      FROM data_export_jobs WHERE created_by=? ORDER BY created_at DESC LIMIT ?
    `).all(adminEmail.toLowerCase(), limit);
    res.json(rows.map(exportJobResponse));
  } catch (error) {
    console.error("Unable to list data exports:", error);
    res.status(500).json({ error: "Unable to load export history." });
  }
});
app.get("/api/admin/data-exports/jobs/:id", requireAdmin, async (req, res) => {
  try {
    const job = await db.prepare(`
      SELECT id,format,categories,category_counts AS categoryCounts,status,record_count AS recordCount,
        processed_count AS processedCount,file_size AS fileSize,error,created_at AS createdAt,
        expires_at AS expiresAt,completed_at AS completedAt,download_count AS downloadCount
      FROM data_export_jobs WHERE id=? AND created_by=?
    `).get(req.params.id, adminEmail.toLowerCase());
    if (!job) return res.status(404).json({ error: "Export job not found." });
    if (new Date(job.expiresAt).getTime() <= Date.now()) {
      await cleanupExpiredExports();
      return res.status(410).json({ error: "This export has expired. Create a new export to download it." });
    }
    res.json(exportJobResponse(job));
  } catch (error) {
    console.error("Unable to read data export status:", error);
    res.status(500).json({ error: "Unable to load export status." });
  }
});
app.get("/api/admin/data-exports/jobs/:id/download", requireAdmin, async (req, res) => {
  try {
    const job = await db.prepare(`
      SELECT id,format,status,storage_key AS storageKey,file_size AS fileSize,expires_at AS expiresAt
      FROM data_export_jobs WHERE id=? AND created_by=?
    `).get(req.params.id, adminEmail.toLowerCase());
    if (!job) return res.status(404).json({ error: "Export job not found." });
    if (job.status !== "completed" || !job.storageKey) return res.status(409).json({ error: "This export is not ready to download." });
    if (new Date(job.expiresAt).getTime() <= Date.now()) {
      await cleanupExpiredExports();
      return res.status(410).json({ error: "This export has expired. Create a new export to download it." });
    }
    const fileName = exportFileName(job.format);
    const contentType = {
      csv: "text/csv; charset=utf-8",
      json: "application/json; charset=utf-8",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pdf: "application/pdf",
    }[job.format];
    if (!contentType) return res.status(500).json({ error: "The export file format is invalid." });
    if (isVercel) {
      if (!supabase || !exportsBucket) return res.status(503).json({ error: "Private export storage is not configured. Contact the administrator." });
      const { data, error } = await supabase.storage.from(exportsBucket).download(job.storageKey);
      if (error) throw error;
      if (!data) throw new Error("Export storage returned an empty file.");
      const file = Buffer.from(await data.arrayBuffer());
      if (file.length !== Number(job.fileSize)) throw new Error("The stored export file is incomplete.");
      await db.prepare("UPDATE data_export_jobs SET download_count=download_count+1 WHERE id=? AND created_by=?").run(job.id, adminEmail.toLowerCase());
      res.set("Cache-Control", "private, no-store");
      res.set("Content-Type", contentType);
      res.set("Content-Length", String(file.length));
      res.attachment(fileName);
      return res.send(file);
    }
    const filePath = path.join(privateExportDirectory, path.basename(job.storageKey));
    const stats = await fs.promises.stat(filePath);
    if (!stats.isFile() || stats.size !== Number(job.fileSize)) throw new Error("The stored export file is missing or incomplete.");
    await db.prepare("UPDATE data_export_jobs SET download_count=download_count+1 WHERE id=? AND created_by=?").run(job.id, adminEmail.toLowerCase());
    res.set("Cache-Control", "private, no-store");
    res.set("Content-Type", contentType);
    res.set("Content-Length", String(stats.size));
    res.download(filePath, fileName, (error) => {
      if (error) {
        console.error("Unable to send data export:", error);
        if (!res.headersSent) res.status(500).json({ error: "Unable to download export file." });
      }
    });
  } catch (error) {
    console.error("Unable to prepare data export download:", { jobId: req.params.id, error });
    res.status(500).json({ error: "Unable to prepare export download." });
  }
});
app.get("/api/admin/site-settings", requireAdmin, async (_req, res) => res.json(await readSiteSettings()));
app.put("/api/admin/site-settings", requireAdmin, async (req, res) => {
  const error = validateSiteSettings(req.body);
  if (error) return res.status(400).json({ error });
  await db.prepare("UPDATE website_settings SET settings=? WHERE id=1").run(JSON.stringify(req.body));
  res.json(await readSiteSettings());
});
app.get("/api/admin/reviews", requireAdmin, async (req, res) => {
  const status = req.query.status;
  const itemId = req.query.itemId ? Number(req.query.itemId) : null;
  if (status && !["all", "pending", "approved", "rejected"].includes(status)) return res.status(400).json({ error: "Choose a valid review status." });
  if (req.query.itemId && (!Number.isInteger(itemId) || itemId < 1)) return res.status(400).json({ error: "Choose a valid menu item." });
  const conditions = [];
  const values = [];
  if (status && status !== "all") { conditions.push("r.status=?"); values.push(status); }
  if (itemId) { conditions.push("r.menu_item_id=?"); values.push(itemId); }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  res.json(await db.prepare(`
    SELECT r.id,r.menu_item_id AS menuItemId,COALESCE(m.name,r.menu_item_name) AS itemName,
      r.customer_name AS customerName,r.rating,r.content,r.photo_url AS photoUrl,r.verified,
      r.is_demo=1 AS isDemo,r.status,r.created_at AS createdAt
    FROM customer_reviews r LEFT JOIN menu_items m ON m.id=r.menu_item_id
    ${where} ORDER BY r.created_at DESC,r.id DESC
  `).all(...values));
});
app.get("/api/admin/reviews/summary", requireAdmin, async (_req, res) => {
  const total = await db.prepare(`
    SELECT COUNT(CASE WHEN status='approved' AND is_demo=0 THEN 1 END) AS totalReviews,
      COALESCE(AVG(CASE WHEN status='approved' AND is_demo=0 THEN rating END),0) AS averageRating,
      COUNT(CASE WHEN status='pending' AND is_demo=0 THEN 1 END) AS pendingReviews,
      COUNT(CASE WHEN is_demo=1 THEN 1 END) AS demoReviewCount
    FROM customer_reviews
  `).get();
  const items = await db.prepare(`
    SELECT m.id,m.name,m.available,COALESCE(AVG(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.rating END),0) AS averageRating,
      COUNT(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.id END) AS reviewCount
    FROM menu_items m LEFT JOIN customer_reviews r ON r.menu_item_id=m.id
    GROUP BY m.id ORDER BY reviewCount DESC,m.name
  `).all();
  res.json({ ...total, items });
});
app.patch("/api/admin/reviews/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  if (!Number.isInteger(id) || id < 1 || !["pending", "approved", "rejected"].includes(status)) return res.status(400).json({ error: "Choose a valid review status." });
  const result = await db.prepare("UPDATE customer_reviews SET status=? WHERE id=?").run(status, id);
  if (!result.changes) return res.status(404).json({ error: "Review not found." });
  res.json({ id, status });
});
app.delete("/api/admin/reviews/:id", requireOwner, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Choose a valid review." });
  const result = await db.prepare("DELETE FROM customer_reviews WHERE id=?").run(id);
  if (!result.changes) return res.status(404).json({ error: "Review not found." });
  res.json({ ok: true });
});
app.get("/api/admin/dashboard", requireAdmin, async (_req, res) => {
  const today = dateInDhaka();
  const weekStart = dateInDhaka(new Date(Date.now() - 6 * 86400000));
  const stats = await db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN date(o.created_at,'+6 hours') = ? AND o.status IN ${revenueOrderStatusesSql} THEN o.total END),0) AS confirmedOrderValue,
      COALESCE(SUM(CASE WHEN date(o.created_at,'+6 hours') = ? THEN 1 ELSE 0 END),0) AS orders,
      COALESCE(SUM(CASE WHEN o.status IN ('New Order','Confirmed','Preparing','Ready to Serve') THEN 1 ELSE 0 END),0) AS pending,
      COALESCE((SELECT SUM(amount) FROM expenses WHERE date = ?),0) AS expenses,
      (SELECT COUNT(*) FROM cafe_tables WHERE active = 1) AS activeTables
    FROM orders o
  `).get(today, today, today);
  const sales = await db.prepare(`
    SELECT date(created_at,'+6 hours') AS day, COALESCE(SUM(CASE WHEN status IN ${revenueOrderStatusesSql} THEN total ELSE 0 END),0) AS confirmedOrderValue
    FROM orders WHERE date(created_at,'+6 hours') >= ? AND date(created_at,'+6 hours') <= ? GROUP BY date(created_at,'+6 hours') ORDER BY day
  `).all(weekStart, today);
  const itemAggregation = isVercel
    ? "(SELECT COALESCE(json_agg(json_build_object('name', oi.item_name, 'quantity', oi.quantity)), '[]'::json) FROM order_items oi WHERE oi.order_id = o.id)"
    : "(SELECT json_group_array(json_object('name', oi.item_name, 'quantity', oi.quantity)) FROM order_items oi WHERE oi.order_id = o.id)";
  const recentOrders = (await db.prepare(`
    SELECT o.id, o.table_number AS tableNumber, o.order_type AS orderType,
      o.customer_name AS customerName, o.customer_phone AS customerPhone,
      o.delivery_address AS deliveryAddress, o.delivery_area AS deliveryArea,
      o.delivery_latitude AS deliveryLatitude, o.delivery_longitude AS deliveryLongitude,
      o.instructions, o.subtotal, o.discount, o.coupon_code AS couponCode, o.total, o.status, o.created_at AS createdAt,
      0 AS hasUnreadMessages,
      ${itemAggregation} AS items
    FROM orders o ORDER BY o.created_at DESC LIMIT 20
  `).all()).map((order) => ({
    ...order,
    hasUnreadMessages: Boolean(order.hasUnreadMessages),
    items: Array.isArray(order.items) ? order.items : JSON.parse(order.items || "[]"),
  }));
  const popular = await db.prepare(`
    SELECT oi.item_name AS name, SUM(oi.quantity) AS quantity
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.status IN ${revenueOrderStatusesSql}
    GROUP BY oi.item_name ORDER BY quantity DESC LIMIT 5
  `).all();
  res.json({ ...stats, salesLessExpenses: stats.confirmedOrderValue - stats.expenses, sales, recentOrders, popular, statuses });
});
app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  if (!statuses.includes(req.body?.status)) return res.status(400).json({ error: "Choose a valid order status." });
  let orderExists;
  if (isVercel) {
    orderExists = await db.transaction(async (tx) => {
      const current = await tx.prepare("SELECT status FROM orders WHERE id=?").get(req.params.id);
      if (!current) return false;
      if (current.status !== req.body.status) {
        await tx.prepare("UPDATE orders SET status=? WHERE id=?").run(req.body.status, req.params.id);
        await tx.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,?,?)").run(req.params.id, req.body.status, "admin");
      }
      return true;
    })();
  } else {
    orderExists = db.transaction(() => {
      const current = db.prepare("SELECT status FROM orders WHERE id=?").get(req.params.id);
      if (!current) return false;
      if (current.status !== req.body.status) {
        db.prepare("UPDATE orders SET status=? WHERE id=?").run(req.body.status, req.params.id);
        db.prepare("INSERT INTO order_status_history (order_id,status,changed_by) VALUES (?,?,?)").run(req.params.id, req.body.status, "admin");
      }
      return true;
    })();
  }
  if (!orderExists) return res.status(404).json({ error: "Order not found." });
  res.json({ ok: true });
});
app.get("/api/admin/orders/:id/thread", requireAdmin, async (req, res) => {
  const order = await db.prepare("SELECT id FROM orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const statusHistory = await db.prepare("SELECT status,changed_by AS changedBy,changed_at AS changedAt FROM order_status_history WHERE order_id=? ORDER BY id DESC LIMIT 50").all(req.params.id);
  res.json({ messages: [], messageTopic: orderMessageTopic(req.params.id), statusHistory: statusHistory.reverse() });
});
app.post("/api/admin/orders/:id/messages/read", requireAdmin, async (req, res) => {
  const order = await db.prepare("SELECT id FROM orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  res.json({ ok: true });
});
app.post("/api/admin/orders/:id/messages", requireAdmin, async (req, res) => {
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!content || content.length > 1000) return res.status(400).json({ error: "Write a message up to 1,000 characters." });
  const order = await db.prepare("SELECT id FROM orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const message = { id: randomUUID(), orderId: req.params.id, sender: "admin", content, createdAt: new Date().toISOString() };
  await broadcastMessage(orderMessageTopic(req.params.id), "order-message", message);
  res.status(201).json(message);
});
app.get("/api/admin/message-channels", requireAdmin, async (_req, res) => {
  res.json({
    orderTopic: adminOrderMessageTopic(),
    tableTopic: adminTableMessageTopic(),
  });
});
app.post("/api/admin/table-messages/reply", requireAdmin, async (req, res) => {
  const tableNumber = typeof req.body?.tableNumber === "string" ? req.body.tableNumber : "";
  const conversationId = typeof req.body?.conversationId === "string" ? req.body.conversationId : "";
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!/^\d{2}$/.test(tableNumber) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
    return res.status(400).json({ error: "Choose an active table conversation before replying." });
  }
  if (!content || content.length > 1000) return res.status(400).json({ error: "Write a reply up to 1,000 characters." });
  const table = await db.prepare("SELECT table_number FROM cafe_tables WHERE table_number=? AND active=1").get(tableNumber);
  if (!table) return res.status(400).json({ error: "That table is not available for messaging." });
  const message = { id: randomUUID(), tableNumber, conversationId, sender: "admin", content, createdAt: new Date().toISOString() };
  await broadcastMessage(tableReplyTopic(tableNumber, conversationId), "table-reply", message);
  res.status(201).json(message);
});
app.get("/api/admin/menu", requireAdmin, async (_req, res) => {
  const items = await db.prepare(`SELECT id,name,category,description,price,image,available,featured,
    unit_cost AS unitCost,discount_type AS discountType,discount_value AS discountValue,
    discount_starts_at AS discountStartsAt,discount_ends_at AS discountEndsAt
    FROM menu_items ORDER BY id DESC`).all();
  res.json(items.map((item) => ({ ...item, ...getEffectivePrice(item) })));
});
app.post("/api/admin/menu/categories", requireAdmin, async (req, res) => {
  try {
    res.status(201).json(await createMenuCategory(db, req.body?.name));
  } catch (error) {
    if (error instanceof MenuCategoryError) return res.status(error.status).json({ error: error.message });
    console.error("Unable to create menu category:", error);
    res.status(500).json({ error: "Unable to create category." });
  }
});
app.delete("/api/admin/menu/categories/:id", requireAdmin, async (req, res) => {
  try {
    res.json(await deleteMenuCategory(db, req.params.id));
  } catch (error) {
    if (error instanceof MenuCategoryError) return res.status(error.status).json({ error: error.message });
    console.error("Unable to delete menu category:", error);
    res.status(500).json({ error: "Unable to delete category." });
  }
});
app.post("/api/admin/upload", requireAdmin, imageUpload.single("image"), verifyImageUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose an image to upload." });
  res.status(201).json({ url: await saveUploadedImage(req.file) });
});
app.post("/api/admin/menu", requireAdmin, async (req, res) => {
  const { name, category, description = "", price, unitCost = null, image = "", featured = false, available = true } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.length > 100 || typeof category !== "string" || !money(price) || price > 1000000000 || (unitCost !== null && (!money(unitCost) || unitCost > 1000000000)) || typeof description !== "string" || description.length > 300 || typeof image !== "string" || image.length > 500 || typeof featured !== "boolean" || typeof available !== "boolean") return res.status(400).json({ error: "Please enter a valid menu item." });
  if (!await menuCategoryExists(db, category)) return res.status(400).json({ error: "Choose a valid menu category." });
  let menuDiscount;
  try {
    menuDiscount = normalizeMenuDiscount({ price, discountType: req.body?.discountType ?? null, discountValue: req.body?.discountValue ?? 0, discountStartsAt: req.body?.discountStartsAt ?? null, discountEndsAt: req.body?.discountEndsAt ?? null });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    const result = await db.prepare(`INSERT INTO menu_items
      (name,category,description,price,unit_cost,discount_type,discount_value,discount_starts_at,discount_ends_at,image,featured,available,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(name.trim(), category, description.trim(), price, unitCost, menuDiscount.discountType, menuDiscount.discountValue, menuDiscount.discountStartsAt, menuDiscount.discountEndsAt, image.trim(), Number(Boolean(featured)), Number(Boolean(available)), databaseTimestamp());
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (error) {
    if (/no such column|has no column named|undefined column/i.test(error.message || "")) {
      console.error("Menu item insert failed because the database schema is outdated:", error);
      return res.status(500).json({ error: "The menu database needs an update. Restart the server to apply schema updates, then retry." });
    }
    console.error("Unable to create menu item:", error);
    res.status(500).json({ error: "Unable to save the menu item. Check the API terminal for the database error." });
  }
});
app.patch("/api/admin/menu/:id", requireAdmin, async (req, res) => {
  const { name, category, description = "", price, unitCost = null, image = "", featured = false, available = true } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.length > 100 || typeof category !== "string" || !money(price) || price > 1000000000 || (unitCost !== null && (!money(unitCost) || unitCost > 1000000000)) || typeof description !== "string" || description.length > 300 || typeof image !== "string" || image.length > 500 || typeof featured !== "boolean" || typeof available !== "boolean") return res.status(400).json({ error: "Please enter a valid menu item." });
  if (!await menuCategoryExists(db, category)) return res.status(400).json({ error: "Choose a valid menu category." });
  let menuDiscount;
  try {
    menuDiscount = normalizeMenuDiscount({ price, discountType: req.body?.discountType ?? null, discountValue: req.body?.discountValue ?? 0, discountStartsAt: req.body?.discountStartsAt ?? null, discountEndsAt: req.body?.discountEndsAt ?? null });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  const result = await db.prepare(`UPDATE menu_items SET name=?,category=?,description=?,price=?,unit_cost=?,
    discount_type=?,discount_value=?,discount_starts_at=?,discount_ends_at=?,image=?,featured=?,available=? WHERE id=?`)
    .run(name.trim(), category, description.trim(), price, unitCost, menuDiscount.discountType, menuDiscount.discountValue, menuDiscount.discountStartsAt, menuDiscount.discountEndsAt, image.trim(), Number(Boolean(featured)), Number(Boolean(available)), req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Menu item not found." });
  res.json({ ok: true });
});
app.delete("/api/admin/menu/:id", requireOwner, async (req, res) => {
  const result = await db.prepare("DELETE FROM menu_items WHERE id=?").run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Menu item not found." });
  res.json({ ok: true });
});
app.get("/api/admin/coupons", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT code,discount_percent AS discountPercent,active,expires_at AS expiresAt FROM coupons ORDER BY code").all()));
app.post("/api/admin/coupons", requireAdmin, async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code.trim().toUpperCase() : "";
  const { discountPercent, active = true, expiresAt = null } = req.body || {};
  if (!/^[A-Z0-9_-]{3,30}$/.test(code) || !Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 90 || typeof active !== "boolean" || (expiresAt !== null && !validDate(expiresAt))) return res.status(400).json({ error: "Please enter valid coupon details." });
  try {
    await db.prepare("INSERT INTO coupons (code,discount_percent,active,expires_at,created_at) VALUES (?,?,?,?,?)").run(code, discountPercent, Number(active), expiresAt, databaseTimestamp());
    res.status(201).json({ code });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_PRIMARYKEY", "23505"].includes(error.code)) return res.status(409).json({ error: "That coupon code already exists." });
    throw error;
  }
});
app.patch("/api/admin/coupons/:code", requireAdmin, async (req, res) => {
  const code = req.params.code.toUpperCase();
  const { discountPercent, active, expiresAt = null } = req.body || {};
  if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 90 || typeof active !== "boolean" || (expiresAt !== null && !validDate(expiresAt))) return res.status(400).json({ error: "Please enter valid coupon details." });
  const result = await db.prepare("UPDATE coupons SET discount_percent=?,active=?,expires_at=? WHERE code=?").run(discountPercent, Number(active), expiresAt, code);
  if (!result.changes) return res.status(404).json({ error: "Coupon not found." });
  res.json({ ok: true });
});
app.delete("/api/admin/coupons/:code", requireOwner, async (req, res) => {
  if (req.params.code.toUpperCase() === "ROYAL10") return res.status(400).json({ error: "The starter offer cannot be deleted; you can pause it instead." });
  const result = await db.prepare("DELETE FROM coupons WHERE code=?").run(req.params.code.toUpperCase());
  if (!result.changes) return res.status(404).json({ error: "Coupon not found." });
  res.json({ ok: true });
});
app.get("/api/admin/tables", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT id,table_number,active FROM cafe_tables ORDER BY table_number").all()));
app.post("/api/admin/tables", requireAdmin, async (req, res) => {
  const tableNumber = String(req.body?.tableNumber || "");
  if (!/^\d{2}$/.test(tableNumber) || Number(tableNumber) < 1 || Number(tableNumber) > 99) return res.status(400).json({ error: "Table numbers must be between 01 and 99." });
  try {
    const result = await db.prepare("INSERT INTO cafe_tables (table_number,created_at) VALUES (?,?)").run(tableNumber, databaseTimestamp());
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "That table number already exists." });
    if (/no such column|has no column named|undefined column/i.test(error.message || "")) {
      console.error("Table insert failed because the database schema is outdated:", error);
      return res.status(500).json({ error: "The table database needs an update. Restart the server to apply schema updates, then retry." });
    }
    console.error("Unable to create table:", error);
    res.status(500).json({ error: "Unable to add the table. Check the API terminal for the database error." });
  }
});
app.patch("/api/admin/tables/:id", requireAdmin, async (req, res) => {
  const { active, tableNumber } = req.body || {};
  if (typeof active === "boolean" && tableNumber === undefined) {
    const result = await db.prepare("UPDATE cafe_tables SET active=? WHERE id=?").run(Number(active), req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Table not found." });
    return res.json({ ok: true });
  }
  if (typeof tableNumber !== "string" || !/^\d{2}$/.test(tableNumber) || Number(tableNumber) < 1 || Number(tableNumber) > 99) return res.status(400).json({ error: "Use a table number between 01 and 99." });
  try {
    const result = await db.prepare("UPDATE cafe_tables SET table_number=? WHERE id=?").run(tableNumber, req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Table not found." });
    res.json({ ok: true });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "That table number already exists." });
    throw error;
  }
});
app.get("/api/admin/expenses", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT id,title,amount,category,date,description,recorded_by AS recordedBy FROM expenses ORDER BY date DESC,id DESC").all()));
app.get("/api/admin/finance", requireAdmin, async (req, res) => {
  const today = dateInDhaka();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) return res.status(400).json({ error: "Choose a valid finance date range." });
  const dayCount = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000) + 1;
  if (dayCount > 366) return res.status(400).json({ error: "Finance date ranges cannot exceed 366 days." });
  const previousEndDate = new Date(Date.parse(`${startDate}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const previousStartDate = new Date(Date.parse(`${previousEndDate}T00:00:00Z`) - (dayCount - 1) * 86400000).toISOString().slice(0, 10);
  const tracking = await db.prepare("SELECT value FROM finance_metadata WHERE metadata_key='tracking_started_at'").get();
  const trackingStartedAt = tracking.value;
  const trackingStartDate = dateInDhaka(new Date(trackingStartedAt));

  const summarize = async (from, to) => {
    const refundCoverage = from > trackingStartDate;
    const [sales, expenses, costs, refunds, paymentMethods, salesTrend, expenseTrend, costTrend, refundTrend,
      categoryRevenue, topItems, statusBreakdown, orderTypes, peakHours, couponUsage, tableSales, reviewRatings] = await Promise.all([
      db.prepare(`
        SELECT COALESCE(SUM(subtotal),0) AS grossSales, COALESCE(SUM(discount),0) AS discounts, COUNT(*) AS totalOrders
        FROM orders
        WHERE status='Completed' AND date(created_at,'+6 hours') BETWEEN ? AND ?
      `).get(from, to),
      db.prepare(`
        SELECT COALESCE(SUM(amount),0) AS expenses,
          COALESCE(SUM(CASE WHEN category!='Ingredients' THEN amount ELSE 0 END),0) AS operatingExpenses
        FROM expenses WHERE date BETWEEN ? AND ?
      `).get(from, to),
      db.prepare(`
        SELECT COALESCE(SUM(oi.unit_cost * oi.quantity),0) AS cogs,
          COUNT(CASE WHEN oi.unit_cost IS NULL THEN 1 END) AS missingCostItems
        FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.status='Completed' AND date(o.created_at,'+6 hours') BETWEEN ? AND ?
      `).get(from, to),
      db.prepare(`
        SELECT COALESCE(SUM(t.amount),0) AS refunds
        FROM payment_transactions t JOIN orders o ON o.id=t.order_id
        WHERE t.transaction_type='refund' AND o.status='Completed' AND date(t.created_at,'+6 hours') BETWEEN ? AND ?
      `).get(from, to),
      db.prepare(`
        SELECT t.payment_method AS method,
          SUM(CASE WHEN t.transaction_type='payment' THEN t.amount WHEN t.transaction_type='refund' THEN -t.amount ELSE 0 END) AS amount
        FROM payment_transactions t
        WHERE t.transaction_type IN ('payment','refund') AND date(t.created_at,'+6 hours') BETWEEN ? AND ?
          AND (t.transaction_type!='payment' OR NOT EXISTS (
            SELECT 1 FROM payment_transactions v WHERE v.transaction_type='void' AND v.reference_transaction_id=t.id
          ))
        GROUP BY t.payment_method ORDER BY amount DESC
      `).all(from, to),
      db.prepare(`
        SELECT date(created_at,'+6 hours') AS day, SUM(subtotal) AS grossSales,
          SUM(discount) AS discounts, COUNT(*) AS totalOrders
        FROM orders WHERE status='Completed' AND date(created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY date(created_at,'+6 hours') ORDER BY day
      `).all(from, to),
      db.prepare(`
        SELECT date AS day, SUM(amount) AS expenses,
          SUM(CASE WHEN category!='Ingredients' THEN amount ELSE 0 END) AS operatingExpenses
        FROM expenses
        WHERE date BETWEEN ? AND ? GROUP BY date ORDER BY date
      `).all(from, to),
      db.prepare(`
        SELECT date(o.created_at,'+6 hours') AS day, COALESCE(SUM(oi.unit_cost * oi.quantity),0) AS cogs,
          COUNT(CASE WHEN oi.unit_cost IS NULL THEN 1 END) AS missingCostItems
        FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.status='Completed' AND date(o.created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY date(o.created_at,'+6 hours') ORDER BY day
      `).all(from, to),
      db.prepare(`
        SELECT date(t.created_at,'+6 hours') AS day, SUM(t.amount) AS refunds
        FROM payment_transactions t JOIN orders o ON o.id=t.order_id
        WHERE t.transaction_type='refund' AND o.status='Completed' AND date(t.created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY date(t.created_at,'+6 hours') ORDER BY day
      `).all(from, to),
      db.prepare(`
        SELECT COALESCE(m.category,'Uncategorized') AS category, SUM(oi.unit_price * oi.quantity) AS amount
        FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN menu_items m ON m.id=oi.item_id
        WHERE o.status='Completed' AND date(o.created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY COALESCE(m.category,'Uncategorized') ORDER BY amount DESC
      `).all(from, to),
      db.prepare(`
        SELECT oi.item_name AS name, SUM(oi.quantity) AS quantity, SUM(oi.unit_price * oi.quantity) AS amount
        FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.status='Completed' AND date(o.created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY oi.item_name ORDER BY quantity DESC,amount DESC LIMIT 10
      `).all(from, to),
      db.prepare(`
        SELECT status,COUNT(*) AS count FROM orders
        WHERE date(created_at,'+6 hours') BETWEEN ? AND ? GROUP BY status ORDER BY count DESC
      `).all(from, to),
      db.prepare(`
        SELECT order_type AS orderType,COUNT(*) AS count FROM orders
        WHERE date(created_at,'+6 hours') BETWEEN ? AND ? GROUP BY order_type ORDER BY count DESC
      `).all(from, to),
      db.prepare(`
        SELECT (CAST(SUBSTR(created_at,12,2) AS INTEGER) + 6) % 24 AS hour,COUNT(*) AS count
        FROM orders WHERE date(created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY (CAST(SUBSTR(created_at,12,2) AS INTEGER) + 6) % 24 ORDER BY hour
      `).all(from, to),
      db.prepare(`
        SELECT coupon_code AS code,COUNT(*) AS count,SUM(discount) AS discount FROM orders
        WHERE status='Completed' AND coupon_code!='' AND date(created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY coupon_code ORDER BY count DESC
      `).all(from, to),
      db.prepare(`
        SELECT table_number AS tableNumber,SUM(total) AS amount,COUNT(*) AS count FROM orders
        WHERE status='Completed' AND date(created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY table_number ORDER BY amount DESC
      `).all(from, to),
      db.prepare(`
        SELECT rating,COUNT(*) AS count FROM customer_reviews
        WHERE is_demo=0 AND status='approved' AND date(created_at,'+6 hours') BETWEEN ? AND ?
        GROUP BY rating ORDER BY rating
      `).all(from, to),
    ]);
    const refundAmount = refundCoverage ? refunds.refunds : null;
    const netRevenue = refundAmount === null ? null : sales.grossSales - sales.discounts - refundAmount;
    const cogs = costs.missingCostItems ? null : costs.cogs;
    const grossProfit = netRevenue === null || cogs === null ? null : netRevenue - cogs;
    const netProfit = grossProfit === null ? null : grossProfit - expenses.operatingExpenses;
    const averageOrderValue = netRevenue === null || !sales.totalOrders ? null : netRevenue / sales.totalOrders;
    const profitMargin = netProfit === null || !netRevenue ? null : (netProfit / netRevenue) * 100;
    const dayKey = (value) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
    const dailySales = new Map(salesTrend.map((point) => [dayKey(point.day), point]));
    const dailyExpenses = new Map(expenseTrend.map((point) => [dayKey(point.day), point.expenses]));
    const dailyOperatingExpenses = new Map(expenseTrend.map((point) => [dayKey(point.day), point.operatingExpenses]));
    const dailyCosts = new Map(costTrend.map((point) => [dayKey(point.day), point]));
    const dailyRefunds = new Map(refundTrend.map((point) => [dayKey(point.day), point.refunds]));
    const trend = [];
    for (let timestamp = Date.parse(`${from}T00:00:00Z`); timestamp <= Date.parse(`${to}T00:00:00Z`); timestamp += 86400000) {
      const day = new Date(timestamp).toISOString().slice(0, 10);
      const salesPoint = dailySales.get(day);
      const costPoint = dailyCosts.get(day);
      const grossSales = salesPoint?.grossSales || 0;
      const discounts = salesPoint?.discounts || 0;
      const refundsForDay = refundCoverage ? dailyRefunds.get(day) || 0 : null;
      const cogsForDay = costPoint?.missingCostItems ? null : costPoint?.cogs || 0;
      const netRevenueForDay = refundsForDay === null ? null : grossSales - discounts - refundsForDay;
      const grossProfitForDay = netRevenueForDay === null || cogsForDay === null ? null : netRevenueForDay - cogsForDay;
      const netProfitForDay = grossProfitForDay === null ? null : grossProfitForDay - (dailyOperatingExpenses.get(day) || 0);
      trend.push({
        day,
        grossSales,
        netRevenue: netRevenueForDay,
        expenses: dailyExpenses.get(day) || 0,
        operatingExpenses: dailyOperatingExpenses.get(day) || 0,
        cogs: cogsForDay,
        grossProfit: grossProfitForDay,
        netProfit: netProfitForDay,
        profitMargin: netProfitForDay === null || !netRevenueForDay ? null : (netProfitForDay / netRevenueForDay) * 100,
      });
    }
    return {
      summary: {
        grossSales: sales.grossSales,
        discounts: sales.discounts,
        refunds: refundAmount,
        netRevenue,
        cogs,
        expenses: expenses.expenses,
        operatingExpenses: expenses.operatingExpenses,
        grossProfit,
        netProfit,
        totalOrders: sales.totalOrders,
        averageOrderValue,
        profitMargin,
      },
      trend,
      paymentMethods: refundCoverage ? paymentMethods : null,
      categoryRevenue,
      topItems,
      statusBreakdown,
      orderTypes,
      peakHours,
      couponUsage,
      tableSales,
      reviewRatings,
      missingCostItems: costs.missingCostItems,
    };
  };
  const [current, previous] = await Promise.all([
    summarize(startDate, endDate),
    summarize(previousStartDate, previousEndDate),
  ]);
  res.json({
    startDate,
    endDate,
    previousStartDate,
    previousEndDate,
    trackingStartedAt,
    current: current.summary,
    previous: previous.summary,
    trend: current.trend,
    previousTrend: previous.trend,
    paymentMethods: current.paymentMethods,
    categoryRevenue: current.categoryRevenue,
    topItems: current.topItems,
    statusBreakdown: current.statusBreakdown,
    orderTypes: current.orderTypes,
    peakHours: current.peakHours,
    couponUsage: current.couponUsage,
    tableSales: current.tableSales,
    reviewRatings: current.reviewRatings,
    costCoverage: { complete: current.missingCostItems === 0, missingItems: current.missingCostItems },
  });
});
app.get("/api/admin/finance/orders", requireAdmin, async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 80) : "";
  const searchLike = `%${search}%`;
  const orders = await db.prepare(`
    SELECT o.id, o.table_number AS tableNumber, o.order_type AS orderType, o.created_at AS createdAt, o.total, o.status,
      o.subtotal, o.discount, o.coupon_code AS couponCode, o.customer_name AS customerName, o.customer_phone AS customerPhone,
      COALESCE((
        SELECT SUM(CASE WHEN t.transaction_type='payment' THEN t.amount WHEN t.transaction_type='refund' THEN -t.amount ELSE 0 END)
        FROM payment_transactions t
        WHERE t.order_id=o.id
          AND (t.transaction_type!='payment' OR NOT EXISTS (
            SELECT 1 FROM payment_transactions v WHERE v.transaction_type='void' AND v.reference_transaction_id=t.id
          ))
      ),0) AS paidBalance
    FROM orders o
    WHERE (?='' OR o.id LIKE ? OR o.table_number LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ?)
    ORDER BY o.created_at DESC LIMIT 50
  `).all(search, searchLike, searchLike, searchLike, searchLike);
  res.json(orders);
});
app.get("/api/admin/finance/bill-settings", requireAdmin, async (_req, res) => {
  const [stored, site] = await Promise.all([
    db.prepare("SELECT settings FROM bill_settings WHERE id=1").get(),
    db.prepare("SELECT settings FROM website_settings WHERE id=1").get(),
  ]);
  const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
  res.json(normalizeBillSettings(JSON.parse(stored?.settings || JSON.stringify(fallback)), fallback));
});
app.put("/api/admin/finance/bill-settings", requireAdmin, async (req, res) => {
  const site = await db.prepare("SELECT settings FROM website_settings WHERE id=1").get();
  const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
  const settings = normalizeBillSettings(req.body, fallback);
  await db.prepare("UPDATE bill_settings SET settings=?,updated_at=? WHERE id=1")
    .run(JSON.stringify(settings), databaseTimestamp());
  res.json(settings);
});
const loadBillOrder = async (orderId) => {
  if (!/^SC-[A-F0-9]{32}$/.test(orderId)) return null;
  const order = await db.prepare(`
    SELECT id,table_number AS tableNumber,order_type AS orderType,customer_name AS customerName,
      customer_phone AS customerPhone,created_at AS createdAt,subtotal,discount,coupon_code AS couponCode,total,status
    FROM orders WHERE id=?
  `).get(orderId);
  if (!order) return null;
  const [items, transactions] = await Promise.all([
    db.prepare(`SELECT item_name AS name,quantity,unit_price AS unitPrice,
      original_price AS originalPrice,charged_price AS chargedPrice,discount_label AS discountLabel
      FROM order_items WHERE order_id=? ORDER BY id`).all(orderId),
    db.prepare(`
      SELECT id,transaction_type AS transactionType,payment_method AS paymentMethod,amount,
        reference_transaction_id AS referenceTransactionId
      FROM payment_transactions WHERE order_id=? ORDER BY created_at,id
    `).all(orderId),
  ]);
  const voidedPayments = new Set(transactions.filter((entry) => entry.transactionType === "void").map((entry) => entry.referenceTransactionId));
  const payments = transactions.filter((entry) => entry.transactionType === "payment" && !voidedPayments.has(entry.id));
  const refunds = transactions.filter((entry) => entry.transactionType === "refund");
  const paidBalance = payments.reduce((sum, entry) => sum + Number(entry.amount), 0)
    - refunds.reduce((sum, entry) => sum + Number(entry.amount), 0);
  return {
    ...order,
    subtotal: Number(order.subtotal),
    discount: Number(order.discount),
    total: Number(order.total),
    items: items.map((item) => ({ ...item, quantity: Number(item.quantity), unitPrice: Number(item.chargedPrice ?? item.unitPrice) })),
    paidBalance,
    paymentMethods: [...new Set([...payments, ...refunds].map((entry) => entry.paymentMethod).filter(Boolean))],
  };
};
const normalizePricedBillItems = async (input, options) => {
  const normalized = normalizeBillItems(input, options);
  const items = [];
  for (const line of normalized.items) {
    if (line.menuItemId === null) {
      items.push({ ...line, originalPrice: line.unitPrice, chargedPrice: line.unitPrice, discountLabel: "" });
      continue;
    }
    const menuItem = await db.prepare(`SELECT id,name,price,discount_type AS discountType,
      discount_value AS discountValue,discount_starts_at AS discountStartsAt,discount_ends_at AS discountEndsAt
      FROM menu_items WHERE id=? AND available=1`).get(line.menuItemId);
    if (!menuItem) {
      const error = new Error("A selected menu item is no longer available. Refresh the menu and try again.");
      error.status = 400;
      throw error;
    }
    const effective = getEffectivePrice(menuItem);
    items.push({
      ...line,
      name: menuItem.name,
      originalPrice: menuItem.price,
      unitPrice: effective.finalPrice,
      chargedPrice: effective.finalPrice,
      discountLabel: effective.discountLabel,
    });
  }
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  if (!Number.isSafeInteger(subtotal) || subtotal > 1000000000) {
    const error = new Error("Bill item total is too large.");
    error.status = 400;
    throw error;
  }
  return { items, subtotal };
};
const createBillSnapshot = async (body) => {
  if (!["order", "manual"].includes(body.mode)) {
    const error = new Error("Choose an order or a manual bill.");
    error.status = 400;
    throw error;
  }
  const [stored, site] = await Promise.all([
    db.prepare("SELECT settings FROM bill_settings WHERE id=1").get(),
    db.prepare("SELECT settings FROM website_settings WHERE id=1").get(),
  ]);
  const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
  const settings = normalizeBillSettings(JSON.parse(stored?.settings || JSON.stringify(fallback)), fallback);
  let order;
  let billNumber;
  let mode = body.mode;
  if (mode === "order") {
    if (typeof body.orderId !== "string" || !/^SC-[A-F0-9]{32}$/.test(body.orderId)) {
      const error = new Error("Choose a valid order.");
      error.status = 400;
      throw error;
    }
    order = await loadBillOrder(body.orderId);
    if (!order) {
      const error = new Error("Order not found.");
      error.status = 404;
      throw error;
    }
    const additions = await normalizePricedBillItems(body.items, { allowEmpty: true });
    order.items = [...order.items, ...additions.items];
    order.subtotal += additions.subtotal;
    if (order.subtotal > 1000000000) {
      const error = new Error("Bill item total is too large.");
      error.status = 400;
      throw error;
    }
    billNumber = `${settings.billNumberPrefix}${String(order.id).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}`;
  } else {
    const normalized = await normalizePricedBillItems(body.items);
    if (typeof body.draftToken !== "string" || !/^[A-F0-9]{8}$/.test(body.draftToken)) {
      const error = new Error("Start a new manual bill and try again.");
      error.status = 400;
      throw error;
    }
    const customerName = body.customerName ?? "";
    const customerPhone = body.customerPhone ?? "";
    const tableNumber = body.tableNumber ?? "";
    const paymentMethod = body.paymentMethod ?? "cash";
    if (typeof customerName !== "string" || customerName.trim().length > 120
      || typeof customerPhone !== "string" || customerPhone.trim().length > 40
      || typeof tableNumber !== "string" || tableNumber.trim().length > 20
      || !["cash", "card", "mobile_wallet", "bank_transfer", "other"].includes(paymentMethod)
      || typeof body.isPaid !== "boolean") {
      const error = new Error("Check the manual bill customer and payment details.");
      error.status = 400;
      throw error;
    }
    order = {
      id: `MANUAL-${body.draftToken}`,
      orderType: "manual",
      tableNumber: tableNumber.trim(),
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      createdAt: typeof body.createdAt === "string" && Number.isFinite(Date.parse(body.createdAt))
        ? body.createdAt : new Date().toISOString(),
      subtotal: normalized.subtotal,
      discount: 0,
      couponCode: "",
      total: normalized.subtotal,
      status: body.isPaid ? "Completed" : "Unpaid",
      items: normalized.items,
      paidBalance: 0,
      paymentMethods: [paymentMethod],
    };
    billNumber = `${settings.billNumberPrefix}${body.draftToken}`;
  }
  const overrides = normalizeBillOverrides({
    discount: body.discount,
    customerName: body.customerName ?? order.customerName,
    note: body.note ?? "",
  }, order.subtotal);
  if (mode === "manual" && overrides.discount === undefined) overrides.discount = 0;
  const totals = calculateBillTotals(order, settings, overrides);
  if (mode === "manual" && body.isPaid) order.paidBalance = totals.total;
  return {
    mode,
    orderId: mode === "order" ? order.id : null,
    order,
    settings,
    overrides,
    billNumber,
    includeQr: body.includeQr === true,
    total: totals.total,
    paymentStatus: order.paidBalance >= totals.total ? "paid" : order.paidBalance > 0 ? "partially_paid" : "unpaid",
    createdAt: order.createdAt,
  };
};
app.get("/api/admin/finance/bill-records", requireAdmin, async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
  const pattern = `%${search}%`;
  const rows = await db.prepare(`
    SELECT id,bill_number AS billNumber,mode,order_id AS orderId,customer_name AS customerName,
      table_number AS tableNumber,total,payment_status AS paymentStatus,created_at AS createdAt,updated_at AS updatedAt
    FROM bill_records
    WHERE ?='' OR bill_number LIKE ? OR customer_name LIKE ? OR table_number LIKE ? OR order_id LIKE ?
    ORDER BY updated_at DESC,id DESC LIMIT ?
  `).all(search, pattern, pattern, pattern, pattern, limit);
  res.json(rows);
});
const sendPdfAttachment = (res, buffer, filename) => {
  const safeFilename = `${String(filename).replace(/[^A-Za-z0-9._-]/g, "_").replace(/\.pdf$/i, "")}.pdf`;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", String(buffer.length));
  res.attachment(safeFilename);
  return res.send(buffer);
};
app.get("/api/admin/finance/bill-records/:id.pdf", requireAdmin, async (req, res, next) => {
  try {
    const record = await db.prepare("SELECT bill_data AS billData FROM bill_records WHERE id=?").get(req.params.id);
    if (!record) return res.status(404).json({ error: "Saved bill not found." });
    const snapshot = JSON.parse(record.billData);
    const { buffer } = await createBillPdf(snapshot.order, snapshot.settings, snapshot.overrides, {
      includeQr: snapshot.includeQr,
      billNumber: snapshot.billNumber,
    });
    sendPdfAttachment(res, buffer, snapshot.billNumber);
  } catch (error) {
    next(error);
  }
});
app.get("/api/admin/finance/bill-records/:id", requireAdmin, async (req, res) => {
  const record = await db.prepare("SELECT bill_data AS billData FROM bill_records WHERE id=?").get(req.params.id);
  if (!record) return res.status(404).json({ error: "Saved bill not found." });
  res.json(JSON.parse(record.billData));
});
app.post("/api/admin/finance/bill-records", requireAdmin, async (req, res, next) => {
  try {
    const snapshot = await createBillSnapshot(req.body || {});
    const record = await issueManualBillOrder(db, snapshot, databaseTimestamp(), adminEmail, isVercel);
    res.status(201).json(record);
  } catch (error) {
    next(error);
  }
});
app.get("/api/admin/finance/orders/:id/bill", requireAdmin, async (req, res) => {
  const order = await loadBillOrder(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const [stored, site] = await Promise.all([
    db.prepare("SELECT settings FROM bill_settings WHERE id=1").get(),
    db.prepare("SELECT settings FROM website_settings WHERE id=1").get(),
  ]);
  const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
  const settings = normalizeBillSettings(JSON.parse(stored?.settings || JSON.stringify(fallback)), fallback);
  const totals = calculateBillTotals(order, settings);
  res.json({
    order,
    settings,
    billNumber: `${settings.billNumberPrefix}${String(order.id).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}`,
    totals,
    paymentStatus: order.paidBalance >= totals.total ? "Paid" : order.paidBalance > 0 ? "Partially paid" : "Unpaid",
  });
});
app.get("/api/admin/finance/orders/:id/bill.pdf", requireAdmin, async (req, res, next) => {
  try {
    const order = await loadBillOrder(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found." });
    const [stored, site] = await Promise.all([
      db.prepare("SELECT settings FROM bill_settings WHERE id=1").get(),
      db.prepare("SELECT settings FROM website_settings WHERE id=1").get(),
    ]);
    const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
    const settings = normalizeBillSettings(JSON.parse(stored?.settings || JSON.stringify(fallback)), fallback);
    const overrides = normalizeBillOverrides({
      ...(req.query.discount === undefined ? {} : { discount: req.query.discount }),
      ...(req.query.customerName === undefined ? {} : { customerName: req.query.customerName }),
      ...(req.query.note === undefined ? {} : { note: req.query.note }),
    }, order.subtotal);
    const includeQr = req.query.includeQr === "true";
    const billNumber = `${settings.billNumberPrefix}${String(order.id).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}`;
    const totals = calculateBillTotals(order, settings, overrides);
    const snapshot = {
      mode: "order",
      orderId: order.id,
      order,
      settings,
      overrides,
      billNumber,
      includeQr,
      total: totals.total,
      paymentStatus: order.paidBalance >= totals.total ? "paid" : order.paidBalance > 0 ? "partially_paid" : "unpaid",
      createdAt: order.createdAt,
    };
    const { buffer } = await createBillPdf(order, settings, overrides, { includeQr, billNumber });
    await saveBillRecord(db, snapshot, databaseTimestamp());
    sendPdfAttachment(res, buffer, billNumber);
  } catch (error) {
    next(error);
  }
});
app.post("/api/admin/finance/bill-preview.pdf", requireAdmin, async (req, res, next) => {
  try {
    const snapshot = await createBillSnapshot(req.body || {});
    const record = await issueManualBillOrder(db, snapshot, databaseTimestamp(), adminEmail, isVercel);
    if (snapshot.mode === "manual" && record.orderId) {
      snapshot.orderId = record.orderId;
      snapshot.order.id = record.orderId;
      snapshot.order.createdAt = record.createdAt;
    }
    const { buffer } = await createBillPdf(snapshot.order, snapshot.settings, snapshot.overrides, {
      includeQr: snapshot.includeQr,
      billNumber: snapshot.billNumber,
    });
    if (snapshot.mode === "manual" && record.orderId) {
      res.setHeader("X-Order-Id", record.orderId);
      res.setHeader("X-Order-Created-At", record.createdAt);
    }
    sendPdfAttachment(res, buffer, snapshot.billNumber);
  } catch (error) {
    next(error);
  }
});
app.post("/api/admin/finance/bill-payments", requireAdmin, async (req, res) => {
  const { orderId, items, discount, paymentMethod, paymentStatus, idempotencyKey } = req.body || {};
  const paymentMethods = ["cash", "card", "mobile_wallet", "bank_transfer", "other"];
  if (typeof orderId !== "string" || !/^SC-[A-F0-9]{32}$/.test(orderId)
    || !paymentMethods.includes(paymentMethod)
    || paymentStatus !== "paid"
    || typeof idempotencyKey !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return res.status(400).json({ error: "Choose an order and valid payment details." });
  }
  const order = await loadBillOrder(orderId);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const additions = await normalizePricedBillItems(items, { allowEmpty: true });
  order.subtotal += additions.subtotal;
  if (order.subtotal > 1000000000) return res.status(400).json({ error: "Bill item total is too large." });
  const overrides = normalizeBillOverrides({ discount }, order.subtotal);
  const [stored, site] = await Promise.all([
    db.prepare("SELECT settings FROM bill_settings WHERE id=1").get(),
    db.prepare("SELECT settings FROM website_settings WHERE id=1").get(),
  ]);
  const fallback = defaultBillSettings(JSON.parse(site?.settings || "{}"));
  const settings = normalizeBillSettings(JSON.parse(stored?.settings || JSON.stringify(fallback)), fallback);
  const billTotal = calculateBillTotals(order, settings, overrides).total;
  const reference = `Bill ${settings.billNumberPrefix}${String(orderId).replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase()}`;
  const selectBalance = `
    SELECT COALESCE(SUM(CASE WHEN t.transaction_type='payment' THEN t.amount WHEN t.transaction_type='refund' THEN -t.amount ELSE 0 END),0) AS balance
    FROM payment_transactions t
    WHERE t.order_id=? AND (t.transaction_type!='payment' OR NOT EXISTS (
      SELECT 1 FROM payment_transactions v WHERE v.transaction_type='void' AND v.reference_transaction_id=t.id
    ))
  `;
  const selectExisting = "SELECT id,order_id AS orderId,transaction_type AS transactionType,payment_method AS paymentMethod,amount,reference FROM payment_transactions WHERE idempotency_key=?";
  const selectOrder = `SELECT id,status FROM orders WHERE id=?${isVercel ? " FOR UPDATE" : ""}`;
  const paymentOutcome = (existing, currentOrder, balance) => {
    if (existing) {
      if (existing.orderId !== orderId || existing.transactionType !== "payment" || existing.paymentMethod !== paymentMethod || existing.reference !== reference) {
        return { status: 409, error: "This payment request key was already used for different details." };
      }
      return { status: 200, transaction: existing, paidBalance: balance };
    }
    const amount = calculateBillPaymentAmount(billTotal, balance);
    if (amount === 0) return { status: 200, recorded: false, amount: 0, paidBalance: balance };
    if (!currentOrder) return { status: 404, error: "Order not found." };
    if (currentOrder.status === "Cancelled") return { status: 409, error: "Cancelled orders cannot receive payments." };
    if (amount < 1 || amount > 1000000000) return { status: 400, error: "Bill balance is outside the supported payment range." };
    return {
      status: 201,
      transaction: {
        id: randomUUID(),
        orderId,
        paymentMethod,
        amount,
        reference,
        idempotencyKey,
        recordedBy: adminEmail,
      },
      paidBalance: balance + amount,
    };
  };
  const insertPayment = (tx, transaction) => tx.prepare(`
    INSERT INTO payment_transactions
      (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,reference_transaction_id,recorded_by)
    VALUES (?,?,'payment',?,?,?, ?,NULL,?)
  `).run(
    transaction.id, transaction.orderId, transaction.paymentMethod,
    transaction.amount, transaction.reference, transaction.idempotencyKey, transaction.recordedBy,
  );
  let result;
  try {
    if (isVercel) {
      result = await db.transaction(async (tx) => {
        const existing = await tx.prepare(selectExisting).get(idempotencyKey);
        const currentOrder = await tx.prepare(selectOrder).get(orderId);
        if (!currentOrder) return { status: 404, error: "Order not found." };
        const balance = await tx.prepare(selectBalance).get(orderId);
        const outcome = paymentOutcome(existing, currentOrder, Number(balance.balance));
        if (outcome.status !== 201) return outcome;
        await insertPayment(tx, outcome.transaction);
        return outcome;
      })();
    } else {
      result = db.transaction(() => {
        const existing = db.prepare(selectExisting).get(idempotencyKey);
        const currentOrder = db.prepare(selectOrder).get(orderId);
        if (!currentOrder) return { status: 404, error: "Order not found." };
        const balance = db.prepare(selectBalance).get(orderId);
        const outcome = paymentOutcome(existing, currentOrder, Number(balance.balance));
        if (outcome.status !== 201) return outcome;
        insertPayment(db, outcome.transaction);
        return outcome;
      })();
    }
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "This bill payment has already been recorded." });
    throw error;
  }
  if (result.status >= 400) return res.status(result.status).json({ error: result.error });
  res.status(result.status).json({
    recorded: result.status === 201,
    amount: result.status === 201 ? Number(result.transaction.amount) : 0,
    paidBalance: Number(result.paidBalance),
  });
});
app.get("/api/admin/finance/transactions", requireAdmin, async (req, res) => {
  const orderId = typeof req.query.orderId === "string" ? req.query.orderId.trim() : "";
  if (!/^SC-[A-F0-9]{32}$/.test(orderId)) return res.status(400).json({ error: "Choose a valid order." });
  const order = await db.prepare("SELECT id FROM orders WHERE id=?").get(orderId);
  if (!order) return res.status(404).json({ error: "Order not found." });
  const transactions = await db.prepare(`
    SELECT id,order_id AS orderId,transaction_type AS transactionType,payment_method AS paymentMethod,
      amount,reference,reference_transaction_id AS referenceTransactionId,recorded_by AS recordedBy,created_at AS createdAt
    FROM payment_transactions WHERE order_id=? ORDER BY created_at DESC,id DESC
  `).all(orderId);
  res.json(transactions);
});
app.post("/api/admin/finance/transactions", requireAdmin, async (req, res) => {
  const {
    orderId,
    transactionType,
    paymentMethod = "",
    amount,
    reference = "",
    idempotencyKey,
    referenceTransactionId = null,
  } = req.body || {};
  const transactionTypes = ["payment", "refund", "void"];
  const paymentMethods = ["cash", "card", "mobile_wallet", "bank_transfer", "other"];
  if (typeof orderId !== "string" || !/^SC-[A-F0-9]{32}$/.test(orderId)
    || !transactionTypes.includes(transactionType)
    || !money(amount) || amount < 1 || amount > 1000000000
    || typeof reference !== "string" || reference.length > 120
    || typeof idempotencyKey !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)
    || (transactionType === "payment"
      ? (!paymentMethods.includes(paymentMethod) || referenceTransactionId !== null)
      : transactionType === "refund"
        ? (!paymentMethods.includes(paymentMethod) || typeof referenceTransactionId !== "string")
        : (typeof referenceTransactionId !== "string" || paymentMethod !== ""))) {
    return res.status(400).json({ error: "Enter valid payment or refund details." });
  }
  const selectByIdempotencyKey = "SELECT id,order_id AS orderId,transaction_type AS transactionType,payment_method AS paymentMethod,amount,reference,reference_transaction_id AS referenceTransactionId,recorded_by AS recordedBy,created_at AS createdAt FROM payment_transactions WHERE idempotency_key=?";
  const selectOrder = `SELECT id,status,total FROM orders WHERE id=?${isVercel ? " FOR UPDATE" : ""}`;
  const selectBalance = `
    SELECT COALESCE(SUM(CASE WHEN t.transaction_type='payment' THEN t.amount WHEN t.transaction_type='refund' THEN -t.amount ELSE 0 END),0) AS balance
    FROM payment_transactions t
    WHERE t.order_id=? AND (t.transaction_type!='payment' OR NOT EXISTS (
      SELECT 1 FROM payment_transactions v WHERE v.transaction_type='void' AND v.reference_transaction_id=t.id
    ))
  `;
  const selectPayment = "SELECT id,order_id AS orderId,transaction_type AS transactionType,payment_method AS paymentMethod,amount FROM payment_transactions WHERE id=?";
  const duplicateResult = (existing) => {
    if (!existing) return null;
    const same = existing.orderId === orderId
      && existing.transactionType === transactionType
      && existing.paymentMethod === paymentMethod
      && existing.amount === amount
      && (existing.reference || "") === reference.trim()
      && existing.referenceTransactionId === referenceTransactionId;
    return same ? { status: 200, transaction: existing } : { status: 409, error: "This idempotency key was already used for a different transaction." };
  };
  const validateRecord = (order, balance, referencedPayment, alreadyVoided, refundedAmount, existing) => {
    const replay = duplicateResult(existing);
    if (replay) return replay;
    if (!order) return { status: 404, error: "Order not found." };
    if (transactionType === "payment" && (order.status === "Cancelled" || balance + amount > order.total)) return { status: 409, error: "This payment exceeds the remaining order balance or the order is cancelled." };
    if (transactionType === "refund" && (
      !referencedPayment || referencedPayment.orderId !== orderId || referencedPayment.transactionType !== "payment"
      || referencedPayment.paymentMethod !== paymentMethod || alreadyVoided
      || refundedAmount + amount > referencedPayment.amount || balance < amount
    )) return { status: 409, error: "Choose an unvoided payment and refund no more than its remaining balance." };
    if (transactionType === "void" && (
      !referencedPayment || referencedPayment.orderId !== orderId || referencedPayment.transactionType !== "payment"
      || referencedPayment.amount !== amount || alreadyVoided || refundedAmount > 0 || balance < amount
    )) return { status: 409, error: "Only an unrefunded, unvoided payment for this order can be voided." };
    return {
      status: 201,
      transaction: {
        id: randomUUID(),
        orderId,
        transactionType,
        paymentMethod: transactionType === "void" ? "" : paymentMethod,
        amount,
        reference: reference.trim(),
        idempotencyKey,
        referenceTransactionId,
        recordedBy: adminEmail,
      },
    };
  };
  const insertTransaction = (tx, transaction) => tx.prepare(`
    INSERT INTO payment_transactions
      (id,order_id,transaction_type,payment_method,amount,reference,idempotency_key,reference_transaction_id,recorded_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(
    transaction.id, transaction.orderId, transaction.transactionType, transaction.paymentMethod,
    transaction.amount, transaction.reference, transaction.idempotencyKey, transaction.referenceTransactionId, transaction.recordedBy,
  );
  let result;
  try {
    if (isVercel) {
      result = await db.transaction(async (tx) => {
        const existing = await tx.prepare(selectByIdempotencyKey).get(idempotencyKey);
        const order = await tx.prepare(selectOrder).get(orderId);
        const balance = order ? await tx.prepare(selectBalance).get(orderId) : { balance: 0 };
        const referencedPayment = transactionType !== "payment" ? await tx.prepare(selectPayment).get(referenceTransactionId) : null;
        const voided = transactionType !== "payment"
          ? await tx.prepare("SELECT id FROM payment_transactions WHERE transaction_type='void' AND reference_transaction_id=?").get(referenceTransactionId)
          : null;
        const refundTotal = transactionType !== "payment" && order
          ? await tx.prepare("SELECT COALESCE(SUM(amount),0) AS amount FROM payment_transactions WHERE transaction_type='refund' AND reference_transaction_id=?").get(referenceTransactionId)
          : { amount: 0 };
        const outcome = validateRecord(order, balance.balance, referencedPayment, Boolean(voided), refundTotal.amount, existing);
        if (outcome.status !== 201) return outcome;
        await insertTransaction(tx, outcome.transaction);
        return outcome;
      })();
    } else {
      result = db.transaction(() => {
        const existing = db.prepare(selectByIdempotencyKey).get(idempotencyKey);
        const order = db.prepare(selectOrder).get(orderId);
        const balance = order ? db.prepare(selectBalance).get(orderId) : { balance: 0 };
        const referencedPayment = transactionType !== "payment" ? db.prepare(selectPayment).get(referenceTransactionId) : null;
        const voided = transactionType !== "payment"
          ? db.prepare("SELECT id FROM payment_transactions WHERE transaction_type='void' AND reference_transaction_id=?").get(referenceTransactionId)
          : null;
        const refundTotal = transactionType !== "payment" && order
          ? db.prepare("SELECT COALESCE(SUM(amount),0) AS amount FROM payment_transactions WHERE transaction_type='refund' AND reference_transaction_id=?").get(referenceTransactionId)
          : { amount: 0 };
        const outcome = validateRecord(order, balance.balance, referencedPayment, Boolean(voided), refundTotal.amount, existing);
        if (outcome.status !== 201) return outcome;
        insertTransaction(db, outcome.transaction);
        return outcome;
      })();
    }
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "A transaction with these details has already been recorded." });
    throw error;
  }
  res.status(result.status).json(result.transaction ? { ...result.transaction } : { error: result.error });
});
app.post("/api/admin/expenses", requireAdmin, async (req, res) => {
  const { title, amount, category, date, description = "" } = req.body || {};
  if (typeof title !== "string" || !title.trim() || title.length > 100 || !money(amount) || amount > 1000000000 || typeof category !== "string" || !["Ingredients","Utilities","Payroll","Rent","Other"].includes(category) || !validDate(date) || typeof description !== "string" || description.length > 300) return res.status(400).json({ error: "Please enter valid expense details." });
  const result = await db.prepare("INSERT INTO expenses (title,amount,category,date,description,recorded_by,created_at) VALUES (?,?,?,?,?,?,?)").run(title.trim(), amount, category, date, description.trim(), adminEmail, databaseTimestamp());
  res.status(201).json({ id: result.lastInsertRowid });
});
app.delete("/api/admin/expenses/:id", requireOwner, async (req, res) => {
  const result = await db.prepare("DELETE FROM expenses WHERE id=?").run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Expense not found." });
  res.json({ ok: true });
});

app.get(["/robots.txt", "/api/robots"], (_req, res) => {
  const lines = ["User-agent: *", "Allow: /", "Disallow: /api/", "Disallow: /admin"];
  if (publicSiteOrigin) lines.push(`Sitemap: ${publicSiteOrigin}/sitemap.xml`);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("text/plain").send(`${lines.join("\n")}\n`);
});
app.get(["/sitemap.xml", "/api/sitemap"], (_req, res) => {
  if (!publicSiteOrigin) return res.status(503).type("text/plain").send("Set SITE_URL to the production HTTPS origin to generate the sitemap.");
  const urls = ["/", "/story", "/reviews", "/visit"]
    .map((route) => `<url><loc>${publicSiteOrigin}${route}</loc></url>`)
    .join("");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`);
});

const productionPath = path.resolve(__dirname, "../dist");
if (process.env.NODE_ENV === "production" && !isVercel) {
  const productionIndexPath = path.join(productionPath, "index.html");
  const productionIndex = fs.readFileSync(productionIndexPath, "utf8");
  const pageMetadata = {
    "/": {
      title: "SHAHI CAFE | Coffee, Food & Cafe Ordering",
      description: "Explore SHAHI CAFE for thoughtfully brewed coffee, freshly made food, and easy cafe ordering.",
      image: "/uploads/hero/coffee-ritual.webp",
    },
    "/menu": {
      title: "Cafe Menu & Online Ordering | SHAHI CAFE",
      description: "Browse coffee, food, snacks, and desserts on the SHAHI CAFE menu. Choose your favorites and order with ease.",
      image: "/uploads/hero/coffee-ritual.webp",
    },
    "/story": {
      title: "Our Story | SHAHI CAFE",
      description: "Discover the values, coffee, food, and hospitality behind the SHAHI CAFE experience.",
      image: "/uploads/gallery/cafe-interior.webp",
    },
    "/reviews": {
      title: "Food & Coffee Reviews | SHAHI CAFE",
      description: "Explore customer reviews and clearly labeled examples for SHAHI CAFE coffee, food, and desserts.",
      image: "/uploads/gallery/cafe-welcome.webp",
    },
    "/visit": {
      title: "Visit SHAHI CAFE | Location & Opening Hours",
      description: "Find SHAHI CAFE contact details, configured location, directions, and opening hours.",
      image: "/uploads/gallery/cafe-space.webp",
    },
    "/admin": {
      title: "Admin Sign In | SHAHI CAFE",
      description: "Private SHAHI CAFE administration.",
      image: "/uploads/hero/coffee-ritual.webp",
    },
    "/owner-admin": {
      title: "Owner Admin | SHAHI CAFE",
      description: "Private owner controls for SHAHI CAFE.",
      image: "/uploads/hero/coffee-ritual.webp",
    },
  };
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character]);
  const upsertMeta = (html, attribute, key, value) => {
    const tag = `<meta ${attribute}="${key}" content="${escapeHtml(value)}" />`;
    const pattern = new RegExp(`<meta\\s+${attribute}="${key}"\\s+content="[^"]*"\\s*\\/?>`);
    return pattern.test(html) ? html.replace(pattern, tag) : html.replace("</head>", `  ${tag}\n  </head>`);
  };
  const makeStructuredData = async (route) => {
    if (!publicSiteOrigin || route === "/admin" || route === "/owner-admin" || !pageMetadata[route]) return "";
      const settings = await readSiteSettings();
    const address = settings.address && !settings.address.toLowerCase().includes("not set") ? settings.address : "";
    const weekdays = {
      Saturday: "https://schema.org/Saturday",
      Sunday: "https://schema.org/Sunday",
      Monday: "https://schema.org/Monday",
      Tuesday: "https://schema.org/Tuesday",
      Wednesday: "https://schema.org/Wednesday",
      Thursday: "https://schema.org/Thursday",
      Friday: "https://schema.org/Friday",
    };
    const openingHours = Object.entries(settings.hours || {}).flatMap(([day, hours]) => {
      if (!weekdays[day] || !hours.open || !hours.close || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hours.open) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hours.close)) return [];
      return [{ "@type": "OpeningHoursSpecification", dayOfWeek: weekdays[day], opens: hours.open, closes: hours.close }];
    });
    const sameAs = Object.values(settings.social || {}).filter((url) => Boolean(url) && isHttpsUrl(url));
    const graph = [
      {
        "@type": "Organization",
        "@id": `${publicSiteOrigin}/#organization`,
        name: "SHAHI CAFE",
        url: `${publicSiteOrigin}/`,
        logo: `${publicSiteOrigin}/logo.png`,
        sameAs: sameAs.length ? sameAs : undefined,
      },
      {
        "@type": "CafeOrCoffeeShop",
        "@id": `${publicSiteOrigin}/#cafe`,
        name: "SHAHI CAFE",
        description: "A royal taste. A modern experience.",
        url: `${publicSiteOrigin}/`,
        image: `${publicSiteOrigin}/uploads/hero/coffee-ritual.webp`,
        logo: `${publicSiteOrigin}/logo.png`,
        hasMenu: `${publicSiteOrigin}/menu#menu`,
        telephone: settings.phone || undefined,
        email: settings.email || undefined,
        address: address ? { "@type": "PostalAddress", streetAddress: address } : undefined,
        hasMap: settings.mapEmbedUrl || undefined,
        openingHoursSpecification: openingHours.length ? openingHours : undefined,
        sameAs: sameAs.length ? sameAs : undefined,
        parentOrganization: { "@id": `${publicSiteOrigin}/#organization` },
      },
      {
        "@type": "WebSite",
        "@id": `${publicSiteOrigin}/#website`,
        name: "SHAHI CAFE",
        url: `${publicSiteOrigin}/`,
        publisher: { "@id": `${publicSiteOrigin}/#organization` },
      },
    ];
    if (route === "/" || route === "/menu") {
      const menuItems = await db.prepare(`SELECT name,category,description,price,image,
        discount_type AS discountType,discount_value AS discountValue,
        discount_starts_at AS discountStartsAt,discount_ends_at AS discountEndsAt
        FROM menu_items WHERE available=1 ORDER BY id`).all();
      const categories = [...new Set(menuItems.map((item) => item.category))];
      graph.push({
        "@type": "Menu",
        "@id": `${publicSiteOrigin}/menu#menu`,
        name: "SHAHI CAFE Menu",
        hasMenuSection: categories.map((category) => ({
          "@type": "MenuSection",
          name: category,
          hasMenuItem: menuItems.filter((item) => item.category === category).map((item) => ({
            "@type": "MenuItem",
            name: item.name,
            description: item.description || undefined,
            image: item.image.startsWith("https://") ? item.image : item.image.startsWith("/") ? `${publicSiteOrigin}${item.image}` : undefined,
            offers: { "@type": "Offer", price: getEffectivePrice(item).finalPrice, priceCurrency: "BDT", availability: "https://schema.org/InStock" },
          })),
        })),
      });
    }
    const breadcrumbName = { "/story": "Our Story", "/reviews": "Reviews", "/visit": "Visit Us" }[route];
    if (breadcrumbName) {
      graph.push({
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${publicSiteOrigin}/` },
          { "@type": "ListItem", position: 2, name: breadcrumbName, item: `${publicSiteOrigin}${route}` },
        ],
      });
    }
    return JSON.stringify({ "@context": "https://schema.org", "@graph": graph })
      .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
  };
  const renderPage = async (route, cspNonce) => {
    const metadata = pageMetadata[route] || {
      title: "Page Not Found | SHAHI CAFE",
      description: "This SHAHI CAFE page could not be found.",
      image: "/uploads/hero/coffee-ritual.webp",
    };
    const canonicalRoute = route === "/menu" ? "/" : route;
    const publicRoute = Boolean(pageMetadata[route] && route !== "/admin" && route !== "/owner-admin");
    let html = productionIndex.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(metadata.title)}</title>`);
    html = upsertMeta(html, "name", "description", metadata.description);
    html = upsertMeta(html, "name", "robots", publicRoute ? "index,follow" : "noindex,nofollow");
    html = upsertMeta(html, "name", "csp-nonce", cspNonce);
    html = upsertMeta(html, "property", "og:title", metadata.title);
    html = upsertMeta(html, "property", "og:description", metadata.description);
    html = upsertMeta(html, "property", "og:image:alt", "SHAHI CAFE coffee and cafe experience");
    html = upsertMeta(html, "name", "twitter:title", metadata.title);
    html = upsertMeta(html, "name", "twitter:description", metadata.description);
    if (publicRoute) {
      html = upsertMeta(html, "property", "og:url", `${publicSiteOrigin}${canonicalRoute}`);
      html = upsertMeta(html, "property", "og:image", `${publicSiteOrigin}${metadata.image}`);
      html = upsertMeta(html, "name", "twitter:image", `${publicSiteOrigin}${metadata.image}`);
      html = html.replace("</head>", `  <link rel="canonical" href="${publicSiteOrigin}${canonicalRoute}" />\n  </head>`);
    }
    const jsonLd = await makeStructuredData(route);
    if (jsonLd) html = html.replace("</head>", `  <script id="shahi-structured-data" nonce="${cspNonce}" type="application/ld+json">${jsonLd}</script>\n  </head>`);
    return html;
  };
  app.use("/uploads", express.static(uploadPath, { maxAge: "7d" }));
  app.use(express.static(productionPath, {
    setHeaders: (res, filePath) => {
      const relativePath = path.relative(productionPath, filePath).split(path.sep).join("/");
      if (relativePath === "index.html") res.setHeader("Cache-Control", "no-cache");
      else if (relativePath.startsWith("assets/")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    },
  }));
  app.use(async (req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/") || path.extname(req.path)) return next();
    const clientRoutes = new Set(["/", "/menu", "/story", "/reviews", "/visit", "/admin", "/owner-admin"]);
    const isKnownRoute = clientRoutes.has(req.path);
    if (!isKnownRoute || req.path === "/admin") res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Cache-Control", "no-cache");
    res.status(isKnownRoute ? 200 : 404).type("html").send(await renderPage(req.path, res.locals.cspNonce));
  });
}
app.use("/api", (_req, res) => res.status(404).json({ error: "API endpoint not found." }));
app.use((error, req, res, _next) => {
  console.error("Unhandled API request error:", { method: req.method, path: req.path, error });
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "Images must be smaller than 4 MB." : "Unable to process this image upload." });
  if (error.status === 400) return res.status(400).json({ error: error.message });
  if (error.status === 502) return res.status(502).json({ error: error.message });
  res.status(500).json({ error: "Something went wrong. Please try again." });
});
if (!isVercel) app.listen(port, () => console.log(`SHAHI CAFE API listening on http://localhost:${port}`));

export default app;
