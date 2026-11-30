/**
 * Speech-to-text (dictation) model catalog: the full OpenRouter STT list (snapshot), per-plan allowed lists,
 * the default, and payer resolution. Same payer rules as the chat catalog (`resolveOpenRouterPayer`): a plan's
 * listed models run on the platform OPENROUTER_API_KEY, anything else needs the Space's own key, and the Space
 * toggle "Use my own OpenRouter key" forces BYOK. Dependency-free leaf module.
 *
 * Stored ids are bare OpenRouter ids (for example `openai/whisper-large-v3-turbo`), no `openrouter/` prefix: STT is a separate
 * namespace from the chat `model` setting. Research: docs/research/openrouter-model-catalog-2026-11.md section 6.
 */
import { STT_CATALOG_ROWS, STT_CATALOG_SNAPSHOT_DATE, type SttCatalogRow } from "./openrouter-stt-catalog.data.js";
import { normalizeCatalogPlan, type CatalogPlan } from "./openrouter-plan-catalog.js";
import { resolveOpenRouterPayer, type OpenRouterPayerDecision } from "./openrouter-payer.js";

export type { SttCatalogRow };
export { STT_CATALOG_SNAPSHOT_DATE };

/** Platform default for every plan: Whisper Large v3 Turbo. Qwen3 ASR remains selectable by plan. */
export const DEFAULT_STT_MODEL = "openai/whisper-large-v3-turbo";
/** Automatic runtime fallback when the default model fails with a provider/availability error (5xx, timeout), not on 4xx. */
export const STT_FALLBACK_MODEL = "qwen/qwen3-asr-0.6b";
export const STT_RATE_CARD_VERSION = `openrouter-stt:${STT_CATALOG_SNAPSHOT_DATE}`;
/** Credits per USD used by every audio meter in this repo (see workers/agents voice admission). */
export const STT_CREDITS_PER_USD = 115;

export const STT_ALL_MODEL_IDS: readonly string[] = Object.freeze(STT_CATALOG_ROWS.map((row) => row.id));
const BY_ID = new Map(STT_CATALOG_ROWS.map((row) => [row.id, row]));

const FREE = [DEFAULT_STT_MODEL, "qwen/qwen3-asr-0.6b", "nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b", "nvidia/parakeet-tdt-0.6b-v3"] as const;
const GROWTH = [...FREE, "x-ai/grok-stt-2.0", "qwen/qwen3-asr-1.7b", "openai/whisper-large-v3", "nvidia/nemotron-3.5-transcribe", "openai/gpt-4o-mini-transcribe", "mistralai/voxtral-mini-3b-2507"] as const;
const BUSINESS = [...GROWTH, "deepgram/nova-3", "elevenlabs/scribe-v2", "mistralai/voxtral-mini-transcribe-3-0", "assemblyai/universal-3-6-pro", "openai/gpt-4o-transcribe", "meta/muse-voice-transcribe-1.0", "google/gemini-3.5-transcribe"] as const;
// Enterprise: everything except the two Azure MAI models whose upstream price is implausible (unverified) and
// the one that expires 2026-12-22.
const ENTERPRISE = STT_ALL_MODEL_IDS.filter((id) => !id.startsWith("microsoft/mai-transcribe"));

export const STT_PLAN_MODEL_IDS: Readonly<Record<CatalogPlan, readonly string[]>> = Object.freeze({
  free: FREE, growth: GROWTH, business: BUSINESS, enterprise: ENTERPRISE,
});

export function sttCatalogRow(id: string): SttCatalogRow | undefined { return BY_ID.get(id); }
/** True for any id in the full OpenRouter STT list (template validation). */
export function isKnownSttModel(id: unknown): id is string { return typeof id === "string" && BY_ID.has(id); }
export function isSttModelAllowedForPlan(plan: string | null | undefined, id: string): boolean {
  return STT_PLAN_MODEL_IDS[normalizeCatalogPlan(plan)].includes(id);
}
export function defaultSttModelForPlan(_plan?: string | null): string { return DEFAULT_STT_MODEL; }

export interface SttPlanModel extends SttCatalogRow { isDefault: boolean }
export function planSttCatalog(plan: string | null | undefined): SttPlanModel[] {
  return STT_PLAN_MODEL_IDS[normalizeCatalogPlan(plan)].map((id) => ({ ...BY_ID.get(id)!, isDefault: id === DEFAULT_STT_MODEL }));
}

export type SttModelResolution =
  | { model: string; source: "requested" | "space_setting" | "plan_default"; fellBackFrom?: string; reason?: "unknown_model" | "not_in_plan" };

/**
 * Effective STT model: the requested id (Space or Project setting) when the plan allows it, otherwise the plan
 * default and the reason. A BYOK Space (`useOwnKey` with a key) may use any id in the full list because the
 * Space pays; the plan list only gates the platform key. Mirrors the template runtime profile behaviour of
 * degrading with a reported reason instead of failing.
 */
export function resolveSttModel(input: { plan: string | null | undefined; requested?: string | null; source?: "requested" | "space_setting"; byokAllowsAnyModel?: boolean }): SttModelResolution {
  const fallback = defaultSttModelForPlan(input.plan);
  const requested = input.requested ?? undefined;
  if (!requested) return { model: fallback, source: "plan_default" };
  if (!isKnownSttModel(requested)) return { model: fallback, source: "plan_default", fellBackFrom: requested, reason: "unknown_model" };
  if (input.byokAllowsAnyModel || isSttModelAllowedForPlan(input.plan, requested)) return { model: requested, source: input.source ?? "requested" };
  return { model: fallback, source: "plan_default", fellBackFrom: requested, reason: "not_in_plan" };
}

export interface SttPayerInput { model: string; plan: string | null | undefined; useOwnKey: boolean; hasByokKey: boolean; platformKeyConfigured: boolean }
/** Same decision table as chat; "in plan" is the STT plan list, not the chat ten. */
export function resolveSttPayer(input: SttPayerInput): OpenRouterPayerDecision {
  return resolveOpenRouterPayer({ ...input, model: input.model, inPlan: isSttModelAllowedForPlan(input.plan, input.model) });
}

/** Reservation cost estimate in USD for `seconds` of audio on `id` (per-second price or token estimate). */
export function estimateSttCostUsd(id: string, seconds: number): number {
  const row = BY_ID.get(id);
  return row ? Math.max(0, seconds) * row.usdPerSecond : 0;
}
export function sttCostToCredits(costUsd: number): number {
  return Number.isFinite(costUsd) && costUsd > 0 ? Math.max(1, Math.ceil(costUsd * STT_CREDITS_PER_USD)) : 0;
}

/** OpenRouter audio formats from a browser MediaRecorder / upload content type, or null when unsupported. */
export function sttFormatForContentType(contentType: string): "webm" | "ogg" | "m4a" | "wav" | "mp3" | "flac" | "aac" | null {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  switch (type) {
    case "audio/webm": case "video/webm": return "webm";
    case "audio/ogg": case "application/ogg": return "ogg";
    case "audio/mp4": case "audio/x-m4a": case "audio/m4a": case "video/mp4": return "m4a";
    case "audio/wav": case "audio/wave": case "audio/x-wav": return "wav";
    case "audio/mpeg": case "audio/mp3": return "mp3";
    case "audio/flac": case "audio/x-flac": return "flac";
    case "audio/aac": return "aac";
    default: return null;
  }
}
