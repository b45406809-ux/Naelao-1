// D19.8.3: a loop stop that is a budget ceiling or a user cancellation names its failure kind in
// error_code, so classification never has to read the human-readable error text.
import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

function surface() {
  return {
    find: vi.fn(async () => []),
    availableOperations: () => ["Read"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    isPlannerReadOnlyOperation: (name: string) => name === "Read",
    run: vi.fn(async () => ({ ok: true, output: "file body", tier: 1, duration_ms: 1, tokens_used: 0 })),
    create: vi.fn(),
    update: vi.fn(),
    skillLibrary: { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 1 })), exists: vi.fn(async () => false) },
  };
}

describe("D19.8.3 loop stop error_code", () => {
  it("names a user cancellation as user_cancelled", async () => {
    const tools = surface();
    const reasoner = { decide: vi.fn(async () => ({ action: "run", name: "Read", params: {} })) };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 5, shouldCancel: () => true,
    });
    expect(result.result?.ok).toBe(false);
    expect(result.result?.error_code).toBe("user_cancelled");
  });

  it("names a step ceiling stop as step_exhaustion", async () => {
    const tools = surface();
    const reasoner = { decide: vi.fn(async () => ({ action: "run", name: "Read", params: {} })) };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 1,
    });
    expect(result.result?.ok).toBe(false);
    expect(result.result?.error_code).toBe("step_exhaustion");
  });
});
