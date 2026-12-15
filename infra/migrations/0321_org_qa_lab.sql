-- Mark disposable staging seed tenants so internal bulk seeding can fail closed by default.
-- Existing and newly registered organizations remain ordinary tenants unless the authorized
-- staging seed-org flow explicitly sets qa_lab=1.
ALTER TABLE orgs ADD COLUMN qa_lab INTEGER NOT NULL DEFAULT 0 CHECK (qa_lab IN (0, 1));
