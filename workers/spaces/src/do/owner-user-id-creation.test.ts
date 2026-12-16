import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D03.W1 creation path: a member-created bot records its creator as the single owner at
// creation time; the system Space bot (no creator) keeps owner_user_id NULL.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "owner-creation-test" } as never);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','owner'),('space-a','hirer','member')");
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

function ownerOf(storage: { sql: SqlStorage }, name: string): string | null | undefined {
  const rows = storage.sql.exec("SELECT owner_user_id FROM projects WHERE name=?", name).toArray() as Array<{ owner_user_id: string | null }>;
  return rows[0]?.owner_user_id;
}

describe("D03.W1 owner_user_id at creation", () => {
  it("writes the creator as the owner of a member-created bot", async () => {
    const { call, storage } = setup();
    const response = await call("POST", "/projects", { space_id: "space-a", name: "Hired bot", created_by: "hirer" });
    expect(response.status).toBeLessThan(300);
    expect(ownerOf(storage, "Hired bot")).toBe("hirer");
  });

  it("keeps owner_user_id NULL for a system-created project with no creator", async () => {
    const { call, storage } = setup();
    const response = await call("POST", "/projects", { space_id: "space-a", name: "Products", system_caller: true });
    expect(response.status).toBeLessThan(300);
    expect(ownerOf(storage, "Products")).toBeNull();
  });
});
