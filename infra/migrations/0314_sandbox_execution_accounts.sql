-- Shared Space computers: each project bot runs commands as its own Linux account on the Space's one computer.
-- The account recorded per execution lets the sandboxes worker cap how many accounts are busy at once.
ALTER TABLE sandbox_executions ADD COLUMN account TEXT;
CREATE INDEX IF NOT EXISTS idx_sandbox_executions_busy_accounts
  ON sandbox_executions(computer_id, status, account);
