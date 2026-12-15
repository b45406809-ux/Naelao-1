-- Usage billing model step B2: LLM usage_events rows record the input/output token split next to the summed
-- `quantity` (quantity stays input + output so every existing quota SUM is unchanged). Additive and nullable:
-- Billing names these columns only for rows whose caller supplied them, so it is safe to apply before or after
-- the Billing and Agents code that writes them. Not applied remotely by the task that added it.
ALTER TABLE usage_events ADD COLUMN input_tokens INTEGER;
ALTER TABLE usage_events ADD COLUMN output_tokens INTEGER;
