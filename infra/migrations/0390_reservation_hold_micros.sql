-- D10.M11.6: what a model call is expected to cost, at the model's own price, so that a hold does not count every
-- token as a millionth of a dollar. NULL keeps the old reckoning. It is not a ceiling on the charge.
ALTER TABLE llm_token_reservations ADD COLUMN hold_micros INTEGER;
