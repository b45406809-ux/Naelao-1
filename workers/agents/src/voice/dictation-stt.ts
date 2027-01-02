/**
 * Browser dictation (mic button) transcription through OpenRouter's speech-to-text endpoint.
 *
 * Replaces the unauthenticated Workers AI `@cf/openai/whisper` route. Flow per request: resolve the effective STT model
 * (Project override, Space setting, plan default; fall back to the plan default with a reason), decide the payer
 * (`resolveSttPayer`: platform OPENROUTER_API_KEY for the plan's list, the Space's own key for anything else or when the
 * Space toggle is on), hold the estimated seconds against the plan's hour/day/week caps in the billing worker BEFORE
 * dispatch, call `POST /api/v1/audio/transcriptions`, then settle the held seconds with the provider's receipt.
 * BYOK calls are not metered (the Space pays OpenRouter) and are not subject to the plan caps.
 */
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { withPrivateHosts,
  estimateSttCostUsd, resolveSttModel, resolveSttPayer, sttFormatForContentType, sttCatalogRow,
  STT_RATE_CARD_VERSION, DEFAULT_STT_MODEL, STT_FALLBACK_MODEL, type SttModelResolution,
} from "@naelao/billing-core";

export const MAX_DICTATION_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_DICTATION_SECONDS = 300;
/** Highest plausible bitrate of a browser recording (192 kbps) used to bound the duration estimate from the size. */
const MAX_PLAUSIBLE_BYTES_PER_SECOND = 24_000;
import { auditModeEnabled, auditPayloadHash, withAuditGate } from "../shared/audit-gate.js";
import { traced } from "@naelao/tracing";
const OPENROUTER_STT_URL = "https://openrouter.ai/api/v1/audio/transcriptions";

export interface DictationConfig { useOwnOpenRouterKey: boolean; sttModel: string | null; projectSttModels: Record<string, string> }

/** Reads the Space's dictation settings from `spaces.config_json` (`productConfig.modelConfig`). Never throws. */
export function readDictationConfig(configJson: string | null | undefined): DictationConfig {
  try {
    const mc = (JSON.parse(configJson || "{}") as { productConfig?: { modelConfig?: Record<string, unknown> } }).productConfig?.modelConfig ?? {};
    const projects: Record<string, string> = {};
    if (mc.projectSttModels && typeof mc.projectSttModels === "object" && !Array.isArray(mc.projectSttModels))
      for (const [id, model] of Object.entries(mc.projectSttModels as Record<string, unknown>)) if (typeof model === "string") projects[id] = model;
    return { useOwnOpenRouterKey: mc.useOwnOpenRouterKey === true, sttModel: typeof mc.sttModel === "string" ? mc.sttModel : null, projectSttModels: projects };
  } catch { return { useOwnOpenRouterKey: false, sttModel: null, projectSttModels: {} }; }
}

export function effectiveSttModel(plan: string | null | undefined, config: DictationConfig, projectId: string | null | undefined, byokAllowsAnyModel: boolean): SttModelResolution {
  const projectModel = projectId ? config.projectSttModels[projectId] : undefined;
  if (projectModel) {
    const resolved = resolveSttModel({ plan, requested: projectModel, source: "requested", byokAllowsAnyModel });
    if (!resolved.fellBackFrom) return { ...resolved, source: "requested" };
  }
  return resolveSttModel({ plan, requested: config.sttModel, source: "space_setting", byokAllowsAnyModel });
}

export interface DictationEnv { BILLING_WORKER?: Fetcher; PLATFORM_SECRET: string; OPENROUTER_API_KEY?: string; AUDIT_SPEND_ENABLED?: string; AUDIT_SPEND_CONFIG?: string; AUDIT_BUDGET?: DurableObjectNamespace }
export interface DictationInput {
  tenantId: string; spaceId: string; plan: string | null | undefined; configJson: string | null | undefined;
  projectId?: string | null; chatId?: string | null; originatorUserId?: string | null; bytes: Uint8Array; contentType: string; language?: string | null; declaredSeconds?: number | null;
  /** Active BYOK key lookup; called only when the payer decision may need it. */
  loadByokKey(): Promise<string | null>;
  fetchImpl?: typeof fetch; runId?: string;
}
export type DictationResult =
  | { ok: true; status: 200; body: { ok: true; text: string; model: string; payer: "platform" | "byok"; seconds: number; fell_back_from?: string; fallback_reason?: string; generation_id?: string } }
  | { ok: false; status: number; body: Record<string, unknown> & { ok: false; error_code: string; message: string } };

const fail = (status: number, error_code: string, message: string, extra: Record<string, unknown> = {}): DictationResult => ({ ok: false, status, body: { ok: false, error_code, message, ...extra } });

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Seconds to hold: the larger of the client's claim and the size-derived lower bound, rounded up. */
export function estimateDictationSeconds(byteLength: number, declaredSeconds?: number | null): number {
  const declared = typeof declaredSeconds === "number" && Number.isFinite(declaredSeconds) && declaredSeconds > 0 ? declaredSeconds : 0;
  return Math.max(1, Math.ceil(Math.max(declared, byteLength / MAX_PLAUSIBLE_BYTES_PER_SECOND)));
}

export async function transcribeDictation(env: DictationEnv, input: DictationInput): Promise<DictationResult> {
  const format = sttFormatForContentType(input.contentType);
  if (!format) return fail(415, "unsupported_audio_type", "Unsupported audio type. Use webm, ogg, mp4, wav or mp3.");
  if (!input.bytes.byteLength) return fail(400, "empty_audio", "Audio body is empty");
  if (input.bytes.byteLength > MAX_DICTATION_AUDIO_BYTES) return fail(413, "audio_too_large", "Audio exceeds 4 MiB");
  if (input.language && !/^[a-z]{2,3}$/i.test(input.language)) return fail(400, "invalid_language", "language must be an ISO-639 code such as en");
  const seconds = estimateDictationSeconds(input.bytes.byteLength, input.declaredSeconds);
  if (seconds > MAX_DICTATION_SECONDS) return fail(413, "audio_too_long", `Dictation is limited to ${MAX_DICTATION_SECONDS} seconds`);

  const config = readDictationConfig(input.configJson);
  const platformKeyConfigured = Boolean(env.OPENROUTER_API_KEY);
  // The BYOK key is only read when the toggle is on, the platform cannot pay, or a selected model may lie outside the
  // plan's list; a plain in-plan platform decision never touches a Space key.
  const probe = resolveSttModel({ plan: input.plan, requested: config.sttModel });
  const maybeNeedsByok = config.useOwnOpenRouterKey || !platformKeyConfigured || probe.reason !== undefined || Object.keys(config.projectSttModels).length > 0;
  let byokKey: string | null = null;
  if (maybeNeedsByok) {
    try { byokKey = await input.loadByokKey(); }
    catch { return fail(503, "credential_unavailable", "The Space's OpenRouter key could not be read. Try again shortly."); }
  }
  // With any Space key, a model outside the plan's list is still selectable (the Space pays), as for chat.
  const byokAny = Boolean(byokKey);
  const resolved = effectiveSttModel(input.plan, config, input.projectId, byokAny);
  const payer = resolveSttPayer({ model: resolved.model, plan: input.plan, useOwnKey: config.useOwnOpenRouterKey, hasByokKey: Boolean(byokKey), platformKeyConfigured });
  if (!payer.ok) return fail(payer.error_code === "platform_key_unavailable" ? 503 : 409, payer.error_code, payer.message);

  const runId = input.runId ?? `stt:${crypto.randomUUID()}`;
  const apiKey = payer.payer === "platform" ? env.OPENROUTER_API_KEY! : byokKey!;
  const billing = async (path: string, body: Record<string, unknown>) => {
    if (!env.BILLING_WORKER) throw new Error("billing_unavailable");
    return traced(env.BILLING_WORKER).fetch(await signInternalRequest(new Request(`http://billing-worker/internal/usage/stt/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) },
      body: JSON.stringify(body),
    }), env.PLATFORM_SECRET));
  };

  if (payer.payer === "platform") {
    let reserve: Response;
    try { reserve = await billing("reserve", { run_id: runId, space_id: input.spaceId, ...(input.projectId ? { project_id: input.projectId } : {}),
      ...(input.chatId ? { chat_id: input.chatId } : {}), ...(input.originatorUserId ? { originator_user_id: input.originatorUserId } : {}), seconds }); }
    catch { return fail(503, "billing_unavailable", "Dictation metering is unavailable. Try again shortly."); }
    if (reserve.status === 402) {
      const detail = await readBoundedResponseJson<Record<string, unknown>>(reserve, 16 * 1024).catch(() => ({} as Record<string, unknown>));
      const window = typeof detail.window === "string" ? detail.window : "hour";
      return fail(429, "stt_quota_exceeded", sttQuotaMessage(window, detail.limit_seconds), {
        window, used_seconds: detail.used_seconds ?? null, limit_seconds: detail.limit_seconds ?? null, plan_tier: detail.plan_tier ?? null,
      });
    }
    if (!reserve.ok) return fail(503, "billing_unavailable", "Dictation metering is unavailable. Try again shortly.");
  }

  const release = async () => { if (payer.payer === "platform") await billing("release", { run_id: runId }).catch(() => undefined); };
  const base64 = toBase64(input.bytes);
  const dispatch = async (model: string): Promise<Response | null> => {
    try {
      const body = JSON.stringify(withPrivateHosts({ model, input_audio: { data: base64, format }, ...(input.language ? { language: input.language.toLowerCase() } : {}) }));
      const send = () => (input.fetchImpl ?? fetch)(OPENROUTER_STT_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "x-title": "Naelao dictation" },
        body,
        signal: AbortSignal.timeout(55_000),
      });
      // NQA02: only platform-paid dispatch is audit-gated (BYOK is the Space's own spend). Each attempt, including the
      // Whisper -> Qwen retry, is admitted separately. Passthrough when audit mode is off.
      if (payer.payer !== "platform" || !auditModeEnabled(env)) return await send();
      // Sized from the config's verified STT price bound and the whitelisted model, never from a local estimate.
      return await withAuditGate(env, { runId, kind: `stt:${model}`, model, sttSeconds: seconds, payloadHash: await auditPayloadHash(body) }, () => send());
    } catch { return null; }
  };
  // Provider/availability failure: network error or timeout (null), 5xx. Never 4xx (validation, auth, quota, rate limit).
  const unavailable = (r: Response | null) => r === null || r.status >= 500;
  let usedModel = resolved.model;
  let fallbackFrom: string | undefined = resolved.fellBackFrom;
  let fallbackReason: string | undefined = resolved.reason;
  let response = await dispatch(usedModel);
  // Attempts whose outcome is unknown (timeout or network loss after dispatch) may still have been billed by the provider.
  const unknownAttempts: string[] = [];
  if (unavailable(response) && usedModel === DEFAULT_STT_MODEL) {
    // One retry on the fallback model. The hold is shared, so the reservation is settled once, for the call that answered.
    if (response === null) unknownAttempts.push(usedModel);
    await response?.body?.cancel().catch(() => undefined);
    fallbackFrom = usedModel; fallbackReason = response === null ? "provider_unavailable" : `provider_error_${response.status}`;
    usedModel = STT_FALLBACK_MODEL;
    response = await dispatch(usedModel);
  }
  if (response === null) {
    // Outcome unknown (timeout or network loss after dispatch): keep the hold; it expires on its own and is never double counted.
    return fail(503, "transcription_provider_unavailable", "The transcription service did not answer. Try again.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    await release();
    const status = response.status === 401 || response.status === 403 ? 503 : response.status === 429 ? 503 : response.status === 400 ? 422 : 502;
    return fail(status, response.status === 400 ? "audio_rejected" : "transcription_provider_unavailable",
      response.status === 400 ? "The transcription service could not read that recording. Try recording again." : "The transcription service failed. Try again.");
  }
  let result: { text?: unknown; usage?: { seconds?: unknown; cost?: unknown } };
  try { result = await readBoundedResponseJson(response, 256 * 1024); }
  catch { return fail(502, "transcription_provider_unavailable", "The transcription service returned an unreadable answer."); }
  const generationId = response.headers.get("x-generation-id");
  const billedSeconds = typeof result.usage?.seconds === "number" && Number.isFinite(result.usage.seconds) && result.usage.seconds >= 0 ? result.usage.seconds : seconds;
  const reportedCost = typeof result.usage?.cost === "number" && Number.isFinite(result.usage.cost) && result.usage.cost >= 0 ? result.usage.cost : undefined;
  if (payer.payer === "platform") {
    // D-024: an unknown attempt is charged at its estimated price so a provider-side charge is not left unbilled. Ruling: estimate, not reconcile — cost if wrong: over-billing a timed-out call that the provider never charged.
    const unknownCost = unknownAttempts.reduce((sum, model) => sum + estimateSttCostUsd(model, billedSeconds), 0);
    const costUsd = (reportedCost ?? estimateSttCostUsd(usedModel, billedSeconds)) + unknownCost;
    try {
      const settle = await billing("settle", {
        run_id: runId, seconds: Math.min(billedSeconds, 3600), model_id: usedModel, cost_usd: costUsd,
        price_source: reportedCost === undefined ? "model_estimate" : "provider_usage",
        rate_card_version: `${STT_RATE_CARD_VERSION}`.slice(0, 80), ...(generationId ? { generation_id: generationId } : {}),
      });
      if (!settle.ok) console.error(JSON.stringify({ event: "stt_settle_failed", run_id: runId, status: settle.status }));
    } catch { console.error(JSON.stringify({ event: "stt_settle_failed", run_id: runId })); }
  }
  const text = typeof result.text === "string" ? result.text.trim().slice(0, 32_000) : "";
  return { ok: true, status: 200, body: { ok: true, text, model: usedModel, payer: payer.payer, seconds: Math.round(billedSeconds * 100) / 100,
    ...(fallbackFrom ? { fell_back_from: fallbackFrom, fallback_reason: fallbackReason ?? "not_in_plan" } : {}), ...(generationId ? { generation_id: generationId } : {}) } };
}

export function sttQuotaMessage(window: string, limitSeconds: unknown): string {
  const label = window === "day" ? "daily" : window === "week" ? "weekly" : "hourly";
  const minutes = typeof limitSeconds === "number" && limitSeconds > 0 ? ` of ${Math.round(limitSeconds / 60)} minutes` : "";
  const when = window === "day" ? "Try again tomorrow" : window === "week" ? "Try again later this week" : "Try again in a little while";
  return `Dictation ${label} limit${minutes} reached for your plan. ${when} or upgrade for a higher limit.`;
}

/** Plan models and the effective selection for the Space settings picker. */
export function dictationSettingsView(plan: string | null | undefined, configJson: string | null | undefined, byokActive: boolean) {
  const config = readDictationConfig(configJson);
  const effective = effectiveSttModel(plan, config, null, byokActive && config.useOwnOpenRouterKey);
  return { config, effective, row: sttCatalogRow(effective.model) };
}
