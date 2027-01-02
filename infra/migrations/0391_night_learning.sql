-- D05.M8.10: nightly learning, per person and bot. Cases are kept 14 days; tips stay until undone or erased.
CREATE TABLE IF NOT EXISTS night_learning_settings (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  caller_role TEXT NOT NULL,
  timezone TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  last_night TEXT,
  last_note TEXT,
  PRIMARY KEY (tenant_id, space_id, bot_id, user_id)
);
CREATE TABLE IF NOT EXISTS night_learning_cases (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  private INTEGER NOT NULL,
  kind TEXT NOT NULL,
  request TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_night_learning_cases_person ON night_learning_cases (tenant_id, space_id, user_id, bot_id, created_at);
CREATE TABLE IF NOT EXISTS night_learning_tips (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tip TEXT NOT NULL,
  signature TEXT NOT NULL,
  private INTEGER NOT NULL,
  status TEXT NOT NULL,
  note TEXT NOT NULL,
  strikes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_night_learning_tips_person ON night_learning_tips (tenant_id, space_id, user_id, bot_id, created_at);
