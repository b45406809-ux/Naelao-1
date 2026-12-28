import { describe, expect, it, vi } from "vitest";
import { spokenReply, withFiller } from "./spoken-summary.js";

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
  it("speaks a filler only when the answer is slow", async () => {
    vi.useFakeTimers();
    const say = vi.fn(async () => {});
    const quick = withFiller(new Promise(r => setTimeout(() => r("a"), 1_000)), say);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await quick).toBe("a");
    expect(say).not.toHaveBeenCalled();
    const slow = withFiller(new Promise(r => setTimeout(() => r("b"), 4_000)), say);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await slow).toBe("b");
    expect(say).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
