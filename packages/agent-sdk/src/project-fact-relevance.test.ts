import { describe, expect, it } from "vitest";
import { meaningfulFactTokens, memoryTokens, projectFactRelevance } from "./project-fact-relevance.js";

describe("project fact relevance", () => {
  it("ignores natural-language stop words and accepts complete fact intent", () => {
    expect(meaningfulFactTokens("What is the refund window?")).toEqual(["refund", "window"]);
    expect(projectFactRelevance("What is the refund window?", "refund policy window 30 days")).toBe(1);
  });

  it("rejects a cross-thread fact that only matches part of the query", () => {
    expect(projectFactRelevance("refund window", "refund policy 30 days")).toBe(0.5);
    expect(projectFactRelevance("refund window", "shipping window 5 days")).toBe(0.5);
  });
});

// D05.8.2: one Unicode-aware tokenizer for every memory surface. The old [^a-z0-9] split dropped
// whole scripts, so a non-Latin recall could never match the fact it was asked about.
describe("memoryTokens multilingual recall table", () => {
  const cases: Array<{ language: string; query: string; fact: string }> = [
    { language: "English", query: "launch budget", fact: "The launch budget is 100" },
    { language: "Arabic", query: "ميزانية الإطلاق", fact: "ميزانية الإطلاق 100 دولار" },
    { language: "Hebrew", query: "תקציב ההשקה", fact: "תקציב ההשקה הוא 100" },
    { language: "Chinese", query: "发布预算", fact: "发布预算是一百美元" },
    { language: "Japanese", query: "発売予算", fact: "発売予算は100ドルです" },
    { language: "Hindi", query: "लॉन्च बजट", fact: "लॉन्च बजट 100 डॉलर है" },
    { language: "French", query: "budget de lancement", fact: "Le budget de lancement est 100" },
    { language: "Russian", query: "бюджет запуска", fact: "Бюджет запуска равен 100" },
    { language: "Korean", query: "출시 예산", fact: "출시 예산은 100달러" },
    { language: "Emoji entity", query: "🚀 launch", fact: "🚀 launch budget 100" },
  ];

  it.each(cases)("recalls a $language fact from a natural-language query", ({ query, fact }) => {
    expect(projectFactRelevance(query, fact)).toBeGreaterThanOrEqual(0.5);
    const factTokens = new Set(memoryTokens(fact));
    expect(memoryTokens(query).some((token) => factTokens.has(token))).toBe(true);
  });

  it("keeps accented Latin letters and combining marks inside one token", () => {
    expect(memoryTokens("café naïve")).toEqual(["café", "naïve"]);
    expect(memoryTokens("लॉन्च")).toEqual(["लॉन्च"]);
  });

  it("splits CJK text into character bigrams", () => {
    expect(memoryTokens("発売予算")).toEqual(["発売", "売予", "予算"]);
  });
});
