-- D12.M9.2: a Telegram bot of its own for one Naelao bot. Its pairings live in channel_pairings as '<bot_id>:<chat_id>'.
CREATE TABLE IF NOT EXISTS bot_telegram_connections (
  bot_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  username TEXT NOT NULL,
  credential_name TEXT NOT NULL,
  webhook_secret_sha256 TEXT NOT NULL,
  link_code_sha256 TEXT,
  link_expires_at INTEGER,
  link_user_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, space_id, project_id)
);
