-- Part 33 P33.02: signed extension releases a partner offers to other customers. Holds the partner's code and
-- public key only; nothing about who installs it is written here.
CREATE TABLE IF NOT EXISTS partner_releases (
  id TEXT PRIMARY KEY,
  publisher_tenant_id TEXT NOT NULL,
  publisher_space_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  artifact_paths_json TEXT NOT NULL,
  publisher_id TEXT NOT NULL,
  publisher_key_id TEXT NOT NULL,
  public_key_b64url TEXT NOT NULL,
  publisher_signature TEXT NOT NULL,
  publisher_payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','listed','rejected','revoked')),
  submitted_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  UNIQUE(extension_id, version)
);
CREATE INDEX IF NOT EXISTS idx_partner_releases_publisher ON partner_releases (publisher_tenant_id, publisher_space_id);
CREATE INDEX IF NOT EXISTS idx_partner_releases_status ON partner_releases (status, extension_id);
