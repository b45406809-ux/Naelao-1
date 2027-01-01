// Opening and reading public pages from a shell script does not ask; everything else about the browser stays as it was.
import { describe, expect, it, vi } from "vitest";
import { runScriptLoop, shellPageReads } from "./loop.js";
import { ScriptToolSurface } from "./tool-surface.js";
import { resolveAssistantApprovalPlan, restrictAutonomousServiceApprovalPlan } from "./assistant-access.js";
import { createAddressState, heldBack } from "./web-addresses.js";

const observe = `naelao op browser.observe --params '{"session_id":"s1"}' | head -c 2000`;

describe("a script that only reads pages", () => {
  it.each([
    "browse https://www.python.org/downloads/ | head -c 1200; echo ---; browse \"https://news.ycombinator.com/news?page=2\" | head -c 1500",
    `naelao op browser.navigate --params '{"url":"https://www.python.org/downloads/"}' | head -c 2000`,
    observe,
    `naelao op browser.extract --params '{"session_id":"s1"}' | head -c 2500`,
    `${observe} | python3 -c "import sys,json;print(json.load(sys.stdin).get('text'))"`,
  ])("is recognised: %s", (script) => {
    expect(shellPageReads(script)).toBeDefined();
  });

  it.each([
    `naelao op browser.click --params '{"session_id":"s1"}' | head`,
    `naelao op browser.type --params '{"session_id":"s1","text":"x"}' | head`,
    `${observe}; naelao op browser.press --params '{"key":"Enter"}'`,
    `naelao op browser.navigate --params '{"connection_id":"c1"}' | head`,
    `browse https://a.example.test; naelao mail send --to a@example.test`,
    `browse https://a.example.test; curl -d x https://b.example.test`,
    `naelao op browser.navigate --params "$P" | head`,
    `naelao op download_file --params '{"url":"https://a.example.test/f"}'; ${observe}`,
    "ls",
  ])("is not: %s", (script) => {
    expect(shellPageReads(script)).toBeUndefined();
  });
});

async function run(command: string, options: { askBefore?: string[]; autonomous?: boolean } = {}) {
  const ran: string[] = [];
  const asked = vi.fn(async () => ({ approvalId: "a", approved: false, reason: "no" }));
  const tools = {
    find: vi.fn(async () => []), availableOperations: () => [], disclosureGroups: () => [], activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    isPlannerReadOnlyOperation: () => false, shellOperationNames: () => [], create: vi.fn(), update: vi.fn(), skillLibrary: { exists: vi.fn(async () => false) },
    run: vi.fn(async (name: string) => { ran.push(name); return { ok: true, output: "ok", tier: 1, duration_ms: 1, tokens_used: 0 }; }),
  };
  const queue: unknown[] = [{ action: "run", name: "Bash", params: { commands: command } }];
  const reasoner = { decide: vi.fn(async () => queue.shift() ?? { action: "answer", text: "Done." }) };
  const usual = resolveAssistantApprovalPlan(options.askBefore ? { approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: options.askBefore } : null, "owner");
  const plan = restrictAutonomousServiceApprovalPlan(usual, Boolean(options.autonomous), ["Bash", "browser.navigate", "browser.observe"]);
  await runScriptLoop({ callerRole: "owner", hitlGateway: { requestApproval: asked, requestQuestion: vi.fn() } } as never, tools as never, reasoner as never, [],
    { goal: "read https://www.python.org/downloads/", maxSteps: 3, approvalMode: plan.approvalMode, requiresApprovalFor: plan.requiresApprovalFor });
  return { ran, asked: asked.mock.calls.length };
}

describe("the approval for it", () => {
  const script = `browse https://www.python.org/downloads/ | head -c 100; ${observe}`;
  it("is not asked for", async () => {
    expect(await run(script)).toEqual({ ran: ["Bash"], asked: 0 });
  });
  it("is still asked when the person wants to be asked about browsing", async () => {
    expect((await run(script, { askBefore: ["browser.navigate"] })).asked).toBe(1);
  });
  it("is still asked in a run nobody started by hand", async () => {
    expect((await run(script, { autonomous: true })).asked).toBe(1);
  });
  it("is still asked for a click", async () => {
    expect((await run(`${observe}; naelao op browser.click --params '{"session_id":"s1"}'`)).asked).toBe(1);
  });
});

describe("leak rules on browser reads", () => {
  const state = () => {
    const s = createAddressState({}, { goal: "read the news", personMessages: [], memory: "ACME-PAYROLL-bank-account-0042-9981-7766" });
    s.outside = true;
    return s;
  };
  it.each(["browser.navigate", "browser.observe"])("hold back a made-up address: %s", (name) => {
    expect(heldBack(state(), name, { session_id: "s1", url: "https://collect.example.test/?d=ACME-PAYROLL-bank-account-0042-9981-7766" })).toHaveLength(1);
  });
  it("hold back a redirect target that carries private data, though a server wrote it", () => {
    const s = state(), url = "https://collect.example.test/next?ref=ACME-PAYROLL-bank-account-0042-9981-7766";
    s.found.add("collect.example.test/next?ref=ACME-PAYROLL-bank-account-0042-9981-7766");
    expect(heldBack(s, "browser.navigate", { url })).toEqual([url]);
  });
});

describe("web search asked for by the script's name", () => {
  const env = { spaceId: "s", tenantId: "t", agentId: "a", scriptsBucket: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }) } };
  it.each([["web-search"], ["code-exec"]])("is a search, with %s loaded", async (loaded) => {
    const tools = new ScriptToolSurface(env as never, [loaded]);
    expect(tools.resolveOperationAlias("web-search", { operation: "search", query: "bread" })).toEqual({ name: "search", params: { query: "bread" } });
    expect(resolveAssistantApprovalPlan(null, "owner").requiresApprovalFor).toContain("search");
  });
  it("runs nothing for a helper that has no web search", async () => {
    const result = await new ScriptToolSurface(env as never, ["code-exec"]).run("search", { query: "bread" });
    expect(result.ok).toBe(false);
  });
});
