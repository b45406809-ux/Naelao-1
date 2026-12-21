import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("D07.P15.d.1 activity board routes", () => {
  it("writes, reads for a viewer, and deletes through the Space DO", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "board-route-test" } as never);
    const put = await space.fetch(new Request("http://space/projects/p1/session-activity", { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: "s1", kind: "heartbeat", visibility: "project", goal_line: "Daily check", state: "running", touched_paths: ["a.md"] }) }));
    expect(await put.json()).toEqual({ revision: 1, changed: true });
    const bad = await space.fetch(new Request("http://space/projects/p1/session-activity", { method: "PUT", body: JSON.stringify({ session_id: "s1", kind: "nope" }) }));
    expect(bad.status).toBe(400);
    const read = await (await space.fetch(new Request("http://space/projects/p1/session-activity?viewer_id=bob"))).json() as { revision: number; rows: Array<{ goal_line: string }> };
    expect(read).toMatchObject({ revision: 1, rows: [{ goal_line: "Daily check" }] });
    expect((await space.fetch(new Request("http://space/projects/p1/session-activity?viewer_id=bad id"))).status).toBe(400);
    const del = await space.fetch(new Request("http://space/projects/p1/session-activity?session_id=s1", { method: "DELETE" }));
    expect(await del.json()).toEqual({ revision: 2, removed: true });
  });

  it("clears a session's row when it ends, when its person is erased, and when its project is archived", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "board-route-test" } as never);
    const put = (project: string, session: string, owner: string) => space.fetch(new Request(`http://space/projects/${project}/session-activity`, { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: session, kind: "chat", owner_user_id: owner, visibility: "project", goal_line: "g", state: "running" }) }));
    const rows = async (project: string) => ((await (await space.fetch(new Request(`http://space/projects/${project}/session-activity?viewer_id=zed`))).json()) as { rows: Array<{ session_id: string }> }).rows.map(r => r.session_id);
    for (const id of ["keep", "ended", "erased"]) storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id,end_user_id,status) VALUES (?,?,?,?,'active')", id, "space-1", "tenant-1", id === "erased" ? "gone" : "stay");
    await put("p1", "keep", "stay"); await put("p1", "ended", "stay"); await put("p1", "erased", "gone"); await put("p2", "other", "stay");

    expect((await space.fetch(new Request("http://space/sessions/ended", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "active" }) }))).status).toBe(200);
    expect(await rows("p1")).toEqual(expect.arrayContaining(["keep", "ended", "erased"]));
    await space.fetch(new Request("http://space/sessions/ended", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "deleted" }) }));
    expect(await rows("p1")).not.toContain("ended");

    expect((await space.fetch(new Request("http://space/me/data?user_id=gone", { method: "DELETE" }))).status).toBe(200);
    expect(await rows("p1")).toEqual(["keep"]);

    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility) VALUES('p2','space-1','P2','public')");
    const archived = await space.fetch(new Request("http://space/projects/p2?tenant_id=tenant-1", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "archived" }) }));
    expect(archived.status).toBe(200);
    expect(await rows("p2")).toEqual([]);
    expect(await rows("p1")).toEqual(["keep"]);
  });

  it("shows another person's private chat only when the project allows presence, and never its goal line", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "board-route-test" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility) VALUES('p9','space-1','P9','public')");
    await space.fetch(new Request("http://space/projects/p9/session-activity", { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: "s1", kind: "chat", owner_user_id: "alice", visibility: "private", goal_line: "Secret plan", state: "running", touched_paths: ["a.md"] }) }));
    // A caller cannot turn presence on with a query parameter.
    const read = async () => (await (await space.fetch(new Request("http://space/projects/p9/session-activity?viewer_id=bob&presence=1"))).json()) as { rows: Array<Record<string, unknown>> };
    const patch = (value: unknown) => space.fetch(new Request("http://space/projects/p9?tenant_id=tenant-1", { method: "PATCH",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ allow_session_presence: value }) }));

    expect((await read()).rows).toEqual([]);
    expect((await patch(true)).status).toBe(200);
    const shown = await read();
    expect(shown.rows).toHaveLength(1);
    expect(JSON.stringify(shown)).not.toContain("Secret plan");
    expect((await patch(false)).status).toBe(200);
    expect((await read()).rows).toEqual([]);
  });
});
