import { describe, expect, it } from "vitest";
import { applyMigrations, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.06: a shared Project's chat is closed to anyone who is not in it, whichever way it is asked for.
describe("shared Project chat visibility", () => {
  it("is absent for a Space member who was not invited, in reads and lists", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','eve','member'),('s1','root','admin')");
    const made = await (await space.fetch(new Request("https://space/shared-projects", { method: "POST",
      body: JSON.stringify({ space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" }) }))).json() as { id: string; thread_id: string };
    expect(queryOne(storage.sql as never, "SELECT id FROM threads WHERE id=?", made.thread_id)).toBeTruthy();
    const get = async (path: string) => { const r = await space.fetch(new Request(`https://space${path}`)); return { status: r.status, text: await r.text() }; };
    for (const viewer of ["eve", "root", ""]) {
      expect((await get(`/threads/${made.thread_id}?viewer_id=${viewer}&space_manager=${viewer === "root" ? 1 : 0}`)).status, viewer).toBe(404);
      for (const query of [`space_id=s1&viewer_id=${viewer}`, `space_id=s1&viewer_id=${viewer}&project_id=${made.id}`]) {
        expect((await get(`/threads?${query}`)).text, `${viewer} ${query}`).not.toContain(made.thread_id);
      }
    }
  });

  it("is open to an invited member once they accept, until they are removed", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
    const call = async (path: string, body?: unknown) => { const r = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
      return { status: r.status, body: await r.json() as Record<string, any> }; };
    const made = (await call("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" })).body;
    const as = (actor: string) => `?space_id=s1&actor_id=${actor}`;
    const invited = (await call(`/shared-projects/${made.id}/invitations${as("alex")}`, { principal_type: "human", principal_id: "sam" })).body;
    const opens = async () => (await call(`/threads/${made.thread_id}?viewer_id=sam`)).status;
    const sees = async () => (await opens()) === 200
      && (await call("/threads?space_id=s1&viewer_id=sam")).body.data.some((t: { id: string }) => t.id === made.thread_id);
    expect(await sees()).toBe(false);
    await call(`/shared-projects/${made.id}/memberships/${invited.id}/accept${as("sam")}`, { revision: 1 });
    const byProject = async () => (await call(`/threads?space_id=s1&viewer_id=sam&project_id=${made.id}`)).body.data.map((t: { id: string }) => t.id);
    expect(await byProject()).toEqual([made.thread_id]);
    expect(await opens()).toBe(200);
    expect(await sees()).toBe(true);
    await call(`/shared-projects/${made.id}/memberships/${invited.id}/remove${as("alex")}`, { revision: 2 });
    expect(await sees()).toBe(false);
  });

  it("gives no run scope yet, and links a chat session only for a member", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`https://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json() as Promise<Record<string, string>>;
    const made = await post("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" });
    const linked = () => queryOne<{ session_id: string | null }>(storage.sql as never, "SELECT session_id FROM threads WHERE id=?", made.thread_id)!.session_id;
    await post("/sessions", { id: "s-eve", space_id: "s1", tenant_id: "t", end_user_id: "eve", thread_id: made.thread_id });
    expect(linked()).toBeNull();
    await post("/sessions", { id: "s-alex", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: made.thread_id });
    expect(linked()).toBe("s-alex");
    expect((await space.fetch(new Request("https://space/sessions/s-alex/compact-scope?end_user_id=alex", { headers: { "x-naelao-user-id": "alex" } }))).status).toBe(404);
  });

  it("lets every member read and write a chat someone else opened, and nobody truncate it", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`https://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json() as Promise<Record<string, string>>;
    const made = await post("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" });
    const invited = await post(`/shared-projects/${made.id}/invitations?space_id=s1&actor_id=alex`, { principal_type: "human", principal_id: "sam" });
    await post(`/shared-projects/${made.id}/memberships/${invited.id}/accept?space_id=s1&actor_id=sam`, { revision: 1 });
    await post("/sessions", { id: "s-alex", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: made.thread_id });
    const sam = async (suffix: string, method = "GET", body?: unknown) => (await space.fetch(new Request(`https://space/sessions/s-alex${suffix}?end_user_id=sam`,
      { method, headers: { "x-naelao-user-id": "sam" }, ...(body ? { body: JSON.stringify(body) } : {}) }))).status;
    expect([await sam(""), await sam("/messages"), await sam("/messages", "POST", { role: "user", content: "hi" }), await sam("/messages", "DELETE")])
      .toEqual([200, 200, 201, 403]);
  });

  it("closes the chat session to a member once removed", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`https://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json() as Promise<Record<string, string>>;
    const made = await post("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" });
    const invited = await post(`/shared-projects/${made.id}/invitations?space_id=s1&actor_id=alex`, { principal_type: "human", principal_id: "sam" });
    const waiting = async () => (await (await space.fetch(new Request("https://space/shared-projects?space_id=s1&viewer_id=sam"))).json() as { invitations: Array<{ id: string; title: string }> }).invitations.map((i) => [i.id, i.title]);
    expect(await waiting()).toEqual([[invited.id, "Launch"]]);
    await post(`/shared-projects/${made.id}/memberships/${invited.id}/accept?space_id=s1&actor_id=sam`, { revision: 1 });
    expect(await waiting()).toEqual([]);
    await post("/sessions", { id: "s-sam", space_id: "s1", tenant_id: "t", end_user_id: "sam", thread_id: made.thread_id });
    const read = async (suffix: string) => (await space.fetch(new Request(`https://space/sessions/s-sam${suffix}?end_user_id=sam`, { headers: { "x-naelao-user-id": "sam" } }))).status;
    expect([await read(""), await read("/messages")]).toEqual([200, 200]);
    // A bot's reply is written by the platform, with no caller; a person who is not a member still cannot write.
    const write = async (headers: Record<string, string>) => (await space.fetch(new Request("https://space/sessions/s-sam/messages", { method: "POST", headers,
      body: JSON.stringify({ role: headers["x-naelao-user-id"] ? "user" : "assistant", content: "hello" }) }))).status;
    expect([await write({}), await write({ "x-naelao-user-id": "eve" })]).toEqual([201, 404]);
    await post(`/shared-projects/${made.id}/memberships/${invited.id}/remove?space_id=s1&actor_id=alex`, { revision: 2 });
    expect([await read(""), await read("/messages"), await read("/state")]).toEqual([404, 404, 404]);
  });

  it("exports and erases only a person's own words in a shared chat", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`https://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json() as Promise<Record<string, string>>;
    const made = await post("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" });
    await post("/sessions", { id: "s-alex", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: made.thread_id });
    for (const [id, author] of [["m1", "alex"], ["m2", "sam"]]) storage.sql.exec(
      `INSERT INTO messages(id,session_id,role,content,created_at,author_type,author_id,metadata) VALUES('${id}','s-alex','user','by ${author}','2026-01-01','user','${author}','{}')`);
    const exported = async (user: string) => (await (await space.fetch(new Request(`https://space/me/messages?user_id=${user}`))).json() as { messages: Array<{ id: string }> }).messages.map((m) => m.id);
    expect([await exported("alex"), await exported("sam")]).toEqual([["m1"], ["m2"]]);
    await space.fetch(new Request("https://space/me/data?user_id=alex", { method: "DELETE" }));
    expect(queryOne<{ ids: string }>(storage.sql as never, "SELECT group_concat(id) AS ids FROM messages")!.ids).toBe("m2");
    expect(queryOne(storage.sql as never, "SELECT 1 AS found FROM sessions WHERE id='s-alex'")).toBeTruthy();
  });

  it("does the same for a group chat with a guest", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    await space.fetch(new Request("https://space/sessions", { method: "POST", body: JSON.stringify({ id: "s-host", space_id: "s1", tenant_id: "t", end_user_id: "alex" }) }));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by) VALUES('bot-a','s1','A','alex'),('bot-b','s1','B','sam')");
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,session_id,thread_kind,created_at,updated_at) VALUES('g1','s1','bot-a','s-host','primary','1','1')");
    storage.sql.exec("INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,invited_by,requested_preset,accepted_preset,accepted_at,created_at,updated_at) VALUES('gm','g1','s1','bot-b','sam','guest','accepted','alex','read_only','read_only','1','1','1')");
    for (const [id, author] of [["m1", "alex"], ["m2", "sam"]]) storage.sql.exec(
      `INSERT INTO messages(id,session_id,role,content,created_at,author_type,author_id,metadata) VALUES('${id}','s-host','user','by ${author}','2026-01-01','user','${author}','{}')`);
    await space.fetch(new Request("https://space/me/data?user_id=alex", { method: "DELETE" }));
    expect(queryOne<{ ids: string }>(storage.sql as never, "SELECT group_concat(id) AS ids FROM messages")!.ids).toBe("m2");
  });
});
