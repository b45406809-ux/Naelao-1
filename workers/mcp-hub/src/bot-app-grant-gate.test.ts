import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker, { type Env } from "./index.js";
import { checkBotAppGrant, readActionKind } from "./bot-app-grant-gate.js";

type Grant = { tenant_id: string; space_id: string; app_key: string; owner_user_id: string; project_id: string; level: string };

function fakeDb(grants: Grant[], opts: { failGrants?: boolean } = {}) {
  return {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async first() {
              if (sql.includes("FROM spaces")) return { config_json: "{}" };
              if (sql.includes("FROM mcp_servers")) return v[0] === "srv-1" && v[1] === "space-a" && v[2] === "tenant-a"
                ? { id: "srv-1", space_id: "space-a", tenant_id: "tenant-a", name: "notion", url: "", auth_type: "none", auth_secret_name: null, enabled: 1, connector_provider: "composio", provider_connection_id: "conn-1" }
                : null;
              return null;
            },
            async all() {
              if (sql.includes("FROM bot_app_grants")) {
                if (opts.failGrants) throw new Error("D1 unavailable");
                const [tenant, space, app, project, user] = v as string[];
                return { results: grants.filter((g) => g.tenant_id === tenant && g.space_id === space && g.app_key === app
                  && g.project_id === project && (g.owner_user_id === "" || g.owner_user_id === user)) };
              }
              return { results: [] };
            },
            async run() { return { meta: { changes: 0 } }; },
          };
        },
      };
    },
  } as unknown as D1Database;
}

const grant = (project: string, level: string, owner = "", tenant = "tenant-a"): Grant =>
  ({ tenant_id: tenant, space_id: "space-a", app_key: "notion", owner_user_id: owner, project_id: project, level });

async function call(db: D1Database, headers: Record<string, string>, path = "tools/call") {
  // D11.M3.3: a platform-key call is refused unless its usage is recorded, so the billing sink is healthy here.
  const billingSink = { fetch: async () => Response.json({ recorded: true }, { status: 201 }) } as unknown as Fetcher;
  const env: Env = { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", COMPOSIO_API_KEY: "platform-key", PLATFORM_DB: db, BILLING_WORKER: billingSink } as Env;
  return worker.fetch!(new Request(`https://mcp/v1/spaces/space-a/mcp-servers/srv-1/${path}`, {
    method: path === "tools" ? "GET" : "POST",
    headers: {
      "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-1",
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"), ...headers,
    },
    ...(path === "tools" ? {} : { body: JSON.stringify({ tool_name: "NOTION_CREATE_PAGE", input: {} }) }),
  }), env, { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext);
}

describe("bot app grant enforcement in the MCP hub", () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = () => {
    const outbound = vi.fn(async () => Response.json({ data: { ok: true }, successful: true }));
    vi.stubGlobal("fetch", outbound);
    return outbound;
  };

  it("runs exactly as before when the bot has no row", async () => {
    const outbound = provider();
    const res = await call(fakeDb([grant("other-bot", "no_access")]), { "x-naelao-project-id": "bot-a" });
    expect(res.status).toBe(200);
    // The account lookup and then the call itself, which is sent once.
    expect(outbound.mock.calls.filter((c) => String((c as unknown[])[0]).includes("/tools/execute/"))).toHaveLength(1);
  });

  it("refuses every call and tool listing for a no_access bot before reaching the provider", async () => {
    const outbound = provider();
    const db = fakeDb([grant("bot-a", "no_access")]);
    const res = await call(db, { "x-naelao-project-id": "bot-a", "x-naelao-connector-action-kind": "read" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error_code: "app_grant_no_access" });
    expect((await call(db, { "x-naelao-project-id": "bot-a" }, "tools")).status).toBe(403);
    expect(outbound).not.toHaveBeenCalled();
  });

  it("lets a read bot read and blocks writes (an unstated kind counts as a write)", async () => {
    const outbound = provider();
    const db = fakeDb([grant("bot-a", "read")]);
    const write = await call(db, { "x-naelao-project-id": "bot-a" });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ error_code: "app_grant_read_only" });
    expect(outbound).not.toHaveBeenCalled();
    expect((await call(db, { "x-naelao-project-id": "bot-a", "x-naelao-connector-action-kind": "read" })).status).toBe(200);
  });

  it("requires the approval flow's confirmation for an asks_first bot", async () => {
    const outbound = provider();
    const db = fakeDb([grant("bot-a", "asks_first")]);
    const unapproved = await call(db, { "x-naelao-project-id": "bot-a", "x-naelao-connector-action-kind": "read" });
    expect(unapproved.status).toBe(409);
    expect(await unapproved.json()).toMatchObject({ error_code: "app_grant_approval_required" });
    expect(outbound).not.toHaveBeenCalled();
    expect((await call(db, { "x-naelao-project-id": "bot-a", "x-naelao-app-grant-approved": "1" })).status).toBe(200);
  });

  it("ignores another tenant's and another member's rows", async () => {
    provider();
    const db = fakeDb([grant("bot-a", "no_access", "", "tenant-b"), grant("bot-a", "no_access", "user-2")]);
    expect((await call(db, { "x-naelao-project-id": "bot-a" })).status).toBe(200);
    const own = fakeDb([grant("bot-a", "no_access", "user-1")]);
    expect((await call(own, { "x-naelao-project-id": "bot-a" })).status).toBe(403);
  });

  it("fails closed for a bot action when grants cannot be read, but not for non-bot requests", async () => {
    const db = fakeDb([], { failGrants: true });
    const base = { tenantId: "tenant-a", spaceId: "space-a", appKey: "notion", userId: "", operation: "call" as const, kind: "read" as const, approved: false };
    expect(await checkBotAppGrant(db, { ...base, projectId: "bot-a" })).toMatchObject({ ok: false, status: 503 });
    expect(await checkBotAppGrant(db, { ...base, projectId: "" })).toEqual({ ok: true });
    expect(readActionKind("READ")).toBe("read");
    expect(readActionKind("anything")).toBe("write");
    expect(readActionKind(undefined)).toBe("write");
  });
});
