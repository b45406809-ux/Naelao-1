import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

type Complete = (prompt: string, run: Record<string, unknown>) => Promise<string>;
const complete = (NaelaoAgentDO.prototype as unknown as { completeFactExtraction: Complete }).completeFactExtraction;
const run = { spaceId: "s", tenantId: "t", projectId: "p", userId: "u", callerRole: "owner", hasSpendCap: false, chatId: "c", runId: "r:facts", byok: false, byokOverride: undefined };

function harness(admit: boolean) {
  const calls: string[] = [];
  const self = {
    env: {},
    openRouterCredentials: () => ({ openRouterApiKey: "k" }),
    reserveRunInferenceCost: async (args: { runId: string; onReserved: (kind: string) => void }) => { calls.push(`reserve ${args.runId}`); if (admit) args.onReserved("plan"); return admit; },
    releaseRunSpendReservations: async () => { calls.push("release"); },
    settleRunBilling: async (args: { runId: string; tokensUsed: number; llmQuotaReserved: boolean }) => { calls.push(`settle ${args.runId} ${args.tokensUsed} ${args.llmQuotaReserved}`); },
  };
  return { calls, self };
}
const reply = () => new Response(JSON.stringify({ choices: [{ message: { content: "[]" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { headers: { "content-type": "application/json" } });

describe("D05.M1.4.c fact learning is billed", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reserves before the call and settles its tokens after", async () => {
    const { calls, self } = harness(true);
    vi.stubGlobal("fetch", vi.fn(async () => { calls.push("model"); return reply(); }));
    expect(await complete.call(self, "p", run)).toBe("[]");
    expect(calls).toEqual(["reserve r:facts", "model", "settle r:facts 12 true"]);
  });

  it("makes no call when the plan has no room, and releases when the call fails", async () => {
    const refused = harness(false);
    const fetcher = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await complete.call(refused.self, "p", run)).toBe("[]");
    expect(fetcher).not.toHaveBeenCalled();
    const failed = harness(true);
    await expect(complete.call(failed.self, "p", run)).rejects.toThrow("openrouter_error:500");
    expect(failed.calls).toEqual(["reserve r:facts", "release"]);
  });

  it("charges nothing to the plan when the Space's own key pays", async () => {
    const { calls, self } = harness(true);
    vi.stubGlobal("fetch", vi.fn(async () => reply()));
    await complete.call(self, "p", { ...run, byok: true });
    expect(calls).toEqual(["settle r:facts 12 false"]);
  });
});
