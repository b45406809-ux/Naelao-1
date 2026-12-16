import { utf8Length } from "./token-estimate.js";

/** Preflight the complete model input. A byte-based estimate is deliberately conservative and
 * is only a guardrail; provider usage and overflow responses remain authoritative. */
// D05.8.15: memory_context is small and high value, so it is trimmed last among optional fields.
const OPTIONAL_FIELDS = ["conversation", "observation", "candidate_scripts", "available_operations", "steps_so_far", "earlier_steps", "repair_target", "plan", "memory_context"] as const;
export const MAX_REASONER_INPUT_TOKENS = 32_000;
export { utf8Length };

export interface BoundedRequestContext {
  system: string;
  user: string;
  inputChars: number;
  trimmedFields: string[];
}

export function boundReasonerRequestContext(
  system: string,
  user: string,
  toolSchema: unknown,
  windowTokens: number,
  outputTokens = 1500,
  preservedProviderContextChars = 0,
  maxInputTokens = MAX_REASONER_INPUT_TOKENS,
): BoundedRequestContext {
  const contextLimitChars = Math.max(1024, Math.floor(Math.max(2048, windowTokens - outputTokens - 1000) * 3.2));
  const perCallLimitChars = Math.max(1024, Math.floor(maxInputTokens * 3.2));
  const limitChars = Math.min(contextLimitChars, perCallLimitChars);
  const payload = JSON.parse(user) as Record<string, unknown>;
  const trimmedFields: string[] = [];
  const schemaBytes = utf8Length(JSON.stringify(toolSchema));
  const size = () => utf8Length(system) + utf8Length(JSON.stringify(payload)) + schemaBytes + preservedProviderContextChars;

  // Preserve the goal, identity, and system protocol. Trim optional/context-heavy fields in
  // descending safety order, retaining valid JSON and a useful prefix for each field.
  for (const key of OPTIONAL_FIELDS) {
    if (size() <= limitChars) break;
    const value = payload[key];
    if (value === undefined) continue;
    const excess = size() - limitChars;
    if (typeof value === "string") {
      payload[key] = value.slice(0, Math.max(0, value.length - excess - 64)) + " [context trimmed]";
    } else if (Array.isArray(value)) {
      let next = value;
      while (size() > limitChars && next.length) {
        // `slice(-0)` is `slice(0)`, so the previous halving loop stopped making
        // progress at a one-item remainder (commonly reached from a two-group
        // operations catalog). A long Project Bot prompt could then spin the DO
        // indefinitely before making any provider request. Explicitly drop the
        // final item when halving reaches zero.
        const retained = Math.floor(next.length / 2);
        next = retained === 0 ? [] : next.slice(-retained);
        payload[key] = next;
      }
    } else if (value && typeof value === "object") {
      delete payload[key];
    } else {
      delete payload[key];
    }
    trimmedFields.push(key);
    // Repeatedly reduce the same large field if the first cut was not enough.
    if (size() > limitChars && typeof payload[key] === "string") {
      payload[key] = (payload[key] as string).slice(0, Math.max(0, (payload[key] as string).length - (size() - limitChars) - 64)) + " [context trimmed]";
    }
  }

  const boundedUser = JSON.stringify(payload);
  const inputChars = utf8Length(system) + utf8Length(boundedUser) + schemaBytes + preservedProviderContextChars;
  if (inputChars > limitChars) {
    throw new Error(
      `reasoner_fixed_prompt_exceeds_context_budget:input_chars=${inputChars}:limit_chars=${limitChars}:system_chars=${utf8Length(system)}:user_chars=${utf8Length(boundedUser)}:schema_chars=${schemaBytes}:provider_context_chars=${preservedProviderContextChars}`
    );
  }
  return { system, user: boundedUser, inputChars, trimmedFields };
}
