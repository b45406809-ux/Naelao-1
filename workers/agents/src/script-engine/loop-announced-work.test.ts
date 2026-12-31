import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

function harness(decisions: unknown[], promise: boolean) {
  const env: Record<string, unknown> = {
    fastDecision: { noul: vi.fn(async () => ({ kind: "noul", value: promise, provider: "openrouter", policyCode: "t" })), choice: vi.fn(async () => { throw new Error("off"); }) },
  };
  const tools = {
    find: vi.fn(async () => []),
    availableOperations: () => ["mail.search"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async () => ({ ok: true, output: { found: 1 }, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
  };
  const reasoner = { decide: vi.fn(async () => decisions.shift()) };
  const run = () => runScriptLoop(env as never, tools as never, reasoner as never, [], { goal: "search my mail", maxSteps: 12 } as never);
  return { env, tools, reasoner, run };
}

const plan = { action: "answer", text: "I'll write a script. First step is finding the search operation." };

describe("a reply that only announces the work", () => {
  it("is sent back once so the work gets done", async () => {
    const f = harness([plan, { action: "run", name: "mail.search", params: {} }, { action: "answer", text: "1 search worked." }], true);
    const result = await f.run();
    expect(result.result?.output).toBe("1 search worked.");
    expect(f.tools.run).toHaveBeenCalledTimes(1);
  });

  it("is accepted the second time, so the run cannot circle", async () => {
    const f = harness([plan, plan], true);
    expect((await f.run()).result?.output).toBe(plan.text);
    expect(f.reasoner.decide).toHaveBeenCalledTimes(2);
  });

  it("is left alone when the check says it is a real answer, and unasked without promise wording", async () => {
    const kept = harness([plan], false);
    expect((await kept.run()).result?.output).toBe(plan.text);
    const plain = harness([{ action: "answer", text: "You have one new email." }], true);
    await plain.run();
    expect((plain.env.fastDecision as { noul: ReturnType<typeof vi.fn> }).noul).not.toHaveBeenCalled();
  });
});
