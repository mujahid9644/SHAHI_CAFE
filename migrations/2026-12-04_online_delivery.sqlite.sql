PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;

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
  status,subtotal,discount,coupon_code,total,created_at
FROM orders;

DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;

CREATE TABLE IF NOT EXISTS order_message_reads (
  order_id TEXT PRIMARY KEY NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO order_message_reads (order_id,last_read_message_id)
SELECT order_id,MAX(id) FROM order_messages GROUP BY order_id;

COMMIT;
PRAGMA foreign_keys = ON;
PRAGMA foreign_key_check;
