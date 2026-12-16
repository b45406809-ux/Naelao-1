import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D03.W4 (A-D03-M1.2-2, A-D03-M1.2-4): recipient must be a Space member (409), and an offer that
// nobody accepts within 14 days expires and stops blocking a new offer for the same bot.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-transfer-rules-test" } as never);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,owner_user_id) VALUES('bot-a','space-a','bot-a','private','active','agent','owner-a','owner-a')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-a','owner')");
  for (const user of ["owner-a", "owner-b"]) {
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a',?,'member')", user);
  }
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

describe("bot ownership transfer rules (D03.W4)", () => {
  it("refuses a recipient who is not a Space member with 409 recipient_not_in_space", async () => {
    const { call } = setup();
    const response = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "outsider" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "recipient_not_in_space" });
  });

  it("expires an unaccepted offer after 14 days: accept is refused and the owner is unchanged", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO bot_ownership_transfers(id,space_id,project_id,from_user_id,to_user_id,status,created_at) VALUES('t-old','space-a','bot-a','owner-a','owner-b','pending',?)", daysAgo(15));
    const accepted = await call("POST", "/bot-ownership-transfers/t-old/accept", { actor_user_id: "owner-b" });
    expect(accepted.status).toBe(409);
    expect(await accepted.json()).toMatchObject({ error_code: "ownership_transfer_expired" });
    expect(storage.sql.exec("SELECT created_by FROM projects WHERE id='bot-a'").toArray()).toEqual([{ created_by: "owner-a" }]);
    expect(storage.sql.exec("SELECT status FROM bot_ownership_transfers WHERE id='t-old'").toArray()).toEqual([{ status: "canceled" }]);
  });

  it("does not let an expired offer block a fresh offer for the same bot", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO bot_ownership_transfers(id,space_id,project_id,from_user_id,to_user_id,status,created_at) VALUES('t-old','space-a','bot-a','owner-a','owner-b','pending',?)", daysAgo(20));
    const created = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    expect(created.status).toBe(201);
  });

  it("still blocks a second offer while the first one is within its window", async () => {
    const { call } = setup();
    expect((await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" })).status).toBe(201);
    const second = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error_code: "ownership_transfer_pending" });
  });
});
