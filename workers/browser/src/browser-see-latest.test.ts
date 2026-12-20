import { describe, expect, it } from "vitest";
import { BrowserSessionDO } from "./BrowserSessionDO.js";
import type { BrowserSessionRecord } from "./browser-session-state.js";

// Staging, 2026-12-20: a worker took a screenshot, then observed the page again; the later
// text-only observation replaced the one that carried the screenshot, so browser.see path=latest
// answered browser_screenshot_not_found.
const scope = {
  tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "assistant",
  runId: "run-a", sessionId: "session-a", expiresAt: Date.now() + 60_000,
  authorizedOrigins: ["https://example.com"], authorizedActions: [], maxTier: 5 as const,
};

async function sha256(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function instanceWith(record: BrowserSessionRecord, artifact: Uint8Array) {
  const values = new Map<string, unknown>([["browser-session", record]]);
  const storage = {
    async get<T>(key: string) { return values.get(key) as T | undefined; },
    async put<T>(key: string, value: T) { values.set(key, value); },
    async delete(key: string | string[]) { for (const item of Array.isArray(key) ? key : [key]) values.delete(item); },
    async deleteAll() { values.clear(); },
    async transaction<T>(callback: (storage: unknown) => Promise<T>) { return callback(storage); },
    async setAlarm() {}, async deleteAlarm() {},
  };
  const database = { prepare() { return { bind() { return { async first() { return null; }, async run() { return { meta: { changes: 1 } }; } }; } }; } };
  const env = {
    ENVIRONMENT: "test", PLATFORM_SECRET: "test", PLATFORM_DB: database,
    SPACES_WORKER: { fetch: async () => Response.json({ data: [{ user_id: scope.actorId, role: "member" }] }) },
    BROWSER_ARTIFACTS: { get: async (path: string) => path === ".perception/shot.png"
      ? { size: artifact.byteLength, arrayBuffer: async () => artifact.buffer.slice(artifact.byteOffset, artifact.byteOffset + artifact.byteLength) } : null },
  };
  return new BrowserSessionDO({ storage } as never, env as never);
}

describe("browser.see after a later observation", () => {
  it("still shows the newest kept screenshot", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const shot = { path: ".perception/shot.png", mimeType: "image/png" as const, bytes: png.byteLength, sha256: await sha256(png) };
    const record: BrowserSessionRecord = {
      scope, status: "open", engine: "chromium", url: "https://example.com", actions: 0, screenshots: [shot.path], lastUsedAt: Date.now(),
      lastScreenshot: shot,
      observation: { schema: 1, sessionId: scope.sessionId, revision: "rev-b", engine: "chromium", url: "https://example.com", title: "Example Domain",
        text: "Example Domain", elements: [], untrusted: true, capturedAt: Date.now(), expiresAt: Date.now() + 60_000,
        features: { interactive: true, pixelAccurate: true, persistentLogin: true } },
    };
    const response = await instanceWith(record, png).fetch(new Request("http://browser/see", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, path: "latest" }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  });
});
