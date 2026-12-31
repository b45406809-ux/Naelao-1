// D19.8.3: the interrupted-run offer keeps the run's error_code and classifies by it, not by the text.
import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

type Internals = {
  ensureInit(): void;
  persistInterruptedRun(input: Record<string, unknown>): void;
  handleGetInterruptedRun(sessionId: string): Response;
};

async function offer(extra: Record<string, unknown>): Promise<string> {
  const agent = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "agent-do" } } as never,
    { PLATFORM_SECRET: "test" } as never) as unknown as Internals;
  agent.ensureInit();
  agent.persistInterruptedRun({ runId: "run-1", spaceId: "s", tenantId: "t", agentId: "a", sessionId: "session-1",
    goal: "g", steps: [], ...extra });
  const body = await agent.handleGetInterruptedRun("session-1").json() as { interrupted: { failure_kind: string } };
  return body.interrupted.failure_kind;
}

describe("interrupted run failure kind (D19.8.3)", () => {
  it("uses the stored error_code over a rate-limit phrase in the reason", async () => {
    expect(await offer({ reason: "429 rate limit exceeded", errorCode: "context_length_exceeded" })).toBe("context_overflow");
  });

  it("does not pattern-match a model's own give-up reason", async () => {
    expect(await offer({ reason: "I think we hit a rate limit", failureOrigin: "model" })).toBe("unknown");
  });

  it("falls back to the text when there is no code", async () => {
    expect(await offer({ reason: "429 too many requests" })).toBe("rate_limited");
  });
});
