import { describe, expect, it, vi } from "vitest";
import { isBrowserPermissionQuestion, isPlaceholderQuestion, runScriptLoop } from "./loop.js";

// Staging 2026-12-14: delegated browser workers parked their runs on questions whose whole text was
// "placeholder", so the person was asked nothing and the page was never opened.
function surface() {
  const skillLibrary = { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 2 })), exists: vi.fn(async () => false) };
  return {
    find: vi.fn(async () => []),
    availableOperations: () => ["Read"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    isPlannerReadOnlyOperation: () => true,
    run: vi.fn(async () => ({ ok: true, output: "ok", tier: 1, duration_ms: 1, tokens_used: 0 })),
    create: vi.fn(),
    update: vi.fn(),
    skillLibrary,
  };
}

function plannedReasoner(decisions: unknown[]) {
  const seen: unknown[] = [];
  const decide = vi.fn(async (input: unknown) => { seen.push(input); return decisions.shift() ?? { action: "answer", text: "Done." }; });
  return { reasoner: { decide }, seen };
}

describe("placeholder questions", () => {
  it("recognises content-free questions and passes real ones", () => {
    for (const text of ["placeholder", "Placeholder.", " TBD ", "?", "...", "", "question", "Your question here", "n/a", "internal", "browser_url", "Test question: please reply with anything to confirm this works."])
      expect(isPlaceholderQuestion(text), text).toBe(true);
    for (const text of ["Continue?", "Which date?", "Open example.com now?", "日付は？", "OK to pay $5?"])
      expect(isPlaceholderQuestion(text), text).toBe(false);
  });

  it("refuses a placeholder question back to the model instead of asking the person", async () => {
    const requestQuestion = vi.fn(async () => ({ questionId: "q1", pending: true }));
    const { reasoner, seen } = plannedReasoner([
      { action: "ask", question: "placeholder" },
      { action: "answer", text: "Example Domain" },
    ]);
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestQuestion } } as never, surface() as never, reasoner as never, [], { goal: "x", maxSteps: 5 });
    expect(requestQuestion).not.toHaveBeenCalled();
    expect(result.pending_question).toBeUndefined();
    expect(JSON.stringify(seen[1])).toContain("question_has_no_content");
    expect(result.result?.output).toBe("Example Domain");
  });

  // Staging, 2026-12-20: a browser worker's third "placeholder" reached the person, who could only
  // answer nothing. The run now ends with the error, and its planner sees a failed step.
  it("ends the run on a third placeholder instead of showing it to a person", async () => {
    const requestQuestion = vi.fn(async () => ({ questionId: "q1", pending: true }));
    const { reasoner } = plannedReasoner([
      { action: "ask", question: "placeholder" },
      { action: "ask", question: "placeholder" },
      { action: "ask", question: "placeholder" },
    ]);
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestQuestion } } as never, surface() as never, reasoner as never, [], { goal: "x", maxSteps: 6 });
    expect(requestQuestion).not.toHaveBeenCalled();
    expect(result.pending_question).toBeUndefined();
    expect(result.result).toMatchObject({ ok: false, error: expect.stringContaining("question_has_no_content") });
  });

  it("asks the person a real question unchanged", async () => {
    const requestQuestion = vi.fn(async () => ({ questionId: "q1", pending: true }));
    const { reasoner } = plannedReasoner([{ action: "ask", question: "Which date?" }]);
    await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestQuestion } } as never, surface() as never, reasoner as never, [], { goal: "x", maxSteps: 5 });
    expect(requestQuestion).toHaveBeenCalledTimes(1);
    expect(requestQuestion.mock.calls[0]?.[0]).toMatchObject({ question: "Which date?" });
  });
});

describe("questions that only ask leave to use the browser", () => {
  it("catches the staging ones and keeps real questions", () => {
    expect(isPlaceholderQuestion("(Internal placeholder — no answer needed.)")).toBe(true);
    expect(isBrowserPermissionQuestion("Should I proceed to load the homepage at https://agentusecases.ai with the browser tool?")).toBe(true);
    for (const text of ["Which account should I use to log in?", "Should I proceed to submit the order in the browser?", "Which browser do you use?"]) {
      expect(isBrowserPermissionQuestion(text), text).toBe(false);
    }
  });
});
