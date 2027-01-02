import { describe, expect, it } from "vitest";
import { channelAnswerBilling, chargeMicrosFromCredits, channelConnectorCallUsageEvent, meaningSearchUsageEvent, planLlmReservationSettlement, projectLlmUsageEvent, serviceProjectLlmUsageEvent } from "./project-llm-usage";

describe("projectLlmUsageEvent", () => {
  it("uses canonical micros for known plan prices and leaves unknown prices uncharged", () => {
    expect(planLlmReservationSettlement({ tokenCredits: 8, chargeMicros: 23_001, priceMissing: false }))
      .toEqual({ charge_micros: 23_001 });
    expect(planLlmReservationSettlement({ tokenCredits: 7, chargeMicros: 70_000, priceMissing: false }))
      .toEqual({ charge_micros: 70_000 });
    expect(planLlmReservationSettlement({ tokenCredits: 0, priceMissing: true }))
      .toEqual({ price_missing: true });
    expect(planLlmReservationSettlement({ tokenCredits: 8, priceMissing: false })).toEqual({ charge_micros: 80_000 });
  });

  it("builds the service branch payload with only canonical micros and the stable run key", () => {
    const event = serviceProjectLlmUsageEvent({ spaceId: "s", projectId: "p", runId: "service-run",
      modelId: "openrouter/example/model", tokens: 10, tokenCredits: 4, chargeMicros: 11_500,
      providerCostMicros: 10_000, priceMissing: false, rateCardVersion: "openrouter-usage-cost" });
    expect(event).toEqual({ event_type: "project_llm_tokens", quantity: 10, unit: "tokens", schema_version: 2,
      idempotency_key: "run:service-run:project-llm", space_id: "s", project_id: "p", run_id: "service-run",
      provider: "openrouter", model_id: "openrouter/example/model", charge_micros: 11_500,
      provider_cost_micros: 10_000, rate_card_version: "openrouter-usage-cost", payer_kind: "platform", decision: "allowed" });
    expect(event).not.toHaveProperty("cost_credits");
  });

  it("keeps legacy fallback and unpriced service semantics", () => {
    const input = { spaceId: "s", projectId: "p", runId: "service-run", modelId: "openrouter/example/model",
      tokens: 10, tokenCredits: 4, rateCardVersion: "v", priceMissing: false };
    expect(serviceProjectLlmUsageEvent(input)).toHaveProperty("charge_micros", 40_000);
    expect(serviceProjectLlmUsageEvent({ ...input, priceMissing: true })).not.toHaveProperty("cost_credits");
  });

  it("attributes planner inference to its project, model, rate card, and subscription quota", () => {
    expect(projectLlmUsageEvent({
      spaceId: "space-1", projectId: "project-1", runId: "run-1",
      modelId: "openai/gpt-4.1-mini", tokens: 137, inputTokens: 100, outputTokens: 37, cachedInputTokens: 60, chargeMicros: 30_000,
      rateCardVersion: "catalog-2026-10-18", payer: "platform",
    })).toEqual({
      event_type: "project_llm_tokens", quantity: 137, unit: "tokens", schema_version: 2,
      idempotency_key: "run:run-1:project-llm", space_id: "space-1", project_id: "project-1",
      run_id: "run-1", provider: "openai", model_id: "openai/gpt-4.1-mini", charge_micros: 30_000,
      input_tokens: 100, output_tokens: 37, cached_input_tokens: 60,
      rate_card_version: "catalog-2026-10-18", payer_kind: "platform", decision: "allowed",
    });
  });

  it("preserves provider identity for first-party model families", () => {
    expect(projectLlmUsageEvent({
      spaceId: "s", projectId: "p", runId: "r", modelId: "openrouter/z-ai/glm-5.3-flash", tokens: 1,
      chargeMicros: 0, rateCardVersion: "core-model-rates-v1", payer: "unknown",
    }).provider).toBe("openrouter");
  });

  it("stores a canonical charge and optional provider receipt when supplied", () => {
    const event = projectLlmUsageEvent({
      spaceId: "s", projectId: "p", runId: "r2", modelId: "openrouter/example/model", tokens: 10,
      chargeMicros: 11_500, providerCostMicros: 10_000,
      rateCardVersion: "openrouter-usage-cost", payer: "platform",
    });
    expect(event).toEqual({
      event_type: "project_llm_tokens", quantity: 10, unit: "tokens", schema_version: 2,
      idempotency_key: "run:r2:project-llm", space_id: "s", project_id: "p", run_id: "r2",
      provider: "openrouter", model_id: "openrouter/example/model", charge_micros: 11_500,
      provider_cost_micros: 10_000, rate_card_version: "openrouter-usage-cost",
      payer_kind: "platform", decision: "allowed",
    });
    expect(event).not.toHaveProperty("cost_credits");
  });

  it("records an external channel delivery attempt without inventing a provider price", () => {
    expect(channelConnectorCallUsageEvent({
      spaceId: "s", projectId: "p", installationId: "i", runId: "r", connectorProvider: "whatsapp",
      subjectHash: "a".repeat(64), succeeded: false,
    })).toMatchObject({
      event_type: "connector_calls", quantity: 1, unit: "invocations", schema_version: 2,
      idempotency_key: "channel-delivery:i:r", project_id: "p", installation_id: "i", run_id: "r",
      connector_provider: "whatsapp", subject_hash: "a".repeat(64), payer_kind: "unknown", decision: "failed",
    });
  });
});

describe("charge_micros from credits (D10.M1.1)", () => {
  it("never writes an unsafe or negative integer charge", () => {
    expect(chargeMicrosFromCredits(Number.MAX_SAFE_INTEGER)).toBeUndefined();
    expect(chargeMicrosFromCredits(-1)).toBeUndefined();
    expect(chargeMicrosFromCredits(Number.NaN)).toBeUndefined();
    expect(planLlmReservationSettlement({ tokenCredits: Number.MAX_SAFE_INTEGER, priceMissing: false })).not.toHaveProperty("charge_micros");
  });
  it("keeps a safe charge exact", () => {
    expect(chargeMicrosFromCredits(8)).toBe(80_000);
  });
});

describe("meaningSearchUsageEvent", () => {
  it("counts toward the asker's plan at cost plus the margin", () => {
    const event = meaningSearchUsageEvent({ tokens: 50_000, usd: 0.0005, tenantId: "t", spaceId: "s", projectId: "p", userId: "u" });
    expect(event).toMatchObject({ event_type: "llm_tokens", quantity: 50_000, unit: "tokens", schema_version: 2, payer_kind: "plan_quota",
      payer_id: "t", originator_user_id: "u", provider_cost_micros: 500, charge_micros: 650, decision: "charged" });
    expect(meaningSearchUsageEvent({ tokens: 1, usd: 0, tenantId: "t", spaceId: "s" }).idempotency_key).not.toBe(event.idempotency_key);
  });
});

describe("channelAnswerBilling", () => {
  it("takes no credits for a reply the Space's own key paid for", () => {
    expect(channelAnswerBilling(true, 7)).toEqual({ credits: 0, event_type: "llm_tokens_byok", charge_micros: 0, payer_kind: "unknown", decision: "not_billable" });
    expect(channelAnswerBilling(false, 7)).toEqual({ credits: 7, event_type: "project_llm_tokens", charge_micros: 70_000, payer_kind: "platform", decision: "allowed" });
  });
});
