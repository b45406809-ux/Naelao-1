import { describe, expect, it } from "vitest";
import { charsPerToken, chunkTextWithOffsets } from "./chunk.js";
import { chunkStructuredMarkdown } from "./chunking.js";

const chinese = "我们每天早上九点开门。周末休息。".repeat(200);

describe("chunk size follows model tokens", () => {
  it("keeps English budgets and cuts dense scripts to one character per token", () => {
    expect(charsPerToken("The shop opens at nine. ".repeat(100))).toBe(4);
    expect(charsPerToken(chinese)).toBeLessThan(1.3);
    const chunks = chunkTextWithOffsets(chinese);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(450);
      expect(chinese.slice(chunk.charOffset, chunk.charEnd)).toBe(chunk.content);
    }
  });

  it("leaves room under a 512-token limit, for other non-Latin scripts too", () => {
    for (const text of [chinese, "Магазин открывается в девять. ".repeat(200)]) {
      for (const chunk of chunkTextWithOffsets(text)) expect(chunk.content.length).toBeLessThanOrEqual(600);
    }
    for (const chunk of chunkTextWithOffsets(chinese)) expect(chunk.content.length + 2).toBeLessThan(512);
  });

  it("does the same for headed documents, and a Chinese part of an English one does not overflow", () => {
    for (const chunk of chunkStructuredMarkdown(`# 价格\n\n${chinese}`)) expect(chunk.content.length).toBeLessThanOrEqual(700);
    const mixed = `${"Plain English sentence. ".repeat(200)}\n\n${chinese}`;
    for (const chunk of chunkTextWithOffsets(mixed)) {
      const dense = chunk.content.match(/[\u3400-\u9fff]/g)?.length ?? 0;
      expect(dense + (chunk.content.length - dense) / 4).toBeLessThanOrEqual(600);
    }
  });
});
