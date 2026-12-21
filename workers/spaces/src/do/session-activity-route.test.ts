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
});
