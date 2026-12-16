-- 11.G7: public API keys with scopes (hash only) and a per-day usage counter.
CREATE TABLE IF NOT EXISTS public_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at TEXT,
  daily_request_limit INTEGER NOT NULL DEFAULT 10000 CHECK (daily_request_limit BETWEEN 1 AND 1000000),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_public_api_keys_tenant ON public_api_keys (tenant_id, status);
CREATE TABLE IF NOT EXISTS public_api_key_usage (
  key_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (key_id, usage_date)
);
