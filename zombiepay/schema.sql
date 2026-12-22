PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS gateway_payments (
  id TEXT PRIMARY KEY,
  shop_order_number TEXT NOT NULL,
  shop_order_public_id TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  description TEXT,
  return_url TEXT,
  metadata TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'succeeded', 'failed', 'cancelled', 'expired')),
  scenario TEXT NOT NULL DEFAULT 'success'
    CHECK (scenario IN ('success', 'declined', 'insufficient_funds', 'cancelled', 'expired', 'delayed', 'duplicate_webhook', 'retry_webhook')),
  payment_method TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  error_code TEXT,
  error_message TEXT,
  confirmation_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  paid_at TEXT,
  finalized_at TEXT,
  finalize_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gateway_payments_status ON gateway_payments(status);
CREATE INDEX IF NOT EXISTS idx_gateway_payments_order ON gateway_payments(shop_order_number);

CREATE TABLE IF NOT EXISTS gateway_refunds (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES gateway_payments(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gateway_refunds_payment ON gateway_refunds(payment_id);

CREATE TABLE IF NOT EXISTS gateway_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  payment_id TEXT NOT NULL REFERENCES gateway_payments(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_status_code INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gateway_webhook_due ON gateway_webhook_events(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_gateway_webhook_payment ON gateway_webhook_events(payment_id);
CREATE INDEX IF NOT EXISTS idx_gateway_webhook_event_id ON gateway_webhook_events(event_id);
