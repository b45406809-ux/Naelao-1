/**
 * Canonical AI client factory — spec §15.
 *
 * Every chat/LLM call in Naelao goes DIRECTLY to OpenRouter:
 *   POST https://openrouter.ai/api/v1/chat/completions
 *   Auth: `Authorization: Bearer <key>` — the Space's own (BYOK) OpenRouter key when it has one,
 *         otherwise the platform `OPENROUTER_API_KEY`.
 *   Body: an OpenAI-shaped { model, messages, max_tokens, tools?, provider } where `model` is the
 *         stored Naelao id with the `openrouter/` prefix stripped, and `provider` is the
 *         cheapest-endpoint routing (`OPENROUTER_CHEAPEST_PROVIDER_ROUTING` in billing-core).
 *
 * There is deliberately NO fallback to Cloudflare Workers AI for chat: a hidden `@cf/...` fallback
 * once burned real money during tests that were meant to run on GLM. With no key the call fails
 * fast (`openrouter_key_missing`); Workers AI (`env.AI`) remains only for embeddings, speech and
 * vision, which do not go through this module.
 */

import { withPrivateHosts, OPENROUTER_CHEAPEST_PROVIDER_ROUTING, type OpenRouterProviderRouting } from "@naelao/billing-core";

export interface AIClientContext {
  spaceId: string;
  userId?: string;
  agentId?: string;
  threadId?: string;
  /** Opaque, non-PII run/session token used for provider cache affinity. */
  sessionId?: string;
  model?: string;
  /** Disable semantic caching for real-time conversational calls. */
  skipCache?: boolean;
}

/** Credentials for the OpenRouter chat path. (Name kept for call-site compatibility.) */
export interface GatewayOpts {
  /** The key to use: the Space's BYOK key when it has one, else the platform key. */
  openRouterApiKey?: string;
  /** Additional space-owned OpenRouter keys for controlled failover. */
  openRouterApiKeys?: string[];
  /** True when `openRouterApiKey` is the Space's own key, so a refusal of it is reported as theirs. */
  openRouterOwnKey?: boolean;
}

/** Error code surfaced when no OpenRouter key is available. */
export const OPENROUTER_KEY_MISSING_CODE = "openrouter_key_missing";
export const OPENROUTER_KEY_MISSING_MESSAGE = "OpenRouter API key is not configured";

export const OPENROUTER_CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_PREFIX = "openrouter/";

const MAX_UNIVERSAL_RESPONSE_BYTES = 16 * 1024 * 1024;

async function readBoundedUniversalResponseText(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UNIVERSAL_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error("provider_response_too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_UNIVERSAL_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error("provider_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// ── OpenRouter chat endpoint ──────────────────────────────────────────────────

export function isOpenRouterModel(model: string): boolean {
  return model.startsWith(OPENROUTER_PREFIX);
}

/** The model id OpenRouter expects: the stored id without the `openrouter/` prefix. */
export function openRouterModelId(model: string): string {
  return isOpenRouterModel(model) ? model.slice(OPENROUTER_PREFIX.length) : model;
}

/** Cheapest-provider routing body fields, merged into every OpenRouter chat request. */
export function openRouterChatRouting(): { provider: OpenRouterProviderRouting } {
  const base = OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider;
  return { provider: { ...base, quantizations: [...base.quantizations], preferred_min_throughput: { ...base.preferred_min_throughput }, preferred_max_latency: { ...base.preferred_max_latency } } };
}

/** The chat URL (single endpoint for every model). */
export function openRouterChatUrl(): string {
  return OPENROUTER_CHAT_COMPLETIONS_URL;
}

/** Headers for an OpenRouter chat call. */
export function openRouterChatHeaders(opts: GatewayOpts): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(opts.openRouterApiKey ? { authorization: `Bearer ${opts.openRouterApiKey}` } : {}),
  };
}

/** Whether an LLM call can authenticate: it needs an OpenRouter key, nothing else will do. */
export function canAuthenticateLlm(opts: GatewayOpts): boolean {
  return Boolean(opts.openRouterApiKey);
}

/** The fail-fast result for a missing key. */
export function openRouterKeyMissingError(): { error_code: string; message: string } {
  return { error_code: OPENROUTER_KEY_MISSING_CODE, message: OPENROUTER_KEY_MISSING_MESSAGE };
}

/** The single credential field every chat model uses. */
export function byokKeyFieldForModel(model: string): keyof GatewayOpts | null {
  return isOpenRouterModel(model) ? "openRouterApiKey" : null;
}

/** Provider slug -> credential field for BYOK (`llm-byok:{slug}`); OpenRouter is the only provider. */
export const BYOK_PROVIDER_KEY_FIELD: Record<string, keyof GatewayOpts> = {
  openrouter: "openRouterApiKey",
};

export function byokProviderForModel(model: string): string | null {
  return isOpenRouterModel(model) ? "openrouter" : null;
}

/** Does this model route through a keyed OpenRouter call? (Name kept for call-site compatibility.) */
export function isCompatProviderModel(model: string): boolean {
  return isOpenRouterModel(model);
}

/** BYOK credentials are an explicit payer boundary. A BYOK primary model never inherits a
 * platform-paid cross-provider fallback chain; provider failures must stay visible. */
export function authorizedFailoversForModel<T>(model: string, fallbacks: readonly T[] | undefined): T[] {
  return byokKeyFieldForModel(model) ? [] : Array.from(fallbacks ?? []);
}

// ── Structured tool calling ───────────────────────────────────────────────────
// Asking a model for JSON in prose and regex-extracting it is the least reliable way to get
// structured output (published production figures put prompted-JSON parsing around 70-85%
// action success vs 95-99% for native structured output/tool calling; weaker open models fare
// worse still). That gap matters most exactly where we want it least: on the cheap Workers AI
// models a free-tier business runs on. So the reasoner declares its action space as real tools
// and reads a real tool call back — falling back to the old text-JSON parse only when a provider
// returns prose anyway, so this is strictly additive robustness, never a new failure mode.

/** A provider-agnostic tool declaration, rendered to the wire shape by toolsWire. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments (object type). */
  parameters: Record<string, unknown>;
}

/** A tool call parsed back out of any provider's own response shape. */
export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/** Provider assistant turn kept only in the in-memory reasoner while a tool loop is active.
 * Includes opaque OpenRouter reasoning blocks verbatim so the next Chat Completions request can
 * continue the provider's reasoning context. It must never be written to traces or user messages. */
export type ProviderAssistantMessage = Record<string, unknown> & { role: "assistant"; content: unknown };

function preserveAssistantMessage(message: Record<string, unknown> | undefined): ProviderAssistantMessage | undefined {
  if (!message || (!Array.isArray(message.tool_calls) && !Array.isArray(message.reasoning_details)
    && typeof message.reasoning !== "string" && typeof message.reasoning_content !== "string")) return undefined;
  const preserved: Record<string, unknown> = { role: "assistant", content: null };
  for (const key of ["content", "tool_calls", "reasoning", "reasoning_content", "reasoning_details"] as const) {
    if (Object.prototype.hasOwnProperty.call(message, key)) preserved[key] = message[key];
  }
  return preserved as ProviderAssistantMessage;
}

/** Translate a ToolSpec list into the AI REST API's tool wire shape (OpenAI-compatible — the
 *  single schema the new endpoint accepts for every model, Workers AI and third-party alike). */
function toolsWire(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** One (model, apiKey) pair in a failover chain. */
export interface FailoverModel {
  model: string;
  apiKey: string;
}

/** A chosen reasoning-effort level, ready to wire into the request body per the model's own
 *  ReasoningParamShape (packages/billing-core's MODEL_CAPABILITIES — see that file's header for
 *  what's actually confirmed vs. inferred per model). */
export interface ReasoningRequest {
  param: "reasoning_effort" | "kimi_thinking" | "openrouter_reasoning";
  level: string;
}

/**
 * Build the OpenAI-shaped request body for OpenRouter's /chat/completions. `query.model` must
 * already be the bare OpenRouter id (see openRouterModelId). The cheapest-provider routing object
 * is always included. `fallbacks` is accepted for call-site compatibility but never encoded:
 * there is no cross-provider failover and no Workers AI fallback.
 */
export function buildUniversalBody(opts: {
  ctx: AIClientContext;
  query: {
    model: string;
    max_tokens: number;
    system: string;
    messages: Array<{ role: string; content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> }>;
  };
  /** No longer encoded into the body — see the note above. */
  fallbacks?: FailoverModel[];
  /** Declared action space, sent as real tools so the model returns a schema-constrained call
   *  instead of prose we have to regex. */
  tools?: ToolSpec[];
  /** `auto` lets the model answer normally when no terminal action is required. */
  toolChoice?: "required" | "auto" | "none";
  /** Set only for a model whose MODEL_CAPABILITIES entry supports it; absent means "send nothing
   *  reasoning-related" (the model either doesn't support it or the caller didn't choose a level). */
  reasoning?: ReasoningRequest;
  /**
   * Retry mode for providers whose OpenAI compatibility layer rejects an optional field. The
   * required chat payload remains intact, while tools/reasoning/stream usage hints are omitted so
   * a provider can still answer in the JSON protocol carried by the system prompt.
   */
  compatibilityMode?: "minimal";
  /**
   * Ask the provider to stream the reply back as Server-Sent Events instead of returning it whole.
   *
   * This is what makes the agent's own text arrive AS it is generated rather than only once the
   * whole reasoning call has finished — the difference between a chat that sits silent for eight
   * seconds and one you can watch think. `stream_options.include_usage` is set alongside it
   * because a streamed OpenAI-compatible response otherwise omits token usage entirely, and the
   * loop's budget accounting (and per-run billing) depends on real numbers, not estimates.
   */
  stream?: boolean;
  /** OpenRouter provider routing; defaults to the cheapest-provider routing. */
  providerRouting?: { provider: OpenRouterProviderRouting };
  /** Ask the provider for a JSON object reply. Only set when the model's catalog entry declares
   *  `response_format`/`structured_outputs` support; ignored in minimal compatibility mode. */
  responseFormat?: { type: "json_object" };
}): string {
  const { query, tools, reasoning } = opts;
  const minimal = opts.compatibilityMode === "minimal";
  return JSON.stringify(withPrivateHosts({
    model: query.model,
    max_tokens: query.max_tokens,
    ...(opts.ctx.sessionId ? { user: opts.ctx.sessionId.slice(0, 128), session_id: opts.ctx.sessionId.slice(0, 128) } : {}),
    messages: [...(query.system ? [{ role: "system", content: query.system }] : []), ...query.messages],
    // Keep the declared action tools on compatibility retries. Removing them leaves the model
    // with prompt prose only, which makes native actions such as AskUser impossible even though
    // the planner was instructed to use them. The retry drops optional reasoning/stream metadata
    // below; the action schema is part of the required planner protocol.
    ...(tools && tools.length > 0 ? { tools: toolsWire(tools), tool_choice: opts.toolChoice ?? "required" } : {}),
    ...(!minimal && reasoning?.param === "reasoning_effort" ? { reasoning_effort: reasoning.level } : {}),
    ...(!minimal && reasoning?.param === "kimi_thinking" ? { chat_template_kwargs: { thinking: reasoning.level === "on" } } : {}),
    ...(!minimal && reasoning?.param === "openrouter_reasoning" ? { reasoning: reasoning.level === "light" ? { effort: "low" } : { enabled: true } } : {}),
    ...(!minimal && opts.responseFormat ? { response_format: opts.responseFormat } : {}),
    ...(opts.stream ? { stream: true, ...(!minimal ? { stream_options: { include_usage: true } } : {}) } : {}),
    // OpenRouter usage accounting: puts the served endpoint's real charge in usage.cost.
    ...(!minimal ? { usage: { include: true } } : {}),
    ...(opts.providerRouting ?? openRouterChatRouting()),
  }));
}

/**
 * Read a JSON string value out of a buffer that may be TRUNCATED partway through it.
 *
 * A streamed tool call arrives as JSON fragments — `{"say":"Let me ch` — so `JSON.parse` cannot be
 * used until the very last chunk, which would defeat the entire point of streaming. This walks the
 * buffer by hand and returns whatever of `key`'s value has arrived so far, unescaped, whether or
 * not the closing quote has been seen yet. Returns undefined when the key hasn't appeared yet (as
 * opposed to "" — the key present with an empty value so far), so a caller can tell "not started"
 * from "started, still empty".
 */
export function partialJsonString(buffer: string, key: string): string | undefined {
  const needle = `"${key}"`;
  const k = buffer.indexOf(needle);
  if (k === -1) return undefined;
  let i = k + needle.length;
  while (i < buffer.length && /\s/.test(buffer[i]!)) i++;
  if (buffer[i] !== ":") return undefined;
  i++;
  while (i < buffer.length && /\s/.test(buffer[i]!)) i++;
  // The value hasn't started arriving yet, or isn't a string at all.
  if (i >= buffer.length) return undefined;
  if (buffer[i] !== '"') return undefined;
  i++;
  let out = "";
  while (i < buffer.length) {
    const ch = buffer[i]!;
    if (ch === "\\") {
      const nxt = buffer[i + 1];
      // A backslash as the very last character means the escape itself is mid-flight: stop here
      // rather than emitting a lone backslash that will be replaced a chunk later.
      if (nxt === undefined) return out;
      switch (nxt) {
        case "n": out += "\n"; break;
        case "t": out += "\t"; break;
        case "r": out += "\r"; break;
        case "b": out += "\b"; break;
        case "f": out += "\f"; break;
        case '"': out += '"'; break;
        case "\\": out += "\\"; break;
        case "/": out += "/"; break;
        case "u": {
          const hex = buffer.slice(i + 2, i + 6);
          if (hex.length < 4) return out; // \uXXXX still arriving
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          break;
        }
        default: out += nxt;
      }
      i += 2;
      continue;
    }
    if (ch === '"') return out; // closing quote — the value is complete
    out += ch;
    i++;
  }
  return out; // still open: this is the growing partial
}

/** What one streamed chunk has accumulated SO FAR — handed to the caller's onChunk on every
 *  update, so a UI can render text as it is generated rather than after the fact. */
/** Token usage, plus the dollar cost OpenRouter reports for the endpoint that actually served the
 *  call (`usage.cost`). Billing prefers that cost: the provider is chosen per request, so no
 *  catalog price matches what was charged. */
export interface ProviderUsage { input_tokens: number; output_tokens: number; cached_input_tokens?: number; cost_usd?: number; generation_id?: string }

function validGenerationId(value: unknown): string | undefined {
  return typeof value === "string" && /^gen-[A-Za-z0-9-]{1,124}$/.test(value) ? value : undefined;
}

function generationUsage(value: unknown): { generation_id?: string } {
  const generationId = validGenerationId(value);
  return generationId ? { generation_id: generationId } : {};
}

function withGenerationHeader<T extends { usage: ProviderUsage | undefined }>(result: T, value: unknown): T {
  const generationId = validGenerationId(value);
  if (!generationId) return result;
  return { ...result, usage: { ...(result.usage ?? { input_tokens: 0, output_tokens: 0 }), generation_id: generationId } };
}

function providerCachedInputTokens(u: unknown): { cached_input_tokens?: number } {
  if (!u || typeof u !== "object") return {};
  const usage = u as Record<string, unknown>;
  const inputTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : usage.input_tokens;
  for (const detail of [usage.prompt_tokens_details, usage.input_tokens_details]) {
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    const cached = (detail as Record<string, unknown>).cached_tokens;
    if (typeof cached === "number" && Number.isSafeInteger(cached) && cached >= 0
      && typeof inputTokens === "number" && cached <= inputTokens) return { cached_input_tokens: cached };
  }
  return {};
}

function providerCost(u: unknown): { cost_usd?: number } {
  const cost = (u as { cost?: unknown } | undefined)?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost < 1_000 ? { cost_usd: cost } : {};
}

function providerName(value: unknown): { provider?: string } {
  return typeof value === "string" && value ? { provider: value.slice(0, 80) } : {};
}

export interface StreamProgress {
  /** Plain assistant text accumulated so far (prose outside any tool call). */
  text: string;
  /** The tool the model is calling, once its name has arrived. */
  toolName?: string;
  /** That tool's arguments as raw, possibly-incomplete JSON — read with partialJsonString. */
  toolArguments: string;
}

/**
 * Consume an OpenAI-compatible SSE stream and return the SAME normalized shape
 * `normalizeUniversalResponse` produces for a non-streamed reply, calling `onChunk` as content
 * arrives.
 *
 * Deliberately reconstructs a whole response rather than exposing the raw stream: every caller
 * still wants one decision at the end, and keeping the streamed and non-streamed paths converging
 * on one shape is what stops them drifting apart. A stream that dies mid-flight yields whatever
 * arrived (the caller's own error handling then treats an empty result as a failed turn), which is
 * strictly better than throwing away a nearly-complete reply.
 */
/** Only one decision runs per turn. When the model fans the same file tool out over several
 *  paths in parallel, keep them all as `paths` (Read accepts several files) rather than silently
 *  dropping every call after the first. */
export function mergeParallelPaths(name: string, args: Record<string, unknown>, others: Array<{ name: string; args: string }>): Record<string, unknown> {
  if (typeof args["path"] !== "string" || !others.length) return args;
  const paths = [args["path"] as string];
  for (const other of others) {
    if (other.name && other.name !== name) continue;
    try {
      const parsed = JSON.parse(other.args || "{}") as Record<string, unknown>;
      if (typeof parsed["path"] === "string" && !paths.includes(parsed["path"])) paths.push(parsed["path"]);
    } catch { /* an unreadable extra call is just not merged */ }
  }
  return paths.length > 1 ? { ...args, paths } : args;
}

export async function parseUniversalStream(
  resp: Response,
  onChunk?: (progress: StreamProgress) => void
): Promise<{
  text: string;
  usage: ProviderUsage | undefined;
  toolCall?: ToolCall;
  thinking?: string;
  assistantMessage?: ProviderAssistantMessage;
  /**
   * A provider error delivered PART WAY THROUGH an otherwise-200 stream.
   *
   * This is not a theoretical case. A run in production replied to a person with the literal text
   * `{"` — the model had emitted one token, the provider then sent an error frame, and because
   * nothing looked for it the truncated fragment was returned as though the call had succeeded.
   * An error arriving mid-stream has to be louder than the partial output it interrupts, or a
   * failure is silently rendered as an answer.
   */
  error?: string;
  /** The upstream provider OpenRouter says served the call. */
  provider?: string;
}> {
  const body = resp.body;
  const progress: StreamProgress = { text: "", toolArguments: "" };
  let firstCallIndex: number | undefined;
  const otherCalls = new Map<number, { name: string; args: string }>();
  let thinking = "";
  const reasoningFields: { reasoning: string; reasoning_content: string } = { reasoning: "", reasoning_content: "" };
  const reasoningDetails = new Map<string, Record<string, unknown>>();
  let unkeyedReasoningDetailCounter = 0;
  const providerToolCalls = new Map<number, { id?: string; type?: string; name: string; arguments: string }>();
  let streamError: string | undefined;
  let provider: string | undefined;
  let usage: ProviderUsage | undefined;
  let generationId = validGenerationId(resp.headers.get("x-generation-id"));
  if (!body) return { text: "", usage: undefined };

  // Asking for a stream is a request, not a guarantee. A provider (or a gateway in front of it)
  // may answer a `stream:true` request with an ordinary JSON body, and reading that as SSE finds
  // no `data:` frames at all — yielding an empty reply, which the loop can only report as a failed
  // turn. That would silently break every interactive run against any provider that behaves this
  // way, so honour what actually came back rather than what was asked for.
  if (!(resp.headers.get("content-type") ?? "").includes("text/event-stream")) {
    try {
      return withGenerationHeader(normalizeUniversalResponse(JSON.parse(await readBoundedUniversalResponseText(resp))), generationId);
    } catch (error) {
      if (error instanceof Error && error.message === "provider_response_too_large") {
        return { text: "", usage: undefined, error: "provider_response_too_large" };
      }
      return { text: "", usage: undefined };
    }
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  /** Everything read, kept for the salvage path below — a stream LABELLED as SSE that turns out to
   *  carry a plain JSON body would otherwise be indistinguishable from an empty reply. */
  let raw = "";
  let totalResponseBytes = 0;

  const handleEvent = (raw: string): void => {
    const line = raw.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return; // a malformed frame must never abort a stream that is otherwise fine
    }
    // Every provider signals a mid-stream failure differently in the detail, but all of them put
    // it under `error` — as an object with a message, or as a bare string.
    const errField = evt["error"];
    if (errField) {
      const msg = typeof errField === "string"
        ? errField
        : (errField as { message?: string })?.message ?? JSON.stringify(errField);
      streamError = String(msg).slice(0, 300);
    }
    generationId ??= validGenerationId(evt["id"] ?? evt["generation_id"]);
    provider ??= providerName(evt["provider"]).provider;
    const u = evt["usage"] as { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number; prompt_tokens_details?: unknown; input_tokens_details?: unknown } | undefined;
    if (u) {
      usage = {
        input_tokens: u.prompt_tokens ?? u.input_tokens ?? 0,
        output_tokens: u.completion_tokens ?? u.output_tokens ?? 0,
        ...providerCachedInputTokens(u),
        ...providerCost(u),
        ...(generationId ? { generation_id: generationId } : {}),
      };
    }
    const choice = (evt["choices"] as Array<Record<string, unknown>> | undefined)?.[0];
    const delta = choice?.["delta"] as Record<string, unknown> | undefined;
    if (!delta) return;

    let changed = false;
    if (typeof delta["content"] === "string" && delta["content"]) {
      progress.text += delta["content"] as string;
      changed = true;
    }
    // Reasoning models stream chain-of-thought on a separate field, and the two names in the wild
    // are `reasoning` and `reasoning_content` (see normalizeUniversalResponse's own note — a real
    // captured payload carried BOTH, with `reasoning` the fuller of the two).
    for (const key of ["reasoning", "reasoning_content"] as const) {
      if (typeof delta[key] === "string" && delta[key]) {
        reasoningFields[key] += delta[key] as string;
        thinking += delta[key] as string;
      }
    }
    const details = delta["reasoning_details"];
    if (Array.isArray(details)) {
      for (const [position, rawDetail] of details.entries()) {
        if (!rawDetail || typeof rawDetail !== "object" || Array.isArray(rawDetail)) continue;
        const detail = rawDetail as Record<string, unknown>;
        // `index` is optional in OpenRouter's streaming shape. Use the stable detail id where
        // available, and the within-delta position as a final fallback, so fragments without an
        // index are accumulated into the same block instead of becoming duplicate blocks.
        const key = typeof detail.id === "string"
          ? `id:${detail.id}`
          : typeof detail.index === "number"
            ? `index:${detail.index}`
            // Without either stable identifier, it is not safe to merge on a per-delta array
            // position: a sparse later delta's position 0 can be a different reasoning block.
            // Keep each such fragment as a distinct ordered block instead.
            : `unkeyed:${unkeyedReasoningDetailCounter++}:${position}`;
        const combined = reasoningDetails.get(key) ?? {};
        for (const [key, value] of Object.entries(detail)) {
          if (typeof value === "string" && typeof combined[key] === "string" && key !== "type" && key !== "id") {
            combined[key] = `${combined[key]}${value}`;
          } else combined[key] = value;
        }
        reasoningDetails.set(key, combined);
      }
    }
    // Each delta names its call by `index`. Parallel calls (two Reads at once) used to be glued
    // into one argument string — `{"path":"a"}{"path":"b"}` — which failed to parse, so the call
    // arrived with no arguments and the model resent it until the run stalled (staging).
    for (const call of (delta["tool_calls"] as Array<Record<string, unknown>> | undefined) ?? []) {
      const fn = call?.["function"] as Record<string, unknown> | undefined;
      if (!fn) continue;
      const index = typeof call["index"] === "number" ? call["index"] as number : firstCallIndex ?? 0;
      const providerCall = providerToolCalls.get(index) ?? { name: "", arguments: "" };
      if (typeof call.id === "string" && call.id) providerCall.id = call.id;
      if (typeof call.type === "string" && call.type) providerCall.type = call.type;
      if (typeof fn["name"] === "string" && fn["name"]) providerCall.name = fn["name"] as string;
      if (typeof fn["arguments"] === "string") providerCall.arguments += fn["arguments"] as string;
      providerToolCalls.set(index, providerCall);
      firstCallIndex ??= index;
      if (index !== firstCallIndex) {
        const other = otherCalls.get(index) ?? { name: "", args: "" };
        if (typeof fn["name"] === "string" && fn["name"]) other.name = fn["name"] as string;
        if (typeof fn["arguments"] === "string") other.args += fn["arguments"] as string;
        otherCalls.set(index, other);
        continue;
      }
      if (typeof fn["name"] === "string" && fn["name"]) {
        progress.toolName = fn["name"] as string;
        changed = true;
      }
      if (typeof fn["arguments"] === "string" && fn["arguments"]) {
        progress.toolArguments += fn["arguments"] as string;
        changed = true;
      }
    }
    if (changed && onChunk) {
      try { onChunk({ ...progress }); } catch { /* a throwing consumer never breaks the stream */ }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalResponseBytes += value.byteLength;
      if (totalResponseBytes > MAX_UNIVERSAL_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error("provider_response_too_large");
      }
      const chunk = decoder.decode(value, { stream: true });
      raw += chunk;
      buffered += chunk;
      // SSE frames are separated by a blank line; a frame may span several network chunks.
      let sep = buffered.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffered.slice(0, sep);
        buffered = buffered.slice(sep + 2);
        for (const l of frame.split("\n")) handleEvent(l);
        sep = buffered.indexOf("\n\n");
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === "provider_response_too_large") throw error;
    // A dropped stream keeps whatever arrived — see this function's own doc.
  } finally {
    // Flush the tail in `finally`, not on the success path only: a stream that dies can leave a
    // complete `data:` line in the buffer that simply never got its terminating blank line, and
    // discarding it would throw away a frame that actually arrived. A genuinely truncated frame
    // is malformed JSON and handleEvent ignores it, so this can only ever recover, never corrupt.
    try {
      for (const l of buffered.split("\n")) handleEvent(l);
    } catch { /* a tail that can't be parsed is simply not there */ }
    try { reader.releaseLock(); } catch { /* already released */ }
  }

  // Salvage: SSE content-type, but not a single frame parsed out of a non-empty body. The most
  // likely explanation by far is a whole JSON response mislabelled as a stream, and reporting an
  // empty turn when a perfectly good reply is sitting in the buffer would be the worse mistake.
  if (!progress.toolName && !progress.text && raw.trim().startsWith("{")) {
    try {
      return withGenerationHeader(normalizeUniversalResponse(JSON.parse(raw)), generationId);
    } catch {
      /* genuinely unusable — fall through to the empty result below */
    }
  }

  let toolCall: ToolCall | undefined;
  if (progress.toolName) {
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(progress.toolArguments || "{}");
      if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
    } catch {
      // Truncated arguments: salvage the string fields we can still read, so a stream that died
      // one byte short of valid JSON still yields a usable decision instead of none at all.
      for (const key of ["name", "text", "reason", "say", "code", "path", "pattern", "commands", "task", "doing"]) {
        const v = partialJsonString(progress.toolArguments, key);
        if (v !== undefined) args[key] = v;
      }
    }
    toolCall = { name: progress.toolName, arguments: mergeParallelPaths(progress.toolName, args, [...otherCalls.values()]) };
  }

  // Map iteration retains first-seen order. When all blocks carry the protocol's optional index,
  // sort by it so out-of-order SSE arrival cannot reorder the provider's canonical block sequence.
  const collectedDetails = [...reasoningDetails.values()];
  const streamedDetails = collectedDetails.every((detail) => typeof detail.index === "number")
    ? collectedDetails.sort((a, b) => Number(a.index) - Number(b.index))
    : collectedDetails;
  const hasReasoningContext = streamedDetails.length > 0 || Boolean(thinking);
  const assistantMessage = hasReasoningContext
    ? preserveAssistantMessage({
        role: "assistant",
        content: progress.text || null,
        ...(providerToolCalls.size ? {
          tool_calls: [...providerToolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => ({
            ...(call.id ? { id: call.id } : {}),
            type: call.type ?? "function",
            function: { ...(call.name ? { name: call.name } : {}), arguments: call.arguments },
          })),
        } : {}),
        ...(streamedDetails.length ? { reasoning_details: streamedDetails } : {}),
        ...(reasoningFields.reasoning ? { reasoning: reasoningFields.reasoning } : {}),
        ...(reasoningFields.reasoning_content ? { reasoning_content: reasoningFields.reasoning_content } : {}),
      })
    : undefined;

  if (!usage && generationId) usage = { input_tokens: 0, output_tokens: 0, generation_id: generationId };
  return {
    text: progress.text,
    usage,
    ...(toolCall ? { toolCall } : {}),
    ...(thinking ? { thinking } : {}),
    ...(assistantMessage ? { assistantMessage } : {}),
    ...(streamError ? { error: streamError } : {}),
    ...(provider ? { provider } : {}),
  };
}

/**
 * Normalize an OpenRouter (OpenAI-compatible) response body; tolerant of a few other shapes.
 * Anthropic-style format: { content: [{ type: "text", text: "..." }], usage: { ... } }
 * OpenAI format: { choices: [{ message: { content: "..." } }], usage: { ... } }
 * Returns a stable { text, usage } so callers don't need to know which provider fired.
 */
export function normalizeUniversalResponse(data: unknown): {
  text: string;
  usage: ProviderUsage | undefined;
  /** The first tool call the model made, when it made one. Callers that declared a tool set
   *  should prefer this over parsing `text` — see the ToolSpec block above for why. */
  toolCall?: ToolCall;
  /** A reasoning-capable model's chain-of-thought, when it returned one (see MODEL_CAPABILITIES'
   *  own doc header for which models this applies to and the field-name caveat for Kimi). Absent
   *  for every model that doesn't report one — never fabricated from `text`. */
  thinking?: string;
  assistantMessage?: ProviderAssistantMessage;
  /** The upstream provider OpenRouter says served the call. */
  provider?: string;
} {
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;

    // Anthropic native format
    if (Array.isArray(d["content"])) {
      const blocks = d["content"] as Array<{ type?: string; text?: string; name?: string; input?: unknown }>;
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const toolUse = blocks.find((b) => b.type === "tool_use");
      const u = d["usage"] as { input_tokens?: number; output_tokens?: number } | undefined;
      return {
        text,
        usage: u ? { input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, ...generationUsage(d["id"]) } : undefined,
        ...(toolUse?.name
          ? { toolCall: { name: toolUse.name, arguments: (toolUse.input as Record<string, unknown>) ?? {} } }
          : {}),
      };
    }

    // Workers AI native format (via Universal Endpoint). Note tool_calls can be present with a
    // NULL `response` — so this branch must be reachable without a string response, which is why
    // the tool_calls check comes before the `typeof response === "string"` guard.
    const result = d["result"] as Record<string, unknown> | undefined;
    if (result && (typeof result["response"] === "string" || Array.isArray(result["tool_calls"]))) {
      const u = result["usage"] as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      // Workers AI returns already-parsed objects in `arguments`, unlike OpenAI's JSON string.
      const wc = (result["tool_calls"] as Array<{ name?: string; arguments?: unknown }> | undefined)?.[0];
      // A real captured payload (reasoner-tool-calling.test.ts's gpt-oss-120b fixture) shows a
      // model can send BOTH fields at once — `reasoning` the fuller chain-of-thought,
      // `reasoning_content` a shorter one — so `reasoning` is checked first; Kimi K2.6 only ever
      // sets `reasoning` (its own documented deviation, no `reasoning_content` at all), so this
      // order serves both cases.
      const thinking = firstNonEmptyString(result["reasoning"], result["reasoning_content"]);
      return {
        text: typeof result["response"] === "string" ? result["response"] : "",
        usage: u
          ? { input_tokens: u.prompt_tokens ?? 0, output_tokens: u.completion_tokens ?? 0, ...providerCost(u), ...generationUsage(d["id"]) }
          : undefined,
        ...(wc?.name ? { toolCall: { name: wc.name, arguments: coerceArgs(wc.arguments) } } : {}),
        ...(thinking ? { thinking } : {}),
      };
    }

    // OpenAI native format
    const choices = d["choices"] as Array<{
      message?: {
        content?: string;
        reasoning_content?: string;
        reasoning?: string;
        reasoning_details?: unknown[];
        tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
        [key: string]: unknown;
      };
    }> | undefined;
    if (Array.isArray(choices) && choices.length > 0) {
      const message = choices[0]?.message;
      const u = d["usage"] as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: unknown; input_tokens_details?: unknown } | undefined;
      const fn = message?.tool_calls?.[0]?.function;
      const assistantMessage = preserveAssistantMessage(message as Record<string, unknown> | undefined);
      // Same field-preference order as the Workers AI branch above — see that comment.
      const thinking = firstNonEmptyString(message?.reasoning, message?.reasoning_content);
      return {
        text: message?.content ?? "",
        usage: u
          ? { input_tokens: u.prompt_tokens ?? 0, output_tokens: u.completion_tokens ?? 0, ...providerCachedInputTokens(u), ...providerCost(u), ...generationUsage(d["id"]) }
          : undefined,
        ...(fn?.name ? { toolCall: { name: fn.name, arguments: mergeParallelPaths(fn.name, coerceArgs(fn.arguments),
          (message?.tool_calls ?? []).slice(1).map((c) => ({ name: c.function?.name ?? "", args: typeof c.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {}) }))) } } : {}),
        ...(thinking ? { thinking } : {}),
        ...(assistantMessage ? { assistantMessage } : {}),
        ...providerName(d["provider"]),
      };
    }
  }
  return { text: "", usage: undefined };
}

/** The first argument that is a non-empty string, or undefined. Small helper for the
 *  reasoning_content/reasoning field-name ambiguity above — never fabricates a value. */
function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const v of values) {
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

/** Tool arguments arrive as an object (Anthropic, Workers AI) or a JSON string (OpenAI). Normalize
 *  both, and never throw on malformed JSON — an unparseable argument set is an empty one, which
 *  the caller's own validation then rejects with a real reason. */
function coerceArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch { /* fall through to {} */ }
  }
  return {};
}

/**
 * A plain single-turn completion over OpenRouter (no tools, no streaming) for small host-owned
 * jobs such as project-journal compaction. Fails fast with `openrouter_key_missing` when no key is
 * available; it never falls back to another provider.
 */
export async function openRouterComplete(opts: {
  apiKey: string | undefined;
  model: string;
  prompt: string;
  system?: string;
  maxTokens?: number;
  /** Thinking counts against `maxTokens`: a short reply limit needs light thinking or the text can come back empty. */
  lightThinking?: boolean;
  fetcher?: typeof globalThis.fetch;
  providerRouting?: Parameters<typeof buildUniversalBody>[0]["providerRouting"];
}): Promise<{ text: string; input_tokens: number; output_tokens: number; tokens_used: number; cost_usd?: number }> {
  if (!opts.apiKey) throw new Error(OPENROUTER_KEY_MISSING_CODE);
  const doFetch = opts.fetcher ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const resp = await doFetch(OPENROUTER_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: openRouterChatHeaders({ openRouterApiKey: opts.apiKey }),
    body: buildUniversalBody({
      ctx: { spaceId: "host-completion" },
      query: { model: openRouterModelId(opts.model), max_tokens: opts.maxTokens ?? 512, system: opts.system ?? "", messages: [{ role: "user", content: opts.prompt }] },
      ...(opts.providerRouting ? { providerRouting: opts.providerRouting } : {}),
      ...(opts.lightThinking ? { reasoning: { param: "openrouter_reasoning", level: "light" } } : {}),
    }),
  });
  if (!resp.ok) throw new Error(`openrouter_error:${resp.status}`);
  const normalized = normalizeUniversalResponse(await resp.json());
  const input = normalized.usage?.input_tokens ?? 0;
  const output = normalized.usage?.output_tokens ?? 0;
  const cost = normalized.usage?.cost_usd;
  return { text: normalized.text, input_tokens: input, output_tokens: output, tokens_used: input + output,
    ...(cost !== undefined ? { cost_usd: cost } : {}) };
}
