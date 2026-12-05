BEGIN;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS discount_type TEXT,
  ADD COLUMN IF NOT EXISTS discount_value INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_starts_at TEXT,
  ADD COLUMN IF NOT EXISTS discount_ends_at TEXT;

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS original_price INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS charged_price INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_label TEXT NOT NULL DEFAULT '';

UPDATE order_items SET original_price=unit_price WHERE original_price=0 AND unit_price<>0;
UPDATE order_items SET charged_price=unit_price WHERE charged_price=0 AND unit_price<>0;

COMMIT;
