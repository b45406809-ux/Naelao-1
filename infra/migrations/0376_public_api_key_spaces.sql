-- 11.G7: keys bind to a Space (and optionally one bot), have a per-minute limit, and remember the chats and runs
-- they opened so a key can read nothing else. A key without a Space opens nothing on the public API.
ALTER TABLE public_api_keys ADD COLUMN space_id TEXT;
ALTER TABLE public_api_keys ADD COLUMN bot_id TEXT;
ALTER TABLE public_api_keys ADD COLUMN per_minute_limit INTEGER NOT NULL DEFAULT 60 CHECK (per_minute_limit BETWEEN 1 AND 600);
CREATE TABLE IF NOT EXISTS public_api_key_minute (
  key_id TEXT NOT NULL,
  minute TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (key_id, minute)
);
CREATE TABLE IF NOT EXISTS public_api_chats (
  session_id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS public_api_runs (
  run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, run_id)
);
