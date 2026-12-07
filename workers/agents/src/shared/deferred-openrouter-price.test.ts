import { describe, expect, it } from "vitest";
import { createDeferredOpenRouterPriceJob, markDeferredOpenRouterPriceJobSettled, OPENROUTER_PRICE_DEADLINE_MS, retryDeferredOpenRouterPriceJob } from "./deferred-openrouter-price.js";

const input = { tenantId: "tenant-1", runId: "run-1", reservationId: "run-1:1", model: "openrouter/vendor/model",
  generationIds: ["gen-one-123", "gen-two-456", "gen-one-123"], inputTokens: 100, outputTokens: 40, maxChargeMicros: 25_000 };

describe("deferred OpenRouter pricing job state", () => {
  it("deduplicates generations and schedules a bounded retry inside the 24-hour window", () => {
    const job = createDeferredOpenRouterPriceJob(input, 10_000);
    expect(job).toMatchObject({ status: "pending", generationIds: ["gen-one-123", "gen-two-456"], deadlineAt: 10_000 + OPENROUTER_PRICE_DEADLINE_MS, attempts: 0 });
    expect(retryDeferredOpenRouterPriceJob(job, 20_000, "generation_not_ready", 2_000)).toMatchObject({ status: "retry", attempts: 1, nextAttemptAt: 22_000 });
  });

  it("moves to an explicit fallback checkpoint at the deadline without claiming a price", () => {
    const job = createDeferredOpenRouterPriceJob(input, 10_000);
    expect(retryDeferredOpenRouterPriceJob(job, job.deadlineAt, "generation_not_ready", 2_000)).toMatchObject({ status: "fallback_due", nextAttemptAt: 0 });
  });

  it("keeps exhausted or over-cap receipts in review and makes settlement idempotent", () => {
    let job = createDeferredOpenRouterPriceJob(input, 10_000);
    for (let i = 0; i < 12; i++) job = retryDeferredOpenRouterPriceJob(job, 20_000 + i, "generation_lookup_failed", 2_000);
    expect(job).toMatchObject({ status: "review", attempts: 12 });
    const pending = createDeferredOpenRouterPriceJob(input, 10_000);
    expect(markDeferredOpenRouterPriceJobSettled(pending, 0.001, 10_000)).toMatchObject({ status: "settled", settledChargeMicros: 10_000 });
    expect(markDeferredOpenRouterPriceJobSettled(pending, 1, 25_001)).toMatchObject({ status: "review", failure: "verified_charge_outside_reserved_maximum" });
  });

  it("rejects malformed or unbounded jobs", () => {
    expect(() => createDeferredOpenRouterPriceJob({ ...input, generationIds: [] })).toThrow("deferred_openrouter_price_job_invalid");
    expect(() => createDeferredOpenRouterPriceJob({ ...input, maxChargeMicros: Number.MAX_SAFE_INTEGER + 1 })).toThrow("deferred_openrouter_price_job_invalid");
  });
});
