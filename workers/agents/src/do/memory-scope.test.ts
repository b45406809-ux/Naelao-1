import { describe, expect, it } from "vitest";
import { memoryScopeFor } from "./NaelaoAgentDO.js";

describe("where a bot's memory is kept", () => {
  it("keeps the Space bot's memory with the assistant's and another bot's with its own", () => {
    expect(memoryScopeFor(undefined, false)).toBe("_assistant");
    expect(memoryScopeFor("space-bot-project", true)).toBe("_assistant");
    expect(memoryScopeFor("shop-bot", false)).toBe("shop-bot");
  });
});
