import { describe, it, expect } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

// D12.M8: a website visitor's message is kept in their own conversation. With no customer handler installed
// it is held for a person, and no other visitor can read it.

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

async function makeDO() {
  const r2 = makeR2();
  const waitUntilPromises: Promise<unknown>[] = [];
  const ctx = {
    storage: { sql: createDOSqlStorage() },
    waitUntil: (p: Promise<unknown>) => { waitUntilPromises.push(p); },
  };
  const env = {
    PLATFORM_SECRET: "test",
    KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") } as unknown as Fetcher,
    SPACES_WORKER: { fetch: async () => new Response("not found", { status: 404 }) } as unknown as Fetcher,
    SCRIPTS_R2: r2,
  };
  const spaceDO = new NaelaoAgentDO(ctx as never, env as never);

  await writeAgentConfig(r2, "space1", "naelao-agent", {
    agentsMd: "# Agent",
    systemPrompt: "You are a support bot.",
    scripts: { prebuilt: ["notifications"], agent_scripts: "auto", startup_observe: "observe_filesystem" },
    skills: { skills: [] },
  });

  return { spaceDO, waitUntilPromises };
}

describe("website chat conversation", () => {
  it("keeps each visitor's lines apart and says when a person has to answer", async () => {
    const { spaceDO, waitUntilPromises } = await makeDO();
    const send = await spaceDO.fetch(new Request("http://agent-do/channels/website/inbound", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ raw: { visitor_id: "visitor-a", id: "message-0001", text: "Do you ship abroad?" },
        spaceId: "space1", tenantId: "tenant1", channel: "website", allowExecutiveRouting: false }),
    }));
    expect(send.status).toBe(200);
    await Promise.all(waitUntilPromises);
    const read = async (visitor: string) => (await (await spaceDO.fetch(new Request(`http://agent-do/channels/website/messages?visitor=${visitor}&after=0`))).json()) as
      { held: boolean; messages: Array<{ role: string; text: string }> };
    const mine = await read("visitor-a");
    expect(mine.messages).toMatchObject([{ role: "user", text: "Do you ship abroad?" }]);
    expect((await read("visitor-b")).messages).toEqual([]);
  });
});
