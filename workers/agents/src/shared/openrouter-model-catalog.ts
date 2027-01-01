import { GLM_5_3_FLASH_MODEL, isPlanCatalogModel, modelWithPrivateHost, planModelReadsImages } from "@naelao/billing-core";
import { validatePriceSchedule, type PriceSchedule, type PriceTier } from "@naelao/billing-core";

/** Bounded OpenRouter key validation and public catalog adapter. Catalog membership is a
 * candidate list only: it does not prove that a particular key can invoke every listed model. */
/** Scores OpenRouter publishes with its model list (Artificial Analysis, 0-100). A missing field is unknown. */
export interface PublishedScores { general?: number; coding?: number; toolUse?: number }

function publishedScores(value: unknown): PublishedScores | undefined {
  const raw = (value as { artificial_analysis?: Record<string, unknown> } | null | undefined)?.artificial_analysis;
  const score = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
  const scores = Object.fromEntries(Object.entries({ general: score(raw?.["intelligence_index"]),
    coding: score(raw?.["coding_index"]) ?? score(raw?.["coding_agent_index"]), toolUse: score(raw?.["agentic_index"]) })
    .filter(([, n]) => n !== undefined)) as PublishedScores;
  return Object.keys(scores).length ? scores : undefined;
}

export interface OpenRouterModelCandidate {
  publishedScores?: PublishedScores;
  id: string;
  model: string;
  name: string;
  /** Provider/OpenRouter model-card summary; informational only and never used as policy. */
  description?: string;
  /** Model-card publication timestamp when supplied by OpenRouter. */
  createdAt?: number;
  contextLength?: number;
  promptPriceUsdPerToken?: number;
  completionPriceUsdPerToken?: number;
  /** Input-tiered prices resolved for one instant (catalog evidence); absent when the catalog's pricing could not be read safely. */
  priceSchedule?: PriceSchedule;
  inputModalities?: string[];
  outputModalities?: string[];
  /** Provider-declared request features. This is catalog evidence, not proof of key entitlement. */
  supportedParameters?: string[];
  /** Timestamp when the public catalog snapshot was retrieved; emitted only by the live adapter. */
  catalogObservedAt?: string;
  /**
   * Who pays for calls to this model, decided once at admission (`resolveOpenRouterPayer`). Absent
   * means the Space's own BYOK key (the pre-catalog behaviour). `platform` is set only by
   * `platformCandidateForModel`, from the plan-catalog price snapshot, never from a live catalog.
   */
  payer?: "platform" | "byok";
  /** Plan tier the platform payer was admitted under; the Agent DO re-checks the claim with it. */
  payerPlan?: string;
}

/** A guest-model fallback must preserve the admitted planner contract and be strictly cheaper
 *  on at least one token rate. Unknown/stale evidence never authorizes an automatic switch. */
export function isCheaperCompatiblePlannerFallback(
  primary: OpenRouterModelCandidate | undefined,
  fallback: OpenRouterModelCandidate | undefined,
  now = Date.now(),
): fallback is OpenRouterModelCandidate {
  if (!primary || !fallback || primary.model === fallback.model || !isOpenRouterPlannerCandidate(primary, now) || !isOpenRouterPlannerCandidate(fallback, now)) return false;
  if (primary.payer !== fallback.payer || primary.payerPlan !== fallback.payerPlan) return false;
  if ((fallback.contextLength ?? 0) < (primary.contextLength ?? 0)) return false;
  const input = primary.promptPriceUsdPerToken;
  const output = primary.completionPriceUsdPerToken;
  const fallbackInput = fallback.promptPriceUsdPerToken;
  const fallbackOutput = fallback.completionPriceUsdPerToken;
  if (input === undefined || output === undefined || fallbackInput === undefined || fallbackOutput === undefined ||
      !Number.isFinite(input) || !Number.isFinite(output) || !Number.isFinite(fallbackInput) || !Number.isFinite(fallbackOutput) ||
      input < 0 || output < 0 || fallbackInput < 0 || fallbackOutput < 0) return false;
  return fallbackInput <= input && fallbackOutput <= output && (fallbackInput < input || fallbackOutput < output);
}

export type ModelModality = "text" | "image" | "audio" | "video" | "speech";
export interface NormalizedModelCapabilities {
  source: "openrouter_public_catalog";
  observedAt: string | null;
  fresh: boolean;
  input: ReadonlySet<ModelModality>;
  output: ReadonlySet<ModelModality>;
  tools: boolean | null;
  contextTokens: number | null;
  inputUsdPerToken: number | null;
  outputUsdPerToken: number | null;
}

/** Convert sparse provider metadata into one explicit capability view. Missing fields stay
 * unknown; this adapter never infers media/tool support from the model name. */
export function normalizeOpenRouterCapabilities(candidate: OpenRouterModelCandidate, now = Date.now()): NormalizedModelCapabilities {
  const observed = candidate.catalogObservedAt ? Date.parse(candidate.catalogObservedAt) : Number.NaN;
  const allowed = new Set<ModelModality>(["text", "image", "audio", "video", "speech"]);
  const normalized = (items: string[] | undefined) => new Set((items ?? []).filter((item): item is ModelModality => allowed.has(item as ModelModality)));
  return {
    source: "openrouter_public_catalog",
    observedAt: Number.isFinite(observed) ? new Date(observed).toISOString() : null,
    fresh: Number.isFinite(observed) && observed <= now && now - observed <= 15 * 60_000,
    input: normalized(candidate.inputModalities),
    output: normalized(candidate.outputModalities),
    tools: candidate.supportedParameters ? candidate.supportedParameters.includes("tools") : null,
    contextTokens: candidate.contextLength ?? null,
    inputUsdPerToken: candidate.promptPriceUsdPerToken ?? null,
    outputUsdPerToken: candidate.completionPriceUsdPerToken ?? null,
  };
}

const API = "https://openrouter.ai/api/v1";
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const MAX_CATALOG_MODELS = 2_000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
let catalogCache: { expiresAt: number; observedAt: number; models: OpenRouterModelCandidate[] } | undefined;
let catalogPending: Promise<OpenRouterModelCandidate[]> | undefined;

async function boundedJson(response: Response, limit: number): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error("openrouter_response_too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("openrouter_invalid_json");
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > limit) {
        void reader.cancel().catch(() => {});
        throw new Error("openrouter_response_too_large");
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
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new Error("openrouter_invalid_json");
  }
  try { return JSON.parse(text); } catch { throw new Error("openrouter_invalid_json"); }
}

function optionalPrice(value: unknown): number | undefined {
  const price = typeof value === "string" && value.length <= 32 ? Number(value) : Number.NaN;
  return Number.isFinite(price) && price >= 0 && price <= 1 ? price : undefined;
}

function modalities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.filter((item): item is string => typeof item === "string" && /^[a-z0-9_-]{1,32}$/i.test(item)).slice(0, 16);
  return result.length ? result : undefined;
}

function supportedParameters(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.filter((item): item is string => typeof item === "string" && /^[a-z0-9_-]{1,48}$/i.test(item)).slice(0, 64);
  return result.length ? result : undefined;
}

const PRICE_KEYS = new Set(["prompt", "completion", "input_cache_read"]);
const IGNORED_PRICE_KEYS = new Set(["input_cache_write", "input_cache_write_1h", "input_cache_write_5m", "web_search",
  "internal_reasoning", "image", "image_output", "audio", "audio_output", "input_audio_cache", "request", "discount"]);
const CONDITION_KEYS = new Set(["min_prompt_tokens", "utc_start", "utc_end", "utc_days"]);
const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Per-token price for the price schedule: a decimal string (as /models sends) or a finite number in [0, 1]. */
function schedulePrice(value: unknown): number | undefined {
  return typeof value === "number" ? (Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined) : optionalPrice(value);
}

/** An absent key is `{ ok: true }` with no value; a present but unreadable key is `{ ok: false }`. */
function readOptionalPrice(source: Record<string, unknown>, key: string): { ok: true; value?: number } | { ok: false } {
  if (source[key] === undefined) return { ok: true };
  const value = schedulePrice(source[key]);
  return value === undefined ? { ok: false } : { ok: true, value };
}

function hhmmValue(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 2400 ? value as number : undefined;
}

function weekdayValue(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value <= 6 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const index = WEEKDAY_NAMES.indexOf(value.toLowerCase());
  return index >= 0 ? index : undefined;
}

interface ParsedPriceOverride {
  minPromptTokens?: number;
  window?: { start: number; end: number };
  weekdays?: Set<number>;
  prompt?: number;
  completion?: number;
  cacheRead?: number;
}

/** Undefined when the override has an unknown key or any malformed condition or price. */
function parsePriceOverride(raw: unknown): ParsedPriceOverride | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  if (Object.keys(item).some(key => !CONDITION_KEYS.has(key) && !PRICE_KEYS.has(key) && !IGNORED_PRICE_KEYS.has(key))) return undefined;
  const parsed: ParsedPriceOverride = {};
  if (item.min_prompt_tokens !== undefined) {
    if (!Number.isSafeInteger(item.min_prompt_tokens) || (item.min_prompt_tokens as number) < 0) return undefined;
    parsed.minPromptTokens = item.min_prompt_tokens as number;
  }
  if ((item.utc_start === undefined) !== (item.utc_end === undefined)) return undefined;
  if (item.utc_start !== undefined) {
    const start = hhmmValue(item.utc_start), end = hhmmValue(item.utc_end);
    // Equal bounds would describe an empty or all-day window; neither is stated by the catalog, so reject it.
    if (start === undefined || end === undefined || start === end) return undefined;
    parsed.window = { start, end };
  }
  if (item.utc_days !== undefined) {
    if (!Array.isArray(item.utc_days) || item.utc_days.length === 0) return undefined;
    const weekdays = new Set<number>();
    for (const day of item.utc_days) {
      const index = weekdayValue(day);
      if (index === undefined) return undefined;
      weekdays.add(index);
    }
    parsed.weekdays = weekdays;
  }
  const prompt = readOptionalPrice(item, "prompt"), completion = readOptionalPrice(item, "completion"), cache = readOptionalPrice(item, "input_cache_read");
  if (!prompt.ok || !completion.ok || !cache.ok) return undefined;
  if (prompt.value !== undefined) parsed.prompt = prompt.value;
  if (completion.value !== undefined) parsed.completion = completion.value;
  if (cache.value !== undefined) parsed.cacheRead = cache.value;
  return parsed;
}

/** An override with a window wraps past midnight when its start is later than its end; end is exclusive. */
function overrideAppliesAt(override: ParsedPriceOverride, hhmm: number, weekday: number): boolean {
  if (override.window) {
    const { start, end } = override.window;
    const inWindow = start < end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
    if (!inWindow) return false;
  }
  return override.weekdays?.has(weekday) ?? true;
}

/**
 * Input-tiered price schedule from one catalog `pricing` object, resolved for the UTC instant `now`.
 * A tier starts one token above each `min_prompt_tokens` (OpenRouter applies an override when prompt
 * tokens are strictly greater). Undefined means the pricing could not be read safely; never guess.
 */
export function priceScheduleFromPricing(model: string, pricing: unknown, now: number, observedAt: string): PriceSchedule | undefined {
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) return undefined;
  const source = pricing as Record<string, unknown>;
  const prompt = schedulePrice(source.prompt), completion = schedulePrice(source.completion);
  const cache = readOptionalPrice(source, "input_cache_read");
  if (prompt === undefined || completion === undefined || !cache.ok) return undefined;
  if (source.overrides !== undefined && !Array.isArray(source.overrides)) return undefined;
  const overrides: ParsedPriceOverride[] = [];
  for (const raw of (source.overrides as unknown[] | undefined) ?? []) {
    const parsed = parsePriceOverride(raw);
    if (!parsed) return undefined;
    overrides.push(parsed);
  }
  const instant = new Date(now);
  const hhmm = instant.getUTCHours() * 100 + instant.getUTCMinutes();
  const active = overrides.filter(override => overrideAppliesAt(override, hhmm, instant.getUTCDay()));
  const thresholds = new Set<number>([0]);
  for (const override of active) if (override.minPromptTokens !== undefined) thresholds.add(override.minPromptTokens + 1);
  try {
    const tiers = [...thresholds].sort((a, b) => a - b).map((fromInputTokens): PriceTier => {
      let inPrice = prompt, outPrice = completion, cacheRead = cache.value;
      for (const override of active) {
        if (override.minPromptTokens !== undefined && fromInputTokens <= override.minPromptTokens) continue;
        if (override.prompt !== undefined) inPrice = override.prompt;
        if (override.completion !== undefined) outPrice = override.completion;
        if (override.cacheRead !== undefined) cacheRead = override.cacheRead;
      }
      const tier: PriceTier = { fromInputTokens, inUsdPer1M: inPrice * 1e6, outUsdPer1M: outPrice * 1e6 };
      if (cacheRead !== undefined) tier.cacheReadUsdPer1M = cacheRead * 1e6;
      return tier;
    });
    return validatePriceSchedule({ model, tiers, source: "catalog", observedAt });
  } catch {
    return undefined;
  }
}

function parseCatalog(payload: unknown, now = Date.now(), observedAt = new Date(now).toISOString()): OpenRouterModelCandidate[] {
  const rows = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error("openrouter_catalog_shape_invalid");
  const seen = new Set<string>();
  const models: OpenRouterModelCandidate[] = [];
  for (const raw of rows.slice(0, MAX_CATALOG_MODELS)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== "string" || !MODEL_ID.test(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    const model: OpenRouterModelCandidate = {
      id: item.id,
      model: `openrouter/${item.id}`,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 240) : item.id,
      ...(typeof item.description === "string" && item.description.trim()
        ? { description: item.description.trim().slice(0, 2_000) } : {}),
      ...(Number.isSafeInteger(item.created) && Number(item.created) > 0
        ? { createdAt: Number(item.created) } : {}),
      ...(Number.isSafeInteger(item.context_length) && Number(item.context_length) > 0 && Number(item.context_length) <= 10_000_000
        ? { contextLength: Number(item.context_length) } : {}),
    };
    const scores = publishedScores(item.benchmarks);
    if (scores) model.publishedScores = scores;
    const pricing = item.pricing && typeof item.pricing === "object" ? item.pricing as Record<string, unknown> : {};
    const prompt = optionalPrice(pricing.prompt), completion = optionalPrice(pricing.completion);
    if (prompt !== undefined) model.promptPriceUsdPerToken = prompt;
    if (completion !== undefined) model.completionPriceUsdPerToken = completion;
    // Ruling: a time-of-day price is resolved at the catalog fetch instant (`now`) and is valid only for
    // that instant. Callers that need another instant call priceScheduleFromPricing again on the raw pricing.
    const schedule = priceScheduleFromPricing(model.model, item.pricing, now, observedAt);
    if (schedule) model.priceSchedule = schedule;
    const architecture = item.architecture && typeof item.architecture === "object" ? item.architecture as Record<string, unknown> : {};
    const input = modalities(architecture.input_modalities), output = modalities(architecture.output_modalities);
    if (input) model.inputModalities = input;
    if (output) model.outputModalities = output;
    const params = supportedParameters(item.supported_parameters);
    if (params) model.supportedParameters = params;
    models.push(model);
  }
  return models.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Auth/key validates the supplied key. `/models` is the public catalog; OpenRouter does not
 * expose key-specific per-model entitlements through this adapter, so callers must still handle
 * provider 401/402/404 responses at inference time. */
export async function fetchOpenRouterCatalog(
  apiKey: string,
  options: { fetch?: typeof globalThis.fetch; now?: number; cacheMs?: number } = {},
): Promise<OpenRouterModelCandidate[]> {
  if (!apiKey.trim() || apiKey.length > 4096) throw new Error("openrouter_key_invalid");
  const now = options.now ?? Date.now();
  const fetcher = options.fetch ?? globalThis.fetch;
  const validated = await fetcher(`${API}/auth/key`, {
    method: "GET", headers: { authorization: `Bearer ${apiKey}` }, redirect: "manual", signal: AbortSignal.timeout(8_000),
  });
  if (!validated.ok) throw new Error(validated.status === 401 ? "openrouter_key_rejected" : `openrouter_key_validation_failed_${validated.status}`);
  const keyInfo = await boundedJson(validated, 64 * 1024) as { data?: unknown };
  if (!keyInfo || typeof keyInfo !== "object" || !keyInfo.data || typeof keyInfo.data !== "object") throw new Error("openrouter_key_response_invalid");

  if (catalogCache && catalogCache.expiresAt > now) return catalogCache.models.map(model => ({ ...model,
    catalogObservedAt: new Date(catalogCache!.observedAt).toISOString(),
    ...(model.inputModalities ? { inputModalities: [...model.inputModalities] } : {}),
    ...(model.outputModalities ? { outputModalities: [...model.outputModalities] } : {}),
  }));
  if (!catalogPending) {
    catalogPending = (async () => {
      const response = await fetcher(`${API}/models`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error(`openrouter_catalog_unavailable_${response.status}`);
      return parseCatalog(await boundedJson(response, MAX_CATALOG_BYTES), now, new Date(now).toISOString());
    })();
  }
  try {
    const models = await catalogPending;
    catalogCache = { expiresAt: now + (options.cacheMs ?? 15 * 60_000), observedAt: now, models };
    return models.map(model => ({ ...model,
      catalogObservedAt: new Date(catalogCache!.observedAt).toISOString(),
      ...(model.inputModalities ? { inputModalities: [...model.inputModalities] } : {}),
      ...(model.outputModalities ? { outputModalities: [...model.outputModalities] } : {}),
    }));
  } finally {
    catalogPending = undefined;
  }
}

/** Resolve a catalog card for either the platform decision-model ID (for example
 * `typesafe/jev-1.16`) or the `openrouter/`-qualified ID used by ordinary BYOK routing.
 * OpenRouter's model listing omits Naelao's routing prefix, while the typed Decisions API uses
 * the provider's model ID directly. Comparing only `candidate.model` makes metered system
 * decisions fail closed despite a fresh, valid catalog card. */
export function findOpenRouterCatalogCandidate(
  catalog: readonly OpenRouterModelCandidate[],
  model: string,
): OpenRouterModelCandidate | undefined {
  return catalog.find(candidate => candidate.id === model || candidate.model === model);
}

/** Resolve a priced catalog card only while its observation timestamp is current. A future
 * timestamp is invalid evidence too; a negative age must not accidentally pass freshness checks. */
export function findFreshOpenRouterPriceCandidate(
  catalog: readonly OpenRouterModelCandidate[],
  model: string,
  now = Date.now(),
  maxAgeMs = 15 * 60_000,
): OpenRouterModelCandidate | undefined {
  const candidate = findOpenRouterCatalogCandidate(catalog, model);
  const observedAt = candidate?.catalogObservedAt ? Date.parse(candidate.catalogObservedAt) : Number.NaN;
  const age = now - observedAt;
  if (!candidate || !Number.isFinite(observedAt) || age < 0 || age > maxAgeMs) return undefined;
  return candidate;
}

let decisionCache: { expiresAt: number; observedAt: number; models: OpenRouterModelCandidate[] } | undefined;

/** Price cards for Decisions API models. The default `/models` list leaves them out, so a decision priced
 *  from it can never be reserved. Public endpoint; no key is sent. */
export async function fetchOpenRouterDecisionCatalog(
  options: { fetch?: typeof globalThis.fetch; now?: number } = {},
): Promise<OpenRouterModelCandidate[]> {
  const now = options.now ?? Date.now();
  if (!decisionCache || decisionCache.expiresAt <= now) {
    const response = await (options.fetch ?? globalThis.fetch)(`${API}/models?output_modalities=decisions`,
      { method: "GET", redirect: "manual", signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`openrouter_catalog_unavailable_${response.status}`);
    decisionCache = { expiresAt: now + 15 * 60_000, observedAt: now,
      models: parseCatalog(await boundedJson(response, MAX_CATALOG_BYTES), now, new Date(now).toISOString()) };
  }
  const catalogObservedAt = new Date(decisionCache.observedAt).toISOString();
  return decisionCache.models.map(model => ({ ...model, catalogObservedAt }));
}

/** Isolated catalog parser test hook; not exported from the public Agents worker API. */
export const openRouterCatalogForTest = {
  parse: parseCatalog,
  reset: () => { catalogCache = undefined; catalogPending = undefined; decisionCache = undefined; },
};

/** A dynamic BYOK model is eligible for Naelao's tool-using planner only when the public
 * provider catalog explicitly declares text input/output and tool support. Key entitlement is
 * still tested by the real inference call, which never falls back to platform billing. */
export function isOpenRouterPlannerCandidate(candidate: OpenRouterModelCandidate | undefined, now = Date.now()): boolean {
  if (!candidate) return false;
  const capability = normalizeOpenRouterCapabilities(candidate, now);
  return Boolean(candidate
    && capability.fresh
    && candidate.model.startsWith("openrouter/")
    // The generic planner defaults unknown catalog models to a 200k context. Refuse a dynamic
    // model with a smaller or undisclosed window until the runtime carries an explicit limit.
    && capability.contextTokens !== null
    && capability.contextTokens >= 200_000
    && capability.input.has("text")
    && capability.output.has("text")
    && capability.tools === true
    && capability.inputUsdPerToken !== null
    && capability.outputUsdPerToken !== null);
}

/** Slim, key-free projection of one public catalog model for the shell's "Show more models" dialog. */
export interface PublicCatalogModel {
  /** Naelao id (`openrouter/<id>`). */
  model: string;
  id: string;
  name: string;
  contextLength: number | null;
  inUsdPer1M: number | null;
  outUsdPer1M: number | null;
  tools: boolean;
  inputModalities: string[];
  createdAt: number | null;
}

export interface PublicCatalogSnapshot { models: PublicCatalogModel[]; observedAt: string; stale: boolean }

export const PUBLIC_CATALOG_KV_KEY = "openrouter:public-catalog:v1";
export const PUBLIC_CATALOG_TTL_MS = 6 * 60 * 60_000;
/** Beyond this age a failed refresh no longer serves the old copy. */
const PUBLIC_CATALOG_MAX_STALE_MS = 7 * 24 * 60 * 60_000;

function per1M(token: number | undefined): number | null {
  return token === undefined ? null : Math.round(token * 1e6 * 1e6) / 1e6;
}

export function toPublicCatalogModel(item: OpenRouterModelCandidate): PublicCatalogModel {
  return {
    model: item.model, id: item.id, name: item.name,
    contextLength: item.contextLength ?? null,
    inUsdPer1M: per1M(item.promptPriceUsdPerToken), outUsdPer1M: per1M(item.completionPriceUsdPerToken),
    tools: item.supportedParameters?.includes("tools") ?? false,
    inputModalities: item.inputModalities ?? [],
    createdAt: item.createdAt ?? null,
  };
}

/**
 * The full public OpenRouter catalog (no key), cached in KV for ~6 hours so the shell dialog never
 * hits OpenRouter per view. A failed refresh serves the previous copy (marked `stale`) for up to a
 * week; with nothing cached it throws. Never sends any tenant data.
 */
export async function fetchPublicOpenRouterCatalog(
  kv: Pick<KVNamespace, "get" | "put"> | undefined,
  options: { fetch?: typeof globalThis.fetch; now?: number } = {},
): Promise<PublicCatalogSnapshot> {
  const now = options.now ?? Date.now();
  let cached: { observedAt: number; models: PublicCatalogModel[] } | null = null;
  try {
    const raw = kv ? await kv.get(PUBLIC_CATALOG_KV_KEY) : null;
    const parsed = raw ? JSON.parse(raw) as { observedAt?: number; models?: PublicCatalogModel[] } : null;
    if (parsed && Number.isFinite(parsed.observedAt) && Array.isArray(parsed.models)) cached = { observedAt: parsed.observedAt!, models: parsed.models };
  } catch { cached = null; }
  if (cached && now - cached.observedAt < PUBLIC_CATALOG_TTL_MS) {
    return { models: cached.models, observedAt: new Date(cached.observedAt).toISOString(), stale: false };
  }
  try {
    const response = await (options.fetch ?? globalThis.fetch)(`${API}/models`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`openrouter_catalog_unavailable_${response.status}`);
    const models = parseCatalog(await boundedJson(response, MAX_CATALOG_BYTES), now, new Date(now).toISOString()).map(toPublicCatalogModel);
    try { await kv?.put(PUBLIC_CATALOG_KV_KEY, JSON.stringify({ observedAt: now, models }), { expirationTtl: PUBLIC_CATALOG_MAX_STALE_MS / 1000 }); } catch { /* cache is best effort */ }
    return { models, observedAt: new Date(now).toISOString(), stale: false };
  } catch (error) {
    if (cached && now - cached.observedAt < PUBLIC_CATALOG_MAX_STALE_MS) {
      return { models: cached.models, observedAt: new Date(cached.observedAt).toISOString(), stale: true };
    }
    throw error instanceof Error ? error : new Error("openrouter_catalog_unavailable");
  }
}

/**
 * Capability evidence for a platform-paid, plan-catalog model, built from the generated snapshot
 * (cheapest-endpoint price and context). Not a live catalog read: `catalogObservedAt` is the
 * admission time so the reasoner's freshness window applies from admission, and `payer: "platform"`
 * marks it. Returns undefined for a model outside the curated lists.
 */
export function platformCandidateForModel(model: string, plan: string, pricing: PlatformModelPricingLike | undefined, now = Date.now()): OpenRouterModelCandidate | undefined {
  if (!pricing || !model.startsWith("openrouter/")) return undefined;
  return {
    id: model.slice("openrouter/".length), model, name: pricing.label,
    contextLength: pricing.contextLength,
    promptPriceUsdPerToken: pricing.inputUsdPerToken, completionPriceUsdPerToken: pricing.outputUsdPerToken,
    inputModalities: planModelReadsImages(model) ? ["text", "image"] : ["text"], outputModalities: ["text"], supportedParameters: ["tools", "tool_choice"],
    catalogObservedAt: new Date(now).toISOString(), payer: "platform", payerPlan: plan,
  };
}
export interface PlatformModelPricingLike { inputUsdPerToken: number; outputUsdPerToken: number; contextLength: number; label: string }

const ZDR_KV_KEY = "openrouter:zdr-models:v1";

/** Chat model ids (without `openrouter/`) that have a tool-capable host keeping nothing, cached like the catalog.
 * Undefined when the list cannot be read: nothing is hidden then, and OpenRouter itself still refuses such a call. */
export async function fetchPrivateHostModelIds(
  kv: Pick<KVNamespace, "get" | "put"> | undefined,
  options: { fetch?: typeof globalThis.fetch; now?: number } = {},
): Promise<ReadonlySet<string> | undefined> {
  const now = options.now ?? Date.now();
  let cached: { observedAt: number; ids: string[] } | undefined;
  try {
    const parsed = JSON.parse((await kv?.get(ZDR_KV_KEY)) ?? "null") as { observedAt?: number; ids?: string[] } | null;
    if (parsed && Number.isFinite(parsed.observedAt) && Array.isArray(parsed.ids)) cached = { observedAt: parsed.observedAt!, ids: parsed.ids };
  } catch { /* read again */ }
  if (cached && now - cached.observedAt < PUBLIC_CATALOG_TTL_MS) return new Set(cached.ids);
  try {
    const response = await (options.fetch ?? globalThis.fetch)(`${API}/endpoints/zdr`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error(`openrouter_zdr_unavailable_${response.status}`);
    const body = await boundedJson(response, MAX_CATALOG_BYTES) as { data?: unknown };
    const ids = [...new Set((Array.isArray(body?.data) ? body.data as { model_id?: unknown; supported_parameters?: unknown }[] : [])
      .flatMap((one) => typeof one?.model_id === "string" && Array.isArray(one.supported_parameters) && one.supported_parameters.includes("tools") ? [one.model_id] : []))];
    if (!ids.length) throw new Error("openrouter_zdr_empty");
    try { await kv?.put(ZDR_KV_KEY, JSON.stringify({ observedAt: now, ids }), { expirationTtl: PUBLIC_CATALOG_MAX_STALE_MS / 1000 }); } catch { /* cache is best effort */ }
    return new Set(ids);
  } catch {
    return cached && now - cached.observedAt < PUBLIC_CATALOG_MAX_STALE_MS ? new Set(cached.ids) : undefined;
  }
}

/** `model`, or the default model when no host for `model` keeps nothing. A run never fails for that reason. */
export async function privateHostModel(
  model: string,
  kv: Pick<KVNamespace, "get" | "put"> | undefined,
  options: { fetch?: typeof globalThis.fetch; now?: number } = {},
): Promise<string> {
  const known = modelWithPrivateHost(model);
  if (known !== model || !model.startsWith("openrouter/") || isPlanCatalogModel(model)) return known;
  const ids = await fetchPrivateHostModelIds(kv, options);
  // Variant ids (":free", ":nitro") are listed under their base model.
  const id = model.slice("openrouter/".length);
  return !ids || ids.has(id) || ids.has(id.split(":")[0]!) ? model : GLM_5_3_FLASH_MODEL;
}
