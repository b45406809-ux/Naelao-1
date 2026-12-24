// P24.07: a turn in a shared Project chat runs only for the exact session and bot Spaces authorizes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { platformCandidateForModel } from "../../workers/agents/src/shared/openrouter-model-catalog.js";
import { platformModelPricing } from "../../packages/billing-core/src/index.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

const granted = { session_id: "sess-1", preset: "read_only", target: null,
  performer: { acting_bot_id: "bot1", agent_id: "naelao-agent", bot_owner_id: "bob", name: "Bit" } };

function memoryBucket(written: string[]): R2Bucket {
  const store = new Map<string, { text: string; etag: string; customMetadata?: Record<string, string> }>();
  const meta = (key: string) => { const item = store.get(key); return item ? { key, etag: item.etag, size: item.text.length, customMetadata: item.customMetadata ?? {}, uploaded: new Date(),
    text: async () => item.text, arrayBuffer: async () => new TextEncoder().encode(item.text).buffer } : null; };
  return { head: async (key: string) => meta(key), get: async (key: string) => meta(key), delete: async () => undefined,
    list: async () => ({ objects: [], truncated: false }),
    put: async (key: string, value: unknown, options?: { customMetadata?: Record<string, string> }) => {
      written.push(key);
      store.set(key, { text: typeof value === "string" ? value : new TextDecoder().decode(value as Uint8Array), etag: String(written.length), ...(options?.customMetadata ? { customMetadata: options.customMetadata } : {}) });
      return meta(key);
    } } as unknown as R2Bucket;
}

async function run(authority: unknown, extra: Record<string, unknown> = {}) {
  const asked: Array<Record<string, unknown>> = [], paths: string[] = [];
  const spaces = { async fetch(request: Request) {
    paths.push(new URL(request.url).pathname);
    if (new URL(request.url).pathname.endsWith("/run-authority")) {
      asked.push(await request.json() as Record<string, unknown>);
      return authority ? Response.json(authority) : Response.json({ error_code: "not_found" }, { status: 404 });
    }
    if (new URL(request.url).pathname.endsWith("/artifact-validation/check")) return Response.json({ allowed: true, status: "PASSED" });
    if (request.method === "POST" && /\/(agent-activity|notifications)$/.test(new URL(request.url).pathname)) outside.push(await request.clone().text());
    if (request.method === "POST" && new URL(request.url).pathname.endsWith("/memory/facts")) notes.push(await request.json());
    if (request.url.includes("/assistant-access")) return Response.json({ effective_role: "owner" });
    return Response.json({});
  } } as unknown as Fetcher;
  const kept = new Map<string, unknown>(), hitl: string[] = [];
  const notes: unknown[] = [], files: string[] = [], outside: string[] = [];
  const env = { PLATFORM_SECRET: "test", OPENROUTER_API_KEY: "k", BILLING_WORKER: { fetch: async () => Response.json({ plan_tier: "free", allowed: true }) },
    HITL_APPROVAL_DO: { idFromName: () => "h", get: () => ({ fetch: async (url: Request | string, init?: RequestInit) => { const request = new Request(url, init); if (request.method === "POST") hitl.push((await request.clone().text()).slice(0, 600)); return Response.json({ status: "rejected", id: "r" }); } }) }, SPACES_WORKER: spaces,
    CONCURRENCY_DO: { idFromName: () => "lock", get: () => ({ fetch: async () => Response.json({ acquired: true, fencingToken: 1, released: true }) }) },
    SCRIPTS_R2: memoryBucket(files) };
  const agent = new NaelaoAgentDO({ id: { toString: () => "do" }, waitUntil: () => undefined, storage: { sql: createDOSqlStorage(), async setAlarm() {}, async deleteAlarm() {}, async getAlarm() { return null; },
    async get(key: string) { return kept.get(key); }, async put(key: string, value: unknown) { kept.set(key, value); },
    async delete(key: string) { return kept.delete(key); }, async list() { return new Map(); } } } as never, env as never);
  await writeAgentConfig(env.SCRIPTS_R2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "You are an assistant.",
    scripts: { prebuilt: ["r2-workspace", "memory"], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
  const response = await agent.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "hello", spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1", userId: "alex", projectId: "bot1",
      sessionId: "sess-1", sharedProject: { project_id: "shp", thread_id: "th" }, apiKey: "", ...extra }) }));
  const body = await response.json() as { error_code?: string };
  return { status: response.status, error: body.error_code, body: JSON.stringify(body), asked, paths, hitl, notes, files, outside };
}

describe("shared Project run authority", () => {
  it.each([
    ["the person is not a member", null, {}],
    ["the chat is another session", { ...granted, session_id: "sess-2" }, {}],
    ["Spaces chose another bot", { ...granted, performer: { ...granted.performer, acting_bot_id: "bot2" } }, {}],
    ["the bot's agent differs", { ...granted, performer: { ...granted.performer, agent_id: "other" } }, {}],
    ["it is a delegated worker", granted, { context: { sub_agent_id: "w1" } }],
  ])("refuses when %s", async (_name, authority, extra) => {
    expect(await run(authority, extra)).toMatchObject({ status: 403, error: "shared_project_authority_unavailable" });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("saves a note without asking anyone to approve it", async () => {
    let turn = 0;
    const offered: string[] = [];
    const save = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "Remember", arguments: JSON.stringify({ text: "code word PELICAN", doing: "Saving" }) } }] };
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      const tools = (JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function: { name: string } }> }).tools ?? [];
      offered.push(...tools.map((tool) => tool.function.name));
      return Response.json({ choices: [{ message: tools.length && !turn++ ? save : { content: "OK." } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }));
    const result = await run(granted, { model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: platformCandidateForModel("openrouter/z-ai/glm-5.3-flash", "free", platformModelPricing("openrouter/z-ai/glm-5.3-flash")) });
    expect(offered).toEqual(expect.arrayContaining(["Remember", "Recall"]));
    expect(result.body).not.toContain("needed approval");
    expect(result.hitl.filter((filed) => filed.includes("memory.remember"))).toEqual([]);
    expect(result.notes).toEqual([expect.objectContaining({ attribute: "code word PELICAN", relation: "note" })]);
  });

  it("lets a bot granted project files create one in the project's own space only", async () => {
    let turn = 0;
    const create = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "CreateFile", arguments: JSON.stringify({ path: "plan.txt", content: "ship on Friday", doing: "Writing" }) } }] };
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      const tools = (JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[] }).tools ?? [];
      return Response.json({ choices: [{ message: tools.length && !turn++ ? create : { content: "OK." } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }));
    const result = await run({ ...granted, preset: "shared_files" }, { model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: platformCandidateForModel("openrouter/z-ai/glm-5.3-flash", "free", platformModelPricing("openrouter/z-ai/glm-5.3-flash")) });
    expect(result.body).not.toContain("needed approval");
    expect(result.files.filter((key) => key.endsWith("plan.txt"))).toEqual(["spaces/space1/groups/th/workspace/plan.txt"]);
  });

  it("keeps the Project's words out of the bot's activity log, and never parks a question", async () => {
    let turn = 0;
    const ask = { role: "assistant", content: null, tool_calls: [{ id: "q1", type: "function", function: { name: "AskUser", arguments: JSON.stringify({ question: "Which HERON date?" }) } }] };
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      const tools = (JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[] }).tools ?? [];
      return Response.json({ choices: [{ message: tools.length && !turn++ ? ask : { content: "The HERON plan ships Friday." } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }));
    const result = await run(granted, { model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: platformCandidateForModel("openrouter/z-ai/glm-5.3-flash", "free", platformModelPricing("openrouter/z-ai/glm-5.3-flash")) });
    // Only the housekeeping call reaches the approval store: no request carrying the question.
    expect(result.hitl.join()).not.toContain("HERON");
    expect(JSON.parse(result.body).pending_question).toBeUndefined();
    expect(JSON.parse(result.body).result).toMatchObject({ ok: true, output: "The HERON plan ships Friday." });
    await vi.waitFor(() => expect(result.outside.length).toBeGreaterThan(0));
    expect(result.outside.join()).not.toContain("HERON");
  });

  it("asks Spaces about the acting person, bot and thread, and admits an exact match", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: "Friday." } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })));
    const result = await run(granted, { model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: platformCandidateForModel("openrouter/z-ai/glm-5.3-flash", "free", platformModelPricing("openrouter/z-ai/glm-5.3-flash")) });
    expect(result.asked[0]).toEqual({ actor_user_id: "alex", bot_id: "bot1", thread_id: "th" });
    expect(result.error).not.toBe("shared_project_authority_unavailable");
    // The checks between steps ask about the Project too, never about a group membership it does not have.
    expect(result.body).not.toContain("group_authority_revoked");
    expect(result.paths.filter((path) => path.endsWith("-workspace-authority"))).toEqual([]);
    // Memory is read from, and the run's digest written to, the Project; never the bot.
    expect(result.paths).toEqual(expect.arrayContaining(["/spaces/space1/projects/shp/memory/facts", "/spaces/space1/projects/shp/memory/fabric"]));
    expect(result.paths.filter((path) => path.startsWith("/spaces/space1/projects/bot1/memory"))).toEqual([]);
  });
});
