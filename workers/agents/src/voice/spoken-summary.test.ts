import { describe, expect, it, vi } from "vitest";
import { spokenReply, spokenStream } from "./spoken-summary.js";

const long = Array.from({ length: 120 }, (_, i) => `Meeting ${i} is at noon.`).join(" ");

describe("spoken form of an answer (D13.M3.1)", () => {
  it("keeps a long answer to about sixty words, ending on a sentence, and points to the chat", () => {
    const said = spokenReply(long, "what's on my calendar tomorrow");
    expect(said.split(" ").length).toBeLessThanOrEqual(66);
    expect(said).toMatch(/noon\. The rest is in your chat\.$/);
  });
  it("reads everything when asked, and drops markup", () => {
    expect(spokenReply(long, "read me the whole list").split(" ").length).toBeGreaterThan(500);
    expect(spokenReply("## Today\n- **Call** [Sam](https://x.example/a)\n```js\n1\n```")).toBe("Today Call Sam (code is in your chat)");
  });
  it("streams sentences, and puts a filler first only when the answer is slow", async () => {
    vi.useFakeTimers();
    const read = async (reply: string | AsyncIterable<string>) => {
      if (typeof reply === "string") return [reply];
      const parts: string[] = [];
      for await (const part of reply) parts.push(part);
      return parts;
    };
    const later = (text: string, ms: number) => new Promise<string>((resolve) => setTimeout(() => resolve(text), ms));
    const quick = spokenStream(later("Done", 1_000));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await quick).toBe("Done");
    const two = spokenStream(later("Two meetings. One at noon.", 100));
    await vi.advanceTimersByTimeAsync(100);
    expect(typeof await two).not.toBe("string");
    const slow = spokenStream(later("You are free.", 4_000));
    await vi.advanceTimersByTimeAsync(1_500);
    const parts = read(await slow);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await parts).toEqual(["Let me check that. ", "You are free."]);
    vi.useRealTimers();
  });
});
