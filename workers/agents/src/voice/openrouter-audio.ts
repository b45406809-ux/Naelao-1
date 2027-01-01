import { withPrivateHosts } from "@naelao/billing-core";
import type { RuntimeVault } from "@naelao/agent-sdk";
import { readBoundedResponseJson } from "@naelao/http";
import { auditPayloadHash, type AuditDispatchGate } from "../shared/audit-gate.js";
export interface AudioReservation {
  settle(costUsd: number, generationId?: string, actualTokens?: number): Promise<void>;
  /** Persist the reservation for reconciliation; do not release an unknown provider charge. */
  pending(generationId?: string): Promise<void>;
}
export interface OpenRouterAudioOptions {
  /** Runs billing settlement after the result is returned, for example a Durable Object's waitUntil. */
  defer?: (work: Promise<unknown>) => void;
  vault: RuntimeVault;
  credentialName: string;
  /** NQA02 audit gate for platform-paid audio. Not wired for Space-key (BYOK) call sites. Absent = untouched dispatch. */
  auditGate?: AuditDispatchGate;
  auditRunId?: string;
  /** Host-owned admission validates current scope, catalog capabilities, limits and entitlement. */
  authorize(input: { model: string; operation: "transcription" | "speech"; inputBytes: number; inputCharacters?: number; estimatedTokens: number; estimatedCostUsd: number; requestId: string }): Promise<AudioReservation>;
}
const BASE = "https://openrouter.ai/api/v1";
function modelId(model: string): string {
  const id = model.replace(/^openrouter\//, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(id)) throw new Error("invalid_audio_model");
  return id;
}
function requestId(id: string) { if (!/^[A-Za-z0-9._:-]{1,100}$/.test(id)) throw new Error("invalid_audio_request_id"); }
function cost(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10000) throw new Error("audio_usage_unavailable");
  return value;
}
export function createOpenRouterAudio(options: OpenRouterAudioOptions) {
  async function generationUsage(id: string, fallbackTokens = 10_000): Promise<{ costUsd: number; tokens: number }> {
    const response = await options.vault.fetchWithAuth(`${BASE}/generation?id=${encodeURIComponent(id)}`, { credentialName: options.credentialName, method: "GET" });
    const result = await readBoundedResponseJson<{ data?: { total_cost?: unknown; total_tokens?: unknown; tokens_prompt?: unknown; tokens_completion?: unknown } }>(response, 64 * 1024);
    const prompt = result.data?.tokens_prompt, completion = result.data?.tokens_completion;
    const tokens = result.data?.total_tokens ?? (typeof prompt === "number" && typeof completion === "number" ? prompt + completion : fallbackTokens);
    if (!Number.isSafeInteger(tokens) || (tokens as number) < 0 || (tokens as number) > 10_000_000) throw new Error("audio_usage_unavailable");
    return { costUsd: cost(result.data?.total_cost), tokens: tokens as number };
  }
  return {
    async transcribe(input: { model: string; requestId: string; data: string; format: "wav" | "mp3" | "ogg" | "webm"; language?: string; priceUsdPerSecond?: number; signal?: AbortSignal }): Promise<string> {
      requestId(input.requestId);
      const model = modelId(input.model);
      // 20 seconds of 16 kHz mono PCM plus a WAV header is about 854 KiB in base64.
      // The Credentials Worker caps the complete signed request at 1 MiB.
      if (typeof input.data !== "string" || !input.data.length || input.data.length > 900_000 || input.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new Error("invalid_audio_reference");
      if (!["wav", "mp3", "ogg", "webm"].includes(input.format)) throw new Error("invalid_audio_format");
      if (input.language !== undefined && !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(input.language)) throw new Error("invalid_audio_language");
      const body = withPrivateHosts({ model, input_audio: { data: input.data, format: input.format }, ...(input.language ? { language: input.language } : {}) });
      // WAV PCM is 32,000 bytes/second at the transport's 16 kHz mono format. Base64 is 4/3
      // expansion; estimate from samples instead of the JSON envelope.
      const durationSeconds = Math.max(0.1, Math.max(0, input.data.length * 0.75 - 44) / 32_000);
      const estimatedTokens = Math.min(10_000, Math.max(128, Math.ceil(durationSeconds * 100)));
      const rate = input.priceUsdPerSecond ?? 0.000003;
      if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error("audio_rate_invalid");
      const estimatedCostUsd = Math.max(0.00001, Math.ceil(durationSeconds) * rate);
      const reservation = await options.authorize({ model, operation: "transcription", inputBytes: new TextEncoder().encode(JSON.stringify(body)).length, estimatedTokens, estimatedCostUsd, requestId: input.requestId });
      let settled = false, generationId: string | undefined;
      try {
        const send = () => options.vault.fetchWithAuth(`${BASE}/audio/transcriptions`, { credentialName: options.credentialName, method: "POST", headers: { "content-type": "application/json" }, body, idempotencyKey: input.requestId, ...(input.signal ? { signal: input.signal } : {}) });
        const response = options.auditGate
          ? await options.auditGate({ runId: options.auditRunId ?? input.requestId, kind: `stt:${model}`, model, sttSeconds: Math.ceil(durationSeconds), payloadHash: await auditPayloadHash(JSON.stringify(body)) }, () => send())
          : await send();
        const headerGenerationId = response.headers.get("x-generation-id");
        if (headerGenerationId && /^[A-Za-z0-9_-]{1,200}$/.test(headerGenerationId)) generationId = headerGenerationId;
        const result = await readBoundedResponseJson<{ text?: unknown; usage?: { cost?: unknown; total_tokens?: unknown; input_tokens?: unknown; output_tokens?: unknown } }>(response, 128 * 1024);
        // Account for a valid receipt even when the provider's text is malformed.
        const usage = result.usage;
        const tokens = usage?.total_tokens ?? (typeof usage?.input_tokens === "number" && typeof usage?.output_tokens === "number" ? usage.input_tokens + usage.output_tokens : undefined);
        const actualTokens = tokens === undefined ? estimatedTokens : tokens;
        if (typeof actualTokens !== "number" || !Number.isSafeInteger(actualTokens) || actualTokens < 0 || actualTokens > 10_000_000) throw new Error("audio_usage_unavailable");
        const settle = async () => reservation.settle(cost(usage?.cost), generationId, actualTokens);
        // The reservation is already on record, so a caller that can finish work later need not make the speaker wait.
        if (options.defer) { options.defer(settle().catch(() => reservation.pending(generationId))); settled = true; }
        else { await settle(); settled = true; }
        if (typeof result.text !== "string" || result.text.length > 32_000) throw new Error("invalid_audio_transcript");
        return result.text;
      } catch (error) { if (!settled) await reservation.pending(generationId); throw error; }
    },
    async speak(input: { model: string; requestId: string; text: string; voice?: string; instructions?: string; speed?: number; rate?: 8000 | 16000 | 24000 | 48000; channels?: 1 | 2; priceUsdPerMillionCharacters?: number; references?: { data: string; transcript?: string }[]; signal?: AbortSignal }): Promise<{ stream: ReadableStream<Uint8Array>; generationId: string; contentType: string }> {
      requestId(input.requestId);
      const model = modelId(input.model);
      if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 2000) throw new Error("invalid_speech_text");
      if (input.voice !== undefined && !/^[A-Za-z0-9._:-]{1,200}$/.test(input.voice)) throw new Error("invalid_speech_voice");
      if (input.instructions !== undefined && (typeof input.instructions !== "string" || input.instructions.length > 1000)) throw new Error("invalid_speech_instructions");
      if (input.speed !== undefined && (!Number.isFinite(input.speed) || input.speed < 0.5 || input.speed > 2)) throw new Error("invalid_speech_speed");
      if (input.rate !== undefined && ![8000, 16000, 24000, 48000].includes(input.rate)) throw new Error("invalid_speech_rate");
      if (input.channels !== undefined && input.channels !== 1 && input.channels !== 2) throw new Error("invalid_speech_channels");
      if (input.references && (input.references.length !== 1 || !input.references.every(r => typeof r.data === "string" && r.data.length > 0 && r.data.length <= 200_000 && r.data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(r.data) && (r.transcript === undefined || typeof r.transcript === "string" && r.transcript.length <= 2000)))) throw new Error("invalid_speech_reference");
      const body = withPrivateHosts({ model, input: input.text, response_format: "pcm", ...(input.voice ? { voice: input.voice } : {}), ...(input.instructions ? { instructions: input.instructions } : {}), ...(input.speed !== undefined ? { speed: input.speed } : {}), ...(input.rate ? { rate: input.rate } : {}), ...(input.channels ? { channels: input.channels } : {}), ...(input.references ? { input_references: input.references.flatMap(r => [
        { type: "input_audio", input_audio: { data: r.data } }, ...(r.transcript ? [{ type: "text", text: r.transcript }] : []),
      ]) } : {}) });
      const characterRate = input.priceUsdPerMillionCharacters ?? (model.startsWith("microsoft/mai-voice-2.1") ? 22 : 15);
      if (!Number.isFinite(characterRate) || characterRate < 0 || characterRate > 10_000) throw new Error("audio_rate_invalid");
      const estimatedCostUsd = input.text.length * characterRate / 1_000_000;
      const estimatedTokens = Math.min(10_000, Math.max(256, Math.ceil(input.text.length * 2)));
      const reservation = await options.authorize({ model, operation: "speech", inputBytes: new TextEncoder().encode(JSON.stringify(body)).length, inputCharacters: input.text.length, estimatedTokens, estimatedCostUsd, requestId: input.requestId });
      let response: Response;
      try {
        const send = () => options.vault.fetchWithAuth(`${BASE}/audio/speech`, { credentialName: options.credentialName, responseMode: "audio", method: "POST", headers: { "content-type": "application/json" }, body, idempotencyKey: input.requestId, ...(input.signal ? { signal: input.signal } : {}) });
        response = options.auditGate
          ? await options.auditGate({ runId: options.auditRunId ?? input.requestId, kind: `tts:${model}`, model, payloadHash: await auditPayloadHash(JSON.stringify(body)) }, send)
          : await send();
      }
      catch (error) { await reservation.pending(); throw error; }
      const id = response.headers.get("x-generation-id"), contentType = response.headers.get("content-type") ?? "";
      if (!id || !/^[A-Za-z0-9_-]{1,200}$/.test(id) || !response.body || !/^(audio\/(pcm|l16)|application\/octet-stream)(;|$)/i.test(contentType)) {
        await response.body?.cancel(); await reservation.pending(id ?? undefined); throw new Error("speech_receipt_or_format_unavailable");
      }
      const reader = response.body.getReader(); let finished = false;
      const pending = async () => { if (!finished) { finished = true; await reservation.pending(id); } };
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (!done) { controller.enqueue(value); return; }
            try { const usage = await generationUsage(id, estimatedTokens); await reservation.settle(usage.costUsd, id, usage.tokens); finished = true; }
            catch { await pending(); }
            controller.close(); reader.releaseLock();
          } catch (error) { await pending(); controller.error(error); }
        },
        async cancel() { await reader.cancel().catch(() => {}); await pending(); },
      });
      return { stream, generationId: id, contentType };
    },
    resolveGeneration: generationUsage,
  };
}
