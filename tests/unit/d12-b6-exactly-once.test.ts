import { describe, it, expect, vi } from "vitest";
import { app } from "../../workers/agents/src/index.js";
import type { AgentsEnv } from "../../workers/agents/src/index.js";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { replayIngress, type ChannelIngressQueueMessage } from "../../workers/agents/src/channels/ingress-queue.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

// B6 (D12.8.14): webhooks through the real route, queue replay and Agent DO, with 1 in 10 deliveries failing
// and 1 in 10 sent twice by the provider. Every message must be stored once: none lost, none doubled.
// B6_EVENTS=10000 runs the full corpus; the default keeps the suite quick.
const EVENTS = Number(process.env["B6_EVENTS"] ?? 500);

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

describe("B6 exactly-once", () => {
  it(`loses and duplicates none of ${EVENTS} webhooks`, async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const r2 = makeR2();
    const sql = createDOSqlStorage();
    const env = {
      PLATFORM_SECRET: "test",
      KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") },
      SPACES_WORKER: { fetch: async () => new Response("not found", { status: 404 }) },
      SCRIPTS_R2: r2,
    } as unknown as Record<string, unknown>;
    const agent = new NaelaoAgentDO({ storage: { sql }, waitUntil: (p: Promise<unknown>) => { p.catch(() => {}); } } as never, env as never);
    await writeAgentConfig(r2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "Support.", scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });

    let seed = 11;
    const oneInTen = () => { seed = (seed * 48271) % 2147483647; return seed % 10 === 0; };
    let faults = 0;
    const queue: ChannelIngressQueueMessage[] = [];
    const statement = (query: string) => {
      const stmt = {
        bind: () => stmt,
        first: async () => query.includes("FROM channel_links")
          ? { enabled: 1, project_id: null, extension_instance_id: null, extension_script_sha256: null }
          : { id: "space1", tenant_id: "tenant1", status: "active", project_id: null },
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 1 } }),
      };
      return stmt;
    };
    Object.assign(env, {
      CHANNEL_INGRESS_QUEUE_ENABLED: "true",
      CHANNEL_SESSIONS: { send: async (message: ChannelIngressQueueMessage) => { queue.push(message); } },
      PLATFORM_DB: { prepare: statement },
      CREDENTIALS_WORKER: { fetch: async () => Response.json({ value: "telegram-secret" }) },
      NAELAO_AGENT_DO: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: () => ({ fetch: async (request: Request) => {
          if (new URL(request.url).pathname.endsWith("/inbound") && oneInTen()) { faults++; throw new Error("agent-do unavailable"); }
          return agent.fetch(request);
        } }),
      },
    });
    const deliver = async (request: Request) => app.fetch(request, env as unknown as AgentsEnv);
    const post = (n: number) => deliver(new Request("https://agents.naelao.com/channels/telegram/inbound/space1", {
      method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "telegram-secret" },
      body: JSON.stringify({ update_id: n, message: { message_id: n, chat: { id: 7, type: "private" }, from: { id: 7 }, date: 1_700_000_000, text: `message ${n}` } }),
    }));
    for (let n = 1; n <= EVENTS; n++) {
      expect((await post(n)).status).toBe(200);
      if (oneInTen()) await post(n);
    }
    let retries = 0;
    while (queue.length) {
      const message = queue.shift()!;
      try { await replayIngress(env as never, message, deliver); }
      catch { if (++retries > EVENTS) throw new Error("never delivered"); queue.push(message); }
    }
    const rows = sql.exec("SELECT external_id, COUNT(*) AS n FROM channel_messages WHERE direction='inbound' GROUP BY external_id").toArray() as unknown as Array<{ n: number }>;
    expect({ stored: rows.length, duplicated: rows.filter((row) => row.n > 1).length }).toEqual({ stored: EVENTS, duplicated: 0 });
    expect(faults).toBeGreaterThan(0);
  }, 900_000);
});
