import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function d1() {
  const access = new Map<string, string>();
  let writes = 0;
  const db = {
    prepare: (query: string) => ({ bind: (...values: unknown[]) => ({ query, values, first: async () => ({ tenant_id: "t" }) }) }),
    batch: async (statements: Array<{ query: string; values: unknown[] }>) => {
      writes++;
      for (const { query, values } of statements) {
        if (query.startsWith("DELETE")) access.delete(values[2] as string);
        else access.set(values[2] as string, [...(access.get(values[2] as string)?.split(",") ?? []), `${values[3]}:${values[4]}`].sort().join(","));
      }
    },
  };
  return { db, access, writes: () => writes };
}

describe("who may read a bot's knowledge", () => {
  it("gives the Space bot's knowledge to the Space's owner and admins only", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const mirror = d1();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "k", PLATFORM_DB: mirror.db } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','boss','owner'),('s1','eve','admin'),('s1','sam','member')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,role) VALUES('team','s1','Space','space')");
    const touch = () => space.fetch(new Request("https://space/projects?space_id=s1&viewer_id=boss"));
    await touch();
    expect(mirror.access.get("team")).toBe("boss:50,eve:40");
    storage.sql.exec("UPDATE space_members SET role='member' WHERE user_id='eve'");
    await touch();
    expect(mirror.access.get("team")).toBe("boss:50");
  });

  it("copies only the current owner, and takes it back on transfer, deletion or leaving", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const mirror = d1();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "k", PLATFORM_DB: mirror.db } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member'),('s1','eve','admin')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by,owner_user_id) VALUES('a','s1','A','alex','alex')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,role) VALUES('team','s1','Space','space')");
    const touch = () => space.fetch(new Request("https://space/projects?space_id=s1&viewer_id=alex"));
    await touch();
    expect(mirror.access.get("a")).toBe("alex:50");
    expect(mirror.access.get("team")).toBe("eve:40");
    await touch();
    expect(mirror.writes()).toBe(2);
    storage.sql.exec("UPDATE projects SET owner_user_id='sam' WHERE id='a'");
    await touch();
    expect(mirror.access.get("a")).toBe("sam:50");
    storage.sql.exec("DELETE FROM space_members WHERE user_id='sam'");
    await touch();
    expect(mirror.access.get("a")).toBeUndefined();
    storage.sql.exec("UPDATE projects SET owner_user_id='alex' WHERE id='a'");
    await touch();
    storage.sql.exec("UPDATE projects SET status='archived' WHERE id='a'");
    await touch();
    expect(mirror.access.get("a")).toBeUndefined();
  });
});
