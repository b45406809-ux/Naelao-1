-- Who connected an app account, and whether they shared it with the Space. A sign-in (Composio, Pipedream or
-- OAuth) is its owner's alone until shared. Rows from before this have no owner: only the Space's owner or an
-- admin can use them until they share. Additive only.
ALTER TABLE mcp_servers ADD COLUMN connected_by TEXT;
ALTER TABLE mcp_servers ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
