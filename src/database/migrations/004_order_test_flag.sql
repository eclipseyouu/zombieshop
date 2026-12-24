PRAGMA foreign_keys = ON;

ALTER TABLE orders ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_orders_is_test ON orders(is_test);
