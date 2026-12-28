import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import type { AgentsEnv } from "../index.js";

// D12.8.1 (E-3): a channel webhook whose forward to the Agent DO throws must not be acknowledged
// with 200. A 200 tells the provider the message was handled, so it never retries and the customer
// message is lost silently. The provider must receive a retryable status (5xx).

const SECRET = "test-platform-secret";
const SPACE_ID = "space-1";
const TENANT_ID = "tenant-1";

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeEnv(): AgentsEnv {
  const stmtFor = (sql: string) => {
    const stmt = {
      bind() { return stmt; },
      async first() {
        if (sql.includes("FROM channel_links")) return { enabled: 1, project_id: null, extension_instance_id: null, extension_script_sha256: null, member_routing_mode: "shared" };
        return { id: SPACE_ID, tenant_id: TENANT_ID, status: "active", project_id: null };
      },
      async all() { return { results: [] }; },
      async run() { return { meta: { changes: 1 } }; },
    };
    return stmt;
  };
  // The Agent DO is unavailable: every forward throws.
  const agentDoStub = {
    async fetch(): Promise<Response> {
      throw new Error("agent-do unavailable");
    },
  };
  return {
    PLATFORM_SECRET: SECRET,
    PLATFORM_DB: { prepare: (sql: string) => stmtFor(sql) } as unknown as D1Database,
    NAELAO_AGENT_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => agentDoStub },
    CREDENTIALS_WORKER: {
      fetch: async () => Response.json({ value: "whatsapp-app-secret" }),
    },
  } as unknown as AgentsEnv;
}

describe("E-3 channel ingress must not acknowledge a message whose forward failed", () => {
  it("returns a retryable status (not 200) when the forward to the Agent DO throws", async () => {
    const secret = "whatsapp-app-secret";
    const rawBody = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{ from: "165", id: "wamid.e3", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "hello" } }] } }] }],
    });
    const signature = `sha256=${await hmacSha256Hex(secret, rawBody)}`;

    const res = await app.fetch(
      new Request(`https://agents.naelao.com/channels/whatsapp/inbound/${SPACE_ID}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": signature },
        body: rawBody,
      }),
      makeEnv()
    );

    expect(res.status).not.toBe(200);
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe("D12.M1.2 with the ingress queue on", () => {
  it("acknowledges a verified message once it is queued, even though the Agent DO is down", async () => {
    const rawBody = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "165", id: "wamid.q1", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "hello" } }] } }] }] });
    const sent: unknown[] = [];
    const env = Object.assign(makeEnv(), {
      CHANNEL_INGRESS_QUEUE_ENABLED: "true",
      SCRIPTS_R2: { put: async () => {} },
      CHANNEL_SESSIONS: { send: async (message: unknown) => { sent.push(message); } },
    });
    const post = async (signature: string) => app.fetch(new Request(`https://agents.naelao.com/channels/whatsapp/inbound/${SPACE_ID}`, {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body: rawBody,
    }), env);
    expect((await post("sha256=bad")).status).toBe(401);
    expect(sent).toEqual([]);
    const res = await post(`sha256=${await hmacSha256Hex("whatsapp-app-secret", rawBody)}`);
    expect(res.status).toBe(200);
    expect(sent).toMatchObject([{ type: "channel_ingress", channel: "whatsapp", spaceId: SPACE_ID }]);
  });
});
