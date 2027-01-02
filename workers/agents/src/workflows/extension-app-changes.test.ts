import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { requestExtensionChange, runExtensionChange, type ChangeHost, type ChangeRow } from "./extension-app-changes.js";

const manifest = { bundle: { apps: [{ id: "mail", app: "gmail", actions: [], changes: ["GMAIL_SEND_EMAIL"] }] } };

function world() {
  const storage = createDOStorage();
  storage.sql.exec(readFileSync(new URL("../../../../infra/migrations/0393_extension_app_changes.sql", import.meta.url), "utf8"));
  storage.sql.exec("CREATE TABLE audit_log(tenant_id TEXT, resource_type TEXT, resource_id TEXT, event_type TEXT)");
  storage.sql.exec("CREATE TABLE mcp_servers(id TEXT, tenant_id TEXT, space_id TEXT, name TEXT, app TEXT, connected_by TEXT, connector_provider TEXT)");
  storage.sql.exec("INSERT INTO mcp_servers VALUES(?,?,?,?,?,?,?)", "server-1", "t", "s", "gmail", "gmail", "owner", "composio");
  storage.sql.exec("CREATE TABLE space_members(space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT)");
  storage.sql.exec("INSERT INTO space_members VALUES(?,?,?,?,NULL)", "s", "t", "owner", "owner");
  const db = { prepare: (query: string) => ({ bind: (...values: unknown[]) => {
    const run = () => storage.sql.exec(query, ...values);
    return { run: async () => ({ meta: { changes: run().changes ?? 0 } }), first: async () => run().toArray()[0] ?? null,
      all: async () => ({ results: run().toArray() }) };
  } }) } as unknown as D1Database;
  const bucket = { get: async () => ({ json: async () => ({ entries: { mail: { serverId: "server-1", app: "gmail", connectedBy: "owner", boundBy: "owner" } } }) }) } as unknown as R2Bucket;
  const call = vi.fn(async () => ({ ok: true }));
  const host: ChangeHost = { env: { tenantId: "t", spaceId: "s" } as ChangeHost["env"], db, bucket, call };
  const decided: Record<string, string> = {};
  const ask = vi.fn(async () => "approval-1");
  const request = (key: string, extra: Record<string, unknown> = {}) => requestExtensionChange(host, { installationId: "inst", projectId: "p",
    manifest, agentId: "a", agentDoId: "do", actorId: "owner", approvalStatus: async id => decided[id], ask,
    params: { app: "mail", action: "GMAIL_SEND_EMAIL", params: { to: "a@b.co" }, summary: "Remind Acme about invoice 7", key, ...extra } });
  const row = (id: string) => storage.sql.exec("SELECT * FROM extension_app_changes WHERE request_id=?", id).toArray()[0] as ChangeRow;
  return { host, call, ask, decided, request, row, storage };
}

describe("an extension's ask to send or change something", () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); });

  it("only waits: nothing is sent, and the same key does not ask twice", async () => {
    const first = await w.request("inv-7");
    expect(first.status).toBe("waiting");
    expect(await w.request("inv-7")).toEqual(first);
    expect(w.ask).toHaveBeenCalledTimes(1);
    expect(w.ask).toHaveBeenCalledWith(expect.objectContaining({ server: "gmail", tool: "GMAIL_SEND_EMAIL", connectedBy: "owner" }));
    expect(w.call).not.toHaveBeenCalled();
  });

  it("runs once after a yes", async () => {
    const { request_id } = await w.request("inv-7");
    const row = w.row(request_id);
    expect(await runExtensionChange(w.host, row, manifest)).toBe("done");
    expect(await runExtensionChange(w.host, row, manifest)).toBe("waiting");
    expect(w.call).toHaveBeenCalledTimes(1);
    expect((await w.request("inv-7")).status).toBe("done");
  });

  it("never repeats a call that got no answer", async () => {
    w.call.mockRejectedValueOnce(new Error("timeout"));
    const { request_id } = await w.request("inv-7");
    expect(await runExtensionChange(w.host, w.row(request_id), manifest)).toBe("unknown");
    await runExtensionChange(w.host, w.row(request_id), manifest);
    expect(w.call).toHaveBeenCalledTimes(1);
  });

  it("reports a no or an unanswered request", async () => {
    await w.request("inv-7");
    w.decided["approval-1"] = "rejected";
    expect((await w.request("inv-7")).status).toBe("declined");
  });

  it("goes without asking only up to the owner's number a day", async () => {
    w.storage.sql.exec("INSERT INTO extension_app_allowances VALUES(?,?,?,?,?,?,?,?)", "t", "s", "inst", "mail", "GMAIL_SEND_EMAIL", 2, "owner", "now");
    expect([(await w.request("1")).status, (await w.request("2")).status, (await w.request("3")).status]).toEqual(["done", "done", "waiting"]);
    expect(w.call).toHaveBeenCalledTimes(2);
    expect(w.ask).toHaveBeenCalledTimes(1);
  });

  it("refuses what the manifest did not declare, and a changed account", async () => {
    await expect(w.request("1", { action: "GMAIL_DELETE_MESSAGE" })).rejects.toThrow("extension_app_change_not_declared");
    await expect(w.request("1", { summary: "" })).rejects.toThrow("summary_required");
    w.storage.sql.exec("UPDATE mcp_servers SET connected_by='someone-else'");
    await expect(w.request("1")).rejects.toThrow("extension_app_account_changed");
  });

  it("asks again next time if the request never reached Approvals", async () => {
    w.ask.mockRejectedValueOnce(new Error("extension_app_change_not_filed"));
    await expect(w.request("inv-7")).rejects.toThrow("not_filed");
    expect((await w.request("inv-7")).status).toBe("waiting");
  });
});
