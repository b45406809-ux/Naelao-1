-- Keep price state explicit: zero charge is a valid known outcome, while unpriced usage is separately labelled.
-- Legacy rows remain NULL because older credit values cannot reliably reconstruct their source state.
ALTER TABLE usage_events ADD COLUMN price_status TEXT
  CHECK (price_status IS NULL OR price_status IN ('priced','unpriced','estimated','missing'));
