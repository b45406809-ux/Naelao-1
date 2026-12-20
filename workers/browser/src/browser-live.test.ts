import { beforeEach, describe, expect, it, vi } from "vitest";

const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
let rejectReadonly = false;
vi.mock("@cloudflare/puppeteer", () => {
  const page = {
    url: () => "https://example.com/",
    createCDPSession: async () => ({
      async send(method: string, params: Record<string, unknown>) {
        cdpCalls.push({ method, params });
        if (rejectReadonly && params["guardrails"]) throw new Error("unknown parameter");
        return { devtoolsFrontendUrl: "https://live.browser.run/ui/inspector?wss=example&jwt=signed" };
      },
      async detach() {},
    }),
  };
  const browser = { pages: async () => [page], disconnect: async () => {}, close: async () => {} };
  return { default: { connect: vi.fn(async () => browser), launch: vi.fn(async () => browser), sessions: vi.fn(async () => []) } };
});

import { BrowserSessionDO } from "./BrowserSessionDO.js";
import type { BrowserSessionRecord } from "./browser-session-state.js";
import { agentBlockedByUserControl, liveIndexName, removeLiveEntry, safeLiveViewUrl, upsertLiveEntry, visibleLiveEntries, type LiveSessionEntry } from "./browser-live.js";

const scope = {
  tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "assistant",
  runId: "run-a", sessionId: "session-a", expiresAt: Date.now() + 600_000,
  authorizedOrigins: ["https://example.com"], authorizedActions: [], maxTier: 5 as const,
};

function entry(id: string, updatedAt: number, expiresAt = Date.now() + 60_000): LiveSessionEntry {
  return { id, scope: { ...scope, expiresAt }, url: "https://example.com/", title: "Example", engine: "kitesurf", control: "agent", updatedAt };
}

function instanceWith(record: BrowserSessionRecord) {
  const values = new Map<string, unknown>([["browser-session", record]]);
  const indexed: unknown[] = [];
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
    ENVIRONMENT: "test", PLATFORM_SECRET: "test", PLATFORM_DB: database, BROWSER: {},
    SPACES_WORKER: { fetch: async () => Response.json({ data: [{ user_id: scope.actorId, role: "member" }] }) },
    BROWSER_LIVE_INDEX_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => { indexed.push(await request.json()); return Response.json({ ok: true }); } }) },
  };
  const instance = new BrowserSessionDO({ storage } as never, env as never);
  const call = (method: string, body: Record<string, unknown> = {}) => instance.fetch(new Request("http://browser/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, ...body }),
  }));
  return { call, values, indexed };
}

const chromium = (): BrowserSessionRecord => ({ scope, status: "open", engine: "chromium", providerSessionId: "provider-1",
  url: "https://example.com/", actions: 0, screenshots: [], lastUsedAt: Date.now() });

beforeEach(() => { cdpCalls.length = 0; rejectReadonly = false; });

describe("live session index", () => {
  it("keeps the newest sessions per person and drops expired ones", () => {
    let list: LiveSessionEntry[] = [];
    for (let i = 0; i < 10; i++) list = upsertLiveEntry(list, entry("s" + i, i), Date.now());
    expect(list.map(item => item.id)).toEqual(["s9", "s8", "s7", "s6", "s5", "s4", "s3", "s2"]);
    list = upsertLiveEntry(list, entry("old", 100, Date.now() - 1), Date.now());
    expect(visibleLiveEntries(list, Date.now()).some(item => item.id === "old")).toBe(false);
    expect(removeLiveEntry(list, "s9").some(item => item.id === "s9")).toBe(false);
    expect(visibleLiveEntries(list, Date.now())[0]).not.toHaveProperty("scope");
    expect(liveIndexName(scope)).toBe("live:tenant-a:space-a:member-a");
  });

  it("accepts only https live links and blocks agent steps while the person has control", () => {
    expect(() => safeLiveViewUrl("http://live.browser.run/x")).toThrow("browser_live_view_unavailable");
    expect(() => safeLiveViewUrl(undefined)).toThrow("browser_live_view_unavailable");
    expect(safeLiveViewUrl("https://live.browser.run/ui/inspector?wss=a")).toContain("https://live.browser.run/");
    expect(agentBlockedByUserControl("user", "act")).toBe(true);
    expect(agentBlockedByUserControl("user", "see")).toBe(false);
    expect(agentBlockedByUserControl(undefined, "act")).toBe(false);
  });
});

describe("BrowserSessionDO live view", () => {
  it("gives a read-only watch link and lists the session for its owner", async () => {
    const { call, indexed } = instanceWith(chromium());
    const response = await call("live_view", { control: false });
    expect(response.status).toBe(200);
    const body = await response.json<{ live_view: Record<string, unknown> }>();
    expect(body.live_view).toMatchObject({ mode: "watch", readonly: true, engine: "chromium", url: expect.stringContaining("https://live.browser.run/") });
    expect(cdpCalls[0]).toMatchObject({ method: "Cloudflare.getLiveView", params: { mode: "tab", guardrails: { mode: "readonly" } } });
    expect(indexed).toContainEqual(expect.objectContaining({ entry: expect.objectContaining({ control: "agent", engine: "chromium" }) }));
  });

  it("says so when the provider gives no read-only watch link", async () => {
    rejectReadonly = true;
    const { call } = instanceWith(chromium());
    const body = await (await call("live_view", { control: false })).json<{ live_view: Record<string, unknown> }>();
    expect(body.live_view).toMatchObject({ mode: "watch", readonly: false });
  });

  it("hands the page to the person and makes the agent wait", async () => {
    const { call, values } = instanceWith(chromium());
    const body = await (await call("live_view", { control: true })).json<{ live_view: Record<string, unknown> }>();
    expect(body.live_view).toMatchObject({ mode: "control", readonly: false });
    expect(cdpCalls[0]!.params).not.toHaveProperty("guardrails");
    expect((values.get("browser-session") as BrowserSessionRecord).control?.holder).toBe("user");
    const blocked = await call("observe");
    expect(await blocked.json()).toMatchObject({ ok: false, error_code: "browser_user_in_control" });
  });

  it("cannot open a live view for a Kitesurf session capped below Chromium", async () => {
    const capped = { ...scope, maxTier: 4 as const };
    const { call } = instanceWith({ ...chromium(), scope: capped, engine: "kitesurf", providerSessionId: undefined } as unknown as BrowserSessionRecord);
    const response = await call("live_view", { scope: capped, control: false });
    expect(await response.json()).toMatchObject({ ok: false, error_code: "browser_live_view_requires_chromium" });
  });
});
