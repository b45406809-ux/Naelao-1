// G-AY01: Human-in-the-Loop (HITL) Approval Durable Object.
//
// When an agent tool is marked require_approval:true, the AgentDO:
//   1. Creates an approval request here (POST /requests)
//   2. Transitions FSM to AWAITING_HUMAN
//   3. Sets a 30s alarm for auto-reject
//
// Builder approves or rejects via:
//   PUT /requests/:approvalId/approve   → { approved: true }
//   PUT /requests/:approvalId/reject    → { approved: false, reason }
//
// Agent resumes by polling GET /requests/:approvalId.
//
// One HITLApprovalDO per Space (named by spaceId).
//
// WS-7 (audit plan) — DO-naming exception, documented not normalized: addressed by plain
// `idFromName(\`hitl:${spaceId}\`)`, not the HMAC-SHA256(tenantId, secret):type:id convention
// SpaceDO/NaelaoAgentDO use (G-BA01). Accepted because spaceId is always server-derived from an
// already-authenticated request, never a client-controlled value passed straight through — the
// same rationale as TaskDO's exception (see its file header for the full writeup). Normalizing
// would need a live-migration plan for already-provisioned instances; deferred, not dropped.

import { summarizeApprovalDecisions, type ApprovalStatRow } from "../approval-decision-stats.js";
import { DurableObject } from "cloudflare:workers";
import { readBoundedRequestBytes, RequestBodyTooLargeError } from "@naelao/http";
import { traceClass } from "@naelao/tracing";
import { scrubSecrets, secretValuesOf } from "@naelao/security";

const AUTO_REJECT_MS = 30_000;
const MAX_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TOOL_INPUT_BYTES = 64 * 1024;
const MAX_APPROVAL_LIST = 50;

// "expired" (D07, spec addendum 2026-12-20 req. 3): a decision that could not resume the paused
// work. Distinct from "timeout" (nobody answered in time) so the person is told the approval lapsed,
// never that it was answered.
type ApprovalStatus = "pending" | "approved" | "answered" | "rejected" | "timeout" | "expired";
const EXPIRY_REASON_CODE = /^[a-z_]{1,64}$/;

interface ApprovalRow {
  id: string;
  run_id: string;
  session_id: string;
  tool_name: string;
  tool_input: string;   // JSON
  action_description: string;
  status: ApprovalStatus;
  reject_reason: string | null;
  created_at: string;
  resolved_at: string | null;
  expires_at: number;   // unix ms
  // §A1.17 Phase O: set the first (and only) time an approved request is redeemed via
  // /requests/:id/consume — a Bearer nak_... agent's own resubmitted HTTP request, not the
  // in-loop reasoning gate (which never calls consume; it just polls until resolved). Without
  // this, the same approval_id could authorize an unbounded number of later, different requests.
  consumed_at: string | null;
  // The Durable Object id (stringified) of the agent DO whose reasoning loop opened this
  // request, when one did. A run can suspend waiting for a human, and the checkpoint that lets
  // it continue lives in THAT DO — which is addressed per space:project:thread, so it cannot be
  // rederived from the space alone. Null for approvals opened outside a loop (the Phase O
  // HTTP agent-key gate), which have no run to resume.
  resume_do_id: string | null;
  // app_tool: the run is paused until the person's own app (AG-UI client or canvas micro-app) runs a
  // tool it declared and sends the result. Answered like a question, but never shown in the approvals inbox.
  kind: "approval" | "question" | "app_tool";
  question: string | null;
  options_json: string | null;
  questions_json: string | null;
  answer: string | null;
  /** Exact human owner who alone may view and decide a guest-bot approval. */
  approver_user_id: string | null;
  account_owner_user_id?: string | null;
  /** Group context retained for current-authority checks at read, decision and resume. */
  approval_group_thread_id: string | null;
  approval_guest_bot_id: string | null;
  /** D07: machine reason code set when an answered or approved request could not resume. */
  expired_reason_code: string | null;
}

export class HITLApprovalDO extends DurableObject {
  private initialized = false;

  private ensureInit(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS approvals (
        id                 TEXT PRIMARY KEY,
        run_id             TEXT NOT NULL,
        session_id         TEXT NOT NULL,
        tool_name          TEXT NOT NULL,
        tool_input         TEXT NOT NULL DEFAULT '{}',
        action_description TEXT NOT NULL,
        status             TEXT NOT NULL DEFAULT 'pending',
        reject_reason      TEXT,
        created_at         TEXT NOT NULL DEFAULT (datetime('now')),
        resolved_at        TEXT,
        expires_at         INTEGER NOT NULL,
        consumed_at        TEXT,
        resume_do_id       TEXT,
        kind               TEXT NOT NULL DEFAULT 'approval',
        question           TEXT,
        options_json       TEXT,
        questions_json     TEXT,
        answer             TEXT,
        approver_user_id   TEXT,
        approval_group_thread_id TEXT,
        approval_guest_bot_id TEXT,
        expired_reason_code TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_run ON approvals(run_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at DESC);
    `);
    // CREATE TABLE IF NOT EXISTS is a no-op against a table that already exists, so an instance
    // created before resume_do_id existed would never gain the column. Adding it here rather than
    // silently running without it — the same forward-fix shape migration 0048 used for the
    // api_keys table this exact mistake had already broken once.
    try {
      this.ctx.storage.sql.exec(`ALTER TABLE approvals ADD COLUMN resume_do_id TEXT`);
    } catch {
      /* already present — the ordinary case on every wake-up after the first */
    }
    for (const migration of [
      "ALTER TABLE approvals ADD COLUMN kind TEXT NOT NULL DEFAULT 'approval'",
      "ALTER TABLE approvals ADD COLUMN question TEXT",
      "ALTER TABLE approvals ADD COLUMN options_json TEXT",
      "ALTER TABLE approvals ADD COLUMN questions_json TEXT",
      "ALTER TABLE approvals ADD COLUMN answer TEXT",
      "ALTER TABLE approvals ADD COLUMN approver_user_id TEXT",
      "ALTER TABLE approvals ADD COLUMN account_owner_user_id TEXT",
      "ALTER TABLE approvals ADD COLUMN approval_group_thread_id TEXT",
      "ALTER TABLE approvals ADD COLUMN approval_guest_bot_id TEXT",
      "ALTER TABLE approvals ADD COLUMN expired_reason_code TEXT",
    ]) {
      try { this.ctx.storage.sql.exec(migration); } catch { /* already present */ }
    }
    this.initialized = true;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.body && request.method !== "GET" && request.method !== "HEAD") {
      try {
        request = new Request(request, { body: await readBoundedRequestBytes(request, 2 * 1024 * 1024) });
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
        return Response.json({ error_code: "invalid_request_body" }, { status: 400 });
      }
    }
    this.ensureInit();
    const url = new URL(request.url);
    const method = request.method;

    // POST /requests — create a new approval request. ttl_ms lets a caller outside the in-loop
    // reasoning gate (§A1.17 Phase O's HTTP-level agent-key approval gate) ask for a realistic
    // human-review window instead of the 30s default the reasoning loop's own synchronous poll
    // was tuned for.
    if (method === "POST" && url.pathname === "/requests") {
      const value: unknown = await request.json().catch(() => undefined);
      if (!value || typeof value !== "object" || Array.isArray(value))
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const body = value as Record<string, unknown>;
      const toolInput = body.tool_input ?? {};
      let serializedToolInput: string;
      try { serializedToolInput = JSON.stringify(toolInput); }
      catch { return Response.json({ error: "invalid_tool_input" }, { status: 400 }); }
      const validOptions = (options: unknown): options is string[] => options === undefined ||
        (Array.isArray(options) && options.length <= 8 && options.every((item) => typeof item === "string" && item.length <= 500));
      const validQuestions = (questions: unknown): questions is Array<{ question: string; options?: string[] }> => questions === undefined ||
        (Array.isArray(questions) && questions.length <= 5 && questions.every((item) => !!item && typeof item === "object" &&
          !Array.isArray(item) && typeof item.question === "string" && item.question.trim().length > 0 && item.question.length <= 2000 && validOptions(item.options)));
      if (typeof body.run_id !== "string" || !body.run_id.trim() || body.run_id.length > 256 ||
          typeof body.session_id !== "string" || !body.session_id.trim() || body.session_id.length > 256 ||
          typeof body.tool_name !== "string" || !body.tool_name.trim() || body.tool_name.length > 256 ||
          typeof body.action_description !== "string" || !body.action_description.trim() || body.action_description.length > 8000 ||
          new TextEncoder().encode(serializedToolInput).byteLength > MAX_TOOL_INPUT_BYTES ||
          !toolInput || typeof toolInput !== "object" || Array.isArray(toolInput) ||
          (body.kind !== undefined && body.kind !== "approval" && body.kind !== "question" && body.kind !== "app_tool") ||
          (body.question !== undefined && (typeof body.question !== "string" || body.question.length > 2000)) ||
          !validOptions(body.options) || !validQuestions(body.questions) ||
          (body.ttl_ms !== undefined && (!Number.isSafeInteger(body.ttl_ms) || (body.ttl_ms as number) < 1 || (body.ttl_ms as number) > MAX_APPROVAL_TTL_MS)) ||
          (body.resume_do_id !== undefined && (typeof body.resume_do_id !== "string" || body.resume_do_id.length > 1024))) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      if (body.approver_user_id !== undefined && (typeof body.approver_user_id !== "string"
        || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.approver_user_id))) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      if (body.account_owner_user_id !== undefined && (typeof body.account_owner_user_id !== "string"
        || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.account_owner_user_id))) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      for (const key of ["approval_group_thread_id", "approval_guest_bot_id"] as const) {
        if (body[key] !== undefined && (typeof body[key] !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body[key]))) {
          return Response.json({ error: "invalid_request" }, { status: 400 });
        }
      }
      if (Boolean(body.approval_group_thread_id) !== Boolean(body.approval_guest_bot_id) ||
          (body.approval_group_thread_id && !body.approver_user_id)) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const ttlMs = body.ttl_ms === undefined ? AUTO_REJECT_MS : body.ttl_ms as number;
      const expiresAt = Date.now() + ttlMs;

      // A repeating schedule asks the same thing every time. Only its newest ask waits; earlier ones expire, unanswered.
      const schedule = /^scheduled-job:[A-Za-z0-9_-]+:/.exec(body.run_id)?.[0];
      if (schedule) this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'timeout', reject_reason = ?, resolved_at = ?
          WHERE status = 'pending' AND tool_name = ? AND substr(run_id, 1, ?) = ? AND run_id != ?`,
        "superseded: a later run of this schedule asked again.", now, body.tool_name, schedule.length, schedule, body.run_id);

      this.ctx.storage.sql.exec(
        `INSERT INTO approvals (id, run_id, session_id, tool_name, tool_input, action_description, status, created_at, expires_at, resume_do_id, kind, question, options_json, questions_json, approver_user_id, approval_group_thread_id, approval_guest_bot_id, account_owner_user_id)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, body.run_id, body.session_id, body.tool_name,
        serializedToolInput,
        body.action_description, now, expiresAt, body.resume_do_id ?? null,
        body.kind ?? "approval", body.question ?? null,
        Array.isArray(body.options) && body.options.length ? JSON.stringify(body.options) : null,
        Array.isArray(body.questions) && body.questions.length ? JSON.stringify(body.questions) : null,
        body.approver_user_id ?? null,
        body.approval_group_thread_id ?? null,
        body.approval_guest_bot_id ?? null,
        body.account_owner_user_id ?? null
      );

      // Set alarm to auto-reject when TTL expires
      const existingAlarm = await this.ctx.storage.getAlarm();
      if (!existingAlarm || existingAlarm > expiresAt) {
        await this.ctx.storage.setAlarm(expiresAt);
      }

      return Response.json({ approval_id: id, expires_at: new Date(expiresAt).toISOString() }, { status: 201 });
    }

    // A scheduled run's id has a colon too, but its request is the run's own: it waits in that run's chat.
    // POST /close-worker-requests — the planner run that started these workers has ended, so
    // nobody will consume an answer. Left pending they showed as stale cards in the chat (a
    // worker's question appeared under a finished answer) and piled up in the inbox.
    if (method === "POST" && url.pathname === "/close-worker-requests") {
      const value = await request.json().catch(() => undefined) as { session_id?: unknown; since?: unknown; keep_run_ids?: unknown } | undefined;
      if (!value || typeof value.session_id !== "string" || !value.session_id || typeof value.since !== "string")
        return Response.json({ error: "invalid_request" }, { status: 400 });
      // D-072: a worker that is still waiting on this person keeps its request open, so approving
      // it from the inbox resumes the worker (spec P4.g). Only requests nobody will consume close.
      const keep = value.keep_run_ids === undefined ? [] : value.keep_run_ids;
      if (!Array.isArray(keep) || keep.length > 200 || keep.some((id) => typeof id !== "string" || !id || id.length > 300))
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const keepJson = JSON.stringify(keep);
      const closed = this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'timeout', reject_reason = ?, resolved_at = ?
          WHERE status = 'pending' AND session_id = ? AND instr(run_id, ':') > 0 AND run_id NOT LIKE 'scheduled-job:%' AND created_at >= ?
            AND run_id NOT IN (SELECT value FROM json_each(?)) RETURNING id`,
        "The task that asked this has finished — ask again if it is still needed.",
        new Date().toISOString(), value.session_id, value.since, keepJson,
      ).toArray() as unknown as Array<{ id: string }>;
      this.forget(closed);
      return Response.json({ closed: closed.length });
    }

    // POST /supersede-worker-requests — D07.P14: a newer run started in the same session, so the
    // earlier run is over for good. Worker requests it left parked (kept open at its end so a late
    // approval could still resume them) close now with their own reason, not before.
    if (method === "POST" && url.pathname === "/supersede-worker-requests") {
      const value = await request.json().catch(() => undefined) as { session_id?: unknown; before?: unknown } | undefined;
      if (!value || typeof value.session_id !== "string" || !value.session_id || typeof value.before !== "string")
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const closed = this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'timeout', reject_reason = ?, resolved_at = ?
          WHERE status = 'pending' AND session_id = ? AND instr(run_id, ':') > 0 AND run_id NOT LIKE 'scheduled-job:%' AND created_at < ? RETURNING id`,
        "superseded: a newer message started in this chat — ask again if it is still needed.",
        new Date().toISOString(), value.session_id, value.before,
      ).toArray() as unknown as Array<{ id: string }>;
      this.forget(closed);
      return Response.json({ closed: closed.length });
    }

    // GET /requests/:approvalId — poll for approval status
    const approvalMatch = url.pathname.match(/^\/requests\/([^/]+)$/);
    if (method === "GET" && approvalMatch?.[1]) {
      const rows = this.ctx.storage.sql
        .exec(`SELECT * FROM approvals WHERE id = ?`, approvalMatch[1])
        .toArray() as unknown as ApprovalRow[];
      if (!rows[0]) return Response.json({ error: "not_found" }, { status: 404 });

      const row = rows[0];
      // Check if expired but not yet processed by alarm
      if (row.status === "pending" && row.expires_at <= Date.now()) {
        this.expireApproval(row.id);
        return Response.json({ ...row, status: "timeout" as ApprovalStatus });
      }
      return Response.json(row);
    }

    // GET /decision-stats?days=N — Analytics "Your decisions": counts and median answer time for
    // requests opened in the window. Aggregates only; no tool input or description leaves here.
    if (method === "GET" && url.pathname === "/decision-stats") {
      const days = Number(url.searchParams.get("days") ?? "7");
      if (![7, 14, 30, 90].includes(days)) return Response.json({ error: "invalid_days" }, { status: 400 });
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const rows = this.ctx.storage.sql
        .exec(`SELECT status, kind, created_at, CASE WHEN status = 'pending' AND expires_at <= ? THEN 'timeout' ELSE status END AS effective_status, resolved_at
                 FROM approvals WHERE created_at >= ?`, Date.now(), since)
        .toArray() as unknown as Array<ApprovalStatRow & { effective_status: string }>;
      return Response.json(summarizeApprovalDecisions(rows.map((r) => ({ ...r, status: r.effective_status }))));
    }

    // GET /requests — list pending approvals for a run
    if (method === "GET" && url.pathname === "/requests") {
      const runId = url.searchParams.get("run_id");
      const sessionId = url.searchParams.get("session_id");
      // D-072: the Approvals page's Decided tab asked this pending-only list and filtered out
      // pending, so it was always empty. state=decided lists answered, declined and expired ones.
      const decided = url.searchParams.get("state") === "decided";
      const viewerUserId = url.searchParams.get("viewer_user_id") ?? "";
      const offsetText = url.searchParams.get("offset") ?? "0";
      if (!/^(0|[1-9][0-9]{0,6})$/.test(offsetText))
        return Response.json({ error: "invalid_offset" }, { status: 400 });
      const offset = Number(offsetText);
      this.forget(this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'timeout', reject_reason = ?, resolved_at = ? WHERE status = 'pending' AND expires_at <= ? RETURNING id`,
        "No answer yet — this request expired before anyone approved or declined it.", new Date().toISOString(), Date.now()
      ).toArray() as unknown as Array<{ id: string }>);
      const rows = runId
        ? this.ctx.storage.sql
            .exec(`SELECT * FROM approvals WHERE run_id = ? AND (approver_user_id IS NULL OR approver_user_id = ? OR account_owner_user_id = ?) ORDER BY created_at DESC LIMIT ? OFFSET ?`, runId, viewerUserId, viewerUserId, MAX_APPROVAL_LIST + 1, offset)
            .toArray() as unknown as ApprovalRow[]
        : sessionId && sessionId !== "inbox"
          ? this.ctx.storage.sql
            .exec(`SELECT * FROM approvals WHERE session_id = ? AND status = 'pending' AND kind != 'app_tool' AND (approver_user_id IS NULL OR approver_user_id = ? OR account_owner_user_id = ?) ORDER BY created_at DESC LIMIT ? OFFSET ?`, sessionId, viewerUserId, viewerUserId, MAX_APPROVAL_LIST + 1, offset)
            .toArray() as unknown as ApprovalRow[]
        : this.ctx.storage.sql
            .exec(`SELECT * FROM approvals WHERE ${decided ? "status != 'pending'" : "status = 'pending'"} AND kind != 'app_tool' AND (approver_user_id IS NULL OR approver_user_id = ? OR account_owner_user_id = ?) ORDER BY created_at DESC LIMIT ? OFFSET ?`, viewerUserId, viewerUserId, MAX_APPROVAL_LIST + 1, offset)
            .toArray() as unknown as ApprovalRow[];
      const hasMore = rows.length > MAX_APPROVAL_LIST;
      return Response.json({ approvals: rows.slice(0, MAX_APPROVAL_LIST), has_more: hasMore,
        next_offset: hasMore ? offset + MAX_APPROVAL_LIST : null });
    }

    // POST /requests/:approvalId/expire — D07: the decision (or the pending request) can no longer
    // resume its paused work. Ends it as "expired" with a reason code; never as "answered". Refused
    // once a person declined it or it was consumed, so a decided record is not rewritten.
    const expireMatch = url.pathname.match(/^\/requests\/([^/]+)\/expire$/);
    if (method === "POST" && expireMatch?.[1]) {
      const value: unknown = await request.json().catch(() => undefined);
      const reasonCode = value && typeof value === "object" && !Array.isArray(value) ? (value as { reason_code?: unknown }).reason_code : undefined;
      if (typeof reasonCode !== "string" || !EXPIRY_REASON_CODE.test(reasonCode))
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const rows = this.ctx.storage.sql
        .exec(`SELECT id, status, consumed_at FROM approvals WHERE id = ?`, expireMatch[1])
        .toArray() as unknown as Array<{ id: string; status: string; consumed_at: string | null }>;
      if (!rows[0]) return Response.json({ error: "not_found" }, { status: 404 });
      const row = rows[0];
      if (!["pending", "answered", "approved"].includes(row.status) || row.consumed_at) {
        return Response.json({ error: "already_resolved", current_status: row.status }, { status: 409 });
      }
      this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'expired', expired_reason_code = ?, reject_reason = ?, resolved_at = ? WHERE id = ?`,
        reasonCode, "The paused work could not resume, so this request expired. Nothing was run.", new Date().toISOString(), row.id
      );
      this.forget([row]);
      return Response.json({ id: row.id, status: "expired", reason_code: reasonCode });
    }

    // PUT /requests/:approvalId/approve
    const approveMatch = url.pathname.match(/^\/requests\/([^/]+)\/approve$/);
    if (method === "PUT" && approveMatch?.[1]) {
      // An app-tool call is finished by the app's result, never by an approval click.
      const kindRow = this.ctx.storage.sql.exec(`SELECT kind FROM approvals WHERE id = ?`, approveMatch[1]).toArray() as unknown as Array<{ kind: string }>;
      if (kindRow[0]?.kind === "app_tool") return Response.json({ error: "app_tool_needs_result" }, { status: 400 });
      // "Approved" is no answer: the waiting run would fail with a question it thinks could not be asked.
      if (kindRow[0]?.kind === "question") return Response.json({ error: "question_needs_answer" }, { status: 400 });
      return this.resolveApproval(approveMatch[1], "approved", null);
    }

    // PUT /requests/:approvalId/reject
    const rejectMatch = url.pathname.match(/^\/requests\/([^/]+)\/reject$/);
    if (method === "PUT" && rejectMatch?.[1]) {
      let body: unknown;
      if (request.body) {
        try { body = await request.json(); }
        catch { return Response.json({ error: "invalid_request" }, { status: 400 }); }
      }
      if (body !== undefined && (!body || typeof body !== "object" || Array.isArray(body) ||
        ((body as { reason?: unknown }).reason !== undefined &&
          (typeof (body as { reason?: unknown }).reason !== "string" || (body as { reason: string }).reason.length > 4000))))
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const reason = body && typeof body === "object" ? (body as { reason?: string }).reason : undefined;
      return this.resolveApproval(rejectMatch[1], "rejected", reason ?? "Builder rejected");
    }

    // PUT /requests/:questionId/answer — resolve a planner questionnaire.
    const answerMatch = url.pathname.match(/^\/requests\/([^/]+)\/answer$/);
    if (method === "PUT" && answerMatch?.[1]) {
      const body: unknown = await request.json().catch(() => undefined);
      const answer = body && typeof body === "object" && !Array.isArray(body) && typeof (body as { answer?: unknown }).answer === "string"
        ? (body as { answer: string }).answer.trim() : "";
      if (!answer) return Response.json({ error: "answer is required" }, { status: 400 });
      const rows = this.ctx.storage.sql
        .exec(`SELECT id, status, kind FROM approvals WHERE id = ?`, answerMatch[1])
        .toArray() as unknown as Array<{ id: string; status: string; kind: string }>;
      if (!rows[0]) return Response.json({ error: "not_found" }, { status: 404 });
      if (rows[0].kind !== "question" && rows[0].kind !== "app_tool") return Response.json({ error: "not_a_question" }, { status: 400 });
      // An app-tool answer is a JSON result; cutting it would corrupt it, so an oversized one is refused.
      if (answer.length > (rows[0].kind === "app_tool" ? 40_000 : Infinity)) return Response.json({ error: "answer_too_large" }, { status: 413 });
      if (rows[0].status !== "pending") return Response.json({ error: "already_resolved", current_status: rows[0].status }, { status: 409 });
      const expires = this.ctx.storage.sql.exec(`SELECT expires_at FROM approvals WHERE id = ?`, answerMatch[1]).toArray() as unknown as Array<{ expires_at: number }>;
      if (expires[0] && expires[0].expires_at <= Date.now()) {
        this.expireApproval(answerMatch[1]);
        return Response.json({ error: "approval_expired" }, { status: 409 });
      }
      this.ctx.storage.sql.exec(
        `UPDATE approvals SET status = 'answered', answer = ?, resolved_at = ? WHERE id = ?`,
        rows[0].kind === "app_tool" ? answer : answer.slice(0, 4000), new Date().toISOString(), answerMatch[1]
      );
      return Response.json({ id: answerMatch[1], status: "answered" });
    }

    // POST /requests/:approvalId/consume — §A1.17 Phase O: single-use redemption of an
    // APPROVED request by the router's agent-key gate, once the agent's caller resubmits the
    // original request with X-Naelao-Approval-Id. The read-then-write below is safe from a
    // double-consume race WITHOUT needing to inspect the UPDATE's affected-row count: a
    // Durable Object processes one request to completion before starting the next (CF's
    // single-threaded-per-instance guarantee), so a second concurrent /consume call can only
    // ever observe this row AFTER the first call's UPDATE has already committed — it will see
    // consumed_at already set and be rejected by the check above, never racing the WHERE clause
    // itself. run_id/tool_name must match the EXACT agent+action this approval was opened for,
    // so an approval granted for one action can never be replayed against a different one.
    const consumeMatch = url.pathname.match(/^\/requests\/([^/]+)\/consume$/);
    if (method === "POST" && consumeMatch?.[1]) {
      const bodyValue: unknown = await request.json().catch(() => undefined);
      if (!bodyValue || typeof bodyValue !== "object" || Array.isArray(bodyValue))
        return Response.json({ consumed: false, reason: "bad_request" }, { status: 400 });
      const body = bodyValue as { run_id?: unknown; tool_name?: unknown };
      if (typeof body.run_id !== "string" || !body.run_id || typeof body.tool_name !== "string" || !body.tool_name)
        return Response.json({ consumed: false, reason: "bad_request" }, { status: 400 });
      const row = this.ctx.storage.sql
        .exec(`SELECT * FROM approvals WHERE id = ?`, consumeMatch[1])
        .toArray() as unknown as ApprovalRow[];
      const approval = row[0];
      if (!approval) return Response.json({ consumed: false, reason: "not_found" });
      if (approval.status === "pending" && approval.expires_at <= Date.now()) this.expireApproval(approval.id);
      if (approval.status !== "approved" || approval.consumed_at) {
        return Response.json({ consumed: false, reason: approval.consumed_at ? "already_consumed" : "not_approved" });
      }
      if (approval.run_id !== body.run_id) return Response.json({ consumed: false, reason: "run_id_mismatch" });
      if (approval.tool_name !== body.tool_name) return Response.json({ consumed: false, reason: "action_mismatch" });
      this.ctx.storage.sql.exec(
        `UPDATE approvals SET consumed_at = ? WHERE id = ? AND status = 'approved' AND consumed_at IS NULL`,
        new Date().toISOString(), approval.id
      );
      this.forget([approval]);
      return Response.json({ consumed: true });
    }

    // POST /requests/:approvalId/used — P30.12: the run that waited has taken the decision.
    const usedMatch = url.pathname.match(/^\/requests\/([^/]+)\/used$/);
    if (method === "POST" && usedMatch?.[1]) {
      this.forget([{ id: usedMatch[1] }]);
      return Response.json({ ok: true });
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  }

  private resolveApproval(id: string, status: "approved" | "rejected", reason: string | null): Response {
    const rows = this.ctx.storage.sql
      .exec(`SELECT id, status, expires_at FROM approvals WHERE id = ?`, id)
      .toArray() as unknown as { id: string; status: string; expires_at: number }[];
    if (!rows[0]) return Response.json({ error: "not_found" }, { status: 404 });
    if (rows[0].status !== "pending") {
      return Response.json({ error: "already_resolved", current_status: rows[0].status }, { status: 409 });
    }
    if (rows[0].expires_at <= Date.now()) {
      this.expireApproval(id);
      return Response.json({ error: "approval_expired", current_status: "timeout" }, { status: 409 });
    }
    this.ctx.storage.sql.exec(
      `UPDATE approvals SET status = ?, reject_reason = ?, resolved_at = ? WHERE id = ?`,
      status, reason, new Date().toISOString(), id
    );
    if (status === "rejected") this.forget([{ id }]);
    return Response.json({ id, status });
  }

  /**
   * An approval nobody answered in time. Deliberately NOT phrased as a rejection: the reason text
   * used to say "Auto-rejected", which the agent then reported to the user as though they had
   * declined. Nobody declined anything — the request simply wasn't seen. Those are different
   * facts, and only one of them means "don't ask again".
   */
  private expireApproval(id: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE approvals SET status = 'timeout', reject_reason = ?, resolved_at = ? WHERE id = ?`,
      "No answer yet — this request expired before anyone approved or declined it.",
      new Date().toISOString(), id
    );
    this.forget([{ id }]);
  }

  /**
   * P30.12: an approval that can no longer run keeps what was asked, by whom it was answered and when, with
   * any secret removed. One that is waiting, or decided and not yet used, is left exactly as it is.
   */
  private forget(rows: ReadonlyArray<{ id: string }>): void {
    const known = secretValuesOf(this.env as object);
    const columns = ["tool_input", "action_description", "question", "options_json", "questions_json", "answer", "reject_reason"] as const;
    for (const { id } of rows) {
      const row = this.ctx.storage.sql.exec(`SELECT ${columns.join(", ")} FROM approvals WHERE id = ? AND status != 'pending'`, id)
        .toArray()[0] as unknown as Record<(typeof columns)[number], string | null> | undefined;
      if (!row) continue;
      for (const column of columns) {
        const value = row[column];
        if (!value) continue;
        // JSON columns are read as JSON, so that a secret field is found by its name.
        let parsed: unknown = value;
        if (column === "tool_input" || column.endsWith("_json") || column === "answer") {
          try { parsed = JSON.parse(value); } catch { parsed = value; }
        }
        const clean = scrubSecrets(parsed, known);
        if (JSON.stringify(clean) === JSON.stringify(parsed)) continue;
        this.ctx.storage.sql.exec(`UPDATE approvals SET ${column} = ? WHERE id = ?`,
          typeof parsed === "string" ? String(clean) : JSON.stringify(clean), id);
      }
    }
  }

  override async alarm(): Promise<void> {
    this.ensureInit();
    const nowMs = Date.now();
    const expired = this.ctx.storage.sql
      .exec(`SELECT id FROM approvals WHERE status = 'pending' AND expires_at <= ?`, nowMs)
      .toArray() as unknown as { id: string }[];

    for (const row of expired) {
      this.expireApproval(row.id);
    }

    // Re-arm alarm if there are more pending approvals
    const nextPending = this.ctx.storage.sql
      .exec(`SELECT MIN(expires_at) as next_exp FROM approvals WHERE status = 'pending'`)
      .toArray() as unknown as { next_exp: number | null }[];

    const nextExp = nextPending[0]?.next_exp;
    if (nextExp) {
      await this.ctx.storage.setAlarm(nextExp);
    }
  }
}
traceClass(HITLApprovalDO);
