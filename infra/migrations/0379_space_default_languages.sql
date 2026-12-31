-- D22.M6.1: the language a Space's new members start in, set by an admin.
CREATE TABLE IF NOT EXISTS space_default_languages (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  language TEXT NOT NULL
);
