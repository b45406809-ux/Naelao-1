import { afterEach, describe, expect, it } from "vitest";
import { parseRoute } from "../../sessions";
import { PANELS } from "../registry";
import { TOPICS, findTopics, helperQuestion, relevantTopics } from "./help-topics";

describe("help topics", () => {
  it("has a topic for every panel", () => {
    const covered = new Set<string>(TOPICS.flatMap((topic) => topic.panels ?? []));
    expect(Object.keys(PANELS).filter((id) => !covered.has(id))).toEqual([]);
  });
  it("has one of each id", () => expect(new Set(TOPICS.map((topic) => topic.id)).size).toBe(TOPICS.length));
  it("only links to pages that exist", () => {
    for (const topic of TOPICS) {
      if (topic.to) expect([topic.id, parseRoute(topic.to).kind]).not.toEqual([topic.id, "missing"]);
      expect([topic.id, Boolean(topic.to)]).toEqual([topic.id, Boolean(topic.open)]);
    }
  });
  it("is short and plain", () => {
    for (const topic of TOPICS) {
      expect([topic.id, topic.text.length <= 480]).toEqual([topic.id, true]);
      expect(`${topic.title} ${topic.text}`).not.toMatch(/\bgroups?\b|—/i);
    }
  });
});

describe("help search", () => {
  it("lists everything without a question", () => expect(findTopics("  ")).toHaveLength(TOPICS.length));
  it("puts a hit in the title first", () => expect(findTopics("credits")[0]?.id).toBe("usage"));
  it("finds by other words, without accents or capitals", () => { expect(findTopics("WhatsÁpp").map((item) => item.id)).toContain("messaging"); });
  it("needs every word", () => expect(findTopics("whatsapp zebra")).toEqual([]));
  it("ignores filler words in a question", () => expect(findTopics("how do I delete my account").map((item) => item.id)).toContain("data"));
});

describe("Naelao helper", () => {
  it("picks the topics a question is about", () => {
    expect(relevantTopics("how can I connect my WhatsApp?")[0]?.id).toBe("messaging");
    expect(relevantTopics("where did my credits go")[0]?.id).toBe("usage");
    expect(relevantTopics("zebra")).toEqual([]);
    expect(relevantTopics("how do I")).toEqual([]);
  });
  it("sends the question with a few help notes, kept small", () => {
    const sent = helperQuestion("how do I schedule a daily report");
    expect(sent.startsWith("how do I schedule a daily report\n\n")).toBe(true);
    expect(sent).toContain("Do not invent features");
    expect(sent).toContain(TOPICS.find((topic) => topic.id === "schedules")!.text);
    expect(sent.match(/^- /gm)!.length).toBeLessThanOrEqual(3);
    expect(sent.length).toBeLessThan(1900);
  });
  it("still asks for honesty when no note fits", () => {
    const sent = helperQuestion("zebra");
    expect(sent).toContain("Do not invent features");
    expect(sent).not.toMatch(/^- /m);
  });
});

describe("help in the reader's language", () => {
  const page = globalThis as { document?: unknown };
  afterEach(() => { delete page.document; });
  const topic = (id: string) => TOPICS.find((item) => item.id === id)!;

  it("shows and searches the translated text and words", () => {
    const english = { text: topic("schedules").text, words: topic("schedules").words };
    page.document = { documentElement: { lang: "es" } };
    expect(topic("schedules").text).not.toBe(english.text);
    expect(topic("schedules").words).not.toBe(english.words);
    expect(findTopics("semanal").map((item) => item.id)).toContain("schedules");
    expect(topic("first-bot").text).toContain("Contratar un bot");
    expect(topic("api-docs").text).toContain('{"message": "..."}');
    expect(topic("api-docs").text).not.toContain("{url}");
  });
  it("sends the helper English notes whatever the page language", () => {
    const question = "how do I schedule a daily report";
    const english = helperQuestion(question);
    const ids = relevantTopics(question).map((item) => item.id);
    page.document = { documentElement: { lang: "es" } };
    expect(relevantTopics(question).map((item) => item.id)).toEqual(ids);
    expect(helperQuestion(question)).toBe(english);
  });
});
