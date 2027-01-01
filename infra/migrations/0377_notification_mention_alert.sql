-- D22.W12 / 11.G6: the "Someone @mentions you" browser-alert switch. On by default, like the others.
ALTER TABLE notification_preferences ADD COLUMN alert_mention INTEGER NOT NULL DEFAULT 1 CHECK (alert_mention IN (0, 1));
