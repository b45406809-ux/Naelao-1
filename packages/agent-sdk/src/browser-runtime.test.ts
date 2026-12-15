import { describe, expect, it } from "vitest";
import { assertBrowserAction, BROWSER_MAX_SUBREQUESTS, browserEngineFor, browserSubrequestAllowed, browserTextPage, executionRungFor, isBrowserTrackerUrl, type BrowserObservation, type BrowserRuntimeScope } from "./browser-runtime.js";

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
    expect(BROWSER_MAX_SUBREQUESTS).toBe(400);
    expect(browserSubrequestAllowed(scope, "https://example.com/asset", 400)).toBe(true);
    expect(browserSubrequestAllowed(scope, "https://example.com/asset", 401)).toBe(false);
    expect(browserSubrequestAllowed(scope, "https://example.com/asset", 129, 128)).toBe(false);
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

describe("Cloudflare execution rung selection", () => {
  const full = { maxRung: "R4", maxContainerSize: "standard-4" } as const;
  const flags = ["read", "interact", "visual", "login", "files", "terminal", "gui", "takeover", "computer_use"] as const;
  const sizes = [undefined, "standard-1", "standard-2", "standard-3", "standard-4"] as const;

  it("chooses the lowest capable rung for all 2,560 capability and size combinations", () => {
    for (let combination = 0; combination < 2 ** flags.length; combination++) {
      for (const size of sizes) {
        const enabled = flags.filter((_, i) => (combination & (1 << i)) !== 0);
        const caps = { ...Object.fromEntries(enabled.map((key) => [key, true])), ...(size ? { size } : {}) };
        const any = (...keys: (typeof flags)[number][]) => keys.some((key) => enabled.includes(key));
        const browser = any("read", "interact", "visual", "login");
        const local = size !== undefined || any("terminal", "files");
        const desktop = any("gui", "takeover", "computer_use") || (browser && local);
        const expected = desktop ? "R4" : local ? "R3" : any("interact", "visual", "login") ? "R2" : browser ? "R1" : "R0";
        const expectedSize = desktop ? (size === "standard-4" ? size : "standard-3") : local ? size ?? "standard-1" : null;
        expect(executionRungFor(caps, full)).toMatchObject({ rung: expected, size: expectedSize, reason: expect.any(String) });
      }
    }
  });

  it("keeps browser-only work out of containers even with a desktop grant", () => {
    expect(executionRungFor({ read: true }, full)).toEqual({ rung: "R1", size: null, reason: "rendered_read_required" });
    expect(executionRungFor({ interact: true }, full)).toEqual({ rung: "R2", size: null, reason: "interaction_required" });
    expect(() => executionRungFor({ login: true }, { ...full, maxRung: "R1" })).toThrow("execution_capability_unavailable");
    expect(() => executionRungFor({ read: true }, { maxRung: "R0" })).toThrow("execution_capability_unavailable");
  });

  it("rejects unavailable container modes and sizes instead of switching provider or downscoping", () => {
    expect(executionRungFor({ gui: true }, { ...full, maxContainerSize: "standard-2" })).toMatchObject({ rung: "R4", size: "standard-2" });
    expect(executionRungFor({ files: true }, { maxRung: "R3", maxContainerSize: "standard-1" })).toMatchObject({ rung: "R3", size: "standard-1" });
    expect(() => executionRungFor({ gui: true }, { ...full, maxContainerSize: "standard-1" })).toThrow("execution_capability_unavailable");
    expect(() => executionRungFor({ gui: true }, { ...full, maxRung: "R3" })).toThrow("execution_capability_unavailable");
    expect(() => executionRungFor({ terminal: true }, { maxRung: "R4" })).toThrow("execution_capability_unavailable");
    expect(() => executionRungFor({ terminal: true, size: "standard-4" }, { ...full, maxContainerSize: "standard-3" })).toThrow("execution_capability_unavailable");
    expect(() => executionRungFor({ size: "unsupported" as never }, full)).toThrow("execution_capability_unavailable");
  });
});

describe("browser tracker hosts", () => {
  it("matches listed hosts and their subdomains only", () => {
    expect(isBrowserTrackerUrl("https://www.google-analytics.com/g/collect")).toBe(true);
    expect(isBrowserTrackerUrl("https://connect.facebook.net/en_US/fbevents.js")).toBe(true);
    expect(isBrowserTrackerUrl("https://static.hotjar.com./c/hotjar.js")).toBe(true);
    expect(isBrowserTrackerUrl("https://notgoogle-analytics.com/x")).toBe(false);
    expect(isBrowserTrackerUrl("https://facebook.com/page")).toBe(false);
    expect(isBrowserTrackerUrl("not a url")).toBe(false);
  });
});

describe("browser text pages", () => {
  it("splits by code point into 4,000-character pages and refuses invalid pages", () => {
    const text = "😀".repeat(4_001);
    expect(browserTextPage(text)).toMatchObject({ page: 1, pages: 2 });
    expect(Array.from(browserTextPage(text).text)).toHaveLength(4_000);
    expect(browserTextPage(text, 2)).toEqual({ text: "😀", page: 2, pages: 2 });
    expect(browserTextPage("")).toEqual({ text: "", page: 1, pages: 1 });
    for (const page of [0, 3, 1.5, 51, Number.NaN]) expect(() => browserTextPage(text, page)).toThrow("browser_text_page_invalid");
    expect(browserTextPage("x".repeat(4_000 * 60), 50).pages).toBe(50);
  });
});
