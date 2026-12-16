-- D01.W7 builder TOTP 2FA: additive columns on users plus the backup-code table.
-- Secrets are sealed with a key derived from the platform secret (workers/auth/src/totp-box.ts).
ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
ALTER TABLE users ADD COLUMN totp_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_locked_until_ms INTEGER;
CREATE TABLE IF NOT EXISTS user_backup_codes (
  user_id    TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, code_hash)
);
