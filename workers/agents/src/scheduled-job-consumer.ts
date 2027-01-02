/**
 * D09.8 step 3: the `scheduled_job` dispatch body, extracted from handleAgentTick so the branch
 * table is testable with injected deps. Behaviour is unchanged: the body below is the former
 * `case "scheduled_job"` moved verbatim (dedented), with the index-local helpers and wakePolicy
 * passed in through `deps` and `Date.now()` for the sweep instant routed through `deps.now`.
 */
import { EXTENSION_WORKFLOW_JOB, fireExtensionWorkflow } from "./scheduled-extension-workflow.js";
import { scheduledRunEnd } from "./scheduled-run-chat.js";
import { hasLeftSpace } from "./connectors/private-run.js";
import { errorLabel } from "@naelao/http";
import { cronDueAtInZone } from "@naelao/events";
import { oneTimeSchedule } from "./scheduled-job-sweep.js";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import {
  evaluateScheduledJobGate,
  MAX_SCHEDULED_JOB_RUN_CREDITS,
  parseScheduledJobRulesV1,
  type ScheduledJobGateDecision,
  type ScheduledJobGrantConfig,
  type ScheduledJobRulesV1,
} from "@naelao/security";
import { isWithinScheduledQuietHours } from "@naelao/types";
import { traced } from "@naelao/tracing";
import {
  claimScheduledJobDispatch, manualScheduledJobClaimCurrent, markScheduledJobDispatchOutcomeUnknown,
  releaseScheduledJobDispatch, scheduledJobDispatchSnapshotCurrent, scheduledJobExecutionIdentity,
} from "./scheduled-job-dispatch.js";
import { scheduledJobRevisionLimits } from "./scheduled-job-limits.js";
// Type-only: no runtime cycle with index.ts, which imports this module.
import type * as Index from "./index.js";

export interface ScheduledJobRow {
  id: string; name?: string; space_id: string; tenant_id: string; project_id: string;
  cron_expression: string; script_name: string; params: string; last_run_at: number | null; tz?: string | null;
  created_at: string; updated_at: string; consecutive_failures: number;
  /** Which agent's own DO/config to wake. NULL = "naelao-agent" (the Space Assistant),
   *  unchanged default behavior from before these columns existed (migration 0043). */
  agent_id: string | null;
  /** When set, fire the full reasoning loop with this goal instead of script_name directly. */
  goal: string | null;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_hours_timezone: string;
  approved_actions_json: string;
  max_run_credits: number;
  /** Owns each run's chat, so the person who set the schedule can open it. */
  created_by_user_id?: string | null;
}

/** D09.8.10: runs per UTC day for one job. Ruling: the job row has no per-day column until the
 * revision model (D09.8.5), so the run-start cap is the minute-grain ceiling (1440 runs). Cost if
 * wrong: a job that should be limited tighter needs its revision's max_runs_per_day, not this. */
export const SCHEDULED_JOB_DAILY_RUN_CAP = 1440;

/** Run-start rules for a job row. A row with no stored credit ceiling (0) takes the platform
 * maximum, which matches the consumer's existing "no ceiling" meaning for sessionCreditCeiling. */
export function scheduledJobRunStartRules(row: Pick<ScheduledJobRow, "max_run_credits">): ScheduledJobRulesV1 {
  const parsed = parseScheduledJobRulesV1({
    max_run_credits: row.max_run_credits > 0 ? Math.min(row.max_run_credits, MAX_SCHEDULED_JOB_RUN_CREDITS) : MAX_SCHEDULED_JOB_RUN_CREDITS,
    max_runs_per_day: SCHEDULED_JOB_DAILY_RUN_CAP,
  });
  if (!parsed.ok) throw new Error(`scheduled_job_run_start_rules_invalid:${parsed.reason}`);
  return parsed.rules;
}

/** Counts this job's recorded runs since UTC midnight and asks the gate whether a new run may start. */
export async function scheduledJobRunStartDecision(
  db: D1Database,
  row: Pick<ScheduledJobRow, "id" | "tenant_id" | "max_run_credits">,
  now: number,
): Promise<ScheduledJobGateDecision> {
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const limits = await scheduledJobRevisionLimits(db, row.id, row.tenant_id);
  if (limits.kind === "unreadable") return { allow: false, reason: "rules_unreadable" };
  // Skips (busy, refused) are not runs.
  const counted = await db
    .prepare("SELECT COUNT(*) AS n FROM scheduled_job_runs WHERE job_id = ? AND fired_at >= ? AND outcome_status != 'skipped'")
    .bind(row.id, dayStart)
    .first<{ n: number }>();
  const rules = scheduledJobRunStartRules(row);
  return evaluateScheduledJobGate(
    limits.kind === "rules" ? { ...rules, max_runs_per_day: limits.rules.max_runs_per_day } : rules,
    { runCreditsUsed: 0, runsToday: Number(counted?.n ?? 0), outboundThisRun: 0, outboundToday: 0 },
    { kind: "run_start" },
  );
}

/** D09.8.10 action gate for one tool action of a scheduled run. The allowed list is the exact
 * approved-action grant of the job revision that is being run (default deny when it is empty). Ruling:
 * the run-credit counter is 0 here because the per-run credit ceiling is enforced by the session's
 * credit ceiling; no outbound descriptor is passed, so outbound caps are not counted by this gate.
 * Cost if wrong: an outbound-sending action must add its own outbound descriptor at the call site. */
export function scheduledJobActionDecision(
  grants: Pick<ScheduledJobGrantConfig, "approvedActions" | "maxRunCredits">,
  action: string,
): ScheduledJobGateDecision {
  const parsed = parseScheduledJobRulesV1({
    max_run_credits: grants.maxRunCredits > 0 ? Math.min(grants.maxRunCredits, MAX_SCHEDULED_JOB_RUN_CREDITS) : MAX_SCHEDULED_JOB_RUN_CREDITS,
    max_runs_per_day: SCHEDULED_JOB_DAILY_RUN_CAP,
    allowed_actions: [...grants.approvedActions],
  });
  if (!parsed.ok) throw new Error(`scheduled_job_action_rules_invalid:${parsed.reason}`);
  return evaluateScheduledJobGate(
    parsed.rules,
    { runCreditsUsed: 0, runsToday: 0, outboundThisRun: 0, outboundToday: 0 },
    { kind: "action", action },
  );
}

/** Refused unless the schedule approved it: these carry work to runs that do not inherit the schedule's rules
 *  (a planned goal continues on its own later, and a message wakes a long-lived agent). Delegate and
 *  agent.spawn start helpers that do inherit them. */
const HANDOFF_ACTIONS = new Set(["engine.plan_and_delegate_goal", "agent.send"]);

/** An action the schedule did not approve in advance is not refused here: it follows the ordinary rules, so a
 *  sensitive one waits for a person. `granted` says the schedule approved it itself. */
export function scheduledRunActionDecision(
  grants: Pick<ScheduledJobGrantConfig, "approvedActions" | "maxRunCredits">,
  action: string,
): ScheduledJobGateDecision & { granted?: boolean } {
  const decision = scheduledJobActionDecision(grants, action);
  if (decision.allow) return { allow: true, granted: true };
  if (decision.reason !== "action_not_allowed" || HANDOFF_ACTIONS.has(action)) return decision;
  return { allow: true, granted: false };
}

/** D10.8.6: output-token share of a scheduled run's plan hold (the billing worker's own worst-case
 * estimate is one token per request byte plus the output cap). Ruling: 4096, matching a typical cap.
 * Cost if wrong: a hold that is too small under-reserves one run; too large refuses a run early. */
export const SCHEDULED_RUN_ALLOWANCE_OUTPUT_TOKENS = 4_096;
/** D10.8.6: a scheduled run may last up to this long; the hold must outlive it. The billing worker
 * accepts 60 s to 2 h. */
export const SCHEDULED_RUN_ALLOWANCE_LEASE_SECONDS = 2 * 60 * 60;

export type ScheduledRunAllowance =
  | { ok: true; reservationId: string }
  | { ok: false; refused: true; errorCode: string }
  | { ok: false; refused: false; errorCode: "billing_admission_unavailable" };

/** D10.8.6 / D09.8.11: reserve the owner's plan allowance for one scheduled run, using the same
 * billing-worker run reservation (`/internal/usage/llm-tokens/reservations/reserve`) that interactive
 * runs hold per model call. Refusal (402) carries the billing window reason. An unreachable or
 * inconsistent answer fails closed: the run is not dispatched. The hold is keyed by the run id, so a
 * redelivery of the same sweep reuses it rather than adding a second one. */
export async function reserveScheduledRunAllowance(
  env: Pick<Index.AgentsEnv, "BILLING_WORKER" | "PLATFORM_SECRET">,
  input: { row: Pick<ScheduledJobRow, "id" | "space_id" | "tenant_id" | "project_id" | "goal" | "script_name" | "updated_at">;
    runId: string; serviceIdentityId?: string | undefined; requestedBy?: string | undefined },
): Promise<ScheduledRunAllowance> {
  const reservationId = `${input.runId}:allowance`;
  if (!env.BILLING_WORKER) return { ok: false, refused: false, errorCode: "billing_admission_unavailable" };
  const tenantId = input.row.tenant_id;
  const estimatedInputTokens = new TextEncoder().encode(input.row.goal ?? input.row.script_name).byteLength;
  try {
    const response = await traced(env.BILLING_WORKER).fetch(await signInternalRequest(new Request("http://billing-worker/internal/usage/llm-tokens/reservations/reserve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) },
      body: JSON.stringify({
        reservation_id: reservationId, run_id: input.runId, space_id: input.row.space_id, payer_id: tenantId,
        ...(input.row.project_id ? { project_id: input.row.project_id } : {}),
        estimated_tokens: Math.max(1, estimatedInputTokens + SCHEDULED_RUN_ALLOWANCE_OUTPUT_TOKENS),
        expires_in_seconds: SCHEDULED_RUN_ALLOWANCE_LEASE_SECONDS,
        ...(input.serviceIdentityId ? { service_identity_id: input.serviceIdentityId, service_authorization_revision: input.row.updated_at } : {}),
        ...(input.requestedBy ? { originator_user_id: input.requestedBy } : {}),
      }),
    }), env.PLATFORM_SECRET));
    if (response.status === 402) {
      const body = await response.json().catch(() => null) as { error_code?: unknown } | null;
      return { ok: false, refused: true, errorCode: typeof body?.error_code === "string" ? body.error_code : "quota_exceeded" };
    }
    if (!response.ok) return { ok: false, refused: false, errorCode: "billing_admission_unavailable" };
    return { ok: true, reservationId };
  } catch {
    return { ok: false, refused: false, errorCode: "billing_admission_unavailable" };
  }
}

/** D10.8.6: release a scheduled run's plan hold on every exit path. A failed release leaves the hold
 * to expire at its lease end; it never throws into the dispatch's own outcome handling. */
export async function releaseScheduledRunAllowance(
  env: Pick<Index.AgentsEnv, "BILLING_WORKER" | "PLATFORM_SECRET">,
  input: { tenantId: string; reservationId: string },
): Promise<void> {
  if (!env.BILLING_WORKER) return;
  try {
    await traced(env.BILLING_WORKER).fetch(await signInternalRequest(new Request("http://billing-worker/internal/usage/llm-tokens/reservations/release", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) },
      body: JSON.stringify({ reservation_id: input.reservationId }),
    }), env.PLATFORM_SECRET));
  } catch (error) {
    console.error(`[scheduled-jobs] plan hold release failed reservation=${input.reservationId}:`, errorLabel(error));
  }
}

export interface ScheduledJobConsumerDeps {
  /** Sweep instant for the non-manual due check (Date.now() in production). */
  now: () => number;
  wakePolicy: { airGappedOnly?: boolean };
  recordScheduledJobRun: typeof Index.recordScheduledJobRun;
  updateScheduledJobRunOutcome: typeof Index.updateScheduledJobRunOutcome;
  recordScheduledJobFailure: typeof Index.recordScheduledJobFailure;
  buildWakeUpBrief: typeof Index.buildWakeUpBrief;
  isProjectRoutineEligible: typeof Index.isProjectRoutineEligible;
  wakeAgentGoal: typeof Index.wakeAgentGoal;
  fireScriptDirectly: typeof Index.fireScriptDirectly;
  sweepUndeliveredNotifications: typeof Index.sweepUndeliveredNotifications;
  safeParse: typeof Index.safeParse;
  parseTimestampMs: typeof Index.parseTimestampMs;
}

export async function handleScheduledJobMessage(
  env: Index.AgentsEnv,
  msg: Index.AgentTickMessage,
  deps: ScheduledJobConsumerDeps,
): Promise<void> {
  const nowFn = deps.now;
  const {
    wakePolicy, recordScheduledJobRun, updateScheduledJobRunOutcome, recordScheduledJobFailure, buildWakeUpBrief,
    isProjectRoutineEligible, wakeAgentGoal, fireScriptDirectly, sweepUndeliveredNotifications, safeParse, parseTimestampMs,
  } = deps;
  if (!msg.jobId) return;
  // Re-fetch fresh rather than trusting the enqueue-time snapshot: at-least-once delivery
  // means this message could be redelivered after the job was already disabled or its
  // script_name/params changed — always act on current state.
  const row = await env.PLATFORM_DB.prepare(
    `SELECT id, space_id, tenant_id, project_id, cron_expression, script_name, params, agent_id, goal, name,
            approved_actions_json, max_run_credits,
            quiet_hours_start, quiet_hours_end, quiet_hours_timezone, last_run_at, created_at, updated_at, consecutive_failures, tz,
            created_by_user_id
       FROM scheduled_jobs WHERE id = ? AND space_id = ? AND tenant_id = ? AND enabled = 1`
  ).bind(msg.jobId, msg.spaceId, msg.tenantId).first<ScheduledJobRow>();
  const manual = msg.manual;
  if (manual) {
    // "Run from here": the route already claimed (job, negative sweepKey). Act only while that
    // exact claim is still running; a redelivery after it finished is a no-op.
    if (typeof msg.sweepKey !== "number" || msg.sweepKey >= 0) return;
    const manualClaim = { jobId: msg.jobId, sweepKey: msg.sweepKey, claimToken: manual.claimToken };
    if (!await manualScheduledJobClaimCurrent(env.PLATFORM_DB, manualClaim)) return;
    if (!row) { // paused or deleted after the request was accepted
      await releaseScheduledJobDispatch(env.PLATFORM_DB, { ...manualClaim, status: "skipped" });
      return;
    }
    if (!await isProjectRoutineEligible(env, row).catch(async (error: unknown) => {
      await releaseScheduledJobDispatch(env.PLATFORM_DB, { ...manualClaim, status: "failed" });
      throw error;
    })) {
      await recordScheduledJobRun(env, row, { ok: false, outcomeStatus: "skipped", error: "project_not_active",
        firedAt: Date.now(), requestedBy: manual.requestedBy });
      await releaseScheduledJobDispatch(env.PLATFORM_DB, { ...manualClaim, status: "skipped" });
      return;
    }
  }
  if (!row) return; // deleted or already disabled since enqueue — nothing to do.
  // A schedule runs for its maker, with their accounts, so it stops once they leave or are suspended.
  // A failed read throws, and the queue delivers again.
  if (row.created_by_user_id && await hasLeftSpace(env.PLATFORM_DB, row.tenant_id, row.space_id, row.created_by_user_id)) {
    await env.PLATFORM_DB.prepare("UPDATE scheduled_jobs SET enabled = 0 WHERE id = ? AND tenant_id = ?").bind(row.id, row.tenant_id).run();
    await recordScheduledJobRun(env, row, { ok: false, outcomeStatus: "skipped", error: "creator_left_space", firedAt: nowFn() });
    if (manual) await releaseScheduledJobDispatch(env.PLATFORM_DB, { jobId: row.id, sweepKey: msg.sweepKey!, claimToken: manual.claimToken, status: "skipped" });
    return;
  }
  void sweepUndeliveredNotifications(env, row.space_id, row.tenant_id);

  const now = nowFn();
  let sweepKey: number;
  let claimToken: string;
  if (manual) {
    sweepKey = msg.sweepKey!;
    claimToken = manual.claimToken;
  } else {
    const lastRunAt = row.last_run_at ?? parseTimestampMs(row.created_at) ?? now;
    const runAt = oneTimeSchedule(row.params).runAt;
    // A stale or duplicate queue delivery, or a one-time run that is not due yet.
    if (runAt !== null ? runAt > now + 60_000 : cronDueAtInZone(row.cron_expression, lastRunAt, now, row.tz || "UTC") === null) return;
    if (isWithinScheduledQuietHours({ start: row.quiet_hours_start, end: row.quiet_hours_end, timeZone: row.quiet_hours_timezone }, now)) return;
    // Project state lives in the owning SpaceDO, not PLATFORM_DB. Recheck at consumption so a
    // queued routine cannot keep invoking a planner/script after the project was archived or
    // hibernated. An unavailable authority check retries the queue and fails closed.
    if (!await isProjectRoutineEligible(env, row)) {
      // Record the hold once, not on every sweep.
      const last = await env.PLATFORM_DB.prepare("SELECT error FROM scheduled_job_runs WHERE job_id=? AND tenant_id=? ORDER BY fired_at DESC LIMIT 1")
        .bind(row.id, row.tenant_id).first<{ error: string | null }>();
      if (last?.error !== "project_not_active") await recordScheduledJobRun(env, row, { ok: false, outcomeStatus: "skipped", error: "project_not_active", firedAt: now });
      return;
    }
    // D09.8.10: the run-start gate is checked before a claim is taken. Manual runs were claimed by the route.
    const gate = await scheduledJobRunStartDecision(env.PLATFORM_DB, row, now);
    if (!gate.allow) {
      // The minute sweep offers a refused fire again; say why once a day, not on every offer.
      const last = await env.PLATFORM_DB.prepare("SELECT error FROM scheduled_job_runs WHERE job_id=? AND tenant_id=? AND fired_at>=? ORDER BY fired_at DESC LIMIT 1")
        .bind(row.id, row.tenant_id, Math.floor(now / 86_400_000) * 86_400_000).first<{ error: string | null }>();
      if (last?.error !== gate.reason) await recordScheduledJobRun(env, row, { ok: false, outcomeStatus: "skipped", error: gate.reason, firedAt: now });
      return;
    }
    sweepKey = msg.sweepKey ?? Math.floor(now / 3_600_000);
    const claimed = await claimScheduledJobDispatch(env.PLATFORM_DB, { jobId: row.id, sweepKey, now });
    if (!claimed) return; // duplicate this sweep, paused during enqueue, or another active run.
    claimToken = claimed;
  }
  // Everything below is the one dispatch path shared by cron ticks and manual runs; a manual
  // run only adds who asked for it to the run history.
  const requestedBy = manual?.requestedBy;
  const recordRun = (opts: Parameters<typeof recordScheduledJobRun>[2]) =>
    recordScheduledJobRun(env, row, requestedBy ? { ...opts, requestedBy } : opts);
  const serviceIdentity = scheduledJobExecutionIdentity({ jobId: row.id, revision: row.updated_at, sweepKey });
  // D10.8.6 / D09.8.11: the owner's plan allowance is reserved before anything dispatches. A refused
  // or unreachable admission releases this run's claim and never reaches the AgentDO or a model.
  const allowance = await reserveScheduledRunAllowance(env, {
    row, runId: serviceIdentity.runId, serviceIdentityId: serviceIdentity.serviceIdentityId, requestedBy,
  });
  if (!allowance.ok) {
    await recordRun(allowance.refused
      ? { ok: false, outcomeStatus: "skipped_billing", error: allowance.errorCode, firedAt: now }
      : { ok: false, outcomeStatus: "failed", error: allowance.errorCode, firedAt: now });
    await releaseScheduledJobDispatch(env.PLATFORM_DB, {
      jobId: row.id, sweepKey, claimToken, status: allowance.refused ? "skipped" : "failed",
    });
    return;
  }
  const allowanceReservationId = allowance.reservationId;
  // D10.8.6 part 2: once the AgentDO accepts a goal wake it owns the hold and settles it with the run's
  // actual tokens. Until then (and for every direct-script job) this consumer owns it and releases it.
  let runAcceptedByDo = false;
  const dispatchStarted = Date.now();
  let claimStatus: "completed" | "failed" | "skipped" | "outcome_unknown" = "failed";
  let directEffectMayHaveStarted = false;
  let directAttemptReceipt: Record<string, unknown> | null = null;
  try {
    // Goal-based scheduled wakes get the compact diagnostics context used by connector polls.
    // This stays outside the persisted job goal, and lookup failure degrades to the standing
    // advance directive instead of suppressing the scheduled work.
    const wakeBrief = row.goal ? await buildWakeUpBrief(env, row.space_id, row.tenant_id) : null;
    // Recheck after preparation so a pause, revoke, or owner edit racing the row read or claim
    // cannot authorize the old target. The persisted run/session carries this exact revision;
    // effect scope is still enforced by the Project and agent's current host policies.
    const stillAuthorized = await scheduledJobDispatchSnapshotCurrent(env.PLATFORM_DB, {
      jobId: row.id, spaceId: row.space_id, tenantId: row.tenant_id, updatedAt: row.updated_at,
      projectId: row.project_id, cronExpression: row.cron_expression, scriptName: row.script_name,
      params: row.params, agentId: row.agent_id, goal: row.goal, quietHoursStart: row.quiet_hours_start,
      quietHoursEnd: row.quiet_hours_end, quietHoursTimezone: row.quiet_hours_timezone,
    });
    if (!stillAuthorized) {
      await recordRun({ ok: false, error: "authorization_changed_before_dispatch", firedAt: now, outcomeStatus: "authorization_changed" });
      claimStatus = "skipped";
      return;
    }
    const directParams = row.goal ? undefined : JSON.parse(row.params || "{}") as Record<string, unknown>;
    if (!row.goal) {
      // This marker and receipt must be durable before the AgentDO call. A lost queue
      // acknowledgement after this point blocks all later sweeps until an owner/admin
      // checks the exact run and records an explicit reconciliation.
      directAttemptReceipt = {
        version: 1,
        job_id: row.id,
        sweep_key: sweepKey,
        run_id: serviceIdentity.runId,
        authorization_revision: row.updated_at,
        script_name: row.script_name,
        dispatch_started_at: Date.now(),
        outcome: "dispatching",
      };
      const attemptReceipt = JSON.stringify(directAttemptReceipt);
      claimStatus = "outcome_unknown";
      directEffectMayHaveStarted = true;
      await markScheduledJobDispatchOutcomeUnknown(env.PLATFORM_DB, {
        jobId: row.id, sweepKey, claimToken, runId: serviceIdentity.runId, attemptReceipt,
        spaceId: row.space_id, tenantId: row.tenant_id, projectId: row.project_id, firedAt: now,
        ...(requestedBy ? { requestedBy } : {}),
      });
    }
    // A goal-based row (migration 0043) wakes the full reasoning loop against the named
    // agent's own DO; everything else keeps the pre-existing direct-script-fire behavior.
    const doResp = row.goal
      ? await wakeAgentGoal(env, {
          spaceId: row.space_id,
          tenantId: row.tenant_id,
          ...(row.agent_id ? { agentId: row.agent_id } : {}),
          ...(row.project_id ? { projectId: row.project_id } : {}),
          runId: serviceIdentity.runId,
          allowanceReservationId,
          serviceIdentity: { id: serviceIdentity.serviceIdentityId, authorizationRevision: serviceIdentity.authorizationRevision },
          ...(row.max_run_credits > 0 ? { sessionCreditCeiling: row.max_run_credits } : {}),
          goal: [wakeBrief, row.goal].filter(Boolean).join("\n"),
          request: row.goal,
          ...(row.name ? { title: row.name } : {}),
          ...(wakePolicy.airGappedOnly ? { airGappedOnly: true } : {}),
          ...(row.created_by_user_id ? { sessionOwnerId: row.created_by_user_id } : {}),
        })
      : row.script_name === EXTENSION_WORKFLOW_JOB
      ? await fireExtensionWorkflow(env, { tenantId: row.tenant_id, spaceId: row.space_id, projectId: row.project_id,
          agentId: row.agent_id, params: directParams!, runId: serviceIdentity.runId, createdBy: row.created_by_user_id,
          lastRunAt: row.last_run_at, now, airGappedOnly: wakePolicy.airGappedOnly === true })
      : await fireScriptDirectly(env, {
          spaceId: row.space_id,
          tenantId: row.tenant_id,
          ...(row.agent_id ? { agentId: row.agent_id } : {}),
          ...(row.project_id ? { projectId: row.project_id } : {}),
          scriptName: row.script_name,
          params: directParams!,
          runId: serviceIdentity.runId,
          serviceIdentity: { id: serviceIdentity.serviceIdentityId, authorizationRevision: serviceIdentity.authorizationRevision },
          ...(wakePolicy.airGappedOnly ? { airGappedOnly: true } : {}),
          ...(row.created_by_user_id ? { sessionOwnerId: row.created_by_user_id } : {}),
        });
    // A 2xx goal wake means the AgentDO took the run and its run-end settlement owns the hold.
    runAcceptedByDo = Boolean(row.goal) && doResp.ok;
    if (!row.goal && !doResp.ok && doResp.status < 500) {
      // AgentDO returns 4xx for validation, authorization, and admission checks before
      // tools.run. Those establish that the direct operation did not start.
      const errText = await doResp.text().catch(() => `HTTP ${doResp.status}`);
      directAttemptReceipt = {
        ...directAttemptReceipt,
        outcome: "failed_before_effect",
        http_status: doResp.status,
        error: errText.slice(0, 2000),
      };
      const conflict = doResp.status === 409;
      await updateScheduledJobRunOutcome(env, serviceIdentity.runId, {
        outcomeStatus: conflict ? "skipped" : "failed", ok: false, error: errText, durationMs: Date.now() - dispatchStarted,
        attemptReceipt: JSON.stringify(directAttemptReceipt),
      });
      directEffectMayHaveStarted = false;
      if (!conflict) await recordScheduledJobFailure(env, row, now, errText);
      claimStatus = conflict ? "skipped" : "failed";
    } else if (!row.goal) {
      type DirectScriptResponse = { result?: { ok?: unknown; error?: unknown; engine?: unknown; tier?: unknown;
        duration_ms?: unknown; runtime_receipt?: { execution_id?: unknown; backend?: unknown } } };
      const parsedPayload: unknown = doResp.ok ? await doResp.clone().json().catch(() => null) : null;
      const payload: DirectScriptResponse | null = parsedPayload && typeof parsedPayload === "object"
        ? parsedPayload as DirectScriptResponse : null;
      const result = payload?.result;
      if (doResp.ok && result?.ok === true) {
        directAttemptReceipt = {
          ...directAttemptReceipt,
          outcome: "completed",
          http_status: doResp.status,
          result: {
            ok: true,
            engine: typeof result.engine === "string" ? result.engine : undefined,
            tier: typeof result.tier === "number" ? result.tier : undefined,
            duration_ms: typeof result.duration_ms === "number" ? result.duration_ms : undefined,
            execution_id: typeof result.runtime_receipt?.execution_id === "string" ? result.runtime_receipt.execution_id : undefined,
            backend: typeof result.runtime_receipt?.backend === "string" ? result.runtime_receipt.backend : undefined,
          },
        };
        const paramsValue = safeParse(row.params);
        const oneShot = !!paramsValue && typeof paramsValue === "object"
          && (paramsValue as Record<string, unknown>)._one_shot === true;
        await env.PLATFORM_DB.prepare(
          `UPDATE scheduled_jobs SET last_run_at = ?, consecutive_failures = 0, last_error = NULL${oneShot ? ", enabled = 0, status = 'completed'" : ""} WHERE id = ?`
        ).bind(now, row.id).run();
        const receipt = JSON.stringify(directAttemptReceipt);
        await updateScheduledJobRunOutcome(env, serviceIdentity.runId, {
          outcomeStatus: "completed", ok: true, durationMs: Date.now() - dispatchStarted, attemptReceipt: receipt,
        });
        directEffectMayHaveStarted = false;
        claimStatus = "completed";
      } else {
        const responseError = doResp.ok
          ? (typeof result?.error === "string" ? result.error.slice(0, 2000) : "scheduled_script_result_unavailable")
          : await doResp.text().catch(() => `HTTP ${doResp.status}`);
        directAttemptReceipt = {
          ...directAttemptReceipt,
          outcome: "unknown",
          http_status: doResp.status,
          error: responseError,
          ...(result && result.ok === false ? { result: {
            ok: false,
            engine: typeof result.engine === "string" ? result.engine : undefined,
            tier: typeof result.tier === "number" ? result.tier : undefined,
            duration_ms: typeof result.duration_ms === "number" ? result.duration_ms : undefined,
            execution_id: typeof result.runtime_receipt?.execution_id === "string" ? result.runtime_receipt.execution_id : undefined,
            backend: typeof result.runtime_receipt?.backend === "string" ? result.runtime_receipt.backend : undefined,
          } } : {}),
        };
        const receipt = JSON.stringify(directAttemptReceipt);
        await updateScheduledJobRunOutcome(env, serviceIdentity.runId, {
          outcomeStatus: "outcome_unknown", ok: false, error: responseError,
          durationMs: Date.now() - dispatchStarted, attemptReceipt: receipt,
        });
        directEffectMayHaveStarted = false;
        claimStatus = "outcome_unknown";
      }
    } else if (doResp.status === 409) {
      // wakeAgentGoal's own pending-run check — the assistant is still working a prior wake.
      // Deliberately not a success OR a failure: last_run_at/consecutive_failures are left
      // exactly as they were so the next due tick retries against a (hopefully) free instance.
      // Still recorded in the run-history log (migration 0071) — a builder looking at recent
      // fires should be able to see "skipped, still busy" rather than an unexplained gap.
      console.log(`[scheduled-jobs] skipped job=${row.id} space=${row.space_id}: assistant still running a prior wake`);
      await recordRun({ ok: false, skippedBusy: true, firedAt: now });
      claimStatus = "skipped";
    } else if (doResp.ok) {
      // Step 12: a self-wake scheduled via schedule.wake_me with a delay is one-shot
      // (params._one_shot) — disable it after it fires once rather than letting the pinned
      // minute/hour/day cron recur a year later.
      let oneShot = false;
      try { oneShot = (JSON.parse(row.params || "{}") as Record<string, unknown>)["_one_shot"] === true; } catch { /* keep recurring */ }
      await env.PLATFORM_DB.prepare(
        `UPDATE scheduled_jobs SET last_run_at = ?, consecutive_failures = 0, last_error = NULL${oneShot ? ", enabled = 0, status = 'completed'" : ""} WHERE id = ?`
      ).bind(now, row.id).run();
      // A 200 only says the exchange happened; the body says whether the work did.
      const end = row.goal ? scheduledRunEnd(doResp.status, await doResp.clone().json().catch(() => null)) : { state: "done" as const };
      // The run id lets the history show what this run cost.
      await recordRun({ ok: end.state === "done", durationMs: Date.now() - dispatchStarted, firedAt: now, runId: serviceIdentity.runId,
        ...(end.state === "done" ? {} : { outcomeStatus: end.state, error: end.note ?? (end.state === "waiting" ? "Waiting for your approval" : "This run didn't finish") }) });
      claimStatus = end.state === "failed" ? "failed" : "completed";
    } else {
      const errText = await doResp.text().catch(() => `HTTP ${doResp.status}`);
      console.error(`[scheduled-jobs] fire failed job=${row.id} space=${row.space_id}: ${doResp.status}`);
      await recordScheduledJobFailure(env, row, now, errText);
      await recordRun({ ok: false, error: errText, durationMs: Date.now() - dispatchStarted, firedAt: now, runId: serviceIdentity.runId });
      claimStatus = "failed";
    }
  } catch (err) {
    const message = (err as Error).message;
    console.error(`[scheduled-jobs] job failed id=${row.id} space=${row.space_id}:`, errorLabel(err));
    if (directEffectMayHaveStarted) {
      directAttemptReceipt = { ...directAttemptReceipt, outcome: "unknown", error: message.slice(0, 2000) };
      const receipt = JSON.stringify(directAttemptReceipt);
      try {
        await updateScheduledJobRunOutcome(env, serviceIdentity.runId, {
          outcomeStatus: "outcome_unknown", ok: false, error: message,
          durationMs: Date.now() - dispatchStarted, attemptReceipt: receipt,
        });
      } catch (persistError) {
        console.error(`[scheduled-jobs] unknown receipt update failed job=${row.id}:`, errorLabel(persistError));
      }
      claimStatus = "outcome_unknown";
    } else {
      await recordScheduledJobFailure(env, row, now, message);
      await recordRun({ ok: false, error: message, durationMs: Date.now() - dispatchStarted, firedAt: now });
      claimStatus = "failed";
    }
  } finally {
    // Every exit path that did not hand the hold to the AgentDO releases it (dispatch failure, busy
    // refusal, direct-script jobs). An accepted goal wake is settled by the AgentDO with the run's
    // actual tokens, so releasing it here would under-charge the plan.
    if (!runAcceptedByDo) {
      await releaseScheduledRunAllowance(env, { tenantId: row.tenant_id, reservationId: allowanceReservationId });
    }
    await releaseScheduledJobDispatch(env.PLATFORM_DB, {
      jobId: row.id, sweepKey, claimToken, status: claimStatus,
      ...(!row.goal ? { runId: serviceIdentity.runId } : {}),
      ...(directAttemptReceipt ? { attemptReceipt: JSON.stringify(directAttemptReceipt) } : {}),
    });
  }
  return;
}
