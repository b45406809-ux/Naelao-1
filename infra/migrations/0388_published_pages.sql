-- D10.M11.9: one row for each public page that is live, so a plan can count an account's published sites.
CREATE TABLE IF NOT EXISTS published_pages (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, app_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_published_pages_tenant ON published_pages (tenant_id);
