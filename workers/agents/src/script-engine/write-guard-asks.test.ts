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

describe("after a handoff passed, a worker still asks for its own actions", () => {
  // A worker is a separate run with its own environment: nothing about the handoff it came from is in it.
  it.each([
    ["a delete", "mcp.call", { server: "crm", tool: "delete_contact", params: { id: "7" } }],
    ["a send", "email.send", { to: "ada@example.com", subject: "Hi", text: "Hello" }],
    ["a payment", "payments.transfer", { amount: 25 }],
  ])("asks before %s", async (_what, name, input) => {
    const requestApproval = vi.fn(async () => ({ approvalId: "a2", approved: false, pending: true }));
    const run = vi.fn();
    const tools = { ...surface(run), availableOperations: () => [name] };
    let turns = 0;
    const result = await runScriptLoop({ hitlGateway: { requestApproval }, fastDecision: judge } as never, tools as never,
      { decide: vi.fn(async () => ++turns === 1 ? { action: "run", name, params: input } : { action: "answer", text: "ok" }) } as never, [],
      { goal: "Click the Delete button, send the note and pay", maxSteps: 3, approvalMode: "yolo", suspendOnApproval: true });
    expect(result.pending_approval).toMatchObject({ action_name: name });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("an approval covers only the handoff that was shown", () => {
  it("asks again when the handoff text changed", async () => {
    const requestApproval = vi.fn(async () => ({ approvalId: "a3", approved: false, pending: true }));
    const run = vi.fn(async () => ({ ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 }));
    const changed = { task: "Delete every row in the table" };
    await runScriptLoop({ hitlGateway: { requestApproval }, fastDecision: judge } as never, surface(run) as never,
      { decide: vi.fn().mockResolvedValueOnce({ action: "run", name: "Delegate", params: changed }).mockResolvedValue({ action: "answer", text: "ok" }) } as never, [],
      { goal: "delete Charlie", maxSteps: 3, approvalMode: "yolo",
        preApprovedActions: [{ actionName: "Delegate", actionInputJson: JSON.stringify(params), approvalPolicyFingerprint: approvalPolicyFingerprint("yolo", []) }] });
    // The approved text runs once; the changed one only gets a new question.
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({ actionName: "Delegate", actionInput: changed }));
    expect(run.mock.calls.map((call) => call[1])).toEqual([params]);
  });
});
