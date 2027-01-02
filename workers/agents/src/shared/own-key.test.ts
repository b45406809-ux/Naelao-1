import { describe, expect, it } from "vitest";
import { meteredRoute, modelOutsidePlan, ownKeyAllowed, ownKeyFailure, spaceRequiresOwnKey } from "./own-key.js";

const db = (config: unknown) => ({ prepare: () => ({ bind: () => ({ first: async () => ({ config_json: JSON.stringify(config) }) }) }) }) as unknown as D1Database;

describe("a Space's own OpenRouter key", () => {
  it("names the key problem, and only a key problem", () => {
    expect(ownKeyFailure(401, "")).toBe("own_openrouter_key_rejected");
    expect(ownKeyFailure(402, "")).toBe("own_openrouter_key_out_of_credit");
    expect(ownKeyFailure(403, "Key limit exceeded (total limit)")).toBe("own_openrouter_key_out_of_credit");
    expect(ownKeyFailure(403, "flagged by moderation")).toBeNull();
    expect(ownKeyFailure(429, "rate limited")).toBeNull();
  });
  it("is for paid plans only", async () => {
    const plan = (plan_tier: string | null) => ({ prepare: () => ({ bind: () => ({ first: async () => ({ plan_tier }) }) }) }) as unknown as D1Database;
    await expect(Promise.all([null, "free", "starter", "growth", "pro"].map((tier) => ownKeyAllowed(plan(tier), "t", "s")))).resolves.toEqual([false, false, true, true, true]);
  });
  it("reads the setting and refuses to guess when the read fails", async () => {
    await expect(spaceRequiresOwnKey(db({ productConfig: { modelConfig: { useOwnOpenRouterKey: true } } }), "t", "s")).resolves.toBe(true);
    await expect(spaceRequiresOwnKey(db({}), "t", "s")).resolves.toBe(false);
    const broken = { prepare: () => { throw new Error("d1"); } } as unknown as D1Database;
    await expect(spaceRequiresOwnKey(broken, "t", "s")).rejects.toThrow("d1");
  });
  it("meters a run on Naelao's key as Naelao's, even when admission left no evidence", () => {
    const byok = { payer: "byok" as const };
    expect(meteredRoute(byok, {}, true)).toEqual({ payer: "platform" });
    expect(meteredRoute(byok, { openRouterApiKey: "k" }, true)).toBe(byok);
    expect(meteredRoute(byok, { ownKeyOnly: true }, true)).toBe(byok);
    expect(meteredRoute(byok, {}, false)).toBe(byok);
    expect(meteredRoute(null, {}, true)).toBeNull();
  });
  it("refuses a model Free does not include when Naelao's key would pay", async () => {
    const plan = (plan_tier: string) => ({ prepare: () => ({ bind: () => ({ first: async () => ({ plan_tier }) }) }) }) as unknown as D1Database;
    await expect(modelOutsidePlan(plan("free"), "t", "s", "openrouter/moonshotai/kimi-k3.2-flash")).resolves.toBe(true);
    await expect(modelOutsidePlan(plan("free"), "t", "s", "openrouter/z-ai/glm-5.3-flash")).resolves.toBe(false);
    await expect(modelOutsidePlan(plan("growth"), "t", "s", "openrouter/vendor/unlisted")).resolves.toBe(false);
  });
});
