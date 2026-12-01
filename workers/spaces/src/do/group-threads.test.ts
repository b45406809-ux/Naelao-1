import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "group-test" } as never);
  for (const id of ["p1", "p2", "p3", "p4", "p5", "p6"]) storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id) VALUES(?,?,?,'public','active',?)", id, "s1", id.toUpperCase(), `bot-${id}`);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status) VALUES('nobot','s1','NoBot','public','active')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id) VALUES('other','s2','Other','public','active','x')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id) VALUES('arch','s1','Arch','public','archived','x')");
  const call = (method: string, path: string, body?: unknown) =>
    space.fetch(new Request(`http://space${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  return { call };
}

type T = { id: string; project_id: string; group_project_ids: string[] | null };

describe("group threads", () => {
  it("creates a group owned by the first project and lists it under every member without duplicates", async () => {
    const { call } = setup();
    const created = await call("POST", "/threads", { id: "t1", space_id: "s1", group_project_ids: ["p2", "p1"] });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ project_id: "p2", group_project_ids: ["p2", "p1"] });
    const got = (await (await call("GET", "/threads/t1?space_manager=1")).json()) as T;
    expect(got.group_project_ids).toEqual(["p2", "p1"]);
    const plain = await call("POST", "/threads", { id: "t2", space_id: "s1", project_id: "p3" });
    expect(((await plain.json()) as T).group_project_ids).toBeNull();
    for (const pid of ["p1", "p2"]) {
      const list = (await (await call("GET", `/threads?space_id=s1&project_id=${pid}&space_manager=1`)).json()) as { data: T[] };
      expect(list.data.filter((t) => t.id === "t1")).toHaveLength(1);
      expect(list.data.find((t) => t.id === "t1")?.group_project_ids).toEqual(["p2", "p1"]);
    }
    const p3 = (await (await call("GET", "/threads?space_id=s1&project_id=p3&space_manager=1")).json()) as { data: T[] };
    expect(p3.data.map((t) => t.id)).not.toContain("t1");
    const patched = await call("PATCH", "/threads/t2", { group_project_ids: ["p3", "p4", "p5"] });
    expect(((await patched.json()) as T).group_project_ids).toEqual(["p3", "p4", "p5"]);
    const p5 = (await (await call("GET", "/threads?space_id=s1&project_id=p5&space_manager=1")).json()) as { data: T[] };
    expect(p5.data.map((t) => t.id)).toContain("t2");
    const dissolved = await call("PATCH", "/threads/t2", { group_project_ids: null });
    expect(((await dissolved.json()) as T).group_project_ids).toBeNull();
  });

  it("rejects invalid groups with invalid_group", async () => {
    const { call } = setup();
    for (const ids of [["p1"], ["p1", "p2", "p3", "p4", "p5", "p6"], ["p1", "p1"], ["p1", "missing"], ["p1", "nobot"], ["p1", "other"], ["p1", "arch"], "p1,p2"]) {
      const r = await call("POST", "/threads", { space_id: "s1", group_project_ids: ids });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error_code: string }).error_code).toBe("invalid_group");
    }
    await call("POST", "/threads", { id: "t9", space_id: "s1", project_id: "p1" });
    const bad = await call("PATCH", "/threads/t9", { group_project_ids: ["p1"] });
    expect(bad.status).toBe(400);
  });
});
