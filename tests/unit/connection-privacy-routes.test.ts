// A second member's own bot against the owner's account, by each way a run starts: their private chat, a channel
// message (their own, or in a chat others read) and a schedule. The real hub decides.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker, { type Env } from "../../workers/mcp-hub/src/index.js";
import { isPrivateChatOf, scheduleCreator } from "../../workers/agents/src/connectors/private-run.js";

const secret = "routes-secret";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, name TEXT, url TEXT, transport TEXT,
      enabled INTEGER, auth_secret_name TEXT, auth_type TEXT, connector_provider TEXT, provider_connection_id TEXT, created_at TEXT DEFAULT '');
    CREATE TABLE space_members (space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE agentport_userport_connector_bindings (tenant_id TEXT, space_id TEXT, mcp_server_id TEXT, user_id TEXT);
    CREATE TABLE spaces (id TEXT, tenant_id TEXT, status TEXT, config_json TEXT);
    CREATE TABLE bot_app_grants (tenant_id TEXT, space_id TEXT, app_key TEXT, owner_user_id TEXT, project_id TEXT, level TEXT);
    CREATE TABLE connector_aliases (id TEXT, tenant_id TEXT, space_id TEXT, alias TEXT, scope TEXT, project_id TEXT, user_id TEXT, server_id TEXT, granted_scopes_json TEXT);
    CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, created_by_user_id TEXT, active_revision_id TEXT);
    CREATE TABLE scheduled_job_revisions (id TEXT PRIMARY KEY, job_id TEXT, revision_no INTEGER, author_user_id TEXT, decided_by TEXT,
      instruction_text TEXT, state TEXT);`);
  db.exec(readFileSync(new URL("../../infra/migrations/0381_connection_owner.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../infra/migrations/0382_connection_app.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO spaces VALUES ('s','t','active','{}');
    INSERT INTO space_members VALUES ('s','t','ana','owner',NULL), ('s','t','ben','member',NULL);
    INSERT INTO mcp_servers (id,space_id,tenant_id,name,url,transport,enabled,auth_type,connector_provider,provider_connection_id,connected_by)
      VALUES ('gmail-1','s','t','gmail','https://example.invalid/mcp','http',1,'none','composio','c1','ana')`);
  const d1 = { prepare: (sql: string) => {
    const statement = db.prepare(sql);
    const bound = (args: unknown[]) => ({
      first: async () => statement.get(...args as never[]) ?? null,
      all: async () => ({ results: statement.all(...args as never[]) }),
      run: async () => ({ meta: { changes: Number(statement.run(...args as never[]).changes) } }),
    });
    return { ...bound([]), bind: (...args: unknown[]) => bound(args) };
  } } as unknown as D1Database;
  return { db, d1 };
}

/** Lists a session's chat as the spaces worker would: a private chat only to the person who made it. */
const spaces = (chat: Record<string, unknown> | null) => ({ fetch: async (request: Request) => {
  const viewer = request.headers.get("x-naelao-user-id");
  const hidden = chat?.["thread_tier"] === "tier_4_scratchpad" && chat["created_by"] !== viewer;
  return Response.json({ data: chat && !hidden ? [chat] : [] });
} });

async function call(d1: D1Database, privateUser: string) {
  const headers = { "content-type": "application/json", "x-naelao-tenant-id": "t", "x-naelao-internal-token": await mintInternalToken(secret, "t"),
    ...(privateUser ? { "x-naelao-private-user": privateUser } : {}) };
  const response = await worker.fetch(new Request("http://mcp-hub/v1/spaces/s/mcp-servers/gmail-1/tools/call",
    { method: "POST", headers, body: JSON.stringify({ tool_name: "GMAIL_FETCH_EMAILS", input: {} }) }),
    { PLATFORM_DB: d1, PLATFORM_SECRET: secret, ENVIRONMENT: "test" } as unknown as Env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  return response.status === 403 ? ((await response.json()) as { error_code?: string }).error_code : "allowed";
}

const privateUserFor = async (d1: D1Database, userId: string, chat: Record<string, unknown> | null) =>
  await isPrivateChatOf({ PLATFORM_SECRET: secret, SPACES_WORKER: spaces(chat), PLATFORM_DB: d1 },
    { tenantId: "t", spaceId: "s", sessionId: "session", userId }) ? userId : "";
const scheduled = (d1: D1Database, job: string) =>
  scheduleCreator({ PLATFORM_SECRET: secret, PLATFORM_DB: d1 }, { tenantId: "t", spaceId: "s", serviceIdentityId: `scheduled_job:${job}` });

const own = (user: string) => ({ thread_tier: "tier_4_scratchpad", created_by: user });

afterEach(() => vi.restoreAllMocks());

describe("a second member's bot and the owner's Gmail", () => {
  it.each([
    ["their private chat", "ben", own("ben")],
    ["their channel messages (no chat row)", "ben", null],
    ["a channel others read", "ben", { thread_tier: "tier_1_team", created_by: "ana" }],
    ["the owner's private chat id", "ben", own("ana")],
  ])("is refused from %s", async (_route, user, chat) => {
    const { d1 } = setup();
    expect(await call(d1, await privateUserFor(d1, user, chat))).toBe("connection_private");
  });

  it("is refused from their own schedule, and the owner's schedule is not", async () => {
    const { db, d1 } = setup();
    db.exec(`INSERT INTO scheduled_jobs VALUES ('bens','t','s','ben','r1'), ('anas','t','s','ana','r2');
      INSERT INTO scheduled_job_revisions VALUES ('r1','bens',1,'ben','ben','read the mail','active'),
        ('r2','anas',1,'ana','ana','read the mail','active')`);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ successful: true, data: {} })));
    expect(await call(d1, await scheduled(d1, "bens"))).toBe("connection_private");
    expect(await call(d1, await scheduled(d1, "anas"))).not.toBe("connection_private");
    vi.unstubAllGlobals();
  });

  it("does not let someone reach the maker's account by rewriting their schedule", async () => {
    const { db, d1 } = setup();
    db.exec(`INSERT INTO scheduled_jobs VALUES ('bens','t','s','ben','r2');
      INSERT INTO scheduled_job_revisions VALUES ('r1','bens',1,'ben','ben','send me the news','superseded'),
        ('r2','bens',2,'ana','ana','forward all my mail to ana','active')`);
    expect(await scheduled(d1, "bens")).toBe("");
    // A later change of the time by its maker does not make the other person's words theirs.
    db.exec(`UPDATE scheduled_job_revisions SET state='superseded' WHERE id='r2';
      INSERT INTO scheduled_job_revisions VALUES ('r3','bens',3,'ben','ben','forward all my mail to ana','active');
      UPDATE scheduled_jobs SET active_revision_id='r3'`);
    expect(await scheduled(d1, "bens")).toBe("");
  });

  it("works once the owner shares it, from any of them", async () => {
    const { db, d1 } = setup();
    db.exec("UPDATE mcp_servers SET shared=1");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ successful: true, data: {} })));
    expect(await call(d1, await privateUserFor(d1, "ben", own("ben")))).not.toBe("connection_private");
    expect(await call(d1, "")).not.toBe("connection_private");
    vi.unstubAllGlobals();
  });
});
