import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";
import { GLM_5_3_FLASH_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../../workers/agents/src/shared/openrouter-model-catalog.js";

const evidence = platformCandidateForModel(GLM_5_3_FLASH_MODEL, "free", { ...platformModelPricing(GLM_5_3_FLASH_MODEL)!, label: "GLM 5.3 Flash" });

function makeR2(): R2Bucket {
  const store = new Map<string, { text: string; etag: string; customMetadata: Record<string, string> }>();
  let revision = 0;
  const bucket = {
    async put(key: string, value: unknown, options?: { customMetadata?: Record<string, string> }) {
      const text = typeof value === "string" ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
      const etag = String(++revision);
      store.set(key, { text, etag, customMetadata: options?.customMetadata ?? {} });
      return { etag } as R2Object;
    },
    async get(key: string) {
      const row = store.get(key);
      if (!row) return null;
      const bytes = new TextEncoder().encode(row.text);
      return { size: bytes.byteLength, uploaded: new Date(), async text() { return row.text; }, async arrayBuffer() { return bytes.slice().buffer; }, get body() { return row.text; } } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      const row = store.get(key);
      return row ? ({ etag: row.etag, customMetadata: row.customMetadata } as unknown as R2Object) : null;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const objects = [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k, size: store.get(k)!.text.length, uploaded: new Date(), etag: store.get(k)!.etag }));
      return { objects, truncated: false, cursor: undefined } as unknown as R2Objects;
    },
  };
  return bucket as unknown as R2Bucket;
}

afterEach(() => { vi.unstubAllGlobals(); });

// D12.M3.2: one turn at a time per customer chat, in the order the customer wrote, and no message left behind
// after a restart. The handler and delivery are stand-ins; the Agent DO's inbound route and drain are real.
async function fixture(sql = createDOSqlStorage()) {
  const waiting: Promise<unknown>[] = [], delivered: string[] = [], held = new Map<string, () => void>();
  const r2 = makeR2();
  const env = {
    PLATFORM_SECRET: "test", OPENROUTER_API_KEY: "synthetic-openrouter-key",
    KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") },
    SPACES_WORKER: { fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/runtime-work")) return Response.json({ acquired: true });
      if (path.endsWith("/external-message-usage")) return Response.json({ allowed: true });
      if (/\/projects\/[^/]+$/.test(path)) return Response.json({ execution_ceiling: 2, daily_spend_cap_credits: 0 });
      return Response.json({});
    } },
    SCRIPTS_R2: r2,
  };
  await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "Support.", scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
  const start = () => {
    const agent = new NaelaoAgentDO({ storage: { sql }, waitUntil: (p: Promise<unknown>) => { waiting.push(p); } } as never, env as never);
    const buildEnv = (agent as unknown as Record<string, (...args: unknown[]) => Promise<Record<string, unknown>>>)["buildScriptEngineEnv"]!.bind(agent);
    Object.assign(agent, {
      buildScriptEngineEnv: async (...args: unknown[]) => ({ ...await buildEnv(...args), codeRunner: { runChannel: async (input: { channel: { event: { payload: { text: string } } } }) => {
        const text = input.channel.event.payload.text;
        if (text.startsWith("slow")) await new Promise<void>(release => held.set(text, release));
        return { ok: true, channel_replies: [`re: ${text}`] };
      } } }),
      loadActiveChannelHandler: async () => ({ name: "support", extensionId: "ext", version: "1", scope: "PROJECT_BOUND", code: "", maxConcurrency: 10, knowledgeCollections: [], limits: {} }),
      deliverToChannel: async (_tools: unknown, _channel: string, params: unknown) => { delivered.push(JSON.stringify(params).match(/re: ([a-z0-9 -]+)/)![1]!); return { ok: true }; },
    });
    return agent;
  };
  const inbound = (agent: NaelaoAgentDO, text: string, from = "1555000001") => agent.fetch(new Request("http://agent-do/channels/whatsapp/inbound", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: "proj1", extensionInstanceId: "install1", extensionScriptSha256: "a".repeat(64), spaceId: "space1", tenantId: "tenant1",
      model: GLM_5_3_FLASH_MODEL, openRouterCapabilityEvidence: evidence,
      raw: { entry: [{ changes: [{ value: { messages: [{ from, id: text, timestamp: "1700000000", text: { body: text } }] } }] }] } }),
  }));
  const settle = async () => { while (waiting.length) await Promise.all(waiting.splice(0)); };
  const until = async (condition: () => boolean) => { for (let i = 0; i < 500 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 2)); expect(condition()).toBe(true); };
  return { sql, start, inbound, delivered, held, settle, until, waiting };
}

describe("customer chat order", () => {
  it("answers a chat's messages one at a time, in order, without making another customer wait", async () => {
    const f = await fixture(), agent = f.start();
    await f.inbound(agent, "slow first");
    await f.until(() => f.held.has("slow first"));
    await f.inbound(agent, "second");
    await f.inbound(agent, "other customer", "1555000002");
    await f.until(() => f.delivered.includes("other customer"));
    expect(f.delivered).toEqual(["other customer"]);
    f.held.get("slow first")!();
    await f.settle();
    expect(f.delivered).toEqual(["other customer", "slow first", "second"]);
  });

  it("does not lose or block a chat whose turn was cut off by a restart", async () => {
    const f = await fixture(), before = f.start();
    await f.inbound(before, "slow lost");
    await f.until(() => f.held.has("slow lost"));
    f.waiting.splice(0); // The old instance is gone; its turn never finishes.
    const after = f.start();
    await f.inbound(after, "after restart");
    await f.settle();
    // The cut-off turn may have reached the provider, so it goes to a person rather than being sent again.
    const rows = f.sql.exec("SELECT text, answered FROM channel_messages WHERE direction='inbound'").toArray();
    expect(rows.filter((row) => (row as { answered: number }).answered === 2)).toEqual([]);
    expect(f.sql.exec("SELECT human_takeover FROM channel_sessions").toArray()).toEqual([{ human_takeover: 1 }]);
    expect(f.delivered).toEqual([]);
  });
});
