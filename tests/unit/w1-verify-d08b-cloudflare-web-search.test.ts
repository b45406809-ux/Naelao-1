// W1 verification (D08b.8 item 2): provider-selection and result-shaping T0 for the Cloudflare web
// search module. Each assertion fails if the corresponding guard is removed from the module.
import { describe, expect, it, vi } from "vitest";
import { searchCloudflareWeb, webSearchSourceUrl } from "../../workers/knowledge/src/cloudflare-web-search.ts";

const config = { CLOUDFLARE_WEB_SEARCH_GATEWAY_ID: "gw-1", CLOUDFLARE_WEB_SEARCH_BYOK_ALIAS: "alias_1" };
function binding(payload: unknown, ok = true) {
  const websearch = vi.fn(async () => new Response(JSON.stringify(payload), { status: ok ? 200 : 502, headers: { "content-type": "application/json" } }));
  return { ai: { websearch } as unknown as Ai, websearch };
}

describe("W1 verify D08b.8.2 Cloudflare web search provider selection", () => {
  it("defaults to the ceramic provider and forwards the gateway, alias and capped limit", async () => {
    const { ai, websearch } = binding({ items: [] });
    await expect(searchCloudflareWeb(ai, config, "kettles", 50)).resolves.toEqual({ provider: "ceramic", results: [] });
    expect(websearch).toHaveBeenCalledWith({ gatewayId: "gw-1", byokAlias: "alias_1", provider: "ceramic", query: "kettles", limit: 10 });
  });

  it("accepts exa and linkup and rejects any other provider without a network call", async () => {
    for (const provider of ["exa", "linkup"]) {
      const { ai, websearch } = binding({ items: [] });
      await expect(searchCloudflareWeb(ai, { ...config, CLOUDFLARE_WEB_SEARCH_PROVIDER: provider }, "q", 3)).resolves.toMatchObject({ provider });
      expect(websearch.mock.calls[0]![0]).toMatchObject({ provider });
    }
    const { ai, websearch } = binding({ items: [] });
    await expect(searchCloudflareWeb(ai, { ...config, CLOUDFLARE_WEB_SEARCH_PROVIDER: "bing" }, "q", 3)).resolves.toBeNull();
    expect(websearch).not.toHaveBeenCalled();
  });

  it("returns null without calling the gateway when the gateway id, alias or binding is missing or malformed", async () => {
    const { ai, websearch } = binding({ items: [] });
    await expect(searchCloudflareWeb(ai, { ...config, CLOUDFLARE_WEB_SEARCH_GATEWAY_ID: "  " }, "q", 3)).resolves.toBeNull();
    await expect(searchCloudflareWeb(ai, { ...config, CLOUDFLARE_WEB_SEARCH_BYOK_ALIAS: "bad alias!" }, "q", 3)).resolves.toBeNull();
    await expect(searchCloudflareWeb(ai, { CLOUDFLARE_WEB_SEARCH_GATEWAY_ID: "gw-1" }, "q", 3)).resolves.toBeNull();
    await expect(searchCloudflareWeb(undefined as unknown as Ai, config, "q", 3)).resolves.toBeNull();
    expect(websearch).not.toHaveBeenCalled();
  });

  it("fails closed on a provider error and on a response without an items array", async () => {
    await expect(searchCloudflareWeb(binding({}, false).ai, config, "q", 3)).rejects.toThrow("cloudflare_web_search_failed");
    await expect(searchCloudflareWeb(binding({ nope: true }).ai, config, "q", 3)).rejects.toThrow("cloudflare_web_search_invalid_response");
  });

  it("keeps only credential-free http(s) URLs, de-duplicates them and bounds title and content", async () => {
    const long = "x".repeat(5000);
    const { ai } = binding({ items: [
      { url: "https://example.com/a", title: "A", description: long },
      { url: "https://example.com/a", title: "dup" },
      { url: "javascript:alert(1)", title: "bad" },
      { url: "https://user:pw@example.com/", title: "creds" },
      null,
      { url: "http://example.org/b", title: "B" },
    ] });
    const out = await searchCloudflareWeb(ai, config, "q", 10);
    expect(out!.results.map((r) => r.url)).toEqual(["https://example.com/a", "http://example.org/b"]);
    expect(out!.results[0]!.content.length).toBe(2000);
    expect(webSearchSourceUrl("ftp://example.com")).toBeNull();
    expect(webSearchSourceUrl("https://example.com/" + "a".repeat(2100))).toBeNull();
  });
});
