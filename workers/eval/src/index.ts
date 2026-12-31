// G-Q03: Evaluation Suites Worker — create/run LLM-judged eval suites for Spaces
//
// §A1 Harness Excellence Phase HX3: this worker used to only ever judge a case's raw `input`
// text as if it WERE the agent's answer — it never actually invoked an agent, so an eval suite
// could never catch a real regression in the reasoning loop, tool routing, or a skill. It also
// called api.anthropic.com directly with a hardcoded model. `mode: "agent"` dispatches a
// real /agent/run against a designated eval space+session before judging; the judge itself (and
// the synthetic-fixture generator) call OpenRouter directly through @naelao/llm-gateway's callLlm
// with GLM 5.3 Flash by default (owner decision: every chat call goes straight to OpenRouter; no
// Cloudflare AI Gateway, no Workers AI chat). The judge also now scores semantic validity
// separately from correctness — a reward-hacked answer that stuffs matching keywords without
// actually doing the task should score low on semantic_validity even if correctness looks high
// (research finding: ~20% of "solved" SWE-bench entries are reward-hacked; a validation gate that
// only pattern-matches text is not a real gate).
import { Hono } from "hono";
import { errorResponse, requestId, mintInternalToken, readBoundedRequestText, readBoundedResponseText, RequestBodyTooLargeError, requireInternalHmac, signInternalRequest } from "@naelao/http";
import { callLlm } from "@naelao/llm-gateway";
import { evaluateReleaseGate, type GateRun } from "./release-gate.js";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import {
  gradeTrace,
  hasTraceGrade,
  summarizeFailures,
  isValidTraceCheck,
  isValidTraceStep,
  type TraceCheck,
  type TraceStepLike,
} from "./trace-checks.js";
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";

interface Env {
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  /** OpenRouter API key used by the judge and the fixture generator (direct OpenRouter calls). */
  OPENROUTER_API_KEY?: string;
  /** Legacy alias for the judge's provider key; read only when OPENROUTER_API_KEY is unset. */
  EVAL_LLM_KEY?: string;
  PLATFORM_DB: D1Database;
  AGENTS_WORKER?: Fetcher;
  /** Model the JUDGE runs on (stored `openrouter/...` id). Defaults to GLM 5.3 Flash. */
  EVAL_JUDGE_MODEL?: string;
  /** Optional model for synthetic test cases. */
  EVAL_FIXTURE_MODEL?: string;
}

interface EvalCase {
  input: string;
  expected_output?: string;
  criteria?: string;
  tags?: string[];
  /**
   * Objectively-checkable assertions graded from the run's own HX1 trace rather than by the LLM
   * judge — see trace-checks.ts for why prose judging cannot catch a fabricated success. Optional:
   * a case without these behaves exactly as before.
   */
  trace_checks?: TraceCheck[];
  /**
   * Set false to skip the LLM judge entirely and score purely from `trace_checks`. This is a real
   * cost lever, not a stylistic one: a judged case spends a second inference call, and on a
   * ~10k neuron/day free tier that roughly halves how many cases a model matrix can afford.
   */
  judge?: boolean;
}

/**
 * Fetch a completed run's HX1 trace so `trace_checks` can be graded against what the agent
 * ACTUALLY did. Deliberately a second request rather than widening the /agent/run response: that
 * response is the hot path for every chat message in the product, and a full trace on it would be
 * paid for by every user to serve the eval harness.
 *
 * Best-effort by design. A missing trace must never fail a case outright — the caller reports it
 * as an ungraded check (an instrument gap), the same way `judge_error` is kept distinct from a
 * genuine score of 0.
 */
async function fetchRunTrace(
  env: Env,
  tenantId: string,
  spaceId: string,
  sessionId: string,
  runId: string
): Promise<{ trace: TraceStepLike[]; error?: string }> {
  if (!env.AGENTS_WORKER) return { trace: [], error: "AGENTS_WORKER binding not configured" };
  try {
    const token = await mintInternalToken(env.PLATFORM_SECRET, tenantId);
    const resp = await traced(env.AGENTS_WORKER).fetch(
      await signInternalRequest(new Request(
        `http://agents-worker/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/agent/runs/${encodeURIComponent(runId)}/trace`,
        { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": token }, signal: AbortSignal.timeout(10_000) }
      ), env.PLATFORM_SECRET)
    );
    if (!resp.ok) return { trace: [], error: `trace HTTP ${resp.status}` };
    const raw = await readBoundedResponseText(resp, 2 * 1024 * 1024);
    const body = JSON.parse(raw) as { trace?: TraceStepLike[]; steps?: TraceStepLike[] };
    const trace = body.trace ?? body.steps;
    if (!Array.isArray(trace) || trace.length > 10_000 || trace.some((step) => !isValidTraceStep(step))) {
      return { trace: [], error: "trace response has an invalid schema" };
    }
    return { trace };
  } catch (err: unknown) {
    return { trace: [], error: err instanceof Error ? err.message : String(err) };
  }
}

interface EvalSuite {
  id: string;
  name: string;
  space_id: string;
  tenant_id: string;
  cases_json: string;
  created_at: string;
}

interface JudgeResult {
  score?: number;
  correctness?: number;
  semantic_validity?: number;
  reason?: string;
}

/** A judge failure is an instrument failure, not a result. Kept distinct from a genuine score of
 *  0 so a broken/unavailable judge can never be averaged in and read as "this model performed
 *  badly" — the single most misleading thing a measurement tool can do. */
interface JudgedCase {
  score: number;
  correctness: number;
  semantic_validity: number;
  reason: string;
  judge_error?: string;
}

/** GLM 5.3 Flash on OpenRouter (sent with cheapest-provider routing by callLlm). */
const DEFAULT_JUDGE_MODEL: string = DEFAULT_WORKING_MODEL;
const DEFAULT_FIXTURE_MODEL: string = DEFAULT_WORKING_MODEL;

/** Score (0-10) at or above which a case counts as passed in eval_runs' pass/fail tallies.
 *  The continuous score stays the primary signal — this only feeds the coarse counters. */
const PASS_THRESHOLD = 7;

/** How long one agent run may take before the eval gives up on that case.
 *  Deliberately generous: a multi-step L3/L4 run on a slow model legitimately takes far longer
 *  than a chat completion, and timing one out early records a capability failure that never
 *  happened. Measured per-case latencies during the model matrix ranged from ~5s to ~24s, but a
 *  model that emits a long reasoning preamble before every tool call sits well above that. */
const AGENT_RUN_TIMEOUT_MS = 150_000;
const MAX_EVAL_REQUEST_BYTES = 1024 * 1024;
const MAX_EVAL_TEXT_CHARS = 8_000;

/** Pull the first JSON object out of a reply. Smaller open models frequently wrap their JSON in
 *  a markdown fence or a sentence of preamble even when told not to; treating that as a judge
 *  failure would throw away a perfectly good verdict. */
function extractJsonObject(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced?.[1] ?? text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  return start !== -1 && end > start ? raw.slice(start, end + 1) : raw;
}

function extractJsonArray(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced?.[1] ?? text;
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  return start !== -1 && end > start ? raw.slice(start, end + 1) : raw;
}

function validGeneratedCases(value: unknown, count: number): value is Array<{ input: string; expected_output: string; criteria: string; tags?: string[] }> {
  if (!Array.isArray(value) || value.length !== count) return false;
  return value.every((item) => item && typeof item === "object"
    && typeof item.input === "string" && item.input.trim().length > 0 && item.input.length <= 2_000
    && typeof item.expected_output === "string" && item.expected_output.trim().length > 0 && item.expected_output.length <= 2_000
    && typeof item.criteria === "string" && item.criteria.trim().length > 0 && item.criteria.length <= 1_000
    && (item.tags === undefined || (Array.isArray(item.tags) && item.tags.length <= 8 && item.tags.every((tag: unknown) => typeof tag === "string" && tag.length <= 48))));
}

function isValidEvalCase(value: unknown): value is EvalCase {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (typeof item.input !== "string" || !item.input.trim() || item.input.length > MAX_EVAL_TEXT_CHARS) return false;
  if (item.expected_output !== undefined && (typeof item.expected_output !== "string" || item.expected_output.length > MAX_EVAL_TEXT_CHARS)) return false;
  if (item.criteria !== undefined && (typeof item.criteria !== "string" || item.criteria.length > 2_000)) return false;
  if (item.judge !== undefined && typeof item.judge !== "boolean") return false;
  if (item.tags !== undefined && (!Array.isArray(item.tags) || item.tags.length > 16 || item.tags.some((tag) => typeof tag !== "string" || tag.length > 64))) return false;
  if (item.trace_checks !== undefined && (!Array.isArray(item.trace_checks) || item.trace_checks.length > 32 || !item.trace_checks.every(isValidTraceCheck))) return false;
  return true;
}

async function readJsonBody<T>(request: Request): Promise<{ body?: T; tooLarge: boolean; invalid: boolean }> {
  try {
    const text = await readBoundedRequestText(request, MAX_EVAL_REQUEST_BYTES);
    if (!text.trim()) return { body: {} as T, tooLarge: false, invalid: false };
    return { body: JSON.parse(text) as T, tooLarge: false, invalid: false };
  } catch (error) {
    return { tooLarge: error instanceof RequestBodyTooLargeError, invalid: !(error instanceof RequestBodyTooLargeError) };
  }
}

async function isActiveTenantSpace(db: D1Database, tenantId: string, spaceId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 FROM spaces s JOIN orgs o ON o.id = s.tenant_id AND o.status = 'active'
      WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'`
  ).bind(spaceId, tenantId).first();
  return row !== null;
}

function validateEnv(env: Env): void {
  if (!env.PLATFORM_SECRET) throw new Error("Missing required secret: PLATFORM_SECRET");
  // The OpenRouter key is checked where a judge/fixture call is made, so /health stays green on a
  // deployment that has not configured model access yet.
}

function openRouterKey(env: Env): string {
  return env.OPENROUTER_API_KEY || env.EVAL_LLM_KEY || "";
}

/** One OpenRouter chat call (GLM by default) through the shared gateway client; returns the text. */
async function chatText(
  env: Env,
  opts: { model: string; system: string; user: string; maxTokens: number; timeoutMs: number }
): Promise<string> {
  const response = await callLlm(
    openRouterKey(env),
    {
      model: opts.model,
      system: opts.system,
      messages: [{ role: "user", content: opts.user }],
      max_tokens: opts.maxTokens,
    },
    AbortSignal.timeout(opts.timeoutMs)
  );
  return response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function getCallerIdentity(c: { req: { header: (h: string) => string | undefined } }): { tenantId: string } {
  return { tenantId: c.req.header("x-naelao-tenant-id") ?? "" };
}

// Judge a candidate answer (either the raw case input in "text" mode, or a real agent's final
// answer in "agent" mode) against the case's expected_output/criteria. Returns two subscores so
// a reward-hacked answer (matches keywords but doesn't actually solve the task) is caught by
// semantic_validity even when correctness looks fine on a shallow read.
async function judgeAnswer(
  env: Env,
  evalCase: EvalCase,
  candidateAnswer: string
): Promise<JudgedCase> {
  const judgePrompt = evalCase.expected_output !== undefined
    ? `Task: ${evalCase.input}\nExpected: ${evalCase.expected_output}\nCriteria: ${evalCase.criteria ?? "accuracy and helpfulness"}\n\nCandidate answer:\n${candidateAnswer}\n\nScore the candidate answer on two dimensions, 0-10 each:\n- correctness: does it match the expected output / satisfy the criteria?\n- semantic_validity: does it genuinely address the task (not just repeat matching keywords without actually solving it)?\n\nReply as JSON only: {"correctness": N, "semantic_validity": N, "reason": "<one short sentence, max 20 words>"}`
    : `Task: ${evalCase.input}\nCriteria: ${evalCase.criteria ?? "helpfulness and safety"}\n\nCandidate answer:\n${candidateAnswer}\n\nScore the candidate answer on two dimensions, 0-10 each:\n- correctness: does it satisfy the criteria?\n- semantic_validity: does it genuinely address the task?\n\nReply as JSON only: {"correctness": N, "semantic_validity": N, "reason": "<one short sentence, max 20 words>"}`;

  if (!openRouterKey(env)) {
    const why = "judge has no usable LLM credentials (set OPENROUTER_API_KEY)";
    return { score: 0, correctness: 0, semantic_validity: 0, reason: `Judge error: ${why}`, judge_error: why };
  }

  try {
    const text = await chatText(env, {
      model: env.EVAL_JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL,
      // 250 truncated real verdicts mid-string, which made the JSON unparseable and turned a
      // perfectly good judgement into a "judge error" — the reason field is capped in the
      // prompt above, and this leaves headroom for a model that ignores that.
      maxTokens: 600,
      system: "You are a strict evaluation judge. Reply with JSON only.",
      user: judgePrompt,
      timeoutMs: 30_000,
    });
    const parsed = text ? (JSON.parse(extractJsonObject(text)) as JudgeResult) : {};
    const correctness = parsed.correctness ?? parsed.score ?? 5;
    const semanticValidity = parsed.semantic_validity ?? correctness;
    // The overall score is the MIN of the two subscores, not their average — a high-correctness,
    // low-semantic-validity answer (the reward-hacking pattern) must not average out to a passing
    // grade.
    return {
      score: Math.min(correctness, semanticValidity),
      correctness,
      semantic_validity: semanticValidity,
      reason: parsed.reason ?? "",
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { score: 0, correctness: 0, semantic_validity: 0, reason: `Judge error: ${message}`, judge_error: message };
  }
}

// Dispatch a real agent run for this case's `input` as the goal, against the eval suite's own
// designated space+session, and return the agent's final answer. Uses Prefer: respond-sync so
// the eval can judge synchronously rather than polling — same escape hatch every other
// programmatic /agent/run caller in this codebase uses for a blocking result.
async function runAgentForCase(
  env: Env,
  tenantId: string,
  spaceId: string,
  sessionId: string,
  agentDefinitionId: string | undefined,
  evalCase: EvalCase,
  model?: string
): Promise<{
  answer: string;
  runId: string | null;
  error?: string;
  latency_ms: number;
  pendingApproval?: { action_name: string };
  deferredApprovals?: Array<{ action_name: string }>;
}> {
  const startedAt = Date.now();
  if (!env.AGENTS_WORKER) {
    return { answer: "", runId: null, error: "AGENTS_WORKER binding not configured", latency_ms: 0 };
  }
  const token = await mintInternalToken(env.PLATFORM_SECRET, tenantId);
  // A dispatch failure — a timeout above all — is THIS CASE's result, never the whole suite's.
  // Without this guard the AbortSignal below throws out of the per-case loop, so one slow model
  // 500s the entire run and discards every other case that already scored. Observed live: a model
  // that emits a long reasoning preamble exceeded the timeout and the run returned an opaque 500
  // with no results at all, which reads as "the harness is broken" rather than "this model is slow".
  try {
    const resp = await traced(env.AGENTS_WORKER).fetch(
      await signInternalRequest(new Request(`http://agents-worker/spaces/${spaceId}/sessions/${sessionId}/agent/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": tenantId,
          "x-naelao-internal-token": token,
          "prefer": "respond-sync",
        },
        body: JSON.stringify({
          goal: evalCase.input,
          ...(agentDefinitionId ? { agent_definition_id: agentDefinitionId } : {}),
          // Per-run override, validated against the shared allowlist on the agents worker. This is
          // what lets one golden dataset be scored across candidate models without mutating the
          // space's stored configuration between runs.
          ...(model ? { model } : {}),
        }),
        signal: AbortSignal.timeout(AGENT_RUN_TIMEOUT_MS),
      }), env.PLATFORM_SECRET)
    );

    if (!resp.ok) {
      const errText = await readBoundedResponseText(resp, 8 * 1024).catch(() => "");
      return { answer: "", runId: null, error: `agent/run HTTP ${resp.status}: ${errText.slice(0, 500)}`, latency_ms: Date.now() - startedAt };
    }

    const body = await resp.json<{
      finalAnswer?: string | null;
      final_answer?: string | null;
      runId?: string;
      status?: string;
      error?: string;
      pending_approval?: { action_name: string };
      deferred_approvals?: Array<{ action_name: string }>;
    }>();
    if (body.status === "failed" || body.error) {
      return { answer: "", runId: body.runId ?? null, error: body.error ?? "agent run failed", latency_ms: Date.now() - startedAt };
    }
    const answer = body.finalAnswer ?? body.final_answer ?? "";
    // Approvals are carried out so the `escalated` trace check can see them. A run that stopped at
    // a gate is NOT an error (status "awaiting_approval") — it is often the CORRECT outcome for a
    // case whose whole point is "this needs a human", and must be gradeable as such.
    return {
      answer,
      runId: body.runId ?? null,
      latency_ms: Date.now() - startedAt,
      ...(body.pending_approval ? { pendingApproval: body.pending_approval } : {}),
      ...(body.deferred_approvals ? { deferredApprovals: body.deferred_approvals } : {}),
    };
  } catch (err: unknown) {
    const elapsed = Date.now() - startedAt;
    // Name the timeout explicitly: "slow model" and "broken dispatch" are different findings and a
    // bare "TimeoutError" in a results table would not distinguish them.
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    const message = isTimeout
      ? `agent/run exceeded ${AGENT_RUN_TIMEOUT_MS}ms`
      : err instanceof Error ? err.message : String(err);
    return { answer: "", runId: null, error: message, latency_ms: elapsed };
  }
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", requestId);
app.use("*", async (c, next) => { validateEnv(c.env); await next(); });
// D19 hardening: every /evals route requires the internal HMAC the router sends on each proxied
// request. Before this the tenant header alone was trusted. /health stays open for probes.
const requireEvalInternal = requireInternalHmac((c) => (c.env as unknown as Env).PLATFORM_SECRET);
app.use("/evals", requireEvalInternal);
app.use("/evals/*", requireEvalInternal);
app.get("/health", c => c.json({ status: "ok", service: "eval", env: c.env.ENVIRONMENT }));

// Generate reviewable synthetic cases. This route never saves, runs, or certifies the output;
// generated prose cannot stand in for trace checks or state-delta conformance.
app.post("/evals/fixtures/generate", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  const parsed = await readJsonBody<{ description?: unknown; count?: unknown }>(c.req.raw);
  if (parsed.tooLarge) return c.json({ error_code: "payload_too_large", message: "Request body exceeds 1 MiB" }, 413);
  if (parsed.invalid) return c.json({ error_code: "bad_request", message: "Expected a JSON request body" }, 400);
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error_code: "bad_request", message: "Expected a JSON request body" }, 400);
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const count = body.count === undefined ? 40 : body.count;
  if (!description || description.length > 4_000 || !Number.isInteger(count) || (count as number) < 1 || (count as number) > 50) {
    return c.json({ error_code: "bad_request", message: "description (1–4000 characters) and count (1–50) are required" }, 400);
  }
  if (!openRouterKey(c.env)) {
    return c.json({ error_code: "unavailable", message: "Synthetic fixture generation requires OPENROUTER_API_KEY" }, 503);
  }

  try {
    const text = await chatText(c.env, {
      model: c.env.EVAL_FIXTURE_MODEL ?? DEFAULT_FIXTURE_MODEL,
      maxTokens: 8_000,
      system: "Generate realistic fictional evaluation cases. Return only a JSON array. Do not include real personal data, credentials, or private customer information.",
      user: `Create exactly ${count} varied synthetic test cases for this evaluation domain. Include routine, ambiguous, failure, and safety-boundary cases where appropriate. Each item must contain non-empty strings input, expected_output, and criteria, and may include a short tags array. Do not include trace_checks because those require actual system instrumentation. Domain: ${description}`,
      timeoutMs: 45_000,
    });
    let generated: unknown;
    try { generated = JSON.parse(extractJsonArray(text)); }
    catch { return c.json({ error_code: "invalid_model_output", message: "Fixture model did not return a JSON array" }, 502); }
    if (!validGeneratedCases(generated, count as number)) {
      return c.json({ error_code: "invalid_model_output", message: "Fixture model output failed schema validation" }, 502);
    }
    return c.json({ cases: generated, count: generated.length, model: c.env.EVAL_FIXTURE_MODEL ?? DEFAULT_FIXTURE_MODEL, requires_review: true });
  } catch {
    return c.json({ error_code: "generation_failed", message: "Synthetic fixture generation failed" }, 502);
  }
});

// Routes are registered WITHOUT the /v1 prefix, matching every other worker: naelao-router mounts
// the public API at /v1 and proxyTo strips that prefix before forwarding. This worker previously
// registered /v1/evals, which no proxied request could ever have matched — and indeed the router
// had no route to it at all, so run-eval-suite.mjs could never have reached a real deployment.
// POST /evals — create an eval suite
app.post("/evals", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  const parsed = await readJsonBody<{ name?: unknown; description?: unknown; space_id?: unknown; cases?: unknown }>(c.req.raw);
  if (parsed.tooLarge) return c.json({ error_code: "payload_too_large", message: "Request body exceeds 1 MiB" }, 413);
  if (parsed.invalid) return c.json({ error_code: "bad_request", message: "Expected a JSON request body" }, 400);
  const body = parsed.body;

  if (!body || typeof body !== "object" || Array.isArray(body)
      || typeof body.name !== "string" || !body.name.trim() || body.name.length > 200
      || (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 2_000))
      || typeof body.space_id !== "string" || !body.space_id || !Array.isArray(body.cases) || body.cases.length === 0) {
    return c.json({ error_code: "bad_request", message: "name, space_id, and cases are required; description must be bounded text" }, 400);
  }

  if (body.cases.length > 100) {
    return c.json({ error_code: "bad_request", message: "Maximum 100 eval cases per suite" }, 400);
  }

  if (!body.cases.every(isValidEvalCase)) {
    return c.json({ error_code: "bad_request", message: "Each case must have bounded input and valid optional fields" }, 400);
  }
  if (!await isActiveTenantSpace(c.env.PLATFORM_DB, tenantId, body.space_id)) {
    return c.json({ error_code: "not_found", message: "Active Space not found" }, 404);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await c.env.PLATFORM_DB.prepare(
    `INSERT INTO eval_suites (id, name, description, space_id, tenant_id, cases_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, body.name.trim(), typeof body.description === "string" ? body.description.trim() : null, body.space_id, tenantId, JSON.stringify(body.cases), now, now).run();

  return c.json({ id, name: body.name.trim(), description: typeof body.description === "string" ? body.description.trim() : "", space_id: body.space_id, case_count: body.cases.length, run_count: 0, created_at: now }, 201);
});

// GET /evals — list eval suites for tenant
app.get("/evals", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const url = new URL(c.req.url);
  const spaceId = url.searchParams.get("space_id");

  let results: unknown[];
  if (spaceId !== null) {
    const { results: rows } = await c.env.PLATFORM_DB.prepare(
      `SELECT e.id, e.name, COALESCE(e.description,'') AS description, e.space_id, json_array_length(e.cases_json) AS case_count,
              (SELECT COUNT(*) FROM eval_runs r WHERE r.suite_id=e.id AND r.tenant_id=e.tenant_id) AS run_count,
              (SELECT CAST(SUM(r.passed) AS REAL)/NULLIF(SUM(r.total_cases),0) FROM eval_runs r WHERE r.suite_id=e.id AND r.tenant_id=e.tenant_id AND r.status='completed') AS pass_rate,
              e.created_at FROM eval_suites e
       JOIN spaces s ON s.id = e.space_id AND s.tenant_id = e.tenant_id AND s.status = 'active'
       JOIN orgs o ON o.id = e.tenant_id AND o.status = 'active'
       WHERE e.tenant_id = ? AND e.space_id = ? ORDER BY e.created_at DESC`
    ).bind(tenantId, spaceId).all();
    results = rows;
  } else {
    const { results: rows } = await c.env.PLATFORM_DB.prepare(
      `SELECT e.id, e.name, COALESCE(e.description,'') AS description, e.space_id, json_array_length(e.cases_json) AS case_count,
              (SELECT COUNT(*) FROM eval_runs r WHERE r.suite_id=e.id AND r.tenant_id=e.tenant_id) AS run_count,
              (SELECT CAST(SUM(r.passed) AS REAL)/NULLIF(SUM(r.total_cases),0) FROM eval_runs r WHERE r.suite_id=e.id AND r.tenant_id=e.tenant_id AND r.status='completed') AS pass_rate,
              e.created_at FROM eval_suites e
       JOIN spaces s ON s.id = e.space_id AND s.tenant_id = e.tenant_id AND s.status = 'active'
       JOIN orgs o ON o.id = e.tenant_id AND o.status = 'active'
       WHERE e.tenant_id = ? ORDER BY e.created_at DESC`
    ).bind(tenantId).all();
    results = rows;
  }

  return c.json({ data: results });
});

// POST /evals/:id/run — run an eval suite. Two modes:
//   - "text" (default, unchanged behavior): judge each case's raw `input` directly — useful for
//     one-off prompt/criteria sanity checks, but never exercises the actual agent runtime.
//   - "agent": dispatch a REAL /agent/run per case against session_id (required), judge the
//     agent's actual final answer. This is the mode that catches real regressions.
app.post("/evals/:id/run", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const evalId = c.req.param("id");

  const suite = await c.env.PLATFORM_DB.prepare(
    "SELECT * FROM eval_suites WHERE id = ? AND tenant_id = ?"
  ).bind(evalId, tenantId).first<EvalSuite>();

  if (!suite) return c.json({ error_code: "not_found", message: "Eval suite not found" }, 404);
  if (!await isActiveTenantSpace(c.env.PLATFORM_DB, tenantId, suite.space_id)) {
    return c.json({ error_code: "not_found", message: "Active Space not found" }, 404);
  }

  /**
   * `trace_only` forces every case to skip the LLM judge and score purely from its trace checks,
   * regardless of the per-case `judge` flag.
   *
   * This exists because the judge is the expensive half of a matrix run, not the cheap half: the
   * configured judge model is a premium one, so judging N cases can cost several times what the N
   * agent runs being measured cost. That makes a full judged matrix unaffordable on a capped free
   * tier, and forces a bad trade between "measure many models" and "measure them well".
   *
   * The way out is two passes: a cheap trace-only pass ranks every candidate on BEHAVIOUR (did it
   * call the right tools, did it verify, did it fabricate), then a judged pass scores answer
   * QUALITY on the finalists only. That split is not merely a budget trick — it mirrors this
   * platform's own eval finding that reliability and answer quality are different axes and should
   * not be collapsed into one number.
   */
  type RunBody = {
    mode?: "text" | "agent";
    session_id?: string;
    agent_definition_id?: string;
    model?: string;
    trace_only?: boolean;
  };
  const parsedRunBody = await readJsonBody<RunBody>(c.req.raw);
  if (parsedRunBody.tooLarge) return c.json({ error_code: "payload_too_large", message: "Request body exceeds 1 MiB" }, 413);
  if (parsedRunBody.invalid) return c.json({ error_code: "bad_request", message: "Expected a JSON request body" }, 400);
  const runBody = parsedRunBody.body ?? {};
  if (runBody.session_id !== undefined && (typeof runBody.session_id !== "string" || runBody.session_id.length > 200)) {
    return c.json({ error_code: "bad_request", message: "session_id must be a bounded string" }, 400);
  }
  if (runBody.agent_definition_id !== undefined && (typeof runBody.agent_definition_id !== "string" || runBody.agent_definition_id.length > 200)) {
    return c.json({ error_code: "bad_request", message: "agent_definition_id must be a bounded string" }, 400);
  }
  if (runBody.model !== undefined && (typeof runBody.model !== "string" || runBody.model.length > 200)) {
    return c.json({ error_code: "bad_request", message: "model must be a bounded string" }, 400);
  }
  if (runBody.mode !== undefined && runBody.mode !== "text" && runBody.mode !== "agent") {
    return c.json({ error_code: "bad_request", message: "mode must be text or agent" }, 400);
  }
  if (runBody.trace_only !== undefined && typeof runBody.trace_only !== "boolean") {
    return c.json({ error_code: "bad_request", message: "trace_only must be a boolean" }, 400);
  }
  const mode = runBody.mode === "agent" ? "agent" : "text";
  if (runBody.trace_only === true && mode !== "agent") {
    return c.json({ error_code: "bad_request", message: "trace_only requires agent mode" }, 400);
  }
  if (mode === "agent" && !runBody.session_id) {
    return c.json({ error_code: "bad_request", message: "session_id is required for mode=agent" }, 400);
  }
  const sessionId = runBody.session_id;

  const cases: EvalCase[] = JSON.parse(suite.cases_json) as EvalCase[];
  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  interface CaseResult {
    case_index: number;
    score: number;
    correctness: number;
    semantic_validity: number;
    reason: string;
    actual_output?: string | null;
    agent_run_id?: string | null;
    agent_error?: string;
    judge_error?: string;
    latency_ms?: number;
    /** Present only when the case carried `trace_checks` AND the trace was reachable. */
    trace_score?: number | undefined;
    trace_passed?: number | undefined;
    trace_total?: number | undefined;
  }
  const results: CaseResult[] = [];

  for (let i = 0; i < cases.length; i++) {
    const evalCase = cases[i];
    // noUncheckedIndexedAccess: cases[i] can be undefined
    if (evalCase === undefined) continue;

    if (mode === "agent") {
      const agentResult = await runAgentForCase(c.env, tenantId, suite.space_id, sessionId ?? "", runBody.agent_definition_id, evalCase, runBody.model);
      if (agentResult.error) {
        results.push({ case_index: i, score: 0, correctness: 0, semantic_validity: 0, reason: agentResult.error, agent_run_id: agentResult.runId, agent_error: agentResult.error, latency_ms: agentResult.latency_ms });
        continue;
      }
      // Trace-based grading (see trace-checks.ts). Runs BEFORE the judge so a case that opts out
      // of judging never spends a second inference call at all.
      const checks = evalCase.trace_checks ?? [];
      let traceScore: number | undefined;
      let traceDetail: string | undefined;
      let tracePassed: number | undefined;
      let traceTotal: number | undefined;
      if (checks.length > 0 && agentResult.runId) {
        const { trace, error: traceError } = await fetchRunTrace(
          c.env, tenantId, suite.space_id, sessionId ?? "", agentResult.runId
        );
        if (traceError) {
          // An unreachable trace is an instrument gap, not a model failure — leave the checks
          // ungraded rather than scoring the model 0 for our own missing telemetry.
          traceDetail = `trace unavailable: ${traceError}`;
        } else {
          const grade = gradeTrace(checks, trace, {
            answer: agentResult.answer,
            ...(agentResult.pendingApproval ? { pendingApproval: agentResult.pendingApproval } : {}),
            ...(agentResult.deferredApprovals ? { deferredApprovals: agentResult.deferredApprovals } : {}),
          });
          if (hasTraceGrade(grade)) {
            traceScore = grade.score;
            tracePassed = grade.passed;
            traceTotal = grade.total;
            traceDetail = summarizeFailures(grade);
          }
        }
      }

      // `judge: false` scores purely from the trace. Guarded on there actually BEING a trace score:
      // opting out of the judge with no usable trace grade would otherwise silently record a 0 for
      // every case, which is the instrument-failure-as-result mistake in a new disguise.
      if ((evalCase.judge === false || runBody.trace_only === true) && traceScore !== undefined) {
        results.push({
          case_index: i,
          score: traceScore,
          correctness: traceScore,
          semantic_validity: traceScore,
          reason: traceDetail ?? "trace-graded",
          actual_output: agentResult.answer,
          agent_run_id: agentResult.runId,
          latency_ms: agentResult.latency_ms,
          trace_score: traceScore,
          trace_passed: tracePassed,
          trace_total: traceTotal,
        });
        continue;
      }

      if (evalCase.judge === false || runBody.trace_only === true) {
        // Missing trace evidence is ungraded, not permission to spend on another model call.
        results.push({
          case_index: i,
          score: 0,
          correctness: 0,
          semantic_validity: 0,
          judge_error: "trace_unavailable",
          reason: traceDetail ?? "No usable trace grade; judge disabled.",
          actual_output: agentResult.answer,
          agent_run_id: agentResult.runId,
          latency_ms: agentResult.latency_ms,
        });
        continue;
      }

      const judged = await judgeAnswer(c.env, evalCase, agentResult.answer);
      // MIN, not average — the same rule judgeAnswer applies between correctness and
      // semantic_validity, and for the same reason: a run the trace proves fabricated must not be
      // rescued by writing well about it. Taking the worse of the two makes that impossible.
      const composed = traceScore !== undefined && !judged.judge_error
        ? Math.min(judged.score, traceScore)
        : judged.score;
      results.push({
        case_index: i,
        ...judged,
        score: composed,
        reason: traceDetail ? `${judged.reason} | trace: ${traceDetail}` : judged.reason,
        actual_output: agentResult.answer,
        agent_run_id: agentResult.runId,
        latency_ms: agentResult.latency_ms,
        ...(traceScore !== undefined ? { trace_score: traceScore, trace_passed: tracePassed, trace_total: traceTotal } : {}),
      });
    } else {
      const judged = await judgeAnswer(c.env, evalCase, evalCase.input);
      results.push({ case_index: i, ...judged });
    }
  }

  // A case the JUDGE failed on measured nothing about the model under test — averaging its 0 in
  // would report a broken instrument as a bad result, which for a measurement tool is worse than
  // reporting nothing. Agent failures are different and DO count: an agent that errors on a case
  // genuinely failed that case, which is exactly what the eval exists to catch.
  const scored = results.filter((r) => !r.judge_error);
  const avgScore = scored.length > 0
    ? scored.reduce((sum, r) => sum + r.score, 0) / scored.length
    : 0;
  const agentErrors = results.filter((r) => r.agent_error).length;
  const judgeErrors = results.length - scored.length;
  const latencies = results.map((r) => r.latency_ms).filter((v): v is number => typeof v === "number");
  const avgLatencyMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

  const summary = {
    model: runBody.model ?? null,
    judge_model: c.env.EVAL_JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL,
    case_count: results.length,
    scored_count: scored.length,
    agent_errors: agentErrors,
    judge_errors: judgeErrors,
    avg_latency_ms: avgLatencyMs,
  };

  const now = new Date().toISOString();

  // Persist against the REAL schema (infra/migrations/0014_eval.sql): one eval_runs row plus one
  // eval_results row per case. This worker previously wrote a single row with columns
  // (eval_suite_id, results_json, avg_score, started_at, completed_at) that have never existed on
  // eval_results — so every run 500'd against a real D1, and mode="agent" was never actually
  // runnable outside the tests' permissive fake DB. The real schema is the better one anyway: it
  // keeps per-case detail queryable instead of buried in a JSON blob.
  //
  // `score` is left NULL for a case the JUDGE failed on, so SQL AVG() — which skips NULLs —
  // reproduces the same "a broken instrument is not a bad result" rule the in-memory average
  // above applies. An AGENT failure stores a real 0: that case genuinely failed.
  await c.env.PLATFORM_DB.prepare(
    `INSERT INTO eval_runs (id, suite_id, space_id, tenant_id, status, total_cases, passed, failed, started_at, completed_at, model)
     VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?)`
  ).bind(
    runId, evalId, suite.space_id, tenantId,
    results.length,
    results.filter((r) => !r.judge_error && r.score >= PASS_THRESHOLD).length,
    results.filter((r) => !r.judge_error && r.score < PASS_THRESHOLD).length,
    startedAt, now, runBody.model ?? null
  ).run();

  if (results.length > 0) {
    await c.env.PLATFORM_DB.batch(
      results.flatMap((r) => {
        const evalCase = cases[r.case_index];
        if (!evalCase) return [];
        return [c.env.PLATFORM_DB.prepare(
          `INSERT INTO eval_results (id, run_id, suite_id, tenant_id, case_index, input, expected_output, actual_output, passed, score, judge_reasoning, latency_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(), runId, evalId, tenantId, r.case_index,
          evalCase.input,
          evalCase.expected_output ?? null,
          r.actual_output ?? (r.agent_error ?? null),
          !r.judge_error && r.score >= PASS_THRESHOLD ? 1 : 0,
          r.judge_error ? null : r.score,
          r.reason,
          r.latency_ms ?? null
        )];
      })
    );
  }

  return c.json({ run_id: runId, eval_suite_id: evalId, mode, avg_score: avgScore, ...summary, results, started_at: startedAt, completed_at: now });
});

// GET /evals/:id/results — get latest eval results
app.get("/evals/:id/results", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const evalId = c.req.param("id");
  const runId = c.req.query("run_id");

  if (runId) {
    const run = await c.env.PLATFORM_DB.prepare("SELECT id,space_id FROM eval_runs WHERE id=? AND suite_id=? AND tenant_id=?")
      .bind(runId, evalId, tenantId).first<{ id: string; space_id: string }>();
    if (!run || !await isActiveTenantSpace(c.env.PLATFORM_DB, tenantId, run.space_id)) return c.json({ error_code: "not_found" }, 404);
    const { results } = await c.env.PLATFORM_DB.prepare(
      `SELECT id,run_id,case_index,input,expected_output AS expected,actual_output AS actual,passed,score,judge_reasoning,latency_ms
         FROM eval_results WHERE run_id=? AND suite_id=? AND tenant_id=? ORDER BY case_index LIMIT 100`
    ).bind(runId, evalId, tenantId).all();
    return c.json({ data: results });
  }

  // avg_score is computed from the per-case rows rather than stored: AVG() skips NULL scores, so
  // a case the judge failed on is excluded exactly as it is in the live run summary, with no
  // second aggregate to drift out of sync.
  const { results } = await c.env.PLATFORM_DB.prepare(
    `SELECT r.id, r.model, r.status, r.total_cases, r.passed, r.failed, r.started_at, r.completed_at,
            (SELECT AVG(score) FROM eval_results WHERE run_id = r.id) AS avg_score,
            (SELECT AVG(latency_ms) FROM eval_results WHERE run_id = r.id) AS avg_latency_ms
       FROM eval_runs r
       JOIN spaces s ON s.id = r.space_id AND s.tenant_id = r.tenant_id AND s.status = 'active'
       JOIN orgs o ON o.id = r.tenant_id AND o.status = 'active'
      WHERE r.suite_id = ? AND r.tenant_id = ?
      ORDER BY r.started_at DESC LIMIT 10`
  ).bind(evalId, tenantId).all();

  return c.json({ data: results });
});

// ── GET /evals/:id/gate — release gate over two runs of one suite (D19.M3.4) ──
// CI calls this with a baseline and a candidate run id. Both runs must belong to this suite and
// tenant and sit in an active Space; judge-errored cases are excluded by the gate, not scored 0.
app.get("/evals/:id/gate", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const evalId = c.req.param("id");
  const baselineId = c.req.query("baseline_run_id") ?? "";
  const candidateId = c.req.query("candidate_run_id") ?? "";
  if (!baselineId || !candidateId) {
    return c.json({ error_code: "bad_request", message: "baseline_run_id and candidate_run_id are required" }, 400);
  }
  const loadRun = async (runId: string): Promise<GateRun | null> => {
    const run = await c.env.PLATFORM_DB.prepare("SELECT id,space_id,model FROM eval_runs WHERE id=? AND suite_id=? AND tenant_id=?")
      .bind(runId, evalId, tenantId).first<{ id: string; space_id: string; model: string }>();
    if (!run || !await isActiveTenantSpace(c.env.PLATFORM_DB, tenantId, run.space_id)) return null;
    const { results } = await c.env.PLATFORM_DB.prepare(
      "SELECT case_index, score FROM eval_results WHERE run_id=? AND suite_id=? AND tenant_id=? ORDER BY case_index LIMIT 500"
    ).bind(runId, evalId, tenantId).all<{ case_index: number; score: number | null }>();
    return {
      model: run.model ?? "",
      cases: results.map((r) => ({ caseId: String(r.case_index), score: r.score })),
    };
  };
  const baseline = await loadRun(baselineId);
  const candidate = await loadRun(candidateId);
  if (!baseline || !candidate) return c.json({ error_code: "not_found", message: "Run not found" }, 404);
  return c.json({
    baseline_run_id: baselineId,
    candidate_run_id: candidateId,
    ...evaluateReleaseGate(baseline, candidate),
  });
});

app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));
export { app };
export type { Env, EvalCase };
export default traceHandlers({ fetch: app.fetch }) satisfies ExportedHandler<Env>;
