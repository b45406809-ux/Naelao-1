// Spec P31.06: a task the voice model wrote in a live call asks before acting, even in a "never ask" Space,
// and its words are not counted as typed by the person. The real Agent DO with a stand-in run loop.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { writeAgentConfig } from "../script-engine/agent-config.js";
import { DEFAULT_WORKING_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../shared/openrouter-model-catalog.js";

const platformEvidence = platformCandidateForModel(DEFAULT_WORKING_MODEL, "free", { ...platformModelPricing(DEFAULT_WORKING_MODEL)!, label: "GLM 5.3 Flash" });
const seen = vi.hoisted(() => [] as Array<{ plan: { approvalMode?: string; requiresApprovalFor?: string[] }; origin: unknown }>);
vi.mock("../script-engine/loop.js", async importOriginal => {
  const original = await importOriginal<typeof import("../script-engine/loop.js")>();
  return { ...original, runScriptLoop: vi.fn(async (env: { runOrigin?: unknown }, _tools: unknown, _reasoner: unknown, _steps: unknown, opts: { approvalMode?: string; requiresApprovalFor?: string[] }) => {
    seen.push({ plan: opts, origin: env.runOrigin });
    return { level: "L1", notes: [], trace: [], result: { ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 } };
  }) };
});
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

async function run(context: Record<string, unknown> | undefined) {
  const r2 = makeR2(), kv = new Map<string, unknown>();
  const kvApi = { get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => kv.delete(k),
    list: async () => new Map(), transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(kvApi) };
  const storage = Object.assign(createDOStorage(), kvApi);
  const spaces = { fetch: async (input: RequestInfo) => {
    const url = new URL((input as Request).url);
    // The owner turned asking off.
    if (/(assistant-policy|\/policy)$/.test(url.pathname)) return Response.json({ approval_mode: "yolo", auto_approved_actions: [] });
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
    HITL_APPROVAL_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({ approval_id: "x" }, { status: 201 }) }) },
    BILLING_WORKER: { fetch: async () => Response.json({ ok: true }) }, KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") },
    NAELAO_AGENT_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({}) }) },
  } as never);
  await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "bot",
    scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
  seen.length = 0;
  const response = await instance.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json", "x-naelao-role": "owner" },
    body: JSON.stringify({ goal: "send it to sam@example.test", spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1", userId: "user-a", projectId: "project-a", sessionId: "sess-1", runId: "run-1",
      model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: platformEvidence, ...(context ? { context } : {}) }) }));
  expect(response.status, await response.clone().text()).toBe(200);
  return seen[0]!;
}

describe("a task started by voice", () => {
  it("keeps a never-ask Space's typed run as it was", async () => {
    const typed = await run(undefined);
    expect(typed.plan.approvalMode).toBe("gate_listed");
    expect(typed.origin).toMatchObject({ voiceBrief: false });
  });
  it("asks first and is read as the model's words", async () => {
    const voice = await run({ voice_brief: true });
    // Everything asks except the listed safe actions.
    expect(voice.plan.approvalMode).toBe("gate_unless_listed");
    expect(voice.plan.requiresApprovalFor).not.toContain("mail.send");
    expect(voice.plan.requiresApprovalFor).not.toContain("browser.click");
    expect(voice.origin).toMatchObject({ voiceBrief: true });
  });
});
