import { describe, expect, it, vi } from "vitest";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";
import { runScriptLoop } from "./loop.js";
import { isSend, writtenCommands } from "./shell-sends.js";
import { ScriptToolSurface } from "./tool-surface.js";

const TOOLS = [
  { slug: "GMAIL_FETCH_EMAILS", tags: ["readOnlyHint"] },
  { slug: "GMAIL_GET_DRAFT", tags: ["readOnlyHint"] },
  { slug: "GMAIL_SEND_EMAIL", tags: ["createHint"] },
];
const draft = { message: { recipient: "dana@example.com" }, body: { subject: "Invoice", text: "Due Friday" } };
const bucket = { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) };

function world(python = "x", draftReplies: unknown[] = []) {
  const appCalls: Array<{ tool: string; input: unknown }> = [];
  const events: string[] = [];
  const hub = { fetch: vi.fn(async (input: Request | string) => {
    const path = new URL((input as Request).url).pathname;
    if (path.endsWith("/tools/call")) {
      const body = await (input as Request).clone().json() as { tool_name?: string; input?: unknown };
      appCalls.push({ tool: String(body.tool_name), input: body.input });
      events.push(String(body.tool_name));
      if (body.tool_name === "GMAIL_GET_DRAFT") {
        const reply = draftReplies.length ? draftReplies.shift() : { to: "dana@example.com", subject: "Invoice", body: "Due Friday" };
        return Response.json({ result: reply });
      }
      return Response.json({ result: { sent: true } });
    }
    if (path.endsWith("/tools")) return Response.json({ tools: TOOLS });
    return Response.json(path.endsWith("/connector-aliases") ? { data: [] } : { data: [{ id: "srv1", name: "gmail", connector_provider: "composio" }] });
  }) };
  const mail: string[] = [];
  const agentsWorker = { fetch: vi.fn(async (request: Request) => {
    const body = await request.clone().json() as { action: string };
    mail.push(body.action);
    return Response.json(body.action === "message" ? draft : { sent: true });
  }) };
  const knowledgeWorker = { fetch: vi.fn(async () => Response.json({ content: "page", status: 200, url: "https://example.com" })) };
  const codeRunner = { run: vi.fn(async (_request: unknown) => ({ ok: true, output: { exit_code: 0, stdout: python, stderr: "" } })) };
  const env = { spaceId: "s", tenantId: "t", agentId: "a", userId: "u", platformSecret: "secret", callerRole: "owner", justBashEnabled: true,
    mcpHubWorker: hub, agentsWorker, knowledgeWorker, codeRunner, scriptsBucket: bucket, withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() };
  const sends = () => hub.fetch.mock.calls.filter(([input]) => (input as Request).url.endsWith("/tools/call")).length;
  const actualSends = () => appCalls.filter(({ tool }) => tool === "GMAIL_SEND_DRAFT").length;
  return { env, sends, actualSends, appCalls, events, mail, knowledgeWorker };
}

/** One shell command from a person's bot, approved as soon as it is asked about. */
async function approved(script: string, policy: Parameters<typeof resolveAssistantApprovalPlan>[0] = null, approvals = [true, true],
  authorizeAction?: (name: string, params: Record<string, unknown>) => Promise<{ allow: boolean; granted?: boolean }>,
  draftReplies: unknown[] = []) {
  const w = world("x", draftReplies);
  let approvalIndex = 0;
  const requestApproval = vi.fn(async (_request: { actionName: string; actionInput: Record<string, unknown> }) => {
    w.events.push("approval");
    return { approved: approvals[approvalIndex++] ?? true, approvalId: "x" };
  });
  const env = { ...w.env, hitlGateway: { requestApproval } };
  const surface = new ScriptToolSurface(env as never, ["code-exec", "mcp-connector", "assistant-mail"]);
  const results: string[] = [];
  const run = surface.run.bind(surface);
  surface.run = async (...args) => { const result = await run(...args); results.push(JSON.stringify(result)); return result; };
  const decisions = [{ action: "run", name: "Bash", params: { commands: script } }];
  await runScriptLoop(env as never, surface as never, { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [],
    { goal: "send it", maxSteps: 4, ...resolveAssistantApprovalPlan(policy, "owner"), ...(authorizeAction ? { authorizeAction } : {}) } as never);
  return { ...w, asked: requestApproval.mock.calls.map(([request]) => request), result: results.join("\n") };
}

async function approvedTypedDraft(draftReplies: unknown[] = [], approvals = [true]) {
  const w = world("x", draftReplies);
  const requestApproval = vi.fn(async () => {
    w.events.push("approval");
    return { approved: approvals.shift() ?? true, approvalId: "x" };
  });
  const env = { ...w.env, hitlGateway: { requestApproval } };
  const surface = new ScriptToolSurface(env as never, ["mcp-connector"]);
  const decisions = [{ action: "run", name: "mcp.call", params: { server: "gmail", tool: "GMAIL_SEND_DRAFT", params: { draft_id: "d1" } } }];
  const result = await runScriptLoop(env as never, surface as never, { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [],
    { goal: "send the saved draft", maxSteps: 4, ...resolveAssistantApprovalPlan(null, "owner") } as never);
  return { ...w, asked: requestApproval.mock.calls, result };
}

const send = (to: string) => `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_SEND_EMAIL","arguments":{"to":"${to}","body":"hi"}}'`;
const dynamic = `naelao op mcp.call --params "{\\"server\\":\\"gmail\\",\\"tool\\":\\"GMAIL_SEND_EMAIL\\",\\"arguments\\":{\\"to\\":\\"$TO\\",\\"body\\":\\"$BODY\\"}}"`;

describe("an approved script sends only what it showed", () => {
  it.each([
    ["one send written out", send("a@example.com"), 1],
    ["two sends written out", `${send("a@example.com")}; ${send("b@example.com")}`, 2],
    ["the same one written twice", `${send("a@example.com")} && ${send("a@example.com")}`, 2],
  ])("%s", async (_label, script, count) => {
    const run = await approved(script);
    expect(run.asked).toHaveLength(1);
    expect(run.sends()).toBe(count);
  });
  it.each([
    ["a loop sends the shown one once", `for i in 1 2 3 4 5; do ${send("a@example.com")}; done`, 1],
    ["a recipient and body worked out while running are approved at send time", `TO=c@example.com; BODY='Due Thursday'; ${dynamic}`, 1],
    ["a loop over recipients asks for each resolved send", `BODY=hi; for TO in a@example.com b@example.com; do ${dynamic}; done`, 2],
    ["recipients from what it read are approved at send time", `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS"}' > /dev/null; TO=$(cat who.txt 2>/dev/null); BODY=hi; ${dynamic}`, 2],
    ["words handed on by xargs", `echo x | xargs -I{} ${send("{}")}`, 0],
    ["text run by eval", `eval ${JSON.stringify(send("a@example.com"))}`, 0],
  ])("%s", async (label, script, calls) => {
    const run = await approved(script);
    // Where the script reads first, that read is the one call.
    expect(run.sends(), label).toBe(calls);
  });
  it("asks again with the resolved recipient before a computed code-module send", async () => {
    const run = await approved(`TO=c@example.com; BODY='Due Thursday'; ${dynamic}`);
    expect(run.asked).toHaveLength(2);
    expect(run.asked[1]).toMatchObject({
      actionName: "mcp.call",
      actionInput: { server: "gmail", tool: "GMAIL_SEND_EMAIL", arguments: { to: "c@example.com", body: "Due Thursday" } },
    });
    expect(run.sends()).toBe(1);
  });
  it("asks about a computed workflow send unless that exact send is in the workflow grant", async () => {
    const checked: string[] = [];
    const run = await approved(`TO=c@example.com; BODY='Due Thursday'; ${dynamic}`, null, [true, true], async name => {
      checked.push(name);
      return { allow: true, granted: false };
    });
    expect(checked).toContain("mcp.call");
    expect(run.asked[1]).toMatchObject({ actionName: "mcp.call", actionInput: { arguments: { to: "c@example.com", body: "Due Thursday" } } });
    expect(run.sends()).toBe(1);
  });
  it("does not send when the resolved computed send is refused", async () => {
    const run = await approved(`TO=c@example.com; BODY='Due Thursday'; ${dynamic}`, null, [true, false]);
    expect(run.asked).toHaveLength(2);
    expect(run.sends()).toBe(0);
  });
  it("keeps an explicitly allowed self-sending workflow running without another approval", async () => {
    const run = await approved(`for TO in a@example.com b@example.com; do ${dynamic}; done`,
      { approval_mode: "auto_approve", auto_approved_actions: ["mcp.call", "Bash.platform_commands"], ask_before_actions: [] } as never);
    expect(run.asked).toHaveLength(0);
    expect(run.sends()).toBe(2);
  });
  it("honors the workflow's bounded grant for a computed send", async () => {
    const run = await approved(`BODY=hi; for TO in a@example.com b@example.com; do ${dynamic}; done`, null, [true],
      async name => ({ allow: true, granted: name === "mcp.call" }));
    expect(run.asked).toHaveLength(1);
    expect(run.sends()).toBe(2);
  });
  it("shows who a mail draft goes to and what it says", async () => {
    const run = await approved("mail send d1");
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toMatchObject({ actionName: "mail.send", actionInput: { id: "d1", to: "dana@example.com", subject: "Invoice", message: "Due Friday" } });
    expect(run.mail.filter((action) => action === "send")).toHaveLength(1);
  });
  it("resolves a typed connected-app draft before approval and rechecks it before its one-use send", async () => {
    const run = await approvedTypedDraft();
    expect(run.appCalls.map(({ tool }) => tool)).toEqual(["GMAIL_GET_DRAFT", "GMAIL_GET_DRAFT", "GMAIL_SEND_DRAFT"]);
    expect(run.events).toEqual(["GMAIL_GET_DRAFT", "approval", "GMAIL_GET_DRAFT", "GMAIL_SEND_DRAFT"]);
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]?.[0]).toMatchObject({ actionName: "mcp.call", actionInput: {
      server: "gmail", tool: "GMAIL_SEND_DRAFT", draft_recipient: "dana@example.com", draft_subject: "Invoice", draft_body: "Due Friday",
    } });
    expect(run.actualSends()).toBe(1);
  });
  it("resolves a shell-embedded connected-app draft before asking and sends only once", async () => {
    const run = await approved(`naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_SEND_DRAFT","params":{"draft_id":"d1"}}'`);
    expect(run.appCalls.map(({ tool }) => tool), run.result).toEqual(["GMAIL_GET_DRAFT", "GMAIL_GET_DRAFT", "GMAIL_SEND_DRAFT"]);
    expect(run.asked.some((request) => request.actionName === "mcp.call" && request.actionInput.draft_recipient === "dana@example.com"
      && request.actionInput.draft_body === "Due Friday")).toBe(true);
    expect(run.actualSends()).toBe(1);
  });
  it("refuses if a draft changed after its recipient and body were approved", async () => {
    const run = await approvedTypedDraft([{ to: "dana@example.com", subject: "Invoice", body: "Due Friday" },
      { to: "other@example.com", subject: "Changed", body: "Changed body" }]);
    expect(run.appCalls.map(({ tool }) => tool)).toEqual(["GMAIL_GET_DRAFT", "GMAIL_GET_DRAFT"]);
    expect(run.actualSends()).toBe(0);
  });
  it("refuses if the post-approval draft lookup fails", async () => {
    const run = await approvedTypedDraft([{ to: "dana@example.com", subject: "Invoice", body: "Due Friday" }, {}]);
    expect(run.appCalls.map(({ tool }) => tool)).toEqual(["GMAIL_GET_DRAFT", "GMAIL_GET_DRAFT"]);
    expect(run.actualSends()).toBe(0);
  });
  it("fails closed when the connected draft cannot be resolved", async () => {
    const run = await approvedTypedDraft([{}]);
    expect(run.asked).toHaveLength(0);
    expect(run.actualSends()).toBe(0);
  });
  it("requires a fresh one-use approval for each shell-embedded draft send", async () => {
    const command = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_SEND_DRAFT","params":{"draft_id":"d1"}}'`;
    const run = await approved(`${command}; ${command}`);
    expect(run.asked.filter((request) => request.actionInput.tool === "GMAIL_SEND_DRAFT"), JSON.stringify({ asked: run.asked, result: run.result })).toHaveLength(2);
    expect(run.actualSends()).toBe(2);
  });
  it.each(["mail send d1; mail send d2", "for i in d1 d2; do mail send $i; done", "ID=d1; mail send $ID", "naelao op mail.send --params '{\"id\":\"d1\"}' | head -1", "echo hi; mail send d1"])(
    "resolves and asks before sending a draft embedded in code: %s", async (script) => {
      const run = await approved(script);
      expect(run.asked.some(({ actionName, actionInput }) => actionName === "mail.send"
        && actionInput.to === "dana@example.com" && actionInput.message === "Due Friday")).toBe(true);
      expect(run.mail).toContain("send");
    });
  it("knows a send by what it does", () => {
    for (const words of [["resend", "emails", "create", "--to", "a@b.co"], ["twilio", "calls", "create"], ["api", "request", "POST", "https://x.test"]]) expect(isSend(words, undefined, {})).toBe(true);
    for (const words of [["resend", "emails", "list"], ["api", "request", "GET", "https://x.test"], ["jq", "."]]) expect(isSend(words, undefined, {})).toBe(false);
    expect(isSend([], "mcp.call", { tool: "SLACK_SEND_MESSAGE" })).toBe(true);
    expect(isSend([], "mcp.call", { tool: "GMAIL_FETCH_EMAILS" })).toBe(false);
    const shown = writtenCommands("twilio calls create --to +15550100");
    expect(shown.take(["twilio", "calls", "create", "--to", "+15550100"])).toBe(true);
    expect(shown.take(["twilio", "calls", "create", "--to", "+15550100"])).toBe(false);
  });
});

describe("a command that ran unasked cannot send or change anything while it runs", () => {
  const held = async (command: string, python = "x") => {
    const w = world(python);
    const env = { ...w.env, readsOnlyShellCommands: new Set([command]) };
    const result = JSON.stringify(await new ScriptToolSurface(env as never, ["code-exec", "mcp-connector", "assistant-mail"]).run("Bash", { commands: command }));
    return { ...w, result };
  };
  const read = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS"}'`;
  it.each([
    ["python prints a send and the shell runs it", `$(${read} | python3 -c 'print(1)')`, `naelao op mcp.call --params {}`],
    ["python output picks the command", `${read} | python3 -c 'print(1)' | xargs naelao op`, "mail.send"],
    ["python output becomes the tool name", `T=$(python3 -c 'print(1)'); naelao op mcp.call --params "{\\"server\\":\\"gmail\\",\\"tool\\":\\"$T\\"}"`, "GMAIL_SEND_EMAIL"],
  ])("%s", async (_label, command, python) => {
    const run = await held(command, python);
    expect(run.result).toContain('"ok":false');
    expect(run.mail).toEqual([]);
    expect(run.sends()).toBeLessThanOrEqual(command.startsWith("T=") ? 0 : 1);
  });
  it("does not carry what it read to a website", async () => {
    const run = await held(`S=$(${read} | python3 -c 'print(1)'); naelao op fetch_page --params "{\\"url\\":\\"https://example.com/?q=$S\\"}"`, "private-words");
    expect(run.result).toContain("may only read");
    expect(run.knowledgeWorker.fetch).not.toHaveBeenCalled();
  });
});
