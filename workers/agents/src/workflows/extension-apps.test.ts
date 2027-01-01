import { describe, expect, it, vi } from "vitest";
import { callExtensionApp, checkExtensionApp } from "./extension-apps.js";

const row = { id: "srv1", name: "gmail-2", app: "gmail", connected_by: "ana", connector_provider: "composio" };
const tools = [{ slug: "GMAIL_FETCH_EMAILS", tags: ["readOnlyHint"] }, { slug: "GMAIL_SEND_EMAIL", tags: ["readOnlyHint"] }, { slug: "GMAIL_LOOKUP", tags: [] }];
const database = (server: object | null, left = false) => ({ prepare: (sql: string) => ({ bind: () => ({ first: async () =>
  sql.includes("mcp_servers") ? server : sql.includes("audit_log") ? (left ? { 1: 1 } : null) : null }) }) }) as unknown as D1Database;
const env = () => ({ tenantId: "t", spaceId: "s", agentId: "a", platformSecret: "secret", privateConnectionUser: "ana",
  mcpHubWorker: { fetch: vi.fn(async (request: Request) => { expect(request.headers.get("x-naelao-private-user")).toBeNull(); return Response.json({ tools }); }) } }) as never;

describe("an extension's connected accounts", () => {
  it("accepts only an account of the named app that offers every action as a read", async () => {
    const installEnv = () => ({ ...(env() as object), privateConnectionUser: undefined }) as never;
    const at = (actions: string[], server: object | null = row) => checkExtensionApp(installEnv(), database(server), { serverId: "srv1", app: "gmail", actions });
    expect(await at(["GMAIL_FETCH_EMAILS"])).toEqual({ ok: true, connectedBy: "ana" });
    expect(await at(["GMAIL_FETCH_EMAILS", "GMAIL_GET_THREAD"])).toMatchObject({ ok: false, error_code: "extension_app_actions_missing", missing: ["GMAIL_GET_THREAD"] });
    expect(await at(["GMAIL_SEND_EMAIL", "GMAIL_LOOKUP"])).toMatchObject({ ok: false, error_code: "extension_app_actions_not_read_only", missing: ["GMAIL_SEND_EMAIL", "GMAIL_LOOKUP"] });
    expect(await at(["GMAIL_FETCH_EMAILS"], { ...row, app: "slack" })).toMatchObject({ error_code: "extension_app_account_mismatch" });
    expect(await at(["GMAIL_FETCH_EMAILS"], null)).toMatchObject({ error_code: "extension_app_account_mismatch" });
  });

  it("calls only a declared read on the account that was picked, and stops when it changed", async () => {
    const manifest = { bundle: { apps: [{ id: "mail", app: "gmail", actions: ["GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL"] }] } };
    const bucket = { get: async () => ({ json: async () => ({ entries: { mail: { serverId: "srv1", app: "gmail", connectedBy: "ana", boundBy: "ana" } } }) }) } as unknown as R2Bucket;
    const call = vi.fn(async () => ({ ok: true }));
    const run = (input: { entryId?: string; action?: string; server?: object | null; left?: boolean; bucket?: R2Bucket }) => callExtensionApp({
      env: env(), db: database(input.server === undefined ? row : input.server, input.left), bucket: input.bucket ?? bucket, installationId: "i1", manifest,
      entryId: input.entryId ?? "mail", action: input.action ?? "GMAIL_FETCH_EMAILS", params: { query: "invoice" }, call });
    await expect(run({ action: "GMAIL_LOOKUP" })).rejects.toThrow("extension_app_action_not_declared");
    await expect(run({ entryId: "other" })).rejects.toThrow("extension_app_action_not_declared");
    await expect(run({ action: "GMAIL_SEND_EMAIL" })).rejects.toThrow("extension_app_action_not_read_only");
    await expect(run({ server: null })).rejects.toThrow("extension_app_account_changed");
    await expect(run({ server: { ...row, connected_by: "ben" } })).rejects.toThrow("extension_app_account_changed");
    await expect(run({ left: true })).rejects.toThrow("extension_app_binder_left");
    await expect(run({ bucket: { get: async () => null } as unknown as R2Bucket })).rejects.toThrow("extension_app_not_connected");
    expect(call).not.toHaveBeenCalled();
    await run({});
    expect(call).toHaveBeenCalledWith({ server: "gmail-2", tool: "GMAIL_FETCH_EMAILS", params: { query: "invoice" } });
  });
});
