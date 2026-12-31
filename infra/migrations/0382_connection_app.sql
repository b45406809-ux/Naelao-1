-- Part 28 (P28.11): a second account of one app is its own connection. `name` stays unique per account;
-- `app` says which app it is, and is NULL where the name already does.
ALTER TABLE mcp_servers ADD COLUMN app TEXT;
