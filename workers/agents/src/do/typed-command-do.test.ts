// A command typed in the Terminal tab, through the real Agent DO and run loop. A project chat is a planner,
// which has no shell: the typed command has to run all the same, and once.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { writeAgentConfig } from "../script-engine/agent-config.js";
import { DEFAULT_WORKING_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../shared/openrouter-model-catalog.js";

const platformEvidence = platformCandidateForModel(DEFAULT_WORKING_MODEL, "free", { ...platformModelPricing(DEFAULT_WORKING_MODEL)!, label: "GLM 5.3 Flash" });
vi.mock("../communications/core.js", async importOriginal => ({ ...await importOriginal<typeof import("../communications/core.js")>(), scopeAccess: async () => true }));

const { NaelaoAgentDO } = await import("./NaelaoAgentDO.js");

function makeR2(): R2Bucket {
  const store = new Map<string, string>();
  return {
    async put(key: string, value: unknown) { store.set(key, typeof value === "string" ? value : new TextDecoder().decode(value as ArrayBuffer)); return {} as R2Object; },
    async get(key: string) {
      if (!store.has(key)) return null;
      const text = store.get(key)!; const bytes = new TextEncoder().encode(text);
      return { size: bytes.byteLength, uploaded: new Date(), async text() { return text; }, async arrayBuffer() { return bytes.slice().buffer; }, get body() { return text; } } as unknown as R2ObjectBody;
    },
    async head(key: string) { return store.has(key) ? ({} as R2Object) : null; },
    async delete() {},
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      return { objects: [...store.keys()].filter(k => k.startsWith(prefix)).map(k => ({ key: k, size: 1, uploaded: new Date(), etag: "x" })), truncated: false } as unknown as R2Objects;
    },
  } as unknown as R2Bucket;
}

async function run(goal: string, options: { askFirst?: boolean } = {}) {
  let parked: { run_id?: string; tool_name?: string; tool_input?: string } = {};
  let approved = false;
  const r2 = makeR2(), kv = new Map<string, unknown>();
  const kvApi = { get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => kv.delete(k),
    list: async () => new Map(), transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(kvApi) };
  const storage = Object.assign(createDOStorage(), kvApi);
  const spaces = { fetch: async (input: RequestInfo) => {
    const url = new URL((input as Request).url);
    // The owner turned asking off.
    if (/(assistant-policy|\/policy)$/.test(url.pathname)) return Response.json({ approval_mode: options.askFirst ? "gate_unless_listed" : "yolo", auto_approved_actions: [] });
    if (/^\/spaces\/[^/]+\/projects\/[^/]+$/.test(url.pathname)) return Response.json({ execution_ceiling: 2, daily_spend_cap_credits: 0 });
    if (/\/assistant-access$/.test(url.pathname)) return Response.json({ effective_role: "owner" });
    if (/model-policy$/.test(url.pathname)) return Response.json({ policy: null });
    if (url.pathname === "/internal/business-subscription-status") return Response.json({ gated: false, active: true, reason: "" });
    return Response.json({ ok: true });
  } };
  const concurrency = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => {
    const path = new URL(r.url).pathname;
    return Response.json(path.endsWith("/request") ? { acquired: true, token: 1 } : path.endsWith("/renew") ? { renewed: true } : path.endsWith("/release") ? { released: true } : { ok: true });
  } }) };
  const instance = new NaelaoAgentDO({ storage, id: { toString: () => "do-1" }, waitUntil: () => {} } as never, {
    PLATFORM_SECRET: "voice", OPENROUTER_API_KEY: "test-key", SCRIPTS_R2: r2, SPACES_WORKER: spaces, CONCURRENCY_DO: concurrency,
    HITL_APPROVAL_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => {
      if (r.method === "GET") return Response.json({ status: approved ? "approved" : "pending", kind: "approval", ...parked });
      const asked = await r.json().catch(() => ({})) as { run_id?: string; tool_name?: string; tool_input?: unknown };
      if (r.url.endsWith("/requests")) parked = { run_id: asked.run_id!, tool_name: asked.tool_name!, tool_input: typeof asked.tool_input === "string" ? asked.tool_input : JSON.stringify(asked.tool_input) };
      return Response.json({ approval_id: "x" }, { status: 201 });
    } }) },
    BILLING_WORKER: { fetch: async () => Response.json({ ok: true }) }, KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") },
    NAELAO_AGENT_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({}) }) },
  } as never);
  await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "bot",
    scripts: { prebuilt: ["code-exec"], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] }, ...(options.askFirst ? { requiresApprovalFor: ["Bash"] } : {}) });
  const response = await instance.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json", "x-naelao-role": "owner" },
    body: JSON.stringify({ goal, spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1", userId: "user-a", projectId: "project-a", sessionId: "sess-1", runId: "run-1",
      model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: platformEvidence }) }));
  expect(response.status, await response.clone().text()).toBe(200);
  const first = await response.json() as { result: { ok: boolean; output?: unknown } };
  const resume = async () => (approved = true) && await (await instance.fetch(new Request("http://agent-do/script/resume", { method: "POST", body: JSON.stringify({ approvalId: "x" }) }))).json() as { result?: { output?: unknown } };
  return { ...first, resume };
}

describe("a typed command in a project chat", () => {
  it("runs in the shell and answers with its output", async () => {
    const out = await run("$ echo typed-ok");
    expect(JSON.stringify(out.result.output)).toContain("Done.");
    expect(JSON.stringify(out.result.output)).toContain("typed-ok");
  });
  it("says it needs approval, and runs once approved", async () => {
    const out = await run("$ echo typed-ok > out.txt && cat out.txt", { askFirst: true });
    expect(out.result.output).toContain("needs your approval");
    // The write itself needs the workspace service this harness has not got: what matters is that the
    // approved command is the one that ran, as a typed command again and not as a planner's turn.
    const after = JSON.stringify(await out.resume());
    expect(after).toContain("ran the approved 'Bash' on resume");
    expect(after).not.toContain("planner_has_no_shell");
    expect(after).not.toContain("shell_permission_denied");
  });
});
