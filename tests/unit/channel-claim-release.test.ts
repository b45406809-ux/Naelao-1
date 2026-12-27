// D20.8.4 (T0-2): a claimed channel message that fails before anything starts must be taken again on retry.
import { describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

const conversation = vi.hoisted(() => ({ fail: true }));
vi.mock("../../workers/agents/src/communications/conversations.js", async (original) => ({
  ...(await original<object>()),
  channelConversation: async () => {
    if (conversation.fail) throw new Error("conversation_unavailable");
    return "member-session";
  },
}));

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

const delivery = () => new Request("http://agent-do/channels/whatsapp/inbound", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ spaceId: "space1", tenantId: "tenant1", allowExecutiveRouting: false,
    memberUserId: "member", memberContactId: "contact", memberProviderRouteKey: "a".repeat(64),
    raw: { entry: [{ changes: [{ value: { messages: [{ from: "33612345678", id: "wamid.retry", timestamp: "1700000000", text: { body: "hello" } }] } }] }] } }),
});

describe("channel message claim", () => {
  it("is released when the conversation cannot be opened, so the retry runs", async () => {
    const { spaceDO } = await makeDO();
    const target = spaceDO as unknown as { env: Record<string, unknown>; isWhatsAppMemberRouteCurrent: () => Promise<boolean> };
    target.isWhatsAppMemberRouteCurrent = async () => true;
    target.env["AGENTS_WORKER"] = target.env["NOTIFICATIONS_WORKER"] = { fetch: async () => new Response("{}") };

    const failed = await spaceDO.fetch(delivery()).then((r) => r.status, () => 500);
    expect(failed).toBe(500);
    conversation.fail = false;
    const retried = await (await spaceDO.fetch(delivery())).json() as { duplicate?: boolean; queued?: boolean };
    expect(retried.duplicate).toBeUndefined();
    expect(retried.queued).toBe(true);
    const again = await (await spaceDO.fetch(delivery())).json() as { duplicate?: boolean };
    expect(again.duplicate).toBe(true);
  });
});
