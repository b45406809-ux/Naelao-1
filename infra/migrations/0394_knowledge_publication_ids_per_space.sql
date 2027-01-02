-- A collection id only has to be unique within its Space: extensions ship fixed ids such as "support_articles",
-- contract: 2027-01-02 rebuild with every row kept. Only publishing a collection uses the old key, and it fails for the moment between this migration and the knowledge worker deploy.
-- and one Space using it must not take it from every other. The two tables keyed on the id alone are rebuilt.
-- Children are copied before the old tables go, so the old cascade has nothing of ours left to delete.
DROP TRIGGER IF EXISTS kb_external_publication_documents_scope_insert;
DROP TRIGGER IF EXISTS kb_external_publication_documents_scope_update;
DROP TRIGGER IF EXISTS kb_external_publication_document_delete;

CREATE TABLE kb_external_publications_v2 (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  mutation_token TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  archived_by TEXT,
  PRIMARY KEY(space_id, id)
);
INSERT INTO kb_external_publications_v2
  (id,tenant_id,space_id,project_id,name,created_by,created_at,updated_at,revision,mutation_token,archived_at,archived_by)
SELECT id,tenant_id,space_id,project_id,name,created_by,created_at,updated_at,revision,mutation_token,archived_at,archived_by
FROM kb_external_publications;

CREATE TABLE kb_external_publication_documents_v2 (
  publication_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  publication_revision INTEGER NOT NULL DEFAULT 1 CHECK(publication_revision >= 1),
  PRIMARY KEY(space_id, publication_id, document_id),
  FOREIGN KEY(space_id, publication_id) REFERENCES kb_external_publications_v2(space_id, id) ON DELETE CASCADE
);
INSERT INTO kb_external_publication_documents_v2
  (publication_id,tenant_id,space_id,project_id,document_id,added_at,publication_revision)
SELECT publication_id,tenant_id,space_id,project_id,document_id,added_at,publication_revision
FROM kb_external_publication_documents;

DROP TABLE kb_external_publication_documents;
DROP TABLE kb_external_publications;
ALTER TABLE kb_external_publications_v2 RENAME TO kb_external_publications;
ALTER TABLE kb_external_publication_documents_v2 RENAME TO kb_external_publication_documents;

CREATE INDEX idx_kb_external_publications_scope
  ON kb_external_publications(tenant_id, space_id, project_id);
CREATE INDEX idx_kb_external_publication_documents_document
  ON kb_external_publication_documents(tenant_id, space_id, project_id, document_id);
CREATE INDEX idx_kb_external_publication_documents_revision
  ON kb_external_publication_documents(tenant_id,space_id,project_id,publication_id,publication_revision,document_id);

CREATE TRIGGER kb_external_publication_documents_scope_insert
BEFORE INSERT ON kb_external_publication_documents
WHEN NOT EXISTS (
  SELECT 1 FROM kb_external_publications p
  WHERE p.id=NEW.publication_id AND p.tenant_id=NEW.tenant_id
    AND p.space_id=NEW.space_id AND p.project_id=NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'external publication scope mismatch'); END;

CREATE TRIGGER kb_external_publication_documents_scope_update
BEFORE UPDATE ON kb_external_publication_documents
WHEN NOT EXISTS (
  SELECT 1 FROM kb_external_publications p
  WHERE p.id=NEW.publication_id AND p.tenant_id=NEW.tenant_id
    AND p.space_id=NEW.space_id AND p.project_id=NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'external publication scope mismatch'); END;

CREATE TRIGGER kb_external_publication_document_delete
AFTER DELETE ON kb_documents
BEGIN
  DELETE FROM kb_external_publication_documents
  WHERE document_id=OLD.id AND tenant_id=OLD.tenant_id AND space_id=OLD.space_id
    AND project_id=COALESCE(OLD.project_id, '_space');
END;

-- A deleted id stays retired in its own Space only.
CREATE TABLE kb_external_publication_tombstones_v2 (
  publication_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  deleted_revision INTEGER NOT NULL CHECK(deleted_revision >= 1),
  deleted_by TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY(space_id, publication_id)
);
INSERT INTO kb_external_publication_tombstones_v2
  (publication_id,tenant_id,space_id,project_id,deleted_revision,deleted_by,deleted_at)
SELECT publication_id,tenant_id,space_id,project_id,deleted_revision,deleted_by,deleted_at
FROM kb_external_publication_tombstones;
DROP TABLE kb_external_publication_tombstones;
ALTER TABLE kb_external_publication_tombstones_v2 RENAME TO kb_external_publication_tombstones;
CREATE INDEX idx_kb_external_publication_tombstones_scope
  ON kb_external_publication_tombstones(tenant_id,space_id,project_id,deleted_at);
