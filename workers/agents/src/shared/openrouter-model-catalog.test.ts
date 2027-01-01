import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchOpenRouterCatalog, findFreshOpenRouterPriceCandidate, findOpenRouterCatalogCandidate, isCheaperCompatiblePlannerFallback, isOpenRouterPlannerCandidate, normalizeOpenRouterCapabilities, openRouterCatalogForTest, privateHostModel, priceScheduleFromPricing, fetchOpenRouterDecisionCatalog } from "./openrouter-model-catalog.js";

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
      id: "typesafe/jev-1.16", model: "openrouter/typesafe/jev-1.16", name: "Clef Flash",
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000002,
      catalogObservedAt: new Date(now).toISOString(),
    }];
    const decisionsCard = findFreshOpenRouterPriceCandidate(catalog, "typesafe/jev-1.16", now);
    const byokCard = findOpenRouterCatalogCandidate(catalog, "openrouter/typesafe/jev-1.16");
    expect(decisionsCard).toBe(catalog[0]);
    expect(byokCard).toBe(catalog[0]);
    expect(decisionsCard?.promptPriceUsdPerToken).toBeGreaterThan(0);
    expect(decisionsCard?.completionPriceUsdPerToken).toBeGreaterThan(0);
    expect(findOpenRouterCatalogCandidate(catalog, "cloudflare/other")).toBeUndefined();
    expect(findFreshOpenRouterPriceCandidate(catalog, "typesafe/jev-1.16", now + 15 * 60_000 + 1)).toBeUndefined();
    expect(findFreshOpenRouterPriceCandidate([{ ...catalog[0], catalogObservedAt: new Date(now + 1).toISOString() }], "typesafe/jev-1.16", now)).toBeUndefined();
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
      priceSchedule: {
        model: "openrouter/vendor/model-a", source: "catalog", observedAt: new Date(1).toISOString(),
        tiers: [{ fromInputTokens: 0, inUsdPer1M: expect.closeTo(1, 9), outUsdPer1M: expect.closeTo(2, 9) }],
      },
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

describe("OpenRouter catalog price schedules (WP2)", () => {
  type FixtureRow = { id: string; pricing: Record<string, unknown> };
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("./__fixtures__/openrouter-models-pricing.json", import.meta.url)), "utf8")) as { data: FixtureRow[] };
  const NOW = Date.parse("2026-12-11T12:00:00Z");
  const parseAt = (now: number, data: unknown[]) => openRouterCatalogForTest.parse({ data }, now, new Date(now).toISOString());
  const fixtureModel = (id: string, now = NOW) => {
    const found = parseAt(now, fixture.data).find(candidate => candidate.id === id);
    if (!found) throw new Error(`fixture missing ${id}`);
    return found;
  };
  const row = (id: string, pricing: Record<string, unknown>) => ({ id, name: id, pricing });
  const base = { prompt: "0.000001", completion: "0.000002" };
  const close = (tier: { inUsdPer1M: number; outUsdPer1M: number; cacheReadUsdPer1M?: number } | undefined, expected: { in: number; out: number; cache?: number }) => {
    expect(tier?.inUsdPer1M).toBeCloseTo(expected.in, 9);
    expect(tier?.outUsdPer1M).toBeCloseTo(expected.out, 9);
    if (expected.cache === undefined) expect(tier).not.toHaveProperty("cacheReadUsdPer1M");
    else expect(tier?.cacheReadUsdPer1M).toBeCloseTo(expected.cache, 9);
  };

  it("parses the GLM 5.3 Flash fixture into one tier with a cache read price", () => {
    const schedule = fixtureModel("z-ai/glm-5.3-flash").priceSchedule;
    expect(schedule).toMatchObject({ model: "openrouter/z-ai/glm-5.3-flash", source: "catalog", observedAt: new Date(NOW).toISOString() });
    expect(schedule?.tiers).toHaveLength(1);
    expect(schedule?.tiers[0]?.fromInputTokens).toBe(0);
    close(schedule?.tiers[0], { in: 0.105, out: 0.34, cache: 0.02 });
  });

  it("parses the Claude Haiku 5.5 fixture into a base tier and a tier from 100,001 tokens", () => {
    // Looked up by its pricing shape: worker source must not carry provider model literals (D06.M1.1.a).
    const longContextRow = fixture.data.find(entry => (entry.pricing.overrides as Array<{ min_prompt_tokens?: number }> | undefined)?.length === 1
      && (entry.pricing.overrides as Array<{ min_prompt_tokens?: number }>)[0]?.min_prompt_tokens === 100_000);
    if (!longContextRow) throw new Error("fixture missing the one-tier long-context entry");
    const tiers = fixtureModel(longContextRow.id).priceSchedule?.tiers;
    expect(tiers).toHaveLength(2);
    expect(tiers?.[0]?.fromInputTokens).toBe(0);
    close(tiers?.[0], { in: 0.1, out: 0.5, cache: 0.01 });
    expect(tiers?.[1]?.fromInputTokens).toBe(100_001);
    close(tiers?.[1], { in: 0.5, out: 2.5, cache: 0.05 });
  });

  it("parses the Qwen 3.7 Flash fixture into three tiers from 0, 32,001 and 256,001 tokens", () => {
    const tiers = fixtureModel("qwen/qwen3.7-flash").priceSchedule?.tiers;
    expect(tiers?.map(tier => tier.fromInputTokens)).toEqual([0, 32_001, 256_001]);
    close(tiers?.[0], { in: 0.03, out: 0.13, cache: 0.006 });
    close(tiers?.[1], { in: 0.1, out: 0.4, cache: 0.02 });
    close(tiers?.[2], { in: 0.2, out: 0.8, cache: 0.04 });
  });

  it("resolves the MiniMax time-of-day price for the UTC window that contains the instant", () => {
    const inWrapWindow = fixtureModel("minimax/minimax-m3.1-flash", Date.parse("2026-12-11T20:00:00Z")).priceSchedule;
    const inDayWindow = fixtureModel("minimax/minimax-m3.1-flash", NOW).priceSchedule;
    expect(inWrapWindow?.tiers).toHaveLength(1);
    expect(inDayWindow?.tiers).toHaveLength(1);
    close(inWrapWindow?.tiers[0], { in: 0.075, out: 0.3, cache: 0.0075 });
    close(inDayWindow?.tiers[0], { in: 0.15, out: 0.6, cache: 0.015 });
  });

  it("switches the MiniMax price exactly at the window boundaries (end exclusive, start inclusive)", () => {
    const at = (hhmm: string) => fixtureModel("minimax/minimax-m3.1-flash", Date.parse(`2026-12-11T${hhmm}:00Z`)).priceSchedule?.tiers[0];
    close(at("00:59"), { in: 0.075, out: 0.3, cache: 0.0075 });
    close(at("01:00"), { in: 0.15, out: 0.6, cache: 0.015 });
    close(at("14:59"), { in: 0.15, out: 0.6, cache: 0.015 });
    close(at("15:00"), { in: 0.075, out: 0.3, cache: 0.0075 });
  });

  it("parses the plain GLM 4.7 Flash fixture without a cache read key", () => {
    const schedule = fixtureModel("z-ai/glm-4.7-flash").priceSchedule;
    expect(schedule?.tiers).toHaveLength(1);
    close(schedule?.tiers[0], { in: 0.0605, out: 0.4 });
  });

  it("keeps the existing per-token price fields unchanged for every fixture entry", () => {
    for (const entry of fixture.data) {
      const candidate = fixtureModel(entry.id);
      expect(candidate.promptPriceUsdPerToken).toBe(Number(entry.pricing.prompt));
      expect(candidate.completionPriceUsdPerToken).toBe(Number(entry.pricing.completion));
    }
  });

  it("starts a tier at min_prompt_tokens + 1 so the threshold itself keeps the base price", () => {
    const schedule = priceScheduleFromPricing("openrouter/synthetic", { ...base, overrides: [{ min_prompt_tokens: 100000, prompt: "0.000003" }] }, NOW, "2026-12-11T12:00:00.000Z");
    expect(schedule?.tiers.map(tier => tier.fromInputTokens)).toEqual([0, 100_001]);
    close(schedule?.tiers[0], { in: 1, out: 2 });
    close(schedule?.tiers[1], { in: 3, out: 2 });
  });

  it("applies a time-window override only inside its UTC window (start inclusive, end exclusive)", () => {
    const pricing = { ...base, overrides: [{ utc_start: 900, utc_end: 1700, prompt: "0.000005" }] };
    const at = (hhmm: string) => priceScheduleFromPricing("openrouter/synthetic", pricing, Date.parse(`2026-12-11T${hhmm}:00Z`), "x")?.tiers[0];
    close(at("08:59"), { in: 1, out: 2 });
    close(at("09:00"), { in: 5, out: 2 });
    close(at("16:59"), { in: 5, out: 2 });
    close(at("17:00"), { in: 1, out: 2 });
  });

  it("applies a window that wraps past midnight", () => {
    const pricing = { ...base, overrides: [{ utc_start: 2200, utc_end: 300, prompt: "0.000005" }] };
    const at = (hhmm: string) => priceScheduleFromPricing("openrouter/synthetic", pricing, Date.parse(`2026-12-11T${hhmm}:00Z`), "x")?.tiers[0];
    close(at("21:59"), { in: 1, out: 2 });
    close(at("22:00"), { in: 5, out: 2 });
    close(at("23:30"), { in: 5, out: 2 });
    close(at("02:59"), { in: 5, out: 2 });
    close(at("03:00"), { in: 1, out: 2 });
  });

  it("limits a utc_days override to the listed weekdays (names case-insensitive, or 0 = Sunday)", () => {
    const pricing = { ...base, overrides: [{ utc_days: ["SAT", 0], prompt: "0.000005" }] };
    const priceOn = (day: string) => priceScheduleFromPricing("openrouter/synthetic", pricing, Date.parse(`${day}T10:00:00Z`), "x")?.tiers[0]?.inUsdPer1M;
    expect(priceOn("2026-12-11")).toBeCloseTo(1, 9); // Friday
    expect(priceOn("2026-12-12")).toBeCloseTo(5, 9); // Saturday
    expect(priceOn("2026-12-13")).toBeCloseTo(5, 9); // Sunday
    expect(priceOn("2026-12-14")).toBeCloseTo(1, 9); // Monday
  });

  it("returns undefined for an override with an unrecognised condition field", () => {
    expect(priceScheduleFromPricing("openrouter/synthetic", { ...base, overrides: [{ region: "eu", prompt: "0.000003" }] }, NOW, "x")).toBeUndefined();
  });

  it("leaves a candidate without priceSchedule and otherwise unchanged when a condition field is unknown", () => {
    const withUnknown = parseAt(NOW, [row("vendor/a", { ...base, overrides: [{ region: "eu", prompt: "0.000003" }] })])[0];
    const plain = parseAt(NOW, [row("vendor/a", base)])[0];
    const { priceSchedule: _ignored, ...rest } = plain!;
    expect(withUnknown).not.toHaveProperty("priceSchedule");
    expect(withUnknown).toEqual(rest);
  });

  it("returns undefined for malformed condition values or structure", () => {
    const malformed: unknown[] = [
      { min_prompt_tokens: -5, prompt: "0.000003" },
      { min_prompt_tokens: "abc", prompt: "0.000003" },
      { min_prompt_tokens: 1.5, prompt: "0.000003" },
      { utc_start: 900, prompt: "0.000003" },
      { utc_start: 900, utc_end: 2500, prompt: "0.000003" },
      { utc_days: ["funday"], prompt: "0.000003" },
      { utc_days: "sat", prompt: "0.000003" },
      { prompt: "not-a-price" },
      null,
    ];
    for (const override of malformed) {
      expect(priceScheduleFromPricing("openrouter/synthetic", { ...base, overrides: [override] }, NOW, "x")).toBeUndefined();
    }
    expect(priceScheduleFromPricing("openrouter/synthetic", { ...base, overrides: {} }, NOW, "x")).toBeUndefined();
    expect(priceScheduleFromPricing("openrouter/synthetic", { completion: "0.000002" }, NOW, "x")).toBeUndefined();
  });

  it("keeps the rest of the candidate unchanged when a malformed tier is present", () => {
    const malformed = parseAt(NOW, [row("vendor/b", { ...base, overrides: [{ min_prompt_tokens: -5, prompt: "0.000003" }] })])[0];
    expect(malformed).not.toHaveProperty("priceSchedule");
    expect(malformed).toMatchObject({ promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000002 });
  });

  it("lets later entries win per key and inherits absent keys from earlier entries or the base", () => {
    const schedule = priceScheduleFromPricing("openrouter/synthetic", {
      prompt: "0.000001", completion: "0.000002", input_cache_read: "0.0000001",
      overrides: [{ prompt: "0.000002", input_cache_read: "0.0000002" }, { prompt: "0.000003" }],
    }, NOW, "x");
    expect(schedule?.tiers).toHaveLength(1);
    close(schedule?.tiers[0], { in: 3, out: 2, cache: 0.2 });
  });
});

describe("decision model price cards", () => {
  it("reads the decisions list, which the default model list leaves out", async () => {
    openRouterCatalogForTest.reset();
    const fetcher = vi.fn(async () => Response.json({ data: [{ id: "typesafe/jev-1.16", name: "Jev", context_length: 262144,
      pricing: { prompt: "0.000000021", completion: "0" }, architecture: { input_modalities: ["text"], output_modalities: ["decisions"] } }] }));
    const catalog = await fetchOpenRouterDecisionCatalog({ fetch: fetcher as never });
    expect(String((fetcher.mock.calls[0] as unknown[])[0])).toContain("output_modalities=decisions");
    expect(findFreshOpenRouterPriceCandidate(catalog, "typesafe/jev-1.16")?.promptPriceUsdPerToken).toBe(0.000000021);
  });
});

describe("models with no host that keeps nothing", () => {
  const zdr = async () => new Response(JSON.stringify({ data: [{ model_id: "vendor/private", supported_parameters: ["tools"] }] }));
  it("replaces a saved choice with the default and keeps usable ones", async () => {
    const options = { fetch: zdr as unknown as typeof fetch };
    expect(await privateHostModel("openrouter/qwen/qwen3.8-flash", undefined, options)).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(await privateHostModel("openrouter/anthropic/claude-fable-5.2", undefined, options)).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(await privateHostModel("openrouter/vendor/stores", undefined, options)).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(await privateHostModel("openrouter/vendor/private:nitro", undefined, options)).toBe("openrouter/vendor/private:nitro");
  });
  it("changes nothing else when the list cannot be read", async () => {
    const options = { fetch: (async () => { throw new Error("offline"); }) as unknown as typeof fetch };
    expect(await privateHostModel("openrouter/vendor/stores", undefined, options)).toBe("openrouter/vendor/stores");
  });
});

describe("published scores", () => {
  it("keeps the scores OpenRouter publishes and leaves the rest unknown", async () => {
    const catalog = await fetchOpenRouterCatalog("key-for-published-scores", { cacheMs: 0, fetch: (async () => new Response(JSON.stringify({ data: [
      { id: "vendor/scored", benchmarks: { artificial_analysis: { intelligence_index: 37, coding_index: null, coding_agent_index: 46, agentic_index: null } } },
      { id: "vendor/unscored" },
    ] }))) as typeof fetch });
    expect(catalog.find((one) => one.id === "vendor/scored")?.publishedScores).toEqual({ general: 37, coding: 46 });
    expect(catalog.find((one) => one.id === "vendor/unscored")?.publishedScores).toBeUndefined();
  });
});
