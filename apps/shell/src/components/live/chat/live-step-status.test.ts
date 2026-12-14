import { describe, expect, it } from "vitest";
import { liveStepStatus } from "./live-step-status";

describe("liveStepStatus", () => {
  it("says the bot is thinking before any step exists", () => {
    expect(liveStepStatus([])).toBe("is thinking");
  });

  it("shows a past-tense step label as written, never as 'is ran …'", () => {
    const text = liveStepStatus(["Searched for a matching capability", "Chose approach: L4", "Decided to use a tool", "Ran Delegate"]);
    expect(text).toBe("· Ran Delegate · step 4");
    expect(text).not.toMatch(/\bis\b/);
  });
});
