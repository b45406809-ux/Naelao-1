-- D12.M8: the website chat. A Space turns it on for a list of sites; visitors get a short-lived token.
CREATE TABLE IF NOT EXISTS website_widgets (
  space_id        TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  public_id       TEXT NOT NULL UNIQUE,
  allowed_origins TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS website_widget_usage (
  space_id   TEXT NOT NULL,
  bucket     TEXT NOT NULL,
  count      INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, bucket)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_website_widget_usage_expiry ON website_widget_usage (expires_at);
