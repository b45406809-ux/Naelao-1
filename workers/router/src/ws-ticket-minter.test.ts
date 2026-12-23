import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import { verifyWsTicket } from "../../ws-gateway/src/ws-ticket";
import { app, type Env } from "./index";

// D14-01b: the router mints the WebSocket ticket that the ws-gateway verifies on upgrade.
// Tests use a D1 mock keyed on SQL text: tenant status, then the Space membership lookup.

const SECRET = "ws-ticket-minter-test-secret";

function makeEnv(options: { member: boolean }) {
  const spacesFetch = vi.fn(async () => new Response("unexpected", { status: 500 }));
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              if (sql.includes("SELECT status FROM orgs")) return { status: "active", reseller_status: "active" };
              if (sql.includes("space_members")) {
                if (!options.member) return null;
                expect(args).toContain("user-1");
                return { role: "member" };
              }
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const env = {
    ENVIRONMENT: "test",
    JWT_SECRET: SECRET,
    PLATFORM_SECRET: SECRET,
    PLATFORM_DB: db,
    SPACES_WORKER: { fetch: spacesFetch },
  } as unknown as Env;
  return { env, spacesFetch };
}

async function bearer(sub = "user-1", tid = "tenant-1") {
  return signJwt({ sub, tid, email: "member@example.test", role: "owner", scopes: [] }, SECRET);
}

const MINT_PATH = "/v1/spaces/space-1/ws-ticket";

describe("D14-01b router ws-ticket minter", () => {
  it("(a) refuses an unauthenticated mint request with 401", async () => {
    const { env, spacesFetch } = makeEnv({ member: true });
    const response = await app.request(MINT_PATH, { method: "POST" }, env);
    expect(response.status).toBe(401);
    expect(spacesFetch).not.toHaveBeenCalled();
  });

  it("(b) refuses an authenticated non-member with 403 and issues no ticket", async () => {
    const { env } = makeEnv({ member: false });
    const response = await app.request(MINT_PATH, {
      method: "POST",
      headers: { authorization: `Bearer ${await bearer()}` },
    }, env);
    expect(response.status).toBe(403);
    const body = await response.json() as { ticket?: string };
    expect(body.ticket).toBeUndefined();
  });

  it("(c) issues a ticket to a member that verifies for that tenant, Space and user", async () => {
    const { env, spacesFetch } = makeEnv({ member: true });
    const response = await app.request(MINT_PATH, {
      method: "POST",
      headers: { authorization: `Bearer ${await bearer()}` },
    }, env);
    expect(response.status).toBe(200);
    const body = await response.json() as { ticket: string; expires_at: number };
    expect(typeof body.ticket).toBe("string");
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyWsTicket(SECRET, body.ticket, { tenantId: "tenant-1", spaceId: "space-1", userId: "user-1" }, now)).toBe(true);
    expect(body.expires_at).toBeGreaterThan(now);
    expect(body.expires_at).toBeLessThanOrEqual(now + 300);
    expect(spacesFetch).not.toHaveBeenCalled();
  });

  it("(d) rejects the minted ticket for another Space, another user, and after expiry", async () => {
    const { env } = makeEnv({ member: true });
    const response = await app.request(MINT_PATH, {
      method: "POST",
      headers: { authorization: `Bearer ${await bearer()}` },
    }, env);
    const body = await response.json() as { ticket: string; expires_at: number };
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyWsTicket(SECRET, body.ticket, { tenantId: "tenant-1", spaceId: "space-2", userId: "user-1" }, now)).toBe(false);
    expect(await verifyWsTicket(SECRET, body.ticket, { tenantId: "tenant-1", spaceId: "space-1", userId: "user-2" }, now)).toBe(false);
    expect(await verifyWsTicket(SECRET, body.ticket, { tenantId: "tenant-2", spaceId: "space-1", userId: "user-1" }, now)).toBe(false);
    expect(await verifyWsTicket(SECRET, body.ticket, { tenantId: "tenant-1", spaceId: "space-1", userId: "user-1" }, body.expires_at + 1)).toBe(false);
  });
});

describe("D04.W10 public live channel", () => {
  it("forwards only an upgrade, marked receive-only, without caller-supplied naelao headers", async () => {
    const gateway = vi.fn(async (_request: Request) => new Response("forwarded"));
    const { env } = makeEnv({ member: true });
    const withGateway = { ...env, WS_GATEWAY: { fetch: gateway } } as unknown as Env;
    expect((await app.request("/v1/realtime?spaceId=space-1", {}, withGateway)).status).toBe(426);
    await app.request("/v1/realtime?spaceId=space-1&ticket=abc", {
      headers: { upgrade: "websocket", "x-naelao-tenant-id": "forged", "x-naelao-ws-receive-only": "0" },
    }, withGateway);
    const forwarded = gateway.mock.calls[0]![0];
    expect(new URL(forwarded.url).pathname).toBe("/ws");
    expect(new URL(forwarded.url).searchParams.get("ticket")).toBe("abc");
    expect(forwarded.headers.get("x-naelao-tenant-id")).toBeNull();
    expect(forwarded.headers.get("x-naelao-ws-receive-only")).toBe("1");
  });
});
