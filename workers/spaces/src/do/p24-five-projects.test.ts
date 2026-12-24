import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.20, storage level and provider-free: one Bot in five Projects, each with the same note name. Live overlap,
// scheduled work, effects and settlement are not covered here.
describe("P24.20 five Projects, one Bot", () => {
  it("keeps each Project's people, notes and authority to itself", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member'),('s1','bob','member'),('s1','eve','admin')");
    storage.sql.exec(`INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES
      ('helper','s1','Helper','private','active','naelao-agent','alex'),('other','s1','Other','private','active','naelao-agent','bob')`);
    const call = async (path: string, body?: unknown) => {
      const response = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const as = (actor: string) => `?space_id=s1&actor_id=${actor}`;
    const join = async (project: string, principal_type: "human" | "bot", principal_id: string, accepter: string) => {
      const invited = (await call(`/shared-projects/${project}/invitations${as("alex")}`, { principal_type, principal_id, ...(principal_type === "bot" ? { preset: "read_only" } : {}) })).body;
      if (accepter) await call(`/shared-projects/${project}/memberships/${invited.id}/accept${as(accepter)}`, { revision: 1 });
      return invited.id as string;
    };

    const made: Record<string, { id: string; thread_id: string }> = {};
    const helperIn: Record<string, string> = {};
    for (const name of ["A", "B", "C", "D", "E"]) {
      made[name] = (await call("/shared-projects", { space_id: "s1", title: name, idempotency_key: name, created_by: "alex" })).body as never;
      helperIn[name] = await join(made[name]!.id, "bot", "helper", "alex");
      await call(`/projects/${made[name]!.id}/memory/facts?role_rank=0&shared_run=1`, { entity: "code word", relation: "note", attribute: `marker-${name}` });
    }
    const samInA = await join(made.A!.id, "human", "sam", "sam");
    await join(made.B!.id, "bot", "other", ""); // bob never accepts

    const listed = async (viewer: string) => ((await call(`/shared-projects?space_id=s1&viewer_id=${viewer}`)).body.data as Array<{ title: string }>).map((p) => p.title).sort();
    expect(await listed("alex")).toEqual(["A", "B", "C", "D", "E"]);
    expect(await listed("sam")).toEqual(["A"]);
    expect(await listed("eve")).toEqual([]); // a Space admin is not a member

    const may = async (actor: string, name: string, bot_id = "helper", thread = made[name]!.thread_id) =>
      (await call(`/shared-projects/${made[name]!.id}/run-authority${as(actor)}`, { bot_id, thread_id: thread })).status;
    for (const name of Object.keys(made)) {
      expect(await may("alex", name), name).toBe(200);
      expect(await may("sam", name), name).toBe(name === "A" ? 200 : 404);
      expect(await may("eve", name), name).toBe(404);
      const notes = (await call(`/projects/${made[name]!.id}/memory/facts?q=&list=true&role_rank=0&shared_run=1`)).body.data as Array<{ attribute: string }>;
      expect(notes.map((note) => note.attribute), name).toEqual([`marker-${name}`]);
    }
    expect(await may("alex", "B", "other")).toBe(404); // still pending
    expect(await may("alex", "A", "helper", made.B!.thread_id)).toBe(404); // another Project's chat

    // Archive B, take the Bot out of C, take Sam out of A: only those are refused.
    expect((await call(`/shared-projects/${made.B!.id}/archive${as("alex")}`, {})).status).toBe(200);
    expect((await call(`/shared-projects/${made.C!.id}/memberships/${helperIn.C}/remove${as("alex")}`, { revision: 2 })).status).toBe(200);
    expect((await call(`/shared-projects/${made.A!.id}/memberships/${samInA}/remove${as("alex")}`, { revision: 2 })).status).toBe(200);
    expect([await may("alex", "A"), await may("alex", "B"), await may("alex", "C"), await may("alex", "D"), await may("alex", "E"), await may("sam", "A")])
      .toEqual([200, 404, 404, 200, 200, 404]);
    expect((await call(`/threads/${made.A!.thread_id}?viewer_id=sam`)).status).toBe(404);

    // Pausing the Bot stops it everywhere it is still a member.
    storage.sql.exec("UPDATE projects SET bot_paused=1 WHERE id='helper'");
    expect([await may("alex", "A"), await may("alex", "D")]).toEqual([423, 423]);
  });
});
