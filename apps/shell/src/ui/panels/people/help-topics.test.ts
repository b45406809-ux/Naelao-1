import { describe, expect, it } from "vitest";
import { TOPICS, findTopics } from "./help-topics";

describe("help search", () => {
  it("lists everything without a question", () => expect(findTopics("  ")).toHaveLength(TOPICS.length));
  it("puts a hit in the title first", () => expect(findTopics("credits")[0]?.id).toBe("usage"));
  it("finds by other words, without accents or capitals", () => { expect(findTopics("WhatsÁpp").map((item) => item.id)).toEqual(["channels"]); });
  it("needs every word", () => expect(findTopics("whatsapp zebra")).toEqual([]));
});
