/**
 * Audit-campaign OpenRouter spend gate (NQA02; spec §9 + v1 §5).
 *
 * Pure, storage-agnostic budget authority. All money is integer micro-USD. Every billable dispatch must
 * call `reserve()` before fetch and exactly one of `settle` / `release` / `markUnknown` afterwards (or use
 * `guardedDispatch`). Unconfigured => deny everything (default budget is ZERO). Lowest remaining cap wins.
 * State mutations run inside `AuditSpendStore.transact`, which MUST serialize (one DO / one D1 transaction).
 * Applies only to audit/test budget scopes; production user traffic does not go through this gate.
 */

export interface AuditScopeCap { maxMicroUsd: number; maxRequests: number }
export interface AuditSpendConfig { run: AuditScopeCap; day: AuditScopeCap; campaign: AuditScopeCap; maxConcurrent: number }

/** Pilot ceilings from the spec; NOT a default. An operator must pass this (or other values) explicitly. */
export const AUDIT_PILOT_SPEND_CONFIG: AuditSpendConfig = {
  run: { maxMicroUsd: 100_000, maxRequests: 20 },
  day: { maxMicroUsd: 1_000_000, maxRequests: 200 },
  campaign: { maxMicroUsd: 5_000_000, maxRequests: 1_000 },
  maxConcurrent: 2,
};

export type AuditDenyReason =
  | "budget_unconfigured" | "global_stop" | "invalid_request" | "run_cost_cap" | "run_request_cap" | "day_cost_cap"
  | "day_request_cap" | "campaign_cost_cap" | "campaign_request_cap" | "concurrency_cap" | "idempotency_conflict"
  | "unknown_dispatch_no_retry" | "authority_unavailable";

export type ReservationStatus = "held" | "unknown" | "settled" | "released";
export interface AuditReservation {
  id: string; runId: string; day: string; reservedMicroUsd: number; status: ReservationStatus;
  payloadHash: string; settledMicroUsd?: number; kind?: string; releaseReason?: string;
}
export interface AuditSpendState {
  reservations: Record<string, AuditReservation>;
  attempts: { campaign: number; day: Record<string, number>; run: Record<string, number> };
  idempotency: Record<string, string>; // idempotency key -> reservation id
  stopped: { reason: string; at: number } | null;
}
export const emptyAuditSpendState = (): AuditSpendState => ({
  reservations: {}, attempts: { campaign: 0, day: {}, run: {} }, idempotency: {}, stopped: null,
});

export interface AuditSpendStore { transact<T>(fn: (state: AuditSpendState) => T): Promise<T> }

/** In-memory adapter: serializes transactions through a promise chain. Real deployments use a DO/D1 adapter. */
export class InMemoryAuditSpendStore implements AuditSpendStore {
  private state = emptyAuditSpendState();
  private tail: Promise<unknown> = Promise.resolve();
  transact<T>(fn: (state: AuditSpendState) => T): Promise<T> {
    const run = this.tail.then(() => fn(this.state));
    this.tail = run.catch(() => undefined);
    return run;
  }
  snapshot(): AuditSpendState { return structuredClone(this.state); }
}

export interface ReserveRequest {
  runId: string; idempotencyKey: string; payloadHash: string; maxMicroUsd: number; kind?: string;
}
export type ReserveResult =
  | { ok: true; reservationId: string; replay: boolean }
  | { ok: false; reason: AuditDenyReason };

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const validCap = (c: AuditScopeCap | undefined) => !!c && isInt(c.maxMicroUsd) && isInt(c.maxRequests);
/** A config is usable only when every scope is valid and non-zero; zero budget => inference disabled. */
export function auditConfigEnabled(c: AuditSpendConfig | undefined | null): c is AuditSpendConfig {
  return !!c && validCap(c.run) && validCap(c.day) && validCap(c.campaign) && isInt(c.maxConcurrent)
    && c.maxConcurrent > 0 && c.run.maxMicroUsd > 0 && c.day.maxMicroUsd > 0 && c.campaign.maxMicroUsd > 0
    && c.run.maxRequests > 0 && c.day.maxRequests > 0 && c.campaign.maxRequests > 0;
}

/** Ceil USD to micro-USD so reservations are never under-counted. */
export const usdToMicro = (usd: number): number => Math.ceil(usd * 1_000_000 - 1e-9);
/** STT: clip seconds (rounded up) x max per-second price, plus any fixed charge. */
export function sttReserveMicroUsd(durationSeconds: number, maxUsdPerSecond: number, fixedMicroUsd = 0): number {
  if (!(durationSeconds >= 0) || !(maxUsdPerSecond >= 0) || !Number.isFinite(durationSeconds + maxUsdPerSecond)) return NaN;
  return usdToMicro(Math.ceil(durationSeconds) * maxUsdPerSecond) + fixedMicroUsd;
}
/** Chat: conservative bound from serialized request bytes (1 token per byte) + output allowance. */
export function chatReserveMicroUsd(a: { serializedRequestBytes: number; maxOutputTokens: number; inputUsdPerMTokMax: number; outputUsdPerMTokMax: number; fixedMicroUsd?: number }): number {
  const v = (a.serializedRequestBytes * a.inputUsdPerMTokMax + a.maxOutputTokens * a.outputUsdPerMTokMax); // micro-USD
  return Number.isFinite(v) && v >= 0 ? Math.ceil(v - 1e-9) + (a.fixedMicroUsd ?? 0) : NaN;
}

export class AuditSpendGate {
  constructor(private store: AuditSpendStore, private config: AuditSpendConfig | undefined | null, private now: () => number = Date.now) {}

  async reserve(req: ReserveRequest): Promise<ReserveResult> {
    const cfg = this.config;
    if (!auditConfigEnabled(cfg)) return { ok: false, reason: "budget_unconfigured" };
    if (!req.runId || !req.idempotencyKey || !isInt(req.maxMicroUsd) || req.maxMicroUsd <= 0) return { ok: false, reason: "invalid_request" };
    const day = utcDay(this.now());
    try {
      return await this.store.transact((s): ReserveResult => {
        if (s.stopped) return { ok: false, reason: "global_stop" };
        const prior = s.idempotency[req.idempotencyKey];
        if (prior) {
          const r = s.reservations[prior]!;
          if (r.runId !== req.runId || r.payloadHash !== req.payloadHash) return { ok: false, reason: "idempotency_conflict" };
          if (r.status === "unknown") return { ok: false, reason: "unknown_dispatch_no_retry" };
          if (r.status === "held" || r.status === "settled") return { ok: true, reservationId: r.id, replay: true };
          // released: fall through to re-admit as a fresh attempt
        }
        let cMicro = 0, dMicro = 0, rMicro = 0, active = 0;
        for (const r of Object.values(s.reservations)) {
          if (r.status === "released") continue;
          const cost = r.status === "settled" ? (r.settledMicroUsd ?? r.reservedMicroUsd) : r.reservedMicroUsd;
          cMicro += cost;
          // outstanding unknown holds carry across UTC windows
          if (r.day === day || r.status === "unknown") dMicro += cost;
          if (r.runId === req.runId) rMicro += cost;
          if (r.status === "held") active++;
        }
        const att = s.attempts;
        const deny = (reason: AuditDenyReason): ReserveResult => ({ ok: false, reason });
        if (active >= cfg.maxConcurrent) return deny("concurrency_cap");
        if ((att.run[req.runId] ?? 0) >= cfg.run.maxRequests) return deny("run_request_cap");
        if ((att.day[day] ?? 0) >= cfg.day.maxRequests) return deny("day_request_cap");
        if (att.campaign >= cfg.campaign.maxRequests) return deny("campaign_request_cap");
        if (rMicro + req.maxMicroUsd > cfg.run.maxMicroUsd) return deny("run_cost_cap");
        if (dMicro + req.maxMicroUsd > cfg.day.maxMicroUsd) return deny("day_cost_cap");
        if (cMicro + req.maxMicroUsd > cfg.campaign.maxMicroUsd) return deny("campaign_cost_cap");
        const id = `res_${Object.keys(s.reservations).length + 1}_${req.idempotencyKey}`;
        s.reservations[id] = { id, runId: req.runId, day, reservedMicroUsd: req.maxMicroUsd, status: "held", payloadHash: req.payloadHash, ...(req.kind ? { kind: req.kind } : {}) };
        s.idempotency[req.idempotencyKey] = id;
        att.campaign++; att.day[day] = (att.day[day] ?? 0) + 1; att.run[req.runId] = (att.run[req.runId] ?? 0) + 1;
        return { ok: true, reservationId: id, replay: false };
      });
    } catch { return { ok: false, reason: "authority_unavailable" }; }
  }

  /** Settle from provider usage. Idempotent. Actual > reserved latches a global stop (cost above bound). */
  settle(reservationId: string, actualMicroUsd: number): Promise<{ ok: boolean; overspend: boolean }> {
    return this.store.transact((s) => {
      const r = s.reservations[reservationId];
      if (!r || !isInt(actualMicroUsd)) return { ok: false, overspend: false };
      if (r.status === "settled") return { ok: true, overspend: (r.settledMicroUsd ?? 0) > r.reservedMicroUsd };
      if (r.status === "released") return { ok: false, overspend: false };
      r.status = "settled"; r.settledMicroUsd = actualMicroUsd;
      const overspend = actualMicroUsd > r.reservedMicroUsd;
      if (overspend && !s.stopped) s.stopped = { reason: `overspend:${r.id}`, at: this.now() };
      return { ok: true, overspend };
    });
  }
  /** Only for confirmed non-dispatch or authoritative nonbillable outcomes. */
  release(reservationId: string, reason: string): Promise<boolean> {
    return this.store.transact((s) => {
      const r = s.reservations[reservationId];
      if (!r || (r.status !== "held" && r.status !== "unknown")) return false;
      r.status = "released"; r.releaseReason = reason; return true;
    });
  }
  /** Timeout / dropped stream / missing receipt: stays fully reserved until reconciled via settle/release. */
  markUnknown(reservationId: string): Promise<boolean> {
    return this.store.transact((s) => {
      const r = s.reservations[reservationId];
      if (!r || r.status !== "held") return false;
      r.status = "unknown"; return true;
    });
  }
  latchStop(reason: string): Promise<void> {
    return this.store.transact((s) => { if (!s.stopped) s.stopped = { reason, at: this.now() }; });
  }
}

export interface GuardedDispatchOptions<R> {
  request: ReserveRequest;
  /** The only place provider fetch may happen. */
  dispatch: () => Promise<R>;
  /** Return actual micro-USD from the response, or undefined if no receipt (stays unknown). */
  actualMicroUsd: (response: R) => number | undefined;
  /** Optional classification of an authoritative nonbillable response (e.g. 4xx validation, 429). */
  nonBillable?: (response: R) => boolean;
}
export type GuardedResult<R> = { ok: true; response: R; settledMicroUsd: number } | { ok: false; reason: AuditDenyReason | "dispatch_unknown" | "no_receipt" };

/** One barrier: reserve -> dispatch -> settle/release/unknown. Never dispatches when reserve denies. */
export async function guardedDispatch<R>(gate: AuditSpendGate, o: GuardedDispatchOptions<R>): Promise<GuardedResult<R>> {
  const r = await gate.reserve(o.request);
  if (!r.ok) return r;
  if (r.replay) return { ok: false, reason: "idempotency_conflict" }; // never dispatch the same key twice
  let response: R;
  try { response = await o.dispatch(); } catch { await gate.markUnknown(r.reservationId); return { ok: false, reason: "dispatch_unknown" }; }
  if (o.nonBillable?.(response)) { await gate.release(r.reservationId, "nonbillable"); return { ok: true, response, settledMicroUsd: 0 }; }
  const actual = o.actualMicroUsd(response);
  if (actual === undefined || !isInt(actual)) { await gate.markUnknown(r.reservationId); return { ok: false, reason: "no_receipt" }; }
  await gate.settle(r.reservationId, actual);
  return { ok: true, response, settledMicroUsd: actual };
}
