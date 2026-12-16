// P11 G9: model catalog with price per 1k tokens and an estimated cost for a typical task.
// Read-only. Prices come from billing-core's computeTokenCostMicro (list prices, billed conservatively).
import { ALLOWED_MODELS, DEFAULT_WORKING_MODEL, computeTokenCostMicro } from "@naelao/billing-core";

/** Token budget used for the "typical task" estimate shown next to each model. */
export const TYPICAL_TASK_TOKENS = Object.freeze({ input: 4_000, output: 1_000 });

export interface ModelCostPreviewEntry {
  model_id: string;
  is_default: boolean;
  input_usd_per_1k_tokens: number;
  output_usd_per_1k_tokens: number;
  estimated_cost_per_typical_task_usd: number;
}

export function buildModelCatalogPreview(): { typical_task_tokens: typeof TYPICAL_TASK_TOKENS; models: ModelCostPreviewEntry[] } {
  // Put the default model first, then the rest of the curated list in catalog order.
  const ordered = [DEFAULT_WORKING_MODEL, ...ALLOWED_MODELS.filter(m => m !== DEFAULT_WORKING_MODEL)];
  return {
    typical_task_tokens: TYPICAL_TASK_TOKENS,
    models: ordered.map(model => {
      // computeTokenCostMicro is in micro-USD for the given token counts; 1k-token prices are the
      // per-million price divided by 1000, derived by pricing exactly 1,000 tokens.
      const inputPer1k = computeTokenCostMicro(1_000, 0, model) / 1_000_000;
      const outputPer1k = computeTokenCostMicro(0, 1_000, model) / 1_000_000;
      const typical = computeTokenCostMicro(TYPICAL_TASK_TOKENS.input, TYPICAL_TASK_TOKENS.output, model) / 1_000_000;
      return {
        model_id: model,
        is_default: model === DEFAULT_WORKING_MODEL,
        input_usd_per_1k_tokens: inputPer1k,
        output_usd_per_1k_tokens: outputPer1k,
        estimated_cost_per_typical_task_usd: typical,
      };
    }),
  };
}
