import { describe, expect, it } from "vitest";
import { creditLabel, fitBotFor } from "./workflow-fit";

describe("workflow fit", () => {
  const bots = [{ id: "a", name: "Front desk", description: "Answers the shop inbox" }, { id: "b", name: "Stock keeper" }];
  it("matches a bot by an area word", () => {
    expect(fitBotFor(["inventory", "stock"], bots)?.bot.id).toBe("b");
    expect(fitBotFor(["inbox"], bots)).toEqual({ bot: bots[0], role: "inbox" });
    expect(fitBotFor(["sales"], bots)).toBeNull();
    expect(fitBotFor(["ink"], [{ id: "c", name: "Thinker" }])).toBeNull();
  });
  it("labels credits honestly", () => {
    expect(creditLabel({ per_run: 10, measured: false, runs_measured: 0 }, 40)).toBe("~10 credits a run (est.) · cap 40");
    expect(creditLabel({ per_run: 12, measured: true, runs_measured: 1 }, 40)).toBe("12 credits a run · from 1 run here");
    expect(creditLabel({ per_run: null, measured: false, runs_measured: 0 }, 0)).toBe("Credits not estimated");
  });
});
