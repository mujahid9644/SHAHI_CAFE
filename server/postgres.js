import pg from "pg";
import { createHmac } from "node:crypto";
import { defaultMenuCategories } from "./menu-categories.js";

const { Pool, types } = pg;
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);
const postgresSchemaVersionFlag = "postgres-schema-init-v2";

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

export function postgresSql(source) {
  let sql = source.trim().replace(/;$/, "");
  const ignoreConflicts = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql);
  sql = sql.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, "INSERT INTO");
  sql = sql.replace(/date\(([\w.]+)\s*,\s*'\+6 hours'\)/gi, "((($1)::timestamp + INTERVAL '6 hours')::date)");
  const aliases = [];
  sql = sql.replace(/\bAS\s+([A-Za-z][A-Za-z0-9_]*)/g, (match, alias) => {
    if (/[A-Z]/.test(alias)) {
      aliases.push(alias);
      return `AS "${alias}"`;
    }
    return match;
  });
  for (const alias of aliases) {
    sql = sql.replace(new RegExp(`\\bORDER BY\\s+${alias}\\b`, "g"), `ORDER BY "${alias}"`);
  }
  let index = 0;
  sql = sql.replace(/\?/g, () => `$${++index}`);
  if (ignoreConflicts && !/\bON\s+CONFLICT\b/i.test(sql)) sql += " ON CONFLICT DO NOTHING";
  return sql;
}

function createExecutor(client) {
  return {
    prepare(source) {
      const buildQuery = (method) => async (...values) => {
        let sql = postgresSql(source);
        const insertedTable = source.match(/^\s*INSERT(?:\s+OR\s+IGNORE)?\s+INTO\s+([a-z_]+)/i)?.[1]?.toLowerCase();
        if (method === "run" && ["menu_items", "cafe_tables", "customer_reviews", "expenses", "order_messages"].includes(insertedTable) && !/\bRETURNING\b/i.test(sql)) {
          sql += " RETURNING id";
        }
        const result = await client.query(sql, values);
        if (method === "get") return result.rows[0];
        if (method === "all") return result.rows;
        return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
      };
      return { get: buildQuery("get"), all: buildQuery("all"), run: buildQuery("run") };
    },
    exec: (sql) => client.query(sql),
  };
}

export function createPostgresDatabase(connectionString) {
  if (!connectionString) throw new Error("Set DATABASE_URL to the Supabase transaction-pooler connection string.");
  const caCertificate = process.env.SUPABASE_DB_CA_CERT_BASE64
    ? Buffer.from(process.env.SUPABASE_DB_CA_CERT_BASE64, "base64").toString("utf8")
    : "";
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    // Supabase's pooler may use a self-signed chain; provide its root CA to verify the server.
    ssl: caCertificate
      ? { ca: caCertificate, rejectUnauthorized: true }
      : { rejectUnauthorized: false },
  });
  const db = createExecutor(pool);
  db.pool = pool;
  db.transaction = (operation) => async (...args) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await operation(createExecutor(client), ...args);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
  db.close = () => pool.end();
  return db;
}

export async function initializePostgresDatabase(db, sessionSecret) {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(73624109)");
    const seedFlagsTable = await client.query("SELECT to_regclass('app_seed_flags') AS table_name");
    if (!seedFlagsTable.rows[0]?.table_name) {
      await client.query("CREATE TABLE app_seed_flags (flag TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))");
    }
    await client.query(`CREATE TABLE IF NOT EXISTS menu_categories (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL
    )`);
    await client.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_categories_name_lower ON menu_categories (LOWER(name))");
    await client.query("ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY");
    const categorySeedFlag = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", ["menu-categories-v1"]);
    if (!categorySeedFlag.rowCount) {
      const menuTable = await client.query("SELECT to_regclass('menu_items') AS table_name");
      const existingCategories = menuTable.rows[0]?.table_name
        ? await client.query("SELECT category FROM menu_items GROUP BY category ORDER BY MIN(id)")
        : { rows: [] };
      const names = [...defaultMenuCategories, ...existingCategories.rows.map(({ category }) => category)];
      const seen = new Set();
      let sortOrder = 0;
      for (const value of names) {
        if (typeof value !== "string" || !value.trim() || seen.has(value.toLowerCase())) continue;
        seen.add(value.toLowerCase());
        await client.query(
          "INSERT INTO menu_categories (name,sort_order) VALUES ($1,$2) ON CONFLICT DO NOTHING",
          [value.trim(), sortOrder],
        );
        sortOrder += 1;
      }
      await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", ["menu-categories-v1"]);
    }
    const schemaInitialized = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", [postgresSchemaVersionFlag]);
    if (schemaInitialized.rowCount) {
      await client.query("COMMIT");
      return;
    }
    const schema = [
      `CREATE TABLE IF NOT EXISTS menu_items (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL CHECK (price >= 0), unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
        discount_type TEXT CHECK (discount_type IS NULL OR discount_type IN ('percent','fixed')),
        discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
        discount_starts_at TEXT, discount_ends_at TEXT,
        image TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
        available INTEGER NOT NULL DEFAULT 1, featured INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS cafe_tables (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        table_number TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, table_id BIGINT REFERENCES cafe_tables(id),
        table_number TEXT NOT NULL, order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','online')),
        customer_phone TEXT NOT NULL DEFAULT '', delivery_address TEXT NOT NULL DEFAULT '',
        delivery_area TEXT NOT NULL DEFAULT '', delivery_latitude DOUBLE PRECISION,
        delivery_longitude DOUBLE PRECISION, customer_name TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'New Order',
        subtotal INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0,
        coupon_code TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS order_access_tokens (
        order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS order_status_history (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        status TEXT NOT NULL, changed_by TEXT NOT NULL CHECK (changed_by IN ('system','admin')),
        changed_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS order_messages (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        sender TEXT NOT NULL CHECK (sender IN ('customer','admin')),
        content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS order_message_reads (
        order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
        last_read_message_id BIGINT NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS order_items (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        item_id BIGINT, item_name TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL,
        unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
        original_price INTEGER NOT NULL DEFAULT 0, charged_price INTEGER NOT NULL DEFAULT 0,
        discount_label TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS expenses (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        title TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0),
        category TEXT NOT NULL, date DATE NOT NULL, description TEXT NOT NULL DEFAULT '',
        recorded_by TEXT, created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS payment_transactions (
        id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
        transaction_type TEXT NOT NULL CHECK (transaction_type IN ('payment','refund','void')),
        payment_method TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL CHECK (amount > 0),
        reference TEXT NOT NULL DEFAULT '', idempotency_key TEXT NOT NULL UNIQUE,
        reference_transaction_id TEXT REFERENCES payment_transactions(id),
        recorded_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
        CHECK (
          (transaction_type = 'void' AND reference_transaction_id IS NOT NULL AND payment_method = '')
          OR (transaction_type = 'payment' AND reference_transaction_id IS NULL AND payment_method IN ('cash','card','mobile_wallet','bank_transfer','other'))
          OR (transaction_type = 'refund' AND reference_transaction_id IS NOT NULL AND payment_method IN ('cash','card','mobile_wallet','bank_transfer','other'))
        )
      )`,
      `CREATE TABLE IF NOT EXISTS finance_metadata (
        metadata_key TEXT PRIMARY KEY, value TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS coupons (
        code TEXT PRIMARY KEY, discount_percent INTEGER NOT NULL CHECK (discount_percent BETWEEN 1 AND 90),
        active INTEGER NOT NULL DEFAULT 1, expires_at DATE,
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS customer_reviews (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        menu_item_id BIGINT REFERENCES menu_items(id) ON DELETE SET NULL,
        menu_item_name TEXT NOT NULL, customer_name TEXT NOT NULL, reviewer_hash TEXT NOT NULL,
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5), content TEXT NOT NULL,
        photo_url TEXT NOT NULL DEFAULT '', order_id TEXT NOT NULL DEFAULT '',
        verified INTEGER NOT NULL DEFAULT 0, is_demo INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
        created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
        UNIQUE (menu_item_id, reviewer_hash)
      )`,
      `CREATE TABLE IF NOT EXISTS app_seed_flags (
        flag TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS website_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS admin_sessions (sid TEXT PRIMARY KEY, session_json TEXT NOT NULL, expires_at BIGINT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS admin_credentials (
        username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      )`,
      `CREATE TABLE IF NOT EXISTS data_export_jobs (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, created_by TEXT NOT NULL,
        format TEXT NOT NULL CHECK (format IN ('csv','json','xlsx','pdf')),
        categories TEXT NOT NULL, filters TEXT NOT NULL,
        selection_mode TEXT NOT NULL CHECK (selection_mode IN ('all','selected')),
        selected_ids TEXT NOT NULL, category_counts TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed')),
        record_count INTEGER NOT NULL DEFAULT 0, processed_count INTEGER NOT NULL DEFAULT 0,
        file_size INTEGER NOT NULL DEFAULT 0, storage_key TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
        completed_at TEXT, download_count INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_started_at BIGINT NOT NULL, request_count INTEGER NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at)",
      "CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON order_status_history(order_id,id)",
      "CREATE INDEX IF NOT EXISTS idx_order_messages_order ON order_messages(order_id,id)",
      "CREATE INDEX IF NOT EXISTS idx_customer_reviews_order_id ON customer_reviews(order_id)",
      "CREATE INDEX IF NOT EXISTS idx_payment_transactions_order ON payment_transactions(order_id,created_at,id)",
      "CREATE INDEX IF NOT EXISTS idx_payment_transactions_reference ON payment_transactions(reference_transaction_id)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_transactions_void_once ON payment_transactions(reference_transaction_id) WHERE transaction_type='void'",
      "CREATE INDEX IF NOT EXISTS idx_data_export_jobs_owner_created ON data_export_jobs(created_by,created_at)",
      "ALTER TABLE data_export_jobs ADD COLUMN IF NOT EXISTS request_hash TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0)",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS available INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS featured INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS discount_type TEXT",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS discount_value INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS discount_starts_at TEXT",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS discount_ends_at TEXT",
      "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0)",
      "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS original_price INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS charged_price INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS discount_label TEXT NOT NULL DEFAULT ''",
      "UPDATE order_items SET original_price=unit_price WHERE original_price=0 AND unit_price<>0",
      "UPDATE order_items SET charged_price=unit_price WHERE charged_price=0 AND unit_price<>0",
      "ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recorded_by TEXT",
      "ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS created_at TEXT",
      "ALTER TABLE cafe_tables ADD COLUMN IF NOT EXISTS active INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE cafe_tables ADD COLUMN IF NOT EXISTS created_at TEXT",
      "ALTER TABLE expenses ADD COLUMN IF NOT EXISTS created_at TEXT",
      "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS created_at TEXT",
      "CREATE INDEX IF NOT EXISTS idx_menu_items_created_at ON menu_items(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_cafe_tables_created_at ON cafe_tables(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_coupons_created_at ON coupons(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_expenses_created_at ON expenses(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_customer_reviews_created_at ON customer_reviews(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_order_messages_created_at ON order_messages(created_at)",
      "CREATE INDEX IF NOT EXISTS idx_order_status_history_changed_at ON order_status_history(changed_at)",
      "CREATE INDEX IF NOT EXISTS idx_payment_transactions_created_at ON payment_transactions(created_at)",
      "ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','online'))",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_phone TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_area TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION",
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION",
      "CREATE INDEX IF NOT EXISTS idx_customer_reviews_status_item ON customer_reviews(status,menu_item_id,created_at)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_reviews_order_item ON customer_reviews(order_id,menu_item_id) WHERE order_id <> ''",
      "ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE cafe_tables ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE orders ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE order_access_tokens ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE order_message_reads ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE order_status_history ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE order_messages ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE order_items ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE expenses ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE finance_metadata ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE coupons ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE customer_reviews ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE app_seed_flags ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE website_settings ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE admin_credentials ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE data_export_jobs ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY",
    ];
    for (const statement of schema) await client.query(statement);

    const menuSeedFlag = "starter-menu-v1";
    const seededMenu = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", [menuSeedFlag]);
    if (!seededMenu.rowCount) {
      const menuCount = await client.query("SELECT COUNT(*) AS count FROM menu_items");
      if (Number(menuCount.rows[0].count) === 0) {
        const placeholders = seedItems.map((_, row) => {
          const offset = row * 7;
          return `($${offset + 1},$${offset + 2},$${offset + 3},$${offset + 4},$${offset + 5},$${offset + 6},$${offset + 7})`;
        });
        const createdAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        await client.query(
          `INSERT INTO menu_items (name,category,description,price,image,featured,created_at) VALUES ${placeholders.join(",")}`,
          seedItems.flatMap((item) => [...item, createdAt]),
        );
      }
      await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", [menuSeedFlag]);
    }

    const demoFlag = "demo-reviews-v1";
    const seededDemo = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", [demoFlag]);
    if (!seededDemo.rowCount) {
      const itemRows = await client.query("SELECT id,name FROM menu_items WHERE name = ANY($1::text[])", [demoReviews.map(([itemName]) => itemName)]);
      const itemsByName = new Map(itemRows.rows.map((item) => [item.name, item]));
      const matchingReviews = demoReviews.flatMap(([itemName, customerName, rating, content, daysAgo]) => {
        const item = itemsByName.get(itemName);
        if (!item) return [];
        const reviewerHash = createHmac("sha256", sessionSecret).update(`demo-review-v1:${item.id}`).digest("hex");
        return [[item.id, item.name, customerName, reviewerHash, rating, content, daysAgo]];
      });
      if (matchingReviews.length) {
        const placeholders = matchingReviews.map((_, row) => {
          const offset = row * 7;
          return `($${offset + 1},$${offset + 2},$${offset + 3},$${offset + 4},$${offset + 5},$${offset + 6},0,1,'approved',to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - ($${offset + 7}::integer * INTERVAL '1 day'),'YYYY-MM-DD HH24:MI:SS'))`;
        });
        await client.query(
          `INSERT INTO customer_reviews
            (menu_item_id,menu_item_name,customer_name,reviewer_hash,rating,content,verified,is_demo,status,created_at)
           VALUES ${placeholders.join(",")}
           ON CONFLICT (menu_item_id,reviewer_hash) DO NOTHING`,
          matchingReviews.flat(),
        );
      }
      await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", [demoFlag]);
    }

    const tableSeedFlag = "starter-tables-v1";
    const seededTables = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", [tableSeedFlag]);
    if (!seededTables.rowCount) {
      const tableCount = await client.query("SELECT COUNT(*) AS count FROM cafe_tables");
      if (Number(tableCount.rows[0].count) === 0) {
        const createdAt = new Date().toISOString().slice(0, 19).replace("T", " ");
        await client.query("INSERT INTO cafe_tables (table_number,created_at) SELECT lpad(number::text,2,'0'),$1 FROM generate_series(1,8) AS table_numbers(number) ON CONFLICT DO NOTHING", [createdAt]);
      }
      await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", [tableSeedFlag]);
    }
    const couponSeedFlag = "starter-coupon-royal10-v1";
    const seededCoupon = await client.query("SELECT 1 FROM app_seed_flags WHERE flag=$1", [couponSeedFlag]);
    if (!seededCoupon.rowCount) {
      const starterCouponCreatedAt = new Date().toISOString().slice(0, 19).replace("T", " ");
      await client.query("INSERT INTO coupons (code,discount_percent,active,created_at) VALUES ('ROYAL10',10,1,$1) ON CONFLICT DO NOTHING", [starterCouponCreatedAt]);
      await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", [couponSeedFlag]);
    }
    await client.query(
      "INSERT INTO finance_metadata (metadata_key,value) VALUES ('tracking_started_at',$1) ON CONFLICT DO NOTHING",
      [new Date().toISOString()],
    );
    await client.query("INSERT INTO website_settings (id,settings) VALUES (1,$1) ON CONFLICT DO NOTHING", [JSON.stringify(defaultSiteSettings)]);
    await client.query(`INSERT INTO order_message_reads (order_id,last_read_message_id)
      SELECT order_id,MAX(id) FROM order_messages GROUP BY order_id
      ON CONFLICT (order_id) DO NOTHING`);
    await client.query("INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING", [postgresSchemaVersionFlag]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
