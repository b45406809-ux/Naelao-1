import { describe, expect, it, vi } from "vitest";
import type { BrowserRuntimeScope } from "@naelao/agent-sdk";
import {
  BrowserActionJournal,
  browserActionLimitReached,
  browserErasureScope,
  browserSessionId,
  browserScreenshotPath,
  selectBrowserEngineForSession,
  uploadScreenshotWithCleanupIntent,
  type BrowserSessionRecord,
  type BrowserStateStorage,
} from "./browser-session-state.js";

class MemoryStorage implements BrowserStateStorage {
  values = new Map<string, unknown>();
  async get<T>(key: string) { return this.values.get(key) as T | undefined; }
  async put<T>(key: string, value: T) { this.values.set(key, structuredClone(value)); }
  async transaction<T>(callback: (storage: Pick<BrowserStateStorage, "get" | "put">) => Promise<T>) {
    return callback(this);
  }
}

const scope: BrowserRuntimeScope = {
  tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "agent-a",
  runId: "run-a", sessionId: "session-a", expiresAt: Date.now() + 60_000,
  authorizedOrigins: ["https://example.com"], authorizedActions: [], maxTier: 5,
};

describe("browser engine continuity", () => {
  it("never downgrades an open Chromium session", () => {
    expect(selectBrowserEngineForSession(undefined, "kitesurf")).toBe("kitesurf");
    expect(selectBrowserEngineForSession("kitesurf", "chromium")).toBe("chromium");
    expect(selectBrowserEngineForSession("chromium", "kitesurf")).toBe("chromium");
  });
});

describe("browser action journal", () => {
  it("replays committed results, rejects id reuse, and requires reconciliation for a pending claim", async () => {
    const storage = new MemoryStorage();
    const journal = new BrowserActionJournal(storage);
    const action = { actionId: "action-a", observationRevision: "rev-a", type: "click" as const, handle: "e0" };
    expect(await journal.claim(action)).toMatchObject({ created: true, record: { status: "prepared" } });
    expect(await journal.claim(action)).toMatchObject({ created: false, record: { status: "prepared" } });
    await expect(journal.claim({ ...action, handle: "e1" })).rejects.toThrow("browser_action_id_conflict");
    await journal.finish(action.actionId);
    expect(await journal.claim(action)).toMatchObject({ created: false, record: { status: "indeterminate" } });

    const committed = { schema: 1 as const, sessionId: scope.sessionId, revision: "rev-next", engine: "chromium" as const,
      url: "https://example.com", title: "ok", text: "", elements: [], untrusted: true as const,
      capturedAt: Date.now(), expiresAt: Date.now() + 30_000,
      features: { interactive: true, pixelAccurate: true, persistentLogin: false } };
    await journal.claim({ ...action, actionId: "action-b" });
    await journal.finish("action-b", committed);
    expect(await journal.claim({ ...action, actionId: "action-b" })).toMatchObject({ created: false, record: { status: "committed", result: committed } });
  });
});

function session(): BrowserSessionRecord {
  return { scope, status: "open", engine: "chromium", url: "https://example.com", actions: 0, screenshots: [], lastUsedAt: Date.now() };
}

describe("browser screenshot cleanup intent", () => {
  it("stops after 32 browser actions", () => {
    expect(browserActionLimitReached(31)).toBe(false);
    expect(browserActionLimitReached(32)).toBe(true);
  });
  it("stores screenshots under the exact tenant, Space, run and session prefix", () => {
    expect(browserScreenshotPath({ ...scope, tenantId: "tenant/a", sessionId: "session 1" }, "revision-a"))
      .toBe(".perception/tenant%2Fa/space-a/run-a/session%201/revision-a.png");
  });
  it("keeps only exact owner identity in erasure inventory scopes", async () => {
    const projectScope = { ...scope, projectId: "project-a", connectionId: "connection-a" };
    const sanitized = browserErasureScope(projectScope);
    expect(sanitized).toMatchObject({ tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", actorId: "member-a",
      agentId: "agent-a", runId: "run-a", sessionId: "session-a", connectionId: "connection-a", authorizedActions: [], maxTier: 4 });
    expect(sanitized.authorizedOrigins).toEqual(["https://erasure.invalid"]);
    expect(JSON.stringify(sanitized)).not.toContain("example.com");
    expect(await browserSessionId(projectScope)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("durably records the R2 path before upload begins", async () => {
    const storage = new MemoryStorage();
    const record = session();
    await storage.put("browser-session", record);
    const upload = vi.fn(async () => {
      expect((await storage.get<BrowserSessionRecord>("browser-session"))?.screenshots).toEqual([".perception/shot.png"]);
    });

    await uploadScreenshotWithCleanupIntent(storage, record, ".perception/shot.png", upload, async () => undefined);

    expect(upload).toHaveBeenCalledOnce();
    expect(record.screenshots).toEqual([".perception/shot.png"]);
    expect((await storage.get<BrowserSessionRecord>("browser-session"))?.screenshots).toEqual([".perception/shot.png"]);
  });

  it("removes the tracked path when a failed upload is successfully cleaned up", async () => {
    const storage = new MemoryStorage();
    const record = session();
    await storage.put("browser-session", record);
    const bytes = new Map<string, Uint8Array>();
    const upload = vi.fn(async () => { bytes.set(".perception/shot.png", new Uint8Array([1, 2, 3])); throw new Error("upload interrupted"); });
    const remove = vi.fn(async () => { bytes.delete(".perception/shot.png"); });

    await expect(uploadScreenshotWithCleanupIntent(storage, record, ".perception/shot.png", upload, remove)).rejects.toThrow("upload interrupted");

    expect(bytes.has(".perception/shot.png")).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
    expect((await storage.get<BrowserSessionRecord>("browser-session"))?.screenshots).toEqual([]);
  });

  it("keeps the cleanup intent when R2 deletion fails so the session alarm can retry", async () => {
    const storage = new MemoryStorage();
    const record = session();
    await storage.put("browser-session", record);

    await expect(uploadScreenshotWithCleanupIntent(
      storage,
      record,
      ".perception/shot.png",
      async () => { throw new Error("upload interrupted"); },
      async () => { throw new Error("R2 unavailable"); },
    )).rejects.toThrow("upload interrupted");

    expect((await storage.get<BrowserSessionRecord>("browser-session"))?.screenshots).toEqual([".perception/shot.png"]);
  });
});
