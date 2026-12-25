import { describe, expect, it } from "vitest";
import { applyMigrations, queryAll, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

const DAY = 86_400_000;

async function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const objects = new Set<string>();
  const bucket = {
    list: async ({ prefix }: { prefix: string }) => ({ objects: [...objects].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
    delete: async (keys: string[]) => { for (const key of keys) objects.delete(key); },
  };
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24", SCRIPTS_R2: bucket } as never);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
  const call = async (path: string, body?: unknown) => {
    const response = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const make = async (title: string) => (await call("/shared-projects", { space_id: "s1", title, idempotency_key: title, created_by: "alex" })).body;
  const doomed = await make("Doomed"), kept = await make("Kept");
  const as = (actor: string) => `?space_id=s1&actor_id=${actor}`;
  const at = (project: string, what: string, actor = "alex") => call(`/shared-projects/${project}/${what}${as(actor)}`, { tenant_id: "t" });
  for (const project of [doomed, kept]) objects.add(`spaces/s1/groups/${project.thread_id}/workspace/note.md`);
  return { storage, space, objects, call, at, doomed, kept };
}

describe("P24.18 deleting a shared Project", () => {
  it("asks the owner to archive first, and can be taken back inside 30 days", async () => {
    const { at, doomed } = await setup();
    expect((await at(doomed.id, "deletion")).body.error_code).toBe("not_archived");
    await at(doomed.id, "archive");
    expect((await at(doomed.id, "deletion", "sam")).status).toBe(404);
    const made = await at(doomed.id, "deletion");
    expect(made.status).toBe(200);
    expect(Date.parse(made.body.deletes_after) - Date.now()).toBeGreaterThan(29 * DAY);
    expect((await at(doomed.id, "restore")).body.status).toBe("active");
  });

  it("erases only that Project's files and chat once due, and not while held", async () => {
    const { storage, space, objects, at, doomed, kept } = await setup();
    await at(doomed.id, "archive");
    await at(doomed.id, "deletion");
    await space.alarm();
    expect(objects.size).toBe(2); // not yet due
    storage.sql.exec("UPDATE project_deletion_tombstones SET erase_after = '2000-01-01T00:00:00.000Z'");
    storage.sql.exec(`INSERT INTO project_memory_holds(project_id,reason,actor_id,created_at) VALUES('${doomed.id}','case','admin','2026-01-01')`);
    await space.alarm();
    expect(objects.size).toBe(2);
    storage.sql.exec("DELETE FROM project_memory_holds");
    await space.alarm();
    expect([...objects]).toEqual([`spaces/s1/groups/${kept.thread_id}/workspace/note.md`]);
    expect(queryOne(storage.sql as never, "SELECT title FROM threads WHERE id = ?", doomed.thread_id)).toEqual({ title: "Deleted chat" });
    expect((await at(doomed.id, "restore")).body.error_code).toBe("deleted");
    expect(queryAll<{ name: string }>(storage.sql as never, "SELECT name FROM projects WHERE id = ?", kept.id)).toEqual([{ name: "Kept" }]);
  });
});

describe("P24.18 archiving", () => {
  it("takes the open chat and files from members, not from the owner", async () => {
    const { space, call, at, doomed } = await setup();
    await call("/sessions", { id: "sess", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: doomed.thread_id });
    const invited = (await call(`/shared-projects/${doomed.id}/invitations?space_id=s1&actor_id=alex`, { principal_type: "human", principal_id: "sam" })).body;
    await call(`/shared-projects/${doomed.id}/memberships/${invited.id}/accept?space_id=s1&actor_id=sam`, { revision: 1 });
    const read = async (who: string) => (await space.fetch(new Request("https://space/sessions/sess/messages", { headers: { "x-naelao-user-id": who } }))).status;
    expect([await read("sam"), await read("alex")]).toEqual([200, 200]);
    await at(doomed.id, "archive");
    expect([await read("sam"), await read("alex")]).toEqual([404, 200]);
    expect((await space.fetch(new Request(`https://space/shared-projects/${doomed.id}/files-access?space_id=s1&actor_id=sam`))).status).toBe(404);
  });
});
