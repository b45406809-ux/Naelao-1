import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D03.M2.1: a person who owns the maximum number of bots gets a clear refusal; a repeated create of an existing
// bot still returns it.
describe("bot limit per owner", () => {
  it("refuses a new bot past the cap with 402 bot_limit_reached", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-limit-test" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member')");
    for (let index = 0; index < 500; index++) {
      storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,owner_user_id) VALUES(?,'space-a',?,'private','active','agent','owner-a','owner-a')", `b${index}`, `bot ${index}`);
    }
    const create = (name: string) => space.fetch(new Request("http://space/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "space-a", tenant_id: "t", name, created_by: "owner-a" }),
    }));
    const refused = await create("one too many");
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error_code: "bot_limit_reached" });
    expect((await create("bot 3")).status).toBeLessThan(300);
  });
});
