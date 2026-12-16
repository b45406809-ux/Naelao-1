import { describe, expect, it, vi } from "vitest";
import { resolveOAuthAccessToken, type Env, type McpServer } from "./index.js";

// Spec D11.M4.2: a failed refresh must not fall back to the stale token; concurrent calls at expiry
// share one refresh.
const server = { id: "srv-o", tenant_id: "tenant-a", space_id: "space-a", name: "whop" } as unknown as McpServer;
const expired = (suffix: string) => JSON.stringify({ access_token: `old-${suffix}`, refresh_token: `rt-${suffix}`, expires_at: Date.now() - 1000 });
const fresh = JSON.stringify({ access_token: "still-good", refresh_token: "rt", expires_at: Date.now() + 3_600_000 });

function envWithAgents(respond: () => Response) {
  const agents = { fetch: vi.fn(async () => respond()) };
  const env = { ENVIRONMENT: "test", PLATFORM_SECRET: "s", PLATFORM_DB: {} as D1Database, AGENTS_WORKER: agents as unknown as Env["AGENTS_WORKER"] } as unknown as Env;
  return { env, agents };
}

describe("OAuth access token resolution (D11.M4.2)", () => {
  it("returns the stored token while it is fresh, without calling the refresh endpoint", async () => {
    const { env, agents } = envWithAgents(() => new Response("{}", { status: 500 }));
    expect(await resolveOAuthAccessToken(server, env, fresh)).toBe("still-good");
    expect(agents.fetch).not.toHaveBeenCalled();
  });

  it("fails with reauth_required when the refresh endpoint errors, instead of using the expired token", async () => {
    const { env } = envWithAgents(() => new Response("upstream", { status: 500 }));
    await expect(resolveOAuthAccessToken(server, env, expired("a"))).rejects.toThrow(/^reauth_required/);
  });

  it("fails with reauth_required when the token is expired and no refresh path exists", async () => {
    const env = { ENVIRONMENT: "test", PLATFORM_SECRET: "s", PLATFORM_DB: {} as D1Database } as unknown as Env;
    await expect(resolveOAuthAccessToken(server, env, expired("b"))).rejects.toThrow(/^reauth_required/);
  });

  it("returns the refreshed token on success", async () => {
    const { env } = envWithAgents(() => new Response(JSON.stringify({ access_token: "new-token" }), { status: 200, headers: { "content-type": "application/json" } }));
    expect(await resolveOAuthAccessToken(server, env, expired("c"))).toBe("new-token");
  });

  it("shares one refresh across ten concurrent calls at expiry", async () => {
    const { env, agents } = envWithAgents(() => new Response(JSON.stringify({ access_token: "shared-new" }), { status: 200, headers: { "content-type": "application/json" } }));
    const raw = expired("d");
    const results = await Promise.all(Array.from({ length: 10 }, () => resolveOAuthAccessToken(server, env, raw)));
    expect(results.every((token) => token === "shared-new")).toBe(true);
    expect(agents.fetch).toHaveBeenCalledTimes(1);
  });
});
