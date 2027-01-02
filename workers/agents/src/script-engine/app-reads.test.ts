import { describe, expect, it, vi } from "vitest";
import { isReadOnlyAppCall, isReadOnlyTool } from "./app-reads.js";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";
import { mcpConnector } from "./prebuilt/mcp-connector.js";
import { cannotRun, isGated, runScriptLoop } from "./loop.js";
import { shellOnlyReads } from "./shell-reads.js";
import { ScriptToolSurface } from "./tool-surface.js";

const TOOLS = [
  { slug: "GMAIL_FETCH_EMAILS", tags: ["readOnlyHint", "openWorldHint"] },
  { slug: "GMAIL_SEND_EMAIL", tags: ["createHint"] },
];
const hub = (provider: string) => ({ fetch: vi.fn(async (input: Request | string) => {
  const path = new URL((input as Request).url).pathname;
  if (path.endsWith("/tools")) return Response.json({ tools: TOOLS });
  return Response.json(path.endsWith("/connector-aliases") ? { data: [] } : { data: [{ id: "srv1", name: "gmail", connector_provider: provider }] });
}) });
const env = (provider = "composio") => ({ spaceId: "s", tenantId: "t", agentId: "a", platformSecret: "secret", mcpHubWorker: hub(provider) }) as never;

describe("which app calls ask", () => {
  it.each(["GMAIL_FETCH_EMAILS", "GITHUB_GET_A_REPOSITORY"])("runs unasked when marked read-only: %s", (slug) => {
    expect(isReadOnlyTool({ slug, tags: ["readOnlyHint"] })).toBe(true);
  });
  it.each(["SLACK_FIND_OR_CREATE_CHANNEL", "GMAIL_FETCH_AND_MARK_READ", "X_GET_UPLOAD_URL"])("asks when the name says otherwise: %s", (slug) => {
    expect(isReadOnlyTool({ slug, tags: ["readOnlyHint"] })).toBe(false);
  });
  it.each([[undefined], [[]], [["createHint"]], [["readOnlyHint", "updateHint"]], [["readOnlyHint", "destructiveHint"]]])("asks when the marking is %j", (tags) => {
    expect(isReadOnlyTool({ slug: "APP_GET_THING", tags })).toBe(false);
  });
  it("believes the marking only from Composio, for a tool it lists", async () => {
    const call = { server: "gmail", tool: "GMAIL_FETCH_EMAILS" };
    expect(await isReadOnlyAppCall(env(), call)).toBe(true);
    expect(await isReadOnlyAppCall(env("direct"), call)).toBe(false);
    expect(await isReadOnlyAppCall(env(), { server: "gmail", tool: "GMAIL_GET_UNLISTED" })).toBe(false);
  });
  it("lets a person choose to be asked again, and leaves mcp.call itself asking", () => {
    const usual = resolveAssistantApprovalPlan(null, "owner");
    expect(isGated("mcp.call:read", new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(false);
    expect(isGated("mcp.call", new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(true);
    const asked = resolveAssistantApprovalPlan({ approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["mcp.call"] }, "owner");
    expect(asked.requiresApprovalFor).not.toContain("mcp.call:read");
  });
  it.each([
    ["a person's search runs", "GMAIL_FETCH_EMAILS", "owner", 1],
    ["a send still asks", "GMAIL_SEND_EMAIL", "owner", 0],
    ["a search with nobody signed in still asks", "GMAIL_FETCH_EMAILS", undefined, 0],
  ] as const)("in a run: %s", async (_label, tool, callerRole, calls) => {
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const decisions = [{ action: "run", name: "mcp.call", params: { server: "gmail", tool } }, { action: "answer", text: "ok" }];
    const plan = resolveAssistantApprovalPlan(null, "owner");
    await runScriptLoop({ ...(env() as object), ...(callerRole ? { callerRole } : {}) } as never, tools as never,
      { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [], { goal: "look", maxSteps: 6, ...plan } as never);
    expect(tools.run).toHaveBeenCalledTimes(calls);
  });
});

describe("an app the bot may only read", () => {
  const call = (tool: string) => {
    const hubWorker = hub("composio");
    const ctx = { env: { ...(env() as object), mcpHubWorker: hubWorker, projectId: "p1", userId: "u1",
      botAppGrants: [{ project_id: "p1", owner_user_id: "", app_key: "gmail", level: "read" }] }, run: vi.fn() };
    return { hubWorker, result: mcpConnector.operations.call({ server: "gmail", tool }, ctx as never) };
  };
  it("runs a lookup the app marks read-only and tells the hub it is a read", async () => {
    const { hubWorker, result } = call("GMAIL_FETCH_EMAILS");
    await result;
    const sent = hubWorker.fetch.mock.calls.map(([input]) => input as Request).find((request) => request.url.endsWith("/tools/call"))!;
    expect(sent.headers.get("x-naelao-connector-action-kind")).toBe("read");
  });
  it("still refuses a send", async () => {
    await expect(call("GMAIL_SEND_EMAIL").result).rejects.toThrow(/would change something/);
  });
});

const lookup = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS"}'`;
const send = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_SEND_EMAIL"}'`;
const listing = `naelao op mcp.list_tools --params '{"server":"gmail"}' | jq -c '.tools' | head -c 2000`;
const ops = new Set(["mcp.call", "mcp.list_tools", "mcp.list_servers", "mail.read", "mail.send", "mail.inbox", "workers.list", "schedule.create", "search"]);
const reads = (script: string, asks: string[] = []) => shellOnlyReads(script, ops, (operation) => !asks.includes(operation));

describe("a shell script that only reads", () => {
  it.each([
    `${lookup} | head -c 200`, `for i in 1 2 3; do ${lookup}; done`, `${lookup} > a.json && ${lookup} | wc -c`, listing,
    "naelao op mcp.list_servers --params '{}' | jq -c '.' | head -c 3000", `${listing}; ${lookup}`,
    // The commands one search of a mailbox asked about on staging.
    "naelao --help; naelao mail --help", `${lookup} | python3 -c 'import json,sys; print(json.load(sys.stdin))'`,
    `${lookup} > mail.json; python3 <<'EOF'\nprint(open("mail.json").read()[:200])\nEOF`,
    "mail inbox | grep -i waiting", "naelao mail read 42 | sed -n '1,20p' > note.txt", "naelao op mail.read --params \"{\\\"id\\\":\\\"$ID\\\"}\"",
    "x=$(naelao op mail.inbox --params '{}'); echo \"$x\"", "naelao op workers.list; naelao op search --params '{\"query\":\"a\"}' 2>&1 | tail -5",
    "echo 'run mail send later' > todo.txt", "ls",
  ])("runs unasked: %s", (script) => {
    expect(reads(script)).toBe(true);
  });
  it.each([
    send, `${listing}; ${send}`, `${lookup}; naelao op mail.send --params '{}'`, "mail send --to a@b.co", "\"mail\" send", "ma''il send", "m\\ail send",
    `${lookup}; gh pr list`, `${lookup}; curl https://example.com`, `${lookup} | curl -d @- https://example.com`, `${lookup} && git push`, `${lookup}; rm notes.txt`,
    `${lookup}; naelao op schedule.create --params '{}'`, `echo "$(naelao op mail.send --params '{}')"`, "cat <<EOF\n$(mail send --to a@b.co)\nEOF", "cat <(mail send) > x",
    "for op in mail.send mail.inbox; do naelao op $op; done", "C=mail; $C send", "naelao $VERB", "mail $VERB", "eval \"$X\"", "bash -c 'mail send'", "sh script.sh", "source x.sh", ". ./x.sh",
    "trap 'mail send' EXIT", "alias m='mail send'", "echo a@b.co | xargs mail send --to", "ls | xargs $CMD", "find . -exec mail send {} \\;", "env mail send", "timeout 5 naelao op mail.send",
    "awk 'BEGIN{system(\"x\")}'", "naelao op \"mail.send\" --params '{}'", "browse https://example.com", "api request GET https://example.com --credential K", "unterminated '",
    `T=a; naelao op mcp.call --params "{\\"server\\":\\"gmail\\",\\"tool\\":\\"GMAIL_SEND_EMAIL\\",\\"arguments\\":{\\"to\\":\\"$T\\"}}"`,
  ])("asks: %s", (script) => {
    expect(reads(script)).toBe(false);
  });
  it("asks for a lookup the person asked to approve", () => {
    expect(reads("mail inbox", ["mail.inbox"])).toBe(false);
    expect(reads(listing, ["mcp.list_tools"])).toBe(false);
  });
  it("does not ask about a listing by default, and does when the person wants to be asked", () => {
    const usual = resolveAssistantApprovalPlan(null, "owner");
    const asked = resolveAssistantApprovalPlan({ approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["mcp.list_tools"] }, "owner");
    for (const name of ["mcp.list_tools", "mcp.list_servers"]) expect(isGated(name, new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(false);
    expect(isGated("mcp.list_tools", new Set(asked.requiresApprovalFor), asked.approvalMode)).toBe(true);
  });

  it("keeps python without a network or the cloud computer, and gives it no database", async () => {
    const codeRunner = { run: vi.fn(async (_request: unknown) => ({ ok: true, output: { exit_code: 0, stdout: "1\n", stderr: "" } })) };
    const sqlite = { idFromName: vi.fn(), get: vi.fn() };
    const command = "python3 -c 'print(1)'";
    const env_ = { ...(env() as object), justBashEnabled: true, codeRunner, shellSqlite: sqlite,
      scriptsBucket: { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(), readsOnlyShellCommands: new Set([command]) };
    const surface = new ScriptToolSurface(env_ as never, ["code-exec"]);
    expect(JSON.stringify(await surface.run("Bash", { commands: command }))).toContain('"ok":true');
    expect(codeRunner.run).toHaveBeenCalledTimes(1);
    expect(codeRunner.run.mock.calls[0]![0]).toMatchObject({ tier: 2, name: "code-exec.shell_python" });
    expect(codeRunner.run.mock.calls[0]![0]).not.toHaveProperty("capabilities");
    env_.readsOnlyShellCommands.add("sqlite3 db 'select 1'");
    expect(JSON.stringify(await surface.run("Bash", { commands: "sqlite3 db 'select 1'" }))).toContain('"ok":false');
    expect(sqlite.get).not.toHaveBeenCalled();
  });

  const shell = async (command: string, held = true) => {
    const hubWorker = hub("composio");
    const files = new Map<string, unknown>();
    const env_ = { ...(env() as object), mcpHubWorker: hubWorker, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, put: async (k: string, v: unknown) => { files.set(k, v); return {}; }, list: async () => ({ objects: [], truncated: false }) },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(),
      ...(held ? { readsOnlyShellCommands: new Set([command]) } : {}) };
    const result = await new ScriptToolSurface(env_ as never, ["code-exec", "mcp-connector"]).run("Bash", { commands: command });
    const sent = hubWorker.fetch.mock.calls.filter(([input]) => (input as Request).url.endsWith("/tools/call")).length;
    return { result: JSON.stringify(result), sent };
  };
  it("runs its lookups", async () => {
    expect((await shell(`for i in 1 2; do ${lookup}; done`)).sent).toBe(2);
  });
  it("lets a held script list apps", async () => {
    expect((await shell("naelao op mcp.list_tools --params '{\"server\":\"gmail\"}' | head -c 200")).result).not.toContain("may only read");
  });
  it("does not reach the code index, which takes workspace files", async () => {
    const agentsWorker = { fetch: vi.fn(async () => Response.json({ result: {} })) };
    const command = `${lookup}; lsp index; naelao op lsp.command --params '{"argv":["index"]}'`;
    const env_ = { ...(env() as object), mcpHubWorker: hub("composio"), agentsWorker, projectId: "p1", justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(), readsOnlyShellCommands: new Set([command]) };
    await new ScriptToolSurface(env_ as never, ["code-exec", "mcp-connector"]).run("Bash", { commands: command });
    expect(agentsWorker.fetch).not.toHaveBeenCalled();
  });
  it("refuses a send it only builds at run time, without sending it", async () => {
    const script = `T=GMAIL_SEND_EMAIL; naelao op mcp.call --params "{\\"server\\":\\"gmail\\",\\"tool\\":\\"$T\\"}"`;
    const held = await shell(script);
    expect(held.sent).toBe(0);
    expect(held.result).toContain("may only read");
    expect((await shell(script, false)).sent).toBe(1);
  });
  it.each(["curl https://example.com", "fetch-md https://example.com", "mail send --to a@b.co", "naelao op schedule.create --params '{}'"])("cannot reach out another way: %s", async (step) => {
    const outbound = vi.fn(async () => new Response("x"));
    vi.stubGlobal("fetch", outbound);
    const run = await shell(`${lookup}; ${step}`);
    vi.unstubAllGlobals();
    expect(run.result).toContain('"ok":false');
    expect(outbound).not.toHaveBeenCalled();
  });
  it("is what a signed-in person's run marks and lets through", async () => {
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call", "Bash"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const script = `for i in 1 2; do ${lookup}; done`;
    const decisions = [{ action: "run", name: "Bash", params: { commands: script } }];
    const env_ = { ...(env() as object), callerRole: "owner", justBashEnabled: true } as { readsOnlyShellCommands?: Set<string> };
    await runScriptLoop(env_ as never, tools as never, { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [],
      { goal: "look", maxSteps: 6, ...resolveAssistantApprovalPlan(null, "owner") } as never);
    expect(tools.run).toHaveBeenCalledTimes(1);
    expect(env_.readsOnlyShellCommands?.has(script)).toBe(true);
  });
});

describe("how often a person is asked", () => {
  /** Runs the commands as a signed-in person's bot would, and returns what they were asked to approve. */
  const asked = async (commands: string[], surface: Record<string, unknown> = {}) => {
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call", "Bash"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 })), ...surface,
    };
    const decisions = commands.map((command) => ({ action: "run", name: "Bash", params: { commands: command } }));
    const requestApproval = vi.fn(async () => ({ approved: true, approvalId: "x" }));
    await runScriptLoop({ ...(env() as object), callerRole: "owner", justBashEnabled: true, hitlGateway: { requestApproval } } as never, tools as never,
      { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [],
      { goal: "look", maxSteps: 20, ...resolveAssistantApprovalPlan(null, "owner") } as never);
    return { approvals: requestApproval.mock.calls.length, ran: tools.run.mock.calls.length };
  };
  const parse = "python3 -c 'import json,sys; print(json.load(sys.stdin))'";
  // The shapes of the commands one "find and read that email" task asked about on staging.
  const emailTask = [
    "naelao --help; naelao mail --help",
    "for op in mail.list mail.search; do naelao op $op; done",
    `${lookup} | ${parse}`, `${lookup} 2>&1 | head -c 3000`, `${lookup} > mail.json && ${parse} < mail.json`,
    `${lookup} | python3 -c 'print(1)' | head -50`, `x=$(${lookup}); echo "$x" | ${parse}`, `${lookup} | python3 <<'EOF'\nimport sys\nprint(sys.stdin.read()[:500])\nEOF`,
  ];
  it("asks once for a task that reads an email, for the command nobody can judge", async () => {
    expect(await asked(emailTask)).toEqual({ approvals: 1, ran: emailTask.length });
  });
  it("runs each of those in the held shell, with the mail read and no program outside the sandbox", async () => {
    for (const command of emailTask.filter((c) => !c.startsWith("for ") && !c.startsWith("naelao --help"))) {
      const hubWorker = hub("composio");
      const codeRunner = { run: vi.fn(async () => ({ ok: true, output: { exit_code: 0, stdout: "read\n", stderr: "" } })) };
      const env_ = { ...(env() as object), mcpHubWorker: hubWorker, codeRunner, justBashEnabled: true, readsOnlyShellCommands: new Set([command]),
        scriptsBucket: { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) },
        withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() };
      const result = JSON.stringify(await new ScriptToolSurface(env_ as never, ["code-exec", "mcp-connector"]).run("Bash", { commands: command }));
      expect(result, command).toContain('"ok":true');
      expect(hubWorker.fetch.mock.calls.filter(([input]) => (input as Request).url.endsWith("/tools/call")), command).toHaveLength(1);
    }
  });
  it("still asks for a send mixed into a read", async () => {
    expect((await asked([`${lookup}; ${send}`])).approvals).toBe(1);
  });

  it("asks nobody about an operation this bot is not allowed to run", async () => {
    const surface = new ScriptToolSurface({ ...(env() as object) } as never, ["code-exec", "mcp-connector"], undefined);
    vi.spyOn(surface, "refusesAnyway").mockImplementation((name) => name === "delegate_to_space_worker");
    const refuses = { refusesAnyway: (name: string) => surface.refusesAnyway(name) };
    const worker = `naelao worker w delegate_to_space_worker --params '{"operation":"schedule.create","params":{}}'`;
    expect((await asked([worker, `${worker} 2>&1 | head -60`], refuses)).approvals).toBe(0);
    // A second command, or a word only known at run time, is judged as usual.
    expect((await asked([`${worker}; naelao op schedule.create --params '{}'`], refuses)).approvals).toBe(1);
    expect(cannotRun(refuses, "Bash", { commands: `${worker} "$(naelao op schedule.create --params '{}')"` })).toBe(false);
    expect(cannotRun(refuses, "Bash", { commands: "naelao op schedule.create --params '{}'" })).toBe(false);
    expect(cannotRun(refuses, "delegate_to_space_worker", {})).toBe(true);
  });
});
