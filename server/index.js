import express from "express";
import session from "express-session";
import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import multer from "multer";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPostgresDatabase, initializePostgresDatabase } from "./postgres.js";

const app = express();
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
const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
if (isVercel && (!supabaseUrl || !supabaseServiceKey)) {
  throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for image uploads.");
}
const supabase = supabaseUrl && supabaseServiceKey
  ? createClient(supabaseUrl, supabaseServiceKey, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;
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
    image TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1,
    featured INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS cafe_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_number TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL REFERENCES cafe_tables(id),
    table_number TEXT NOT NULL,
    customer_name TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'New Order',
    subtotal INTEGER NOT NULL DEFAULT 0,
    discount INTEGER NOT NULL DEFAULT 0,
    coupon_code TEXT NOT NULL DEFAULT '',
    total INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_id INTEGER,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount >= 0),
    category TEXT NOT NULL,
    date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY,
    discount_percent INTEGER NOT NULL CHECK(discount_percent BETWEEN 1 AND 90),
    active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT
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
`);
db.exec("CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at)");

const orderColumns = db.pragma("table_info(orders)").map((column) => column.name);
if (!orderColumns.includes("table_number")) {
  db.exec("ALTER TABLE orders ADD COLUMN table_number TEXT NOT NULL DEFAULT ''");
  db.exec("UPDATE orders SET table_number = (SELECT table_number FROM cafe_tables WHERE cafe_tables.id = orders.table_id)");
}
for (const [column, definition] of [["subtotal", "INTEGER NOT NULL DEFAULT 0"], ["discount", "INTEGER NOT NULL DEFAULT 0"], ["coupon_code", "TEXT NOT NULL DEFAULT ''"]]) {
  if (!orderColumns.includes(column)) db.exec(`ALTER TABLE orders ADD COLUMN ${column} ${definition}`);
}
const reviewColumns = db.pragma("table_info(customer_reviews)").map((column) => column.name);
if (!reviewColumns.includes("is_demo")) db.exec("ALTER TABLE customer_reviews ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0");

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
if (!itemCount) {
  const insert = db.prepare("INSERT INTO menu_items (name,category,description,price,image,featured) VALUES (?,?,?,?,?,?)");
  const seed = db.transaction(() => seedItems.forEach((item) => insert.run(...item)));
  seed();
}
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
if (!tableCount) {
  const insertTable = db.prepare("INSERT INTO cafe_tables (table_number) VALUES (?)");
  for (let number = 1; number <= 8; number += 1) insertTable.run(String(number).padStart(2, "0"));
}
db.prepare("INSERT OR IGNORE INTO coupons (code,discount_percent,active) VALUES ('ROYAL10',10,1)").run();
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
db.prepare("INSERT OR IGNORE INTO website_settings (id,settings) VALUES (1,?)").run(JSON.stringify(defaultSiteSettings));
db.exec("CREATE INDEX IF NOT EXISTS idx_customer_reviews_status_item ON customer_reviews(status,menu_item_id,created_at)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_reviews_order_item ON customer_reviews(order_id,menu_item_id) WHERE order_id!=''");
}

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

let adminEmail = process.env.ADMIN_EMAIL || "admin@shahicafe.com";
let adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword) {
  adminPassword = randomBytes(12).toString("base64url");
  console.log(`\nSHAHI CAFE initial admin login\nEmail: ${adminEmail}\nTemporary password: ${adminPassword}\nSet ADMIN_PASSWORD to replace it.\n`);
}
const passwordHash = bcrypt.hashSync(adminPassword, 12);
const statuses = ["New Order", "Confirmed", "Preparing", "Ready to Serve", "Completed", "Cancelled"];
const categories = ["Coffee", "Food", "Snacks & Desserts"];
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
const failedLogins = new Map();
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
app.use(session({
  store: new DatabaseSessionStore(),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: isVercel || process.env.NODE_ENV === "production", maxAge: 12 * 60 * 60 * 1000 },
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
  "connect-src 'self'",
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
const allowedMutationOrigins = new Set(publicSiteOrigin ? [publicSiteOrigin] : []);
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
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin && allowedMutationOrigins.has(origin)) return next();
  if (!origin && !req.get("cookie")) return next();
  return res.status(403).json({ error: "This request origin is not allowed." });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/menu", async (_req, res) => {
  res.json(await db.prepare("SELECT * FROM menu_items WHERE available = 1 ORDER BY featured DESC, id").all());
});
app.get("/api/site-settings", async (_req, res) => res.json(await readSiteSettings()));
app.get("/api/reviews/menu", async (_req, res) => {
  res.json(await db.prepare(`
    SELECT m.*, COALESCE(AVG(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.rating END),0) AS averageRating,
      COUNT(CASE WHEN r.status='approved' AND r.is_demo=0 THEN r.id END) AS reviewCount,
      COUNT(CASE WHEN r.status='approved' AND r.is_demo=1 THEN r.id END) AS demoReviewCount,
      MAX(CASE WHEN r.status='approved' THEN r.created_at END) AS latestReviewAt
    FROM menu_items m LEFT JOIN customer_reviews r ON r.menu_item_id=m.id
    WHERE m.available=1
    GROUP BY m.id
    ORDER BY m.id
  `).all());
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
  const couponCode = typeof req.body?.couponCode === "string" ? req.body.couponCode.trim().toUpperCase() : "";
  if (typeof tableNumber !== "string" || !/^\d{2}$/.test(tableNumber)) return res.status(400).json({ error: "Choose a valid table." });
  if (typeof customerName !== "string" || customerName.length > 100 || typeof instructions !== "string" || instructions.length > 500) return res.status(400).json({ error: "Please check your order details." });
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) return res.status(400).json({ error: "Your cart is empty or too large." });
  const table = await db.prepare("SELECT id FROM cafe_tables WHERE table_number = ? AND active = 1").get(tableNumber);
  if (!table) return res.status(400).json({ error: "That table is not available for ordering." });
  const normalized = [];
  for (const entry of items) {
    if (!Number.isInteger(entry?.id) || !Number.isInteger(entry?.quantity) || entry.quantity < 1 || entry.quantity > 25) return res.status(400).json({ error: "Please check item quantities." });
    const item = await db.prepare("SELECT id, name, price FROM menu_items WHERE id = ? AND available = 1").get(entry.id);
    if (!item) return res.status(400).json({ error: "One of your items is no longer available. Refresh the menu and try again." });
    normalized.push({ ...item, quantity: entry.quantity });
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
  const orderId = `SC-${randomBytes(16).toString("hex").toUpperCase()}`;
  if (isVercel) {
    await db.transaction(async (tx) => {
      await tx.prepare("INSERT INTO orders (id, table_id, table_number, customer_name, instructions, subtotal, discount, coupon_code, total) VALUES (?,?,?,?,?,?,?,?,?)").run(orderId, table.id, tableNumber, customerName.trim(), instructions.trim(), subtotal, discount, couponCode, total);
      for (const item of normalized) {
        await tx.prepare("INSERT INTO order_items (order_id,item_id,item_name,quantity,unit_price) VALUES (?,?,?,?,?)").run(orderId, item.id, item.name, item.quantity, item.price);
      }
    })();
  } else {
    const saveOrder = db.transaction(() => {
      db.prepare("INSERT INTO orders (id, table_id, table_number, customer_name, instructions, subtotal, discount, coupon_code, total) VALUES (?,?,?,?,?,?,?,?,?)").run(orderId, table.id, tableNumber, customerName.trim(), instructions.trim(), subtotal, discount, couponCode, total);
      const addItem = db.prepare("INSERT INTO order_items (order_id,item_id,item_name,quantity,unit_price) VALUES (?,?,?,?,?)");
      for (const item of normalized) addItem.run(orderId, item.id, item.name, item.quantity, item.price);
    });
    saveOrder();
  }
  res.status(201).json({ id: orderId, status: "New Order", subtotal, discount, couponCode, total, tableNumber });
});
app.get("/api/orders/:id", async (req, res) => {
  if (!/^SC-[A-F0-9]{32}$/.test(req.params.id)) return res.status(404).json({ error: "Order not found." });
  const order = await db.prepare("SELECT status FROM orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  res.json(order);
});

app.post("/api/admin/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 200) return res.status(400).json({ error: "Enter a valid email and password." });
  const key = req.ip;
  if (isVercel && !await allowRate(`admin-login:${key}`, 5, 15 * 60 * 1000)) return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  const attempt = failedLogins.get(key);
  if (!isVercel && attempt?.blockedUntil && attempt.blockedUntil > Date.now()) return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  const validPassword = bcrypt.compareSync(password, passwordHash);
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
app.delete("/api/admin/reviews/:id", requireAdmin, async (req, res) => {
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
      COALESCE(SUM(CASE WHEN date(o.created_at,'+6 hours') = ? AND o.status != 'Cancelled' THEN o.total END),0) AS revenue,
      COALESCE(SUM(CASE WHEN date(o.created_at,'+6 hours') = ? THEN 1 ELSE 0 END),0) AS orders,
      COALESCE(SUM(CASE WHEN o.status IN ('New Order','Confirmed','Preparing','Ready to Serve') THEN 1 ELSE 0 END),0) AS pending,
      COALESCE((SELECT SUM(amount) FROM expenses WHERE date = ?),0) AS expenses,
      (SELECT COUNT(*) FROM cafe_tables WHERE active = 1) AS activeTables
    FROM orders o
  `).get(today, today, today);
  const sales = await db.prepare(`
    SELECT date(created_at,'+6 hours') AS day, COALESCE(SUM(CASE WHEN status != 'Cancelled' THEN total ELSE 0 END),0) AS revenue
    FROM orders WHERE date(created_at,'+6 hours') >= ? GROUP BY date(created_at,'+6 hours') ORDER BY day
  `).all(weekStart);
  const itemAggregation = isVercel
    ? "(SELECT COALESCE(json_agg(json_build_object('name', oi.item_name, 'quantity', oi.quantity)), '[]'::json) FROM order_items oi WHERE oi.order_id = o.id)"
    : "(SELECT json_group_array(json_object('name', oi.item_name, 'quantity', oi.quantity)) FROM order_items oi WHERE oi.order_id = o.id)";
  const recentOrders = (await db.prepare(`
    SELECT o.id, o.table_number AS tableNumber, o.customer_name AS customerName, o.instructions, o.subtotal, o.discount, o.coupon_code AS couponCode, o.total, o.status, o.created_at AS createdAt,
      ${itemAggregation} AS items
    FROM orders o ORDER BY o.created_at DESC LIMIT 20
  `).all()).map((order) => ({
    ...order,
    items: Array.isArray(order.items) ? order.items : JSON.parse(order.items || "[]"),
  }));
  const popular = await db.prepare(`
    SELECT item_name AS name, SUM(quantity) AS quantity FROM order_items
    GROUP BY item_name ORDER BY quantity DESC LIMIT 5
  `).all();
  res.json({ ...stats, profit: stats.revenue - stats.expenses, sales, recentOrders, popular, statuses });
});
app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  if (!statuses.includes(req.body?.status)) return res.status(400).json({ error: "Choose a valid order status." });
  const result = await db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(req.body.status, req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Order not found." });
  res.json({ ok: true });
});
app.get("/api/admin/menu", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT * FROM menu_items ORDER BY id DESC").all()));
app.post("/api/admin/upload", requireAdmin, imageUpload.single("image"), verifyImageUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose an image to upload." });
  res.status(201).json({ url: await saveUploadedImage(req.file) });
});
app.post("/api/admin/menu", requireAdmin, async (req, res) => {
  const { name, category, description = "", price, image = "", featured = false, available = true } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.length > 100 || !categories.includes(category) || !money(price) || price > 1000000000 || typeof description !== "string" || description.length > 300 || typeof image !== "string" || image.length > 500 || typeof featured !== "boolean" || typeof available !== "boolean") return res.status(400).json({ error: "Please enter a valid menu item." });
  const result = await db.prepare("INSERT INTO menu_items (name,category,description,price,image,featured,available) VALUES (?,?,?,?,?,?,?)").run(name.trim(), category, description.trim(), price, image.trim(), Number(Boolean(featured)), Number(Boolean(available)));
  res.status(201).json({ id: result.lastInsertRowid });
});
app.patch("/api/admin/menu/:id", requireAdmin, async (req, res) => {
  const { name, category, description = "", price, image = "", featured = false, available = true } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.length > 100 || !categories.includes(category) || !money(price) || price > 1000000000 || typeof description !== "string" || description.length > 300 || typeof image !== "string" || image.length > 500 || typeof featured !== "boolean" || typeof available !== "boolean") return res.status(400).json({ error: "Please enter a valid menu item." });
  const result = await db.prepare("UPDATE menu_items SET name=?,category=?,description=?,price=?,image=?,featured=?,available=? WHERE id=?").run(name.trim(), category, description.trim(), price, image.trim(), Number(Boolean(featured)), Number(Boolean(available)), req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Menu item not found." });
  res.json({ ok: true });
});
app.delete("/api/admin/menu/:id", requireAdmin, async (req, res) => {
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
    await db.prepare("INSERT INTO coupons (code,discount_percent,active,expires_at) VALUES (?,?,?,?)").run(code, discountPercent, Number(active), expiresAt);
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
app.delete("/api/admin/coupons/:code", requireAdmin, async (req, res) => {
  if (req.params.code.toUpperCase() === "ROYAL10") return res.status(400).json({ error: "The starter offer cannot be deleted; you can pause it instead." });
  const result = await db.prepare("DELETE FROM coupons WHERE code=?").run(req.params.code.toUpperCase());
  if (!result.changes) return res.status(404).json({ error: "Coupon not found." });
  res.json({ ok: true });
});
app.get("/api/admin/tables", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT id,table_number,active FROM cafe_tables ORDER BY table_number").all()));
app.post("/api/admin/tables", requireAdmin, async (req, res) => {
  const tableNumber = String(req.body?.tableNumber || "");
  if (!/^\d{2}$/.test(tableNumber)) return res.status(400).json({ error: "Table numbers must use two digits." });
  try {
    const result = await db.prepare("INSERT INTO cafe_tables (table_number) VALUES (?)").run(tableNumber);
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "That table number already exists." });
    throw error;
  }
});
app.patch("/api/admin/tables/:id", requireAdmin, async (req, res) => {
  const { active, tableNumber } = req.body || {};
  if (typeof active === "boolean" && tableNumber === undefined) {
    const result = await db.prepare("UPDATE cafe_tables SET active=? WHERE id=?").run(Number(active), req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Table not found." });
    return res.json({ ok: true });
  }
  if (typeof tableNumber !== "string" || !/^\d{2}$/.test(tableNumber)) return res.status(400).json({ error: "Use a two-digit table number." });
  try {
    const result = await db.prepare("UPDATE cafe_tables SET table_number=? WHERE id=?").run(tableNumber, req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Table not found." });
    res.json({ ok: true });
  } catch (error) {
    if (["SQLITE_CONSTRAINT_UNIQUE", "23505"].includes(error.code)) return res.status(409).json({ error: "That table number already exists." });
    throw error;
  }
});
app.get("/api/admin/expenses", requireAdmin, async (_req, res) => res.json(await db.prepare("SELECT * FROM expenses ORDER BY date DESC,id DESC").all()));
app.get("/api/admin/finance", requireAdmin, async (_req, res) => {
  const today = dateInDhaka();
  const monthStart = `${today.slice(0, 7)}-01`;
  const weekStart = dateInDhaka(new Date(Date.now() - 6 * 86400000));
  const revenue = await db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN date(created_at,'+6 hours')=? AND status!='Cancelled' THEN total ELSE 0 END),0) AS daily,
      COALESCE(SUM(CASE WHEN date(created_at,'+6 hours')>=? AND status!='Cancelled' THEN total ELSE 0 END),0) AS weekly,
      COALESCE(SUM(CASE WHEN date(created_at,'+6 hours')>=? AND status!='Cancelled' THEN total ELSE 0 END),0) AS monthly
    FROM orders
  `).get(today, weekStart, monthStart);
  const costs = await db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN date=? THEN amount ELSE 0 END),0) AS daily,
      COALESCE(SUM(CASE WHEN date>=? AND date<=? THEN amount ELSE 0 END),0) AS weekly,
      COALESCE(SUM(CASE WHEN date>=? AND date<=? THEN amount ELSE 0 END),0) AS monthly
    FROM expenses
  `).get(today, weekStart, today, monthStart, today);
  res.json({ revenue, expenses: costs, profit: { daily: revenue.daily - costs.daily, weekly: revenue.weekly - costs.weekly, monthly: revenue.monthly - costs.monthly } });
});
app.post("/api/admin/expenses", requireAdmin, async (req, res) => {
  const { title, amount, category, date, description = "" } = req.body || {};
  if (typeof title !== "string" || !title.trim() || title.length > 100 || !money(amount) || amount > 1000000000 || typeof category !== "string" || !["Ingredients","Utilities","Payroll","Rent","Other"].includes(category) || !validDate(date) || typeof description !== "string" || description.length > 300) return res.status(400).json({ error: "Please enter valid expense details." });
  const result = await db.prepare("INSERT INTO expenses (title,amount,category,date,description) VALUES (?,?,?,?,?)").run(title.trim(), amount, category, date, description.trim());
  res.status(201).json({ id: result.lastInsertRowid });
});
app.delete("/api/admin/expenses/:id", requireAdmin, async (req, res) => {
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
    if (!publicSiteOrigin || route === "/admin" || !pageMetadata[route]) return "";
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
      const menuItems = await db.prepare("SELECT name,category,description,price,image FROM menu_items WHERE available=1 ORDER BY id").all();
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
            offers: { "@type": "Offer", price: item.price, priceCurrency: "BDT", availability: "https://schema.org/InStock" },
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
    const publicRoute = Boolean(pageMetadata[route] && route !== "/admin");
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
    const clientRoutes = new Set(["/", "/menu", "/story", "/reviews", "/visit", "/admin"]);
    const isKnownRoute = clientRoutes.has(req.path);
    if (!isKnownRoute || req.path === "/admin") res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Cache-Control", "no-cache");
    res.status(isKnownRoute ? 200 : 404).type("html").send(await renderPage(req.path, res.locals.cspNonce));
  });
}
app.use("/api", (_req, res) => res.status(404).json({ error: "API endpoint not found." }));
app.use((error, _req, res, _next) => {
  console.error(error);
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "Images must be smaller than 4 MB." : "Unable to process this image upload." });
  if (error.status === 400) return res.status(400).json({ error: error.message });
  if (error.status === 502) return res.status(502).json({ error: error.message });
  res.status(500).json({ error: "Something went wrong. Please try again." });
});
if (!isVercel) app.listen(port, () => console.log(`SHAHI CAFE API listening on http://localhost:${port}`));

export default app;
