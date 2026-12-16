-- D12b.8.2: persisted sender authentication result (DMARC-derived) per inbound message.
ALTER TABLE nemail_messages ADD COLUMN sender_auth_json TEXT;
