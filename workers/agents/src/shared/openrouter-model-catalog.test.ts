import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchOpenRouterCatalog, findFreshOpenRouterPriceCandidate, findOpenRouterCatalogCandidate, isCheaperCompatiblePlannerFallback, isOpenRouterPlannerCandidate, normalizeOpenRouterCapabilities, openRouterCatalogForTest } from "./openrouter-model-catalog.js";

describe("OpenRouter model catalog", () => {
  beforeEach(() => { vi.restoreAllMocks(); openRouterCatalogForTest.reset(); });

  it("preserves speech discovery without inferring tool or streaming support", () => {
    const cap = normalizeOpenRouterCapabilities({ id: "vendor/tts", model: "openrouter/vendor/tts", name: "TTS", outputModalities: ["speech"], inputModalities: ["text"] });
    expect(cap.output.has("speech")).toBe(true);
    expect(cap.tools).toBeNull();
    expect(cap.fresh).toBe(false);
  });

  it("matches both raw Decisions API IDs and qualified BYOK model IDs", () => {
    const now = 1_000_000;
    const catalog = [{
      id: "cloudflare/clef-flash", model: "openrouter/cloudflare/clef-flash", name: "Clef Flash",
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000002,
      catalogObservedAt: new Date(now).toISOString(),
    }];
    const decisionsCard = findFreshOpenRouterPriceCandidate(catalog, "cloudflare/clef-flash", now);
    const byokCard = findOpenRouterCatalogCandidate(catalog, "openrouter/cloudflare/clef-flash");
    expect(decisionsCard).toBe(catalog[0]);
    expect(byokCard).toBe(catalog[0]);
    expect(decisionsCard?.promptPriceUsdPerToken).toBeGreaterThan(0);
    expect(decisionsCard?.completionPriceUsdPerToken).toBeGreaterThan(0);
    expect(findOpenRouterCatalogCandidate(catalog, "cloudflare/other")).toBeUndefined();
    expect(findFreshOpenRouterPriceCandidate(catalog, "cloudflare/clef-flash", now + 15 * 60_000 + 1)).toBeUndefined();
    expect(findFreshOpenRouterPriceCandidate([{ ...catalog[0], catalogObservedAt: new Date(now + 1).toISOString() }], "cloudflare/clef-flash", now)).toBeUndefined();
  });

  it("validates the key and parses only bounded catalog metadata", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/auth/key")) {
        expect(init?.method).toBe("GET");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer user-key");
        return Response.json({ data: { label: "test" } });
      }
      expect(url).toBe("https://openrouter.ai/api/v1/models");
      return Response.json({ data: [
        { id: "vendor/model-a", name: "Model A", description: "A provider card summary", created: 1792520000, context_length: 32768, pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, supported_parameters: ["tools", "temperature"] },
        { id: "vendor/model-a", name: "Duplicate" },
        { id: "bad id", name: "Invalid id" },
      ] });
    });
    const models = await fetchOpenRouterCatalog("user-key", { fetch: fetcher as typeof fetch, now: 1 });
    expect(models).toEqual([{
      id: "vendor/model-a", model: "openrouter/vendor/model-a", name: "Model A", description: "A provider card summary", createdAt: 1792520000, contextLength: 32768,
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000002,
      inputModalities: ["text", "image"], outputModalities: ["text"],
      supportedParameters: ["tools", "temperature"],
      catalogObservedAt: new Date(1).toISOString(),
    }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("admits a recorded GLM model card with the required planner capabilities", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).endsWith("/auth/key")
      ? Response.json({ data: { label: "fixture" } })
      : Response.json({ data: [{
        id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", context_length: 1_000_000,
        pricing: { prompt: "0.0000001", completion: "0.0000003" },
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        supported_parameters: ["tools"],
      }] }));
    const [candidate] = await fetchOpenRouterCatalog("fixture-key", { fetch: fetcher as typeof fetch });
    expect(candidate?.model).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(isOpenRouterPlannerCandidate(candidate)).toBe(true);
  });

  it("rejects an invalid key and malformed or oversized catalogs", async () => {
    const unauthorized = vi.fn(async () => new Response("{}", { status: 401 }));
    await expect(fetchOpenRouterCatalog("bad-key", { fetch: unauthorized as typeof fetch, now: 1 })).rejects.toThrow("openrouter_key_rejected");
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expect(openRouterCatalogForTest.parse({ data: [{ id: "x".repeat(257) }] })).toEqual([]);
    expect(() => openRouterCatalogForTest.parse({ models: [] })).toThrow("openrouter_catalog_shape_invalid");
  });

  it("rejects streamed catalogs over the byte ceiling without Content-Length", async () => {
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1));
        controller.close();
      },
    });
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).endsWith("/auth/key")
      ? Response.json({ data: {} })
      : new Response(oversized));

    await expect(fetchOpenRouterCatalog("user-key", { fetch: fetcher as typeof fetch, now: 1 }))
      .rejects.toThrow("openrouter_response_too_large");
  });

  it("caches catalog data but revalidates each user's key", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).endsWith("/auth/key")
      ? Response.json({ data: {} })
      : Response.json({ data: [{ id: "vendor/model-b" }] }));
    await fetchOpenRouterCatalog("first", { fetch: fetcher as typeof fetch, now: 10, cacheMs: 1000 });
    await fetchOpenRouterCatalog("second", { fetch: fetcher as typeof fetch, now: 20, cacheMs: 1000 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("only enables fresh priced candidates whose live catalog metadata declares text and tools", () => {
    const evidence = { catalogObservedAt: new Date(1_000).toISOString(), promptPriceUsdPerToken: 0, completionPriceUsdPerToken: 0 };
    expect(isOpenRouterPlannerCandidate({ id: "a", model: "openrouter/a", name: "A", contextLength: 262_144, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], ...evidence }, 1_001)).toBe(true);
    expect(isOpenRouterPlannerCandidate({ id: "b", model: "openrouter/b", name: "B", contextLength: 262_144, inputModalities: ["text"], outputModalities: ["text"], ...evidence }, 1_001)).toBe(false);
    expect(isOpenRouterPlannerCandidate({ id: "c", model: "openrouter/c", name: "C", contextLength: 262_144, inputModalities: ["image"], outputModalities: ["text"], supportedParameters: ["tools"], ...evidence }, 1_001)).toBe(false);
    expect(isOpenRouterPlannerCandidate({ id: "d", model: "openrouter/d", name: "D", contextLength: 128_000, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], ...evidence }, 1_001)).toBe(false);
    expect(isOpenRouterPlannerCandidate({ id: "e", model: "openrouter/e", name: "E", contextLength: 262_144, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], ...evidence }, 15 * 60_000 + 1_001)).toBe(false);
  });

  it("allows only a fresh, same-payer, context-preserving fallback that is strictly cheaper", () => {
    const now = 1_001;
    const primary = { id: "vendor/primary", model: "openrouter/vendor/primary", name: "Primary", contextLength: 262_144,
      inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
      promptPriceUsdPerToken: 0.000002, completionPriceUsdPerToken: 0.000004,
      catalogObservedAt: new Date(1_000).toISOString(), payer: "platform" as const, payerPlan: "pro" };
    const fallback = { ...primary, id: "vendor/fallback", model: "openrouter/vendor/fallback", name: "Fallback",
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000003 };
    expect(isCheaperCompatiblePlannerFallback(primary, fallback, now)).toBe(true);
    expect(isCheaperCompatiblePlannerFallback(primary, { ...fallback, payer: "byok" }, now)).toBe(false);
    expect(isCheaperCompatiblePlannerFallback(primary, { ...fallback, contextLength: 16_384 }, now)).toBe(false);
    expect(isCheaperCompatiblePlannerFallback(primary, { ...fallback, promptPriceUsdPerToken: 0.000002,
      completionPriceUsdPerToken: 0.000004 }, now)).toBe(false);
    expect(isCheaperCompatiblePlannerFallback(primary, { ...fallback, catalogObservedAt: new Date(-1_000_000).toISOString() }, now)).toBe(false);
  });

  it("normalizes known media capabilities and leaves absent or stale evidence unknown", () => {
    const capabilities = normalizeOpenRouterCapabilities({
      id: "media", model: "openrouter/media", name: "Media", catalogObservedAt: new Date(10_000).toISOString(),
      inputModalities: ["text", "image", "audio", "video", "vendor_magic"],
      outputModalities: ["text", "audio"], supportedParameters: ["tools"], contextLength: 256_000,
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000002,
    }, 11_000);
    expect(capabilities).toMatchObject({ source: "openrouter_public_catalog", fresh: true, tools: true, contextTokens: 256_000 });
    expect([...capabilities.input]).toEqual(["text", "image", "audio", "video"]);
    expect([...capabilities.output]).toEqual(["text", "audio"]);
    const unknown = normalizeOpenRouterCapabilities({ id: "unknown", model: "openrouter/unknown", name: "Unknown" }, 11_000);
    expect(unknown).toMatchObject({ fresh: false, tools: null, contextTokens: null, inputUsdPerToken: null, outputUsdPerToken: null });
    expect(unknown.input.size).toBe(0);
  });
});

describe("fetchPublicOpenRouterCatalog (keyless, KV cached)", () => {
  const payload = { data: [{ id: "z-ai/glm-5.3-flash", name: "Z.ai: GLM 5.3 Flash", created: 1787752741, context_length: 1048576,
    pricing: { prompt: "0.000000105", completion: "0.00000034" }, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["tools"] }] };
  const kv = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
  it("fetches once, caches ~6h in KV, and serves stale on failure", async () => {
    const { fetchPublicOpenRouterCatalog, PUBLIC_CATALOG_TTL_MS } = await import("./openrouter-model-catalog.js");
    const store = kv(); let calls = 0; let fail = false;
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls++; expect(String(url)).toBe("https://openrouter.ai/api/v1/models"); expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return fail ? new Response("no", { status: 500 }) : Response.json(payload);
    }) as unknown as typeof fetch;
    const first = await fetchPublicOpenRouterCatalog(store as never, { fetch: fetcher, now: 1_000 });
    expect(first.models[0]).toMatchObject({ model: "openrouter/z-ai/glm-5.3-flash", inUsdPer1M: 0.105, outUsdPer1M: 0.34, tools: true });
    await fetchPublicOpenRouterCatalog(store as never, { fetch: fetcher, now: 1_000 + PUBLIC_CATALOG_TTL_MS - 1 });
    expect(calls).toBe(1);
    fail = true;
    const stale = await fetchPublicOpenRouterCatalog(store as never, { fetch: fetcher, now: 1_000 + PUBLIC_CATALOG_TTL_MS + 1 });
    expect(calls).toBe(2); expect(stale.stale).toBe(true); expect(stale.models).toHaveLength(1);
    await expect(fetchPublicOpenRouterCatalog(undefined, { fetch: fetcher })).rejects.toThrow();
  });
});
