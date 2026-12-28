import { describe, expect, it } from "vitest";
import { DEFAULT_STT_MODEL } from "@naelao/billing-core";
import { estimateDictationSeconds, readDictationConfig, sttQuotaMessage, transcribeDictation, type DictationInput } from "./dictation-stt.js";

const audio = new Uint8Array(12_000).fill(7);
interface Call { path: string; body: Record<string, unknown> }
function harness(opts: { reserve?: Response; provider?: (body: Record<string, unknown>, headers: Headers) => Response; byok?: string | null } = {}) {
  const billingCalls: Call[] = [];
  const providerCalls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  const BILLING_WORKER = { async fetch(request: Request) {
    const path = new URL(request.url).pathname.replace("/internal/usage/stt/", "");
    billingCalls.push({ path, body: await request.json() as Record<string, unknown> });
    if (path === "reserve") return opts.reserve ?? Response.json({ reserved: true }, { status: 201 });
    return Response.json({ settled: true, released: true });
  } } as unknown as Fetcher;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    providerCalls.push({ url, auth: new Headers(init.headers).get("authorization"), body });
    return (opts.provider ?? (() => new Response(JSON.stringify({ text: " add milk ", usage: { seconds: 3.5, cost: 0.000011655 } }), { headers: { "content-type": "application/json", "x-generation-id": "gen-abc" } })))(body, new Headers(init.headers));
  }) as unknown as typeof fetch;
  const env = { BILLING_WORKER, PLATFORM_SECRET: "s", OPENROUTER_API_KEY: "platform-key" };
  const input = (over: Partial<DictationInput> = {}): DictationInput => ({ tenantId: "t1", spaceId: "sp1", plan: "free", configJson: "{}", bytes: audio, contentType: "audio/webm;codecs=opus",
    loadByokKey: async () => opts.byok ?? null, fetchImpl, runId: "stt:test-1", ...over });
  return { env, input, billingCalls, providerCalls };
}

describe("dictation via OpenRouter STT", () => {
  it("default plan model, webm sent unmodified as input_audio, platform key, reserve then settle with the receipt", async () => {
    const h = harness();
    const result = await transcribeDictation(h.env, h.input({ projectId: "bot-1", chatId: "chat-1", originatorUserId: "user-a" }));
    expect(result).toMatchObject({ ok: true, status: 200, body: { text: "add milk", model: DEFAULT_STT_MODEL, payer: "platform", seconds: 3.5, generation_id: "gen-abc" } });
    const [call] = h.providerCalls;
    expect(call).toMatchObject({ url: "https://openrouter.ai/api/v1/audio/transcriptions", auth: "Bearer platform-key" });
    expect(call!.body).toMatchObject({ model: "openai/whisper-large-v3-turbo", input_audio: { format: "webm" } });
    expect(Buffer.from((call!.body.input_audio as { data: string }).data, "base64").equals(Buffer.from(audio))).toBe(true);
    expect(call!.body).not.toHaveProperty("language");
    expect(h.billingCalls.map((c) => c.path)).toEqual(["reserve", "settle"]);
    expect(h.billingCalls[0]!.body).toMatchObject({ run_id: "stt:test-1", space_id: "sp1", project_id: "bot-1", chat_id: "chat-1", originator_user_id: "user-a", seconds: 1 });
    expect(h.billingCalls[1]!.body).toMatchObject({ seconds: 3.5, model_id: DEFAULT_STT_MODEL, cost_usd: 0.000011655, generation_id: "gen-abc" });
    expect(h.billingCalls[1]!.body).not.toHaveProperty("cost_credits");
  });

  it("maps Safari mp4 to m4a and passes language", async () => {
    const h = harness();
    await transcribeDictation(h.env, h.input({ contentType: "audio/mp4", language: "ES" }));
    expect(h.providerCalls[0]!.body).toMatchObject({ input_audio: { format: "m4a" }, language: "es" });
  });

  it("uses the Space setting when the plan allows it and falls back with a reason when it does not", async () => {
    const allowed = harness();
    const ok = await transcribeDictation(allowed.env, allowed.input({ configJson: JSON.stringify({ productConfig: { modelConfig: { sttModel: "openai/whisper-large-v3-turbo" } } }) }));
    expect(ok).toMatchObject({ ok: true, body: { model: "openai/whisper-large-v3-turbo" } });
    const denied = harness();
    const fb = await transcribeDictation(denied.env, denied.input({ configJson: JSON.stringify({ productConfig: { modelConfig: { sttModel: "deepgram/nova-3" } } }) }));
    expect(fb).toMatchObject({ ok: true, body: { model: DEFAULT_STT_MODEL, fell_back_from: "deepgram/nova-3", fallback_reason: "not_in_plan" } });
  });

  it("Project setting overrides the Space setting", async () => {
    const h = harness();
    const result = await transcribeDictation(h.env, h.input({ plan: "growth", projectId: "proj-1",
      configJson: JSON.stringify({ productConfig: { modelConfig: { sttModel: "qwen/qwen3-asr-0.6b", projectSttModels: { "proj-1": "openai/whisper-large-v3" } } } }) }));
    expect(result).toMatchObject({ ok: true, body: { model: "openai/whisper-large-v3" } });
  });

  it("BYOK toggle: uses the Space key, no platform reservation, never the platform key", async () => {
    const h = harness({ byok: "byok-key" });
    const result = await transcribeDictation(h.env, h.input({ configJson: JSON.stringify({ productConfig: { modelConfig: { useOwnOpenRouterKey: true, sttModel: "deepgram/nova-3" } } }) }));
    expect(result).toMatchObject({ ok: true, body: { payer: "byok", model: "deepgram/nova-3" } });
    expect(h.providerCalls[0]!.auth).toBe("Bearer byok-key");
    expect(h.billingCalls).toEqual([]);
  });
  it("BYOK toggle without a key is a clear 409 and nothing is dispatched", async () => {
    const h = harness();
    const result = await transcribeDictation(h.env, h.input({ configJson: JSON.stringify({ productConfig: { modelConfig: { useOwnOpenRouterKey: true } } }) }));
    expect(result).toMatchObject({ ok: false, status: 409, body: { error_code: "byok_toggle_requires_key" } });
    expect(h.providerCalls).toEqual([]);
  });

  it("plan cap reached: 429 stt_quota_exceeded with window text, no provider call", async () => {
    const h = harness({ reserve: Response.json({ error_code: "stt_quota_exceeded", window: "day", used_seconds: 890, limit_seconds: 900, plan_tier: "free" }, { status: 402 }) });
    const result = await transcribeDictation(h.env, h.input());
    expect(result).toMatchObject({ ok: false, status: 429, body: { error_code: "stt_quota_exceeded", window: "day", limit_seconds: 900 } });
    expect((result as { body: { message: string } }).body.message).toBe("Dictation daily limit of 15 minutes reached for your plan. Try again tomorrow or upgrade for a higher limit.");
    expect(h.providerCalls).toEqual([]);
  });

  it("definite provider failure releases the hold; an unknown outcome keeps it", async () => {
    const rejected = harness({ provider: () => new Response("{}", { status: 400 }) });
    expect(await transcribeDictation(rejected.env, rejected.input())).toMatchObject({ ok: false, status: 422, body: { error_code: "audio_rejected" } });
    expect(rejected.billingCalls.map((c) => c.path)).toEqual(["reserve", "release"]);
    const timeout = harness();
    const result = await transcribeDictation(timeout.env, timeout.input({ fetchImpl: (async () => { throw new Error("timeout"); }) as unknown as typeof fetch }));
    expect(result).toMatchObject({ ok: false, status: 503, body: { error_code: "transcription_provider_unavailable" } });
    expect(timeout.billingCalls.map((c) => c.path)).toEqual(["reserve"]);
  });

  it("D-024: a timed-out first try is charged at its estimate on top of the fallback's receipt", async () => {
    const h = harness();
    let calls = 0;
    const fetchImpl = (async () => {
      if (calls++ === 0) throw new Error("timeout");
      return new Response(JSON.stringify({ text: "ok", usage: { seconds: 2, cost: 0.00001 } }), { headers: { "x-generation-id": "gen-q" } });
    }) as unknown as typeof fetch;
    expect(await transcribeDictation(h.env, h.input({ fetchImpl }))).toMatchObject({ ok: true });
    expect(h.billingCalls.map((c) => c.path)).toEqual(["reserve", "settle"]);
    expect(h.billingCalls[1]!.body.cost_usd as number).toBeGreaterThan(0.00001);
  });

  it("Whisper 5xx: retries once on qwen3-asr-0.6b, settles only that call, reports fell_back_from", async () => {
    const h = harness({ provider: (body) => body.model === "openai/whisper-large-v3-turbo" ? new Response("{}", { status: 503 })
      : new Response(JSON.stringify({ text: "ok", usage: { seconds: 2, cost: 0.00001 } }), { headers: { "x-generation-id": "gen-q" } }) });
    const result = await transcribeDictation(h.env, h.input());
    expect(result).toMatchObject({ ok: true, body: { text: "ok", model: "qwen/qwen3-asr-0.6b", fell_back_from: "openai/whisper-large-v3-turbo", fallback_reason: "provider_error_503" } });
    expect(h.providerCalls.map((c) => c.body.model)).toEqual(["openai/whisper-large-v3-turbo", "qwen/qwen3-asr-0.6b"]);
    expect(h.billingCalls.map((c) => c.path)).toEqual(["reserve", "settle"]);
    expect(h.billingCalls[1]!.body).toMatchObject({ model_id: "qwen/qwen3-asr-0.6b", generation_id: "gen-q" });
  });
  it("Whisper timeout falls back too; a 4xx does not", async () => {
    let n = 0;
    const timeoutThenOk = harness();
    const r = await transcribeDictation(timeoutThenOk.env, timeoutThenOk.input({ fetchImpl: (async (_u: string, init: RequestInit) => {
      if (n++ === 0) throw new Error("timeout");
      return new Response(JSON.stringify({ text: "hi", usage: { seconds: 1, cost: 0.00001 } }));
    }) as unknown as typeof fetch }));
    expect(r).toMatchObject({ ok: true, body: { model: "qwen/qwen3-asr-0.6b", fell_back_from: "openai/whisper-large-v3-turbo", fallback_reason: "provider_unavailable" } });
    for (const status of [400, 402, 429]) {
      const h = harness({ provider: () => new Response("{}", { status }) });
      expect(await transcribeDictation(h.env, h.input())).toMatchObject({ ok: false });
      expect(h.providerCalls).toHaveLength(1);
    }
  });
  it("D-024: a timed-out first attempt that later succeeds on the fallback is billed for the unknown attempt too", async () => {
    let n = 0;
    const h = harness();
    const r = await transcribeDictation(h.env, h.input({ fetchImpl: (async () => {
      if (n++ === 0) throw new Error("timeout");
      return new Response(JSON.stringify({ text: "hi", usage: { seconds: 1, cost: 0.00001 } }));
    }) as unknown as typeof fetch }));
    expect(r).toMatchObject({ ok: true });
    const settles = h.billingCalls.filter((c) => c.path === "settle");
    expect(settles).toHaveLength(1);
    // The first request may have been billed by the provider even though we never saw its answer.
    expect(settles[0]!.body.cost_usd as number).toBeGreaterThan(0.00001);
  });
  it("both fail: one hold released, nothing settled", async () => {
    const h = harness({ provider: () => new Response("{}", { status: 502 }) });
    expect(await transcribeDictation(h.env, h.input())).toMatchObject({ ok: false, status: 502 });
    expect(h.providerCalls).toHaveLength(2);
    expect(h.billingCalls.map((c) => c.path)).toEqual(["reserve", "release"]);
  });
  it("a Space-selected non-default model does not fall back", async () => {
    const h = harness({ provider: () => new Response("{}", { status: 503 }) });
    await transcribeDictation(h.env, h.input({ plan: "growth", configJson: JSON.stringify({ productConfig: { modelConfig: { sttModel: "x-ai/grok-stt-2.0" } } }) }));
    expect(h.providerCalls).toHaveLength(1);
  });

  it("validates type, size, language and duration before spending anything", async () => {
    const h = harness();
    expect(await transcribeDictation(h.env, h.input({ contentType: "text/plain" }))).toMatchObject({ status: 415 });
    expect(await transcribeDictation(h.env, h.input({ bytes: new Uint8Array(0) }))).toMatchObject({ status: 400 });
    expect(await transcribeDictation(h.env, h.input({ bytes: new Uint8Array(4 * 1024 * 1024 + 1) }))).toMatchObject({ status: 413 });
    expect(await transcribeDictation(h.env, h.input({ language: "english!" }))).toMatchObject({ status: 400 });
    expect(await transcribeDictation(h.env, h.input({ declaredSeconds: 301 }))).toMatchObject({ status: 413, body: { error_code: "audio_too_long" } });
    expect(h.billingCalls).toEqual([]);
    expect(h.providerCalls).toEqual([]);
  });

  it("no platform key and no BYOK key reports platform_key_unavailable (503)", async () => {
    const h = harness();
    const result = await transcribeDictation({ ...h.env, OPENROUTER_API_KEY: undefined as unknown as string }, h.input());
    expect(result).toMatchObject({ ok: false, status: 503, body: { error_code: "platform_key_unavailable" } });
  });
});

describe("helpers", () => {
  it("holds at least the size-derived seconds even if the client under-reports", () => {
    expect(estimateDictationSeconds(240_000, 1)).toBe(10);
    expect(estimateDictationSeconds(1_000, 30)).toBe(30);
    expect(estimateDictationSeconds(100)).toBe(1);
  });
  it("reads dictation config defensively", () => {
    expect(readDictationConfig("not json")).toEqual({ useOwnOpenRouterKey: false, sttModel: null, projectSttModels: {} });
    expect(readDictationConfig(JSON.stringify({ productConfig: { modelConfig: { sttModel: 5, projectSttModels: { a: "x", b: 2 } } } })).projectSttModels).toEqual({ a: "x" });
  });
  it("quota messages name the window", () => {
    expect(sttQuotaMessage("hour", 300)).toContain("hourly limit of 5 minutes");
    expect(sttQuotaMessage("week", 2400)).toContain("weekly limit of 40 minutes");
  });
});
