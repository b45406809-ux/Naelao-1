/**
 * The one Naelao rate card (usage billing spec section 4). Every billable meter has an entry with a
 * provider unit cost in USD, a margin and a version. Credits are `ceil(quantity * unitCostUsd *
 * margin * 100)` (1 credit = US$0.01). This module is records-only: nothing here moves money.
 *
 * Entries with `priced: false` are recorded without a charge and are NOT charged anywhere today;
 * `meterCredits` still returns their placeholder value so estimates can show a number, and callers
 * that record unpriced usage must write `charge_micros = 0` plus `RATE_CARD_VERSION`.
 */

/** The canonical monetary unit. One credit is exactly one US cent. */
export const CREDITS_PER_USD = 100;

/** SHA-256 of JSON.stringify(RATE_CARD); the test pins it so card changes must advance the version. */
export const RATE_CARD_VERSION = "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502";

/** Platform operating margin applied on top of provider cost (30%; owner, 2026-12-31). */
export const DEFAULT_MARGIN = 1.3;

/** Hard safety bound for one provider-cost receipt; larger values need explicit reconciliation, not numeric conversion. */
export const MAX_PROVIDER_COST_USD = 1_000_000;
export const MICROS_PER_USD = 1_000_000;
export const MICROS_PER_CREDIT = 10_000;

/** Convert an unmarked provider receipt to integer micro-USD without applying platform margin. */
export function providerCostMicrosFromUsd(providerCostUsd: number): number {
  if (!Number.isFinite(providerCostUsd) || providerCostUsd < 0 || providerCostUsd > MAX_PROVIDER_COST_USD)
    throw new RangeError("providerCostUsd must be a finite value within the receipt limit");
  if (providerCostUsd === 0) return 0;
  const amount = providerCostUsd * MICROS_PER_USD;
  if (!Number.isSafeInteger(Math.ceil(amount))) throw new RangeError("provider cost exceeds safe micro-USD range");
  return Math.ceil(amount - 1e-9);
}

/**
 * Convert one provider-reported cost to customer charge micros, applying Naelao's margin exactly
 * once. For OpenRouter, `usage.cost` is the final routed provider cost (including its provider
 * fee); do not add a second router-fee component before applying the platform margin.
 */
export function chargeMicrosFromProviderCost(providerCostUsd: number, margin = DEFAULT_MARGIN): number {
  if (!Number.isFinite(providerCostUsd) || providerCostUsd < 0 || providerCostUsd > MAX_PROVIDER_COST_USD)
    throw new RangeError("providerCostUsd must be a finite value within the receipt limit");
  if (!Number.isFinite(margin) || margin < 1 || margin > 10)
    throw new RangeError("margin must be between 1 and 10");
  if (providerCostUsd === 0) return 0;
  const amount = providerCostUsd * MICROS_PER_USD * margin;
  if (!Number.isSafeInteger(Math.ceil(amount))) throw new RangeError("charge exceeds safe micro-USD range");
  return Math.ceil(amount - 1e-9);
}

/** Display credits at up to four decimals; wallet draws round only after aggregation at day close. */
export function chargeMicrosToCredits(chargeMicros: number): number {
  if (!Number.isSafeInteger(chargeMicros) || chargeMicros < 0) throw new RangeError("chargeMicros must be a non-negative safe integer");
  return chargeMicros / MICROS_PER_CREDIT;
}
export function walletCreditsForChargeMicros(chargeMicros: number): number {
  if (!Number.isSafeInteger(chargeMicros) || chargeMicros < 0) throw new RangeError("chargeMicros must be a non-negative safe integer");
  return Math.ceil(chargeMicros / MICROS_PER_CREDIT);
}

export type MeterKind =
  | "llm_input_tokens"
  | "llm_output_tokens"
  | "container_vcpu_hour"
  | "container_gb_hour"
  | "workflow_step"
  | "isolate_run"
  | "browser_minute"
  | "browser_snapshot"
  | "stt_second"
  | "tts_character"
  | "voice_minute"
  | "phone_line_month"
  | "sms"
  | "call_minute"
  | "email_send"
  | "storage_gb_month"
  | "kb_index_page"
  | "connector_call";

export interface RateCardEntry {
  /** Provider (raw) cost in USD for one `unit`. For LLM kinds this is only a fallback; settlement uses the model's own price via `override`. */
  readonly unitCostUsd: number;
  readonly margin: number;
  readonly unit: string;
  /** false = placeholder cost, owner has not approved a price; usage is recorded at cost_credits 0. */
  readonly priced: boolean;
}

export const RATE_CARD: Readonly<Record<MeterKind, RateCardEntry>> = Object.freeze({
  // LLM: real prices are per model (computeTokenCostMicro / dynamic catalog evidence). Fallback = claude-sonnet-4-6 list price.
  llm_input_tokens: { unitCostUsd: 0.000003, margin: DEFAULT_MARGIN, unit: "token", priced: true },
  llm_output_tokens: { unitCostUsd: 0.000015, margin: DEFAULT_MARGIN, unit: "token", priced: true },
  // Cloudflare Containers allocation tariff: 20e-6 USD per vCPU-second and 2.5e-6 per GiB-second (executionProfileCreditsPerHour).
  container_vcpu_hour: { unitCostUsd: 0.072, margin: DEFAULT_MARGIN, unit: "vcpu_hour", priced: true },
  container_gb_hour: { unitCostUsd: 0.009, margin: DEFAULT_MARGIN, unit: "gib_hour", priced: true },
  // Legacy flat prices from calculateResourceCredits; they already include the platform margin, hence margin 1.
  workflow_step: { unitCostUsd: 0.0005, margin: 1, unit: "step", priced: true }, // 1 credit per 20 steps
  isolate_run: { unitCostUsd: 0.0001, margin: 1, unit: "run", priced: true }, // 1 credit per 100 runs
  // browser_minute carries the legacy per-scrape rate (1 credit per 10 scrapes) until the owner prices real minutes.
  browser_minute: { unitCostUsd: 0.001, margin: 1, unit: "scrape", priced: true }, // OWNER DECISION: per-minute price
  browser_snapshot: { unitCostUsd: 0.01, margin: 1, unit: "snapshot", priced: true }, // 1 credit each
  voice_minute: { unitCostUsd: 0.04, margin: 1, unit: "minute", priced: true }, // 4 credits per minute
  // Managed carrier costs settle from provider quotes at DEFAULT_MARGIN; this is the fallback (ACTIVE_PHONE_LINE_MONTHLY_CREDITS = 200).
  phone_line_month: { unitCostUsd: 1.74, margin: DEFAULT_MARGIN, unit: "line_month", priced: true },
  // Not priced anywhere today. Placeholders are conservative guesses, not provider quotes.
  stt_second: { unitCostUsd: 0.0001, margin: DEFAULT_MARGIN, unit: "second", priced: false }, // OWNER DECISION: real cost settles from the OpenRouter response
  tts_character: { unitCostUsd: 0.00003, margin: DEFAULT_MARGIN, unit: "character", priced: false }, // OWNER DECISION
  sms: { unitCostUsd: 0.01, margin: DEFAULT_MARGIN, unit: "message", priced: false }, // OWNER DECISION: settles from carrier quote today
  call_minute: { unitCostUsd: 0.02, margin: DEFAULT_MARGIN, unit: "minute", priced: false }, // OWNER DECISION
  email_send: { unitCostUsd: 0.001, margin: DEFAULT_MARGIN, unit: "email", priced: false }, // OWNER DECISION
  storage_gb_month: { unitCostUsd: 0.05, margin: DEFAULT_MARGIN, unit: "gb_month", priced: false }, // OWNER DECISION
  kb_index_page: { unitCostUsd: 0.0005, margin: DEFAULT_MARGIN, unit: "page", priced: false }, // OWNER DECISION
  connector_call: { unitCostUsd: 0.0005, margin: DEFAULT_MARGIN, unit: "call", priced: false }, // OWNER DECISION
});

/** Legacy flat container price (5 credits per hour) kept for calculateResourceCredits until size-based pricing is approved. */
export const LEGACY_CONTAINER_HOUR_CREDITS = 5;

/**
 * Integer credits for `quantity` units of `kind`: ceil(quantity * unitCostUsd * margin * 100); 0 for quantity 0.
 * `override.unitCostUsd` replaces the card's unit cost (per-model LLM price, carrier quote). A tiny epsilon
 * absorbs binary floating-point noise so exact products (for example 100 runs at 1/100 credit) do not round up.
 */
export function meterCredits(kind: MeterKind, quantity: number, override?: { unitCostUsd?: number }): number {
  if (!Number.isFinite(quantity) || quantity < 0) throw new RangeError("quantity must be a finite non-negative number");
  if (quantity === 0) return 0;
  const entry = RATE_CARD[kind];
  const unitCostUsd = override?.unitCostUsd ?? entry.unitCostUsd;
  if (!Number.isFinite(unitCostUsd) || unitCostUsd < 0) throw new RangeError("unitCostUsd must be a finite non-negative number");
  return Math.ceil(quantity * unitCostUsd * entry.margin * CREDITS_PER_USD - 1e-9);
}

/**
 * Spec T0-1 charge for a token call priced from verified per-token USD rates:
 * `charge_micros = ceil(c × 1e6 × margin)` with no minimum floor. Zero usage is zero.
 * Callers must pass fresh provider price evidence (the same bound as `tokensToCreditsAtPrice`).
 */
export function tokenChargeMicrosAtPrice(input: number, output: number, inputUsdPerToken: number, outputUsdPerToken: number, margin = DEFAULT_MARGIN): number {
  if (!Number.isSafeInteger(input) || input < 0 || !Number.isSafeInteger(output) || output < 0)
    throw new RangeError("token counts must be non-negative safe integers");
  if (!Number.isFinite(inputUsdPerToken) || inputUsdPerToken < 0 || inputUsdPerToken > 1
    || !Number.isFinite(outputUsdPerToken) || outputUsdPerToken < 0 || outputUsdPerToken > 1)
    throw new RangeError("token prices must be finite non-negative USD/token values at most 1");
  if (!Number.isFinite(margin) || margin < 1 || margin > 10) throw new RangeError("margin must be between 1 and 10");
  if (input === 0 && output === 0) return 0;
  const providerUsd = input * inputUsdPerToken + output * outputUsdPerToken;
  const amount = providerUsd * MICROS_PER_USD * margin;
  if (!Number.isSafeInteger(Math.ceil(amount))) throw new RangeError("charge exceeds safe micro-USD range");
  return Math.ceil(amount - 1e-9);
}
