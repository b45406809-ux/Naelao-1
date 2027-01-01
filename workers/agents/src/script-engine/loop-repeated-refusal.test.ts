import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";
import { MAX_SAME_REFUSAL, repeatedRefusal } from "./repeated-refusal.js";

const USAGE = "usage: naelao project agents list|consult|delegate";
const BOUNDARY = "planner_capability_boundary: delegate 'delegate_to_space_worker' to a worker instead of running it from the project planner";
const done = (output: unknown = "done") => ({ ok: true as const, output, tier: 1 as const, duration_ms: 1, tokens_used: 0 });
const failed = (error: string) => ({ ok: false as const, error, tier: 1 as const, duration_ms: 1, tokens_used: 0 });

/** Runs the loop over a fixed list of calls, each with the result it gets; the model answers when the list ends. */
async function run(calls: Array<[string, Record<string, unknown>, ReturnType<typeof done> | ReturnType<typeof failed>]>) {
  let next = 0;
  let ran = 0;
  const tools = {
    find: vi.fn(async () => []), availableOperations: () => [], disclosureGroups: () => [], activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async () => calls[ran++]![2]),
  };
  const reasoner = { decide: vi.fn(async (input: { finalStep?: boolean }) => {
    if (input.finalStep || next >= calls.length) return { action: "answer", text: "Here is what I could and could not do." };
    const [name, params] = calls[next++]!;
    return { action: "run", name, params };
  }) };
  const result = await runScriptLoop({} as never, tools as never, reasoner as never, [], { goal: "add a client", maxSteps: 60, maxStallSteps: 6 } as never);
  return { result, ran, notes: result.notes.join(" ") };
}

describe("repeated refusals", () => {
  it("stops a run whose refusals are separated by lookups, piped commands and a completed helper", async () => {
    const again = (i: number) => ({ command: `worker w${i} create` });
    const { result, ran, notes } = await run([
      ["Naelao", again(1), failed(BOUNDARY)],
      ["Discover", { query: "a" }, done()],
      ["Naelao", again(2), failed(BOUNDARY)],
      ["Delegate", { task: "add it" }, done({ status: "completed" })],
      ["Bash", { commands: "naelao worker w create 2>&1 | head" }, done({ exit_code: 0, stdout: "naelao: worker_skill_not_selected_for_task:delegate_to_space_worker\n" })],
      ["Read", { path: "/x" }, done()],
      ["Naelao", again(3), failed(BOUNDARY)],
      ["Read", { path: "/never" }, done()],
    ]);
    expect(ran).toBe(7);
    expect(notes).toContain("refused 4 times (not allowed: delegate_to_space_worker)");
    expect(result.result?.output).toContain("could not do");
  });

  it("stops a command written wrong every time, with working lookups in between", async () => {
    const calls = Array.from({ length: 8 }, (_, i): Parameters<typeof run>[0][number] => i % 2
      ? ["Naelao", { command: `project sessions list ${i}` }, done()]
      : ["Naelao", { command: `project.create_from_template --name n${i}` }, failed(USAGE)]);
    const { ran, notes } = await run(calls);
    expect(ran).toBe(7);
    expect(notes).toContain("wrong command: project.create_from_template");
  });

  it("lets a long job with a few failed steps finish", async () => {
    const calls: Parameters<typeof run>[0] = [];
    for (let i = 0; i < 12; i++) {
      // Ordinary failures, however many, and refusals of different things.
      calls.push(["Read", { path: `/missing${i}` }, failed("file not found")]);
      calls.push(["Read", { path: `/file${i}` }, done()]);
    }
    calls.push(["Naelao", { command: "schedule creat" }, failed("usage: naelao schedule list | create")]);
    calls.push(["Naelao", { command: "goal status" }, failed("usage: naelao goal plan --json")]);
    calls.push(["Naelao", { command: "worker w x" }, failed(BOUNDARY)]);
    const { result, ran, notes } = await run(calls);
    expect(ran).toBe(calls.length);
    expect(notes).not.toContain("refused");
    expect(result.result?.output).toContain("could");
  });

  it("forgets a refusal once the same thing works, and ignores refusal words in ordinary output", () => {
    const wrong = { name: "Naelao", params: { command: "schedule creat" }, ok: false, error: "usage: naelao schedule list | create" };
    const right = { name: "Naelao", params: { command: "schedule create --name a" }, ok: true };
    const steps = Array.from({ length: MAX_SAME_REFUSAL * 2 }, (_, i) => (i % 2 ? right : { ...wrong, params: { command: "schedule creat" } }));
    expect(repeatedRefusal(steps)).toBeNull();
    const log = { name: "Bash", params: { commands: "cat run.log" }, ok: true, output: { stdout: `naelao: ${USAGE}\n` } };
    expect(repeatedRefusal(Array(6).fill(log))).toBeNull();
  });
});
