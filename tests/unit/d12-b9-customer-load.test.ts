import { customerChatFetch } from "../../workers/agents/src/communications/customer-shards";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";
import { GLM_5_3_FLASH_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../../workers/agents/src/shared/openrouter-model-catalog.js";

// B9 (D12.M3.3): many customers write to one bot at once. The real Agent DO inbound and drain run with the
// handler's model call replaced by a fixed 800 ms wait and the other workers answering from memory, so the
// measure is how long the one DO takes, not a provider. B9_CUSTOMERS=1000 is the full run.
const CUSTOMERS = Number(process.env["B9_CUSTOMERS"] ?? 50);
const TURNS = 3;
const MODEL_MS = 800;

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

describe("B9 customer load", () => {
  it.each([0, 4])(`answers ${CUSTOMERS} customers x ${TURNS} messages once each, split into %i parts`, async (parts) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const waiting: Promise<unknown>[] = [];
    const r2 = makeR2();
    const env = {
      PLATFORM_SECRET: "test",
      OPENROUTER_API_KEY: "synthetic-openrouter-key",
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
    const makeAgent = () => new NaelaoAgentDO({ storage: { sql: createDOSqlStorage() }, waitUntil: (p: Promise<unknown>) => { waiting.push(p); } } as never, env as never);
    await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "Support.", scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });

    const sent = new Map<string, number>(), took: number[] = [];
    const prepare = (agent: NaelaoAgentDO) => {
    const internal = agent as unknown as Record<string, (...args: never[]) => unknown>;
    const buildEnv = internal["buildScriptEngineEnv"]!.bind(agent) as (...args: unknown[]) => Promise<Record<string, unknown>>;
    Object.assign(agent, {
      buildScriptEngineEnv: async (...args: unknown[]) => ({ ...await buildEnv(...args), codeRunner: { runChannel: async (input: { channel: { event: { payload: { text: string } } } }) => {
        await new Promise(resolve => setTimeout(resolve, MODEL_MS));
        return { ok: true, channel_replies: [`re: ${input.channel.event.payload.text}`] };
      } } }),
      loadActiveChannelHandler: async () => ({ name: "support", extensionId: "ext", version: "1", scope: "PROJECT_BOUND", code: "", maxConcurrency: 1000, knowledgeCollections: [], limits: {} }),
      deliverToChannel: async (_tools: unknown, _channel: string, params: unknown) => {
        const text = JSON.stringify(params).match(/re: (c\d+-t\d+)/)?.[1];
        if (text && sent.has(text)) { took.push(Date.now() - sent.get(text)!); sent.delete(text); }
        return { ok: true };
      },
    });
    return agent;
    };
    const bot = prepare(makeAgent()), shards = Array.from({ length: parts }, () => prepare(makeAgent()));
    const agent = { fetch: (request: Request) => parts ? customerChatFetch(request, bot, shards) : bot.fetch(request) };

    const inbound = (customer: number, turn: number) => {
      const text = `c${customer}-t${turn}`;
      sent.set(text, Date.now());
      return agent.fetch(new Request("http://agent-do/channels/whatsapp/inbound", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "proj1", extensionInstanceId: "install1", extensionScriptSha256: "a".repeat(64), spaceId: "space1", tenantId: "tenant1",
          model: GLM_5_3_FLASH_MODEL, openRouterCapabilityEvidence: evidence,
          raw: { entry: [{ changes: [{ value: { messages: [{ from: `1555${String(customer).padStart(6, "0")}`, id: text, timestamp: "1700000000", text: { body: text } }] } }] }] } }),
      }));
    };
    for (let turn = 1; turn <= TURNS; turn++) {
      await Promise.all(Array.from({ length: CUSTOMERS }, (_, customer) => inbound(customer, turn)));
      await Promise.all(waiting.splice(0));
    }
    took.sort((a, b) => a - b);
    const p95 = took[Math.ceil(took.length * 0.95) - 1]!;
    process.stdout.write(`B9 customers=${CUSTOMERS} replies=${took.length} p50=${took[Math.floor(took.length / 2)]}ms p95=${p95}ms max=${took.at(-1)}ms\n`);
    expect(took).toHaveLength(CUSTOMERS * TURNS);
    // Every customer is in the one list the owner sees, however their chats are spread.
    const listed = await (await agent.fetch(new Request("http://agent-do/channels/sessions"))).json() as { count: number };
    expect(listed.count).toBe(Math.min(CUSTOMERS, 200));
  }, 900_000);
});
