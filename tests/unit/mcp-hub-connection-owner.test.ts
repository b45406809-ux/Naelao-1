// A person's signed-in account is theirs until they share it: two members, one connection, through the real routes.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker, { type Env } from "../../workers/mcp-hub/src/index.js";

function setup(people: Array<[string, string]>, owner: string | null) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE spaces (id TEXT, tenant_id TEXT, status TEXT, config_json TEXT);
    INSERT INTO spaces VALUES ('space-a','tenant-a','active','{}');
    CREATE TABLE space_members (space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE mcp_servers (id TEXT, space_id TEXT, tenant_id TEXT, name TEXT, url TEXT, auth_type TEXT, auth_secret_name TEXT, enabled INTEGER,
      connector_provider TEXT, provider_connection_id TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE connector_aliases (id TEXT, tenant_id TEXT, space_id TEXT, alias TEXT, scope TEXT, project_id TEXT, user_id TEXT, server_id TEXT, granted_scopes_json TEXT);
    CREATE TABLE bot_app_grants (tenant_id TEXT, space_id TEXT, app_key TEXT, owner_user_id TEXT, project_id TEXT, level TEXT)`);
  db.exec(readFileSync(new URL("../../infra/migrations/0381_connection_owner.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../infra/migrations/0382_connection_app.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO mcp_servers VALUES ('srv','space-a','tenant-a','gmail','','none',NULL,1,'composio','conn','', '', ?, 0, NULL, NULL)").run(owner);
  for (const [id, role] of people) db.prepare("INSERT INTO space_members VALUES ('space-a','tenant-a',?,?,NULL)").run(id, role);
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values as string[]) ?? null,
    // Tables these routes also read, unused here, answer empty.
    all: async () => { try { return { results: db.prepare(sql).all(...values as string[]) }; } catch (error) { if (/no such table: agentport/.test(String(error))) return { results: [] }; throw error; } },
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values as string[]).changes) } }),
  });
  return { db, d1: { prepare: (sql: string) => statement(sql) } as unknown as D1Database };
}

async function ask(d1: D1Database, path: string, headers: Record<string, string>) {
  const env = { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", COMPOSIO_API_KEY: "k", PLATFORM_DB: d1,
    BILLING_WORKER: { fetch: async () => Response.json({ recorded: true }, { status: 201 }) } } as unknown as Env;
  const call = path.endsWith("tools/call");
  return worker.fetch!(new Request(`https://mcp/v1/spaces/space-a/mcp-servers${path}`, {
    method: call ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-project-id": "bot", "x-naelao-agent-id": "agent",
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"), ...headers },
    ...(call ? { body: JSON.stringify({ tool_name: "GMAIL_FETCH_EMAILS", input: {} }) } : {}),
  }), env, { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext);
}
const call = (d1: D1Database, headers: Record<string, string>) => ask(d1, "/srv/tools/call", headers);
const private_ = (user: string) => ({ "x-naelao-user-id": user, "x-naelao-private-user": user });
const two: Array<[string, string]> = [["ana", "owner"], ["ben", "member"]];

describe("whose account a connection is", () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = () => {
    const outbound = vi.fn(async () => Response.json({ data: { ok: true }, successful: true }));
    vi.stubGlobal("fetch", outbound);
    return outbound;
  };

  it("answers only its owner, in private, until shared", async () => {
    const outbound = provider();
    const { db, d1 } = setup(two, "ana");
    const refused = await call(d1, private_("ben"));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error_code: "connection_private" });
    expect((await ask(d1, "/srv/tools", private_("ben"))).status).toBe(403);
    // The owner in a chat others can see, or a channel: no private user is named.
    expect((await call(d1, { "x-naelao-user-id": "ana" })).status).toBe(403);
    expect(outbound).not.toHaveBeenCalled();
    expect((await call(d1, private_("ana"))).status).toBe(200);
    db.exec("UPDATE mcp_servers SET shared = 1");
    expect((await call(d1, private_("ben"))).status).toBe(200);
    expect((await call(d1, {})).status).toBe(200);
  });

  it("tells a bot's run which accounts it may use", async () => {
    const { d1 } = setup(two, "ana");
    const usable = async (user: string) => ((await (await ask(d1, "", private_(user))).json()) as { data: Array<{ usable: boolean }> }).data[0]!.usable;
    expect(await usable("ana")).toBe(true);
    expect(await usable("ben")).toBe(false);
  });

  it("keeps an unclaimed connection to the owner and admins", async () => {
    provider();
    const { d1 } = setup([...two, ["cy", "admin"]], null);
    expect((await call(d1, private_("ana"))).status).toBe(200);
    expect((await call(d1, private_("cy"))).status).toBe(200);
    expect((await call(d1, private_("ben"))).status).toBe(403);
  });

  it("works as before for a person alone in a Space", async () => {
    provider();
    for (const owner of ["ana", null]) expect((await call(setup([["ana", "owner"]], owner).d1, {})).status).toBe(200);
  });

  it("stops when its owner has left, even if it was shared", async () => {
    provider();
    const { db, d1 } = setup([["ben", "owner"]], "ana");
    db.exec("UPDATE mcp_servers SET shared = 1");
    expect((await call(d1, private_("ben"))).status).toBe(403);
  });

  it("cannot be widened through an alias", async () => {
    const { db, d1 } = setup(two, "ana");
    db.exec("INSERT INTO connector_aliases VALUES ('al','tenant-a','space-a','mail','space',NULL,NULL,'srv','[\"*\"]')");
    expect((await call(d1, { ...private_("ben"), "x-naelao-connector-alias-id": "al" })).status).toBe(403);
  });
});
