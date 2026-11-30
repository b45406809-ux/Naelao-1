/**
 * NQA02 audit spend gate wiring for the agents worker.
 *
 * Audit mode is active only when `AUDIT_SPEND_ENABLED === "true"`. When active, every wired OpenRouter dispatch
 * calls `withAuditGate`, which reserves against the single global `AuditBudgetDO` BEFORE fetch and then settles
 * (from `usage.cost`), releases (4xx = authoritative non-billable) or marks unknown (5xx, stream, no receipt,
 * thrown fetch). A missing/invalid `AUDIT_SPEND_CONFIG` or an absent binding denies everything (deny-by-default).
 * When the flag is absent or not "true" the gate is a passthrough: `dispatch()` is called exactly as before.
 */
import {
  usdToMicro, type AuditDenyReason, type AuditSpendConfig, type ReserveRequest, type ReserveResult,
} from "@naelao/billing-core";

export interface AuditGateEnv {
  AUDIT_SPEND_ENABLED?: string;
  AUDIT_SPEND_CONFIG?: string;
  AUDIT_BUDGET?: DurableObjectNamespace;
}
export interface AuditGateRequest { runId: string; kind: string; reserveMicroUsd: number; payloadHash: string }
/** Injected into code that has no env (reasoner, voice factory). Undefined when audit mode is off. */
export type AuditDispatchGate = (req: AuditGateRequest, dispatch: () => Promise<Response>) => Promise<Response>;

export const AUDIT_BUDGET_NAME = "audit-budget";
/** Unverified conservative USD per million token ceilings used only to size reservations (substep 3 verifies). */
export const AUDIT_CHAT_PRICE_CEILING = { inputUsdPerMTokMax: 1, outputUsdPerMTokMax: 4 } as const;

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
  const res = await stub.fetch(new Request(`http://audit-budget/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  if (!res.ok) throw new Error(`audit_budget_${res.status}`);
  return await res.json() as T;
}

/** Reserve a conservative bound for a chat request from its serialized body. */
export function chatReserveForBody(serializedBody: string, maxOutputTokens: number): number {
  const bytes = new TextEncoder().encode(serializedBody).byteLength;
  const v = bytes * AUDIT_CHAT_PRICE_CEILING.inputUsdPerMTokMax + maxOutputTokens * AUDIT_CHAT_PRICE_CEILING.outputUsdPerMTokMax;
  return Number.isFinite(v) && v >= 0 ? Math.max(1, Math.ceil(v - 1e-9)) : NaN;
}

async function actualMicro(response: Response): Promise<number | undefined> {
  const type = response.headers.get("content-type") ?? "";
  if (!/json/i.test(type)) return undefined; // stream/audio: no receipt in hand, stays reserved
  try {
    const body = await response.clone().json() as { usage?: { cost?: unknown } };
    const cost = body?.usage?.cost;
    return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? usdToMicro(cost) : undefined;
  } catch { return undefined; }
}

export async function withAuditGate(env: AuditGateEnv | undefined | null, req: AuditGateRequest, dispatch: () => Promise<Response>): Promise<Response> {
  if (!auditModeEnabled(env)) return dispatch();
  const e = env as AuditGateEnv;
  if (!parseAuditSpendConfig(e.AUDIT_SPEND_CONFIG) || !e.AUDIT_BUDGET) return denied("budget_unconfigured");
  if (!Number.isSafeInteger(req.reserveMicroUsd) || req.reserveMicroUsd <= 0) return denied("invalid_request");
  // A fresh key per attempt: every deliberate retry reserves again. Redelivery dedupe is substep 3.
  const reserveReq: ReserveRequest = { runId: req.runId, idempotencyKey: `${req.runId}:${req.kind}:${crypto.randomUUID()}`, payloadHash: req.payloadHash, maxMicroUsd: req.reserveMicroUsd, kind: req.kind };
  let reserved: ReserveResult;
  try { reserved = await call<ReserveResult>(e, "reserve", reserveReq); } catch { return denied("authority_unavailable"); }
  if (!reserved.ok) return denied(reserved.reason);
  const id = reserved.reservationId;
  const quiet = (op: string, body: unknown) => call(e, op, body).catch(() => undefined);
  let response: Response;
  try { response = await dispatch(); }
  catch (error) { await quiet("mark-unknown", { id }); throw error; }
  if (response.status >= 400 && response.status < 500) { await quiet("release", { id, reason: `status_${response.status}` }); return response; }
  if (!response.ok) { await quiet("mark-unknown", { id }); return response; }
  const micro = await actualMicro(response);
  if (micro === undefined) await quiet("mark-unknown", { id });
  else await quiet("settle", { id, micro });
  return response;
}

/** Gate function for dependency injection; undefined when audit mode is off so call sites stay byte-identical. */
export function auditGateFor(env: AuditGateEnv | undefined | null): AuditDispatchGate | undefined {
  return auditModeEnabled(env) ? (req, dispatch) => withAuditGate(env, req, dispatch) : undefined;
}
