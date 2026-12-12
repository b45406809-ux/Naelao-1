import { computeTokenCostMicro } from "./index.js";
import { CREDITS_PER_USD, DEFAULT_MARGIN, LEGACY_CONTAINER_HOUR_CREDITS, meterCredits } from "./rate-card.js";

export { CREDITS_PER_USD };

export type ResourceType =
  | "llm_tokens"
  | "isolate_run"
  | "workflow_step"
  | "browser_scrape"
  | "chromium_snapshot"
  | "container_hour"
  | "voice_minute";

export interface ResourceMetadata {
  inputTokens?: number;
  outputTokens?: number;
  model?: string;
  byok?: boolean;
}

function quantity(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("quantity must be a finite non-negative number");
  return value;
}

/** Provider cost plus the platform's 15% operating margin, rounded up to whole credits. */
export function tokensToCredits(input: number, output: number, model: string, byok = false): number {
  quantity(input);
  quantity(output);
  if (byok || (input === 0 && output === 0)) return 0;
  const providerCostMicros = computeTokenCostMicro(input, output, model);
  return Math.max(1, Math.ceil(providerCostMicros * DEFAULT_MARGIN * CREDITS_PER_USD / 1_000_000));
}

/** Spec T0-1 charge for a fixed-rate model: `ceil(provider micro-USD x margin)`, with no minimum floor.
 * Matches `tokensToCredits` at 100 credits/USD, but keeps the sub-cent precision the floor discards. */
export function tokenChargeMicros(input: number, output: number, model: string, byok = false): number {
  quantity(input);
  quantity(output);
  if (byok || (input === 0 && output === 0)) return 0;
  return Math.ceil(computeTokenCostMicro(input, output, model) * DEFAULT_MARGIN);
}

/** Settle a dynamic catalog model from its verified per-token USD prices. Callers must only pass
 * fresh provider evidence; values are bounded here as a second guard against malformed metadata. */
export function tokensToCreditsAtPrice(input: number, output: number, inputUsdPerToken: number, outputUsdPerToken: number): number {
  quantity(input);
  quantity(output);
  if (!Number.isFinite(inputUsdPerToken) || inputUsdPerToken < 0 || inputUsdPerToken > 1
    || !Number.isFinite(outputUsdPerToken) || outputUsdPerToken < 0 || outputUsdPerToken > 1) {
    throw new RangeError("token prices must be finite non-negative USD/token values at most 1");
  }
  if (input === 0 && output === 0) return 0;
  const providerCostMicros = Math.ceil((input * inputUsdPerToken + output * outputUsdPerToken) * 1_000_000);
  return Math.max(1, Math.ceil(providerCostMicros * DEFAULT_MARGIN * CREDITS_PER_USD / 1_000_000));
}

/**
 * Credits for a provider-reported dollar cost (OpenRouter's `usage.cost`): what the routed endpoint
 * actually charged, at the same margin as token pricing. Catalog floor prices cannot stand in for it —
 * routing skips 4-bit endpoints, and the endpoint it lands on cost ~3x the floor on staging.
 */
export function usdCostToCredits(costUsd: number): number {
  if (!Number.isFinite(costUsd) || costUsd < 0 || costUsd > 1_000) throw new RangeError("cost must be a finite USD amount between 0 and 1000");
  if (costUsd === 0) return 0;
  const providerCostMicros = Math.ceil(costUsd * 1_000_000);
  return Math.max(1, Math.ceil(providerCostMicros * DEFAULT_MARGIN * CREDITS_PER_USD / 1_000_000));
}

/**
 * Conservative pre-execution request estimate. The UTF-8 size of the serialized prompt/tools
 * body is used as an upper-bound proxy for input tokens; this is deliberately an estimate, never
 * a settlement value. `maxOutputTokens` comes from the exact outbound request cap. Dynamic
 * catalogs must supply the fresh prices already validated by the caller.
 */
export function estimateRequestCostCredits(
  serializedRequestBytes: number,
  maxOutputTokens: number,
  model: string,
  pricing?: { inputUsdPerToken: number; outputUsdPerToken: number },
): { estimatedInputTokens: number; reservedOutputTokens: number; estimatedCredits: number; method: "utf8_bytes_plus_output_cap" } {
  if (!Number.isSafeInteger(serializedRequestBytes) || serializedRequestBytes < 0 || serializedRequestBytes > 8 * 1024 * 1024) throw new RangeError("serializedRequestBytes must be between 0 and 8 MiB");
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 0 || maxOutputTokens > 200_000) throw new RangeError("maxOutputTokens must be between 0 and 200000");
  const estimatedInputTokens = serializedRequestBytes;
  const estimatedCredits = pricing
    ? tokensToCreditsAtPrice(estimatedInputTokens, maxOutputTokens, pricing.inputUsdPerToken, pricing.outputUsdPerToken)
    : tokensToCredits(estimatedInputTokens, maxOutputTokens, model);
  return { estimatedInputTokens, reservedOutputTokens: maxOutputTokens, estimatedCredits, method: "utf8_bytes_plus_output_cap" };
}

/** Single authoritative conversion table for every metered runtime resource. */
export function calculateResourceCredits(
  resourceType: ResourceType,
  rawQuantity: number,
  metadata: ResourceMetadata = {},
): number {
  const amount = quantity(rawQuantity);
  if (amount === 0) return 0;
  switch (resourceType) {
    case "llm_tokens":
      return tokensToCredits(metadata.inputTokens ?? amount, metadata.outputTokens ?? 0, metadata.model ?? "claude-sonnet-4-6", metadata.byok);
    case "isolate_run": return meterCredits("isolate_run", amount);
    case "workflow_step": return meterCredits("workflow_step", amount);
    case "browser_scrape": return meterCredits("browser_minute", amount);
    case "chromium_snapshot": return meterCredits("browser_snapshot", amount);
    case "container_hour": return Math.ceil(amount * LEGACY_CONTAINER_HOUR_CREDITS);
    case "voice_minute": return meterCredits("voice_minute", amount);
  }
}

export const ACTIVE_PHONE_LINE_MONTHLY_CREDITS = 200;

export type InfraResourceType = "isolate" | "container" | "workflow_step";

/** Back-compatible duration adapter that still settles via the canonical resource table. */
export function infraTimeToCredits(resourceType: InfraResourceType, durationMs: number): number {
  quantity(durationMs);
  if (durationMs === 0 && resourceType !== "workflow_step") return 0;
  if (resourceType === "workflow_step") return calculateResourceCredits("workflow_step", 1);
  if (resourceType === "container") return calculateResourceCredits("container_hour", durationMs / 3_600_000);
  return calculateResourceCredits("isolate_run", 1);
}

/**
 * Versioned starting rates for extension resource units that are recorded today but were never
 * priced (spec D8). Each line rounds up once per settlement. These rates never change existing
 * rate-card entries above; a new price version must be introduced rather than editing these.
 */
export const EXTENSION_RESOURCE_UNIT_PRICES = {
  version: "ext-units-2026-11-25",
  /** 1 credit per 100 invocations. */
  invocationsPerCredit: 100,
  /** 1 credit per job unit. */
  jobUnitsPerCredit: 1,
  /** 1 credit per 100 MiB of request/response payload. */
  bytesPerCredit: 100 * 1024 * 1024,
} as const;

export interface ExtensionResourceUnits {
  invocations: number;
  jobUnits: number;
  bytes: number;
}

export interface ExtensionResourceUnitPrice {
  credits: number;
  breakdown: { invocations: number; jobUnits: number; bytes: number };
  priceVersion: string;
}

function unitCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("invalid_resource_units");
  }
  return value;
}

/** Prices one settlement's extension resource units. Each line is rounded up once. */
export function priceExtensionResourceUnits(units: ExtensionResourceUnits): ExtensionResourceUnitPrice {
  const invocations = unitCount(units?.invocations);
  const jobUnits = unitCount(units?.jobUnits);
  const bytes = unitCount(units?.bytes);
  const breakdown = {
    invocations: Math.ceil(invocations / EXTENSION_RESOURCE_UNIT_PRICES.invocationsPerCredit),
    jobUnits: Math.ceil(jobUnits / EXTENSION_RESOURCE_UNIT_PRICES.jobUnitsPerCredit),
    bytes: Math.ceil(bytes / EXTENSION_RESOURCE_UNIT_PRICES.bytesPerCredit),
  };
  return {
    credits: breakdown.invocations + breakdown.jobUnits + breakdown.bytes,
    breakdown,
    priceVersion: EXTENSION_RESOURCE_UNIT_PRICES.version,
  };
}
