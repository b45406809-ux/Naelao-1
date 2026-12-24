import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.10: a bot's installed extension runs in a shared Project it joined.
async function setup(capabilities: string[] = ["group.read", "group.post", "group.members"], preset = "read_only", target?: string) {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('helper','s1','Helper','private','active','helper-agent','alex')");
  const call = (path: string, body?: unknown) => space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
  const made = await (await call("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" })).json() as { id: string; thread_id: string };
  const base = `/shared-projects/${made.id}`, as = "?space_id=s1&actor_id=alex";
  const invited = await (await call(`${base}/invitations${as}`, { principal_type: "bot", principal_id: "helper", preset, ...(target ? { target } : {}) })).json() as { id: string };
  await call(`${base}/memberships/${invited.id}/accept${as}`, { revision: 1 });
  await call("/sessions", { id: "sess", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: made.thread_id });
  const manifest = JSON.stringify({ id: "ext_helper", type: "extension", capabilityRequirements: capabilities });
  storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES('ext_helper',?,'p','now','now')", manifest);
  storage.sql.exec("INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at) VALUES('ext_helper','1.0.0',?,?,'sig','p','now')", manifest, "a".repeat(64));
  storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,scope,owner_key,installed_by,status,installed_at,removed_at,release_version)
    VALUES('inst','ext_helper','t','s1','helper','PROJECT_BOUND','alex','alex','active','now',NULL,'1.0.0')`);
  const ids = { tenant_id: "t", space_id: "s1", installation_id: "inst" };
  const resolve = (capability: string) => call(`/groups/${made.thread_id}/extension-authority`, { ...ids, capability });
  const effect = (operation: string, key: string, content?: string) => call(`/groups/${made.thread_id}/extension-effect`,
    { ...ids, capability: operation, operation, idempotency_key: key, ...(content ? { content } : {}) });
  const write = (path: string) => call(`/groups/${made.thread_id}/extension-authority`, { ...ids, capability: "group.write_file", path });
  return { write, storage, call, resolve, effect, base, as, membership: invited.id };
}

describe("P24.10 a bot's extension in a shared Project", () => {
  it("runs a declared operation once, and names only the bots", async () => {
    const { resolve, effect } = await setup();
    expect((await resolve("group.read")).status).toBe(200);
    expect((await effect("group.post", "run:1", "done")).status).toBe(200);
    expect(await (await effect("group.post", "run:1", "done")).json()).toMatchObject({ deduplicated: true, author_id: "helper-agent" });
    expect(JSON.stringify(await (await effect("group.members", "run:2")).json())).toContain('"bot_id":"helper"');
    expect(JSON.stringify(await (await effect("group.members", "run:3")).json())).not.toContain("alex");
  });

  it("refuses an undeclared operation", async () => {
    const { resolve, effect } = await setup(["group.read"]);
    expect((await resolve("group.post")).status).toBe(403);
    expect((await effect("group.post", "run:1", "no")).status).toBe(403);
  });

  it("stops when the bot leaves, is paused, or the Project is archived", async () => {
    const paused = await setup();
    paused.storage.sql.exec("UPDATE projects SET bot_paused=1 WHERE id='helper'");
    expect((await paused.resolve("group.read")).status).toBe(404);
    const archived = await setup();
    await archived.call(`${archived.base}/archive${archived.as}`, {});
    expect((await archived.resolve("group.read")).status).toBe(404);
    const removed = await setup();
    await removed.call(`${removed.base}/memberships/${removed.membership}/remove${removed.as}`, { revision: 2 });
    expect((await removed.effect("group.post", "run:9", "late")).status).toBe(404);
  });

  it("adds a file only as far as the bot's grant goes", async () => {
    const caps = ["group.write_file"];
    expect((await (await setup(caps)).write("notes.md")).status).toBe(403);
    expect((await (await setup(caps, "shared_files")).write("notes.md")).status).toBe(200);
    const named = await setup(caps, "edit_named_target", "report.md");
    expect((await named.write("report.md")).status).toBe(200);
    expect((await named.write("other.md")).status).toBe(403);
  });
});
