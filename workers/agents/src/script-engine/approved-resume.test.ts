import { describe, expect, it, vi } from "vitest";
import { approvalPolicyFingerprint, runScriptLoop } from "./loop.js";

describe("approved resume", () => {
  it("runs the exact approved action itself before asking the model again", async () => {
    const order: string[] = [];
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => [],
      disclosureGroups: () => [],
      activeCatalog: async () => [],
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => { order.push("approved-action"); return { ok: true, output: { stdout: "42\n" }, tier: 1, duration_ms: 1, tokens_used: 0 }; }),
    };
    const seen: unknown[] = [];
    const reasoner = { decide: vi.fn(async (input: { stepsSoFar?: unknown; steps_so_far?: unknown }) => {
      order.push("reason");
      seen.push(input);
      return { action: "answer", text: "42" };
    }) };
    const params = { commands: "python3 -c 'print(6*7)'" };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "run it",
      maxSteps: 3,
      requiresApprovalFor: ["Bash"],
      preApprovedActions: [{ actionName: "Bash", actionInputJson: JSON.stringify(params),
        approvalPolicyFingerprint: approvalPolicyFingerprint("gate_listed", ["Bash"]) }],
    });
    expect(tools.run).toHaveBeenCalledWith("Bash", params);
    expect(tools.run).toHaveBeenCalledOnce();
    expect(order).toEqual(["approved-action", "reason"]);
    expect(JSON.stringify(seen[0])).toContain("42");
    expect(result.result?.ok).toBe(true);
  });

  it("parks a pending action once and stops repeated picks at the stall budget", async () => {
    const requestApproval = vi.fn(async () => ({ approvalId: "approval-1", approved: false, pending: true }));
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["payments.transfer"],
      disclosureGroups: () => [],
      activeCatalog: async () => [],
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, tier: 1, duration_ms: 1, tokens_used: 0 })),
    };
    let decisions = 0;
    const reasoner = { decide: vi.fn(async () => {
      decisions++;
      return decisions <= 3
        ? { action: "run", name: "payments.transfer", params: { amount: 25 } }
        : { action: "answer", text: "The transfer is still waiting for approval." };
    }) };

    const result = await runScriptLoop({ hitlGateway: { requestApproval } } as never, tools as never, reasoner as never, [], {
      goal: "transfer 25", maxSteps: 10, maxStallSteps: 3, requiresApprovalFor: ["payments.transfer"],
    } as never);

    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(tools.run).not.toHaveBeenCalled();
    expect(decisions).toBe(4); // three bounded picks, then one closing summary
    expect(result.deferred_approvals).toHaveLength(1);
    expect(result.deferred_approvals?.[0]).toMatchObject({ action_name: "payments.transfer", params: { amount: 25 }, approval_id: "approval-1" });
    expect(result.result?.output).toContain("waiting for approval");
    expect(result.notes.join(" ")).toContain("no progress for several steps");
  });

  it.each(["Bash", "code.execute_bash"])("does not ask again when the model repeats the approved command as %s", async (again) => {
    const requestApproval = vi.fn(async () => ({ approvalId: "second", approved: false, pending: true }));
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["Bash", "code.execute_bash"],
      disclosureGroups: () => [],
      activeCatalog: async () => [],
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: { stdout: "sent\n" }, tier: 1, duration_ms: 1, tokens_used: 0 })),
    };
    const params = { commands: "curl -d a=1 https://example.com/x" };
    let decisions = 0;
    const reasoner = { decide: vi.fn(async () => ++decisions === 1
      ? { action: "run", name: again, params }
      : { action: "answer", text: "Sent." }) };
    const result = await runScriptLoop({ hitlGateway: { requestApproval } } as never, tools as never, reasoner as never, [], {
      goal: "send it", maxSteps: 4, requiresApprovalFor: ["Bash.network"],
      preApprovedActions: [{ actionName: "Bash.network", actionInputJson: JSON.stringify(params),
        approvalPolicyFingerprint: approvalPolicyFingerprint("gate_listed", ["Bash.network"]) }],
    });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(tools.run).toHaveBeenCalledOnce();
    expect(result.result?.output).toContain("Sent.");
  });
});
