import { describe, expect, it, vi } from "vitest";
import { approvalPolicyFingerprint, runScriptLoop } from "./loop.js";

describe("approved resume", () => {
  it("runs the exact approved action itself before asking the model again", async () => {
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => [],
      disclosureGroups: () => [],
      activeCatalog: async () => [],
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: { stdout: "42\n" }, tier: 1, duration_ms: 1, tokens_used: 0 })),
    };
    const seen: unknown[] = [];
    const reasoner = { decide: vi.fn(async (input: { stepsSoFar?: unknown; steps_so_far?: unknown }) => {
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
    expect(JSON.stringify(seen[0])).toContain("42");
    expect(result.result?.ok).toBe(true);
  });
});
