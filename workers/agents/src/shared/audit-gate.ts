/**
 * NQA02 audit spend gate wiring for the agents worker.
 *
 * Audit mode is active only when `AUDIT_SPEND_ENABLED === "true"`. When active, every wired OpenRouter dispatch
 * calls `withAuditGate`, which reserves against the single global `AuditBudgetDO` BEFORE fetch and then settles
 * (from `usage.cost`), releases (4xx = authoritative non-billable) or marks unknown (5xx, stream, no receipt,
 * thrown fetch). A missing/invalid `AUDIT_SPEND_CONFIG` or an absent binding denies everything (deny-by-default).
 * When the flag is absent or not "true" the gate is a passthrough: `dispatch()` is called exactly as before.
 */
import { withPrivateHosts,
  usdToMicro, chatReserveMicroUsd, sttReserveMicroUsd, validPriceBounds, AUDIT_DEFAULT_MODEL, OPENROUTER_CHEAPEST_PROVIDER_ROUTING,
  type AuditCheckResult, type AuditDenyReason, type AuditHeadroom, type AuditPriceBounds, type AuditRecordedOutcome, type AuditSpendConfig,
  type ReserveRequest, type ReserveResult,
} from "@naelao/billing-core";
import { traced } from "@naelao/tracing";

export interface AuditGateEnv {
  AUDIT_SPEND_ENABLED?: string;
  AUDIT_SPEND_CONFIG?: string;
  AUDIT_BUDGET?: DurableObjectNamespace;
}
/**
 * `kind` selects the charge type: `stt:<model>` (per audio second), `tts:*` (unsupported, denied), anything else is a chat
 * request whose JSON `body` is routing-locked and sized from the configured price bounds.
 * `reserveMicroUsd` is only honoured for kinds with no verified dimension (none today); bounds always win otherwise.
 */
export interface AuditGateRequest {
  runId: string; kind: string; payloadHash: string;
  /** Serialized JSON request body (chat kinds, optionally STT). The gate validates the model and rewrites `provider`. */
  body?: string;
  /** Caller-declared model; must match the body model when both are present. */
  model?: string;
  /** Output allowance when the body carries no `max_tokens`. */
  maxOutputTokens?: number;
  /** Clip length for `stt:` kinds (rounded up when sized). */
  sttSeconds?: number;
  /** Stable (step, attempt) identity. A queue redelivery of the same attempt replays instead of re-dispatching; a deliberate retry passes attempt+1. */
  idempotency?: { stepId: string; attempt: number };
}
/** `lockedBody` is the routing-locked body the gate admitted; dispatch must send it instead of the original. */
export type AuditDispatch = (lockedBody?: string) => Promise<Response>;
/** Injected into code that has no env (reasoner, voice factory). Undefined when audit mode is off. */
export type AuditDispatchGate = (req: AuditGateRequest, dispatch: AuditDispatch) => Promise<Response>;

export const AUDIT_BUDGET_NAME = "audit-budget";

export const auditModeEnabled = (env: AuditGateEnv | undefined | null): boolean => env?.AUDIT_SPEND_ENABLED === "true";

/** Strict parse; any problem returns undefined, which the budget treats as unconfigured (deny all). */
export function parseAuditSpendConfig(raw: unknown): AuditSpendConfig | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const v = JSON.parse(raw) as AuditSpendConfig;
    const scope = (s: unknown) => !!s && typeof s === "object";
    if (!v || !scope(v.run) || !scope(v.day) || !scope(v.campaign)) return undefined;
    return v;
  } catch { return undefined; }
}

export async function auditPayloadHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const denied = (reason: AuditDenyReason | string): Response =>
  new Response(JSON.stringify({ error: { code: "audit_budget_denied", reason, message: `audit spend gate denied dispatch: ${reason}` } }), {
    status: 402, headers: { "content-type": "application/json", "x-audit-gate": "denied" },
  });

async function call<T>(env: AuditGateEnv, op: string, body: unknown): Promise<T> {
  const ns = env.AUDIT_BUDGET;
  if (!ns) throw new Error("audit_budget_unbound");
  const stub = ns.get(ns.idFromName(AUDIT_BUDGET_NAME));
  const res = await traced(stub).fetch(new Request(`http://audit-budget/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  if (!res.ok) throw new Error(`audit_budget_${res.status}`);
  return await res.json() as T;
}

/** Normalise a Naelao/OpenRouter model id to the OpenRouter slug. */
const slug = (m: string) => m.replace(/^openrouter\//, "");

type Admission = { ok: true; body?: string; reserveMicroUsd: number } | { ok: false; reason: string };

/** Routing lock + conservative sizing from configured price bounds. Pure; never dispatches. */
export function admitRequest(config: AuditSpendConfig, req: AuditGateRequest): Admission {
  const bounds = config.priceBounds;
  if (!validPriceBounds(bounds)) return { ok: false, reason: "price_bounds_missing" };
  const whitelist = new Set([AUDIT_DEFAULT_MODEL, ...(Array.isArray(config.allowedModels) ? config.allowedModels.filter((m): m is string => typeof m === "string").map(slug) : [])]);
  if (req.kind.startsWith("tts:")) return { ok: false, reason: "unsupported_charge_type" };
  if (req.kind.startsWith("stt:")) {
    const model = slug(req.model ?? req.kind.slice(4));
    // STT models are never the forced chat default: they must be explicitly whitelisted by the run config.
    if (!config.allowedModels?.map(slug).includes(model)) return { ok: false, reason: "model_override_denied" };
    if (bounds.sttUsdPerSecond === undefined) return { ok: false, reason: "price_bounds_missing" };
    const reserve = sttReserveMicroUsd(req.sttSeconds ?? NaN, bounds.sttUsdPerSecond);
    if (!Number.isSafeInteger(reserve) || reserve <= 0) return { ok: false, reason: "invalid_request" };
    return { ok: true, reserveMicroUsd: reserve };
  }
  if (typeof req.body !== "string" || !req.body) return { ok: false, reason: "invalid_request" };
  let parsed: Record<string, unknown>;
  try { const v = JSON.parse(req.body); if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("shape"); parsed = v as Record<string, unknown>; }
  catch { return { ok: false, reason: "invalid_request" }; }
  if (typeof parsed.model !== "string" || !whitelist.has(slug(parsed.model))) return { ok: false, reason: "model_override_denied" };
  if (req.model !== undefined && slug(req.model) !== slug(parsed.model)) return { ok: false, reason: "model_override_denied" };
  if (parsed.models !== undefined) return { ok: false, reason: "fallback_models_denied" };
  const locked = {
    ...parsed,
    provider: { ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, allow_fallbacks: false,
      max_price: { prompt: bounds.inputUsdPerMTok, completion: bounds.outputUsdPerMTok } },
  };
  const lockedBody = JSON.stringify(withPrivateHosts(locked));
  const maxOut = typeof parsed.max_tokens === "number" ? parsed.max_tokens : typeof parsed.max_completion_tokens === "number" ? parsed.max_completion_tokens : req.maxOutputTokens;
  if (typeof maxOut !== "number" || !Number.isFinite(maxOut) || maxOut <= 0) return { ok: false, reason: "invalid_request" };
  const reserve = chatReserveMicroUsd({ serializedRequestBytes: new TextEncoder().encode(lockedBody).byteLength, maxOutputTokens: maxOut,
    inputUsdPerMTokMax: bounds.inputUsdPerMTok, outputUsdPerMTokMax: bounds.outputUsdPerMTok });
  if (!Number.isSafeInteger(reserve) || reserve <= 0) return { ok: false, reason: "invalid_request" };
  return { ok: true, body: lockedBody, reserveMicroUsd: Math.max(1, reserve) };
}

/** Pre-step budget check (no reservation). Passthrough ok when audit mode is off; unconfigured/unbound audit mode is stopped. */
export async function auditBudgetCheck(env: AuditGateEnv | undefined | null, runId: string): Promise<AuditCheckResult> {
  if (!auditModeEnabled(env)) return { ok: true };
  const e = env as AuditGateEnv;
  if (!parseAuditSpendConfig(e.AUDIT_SPEND_CONFIG) || !e.AUDIT_BUDGET) return { ok: false, reason: "budget_unconfigured", scope: "global" };
  try { return await call<AuditCheckResult>(e, "check", { runId }); } catch { return { ok: false, reason: "authority_unavailable", scope: "global" }; }
}
/** spent/held/limit per scope for reports; undefined when audit mode is off or unavailable. */
export async function auditHeadroom(env: AuditGateEnv | undefined | null, runId: string): Promise<AuditHeadroom | undefined> {
  if (!auditModeEnabled(env) || !env?.AUDIT_BUDGET) return undefined;
  try { return await call<AuditHeadroom | null>(env, "headroom", { runId }) ?? undefined; } catch { return undefined; }
}

const MAX_RECORDED_OUTCOME_BYTES = 64 * 1024;

const microFromUsage = (usage: unknown): number | undefined => {
  const cost = (usage as { cost?: unknown } | undefined)?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? usdToMicro(cost) : undefined;
};

/** JSON responses: settle from `usage.cost`. Returns the receipt and the body text (for replay) when small enough. */
async function jsonReceipt(response: Response): Promise<{ micro: number | undefined; text?: string }> {
  const type = response.headers.get("content-type") ?? "";
  if (!/json/i.test(type)) return { micro: undefined }; // audio: no receipt in hand, stays reserved
  try {
    const text = await response.clone().text();
    const micro = microFromUsage((JSON.parse(text) as { usage?: unknown })?.usage);
    return { micro, ...(new TextEncoder().encode(text).byteLength <= MAX_RECORDED_OUTCOME_BYTES ? { text } : {}) };
  } catch { return { micro: undefined }; }
}

/**
 * Observe an SSE body without altering a byte: the chunk is enqueued before it is inspected. The final `usage` chunk
 * (OpenRouter emits `usage.cost` there) settles the reservation; none seen, or a dropped stream, leaves it unknown.
 */
export function observeUsageStream(response: Response, finish: (micro: number | undefined) => Promise<void>): Response {
  if (!response.body) return response;
  const decoder = new TextDecoder();
  let buffer = "", micro: number | undefined, done = false;
  const settleOnce = async (value: number | undefined) => { if (done) return; done = true; await finish(value); };
  const scanLine = (line: string) => {
    const m = /^data:\s?(.*)$/.exec(line.replace(/\r$/, ""));
    if (!m || !m[1] || m[1] === "[DONE]") return;
    try { const v = microFromUsage((JSON.parse(m[1]) as { usage?: unknown }).usage); if (v !== undefined) micro = v; } catch { /* partial or non-JSON event */ }
  };
  const transformer: Transformer<Uint8Array, Uint8Array> & { cancel?: (reason?: unknown) => Promise<void> } = {
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) { scanLine(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1); }
    },
    async flush() { buffer += decoder.decode(); if (buffer) scanLine(buffer); await settleOnce(micro); },
    async cancel() { await settleOnce(undefined); },
  };
  const ts = new TransformStream<Uint8Array, Uint8Array>(transformer);
  return new Response(response.body.pipeThrough(ts), { status: response.status, statusText: response.statusText, headers: response.headers });
}

export async function withAuditGate(env: AuditGateEnv | undefined | null, req: AuditGateRequest, dispatch: AuditDispatch): Promise<Response> {
  if (!auditModeEnabled(env)) return dispatch();
  const e = env as AuditGateEnv;
  const config = parseAuditSpendConfig(e.AUDIT_SPEND_CONFIG);
  if (!config || !e.AUDIT_BUDGET) return denied("budget_unconfigured");
  // Routing lock and reserve sizing happen before any reservation: a denied admission never touches the ledger or the provider.
  const admitted = admitRequest(config, req);
  if (!admitted.ok) return denied(admitted.reason);
  // Stable key per (run, step, attempt) lets a redelivery replay; otherwise a fresh key per attempt so every deliberate retry reserves again.
  const key = req.idempotency ? `${req.runId}:${req.idempotency.stepId}:${req.idempotency.attempt}` : `${req.runId}:${req.kind}:${crypto.randomUUID()}`;
  // The reservation identity must describe the exact bytes sent to the provider. In chat mode
  // admission rewrites routing and price bounds, so the caller's pre-lock hash is not authoritative.
  const payloadHash = admitted.body === undefined ? req.payloadHash : await auditPayloadHash(admitted.body);
  const reserveReq: ReserveRequest = { runId: req.runId, idempotencyKey: key, payloadHash, maxMicroUsd: admitted.reserveMicroUsd, kind: req.kind };
  let reserved: ReserveResult;
  try { reserved = await call<ReserveResult>(e, "reserve", reserveReq); } catch { return denied("authority_unavailable"); }
  if (!reserved.ok) return denied(reserved.reason);
  if (reserved.replay) {
    // Never dispatch the same attempt twice: replay the recorded outcome, or deny when none was recorded (in flight, stream, audio).
    let outcome: AuditRecordedOutcome | undefined;
    try { outcome = (await call<{ outcome?: AuditRecordedOutcome }>(e, "outcome", { key })).outcome; } catch { return denied("authority_unavailable"); }
    if (!outcome) return denied("replay_without_outcome");
    return new Response(outcome.body, { status: outcome.status, headers: { "content-type": outcome.contentType, "x-audit-gate": "replay" } });
  }
  const id = reserved.reservationId;
  const quiet = (op: string, body: unknown) => call(e, op, body).catch(() => undefined);
  let response: Response;
  try { response = await dispatch(admitted.body); }
  catch (error) { await quiet("mark-unknown", { id }); throw error; }
  if (response.status >= 400 && response.status < 500) { await quiet("release", { id, reason: `status_${response.status}` }); return response; }
  if (!response.ok) { await quiet("mark-unknown", { id }); return response; }
  if (/text\/event-stream/i.test(response.headers.get("content-type") ?? "")) {
    return observeUsageStream(response, async (micro) => { await (micro === undefined ? quiet("mark-unknown", { id }) : quiet("settle", { id, micro })); });
  }
  const { micro, text } = await jsonReceipt(response);
  if (micro === undefined) await quiet("mark-unknown", { id });
  else {
    await quiet("settle", { id, micro });
    if (req.idempotency && text !== undefined) await quiet("record-outcome", { key, status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body: text });
  }
  return response;
}

/** Gate function for dependency injection; undefined when audit mode is off so call sites stay byte-identical. */
export function auditGateFor(env: AuditGateEnv | undefined | null): AuditDispatchGate | undefined {
  return auditModeEnabled(env) ? (req, dispatch) => withAuditGate(env, req, dispatch) : undefined;
}
