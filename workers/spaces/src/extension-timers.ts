import { planLimitCheck } from "@naelao/http";
import { parseScheduledJobRulesV1 } from "@naelao/security";
import type { ExtensionManifest } from "@naelao/agent-sdk";
import { recordInitialScheduledJobRevision } from "./routes/scheduled-job-revisions.js";
import { insertScheduledJobRow } from "./scheduled-job-dao.js";

export interface ExtensionTimerResult { workflow_id: string; job_id: string; status: "scheduled" | "plan_limit" | "failed"; message?: string }

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");

/** Creates the schedule for each timed workflow of an installation the owner just approved. It is an ordinary
 * schedule: it counts against the plan, and the owner can pause or delete it. One that already exists is left as
 * the owner last set it. */
export async function ensureExtensionTimers(env: { PLATFORM_DB: D1Database; BILLING_WORKER?: Fetcher | undefined; PLATFORM_SECRET: string }, input: {
  tenantId: string; spaceId: string; projectId: string; installationId: string; userId: string; manifest: ExtensionManifest;
}): Promise<ExtensionTimerResult[]> {
  const results: ExtensionTimerResult[] = [];
  for (const workflow of input.manifest.bundle?.primitives ?? []) {
    if (workflow.kind !== "workflow" || !workflow.schedule) continue;
    const jobId = `ext_${hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([input.tenantId, input.installationId, workflow.id])))).slice(0, 32)}`;
    const done = (status: ExtensionTimerResult["status"], message?: string) =>
      results.push({ workflow_id: workflow.id, job_id: jobId, status, ...(message ? { message } : {}) });
    const existing = await env.PLATFORM_DB.prepare("SELECT 1 AS found FROM scheduled_jobs WHERE id=? AND tenant_id=?").bind(jobId, input.tenantId).first();
    if (existing) { done("scheduled"); continue; }
    const full = await planLimitCheck(env.BILLING_WORKER, env.PLATFORM_SECRET, input.tenantId, input.spaceId, "schedules");
    if (full && !full.allowed) { done("plan_limit", full.message); continue; }
    const now = new Date().toISOString(), name = `${input.manifest.id.replace(/^ext_/, "")}: ${workflow.id}`.slice(0, 120);
    const inserted = await insertScheduledJobRow(env.PLATFORM_DB, {
      id: jobId, spaceId: input.spaceId, tenantId: input.tenantId, projectId: input.projectId, name, cronExpression: workflow.schedule,
      scriptName: "extension.workflow", paramsJson: JSON.stringify({ installation_id: input.installationId, extension_id: input.manifest.id, workflow_id: workflow.id }),
      agentId: null, goal: null, quietHoursStart: null, quietHoursEnd: null, quietHoursTimezone: "UTC", approvedActionsJson: "[]",
      maxRunCredits: 0, enabled: true, createdAt: now, createdByUserId: input.userId, workflowTemplateId: null,
    });
    const rules = parseScheduledJobRulesV1({ max_run_credits: 50, allowed_actions: [], quiet_hours: null });
    const revision = inserted && rules.ok ? await recordInitialScheduledJobRevision(env.PLATFORM_DB, {
      jobId, ownerUserId: null, creatorIsManager: true, actorUserId: input.userId, cron: workflow.schedule, tz: "UTC",
      goal: null, rules: rules.rules, enabled: true, nowMs: Date.parse(now),
    }) : null;
    done(revision ? "scheduled" : "failed");
  }
  return results;
}
