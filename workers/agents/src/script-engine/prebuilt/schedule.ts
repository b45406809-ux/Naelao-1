/**
 * schedule (step 12) — lets an agent wake ITSELF later with a follow-up goal, and list/cancel its
 * scheduled wakes. This is the "cron tool to set a trigger that wakes it after ~X" primitive from
 * the ask: the pattern is "kick off a long/background job (a sub-agent, a workflow, an external
 * task), do whatever else there is, and if there's nothing left to do but wait, schedule a wake to
 * come back and check on it" — the way Claude Code checks back on a background task.
 *
 * Implemented on the EXISTING goal-based scheduled_jobs dispatcher (migration 0043), NOT a second
 * scheduler: a due wake calls wakeAgentGoal against this same agent's own DO with the follow-up
 * goal, exactly as the seeded revenue-review cron does. A delay-based wake is one-shot — it fires
 * once (params._one_shot, which the dispatcher disables after firing) rather than recurring. A
 * `cron`-based wake is a real recurring schedule.
 *
 * Granularity: the platform sweeps scheduled jobs on an HOURLY heartbeat, so a wake scheduled
 * sooner than the next heartbeat fires on that next heartbeat (the dispatcher's isCronDue scans
 * the window since last_run_at, so it still fires — just no finer than ~hourly). wake_me says this.
 */

import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

async function spacesCall(
  ctx: PrebuiltOpContext,
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<{ ok: boolean; status: number; json: unknown }> {
  if (!ctx.env.spacesWorker) throw new Error("schedule unavailable: spaces worker binding not configured");
  const token = await mintInternalToken(ctx.env.platformSecret ?? "", ctx.env.tenantId);
  const resp = await traced(ctx.env.spacesWorker).fetch(
    await signInternalRequest(new Request(`http://spaces-worker${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": ctx.env.tenantId,
        "x-naelao-internal-token": token,
        ...(ctx.env.userId ? { "x-naelao-user-id": ctx.env.userId } : {}),
        // Spaces holds a bot's writes to the bot rules: a capacity, and loosening waits for the owner.
        "x-naelao-schedule-author": "bot",
        ...(ctx.env.runId ? { "x-naelao-source-message-id": ctx.env.runId } : {}),
        ...(ctx.env.sourceChatId ? { "x-naelao-source-chat-id": ctx.env.sourceChatId } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), ctx.env.platformSecret ?? "")
  );
  const json = await readBoundedResponseJson(resp, 2 * 1024 * 1024).catch(() => ({}));
  return { ok: resp.ok, status: resp.status, json };
}

function spacesError(res: { status: number; json: unknown }, what: string): string {
  const body = res.json as { error_code?: string; message?: string } | null;
  return body?.message ? `${what}: ${body.message}` : `${what}: HTTP ${res.status}`;
}

async function editSchedule(c: PrebuiltOpContext, what: string, id: unknown, change: Record<string, unknown>): Promise<unknown> {
  if (!c.env.projectId) throw new Error(`schedule.${what} requires a project-scoped run`);
  const jobId = String(id ?? "").trim();
  if (!jobId) throw new Error(`schedule.${what} requires an id`);
  // Only this bot's schedules: the Space route alone would edit any bot's.
  const listed = await spacesCall(c, "GET", `/spaces/${c.env.spaceId}/scheduled-jobs?project_id=${encodeURIComponent(c.env.projectId)}`);
  if (!listed.ok) return { ok: false, error: spacesError(listed, "failed to list schedules") };
  const jobs = (listed.json as { scheduled_jobs?: Array<{ id: string }>; data?: Array<{ id: string }> } | Array<{ id: string }>);
  const rows = Array.isArray(jobs) ? jobs : jobs.scheduled_jobs ?? jobs.data ?? [];
  if (!rows.some((job) => job.id === jobId)) return { ok: false, error: `no schedule ${jobId} for this bot` };
  const res = await spacesCall(c, "PATCH", `/spaces/${c.env.spaceId}/scheduled-jobs/${encodeURIComponent(jobId)}`, change);
  if (!res.ok) return { ok: false, error: spacesError(res, `failed to ${what} schedule`) };
  return res.status === 202
    ? { ok: true, id: jobId, state: "pending_confirmation", note: "Not in force yet: the owner has to approve this change." }
    : { ok: true, id: jobId };
}

function numArg(a: Record<string, unknown>, name: string): number | undefined {
  const v = a[name];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

/** D09 T0-29: a pinned cron cannot say which year, so a wake is at most a year ahead. */
const MAX_WAKE_DELAY_MINUTES = 366 * 24 * 60;

/** A one-shot cron for a specific UTC minute ~delayMinutes from now: minute/hour/day-of-month/
 *  month pinned (fires at that date+time), day-of-week wildcard. Combined with params._one_shot,
 *  the dispatcher disables it after the first fire so it never recurs. */
export function cronForDelay(delayMinutes: number, now: Date = new Date()): string {
  const target = new Date(now.getTime() + Math.max(0, delayMinutes) * 60_000);
  return `${target.getUTCMinutes()} ${target.getUTCHours()} ${target.getUTCDate()} ${target.getUTCMonth() + 1} *`;
}

export const schedule: PrebuiltScript = {
  name: "schedule",
  description:
    "Wake yourself later with a follow-up goal (a cron trigger you set), and list or cancel your " +
    "scheduled wakes. Use this to check back on a long/background task (a sub-agent, a workflow, " +
    "an external job) after doing everything else: schedule a wake for roughly when you expect it " +
    "to be ready, then end this run; the wake re-runs you with the follow-up goal so you can check.",
  domain: "orchestration",
  requires_tier: 1,
  paramHints: {
    "schedule.wake_me":
      "goal (string, REQUIRED — the follow-up instruction to run when you wake, e.g. \"check " +
      "whether the research sub-agent finished and summarize it\"). ONE of: delay_minutes " +
      "(number) / delay_hours (number) for a one-shot wake, OR cron (5-field string) for a " +
      "recurring schedule. name (string, optional). Note: a wake can take up to an hour past its " +
      "time.",
    "schedule.create": "goal (string, REQUIRED), cron (5-field string, REQUIRED, UTC), name (string, optional). A recurring schedule.",
    "schedule.update": "id (string, REQUIRED). Any of goal, cron, name. A change that widens what the schedule does waits for the owner's approval.",
    "schedule.pause": "id (string, REQUIRED).",
    "schedule.resume": "id (string, REQUIRED). Only the owner can resume; this says so.",
    "schedule.list": "no parameters. Lists your scheduled wakes/jobs in this project (or space-wide).",
    "schedule.cancel": "id (string, REQUIRED — a job id from schedule.list).",
  },
  operations: {
    "schedule.wake_me": async (a, c) => {
      if (!c.env.projectId) throw new Error("schedule.wake_me requires a project-scoped run");
      const goal = String(a["goal"] ?? "").trim();
      if (!goal) throw new Error("schedule.wake_me requires a goal (what to do when you wake)");
      const explicitCron = typeof a["cron"] === "string" ? (a["cron"] as string).trim() : "";
      const delayMinutes = numArg(a, "delay_minutes");
      const delayHours = numArg(a, "delay_hours");
      let cron: string;
      let oneShot = false;
      let runAt = 0;
      if (explicitCron) {
        cron = explicitCron;
      } else if (delayHours !== undefined || delayMinutes !== undefined) {
        const mins = (delayHours ?? 0) * 60 + (delayMinutes ?? 0);
        if (mins < 1 || mins > MAX_WAKE_DELAY_MINUTES) throw new Error("delay must be between 1 minute and 366 days");
        // The minute it runs at; the cron only names the same minute for screens and history.
        runAt = Math.floor((Date.now() + mins * 60_000) / 60_000) * 60_000;
        cron = cronForDelay(0, new Date(runAt));
        oneShot = true;
      } else {
        throw new Error("schedule.wake_me requires either delay_minutes/delay_hours or a cron expression");
      }
      const name = typeof a["name"] === "string" && a["name"] ? (a["name"] as string) : `wake: ${goal.slice(0, 40)}`;
      // scheduled_jobs is the canonical, dispatched and observable registry. The old
      // project-crons endpoint only wrote a second SpaceDO row: it had no reader/dispatcher,
      // and its write could succeed while the real job failed (or vice versa), leaving phantom
      // schedules that could not be listed, edited, paused, or cancelled.
      const res = await spacesCall(c, "POST", `/spaces/${c.env.spaceId}/scheduled-jobs`, {
        name,
        cron_expression: cron,
        goal,
        agent_id: c.env.agentId,
        project_id: c.env.projectId,
        ...(oneShot ? { params: { _one_shot: true, _run_at: runAt } } : {}),
      });
      if (!res.ok) return { ok: false, error: spacesError(res, "failed to schedule wake") };
      const created = res.json as { id?: string };
      return {
        ok: true,
        id: created.id ?? null,
        cron_expression: cron,
        one_shot: oneShot,
        note: oneShot
          ? "Scheduled a one-shot wake. It fires on the next hourly heartbeat at or after the target time, then disables itself."
          : "Scheduled a recurring wake. Use schedule.cancel with the id when it's no longer needed.",
      };
    },
    "schedule.create": async (a, c) => {
      if (!String(a["cron"] ?? "").trim()) throw new Error("schedule.create requires a cron expression");
      return schedule.operations["schedule.wake_me"]!({ goal: a["goal"], cron: a["cron"], name: a["name"] }, c);
    },
    "schedule.update": async (a, c) => {
      const change = {
        ...(typeof a["goal"] === "string" && a["goal"].trim() ? { goal: a["goal"].trim() } : {}),
        ...(typeof a["cron"] === "string" && a["cron"].trim() ? { cron_expression: a["cron"].trim() } : {}),
        ...(typeof a["name"] === "string" && a["name"].trim() ? { name: a["name"].trim() } : {}),
      };
      if (!Object.keys(change).length) throw new Error("schedule.update requires goal, cron or name");
      return editSchedule(c, "update", a["id"], change);
    },
    "schedule.pause": async (a, c) => editSchedule(c, "pause", a["id"], { enabled: false }),
    "schedule.resume": async (a, c) => editSchedule(c, "resume", a["id"], { enabled: true }),
    "schedule.list": async (_a, c) => {
      if (!c.env.projectId) throw new Error("schedule.list requires a project-scoped run");
      const qs = `?project_id=${encodeURIComponent(c.env.projectId)}`;
      const res = await spacesCall(c, "GET", `/spaces/${c.env.spaceId}/scheduled-jobs${qs}`);
      if (!res.ok) return { ok: false, error: `failed to list wakes: HTTP ${res.status}` };
      return res.json;
    },
    "schedule.cancel": async (a, c) => {
      if (!c.env.projectId) throw new Error("schedule.cancel requires a project-scoped run");
      const id = String(a["id"] ?? "").trim();
      if (!id) throw new Error("schedule.cancel requires an id");
      const res = await spacesCall(c, "DELETE", `/spaces/${c.env.spaceId}/scheduled-jobs/${encodeURIComponent(id)}`);
      if (!res.ok) return { ok: false, error: `failed to cancel wake ${id}: HTTP ${res.status}` };
      return { ok: true, cancelled: id };
    },
  },
};
