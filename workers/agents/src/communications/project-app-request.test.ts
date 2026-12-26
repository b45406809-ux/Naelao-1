import { describe, expect, it, vi } from "vitest";
import { projectAppRequest } from "./project-app-request.js";

const connections = [{ app: "gmail", connection_id: "ca_project" }];

describe("a Project's connected accounts", () => {
  it("lists apps without showing the account id", async () => {
    expect(await projectAppRequest(connections, vi.fn(), { op: "list" })).toEqual({ apps: ["gmail"] });
  });

  it("runs an action on the Project's own account", async () => {
    const hub = vi.fn(async () => Response.json({ result: { ok: 1 } }));
    expect(await projectAppRequest(connections, hub, { op: "call", app: "Gmail", tool: "GMAIL_FETCH_EMAILS", arguments: { max: 1 } })).toEqual({ result: { ok: 1 } });
    expect(hub).toHaveBeenCalledWith("/connectors/composio/execute", { method: "POST", body: { connection_id: "ca_project", action: "GMAIL_FETCH_EMAILS", arguments: { max: 1 } } });
  });

  it("refuses an app that is not connected, and another app's action, before anything leaves", async () => {
    const hub = vi.fn();
    await expect(projectAppRequest(connections, hub, { op: "call", app: "notion", tool: "NOTION_SEARCH", arguments: {} })).rejects.toThrow(/not connected for this Project/);
    await expect(projectAppRequest(connections, hub, { op: "call", app: "gmail", tool: "NOTION_SEARCH", arguments: {} })).rejects.toThrow(/not a gmail action/);
    expect(hub).not.toHaveBeenCalled();
  });
});
