import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { webSearchSourceUrl } from "./cloudflare-web-search.js";

const FIXTURE_DIR = new URL("../../../tests/fixtures/web-search/tavily/", import.meta.url);

interface TavilyResult {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
}

interface TavilyFixture {
  fixture_id: string;
  provider: string;
  recorded_status: number;
  recorded_body: { results?: TavilyResult[] };
}

// Mirrors the Tavily result mapping in workers/knowledge/src/index.ts (search provider route,
// the flatMap over `data.results` around lines 4049-4058) with snippets_only unset, so the
// title and content caps are the non-snippets-only values. index.ts keeps this logic inline and
// unexported; it is copied here rather than refactoring the worker.
const WEB_SEARCH_CONTENT_CAP = 100_000; // index.ts line 3979
const MAX_RESULTS = 3;

function normalizeTavilyBody(body: { results?: TavilyResult[] }) {
  return (body.results ?? []).slice(0, MAX_RESULTS).flatMap((r) => {
    const sourceUrl = webSearchSourceUrl(r.url);
    if (!sourceUrl) return [];
    return [{
      title: r.title ?? "",
      url: sourceUrl,
      content: (r.content ?? "").slice(0, WEB_SEARCH_CONTENT_CAP),
      score: r.score ?? 0,
    }];
  });
}

function loadFixtures(): TavilyFixture[] {
  // Explicit list: the workers typings do not expose readdirSync. Keep in sync with tests/fixtures/web-search/tavily/.
  const names = ["tavily-empty-basic.json", "tavily-kettle-basic.json", "tavily-rtl-basic.json"];
  return names.map((name) => JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), "utf8")) as TavilyFixture);
}

describe("Tavily web search replay (D08b.M1.a T1)", () => {
  it("replays every recorded Tavily response without network calls", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("replay must not call fetch");
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const fixtures = loadFixtures();
      expect(fixtures.length).toBeGreaterThan(0);

      for (const fixture of fixtures) {
        expect(fixture.provider, fixture.fixture_id).toBe("tavily");
        expect(fixture.recorded_status, fixture.fixture_id).toBe(200);
        const recorded = fixture.recorded_body.results ?? [];
        expect(recorded.length, fixture.fixture_id).toBeGreaterThan(0);

        const normalized = normalizeTavilyBody(fixture.recorded_body);
        expect(normalized.length, fixture.fixture_id).toBeGreaterThan(0);
        for (const result of normalized) {
          expect(result.url, fixture.fixture_id).toMatch(/^https?:\/\//);
          expect(typeof result.title, fixture.fixture_id).toBe("string");
          expect(typeof result.score, fixture.fixture_id).toBe("number");
          expect(Number.isFinite(result.score), fixture.fixture_id).toBe(true);
        }
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
