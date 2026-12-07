// GET /spaces/:spaceId/workflow-templates — Discover → Workflows: the published workflow template
// catalogue (migration 0320), with what this Space needs to judge each one.
//
// For every template the response carries:
//   - required_apps: each app key the goal reads from and whether this Space has an enabled
//     connection whose name contains it (Composio and Pipedream name apps by slug, e.g. "hubspot",
//     "xero_accounting_api"), so the card can say "Connect Xero first" instead of failing later;
//   - credits: the measured average credits per finished run of jobs this Space created from the
//     template (usage_events joined by run_id), or the author's declared figure marked
//     measured:false when the Space has no such runs yet;
//   - added_job_ids: jobs already created from it here, so the card can say "Added".
// suits_roles is returned as data; the page matches it against the Space's bots for the "Fits
// your <bot> area" reason, since bots live in the SpaceDO, not in this D1 database.
//
// "Add to Space" is POST /spaces/:spaceId/scheduled-jobs with workflow_template_id: that route
// loads the template and creates an ordinary scheduled job from it (resolveWorkflowTemplateJob).
import type { Hono } from "hono";
import { requireSpaceMembership } from "../space-auth.js";

export interface WorkflowTemplateRoutesEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
}

export const WORKFLOW_TEMPLATES_PATH = "/spaces/:spaceId/workflow-templates";
const TEMPLATE_ID = /^wft_[a-z0-9_]{1,80}$/;

interface TemplateRow {
  id: string;
  name: string;
  description: string;
  suits_roles_json: string;
  required_apps_json: string;
  cron_expression: string;
  goal: string;
  approved_actions_json: string;
  max_run_credits: number;
  declared_credits_per_run: number | null;
}

function stringList(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Whether a connection name satisfies a required app key (case-insensitive containment). */
export function appConnected(required: string, connectionNames: ReadonlyArray<string>): boolean {
  const key = required.toLowerCase();
  return connectionNames.some((name) => name.toLowerCase().includes(key));
}

/** Measured average when the Space has runs, else the declared estimate. */
export function creditEstimate(measured: { runs: number; avg: number | null } | undefined, declared: number | null) {
  if (measured && measured.runs > 0 && measured.avg !== null)
    return { per_run: Math.round(measured.avg), measured: true, runs_measured: measured.runs };
  return { per_run: declared, measured: false, runs_measured: 0 };
}

/** The job a template creates. Null when the id is not a published template. */
export async function resolveWorkflowTemplateJob(db: D1Database, templateId: string) {
  if (!TEMPLATE_ID.test(templateId)) return null;
  const row = await db.prepare(
    `SELECT id, name, cron_expression, goal, approved_actions_json, max_run_credits
       FROM workflow_templates WHERE id = ? AND status = 'published'`,
  ).bind(templateId).first<Pick<TemplateRow, "id" | "name" | "cron_expression" | "goal" | "approved_actions_json" | "max_run_credits">>();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    cron_expression: row.cron_expression,
    goal: row.goal,
    approved_actions: stringList(row.approved_actions_json),
    max_run_credits: row.max_run_credits,
  };
}

export function registerWorkflowTemplateRoutes<T extends WorkflowTemplateRoutesEnv>(app: Hono<{ Bindings: T }>): void {
  app.use(WORKFLOW_TEMPLATES_PATH, requireSpaceMembership({ GET: "member" }));

  app.get(WORKFLOW_TEMPLATES_PATH, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!spaceId || !tenantId) return c.json({ error_code: "forbidden" }, 403);
    const db = c.env.PLATFORM_DB;
    try {
      const space = await db.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status = 'active'")
        .bind(spaceId, tenantId).first<{ id: string }>();
      if (!space) return c.json({ error_code: "not_found" }, 404);

      const [templates, connections, jobs, measured] = await Promise.all([
        db.prepare(
          `SELECT id, name, description, suits_roles_json, required_apps_json, cron_expression, goal,
                  approved_actions_json, max_run_credits, declared_credits_per_run
             FROM workflow_templates WHERE status = 'published' ORDER BY sort_order, name`,
        ).all<TemplateRow>(),
        db.prepare("SELECT name FROM mcp_servers WHERE tenant_id = ? AND space_id = ? AND enabled = 1")
          .bind(tenantId, spaceId).all<{ name: string }>(),
        db.prepare(
          `SELECT id, workflow_template_id FROM scheduled_jobs
            WHERE space_id = ? AND tenant_id = ? AND workflow_template_id IS NOT NULL`,
        ).bind(spaceId, tenantId).all<{ id: string; workflow_template_id: string }>(),
        // Comparable runs only: finished runs of jobs this Space created from the template.
        db.prepare(
          `SELECT template_id, COUNT(*) AS runs, AVG(credits) AS avg FROM (
             SELECT j.workflow_template_id AS template_id, r.run_id,
                    SUM(CASE WHEN u.charge_micros IS NOT NULL THEN u.charge_micros / 10000.0 ELSE u.cost_credits END) AS credits
               FROM scheduled_jobs j
               JOIN scheduled_job_runs r ON r.job_id = j.id AND r.space_id = j.space_id
               JOIN usage_events u ON u.run_id = r.run_id AND u.space_id = j.space_id
              WHERE j.space_id = ? AND j.tenant_id = ? AND j.workflow_template_id IS NOT NULL
                AND r.run_id IS NOT NULL AND r.ok = 1
                AND ((u.charge_micros IS NOT NULL AND COALESCE(u.price_status,'priced') NOT IN ('unpriced','missing')) OR u.cost_credits IS NOT NULL)
              GROUP BY j.workflow_template_id, r.run_id
           ) GROUP BY template_id`,
        ).bind(spaceId, tenantId).all<{ template_id: string; runs: number; avg: number | null }>(),
      ]);

      const names = (connections.results ?? []).map((r) => r.name);
      const measuredBy = new Map((measured.results ?? []).map((r) => [r.template_id, { runs: r.runs, avg: r.avg }]));
      const jobsBy = new Map<string, string[]>();
      for (const job of jobs.results ?? []) jobsBy.set(job.workflow_template_id, [...(jobsBy.get(job.workflow_template_id) ?? []), job.id]);

      return c.json({
        templates: (templates.results ?? []).map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          suits_roles: stringList(t.suits_roles_json),
          required_apps: stringList(t.required_apps_json).map((key) => ({ key, connected: appConnected(key, names) })),
          cron_expression: t.cron_expression,
          goal: t.goal,
          approved_actions: stringList(t.approved_actions_json),
          max_run_credits: t.max_run_credits,
          credits: creditEstimate(measuredBy.get(t.id), t.declared_credits_per_run),
          added_job_ids: jobsBy.get(t.id) ?? [],
        })),
      });
    } catch {
      return c.json({ error_code: "workflow_templates_unavailable", message: "Workflow templates could not be loaded" }, 503);
    }
  });
}
