import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

afterEach(() => vi.useRealTimers());

describe("a slow chat reply is not lost", () => {
  it("keeps the object awake while the planner is working, and stops once it answers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const pinged: string[] = [];
    let answer:  (value: Response) => void;
    const env = {
      PLATFORM_SECRET: "test-secret",
      AGENTS_WORKER: { fetch: () => new Promise<Response>((resolve) => { answer = resolve; }) },
      NAELAO_AGENT_DO: { get: () => ({ fetch: async (url: string) => { pinged.push(url); return new Response(null, { status: 204 }); } }) },
    };
    const agent = new NaelaoAgentDO({ storage: { sql: { exec: () => ({ toArray: () => [] }) } }, id: { toString: () => "agent-do" } } as never, env as never);
    const run = (agent as unknown as { runChannelPlanner(input: Record<string, string>): Promise<{ output: string }> })
      .runChannelPlanner({ tenantId: "t", spaceId: "s", sessionId: "c", userId: "u", goal: "read the picture" });
    await vi.waitFor(() => expect(answer).toBeDefined());
    await vi.advanceTimersByTimeAsync(95_000);
    expect(pinged.length).toBe(4);
    answer!(Response.json({ final_answer: "It says hello." }));
    await expect(run).resolves.toMatchObject({ output: "It says hello." });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pinged.length).toBe(4);
  });

  it("reports the spent monthly allowance as the plan limit, not as a passing fault", async () => {
    const env = {
      PLATFORM_SECRET: "test-secret",
      AGENTS_WORKER: { fetch: async () => Response.json({ error_code: "quota_exceeded" }, { status: 429 }) },
      NAELAO_AGENT_DO: { get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    };
    const agent = new NaelaoAgentDO({ storage: { sql: { exec: () => ({ toArray: () => [] }) } }, id: { toString: () => "agent-do" } } as never, env as never);
    await expect((agent as unknown as { runChannelPlanner(input: Record<string, string>): Promise<{ status: number }> })
      .runChannelPlanner({ tenantId: "t", spaceId: "s", sessionId: "c", userId: "u", goal: "hi" })).resolves.toMatchObject({ status: 402 });
  });
});
