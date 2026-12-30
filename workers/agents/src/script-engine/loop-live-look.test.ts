import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

async function runTwice(name: string, params: Record<string, unknown>) {
  const run = vi.fn(async () => ({ ok: true, output: { ok: true }, tier: 1 as const, duration_ms: 1, tokens_used: 0 }));
  const tools = { find: vi.fn(async () => []), availableOperations: () => [name], disclosureGroups: () => [], activeCatalog: async () => "",
    resolveOperationAlias: (op: string, input: Record<string, unknown>) => ({ name: op, params: input }), run };
  const recorded = new Map<string, unknown>();
  const actionLedger = { lookup: async (key: string, op: string, hash: string) => recorded.get(key + op + hash),
    record: async (key: string, op: string, hash: string, result: unknown) => { recorded.set(key + op + hash, result); } };
  let turn = 0;
  const reasoner = { decide: vi.fn(async () => ++turn < 3 ? { action: "run", name, params } : { action: "answer", text: "done" }) };
  await runScriptLoop({ actionLedger } as never, tools as never, reasoner as never, [], { goal: "look", maxSteps: 5 } as never);
  return run.mock.calls.length;
}

describe("a second look at a screen (D16.M12)", () => {
  it("is taken again, while any other repeated call is served from the first", async () => {
    expect(await runTwice("environment.screen", { machine_id: "m" })).toBe(2);
    expect(await runTwice("Bash", { commands: "naelao op environment.screen --params '{\"machine_id\":\"m\"}'" })).toBe(2);
    expect(await runTwice("web.read", { url: "https://example.com" })).toBe(1);
  });
});
