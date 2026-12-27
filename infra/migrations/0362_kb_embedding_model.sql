-- The model each document's vectors were made with. NULL means unknown, so the knowledge worker re-embeds it.
ALTER TABLE kb_documents ADD COLUMN embedding_model TEXT;
CREATE INDEX IF NOT EXISTS idx_kb_documents_embedding_model ON kb_documents(status, embedding_model);
