-- Discover → Workflows: the published workflow template catalogue. Additive only.
-- A workflow template is a ready-made scheduled job: a goal for a bot, a cron schedule, the actions
-- it may take without asking and a per-run credit ceiling. "Add to Space" creates an ordinary
-- scheduled_jobs row through POST /spaces/:spaceId/scheduled-jobs; nothing here runs by itself.
--   suits_roles_json         bot areas the template is written for (matched against a bot's name and
--                            description for the "Fits your <bot> area" reason).
--   required_apps_json       connected-app keys (mcp_servers.name) the goal reads from; [] = none.
--   approved_actions_json    prebuilt operations the job may run without asking (validated by
--                            @naelao/security validateScheduledJobGrantConfig on create).
--   max_run_credits          the per-run spend ceiling the job is created with (enforced at run time).
--   declared_credits_per_run the template author's declared estimate, shown as "est." until this
--                            Space has measured runs of jobs created from the template.
-- scheduled_jobs.workflow_template_id links a job to the template it came from, so Discover can
-- measure comparable runs (usage_events joined by run_id) instead of repeating the declared figure.
CREATE TABLE IF NOT EXISTS workflow_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  suits_roles_json TEXT NOT NULL DEFAULT '[]',
  required_apps_json TEXT NOT NULL DEFAULT '[]',
  cron_expression TEXT NOT NULL,
  goal TEXT NOT NULL,
  approved_actions_json TEXT NOT NULL DEFAULT '[]',
  max_run_credits INTEGER NOT NULL DEFAULT 0 CHECK (max_run_credits >= 0),
  declared_credits_per_run INTEGER CHECK (declared_credits_per_run IS NULL OR declared_credits_per_run >= 0),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'retired')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_workflow_templates_status ON workflow_templates(status, sort_order);

ALTER TABLE scheduled_jobs ADD COLUMN workflow_template_id TEXT;
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_workflow_template
  ON scheduled_jobs(space_id, workflow_template_id) WHERE workflow_template_id IS NOT NULL;

-- Seed: generic templates that use only capabilities the product has today (the bot's own files,
-- connected apps through mcp-connector, and notify.owner). Each one reports to the owner and sends
-- nothing to anyone else. Credit figures are the author's declared estimates, not measurements.
INSERT OR IGNORE INTO workflow_templates
  (id, name, description, suits_roles_json, required_apps_json, cron_expression, goal,
   approved_actions_json, max_run_credits, declared_credits_per_run, status, sort_order)
VALUES
  ('wft_weekly_inbox_summary', 'Weekly inbox summary',
   'Every Monday morning the bot reads last week''s email and sends you a short summary of what needs a reply.',
   '["inbox","email","assistant","admin","office","support"]', '["gmail"]', '0 8 * * 1',
   'Read the emails received in the last 7 days in the connected Gmail account. Group them by sender and topic, list the ones that still need a reply with a one-line reason each, and send the owner one short summary. Do not reply to, archive or delete any email.',
   '["notify.owner"]', 40, 10, 'published', 10),
  ('wft_daily_stock_count_reminder', 'Daily stock-count reminder',
   'Each weekday the bot checks the stock list in its files and tells you which items are running low.',
   '["stock","inventory","warehouse","operations","shop","store"]', '[]', '0 7 * * 1-5',
   'Open the stock list in this bot''s files (a spreadsheet or CSV with item, count and reorder level). List every item at or below its reorder level and send the owner one short reminder to count and reorder them. If there is no stock list yet, tell the owner where to put one. Do not change the file.',
   '["notify.owner"]', 20, 4, 'published', 20),
  ('wft_monthly_invoice_follow_up', 'Monthly invoice follow-up',
   'On the 1st of each month the bot lists unpaid, overdue invoices and drafts a polite follow-up for each, for you to send.',
   '["finance","accounts","bookkeeping","invoices","billing","admin"]', '["xero"]', '0 9 1 * *',
   'In the connected Xero account, list invoices that are unpaid and past their due date. For each one, draft a short, polite follow-up message to the customer. Send the owner the list with the drafts for review. Do not send anything to customers and do not change any invoice.',
   '["notify.owner"]', 60, 15, 'published', 30),
  ('wft_weekly_deal_review', 'Weekly deal review',
   'Every Friday afternoon the bot reviews open HubSpot deals and tells you which ones have gone quiet.',
   '["sales","crm","deals","pipeline","growth"]', '["hubspot"]', '0 15 * * 5',
   'In the connected HubSpot account, list open deals and their stages. Flag deals with no activity in the last 14 days and deals past their close date, and send the owner one short review. Do not edit any deal or contact.',
   '["notify.owner"]', 40, 8, 'published', 40);
