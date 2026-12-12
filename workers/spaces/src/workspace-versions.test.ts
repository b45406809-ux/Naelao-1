import { describe, expect, it, vi } from "vitest";
import { parseWorkspaceHistoryQuery, serveWorkspaceHistory } from "./workspace-versions.js";

const q = (init: Record<string, string>) => new URLSearchParams(init);

describe("parseWorkspaceHistoryQuery", () => {
  it("requires a path and defaults branch and limit", () => {
    const parsed = parseWorkspaceHistoryQuery(q({ path: "reports/q3.md" }));
    expect(parsed).toEqual({ ok: true, query: { branch: "main", path: "reports/q3.md", limit: 50 } });
  });

  it("rejects a missing path", () => {
    expect(parseWorkspaceHistoryQuery(q({}))).toMatchObject({ ok: false, status: 400, error_code: "invalid_history_query" });
  });

  it.each([
    ["absolute path", "/etc/passwd"],
    ["traversal", "reports/../secrets/key"],
    ["NUL byte", "a\0b"],
  ])("rejects a %s", (_label, path) => {
    expect(parseWorkspaceHistoryQuery(q({ path }))).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects a branch with traversal", () => {
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", branch: "x/../main" }))).toMatchObject({ ok: false, status: 400 });
  });

  it("caps limit at 100 and rejects non-positive limits", () => {
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", limit: "101" }))).toMatchObject({ ok: false });
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", limit: "0" }))).toMatchObject({ ok: false });
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", limit: "100" }))).toMatchObject({ ok: true });
  });

  it("rejects a cursor that is not a non-negative integer", () => {
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", afterRevision: "-1" }))).toMatchObject({ ok: false, error_code: "invalid_history_cursor" });
    expect(parseWorkspaceHistoryQuery(q({ path: "a.md", afterRevision: "1.5" }))).toMatchObject({ ok: false });
  });
});

describe("serveWorkspaceHistory", () => {
  it("returns 404 without calling the coordinator when the flag is off", async () => {
    const fetchHistory = vi.fn();
    const response = await serveWorkspaceHistory(q({ path: "a.md" }), { enabled: false, fetchHistory });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error_code: "workspace_versions_disabled" });
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it("returns the query error before calling the coordinator", async () => {
    const fetchHistory = vi.fn();
    const response = await serveWorkspaceHistory(q({}), { enabled: true, fetchHistory });
    expect(response.status).toBe(400);
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it("forwards the parsed query to the coordinator and passes the body through", async () => {
    const fetchHistory = vi.fn(async () => new Response(JSON.stringify({ revisions: [{ revision: 3 }] }), { status: 200 }));
    const response = await serveWorkspaceHistory(q({ path: "a.md", afterRevision: "2", limit: "10" }), { enabled: true, fetchHistory });
    expect(fetchHistory).toHaveBeenCalledWith({ branch: "main", path: "a.md", afterRevision: 2, limit: 10 });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ revisions: [{ revision: 3 }] });
  });

  it("maps a coordinator 404 (no canonical head, i.e. a legacy project) to 409 workspace_versions_unavailable", async () => {
    const fetchHistory = async () => new Response(JSON.stringify({ error_code: "workspace_not_found" }), { status: 404 });
    const response = await serveWorkspaceHistory(q({ path: "a.md" }), { enabled: true, fetchHistory });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error_code: "workspace_versions_unavailable" });
  });

  it("passes coordinator errors such as history_truncated through unchanged", async () => {
    const fetchHistory = async () => new Response(JSON.stringify({ error_code: "history_truncated" }), { status: 410 });
    const response = await serveWorkspaceHistory(q({ path: "a.md", afterRevision: "1" }), { enabled: true, fetchHistory });
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error_code: "history_truncated" });
  });
});
