import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connectionHolder, listConnectedAccounts, recordConnectionOwner, setConnectionShared, accountNameFor,
  forgetConnectionGrants, manageableConnection, setConnectionLabel } from "./connection-owner.js";
import { isPrivateChatOf, scheduleCreator } from "./private-run.js";

const scope = { tenantId: "t", spaceId: "s" };
function setup(people: Array<[string, string]> = [["ana", "owner"], ["ben", "member"]]) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE space_members (space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE bot_app_grants (tenant_id TEXT, space_id TEXT, app_key TEXT);
    CREATE TABLE mcp_servers (id TEXT, space_id TEXT, tenant_id TEXT, name TEXT, auth_type TEXT, connector_provider TEXT, provider_connection_id TEXT);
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
    expect(await listConnectedAccounts(d1, scope, "ana")).toEqual([{ connector: "gmail", app: "gmail", label: null, shared: true, mine: false, unclaimed: false, can_share: false, can_manage: false }]);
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

  it("frees a connection whose owner left, and offers a person alone nothing to share", async () => {
    const { db, d1 } = setup();
    await recordConnectionOwner(d1, scope, "gmail", "ben", "c1");
    db.exec("DELETE FROM space_members WHERE end_user_id='ben'");
    expect(await connectionHolder(d1, scope, "gmail", "ana")).toBe("left");
    expect(await listConnectedAccounts(d1, scope, "ana")).toMatchObject([{ connector: "gmail", can_share: false, can_manage: true }]);
    expect(await listConnectedAccounts(d1, scope, "ben")).toEqual([]);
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

describe("several accounts of an app", () => {
  const signedIn = (db: DatabaseSync, id: string, name: string, owner: string) => db.prepare(
    "INSERT INTO mcp_servers (id,space_id,tenant_id,name,app,connector_provider,auth_type,connected_by,provider_connection_id) VALUES (?,'s','t',?,'gmail','composio','none',?,?)")
    .run(id, name, owner, `c-${id}`);

  it("gives each person's account its own name, up to the plan's number", async () => {
    const { db, d1 } = setup([["ana", "owner"], ["ben", "member"]]);
    db.exec("DELETE FROM mcp_servers");
    const ask = (userId: string, limit: number, another = true) => accountNameFor(d1, scope, { app: "gmail", userId, limit, admin: userId === "ana", another });
    expect(await ask("ana", 1, false)).toEqual({ name: "gmail", existing: false });
    signedIn(db, "1", "gmail", "ana");
    expect(await ask("ana", 1)).toBe("limit");
    expect(await ask("ana", 3)).toEqual({ name: "gmail-2", existing: true });
    // Signing in again goes back onto their own account, even at the limit.
    expect(await ask("ana", 1, false)).toEqual({ name: "gmail", existing: true });
    // Another person's account is never the target, and does not count against them.
    expect(await ask("ben", 1, false)).toEqual({ name: "gmail-2", existing: true });
    signedIn(db, "2", "gmail-2", "ben");
    expect(await ask("ben", 1, false)).toEqual({ name: "gmail-2", existing: true });
    expect(await ask("ana", 3)).toEqual({ name: "gmail-3", existing: true });
  });

  it("lets its owner name and disconnect one, and keeps the others' names private", async () => {
    const { db, d1 } = setup([["ana", "owner"], ["ben", "member"]]);
    db.exec("DELETE FROM mcp_servers");
    signedIn(db, "1", "gmail", "ana");
    signedIn(db, "2", "gmail-2", "ben");
    expect(await manageableConnection(d1, scope, "gmail-2", "ana")).toBe("forbidden");
    expect(await manageableConnection(d1, scope, "gmail-2", "ben")).toEqual({ id: "2", provider: "composio", connectionId: "c-2" });
    await setConnectionLabel(d1, scope, "2", "  ben@work   mail ");
    expect((await listConnectedAccounts(d1, scope, "ben")).find((a) => a.connector === "gmail-2")).toMatchObject({ label: "ben@work mail", can_manage: true });
    expect((await listConnectedAccounts(d1, scope, "ana")).find((a) => a.connector === "gmail-2")).toMatchObject({ label: null, can_manage: false });
    // Once its owner has left, an owner or admin can clear it up.
    db.exec("DELETE FROM space_members WHERE end_user_id='ben'");
    expect(await manageableConnection(d1, scope, "gmail-2", "ana")).toMatchObject({ id: "2" });
  });

  it("drops the bot permissions of the account that goes, and no other", async () => {
    const { db, d1 } = setup();
    db.exec("INSERT INTO bot_app_grants VALUES ('t','s','gmail'), ('t','s','gmail-2')");
    await forgetConnectionGrants(d1, scope, "gmail-2");
    expect(db.prepare("SELECT app_key FROM bot_app_grants").all()).toEqual([{ app_key: "gmail" }]);
  });
});
