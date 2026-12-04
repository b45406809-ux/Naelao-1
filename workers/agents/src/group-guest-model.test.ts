import { describe, expect, it } from "vitest";
import { isGuestOpenRouterModelId, selectGroupGuestModel } from "./group-guest-model.js";

describe("group guest model selection", () => {
  it("gives the target bot owner's configured guest model precedence over caller input", () => {
    expect(selectGroupGuestModel("openrouter/caller/model", "openrouter/z-ai/glm-5.3-flash"))
      .toBe("openrouter/z-ai/glm-5.3-flash");
  });

  it("keeps legacy/default behavior when the bot owner has not configured a guest model", () => {
    expect(selectGroupGuestModel("openrouter/caller/model")).toBe("openrouter/caller/model");
    expect(selectGroupGuestModel(undefined)).toBeUndefined();
  });

  it("accepts only bounded OpenRouter provider/model ids", () => {
    expect(isGuestOpenRouterModelId("openrouter/z-ai/glm-5.3-flash")).toBe(true);
    expect(isGuestOpenRouterModelId("openrouter/z-ai")).toBe(false);
    expect(isGuestOpenRouterModelId("local/model")).toBe(false);
    expect(isGuestOpenRouterModelId(" ")).toBe(false);
  });
});
