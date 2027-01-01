import type { BlueprintWorkflowSource } from "@naelao/agent-sdk";

/** The workflows an author named, from their own Space only. Null when any id is not an instruction-based workflow
 * there (master spec Part 33, P33.03). Reads the name, time and instruction and nothing else. */
export async function selectTemplateWorkflows(db: D1Database, tenantId: string, spaceId: string, ids: unknown): Promise<BlueprintWorkflowSource[] | null> {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || ids.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    || new Set(ids).size !== ids.length) return null;
  const rows = await db.prepare(`SELECT project_id AS projectId, name, cron_expression AS cron, tz, goal FROM scheduled_jobs
    WHERE space_id=? AND tenant_id=? AND script_name='' AND COALESCE(goal,'')!='' AND id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at, id`)
    .bind(spaceId, tenantId, ...ids).all<BlueprintWorkflowSource>();
  return rows.results?.length === ids.length ? rows.results : null;
}
