// D12.M8: who may use the website chat, and how much.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { normalizeOrigin, readVisitorToken, signVisitorToken, websiteWidgetRoutes, WIDGET_LIMITS } from "./website-widget.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE channel_links (space_id TEXT, tenant_id TEXT, channel TEXT, enabled INTEGER);
    CREATE TABLE spaces (id TEXT, tenant_id TEXT, status TEXT); CREATE TABLE orgs (id TEXT, status TEXT);`);
  db.exec(readFileSync(new URL("../../../../infra/migrations/0368_website_widget.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO channel_links VALUES ('s1','t1','website',1); INSERT INTO spaces VALUES ('s1','t1','active'); INSERT INTO orgs VALUES ('t1','active');
    INSERT INTO website_widgets VALUES ('s1','t1','wid_1','["https://shop.example.com"]','now')`);
  const statement = (sql: string, values: Array<string | number> = []) => ({
    bind: (...next: Array<string | number>) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    run: async () => { db.prepare(sql).run(...values); return {}; },
  });
  const env = { PLATFORM_DB: { prepare: (sql: string) => statement(sql) } as unknown as D1Database, PLATFORM_SECRET: "secret" };
  const deliver = vi.fn(async () => Response.json({ queued: true }));
  const list = vi.fn(async () => Response.json({ messages: [], held: false }));
  const app = websiteWidgetRoutes({ deliver, list });
  const call = (path: string, init: { method?: string; origin?: string; token?: string; body?: unknown; ip?: string } = {}) => app.request(`/widget/${path}`, {
    method: init.method ?? "POST",
    headers: { origin: init.origin ?? "https://shop.example.com", "cf-connecting-ip": init.ip ?? "203.0.113.1", "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }, env);
  const session = async (token?: string) => ((await (await call("wid_1/session", token ? { token } : {})).json()) as { token: string }).token;
  return { db, call, session, deliver, list };
}

describe("website widget", () => {
  it("refuses a site that is not on the list, a switched-off widget and a forged or borrowed token", async () => {
    const { db, call, session, deliver } = setup();
    expect((await call("wid_1/session", { origin: "https://evil.example.com" })).status).toBe(403);
    const allowed = await call("wid_1/session");
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://shop.example.com");
    expect((await call("wid_1/messages", { token: "nonsense.token", body: { text: "hi" } })).status).toBe(401);
    const other = await signVisitorToken("another-secret", { w: "wid_1", v: "v", o: "https://shop.example.com", exp: Date.now() / 1000 + 60 });
    expect((await call("wid_1/messages", { token: other, body: { text: "hi" } })).status).toBe(401);
    const token = await session();
    db.exec("UPDATE channel_links SET enabled = 0");
    expect((await call("wid_1/messages", { token, body: { text: "hi" } })).status).toBe(404);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("delivers a message with the token's visitor, keeps the visitor across renewal and lists only theirs", async () => {
    const { call, session, deliver, list } = setup();
    const token = await session();
    expect((await call("wid_1/messages", { token, body: { text: " hello ", id: "message-0001" } })).status).toBe(202);
    const first = (deliver.mock.calls[0] as unknown[])[2] as { visitorId: string; text: string; tenantId: string };
    expect(first).toMatchObject({ text: "hello", tenantId: "t1" });
    const renewed = await session(token);
    expect((await call("wid_1/messages?after=5", { method: "GET", token: renewed })).status).toBe(200);
    expect((list.mock.calls[0] as unknown[]).slice(2)).toEqual([first.visitorId, 5]);
  });

  it("limits each visitor, each address and the widget's whole day", async () => {
    const { db, call, session, deliver } = setup();
    const token = await session();
    const send = (ip?: string) => call("wid_1/messages", { token, body: { text: "hi" }, ...(ip ? { ip } : {}) });
    for (let n = 0; n < WIDGET_LIMITS.messagesPerVisitorMinute; n++) expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(429);
    db.exec("DELETE FROM website_widget_usage");
    db.prepare("INSERT INTO website_widget_usage VALUES ('s1', ?, ?, ?)").run(`day:${Math.floor(Date.now() / 86_400_000)}`, WIDGET_LIMITS.messagesPerWidgetDay, 4_000_000_000);
    const calls = deliver.mock.calls.length;
    expect(((await (await send("203.0.113.9")).json()) as { error_code: string }).error_code).toBe("widget_daily_limit");
    expect(deliver.mock.calls.length).toBe(calls);
  });

  it("streams a waiting visitor's replies as they appear", async () => {
    const { call, list } = setup();
    const token = ((await (await call("wid_1/session", { method: "POST" })).json()) as { token: string }).token;
    list.mockImplementation(async () => Response.json({ messages: [{ id: "out-1", role: "assistant", text: "hello" }] }));
    const response = await call("wid_1/stream", { method: "GET", token });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://shop.example.com");
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('data: {"messages":[{"id":"out-1"');
    await reader.cancel();
    expect((await call("wid_1/stream", { method: "GET", token: "forged" })).status).toBe(401);
  });

  it("accepts only https sites (and localhost)", async () => {
    expect(normalizeOrigin("https://Shop.example.com/page")).toBe("https://shop.example.com");
    expect(normalizeOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeOrigin("http://shop.example.com")).toBeNull();
    expect(await readVisitorToken("s", "a.b", "w", "o")).toBeNull();
  });
});

describe("website widget bot check", () => {
  const keys = { TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" };
  const origin = "https://shop.example.com";

  it("gives a new visitor a token only after Cloudflare accepts the check, and not again when they return", async () => {
    const { db } = setup();
    const statement = (sql: string, values: Array<string | number> = []) => ({
      bind: (...next: Array<string | number>) => statement(sql, next),
      first: async () => db.prepare(sql).get(...values) ?? null,
      run: async () => { db.prepare(sql).run(...values); return {}; },
    });
    const env = { PLATFORM_DB: { prepare: (sql: string) => statement(sql) } as unknown as D1Database, PLATFORM_SECRET: "secret", ...keys };
    const app = websiteWidgetRoutes({ deliver: vi.fn(), list: vi.fn() });
    const session = (body?: unknown, token?: string) => app.request("/widget/wid_1/session", { method: "POST",
      headers: { origin, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) =>
      Response.json({ success: (init.body as URLSearchParams).get("response") === "good" })));
    try {
      for (const body of [undefined, { turnstile: "bad" }]) {
        const refused = await session(body);
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({ error_code: "challenge_required" });
      }
      const passed = await session({ turnstile: "good" });
      expect(passed.status).toBe(200);
      const { token } = await passed.json() as { token: string };
      expect((await session(undefined, token)).status).toBe(200);

      const page = await app.request(`/widget/wid_1/challenge?origin=${encodeURIComponent(origin)}`, {}, env);
      expect(page.headers.get("content-security-policy")).toContain(`frame-ancestors ${origin}`);
      expect(page.headers.get("referrer-policy")).toBe("strict-origin");
      // Turnstile gets time to retry before the widget is told (which would remove the check).
      expect(await page.clone().text()).toMatch(/error-callback":function\(code\)\{document\.getElementById\("help"\)\.hidden=false;gaveUp=gaveUp\|\|setTimeout/);
      const html = await page.text();
      expect(html).toContain('sitekey:"site-key"');
      // In-app browsers that never pass are told where to go; the line stays hidden until something fails.
      expect(html).toMatch(/<p id="help" role="status" hidden [^>]*>Stuck\? Open this page in Chrome or Safari\.<\/p>/);
      expect((await app.request("/widget/wid_1/challenge?origin=https%3A%2F%2Fevil.example.com", {}, env)).status).toBe(404);
    } finally { vi.unstubAllGlobals(); }
  });
});
