import { describe, expect, it } from "vitest";
import { browserEngineFor, browserSubrequestAllowed, type BrowserRuntimeScope } from "./browser-runtime.js";

const scope: BrowserRuntimeScope = {
  tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "agent-a", runId: "run-a", sessionId: "session-a",
  expiresAt: Date.now() + 60_000, authorizedOrigins: ["https://example.com"], authorizedActions: [], maxTier: 4,
};

describe("browser engine admission", () => {
  it("uses Kitesurf for read-only observation and Chromium for visual or login needs", () => {
    expect(browserEngineFor(scope, {})).toMatchObject({ engine: "kitesurf" });
    for (const needs of [{ visual: true }, { webgl: true }, { persistentLogin: true }]) {
      expect(browserEngineFor({ ...scope, maxTier: 5 }, needs)).toMatchObject({ engine: "chromium" });
      expect(() => browserEngineFor(scope, needs)).toThrow("browser_escalation_exceeds_ceiling");
    }
  });
});

describe("browser subrequest policy", () => {
  it("allows only authorized HTTP(S) origins and refuses the 129th request", () => {
    expect(browserSubrequestAllowed(scope, "https://example.com/assets/app.js", 1)).toBe(true);
    expect(browserSubrequestAllowed(scope, "http://example.com/redirect", 2)).toBe(false);
    expect(browserSubrequestAllowed(scope, "https://other.example/assets", 3)).toBe(false);
    expect(browserSubrequestAllowed(scope, "https://user:pass@example.com/", 4)).toBe(false);
    expect(browserSubrequestAllowed(scope, "https://example.com/asset", 128)).toBe(true);
    expect(browserSubrequestAllowed(scope, "https://example.com/asset", 129)).toBe(false);
  });
});
