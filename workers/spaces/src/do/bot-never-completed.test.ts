import { describe, expect, it } from "vitest";
import { applyMigrations, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("a bot whose tasks are all finished", () => {
  it("stays active", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('bot','s1','Bot','active')");
    storage.sql.exec("INSERT INTO tasks(id,space_id,project_id,title,status) VALUES('t1','s1','bot','One','in_progress')");
    const response = await space.fetch(new Request("https://space/tasks/t1", { method: "PATCH", body: JSON.stringify({ status: "completed" }) }));
    expect(response.status).toBe(200);
    expect(queryOne(storage.sql as never, "SELECT status, execution_status FROM projects WHERE id='bot'"))
      .toEqual({ status: "active", execution_status: "ACTIVE" });
  });
});
