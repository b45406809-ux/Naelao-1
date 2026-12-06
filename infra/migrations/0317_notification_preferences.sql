-- Per-user notification preferences for one Space (Activity page): which browser alerts are
-- pushed, quiet hours and the opt-in daily digest. Additive only. A missing row means the defaults
-- (every push on, no quiet hours, no digest), which reproduces the behaviour before this table.
-- Preferences gate push delivery only; in-app activity items are always recorded.
CREATE TABLE IF NOT EXISTS notification_preferences (
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  alert_decision INTEGER NOT NULL DEFAULT 1 CHECK (alert_decision IN (0, 1)),
  alert_failure INTEGER NOT NULL DEFAULT 1 CHECK (alert_failure IN (0, 1)),
  alert_sign_in INTEGER NOT NULL DEFAULT 1 CHECK (alert_sign_in IN (0, 1)),
  alert_credits INTEGER NOT NULL DEFAULT 1 CHECK (alert_credits IN (0, 1)),
  alert_routine INTEGER NOT NULL DEFAULT 1 CHECK (alert_routine IN (0, 1)),
  quiet_enabled INTEGER NOT NULL DEFAULT 0 CHECK (quiet_enabled IN (0, 1)),
  quiet_start TEXT NOT NULL DEFAULT '22:00',
  quiet_end TEXT NOT NULL DEFAULT '07:00',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  digest_enabled INTEGER NOT NULL DEFAULT 0 CHECK (digest_enabled IN (0, 1)),
  digest_time TEXT NOT NULL DEFAULT '08:00',
  digest_channel TEXT NOT NULL DEFAULT 'in_app',
  -- Local date (YYYY-MM-DD, in `timezone`) of the last digest claimed; one digest per local day.
  digest_last_local_date TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_notification_preferences_digest
  ON notification_preferences (digest_enabled, space_id, user_id);

CREATE INDEX IF NOT EXISTS idx_notification_preferences_tenant
  ON notification_preferences (tenant_id);
