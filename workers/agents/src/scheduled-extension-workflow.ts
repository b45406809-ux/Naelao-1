import { TIMED_WORKFLOW_MIN_MINUTES, TIMED_WORKFLOW_TOOLS } from "@naelao/agent-sdk";
import { startDurableWorkflow, type DurableWorkflowHostEnv } from "./workflows/workflow-host.js";

/** The script name of a scheduled job that runs an installed extension's workflow, with no model. */
export const EXTENSION_WORKFLOW_JOB = "extension.workflow";

/** Starts one timed run. Answers like a direct script so the scheduler's own records apply: 200 started,
 * 409 skipped without counting as a failure, 400 refused before anything ran. */
export async function fireExtensionWorkflow(env: DurableWorkflowHostEnv & { EXTENSION_TIMERS_ENABLED?: string }, job: {
  tenantId: string; spaceId: string; projectId: string | null; agentId?: string | null; params: Record<string, unknown>;
  runId: string; createdBy?: string | null | undefined; lastRunAt?: number | null; now: number; airGappedOnly: boolean;
}): Promise<Response> {
  const refuse = (error_code: string, status: 400 | 409) => Response.json({ error_code }, { status });
  if (env.EXTENSION_TIMERS_ENABLED !== "true") return refuse("extension_timers_unavailable", 409);
  if (job.airGappedOnly) return refuse("cloud_workflow_forbidden_by_space_policy", 409);
  // The owner can edit a job's cron, so the shortest gap is checked again here. A minute of slack for late ticks.
  if (job.lastRunAt && job.now - job.lastRunAt < (TIMED_WORKFLOW_MIN_MINUTES - 1) * 60_000) return refuse("extension_timer_too_soon", 409);
  const { installation_id: installationId, extension_id: extensionId, workflow_id: workflowId } = job.params;
  if (!job.projectId || !job.createdBy || typeof installationId !== "string" || typeof extensionId !== "string" || typeof workflowId !== "string")
    return refuse("extension_timer_invalid", 400);
  try {
    const started = await startDurableWorkflow(env, { tenantId: job.tenantId, spaceId: job.spaceId, projectId: job.projectId,
      actorId: job.createdBy, agentId: job.agentId ?? "naelao-agent", name: workflowId, params: {}, startKey: job.runId,
      workflowClass: "vertical_extension", installationId, extensionId, budgetCredits: 5, allowedCapabilities: TIMED_WORKFLOW_TOOLS });
    return Response.json({ result: { ok: true, execution_id: started.id } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // Removed or paused: nothing ran and nothing failed.
    if (message === "workflow_installation_revoked" || message === "workflow_installation_scope_mismatch") return refuse(message, 409);
    // Our own refusals are thrown before a run is launched. Anything else may have started one.
    if (/^workflow_[a-z_]+$/.test(message)) return refuse(message, 400);
    throw error;
  }
}
