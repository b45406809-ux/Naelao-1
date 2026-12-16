// D20.M3.2 (T0-14): the ws-gateway /broadcast endpoint is internal-only. Callers must present an
// x-naelao-internal-token v2 MAC bound to the tenant, method, path and exact body. A missing
// secret fails closed; a raw PLATFORM_SECRET header is no longer accepted.
import { describe, expect, it, vi } from "vitest";
import { WsHubDO } from "../../workers/ws-gateway/src/index";
import { mintInternalTokenV2 } from "../../packages/http/src/internal-token-v2";

const SECRET = "synthetic-platform-secret";
const TENANT = "tenant-a";
const BODY = JSON.stringify({ spaceId: "space-a", event: "project.updated", data: { projectId: "p1" } });

function makeHub(secret: string): WsHubDO {
  return new WsHubDO(
    { storage: { sql: { exec: () => [] } }, getTags: () => [], getWebSockets: () => [] } as never,
    { ENVIRONMENT: "staging", PLATFORM_SECRET: secret, WS_HUB: {} as never, AGENTS_WORKER: {} as never },
  );
}

async function broadcast(hub: WsHubDO, headers: Record<string, string>, body = BODY): Promise<Response> {
  return hub.fetch(new Request("http://ws-gateway/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": TENANT, ...headers },
    body,
  }));
}

async function signedHeaders(overrides: { tenantId?: string; body?: string; nowMs?: number; secret?: string } = {}): Promise<Record<string, string>> {
  const token = await mintInternalTokenV2(overrides.secret ?? SECRET, {
    tenantId: overrides.tenantId ?? TENANT, userId: "", role: "", method: "POST", path: "/broadcast", body: overrides.body ?? BODY,
  }, overrides.nowMs ?? Date.now());
  return { "x-naelao-internal-token": token };
}

describe("D20.M3.2 ws-gateway /broadcast authorization", () => {
  it("accepts a MAC bound to this tenant, path and exact body", async () => {
    const hub = makeHub(SECRET);
    const response = await broadcast(hub, await signedHeaders());
    expect(response.status).toBe(200);
  });

  it("fails closed when the platform secret is missing, even with no header", async () => {
    const hub = makeHub("");
    const response = await broadcast(hub, {});
    expect(response.status).toBe(403);
  });

  it("refuses the raw PLATFORM_SECRET header (no bearer-style secret on the wire)", async () => {
    const hub = makeHub(SECRET);
    const response = await broadcast(hub, { "x-naelao-platform-secret": SECRET });
    expect(response.status).toBe(403);
  });

  it("refuses a MAC minted for another tenant", async () => {
    const hub = makeHub(SECRET);
    const response = await broadcast(hub, await signedHeaders({ tenantId: "tenant-victim" }));
    expect(response.status).toBe(403);
  });

  it("refuses a MAC whose body was altered after signing", async () => {
    const hub = makeHub(SECRET);
    const tampered = BODY.replace("p1", "p2");
    const response = await broadcast(hub, await signedHeaders(), tampered);
    expect(response.status).toBe(403);
  });

  it("refuses a MAC signed with a different secret", async () => {
    const hub = makeHub(SECRET);
    const response = await broadcast(hub, await signedHeaders({ secret: "other-secret" }));
    expect(response.status).toBe(403);
  });

  it("refuses a stale MAC outside the 60 s window", async () => {
    const hub = makeHub(SECRET);
    const response = await broadcast(hub, await signedHeaders({ nowMs: Date.now() - 120_000 }));
    expect(response.status).toBe(403);
  });

  it("does not deliver to sockets when unauthorized", async () => {
    const hub = makeHub(SECRET);
    const send = vi.fn();
    const ws = { send, close: vi.fn(), deserializeAttachment: () => ({ tenantId: TENANT, spaceId: "space-a" }) };
    (hub as unknown as { sessions: Map<unknown, unknown> }).sessions.set(ws, { tenantId: TENANT, spaceId: "space-a" });
    await broadcast(hub, {});
    expect(send).not.toHaveBeenCalled();
  });
});

describe("D20.M3.2 ws-gateway /broadcast body handling", () => {
  it("rejects a signed but non-JSON body with 400, not a 500", async () => {
    const hub = makeHub(SECRET);
    const body = "not-json{";
    const response = await broadcast(hub, await signedHeaders({ body }), body);
    expect(response.status).toBe(400);
  });
});
