-- New micro-USD columns are nullable because legacy rows cannot be reconstructed from rounded credits.
-- Keep cost_credits as historical read-only compatibility data.
ALTER TABLE usage_events ADD COLUMN charge_micros INTEGER CHECK (charge_micros IS NULL OR charge_micros >= 0);
ALTER TABLE usage_events ADD COLUMN provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0);
