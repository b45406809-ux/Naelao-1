import { describe, expect, it } from "vitest";
import { BrowserSessionDO } from "./BrowserSessionDO.js";
import type { BrowserSessionRecord } from "./browser-session-state.js";

function harness(initial?: BrowserSessionRecord, projectErasing = false, spacesWorker?: { fetch(request: Request): Promise<Response> }) {
  const values = new Map<string, unknown>();
  const statements: string[] = [];
  if (initial) values.set("browser-session", initial);
  const database = { prepare(sql: string) {
    statements.push(sql);
    return { bind() { return {
      async first<T>() { return (projectErasing && sql.includes("workspace_erasure_tombstones") ? { status: "cleaning" } : null) as T | null; },
      async run() { return { meta: { changes: 1 } }; },
    }; } };
  } };
  const storage = {
    async get<T>(key: string) { return values.get(key) as T | undefined; },
    async put<T>(key: string, value: T) { values.set(key, value); },
    async delete(key: string | string[]) { for (const item of Array.isArray(key) ? key : [key]) values.delete(item); },
    async deleteAll() { values.clear(); },
    async transaction<T>(callback: (storage: { get<T>(key: string): Promise<T | undefined>; put<T>(key: string, value: T): Promise<void> }) => Promise<T>) { return callback(storage); },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  return { instance: new BrowserSessionDO({ storage } as never, { ENVIRONMENT: "test", PLATFORM_SECRET: "test", PLATFORM_DB: database, SPACES_WORKER: spacesWorker } as never), values, statements };
}

const scope = {
  tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "assistant",
  runId: "run-a", sessionId: "session-a", expiresAt: Date.now() + 60_000,
  authorizedOrigins: ["https://example.com"], authorizedActions: [], maxTier: 4 as const,
};

function request(path: string, requestScope: typeof scope) {
  return new Request(`http://browser/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: requestScope }),
  });
}

const projectScope = { ...scope, projectId: "project-a" };

describe("BrowserSessionDO authorization edge cases", () => {
  it("reports provider unavailability with a bounded retry hint", async () => {
    const spacesWorker = { fetch: async () => Response.json({ data: [{ user_id: scope.actorId, role: "member" }] }) };
    const { instance } = harness(undefined, false, spacesWorker);
    const response = await instance.fetch(request("navigate", scope));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(await response.json()).toMatchObject({ error_code: "browser_provider_unavailable" });
  });

  it("closes an idle session when its durable alarm fires", async () => {
    const record: BrowserSessionRecord = { scope, status: "open", engine: "kitesurf", url: "https://example.com", actions: 0, screenshots: [], lastUsedAt: Date.now() };
    const { instance, values } = harness(record);
    await instance.alarm();
    expect([...values.keys()]).toEqual(["closed"]);
    expect(values.get("closed")).toBe(true);
  });

  it("rejects malformed scope before consulting browser or membership providers", async () => {
    const { instance } = harness();
    const response = await instance.fetch(new Request("http://browser/navigate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: { ...scope, expiresAt: -1 } }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "browser_scope_invalid" });
  });

  it("does not let a different actor close an existing browser session", async () => {
    const record: BrowserSessionRecord = { scope, status: "open", engine: "kitesurf", url: "https://example.com", actions: 0, screenshots: [], lastUsedAt: Date.now() };
    const { instance, values } = harness(record);
    const response = await instance.fetch(request("cancel", { ...scope, actorId: "member-b" }));
    expect(response.status).toBe(404);
    expect(values.get("browser-session")).toMatchObject({ status: "open", scope: { actorId: "member-a" } });
  });

  it("erases session observations and action records on close while retaining a non-sensitive tombstone", async () => {
    const record: BrowserSessionRecord = { scope, status: "open", engine: "kitesurf", url: "https://example.com", actions: 1,
      screenshots: [], lastUsedAt: Date.now(), observation: { schema: 1, sessionId: scope.sessionId, revision: "rev-a", engine: "kitesurf",
        url: "https://example.com", title: "private title", text: "private page contents", elements: [], untrusted: true,
        capturedAt: Date.now(), expiresAt: Date.now() + 60_000, features: { interactive: false, pixelAccurate: false, persistentLogin: false } } };
    const { instance, values } = harness(record);
    values.set("action:action-a", { status: "committed", result: record.observation });
    const response = await instance.fetch(request("cancel", scope));
    expect(response.status).toBe(200);
    expect([...values.keys()]).toEqual(["closed"]);
    expect(JSON.stringify([...values.values()])).not.toContain("private page contents");
  });

  it("blocks project browser activity after erasure without recreating its session registry entry", async () => {
    const { instance, statements } = harness(undefined, true);
    const response = await instance.fetch(request("navigate", projectScope));
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ error_code: "workspace_project_erased" });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain("workspace_erasure_tombstones");
  });

  it("allows cleanup cancellation through an erasure tombstone without registering new activity", async () => {
    const record: BrowserSessionRecord = { scope: projectScope, status: "open", engine: "kitesurf", url: "https://example.com", actions: 0, screenshots: [], lastUsedAt: Date.now() };
    const { instance, statements, values } = harness(record, true);
    const response = await instance.fetch(request("cancel", projectScope));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "closed" });
    expect(values.get("closed")).toBe(true);
    expect(statements.some(sql => sql.includes("INSERT INTO workspace_browser_session_registry"))).toBe(false);
  });

  it("revokes a Space admin's browser grant when retired project sharing removes project access", async () => {
    const paths: string[] = [];
    const spacesWorker = { fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith("/members")) return Response.json({ data: [{ user_id: scope.actorId, role: "admin" }] });
      if (path.endsWith("/assistant-access")) return Response.json({ effective_role: null, authorization_revision: null });
      return Response.json({}, { status: 404 });
    } };
    const { instance } = harness(undefined, false, spacesWorker);
    await expect((instance as unknown as { authorize(scope: typeof projectScope, mutation: boolean): Promise<void> })
      .authorize(projectScope, false)).rejects.toThrow("browser_grant_revoked");
    expect(paths).toEqual(["/spaces/space-a/members", "/spaces/space-a/projects/project-a/assistant-access"]);
  });
});

// Spec D08b.4: the per-Space cap is checked before any action claim or provider launch, and a
// closed session gives its slot back.
describe("BrowserSessionDO per-Space admission", () => {
  const navigateRequest = () => new Request("http://browser/navigate", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope, url: "https://example.com/" }) });
  function withAdmission(reply: (path: string) => Response, initial?: BrowserSessionRecord) {
    const values = new Map<string, unknown>();
    if (initial) values.set("browser-session", initial);
    const calls: Array<{ path: string; name: string; body: Record<string, unknown> }> = [];
    const providerCalls: number[] = [];
    const storage = {
      async get<T>(key: string) { return values.get(key) as T | undefined; },
      async put<T>(key: string, value: T) { values.set(key, value); },
      async delete(key: string | string[]) { for (const item of Array.isArray(key) ? key : [key]) values.delete(item); },
      async deleteAll() { values.clear(); },
      async transaction<T>(callback: (s: unknown) => Promise<T>) { return callback(storage); },
      async setAlarm() {}, async deleteAlarm() {},
    };
    const database = { prepare() { return { bind() { return { async first() { return null; }, async run() { return { meta: { changes: 1 } }; } }; } }; } };
    const admission = {
      idFromName: (name: string) => name,
      get: (name: string) => ({ fetch: async (req: Request) => {
        const path = new URL(req.url).pathname;
        calls.push({ path, name, body: await req.json() as Record<string, unknown> });
        return reply(path);
      } }),
    };
    const spacesWorker = { fetch: async () => Response.json({ data: [{ user_id: scope.actorId, role: "member" }] }) };
    const instance = new BrowserSessionDO({ storage, id: { toString: () => "do-session-1" } } as never,
      { ENVIRONMENT: "test", PLATFORM_SECRET: "test", PLATFORM_DB: database, SPACES_WORKER: spacesWorker, BROWSER_ADMISSION_DO: admission,
        // A provider binding that always fails: enough to reach admission, never a real browser.
        BROWSER: { fetch: async () => { providerCalls.push(1); return new Response("unavailable", { status: 500 }); } } } as never);
    return { instance, calls, values, providerCalls };
  }

  it("answers 429 with the queue position when the Space is at its cap, before touching the provider", async () => {
    const { instance, calls, values, providerCalls } = withAdmission(() => Response.json({ ok: false, error_code: "browser_capacity_queued", position: 3 }, { status: 429 }));
    const response = await instance.fetch(navigateRequest());
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(await response.json()).toMatchObject({ ok: false, error_code: "browser_capacity_queued", queue_position: 3 });
    expect(calls).toEqual([{ path: "/acquire", name: "admission:tenant-a:space-a", body: { holder: "do-session-1", lease_ms: 180_000 } }]);
    // No session record, action claim or provider call for the refused call.
    expect([...values.keys()]).toEqual([]);
    expect(providerCalls).toEqual([]);
  });

  it("proceeds to the provider once admitted", async () => {
    const { instance, calls, providerCalls } = withAdmission(() => Response.json({ ok: true, admitted: true }));
    const response = await instance.fetch(navigateRequest());
    // Admitted: the call reaches the (stub, failing) provider rather than stopping at the cap.
    expect(response.status).not.toBe(429);
    expect(providerCalls.length).toBeGreaterThan(0);
    expect(calls[0]).toMatchObject({ path: "/acquire" });
  });

  it("releases the Space slot when the session closes", async () => {
    const record: BrowserSessionRecord = { scope, status: "open", engine: "kitesurf", url: "https://example.com", actions: 0, screenshots: [], lastUsedAt: Date.now() };
    const { instance, calls } = withAdmission(() => Response.json({ ok: true }), record);
    expect((await instance.fetch(request("cancel", scope))).status).toBe(200);
    expect(calls).toEqual([{ path: "/release", name: "admission:tenant-a:space-a", body: { holder: "do-session-1", lease_ms: 180_000 } }]);
  });
});
