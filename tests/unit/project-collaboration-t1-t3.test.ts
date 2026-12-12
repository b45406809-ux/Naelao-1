import { describe, it, expect } from "vitest";
import { SpaceDO } from "../../workers/spaces/src/do/SpaceDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

// §A1.17 Phase T1 (project visibility + real membership ACL) and T3 (hybrid thread locking,
// hard half) — both implemented entirely inside SpaceDO. T2 (@mention per-thread-agent
// addressing) is covered separately in project-mention-dispatch.test.ts.

function makeSpaceDO(): SpaceDO {
  const ctx = { storage: createDOStorage() };
  return new SpaceDO(ctx as never, { PLATFORM_SECRET: "test-secret" } as never);
}

async function call(doInstance: SpaceDO, path: string, method: string, body?: unknown): Promise<{ status: number; json: any }> {
  const resp = await doInstance.fetch(
    new Request(`http://space-do${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  );
  const json = await resp.json().catch(() => null);
  return { status: resp.status, json };
}

describe("Project visibility + membership (§A1.17 Phase T1)", () => {
  it("a private project is only visible to its creator, not another space member", async () => {
    const doInstance = makeSpaceDO();
    await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Secret Plans", visibility: "private", created_by: "alice" });

    const aliceView = await call(doInstance, "/projects?space_id=space-1&viewer_id=alice", "GET");
    expect(aliceView.json.data).toHaveLength(1);

    const bobView = await call(doInstance, "/projects?space_id=space-1&viewer_id=bob", "GET");
    expect(bobView.json.data).toHaveLength(0);
  });

  it("public visibility is retired (D03.W3b): create with public is refused, and a new bot is private by default", async () => {
    const doInstance = makeSpaceDO();
    const refused = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Team Docs", visibility: "public", created_by: "alice" });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error_code: "visibility_retired" });

    await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Team Docs", created_by: "alice" });
    const bobView = await call(doInstance, "/projects?space_id=space-1&viewer_id=bob", "GET");
    expect(bobView.json.data).toHaveLength(0);
  });

  it("without a viewer or manager flag, private bots are not listed; the manager listing still returns them", async () => {
    const doInstance = makeSpaceDO();
    await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Private One", created_by: "alice" });
    const anonymous = await call(doInstance, "/projects?space_id=space-1", "GET");
    expect(anonymous.json.data).toHaveLength(0);
    const manager = await call(doInstance, "/projects?space_id=space-1&space_manager=1", "GET");
    expect(manager.json.data).toHaveLength(1);
  });

  it("the space owner/admin can see a private project even without being a project_member", async () => {
    const doInstance = makeSpaceDO();
    // A call triggers ensureInit()'s migrations before we reach into the DO's own SQLite directly.
    await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Hidden", created_by: "alice" });

    // Register carol as the space's owner directly via space_members (mirrors what the members
    // route would do in production).
    const sql = (doInstance as unknown as { ctx: { storage: { sql: { exec: (q: string, ...p: unknown[]) => unknown } } } }).ctx.storage.sql;
    sql.exec("INSERT INTO space_members (space_id, user_id, role) VALUES (?, ?, 'owner')", "space-1", "carol");

    const carolView = await call(doInstance, "/projects?space_id=space-1&viewer_id=carol", "GET");
    expect(carolView.json.data).toHaveLength(1);
  });

  it("project member writes are retired (D03.W3): add and remove return 410, and the list shows only the owner", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Shared", visibility: "private", created_by: "alice" });
    const projectId = created.json.id;

    const added = await call(doInstance, `/projects/${projectId}/members`, "POST", { user_id: "dave", role: "viewer" });
    expect(added.status).toBe(410);
    expect(added.json).toMatchObject({ error_code: "project_membership_retired" });

    const listed = await call(doInstance, `/projects/${projectId}/members`, "GET");
    expect(listed.json.data.map((m: { user_id: string; role: string }) => `${m.user_id}:${m.role}`)).toEqual(["alice:owner"]);

    // dave was never added, so the private project stays hidden from him.
    const daveView = await call(doInstance, `/projects?space_id=space-1&viewer_id=dave`, "GET");
    expect(daveView.json.data).toHaveLength(0);

    const removed = await call(doInstance, `/projects/${projectId}/members/alice`, "DELETE");
    expect(removed.status).toBe(410);
    const aliceView = await call(doInstance, `/projects?space_id=space-1&viewer_id=alice`, "GET");
    expect(aliceView.json.data).toHaveLength(1);
  });

  it("refuses a member write for any role, including an unknown one, with 410", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "P1" });
    const added = await call(doInstance, `/projects/${created.json.id}/members`, "POST", { user_id: "x", role: "superadmin" });
    expect(added.status).toBe(410);
  });

  it("a PATCH cannot make a bot public, and moving it to private keeps it hidden from other members", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Toggle", created_by: "alice" });
    const refused = await call(doInstance, `/projects/${created.json.id}`, "PATCH", { visibility: "public" });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error_code: "visibility_retired" });

    const toPrivate = await call(doInstance, `/projects/${created.json.id}`, "PATCH", { visibility: "private" });
    expect(toPrivate.status).toBe(200);
    const bobView = await call(doInstance, "/projects?space_id=space-1&viewer_id=bob", "GET");
    expect(bobView.json.data).toHaveLength(0);
  });
});

describe("Hybrid thread locking — exclusive mode (§A1.17 Phase T3)", () => {
  it("with exclusive_mode off (default), activation always succeeds and never blocks a second thread", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Loose" });
    const projectId = created.json.id;

    const first = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });
    expect(first.json).toEqual({ exclusive_mode: false, activated: true, thread_id: "thread-a" });

    const second = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-b" });
    expect(second.status).toBe(200);
    expect(second.json.activated).toBe(true);
  });

  it("with exclusive_mode on, a second thread is rejected 409 while the first is active", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Strict" });
    const projectId = created.json.id;
    await call(doInstance, `/projects/${projectId}`, "PATCH", { exclusive_mode: true });

    const first = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });
    expect(first.json.activated).toBe(true);

    const second = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-b" });
    expect(second.status).toBe(409);
    expect(second.json.active_thread_id).toBe("thread-a");
  });

  it("re-activating the SAME already-active thread succeeds (not a conflict with itself)", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Strict2" });
    const projectId = created.json.id;
    await call(doInstance, `/projects/${projectId}`, "PATCH", { exclusive_mode: true });
    await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });

    const again = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });
    expect(again.status).toBe(200);
  });

  it("take_over explicitly reassigns the lock — never a permanent deadlock", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "Strict3" });
    const projectId = created.json.id;
    await call(doInstance, `/projects/${projectId}`, "PATCH", { exclusive_mode: true });
    await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });

    const takeover = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-b", take_over: true });
    expect(takeover.status).toBe(200);
    expect(takeover.json.thread_id).toBe("thread-b");

    // Now thread-a is locked out until it takes over back.
    const blocked = await call(doInstance, `/projects/${projectId}/activate-thread`, "POST", { thread_id: "thread-a" });
    expect(blocked.status).toBe(409);
  });

  it("rejects activation with no thread_id", async () => {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/projects", "POST", { space_id: "space-1", name: "P" });
    const res = await call(doInstance, `/projects/${created.json.id}/activate-thread`, "POST", {});
    expect(res.status).toBe(400);
  });

  it("returns not_found for an unknown project", async () => {
    const doInstance = makeSpaceDO();
    const res = await call(doInstance, `/projects/does-not-exist/activate-thread`, "POST", { thread_id: "t1" });
    expect(res.status).toBe(404);
  });
});
