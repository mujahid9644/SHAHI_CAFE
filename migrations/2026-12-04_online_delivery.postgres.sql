BEGIN;

ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','online'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_area TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION;

CREATE TABLE IF NOT EXISTS order_message_reads (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  last_read_message_id BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
ALTER TABLE order_message_reads ENABLE ROW LEVEL SECURITY;
INSERT INTO order_message_reads (order_id,last_read_message_id)
SELECT order_id,MAX(id) FROM order_messages GROUP BY order_id
ON CONFLICT (order_id) DO NOTHING;

COMMIT;
