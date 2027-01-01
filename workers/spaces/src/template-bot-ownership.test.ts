// 11.G2: a bot installed from a template belongs to the person who installed it. Older ones have no creator and
// are covered for the Space's only member (personal export and erasure) and for a Space export.
import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { BUILT_IN_SPACE_TEMPLATES } from "@naelao/agent-sdk";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { callStore as workerCallStore, type DataExportDeps, type DataExportEnv } from "./data-export-job.js";
import { callStore, seededStorage } from "./data-export-test-helpers.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./do/SpaceDO.js";

const SECRET = "template-owner-secret";
const receptionist = BUILT_IN_SPACE_TEMPLATES.find((item) => item.id === "tpl_receptionist_v1")!;

function space() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const object = new SpaceDO({ storage: { ...storage, put: async () => undefined } } as never, { PLATFORM_SECRET: SECRET } as never);
  const owners = () => storage.sql.exec("SELECT DISTINCT created_by, owner_user_id FROM projects").toArray();
  const post = async (path: string, body: unknown, signed: boolean) => {
    const request = new Request(`http://space-do${path}`, { method: "POST", body: JSON.stringify(body), headers: {
      "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": "alex",
      "x-naelao-internal-token": signed ? await mintInternalToken(SECRET, "t1") : "forged" } });
    return object.fetch(signed ? await signInternalRequest(request, SECRET) : request);
  };
  return { post, owners };
}

describe("a bot installed from a template", () => {
  it("records the verified installer", async () => {
    const h = space();
    expect((await h.post("/blueprints/instantiate", { blueprint: receptionist, target_space_id: "s1" }, true)).status).toBe(201);
    expect(h.owners()).toEqual([{ created_by: "alex", owner_user_id: "alex" }]);
  });

  it("records nobody when the request is not signed", async () => {
    const h = space();
    expect((await h.post("/blueprints/instantiate", { blueprint: receptionist, target_space_id: "s1" }, false)).status).toBe(201);
    expect(h.owners()).toEqual([{ created_by: null, owner_user_id: null }]);
  });
});

function withOrphans() {
  const storage = seededStorage();
  const run = (sql: string, ...params: unknown[]) => storage.sql.exec(sql, ...params);
  run("INSERT INTO projects (id, space_id, name, visibility) VALUES ('old-template', 's1', 'Receptionist', 'private')");
  run("INSERT INTO projects (id, space_id, name, role) VALUES ('space-bot', 's1', 'Space', 'space')");
  run("INSERT INTO workspace_files (project_id, path, content, content_hash, size_bytes, updated_at) VALUES ('old-template','r.txt','OLD-FILE','h',8,'now')");
  run("INSERT INTO tasks (id, space_id, project_id, title) VALUES ('task-old', 's1', 'old-template', 'OLD-TASK')");
  return storage;
}
const ids = (result: { json: Record<string, any> }) => result.json.projects.map((p: { id: string }) => p.id).sort();
const who = { tenant_id: "t1", space_id: "s1", user_id: "alex" };

describe("an older template bot with no creator", () => {
  it("is in the only member's export, with its files and tasks, and in their erasure", async () => {
    const storage = withOrphans();
    const mine = { ...who, scope: "user", alone: true };
    expect(ids(await callStore(storage, "index", mine))).toEqual(["alex-bot", "old-template"]);
    expect(JSON.stringify((await callStore(storage, "rows", { ...mine, section: "files" })).json)).toContain("OLD-FILE");
    expect(JSON.stringify((await callStore(storage, "rows", { ...mine, section: "tasks" })).json)).toContain("OLD-TASK");
    expect((await callStore(storage, "erase-runtime", mine)).json.project_ids).toEqual(["alex-bot", "old-template"]);
  });

  it("is left alone for a person who shares the Space, but is in a Space export", async () => {
    const storage = withOrphans();
    expect(ids(await callStore(storage, "index", { ...who, scope: "user" }))).toEqual(["alex-bot"]);
    expect((await callStore(storage, "erase-runtime", { ...who, scope: "user" })).json.project_ids).toEqual(["alex-bot"]);
    expect(ids(await callStore(storage, "index", { ...who, scope: "space" }))).toEqual(["alex-bot", "old-template", "space-bot", "team"]);
  });

  it.each([
    ["the only member", [["alex", "owner"]], true],
    ["an owner with another member", [["alex", "owner"], ["sam", "member"]], false],
    ["a member who is not the owner", [["alex", "member"]], false],
  ])("the worker says whether the person is %s", async (_name, members, alone) => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE space_members (id INTEGER PRIMARY KEY, space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT)");
    for (const [user, role] of members as string[][]) db.prepare("INSERT INTO space_members (space_id,tenant_id,end_user_id,role) VALUES ('s1','t1',?,?)").run(user!, role!);
    const PLATFORM_DB = { prepare: (sql: string) => ({ bind: (...args: string[]) => ({ first: async () => db.prepare(sql).get(...args) ?? null }) }) };
    let sent: Record<string, unknown> = {};
    const deps: DataExportDeps<DataExportEnv> = { spaceStub: async () => ({ fetch: async (request) => { sent = await request.json(); return Response.json({}); } }) };
    await workerCallStore({ PLATFORM_SECRET: SECRET, PLATFORM_DB } as unknown as DataExportEnv, deps, { tenantId: "t1", spaceId: "s1", userId: "alex", scope: "user" }, "index");
    expect(sent.alone).toBe(alone);
  });
});
