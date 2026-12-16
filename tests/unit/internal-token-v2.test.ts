import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mintInternalToken, requireInternalHmac } from "../../packages/http/src/middleware.js";
import { mintInternalTokenV2, verifyInternalTokenV2 } from "../../packages/http/src/internal-token-v2.js";

// D14-07 internal token v2 (binds user, role, method, path, body and nonce; v1 still accepted for one deploy).
// Spec: docs/specs/naelao-master-spec.md line 5699 (D14-07) and the D14.1 "Internal auth" row.
// Evidence level: unit (in-process Hono app, no workers).
const SECRET = "platform-secret-test-value-0123456789";
const BASE = {
  tenantId: "tenant-a",
  userId: "user-1",
  role: "member",
  method: "POST",
  path: "/internal/spaces/s1/x?y=1",
  body: '{"a":1}',
};

function app() {
  const a = new Hono();
  a.use("*", requireInternalHmac(() => SECRET));
  a.all("*", (c) => c.text("ok"));
  a.onError((err, c) => c.text("denied", (err as { status?: number }).status === 403 ? 403 : 500));
  return a;
}

async function call(token: string, overrides: Partial<{ user: string; role: string; tenant: string; method: string; path: string; body: string }> = {}) {
  const method = overrides.method ?? BASE.method;
  const path = overrides.path ?? BASE.path;
  const body = overrides.body ?? BASE.body;
  return app().request(`http://internal${path}`, {
    method,
    body: method === "GET" ? undefined : body,
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": overrides.tenant ?? BASE.tenantId,
      "x-naelao-user-id": overrides.user ?? BASE.userId,
      "x-naelao-role": overrides.role ?? BASE.role,
      "x-naelao-internal-token": token,
    },
  });
}

describe("D14-07 internal token v2", () => {
  it("accepts a v2 token for the exact request it was minted for", async () => {
    const token = await mintInternalTokenV2(SECRET, BASE);
    expect((await call(token)).status).toBe(200);
  });

  it("rejects a replay with a changed user, role, tenant, method, path or body", async () => {
    const token = await mintInternalTokenV2(SECRET, BASE);
    expect((await call(token, { user: "user-2" })).status).toBe(403);
    expect((await call(token, { role: "owner" })).status).toBe(403);
    expect((await call(token, { tenant: "tenant-b" })).status).toBe(403);
    expect((await call(token, { method: "DELETE" })).status).toBe(403);
    expect((await call(token, { path: "/internal/spaces/s2/x?y=1" })).status).toBe(403);
    expect((await call(token, { body: '{"a":2}' })).status).toBe(403);
  });

  it("rejects a token whose nonce or signature was altered", async () => {
    const token = await mintInternalTokenV2(SECRET, BASE);
    const tampered = token.replace(/n=[0-9a-f]+/, (m) => m.slice(0, -1) + (m.endsWith("0") ? "1" : "0"));
    expect((await call(tampered)).status).toBe(403);
    expect(await verifyInternalTokenV2(token, { ...BASE, body: "" }, SECRET)).toBe(false);
  });

  it("rejects a token older than 60 seconds", async () => {
    const now = Date.now();
    const token = await mintInternalTokenV2(SECRET, BASE, now - 61_000);
    expect(await verifyInternalTokenV2(token, BASE, SECRET, now)).toBe(false);
  });

  it("a v2 token minted with another secret is rejected", async () => {
    const token = await mintInternalTokenV2("another-secret-value-0123456789abc", BASE);
    expect((await call(token)).status).toBe(403);
  });

  it("still accepts a v1 token for the same tenant during the dual-accept deploy", async () => {
    const token = await mintInternalToken(SECRET, BASE.tenantId);
    expect((await call(token)).status).toBe(200);
  });
});
