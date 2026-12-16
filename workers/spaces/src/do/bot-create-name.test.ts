import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D03.M2.1 (A-D03-M2.1-1): a member-created bot name is 1-80 characters after NFC normalisation.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-create-name-test" } as never);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member')");
  const create = (name: string) => space.fetch(new Request("http://space/projects", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ space_id: "space-a", name, created_by: "owner-a", tenant_id: "t1" }),
  }));
  return { create, storage };
}

describe("member-created bot names (D03.M2.1)", () => {
  it("refuses an 81-character name with 400 invalid_bot_name and creates nothing", async () => {
    const { create, storage } = setup();
    const response = await create("a".repeat(81));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "invalid_bot_name" });
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM projects").toArray()).toEqual([{ n: 0 }]);
  });

  it("stores the trimmed NFC form of an accepted name", async () => {
    const { create, storage } = setup();
    const response = await create("  Café  ");
    expect(response.status).toBeLessThan(300);
    expect(storage.sql.exec("SELECT name FROM projects").toArray()).toEqual([{ name: "Café" }]);
  });
});
