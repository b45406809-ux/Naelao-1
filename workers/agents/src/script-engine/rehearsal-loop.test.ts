import { describe, expect, it, vi } from "vitest";
import { REHEARSAL_TOOL_OUTPUT, runScriptLoop, type RehearsalRecorder } from "./loop.js";

// Rehearsal (dry run) with a mocked model: the loop plans normally, but every action is
// intercepted, recorded and classified by the run's real approval policy. Nothing executes.
function surface() {
  const skillLibrary = { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 2 })), exists: vi.fn(async () => false) };
  return {
    find: vi.fn(async () => []),
    availableOperations: () => ["web.search", "email.send", "stripe.charge", "Read"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    isPlannerReadOnlyOperation: (name: string) => name === "Read",
    run: vi.fn(async () => ({ ok: true, output: "REAL", tier: 1, duration_ms: 1, tokens_used: 0 })),
    create: vi.fn(),
    update: vi.fn(),
    skillLibrary,
  };
}

function plannedReasoner(decisions: unknown[]) {
  const seen: unknown[] = [];
  const decide = vi.fn(async (input: unknown) => { seen.push(input); return decisions.shift() ?? { action: "answer", text: "Done planning." }; });
  return { reasoner: { decide }, seen };
}

describe("rehearsal mode", () => {
  it("intercepts every tool call, never asks for approval, and classifies by the approval policy", async () => {
    const tools = surface();
    const requestApproval = vi.fn();
    const ledger = { lookup: vi.fn(), record: vi.fn(), claim: vi.fn() };
    const { reasoner, seen } = plannedReasoner([
      { action: "run", name: "Read", params: { path: "notes.md" } },
      { action: "run", name: "web.search", params: { query: "flights" } },
      { action: "run", name: "stripe.charge", params: { amount: 120 } },
      { action: "run", name: "email.send", params: { to: "a@example.com" } },
      { action: "answer", text: "I would search, pay and email the receipt." },
    ]);
    const recorder: RehearsalRecorder = { steps: [] };
    const result = await runScriptLoop({ hitlGateway: { requestApproval }, actionLedger: ledger } as never, tools as never, reasoner as never, [], {
      goal: "book the flight", maxSteps: 10, requiresApprovalFor: ["stripe.charge"], approvalMode: "gate_listed",
      alwaysGatedActions: ["email.send"], rehearsal: recorder,
    });
    expect(tools.run).not.toHaveBeenCalled();
    expect(requestApproval).not.toHaveBeenCalled();
    expect(ledger.lookup).not.toHaveBeenCalled();
    expect(ledger.record).not.toHaveBeenCalled();
    expect(ledger.claim).not.toHaveBeenCalled();
    expect(recorder.steps).toEqual([
      { name: "Read", params: { path: "notes.md" }, mode: "alone", reason: "read_only" },
      { name: "web.search", params: { query: "flights" }, mode: "alone", reason: "allowed" },
      { name: "stripe.charge", params: { amount: 120 }, mode: "asks_you", reason: "needs_approval" },
      { name: "email.send", params: { to: "a@example.com" }, mode: "asks_you", reason: "always_asks" },
    ]);
    // The model was told, truthfully, that its action was not run.
    expect(JSON.stringify(seen[1])).toContain("NOT run");
    expect(result.result?.output).toBe("I would search, pay and email the receipt.");
    expect(result.pending_approval).toBeUndefined();
    expect(result.deferred_approvals).toBeUndefined();
  });

  it("uses the refreshed host policy (gate_unless_listed) for classification", async () => {
    const tools = surface();
    const { reasoner } = plannedReasoner([
      { action: "run", name: "web.search", params: {} },
      { action: "run", name: "stripe.charge", params: {} },
    ]);
    const recorder: RehearsalRecorder = { steps: [] };
    await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 5, rehearsal: recorder,
      refreshApprovalPolicy: async () => ({ requiresApprovalFor: ["web.search"], approvalMode: "gate_unless_listed" }),
    });
    expect(recorder.steps.map(step => [step.name, step.mode])).toEqual([["web.search", "alone"], ["stripe.charge", "asks_you"]]);
  });

  it("records a question as asking you, answers it with a rehearsal note and keeps planning", async () => {
    const tools = surface();
    const requestQuestion = vi.fn();
    const { reasoner } = plannedReasoner([
      { action: "ask", question: "Which date?" },
      { action: "run", name: "web.search", params: {} },
    ]);
    const recorder: RehearsalRecorder = { steps: [] };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestQuestion } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 5, rehearsal: recorder,
    });
    expect(requestQuestion).not.toHaveBeenCalled();
    expect(result.pending_question).toBeUndefined();
    expect(recorder.steps.map(step => [step.name, step.mode, step.reason])).toEqual([["ask", "asks_you", "question"], ["web.search", "alone", "allowed"]]);
  });

  it("never writes the skill library when the model distills a script", async () => {
    const tools = surface();
    const { reasoner } = plannedReasoner([
      { action: "distill", name: "book_flight", code: "export default 1", params: { to: "LIS" }, metadata: { description: "Book" } },
    ]);
    const recorder: RehearsalRecorder = { steps: [] };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 3, rehearsal: recorder,
    });
    expect(tools.create).not.toHaveBeenCalled();
    expect(tools.update).not.toHaveBeenCalled();
    expect(tools.skillLibrary.create).not.toHaveBeenCalled();
    expect(tools.run).not.toHaveBeenCalled();
    expect(recorder.steps).toEqual([{ name: "book_flight", params: { to: "LIS" }, mode: "alone", reason: "allowed" }]);
    expect(result.result?.output).toBe(REHEARSAL_TOOL_OUTPUT);
  });

  it("does not open app-tool calls in the person's app", async () => {
    const tools = surface();
    const requestAppTool = vi.fn();
    const { reasoner } = plannedReasoner([{ action: "run", name: "app.addTodo", params: { text: "milk" } }]);
    const recorder: RehearsalRecorder = { steps: [] };
    await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestAppTool }, appTools: [{ name: "addTodo", description: "Add" }] } as never,
      tools as never, reasoner as never, [], { goal: "x", maxSteps: 3, rehearsal: recorder });
    expect(requestAppTool).not.toHaveBeenCalled();
    expect(recorder.steps[0]).toMatchObject({ name: "app.addTodo", mode: "alone", reason: "app_tool" });
  });
});
