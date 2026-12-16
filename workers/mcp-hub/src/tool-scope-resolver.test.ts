import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker, { type Env } from "./index.js";

// Spec D11.8.7: a direct server-id tool call is gated by the same scope check as an alias call.
// The upstream fetch is stubbed; no network is used.

function envWith(aliases: Array<{ id: string; scope: string; user_id: string | null; project_id: string | null; granted: string[] }>) {
  const audits: unknown[][] = [];
  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: (...values: unknown[]) => ({
        first: async () => {
          if (/FROM spaces WHERE id/.test(sql)) return { config_json: "{}" };
          if (/FROM mcp_servers WHERE id/.test(sql)) {
            return { id: "srv-1", name: "mail", url: "https://mail.example.test/mcp", auth_type: "none", enabled: 1, connector_provider: "direct", tenant_id: "tenant-a", space_id: "space-a" };
          }
          if (/SELECT 1 AS present FROM connector_aliases/.test(sql)) return aliases.length ? { present: 1 } : null;
          if (/FROM connector_aliases WHERE id=\?/.test(sql)) {
            const found = aliases.find((a) => a.id === values[0]);
            return found ? { id: found.id, scope: found.scope, user_id: found.user_id, project_id: found.project_id, granted_scopes_json: JSON.stringify(found.granted) } : null;
          }
          if (/FROM connector_aliases/.test(sql) && /ORDER BY/.test(sql)) {
            const userId = values[3];
            const visible = aliases.find((a) => a.scope === "space" || (a.scope === "user" && a.user_id === userId));
            return visible ? { id: visible.id, scope: visible.scope, user_id: visible.user_id, project_id: visible.project_id, granted_scopes_json: JSON.stringify(visible.granted) } : null;
          }
          return null;
        },
        all: async () => ({ results: [] }),
        run: async () => {
          if (/INSERT INTO connector_alias_audit/.test(sql)) audits.push(values);
          return { success: true, meta: { changes: 1 } };
        },
      }),
    })),
  } as unknown as D1Database;
  return { env: { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", PLATFORM_DB: db } as unknown as Env, audits };
}

async function callServer(env: Env, tool: string, extra: Record<string, string> = {}) {
  return worker.fetch!(new Request("https://mcp/v1/spaces/space-a/mcp-servers/srv-1/tools/call", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-user-id": "user-1",
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
      ...extra,
    },
    body: JSON.stringify({ tool_name: tool, input: {} }),
  }), env, {} as ExecutionContext);
}

describe("single tool scope resolver (D11.8.7)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses a write tool on a server-id call when the visible alias only grants read", async () => {
    const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const { env, audits } = envWith([{ id: "alias-1", scope: "space", user_id: null, project_id: null, granted: ["email.read"] }]);
    const response = await callServer(env, "send_email");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "scope_upgrade_required", missing_scopes: ["email.send"] });
    expect(audits.length).toBe(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("denies a server-id call when the server has aliases but none is visible to the caller", async () => {
    const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const { env } = envWith([{ id: "alias-2", scope: "user", user_id: "someone-else", project_id: null, granted: ["email.read", "email.send"] }]);
    const response = await callServer(env, "read_inbox");
    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("lets a server-id call with a sufficient visible alias pass the gate", async () => {
    const upstream = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const { env } = envWith([{ id: "alias-3", scope: "space", user_id: null, project_id: null, granted: ["email.read", "email.send"] }]);
    const response = await callServer(env, "send_email");
    expect(response.status).not.toBe(409);
    expect(response.status).not.toBe(403);
  });
});
