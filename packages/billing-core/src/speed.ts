/**
 * Speed — how fast a run's model calls are served, chosen per message next to Effort.
 *
 * The same model (GLM 5.3 Flash by default) is sold by many OpenRouter providers at different
 * prices and speeds. "Standard" keeps the cheapest non-4-bit providers (the platform default).
 * Each faster tier asks OpenRouter for quicker providers, which cost more per token, and the run
 * is billed at the tier's multiplier so the price shown on the button is the price charged.
 *
 * 4-bit endpoints stay excluded on every tier: they failed simple tool calls far more often in
 * the routing probe (scripts/openrouter-routing-probe.mjs), and a fast wrong answer is not faster.
 */
import { OPENROUTER_CHEAPEST_PROVIDER_ROUTING, type OpenRouterProviderRouting } from "./openrouter-plan-catalog.js";

export const SPEED_LEVELS = ["standard", "fast", "very_fast", "ultra"] as const;
export type SpeedLevel = (typeof SPEED_LEVELS)[number];
export const DEFAULT_SPEED: SpeedLevel = "standard";

export interface SpeedOption {
  level: SpeedLevel;
  label: string;
  /** Billing multiplier applied to the run's model price. */
  multiplier: number;
  /** Short badge such as "×2"; empty for the base tier. */
  badge: string;
  description: string;
}

const NON_4BIT = OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.quantizations;

const SPEED_TABLE: Record<SpeedLevel, { label: string; multiplier: number; description: string; routing: () => OpenRouterProviderRouting }> = {
  standard: {
    label: "Standard",
    multiplier: 1,
    description: "Cheapest reliable providers. Best for most tasks.",
    routing: () => ({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider,
      quantizations: [...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.quantizations],
      preferred_min_throughput: { ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.preferred_min_throughput },
      preferred_max_latency: { ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.preferred_max_latency } }),
  },
  // Probe, 2026-12 (deep-thinking turns, 5.6k-token prompt): Standard DigitalOcean ~100 tok/s;
  // throughput sort capped near Standard's price picked River ~180 tok/s; a slightly higher cap
  // picked Together ~230-300 tok/s; uncapped picked Fireworks/Together at up to 2x Standard's
  // per-token price. Each multiplier covers the most expensive provider its cap admits.
  fast: {
    label: "Fast",
    multiplier: 1.25,
    description: "Fastest providers priced close to Standard. Usually about twice as quick.",
    routing: () => ({ sort: "throughput", require_parameters: true, quantizations: [...NON_4BIT],
      max_price: { prompt: 0.13, completion: 0.45 } }),
  },
  very_fast: {
    label: "Very fast",
    multiplier: 1.5,
    description: "Fastest providers up to about 1.5x Standard's price. Usually two to three times as quick.",
    routing: () => ({ sort: "throughput", require_parameters: true, quantizations: [...NON_4BIT],
      max_price: { prompt: 0.16, completion: 0.55 } }),
  },
  ultra: {
    label: "Ultra",
    multiplier: 2,
    description: "Fastest providers at any price. Not always quicker than Very fast; use it when every second counts.",
    routing: () => ({ sort: "throughput", require_parameters: true, quantizations: [...NON_4BIT],
      preferred_min_throughput: { p90: 250 } }),
  },
};

export function isSpeedLevel(value: unknown): value is SpeedLevel {
  return typeof value === "string" && (SPEED_LEVELS as readonly string[]).includes(value);
}

export function speedMultiplier(level: SpeedLevel | undefined): number {
  return SPEED_TABLE[level ?? DEFAULT_SPEED].multiplier;
}

export function speedBadge(multiplier: number): string {
  return multiplier === 1 ? "" : `×${multiplier}`;
}

const SPEED_LABELS: Record<Exclude<SpeedLevel, "standard">, string> = {
  fast: "Fast",
  very_fast: "Very fast",
  ultra: "Ultra",
};

/** Explain OpenRouter's empty-endpoint response with the selected tier and a safe fallback. */
export function speedNoEndpointAdvice(level: SpeedLevel | undefined, status: number, detail: string): string | undefined {
  if (!level || level === "standard" || status !== 404 || !/no\s+(?:available\s+)?endpoints?/i.test(detail)) return undefined;
  return `OpenRouter has no endpoints for ${SPEED_LABELS[level]} speed right now. Choose Standard speed and retry.`;
}

export function speedOptions(): SpeedOption[] {
  return SPEED_LEVELS.map((level) => {
    const row = SPEED_TABLE[level];
    return { level, label: row.label, multiplier: row.multiplier, badge: speedBadge(row.multiplier), description: row.description };
  });
}

/** Fresh OpenRouter provider routing for a speed tier. */
export function openRouterRoutingForSpeed(level: SpeedLevel | undefined): { provider: OpenRouterProviderRouting } {
  return { provider: SPEED_TABLE[level ?? DEFAULT_SPEED].routing() };
}

/** Model pricing scaled by the speed tier, so reservations and settlement charge what the tier costs. */
export function priceForSpeed<T extends { inputUsdPerToken: number; outputUsdPerToken: number }>(pricing: T, level: SpeedLevel | undefined): T {
  const m = speedMultiplier(level);
  return m === 1 ? pricing : { ...pricing, inputUsdPerToken: pricing.inputUsdPerToken * m, outputUsdPerToken: pricing.outputUsdPerToken * m };
}
