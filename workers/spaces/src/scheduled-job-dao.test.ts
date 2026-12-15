import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { insertScheduledJobRow } from "./scheduled-job-dao.js";

const schema = [`CREATE TABLE scheduled_jobs (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
  name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}',
  agent_id TEXT, goal TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL,
  approved_actions_json TEXT NOT NULL, max_run_credits INTEGER NOT NULL, enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT
)`];

const row = (id: string, seedBatchId?: string) => ({
  id, spaceId: "space-1", tenantId: "tenant-1", projectId: "bot-1", name: "Weekly fixture", cronExpression: "0 9 * * 1",
  scriptName: "", paramsJson: "{}", agentId: null, goal: null, quietHoursStart: null, quietHoursEnd: null,
  quietHoursTimezone: "UTC", approvedActionsJson: "[]", maxRunCredits: 0, enabled: false,
  createdAt: "2025-01-01T00:00:00.000Z", createdByUserId: "owner-1", workflowTemplateId: null, seedBatchId,
});

describe("scheduled job DAO", () => {
  it("keeps Product rows untagged and persists disabled QA rows through the same writer", async () => {
    const db = createFakeD1(schema);
    expect(await insertScheduledJobRow(db, row("product-1"))).toBe(1);
    expect(await insertScheduledJobRow(db, row("qa-1", "batch-1"))).toBe(1);
    const rows = db.db.prepare("SELECT id,seed_batch_id,enabled FROM scheduled_jobs ORDER BY id").all();
    expect(rows).toEqual([{ id: "product-1", seed_batch_id: null, enabled: 0 }, { id: "qa-1", seed_batch_id: "batch-1", enabled: 0 }]);
    expect(await insertScheduledJobRow(db, row("qa-1", "batch-1"))).toBe(0);
  });
});
