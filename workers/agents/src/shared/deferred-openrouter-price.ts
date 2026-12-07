export const OPENROUTER_PRICE_DEADLINE_MS = 24 * 60 * 60_000;
export const OPENROUTER_PRICE_MAX_LOOKUP_ATTEMPTS = 12;

export interface DeferredOpenRouterPriceJob {
  version: 1;
  status: "awaiting_settlement" | "awaiting_ledger" | "pending" | "retry" | "fallback_due" | "estimated" | "review" | "settled";
  tenantId: string;
  runId: string;
  reservationId: string;
  model: string;
  generationIds: string[];
  inputTokens: number;
  outputTokens: number;
  actualTokens?: number;
  rateCardVersion?: string;
  spaceId?: string;
  projectId?: string;
  projectSpendReserved?: boolean;
  serviceIdentityId?: string;
  serviceAuthorizationRevision?: string;
  maxChargeMicros: number;
  fallbackInputUsdPerToken?: number;
  fallbackOutputUsdPerToken?: number;
  createdAt: number;
  deadlineAt: number;
  attempts: number;
  nextAttemptAt: number;
  failure?: string;
  providerCostUsd?: number;
  settledChargeMicros?: number;
}

export function createDeferredOpenRouterPriceJob(input: Omit<DeferredOpenRouterPriceJob,
  "version" | "status" | "createdAt" | "deadlineAt" | "attempts" | "nextAttemptAt">, now = Date.now()): DeferredOpenRouterPriceJob {
  if (!input.tenantId || !input.runId || !input.reservationId || !input.model.startsWith("openrouter/") ||
      input.generationIds.length === 0 || input.generationIds.some((id) => !/^gen-[A-Za-z0-9-]{1,124}$/.test(id)) ||
      !Number.isSafeInteger(input.inputTokens) || input.inputTokens < 0 ||
      !Number.isSafeInteger(input.outputTokens) || input.outputTokens < 0 ||
      !Number.isSafeInteger(input.maxChargeMicros) || input.maxChargeMicros < 1) {
    throw new Error("deferred_openrouter_price_job_invalid");
  }
  return { ...input, generationIds: [...new Set(input.generationIds)], version: 1, status: "pending", createdAt: now,
    deadlineAt: now + OPENROUTER_PRICE_DEADLINE_MS, attempts: 0, nextAttemptAt: now + 30_000 };
}

export function retryDeferredOpenRouterPriceJob(job: DeferredOpenRouterPriceJob, now: number, reason: string, retryAfterMs: number): DeferredOpenRouterPriceJob {
  if (job.status === "settled" || job.status === "estimated" || job.status === "fallback_due" || job.status === "review") return job;
  const attempts = job.attempts + 1;
  if (attempts >= OPENROUTER_PRICE_MAX_LOOKUP_ATTEMPTS) {
    return { ...job, status: "review", attempts, nextAttemptAt: 0, failure: reason };
  }
  if (now >= job.deadlineAt) return { ...job, status: "fallback_due", attempts, nextAttemptAt: 0, failure: reason };
  return { ...job, status: "retry", attempts, nextAttemptAt: Math.min(job.deadlineAt, now + Math.max(1_000, Math.min(60 * 60_000, retryAfterMs))), failure: reason };
}

export function markDeferredOpenRouterPriceJobSettled(job: DeferredOpenRouterPriceJob, providerCostUsd: number, chargeMicros: number): DeferredOpenRouterPriceJob {
  if (job.status === "settled") return job;
  if (!Number.isFinite(providerCostUsd) || providerCostUsd < 0 || !Number.isSafeInteger(chargeMicros) || chargeMicros < 0 || chargeMicros > job.maxChargeMicros) {
    return { ...job, status: "review", nextAttemptAt: 0, failure: "verified_charge_outside_reserved_maximum" };
  }
  const { failure: _failure, ...settled } = job;
  return { ...settled, status: "settled", providerCostUsd, settledChargeMicros: chargeMicros, nextAttemptAt: 0 };
}
