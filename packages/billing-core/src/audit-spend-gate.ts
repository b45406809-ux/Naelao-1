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
/** Verified provider price ceilings. Chat: USD per million tokens (also OpenRouter `max_price` units). STT: USD per audio second. */
export interface AuditPriceBounds { inputUsdPerMTok: number; outputUsdPerMTok: number; sttUsdPerSecond?: number }
export interface AuditSpendConfig {
  run: AuditScopeCap; day: AuditScopeCap; campaign: AuditScopeCap; maxConcurrent: number;
  /** Required before any OpenRouter dispatch is admitted (missing/invalid => deny). */
  priceBounds?: AuditPriceBounds;
  /** Models other than the forced default that this run explicitly whitelists (e.g. an STT model). */
  allowedModels?: string[];
}
export const AUDIT_DEFAULT_MODEL = "z-ai/glm-5.3-flash";
/** A price bounds object is usable only when every present field is a finite non-negative number and chat bounds exist. */
export function validPriceBounds(b: unknown): b is AuditPriceBounds {
  if (!b || typeof b !== "object") return false;
  const v = b as Record<string, unknown>;
  const ok = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return ok(v.inputUsdPerMTok) && ok(v.outputUsdPerMTok) && (v.sttUsdPerSecond === undefined || ok(v.sttUsdPerSecond));
}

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
  /** Threshold events already emitted, per scope key (`run:<id>` | `day:<date>` | `campaign` | `global`). */
  thresholds?: Record<string, string[]>;
  /** Recorded replayable outcome per idempotency key (small non-stream JSON responses only). */
  outcomes?: Record<string, AuditRecordedOutcome>;
}
export interface AuditRecordedOutcome { status: number; contentType: string; body: string }
export type AuditThresholdLabel = "50" | "80" | "stop";
export interface AuditThresholdEvent {
  event: "audit_budget_threshold"; scope: string; threshold: AuditThresholdLabel;
  spentMicroUsd: number; heldMicroUsd: number; limitMicroUsd: number;
}
export interface AuditScopeHeadroom { spentMicroUsd: number; heldMicroUsd: number; limitMicroUsd: number; requests: number; maxRequests: number }
export interface AuditHeadroom { run: AuditScopeHeadroom; day: AuditScopeHeadroom; campaign: AuditScopeHeadroom; stopped: AuditSpendState["stopped"] }
export type AuditCheckResult = { ok: true } | { ok: false; reason: AuditDenyReason; scope: "global" | "run" | "day" | "campaign" };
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

interface Usage { spent: number; held: number }
/** Cost per scope: settled = actual, held/unknown = full reservation (unknown holds carry across UTC windows). */
function scopeUsage(s: AuditSpendState, runId: string, day: string): { run: Usage; day: Usage; campaign: Usage; active: number } {
  const run = { spent: 0, held: 0 }, d = { spent: 0, held: 0 }, c = { spent: 0, held: 0 };
  let active = 0;
  for (const r of Object.values(s.reservations)) {
    if (r.status === "released") continue;
    const settled = r.status === "settled";
    const cost = settled ? (r.settledMicroUsd ?? r.reservedMicroUsd) : r.reservedMicroUsd;
    const add = (u: Usage) => { if (settled) u.spent += cost; else u.held += cost; };
    add(c);
    if (r.day === day || r.status === "unknown") add(d);
    if (r.runId === runId) add(run);
    if (r.status === "held") active++;
  }
  return { run, day: d, campaign: c, active };
}

export class AuditSpendGate {
  /** `onEvent` runs after the transaction commits (never inside it); it must not throw into callers. */
  constructor(private store: AuditSpendStore, private config: AuditSpendConfig | undefined | null, private now: () => number = Date.now,
    private onEvent?: (e: AuditThresholdEvent) => void) {}

  private fire(events: AuditThresholdEvent[]) { for (const e of events) { try { this.onEvent?.(e); } catch { /* observability only */ } } }

  /** Mark and collect threshold crossings (50%, 80%, stop) once per scope. Runs inside a transaction. */
  private scan(s: AuditSpendState, runId: string, day: string): AuditThresholdEvent[] {
    const cfg = this.config;
    if (!auditConfigEnabled(cfg)) return [];
    const u = scopeUsage(s, runId, day);
    const out: AuditThresholdEvent[] = [];
    const seen = (s.thresholds ??= {});
    const mark = (scope: string, label: AuditThresholdLabel, spent: number, held: number, limit: number) => {
      const list = (seen[scope] ??= []);
      if (list.includes(label)) return;
      list.push(label);
      out.push({ event: "audit_budget_threshold", scope, threshold: label, spentMicroUsd: spent, heldMicroUsd: held, limitMicroUsd: limit });
    };
    const scopes: Array<[string, Usage, number]> = [[`run:${runId}`, u.run, cfg.run.maxMicroUsd], [`day:${day}`, u.day, cfg.day.maxMicroUsd], ["campaign", u.campaign, cfg.campaign.maxMicroUsd]];
    for (const [scope, use, limit] of scopes) {
      const used = use.spent + use.held;
      if (used * 2 >= limit) mark(scope, "50", use.spent, use.held, limit);
      if (used * 10 >= limit * 8) mark(scope, "80", use.spent, use.held, limit);
      if (used >= limit) mark(scope, "stop", use.spent, use.held, limit);
    }
    if (s.stopped) mark("global", "stop", u.campaign.spent, u.campaign.held, cfg.campaign.maxMicroUsd);
    return out;
  }

  /** Cheap, reservation-free pre-step check: is the run (or a shared scope) already stopped? */
  async check(runId: string): Promise<AuditCheckResult> {
    const cfg = this.config;
    if (!auditConfigEnabled(cfg)) return { ok: false, reason: "budget_unconfigured", scope: "global" };
    if (!runId) return { ok: false, reason: "invalid_request", scope: "run" };
    const day = utcDay(this.now());
    try {
      return await this.store.transact((s): AuditCheckResult => {
        if (s.stopped) return { ok: false, reason: "global_stop", scope: "global" };
        const u = scopeUsage(s, runId, day);
        const att = s.attempts;
        if (u.campaign.spent + u.campaign.held >= cfg.campaign.maxMicroUsd) return { ok: false, reason: "campaign_cost_cap", scope: "campaign" };
        if (att.campaign >= cfg.campaign.maxRequests) return { ok: false, reason: "campaign_request_cap", scope: "campaign" };
        if (u.day.spent + u.day.held >= cfg.day.maxMicroUsd) return { ok: false, reason: "day_cost_cap", scope: "day" };
        if ((att.day[day] ?? 0) >= cfg.day.maxRequests) return { ok: false, reason: "day_request_cap", scope: "day" };
        if (u.run.spent + u.run.held >= cfg.run.maxMicroUsd) return { ok: false, reason: "run_cost_cap", scope: "run" };
        if ((att.run[runId] ?? 0) >= cfg.run.maxRequests) return { ok: false, reason: "run_request_cap", scope: "run" };
        return { ok: true };
      });
    } catch { return { ok: false, reason: "authority_unavailable", scope: "global" }; }
  }

  /** spent/held/limit per scope for UI, CLI and CI reports. */
  async headroom(runId: string): Promise<AuditHeadroom | undefined> {
    const cfg = this.config;
    if (!auditConfigEnabled(cfg)) return undefined;
    const day = utcDay(this.now());
    return this.store.transact((s) => {
      const u = scopeUsage(s, runId, day);
      const h = (use: Usage, cap: AuditScopeCap, requests: number): AuditScopeHeadroom => ({ spentMicroUsd: use.spent, heldMicroUsd: use.held, limitMicroUsd: cap.maxMicroUsd, requests, maxRequests: cap.maxRequests });
      return { run: h(u.run, cfg.run, s.attempts.run[runId] ?? 0), day: h(u.day, cfg.day, s.attempts.day[day] ?? 0), campaign: h(u.campaign, cfg.campaign, s.attempts.campaign), stopped: s.stopped };
    });
  }

  /** Remember a small replayable outcome for an idempotency key (so a redelivery replays instead of re-dispatching). */
  recordOutcome(idempotencyKey: string, outcome: AuditRecordedOutcome): Promise<boolean> {
    return this.store.transact((s) => {
      if (!s.idempotency[idempotencyKey]) return false;
      (s.outcomes ??= {})[idempotencyKey] = outcome; return true;
    });
  }
  getOutcome(idempotencyKey: string): Promise<AuditRecordedOutcome | undefined> {
    return this.store.transact((s) => s.outcomes?.[idempotencyKey]);
  }

  async reserve(req: ReserveRequest): Promise<ReserveResult> {
    const cfg = this.config;
    if (!auditConfigEnabled(cfg)) return { ok: false, reason: "budget_unconfigured" };
    if (!req.runId || !req.idempotencyKey || !isInt(req.maxMicroUsd) || req.maxMicroUsd <= 0) return { ok: false, reason: "invalid_request" };
    const day = utcDay(this.now());
    const events: AuditThresholdEvent[] = [];
    try {
      const result = await this.store.transact((s): ReserveResult => {
        if (s.stopped) return { ok: false, reason: "global_stop" };
        const prior = s.idempotency[req.idempotencyKey];
        if (prior) {
          const r = s.reservations[prior]!;
          if (r.runId !== req.runId || r.payloadHash !== req.payloadHash) return { ok: false, reason: "idempotency_conflict" };
          if (r.status === "unknown") return { ok: false, reason: "unknown_dispatch_no_retry" };
          if (r.status === "held" || r.status === "settled") return { ok: true, reservationId: r.id, replay: true };
          // released: fall through to re-admit as a fresh attempt
        }
        const u = scopeUsage(s, req.runId, day);
        const cMicro = u.campaign.spent + u.campaign.held, dMicro = u.day.spent + u.day.held, rMicro = u.run.spent + u.run.held, active = u.active;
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
        events.push(...this.scan(s, req.runId, day));
        return { ok: true, reservationId: id, replay: false };
      });
      this.fire(events);
      return result;
    } catch { return { ok: false, reason: "authority_unavailable" }; }
  }

  /** Settle from provider usage. Idempotent. Actual > reserved latches a global stop (cost above bound). */
  async settle(reservationId: string, actualMicroUsd: number): Promise<{ ok: boolean; overspend: boolean }> {
    const events: AuditThresholdEvent[] = [];
    const out = await this.store.transact((s) => {
      const r = s.reservations[reservationId];
      if (!r || !isInt(actualMicroUsd)) return { ok: false, overspend: false };
      if (r.status === "settled") return { ok: true, overspend: (r.settledMicroUsd ?? 0) > r.reservedMicroUsd };
      if (r.status === "released") return { ok: false, overspend: false };
      r.status = "settled"; r.settledMicroUsd = actualMicroUsd;
      const overspend = actualMicroUsd > r.reservedMicroUsd;
      if (overspend && !s.stopped) s.stopped = { reason: `overspend:${r.id}`, at: this.now() };
      events.push(...this.scan(s, r.runId, r.day));
      return { ok: true, overspend };
    });
    this.fire(events);
    return out;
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
  async latchStop(reason: string): Promise<void> {
    const events: AuditThresholdEvent[] = [];
    await this.store.transact((s) => { if (!s.stopped) s.stopped = { reason, at: this.now() }; events.push(...this.scan(s, "global", utcDay(this.now()))); });
    this.fire(events);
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
