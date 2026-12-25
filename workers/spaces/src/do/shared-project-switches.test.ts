import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("P24.19 switches", () => {
  it("pause creation, execution or conversion for one Space or all, and nothing else", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const env = { PLATFORM_SECRET: "p24", SHARED_PROJECTS_PAUSED: "" };
    const space = new SpaceDO({ storage } as never, env as never);
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`https://space${path}`, { method: "POST", body: JSON.stringify(body) }))).status;
    const create = (key: string) => post("/shared-projects", { space_id: "s1", title: key, idempotency_key: key, created_by: "alex" });
    const run = () => post("/shared-projects/p/run-authority?space_id=s1&actor_id=alex", {});
    const convert = () => post("/group-conversion", { space_id: "s1", thread_id: "g", actor_id: "alex" });
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member')");
    env.SHARED_PROJECTS_PAUSED = "creation:other";
    expect(await create("a")).toBe(201);
    env.SHARED_PROJECTS_PAUSED = "creation:s1, execution";
    expect([await create("b"), await run()]).toEqual([503, 503]);
    expect(await convert()).toBe(404); // not paused: the ordinary check answers
    env.SHARED_PROJECTS_PAUSED = "conversion";
    expect([await convert(), await run()]).toEqual([503, 404]);
  });
});
