-- Preserve legacy credits and provider USD while making new decision settlements exact to micro-USD.
ALTER TABLE decision_call_reservations ADD COLUMN charge_micros INTEGER CHECK (charge_micros IS NULL OR charge_micros >= 0);
ALTER TABLE decision_call_reservations ADD COLUMN provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0);
