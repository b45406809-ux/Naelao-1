import { describe, expect, it, vi } from "vitest";
import { buildAuthHeaders, type Env, type McpServer } from "./index.js";

// Spec D11.8.8: a project-bound credential must resolve through mcp-hub. The signed token has to
// carry the project id, and the signature has to cover it, in the same layout the credentials
// worker verifies (tenant:space:agent:project:actor:run:task:trace:span:timestamp).
const server = {
  id: "srv-1", tenant_id: "tenant-a", space_id: "space-a", name: "whop", url: "https://whop.example",
  auth_type: "bearer", auth_secret_name: "WHOP_KEY", enabled: 1, connector_provider: "direct", provider_connection_id: null,
} as unknown as McpServer;

function envWithCredentials(captured: string[]): Env {
  const credentialsWorker = {
    fetch: vi.fn(async (request: Request) => {
      captured.push(request.headers.get("x-naelao-credential-token") ?? "");
      return new Response(JSON.stringify({ value: "plain-secret" }), { status: 200, headers: { "content-type": "application/json" } });
    }),
  };
  return {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "platform-secret",
    PLATFORM_DB: {} as D1Database,
    CREDENTIALS_WORKER: credentialsWorker as unknown as Env["CREDENTIALS_WORKER"],
  } as unknown as Env;
}

async function hmacHex(secret: string, input: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("project-bound credential resolution through mcp-hub (D11.8.8)", () => {
  it("carries the project id in the signed token for a project-scoped call", async () => {
    const captured: string[] = [];
    await buildAuthHeaders(server, envWithCredentials(captured), "agent-7", "user-1", undefined, "project-1");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toContain(",pid=project-1,");
  });

  it("signs the project id so it cannot be swapped after issue", async () => {
    const captured: string[] = [];
    await buildAuthHeaders(server, envWithCredentials(captured), "agent-7", "user-1", undefined, "project-1");
    const parts = Object.fromEntries(captured[0]!.split(",").map((s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)]));
    const signingInput = `tenant-a:space-a:agent-7:project-1:user-1:${parts.rid}::${parts.tr}:${parts.sp}:${parts.t}`;
    expect(parts.v4).toBe(await hmacHex("platform-secret", signingInput));
  });

  it("omits pid for a space-level call, exactly as before", async () => {
    const captured: string[] = [];
    await buildAuthHeaders(server, envWithCredentials(captured), "agent-7", "user-1");
    expect(captured[0]).not.toContain("pid=");
  });
});
