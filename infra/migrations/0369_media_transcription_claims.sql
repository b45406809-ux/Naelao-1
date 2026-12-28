-- D12.8.3: two copies of a voice note that arrive together are transcribed once. Keyed by a hash of the
-- audio only; a claim lasts a minute.
CREATE TABLE IF NOT EXISTS media_transcription_claims (
  claim_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
