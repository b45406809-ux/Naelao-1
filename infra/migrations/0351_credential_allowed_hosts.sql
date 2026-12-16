-- D11.8.3: hosts a stored credential may be sent to. NULL = legacy unrestricted.
ALTER TABLE space_credentials ADD COLUMN allowed_hosts_json TEXT;
