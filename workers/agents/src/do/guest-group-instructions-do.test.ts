// Part 34.6 (D34.07): an answer that goes to an outside group chat, where guests can read it, is built from the guest
// instructions alone, even when the person who asked is the owner. The real Agent DO with a stand-in run loop.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { writeAgentConfig } from "../script-engine/agent-config.js";
import { DEFAULT_WORKING_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../shared/openrouter-model-catalog.js";
import { instructionsKey } from "../bot-files.js";
import { getAdapter } from "../launchpad/channels.js";
import { isOutsideGroupChat } from "../communications/channel-progress.js";

const platformEvidence = platformCandidateForModel(DEFAULT_WORKING_MODEL, "free", { ...platformModelPricing(DEFAULT_WORKING_MODEL)!, label: "GLM 5.3 Flash" });
const seen = vi.hoisted(() => [] as Array<{ instructions: string | undefined; skill: unknown }>);
vi.mock("../script-engine/loop.js", async importOriginal => {
  const original = await importOriginal<typeof import("../script-engine/loop.js")>();
  return { ...original, runScriptLoop: vi.fn(async (env: { scriptsBucket: R2Bucket }, _tools: unknown, reasoner: unknown) => {
    seen.push({ instructions: (reasoner as { deps: { ownerInstructions?: string } }).deps.ownerInstructions,
      skill: await env.scriptsBucket.get("spaces/space1/scripts/secret/SCRIPT.md") });
    return { level: "L1", notes: [], trace: [], result: { ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 } };
  }) };
});
vi.mock("../communications/core.js", async importOriginal => ({ ...await importOriginal<typeof import("../communications/core.js")>(), scopeAccess: async () => true }));

const { NaelaoAgentDO } = await import("./NaelaoAgentDO.js");

async function run(to: string) {
  const store = new Map<string, string>([
    [instructionsKey("space1", "project-a"), "MAIN-ONLY"],
    [instructionsKey("space1", "project-a", "guest"), "GUEST-TEXT"],
    ["spaces/space1/scripts/secret/SCRIPT.md", "private"],
  ]);
  const r2 = {
    async put(key: string, value: unknown) { store.set(key, typeof value === "string" ? value : new TextDecoder().decode(value as ArrayBuffer)); return {}; },
    async get(key: string) {
      const text = store.get(key);
      if (text === undefined) return null;
      const bytes = new TextEncoder().encode(text);
      return { size: bytes.byteLength, uploaded: new Date(), etag: "x", async text() { return text; }, async arrayBuffer() { return bytes.slice().buffer; }, body: text };
    },
    async head(key: string) { return store.has(key) ? {} : null; },
    async delete() {},
    async list(opts?: { prefix?: string }) { return { objects: [...store.keys()].filter(k => k.startsWith(opts?.prefix ?? "")).map(key => ({ key, size: 1, uploaded: new Date(), etag: "x" })), truncated: false }; },
  } as unknown as R2Bucket;
  const kv = new Map<string, unknown>();
  const kvApi = { get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => kv.delete(k),
    list: async () => new Map(), transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(kvApi) };
  const spaces = { fetch: async (input: RequestInfo) => {
    const url = new URL((input as Request).url);
    if (/\/projects\/[^/]+$/.test(url.pathname)) return Response.json({ execution_ceiling: 2, daily_spend_cap_credits: 0 });
    if (/\/assistant-access$/.test(url.pathname)) return Response.json({ effective_role: "owner" });
    if (/model-policy$/.test(url.pathname)) return Response.json({ policy: null });
    if (url.pathname === "/internal/business-subscription-status") return Response.json({ gated: false, active: true, reason: "" });
    return Response.json({ ok: true });
  } };
  const concurrency = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => {
    const path = new URL(r.url).pathname;
    return Response.json(path.endsWith("/request") ? { acquired: true, token: 1 } : path.endsWith("/renew") ? { renewed: true } : path.endsWith("/release") ? { released: true } : { ok: true });
  } }) };
  const instance = new NaelaoAgentDO({ storage: Object.assign(createDOStorage(), kvApi), id: { toString: () => "do-1" }, waitUntil: () => {} } as never, {
    PLATFORM_SECRET: "guest", OPENROUTER_API_KEY: "test-key", SCRIPTS_R2: r2, SPACES_WORKER: spaces, CONCURRENCY_DO: concurrency,
    BILLING_WORKER: { fetch: async () => Response.json({ ok: true }) }, KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") },
    NAELAO_AGENT_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({}) }) },
  } as never);
  await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "bot",
    scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
  seen.length = 0;
  const response = await instance.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json", "x-naelao-role": "owner" },
    body: JSON.stringify({ goal: "hello", spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1", userId: "user-a", projectId: "project-a", sessionId: "sess-1", runId: "run-1",
      model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: platformEvidence, channelUpdates: { channel: "telegram", to, signature: "x" } }) }));
  expect(response.status, await response.clone().text()).toBe(200);
  return seen[0]!;
}

describe("the owner writing from an outside chat", () => {
  it("reads the main instructions and skills in their own chat", async () => {
    const own = await run("4242");
    expect(own.instructions).toBe("MAIN-ONLY");
    expect(own.skill).not.toBeNull();
  });

  it("reads only the guest material when the answer goes to a group", async () => {
    const group = await run("-1004242");
    expect(group.instructions).toBe("GUEST-TEXT");
    expect(group.skill).toBeNull();
  });

  it("tells a group from a private chat the way Telegram numbers them", () => {
    const chat = (id: number, type: string) => getAdapter("telegram")!.normalizeInbound({ message: { message_id: 1, date: 1, text: "hi", from: { id: 7 }, chat: { id, type } } })!;
    expect(isOutsideGroupChat({ to: chat(-100123, "supergroup").recipient_id })).toBe(true);
    expect(isOutsideGroupChat({ to: chat(7, "private").recipient_id })).toBe(false);
    expect(isOutsideGroupChat({ to: "9:-55" })).toBe(true);
    expect(isOutsideGroupChat({ to: "9:55" })).toBe(false);
  });
});
