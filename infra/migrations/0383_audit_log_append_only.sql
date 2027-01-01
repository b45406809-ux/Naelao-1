-- Part 30 P30.06: an audit entry is never edited, and is deleted only while the retention job holds the gate open.
CREATE TABLE IF NOT EXISTS audit_retention_gate (open INTEGER NOT NULL);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log_is_append_only'); END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
WHEN NOT EXISTS (SELECT 1 FROM audit_retention_gate)
BEGIN SELECT RAISE(ABORT, 'audit_log_is_append_only'); END;
