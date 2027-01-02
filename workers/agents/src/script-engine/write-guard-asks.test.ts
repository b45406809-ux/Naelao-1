import { describe, expect, it, vi } from "vitest";
import { approvalPolicyFingerprint, runScriptLoop } from "./loop.js";
import { mutationIntentOf } from "./tool-surface.js";

const params = { task: "Click the Delete button in Charlie's row only" };
const surface = (run: ReturnType<typeof vi.fn>) => ({ find: vi.fn(async () => []), availableOperations: () => ["Delegate"], disclosureGroups: () => [],
  activeCatalog: async () => [], resolveOperationAlias: (name: string, input: Record<string, unknown>) => ({ name, params: input }), run });
const model = () => { let turns = 0; return { decide: vi.fn(async () => ++turns === 1 ? { action: "run", name: "Delegate", params } : { action: "answer", text: "ok" }) }; };
const judge = { noul: vi.fn(async () => ({ value: true, confidence: 0.99 })) };
const asked = vi.fn(async () => ({ approvalId: "a1", approved: false, pending: true }));

describe("a step the write guard would refuse", () => {
  it("asks the person instead, and runs nothing meanwhile", async () => {
    const run = vi.fn();
    const result = await runScriptLoop({ hitlGateway: { requestApproval: asked }, fastDecision: judge } as never, surface(run) as never, model() as never, [], {
      goal: "delete Charlie", maxSteps: 3, approvalMode: "yolo", suspendOnApproval: true,
    });
    expect(result.pending_approval).toMatchObject({ action_name: "Delegate", params, description: expect.stringContaining("may not be undone") });
    expect(run).not.toHaveBeenCalled();
  });
  it("runs it once the person has approved that exact step, and tells the tool it was judged", async () => {
    const env = { hitlGateway: { requestApproval: vi.fn() }, fastDecision: judge } as Record<string, unknown>;
    const cleared: unknown[] = [];
    const run = vi.fn(async () => { cleared.push(env.writeCleared); return { ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 }; });
    await runScriptLoop(env as never, surface(run) as never, { decide: vi.fn(async () => ({ action: "answer", text: "ok" })) } as never, [], {
      goal: "delete Charlie", maxSteps: 3, approvalMode: "yolo",
      preApprovedActions: [{ actionName: "Delegate", actionInputJson: JSON.stringify(params), approvalPolicyFingerprint: approvalPolicyFingerprint("yolo", []) }],
    });
    expect(run).toHaveBeenCalledOnce();
    expect(cleared).toEqual([mutationIntentOf("Delegate", params)]);
  });
  it("does not offer a guest the chance to approve their own", async () => {
    const requestApproval = vi.fn();
    const run = vi.fn(async () => ({ ok: false, error: "destructive_mutation_denied", tier: 1, duration_ms: 1, tokens_used: 0 }));
    await runScriptLoop({ hitlGateway: { requestApproval }, fastDecision: judge, effectiveRole: "viewer" } as never, surface(run) as never, model() as never, [], {
      goal: "delete Charlie", maxSteps: 3, approvalMode: "yolo",
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });
});
