import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "group-extension-test" } as never);
  for (const [id, owner] of [["host", "host-owner"], ["guest", "guest-owner"]]) {
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status,default_agent_id,created_by) VALUES(?,'space-1',?,'active',?,?)", id, id, `${id}-agent`, owner);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-1',?,'member')", owner);
  }
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

describe("group extension authority", () => {
  it("derives bot and owner authority from a signed, active installation and rechecks group membership", async () => {
    const { call, storage } = setup();
    const groupResponse = await call("POST", "/groups", { space_id: "space-1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const group = await groupResponse.json() as { thread: { id: string } };
    const threadId = group.thread.id;
    const invitation = await call("POST", `/groups/${threadId}/invites`, {
      actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "read_only",
    });
    const invitationData = await invitation.json() as { data: { id: string } };
    expect((await call("POST", `/group-invitations/${invitationData.data.id}/accept`, { actor_user_id: "guest-owner" })).status).toBe(200);
    const sessionId = "group-session";
    storage.sql.exec(`INSERT INTO sessions(id,space_id,tenant_id,status,created_at,updated_at) VALUES(?,'space-1','tenant-1','active','now','now')`, sessionId);
    storage.sql.exec("UPDATE threads SET session_id=? WHERE id=?", sessionId, threadId);

    const manifestJson = JSON.stringify({ id: "ext_group_helper", type: "extension", capabilityRequirements: ["group.read", "group.members"] });
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES('ext_group_helper',?,'publisher','now','now')", manifestJson);
    storage.sql.exec(`INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at)
      VALUES('ext_group_helper','1.0.0',?,?,'host-signature','publisher','now')`, manifestJson, "a".repeat(64));
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,scope,owner_key,installed_by,status,installed_at,removed_at,release_version)
      VALUES('guest-install','ext_group_helper','tenant-1','space-1','guest','PROJECT_BOUND','guest-owner','guest-owner','active','now',NULL,'1.0.0')`);

    const resolve = (capability: string, installationId = "guest-install", extra: Record<string, unknown> = {}) => call("POST", `/groups/${threadId}/extension-authority`, {
      tenant_id: "tenant-1", space_id: "space-1", installation_id: installationId, capability,
      bot_id: "host", owner_user_id: "host-owner", accepted_preset: "full", ...extra,
    });
    const allowed = await resolve("group.read");
    expect(allowed.status).toBe(200);
    const allowedBody = await allowed.json();
    expect(allowedBody).toMatchObject({ data: { tenant_id: "tenant-1", space_id: "space-1", group_thread_id: threadId,
      session_id: sessionId, bot_id: "guest", installation_id: "guest-install", extension_id: "ext_group_helper",
      installation_generation: 1, role: "guest", accepted_preset: "read_only", capability: "group.read" } });
    expect(JSON.stringify(allowedBody)).not.toContain("guest-owner");
    expect((await resolve("group.post")).status).toBe(403);
    expect((await resolve("group.read", "missing-install")).status).toBe(404);

    storage.sql.exec("DELETE FROM space_members WHERE space_id='space-1' AND user_id='guest-owner'");
    expect((await resolve("group.read")).status).toBe(404);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-1','guest-owner','member')");
    storage.sql.exec("DELETE FROM space_members WHERE space_id='space-1' AND user_id='host-owner'");
    expect((await resolve("group.read")).status).toBe(404);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-1','host-owner','member')");

    storage.sql.exec("UPDATE extension_instances SET status='removed',removed_at='now' WHERE instance_id='guest-install'");
    expect((await resolve("group.read")).status).toBe(404);
    storage.sql.exec("UPDATE extension_instances SET status='active',removed_at=NULL WHERE instance_id='guest-install'");
    storage.sql.exec("UPDATE bot_group_memberships SET status='removed',removed_at='now' WHERE group_thread_id=? AND member_bot_id='guest'", threadId);
    expect((await resolve("group.read")).status).toBe(404);
  });

  it("fails closed when the group chat has no linked session", async () => {
    const { call, storage } = setup();
    const groupResponse = await call("POST", "/groups", { space_id: "space-1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const group = await groupResponse.json() as { thread: { id: string } };
    const invitation = await call("POST", `/groups/${group.thread.id}/invites`, { actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "full" });
    const invitationData = await invitation.json() as { data: { id: string } };
    await call("POST", `/group-invitations/${invitationData.data.id}/accept`, { actor_user_id: "guest-owner" });
    const manifestJson = JSON.stringify({ id: "ext_group_helper", type: "extension", capabilityRequirements: ["group.read"] });
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES('ext_group_helper',?,'publisher','now','now')", manifestJson);
    storage.sql.exec(`INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at)
      VALUES('ext_group_helper','1.0.0',?,?,'host-signature','publisher','now')`, manifestJson, "a".repeat(64));
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,scope,owner_key,installed_by,status,installed_at,removed_at,release_version)
      VALUES('guest-install','ext_group_helper','tenant-1','space-1','guest','PROJECT_BOUND','guest-owner','guest-owner','active','now',NULL,'1.0.0')`);
    expect((await call("POST", `/groups/${group.thread.id}/extension-authority`, {
      tenant_id: "tenant-1", space_id: "space-1", installation_id: "guest-install", capability: "group.read",
    })).status).toBe(404);
  });
});
