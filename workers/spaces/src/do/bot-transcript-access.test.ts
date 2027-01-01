import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

/** P28.05: a Bot reading a chat of its own choosing gets only what its person could open. Two members and the
 *  admin who owns the bot; all data is made up. */
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const PLATFORM_DB = createFakeD1([
    "CREATE TABLE scheduled_jobs (id TEXT, space_id TEXT, tenant_id TEXT, created_by_user_id TEXT)",
    "INSERT INTO scheduled_jobs VALUES ('job-1', 's1', 't1', 'alice')",
  ]);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "test", PLATFORM_DB } as never);
  const sql = storage.sql;
  for (const [user, role] of [["admin", "admin"], ["alice", "member"], ["bob", "member"]]) sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1',?,?)", user, role);
  sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,created_by) VALUES('p','s1','P','public','active','admin')");
  sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,created_by,entity_type) VALUES('sh','s1','Shared','private','active','alice','shared_project')");
  sql.exec("INSERT INTO shared_project_memberships(project_id,space_id,principal_type,principal_id,role,status,inviter_id,revision,created_at,updated_at) VALUES('sh','s1','human','alice','owner','active','alice',1,'2027-01-01','2027-01-01')");
  const chat = (id: string, o: { user?: string | null; meta?: Record<string, unknown>; project?: string; tier?: string; kind?: string | null; by?: string | null; noThread?: boolean }) => {
    sql.exec("INSERT INTO sessions(id,space_id,tenant_id,end_user_id,metadata,created_at,updated_at) VALUES(?,'s1','t1',?,?,'2027-01-01','2027-01-01')",
      id, o.user ?? null, JSON.stringify(o.meta ?? {}));
    if (!o.noThread) sql.exec(`INSERT INTO threads(id,space_id,project_id,session_id,title,status,thread_kind,thread_tier,chat_kind,created_by,system_internal,created_at,updated_at)
      VALUES(?,'s1',?,?,?,'active','primary',?,?,?,0,'2027-01-01','2027-01-01')`, `t-${id}`, o.project ?? "p", id, id, o.tier ?? "tier_2_task", o.kind === undefined ? "group" : o.kind, o.by ?? null);
    sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user','made up','2027-01-01')", `m-${id}`, id);
  };
  chat("alices", { user: "alice", by: "alice" });
  chat("scratch", { user: "alice", by: "alice", tier: "tier_4_scratchpad", kind: "owner" });
  chat("loose", { user: "alice", noThread: true });
  chat("customer", { user: "caller-9", kind: "customer" });
  chat("scheduled", { meta: { session_kind: "heartbeat", service_identity_id: "scheduled_job:job-1" } });
  chat("wakeup", { meta: { session_kind: "heartbeat" } });
  chat("shared", { user: "alice", by: "alice", project: "sh" });
  const read = async (session: string, person: string, path = `/sessions/${session}/messages`) => (await space.fetch(new Request(`http://space${path}`,
    { headers: { "x-naelao-user-id": person, "x-naelao-bot-read": "1" } }))).status;
  const readers = async (session: string) => {
    const open: string[] = [];
    for (const person of ["alice", "bob", "admin", "_nobody"]) if (await read(session, person) === 200) open.push(person);
    return open;
  };
  return { space, read, readers };
}

describe("a Bot's read of another chat", () => {
  it("opens only for the person the chat belongs to", async () => {
    const { readers } = setup();
    expect(await readers("alices")).toEqual(["alice"]);
    expect(await readers("scratch")).toEqual(["alice"]);
    expect(await readers("loose")).toEqual(["alice"]);
    expect(await readers("shared")).toEqual(["alice"]);
  });

  it("opens a customer chat for the bot's owner, and a schedule's run for its creator, admin or not", async () => {
    const { readers } = setup();
    expect(await readers("customer")).toEqual(["admin"]);
    expect(await readers("scheduled")).toEqual(["alice"]);
  });

  it("opens a project wake-up, which every member is listed", async () => {
    const { readers } = setup();
    expect(await readers("wakeup")).toEqual(["alice", "bob", "admin"]);
  });

  it("refuses the session record too, and anything that is not a read", async () => {
    const { space, read } = setup();
    expect(await read("alices", "bob", "/sessions/alices")).toBe(404);
    const write = await space.fetch(new Request("http://space/sessions/alices/messages", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-user-id": "alice", "x-naelao-bot-read": "1" }, body: "{}" }));
    expect(write.status).toBe(404);
  });
});
