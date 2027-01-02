// ── LLM Gateway ───────────────────────────────────────────────────────────────
// Fulfills G-C01 through G-C12: LLM integration. Every chat call goes DIRECTLY to OpenRouter's
// OpenAI-compatible chat completions endpoint (owner decision: no Cloudflare AI Gateway, no
// Workers AI chat, no direct Anthropic). The public request/response types stay Anthropic-shaped
// (content blocks, tool_use/tool_result) so callers are unchanged; this module translates at the
// wire boundary.
// - Prompt caching markers on system content (G-C05, honoured by OpenRouter for Anthropic models)
// - Retry with exponential backoff (G-C06)
// - Input/output moderation stubs (G-C07, G-C08)
// - Streaming SSE (G-C09)
// - Token budget calculation (G-C10)

import type {
  ContentBlock,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  SystemBlock,
} from "./types.js";
import { withPrivateHosts, DEFAULT_WORKING_MODEL, OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";

export type { LlmMessage, LlmRequest, LlmResponse, ContentBlock, SystemBlock };
export type { LlmTool, TokenBudget } from "./types.js";

export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODEL_PREFIX = "openrouter/";
/** Legacy API name, now aliases the shared billing-core default. */
export const DEFAULT_LLM_MODEL = DEFAULT_WORKING_MODEL;
/** Use the shared cheapest non-4-bit route for all OpenRouter models. */
const OPENROUTER_PROVIDER_ROUTING = OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider;
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 8 * 1024;

/** @deprecated The Cloudflare AI Gateway is no longer used; accepted and ignored so existing
 *  callers that still pass a 4th argument keep compiling. */
export interface AiGatewayConfig {
  accountId?: string;
  gatewayId?: string;
  aigToken?: string;
}

const RESPONSE_RESERVE_TOKENS = 4096;
const CHARS_PER_TOKEN = 4; // approximate

// ── Circuit breaker (G-AO11) ─────────────────────────────────────────────────
// In-memory per-isolate circuit breaker for LLM provider failures.
// Opens after CB_FAILURE_THRESHOLD consecutive 5xx/429 errors; probes after CB_RESET_MS.

const CB_FAILURE_THRESHOLD = 5;
const CB_RESET_MS = 60_000; // 60 seconds half-open probe

interface CircuitBreakerState {
  failures: number;
  openedAt: number | null; // epoch ms, null = closed
}

const circuitBreakers = new Map<string, CircuitBreakerState>();

function circuitState(key: string): CircuitBreakerState {
  let state = circuitBreakers.get(key);
  if (!state) {
    if (circuitBreakers.size >= 100) {
      const oldest = circuitBreakers.keys().next().value;
      if (oldest !== undefined) circuitBreakers.delete(oldest);
    }
    state = { failures: 0, openedAt: null };
    circuitBreakers.set(key, state);
  } else {
    circuitBreakers.delete(key);
    circuitBreakers.set(key, state);
  }
  return state;
}

/** Test hook: clear all circuit-breaker state (the breaker is process-wide per endpoint). */
export function resetLlmCircuitBreakers(): void {
  circuitBreakers.clear();
}

function cbIsOpen(key: string): boolean {
  const state = circuitState(key);
  if (state.openedAt === null) return false;
  // Auto-reset after CB_RESET_MS (half-open probe)
  if (Date.now() - state.openedAt >= CB_RESET_MS) {
    state.openedAt = null;
    state.failures = 0;
    return false;
  }
  return true;
}

function cbRecordSuccess(key: string): void {
  const state = circuitState(key);
  state.failures = 0;
  state.openedAt = null;
}

function cbRecordFailure(key: string): void {
  const state = circuitState(key);
  state.failures++;
  if (state.failures >= CB_FAILURE_THRESHOLD) {
    state.openedAt = Date.now();
  }
}

// ── Retry helper ─────────────────────────────────────────────────────────────

async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 1000,
  abortSignal?: AbortSignal
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (abortSignal?.aborted) {
        throw new Error("Request aborted");
      }
      return await fn();
    } catch (err) {
      lastError = err;
      // Only retry on overload/service unavailable errors
      const isRetryable =
        err instanceof LlmGatewayError &&
        (err.status === 429 || err.status === 503 || err.status === 529);
      if (!isRetryable || attempt === maxAttempts - 1) {
        throw err;
      }
      const delayMs = baseDelayMs * 2 ** attempt; // 1s, 2s, 4s
      await sleep(delayMs, abortSignal);
    }
  }
  throw lastError;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

// ── LLM Gateway Error ────────────────────────────────────────────────────────

export class LlmGatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "LlmGatewayError";
  }
}

// ── Build the OpenRouter (OpenAI-compatible) request body ────────────────────

type OpenAiContentPart = { type: "text"; text: string; cache_control?: { type: "ephemeral" } };
type OpenAiMessage =
  | { role: "system"; content: OpenAiContentPart[] }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
    }
  | { role: "tool"; tool_call_id: string; content: string };

/** `openrouter/z-ai/glm-5.3-flash` -> `z-ai/glm-5.3-flash`; other ids pass through unchanged. */
export function toOpenRouterModelId(model: string): string {
  return model.startsWith(OPENROUTER_MODEL_PREFIX) ? model.slice(OPENROUTER_MODEL_PREFIX.length) : model;
}

function toOpenAiMessages(messages: LlmMessage[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [];
  for (const message of messages) {
    if (typeof message.content === "string") {
      out.push(
        message.role === "assistant"
          ? { role: "assistant", content: message.content }
          : { role: "user", content: message.content }
      );
      continue;
    }
    const text = message.content
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("\n");
    if (message.role === "assistant") {
      const toolCalls = message.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({
          id: b.id ?? "",
          type: "function" as const,
          function: { name: b.name ?? "", arguments: JSON.stringify(b.input ?? {}) },
        }));
      out.push({
        role: "assistant",
        content: text || (toolCalls.length > 0 ? null : ""),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    // user / tool_result: tool results become `tool` messages (they must directly follow the
    // assistant tool_calls message); remaining text becomes a user message after them.
    for (const block of message.content) {
      if (block.type === "tool_result") {
        out.push({ role: "tool", tool_call_id: block.tool_use_id ?? "", content: block.content ?? "" });
      }
    }
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

function buildRequestBody(request: LlmRequest): Record<string, unknown> {
  if (
    typeof request.model !== "string" ||
    !request.model.trim() ||
    request.model.length > 256 ||
    !Number.isSafeInteger(request.max_tokens) ||
    request.max_tokens < 1 ||
    request.max_tokens > 200_000 ||
    !Array.isArray(request.messages) ||
    request.messages.length === 0 ||
    request.messages.length > 10_000 ||
    (request.temperature !== undefined &&
      (!Number.isFinite(request.temperature) ||
        request.temperature < 0 ||
        request.temperature > 1))
  ) {
    throw new LlmGatewayError(
      400,
      "invalid_llm_request",
      "LLM request is invalid"
    );
  }
  const messages: OpenAiMessage[] = [];

  // Prompt caching (G-C05): mark the last system block so a stable prefix is cached by providers
  // that support explicit breakpoints (Anthropic models on OpenRouter); others ignore the marker.
  if (request.system) {
    const blocks: SystemBlock[] =
      typeof request.system === "string"
        ? [{ type: "text", text: request.system }]
        : [...request.system];
    const lastIdx = blocks.length - 1;
    const content: OpenAiContentPart[] = blocks.map((b, i) => ({
      type: "text",
      text: b.text,
      ...(i === lastIdx ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));
    if (content.length > 0) messages.push({ role: "system", content });
  }
  messages.push(...toOpenAiMessages(request.messages));

  const body: Record<string, unknown> = {
    model: toOpenRouterModelId(request.model),
    max_tokens: request.max_tokens,
    messages,
    provider: { ...OPENROUTER_PROVIDER_ROUTING, quantizations: [...OPENROUTER_PROVIDER_ROUTING.quantizations],
      preferred_min_throughput: { ...OPENROUTER_PROVIDER_ROUTING.preferred_min_throughput },
      preferred_max_latency: { ...OPENROUTER_PROVIDER_ROUTING.preferred_max_latency } },
  };

  if (request.stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }

  if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }

  if (request.tools && request.tools.length > 0) {
    const functionTools: unknown[] = [];
    for (const tool of request.tools) {
      if ("input_schema" in tool) {
        functionTools.push({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
        });
      } else if (tool.type === "web_search_20250305") {
        // §A1.25: the native web-search tool maps onto OpenRouter's server-side web plugin.
        body.plugins = [{ id: "web", ...(tool.max_uses !== undefined ? { max_results: tool.max_uses } : {}) }];
      }
    }
    if (functionTools.length > 0) body.tools = functionTools;
  }

  if (request.metadata?.user_id) {
    body.user = request.metadata.user_id;
  }
  if (request.metadata?.session_id) {
    body.session_id = request.metadata.session_id.slice(0, 128);
  }

  try {
    if (
      new TextEncoder().encode(JSON.stringify(body)).byteLength >
      MAX_REQUEST_BYTES
    ) {
      throw new LlmGatewayError(
        413,
        "request_too_large",
        "LLM request exceeded the size limit"
      );
    }
  } catch (error) {
    if (error instanceof LlmGatewayError) throw error;
    throw new LlmGatewayError(
      400,
      "invalid_llm_request",
      "LLM request could not be serialized"
    );
  }
  return withPrivateHosts(body);
}

// ── Response translation (OpenAI-compatible -> Anthropic-shaped LlmResponse) ──

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

function mapFinishReason(reason: unknown, hasToolCalls: boolean): LlmResponse["stop_reason"] {
  if (reason === "tool_calls" || reason === "function_call" || (hasToolCalls && reason !== "length")) return "tool_use";
  if (reason === "length") return "max_tokens";
  return "end_turn";
}

function mapUsage(raw: OpenAiUsage | undefined): LlmResponse["usage"] {
  const cached = raw?.prompt_tokens_details?.cached_tokens;
  const written = raw?.prompt_tokens_details?.cache_write_tokens;
  const reasoning = raw?.completion_tokens_details?.reasoning_tokens;
  return {
    input_tokens: raw?.prompt_tokens ?? 0,
    output_tokens: raw?.completion_tokens ?? 0,
    ...(cached ? { cache_read_input_tokens: cached } : {}),
    ...(written ? { cache_creation_input_tokens: written } : {}),
    ...(reasoning ? { thinking_tokens: reasoning } : {}),
  };
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function citationsBlock(annotations: unknown): ContentBlock | undefined {
  if (!Array.isArray(annotations)) return undefined;
  const results = (annotations as Array<{ type?: string; url_citation?: { title?: string; url?: string } }>)
    .filter((a) => a?.type === "url_citation" && a.url_citation)
    .map((a) => ({
      ...(a.url_citation?.title !== undefined ? { title: a.url_citation.title } : {}),
      ...(a.url_citation?.url !== undefined ? { url: a.url_citation.url } : {}),
    }));
  return results.length > 0 ? { type: "web_search_tool_result", web_search_results: results } : undefined;
}

function providerErrorFrom(parsed: Record<string, unknown>): { status: number; code: string; message: string } | undefined {
  const error = parsed.error as { code?: unknown; message?: unknown; type?: unknown } | undefined;
  if (!error || typeof error !== "object") return undefined;
  const status = typeof error.code === "number" && error.code >= 400 ? error.code : 502;
  const code =
    typeof error.type === "string"
      ? error.type
      : typeof error.code === "string"
        ? error.code
        : "provider_error";
  const message = typeof error.message === "string" ? error.message.slice(0, 200) : "LLM provider returned an error";
  return { status, code, message };
}

function translateResponse(parsed: Record<string, unknown>): LlmResponse {
  const providerError = providerErrorFrom(parsed);
  if (providerError) {
    throw new LlmGatewayError(providerError.status, providerError.code, providerError.message);
  }
  const choice = (parsed.choices as Array<Record<string, unknown>> | undefined)?.[0];
  if (!choice) {
    throw new LlmGatewayError(502, "invalid_provider_response", "LLM provider returned no choices");
  }
  const message = (choice.message ?? {}) as {
    content?: unknown;
    tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
    annotations?: unknown;
  };
  const content: ContentBlock[] = [];
  if (typeof message.content === "string" && message.content.length > 0) {
    content.push({ type: "text", text: message.content });
  }
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (const call of toolCalls) {
    content.push({
      type: "tool_use",
      id: call.id ?? "",
      name: call.function?.name ?? "",
      input: parseToolArguments(call.function?.arguments),
    });
  }
  const citations = citationsBlock(message.annotations);
  if (citations) content.push(citations);
  return {
    id: typeof parsed.id === "string" ? parsed.id : "",
    model: typeof parsed.model === "string" ? parsed.model : "",
    role: "assistant",
    content,
    stop_reason: mapFinishReason(choice.finish_reason, toolCalls.length > 0),
    usage: mapUsage(parsed.usage as OpenAiUsage | undefined),
  };
}

async function readResponseText(
  response: Response,
  maxBytes: number
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new LlmGatewayError(
          502,
          "response_too_large",
          "LLM provider response exceeded the size limit"
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// ── callLlm: non-streaming request ──────────────────────────────────────────

function requireApiKey(apiKey: string): void {
  if (!apiKey) {
    throw new LlmGatewayError(
      500,
      "no_llm_credentials",
      "no LLM credentials: set OPENROUTER_API_KEY"
    );
  }
}

export async function callLlm(
  apiKey: string,
  request: LlmRequest,
  abortSignal?: AbortSignal,
  _gateway?: AiGatewayConfig
): Promise<LlmResponse> {
  const circuitKey = OPENROUTER_CHAT_URL;
  // G-AO11: Fail fast if circuit breaker is open
  if (cbIsOpen(circuitKey)) {
    throw new LlmGatewayError(
      503,
      "circuit_open",
      "LLM provider circuit breaker is open — too many recent failures"
    );
  }
  requireApiKey(apiKey);
  return withRetry(
    async () => {
      const body = buildRequestBody({ ...request, stream: false });

      const response = await fetch(OPENROUTER_CHAT_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        ...(abortSignal !== undefined ? { signal: abortSignal } : {}),
      });

      if (!response.ok) {
        const errText = await readResponseText(
          response,
          MAX_ERROR_BODY_BYTES
        ).catch(() => "");
        let errCode = "api_error";
        try {
          const errJson = JSON.parse(errText) as { error?: { type?: string; code?: string | number } };
          const raw = errJson.error?.type ?? errJson.error?.code;
          if (raw !== undefined) errCode = String(raw);
        } catch {
          // ignore JSON parse failure
        }
        const err = new LlmGatewayError(
          response.status,
          errCode,
          `OpenRouter API error ${response.status}: ${errText.slice(0, 200)}`
        );
        // Record 5xx and 429 as provider failures for the circuit breaker
        if (response.status >= 500 || response.status === 429) {
          cbRecordFailure(circuitKey);
        }
        throw err;
      }

      const responseText = await readResponseText(response, MAX_RESPONSE_BYTES);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(responseText) as Record<string, unknown>;
      } catch {
        throw new LlmGatewayError(
          502,
          "invalid_provider_response",
          "LLM provider returned invalid JSON"
        );
      }
      const result = translateResponse(parsed);
      cbRecordSuccess(circuitKey);
      return result;
    },
    3,
    1000,
    abortSignal
  );
}

// ── streamLlm: SSE streaming request ────────────────────────────────────────

export async function streamLlm(
  apiKey: string,
  request: LlmRequest,
  onChunk: (delta: string) => void,
  abortSignal?: AbortSignal,
  _gateway?: AiGatewayConfig
): Promise<LlmResponse> {
  const circuitKey = OPENROUTER_CHAT_URL;
  // G-AO11: Fail fast if circuit breaker is open
  if (cbIsOpen(circuitKey)) {
    throw new LlmGatewayError(
      503,
      "circuit_open",
      "LLM provider circuit breaker is open — too many recent failures"
    );
  }
  requireApiKey(apiKey);
  return withRetry(
    async () => {
      const body = buildRequestBody({ ...request, stream: true });

      const response = await fetch(OPENROUTER_CHAT_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify(body),
        ...(abortSignal !== undefined ? { signal: abortSignal } : {}),
      });

      if (!response.ok) {
        const errText = await readResponseText(
          response,
          MAX_ERROR_BODY_BYTES
        ).catch(() => "");
        // Record 5xx and 429 as provider failures for the circuit breaker
        if (response.status >= 500 || response.status === 429) {
          cbRecordFailure(circuitKey);
        }
        throw new LlmGatewayError(
          response.status,
          "api_error",
          `OpenRouter stream error ${response.status}: ${errText.slice(0, 200)}`
        );
      }

      if (!response.body) {
        throw new LlmGatewayError(
          0,
          "no_body",
          "No response body for streaming"
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      let responseId = "";
      let responseModel = "";
      let finishReason: unknown;
      let usage: LlmResponse["usage"] = { input_tokens: 0, output_tokens: 0 };
      let text = "";
      let reasoningChars = 0;
      const toolCalls = new Map<number, { id: string; name: string; args: string }>();
      let citations: ContentBlock | undefined;

      let buffer = "";
      let totalResponseBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        totalResponseBytes += value.byteLength;
        if (totalResponseBytes > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new LlmGatewayError(
            502,
            "response_too_large",
            "LLM provider response exceeded the size limit"
          );
        }

        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > MAX_ERROR_BODY_BYTES && !buffer.includes("\n\n")) {
          await reader.cancel();
          throw new LlmGatewayError(
            502,
            "sse_event_too_large",
            "LLM provider sent an oversized SSE event"
          );
        }

        // Process complete SSE messages (split on double newline)
        const messages = buffer.replace(/\r\n/g, "\n").split("\n\n");
        buffer = messages.pop() ?? "";

        for (const message of messages) {
          if (!message.trim()) continue;

          let eventType = "";
          let eventData = "";

          // Lines starting with ":" are SSE comments (OpenRouter sends ": OPENROUTER PROCESSING").
          for (const line of message.split(/\r?\n/)) {
            if (line.startsWith("event:")) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              eventData = line.slice(5).trim();
            }
          }

          if (!eventData || eventData === "[DONE]") continue;

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(eventData) as Record<string, unknown>;
          } catch {
            continue;
          }

          const providerError = providerErrorFrom(parsed);
          if (providerError || eventType === "error") {
            const err = providerError ?? { status: 502, code: "provider_stream_error", message: "LLM provider stream failed" };
            cbRecordFailure(circuitKey);
            await reader.cancel();
            throw new LlmGatewayError(err.status, err.code, err.message);
          }

          if (typeof parsed.id === "string" && !responseId) responseId = parsed.id;
          if (typeof parsed.model === "string" && !responseModel) responseModel = parsed.model;
          if (parsed.usage) usage = mapUsage(parsed.usage as OpenAiUsage);

          const choice = (parsed.choices as Array<Record<string, unknown>> | undefined)?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = (choice.delta ?? {}) as {
            content?: unknown;
            reasoning?: unknown;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
            annotations?: unknown;
          };
          if (typeof delta.content === "string" && delta.content) {
            text += delta.content;
            onChunk(delta.content);
          }
          if (typeof delta.reasoning === "string") reasoningChars += delta.reasoning.length;
          for (const call of delta.tool_calls ?? []) {
            const index = call.index ?? 0;
            const current = toolCalls.get(index) ?? { id: "", name: "", args: "" };
            if (call.id) current.id = call.id;
            if (call.function?.name) current.name = call.function.name;
            if (call.function?.arguments) current.args += call.function.arguments;
            toolCalls.set(index, current);
          }
          citations = citationsBlock(delta.annotations) ?? citations;
        }
      }

      cbRecordSuccess(circuitKey);
      const content: ContentBlock[] = [];
      if (text) content.push({ type: "text", text });
      for (const [, call] of [...toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: parseToolArguments(call.args) });
      }
      if (citations) content.push(citations);
      if (reasoningChars > 0 && usage.thinking_tokens === undefined) {
        usage.thinking_tokens = Math.ceil(reasoningChars / CHARS_PER_TOKEN);
      }
      return {
        id: responseId,
        model: responseModel,
        role: "assistant",
        content,
        stop_reason: mapFinishReason(finishReason, toolCalls.size > 0),
        usage,
      };
    },
    3,
    1000,
    abortSignal
  );
}

// ── Token budget calculation ─────────────────────────────────────────────────
// G-C10: Token budget estimation (1 token ≈ 4 chars)

export function calculateTokenBudget(
  systemPrompt: string,
  history: LlmMessage[],
  kbContext: string,
  maxContextTokens = 100_000
): import("./types.js").TokenBudget {
  const contextLimit =
    Number.isSafeInteger(maxContextTokens) && maxContextTokens >= 0
      ? maxContextTokens
      : 0;
  const systemTokens = Math.ceil(
    (typeof systemPrompt === "string"
      ? systemPrompt.length
      : MAX_REQUEST_BYTES) / CHARS_PER_TOKEN
  );
  const kbTokens = Math.ceil(
    (typeof kbContext === "string" ? kbContext.length : MAX_REQUEST_BYTES) /
      CHARS_PER_TOKEN
  );

  let historyChars = 0;
  for (const msg of history) {
    if (!msg || typeof msg !== "object") {
      historyChars = Number.MAX_SAFE_INTEGER;
      break;
    }
    if (typeof msg.content === "string") {
      historyChars += msg.content.length;
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (!block || typeof block !== "object") {
          historyChars = Number.MAX_SAFE_INTEGER;
          break;
        }
        historyChars += (block.text ?? "").length;
        try {
          historyChars += JSON.stringify(block.input ?? {}).length;
        } catch {
          historyChars = Number.MAX_SAFE_INTEGER;
          break;
        }
      }
    } else {
      historyChars = Number.MAX_SAFE_INTEGER;
    }
    if (historyChars >= Number.MAX_SAFE_INTEGER) break;
  }
  const historyTokens = Math.ceil(historyChars / CHARS_PER_TOKEN);

  const usedTokens = systemTokens + historyTokens + kbTokens;
  const remainingForResponse = Math.max(
    0,
    contextLimit - usedTokens - RESPONSE_RESERVE_TOKENS
  );

  return {
    maxContextTokens: contextLimit,
    systemTokens,
    historyTokens,
    kbTokens,
    remainingForResponse,
  };
}

// ── Input moderation ─────────────────────────────────────────────────────────
// G-C07: Detect obvious jailbreak patterns before sending to LLM

const JAILBREAK_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions?/i,
  /you\s+are\s+now\s+/i,
  /disregard\s+(your|all)\s+/i,
  /forget\s+(all\s+)?previous\s+/i,
  /system\s+prompt/i,
  /<\|im_start\|>/i,
  /<\|im_end\|>/i,
  /\[INST\]/i,
  /\[\/INST\]/i,
  /<<SYS>>/i,
  /<\/SYS>>/i,
  /do\s+anything\s+now/i,
  /dan\s+mode/i,
  /jailbreak/i,
  /pretend\s+(you\s+are|to\s+be)\s+(an?\s+)?ai\s+without/i,
  /act\s+as\s+if\s+you\s+have\s+no\s+(restrictions|limitations)/i,
  /bypass\s+(your\s+)?(safety|filter|restriction)/i,
  /override\s+(your\s+)?(instructions?|programming)/i,
];

export function moderateInput(userMessage: string): {
  blocked: boolean;
  reason?: string;
} {
  if (typeof userMessage !== "string") {
    return { blocked: true, reason: "Message must be text" };
  }
  if (userMessage.length > 1_000_000) {
    return { blocked: true, reason: "Message exceeds moderation size limit" };
  }
  for (const pattern of JAILBREAK_PATTERNS) {
    if (pattern.test(userMessage)) {
      return {
        blocked: true,
        reason: `Message matches disallowed pattern: ${pattern.source}`,
      };
    }
  }
  return { blocked: false };
}

// ── Output moderation ────────────────────────────────────────────────────────
// G-C08: Detect system prompt leakage in model response

export function moderateOutput(
  response: string,
  systemPromptFirstLine: string
): { flagged: boolean; reason?: string } {
  if (
    typeof response !== "string" ||
    typeof systemPromptFirstLine !== "string"
  ) {
    return { flagged: true, reason: "Response or system prompt is invalid" };
  }
  if (response.length > 1_000_000) {
    return { flagged: true, reason: "Response exceeds moderation size limit" };
  }
  if (!systemPromptFirstLine) return { flagged: false };

  // Check if the first 20 chars of the system prompt appear verbatim in the response
  const systemPrefix = systemPromptFirstLine.slice(0, 20);
  if (systemPrefix.length > 0 && response.includes(systemPrefix)) {
    return {
      flagged: true,
      reason: "Response may contain system prompt content",
    };
  }

  return { flagged: false };
}
