import { describe, expect, it } from "vitest";
import { HELP_ARTICLES, normalizeSearchText, searchHelpArticles, type HelpArticle } from "./help-index";

describe("11.G4 help index search", () => {
  it("returns every article for an empty query", () => {
    expect(searchHelpArticles("   ")).toHaveLength(HELP_ARTICLES.length);
  });

  it("requires every term to match", () => {
    const ids = searchHelpArticles("whatsapp telegram").map((a) => a.id);
    expect(ids).toEqual(["channels"]);
    expect(searchHelpArticles("whatsapp unicorn")).toEqual([]);
  });

  it("ranks title matches above summary or tag matches", () => {
    const articles: HelpArticle[] = [
      { id: "tag", title: "Other", summary: "about usage", tags: ["usage"] },
      { id: "title", title: "Usage alerts", summary: "warnings", tags: [] },
    ];
    expect(searchHelpArticles("usage", articles).map((a) => a.id)).toEqual(["title", "tag"]);
  });

  it("ignores case and accents", () => {
    expect(normalizeSearchText("  Café ")).toBe("cafe");
    expect(searchHelpArticles("CAFÉ", [{ id: "c", title: "Café menu", summary: "", tags: [] }]).map((a) => a.id)).toEqual(["c"]);
  });

  it("gives every article a unique id and a summary", () => {
    const ids = HELP_ARTICLES.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const article of HELP_ARTICLES) expect(article.summary.length).toBeGreaterThan(10);
  });
});
