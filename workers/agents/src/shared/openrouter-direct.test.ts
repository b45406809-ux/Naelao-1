import { describe, expect, it, vi } from "vitest";
import { OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";
import {
  OPENROUTER_CHAT_COMPLETIONS_URL, buildUniversalBody, openRouterChatHeaders, openRouterChatRouting, openRouterComplete,
  openRouterModelId, canAuthenticateLlm, authorizedFailoversForModel,
} from "./ai-client.js";
import {
  OPENROUTER_EMBEDDINGS_URL, audioFormatForMime, createMediaClient, parseAudioStream, resamplePcm16, wavFromPcm16,
} from "./openrouter-media.js";
import { GatewayReasoner } from "../script-engine/reasoner.js";
import { synthesizeVoicePcm } from "../voice/pcm-speech.js";
import { runModalityTask } from "../media/modality-task.js";
import { mediaModelsFromConfigJson } from "./media-models.js";
import { OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";

const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = { id: "z-ai/glm-5.3-flash", model: GLM, name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() } as never;
const DECIDE_INPUT = { goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never;
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const chatOk = (content: string) => Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });

describe("direct OpenRouter chat", () => {
  it("builds the cheapest-provider body with the stripped model id", () => {
    const body = JSON.parse(buildUniversalBody({ ctx: { spaceId: "s" }, query: { model: openRouterModelId(GLM), max_tokens: 10, system: "sys", messages: [{ role: "user", content: "hi" }] } }));
    expect(body.model).toBe("z-ai/glm-5.3-flash");
    expect(body.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, data_collection: "deny", zdr: true });
    expect(openRouterChatRouting().provider).toEqual(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider);
    expect(openRouterChatHeaders({ openRouterApiKey: "k" }).authorization).toBe("Bearer k");
  });

  it("a GLM decision goes to openrouter.ai with stripped model id, routing, and the key; no other host is called", async () => {
    const fetcher = vi.fn(async (_url: unknown, _init?: unknown) => Response.json({
      choices: [{ message: { content: "", tool_calls: [{ id: "1", type: "function", function: { name: "answer", arguments: JSON.stringify({ text: "ok" }) } }] } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }));
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "or-key" }, fetcher: fetcher as unknown as typeof fetch,
      ctx: { spaceId: "s", model: GLM }, model: GLM,
      openRouterCapabilityEvidence: EVIDENCE,
    } as never);
    await reasoner.decide(DECIDE_INPUT).catch(() => undefined);
    expect(fetcher).toHaveBeenCalled();
    for (const call of fetcher.mock.calls) {
      expect(String(call[0])).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
      expect(String(call[0])).not.toContain("cloudflare");
      const init = call[1] as RequestInit;
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer or-key");
      const body = JSON.parse(init.body as string);
      expect(body.model).toBe("z-ai/glm-5.3-flash");
      expect(body.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, data_collection: "deny", zdr: true });
    }
  });

  it("missing key: no request is sent and the reasoner reports openrouter_key_missing", async () => {
    const fetcher = vi.fn();
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: {}, fetcher: fetcher as unknown as typeof fetch, ctx: { spaceId: "s", model: GLM }, model: GLM,
      openRouterCapabilityEvidence: EVIDENCE,
    } as never);
    const decision = await reasoner.decide(DECIDE_INPUT);
    expect(decision).toMatchObject({ action: "give_up" });
    expect((decision as { reason: string }).reason).toContain("openrouter_key_missing");
    expect(fetcher).not.toHaveBeenCalled();
    expect(canAuthenticateLlm({})).toBe(false);
  });

  it("a non-openrouter model (e.g. a stale @cf id) is refused, never rerouted", async () => {
    const fetcher = vi.fn();
    const model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch, ctx: { spaceId: "s", model }, model } as never);
    const decision = await reasoner.decide(DECIDE_INPUT);
    expect(decision).toMatchObject({ action: "give_up" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("openRouterComplete fails fast without a key and posts to openrouter.ai with one", async () => {
    await expect(openRouterComplete({ apiKey: undefined, model: GLM, prompt: "p" })).rejects.toThrow("openrouter_key_missing");
    const fetcher = vi.fn(async () => chatOk("done"));
    const out = await openRouterComplete({ apiKey: "k", model: GLM, prompt: "p", fetcher: fetcher as unknown as typeof fetch });
    expect(out.text).toBe("done");
    expect(String(fetcher.mock.calls[0]![0])).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
    expect(JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string).model).toBe("z-ai/glm-5.3-flash");
  });

  it("BYOK primaries never inherit a failover chain", () => {
    expect(authorizedFailoversForModel(GLM, [{ model: "x", apiKey: "k" }])).toEqual([]);
  });
});

describe("OpenRouter media (no Workers AI)", () => {
  it("embeddings POST to /embeddings with the stripped model id", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [{ index: 1, embedding: [3] }, { index: 0, embedding: [1, 2] }] }));
    const media = createMediaClient({ apiKey: "k", fetcher: fetcher as unknown as typeof fetch });
    expect(await media.embed(["a", "b"])).toEqual([[1, 2], [3]]);
    expect(String(fetcher.mock.calls[0]![0])).toBe(OPENROUTER_EMBEDDINGS_URL);
    expect(JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ model: "baai/bge-base-en-v1.5", input: ["a", "b"], provider: { data_collection: "deny", zdr: true } });
  });

  it("every media call fails with openrouter_key_missing and sends nothing without a key", async () => {
    const fetcher = vi.fn();
    const media = createMediaClient({ apiKey: undefined, fetcher: fetcher as unknown as typeof fetch });
    await expect(media.embed(["a"])).rejects.toThrow("openrouter_key_missing");
    await expect(media.transcribe(new Uint8Array([1]), "audio/wav")).rejects.toThrow("openrouter_key_missing");
    await expect(media.synthesize("hi")).rejects.toThrow("openrouter_key_missing");
    await expect(media.describeImage("image/png", new Uint8Array([1]), "q")).rejects.toThrow("openrouter_key_missing");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("speech-to-text uses the transcriptions route for the default speech model", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ text: " hello " })));
    const media = createMediaClient({ apiKey: "k", fetcher: fetcher as unknown as typeof fetch });
    expect(await media.transcribe(new Uint8Array([1, 2, 3]), "audio/mpeg", { languageHint: "fr" })).toBe("hello");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(JSON.parse(init.body as string)).toEqual({ model: "openai/whisper-large-v3-turbo", language: "fr",
      input_audio: { data: b64(new Uint8Array([1, 2, 3])), format: "mp3" }, provider: { data_collection: "deny", zdr: true } });
  });

  it("speech-to-text sends input_audio on a chat completion when a chat model is chosen", async () => {
    const fetcher = vi.fn(async () => chatOk(" hello world "));
    const media = createMediaClient({ apiKey: "k", models: { sttModel: "openrouter/google/gemini-2.5-flash-lite" }, fetcher: fetcher as unknown as typeof fetch });
    expect(await media.transcribe(new Uint8Array([1, 2, 3]), "audio/mpeg")).toBe("hello world");
    const body = JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.model).toBe("google/gemini-2.5-flash-lite");
    expect(body.messages[0].content[1]).toEqual({ type: "input_audio", input_audio: { data: b64(new Uint8Array([1, 2, 3])), format: "mp3" } });
    expect(audioFormatForMime("audio/wav; codecs=1")).toBe("wav");
  });

  it("image reading sends an image_url data URL to the vision model (GLM by default)", async () => {
    const fetcher = vi.fn(async () => chatOk("a cat"));
    const media = createMediaClient({ apiKey: "k", fetcher: fetcher as unknown as typeof fetch });
    expect(await media.describeImage("image/png", new Uint8Array([9]), "what?")).toBe("a cat");
    const body = JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.model).toBe("z-ai/glm-5.3-flash");
    expect(body.messages[0].content[1].image_url.url).toBe(`data:image/png;base64,${b64(new Uint8Array([9]))}`);
  });

  it("text-to-speech streams audio chunks (parser UNVERIFIED against live provider) and resamples to 16 kHz", async () => {
    const pcm24 = new Uint8Array(new Int16Array(240).map((_, i) => i * 10).buffer); // 240 samples @24k = 160 @16k
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: b64(pcm24.slice(0, 200)) } } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: b64(pcm24.slice(200)) } } }] })}`,
      "data: [DONE]", "",
    ].join("\n");
    expect(parseAudioStream(sse)).toEqual(pcm24);
    const fetcher = vi.fn(async () => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
    const media = createMediaClient({ apiKey: "k", fetcher: fetcher as unknown as typeof fetch });
    const pcm = await synthesizeVoicePcm(media, "hello");
    expect(pcm.byteLength).toBe(160 * 2);
    const body = JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string);
    expect(body).toMatchObject({ model: "openai/gpt-audio-mini", stream: true, modalities: ["text", "audio"], audio: { voice: "alloy" } });
    const wav = await media.synthesize("hello", { format: "wav", sampleRate: 24_000 });
    expect(new TextDecoder().decode(new Uint8Array(wav, 0, 4))).toBe("RIFF");
    expect(wavFromPcm16(pcm24, 24_000).length).toBe(44 + pcm24.length);
    expect(resamplePcm16(pcm24, 24_000, 24_000)).toBe(pcm24);
  });

  it("an audio error frame surfaces instead of returning partial audio", () => {
    expect(() => parseAudioStream(`data: ${JSON.stringify({ error: { message: "boom" } })}\n`)).toThrow("openrouter_audio_error:boom");
  });

  it("modality transcription runs through OpenRouter and reports it as the provider", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ text: "the transcript" })));
    const media = createMediaClient({ apiKey: "k", fetcher: fetcher as unknown as typeof fetch });
    const result = await runModalityTask(media, { task: "transcribe", mimeType: "audio/wav", bytes: new Uint8Array([1, 2]).buffer, maxOutputChars: 100 });
    expect(result).toMatchObject({ provider: "openrouter", model: "openrouter/openai/whisper-large-v3-turbo", text: "the transcript" });
    const keyless = createMediaClient({ apiKey: undefined, fetcher: fetcher as unknown as typeof fetch });
    await expect(runModalityTask(keyless, { task: "transcribe", mimeType: "audio/wav", bytes: new Uint8Array([1]).buffer, maxOutputChars: 100 }))
      .rejects.toMatchObject({ code: "openrouter_key_missing" });
  });

  it("per-Space media model overrides come from productConfig.modelConfig and reject non-OpenRouter ids", () => {
    const models = mediaModelsFromConfigJson(JSON.stringify({ productConfig: { modelConfig: {
      sttModel: "openrouter/qwen/qwen3.8-omni-flash", visionModel: "@cf/moondream/moondream3.1-9B-A2B", embeddingModel: "openrouter/thenlper/gte-base" } } }));
    expect(models.sttModel).toBe("openrouter/qwen/qwen3.8-omni-flash");
    expect(models.visionModel).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(models.embeddingModel).toBe("openrouter/thenlper/gte-base");
  });
});
