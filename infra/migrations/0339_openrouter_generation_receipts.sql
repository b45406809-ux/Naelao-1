-- Retain per-generation evidence for the daily OpenRouter reconciliation sample.
CREATE TABLE IF NOT EXISTS openrouter_generation_receipts (
  usage_event_id TEXT NOT NULL,
  generation_id TEXT NOT NULL CHECK (length(generation_id) BETWEEN 5 AND 128 AND generation_id GLOB 'gen-*'),
  model_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (usage_event_id, generation_id)
);
CREATE INDEX IF NOT EXISTS idx_openrouter_generation_lookup
  ON openrouter_generation_receipts(generation_id, usage_event_id);
