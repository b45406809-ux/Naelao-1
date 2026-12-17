-- Founding Member checkout (naelao.com). Apply to the D1 database bound as WAITLIST_DB:
--   wrangler d1 execute naelao-waitlist --remote --file schema/founding.sql   (production write: owner-gated)
CREATE TABLE IF NOT EXISTS founding_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                 -- 'page_view' is not stored; only 'checkout_start' and 'checkout_closed'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS founding_members (
  payment_id TEXT PRIMARY KEY,        -- Whop pay_... id; makes webhook redelivery idempotent
  email TEXT,
  status TEXT NOT NULL DEFAULT 'paid',-- 'paid' | 'refunded'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  refunded_at TEXT
);
