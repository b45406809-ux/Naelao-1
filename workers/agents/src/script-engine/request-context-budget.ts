import { MAX_CHAT_INPUT_BYTES } from "../chat-input-limit.js";
import { utf8Length } from "./token-estimate.js";

/** Preflight the complete model input. A byte-based estimate is deliberately conservative and
 * is only a guardrail; provider usage and overflow responses remain authoritative. */
// D05.8.15: memory_context is small and high value, so it is trimmed last among optional fields.
const OPTIONAL_FIELDS = ["conversation", "observation", "candidate_scripts", "available_operations", "steps_so_far", "earlier_steps", "repair_target", "plan", "memory_context"] as const;
/** Per-call ceiling on the context the PLATFORM adds (system prompt, tools, history, observations,
 *  memory and, on later steps, the run's own provider transcript of tool calls and results).
 *  D06.M2.6: independent of the provider's advertised window, so a 1M-token window cannot turn a
 *  pathological observation into an expensive call.
 *
 *  64,000 (raised from 32,000 on 2026-12-20, owner request after long tool-call runs failed on
 *  staging): about 205 KB at 3.2 bytes per token. It is not the model's full window on purpose:
 *  billing holds one plan token per request byte before every call, so a call near a 1M-token
 *  window would hold more than a free plan's whole 2.5M-token day. When a run's transcript would
 *  pass this ceiling the reasoner compacts it instead of failing (see `GatewayReasoner`). */
export const MAX_REASONER_INPUT_TOKENS = 64_000;
/** The person's own message is allowed on top of that ceiling, up to the chat input cap. Without
 *  this a long paste (now up to 128 KiB) would either crowd out every optional field or make the
 *  fixed prompt itself exceed the ceiling and fail the run. */
export const MAX_USER_INPUT_ALLOWANCE_BYTES = MAX_CHAT_INPUT_BYTES;
export { utf8Length };

export interface BoundedRequestContext {
  system: string;
  user: string;
  inputChars: number;
  limitChars: number;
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
  /** UTF-8 bytes of the person's own message (the goal). Added to the per-call ceiling, clamped
   *  to MAX_USER_INPUT_ALLOWANCE_BYTES; the model's real window still caps the total. */
  userInputBytes = 0,
): BoundedRequestContext {
  const contextLimitChars = Math.max(1024, Math.floor(Math.max(2048, windowTokens - outputTokens - 1000) * 3.2));
  const userAllowance = Number.isFinite(userInputBytes) && userInputBytes > 0
    ? Math.min(Math.floor(userInputBytes), MAX_USER_INPUT_ALLOWANCE_BYTES)
    : 0;
  const perCallLimitChars = Math.max(1024, Math.floor(maxInputTokens * 3.2)) + userAllowance;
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
    // The position in the plan (counts, now, next) is small and says what to do next, so only the
    // step list goes.
    if (key === "plan" && value && typeof value === "object" && !Array.isArray(value)) {
      delete (value as Record<string, unknown>)["steps"];
      trimmedFields.push(key);
      continue;
    }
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
  return { system, user: boundedUser, inputChars, limitChars, trimmedFields };
}
