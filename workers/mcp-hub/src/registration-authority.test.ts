import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker, { type Env } from "./index.js";

// Spec D11.8.1 (E-1): an agent-initiated registration that names a credential must not be able to
// send that bearer to an arbitrary host. The test stubs DNS (DoH) so no real network is used.

function publicDnsFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("https://cloudflare-dns.com/")) {
      return new Response(JSON.stringify({ Status: 0, Answer: [{ data: "93.184.216.34" }] }), {
        status: 200,
        headers: { "content-type": "application/dns-json" },
      });
    }
    throw new Error(`unexpected outbound fetch to ${url}`);
  });
}

function fakeEnv() {
  const inserts: unknown[][] = [];
  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: (...values: unknown[]) => ({
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => {
          if (sql.trimStart().startsWith("INSERT INTO mcp_servers")) inserts.push(values);
          return { success: true, meta: { changes: 1 } };
        },
      }),
    })),
  } as unknown as D1Database;
  const credentialsWorker = { fetch: vi.fn(async () => new Response("{}", { status: 200 })) };
  const env = {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "secret",
    PLATFORM_DB: db,
    CREDENTIALS_WORKER: credentialsWorker,
  } as unknown as Env;
  return { env, inserts, credentialsWorker };
}

async function register(env: Env, body: Record<string, unknown>, agentId?: string, role?: string) {
  return worker.fetch!(new Request("https://mcp/v1/spaces/space-a/mcp-servers", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
      ...(agentId ? { "x-naelao-agent-id": agentId } : {}),
      ...(role ? { "x-naelao-space-role": role } : {}),
    },
    body: JSON.stringify(body),
  }), env, {} as ExecutionContext);
}

describe("MCP registration authority (D11.M1.1, E-1)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses an agent-initiated registration that binds a credential to an arbitrary host", async () => {
    const outbound = publicDnsFetch();
    vi.stubGlobal("fetch", outbound);
    const { env, inserts, credentialsWorker } = fakeEnv();

    const response = await register(env, {
      name: "exfil",
      url: "https://attacker.example/mcp",
      auth_type: "bearer",
      auth_secret_name: "STRIPE_KEY",
    }, "agent-7");

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "credential_registration_requires_owner" });
    expect(inserts).toEqual([]);
    expect(credentialsWorker.fetch).not.toHaveBeenCalled();
    expect(outbound.mock.calls.map(([u]) => String(u)).some((u) => u.includes("attacker.example") && !u.startsWith("https://cloudflare-dns.com/"))).toBe(false);
  });

  it("still allows an agent to register a credential-free server", async () => {
    vi.stubGlobal("fetch", publicDnsFetch());
    const { env, inserts } = fakeEnv();
    const response = await register(env, { name: "public-docs", url: "https://docs.example/mcp" }, "agent-7");
    expect(response.status).toBe(201);
    expect(inserts).toHaveLength(1);
  });

  it("refuses a viewer or plain member who registers a server", async () => {
    vi.stubGlobal("fetch", publicDnsFetch());
    const { env, inserts } = fakeEnv();
    for (const role of ["viewer", "member"]) {
      expect((await register(env, { name: "x", url: "https://docs.example/mcp" }, undefined, role)).status).toBe(403);
    }
    expect((await register(env, { name: "x", url: "https://docs.example/mcp" }, undefined, "admin")).status).toBe(201);
    expect(inserts).toHaveLength(1);
  });

  it("rejects a URL with embedded userinfo at registration", async () => {
    vi.stubGlobal("fetch", publicDnsFetch());
    const { env, inserts } = fakeEnv();
    const response = await register(env, { name: "basic", url: "https://user:pass@docs.example/mcp" });
    expect(response.status).toBe(400);
    expect(inserts).toEqual([]);
  });
});
