import { describe, expect, it, vi } from "vitest";
import { isMalformedOperationName, runScriptLoop } from "./loop.js";

// Staging, 2026-12-20: a GLM browser worker's garbled tool call named its operation
// `//example.com"}'</arg_value>`, and the person was asked to approve running that.
describe("malformed operation names", () => {
  it("recognises garbled names and passes real ones", () => {
    for (const name of [`//example.com"}'</arg_value>`, "", "  ", `browser.navigate"}`, "a{b}"]) expect(isMalformedOperationName(name), name).toBe(true);
    for (const name of ["browser.navigate", "mcp.call", "Bash", "web-search.search", "workflow.status", "tools.search"]) expect(isMalformedOperationName(name), name).toBe(false);
  });

  it("refuses a garbled call back to the model before any approval", async () => {
    const requestApproval = vi.fn(async () => ({ approvalId: "a1", pending: true }));
    const decisions: unknown[] = [
      { action: "run", name: `//example.com"}'</arg_value>`, params: {} },
      { action: "answer", text: "Example Domain" },
    ];
    const seen: unknown[] = [];
    const reasoner = { decide: vi.fn(async (input: unknown) => { seen.push(input); return decisions.shift() ?? { action: "answer", text: "Done." }; }) };
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["browser.navigate"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }), isPlannerReadOnlyOperation: () => false,
      run: vi.fn(async () => ({ ok: true, output: "ok", tier: 1, duration_ms: 1, tokens_used: 0 })), create: vi.fn(), update: vi.fn(),
      skillLibrary: { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 2 })), exists: vi.fn(async () => false) },
    };
    const result = await runScriptLoop({ hitlGateway: { requestApproval, requestQuestion: vi.fn() } } as never, tools as never, reasoner as never, [], { goal: "x", maxSteps: 5 });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(tools.run).not.toHaveBeenCalled();
    expect(JSON.stringify(seen[1])).toContain("invalid_operation_name");
    expect(result.result?.output).toBe("Example Domain");
  });

  it("stops a worker at the gate, so its planner keeps the request open", async () => {
    const requestApproval = vi.fn(async () => ({ approvalId: "a1", approved: false, pending: true }));
    const reasoner = { decide: vi.fn(async () => ({ action: "run", name: "mcp.call", params: { server: "gmail" } })) };
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }), isPlannerReadOnlyOperation: () => false,
      run: vi.fn(), create: vi.fn(), update: vi.fn(),
      skillLibrary: { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 2 })), exists: vi.fn(async () => false) },
    };
    const result = await runScriptLoop({ hitlGateway: { requestApproval, requestQuestion: vi.fn() } } as never, tools as never, reasoner as never, [],
      { goal: "x", maxSteps: 5, suspendOnApproval: true, requiresApprovalFor: ["mcp.call"], approvalMode: "always_ask" });
    expect(result.pending_approval).toMatchObject({ approval_id: "a1", action_name: "mcp.call" });
    expect(tools.run).not.toHaveBeenCalled();
    expect(reasoner.decide).toHaveBeenCalledTimes(1);
  });
});
