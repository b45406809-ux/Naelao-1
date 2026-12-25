import { describe, expect, it } from "vitest";
import { applyMigrations, queryAll, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function storageWithBots() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,created_by,owner_user_id) VALUES('open','s1','Open','public','alex','alex'),('mine','s1','Mine','private','alex','alex')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,role) VALUES('team','s1','Space','public','space')");
  return storage;
}
const visibility = (storage: ReturnType<typeof createDOStorage>) =>
  Object.fromEntries(queryAll<{ id: string; visibility: string }>(storage.sql as never, "SELECT id, visibility FROM projects").map((row) => [row.id, row.visibility]));
const list = async (env: Record<string, string>, storage: ReturnType<typeof createDOStorage>, viewer: string) => {
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d03", ...env } as never);
  const body = await (await space.fetch(new Request(`https://space/projects?space_id=s1&viewer_id=${viewer}`))).json() as { data: Array<{ id: string }> };
  return body.data.map((row) => row.id).sort();
};

describe("D03.W3 retiring public bots", () => {
  it("does nothing unless switched on", async () => {
    const storage = storageWithBots();
    expect(await list({}, storage, "sam")).toEqual(["open", "team"]);
    expect(visibility(storage)).toMatchObject({ open: "public" });
  });

  it("makes every other bot private, keeps the Space bot shared, and records what changed", async () => {
    const storage = storageWithBots();
    expect(await list({ RETIRE_PUBLIC_BOTS: "true" }, storage, "sam")).toEqual(["team"]);
    expect(await list({ RETIRE_PUBLIC_BOTS: "true" }, storage, "alex")).toContain("open");
    expect(visibility(storage)).toEqual({ open: "private", mine: "private", team: "public" });
    expect(queryAll(storage.sql as never, "SELECT project_id FROM retired_public_bots")).toEqual([{ project_id: "open" }]);
  });
});
