import { describe, expect, it } from "vitest";
import { assertBrowserAction, browserEngineFor, browserSubrequestAllowed, type BrowserObservation, type BrowserRuntimeScope } from "./browser-runtime.js";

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

describe("browser observation validity", () => {
  it("requires the current revision and a live 30-second observation", () => {
    const now = Date.now();
    const currentScope = { ...scope, authorizedActions: ["scroll"] as const };
    const observation: BrowserObservation = {
      schema: 1, sessionId: scope.sessionId, revision: "revision-current", engine: "kitesurf",
      url: "https://example.com/", title: "Page", text: "untrusted page data", elements: [], untrusted: true,
      capturedAt: now, expiresAt: now + 30_000,
      features: { interactive: false, pixelAccurate: false, persistentLogin: false },
    };
    expect(() => assertBrowserAction(currentScope, observation, {
      actionId: "action-a", observationRevision: "revision-old", type: "scroll", y: 10,
    }, now)).toThrow("browser_observation_stale");
    expect(() => assertBrowserAction(currentScope, observation, {
      actionId: "action-a", observationRevision: "revision-current", type: "scroll", y: 10,
    }, now + 30_001)).toThrow("browser_observation_stale");
  });

  it("allows only Enter, Tab, and Escape when the current scope grants press", () => {
    const now = Date.now();
    const pressScope = { ...scope, authorizedActions: ["press"] as const };
    const observation: BrowserObservation = {
      schema: 1, sessionId: scope.sessionId, revision: "rev-press", engine: "chromium", url: "https://example.com/",
      title: "Search", text: "untrusted page data", elements: [], untrusted: true, capturedAt: now, expiresAt: now + 30_000,
      features: { interactive: true, pixelAccurate: true, persistentLogin: false },
    };
    for (const key of ["Enter", "Tab", "Escape"] as const) {
      expect(assertBrowserAction(pressScope, observation, { actionId: `action-${key}`, observationRevision: "rev-press", type: "press", key }, now)).toBeUndefined();
    }
    expect(() => assertBrowserAction(pressScope, observation, { actionId: "action-bad", observationRevision: "rev-press", type: "press", key: "Delete" as never }, now)).toThrow("browser_key_not_allowed");
    expect(() => assertBrowserAction(scope, observation, { actionId: "action-denied", observationRevision: "rev-press", type: "press", key: "Enter" }, now)).toThrow("browser_action_not_authorized");
  });
});
