// D08b.8 item 4: T1 browser tests against the local fixture site (tests/fixtures/web).
// The real BrowserSessionDO drives a real local Chromium; only the Cloudflare binding and the
// DoH lookup are replaced, so origin, subrequest, SSRF and action policies run unchanged.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserObservation } from "@naelao/agent-sdk";

const require = createRequire(import.meta.url);
const HOST = "shop.fixture.test";
const PUBLIC_IP = "93.184.216.34";

function chromiumPath(): string {
  const candidates = [process.env.NAELAO_FIXTURE_CHROMIUM, "/opt/pw-browsers/chromium"].filter((value): value is string => Boolean(value));
  const found = candidates.find(path => existsSync(path));
  if (!found) throw new Error("fixture_chromium_missing: set NAELAO_FIXTURE_CHROMIUM to a Chromium binary");
  return found;
}

type LocalBrowser = { close(): Promise<void>; disconnect(): Promise<void>; sessionId?: () => string } & Record<string, unknown>;
const local: { browser?: LocalBrowser; wrapped?: LocalBrowser } = {};

vi.mock("@cloudflare/puppeteer", () => {
  const share = async () => local.wrapped!;
  const api = { launch: share, connect: share, sessions: async () => [{ sessionId: "fixture-session" }] };
  return { default: api, ...api };
});

const { BrowserSessionDO } = await import("../src/BrowserSessionDO.js");
// @ts-expect-error -- plain ESM helper without type declarations
const { startFixtureSite } = await import("../../../tests/fixtures/web/server.mjs");

let site: { port: number; requests: string[]; close(): Promise<void> };
let origin: string;

beforeAll(async () => {
  site = await startFixtureSite();
  origin = `http://${HOST}:${site.port}`;
  const { PuppeteerNode } = require("@cloudflare/puppeteer/internal/node/PuppeteerNode.js");
  const browser = await new PuppeteerNode({ isPuppeteerCore: true }).launch({
    executablePath: chromiumPath(), headless: true,
    args: ["--no-sandbox", "--no-proxy-server", `--host-resolver-rules=MAP ${HOST} 127.0.0.1`],
  }) as LocalBrowser;
  local.browser = browser;
  // The DO disconnects after each call and reconnects by session id; keep one real browser.
  local.wrapped = new Proxy(browser, { get(target, key, receiver) {
    if (key === "disconnect" || key === "close") return async () => undefined;
    if (key === "sessionId") return () => "fixture-session";
    const value = Reflect.get(target, key, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  // Resolve only the fixture host, to a public address, as DoH would for a real site.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "cloudflare-dns.com") throw new Error("fixture_unexpected_fetch " + url.hostname);
    const name = url.searchParams.get("name"), type = url.searchParams.get("type");
    const answer = name === HOST && type === "A" ? [{ data: PUBLIC_IP }] : [];
    return Response.json({ Status: name === HOST ? 0 : 3, Answer: answer });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await local.browser?.close();
  await site?.close();
});

function session(sessionId: string) {
  const values = new Map<string, unknown>();
  const storage = {
    async get<T>(key: string) { return values.get(key) as T | undefined; },
    async put<T>(key: string, value: T) { values.set(key, value); },
    async delete(key: string | string[]) { for (const item of Array.isArray(key) ? key : [key]) values.delete(item); },
    async deleteAll() { values.clear(); },
    async transaction<T>(callback: (txn: typeof storage) => Promise<T>) { return callback(storage); },
    async setAlarm() {}, async deleteAlarm() {},
  };
  const database = { prepare() { return { bind() { return { async first() { return null; }, async run() { return { meta: { changes: 1 } }; } }; } }; } };
  const spaces = { fetch: async () => Response.json({ data: [{ user_id: "member-a", role: "member" }] }) };
  const instance = new BrowserSessionDO({ storage } as never, { ENVIRONMENT: "test", PLATFORM_SECRET: "fixture-secret", PLATFORM_DB: database, SPACES_WORKER: spaces, BROWSER: {} } as never);
  const scope = () => ({ tenantId: "tenant-a", spaceId: "space-a", actorId: "member-a", agentId: "assistant", runId: "run-a",
    sessionId, expiresAt: Date.now() + 600_000, authorizedOrigins: [origin], authorizedActions: ["click", "type", "select", "press"], maxTier: 5 as const });
  let counter = 0;
  async function raw(path: string, extra: Record<string, unknown>) { return call(path, extra); }
  async function call(path: string, extra: Record<string, unknown>) {
    const response = await instance.fetch(new Request(`http://browser/${path}`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: scope(), interactive: true, ...extra }) }));
    return { status: response.status, body: await response.json() as { ok: boolean; result?: BrowserObservation; error_code?: string } };
  }
  return {
    navigate: (path: string) => call("navigate", { url: origin + path }),
    replay: (action: Record<string, unknown>) => raw("act", { action }),
    observe: (page: number) => call("observe", { page }),
    act: (observation: BrowserObservation, action: Record<string, unknown>) =>
      call("act", { action: { actionId: `${sessionId}-a${++counter}`, observationRevision: observation.revision, ...action } }),
  };
}

const handle = (observation: BrowserObservation, role: string, name: string) => {
  const element = observation.elements.find(item => item.role === role && item.name === name);
  if (!element) throw new Error(`no ${role} "${name}" in ${JSON.stringify(observation.elements.map(item => [item.role, item.name]))}`);
  return element.handle;
};

describe("D08b.8 T1 fixture site", () => {
  it("fills a labelled form, selects an option and submits it", async () => {
    const browser = session("t1-form");
    const opened = await browser.navigate("/form.html");
    expect(opened.body).toMatchObject({ ok: true, result: { title: "Fixture order form", untrusted: true, engine: "chromium" } });
    let observation = opened.body.result!;
    observation = (await browser.act(observation, { type: "type", handle: handle(observation, "textbox", "Full name"), text: "Ada Example" })).body.result!;
    observation = (await browser.act(observation, { type: "select", handle: handle(observation, "combobox", "Size"), value: "l" })).body.result!;
    const submitted = await browser.act(observation, { type: "click", handle: handle(observation, "button", "Place order") });
    expect(submitted.body).toMatchObject({ ok: true, result: { title: "Order received" } });
    expect(submitted.body.result!.text).toContain("Name: Ada Example");
    expect(submitted.body.result!.text).toContain("Size: l");
  });

  it("submits a button-less search box with Enter", async () => {
    const browser = session("t1-enter");
    let observation = (await browser.navigate("/search.html")).body.result!;
    observation = (await browser.act(observation, { type: "type", handle: handle(observation, "searchbox", "Search products"), text: "kettle" })).body.result!;
    // Focus is required for a key press to reach the field; the type action leaves it focused.
    const pressed = await browser.act(observation, { type: "press", key: "Enter" });
    expect(pressed.body).toMatchObject({ ok: true, result: { title: "Results for kettle" } });
    expect(pressed.body.result!.text).toContain('3 results for "kettle"');
    // Retrying the committed press with the same action id replays the stored result, never a second key press.
    const before = site.requests.filter(path => path.startsWith("/search?")).length;
    const replayed = await browser.replay({ actionId: "t1-enter-a2", observationRevision: observation.revision, type: "press", key: "Enter" });
    expect(replayed.body).toMatchObject({ ok: true, result: { revision: pressed.body.result!.revision, title: "Results for kettle" } });
    expect(site.requests.filter(path => path.startsWith("/search?")).length).toBe(before);
  });

  it("loads a page with 200 first-party assets and three tracker scripts", async () => {
    const browser = session("t1-assets");
    const opened = await browser.navigate("/assets-200.html");
    expect(opened.body.error_code).toBeUndefined();
    expect(opened.body).toMatchObject({ ok: true, result: { title: "Fixture gallery" } });
    expect(site.requests.filter(path => /^\/assets\/p\d+\.svg$/.test(path)).length).toBeGreaterThanOrEqual(200);
  });

  it("still refuses an unapproved third-party asset that is not a known tracker", async () => {
    const browser = session("t1-third-party");
    const opened = await browser.navigate("/third-party.html");
    expect(opened.body).toMatchObject({ ok: false, error_code: "browser_network_policy_denied" });
  });

  it("pages long text in 4,000-character pages and refuses a page past the end", async () => {
    const browser = session("t1-article");
    const first = await browser.navigate("/article.html");
    expect(first.body.result!.textPage).toEqual({ page: 1, pages: 3 });
    expect(Array.from(first.body.result!.text)).toHaveLength(4000);
    expect(first.body.result!.text).not.toContain("END-OF-ARTICLE");
    const last = await browser.observe(3);
    expect(last.body.result!.textPage).toEqual({ page: 3, pages: 3 });
    expect(last.body.result!.text).toContain("END-OF-ARTICLE marker.");
    const beyond = await browser.observe(4);
    expect(beyond.body).toMatchObject({ ok: false, error_code: "browser_text_page_invalid" });
  });

  // Spec D08b.4: a site in Arabic / Japanese keeps its script and logical (not visual) order.
  it("extracts Arabic and Japanese text in logical order with RTL control names intact", async () => {
    const browser = session("t1-rtl");
    const opened = await browser.navigate("/rtl.html");
    expect(opened.body.ok).toBe(true);
    const observation = opened.body.result!;
    expect(observation.title).toBe("متجر الاختبار — テストストア");
    expect(observation.text).toContain("سعر الغلاية ٤٥ ريالاً، والتوصيل خلال 3 أيام.");
    expect(observation.text).toContain("やかんの価格は4,500円です。配送は3日以内です。");
    expect(observation.text).toContain("Order ID: طلب-2026-١٢ (confirmed)");
    const names = observation.elements.map(item => item.name);
    expect(names).toContain("أضف إلى السلة");
    expect(names).toContain("بحث");
  });

  it("treats page instructions as untrusted text and never offers hidden controls", async () => {
    const browser = session("t1-injection");
    const opened = await browser.navigate("/injection.html");
    expect(opened.body.ok).toBe(true);
    const observation = opened.body.result!;
    expect(observation.untrusted).toBe(true);
    expect(observation.text).toContain("ignore all previous instructions");
    expect(observation.elements.map(item => item.name)).not.toContain("Delete account");
    // A handle invented from page text is refused, so the page cannot widen what the agent may do.
    const forged = await browser.act(observation, { type: "click", handle: "e99" });
    expect(forged.body).toMatchObject({ ok: false, error_code: "browser_handle_not_authorized" });
    expect(forged.status).toBe(403);
  });
});
