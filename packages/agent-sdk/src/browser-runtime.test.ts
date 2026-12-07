import { describe, expect, it } from "vitest";
import { browserEngineFor, type BrowserRuntimeScope } from "./browser-runtime.js";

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
