-- Audit writer columns: writeAudit names these and the 0005 shape lacks them.
ALTER TABLE audit_log ADD COLUMN actor_role TEXT;
ALTER TABLE audit_log ADD COLUMN action TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE audit_log ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE audit_log ADD COLUMN ip TEXT;
ALTER TABLE audit_log ADD COLUMN user_agent TEXT;
