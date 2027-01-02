import { chargeMicrosFromProviderCost, providerCostMicrosFromUsd } from "@naelao/billing-core";

export type ProjectLlmPayer = "platform" | "unknown";

function llmUsageEvent(eventType: "project_llm_tokens" | "llm_tokens", input: {
  spaceId: string;
  projectId?: string;
  runId: string;
  modelId: string;
  tokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  chargeMicros?: number;
  providerCostMicros?: number;
  rateCardVersion: string;
  payer: ProjectLlmPayer;
}): Record<string, unknown> {
  const provider = input.modelId.startsWith("claude-") ? "anthropic"
      : input.modelId.startsWith("gemini") ? "google"
        : input.modelId.includes("/") ? input.modelId.split("/")[0] ?? "unknown" : "unknown";
  return {
    event_type: eventType, quantity: input.tokens, unit: "tokens", schema_version: 2,
    idempotency_key: `run:${input.runId}:project-llm`,
    space_id: input.spaceId, ...(input.projectId ? { project_id: input.projectId } : {}), run_id: input.runId,
    provider, model_id: input.modelId,
    ...(input.chargeMicros !== undefined ? { charge_micros: input.chargeMicros,
      ...(input.providerCostMicros !== undefined ? { provider_cost_micros: input.providerCostMicros } : {}) } : {}),
    ...(input.inputTokens !== undefined ? { input_tokens: input.inputTokens } : {}),
    ...(input.outputTokens !== undefined ? { output_tokens: input.outputTokens } : {}),
    ...(input.cachedInputTokens ? { cached_input_tokens: input.cachedInputTokens } : {}),
    rate_card_version: input.rateCardVersion, payer_kind: input.payer, decision: "allowed",
  };
}

/** D10.M1.1: a credit-derived micro-USD charge is written only when it is a safe non-negative integer. */
export function chargeMicrosFromCredits(tokenCredits: number): number | undefined {
  const micros = tokenCredits * 10_000;
  return Number.isSafeInteger(micros) && micros >= 0 ? micros : undefined;
}

export function projectLlmUsageEvent(input: {
  spaceId: string; projectId: string; runId: string; modelId: string; tokens: number;
  inputTokens?: number; outputTokens?: number; cachedInputTokens?: number;
  chargeMicros?: number; providerCostMicros?: number; rateCardVersion: string; payer: ProjectLlmPayer;
}): Record<string, unknown> {
  return llmUsageEvent("project_llm_tokens", input);
}

/** Build the service/automation ledger event without sending a parallel legacy price. */
export function serviceProjectLlmUsageEvent(input: {
  spaceId: string; projectId: string; runId: string; modelId: string; tokens: number;
  inputTokens?: number; outputTokens?: number; cachedInputTokens?: number;
  tokenCredits: number; chargeMicros?: number; providerCostMicros?: number;
  priceMissing: boolean; rateCardVersion: string;
}): Record<string, unknown> {
  return projectLlmUsageEvent({
    spaceId: input.spaceId, projectId: input.projectId, runId: input.runId, modelId: input.modelId,
    tokens: input.tokens,
    ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}),
    ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}),
    ...(input.cachedInputTokens !== undefined ? { cachedInputTokens: input.cachedInputTokens } : {}),
    ...(input.chargeMicros !== undefined ? { chargeMicros: input.chargeMicros,
      ...(input.providerCostMicros !== undefined ? { providerCostMicros: input.providerCostMicros } : {}) }
      
      : (() => { const micros = chargeMicrosFromCredits(input.tokenCredits); return !input.priceMissing && micros !== undefined ? { chargeMicros: micros } : {}; })()),
    rateCardVersion: input.rateCardVersion, payer: "platform",
  });
}

export function planLlmReservationSettlement(input: {
  tokenCredits: number; chargeMicros?: number; priceMissing: boolean;
}): { cost_credits?: number; charge_micros?: number; price_missing?: true } {
  return {
    ...(input.chargeMicros !== undefined ? { charge_micros: input.chargeMicros }
      
      : (() => { const micros = chargeMicrosFromCredits(input.tokenCredits); return !input.priceMissing && micros !== undefined ? { charge_micros: micros } : {}; })()),
    ...(input.priceMissing ? { price_missing: true as const } : {}),
  };
}


export function channelConnectorCallUsageEvent(input: {
  spaceId: string;
  projectId: string;
  installationId: string;
  runId: string;
  connectorProvider: string;
  subjectHash: string;
  succeeded: boolean;
}): Record<string, unknown> {
  return {
    event_type: "connector_calls", quantity: 1, unit: "invocations", schema_version: 2,
    idempotency_key: `channel-delivery:${input.installationId}:${input.runId}`,
    space_id: input.spaceId, project_id: input.projectId, installation_id: input.installationId,
    run_id: input.runId, connector_provider: input.connectorProvider, subject_hash: input.subjectHash,
    payer_kind: "unknown", decision: input.succeeded ? "allowed" : "failed",
  };
}

/** D05.M4.5: a search by meaning embeds chat text on Naelao's key, so it counts toward the asker's plan at cost plus
 *  the margin. Each search is its own row: the text it embeds is never embedded twice. */
export function meaningSearchUsageEvent(input: {
  tokens: number; usd: number; tenantId: string; spaceId: string; projectId?: string | undefined; userId?: string | undefined;
}): Record<string, unknown> {
  return {
    event_type: "llm_tokens", quantity: Math.max(0, Math.round(input.tokens)), unit: "tokens", schema_version: 2,
    idempotency_key: `meaning-search:${crypto.randomUUID()}`,
    space_id: input.spaceId, ...(input.projectId ? { project_id: input.projectId } : {}),
    provider: "baai", model_id: "baai/bge-m3",
    charge_micros: chargeMicrosFromProviderCost(input.usd), provider_cost_micros: providerCostMicrosFromUsd(input.usd),
    rate_card_version: "openrouter-usage-cost", payer_kind: "plan_quota", payer_id: input.tenantId, decision: "charged",
    ...(input.userId ? { originator_user_id: input.userId } : {}),
  };
}

/** What a generated channel reply costs and how it is recorded. The Space's own key pays its provider,
 *  so that reply takes no credits. */
export function channelAnswerBilling(ownKeyPaid: boolean, credits: number) {
  return ownKeyPaid
    ? { credits: 0, event_type: "llm_tokens_byok" as const, charge_micros: 0, payer_kind: "unknown" as const, decision: "not_billable" as const }
    : { credits, event_type: "project_llm_tokens" as const, charge_micros: credits * 10_000, payer_kind: "platform" as const, decision: "allowed" as const };
}
