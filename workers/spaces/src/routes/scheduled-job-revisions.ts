// D09.8.6 / D09.M1.2, M1.6, M7.3: Project-scoped scheduled jobs with revisions.
//
// Every create or edit writes one revision row. Tighten or neutral changes by the bot owner, and
// tighten changes by a Space owner or admin, become the active revision at once. Loosen or mixed
// changes become `pending_confirmation`: the active revision stays in force until the bot owner
// approves it. Only the bot owner may approve or reject; a Space admin may tighten or pause only.
//
// Concurrency: each state change is one D1 batch whose statements all carry the same precondition
// (the job still points at the expected active and pending revisions). The batch is atomic, so a
// lost race changes nothing and the caller gets 409 revision_conflict.
//
// The Space-wide legacy routes (`/spaces/:spaceId/scheduled-jobs`) are adapters over this module:
// `applyScheduledJobEdit` is the single edit path, and `recordInitialScheduledJobRevision` is the
// single creation path, so both API shapes write the same rows and obey the same authority rules.

import { writeAudit } from "@naelao/security";
import type { Context, Hono } from "hono";
import { planLimitCheck } from "@naelao/http";
import { compareRules, parseScheduledJobRulesV1, scheduledContactHash, scheduledJobGoalWarnings, type RevisionDirection, type ScheduledJobRulesV1 } from "@naelao/security";
import { computeNextRunInZone, cronMatchesDate, parseCronExpression, validateCronExpression } from "@naelao/events";
import { insertScheduledJobRow } from "../scheduled-job-dao.js";
import { requireSpaceMembership, resolveEndUserSpaceRole } from "../space-auth.js";

export const SCHEDULES_PATH = "/spaces/:spaceId/projects/:projectId/schedules";
export const SCHEDULE_PATH = "/spaces/:spaceId/projects/:projectId/schedules/:jobId";
export const SCHEDULE_REVISIONS_PATH = "/spaces/:spaceId/projects/:projectId/schedules/:jobId/revisions";
export const SCHEDULE_DECISION_PATH = "/spaces/:spaceId/projects/:projectId/schedules/:jobId/revisions/:revisionId/:decision";

/** Project-level gate supplied by the Spaces entry point (the SpaceDO automation-access check). */
export type RequireAutomationProject = (
  c: any,
  spaceId: string,
  projectId: string,
  access: "read" | "manage",
) => Promise<Response | null>;

export interface ScheduledJobRevisionDeps {
  requireAutomationProject: RequireAutomationProject;
}

interface JobRow {
  id: string;
  space_id: string;
  tenant_id: string;
  project_id: string;
  owner_user_id: string | null;
  active_revision_id: string | null;
  pending_revision_id: string | null;
  enabled: number;
  goal: string | null;
  updated_at: string;
}

interface RevisionRow {
  id: string;
  job_id: string;
  revision_no: number;
  parent_revision_id: string | null;
  author_kind: string;
  author_user_id: string | null;
  schedule_json: string;
  rules_json: string;
  instruction_text: string | null;
  direction: RevisionDirection | "initial";
  state: string;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
}

interface Schedule { cron: string; tz: string }

type Db = D1Database;
/** Best-effort audit row for a schedule revision change; never blocks the response. */
async function writeScheduleAuditEvent(db: D1Database, caller: { tenantId: string; userId: string; role: string }, action: string, jobId: string, detail: Record<string, unknown>): Promise<void> {
  try {
    await writeAudit(db, { tenantId: caller.tenantId, eventType: "scheduled_job_revision", actorId: caller.userId || "unknown", ...(caller.role ? { actorRole: caller.role } : {}), resourceType: "scheduled_job", resourceId: jobId, action, metadata: detail });
  } catch {
    // An audit outage must not undo or hide a committed schedule change.
  }
}

export type ScheduledJobCaller = { tenantId: string; userId: string; role: string };

/** Result of an edit as a plain status and JSON body, so Hono routes and legacy adapters share it. */
export interface ScheduledJobOutcome { status: number; body: Record<string, unknown> }

const DIRECTIONS = new Set(["tighten", "neutral", "loosen", "mixed"]);
const MAX_GOAL_LENGTH = 4000;

function outcome(status: number, error_code: string, message: string): ScheduledJobOutcome {
  return { status, body: { error_code, message } };
}

export function isIanaTimeZone(tz: string): boolean {
  if (tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Average fires per day for a cron expression, sampled over a week in UTC (Ruling: the comparator
 * only needs frequency, so zone and DST are ignored here). */
function firesPerDay(cron: string): number {
  const parsed = parseCronExpression(cron);
  const start = Date.UTC(2026, 0, 5);
  let fires = 0;
  for (let minute = 0; minute < 7 * 1440; minute++) {
    if (cronMatchesDate(parsed, new Date(start + minute * 60_000))) fires++;
  }
  return fires / 7;
}

/** Next due instant in the job's zone, or null when disabled or the expression has no future fire.
 * The due sweep reads `next_run_at` (D09.8 item 9), so every write that changes cron, zone or the
 * enabled flag must refresh it. */
export function scheduledJobNextRunAt(cron: string, tz: string, enabled: boolean, nowMs: number): number | null {
  if (!enabled) return null;
  try { return computeNextRunInZone(cron, nowMs, tz); } catch { return null; }
}

/** Recompute `next_run_at` from the job's current cron, zone and enabled flag. Used by the legacy
 * adapter after it changes any of those. */
export async function refreshScheduledJobNextRunAt(db: Db, spaceId: string, tenantId: string, jobId: string, nowMs: number): Promise<void> {
  const row = await db.prepare("SELECT cron_expression, tz, enabled FROM scheduled_jobs WHERE id = ? AND space_id = ? AND tenant_id = ?")
    .bind(jobId, spaceId, tenantId).first<{ cron_expression: string; tz: string; enabled: number }>();
  if (!row) return;
  await db.prepare("UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ?")
    .bind(scheduledJobNextRunAt(row.cron_expression, row.tz, row.enabled === 1, nowMs), jobId).run();
}

function parseSchedule(json: string): Schedule | null {
  try {
    const value = JSON.parse(json) as { cron?: unknown; tz?: unknown };
    if (typeof value.cron !== "string" || typeof value.tz !== "string") return null;
    return { cron: value.cron, tz: value.tz };
  } catch { return null; }
}

function parseRules(json: string): ScheduledJobRulesV1 | null {
  try {
    const parsed = parseScheduledJobRulesV1(JSON.parse(json));
    return parsed.ok ? parsed.rules : null;
  } catch { return null; }
}

function errorJson(c: Context<any>, status: 400 | 402 | 403 | 404 | 409, error_code: string, message: string) {
  return c.json({ error_code, message }, status);
}

async function callerOf<T extends { PLATFORM_DB: Db }>(c: Context<{ Bindings: T }>, spaceId: string): Promise<ScheduledJobCaller> {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  const headerRole = c.req.header("x-naelao-role") ?? "";
  const role = headerRole === "product_end_user" && userId
    ? (await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId)) ?? ""
    : headerRole;
  return { tenantId, userId, role };
}

async function spaceInTenant(db: Db, spaceId: string, tenantId: string): Promise<boolean> {
  if (!tenantId) return false;
  const row = await db.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status != 'deleted'")
    .bind(spaceId, tenantId).first<{ id: string }>();
  return row !== null;
}

async function loadJob(db: Db, spaceId: string, tenantId: string, projectId: string, jobId: string): Promise<JobRow | null> {
  return db.prepare(
    `SELECT id, space_id, tenant_id, project_id, owner_user_id, active_revision_id, pending_revision_id, enabled, goal, updated_at
       FROM scheduled_jobs WHERE id = ? AND space_id = ? AND tenant_id = ? AND project_id = ?`,
  ).bind(jobId, spaceId, tenantId, projectId).first<JobRow>();
}

async function loadRevision(db: Db, revisionId: string | null): Promise<RevisionRow | null> {
  if (!revisionId) return null;
  return db.prepare("SELECT * FROM scheduled_job_revisions WHERE id = ?").bind(revisionId).first<RevisionRow>();
}

/** The scheduled_jobs columns the dispatcher reads, taken from one revision. */
function dispatchColumns(rules: ScheduledJobRulesV1, schedule: Schedule, goal: string | null, now: string) {
  return {
    cron: schedule.cron, tz: schedule.tz, goal, now,
    maxRunCredits: rules.max_run_credits,
    approvedActionsJson: JSON.stringify(rules.allowed_actions),
    quietStart: rules.quiet_hours?.start ?? null,
    quietEnd: rules.quiet_hours?.end ?? null,
    quietTz: rules.quiet_hours?.tz ?? "UTC",
  };
}

function sameRules(a: ScheduledJobRulesV1, b: ScheduledJobRulesV1): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface InitialRevisionInput {
  jobId: string;
  ownerUserId: string | null;
  /** Who made the job: a Space owner or admin (true) or a bot owner (false). */
  creatorIsManager: boolean;
  /** Set when the bot's schedule tool wrote it: the run that asked, for the history. */
  bot?: { sourceMessageId: string | null; sourceChatId?: string | null };
  actorUserId: string | null;
  cron: string;
  tz: string;
  goal: string | null;
  rules: ScheduledJobRulesV1;
  enabled: boolean;
  nowMs: number;
}

/** Writes the single `initial` revision for a newly inserted scheduled_jobs row and points the job at
 * it. Returns the revision id, or null when the batch did not apply (the caller reports a conflict). */
export async function recordInitialScheduledJobRevision(db: Db, input: InitialRevisionInput): Promise<string | null> {
  const revisionId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare("UPDATE scheduled_jobs SET owner_user_id = ?, tz = ?, status = ?, next_run_at = ? WHERE id = ?")
      .bind(input.ownerUserId, input.tz, input.enabled ? "active" : "paused",
        scheduledJobNextRunAt(input.cron, input.tz, input.enabled, input.nowMs), input.jobId),
    db.prepare(
      `INSERT INTO scheduled_job_revisions (id, job_id, revision_no, parent_revision_id, author_kind, author_user_id,
         source_message_id, source_chat_id, schedule_json, rules_json, instruction_text, direction, state, created_at, decided_at, decided_by)
       VALUES (?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, 'initial', 'active', ?, ?, ?)`,
    ).bind(revisionId, input.jobId, input.bot ? "bot" : input.creatorIsManager ? "space_admin" : "owner", input.actorUserId || null, input.bot?.sourceMessageId ?? null, input.bot?.sourceChatId ?? null,
      JSON.stringify({ cron: input.cron, tz: input.tz }), JSON.stringify(input.rules), input.goal,
      input.nowMs, input.nowMs, input.actorUserId || null),
    db.prepare("UPDATE scheduled_jobs SET active_revision_id = ? WHERE id = ?").bind(revisionId, input.jobId),
  ]);
  return results.some((r) => r.meta.changes !== 1) ? null : revisionId;
}

export interface ScheduledJobEditInput {
  spaceId: string;
  tenantId: string;
  projectId: string;
  jobId: string;
  caller: ScheduledJobCaller;
  body: Record<string, unknown> | null;
  /** The bot's schedule tool made this edit: anything that loosens waits for the bot owner (D09.M7.1). */
  bot?: { sourceMessageId: string | null; sourceChatId?: string | null };
}

/** Outgoing-message limits as a person writes them: addresses go in, only their hashes are stored (D09.M5.3). */
export async function outboundRules(value: unknown): Promise<{ ok: true; outbound: unknown } | { ok: false; reason: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "outbound must be an object" };
  const { recipients, ...rest } = value as Record<string, unknown>;
  if (recipients === undefined) return { ok: true, outbound: rest };
  if (!Array.isArray(recipients) || recipients.length > 100) return { ok: false, reason: "outbound.recipients must be a list of at most 100 addresses" };
  const hashes: string[] = [];
  for (const recipient of recipients) {
    const hash = typeof recipient === "string" ? await scheduledContactHash(recipient) : null;
    if (!hash) return { ok: false, reason: "Each recipient must be an email address or a full phone number starting with +" };
    hashes.push(hash);
  }
  return { ok: true, outbound: { ...rest, recipient_allowlist: hashes } };
}

/** The one edit path for scheduled job rules (D09.M1.6). Creates a revision for every real change:
 * tighten or neutral applies at once (200); loosen or mixed waits for the bot owner (202); a Space
 * admin who is not the bot owner cannot loosen (403 owner_confirmation_required). */
export async function applyScheduledJobEdit(db: Db, input: ScheduledJobEditInput): Promise<ScheduledJobOutcome> {
  const { spaceId, tenantId, projectId, jobId, caller, body } = input;
  const job = await loadJob(db, spaceId, tenantId, projectId, jobId);
  if (!job) return outcome(404, "not_found", "Scheduled job not found");
  const isOwner = job.owner_user_id !== null && caller.userId !== "" && job.owner_user_id === caller.userId;
  const isManager = caller.role === "owner" || caller.role === "admin";
  if (!isOwner && !isManager) return outcome(403, "scheduled_job_edit_forbidden", "Only the bot owner or a Space admin can edit this schedule");
  if (!body || typeof body !== "object") return outcome(400, "bad_request", "A JSON body is required");

  const active = await loadRevision(db, job.active_revision_id);
  if (!active) return outcome(409, "scheduled_job_state_invalid", "The schedule has no active revision");
  if (body.expected_revision_id !== undefined && body.expected_revision_id !== active.id) {
    return outcome(409, "revision_conflict", "The schedule changed since you loaded it");
  }
  const oldRules = parseRules(active.rules_json);
  const oldSchedule = parseSchedule(active.schedule_json);
  if (!oldRules || !oldSchedule) return outcome(409, "scheduled_job_rules_invalid", "The active revision is not readable");

  const cron = body.cron_expression === undefined ? oldSchedule.cron : body.cron_expression;
  const tz = body.tz === undefined ? oldSchedule.tz : body.tz;
  if (typeof cron !== "string" || validateCronExpression(cron)) return outcome(400, "bad_request", "Invalid cron_expression");
  if (typeof tz !== "string" || !isIanaTimeZone(tz)) return outcome(400, "bad_request", "tz must be an IANA zone");
  const goal = body.goal === undefined ? active.instruction_text : body.goal;
  if (goal !== null && typeof goal !== "string") return outcome(400, "bad_request", "goal must be a string");
  if (typeof goal === "string" && goal.length > MAX_GOAL_LENGTH) return outcome(400, "bad_request", "goal is too long");

  const outbound = body.outbound === undefined ? null : await outboundRules(body.outbound);
  if (outbound && !outbound.ok) return outcome(400, "bad_request", outbound.reason);
  const parsed = parseScheduledJobRulesV1({
    ...oldRules,
    // A change to one limit keeps the others (a form cannot send back the hashed addresses).
    ...(outbound ? { outbound: { ...oldRules.outbound, ...(outbound.outbound as object) } } : {}),
    max_run_credits: body.max_run_credits === undefined ? oldRules.max_run_credits : body.max_run_credits,
    allowed_actions: body.approved_actions === undefined ? oldRules.allowed_actions : body.approved_actions,
    quiet_hours: body.quiet_hours === undefined ? oldRules.quiet_hours : body.quiet_hours,
  });
  if (!parsed.ok) return outcome(400, "bad_request", parsed.reason);
  const newRules = parsed.rules;
  const newSchedule: Schedule = { cron, tz };
  const changed = !sameRules(newRules, oldRules) || cron !== oldSchedule.cron || tz !== oldSchedule.tz
    || (goal ?? "") !== (active.instruction_text ?? "");
  if (!changed) return { status: 200, body: { id: job.id, revision_id: active.id, state: "active", direction: "neutral", unchanged: true } };

  const direction = compareRules(
    { rules: oldRules, firesPerDay: firesPerDay(oldSchedule.cron), instructionText: active.instruction_text ?? "" },
    { rules: newRules, firesPerDay: firesPerDay(cron), instructionText: goal ?? "" },
    { authorIsOwner: isOwner && !input.bot },
  );
  if (!DIRECTIONS.has(direction)) return outcome(409, "scheduled_job_rules_invalid", "Could not classify the change");
  const needsConfirmation = direction === "loosen" || direction === "mixed";
  // A Space admin may only tighten (D09.M1.6, decision 2); anything loosening needs the bot owner.
  // With no bot owner on the job nobody could ever approve, so the bot is refused rather than left waiting.
  if (!isOwner && (!input.bot || job.owner_user_id === null) && needsConfirmation) return outcome(403, "owner_confirmation_required", "Only the bot owner can loosen this schedule");

  const revisionId = crypto.randomUUID();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const authorKind = input.bot ? "bot" : isOwner ? "owner" : "space_admin";
  const revisionNo = await db.prepare("SELECT COALESCE(MAX(revision_no), 0) + 1 AS next FROM scheduled_job_revisions WHERE job_id = ?")
    .bind(job.id).first<{ next: number }>();
  const next = revisionNo?.next ?? 2;
  const insertSql = `INSERT INTO scheduled_job_revisions (id, job_id, revision_no, parent_revision_id, author_kind, author_user_id,
      source_message_id, source_chat_id, schedule_json, rules_json, instruction_text, direction, state, created_at, decided_at, decided_by)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM scheduled_jobs WHERE id = ? AND active_revision_id IS ? AND pending_revision_id IS ?)`;
  const insertArgs = (state: "active" | "pending_confirmation") => [
    revisionId, job.id, next, active.id, authorKind, caller.userId || null, input.bot?.sourceMessageId ?? null, input.bot?.sourceChatId ?? null, JSON.stringify(newSchedule),
    JSON.stringify(newRules), goal, direction, state, now, state === "active" ? now : null,
    state === "active" ? (caller.userId || null) : null,
    job.id, active.id, job.pending_revision_id,
  ];

  if (needsConfirmation) {
    // Loosening: the active revision stays in force; the new one waits for the bot owner.
    const results = await db.batch([
      db.prepare(`UPDATE scheduled_job_revisions SET state = 'superseded' WHERE job_id = ? AND state = 'pending_confirmation'
        AND EXISTS (SELECT 1 FROM scheduled_jobs WHERE id = ? AND active_revision_id IS ? AND pending_revision_id IS ?)`)
        .bind(job.id, job.id, active.id, job.pending_revision_id),
      db.prepare(insertSql).bind(...insertArgs("pending_confirmation")),
      db.prepare("UPDATE scheduled_jobs SET pending_revision_id = ?, updated_at = ? WHERE id = ? AND active_revision_id IS ? AND pending_revision_id IS ?")
        .bind(revisionId, nowIso, job.id, active.id, job.pending_revision_id),
    ]);
    if (results.slice(1).some((r) => r.meta.changes !== 1)) return outcome(409, "revision_conflict", "The schedule changed; reload and try again");
    return { status: 202, body: { id: job.id, revision_id: revisionId, state: "pending_confirmation", direction, active_revision_id: active.id } };
  }

  // Tightening or neutral: applied now, in one batch with the job pointer moved last. next_run_at
  // is written in the same batch so the due sweep never sees the new rules with the old fire time.
  const applied = dispatchColumns(newRules, newSchedule, goal, nowIso);
  const results = await db.batch([
    db.prepare(`UPDATE scheduled_job_revisions SET state = 'superseded' WHERE id = ? AND state = 'active'
      AND EXISTS (SELECT 1 FROM scheduled_jobs WHERE id = ? AND active_revision_id = ? AND pending_revision_id IS ?)`)
      .bind(active.id, job.id, active.id, job.pending_revision_id),
    db.prepare(insertSql).bind(...insertArgs("active")),
    db.prepare(`UPDATE scheduled_jobs SET params = CASE WHEN json_valid(params) AND (cron_expression IS NOT ? OR COALESCE(tz, 'UTC') IS NOT ?)
          THEN json_remove(params, '$._one_shot', '$._run_at') ELSE params END, cron_expression = ?, tz = ?, goal = ?, max_run_credits = ?, approved_actions_json = ?,
        quiet_hours_start = ?, quiet_hours_end = ?, quiet_hours_timezone = ?, active_revision_id = ?, updated_at = ?, next_run_at = ?
      WHERE id = ? AND active_revision_id = ? AND pending_revision_id IS ?`)
      .bind(applied.cron, applied.tz, applied.cron, applied.tz, applied.goal, applied.maxRunCredits, applied.approvedActionsJson, applied.quietStart,
        applied.quietEnd, applied.quietTz, revisionId, nowIso, scheduledJobNextRunAt(cron, tz, job.enabled === 1, now),
        job.id, active.id, job.pending_revision_id),
  ]);
  if (results.some((r) => r.meta.changes !== 1)) return outcome(409, "revision_conflict", "The schedule changed; reload and try again");
  return { status: 200, body: { id: job.id, revision_id: revisionId, state: "active", direction, active_revision_id: revisionId } };
}

export function registerScheduledJobRevisionRoutes<T extends { PLATFORM_DB: Db; PLATFORM_SECRET: string; BILLING_WORKER?: Fetcher }>(
  app: Hono<{ Bindings: T }>,
  deps: ScheduledJobRevisionDeps,
): void {
  app.use(SCHEDULES_PATH, requireSpaceMembership({ GET: "member", POST: "member" }));
  app.use(SCHEDULE_PATH, requireSpaceMembership({ PATCH: "member" }));
  app.use(SCHEDULE_DECISION_PATH, requireSpaceMembership({ POST: "member" }));
  app.use(SCHEDULE_REVISIONS_PATH, requireSpaceMembership({ GET: "member" }));

  app.get(SCHEDULES_PATH, async (c) => {
    const { spaceId, projectId } = c.req.param();
    const caller = await callerOf(c, spaceId);
    if (!(await spaceInTenant(c.env.PLATFORM_DB, spaceId, caller.tenantId))) return errorJson(c, 404, "not_found", "Space not found");
    const denied = await deps.requireAutomationProject(c, spaceId, projectId, "read");
    if (denied) return denied;
    const rows = await c.env.PLATFORM_DB.prepare(
      `SELECT id, name, cron_expression, goal, max_run_credits, enabled, status, owner_user_id, active_revision_id, pending_revision_id
         FROM scheduled_jobs WHERE space_id = ? AND tenant_id = ? AND project_id = ? ORDER BY created_at DESC`,
    ).bind(spaceId, caller.tenantId, projectId).all();
    return c.json({ schedules: rows.results ?? [] });
  });

  // D09.M7.2: what changed, who changed it and from which message.
  app.get(SCHEDULE_REVISIONS_PATH, async (c) => {
    const { spaceId, projectId, jobId } = c.req.param();
    const caller = await callerOf(c, spaceId);
    if (!(await spaceInTenant(c.env.PLATFORM_DB, spaceId, caller.tenantId))) return errorJson(c, 404, "not_found", "Space not found");
    const denied = await deps.requireAutomationProject(c, spaceId, projectId, "read");
    if (denied) return denied;
    const job = await c.env.PLATFORM_DB.prepare("SELECT id FROM scheduled_jobs WHERE id = ? AND space_id = ? AND tenant_id = ? AND project_id = ?")
      .bind(jobId, spaceId, caller.tenantId, projectId).first<{ id: string }>();
    if (!job) return errorJson(c, 404, "not_found", "Schedule not found");
    const { results } = await c.env.PLATFORM_DB.prepare(
      `SELECT id, revision_no, author_kind, source_message_id, source_chat_id, schedule_json, rules_json, instruction_text, direction, state, created_at
         FROM scheduled_job_revisions WHERE job_id = ? ORDER BY revision_no DESC LIMIT 50`,
    ).bind(job.id).all<{ schedule_json: string; rules_json: string }>();
    return c.json({ revisions: (results ?? []).map(({ schedule_json, rules_json, ...row }) => {
      let schedule: { cron_expression?: string; cron?: string; tz?: string } = {};
      try { schedule = JSON.parse(schedule_json) as typeof schedule; } catch { /* shown without a time */ }
      // Message limits as counts: the allowed addresses themselves are only stored as hashes.
      const outbound = parseRules(rules_json)?.outbound;
      return { ...row, cron_expression: schedule.cron_expression ?? schedule.cron ?? null, tz: schedule.tz ?? null,
        ...(outbound ? { limits: { recipients: outbound.recipient_allowlist.length, max_messages_per_run: outbound.max_messages_per_run, max_messages_per_day: outbound.max_messages_per_day } } : {}) };
    }) });
  });

  // Create: the bot owner or a Space owner/admin may create. A Space manager's job has no owner
  // until the bot owner is recorded, so a manager can never approve a loosening of their own job.
  app.post(SCHEDULES_PATH, async (c) => {
    const { spaceId, projectId } = c.req.param();
    const caller = await callerOf(c, spaceId);
    if (!(await spaceInTenant(c.env.PLATFORM_DB, spaceId, caller.tenantId))) return errorJson(c, 404, "not_found", "Space not found");
    const denied = await deps.requireAutomationProject(c, spaceId, projectId, "manage");
    if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") return errorJson(c, 400, "bad_request", "A JSON body is required");
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
    const cron = typeof body.cron_expression === "string" ? body.cron_expression : "";
    const goal = body.goal === undefined || body.goal === null ? null : typeof body.goal === "string" ? body.goal : undefined;
    const tz = typeof body.tz === "string" ? body.tz : "UTC";
    if (!name || !cron) return errorJson(c, 400, "bad_request", "name and cron_expression are required");
    if (goal === undefined || (goal !== null && goal.length > MAX_GOAL_LENGTH)) return errorJson(c, 400, "bad_request", "goal must be a string");
    const cronError = validateCronExpression(cron);
    if (cronError) return errorJson(c, 400, "bad_request", `Invalid cron_expression: ${cronError}`);
    if (!isIanaTimeZone(tz)) return errorJson(c, 400, "bad_request", "tz must be an IANA zone");
    const quiet = body.quiet_hours === undefined || body.quiet_hours === null ? null : body.quiet_hours;
    const outbound = body.outbound === undefined ? null : await outboundRules(body.outbound);
    if (outbound && !outbound.ok) return errorJson(c, 400, "bad_request", outbound.reason);
    const parsed = parseScheduledJobRulesV1({
      ...(outbound ? { outbound: outbound.outbound } : {}),
      max_run_credits: body.max_run_credits, allowed_actions: body.approved_actions ?? [], quiet_hours: quiet,
    });
    if (!parsed.ok) return errorJson(c, 400, "bad_request", parsed.reason);
    const isManager = caller.role === "owner" || caller.role === "admin";
    const ownerUserId = !isManager && caller.userId ? caller.userId : null;
    const id = crypto.randomUUID();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const rules = parsed.rules;
    const enabled = body.enabled !== false;
    if (enabled) {
      const full = await planLimitCheck(c.env.BILLING_WORKER, c.env.PLATFORM_SECRET, caller.tenantId, spaceId, "schedules");
      if (full && !full.allowed) return errorJson(c, 402, "plan_limit_reached", full.message);
    }
    const inserted = await insertScheduledJobRow(c.env.PLATFORM_DB, {
      id, spaceId, tenantId: caller.tenantId, projectId, name, cronExpression: cron, scriptName: "", paramsJson: "{}",
      agentId: null, goal, quietHoursStart: rules.quiet_hours?.start ?? null, quietHoursEnd: rules.quiet_hours?.end ?? null,
      quietHoursTimezone: rules.quiet_hours?.tz ?? "UTC", approvedActionsJson: JSON.stringify(rules.allowed_actions),
      maxRunCredits: rules.max_run_credits, enabled, createdAt: nowIso,
      createdByUserId: caller.userId || null, workflowTemplateId: null,
    });
    if (!inserted) return errorJson(c, 409, "scheduled_job_id_conflict", "Schedule id already exists");
    const revisionId = await recordInitialScheduledJobRevision(c.env.PLATFORM_DB, {
      jobId: id, ownerUserId, creatorIsManager: isManager, actorUserId: caller.userId || null,
      cron, tz, goal, rules, enabled, nowMs: now,
    });
    if (!revisionId) return errorJson(c, 409, "revision_conflict", "Schedule could not be recorded");
    await writeScheduleAuditEvent(c.env.PLATFORM_DB, caller, "create", id, { revision_id: revisionId });
    return c.json({ id, revision_id: revisionId, state: "active", direction: "initial", owner_user_id: ownerUserId, warnings: scheduledJobGoalWarnings(goal) }, 201);
  });

  app.patch(SCHEDULE_PATH, async (c) => {
    const { spaceId, projectId, jobId } = c.req.param();
    const caller = await callerOf(c, spaceId);
    if (!(await spaceInTenant(c.env.PLATFORM_DB, spaceId, caller.tenantId))) return errorJson(c, 404, "not_found", "Space not found");
    const denied = await deps.requireAutomationProject(c, spaceId, projectId, "manage");
    if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const out = await applyScheduledJobEdit(c.env.PLATFORM_DB, { spaceId, tenantId: caller.tenantId, projectId, jobId, caller, body });
    if (out.status === 200 || out.status === 202) await writeScheduleAuditEvent(c.env.PLATFORM_DB, caller, out.status === 202 ? "edit_pending" : "edit", jobId, { status: out.status });
    return c.json(out.body, out.status as 200 | 202 | 400 | 403 | 404 | 409);
  });

  app.post(SCHEDULE_DECISION_PATH, async (c) => {
    const { spaceId, projectId, jobId, revisionId, decision } = c.req.param();
    if (decision !== "approve" && decision !== "reject") return errorJson(c, 404, "not_found", "Unknown decision");
    const caller = await callerOf(c, spaceId);
    if (!(await spaceInTenant(c.env.PLATFORM_DB, spaceId, caller.tenantId))) return errorJson(c, 404, "not_found", "Space not found");
    const denied = await deps.requireAutomationProject(c, spaceId, projectId, "manage");
    if (denied) return denied;
    const db = c.env.PLATFORM_DB;
    const job = await loadJob(db, spaceId, caller.tenantId, projectId, jobId);
    if (!job) return errorJson(c, 404, "not_found", "Scheduled job not found");
    const isOwner = job.owner_user_id !== null && caller.userId !== "" && job.owner_user_id === caller.userId;
    if (!isOwner) return errorJson(c, 403, "scheduled_job_owner_required", "Only the bot owner can decide this revision");
    const revision = await db.prepare("SELECT * FROM scheduled_job_revisions WHERE id = ? AND job_id = ?")
      .bind(revisionId, job.id).first<RevisionRow>();
    if (!revision) return errorJson(c, 404, "not_found", "Revision not found");
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    if (decision === "approve") {
      if (revision.state === "active" && job.active_revision_id === revision.id) {
        return c.json({ id: job.id, revision_id: revision.id, state: "active", idempotent: true });
      }
      if (revision.state !== "pending_confirmation") return errorJson(c, 409, "revision_not_pending", "This revision is not awaiting approval");
      if (revision.parent_revision_id !== job.active_revision_id) {
        // Stale: a newer revision became active after this one was proposed. Expire it.
        await db.batch([
          db.prepare("UPDATE scheduled_job_revisions SET state = 'expired', decided_at = ?, decided_by = ? WHERE id = ? AND state = 'pending_confirmation'")
            .bind(now, caller.userId, revision.id),
          db.prepare("UPDATE scheduled_jobs SET pending_revision_id = NULL WHERE id = ? AND pending_revision_id = ?").bind(job.id, revision.id),
        ]);
        return errorJson(c, 409, "revision_stale", "A newer revision is active; this proposal is no longer valid");
      }
      const rules = parseRules(revision.rules_json);
      const schedule = parseSchedule(revision.schedule_json);
      if (!rules || !schedule) return errorJson(c, 409, "scheduled_job_rules_invalid", "The revision is not readable");
      const applied = dispatchColumns(rules, schedule, revision.instruction_text, nowIso);
      const guard = "EXISTS (SELECT 1 FROM scheduled_jobs WHERE id = ? AND active_revision_id = ? AND pending_revision_id = ?)";
      const results = await db.batch([
        db.prepare(`UPDATE scheduled_job_revisions SET state = 'superseded' WHERE id = ? AND state = 'active' AND ${guard}`)
          .bind(job.active_revision_id, job.id, job.active_revision_id, revision.id),
        db.prepare(`UPDATE scheduled_job_revisions SET state = 'active', decided_at = ?, decided_by = ?
          WHERE id = ? AND state = 'pending_confirmation' AND ${guard}`)
          .bind(now, caller.userId, revision.id, job.id, job.active_revision_id, revision.id),
        db.prepare(`UPDATE scheduled_jobs SET params = CASE WHEN json_valid(params) AND (cron_expression IS NOT ? OR COALESCE(tz, 'UTC') IS NOT ?)
          THEN json_remove(params, '$._one_shot', '$._run_at') ELSE params END, cron_expression = ?, tz = ?, goal = ?, max_run_credits = ?, approved_actions_json = ?,
            quiet_hours_start = ?, quiet_hours_end = ?, quiet_hours_timezone = ?, active_revision_id = ?, pending_revision_id = NULL,
            updated_at = ?, next_run_at = ?
          WHERE id = ? AND active_revision_id = ? AND pending_revision_id = ?`)
          .bind(applied.cron, applied.tz, applied.cron, applied.tz, applied.goal, applied.maxRunCredits, applied.approvedActionsJson, applied.quietStart,
            applied.quietEnd, applied.quietTz, revision.id, nowIso, scheduledJobNextRunAt(schedule.cron, schedule.tz, job.enabled === 1, now),
            job.id, job.active_revision_id, revision.id),
      ]);
      if (results.some((r) => r.meta.changes !== 1)) return errorJson(c, 409, "revision_conflict", "The schedule changed; reload and try again");
      await writeScheduleAuditEvent(db, caller, "approve", job.id, { revision_id: revision.id });
      return c.json({ id: job.id, revision_id: revision.id, state: "active", active_revision_id: revision.id });
    }

    if (revision.state !== "pending_confirmation") return errorJson(c, 409, "revision_not_pending", "This revision is not awaiting approval");
    const results = await db.batch([
      db.prepare("UPDATE scheduled_job_revisions SET state = 'rejected', decided_at = ?, decided_by = ? WHERE id = ? AND state = 'pending_confirmation'")
        .bind(now, caller.userId, revision.id),
      db.prepare("UPDATE scheduled_jobs SET pending_revision_id = NULL, updated_at = ? WHERE id = ? AND pending_revision_id = ?")
        .bind(nowIso, job.id, revision.id),
    ]);
    if (results.some((r) => r.meta.changes !== 1)) return errorJson(c, 409, "revision_conflict", "The schedule changed; reload and try again");
    await writeScheduleAuditEvent(db, caller, "reject", job.id, { revision_id: revision.id });
    return c.json({ id: job.id, revision_id: revision.id, state: "rejected" });
  });
}
