import { afterEach, describe, expect, it, vi } from "vitest";
import { type DelegationContract, issueDelegationContract, verifyDelegationContract } from "../script-engine/delegation-contract.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const secret = "d07-renewal";
const contract = { agentId: "agent", tenantId: "t", spaceId: "s", actorId: "u", rootRunId: "run", parentRunId: "run", parentDoId: "parent",
  workerId: "w1", workerAttempt: 1, depth: 2, planner: false, maxTokens: 100, maxSteps: 2, model: "m", role: "leaf", maxTier: 3, localOnly: false } as unknown as DelegationContract;

afterEach(() => { vi.useRealTimers(); });

describe("a worker that outlives its 15-minute token", () => {
  it("is renewed only for the token it was given, while that attempt is still running", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const token = await issueDelegationContract(contract, secret);
    let row = { status: "running", attempt: 1 };
    const data = new Map<string, unknown>([["delegation-issued:w1", { token, contract }]]);
    const parent = new NaelaoAgentDO({ storage: { get: async (key: string) => data.get(key), sql: { exec: () => ({ toArray: () => [row] }) } }, id: { toString: () => "parent" } } as never,
      { PLATFORM_SECRET: secret } as never) as unknown as { currentDelegation(c: DelegationContract, t: string): Promise<{ contract: DelegationContract; token: string }> };
    vi.setSystemTime(new Date("2026-01-01T00:20:00Z"));

    await expect(verifyDelegationContract(contract, token, secret)).rejects.toThrow();
    // A wider request with the old token gets the terms that were issued, not the ones sent.
    const renewed = await parent.currentDelegation({ ...contract, maxTokens: 9_999 }, token);
    expect(renewed.contract.maxTokens).toBe(100);
    await verifyDelegationContract(renewed.contract, renewed.token, secret);

    await expect(parent.currentDelegation(contract, `${token}x`)).rejects.toThrow();
    row = { status: "done", attempt: 1 };
    await expect(parent.currentDelegation(contract, token)).rejects.toThrow();
    row = { status: "running", attempt: 2 };
    await expect(parent.currentDelegation(contract, token)).rejects.toThrow();
  });
});
