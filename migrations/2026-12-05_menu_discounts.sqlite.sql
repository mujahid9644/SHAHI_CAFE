BEGIN IMMEDIATE;

ALTER TABLE menu_items ADD COLUMN discount_type TEXT;
ALTER TABLE menu_items ADD COLUMN discount_value INTEGER NOT NULL DEFAULT 0;
ALTER TABLE menu_items ADD COLUMN discount_starts_at TEXT;
ALTER TABLE menu_items ADD COLUMN discount_ends_at TEXT;

ALTER TABLE order_items ADD COLUMN original_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN charged_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN discount_label TEXT NOT NULL DEFAULT '';

UPDATE order_items SET original_price=unit_price WHERE original_price=0 AND unit_price<>0;
UPDATE order_items SET charged_price=unit_price WHERE charged_price=0 AND unit_price<>0;

COMMIT;
