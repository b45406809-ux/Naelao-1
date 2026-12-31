import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connectionHolder, listConnectedAccounts, recordConnectionOwner, setConnectionShared, nextAccountName } from "./connection-owner.js";
import { isPrivateChatOf, scheduleCreator } from "./private-run.js";

const scope = { tenantId: "t", spaceId: "s" };
function setup(people: Array<[string, string]> = [["ana", "owner"], ["ben", "member"]]) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE space_members (space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE mcp_servers (space_id TEXT, tenant_id TEXT, name TEXT, auth_type TEXT, connector_provider TEXT, provider_connection_id TEXT);
    CREATE TABLE scheduled_jobs (id TEXT, tenant_id TEXT, space_id TEXT, created_by_user_id TEXT, active_revision_id TEXT);
    INSERT INTO scheduled_jobs VALUES ('job1','t','s','ana',NULL)`);
  db.exec(readFileSync(new URL("../../../../infra/migrations/0381_connection_owner.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../../infra/migrations/0382_connection_app.sql", import.meta.url), "utf8"));
  for (const [id, role] of people) db.prepare("INSERT INTO space_members VALUES ('s','t',?,?,NULL)").run(id, role);
  db.exec("INSERT INTO mcp_servers (space_id,tenant_id,name,auth_type,connector_provider,provider_connection_id) VALUES ('s','t','gmail','none','composio','c1'), ('s','t','docs','none','direct',NULL)");
  const statement = (sql: string, values: string[] = []) => ({
    bind: (...next: string[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
  });
  const d1 = { prepare: (sql: string) => statement(sql) } as unknown as D1Database;
  const gmail = () => db.prepare("SELECT connected_by, shared FROM mcp_servers WHERE name='gmail'").get() as { connected_by: string | null; shared: number };
  return { db, d1, gmail };
}

describe("connection owners", () => {
  it("records the person who signed in, and only for the connection they made", async () => {
    const { d1, gmail } = setup();
    await recordConnectionOwner(d1, scope, "gmail", "ana", "another-connection");
    expect(gmail().connected_by).toBeNull();
    await recordConnectionOwner(d1, scope, "gmail", "ana", "c1");
    expect(gmail()).toMatchObject({ connected_by: "ana", shared: 0 });
    expect(await connectionHolder(d1, scope, "gmail", "ben")).toBe("held");
    expect(await connectionHolder(d1, scope, "gmail", "ana")).toBe("free");
  });

  it("lets only the owner share, and lists sign-ins only", async () => {
    const { d1, gmail } = setup();
    await recordConnectionOwner(d1, scope, "gmail", "ben", "c1");
    expect(await setConnectionShared(d1, scope, "gmail", "ana", true)).toBe("forbidden");
    expect(await setConnectionShared(d1, scope, "docs", "ana", true)).toBe("not_found");
    expect(await setConnectionShared(d1, scope, "gmail", "ben", true)).toBe("ok");
    expect(await listConnectedAccounts(d1, scope, "ana")).toEqual([{ connector: "gmail", shared: true, mine: false, unclaimed: false, can_share: false }]);
    // The same person signing in again keeps their choice.
    await recordConnectionOwner(d1, scope, "gmail", "ben", "c1");
    expect(gmail().shared).toBe(1);
  });

  it("lets an owner or admin share an unclaimed one, not a member", async () => {
    const { d1, gmail } = setup();
    expect(await setConnectionShared(d1, scope, "gmail", "ben", true)).toBe("forbidden");
    expect(await setConnectionShared(d1, scope, "gmail", "ana", true)).toBe("ok");
    expect(gmail()).toMatchObject({ connected_by: null, shared: 1 });
  });

  it("frees a connection whose owner left, and shows nothing to a person alone", async () => {
    const { db, d1 } = setup();
    await recordConnectionOwner(d1, scope, "gmail", "ben", "c1");
    db.exec("DELETE FROM space_members WHERE end_user_id='ben'");
    expect(await connectionHolder(d1, scope, "gmail", "ana")).toBe("left");
    expect(await listConnectedAccounts(d1, scope, "ana")).toEqual([]);
  });
});

describe("who a run acts for in private", () => {
  const spaces = (threads: unknown[], status = 200) => ({ PLATFORM_SECRET: "x", SPACES_WORKER: { fetch: async () => Response.json({ data: threads }, { status }) } });
  const ask = (env: ReturnType<typeof spaces>) => isPrivateChatOf(env, { ...scope, sessionId: "sess", userId: "ana" });
  const own = { thread_tier: "tier_4_scratchpad", created_by: "ana", group_project_ids: null };

  it("accepts only the person's own private chat", async () => {
    expect(await ask(spaces([own]))).toBe(true);
    expect(await ask(spaces([]))).toBe(true);
    expect(await ask(spaces([{ ...own, thread_tier: "tier_1_team" }]))).toBe(false);
    expect(await ask(spaces([{ ...own, created_by: "ben" }]))).toBe(false);
    expect(await ask(spaces([{ ...own, group_project_ids: "[\"a\",\"b\"]" }]))).toBe(false);
    expect(await ask(spaces([own], 500))).toBe(false);
  });

  it("finds the person who made a schedule", async () => {
    const env = { PLATFORM_SECRET: "x", PLATFORM_DB: setup().d1 };
    expect(await scheduleCreator(env, { ...scope, serviceIdentityId: "scheduled_job:job1" })).toBe("ana");
    expect(await scheduleCreator(env, { ...scope, serviceIdentityId: "scheduled_job:none" })).toBe("");
    expect(await scheduleCreator(env, { ...scope, serviceIdentityId: "trigger:job1" })).toBe("");
  });
});

describe("a further account of an app", () => {
  it("gets the next free name, up to the plan's number for each person", async () => {
    const { db, d1 } = setup();
    db.exec("DELETE FROM mcp_servers");
    const add = (user: string, limit: number) => nextAccountName(d1, scope, "gmail", user, limit);
    expect(await add("ana", 1)).toBe("gmail");
    db.exec("INSERT INTO mcp_servers (space_id,tenant_id,name,connector_provider,auth_type,connected_by) VALUES ('s','t','gmail','composio','none','ana')");
    expect(await add("ana", 1)).toBe("limit");
    expect(await add("ana", 3)).toBe("gmail-2");
    // Someone else's accounts do not count against a person.
    expect(await add("ben", 1)).toBe("gmail-2");
    db.exec("INSERT INTO mcp_servers (space_id,tenant_id,name,app,connector_provider,auth_type,connected_by) VALUES ('s','t','gmail-2','gmail','composio','none','ana')");
    expect(await add("ana", 3)).toBe("gmail-3");
    expect(await add("ana", 2)).toBe("limit");
  });
});
