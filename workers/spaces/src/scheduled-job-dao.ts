import type { D1Database } from "@cloudflare/workers-types";

export interface ScheduledJobInsert {
  id: string;
  spaceId: string;
  tenantId: string;
  projectId: string;
  name: string;
  cronExpression: string;
  scriptName: string;
  paramsJson: string;
  agentId: string | null;
  goal: string | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string;
  approvedActionsJson: string;
  maxRunCredits: number;
  enabled: boolean;
  createdAt: string;
  createdByUserId: string | null;
  workflowTemplateId: string | null;
  seedBatchId?: string | null;
}

/** Shared Product/QA writer. QA rows use the additive batch column; ordinary rows remain NULL. */
export async function insertScheduledJobRow(database: D1Database, row: ScheduledJobInsert): Promise<number> {
  const seeded = typeof row.seedBatchId === "string" && row.seedBatchId.length > 0;
  const columns = "id,space_id,tenant_id,project_id,name,cron_expression,script_name,params,agent_id,goal," +
    "quiet_hours_start,quiet_hours_end,quiet_hours_timezone,approved_actions_json,max_run_credits,enabled," +
    "created_at,updated_at,created_by_user_id,workflow_template_id" + (seeded ? ",seed_batch_id" : "");
  const values = "?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?" + (seeded ? ",?" : "");
  const result = await database.prepare("INSERT OR IGNORE INTO scheduled_jobs (" + columns + ") VALUES (" + values + ")")
    .bind(row.id, row.spaceId, row.tenantId, row.projectId, row.name, row.cronExpression, row.scriptName,
      row.paramsJson, row.agentId, row.goal, row.quietHoursStart, row.quietHoursEnd, row.quietHoursTimezone,
      row.approvedActionsJson, row.maxRunCredits, row.enabled ? 1 : 0, row.createdAt, row.createdAt,
      row.createdByUserId, row.workflowTemplateId, ...(seeded ? [row.seedBatchId] : [])).run();
  return result.meta.changes;
}
