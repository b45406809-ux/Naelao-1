import type { ZodType } from "zod";
import { withPrivateHosts, GLM_5_3_FLASH_OPENROUTER_ID, OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";

/**
 * Repair runs on OpenRouter GLM 5.3 Flash (cheapest provider) only when an OpenRouter key is
 * available; with no key the repair is skipped and the original validation error is thrown, so an
 * unrepaired payload is never returned as valid. Workers AI chat is no longer used.
 */
export interface SchemaRepairEnv {
  OPENROUTER_API_KEY?: string | undefined;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
/** `GLM_5_3_FLASH_OPENROUTER_ID` / `OPENROUTER_CHEAPEST_PROVIDER_ROUTING` in @naelao/billing-core. */
const REPAIR_MODEL = GLM_5_3_FLASH_OPENROUTER_ID;
const REPAIR_PROVIDER_ROUTING = OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider;
const MAX_REPAIR_JSON_BYTES = 65_536;

function extractResponse(result: unknown): unknown {
  const content = (result as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
  if (typeof content === "string") result = content;
  if (typeof result === "string") {
    if (new TextEncoder().encode(result).byteLength > MAX_REPAIR_JSON_BYTES)
      throw new Error("schema_repair_output_too_large");
    return JSON.parse(result);
  }
  if (!result || typeof result !== "object") return result;
  const response = (result as { response?: unknown }).response;
  if (typeof response !== "string") return response ?? result;
  if (new TextEncoder().encode(response).byteLength > MAX_REPAIR_JSON_BYTES)
    throw new Error("schema_repair_output_too_large");
  return JSON.parse(response);
}

/** Validate first; only malformed provider data incurs an AI inference. AI output is never trusted. */
export async function repairPayloadSchema<T>(
  malformedJson: unknown,
  targetZodSchema: ZodType<T>,
  env: SchemaRepairEnv
): Promise<T> {
  const decoded =
    typeof malformedJson === "string"
      ? (JSON.parse(malformedJson) as unknown)
      : malformedJson;
  const initial = targetZodSchema.safeParse(decoded);
  if (initial.success) return initial.data;
  // No OpenRouter key: skip repair; the unrepaired payload fails validation as it always did.
  if (!env.OPENROUTER_API_KEY) throw initial.error;
  const repairInput = JSON.stringify({
    input: decoded,
    validationIssues: initial.error.issues.map((issue) => ({
      path: issue.path,
      expected: issue.code,
      message: issue.message,
    })),
  });
  if (
    new TextEncoder().encode(repairInput).byteLength > MAX_REPAIR_JSON_BYTES
  ) {
    throw new Error("schema_repair_input_too_large");
  }
  const doFetch = env.fetch ?? fetch;
  const response = await doFetch(OPENROUTER_CHAT_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(withPrivateHosts({
      model: REPAIR_MODEL,
      provider: { ...REPAIR_PROVIDER_ROUTING, quantizations: [...REPAIR_PROVIDER_ROUTING.quantizations],
        preferred_min_throughput: { ...REPAIR_PROVIDER_ROUTING.preferred_min_throughput },
        preferred_max_latency: { ...REPAIR_PROVIDER_ROUTING.preferred_max_latency } },
      max_tokens: 2048,
      messages: [
        {
          role: "system",
          content:
            "Map the input JSON onto the requested target. Return only one JSON object. Never invent values; omit fields that cannot be mapped.",
        },
        { role: "user", content: repairInput },
      ],
      response_format: { type: "json_object" },
    })),
  });
  if (!response.ok) throw new Error(`schema_repair_provider_error_${response.status}`);
  return targetZodSchema.parse(extractResponse(await response.json()));
}
