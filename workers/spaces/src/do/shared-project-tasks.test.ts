import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("P24.14 Project tasks", () => {
  it("is for members, keeps tasks a converted Group already had, and ticks them off", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','eve','admin')");
    const call = async (path: string, body?: unknown) => {
      const response = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const made = (await call("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" })).body;
    storage.sql.exec(`INSERT INTO bot_group_board_tasks(task_id,tenant_id,space_id,group_thread_id,title,status,created_by_bot_id,created_at,updated_at)
      VALUES('old','t','s1','${made.thread_id}','From the Group','claimed','bot','2026-01-01','2026-01-01')`);
    const at = (tail: string, who = "alex") => `/shared-projects/${made.id}/tasks${tail}?space_id=s1&actor_id=${who}`;
    expect((await call(at("", "eve"))).status).toBe(404);
    expect((await call(at(""), { title: " ", tenant_id: "t" })).status).toBe(400);
    const added = (await call(at(""), { title: "Write the plan", tenant_id: "t" })).body;
    expect((await call(at(`/${added.task_id}/done`), {})).body.status).toBe("accepted");
    expect((await call(at("/nope/done"), {})).status).toBe(404);
    expect((await call(at("/old/done", "eve"), {})).status).toBe(404);
    expect((await call(at(""))).body.data.map((task: any) => [task.title, task.status])).toEqual([["From the Group", "claimed"], ["Write the plan", "accepted"]]);
  });
});
