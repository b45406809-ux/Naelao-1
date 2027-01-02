import { describe, expect, it, vi } from "vitest";
import { resolveAssistantApprovalPlan, SCHEDULED_RUN_UNASKED } from "./assistant-access.js";
import { DESKTOP_INPUT } from "./desktop-approval.js";
import { runScriptLoop } from "./loop.js";

const click = (x: number, machine = "cloud-desktop") => ({ action: "run", name: "environment.screen_input", params: { machine_id: machine, type: "click", x, y: 1 } });
const look = (machine = "cloud-desktop") => ({ action: "run", name: "environment.screen", params: { machine_id: machine } });

/** One task. `x` above 100 stands for a button; the gateway approves what it is asked. */
async function run(decisions: unknown[], options: { open?: boolean; askBefore?: string[]; resumeSteps?: unknown[] } = {}) {
  const asked: string[] = [], ran: Array<[string, unknown, boolean | undefined]> = [];
  const env = { spaceId: "s", tenantId: "t", agentId: "a", callerRole: "product_end_user",
    cloudDesktopOpen: vi.fn(async () => options.open ?? true),
    cloudDesktopSafe: vi.fn(async (input: { type?: string; x?: number }) => input.type === "click" && (input.x ?? 0) < 100),
    hitlGateway: { requestApproval: vi.fn(async (request: { actionName: string; actionInput: { x?: number; type?: string; key?: string } }) => {
      const input = request.actionInput;
      asked.push(request.actionName === "environment.screen" ? "look" : input.type === "type" ? "type text" : input.type === "key" ? `key ${input.key}` : `click ${input.x}`);
      return { approved: true, approvalId: "a1" };
    }), requestQuestion: vi.fn() } } as Record<string, unknown>;
  const tools = { find: vi.fn(async () => []), availableOperations: () => ["environment.screen", "environment.screen_input"],
    shellOperationNames: () => ["environment.screen", "environment.screen_input"], disclosureGroups: () => [], activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async (name: string, params: Record<string, unknown>) => { ran.push([name, params.x, env.cloudDesktopGuard as boolean | undefined]); return { ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 }; }) };
  const queue = [...decisions];
  const plan = resolveAssistantApprovalPlan(options.askBefore ? { approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: options.askBefore } : null, "product_end_user");
  await runScriptLoop(env as never, tools as never, { decide: vi.fn(async () => queue.shift() ?? { action: "answer", text: "ok" }) } as never, [],
    { goal: "use the desktop", maxSteps: 12, ...(options.resumeSteps ? { resumeSteps: options.resumeSteps } : {}), ...plan } as never);
  return { asked, ran };
}

describe("approvals on the cloud desktop", () => {
  it("looks freely once it is open, and asks for the look that turns it on", async () => {
    expect((await run([look()])).asked).toEqual([]);
    expect((await run([look()], { open: false })).asked).toEqual(["look"]);
  });
  it("still asks before looking at the person's own computer", async () => {
    expect((await run([look("laptop")])).asked).toEqual(["look"]);
  });
  it("asks for the first input of a task, then only for what is not harmless, and guards the unasked ones", async () => {
    const { asked, ran } = await run([click(1), click(2), click(200), click(3)]);
    expect(asked).toEqual(["click 1", "click 200"]);
    expect(ran).toEqual([["environment.screen_input", 1, undefined], ["environment.screen_input", 2, true],
      ["environment.screen_input", 200, undefined], ["environment.screen_input", 3, true]]);
  });
  it("remembers the first approval when the bot clicks through its shell, as a worker does", async () => {
    const shell = (x: number) => ({ action: "run", name: "Bash", params: { commands: `naelao op environment.screen_input --params '{"machine_id":"cloud-desktop","type":"click","x":${x},"y":1}'` } });
    expect((await run([shell(1), shell(2), shell(200)])).asked).toEqual(["click 1", "click 200"]);
  });
  it("asks before every input on the person's own computer", async () => {
    expect((await run([click(1, "laptop"), click(2, "laptop")])).asked).toEqual(["click 1", "click 2"]);
  });
  it("does not ask again after the task resumes", async () => {
    const resumeSteps = [{ name: "environment.screen_input", params: click(1).params, ok: true }];
    expect((await run([click(2)], { resumeSteps })).asked).toEqual([]);
  });
  it("asks every time when the person asked to be asked", async () => {
    expect((await run([click(1), click(2)], { askBefore: ["environment.screen_input"] })).asked).toEqual(["click 1", "click 2"]);
    expect((await run([look()], { askBefore: ["environment.screen"] })).asked).toEqual(["look"]);
  });
  it("asks however the call says it is safe or already approved, as a page's text might tell the bot to", async () => {
    const claimed = { ...click(200), params: { ...click(200).params, safe: true, approved: true, if_safe: false } };
    expect((await run([click(1), claimed])).asked).toEqual(["click 1", "click 200"]);
  });
  it("asks before typing and pressing Return after the first desktop input", async () => {
    const typed = { action: "run", name: "environment.screen_input", params: { machine_id: "cloud-desktop", type: "type", text: "fictional item" } };
    const enter = { action: "run", name: "environment.screen_input", params: { machine_id: "cloud-desktop", type: "key", key: "Return" } };
    expect((await run([click(1), typed, enter])).asked).toEqual(["click 1", "type text", "key Return"]);
  });
  it("runs a scripted natural-language product lookup through the desktop tools and returns the observed price", async () => {
    const calls: Array<{ name: string; params: Record<string, unknown> }> = [];
    const answers = [
      { action: "run", name: "environment.list", params: {} },
      look(),
      click(10),
      look(),
      click(20),
      look(),
      { action: "answer", text: "The fictional Cedar Desk Lamp costs $24.00." },
    ];
    const asked: string[] = [];
    const env = { spaceId: "s", tenantId: "t", agentId: "a", callerRole: "product_end_user",
      cloudDesktopOpen: vi.fn(async () => true), cloudDesktopSafe: vi.fn(async () => true),
      hitlGateway: { requestApproval: vi.fn(async () => { asked.push("approval"); return { approved: true, approvalId: "catalog-click" }; }), requestQuestion: vi.fn() } };
    const tools = { find: vi.fn(async () => []), availableOperations: () => ["environment.list", "environment.screen", "environment.screen_input"],
      shellOperationNames: () => ["environment.screen", "environment.screen_input"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async (name: string, params: Record<string, unknown>) => {
        calls.push({ name, params });
        const output = name === "environment.list" ? { environments: [{ id: "cloud-desktop", capabilities: ["screen:view", "screen:control"] }] }
          : name === "environment.screen" ? { page: calls.filter((call) => call.name === "environment.screen").length === 1 ? "Catalog home: Categories, Lamps" : "Cedar Desk Lamp — $24.00" }
          : { accepted: true };
        return { ok: true, output, tier: 1 as const, duration_ms: 1, tokens_used: 0 };
      }) };
    const plan = resolveAssistantApprovalPlan(null, "product_end_user");
    const result = await runScriptLoop(env as never, tools as never, { decide: vi.fn(async () => answers.shift() ?? { action: "answer", text: "done" }) } as never, [],
      { goal: "Find the lamp price in the catalog and tell me the item and price", maxSteps: 12, ...plan } as never);
    expect(result.result?.output).toBe("The fictional Cedar Desk Lamp costs $24.00.");
    expect(calls.map(({ name }) => name)).toEqual(["environment.list", "environment.screen", "environment.screen_input", "environment.screen", "environment.screen_input", "environment.screen"]);
    expect(asked).toHaveLength(1);
    expect(calls[1]!.params).toMatchObject({ machine_id: "cloud-desktop" });
    expect(calls[2]!.params).toMatchObject({ machine_id: "cloud-desktop", type: "click", x: 10 });
  });
  it("does not let a scheduled run click by itself", () => {
    expect(SCHEDULED_RUN_UNASKED).not.toContain(DESKTOP_INPUT);
  });
});
